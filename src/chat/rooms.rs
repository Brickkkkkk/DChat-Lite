//! Only the selected peer owns a network session. Keep inactive history in
//! memory; restore pending texts and receipt IDs from the committed queue.
use super::*;

impl Room {
    pub(super) fn mail_allowed(&self) -> bool {
        self.peer.is_some_and(|p| self.directory.allows_mail(&p))
    }

    // A cloud send may finish after the user opened a different conversation.
    // Match both the original device and message ID, even if the UI moved on.
    pub(super) fn finish_send(&mut self, peer: PublicKey, id: &str, status: &'static str) {
        if self.peer == Some(peer) {
            self.sending(id, status);
        } else if let Some(messages) = self.parked.get_mut(&peer) {
            if let Some(m) = messages.iter_mut().find(|m| m.mine && m.id == id) {
                m.status = status;
                self.revision += 1;
            }
        }
    }

    pub(super) fn take_history(
        &mut self,
        peer: &PublicKey,
        snapshot: &Snapshot,
    ) -> VecDeque<Message> {
        let mut history = self.parked.remove(peer).unwrap_or_default();
        // Pending items must match the durable queue, even if its file was
        // damaged or removed while this room was inactive.
        let mut pending = snapshot.pending.iter().peekable();
        history.retain(|m| {
            m.status != "pending"
                || pending
                    .next_if(|p| p.id == m.id && p.text == m.text && p.at == m.at)
                    .is_some()
        });
        history.extend(pending.map(Pending::display));
        history
    }
}

impl Chat {
    // The authentication tag lets logout recognize our own cloud queues
    // before any sync, without keeping a plaintext index of friends.
    pub(super) fn room_name(&self, label: &str) -> String {
        let key = blake3::derive_key("dchat-lite/room-owner/v1", &self.secret.to_bytes());
        let tag = blake3::keyed_hash(&key, label.as_bytes());
        format!("room-{label}-{}", &tag.to_hex()[..32])
    }

    fn friend_dir(&self, peer: &PublicKey, relationship: &str) -> PathBuf {
        // The same device can become a friend again after a removal while
        // this app was closed. That is a new queue, including receipt IDs.
        let key = blake3::derive_key("dchat-lite/room-path/v2", &self.secret.to_bytes());
        let label = blake3::Hasher::new_keyed(&key)
            .update(peer.as_bytes())
            .update(relationship.as_bytes())
            .finalize();
        self.dir.join(self.room_name(&label.to_hex()[..32]))
    }

    fn remove_friend_dir(dir: &Path) -> Result<()> {
        // Never follow a symlink into another directory. Leave anything
        // except our two reserved queue files untouched.
        if !dir.is_symlink() {
            storage::remove(dir)?;
            let _ = fs::remove_dir(dir);
        }
        Ok(())
    }

    pub(super) fn remove_cloud_queues(&self) -> Result<()> {
        for entry in fs::read_dir(&self.dir)? {
            let entry = entry?;
            let name = entry.file_name();
            let Some(name) = name.to_str() else { continue };
            let Some((label, _)) = name.strip_prefix("room-").and_then(|s| s.split_once('-'))
            else {
                continue;
            };
            if label.len() == 32 && name == self.room_name(label) && entry.file_type()?.is_dir() {
                Self::remove_friend_dir(&entry.path())?;
            }
        }
        Ok(())
    }

    pub(super) fn queue_dir(&self, r: &Room, peer: PublicKey) -> Result<PathBuf> {
        if r.base == Some(peer) {
            // Keep v0.4's peer and outbox together, even during a cloud chat.
            Ok(self.dir.clone())
        } else {
            let relationship = r
                .directory
                .queue_id(&peer)
                .context("请先刷新并确认好友关系")?;
            let dir = self.friend_dir(&peer, relationship);
            ensure!(!dir.is_symlink(), "联系人队列目录无效");
            Ok(dir)
        }
    }

    // The directory validates membership under this same lock before selection.
    // Never persist a selection: restart must not reconnect to a stale friend.
    pub(super) fn switch_locked(&self, r: &mut Room, next: Option<PublicKey>) -> Result<()> {
        ensure!(next != Some(self.secret.public()), "不能与本机配对");
        if r.peer == next {
            if r.active_group.take().is_some() {
                r.revision += 1;
            }
            return Ok(());
        }
        let (snapshot, error, messages) = if let Some(peer) = next {
            let dir = self.queue_dir(r, peer)?;
            let (snapshot, error) = Room::restore(&dir, &self.secret, Some(&peer));
            let messages = r.take_history(&peer, &snapshot);
            (snapshot, error, messages)
        } else {
            (Snapshot::default(), None, VecDeque::new())
        };
        // Closing a P2P stream returns its unacknowledged head to "pending".
        // A late receipt can no longer pass the session-ID check in drain().
        r.drop_connection();
        if let Some(old) = r.peer {
            if !r.messages.is_empty() {
                // The validated directory bounds the total number of devices.
                // Evicting a parked peer would silently discard unread messages.
                r.parked.insert(old, std::mem::take(&mut r.messages));
            }
        }
        r.snapshot = snapshot;
        r.queue_error = error;
        r.messages = messages;
        r.peer = next;
        r.active_group = None;
        let next_check = r.cloud.next_check;
        r.cloud.contact_changed();
        if r.directory.global_inbox() {
            r.cloud.next_check = next_check;
        }
        r.revision += 1;
        self.change.send_replace(next);
        Ok(())
    }

    // A confirmed removal applies to this device only. If the same key was
    // also the manual pair, dropping the persisted peer prevents silent rejoin.
    pub(super) fn forget_locked(&self, r: &mut Room, peer: PublicKey) -> Result<()> {
        let base = r.base == Some(peer);
        if base {
            fs::remove_file(self.dir.join("peer")).context("无法删除本机配对")?;
            r.base = None;
        }
        if r.peer == Some(peer) {
            r.messages.clear();
            self.switch_locked(r, None)?;
        }
        r.parked.remove(&peer);
        self.clear_inbox(r, &inbox::Target::Device(peer))?;
        r.revision += 1;
        if base {
            storage::remove(&self.dir).context("配对已移除，无法清除本机待发队列")?;
        }
        if let Some(id) = r.directory.queue_id(&peer) {
            Self::remove_friend_dir(&self.friend_dir(&peer, id))
                .context("好友已移除，无法清除本机待发队列")?;
        }
        Ok(())
    }
}
