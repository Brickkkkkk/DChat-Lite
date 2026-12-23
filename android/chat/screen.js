import { mailboxAddress, mobileSession, parseInvite, savedMailbox } from './session.js'

// Human chats have their own session and DOM. Nothing in this screen needs
// the computer pairing keys, agent messages or their navigation state.
const panel = document.getElementById('friendPanel')
const open = document.getElementById('openFriends')
const phone = document.getElementById('phone')
const preset = __DEEPCHAT_DEFAULT_SERVICE__
const stack = []
const here = () => stack.at(-1)
const rooms = new Map()
const roomKey = ({ group, id, peer }) => group || id + ':' + peer
const friend = id => directory?.friends.find(person => person.id === id)
const groupById = id => directory?.groups?.find(group => group.id === id)
const connected = view => view.group ? !!groupById(view.group) : friend(view.id)?.devices.includes(view.peer)
const fingerprint = value => value.slice(0, 6) + '…' + value.slice(-6)
let api, directory, ui, busy = false, polling = false, timer
let generation = 0, address = preset, order = 0
let mailTimer, nextInbox = 0, nextDirectory = 0, skipped = 0
const openCount = node('span', 'fc-badge')
const agentCount = button('', () => open.click(), 'link fc-agent-unread')
open.append(openCount)
document.querySelector('#chat header').append(agentCount)
openCount.hidden = agentCount.hidden = true

// The Android-owned channel is transferred solely to the packaged, HTTPS
// document. No mailbox key, peer, text, or agent data crosses this bridge.
let channel, boundSignal, streaming = false, background = false, permissionBlocked = false
let lastPull = 0, throttledUntil = 0
function configureSignals() {
  if (!channel) return
  const candidate = directory?.groups && directory.signal
  const target = typeof candidate === 'string' && candidate.length <= 300 ? candidate : ''
  if (target === boundSignal) return
  boundSignal = target
  streaming = background = permissionBlocked = false
  channel.postMessage('bind:' + target)
}
function signalWake(openInbox = false, refreshContacts = false) {
  if (!api?.url || !directory?.groups) return
  if (openInbox && !here() && !busy) open.click()
  const due = Math.max(lastPull + 800, throttledUntil)
  nextInbox = Math.min(nextInbox, due)
  if (refreshContacts) nextDirectory = Math.min(nextDirectory, due)
  scheduleMail()
}
if (location.origin === 'https://appassets.androidplatform.net') {
  window.addEventListener('message', event => {
    if (event.data !== 'deepchat-alerts-v1' || event.ports?.length !== 1 || channel) return
    channel = event.ports[0]
    channel.onmessage = ({ data }) => {
      if (!boundSignal || typeof data !== 'string') return
      if (data === 'wake' || data === 'open' || data === 'resume' || data === 'refresh') {
        signalWake(data === 'open', data === 'refresh')
      } else if (data === 'blocked' || data === 'allowed') permissionBlocked = data === 'blocked'
      else if (/^state:(?:off|waiting|live):(?:on|off)$/.test(data)) {
        streaming = data.startsWith('state:live:')
        background = data.endsWith(':on')
        if (background) permissionBlocked = false
        if (!streaming) {
          nextInbox = Math.max(throttledUntil, Math.min(nextInbox, Date.now() + 60000))
          scheduleMail()
        }
      }
      ui?.alerts?.()
    }
    if (directory || !savedMailbox(localStorage)) configureSignals()
  })
}
function alertControls(profile) {
  const row = node('div', 'row fc-alerts')
  const details = node('div', 'title')
  const caption = node('small')
  const toggle = button('', () => {
    if (!boundSignal || !channel) return
    channel.postMessage(background ? 'off' : permissionBlocked ? 'settings' : 'on')
  })
  details.append(node('span', '', '后台提醒'), caption)
  row.append(details, toggle)
  profile.append(row)
  ui.alerts = () => {
    row.hidden = !boundSignal || !channel
    caption.textContent = permissionBlocked ? '请在系统中允许通知' :
      background ? (streaming ? '已连接 · 只提示有新消息' : '正在连接 · 省电模式可能延迟') :
        '开启后显示常驻通知，省电模式可能延迟'
    toggle.textContent = background ? '关闭' : permissionBlocked ? '去设置' : '开启'
    toggle.setAttribute('aria-label', toggle.textContent + '后台提醒')
  }
  ui.alerts()
}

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
  ui.selection?.()
  ui.tick?.()
  // The first sign-in form is rendered while the saved session is loading.
  // Wait for that operation to settle before starting the single-use puzzle.
  if (!busy && ui.autoCaptcha) {
    const load = ui.autoCaptcha
    delete ui.autoCaptcha
    load()
  }
}
function setDirectory(data) {
  directory = data
  configureSignals()
  nextDirectory = Date.now() + 90000
  for (const [key, room] of rooms) if (!connected(room.route)) rooms.delete(key)
  for (const item of api.restoreUnread()) deliver(item)
  badges()
}
function forget() {
  generation++
  directory = null
  configureSignals()
  lastPull = throttledUntil = 0
  rooms.clear()
  clearTimeout(mailTimer)
  nextInbox = nextDirectory = skipped = 0
  badges()
  api?.cancel()
}
function reset(message = '', error = false) {
  if (!here()) return
  const depth = stack.length - 1
  stack.length = 1
  stack[0] = { page: 'home', loadCaptcha: !error && !api?.url }
  paint()
  ui.loadState?.(error)
  notice(message, error)
  if (depth) history.go(-depth)
}
function expired(error) {
  return ['not_enrolled', 'account_denied', 'email_required'].includes(error.code)
}
async function handleError(error, view) {
  if (view?.page === 'verify' && !view.link && ['code_locked', 'email_expired'].includes(error.code))
    view.blocked = true
  if (expired(error) && !api?.url) {
    forget()
    reset(error.message, true)
    return
  }
  if (!view) return
  if (view.page === 'chat' && ['not_friends', 'peer_not_enrolled', 'request_changed', 'not_member', 'group_changed'].includes(error.code)) {
    if (view !== here()) {
      if (here()?.page === 'home' && !busy) refresh()
      return
    }
    if (error.code !== 'group_changed') rooms.delete(roomKey(view))
    try { setDirectory(await api.call('directory')) }
    catch (e) {
      if (expired(e)) forget()
      error = e
    }
    if (view === here() || here()?.page === 'home' || here()?.page === 'choose') reset(error.message, true)
    return
  }
  if (view === here()) {
    ui.loadState?.(true)
    notice(error.message || '连接失败，请稍后重试。', true)
  }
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
    if (directory?.groups && here()?.page === 'home' && !here().contacts) conversations()
    controls()
    scheduleMail()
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
    ui.loadState?.(false)
    api ??= await mobileSession()
    if (view !== here()) return
    if (api.url) address = api.url
    if (api.url) setDirectory(await api.call('directory'))
    if (view === here()) paint()
    showSkipped()
  }, '正在更新…')
}

