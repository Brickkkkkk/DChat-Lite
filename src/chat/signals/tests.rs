use super::*;
use crate::mailbox::{Mailbox, NotEnrolled};
use axum::{routing::post, Json, Router};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
};

#[test]
fn only_trusted_urls_and_same_region_redirects() -> Result<()> {
    let path = format!("/signals/{}.json", "1".repeat(64));
    let origin = "https://example.asia-southeast1.firebasedatabase.app";
    let url = Url::parse(&format!("{origin}{path}"))?;
    assert!(valid_endpoint(url.as_str()));
    assert!(valid_endpoint(&format!(
        "https://test.firebaseio.com{path}"
    )));
    for bad in [
        "http://example.firebaseio.com",
        "https://example.firebaseio.com:80",
        "https://a@b.firebaseio.com",
        "https://example.firebaseio.com.evil.test",
        "https://invalid.firebasedatabase.app",
        "https://foo.bar.firebaseio.com",
    ] {
        assert!(!valid_endpoint(&format!("{bad}{path}")));
    }
    assert!(!valid_endpoint(&format!("{origin}{path}?auth=x")));
    assert!(shard(
        &url,
        &Url::parse(&format!(
            "https://server.asia-southeast1.firebasedatabase.app{path}?ns=example"
        ))?
    ));
    for bad in [
        format!("https://evil.test{path}"),
        format!("https://example.firebaseio.com{path}"),
        format!("{origin}{path}?ns=other"),
        format!("{origin}/not-this-device.json"),
    ] {
        assert!(!shard(&url, &Url::parse(&bad)?));
    }
    Ok(())
}

fn event(n: u32) -> String {
    format!("event: put\r\ndata: {{\"path\":\"/\",\"data\":\"{n:032x}\"}}\r\n\r\n")
}

#[test]
fn split_frames_duplicate_markers_and_keepalives() -> Result<()> {
    let mut events = Events::default();
    let data = format!(
        "{}{}event: keep-alive\ndata: null\n\n{}: ping\n\n",
        event(1),
        event(1),
        event(2)
    );
    let mut count = 0;
    for byte in data.bytes() {
        count += usize::from(events.byte(byte)?);
    }
    assert_eq!(count, 2);
    for bad in [
        "event: cancel\ndata: null\n\n",
        "event: put\ndata: {\"path\":\"/\",\"data\":\"message\"}\n\n",
        &"a".repeat(2049),
    ] {
        let mut parser = Events::default();
        assert!(bad.bytes().any(|b| parser.byte(b).is_err()));
    }
    Ok(())
}

#[test]
fn slow_fallback_requires_a_healthy_stream() {
    let mut cloud = offline::Cloud::default();
    cloud.last_check = Some(Instant::now() - Duration::from_secs(80));
    assert!(cloud.due());
    cloud.streaming = true;
    assert!(!cloud.due());
    cloud.last_check = Some(Instant::now() - Duration::from_secs(301));
    assert!(cloud.due());
}

#[tokio::test]
async fn changes_wake_multiple_local_panels_without_a_cloud_request() -> Result<()> {
    let chat = crate::chat::tests::fresh();
    let state = chat.view();
    let known = state["revision"].as_str();
    assert!(chat.wait_delta(known, false).await.is_none());
    let update = async {
        tokio::task::yield_now().await;
        chat.room.lock().unwrap().changed();
    };
    let (one, two, _) = timeout(Duration::from_secs(1), async {
        tokio::join!(
            chat.wait_delta(known, true),
            chat.wait_delta(known, true),
            update
        )
    })
    .await?;
    assert!(one.is_some());
    assert_eq!(one, two);
    fs::remove_dir_all(&chat.dir)?;
    Ok(())
}

async fn connect_mock(server: &TcpListener) -> Result<TcpStream> {
    let (mut socket, _) = timeout(Duration::from_secs(5), server.accept()).await??;
    let mut bytes = Vec::new();
    while !bytes.ends_with(b"\r\n\r\n") {
        bytes.push(socket.read_u8().await?);
        ensure!(bytes.len() <= 1024);
    }
    assert!(std::str::from_utf8(&bytes)?.contains("accept: text/event-stream"));
    socket
        .write_all(
            b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n",
        )
        .await?;
    Ok(socket)
}

