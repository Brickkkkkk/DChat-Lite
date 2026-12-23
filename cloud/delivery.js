import { randomUUID } from 'node:crypto'
import { Failure } from './protocol.js'
import { owner, pair, recent } from './accounts.js'

const DAY = 86_400_000
const SENDS = 'dchat_control/sends'
const MAX_GROUPS = 12

// A group stores stable profile epochs, never a primary device or an email.
// Leaving an account dormant must not remove it. An expired owner relationship
// must not revive an old membership when a new friendship is accepted.
export function pruneGroups(roster, active, now) {
  for (const [id, group] of Object.entries(roster.groups ?? {})) {
    group.members = group.members.filter(epoch => active.has(epoch)
      && (epoch === group.owner || roster.links?.[pair(group.owner, epoch)]?.accepted))
    if (!active.has(group.owner) || group.members.length < 2) delete roster.groups[id]
  }
  for (const [epoch, times] of Object.entries(roster.groupCreations ?? {})) {
    if (!active.has(epoch) || !recent(times, now).length) delete roster.groupCreations[epoch]
  }
}

export function createGroup(roster, people, own, { name, peers }, now) {
  const members = [own.epoch]
  for (const peer of peers) {
    const target = [...people.values()].find(user => user.peer === peer || user.devices.includes(peer))
    const epoch = target?.profile.epoch
    if (!epoch || !roster.links?.[pair(own.epoch, epoch)]?.accepted) throw new Failure(403, 'not_friends')
    if (members.includes(epoch)) throw new Failure(400, 'bad_request')
    members.push(epoch)
  }
  roster.groups ??= {}
  roster.groupCreations ??= {}
  const groups = Object.values(roster.groups)
  const times = recent(roster.groupCreations[own.epoch], now)
  if (times.length >= MAX_GROUPS || groups.length >= 120 ||
      members.some(epoch => groups.filter(g => g.members.includes(epoch)).length >= MAX_GROUPS))
    throw new Failure(429, 'group_limit')
  const id = randomUUID()
  roster.groups[id] = { owner: own.epoch, name, members }
  roster.groupCreations[own.epoch] = [...times, now]
  return id
}

export function leaveGroup(roster, own, id) {
  const group = roster.groups?.[id]
  if (!group?.members.includes(own.epoch)) throw new Failure(403, 'not_member')
  if (group.owner === own.epoch || group.members.length <= 2) delete roster.groups[id]
  else group.members = group.members.filter(epoch => epoch !== own.epoch)
}

// Rebuild the group from the current, allowlist-filtered directory inside
// every transaction. Disallowed accounts cannot receive packets or expose keys.
export function groupsFor(roster, people, own) {
  const visible = new Map([...people.values()].map(user => [user.profile.epoch, user]))
  const result = []
  for (const [id, group] of Object.entries(roster.groups ?? {})) {
    if (!group.members.includes(own.epoch) || !visible.has(group.owner)) continue
    const members = group.members.filter(epoch => visible.has(epoch)).map(epoch => {
      const { peer, profile, devices } = visible.get(epoch)
      return { peer, name: profile.name, devices }
    })
    result.push({ id, name: group.name, owner: group.owner === own.epoch, members })
  }
  return result
}

function keysFor(roster, people, device, own, id) {
  const group = groupsFor(roster, people, own).find(group => group.id === id)
  if (!group) throw new Failure(403, 'not_member')
  return group.members.filter(m => !m.devices.includes(device)).flatMap(m => m.devices.map(peer => {
    const { box, keySig } = roster.devices[peer]
    return { peer, box, keySig }
  }))
}

// All collections reuse the existing expiresAt TTL and the single-field
// deliverUntil index. An enrollment epoch isolates a device after revocation.
const feed = to => 'dchat_feeds/' + to.epoch + '/dchat_expiring'
function direct(from, to, link) {
  const suffix = link ? '_' + link.id : ''
  return 'dchat_inboxes/' + from.epoch + '_' + to.epoch + suffix + '/dchat_expiring'
}

async function charge(tx, device, count, now) {
  const day = Math.floor(now / DAY)
  const old = await tx.get(SENDS)
  if (old?.day > day) throw new Failure(429, 'daily_limit')
  const quota = old?.day === day ? old : { day, total: 0, devices: {} }
  const used = quota.devices[device] ?? 0
  if (used + count > 500 || quota.total + count > 3000) throw new Failure(429, 'daily_limit')
  quota.devices[device] = used + count
  quota.total += count
  tx.set(SENDS, quota)
}

async function sendGroup(tx, roster, device, keys, { group, id, packets }, now, notify) {
  const peers = new Set(keys.map(k => k.peer))
  if (packets.length !== peers.size || packets.some(p => !peers.has(p.peer)))
    throw new Failure(409, 'group_changed')
  const sender = roster.devices[device].epoch
  const marker = 'dchat_expiring/group_' + group + '_' + sender + '_' + id
  if (await tx.get(marker)) return {}
  await charge(tx, device, packets.length, now)
  const expiresAt = new Date(now + DAY)
  tx.set(marker, { expiresAt })
  for (const { peer, packet } of packets) {
    tx.set(feed(roster.devices[peer]) + '/' + randomUUID(), {
      peer: device, sender, group, messageId: id, packet, deliverUntil: expiresAt, expiresAt
    })
    notify.push(roster.devices[peer].epoch)
  }
  return {}
}

