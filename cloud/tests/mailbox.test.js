import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { createMailbox } from '../mailbox.js'
import { mailboxServer } from '../http.js'
import { memoryStore } from './memory.js'

const random = size => randomBytes(size).toString('hex')
const packet = (size = 48) => randomBytes(size).toString('base64url')

async function fixture(store = memoryStore(), auth = null) {
  let now = Date.now()
  const secret = random(32)
  const clock = () => now
  let dispatch = await createMailbox(store, secret, clock, auth)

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
      dispatch = await createMailbox(store, secret, clock, auth)
    }
  }
}

test('no account creation without a fresh invitation and proof of both keys', async () => {
  const { a, b, invite, store, dispatch, tick } = await fixture()
  await assert.rejects(a.run('poll', { peer: b.id }), /not_enrolled/)
  const token = invite()
  await assert.rejects(a.enroll(token.slice(0, -64) + random(32)), /invalid_invite/)
  await assert.rejects(a.enroll(invite(-1)), /invalid_invite/)
  await assert.rejects(a.enroll(invite(601)), /invalid_invite/)
  await assert.rejects(a.run('enroll', { box: b.box, keySig: b.keySig, invite: token }), /invalid_signature/)
  const req = a.request('enroll', { box: a.box, keySig: a.keySig, invite: token })
  await assert.rejects(dispatch('leave', req), /invalid_signature/)
  await assert.rejects(dispatch('enroll', { ...req, device: b.id }), /invalid_signature/)
  tick(121_000)
  await assert.rejects(dispatch('enroll', req), /stale_request/)
  assert.equal(store.inspect().size, 0)
  await a.enroll(token)
  await assert.rejects(b.enroll(token), /invite_used/)
  await assert.rejects(b.run('key', { peer: a.id }), /not_enrolled/)
  assert.deepEqual(await a.run('poll', { peer: b.id }), { messages: [] })
  await assert.rejects(a.run('key', { peer: b.id }), /peer_not_enrolled/)
})

test('one-shot invitations, rolling admission window and total device cap are atomic', async () => {
  const { device, invite, store, tick, restart } = await fixture()
  const token = invite()
  const pair = await Promise.allSettled([device().enroll(token), device().register('One', token)])
  assert.equal(pair.filter(x => x.status === 'fulfilled').length, 1)
  const batch = async count => Promise.allSettled(Array.from({ length: count },
    (_, i) => i % 2 ? device().register('测试') : device().enroll()))
  const burst = await batch(21)
  assert.equal(burst.filter(x => x.reason?.message === 'registration_limit').length, 17)
  assert.equal(Object.keys((await store.readMembers()).devices).length, 5)
  assert.equal(store.inspect().get('dchat_control/requests').used, 100)
  await restart()
  tick(86_399_999)
  await assert.rejects(device().enroll(), /registration_limit/)
  tick(1)
  await batch(5)
  tick(86_400_000)
  await batch(5)
  tick(86_400_000)
  const results = await batch(7)
  assert.equal(results.filter(x => x.reason?.message === 'device_limit').length, 2)
  assert.equal(Object.keys((await store.readMembers()).devices).length, 20)
})

test('registration requires an invitation, validates display names and shares quotas with legacy enrollments', async () => {
  const { a, b, c, device, store, invite, restart } = await fixture()
  const token = invite()
  await assert.rejects(a.register('A', token.slice(0, -64) + random(32)), /invalid_invite/)
  await assert.rejects(a.register('A', invite(-1)), /invalid_invite/)
  await assert.rejects(a.run('profile', { name: 'A' }), /not_enrolled/)
  for (const value of ['', '   ', null, 7, {}, '\u200b', 'a\u202eb', 'a\n', '\ud800', 'a'.repeat(21)]) {
    await assert.rejects(a.register(value, token), /invalid_name/)
  }
  assert.equal(store.inspect().size, 0)
  const data = await a.register('  阿青  ', token)
  assert.match(data.me.code, /^[a-f0-9]{16}$/)
  assert.deepEqual(data, {
    me: { peer: a.id, name: '阿青', code: data.me.code }, friends: [], incoming: [], outgoing: []
  })
  await assert.rejects(b.register('B', token), /invite_used/)
  const name = '🐙'.repeat(20)
  assert.deepEqual((await a.run('profile', { name })).me, { ...data.me, name })
  await assert.rejects(a.run('profile', { name, code: random(8) }), /bad_request/)
  await assert.rejects(a.run('directory', { peer: b.id }), /bad_request/)
  await assert.rejects(a.run('request', { code: a.id }), /invalid_code/)
  await assert.rejects(a.run('request', { code: data.me.code }), /request_unavailable/)
  await a.enroll()
  assert.equal((await a.run('directory')).me.code, data.me.code)
  await Promise.all([b.enroll(), c.enroll(), device().enroll(), device().enroll()])
  await c.run('leave')
  await restart()
  await assert.rejects(c.enroll(), /registration_limit/)
  await assert.rejects(c.register('C'), /registration_limit/)
})

