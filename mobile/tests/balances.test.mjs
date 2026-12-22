import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import { readBalance } from '../balances.mjs'
import { readDshWallet } from '../dsh-wallet.mjs'

// Everything is synthetic. No installed CLI, signed-in profile, network,
// credential or model inference participates in these tests.
const codex = { kind: 'codex', command: process.execPath, cwd: process.cwd() }
const agy = { ...codex, kind: 'antigravity' }
const secret = 'device-private@example.invalid'
const safe = result => assert(!JSON.stringify(result).includes(secret))
const firstReset = 1836000000

function rpc(t, respond) {
  const requests = []
  const child = new EventEmitter()
  child.stdin = new PassThrough()
  child.stdout = new PassThrough()
  child.exitCode = null
  child.kill = () => { child.killed = true }
  child.stdin.on('data', data => {
    const request = JSON.parse(data.toString())
    requests.push(request.method)
    setImmediate(() => {
      if (child.killed) return
      const packet = reply => {
        const frame = JSON.stringify(reply) + '\n'
        child.stdout.write(frame.slice(0, 10))
        child.stdout.write(frame.slice(10))
      }
      if (request.method === 'initialize') packet({ id: request.id, result: { userAgent: secret } })
      if (request.method === 'account/rateLimits/read') respond(request, packet, child)
    })
  })
  const spawn = t.mock.method(childProcess, 'spawn', () => child)
  return { requests, child, spawn }
}

test('Codex returns shared limits once and strips raw metadata and reset identifiers', async t => {
  const basic = {
    limitId: 'codex', limitName: secret,
    primary: { usedPercent: 32, windowDurationMins: 300, resetsAt: firstReset },
    secondary: { usedPercent: 92, windowDurationMins: 10080, resetsAt: null },
    credits: { hasCredits: true, balance: '13.50', unlimited: false }
  }
  const other = { limitId: secret, limitName: secret, primary: { usedPercent: 50, windowDurationMins: 15 } }
  const { requests, child, spawn } = rpc(t, ({ id }, packet) => {
    packet({ method: 'account/updated', params: { account: secret } })
    packet({ id, result: {
      rateLimits: basic, rateLimitsByLimitId: { codex: basic, other },
      rateLimitResetCredits: { availableCount: 2, credits: [{ id: secret }] }
    } })
  })
  const data = await readBalance(codex)
  assert.deepEqual(requests, ['initialize', 'initialized', 'account/rateLimits/read'])
  assert.deepEqual(spawn.mock.calls[0].arguments[1], ['app-server', '--listen', 'stdio://'])
  assert.equal(spawn.mock.calls[0].arguments[2].shell, false)
  assert(child.killed)
  safe(data)
  assert.deepEqual(data.items, [
    { label: '5 小时', value: '68%', remainingPercent: 68, resetsAt: firstReset * 1000 },
    { label: '7 天', value: '8%', remainingPercent: 8 },
    { label: '账户积分', value: '13.50 积分' },
    { label: '可用重置次数', value: '2 次' },
    { label: '模型组 1 · 15 分钟', value: '50%', remainingPercent: 50 }
  ])
})

test('Codex retains real zero but does not coerce null or malformed amounts to zero', async t => {
  rpc(t, ({ id }, packet) => packet({ id, result: { rateLimits: {
    primary: { usedPercent: 100 }, secondary: { usedPercent: null },
    credits: { balance: secret, hasCredits: true }
  } } }))
  const data = await readBalance(codex)
  assert.deepEqual(data.items, [{ label: '主额度', value: '0%', remainingPercent: 0 }])
  safe(data)
})

test('abort terminates a stalled app-server and oversized stdout is discarded', async t => {
  for (const abort of [true, false]) {
    const controller = new AbortController()
    const { child, spawn } = rpc(t, (request, packet, process) => {
      if (abort) controller.abort()
      else process.stdout.write(secret.repeat(10000))
    })
    const data = await readBalance(codex, controller.signal)
    assert(child.killed)
    assert.deepEqual(data.items, [])
    safe(data)
    spawn.mock.restore()
  }
})

