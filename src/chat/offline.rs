use super::*;
use crate::mailbox::{invitation, Mailbox};
use std::time::Instant;

#[derive(Default)]
pub(super) struct Cloud {
    pub(super) mailbox: Option<Mailbox>,
    pub(super) busy: bool,
    status: String,
    pub(super) last_check: Option<Instant>,
    pub(super) streaming: bool,
    pub(super) epoch: u64,
}

impl Cloud {
    pub(super) fn due(&self) -> bool {
        let seconds = if self.streaming { 300 } else { 60 };
        self.last_check
            .is_none_or(|last| last.elapsed() >= Duration::from_secs(seconds))
    }
    pub(super) fn load(dir: &Path) -> Self {
        let path = dir.join("mailbox");
        if !path.exists() {
            return Self::default();
        }
        match fs::read_to_string(path)
            .ok()
            .and_then(|url| Mailbox::new(url).ok())
        {
            Some(mailbox) => Self {
                mailbox: Some(mailbox),
                status: "已加入，等待收信".into(),
                ..Self::default()
            },
            None => Self {
                status: "信箱配置无效，已停用。请检查本机的 mailbox 文件".into(),
                ..Self::default()
            },
        }
    }
    pub(super) fn view(&self) -> Value {
        json!({"url":self.mailbox.as_ref().map(|m|&m.url),"busy":self.busy,"status":self.status})
    }
    pub(super) fn snapshot(&self) -> Option<(Mailbox, u64)> {
        Some((self.mailbox.clone()?, self.epoch))
    }
    pub(super) fn contact_changed(&mut self) {
        self.epoch += 1;
        self.last_check = None;
        if self.mailbox.is_some() {
            self.status.clear();
        }
    }
}
impl Chat {
    pub(super) fn finish(&self, outcome: Result<()>, status: &str) -> Result<()> {
        self.finish_at(outcome, status, None)
    }
    fn finish_at(&self, outcome: Result<()>, status: &str, epoch: Option<u64>) -> Result<()> {
        let mut r = self.room.lock().unwrap();
        r.cloud.busy = false;
        if epoch.is_none_or(|e| e == r.cloud.epoch) {
            r.cloud.status = match &outcome {
                Ok(_) => status.to_string(),
                Err(e) => e.to_string(),
            };
        }
        r.changed();
        outcome
    }
    pub async fn join(&self, text: String) -> Result<()> {
        let invite = invitation(&text).context("邀请格式或地址无效，请核对后重试")?;
        let mailbox = Mailbox::new(invite.url.clone())?;
        let path = self.dir.join("mailbox");
        {
            let mut r = self.room.lock().unwrap();
            ensure!(
                r.cloud.mailbox.is_none() && !path.exists(),
                "请先断开当前信箱"
            );
            ensure!(!r.cloud.busy, "请等待信箱操作完成");
            ensure!(!r.directory.login_pending(), "请先取消邮箱登录");
            r.cloud.busy = true;
            r.changed();
        }
        let result = async {
            mailbox.enroll(&self.secret, invite).await?;
            if let Err(e) = private_file(&path, mailbox.url.as_bytes()) {
                let _ = mailbox.leave(&self.secret).await;
                return Err(e).context("无法保存信箱地址，请重新邀请");
            }
            let mut r = self.room.lock().unwrap();
            r.cloud.mailbox = Some(mailbox);
            r.cloud.contact_changed();
            Ok(())
        }
        .await;
        self.finish(result, "已加入私有信箱")
    }
    pub async fn leave(&self) -> Result<()> {
        let mailbox = {
            let mut r = self.room.lock().unwrap();
            ensure!(!r.cloud.busy, "请等待信箱操作完成");
            let mailbox = r.cloud.mailbox.clone().context("未启用信箱")?;
            self.before_leave(&mut r)?;
            fs::remove_file(self.dir.join("mailbox")).context("本机信箱设置删除失败")?;
            r.cloud.mailbox = None;
            r.cloud.contact_changed();
            r.cloud.busy = true;
            r.changed();
            mailbox
        };
        let outcome = match mailbox.leave(&self.secret).await {
            Err(e) if e.is::<crate::mailbox::NotEnrolled>() => Ok(()),
            result => result.context("本机已断开，未确认服务端退出。请联系信箱管理员"),
        };
        self.finish(outcome, "本机已退出私有信箱")
    }
    pub(super) async fn queue(
        &self,
        mailbox: Mailbox,
        epoch: u64,
        peer: &str,
        wire: &Wire,
        at: u64,
    ) -> Result<()> {
        let peer = key(peer)?;
        let id = Uuid::parse_str(&wire.id)?;
        let current = || {
            let r = self.room.lock().unwrap();
            r.peer == Some(peer) && r.cloud.epoch == epoch && r.mail_allowed()
        };
        ensure!(current(), "绑定已变更");
        let packet = self.checked(
            &mailbox,
            mailbox
                .prepare(&self.secret, &peer, &id, at, &wire.text)
                .await,
        )?;
        ensure!(current(), "绑定已变更");
        self.checked(
            &mailbox,
            mailbox.queue(&self.secret, &peer, &id, packet).await,
        )
    }
    // All panels and conversations share one fallback schedule. A failed
    // stream shortens the interval immediately, even after a recent poll.
    pub fn check_mail(self: &Shared) {
        {
            let mut r = self.room.lock().unwrap();
            if !(r.directory.global_inbox() || r.mail_allowed())
                || r.directory.initial_sync_pending()
                || r.cloud.mailbox.is_none()
                || r.cloud.busy
                || !r.cloud.due()
            {
                return;
            }
            r.cloud.last_check = Some(Instant::now());
        }
        let chat = self.clone();
        tokio::spawn(async move {
            let _ = chat.poll().await;
        });
    }
    pub async fn poll(&self) -> Result<()> {
        self.poll_for(false).await
    }

