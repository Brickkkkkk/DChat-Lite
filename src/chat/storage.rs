//! The room lock serializes access. Only pending texts and recent receipt IDs
//! survive a restart. A committed file belongs to one identity and one peer.
use super::*;
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    XChaCha20Poly1305, XNonce,
};
use rand::{rngs::OsRng, RngCore};
use std::{
    collections::HashSet,
    io::{ErrorKind, Read},
};

const FILE: &str = "outbox";
const TEMP: &str = "outbox.tmp";
const VERSION: u8 = 1;
const NONCE_LEN: usize = 24;
// Covers 100 texts of 2000 characters even with six-byte JSON escapes.
const MAX_BYTES: usize = 2 * 1024 * 1024;

fn cipher(secret: &SecretKey) -> XChaCha20Poly1305 {
    let key = blake3::derive_key("dchat-lite/local-outbox/v1", &secret.to_bytes());
    XChaCha20Poly1305::new(&key.into())
}

fn validate(state: &Snapshot) -> Result<()> {
    ensure!(
        state.pending.len() <= CAP && state.received.len() <= 1024,
        "本机待发队列超过上限"
    );
    let mut ids = HashSet::new();
    for item in &state.pending {
        let id = Uuid::try_parse(&item.id).context("待发编号无效")?;
        ensure!(
            valid(&item.text) && ids.insert(id),
            "待发消息无效或编号重复"
        );
    }
    ids.clear();
    for item in &state.received {
        let id = Uuid::try_parse(item).context("收信编号无效")?;
        ensure!(ids.insert(id), "收信编号重复");
    }
    Ok(())
}

fn unlink(path: &Path) -> Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() == ErrorKind::NotFound => Ok(()),
        result => result.context("无法清理本机待发队列"),
    }
}

// Some filesystems don't support directory sync. After rename/unlink, the
// change is already visible and returning an error would desync the UI.
fn sync_dir(_dir: &Path) {
    #[cfg(unix)]
    let _ = fs::File::open(_dir).and_then(|f| f.sync_all());
}

pub(super) fn remove(dir: &Path) -> Result<()> {
    unlink(&dir.join(TEMP))?;
    unlink(&dir.join(FILE))?;
    sync_dir(dir);
    Ok(())
}

pub(super) fn load(dir: &Path, secret: &SecretKey, peer: &PublicKey) -> Result<Snapshot> {
    let Some(plain) = read_sealed(dir, secret, peer.as_bytes())? else {
        return Ok(Snapshot::default());
    };
    let state: Snapshot = serde_json::from_slice(&plain).context("本机待发队列内容无效")?;
    validate(&state)?;
    Ok(state)
}

