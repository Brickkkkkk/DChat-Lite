// Test fixture. No Firestore or cloud account required.
import { createMailbox } from '../mailbox.js'
import { mailboxServer } from '../http.js'
import { memoryStore } from './memory.js'
import { createHash, randomBytes } from 'node:crypto'
import { emailAuth, emailId } from '../email.js'
import { Failure } from '../protocol.js'

// Loopback integration only. Use synthetic accounts and never send mail.
const pending = new Map()
const store = memoryStore()
const key = process.env.DCHAT_INVITE_KEY
const auth = process.env.DEEPCHAT_TEST_EMAIL === 'code' ? emailAuth(store, {
  DCHAT_INVITE_KEY: key, DCHAT_EMAIL_METHOD: 'code', DCHAT_ACCESS_MODE: 'private',
  DCHAT_PRIVATE_IDS: ['a', 'b', 'c'].map(u => emailId(Buffer.from(key, 'hex'), u + '@example.test')).join(':')
}, undefined, {
  digits: size => '012345'.slice(0, size), sendCode: async () => {}
}) : process.env.DEEPCHAT_TEST_EMAIL === '1' ? {
  mode: process.env.DEEPCHAT_TEST_MIGRATION === '1' ? 'invite' : 'private',
  allowed: () => true,
  async preflight(action, body, device) {
    if (!/^[abc]@example\.test$/.test(body.email)) throw new Failure(403, 'account_denied')
    if (action === 'email_start') {
      pending.set(device, body.email)
      return { challenge: 'a'.repeat(32) }
    }
    if (pending.get(device) !== body.email || body.challenge !== 'a'.repeat(32)
        || body.link !== 'https://sample.firebaseapp.com/__/auth/action?mode=signIn&oobCode=example-1234') {
      throw new Failure(403, 'email_unverified')
    }
    pending.delete(device)
    return {
      account: createHash('sha256').update(body.email).digest('hex'),
      grant: randomBytes(16).toString('hex')
    }
  }
} : null
const dispatch = await createMailbox(store, key, Date.now, auth)
const server = mailboxServer(dispatch)
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port))
