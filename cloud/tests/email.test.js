import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import test from 'node:test'
import { emailAuth, emailId } from '../email.js'
import { mailboxServer } from '../http.js'
import { createMailbox } from '../mailbox.js'
import { Failure } from '../protocol.js'
import { memoryStore } from './memory.js'

const random = bytes => randomBytes(bytes).toString('hex')
const alice = 'alice@example.test'
const bob = 'bob@example.test'
const project = 'demo-mailbox'
const android = 'https://appassets.androidplatform.net'

// Use production validation and challenge handling. Only the three outgoing
// provider requests are replaced. No external connections or credentials.
async function fixture({ store = memoryStore(), mode = 'private', names = [alice, bob],
  providerReply = (_, data) => data } = {}) {
  let now = Date.now()
  const clock = () => now
  const key = randomBytes(32)
  const env = {
    DCHAT_INVITE_KEY: key.toString('hex'), DCHAT_ACCESS_MODE: mode,
    DCHAT_PRIVATE_IDS: names.map(email => emailId(key, email)).join(':'),
    DCHAT_FIREBASE_PROJECT: project, DCHAT_FIREBASE_API_KEY: random(20)
  }
  const sent = []
  const calls = []
  const identities = new Map()
  async function provider(api, method, body) {
    assert.equal(api, env.DCHAT_FIREBASE_API_KEY)
    calls.push(method)
    if (method === 'sendOobCode') {
      const { email, continueUrl } = body
      assert.deepEqual(body, { email, continueUrl, requestType: 'EMAIL_SIGNIN', canHandleCodeInApp: true })
      const oobCode = random(16)
      const args = new URLSearchParams({ mode: 'signIn', oobCode, continueUrl })
      const link = 'https://' + project + '.firebaseapp.com/__/auth/action?' + args
      sent.push({ email, oobCode, continueUrl, link })
      return providerReply(method, { email })
    }
    if (method === 'signInWithEmailLink') {
      const { email, oobCode } = body
      if (!sent.some(x => x.email === email && x.oobCode === oobCode)) throw new Failure(403, 'email_unverified')
      const idToken = random(24)
      const localId = random(12)
      identities.set(idToken, { email, localId, emailVerified: true })
      return providerReply(method, { idToken, localId, email, refreshToken: 'test-refresh-token' })
    }
    assert.equal(method, 'lookup')
    return providerReply(method, { users: [identities.get(body.idToken)] })
  }
  const instance = () => createMailbox(store, env.DCHAT_INVITE_KEY, clock, emailAuth(store, env, provider))
  const dispatch = await instance()
  const invite = () => {
    const token = Math.floor(now / 1000) + 600 + '.' + random(16)
    return token + '.' + createHmac('sha256', key).update(token).digest('hex')
  }
  function device() {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519')
    const id = Buffer.from(publicKey.export({ format: 'jwk' }).x, 'base64url').toString('hex')
    const proof = fields => sign(null, Buffer.from(fields.join('\n')), privateKey).toString('hex')
    const box = random(32)
    const keys = { box, keySig: proof(['dchat-lite-box-v1', id, box]) }
    const signed = (action, data = {}) => {
      const ts = Math.floor(now / 1000)
      const nonce = random(16)
      const payload = Buffer.from(JSON.stringify(data)).toString('base64url')
      const signature = proof(['dchat-lite-v1', action, id, ts, nonce, payload])
      return { device: id, ts, nonce, payload, signature }
    }
    const start = (email = alice, invite) => dispatch('email_start', signed('email_start', { email, invite }))
    const login = (challenge, link, email = alice) =>
      dispatch('email_login', signed('email_login', { ...keys, email, challenge, link }))
    return { id, keys, signed, start, login }
  }
  return { a: device(), b: device(), sent, calls, identities, store, clock, env,
    invite, instance, dispatch, tick(ms) { now += ms } }
}

async function roundTrip(f) {
  const { a, b, sent, calls, store, identities, instance } = f
  const { challenge } = await a.start(' Alice@EXAMPLE.TEST ')
  assert.match(challenge, /^[0-9a-f]{32}$/)
  assert.equal(sent[0].email, alice)
  assert.equal(sent[0].continueUrl, 'https://' + project + '.firebaseapp.com/?deepchat=' + challenge)
  const { link } = sent[0]
  await assert.rejects(b.login(challenge, link), /email_expired/)
  await assert.rejects(a.login(challenge, link, bob), /email_expired/)
  await assert.rejects(a.login(random(16), link), /email_invalid/)
  const wrapped = 'https://' + project + '.web.app/__/auth/links?link=' + encodeURIComponent(link)
  const response = await a.login(challenge, wrapped)
  assert.equal(response.me.peer, a.id)
  assert.deepEqual(response.devices, [a.id])
  const restart = await instance()
  const req = a.signed('email_login', { ...a.keys, email: alice, challenge, link })
  await assert.rejects(restart('email_login', req), /email_expired/)
  assert.deepEqual(calls, ['sendOobCode', 'signInWithEmailLink', 'lookup'])
  const records = store.inspect ? [...store.inspect()] : await store.readMembers()
  const visible = JSON.stringify([response, records])
  for (const value of [alice, link, sent[0].oobCode, 'test-refresh-token', ...identities.keys()])
    assert(!visible.includes(value))
}

