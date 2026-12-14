import './assets/main.css'

import SimpleIDB from './simpleIDB.js'
import { createRouter } from './router/index.js'
import { CryptoKeys, E2EE } from './crypto.js'
import localFirst, { getStatus } from './localFirst.js'
import { preserveEmulatorQuery, renderSelectedShopFooter } from './views/viewUtils.js'
import { getStaffStatusNavigationData } from './views/statusNavigation.js'
import {
  buildContextNavigationSections,
  getBackNavigationTarget,
  getContextNavigationSignature,
  renderContextNavigationMenu
} from './views/contextNavigation.js'
import { getFirestoreDbAsync } from './sync/firebaseClient.js'

export { localFirst, CryptoKeys, E2EE }
import { renderAppShellHtml } from './app/appShellHtml.js'
import { gbpFormatter, renderStatusIconSvg } from './app/appHelpers.js'

export function asyncUser(field = 'uid') {
  return localFirst.loadStateAsync().then(() =>
    CryptoKeys.getOrCreateUserKeyPair().then((kp) => {
      const uid = (kp && kp.publicKeyBase64) || localFirst.CLIENT_ID
      const localUser = {
        uid,
        role: localFirst.state.role,
        displayName:
          localFirst.state.profile?.displayName ||
          (localFirst.isWorkshopStaffRole() ? 'Workshop' : 'Rider'),
        ...(localFirst.state.profile || {})
      }
      if (localFirst.hasRole()) {
        app.user = localUser
      }
      if (!field || field === 'uid' || localUser[field]) {
        return localUser
      }
      return SimpleIDB.get('user').then((cached) => {
        if (cached && typeof cached === 'object' && cached[field]) {
          return { ...localUser, ...cached }
        }
        return localUser
      })
    })
  )
}

