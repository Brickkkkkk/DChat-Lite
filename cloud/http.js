import { createServer } from 'node:http'
import { Failure, parseJSON } from './protocol.js'

const MAX_BODY = 18 * 1024

function respond(res, status, value) {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  })
  res.end(JSON.stringify(value))
}

async function readBody(req, limit) {
  if (req.headers['content-type']?.split(';')[0].toLowerCase() !== 'application/json')
    throw new Failure(415, 'json_required')
  const bytes = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > limit) throw new Failure(413, 'too_large')
    bytes.push(chunk)
  }
  return parseJSON(Buffer.concat(bytes))
}

export function mailboxServer(dispatch, clock = Date.now) {
  let requests = 0
  let enrollments = 0
  let minute
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    try {
      if (req.headers.origin === 'https://appassets.androidplatform.net') {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin)
        res.setHeader('Vary', 'Origin')
        if (req.method === 'OPTIONS' && req.url.startsWith('/v1/')) {
          res.setHeader('Access-Control-Allow-Methods', 'POST')
          res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
          res.setHeader('Access-Control-Max-Age', '600')
          res.writeHead(204)
          return res.end()
        }
      }
      if (req.method === 'GET' && req.url === '/health') {
        res.setHeader('X-DeepChat-Email-Code', '1')
        return respond(res, 200, { ok: true })
      }
      const now = Math.floor(clock() / 60_000)
      if (minute !== now) {
        minute = now
        requests = 0
        enrollments = 0
      }
      const route = /^\/v1\/(email_captcha|email_start|email_login|revoke|enroll|key|send|poll|ack|leave|profile|directory|request|accept|decline|cancel|remove|group_create|group_leave|group_keys|group_send|inbox|inbox_ack)$/.exec(req.url)
      if (!route || req.method !== 'POST') throw new Failure(404, 'not_found')
      // Reject bursts before parsing bodies or checking signatures. Separate
      // the public registration budget so it can't consume the chat budget.
      if ((route[1] === 'enroll' || route[1].startsWith('email_')) ? ++enrollments > 30 : ++requests > 1200)
        throw new Failure(429, 'rate_limit')
      const result = await dispatch(route[1], await readBody(req, route[1] === 'group_send' ? 514 * 1024 : MAX_BODY))
      respond(res, 200, result)
    } catch (error) {
      req.resume()
      if (error instanceof Failure) respond(res, error.status, { error: error.message })
      else respond(res, 503, { error: 'unavailable' })
    }
  })
}
