//! Each friendship has one profile and zero or more addressable devices.
//! Authorizations and email challenges stay in memory.
mod groups;
mod login;
use super::*;
use crate::mailbox::{invitation, Mailbox};
use std::{collections::HashSet, time::Instant};

const SYNC_AFTER: Duration = Duration::from_secs(90);
const LEASE: Duration = Duration::from_secs(180);
const MAX_DEVICES: usize = 5;

#[derive(Default)]
pub(super) struct Directory {
    pub(super) active: Option<PublicKey>,
    next_sync: Option<Instant>,
    authorized_until: Option<Instant>,
    pending: Option<login::Pending>,
    revoked: bool,
    busy: bool,
    data: Option<List>,
    error: String,
}

#[derive(Deserialize, Serialize)]
struct Profile {
    peer: String,
    name: String,
    code: String,
}
#[derive(Deserialize, Serialize)]
struct Contact {
    peer: String,
    name: String,
    id: String,
    devices: Vec<String>,
}
#[derive(Deserialize, Serialize, Default)]
struct List {
    me: Option<Profile>,
    #[serde(default)]
    devices: Vec<String>,
    friends: Vec<Contact>,
    incoming: Vec<Contact>,
    outgoing: Vec<Contact>,
    #[serde(default)]
    groups: Vec<groups::Group>,
    #[serde(skip)]
    supports_inbox: bool,
    // A device-scoped read capability, deliberately excluded from UI state.
    #[serde(skip)]
    signal: Option<String>,
}

fn name_ok(name: &str) -> bool {
    display_name(name, 20)
}

fn display_name(name: &str, max: usize) -> bool {
    !name.trim().is_empty()
        && name.chars().count() <= max
        && !name.chars().any(|c| {
            c.is_control()
                || matches!(c,
            '\u{061c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' |
            '\u{2060}'..='\u{206f}' | '\u{feff}')
        })
}

fn friend_code(raw: &str) -> Result<String> {
    let s = raw.trim().replace([' ', '-'], "").to_ascii_lowercase();
    ensure!(
        s.len() == 16 && s.bytes().all(|b| b.is_ascii_hexdigit()),
        "请输入 16 位好友码"
    );
    Ok(s)
}
pub(super) fn peer_key(raw: &str) -> Result<PublicKey> {
    let pk = key(raw).context("设备码无效")?;
    ensure!(code(&pk) == raw, "设备码无效");
    Ok(pk)
}

impl List {
    fn read(mut value: Value, own: &PublicKey) -> Result<Self> {
        const BAD: &str = "好友列表无效，请核对信箱版本";
        ensure!(value.get("me").is_some(), BAD);
        // v0.5 emitted only a peer. An explicitly empty devices array
        // means an account with no usable device, never a legacy fallback.
        for field in ["friends", "incoming", "outgoing"] {
            for row in value
                .get_mut(field)
                .and_then(Value::as_array_mut)
                .context(BAD)?
            {
                if row.get("devices").is_none() {
                    let peer = row.get("peer").context(BAD)?.clone();
                    row["devices"] = json!([peer]);
                }
            }
        }
        let supports_inbox = value.get("groups").is_some();
        let signal = value
            .get("signal")
            .and_then(Value::as_str)
            .filter(|url| signals::valid_endpoint(url))
            .map(str::to_owned);
        let mut list: Self = serde_json::from_value(value).context(BAD)?;
        list.signal = signal;
        list.supports_inbox = supports_inbox;
        if let Some(me) = &list.me {
            ensure!(
                me.peer == code(own) && name_ok(&me.name) && friend_code(&me.code)? == me.code,
                BAD
            );
        }
        let count = list.friends.len() + list.incoming.len() + list.outgoing.len();
        // Server caps friendships plus requests per profile.
        ensure!(count < 40 && (count == 0 || list.me.is_some()), BAD);
        let mut seen = HashSet::new();
        if list.devices.is_empty() {
            seen.insert(*own);
        } else {
            ensure!(list.me.is_some() && list.devices.len() <= MAX_DEVICES, BAD);
            for pk in &list.devices {
                ensure!(seen.insert(peer_key(pk)?), BAD);
            }
            ensure!(seen.contains(own), BAD);
        }
        let mut ids = HashSet::new();
        for other in list
            .friends
            .iter()
            .chain(&list.incoming)
            .chain(&list.outgoing)
        {
            let id = Uuid::parse_str(&other.id).context(BAD)?;
            ensure!(
                id.get_version_num() == 4
                    && id.to_string() == other.id
                    && ids.insert(id)
                    && name_ok(&other.name)
                    && other.devices.len() <= MAX_DEVICES,
                BAD
            );
            if other.devices.is_empty() {
                ensure!(seen.insert(peer_key(&other.peer)?), BAD);
            } else {
                ensure!(other.devices.contains(&other.peer), BAD);
                for pk in &other.devices {
                    ensure!(seen.insert(peer_key(pk)?), BAD);
                }
            }
        }
        list.validate_groups(own, &mut ids)?;
        Ok(list)
    }
    fn has_device(&self, peer: &str, id: &str) -> bool {
        self.friends
            .iter()
            .any(|item| item.id == id && item.devices.iter().any(|pk| pk == peer))
    }
}

