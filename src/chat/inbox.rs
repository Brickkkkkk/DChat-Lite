//! One authenticated inbox per signed-in device. Messages are delivered to
//! their own history without switching the selected peer or its live stream.
//! Commit the original ciphertext before ACK. Reading discards the packet,
//! keeping a bounded replay marker in case the network lost that ACK.
use super::*;
use crate::mailbox::Mailbox;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use std::collections::HashSet;

const LIFETIME: u64 = 86_400_000;
const BAD: &str = "收信资料无效，请刷新";
const STALE: &str = "会话已变更，请刷新";
const FULL: &str = "本机已有 100 条未读消息，请先阅读再收取";
const MAX_RECENT: usize = 1024;

pub(super) fn uuid(value: &str) -> Result<Uuid> {
    let id = Uuid::parse_str(value).context(BAD)?;
    ensure!(
        id.get_version_num() == 4
            && id.get_variant() == uuid::Variant::RFC4122
            && id.to_string() == value,
        BAD
    );
    Ok(id)
}

#[derive(Clone, PartialEq, Eq, Hash)]
pub(super) enum Target {
    Device(PublicKey),
    Group(String),
}
#[derive(Default)]
pub(super) struct Marker {
    unread: usize,
    last: String,
}

pub(super) fn append(history: &mut VecDeque<Message>, message: Message, pending: usize) {
    history.push_back(message);
    while history.len() > CAP + pending {
        let Some(i) = history
            .iter()
            .position(|m| !matches!(m.status, "sending" | "pending"))
        else {
            break;
        };
        history.remove(i);
    }
}

impl Room {
    // An explicitly paired device and a cloud friendship can share a key.
    // The active route must match the one used by the panel's read receipt.
    fn conversation_link(&self, pk: &PublicKey) -> Option<&str> {
        if self.peer == Some(*pk) && self.base == Some(*pk) && self.directory.active.is_none() {
            None
        } else {
            self.directory.queue_id(pk)
        }
    }

    pub(super) fn record_incoming(&mut self, target: Target, id: &str) {
        let marker = self.marks.entry(target).or_default();
        marker.unread += 1;
        marker.last = id.to_owned();
    }
    pub(super) fn conversations(&self) -> Vec<Value> {
        let mut rows = Vec::new();
        let mut add = |target: Target, history: &VecDeque<Message>| {
            if let Some(message) = history.back() {
                let mark = self.marks.get(&target);
                let mut row = json!({
                    "at":message.at,"text":message.text,
                    "unread":mark.map_or(0, |m| m.unread),
                    "lastId":mark.map_or("", |m| m.last.as_str()),
                });
                match target {
                    Target::Device(pk) => {
                        row["peer"] = json!(code(&pk));
                        if let Some(link) = self.conversation_link(&pk) {
                            row["link"] = json!(link);
                        }
                    }
                    Target::Group(id) => {
                        row["group"] = json!(id);
                        if let Some(sender) = &message.sender {
                            row["sender"] = json!(sender);
                        }
                    }
                }
                rows.push(row);
            }
        };
        if let Some(pk) = self.peer {
            add(Target::Device(pk), &self.messages);
        }
        for (pk, history) in &self.parked {
            add(Target::Device(*pk), history);
        }
        for (id, history) in &self.groups {
            add(Target::Group(id.clone()), history);
        }
        rows.sort_by(|a, b| {
            b["at"]
                .as_u64()
                .cmp(&a["at"].as_u64())
                .then_with(|| a["group"].as_str().cmp(&b["group"].as_str()))
                .then_with(|| a["peer"].as_str().cmp(&b["peer"].as_str()))
        });
        rows
    }
    pub(super) fn clear_cloud_history(&mut self) {
        self.active_group = None;
        self.parked.clear();
        self.groups.clear();
        self.marks
            .retain(|target, _| matches!(target, Target::Device(pk) if Some(*pk) == self.base));
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    peer: Option<String>,
    group: Option<String>,
    link: Option<String>,
    #[serde(rename = "lastId")]
    last: String,
}

#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    peer: String,
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    group: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    packet: Option<String>,
}

// Disk metadata is encrypted alongside the already encrypted network packet.
// Timestamps on the wire must be extracted exclusively from a signed capsule.
#[derive(Clone, Deserialize, Serialize)]
struct Stored {
    time: u64,
    envelope: Entry,
}

