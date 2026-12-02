import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'

export function resetTestEnv() {
  localFirst.clearSubscribers()
  localStorage.clear()
  CryptoKeys._cachedKeyPair = null
  if (localFirst.SyncTargets?.Firestore) {
    localFirst.SyncTargets.Firestore.db = null
  }
  localFirst.resetState()
}