impl Directory {
    pub(super) fn subscription(&self) -> Option<(&str, Instant)> {
        if !self.global_inbox() {
            return None;
        }
        Some((
            self.data.as_ref()?.signal.as_deref()?,
            self.authorized_until?,
        ))
    }
    // On restart a saved manual pair may also be a friend. Wait for the
    // first directory response before choosing legacy versus shared polling.
    pub(super) fn initial_sync_pending(&self) -> bool {
        self.data.is_none() && (self.busy || (self.next_sync.is_some() && self.error.is_empty()))
    }

    // Only accepted friendships have durable queues. Pending requests and
    // unsynced directories must never select a queue by device key alone.
    pub(super) fn queue_id(&self, peer: &PublicKey) -> Option<&str> {
        let peer = code(peer);
        self.data
            .as_ref()?
            .friends
            .iter()
            .find(|f| f.devices.contains(&peer))
            .map(|f| f.id.as_str())
    }

    #[cfg(test)]
    pub(super) fn set_queue_contact(&mut self, peer: &PublicKey, id: Uuid) {
        let friends = &mut self.data.get_or_insert_with(List::default).friends;
        let peer = code(peer);
        friends.retain(|f| f.peer != peer);
        friends.push(Contact {
            devices: vec![peer.clone()],
            peer,
            id: id.to_string(),
            name: "朋友".into(),
        });
    }

    pub(super) fn view(&self) -> Value {
        let empty = List::default();
        let mut view = json!(self.data.as_ref().unwrap_or(&empty));
        if !self
            .data
            .as_ref()
            .is_some_and(|list| list.supports_inbox && list.me.is_some())
        {
            view.as_object_mut().unwrap().remove("groups");
        }
        view["active"] = json!(self.active.as_ref().map(code));
        view["synced"] = json!(self.data.is_some());
        view["busy"] = json!(self.busy);
        view["error"] = json!(self.error);
        view["emailPending"] = json!(self.pending.is_some());
        view["revoked"] = json!(self.revoked);
        view["emailUrl"] = json!(self.pending.as_ref().map(|p| &p.mailbox.url));
        view["emailSession"] = json!(self.pending.as_ref().map(|p| &p.session));
        view["emailMethod"] = json!(self.pending.as_ref().map(|p| p.method));
        view["emailResendInMs"] =
            json!(self.pending.as_ref().and_then(login::Pending::resend_in_ms));
        view
    }

