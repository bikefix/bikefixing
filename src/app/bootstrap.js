import localFirst from '../localFirst.js'
import { logger } from '../core/logger.js'
import { initLocale, getSavedLocale, DEFAULT_LOCALE, t } from '../i18n/index.js'
import { renderAppShellHtml } from './appShellHtml.js'

export function initApp(app, asyncUser) {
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

const scheduleAfterPaint = (fn) => {
  if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => setTimeout(fn, 0))
  } else {
    setTimeout(fn, 0)
  }
}

const scheduleWhenIdle = (fn, timeoutMs = 2000) => {
  if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
    window.requestIdleCallback(fn, { timeout: timeoutMs })
  } else {
    setTimeout(fn, Math.min(500, timeoutMs))
  }
}

// Mount immediately using local-first state when stored in localStorage,
// or hydrate IndexedDB first (>4 MB workshops) to avoid flashing the onboarding screen.
const startAppAndSync = () => {
  Promise.resolve(app.mount('#app'))
    .catch(() => {})
    .finally(() => {
      scheduleAfterPaint(() => {
      Promise.all([asyncUser(), localFirst.ensureSyncReady()])
        .then(([user]) => {
          if (localFirst.hasRole()) {
            app.user = user
          }
          if (localFirst.SyncManager && !localFirst.SyncManager._pairingInFlight) {
            if (typeof localFirst.SyncManager.startAllEnabledLiveSyncs === 'function') {
              localFirst.SyncManager.startAllEnabledLiveSyncs()
            }
            if (typeof localFirst.SyncManager.pullAndMergeAllEnabledChannels === 'function') {
              localFirst.SyncManager.pullAndMergeAllEnabledChannels().catch(() => {})
            }
          }
          localFirst.SyncTargets.Firestore.startAllSharedJobLiveSyncs()
          if (
            ((typeof localFirst.canManageCustomers === 'function' && localFirst.canManageCustomers()) ||
              (typeof localFirst.hasConfiguredWorkshop === 'function' &&
                localFirst.hasConfiguredWorkshop())) &&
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
          logger.warn('Local-first startup note:', e)
        })
      })
    })
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (app?._navIsolated) return
    localFirst
      .ensureSyncReady()
      .then(() => {
        if (typeof localFirst.flushOfflineQueues === 'function') {
          localFirst.flushOfflineQueues().catch(() => {})
        }
        if (typeof localFirst.reconcilePendingBookingRequests === 'function') {
          localFirst.reconcilePendingBookingRequests().catch(() => {})
        }
      })
      .catch(() => {})
  })
}

const needsLocalePreload = getSavedLocale() !== DEFAULT_LOCALE
const runWithLocale = (fn) => {
  if (!needsLocalePreload) {
    initLocale()
    fn()
    return
  }
  initLocale()
    .catch(() => {})
    .finally(fn)
}

if (typeof localFirst.needsAsyncHydration === 'function' && localFirst.needsAsyncHydration()) {
  const rootEl = document.querySelector('#app')
  if (rootEl) {
    rootEl.innerHTML = renderAppShellHtml()
    const outletEl = rootEl.querySelector('#router-outlet') || rootEl
    outletEl.innerHTML = `<div class="card edit-card" data-testid="idb-hydrating-banner" style="max-width:480px;margin:48px auto;text-align:center;"><p class="panel-hint" style="margin:0;">${t('options.loading_local_data')}</p></div>`
  }
  Promise.all([
    localFirst.loadStateAsync().catch(() => {}),
    initLocale().catch(() => {})
  ]).finally(() => {
    startAppAndSync()
  })
} else {
  runWithLocale(startAppAndSync)
}

// Register PWA Service Worker & handle install prompt
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    window.__BIKEFIX_INSTALL_PROMPT__ = e
    window.dispatchEvent(new CustomEvent('bikefix-install-available'))
  })

  if ('serviceWorker' in navigator && !window.location.search.includes('emulator=1')) {
    scheduleWhenIdle(() => {
      navigator.serviceWorker
        .register('/sw.js')
        .then((reg) => {
          reg.update().catch(() => {})
          return navigator.serviceWorker.ready
        })
        .then((reg) => {
          reg.active?.postMessage({ type: 'PRECACHE_ASSETS' })
        })
        .catch(() => {})
    }, 2000)
  }
}
}
