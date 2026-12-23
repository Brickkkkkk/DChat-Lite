import test from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { mailboxServer } from '../http.js'
import { alice, bob, fixture, packet, random, verified } from './fixture.js'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const charlie = 'charlie@example.test'
const day = 86_400_000
const v2 = (size = 150) => Buffer.concat([Buffer.of(2), randomBytes(size - 1)]).toString('base64url')
const payload = (group, recipients, id = randomUUID()) => ({
  group, id, packets: recipients.map(({ id: peer }) => ({ peer, packet: v2() }))
})
const key = ({ id: peer, box, keySig }) => ({ peer, box, keySig })
const read = async target => (await target.run('inbox')).messages
const ack = (target, messages) => target.run('inbox_ack', { receipts: messages.map(m => m.receipt) })

async function friends(a, b) {
  const { me } = await b.run('directory')
  const { outgoing } = await a.run('request', { code: me.code })
  const { id } = outgoing.find(item => item.peer === b.id)
  await b.run('accept', { peer: a.id, id })
  return id
}

async function setup(f) {
  const { a, b, c, restart } = f
  await restart(verified('public'))
  await a.login(alice, 'Alice')
  await b.login(bob, 'Bob')
  await c.login(charlie, 'Charlie')
  const ab = await friends(a, b)
  const ac = await friends(a, c)
  const create = () => a.run('group_create', { name: '  测试群  ', peers: [b.id, c.id] })
  const { group, groups } = await create()
  assert.match(group, uuid)
  assert.deepEqual(groups, [{
    id: group, name: '测试群', owner: true, members: [
      { peer: a.id, name: 'Alice', devices: [a.id] },
      { peer: b.id, name: 'Bob', devices: [b.id] },
      { peer: c.id, name: 'Charlie', devices: [c.id] }
    ]
  }])
  return { ...f, create, group, groups, ab, ac }
}

async function mixedDelivery(f) {
  const { a, b, c, create, group, groups, ab, ac, tick, restart } = await setup(f)
  assert.deepEqual((await b.run('directory')).groups, [{ ...groups[0], owner: false }])
  await assert.rejects(b.run('key', { peer: c.id }), /not_friends/)
  const other = (await create()).group
  assert.notEqual(other, group)
  const id = randomUUID()
  const direct = { id, packet: packet(8192) }
  await b.run('send', { peer: a.id, ...direct })
  tick(1)
  const first = payload(group, [c, a], id)
  await Promise.all([b.run('group_send', first), b.run('group_send', first)])
  tick(1)
  const second = payload(other, [a, c], id)
  await b.run('group_send', second)
  tick(1)
  await c.run('send', { peer: a.id, ...direct })
  await restart()
  const messages = await read(a)
  assert.deepEqual(messages.map(({ receipt, ...item }) => item), [
    { peer: b.id, link: ab, ...direct },
    { peer: b.id, group, id, packet: first.packets[1].packet },
    { peer: b.id, group: other, id, packet: second.packets[0].packet },
    { peer: c.id, link: ac, ...direct }
  ])
  for (const { receipt } of messages) assert.match(receipt, uuid)
  assert.equal(new Set(messages.map(m => m.receipt)).size, 4)
  await ack(b, messages) // A different device cannot consume receipts.
  assert.deepEqual(await read(a), messages)
  assert.deepEqual(await read(b), [])
  assert.equal((await read(c)).length, 2)
  assert.deepEqual((await a.run('poll', { peer: b.id })).messages, [direct])
  await a.run('ack', { peer: b.id, ids: [id] })
  assert.deepEqual(await read(a), messages.slice(1))
  await ack(a, messages)
  await ack(a, messages)
  await b.run('group_send', first)
  await c.run('send', { peer: a.id, ...direct })
  assert.deepEqual(await read(a), [])
  assert.deepEqual((await a.run('poll', { peer: c.id })).messages, [])
  if (f.store.inspect) {
    assert.equal(f.store.inspect().get('dchat_control/sends').total, 6)
    assert.equal([...f.store.inspect().values()].filter(row => row.packet).length, 2)
  }
  tick(day)
  assert.deepEqual(await read(c), [])
}

