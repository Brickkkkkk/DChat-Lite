use super::*;
use crate::mailbox::{invitation, Mailbox};
use std::time::Instant;

#[derive(Default)]
pub(super) struct Cloud {
    mailbox: Option<Mailbox>,
    busy: bool,
    status: String,
    next_check: Option<Instant>,
    epoch: u64,
}

impl Cloud {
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
        self.next_check = None;
    }
}
impl Chat {
    fn finish(&self, outcome: Result<()>, status: &str) -> Result<()> {
        let mut r = self.room.lock().unwrap();
        r.cloud.busy = false;
        r.cloud.status = match &outcome {
            Ok(_) => status.to_string(),
            Err(e) => e.to_string(),
        };
        r.revision += 1;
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
            r.cloud.busy = true;
            r.revision += 1;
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
            fs::remove_file(self.dir.join("mailbox")).context("本机信箱设置删除失败")?;
            r.cloud.mailbox = None;
            r.cloud.contact_changed();
            r.cloud.busy = true;
            r.revision += 1;
            mailbox
        };
        self.finish(
            mailbox
                .leave(&self.secret)
                .await
                .context("本机已断开，未确认服务端注销。请联系信箱管理员"),
            "本机已退出私有信箱",
        )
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
            r.peer == Some(peer) && r.cloud.epoch == epoch
        };
        ensure!(current(), "绑定已变更");
        let packet = mailbox
            .prepare(&self.secret, &peer, &id, at, &wire.text)
            .await?;
        ensure!(current(), "绑定已变更");
        mailbox.queue(&self.secret, &peer, &id, packet).await
    }
    // The visible local panel ticks once per state read. Take a maximum of
    // one automatic batch per minute across panels, never while unattended.
    pub fn check_mail(self: &Shared) {
        {
            let mut r = self.room.lock().unwrap();
            if r.peer.is_none()
                || r.cloud.mailbox.is_none()
                || r.cloud.busy
                || r.cloud.next_check.is_some_and(|t| t > Instant::now())
            {
                return;
            }
            r.cloud.next_check = Some(Instant::now() + Duration::from_secs(60));
        }
        let chat = self.clone();
        tokio::spawn(async move {
            let _ = chat.poll().await;
        });
    }
    pub async fn poll(&self) -> Result<()> {
        let (mailbox, peer, epoch) = {
            let mut r = self.room.lock().unwrap();
            ensure!(!r.cloud.busy, "正在收信，请稍候");
            let (mailbox, epoch) = r.cloud.snapshot().context("未启用信箱")?;
            let peer = r.peer.context("请先配对")?;
            r.cloud.busy = true;
            r.cloud.next_check = Some(Instant::now() + Duration::from_secs(60));
            r.revision += 1;
            (mailbox, peer, epoch)
        };
        let result = async {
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
                ensure!(r.cloud.epoch == epoch && r.peer == Some(peer), "绑定已变更");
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
        self.finish(result, "已检查信箱")
    }
}
