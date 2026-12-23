import { createHmac, randomBytes } from 'node:crypto'

// Only Google endpoints receive credentials. Never follow a redirect carrying
// the instance token. Metadata and IAM responses stay inside the process.
const METADATA = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token'
const ORIGIN = /^https:\/\/[a-z][a-z0-9-]{0,61}[a-z0-9](?:\.firebaseio\.com|\.[a-z]+-[a-z]+[0-9]+\.firebasedatabase\.app)$/
const WRITER = /^[a-z][a-z0-9-]{4,28}[a-z0-9]@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/
const SCOPE = ['https://www.googleapis.com/auth/firebase.database', 'https://www.googleapis.com/auth/userinfo.email']
const token = value => typeof value === 'string' && /^[A-Za-z0-9._~+/=-]{1,8192}$/.test(value)
const INITIAL = '0'.repeat(32)

// During an explicitly requested rollout, verify the real runtime identity,
// per-leaf permissions and fan-out before the new revision serves traffic.
// This uses a fresh synthetic channel, never a user's signal or mailbox.
export async function verifySignalDelivery(config, read = fetch) {
  const publisher = createSignals(randomBytes(32), config)
  const epoch = randomBytes(16).toString('hex')
  try {
    const url = await publisher.url(epoch)
    if (!url) throw new Error('Cannot initialize test channel')
    await publisher.publish([epoch])
    const result = await read(url, { redirect: 'error', signal: AbortSignal.timeout(4500) })
    const data = result.ok && await result.json()
    if (typeof data !== 'string' || !/^[0-9a-f]{32}$/.test(data) || data === INITIAL)
      throw new Error('Cannot read updated test channel')
  } finally {
    await publisher.publish([], epoch)
  }
}

function tick() {
  let value
  do { value = randomBytes(16).toString('hex') } while (value === INITIAL)
  return value
}

export function createSignals(key, { origin, writer, request = fetch, clock = Date.now } = {}) {
  if (!origin && !writer) return null
  if (typeof origin !== 'string' || !ORIGIN.test(origin) ||
      (writer && (typeof writer !== 'string' || !WRITER.test(writer))))
    throw new Error('Invalid realtime signal configuration')

  let cached, pending
  async function refresh(signal) {
    const now = clock()
    const metadata = await request(METADATA, {
      signal, redirect: 'error', headers: { 'Metadata-Flavor': 'Google' }
    })
    if (!metadata.ok || metadata.headers.get('metadata-flavor') !== 'Google') {
      await metadata.body?.cancel()
      return
    }
    const { access_token, expires_in } = await metadata.json()
    if (!token(access_token) || !Number.isSafeInteger(expires_in) || expires_in <= 0) return
    if (!writer) return { value: access_token, expires: now + Math.min(3600, expires_in) * 1000 }

    const url = 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' + writer + ':generateAccessToken'
    const iam = await request(url, {
      method: 'POST', signal, redirect: 'error',
      headers: { Authorization: 'Bearer ' + access_token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: SCOPE, lifetime: '1800s' })
    })
    if (!iam.ok) {
      await iam.body?.cancel()
      return
    }
    const { accessToken, expireTime } = await iam.json()
    const expires = Math.min(now + 1800_000, Date.parse(expireTime))
    if (token(accessToken) && expires > now) return { value: accessToken, expires }
  }
  async function credential(signal) {
    if (cached && cached.expires > clock() + 60_000) return cached
    pending ??= refresh(signal).then(next => (cached = next)).finally(() => { pending = undefined })
    return pending
  }
  async function write(method, url, value) {
    try {
      const signal = AbortSignal.timeout(2500)
      const auth = await credential(signal)
      if (!auth) return false
      const headers = { Authorization: 'Bearer ' + auth.value, 'Content-Type': 'application/json' }
      // An overlapping delivery may already have created or changed the value.
      if (method === 'PUT') headers['If-Match'] = 'null_etag'
      // RTDB rejects print=silent on conditional writes (HTTP 400).
      const response = await request(method === 'PUT' ? url : url + '?print=silent', {
        method, redirect: 'error', signal, headers, body: JSON.stringify(value)
      })
      if (response.status === 401 && auth === cached) cached = undefined
      await response.body?.cancel()
      return response.ok || (method === 'PUT' && response.status === 412)
    } catch {
      // Hints are optional. Never log errors that might include credentials.
      return false
    }
  }

  // An enrollment epoch changes on rejoin. Nothing in the reader URL identifies
  // a user, room or device. Even members of one group get independent values.
  const channel = epoch => createHmac('sha256', key).update('deepchat-signal-v1\n' + epoch).digest('hex')
  const initialized = new Map()
  return {
    async url(epoch) {
      const id = channel(epoch)
      const url = origin + '/signals/' + id + '.json'
      // Anonymous listeners are allowed only at an existing leaf. Coalesce
      // initial requests per enrollment, keeping successful ones in memory.
      let ready = initialized.get(id)
      if (!ready) {
        ready = write('PUT', url, INITIAL)
        initialized.set(id, ready)
      }
      const ok = await ready
      if (initialized.get(id) !== ready) return
      if (ok) return url
      initialized.delete(id)
    },
    async publish(recipients, retired) {
      if (!recipients.length && !retired) return
      const values = {}
      for (const epoch of recipients) values[channel(epoch)] = tick()
      if (retired) {
        const id = channel(retired)
        initialized.delete(id)
        values[id] = null
      }
      // Always try a real delivery, even if initialization previously failed.
      await write('PATCH', origin + '/signals.json', values)
    }
  }
}
