import * as api from './api.js'

const byId = id => document.getElementById(id)
const android = location.origin === 'https://appassets.androidplatform.net'
const hosts = new Map()
const drafts = new Map()
const tabs = ['contacts', 'accounts', 'devices']
const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const date = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
let page = 'contacts'
let contact = null
let masked = false
let toastTimer
let lastFeed = null
let lastList = null
let returning = false
try { masked = localStorage.getItem('dc-hide-balances') === '1' } catch {}

function node(tag, css, text) {
  const el = document.createElement(tag)
  if (css) el.className = css
  if (text != null) el.textContent = text
  return el
}

function icon(id) {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', '#' + id)
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

function say(id, message) {
  const el = byId(id)
  el.hidden = !message
  if (el.textContent !== message) el.textContent = message || ''
}

function toast(message) {
  clearTimeout(toastTimer)
  say('toast', message)
  toastTimer = setTimeout(() => say('toast', ''), 5000)
}

function confirmAction(question, warning, action, onConfirm) {
  const dialog = byId('confirm')
  say('question', question)
  say('warning', warning)
  say('yes', action)
  dialog.returnValue = ''
  dialog.onclose = () => { if (dialog.returnValue === 'yes') onConfirm() }
  dialog.showModal()
}

function lookup({ id, kind }) {
  const host = hosts.get(id)
  const agent = host?.data.agents.find(a => a.kind === kind)
  return agent && { host, agent, key: JSON.stringify([id, kind]) }
}

function addHost(data, online) {
  for (const h of hosts.values()) {
    if (h.data.url === data.url) dropHost(h)
  }
  const host = { data, online, error: '', pending: '', epoch: 0, fetching: false, next: 0 }
  hosts.set(data.id, host)
  return host
}

function dropHost(host) {
  ++host.epoch
  hosts.delete(host.data.id)
  for (const a of host.data.agents) drafts.delete(JSON.stringify([host.data.id, a.kind]))
}

// The host supplies a shared account alias only for agents billed together.
// Different computers keep independent chat sessions even when sharing quota.
function directory() {
  const rows = []
  const wallets = new Map()
  for (const host of hosts.values()) {
    for (const agent of host.data.agents) {
      const key = JSON.stringify([agent.kind, agent.account || host.data.id])
      if (!wallets.has(key)) wallets.set(key, { members: [], balance: null })
      const wallet = wallets.get(key)
      const row = { host, agent, wallet }
      rows.push(row)
      wallet.members.push(row)
      const b = agent.balance
      if (!wallet.balance || (b?.items.length && (!wallet.balance.items.length ||
          (b.updatedAt || 0) > (wallet.balance.updatedAt || 0)))) {
        wallet.balance = b
      }
    }
  }
  for (const w of wallets.values()) {
    w.shared = w.members.length > 1
    w.stale = !w.members.some(r => r.host.online) || w.balance?.note?.startsWith('上次记录') ||
      Date.now() - (w.balance?.updatedAt || 0) > 300000
  }
  return { rows, wallets }
}

function status(host, agent) {
  if (host.online === null) return '连接中'
  if (!host.online) return '离线'
  if (host.pending === agent?.kind || agent?.busy) return '工作中'
  return '在线'
}

function avatar(host, agent) {
  const state = host.online ? (agent.busy ? 'busy' : 'online') : ''
  const el = node('span', 'avatar ' + agent.kind + ' ' + state)
  el.append(icon({ codex: 'terminal', dsh: 'layers', antigravity: 'orbit' }[agent.kind]))
  return el
}

function brief(wallet) {
  if (masked) return ['••••', '余额已隐藏']
  const item = wallet.balance?.items[0]
  const value = item ? (Number.isFinite(item.remainingPercent) ? '余 ' : '') + item.value : '未同步'
  const label = [item?.label, wallet.shared && '共享', item && wallet.stale && '上次记录'].filter(Boolean).join(' · ')
  return [value, label || '查看详情']
}

function person({ host, agent, wallet }) {
  const button = node('button', 'person row')
  const title = node('span', 'title')
  title.append(node('b', '', agent.name), node('small', '', host.data.name + ' · ' + status(host, agent)))
  const amount = node('span', wallet.stale ? 'amount stale' : 'amount')
  const [value, label] = brief(wallet)
  amount.append(node('b', value === '未同步' ? 'unavailable' : '', value), node('small', '', label))
  button.append(avatar(host, agent), title, amount)
  button.onclick = () => navigate('chat', { id: host.data.id, kind: agent.kind })
  return button
}

function metric(item) {
  const el = node('div', 'metric')
  const row = node('div', 'row')
  row.append(node('span', '', item.label), node('b', '', item.value))
  el.append(row)
  if (Number.isFinite(item.remainingPercent)) {
    const bar = node('progress')
    bar.max = 100
    bar.value = Math.max(0, Math.min(100, item.remainingPercent))
    bar.setAttribute('aria-label', item.label + '剩余比例')
    el.append(bar)
  }
  if (item.resetsAt > 0) el.append(node('small', '', date.format(item.resetsAt) + ' 重置'))
  return el
}

function bill({ members, balance, shared, stale }) {
  const el = node('article', 'bill')
  const agent = members[0].agent
  el.append(node('h3', '', [balance?.source || agent.name, agent.account].filter(Boolean).join(' · ')))
  el.append(node('small', 'meta', members.map(r => r.host.data.name + ' / ' + r.agent.name).join('、')))
  if (masked) {
    el.append(node('small', 'meta', '余额已隐藏'))
    return el
  }
  for (const item of balance?.items || []) el.append(metric(item))
  if (balance?.note) el.append(node('small', 'meta', balance.note))
  else if (!balance?.items.length) el.append(node('small', 'meta', '暂无数据，请刷新余额'))
  const sync = balance?.updatedAt && date.format(balance.updatedAt)
  const note = [shared && '共享额度', stale && balance?.items.length && '上次记录',
    sync && sync + ' 更新'].filter(Boolean)
  if (note.length) el.append(node('small', 'meta', note.join(' · ')))
  return el
}

function device(host) {
  const el = node('article', 'device')
  const row = node('div', 'row')
  const button = node('button', 'danger', '移除')
  button.disabled = Boolean(host.pending)
  button.onclick = () => {
    confirmAction('移除「' + host.data.name + '」？',
      '将撤销此手机的配对并清除本机记录。若电脑离线，请在电脑上另行撤销授权。', '移除', () => remove(host))
  }
  row.append(icon('computer'), node('h3', '', host.data.name), button)
  el.append(row, node('small', '', host.data.url),
    node('small', 'meta', status(host) + ' · ' + (host.data.agents.map(a => a.name).join('、') || '未启用 Agent')))
  if (host.error) el.append(node('p', 'error', host.error))
  return el
}

function renderHome() {
  for (const id of tabs) byId(id).setAttribute('aria-pressed', String(page === id))
  byId('mask').hidden = page === 'devices'
  byId('mask').setAttribute('aria-label', masked ? '显示余额' : '隐藏余额')
  document.documentElement.classList.toggle('masked', masked)
  const entries = [...hosts.values()]
  const busy = entries.some(h => h.fetching === 'balances' || h.refreshQueued)
  byId('refresh').setAttribute('aria-busy', String(busy))
  byId('refresh').disabled = busy
  const { rows, wallets } = directory()
  const key = JSON.stringify([page, masked, entries.map(h => [h.data.id, h.data.name, h.online,
    h.error, h.pending, h.data.agents.map(a => [a.kind, a.name, a.account, a.balance, a.busy])]),
  [...wallets.values()].map(w => w.stale)])
  if (key === lastList) return
  lastList = key
  const list = byId('list')
  const focused = [...list.querySelectorAll('button')].indexOf(document.activeElement)
  const count = entries.filter(h => h.online).length + ' / ' + entries.length + ' 台电脑在线'
  if (page === 'devices') {
    say('summary', count)
    list.replaceChildren(...entries.map(device))
    say('hint', '在另一台电脑上启动 DeepChat，再点右上角的加号配对。请始终从同一个手机入口打开。')
  } else if (page === 'accounts') {
    say('summary', wallets.size + ' 个账户 · 共享额度只列一次')
    list.replaceChildren(...[...wallets.values()].map(bill))
    say('hint', '余额按来源显示。点击右上角刷新，离线记录仅供参考。')
  } else {
    say('summary', rows.length + ' 个 Agent · ' + count)
    list.replaceChildren(...rows.map(person))
    say('hint', !rows.length ? '请在电脑端启用 Agent，再刷新联系人。'
      : entries.some(h => h.online === false) ? '部分电脑离线。打开「电脑」查看连接状态。'
      : '每台电脑的会话彼此独立。点击 + 添加更多电脑。')
  }
  if (focused >= 0) list.querySelectorAll('button')[focused]?.focus({ preventScroll: true })
}

function renderFeed(host, agent, key) {
  const feed = byId('feed')
  const messages = (agent.messages || []).slice(-40)
  const hash = JSON.stringify([key, messages, agent.busy, host.online])
  if (lastFeed === hash) return
  const follow = !lastFeed || feed.scrollHeight - feed.clientHeight - feed.scrollTop < 70
  lastFeed = hash
  const content = document.createDocumentFragment()
  if (!messages.length && !agent.busy) {
    const empty = node('div', 'empty')
    empty.append(avatar(host, agent), node('h3', '', agent.name),
      node('p', 'fine', '在「' + host.data.name + '」开启独立对话。默认简短回复。'))
    content.append(empty)
  }
  for (const m of messages) {
    const bubble = node('p', 'bubble ' + m.role, m.text)
    bubble.dir = 'auto'
    if (m.at > 0) bubble.append(node('time', '', clock.format(m.at)))
    content.append(bubble)
  }
  if (agent.busy && host.online) content.append(node('span', 'fine', '正在处理…'))
  feed.replaceChildren(content)
  if (follow) feed.scrollTop = feed.scrollHeight
}

function renderChat() {
  const current = lookup(contact)
  if (!current) return navigate('contacts')
  const { host, agent, key } = current
  say('who', agent.name)
  say('where', host.data.name + ' · ' + status(host, agent))
  const { wallet } = directory().rows.find(r => r.agent === agent)
  const [value, label] = brief(wallet)
  byId('quota').replaceChildren(node('b', '', value), node('span', '', label + '  ›'))
  renderFeed(host, agent, key)
  say('chatError', host.error || (!host.online && host.online !== null ? '电脑离线，请检查连接' : ''))
  controls(host, agent)
}

function controls(host, agent) {
  const blocked = !host.online || Boolean(host.pending)
  byId('send').hidden = Boolean(agent.busy)
  byId('send').disabled = blocked || Boolean(agent.busy) || !byId('draft').value.trim()
  byId('cancel').hidden = !agent.busy
  byId('cancel').disabled = blocked
  byId('reset').disabled = blocked || Boolean(agent.busy)
}

function render() {
  byId('brand').hidden = page === 'chat'
  byId('home').hidden = !tabs.includes(page)
  byId('chat').hidden = page !== 'chat'
  byId('pairing').hidden = page !== 'pair'
  byId('add').hidden = byId('refresh').hidden = byId('home').hidden
  if (page === 'chat') renderChat()
  else if (page === 'pair') {
    say('pairTitle', hosts.size ? '添加一台电脑' : '连接你的第一台电脑')
    byId('firstPair').hidden = android || Boolean(hosts.size)
    byId('nextPair').hidden = android || !hosts.size
    byId('appPair').hidden = !android
    byId('phoneOrigin').textContent = '--phone-origin ' + location.origin
    byId('pairBack').hidden = !hosts.size
  } else renderHome()
}

function resizeDraft() {
  const draft = byId('draft')
  draft.style.height = 'auto'
  draft.style.height = Math.min(draft.scrollHeight, 140) + 'px'
}

function navigate(next, target = null) {
  // Android's system back button follows same-document history. Keep device
  // names, drafts, URLs and pairing codes out of that history.
  if (android && hosts.size && !returning) {
    const sheet = next === 'chat' || next === 'pair'
    if (sheet && !history.state?.sheet) history.pushState({ sheet: true }, '', '#' + next)
    if (!sheet && history.state?.sheet) {
      returning = true
      history.back()
    }
  }
  if (page === 'chat') {
    byId('feed').replaceChildren()
    byId('quota').replaceChildren()
  }
  if (page === 'pair') byId('code').value = ''
  page = hosts.size ? next : 'pair'
  contact = target
  lastList = lastFeed = null
  say('toast', '')
  if (page === 'pair') {
    say('pairError', '')
    byId('url').value = android || hosts.size ? '' : location.origin
  }
  const current = contact && lookup(contact)
  byId('draft').value = current ? drafts.get(current.key) || '' : ''
  render()
  if (current) {
    resizeDraft()
    sync(current.host)
  }
  if (tabs.includes(page)) byId('home').querySelector('.scroll').scrollTop = 0
}

// Read responses from before a write must never undo a send, reset or revoke.
async function sync(host, balances = false) {
  if (host.pending || host.fetching) {
    if (balances && host.fetching !== 'balances' && host.pending !== 'remove') {
      host.refreshQueued = true
      render()
    }
    return
  }
  balances ||= host.refreshQueued === true
  host.refreshQueued = false
  const epoch = host.epoch
  host.fetching = balances ? 'balances' : 'state'
  if (balances) render()
  try {
    const data = await api.refresh(host.data, { balances })
    if (epoch !== host.epoch) return
    host.data = data
    host.online = true
    host.error = ''
  } catch (error) {
    if (epoch !== host.epoch) return
    host.online = false
    host.error = error.message
    if (balances) toast(host.data.name + ' · ' + error.message)
  } finally {
    host.fetching = false
    host.next = Date.now() + (host.online ? 25000 : 12000)
    if (host.refreshQueued && hosts.get(host.data.id) === host) sync(host)
    render()
  }
}

function poll(force = false) {
  if (document.hidden) return
  for (const host of hosts.values()) {
    if (force || host.next <= Date.now() || contact?.id === host.data.id ||
        (host.online && host.data.agents.some(a => a.busy))) sync(host)
  }
}

async function remove(host) {
  if (host.pending) return
  ++host.epoch
  host.pending = 'remove'
  render()
  try {
    const revoked = await api.forget(host.data)
    dropHost(host)
    navigate('devices')
    toast(revoked ? '已解除配对' : '已从本机移除，请在电脑端撤销授权')
  } catch (error) {
    host.pending = ''
    render()
    toast(error.message)
  }
}

async function act(op) {
  const current = contact && lookup(contact)
  if (!current || !current.host.online || current.host.pending) return
  const { host, agent, key } = current
  const draft = byId('draft')
  const text = draft.value.trim()
  if (op === 'send' && (!text || agent.busy)) return
  ++host.epoch
  host.pending = agent.kind
  host.error = ''
  render()
  try {
    host.data = await api[op](host.data, agent.kind, text)
    if (op === 'send' && drafts.get(key)?.trim() === text) {
      drafts.delete(key)
      if (contact && lookup(contact)?.key === key) {
        draft.value = ''
        resizeDraft()
        lastFeed = null
      }
    }
    host.next = 0
  } catch (error) {
    host.error = error.message
    toast(error.message)
  } finally {
    host.pending = ''
    if (host.refreshQueued) sync(host)
    render()
  }
}

byId('pairForm').onsubmit = async e => {
  e.preventDefault()
  const submit = byId('pairSubmit')
  if (submit.disabled) return
  say('pairError', '')
  submit.disabled = byId('pairBack').disabled = true
  say('pairSubmit', '正在配对…')
  const code = byId('code').value
  byId('code').value = ''
  try {
    const url = byId('url').value.trim()
    if (android && !/^https:\/\//i.test(url)) throw new Error('请填写电脑端显示的私有 HTTPS 地址。')
    const data = await api.pair(url, code)
    const host = addHost(data, true)
    navigate('contacts')
    sync(host, true)
  } catch (error) {
    say('pairError', error.message)
  } finally {
    submit.disabled = byId('pairBack').disabled = false
    say('pairSubmit', '配对电脑')
  }
}
for (const id of tabs) byId(id).onclick = () => navigate(id)
byId('refresh').onclick = () => { for (const host of hosts.values()) sync(host, true) }
byId('add').onclick = () => navigate('pair')
byId('pairBack').onclick = byId('back').onclick = () => navigate('contacts')
byId('quota').onclick = () => navigate('accounts')
byId('mask').onclick = () => {
  masked = !masked
  try { localStorage.setItem('dc-hide-balances', masked ? '1' : '0') } catch {}
  render()
}
byId('draft').oninput = e => {
  const { key, host, agent } = lookup(contact)
  drafts.set(key, e.target.value)
  resizeDraft()
  controls(host, agent)
}
byId('draft').onkeydown = e => {
  if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && e.keyCode !== 229) {
    e.preventDefault()
    act('send')
  }
}
byId('composer').onsubmit = e => { e.preventDefault(); act('send') }
byId('cancel').onclick = () => act('cancel')
byId('reset').onclick = () => {
  const current = contact
  confirmAction('开启新会话？', '清空这个联系人的手机对话，下次发送时使用新的上下文。', '新会话',
    () => { if (contact === current) act('reset') })
}

async function start() {
  if (!android && 'serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {
    toast('离线入口暂不可用，请保持第一台电脑在线')
  })
  const saved = await api.listHosts()
  for (const data of saved) addHost(data, null)
  const prefill = !android && new URLSearchParams(location.hash.slice(1)).get('host')
  if (location.hash) history.replaceState(null, '', location.pathname)
  byId('loading').hidden = true
  navigate(prefill ? 'pair' : 'contacts')
  if (prefill) byId('url').value = prefill
  poll(true)
  setInterval(poll, 2000)
  document.addEventListener('visibilitychange', () => poll(true))
  window.addEventListener('online', () => poll(true))
  if (android) window.addEventListener('popstate', () => {
    const sheet = page === 'chat' || (hosts.size && page === 'pair')
    if (returning) {
      returning = false
      // A tap may already have opened a different contact during history.back().
      if (sheet) history.pushState({ sheet: true }, '', '#' + page)
      return
    }
    if (byId('confirm').open) byId('confirm').close('no')
    if (sheet) navigate('contacts')
  })
}
start().catch(e => say('loading', e.message || '无法读取配对，请检查浏览器存储权限并刷新。'))
