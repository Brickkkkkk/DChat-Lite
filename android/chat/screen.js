import { mobileSession } from './session.js'

// Private chats have their own session and DOM. Nothing in this screen needs
// the computer pairing keys, agent messages or their navigation state.
const panel = document.getElementById('friendPanel')
const open = document.getElementById('openFriends')
const phone = document.getElementById('phone')
const stack = []
const here = () => stack.at(-1)
const rooms = new Map()
const roomKey = ({ id, peer }) => id + ':' + peer
const friend = id => directory?.friends.find(person => person.id === id)
const connected = view => friend(view.id)?.devices.includes(view.peer)
const fingerprint = value => value.slice(0, 6) + '…' + value.slice(-6)
let api, directory, ui, busy = false, polling = false, timer
let generation = 0

function node(tag, className, text) {
  const item = document.createElement(tag)
  if (className) item.className = className
  if (text != null) item.textContent = text
  return item
}
function button(text, click, className = 'link') {
  const item = node('button', className, text)
  item.type = 'button'
  item.onclick = click
  return item
}
function icon(symbol, label, click, style = 'icon') {
  const b = button('', click, style)
  b.setAttribute('aria-label', label)
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  svg.setAttribute('aria-hidden', 'true')
  use.setAttribute('href', '#' + symbol)
  svg.append(use)
  b.append(svg)
  return b
}
function form(submit) {
  const box = node('form')
  box.autocomplete = 'off'
  box.method = 'post'
  box.onsubmit = event => {
    event.preventDefault()
    if (!busy) submit()
  }
  return box
}
function field(box, title, placeholder, type = 'text') {
  const label = node('label', '', title)
  const input = node('input')
  Object.assign(input, { type, placeholder, autocomplete: 'off', autocapitalize: 'none', spellcheck: false })
  input.setAttribute('autocorrect', 'off')
  label.append(input)
  box.append(label)
  return input
}
function submitButton(text, style = 'solid fc-wide') {
  const b = node('button', style, text)
  b.type = 'submit'
  return b
}
const hint = text => node('p', 'fine', text)
function notice(text = '', error = false) {
  if (!ui) return
  ui.status.className = error ? 'error' : 'fine'
  ui.status.hidden = !text
  ui.status.textContent = text
}
function controls() {
  open.disabled = busy
  if (!ui) return
  for (const item of panel.querySelectorAll('button, input, textarea')) {
    if (item !== ui.back && item !== ui.draft) item.disabled = busy
  }
  if (ui.refresh && polling) ui.refresh.disabled = true
  if (ui.send) ui.send.disabled = busy || !connected(here()) || !ui.draft.value.trim()
}
function setDirectory(data) {
  directory = data
  const keep = new Set()
  for (const item of data.friends) {
    for (const peer of item.devices) keep.add(roomKey({ id: item.id, peer }))
  }
  for (const key of rooms.keys()) if (!keep.has(key)) rooms.delete(key)
}
function forget() {
  generation++
  directory = null
  rooms.clear()
  api?.cancel()
}
function reset(message = '', error = false) {
  if (!here()) return
  const depth = stack.length - 1
  stack.length = 1
  paint()
  notice(message, error)
  if (depth) history.go(-depth)
}
function expired(error) {
  return ['not_enrolled', 'account_denied', 'email_required'].includes(error.code)
}
async function handleError(error, view) {
  if (expired(error) && !api?.url) {
    forget()
    reset(error.message, true)
    return
  }
  if (view.page === 'chat' && ['not_friends', 'peer_not_enrolled', 'request_changed'].includes(error.code)) {
    rooms.delete(roomKey(view))
    if (view !== here()) {
      if (here()?.page === 'home' && !busy) refresh()
      return
    }
    directory = null
    controls()
    try { setDirectory(await api.call('directory')) }
    catch (e) {
      if (expired(e)) forget()
      error = e
    }
    if (view === here() || here()?.page === 'home' || here()?.page === 'choose') reset(error.message, true)
    return
  }
  if (view === here()) notice(error.message || '无法连接信箱，请稍后重试。', true)
}
async function perform(job, progress = '正在处理…') {
  if (busy || !here()) return
  const view = here()
  const epoch = generation
  busy = true
  controls()
  notice(progress)
  try {
    await job(view)
  } catch (error) {
    if (epoch === generation) await handleError(error, view)
  } finally {
    busy = false
    controls()
  }
}
function update(action, body, message) {
  perform(async view => {
    setDirectory(await api.call(action, body))
    if (view === here()) reset(message)
    else if (here()?.page === 'home') paint()
  })
}
function refresh() {
  perform(async view => {
    api ??= await mobileSession()
    if (view !== here()) return
    if (api.url) setDirectory(await api.call('directory'))
    if (view === here()) paint()
  }, '正在打开好友…')
}

