import { createHmac, createPublicKey, timingSafeEqual, verify } from 'node:crypto'

export class Failure extends Error {
  constructor(status, code) {
    super(code)
    this.status = status
  }
}

function check(valid, status = 400, reason = 'bad_request') {
  if (!valid) throw new Failure(status, reason)
}

const hex32 = /^[0-9a-f]{64}$/
const signature = /^[0-9a-f]{128}$/
const nonce = /^[0-9a-f]{32}$/
const messageId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const ed25519 = Buffer.from('302a300506032b6570032100', 'hex')

const matches = (value, pattern) => typeof value === 'string' && pattern.test(value)
function fields(object, keys) {
  check(object && typeof object === 'object' && !Array.isArray(object)
    && Object.keys(object).length === keys.length && keys.every(key => Object.hasOwn(object, key)))
}

function displayName(value, maxLength = 20) {
  check(typeof value === 'string' && !/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value),
    400, 'invalid_name')
  const name = value.trim().normalize('NFC')
  check(/[^\s\p{Default_Ignorable_Code_Point}]/u.test(name) && [...name].length <= maxLength,
    400, 'invalid_name')
  return name
}

function validateIds(ids) {
  check(Array.isArray(ids) && ids.length > 0 && ids.length <= 10
    && ids.every(id => matches(id, messageId)) && new Set(ids).size === ids.length)
}

export function inviteKey(value) {
  if (!matches(value, hex32) || /^0+$/.test(value)) throw new Error('Invalid DCHAT_INVITE_KEY')
  return Buffer.from(value, 'hex')
}

export function invitation(value, key, now) {
  const parts = typeof value === 'string' && /^(\d{10})\.([0-9a-f]{32})\.([0-9a-f]{64})$/.exec(value)
  check(parts, 403, 'invalid_invite')
  const [, exp, id, mac] = parts
  const expected = createHmac('sha256', key).update(exp + '.' + id).digest()
  const expiresAt = new Date(Number(exp) * 1000)
  check(timingSafeEqual(expected, Buffer.from(mac, 'hex')) && expiresAt > now
    && expiresAt.getTime() <= now + 600_000, 403, 'invalid_invite')
  return { id, expiresAt }
}

function decode(value, size) {
  check(matches(value, /^[a-zA-Z0-9_-]+$/))
  const bytes = Buffer.from(value, 'base64url')
  check(bytes.length <= size && bytes.toString('base64url') === value)
  return bytes
}

export function parseJSON(bytes) {
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Failure(400, 'bad_request')
  }
}

