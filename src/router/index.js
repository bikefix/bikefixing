import localFirst from '../localFirst.js'
import { preserveEmulatorQuery } from '../views/viewUtils.js'
import { logger } from '../core/logger.js'
import { preloadJobsSection } from '../views/jobs/jobsSectionLoaders.js'
import { preloadRiderNavRuntime } from '../app/riderNavLoader.js'

const withSyncReady = (loader) => () =>
  Promise.all([loader(), localFirst.ensureSyncReady()]).then(([renderFn]) => renderFn)

const loadJobsViewWithSections = (sections = [], { includeBikesForCustomer = false } = {}) => () => {
  const needed = [...sections]
  if (!localFirst.hasRole() && !needed.includes('roleOnboarding')) {
    needed.push('roleOnboarding')
  }
  if (
    includeBikesForCustomer &&
    localFirst.state?.role === 'customer' &&
    !needed.includes('bikesPanel')
  ) {
    needed.push('bikesPanel')
  }
  return Promise.all([
    import('../views/JobsView.js').then((m) => m.renderJobsView),
    ...needed.map((name) => preloadJobsSection(name).catch(() => null))
  ]).then(([renderView]) => renderView)
}

const loadHomeView = () => import('../views/HomeView.js').then((m) => m.renderHomeView)
const loadAssumedRoleView = (loadView, role, fallbackName) => () =>
  loadView().then((renderView) => (container, app, params, meta) => {
    localFirst.loadState()
    if (localFirst.state.role !== role) {
      const displayName = localFirst.getNameForRole(role) || fallbackName
      localFirst.setRole(role, { displayName })
    }
    if (app) {
      const activeName =
        localFirst.state.profile?.displayName || localFirst.getNameForRole(role) || fallbackName
      app.user = {
        ...(localFirst.state.profile || {}),
        uid: localFirst.CLIENT_ID,
        role,
        displayName: activeName
      }
    }
    return renderView(container, app, params, meta)
  })

const loadCustomerHomeView = loadAssumedRoleView(
  loadJobsViewWithSections(['bikesPanel']),
  'customer',
  'Rider'
)
const loadWorkshopHomeView = loadAssumedRoleView(
  loadJobsViewWithSections([]),
  'shop',
  'Workshop'
)