// Only numeric depth goes into Android's history. Pop events belonging to
// this overlay must not close the original computer pairing sheet underneath.
function push(page, data = {}) {
  history.pushState({ deepChatFriends: stack.length }, '')
  stack.push({ page, ...data })
  paint()
}
function back() { history.back() }
function dispose() {
  clearTimeout(timer)
  ui?.clearSecret?.()
  panel.replaceChildren()
  ui = null
}
window.addEventListener('popstate', event => {
  if (!here()) return
  event.stopImmediatePropagation()
  const depth = event.state?.deepChatFriends
  if (here().page === 'verify' || !Number.isInteger(depth)) api?.cancel()
  if (Number.isInteger(depth) && depth >= 0 && depth < stack.length) {
    if (depth === stack.length - 1) return
    stack.length = depth + 1
    paint()
  } else {
    stack.length = 0
    dispose()
    panel.hidden = true
    phone.inert = false
    open.focus()
  }
}, true)

open.onclick = () => {
  if (busy || here()) return
  phone.inert = true
  panel.hidden = false
  directory = null
  push('home')
  refresh()
}
function paint() {
  dispose()
  const view = here()
  const header = node('header')
  const heading = node('div', 'title')
  const title = node('h2', '', '好友')
  const status = node('p')
  status.setAttribute('role', 'status')
  status.hidden = true
  const body = node('div', 'scroll fc-body')
  ui = { header, heading, title, status, body, back: icon('arrow', '返回', back) }
  heading.append(title)
  header.append(ui.back, heading)
  panel.append(header, status, body)
  if (view.page === 'verify') verification(view)
  else if (!api || (api.url && !directory)) {
    body.append(hint('正在连接私有信箱。若连接失败，请检查网络后重试。'), button('重试', refresh))
  } else if (!api.url) signIn()
  else if (view.page === 'devices') devices()
  else if (view.page === 'confirm') confirmation(view)
  else if (view.page === 'choose') choose(view)
  else if (view.page === 'chat') chat(view)
  else book()
  controls()
}

