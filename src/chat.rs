//! One selected direct connection, with independent conversations and a shared inbox.
mod directory;
mod inbox;
#[cfg(test)]
mod local_tests;
mod offline;
mod outbox;
mod rooms;
mod signals;
mod storage;
use anyhow::{ensure, Context, Result};
use iroh::{
    endpoint::{presets, Connection},
    Endpoint, PublicKey, SecretKey,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime},
};
use tokio::{
    sync::{watch, Notify},
    time::{sleep, timeout},
};
use uuid::Uuid;

const ALPN: &[u8] = b"dchat-lite/private/1";
const CAP: usize = 100;
const DEADLINE: Duration = Duration::from_secs(9);
pub type Shared = Arc<Chat>;
#[derive(Serialize, Clone, Debug)]
struct Message {
    id: String,
    mine: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    sender: Option<String>,
    text: String,
    at: u64,
    status: &'static str,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Wire {
    id: String,
    text: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pending {
    id: String,
    text: String,
    at: u64,
}
#[derive(Default, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    pending: VecDeque<Pending>,
    received: VecDeque<String>,
}
struct Room {
    cloud: offline::Cloud,
    directory: directory::Directory,
    // Only the manually paired P2P peer is resumed before directory refresh.
    base: Option<PublicKey>,
    parked: HashMap<PublicKey, VecDeque<Message>>,
    active_group: Option<String>,
    groups: HashMap<String, VecDeque<Message>>,
    inbox: inbox::Inbox,
    marks: HashMap<inbox::Target, inbox::Marker>,
    snapshot: Snapshot,
    in_flight: Option<String>,
    queue_error: Option<outbox::QueueError>,
    peer: Option<PublicKey>,
    connection: Option<Connection>,
    messages: VecDeque<Message>,
    revision: watch::Sender<u64>,
}
impl Room {
    fn changed(&self) {
        self.revision.send_modify(|n| *n += 1);
    }
    fn push(&mut self, m: Message) {
        self.messages.push_back(m);
        self.trim_history();
        self.changed();
    }
    fn live(&self) -> Option<&Connection> {
        self.connection
            .as_ref()
            .filter(|c| c.close_reason().is_none())
    }
    fn drop_connection(&mut self) {
        if let Some(id) = self.in_flight.take() {
            self.sending(&id, "pending");
        }
        if let Some(c) = self.connection.take() {
            c.close(0u32.into(), b"bye");
            self.changed();
        }
    }
}
pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(SystemTime::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn valid(text: &str) -> bool {
    !text.trim().is_empty() && text.chars().count() <= 2000
}
fn key(s: &str) -> Result<PublicKey> {
    let bytes = hex::decode(s.trim())?;
    let bytes: [u8; 32] = bytes
        .try_into()
        .map_err(|_| anyhow::anyhow!("invalid code"))?;
    Ok(PublicKey::from_bytes(&bytes)?)
}
fn code(pk: &PublicKey) -> String {
    hex::encode(pk.as_bytes())
}
pub fn private_file(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut opts = fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    let mut f = opts.open(path)?;
    f.write_all(bytes)?;
    f.sync_all()?;
    Ok(())
}
pub struct Chat {
    dir: PathBuf,
    default_service: String,
    secret: SecretKey,
    room: Mutex<Room>,
    wake: Notify,
    inbox_ready: Notify,
    panel_until: watch::Sender<tokio::time::Instant>,
    change: watch::Sender<Option<PublicKey>>,
}
impl Chat {
    pub fn open(dir: PathBuf) -> Result<Shared> {
        fs::create_dir_all(&dir)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&dir, fs::Permissions::from_mode(0o700))?;
        }
        let path = dir.join("identity");
        if !path.exists() {
            private_file(&path, &SecretKey::generate().to_bytes())?;
        }
        let bytes: [u8; 32] = fs::read(path)?
            .try_into()
            .map_err(|_| anyhow::anyhow!("设备身份文件损坏，未覆盖"))?;
        let secret = SecretKey::from_bytes(&bytes);
        let path = dir.join("peer");
        let peer = if path.exists() {
            Some(key(&fs::read_to_string(path)?)?)
        } else {
            None
        };
        let (change, _) = watch::channel(peer);
        let cloud = offline::Cloud::load(&dir);
        let (snapshot, queue_error) = Room::restore(&dir, &secret, peer.as_ref());
        let messages = snapshot.pending.iter().map(Pending::display).collect();
        Ok(Arc::new(Self {
            default_service: crate::mailbox::default_service(
                &dir,
                option_env!("DEEPCHAT_DEFAULT_SERVICE"),
            ),
            dir,
            secret,
            wake: Notify::new(),
            inbox_ready: Notify::new(),
            panel_until: watch::channel(tokio::time::Instant::now()).0,
            room: Mutex::new(Room {
                cloud,
                directory: Default::default(),
                base: peer,
                parked: HashMap::new(),
                active_group: None,
                groups: HashMap::new(),
                inbox: Default::default(),
                marks: HashMap::new(),
                snapshot,
                queue_error,
                in_flight: None,
                peer,
                connection: None,
                messages,
                revision: watch::channel(rand::random()).0,
            }),
            change,
        }))
    }
    #[cfg(test)]
    fn view(&self) -> Value {
        self.delta(None).unwrap()
    }
    // Subscribe before testing the revision so a concurrent arrival can
    // never fall between the delta check and the beginning of the wait.
    pub async fn wait_delta(&self, known: Option<&str>, wait: bool) -> Option<Value> {
        if !wait || known.is_none() {
            return self.delta(known);
        }
        let mut changes = self.room.lock().unwrap().revision.subscribe();
        if let Some(data) = self.delta(known) {
            return Some(data);
        }
        let _ = timeout(Duration::from_secs(5), changes.changed()).await;
        self.delta(known)
    }
    pub fn delta(&self, known: Option<&str>) -> Option<Value> {
        let mut r = self.room.lock().unwrap();
        self.check_lease(&mut r);
        let tag = format!("{}-{}", *r.revision.borrow(), u8::from(r.live().is_some()));
        if known == Some(tag.as_str()) {
            return None;
        }
        let mut directory = r.directory.view();
        directory["defaultService"] = if r.cloud.mailbox.is_none() {
            json!(self.default_service)
        } else {
            json!("")
        };
        let messages = r
            .active_group
            .as_ref()
            .and_then(|id| r.groups.get(id))
            .unwrap_or(&r.messages);
        Some(json!({
            "me":code(&self.secret.public()),"peer":r.peer.as_ref().map(code),
            "activeGroup":r.active_group,"conversations":r.conversations(),
            "pendingCount":r.snapshot.pending.len(),"queueError":r.queue_error.map(outbox::QueueError::message),
            "cloud":r.cloud.view(),"directory":directory,
            "online":r.live().is_some(),"messages":messages,"revision":tag,"wait":true
        }))
    }
    pub fn pair(&self, raw: &str) -> Result<()> {
        let pk = key(raw).map_err(|_| anyhow::anyhow!("请粘贴对方完整的 64 位设备码"))?;
        ensure!(pk != self.secret.public(), "不能绑定自己的设备码");
        let mut r = self.room.lock().unwrap();
        ensure!(
            r.peer.is_none()
                && r.base.is_none()
                && r.directory.active.is_none()
                && r.active_group.is_none(),
            "已有绑定，请先刷新并确认"
        );
        ensure!(
            !self.dir.join("outbox").exists(),
            "发现旧待发队列，请检查配对文件"
        );
        private_file(&self.dir.join("peer"), code(&pk).as_bytes()).context("无法保存配对信息")?;
        // A manual pairing starts a fresh conversation, never an inactive cloud chat.
        r.parked.remove(&pk);
        r.marks.remove(&inbox::Target::Device(pk));
        r.base = Some(pk);
        r.peer = Some(pk);
        r.cloud.contact_changed();
        r.changed();
        self.change.send_replace(Some(pk));
        Ok(())
    }
    pub fn unpair(&self, raw: &str) -> Result<()> {
        let mut r = self.room.lock().unwrap();
        ensure!(r.directory.active.is_none(), "请先返回原配对再解除绑定");
        let original = r.base.context("当前没有手动配对")?;
        ensure!(
            r.peer == Some(original) && code(&original) == raw,
            "绑定已变更，请刷新"
        );
        self.forget_locked(&mut r, original)
    }
    pub async fn send(&self, peer: &str, text: String) -> Result<()> {
        ensure!(valid(&text), "请输入 1 至 2000 个字符");
        let wire = Wire {
            id: Uuid::new_v4().to_string(),
            text,
        };
        let at = now();
        let (conn, mailbox, epoch, recipient) = {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            let recipient = r.peer.context("请先选择联系人")?;
            ensure!(code(&recipient) == peer, "绑定已变更，请刷新");
            r.readable()?;
            let conn = r.live().cloned();
            let Some((mailbox, epoch)) = r.cloud.snapshot().filter(|_| r.mail_allowed()) else {
                return self.enqueue(&mut r, wire, at);
            };
            ensure!(
                r.messages.iter().filter(|m| m.status == "sending").count() < 4,
                "请等上一条消息确认"
            );
            r.push(Message {
                id: wire.id.clone(),
                mine: true,
                sender: None,
                text: wire.text.clone(),
                at,
                status: "sending",
            });
            (conn, mailbox, epoch, recipient)
        };
        let direct = if let Some(conn) = conn {
            matches!(timeout(DEADLINE, send_wire(&conn, &wire)).await, Ok(Ok(())))
        } else {
            false
        };
        let result = if direct {
            Ok("delivered")
        } else {
            self.queue(mailbox, epoch, peer, &wire, at)
                .await
                .map(|_| "queued")
        };
        let mut r = self.room.lock().unwrap();
        r.finish_send(
            recipient,
            &wire.id,
            result.as_ref().copied().unwrap_or("failed"),
        );
        result.map(|_| ())
    }
    // Both visible and hidden panels hold a short local wait. Stop all
    // network workers when that lease expires, including on older clients.
    pub fn panel_poll(&self) {
        self.panel_until
            .send_replace(tokio::time::Instant::now() + Duration::from_secs(25));
    }
    pub async fn network(self: Shared) {
        let mut panel = self.panel_until.subscribe();
        loop {
            let deadline = *panel.borrow_and_update();
            if deadline <= tokio::time::Instant::now() {
                if panel.changed().await.is_err() {
                    break;
                }
                continue;
            }
            let idle = async {
                let mut end = deadline;
                loop {
                    tokio::time::sleep_until(end).await;
                    end = *panel.borrow_and_update();
                    if end <= tokio::time::Instant::now() {
                        break;
                    }
                }
            };
            tokio::select! {
                _ = idle => self.room.lock().unwrap().drop_connection(),
                _ = self.network_while_open() => break,
                _ = self.signals() => break,
                _ = self.pull_when_notified() => break,
            }
        }
    }
    async fn network_while_open(self: &Shared) {
        let mut change = self.change.subscribe();
        loop {
            let peer = *change.borrow_and_update();
            if let Some(peer) = peer {
                tokio::select! {
                    _=change.changed()=>{},
                    _=self.run_network(peer)=>sleep(Duration::from_secs(3)).await,
                }
            } else if change.changed().await.is_err() {
                break;
            }
        }
    }
    async fn run_network(self: &Shared, peer: PublicKey) -> Result<()> {
        let endpoint = Endpoint::builder(presets::N0)
            .secret_key(self.secret.clone())
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await?;
        // Symmetric exchange of public keys. Pick one dialer to avoid duplicate links.
        let dial = endpoint.id().as_bytes() < peer.as_bytes();
        let mut backoff = 1;
        loop {
            let connection = if dial {
                match timeout(Duration::from_secs(20), endpoint.connect(peer, ALPN)).await {
                    Ok(Ok(c)) => c,
                    _ => {
                        sleep(Duration::from_secs(backoff)).await;
                        backoff = (backoff * 2).min(15);
                        continue;
                    }
                }
            } else {
                let incoming = endpoint.accept().await.context("endpoint ended")?;
                match timeout(Duration::from_secs(6), incoming.into_future()).await {
                    Ok(Ok(c)) => c,
                    _ => continue,
                }
            };
            if connection.remote_id() != peer {
                connection.close(1u32.into(), b"unpaired");
                continue;
            }
            let connected = tokio::time::Instant::now();
            let _ = self.session(connection).await;
            if connected.elapsed() > Duration::from_secs(15) {
                backoff = 1;
            }
            if dial {
                sleep(Duration::from_secs(backoff)).await;
                backoff = (backoff * 2).min(15);
            }
        }
    }
    async fn session(&self, c: Connection) -> Result<()> {
        {
            let mut r = self.room.lock().unwrap();
            self.check_lease(&mut r);
            ensure!(Some(c.remote_id()) == r.peer, "unpaired");
            r.drop_connection();
            r.connection = Some(c.clone());
            r.changed();
        }
        let _ = self.serve_peer(&c).await;
        let mut r = self.room.lock().unwrap();
        if r.connection.as_ref().map(Connection::stable_id) == Some(c.stable_id()) {
            r.drop_connection();
        }
        Ok(())
    }
    async fn serve_peer(&self, c: &Connection) -> Result<()> {
        let mut heartbeat = tokio::time::interval(Duration::from_secs(10));
        heartbeat.tick().await;
        // Ping runs independently so two idle endpoints can answer each other.
        let heart = async {
            loop {
                heartbeat.tick().await;
                timeout(DEADLINE, async {
                    let (mut tx, mut rx) = c.open_bi().await?;
                    tx.write_all(b"?").await?;
                    tx.finish()?;
                    ensure!(rx.read_to_end(1).await? == b"!", "unexpected ping");
                    Ok::<(), anyhow::Error>(())
                })
                .await??;
            }
            #[allow(unreachable_code)]
            Ok::<(), anyhow::Error>(())
        };
        let recv = async {
            loop {
                let (mut tx, mut rx) = c.accept_bi().await?;
                let data = timeout(DEADLINE, rx.read_to_end(16384)).await??;
                if data == b"?" {
                    tx.write_all(b"!").await?;
                    tx.finish()?;
                    continue;
                }
                let wire: Wire = serde_json::from_slice(&data)?;
                ensure!(
                    valid(&wire.text) && Uuid::try_parse(&wire.id).is_ok(),
                    "invalid message"
                );
                {
                    let mut r = self.room.lock().unwrap();
                    self.check_lease(&mut r);
                    ensure!(
                        r.peer == Some(c.remote_id())
                            && r.live().map(Connection::stable_id) == Some(c.stable_id()),
                        "pair changed"
                    );
                    self.receive(&mut r, wire.id.clone(), wire.text, now())?;
                }
                tx.write_all(wire.id.as_bytes()).await?;
                tx.finish()?;
            }
            #[allow(unreachable_code)]
            Ok::<(), anyhow::Error>(())
        };
        tokio::select! {res=heart=>res,res=recv=>res,res=self.drain(c)=>res}
    }
}
async fn send_wire(c: &Connection, w: &Wire) -> Result<()> {
    let (mut tx, mut rx) = c.open_bi().await?;
    tx.write_all(&serde_json::to_vec(w)?).await?;
    tx.finish()?;
    ensure!(rx.read_to_end(40).await? == w.id.as_bytes(), "no receipt");
    Ok(())
}
use std::future::IntoFuture;

