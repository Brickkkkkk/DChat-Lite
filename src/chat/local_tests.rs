//! Two isolated profiles, loopback-only iroh, and no mailbox or discovery service.
use super::*;
use iroh::EndpointAddr;

struct Profile(PathBuf);

impl Drop for Profile {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn client() -> (Profile, Shared, String) {
    let chat = tests::fresh();
    let id = code(&chat.secret.public());
    (Profile(chat.dir.clone()), chat, id)
}

fn restart(chat: Shared) -> Result<Shared> {
    let dir = chat.dir.clone();
    drop(chat);
    Chat::open(dir)
}

#[test]
fn default_service_prefers_valid_local_config_and_rejects_unsafe_origins() -> Result<()> {
    use crate::mailbox::default_service;
    let (profile, _, _) = client();
    let path = profile.0.join("default-service.txt");
    let bundled = "https://bundled-123.run.app";
    let local = "https://local-123.asia-northeast1.run.app";
    assert_eq!(default_service(&profile.0, None), "");
    assert_eq!(default_service(&profile.0, Some(bundled)), bundled);
    fs::write(&path, format!("{local}\r\n"))?;
    assert_eq!(default_service(&profile.0, Some(bundled)), local);
    for bad in [
        "https://local.run.app.evil.test",
        "https://local.run.app/?token=1",
        "http://127.0.0.1:4444",
        "https://name@local.run.app",
        "https://first.run.app\nhttps://second.run.app",
    ] {
        fs::write(&path, bad)?;
        assert_eq!(default_service(&profile.0, Some(bad)), "");
        assert_eq!(default_service(&profile.0, Some(bundled)), bundled);
    }
    Ok(())
}

#[test]
fn default_service_suggests_login_without_enrolling_or_overriding_a_mailbox() -> Result<()> {
    let (profile, chat, _) = client();
    let path = profile.0.join("mailbox");
    let default = "https://default-123.run.app";
    let existing = "https://existing-123.run.app";
    fs::write(
        profile.0.join("default-service.txt"),
        format!("{default}\n"),
    )?;
    let chat = restart(chat)?;
    let view = chat.view();
    assert_eq!(view["directory"]["defaultService"], default);
    assert!(view["cloud"]["url"].is_null());
    assert!(!path.exists());
    fs::write(&path, existing)?;
    let view = restart(chat)?.view();
    assert_eq!(view["directory"]["defaultService"], "");
    assert_eq!(view["cloud"]["url"], existing);
    assert_eq!(fs::read_to_string(path)?, existing);
    Ok(())
}

async fn link(a: &Chat, b: &Chat) -> Result<(Endpoint, Endpoint, Connection, Connection)> {
    let left = tests::bind(a).await;
    let right = tests::bind(b).await;
    let dest = EndpointAddr::new(right.id()).with_ip_addr(right.bound_sockets()[0]);
    let (ab, ba) = tokio::join!(left.connect(dest, ALPN), async {
        right.accept().await.unwrap().await
    });
    Ok((left, right, ab?, ba?))
}

async fn reconnect(a: &Chat, b: &Chat) -> Result<()> {
    let (left, right, ab, ba) = link(a, b).await?;
    let stop = ab.clone();
    let (first, second, _) = tokio::join!(a.session(ab), b.session(ba), async {
        // No send, refresh or browser poll should be required on reconnect.
        while a.view()["pendingCount"] != 0 || b.view()["pendingCount"] != 0 {
            sleep(Duration::from_millis(10)).await;
        }
        stop.close(0u32.into(), b"done");
    });
    left.close().await;
    right.close().await;
    first?;
    second?;
    Ok(())
}

fn incoming(chat: &Chat) -> Vec<Value> {
    chat.view()["messages"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|m| m["mine"] == false)
        .map(|m| json!([m["id"], m["text"]]))
        .collect()
}

// The public directory layer authorizes the selected peer. Simulate its
// successful selection here without launching any cloud client.
fn select(chat: &Chat, friend: Option<PublicKey>) -> Result<()> {
    // Stable per fixture across simulated restarts.
    let id = friend.map(|pk| {
        uuid::Builder::from_random_bytes(pk.as_bytes()[..16].try_into().unwrap()).into_uuid()
    });
    select_relationship(chat, friend.zip(id))
}

fn select_relationship(chat: &Chat, relationship: Option<(PublicKey, Uuid)>) -> Result<()> {
    let mut r = chat.room.lock().unwrap();
    let friend = relationship.map(|(pk, id)| {
        r.directory.set_queue_contact(&pk, id);
        pk
    });
    let next = friend.or(r.base);
    chat.switch_locked(&mut r, next)?;
    r.directory.active = friend;
    Ok(())
}

#[tokio::test]
async fn switching_preserves_legacy_outbox_and_isolates_receipts_and_pending_texts() -> Result<()> {
    let (_dir, a, _) = client();
    let base = SecretKey::generate().public();
    let friend = SecretKey::generate().public();
    let receipt = Uuid::new_v4().to_string();
    let receive = |a: &Chat, text: &str| {
        a.receive(
            &mut a.room.lock().unwrap(),
            receipt.clone(),
            text.into(),
            now(),
        )
    };
    a.pair(&code(&base))?;
    a.send(&code(&base), "for base".into()).await?;
    receive(&a, "from base")?;
    let old = a.view();
    let file = a.dir.join("outbox");
    let bytes = fs::read(&file)?;

    select(&a, Some(friend))?;
    assert_eq!(a.view()["messages"], json!([]));
    assert!(a.send(&code(&base), "stale".into()).await.is_err());
    assert!(a.clear_for(Some(&code(&base))).is_err());
    receive(&a, "same ID, different peer")?;
    let secret = "friend-only text";
    a.send(&code(&friend), secret.into()).await?;
    let other = a.view();
    assert_eq!(other["messages"].as_array().unwrap().len(), 2);
    let dir = a.queue_dir(&a.room.lock().unwrap(), friend)?;
    let stored = fs::read(dir.join("outbox"))?;
    assert!(!stored.windows(secret.len()).any(|v| v == secret.as_bytes()));
    assert!(storage::load(&dir, &a.secret, &base).is_err());
    assert_eq!(fs::read(&file)?, bytes);
    assert_eq!(fs::read_to_string(a.dir.join("peer"))?, code(&base));

    select(&a, None)?;
    receive(&a, "retry base")?;
    assert_eq!(a.view()["messages"], old["messages"]);
    select(&a, Some(friend))?;
    receive(&a, "retry friend")?;
    assert_eq!(a.view()["messages"], other["messages"]);
    let a = restart(a)?;
    assert_eq!(a.view()["peer"], code(&base));
    assert_eq!(a.view()["messages"], json!([old["messages"][0]]));
    select(&a, Some(friend))?;
    receive(&a, "post-restart retry")?;
    assert_eq!(a.view()["messages"], json!([other["messages"][1]]));
    a.clear_for(Some(&code(&friend)))?;
    assert_eq!(fs::read(file)?, bytes);
    Ok(())
}

#[tokio::test]
async fn restarting_never_reuses_a_removed_friendships_queue_or_receipts() -> Result<()> {
    let (_dir, a, _) = client();
    let friend = SecretKey::generate().public();
    let old = Uuid::new_v4();
    let new = Uuid::new_v4();
    let receipt = Uuid::new_v4().to_string();
    select_relationship(&a, Some((friend, old)))?;
    a.send(&code(&friend), "old pending message".into()).await?;
    a.receive(
        &mut a.room.lock().unwrap(),
        receipt.clone(),
        "old reply".into(),
        now(),
    )?;
    let previous = a.queue_dir(&a.room.lock().unwrap(), friend)?;
    let a = restart(a)?;
    assert!(a
        .switch_locked(&mut a.room.lock().unwrap(), Some(friend))
        .is_err());
    select_relationship(&a, Some((friend, old)))?;
    assert_eq!(a.view()["pendingCount"], 1);
    assert_eq!(a.view()["messages"][0]["text"], "old pending message");

    // Removal and re-approval happened entirely while the app was closed.
    let a = restart(a)?;
    select_relationship(&a, Some((friend, new)))?;
    assert_ne!(a.queue_dir(&a.room.lock().unwrap(), friend)?, previous);
    assert_eq!(a.view()["pendingCount"], 0);
    assert_eq!(a.view()["messages"], json!([]));
    a.receive(
        &mut a.room.lock().unwrap(),
        receipt,
        "new reply".into(),
        now(),
    )?;
    assert_eq!(a.view()["messages"][0]["text"], "new reply");
    a.before_leave(&mut a.room.lock().unwrap())?;
    assert!(a.view()["peer"].is_null());
    assert!(!previous.exists());
    Ok(())
}

#[tokio::test]
async fn logout_before_sync_cleans_only_owned_cloud_queues_and_keeps_manual_pair() -> Result<()> {
    let (_dir, a, _) = client();
    let base = SecretKey::generate().public();
    a.pair(&code(&base))?;
    a.send(&code(&base), "manual queue".into()).await?;
    let manual = fs::read(a.dir.join("outbox"))?;
    let friend = SecretKey::generate().public();
    select(&a, Some(friend))?;
    let first = a.queue_dir(&a.room.lock().unwrap(), friend)?;
    a.send(&code(&friend), "private".into()).await?;
    fs::write(first.join("outbox.tmp"), "interrupted")?;
    fs::write(first.join("keep"), "unrelated")?;
    let other = SecretKey::generate().public();
    select(&a, Some(other))?;
    let second = a.queue_dir(&a.room.lock().unwrap(), other)?;
    a.send(&code(&other), "second".into()).await?;
    let unknown = a
        .dir
        .join(format!("room-{}-{}", "a".repeat(32), "b".repeat(32)));
    fs::create_dir(&unknown)?;
    fs::write(unknown.join("outbox"), "unrelated")?;
    #[cfg(unix)]
    {
        let pk = SecretKey::generate().public();
        select(&a, Some(pk))?;
        let link = a.queue_dir(&a.room.lock().unwrap(), pk)?;
        std::os::unix::fs::symlink(&a.dir, &link)?;
        assert!(a.queue_dir(&a.room.lock().unwrap(), pk).is_err());
    }
    let a = restart(a)?;
    assert_eq!(a.view()["directory"]["synced"], false);
    a.before_leave(&mut a.room.lock().unwrap())?;
    assert!(!first.join("outbox").exists());
    assert!(!first.join("outbox.tmp").exists());
    assert_eq!(fs::read_to_string(first.join("keep"))?, "unrelated");
    assert!(!second.exists());
    assert_eq!(fs::read_to_string(unknown.join("outbox"))?, "unrelated");
    assert_eq!(fs::read(a.dir.join("outbox"))?, manual);
    assert_eq!(a.view()["peer"], code(&base));
    assert_eq!(a.view()["messages"][0]["text"], "manual queue");
    Ok(())
}

#[tokio::test]
async fn switching_during_a_p2p_delivery_closes_the_old_session_and_retries_only_that_peer(
) -> Result<()> {
    timeout(Duration::from_secs(20), async {
        let (_ad, a, aid) = client();
        let (_bd, b, bid) = client();
        let (_cd, c, cid) = client();
        a.pair(&bid)?;
        b.pair(&aid)?;
        c.pair(&aid)?;
        a.send(&bid, "for B".into()).await?;
        let (left, right, ab, ba) = link(&a, &b).await?;
        let (sender, _) = tokio::join!(a.session(ab), async {
            let (_tx, mut rx) = ba.accept_bi().await.unwrap();
            let msg: Wire = serde_json::from_slice(&rx.read_to_end(16384).await.unwrap()).unwrap();
            assert_eq!(msg.text, "for B");
            select(&a, Some(c.secret.public())).unwrap();
            assert_eq!(a.view()["online"], false);
            assert_eq!(a.view()["pendingCount"], 0);
            ba.closed().await;
        });
        sender?;
        left.close().await;
        right.close().await;
        a.send(&cid, "for C".into()).await?;
        reconnect(&a, &c).await?;
        assert_eq!(incoming(&c).len(), 1);
        assert_eq!(incoming(&c)[0][1], "for C");
        select(&a, None)?;
        assert_eq!(a.view()["messages"][0]["status"], "pending");
        reconnect(&a, &b).await?;
        assert_eq!(incoming(&b).len(), 1);
        assert_eq!(incoming(&b)[0][1], "for B");
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn removing_selected_and_parked_peers_does_not_revive_any_old_text() -> Result<()> {
    let (_dir, a, _) = client();
    let b = SecretKey::generate().public();
    let c = SecretKey::generate().public();
    a.pair(&code(&b))?;
    a.send(&code(&b), "B".into()).await?;
    select(&a, Some(b))?;
    assert!(a.unpair(&code(&b)).is_err());
    select(&a, Some(c))?;
    a.send(&code(&c), "C".into()).await?;
    let state = a.view();
    a.forget_locked(&mut a.room.lock().unwrap(), b)?;
    assert_eq!(a.view()["messages"], state["messages"]);
    assert!(!a.dir.join("peer").exists());
    assert!(!a.dir.join("outbox").exists());
    a.forget_locked(&mut a.room.lock().unwrap(), c)?;
    select(&a, None)?;
    assert!(a.view()["peer"].is_null());
    assert_eq!(a.view()["messages"], json!([]));
    a.pair(&code(&c))?;
    assert_eq!(a.view()["messages"], json!([]));
    select(&a, Some(b))?;
    assert_eq!(a.view()["messages"], json!([]));
    Ok(())
}

#[test]
fn late_cloud_result_is_scoped_to_its_original_conversation() -> Result<()> {
    let (_dir, a, _) = client();
    let b = SecretKey::generate().public();
    let c = SecretKey::generate().public();
    let msg = Message {
        id: Uuid::new_v4().to_string(),
        mine: true,
        sender: None,
        text: "message".into(),
        at: now(),
        status: "sending",
    };
    select(&a, Some(b))?;
    a.room.lock().unwrap().push(msg.clone());
    select(&a, Some(c))?;
    a.room.lock().unwrap().push(msg.clone());
    a.room.lock().unwrap().finish_send(b, &msg.id, "queued");
    assert_eq!(a.view()["messages"][0]["status"], "sending");
    select(&a, Some(b))?;
    assert_eq!(a.view()["messages"][0]["status"], "queued");
    Ok(())
}

#[tokio::test]
async fn both_outboxes_resume_in_order_and_skip_cancelled_messages() -> Result<()> {
    timeout(Duration::from_secs(20), async {
        let (_ad, a, aid) = client();
        let (_bd, b, bid) = client();
        a.pair(&bid)?;
        b.pair(&aid)?;
        for text in ["first", "cancel me", "再见 👋"] {
            a.send(&bid, text.into()).await?;
        }
        b.send(&aid, "reply".into()).await?;
        let queued = a.view();
        assert!(queued["cloud"]["url"].is_null());
        assert_eq!(queued["pendingCount"], 3);
        let messages = queued["messages"].as_array().unwrap();
        assert!(messages.iter().all(|m| m["status"] == "pending"));
        let cancel_id = messages[1]["id"].as_str().unwrap();
        assert!(a.cancel(&aid, cancel_id).is_err());
        a.cancel(&bid, cancel_id)?;
        let a = restart(a)?;
        let b = restart(b)?;
        assert_eq!(a.view()["pendingCount"], 2);
        assert_eq!(b.view()["pendingCount"], 1);
        let reply = b.view()["messages"][0]["id"].clone();
        reconnect(&a, &b).await?;
        assert_eq!(incoming(&a), vec![json!([reply, "reply"])]);
        assert_eq!(
            incoming(&b),
            vec![
                json!([messages[0]["id"], "first"]),
                json!([messages[2]["id"], "再见 👋"]),
            ]
        );
        for chat in [a, b] {
            let state = chat.view();
            assert_eq!(state["messages"].as_array().unwrap().len(), 3);
            assert!(state["messages"]
                .as_array()
                .unwrap()
                .iter()
                .all(|m| m["status"] == "delivered"));
            let after = restart(chat)?.view();
            assert_eq!(after["pendingCount"], 0);
            assert_eq!(after["messages"], json!([]));
        }
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn disconnected_before_receipt_retries_the_same_id_after_restart() -> Result<()> {
    timeout(Duration::from_secs(20), async {
        let (_ad, a, aid) = client();
        let (_bd, b, bid) = client();
        a.pair(&bid)?;
        b.pair(&aid)?;
        a.send(&bid, "retry me".into()).await?;
        let id = a.view()["messages"][0]["id"].clone();
        let (left, right, ab, ba) = link(&a, &b).await?;
        let (sender, _) = tokio::join!(a.session(ab), async {
            let (_reply, mut rx) = ba.accept_bi().await.unwrap();
            let wire: Wire = serde_json::from_slice(&rx.read_to_end(16384).await.unwrap()).unwrap();
            assert_eq!(id, wire.id);
            ba.close(0u32.into(), b"no receipt");
        });
        sender?;
        left.close().await;
        right.close().await;
        let a = restart(a)?;
        assert_eq!(a.view()["pendingCount"], 1);
        assert_eq!(a.view()["messages"][0]["status"], "pending");
        reconnect(&a, &b).await?;
        assert_eq!(incoming(&b), vec![json!([id, "retry me"])]);
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn receiver_remembers_a_receipt_across_restart_without_storing_history() -> Result<()> {
    timeout(Duration::from_secs(20), async {
        let (_ad, a, aid) = client();
        let (_bd, b, bid) = client();
        a.pair(&bid)?;
        b.pair(&aid)?;
        a.send(&bid, "only once".into()).await?;
        let id = a.view()["messages"][0]["id"].as_str().unwrap().to_owned();
        // Send the queued wire directly so the receiver commits it but the
        // sender never records the receipt. A retry must still receive an ACK.
        let wire = Wire {
            id,
            text: "only once".into(),
        };
        let (left, right, ab, ba) = link(&a, &b).await?;
        let (receiver, _) = tokio::join!(b.session(ba), async {
            send_wire(&ab, &wire).await.unwrap();
            ab.close(0u32.into(), b"forget receipt");
        });
        receiver?;
        left.close().await;
        right.close().await;
        assert_eq!(incoming(&b), vec![json!([wire.id, wire.text])]);
        b.send(&aid, "also clear this pending message".into())
            .await?;
        b.clear_for(Some(&aid))?;
        let b = restart(b)?;
        assert_eq!(b.view()["pendingCount"], 0);
        assert!(incoming(&b).is_empty());
        reconnect(&a, &b).await?;
        assert!(incoming(&b).is_empty());
        assert_eq!(a.view()["messages"][0]["status"], "delivered");
        b.unpair(&aid)?;
        assert!(!b.dir.join("outbox").exists());
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn clearing_and_changing_contact_discard_pending_messages() -> Result<()> {
    let (_ad, a, _) = client();
    let old = code(&SecretKey::generate().public());
    let new = code(&SecretKey::generate().public());
    a.pair(&old)?;
    a.send(&old, "clear".into()).await?;
    a.clear()?;
    let a = restart(a)?;
    assert_eq!(a.view()["pendingCount"], 0);
    a.send(&old, "private".into()).await?;
    a.unpair(&old)?;
    a.pair(&new)?;
    let a = restart(a)?;
    assert!(a.send(&old, "stale tab".into()).await.is_err());
    assert_eq!(a.view()["pendingCount"], 0);
    assert_eq!(a.view()["messages"], json!([]));
    a.unpair(&new)?;
    a.pair(&old)?;
    assert_eq!(restart(a)?.view()["pendingCount"], 0);
    Ok(())
}

#[tokio::test]
async fn full_outbox_rejects_new_text_without_evicting_existing_messages() -> Result<()> {
    let (_dir, a, _) = client();
    let peer = code(&SecretKey::generate().public());
    a.pair(&peer)?;
    for n in 0..100 {
        a.send(&peer, n.to_string()).await?;
    }
    let before = a.view();
    assert_eq!(before["pendingCount"], 100);
    assert_eq!(before["messages"][0]["text"], "0");
    assert_eq!(before["messages"][99]["text"], "99");
    assert!(a.send(&peer, "overflow".into()).await.is_err());
    assert_eq!(restart(a)?.view()["messages"], before["messages"]);
    Ok(())
}

#[tokio::test]
async fn unreadable_queue_is_preserved_until_explicit_clear() -> Result<()> {
    let (_dir, a, _) = client();
    let peer = code(&SecretKey::generate().public());
    a.pair(&peer)?;
    a.send(&peer, "original".into()).await?;
    let file = a.dir.join("outbox");
    let mut damaged = fs::read(&file)?;
    *damaged.last_mut().unwrap() ^= 1;
    fs::write(&file, &damaged)?;
    let a = restart(a)?;
    assert!(a.view()["queueError"].is_string());
    assert!(a.send(&peer, "overwrite".into()).await.is_err());
    assert_eq!(fs::read(&file)?, damaged);
    a.clear_for(Some(&peer))?;
    assert!(!file.exists());
    assert!(a.view()["queueError"].is_null());
    a.send(&peer, "recovered".into()).await?;
    let after = restart(a)?.view();
    assert_eq!(after["pendingCount"], 1);
    assert_eq!(after["messages"][0]["text"], "recovered");
    Ok(())
}

#[tokio::test]
async fn stale_clear_cannot_delete_another_contacts_queue() -> Result<()> {
    let (_dir, a, _) = client();
    let old = code(&SecretKey::generate().public());
    let new = code(&SecretKey::generate().public());
    a.pair(&old)?;
    a.unpair(&old)?;
    a.pair(&new)?;
    a.send(&new, "for new contact".into()).await?;
    let before = a.view();
    assert!(a.clear_for(Some(&old)).is_err());
    assert!(a.clear_for(None).is_err());
    assert_eq!(a.view()["messages"], before["messages"]);
    let after = restart(a)?.view();
    assert_eq!(after["peer"], new);
    assert_eq!(after["pendingCount"], 1);
    assert_eq!(after["messages"], before["messages"]);
    Ok(())
}

#[tokio::test]
async fn failed_commit_preserves_queue_and_next_update_recovers() -> Result<()> {
    let (_dir, a, _) = client();
    let peer = code(&SecretKey::generate().public());
    a.pair(&peer)?;
    a.send(&peer, "first".into()).await?;
    let before = a.view();
    let file = a.dir.join("outbox");
    let committed = fs::read(&file)?;
    let blocker = a.dir.join("outbox.tmp");
    fs::create_dir(&blocker)?;
    assert!(a.send(&peer, "not committed".into()).await.is_err());
    assert!(a.view()["queueError"].is_string());
    assert_eq!(a.view()["messages"], before["messages"]);
    assert_eq!(fs::read(file)?, committed);
    fs::remove_dir(blocker)?;
    a.send(&peer, "second".into()).await?;
    assert!(a.view()["queueError"].is_null());
    let after = restart(a)?.view();
    assert_eq!(after["pendingCount"], 2);
    assert_eq!(after["messages"][0], before["messages"][0]);
    assert_eq!(after["messages"][1]["text"], "second");
    Ok(())
}

#[tokio::test]
async fn clearing_during_delivery_aborts_the_session_and_prevents_retry() -> Result<()> {
    timeout(Duration::from_secs(20), async {
        let (_ad, a, aid) = client();
        let (_bd, b, bid) = client();
        a.pair(&bid)?;
        b.pair(&aid)?;
        a.send(&bid, "in flight".into()).await?;
        a.send(&bid, "still waiting".into()).await?;
        let before = a.view();
        let (left, right, ab, ba) = link(&a, &b).await?;
        let (sender, _) = tokio::join!(a.session(ab), async {
            let (_reply, mut rx) = ba.accept_bi().await.unwrap();
            let wire: Wire = serde_json::from_slice(&rx.read_to_end(16384).await.unwrap()).unwrap();
            assert_eq!(before["messages"][0]["id"], wire.id);
            assert!(a.cancel(&bid, &wire.id).is_err());
            assert_eq!(a.view()["pendingCount"], 2);
            a.clear_for(Some(&bid)).unwrap();
            assert_eq!(a.view()["online"], false);
        });
        sender?;
        left.close().await;
        right.close().await;
        let after = restart(a)?.view();
        assert_eq!(after["pendingCount"], 0);
        assert_eq!(after["messages"], json!([]));
        Ok::<_, anyhow::Error>(())
    })
    .await?
}

#[tokio::test]
async fn panel_lease_suspends_and_resumes_without_using_discovery() -> Result<()> {
    // Use an unpaired room so the supervisor can never open a public endpoint.
    // Inject an existing loopback connection to observe its shutdown.
    let (_ad, a, _) = client();
    let (_bd, b, _) = client();
    let worker = tokio::spawn(a.clone().network());
    for _ in 0..2 {
        let (left, right, ab, ba) = link(&a, &b).await?;
        a.room.lock().unwrap().connection = Some(ab);
        a.panel_until
            .send_replace(tokio::time::Instant::now() + Duration::from_millis(400));
        timeout(Duration::from_secs(5), ba.closed()).await?;
        assert!(a.room.lock().unwrap().connection.is_none());
        left.close().await;
        right.close().await;
    }
    worker.abort();
    Ok(())
}
