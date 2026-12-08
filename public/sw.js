const CACHE_NAME = 'bikefix-v3.6.11'
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/uk-independent-bike-shops.txt',
  '/bikefix.png',
  '/icon.svg',
  '/favicon.ico'
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        await cache.addAll(PRECACHE_URLS)
        try {
          const manifestRes = await fetch('/precache-manifest.json', { cache: 'no-cache' })
          if (manifestRes && manifestRes.ok) {
            const manifest = await manifestRes.json()
            const extraAssets = Array.isArray(manifest?.assets) ? manifest.assets : []
            if (extraAssets.length > 0) {
              await Promise.all(
                extraAssets.map((assetUrl) => cache.add(assetUrl).catch(() => {}))
              )
            }
          }
        } catch {
          // precache-manifest.json is generated on production build; optional in dev
        }
      })
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith('bikefix-') && k !== CACHE_NAME)
            .map((k) => caches.delete(k))
        )
      )
      .then(() => self.clients.claim())
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)
  // Bypass cross-origin requests (Firestore, OSM tiles, etc.), local emulators, and MCP API
  if (url.origin !== self.location.origin) return
  if (url.pathname === '/mcp' || url.pathname.startsWith('/mcp/')) return

  // Network-first for HTML navigations, falling back to cached /index.html for all offline SPA routes
  // (/jobs, /jobs/new, /jobs/:id, /job/:id, /parts, /pages, /sync, /profile, /login, etc.)
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone()
            caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy)).catch(() => {})
          }
          return res
        })
        .catch(() =>
          caches.match('/index.html').then((shell) => shell || caches.match('/'))
        )
    )
    return
  }

  // Stale-while-revalidate for same-origin static assets (JS chunks, CSS, images, manifest)
  event.respondWith(
    caches
      .match(req)
      .then((cached) => cached || caches.match(url.pathname))
      .then((cached) => {
        const fetchPromise = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              const copy = res.clone()
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {})
            }
            return res
          })
          .catch(() => cached)
        return cached || fetchPromise
      })
  )
})
