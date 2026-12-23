import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { alice, bob, fixture, packet, verified } from './fixture.js'
import { memoryStore } from './memory.js'
import { createSignals, verifySignalDelivery } from '../signals.js'

const origin = 'https://demo-default-rtdb.asia-southeast1.firebasedatabase.app'
const writer = 'signals-sender@test-project.iam.gserviceaccount.com'
const metadata = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'
const route = origin + '/signals.json?print=silent'
const endpoint = () => Response.json({ access_token: 'runtime-token', expires_in: 1800 },
  { headers: { 'Metadata-Flavor': 'Google' } })
const signalKey = url => {
  assert.match(url, /^https:\/\/demo-default-rtdb\.asia-southeast1\.firebasedatabase\.app\/signals\/[0-9a-f]{64}\.json$/)
  return url.split('/').at(-1).slice(0, -5)
}
const sent = b => ({ peer: b.id, packet: packet(), id: randomUUID() })
test('rollout check fails on stale markers and only retires its own temporary channel', async () => {
  const db = new Map()
  let drop = true
  const config = { origin, async request(url, opts) {
    if (url === metadata) return endpoint()
    if (opts.method === 'PUT') db.set(signalKey(url), JSON.parse(opts.body))
    else {
      assert.equal(url, route)
      for (const [id, value] of Object.entries(JSON.parse(opts.body))) {
        assert.ok(db.has(id))
        if (value == null) db.delete(id)
        else if (!drop) db.set(id, value)
      }
    }
    return new Response(null, { status: 204 })
  } }
  const read = async url => Response.json(db.get(signalKey(url)))
  await assert.rejects(verifySignalDelivery(config, read), /updated test channel/)
  assert.equal(db.size, 0)
  drop = false
  await verifySignalDelivery(config, read)
  assert.equal(db.size, 0)
})
const groupPacket = () => Buffer.concat([Buffer.of(2), randomBytes(150)]).toString('base64url')

async function friends(a, b) {
  const { me } = await b.run('directory')
  const { outgoing: [{ id }] } = await a.run('request', { code: me.code })
  return b.run('accept', { peer: a.id, id })
}

test('signals are optional, use canonical RTDB origins and reject unsafe writer identities', async () => {
  const { a } = await fixture()
  assert.equal((await a.register('Alice')).signal, undefined)
  assert.equal((await a.run('directory')).signal, undefined)
  const key = randomBytes(32)
  assert.equal(createSignals(key), null)
  for (const bad of ['http://demo.firebaseio.com', 'https://demo.firebase.com', origin + '/',
    origin + ':443', origin + '.invalid', origin + '/other', origin + '?ns=other',
    'https://user@demo.firebaseio.com', 'https://demo.firebaseio.com@other.firebaseio.com',
    'https://a.b.c.firebasedatabase.app', 'https://example.org', 'https://demo.firebaseio.com\n'])
    assert.throws(() => createSignals(key, { origin: bad }), /Invalid realtime/)
  for (const bad of ['abc', 'https://' + writer, writer + '/admin', 'foo@bar', 'user@example.org',
    writer + '?', writer + '\r\nAuthorization: abc', 'writer@project.iam.gserviceaccount.com.fake'])
    assert.throws(() => createSignals(key, { origin, writer: bad }), /Invalid realtime/)
  assert.throws(() => createSignals(key, { writer }), /Invalid realtime/)
  const legacy = createSignals(key, {
    origin: 'https://demo.firebaseio.com',
    request: async url => url === metadata ? endpoint() : new Response(null, { status: 204 })
  })
  assert.match(await legacy.url('id'), /^https:\/\/demo\.firebaseio\.com\/signals\/[0-9a-f]{64}\.json$/)
})

