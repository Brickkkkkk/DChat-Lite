//! Adapted from DChat's dchat-proto/src/crypto.rs. Keep the identity derivation
//! and authenticated X25519 capsule, omit handles/files and bind the existing
//! paired endpoint, recipient, message id and time to a text-only envelope.
//! No network or server trust is needed to open a capsule.
use anyhow::{anyhow, ensure, Context, Result};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    ChaCha20Poly1305, Key, Nonce,
};
use iroh::{PublicKey, SecretKey, Signature};
use rand::{rngs::OsRng, RngCore};
use uuid::Uuid;
use x25519_dalek::{PublicKey as X25519PublicKey, StaticSecret as X25519Secret};

fn private_box(sk: &SecretKey) -> X25519Secret {
    X25519Secret::from(blake3::derive_key(
        "dchat/x25519-static-key/v1",
        &sk.to_bytes(),
    ))
}

fn box_binding(device: &PublicKey, public: &str) -> String {
    format!(
        "dchat-lite-box-v1\n{}\n{public}",
        hex::encode(device.as_bytes())
    )
}

pub fn signed_box(sk: &SecretKey) -> (String, String) {
    let public = hex::encode(X25519PublicKey::from(&private_box(sk)).as_bytes());
    let signature = sk.sign(box_binding(&sk.public(), &public).as_bytes());
    (public, hex::encode(signature.to_bytes()))
}
fn verify(signer: &PublicKey, bytes: &[u8], signature: &[u8]) -> Result<()> {
    let sig = Signature::from_bytes(signature.try_into()?);
    signer.verify(bytes, &sig).context("设备签名不符")
}

fn digest(from: &PublicKey, to: &PublicKey, id: &Uuid, payload: &[u8]) -> blake3::Hash {
    let mut h = blake3::Hasher::new_derive_key("dchat-lite/offline-text/v1");
    h.update(from.as_bytes());
    h.update(to.as_bytes());
    h.update(id.as_bytes());
    h.update(payload);
    h.finalize()
}

fn cipher(sk: &X25519Secret, pk: &X25519PublicKey) -> Result<ChaCha20Poly1305> {
    let shared = sk.diffie_hellman(pk);
    ensure!(shared.was_contributory(), "无效的信箱公钥");
    let sym_key_bytes = blake3::derive_key("dchat/offline-capsule-aead/v1", shared.as_bytes());
    Ok(ChaCha20Poly1305::new(Key::from_slice(&sym_key_bytes)))
}

// Compact binary encoding keeps even 2000 four-byte characters below 8 KiB.
// version | ephemeral public key | nonce | AEAD([group] | timestamp-ms | UTF-8 | signature)
// v2 authenticates the 16-byte group UUID along with the timestamp and text.
pub fn seal_offline_capsule(
    sk: &SecretKey,
    peer: &PublicKey,
    binding: (&str, &str),
    id: &Uuid,
    at: u64,
    text: &str,
) -> Result<Vec<u8>> {
    seal_capsule(sk, peer, binding, id, None, at, text)
}

pub fn seal_capsule(
    sk: &SecretKey,
    peer: &PublicKey,
    binding: (&str, &str),
    id: &Uuid,
    group: Option<&Uuid>,
    at: u64,
    text: &str,
) -> Result<Vec<u8>> {
    let (public, signature) = binding;
    verify(
        peer,
        box_binding(peer, public).as_bytes(),
        &hex::decode(signature)?,
    )?;
    let recipient: [u8; 32] = hex::decode(public)?
        .try_into()
        .map_err(|_| anyhow!("无效的信箱公钥"))?;
    let mut plaintext = Vec::with_capacity(text.len() + 88);
    if let Some(group) = group {
        plaintext.extend_from_slice(group.as_bytes());
    }
    plaintext.extend_from_slice(&at.to_le_bytes());
    plaintext.extend_from_slice(text.as_bytes());
    let sig = sk.sign(digest(&sk.public(), peer, id, &plaintext).as_bytes());
    plaintext.extend_from_slice(&sig.to_bytes());

    let eph_sk = X25519Secret::random_from_rng(OsRng);
    let eph_pk = X25519PublicKey::from(&eph_sk);
    let mut nonce = [0; 12];
    OsRng.fill_bytes(&mut nonce);
    let ciphertext = cipher(&eph_sk, &X25519PublicKey::from(recipient))?
        .encrypt(Nonce::from_slice(&nonce), plaintext.as_ref())
        .map_err(|_| anyhow!("加密失败"))?;
    let mut packet = vec![if group.is_some() { 2 } else { 1 }];
    packet.extend_from_slice(eph_pk.as_bytes());
    packet.extend_from_slice(&nonce);
    packet.extend_from_slice(&ciphertext);
    ensure!(packet.len() <= 8192, "离线消息过长");
    Ok(packet)
}

