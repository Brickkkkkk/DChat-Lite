//! The panel receives only an opaque local session handle and the mail
//! service origin. It cannot submit a different email, challenge or endpoint
//! alongside a login link.
use super::*;

const LIFETIME: Duration = Duration::from_secs(600);

#[derive(Clone)]
pub(super) struct Pending {
    pub(super) mailbox: Mailbox,
    pub(super) session: Uuid,
    email: String,
    challenge: String,
    expires: Instant,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    url: String,
    email: String,
    #[serde(default)]
    invite: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    session: Uuid,
    #[serde(default)]
    name: String,
    link: String,
}

fn email_ok(email: &str) -> bool {
    email.len() <= 254
        && email.bytes().all(|b| b.is_ascii_graphic())
        && email.split_once('@').is_some_and(|(local, domain)| {
            !local.is_empty() && local.len() <= 64 && !domain.contains('@') && domain.contains('.')
        })
}

fn link_ok(link: &str) -> bool {
    if link.len() > 4096
        || !link.starts_with("https://")
        || link.contains('\\')
        || !link.bytes().all(|b| b.is_ascii_graphic())
    {
        return false;
    }
    let Ok(url) = reqwest::Url::parse(link) else {
        return false;
    };
    let Some(host) = url.host_str() else {
        return false;
    };
    url.username().is_empty()
        && url.password().is_none()
        && url.port().is_none()
        && (host.ends_with(".firebaseapp.com") || host.ends_with(".web.app"))
        && matches!(url.path(), "/__/auth/action" | "/__/auth/links")
        && url.query().is_some_and(|q| !q.is_empty())
}

impl Directory {
    pub(super) fn expire_login(&mut self) -> bool {
        if !self.busy
            && self
                .pending
                .as_ref()
                .is_some_and(|p| p.expires <= Instant::now())
        {
            self.pending = None;
            self.error = "邮箱验证请求已过期，请重新获取邮件".into();
            return true;
        }
        false
    }

    pub(in crate::chat) fn login_pending(&self) -> bool {
        self.pending.is_some()
    }
}

impl Chat {
    pub(super) async fn login_action(&self, action: &str, input: Value) -> Result<()> {
        const BAD: &str = "请核对邮箱登录参数";
        match action {
            "email_start" => {
                self.start_email(serde_json::from_value(input).context(BAD)?)
                    .await
            }
            "email_login" => {
                self.complete_email(serde_json::from_value(input).context(BAD)?)
                    .await
            }
            "cancel_login" => {
                ensure!(input == json!({}), BAD);
                let mut r = self.room.lock().unwrap();
                ensure!(!r.directory.busy, "请等待当前操作完成");
                r.directory.pending = None;
                r.directory.error.clear();
                r.revision += 1;
                Ok(())
            }
            _ => anyhow::bail!(BAD),
        }
    }

    fn start_login_locked(&self, r: &mut Room, mailbox: &Mailbox) -> Result<()> {
        ensure!(!r.cloud.busy && !r.directory.busy, "请等待当前操作完成");
        if let Some(current) = r.cloud.mailbox.as_ref() {
            ensure!(
                current.url == mailbox.url,
                "请先退出当前信箱，再使用其他信箱登录"
            );
        } else {
            ensure!(!self.dir.join("mailbox").exists(), "请先检查本机信箱配置");
        }
        r.directory.busy = true;
        r.cloud.busy = true;
        r.revision += 1;
        Ok(())
    }

    async fn start_email(&self, start: Start) -> Result<()> {
        let email = start.email.trim().to_ascii_lowercase();
        ensure!(email_ok(&email), "请核对邮箱地址");
        let mailbox = Mailbox::new(start.url.trim().to_string())?;
        let invite = if start.invite.trim().is_empty() {
            None
        } else {
            Some(invitation(&start.invite).context("请粘贴完整的一次性邀请")?)
        };
        {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            ensure!(r.directory.pending.is_none(), "请先取消上一次邮箱登录");
            self.start_login_locked(&mut r, &mailbox)?;
        }
        let result = async {
            let challenge = mailbox.email_start(&self.secret, &email, invite).await?;
            self.room.lock().unwrap().directory.pending = Some(Pending {
                mailbox,
                email,
                challenge,
                session: Uuid::new_v4(),
                expires: Instant::now() + LIFETIME,
            });
            Ok(())
        }
        .await;
        self.end_directory(&result);
        self.finish(result, "验证邮件已发送")
    }

