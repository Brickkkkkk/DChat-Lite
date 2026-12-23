import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { deviceIdentity } from './messages.js'
import { createSession, mailboxAddress, post } from './session.js'
import { memoryStore } from '../../cloud/tests/memory.js'
import { emailAuth, emailId } from '../../cloud/email.js'
import { createMailbox } from '../../cloud/mailbox.js'
import { captchaImage } from '../../cloud/captcha.js'

const url = 'https://test-only.run.app'

test('bundled and manually selected services use only a Cloud Run HTTPS origin', () => {
  assert.equal(mailboxAddress(url + '/'), url)
  assert.equal(mailboxAddress('https://example-123.asia-northeast1.run.app'), 'https://example-123.asia-northeast1.run.app')
  for (const invalid of ['', 'http://test-only.run.app', 'https://run.app', 'https://-bad.run.app',
    'https://creds@example.run.app', 'https://example.run.app:443', 'https://example.run.app.example.org',
    url + '/v1', url + '//', url + '?token=foo', url + '#fragment', url + '\\other.run.app']) {
    assert.throws(() => mailboxAddress(invalid))
  }
})

async function fixture(method = 'link') {
  const store = memoryStore()
  const mail = new Map()
  const key = randomBytes(32)
  const accounts = ['one@example.test', 'two@example.test']
  const env = { DCHAT_INVITE_KEY: key.toString('hex'), DCHAT_ACCESS_MODE: 'private', DCHAT_EMAIL_METHOD: method,
    DCHAT_FIREBASE_PROJECT: 'test-auth', DCHAT_FIREBASE_API_KEY: randomBytes(20).toString('hex'),
    DCHAT_PRIVATE_IDS: accounts.map(s => emailId(key, s)).join(':') }
  const provider = async (_, action, body) => {
    if (action === 'sendOobCode') {
      const code = randomBytes(24).toString('hex')
      const link = 'https://test-auth.firebaseapp.com/__/auth/action?' +
        new URLSearchParams({ mode: 'signIn', oobCode: code, continueUrl: body.continueUrl })
      mail.set(body.email, { link, code })
      return {}
    }
    if (action === 'signInWithEmailLink') {
      assert.equal(body.oobCode, mail.get(body.email).code)
      return { idToken: body.email, localId: 'account-' + body.email, email: body.email }
    }
    assert.equal(action, 'lookup')
    return { users: [{ email: body.idToken, localId: 'account-' + body.idToken, emailVerified: true }] }
  }
  let time = Date.now()
  const auth = emailAuth(store, env, provider, {
    digits: size => size === 4 ? '0123' : '001234',
    sendCode: async (email, code) => mail.set(email, { code })
  })
  const dispatch = await createMailbox(store, env.DCHAT_INVITE_KEY, () => time, auth)
  function phone() {
    const map = new Map()
    const identity = deviceIdentity(randomBytes(32))
    const restore = () => createSession(identity, {
      getItem: k => map.get(k), setItem: (k, v) => map.set(k, v), removeItem: k => map.delete(k)
    }, async (address, action, request) => {
      assert.equal(address, url)
      try { return await dispatch(action, request) }
      catch (err) { err.code = err.message; throw err }
    })
    return { app: restore(), map, restore }
  }
  async function signIn(client, index, name = '') {
    const email = accounts[index]
    await client.startLink(url, email)
    return client.login(name, mail.get(email).link)
  }
  return { phone, signIn, accounts, mail, tick: () => { time += 61000 } }
}

test('phone registration, same-account login, independent keys, private delivery and device revocation', async () => {
  const { phone, signIn, tick } = await fixture()
  const a = phone(), b = phone(), second = phone()
  const one = await signIn(a.app, 0, '一')
  const two = await signIn(b.app, 1, '二')
  assert.deepEqual([...a.map.values()], [url])
  const pending = await a.app.call('request', { code: two.me.code })
  const id = pending.outgoing[0].id
  await b.app.call('accept', { peer: a.app.device, id })
  tick()
  const synced = await signIn(second.app, 0)
  assert.equal(synced.me.code, one.me.code)
  assert.equal(synced.me.name, '一')
  assert.equal(synced.friends[0].id, id)
  assert.equal(synced.devices.length, 2)
  const back = a.restore()
  const saved = await back.call('directory')
  assert.deepEqual(saved.devices, synced.devices)
  assert.deepEqual((await b.app.call('directory')).friends[0].devices, synced.devices)
  const text = '来自安卓 🔹'.repeat(12)
  const sent = await b.app.send(second.app.device, text)
  assert.deepEqual(await back.poll(b.app.device), [])
  assert.deepEqual(await second.app.poll(b.app.device), [{ ...sent, mine: false }])
  assert.deepEqual(await second.app.poll(b.app.device), [])
  await back.call('revoke', { peer: second.app.device })
  await assert.rejects(second.app.call('directory'), { code: 'not_enrolled' })
  assert.equal(second.app.url, '')
  await assert.rejects(b.app.send(second.app.device, 'unavailable'))
  const refreshed = await b.app.call('directory')
  assert.deepEqual(refreshed.friends[0].devices, [a.app.device])
  await back.logout()
  assert.equal(back.url, '')
  assert.deepEqual((await b.app.call('directory')).friends[0].devices, [])
})

