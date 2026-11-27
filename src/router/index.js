import { renderHomeView } from '../views/HomeView.js'

const routes = [
  { path: '/', name: 'home', render: renderHomeView },
  {
    path: '/edit/:id',
    name: 'edit',
    load: () => import('../views/EditView.js').then((m) => m.renderEditView)
  },
  {
    path: '/create',
    name: 'create',
    load: () => import('../views/CreateView.js').then((m) => m.renderCreateView)
  },
  {
    path: '/login',
    name: 'login',
    load: () => import('../views/LoginView.js').then((m) => m.renderLoginView)
  },
  {
    path: '/sync',
    name: 'sync',
    load: () => import('../views/SyncView.js').then((m) => m.renderSyncView)
  },
  {
    path: '/jobs',
    name: 'jobs',
    load: () => import('../views/JobsView.js').then((m) => m.renderJobsView)
  },
  {
    path: '/job/:id',
    name: 'job',
    load: () => import('../views/JobView.js').then((m) => m.renderJobView)
  }
]

function matchRoute(pathname) {
  for (const route of routes) {
    if (typeof window !== 'undefined' && 'URLPattern' in window) {
      const pattern = new window.URLPattern({ pathname: route.path })
      const match = pattern.exec({ pathname })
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
      const match = pathname.match(regex)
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

  async function resolve() {
    const thisNav = ++navId
    if (typeof currentCleanup === 'function') {
      currentCleanup()
      currentCleanup = null
    }
    outlet.innerHTML = ''
    const { route, params } = matchRoute(window.location.pathname)
    app.route = {
      path: window.location.pathname,
      params,
      query: Object.fromEntries(new URLSearchParams(window.location.search))
    }

    const renderFn = route.render || (await route.load())
    if (thisNav !== navId) return
    currentCleanup = renderFn(outlet, app, params)
  }

  function push(url) {
    window.history.pushState({}, '', url)
    resolve()
  }

  window.addEventListener('popstate', resolve)

  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return
    }
    const anchor = e.target.closest('a')
    if (!anchor) return
    const href = anchor.getAttribute('href')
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
  })

  return {
    push,
    resolve
  }
}

export default { createRouter }
