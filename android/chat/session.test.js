import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { deviceIdentity, newId } from './messages.js'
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
  const accounts = ['one@example.test', 'two@example.test', 'three@example.test']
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

test('Android can read a Rust v2 group packet, with strict version, group and sender checks', () => {
  const phone = deviceIdentity(new Uint8Array(32).fill(11))
  const sender = deviceIdentity(new Uint8Array(32).fill(12))
  const at = 1798080000124, group = '22223333-7777-4abc-9def-c011ab001001'
  const msg = {
    id: 'cf6dd687-9f70-4d8c-8074-61d6b8c37232',
    packet: 'ApJU-8LFMF86GBBr6esIjDii8ie-pAmEW-99OytO7F09HaTZXMGEG7xdOQL9AQnBOdKnaplDmEUHVtlBaWs7uLGbxDxiVfWgrVpeG_c623XiWCb_ZzAl0AyDJ6Y8C0rvqMUe8LkfUWU_FdxFGJmOAVUOxHtFVsOeLDIUVjQZUriHqieqJw-q9gOHJCRNEGiCcRuXkC984BqewrsFoOLP9w'
  }
  assert.deepEqual(phone.open(sender.device, msg, at, group), { id: msg.id, text: 'Rust 你好', mine: false, at })
  assert.throws(() => phone.open(sender.device, msg, at))
  assert.throws(() => phone.open(sender.device, msg, at, newId()))
  assert.throws(() => phone.open(sender.device, { ...msg, id: newId() }, at, group))
  assert.throws(() => phone.open(sender.device, sender.seal(phone.device, phone, 'private', at), at, group))
  assert.throws(() => phone.open(sender.device, msg, at + 86400001, group))
  const large = phone.request('group_send', { packets: Array(35).fill({ packet: 'x'.repeat(10923) }) })
  assert.equal(JSON.parse(Buffer.from(large.payload, 'base64url')).packets.length, 35)
})

test('three accounts, four phones, one inbox per device with separate private and group unread', async () => {
  const { phone, signIn, tick } = await fixture()
  const a = phone(), b = phone(), c = phone(), b2 = phone()
  await signIn(a.app, 0, '蓝')
  for (const [index, person] of [b, c].entries()) {
    const target = await signIn(person.app, index + 1, index ? '白' : '青')
    const pending = await a.app.call('request', { code: target.me.code })
    await person.app.call('accept', { peer: a.app.device, id: pending.outgoing[0].id })
  }
  tick()
  await signIn(b2.app, 1)
  const peers = [b.app.device, c.app.device]
  const created = await a.app.call('group_create', { name: '三人行', peers })
  const { group } = created
  assert.equal(created.groups[0].id, group)
  assert.equal(created.groups[0].owner, true)
  for (const client of [b, b2, c]) {
    const current = await client.app.call('directory')
    assert.equal(current.groups[0].members.length, 3)
    assert.equal(current.groups[0].owner, false)
  }
  const sent = await a.app.sendGroup(group, '四台设备')
  const direct = await a.app.send(b.app.device, '只发给青的手机')
  const another = await c.app.sendGroup(group, '不是好友也能在群里交流')
  const { items } = await b.app.inbox()
  assert.deepEqual(items.map(x => x.id).sort(), [sent.id, direct.id, another.id].sort())
  assert.equal(items.find(x => x.id === another.id).sender, '白')
  assert.equal(items.find(x => x.id === direct.id).link, created.friends.find(x => x.peer === b.app.device).id)
  assert.deepEqual((await b.app.inbox()).items, [])
  assert.deepEqual((await b2.app.inbox()).items.map(x => x.id).sort(), [sent.id, another.id].sort())
  assert.deepEqual((await c.app.inbox()).items.map(x => x.id), [sent.id])
  assert.deepEqual((await a.app.inbox()).items.map(x => x.id), [another.id])
  const raw = JSON.stringify([...b.map.values()])
  assert(!raw.includes(direct.text) && !raw.includes(sent.text) && !raw.includes(another.text))
  const restored = b.restore()
  await restored.call('directory')
  assert.deepEqual(restored.restoreUnread(), items)
  assert.deepEqual(restored.restoreUnread(), [])
  restored.markRead({ group })
  const next = b.restore()
  await next.call('directory')
  assert.deepEqual(next.restoreUnread().map(x => x.id), [direct.id])
  next.markRead({ id: items.find(x => x.id === direct.id).link, peer: a.app.device })
  assert(![...b.map.keys()].some(key => key.startsWith('deepchat-unread-')))
  assert(!JSON.stringify([...b.map.values()]).includes(direct.id))
  await c.app.call('group_leave', { group })
  assert.deepEqual([...c.map.values()], [url])
  await assert.rejects(c.app.sendGroup(group, 'no'), { code: 'not_member' })
  await assert.rejects(a.app.sendGroup(group, '先刷新'), { code: 'group_changed' })
  const reduced = await a.app.call('directory')
  assert.equal(reduced.groups[0].members.length, 2)
  await a.app.call('group_leave', { group })
  assert.equal((await b2.app.call('directory')).groups.length, 0)
  assert.deepEqual([...b2.map.values()], [url])
})

