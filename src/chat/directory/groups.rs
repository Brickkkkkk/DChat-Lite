//! Group membership comes from the same verified directory as friendships.
//! No shared group secret: each device gets its own authenticated capsule.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};

const CHANGED: &str = "群成员已变更，请刷新后重试";
const BAD: &str = "群聊资料无效，请刷新";
const MISSING: &str = "群聊已解散或你已退出";

#[derive(Serialize, Deserialize)]
pub(super) struct Group {
    id: String,
    name: String,
    owner: bool,
    members: Vec<Member>,
}
#[derive(Serialize, Deserialize)]
struct Member {
    peer: String,
    name: String,
    devices: Vec<String>,
}

impl List {
    pub(super) fn validate_groups(&self, own: &PublicKey, ids: &mut HashSet<Uuid>) -> Result<()> {
        ensure!(
            self.groups.len() <= 12 && (self.groups.is_empty() || self.me.is_some()),
            BAD
        );
        let my_device = code(own);
        let my_devices = if self.devices.is_empty() {
            std::slice::from_ref(&my_device)
        } else {
            &self.devices
        };
        for group in &self.groups {
            let id = inbox::uuid(&group.id)?;
            // Filtering the allowlist may leave just the owner visible.
            ensure!(
                ids.insert(id)
                    && display_name(&group.name, 24)
                    && (1..=8).contains(&group.members.len()),
                BAD
            );
            let mut devices = HashSet::new();
            let mut own_member = false;
            for m in &group.members {
                ensure!(name_ok(&m.name) && m.devices.len() <= MAX_DEVICES, BAD);
                if m.devices.is_empty() {
                    ensure!(devices.insert(peer_key(&m.peer)?), BAD);
                } else {
                    ensure!(m.devices.contains(&m.peer), BAD);
                    for pk in &m.devices {
                        ensure!(devices.insert(peer_key(pk)?), BAD);
                    }
                }
                if m.devices.contains(&my_device) {
                    ensure!(
                        m.devices.len() == my_devices.len()
                            && my_devices.iter().all(|d| m.devices.contains(d)),
                        BAD
                    );
                    own_member = true;
                } else if group.owner {
                    ensure!(
                        self.friends
                            .iter()
                            .any(|f| f.peer == m.peer && f.devices == m.devices),
                        BAD
                    );
                }
            }
            ensure!(own_member, BAD);
        }
        Ok(())
    }
    pub(super) fn has_group(&self, id: &str) -> bool {
        self.groups.iter().any(|g| g.id == id)
    }
}

