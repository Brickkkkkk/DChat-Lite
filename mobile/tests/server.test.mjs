// Exercise the actual HTTP boundary using WebCrypto, temporary public-key
// registries, and fake local providers. No agent, credential or relay needed.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, webcrypto } from 'node:crypto'
import { once } from 'node:events'
import { request } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registry, originOf } from '../pairing.mjs'
import { createMobile } from '../server.mjs'

const home = 'https://phone.example.test'
const api = '/api/mobile'
const example = [
  { kind: 'codex', command: '/local-only/codex', cwd: '/local-only/a', account: 'Shared' },
  { kind: 'dsh', command: '/local-only/dsh', cwd: '/local-only/b' },
  { kind: 'antigravity', command: '/local-only/agy', cwd: '/local-only/c' },
]

async function profile(t) {
  const dir = await mkdtemp(join(tmpdir(), 'deepchat-phone-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 4 }))
  return dir
}

async function start(t, overrides = {}, providers = {}) {
  const config = {
    directory: await profile(t), url: 'https://laptop.example.test', port: 0, origins: [home],
    name: 'Laptop', agents: example, ...overrides,
  }
  const host = createMobile(config, {
    open: () => ({ async send() { return 'test' }, close() {} }),
    balance: async () => ({ source: 'test', items: [] }),
    desktopWallet: async () => ({ source: 'test', items: [] }),
    ...providers,
  })
  host.http.listen(0, '127.0.0.1')
  await once(host.http, 'listening')
  t.after(() => host.close())
  function call(data, status = 200, { method = 'POST', path = api, origin = home, headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = request({
        hostname: '127.0.0.1', port: host.http.address().port, method, path,
        headers: { host: new URL(config.url).host, origin, 'content-type': 'application/json', ...headers },
        signal: AbortSignal.timeout(8000),
      }, async res => {
        try {
          const chunks = []
          for await (const chunk of res) chunks.push(chunk)
          const raw = Buffer.concat(chunks).toString()
          assert.equal(res.statusCode, status, method + ' ' + path)
          assert.equal(res.headers['cache-control'], 'no-store')
          assert.doesNotMatch(raw, /local-only|secret-marker/)
          const json = res.headers['content-type']?.includes('application/json') ? JSON.parse(raw) : null
          resolve({ json, raw, headers: res.headers })
        } catch (error) { reject(error) }
      })
      req.on('error', reject)
      req.end(data === undefined ? undefined : JSON.stringify(data))
    })
  }
  return { ...host, config, call }
}

async function device() {
  const { subtle } = webcrypto
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
  const key = Buffer.from(await subtle.exportKey('spki', pair.publicKey)).toString('base64url')
  async function sign(value) {
    const bytes = new TextEncoder().encode(JSON.stringify(value))
    const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, bytes)
    return Buffer.from(sig).toString('base64url')
  }
  return { key, sign }
}

async function link(server, browser) {
  const { key, sign } = browser || await device()
  const ticket = { action: 'pair', code: server.issue(), key }
  const { json: { phone: id, host } } = await server.call(ticket)
  const challenge = { action: 'challenge', id }
  async function packet(action = 'state', payload = {}) {
    const { json: { nonce } } = await server.call(challenge)
    const signature = await sign(['deepchat-mobile-v1', host.id, id, home, nonce, action, payload])
    return { action, id, nonce, payload, signature }
  }
  async function send(action, payload, status) {
    return (await server.call(await packet(action, payload), status)).json
  }
  return { host, ticket, challenge, id, packet, send }
}

test('static assets, host validation, CORS and request bounds', async t => {
  const { call } = await start(t)
  const page = await call(undefined, 200, { method: 'GET', path: '/' })
  assert.match(page.raw, /DeepChat/)
  assert.match(page.headers['content-security-policy'], /frame-ancestors 'none'/)
  assert.equal(page.headers['referrer-policy'], 'no-referrer')
  for (const path of ['/app.js', '/api.js', '/style.css', '/manifest.webmanifest', '/sw.js', '/logo.png']) {
    await call(undefined, 200, { method: 'GET', path })
  }
  await call(undefined, 404, { method: 'GET', path: '/phones.json' })
  await call(undefined, 403, { method: 'GET', path: '/', headers: { host: 'wrong.test' } })
  const preflight = await call(undefined, 204, { method: 'OPTIONS' })
  assert.equal(preflight.headers['access-control-allow-origin'], home)
  assert.equal(preflight.headers['access-control-allow-methods'], 'POST')
  const blocked = await call({}, 403, { origin: 'https://wrong.test' })
  assert(!blocked.headers['access-control-allow-origin'])
  await call(undefined, 405, { method: 'GET' })
  await call({}, 415, { headers: { 'content-type': 'text/plain' } })
  await call([], 400)
  await call({ text: 'z'.repeat(33000) }, 413)
  await call({ action: 'state' }, 401)
  for (const invalid of ['http://remote.test', 'https://remote.test/path', 'https://user@remote.test']) {
    assert.throws(() => originOf(invalid))
  }
  assert.equal(originOf('http://127.0.0.1:5000/'), 'http://127.0.0.1:5000')
})