    pub(super) async fn poll_hint(&self) {
        let _ = self.poll_for(true).await;
    }

    async fn poll_for(&self, hinted: bool) -> Result<()> {
        let (mailbox, peer, epoch) = {
            let mut r = self.room.lock().unwrap();
            if hinted {
                if !r.directory.global_inbox()
                    || *self.panel_until.borrow() <= tokio::time::Instant::now()
                {
                    return Ok(());
                }
                if r.cloud.busy || r.directory.syncing() {
                    self.inbox_ready.notify_one();
                    return Ok(());
                }
            }
            ensure!(!r.cloud.busy, "正在收信，请稍候");
            let (mailbox, epoch) = r.cloud.snapshot().context("未启用信箱")?;
            let peer = if r.directory.global_inbox() {
                None
            } else {
                ensure!(r.mail_allowed(), "请先互加好友再通过云端收信");
                Some(r.peer.context("请先配对")?)
            };
            r.cloud.busy = true;
            r.cloud.last_check = Some(Instant::now());
            r.changed();
            (mailbox, peer, epoch)
        };
        let result = async {
            let Some(peer) = peer else {
                return self.poll_inbox(&mailbox).await;
            };
            let packets = mailbox.poll(&self.secret, &peer).await?;
            let mut ids = Vec::new();
            let mut rejected = false;
            for packet in packets {
                let Ok((at, text)) = packet.open(&self.secret, &peer) else {
                    rejected = true;
                    continue;
                };
                if !valid(&text) {
                    rejected = true;
                    continue;
                }
                let mut r = self.room.lock().unwrap();
                ensure!(
                    r.cloud.epoch == epoch && r.peer == Some(peer) && r.mail_allowed(),
                    "绑定已变更"
                );
                self.receive(&mut r, packet.id.to_string(), text, at)?;
                ids.push(packet.id);
            }
            if !ids.is_empty() {
                mailbox
                    .ack(&self.secret, &peer, &ids)
                    .await
                    .context("已收取，未确认服务端清除")?;
            }
            ensure!(!rejected, "已忽略无法核实或已过期的消息");
            Ok(())
        }
        .await;
        self.finish_at(
            self.checked(&mailbox, result),
            "已检查信箱",
            peer.map(|_| epoch),
        )
    }
}