export const app = {
  user: false,
  localFirst,
  CryptoKeys,
  E2EE,
  asyncUser,
  SimpleIDB,
  fs: null,
  _pageContextMenuItems: [],
  setPageContextMenuItems(items = []) {
    this._pageContextMenuItems = Array.isArray(items) ? items : []
    if (typeof this._syncChrome === 'function') {
      this._syncChrome()
    }
  },

  money(c) {
    if (typeof c === 'string') {
      c = c.replace('£', '')
    }
    return gbpFormatter.format(+(c || 0))
  },

  price(services = []) {
    if (services.length) {
      return this.money(
        services.reduce((a, b) => {
          return +a + +b.price * +b.num
        }, 0)
      )
    }
    return this.money(0)
  },

  getPublicShops(cb = () => {}) {
    let unsub = null
    let cancelled = false

    SimpleIDB.get('shop_public')
      .then((cached) => {
        if (!cancelled && Array.isArray(cached) && cached.length > 0 && cb) {
          cb(cached)
        }
      })
      .catch(() => {})

    getFirestoreDbAsync()
      .then((db) => {
        if (cancelled || !db) return
        this.fs = db
        unsub = db.collection('shop_public').onSnapshot(
          (snapshot) => {
            if (cancelled) return
            const rawShops = []
            snapshot.forEach((doc) => {
              const d = doc.data() || {}
              if (d.shopId || doc.id) {
                rawShops.push({ shopId: doc.id, ...d })
              }
            })
            Promise.all(
              rawShops.map((shop) =>
                shop.chunked && typeof localFirst.hydratePublicShopBundle === 'function'
                  ? localFirst.hydratePublicShopBundle(shop, db).catch(() => shop)
                  : Promise.resolve(shop)
              )
            ).then((shops) => {
              SimpleIDB.set('shop_public', shops).catch(() => {})
              if (!cancelled && cb) cb(shops)
            })
          },
          () => {
            // Offline or permission fallback
          }
        )
      })
      .catch(() => {
        // Offline or unit-test fallback
      })

    return () => {
      cancelled = true
      if (typeof unsub === 'function') unsub()
    }
  },

  fg(bg) {
    const c = bg.substring(1)
    const rgb = parseInt(c, 16)
    const r = (rgb >> 16) & 0xff
    const g = (rgb >> 8) & 0xff
    const b = (rgb >> 0) & 0xff
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return luma > 128 ? '#000' : '#FFF'
  },

  mount(selector) {
    if (this._mounted) return
    this._mounted = true
    const root = document.querySelector(selector)
    if (!root) return

    root.innerHTML = renderAppShellHtml()

    const shellEl = root.querySelector('.app-shell')
    const headerEl = root.querySelector('.app-header')
    const footerEl = root.querySelector('#selected-shop-footer')
    const isBookingRoute = (pathname = '') => {
      const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
      return clean === '/jobs/new' || /^\/shop\/[^/]+\/(book|jobs\/new)$/.test(clean)
    }
    const isJobLogoHiddenRoute = (pathname = '') => {
      const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
      return (
        isBookingRoute(clean) ||
        clean === '/jobs' ||
        clean === '/bike' ||
        clean === '/people' ||
        clean === '/chat' ||
        /^\/chat\/[^/]+$/.test(clean) ||
        /^\/jobs?\/[^/]+(\/invoice)?$/.test(clean)
      )
    }
    const isRouteWithin = (pathname = '', base = '') => {
      const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
      return clean === base || clean.startsWith(`${base}/`)
    }
    // On a job detail page there is no ?status= query, so derive the status from
    // the current job and highlight that icon in the top menu.
    const getJobPageStatus = (pathname = '') => {
      const clean = String(pathname || '').replace(/\/+$/, '') || '/'
      const match = clean.match(/^\/jobs?\/([^/]+)$/)
      if (!match) return ''
      const jobId = decodeURIComponent(match[1])
      if (!jobId || jobId === 'new') return ''
      const job = (localFirst.state.jobs || []).find((entry) => entry.id === jobId)
      if (!job) return ''
      const pendingApproval = Boolean(
        job.booking && !job.booking.selfBooked && job.booking.status === 'pending'
      )
      if (pendingApproval && localFirst.isWorkshopStaffRole()) {
        return 'PendingApproval'
      }
      return getStatus(job)
    }
    const backNavEl = root.querySelector('[data-testid="nav-back-btn"]')
    const chatNavEl = root.querySelector('[data-testid="nav-chat-icon"]')
    const statusIconsEl = root.querySelector('[data-testid="staff-status-icons"]')
    const jobsNavEl = root.querySelector('[data-testid="nav-jobs-icon"]')
    const addJobNavEl = root.querySelector('[data-testid="btn-new-job"]')
    const contextNavEl = root.querySelector('[data-testid="context-navigation"]')
    const contextMenuButtonEl = root.querySelector('[data-testid="nav-more-icon"]')
    const contextMenuEl = root.querySelector('[data-testid="nav-more-menu"]')
    let contextMenuOpen = false
    let contextMenuSignature = ''
    let contextMenuPointerActive = false
    let pendingContextMenuSync = false
    const activeContextMenuActions = new Map()
    const setContextMenuOpen = (open) => {
      contextMenuOpen = Boolean(open)
      if (contextMenuButtonEl) {
        contextMenuButtonEl.setAttribute('aria-expanded', String(contextMenuOpen))
      }
      if (contextMenuEl) contextMenuEl.hidden = !contextMenuOpen
    }
    const setNavCurrent = (el, active) => {
      if (!el) return
      if (active) el.setAttribute('aria-current', 'page')
      else el.removeAttribute('aria-current')
    }
    const syncChrome = () => {
      const pathname = typeof window !== 'undefined' ? window.location.pathname : '/'
      const search = typeof window !== 'undefined' ? window.location.search : ''
      const onBookingPage = typeof window !== 'undefined' && isBookingRoute(pathname)
      const hideLogo = typeof window !== 'undefined' && isJobLogoHiddenRoute(pathname)
      if (headerEl) headerEl.style.display = ''
      if (shellEl) {
        shellEl.classList.toggle('is-booking-page', onBookingPage)
        shellEl.classList.toggle('hide-app-logo', hideLogo)
      }
      if (backNavEl) {
        const historyDepth =
          typeof window !== 'undefined' &&
          Number.isFinite(window.history?.state?.__bikefixHistoryDepth)
            ? window.history.state.__bikefixHistoryDepth
            : 0
        const backTarget = getBackNavigationTarget(pathname, localFirst, {
          search,
          historyDepth
        })
        backNavEl.hidden = !backTarget
        if (backTarget) {
          backNavEl.href = preserveEmulatorQuery(backTarget)
        }
      }
      if (addJobNavEl) {
        addJobNavEl.href = preserveEmulatorQuery('/jobs/new')
        setNavCurrent(addJobNavEl, onBookingPage)
      }
      if (chatNavEl) {
        const showChat = typeof localFirst.hasUsedChat === 'function' && localFirst.hasUsedChat()
        chatNavEl.style.display = showChat ? '' : 'none'
        setNavCurrent(chatNavEl, isRouteWithin(pathname, '/chat'))
      }
      const staffNavigation = getStaffStatusNavigationData(localFirst)
      const isStaff = staffNavigation.visible
      if (statusIconsEl) {
        statusIconsEl.hidden = !isStaff
        const rawStatusParam = new URLSearchParams(
          typeof window !== 'undefined' ? window.location.search : ''
        ).get('status')
        const statusParam =
          rawStatusParam && rawStatusParam !== 'PendingApproval'
            ? localFirst.normalizeJobStatus?.(rawStatusParam) || rawStatusParam
            : rawStatusParam
        if (statusParam) {
          localFirst.setLastShopStatusTab?.(statusParam)
        }
        const activeStatus =
          statusParam ||
          getJobPageStatus(pathname) ||
          localFirst.getLastShopStatusTab?.() ||
          'Booked'
        statusIconsEl.replaceChildren(
          ...staffNavigation.items.map((item) => {
            const link = document.createElement('a')
            const slug = item.status
              .replace(/([a-z])([A-Z])/g, '$1-$2')
              .toLowerCase()
            link.className = 'btn btn-secondary btn-sm status-nav-icon-link'
            link.href = preserveEmulatorQuery(
              `/jobs?status=${encodeURIComponent(item.status)}`
            )
            link.setAttribute('data-testid', `nav-status-${slug}`)
            link.setAttribute(
              'aria-label',
              `${item.label}: ${item.count} ${item.count === 1 ? 'job' : 'jobs'}`
            )
            link.title = `${item.label} (${item.count})`
            if (item.status === activeStatus) link.setAttribute('aria-current', 'page')
            link.insertAdjacentHTML('afterbegin', renderStatusIconSvg(item.status))
            const badge = document.createElement('span')
            badge.className = 'status-nav-badge'
            badge.setAttribute('aria-hidden', 'true')
            badge.textContent = String(item.count)
            badge.hidden = item.count === 0
            link.appendChild(badge)
            return link
          })
        )
      }
      if (jobsNavEl) {
        jobsNavEl.style.display = isStaff ? 'none' : ''
      }
      if (contextNavEl) {
        const hasRole = localFirst.hasRole()
        contextNavEl.hidden = !hasRole
        if (!hasRole) setContextMenuOpen(false)
      }
      const { baseItems, extraItems } = buildContextNavigationSections(
        localFirst,
        this._pageContextMenuItems
      )
      activeContextMenuActions.clear()
      ;[...baseItems, ...extraItems].forEach((item) => {
        if (typeof item.onClick === 'function') {
          activeContextMenuActions.set(item.id, item.onClick)
        }
      })
      const nextContextMenuSignature = getContextNavigationSignature(baseItems, extraItems)
      if (contextMenuEl && nextContextMenuSignature !== contextMenuSignature) {
        if (contextMenuPointerActive) {
          pendingContextMenuSync = true
        } else {
          contextMenuSignature = nextContextMenuSignature
          renderContextNavigationMenu(contextMenuEl, { baseItems, extraItems })
        }
      }
    }
    this._syncChrome = syncChrome
    const syncFooter = () => renderSelectedShopFooter(footerEl, localFirst, { app: this })
    const syncLayout = () => {
      syncChrome()
      syncFooter()
    }
    syncLayout()
    const onContextMenuPointerDown = () => {
      contextMenuPointerActive = true
    }
    const onContextMenuPointerRelease = () => {
      if (!contextMenuPointerActive) return
      setTimeout(() => {
        contextMenuPointerActive = false
        if (pendingContextMenuSync) {
          pendingContextMenuSync = false
          syncChrome()
        }
      }, 0)
    }
    contextMenuEl?.addEventListener('pointerdown', onContextMenuPointerDown, true)
    contextMenuEl?.addEventListener('mousedown', onContextMenuPointerDown, true)
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerup', onContextMenuPointerRelease, true)
      window.addEventListener('mouseup', onContextMenuPointerRelease, true)
      window.addEventListener('pointercancel', onContextMenuPointerRelease, true)
    }
    addJobNavEl?.addEventListener('click', (event) => {
      const curPath = typeof window !== 'undefined' ? window.location.pathname : '/'
      if (isBookingRoute(curPath)) {
        event.preventDefault()
      }
    })
    contextMenuButtonEl?.addEventListener('click', () => {
      setContextMenuOpen(!contextMenuOpen)
    })
    contextMenuEl?.addEventListener('click', (event) => {
      const itemEl = event.target?.closest?.('[role="menuitem"]')
      if (!itemEl) return
      contextMenuPointerActive = false
      pendingContextMenuSync = false
      setContextMenuOpen(false)
      if (itemEl.tagName === 'BUTTON') {
        const itemId = itemEl.getAttribute('data-menu-item-id') || ''
        const handler = activeContextMenuActions.get(itemId)
        if (typeof handler === 'function') handler(event)
      }
    })
    contextNavEl?.addEventListener('keydown', (event) => {
      const menuItems = [...(contextMenuEl?.querySelectorAll('[role="menuitem"]') || [])]
      const currentIndex = menuItems.indexOf(event.target)
      if (event.target === contextMenuButtonEl && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault()
        setContextMenuOpen(true)
        const target =
          event.key === 'ArrowDown' ? menuItems[0] : menuItems[menuItems.length - 1]
        target?.focus()
        return
      }
      if (currentIndex < 0) return
      let nextIndex = currentIndex
      if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % menuItems.length
      else if (event.key === 'ArrowUp') {
        nextIndex = (currentIndex - 1 + menuItems.length) % menuItems.length
      } else if (event.key === 'Home') nextIndex = 0
      else if (event.key === 'End') nextIndex = menuItems.length - 1
      else return
      event.preventDefault()
      menuItems[nextIndex]?.focus()
    })
    document.addEventListener('click', (event) => {
      if (!contextNavEl?.contains(event.target)) setContextMenuOpen(false)
    })
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && contextMenuOpen) {
        setContextMenuOpen(false)
        contextMenuButtonEl?.focus()
      }
    })
    if (typeof window !== 'undefined') {
      window.addEventListener('bikefix-route-change', syncLayout)
    }
    localFirst.subscribe((detail) => {
      if (
        !detail ||
        detail.type === 'save' ||
        detail.type === 'apply' ||
        detail.type === 'multi_device_sync' ||
        detail.type === 'reset' ||
        detail.type === 'role' ||
        detail.type === 'shop_pages' ||
        detail.type === 'selected_shop'
      ) {
        syncChrome()
      }
      if (
        !detail ||
        detail.type === 'selected_shop' ||
        detail.type === 'apply' ||
        detail.type === 'multi_device_sync' ||
        detail.type === 'shop_pages' ||
        detail.type === 'role'
      ) {
        syncFooter()
      }
      if (
        detail &&
        (detail.type === 'role' ||
          detail.type === 'multi_device_sync' ||
          detail.type === 'public_shop_published' ||
          detail.type === 'apply')
      ) {
        if (
          detail.type === 'multi_device_sync' &&
          typeof localFirst.SyncTargets?.Firestore?.ensureAllSharedJobLiveSyncs === 'function'
        ) {
          localFirst.SyncTargets.Firestore.ensureAllSharedJobLiveSyncs()
        }
        if (typeof localFirst.canManageCustomers === 'function' && localFirst.canManageCustomers()) {
          if (typeof localFirst.startShopBookingInboxListener === 'function') {
            localFirst.startShopBookingInboxListener().catch(() => {})
          }
        } else if (typeof localFirst.stopShopBookingInboxListener === 'function') {
          localFirst.stopShopBookingInboxListener()
        }
      }
    })

    const outlet = root.querySelector('#router-outlet')
    this.router = createRouter(outlet, this)
    return this.router.resolve()
  }
}