// Only numeric depth goes into Android's history. Pop events belonging to
// this overlay must not close the original computer pairing sheet underneath.
function push(page, data = {}) {
  // A restored WebView can keep the previous overlay's history entry while
  // its in-memory stack is empty. Back must still reach the agent screen.
  if (!stack.length && Number.isInteger(history.state?.deepChatFriends)) history.replaceState(null, '')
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
  if (here().page === 'verify') stack[0].loadCaptcha = true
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
  push('home', { loadCaptcha: true })
  if (!api || api.url) refresh()
}

// The Android shell finishes restoring computer pairings asynchronously.
// On a fresh preset install show sign-in instead of the computer URL form.
// Restore a signed-in user's friends even when computers are paired. The
// saved host is only a hint; a verified directory response is still required.
if (location.origin === 'https://appassets.androidplatform.net') {
  const loading = document.getElementById('loading')
  const restored = new MutationObserver(showFirstScreen)
  function showFirstScreen() {
    if (!loading.hidden) return
    restored.disconnect()
    let returning = false
    try { returning = !!savedMailbox(localStorage) } catch {}
    const unpaired = !document.getElementById('pairing').hidden && document.getElementById('pairBack').hidden
    if (returning || (preset && unpaired)) open.click()
  }
  restored.observe(loading, { attributes: true, attributeFilter: ['hidden'] })
  showFirstScreen()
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
  if (view.page === 'verify') view.link ? verifyLink(view) : verifyCode(view)
  else if (!api || (api.url && !directory)) {
    const loading = node('h3')
    const retry = button('重试', refresh, 'solid fc-wide')
    ui.loadState = failed => {
      loading.textContent = failed ? '未能加载好友列表' : '正在加载好友列表…'
      retry.hidden = !failed
    }
    ui.loadState(false)
    body.append(loading, retry)
  } else if (!api.url && (!address || view.settings)) serviceSetup(view)
  else if (!api.url) signIn(view)
  else if (view.page === 'add') addFriend()
  else if (view.page === 'requests') requests()
  else if (view.page === 'devices') devices()
  else if (view.page === 'confirm') confirmation(view)
  else if (view.page === 'choose') choose(view)
  else if (view.page === 'create') createGroup()
  else if (view.page === 'members') members(view)
  else if (view.page === 'chat') chat(view)
  else if (directory.groups) home(view)
  else book()
  badges()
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
function serviceSetup(view) {
  ui.title.textContent = '连接好友服务'
  const box = form(() => {
    let target
    try { target = mailboxAddress(service.value) }
    catch (error) { return notice(error.message, true) }
    if (usingInvite) {
      if (!ticket()) return notice('请先粘贴管理员邀请。', true)
      if (parseInvite(ticket()).url !== target) return notice('服务地址与邀请不一致。', true)
      view.invite = ticket()
    }
    if (address !== target) {
      delete view.email
      delete view.retryAt
    }
    address = target
    view.settings = false
    view.invited = usingInvite
    view.loadCaptcha = true
    paint()
  })
  const service = field(box, '服务地址', 'https://….run.app', 'url')
  service.value = address
  service.maxLength = 261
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
      service.value = parseInvite(raw).url
      return '已填入服务地址'
    } catch { return }
  })
  extra.hidden = true
  box.append(toggle, extra, submitButton('继续'))
  if (address) box.append(button('返回邮箱登录', () => {
    view.settings = false
    view.loadCaptcha = true
    paint()
  }, 'link fc-wide'))
  ui.body.append(node('h3', '', '先连接好友所在的服务'),
    hint('向管理员索取好友服务地址，确认可信后继续。下一步只获取图形码。'), box,
    hint('手机和电脑共用昵称与好友，聊天记录独立。服务管理员可见设备码和好友关系。'))
}