pub(super) fn read_sealed(dir: &Path, secret: &SecretKey, aad: &[u8]) -> Result<Option<Vec<u8>>> {
    // A crash before rename may leave a partial or uncommitted snapshot.
    unlink(&dir.join(TEMP))?;
    let file = match fs::File::open(dir.join(FILE)) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        other => other.context("无法打开本机待发队列")?,
    };
    let mut raw = Vec::new();
    file.take((MAX_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .context("无法读取本机待发队列")?;
    ensure!(
        (1 + NONCE_LEN + 16..=MAX_BYTES).contains(&raw.len()) && raw[0] == VERSION,
        "本机待发队列格式无效"
    );
    let (nonce, encrypted) = raw[1..].split_at(NONCE_LEN);
    let plain = cipher(secret)
        .decrypt(
            XNonce::from_slice(nonce),
            Payload {
                msg: encrypted,
                aad,
            },
        )
        .map_err(|_| anyhow::anyhow!("本机待发队列损坏或配对不符"))?;
    Ok(Some(plain))
}

pub(super) fn save(
    dir: &Path,
    secret: &SecretKey,
    peer: &PublicKey,
    state: &Snapshot,
) -> Result<()> {
    if state.pending.is_empty() && state.received.is_empty() {
        return remove(dir);
    }
    validate(state)?;
    let plain = serde_json::to_vec(state)?;
    write_sealed(dir, secret, peer.as_bytes(), &plain)
}

pub(super) fn write_sealed(dir: &Path, secret: &SecretKey, aad: &[u8], plain: &[u8]) -> Result<()> {
    let mut nonce = [0u8; NONCE_LEN];
    OsRng
        .try_fill_bytes(&mut nonce)
        .context("无法生成本地加密随机数")?;
    let encrypted = cipher(secret)
        .encrypt(XNonce::from_slice(&nonce), Payload { msg: plain, aad })
        .map_err(|_| anyhow::anyhow!("加密本机待发队列失败"))?;
    let raw = [&[VERSION][..], &nonce, &encrypted].concat();
    ensure!(raw.len() <= MAX_BYTES, "本机待发队列文件过大");
    if !dir.exists() {
        #[cfg(unix)]
        let created = {
            use std::os::unix::fs::DirBuilderExt;
            fs::DirBuilder::new().mode(0o700).create(dir)
        };
        #[cfg(not(unix))]
        let created = fs::create_dir(dir);
        created.context("无法创建本机联系人队列目录")?;
        if let Some(root) = dir.parent() {
            sync_dir(root);
        }
    }
    let temp = dir.join(TEMP);
    unlink(&temp)?;
    // Write only ciphertext. private_file flushes it to disk before the
    // same-directory rename replaces the last complete snapshot.
    let result = private_file(&temp, &raw)
        .and_then(|_| fs::rename(&temp, dir.join(FILE)).context("无法替换待发队列"));
    if let Err(e) = result {
        let _ = unlink(&temp);
        return Err(e).context("无法保存本机待发队列");
    }
    sync_dir(dir);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn snapshot() -> Snapshot {
        let mut state = Snapshot::default();
        state.pending.push_back(Pending {
            id: Uuid::new_v4().to_string(),
            text: "pending-private-message".into(),
            at: 123,
        });
        state.received.push_back(Uuid::new_v4().to_string());
        state
    }

    #[test]
    fn reject_invalid_or_oversized_records() {
        let mut data = snapshot();
        data.pending[0].text = "a".repeat(2001);
        assert!(validate(&data).is_err());
        data.pending[0].text = "ok".into();
        data.received.push_back(data.received[0].clone());
        assert!(validate(&data).is_err());
        data.received[1] = "invalid".into();
        assert!(validate(&data).is_err());
        data.received = (0..1025).map(|_| Uuid::new_v4().to_string()).collect();
        assert!(validate(&data).is_err());
    }

    #[test]
    fn sealed_snapshot_is_private_and_bound_to_both_devices() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("dchat-storage-{}", Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let secret = SecretKey::generate();
        let peer = SecretKey::generate().public();
        let data = snapshot();
        save(&dir, &secret, &peer, &data)?;
        let path = dir.join(FILE);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path)?.permissions().mode() & 0o077, 0);
        }
        let bytes = fs::read(&path)?;
        for field in [
            &data.pending[0].text,
            &data.pending[0].id,
            &data.received[0],
        ] {
            assert!(!bytes.windows(field.len()).any(|b| b == field.as_bytes()));
        }
        assert!(load(&dir, &SecretKey::generate(), &peer).is_err());
        assert!(load(&dir, &secret, &SecretKey::generate().public()).is_err());
        assert_eq!(fs::read(&path)?, bytes);
        save(&dir, &secret, &peer, &data)?;
        let mut updated = fs::read(&path)?;
        assert_ne!(updated, bytes);
        updated[1 + NONCE_LEN] ^= 1;
        fs::write(&path, &updated)?;
        assert!(load(&dir, &secret, &peer).is_err());
        assert_eq!(fs::read(&path)?, updated);
        fs::write(&path, [VERSION])?;
        assert!(load(&dir, &secret, &peer).is_err());
        remove(&dir)?;
        remove(&dir)?;
        fs::remove_dir(dir)?;
        Ok(())
    }

    #[test]
    fn only_committed_valid_updates_survive() -> Result<()> {
        let dir = std::env::temp_dir().join(format!("dchat-storage-{}", Uuid::new_v4()));
        fs::create_dir(&dir)?;
        let secret = SecretKey::generate();
        let peer = SecretKey::generate().public();
        let mut data = snapshot();
        save(&dir, &secret, &peer, &data)?;
        private_file(&dir.join(TEMP), b"interrupted")?;
        let loaded = load(&dir, &secret, &peer)?;
        assert_eq!(loaded.pending[0].text, data.pending[0].text);
        assert_eq!(loaded.received, data.received);
        assert!(!dir.join(TEMP).exists());
        data.pending.push_back(data.pending[0].clone());
        assert!(save(&dir, &secret, &peer, &data).is_err());
        assert_eq!(load(&dir, &secret, &peer)?.pending.len(), 1);
        data.pending[1].id = Uuid::new_v4().to_string();
        data.pending[1].text = "第二条".into();
        // Force a staging I/O error. The committed queue must not change.
        fs::create_dir(dir.join(TEMP))?;
        assert!(save(&dir, &secret, &peer, &data).is_err());
        fs::remove_dir(dir.join(TEMP))?;
        assert_eq!(load(&dir, &secret, &peer)?.pending.len(), 1);
        save(&dir, &secret, &peer, &data)?;
        let loaded = load(&dir, &secret, &peer)?;
        assert_eq!(loaded.pending[0].id, data.pending[0].id);
        assert_eq!(loaded.pending[1].text, "第二条");
        save(&dir, &secret, &peer, &Snapshot::default())?;
        assert!(!dir.join(FILE).exists());
        assert!(load(&dir, &secret, &peer)?.pending.is_empty());
        fs::remove_dir(dir)?;
        Ok(())
    }
}
