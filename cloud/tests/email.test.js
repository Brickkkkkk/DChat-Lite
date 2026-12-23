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
  numeric = false, trial = false, delivery, providerReply = (_, data) => data } = {}) {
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
  if (numeric) env.DCHAT_EMAIL_METHOD = 'code'
  if (trial) env.DCHAT_PUBLIC_TRIAL = '1'
  const codes = {
    digits: n => '012345'.slice(0, n),
    sendCode: delivery ?? (async (email, code) => sent.push({ email, code }))
  }
  const instance = () => createMailbox(store, env.DCHAT_INVITE_KEY, clock, emailAuth(store, env, provider, codes))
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
  return { a: device(), b: device(), device, sent, calls, identities, store, clock, env,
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

function numericClient(f, device = f.a, dispatch = f.dispatch) {
  const call = (action, body) => dispatch(action, device.signed(action, body))
  const image = () => call('email_captcha', {})
  const submit = (captcha, answer = '0123', email = alice, invite) =>
    call('email_start', { email, captcha, answer, invite })
  const start = async (email = alice, invite) => submit((await image()).captcha, '0123', email, invite)
  const finish = (challenge, code = '012345', email = alice) =>
    call('email_login', { ...device.keys, challenge, code, email })
  return { call, image, submit, start, finish }
}

async function numericRoundTrip(store) {
  const f = await fixture({ numeric: true, store })
  const a = numericClient(f)
  const b = numericClient(f, f.b)
  const first = await a.start(' Alice@EXAMPLE.TEST ')
  assert.deepEqual(Object.keys(first).sort(), ['challenge', 'method'])
  assert.equal(first.method, 'code')
  assert.deepEqual(f.sent, [{ email: alice, code: '012345' }])
  assert.deepEqual(f.calls, [])
  await assert.rejects(b.finish(first.challenge), /email_expired/)
  await assert.rejects(a.finish(first.challenge, '012345', bob), /email_expired/)
  await assert.rejects(a.finish(first.challenge, '112345'), /code_invalid/)
  const other = numericClient(f, f.a, await f.instance())
  const both = await Promise.allSettled([a.finish(first.challenge), other.finish(first.challenge)])
  const wins = both.filter(r => r.status === 'fulfilled')
  assert.equal(wins.length, 1)
  assert.equal(wins[0].value.me.peer, f.a.id)
  assert.match(both.find(r => r.status === 'rejected').reason.message, /email_expired/)
  f.tick(60_000)
  const second = await b.start()
  const result = await b.finish(second.challenge)
  assert.equal(result.me.code, wins[0].value.me.code)
  assert.deepEqual(result.devices.sort(), [f.a.id, f.b.id].sort())
  assert.ok(!JSON.stringify(await f.store.readMembers()).includes(alice))
}

test('numeric email creates one account, wins once across instances and adds another device', () =>
  numericRoundTrip(memoryStore()))

test('numeric login with Firestore transactions', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):[0-9]+$/)
  const { firestoreStore } = await import('../firestore.js')
  const store = firestoreStore({ GOOGLE_CLOUD_PROJECT: 'demo-dchat-' + random(6), DCHAT_DATABASE: 'dchat-lite' })
  try { await numericRoundTrip(store) } finally { await store.close() }
})

