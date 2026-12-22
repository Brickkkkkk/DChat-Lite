//! Start the real Node request handler with in-memory transactions. No cloud,
//! DNS, application profile, relay or deployed credential participates.
use super::*;
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
};

struct TestServer(Child);
impl Drop for TestServer {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

#[tokio::test]
#[ignore = "requires Node 22+, Python 3 and loopback"]
async fn offline_pair() -> Result<()> {
    let key = hex::encode(SecretKey::generate().to_bytes());
    let mut server = TestServer(
        Command::new("node")
            .arg("cloud/tests/local-server.js")
            .env("DCHAT_INVITE_KEY", &key)
            .stdout(Stdio::piped())
            .spawn()?,
    );
    let mut url = String::new();
    BufReader::new(server.0.stdout.take().unwrap()).read_line(&mut url)?;
    let url = url.trim();
    assert!(url.starts_with("http://127.0.0.1:"));
    let mint = || -> Result<String> {
        let out = Command::new(if cfg!(windows) { "python" } else { "python3" })
            .args(["deploy/invite.py", "--url", "https://example.run.app"])
            .env("DCHAT_INVITE_KEY", &key)
            .output()?;
        ensure!(out.status.success(), "mint");
        let token = String::from_utf8(out.stdout)?;
        let (prefix, blob) = token.trim().split_once('.').unwrap();
        let entry = String::from_utf8(B64.decode(blob)?)?.replace("https://example.run.app", url);
        Ok(format!("{prefix}.{}", B64.encode(entry)))
    };
    let a = tests::fresh();
    let b = tests::fresh();
    let aid = code(&a.secret.public());
    let bid = code(&b.secret.public());
    a.pair(&bid)?;
    b.pair(&aid)?;
    assert!(a.view()["cloud"]["url"].is_null());
    a.send(&bid, "P2P only".into()).await?;
    assert_eq!(a.view()["pendingCount"], 1);
    let invite = mint()?;
    a.join(invite.clone()).await?;
    assert_eq!(fs::read_to_string(a.dir.join("mailbox"))?, url);
    assert!(!a.view().to_string().contains(&invite));
    assert!(b.join(invite).await.is_err());
    assert!(a.send(&bid, "no recipient yet".into()).await.is_err());
    b.join(mint()?).await?;
    let dir = b.dir.clone();
    drop(b);
    let text = "🟢".repeat(2000);
    a.send(&bid, text.clone()).await?;
    assert_eq!(
        a.view()["messages"].as_array().unwrap().last().unwrap()["status"],
        "queued"
    );
    let b = Chat::open(dir.clone())?;
    assert_eq!(b.view()["cloud"]["url"], url);
    b.poll().await?;
    assert_eq!(b.view()["messages"][0]["text"], text);
    assert_eq!(b.view()["messages"].as_array().unwrap().len(), 1);
    assert_eq!(
        a.view()["pendingCount"],
        1,
        "joining a mailbox cannot upload a local draft"
    );
    assert!(!b.view()["online"].as_bool().unwrap());
    drop(b);
    let b = Chat::open(dir.clone())?;
    b.poll().await?;
    assert_eq!(
        b.view()["messages"],
        json!([]),
        "ack removes the server copy"
    );
    b.send(&aid, "收到".into()).await?;
    a.check_mail();
    timeout(Duration::from_secs(3), async {
        while !a.view()["messages"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| m["text"] == "收到")
        {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await?;
    b.leave().await?;
    assert!(a.send(&bid, "deactivated".into()).await.is_err());
    assert!(b.view()["cloud"]["url"].is_null());
    assert!(!dir.join("mailbox").exists());

    // A new device joins with its own one-use invitation. Test the exact
    // handlers consumed by the panel, including account migration from v0.4.
    let c = tests::fresh();
    let d = tests::fresh();
    let cid = code(&c.secret.public());
    let did = code(&d.secret.public());
    let register = mint()?;
    c.contacts("register", json!({"name":"小丙","invite":register}))
        .await?;
    assert!(d
        .contacts("register", json!({"name":"假冒","invite":register}))
        .await
        .is_err());
    assert!(!d.dir.join("mailbox").exists());
    assert!(!c.view().to_string().contains(&register));
    assert_eq!(c.view()["directory"]["me"]["name"], "小丙");
    assert!(!c.view()["directory"]["busy"].as_bool().unwrap());
    d.contacts("register", json!({"name":"丁","invite":mint()?}))
        .await?;
    a.contacts("refresh", json!({})).await?;
    assert!(a.view()["directory"]["me"].is_null());
    a.contacts("profile", json!({"name":"A"})).await?;
    let acode = a.view()["directory"]["me"]["code"].clone();
    a.contacts("profile", json!({"name":"新昵称"})).await?;
    assert_eq!(a.view()["directory"]["me"]["code"], acode);
    let ccode = c.view()["directory"]["me"]["code"].clone();
    assert!(a.contacts("request", json!({"code":acode})).await.is_err());
    a.contacts("request", json!({"code":ccode})).await?;
    let link_id = a.view()["directory"]["outgoing"][0]["id"].clone();
    let c_link = json!({"id":link_id,"peer":cid});
    let a_link = json!({"id":link_id,"peer":aid});
    assert!(a.contacts("open", c_link.clone()).await.is_err());
    assert!(a.contacts("accept", c_link.clone()).await.is_err());
    c.contacts("refresh", json!({})).await?;
    assert_eq!(c.view()["directory"]["incoming"][0]["name"], "新昵称");
    c.contacts("accept", a_link.clone()).await?;
    a.contacts("refresh", json!({})).await?;
    assert_eq!(a.view()["peer"], bid);
    assert_eq!(a.view()["pendingCount"], 1);
    a.contacts("open", c_link.clone()).await?;
    assert_eq!(a.view()["directory"]["active"], cid);
    assert_eq!(a.view()["pendingCount"], 0);
    assert!(a.view()["messages"].as_array().unwrap().is_empty());
    assert!(a.send(&bid, "wrong room".into()).await.is_err());
    a.send(&cid, "给丙的离线消息".into()).await?;
    c.contacts("open", a_link.clone()).await?;
    c.poll().await?;
    assert_eq!(c.view()["messages"][0]["text"], "给丙的离线消息");
    // A second friend can be selected without changing the saved P2P pair.
    d.contacts("request", json!({"code":acode})).await?;
    a.contacts("refresh", json!({})).await?;
    let d_link = json!({"id":a.view()["directory"]["incoming"][0]["id"],"peer":did});
    a.contacts("accept", d_link.clone()).await?;
    a.contacts("open", d_link.clone()).await?;
    assert_eq!(a.view()["peer"], did);
    assert!(a.view()["messages"].as_array().unwrap().is_empty());
    a.contacts("open", c_link.clone()).await?;
    assert_eq!(a.view()["messages"][0]["text"], "给丙的离线消息");
    assert!(a.unpair(&cid).is_err());
    let c_dir = c.dir.clone();
    drop(c);
    let c = Chat::open(c_dir.clone())?;
    assert!(c.view()["peer"].is_null());
    c.contacts("refresh", json!({})).await?;
    assert_eq!(c.view()["directory"]["me"]["code"], ccode);
    c.contacts("remove", a_link.clone()).await?;
    assert!(a.contacts("open", c_link).await.is_err());
    assert!(a.view()["directory"]["active"].is_null());
    assert_eq!(a.view()["peer"], bid);
    assert_eq!(a.view()["pendingCount"], 1);
    a.contacts("open", d_link).await?;
    a.contacts("back", json!({})).await?;
    assert_eq!(a.view()["messages"][0]["text"], "P2P only");
    // Completing removal on another device cannot silently erase a local
    // P2P user's queued messages.
    d.leave().await?;
    c.leave().await?;
    fs::remove_dir_all(&c_dir)?;
    fs::remove_dir_all(&d.dir)?;
    a.leave().await?;
    fs::remove_dir_all(&a.dir)?;
    fs::remove_dir_all(&dir)?;
    Ok(())
}
