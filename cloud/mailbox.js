import { Failure, inviteKey, validate } from './protocol.js'

const DAY = 86_400_000
const MEMBERS = 'dchat_control/members'
const REQUESTS = 'dchat_control/requests'
const SENDS = 'dchat_control/sends'
const MAX_REQUESTS = 36_000
const BLOCK = 100
const MAX_DEVICES = 20

function inbox(from, to) {
  // New enrollments get a fresh mailbox even if an old device ID is reused.
  return 'dchat_inboxes/' + from.epoch + '_' + to.epoch + '/dchat_expiring'
}

async function enroll(tx, roster, device, { box, keySig, invitation }) {
  const path = 'dchat_expiring/invite_' + invitation.id
  if (await tx.get(path)) throw new Failure(409, 'invite_used')
  if (!roster.devices[device]) {
    if (Object.keys(roster.devices).length >= MAX_DEVICES) throw new Failure(409, 'device_limit')
    roster.devices[device] = { box, keySig, epoch: invitation.id }
    tx.set(MEMBERS, roster)
  } else if (roster.devices[device].box !== box) {
    throw new Failure(409, 'device_conflict')
  }
  tx.set(path, { expiresAt: invitation.expiresAt })
  return {}
}

async function send(tx, path, device, { id, packet }, now) {
  const target = path + '/' + id
  if (await tx.get(target)) return {}
  const day = Math.floor(now / DAY)
  const old = await tx.get(SENDS)
  if (old?.day > day) throw new Failure(429, 'daily_limit')
  const quota = old?.day === day ? old : { day, total: 0, devices: {} }
  const count = quota.devices[device] ?? 0
  if (count >= 500 || quota.total >= 3000) throw new Failure(429, 'daily_limit')
  quota.devices[device] = count + 1
  quota.total++
  tx.set(SENDS, quota)
  const expiresAt = new Date(now + DAY)
  tx.set(target, { packet, deliverUntil: expiresAt, expiresAt })
  return {}
}

async function acknowledge(tx, path, ids) {
  const refs = ids.map(id => path + '/' + id)
  const messages = await Promise.all(refs.map(ref => tx.get(ref)))
  // Retain only a short-lived deduplication marker. The packet is removed now.
  messages.forEach((message, i) => {
    if (message?.packet) tx.set(refs[i], { expiresAt: message.expiresAt })
  })
  return {}
}

async function apply(tx, action, { device, nonce }, body, roster, now) {
  if (roster.paused === true) throw new Failure(503, 'paused')
  if (action === 'enroll') return enroll(tx, roster, device, body)
  const me = roster.devices[device]
  if (!me) throw new Failure(403, 'not_enrolled')
  if (action === 'leave') {
    const path = 'dchat_expiring/leave_' + device + '_' + nonce
    if (await tx.get(path)) throw new Failure(409, 'replay')
    delete roster.devices[device]
    tx.set(MEMBERS, roster)
    tx.set(path, { expiresAt: new Date(now + 300_000) })
    return {}
  }
  const peer = roster.devices[body.peer]
  if (!peer) {
    if (action === 'poll') return { messages: [] }
    if (action === 'ack') return {}
    throw new Failure(404, 'peer_not_enrolled')
  }
  if (action === 'key') return { box: peer.box, keySig: peer.keySig }
  if (action === 'send') return send(tx, inbox(me, peer), device, body, now)
  if (action === 'ack') return acknowledge(tx, inbox(peer, me), body.ids)
  return { messages: await tx.live(inbox(peer, me), new Date(now), 10) }
}

// Reserve a small block atomically so idle polls need no writes. A cold start
// can forfeit unused requests but cannot exceed the shared daily allowance.
function requestBudget(store) {
  let left = 0
  let currentDay = -1
  let exhausted = -1
  let pending
  return async now => {
    const day = Math.floor(now / DAY)
    while (currentDay !== day || left === 0) {
      if (day <= exhausted || day < currentDay) throw new Failure(429, 'daily_limit')
      pending ??= store.transaction(async tx => {
        const old = await tx.get(REQUESTS)
        const used = old?.day === day ? old.used : 0
        if (old?.day > day || used >= MAX_REQUESTS) throw new Failure(429, 'daily_limit')
        tx.set(REQUESTS, { day, used: used + BLOCK })
      }).then(() => {
        currentDay = day
        left = BLOCK
      }).catch(error => {
        if (error instanceof Failure && error.message === 'daily_limit') exhausted = day
        throw error
      }).finally(() => { pending = undefined })
      await pending
    }
    left--
  }
}

export async function createMailbox(store, secret, clock = Date.now) {
  const key = inviteKey(secret)
  let known = new Set(Object.keys((await store.readMembers())?.devices ?? {}))
  let refreshed = clock()
  const acquire = requestBudget(store)
  const replay = new Map()
  let minute
  const calls = new Map()
  let total
  return async (action, request) => {
    const now = clock()
    const body = validate(action, request, key, now)
    const { device, nonce, ts } = request
    // Unknown device IDs can't cause a Firestore read per request. Refresh
    // occasionally for admissions made on another Cloud Run instance.
    if (action !== 'enroll' && !known.has(device)) {
      if (now - refreshed >= 60_000) {
        refreshed = now
        known = new Set(Object.keys((await store.readMembers())?.devices ?? {}))
      }
      if (!known.has(device)) throw new Failure(403, 'not_enrolled')
    }
    if (minute !== Math.floor(now / 60_000)) {
      minute = Math.floor(now / 60_000)
      total = 0
      calls.clear()
      for (const [id, until] of replay) if (until <= now) replay.delete(id)
    }
    const count = calls.get(device) ?? 0
    if (count >= 120 || total >= 600) throw new Failure(429, 'rate_limit')
    calls.set(device, count + 1)
    total++
    const token = device + ':' + nonce
    if (replay.has(token)) throw new Failure(409, 'replay')
    replay.set(token, (ts + 121) * 1000)
    await acquire(now)
    const result = await store.transaction(async tx => {
      const roster = await tx.get(MEMBERS) ?? {}
      roster.devices ??= {}
      return apply(tx, action, request, body, roster, now)
    })
    if (action === 'enroll') known.add(device)
    if (action === 'leave') known.delete(device)
    return result
  }
}
