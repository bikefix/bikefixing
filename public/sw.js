const CACHE_NAME = 'bikefix-v3.18.10'
const PRECACHE_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/bikefix.png',
  '/icon.svg',
  '/favicon.ico'
]

// Cache a single URL without failing the whole precache if one asset is missing.
async function addSafe(cache, url, { skipIfCached = false } = {}) {
  try {
    if (skipIfCached) {
      const existing = await cache.match(url)
      if (existing) return
    }
    await cache.add(url)
  } catch {
    // ignore individual precache asset failure
  }
}

// Fetch the build's precache manifest and cache every listed asset (the app shell
// plus all lazy route chunks), so any route can load fully offline. Individual
// asset failures are tolerated; the navigation fallback below still serves the shell.
async function precacheManifestAssets(cache) {
  try {
    const manifestRes = await fetch('/precache-manifest.json', { cache: 'no-cache' })
    if (!manifestRes || !manifestRes.ok) return
    const manifest = await manifestRes.json()
    const extraAssets = Array.isArray(manifest?.assets) ? manifest.assets : []
    const PRECACHE_CONCURRENCY = 3
    let cursor = 0
    const worker = async () => {
      while (cursor < extraAssets.length) {
        const assetUrl = extraAssets[cursor++]
        await addSafe(cache, assetUrl, { skipIfCached: true })
      }
    }
    await Promise.all(
      Array.from({ length: Math.min(PRECACHE_CONCURRENCY, extraAssets.length) }, worker)
    )
  } catch {
    // precache-manifest.json is generated on production build; optional in dev
  }
}

let precacheRefreshPromise = null
function refreshPrecache() {
  if (!precacheRefreshPromise) {
    precacheRefreshPromise = caches
      .open(CACHE_NAME)
      .then((cache) => precacheManifestAssets(cache))
      .catch(() => {})
      .finally(() => {
        precacheRefreshPromise = null
      })
  }
  return precacheRefreshPromise
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then(async (cache) => {
        // Cache core URLs individually so one missing file cannot fail the
        // whole install (which would leave the app with no offline support).
        await Promise.all(PRECACHE_URLS.map((url) => addSafe(cache, url)))
        await precacheManifestAssets(cache)
      })
      .then(() => self.skipWaiting())
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((k) => k.startsWith('bikefix-') && k !== CACHE_NAME)
          .map((k) => caches.delete(k))
      )
      // Re-precache from the current build manifest on every activation so a
      // deploy that reused the same CACHE_NAME still caches the new chunks.
      await refreshPrecache()
      await self.clients.claim()
    })()
  )
})

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'PRECACHE_ASSETS') {
    event.waitUntil(refreshPrecache())
  }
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
            // Opportunistically precache the current build's chunks so every
            // route is available offline after any online navigation.
            event.waitUntil(refreshPrecache())
            return res
          }
          return caches.match('/index.html').then((shell) => shell || caches.match('/') || res)
        })
        .catch(() =>
          caches.match('/index.html').then((shell) => shell || caches.match('/'))
        )
    )
    return
  }

  const isImmutableHashedAsset =
    /^\/assets\/.+-[A-Za-z0-9_-]{6,}\.(js|css|svg|png|woff2?)$/i.test(url.pathname)

  // Cache-first for immutable content-hashed build assets, stale-while-revalidate for others
  event.respondWith(
    caches
      .match(req)
      .then((cached) => cached || caches.match(url.pathname))
      .then((cached) => {
        if (isImmutableHashedAsset && cached) {
          return cached
        }
        const fetchPromise = fetch(req)
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              const copy = res.clone()
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy)).catch(() => {})
            }
            return res
          })
          .catch(() => cached || Response.error())
        return cached || fetchPromise
      })
  )
})
