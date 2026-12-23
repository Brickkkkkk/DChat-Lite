//! The panel receives only an opaque local session handle and the mail
//! service origin. It cannot submit a different email, challenge or endpoint
//! alongside a login link or code.
use super::*;
use crate::mailbox::{EmailProof, LoginExpired};

const RESEND_AFTER: Duration = Duration::from_secs(60);

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Method {
    Code,
    Link,
}

impl Method {
    fn lifetime(self) -> Duration {
        Duration::from_secs(match self {
            Self::Code => 300,
            Self::Link => 600,
        })
    }
}

#[derive(Clone)]
pub(super) struct Pending {
    pub(super) mailbox: Mailbox,
    pub(super) session: Uuid,
    pub(super) method: Method,
    email: String,
    challenge: String,
    resend_at: Instant,
    expires: Instant,
}

impl Pending {
    // A fresh panel gets the time left on the original request. Reporting a
    // duration avoids exposing a wall-clock timestamp or polling per second.
    pub(super) fn resend_in_ms(&self) -> Option<u64> {
        (self.method == Method::Code).then(|| {
            self.resend_at
                .saturating_duration_since(Instant::now())
                .as_millis() as u64
        })
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Captcha {
    url: String,
}

// Only an omitted field is absent. In particular, null must not select
// legacy link login when a client tries to submit a CAPTCHA.
fn present<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Start {
    url: String,
    email: String,
    #[serde(default)]
    invite: String,
    #[serde(default, deserialize_with = "present")]
    captcha: Option<String>,
    #[serde(default, deserialize_with = "present")]
    answer: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Login {
    session: Uuid,
    #[serde(default)]
    name: String,
    #[serde(default, deserialize_with = "present")]
    link: Option<String>,
    #[serde(default, deserialize_with = "present")]
    code: Option<String>,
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
            self.error = "邮箱验证请求已过期，请重新获取".into();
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

    fn check_login_locked(&self, r: &Room, mailbox: &Mailbox) -> Result<()> {
        ensure!(!r.cloud.busy && !r.directory.busy, "请等待当前操作完成");
        if let Some(current) = r.cloud.mailbox.as_ref() {
            ensure!(
                current.url == mailbox.url,
                "请先退出当前信箱，再使用其他信箱登录"
            );
        } else {
            ensure!(!self.dir.join("mailbox").exists(), "请先检查本机信箱配置");
        }
        Ok(())
    }

    fn start_login_locked(&self, r: &mut Room, mailbox: &Mailbox) -> Result<()> {
        self.check_login_locked(r, mailbox)?;
        r.directory.busy = true;
        r.cloud.busy = true;
        r.revision += 1;
        Ok(())
    }

    // Read-only: the image and identifier are delivered to the requesting
    // tab only. They never enter the shared panel state or local profile.
    pub(crate) async fn email_captcha(&self, input: Value) -> Result<Value> {
        let request: Captcha = serde_json::from_value(input).context("请核对信箱地址")?;
        let mailbox = Mailbox::new(request.url.trim().to_string())?;
        {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            ensure!(r.directory.pending.is_none(), "请先取消上一次邮箱登录");
            self.check_login_locked(&r, &mailbox)?;
        }
        mailbox.email_captcha(&self.secret).await
    }

    async fn start_email(&self, start: Start) -> Result<()> {
        let email = start.email.trim().to_ascii_lowercase();
        ensure!(email_ok(&email), "请核对邮箱地址");
        let (method, captcha) = match (start.captcha.as_deref(), start.answer.as_deref()) {
            (Some(id), Some(answer)) => (Method::Code, Some((id, answer))),
            (None, None) => (Method::Link, None),
            _ => anyhow::bail!("请完成图形验证码核验"),
        };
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
            // Mail delivery time counts against the server's validity window.
            let expires = Instant::now() + method.lifetime();
            let challenge = mailbox
                .email_start(&self.secret, &email, invite, captcha)
                .await?;
            self.room.lock().unwrap().directory.pending = Some(Pending {
                mailbox,
                email,
                challenge,
                method,
                session: Uuid::new_v4(),
                resend_at: Instant::now() + RESEND_AFTER,
                expires,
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
        let (method, proof) = match (login.code.as_deref(), login.link.as_deref()) {
            (Some(code), None) => {
                ensure!(
                    code.len() == 6 && code.bytes().all(|b| b.is_ascii_digit()),
                    "请输入 6 位邮箱验证码"
                );
                (Method::Code, EmailProof::Code(code))
            }
            (None, Some(link)) => {
                let link = link.trim();
                ensure!(link_ok(link), "请粘贴邮件中的完整登录链接");
                (Method::Link, EmailProof::Link(link))
            }
            _ => anyhow::bail!("请核对邮箱登录参数"),
        };
        let pending = {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            let p = r
                .directory
                .pending
                .as_ref()
                .filter(|p| p.session == login.session && p.expires > Instant::now())
                .context("邮箱验证请求已变更或过期，请重新获取")?
                .clone();
            ensure!(p.method == method, "请使用本次邮件对应的验证方式");
            self.start_login_locked(&mut r, &p.mailbox)?;
            p
        };
        let result = async {
            let data = pending
                .mailbox
                .email_login(
                    &self.secret,
                    &pending.email,
                    &pending.challenge,
                    proof,
                    name,
                )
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
        if method == Method::Code && result.as_ref().is_err_and(|e| e.is::<LoginExpired>()) {
            let mut r = self.room.lock().unwrap();
            if r.directory
                .pending
                .as_ref()
                .is_some_and(|p| p.session == login.session)
            {
                r.directory.pending = None;
            }
        }
        self.end_directory(&result);
        self.finish(result, "此设备已登录信箱")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn null_or_numeric_credentials_do_not_select_link_login() {
        let start = json!({"url":"https://demo.run.app","email":"a@example.test"});
        let login = json!({"session":Uuid::new_v4()});
        for invalid in [Value::Null, json!(1234), json!(false)] {
            let mut request = start.clone();
            request["answer"] = invalid.clone();
            assert!(serde_json::from_value::<Start>(request).is_err());
            let mut request = login.clone();
            request["code"] = invalid;
            assert!(serde_json::from_value::<Login>(request).is_err());
        }
        assert_eq!(Method::Code.lifetime(), Duration::from_secs(300));
        assert_eq!(Method::Link.lifetime(), Duration::from_secs(600));
    }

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
                method: Method::Code,
                email: "a@example.test".into(),
                resend_at: Instant::now(),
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
        assert_eq!(view.get("emailMethod"), Some(&Value::Null));
        assert_eq!(view.get("emailResendInMs"), Some(&Value::Null));
        Ok(())
    }

    #[test]
    fn reopening_a_panel_does_not_restart_the_resend_timer() -> Result<()> {
        let now = Instant::now();
        let mut directory = Directory {
            pending: Some(Pending {
                mailbox: Mailbox::new("https://example.run.app".into())?,
                session: Uuid::new_v4(),
                method: Method::Code,
                email: "a@example.test".into(),
                resend_at: now + Duration::from_secs(19),
                expires: now + Duration::from_secs(259),
                challenge: "a".repeat(32),
            }),
            ..Directory::default()
        };
        let initial = directory.view()["emailResendInMs"].as_u64().unwrap();
        assert!((1..=19_000).contains(&initial));
        let reopened = directory.view()["emailResendInMs"].as_u64().unwrap();
        assert!(reopened <= initial);
        directory.pending.as_mut().unwrap().resend_at = now;
        assert_eq!(directory.view()["emailResendInMs"], 0);
        assert!(directory.login_pending());
        Ok(())
    }
}
