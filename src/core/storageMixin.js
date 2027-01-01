import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from './constants.js'
import { logger } from './logger.js'

export class StorageMethods {
  measureLocalStorageUsage(replacementPayloadStr, targetKey = null) {
    if (typeof localStorage === 'undefined') {
      return { totalBytes: 0, nonStateChars: 0, keyCount: 0 }
    }
    const keyToReplace = targetKey || this.STORAGE_KEY
    let totalChars = 0
    let nonStateChars = 0
    let seenStorageKey = false
    let keyCount = 0
    try {
      keyCount = localStorage.length
      for (let i = 0; i < keyCount; i++) {
        const k = localStorage.key(i)
        if (!k) continue
        const isDomainStateKey =
          k === STORAGE_KEYS.WORKSHOP_STATE || k === STORAGE_KEYS.RIDER_STATE
        if (k === keyToReplace && replacementPayloadStr !== undefined) {
          const entryChars = k.length + String(replacementPayloadStr).length
          totalChars += entryChars
          if (!isDomainStateKey) nonStateChars += entryChars
          seenStorageKey = true
        } else {
          const val = localStorage.getItem(k) || ''
          const entryChars = k.length + val.length
          totalChars += entryChars
          if (!isDomainStateKey) nonStateChars += entryChars
        }
      }
      if (!seenStorageKey && replacementPayloadStr !== undefined) {
        const entryChars = keyToReplace.length + String(replacementPayloadStr).length
        totalChars += entryChars
        if (
          keyToReplace !== STORAGE_KEYS.WORKSHOP_STATE &&
          keyToReplace !== STORAGE_KEYS.RIDER_STATE
        ) {
          nonStateChars += entryChars
        }
      }
    } catch {
      if (replacementPayloadStr !== undefined) {
        totalChars += String(replacementPayloadStr).length
      }
    }
    // JavaScript strings in localStorage are UTF-16 (2 bytes per code unit)
    return { totalBytes: totalChars * 2, nonStateChars, keyCount }
  }

  getLocalStorageUsageBytes(replacementPayloadStr, targetKey = null) {
    return this.measureLocalStorageUsage(replacementPayloadStr, targetKey).totalBytes
  }

  isQuotaExceededError(err) {
    if (!err) return false
    if (
      err.name === 'QuotaExceededError' ||
      err.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
      err.code === 22 ||
      err.code === 1014
    ) {
      return true
    }
    const msg = String(err.message || err).toLowerCase()
    return msg.includes('quota') || msg.includes('exceeded') || msg.includes('storage')
  }

