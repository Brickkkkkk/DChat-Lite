//! A P2P send is accepted only after an encrypted local commit. Each session
//! has one writer. The receiver and heartbeat run concurrently with that writer.
use super::*;

const READ_ERROR: &str = "本机队列损坏或与配对不符，已暂停收发。请检查本机文件，或清空记录后重试。";
const WRITE_ERROR: &str = "无法更新本机待发队列，请检查磁盘空间和目录权限。";

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum QueueError {
    Read,
    Write,
}
impl QueueError {
    pub(super) fn message(self) -> &'static str {
        match self {
            Self::Read => READ_ERROR,
            Self::Write => WRITE_ERROR,
        }
    }
}

impl Pending {
    pub(super) fn display(&self) -> Message {
        Message {
            id: self.id.clone(),
            mine: true,
            sender: None,
            text: self.text.clone(),
            at: self.at,
            status: "pending",
        }
    }
}

impl Room {
    pub(super) fn restore(
        dir: &Path,
        sk: &SecretKey,
        peer: Option<&PublicKey>,
    ) -> (Snapshot, Option<QueueError>) {
        let Some(peer) = peer else {
            return (Snapshot::default(), None);
        };
        match storage::load(dir, sk, peer) {
            Ok(s) => (s, None),
            Err(_) => (Snapshot::default(), Some(QueueError::Read)),
        }
    }
    pub(super) fn readable(&self) -> Result<()> {
        ensure!(self.queue_error != Some(QueueError::Read), "{READ_ERROR}");
        Ok(())
    }
    pub(super) fn sending(&mut self, id: &str, status: &'static str) {
        if let Some(m) = self.messages.iter_mut().find(|m| m.mine && m.id == id) {
            m.status = status;
            self.revision += 1;
        }
        self.trim_history();
    }
    // Pending items must remain visible and cancellable even under a stream
    // of incoming messages. Only completed history is allowed to roll off.
    pub(super) fn trim_history(&mut self) {
        while self.messages.len() > CAP + self.snapshot.pending.len() {
            let Some(i) = self
                .messages
                .iter()
                .position(|m| !matches!(m.status, "pending" | "sending"))
            else {
                break;
            };
            self.messages.remove(i);
        }
    }
    pub(super) fn matches_connection(&self, c: &Connection) -> bool {
        self.peer == Some(c.remote_id())
            && self.live().map(Connection::stable_id) == Some(c.stable_id())
    }
}

