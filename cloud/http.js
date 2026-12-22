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

async function readBody(req) {
  if (req.headers['content-type']?.split(';')[0].toLowerCase() !== 'application/json')
    throw new Failure(415, 'json_required')
  const bytes = []
  let size = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_BODY) throw new Failure(413, 'too_large')
    bytes.push(chunk)
  }
  return parseJSON(Buffer.concat(bytes))
}

export function mailboxServer(dispatch) {
  let requests = 0
  let minute
  return createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/health') return respond(res, 200, { ok: true })
      const now = Math.floor(Date.now() / 60_000)
      if (minute !== now) {
        minute = now
        requests = 0
      }
      if (++requests > 1200) throw new Failure(429, 'rate_limit')
      const route = /^\/v1\/(enroll|key|send|poll|ack|leave)$/.exec(req.url)
      if (!route || req.method !== 'POST') throw new Failure(404, 'not_found')
      const result = await dispatch(route[1], await readBody(req))
      respond(res, 200, result)
    } catch (error) {
      req.resume()
      if (error instanceof Failure) respond(res, error.status, { error: error.message })
      else respond(res, 503, { error: 'unavailable' })
    }
  })
}
