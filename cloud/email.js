// The identity provider never receives device keys, friend codes or messages.
// Clients return a proof only to the service selected at the start of login.
// Never log a request, provider error body, email address, link or ID token.
import { createHmac, randomBytes } from 'node:crypto'
import { numericChecks } from './codes.js'
import { capacity } from './accounts.js'
import { codeSender } from './mailer.js'
import { Failure, invitation, inviteKey } from './protocol.js'

const DAY = 86_400_000
const WINDOW = 600_000
const ROOT = 'dchat_control/emailLimits'
const fail = (error, status = 403) => { throw new Failure(status, error) }

export function normalizeEmail(raw) {
  const email = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  const [user, host, extra] = email.split('@')
  if (email.length > 254 || !host || extra !== undefined || user.length > 64 ||
      !/^[a-z0-9_+%'-]+(?:\.[a-z0-9_+%'-]+)*$/.test(user) ||
      !host.includes('.') || !host.split('.').every(part => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)))
    fail('email_invalid', 400)
  return email
}

export function emailId(key, email) {
  return createHmac('sha256', key).update('deepchat/account/v1\n' + normalizeEmail(email)).digest('hex')
}

function readLink(raw, project, challenge) {
  const denied = () => fail('email_invalid', 400)
  function parse(text) {
    let u
    try { u = new URL(text) } catch { denied() }
    if (u.username || u.password || u.port || u.protocol !== 'https:' ||
      ![project + '.firebaseapp.com', project + '.web.app'].includes(u.hostname)) denied()
    return u
  }
  let url = parse(raw)
  // Firebase Hosting wraps some links. Parse locally and never follow a URL.
  for (let i = 0; i < 2 && url.searchParams.has('link'); i++) {
    if (url.pathname !== '/__/auth/links' || url.searchParams.getAll('link').length !== 1) denied()
    url = parse(url.searchParams.get('link'))
  }
  const q = url.searchParams
  const code = q.get('oobCode')
  if (url.pathname !== '/__/auth/action' || q.get('mode') !== 'signIn' ||
      !['mode', 'oobCode', 'continueUrl'].every(k => q.getAll(k).length === 1) ||
      !code || !/^[\w-]{8,1024}$/.test(code) ||
      q.get('continueUrl') !== continueUrl(project, challenge)) denied()
  return code
}
const continueUrl = (project, challenge) => 'https://' + project + '.firebaseapp.com/?deepchat=' + challenge

async function firebase(api, method, body) {
  try {
    const response = await fetch('https://identitytoolkit.googleapis.com/v1/accounts:' + method + '?key=' + api, {
      method: 'POST', body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(4500),
      headers: { 'content-type': 'application/json', 'X-Firebase-Locale': 'zh-CN' }
    })
    if (response.ok) return await response.json()
    if (response.status === 429) fail('email_limit', 429)
    if (method !== 'sendOobCode' && response.status === 400) fail('email_unverified')
  } catch (err) {
    if (err instanceof Failure) throw err
  }
  fail('email_unavailable', 503)
}

