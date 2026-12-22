#!/usr/bin/env node
// No credentials or network. Behaves like a small Codex / ACP stdio peer.
const assert = require('node:assert/strict')
const { basename } = require('node:path')
const { createInterface } = require('node:readline')
const agent = basename(process.argv[1])
const codex = agent === 'app-server'
assert.deepEqual(process.argv.slice(2), codex ? ['--listen', 'stdio://'] :
  agent === 'acp' ? ['--sandbox'] : ['--profile', 'acp'])
assert(!process.env.DEEPCHAT_TEST_SECRET)
assert(!process.env.DCHAT_TEST_SECRET)
for (const key of ['OPENAI_API_KEY', 'CODEX_API_KEY', 'GEMINI_API_KEY', 'DEEPCHAT_FIXTURE_KEY']) {
  assert(!process.env[key])
}
console.error('sensitive-stderr')
console.log('human-readable startup banner')
let count = 0
let ready = false
let denied = 0
let awaiting
const write = packet => console.log(JSON.stringify(codex ? packet : { jsonrpc: '2.0', ...packet }))
const notify = (method, params) => write({ method, params })
const lines = createInterface({ input: process.stdin })
lines.on('line', line => {
  const { id, method, params, result, error, jsonrpc } = JSON.parse(line)
  assert.equal(jsonrpc, codex ? undefined : '2.0')
  const respond = value => write({ id, result: value })
  switch (method) {
    case 'initialize':
      assert(!ready)
      if (!codex) {
        assert.equal(params.protocolVersion, 1)
        assert.deepEqual(params.clientCapabilities, {})
      }
      respond(codex ? { userAgent: 'fake' } : { protocolVersion: 1 })
      break
    case 'initialized':
      assert(codex)
      ready = true
      break
    case 'thread/start':
      assert(ready)
      assert.equal(params.sandbox, 'read-only')
      assert.equal(params.approvalPolicy, 'never')
      assert(params.ephemeral && params.developerInstructions.includes('three short lines'))
      respond({ thread: { id: 't' }, sandbox: { type: 'readOnly', networkAccess: false }, approvalPolicy: 'never' })
      break
    case 'session/new':
      assert(!ready)
      assert.deepEqual(params.mcpServers, [])
      ready = true
      respond({ sessionId: 's', modes: { currentModeId: 'auto' } })
      break
    case 'session/set_mode':
      assert.equal(agent, 'acp')
      assert.deepEqual(params, { sessionId: 's', modeId: 'default' })
      respond({})
      break
    case 'turn/start':
    case 'session/prompt': {
      assert(ready)
      assert.equal(codex ? params.threadId : params.sessionId, codex ? 't' : 's')
      const text = codex ? params.input[0].text : params.prompt[0].text
      if (text.endsWith('WALLET')) assert.equal(process.env.DEEPSEEK_API_KEY, 'selected-test-key')
      else assert(!process.env.DEEPSEEK_API_KEY)
      if (codex) {
        assert.equal(params.approvalPolicy, 'never')
        assert.deepEqual(params.sandboxPolicy, { type: 'readOnly', networkAccess: false })
      } else assert(text.startsWith('Reply in the user'))
      count++
      if (text.endsWith('HANG')) return
      if (text.endsWith('CRASH')) process.exit(1)
      if (text.endsWith('FLOOD')) return process.stdout.write('x'.repeat(3 * 1024 * 1024))
      if (text.endsWith('FAIL')) return write({ id, error: { code: -1, message: 'sensitive-rpc-error' } })
      if (text.endsWith('PERMISSIONS')) {
        denied = 0
        awaiting = () => answer(text, respond)
        const callbacks = codex ? ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'] :
          ['session/request_permission', 'fs/read_text_file', 'terminal/create']
        callbacks.forEach((method, i) => write({ method, id: i + 1, params: {} }))
        return
      }
      answer(text, respond)
      break
    }
    case undefined:
      if (codex) assert.deepEqual(result, id === 3 ? { permissions: {}, scope: 'turn' } : { decision: 'decline' })
      else if (id === 1) assert.deepEqual(result, { outcome: { outcome: 'cancelled' } })
      else assert.equal(error.code, -32601)
      if (++denied === 3) awaiting()
      break
    default: throw new Error('unexpected request')
  }
})
function answer(text, respond) {
  const reply = text.endsWith('LONG') ? '好'.repeat(4000) : '完成 ' + count
  if (codex) {
    const turn = { id: 'turn-' + count }
    const event = { threadId: 't', turnId: turn.id }
    const item = { type: 'agentMessage', phase: 'final_answer', text: reply }
    if (count % 2 === 1) respond({ turn })
    notify('item/completed', { ...event, item: { type: 'reasoning', text: 'sensitive-thought' } })
    notify('item/completed', { ...event, item: { ...item, phase: 'commentary', text: 'sensitive-commentary' } })
    if (!text.endsWith('EMPTY')) notify('item/completed', { ...event, item })
    notify('item/completed', { ...event, turnId: 'other', item: { ...item, text: 'stale-answer' } })
    notify('item/completed', { ...event, threadId: 'other', item: { ...item, text: 'another-thread' } })
    notify('turn/completed', { threadId: 't', turn: { ...turn, status: text.endsWith('STOP') ? 'failed' : 'completed' } })
    if (count % 2 === 0) respond({ turn })
  } else {
    const update = (sessionUpdate, messageId, part, sessionId = 's') => notify('session/update',
      { sessionId, update: { sessionUpdate, messageId, content: { type: 'text', text: part } } })
    update('agent_thought_chunk', 'private', 'sensitive-thought')
    update('tool_call', 'tool', 'sensitive-tool-output')
    if (!text.endsWith('EMPTY')) {
      update('agent_message_chunk', '1', 'interim')
      update('agent_message_chunk', '2', reply.slice(0, 1))
      update('agent_message_chunk', '2', reply.slice(1))
    }
    update('agent_message_chunk', '3', 'another-session', 'foreign')
    respond({ stopReason: text.endsWith('STOP') ? 'cancelled' : 'end_turn' })
  }
}
