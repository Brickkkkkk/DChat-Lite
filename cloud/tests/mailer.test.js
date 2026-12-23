import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import { codeSender } from '../mailer.js'

const source = readFileSync(new URL('../../deploy/google-mail/Code.gs', import.meta.url), 'utf8')
const deployment = 'A'.repeat(50)
const email = 'a@example.test'

function script(remaining = 100) {
  const props = new Map()
  const mail = []
  const app = vm.createContext({
    PropertiesService: { getScriptProperties: () => ({
      getProperty: key => props.get(key), setProperty: (k, v) => props.set(k, v)
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    Utilities: {
      getUuid: randomUUID, Charset: { UTF_8: 'utf8' },
      computeHmacSha256Signature: (body, key) => [...new Int8Array(createHmac('sha256', key).update(body).digest())]
    },
    MailApp: { getRemainingDailyQuota: () => remaining - mail.length, sendEmail: data => mail.push(data) },
    ContentService: { MimeType: { JSON: 'application/json' }, createTextOutput: s => ({ setMimeType: () => s }) }
  })
  vm.runInContext(source, app)
  app.setup()
  const key = props.get('DEEPCHAT_KEY')
  app.setup()
  assert.equal(key, props.get('DEEPCHAT_KEY'))
  const post = contents => JSON.parse(app.doPost({ postData: { contents } }))
  return { config: JSON.stringify({ type: 'google', deployment, key }), props, mail, post, key }
}

test('send-only Apps Script accepts signed mail once, with no code in the subject, URL or script properties', async () => {
  const { config, props, mail, post } = script()
  const destination = 'https://script.googleusercontent.com/macros/echo?user_content_key=dummy'
  let first, ack
  const send = codeSender(config, async (url, options) => {
    if (!first) {
      assert.equal(url, 'https://script.google.com/macros/s/' + deployment + '/exec')
      assert.equal(options.method, 'POST')
      assert.equal(options.redirect, 'manual')
      first = options.body
      assert.equal(first.includes(props.get('DEEPCHAT_KEY')), false)
      ack = post(first)
      return Response.redirect(destination, 302)
    }
    assert.equal(url, destination)
    assert.equal(options.method, 'GET')
    assert.equal(options.redirect, 'error')
    assert.equal(options.body, undefined)
    return Response.json(ack)
  })
  await send(email, '001234')
  assert.deepEqual(post(first), { ok: false })
  assert.equal(mail.length, 1)
  assert.equal(mail[0].to, email)
  assert.match(mail[0].body, /001234/)
  assert.doesNotMatch(mail[0].subject, /001234/)
  assert.doesNotMatch(JSON.stringify([...props]), /"001234"|example\.test/)
  assert.deepEqual(Object.keys(ack).sort(), ['nonce', 'ok'])
})

test('invalid, stale or tampered requests and header injection do not trigger mail', () => {
  const { post, mail, key } = script()
  const sign = input => {
    const payload = JSON.stringify({ nonce: '1'.repeat(32), at: Date.now(), email, code: '123456', ...input })
    return JSON.stringify({ payload, signature: createHmac('sha256', key).update(payload).digest('hex') })
  }
  for (const data of ['{}', '?', sign({ at: Date.now() - 120_000 }), sign({ email: email + '\nbcc:foo@example.test' }),
    sign({ email: email + ',b@example.test' }), sign({ code: '12345' }), sign({}).replace(email, 'b@example.test')]) {
    assert.deepEqual(post(data), { ok: false })
  }
  assert.equal(mail.length, 0)
  for (let n = 0; n < 31; n++) assert.equal(post(sign({ nonce: n.toString(16).padStart(32, '0') })).ok, n < 30)
  assert.equal(mail.length, 30)
})

test('the Google sender keeps the last ten recipients in reserve', () => {
  const { post, key, mail } = script(10)
  const payload = JSON.stringify({ nonce: '1'.repeat(32), at: Date.now(), email, code: '123456' })
  const signature = createHmac('sha256', key).update(payload).digest('hex')
  assert.deepEqual(post(JSON.stringify({ payload, signature })), {ok: false})
  assert.equal(mail.length, 0)
})

test('invalid sender, unexpected redirects and forged delivery receipts fail closed', async () => {
  const { config } = script()
  for (const input of [undefined, '{}', '{', config.replace(deployment, '../../x')]) assert.equal(codeSender(input), null)
  for (const response of [Response.redirect('https://example.test/macros/echo'),
    Response.redirect('https://script.googleusercontent.com/macros/echo', 307),
    Response.json({ ok: true }), Response.json({ ok: false })]) {
    let count = 0
    const send = codeSender(config, async () => { count++; return response })
    await assert.rejects(send(email, '123456'), /unavailable/)
    assert.equal(count, 1)
  }
})

test('Apps Script deployment uses integer literals its parser accepts', () => {
  assert.doesNotMatch(source, /\b[0-9]+_[0-9]/)
})