test('image is signed, account-free, single-use even on failure, device-bound and expires in two minutes', async () => {
  const f = await fixture({ numeric: true })
  const a = numericClient(f)
  const b = numericClient(f, f.b)
  const req = f.a.signed('email_captcha')
  const packet = await f.dispatch('email_captcha', req)
  assert.deepEqual(Object.keys(packet).sort(), ['captcha', 'image'])
  assert.match(packet.captcha, /^[0-9a-f]{32}$/)
  assert.equal(Buffer.from(packet.image, 'base64').subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  await assert.rejects((await f.instance())('email_captcha', req), /replay/)
  await assert.rejects(b.submit(packet.captcha), /captcha_expired/)
  await assert.rejects(a.submit(packet.captcha, '9999'), /captcha_invalid/)
  await assert.rejects(a.submit(packet.captcha), /captcha_expired/)
  const next = await a.image()
  f.tick(120_000)
  await assert.rejects(a.submit(next.captcha), /captcha_expired/)
  await assert.rejects(a.start('another@example.test'), /account_denied/)
  assert.equal(f.sent.length, 0)
  const { challenge } = await a.start()
  const item = f.store.inspect().get('dchat_expiring/challenge_' + challenge)
  assert.match(item.proof, /^[0-9a-f]{64}$/)
  assert.equal(item.until, f.clock() + 300_000)
  const stored = JSON.stringify([...f.store.inspect()])
  for (const s of ['"012345"', '"0123"', alice]) assert.ok(!stored.includes(s))
})

test('five failed attempts persist across restarts, resend replaces old challenge and consumes daily quota', async () => {
  const f = await fixture({ numeric: true })
  const a = numericClient(f)
  const first = await a.start()
  for (let i = 0; i < 5; i++) {
    const client = numericClient(f, f.a, await f.instance())
    await assert.rejects(client.finish(first.challenge, '999999'), i === 4 ? /code_locked/ : /code_invalid/)
  }
  await assert.rejects(a.finish(first.challenge), /email_expired/)
  await assert.rejects(a.start(), /email_limit/)
  f.tick(60_000)
  const second = await a.start()
  f.tick(60_000)
  const third = await a.start()
  await assert.rejects(a.finish(second.challenge), /email_expired/)
  f.tick(300_000)
  await assert.rejects(a.finish(third.challenge), /email_expired/)
  await assert.rejects(a.start(), /email_limit/)
  assert.equal(f.sent.length, 3)
})

test('private and invite policies reject bypasses, wrong formats, mixed proofs and legacy fallback', async () => {
  const f = await fixture({ numeric: true, mode: 'invite' })
  const a = numericClient(f)
  await assert.rejects(a.start(), /invalid_invite/)
  await assert.rejects(f.a.start(alice, f.invite()), /code_required/)
  await assert.rejects(a.call('enroll', { ...f.a.keys, invite: f.invite() }), /email_required/)
  await assert.rejects(a.call('email_captcha', { email: alice }), /bad_request/)
  await assert.rejects(a.submit(random(16), 1234), /captcha_invalid/)
  const { challenge } = await a.start(alice, f.invite())
  await assert.rejects(a.finish(challenge, 123456), /code_invalid/)
  await assert.rejects(a.finish(challenge, '１２３４５６'), /code_invalid/)
  await assert.rejects(f.a.login(challenge, 'example'), /code_required/)
  await assert.rejects(a.call('email_login', { ...f.a.keys, email: alice, challenge, link: 'test', code: '012345' }), /bad_request/)
  assert.deepEqual(f.calls, [])
  await assert.rejects(numericClient(await fixture()).image(), /legacy_only/)
  const empty = await fixture({ numeric: true, names: [] })
  await assert.rejects(numericClient(empty).image(), /email_disabled/)
  assert.equal(empty.sent.length, 0)
  const auth = emailAuth(f.store, f.env)
  await assert.rejects(auth.preflight('email_captcha', {}, f.a.id, f.clock()), /code_unavailable/)
  assert.throws(() => emailAuth(f.store, { ...f.env, DCHAT_EMAIL_METHOD: 'unknown' }), /Unsupported/)
})

test('sender failures are redacted and rate limited, and image requests are bounded', async () => {
  const f = await fixture({ numeric: true, delivery: async email => { throw new Error(email) } })
  const a = numericClient(f)
  await assert.rejects(a.start(), { message: 'code_unavailable' })
  await assert.rejects(a.start(), /email_limit/)
  for (let i = 2; i < 10; i++) await a.image()
  await assert.rejects(a.image(), /rate_limit/)
  f.tick(300_000)
  await a.image()
})

test('link and numeric clients share the existing account ID and friend code after upgrade', async () => {
  const f = await fixture()
  const old = await f.a.start()
  const first = await f.a.login(old.challenge, f.sent[0].link)
  f.tick(60_000)
  f.env.DCHAT_EMAIL_METHOD = 'code'
  const b = numericClient(f, f.b, await f.instance())
  const { challenge } = await b.start()
  const second = await b.finish(challenge)
  assert.equal(second.me.code, first.me.code)
  assert.deepEqual(second.devices.sort(), [f.a.id, f.b.id].sort())
})

test('open registration accepts an unlisted mailbox only after both checks and keeps contacts private', async () => {
  const f = await fixture({ mode: 'open', numeric: true, names: [] })
  const a = numericClient(f)
  const b = numericClient(f, f.b)
  const user = 'new@example.test'
  await assert.rejects(f.a.start(user), /code_required/)
  await assert.rejects(a.call('enroll', { ...f.a.keys, invite: f.invite() }), /email_required/)
  await assert.rejects(a.submit((await a.image()).captcha, '1234', user), /captcha_invalid/)
  assert.equal(f.sent.length, 0)
  const one = await a.start(user)
  await assert.rejects(a.finish(one.challenge, '333333', user), /code_invalid/)
  const first = await a.finish(one.challenge, f.sent[0].code, user)
  const second = await b.start('second@example.test')
  const two = await b.finish(second.challenge, f.sent[1].code, 'second@example.test')
  assert.notEqual(first.me.code, two.me.code)
  assert.deepEqual(two.friends, [])
  assert.deepEqual((await a.call('directory', {})).friends, [])
  assert.throws(() => emailAuth(f.store, { ...f.env, DCHAT_EMAIL_METHOD: 'link' }), /requires email codes/)
  assert.equal(f.calls.length, 0)
})

test('open verification attempts have an independent daily budget shared across replicas', async () => {
  const f = await fixture({ mode: 'open', numeric: true, names: [] })
  const path = 'dchat_control/openLoginRequests'
  const a = numericClient(f)
  const { challenge } = await a.start()
  await a.finish(challenge)
  assert.equal(f.store.inspect().get(path).used, 10)
  await f.store.transaction(async tx => tx.set(path, { day: Math.floor(f.clock() / 86400000), used: 600 }))
  const other = numericClient(f, f.a, await f.instance())
  await assert.rejects(other.image(), /daily_limit/)
  assert.equal((await other.call('directory', {})).me.peer, f.a.id)
  f.tick(86400000)
  await other.image()
  assert.equal(f.store.inspect().get(path).used, 10)
})

test('public trial caps deliveries by installation and across replicas, with separate verification capacity', async () => {
  const f = await fixture({ mode: 'open', numeric: true, trial: true, names: [] })
  const first = numericClient(f)
  const {challenge} = await first.start()
  for (let i=1; i<5; i++) await first.start('n' + i + '@example.test')
  await assert.rejects(first.start('n5@example.test'), /email_limit/)
  const clients = await Promise.all(Array.from({length: 6}, async () => numericClient(f, f.device(), await f.instance())))
  for (let i=5; i<30; i++) await clients[i % 6].start('n' + i + '@example.test')
  await assert.rejects(numericClient(f, f.b).start(bob), /email_limit/)
  assert.equal(f.sent.length, 30)
  await f.store.transaction(async tx => tx.set('dchat_control/openLoginRequests',
    { day: Math.floor(f.clock() / 86400000), used: 600 }))
  const restarted = numericClient(f, f.a, await f.instance())
  await assert.rejects(restarted.image(), /daily_limit/)
  assert.equal((await restarted.finish(challenge)).me.peer, f.a.id)
  f.tick(86400001)
  await restarted.start()
})

test('public trial admits 15 new devices per rolling day, supports 80 accounts and keeps existing logins', async () => {
  const f = await fixture({ mode: 'open', numeric: true, trial: true, names: [] })
  const enter = async (a,email) => a.finish((await a.start(email)).challenge, '012345', email)
  const first = numericClient(f)
  await enter(first, alice)
  for (let n=1; n<80; n++) {
    const c = numericClient(f,f.device())
    if (n % 15 === 0) {
      const before = f.sent.length
      await assert.rejects(c.start(bob), /registration_limit/)
      assert.equal(f.sent.length, before)
      f.tick(86400001)
    }
    await enter(c,'new' + n + '@example.test')
  }
  await assert.rejects(enter(numericClient(f, f.b), bob), /account_limit/)
  assert.equal((await enter(first, alice)).me.peer, f.a.id)
  assert.equal(Object.keys((await f.store.readMembers()).accounts).length, 80)
  f.tick(86400001)
  for (let i=0; i<40; i++) {
    if (i && i % 15 === 0) f.tick(86400001)
    await enter(numericClient(f, f.device()), 'new' + (i+1) + '@example.test')
  }
  assert.equal(Object.keys((await f.store.readMembers()).devices).length, 120)
  await assert.rejects(numericClient(f, f.device()).start(alice), /device_limit/)
  await enter(first, alice)
})

test('expanded limits are opt-in only for open registration', async () => {
  for (const [mode, trial] of [['private',true], ['open',false]]) {
    const f = await fixture({ numeric: true, mode, trial })
    assert.equal(emailAuth(f.store,f.env).publicTrial, false)
  }
})

test('an invitation cannot overflow either end of the public contact list', async () => {
  const f = await fixture({ mode: 'open', numeric: true, trial: true, names: [] })
  const a = numericClient(f)
  const b = numericClient(f, f.b)
  const one = await a.finish((await a.start()).challenge)
  const two = await b.finish((await b.start(bob)).challenge, '012345', bob)
  const path = 'dchat_control/members'
  await f.store.transaction(async tx => {
    const roster = await tx.get(path)
    const owner = roster.devices[f.a.id].account
    const epoch = roster.accounts[owner].epoch
    roster.links = {}
    for (let i=0; i<38; i++) {
      const id = random(32)
      const other = random(16)
      roster.accounts[id] = { epoch: other, code: random(8), name: 'friend', peer: random(32) }
      roster.links[[epoch, other].sort().join('_')] = {
        from: '@' + owner, accepted: true, id: crypto.randomUUID()
      }
    }
    tx.set(path, roster)
  })
  assert.equal((await a.call('directory', {})).friends.length, 38)
  await assert.rejects(a.call('request', { code: two.me.code }), /request_limit/)
  await assert.rejects(b.call('request', { code: one.me.code }), /request_unavailable/)
  assert.equal((await b.call('directory', {})).outgoing.length, 0)
})