// Remove pasted credentials from the input immediately. A screen change or
// backgrounding clears the in-memory copy, without touching the clipboard.
function secret(box, title, placeholder, inspect) {
  let value = ''
  const input = field(box, title, placeholder, 'password')
  const preview = button('', () => { clear(); input.focus() })
  function clear() {
    value = input.value = ''
    preview.hidden = true
    input.hidden = false
  }
  input.oninput = () => {
    const raw = input.value.trim()
    clear()
    const caption = inspect(raw)
    if (!caption) return notice('请一次粘贴完整的' + title + '。', true)
    value = raw
    input.hidden = true
    preview.textContent = caption + ' · 更换'
    preview.hidden = false
    notice()
  }
  clear()
  ui.clearSecret = clear
  box.append(preview)
  return () => value
}
function signIn() {
  ui.title.textContent = '邮箱注册或登录'
  const box = form(() => {
    const url = address.value.trim().replace(/\/$/, '')
    const email = mail.value.trim()
    const invite = ticket()
    if (!url || !email) return notice('请填写私有信箱地址和邮箱。', true)
    if (usingInvite && !invite) return notice('请先粘贴管理员邀请。', true)
    ui.clearSecret()
    perform(async view => {
      await api.start(url, email, invite)
      if (view === here()) push('verify', { url })
      else api.cancel()
    }, '正在申请登录邮件…')
  })
  const address = field(box, '私有信箱地址', 'https://….run.app', 'url')
  address.maxLength = 261
  const mail = field(box, '邮箱', '接收一次性登录链接', 'email')
  mail.maxLength = 254
  const extra = node('div')
  let usingInvite = false
  const toggle = button('使用管理员邀请', () => {
    usingInvite = !usingInvite
    ui.clearSecret()
    extra.hidden = !usingInvite
    toggle.textContent = usingInvite ? '不使用邀请' : '使用管理员邀请'
  })
  const ticket = secret(extra, '一次性邀请', '粘贴管理员发来的邀请', raw => {
    try {
      const encoded = /^dchat-invite-v1\.([A-Za-z0-9_-]{1,1024})$/.exec(raw)?.[1]
      const data = JSON.parse(atob(encoded.replace(/-/g, '+').replace(/_/g, '/')))
      if (!/^https:\/\/[a-z0-9.-]+\.run\.app$/.test(data.url)) return
      address.value = data.url
      return '已填入信箱地址'
    } catch { return }
  })
  extra.hidden = true
  box.append(toggle, extra, hint('仅使用信任的信箱。私人信箱需管理员先添加你的邮箱，邀请制信箱每次登录需新邀请。'),
    submitButton('发送登录邮件'))
  ui.body.append(node('h3', '', '用手机和好友聊天'),
    hint('手机和电脑共用昵称与好友，聊天记录互不同步。本机首次登录后会绑定该邮箱，请确认使用自己的账号。'), box,
    hint('申请双方和好友可见昵称，信箱管理员可见设备码和好友关系。好友码无法公开搜索。'))
}
function verification(view) {
  ui.title.textContent = '验证邮箱'
  const box = form(() => {
    const name = nickname.value.trim()
    const link = read()
    if (Array.from(name).length > 20) return notice('昵称最多 20 个字。', true)
    if (!link) return notice('请粘贴邮件中的一次性登录链接。', true)
    ui.clearSecret()
    perform(async current => {
      const data = await api.login(name, link)
      if (current !== here()) return
      generation++
      rooms.clear()
      setDirectory(data)
      reset('已登录')
    }, '正在验证…')
  })
  const nickname = field(box, '注册昵称', '新用户填写，已有账号请留空')
  const read = secret(box, '登录链接', '粘贴邮件中的完整链接', link =>
    /^https:\/\/[a-z0-9-]+\.(firebaseapp\.com|web\.app)\/__\/auth\/(action|links)\?/.test(link) &&
    link.length <= 4096 ? '已粘贴登录链接' : '')
  box.append(submitButton('确认注册或登录'), button('取消登录', back, 'link fc-wide'))
  ui.body.append(node('h3', '', '请查收登录邮件'),
    hint('长按邮件中的登录按钮，复制链接地址，10 分钟内粘贴到这里。请勿打开、转发或交给 AI。'),
    node('code', 'fc-code', view.url), box, hint('未收到邮件？请检查垃圾邮件，或取消后再试。'))
}

