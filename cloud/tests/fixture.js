import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createMailbox } from '../mailbox.js'
import { memoryStore } from './memory.js'

const random = size => randomBytes(size).toString('hex')
const packet = (size = 134) => Buffer.concat([Buffer.of(1), randomBytes(size - 1)]).toString('base64url')

async function fixture(store = memoryStore(), auth = null, realtime) {
  let now = Date.now()
  const secret = random(32)
  const clock = () => now
  let dispatch = await createMailbox(store, secret, clock, auth, realtime)

  function invite(seconds = 600) {
    const prefix = Math.floor(now / 1000) + seconds + '.' + random(16)
    const mac = createHmac('sha256', Buffer.from(secret, 'hex')).update(prefix).digest('hex')
    return prefix + '.' + mac
  }

  function device() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const proof = fields => sign(null, Buffer.from(fields.join('\n')), privateKey).toString('hex')
    const id = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex')
    const box = random(32)
    const keySig = proof(['dchat-lite-box-v1', id, box])
    function request(action, body = {}) {
      const ts = Math.floor(now / 1000)
      const nonce = random(16)
      const payload = Buffer.from(JSON.stringify(body)).toString('base64url')
      return {
        device: id, ts, nonce, payload,
        signature: proof(['dchat-lite-v1', action, id, ts, nonce, payload])
      }
    }
    const run = (action, body) => dispatch(action, request(action, body))
    const enroll = (token = invite()) => run('enroll', { invite: token, box, keySig })
    const register = (name, token = invite()) => run('enroll', { invite: token, box, keySig, name })
    const credentials = (email, name, challenge = random(16)) => ({
      email, name, challenge, box, keySig,
      link: 'https://sample.firebaseapp.com/__/auth/action?mode=signIn&oobCode=example-1234'
    })
    const login = (email, name) => run('email_login', credentials(email, name))
    return { id, box, keySig, request, run, enroll, register, credentials, login }
  }

  return {
    a: device(), b: device(), c: device(), device, invite, dispatch: (...args) => dispatch(...args), store,
    tick(ms) { now += ms },
    async restart(next = auth) {
      auth = next
      dispatch = await createMailbox(store, secret, clock, auth, realtime)
    }
  }
}

const alice = 'alice@example.test'
const bob = 'bob@example.test'

// Simulate a provider which has verified these synthetic inputs, including
// repeat presentations of a grant. The mailbox must enforce its own checks.
function verified(mode = 'private', allowlist = [alice, bob]) {
  const id = value => createHmac('sha256', 'test').update(value).digest('hex')
  const allowed = new Set(allowlist.map(id))
  return {
    mode,
    allowed: key => mode !== 'private' || allowed.has(key),
    async preflight(action, { email, challenge }) {
      if (action === 'email_start') return { challenge: random(16) }
      return { account: id(email), grant: challenge }
    }
  }
}

export { alice, bob, fixture, packet, random, verified }
