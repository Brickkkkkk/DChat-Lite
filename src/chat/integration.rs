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

fn fixture(email: &str, migration: bool) -> Result<(TestServer, String, String)> {
    let key = hex::encode(SecretKey::generate().to_bytes());
    let mut server = TestServer(
        Command::new("node")
            .arg("cloud/tests/local-server.js")
            .env("DCHAT_INVITE_KEY", &key)
            .env("DEEPCHAT_TEST_EMAIL", email)
            .env("DEEPCHAT_TEST_MIGRATION", if migration { "1" } else { "0" })
            .stdout(Stdio::piped())
            .spawn()?,
    );
    let mut url = String::new();
    BufReader::new(server.0.stdout.take().unwrap()).read_line(&mut url)?;
    let url = url.trim();
    assert!(url.starts_with("http://127.0.0.1:"));
    Ok((server, url.to_string(), key))
}

fn issue_invite(key: &str, url: &str) -> Result<String> {
    let out = Command::new(if cfg!(windows) { "python" } else { "python3" })
        .args(["deploy/invite.py", "--url", "https://example.run.app"])
        .env("DCHAT_INVITE_KEY", key)
        .output()?;
    ensure!(out.status.success(), "mint");
    let token = String::from_utf8(out.stdout)?;
    let (prefix, blob) = token.trim().split_once('.').unwrap();
    let entry = String::from_utf8(B64.decode(blob)?)?.replace("https://example.run.app", url);
    Ok(format!("{prefix}.{}", B64.encode(entry)))
}