test('one-use pairing and signed requests bound to the phone, action, payload and origin', async t => {
  const host = await start(t)
  const alice = await link(host)
  await host.call(alice.ticket, 403)
  const secondDevice = await device()
  const bob = await link(host, secondDevice)
  await host.call(alice.challenge, 401, { origin: host.config.url })
  const read = await alice.packet()
  await host.call(read)
  await host.call(read, 401)
  const wrongKey = await alice.packet()
  wrongKey.signature = await secondDevice.sign([
    'deepchat-mobile-v1', alice.host.id, alice.id, home, wrongKey.nonce, 'state', {},
  ])
  await host.call(wrongKey, 401)
  await host.call({ ...await alice.packet(), id: bob.id }, 401)
  await host.call({ ...await alice.packet(), action: 'forget' }, 401)
  await host.call({ ...await alice.packet('send', { kind: 'dsh' }), payload: { kind: 'codex' } }, 401)
  assert.equal(host.list().length, 2)
  const before = await bob.packet()
  host.revoke(bob.id)
  await host.call(before, 401)
  await host.call(bob.challenge, 401)
  assert.deepEqual(await alice.send('forget'), { ok: true })
  assert.deepEqual(host.list(), [])
})

test('pairing expiry, challenge expiry and host configuration changes', async t => {
  const directory = await profile(t)
  let time = 500
  const scope = { url: home, agents: example }
  const db = registry({ directory, scope, now: () => time })
  const { key, sign } = await device()
  const code = db.issue()
  time += 300_001
  assert.throws(() => db.pair(home, { code, key }), { status: 403 })
  assert.throws(() => db.pair(home, { code: db.issue(), key: 'invalid' }), { status: 400 })
  const id = db.pair(home, { code: db.issue(), key })
  const nonce = db.challenge(home, id)
  const signature = await sign(['deepchat-mobile-v1', db.id, id, home, nonce, 'state', {}])
  time += 45_001
  assert.throws(() => db.authorize(home, { id, nonce, action: 'state', payload: {}, signature }), { status: 401 })
  const restarted = registry({ directory, scope })
  assert.equal(restarted.id, db.id)
  assert.equal(restarted.list()[0].active, true)
  const changed = registry({ directory, scope: { ...scope, agents: example.slice(1) } })
  assert.equal(changed.list()[0].active, false)
  assert.throws(() => changed.challenge(home, id), { status: 401 })
  const raw = await readFile(join(directory, 'phones.json'), 'utf8')
  assert.doesNotMatch(raw, /privateKey|local-only|signature|nonce/)
})

test('two computers share an account alias, not messages or agent instances', async t => {
  const browser = await device()
  const opened = []
  const first = await start(t, {}, { open(agent) {
    opened.push(agent)
    return { async send(text) { return 'reply ' + text }, close() {} }
  } })
  const second = await start(t, { url: 'https://pc.example.test', name: 'PC' })
  const a = await link(first, browser)
  const b = await link(second, browser)
  const other = await link(first)
  assert.notEqual(a.host.id, b.host.id)
  assert.equal(a.host.agents[0].account, b.host.agents[0].account)
  const payload = { kind: 'codex', text: '我的消息', requestId: randomUUID(), command: 'ignored', cwd: 'ignored' }
  await a.send('send', payload)
  await a.send('send', payload)
  const own = await a.send('state')
  assert.deepEqual(opened, [example[0]])
  assert.deepEqual(own.agents[0].messages.map(m => m.text), ['我的消息', 'reply 我的消息'])
  const known = { codex:own.agents[0].revision }
  assert.ok(known.codex)
  assert.equal((await a.send('state', { known })).agents[0].messages, undefined)
  assert.deepEqual(own.agents[1].messages, [])
  for (const phone of [other, b]) assert.deepEqual((await phone.send('state')).agents[0].messages, [])
  await a.send('send', { ...payload, kind: 'unknown' }, 404)
  await a.send('send', { ...payload, text: ' '.repeat(3) }, 400)
  await a.send('send', { ...payload, text: '💡'.repeat(2001) }, 400)
  const reset = await a.send('reset', { kind: 'codex', known })
  assert.notEqual(reset.agents[0].revision, known.codex)
  assert.deepEqual(reset.agents[0].messages, [])
})