test('inbox merges direct and group messages, isolates IDs and interoperates with old poll/ack',
  async () => mixedDelivery(await fixture()))

test('group fan-out requires every current recipient, excludes the whole sender account and is atomic', async () => {
  const { a, b, c, device, group, store, tick } = await setup(await fixture())
  const d = device(), e = device()
  const stale = payload(group, [b, c])
  await d.login(alice)
  await e.login(bob)
  assert.deepEqual(await d.run('group_keys', { group }), { keys: [b, e, c].map(key) })
  assert.deepEqual(await e.run('group_keys', { group }), { keys: [a, d, c].map(key) })
  await assert.rejects(a.run('group_send', stale), /group_changed/)
  await assert.rejects(a.run('group_send', payload(group, [b, d, c])), /group_changed/)
  assert.equal(store.inspect().has('dchat_control/sends'), false)
  const request = payload(group, [b, e, c])
  await a.run('group_send', request)
  assert.deepEqual(await read(d), [])
  for (const target of [b, c, e]) assert.equal((await read(target)).length, 1)
  const quota = store.inspect().get('dchat_control/sends')
  assert.equal(quota.devices[a.id], 3)
  quota.total = 2999
  await assert.rejects(a.run('group_send', payload(group, [b, e, c])), /daily_limit/)
  quota.total = 3
  quota.devices[a.id] = 498
  await assert.rejects(a.run('group_send', payload(group, [b, e, c])), /daily_limit/)
  assert.equal((await read(c)).length, 1)
  const result = await e.run('revoke', { peer: b.id })
  assert.deepEqual(result.groups[0].members[1], { name: 'Bob', devices: [e.id], peer: e.id })
  await assert.rejects(b.run('inbox'), /not_enrolled/)
  await assert.rejects(a.run('group_send', payload(group, [b, e, c])), /group_changed/)
  await d.run('revoke', { peer: a.id })
  assert.deepEqual(await read(c), []) // Sender's old enrollment cannot speak for a new one.
  tick(day)
  await b.login(bob)
  assert.deepEqual(await read(b), [])
})

test('a full group of multi-device accounts accepts all 35 maximal ciphertexts', async () => {
  const { a, device, tick, restart, store } = await fixture()
  await restart({ ...verified('open'), publicTrial: true })
  await a.login(alice)
  const peers = []
  const recipients = []
  for (let i = 0; i < 7; i++) {
    for (let j = 0; j < 5; j++) {
      if ((recipients.length + 1) % 15 === 0) tick(day)
      const other = device()
      await other.login('friend' + i + '@example.test')
      recipients.push(other)
      if (!j) {
        peers.push(other.id)
        await friends(a, other)
      }
    }
  }
  const { group } = await a.run('group_create', { peers, name: '八个人' })
  const { keys } = await a.run('group_keys', { group })
  assert.equal(keys.length, 35)
  const packets = keys.map(({ peer }) => ({ peer, packet: v2(8192) }))
  const id = randomUUID()
  await a.run('group_send', { group, packets, id })
  assert.equal(store.inspect().get('dchat_control/sends').total, 35)
  for (const target of recipients) {
    const [message] = await read(target)
    assert.equal(message.id, id)
    assert.equal(message.packet, packets.find(p => p.peer === target.id).packet)
  }
})

test('group creation requires distinct accepted accounts and respects member, rate and field limits', async () => {
  const { a, b, c, device, create, group, tick } = await setup(await fixture())
  const d = device(), e = device()
  await d.login(bob)
  const { me } = await e.login('outside@example.test')
  await a.run('request', { code: me.code })
  const make = (peers, name = '同学') => a.run('group_create', { name, peers })
  for (const peers of [[b.id], [b.id, b.id], [b.id, d.id], [a.id, c.id], Array.from({ length: 8 }, () => random(32))])
    await assert.rejects(make(peers), /bad_request/)
  await assert.rejects(make([b.id, e.id]), /not_friends/)
  await assert.rejects(e.run('group_keys', { group }), /not_member/)
  await assert.rejects(e.run('group_send', payload(group, [a, b, c, d])), /not_member/)
  await assert.rejects(e.run('group_leave', { group }), /not_member/)
  assert.deepEqual((await e.run('directory')).groups, [])
  for (const name of [' ', 'a\n', '群'.repeat(25)]) await assert.rejects(make([b.id, c.id], name), /invalid_name/)
  await make([b.id, c.id], '群'.repeat(24))
  for (let i = 2; i < 12; i++) await create()
  await assert.rejects(create(), /group_limit/)
  await a.run('group_leave', { group })
  await assert.rejects(create(), /group_limit/)
  tick(day)
  await create()
})

