//! A per-device Firebase event is only a hint. The signed inbox remains
//! authoritative. Keep the private read URL out of UI state and error strings.
use super::*;
use reqwest::{header, redirect, Client, Url};
use std::time::Instant;

fn hex_value(value: &str, size: usize) -> bool {
    value.len() == size
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || matches!(b, b'a'..=b'f'))
}

fn firebase_host(host: &str) -> bool {
    let labels = host.split('.').count();
    if !((labels == 3 && host.ends_with(".firebaseio.com"))
        || (labels == 4 && host.ends_with(".firebasedatabase.app")))
    {
        return false;
    }
    let prefix = host
        .strip_suffix(".firebaseio.com")
        .or_else(|| host.strip_suffix(".firebasedatabase.app"));
    prefix.is_some_and(|part| {
        part.split('.').all(|label| {
            (1..=63).contains(&label.len())
                && !label.starts_with('-')
                && !label.ends_with('-')
                && label
                    .bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        })
    })
}

pub(super) fn valid_endpoint(endpoint: &str) -> bool {
    if endpoint.len() > 300 {
        return false;
    }
    let Some((origin, path)) = endpoint.split_once("/signals/") else {
        return false;
    };
    if !path.strip_suffix(".json").is_some_and(|s| hex_value(s, 64)) {
        return false;
    }
    #[cfg(test)]
    if let Some(port) = origin.strip_prefix("http://127.0.0.1:") {
        return port.parse::<u16>().is_ok_and(|n| n > 0);
    }
    origin.strip_prefix("https://").is_some_and(firebase_host)
}

// Firebase may send a 307 to a shard. Keep the exact capability path and
// only allow HTTPS on a Firebase database hostname, with no credentials.
fn shard(original: &Url, target: &Url) -> bool {
    let Some((db, region)) = original.host_str().and_then(|s| s.split_once('.')) else {
        return false;
    };
    let Some((_, dest)) = target.host_str().and_then(|s| s.split_once('.')) else {
        return false;
    };
    region == dest
        && target
            .query()
            .is_none_or(|q| q.strip_prefix("ns=") == Some(db))
        && target.scheme() == "https"
        && target.port().is_none()
        && target.username().is_empty()
        && target.password().is_none()
        && target.fragment().is_none()
        && target.host_str().is_some_and(firebase_host)
        && target.path() == original.path()
}

async fn connect(client: &Client, endpoint: &str) -> Result<reqwest::Response> {
    let original = Url::parse(endpoint)?;
    let mut target = original.clone();
    for _ in 0..4 {
        let response = client
            .get(target.clone())
            .header(header::ACCEPT, "text/event-stream")
            .send()
            .await
            .map_err(reqwest::Error::without_url)?;
        if response.status() == 307 {
            let location = response
                .headers()
                .get(header::LOCATION)
                .context("redirect")?
                .to_str()?;
            target = target.join(location)?;
            ensure!(shard(&original, &target), "redirect");
            continue;
        }
        ensure!(
            response.status() == 200
                && response
                    .headers()
                    .get(header::CONTENT_TYPE)
                    .and_then(|v| v.to_str().ok())
                    .is_some_and(|v| v.split(';').next() == Some("text/event-stream")),
            "stream"
        );
        return Ok(response);
    }
    anyhow::bail!("redirect limit")
}

#[derive(Default)]
struct Events {
    frame: Vec<u8>,
    last: Option<Value>,
}

impl Events {
    // Handle arbitrary chunk and CRLF boundaries. Only accept changes to
    // this exact scalar. A keep-alive must never trigger a mailbox read.
    fn byte(&mut self, byte: u8) -> Result<bool> {
        if byte == b'\r' {
            return Ok(false);
        }
        ensure!(self.frame.len() < 2048, "frame too large");
        self.frame.push(byte);
        if !self.frame.ends_with(b"\n\n") {
            return Ok(false);
        }
        let mut event = "";
        let mut data = "";
        for line in std::str::from_utf8(&self.frame)?.lines() {
            if let Some(name) = line.strip_prefix("event:") {
                event = name.trim();
            }
            if let Some(value) = line.strip_prefix("data:") {
                data = value.trim();
            }
        }
        let changed = match event {
            "put" | "patch" => {
                let value: Value = serde_json::from_str(data)?;
                let marker = value.get("data").context("missing marker")?;
                ensure!(
                    value["path"] == "/"
                        && (marker.is_null() || marker.as_str().is_some_and(|s| hex_value(s, 32))),
                    "invalid marker"
                );
                let changed = self.last.as_ref() != Some(marker);
                self.last = Some(marker.clone());
                changed
            }
            "" | "keep-alive" => false,
            _ => anyhow::bail!("stream interrupted"),
        };
        self.frame.clear();
        Ok(changed)
    }
}

