import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'

export function resetTestEnv() {
  localFirst.clearSubscribers()
  localStorage.clear()
  CryptoKeys._cachedKeyPair = null
  localFirst.resetState()
}