function digits(box, title, length) {
  const input = field(box, title, length + ' 位数字')
  Object.assign(input, { inputMode: 'numeric', maxLength: length, pattern: '[0-9]{' + length + '}', required: true })
  input.oninput = () => { input.value = input.value.replace(/[^0-9]/g, '').slice(0, length) }
  return input
}

function countdown(until, update) {
  ui.tick = () => {
    clearTimeout(timer)
    const left = Math.max(0, Math.ceil((until - Date.now()) / 1000))
    update(left)
    if (left && !document.hidden) timer = setTimeout(ui.tick, 1000)
  }
}

function signIn(view) {
  let invite = view.invite || ''
  delete view.invite
  let link = false, ready = false
  ui.title.textContent = '邮箱登录 / 注册'
  const box = form(() => {
    const email = mail.value.trim()
    if (!email) return notice('请填写邮箱。', true)
    if (view.invited && !invite) return notice('请在「更多方式」的「服务设置」重新粘贴管理员邀请。', true)
    if (!link && !ready) return loadCaptcha()
    if (!link && !/^[0-9]{4}$/.test(answer.value)) return notice('请输入图片中的 4 位数字。', true)
    if (submit.disabled) return
    const proof = answer.value
    clearPuzzle('换一张')
    perform(async current => {
      if (link) await api.startLink(address, email, invite)
      else await api.startCode(address, email, proof, invite)
      if (current !== here()) return api.cancel()
      view.email = email
      if (!link) view.retryAt = Date.now() + 60000
      const masked = email[0] + '***' + email.slice(email.lastIndexOf('@'))
      push('verify', { link, masked, retryAt: view.retryAt })
    }, link ? '正在发送登录链接…' : '正在核验并发送验证码…')
  })
  const mail = field(box, '邮箱', '请输入邮箱地址', 'email')
  Object.assign(mail, { maxLength: 254, required: true, autocomplete: 'email', value: view.email || '' })
  mail.oninput = () => ui.tick()
  const puzzle = node('div', 'fc-puzzle')
  const answer = digits(puzzle, '真人验证', 4)
  const image = button('获取图形码', loadCaptcha, 'fc-image link')
  image.setAttribute('aria-label', '获取或更换图形验证码')
  const refreshImage = button('换一张', loadCaptcha)
  const note = node('div', 'row')
  note.append(hint('输入图中数字，2 分钟有效'), refreshImage)
  puzzle.append(image)
  const submit = submitButton('获取验证码')
  const more = node('div', 'row')
  const settings = button('服务设置', () => {
    api.cancel()
    view.settings = true
    paint()
  }, 'link fc-wide')
  const options = button('更多方式', () => {
    settings.hidden = switchMode.hidden = !switchMode.hidden
    options.setAttribute('aria-expanded', String(!switchMode.hidden))
  })
  options.setAttribute('aria-expanded', 'false')
  const switchMode = button('旧版邮件链接登录', () => {
    api.cancel()
    clearPuzzle()
    link = !link
    switchMode.textContent = link ? '改用邮箱验证码' : '旧版邮件链接登录'
    ui.title.textContent = link ? '邮件链接登录' : '邮箱登录 / 注册'
    answer.required = !link
    puzzle.hidden = note.hidden = link
    notice()
    controls()
    if (!link) loadCaptcha()
  }, 'link fc-wide')
  settings.hidden = switchMode.hidden = true
  more.append(options)
  box.append(puzzle, note, submit, more, switchMode, settings)
  ui.body.append(node('h3', '', '欢迎使用 DeepChat'), hint('首次验证邮箱后自动注册。'))
  if (address !== preset) ui.body.append(node('code', 'fc-code', address))
  ui.body.append(box)
  if (view.invited) ui.body.append(hint('邀请制服务每次登录需要一份新邀请。'))
  ui.clearSecret = () => {
    invite = answer.value = ''
    if (view.invited && !busy && document.hidden) notice('邀请已清除，请到「更多方式」的「服务设置」重新粘贴。', true)
  }
  countdown(view.retryAt || 0, left => {
    const waiting = !link && left && mail.value.trim().toLowerCase() === view.email?.toLowerCase()
    submit.disabled = busy || !!waiting || (!link && !ready)
    submit.textContent = link ? '发送登录链接' : waiting ? left + ' 秒后可重发' : '获取验证码'
  })
  function clearPuzzle(caption = '获取图形码') {
    ready = false
    answer.value = ''
    image.textContent = caption
    refreshImage.hidden = true
  }
  function loadCaptcha() {
    clearPuzzle()
    perform(async current => {
      const src = await api.captcha(address)
      if (current !== here()) return
      const img = node('img')
      img.alt = '4 位图形验证码'
      img.onerror = () => {
        if (image.contains(img)) {
          clearPuzzle()
          controls()
          notice('图片加载失败，请重新获取。', true)
        }
      }
      img.src = src
      image.replaceChildren(img)
      refreshImage.hidden = false
      ready = true
      notice()
    }, '正在获取图形码…')
  }
  clearPuzzle()
  if (view.loadCaptcha) {
    delete view.loadCaptcha
    ui.autoCaptcha = loadCaptcha
  }
}

