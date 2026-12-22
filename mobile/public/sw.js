// Bump this version when changing the static shell. Nothing from paired
// computers, API calls or URLs with parameters goes into this cache.
const cacheName = 'deepchat-shell-v1'
const paths = ['/', '/app.js', '/style.css', '/api.js', '/manifest.webmanifest',
  '/logo.png', '/icon-192.png', '/icon-512.png']

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache =>
    cache.addAll(paths.map(path => new Request(path, { cache: 'reload', redirect: 'error' })))))
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('deepchat-shell-') && key !== cacheName) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})
self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin ||
      url.search || !paths.includes(url.pathname) || request.headers.has('authorization')) return
  event.respondWith(caches.open(cacheName).then(async cache =>
    await cache.match(request) || fetch(request)))
})
