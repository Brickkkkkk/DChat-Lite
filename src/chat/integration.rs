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
    a.leave().await?;
    fs::remove_dir_all(&a.dir)?;
    fs::remove_dir_all(&dir)?;
    Ok(())
}