async function friendship({ a, b, c, tick, restart }) {
  await a.enroll()
  await b.enroll()
  const empty = { me: null, friends: [], incoming: [], outgoing: [] }
  assert.deepEqual(await a.run('directory'), empty)
  const payload = { id: randomUUID(), packet: packet() }
  await a.run('send', { peer: b.id, ...payload })
  const { me: alice } = await a.run('profile', { name: 'Alice' })
  const untrusted = async () => {
    await assert.rejects(a.run('key', { peer: b.id }), /not_friends/)
    await assert.rejects(b.run('key', { peer: a.id }), /not_friends/)
    await assert.rejects(a.run('send', { peer: b.id, ...payload }), /not_friends/)
    await assert.rejects(b.run('ack', { peer: a.id, ids: [payload.id] }), /not_friends/)
    await assert.rejects(b.run('poll', { peer: a.id }), /not_friends/)
  }
  await untrusted()
  await assert.rejects(b.run('request', { code: alice.code }), /profile_required/)
  const { me: bob } = await b.run('profile', { name: 'Bob' })
  const third = await c.register('Charlie')
  const add = () => a.run('request', { code: bob.code })
  const requests = await Promise.allSettled([add(), add()])
  assert.equal(requests.filter(x => x.reason?.message === 'request_pending').length, 1)
  const first = requests.find(x => x.status === 'fulfilled').value
  const { id } = first.outgoing[0]
  assert.deepEqual(first.outgoing, [{ id, peer: b.id, name: 'Bob' }])
  assert.deepEqual((await b.run('directory')).incoming, [{ id, peer: a.id, name: 'Alice' }])
  await assert.rejects(b.run('request', { code: alice.code }), /request_pending/)
  await untrusted()
  await assert.rejects(a.run('accept', { peer: b.id, id }), /request_changed/)
  await assert.rejects(a.run('decline', { peer: b.id, id }), /request_changed/)
  await assert.rejects(b.run('cancel', { peer: a.id, id }), /request_changed/)
  await assert.rejects(b.run('remove', { peer: a.id, id }), /request_changed/)
  await assert.rejects(c.run('accept', { peer: a.id, id }), /request_changed/)
  await assert.rejects(b.run('accept', { peer: a.id, id: randomUUID() }), /request_changed/)
  await assert.rejects(b.run('accept', { peer: a.id, id: '../x' }), /bad_request/)
  await restart()
  const accepted = await b.run('accept', { peer: a.id, id })
  assert.deepEqual(accepted, { ...empty, me: bob, friends: [{ id, peer: a.id, name: 'Alice' }] })
  assert.deepEqual((await a.run('directory')).friends, [{ id, peer: b.id, name: 'Bob' }])
  assert.deepEqual(await c.run('directory'), third)
  await assert.rejects(c.run('key', { peer: a.id }), /not_friends/)
  await assert.rejects(add(), /already_friends/)
  await assert.rejects(a.run('cancel', { peer: b.id, id }), /request_changed/)
  assert.deepEqual(await a.run('key', { peer: b.id }), { box: b.box, keySig: b.keySig })
  const poll = () => b.run('poll', { peer: a.id })
  assert.deepEqual((await poll()).messages, []) // No legacy inbox inherited.
  await a.run('send', { peer: b.id, ...payload })
  assert.deepEqual((await poll()).messages, [payload])
  await b.run('remove', { peer: a.id, id })
  await untrusted()
  await assert.rejects(add(), /request_unavailable/)
  tick(3_600_000)
  await b.run('leave')
  await b.register('Bob')
  await assert.rejects(b.run('request', { code: alice.code }), /request_unavailable/)
  tick(86_400_000)
  const [next] = (await b.run('request', { code: alice.code })).outgoing
  await a.run('accept', { peer: b.id, id: next.id })
  await assert.rejects(a.run('remove', { peer: b.id, id }), /request_changed/)
  assert.deepEqual((await poll()).messages, [])
}

