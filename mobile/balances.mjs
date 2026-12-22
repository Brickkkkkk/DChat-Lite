// Local, read-only provider probes. Errors, command output, raw account IDs
// and credentials must stay on the computer, outside chat and phone responses.
import childProcess from 'node:child_process'
import { isAbsolute } from 'node:path'
import { money } from './dsh-wallet.mjs'

const maxBytes = 256 * 1024
const codexSource = 'Codex · ChatGPT'
const agySource = 'Antigravity'
const apiSource = 'DeepSeek API'
const unavailable = (source, note) => ({ source, items: [], note })

function deadline(signal, ms) {
  const limit = AbortSignal.timeout(ms)
  return signal ? AbortSignal.any([signal, limit]) : limit
}

// CLI sign-in stays with the vendor. Don't pass unrelated API keys, paired
// device tokens, or Node preload options to the quota subprocess.
function cliOptions(cwd) {
  const env = {}
  for (const name of [
    'HOME', 'USERPROFILE', 'USER', 'USERNAME', 'PATH', 'SYSTEMROOT', 'LOCALAPPDATA',
    'APPDATA', 'TMP', 'TEMP', 'TMPDIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME',
    'XDG_RUNTIME_DIR', 'LANG', 'CODEX_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY'
  ]) {
    if (process.env[name]) env[name] = process.env[name]
  }
  return { cwd, env, shell: false, windowsHide: true }
}

// Read only the initialize and rate limit responses. In particular, never
// create an agent thread or consume a rate-limit reset credit.
function codexLimits({ command, cwd }, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const child = childProcess.spawn(command, ['app-server', '--listen', 'stdio://'], {
      ...cliOptions(cwd), stdio: ['pipe', 'pipe', 'ignore']
    })
    let buffer = ''
    let bytes = 0
    let expected = 1
    let done = false
    function finish(data) {
      if (done) return
      done = true
      signal.removeEventListener('abort', fail)
      child.stdin.destroy()
      child.stdout.destroy()
      if (child.exitCode === null) child.kill('SIGKILL')
      if (data) resolve(data)
      else reject(new Error('No Codex quota'))
    }
    const fail = () => finish()
    const send = message => child.stdin.write(JSON.stringify(message) + '\n')
    signal.addEventListener('abort', fail, { once: true })
    child.once('error', fail)
    child.once('close', fail)
    child.stdin.on('error', fail)
    child.stdout.on('error', fail)
    child.stdout.setEncoding('utf8').on('data', chunk => {
      bytes += Buffer.byteLength(chunk)
      if (done || bytes > maxBytes) return fail()
      buffer += chunk
      const parts = buffer.split('\n')
      buffer = parts.pop()
      for (const line of parts) {
        let packet
        try { packet = JSON.parse(line) } catch { continue }
        if (packet?.id !== expected || packet.method) continue
        if (packet.error || !packet.result) return fail()
        if (expected === 2) return finish(packet.result)
        expected = 2
        send({ method: 'initialized' })
        send({ id: expected, method: 'account/rateLimits/read' })
      }
    })
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'deepchat', version: '1.0.0' } } })
  })
}

function decimal(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null
  return /^\d{1,16}(?:\.\d{1,12})?$/.test(String(value)) ? String(value) : null
}

function windowItem(label, percent, reset) {
  const remainingPercent = Math.round(percent * 1e6) / 1e6
  const display = percent > 0 && percent < 0.01 ? '<0.01' : percent > 99.99 && percent < 100
    ? '>99.99' : String(Math.round(percent * 100) / 100)
  return withReset({ label, value: display + '%', remainingPercent }, reset)
}

function withReset(item, reset) {
  // The Antigravity CLI can report the Unix epoch for unused windows.
  if (Number.isSafeInteger(reset) && reset > 0 && reset <= 8640000000000000) item.resetsAt = reset
  return item
}