test('email links are single-use, bound to the device, account and challenge, and do not persist credentials',
  async () => roundTrip(await fixture()))

test('private mode rejects empty lists, unknown emails, invalid input and missing configuration before storage', async () => {
  const locked = await fixture({ names: [] })
  await assert.rejects(locked.a.start(), /email_disabled/)
  assert.equal(locked.store.inspect().size, 0)
  const f = await fixture()
  await assert.rejects(f.a.start('other@example.test'), /account_denied/)
  for (const email of ['a..b@x.test', 'a@.test', 'a@x.test@b', 'a\nx@example.test']) {
    await assert.rejects(f.a.start(email), /email_invalid/)
  }
  f.env.DCHAT_FIREBASE_API_KEY = ''
  const unconfigured = await f.instance()
  await assert.rejects(unconfigured('email_start', f.a.signed('email_start', { email: alice })), /email_disabled/)
  assert.deepEqual(f.calls, [])
  assert.equal(f.store.inspect().size, 0)
})

test('invalid and ambiguous login links are rejected locally, and TTL lag cannot extend a challenge', async () => {
  const { a, sent, calls, tick } = await fixture()
  const { challenge } = await a.start()
  const { link } = sent[0]
  const wrapped = url => 'https://' + project + '.web.app/__/auth/links?link=' + encodeURIComponent(url)
  for (const candidate of [
    '', 'invalid', link.replace('https:', 'http:'), link.replace('https://', 'https://user@'),
    link.replace('.com/', '.com:8080/'), link.replace(project, 'other-project'),
    link.replace('.com/', '.com.invalid/'), link.replace('signIn', 'resetPassword'),
    link.replace('/action', '/redirect'), link.replace(challenge, random(16)),
    link + '&oobCode=badvalue', link + '&mode=signIn', link + '&continueUrl=bad',
    wrapped(link.replace(project, 'other-project')), wrapped(wrapped(wrapped(link)))
  ]) await assert.rejects(a.login(challenge, candidate), /email_invalid/)
  tick(600_000)
  await assert.rejects(a.login(challenge, link), /email_expired/)
  assert.deepEqual(calls, ['sendOobCode'])
})

test('missing proof, unverified or disabled provider account and mismatched identities fail closed', async () => {
  for (const transform of [
    () => ({ users: [] }), ({ users }) => ({ users: [...users, ...users] }),
    ...[{ disabled: true }, { emailVerified: false }, { localId: 'other' }, { email: bob }]
      .map(change => ({ users }) => ({ users: [{ ...users[0], ...change }] }))
  ]) {
    const { a, sent, store } = await fixture({
      providerReply: (method, data) => method === 'lookup' ? transform(data) : data
    })
    const { challenge } = await a.start()
    await assert.rejects(a.login(challenge, sent[0].link), /email_unverified/)
    await assert.rejects(a.login(challenge, sent[0].link), /email_expired/)
    assert.equal(await store.readMembers(), undefined)
  }
})

test('invitation email requests and legacy registration share atomic single-use invitations', async () => {
  const { a, b, dispatch, calls, invite, sent, env, instance } = await fixture({ mode: 'invite' })
  await assert.rejects(a.start(), /invalid_invite/)
  const ticket = invite()
  const { challenge } = await a.start(alice, ticket)
  await assert.rejects(dispatch('enroll', b.signed('enroll', { ...b.keys, invite: ticket })), /invite_used/)
  await assert.rejects(b.start(bob, ticket), /invite_used/)
  assert.deepEqual(calls, ['sendOobCode'])
  await a.login(challenge, sent[0].link)
  env.DCHAT_ACCESS_MODE = 'private'
  const otherMode = await instance()
  const next = await otherMode('email_start', b.signed('email_start', { email: bob }))
  await assert.rejects(b.login(next.challenge, sent[1].link, bob), /email_expired/)
})

test('provider failures still cost a send, and the pause switch stops provider access', async () => {
  const { a, store, calls } = await fixture({ providerReply() { throw new Failure(503, 'email_unavailable') } })
  await assert.rejects(a.start(), /email_unavailable/)
  await assert.rejects(a.start(), /email_limit/)
  store.inspect().set('dchat_control/members', { paused: true })
  await assert.rejects(a.start(bob), /paused/)
  assert.deepEqual(calls, ['sendOobCode'])
})