export const routes = [
  { path: '/', name: 'home', load: loadHomeView },
  {
    path: '/map',
    name: 'map',
    load: () =>
      Promise.all([
        import('../views/MapView.js').then((m) => m.renderMapView),
        preloadRiderNavRuntime().catch(() => null)
      ]).then(([renderMap]) => renderMap)
  },
  {
    path: '/bike',
    name: 'customer-home',
    meta: { section: 'jobs' },
    load: loadCustomerHomeView
  },
  {
    path: '/people',
    name: 'receptionist-home',
    meta: { section: 'jobs' },
    load: loadWorkshopHomeView
  },
  {
    path: '/shop/:shopSlug/checkin',
    name: 'shop-checkin',
    load: withSyncReady(() => import('../views/CheckInView.js').then((m) => m.renderCheckInView))
  },
  {
    path: '/checkin',
    name: 'checkin',
    load: withSyncReady(() => import('../views/CheckInView.js').then((m) => m.renderCheckInView))
  },
  {
    path: '/shop/:shopSlug/book',
    name: 'shop-book',
    meta: { section: 'new-job' },
    load: loadJobsViewWithSections(['newJobForm'])
  },
  {
    path: '/shop/:shopSlug/jobs/new',
    name: 'shop-job-new',
    meta: { section: 'new-job' },
    load: loadJobsViewWithSections(['newJobForm'])
  },
  {
    path: '/shop/:shopSlug',
    name: 'shop-home',
    load: loadHomeView
  },
  {
    path: '/shop/:shopSlug/:pageSlug',
    name: 'shop-page',
    load: loadHomeView
  },
  {
    path: '/jobs',
    name: 'jobs',
    meta: { section: 'jobs' },
    load: loadJobsViewWithSections([], { includeBikesForCustomer: true })
  },
  {
    path: '/jobs/new',
    name: 'job-new',
    meta: { section: 'new-job' },
    load: loadJobsViewWithSections(['newJobForm'])
  },
  {
    path: '/jobs/:id/invoice',
    name: 'job-invoice',
    load: () => import('../views/InvoiceView.js').then((m) => m.renderInvoiceView)
  },
  {
    path: '/job/:id/invoice',
    name: 'job-invoice-legacy',
    load: () => import('../views/InvoiceView.js').then((m) => m.renderInvoiceView)
  },
  {
    path: '/jobs/:id',
    name: 'job',
    load: withSyncReady(() => import('../views/JobView.js').then((m) => m.renderJobView))
  },
  {
    path: '/job/:id',
    name: 'job-legacy',
    load: withSyncReady(() => import('../views/JobView.js').then((m) => m.renderJobView))
  },
  {
    path: '/parts',
    name: 'parts',
    meta: { section: 'parts' },
    load: loadJobsViewWithSections(['partsCatalogue'])
  },
  {
    path: '/pages',
    name: 'pages',
    meta: { section: 'pages' },
    load: loadJobsViewWithSections(['pagesManager'])
  },
  {
    path: '/desk-qr',
    name: 'desk-qr',
    meta: { section: 'desk-qr' },
    load: loadJobsViewWithSections(['deskCheckIn'])
  },
  {
    path: '/customers',
    name: 'customers',
    load: () =>
      Promise.all([
        import('../views/CustomersView.js').then((m) => m.renderCustomersView),
        localFirst.ensureCustomerCsvReady().catch(() => null)
      ]).then(([renderView]) => renderView)
  },
  {
    path: '/chat',
    name: 'chat',
    load: withSyncReady(() => import('../views/ChatView.js').then((m) => m.renderChatView))
  },
  {
    path: '/chat/:id',
    name: 'chat-thread',
    load: withSyncReady(() => import('../views/ChatView.js').then((m) => m.renderChatView))
  },
  {
    path: '/sync',
    name: 'sync',
    load: withSyncReady(() => import('../views/SyncView.js').then((m) => m.renderSyncView))
  },
  {
    path: '/profile',
    name: 'profile',
    load: withSyncReady(() => import('../views/LoginView.js').then((m) => m.renderLoginView))
  },
  {
    path: '/notifications',
    name: 'notifications',
    load: () => import('../views/NotificationsView.js').then((m) => m.renderNotificationsView)
  },
  {
    path: '/options',
    name: 'options',
    load: () => import('../views/OptionsView.js').then((m) => m.renderOptionsView)
  },
  {
    path: '/login',
    name: 'login',
    load: withSyncReady(() => import('../views/LoginView.js').then((m) => m.renderLoginView))
  }
]