function finishLogin(name, credential) {
  perform(async current => {
    const data = await api.login(name, credential)
    if (current !== here()) return
    generation++
    rooms.clear()
    setDirectory(data)
    reset()
  }, '正在验证…')
}

function verifyCode(view) {
  ui.title.textContent = '验证邮箱'
  const box = form(() => {
    if (view.blocked) return
    const value = code.value
    if (!/^[0-9]{6}$/.test(value)) return notice('请输入 6 位邮箱验证码。', true)
    ui.clearSecret()
    finishLogin('', value)
  })
  const code = digits(box, '邮箱验证码', 6)
  code.className = 'fc-otp'
  code.autocomplete = 'one-time-code'
  ui.clearSecret = () => { code.value = '' }
  const resend = button('重新获取', back)
  const submit = submitButton('验证并登录')
  const actions = node('div', 'row')
  actions.append(button('修改邮箱', back), resend)
  countdown(view.retryAt, left => {
    submit.disabled = code.disabled = busy || !!view.blocked
    resend.disabled = busy || !!left
    resend.textContent = left ? left + ' 秒后可重发' : '重新获取'
  })
  box.append(submit, actions)
  ui.body.append(node('h3', '', '请输入 6 位验证码'),
    hint('已发送至 ' + view.masked + '，5 分钟内有效。'), box,
    hint('未收到？请检查垃圾邮件。重新获取需再次完成真人验证。'))
}

function verifyLink() {
  ui.title.textContent = '验证邮箱'
  const box = form(() => {
    const name = nickname.value.trim()
    const link = read()
    if (Array.from(name).length > 20) return notice('昵称最多 20 个字。', true)
    if (!link) return notice('请粘贴邮件中的一次性登录链接。', true)
    ui.clearSecret()
    finishLogin(name, link)
  })
  const nickname = field(box, '注册昵称', '新用户填写，已有账号请留空')
  const read = secret(box, '登录链接', '粘贴邮件中的完整链接', link =>
    /^https:\/\/[a-z0-9-]+\.(firebaseapp\.com|web\.app)\/__\/auth\/(action|links)\?/.test(link) &&
    link.length <= 4096 ? '已粘贴登录链接' : '')
  box.append(submitButton('确认注册或登录'), button('取消登录', back, 'link fc-wide'))
  ui.body.append(node('h3', '', '请查收登录邮件'),
    hint('长按邮件中的登录按钮，复制链接地址，10 分钟内粘贴到这里。请勿打开、转发或交给 AI。'),
    node('code', 'fc-code', address), box, hint('未收到邮件？请检查垃圾邮件，或取消后再试。'))
}

// Only a count is exposed on the separate computer/agent screens.
function badge(el, count) {
  if (!el) return
  el.hidden = !count
  const caption = count > 99 ? '99+' : count ? String(count) : ''
  if (el.textContent !== caption) el.textContent = caption
  el.setAttribute('aria-label', count + ' 条未读')
}
function badges() {
  let count = 0
  for (const room of rooms.values()) count += room.unread
  badge(openCount, count)
  badge(agentCount, count)
  if (!directory?.groups || !ui) return
  if (!ui.unread) {
    ui.unread = button('', () => reset(), 'fc-badge fc-shortcut')
    ui.unread.setAttribute('aria-live', 'polite')
    ui.back.after(ui.unread)
  }
  badge(ui.unread, count)
}
function home(view) {
  const tabs = node('nav', 'fc-tabs')
  tabs.setAttribute('aria-label', '聊天导航')
  const tab = (label, contacts) => {
    const b = button(label, () => {
      if (!!view.contacts === contacts) return
      view.contacts = contacts
      paint()
    }, '')
    b.setAttribute('aria-pressed', String(!!view.contacts === contacts))
    return b
  }
  const messages = tab('会话', false), contacts = tab('好友', true)
  ui.unread = node('span', 'fc-badge')
  ui.unread.setAttribute('aria-live', 'polite')
  messages.append(ui.unread)
  if (directory.incoming.length) {
    const requests = node('span', 'fc-badge')
    badge(requests, directory.incoming.length)
    contacts.append(requests)
  }
  tabs.append(messages, contacts)
  ui.heading.replaceChildren(tabs)
  ui.header.append(button('发起群聊', () => push('create')))
  ui.refresh = icon('sync', '刷新会话和好友', () => receive(true))
  ui.header.append(ui.refresh)
  if (view.contacts) book()
  else conversations()
}