// The original path remains authoritative for direct messages. A receipt
// points at it, so either version can acknowledge without a second ciphertext.
async function sendDirect(tx, device, from, to, link, { id, packet }, now, notify) {
  const path = direct(from, to, link) + '/' + id
  if (await tx.get(path)) return {}
  await charge(tx, device, 1, now)
  const expiresAt = new Date(now + DAY)
  const row = { packet, deliverUntil: expiresAt, expiresAt }
  if (link) {
    row.receipt = randomUUID()
    tx.set(feed(to) + '/' + row.receipt, {
      peer: device, sender: from.epoch, link: link.id, messageId: id, deliverUntil: expiresAt, expiresAt
    })
    notify.push(to.epoch)
  }
  tx.set(path, row)
  return {}
}

async function acknowledge(tx, path, to, ids) {
  const refs = ids.map(id => path + '/' + id)
  const messages = await Promise.all(refs.map(ref => tx.get(ref)))
  messages.forEach((message, i) => {
    if (!message?.packet) return
    const marker = { expiresAt: message.expiresAt }
    tx.set(refs[i], marker)
    if (message.receipt) tx.set(feed(to) + '/' + message.receipt, marker)
  })
  return {}
}

// Before the receipt index was introduced, unacknowledged packets only lived
// under per-sender paths. Scan a bounded page of those paths on upgrade.
// Preserve both deadlines and the original document for old poll/ack clients.
async function upgradeInbox(tx, roster, people, me, own, now, slots) {
  const cursor = roster.feedUpgrade[me.epoch]
  if (cursor === undefined || !slots) return []
  const sources = []
  for (const user of people.values()) {
    const link = roster.links?.[pair(own.epoch, user.profile.epoch)]
    if (!link?.accepted) continue
    for (const peer of user.devices) if (peer > cursor) sources.push({ peer, link })
  }
  sources.sort((a, b) => a.peer < b.peer ? -1 : 1)
  const pending = await Promise.all(sources.slice(0, 12).map(async ({ peer, link }) => {
    const from = roster.devices[peer]
    const path = direct(from, me, link)
    const rows = await tx.live(path, new Date(now), 10)
    return { from, path, rows, peer, link }
  }))
  const messages = []
  let done = 0
  for (const { from, path, rows, peer, link } of pending) {
    for (const { id, ...row } of rows) {
      if (row.receipt || !row.packet) continue
      const receipt = randomUUID()
      tx.set(path + '/' + id, { ...row, receipt })
      tx.set(feed(me) + '/' + receipt, {
        peer, sender: from.epoch, link: link.id, messageId: id,
        deliverUntil: row.deliverUntil, expiresAt: row.expiresAt
      })
      messages.push({ receipt, peer, id, link: link.id, packet: row.packet })
      if (messages.length === slots) break
    }
    // A full page may have older packets behind it. Resume here after ACK.
    if (rows.length === 10 || messages.length === slots) break
    roster.feedUpgrade[me.epoch] = peer
    done++
  }
  if (done === sources.length) delete roster.feedUpgrade[me.epoch]
  if (done || !sources.length) tx.set('dchat_control/members', roster)
  return messages
}

async function inbox(tx, roster, people, device, own, receipts, now) {
  const me = roster.devices[device]
  const path = feed(me)
  const rows = receipts
    ? await Promise.all(receipts.map(async id => ({ ...await tx.get(path + '/' + id), id })))
    : await tx.live(path, new Date(now), 10)
  const groups = groupsFor(roster, people, own)
  const removals = new Map()
  const messages = await Promise.all(rows.map(async row => {
    const { id: receipt, peer, sender, messageId: id, group, link, expiresAt } = row
    if (!sender) return // Unknown or already acknowledged.
    // Invalid entries are retired so an old relationship can't block newer
    // traffic at the head of the feed. All reads precede all writes.
    const ref = path + '/' + receipt
    removals.set(ref, { expiresAt })
    const from = roster.devices[peer]
    const user = people.get(owner(roster, peer))
    if (!user || from?.epoch !== sender) return
    let packet
    if (group) {
      const current = groups.find(g => g.id === group)
      if (!current?.members.some(member => member.devices.includes(peer))) return
      packet = row.packet
    } else {
      const current = roster.links?.[pair(own.epoch, user.profile.epoch)]
      if (!current?.accepted || current.id !== link) return
      const source = direct(from, me, current) + '/' + id
      const original = await tx.get(source)
      if (original?.receipt !== receipt) return
      packet = original.packet
      if (receipts) removals.set(source, { expiresAt })
    }
    if (!receipts && packet) {
      removals.delete(ref)
      return { receipt, peer, id, packet, ...(group ? { group } : { link }) }
    }
  }))
  const result = messages.filter(Boolean)
  if (!receipts) result.push(...await upgradeInbox(tx, roster, people, me, own, now, 10 - result.length))
  for (const [ref, marker] of removals) tx.set(ref, marker)
  return receipts ? {} : { messages: result }
}

export async function deliver(tx, action, body, roster, people, device, own, now, notify) {
  if (action === 'inbox' || action === 'inbox_ack')
    return inbox(tx, roster, people, device, own, body.receipts, now)
  if (action === 'group_keys' || action === 'group_send') {
    const keys = keysFor(roster, people, device, own, body.group)
    return action === 'group_keys' ? { keys } : sendGroup(tx, roster, device, keys, body, now, notify)
  }
  const me = roster.devices[device]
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
  if (action === 'send') return sendDirect(tx, device, me, peer, link, body, now, notify)
  const path = direct(peer, me, link)
  if (action === 'ack') return acknowledge(tx, path, me, body.ids)
  const rows = await tx.live(path, new Date(now), 10)
  return { messages: rows.map(({ id, packet }) => ({ id, packet })) }
}