test('leaving, dissolving and removing a friend revoke queued packets without touching other groups', async () => {
  const { a, b, c, group, create, ab } = await setup(await fixture())
  const other = (await create()).group
  await b.run('group_send', payload(group, [a, c]))
  await a.run('group_send', payload(group, [b, c]))
  await b.run('group_send', payload(other, [a, c]))
  assert.deepEqual((await b.run('group_leave', { group })).groups.map(g => g.id), [other])
  assert.deepEqual((await c.run('group_keys', { group })).keys, [key(a)])
  assert.deepEqual((await read(b)), [])
  assert.deepEqual((await read(a)).map(m => m.group), [other])
  await assert.rejects(b.run('group_keys', { group }), /not_member/)
  await assert.rejects(c.run('group_send', payload(group, [a, b])), /group_changed/)
  await c.run('group_leave', { group })
  await assert.rejects(a.run('group_keys', { group }), /not_member/)
  assert.deepEqual((await read(c)).map(m => m.group), [other])
  await b.run('send', { peer: a.id, id: randomUUID(), packet: packet() })
  await a.run('remove', { peer: b.id, id: ab })
  assert.deepEqual(await read(a), [])
  assert.deepEqual(await read(c), [])
  await assert.rejects(b.run('group_keys', { group: other }), /not_member/)
  await c.run('group_send', payload(other, [a]))
  assert.deepEqual((await a.run('group_leave', { group: other })).groups, [])
  assert.deepEqual(await read(a), [])
  assert.deepEqual((await c.run('directory')).groups, [])
})

test('allowlist changes hide members, their keys and queued packets', async () => {
  const { a, b, c, group, restart } = await setup(await fixture())
  await c.run('group_send', payload(group, [a, b]))
  await restart(verified('private', [alice, bob]))
  assert.deepEqual(await a.run('group_keys', { group }), { keys: [key(b)] })
  assert.equal((await a.run('directory')).groups[0].members.length, 2)
  await assert.rejects(c.run('group_keys', { group }), /account_denied/)
  assert.deepEqual(await read(a), [])
  await restart(verified('private', [bob, charlie]))
  assert.deepEqual((await b.run('directory')).groups, [])
  await assert.rejects(b.run('group_keys', { group }), /not_member/)
  assert.deepEqual(await read(b), [])
})

test('a group follows an upgraded profile through dormancy and device replacement', async () => {
  const { a, b, c, restart, device } = await fixture()
  await a.register('A')
  await b.register('B')
  await c.register('C')
  await friends(a, b)
  await friends(a, c)
  const { group } = await a.run('group_create', { name: '旧账号', peers: [b.id, c.id] })
  await restart(verified('invite'))
  for (const [user, email] of [[a, alice], [b, bob], [c, charlie]]) {
    const result = await user.login(email)
    assert.equal(result.groups[0].id, group)
  }
  await b.run('leave')
  assert.deepEqual((await a.run('directory')).groups[0].members[1], { peer: b.id, name: 'B', devices: [] })
  assert.deepEqual((await a.run('group_keys', { group })).keys, [key(c)])
  await a.run('group_send', payload(group, [c]))
  const replacement = device()
  await replacement.login(bob)
  assert.deepEqual(await read(replacement), [])
  assert.deepEqual((await a.run('group_keys', { group })).keys, [key(replacement), key(c)])
  await a.run('group_send', payload(group, [replacement, c]))
  assert.equal((await read(replacement)).length, 1)
})