impl Entry {
    fn target(&self) -> Result<Target> {
        let device = directory::peer_key(&self.peer)?;
        match (&self.group, &self.link) {
            (Some(id), None) => {
                uuid(id)?;
                Ok(Target::Group(id.clone()))
            }
            (None, Some(link)) => {
                uuid(link)?;
                Ok(Target::Device(device))
            }
            _ => anyhow::bail!(BAD),
        }
    }
    fn allowed(&self, directory: &directory::Directory, own: &str, restoring: bool) -> bool {
        match self.target() {
            // Cached packets were already validated while the sender belonged
            // to the group. A member leaving cannot retract earlier messages.
            Ok(Target::Group(id)) if restoring => directory.still_in_group(&id),
            Ok(Target::Group(id)) => directory.member(&id, &self.peer, own),
            Ok(Target::Device(pk)) => directory.queue_id(&pk) == self.link.as_deref(),
            Err(_) => false,
        }
    }
    fn is_for(&self, target: &Target) -> bool {
        match target {
            Target::Device(pk) => self.group.is_none() && self.peer == code(pk),
            Target::Group(id) => self.group.as_ref() == Some(id),
        }
    }
    fn open(&self, secret: &SecretKey) -> Result<(u64, String)> {
        let group = self.group.as_deref().map(uuid).transpose()?;
        let peer = directory::peer_key(&self.peer)?;
        let raw = B64.decode(self.packet.as_ref().context(BAD)?)?;
        let (at, text) =
            crate::capsule::open_capsule(secret, &peer, &uuid(&self.id)?, group.as_ref(), &raw)?;
        let now = now();
        ensure!(
            valid(&text) && at <= now + 120_000 && now.saturating_sub(at) <= LIFETIME,
            BAD
        );
        Ok((at, text))
    }
}

#[derive(Default)]
pub(super) struct Inbox {
    dir: Option<PathBuf>,
    records: VecDeque<Stored>,
}

impl Chat {
    fn save_inbox(&self, inbox: &Inbox, records: &VecDeque<Stored>) -> Result<()> {
        let dir = inbox.dir.as_ref().context("收件箱未就绪")?;
        ensure!(!dir.is_symlink(), BAD);
        if records.is_empty() {
            return storage::remove(dir);
        }
        let aad = dir.file_name().context(BAD)?.as_encoded_bytes();
        storage::write_sealed(dir, &self.secret, aad, &serde_json::to_vec(records)?)
            .context("无法保存未读消息，已暂停收信")
    }

    pub(super) fn remove_inbox(&self, r: &mut Room) -> Result<()> {
        let inbox = std::mem::take(&mut r.inbox);
        if let Some(dir) = inbox.dir {
            ensure!(!dir.is_symlink(), BAD);
            storage::remove(&dir)?;
            let _ = fs::remove_dir(dir);
        }
        Ok(())
    }

    // Load after a successful directory sync, never before authentication.
    pub(super) fn refresh_inbox(&self, r: &mut Room) -> Result<()> {
        if !r.directory.global_inbox() {
            return Ok(());
        }
        let mailbox = r.cloud.mailbox.as_ref().context(BAD)?;
        let account = r.directory.account_code().context(BAD)?;
        let key = blake3::derive_key("dchat-lite/inbox/v1", &self.secret.to_bytes());
        let tag = blake3::keyed_hash(&key, format!("{}\n{account}", mailbox.url).as_bytes());
        let dir = self.dir.join(self.room_name(&tag.to_hex()[..32]));
        ensure!(!dir.is_symlink(), BAD);
        let loading = r.inbox.dir.as_ref() != Some(&dir);
        if loading {
            let aad = dir.file_name().context(BAD)?.as_encoded_bytes();
            let records: VecDeque<Stored> = match storage::read_sealed(&dir, &self.secret, aad)? {
                Some(bytes) => serde_json::from_slice(&bytes).context("本机未读消息记录损坏")?,
                None => VecDeque::new(),
            };
            ensure!(
                records.len() <= MAX_RECENT
                    && records
                        .iter()
                        .filter(|m| m.envelope.packet.is_some())
                        .count()
                        <= CAP,
                BAD
            );
            r.inbox = Inbox {
                dir: Some(dir),
                records,
            };
        }
        let own = code(&self.secret.public());
        let mut changed = false;
        let mut restored = Vec::new();
        r.inbox.records.retain(|m| {
            let entry = &m.envelope;
            if now().saturating_sub(m.time) > LIFETIME || !entry.allowed(&r.directory, &own, true) {
                changed = true;
                return false;
            }
            if loading && entry.packet.is_some() {
                if let Ok((at, text)) = entry.open(&self.secret) {
                    restored.push((entry.clone(), at, text));
                } else {
                    changed = true;
                    return false;
                }
            }
            true
        });
        for (entry, at, text) in restored {
            self.deliver_entry(r, entry, at, text, true)?;
        }
        if changed {
            self.save_inbox(&r.inbox, &r.inbox.records)?;
        }
        Ok(())
    }