pub fn open_offline_capsule(
    sk: &SecretKey,
    peer: &PublicKey,
    id: &Uuid,
    raw: &[u8],
) -> Result<(u64, String)> {
    open_capsule(sk, peer, id, None, raw)
}

pub fn open_capsule(
    sk: &SecretKey,
    peer: &PublicKey,
    id: &Uuid,
    group: Option<&Uuid>,
    raw: &[u8],
) -> Result<(u64, String)> {
    let (version, minimum) = if group.is_some() { (2, 150) } else { (1, 134) };
    ensure!(
        (minimum..=8192).contains(&raw.len()) && raw[0] == version,
        "无效的消息"
    );
    let eph: [u8; 32] = raw[1..33].try_into()?;
    let plaintext = cipher(&private_box(sk), &X25519PublicKey::from(eph))?
        .decrypt(Nonce::from_slice(&raw[33..45]), &raw[45..])
        .map_err(|_| anyhow!("解密失败"))?;
    ensure!(plaintext.len() > 72, "消息不完整");
    let (body, signature) = plaintext.split_at(plaintext.len() - 64);
    verify(
        peer,
        digest(peer, &sk.public(), id, body).as_bytes(),
        signature,
    )?;
    let body = match group {
        Some(group) => body
            .strip_prefix(group.as_bytes().as_slice())
            .context("群聊不匹配")?,
        None => body,
    };
    Ok((
        u64::from_le_bytes(body[..8].try_into()?),
        std::str::from_utf8(&body[8..])?.to_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn group_capsule_matches_android_and_cannot_change_rooms() -> Result<()> {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
        let phone = SecretKey::from_bytes(&[11; 32]);
        let desktop = SecretKey::from_bytes(&[12; 32]);
        let id = Uuid::parse_str("cf6dd687-9f70-4d8c-8074-61d6b8c37232")?;
        let group = Uuid::parse_str("22223333-7777-4abc-9def-c011ab001001")?;
        // Generated by android/chat/messages.js with the fixture seeds above.
        let packet = B64.decode("Au626i6TJvczv2rqkKgfZBPAPZtZpmCCnmlYRALB8DR4pjCRzDmYn91_o8hsW85aw-zrFd7EzWSvQIjjzHGtTerW0lpjz4oViXc3SKJ__hYC-67vdTc_UrODHciRz8f2AtN9GkJk6pySfmccPGAyY4BX2D1i3RvL2BZ9J3WmU79jCBIyPDnV4WynwG2IbCc8T-jARrtSAQBum5Hjj_gjvfzGzw")?;
        let open =
            |room: Option<&Uuid>| open_capsule(&desktop, &phone.public(), &id, room, &packet);
        assert_eq!(
            open(Some(&group))?,
            (1_798_080_000_123, "Android 你好".to_string())
        );
        assert!(open(None).is_err());
        assert!(open(Some(&Uuid::new_v4())).is_err());
        let (pk, sig) = signed_box(&phone);
        let text = "🍊".repeat(2000);
        let reply = seal_capsule(
            &desktop,
            &phone.public(),
            (&pk, &sig),
            &id,
            Some(&group),
            123,
            &text,
        )?;
        assert!(reply.len() <= 8192);
        assert_eq!(
            open_capsule(&phone, &desktop.public(), &id, Some(&group), &reply)?,
            (123, text)
        );
        Ok(())
    }

    #[test]
    #[ignore = "requires Node 22+ and npm ci in android/chat"]
    fn desktop_and_android_exchange_authenticated_capsules() -> Result<()> {
        use base64::{engine::general_purpose::URL_SAFE_NO_PAD as B64, Engine};
        use serde_json::{json, Value};
        use std::process::Command;

        // Fixture seeds only. Neither runtime opens a user profile.
        let desktop = SecretKey::from_bytes(&[1; 32]);
        let android = SecretKey::from_bytes(&[2; 32]);
        let (phone_box, signature) = signed_box(&android);
        let id = Uuid::new_v4();
        let at = 1_780_000_123_456;
        let text = "电脑到手机 🐋";
        let packet = seal_offline_capsule(
            &desktop,
            &android.public(),
            (&phone_box, &signature),
            &id,
            at,
            text,
        )?;
        let (public, key_sig) = signed_box(&desktop);
        let input = json!({
            "desktop":hex::encode(desktop.public().as_bytes()),
            "proof":{"box":public, "keySig":key_sig},
            "at":at,
            "incoming":{"id":id,"packet":B64.encode(packet)}
        });
        let js = r#"
            import { deviceIdentity } from './android/chat/messages.js'
            const { desktop, proof, at, incoming } = JSON.parse(process.argv[1])
            const phone = deviceIdentity(new Uint8Array(32).fill(2))
            const received = phone.open(desktop, incoming, at)
            const outgoing = phone.seal(desktop, proof, '手机到电脑 👋', at + 1)
            console.log(JSON.stringify({ received, outgoing, device: phone.device }))
        "#;
        let output = Command::new("node")
            .args(["--input-type=module", "--eval", js, &input.to_string()])
            .output()?;
        ensure!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let result: Value = serde_json::from_slice(&output.stdout)?;
        assert_eq!(result["device"], hex::encode(android.public().as_bytes()));
        assert_eq!(
            result["received"],
            json!({"id":id,"text":text,"at":at,"mine":false})
        );
        let reply = &result["outgoing"];
        let reply_id = Uuid::parse_str(reply["id"].as_str().context("missing id")?)?;
        let raw = B64.decode(reply["packet"].as_str().context("missing packet")?)?;
        let decoded = open_offline_capsule(&desktop, &android.public(), &reply_id, &raw)?;
        assert_eq!(decoded, (at + 1, "手机到电脑 👋".to_string()));
        Ok(())
    }
    #[test]
    fn only_paired_device_can_read_and_authenticate_text() {
        let (a, b, c) = (
            SecretKey::generate(),
            SecretKey::generate(),
            SecretKey::generate(),
        );
        let id = Uuid::new_v4();
        let (public, sig) = signed_box(&b);
        let text = "🍊".repeat(2000);
        let mut packet =
            seal_offline_capsule(&a, &b.public(), (&public, &sig), &id, 123, &text).unwrap();
        assert!(packet.len() <= 8192);
        assert_eq!(
            open_offline_capsule(&b, &a.public(), &id, &packet).unwrap(),
            (123, text)
        );
        assert!(open_offline_capsule(&b, &c.public(), &id, &packet).is_err());
        assert!(open_offline_capsule(&c, &a.public(), &id, &packet).is_err());
        assert!(open_offline_capsule(&b, &a.public(), &Uuid::new_v4(), &packet).is_err());
        assert!(seal_offline_capsule(&a, &c.public(), (&public, &sig), &id, 123, "hi").is_err());
        packet[80] ^= 1;
        assert!(open_offline_capsule(&b, &a.public(), &id, &packet).is_err());
        assert!(open_offline_capsule(&b, &a.public(), &id, &[]).is_err());
    }
}
