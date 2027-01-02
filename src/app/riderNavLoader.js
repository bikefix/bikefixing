let cachedRuntime = null
let pendingPromise = null

export function getLoadedRiderNavRuntime() {
  return cachedRuntime
}

export function preloadRiderNavRuntime() {
  if (cachedRuntime) return Promise.resolve(cachedRuntime)
  if (!pendingPromise) {
    pendingPromise = Promise.all([
      import('../core/riderNavigation.js'),
      import('../views/RiderNavOverlay.js')
    ])
      .then(([navMod, overlayMod]) => {
        cachedRuntime = {
          riderNavigation: navMod.default || navMod.riderNavigation,
          mountRiderNavOverlay: overlayMod.mountRiderNavOverlay
        }
        return cachedRuntime
      })
      .catch((err) => {
        pendingPromise = null
        throw err
      })
  }
  return pendingPromise
}

export function clearRiderNavRuntimeCacheForTest() {
  cachedRuntime = null
  pendingPromise = null
}