// New deployments without an email configuration keep v0.5 invitation mode.
// There is deliberately no open enrollment fallback.
export function emailAuth(store, env, provider = firebase, options = {}) {
  const mode = env.DCHAT_ACCESS_MODE ?? 'invite'
  if (!['private', 'invite', 'open'].includes(mode)) throw new Error('Unsupported registration mode')
  const project = env.DCHAT_FIREBASE_PROJECT
  const api = env.DCHAT_FIREBASE_API_KEY
  const key = inviteKey(env.DCHAT_INVITE_KEY)
  const method = env.DCHAT_EMAIL_METHOD ?? 'link'
  const publicTrial = mode === 'open' && env.DCHAT_PUBLIC_TRIAL === '1'
  const limits = capacity(publicTrial)
  if (!['link', 'code'].includes(method)) throw new Error('Unsupported email method')
  if (mode === 'open' && method !== 'code') throw new Error('Open registration requires email codes')
  const codes = numericChecks(store, key, mode, options.digits)
  const deliver = method === 'code' && (options.sendCode ?? codeSender(env.DCHAT_CODE_SENDER))
  const names = new Set((env.DCHAT_PRIVATE_IDS || '').split(':').filter(Boolean))
  if ([...names].some(id => !/^[0-9a-f]{64}$/.test(id)) || names.size > 20)
    throw new Error('Invalid access list')
  const allowed = id => mode === 'open' || mode === 'invite' || names.has(id)

  async function preflight(action, body, device, now, nonce) {
    if (mode === 'private' && !names.size) fail('email_disabled')
    if (method === 'code') {
      if (!deliver) fail('code_unavailable', 503)
      if (action === 'email_captcha') return codes.issue(device, now, nonce)
      if (action === 'email_start') await codes.consume(body, device, now)
      if (action === 'email_login' && !body.code) fail('code_required')
    } else {
      if (action === 'email_captcha' || body.captcha || body.code) fail('legacy_only')
      if (!api || !/^[\w-]{30,64}$/.test(api) || !project || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project))
        fail('email_disabled')
    }
    const email = normalizeEmail(body.email)
    const account = emailId(key, email)
    if (!allowed(account)) fail('account_denied')
    if (action === 'email_start') {
      const ticket = mode === 'invite' ? invitation(body.invite, key, now) : null
      const challenge = randomBytes(16).toString('hex')
      const otp = method === 'code' ? codes.prepare(challenge, device, account) : null
      const until = now + (otp ? 300_000 : WINDOW)
      const expiresAt = new Date(until)
      await store.transaction(async tx => {
        const roster = await tx.get('dchat_control/members')
        if (roster?.paused === true) fail('paused', 503)
        const previous = (await tx.get(ROOT))?.sent ?? []
        const sent = previous.filter(s => s.at > now - DAY)
        const own = sent.filter(s => s.account === account)
        if (nonce && own.some(s => s.nonce === nonce)) fail('replay', 409)
        if (sent.length >= limits.mail || own.length >= 3 || own.some(s => s.at > now - 60_000) ||
            (publicTrial && sent.filter(s => s.device === device).length >= 5)) fail('email_limit', 429)
        // Reject a full device pool before spending a delivery. Recheck atomically at login.
        if (publicTrial && !roster?.devices?.[device]) {
          if (Object.keys(roster?.devices ?? {}).length >= limits.devices) fail('device_limit', 409)
          if ((roster?.admissions ?? []).filter(t => t > now - DAY).length >= limits.admissions)
            fail('registration_limit', 429)
        }
        if (ticket) {
          const path = 'dchat_expiring/invite_' + ticket.id
          if (await tx.get(path)) fail('invite_used', 409)
          tx.set(path, { expiresAt: ticket.expiresAt })
        }
        // Reserve before contacting the sender, including failed deliveries.
        const latest = otp ? { challenge, device } : {}
        tx.set(ROOT, { sent: [...sent, { at: now, account, nonce: nonce ?? null, ...latest }] })
        tx.set('dchat_expiring/challenge_' + challenge, { account, device, mode, until, expiresAt, ...otp?.fields })
      })
      if (otp) {
        try {
          await deliver(email, otp.code)
        } catch {
          fail('code_unavailable', 503)
        }
        return { challenge, method }
      }
      await provider(api, 'sendOobCode', {
        email, requestType: 'EMAIL_SIGNIN', canHandleCodeInApp: true, continueUrl: continueUrl(project, challenge)
      })
      return { challenge }
    }
    if (action !== 'email_login') fail('bad_request', 400)
    if (method === 'code') return codes.verify(body, device, account, now)
    const { challenge, link } = body
    const oobCode = readLink(link, project, challenge)
    const path = 'dchat_expiring/challenge_' + challenge
    await store.transaction(async tx => {
      const session = await tx.get(path)
      if (!session || session.method || session.mode !== mode || session.account !== account || session.device !== device || !(session.until > now)) fail('email_expired')
      if ((await tx.get('dchat_control/members'))?.paused === true) fail('paused', 503)
      tx.set(path, { used: true, expiresAt: new Date(session.until) })
    })
    // Verify against the configured project over TLS. The user-supplied link
    // cannot choose the provider endpoint or API key. Discard both tokens.
    const auth = await provider(api, 'signInWithEmailLink', { email, oobCode })
    if (!auth?.idToken || !auth.localId || auth.email?.toLowerCase() !== email) fail('email_unverified')
    const info = await provider(api, 'lookup', { idToken: auth.idToken })
    const user = info?.users?.[0]
    if (info?.users?.length !== 1 || user.localId !== auth.localId || user.emailVerified !== true ||
        user.disabled || user.email?.toLowerCase() !== email) fail('email_unverified')
    return { account, grant: challenge }
  }
  return { mode, method, allowed, preflight, publicTrial }
}
