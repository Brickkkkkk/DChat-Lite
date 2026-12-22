// Test fixture. No Firestore or cloud account required.
import { createMailbox } from '../mailbox.js'
import { mailboxServer } from '../http.js'
import { memoryStore } from './memory.js'

const dispatch = await createMailbox(memoryStore(), process.env.DCHAT_INVITE_KEY)
const server = mailboxServer(dispatch)
server.listen(0, '127.0.0.1', () => console.log('http://127.0.0.1:' + server.address().port))