test('bad host, empty allowlist entry, session cancellation and bad links never authorize login', async () => {
  const { phone, accounts, mail } = await fixture()
  const { app, map } = phone()
  await assert.rejects(app.startLink('https://fake.run.app@example.org', accounts[0]))
  await assert.rejects(app.startLink(url, 'outside@example.test'), { code: 'account_denied' })
  await app.startLink(url, accounts[0])
  const { link } = mail.get(accounts[0])
  await assert.rejects(app.login('', link.replace('test-auth.', 'other.')), { code: 'email_invalid' })
  app.cancel()
  await assert.rejects(app.login('', link), { code: 'email_expired' })
  assert.equal(map.size, 0)
  await assert.rejects(post('http://localhost', 'directory', {}))
})

test('signed Android requests register without a nickname and log in another phone through the code service', async () => {
  const { phone, accounts, tick, mail } = await fixture('code')
  const first = phone().app, second = phone().app
  const [email] = accounts
  await assert.rejects(first.startLink(url, email), { code: 'code_required' })
  assert.match(await first.captcha(url), /^data:image\/png;base64,iVBOR/)
  await assert.rejects(first.startCode(url, email, '0124'), { code: 'captcha_invalid' })
  assert.equal(mail.size, 0)
  await first.captcha(url)
  await first.startCode(url, email, '0123')
  assert.equal(mail.get(email).code, '001234')
  await assert.rejects(first.login('', '111111'), { code: 'code_invalid' })
  const registered = await first.login('', mail.get(email).code)
  await first.call('profile', { name: '小蓝' })
  tick()
  await second.captcha(url)
  await second.startCode(url, email, '0123')
  const synced = await second.login('', mail.get(email).code)
  assert.equal(synced.me.name, '小蓝')
  assert.equal(synced.me.code, registered.me.code)
  assert.equal(synced.devices.length, 2)
})

const email = 'test@example.test'
const image = captchaImage('0123')
const captcha = 'c'.repeat(32)
const challenge = 'a'.repeat(32)
function codePhone(overrides = {}) {
  const storage = new Map(), calls = []
  const identity = deviceIdentity(randomBytes(32))
  const handlers = {
    email_captcha: () => ({ image, captcha }),
    email_start: () => ({ method: 'code', challenge }),
    email_login: body => {
      if (body.code !== '001234') throw Object.assign(new Error(), { code: 'code_invalid' })
      return { me: { peer: identity.device, name: '新朋友', code: 'a'.repeat(16) },
        devices: [identity.device], friends: [], incoming: [], outgoing: [] }
    },
    ...overrides
  }
  const app = createSession(identity, {
    getItem: k => storage.get(k), setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k)
  }, async (host, action, request) => {
    assert.equal(host, url)
    assert.equal(request.device, identity.device)
    const body = JSON.parse(Buffer.from(request.payload, 'base64url').toString('utf8'))
    calls.push({ action, body })
    return handlers[action](body)
  })
  return { app, storage, calls, identity }
}

