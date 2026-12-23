// Only keyed digests enter Firestore. The database TTL is for cleanup, never authorization.
import { randomBytes, randomInt, createHmac, timingSafeEqual } from 'node:crypto'
import { captchaImage } from './captcha.js'
import { Failure } from './protocol.js'

const LIMITS = 'dchat_control/captchaLimits'
const RECENT = 'dchat_control/emailLimits'
const fail = (code, status = 403) => { throw new Failure(status, code) }
const randomDigits = size => String(randomInt(10 ** size)).padStart(size, '0')
const spent = session => ({ used: true, expiresAt: new Date(session.until) })
const same = (a, b) => typeof a === 'string' && /^[0-9a-f]{64}$/.test(a) &&
  timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))

export function numericChecks(store, key, mode, digits = randomDigits) {
  const digest = (...values) => createHmac('sha256', key)
    .update(['deepchat/check/v1', mode, ...values].join('\n')).digest('hex')

  async function issue(device, now, nonce) {
    const captcha = randomBytes(16).toString('hex')
    const answer = digits(4)
    const until = now + 120_000
    await store.transaction(async tx => {
      if ((await tx.get('dchat_control/members'))?.paused) fail('paused', 503)
      const recent = ((await tx.get(LIMITS))?.issued ?? []).filter(x => x.at > now - 300_000)
      const own = recent.filter(x => x.device === device)
      if (nonce && own.some(x => x.nonce === nonce)) fail('replay', 409)
      if (recent.length >= 80 || own.length >= 10) fail('rate_limit', 429)
      tx.set(LIMITS, { issued: [...recent, { at: now, device, nonce: nonce ?? null }] })
      tx.set('dchat_expiring/captcha_' + captcha, {
        device, mode, until, expiresAt: new Date(until), proof: digest('image', captcha, device, answer)
      })
    })
    return { captcha, image: captchaImage(answer) }
  }

  async function consume({ captcha, answer }, device, now) {
    if (!captcha || !answer) fail('code_required')
    const path = 'dchat_expiring/captcha_' + captcha
    const valid = await store.transaction(async tx => {
      const item = await tx.get(path)
      if (!item || item.mode !== mode || item.device !== device || !(item.until > now)) fail('captcha_expired')
      tx.set(path, spent(item))
      return same(item.proof, digest('image', captcha, device, answer))
    })
    // Throw after commit so a wrong answer consumes the image too.
    if (!valid) fail('captcha_invalid')
  }

  function prepare(challenge, device, account) {
    const code = digits(6)
    const proof = digest('mail', challenge, device, account, code)
    return { code, fields: { method: 'code', proof, attempts: 0 } }
  }

  async function verify({ challenge, code }, device, account, now) {
    if (!code) fail('code_required')
    const path = 'dchat_expiring/challenge_' + challenge
    const error = await store.transaction(async tx => {
      const item = await tx.get(path)
      if (!item || item.method !== 'code' || item.mode !== mode || item.device !== device ||
          item.account !== account || !(item.until > now)) fail('email_expired')
      if ((await tx.get('dchat_control/members'))?.paused) fail('paused', 503)
      const latest = (await tx.get(RECENT))?.sent.findLast(x => x.account === account && x.device === device)
      if (latest?.challenge !== challenge) fail('email_expired')
      if (!same(item.proof, digest('mail', challenge, device, account, code))) {
        if (++item.attempts < 5) {
          tx.set(path, item)
          return 'code_invalid'
        }
        tx.set(path, spent(item))
        return 'code_locked'
      }
      tx.set(path, spent(item))
      return null
    })
    if (error) fail(error)
    return { account, grant: challenge }
  }
  return { issue, consume, prepare, verify }
}
