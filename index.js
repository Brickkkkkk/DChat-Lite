// The local DSH entry never reads a conversation. The optional wallet bridge
// answers short-lived local requests with amounts only.
import { watchWallet } from './mobile/wallet-link.mjs'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

export const name = 'dsh-plugin-dchat-lite'
export const inject = ['webServer']

const executable = fileURLToPath(new URL(
  process.platform === 'win32' ? './bin/dchat-lite.exe' : './bin/dchat-lite', import.meta.url
))
const run = promisify(execFile)
const route = '/api/dchat-lite/start'

function localRequest(req, peer) {
  const remote = req.socket?.remoteAddress
  const host = req.headers.host || ''
  // DSH's desktop protocol authenticates the owner, checks the dsh-app
  // origin, and then strips Origin and Sec-Fetch-Site before forwarding.
  // A missing Origin alone is never enough to start a process.
  const desktop = peer?.principal?.kind === 'owner'
    && req.headers.origin === undefined && req.headers['sec-fetch-site'] === undefined
    && req.headers['x-dchat-desktop'] === 'dsh-app://app'
  return ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remote)
    && /^(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i.test(host)
    && (desktop || ['http://' + host, 'https://' + host].includes(req.headers.origin))
    && req.headers['x-dchat-lite'] === 'open'
    && (!req.headers['sec-fetch-site'] || req.headers['sec-fetch-site'] === 'same-origin')
}

export function apply(ctx) {
  ctx.inject?.(['deepseekAccount'], accountCtx => { watchWallet(accountCtx) })
  let starting
  const dispose = ctx.webServer.register({
    kind: 'exact', path: route, auth: 'required',
    async handler(req, res, peer) {
      const reply = (status) => {
        res.writeHead(status, { 'cache-control': 'no-store' })
        res.end()
      }
      if (req.method !== 'POST') return reply(405)
      if (!localRequest(req, peer) || req.url !== route) return reply(403)
      // Never pass request values into the executable or expose the host's working directory.
      try {
        starting ??= run(executable, ['start'], {
          shell: false, windowsHide: true, timeout: 20000, maxBuffer: 16384,
          cwd: fileURLToPath(new URL('.', import.meta.url))
        }).finally(() => { starting = undefined })
        await starting
        reply(204)
      } catch {
        reply(503)
      }
    }
  })
  if (typeof dispose === 'function') ctx.on('dispose', dispose)
}
