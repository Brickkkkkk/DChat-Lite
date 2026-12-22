//! Invitation-only profiles are attached to an existing device identity. Only
//! the selected conversation is opened; the cloud directory lives in RAM.
use super::*;
use crate::mailbox::{invitation, Mailbox};
use std::{collections::HashSet, time::Instant};

const SYNC_AFTER: Duration = Duration::from_secs(90);

#[derive(Default)]
pub(super) struct Directory {
    pub(super) active: Option<PublicKey>,
    next_sync: Option<Instant>,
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
}
#[derive(Deserialize, Serialize, Default)]
struct List {
    me: Option<Profile>,
    friends: Vec<Contact>,
    incoming: Vec<Contact>,
    outgoing: Vec<Contact>,
}

fn name_ok(name: &str) -> bool {
    !name.trim().is_empty()
        && name.chars().count() <= 20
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
fn peer_key(raw: &str) -> Result<PublicKey> {
    let pk = key(raw).context("设备码无效")?;
    ensure!(code(&pk) == raw, "设备码无效");
    Ok(pk)
}

impl List {
    fn read(value: Value, own: &PublicKey) -> Result<Self> {
        const BAD: &str = "好友列表无效，请核对信箱版本";
        ensure!(value.get("me").is_some(), BAD);
        let list: Self = serde_json::from_value(value).context(BAD)?;
        if let Some(me) = &list.me {
            ensure!(
                me.peer == code(own) && name_ok(&me.name) && friend_code(&me.code)? == me.code,
                BAD
            );
        }
        let count = list.friends.len() + list.incoming.len() + list.outgoing.len();
        ensure!(count < 20 && (count == 0 || list.me.is_some()), BAD);
        let mut seen = HashSet::new();
        seen.insert(*own);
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
                    && seen.insert(peer_key(&other.peer)?),
                BAD
            );
        }
        Ok(list)
    }
    fn has(&self, peer: &str, id: &str) -> bool {
        self.friends
            .iter()
            .any(|item| item.peer == peer && item.id == id)
    }
}

impl Directory {
    // Only accepted friendships have durable queues. Pending requests and
    // unsynced directories must never select a queue by device key alone.
    pub(super) fn queue_id(&self, peer: &PublicKey) -> Option<&str> {
        let peer = code(peer);
        self.data
            .as_ref()?
            .friends
            .iter()
            .find(|f| f.peer == peer)
            .map(|f| f.id.as_str())
    }

    #[cfg(test)]
    pub(super) fn set_queue_contact(&mut self, peer: &PublicKey, id: Uuid) {
        let friends = &mut self.data.get_or_insert_with(List::default).friends;
        let peer = code(peer);
        friends.retain(|f| f.peer != peer);
        friends.push(Contact {
            peer,
            id: id.to_string(),
            name: "朋友".into(),
        });
    }

    pub(super) fn view(&self) -> Value {
        let empty = List::default();
        let mut view = json!(self.data.as_ref().unwrap_or(&empty));
        view["active"] = json!(self.active.as_ref().map(code));
        view["synced"] = json!(self.data.is_some());
        view["busy"] = json!(self.busy);
        view["error"] = json!(self.error);
        view
    }

    pub(super) fn allows_mail(&self, peer: &PublicKey) -> bool {
        let Some(list) = &self.data else { return true };
        list.me.is_none() || list.friends.iter().any(|f| f.peer == code(peer))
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
struct Rename {
    name: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Add {
    code: String,
}

impl Chat {
    pub(super) fn before_leave(&self, r: &mut Room) -> Result<()> {
        ensure!(!r.directory.busy, "请等待好友操作完成");
        if r.directory.active.is_some() {
            let base = r.base;
            self.switch_locked(r, base)?;
            r.directory.active = None;
        }
        r.parked.clear();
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
            r.cloud.busy = true;
            r.directory.busy = true;
            r.revision += 1;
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
            r.directory.data = Some(list);
            r.directory.next_sync = Some(Instant::now() + SYNC_AFTER);
            Ok(())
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
        r.revision += 1;
    }

    fn update_list(&self, r: &mut Room, list: List, removed: Option<PublicKey>) -> Result<()> {
        // A stale response never opens a conversation by itself. Only an
        // explicit local removal may erase an independent P2P pairing.
        let mut lost = Vec::new();
        if let Some(prev) = r.directory.data.as_ref() {
            for f in &prev.friends {
                if !list.has(&f.peer, &f.id) {
                    lost.push(peer_key(&f.peer)?);
                }
            }
        }
        if let Some(pk) = removed {
            ensure!(
                !list.friends.iter().any(|f| f.peer == code(&pk)),
                "未确认好友已删除，请刷新"
            );
            if !lost.contains(&pk) {
                lost.push(pk);
            }
        }
        for pk in lost {
            if r.base != Some(pk) || removed == Some(pk) {
                self.forget_locked(r, pk)?;
            }
            if r.directory.active == Some(pk) {
                let base = r.base;
                self.switch_locked(r, base)?;
                r.directory.active = None;
            }
        }
        r.directory.data = Some(list);
        Ok(())
    }

    pub async fn contacts(&self, action: &str, input: Value) -> Result<()> {
        const BAD: &str = "请核对好友操作参数";
        if action == "register" {
            return self
                .register_account(serde_json::from_value(input).context(BAD)?)
                .await;
        }
        let mut selected = None;
        let (route, body) = match action {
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
                r.revision += 1;
                return Ok(());
            }
            let mailbox = r.cloud.mailbox.clone().context("请先使用邀请码注册")?;
            if let Some((_, ref arg)) = selected {
                let list = r.directory.data.as_ref().context("请先刷新好友列表")?;
                let collection = match action {
                    "accept" | "decline" => &list.incoming,
                    "cancel" => &list.outgoing,
                    _ => &list.friends,
                };
                ensure!(
                    collection
                        .iter()
                        .any(|f| f.peer == arg.peer && f.id == arg.id),
                    "好友关系或申请已变更，请刷新"
                );
            }
            r.directory.busy = true;
            r.directory.next_sync = Some(Instant::now() + SYNC_AFTER);
            r.revision += 1;
            mailbox
        };
        let result = async {
            let response = mailbox.request(&self.secret, route, body).await?;
            let list = List::read(response, &self.secret.public())?;
            let mut r = self.room.lock().unwrap();
            let removed = selected
                .as_ref()
                .filter(|_| action == "remove")
                .map(|(pk, _)| *pk);
            self.update_list(&mut r, list, removed)?;
            if let Some((pk, arg)) = selected.filter(|_| action == "open") {
                ensure!(
                    r.directory
                        .data
                        .as_ref()
                        .is_some_and(|l| l.has(&arg.peer, &arg.id)),
                    "你们已不是好友"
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