#[tokio::test]
#[ignore = "requires Node 22+, Python 3 and loopback"]
async fn offline_pair() -> Result<()> {
    let (_server, url, key) = fixture("0", false)?;
    let mint = || issue_invite(&key, &url);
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

const LINK: &str = "https://sample.firebaseapp.com/__/auth/action?mode=signIn&oobCode=example-1234";

// Exercise the real panel middleware on a temporary port, without touching
// any installed instance, starting P2P discovery, or loading a user profile.
async fn panel_captcha(chat: &Shared, url: &str) -> Result<Value> {
    let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await?;
    let endpoint = format!("http://{}/api/contacts/email_captcha", socket.local_addr()?);
    let app = crate::routes(crate::App {
        chat: chat.clone(),
        quit: Arc::new(Notify::new()),
        last: Arc::new(Mutex::new(std::time::Instant::now())),
        stop_key: Uuid::new_v4().to_string(),
    });
    let server = tokio::spawn(axum::serve(socket, app).into_future());
    let client = reqwest::Client::builder().no_proxy().build()?;
    let request = |origin: &str| {
        client
            .post(&endpoint)
            .header("Host", crate::HOST)
            .header("Origin", origin)
            .header("X-DChat", "1")
            .json(&json!({"url":url}))
    };
    assert_eq!(request("https://example.test").send().await?.status(), 403);
    let response = request(crate::ORIGIN).send().await?.error_for_status()?;
    assert_eq!(response.headers()["cache-control"], "no-store");
    let image = response.json().await?;
    server.abort();
    Ok(image)
}

#[tokio::test]
#[ignore = "requires Node 22+ and loopback"]
async fn email_code_uses_the_signed_mailbox_and_retries_only_the_current_session() -> Result<()> {
    let (_server, url, _) = fixture("code", false)?;
    let chat = tests::fresh();
    let email = "a@example.test";
    let first = chat.email_captcha(json!({"url":url})).await?;
    let mut body = json!({"url":url,"email":email,"captcha":first["captcha"],"answer":"3210"});
    let error = chat
        .contacts("email_start", body.clone())
        .await
        .unwrap_err();
    assert!(error.to_string().contains("图形验证码有误"));
    body["answer"] = json!("0123");
    let error = chat.contacts("email_start", body).await.unwrap_err();
    assert!(error.to_string().contains("图形验证码已过期"));
    let image = panel_captcha(&chat, &url).await?;
    assert_eq!(image.as_object().unwrap().len(), 2);
    assert!(image["image"].as_str().unwrap().starts_with("iVBOR"));
    let id = image["captcha"].as_str().unwrap();
    assert!(!chat.view().to_string().contains(id));
    for answer in [json!("123"), json!("012x"), json!(1234), Value::Null] {
        let body = json!({"url":url,"email":email,"captcha":id,"answer":answer});
        assert!(chat.contacts("email_start", body).await.is_err());
        assert_eq!(chat.view()["directory"]["emailPending"], false);
    }
    let body = json!({"url":url,"email":email,"captcha":id,"answer":"0123"});
    chat.contacts("email_start", body).await?;
    let state = chat.view();
    let session = &state["directory"]["emailSession"];
    assert_eq!(state["directory"]["emailMethod"], "code");
    let remaining = state["directory"]["emailResendInMs"].as_u64().unwrap();
    assert!((1..=60_000).contains(&remaining));
    assert_eq!(state["directory"]["emailUrl"], url);
    assert!(chat.email_captcha(json!({"url":url})).await.is_err());
    for body in [
        json!({"session":session,"link":LINK}),
        json!({"session":session,"code":12345}),
        json!({"session":session,"code":"012345 "}),
        json!({"session":session,"code":"012345","link":LINK}),
        json!({"session":session,"code":"012345","email":"b@example.test"}),
        json!({"session":session,"code":"012345","url":"https://other.run.app"}),
        json!({"session":Uuid::new_v4(),"code":"012345"}),
    ] {
        assert!(chat.contacts("email_login", body).await.is_err());
    }
    let wrong = json!({"session":session,"code":"654321"});
    let err = chat.contacts("email_login", wrong).await.unwrap_err();
    assert!(err.to_string().contains("验证码有误"));
    assert_eq!(&chat.view()["directory"]["emailSession"], session);
    assert!(
        chat.view()["directory"]["emailResendInMs"]
            .as_u64()
            .unwrap()
            <= remaining
    );
    let during = chat.view().to_string();
    let correct = json!({"session":session,"code":"012345"});
    chat.contacts("email_login", correct.clone()).await?;
    let after = chat.view();
    assert!(after["directory"]["emailMethod"].is_null());
    assert!(after["directory"]["emailResendInMs"].is_null());
    assert!(after["directory"]["emailSession"].is_null());
    assert_eq!(after["cloud"]["url"], url);
    assert_eq!(fs::read_to_string(chat.dir.join("mailbox"))?, url);
    assert!(chat.contacts("email_login", correct).await.is_err());
    for private in [
        email,
        id,
        image["image"].as_str().unwrap(),
        "\"0123\"",
        "\"012345\"",
        "\"654321\"",
    ] {
        assert!(!during.contains(private));
        assert!(!after.to_string().contains(private));
    }
    fs::remove_dir_all(&chat.dir)?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires Node 22+ and loopback"]
async fn email_code_lock_releases_session_without_falling_back_to_links() -> Result<()> {
    let (_server, url, _) = fixture("code", false)?;
    let chat = tests::fresh();
    let email = "b@example.test";
    let link = json!({"url":url,"email":email});
    let error = chat.contacts("email_start", link).await.unwrap_err();
    assert!(error.to_string().contains("请使用邮箱验证码"));
    assert!(chat.view()["directory"]["emailMethod"].is_null());
    let image = chat.email_captcha(json!({"url":url})).await?;
    let body = json!({"url":url,"email":email,"captcha":image["captcha"],"answer":"0123"});
    chat.contacts("email_start", body).await?;
    let session = chat.view()["directory"]["emailSession"].clone();
    let wrong = json!({"session":session,"code":"999999"});
    for _ in 0..4 {
        assert!(chat.contacts("email_login", wrong.clone()).await.is_err());
        assert_eq!(chat.view()["directory"]["emailSession"], session);
    }
    let error = chat.contacts("email_login", wrong).await.unwrap_err();
    assert!(error.to_string().contains("错误次数过多"));
    let state = chat.view();
    assert!(state["directory"]["emailSession"].is_null());
    assert!(state["directory"]["emailMethod"].is_null());
    assert!(state["cloud"]["url"].is_null());
    assert!(!chat.dir.join("mailbox").exists());
    fs::remove_dir_all(&chat.dir)?;
    Ok(())
}

async fn start(chat: &Chat, url: &str, email: &str) -> Result<String> {
    chat.contacts("email_start", json!({"url":url,"email":email}))
        .await?;
    let state = chat.view();
    let directory = &state["directory"];
    assert_eq!(directory["emailPending"], true);
    assert_eq!(directory["emailMethod"], "link");
    assert_eq!(directory.get("emailResendInMs"), Some(&Value::Null));
    assert_eq!(directory["emailUrl"], url);
    for private in [LINK, email, &"a".repeat(32)] {
        assert!(!state.to_string().contains(private));
    }
    Ok(directory["emailSession"].as_str().unwrap().to_owned())
}

async fn login(chat: &Chat, url: &str, email: &str, name: &str) -> Result<()> {
    let session = start(chat, url, email).await?;
    chat.contacts(
        "email_login",
        json!({"session":session, "name":name, "link":LINK}),
    )
    .await?;
    let state = chat.view();
    assert_eq!(state["directory"]["emailPending"], false);
    assert!(state["directory"]["emailMethod"].is_null());
    assert!(state["directory"]["emailSession"].is_null());
    assert_eq!(state["cloud"]["url"], url);
    assert_eq!(fs::read_to_string(chat.dir.join("mailbox"))?, url);
    // After first login only a device identity and the origin may be on disk.
    for file in fs::read_dir(&chat.dir)? {
        let path = file?.path();
        if path.is_file() {
            let data = fs::read(path)?;
            for value in [email, LINK, &"a".repeat(32)] {
                assert!(!data.windows(value.len()).any(|v| v == value.as_bytes()));
            }
        }
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires Node 22+ and loopback"]
async fn email_challenge_is_local_single_session_and_bound_to_the_start_origin() -> Result<()> {
    let (_server, url, _) = fixture("1", false)?;
    let a = tests::fresh();
    let dir = a.dir.clone();
    let email = "a@example.test";
    // This old fixture accepts the extra fields but returns a link challenge.
    let numeric = json!({"email":email,"url":url,"captcha":"a".repeat(32),"answer":"0123"});
    let error = a.contacts("email_start", numeric).await.unwrap_err();
    assert!(error.to_string().contains("登录方式不符"));
    assert!(!a.view()["directory"]["emailPending"].as_bool().unwrap());
    let session = start(&a, &url, email).await?;
    assert_eq!(fs::read_dir(&dir)?.count(), 1);
    assert!(a
        .contacts(
            "email_start",
            json!({"email":email,"url":"https://other.run.app"})
        )
        .await
        .is_err());
    for payload in [
        json!({"link":LINK, "session":session, "url":"https://other.run.app"}),
        json!({"link":LINK, "session":session, "email":"b@example.test"}),
        json!({"code":"001234", "session":session}),
        json!({"code":"001234", "link":LINK, "session":session}),
        json!({"link":LINK, "session":session, "challenge":"b".repeat(32)}),
        json!({"link":LINK, "session":Uuid::new_v4()}),
        json!({"link":LINK}),
        json!({"link":"https://unexpected.example/","session":session}),
        json!({"link":format!("{LINK}-bad"), "session":session}),
    ] {
        assert!(a.contacts("email_login", payload).await.is_err());
        assert!(!a.view().to_string().contains(email));
        assert!(!a.view().to_string().contains("oobCode"));
    }
    a.contacts("cancel_login", json!({})).await?;
    assert_eq!(a.view()["directory"]["emailPending"], false);
    let next = start(&a, &url, email).await?;
    assert_ne!(session, next);
    assert!(a
        .contacts("email_login", json!({"link":LINK,"session":session}))
        .await
        .is_err());
    drop(a);
    let a = Chat::open(dir.clone())?;
    assert_eq!(a.view()["directory"]["emailPending"], false);
    assert!(a
        .contacts("email_login", json!({"link":LINK,"session":next}))
        .await
        .is_err());
    login(&a, &url, email, "A").await?;
    assert!(a
        .contacts(
            "email_start",
            json!({"email":email,"url":"https://other.run.app"})
        )
        .await
        .is_err());
    assert!(!a.view().to_string().contains(LINK));
    fs::remove_dir_all(dir)?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires Node 22+ and loopback"]
async fn email_devices_route_separately_revoke_and_preserve_dormant_friendships() -> Result<()> {
    let (_server, url, _) = fixture("1", false)?;
    let a = tests::fresh();
    let phone = tests::fresh();
    let b = tests::fresh();
    let aid = code(&a.secret.public());
    let mobile = code(&phone.secret.public());
    let bid = code(&b.secret.public());
    let manual = code(&SecretKey::generate().public());
    phone.pair(&manual)?;
    phone.send(&manual, "local pending".into()).await?;
    login(&a, &url, "a@example.test", "A").await?;
    login(&phone, &url, "a@example.test", "").await?;
    login(&b, &url, "b@example.test", "B").await?;
    let account = a.view()["directory"]["me"]["code"].clone();
    assert_eq!(phone.view()["directory"]["me"]["code"], account);
    assert_eq!(phone.view()["directory"]["me"]["name"], "A");
    b.contacts("request", json!({"code":account})).await?;
    let id = b.view()["directory"]["outgoing"][0]["id"].clone();
    let to_b = json!({"peer":bid,"id":id});
    let to_a = json!({"peer":aid,"id":id});
    let to_phone = json!({"peer":mobile,"id":id});
    a.contacts("refresh", json!({})).await?;
    a.contacts("accept", to_b.clone()).await?;
    b.contacts("refresh", json!({})).await?;
    assert_eq!(
        b.view()["directory"]["friends"].as_array().unwrap().len(),
        1
    );
    assert_eq!(
        b.view()["directory"]["friends"][0]["devices"],
        json!([aid, mobile])
    );
    b.contacts("open", to_phone.clone()).await?;
    assert_eq!(b.view()["directory"]["active"], mobile);
    b.send(&mobile, "phone only".into()).await?;
    a.contacts("open", to_b.clone()).await?;
    a.poll().await?;
    assert_eq!(a.view()["messages"], json!([]));
    phone.contacts("refresh", json!({})).await?;
    phone.contacts("open", to_b.clone()).await?;
    phone.poll().await?;
    assert_eq!(phone.view()["messages"][0]["text"], "phone only");
    b.contacts("open", to_a.clone()).await?;
    assert_eq!(b.view()["messages"], json!([]));
    b.contacts("open", to_phone.clone()).await?;
    assert_eq!(b.view()["messages"][0]["text"], "phone only");
    assert!(a.contacts("revoke", json!({"peer":aid})).await.is_err());
    assert!(a.contacts("revoke", json!({"peer":bid})).await.is_err());
    a.contacts("revoke", json!({"peer":mobile})).await?;
    assert_eq!(a.view()["directory"]["devices"], json!([aid]));
    assert!(phone.poll().await.is_err());
    assert_eq!(phone.view()["directory"]["revoked"], true);
    assert!(phone.view()["directory"]["active"].is_null());
    assert_eq!(phone.view()["peer"], manual);
    assert_eq!(phone.view()["messages"][0]["text"], "local pending");
    assert!(phone.send(&bid, "stale".into()).await.is_err());
    b.contacts("refresh", json!({})).await?;
    assert!(b.view()["peer"].is_null());
    assert!(b.contacts("open", to_phone).await.is_err());
    b.contacts("open", to_a.clone()).await?;
    a.leave().await?;
    b.contacts("refresh", json!({})).await?;
    assert_eq!(b.view()["directory"]["friends"][0]["devices"], json!([]));
    assert!(b.contacts("open", to_a.clone()).await.is_err());
    login(&a, &url, "a@example.test", "").await?;
    assert_eq!(a.view()["directory"]["me"]["code"], account);
    b.contacts("refresh", json!({})).await?;
    assert!(b.view()["peer"].is_null());
    b.contacts("open", to_a).await?;
    for user in [a, phone, b] {
        fs::remove_dir_all(&user.dir)?;
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires Node 22+, Python 3 and loopback"]
async fn email_migration_retains_legacy_profile_and_relationship() -> Result<()> {
    let (_server, url, key) = fixture("1", true)?;
    let a = tests::fresh();
    let b = tests::fresh();
    for (chat, name) in [(&a, "A"), (&b, "B")] {
        chat.contacts(
            "register",
            json!({"name":name,"invite":issue_invite(&key,&url)?}),
        )
        .await?;
    }
    let profile = a.view()["directory"]["me"].clone();
    b.contacts("request", json!({"code":profile["code"]}))
        .await?;
    a.contacts("refresh", json!({})).await?;
    let incoming = a.view()["directory"]["incoming"][0].clone();
    let peer = json!({"peer":incoming["peer"],"id":incoming["id"]});
    a.contacts("accept", peer.clone()).await?;
    a.contacts("open", peer.clone()).await?;
    login(&a, &url, "a@example.test", "").await?;
    assert_eq!(a.view()["directory"]["me"], profile);
    assert_eq!(a.view()["directory"]["active"], peer["peer"]);
    assert_eq!(a.view()["directory"]["friends"][0]["id"], peer["id"]);
    assert_eq!(a.view()["directory"]["devices"], json!([profile["peer"]]));
    fs::remove_dir_all(&a.dir)?;
    fs::remove_dir_all(&b.dir)?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires Node 22+ and loopback"]
async fn group_and_direct_unread_survive_restart_until_explicitly_read() -> Result<()> {
    let (_server, url, _) = fixture("1", false)?;
    let a = tests::fresh();
    let b = tests::fresh();
    let mobile = tests::fresh();
    let c = tests::fresh();
    let aid = code(&a.secret.public());
    c.pair(&aid)?;
    login(&a, &url, "a@example.test", "甲").await?;
    login(&b, &url, "b@example.test", "乙").await?;
    login(&mobile, &url, "b@example.test", "手机").await?;
    login(&c, &url, "c@example.test", "丙").await?;
    let bid = code(&b.secret.public());
    let cid = code(&c.secret.public());
    let account = a.view()["directory"]["me"]["code"].clone();
    for friend in [&b, &c] {
        friend.contacts("request", json!({"code": account})).await?;
        a.contacts("refresh", json!({})).await?;
        let request = a.view()["directory"]["incoming"][0].clone();
        a.contacts("accept", json!({"peer":request["peer"],"id":request["id"]}))
            .await?;
        friend.contacts("refresh", json!({})).await?;
    }
    let link = b.view()["directory"]["friends"][0]["id"].clone();
    // A manual pair upgraded to friends shares history. The read token
    // follows the active route, and stale routes cannot clear new messages.
    let c_link = c.view()["directory"]["friends"][0]["id"].clone();
    a.contacts("open", json!({"id":c_link,"peer":cid})).await?;
    a.send(&cid, "原设备".into()).await?;
    c.poll().await?;
    let manual = c.view()["conversations"][0].clone();
    assert!(manual.get("link").is_none());
    assert_eq!(manual["peer"], aid);
    c.contacts("read", json!({"peer":aid,"lastId":manual["lastId"]}))
        .await?;
    c.contacts("open", json!({"id":c_link,"peer":aid})).await?;
    a.send(&cid, "同一好友".into()).await?;
    c.poll().await?;
    let friend = c.view()["conversations"][0].clone();
    assert_eq!(friend["link"], c_link);
    assert_eq!(friend["unread"], 1);
    assert_eq!(c.view()["messages"].as_array().unwrap().len(), 2);
    c.contacts("back", json!({})).await?;
    assert!(c
        .contacts(
            "read",
            json!({"peer":aid,"link":c_link,"lastId":friend["lastId"]})
        )
        .await
        .is_err());
    c.clear_for(Some(&aid))?;
    assert_eq!(c.view()["conversations"], json!([]));
    assert!(a
        .contacts("group_create", json!({"name":"重复", "peers":[bid,bid]}))
        .await
        .is_err());
    a.contacts("group_create", json!({"name":"讨论", "peers":[bid,cid]}))
        .await?;
    let group = a.view()["activeGroup"].clone();
    assert!(group.is_string() && a.view()["peer"].is_null());
    let send = |text: &str| json!({"group": group, "text":text});
    let open = json!({"group": group});
    a.contacts("group_send", send("群里第一条")).await?;
    a.contacts("open", json!({"id":link,"peer":bid})).await?;
    a.send(&bid, "私聊第一条".into()).await?;
    // No selected conversation and the new group isn't in B's cached directory.
    assert!(b.view()["peer"].is_null() && b.view()["directory"]["groups"] == json!([]));
    b.check_mail();
    timeout(Duration::from_secs(5), async {
        while b.view()["conversations"].as_array().unwrap().len() != 2
            || b.view()["cloud"]["busy"] == true
        {
            sleep(Duration::from_millis(20)).await;
        }
    })
    .await?;
    assert_eq!(b.view()["messages"], json!([]));
    let rows = b.view()["conversations"].clone();
    assert!(rows.as_array().unwrap().iter().all(|r| r["unread"] == 1));
    let direct = rows
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["peer"] == aid)
        .unwrap();
    let first = direct["lastId"].clone();
    assert_eq!(direct["link"], link);
    let old_read = json!({"peer":aid,"link":link,"lastId":first});
    assert!(b.contacts("read", old_read.clone()).await.is_err());
    mobile.poll().await?;
    assert_eq!(mobile.view()["conversations"].as_array().unwrap().len(), 1);
    assert_eq!(mobile.view()["conversations"][0]["group"], group);
    assert_eq!(mobile.view()["conversations"][0]["sender"], aid);
    c.poll().await?;
    assert_eq!(c.view()["conversations"][0]["group"], group);
    b.poll().await?;
    assert_eq!(b.view()["conversations"], rows);

    let dir = b.dir.clone();
    drop(b);
    let b = Chat::open(dir.clone())?;
    assert_eq!(b.view()["conversations"], json!([]));
    b.contacts("refresh", json!({})).await?;
    assert_eq!(b.view()["conversations"], rows);
    b.contacts("group_open", open.clone()).await?;
    assert_eq!(b.view()["activeGroup"], group);
    assert_eq!(b.view()["messages"][0]["sender"], aid);
    assert_eq!(b.view()["messages"][0]["text"], "群里第一条");
    let received = b.view()["messages"][0]["id"].clone();
    let group_read = json!({"group":group,"lastId":received});
    b.contacts("read", group_read.clone()).await?;
    b.contacts("read", group_read).await?;
    b.contacts("group_send", send("乙的回复")).await?;
    mobile.poll().await?;
    assert_eq!(
        mobile.view()["conversations"][0]["unread"],
        1,
        "sender's own account is excluded"
    );
    a.poll().await?;
    assert_eq!(a.view()["peer"], bid);
    assert!(a.view()["messages"]
        .as_array()
        .unwrap()
        .iter()
        .all(|m| m["mine"] == true));
    assert!(a.view()["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["group"] == group && r["text"] == "乙的回复" && r["unread"] == 1));
    a.send(&bid, "私聊第二条".into()).await?;
    b.poll().await?;
    assert_eq!(b.view()["activeGroup"], group);
    b.contacts("open", json!({"id":link,"peer":aid})).await?;
    assert!(b.view()["activeGroup"].is_null());
    assert_eq!(b.view()["messages"].as_array().unwrap().len(), 2);
    assert!(b.contacts("read", old_read).await.is_err());
    let latest = b.view()["messages"][1]["id"].clone();
    assert!(b
        .contacts("read", json!({"peer":aid,"lastId":latest}))
        .await
        .is_err());
    assert!(b.view()["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["peer"] == aid && r["unread"] == 2));
    b.contacts("read", json!({"peer":aid,"link":link,"lastId":latest}))
        .await?;
    drop(b);
    let b = Chat::open(dir)?;
    b.contacts("refresh", json!({})).await?;
    assert_eq!(
        b.view()["conversations"],
        json!([]),
        "read history is memory-only"
    );
    c.contacts("group_open", open.clone()).await?;
    c.contacts("group_leave", open.clone()).await?;
    assert!(c.view()["activeGroup"].is_null());
    assert_eq!(c.view()["conversations"], json!([]));
    assert!(c.contacts("group_send", send("过期")).await.is_err());
    a.contacts("group_leave", open).await?;
    mobile.contacts("refresh", json!({})).await?;
    assert_eq!(mobile.view()["conversations"], json!([]));
    assert_eq!(b.view()["directory"]["groups"].as_array().unwrap().len(), 1);
    b.contacts("refresh", json!({})).await?;
    assert_eq!(b.view()["directory"]["groups"], json!([]));
    for chat in [a, b, c, mobile] {
        fs::remove_dir_all(&chat.dir)?;
    }
    Ok(())
}

#[tokio::test]
#[ignore = "requires Node 22+ and loopback"]
async fn unusable_batch_and_colliding_sender_ids_do_not_hide_other_messages() -> Result<()> {
    let (_server, url, _) = fixture("1", false)?;
    let a = tests::fresh();
    let b = tests::fresh();
    let c = tests::fresh();
    login(&a, &url, "a@example.test", "甲").await?;
    login(&b, &url, "b@example.test", "乙").await?;
    login(&c, &url, "c@example.test", "丙").await?;
    let account = a.view()["directory"]["me"]["code"].clone();
    for friend in [&b, &c] {
        friend.contacts("request", json!({"code": account})).await?;
        a.contacts("refresh", json!({})).await?;
        let request = a.view()["directory"]["incoming"][0].clone();
        a.contacts("accept", json!({"peer":request["peer"],"id":request["id"]}))
            .await?;
    }
    let bid = code(&b.secret.public());
    let cid = code(&c.secret.public());
    a.contacts("group_create", json!({"name":"讨论", "peers":[bid,cid]}))
        .await?;
    let group = a.view()["activeGroup"].clone();
    let group_id = Uuid::parse_str(group.as_str().unwrap())?;
    let mailbox = |chat: &Chat| chat.room.lock().unwrap().cloud.mailbox.clone().unwrap();
    let (pk, sig) = crate::capsule::signed_box(&a.secret);
    let gateway = mailbox(&c);
    for i in 0..11 {
        let id = Uuid::new_v4();
        let time = if i < 5 { now() - 90_000_000 } else { now() };
        let mut packet = crate::capsule::seal_offline_capsule(
            &c.secret,
            &a.secret.public(),
            (&pk, &sig),
            &id,
            time,
            "下一批",
        )?;
        if (5..10).contains(&i) {
            packet[71] ^= 1;
        }
        gateway
            .queue(&c.secret, &a.secret.public(), &id, B64.encode(packet))
            .await?;
    }
    let warning = a.poll().await.unwrap_err();
    assert!(warning.to_string().contains("已跳过 10 条"), "{warning}");
    assert_eq!(a.view()["conversations"], json!([]));
    a.poll().await?;
    assert_eq!(a.view()["conversations"][0]["text"], "下一批");

    let id = Uuid::new_v4();
    for (sender, other, text) in [(&b, &c, "乙的消息"), (&c, &b, "丙的消息")] {
        let mut packets = vec![];
        for recipient in [&a, other] {
            let (pk, sig) = crate::capsule::signed_box(&recipient.secret);
            let peer = recipient.secret.public();
            let raw = crate::capsule::seal_capsule(
                &sender.secret,
                &peer,
                (&pk, &sig),
                &id,
                Some(&group_id),
                now(),
                text,
            )?;
            packets.push(json!({"peer":code(&peer),"packet":B64.encode(raw)}));
        }
        mailbox(sender)
            .request(
                &sender.secret,
                "group_send",
                json!({"group":group,"id":id,"packets":packets}),
            )
            .await?;
        a.poll().await?;
    }
    let history = a.view()["messages"].clone();
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert_ne!(history[0]["id"], history[1]["id"]);
    assert!(a
        .contacts("read", json!({"group":group, "lastId":history[0]["id"]}))
        .await
        .is_err());
    b.contacts("refresh", json!({})).await?;
    b.contacts("group_leave", json!({"group":group})).await?;
    a.contacts("refresh", json!({})).await?;
    let dir = a.dir.clone();
    drop(a);
    let a = Chat::open(dir)?;
    a.contacts("refresh", json!({})).await?;
    a.contacts("group_open", json!({"group":group})).await?;
    assert_eq!(a.view()["messages"][0]["text"], "乙的消息");
    assert_eq!(a.view()["messages"][1]["text"], "丙的消息");
    assert!(a.view()["conversations"]
        .as_array()
        .unwrap()
        .iter()
        .any(|r| r["group"] == group && r["unread"] == 2));
    for chat in [a, b, c] {
        fs::remove_dir_all(&chat.dir)?;
    }
    Ok(())
}
