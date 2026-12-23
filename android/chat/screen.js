import { mailboxAddress, mobileSession, parseInvite, savedMailbox } from './session.js'

// Private chats have their own session and DOM. Nothing in this screen needs
// the computer pairing keys, agent messages or their navigation state.
const panel = document.getElementById('friendPanel')
const open = document.getElementById('openFriends')
const phone = document.getElementById('phone')
const preset = __DEEPCHAT_DEFAULT_SERVICE__
const stack = []
const here = () => stack.at(-1)
const rooms = new Map()
const roomKey = ({ id, peer }) => id + ':' + peer
const friend = id => directory?.friends.find(person => person.id === id)
const connected = view => friend(view.id)?.devices.includes(view.peer)
const fingerprint = value => value.slice(0, 6) + '…' + value.slice(-6)
let api, directory, ui, busy = false, polling = false, timer
let generation = 0, address = preset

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
  if (view.page === 'verify' && !view.link && ['code_locked', 'email_expired'].includes(error.code))
    view.blocked = true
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
    ui.loadState?.(false)
    api ??= await mobileSession()
    if (view !== here()) return
    if (api.url) address = api.url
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
  directory = null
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
    reset('已登录')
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

function book() {
  const { me, friends, incoming, outgoing } = directory
  ui.title.textContent = '我的好友 · ' + friends.length
  ui.header.append(icon('sync', '刷新好友和申请', refresh))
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
    hint('用同一邮箱登录其他设备即可同步昵称和好友。消息只发到选中的设备。'))
  if (api.url !== preset) ui.body.append(hint('其他设备也需要使用以下服务。'), node('code', 'fc-code', api.url))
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
  } else if (ui?.tick) ui.tick()
  else if (here()?.page === 'chat') receive()
  else if (here()?.page === 'home' && api?.url && !ui.body.querySelector('input')?.value) refresh()
})
window.addEventListener('pagehide', () => {
  clearTimeout(timer)
  api?.cancel()
  ui?.clearSecret?.()
})
