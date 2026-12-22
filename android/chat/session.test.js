import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { deviceIdentity } from './messages.js'
import { createSession, post } from './session.js'
import { memoryStore } from '../../cloud/tests/memory.js'
import { emailAuth, emailId } from '../../cloud/email.js'
import { createMailbox } from '../../cloud/mailbox.js'

const url = 'https://test-only.run.app'

async function fixture() {
  const store = memoryStore()
  const mail = new Map()
  const key = randomBytes(32)
  const accounts = ['one@example.test', 'two@example.test']
  const env = { DCHAT_INVITE_KEY: key.toString('hex'), DCHAT_ACCESS_MODE: 'private',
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
  const dispatch = await createMailbox(store, env.DCHAT_INVITE_KEY, () => time, emailAuth(store, env, provider))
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
    await client.start(url, email)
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
  await assert.rejects(app.start('https://fake.run.app@example.org', accounts[0]))
  await assert.rejects(app.start(url, 'outside@example.test'), { code: 'account_denied' })
  await app.start(url, accounts[0])
  const { link } = mail.get(accounts[0])
  await assert.rejects(app.login('', link.replace('test-auth.', 'other.')), { code: 'email_invalid' })
  app.cancel()
  await assert.rejects(app.login('', link), { code: 'email_expired' })
  assert.equal(map.size, 0)
  await assert.rejects(post('http://localhost', 'directory', {}))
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