#[cfg(test)]
mod tests {
    use super::*;
    use iroh::EndpointAddr;
    use std::net::{Ipv4Addr, SocketAddr};
    pub(super) fn fresh() -> Shared {
        Chat::open(std::env::temp_dir().join(format!("dchat-test-{}", Uuid::new_v4()))).unwrap()
    }
    pub(super) async fn bind(chat: &Chat) -> Endpoint {
        Endpoint::builder(presets::Minimal)
            .secret_key(chat.secret.clone())
            .clear_ip_transports()
            .bind_addr(SocketAddr::from((Ipv4Addr::LOCALHOST, 0)))
            .unwrap()
            .relay_mode(iroh::RelayMode::Disabled)
            .alpns(vec![ALPN.to_vec()])
            .bind()
            .await
            .unwrap()
    }
    #[test]
    fn restart_keeps_contact_but_forgets_history() {
        let chat = fresh();
        let id = code(&chat.secret.public());
        let other = code(&SecretKey::generate().public());
        assert!(chat.pair(&id).is_err());
        assert!(chat.pair("invalid").is_err());
        chat.pair(&other).unwrap();
        assert!(chat.pair(&other).is_err());
        assert!(chat.unpair(&id).is_err());
        chat.room.lock().unwrap().push(Message {
            id: Uuid::new_v4().to_string(),
            mine: true,
            sender: None,
            text: "hello".into(),
            at: now(),
            status: "delivered",
        });
        let reloaded = Chat::open(chat.dir.clone()).unwrap();
        let data = reloaded.view();
        assert_eq!(data["me"], id);
        assert_eq!(data["peer"], other);
        assert_eq!(data["messages"], json!([]));
        reloaded.unpair(&other).unwrap();
        assert_eq!(reloaded.view()["peer"], Value::Null);
        assert!(!valid(&"x".repeat(2001)));
        assert!(valid(&"好".repeat(2000)));
        assert!(!valid("  "));
        fs::remove_dir_all(&chat.dir).unwrap();
    }
    #[tokio::test]
    async fn two_real_iroh_peers_exchange_and_revoke_on_loopback() {
        timeout(Duration::from_secs(16), async {
            let a = fresh();
            let b = fresh();
            let a_id = code(&a.secret.public());
            let b_id = code(&b.secret.public());
            a.pair(&b_id).unwrap();
            b.pair(&a_id).unwrap();
            a.send(&b_id, "offline".into()).await.unwrap();
            assert_eq!(a.view()["pendingCount"], 1);
            a.clear().unwrap();
            let left = bind(&a).await;
            let right = bind(&b).await;
            let dest = EndpointAddr::new(right.id()).with_ip_addr(right.bound_sockets()[0]);
            let (ab, ba) = tokio::join!(left.connect(dest, ALPN), async {
                right.accept().await.unwrap().await
            });
            let (ab, ba) = (ab.unwrap(), ba.unwrap());
            let aa = a.clone();
            let bb = b.clone();
            let t1 = tokio::spawn(async move { aa.session(ab).await.unwrap() });
            let t2 = tokio::spawn(async move { bb.session(ba).await.unwrap() });
            while !a.view()["online"].as_bool().unwrap() || !b.view()["online"].as_bool().unwrap() {
                tokio::task::yield_now().await;
            }
            let (x, y) = tokio::join!(a.send(&b_id, "你好🔔".into()), b.send(&a_id, "收到".into()));
            x.unwrap();
            y.unwrap();
            while a.view()["pendingCount"] != 0 || b.view()["pendingCount"] != 0 {
                sleep(Duration::from_millis(10)).await;
            }
            assert!(a.view()["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["text"] == "收到" && m["mine"] == false));
            assert!(b.view()["messages"]
                .as_array()
                .unwrap()
                .iter()
                .any(|m| m["text"] == "你好🔔" && m["mine"] == false));
            assert!(a.send(&a_id, "wrong recipient".into()).await.is_err());
            a.clear().unwrap();
            assert_eq!(a.view()["messages"], json!([]));
            assert_eq!(b.view()["messages"].as_array().unwrap().len(), 2);
            a.unpair(&b_id).unwrap();
            t1.await.unwrap();
            t2.await.unwrap();
            assert_eq!(b.view()["online"], false);
            b.send(&a_id, "no".into()).await.unwrap();
            assert_eq!(b.view()["pendingCount"], 1);
            left.close().await;
            right.close().await;
            fs::remove_dir_all(&a.dir).unwrap();
            fs::remove_dir_all(&b.dir).unwrap();
        })
        .await
        .expect("timed out");
    }
}

#[cfg(test)]
mod integration;
