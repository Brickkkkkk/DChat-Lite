import { deliveryKey, deviceIdentity, deviceKey, messageId, newId } from './messages.js'

const errors = {
  email_disabled: '管理员还没启用邮箱登录或填写允许名单。',
  account_denied: '该邮箱或设备暂不可用，请联系管理员。',
  email_required: '请先使用允许的邮箱登录。', email_expired: '本次验证已失效，请重新申请邮件。',
  email_invalid: '邮箱验证信息有误，请核对后重试。', email_unverified: '验证未通过，请重新申请邮件。',
  email_limit: '发信过于频繁或已达今日上限，请稍后再试。',
  email_unavailable: '暂时无法发信，请联系管理员检查邮件服务。',
  captcha_invalid: '图形码有误，请换一张再试。',
  captcha_expired: '图形码已过期或已使用，请换一张。',
  code_invalid: '邮箱验证码有误，请核对最新邮件中的 6 位数字。',
  code_locked: '错误次数已达上限，请重新获取验证码。',
  code_required: '请使用图形验证和邮箱验证码登录。',
  code_unavailable: '验证码服务暂不可用，请联系管理员。',
  legacy_only: '此服务仅支持邮件链接。请从「更多方式」选择旧版登录。',
  device_limit: '已达设备数量上限，请先退出不用的设备。', account_limit: '此信箱的账号已满。',
  device_conflict: '本机身份已绑定另一个账号，请使用原邮箱。', device_changed: '设备已变更，请刷新。',
  registration_limit: '今日的注册名额已用完，请稍后重试。', invalid_invite: '请核对邀请是否过期。',
  invite_used: '这份邀请已使用。', invalid_name: '请使用 1 至 20 个可显示的字符。',
  paused: '信箱已暂停服务。', stale_request: '手机时间与服务不同步，请开启自动校时。',
  request_unavailable: '申请未送达，请核对好友码或稍后重试。', request_changed: '关系已变化，请刷新。',
  already_friends: '已是好友。', request_pending: '已有待处理的申请。', request_limit: '申请太频繁或已满。',
  not_friends: '请先互加好友。', not_enrolled: '本机已退出，请重新登录。',
  not_member: '你已退出这个群聊，或群聊已解散。', group_changed: '群成员或设备已变化，请刷新后重试。',
  group_limit: '有人已达到群聊数量上限。', no_recipients: '其他群成员暂无可用设备。',
  storage_full: '无法保存未读消息，请检查手机存储空间后重试。',
  peer_not_enrolled: '对方的这台设备已退出。', rate_limit: '操作太频繁，请稍后重试。',
  daily_limit: '已达到今日信箱额度。', replay: '操作已处理，请刷新。', not_found: '请升级信箱服务。'
}
const problem = code => Object.assign(new Error(errors[code] || '信箱请求失败，请检查地址、网络或稍后重试。'), { code })
const validHost = url => typeof url === 'string' && url.length <= 260 &&
  /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+run\.app$/.test(url)
const roomKey = 'deepchat-friend-mailbox-v1'

export function savedMailbox(storage) {
  const value = storage.getItem(roomKey)
  return validHost(value) ? value : ''
}

export function mailboxAddress(raw) {
  const address = raw.trim().replace(/\/$/, '')
  if (!validHost(address)) throw new Error('请输入可信的 Cloud Run HTTPS 根地址。')
  return address
}

export function parseInvite(raw) {
  try {
    const value = /^dchat-invite-v1\.([A-Za-z0-9_-]{1,1024})$/.exec(raw.trim())?.[1]
    const data = JSON.parse(atob(value.replace(/-/g, '+').replace(/_/g, '/')))
    if (!validHost(data.url) || typeof data.token !== 'string' || !data.token) throw new Error()
    return data
  } catch { throw problem('invalid_invite') }
}

function captchaImage(image) {
  if (typeof image !== 'string' || image.length > 65536 || image.length % 4 ||
      !/^iVBORw0KGgo[A-Za-z0-9+/]+={0,2}$/.test(image)) throw problem('bad_response')
  const header = atob(image.slice(0, 32))
  if (header.length !== 24 || header.slice(8, 16) !== '\x00\x00\x00\rIHDR') throw problem('bad_response')
  const dimensions = new DataView(Uint8Array.from(header, c => c.charCodeAt(0)).buffer)
  const width = dimensions.getUint32(16), height = dimensions.getUint32(20)
  if (!width || !height || width > 1024 || height > 512) throw problem('bad_response')
  return 'data:image/png;base64,' + image
}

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