test('only an accepted friendship exposes the key and its own inbox',
  async () => friendship(await fixture()))

async function cancellation({ a, b, dispatch, restart, tick }) {
  const { me: alice } = await a.register('A')
  const { me: bob } = await b.register('B')
  const body = { code: bob.code }
  const raw = a.request('request', body)
  const [first] = (await dispatch('request', raw)).outgoing
  const cancel = a.request('cancel', { peer: b.id, id: first.id })
  await dispatch('cancel', cancel)
  await restart()
  await assert.rejects(dispatch('request', raw), /replay/)
  await assert.rejects(dispatch('cancel', cancel), /replay/)
  await assert.rejects(a.run('request', body), /request_unavailable/)
  tick(300_000)
  const [second] = (await a.run('request', body)).outgoing
  assert.notEqual(second.id, first.id)
  await assert.rejects(b.run('accept', { peer: a.id, id: first.id }), /request_changed/)
  await b.run('decline', { peer: a.id, id: second.id })
  await restart()
  tick(86_399_999)
  await assert.rejects(a.run('request', body), /request_unavailable/)
  tick(1)
  await a.run('request', body)
  await a.run('leave')
  const { me } = await a.register('A again')
  assert.notEqual(me.code, alice.code)
  assert.deepEqual((await b.run('directory')).incoming, [])
  await assert.rejects(b.run('request', { code: alice.code }), /request_unavailable/)
}

test('requests survive restarts, cannot be replayed and are purged on leave',
  async () => cancellation(await fixture()))

test('per-account lookup failures and pending request caps survive restarts', async () => {
  const { a, b, c, device, restart, tick } = await fixture()
  const { me } = await a.register('A')
  const peers = [b, c, device(), device(), device()]
  tick(86_400_000)
  const codes = []
  for (const p of peers) codes.push((await p.register('B')).me.code)
  for (let i = 0; i < 8; i++) {
    await assert.rejects(a.run('request', { code: random(8) }), /request_unavailable/)
  }
  await restart()
  await assert.rejects(a.run('request', { code: codes[0] }), /request_limit/)
  tick(86_400_000)
  for (const code of codes.slice(0, 4)) await a.run('request', { code })
  await assert.rejects(a.run('request', { code: codes[4] }), /request_limit/)
  for (const p of peers.slice(0, 4)) await p.run('request', { code: codes[4] })
  await assert.rejects(device().run('directory'), /not_enrolled/)
  const extra = device()
  await extra.register('C')
  await assert.rejects(extra.run('request', { code: codes[4] }), /request_unavailable/)
  assert.equal((await peers[4].run('directory')).incoming.length, 4)
  assert.equal((await a.run('directory')).me.code, me.code)
})

async function delivery(f) {
  const { a, b, c, tick, restart } = f
  await a.enroll()
  await b.enroll()
  await c.enroll()
  assert.deepEqual(await a.run('key', { peer: b.id }), { box: b.box, keySig: b.keySig })
  const payload = { id: randomUUID(), packet: packet(8192) }
  const send = () => a.run('send', { peer: b.id, ...payload })
  const poll = () => b.run('poll', { peer: a.id })
  const ack = () => b.run('ack', { peer: a.id, ids: [payload.id] })
  await send()
  await restart()
  await send()
  assert.deepEqual(await c.run('poll', { peer: a.id }), { messages: [] })
  assert.deepEqual(await a.run('poll', { peer: b.id }), { messages: [] })
  await c.run('ack', { peer: a.id, ids: [payload.id] })
  assert.deepEqual(await poll(), { messages: [payload] })
  await ack()
  await ack()
  await send()
  assert.deepEqual(await poll(), { messages: [] })
  if (f.store.inspect) {
    assert.equal([...f.store.inspect().values()].filter(entry => entry.packet).length, 0)
    assert.equal(f.store.inspect().get('dchat_control/sends').total, 1)
  }
  await a.run('send', { peer: b.id, id: randomUUID(), packet: packet() })
  tick(86_399_999)
  assert.equal((await poll()).messages.length, 1)
  tick(1)
  assert.deepEqual(await poll(), { messages: [] })
}

