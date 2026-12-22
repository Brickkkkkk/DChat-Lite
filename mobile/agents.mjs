// One instance per paired phone and contact. No prompts in process arguments,
// no history replay, no user-facing stderr, tool output, or raw RPC failures.
import { spawn } from 'node:child_process'
import { isAbsolute } from 'node:path'

const CLIENT = { name: 'deepchat-mobile', version: '1.0.0' }
const ARGS = {
  codex: ['app-server', '--listen', 'stdio://'],
  dsh: ['--profile', 'acp'],
  antigravity: ['acp', '--sandbox'],
}
const BRIEF = 'Reply in the user’s language. Lead with the answer. Default to three short lines. ' +
  'Read only what this request needs. Do not change files, execute commands, ' +
  'send messages, or disclose secrets, internal reasoning or raw tool output.'
const MAX_FRAME = 2 * 1024 * 1024
const MAX_REPLY = 2000
const DISCONNECTED = '无法连接本机 Agent，请检查客户端安装和登录状态。'
const FAILED = 'Agent 未能完成回复，请在电脑端检查登录、权限和剩余额度。'
const TIMEOUT = 'Agent 响应超时，已关闭本次会话。'

// Pass the local CLI's normal login/config locations, never the pairing
// server's credentials, inherited shell hooks, or unrelated service secrets.
function environment(kind, apiKeyEnv) {
  const env = {}
  for (const key of [
    'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
    'TMP', 'TEMP', 'TMPDIR', 'SYSTEMROOT', 'WINDIR', 'APPDATA', 'LOCALAPPDATA',
    'USERPROFILE', 'USERNAME', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA',
    'HOMEDRIVE', 'HOMEPATH', 'PATHEXT', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME',
    'XDG_DATA_HOME', 'XDG_RUNTIME_DIR', 'XDG_STATE_HOME', 'SSL_CERT_FILE',
    'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'ALL_PROXY', 'NODE_EXTRA_CA_CERTS',
  ]) {
    if (process.env[key]) env[key] = process.env[key]
  }
  if (kind === 'codex' && process.env.CODEX_HOME) env.CODEX_HOME = process.env.CODEX_HOME
  if (kind === 'dsh' && process.env.DSH_HOME) env.DSH_HOME = process.env.DSH_HOME
  // The desktop config selects the optional DeepSeek API wallet. DSH still
  // needs the corresponding provider configured in its own ACP profile.
  if (kind === 'dsh' && typeof apiKeyEnv === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(apiKeyEnv)
      && Object.hasOwn(process.env, apiKeyEnv) && process.env[apiKeyEnv]) {
    env.DEEPSEEK_API_KEY = process.env[apiKeyEnv]
  }
  return env
}

function brief(text) {
  // Preserve newlines but strip terminal control characters and bidi overrides.
  const clean = text.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  if (!clean) throw new Error('Agent 没有返回文字回复。')
  const chars = Array.from(clean.slice(0, MAX_REPLY * 2 + 2))
  return chars.length > MAX_REPLY ? chars.slice(0, MAX_REPLY - 1).join('') + '…' : clean
}

// Deny every approval. ACP may still run tools pre-authorized by the local
// CLI's policy. No file, terminal or custom tool endpoints are implemented.
function deny(method) {
  switch (method) {
    case 'session/request_permission': return { outcome: { outcome: 'cancelled' } }
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval': return { decision: 'decline' }
    case 'item/permissions/requestApproval': return { permissions: {}, scope: 'turn' }
    default: return null
  }
}

