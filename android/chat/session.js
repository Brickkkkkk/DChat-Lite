import { deviceIdentity, deviceKey, messageId } from './messages.js'

const errors = {
  email_disabled: '管理员还没启用邮箱登录或填写允许名单。',
  account_denied: '该邮箱或设备暂不可用，请联系管理员。',
  email_required: '请先使用允许的邮箱登录。', email_expired: '本次验证已失效，请重新申请邮件。',
  email_invalid: '请核对邮箱并复制本次邮件里的完整登录链接。', email_unverified: '验证未通过，请重新申请邮件。',
  email_limit: '发信过于频繁或已达今日上限，请稍后再试。',
  email_unavailable: '暂时无法发信，请联系管理员检查邮件服务。',
  device_limit: '已达设备数量上限，请先退出不用的设备。', account_limit: '此信箱的账号已满。',
  device_conflict: '本机身份已绑定另一个账号，请使用原邮箱。', device_changed: '设备已变更，请刷新。',
  registration_limit: '今日的注册名额已用完，请稍后重试。', invalid_invite: '请核对邀请是否过期。',
  invite_used: '这份邀请已使用。', invalid_name: '请使用 1 至 20 个可显示的字符。',
  paused: '信箱已暂停服务。', stale_request: '手机时间与服务不同步，请开启自动校时。',
  request_unavailable: '申请未送达，请核对好友码或稍后重试。', request_changed: '关系已变化，请刷新。',
  already_friends: '已是好友。', request_pending: '已有待处理的申请。', request_limit: '申请太频繁或已满。',
  not_friends: '请先互加好友。', not_enrolled: '本机已退出，请重新登录。',
  peer_not_enrolled: '对方的这台设备已退出。', rate_limit: '操作太频繁，请稍后重试。',
  daily_limit: '已达到今日信箱额度。', replay: '操作已处理，请刷新。', not_found: '请升级信箱服务。'
}
const problem = code => Object.assign(new Error(errors[code] || '信箱请求失败，请检查地址、网络或稍后重试。'), { code })
const validHost = url => typeof url === 'string' && url.length <= 260 &&
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+run\.app$/.test(url)
const roomKey = 'deepchat-friend-mailbox-v1'

// Store the phone identity separately from all remote-agent credentials. The
// wrapping key is non-extractable and lives in the app's isolated IndexedDB.
async function localIdentity() {
  const db = await new Promise((resolve, reject) => {
    const req = indexedDB.open('deepchat-friend-device', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('keys')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
  try {
    const load = () => new Promise((resolve, reject) => {
      const req = db.transaction('keys').objectStore('keys').get('device')
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    let row = await load()
    if (!row) {
      const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
      const iv = crypto.getRandomValues(new Uint8Array(12))
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, crypto.getRandomValues(new Uint8Array(32)))
      await new Promise((resolve, reject) => {
        const tx = db.transaction('keys', 'readwrite')
        tx.oncomplete = resolve
        tx.onabort = () => tx.error?.name === 'ConstraintError' ? resolve() : reject(tx.error)
        tx.objectStore('keys').add({ key, iv, data }, 'device')
      })
      row = await load()
    }
    return deviceIdentity(new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: row.iv }, row.key, row.data)))
  } finally {
    db.close()
  }
}

export async function post(url, action, signed) {
  if (!validHost(url)) throw new Error('请输入可信的 Cloud Run HTTPS 根地址。')
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 14500)
  try {
    const response = await fetch(url + '/v1/' + action, {
      method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' }, redirect: 'error', signal: ctrl.signal,
      body: JSON.stringify(signed)
    })
    const reader = response.body.getReader()
    const text = new TextDecoder()
    let result = '', length = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if ((length += value.length) > 131072) { ctrl.abort(); throw problem('bad_response') }
      result += text.decode(value, { stream: true })
    }
    const data = JSON.parse(result + text.decode())
    if (!response.ok || !data || typeof data !== 'object' || data.error)
      throw problem(Object.hasOwn(errors, data?.error) ? data.error : 'unavailable')
    return data
  } catch (error) {
    if (typeof error.code === 'string' && Object.hasOwn(errors, error.code)) throw error
    throw problem('unavailable')
  } finally { clearTimeout(timer) }
}

function validateDirectory(d, device) {
  if (d?.me?.peer !== device || !/^[\da-f]{16}$/.test(d.me.code) || typeof d.me.name !== 'string' ||
      !Array.isArray(d.devices) || !d.devices.includes(device) || !d.devices.every(deviceKey) ||
      d.devices.length > 5 || ![d.friends, d.incoming, d.outgoing].every(Array.isArray)) throw problem('bad_response')
  const seen = new Set(d.devices)
  for (const item of [...d.friends, ...d.incoming, ...d.outgoing]) {
    if (!deviceKey(item.peer) || !messageId(item.id) || typeof item.name !== 'string' ||
        item.name.length > 40 || !Array.isArray(item.devices) || item.devices.length > 5 ||
        (item.devices.length && item.devices[0] !== item.peer) || seen.has(item.peer)) throw problem('bad_response')
    for (const peer of item.devices) {
      if (!deviceKey(peer) || seen.has(peer)) throw problem('bad_response')
      seen.add(peer)
    }
    seen.add(item.peer)
  }
  return d
}