test('authorized directories initialize one readable leaf, coalesce races and preserve a concurrent signal', async () => {
  const calls = []
  let status = 403
  const { a, b, restart } = await fixture(undefined, null, {
    origin, async request(url, opts) {
      if (url === metadata) return endpoint()
      calls.push({ url, opts })
      return new Response(null, { status })
    }
  })
  assert.ok(!('signal' in (await a.register('Alice'))))
  assert.ok(!('signal' in (await b.register('Bob'))))
  await friends(a, b)
  assert.equal(calls.length, 5)
  assert.deepEqual(await a.run('send', sent(b)), {})
  assert.equal(calls.at(-1).opts.method, 'PATCH')
  const [channel] = Object.keys(JSON.parse(calls.at(-1).opts.body))
  status = 412
  const two = await Promise.all([b.run('directory'), b.run('directory')])
  assert.equal(signalKey(two[0].signal), channel)
  assert.equal(two[0].signal, two[1].signal)
  assert.equal(calls.length, 7)
  const { opts, url } = calls.at(-1)
  assert.equal(url, two[0].signal)
  assert.equal(opts.method, 'PUT')
  assert.equal(opts.body, JSON.stringify('0'.repeat(32)))
  assert.equal(opts.headers['If-Match'], 'null_etag')
  assert.equal(opts.redirect, 'error')
  assert.equal((await b.run('directory')).signal, two[0].signal)
  assert.equal(calls.length, 7)
  await restart()
  assert.equal((await b.run('profile', { name: 'B' })).signal, two[0].signal)
  assert.equal(calls.length, 8)
  assert.equal((await b.run('inbox')).messages.length, 1)
})

test('only committed first deliveries notify the exact direct or group recipient devices', async () => {
  const store = memoryStore()
  const calls = []
  const { a, b, c, device, restart } = await fixture(store, { ...verified('open'), publicTrial: true }, {
    origin, async request(url, opts) {
      if (opts.method === 'PUT') return new Response(null, { status: 204 })
      const messages = [...store.inspect().values()].filter(row => row.messageId).map(row => row.messageId)
      calls.push({ url, opts, messages })
      return url === metadata ? endpoint() : new Response(null, { status: 204 })
    }
  })
  const phone = device(), tablet = device()
  const self = signalKey((await a.login(alice, 'Alice')).signal)
  const self2 = signalKey((await phone.login(alice)).signal)
  const peer = signalKey((await b.login(bob, 'Bob')).signal)
  const peer2 = signalKey((await tablet.login(bob)).signal)
  const third = signalKey((await c.login('carol@example.test', 'Carol')).signal)
  assert.equal(new Set([self, self2, peer, peer2, third]).size, 5)
  await assert.rejects(a.run('send', sent(b)), /not_friends/)
  const accepted = await friends(a, b)
  assert.equal(signalKey(accepted.signal), peer)
  await friends(a, c)
  const { group } = await a.run('group_create', { name: 'Test', peers: [b.id, c.id] })
  const view = await a.run('directory')
  assert.equal(signalKey(view.signal), self)
  for (const key of [self2, peer, peer2, third]) assert.ok(!JSON.stringify(view).includes(key))
  assert.equal(calls.length, 1)

  const first = sent(b)
  assert.deepEqual(await a.run('send', first), {})
  assert.deepEqual(await a.run('send', first), {})
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, metadata)
  assert.deepEqual(calls[0].opts.headers, { 'Metadata-Flavor': 'Google' })
  assert.equal(calls[0].opts.redirect, 'error')
  assert.deepEqual(calls[1].messages, [first.id])
  const direct = JSON.parse(calls[1].opts.body)
  assert.deepEqual(Object.keys(direct), [peer])
  assert.match(direct[peer], /^[a-f0-9]{32}$/)

  const multi = { group, id: randomUUID(), packets: [b, tablet, c].map(d => ({ peer: d.id, packet: groupPacket() })) }
  await assert.rejects(a.run('group_send', { ...multi, packets: multi.packets.slice(1) }), /group_changed/)
  assert.deepEqual(await a.run('group_send', multi), {})
  assert.deepEqual(await a.run('group_send', multi), {})
  assert.equal(calls.length, 3)
  const batch = JSON.parse(calls[2].opts.body)
  assert.deepEqual(calls[2].messages, [first.id, multi.id, multi.id, multi.id])
  assert.deepEqual(Object.keys(batch).sort(), [peer, peer2, third].sort())
  assert.equal(new Set([...Object.values(batch), direct[peer]]).size, 4)
  for (const value of Object.values(batch)) assert.match(value, /^[a-f0-9]{32}$/)
  for (const { url, opts } of calls.slice(1)) {
    assert.equal(url, route)
    assert.equal(opts.method, 'PATCH')
    assert.equal(opts.headers.Authorization, 'Bearer runtime-token')
    assert.equal(opts.redirect, 'error')
    assert.ok(opts.signal instanceof AbortSignal)
  }
  await restart()
  assert.equal(signalKey((await b.run('directory')).signal), peer)
  assert.equal((await b.run('inbox')).messages.length, 2)
  assert.equal(calls.length, 4)
  await assert.rejects(a.run('revoke', { peer: tablet.id }), /device_changed/)
  assert.equal(calls.length, 4)
  await b.run('revoke', { peer: tablet.id })
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { [peer2]: null })
  assert.notEqual(signalKey((await tablet.login(bob)).signal), peer2)
  await c.run('leave')
  assert.deepEqual(JSON.parse(calls.at(-1).opts.body), { [third]: null })
  assert.equal(signalKey((await b.run('directory')).signal), peer)
})

