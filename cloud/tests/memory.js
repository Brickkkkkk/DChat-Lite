// Serialized, clone-on-write test double. Never included in a deployment.
export function memoryStore() {
  let data = new Map()
  let queue = Promise.resolve()
  return {
    async readMembers() { return structuredClone(data.get('dchat_control/members')) },
    inspect() { return data },
    transaction(run) {
      const pending = queue.then(async () => {
        // Fail tests if a transaction ever attempts to read after writing.
        const writes = new Map()
        function assertReadable() {
          if (writes.size) throw new Error('Firestore requires all reads before writes')
        }
        const output = await run({
          async get(path) {
            assertReadable()
            return structuredClone(data.get(path))
          },
          set(path, body) { writes.set(path, structuredClone(body)) },
          async live(path, now, limit) {
            assertReadable()
            return [...data].filter(([id, message]) => id.startsWith(path + '/') && message.deliverUntil > now)
              .sort(([, a], [, b]) => a.deliverUntil - b.deliverUntil)
              .slice(0, limit)
              .map(([id, message]) => ({ ...structuredClone(message), id: id.split('/').at(-1) }))
          }
        })
        for (const [path, value] of writes) data.set(path, value)
        return output
      })
      queue = pending.catch(() => {})
      return pending
    }
  }
}