test('code flow requests only a PNG before proof, preserves leading zeros and permits OTP retries', async () => {
  const { app, storage, calls, identity } = codePhone()
  assert.equal(calls.length, 0)
  await assert.rejects(app.captcha('https://wrong.test'))
  await assert.rejects(app.startCode(url, email, '0123'), { code: 'captcha_expired' })
  assert.equal(await app.captcha(url + '/'), 'data:image/png;base64,' + image)
  await assert.rejects(app.startCode('https://else.run.app', email, '0123'), { code: 'captcha_expired' })
  await assert.rejects(app.startCode(url, email, '123'), { code: 'captcha_invalid' })
  const invite = 'dchat-invite-v1.' + Buffer.from(JSON.stringify({ url, token: 'test-token' })).toString('base64url')
  await app.startCode(url, email, '0123', invite)
  assert.deepEqual(calls, [
    { action: 'email_captcha', body: {} },
    { action: 'email_start', body: { email, captcha, answer: '0123', invite: 'test-token' } }
  ])
  await assert.rejects(app.login('', '1234'), { code: 'code_invalid' })
  await assert.rejects(app.login('', 'https://test.firebaseapp.com/__/auth/action?bad'), { code: 'code_invalid' })
  assert.equal(calls.length, 2)
  await assert.rejects(app.login('', '118811'), { code: 'code_invalid' })
  assert.equal(storage.size, 0)
  const result = await app.login('', '001234')
  assert.equal(result.me.name, '新朋友')
  const { box, keySig } = identity
  assert.deepEqual(calls.at(-1), { action: 'email_login', body: { email, challenge, code: '001234', box, keySig } })
  assert.deepEqual([...storage.values()], [url])
  await assert.rejects(app.login('', '001234'), { code: 'email_expired' })
  await assert.rejects(app.captcha(url), { code: 'device_conflict' })
})

test('a used puzzle cannot be replayed and a locked code cannot be retried', async () => {
  let valid = false
  const { app, calls } = codePhone({
    email_start() {
      if (!valid) throw Object.assign(new Error(), { code: 'captcha_invalid' })
      return { method: 'code', challenge }
    },
    email_login() { throw Object.assign(new Error(), { code: 'code_locked' }) }
  })
  await app.captcha(url)
  await assert.rejects(app.startCode(url, email, '4444'), { code: 'captcha_invalid' })
  valid = true
  await assert.rejects(app.startCode(url, email, '0123'), { code: 'captcha_expired' })
  await app.captcha(url)
  await app.startCode(url, email, '0123')
  await assert.rejects(app.login('', '000000'), { code: 'code_locked' })
  await assert.rejects(app.login('', '001234'), { code: 'email_expired' })
  assert.equal(calls.length, 5)
})

test('a missing contact list fails login without saving a false empty account', async () => {
  const { app, storage } = codePhone({
    email_login: () => ({
      me: { peer: app.device, name: '测试', code: 'a'.repeat(16) },
      devices: [app.device], incoming: [], outgoing: []
    })
  })
  await app.captcha(url)
  await app.startCode(url, email, '0123')
  await assert.rejects(app.login('', '001234'), { code: 'bad_response' })
  assert.equal(app.url, '')
  assert.equal(storage.size, 0)
})

test('a malformed captcha, cancellation or unexpected legacy response does not start a login', async () => {
  for (const invalid of ['https://test-only.run.app/image.png', 'data:image/png;base64,' + image, image.slice(0, 16)]) {
    const { app } = codePhone({ email_captcha: () => ({ captcha, image: invalid }) })
    await assert.rejects(app.captcha(url), { code: 'bad_response' })
    await assert.rejects(app.startCode(url, email, '0123'), { code: 'captcha_expired' })
  }
  const { app, storage } = codePhone({ email_start: () => ({ challenge }) })
  const pending = app.captcha(url)
  app.cancel()
  await assert.rejects(pending, { code: 'captcha_expired' })
  await app.captcha(url)
  await assert.rejects(app.startCode(url, email, '0123'), { code: 'legacy_only' })
  await assert.rejects(app.login('', '001234'), { code: 'email_expired' })
  assert.equal(storage.size, 0)
})

test('a puzzle expires after two minutes and a verification code after five minutes', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { app, calls } = codePhone()
  await app.captcha(url)
  t.mock.timers.tick(120000)
  await assert.rejects(app.startCode(url, email, '0123'), { code: 'captcha_expired' })
  await app.captcha(url)
  await app.startCode(url, email, '0123')
  t.mock.timers.tick(300000)
  await assert.rejects(app.login('', '001234'), { code: 'email_expired' })
  assert.equal(calls.length, 3)
})

test('a phone rejects a different sender, recipient, or corrupted packet', () => {
  const [one, two, other] = Array.from({ length: 3 }, () => deviceIdentity(randomBytes(32)))
  const max = '蓝'.repeat(2000)
  const msg = one.seal(two.device, two, max)
  assert.equal(two.open(one.device, msg).text, max)
  assert.throws(() => two.open(other.device, msg))
  assert.throws(() => other.open(one.device, msg))
  assert.throws(() => one.seal(other.device, two, 'no'))
  assert.throws(() => two.open(one.device, { ...msg, packet: msg.packet.slice(0, -2) }))
})
