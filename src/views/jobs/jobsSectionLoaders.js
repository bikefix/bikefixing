import localFirst from '../../localFirst.js'

const LOADERS = {
  roleOnboarding: () => import('../RoleOnboarding.js'),
  newJobForm: () => import('./newJobFormChunk.js'),
  partsCatalogue: () => import('./PartsCataloguePanel.js'),
  pagesManager: () => import('./PagesManagerPanel.js'),
  customersPanel: () =>
    Promise.all([
      import('./CustomersPanel.js'),
      localFirst.ensureCustomerCsvReady().catch(() => null)
    ]).then(([mod]) => mod),
  bikesPanel: () => import('./BikesPanel.js'),
  deskCheckIn: () => import('./DeskCheckInModal.js'),
  shareModal: () => import('./ShareModal.js')
}

const loadedModules = new Map()
const pendingLoads = new Map()

export function getLoadedJobsSection(name) {
  return loadedModules.get(name) || null
}

export function preloadJobsSection(name) {
  const loader = LOADERS[name]
  if (!loader) return Promise.resolve(null)
  if (loadedModules.has(name)) return Promise.resolve(loadedModules.get(name))
  if (pendingLoads.has(name)) return pendingLoads.get(name)
  const promise = Promise.resolve()
    .then(() => loader())
    .then(
      (mod) => {
        loadedModules.set(name, mod)
        pendingLoads.delete(name)
        return mod
      },
      (err) => {
        pendingLoads.delete(name)
        throw err
      }
    )
  pendingLoads.set(name, promise)
  return promise
}

export function ensureJobsSection(name, onLoaded) {
  const existing = loadedModules.get(name)
  if (existing) return existing
  preloadJobsSection(name)
    .then((mod) => {
      if (mod && typeof onLoaded === 'function') onLoaded(mod)
    })
    .catch(() => {})
  return null
}

export function preloadAllJobsSections() {
  return Promise.all(Object.keys(LOADERS).map((name) => preloadJobsSection(name)))
}

export function clearJobsSectionCacheForTest(name) {
  if (name) {
    loadedModules.delete(name)
    pendingLoads.delete(name)
    return
  }
  loadedModules.clear()
  pendingLoads.clear()
}
