import { assets, revision } from './offline-assets.js'
import { localMedia } from './offline-store.js'

const prefix = 'nannitube-shell-'
const cacheName = prefix + revision

self.addEventListener('install', event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(assets)).then(() => self.skipWaiting()))
})
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key)
    }
    await self.clients.claim()
  })())
})

// Never cache authenticated requests, OAuth redirects or playback tickets.
self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (url.origin !== location.origin) return
  const match = /^\/offline\/([a-f0-9-]{36})\/(audio|visual|cover)$/.exec(url.pathname)
  if (match && ['GET', 'HEAD'].includes(request.method)) {
    event.respondWith(localMedia(request, match[1], match[2]))
    return
  }
  const path = url.pathname === '/' ? '/index.html' : url.pathname
  if (request.method !== 'GET' || !assets.includes(path)) return
  event.respondWith((async () => {
    try {
      const response = await fetch(request)
      if (response.status < 500) return response
    } catch { /* Use the last completely installed release. */ }
    return await caches.match(path, { cacheName }) || Response.error()
  })())
})
