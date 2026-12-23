// Run setup() once in your own standalone Google Apps Script project.
// A web request never invokes setup and never supplies a sender, subject or body.
function setup() {
  const props = PropertiesService.getScriptProperties()
  if (!props.getProperty('DEEPCHAT_KEY')) {
    const key = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '').toLowerCase()
    props.setProperty('DEEPCHAT_KEY', key)
  }
}

function signedMessage_(event) {
  if (!event || !event.postData || event.postData.contents.length > 1024) return null
  const input = JSON.parse(event.postData.contents)
  if (typeof input.payload !== 'string' || typeof input.signature !== 'string' ||
      !/^[0-9a-f]{64}$/.test(input.signature)) return null
  const key = PropertiesService.getScriptProperties().getProperty('DEEPCHAT_KEY')
  if (!key || !/^[0-9a-f]{64}$/.test(key)) return null
  const expected = Utilities.computeHmacSha256Signature(input.payload, key, Utilities.Charset.UTF_8)
  let difference = 0
  for (let i = 0; i < 32; i++) {
    difference |= (expected[i] & 255) ^ parseInt(input.signature.slice(2 * i, 2 * i + 2), 16)
  }
  if (difference) return null
  const data = JSON.parse(input.payload)
  if (!Number.isSafeInteger(data.at) || Math.abs(Date.now() - data.at) > 90000 ||
      typeof data.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(data.nonce) ||
      typeof data.email !== 'string' || data.email.length > 254 ||
      !/^[a-z0-9_+%'.-]+@[a-z0-9.-]+\.[a-z0-9-]+$/.test(data.email) ||
      typeof data.code !== 'string' || !/^[0-9]{6}$/.test(data.code)) return null
  return data
}

// Keep a bounded 24h history of nonces, never addresses or codes.
function reserve_(nonce) {
  const lock = LockService.getScriptLock()
  if (!lock.tryLock(1500)) return false
  try {
    const props = PropertiesService.getScriptProperties()
    const now = Date.now()
    const recent = JSON.parse(props.getProperty('RECENT') || '[]').filter(x => now - x.at < 86400000)
    if (recent.length >= 30 || recent.some(x => x.nonce === nonce)) return false
    // Preserve headroom for other scripts using this Google account.
    if (!(MailApp.getRemainingDailyQuota() > 10)) return false
    props.setProperty('RECENT', JSON.stringify(recent.concat({ nonce, at: now })))
    return true
  } finally {
    lock.releaseLock()
  }
}

function doPost(event) {
  let response = { ok: false }
  try {
    const data = signedMessage_(event)
    if (data && reserve_(data.nonce)) {
      MailApp.sendEmail({
        to: data.email, name: 'DeepChat', subject: 'DeepChat 邮箱验证码',
        body: '你的 DeepChat 验证码是 ' + data.code +
          '，5 分钟内有效。\n\n请在刚才申请验证码的设备上输入。请勿转发或告诉他人，包括 AI 助手。\n如果不是你本人操作，请忽略这封邮件。'
      })
      response = { ok: true, nonce: data.nonce }
    }
  } catch (_) {
    // No logging of inputs, exception messages or mail provider responses.
  }
  return ContentService.createTextOutput(JSON.stringify(response)).setMimeType(ContentService.MimeType.JSON)
}