function checkPerson(item, seen) {
  if (!deviceKey(item?.peer) || typeof item.name !== 'string' || item.name.length > 40 ||
      !Array.isArray(item.devices) || item.devices.length > 5 || seen.has(item.peer) ||
      (item.devices.length && item.devices[0] !== item.peer)) throw problem('bad_response')
  for (const peer of item.devices) {
    if (!deviceKey(peer) || seen.has(peer)) throw problem('bad_response')
    seen.add(peer)
  }
  seen.add(item.peer)
}

function validateDirectory(d, device) {
  if (d?.me?.peer !== device || !/^[\da-f]{16}$/.test(d.me.code) || typeof d.me.name !== 'string' ||
      !Array.isArray(d.devices) || !d.devices.includes(device) || !d.devices.every(deviceKey) ||
      d.devices.length > 5 || ![d.friends, d.incoming, d.outgoing].every(Array.isArray)) throw problem('bad_response')
  const seen = new Set(d.devices), ids = new Set()
  if (seen.size !== d.devices.length) throw problem('bad_response')
  for (const item of [...d.friends, ...d.incoming, ...d.outgoing]) {
    checkPerson(item, seen)
    if (!messageId(item.id) || ids.has(item.id)) throw problem('bad_response')
    ids.add(item.id)
  }
  // Pre-group servers only expose the legacy per-device poll action.
  if (d.groups === undefined) return d
  if (!Array.isArray(d.groups) || d.groups.length > 12) throw problem('bad_response')
  for (const group of d.groups) {
    if (!messageId(group?.id) || ids.has(group.id) || typeof group.owner !== 'boolean' ||
        typeof group.name !== 'string' || !group.name.trim() || Array.from(group.name).length > 24 ||
        !Array.isArray(group.members) || !group.members.length || group.members.length > 8)
      throw problem('bad_response')
    ids.add(group.id)
    const members = new Set()
    for (const member of group.members) checkPerson(member, members)
    const mine = group.members.find(member => member.devices.includes(device))
    if (!mine || mine.devices.length !== d.devices.length ||
        !d.devices.every(peer => mine.devices.includes(peer))) throw problem('bad_response')
  }
  return d
}

