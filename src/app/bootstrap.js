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

// Mount immediately using local-first state when stored in localStorage,
// or hydrate IndexedDB first (>4 MB workshops) to avoid flashing the onboarding screen.
const startAppAndSync = () => {
  // NOTE: do not clear the selected shop here. A customer's selected shop
  // must persist across page loads (booking flows select a shop on Home and
  // then navigate/reload to /jobs), and a brand-new visitor must not have an
  // empty state persisted (that also blocks default-shop auto-selection via
  // defaultShopDismissed). The shop->Rider role switch clears it in setRole.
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
          logger.warn('Local-first startup note:', e)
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
    // Register immediately (not on window load) so the offline precache
    // installs as early as possible on first visit, then prompt the worker
    // to (re)precache the current build's assets.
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
  }
}
}