test('malformed group envelopes, packets and acknowledgments fail before delivery', async () => {
  const { a, b, c, group } = await setup(await fixture())
  const request = payload(group, [b, c])
  for (const change of [
    { group: '../x' }, { id: 'bad' }, { text: 'x' }, { packets: [] },
    { packets: [request.packets[0], request.packets[0]] },
    { packets: [{ ...request.packets[0], id: request.id }, request.packets[1]] },
    { packets: Array.from({ length: 36 }, () => ({ peer: random(32), packet: v2() })) },
    ...[v2(8193), v2(149), Buffer.alloc(150, 1).toString('base64url'), 'bad!'].map(packet => ({
      packets: [{ peer: b.id, packet }, request.packets[1]]
    }))
  ]) await assert.rejects(a.run('group_send', { ...request, ...change }), /bad_request/)
  await assert.rejects(a.run('send', { id: request.id, ...request.packets[0] }), /bad_request/)
  await assert.rejects(b.run('inbox', { peer: a.id }), /bad_request/)
  const id = randomUUID()
  for (const receipts of [[], [id, id], [null], ['../test'], Array.from({ length: 11 }, () => randomUUID())])
    await assert.rejects(b.run('inbox_ack', { receipts }), /bad_request/)
  assert.deepEqual(await read(b), [])
})

test('legacy upgrade preserves deadlines, drains more than a page, and never copies packets twice', async () => {
  const { a, b, store, restart, tick } = await setup(await fixture())
  const rows = []
  for (let i = 0; i < 12; i++) {
    rows.push({ id: randomUUID(), packet: packet() })
    await a.run('send', { peer: b.id, ...rows[i] })
    tick(1)
  }
  // Reproduce the pre-upgrade database shape without any receipts.
  const data = store.inspect()
  delete data.get('dchat_control/members').feedUpgrade
  for (const [path, entry] of data) {
    if (path.startsWith('dchat_feeds/')) data.delete(path)
    if (path.startsWith('dchat_inboxes/')) delete entry.receipt
  }
  await restart()
  const first = await read(b)
  assert.deepEqual(first.map(m => m.id), rows.slice(0, 10).map(m => m.id))
  assert.deepEqual(await read(b), first)
  assert.deepEqual((await b.run('poll', { peer: a.id })).messages, rows.slice(0, 10))
  await ack(b, first)
  const rest = await read(b)
  assert.deepEqual(rest.map(m => m.id), rows.slice(10).map(m => m.id))
  assert.equal([...data.values()].filter(v => v.packet).length, 2)
  await b.run('ack', { peer: a.id, ids: [rest[0].id] })
  tick(day - 1)
  assert.deepEqual(await read(b), [])
  assert.equal(data.get('dchat_control/sends').total, 12)
})

test('HTTP reserves a larger envelope only for group_send and accepts 35 maximal packets', async t => {
  const { a, group, dispatch } = await setup(await fixture())
  const server = mailboxServer(dispatch)
  await new Promise((resolve, reject) => server.on('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const post = (action, body) => fetch('http://127.0.0.1:' + server.address().port + '/v1/' + action, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body
  })
  const packets = Array.from({ length: 35 }, () => ({ peer: random(32), packet: v2(8192) }))
  const body = JSON.stringify(a.request('group_send', { group, id: randomUUID(), packets }))
  const result = await post('group_send', body)
  assert.equal(result.status, 409) // Envelope passed validation, but the recipients changed.
  assert.deepEqual(await result.json(), { error: 'group_changed' })
  assert.equal((await post('send', body)).status, 413)
  assert.equal((await post('group_send', 'x'.repeat(514 * 1024 + 1))).status, 413)
  assert.deepEqual(await (await post('inbox', JSON.stringify(a.request('inbox')))).json(), { messages: [] })
})

test('group and inbox transactions on Firestore', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):[0-9]+$/)
  const { firestoreStore } = await import('../firestore.js')
  const store = firestoreStore({ GOOGLE_CLOUD_PROJECT: 'demo-dchat-' + random(6), DCHAT_DATABASE: 'dchat-lite' })
  try {
    await mixedDelivery(await fixture(store))
  } finally {
    await store.close()
  }
})