    pub(super) fn allows_mail(&self, peer: &PublicKey) -> bool {
        if self.revoked
            || self
                .authorized_until
                .is_some_and(|expiry| expiry <= Instant::now())
        {
            return false;
        }
        let Some(list) = &self.data else { return true };
        list.me.is_none() || self.queue_id(peer).is_some()
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Registration {
    invite: String,
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    peer: String,
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Revoke {
    peer: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Rename {
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Add {
    code: String,
}

impl Chat {
    // Stop unattended direct sessions if the roster can no longer be checked.
    // A successful refresh permits manual reselection, not auto-reconnect.
    pub(super) fn check_lease(&self, r: &mut Room) {
        if r.directory.expire_login() {
            r.changed();
        }
        if (r.directory.active.is_some() || r.active_group.is_some())
            && r.directory
                .authorized_until
                .is_some_and(|expiry| expiry <= Instant::now())
        {
            let base = r.base;
            if self.switch_locked(r, base).is_err() {
                let _ = self.switch_locked(r, None);
            }
            r.directory.active = None;
            r.directory.error = "设备授权已过期，请联网刷新后重新选择好友".into();
            r.changed();
        }
    }

    // Requests for a revoked login can complete after local logout or after
    // logging in again. Only the original mailbox instance may be detached.
    pub(super) fn checked<T>(&self, mailbox: &Mailbox, result: Result<T>) -> Result<T> {
        if let Err(e) = &result {
            if e.is::<crate::mailbox::NotEnrolled>() || e.is::<crate::mailbox::Denied>() {
                let mut r = self.room.lock().unwrap();
                if mailbox.matches(r.cloud.mailbox.as_ref()) {
                    let base = r.base;
                    if self.switch_locked(&mut r, base).is_err() {
                        self.switch_locked(&mut r, None)?;
                    }
                    r.clear_cloud_history();
                    let _ = self.remove_inbox(&mut r);
                    r.directory = Directory {
                        busy: r.directory.busy,
                        revoked: true,
                        pending: r.directory.pending.take(),
                        next_sync: Some(Instant::now() + SYNC_AFTER),
                        error: e.to_string(),
                        ..Default::default()
                    };
                    r.cloud.contact_changed();
                    // Keep the pinned origin and sealed queues for a later
                    // verified login. Discard results of in-flight requests.
                    if let Some(current) = r.cloud.mailbox.as_mut() {
                        current.invalidate();
                    }
                    r.changed();
                }
            }
        }
        result
    }

    pub(super) fn before_leave(&self, r: &mut Room) -> Result<()> {
        ensure!(!r.directory.busy, "请等待好友操作完成");
        if r.directory.active.is_some() || r.active_group.is_some() {
            let base = r.base;
            self.switch_locked(r, base)?;
            r.directory.active = None;
        }
        r.clear_cloud_history();
        self.remove_inbox(r)?;
        self.remove_cloud_queues()
            .context("无法清除云好友的本机待发队列")?;
        r.directory = Directory::default();
        Ok(())
    }

    // Only one registration/roster mutation may be in flight. The mailbox
    // cannot change under this operation. Do not hold a mutex over the network.
    async fn register_account(&self, input: Registration) -> Result<()> {
        let name = input.name.trim();
        ensure!(name_ok(name), "请使用 1 至 20 个可显示的字符作为昵称");
        let invite = invitation(&input.invite).context("请粘贴管理员签发的完整一次性邀请码")?;
        let mailbox = Mailbox::new(invite.url.clone())?;
        let path = self.dir.join("mailbox");
        {
            let mut r = self.room.lock().unwrap();
            ensure!(
                r.cloud.mailbox.is_none() && !path.exists(),
                "已有信箱，请在原账户设置昵称"
            );
            ensure!(!r.cloud.busy && !r.directory.busy, "请等待当前操作完成");
            ensure!(r.directory.pending.is_none(), "请先取消邮箱登录");
            r.cloud.busy = true;
            r.directory.busy = true;
            r.changed();
        }
        let result = async {
            let data = mailbox.register(&self.secret, invite, Some(name)).await?;
            let list = List::read(data, &self.secret.public())?;
            ensure!(list.me.is_some(), "信箱未返回账户，请核对版本");
            if let Err(error) = private_file(&path, mailbox.url.as_bytes()) {
                let _ = mailbox.leave(&self.secret).await;
                return Err(error).context("无法保存信箱地址，请重新邀请");
            }
            let mut r = self.room.lock().unwrap();
            r.cloud.mailbox = Some(mailbox);
            r.cloud.contact_changed();
            r.directory.next_sync = Some(Instant::now() + SYNC_AFTER);
            self.update_list(&mut r, list, None)
        }
        .await;
        self.end_directory(&result);
        self.finish(result, "已注册，私有信箱可用")
    }

    fn end_directory(&self, outcome: &Result<()>) {
        let mut r = self.room.lock().unwrap();
        r.directory.busy = false;
        r.directory.error = outcome
            .as_ref()
            .err()
            .map(ToString::to_string)
            .unwrap_or_default();
        r.changed();
    }

    fn update_list(&self, r: &mut Room, list: List, removed: Option<&Selection>) -> Result<()> {
        // A stale response never opens a conversation by itself. Only an
        // explicit local removal may erase an independent P2P pairing.
        if let Some(removed) = removed {
            ensure!(
                !list.friends.iter().any(|f| f.id == removed.id),
                "未确认好友已删除，请刷新"
            );
        }
        let mut lost = Vec::new();
        if let Some(prev) = r.directory.data.as_ref() {
            for f in &prev.friends {
                let explicit = removed.is_some_and(|item| f.id == item.id);
                for device in &f.devices {
                    if !list.has_device(device, &f.id) {
                        lost.push((peer_key(device)?, explicit));
                    }
                }
            }
        }
        let mut cleanup = Ok(());
        for (pk, explicit) in lost {
            if r.base != Some(pk) || explicit {
                if let Err(e) = self.forget_locked(r, pk) {
                    cleanup = Err(e);
                }
            }
            if r.directory.active == Some(pk) {
                let base = r.base;
                self.switch_locked(r, base)?;
                r.directory.active = None;
            }
        }
        if r.active_group
            .as_ref()
            .is_some_and(|id| !list.has_group(id))
        {
            let base = r.base;
            self.switch_locked(r, base)?;
        }
        r.groups.retain(|id, _| list.has_group(id));
        r.marks.retain(|target, _| match target {
            inbox::Target::Group(id) => list.has_group(id),
            _ => true,
        });
        let was_global = r.directory.global_inbox();
        r.directory.data = Some(list);
        r.directory.revoked = false;
        r.directory.authorized_until = Some(Instant::now() + LEASE);
        if !was_global && r.directory.global_inbox() {
            r.cloud.last_check = None;
        }
        self.refresh_inbox(r)?;
        cleanup
    }

    pub async fn contacts(&self, action: &str, input: Value) -> Result<()> {
        const BAD: &str = "请核对好友操作参数";
        if action == "read" {
            return self.mark_read(input);
        }
        if action == "group_send" {
            return self.send_group(input).await;
        }
        if matches!(action, "email_start" | "email_login" | "cancel_login") {
            return self.login_action(action, input).await;
        }
        if action == "register" {
            return self
                .register_account(serde_json::from_value(input).context(BAD)?)
                .await;
        }
        let mut selected = None;
        let mut revoke = None;
        let mut group = None;
        let (route, body) = match action {
            "group_open" | "group_create" | "group_leave" => {
                let op = groups::Operation::read(action, input)?;
                let request = op.request();
                group = Some(op);
                request
            }
            "revoke" => {
                let target: Revoke = serde_json::from_value(input).context(BAD)?;
                ensure!(
                    peer_key(&target.peer)? != self.secret.public(),
                    "请使用退出信箱来移除本机"
                );
                revoke = Some(target.peer.clone());
                ("revoke", json!({"peer":target.peer}))
            }
            "profile" => {
                let rename: Rename = serde_json::from_value(input).context(BAD)?;
                let name = rename.name.trim();
                ensure!(name_ok(name), "请使用 1 至 20 个可显示的字符作为昵称");
                ("profile", json!({"name":name}))
            }
            "request" => {
                let add: Add = serde_json::from_value(input).context(BAD)?;
                ("request", json!({"code":friend_code(&add.code)?}))
            }
            "accept" | "decline" | "cancel" | "remove" | "open" => {
                let arg: Selection = serde_json::from_value(input).context(BAD)?;
                let pk = peer_key(&arg.peer)?;
                ensure!(
                    pk != self.secret.public() && Uuid::parse_str(&arg.id).is_ok(),
                    BAD
                );
                let pair = json!({"peer":arg.peer, "id":arg.id});
                selected = Some((pk, arg));
                if action == "open" {
                    ("directory", json!({}))
                } else {
                    (action, pair)
                }
            }
            "refresh" | "back" => {
                ensure!(input == json!({}), BAD);
                ("directory", input)
            }
            _ => anyhow::bail!("未知好友操作"),
        };
        let mailbox = {
            let mut r = self.room.lock().unwrap();
            ensure!(!r.directory.busy, "正在同步好友，请稍后重试");
            if action == "back" {
                let base = r.base;
                self.switch_locked(&mut r, base)?;
                r.directory.active = None;
                r.changed();
                return Ok(());
            }
            let mailbox = r.cloud.mailbox.clone().context("请先登录信箱")?;
            if let Some(op) = &group {
                op.validate(r.directory.data.as_ref().context("请先刷新好友列表")?)?;
            }
            if let Some(peer) = &revoke {
                ensure!(
                    r.directory
                        .data
                        .as_ref()
                        .is_some_and(|list| list.devices.contains(peer)),
                    "设备列表已变更，请刷新"
                );
            }
            if let Some((_, ref arg)) = selected {
                let list = r.directory.data.as_ref().context("请先刷新好友列表")?;
                let collection = match action {
                    "accept" | "decline" => &list.incoming,
                    "cancel" => &list.outgoing,
                    _ => &list.friends,
                };
                ensure!(
                    if action == "open" {
                        list.has_device(&arg.peer, &arg.id)
                    } else {
                        collection
                            .iter()
                            .any(|f| f.peer == arg.peer && f.id == arg.id)
                    },
                    "好友关系或申请已变更，请刷新"
                );
            }
            r.directory.busy = true;
            r.directory.next_sync = Some(Instant::now() + SYNC_AFTER);
            r.changed();
            mailbox
        };
        let result = async {
            let response =
                self.checked(&mailbox, mailbox.request(&self.secret, route, body).await)?;
            let created = response
                .get("group")
                .and_then(Value::as_str)
                .map(str::to_owned);
            let list = List::read(response, &self.secret.public())?;
            let mut r = self.room.lock().unwrap();
            ensure!(
                mailbox.matches(r.cloud.mailbox.as_ref()),
                "信箱已变更，请重新登录"
            );
            if let Some(peer) = &revoke {
                ensure!(
                    !list.devices.is_empty() && !list.devices.contains(peer),
                    "未确认设备已移除，请刷新"
                );
            }
            let removed = selected
                .as_ref()
                .filter(|_| action == "remove")
                .map(|(_, arg)| arg);
            self.update_list(&mut r, list, removed)?;
            if let Some(op) = group {
                if let Some(id) = op.selection(r.directory.data.as_ref().unwrap(), created)? {
                    self.switch_locked(&mut r, None)?;
                    r.directory.active = None;
                    r.active_group = Some(id);
                }
            }
            if let Some((pk, arg)) = selected.filter(|_| action == "open") {
                ensure!(
                    r.directory
                        .data
                        .as_ref()
                        .is_some_and(|l| l.has_device(&arg.peer, &arg.id)),
                    "好友关系或设备已变更，请刷新"
                );
                self.switch_locked(&mut r, Some(pk))?;
                r.directory.active = Some(pk);
            }
            Ok(())
        }
        .await;
        self.end_directory(&result);
        result
    }

    pub fn check_directory(self: &Shared) {
        {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            if r.cloud.mailbox.is_none()
                || r.directory.busy
                || r.directory.next_sync.is_some_and(|t| t > Instant::now())
            {
                return;
            }
            r.directory.next_sync = Some(Instant::now() + SYNC_AFTER);
        }
        let chat = self.clone();
        tokio::spawn(async move {
            let _ = chat.contacts("refresh", json!({})).await;
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn legacy_dormant_and_multi_device_friends_are_distinct() -> Result<()> {
        let own = SecretKey::generate().public();
        let first = code(&SecretKey::generate().public());
        let second = code(&SecretKey::generate().public());
        let id = Uuid::new_v4().to_string();
        let mut body = json!({
            "me":{"peer":code(&own),"name":"自己","code":"12345678abcdef90"},
            "friends":[{"id":id,"peer":first,"name":"朋友"}],
            "incoming":[],"outgoing":[]
        });
        let legacy = List::read(body.clone(), &own)?;
        assert!(legacy.has_device(&first, &id));
        body["friends"][0]["devices"] = json!([]);
        assert!(!List::read(body.clone(), &own)?.has_device(&first, &id));
        body["friends"][0]["devices"] = json!([first, second]);
        let list = List::read(body.clone(), &own)?;
        assert!(list.has_device(&first, &id) && list.has_device(&second, &id));
        body["devices"] = json!([second]);
        assert!(List::read(body.clone(), &own).is_err());
        body["devices"] = json!([code(&own)]);
        for bad in [
            json!(null),
            json!([first, first]),
            json!([second]),
            json!([first, code(&own)]),
        ] {
            body["friends"][0]["devices"] = bad;
            assert!(List::read(body.clone(), &own).is_err());
        }
        Ok(())
    }

    #[tokio::test]
    async fn stale_authorization_falls_back_without_erasing_queues_or_reopening_a_device(
    ) -> Result<()> {
        let a = crate::chat::tests::fresh();
        let base = SecretKey::generate().public();
        let friend = SecretKey::generate().public();
        let id = Uuid::new_v4();
        a.pair(&code(&base))?;
        a.send(&code(&base), "manual".into()).await?;
        {
            let mut r = a.room.lock().unwrap();
            r.directory.set_queue_contact(&friend, id);
            a.switch_locked(&mut r, Some(friend))?;
            r.directory.active = Some(friend);
        }
        a.send(&code(&friend), "pending".into()).await?;
        let old_revision = a.view()["revision"].as_str().unwrap().to_string();
        a.room.lock().unwrap().directory.authorized_until = Some(Instant::now());
        let expired = a
            .delta(Some(&old_revision))
            .expect("lease expiry must change panel revision");
        assert_eq!(expired["peer"], code(&base));
        assert_eq!(expired["messages"][0]["text"], "manual");
        assert!(expired["directory"]["active"].is_null());
        assert!(a.send(&code(&friend), "stale".into()).await.is_err());
        {
            let mut r = a.room.lock().unwrap();
            let fresh = r.directory.data.take().unwrap();
            a.update_list(&mut r, fresh, None)?;
            assert_eq!(r.peer, Some(base));
            a.switch_locked(&mut r, Some(friend))?;
            r.directory.active = Some(friend);
        }
        assert_eq!(a.view()["messages"][0]["text"], "pending");
        let old = Mailbox::new("https://sample.run.app".into())?;
        let current = Mailbox::new(old.url.clone())?;
        a.room.lock().unwrap().cloud.mailbox = Some(current.clone());
        assert!(a
            .checked::<()>(&old, Err(crate::mailbox::NotEnrolled.into()))
            .is_err());
        assert_eq!(a.view()["peer"], code(&friend));
        assert!(a
            .checked::<()>(&current, Err(crate::mailbox::NotEnrolled.into()))
            .is_err());
        assert_eq!(a.view()["peer"], code(&base));
        assert_eq!(a.view()["directory"]["revoked"], true);
        fs::remove_dir_all(&a.dir)?;
        Ok(())
    }

    #[test]
    fn validates_summaries_and_sanitizes_responses() -> Result<()> {
        let pk = SecretKey::generate().public();
        let other = SecretKey::generate().public();
        let row = json!({"peer":code(&other),"name":"朋友","id":Uuid::new_v4()});
        let mut body = json!({"me":{"peer":code(&pk),"name":"夏日","code":"12345678abcdef90"},"friends":[row],"incoming":[],"outgoing":[],"ignore":"not for ui"});
        assert!(serde_json::to_value(List::read(body.clone(), &pk)?)?
            .get("ignore")
            .is_none());
        assert!(List::read(body.clone(), &other).is_err());
        body["incoming"] = json!([row]);
        assert!(List::read(body.clone(), &pk).is_err());
        body["incoming"] = json!([]);
        body["me"]["name"] = json!("a\u{202e}b");
        assert!(List::read(body, &pk).is_err());
        assert_eq!(friend_code("1234-5678 ABCD EF90")?, "12345678abcdef90");
        assert!(friend_code("dchat-invite-v1.test").is_err());
        Ok(())
    }
}