  autoMigrateToIndexedDB(payloadStr, reason = 'quota', targetKey = null) {
    const wsPayloadStr =
      targetKey === STORAGE_KEYS.WORKSHOP_STATE && payloadStr
        ? payloadStr
        : JSON.stringify(
            typeof this.getWorkshopPayload === 'function'
              ? this.getWorkshopPayload()
              : this.getPayloadFromState()
          )
    const rsPayloadStr =
      targetKey === STORAGE_KEYS.RIDER_STATE && payloadStr
        ? payloadStr
        : JSON.stringify(
            typeof this.getRiderPayload === 'function'
              ? this.getRiderPayload()
              : this.getPayloadFromState()
          )
    const previousEngine = this.activeStorageEngine
    this.setStorageEngine('indexedDB')
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, 'indexedDB')
      } catch {
        // ignore
      }
    }
    return Promise.all([
      this.IndexedDBDriver.setItem(STORAGE_KEYS.WORKSHOP_STATE, wsPayloadStr),
      this.IndexedDBDriver.setItem(STORAGE_KEYS.RIDER_STATE, rsPayloadStr)
    ])
      .then(() => {
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.removeItem(STORAGE_KEYS.WORKSHOP_STATE)
            localStorage.removeItem(STORAGE_KEYS.RIDER_STATE)
            localStorage.removeItem(this.STORAGE_KEY)
            localStorage.removeItem(LEGACY_STORAGE_KEYS.STATE)
          } catch (err) {
            logger.warn('Could not clear local state after IndexedDB migration:', err)
          }
        }
        this.requestPersistentStorage().catch(() => {})
        this.emitChange('storage_migrated', {
          from: previousEngine,
          to: 'indexedDB',
          reason
        })
        return { migrated: true, engine: 'indexedDB', reason }
      })
      .catch((err) => {
        this.setStorageEngine(previousEngine)
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, previousEngine)
          } catch (storageErr) {
            logger.warn('Could not restore the previous storage engine setting:', storageErr)
          }
        }
        logger.error('Failed to migrate state to IndexedDB:', err)
        return { migrated: false, engine: previousEngine, reason, error: err }
      })
  }

  async requestPersistentStorage() {
    const status = {
      supported: false,
      persisted: false,
      usageBytes: null,
      quotaBytes: null
    }
    if (typeof navigator === 'undefined' || !navigator.storage) {
      this.storagePersistenceStatus = status
      return status
    }
    status.supported = typeof navigator.storage.persist === 'function'
    try {
      if (typeof navigator.storage.persisted === 'function') {
        status.persisted = Boolean(await navigator.storage.persisted())
      }
      if (!status.persisted && typeof navigator.storage.persist === 'function') {
        status.persisted = Boolean(await navigator.storage.persist())
      }
      if (typeof navigator.storage.estimate === 'function') {
        const est = await navigator.storage.estimate()
        if (est) {
          if (Number.isFinite(est.usage)) status.usageBytes = est.usage
          if (Number.isFinite(est.quota)) status.quotaBytes = est.quota
        }
      }
    } catch {
      // ignore unsupported/blocked storage manager environments
    }
    this.storagePersistenceStatus = status
    return status
  }

  async getStorageStatus() {
    const status = {
      engine: this.activeStorageEngine,
      supported: typeof navigator !== 'undefined' && Boolean(navigator.storage?.persist),
      persisted: Boolean(this.storagePersistenceStatus?.persisted),
      usageBytes: this.storagePersistenceStatus?.usageBytes ?? null,
      quotaBytes: this.storagePersistenceStatus?.quotaBytes ?? null
    }
    if (typeof navigator !== 'undefined' && navigator.storage) {
      try {
        if (typeof navigator.storage.persisted === 'function') {
          status.persisted = Boolean(await navigator.storage.persisted())
        }
        if (typeof navigator.storage.estimate === 'function') {
          const est = await navigator.storage.estimate()
          if (est) {
            if (Number.isFinite(est.usage)) status.usageBytes = est.usage
            if (Number.isFinite(est.quota)) status.quotaBytes = est.quota
          }
        }
      } catch {
        // ignore
      }
    }
    this.storagePersistenceStatus = status
    return status
  }

  async flushOfflineQueues() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return {
        offline: true,
        chatFlushed: 0,
        jobsFlushed: 0,
        bookingsFlushed: 0,
        workshopSynced: false
      }
    }
    const results = {
      offline: false,
      chatFlushed: 0,
      jobsFlushed: 0,
      bookingsFlushed: 0,
      workshopSynced: false
    }
    if (this.SyncTargets?.Firestore) {
      if (typeof this.SyncTargets.Firestore.flushOfflineChatOutbox === 'function') {
        const chatRes = await this.SyncTargets.Firestore.flushOfflineChatOutbox().catch(() => null)
        results.chatFlushed = Number(chatRes?.flushed || 0)
      }
      if (typeof this.SyncTargets.Firestore.flushOfflineChatDeleteOutbox === 'function') {
        const chatDelRes = await this.SyncTargets.Firestore.flushOfflineChatDeleteOutbox().catch(
          () => null
        )
        results.chatDeletesFlushed = Number(chatDelRes?.flushed || 0)
      }
      if (typeof this.SyncTargets.Firestore.flushDirtySharedJobs === 'function') {
        const jobRes = await this.SyncTargets.Firestore.flushDirtySharedJobs().catch(() => null)
        results.jobsFlushed = Number(jobRes?.flushed || 0)
      }
      if (typeof this.SyncTargets.Firestore.flushOfflineBookingOutbox === 'function') {
        const bookingRes = await this.SyncTargets.Firestore.flushOfflineBookingOutbox().catch(
          () => null
        )
        results.bookingsFlushed = Number(bookingRes?.flushed || 0)
      }
    }
    if (this.SyncManager) {
      if (typeof this.SyncManager.pullAndMergeAllEnabledChannels === 'function') {
        await this.SyncManager.pullAndMergeAllEnabledChannels({ detectConflicts: true })
          .then(() => {
            results.workshopSynced = true
          })
          .catch(() => {})
      } else if (
        typeof this.SyncManager.isTargetEnabled === 'function' &&
        this.SyncManager.settings?.passphrase &&
        (this.SyncManager.isTargetEnabled('firestore') ||
          this.SyncManager.isTargetEnabled('localLan'))
      ) {
        await this.SyncManager.pullAndMergeAll({ detectConflicts: true })
          .then(() => {
            results.workshopSynced = true
          })
          .catch(() => {})
      }
    }
    if (
      results.chatFlushed > 0 ||
      results.chatDeletesFlushed > 0 ||
      results.jobsFlushed > 0 ||
      results.bookingsFlushed > 0 ||
      results.workshopSynced
    ) {
      this.emitChange('offline_queue_flushed', results)
    }
    return results
  }

  getDriver(engineName) {
    const name = engineName || this.activeStorageEngine
    if (name === 'indexedDB') return this.IndexedDBDriver
    return this.LocalStorageDriver
  }

  setStorageEngine(engineName) {
    if (engineName !== 'localStorage' && engineName !== 'indexedDB') return
    this.activeStorageEngine = engineName
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.STORAGE_ENGINE, engineName)
      } catch {
        // ignore
      }
    }
  }

  migrateStorageEngine(targetEngine) {
    if (targetEngine === this.activeStorageEngine) {
      return Promise.resolve({ success: true, message: 'Already using ' + targetEngine })
    }
    const currentDriver = this.getDriver()
    const targetDriver = this.getDriver(targetEngine)
    return currentDriver
      .getItem(this.STORAGE_KEY)
      .then((raw) => {
        const dataToMigrate = raw || JSON.stringify(this.getPayloadFromState())
        return targetDriver.setItem(this.STORAGE_KEY, dataToMigrate).then(() => {
          this.setStorageEngine(targetEngine)
          if (targetEngine === 'indexedDB') {
            this.requestPersistentStorage().catch(() => {})
          }
          return { success: true, message: 'Migration successful' }
        })
      })
      .catch((err) => ({ success: false, error: err }))
  }
}