function inboxFixture() {
  const identity = deviceIdentity(randomBytes(32))
  const friend = deviceIdentity(randomBytes(32))
  const other = deviceIdentity(randomBytes(32))
  const messages = [], acked = [], sent = [], storage = new Map()
  const group = newId(), link = newId()
  const person = (who, name) => ({ peer: who.device, devices: [who.device], name })
  const directory = {
    me: { peer: identity.device, name: '测试', code: 'a'.repeat(16) },
    friends: [{ ...person(friend, '好友'), id: link }], incoming: [], outgoing: [],
    devices: [identity.device],
    groups: [{ id: group, owner: false, name: '测试群', members: [person(identity, '我'), person(friend, '好友')] }]
  }
  const keys = [{ peer: friend.device, box: friend.box, keySig: friend.keySig }]
  const restore = () => createSession(identity, {
    getItem: k => storage.get(k) ?? (k === 'deepchat-friend-mailbox-v1' ? url : null),
    setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k)
  }, async (_, action, request) => {
    const body = JSON.parse(Buffer.from(request.payload, 'base64url'))
    if (action === 'directory') return directory
    if (action === 'inbox') return { messages }
    if (action === 'inbox_ack') { acked.push(...body.receipts); throw new Error('lost ACK') }
    if (action === 'group_keys') return { keys }
    if (action === 'group_send') sent.push(body)
    return {}
  })
  const direct = () => ({ receipt: newId(), peer: friend.device, link, ...friend.seal(identity.device, identity, '你好') })
  return { app: restore(), restore, friend, other, identity, keys, messages, acked, sent, directory, group, link, direct, storage }
}

test('untrusted routes, invalid packets, replays and unexpected recipients never produce extra messages', async () => {
  const { app, friend, other, identity, keys, messages, acked, sent, group, direct, storage } = inboxFixture()
  await app.call('directory')
  const one = direct()
  const groupMessage = { receipt: newId(), peer: friend.device, group,
    ...friend.seal(identity.device, identity, '测试', Date.now(), group) }
  messages.push(one, one, { ...direct(), link: newId() }, { ...direct(), group },
    { ...direct(), peer: other.device }, { ...direct(), packet: 'corrupted' },
    { ...groupMessage, group: newId() }, { ...direct(), link: undefined, group }, groupMessage)
  const batch = await app.inbox()
  assert.deepEqual(batch.items.map(item => item.id), [one.id, groupMessage.id])
  assert.equal(batch.skipped, 2)
  const receipts = [one.receipt, messages[5].receipt, messages[7].receipt, groupMessage.receipt]
  assert.deepEqual(acked, receipts)
  app.markRead({ group })
  assert.deepEqual((await app.inbox()).items, [])
  assert.deepEqual(acked, receipts.concat(receipts))
  keys.splice(0, 1, { peer: other.device, box: other.box, keySig: other.keySig })
  await assert.rejects(app.sendGroup(group, 'no'), { code: 'group_changed' })
  keys[0].peer = friend.device
  await assert.rejects(app.sendGroup(group, 'no'))
  assert.deepEqual(sent, [])
  await app.logout()
  assert.equal(storage.size, 0)
})

test('a full unread cache leaves undelivered receipts on the server until a conversation is read', async () => {
  const { app, messages, acked, direct, link, friend } = inboxFixture()
  await app.call('directory')
  for (let i = 0; i < 10; i++) {
    messages.splice(0, 10, ...Array.from({ length: 10 }, direct))
    assert.equal((await app.inbox()).items.length, 10)
  }
  messages.splice(0, 10, direct())
  assert.equal((await app.inbox()).full, true)
  assert.equal(acked.length, 100)
  app.markRead({ id: link, peer: friend.device })
  assert.equal((await app.inbox()).items.length, 1)
  assert.equal(acked.length, 101)
})