test('private delivery, retry/dedup, ack removal, 24h deadline independent of TTL cleanup',
  async () => delivery(await fixture()))

test('signed replay, unknown properties, malformed and oversized packets rejected', async () => {
  const { a, b, dispatch } = await fixture()
  await a.enroll()
  await b.enroll()
  const poll = a.request('poll', { peer: b.id })
  await dispatch('poll', poll)
  await assert.rejects(dispatch('poll', poll), /replay/)
  const data = { peer: b.id, id: randomUUID(), packet: packet() }
  for (const change of [
    { id: '../path' }, { peer: a.id }, { packet: packet(8193) },
    { packet: '' }, { packet: 'not valid encoding' }, { text: 'plaintext' }
  ]) {
    await assert.rejects(a.run('send', { ...data, ...change }), /bad_request/)
  }
  await assert.rejects(a.run('ack', { peer: b.id, ids: [data.id, data.id] }), /bad_request/)
})

test('bounded oldest-first batches, revocation and re-enrollment isolate old messages', async () => {
  const { a, b, tick, dispatch, restart } = await fixture()
  await a.enroll()
  await b.enroll()
  const ids = Array.from({ length: 11 }, () => randomUUID())
  for (const id of ids) {
    await a.run('send', { peer: b.id, id, packet: packet() })
    tick(2)
  }
  const poll = () => b.run('poll', { peer: a.id })
  assert.deepEqual((await poll()).messages.map(m => m.id), ids.slice(0, 10))
  await b.run('ack', { peer: a.id, ids: ids.slice(0, 10) })
  assert.equal((await poll()).messages[0].id, ids.at(-1))
  const leave = b.request('leave')
  await dispatch('leave', leave)
  await assert.rejects(poll(), /not_enrolled/)
  await b.enroll()
  await restart()
  await assert.rejects(dispatch('leave', leave), /replay/)
  assert.deepEqual(await poll(), { messages: [] })
})

test('per-device limits, shared daily ceiling, UTC rollover and emergency switch', async () => {
  const { a, b, tick, store, restart } = await fixture()
  await a.enroll()
  await b.enroll()
  const send = () => a.run('send', { peer: b.id, id: randomUUID(), packet: packet() })
  await send()
  const quota = store.inspect().get('dchat_control/sends')
  quota.devices[a.id] = 499
  await send()
  await assert.rejects(send(), /daily_limit/)
  const fresh = store.inspect().get('dchat_control/sends')
  fresh.devices[a.id] = 0
  fresh.total = 3000
  await assert.rejects(send(), /daily_limit/)
  store.inspect().get('dchat_control/requests').used = 36_000
  await restart()
  await assert.rejects(send(), /daily_limit/)
  tick(86_400_000)
  await send()
  store.inspect().get('dchat_control/members').paused = true
  await assert.rejects(send(), /paused/)
  await assert.rejects(b.run('poll', { peer: a.id }), /paused/)
})

test('the per-minute limit rejects bursts without blocking other devices', async () => {
  const { a, b, tick } = await fixture()
  await a.enroll()
  await b.enroll()
  // 1 enrollment + 119 key reads = 120 calls this minute.
  const lookup = () => a.run('key', { peer: b.id })
  for (let i = 0; i < 119; i++) await lookup()
  await assert.rejects(lookup(), /rate_limit/)
  await b.run('key', { peer: a.id })
  tick(60_000)
  await lookup()
})

