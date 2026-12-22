// Wire-compatible with src/capsule.rs. All private keys stay inside the app.
// Noble implements the primitive operations. Inputs and purpose labels match
// the existing v1 desktop envelope, including UUID bytes and unsigned LE time.
import { ed25519, x25519 } from '@noble/curves/ed25519'
import { blake3 } from '@noble/hashes/blake3'
import { bytesToHex as hex, hexToBytes as bytes, concatBytes as join } from '@noble/hashes/utils'
import { chacha20poly1305 } from '@noble/ciphers/chacha'

const encoder = new TextEncoder()
const utf8 = s => encoder.encode(s)
const random = length => crypto.getRandomValues(new Uint8Array(length))
const derive = (context, value) => blake3(value, { context })
const binding = (device, box) => utf8(['dchat-lite-box-v1', device, box].join('\n'))
const digest = (sender, recipient, id, body) =>
  derive('dchat-lite/offline-text/v1', join(bytes(sender), bytes(recipient), bytes(id.replace(/-/g, '')), body))
const key = (secret, publicKey) =>
  derive('dchat/offline-capsule-aead/v1', x25519.getSharedSecret(secret, publicKey))
const encode = data => btoa(String.fromCharCode(...data)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const decode = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0))
const valid = text => typeof text === 'string' && text.trim() && Array.from(text).length <= 2000
const check = value => { if (!value) throw new Error('消息或设备签名无效') }
export const deviceKey = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
export const messageId = s => typeof s === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){1}4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(s)

function newId() {
  const data = random(16)
  data[6] = 0x40 | data[6] & 15
  data[8] = 0x80 | data[8] & 63
  const s = hex(data)
  return [s.slice(0, 8), s.slice(8, 12), s.slice(12, 16), s.slice(16, 20), s.slice(20)].join('-')
}

export function deviceIdentity(seed) {
  const device = hex(ed25519.getPublicKey(seed))
  const secret = derive('dchat/x25519-static-key/v1', seed)
  const box = hex(x25519.getPublicKey(secret))
  const sign = data => ed25519.sign(data, seed)
  const keySig = hex(sign(binding(device, box)))
  function request(action, body) {
    const ts = Math.floor(Date.now() / 1000)
    const nonce = hex(random(16))
    const payload = encode(utf8(JSON.stringify(body)))
    const signature = hex(sign(utf8(['dchat-lite-v1', action, device, ts, nonce, payload].join('\n'))))
    return { device, ts, nonce, payload, signature }
  }
  function seal(peer, proof, text, at = Date.now()) {
    const id = newId()
    check(valid(text) && deviceKey(peer) && peer !== device && deviceKey(proof.box))
    check(ed25519.verify(bytes(proof.keySig), binding(peer, proof.box), bytes(peer), { zip215: false }))
    const eph = random(32)
    const nonce = random(12)
    const timestamp = new Uint8Array(8)
    new DataView(timestamp.buffer).setBigUint64(0, BigInt(at), true)
    const body = join(timestamp, utf8(text))
    const signed = join(body, sign(digest(device, peer, id, body)))
    const ciphertext = chacha20poly1305(key(eph, bytes(proof.box)), nonce).encrypt(signed)
    const packet = join(Uint8Array.of(1), x25519.getPublicKey(eph), nonce, ciphertext)
    check(packet.length <= 8192)
    return { id, packet: encode(packet) }
  }
  function open(peer, { id, packet }, now = Date.now()) {
    check(deviceKey(peer) && peer !== device && messageId(id) && typeof packet === 'string' && packet.length <= 10923)
    const raw = decode(packet)
    check(raw.length >= 134 && raw.length <= 8192 && raw[0] === 1)
    const plain = chacha20poly1305(key(secret, raw.slice(1, 33)), raw.slice(33, 45)).decrypt(raw.slice(45))
    const body = plain.slice(0, -64)
    check(ed25519.verify(plain.slice(-64), digest(peer, device, id, body), bytes(peer), { zip215: false }))
    const at = Number(new DataView(body.buffer, body.byteOffset).getBigUint64(0, true))
    const text = new TextDecoder('utf-8', { fatal: true }).decode(body.slice(8))
    check(valid(text) && at <= now + 120000 && now - at <= 86400000)
    return { id, text, mine: false, at }
  }
  return { device, box, keySig, request, seal, open }
}
