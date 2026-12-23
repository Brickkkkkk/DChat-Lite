import { setTimeout as delay } from 'node:timers/promises'
import { emailAuth } from './email.js'
import { createMailbox } from './mailbox.js'
import { mailboxServer } from './http.js'
import { firestoreStore } from './firestore.js'
import { verifySignalDelivery } from './signals.js'

async function start() {
  const store = firestoreStore(process.env)
  const realtime = { origin: process.env.DCHAT_SIGNAL_ORIGIN, writer: process.env.DCHAT_SIGNAL_WRITER }
  const checkUntil = Number(process.env.DCHAT_SIGNAL_CHECK_UNTIL || 0)
  const check = checkUntil > Date.now()
  let dispatch
  // IAM grants can take time to propagate during the first deployment.
  for (let attempt = 0; ; attempt++) {
    try {
      if (check) await verifySignalDelivery(realtime)
      dispatch = await createMailbox(store, process.env.DCHAT_INVITE_KEY, Date.now, emailAuth(store, process.env), realtime)
      break
    } catch (error) {
      if (attempt === 5) throw error
      await delay(1000 * 2 ** attempt)
    }
  }
  const server = mailboxServer(dispatch)
  server.listen(Number(process.env.PORT || 8080), '0.0.0.0')
  process.on('SIGTERM', () => server.close(() => store.close()))
}

start().catch(() => {
  console.error('Mailbox startup failed. Check Firestore, IAM, signal and secret configuration.')
  process.exit(1)
})