impl Chat {
    // Callers hold the same room lock across validation and the atomic rename.
    // No lock crosses a network await. Failure leaves the last snapshot intact.
    pub(super) fn commit(&self, r: &mut Room, next: Snapshot) -> Result<()> {
        r.readable()?;
        let peer = r.peer.context("请先配对")?;
        let dir = self.queue_dir(r, peer)?;
        if storage::save(&dir, &self.secret, &peer, &next).is_err() {
            r.queue_error = Some(QueueError::Write);
            r.revision += 1;
            anyhow::bail!("{WRITE_ERROR}");
        }
        r.snapshot = next;
        r.queue_error = None;
        r.revision += 1;
        Ok(())
    }
    pub(super) fn enqueue(&self, r: &mut Room, wire: Wire, at: u64) -> Result<()> {
        ensure!(
            r.snapshot.pending.len() < CAP,
            "本机已有 100 条待发消息，请先等待送达或取消部分消息"
        );
        let item = Pending {
            id: wire.id,
            text: wire.text,
            at,
        };
        let m = item.display();
        let mut next = r.snapshot.clone();
        next.pending.push_back(item);
        self.commit(r, next)?;
        r.push(m);
        self.wake.notify_one();
        Ok(())
    }
    pub fn cancel(&self, peer: &str, id: &str) -> Result<()> {
        let mut r = self.room.lock().unwrap();
        ensure!(
            r.peer.as_ref().map(code).as_deref() == Some(peer),
            "绑定已变更，请刷新"
        );
        ensure!(r.in_flight.as_deref() != Some(id), "正在发送，无法取消");
        let mut next = r.snapshot.clone();
        let i = next
            .pending
            .iter()
            .position(|p| p.id == id)
            .context("这条消息已不在待发队列中")?;
        next.pending.remove(i);
        self.commit(&mut r, next)?;
        r.messages.retain(|m| !m.mine || m.id != id);
        Ok(())
    }
    fn clear_locked(&self, r: &mut Room) -> Result<()> {
        ensure!(r.active_group.is_none(), "会话已变更，请刷新");
        if let Some(peer) = r.peer {
            self.clear_inbox(r, &inbox::Target::Device(peer))?;
        }
        // Keep only receipt IDs on a normal clear. A retry after a lost ACK
        // must not bring a cleared message back into the conversation.
        if r.snapshot.received.is_empty() {
            if let Some(peer) = r.peer {
                storage::remove(&self.queue_dir(r, peer)?)
                    .context("无法清除待发队列，本机记录已保留")?;
            } else if r.base.is_none() {
                storage::remove(&self.dir).context("无法清除本机旧队列")?;
            }
            r.snapshot = Snapshot::default();
        } else if !r.snapshot.pending.is_empty() {
            let next = Snapshot {
                pending: VecDeque::new(),
                received: r.snapshot.received.clone(),
            };
            self.commit(r, next)?;
        }
        if r.in_flight.is_some() {
            r.drop_connection();
        }
        r.queue_error = None;
        r.messages.clear();
        r.revision += 1;
        Ok(())
    }
    #[cfg(test)]
    pub fn clear(&self) -> Result<()> {
        self.clear_locked(&mut self.room.lock().unwrap())
    }
    pub fn clear_for(&self, peer: Option<&str>) -> Result<()> {
        let mut r = self.room.lock().unwrap();
        ensure!(
            r.peer.as_ref().map(code).as_deref() == peer,
            "绑定已变更，请刷新"
        );
        self.clear_locked(&mut r)
    }
    // Record only a bounded set of IDs, never received text. An ACK lost to
    // disconnection can then be repeated without displaying the message twice.
    pub(super) fn receive(&self, r: &mut Room, id: String, text: String, at: u64) -> Result<()> {
        if r.snapshot.received.contains(&id) {
            return Ok(());
        }
        let mut next = r.snapshot.clone();
        if next.received.len() >= 1024 {
            next.received.pop_front();
        }
        next.received.push_back(id.clone());
        self.commit(r, next)?;
        let peer = r.peer.context("请先配对")?;
        r.record_incoming(inbox::Target::Device(peer), &id);
        r.push(Message {
            id,
            mine: false,
            sender: None,
            text,
            at,
            status: "delivered",
        });
        Ok(())
    }
    pub(super) async fn drain(&self, c: &Connection) -> Result<()> {
        loop {
            let wire = {
                let mut r = self.room.lock().unwrap();
                self.check_lease(&mut r);
                ensure!(r.matches_connection(c), "连接已变更");
                let wire = r.snapshot.pending.front().map(|p| Wire {
                    id: p.id.clone(),
                    text: p.text.clone(),
                });
                if let Some(w) = &wire {
                    r.in_flight = Some(w.id.clone());
                    r.sending(&w.id, "sending");
                }
                wire
            };
            let Some(wire) = wire else {
                self.wake.notified().await;
                continue;
            };
            // Failed or ambiguous delivery tears down this session, retaining
            // the head and its original ID until the next authenticated link.
            timeout(DEADLINE, send_wire(c, &wire)).await??;
            let mut r = self.room.lock().unwrap();
            ensure!(
                r.matches_connection(c)
                    && r.in_flight.as_deref() == Some(&wire.id)
                    && r.snapshot.pending.front().is_some_and(|p| p.id == wire.id),
                "队列已变更"
            );
            let mut next = r.snapshot.clone();
            next.pending.pop_front();
            self.commit(&mut r, next)?;
            r.in_flight = None;
            r.sending(&wire.id, "delivered");
        }
    }
}