export function createSession(identity, storage, transport = post) {
  const { device, box, keySig } = identity
  let url = storage.getItem(roomKey) || ''
  if (!validHost(url)) url = ''
  let login = null, generation = 0, roster = null
  const received = new Set()
  const reset = () => {
    ++generation
    url = ''
    login = roster = null
    received.clear()
    storage.removeItem(roomKey)
  }
  const invoke = (address, action, body) => transport(address, action, identity.request(action, body))
  async function call(action, body = {}) {
    const before = generation
    if (!url) throw problem('not_enrolled')
    let result
    try { result = await invoke(url, action, body) } catch (error) {
      if (generation === before && ['not_enrolled', 'account_denied', 'email_required'].includes(error.code)) reset()
      throw error
    }
    if (before !== generation) throw problem('device_changed')
    if (['profile','directory','request','revoke','accept','decline','remove','cancel'].includes(action))
      roster = validateDirectory(result, device)
    return result
  }
  function relationship(peer) {
    const chat = roster?.friends.find(f => f.devices.includes(peer))
    if (!chat) throw problem('not_friends')
    return chat.id
  }
  return {
    get url() { return url }, device, call,
    async start(address, email, invite = '') {
      if (url) throw problem('device_conflict')
      address = address.trim().replace(/\/$/, '')
      if (!validHost(address)) throw new Error('请输入可信的 Cloud Run HTTPS 根地址。')
      const body = { email: email.trim() }
      if (invite.trim()) {
        try {
          const [prefix, value, extra] = invite.trim().split('.')
          if (prefix !== 'dchat-invite-v1' || extra !== undefined || value.length > 1024) throw new Error()
          const token = JSON.parse(atob(value.replace(/-/g, '+').replace(/_/g, '/')))
          if (token.url !== address || typeof token.token !== 'string') throw new Error()
          body.invite = token.token
        } catch { throw problem('invalid_invite') }
      }
      login = null
      const serial = ++generation
      const result = await invoke(address, 'email_start', body)
      if (!/^[0-9a-f]{32}$/.test(result?.challenge) || serial !== generation) throw problem('email_expired')
      login = { address, email: body.email, challenge: result.challenge, until: Date.now() + 600000 }
    },
    cancel() { if (!url) ++generation; login = null },
    async login(name, link) {
      const current = login
      if (!current || Date.now() >= current.until) throw problem('email_expired')
      const serial = generation
      const { address, email, challenge } = current
      const body = { email, challenge, box, keySig, link: link.trim() }
      if (!/^https:\/\/[a-z0-9-]+\.(firebaseapp\.com|web\.app)\/__\/auth\/(action|links)\?/.test(body.link) ||
          body.link.length > 4096) throw problem('email_invalid')
      if (name.trim()) body.name = name.trim()
      const result = validateDirectory(await invoke(address, 'email_login', body), device)
      if (current !== login || serial !== generation) throw problem('device_changed')
      login = null
      storage.setItem(roomKey, address)
      url = address
      roster = result
      return result
    },
    async logout() {
      await call('leave')
      reset()
    },
    async send(peer, text) {
      const relation = relationship(peer)
      const proof = await call('key', { peer })
      const at = Date.now()
      const { id, packet } = identity.seal(peer, proof, text, at)
      if (relationship(peer) !== relation) throw problem('request_changed')
      await call('send', { peer, id, packet })
      return { id, text, at, mine: true }
    },
    async poll(peer) {
      const relation = relationship(peer)
      const { messages } = await call('poll', { peer })
      if (relationship(peer) !== relation || !Array.isArray(messages) || messages.length > 10) throw problem('request_changed')
      const items = [], ids = []
      for (const message of messages) {
        let item
        try { item = identity.open(peer, message) } catch { continue }
        const receipt = [relation, peer, item.id].join(':')
        if (!received.has(receipt)) {
          received.add(receipt)
          items.push(item)
          if (received.size > 1024) received.delete(received.values().next().value)
        }
        ids.push(item.id)
      }
      // Only acknowledge verified messages. On ACK loss, retry on the next poll.
      if (ids.length) await call('ack', { peer, ids: [...new Set(ids)] }).catch(() => {})
      if (relationship(peer) !== relation) throw problem('request_changed')
      return items
    }
  }
}

export async function mobileSession() {
  if (location.origin !== 'https://appassets.androidplatform.net') throw new Error('请在 DeepChat 安卓应用中登录。')
  return createSession(await localIdentity(), localStorage)
}