    fn read_inbox(&self, r: &mut Room, target: &Target) -> Result<()> {
        if r.inbox
            .records
            .iter()
            .any(|m| m.envelope.packet.is_some() && m.envelope.is_for(target))
        {
            let mut next = r.inbox.records.clone();
            for m in &mut next {
                if m.envelope.is_for(target) {
                    m.envelope.packet = None;
                }
            }
            self.save_inbox(&r.inbox, &next)?;
            r.inbox.records = next;
        }
        Ok(())
    }

    pub(super) fn clear_inbox(&self, r: &mut Room, target: &Target) -> Result<()> {
        self.read_inbox(r, target)?;
        r.marks.remove(target);
        Ok(())
    }

    pub(super) fn mark_read(&self, input: Value) -> Result<()> {
        let read: Read = serde_json::from_value(input).context(STALE)?;
        let mut r = self.room.lock().unwrap();
        self.check_lease(&mut r);
        let target = match (read.peer, read.group) {
            (Some(raw), None) => {
                let peer = directory::peer_key(&raw)?;
                ensure!(
                    r.peer == Some(peer) && r.conversation_link(&peer) == read.link.as_deref(),
                    STALE
                );
                Target::Device(peer)
            }
            (None, Some(id)) => {
                ensure!(
                    r.active_group.as_ref() == Some(&id) && read.link.is_none(),
                    STALE
                );
                Target::Group(id)
            }
            _ => anyhow::bail!(STALE),
        };
        let marker = r.marks.get(&target);
        ensure!(marker.map_or("", |m| m.last.as_str()) == read.last, STALE);
        if marker.is_some_and(|m| m.unread != 0) {
            self.read_inbox(&mut r, &target)?;
            r.marks.get_mut(&target).unwrap().unread = 0;
            r.changed();
        }
        Ok(())
    }

    pub fn clear_group(&self, id: &str) -> Result<()> {
        let mut r = self.room.lock().unwrap();
        self.check_lease(&mut r);
        ensure!(r.active_group.as_deref() == Some(id), STALE);
        self.clear_inbox(&mut r, &Target::Group(id.to_owned()))?;
        r.groups.remove(id);
        r.changed();
        Ok(())
    }

