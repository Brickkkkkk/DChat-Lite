import { setTimeout as delay } from 'node:timers/promises'
import { emailAuth } from './email.js'
import { createMailbox } from './mailbox.js'
import { mailboxServer } from './http.js'
import { firestoreStore } from './firestore.js'

async function start() {
  const store = firestoreStore(process.env)
  let dispatch
  // IAM grants can take time to propagate during the first deployment.
  for (let attempt = 0; ; attempt++) {
    try {
      dispatch = await createMailbox(store, process.env.DCHAT_INVITE_KEY, Date.now, emailAuth(store, process.env))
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
  console.error('Mailbox startup failed. Check Firestore, IAM and secret configuration.')
  process.exit(1)
})