if (typeof window !== 'undefined') {
  window.app = app
  window.BikefixCore = localFirst
  window.HabitualCore = localFirst
}

localFirst.loadState()
if (localFirst.hasRole()) {
  app.user = {
    uid: localFirst.CLIENT_ID,
    role: localFirst.state.role,
    displayName:
      localFirst.state.profile?.displayName ||
      (localFirst.isWorkshopStaffRole() ? 'Workshop' : 'Rider')
  }
}

// Mount immediately using local-first state when stored in localStorage,
// or hydrate IndexedDB first (>4 MB workshops) to avoid flashing the onboarding screen.
const startAppAndSync = () => {
  Promise.resolve(app.mount('#app'))
    .catch(() => {})
    .finally(() => {
      asyncUser()
        .then((user) => {
          if (localFirst.hasRole()) {
            app.user = user
          }
          if (
            localFirst.SyncManager &&
            !localFirst.SyncManager._pairingInFlight &&
            typeof localFirst.SyncManager.isTargetEnabled === 'function' &&
            localFirst.SyncManager.settings.passphrase
          ) {
            const hasFs = localFirst.SyncManager.isTargetEnabled('firestore')
            const hasLan = localFirst.SyncManager.isTargetEnabled('localLan')
            if (hasFs) {
              localFirst.SyncTargets.Firestore.startLiveSync()
            }
            if (hasLan && localFirst.SyncTargets.LocalLAN) {
              localFirst.SyncTargets.LocalLAN.startLiveSync()
            }
            if (hasFs || hasLan) {
              localFirst.SyncManager.pullAndMergeAll().catch(() => {})
            }
          }
          localFirst.SyncTargets.Firestore.startAllSharedJobLiveSyncs()
          if (
            typeof localFirst.canManageCustomers === 'function' &&
            localFirst.canManageCustomers() &&
            typeof localFirst.startShopBookingInboxListener === 'function'
          ) {
            localFirst.startShopBookingInboxListener().catch(() => {})
          }
          if (typeof localFirst.requestPersistentStorage === 'function') {
            localFirst.requestPersistentStorage().catch(() => {})
          }
          if (
            typeof navigator === 'undefined' ||
            navigator.onLine !== false
          ) {
            const hasPendingChat =
              typeof localFirst.SyncTargets.Firestore.getOfflineChatOutbox === 'function' &&
              localFirst.SyncTargets.Firestore.getOfflineChatOutbox().length > 0
            const hasPendingChatDeletes =
              typeof localFirst.SyncTargets.Firestore.getOfflineChatDeleteOutbox === 'function' &&
              localFirst.SyncTargets.Firestore.getOfflineChatDeleteOutbox().length > 0
            const hasPendingJobs =
              typeof localFirst.SyncTargets.Firestore.getDirtySharedJobIds === 'function' &&
              localFirst.SyncTargets.Firestore.getDirtySharedJobIds().length > 0
            const hasPendingBookings =
              typeof localFirst.SyncTargets.Firestore.getOfflineBookingOutbox === 'function' &&
              localFirst.SyncTargets.Firestore.getOfflineBookingOutbox().length > 0
            if (
              (hasPendingChat || hasPendingChatDeletes || hasPendingJobs || hasPendingBookings) &&
              typeof localFirst.flushOfflineQueues === 'function'
            ) {
              localFirst.flushOfflineQueues().catch(() => {})
            }
            if (typeof localFirst.reconcilePendingBookingRequests === 'function') {
              localFirst.reconcilePendingBookingRequests().catch(() => {})
            }
          }
        })
        .catch((e) => {
          console.warn('Local-first startup note:', e)
        })
    })
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (typeof localFirst.flushOfflineQueues === 'function') {
      localFirst.flushOfflineQueues().catch(() => {})
    }
    if (typeof localFirst.reconcilePendingBookingRequests === 'function') {
      localFirst.reconcilePendingBookingRequests().catch(() => {})
    }
  })
}

if (typeof localFirst.needsAsyncHydration === 'function' && localFirst.needsAsyncHydration()) {
  const rootEl = document.querySelector('#app')
  if (rootEl) {
    rootEl.innerHTML =
      '<div class="card edit-card" data-testid="idb-hydrating-banner" style="max-width:480px;margin:48px auto;text-align:center;"><p class="panel-hint" style="margin:0;">Loading your local workshop data&hellip;</p></div>'
  }
  localFirst
    .loadStateAsync()
    .catch(() => {})
    .finally(() => {
      startAppAndSync()
    })
} else {
  startAppAndSync()
}

// Register PWA Service Worker & handle install prompt
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    window.__BIKEFIX_INSTALL_PROMPT__ = e
    window.dispatchEvent(new CustomEvent('bikefix-install-available'))
  })

  if ('serviceWorker' in navigator && !window.location.search.includes('emulator=1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    })
  }
}
