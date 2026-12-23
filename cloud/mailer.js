// The deployment ID and signing key are a single Secret Manager value.
// Never forward the POST (including the code) through a redirect.
import { createHmac, randomBytes } from 'node:crypto'

export function codeSender(raw, request = fetch) {
  if (!raw) return null
  let config
  try { config = JSON.parse(raw) } catch { return null }
  if (config?.type !== 'google' || typeof config.deployment !== 'string' ||
      !/^[a-zA-Z0-9_-]{30,256}$/.test(config.deployment) ||
      typeof config.key !== 'string' || !/^[0-9a-f]{64}$/.test(config.key) || /^0+$/.test(config.key)) return null
  const url = 'https://script.google.com/macros/s/' + config.deployment + '/exec'
  return async (email, code) => {
    const nonce = randomBytes(16).toString('hex')
    const payload = JSON.stringify({ nonce, at: Date.now(), email, code })
    const signature = createHmac('sha256', config.key).update(payload).digest('hex')
    const signal = AbortSignal.timeout(6500)
    const reject = () => { throw new Error('Email delivery unavailable') }
    let r = await request(url, {
      method: 'POST', signal, redirect: 'manual', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ payload, signature })
    })
    // Apps Script ContentService hosts the result at a temporary, read-only URL.
    if (r.status === 302 || r.status === 303) {
      const dest = new URL(r.headers.get('location'))
      if (dest.origin !== 'https://script.googleusercontent.com' || dest.username ||
          dest.password || dest.pathname !== '/macros/echo') reject()
      r = await request(dest.href, { method: 'GET', signal, redirect: 'error' })
    }
    if (!r.ok) reject()
    const result = await r.json()
    if (result?.ok !== true || result.nonce !== nonce) reject()
  }
}