async fn until(condition: impl Fn() -> bool) -> Result<()> {
    timeout(Duration::from_secs(4), async {
        while !condition() {
            sleep(Duration::from_millis(10)).await;
        }
    })
    .await?;
    Ok(())
}

#[tokio::test]
#[ignore = "requires loopback sockets"]
async fn signal_wakes_inbox_drains_bursts_reconnects_and_stops_on_revocation() -> Result<()> {
    let chat = crate::chat::tests::fresh();
    let sender = SecretKey::generate();
    let peer = code(&sender.public());
    let me = code(&chat.secret.public());
    let link = Uuid::new_v4();
    let signals = TcpListener::bind("127.0.0.1:0").await?;
    let api = TcpListener::bind("127.0.0.1:0").await?;
    let service = format!("http://{}", api.local_addr()?);
    let channel = format!(
        "http://{}/signals/{}.json",
        signals.local_addr()?,
        "2".repeat(64)
    );
    let listing = json!({"signal":channel, "groups":[],"friends":[{
        "peer":peer,"devices":[peer],"name":"Friend","id":link}],
        "me":{"peer":me,"name":"User","code":"1234567890abcdef"},
        "devices":[me],"incoming":[],"outgoing":[]});
    let (pk, sig) = crate::capsule::signed_box(&chat.secret);
    let messages = (0..12).map(|i| {
        let id = Uuid::new_v4();
        let packet = crate::capsule::seal_offline_capsule(
            &sender,&chat.secret.public(),(&pk,&sig),&id,now(),&format!("test {i}")).unwrap();
        json!({"receipt":Uuid::new_v4(),"id":id,"peer":peer,"link":link,"packet":B64.encode(packet)})
    }).collect::<Vec<Value>>();
    let pages = Arc::new(Mutex::new(VecDeque::from([
        messages[..10].to_vec(),
        messages[10..11].to_vec(),
        messages[11..].to_vec(),
    ])));
    let remaining = pages.clone();
    let router = Router::new()
        .route("/v1/directory", post(|| async { Json(listing) }))
        .route(
            "/v1/inbox",
            post(move || {
                let page = pages.lock().unwrap().pop_front().unwrap_or_default();
                async move { Json(json!({"messages":page})) }
            }),
        )
        .route("/v1/inbox_ack", post(|| async { Json(json!({})) }));
    let server = tokio::spawn(async move { axum::serve(api, router).await });
    let mailbox = Mailbox::new(service)?;
    chat.room.lock().unwrap().cloud.mailbox = Some(mailbox.clone());
    chat.contacts("refresh", json!({})).await?;
    assert!(!chat.view().to_string().contains(&channel));
    let listener = tokio::spawn(chat.clone().network());
    chat.panel_poll();
    let mut stream = connect_mock(&signals).await?;
    stream.write_all(event(0).as_bytes()).await?;
    until(|| chat.room.lock().unwrap().cloud.streaming).await?;
    assert_eq!(remaining.lock().unwrap().len(), 3);
    stream.write_all(event(1).as_bytes()).await?;
    until(|| chat.view()["conversations"][0]["unread"] == 11).await?;
    assert_eq!(remaining.lock().unwrap().len(), 1);
    drop(stream);
    let mut reopened = connect_mock(&signals).await?;
    reopened.write_all(event(1).as_bytes()).await?;
    until(|| chat.view()["conversations"][0]["unread"] == 12).await?;
    let _ = chat.checked::<()>(&mailbox, Err(NotEnrolled.into()));
    until(|| !chat.room.lock().unwrap().cloud.streaming).await?;
    assert_eq!(
        timeout(Duration::from_secs(1), reopened.read_u8())
            .await?
            .unwrap_err()
            .kind(),
        std::io::ErrorKind::UnexpectedEof
    );
    assert!(chat.view()["conversations"].as_array().unwrap().is_empty());
    listener.abort();
    server.abort();
    fs::remove_dir_all(&chat.dir)?;
    Ok(())
}
