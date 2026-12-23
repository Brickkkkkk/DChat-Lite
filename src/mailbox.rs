//! Optional Cloud Run transport. Nothing here is initialized in P2P-only mode.
use crate::capsule;
use anyhow::{bail, ensure, Context, Result};
use base64::{
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD as B64},
    Engine,
};
use iroh::{PublicKey, SecretKey};
use reqwest::{redirect, Client};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{fs, path::Path, sync::Arc, time::Duration};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Invitation {
    pub url: String,
    token: String,
}
fn origin(url: &str) -> bool {
    #[cfg(test)]
    if let Some(port) = url.strip_prefix("http://127.0.0.1:") {
        return port.parse::<u16>().is_ok_and(|p| p > 0);
    }
    cloud_run_origin(url)
}

fn cloud_run_origin(url: &str) -> bool {
    let Some(name) = url
        .strip_prefix("https://")
        .and_then(|s| s.strip_suffix(".run.app"))
    else {
        return false;
    };
    url.len() <= 260
        && name.split('.').all(|s| {
            (1..=63).contains(&s.len())
                && !s.starts_with('-')
                && !s.ends_with('-')
                && s.bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
        })
}

// Resolve the login suggestion without enrolling a device or sending requests.
pub(crate) fn default_service(dir: &Path, packaged: Option<&str>) -> String {
    let path = dir.join("default-service.txt");
    let local = fs::symlink_metadata(&path)
        .ok()
        .filter(|meta| meta.is_file() && meta.len() <= 262)
        .and_then(|_| fs::read_to_string(path).ok());
    local
        .as_deref()
        .map(|s| s.trim_end_matches(['\r', '\n']))
        .filter(|url| cloud_run_origin(url))
        .or_else(|| packaged.filter(|url| cloud_run_origin(url)))
        .unwrap_or_default()
        .to_owned()
}

pub fn invitation(text: &str) -> Option<Invitation> {
    let encoded = text.trim().strip_prefix("dchat-invite-v1.")?;
    if encoded.len() > 1024 {
        return None;
    }
    let invite: Invitation = serde_json::from_slice(&B64.decode(encoded).ok()?).ok()?;
    let parts: Vec<_> = invite.token.split('.').collect();
    (origin(&invite.url)
        && parts.len() == 3
        && parts[0].len() == 10
        && parts[0].bytes().all(|c| c.is_ascii_digit())
        && parts[1].len() == 32
        && parts[2].len() == 64
        && parts[1..]
            .iter()
            .all(|s| s.bytes().all(|c| c.is_ascii_hexdigit())))
    .then_some(invite)
}

#[derive(Clone)]
pub struct Mailbox {
    pub url: String,
    client: Client,
    session: Arc<()>,
}

// A stale request must not detach a new login, even on the same endpoint.
#[derive(Debug)]
pub(crate) struct NotEnrolled;

impl std::fmt::Display for NotEnrolled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("本机未登记或已被移除，请重新登录")
    }
}
impl std::error::Error for NotEnrolled {}

