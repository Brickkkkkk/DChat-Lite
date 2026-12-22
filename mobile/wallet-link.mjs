// Local bridge between an explicitly selected DSH desktop wallet and the
// authenticated phone service. No listener on the network or browser API.
import { randomUUID } from 'node:crypto'
import { lstatSync, readFileSync, unlinkSync, unwatchFile, watchFile, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { money, readDshWallet } from './dsh-wallet.mjs'

const dir = join(homedir(), '.deepchat-mobile')
const requestName = 'wallet-request.json'
const ttl = 8000
const uuid = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/
const source = 'DSH 登录账户'
const unavailable = () => ({ source, items: [], note: '请确认 DSH 桌面端已登录并启用新版 DeepChat 插件' })

// On Windows the current user's profile ACL provides isolation. Refuse links,
// unexpected file types, oversized files or shared permissions on Unix.
function privatePath(path, directory = false) {
  const s = lstatSync(path, { throwIfNoEntry: false })
  if (!s) return false
  if (!(directory ? s.isDirectory() : s.isFile() && s.nlink === 1 && s.size <= 2048) ||
      (process.platform !== 'win32' && (s.uid !== process.getuid() || (s.mode & 0o077)))) {
    throw new Error('无法确认本机请求目录权限')
  }
  return true
}

function read(path) {
  if (!privatePath(path)) return null
  return JSON.parse(readFileSync(path, 'utf8'))
}

function fresh(request) {
  if (!Number.isSafeInteger(request?.at) || typeof request.id !== 'string' || !uuid.test(request.id)) return false
  const age = Date.now() - request.at
  return age >= 0 && age < ttl
}

function write(path, message) {
  writeFileSync(path, JSON.stringify(message), { flag: 'wx', mode: 0o600 })
}

function remove(path) {
  try { unlinkSync(path) } catch {}
}

function replyPath(directory, id) {
  return join(directory, 'wallet-' + id + '.json')
}

function hostVersion() {
  // The Electron desktop host supplies the same release version as its UI.
  // This reads the installed program manifest, never the user's profile.
  if (!process.resourcesPath) return undefined
  try {
    const manifest = join(process.resourcesPath, 'app.asar', 'package.json')
    const { name, version } = JSON.parse(readFileSync(manifest, 'utf8'))
    if (name === '@deepseek-ai/dsh-desktop' && typeof version === 'string') return version
  } catch {}
}

function normalize(message, id) {
  if (message?.id !== id || !Array.isArray(message.items)) return unavailable()
  const items = []
  for (const item of message.items.slice(0, 4)) {
    if (!['充值余额', '赠金余额'].includes(item?.label)) continue
    if (typeof item.value !== 'string') continue
    const currency = item.value[0] === '¥' ? 'CNY' : item.value[0] === '$' ? 'USD' : null
    const value = money(currency, item.value.slice(1))
    if (value) items.push({ label: item.label, value })
  }
  return items.length ? { source, items } : unavailable()
}

// Only the phone server writes requests, after local configuration and
// verification of a paired phone. Simultaneous refreshes are coalesced there.
export async function requestWallet(directory = dir, signal) {
  const request = { id: randomUUID(), at: Date.now() }
  const path = join(directory, requestName)
  const reply = replyPath(directory, request.id)
  let created = false
  try {
    if (signal?.aborted || !privatePath(directory, true)) return unavailable()
    if (privatePath(path)) {
      const prior = read(path)
      if (typeof prior?.id !== 'string' || !uuid.test(prior.id) || !Number.isSafeInteger(prior.at) ||
          Date.now() - prior.at < ttl) return unavailable()
      remove(replyPath(directory, prior.id))
      unlinkSync(path)
    }
    write(path, request)
    created = true
    while (!signal?.aborted && fresh(request)) {
      await wait(100, undefined, { signal })
      if (signal?.aborted || !fresh(request) || !privatePath(directory, true)) break
      if (privatePath(reply)) return normalize(read(reply), request.id)
    }
  } catch {
    // Neither filesystem paths nor native errors are forwarded.
  } finally {
    if (created) {
      try { if (read(path)?.id === request.id) remove(path) } catch {}
      remove(reply)
    }
  }
  return unavailable()
}

// A watch alone never starts DSH, creates files or queries an account.
export function watchWallet(ctx, { directory = dir, interval = 1200, version } = {}) {
  const path = join(directory, requestName)
  const controller = new AbortController()
  const { signal } = controller
  const pending = new Map()
  let lastId
  async function respond() {
    try {
      if (signal.aborted || !privatePath(directory, true)) return
      const request = read(path)
      if (!fresh(request) || lastId === request.id) return
      lastId = request.id
      const reply = replyPath(directory, request.id)
      if (privatePath(reply)) return
      const { items } = await readDshWallet(ctx, { enabled: true, version: version ?? hostVersion(), signal })
      if (signal.aborted || !fresh(request) || !privatePath(directory, true) || read(path)?.id !== request.id) return
      write(reply, { id: request.id, items })
      const timer = setTimeout(() => {
        pending.delete(reply)
        remove(reply)
      }, ttl)
      timer.unref()
      pending.set(reply, timer)
    } catch {}
  }
  watchFile(path, { persistent: false, interval }, respond)
  void respond()
  function dispose() {
    controller.abort()
    unwatchFile(path, respond)
    for (const [reply, timer] of pending) {
      clearTimeout(timer)
      remove(reply)
    }
    pending.clear()
  }
  ctx.on('dispose', dispose)
  return dispose
}
