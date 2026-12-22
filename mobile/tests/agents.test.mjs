import assert from 'node:assert/strict'
import { chmod, copyFile, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { createAgent } from '../agents.mjs'

async function fake(t, kind, apiKeyEnv) {
  const cwd = await mkdtemp(join(tmpdir(), 'deepchat agents '))
  const filename = join(cwd, { codex: 'app-server', antigravity: 'acp', dsh: 'dsh.cjs' }[kind])
  await copyFile(new URL('./fixtures/agent.cjs', import.meta.url), filename)
  await chmod(filename, 0o700)
  // Node reads a script in this private fixture directory instead of invoking
  // an installed agent. DSH's --profile requires a POSIX executable shim.
  const command = kind === 'dsh' ? filename : process.execPath
  const a = createAgent({ kind, command, cwd, apiKeyEnv })
  t.after(async () => {
    a.close()
    await rm(cwd, { force: true, recursive: true, maxRetries: 4 })
  })
  return a
}

test('reject relative and unsupported commands', () => {
  assert.throws(() => createAgent({ kind: 'codex', command: 'codex', cwd: tmpdir() }))
  assert.throws(() => createAgent({ kind: 'constructor', command: process.execPath, cwd: tmpdir() }))
})

for (const kind of ['codex', 'antigravity', 'dsh']) {
  test(kind + ' isolated sessions, ordered prompts and declined callbacks', {
    skip: kind === 'dsh' && process.platform === 'win32',
    timeout: 20_000,
  }, async t => {
    const a = await fake(t, kind)
    const b = await fake(t, kind)
    process.env.DEEPCHAT_TEST_SECRET = 'fake'
    process.env.DCHAT_TEST_SECRET = 'fake'
    t.after(() => {
      delete process.env.DEEPCHAT_TEST_SECRET
      delete process.env.DCHAT_TEST_SECRET
    })
    const first = a.send('第一条')
    await assert.rejects(a.send('并行'), /等待/)
    assert.equal(await first, '完成 1')
    assert.equal(await a.send('PERMISSIONS'), '完成 2')
    assert.equal(await b.send('/command $(anything)'), '完成 1')
    assert.equal(await a.send('LONG'), '好'.repeat(1999) + '…')
    await assert.rejects(a.send('STOP'), /未能完成/)
    await assert.rejects(a.send('EMPTY'), /没有返回文字/)
  })
}

test('RPC failures, crashes and oversized frames never expose diagnostics', { timeout: 20_000 }, async t => {
  const a = await fake(t, 'codex')
  await assert.rejects(a.send('FAIL'), { message: 'Agent 未能完成回复，请在电脑端检查登录、权限和剩余额度。' })
  await assert.rejects(a.send('CRASH'), /无法连接/)
  await assert.rejects(a.send('FLOOD'), /无法连接/)
  assert.equal(await a.send('reconnect'), '完成 1')
})

test('abort and revocation reject pending prompts without auto-replay', { timeout: 20_000 }, async t => {
  const a = await fake(t, 'antigravity')
  const ctl = new AbortController()
  const pending = a.send('HANG', ctl.signal)
  ctl.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  await assert.rejects(a.send('no', ctl.signal), { name: 'AbortError' })
  assert.equal(await a.send('new process'), '完成 1')
  const hang = a.send('HANG')
  a.close()
  await assert.rejects(hang, { name: 'AbortError' })
  await assert.rejects(a.send('after close'), { name: 'AbortError' })
})

test('only an explicitly selected local API wallet is forwarded to DSH', {
  skip: process.platform === 'win32', timeout: 20_000,
}, async t => {
  process.env.DEEPCHAT_FIXTURE_KEY = 'selected-test-key'
  t.after(() => { delete process.env.DEEPCHAT_FIXTURE_KEY })
  const a = await fake(t, 'dsh', 'DEEPCHAT_FIXTURE_KEY')
  assert.equal(await a.send('WALLET'), '完成 1')
  const b = await fake(t, 'codex', 'DEEPCHAT_FIXTURE_KEY')
  assert.equal(await b.send('hello'), '完成 1')
})

test('deadlines stop stalled agents and clean up the transport', { timeout: 20_000 }, async t => {
  const a = await fake(t, 'codex')
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const stalled = a.send('HANG')
  t.mock.timers.tick(120_001)
  await assert.rejects(stalled, /超时/)
  t.mock.timers.reset()
  assert.equal(await a.send('recovered'), '完成 1')
})