test('transaction retries only publish once, failed commits never publish and failed hints keep mail', async () => {
  const base = memoryStore()
  let mode, patches = 0
  const store = {
    ...base, transaction(fn) {
      return base.transaction(async tx => {
        if (mode) await fn({ ...tx, set() {} })
        const result = await fn(tx)
        if (mode === 'rollback') throw new Error('failed commit')
        return result
      })
    }
  }
  const { a, b } = await fixture(store, null, {
    origin, async request(url, opts) {
      if (url === metadata) return endpoint()
      if (opts.method === 'PUT') return new Response(null, { status: 204 })
      patches++
      throw new Error('unreachable')
    }
  })
  await a.register('Alice')
  await b.register('Bob')
  await friends(a, b)
  const body = sent(b)
  mode = 'rollback'
  await assert.rejects(a.run('send', body), /failed commit/)
  assert.equal(patches, 0)
  mode = 'retry'
  assert.deepEqual(await a.run('send', body), {})
  assert.equal(patches, 1)
  assert.equal((await b.run('inbox')).messages[0].packet, body.packet)
})

test('narrowly scoped writer credentials are shared, refreshed and never passed through a redirect', async () => {
  let now = Date.now(), status = 204
  const calls = []
  const signals = createSignals(randomBytes(32), {
    origin, writer, clock: () => now, async request(url, opts) {
      calls.push({ url, opts })
      if (url === metadata) return endpoint()
      if (url === route) return new Response(null, { status })
      return Response.json({ accessToken: 'writer-token', expireTime: new Date(now + 1800_000).toISOString() })
    }
  })
  await Promise.all([signals.publish(['a']), signals.publish(['b'])])
  assert.equal(calls.length, 4)
  assert.equal(calls[0].url, metadata)
  assert.equal(calls[1].url, 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' +
    writer + ':generateAccessToken')
  assert.equal(calls[1].opts.headers.Authorization, 'Bearer runtime-token')
  assert.deepEqual(JSON.parse(calls[1].opts.body), {
    scope: ['https://www.googleapis.com/auth/firebase.database', 'https://www.googleapis.com/auth/userinfo.email'],
    lifetime: '1800s'
  })
  for (const { url, opts } of calls.slice(2)) {
    assert.equal(url, route)
    assert.equal(opts.headers.Authorization, 'Bearer writer-token')
  }
  assert.ok(calls.every(({ opts }) => opts.redirect === 'error'))
  now += 1750_000
  status = 401
  await signals.publish(['c'])
  assert.equal(calls.length, 7)
  await signals.publish(['d'])
  assert.equal(calls.length, 10)

  for (const result of [new Response(null, { status: 403 }),
    Response.json({ access_token: 'token', expires_in: 3600 }), Response.json({ access_token: 'broken token' },
      { headers: { 'Metadata-Flavor': 'Google' } })]) {
    const urls = []
    const invalid = createSignals(randomBytes(32), {
      origin, async request(url) { urls.push(url); return result }
    })
    await invalid.publish(['a'])
    assert.deepEqual(urls, [metadata])
  }
})