    async fn complete_email(&self, login: Login) -> Result<()> {
        let name = login.name.trim();
        ensure!(
            name.is_empty() || name_ok(name),
            "请使用 1 至 20 个可显示的字符作为昵称"
        );
        let link = login.link.trim();
        ensure!(link_ok(link), "请粘贴邮件中的完整登录链接");
        let pending = {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            let p = r
                .directory
                .pending
                .as_ref()
                .filter(|p| p.session == login.session && p.expires > Instant::now())
                .context("邮箱验证请求已变更或过期，请重新获取邮件")?
                .clone();
            self.start_login_locked(&mut r, &p.mailbox)?;
            p
        };
        let result = async {
            let data = pending
                .mailbox
                .email_login(&self.secret, &pending.email, &pending.challenge, link, name)
                .await?;
            let list = List::read(data, &self.secret.public())?;
            ensure!(
                list.me.is_some() && !list.devices.is_empty(),
                "信箱未返回已登录的设备，请核对服务版本"
            );
            let save_error = {
                let mut r = self.room.lock().unwrap();
                ensure!(
                    r.directory
                        .pending
                        .as_ref()
                        .is_some_and(|p| p.session == login.session),
                    "验证会话已结束，请重新登录"
                );
                // Existing v0.5 users keep their original URL and device identity.
                let save = if r.cloud.mailbox.is_some() {
                    Ok(())
                } else {
                    private_file(&self.dir.join("mailbox"), pending.mailbox.url.as_bytes())
                };
                if let Err(error) = save {
                    error
                } else {
                    r.directory.pending = None;
                    r.cloud.mailbox = Some(pending.mailbox.clone());
                    r.cloud.contact_changed();
                    r.directory.next_sync = Some(Instant::now() + SYNC_AFTER);
                    return self.update_list(&mut r, list, None);
                }
            };
            let _ = pending.mailbox.leave(&self.secret).await;
            Err(save_error).context("无法保存登录状态，请检查本机目录权限")
        }
        .await;
        self.end_directory(&result);
        self.finish(result, "此设备已登录信箱")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_mail_action_links_are_accepted() {
        for bad in [
            "http://demo.firebaseapp.com/__/auth/action?x",
            "https://demo.firebaseapp.com.evil.test/__/auth/action?x",
            "https://demo.firebaseapp.com@evil.test/__/auth/action?x",
            "https://user@demo.firebaseapp.com/__/auth/action?x",
            "https://demo.firebaseapp.com/other?x",
            "https://demo.web.app/__/auth/links",
        ] {
            assert!(!link_ok(bad));
        }
        assert!(link_ok("https://demo.web.app/__/auth/links?link=example"));
        assert!(link_ok(
            "https://demo.firebaseapp.com/__/auth/action?mode=signIn&oobCode=xyz"
        ));
    }

    #[test]
    fn expiring_a_challenge_releases_its_entire_session() -> Result<()> {
        let mut d = Directory {
            pending: Some(Pending {
                mailbox: Mailbox::new("https://example.run.app".into())?,
                session: Uuid::new_v4(),
                email: "a@example.test".into(),
                expires: Instant::now(),
                challenge: "a".repeat(32),
            }),
            ..Directory::default()
        };
        assert!(d.expire_login());
        assert!(d.pending.is_none());
        let view = d.view();
        assert_eq!(view["emailPending"], false);
        assert!(view["emailSession"].is_null() && view["emailUrl"].is_null());
        Ok(())
    }
}