    fn deliver_entry(
        &self,
        r: &mut Room,
        entry: Entry,
        at: u64,
        text: String,
        restoring: bool,
    ) -> Result<()> {
        ensure!(
            entry.allowed(&r.directory, &code(&self.secret.public()), restoring),
            STALE
        );
        let target = entry.target()?;
        let mut snapshot = match target {
            Target::Device(peer) => {
                if r.peer == Some(peer) {
                    if !restoring {
                        r.readable()?;
                    }
                    r.snapshot.clone()
                } else {
                    let loaded = self
                        .queue_dir(r, peer)
                        .and_then(|dir| storage::load(&dir, &self.secret, &peer));
                    // Failure to read one pending queue must not prevent
                    // recovery of independently sealed incoming messages.
                    if restoring {
                        loaded.unwrap_or_default()
                    } else {
                        loaded?
                    }
                }
            }
            Target::Group(_) => Snapshot::default(),
        };
        let seen = snapshot.received.contains(&entry.id);
        if !restoring {
            if seen
                || r.inbox.records.iter().any(|m| {
                    m.envelope.id == entry.id
                        && m.envelope.peer == entry.peer
                        && m.envelope.group == entry.group
                        && m.envelope.link == entry.link
                })
            {
                return Ok(());
            }
            let mut next = r.inbox.records.clone();
            next.retain(|m| now().saturating_sub(m.time) <= LIFETIME);
            ensure!(
                next.iter().filter(|m| m.envelope.packet.is_some()).count() < CAP,
                FULL
            );
            if next.len() == MAX_RECENT {
                let i = next
                    .iter()
                    .position(|m| m.envelope.packet.is_none())
                    .context(FULL)?;
                next.remove(i);
            }
            next.push_back(Stored {
                time: at,
                envelope: entry.clone(),
            });
            self.save_inbox(&r.inbox, &next)?;
            // Only publish the in-memory index once the per-device receipt is
            // committed too. A disk error leaves the server copy available.
            if let Target::Device(peer) = target {
                if snapshot.received.len() >= MAX_RECENT {
                    snapshot.received.pop_front();
                }
                snapshot.received.push_back(entry.id.clone());
                if r.peer == Some(peer) {
                    self.commit(r, snapshot.clone())?;
                } else {
                    storage::save(&self.queue_dir(r, peer)?, &self.secret, &peer, &snapshot)?;
                }
            }
            r.inbox.records = next;
        }
        // Wire IDs are scoped to the sender. The panel's read boundary and
        // rendered rows require unique IDs even when two members reuse one.
        let display_id = if entry
            .group
            .as_ref()
            .and_then(|g| r.groups.get(g))
            .is_some_and(|messages| messages.iter().any(|m| m.id == entry.id))
        {
            Uuid::new_v4().to_string()
        } else {
            entry.id
        };
        r.record_incoming(target.clone(), &display_id);
        let message = Message {
            id: display_id,
            mine: false,
            at,
            text,
            sender: entry.group.map(|_| entry.peer),
            status: "delivered",
        };
        match target {
            Target::Device(peer) if r.peer == Some(peer) => r.push(message),
            Target::Device(peer) => {
                let mut history = r.take_history(&peer, &snapshot);
                append(&mut history, message, snapshot.pending.len());
                r.parked.insert(peer, history);
                r.changed();
            }
            Target::Group(id) => {
                append(r.groups.entry(id).or_default(), message, 0);
                r.changed();
            }
        }
        Ok(())
    }

