import { randomUUID } from 'node:crypto'
import { Failure, inviteKey, validate } from './protocol.js'
import { capacity, detach, enroll, legacy, login, owner, pair, profiles, recent, setName, users } from './accounts.js'

const DAY = 86_400_000
const MEMBERS = 'dchat_control/members'
const REQUESTS = 'dchat_control/requests'
const SENDS = 'dchat_control/sends'
const MAX_REQUESTS = 36_000
const BLOCK = 100
const MAX_REQUESTS_PER_ACCOUNT_DAY = 8
const MAX_PENDING = 4

function inbox(from, to, friendship) {
  // A new enrollment or friendship must never inherit an old inbox. Keep
  // the original path only for pairs that have not opted into profiles.
  const suffix = friendship ? '_' + friendship.id : ''
  return 'dchat_inboxes/' + from.epoch + '_' + to.epoch + suffix + '/dchat_expiring'
}

// The roster is a single bounded document. Membership, relationship changes
// and delivery authorization serialize on it, including across cold starts.
// Email relationships survive even when the account has no active devices.
function prune(roster, now) {
  const active = new Set(profiles(roster).map(v => v.epoch))
  for (const key of Object.keys(roster.links ?? {})) {
    if (!key.split('_').every(id => active.has(id))) delete roster.links[key]
  }
  for (const [key, until] of Object.entries(roster.cooldowns ?? {})) {
    if (until <= now) delete roster.cooldowns[key]
  }
  for (const [id, times] of Object.entries(roster.attempts ?? {})) {
    if (!recent(times, now).length) delete roster.attempts[id]
  }
}

function directory(roster, device, people) {
  const self = owner(roster, device)
  const { profile, devices } = people.get(self)
  const me = profile.code ? { peer: device, name: profile.name, code: profile.code } : null
  const view = { me, friends: [], incoming: [], outgoing: [] }
  if (!me) return view
  if (self !== device) view.devices = devices
  for (const [id, user] of people) {
    const link = roster.links?.[pair(profile.epoch, user.profile.epoch)]
    if (!link) continue
    const list = link.accepted ? view.friends : link.from === self ? view.outgoing : view.incoming
    const entry = { peer: user.peer, name: user.profile.name, id: link.id }
    if (self !== device || id !== user.peer) entry.devices = user.devices
    list.push(entry)
  }
  return view
}

// A miss must consume the same durable quota as a hit. Return the error to
// the caller after commit instead of throwing inside the transaction.
function request(roster, people, self, code, now) {
  const attempts = recent(roster.attempts?.[self], now)
  if (attempts.length >= MAX_REQUESTS_PER_ACCOUNT_DAY) throw new Failure(429, 'request_limit')
  roster.attempts ??= {}
  roster.attempts[self] = [...attempts, now]
  const entry = [...people].find(([, user]) => user.profile.code === code)
  if (!entry || entry[0] === self || roster.cooldowns?.[pair(self, entry[0])])
    return new Failure(404, 'request_unavailable')
  const [peer, user] = entry
  const key = pair(people.get(self).profile.epoch, user.profile.epoch)
  const existing = roster.links?.[key]
  if (existing) return new Failure(409, existing.accepted ? 'already_friends' : 'request_pending')
  // Desktop readers require fewer than 40 total contacts and requests.
  // Count both ends before inserting. Accepting an existing request adds no edge.
  const full = epoch => Object.keys(roster.links ?? {}).filter(k => k.split('_').includes(epoch)).length >= 38
  if (full(people.get(self).profile.epoch)) return new Failure(429, 'request_limit')
  if (full(user.profile.epoch)) return new Failure(404, 'request_unavailable')
  const pending = Object.entries(roster.links ?? {}).filter(([, link]) => !link.accepted)
  if (pending.filter(([, link]) => link.from === self).length >= MAX_PENDING)
    return new Failure(429, 'request_limit')
  if (pending.filter(([k, link]) => link.from !== peer && k.split('_').includes(user.profile.epoch)).length >= MAX_PENDING)
    return new Failure(404, 'request_unavailable')
  roster.links ??= {}
  roster.links[key] = { id: randomUUID(), from: self, accepted: false }
}