test('cross-instance bursts admit one send and one login, with durable replay and rolling email limits', async () => {
  const { a, b, instance, dispatch, sent, calls, tick } = await fixture()
  const peer = await instance()
  const burst = async (action, body) => Promise.allSettled(Array.from({ length: 24 }, (_, i) =>
    (i % 2 ? peer : dispatch)(action, a.signed(action, body))))
  const starts = await burst('email_start', { email: alice })
  assert.equal(starts.filter(s => s.reason?.message === 'email_limit').length, 23)
  const { challenge } = starts.find(s => s.status === 'fulfilled').value
  const logins = await burst('email_login', { ...a.keys, email: alice, challenge, link: sent[0].link })
  assert.equal(logins.filter(s => s.reason?.message === 'email_expired').length, 23)
  assert.equal(logins.filter(s => s.status === 'fulfilled').length, 1)
  assert.deepEqual(calls, ['sendOobCode', 'signInWithEmailLink', 'lookup'])
  await assert.rejects(b.start(), /email_limit/)
  tick(60_000)
  const raw = a.signed('email_start', { email: alice })
  await dispatch('email_start', raw)
  tick(60_000)
  await assert.rejects((await instance())('email_start', raw), /replay/)
  await b.start(alice)
  await b.start(bob)
  tick(60_000)
  await assert.rejects(a.start(), /email_limit/)
  await b.start(bob)
  tick(60_000)
  await assert.rejects(b.start(bob), /email_limit/)
  assert.equal(sent.length, 5)
  tick(86_400_000 - 240_000)
  await a.start()
  assert.equal(sent.length, 6)
})

test('membership cache refreshes for another instance and never treats a stale miss as revocation', async () => {
  const { a, b, instance, sent, dispatch, tick } = await fixture()
  const peer = await instance()
  const first = await a.start()
  const user = await a.login(first.challenge, sent[0].link)
  assert.deepEqual(await peer('directory', a.signed('directory')), user)
  const second = await b.start(bob)
  await b.login(second.challenge, sent[1].link, bob)
  await assert.rejects(peer('directory', b.signed('directory')), /unavailable/)
  tick(60_000)
  assert.equal((await peer('directory', b.signed('directory'))).me.peer, b.id)
  await dispatch('leave', b.signed('leave'))
  await assert.rejects(peer('directory', b.signed('directory')), /not_enrolled/)
  await assert.rejects((await instance())('directory', b.signed('directory')), /not_enrolled/)
})

test('Android preflight and signed email HTTP flow restrict CORS and throttle registration separately', async t => {
  const { a, clock, dispatch, sent } = await fixture()
  const server = mailboxServer(dispatch, clock)
  await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = 'http://127.0.0.1:' + server.address().port + '/v1/'
  const preflight = origin => fetch(url + 'email_start', {
    method: 'OPTIONS', headers: { origin, 'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type' }
  })
  const accepted = await preflight(android)
  assert.equal(accepted.status, 204)
  assert.equal(accepted.headers.get('access-control-allow-origin'), android)
  assert.equal(accepted.headers.get('access-control-allow-methods'), 'POST')
  assert.equal(accepted.headers.get('access-control-allow-headers'), 'Content-Type')
  assert.equal((await preflight(android + '.invalid')).headers.get('access-control-allow-origin'), null)
  const post = async (action, data) => {
    const response = await fetch(url + action, { method: 'POST',
      headers: { origin: android, 'Content-Type': 'application/json' },
      body: JSON.stringify(a.signed(action, data)) })
    assert.equal(response.headers.get('access-control-allow-origin'), android)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    return { status: response.status, body: await response.json() }
  }
  const start = await post('email_start', { email: alice })
  assert.equal(start.status, 200)
  const body = { ...a.keys, challenge: start.body.challenge, email: alice, link: sent[0].link }
  const login = await post('email_login', body)
  assert.equal(login.status, 200)
  assert.equal(login.body.me.peer, a.id)
  const burst = await Promise.all(Array.from({ length: 30 }, () => post('email_login', body)))
  assert.equal(burst.filter(r => r.status === 429 && r.body.error === 'rate_limit').length, 2)
  assert.equal(burst.filter(r => r.status === 403 && r.body.error === 'email_expired').length, 28)
  assert.deepEqual(await post('directory', {}), login)
})

test('email flow on the loopback Firestore emulator', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):[0-9]+$/)
  const { firestoreStore } = await import('../firestore.js')
  const store = firestoreStore({ GOOGLE_CLOUD_PROJECT: 'demo-dchat-' + random(6), DCHAT_DATABASE: 'dchat-lite' })
  try {
    await roundTrip(await fixture({ store }))
  } finally {
    await store.close()
  }
})