function mockAgy(t, version, usage, credits) {
  return t.mock.method(childProcess, 'execFile', (_cmd, args, _options, cb) => {
    const payload = args[0] === '--version' ? version : JSON.stringify(args[0] === 'usage' ? usage : credits)
    setImmediate(() => cb(null, payload))
  })
}
const agyPacket = (name, data) => ({
  status: 'SUCCESS', num_turns: 0, usage: { total_tokens: 0 },
  command: { name, data }, account: secret
})
const usage = agyPacket('usage', { groups: [
  { name: 'Gemini models', buckets: [
    { id: secret, window: '5h', remaining_fraction: 0.49, reset_time: '2026-07-22T15:25:45Z' },
    { window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' }
  ] },
  { name: secret, buckets: [
    { window: 'daily', remaining_count: 0 }, { window: 'daily', remaining_fraction: null }
  ] }
] })

test('Antigravity returns quota windows, count and independent credit balance', async t => {
  const probe = mockAgy(t, 'Antigravity CLI v1.5.22', usage, agyPacket('credits', { remaining_credits: 320, upgrade_uri: secret }))
  const data = await readBalance(agy)
  assert.deepEqual(probe.mock.calls.map(call => call.arguments[1]), [
    ['--version'], ['usage', '--json'], ['-p', '/credits', '--output-format', 'json']
  ])
  safe(data)
  assert.deepEqual(data.items, [
    { label: 'Gemini · 5 小时', value: '49%', remainingPercent: 49, resetsAt: Date.parse('2026-07-22T15:25:45Z') },
    { label: 'Gemini · 7 天', value: '100%', remainingPercent: 100 },
    { label: '模型组 2 · 每日', value: '0 次' },
    { label: 'AI 积分', value: '320 积分' }
  ])
})

test('Antigravity refuses unknown versions and never treats an agent answer as quota', async t => {
  for (const [version, calls] of [['unversioned', 1], ['1.5.21', 1], ['1.5.22', 2]]) {
    const probe = mockAgy(t, version, { ...usage, num_turns: 1 }, {})
    const data = await readBalance(agy)
    assert.deepEqual(data.items, [])
    assert.equal(probe.mock.callCount(), calls)
    probe.mock.restore()
  }
})

test('Antigravity does not discard a successful quota read when credits are unavailable', async t => {
  mockAgy(t, '1.6.1', usage, { status: 'ERROR', error: secret })
  const data = await readBalance(agy)
  safe(data)
  assert.equal(data.items.length, 3)
})

test('Antigravity keeps unitless amounts separate from percentages and ignores ambiguous legacy zero', async t => {
  const limited = agyPacket('usage', { groups: [{ name: 'Claude and GPT models', buckets: [
    { window: '5h', remaining_amount: 12.5 },
    { window: 'weekly', remaining_amount: 0 },
    { window: 'test', remaining_fraction: 0.9, disabled: true }
  ] }] })
  for (const [version, expected] of [['1.5.27', ['余 12.5']], ['1.5.28', ['余 12.5', '余 0']]]) {
    const probe = mockAgy(t, version, limited, {})
    const data = await readBalance(agy)
    assert.deepEqual(data.items.map(row => row.value), expected)
    assert(data.items.every(row => !('remainingPercent' in row)))
    probe.mock.restore()
  }
})

test('DeepSeek API is explicit, only calls its fixed endpoint and never returns credentials', async t => {
  const key = 'DEEPCHAT_SYNTHETIC_WALLET_TEST_KEY'
  const previous = process.env[key]
  process.env[key] = secret
  t.after(() => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  })
  const probe = t.mock.method(globalThis, 'fetch', async () => Response.json({
    is_available: true, account: secret, balance_infos: [
      { currency: 'CNY', total_balance: '36.80', granted_balance: '6.80', topped_up_balance: '30.00' },
      { currency: 'USD', total_balance: '0.0001', granted_balance: null, topped_up_balance: secret }
    ]
  }))
  for (const apiKeyEnv of [undefined, '', 'not-valid', 'toString']) {
    assert.deepEqual((await readBalance({ kind: 'dsh', apiKeyEnv })).items, [])
  }
  assert.equal(probe.mock.callCount(), 0)
  const data = await readBalance({ kind: 'dsh', apiKeyEnv: key })
  assert.equal(probe.mock.callCount(), 1)
  const [url, options] = probe.mock.calls[0].arguments
  assert.equal(url, 'https://api.deepseek.com/user/balance')
  assert.equal(options.redirect, 'error')
  assert.equal(options.headers.Authorization, 'Bearer ' + secret)
  safe(data)
  assert.deepEqual(data.items.map(row => row.value), ['¥36.80', '¥30.00', '¥6.80', '$0.0001'])
})

test('DSH native wallet requires local authorization and uses only the host getBalance method', async t => {
  const getBalance = t.mock.fn(async () => ({
    status: 'ready', profile: secret,
    value: [{ currency: 'CNY', balance: '36.85' }, { currency: 'USD', balance: '0.00' }],
    bonusWallets: [{ currency: 'CNY', balance: '0.005' }, { currency: secret, balance: '3' }]
  }))
  const ctx = { deepseekAccount: { getBalance } }
  assert.deepEqual((await readDshWallet(ctx)).items, [])
  assert.deepEqual((await readDshWallet(ctx, { enabled: 'true' })).items, [])
  assert.equal(getBalance.mock.callCount(), 0)
  const data = await readDshWallet(ctx, { enabled: true, version: '0.3.0-rc.4' })
  assert.equal(getBalance.mock.callCount(), 1)
  assert.deepEqual(getBalance.mock.calls[0].arguments, [{
    version: '0.3.0-rc.4', locale: 'zh-CN', timezoneOffsetSeconds: -new Date().getTimezoneOffset() * 60
  }])
  safe(data)
  assert.deepEqual(data.items.map(row => row.value), ['¥36.85', '$0.00', '¥0.005'])
})

test('DSH sign-out, failed response and transport errors all yield unknown instead of zero', async () => {
  for (const getBalance of [null, () => null, () => ({ status: 'failed' }), () => { throw new Error(secret) }]) {
    const data = await readDshWallet({ deepseekAccount: { getBalance } }, { enabled: true })
    assert.deepEqual(data.items, [])
    assert(data.note)
    safe(data)
  }
})