function updateLink(roster, people, self, action, { peer, id }, now) {
  const entry = [...people].find(([, user]) => user.peer === peer || user.devices.includes(peer))
  if (!entry) throw new Failure(409, 'request_changed')
  const [other, user] = entry
  const key = pair(people.get(self).profile.epoch, user.profile.epoch)
  const link = roster.links?.[key]
  if (!link || link.id !== id) throw new Failure(409, 'request_changed')
  const allowed = link.accepted ? action === 'remove'
    : link.from === self ? action === 'cancel'
      : action === 'accept' || action === 'decline'
  if (!allowed) throw new Failure(409, 'request_changed')
  if (action === 'accept') {
    link.accepted = true
  } else {
    delete roster.links[key]
    roster.cooldowns ??= {}
    roster.cooldowns[pair(self, other)] = now + (action === 'cancel' ? 300_000 : DAY)
  }
}

async function edit(tx, roster, people, { device, nonce }, action, body, now) {
  const self = owner(roster, device)
  const me = people.get(self)
  if (action !== 'leave' && action !== 'profile' && !me.profile.code) throw new Failure(403, 'profile_required')
  // Keep the old leave tombstone format. Five minutes covers both signs of
  // the allowed request clock skew, even after the same device rejoins.
  const path = 'dchat_expiring/' + action + '_' + device + '_' + nonce
  if (await tx.get(path)) throw new Failure(409, 'replay')
  let error
  if (action === 'leave') detach(roster, device)
  if (action === 'revoke') {
    if (device === body.peer || !me.devices.includes(body.peer)) error = new Failure(409, 'device_changed')
    else {
      detach(roster, body.peer)
      me.devices.splice(me.devices.indexOf(body.peer), 1)
    }
  }
  prune(roster, now)
  if (action === 'profile') setName(roster, me.profile, body.name)
  else if (action === 'request') error = request(roster, people, self, body.code, now)
  else if (action !== 'leave' && action !== 'revoke') updateLink(roster, people, self, action, body, now)
  tx.set(MEMBERS, roster)
  tx.set(path, { expiresAt: new Date(now + 300_000) })
  return error ?? (action === 'leave' ? {} : directory(roster, device, people))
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

async function apply(tx, action, signed, body, roster, now, auth, verified) {
  const { device } = signed
  if (roster.paused === true) throw new Failure(503, 'paused')
  if (action === 'enroll' || action === 'email_login') {
    if (action === 'enroll') await enroll(tx, roster, device, body, now)
    else await login(tx, roster, device, body, verified, now, capacity(auth.publicTrial))
    prune(roster, now)
    tx.set(MEMBERS, roster)
    if (action === 'enroll' && body.name === undefined) return {}
    return directory(roster, device, users(roster, auth))
  }
  const me = roster.devices[device]
  if (!me) throw new Failure(403, 'not_enrolled')
  const people = users(roster, auth)
  const own = people.get(owner(roster, device))?.profile
  if (!own) throw new Failure(403, me.account ? 'account_denied' : 'email_required')
  if (action === 'directory') return directory(roster, device, people)
  if (['profile', 'request', 'accept', 'decline', 'cancel', 'remove', 'leave', 'revoke'].includes(action))
    return edit(tx, roster, people, signed, action, body, now)
  const target = people.get(owner(roster, body.peer))?.profile
  const peer = target && roster.devices[body.peer]
  const link = peer && roster.links?.[pair(own.epoch, target.epoch)]
  if ((own.code || target?.code) && !link?.accepted) throw new Failure(403, 'not_friends')
  if (!peer) {
    if (action === 'poll') return { messages: [] }
    if (action === 'ack') return {}
    throw new Failure(404, 'peer_not_enrolled')
  }
  if (action === 'key') return { box: peer.box, keySig: peer.keySig }
  if (action === 'send') return send(tx, inbox(me, peer, link), device, body, now)
  if (action === 'ack') return acknowledge(tx, inbox(peer, me, link), body.ids)
  return { messages: await tx.live(inbox(peer, me, link), new Date(now), 10) }
}

// Reserve a small block atomically so idle polls need no writes. A cold start
// can forfeit unused requests but cannot exceed the shared daily allowance.
function requestBudget(store, path = REQUESTS, limit = MAX_REQUESTS, block = BLOCK) {
  let left = 0
  let currentDay = -1
  let exhausted = -1
  let pending
  return async now => {
    const day = Math.floor(now / DAY)
    while (currentDay !== day || left === 0) {
      if (day <= exhausted || day < currentDay) throw new Failure(429, 'daily_limit')
      pending ??= store.transaction(async tx => {
        const old = await tx.get(path)
        const used = old?.day === day ? old.used : 0
        if (old?.day > day || used >= limit) throw new Failure(429, 'daily_limit')
        tx.set(path, { day, used: used + block })
      }).then(() => {
        currentDay = day
        left = block
      }).catch(error => {
        if (error instanceof Failure && error.message === 'daily_limit') exhausted = day
        throw error
      }).finally(() => { pending = undefined })
      await pending
    }
    left--
  }
}

export async function createMailbox(store, secret, clock = Date.now, auth = null) {
  const key = inviteKey(secret)
  let known = new Set(Object.keys((await store.readMembers())?.devices ?? {}))
  let refreshed = auth ? -Infinity : clock()
  const acquire = requestBudget(store)
  // Bound pre-authentication database work separately from active chat sessions.
  const loginBudget = requestBudget(store, 'dchat_control/openLoginRequests', 600, 10)
  const verifyBudget = requestBudget(store, 'dchat_control/openCodeVerifications', 200, 5)
  const replay = new Map()
  let minute
  const calls = new Map()
  let total
  return async (action, request) => {
    const now = clock()
    const body = validate(action, request, key, now)
    const { device, nonce, ts } = request
    const email = action === 'email_captcha' || action === 'email_start' || action === 'email_login'
    if (email && !auth) throw new Failure(403, 'account_denied')
    if (action === 'enroll' && (!legacy(auth) || auth?.method === 'code')) throw new Failure(403, 'email_required')
    // Unknown device IDs can't cause a Firestore read per request. Refresh
    // occasionally for admissions made on another Cloud Run instance.
    if (!email && action !== 'enroll' && !known.has(device)) {
      if (now - refreshed >= 60_000) {
        refreshed = now
        known = new Set(Object.keys((await store.readMembers())?.devices ?? {}))
      } else if (auth) {
        // A stale cache miss is not evidence of revocation. Ask the client
        // to retry rather than discard a session admitted on another replica.
        throw new Failure(503, 'unavailable')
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
    // External verification runs once, outside Firestore's retry loop.
    // Only a verified opaque account and one-time grant enter the transaction.
    let verified
    if (email) {
      if (auth.mode === 'open') {
        const budget = auth.publicTrial && action === 'email_login' ? verifyBudget : loginBudget
        await budget(now)
      }
      const result = await auth.preflight(action, body, device, now, nonce)
      if (action !== 'email_login') return result
      if (!/^[0-9a-f]{64}$/.test(result?.account) || !/^[0-9a-f]{32}$/.test(result?.grant)
        || !auth.allowed(result.account)) throw new Failure(403, 'account_denied')
      verified = { account: result.account, grant: result.grant }
    }
    await acquire(now)
    const result = await store.transaction(async tx => {
      const roster = await tx.get(MEMBERS) ?? {}
      roster.devices ??= {}
      return apply(tx, action, request, body, roster, now, auth, verified)
    })
    if (result instanceof Failure) throw result
    if (action === 'enroll' || action === 'email_login') known.add(device)
    if (action === 'leave' || action === 'revoke') {
      known.delete(action === 'leave' ? device : body.peer)
      if (auth) refreshed = -Infinity
    }
    return result
  }
}
