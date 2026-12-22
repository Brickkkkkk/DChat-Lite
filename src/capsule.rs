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
// version | ephemeral public key | nonce | AEAD(timestamp-ms | UTF-8 | signature)
pub fn seal_offline_capsule(
    sk: &SecretKey,
    peer: &PublicKey,
    binding: (&str, &str),
    id: &Uuid,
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
    let mut plaintext = at.to_le_bytes().to_vec();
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
    let mut packet = vec![1u8];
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
    ensure!(
        (134..=8192).contains(&raw.len()) && raw[0] == 1,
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
    Ok((
        u64::from_le_bytes(body[..8].try_into()?),
        std::str::from_utf8(&body[8..])?.to_owned(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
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