test('HTTP interface accepts only bounded JSON posts', async t => {
  const { dispatch, a, invite } = await fixture()
  const server = mailboxServer(dispatch)
  await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = 'http://127.0.0.1:' + server.address().port
  const health = await fetch(url + '/health')
  assert.deepEqual(await health.json(), { ok: true })
  const post = body => fetch(url + '/v1/enroll', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body
  })
  assert.equal((await fetch(url + '/v1/enroll')).status, 404)
  assert.equal((await post('malformed')).status, 400)
  assert.equal((await post('a'.repeat(18 * 1024 + 1))).status, 413)
  const req = a.request('enroll', { invite: invite(), box: a.box, keySig: a.keySig })
  assert.deepEqual(await (await post(JSON.stringify(req))).json(), {})
})

test('bad invitations never reach storage; exhausted signup budget does not block contacts', async t => {
  const store = memoryStore()
  let transactions = 0
  const { dispatch, a, b, invite } = await fixture({
    ...store,
    transaction(run) { transactions++; return store.transaction(run) }
  })
  let now = Date.now()
  const server = mailboxServer(dispatch, () => now)
  await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const post = async (actor, action, body) => {
    const result = await fetch('http://127.0.0.1:' + server.address().port + '/v1/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(actor.request(action, body))
    })
    return [result.status, await result.json()]
  }
  const registration = (actor, name) => ({ box: actor.box, keySig: actor.keySig, invite: invite(), name })
  const rejected = { ...registration(a, 'A'), invite: invite(-1) }
  for (let i = 0; i < 29; i++) {
    assert.deepEqual(await post(a, 'enroll', rejected), [403, { error: 'invalid_invite' }])
  }
  assert.equal(transactions, 0)
  const [status, { me }] = await post(a, 'enroll', registration(a, 'A'))
  assert.equal(status, 200)
  const next = registration(b, 'B')
  assert.deepEqual(await post(b, 'enroll', next), [429, { error: 'rate_limit' }])
  assert.equal((await post(a, 'directory'))[1].me.code, me.code)
  now += 60_000
  assert.equal((await post(b, 'enroll', next))[0], 200)
  assert.equal((await post(b, 'profile', { name: 'Bee' }))[1].me.name, 'Bee')
  const [, requested] = await post(b, 'request', { code: me.code })
  const [{ id }] = requested.outgoing
  const [, accepted] = await post(a, 'accept', { peer: b.id, id })
  assert.deepEqual(accepted.friends, [{ id, peer: b.id, name: 'Bee' }])
  for (const action of ['decline', 'cancel']) {
    assert.deepEqual(await post(a, action, { peer: b.id, id }), [409, { error: 'request_changed' }])
  }
  assert.deepEqual((await post(b, 'remove', { peer: a.id, id }))[1].friends, [])
})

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

async function migration({ a, b, c, restart, store }) {
  const { me: first } = await a.register('A')
  const { me: second } = await b.register('B')
  const [{ id }] = (await a.run('request', { code: second.code })).outgoing
  await restart(verified())
  await assert.rejects(c.register('B'), /email_required/)
  await assert.rejects(c.enroll(), /email_required/)
  await assert.rejects(c.login('unknown@example.test'), /account_denied/)
  await assert.rejects(a.run('directory'), /email_required/)
  await assert.rejects(b.run('accept', { peer: a.id, id }), /email_required/)
  const { challenge } = await a.run('email_start', { email: alice })
  const body = a.credentials(alice, 'Overwrite', challenge)
  const signed = await Promise.allSettled([a.run('email_login', body), a.run('email_login', body)])
  assert.equal(signed.filter(s => s.reason?.message === 'replay').length, 1)
  const migrated = signed.find(s => s.status === 'fulfilled').value
  assert.deepEqual(migrated.me, first)
  assert.deepEqual(migrated.devices, [a.id])
  assert.deepEqual(migrated.outgoing, []) // Unverified accounts are hidden.
  await restart()
  await assert.rejects(a.run('email_login', body), /replay/)
  await assert.rejects(a.login(bob), /device_conflict/)
  await assert.rejects(b.login(alice), /device_conflict/)
  const upgraded = await b.login(bob)
  assert.deepEqual(upgraded.me, second)
  assert.deepEqual(upgraded.incoming, [{ id, peer: a.id, name: 'A', devices: [a.id] }])
  assert.deepEqual((await a.run('directory')).outgoing, [{ id, peer: b.id, name: 'B', devices: [b.id] }])
  await b.run('accept', { peer: a.id, id })
  await a.run('key', { peer: b.id })
  assert.equal((await store.readMembers()).admissions.length, 2)
  if (store.inspect) {
    const stored = JSON.stringify([...store.inspect()])
    assert(!stored.includes(alice) && !stored.includes(bob) && !stored.includes(body.link))
  }
  await restart(verified('private', [alice]))
  await assert.rejects(b.run('directory'), /account_denied/)
  await assert.rejects(b.login(bob), /account_denied/)
  assert.deepEqual((await a.run('directory')).friends, [])
  await assert.rejects(a.run('key', { peer: b.id }), /not_friends/)
  await assert.rejects(a.run('request', { code: second.code }), /request_unavailable/)
  await restart(verified('public'))
  await assert.rejects(c.enroll(), /email_required/)
  await restart(verified('invite'))
  await assert.rejects(a.register('legacy'), /device_conflict/)
  await c.enroll()
  await assert.rejects(c.run('key', { peer: b.id }), /not_friends/)
}

