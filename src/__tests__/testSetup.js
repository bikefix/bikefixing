import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'

export function resetTestEnv() {
  localFirst.clearSubscribers()
  localStorage.clear()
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