test('polling a pending agent, cancellation, delayed replies and revocation', async t => {
  const turns = []
  const host = await start(t, {}, { open() {
    const turn = Promise.withResolvers()
    turns.push(turn)
    return {
      send(_text, signal) { turn.signal = signal; return turn.promise },
      close() { turn.closed = true },
    }
  } })
  const phone = await link(host)
  const message = () => ({ kind: 'dsh', text: 'working', requestId: randomUUID() })
  await phone.send('send', message())
  assert.equal((await phone.send('state')).agents[1].busy, true)
  await phone.send('send', message(), 409)
  const cancelled = await phone.send('cancel', { kind: 'dsh' })
  assert.equal(cancelled.agents[1].busy, false)
  assert(turns[0].closed && turns[0].signal.aborted)
  turns[0].resolve('secret-marker')
  await phone.send('send', message())
  assert.equal((await phone.send('state')).agents[1].messages.length, 3)
  host.revoke(phone.id)
  assert(turns[1].closed && turns[1].signal.aborted)
  turns[1].resolve('secret-marker')
  await host.call(phone.challenge, 401)
})

test('wallet probes are explicit, coalesced, cached and recheck authorization after waiting', { timeout: 12000 }, async t => {
  const calls = []
  const started = Promise.withResolvers()
  const waiting = Promise.withResolvers()
  const server = await start(t, {}, {
    async desktopWallet() {
      calls.push('desktop')
      started.resolve()
      return waiting.promise
    },
    async balance(agent) {
      calls.push(agent.kind)
      if (agent.kind === 'antigravity') throw new Error('secret-marker')
      return { source: 'codex', items: [{ unit: 'percent', remaining: 25 }] }
    },
  })
  const a = await link(server)
  const b = await link(server)
  await a.send('state')
  assert.equal(calls.length, 0)
  const valid = await b.packet('balances')
  const old = a.send('balances', {}, 401)
  await started.promise
  const received = once(server.http, 'request')
  const current = server.call(valid)
  await received
  server.revoke(a.id)
  waiting.resolve({ source: 'desktop', items: [{ unit: 'CNY', remaining: 8 }] })
  await old
  const { json: { agents } } = await current
  assert.equal(agents[0].balance.items[0].remaining, 25)
  assert.equal(agents[1].balance.items[0].unit, 'CNY')
  assert.deepEqual(agents[2].balance.items, [])
  await b.send('balances')
  assert.deepEqual(calls.sort(), ['antigravity', 'codex', 'desktop'])
})

test('the local API source wins over phone-supplied options and failed refresh keeps its timestamp', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const dsh = { ...example[1], apiKeyEnv: 'LOCAL_TEST_WALLET' }
  let calls = 0
  const server = await start(t, { agents: [dsh] }, {
    async balance(agent) {
      assert.equal(agent.apiKeyEnv, dsh.apiKeyEnv)
      if (++calls > 1) throw new Error('secret-marker')
      return { source: 'DeepSeek API', items: [{ unit: 'CNY', remaining: 8 }] }
    },
  })
  const a = await link(server)
  const first = (await a.send('balances', { apiKeyEnv: 'IGNORED' })).agents[0].balance
  assert.equal(first.source, 'DeepSeek API')
  assert.equal(first.updatedAt, now)
  now += 31_000
  const old = (await a.send('balances')).agents[0].balance
  assert.deepEqual(old.items, first.items)
  assert.equal(old.updatedAt, first.updatedAt)
  assert.match(old.note, /上次/)
  assert.equal(calls, 2)
})

test('recent history is bounded, private errors stay on the computer', async t => {
  const server = await start(t, { agents: [example[0]] }, {
    open() {
      return {
        async send(text) {
          if (text === 'failed') throw new Error('secret-marker')
          return 'reply ' + text
        },
        close() {},
      }
    },
  })
  const a = await link(server)
  for (let i = 0; i < 22; ++i) {
    await a.send('send', { kind: 'codex', text: String(i), requestId: randomUUID() })
  }
  const history = (await a.send('state')).agents[0].messages
  assert(history.length > 0 && history.length <= 40)
  assert.equal(history.at(-1).text, 'reply 21')
  await a.send('send', { kind: 'codex', text: 'failed', requestId: randomUUID() })
  const latest = (await a.send('state')).agents[0]
  assert.equal(latest.busy, false)
  assert.equal(latest.messages.at(-1).role, 'error')
})