#[derive(Debug)]
pub(crate) struct Denied(&'static str);

impl std::fmt::Display for Denied {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Denied {}

#[derive(Debug)]
pub(crate) struct LoginExpired(&'static str);

impl std::fmt::Display for LoginExpired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for LoginExpired {}

pub(crate) enum EmailProof<'a> {
    Code(&'a str),
    Link(&'a str),
}

fn challenge_ok(id: &str) -> bool {
    id.len() == 32
        && id
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

// Only hand a bounded PNG to the panel. Never relay arbitrary server fields,
// data URLs or an unbounded image size from a user-supplied mailbox.
fn captcha_response(data: Value) -> Result<Value> {
    const BAD: &str = "图形验证码无效，请刷新重试";
    let id = data["captcha"].as_str().context(BAD)?;
    let image = data["image"].as_str().context(BAD)?;
    ensure!(challenge_ok(id) && image.len() <= 96 * 1024, BAD);
    let png = STANDARD.decode(image).context(BAD)?;
    ensure!(
        png.len() >= 57
            && png.starts_with(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR")
            && png.ends_with(b"\0\0\0\0IEND\xae\x42\x60\x82"),
        BAD
    );
    let width = u32::from_be_bytes(png[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(png[20..24].try_into().unwrap());
    ensure!(
        (1..=1024).contains(&width) && (1..=384).contains(&height),
        BAD
    );
    Ok(json!({"captcha":id,"image":image}))
}

#[derive(Deserialize)]
pub struct Packet {
    pub id: Uuid,
    packet: String,
}

impl Packet {
    pub fn open(&self, sk: &SecretKey, peer: &PublicKey) -> Result<(u64, String)> {
        let (at, text) =
            capsule::open_offline_capsule(sk, peer, &self.id, &B64.decode(&self.packet)?)?;
        let now = crate::chat::now();
        ensure!(
            at <= now + 120_000 && now.saturating_sub(at) <= 86_400_000,
            "时间不符"
        );
        Ok((at, text))
    }
}
impl Mailbox {
    pub fn new(url: String) -> Result<Self> {
        ensure!(origin(&url), "请核对 Cloud Run 服务地址");
        if rustls::crypto::CryptoProvider::get_default().is_none() {
            let _ = iroh_relay::tls::default_provider()
                .as_ref()
                .clone()
                .install_default();
        }
        let client = Client::builder()
            .timeout(Duration::from_secs(8))
            .redirect(redirect::Policy::none())
            .https_only(!cfg!(test))
            .build()
            .context("无法启动安全连接")?;
        Ok(Self {
            url,
            client,
            session: Arc::new(()),
        })
    }

    pub(crate) fn matches(&self, current: Option<&Self>) -> bool {
        current.is_some_and(|m| Arc::ptr_eq(&self.session, &m.session))
    }

    pub(crate) fn invalidate(&mut self) {
        self.session = Arc::new(());
    }

    pub(crate) async fn request(&self, sk: &SecretKey, action: &str, body: Value) -> Result<Value> {
        let device = hex::encode(sk.public().as_bytes());
        let ts = crate::chat::now() / 1000;
        let nonce = Uuid::new_v4().simple().to_string();
        let payload = B64.encode(serde_json::to_vec(&body)?);
        let proof = sk.sign(
            format!("dchat-lite-v1\n{action}\n{device}\n{ts}\n{nonce}\n{payload}").as_bytes(),
        );
        let mut request = self.client.post(format!("{}/v1/{action}",self.url)).json(&json!({
            "device":device,"ts":ts,"nonce":nonce,"payload":payload,"signature":hex::encode(proof.to_bytes())
        }));
        // The first mail delivery may have to wait for a sender cold start.
        if action == "email_start" {
            request = request.timeout(Duration::from_secs(15));
        }
        let mut response = request
            .send()
            .await
            .context("无法连接私有信箱，请检查网络后重试")?;
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.context("信箱响应中断")? {
            ensure!(bytes.len() + chunk.len() <= 131072, "信箱响应过大");
            bytes.extend_from_slice(&chunk);
        }
        let data: Value =
            serde_json::from_slice(&bytes).context("信箱响应无效，请核对地址和服务状态")?;
        if response.status() != 200 || !data.is_object() || data.get("error").is_some() {
            bail!(
                "{}",
                match data["error"].as_str().unwrap_or_default() {
                    "not_enrolled" => return Err(NotEnrolled.into()),
                    "email_disabled" => "此信箱尚未启用邮箱登录",
                    "email_invalid" => "请核对邮箱地址",
                    "email_required" => return Err(Denied("需要先验证邮箱才能继续").into()),
                    "account_denied" =>
                        return Err(Denied("此账号无权访问，请联系信箱管理员").into()),
                    "account_limit" => "此信箱已达账号上限，请联系信箱管理员",
                    "email_expired" | "code_expired" =>
                        return Err(LoginExpired("邮箱验证已过期或已使用，请重新获取").into()),
                    "captcha_invalid" => "图形验证码有误，请刷新后重试",
                    "captcha_expired" => "图形验证码已过期，请刷新后重试",
                    "code_invalid" => "邮箱验证码有误，请检查后重试",
                    "code_locked" =>
                        return Err(LoginExpired("验证码错误次数过多，请重新获取").into()),
                    "code_required" => "请使用邮箱验证码登录",
                    "code_unavailable" => "邮箱验证码服务暂不可用，请稍后重试",
                    "legacy_only" => "此信箱仅支持旧版邮件链接登录",
                    "email_unverified" => "邮件链接无法验证，请使用本次收到的完整链接",
                    "email_limit" => "邮件发送次数已达上限，请稍后再试",
                    "email_unavailable" => "邮箱验证服务暂时不可用，请稍后重试",
                    "device_conflict" => "本机密钥或原资料与该账号冲突，请使用原账号或新的设备身份",
                    "device_changed" => "设备列表已变更，请刷新",
                    "private_only" => "此邮箱未获授权，请联系信箱管理员",
                    "peer_not_enrolled" => "对方还没加入同一个信箱",
                    "invite_used" | "invalid_invite" => "邀请无效、已用或过期，请重新生成",
                    "device_limit" => "已达设备上限，请先移除不用的设备",
                    "registration_limit" => "信箱过去 24 小时的注册名额已用完，请稍后再试",
                    "invalid_name" if action == "group_create" =>
                        "请使用 1 至 24 个可显示的字符作为群名",
                    "invalid_name" => "请使用 1 至 20 个可显示的字符作为昵称",
                    "group_limit" => "群聊数量或今日建群次数已达上限",
                    "group_changed" => "群成员或设备已变更，请刷新后重试",
                    "not_member" => "群聊已解散或你已退出",
                    "invalid_code" => "请核对好友码",
                    "profile_required" => "请先设置注册昵称",
                    "request_unavailable" => "无法发送申请，请确认好友码、信箱或稍后重试",
                    "request_pending" => "你们之间已有申请，请刷新好友列表",
                    "already_friends" => "对方已经是你的好友",
                    "request_changed" => "申请或好友关系已变更，请刷新",
                    "request_limit" => "好友申请过于频繁或待处理申请已满，请稍后再试",
                    "not_friends" => "双方确认好友后才能使用离线信箱收发消息",
                    "not_found" if action == "email_captcha" =>
                        "请将信箱升级到支持邮箱验证码的版本",
                    "not_found" => "请将私有信箱升级到支持好友的版本",
                    "rate_limit" => "请求过多，请稍后再试",
                    "daily_limit" => "信箱今日额度已用完",
                    "stale_request" => "请校准本机时间",
                    "paused" => "信箱已暂停",
                    _ => "信箱请求失败，请核对地址和服务状态",
                }
            )
        }
        Ok(data)
    }

    pub async fn enroll(&self, sk: &SecretKey, invite: Invitation) -> Result<()> {
        self.register(sk, invite, None).await?;
        Ok(())
    }
    pub(crate) async fn email_captcha(&self, sk: &SecretKey) -> Result<Value> {
        captcha_response(self.request(sk, "email_captcha", json!({})).await?)
    }

    pub(crate) async fn email_start(
        &self,
        sk: &SecretKey,
        email: &str,
        invite: Option<Invitation>,
        captcha: Option<(&str, &str)>,
    ) -> Result<String> {
        let mut body = json!({"email":email});
        if let Some((id, answer)) = captcha {
            ensure!(challenge_ok(id), "请刷新图形验证码");
            ensure!(
                answer.len() == 4 && answer.bytes().all(|b| b.is_ascii_digit()),
                "请输入 4 位图形验证码"
            );
            body["captcha"] = json!(id);
            body["answer"] = json!(answer);
        }
        if let Some(invite) = invite {
            ensure!(self.url == invite.url, "邀请与登录信箱地址不符");
            body["invite"] = json!(invite.token);
        }
        let data = self.request(sk, "email_start", body).await?;
        // Legacy mailboxes omitted the method. Never downgrade an OTP request.
        let matches = if captcha.is_some() {
            data["method"] == "code"
        } else {
            data.get("method").is_none() || data["method"] == "link"
        };
        ensure!(matches, "信箱返回的登录方式不符，请核对服务版本");
        let challenge = data["challenge"].as_str().context("验证请求无效")?;
        ensure!(challenge_ok(challenge), "验证请求无效");
        Ok(challenge.to_owned())
    }

    pub(crate) async fn email_login(
        &self,
        sk: &SecretKey,
        email: &str,
        challenge: &str,
        proof: EmailProof<'_>,
        name: &str,
    ) -> Result<Value> {
        let (public, sig) = capsule::signed_box(sk);
        let mut body = json!({"email":email,"challenge":challenge,"box":public,"keySig":sig});
        match proof {
            EmailProof::Code(code) => body["code"] = json!(code),
            EmailProof::Link(link) => body["link"] = json!(link),
        }
        if !name.is_empty() {
            body["name"] = json!(name);
        }
        self.request(sk, "email_login", body).await
    }
    pub(crate) async fn register(
        &self,
        sk: &SecretKey,
        invite: Invitation,
        name: Option<&str>,
    ) -> Result<Value> {
        ensure!(self.url == invite.url, "信箱地址不符");
        let (public, sig) = capsule::signed_box(sk);
        let mut body = json!({"invite":invite.token,"box":public,"keySig":sig});
        if let Some(n) = name {
            body["name"] = json!(n);
        }
        self.request(sk, "enroll", body).await
    }
    pub async fn leave(&self, sk: &SecretKey) -> Result<()> {
        self.request(sk, "leave", json!({})).await?;
        Ok(())
    }
    pub async fn prepare(
        &self,
        sk: &SecretKey,
        peer: &PublicKey,
        id: &Uuid,
        at: u64,
        text: &str,
    ) -> Result<String> {
        let data = self
            .request(sk, "key", json!({"peer":hex::encode(peer.as_bytes())}))
            .await?;
        let binding = (
            data["box"].as_str().context("缺少公钥")?,
            data["keySig"].as_str().context("缺少签名")?,
        );
        Ok(B64.encode(
            capsule::seal_offline_capsule(sk, peer, binding, id, at, text)
                .context("对方信箱密钥校验失败，已停止发送")?,
        ))
    }
    pub async fn queue(
        &self,
        sk: &SecretKey,
        peer: &PublicKey,
        id: &Uuid,
        packet: String,
    ) -> Result<()> {
        self.request(
            sk,
            "send",
            json!({"peer":hex::encode(peer.as_bytes()),"id":id,"packet":packet}),
        )
        .await?;
        Ok(())
    }
    pub async fn poll(&self, sk: &SecretKey, peer: &PublicKey) -> Result<Vec<Packet>> {
        let data = self
            .request(sk, "poll", json!({"peer":hex::encode(peer.as_bytes())}))
            .await?;
        let items: Vec<Packet> =
            serde_json::from_value(data["messages"].clone()).context("信箱格式错误")?;
        ensure!(items.len() <= 10, "信箱响应过大");
        Ok(items)
    }
    pub async fn ack(&self, sk: &SecretKey, peer: &PublicKey, ids: &[Uuid]) -> Result<()> {
        self.request(
            sk,
            "ack",
            json!({"peer":hex::encode(peer.as_bytes()),"ids":ids}),
        )
        .await?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captcha_only_exposes_a_fixed_id_and_bounded_png() -> Result<()> {
        let id = "ab".repeat(16);
        let image = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
        let safe = json!({"captcha":id,"image":image});
        let mut extra = safe.clone();
        extra["answer"] = json!("1234");
        assert_eq!(captcha_response(extra)?, safe);
        for invalid in [json!(id.to_uppercase()), json!("a".repeat(31)), json!(54)] {
            assert!(captcha_response(json!({"captcha":invalid,"image":image})).is_err());
        }
        let mut oversized = STANDARD.decode(image)?;
        oversized[16..20].copy_from_slice(&1025u32.to_be_bytes());
        for invalid in [
            json!(true),
            json!(format!("data:image/png;base64,{image}")),
            json!(STANDARD.encode("<svg/>")),
            json!(STANDARD.encode(oversized)),
            json!(STANDARD.encode([0u8; 80 * 1024])),
            json!("invalid-base64"),
        ] {
            assert!(captcha_response(json!({"captcha":id,"image":invalid})).is_err());
        }
        Ok(())
    }

    #[test]
    fn restrict_invitation_hosts() {
        for bad in [
            "http://x.run.app",
            "https://run.app",
            "https://evil.com/x.run.app",
            "https://a.run.app:443",
            "https://user@x.run.app",
            "https://bad\\host.run.app",
            "https://bad.run.app/",
            "https://127.0.0.1",
            "https://-bad.run.app",
        ] {
            assert!(!origin(bad), "{bad}");
        }
        assert!(origin("https://example-123.asia-northeast1.run.app"));
        assert!(!origin("https://a.run.app.example.com"));
        assert!(invitation("dchat-invite-v1.not-a-token").is_none());
    }
}