impl Directory {
    pub(in crate::chat) fn global_inbox(&self) -> bool {
        !self.revoked
            && self
                .authorized_until
                .is_some_and(|expiry| expiry > Instant::now())
            && self
                .data
                .as_ref()
                .is_some_and(|l| l.supports_inbox && l.me.is_some())
    }
    pub(in crate::chat) fn account_code(&self) -> Option<&str> {
        Some(&self.data.as_ref()?.me.as_ref()?.code)
    }
    fn group(&self, id: &str) -> Option<&Group> {
        self.data.as_ref()?.groups.iter().find(|g| g.id == id)
    }
    pub(in crate::chat) fn still_in_group(&self, id: &str) -> bool {
        self.group(id).is_some()
    }
    pub(in crate::chat) fn syncing(&self) -> bool {
        self.busy
    }
    pub(in crate::chat) fn member(&self, id: &str, peer: &str, own: &str) -> bool {
        self.group(id).is_some_and(|g| {
            g.members
                .iter()
                .any(|m| m.devices.iter().any(|d| d == peer) && !m.devices.iter().any(|d| d == own))
        })
    }
    fn recipients(&self, id: &str, own: &str) -> Result<HashSet<String>> {
        ensure!(self.global_inbox(), "群聊授权已过期，请刷新");
        let group = self.group(id).context(MISSING)?;
        let devices: HashSet<_> = group
            .members
            .iter()
            .filter(|m| !m.devices.iter().any(|d| d == own))
            .flat_map(|m| m.devices.iter().cloned())
            .collect();
        ensure!(!devices.is_empty(), "群内其他成员暂无可用设备");
        Ok(devices)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Creation {
    name: String,
    peers: Vec<String>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct GroupId {
    group: String,
}
pub(super) enum Operation {
    Create(Creation),
    Open(String),
    Leave(String),
}
impl Operation {
    pub(super) fn read(action: &str, input: Value) -> Result<Self> {
        if action == "group_create" {
            let mut creation: Creation = serde_json::from_value(input).context(BAD)?;
            creation.name = creation.name.trim().to_owned();
            ensure!(
                display_name(&creation.name, 24),
                "群名需要 1 至 24 个可显示字符"
            );
            ensure!(
                (2..=7).contains(&creation.peers.len()),
                "请选择 2 至 7 位好友"
            );
            Ok(Self::Create(creation))
        } else {
            let GroupId { group } = serde_json::from_value(input).context(BAD)?;
            inbox::uuid(&group)?;
            Ok(if action == "group_open" {
                Self::Open(group)
            } else {
                Self::Leave(group)
            })
        }
    }
    pub(super) fn request(&self) -> (&'static str, Value) {
        match self {
            Self::Create(c) => ("group_create", json!({"peers":c.peers,"name":c.name})),
            Self::Open(_) => ("directory", json!({})),
            Self::Leave(group) => ("group_leave", json!({"group":group})),
        }
    }
    pub(super) fn validate(&self, list: &List) -> Result<()> {
        ensure!(list.supports_inbox, "请将信箱升级到支持群聊的版本");
        match self {
            Self::Create(c) => {
                let mut seen = HashSet::new();
                for peer in &c.peers {
                    let friend = list
                        .friends
                        .iter()
                        .find(|f| &f.peer == peer)
                        .context(CHANGED)?;
                    ensure!(seen.insert(&friend.id), "请勿重复选择好友");
                }
            }
            Self::Open(id) | Self::Leave(id) => ensure!(list.has_group(id), MISSING),
        }
        Ok(())
    }
    pub(super) fn selection(self, list: &List, created: Option<String>) -> Result<Option<String>> {
        match self {
            Self::Create(c) => {
                let id = created.context(BAD)?;
                let group = list
                    .groups
                    .iter()
                    .find(|g| g.id == id && g.owner && g.name == c.name)
                    .context(BAD)?;
                ensure!(
                    group.members.len() == c.peers.len() + 1
                        && c.peers
                            .iter()
                            .all(|p| group.members.iter().any(|m| &m.peer == p)),
                    CHANGED
                );
                Ok(Some(id))
            }
            Self::Open(id) => {
                ensure!(list.has_group(&id), MISSING);
                Ok(Some(id))
            }
            Self::Leave(id) => {
                ensure!(!list.has_group(&id), "未确认已退出群聊，请刷新");
                Ok(None)
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Send {
    group: String,
    text: String,
}

impl Chat {
    pub(super) async fn send_group(&self, input: Value) -> Result<()> {
        let Send { group, text } = serde_json::from_value(input).context(BAD)?;
        let group_id = inbox::uuid(&group)?;
        ensure!(valid(&text), "请输入 1 至 2000 个字符");
        let id = Uuid::new_v4();
        let at = now();
        let own = code(&self.secret.public());
        let (mailbox, expected) = {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            ensure!(r.active_group.as_ref() == Some(&group), "会话已变更");
            let mailbox = r.cloud.mailbox.clone().context("请先登录信箱")?;
            let expected = r.directory.recipients(&group, &own)?;
            let history = r.groups.entry(group.clone()).or_default();
            ensure!(
                history.iter().filter(|m| m.status == "sending").count() < 4,
                "请等上一条消息确认"
            );
            inbox::append(
                history,
                Message {
                    id: id.to_string(),
                    mine: true,
                    sender: None,
                    text: text.clone(),
                    at,
                    status: "sending",
                },
                0,
            );
            r.revision += 1;
            (mailbox, expected)
        };
        let result = async {
            let keys = mailbox
                .request(&self.secret, "group_keys", json!({"group":group}))
                .await?;
            let keys = keys["keys"].as_array().context(CHANGED)?;
            ensure!(keys.len() == expected.len(), CHANGED);
            let mut seen = HashSet::new();
            let mut packets = Vec::with_capacity(keys.len());
            for key in keys {
                let device = key["peer"].as_str().context(CHANGED)?;
                ensure!(expected.contains(device) && seen.insert(device), CHANGED);
                let peer = peer_key(device)?;
                let binding = (
                    key["box"].as_str().context(CHANGED)?,
                    key["keySig"].as_str().context(CHANGED)?,
                );
                let packet = crate::capsule::seal_capsule(
                    &self.secret,
                    &peer,
                    binding,
                    &id,
                    Some(&group_id),
                    at,
                    &text,
                )
                .context("群成员设备密钥校验失败，已停止发送")?;
                packets.push(json!({"peer":device,"packet":B64.encode(packet)}));
            }
            {
                let r = self.room.lock().unwrap();
                ensure!(
                    mailbox.matches(r.cloud.mailbox.as_ref())
                        && r.active_group.as_ref() == Some(&group)
                        && r.directory.recipients(&group, &own)? == expected,
                    CHANGED
                );
            }
            mailbox
                .request(
                    &self.secret,
                    "group_send",
                    json!({"group":group,"id":id,"packets":packets}),
                )
                .await?;
            Ok(())
        }
        .await;
        let result = self.checked(&mailbox, result);
        let mut r = self.room.lock().unwrap();
        let id = id.to_string();
        if let Some(message) = r
            .groups
            .get_mut(&group)
            .and_then(|history| history.iter_mut().find(|m| m.mine && m.id == id))
        {
            message.status = if result.is_ok() { "queued" } else { "failed" };
            r.revision += 1;
        }
        result
    }
}