export function validate(action, request, key, now) {
  fields(request, ['device', 'ts', 'nonce', 'payload', 'signature'])
  const { device, ts, nonce: challenge, payload, signature: sig } = request
  check(matches(device, hex32) && matches(challenge, nonce) && matches(sig, signature))
  check(Number.isSafeInteger(ts) && Math.abs(Math.floor(now / 1000) - ts) <= 120, 401, 'stale_request')
  // Only a group fan-out can contain up to 7 accounts × 5 devices × 8 KiB,
  // plus Base64URL and JSON framing. Keep the original limit everywhere else.
  const body = parseJSON(decode(payload, action === 'group_send' ? 384 * 1024 : 12_288))
  const publicKey = createPublicKey({
    key: Buffer.concat([ed25519, Buffer.from(device, 'hex')]), format: 'der', type: 'spki'
  })
  const verifies = (message, proof) => verify(null, Buffer.from(message), publicKey, Buffer.from(proof, 'hex'))
  check(verifies(['dchat-lite-v1', action, device, ts, challenge, payload].join('\n'), sig), 401, 'invalid_signature')
  switch (action) {
    case 'enroll': {
      const register = Object.hasOwn(body ?? {}, 'name')
      fields(body, register ? ['invite', 'box', 'keySig', 'name'] : ['invite', 'box', 'keySig'])
      const { box, keySig } = body
      check(matches(box, hex32) && !/^0+$/.test(box) && matches(keySig, signature))
      check(verifies(['dchat-lite-box-v1', device, box].join('\n'), keySig), 401, 'invalid_signature')
      return { box, keySig, invitation: invitation(body.invite, key, now),
        name: register ? displayName(body.name) : undefined }
    }
    case 'email_captcha':
      fields(body, [])
      return body
    case 'email_start': {
      const required = Object.hasOwn(body ?? {}, 'invite') ? ['email', 'invite'] : ['email']
      const numeric = Object.hasOwn(body ?? {}, 'captcha')
      fields(body, numeric ? [...required, 'captcha', 'answer'] : required)
      if (numeric) check(matches(body.captcha, nonce) && matches(body.answer, /^[0-9]{4}$/), 400, 'captcha_invalid')
      check(typeof body.email === 'string' && body.email.length <= 254, 400, 'email_invalid')
      if (Object.hasOwn(body, 'invite')) check(typeof body.invite === 'string' && body.invite.length <= 128)
      return body
    }
    case 'email_login': {
      const named = Object.hasOwn(body ?? {}, 'name')
      const numeric = Object.hasOwn(body ?? {}, 'code')
      const required = ['email', 'challenge', numeric ? 'code' : 'link', 'box', 'keySig']
      fields(body, named ? [...required, 'name'] : required)
      check(typeof body.email === 'string' && body.email.length <= 254, 400, 'email_invalid')
      check(matches(body.challenge, nonce))
      if (numeric) check(matches(body.code, /^[0-9]{6}$/), 400, 'code_invalid')
      else check(typeof body.link === 'string' && body.link.length <= 4096)
      check(matches(body.box, hex32) && !/^0+$/.test(body.box) && matches(body.keySig, signature))
      check(verifies(['dchat-lite-box-v1', device, body.box].join('\n'), body.keySig), 401, 'invalid_signature')
      if (named) body.name = displayName(body.name)
      return body
    }
    case 'revoke':
      fields(body, ['peer'])
      break
    case 'profile':
      fields(body, ['name'])
      return { name: displayName(body.name) }
    case 'request':
      fields(body, ['code'])
      check(matches(body.code, /^[\da-f]{16}$/), 400, 'invalid_code')
      return body
    case 'accept':
    case 'decline':
    case 'cancel':
    case 'remove':
      fields(body, ['peer', 'id'])
      check(matches(body.id, messageId))
      break
    case 'key':
    case 'poll':
      fields(body, ['peer'])
      break
    case 'send':
      fields(body, ['peer', 'id', 'packet'])
      check(matches(body.id, messageId))
      check(decode(body.packet, 8192)[0] !== 2) // v2 is reserved for group_send.
      break
    case 'ack':
      fields(body, ['peer', 'ids'])
      validateIds(body.ids)
      break
    case 'group_create':
      fields(body, ['name', 'peers'])
      check(Array.isArray(body.peers) && body.peers.length >= 2 && body.peers.length <= 7
        && body.peers.every(peer => matches(peer, hex32) && peer !== device)
        && new Set(body.peers).size === body.peers.length)
      return { name: displayName(body.name, 24), peers: body.peers }
    case 'group_leave':
    case 'group_keys':
      fields(body, ['group'])
      check(matches(body.group, messageId))
      return body
    case 'group_send': {
      fields(body, ['group', 'id', 'packets'])
      check(matches(body.group, messageId) && matches(body.id, messageId)
        && Array.isArray(body.packets) && body.packets.length > 0 && body.packets.length <= 35)
      const seen = new Set()
      for (const item of body.packets) {
        fields(item, ['peer', 'packet'])
        check(matches(item.peer, hex32) && item.peer !== device && !seen.has(item.peer))
        seen.add(item.peer)
        const bytes = decode(item.packet, 8192)
        // v2 includes the group UUID inside the signed, encrypted body.
        check(bytes.length >= 150 && bytes[0] === 2)
      }
      return body
    }
    case 'inbox_ack':
      fields(body, ['receipts'])
      validateIds(body.receipts)
      return body
    case 'inbox':
    case 'directory':
    case 'leave':
      fields(body, [])
      return {}
    default:
      throw new Failure(404, 'not_found')
  }
  check(matches(body.peer, hex32) && body.peer !== device)
  return body
}