function conversations() {
  const rows = []
  const active = new Set()
  for (const room of rooms.values()) {
    const { route, messages, unread, order } = room
    if (!connected(route)) continue
    active.add(route.group || route.id)
    rows.push({ route, latest: messages.at(-1), unread, order })
  }
  for (const { id } of directory.groups) {
    if (!active.has(id)) rows.push({ route: { group: id } })
  }
  for (const { id, devices } of directory.friends) {
    if (!active.has(id) && devices.length) rows.push({ route: { id, peer: devices.length === 1 ? devices[0] : null } })
  }
  rows.sort((a, b) => (b.order || 0) - (a.order || 0))
  ui.body.classList.add('fc-threads')
  const list = node('ul', 'fc-people')
  list.setAttribute('aria-label', '会话列表')
  for (const { route, latest, unread } of rows) {
    const { group, id, peer } = route
    const target = group ? groupById(group) : friend(id)
    const line = node('li')
    const row = button('', () => {
      if (group || peer) push('chat', route)
      else push('choose', { id })
    }, 'fc-person fc-thread')
    const avatar = node('span', 'fc-avatar' + (group ? ' fc-group' : ''), group ? '群' : Array.from(target.name)[0])
    avatar.setAttribute('aria-hidden', 'true')
    const text = node('span', 'title')
    const heading = node('span', 'row')
    heading.append(node('bdi', '', target.name))
    if (group) heading.append(node('small', '', target.members.length + ' 人'))
    else if (target.devices.length > 1 && peer) heading.append(node('small', '', '设备 ' + (target.devices.indexOf(peer) + 1)))
    const preview = latest
      ? (latest.mine ? '我 · ' : group ? latest.sender + ' · ' : '') + latest.text
      : group ? '进入群聊' : peer ? '开始聊天' : '选择聊天设备'
    const summary = node('small', 'fc-preview', preview)
    summary.dir = 'auto'
    text.append(heading, summary)
    const meta = node('span', 'fc-meta')
    if (latest) meta.append(node('time', '', clock.format(new Date(latest.at))))
    if (unread) {
      const marker = node('span', 'fc-badge')
      badge(marker, unread)
      meta.append(marker)
    }
    row.append(avatar, text, meta)
    line.append(row)
    list.append(line)
  }
  ui.body.replaceChildren(list)
  if (!rows.length) {
    const empty = node('div', 'fc-empty')
    empty.append(node('h3', '', '暂无会话'), hint(directory.incoming.length
      ? '有人向你发来好友申请。'
      : '和好友互换好友码，开始第一段对话。'),
      button(directory.incoming.length ? '查看申请' : '添加好友', () => push(directory.incoming.length ? 'requests' : 'add')))
    ui.body.append(empty)
  }
}

function createGroup() {
  ui.title.textContent = '发起群聊'
  const choices = directory.friends
  if (choices.length < 2) {
    ui.body.append(hint('至少需要两位好友才能发起群聊。'), button('添加好友', () => push('add')))
    return
  }
  const selected = new Map()
  const box = form(() => {
    const name = input.value.trim()
    if (!name || Array.from(name).length > 24) return notice('群名需要 1 至 24 个字。', true)
    if (selected.size < 2 || selected.size > 7) return notice('请选择 2 至 7 位好友。', true)
    if ([...selected].some(([id, peer]) => friend(id)?.peer !== peer))
      return notice('好友列表已变化，请返回重新选择。', true)
    perform(async view => {
      const data = await api.call('group_create', { name, peers: [...selected.values()] })
      setDirectory(data)
      if (view !== here()) return
      if (!groupById(data.group)) return reset('群聊已创建')
      stack[stack.length - 1] = { page: 'chat', group: data.group }
      stack[0].contacts = false
      paint()
    }, '正在创建群聊…')
  })
  const input = field(box, '群名', '输入群聊名称')
  input.required = true
  input.maxLength = 48
  const submit = submitButton('创建群聊', 'link')
  submit.setAttribute('form', 'fc-create')
  box.id = 'fc-create'
  ui.header.append(submit)
  const selectedCount = hint('')
  const checkboxes = []
  const selection = () => {
    selectedCount.textContent = '选择 2–7 位好友 · 已选 ' + selected.size
    submit.disabled = busy || selected.size < 2 || !input.value.trim()
    for (const cb of checkboxes) cb.disabled = busy || (!cb.checked && selected.size >= 7)
  }
  input.oninput = selection
  ui.selection = selection
  box.append(selectedCount)
  for (const { name, id, peer } of choices) {
    const label = node('label', 'row fc-line fc-check')
    const cb = node('input')
    cb.type = 'checkbox'
    cb.onchange = () => {
      if (cb.checked) selected.set(id, peer)
      else selected.delete(id)
      selection()
    }
    checkboxes.push(cb)
    label.append(node('bdi', '', name), cb)
    box.append(label)
  }
  ui.body.append(box)
}

