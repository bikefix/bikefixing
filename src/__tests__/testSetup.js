import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'

export function resetTestEnv() {
  localFirst.clearSubscribers()
  localStorage.clear()
  if (
    typeof window !== 'undefined' &&
    window.location &&
    window.history &&
    typeof window.history.replaceState === 'function' &&
    (window.location.hash || window.location.search)
  ) {
    try {
      window.history.replaceState(null, '', window.location.pathname || '/')
    } catch {
      // ignore non-DOM environments
    }
  }
  CryptoKeys._cachedKeyPair = null
  CryptoKeys._inFlightKeyPairPromise = null
  CryptoKeys._cachedBookingKeyPair = null
  CryptoKeys._inFlightBookingKeyPromise = null
  if (localFirst.SyncTargets?.Firestore) {
    if (typeof localFirst.SyncTargets.Firestore.stopShopBookingInboxListener === 'function') {
      localFirst.SyncTargets.Firestore.stopShopBookingInboxListener()
    }
    localFirst.SyncTargets.Firestore.db = null
  }
  localFirst.resetState()
}