function duration(mins, fallback) {
  if (!Number.isSafeInteger(mins) || mins <= 0 || mins > 525600) return fallback
  if (mins === 10080) return '7 天'
  if (mins % 1440 === 0) return mins / 1440 + ' 天'
  return mins % 60 === 0 ? mins / 60 + ' 小时' : mins + ' 分钟'
}

function parseCodex(result) {
  // The default bucket appears twice in recent CLIs. Credits and resets
  // belong to the account, not to each model with an independent window.
  const buckets = result.rateLimitsByLimitId ?? {}
  const account = buckets.codex ?? result.rateLimits
  const items = []
  const add = (bucket, prefix) => {
    for (const [key, label] of [['primary', '主额度'], ['secondary', '次额度']]) {
      const w = bucket?.[key]
      if (!Number.isFinite(w?.usedPercent) || w.usedPercent < 0) continue
      const reset = Number.isSafeInteger(w.resetsAt) ? w.resetsAt * 1000 : null
      items.push(windowItem(prefix + duration(w.windowDurationMins, label), Math.max(0, 100 - w.usedPercent), reset))
    }
  }
  add(account, '')
  const individual = account?.individualLimit
  if (Number.isFinite(individual?.remainingPercent) && individual.remainingPercent >= 0 && individual.remainingPercent <= 100) {
    items.push(windowItem('个人用量上限', individual.remainingPercent, individual.resetsAt * 1000))
  }
  const credits = account?.credits ?? result.rateLimits?.credits
  const balance = decimal(credits?.balance)
  if (credits?.unlimited === true || balance !== null) {
    items.push({ label: '账户积分', value: credits?.unlimited === true ? '不限' : balance + ' 积分' })
  }
  const count = result.rateLimitResetCredits?.availableCount
  if (Number.isSafeInteger(count) && count >= 0) items.push({ label: '可用重置次数', value: count + ' 次' })
  let group = 0
  for (const [key, bucket] of Object.entries(buckets)) {
    if (key === 'codex' || bucket === account || key === account?.limitId || bucket?.limitId === 'codex') continue
    if (++group > 6) break
    const name = /spark/i.test(key) ? 'Spark' : '模型组 ' + group
    add(bucket, name + ' · ')
  }
  return items.length ? { source: codexSource, items } : unavailable(codexSource, '当前登录方式未返回可用额度')
}

function runAgy({ command, cwd }, args, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    childProcess.execFile(command, args, {
      ...cliOptions(cwd), signal, maxBuffer: maxBytes, killSignal: 'SIGKILL'
    }, (err, stdout) => {
      if (err) reject(new Error('No quota response'))
      else resolve(stdout)
    })
  })
}

function agyCommand(output, name) {
  const result = JSON.parse(output)
  if (result?.status !== 'SUCCESS' || result.command?.name !== name ||
      result.num_turns !== 0 || (result.usage?.total_tokens ?? 0) !== 0) return null
  return result.command.data
}

function category(name, index) {
  // Never forward arbitrary CLI labels. They can include account identifiers.
  if (/^gemini\b/i.test(name)) return /argon/i.test(name) ? 'Gemini Argon' : 'Gemini'
  if (/^claude\b/i.test(name)) return /\bgpt\b/i.test(name) ? 'Claude / GPT' : 'Claude'
  if (/^gpt\b/i.test(name)) return 'GPT'
  return '模型组 ' + (index + 1)
}