function members({ group }) {
  const info = groupById(group)
  if (!info) return reset('群聊已解散或你已退出。')
  ui.title.textContent = '群成员 · ' + info.members.length
  for (const person of info.members) {
    const row = node('div', 'row fc-line')
    row.append(node('bdi', '', person.name))
    if (person.devices.includes(api.device)) row.append(node('small', '', info.owner ? '我 · 群主' : '我'))
    ui.body.append(row)
  }
  const action = info.owner ? 'dissolve' : 'quit'
  ui.body.append(button(info.owner ? '解散群聊' : '退出群聊',
    () => push('confirm', { action, group, name: info.name }), 'danger fc-wide'))
}

function book() {
  const { me, friends, incoming, outgoing } = directory
  if (!directory.groups) {
    ui.title.textContent = '我的好友 · ' + friends.length
    ui.header.append(icon('sync', '刷新好友和申请', refresh))
  }
  const profile = node('div', 'fc-card')
  const row = node('div', 'row')
  row.append(node('bdi', '', me.name), button('我的设备', () => push('devices')))
  const code = node('code', '', me.code)
  const share = node('div', 'row')
  const view = here()
  const myCode = node('div', 'title')
  myCode.append(node('small', '', '我的好友码'), code)
  share.append(myCode, button('复制好友码', async () => {
    try {
      await navigator.clipboard.writeText(me.code)
      if (view === here()) notice('好友码已复制')
    } catch {
      if (view === here()) notice('请长按好友码复制。')
    }
  }))
  profile.append(row, share)
  alertControls(profile)
  const actions = node('div', 'fc-actions')
  const openRequests = () => {
    push('requests')
    refresh()
  }
  actions.append(button('添加好友', () => push('add'), 'solid'),
    button('新申请 · ' + incoming.length, openRequests, incoming.length ? 'fc-accept' : 'fc-neutral'))
  ui.body.append(profile, actions)
  if (friends.length) people(friends, 'friends')
  else {
    const empty = node('div', 'fc-empty')
    empty.append(node('h3', '', '还没有好友'), hint(incoming.length
      ? '打开「新申请」，同意好友申请后就能聊天。'
      : '把你的好友码发给对方，或点「添加好友」输入对方的好友码。'))
    ui.body.append(empty)
  }
  if (outgoing.length) ui.body.append(button('已发出的申请 · ' + outgoing.length, openRequests, 'link fc-wide'))
}
function addFriend() {
  ui.title.textContent = '添加好友'
  const box = form(() => {
    const value = input.value.replace(/[\s-]/g, '').toLowerCase()
    if (!/^[a-f0-9]{16}$/.test(value) || value === directory.me.code) return notice('请核对对方的 16 位好友码。', true)
    update('request', { code: value }, '已发出好友申请')
  })
  const input = field(box, '好友码', '对方的 16 位好友码')
  input.maxLength = 32
  box.append(submitButton('发送好友申请'))
  ui.body.append(box, hint('对方同意后，你们会出现在彼此的好友列表里。'))
}
function requests() {
  const { incoming, outgoing } = directory
  ui.title.textContent = '新申请 · ' + incoming.length
  ui.header.append(icon('sync', '刷新好友和申请', refresh))
  if (incoming.length) people(incoming, 'incoming')
  else ui.body.append(hint('暂无新的好友申请。'))
  if (outgoing.length) {
    ui.body.append(node('h3', 'fc-label', '已发出的申请 · ' + outgoing.length))
    people(outgoing, 'outgoing')
  }
}
function people(items, group) {
  const list = node('ul', 'fc-people')
  list.setAttribute('aria-label', { friends: '好友列表', incoming: '收到的申请', outgoing: '已发出的申请' }[group])
  for (const { name, id, peer, devices } of items) {
    const subject = { peer, id }
    const row = node('li', 'row fc-line')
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
    list.append(row)
  }
  ui.body.append(list)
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
    hint('私聊只发到选中的设备。群消息会发到其他成员的所有登录设备。'))
  if (api.url !== preset) ui.body.append(hint('其他设备也需要使用以下服务。'), node('code', 'fc-code', api.url))
  directory.devices.forEach((peer, i) => {
    const owner = peer === api.device
    deviceRow(peer, owner ? '本机' : '设备 ' + (i + 1), owner ? null :
      button('退出', () => push('confirm', { action: 'revoke', peer }), 'danger'))
  })
  ui.body.append(button('退出本机', () => push('confirm', { action: 'logout', peer: api.device }), 'danger fc-wide'))
}
function confirmation({ action, id, peer, group, name }) {
  const [title, text, label] = {
    dissolve: ['解散群聊？', '所有成员都将退出该群，已送达的消息无法撤回。', '确认解散'],
    quit: ['退出群聊？', '本机将清除此群的聊天记录和未读消息。', '确认退出'],
    remove: ['删除好友？', '这会解除双方的好友关系并清除手机上的聊天记录。已发出的消息无法撤回。', '删除好友'],
    revoke: ['让这台设备退出？', '请核对设备码。退出不会远程清除设备上已有的消息。', '确认退出'],
    logout: ['退出本机？', '这会清除手机中的会话和未读消息。账号、好友、其他设备和电脑上的 AI 配对均保留。', '退出本机']
  }[action]
  ui.title.textContent = title
  if (name) ui.body.append(node('bdi', '', name))
  if (peer) ui.body.append(node('code', 'fc-code', peer))
  ui.body.append(hint(text), button(label, () => {
    if (action === 'logout') {
      perform(async () => {
        await api.logout()
        forget()
        reset('本机已退出')
      })
    } else if (group && groupById(group)?.owner === (action === 'dissolve')) {
      update('group_leave', { group }, action === 'dissolve' ? '群聊已解散' : '已退出群聊')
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
function atBottom(feed) {
  return feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60
}
function markVisible() {
  const view = here()
  if (view?.page !== 'chat' || document.hidden || !atBottom(ui.body)) return
  const room = rooms.get(roomKey(view))
  if (!room?.unread) return
  try { api.markRead(view) }
  catch (error) { return notice(error.message, true) }
  room.unread = 0
  ui.jump.hidden = true
  badges()
}
function renderFeed(follow) {
  const view = here(), feed = ui.body
  const room = rooms.get(roomKey(view))
  const bubbles = (room?.messages || []).map(item => {
    const bubble = node('div', item.mine ? 'bubble user' : 'bubble')
    if (view.group && !item.mine) bubble.append(node('bdi', 'fc-sender', item.sender))
    const text = node('p', '', item.text)
    text.dir = 'auto'
    bubble.append(text, node('time', '', clock.format(new Date(item.at)) + (item.mine ? ' · 已投递' : '')))
    return bubble
  })
  feed.replaceChildren(...bubbles)
  if (!bubbles.length) feed.append(hint(view.group ? '和群里的朋友打个招呼吧。' : '发出第一条消息吧。'))
  if (follow) feed.scrollTop = feed.scrollHeight
  if (room?.unread) {
    ui.jump.textContent = room.unread + ' 条新消息 ↓'
    ui.jump.hidden = follow
    markVisible()
  }
}
function addMessage(route, item) {
  if (!connected(route)) return
  const key = roomKey(route)
  const room = rooms.get(key) || { route, messages: [], unread: 0 }
  room.messages.push(item)
  if (room.messages.length > 100) room.messages.shift()
  room.order = ++order
  if (!item.mine) room.unread++
  rooms.set(key, room)
  // A completed poll may belong to a chat that was just closed. Never
  // draw its messages over the new recipient or mark that other chat read.
  if (here()?.page === 'chat' && roomKey(here()) === key) renderFeed(item.mine || atBottom(ui.body))
}
function deliver(item) {
  const { group, link: id, peer } = item
  addMessage(group ? { group } : { id, peer }, item)
}
function showActivity() {
  badges()
  if (!busy && here()?.page === 'home' && directory?.groups && !here().contacts) conversations()
}
function showSkipped() {
  if (!skipped || !ui || !directory) return
  ui.pollError = true
  notice('已跳过 ' + skipped + ' 条过期或无法验证的消息。', true)
  skipped = 0
}
function scheduleMail() {
  clearTimeout(mailTimer)
  if (busy || polling || document.hidden || !api?.url || !directory) return
  let due
  if (directory.groups) due = Math.max(throttledUntil, Math.min(nextInbox, nextDirectory))
  else if (here()?.page === 'chat' && connected(here())) due = nextInbox
  else return
  mailTimer = setTimeout(receive, Math.max(0, due - Date.now()))
}
function revalidateViews() {
  if (!here()) return
  const view = here()
  const chat = stack.find(item => item.page === 'chat')
  if (chat && !connected(chat)) return reset('会话已变化，请重新选择。', true)
  if (view.page === 'chat') showTitle(view)
  else if (['home', 'choose', 'members', 'requests'].includes(view.page)) paint()
}
async function refreshDirectory() {
  nextDirectory = Date.now() + 90000
  setDirectory(await api.call('directory'))
  revalidateViews()
}
async function receive(manual = false) {
  clearTimeout(mailTimer)
  if (busy || document.hidden || polling || !directory || !api?.url) return
  if (Date.now() < throttledUntil) return scheduleMail()
  const epoch = generation, view = here()
  polling = true
  controls()
  try {
    if (directory.groups) {
      if (Date.now() >= nextDirectory || (manual && view?.page === 'home')) {
        await refreshDirectory()
        if (generation !== epoch) return
      }
      if (directory.groups && (manual || Date.now() >= nextInbox)) {
        lastPull = Date.now()
        nextInbox = lastPull + (streaming ? 300000 : 60000)
        // A newly added group/device may have sent a message since the last
        // directory. Reuse the same inbox batch after one membership refresh.
        const { items, full, more, unknown, skipped: invalid } = await api.inbox(refreshDirectory)
        if (generation !== epoch) return
        if (!unknown && !full) channel?.postMessage('fetched')
        if (more) signalWake()
        else if (unknown) nextInbox = Math.min(nextInbox, Date.now() + 15000)
        skipped += invalid
        for (const item of items) deliver(item)
        showActivity()
        if (full && ui) {
          ui.pollError = true
          return notice('未读消息已满，请先查看其他会话再刷新。', true)
        }
        if (skipped && !busy) return showSkipped()
      }
    } else if (view?.page === 'chat' && connected(view)) {
      nextInbox = Date.now() + 60000
      const items = await api.poll(view.peer)
      if (generation === epoch) for (const item of items) addMessage(view, item)
    }
    if (view === here() && !busy && ui?.pollError) {
      ui.pollError = false
      notice()
    }
  } catch (error) {
    if (generation === epoch) {
      nextInbox = Math.min(nextInbox, Date.now() + 15000)
      if (error.code === 'daily_limit' || error.code === 'rate_limit') {
        const retry = Date.now() + (error.code === 'daily_limit' ? 900000 : 90000)
        throttledUntil = nextInbox = nextDirectory = retry
      }
      if (expired(error) || (!busy && view === here() && ui)) {
        if (ui) ui.pollError = true
        await handleError(error, view)
      }
    }
  } finally {
    polling = false
    controls()
    scheduleMail()
  }
}
function showTitle(view) {
  const group = groupById(view.group)
  ui.title.textContent = group ? group.name : friend(view.id).name
  ui.title.dir = 'auto'
  ui.subtitle.textContent = group ? group.members.length + ' 人' : fingerprint(view.peer)
}
function chat(view) {
  if (!connected(view)) return reset('会话已变化，请重新选择。', true)
  ui.subtitle = node('small')
  ui.heading.append(ui.subtitle)
  showTitle(view)
  if (view.group) ui.header.append(button('成员', () => push('members', { group: view.group })))
  ui.refresh = icon('sync', '立即收取', () => receive(true))
  ui.header.append(ui.refresh)
  if (!directory.groups) {
    const note = hint('旧版服务 · 仅收取当前会话')
    note.classList.add('fc-note')
    ui.body.before(note)
  }
  ui.body.classList.add('fc-feed')
  ui.body.setAttribute('role', 'log')
  ui.body.onscroll = markVisible
  ui.jump = button('', () => {
    ui.body.scrollTop = ui.body.scrollHeight
    markVisible()
  }, 'link fc-jump')
  ui.jump.hidden = true
  const box = form(() => {
    const text = draft.value.trim()
    if (!text || here() !== view || !connected(view)) return
    if (Array.from(text).length > 2000) return notice('每条消息最多 2,000 个字。', true)
    const original = draft.value
    perform(async () => {
      const message = view.group ? await api.sendGroup(view.group, text) : await api.send(view.peer, text)
      addMessage(view, message)
      if (here() !== view) return showActivity()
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
  draft.placeholder = '发消息…'
  draft.setAttribute('aria-label', view.group ? '给群聊发消息' : '给好友留言')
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
  panel.append(ui.jump, box)
  renderFeed(true)
  if (!directory.groups) {
    nextInbox = 0
    scheduleMail()
  }
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    clearTimeout(timer)
    clearTimeout(mailTimer)
    ui?.clearSecret?.()
  } else if (ui?.tick) ui.tick()
  else if (api?.url && directory) {
    markVisible()
    nextInbox = Math.max(lastPull + 800, throttledUntil)
    scheduleMail()
  } else if (here()?.page === 'home' && api?.url) refresh()
})
window.addEventListener('pagehide', () => {
  clearTimeout(timer)
  clearTimeout(mailTimer)
  api?.cancel()
  ui?.clearSecret?.()
})