test('directories reject duplicate members, missing self, malformed owners and invalid group IDs', async () => {
  for (const change of [
    group => group.members.push(group.members[0]),
    group => { group.members = group.members.slice(1) },
    group => { group.owner = 1 }, group => { group.id = 'bad' }
  ]) {
    const { app, directory } = inboxFixture()
    change(directory.groups[0])
    await assert.rejects(app.call('directory'), { code: 'bad_response' })
  }
})

test('corrupt and expired packets in a full first page are retired without acknowledging unknown routes', async () => {
  const { app, messages, acked, direct, friend, identity } = inboxFixture()
  await app.call('directory')
  for (let i = 0; i < 10; i++) {
    const packet = i % 2 ? friend.seal(identity.device, identity, '过期', Date.now() - 86401000) : { packet: 'bad' }
    messages.push({ ...direct(), ...packet })
  }
  const batch = await app.inbox()
  assert.equal(batch.skipped, 10)
  assert.deepEqual(batch.items, [])
  assert.deepEqual(acked, messages.map(m => m.receipt))
  const valid = direct()
  messages.splice(0, 10, valid, { ...direct(), packet: 'bad', link: newId() })
  assert.equal((await app.inbox()).items[0].id, valid.id)
  assert.equal(acked.length, 11)
  assert.equal(acked.at(-1), valid.receipt)
})

test('read IDs survive lost ACK and restart, with sender and conversation isolation', async () => {
  const { app, restore, friend, other, identity, group, direct, messages, acked, directory, storage } = inboxFixture()
  directory.groups[0].members.push({ peer: other.device, devices: [other.device], name: '另一人' })
  await app.call('directory')
  const original = direct()
  const groupPacket = from => ({ group, receipt: newId(), peer: from.device,
    ...from.seal(identity.device, identity, '同号不同会话', Date.now(), group, original.id) })
  messages.push(groupPacket(friend))
  assert.equal((await app.inbox()).items.length, 1)
  app.markRead({ group })
  assert(!JSON.stringify([...storage.values()]).includes(original.id))
  const next = restore()
  await next.call('directory')
  assert.deepEqual(next.restoreUnread(), [])
  messages.push(groupPacket(other), original)
  const batch = await next.inbox()
  assert.deepEqual(batch.items.map(m => m.peer), [other.device, friend.device])
  assert.equal(acked.length, 4)
  next.markRead({ group })
  next.markRead({ id: original.link, peer: friend.device })
  const again = restore()
  await again.call('directory')
  assert.deepEqual((await again.inbox()).items, [])
  assert.equal(acked.length, 7)
  await again.logout()
  assert.equal(storage.size, 0)
})

test('cached group packets from a departed member survive, new ones do not, and leaving clears them', async () => {
  const { app, restore, friend, other, identity, group, messages, acked, directory } = inboxFixture()
  directory.groups[0].members.push({ peer: other.device, devices: [other.device], name: '另一人' })
  const message = () => ({ group, receipt: newId(), peer: friend.device,
    ...friend.seal(identity.device, identity, '此前发言', Date.now(), group) })
  messages.push(message())
  await app.call('directory')
  assert.equal((await app.inbox()).items.length, 1)
  directory.groups[0].members.splice(1, 1)
  await app.call('directory')
  const next = restore()
  await next.call('directory')
  const cached = next.restoreUnread()
  assert.equal(cached[0].id, messages[0].id)
  assert.equal(cached[0].sender, '已退出群的成员')
  messages.push(message())
  assert.deepEqual((await next.inbox()).items, [])
  assert.equal(acked.length, 1)
  directory.groups = []
  await next.call('directory')
  const after = restore()
  await after.call('directory')
  assert.deepEqual(after.restoreUnread(), [])
})

test('unavailable storage and failed directory refresh do not acknowledge pending messages', async () => {
  const { app, storage, messages, direct, acked } = inboxFixture()
  await app.call('directory')
  messages.push(direct(), { ...direct(), link: newId() })
  await assert.rejects(app.inbox(async () => { throw new Error('offline') }), /offline/)
  assert.deepEqual(acked, [])
  storage.set = () => { throw new Error('storage quota') }
  await assert.rejects(app.inbox(), { code: 'storage_full' })
  assert.deepEqual(acked, [])
  delete storage.set
  assert.equal((await app.inbox()).items.length, 1)
  assert.deepEqual(acked, [messages[0].receipt])
})
