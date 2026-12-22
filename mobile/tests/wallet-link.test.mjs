import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import {
  chmodSync, lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync,
  symlinkSync, writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { requestWallet, watchWallet } from '../wallet-link.mjs'

const fixture = { status: 'ready', value: [{ currency: 'CNY', balance: '2.50', id: 'private' }],
  bonusWallets: [{ currency: 'USD', balance: '1.00' }], email: 'private' }

function local(t, respond = async () => fixture) {
  const directory = mkdtempSync(join(tmpdir(), 'deepchat-wallet-'))
  const ctx = new EventEmitter()
  const getBalance = t.mock.fn(respond)
  ctx.deepseekAccount = { getBalance }
  t.after(() => {
    ctx.emit('dispose')
    rmSync(directory, { force: true, recursive: true })
  })
  const path = join(directory, 'wallet-request.json')
  const watch = () => watchWallet(ctx, { directory, interval: 30 })
  const entries = () => readdirSync(directory)
  return { directory, ctx, getBalance, path, watch, entries }
}

test('DSH host remains idle until a fresh explicit request, replies once and leaves no files', async t => {
  const { directory, getBalance, path, watch, entries } = local(t)
  watch()
  await wait(80)
  assert.deepEqual(entries(), [])
  assert.equal(getBalance.mock.callCount(), 0)
  const result = requestWallet(directory, AbortSignal.timeout(2500))
  if (process.platform !== 'win32') assert.equal(lstatSync(path).mode & 0o777, 0o600)
  assert.deepEqual(await result, {
    source: 'DSH 登录账户',
    items: [{ label: '充值余额', value: '¥2.50' }, { label: '赠金余额', value: '$1.00' }]
  })
  assert.equal(getBalance.mock.callCount(), 1)
  assert.deepEqual(entries(), [])
})

test('stale requests do not query DSH and startup recovers from stale temporary files', async t => {
  const { directory, getBalance, path, watch, entries } = local(t)
  const id = randomUUID()
  const stale = join(directory, 'wallet-' + id + '.json')
  writeFileSync(path, JSON.stringify({ id, at: Date.now() - 10000 }), { mode: 0o600 })
  writeFileSync(stale, JSON.stringify({ id, items: [] }), { mode: 0o600 })
  watch()
  await wait(60)
  assert.equal(getBalance.mock.callCount(), 0)
  const result = await requestWallet(directory, AbortSignal.timeout(2500))
  assert.equal(getBalance.mock.callCount(), 1)
  assert.equal(result.items[0].value, '¥2.50')
  assert.deepEqual(entries(), [])
})

test('request cancellation prevents delayed DSH results from being written', async t => {
  let finish
  const controller = new AbortController()
  const { directory, entries, watch, getBalance } = local(t, () => {
    controller.abort()
    return new Promise(resolve => { finish = resolve })
  })
  watch()
  const result = await requestWallet(directory, AbortSignal.any([controller.signal, AbortSignal.timeout(2500)]))
  assert.equal(getBalance.mock.callCount(), 1)
  assert.deepEqual(result.items, [])
  finish(fixture)
  await wait(30)
  assert.deepEqual(entries(), [])
})

test('DSH host strips private fields from its response and removes it on disposal', async t => {
  const { directory, ctx, getBalance, path, watch, entries } = local(t)
  const id = randomUUID()
  writeFileSync(path, JSON.stringify({ id, at: Date.now() }), { mode: 0o600 })
  const response = join(directory, 'wallet-' + id + '.json')
  watch()
  await wait(60)
  assert.equal(getBalance.mock.callCount(), 1)
  const data = readFileSync(response, 'utf8')
  assert(!data.includes('private'))
  assert.deepEqual(Object.keys(JSON.parse(data)), ['id', 'items'])
  if (process.platform !== 'win32') assert.equal(lstatSync(response).mode & 0o777, 0o600)
  ctx.emit('dispose')
  assert.deepEqual(entries(), ['wallet-request.json'])
  writeFileSync(path, JSON.stringify({ id: randomUUID(), at: Date.now() }), { mode: 0o600 })
  await wait(90)
  assert.equal(getBalance.mock.callCount(), 1)
})

test('request file never selects a response path or opts in by an invalid id', async t => {
  const { directory, path, watch, entries, getBalance } = local(t)
  writeFileSync(path, JSON.stringify({ id: '../outside', at: Date.now() }), { mode: 0o600 })
  watch()
  const result = await requestWallet(directory)
  assert.deepEqual(result.items, [])
  assert.equal(getBalance.mock.callCount(), 0)
  assert.deepEqual(entries(), ['wallet-request.json'])
})

test('untrusted file response cannot inject wallet labels, login or unsupported units', async t => {
  const { directory, path, entries } = local(t)
  const pending = requestWallet(directory, AbortSignal.timeout(2500))
  const { id } = JSON.parse(readFileSync(path, 'utf8'))
  writeFileSync(join(directory, 'wallet-' + id + '.json'), JSON.stringify({ id, note: 'secret', items: [
    { label: 'secret', value: '¥2.00' },
    { label: '赠金余额', value: '$not-a-number' },
    { label: '充值余额', value: '¥0.50', id: 'secret' }
  ] }), { mode: 0o600 })
  assert.deepEqual(await pending, { source: 'DSH 登录账户', items: [{ label: '充值余额', value: '¥0.50' }] })
  assert.deepEqual(entries(), [])
})

test('refuses a shared directory or symlink request', { skip: process.platform === 'win32' }, async t => {
  const { directory, path, watch, getBalance, entries } = local(t)
  chmodSync(directory, 0o755)
  assert.deepEqual((await requestWallet(directory)).items, [])
  assert.deepEqual(entries(), [])
  chmodSync(directory, 0o700)
  const other = join(directory, 'elsewhere.json')
  writeFileSync(other, JSON.stringify({ id: randomUUID(), at: Date.now() }), { mode: 0o600 })
  symlinkSync(other, path)
  watch()
  assert.deepEqual((await requestWallet(directory)).items, [])
  assert.equal(getBalance.mock.callCount(), 0)
  assert(lstatSync(path).isSymbolicLink())
})
