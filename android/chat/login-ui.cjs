// Optional offline Android WebView regression suite, using the bundled assets.
// Run with Playwright available and DEEPCHAT_BROWSER_CHANNEL=chrome for local Chrome.
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { chromium } = require('playwright')

const base = 'https://appassets.androidplatform.net'
const preset = 'https://demo-only.run.app'
const custom = 'https://custom-only.run.app'
const original = path.join(__dirname, '../../mobile/public')
function bundle(root, name, service) {
  const out = path.join(root, name)
  fs.mkdirSync(out)
  fs.copyFileSync(path.join(original, 'index.html'), path.join(out, 'index.html'))
  execFileSync(process.execPath, [path.join(__dirname, 'bundle.js'), out], {
    env: { ...process.env, DEEPCHAT_DEFAULT_SERVICE: service }, stdio: 'pipe'
  })
  return out
}

async function run() {
  const { captchaImage } = await import('../../cloud/captcha.js')
  const { deviceIdentity, newId } = await import('./messages.js')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deepchat-android-login-'))
  let browser
  try {
    const configured = bundle(root, 'preset', preset + '/')
    const generic = bundle(root, 'generic', '')
    assert.throws(() => bundle(root, 'invalid', preset + '/admin'), /Cloud Run HTTPS/)
    assert(!fs.readFileSync(path.join(generic, 'friends.js'), 'utf8').includes(preset))
    browser = await chromium.launch({ headless: true, chromiumSandbox: true, channel: process.env.DEEPCHAT_BROWSER_CHANNEL })
    const context = await browser.newContext({
      offline: true, serviceWorkers: 'block', viewport: { width: 360, height: 640 }
    })
    const calls = [], errors = []
    let phone, ready = false
    const inbox = []
    const identities = [1, 2, 3].map(seed => deviceIdentity(new Uint8Array(32).fill(seed)))
    let assets = configured
    let paired = false, directoryOffline = false
    const alice = { id: '00000000-0000-4000-8000-000000000001', name: '小青',
      peer: '1'.repeat(64), devices: ['1'.repeat(64)] }
    const bob = { id: '00000000-0000-4000-8000-000000000002', name: '小白和他的电脑与手机测试长昵称',
      peer: '2'.repeat(64), devices: ['2'.repeat(64), '3'.repeat(64)] }
    const contacts = { friends: [], incoming: [], outgoing: [] }
    await context.route('**/*', route => {
      const req = route.request()
      const { origin, pathname } = new URL(req.url())
      if (origin === base) {
        if (paired && pathname === '/api.js') return route.fulfill({
          contentType: 'application/javascript', body: 'export const listHosts=async()=>[{id:"test",name:"PC",agents:[]}]'
        })
        const file = pathname === '/' ? 'index.html' : pathname.slice(1)
        if (!/^[a-z0-9.-]+$/.test(file)) return route.abort()
        const candidate = path.join(assets, file)
        const src = fs.existsSync(candidate) ? candidate : path.join(original, file)
        return fs.existsSync(src) ? route.fulfill({ path: src }) : route.abort()
      }
      if (![preset, custom].includes(origin)) return route.abort()
      const headers = { 'access-control-allow-origin': base, 'access-control-allow-methods': 'POST',
        'access-control-allow-headers': 'content-type' }
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
      const { device, payload } = req.postDataJSON()
      const args = JSON.parse(Buffer.from(payload, 'base64url'))
      calls.push({ origin, pathname, args })
      if (pathname === '/v1/email_login' && args.code !== '001234')
        return route.fulfill({ status: 403, headers, json: { error: 'code_invalid' } })
      if (pathname === '/v1/email_login') phone = { device, box: args.box, keySig: args.keySig }
      if (pathname === '/v1/directory' && directoryOffline)
        return route.fulfill({ status: 503, headers, json: { error: 'unavailable' } })
      if (pathname === '/v1/request' && args.code === 'b'.repeat(16)) contacts.outgoing = [bob]
      if (pathname === '/v1/accept' && args.id === alice.id && args.peer === alice.peer) {
        contacts.incoming = []
        contacts.friends = [alice]
      }
      const directory = { me: { peer: device, name: '测试好友', code: 'a'.repeat(16) },
        devices: [device], ...contacts }
      if (ready) {
        const group = contacts.groups[0]
        if (pathname === '/v1/group_create') {
          assert.deepEqual(args.peers, [alice.peer, bob.peer])
          assert.equal(args.name, '山间散步')
          const id = newId()
          contacts.groups.push({ id, name: args.name, owner: true,
            members: [{ ...directory.me, devices: [device] }, alice, bob] })
          return route.fulfill({ headers, json: { ...directory, group: id } })
        }
        if (pathname === '/v1/group_leave') {
          assert.equal(args.group, group.id)
          contacts.groups.length = 0
          return route.fulfill({ headers, json: directory })
        }
        if (pathname === '/v1/group_keys') return route.fulfill({ headers, json: {
          keys: identities.map(({ device: peer, box, keySig }) => ({ peer, box, keySig }))
        } })
        if (pathname === '/v1/group_send') {
          assert.equal(args.packets.length, 3)
          for (const recipient of identities) {
            const { packet } = args.packets.find(p => p.peer === recipient.device)
            assert.equal(recipient.open(device, { id: args.id, packet }, Date.now(), group.id).text, '明天见')
          }
          return route.fulfill({ headers, json: {} })
        }
        if (pathname === '/v1/inbox') return route.fulfill({ headers, json: { messages: inbox } })
        if (pathname === '/v1/inbox_ack') {
          for (const receipt of args.receipts) {
            const i = inbox.findIndex(m => m.receipt === receipt)
            if (i !== -1) inbox.splice(i, 1)
          }
          return route.fulfill({ headers, json: {} })
        }
      }
      const json = {
        '/v1/email_captcha': { image: captchaImage('0123'), captcha: 'c'.repeat(32) },
        '/v1/email_start': { method: 'code', challenge: 'b'.repeat(32) },
        '/v1/email_login': directory,
        '/v1/directory': directory,
        '/v1/request': directory,
        '/v1/accept': directory,
        '/v1/poll': { messages: [] }
      }[pathname]
      return json ? route.fulfill({ json, headers }) : route.abort()
    })
    const page = await context.newPage()
    page.setDefaultTimeout(5000)
    page.on('pageerror', error => errors.push(error.message))
    const panel = page.locator('#friendPanel')
    const button = name => panel.getByRole('button', { name, exact: true })
    const captcha = panel.getByRole('img', { name: '4 位图形验证码' })
    await page.goto(base)
    await captcha.waitFor()
    assert.equal(await panel.locator('input[type=url]').count(), 0)
    assert.equal(await button('服务设置').isVisible(), false)
    assert.match(await panel.innerText(), /邮箱登录 \/ 注册/)
    assert.doesNotMatch(await panel.innerText(), /run\.app|服务地址|白名单|邀请/)
    assert.deepEqual(calls, [{ origin: preset, pathname: '/v1/email_captcha', args: {} }])
    await button('返回').click()
    await page.locator('#pairing').waitFor()
    await page.locator('#openFriends').click()
    await captcha.waitFor()
    assert.equal(calls.length, 2)
    await panel.locator('input[type=email]').fill('demo@example.test')
    await panel.locator('input[inputmode=numeric]').fill('0123')
    await button('获取验证码').click()
    await panel.locator('.fc-otp').fill('001233')
    await button('验证并登录').click()
    await panel.getByText(/邮箱验证码有误/).waitFor()
    assert.equal(await button('我的设备').count(), 0)
    assert.equal(calls.at(-2).pathname, '/v1/email_start')
    assert.deepEqual(calls.at(-2).args, { email: 'demo@example.test', captcha: 'c'.repeat(32), answer: '0123' })
    await panel.locator('.fc-otp').fill('001234')
    await button('验证并登录').click()
    await button('我的设备').waitFor()
    assert.equal(calls.at(-1).args.code, '001234')
    const heading = name => panel.getByRole('heading', { name, exact: true })
    const fits = async () => assert(await panel.locator('.fc-body').evaluate(
      el => el.scrollWidth <= el.clientWidth && el.scrollHeight > 0))
    await page.setViewportSize({ width: 320, height: 568 })
    await heading('我的好友 · 0').waitFor()
    assert((await panel.innerText()).includes('还没有好友'))
    assert((await panel.innerText()).includes('我的好友码'))
    assert.equal(await panel.locator('.fc-card code').innerText(), 'a'.repeat(16))
    await button('新申请 · 0').waitFor()
    await fits()
    await button('添加好友').click()
    await panel.getByLabel('好友码').fill('b'.repeat(16))
    await button('发送好友申请').click()
    await button('已发出的申请 · 1').waitFor()
    contacts.incoming = [alice]
    await button('新申请 · 0').click()
    await heading('新申请 · 1').waitFor()
    await fits()
    await button('同意').click()
    await heading('我的好友 · 1').waitFor()
    contacts.outgoing = []
    contacts.friends.push(bob)
    await button('刷新好友和申请').click()
    await heading('我的好友 · 2').waitFor()
    const friends = panel.getByRole('list', { name: '好友列表' })
    assert.equal(await friends.getByRole('listitem').count(), 2)
    await fits()
    await friends.getByText(alice.name).click()
    await heading(alice.name).waitFor()
    await button('立即收取').waitFor()
    await button('返回').click()
    await friends.getByText(bob.name).click()
    await heading('选择聊天设备').waitFor()
    await button('聊天').nth(1).click()
    await heading(bob.name).waitFor()
    await page.waitForFunction(() => !document.querySelector('#friendPanel button[aria-label="立即收取"]').disabled)
    assert.deepEqual(calls.filter(x => x.pathname === '/v1/poll').map(x => x.args.peer),
      [alice.peer, bob.devices[1]])
    await button('返回').click()
    await heading('选择聊天设备').waitFor()
    await button('返回').click()
    await heading('我的好友 · 2').waitFor()
    await button('我的设备').click()
    assert.doesNotMatch(await panel.innerText(), /run\.app/)
    paired = true
    directoryOffline = true
    await page.reload()
    await heading('未能加载好友列表').waitFor()
    assert.doesNotMatch(await panel.innerText(), /我的好友 · 0|还没有好友/)
    directoryOffline = false
    await button('重试').click()
    await heading('我的好友 · 2').waitFor()
    await button('返回').click()
    await page.locator('#openFriends').click()
    await heading('我的好友 · 2').waitFor()
    // An upgrade must restore a device's original mailbox before consulting the preset.
    await page.evaluate(value => localStorage.setItem('deepchat-friend-mailbox-v1', value), custom)
    calls.length = 0
    await page.reload()
    await button('我的设备').waitFor()
    assert.deepEqual(calls, [{ origin: custom, pathname: '/v1/directory', args: {} }])
    await button('我的设备').click()
    assert((await panel.innerText()).includes(custom))
    // Modern service. Deliver messages before any conversation is opened.
    ready = true
    const [first, second, secondLaptop] = identities
    alice.peer = first.device
    alice.devices = [first.device]
    bob.peer = second.device
    bob.devices = [second.device, secondLaptop.device]
    contacts.groups = []
    contacts.signal = 'https://test-only.asia-southeast1.firebasedatabase.app/signals/' + '2'.repeat(64) + '.json'
    await page.addInitScript(() => {
      window.addEventListener('load', () => {
        // Exercise the same Android message channel as a real WebView. No
        // system service, Google credentials or live subscription is involved.
        const { port1, port2 } = new MessageChannel()
        window.signalCommands = []
        window.eventMarker = value => port1.postMessage(value)
        let enabled = false
        port1.onmessage = ({ data }) => {
          window.signalCommands.push(data)
          if (data === 'on' || data === 'off') enabled = data === 'on'
          if (data !== 'fetched') port1.postMessage('state:live:' + (enabled ? 'on' : 'off'))
        }
        window.postMessage('deepchat-alerts-v1', location.origin, [port2])
      })
    })
    const send = (from, route, text) => {
      const packet = from.seal(phone.device, phone, text, Date.now(), route.group)
      inbox.push({ receipt: newId(), peer: from.device, ...route, ...packet })
    }
    const stored = () => page.evaluate(() => JSON.stringify(localStorage))
    send(first, { link: alice.id }, '下楼吃饭')
    send(secondLaptop, { link: bob.id }, '刚到')
    send(first, { link: alice.id }, '左边的桌子')
    inbox.push({ peer: alice.peer, link: alice.id, receipt: newId(), id: newId(), packet: 'bad' })
    calls.length = 0
    await page.reload()
    const threads = panel.getByRole('list', { name: '会话列表' })
    const counts = async n => {
      await panel.locator('.fc-tabs .fc-badge').first().getByText(new RegExp('^' + n + '$')).waitFor()
    }
    await counts(3)
    await page.waitForFunction(() => window.signalCommands?.some(c => c.startsWith('bind:https:')))
    assert.deepEqual(await page.evaluate(() => window.signalCommands.filter(c => c.startsWith('bind:'))),
      ['bind:' + contacts.signal])
    assert(!(await stored()).includes(contacts.signal))
    assert(!(await panel.innerText()).includes(contacts.signal))
    await panel.getByText('已跳过 1 条过期或无法验证的消息。').waitFor()
    assert.equal(await threads.locator('.fc-badge').count(), 2)
    assert.deepEqual(calls.map(x => x.pathname), ['/v1/directory', '/v1/inbox', '/v1/inbox_ack'])
    assert.doesNotMatch(await stored(), /下楼吃饭|左边的桌子|刚到/)
    await fits()
    await page.reload()
    await counts(3)
    await threads.getByText(alice.name).click()
    await heading(alice.name).waitFor()
    await panel.getByText('左边的桌子').waitFor()
    await panel.locator('.fc-shortcut').getByText('1', { exact: true }).waitFor()
    assert.doesNotMatch(await panel.innerText(), /刚到/)
    send(secondLaptop, { link: bob.id }, '在楼下')
    const beforeWake = calls.filter(x => x.pathname === '/v1/inbox').length
    await page.evaluate(() => { for (let n = 0; n < 8; n++) window.eventMarker('wake') })
    await panel.locator('.fc-shortcut').getByText('2', { exact: true }).click()
    await counts(2)
    assert.equal(calls.filter(x => x.pathname === '/v1/inbox').length, beforeWake + 1)
    await threads.getByText(bob.name).click()
    await heading(bob.name).waitFor()
    await panel.getByText('在楼下').waitFor()
    await panel.getByText('刚到').waitFor()
    assert.equal(await panel.locator('.fc-shortcut').isVisible(), false)
    await button('返回').click()
    await button('发起群聊').click()
    await panel.getByLabel('群名').fill('山间散步')
    const choices = panel.getByRole('checkbox')
    await choices.first().check()
    assert(await button('创建群聊').isDisabled())
    await choices.nth(1).check()
    await fits()
    await button('创建群聊').click()
    await heading('山间散步').waitFor()
    await panel.getByLabel('给群聊发消息').fill('明天见')
    await button('发送').click()
    await panel.getByText('明天见').waitFor()
    const group = contacts.groups[0].id
    send(first, { group }, '好呀')
    send(second, { link: bob.id }, '几点见')
    await button('立即收取').click()
    await panel.getByText('好呀').waitFor()
    assert.equal(await panel.locator('.fc-sender').innerText(), alice.name)
    assert.doesNotMatch(await panel.innerText(), /几点见/)
    await button('返回').click()
    await counts(1)
    await fits()
    if (process.env.DEEPCHAT_UI_PREVIEW_DIR) {
      await page.screenshot({ path: path.join(process.env.DEEPCHAT_UI_PREVIEW_DIR, 'android-threads.png') })
    }
    // Agent screens keep collecting human messages, without exposing text.
    await button('返回').click()
    await panel.waitFor({ state: 'hidden' })
    await page.locator('#home').waitFor()
    send(secondLaptop, { group }, '在哪集合')
    const resume = hidden => page.evaluate(hide => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: hide })
      document.dispatchEvent(new Event('visibilitychange'))
    }, hidden)
    await resume(true)
    await resume(false)
    await page.locator('#openFriends .fc-badge').getByText('2', { exact: true }).waitFor()
    assert.doesNotMatch(await page.locator('#phone').innerText(), /在哪集合/)
    await page.locator('#openFriends').click()
    await counts(2)
    await threads.getByText('山间散步').click()
    await panel.getByText('在哪集合').waitFor()
    await page.setViewportSize({ width: 390, height: 744 })
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))))
    await fits()
    const composer = await panel.locator('.fc-compose').boundingBox()
    assert(composer.y > 500 && composer.y + composer.height <= 744)
    if (process.env.DEEPCHAT_UI_PREVIEW_DIR) {
      await page.screenshot({ path: path.join(process.env.DEEPCHAT_UI_PREVIEW_DIR, 'android-group.png') })
    }
    await button('成员').click()
    await heading('群成员 · 3').waitFor()
    await button('解散群聊').click()
    await button('确认解散').click()
    await counts(1)
    assert.doesNotMatch(await threads.innerText(), /山间散步/)
    assert(!calls.some(x => x.pathname === '/v1/poll'))
    await button('好友').click()
    await button('我的设备').waitFor()
    await button('开启后台提醒').click()
    await button('关闭后台提醒').waitFor()
    await fits()
    if (process.env.DEEPCHAT_UI_PREVIEW_DIR) {
      await page.screenshot({ path: path.join(process.env.DEEPCHAT_UI_PREVIEW_DIR, 'android-alerts.png') })
    }
    await button('关闭后台提醒').click()
    await button('开启后台提醒').waitFor()
    await page.evaluate(() => window.eventMarker('blocked'))
    await button('去设置后台提醒').click()
    await page.waitForFunction(() => window.signalCommands.includes('settings'))
    assert(await page.evaluate(() => window.signalCommands.every(c => c.startsWith('bind:') ||
      ['fetched', 'settings', 'on', 'off'].includes(c))))
    await page.evaluate(() => localStorage.removeItem('deepchat-friend-mailbox-v1'))
    calls.length = 0
    await page.reload()
    await page.locator('#home').waitFor()
    assert.equal(await panel.isVisible(), false)
    assert.deepEqual(calls, [])
    await page.waitForFunction(() => window.signalCommands?.includes('bind:'))
    paired = false
    assets = generic
    await page.reload()
    await page.locator('#openFriends').click()
    await panel.locator('input[type=url]').fill(custom)
    assert.deepEqual(calls, [])
    await button('继续').click()
    await captcha.waitFor()
    assert.deepEqual(calls, [{ origin: custom, pathname: '/v1/email_captcha', args: {} }])
    await button('更多方式').click()
    await button('旧版邮件链接登录').click()
    await button('发送登录链接').waitFor()
    await button('服务设置').click()
    assert.equal(await panel.locator('input[type=url]').inputValue(), custom)
    assert.deepEqual(errors, [])
    console.log('Offline Android login, contacts, groups, conversation list, signal wake and unread checks passed')
  } finally {
    await browser?.close()
    fs.rmSync(root, { force: true, recursive: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
