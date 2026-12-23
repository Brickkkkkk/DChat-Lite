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
      if (pathname === '/v1/directory' && directoryOffline)
        return route.fulfill({ status: 503, headers, json: { error: 'unavailable' } })
      if (pathname === '/v1/request' && args.code === 'b'.repeat(16)) contacts.outgoing = [bob]
      if (pathname === '/v1/accept' && args.id === alice.id && args.peer === alice.peer) {
        contacts.incoming = []
        contacts.friends = [alice]
      }
      const directory = { me: { peer: device, name: '测试好友', code: 'a'.repeat(16) },
        devices: [device], ...contacts }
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
    await page.evaluate(() => localStorage.removeItem('deepchat-friend-mailbox-v1'))
    calls.length = 0
    await page.reload()
    await page.locator('#home').waitFor()
    assert.equal(await panel.isVisible(), false)
    assert.deepEqual(calls, [])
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
    console.log('Offline Android login, contact list and conversation checks passed')
  } finally {
    await browser?.close()
    fs.rmSync(root, { force: true, recursive: true })
  }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