test('private mode blocks unverified enrollments and migrates verified legacy profiles, requests and codes',
  async () => migration(await fixture()))

async function multipleDevices({ a, b, c, device, dispatch, restart, tick }) {
  await restart(verified())
  const d = device()
  const first = await a.login(alice, 'A')
  const other = await b.login(bob, 'B')
  const second = await c.login(alice, 'Not a rename')
  assert.deepEqual(second.me, { ...first.me, peer: c.id })
  assert.deepEqual(second.devices, [a.id, c.id])
  const [{ id }] = (await c.run('request', { code: other.me.code })).outgoing
  await assert.rejects(a.run('request', { code: other.me.code }), /request_pending/)
  await assert.rejects(c.run('key', { peer: b.id }), /not_friends/)
  const fourth = await d.login(bob)
  assert.deepEqual(fourth.incoming, [{ id, name: 'A', peer: a.id, devices: [a.id, c.id] }])
  await d.run('accept', { peer: c.id, id })
  await d.run('profile', { name: 'Bee' })
  assert.deepEqual((await a.run('directory')).friends, [{ id, name: 'Bee', peer: b.id, devices: [b.id, d.id] }])
  await assert.rejects(a.run('revoke', { peer: b.id }), /device_changed/)
  await assert.rejects(a.run('revoke', { peer: a.id }), /bad_request/)
  await assert.rejects(a.run('key', { peer: c.id }), /not_friends/)
  for (const actor of [a, c]) for (const peer of [b, d]) {
    assert.deepEqual(await actor.run('key', { peer: peer.id }), { box: peer.box, keySig: peer.keySig })
  }
  const payload = { id: randomUUID(), packet: packet() }
  await a.run('send', { ...payload, peer: b.id })
  await c.run('send', { ...payload, peer: d.id })
  assert.deepEqual((await b.run('poll', { peer: c.id })).messages, [])
  assert.deepEqual((await d.run('poll', { peer: a.id })).messages, [])
  await b.run('ack', { peer: c.id, ids: [payload.id] })
  await b.login(bob) // A fresh sign-in on an active device preserves its inbox.
  assert.deepEqual((await b.run('poll', { peer: a.id })).messages, [payload])
  const revoke = d.request('revoke', { peer: b.id })
  assert.deepEqual((await dispatch('revoke', revoke)).devices, [d.id])
  await assert.rejects(b.run('directory'), /not_enrolled/)
  await assert.rejects(a.run('key', { peer: b.id }), /not_friends/)
  await assert.rejects(b.login(alice), /device_conflict/)
  assert.deepEqual((await c.run('directory')).friends, [{ id, name: 'Bee', peer: d.id, devices: [d.id] }])
  assert.deepEqual((await d.run('poll', { peer: c.id })).messages, [payload])
  await b.login(bob)
  await restart()
  await assert.rejects(dispatch('revoke', revoke), /replay/)
  assert.deepEqual((await b.run('poll', { peer: a.id })).messages, [])
  await b.run('leave')
  await d.run('leave')
  assert.deepEqual((await a.run('directory')).friends, [{ id, name: 'Bee', peer: d.id, devices: [] }])
  await assert.rejects(c.run('send', { ...payload, peer: d.id }), /not_friends/)
  await assert.rejects(d.login(alice), /device_conflict/)
  await assert.rejects(d.login(bob), /registration_limit/)
  tick(86_400_000)
  await restart()
  const replacement = device()
  const resumed = await replacement.login(bob)
  assert.deepEqual(resumed.me, { ...other.me, name: 'Bee', peer: replacement.id })
  assert.deepEqual(resumed.friends, [{ id, name: 'A', peer: a.id, devices: [a.id, c.id] }])
  await a.run('key', { peer: replacement.id })
  await replacement.run('leave')
  await c.run('remove', { peer: replacement.id, id })
  assert.deepEqual((await a.run('directory')).friends, [])
  assert.deepEqual((await b.login(bob)).friends, [])
  await assert.rejects(a.run('request', { code: other.me.code }), /request_unavailable/)
}

