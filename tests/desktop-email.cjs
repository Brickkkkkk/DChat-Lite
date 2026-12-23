// Optional, offline UI regression test. Run with Node 22+ and Playwright available.
// Set DEEPCHAT_BROWSER_CHANNEL=chrome to use a locally installed headless Chrome.
const assert = require('node:assert/strict')
const path = require('node:path')
const { chromium } = require('playwright')

async function test() {
  const { captchaImage } = await import('../cloud/captcha.js')
  const browser = await chromium.launch({ channel: process.env.DEEPCHAT_BROWSER_CHANNEL, headless: true, chromiumSandbox: true })
  try {
    const context = await browser.newContext({
      offline: true, serviceWorkers: 'block', viewport: { width: 360, height: 610 }, colorScheme: 'light'
    })
    const page = await context.newPage()
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const capture = async name => {
      if (!process.env.DEEPCHAT_SCREENSHOTS) return
      await page.screenshot({ path: path.join(process.env.DEEPCHAT_SCREENSHOTS, name + '.png') })
    }
    const url = 'https://demo.run.app', email = 'demo@example.org', captcha = 'a'.repeat(32)
    const directory = { me: null, friends: [], incoming: [], outgoing: [], synced: true }
    const state = { me: 'f'.repeat(64), directory, cloud: {} }
    const actions = []
    let badImage = true, session = 0
    await context.route('**/*', route => {
      const request = route.request()
      const { origin, pathname } = new URL(request.url())
      if (origin === 'https://deepchat.invalid') {
        if (['/index.html', '/app.js', '/style.css'].includes(pathname)) {
          return route.fulfill({ path: path.join(__dirname, '..', 'web', pathname) })
        }
        if (pathname === '/api/state') return route.fulfill({ json: state })
        if (pathname.startsWith('/api/contacts/')) {
          const body = request.postDataJSON(), action = pathname.split('/').pop()
          actions.push({ action, body })
          if (action === 'email_captcha') {
            const image = badImage ? Buffer.from('<svg/>').toString('base64') : captchaImage('0123')
            return route.fulfill({ json: { captcha, image } })
          }
          if (action === 'email_start') {
            if (body.answer === '1111') return route.fulfill({ status: 400, json: { error: '请更换图形验证码' } })
            Object.assign(directory, {
              emailPending: true, emailMethod: body.answer ? 'code' : 'link', emailUrl: url, emailSession: String(++session)
            })
            return route.fulfill({ json: {} })
          }
          if (action === 'email_login' || action === 'cancel_login') {
            if (action === 'email_login') {
              if (body.code === '222222') return route.fulfill({ status: 400, json: { error: '验证码有误' } })
              directory.me = { name: '小蓝', code: '0123456789abcdef' }
              directory.devices = [state.me]
              state.cloud.url = url
            }
            Object.assign(directory, { emailPending: false, emailMethod: null, emailUrl: null, emailSession: null })
            return route.fulfill({ json: {} })
          }
          if (action === 'refresh') return route.fulfill({ json: {} })
          if (action === 'open') {
            state.peer = body.peer
            state.messages = []
            directory.active = body.peer
            return route.fulfill({ json: {} })
          }
        }
      }
      errors.push('Unexpected request: ' + pathname)
      return route.abort()
    })
    await page.clock.install()
    await page.goto('https://deepchat.invalid/index.html')
    const click = id => page.click('#' + id)
    const fill = (id, value) => page.fill('#' + id, value)
    const visible = id => page.waitForSelector('#' + id)
    await click('getStarted')
    await capture('service')
    assert.equal(await page.isVisible('#email'), false)
    await fill('serviceUrl', 'https://invalid.example.org')
    await click('saveProfile')
    assert.equal(actions.length, 0)
    await fill('serviceUrl', url)
    await click('saveProfile')
    await page.getByText('图形验证码格式有误', { exact: false }).waitFor()
    assert.equal(await page.isVisible('#captchaImage'), false)
    assert.equal(await page.isDisabled('#saveProfile'), true)
    assert.deepEqual(actions, [{ action: 'email_captcha', body: { url } }])
    badImage = false
    await click('captchaButton')
    await visible('captchaImage')
    await fill('email', email)
    await click('refreshCaptcha')
    await visible('captchaImage')
    await capture('login')
    await fill('captchaAnswer', '123')
    await click('saveProfile')
    assert.deepEqual(actions, Array(3).fill({ action: 'email_captcha', body: { url } }))
    await page.clock.fastForward(121000)
    assert.equal(await page.isVisible('#captchaImage'), false)
    assert.equal(await page.isDisabled('#saveProfile'), true)
    assert.equal(actions.length, 3)
    await click('captchaButton')
    await visible('captchaImage')
    await fill('captchaAnswer', '1111')
    await click('saveProfile')
    await page.getByText('请更换图形验证码').waitFor()
    assert.equal(await page.isDisabled('#saveProfile'), true)
    await click('captchaButton')
    const send = async () => {
      await visible('captchaImage')
      await fill('captchaAnswer', '0123')
      await click('saveProfile')
      await visible('emailCode')
      assert.deepEqual(actions.at(-1), { action: 'email_start', body: { url, email, captcha, answer: '0123' } })
    }
    await send()
    await capture('code')
    assert.equal(await page.isDisabled('#resendCode'), true)
    await page.clock.fastForward(61000)
    await click('resendCode')
    await visible('captchaImage')
    assert.deepEqual(actions.slice(-2), [
      { action: 'cancel_login', body: {} }, { action: 'email_captcha', body: { url } }
    ])
    assert.equal(await page.inputValue('#email'), email)
    await send()
    await click('cancelLogin')
    await visible('captchaImage')
    assert.equal(await page.inputValue('#email'), '')
    await fill('email', email)
    await send()
    await fill('emailCode', '222222')
    await click('finishLogin')
    await page.getByText('验证码有误').waitFor()
    assert.equal(await page.inputValue('#emailCode'), '')
    await fill('emailCode', '301234')
    await click('hideContacts')
    assert.equal(await page.inputValue('#emailCode'), '')
    await click('getStarted')
    assert.equal(await page.isDisabled('#resendCode'), true)
    await page.locator('#emailCode').evaluate(field => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text', '001 003')
      field.dispatchEvent(new ClipboardEvent('paste', { clipboardData }))
    })
    await click('finishLogin')
    await visible('homeBook')
    await visible('homeEmpty')
    assert.equal(await page.textContent('#homeTitle'), '我的好友 · 0')
    assert.equal(await page.isVisible('#pairForm'), false)
    await capture('no-friends')
    await click('homeAdd')
    await visible('addressBook')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'codeEntry')
    await click('hideContacts')
    assert.deepEqual(actions.at(-1), { action: 'email_login', body: { session: String(session), code: '001003' } })
    assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0])
    // Existing single-device account binds the current service, with the link method only by explicit choice.
    directory.devices = []
    await page.reload()
    await click('getStarted')
    await click('accountDevices')
    await visible('captchaImage')
    assert.equal(await page.isVisible('#serviceUrl'), false)
    await page.click('#otherMethods summary')
    await click('switchMethod')
    await fill('email', email)
    await click('saveProfile')
    await visible('loginLink')
    assert.deepEqual(actions.at(-1), { action: 'email_start', body: { url, email } })
    const link = 'https://demo.firebaseapp.com/__/auth/action?example'
    await fill('loginLink', link)
    await click('finishLogin')
    await visible('homeBook')
    assert.deepEqual(actions.at(-1), { action: 'email_login', body: { session: String(session), link, name: '' } })
    // A service invitation is previewed first. The image request never includes the invitation.
    directory.me = null
    directory.devices = []
    state.cloud = {}
    const token = '1234567890.' + 'a'.repeat(32) + '.' + 'b'.repeat(64)
    const invite = 'dchat-invite-v1.' + Buffer.from(JSON.stringify({ url, token })).toString('base64url')
    await page.reload()
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.setViewportSize({ width: 300, height: 550 })
    await click('getStarted')
    await click('useTicket')
    await fill('ticket', invite)
    await visible('ticketPreview')
    assert.equal(actions.at(-1).action, 'email_login')
    await click('saveProfile')
    await visible('captchaImage')
    assert.deepEqual(actions.at(-1), { action: 'email_captcha', body: { url } })
    await fill('email', email)
    await capture('narrow')
    await fill('captchaAnswer', '0123')
    await click('saveProfile')
    await visible('emailCode')
    assert.deepEqual(actions.at(-1).body, { url, email, invite, captcha, answer: '0123' })
    await click('hideContacts')
    await click('getStarted')
    await click('cancelLogin')
    await visible('ticket')
    assert.equal(await page.inputValue('#ticket'), '')
    assert.equal(actions.at(-1).action, 'cancel_login')
    // Managed installs go straight to email, including on a small desktop panel.
    directory.defaultService = url
    actions.length = 0
    await page.emulateMedia({ colorScheme: 'light' })
    await page.setViewportSize({ width: 360, height: 610 })
    await page.reload()
    await visible('captchaImage')
    assert.deepEqual(actions, [{ action: 'email_captcha', body: { url } }])
    assert.equal(await page.textContent('#contactsTitle'), '邮箱登录 / 注册')
    assert.equal(await page.isVisible('#email'), true)
    assert.equal(await page.isVisible('#serviceUrl'), false)
    assert.equal(await page.isVisible('#ticket'), false)
    assert.doesNotMatch(await page.innerText('#contacts'), /服务地址|邀请|run\.app/)
    assert.equal(await page.textContent('#connection'), '消息与好友')
    await capture('preset')
    await page.click('#otherMethods summary')
    await click('customService')
    await visible('serviceUrl')
    assert.equal(await page.isVisible('#email'), false)
    await click('defaultLogin')
    await visible('captchaImage')
    await fill('email', email)
    await send()
    assert.doesNotMatch(await page.innerText('#contacts'), /服务地址|好友服务|run\.app/)
    await capture('preset-code')
    await click('cancelLogin')
    await visible('captchaImage')
    await fill('email', email)
    await send()
    await fill('emailCode', '301234')
    await click('finishLogin')
    await visible('homeBook')
    assert.deepEqual(actions.at(-1), { action: 'email_login', body: { session: String(session), code: '301234' } })
    // A stored service wins, even if a different one came bundled in a later update.
    directory.devices = []
    directory.defaultService = 'https://other.run.app'
    await page.reload()
    await click('getStarted')
    await click('accountDevices')
    await visible('captchaImage')
    assert.deepEqual(actions.at(-1), { action: 'email_captcha', body: { url } })
    assert.equal(await page.textContent('#serviceHost'), 'demo.run.app')
    directory.devices = [state.me]
    const friend = (name, c, devices = [c.repeat(64)]) => ({ name, id: c.repeat(32), peer: c.repeat(64), devices })
    directory.friends = [friend('小禾', 'a'), friend('小林', 'b', ['b'.repeat(64), 'c'.repeat(64)]), friend('阿青', 'd', [])]
    directory.incoming = [friend('小满', 'e')]
    await page.reload()
    await visible('homeList')
    assert.equal(await page.locator('#homeList li').count(), 3)
    assert.equal(await page.locator('#homeList button').count(), 2)
    assert.equal(await page.textContent('#homeTitle'), '我的好友 · 3')
    await capture('friends')
    await click('homeRequests')
    await visible('incoming')
    await click('hideContacts')
    await page.locator('#homeList button').nth(1).click()
    await visible('deviceList')
    assert.equal(await page.locator('#deviceList li').count(), 2)
    await click('hideContacts')
    await page.locator('#homeList button').first().click()
    await visible('chat')
    assert.deepEqual(actions.at(-1), { action: 'open', body: { peer: 'a'.repeat(64), id: 'a'.repeat(32) } })
    await click('friends')
    await visible('connections')
    assert.equal(await page.locator('#connections li').count(), 3)
    await page.locator('#connections button.person').nth(1).click()
    await page.locator('#deviceList button').nth(1).click()
    await page.waitForSelector('#contacts', {state:'hidden'})
    assert.deepEqual(actions.at(-1), { action: 'open', body: { peer: 'c'.repeat(64), id: 'b'.repeat(32) } })
    assert.deepEqual(errors, [])
    console.log('Desktop email login passed (offline browser, simulated API).')
  } finally {
    await browser.close()
  }
}
test().catch(error => { console.error(error); process.exitCode = 1 })