async function antigravity(config, signal) {
  const version = await runAgy(config, ['--version'], signal)
  const parts = version.match(/\bv?(\d+)\.(\d+)\.(\d+)\b/i)
  if (!parts || Number(parts[1]) !== 1 || Number(parts[2]) < 5 ||
      (Number(parts[2]) === 5 && Number(parts[3]) < 22)) {
    return unavailable(agySource, '需要可识别的 Antigravity CLI 1.5.22 或更新的 1.x 版本')
  }
  // Older CLIs could emit remaining_amount: 0 for an absent count.
  const reliableZero = Number(parts[2]) > 5 || Number(parts[3]) >= 28
  const usage = agyCommand(await runAgy(config, ['usage', '--json'], signal), 'usage')
  const items = []
  if (Array.isArray(usage?.groups)) {
    for (const [index, group] of usage.groups.slice(0, 6).entries()) {
      if (group?.disabled || !Array.isArray(group?.buckets)) continue
      for (const bucket of group.buckets.slice(0, 4)) {
        if (bucket?.disabled) continue
        const period = { weekly: '7 天', '5h': '5 小时', daily: '每日' }[bucket?.window]
        const label = category(group.name, index) + ' · ' + (typeof period === 'string' ? period : '额度')
        const reset = typeof bucket?.reset_time === 'string' ? Date.parse(bucket.reset_time) : null
        const fraction = bucket?.remaining_fraction
        const amount = decimal(bucket?.remaining_amount)
        if (Number.isFinite(fraction) && fraction >= 0 && fraction <= 1) {
          items.push(windowItem(label, fraction * 100, reset))
        } else if (amount !== null && (Number(amount) > 0 || reliableZero)) {
          items.push(withReset({ label, value: '余 ' + amount }, reset))
        } else if (Number.isSafeInteger(bucket?.remaining_count) && bucket.remaining_count >= 0) {
          items.push(withReset({ label, value: bucket.remaining_count + ' 次' }, reset))
        }
      }
    }
  }
  if (!items.length) return unavailable(agySource, '当前登录方式未返回可用额度')
  // Only after both a supported CLI and a zero-turn built-in command have
  // been positively identified. Never run a free-form fallback prompt.
  try {
    const raw = await runAgy(config, ['-p', '/credits', '--output-format', 'json'], deadline(signal, 4500))
    const credits = decimal(agyCommand(raw, 'credits')?.remaining_credits)
    if (credits !== null) items.push({ label: 'AI 积分', value: credits + ' 积分' })
  } catch {
    // Credits are optional. Preserve model quotas if the account lacks them.
    signal.throwIfAborted()
  }
  return { source: agySource, items }
}

async function deepSeek(envName, signal) {
  if (typeof envName !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(envName) ||
      !Object.hasOwn(process.env, envName) || !process.env[envName]) {
    return unavailable(apiSource, '未配置本机 DeepSeek API 余额查询')
  }
  const response = await fetch('https://api.deepseek.com/user/balance', {
    headers: { Authorization: 'Bearer ' + process.env[envName] },
    redirect: 'error', cache: 'no-store', signal
  })
  if (!response.ok) {
    await response.body?.cancel()
    return unavailable(apiSource, '请在电脑上检查 DeepSeek API 授权及网络')
  }
  const { balance_infos: rows } = await response.json()
  const items = []
  if (Array.isArray(rows)) {
    for (const row of rows.slice(0, 2)) {
      // The provider's total already includes any grant. Never add them.
      for (const [key, label] of [['total_balance', '可用余额'], ['topped_up_balance', '充值余额'], ['granted_balance', '赠金余额']]) {
        const value = money(row?.currency, row?.[key])
        if (value) items.push({ label, value })
      }
    }
  }
  return items.length ? { source: apiSource, items, note: '以配置的 API 账户为准' }
    : unavailable(apiSource, '未返回可确认的 API 余额')
}

/** A local config selects the provider and key name. Never accept these from a phone. */
export async function readBalance(config, signal) {
  const source = config.kind === 'codex' ? codexSource :
    config.kind === 'antigravity' ? agySource : config.kind === 'dsh' ? apiSource : null
  if (!source) return unavailable('未知来源', '不支持此账户')
  try {
    const timer = deadline(signal, 15000)
    timer.throwIfAborted()
    if (config.kind === 'dsh') return await deepSeek(config.apiKeyEnv, timer)
    if (!isAbsolute(config.command)) return unavailable(source, '未配置本机客户端')
    if (config.kind === 'antigravity') return await antigravity(config, timer)
    return parseCodex(await codexLimits(config, timer))
  } catch {
    return unavailable(source, '暂时无法查询，请检查本机登录状态和网络')
  }
}
