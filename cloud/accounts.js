import { randomBytes } from 'node:crypto'
import { Failure } from './protocol.js'

const DAY = 86_400_000
const DEFAULT = Object.freeze({ devices: 20, accounts: 20, admissions: 5, mail: 5 })
const TRIAL = Object.freeze({ devices: 120, accounts: 80, admissions: 15, mail: 30 })
export const capacity = publicTrial => publicTrial ? TRIAL : DEFAULT
const MAX_ACCOUNT_DEVICES = 5

export const recent = (times, now) => (times ?? []).filter(t => t > now - DAY)
export const pair = (a, b) => a < b ? a + '_' + b : b + '_' + a
export const legacy = auth => !auth || auth.mode === 'invite'

// Legacy owners are raw device keys. The prefix keeps account identifiers
// and public keys in disjoint namespaces; neither account IDs nor email
// addresses are returned to clients.
const accountId = account => '@' + account
const bindingPath = device => 'dchat_control/binding_' + device

export function owner(roster, device) {
  const entry = roster.devices[device]
  return entry?.account ? accountId(entry.account) : device
}

export function profiles(roster) {
  return [...Object.values(roster.devices).filter(d => !d.account),
    ...Object.values(roster.accounts ?? {})]
}

// This filtered view also gates delivery and friend-code searches. A change
// to the allowlist takes effect without waiting for an enrollment cache miss.
export function users(roster, auth) {
  const result = new Map()
  for (const [account, profile] of Object.entries(roster.accounts ?? {})) {
    if (auth?.allowed(account)) result.set(accountId(account), { profile, devices: [] })
  }
  for (const [device, entry] of Object.entries(roster.devices)) {
    if (entry.account) result.get(accountId(entry.account))?.devices.push(device)
    else if (legacy(auth)) result.set(device, { profile: entry, devices: [device] })
  }
  for (const user of result.values()) {
    const { devices, profile } = user
    devices.sort()
    const index = devices.indexOf(profile.peer)
    if (index > 0) devices.unshift(...devices.splice(index, 1))
    // A dormant friend still has an address for relationship operations,
    // but its empty device list cannot be used for delivery.
    user.peer = devices[0] ?? profile.peer
  }
  return result
}

export function setName(roster, profile, name) {
  if (!profile.code) {
    const codes = new Set(profiles(roster).map(v => v.code))
    do { profile.code = randomBytes(8).toString('hex') } while (codes.has(profile.code))
  }
  profile.name = name
}

function admit(roster, now, limits = DEFAULT) {
  if (Object.keys(roster.devices).length >= limits.devices) throw new Failure(409, 'device_limit')
  const admissions = recent(roster.admissions, now)
  if (admissions.length >= limits.admissions) throw new Failure(429, 'registration_limit')
  roster.admissions = [...admissions, now]
}

export async function enroll(tx, roster, device, { box, keySig, invitation, name }, now) {
  const path = 'dchat_expiring/invite_' + invitation.id
  if (await tx.get(path)) throw new Failure(409, 'invite_used')
  const current = roster.devices[device]
  if (current?.account || await tx.get(bindingPath(device))) throw new Failure(409, 'device_conflict')
  if (!current) {
    admit(roster, now)
    roster.devices[device] = { box, keySig, epoch: invitation.id }
  } else if (current.box !== box) {
    throw new Failure(409, 'device_conflict')
  }
  if (name !== undefined) setName(roster, roster.devices[device], name)
  tx.set(path, { expiresAt: invitation.expiresAt })
}

function migrate(roster, device, account) {
  const id = accountId(account)
  // The profile retains the old relationship epoch. Only the initiator
  // and abuse-control counters used raw device IDs in v0.5.
  for (const link of Object.values(roster.links ?? {})) {
    if (link.from === device) link.from = id
  }
  if (roster.attempts?.[device]) {
    roster.attempts[id] = roster.attempts[device]
    delete roster.attempts[device]
  }
  for (const [key, until] of Object.entries(roster.cooldowns ?? {})) {
    const [a, b] = key.split('_')
    if (a !== device && b !== device) continue
    roster.cooldowns[pair(id, a === device ? b : a)] = until
    delete roster.cooldowns[key]
  }
}

export async function login(tx, roster, device, { box, keySig, name }, { account, grant }, now, limits = DEFAULT) {
  const path = 'dchat_expiring/login_' + grant
  if (await tx.get(path)) throw new Failure(409, 'replay')
  // Never recycle a former friend's public key into another account. The
  // binding survives leave and revoke, independently of the active roster.
  const binding = await tx.get(bindingPath(device))
  const current = roster.devices[device]
  roster.accounts ??= {}
  let profile = roster.accounts[account]
  if ((binding && binding.account !== account) || (current && current.box !== box)
    || (current?.account && current.account !== account) || (current && !current.account && profile))
    throw new Failure(409, 'device_conflict')
  if (!current) {
    if (Object.values(roster.devices).filter(v => v.account === account).length >= MAX_ACCOUNT_DEVICES)
      throw new Failure(409, 'device_limit')
    admit(roster, now, limits)
  }
  if (!profile) {
    if (Object.keys(roster.accounts).length >= limits.accounts) throw new Failure(409, 'account_limit')
    profile = { epoch: current?.epoch ?? randomBytes(16).toString('hex'), peer: device }
    if (current?.code) profile.code = current.code
    setName(roster, profile, current?.name ?? name ?? 'DeepChat')
    if (current) migrate(roster, device, account)
    roster.accounts[account] = profile
  }
  if (roster.devices[profile.peer]?.account !== account) profile.peer = device
  roster.devices[device] = { account, box, keySig, epoch: current?.epoch ?? randomBytes(16).toString('hex') }
  if (!binding) tx.set(bindingPath(device), { account })
  tx.set(path, { expiresAt: new Date(now + DAY) })
}

export function detach(roster, device) {
  const { account } = roster.devices[device]
  delete roster.devices[device]
  if (account && roster.accounts[account].peer === device) {
    const next = Object.keys(roster.devices).filter(id => roster.devices[id].account === account).sort()
    roster.accounts[account].peer = next[0] ?? device
  }
}
