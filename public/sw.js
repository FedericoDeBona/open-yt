import { assets, revision } from './offline-assets.js'
import { localMedia } from './offline-store.js'

const prefix = 'nannitube-shell-'
const cacheName = prefix + revision
let useCacheUntil = 0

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

// Avoid a separate network timeout for every module on a dead connection.
// A new navigation always gets another chance to pick up a newer release.
async function shell(request, path) {
  const cached = () => caches.match(path, { cacheName })
  if (self.navigator.onLine === false || (request.mode !== 'navigate' && Date.now() < useCacheUntil)) {
    const response = await cached()
    if (response) return response
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2500)
  try {
    const response = await fetch(request, { signal: controller.signal })
    if (response.status < 500) {
      if (request.mode === 'navigate') useCacheUntil = 0
      return response
    }
  } catch { /* Use the last completely installed release. */ }
  finally { clearTimeout(timer) }
  useCacheUntil = Date.now() + 15000
  return await cached() || Response.error()
}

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
  event.respondWith(shell(request, path))
})