struct Streaming<'a>(&'a Chat);
impl Drop for Streaming<'_> {
    fn drop(&mut self) {
        self.0.room.lock().unwrap().cloud.streaming = false;
    }
}

impl Chat {
    async fn read_stream(&self, client: &Client, endpoint: &str, reconnect: bool) -> Result<()> {
        let mut response = timeout(Duration::from_secs(12), connect(client, endpoint)).await??;
        let mut parser = Events::default();
        let _guard = Streaming(self);
        let mut ready = false;
        while let Some(chunk) = timeout(Duration::from_secs(65), response.chunk())
            .await?
            .map_err(reqwest::Error::without_url)?
        {
            for byte in chunk {
                if parser.byte(byte)? {
                    let nonempty = parser
                        .last
                        .as_ref()
                        .and_then(Value::as_str)
                        .is_some_and(|value| value != "00000000000000000000000000000000");
                    let wake = ready || reconnect || nonempty;
                    if !ready {
                        self.room.lock().unwrap().cloud.streaming = true;
                        ready = true;
                    }
                    if wake {
                        self.inbox_ready.notify_one();
                    }
                }
            }
        }
        Ok(())
    }

    async fn subscribe(&self, endpoint: &str) {
        let Ok(client) = Client::builder()
            .https_only(!cfg!(test))
            .redirect(redirect::Policy::none())
            .build()
        else {
            return;
        };
        let mut reconnect = false;
        let mut backoff = 2;
        loop {
            let at = Instant::now();
            let _ = self.read_stream(&client, endpoint, reconnect).await;
            reconnect = true;
            if at.elapsed() >= Duration::from_secs(60) {
                backoff = 2;
            }
            let jitter = rand::random::<u64>() % 1000;
            sleep(Duration::from_millis(backoff * 1000 + jitter)).await;
            backoff = (2 * backoff).min(60);
        }
    }

    pub(super) async fn signals(&self) {
        let mut changes = self.room.lock().unwrap().revision.subscribe();
        loop {
            changes.borrow_and_update();
            let endpoint = self
                .room
                .lock()
                .unwrap()
                .directory
                .subscription()
                .map(|(url, _)| url.to_owned());
            let Some(endpoint) = endpoint else {
                if changes.changed().await.is_err() {
                    return;
                }
                continue;
            };
            let stream = self.subscribe(&endpoint);
            tokio::pin!(stream);
            loop {
                // A directory refresh can extend a lease without requiring
                // another TCP handshake. Removal or rotation cancels promptly.
                changes.borrow_and_update();
                let expiry = self
                    .room
                    .lock()
                    .unwrap()
                    .directory
                    .subscription()
                    .filter(|(url, _)| *url == endpoint)
                    .map(|(_, end)| end);
                let Some(expiry) = expiry else { break };
                tokio::select! {
                    _ = changes.changed() => (),
                    _ = tokio::time::sleep_until(expiry.into()) => (),
                    _ = &mut stream => {
                        sleep(Duration::from_secs(60)).await;
                        break;
                    }
                }
            }
        }
    }

    // Coalesce a burst into at most one pending follow-up. A notification
    // arriving *during* a fetch must still cause another pass after its ACK.
    pub(super) async fn pull_when_notified(self: &Shared) {
        loop {
            self.inbox_ready.notified().await;
            let mut changes = self.room.lock().unwrap().revision.subscribe();
            loop {
                changes.borrow_and_update();
                let busy = {
                    let room = self.room.lock().unwrap();
                    if !room.directory.global_inbox() {
                        break;
                    }
                    room.cloud.busy || room.directory.syncing()
                };
                if busy {
                    if changes.changed().await.is_err() {
                        return;
                    }
                    continue;
                }
                // Dropping the listener must not strand cloud.busy or
                // cancel a partially committed receipt transaction.
                let chat = self.clone();
                let _ = tokio::spawn(async move { chat.poll_hint().await }).await;
                sleep(Duration::from_millis(1250)).await;
                break;
            }
        }
    }
}

#[cfg(test)]
mod tests;