function book() {
  const { me, friends, incoming, outgoing } = directory
  ui.header.append(icon('sync', '刷新好友和申请', refresh))
  const profile = node('div', 'fc-card')
  const row = node('div', 'row')
  row.append(node('bdi', '', me.name), button('我的设备', () => push('devices')))
  const code = node('code', '', me.code)
  const share = node('div', 'row')
  const view = here()
  share.append(code, button('复制好友码', async () => {
    try {
      await navigator.clipboard.writeText(me.code)
      if (view === here()) notice('好友码已复制')
    } catch {
      if (view === here()) notice('请长按好友码复制。')
    }
  }))
  profile.append(row, share)
  const box = form(() => {
    const value = input.value.replace(/[\s-]/g, '').toLowerCase()
    if (!/^[a-f0-9]{16}$/.test(value) || value === me.code) return notice('请核对对方的 16 位好友码。', true)
    update('request', { code: value }, '已发出好友申请')
  })
  box.className = 'row fc-inline'
  const input = field(box, '添加好友', '对方的 16 位好友码')
  input.maxLength = 32
  box.append(submitButton('申请', 'solid'))
  ui.body.append(profile, box, hint('仅限同一私有信箱内的用户。请私下核对身份。'))
  if (incoming.length) people('收到的申请', incoming, 'incoming')
  people('我的好友', friends, 'friends')
  if (!friends.length) ui.body.append(hint('把你的好友码私下发给对方，或输入对方的好友码。'))
  if (outgoing.length) people('已发出的申请', outgoing, 'outgoing')
}
function people(title, items, group) {
  ui.body.append(node('h3', 'fc-label', title + ' · ' + items.length))
  for (const { name, id, peer, devices } of items) {
    const subject = { peer, id }
    const row = node('div', 'row fc-line')
    const available = group === 'friends' && devices.length
    const item = available ? button('', () => enter(id, devices.length === 1 ? peer : null), 'fc-person')
      : node('div', 'fc-person')
    const text = node('span', 'title')
    text.append(node('bdi', '', name), node('small', '', available && devices.length > 1 ? devices.length + ' 台设备 · 选择设备' :
      devices.length ? fingerprint(peer) : '暂无登录设备'))
    item.append(node('span', 'fc-avatar', Array.from(name)[0]), text)
    row.append(item)
    if (group === 'friends') {
      row.append(button('删除', () => push('confirm', { action: 'remove', ...subject, name }), 'danger'))
    } else if (group === 'incoming') {
      row.append(button('拒绝', () => update('decline', subject, '已拒绝申请')),
        button('同意', () => update('accept', subject, '已添加好友'), 'fc-accept'))
    } else row.append(button('撤回', () => update('cancel', subject, '已撤回申请')))
    ui.body.append(row)
  }
}
function deviceRow(peer, label, action) {
  const row = node('div', 'row fc-line')
  const caption = node('div', 'title')
  caption.append(node('b', '', label), node('code', '', peer))
  row.append(caption)
  if (action) row.append(action)
  ui.body.append(row)
}
function devices() {
  ui.title.textContent = '账号与设备'
  const box = form(() => {
    const name = nickname.value.trim()
    if (!name || Array.from(name).length > 20) return notice('昵称需要 1 至 20 个字。', true)
    update('profile', { name }, '昵称已更新')
  })
  box.className = 'row fc-inline'
  const nickname = field(box, '昵称', '1 至 20 个字')
  nickname.value = directory.me.name
  box.append(submitButton('修改', 'solid'))
  ui.body.append(box, node('h3', 'fc-label', '已登录的设备 · ' + directory.devices.length),
    hint('请在其他设备上用同一信箱和邮箱登录。昵称和好友会同步，消息只发到选中的设备。'),
    node('code', 'fc-code', api.url))
  directory.devices.forEach((peer, i) => {
    const owner = peer === api.device
    deviceRow(peer, owner ? '本机' : '设备 ' + (i + 1), owner ? null :
      button('退出', () => push('confirm', { action: 'revoke', peer }), 'danger'))
  })
  ui.body.append(button('退出本机', () => push('confirm', { action: 'logout', peer: api.device }), 'danger fc-wide'))
}
function confirmation({ action, id, peer, name }) {
  const [title, text, label] = {
    remove: ['删除好友？', '这会解除双方的好友关系并清除手机上的聊天记录。已发出的消息无法撤回。', '删除好友'],
    revoke: ['让这台设备退出？', '请核对设备码。退出不会远程清除设备上已有的消息。', '确认退出'],
    logout: ['退出本机？', '这会清除手机中的好友私聊记录。账号、好友、其他设备和电脑上的 AI 配对均保留。', '退出本机']
  }[action]
  ui.title.textContent = title
  if (name) ui.body.append(node('bdi', '', name))
  ui.body.append(node('code', 'fc-code', peer), hint(text), button(label, () => {
    if (action === 'logout') {
      perform(async () => {
        await api.logout()
        forget()
        reset('本机已退出')
      })
    } else if (action === 'revoke' && peer !== api.device && directory.devices.includes(peer)) {
      update(action, { peer }, '该设备已退出')
    } else if (action === 'remove' && friend(id)?.peer === peer) {
      update(action, { peer, id }, '已删除好友')
    } else reset('列表已更改，请刷新后重试。', true)
  }, 'fc-delete fc-wide'), button('取消', back, 'link fc-wide'))
}
function enter(id, peer) {
  perform(async view => {
    setDirectory(await api.call('directory'))
    if (view !== here()) return
    const other = friend(id)
    if (!other?.devices.length || (peer && !other.devices.includes(peer))) {
      return reset('好友或设备已变更，请重新选择。', true)
    }
    if (peer) push('chat', { id, peer })
    else push('choose', { id })
  }, '正在核对设备…')
}
function choose({ id }) {
  const person = friend(id)
  if (!person?.devices.length) return reset('暂无可用设备。')
  ui.title.textContent = '选择聊天设备'
  ui.body.append(node('bdi', '', person.name), hint('请核对设备码。消息只发到选中的设备，聊天记录不会同步。'))
  person.devices.forEach((peer, i) => deviceRow(peer, '设备 ' + (i + 1), button('聊天', () => enter(id, peer))))
}

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function addMessages(view, items) {
  const key = roomKey(view)
  // The last reply may have already been acknowledged when the user reopens
  // the panel. Keep it during revalidation only for an existing conversation.
  if (!connected(view) && (directory || !rooms.has(key))) return
  const prior = rooms.get(key) || []
  const messages = [...prior, ...items].slice(-100)
  rooms.set(key, messages)
  // A completed poll may belong to a chat that was just closed. Keep its
  // acknowledged messages, but never draw them over the new recipient.
  if (here()?.page !== 'chat' || roomKey(here()) !== key) return
  const feed = ui.body
  const follow = !prior.length || items.some(item => item.mine) ||
    feed.scrollHeight - feed.scrollTop - feed.clientHeight < 70
  const bubbles = messages.map(item => {
    const bubble = node('div', item.mine ? 'bubble user' : 'bubble')
    const text = node('p', '', item.text)
    text.dir = 'auto'
    bubble.append(text, node('time', '', clock.format(new Date(item.at)) + (item.mine ? ' · 已投递信箱' : '')))
    return bubble
  })
  feed.replaceChildren(...bubbles)
  if (!bubbles.length) feed.append(hint('发出第一条消息吧。对方打开与你的聊天时即可收取。'))
  if (!items.length || follow) feed.scrollTop = feed.scrollHeight
}
async function receive() {
  clearTimeout(timer)
  const view = here()
  if (view?.page !== 'chat' || document.hidden || polling || !connected(view)) return
  const epoch = generation
  polling = true
  controls()
  try {
    const items = await api.poll(view.peer)
    if (generation === epoch && items.length) addMessages(view, items)
    if (view === here() && !busy && ui.pollError) {
      ui.pollError = false
      notice()
    }
  } catch (error) {
    if (generation === epoch) {
      if (view === here()) ui.pollError = true
      await handleError(error, view)
    }
  } finally {
    polling = false
    controls()
    if (!document.hidden && here()?.page === 'chat') timer = setTimeout(receive, view === here() ? 60000 : 0)
  }
}
function chat(view) {
  if (!connected(view)) return reset('请重新选择好友设备。', true)
  ui.title.textContent = friend(view.id).name
  ui.title.dir = 'auto'
  ui.heading.append(node('small', '', fingerprint(view.peer)))
  ui.refresh = icon('sync', '立即收取', receive)
  ui.header.append(ui.refresh)
  const note = hint('仅收取当前对话 · 加密留言最多暂存 24 小时')
  note.classList.add('fc-note')
  ui.body.before(note)
  ui.body.classList.add('fc-feed')
  ui.body.setAttribute('role', 'log')
  const box = form(() => {
    const text = draft.value.trim()
    if (!text || here() !== view || !connected(view)) return
    if (Array.from(text).length > 2000) return notice('每条消息最多 2,000 个字。', true)
    const original = draft.value
    perform(async () => {
      const message = await api.send(view.peer, text)
      addMessages(view, [message])
      if (here() !== view) return
      if (draft.value === original) {
        draft.value = ''
        resize()
      }
      notice()
    }, '正在投递…')
  })
  box.className = 'fc-compose'
  const draft = node('textarea')
  draft.rows = 1
  draft.placeholder = '给好友留言…'
  draft.setAttribute('aria-label', '给好友留言')
  draft.setAttribute('autocorrect', 'off')
  draft.spellcheck = false
  draft.autocapitalize = 'none'
  function resize() {
    draft.style.height = 'auto'
    draft.style.height = Math.min(140, draft.scrollHeight) + 'px'
    controls()
  }
  draft.oninput = resize
  ui.draft = draft
  ui.send = icon('up', '发送', null, 'solid')
  ui.send.type = 'submit'
  box.append(draft, ui.send)
  panel.append(box)
  addMessages(view, [])
  receive()
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(timer)
    ui?.clearSecret?.()
  } else if (here()?.page === 'chat') receive()
  else if (here()?.page === 'home' && api?.url && !ui.body.querySelector('input')?.value) refresh()
})
window.addEventListener('pagehide', () => {
  clearTimeout(timer)
  api?.cancel()
  ui?.clearSecret?.()
})
