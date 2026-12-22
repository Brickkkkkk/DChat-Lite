import test from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, generateKeyPairSync, randomBytes, randomUUID, sign } from 'node:crypto'
import { createMailbox } from '../mailbox.js'
import { mailboxServer } from '../http.js'
import { memoryStore } from './memory.js'

const random = size => randomBytes(size).toString('hex')
const packet = (size = 48) => randomBytes(size).toString('base64url')

async function fixture(store = memoryStore()) {
  let now = Date.now()
  const secret = random(32)
  const clock = () => now
  let dispatch = await createMailbox(store, secret, clock)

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
    return { id, box, keySig, request, run, enroll }
  }

  return {
    a: device(), b: device(), c: device(), device, invite, dispatch: (...args) => dispatch(...args), store,
    tick(ms) { now += ms },
    async restart() { dispatch = await createMailbox(store, secret, clock) }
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

test('single-use admissions and 20-device limit remain atomic under contention', async () => {
  const { device, invite, store } = await fixture()
  const token = invite()
  const pair = await Promise.allSettled([device().enroll(token), device().enroll(token)])
  assert.equal(pair.filter(x => x.status === 'fulfilled').length, 1)
  const results = await Promise.allSettled(Array.from({ length: 21 }, () => device().enroll()))
  assert.equal(results.filter(x => x.reason?.message === 'device_limit').length, 2)
  assert.equal(Object.keys((await store.readMembers()).devices).length, 20)
  assert.equal(store.inspect().get('dchat_control/requests').used, 100)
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

test('Firestore emulator integration', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):[0-9]+$/)
  const { firestoreStore } = await import('../firestore.js')
  const store = firestoreStore({ GOOGLE_CLOUD_PROJECT: 'demo-dchat-' + random(6), DCHAT_DATABASE: 'dchat-lite' })
  t.after(() => store.close())
  await delivery(await fixture(store))
})