    pub(super) async fn poll_inbox(&self, mailbox: &Mailbox) -> Result<()> {
        let data = mailbox.request(&self.secret, "inbox", json!({})).await?;
        let messages = data["messages"].as_array().context(BAD)?;
        ensure!(messages.len() <= 10, BAD);
        let mut parsed = Vec::new();
        let mut receipts = HashSet::new();
        let mut failed = None;
        for mut value in messages.iter().cloned() {
            let result = (|| {
                let receipt = uuid(value["receipt"].as_str().context(BAD)?)?;
                value.as_object_mut().context(BAD)?.remove("receipt");
                let entry: Entry = serde_json::from_value(value).context(BAD)?;
                entry.target()?;
                ensure!(receipts.insert(receipt), BAD);
                let opened = entry.open(&self.secret);
                Ok((receipt, entry, opened))
            })();
            match result {
                Ok(valid) => parsed.push(valid),
                Err(e) => failed = Some(e),
            }
        }
        let own = code(&self.secret.public());
        let refresh = {
            let r = self.room.lock().unwrap();
            ensure!(mailbox.matches(r.cloud.mailbox.as_ref()), STALE);
            parsed
                .iter()
                .any(|(_, entry, _)| !entry.allowed(&r.directory, &own, false))
        };
        if refresh {
            // A new group or device may have appeared since the last sync.
            self.contacts("refresh", json!({})).await?;
        }
        let mut accepted = Vec::new();
        let mut discarded = 0;
        {
            let mut r = self.room.lock().unwrap();
            ensure!(
                mailbox.matches(r.cloud.mailbox.as_ref()) && r.directory.global_inbox(),
                STALE
            );
            for (receipt, entry, opened) in parsed {
                let Ok((at, text)) = opened else {
                    // Retire unusable packets from a verified sender so ten
                    // corrupt packets cannot block all other conversations.
                    // Never ACK an unresolved relationship or storage error.
                    if !r.directory.syncing() && entry.allowed(&r.directory, &own, false) {
                        accepted.push(receipt);
                        discarded += 1;
                    } else {
                        failed = Some(anyhow::anyhow!(STALE));
                    }
                    continue;
                };
                match self.deliver_entry(&mut r, entry, at, text, false) {
                    Ok(()) => accepted.push(receipt),
                    Err(e) => failed = Some(e),
                }
            }
        }
        if !accepted.is_empty() {
            mailbox
                .request(&self.secret, "inbox_ack", json!({"receipts":accepted}))
                .await
                .context("已收取，未确认服务端清除")?;
            // A burst may collapse into a single signal. Drain the next
            // page only after the current receipts have been committed.
            if accepted.len() == 10 {
                self.inbox_ready.notify_one();
            }
        }
        if let Some(e) = failed {
            return Err(e);
        }
        ensure!(
            discarded == 0,
            "已跳过 {discarded} 条无法验证或已过期的消息"
        );
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_full_and_expired_records_respect_the_current_friendship() -> Result<()> {
        let chat = crate::chat::tests::fresh();
        let sender = SecretKey::generate();
        let peer = sender.public();
        let link = Uuid::new_v4();
        let id = Uuid::new_v4();
        let (pk, sig) = crate::capsule::signed_box(&chat.secret);
        let at = now();
        let text = "private test fixture";
        let packet = crate::capsule::seal_offline_capsule(
            &sender,
            &chat.secret.public(),
            (&pk, &sig),
            &id,
            at,
            text,
        )?;
        let entry = Entry {
            peer: code(&peer),
            link: Some(link.to_string()),
            group: None,
            id: id.to_string(),
            packet: Some(B64.encode(packet)),
        };
        assert_eq!(entry.open(&chat.secret)?, (at, text.to_owned()));
        let dir = chat.dir.join("test-inbox");
        {
            let mut r = chat.room.lock().unwrap();
            r.directory.set_queue_contact(&peer, link);
            r.inbox.dir = Some(dir.clone());
            let mut unrelated = entry.clone();
            unrelated.link = Some(Uuid::new_v4().to_string());
            assert!(chat
                .deliver_entry(&mut r, unrelated, at, text.into(), false)
                .is_err());
            let mut mixed = entry.clone();
            mixed.group = Some(Uuid::new_v4().to_string());
            assert!(mixed.target().is_err());
            for _ in 0..CAP {
                let mut item = entry.clone();
                item.id = Uuid::new_v4().to_string();
                r.inbox.records.push_back(Stored {
                    time: at,
                    envelope: item,
                });
            }
            assert!(chat
                .deliver_entry(&mut r, entry.clone(), at, text.into(), false)
                .is_err());
            assert!(r.parked.is_empty() && r.marks.is_empty());
            r.inbox.records[0].time = at - LIFETIME - 1;
            chat.deliver_entry(&mut r, entry.clone(), at, text.into(), false)?;
            chat.deliver_entry(&mut r, entry.clone(), at, text.into(), false)?;
            assert_eq!(r.inbox.records.len(), CAP);
            assert_eq!(r.parked[&peer].len(), 1);
            let bytes = fs::read(dir.join("outbox"))?;
            for s in [
                text,
                &entry.id,
                &entry.peer,
                entry.packet.as_deref().unwrap(),
            ] {
                assert!(!bytes.windows(s.len()).any(|b| b == s.as_bytes()));
            }
            assert!(storage::read_sealed(&dir, &chat.secret, b"another-account").is_err());
            assert!(storage::read_sealed(&dir, &SecretKey::generate(), b"test-inbox").is_err());
            chat.switch_locked(&mut r, Some(peer))?;
            r.directory.active = Some(peer);
        }
        let read = json!({"peer":code(&peer),"link":link,"lastId":id});
        chat.mark_read(read)?;
        let mut r = chat.room.lock().unwrap();
        assert!(r.inbox.records.iter().all(|m| m.envelope.packet.is_none()));
        chat.deliver_entry(&mut r, entry, at, text.into(), false)?;
        assert_eq!(r.messages.len(), 1);
        assert_eq!(r.conversations()[0]["unread"], 0);
        chat.remove_inbox(&mut r)?;
        assert!(!dir.exists());
        fs::remove_dir_all(&chat.dir)?;
        Ok(())
    }
}