export function normalizePath(pathname) {
  const raw = String(pathname || '/').trim()
  if (!raw || raw === '/') return '/'
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`
  const trimmed = withLeading.replace(/\/+$/, '')
  return trimmed || '/'
}

export function matchRoute(pathname) {
  const cleanPath = normalizePath(pathname)
  for (const route of routes) {
    if (typeof window !== 'undefined' && 'URLPattern' in window) {
      const pattern = new window.URLPattern({ pathname: route.path })
      const match = pattern.exec({ pathname: cleanPath })
      if (match) {
        return { route, params: match.pathname.groups || {} }
      }
    } else {
      const paramNames = []
      const regexPath = route.path.replace(/:([^/]+)/g, (_, key) => {
        paramNames.push(key)
        return '([^/]+)'
      })
      const regex = new RegExp(`^${regexPath}$`)
      const match = cleanPath.match(regex)
      if (match) {
        const params = {}
        paramNames.forEach((name, idx) => {
          params[name] = decodeURIComponent(match[idx + 1])
        })
        return { route, params }
      }
    }
  }
  return { route: routes[0], params: {} }
}

export function createRouter(outlet, app) {
  let currentCleanup = null
  let navId = 0
  let suspended = false
  let lastMountedRoute = null
  const loadedRouteRenders = new WeakMap()
  const pendingRouteLoads = new WeakMap()

  function loadRouteRender(route) {
    if (route.render) return Promise.resolve(route.render)
    if (loadedRouteRenders.has(route)) return Promise.resolve(loadedRouteRenders.get(route))
    if (pendingRouteLoads.has(route)) return pendingRouteLoads.get(route)
    const promise = Promise.resolve()
      .then(() => route.load())
      .then(
        (fn) => {
          if (typeof fn === 'function') {
            loadedRouteRenders.set(route, fn)
          }
          pendingRouteLoads.delete(route)
          return fn
        },
        (err) => {
          pendingRouteLoads.delete(route)
          throw err
        }
      )
    pendingRouteLoads.set(route, promise)
    return promise
  }

  function prefetchHref(href) {
    if (
      !href ||
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:') ||
      href.startsWith('#')
    ) {
      return
    }
    if (typeof navigator !== 'undefined') {
      if (navigator.onLine === false) return
      if (navigator.connection?.saveData === true) return
    }
    const pathname = href.split(/[?#]/, 1)[0] || '/'
    const { route } = matchRoute(pathname)
    if (
      route &&
      !route.render &&
      !loadedRouteRenders.has(route) &&
      !pendingRouteLoads.has(route)
    ) {
      loadRouteRender(route).catch(() => {})
    }
  }

  const HISTORY_DEPTH_KEY = '__bikefixHistoryDepth'

  function historyDepth() {
    const state = window.history.state
    const depth = state && state[HISTORY_DEPTH_KEY]
    return Number.isFinite(depth) ? depth : 0
  }

  function writeHistory(mode, url, depth) {
    const state = {
      ...(window.history.state || {}),
      [HISTORY_DEPTH_KEY]: depth
    }
    window.history[mode](state, '', preserveEmulatorQuery(url))
  }

  function initHistory() {
    if (!window.history || typeof window.history.replaceState !== 'function') return
    const state = window.history.state
    if (state && Number.isFinite(state[HISTORY_DEPTH_KEY])) return
    writeHistory(
      'replaceState',
      `${window.location.pathname}${window.location.search}${window.location.hash}`,
      0
    )
  }

  /**
   * Sends the user back through the app history when there is an earlier in-app
   * entry, otherwise navigates to the supplied fallback (e.g. a direct visit).
   */
  function back(fallbackUrl) {
    if (historyDepth() > 0 && typeof window.history.back === 'function') {
      window.history.back()
      return
    }
    if (fallbackUrl) {
      push(fallbackUrl)
      return
    }
    if (typeof window.history.back === 'function') window.history.back()
  }

  async function resolve() {
    suspended = false
    const thisNav = ++navId
    const cleanPath = normalizePath(window.location.pathname)
    const curHash = String(window.location.hash || '')
    if (curHash.startsWith('#chat?') && cleanPath !== '/chat') {
      const qs = window.location.search || ''
      window.history.replaceState(window.history.state, '', `/chat${qs}${curHash}`)
    }
    const { route, params } = matchRoute(normalizePath(window.location.pathname))
    const nextRoute = {
      name: route.name,
      path: cleanPath,
      params,
      query: Object.fromEntries(new URLSearchParams(window.location.search)),
      meta: route.meta || {}
    }

    if (
      typeof currentCleanup?.onRouteUpdate === 'function' &&
      lastMountedRoute?.route === route &&
      currentCleanup.onRouteUpdate(nextRoute, params) === true
    ) {
      app.route = nextRoute
      lastMountedRoute.path = cleanPath
      lastMountedRoute.params = params
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route }))
      }
      return
    }

    let renderFn = route.render || loadedRouteRenders.get(route) || null
    if (!renderFn) {
      try {
        renderFn = await loadRouteRender(route)
      } catch (err) {
        if (thisNav !== navId) return
        logger.error(`Failed to load route "${cleanPath}":`, err)
        if (typeof currentCleanup === 'function') {
          currentCleanup()
          currentCleanup = null
        }
        app.route = nextRoute
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route }))
        }
        if (typeof navigator !== 'undefined' && navigator.onLine === false) {
          // Offline: retry this route automatically once connectivity returns
          // instead of leaving the user on the unavailable card.
          const retryOnOnline = () => resolve()
          window.addEventListener('online', retryOnOnline, { once: true })
        } else {
          // Online chunk-load failures are usually a stale deploy (old index
          // referencing hashed chunks that no longer exist). Reload once to
          // pick up the current index/service worker, guarded against loops.
          try {
            const reloadKey = 'bikefix-chunk-reload-at'
            const lastReload = Number(window.sessionStorage.getItem(reloadKey) || 0)
            if (Date.now() - lastReload > 60000) {
              window.sessionStorage.setItem(reloadKey, String(Date.now()))
              window.location.reload()
              return
            }
          } catch {
            // sessionStorage unavailable; fall through to the error card
          }
        }
        outlet.innerHTML = `
          <div class="card edit-card" data-testid="route-offline-error">
            <div class="card-title"><h2>Page Unavailable Offline</h2></div>
            <div class="card-text">
              <p>This view could not be loaded while offline. Return to <a href="/jobs">Jobs</a> or <a href="/">Home</a>.</p>
            </div>
          </div>
        `
        return
      }
    }
    if (thisNav !== navId) return
    if (typeof currentCleanup === 'function') {
      currentCleanup()
      currentCleanup = null
    }
    outlet.innerHTML = ''
    app.route = nextRoute
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route }))
    }
    lastMountedRoute = { path: cleanPath, route, params, renderFn }
    currentCleanup = renderFn(outlet, app, params, route.meta || {})
  }

  function suspendView() {
    if (suspended) return
    suspended = true
    navId++
    if (typeof currentCleanup === 'function') {
      currentCleanup()
      currentCleanup = null
    }
    outlet.innerHTML = ''
  }

  function resumeView() {
    if (!suspended) return
    suspended = false
    const cleanPath = normalizePath(window.location.pathname)
    if (
      lastMountedRoute &&
      lastMountedRoute.path === cleanPath &&
      typeof lastMountedRoute.renderFn === 'function'
    ) {
      const { route, params, renderFn } = lastMountedRoute
      app.route = {
        name: route.name,
        path: cleanPath,
        params,
        query: Object.fromEntries(new URLSearchParams(window.location.search)),
        meta: route.meta || {}
      }
      outlet.innerHTML = ''
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route }))
      }
      currentCleanup = renderFn(outlet, app, params, route.meta || {})
      return
    }
    resolve()
  }

  function push(url) {
    writeHistory('pushState', url, historyDepth() + 1)
    resolve()
  }

  function replace(url) {
    writeHistory('replaceState', url, historyDepth())
    resolve()
  }

  function onPopState() {
    resolve()
  }

  function onDocumentClick(e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return
    }
    const anchor = e.target.closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href')
    if (anchor.hasAttribute('data-history-back')) {
      e.preventDefault()
      back(href)
      return
    }
    if (
      !href ||
      anchor.target === '_blank' ||
      anchor.hasAttribute('download') ||
      href.startsWith('http://') ||
      href.startsWith('https://') ||
      href.startsWith('mailto:') ||
      href.startsWith('tel:') ||
      href.startsWith('#')
    ) {
      return
    }
    e.preventDefault()
    push(href)
  }

  function onDocumentPrefetch(e) {
    const target = e.target
    if (!target || typeof target.closest !== 'function') return
    const anchor = target.closest('a')
    if (!anchor || anchor.target === '_blank' || anchor.hasAttribute('download')) return
    prefetchHref(anchor.getAttribute('href'))
  }

  initHistory()
  window.addEventListener('popstate', onPopState)
  document.addEventListener('click', onDocumentClick)
  document.addEventListener('pointerdown', onDocumentPrefetch, { passive: true })
  document.addEventListener('mouseover', onDocumentPrefetch, { passive: true })

  return {
    push,
    replace,
    resolve,
    suspendView,
    resumeView,
    isSuspended: () => suspended,
    record(url) {
      writeHistory('pushState', url, historyDepth() + 1)
    },
    destroy() {
      window.removeEventListener('popstate', onPopState)
      document.removeEventListener('click', onDocumentClick)
      document.removeEventListener('pointerdown', onDocumentPrefetch)
      document.removeEventListener('mouseover', onDocumentPrefetch)
      if (typeof currentCleanup === 'function') {
        currentCleanup()
        currentCleanup = null
      }
    }
  }
}

export default { routes, normalizePath, matchRoute, createRouter }