// Exactly one RPC pending at any time. A Codex turn remains pending after
// turn/start returns its ID, until the matching turn/completed notification.
function connect(kind, command, cwd, apiKeyEnv) {
  const codex = kind === 'codex'
  let child
  try {
    child = spawn(command, ARGS[kind], {
      cwd, env: environment(kind, apiKeyEnv), shell: false, windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'], detached: process.platform !== 'win32',
    })
  } catch { throw new Error(DISCONNECTED) }
  let closed = false
  let pending
  let serial = 0
  let session
  let partial = ''
  function kill(signal) {
    if (child.pid && child.exitCode == null && child.signalCode == null) {
      try {
        if (process.platform === 'win32') child.kill(signal)
        else process.kill(-child.pid, signal)
      } catch { /* already gone */ }
    }
  }
  function stop(error = new Error(DISCONNECTED)) {
    if (closed) return
    closed = true
    pending?.reject(error)
    pending = null
    partial = ''
    child.stdin.destroy()
    child.stdout.destroy()
    kill('SIGTERM')
    const force = setTimeout(() => kill('SIGKILL'), 1500)
    force.unref()
  }
  child.on('error', () => stop())
  child.on('close', () => stop())
  child.stdin.on('error', () => stop())
  child.stdout.on('error', () => stop())
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    if (closed) return
    const lines = (partial + chunk).split('\n')
    partial = lines.pop()
    if (partial.length > MAX_FRAME) return stop()
    for (const line of lines) {
      if (closed || line.length > MAX_FRAME) return stop()
      // Some CLI versions also print a human-readable startup banner.
      if (!line.trimStart().startsWith('{')) continue
      let msg
      try { msg = JSON.parse(line) } catch { continue }
      receive(msg)
    }
  })

  function write(packet) {
    if (!closed) child.stdin.write(JSON.stringify(codex ? packet : { jsonrpc: '2.0', ...packet }) + '\n')
  }
  function request(method, params) {
    return new Promise((resolve, reject) => {
      if (closed || pending) return reject(new Error(DISCONNECTED))
      const id = ++serial
      pending = { id, method, resolve, reject, text: '', turns: new Map() }
      write({ id, method, params })
    })
  }
  function finish(value) {
    const { resolve } = pending
    pending = null
    resolve(value)
  }
  function receive(msg) {
    if (msg.method && msg.id != null) {
      const result = deny(msg.method)
      write(result ? { id: msg.id, result } : { id: msg.id, error: { code: -32601, message: 'Unsupported method' } })
      return
    }
    const p = pending
    if (!p) return
    if (!msg.method) {
      if (msg.id !== p.id) return
      if (msg.error || !msg.result) return stop(new Error(FAILED))
      if (p.method === 'session/prompt') {
        if (msg.result.stopReason !== 'end_turn') return stop(new Error(FAILED))
        return finish(p.text)
      }
      if (p.method !== 'turn/start') return finish(msg.result)
      p.turnId = msg.result.turn?.id
      if (!p.turnId) return stop(new Error(FAILED))
    } else if (p.method === 'session/prompt' && msg.method === 'session/update') {
      const { sessionId, update } = msg.params || {}
      if (sessionId !== session || !update) return
      if (update.sessionUpdate === 'tool_call') p.text = ''
      if (update.sessionUpdate !== 'agent_message_chunk' || update.content?.type !== 'text') return
      if (update.messageId && update.messageId !== p.messageId) {
        p.messageId = update.messageId
        p.text = ''
      }
      if (typeof update.content.text === 'string' && p.text.length <= MAX_REPLY * 2) {
        p.text += update.content.text.slice(0, MAX_REPLY * 2 + 2)
      }
      return
    } else if (p.method === 'turn/start' && msg.params?.threadId === session) {
      // Some versions emit events before the response to turn/start.
      const { item, turn, turnId } = msg.params
      const id = turnId || turn?.id
      if (!id || (p.turnId && id !== p.turnId)) return
      const data = p.turns.get(id) || {}
      if (msg.method === 'item/completed' && item?.type === 'agentMessage' &&
          item.phase !== 'commentary' && typeof item.text === 'string') {
        data.text = item.text.slice(0, MAX_REPLY * 2 + 2)
      } else if (msg.method === 'turn/completed') {
        data.status = turn?.status
      } else return
      p.turns.set(id, data)
      if (p.turns.size > 8) return stop()
    } else return
    const data = p.turns.get(p.turnId)
    if (data?.status === 'completed') finish(data.text || '')
    else if (data?.status) stop(new Error(FAILED))
  }

  async function openSession() {
    if (codex) {
      await request('initialize', { clientInfo: CLIENT })
      write({ method: 'initialized' })
      const result = await request('thread/start', {
        cwd, ephemeral: true, sandbox: 'read-only', approvalPolicy: 'never',
        developerInstructions: BRIEF, config: { web_search: 'disabled', mcp_servers: {} },
      })
      if (result.sandbox?.type !== 'readOnly' || result.sandbox.networkAccess || result.approvalPolicy !== 'never') {
        throw new Error('Codex 未确认只读模式，已停止。')
      }
      session = result.thread?.id
    } else {
      const hello = await request('initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: CLIENT })
      if (hello.protocolVersion !== 1) throw new Error('Agent 协议版本不兼容。')
      const result = await request('session/new', { cwd, mcpServers: [] })
      session = result.sessionId
      const mode = result.modes?.currentModeId ?? result.configOptions?.find?.(opt => opt.id === 'mode')?.currentValue
      if (kind === 'antigravity' && mode && mode !== 'default' && mode !== 'plan') {
        await request('session/set_mode', { sessionId: session, modeId: 'default' })
      }
    }
    if (typeof session !== 'string' || !session) throw new Error(DISCONNECTED)
  }

  async function prompt(text) {
    if (!session) await openSession()
    if (codex) {
      return request('turn/start', {
        threadId: session, approvalPolicy: 'never', sandboxPolicy: { type: 'readOnly', networkAccess: false },
        input: [{ type: 'text', text, text_elements: [] }],
      })
    }
    // A fixed leading text also prevents untrusted input becoming an ACP slash command.
    return request('session/prompt', {
      sessionId: session, prompt: [{ type: 'text', text: BRIEF + '\n\n' + text }],
    })
  }
  return { stop, prompt, get closed() { return closed } }
}

export function createAgent({ kind, command, cwd, apiKeyEnv }) {
  if (typeof kind !== 'string' || !Object.hasOwn(ARGS, kind) ||
      typeof command !== 'string' || !isAbsolute(command) || typeof cwd !== 'string' || !isAbsolute(cwd) ||
      (process.platform === 'win32' && !/\.exe$/i.test(command))) {
    throw new Error('请在电脑上配置支持的 Agent、程序绝对路径和工作目录。')
  }
  let transport
  let busy = false
  let closed = false
  function cancelled() { return new DOMException('已取消本次对话。', 'AbortError') }
  return {
    async send(text, signal) {
      if (closed || signal?.aborted) throw cancelled()
      if (busy) throw new Error('请等待上一条回复完成。')
      if (typeof text !== 'string' || !text.trim() || text.length > 16_384) throw new Error('请输入适当长度的消息。')
      if (!transport || transport.closed) transport = connect(kind, command, cwd, apiKeyEnv)
      busy = true
      const abort = () => transport.stop(cancelled())
      const timer = setTimeout(() => transport.stop(new Error(TIMEOUT)), 120_000)
      signal?.addEventListener('abort', abort, { once: true })
      try {
        const reply = await transport.prompt(text)
        if (closed || signal?.aborted) throw cancelled()
        return brief(reply)
      } catch (error) {
        transport.stop()
        throw error
      } finally {
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        busy = false
      }
    },
    close() {
      closed = true
      transport?.stop(cancelled())
    },
  }
}