test('account-wide friendship and per-device inbox, revocation, dormancy, replacement and removal',
  async () => multipleDevices(await fixture()))

test('login grants require signed keys, cannot be used after leave, and cannot downgrade a bound key', async () => {
  const { a, b, restart, store } = await fixture()
  const credentials = a.credentials(alice)
  await assert.rejects(a.run('email_login', credentials), /account_denied/)
  await restart(verified())
  await assert.rejects(a.run('email_login', { ...credentials, box: b.box }), /invalid_signature/)
  await assert.rejects(a.run('email_login', { ...credentials, account: random(32) }), /bad_request/)
  assert.equal(store.inspect().size, 0)
  assert.equal((await a.run('email_login', credentials)).me.name, 'DeepChat')
  await a.run('leave')
  await restart(verified('invite'))
  await assert.rejects(a.enroll(), /device_conflict/)
  await assert.rejects(a.run('email_login', credentials), /replay/)
  await assert.rejects(a.login(bob), /device_conflict/)
  await assert.rejects(a.run('directory'), /not_enrolled/)
})

test('abuse limits follow an account across devices, legacy migration and restarts', async () => {
  const { a, b, c, device, tick, restart } = await fixture()
  await a.register('A')
  const { me } = await b.register('B')
  const [{ id }] = (await a.run('request', { code: me.code })).outgoing
  await b.run('decline', { peer: a.id, id })
  await restart(verified())
  await a.login(alice)
  await b.login(bob)
  await c.login(alice)
  await assert.rejects(c.run('request', { code: me.code }), /request_unavailable/)
  for (let i = 0; i < 6; i++) await assert.rejects(a.run('request', { code: random(8) }), /request_unavailable/)
  await restart()
  await assert.rejects(c.run('request', { code: me.code }), /request_limit/)
  tick(86_400_000)
  await c.run('request', { code: me.code })
  for (let i = 0; i < 3; i++) await device().login(alice)
  await assert.rejects(device().login(alice), /device_limit/)
})

test('dormant accounts count towards the limit but can still return', async () => {
  const { device, tick } = await fixture(memoryStore(), verified('invite'))
  for (let i = 0; i < 20; i++) {
    const member = device()
    await member.login(i + '@example.test')
    await member.run('leave')
    if ((i + 1) % 5 === 0) tick(86_400_000)
  }
  await assert.rejects(device().login(alice), /account_limit/)
  await device().login('0@example.test')
})

test('Firestore emulator integration', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):[0-9]+$/)
  const { firestoreStore } = await import('../firestore.js')
  // Isolate the membership, admission window and clocks for each scenario.
  for (const scenario of [delivery, friendship, cancellation, migration, multipleDevices]) {
    await t.test(scenario.name, async () => {
      const store = firestoreStore({ GOOGLE_CLOUD_PROJECT: 'demo-dchat-' + random(6), DCHAT_DATABASE: 'dchat-lite' })
      try {
        await scenario(await fixture(store))
      } finally {
        await store.close()
      }
    })
  }
})
