import { Firestore } from '@google-cloud/firestore'

export function firestoreStore({ GOOGLE_CLOUD_PROJECT: projectId, DCHAT_DATABASE: databaseId }) {
  if (!projectId || !databaseId || databaseId === '(default)')
    throw new Error('Explicit project and named database required')
  const db = new Firestore({ projectId, databaseId })
  return {
    async readMembers() {
      return (await db.doc('dchat_control/members').get()).data()
    },
    transaction(run) {
      return db.runTransaction(tx => run({
        async get(path) {
          return (await tx.get(db.doc(path))).data()
        },
        set(path, data) {
          tx.set(db.doc(path), data)
        },
        async live(path, now, limit) {
          const query = db.collection(path).where('deliverUntil', '>', now)
            .orderBy('deliverUntil').limit(limit)
          const result = await tx.get(query)
          return result.docs.map(doc => ({ id: doc.id, packet: doc.get('packet') }))
        }
      }), { maxAttempts: 3 })
    },
    close: () => db.terminate()
  }
}