export function createSession(identity, storage, transport = post) {
  const { device, box, keySig } = identity
  let url = savedMailbox(storage)
  let login = null, puzzle = null, generation = 0, roster = null
  const received = new Set()
  const unread = new Map()
  const read = new Map()
  const unreadKey = () => 'deepchat-unread-v2:' + device + ':' + url
  const readKey = () => 'deepchat-read-v2:' + device + ':' + url
  let restored = false
  const reset = () => {
    ++generation
    storage.removeItem(unreadKey())
    storage.removeItem(readKey())
    read.clear()
    restored = false
    unread.clear()
    url = ''
    puzzle = login = roster = null
    received.clear()
    storage.removeItem(roomKey)
  }
  const invoke = (address, action, body) => transport(address, action, identity.request(action, body))
  async function call(action, body = {}) {
    const before = generation, previous = roster
    if (!url) throw problem('not_enrolled')
    let result
    try { result = await invoke(url, action, body) } catch (error) {
      if (generation === before && ['not_enrolled', 'account_denied', 'email_required'].includes(error.code)) reset()
      throw error
    }
    if (before !== generation) throw problem('device_changed')
    // A slower automatic refresh must not resurrect a removed friend or group.
    if (action === 'directory' && previous !== roster) return roster
    if (['profile','directory','request','revoke','accept','decline','remove','cancel','group_create','group_leave'].includes(action)) {
      roster = validateDirectory(result, device)
      discard(m => !sender(m, true))
    }
    return result
  }
  function relationship(peer) {
    const chat = roster?.friends.find(f => f.devices.includes(peer))
    if (!chat) throw problem('not_friends')
    return chat.id
  }
  function groupById(id) {
    return roster?.groups?.find(g => g.id === id)
  }
  function sender({ group, link, peer }, cached = false) {
    if (!deviceKey(peer) || roster.devices.includes(peer)) return
    if (messageId(group) && link === undefined) {
      const room = groupById(group)
      // Already accepted messages stay readable after their sender leaves.
      // Never use this fallback when processing a fresh network packet.
      return room?.members.find(member => member.devices.includes(peer)) ||
        (cached && room ? { name: '已退出群的成员' } : undefined)
    }
    if (messageId(link) && group === undefined)
      return roster.friends.find(friend => friend.id === link && friend.devices.includes(peer))
  }
  function remember(key) {
    received.add(key)
    if (received.size > 1024) received.delete(received.values().next().value)
  }
  function persist() {
    try {
      if (unread.size) storage.setItem(unreadKey(), JSON.stringify([...unread.values()].map(row => row.packet)))
      else storage.removeItem(unreadKey())
    } catch { throw problem('storage_full') }
  }
  function persistRead() {
    while (read.size > 512) read.delete(read.keys().next().value)
    try {
      if (read.size) storage.setItem(readKey(), JSON.stringify([...read]))
      else storage.removeItem(readKey())
    } catch { throw problem('storage_full') }
  }
  function discard(matches, markRead = false) {
    const now = Date.now()
    const removed = []
    let changed = false
    for (const [key, expires] of read) if (expires < now) {
      read.delete(key)
      changed = true
    }
    for (const [key, row] of unread) if (row.expires < now || matches(row.packet)) {
      removed.push([key, row])
      if (markRead && row.expires >= now) {
        read.set(key, row.expires)
        changed = true
      }
    }
    // Record the read IDs before clearing packets in case WebView is killed.
    if (changed) persistRead()
    if (!removed.length) return
    for (const [key] of removed) unread.delete(key)
    try { persist() } catch (error) {
      for (const [key, row] of removed) unread.set(key, row)
      throw error
    }
  }
  // Save only the original encrypted packets and routing IDs. The app can be
  // killed between an inbox ACK and the user opening that conversation.
  function collect(messages, restoring = false) {
    const items = [], receipts = new Set(), added = []
    let unknown = false, full = false, skipped = 0
    for (const message of messages) {
      if (!messageId(message?.receipt) || receipts.has(message.receipt)) continue
      const from = sender(message, restoring)
      if (!from) { unknown = true; continue }
      const { receipt, peer, id, packet, group, link } = message
      let item
      try { item = identity.open(peer, message, Date.now(), group) } catch {
        // A corrupt or expired head batch must not block every other chat.
        // The route was checked above. This catch only covers local decoding.
        if (!restoring) {
          receipts.add(receipt)
          skipped++
        }
        continue
      }
      const key = deliveryKey(device, group || link, peer, id)
      if (!read.has(key) && !received.has(key) && !unread.has(key)) {
        if (unread.size >= 100) { full = true; continue }
        unread.set(key, {
          packet: { receipt, peer, id, packet, group, link },
          expires: item.at + 86400000
        })
        added.push(key)
        items.push({ ...item, peer, group, link, sender: from.name })
      }
      receipts.add(receipt)
    }
    if (added.length || restoring) {
      try { persist() }
      catch (error) {
        for (const key of added) unread.delete(key)
        throw error
      }
      for (const key of added) remember(key)
    }
    return { items, receipts: [...receipts], unknown, full, skipped }
  }
  function restoreUnread() {
    if (restored || !roster?.groups) return []
    let seen
    try { seen = JSON.parse(storage.getItem(readKey())) } catch {}
    if (Array.isArray(seen)) {
      const now = Date.now()
      for (const row of seen.slice(-512)) {
        if (Array.isArray(row) && deviceKey(row[0]) && Number.isSafeInteger(row[1]) &&
            row[1] >= now && row[1] <= now + 86520000) read.set(row[0], row[1])
      }
      if (seen.length !== read.size) persistRead()
    }
    const raw = storage.getItem(unreadKey())
    let messages
    try { messages = JSON.parse(raw) } catch {}
    const items = raw ? collect(Array.isArray(messages) ? messages.slice(0, 100) : [], true).items : []
    restored = true
    return items
  }
  async function start(address, email, invite, method, answer) {
    if (url) throw problem('device_conflict')
    address = mailboxAddress(address)
    const body = { email: email.trim() }
    if (invite.trim()) {
      const data = parseInvite(invite)
      if (data.url !== address) throw problem('invalid_invite')
      body.invite = data.token
    }
    if (method === 'code') {
      if (!puzzle || puzzle.address !== address || Date.now() >= puzzle.until) throw problem('captcha_expired')
      if (typeof answer !== 'string' || !/^[0-9]{4}$/.test(answer)) throw problem('captcha_invalid')
      Object.assign(body, { captcha: puzzle.id, answer })
    }
    puzzle = login = null
    const serial = ++generation
    const result = await invoke(address, 'email_start', body)
    if (serial !== generation || typeof result?.challenge !== 'string' ||
        !/^[0-9a-f]{32}$/.test(result.challenge)) throw problem('email_expired')
    // A successful legacy response must never silently switch the code flow.
    if (method === 'code' && result.method !== 'code') throw problem('legacy_only')
    if (method === 'link' && result.method && result.method !== 'link') throw problem('code_required')
    const until = Date.now() + (method === 'code' ? 300000 : 600000)
    login = { address, email: body.email, challenge: result.challenge, method, until }
  }
  return {
    get url() { return url }, device, call,
    async captcha(address) {
      if (url) throw problem('device_conflict')
      address = mailboxAddress(address)
      puzzle = login = null
      const serial = ++generation
      let result
      try { result = await invoke(address, 'email_captcha', {}) }
      catch (error) {
        if (error.code === 'not_found') throw problem('legacy_only')
        throw error
      }
      if (serial !== generation) throw problem('captcha_expired')
      if (typeof result?.captcha !== 'string' || !/^[0-9a-f]{32}$/.test(result.captcha)) throw problem('bad_response')
      const image = captchaImage(result.image)
      puzzle = { address, id: result.captcha, until: Date.now() + 120000 }
      return image
    },
    startCode(address, email, answer, invite = '') {
      return start(address, email, invite, 'code', answer)
    },
    startLink(address, email, invite = '') {
      return start(address, email, invite, 'link')
    },
    cancel() { if (!url) ++generation; puzzle = login = null },
    async login(name, credential) {
      const current = login
      if (!current || Date.now() >= current.until) throw problem('email_expired')
      const serial = generation
      const { address, email, challenge } = current
      const body = { email, challenge, box, keySig }
      if (current.method === 'code') {
        if (typeof credential !== 'string' || !/^[0-9]{6}$/.test(credential)) throw problem('code_invalid')
        body.code = credential
      } else {
        body.link = credential.trim()
        if (!/^https:\/\/[a-z0-9-]+\.(firebaseapp\.com|web\.app)\/__\/auth\/(action|links)\?/.test(body.link) ||
            body.link.length > 4096) throw problem('email_invalid')
      }
      if (name.trim()) body.name = name.trim()
      let result
      try { result = validateDirectory(await invoke(address, 'email_login', body), device) }
      catch (error) {
        if (current === login && ['code_locked', 'email_expired'].includes(error.code)) login = null
        throw error
      }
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
    async sendGroup(group, text) {
      if (!groupById(group)) throw problem('not_member')
      const { keys } = await call('group_keys', { group })
      const members = groupById(group)?.members
      if (!members) throw problem('not_member')
      const targets = new Set(members.filter(m => !m.devices.includes(device)).flatMap(m => m.devices))
      if (!targets.size) throw problem('no_recipients')
      if (!Array.isArray(keys) || keys.length !== targets.size) throw problem('group_changed')
      const id = newId(), at = Date.now()
      const packets = keys.map(proof => {
        if (!targets.delete(proof?.peer)) throw problem('group_changed')
        const { packet } = identity.seal(proof.peer, proof, text, at, group, id)
        return { peer: proof.peer, packet }
      })
      await call('group_send', { group, id, packets })
      return { id, text, at, mine: true }
    },
    restoreUnread,
    markRead({ group, id, peer }) {
      if (group) discard(m => m.group === group, true)
      else discard(m => m.link === id && m.peer === peer, true)
    },
    async inbox(refreshDirectory) {
      if (!roster?.groups) throw problem('not_found')
      const { messages } = await call('inbox')
      if (!Array.isArray(messages) || messages.length > 10) throw problem('bad_response')
      if (refreshDirectory && messages.some(m => m && !sender(m))) await refreshDirectory()
      if (!roster?.groups) throw problem('device_changed')
      discard(() => false)
      const restoredItems = restoreUnread()
      const { items, receipts, unknown, full, skipped } = collect(messages)
      let more = false
      if (receipts.length) {
        // A lost ACK is safe. A replay of the same verified ID is re-ACKed
        // without adding another message or incrementing an unread count.
        try {
          await call('inbox_ack', { receipts })
          more = receipts.length === 10
        } catch (error) { if (!url) throw error }
      }
      return { items: restoredItems.concat(items), unknown, full, skipped, more }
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
          remember(receipt)
          items.push(item)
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
