import { CryptoKeys, E2EE } from './crypto.js'
import { generateQRCodeSVG } from './qr.js'
import {
  STATUSES,
  ROLES,
  normalizeRole,
  DEFAULT_SHOP_ID,
  DEFAULT_SHOP_NAME,
  DEFAULT_SHOP_PUBLIC_KEY,
  IN_SHOP_STATUSES,
  SYNC_BUCKETS,
  normalizeGeohash,
  encodeGeohash,
  decodeGeohashBounds,
  haversineDistanceKm,
  getDistanceBetweenGeohashesKm,
  DEFAULT_PARTS_CATALOGUE,
  COLOR_PALETTE,
  formatDateKey,
  hashNow,
  normalizeJobStatus,
  getStatus,
  getJobPricingBreakdown,
  STORAGE_KEY,
  CURRENT_YEAR,
  slugifyShopId,
  isBlankOrGenericDisplayName,
  normalizeStaffNames,
  mergeStaffNames,
  normalizeRoleNames
} from './core/geoPricing.js'
import { LocalStorageDriver, IndexedDBDriver } from './core/storageDrivers.js'
import {
  splitPayloadIntoBuckets as splitPayloadIntoBucketsCore,
  assembleBucketsIntoPayload as assembleBucketsIntoPayloadCore,
  mergeStatePayloads as mergeStatePayloadsCore,
  detectSyncProfileConflicts as detectSyncProfileConflictsCore,
  canonicalJson as canonicalJsonCore,
  computeDataHash as computeDataHashCore,
  computeSharedDataHash as computeSharedDataHashCore
} from './core/syncMerge.js'
import { createFirestoreSyncTarget } from './sync/firestoreTarget.js'
import { createLocalLanSyncTarget } from './sync/localLanTarget.js'
import { createSyncManager } from './sync/syncManager.js'
import {
  STORAGE_KEYS,
  LEGACY_STORAGE_KEYS,
  normalizeVoiceNote,
  formatVoiceNoteLabel,
  migrateLegacyStorageKeys,
  COLLECTIONS,
  SIGNING_CONTRACTS,
  DEFAULT_NOTIFICATION_PREFS,
  DEFAULT_FEATURE_OPTIONS,
  FEATURE_OPTION_DEFS
} from './core/constants.js'
import {
  isFreewheelSoundEnabled,
  setFreewheelSoundEnabled,
  primeFreewheelAudio,
  playFreewheelSound
} from './core/freewheelSound.js'
import { createInitialState } from './core/stateSchema.js'
import { normalizeAwaitingPartStatus } from './core/awaitingParts.js'
import { PartsCatalogueMethods } from './core/partsCatalogueMixin.js'
import { PublicShopsMethods } from './core/publicShopsMixin.js'
import { ShopPagesMethods } from './core/shopPagesMixin.js'

export {
  generateQRCodeSVG,
  STATUSES,
  ROLES,
  normalizeRole,
  DEFAULT_SHOP_ID,
  DEFAULT_SHOP_NAME,
  DEFAULT_SHOP_PUBLIC_KEY,
  IN_SHOP_STATUSES,
  SYNC_BUCKETS,
  normalizeGeohash,
  encodeGeohash,
  decodeGeohashBounds,
  haversineDistanceKm,
  getDistanceBetweenGeohashesKm,
  DEFAULT_PARTS_CATALOGUE,
  COLOR_PALETTE,
  formatDateKey,
  hashNow,
  normalizeJobStatus,
  getStatus,
  getJobPricingBreakdown,
  LocalStorageDriver,
  IndexedDBDriver,
  STORAGE_KEYS,
  COLLECTIONS,
  SIGNING_CONTRACTS,
  DEFAULT_NOTIFICATION_PREFS,
  DEFAULT_FEATURE_OPTIONS,
  FEATURE_OPTION_DEFS
}


class LocalFirstCore extends EventTarget {
  constructor() {
    super()
    const migrationFailures = migrateLegacyStorageKeys()
    migrationFailures.forEach(({ legacyKey, error }) => {
      console.warn(`Could not migrate legacy storage key "${legacyKey}":`, error)
    })
    this.STORAGE_KEY = STORAGE_KEY
    this.CURRENT_YEAR = CURRENT_YEAR
    this.COLOR_PALETTE = COLOR_PALETTE
    this.CryptoKeys = CryptoKeys
    this.E2EE = E2EE
    this.generateQRCodeSVG = generateQRCodeSVG
    this.LocalStorageDriver = LocalStorageDriver
    this.IndexedDBDriver = IndexedDBDriver
    // Default threshold: 4 MB (~80% of standard 5 MB localStorage quota)
    this.localStorageQuotaThresholdBytes = 4 * 1024 * 1024
    this._idbHydrated = false
    this._lastLoadedRawJson = null
    this.activeStorageEngine =
      (typeof localStorage !== 'undefined' &&
        (localStorage.getItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
          localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.STORAGE_ENGINE))) ||
      'localStorage'
    this.CLIENT_ID = this._initClientId()
    this.state = createInitialState()
    this._saveStateDebounceTimer = null
    this._lastKnownJobServiceIds = new Map()
    this._setupNotificationService()
    this._setupSyncTargets()
    this._setupSyncManager()
  }

  getLocalStorageUsageBytes(replacementPayloadStr) {
    if (typeof localStorage === 'undefined') return 0
    let totalChars = 0
    let seenStorageKey = false
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i)
        if (!k) continue
        if (k === this.STORAGE_KEY && replacementPayloadStr !== undefined) {
          totalChars += k.length + String(replacementPayloadStr).length
          seenStorageKey = true
        } else {
          const val = localStorage.getItem(k) || ''
          totalChars += k.length + val.length
        }
      }
      if (!seenStorageKey && replacementPayloadStr !== undefined) {
        totalChars += this.STORAGE_KEY.length + String(replacementPayloadStr).length
      }
    } catch (e) {
      if (replacementPayloadStr !== undefined) {
        totalChars += String(replacementPayloadStr).length
      }
    }
    // JavaScript strings in localStorage are UTF-16 (2 bytes per code unit)
    return totalChars * 2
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

  autoMigrateToIndexedDB(payloadStr, reason = 'quota') {
    const dataStr = payloadStr || JSON.stringify(this.getPayloadFromState())
    const previousEngine = this.activeStorageEngine
    this.setStorageEngine('indexedDB')
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, 'indexedDB')
      } catch (e) {
        // ignore
      }
    }
    return this.IndexedDBDriver.setItem(this.STORAGE_KEY, dataStr)
      .then(() => {
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.removeItem(this.STORAGE_KEY)
            localStorage.removeItem(LEGACY_STORAGE_KEYS.STATE)
          } catch (err) {
            console.warn('Could not clear local state after IndexedDB migration:', err)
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
            console.warn('Could not restore the previous storage engine setting:', storageErr)
          }
        }
        console.error('Failed to migrate state to IndexedDB:', err)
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
    if (
      this.SyncManager &&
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

  _initClientId() {
    if (typeof localStorage !== 'undefined') {
      try {
        const item =
          localStorage.getItem(STORAGE_KEYS.EC_KEYPAIR) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.EC_KEYPAIR)
        if (item) {
          const parsed = JSON.parse(item)
          if (parsed && parsed.publicKeySpki) return parsed.publicKeySpki
        }
      } catch (e) {
        // ignore
      }
    }
    return 'cli_' + Math.random().toString(36).slice(2) + Date.now().toString(36)
  }

  emitChange(type = 'state', detail = {}) {
    this.dispatchEvent(new CustomEvent('change', { detail: { type, state: this.state, ...detail } }))
  }

  subscribe(fn) {
    if (!this._activeUnsubscribers) this._activeUnsubscribers = new Set()
    const handler = (e) => fn(e.detail, this.state)
    this.addEventListener('change', handler)
    const unsub = () => {
      this.removeEventListener('change', handler)
      this._activeUnsubscribers.delete(unsub)
    }
    this._activeUnsubscribers.add(unsub)
    return unsub
  }

  clearSubscribers() {
    if (!this._activeUnsubscribers) return
    Array.from(this._activeUnsubscribers).forEach((unsub) => unsub())
    this._activeUnsubscribers.clear()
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
      } catch (e) {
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

  getTodayKey() {
    return formatDateKey(new Date())
  }

  deriveNameFromId(id) {
    if (!id) return ''
    let baseId = String(id)
    if (baseId.includes('_')) {
      const parts = baseId.split('_')
      baseId = parts[parts.length - 1]
    }
    const name = baseId.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ')
    return name.charAt(0).toUpperCase() + name.slice(1)
  }

  getDefaultColorForId(id) {
    const str = String(id || 'default')
    let hash = 0
    for (let i = 0; i < str.length; i++) {
      hash = (hash << 5) - hash + str.charCodeAt(i)
      hash |= 0
    }
    return COLOR_PALETTE[Math.abs(hash) % COLOR_PALETTE.length]
  }

  resetState() {
    this.pendingProfileConflicts = null
    if (this._saveStateDebounceTimer) {
      clearTimeout(this._saveStateDebounceTimer)
      this._saveStateDebounceTimer = null
    }
    if (this.SyncManager) {
      if (typeof this.SyncManager.clearWriteDebounce === 'function') {
        this.SyncManager.clearWriteDebounce()
      } else if (this.SyncManager.writeDebounceTimer) {
        clearTimeout(this.SyncManager.writeDebounceTimer)
        this.SyncManager.writeDebounceTimer = null
      }
    }
    this.localStorageQuotaThresholdBytes = 4 * 1024 * 1024
    this._idbHydrated = false
    this.activeStorageEngine =
      (typeof localStorage !== 'undefined' &&
        (localStorage.getItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
          localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.STORAGE_ENGINE))) ||
      'localStorage'
    if (
      this.SyncTargets &&
      this.SyncTargets.Firestore &&
      typeof this.SyncTargets.Firestore.stopLiveSync === 'function'
    ) {
      this.SyncTargets.Firestore.stopLiveSync()
      if (typeof this.SyncTargets.Firestore.stopAllPerHabitLiveSyncs === 'function') {
        this.SyncTargets.Firestore.stopAllPerHabitLiveSyncs()
      }
      this.SyncTargets.Firestore.lastSentCiphertext = null
    }
    if (
      this.SyncTargets &&
      this.SyncTargets.LocalLAN &&
      typeof this.SyncTargets.LocalLAN.stopLiveSync === 'function'
    ) {
      this.SyncTargets.LocalLAN.stopLiveSync()
      this.SyncTargets.LocalLAN.lastSentCiphertext = null
      this.SyncTargets.LocalLAN.lastUploadedBucketHashes = {}
    }
    this._setupNotificationService()
    this._setupSyncManager()
    this._idbHydrated = false
    this._lastLoadedRawJson = null
    this._lastKnownJobServiceIds = new Map()
    this.state = createInitialState()
    this.emitChange('reset')
  }

  _setupNotificationService() {
    const core = this
    const customAdapters = new Map()
    const history = []

    const defaultInAppAdapter = {
      name: 'in_app',
      enabled: true,
      send(notification) {
        if (notification && notification.type === 'job_chat_message') {
          playFreewheelSound()
        }
        core.emitChange('job_message_notification', { notification })
        return Promise.resolve({ adapter: 'in_app', delivered: true, id: notification.id })
      }
    }

    primeFreewheelAudio()

    const defaultBrowserAdapter = {
      name: 'browser_notification',
      enabled: true,
      send(notification) {
        const prefKey =
          notification.prefKey ||
          (notification.type === 'job_chat_message'
            ? 'messages'
            : notification.status === 'Ready'
              ? 'ready'
              : notification.status === 'AwaitingCustomer'
                ? 'awaitingCustomer'
                : notification.type === 'booking_decision'
                  ? 'bookingUpdates'
                  : '')
        const prefs = core.getNotificationPreferences()
        if (prefKey && prefs[prefKey] === false) {
          return Promise.resolve({
            adapter: 'browser_notification',
            delivered: false,
            reason: 'disabled_by_preference'
          })
        }
        const NotificationCtor = core._getNotificationConstructor()
        if (NotificationCtor && NotificationCtor.permission === 'granted') {
          try {
            const bodyText =
              notification.type === 'job_chat_message'
                ? `${notification.senderName || 'Participant'}: ${notification.text || ''}`
                : notification.text || notification.body || ''
            new NotificationCtor(notification.title || 'Bikefix Update', {
              body: bodyText,
              tag:
                notification.tag ||
                `bikefix_${notification.type || 'msg'}_${notification.docId || notification.jobId}_${notification.msgId || notification.status || '1'}`
            })
            return Promise.resolve({
              adapter: 'browser_notification',
              delivered: true,
              id: notification.id
            })
          } catch (e) {
            return Promise.resolve({
              adapter: 'browser_notification',
              delivered: false,
              reason: e.message
            })
          }
        }
        return Promise.resolve({
          adapter: 'browser_notification',
          delivered: false,
          reason: 'permission_not_granted'
        })
      }
    }

    const findTargetJob = (job, jobId, docId) =>
      job ||
      (core.state?.jobs || []).find(
        (h) =>
          h.id === jobId ||
          (docId &&
            h.sharing &&
            (h.sharing.docId === docId || h.sharing.collection === docId))
      ) ||
      null

    const markEventIdSeen = (targetJob, field, eventId, maxSize = 100) => {
      if (!eventId) return false
      if (targetJob) {
        if (!Array.isArray(targetJob[field])) {
          targetJob[field] = []
        }
        if (targetJob[field].includes(eventId)) return true
        targetJob[field].push(eventId)
        if (targetJob[field].length > maxSize) {
          targetJob[field].shift()
        }
        return false
      }
      return false
    }

    const recordAndDispatch = (notification, { includeInAppAdapter = true } = {}) => {
      history.unshift(notification)
      if (history.length > 100) history.pop()
      const adapters = [
        ...(includeInAppAdapter ? [defaultInAppAdapter] : []),
        defaultBrowserAdapter,
        ...Array.from(customAdapters.values())
      ].filter((a) => a && a.enabled !== false)

      return Promise.all(
        adapters.map((adapter) =>
          Promise.resolve()
            .then(() => adapter.send(notification))
            .catch((err) => ({
              adapter: adapter.name,
              delivered: false,
              error: err?.message || String(err)
            }))
        )
      ).then((deliveries) => ({
        skipped: false,
        notification,
        deliveries
      }))
    }

    this.NotificationService = {
      history,

      isSoundEnabled() {
        return isFreewheelSoundEnabled()
      },

      setSoundEnabled(enabled) {
        return setFreewheelSoundEnabled(enabled)
      },

      playIncomingSound(options = {}) {
        return playFreewheelSound(options)
      },

      registerAdapter(name, handlerOrAdapter) {
        if (!name || !handlerOrAdapter) return
        const adapterObj =
          typeof handlerOrAdapter === 'function'
            ? { name, enabled: true, send: handlerOrAdapter }
            : {
                name,
                enabled: handlerOrAdapter.enabled !== false,
                send:
                  typeof handlerOrAdapter.send === 'function'
                    ? handlerOrAdapter.send.bind(handlerOrAdapter)
                    : () => Promise.resolve({ adapter: name, delivered: false })
              }
        customAdapters.set(name, adapterObj)
        return adapterObj
      },

      unregisterAdapter(name) {
        customAdapters.delete(name)
      },

      getAdapters() {
        return [defaultInAppAdapter, defaultBrowserAdapter, ...Array.from(customAdapters.values())]
      },

      getNotifications(filter = {}) {
        return history.filter((item) => {
          if (filter.unreadOnly && item.read) return false
          if (filter.jobId && item.jobId !== filter.jobId && item.docId !== filter.jobId) {
            return false
          }
          if (filter.docId && item.docId !== filter.docId) return false
          return true
        })
      },

      markAsRead(notificationIdOrJobId) {
        let updated = 0
        history.forEach((n) => {
          if (
            !notificationIdOrJobId ||
            n.id === notificationIdOrJobId ||
            n.msgId === notificationIdOrJobId ||
            n.jobId === notificationIdOrJobId ||
            n.docId === notificationIdOrJobId
          ) {
            if (!n.read) {
              n.read = true
              updated++
            }
          }
        })
        if (updated > 0) {
          core.emitChange('notifications_updated', { history: [...history] })
        }
        return updated
      },

      clearNotifications() {
        history.length = 0
        core.emitChange('notifications_updated', { history: [] })
      },

      buildJobRecipients(job, excludePublicKey = '') {
        if (!job) return []
        const recipients = []
        const seenKeys = new Set()

        const custPhone =
          job.phone || (job.customer && job.customer.phone) || (job.forCustomer && job.forCustomer.phone) || ''
        const custEmail =
          job.email || (job.customer && job.customer.email) || (job.forCustomer && job.forCustomer.email) || ''
        const custName =
          (job.customer && job.customer.name) ||
          (job.forCustomer && job.forCustomer.name) ||
          'Customer'

        if (custPhone || custEmail || custName) {
          recipients.push({
            role: 'customer',
            name: custName,
            phone: custPhone,
            email: custEmail,
            channels: [
              ...(custPhone ? ['mms', 'sms'] : []),
              ...(custEmail ? ['email'] : []),
              'in_app'
            ]
          })
        }

        const allowedKeys = Array.isArray(job.sharing?.allowedPublicKeys)
          ? job.sharing.allowedPublicKeys
          : []
        const ownerKey = job.sharing?.ownerPublicKey || ''
        const allKeys = Array.from(new Set([...allowedKeys, ...(ownerKey ? [ownerKey] : [])]))

        allKeys.forEach((pk) => {
          if (!pk || pk === excludePublicKey || seenKeys.has(pk)) return
          seenKeys.add(pk)
          const isLocalDevice = pk === core.CLIENT_ID
          recipients.push({
            publicKey: pk,
            role: pk === ownerKey ? 'shop' : 'participant',
            name:
              isLocalDevice && core.state?.profile?.displayName
                ? core.state.profile.displayName
                : pk === ownerKey
                  ? job.shopName || 'Bike Shop'
                  : `Participant (${pk.slice(0, 8)})`,
            phone: isLocalDevice ? core.state?.profile?.phone || '' : '',
            email: isLocalDevice ? core.state?.profile?.email || '' : '',
            channels: ['in_app', 'mms', 'sms', 'push']
          })
        })

        return recipients
      },

      notifyJobParticipants(eventPayload = {}) {
        const {
          type = 'job_chat_message',
          job = null,
          jobId = job?.id || '',
          docId = job?.sharing?.docId || job?.sharing?.collection || '',
          msgId = '',
          writerPublicKey = '',
          senderName = 'Participant',
          senderRole = '',
          text = '',
          mediaUrl = null,
          timestamp = Date.now(),
          persistSeenEvent = true
        } = eventPayload

        // Only notify when the message was posted by a DIFFERENT public key
        if (writerPublicKey && core.CLIENT_ID && writerPublicKey === core.CLIENT_ID) {
          return Promise.resolve({ skipped: true, reason: 'same_public_key' })
        }

        const targetJob = findTargetJob(job, jobId, docId)

        if (targetJob && msgId) {
          if (markEventIdSeen(targetJob, '_notifiedChatMessageIds', msgId, 100)) {
            return Promise.resolve({ skipped: true, reason: 'already_notified' })
          }
          if (persistSeenEvent && core.state?.jobs?.includes(targetJob)) {
            core.saveState(true)
          }
        } else if (msgId && history.some((h) => h.msgId === msgId && h.docId === docId)) {
          return Promise.resolve({ skipped: true, reason: 'already_notified' })
        }

        const jobName = targetJob?.name || eventPayload.jobName || 'Shared Bike Job'
        const recipients = this.buildJobRecipients(targetJob, writerPublicKey)
        const customerPhone =
          targetJob?.phone ||
          targetJob?.customer?.phone ||
          eventPayload.customerPhone ||
          ''
        const customerEmail =
          targetJob?.email ||
          targetJob?.customer?.email ||
          eventPayload.customerEmail ||
          ''

        const notification = {
          id: 'notif_' + (msgId || Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)),
          type,
          title: `New message on ${jobName}`,
          jobId: targetJob?.id || jobId || docId,
          docId: docId || targetJob?.sharing?.docId || '',
          jobName,
          msgId,
          writerPublicKey,
          senderName,
          senderRole,
          text,
          mediaUrl,
          customerPhone,
          customerEmail,
          recipients,
          // Pre-built MMS / SMS payload for any future messaging transport adapter (Twilio, Vonage, WebPush, etc.)
          mmsPayload: {
            to: customerPhone,
            subject: `Bikefix Update: ${jobName}`,
            body: `[${jobName}] ${senderName}: ${text}`,
            mediaUrl: mediaUrl || null,
            jobId: targetJob?.id || jobId || docId,
            docId: docId || targetJob?.sharing?.docId || '',
            writerPublicKey
          },
          timestamp,
          read: false
        }

        return recordAndDispatch(notification, { includeInAppAdapter: true })
      },

      notifyJobStatusChange(eventPayload = {}) {
        const {
          job = null,
          jobId = job?.id || '',
          docId = job?.sharing?.docId || job?.sharing?.collection || '',
          prevStatus = '',
          nextStatus = '',
          booking = null,
          writerPublicKey = '',
          timestamp = Date.now()
        } = eventPayload

        if (writerPublicKey && core.CLIENT_ID && writerPublicKey === core.CLIENT_ID) {
          return Promise.resolve({ skipped: true, reason: 'same_public_key' })
        }

        const targetJob = findTargetJob(job, jobId, docId)
        const jobName = targetJob?.name || eventPayload.jobName || 'Your Bike'
        const shopName =
          targetJob?.booking?.shopName || targetJob?.shopName || booking?.shopName || 'Bike Shop'

        let prefKey = ''
        let notifType = 'job_status_change'
        let title = ''
        let text = ''
        let eventKey = ''

        if (
          booking &&
          (booking.status === 'accepted' ||
            booking.status === 'rejected' ||
            booking.status === 'cancelled')
        ) {
          prefKey = 'bookingUpdates'
          notifType = 'booking_decision'
          const isRescheduled =
            booking.status === 'accepted' && Number(booking.rescheduledAt || 0) > 0
          eventKey = `booking_${docId || jobId}_${booking.status}_${booking.rescheduledAt || booking.decidedAt || ''}`
          title =
            booking.status === 'cancelled'
              ? `Booking Cancelled: ${jobName}`
              : booking.status === 'rejected'
                ? `Booking Rejected: ${jobName}`
                : isRescheduled
                  ? `Booking Rescheduled: ${jobName}`
                  : `Booking Accepted: ${jobName}`
          text =
            booking.status === 'cancelled'
              ? `${shopName} cancelled your booking: ${booking.cancellationReason || booking.rejectionReason || 'See job details'}`
              : booking.status === 'rejected'
                ? `${shopName} could not accept: ${booking.rejectionReason || 'See job details'}`
                : isRescheduled
                  ? `${shopName} rescheduled your drop-off time${booking.shopConfirmedTime ? ` to ${booking.shopConfirmedTime}` : ''}.`
                  : `${shopName} accepted your booking${booking.shopConfirmedTime ? ` (${booking.shopConfirmedTime})` : ''}.`
        } else if (nextStatus === 'Ready' && nextStatus !== prevStatus) {
          prefKey = 'ready'
          eventKey = `status_${docId || jobId}_Ready_${targetJob?.Ready || timestamp}`
          title = `Bike Ready: ${jobName}`
          text = `${jobName} is Ready for collection at ${shopName}!`
        } else if (nextStatus === 'AwaitingCustomer' && nextStatus !== prevStatus) {
          prefKey = 'awaitingCustomer'
          eventKey = `status_${docId || jobId}_AwaitingCustomer_${targetJob?.AwaitingCustomer || timestamp}`
          title = `Reply Needed: ${jobName}`
          text = `${shopName} updated ${jobName} to Awaiting Customer — please check your messages or quote.`
        } else {
          return Promise.resolve({ skipped: true, reason: 'status_not_subscribed' })
        }

        if (markEventIdSeen(targetJob, '_notifiedStatusEventIds', eventKey, 50)) {
          return Promise.resolve({ skipped: true, reason: 'already_notified' })
        }

        const notification = {
          id: 'notif_' + eventKey,
          type: notifType,
          prefKey,
          status: nextStatus,
          title,
          jobId: targetJob?.id || jobId || docId,
          docId: docId || targetJob?.sharing?.docId || '',
          jobName,
          senderName: shopName,
          text,
          writerPublicKey,
          tag: `bikefix_${eventKey}`,
          timestamp,
          read: false
        }

        return recordAndDispatch(notification, { includeInAppAdapter: false }).then((res) => {
          core.emitChange('job_status_notification', { notification })
          return res
        })
      }
    }
  }

  _getNotificationConstructor() {
    if (typeof window !== 'undefined' && typeof window.Notification === 'function') {
      return window.Notification
    }
    if (typeof Notification === 'function') {
      return Notification
    }
    return null
  }

  getBrowserNotificationPermission() {
    const NotificationCtor = this._getNotificationConstructor()
    if (!NotificationCtor) return 'unsupported'
    return NotificationCtor.permission || 'default'
  }

  areBrowserNotificationsEnabled() {
    return this.getBrowserNotificationPermission() === 'granted'
  }

  async requestBrowserNotificationPermission() {
    const NotificationCtor = this._getNotificationConstructor()
    if (!NotificationCtor || typeof NotificationCtor.requestPermission !== 'function') {
      return this.getBrowserNotificationPermission()
    }
    try {
      const result = await NotificationCtor.requestPermission()
      const next = result || NotificationCtor.permission || 'default'
      this.emitChange('notification_permission', { permission: next })
      return next
    } catch {
      return this.getBrowserNotificationPermission()
    }
  }

  getNotificationPreferences() {
    const defaults = { ...DEFAULT_NOTIFICATION_PREFS }
    const statePrefs = this.state?.allPreferences?.notificationPrefs
    if (statePrefs && typeof statePrefs === 'object') {
      return {
        ready: statePrefs.ready !== false,
        awaitingCustomer: statePrefs.awaitingCustomer !== false,
        messages: statePrefs.messages !== false,
        bookingUpdates: statePrefs.bookingUpdates !== false
      }
    }
    if (typeof localStorage === 'undefined') return defaults
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.NOTIFICATION_PREFS)
      if (!raw) return defaults
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return defaults
      return {
        ready: parsed.ready !== false,
        awaitingCustomer: parsed.awaitingCustomer !== false,
        messages: parsed.messages !== false,
        bookingUpdates: parsed.bookingUpdates !== false
      }
    } catch {
      return defaults
    }
  }

  setNotificationPreferences(partial = {}) {
    const current = this.getNotificationPreferences()
    const next = {
      ready: partial.ready !== undefined ? Boolean(partial.ready) : current.ready,
      awaitingCustomer:
        partial.awaitingCustomer !== undefined
          ? Boolean(partial.awaitingCustomer)
          : current.awaitingCustomer,
      messages: partial.messages !== undefined ? Boolean(partial.messages) : current.messages,
      bookingUpdates:
        partial.bookingUpdates !== undefined
          ? Boolean(partial.bookingUpdates)
          : current.bookingUpdates
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.NOTIFICATION_PREFS, JSON.stringify(next))
      } catch {
        // ignore storage errors
      }
    }
    if (!this.state) this.state = createInitialState()
    if (!this.state.allPreferences || typeof this.state.allPreferences !== 'object') {
      this.state.allPreferences = {
        sortOrder: 'manual',
        sortReverse: false,
        showStreak: false,
        showCount: true,
        showDuration: false,
        description: ''
      }
    }
    this.state.allPreferences.notificationPrefs = { ...next, updatedAt: Date.now() }
    this.state.updatedAt = Date.now()
    this.saveState()
  this.emitChange('notification_preferences', { preferences: next })
    return next
  }

  _defaultFeatureOptionStore() {
    const syncScopes = {}
    Object.keys(DEFAULT_FEATURE_OPTIONS).forEach((k) => {
      syncScopes[k] = 'local'
    })
    return {
      values: { ...DEFAULT_FEATURE_OPTIONS },
      syncScopes,
      keyUpdatedAt: {},
      updatedAt: 0
    }
  }

  _normalizeFeatureOptionStore(raw) {
    const base = this._defaultFeatureOptionStore()
    if (!raw || typeof raw !== 'object') return base
    const srcValues = raw.values && typeof raw.values === 'object' ? raw.values : raw
    const srcScopes = raw.syncScopes && typeof raw.syncScopes === 'object' ? raw.syncScopes : {}
    const srcTimestamps =
      raw.keyUpdatedAt && typeof raw.keyUpdatedAt === 'object' ? raw.keyUpdatedAt : {}
    Object.keys(DEFAULT_FEATURE_OPTIONS).forEach((k) => {
      if (srcValues[k] !== undefined) base.values[k] = Boolean(srcValues[k])
      base.syncScopes[k] = srcScopes[k] === 'sync' ? 'sync' : 'local'
      if (Number(srcTimestamps[k]) > 0) base.keyUpdatedAt[k] = Number(srcTimestamps[k])
    })
    base.updatedAt = Number(raw.updatedAt) || 0
    return base
  }

  _readFeatureOptionStore() {
    const stateOpts = this.state?.allPreferences?.featureOptions
    if (stateOpts && typeof stateOpts === 'object') {
      return this._normalizeFeatureOptionStore(stateOpts)
    }
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.FEATURE_OPTIONS)
        if (raw) {
          return this._normalizeFeatureOptionStore(JSON.parse(raw))
        }
      } catch {
        // ignore storage parse error
      }
    }
    return this._defaultFeatureOptionStore()
  }

  _serializeFeatureOptionsForSync() {
    const store = this._readFeatureOptionStore()
    const synced = { syncScopes: {}, keyUpdatedAt: {}, updatedAt: 0 }
    let hasAnySynced = false
    Object.keys(DEFAULT_FEATURE_OPTIONS).forEach((k) => {
      if (store.syncScopes[k] === 'sync') {
        hasAnySynced = true
        synced[k] = Boolean(store.values[k])
        synced.syncScopes[k] = 'sync'
        synced.keyUpdatedAt[k] = store.keyUpdatedAt[k] || store.updatedAt || Date.now()
        if (synced.keyUpdatedAt[k] > synced.updatedAt) {
          synced.updatedAt = synced.keyUpdatedAt[k]
        }
      }
    })
    return hasAnySynced ? synced : undefined
  }

  _persistFeatureOptionStore(store) {
    const normalized = this._normalizeFeatureOptionStore(store)
    const flatStorage = {
      ...normalized.values,
      syncScopes: normalized.syncScopes,
      keyUpdatedAt: normalized.keyUpdatedAt,
      updatedAt: normalized.updatedAt
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.FEATURE_OPTIONS, JSON.stringify(flatStorage))
      } catch {
        // ignore storage errors
      }
    }
    if (!this.state) this.state = createInitialState()
    if (!this.state.allPreferences || typeof this.state.allPreferences !== 'object') {
      this.state.allPreferences = {
        sortOrder: 'manual',
        sortReverse: false,
        showStreak: false,
        showCount: true,
        showDuration: false,
        description: ''
      }
    }
    const hasCustomFeatureOpts =
      normalized.updatedAt > 0 ||
      Object.values(normalized.syncScopes).includes('sync') ||
      Object.values(normalized.values).some(Boolean)
    if (hasCustomFeatureOpts) {
      this.state.allPreferences.featureOptions = flatStorage
    } else if (this.state.allPreferences.featureOptions) {
      delete this.state.allPreferences.featureOptions
    }
    return normalized
  }

  getFeatureOptions() {
    return { ...this._readFeatureOptionStore().values }
  }

  getFeatureOptionSyncScopes() {
    return { ...this._readFeatureOptionStore().syncScopes }
  }

  isFeatureEnabled(key) {
    if (!key) return false
    return Boolean(this.getFeatureOptions()[key])
  }

  setFeatureOptionSync(key, scope = 'local') {
    if (!Object.prototype.hasOwnProperty.call(DEFAULT_FEATURE_OPTIONS, key)) return null
    return this.setFeatureOptions({}, { [key]: scope === 'sync' ? 'sync' : 'local' })
  }

  setFeatureOptions(partialValues = {}, partialSyncScopes = {}) {
    const store = this._readFeatureOptionStore()
    const now = Date.now()
    Object.keys(DEFAULT_FEATURE_OPTIONS).forEach((k) => {
      if (partialValues && partialValues[k] !== undefined) {
        store.values[k] = Boolean(partialValues[k])
        store.keyUpdatedAt[k] = now
      }
      if (partialSyncScopes && partialSyncScopes[k] !== undefined) {
        store.syncScopes[k] = partialSyncScopes[k] === 'sync' ? 'sync' : 'local'
        store.keyUpdatedAt[k] = now
      }
    })
    store.updatedAt = now
    const saved = this._persistFeatureOptionStore(store)
    this.state.updatedAt = now
    this.saveState()
    this.emitChange('feature_options', { options: saved.values, syncScopes: saved.syncScopes })
    return { ...saved.values }
  }

  registerNotificationAdapter(name, handlerOrAdapter) {
    return this.NotificationService.registerAdapter(name, handlerOrAdapter)
  }

  unregisterNotificationAdapter(name) {
    return this.NotificationService.unregisterAdapter(name)
  }

  hasRole() {
    return Boolean(this.state && normalizeRole(this.state.role))
  }

  isWorkshopStaffRole(roleOverride) {
    const role = normalizeRole(roleOverride !== undefined ? roleOverride : this.state?.role)
    return role === 'shop'
  }

  getLastShopStatusTab() {
    const validTabs = [
      'PendingApproval',
      'Booked',
      'ToDo',
      'AwaitingCustomer',
      'AwaitingParts',
      'Ready',
      'Collected'
    ]
    let saved = ''
    if (typeof localStorage !== 'undefined') {
      try {
        saved = String(localStorage.getItem(STORAGE_KEYS.LAST_STATUS_TAB) || '').trim()
      } catch {
        // ignore
      }
    }
    if (saved && saved !== 'PendingApproval') {
      saved = normalizeJobStatus(saved) || saved
    }
    const candidate = validTabs.includes(saved) ? saved : 'Booked'
    if (candidate === 'PendingApproval') {
      const instantOn = Boolean(this.getInstantBookingPolicy?.()?.enabled)
      const hasPending = (this.state?.jobs || []).some(
        (job) => job && job.booking && !job.booking.selfBooked && job.booking.status === 'pending'
      )
      if (instantOn && !hasPending) return 'Booked'
    }
    return candidate
  }

  setLastShopStatusTab(status) {
    const validTabs = [
      'PendingApproval',
      'Booked',
      'ToDo',
      'AwaitingCustomer',
      'AwaitingParts',
      'Ready',
      'Collected'
    ]
    const rawClean = String(status || '').trim()
    const clean =
      rawClean && rawClean !== 'PendingApproval'
        ? normalizeJobStatus(rawClean) || rawClean
        : rawClean
    if (!validTabs.includes(clean)) return this.getLastShopStatusTab()
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.LAST_STATUS_TAB, clean)
      } catch {
        // ignore
      }
    }
    return clean
  }

  getActiveShopId() {
    if (this.state && this.state.profile && this.state.profile.shopId) {
      return this.state.profile.shopId
    }
    const profileShopName = String(this.state?.profile?.shopName || '').trim()
    if (profileShopName && this.isWorkshopStaffRole()) {
      return slugifyShopId(profileShopName)
    }
    const shopName =
      (this.state &&
        this.state.profile &&
        (this.state.profile.shopName || this.state.profile.displayName)) ||
      ''
    if (shopName && this.state?.role === 'shop') {
      return slugifyShopId(shopName)
    }
    if (this.state && Array.isArray(this.state.jobs)) {
      const jobWithShop = this.state.jobs.find((j) => j && j.shopId)
      if (jobWithShop) return jobWithShop.shopId
    }
    if (this.state && Array.isArray(this.state.parts)) {
      const partWithShop = this.state.parts.find((p) => p && p.shopId)
      if (partWithShop) return partWithShop.shopId
    }
    if (this.state && Array.isArray(this.state.shopPages)) {
      const pageWithShop = this.state.shopPages.find((p) => p && p.shopId)
      if (pageWithShop) return pageWithShop.shopId
    }
    return slugifyShopId(this.CLIENT_ID || 'default_shop')
  }

  getStaffNames(role) {
    const profile = this.state?.profile || {}
    if (role === 'shop') {
      const owner = String(profile.ownerName || '').trim()
      return owner ? [owner] : []
    }
    if (role !== 'mechanic' && role !== 'receptionist') return []
    return [...normalizeStaffNames(profile.staffNames)[role]]
  }

  addStaffName(role, name) {
    if (role !== 'mechanic' && role !== 'receptionist') return []
    const clean = String(name || '').trim()
    if (!clean || isBlankOrGenericDisplayName(clean)) return this.getStaffNames(role)
    if (!this.state) this.state = createInitialState()
    if (!this.state.profile) this.state.profile = createInitialState().profile
    const prevStaff = normalizeStaffNames(this.state.profile.staffNames)
    const nextStaff = mergeStaffNames(prevStaff, { [role]: [clean] })
    const changed = JSON.stringify(prevStaff) !== JSON.stringify(nextStaff)
    this.state.profile.staffNames = nextStaff
    if (changed) {
      this.saveState(false)
      this.emitChange('role', { role: this.state.role, profile: this.state.profile })
    }
    return [...nextStaff[role]]
  }

  removeStaffName(role, name) {
    if (role !== 'mechanic' && role !== 'receptionist') return []
    const clean = String(name || '').trim().toLowerCase()
    if (!clean || !this.state?.profile) return this.getStaffNames(role)
    const prevStaff = normalizeStaffNames(this.state.profile.staffNames)
    const nextList = prevStaff[role].filter((n) => n.toLowerCase() !== clean)
    const nextStaff = { ...prevStaff, [role]: nextList }
    if (JSON.stringify(prevStaff) !== JSON.stringify(nextStaff)) {
      this.state.profile.staffNames = nextStaff
      this.saveState(false)
      this.emitChange('role', { role: this.state.role, profile: this.state.profile })
    }
    return [...nextList]
  }

  getNameForRole(rawRole) {
    const role = normalizeRole(rawRole)
    const profile = this.state?.profile || {}
    const roleNames = normalizeRoleNames(profile.roleNames)
    const currentRole = normalizeRole(this.state?.role)
    const currentDisplay = String(profile.displayName || '').trim()
    if (role === 'shop') {
      return (
        roleNames.shop ||
        (currentRole === 'shop' && !isBlankOrGenericDisplayName(currentDisplay)
          ? currentDisplay
          : '') ||
        String(profile.ownerName || '').trim()
      )
    }
    if (role === 'customer') {
      if (roleNames.customer) return roleNames.customer
      if (currentRole === 'customer' && !isBlankOrGenericDisplayName(currentDisplay)) {
        return currentDisplay
      }
    }
    return ''
  }

  setRole(rawRole, profileUpdates = {}) {
    const role = rawRole === null ? null : normalizeRole(rawRole)
    if (rawRole !== null && !role) {
      throw new Error('Role must be "workshop" ("shop"), "rider" ("customer"), or null')
    }
    const prevProfile = { ...(this.state.profile || {}) }
    const prevStaffNames = normalizeStaffNames(prevProfile.staffNames)
    const prevRoleNames = normalizeRoleNames(prevProfile.roleNames)
    this.state.role = role
    const mergedProfile = {
      ...prevProfile,
      ...profileUpdates
    }
    const mergedStaffNames =
      profileUpdates.staffNames !== undefined
        ? mergeStaffNames(prevStaffNames, profileUpdates.staffNames)
        : prevStaffNames
    const mergedRoleNames =
      profileUpdates.roleNames !== undefined
        ? normalizeRoleNames({ ...prevRoleNames, ...profileUpdates.roleNames })
        : { ...prevRoleNames }

    if (mergedProfile.geohash !== undefined) {
      mergedProfile.geohash = normalizeGeohash(mergedProfile.geohash, 8)
    }
    if (role === 'shop') {
      const explicitShopName = String(profileUpdates.shopName ?? prevProfile.shopName ?? '').trim()
      if (explicitShopName) {
        mergedProfile.shopName = explicitShopName
        mergedProfile.shopId =
          profileUpdates.shopId ||
          (profileUpdates.shopName
            ? slugifyShopId(explicitShopName)
            : prevProfile.shopId || slugifyShopId(explicitShopName))
      } else if (profileUpdates.shopId !== undefined) {
        mergedProfile.shopId = profileUpdates.shopId
      }
      if (profileUpdates.ownerName !== undefined) {
        mergedProfile.ownerName = String(profileUpdates.ownerName || '').trim()
      } else if (
        explicitShopName &&
        !String(prevProfile.ownerName || '').trim() &&
        !isBlankOrGenericDisplayName(mergedProfile.displayName)
      ) {
        mergedProfile.ownerName = String(mergedProfile.displayName).trim()
      }
      const cleanShopName = String(mergedProfile.displayName || '').trim()
      if (!isBlankOrGenericDisplayName(cleanShopName)) {
        mergedRoleNames.shop = cleanShopName
      } else if (mergedProfile.ownerName && !mergedRoleNames.shop) {
        mergedRoleNames.shop = mergedProfile.ownerName
      }
    } else if (profileUpdates.shopId !== undefined) {
      mergedProfile.shopId = profileUpdates.shopId
    }
    if (mergedProfile.ownerName === undefined) {
      mergedProfile.ownerName = String(prevProfile.ownerName || '').trim()
    }
    if (role === 'customer') {
      const cleanName = String(mergedProfile.displayName || '').trim()
      if (!isBlankOrGenericDisplayName(cleanName)) {
        mergedRoleNames.customer = cleanName
      }
    }
    mergedProfile.staffNames = mergedStaffNames
    mergedProfile.roleNames = mergedRoleNames
    this.state.profile = mergedProfile
    this.recordUpdateEvent({
      type: 'role_update',
      role,
      profile: this.state.profile
    })
    // Role and displayName are strictly device-local; only trigger remote sync if a shared shop profile field or staff directory actually changed
    const syncedProfileFields = [
      'shopName',
      'shopId',
      'ownerName',
      'phone',
      'email',
      'openingHours',
      'geohash',
      'businessAddress',
      'vatNumber',
      'paymentTerms',
      'bookingEncryptionPublicKey',
      'bookingEncryptionPrivateKeyJwk'
    ]
    const staffDirectoryChanged =
      JSON.stringify(prevStaffNames) !== JSON.stringify(mergedStaffNames)
    const sharedProfileChanged =
      role !== null &&
      (staffDirectoryChanged ||
        syncedProfileFields.some((k) => (prevProfile[k] || '') !== (mergedProfile[k] || '')))
    this.saveState(!sharedProfileChanged)
    this.emitChange('role', { role, profile: this.state.profile })
    return this.state
  }

  // Role-based job filtering for /jobs:
  // - 'shop' (Workshop): full list of all workshop jobs (filtered by top-bar status tabs)
  // - 'customer' (Rider): ONLY their own jobs (no shop queues/lists)
  getVisibleJobsForRole(roleOverride) {
    const role = normalizeRole(roleOverride || (this.state && this.state.role) || null)
    const allJobs = (this.state && this.state.jobs) || []
    if (role === 'shop') {
      return [...allJobs]
    }
    if (role === 'customer') {
      const custName = (this.state?.profile?.displayName || '').trim().toLowerCase()
      const myBikeIds = new Set((this.state?.bikes || []).map((b) => b.id))
      return allJobs.filter((job) => {
        if (!job) return false
        if (job.createdByRole === 'customer') return true
        if (job.sharing && job.sharing.enabled) return true
        if (job.bike && myBikeIds.has(job.bike)) return true
        if (
          custName &&
          !isBlankOrGenericDisplayName(custName) &&
          job.customer?.name &&
          job.customer.name.trim().toLowerCase() === custName
        ) {
          return true
        }
        // Fallback: if created locally on this rider device without a shop tag
        if (normalizeRole(job.createdByRole) !== 'shop') {
          return true
        }
        return false
      })
    }
    return []
  }

  getReceptionistInShopSummary() {
    const visibleJobs = (this.state?.jobs || []).filter((job) => {
      const st = getStatus(job)
      return st !== 'Collected' && st !== 'filed'
    })
    const inShopJobs = []
    let pendingApproval = 0
    const counts = {
      totalInShop: 0,
      pendingApproval: 0,
      Ready: 0,
      AwaitingCustomer: 0,
      AwaitingParts: 0,
      ToDo: 0,
      Booked: 0
    }
    visibleJobs.forEach((job) => {
      if (job && job.booking && !job.booking.selfBooked && job.booking.status === 'pending') {
        pendingApproval++
        return
      }
      inShopJobs.push(job)
      const st = getStatus(job)
      if (counts[st] !== undefined) {
        counts[st]++
      }
    })
    counts.totalInShop = inShopJobs.length
    counts.pendingApproval = pendingApproval
    return {
      ...counts,
      finishedReadyCount: counts.Ready,
      jobs: inShopJobs
    }
  }

  pruneUpdateLog(maxAgeMs = 24 * 60 * 60 * 1000) {
    if (!this.state) return []
    if (!Array.isArray(this.state.updateLog)) this.state.updateLog = []
    const cutoff = Date.now() - maxAgeMs
    this.state.updateLog = this.state.updateLog.filter(
      (evt) => evt && typeof evt.timestamp === 'number' && evt.timestamp >= cutoff
    )
    return this.state.updateLog
  }

  recordUpdateEvent(eventData, { skipPrune = false } = {}) {
    if (!this.state) return null
    if (!Array.isArray(this.state.updateLog)) this.state.updateLog = []
    if (!skipPrune) {
      this.pruneUpdateLog()
    }

    const rawNow = Date.now()
    const eventDataTs =
      Number(
        eventData?.habitData?.updatedAt ||
          eventData?.partData?.updatedAt ||
          eventData?.bikeData?.updatedAt ||
          eventData?.customerData?.updatedAt ||
          0
      ) || 0
    const now = eventDataTs > rawNow ? eventDataTs : rawNow
    const evt = {
      id: 'evt_' + Math.random().toString(36).substring(2, 9) + '_' + now,
      timestamp: now,
      ...(eventData || {})
    }

    // Coalesce repeated local habit_upsert snapshots for the same job so updateLog stays compact.
    if (evt.type === 'habit_upsert' && evt.habitId) {
      this.state.updateLog = this.state.updateLog.filter(
        (existing) =>
          !(existing && existing.type === 'habit_upsert' && existing.habitId === evt.habitId)
      )
    }

    let isDuplicate = false
    for (let i = this.state.updateLog.length - 1; i >= 0; i--) {
      const existing = this.state.updateLog[i]
      if (!existing) continue
      if (evt.timestamp - existing.timestamp >= 500) break
      if (
        existing.type === evt.type &&
        existing.habitId === evt.habitId &&
        existing.bikeId === evt.bikeId &&
        existing.customerId === evt.customerId &&
        existing.partId === evt.partId &&
        existing.dateKey === evt.dateKey &&
        existing.count === evt.count &&
        Math.abs(existing.timestamp - evt.timestamp) < 500
      ) {
        if (
          evt.type === 'part_upsert' ||
          evt.type === 'bike_upsert' ||
          evt.type === 'customer_upsert'
        ) {
          this.state.updateLog[i] = evt
        }
        isDuplicate = true
        break
      }
    }

    if (!isDuplicate) {
      this.state.updateLog.push(evt)
    }
    return evt
  }

  // --- PARTS CATALOGUE (UNIQUE PER BIKE SHOP OWNER) & LABOUR / PARTS ON JOBS ---
  addJobLabour(jobId, { title = 'Workshop Labour', hours = 1, rate = 40, price } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    if (!Array.isArray(job.services)) job.services = []

    const qty = Number(hours) > 0 ? Number(hours) : 1
    const unitRate = price !== undefined ? Number(price) : Number(rate) || 0

    const labourEntry = {
      id: 'lab_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      type: 'labour',
      title: title.trim() || 'Workshop Labour',
      itemPrice: 0,
      labourPrice: unitRate,
      price: unitRate,
      num: qty
    }

    job.services.push(labourEntry)
    return this.saveHabit(job).then(() => labourEntry)
  }

  addJobPart(
    jobId,
    {
      partId = '',
      title = '',
      itemPrice,
      labourPrice,
      cost,
      num = 1,
      includeFittingLabour = true
    } = {}
  ) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    if (!Array.isArray(job.services)) job.services = []

    const cataloguePart = partId ? this.getPart(partId) : null
    const resolvedTitle =
      (title || '').trim() ||
      (cataloguePart ? cataloguePart.title : '') ||
      'Replacement Part'
    const resolvedItemPrice =
      itemPrice !== undefined && itemPrice !== ''
        ? Number(itemPrice)
        : cataloguePart
          ? Number(cataloguePart.itemPrice ?? cataloguePart.price ?? 0)
          : 0
    const resolvedLabourPrice = includeFittingLabour
      ? labourPrice !== undefined && labourPrice !== ''
        ? Number(labourPrice)
        : cataloguePart
          ? Number(cataloguePart.labourPrice ?? 0)
          : 0
      : 0
    const qty = Number(num) > 0 ? Number(num) : 1
    const resolvedPartId = cataloguePart ? cataloguePart.id : partId
    const privateCost = Number(cost)
    const hasPrivateCost =
      this.isWorkshopStaffRole() &&
      cost !== undefined &&
      cost !== '' &&
      Number.isFinite(privateCost) &&
      privateCost >= 0

    if (
      resolvedPartId &&
      !(title || '').trim() &&
      itemPrice === undefined &&
      labourPrice === undefined
    ) {
      const existing = job.services.find(
        (s) => s && s.type !== 'labour' && s.partId === resolvedPartId
      )
      if (existing) {
        existing.num = (Number(existing.num) > 0 ? Number(existing.num) : 1) + qty
        return this.saveHabit(job).then(() => existing)
      }
    }

    const resolvedDescription =
      (cataloguePart && (cataloguePart.jobDescription || cataloguePart.content)) || ''
    const partEntry = {
      id: 'prt_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      type: 'part',
      partId: resolvedPartId,
      title: resolvedTitle,
      ...(resolvedDescription ? { description: resolvedDescription } : {}),
      itemPrice: resolvedItemPrice,
      labourPrice: resolvedLabourPrice,
      ...(hasPrivateCost ? { cost: privateCost } : {}),
      price: resolvedItemPrice + resolvedLabourPrice,
      num: qty
    }

    job.services.push(partEntry)
    return this.saveHabit(job).then(() => partEntry)
  }

  decrementJobPart(jobId, partId, step = 1) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job) || !partId) return Promise.resolve(null)
    if (!Array.isArray(job.services)) return Promise.resolve(null)

    let idx = -1
    for (let i = job.services.length - 1; i >= 0; i -= 1) {
      const s = job.services[i]
      if (s && s.type !== 'labour' && s.partId === partId) {
        idx = i
        break
      }
    }
    if (idx < 0) return Promise.resolve(null)

    const entry = job.services[idx]
    const currentQty = Number(entry.num) > 0 ? Number(entry.num) : 1
    const dec = Number(step) > 0 ? Number(step) : 1
    if (currentQty > dec) {
      entry.num = currentQty - dec
    } else {
      job.services.splice(idx, 1)
    }
    return this.saveHabit(job).then(() => job)
  }

  // --- AWAITING PARTS (parts the workshop is waiting on, separate from billable services) ---
  _normalizeAwaitingPartEntry(entry = {}) {
    if (!entry || typeof entry !== 'object') return null
    const title = String(entry.title || '').trim()
    if (!title) return null
    const partId = String(entry.partId || '').trim()
    const rawNum = Number(entry.num)
    const num = Number.isFinite(rawNum) && rawNum > 0 ? Math.min(999, Math.floor(rawNum)) : 1
    const status = normalizeAwaitingPartStatus(entry.status)
    const addedAt = Number(entry.addedAt) > 0 ? Number(entry.addedAt) : Date.now()
    return {
      ...(partId ? { partId } : {}),
      title,
      num,
      status,
      addedAt
    }
  }

  getJobAwaitingParts(jobOrId) {
    const job =
      typeof jobOrId === 'string'
        ? (this.state.jobs || []).find((h) => h.id === jobOrId)
        : jobOrId
    if (!job || !Array.isArray(job.awaitingParts)) return []
    return job.awaitingParts.map((p) => this._normalizeAwaitingPartEntry(p)).filter(Boolean)
  }

  addJobAwaitingPart(jobId, part = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    const entry = this._normalizeAwaitingPartEntry(part)
    if (!entry) return Promise.resolve(null)
    if (!Array.isArray(job.awaitingParts)) job.awaitingParts = []
    const normalizedTitle = entry.title.toLowerCase()
    const existing = job.awaitingParts.find((p) => {
      if (!p || typeof p !== 'object') return false
      if (String(p.title || '').trim().toLowerCase() === normalizedTitle) return true
      return Boolean(entry.partId) && String(p.partId || '') === entry.partId
    })
    if (existing) {
      const current = Number(existing.num) > 0 ? Number(existing.num) : 1
      existing.num = Math.min(999, current + entry.num)
      existing.title = entry.title
      if (entry.partId) existing.partId = entry.partId
    } else {
      job.awaitingParts.push(entry)
    }
    return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
  }

  removeJobAwaitingPart(jobId, partKey) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    if (!Array.isArray(job.awaitingParts)) return Promise.resolve([])
    const key = String(partKey || '').trim()
    if (!key) return Promise.resolve(this.getJobAwaitingParts(job))
    const matchesKey = (p) => {
      if (!p || typeof p !== 'object') return false
      const entryKey = p.partId
        ? `id:${String(p.partId)}`
        : `title:${String(p.title || '').trim().toLowerCase()}`
      return entryKey === key
    }
    const next = job.awaitingParts.filter((p) => !matchesKey(p))
    if (next.length === job.awaitingParts.length) return Promise.resolve(this.getJobAwaitingParts(job))
    if (next.length > 0) job.awaitingParts = next
    else delete job.awaitingParts
    return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
  }

  setJobAwaitingPartStatus(jobId, partKey, status) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    if (!Array.isArray(job.awaitingParts)) return Promise.resolve([])
    const key = String(partKey || '').trim()
    const nextStatus = normalizeAwaitingPartStatus(status)
    const idx = job.awaitingParts.findIndex((p) => {
      if (!p || typeof p !== 'object') return false
      const entryKey = p.partId
        ? `id:${String(p.partId)}`
        : `title:${String(p.title || '').trim().toLowerCase()}`
      return key ? entryKey === key : false
    })
    if (idx < 0) return Promise.resolve(this.getJobAwaitingParts(job))
    const entry = this._normalizeAwaitingPartEntry(job.awaitingParts[idx])
    if (!entry) return Promise.resolve(this.getJobAwaitingParts(job))

    if (nextStatus !== 'arrived') {
      job.awaitingParts[idx] = { ...entry, status: nextStatus }
      return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
    }

    // Arrived is transient: note it in the chat, make sure the part is back in
    // the normal Parts & Labour list, then remove it from the waiting list.
    if (!Array.isArray(job.services)) job.services = []
    const normalizedTitle = entry.title.toLowerCase()
    const hasService = job.services.some(
      (s) =>
        s &&
        s.type !== 'labour' &&
        ((entry.partId && s.partId === entry.partId) ||
          String(s.title || '').trim().toLowerCase() === normalizedTitle)
    )
    if (!hasService) {
      const cataloguePart = entry.partId ? this.getPart(entry.partId) : null
      const itemPrice = Number(cataloguePart?.itemPrice) || 0
      const labourPrice = Number(cataloguePart?.labourPrice) || 0
      const unitPrice =
        Number(cataloguePart?.price) > 0
          ? Number(cataloguePart.price)
          : itemPrice + labourPrice
      job.services.push({
        id: 'prt_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
        type: 'part',
        ...(entry.partId ? { partId: entry.partId } : {}),
        title: entry.title,
        itemPrice,
        labourPrice,
        price: unitPrice,
        num: entry.num
      })
    }

    const remaining = job.awaitingParts.filter((_, i) => i !== idx)
    if (remaining.length > 0) job.awaitingParts = remaining
    else delete job.awaitingParts

    this.postConversationMessage(
      job,
      `Arrived: ${entry.title}${entry.num > 1 ? ` \u00d7${entry.num}` : ''}.`,
      { senderName: 'Workshop' }
    )

    // When the last awaited part arrives, move the job back to the status it was in before.
    if (!job.awaitingParts && getStatus(job) === 'AwaitingParts') {
      const prevStatus = STATUSES.reduce((best, st) => {
        if (st === 'AwaitingParts') return best
        const h = job[st]
        if (h && (!best || String(h) >= String(job[best]))) return st
        return best
      }, null)
      const returnStatus =
        prevStatus && STATUSES.includes(prevStatus) && prevStatus !== 'AwaitingParts'
          ? prevStatus
          : 'Booked'
      const currentMaxHash = STATUSES.reduce((maxH, st) => {
        if (job[st] && job[st] >= maxH) return job[st]
        return maxH
      }, '')
      let nextHash = hashNow()
      if (currentMaxHash && nextHash <= currentMaxHash) {
        nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
      }
      job[returnStatus] = nextHash
      job.status = returnStatus
      job.updatedAt = Math.max(Date.now(), Number(job.updatedAt || 0) + 1)
      const statusLabel =
        {
          Booked: 'Booked',
          ToDo: 'To-Do',
          AwaitingCustomer: 'Awaiting Customer',
          AwaitingParts: 'Awaiting Parts',
          Ready: 'Ready',
          Collected: 'Collected',
          filed: 'Filed'
        }[returnStatus] || returnStatus
      this.postConversationMessage(
        job,
        `All awaited parts have arrived. Job moved back to ${statusLabel}.`,
        { senderName: 'Workshop' }
      )
    }

    return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
  }

  _normalizeBikeHistoryEntry(entry = {}) {
    if (!entry || typeof entry !== 'object') return null
    const id =
      String(entry.id || '').trim() ||
      'bh_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6)
    const shop = String(entry.shop || entry.signOff?.shopName || '').trim()
    const shopId = String(entry.shopId || entry.signOff?.shopId || '').trim()
    const invoiceNumber = String(
      entry.invoiceNumber || entry.signOff?.invoiceNumber || ''
    ).trim()
    return {
      id,
      date: String(entry.date || '').trim() || this.getTodayKey(),
      title: String(entry.title || '').trim() || 'Service / Maintenance',
      notes: String(entry.notes || '').trim(),
      cost: entry.cost !== undefined && entry.cost !== '' ? Number(entry.cost) : '',
      shop,
      ...(shopId ? { shopId } : {}),
      jobId: String(entry.jobId || '').trim(),
      ...(invoiceNumber ? { invoiceNumber } : {}),
      addedBy: String(entry.addedBy || '').trim(),
      ...(entry.status ? { status: String(entry.status).trim() } : {}),
      ...(entry.signedOff ? { signedOff: true } : {}),
      ...(entry.signOff && typeof entry.signOff === 'object'
        ? { signOff: { ...entry.signOff } }
        : {}),
      timestamp: Number(entry.timestamp) || Date.now()
    }
  }

  // --- REUSABLE BIKES & BIKE HISTORY API ---
  _serializeBike(bike) {
    if (!bike) return null
    const id = bike.id || 'bike_' + Date.now().toString(36)
    const make = (bike.make || '').trim()
    const model = (bike.model || '').trim()
    const bikeName = String(bike.name || bike.bikeName || '').trim()
    const bikeYear = String(bike.year || bike.bikeYear || '').trim()
    const bikeType = String(bike.bikeType || bike.type || '').trim()
    const color = bike.color || this.getDefaultColorForId(id)
    const phone = (bike.phone || bike.customer?.phone || '').trim()
    const customer = {
      name: bike.customer?.name || '',
      phone,
      email: bike.customer?.email || ''
    }
    return {
      id,
      make,
      model,
      displayName: bike.displayName || bikeName || `${make} ${model}`.trim() || 'Bike',
      ...(bikeName ? { name: bikeName } : {}),
      ...(bikeYear ? { year: bikeYear } : {}),
      ...(bikeType ? { bikeType } : {}),
      color,
      color2: bike.color2 || '',
      frameNumber: bike.frameNumber || '',
      phone,
      notes: bike.notes || '',
      ...(bike.customerId ? { customerId: bike.customerId } : {}),
      customer,
      files: Array.isArray(bike.files) ? bike.files : [],
      history: Array.isArray(bike.history)
        ? bike.history.map((entry) => this._normalizeBikeHistoryEntry(entry)).filter(Boolean)
        : [],
      reminders: Array.isArray(bike.reminders)
        ? bike.reminders.map((r) => this._normalizeBikeReminder(r)).filter(Boolean)
        : [],
      createdAt: bike.createdAt || this.getTodayKey(),
      updatedAt: bike.updatedAt || Date.now()
    }
  }

  _addDaysToDateKey(dateKey, days) {
    const clean = String(dateKey || this.getTodayKey()).trim()
    const baseMs = Date.parse(`${clean}T12:00:00Z`)
    const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now()
    const offsetDays = Math.max(1, Number(days || 14) || 14)
    const dt = new Date(safeBase + offsetDays * 86400000)
    return dt.toISOString().slice(0, 10)
  }

  _normalizeBikeReminder(rem) {
    if (!rem || typeof rem !== 'object') return null
    const title = String(rem.title || '').trim()
    if (!title) return null
    const intervalDays = Math.max(1, Math.min(3650, Math.round(Number(rem.intervalDays || 30) || 30)))
    const lastDoneDate = String(rem.lastDoneDate || this.getTodayKey()).trim()
    const nextDueDate = String(
      rem.nextDueDate || this._addDaysToDateKey(lastDoneDate, intervalDays)
    ).trim()
    return {
      id:
        String(rem.id || '').trim() ||
        'rem_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      title,
      intervalDays,
      lastDoneDate,
      nextDueDate,
      notes: String(rem.notes || '').trim(),
      addedBy: String(rem.addedBy || '').trim(),
      updatedAt: Number(rem.updatedAt) || Date.now()
    }
  }

  async saveBikeReminder(bikeId, reminder = {}) {
    const bike = this.getBike(bikeId)
    if (!bike) return null
    const normalized = this._normalizeBikeReminder(reminder)
    if (!normalized) return null
    if (!Array.isArray(bike.reminders)) bike.reminders = []
    const idx = bike.reminders.findIndex((r) => r && r.id === normalized.id)
    if (idx >= 0) bike.reminders[idx] = normalized
    else bike.reminders.unshift(normalized)
    bike.updatedAt = Date.now()
    return await this.saveBike(bike)
  }

  async completeBikeReminder(bikeId, reminderId, { logToHistory = true } = {}) {
    const bike = this.getBike(bikeId)
    if (!bike || !Array.isArray(bike.reminders)) return null
    const idx = bike.reminders.findIndex((r) => r && r.id === reminderId)
    if (idx < 0) return null
    const today = this.getTodayKey()
    const existing = bike.reminders[idx]
    const intervalDays = Math.max(1, Number(existing.intervalDays || 30) || 30)
    bike.reminders[idx] = {
      ...existing,
      lastDoneDate: today,
      nextDueDate: this._addDaysToDateKey(today, intervalDays),
      updatedAt: Date.now()
    }
    if (logToHistory) {
      await this.addBikeHistoryEntry(bikeId, {
        date: today,
        title: existing.title,
        notes: existing.notes || `Maintenance reminder completed (every ${intervalDays}d)`,
        addedBy: this.state?.profile?.displayName || 'Owner'
      })
      return this.getBike(bikeId)
    }
    bike.updatedAt = Date.now()
    return await this.saveBike(bike)
  }

  async deleteBikeReminder(bikeId, reminderId) {
    const bike = this.getBike(bikeId)
    if (!bike || !Array.isArray(bike.reminders)) return null
    bike.reminders = bike.reminders.filter((r) => r && r.id !== reminderId)
    bike.updatedAt = Date.now()
    return await this.saveBike(bike)
  }

  getDueBikeReminders(asOfDate = this.getTodayKey()) {
    const bikes = Array.isArray(this.state?.bikes) ? this.state.bikes : []
    const asOfMs = Date.parse(`${asOfDate}T12:00:00Z`) || Date.now()
    const dueList = []
    bikes.forEach((bike) => {
      if (!bike || !Array.isArray(bike.reminders)) return
      bike.reminders.forEach((r) => {
        if (!r || !r.nextDueDate) return
        if (r.nextDueDate <= asOfDate) {
          const dueMs = Date.parse(`${r.nextDueDate}T12:00:00Z`) || asOfMs
          const daysOverdue = Math.max(0, Math.round((asOfMs - dueMs) / 86400000))
          dueList.push({
            bike,
            reminder: r,
            daysOverdue,
            isDueToday: daysOverdue === 0
          })
        }
      })
    })
    return dueList.sort((a, b) => b.daysOverdue - a.daysOverdue)
  }

  getBikeConsumablesRecall(bikeId, excludeJobId = '') {
    if (!bikeId) return []
    const jobs = this.getJobsForBike(bikeId).filter((j) => j && j.id !== excludeJobId)
    const items = []
    const seen = new Set()
    jobs.forEach((j) => {
      const dateStr = j.createdAt || ''
      ;(j.services || []).forEach((s) => {
        const title = String(s?.title || '').trim()
        if (!title) return
        const key = `${title.toLowerCase()}|${s.type || ''}`
        if (seen.has(key)) return
        seen.add(key)
        items.push({ title, type: s.type || 'part', date: dateStr })
      })
    })
    return items.slice(0, 8)
  }

  getWorkshopQueueLoad() {
    const jobs = Array.isArray(this.state?.jobs) ? this.state.jobs : []
    const todoCount = jobs.filter((j) => j && getStatus(j) === 'ToDo').length
    const level = todoCount >= 5 ? 'busy' : todoCount >= 2 ? 'moderate' : 'light'
    const label =
      level === 'busy'
        ? `Busy Queue (${todoCount} in To-Do)`
        : level === 'moderate'
          ? `Moderate Queue (${todoCount} in To-Do)`
          : `Light Queue (${todoCount} in To-Do)`
    return { todoCount, level, label }
  }

  getDailyDeskSummary(todayKey = this.getTodayKey()) {
    const jobs = Array.isArray(this.state?.jobs) ? this.state.jobs : []
    let checkedInToday = 0
    let readyUnpaid = 0
    let readyPaid = 0
    let collectedToday = 0
    const overdueReady = []
    const now = Date.now()
    const THREE_DAYS_MS = 3 * 86400000

    jobs.forEach((j) => {
      if (!j) return
      const st = getStatus(j)
      if (j.createdAt === todayKey) checkedInToday += 1
      if (st === 'Ready') {
        if (j.invoice?.paid || j.invoice?.status === 'paid') readyPaid += 1
        else readyUnpaid += 1
        const readyTs =
          j.Ready && typeof j.Ready === 'string' && !Number.isNaN(parseInt(j.Ready, 36))
            ? parseInt(j.Ready, 36)
            : Number(j.updatedAt || now)
        const waitMs = now - readyTs
        if (waitMs >= THREE_DAYS_MS || j.loanerTag) {
          overdueReady.push({
            job: j,
            daysWaiting: Math.max(0, Math.floor(waitMs / 86400000)),
            loanerTag: String(j.loanerTag || '').trim()
          })
        }
      } else if (st === 'Collected') {
        const colTs =
          j.Collected && typeof j.Collected === 'string' && !Number.isNaN(parseInt(j.Collected, 36))
            ? parseInt(j.Collected, 36)
            : Number(j.updatedAt || 0)
        if (colTs > 0 && new Date(colTs).toISOString().slice(0, 10) === todayKey) {
          collectedToday += 1
        }
      }
    })
    return { checkedInToday, readyUnpaid, readyPaid, collectedToday, overdueReady }
  }

  getCustomerVisitHistory(job) {
    if (!job || !Array.isArray(this.state?.jobs)) {
      return { totalVisits: 0, lastVisit: null }
    }
    const custId = String(job.customerId || job.customer?.id || '').trim()
    const custPhone = String(job.phone || job.customer?.phone || '')
      .replace(/\s+/g, '')
      .trim()
    const custEmail = String(job.email || job.customer?.email || '')
      .trim()
      .toLowerCase()
    const custName = String(job.customer?.name || '')
      .trim()
      .toLowerCase()
    if (!custId && !custPhone && !custEmail && !custName) {
      return { totalVisits: 0, lastVisit: null }
    }
    const prior = this.state.jobs
      .filter((other) => {
        if (!other || other.id === job.id) return false
        const oId = String(other.customerId || other.customer?.id || '').trim()
        const oPhone = String(other.phone || other.customer?.phone || '')
          .replace(/\s+/g, '')
          .trim()
        const oEmail = String(other.email || other.customer?.email || '')
          .trim()
          .toLowerCase()
        const oName = String(other.customer?.name || '')
          .trim()
          .toLowerCase()
        return Boolean(
          (custId && oId && custId === oId) ||
            (custPhone && oPhone && custPhone === oPhone) ||
            (custEmail && oEmail && custEmail === oEmail) ||
            (custName && oName && custName === oName)
        )
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    const latest = prior[0] || null
    const latestCost = latest
      ? (latest.services || []).reduce((s, srv) => s + +(srv?.price || 0) * +(srv?.num || 1), 0)
      : 0
    return {
      totalVisits: prior.length,
      lastVisit: latest
        ? {
            id: latest.id,
            name: latest.name || 'Service',
            date: latest.createdAt || '',
            cost: latestCost
          }
        : null
    }
  }

  getBike(bikeId) {
    if (!bikeId || !this.state || !Array.isArray(this.state.bikes)) return null
    return this.state.bikes.find((b) => b && b.id === bikeId) || null
  }

  getJobsForBike(bikeId) {
    if (!bikeId || !this.state || !Array.isArray(this.state.jobs)) return []
    return this.state.jobs
      .filter((j) => j && (j.bike === bikeId || (j.theBike && j.theBike.id === bikeId)))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  getBikeFullHistory(bikeId) {
    const bike = this.getBike(bikeId)
    const manualEntries = (bike && Array.isArray(bike.history) ? bike.history : []).map((h) => ({
      ...h,
      type: h.signedOff ? 'signed_job' : h.jobId ? 'job_record' : 'manual'
    }))

    const linkedJobs = this.getJobsForBike(bikeId)
    const existingJobIds = new Set(manualEntries.map((m) => m.jobId).filter(Boolean))

    const jobEntries = linkedJobs
      .filter((j) => !existingJobIds.has(j.id))
      .map((job) => {
        const servicesSummary =
          Array.isArray(job.services) && job.services.length > 0
            ? job.services.map((s) => s.title).join(', ')
            : job.name || 'Workshop Service'
        const totalCost = (job.services || []).reduce(
          (sum, s) => sum + +(s.price || 0) * +(s.num || 1),
          0
        )
        const latestLogDate = Object.keys(job.logs || {}).sort().reverse()[0]
        const latestLogNote = latestLogDate ? job.logs[latestLogDate]?.note || '' : ''
        return {
          id: `job_hist_${job.id}`,
          jobId: job.id,
          date: latestLogDate || job.createdAt || job.due || this.getTodayKey(),
          title: servicesSummary,
          notes: job.description || latestLogNote || '',
          status: getStatus(job),
          cost: totalCost,
          type: 'job',
          timestamp: job.updatedAt || 0
        }
      })

    return [...manualEntries, ...jobEntries].sort((a, b) => {
      if (a.date && b.date && a.date !== b.date) {
        return b.date.localeCompare(a.date)
      }
      return (b.timestamp || 0) - (a.timestamp || 0)
    })
  }

  saveBike(bikeData) {
    if (!bikeData) return Promise.resolve(null)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.bikes)) this.state.bikes = []

    const id =
      bikeData.id ||
      'bike_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    const existingIdx = this.state.bikes.findIndex((b) => b.id === id)
    const mergedRaw =
      existingIdx >= 0
        ? {
            ...this.state.bikes[existingIdx],
            ...bikeData,
            id,
            history: Array.isArray(bikeData.history)
              ? bikeData.history
              : this.state.bikes[existingIdx].history || [],
            updatedAt: Date.now()
          }
        : {
            ...bikeData,
            id,
            createdAt: bikeData.createdAt || this.getTodayKey(),
            updatedAt: Date.now()
          }

    const serialized = this._serializeBike(mergedRaw)
    if (existingIdx >= 0) {
      this.state.bikes[existingIdx] = serialized
    } else {
      this.state.bikes.push(serialized)
    }
    this._ensureCustomerForEntity(serialized)

    const linkedJobs = this.state.jobs || []
    linkedJobs.forEach((job) => {
      if (job.bike === id || (job.theBike && job.theBike.id === id)) {
        job.bike = id
        if (serialized.customerId && !job.customerId) {
          job.customerId = serialized.customerId
        }
        job.theBike = {
          id,
          make: serialized.make,
          model: serialized.model,
          color: serialized.color,
          phone: serialized.phone || ''
        }
        job.colorTheme = serialized.color
        if (serialized.phone) {
          if (!job.phone) job.phone = serialized.phone
          if (!job.customer) job.customer = { name: serialized.customer?.name || '', phone: '', email: '' }
          if (!job.customer.phone) job.customer.phone = serialized.phone
        }
      }
    })

    this.recordUpdateEvent({
      type: 'bike_upsert',
      bikeId: id,
      bikeData: serialized
    })

    this.saveState()
    const driver = this.getDriver()
    if (driver && typeof driver.saveBike === 'function') {
      return driver
        .saveBike(serialized)
        .catch(() => {})
        .then(() => serialized)
    }
    return Promise.resolve(serialized)
  }

  addBikeHistoryEntry(bikeId, entry = {}) {
    const bike = this.getBike(bikeId)
    if (!bike) return Promise.resolve(null)
    if (!Array.isArray(bike.history)) bike.history = []

    const newEntry = {
      id:
        entry.id ||
        'bh_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      date: entry.date || this.getTodayKey(),
      title: (entry.title || '').trim() || 'Service / Maintenance',
      notes: (entry.notes || '').trim(),
      cost: entry.cost !== undefined && entry.cost !== '' ? Number(entry.cost) : '',
      shop: (entry.shop || '').trim(),
      jobId: entry.jobId || '',
      addedBy:
        entry.addedBy ||
        this.state.profile?.displayName ||
        (this.isWorkshopStaffRole() ? 'Workshop' : 'Rider'),
      timestamp: Date.now()
    }

    bike.history.unshift(newEntry)
    bike.updatedAt = Date.now()

    return this.saveBike(bike).then((savedBike) => {
      const linkedSharedJobs = this.getJobsForBike(bikeId).filter(
        (j) =>
          j.sharing &&
          j.sharing.enabled &&
          !j.sharing.readOnly &&
          !this.isJobWorkLocked(j)
      )
      linkedSharedJobs.forEach((j) => {
        j.updatedAt = Date.now()
        this.SyncTargets.Firestore.uploadPerHabitBackupDebounced(j)
      })
      return savedBike
    })
  }

  getBikeHistoryExportFilename(bundleOrBike) {
    const b = bundleOrBike?.bike || bundleOrBike || {}
    const slug = `${b.make || ''}-${b.model || ''}-${b.frameNumber || ''}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
    return `bike-history-${slug || 'record'}-${this.getTodayKey()}.json`
  }

  /**
   * Exports a bicycle's specs and complete service history (preserving all shop
   * ECDSA P-256 `signOff` signatures byte-for-byte, while omitting seller PII)
   * so the bike's verified history can be handed over when selling or gifting it.
   */
  exportBikeHistoryBundle(bikeId) {
    const bike = this.getBike(bikeId)
    if (!bike) return null

    const fullHistory = this.getBikeFullHistory(bikeId)
    const exportedHistory = fullHistory
      .map((h) => this._normalizeBikeHistoryEntry(h))
      .filter(Boolean)

    return {
      format: 'bikefix_bike_history_v1',
      version: 1,
      exportedAt: Date.now(),
      bike: {
        make: bike.make || '',
        model: bike.model || '',
        displayName: bike.displayName || `${bike.make || ''} ${bike.model || ''}`.trim() || 'Bike',
        color: bike.color || '#33B679',
        color2: bike.color2 || '',
        frameNumber: bike.frameNumber || '',
        notes: bike.notes || '',
        files: Array.isArray(bike.files) ? bike.files : []
      },
      history: exportedHistory
    }
  }

  /**
   * Imports an exported bike history JSON bundle onto the recipient's device,
   * verifying any ECDSA P-256 shop sign-offs and creating or updating the bike
   * while leaving all shop signatures intact.
   */
  async importBikeHistoryBundle(jsonOrObj, options = {}) {
    let parsed = jsonOrObj
    if (typeof jsonOrObj === 'string') {
      try {
        parsed = JSON.parse(jsonOrObj)
      } catch {
        throw new Error('Invalid bike history file: expected valid JSON.')
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid bike history file: missing bike or history data.')
    }
    const bikeMeta = parsed.bike && typeof parsed.bike === 'object' ? parsed.bike : null
    const rawHistory = Array.isArray(parsed.history)
      ? parsed.history
      : Array.isArray(bikeMeta?.history)
        ? bikeMeta.history
        : null
    if (!bikeMeta || !rawHistory) {
      throw new Error('Invalid bike history file: missing bike details or history entries.')
    }

    let verifiedSignatures = 0
    let invalidSignatures = 0
    const normalizedEntries = []

    for (const raw of rawHistory) {
      const entry = this._normalizeBikeHistoryEntry(raw)
      if (!entry) continue
      if (entry.signedOff && entry.signOff) {
        const check = await this.verifyJobSignOff(entry.signOff).catch(() => ({ valid: false }))
        if (check && check.valid) {
          verifiedSignatures += 1
        } else {
          invalidSignatures += 1
        }
      }
      normalizedEntries.push(entry)
    }

    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.bikes)) this.state.bikes = []
    const frameNorm = String(bikeMeta.frameNumber || '')
      .trim()
      .toLowerCase()
    let targetBike = options.targetBikeId ? this.getBike(options.targetBikeId) : null
    if (!targetBike && frameNorm) {
      targetBike =
        this.state.bikes.find(
          (b) => b && String(b.frameNumber || '').trim().toLowerCase() === frameNorm
        ) || null
    }

    const histMap = new Map()
    ;(targetBike?.history || []).forEach((h) => {
      if (h && h.id) histMap.set(h.id, h)
    })
    normalizedEntries.forEach((h) => {
      const prev = histMap.get(h.id)
      if (
        !prev ||
        (h.signedOff && !prev.signedOff) ||
        (!prev.signedOff && (h.timestamp || 0) >= (prev.timestamp || 0))
      ) {
        histMap.set(h.id, h)
      }
    })
    const mergedHistory = Array.from(histMap.values()).sort(
      (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
    )

    const profile = this.state?.profile || {}
    const isNewBike = !targetBike
    const nextBikePayload = targetBike
      ? {
          ...targetBike,
          make: targetBike.make || bikeMeta.make || '',
          model: targetBike.model || bikeMeta.model || '',
          color: targetBike.color || bikeMeta.color || '#33B679',
          ...(targetBike.frameNumber || bikeMeta.frameNumber
            ? { frameNumber: targetBike.frameNumber || bikeMeta.frameNumber }
            : {}),
          notes: targetBike.notes || bikeMeta.notes || '',
          history: mergedHistory
        }
      : {
          make: bikeMeta.make || '',
          model: bikeMeta.model || '',
          displayName: bikeMeta.displayName || '',
          color: bikeMeta.color || '#33B679',
          color2: bikeMeta.color2 || '',
          frameNumber: bikeMeta.frameNumber || '',
          notes: bikeMeta.notes || '',
          files: Array.isArray(bikeMeta.files) ? bikeMeta.files : [],
          phone: profile.phone || '',
          customer: {
            name: profile.displayName || '',
            phone: profile.phone || '',
            email: profile.email || ''
          },
          history: mergedHistory
        }

    const savedBike = await this.saveBike(nextBikePayload)
    return {
      bike: savedBike,
      isNewBike,
      importedEntries: normalizedEntries.length,
      totalHistoryCount: savedBike?.history?.length || 0,
      verifiedSignatures,
      invalidSignatures
    }
  }

  deleteBike(bikeId) {
    if (!bikeId || !this.state) return
    this.state.bikes = (this.state.bikes || []).filter((b) => b.id !== bikeId)
    if (!Array.isArray(this.state.deletedBikeIds)) this.state.deletedBikeIds = []
    if (!this.state.deletedBikeIds.includes(bikeId)) {
      this.state.deletedBikeIds.push(bikeId)
    }
    this.recordUpdateEvent({
      type: 'bike_delete',
      bikeId
    })
    this.saveState()
  }

  // --- RECEPTION CUSTOMER DIRECTORY API (Strictly private to encrypted workshop sync) ---
  _normalizeCustomerPhone(phone) {
    let digits = String(phone || '')
      .replace(/[\s\-().+]/g, '')
      .toLowerCase()
    if (digits.startsWith('0044') && digits.length >= 13) {
      digits = '0' + digits.slice(4)
    } else if (digits.startsWith('44') && digits.length >= 11 && /^44[127]/.test(digits)) {
      digits = '0' + digits.slice(2)
    }
    return digits
  }

  _normalizeCustomerEmail(email) {
    return String(email || '')
      .trim()
      .toLowerCase()
  }

  _normalizeCustomerName(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
  }

  _deterministicLegacyCustomerId(name, phone, email) {
    const key =
      this._normalizeCustomerPhone(phone) ||
      this._normalizeCustomerEmail(email) ||
      this._normalizeCustomerName(name)
    let h = 2166136261
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return `cust_legacy_${(h >>> 0).toString(36)}`
  }

  _serializeCustomer(cust) {
    if (!cust || typeof cust !== 'object') return null
    const firstName = String(cust.firstName || '').trim()
    const lastName = String(cust.lastName || '').trim()
    const name =
      String(cust.name || '').trim() || [firstName, lastName].filter(Boolean).join(' ')
    const rawPhone = String(cust.phone || '').trim()
    const landline = String(cust.landline || '').trim()
    const phone = rawPhone || landline
    const email = String(cust.email || '').trim()
    const notes = String(cust.notes || '').trim()
    const externalId = String(cust.externalId || '').trim()
    const addressLine1 = String(cust.addressLine1 || '').trim()
    const addressLine2 = String(cust.addressLine2 || '').trim()
    const town = String(cust.town || '').trim()
    const postcode = String(cust.postcode || '').trim()
    if (!name && !phone && !email) return null
    const id =
      cust.id ||
      'cust_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    return {
      id,
      ...(externalId ? { externalId } : {}),
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      name,
      phone,
      ...(landline ? { landline } : {}),
      email,
      ...(addressLine1 ? { addressLine1 } : {}),
      ...(addressLine2 ? { addressLine2 } : {}),
      ...(town ? { town } : {}),
      ...(postcode ? { postcode } : {}),
      notes,
      createdAt: cust.createdAt !== undefined ? cust.createdAt : Date.now(),
      updatedAt: typeof cust.updatedAt === 'number' ? cust.updatedAt : Date.now()
    }
  }

  getCustomers() {
    const list = this.state && Array.isArray(this.state.customers) ? this.state.customers : []
    return [...list].sort((a, b) => {
      const aLabel = String(a?.name || a?.phone || a?.email || '').toLowerCase()
      const bLabel = String(b?.name || b?.phone || b?.email || '').toLowerCase()
      return aLabel.localeCompare(bLabel)
    })
  }

  getCustomer(customerId) {
    if (!customerId || !this.state || !Array.isArray(this.state.customers)) return null
    return this.state.customers.find((c) => c && c.id === customerId) || null
  }

  findMatchingCustomer({ id = '', externalId = '', name = '', phone = '', email = '' } = {}) {
    if (!this.state || !Array.isArray(this.state.customers)) return null
    if (id) {
      const byId = this.state.customers.find((c) => c && c.id === id)
      if (byId) return byId
    }
    const cleanExternalId = String(externalId || '').trim()
    if (cleanExternalId) {
      const byExt = this.state.customers.find((c) => c && c.externalId === cleanExternalId)
      if (byExt) return byExt
    }
    const normPhone = this._normalizeCustomerPhone(phone)
    if (normPhone.length >= 5) {
      const byPhone = this.state.customers.find(
        (c) =>
          c &&
          (this._normalizeCustomerPhone(c.phone) === normPhone ||
            this._normalizeCustomerPhone(c.landline) === normPhone)
      )
      if (byPhone) return byPhone
    }
    const normEmail = this._normalizeCustomerEmail(email)
    if (normEmail) {
      const byEmail = this.state.customers.find(
        (c) => c && this._normalizeCustomerEmail(c.email) === normEmail
      )
      if (byEmail) return byEmail
    }
    const normName = this._normalizeCustomerName(name)
    if (normName) {
      const byName = this.state.customers.find((c) => {
        if (!c || this._normalizeCustomerName(c.name) !== normName) return false
        const cPhone = this._normalizeCustomerPhone(c.phone || c.landline)
        const cEmail = this._normalizeCustomerEmail(c.email)
        if (normPhone && cPhone && normPhone !== cPhone) return false
        if (normEmail && cEmail && normEmail !== cEmail) return false
        return true
      })
      if (byName) return byName
    }
    return null
  }

  saveCustomer(custData, options = {}) {
    if (!custData || typeof custData !== 'object') return Promise.resolve(null)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.customers)) this.state.customers = []

    const cleanFirstName =
      custData.firstName !== undefined ? String(custData.firstName || '').trim() : undefined
    const cleanLastName =
      custData.lastName !== undefined ? String(custData.lastName || '').trim() : undefined
    const cleanName =
      String(custData.name || '').trim() ||
      [cleanFirstName, cleanLastName].filter(Boolean).join(' ')
    const cleanPhone = String(custData.phone || '').trim()
    const cleanLandline =
      custData.landline !== undefined ? String(custData.landline || '').trim() : undefined
    const cleanEmail = String(custData.email || '').trim()
    const cleanNotes = custData.notes !== undefined ? String(custData.notes || '').trim() : undefined
    const cleanExternalId =
      custData.externalId !== undefined ? String(custData.externalId || '').trim() : undefined
    const cleanAddress1 =
      custData.addressLine1 !== undefined ? String(custData.addressLine1 || '').trim() : undefined
    const cleanAddress2 =
      custData.addressLine2 !== undefined ? String(custData.addressLine2 || '').trim() : undefined
    const cleanTown = custData.town !== undefined ? String(custData.town || '').trim() : undefined
    const cleanPostcode =
      custData.postcode !== undefined ? String(custData.postcode || '').trim() : undefined
    if (!cleanName && !cleanPhone && !cleanLandline && !cleanEmail) return Promise.resolve(null)

    const existing = custData.id
      ? this.getCustomer(custData.id)
      : options.forceNew
        ? null
        : this.findMatchingCustomer({
            externalId: cleanExternalId || '',
            name: cleanName,
            phone: cleanPhone || cleanLandline || '',
            email: cleanEmail
          })

    const now = Date.now()
    const id =
      existing?.id ||
      custData.id ||
      'cust_' + now.toString(36) + '_' + Math.random().toString(36).substring(2, 7)

    const pickField = (incoming, fallback = '') => (incoming !== undefined ? incoming : fallback)
    const mergedRaw = existing
      ? {
          ...existing,
          id,
          externalId: pickField(cleanExternalId, existing.externalId || ''),
          firstName: pickField(cleanFirstName, existing.firstName || ''),
          lastName: pickField(cleanLastName, existing.lastName || ''),
          name: cleanName || existing.name || '',
          phone: custData.phone !== undefined ? cleanPhone : existing.phone || '',
          landline: pickField(cleanLandline, existing.landline || ''),
          email: custData.email !== undefined ? cleanEmail : existing.email || '',
          addressLine1: pickField(cleanAddress1, existing.addressLine1 || ''),
          addressLine2: pickField(cleanAddress2, existing.addressLine2 || ''),
          town: pickField(cleanTown, existing.town || ''),
          postcode: pickField(cleanPostcode, existing.postcode || ''),
          notes: pickField(cleanNotes, existing.notes || ''),
          updatedAt: now
        }
      : {
          id,
          externalId: cleanExternalId || '',
          firstName: cleanFirstName || '',
          lastName: cleanLastName || '',
          name: cleanName,
          phone: cleanPhone,
          landline: cleanLandline || '',
          email: cleanEmail,
          addressLine1: cleanAddress1 || '',
          addressLine2: cleanAddress2 || '',
          town: cleanTown || '',
          postcode: cleanPostcode || '',
          notes: cleanNotes || '',
          createdAt: custData.createdAt !== undefined ? custData.createdAt : now,
          updatedAt: now
        }

    const serialized = this._serializeCustomer(mergedRaw)
    if (!serialized) return Promise.resolve(null)

    const existingIdx = this.state.customers.findIndex((c) => c && c.id === id)
    if (existingIdx >= 0) {
      this.state.customers[existingIdx] = serialized
    } else {
      this.state.customers.push(serialized)
    }

    if (Array.isArray(this.state.deletedCustomerIds)) {
      this.state.deletedCustomerIds = this.state.deletedCustomerIds.filter((d) => d !== id)
    }

    if (options.propagateToBikes) {
      const bikes = this.state.bikes || []
      bikes.forEach((bike) => {
        if (bike && bike.customerId === id) {
          bike.customer = {
            name: serialized.name,
            phone: serialized.phone,
            email: serialized.email
          }
          bike.phone = serialized.phone
          bike.updatedAt = now
        }
      })
    }

    this.recordUpdateEvent({
      type: 'customer_upsert',
      customerId: id,
      customerData: serialized
    })

    if (!options.skipSave) {
      this.saveState()
    }
    const driver = this.getDriver()
    if (driver && typeof driver.saveCustomer === 'function') {
      return driver
        .saveCustomer(serialized)
        .catch(() => {})
        .then(() => serialized)
    }
    return Promise.resolve(serialized)
  }

  deleteCustomer(customerId) {
    if (!customerId || !this.state) return
    this.state.customers = (this.state.customers || []).filter((c) => c && c.id !== customerId)
    if (!Array.isArray(this.state.deletedCustomerIds)) this.state.deletedCustomerIds = []
    if (!this.state.deletedCustomerIds.includes(customerId)) {
      this.state.deletedCustomerIds.push(customerId)
    }
    this.recordUpdateEvent({
      type: 'customer_delete',
      customerId
    })
    this.saveState()
  }

  _entityMatchesCustomer(entity, customer) {
    if (!entity || !customer) return false
    if (entity.customerId) {
      return entity.customerId === customer.id
    }
    const ePhone = this._normalizeCustomerPhone(entity.phone || entity.customer?.phone)
    const cPhone = this._normalizeCustomerPhone(customer.phone)
    if (ePhone.length >= 5 && cPhone.length >= 5 && ePhone === cPhone) return true
    const eEmail = this._normalizeCustomerEmail(entity.email || entity.customer?.email)
    const cEmail = this._normalizeCustomerEmail(customer.email)
    if (eEmail && cEmail && eEmail === cEmail) return true
    const eName = this._normalizeCustomerName(entity.customer?.name)
    const cName = this._normalizeCustomerName(customer.name)
    if (eName && cName && eName === cName) {
      if (ePhone && cPhone && ePhone !== cPhone) return false
      if (eEmail && cEmail && eEmail !== cEmail) return false
      return true
    }
    return false
  }

  getBikesForCustomer(customerId) {
    const customer = this.getCustomer(customerId)
    if (!customer || !this.state || !Array.isArray(this.state.bikes)) return []
    return this.state.bikes
      .filter((b) => this._entityMatchesCustomer(b, customer))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  getJobsForCustomer(customerId) {
    const customer = this.getCustomer(customerId)
    if (!customer || !this.state || !Array.isArray(this.state.jobs)) return []
    return this.state.jobs
      .filter((j) => this._entityMatchesCustomer(j, customer))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  _ensureCustomerForEntity(entity, { deterministicId = false, recordEvent = !deterministicId } = {}) {
    if (!entity || !this.state) return null
    if (!Array.isArray(this.state.customers)) this.state.customers = []
    const deletedSet =
      Array.isArray(this.state.deletedCustomerIds) && this.state.deletedCustomerIds.length > 0
        ? new Set(this.state.deletedCustomerIds)
        : null
    if (entity.customerId && deletedSet && deletedSet.has(entity.customerId)) {
      return null
    }
    const name = String(entity.customer?.name || entity.forCustomer?.name || '').trim()
    const phone = String(
      entity.phone || entity.customer?.phone || entity.forCustomer?.phone || ''
    ).trim()
    const email = String(
      entity.email || entity.customer?.email || entity.forCustomer?.email || ''
    ).trim()
    if (!name && !phone && !email) return null

    const existing = this.findMatchingCustomer({
      id: entity.customerId || '',
      name,
      phone,
      email
    })
    if (existing) {
      let modified = false
      if (!existing.name && name) {
        existing.name = name
        modified = true
      }
      if (!existing.phone && phone) {
        existing.phone = phone
        modified = true
      }
      if (!existing.email && email) {
        existing.email = email
        modified = true
      }
      if (modified) {
        existing.updatedAt = Date.now()
        if (recordEvent) {
          this.recordUpdateEvent({
            type: 'customer_upsert',
            customerId: existing.id,
            customerData: { ...existing }
          })
        }
      }
      entity.customerId = existing.id
      return existing
    }

    const candidateId =
      entity.customerId || this._deterministicLegacyCustomerId(name, phone, email)
    if (deletedSet && deletedSet.has(candidateId)) {
      return null
    }

    const ts = deterministicId
      ? typeof entity.updatedAt === 'number'
        ? entity.updatedAt
        : 0
      : Date.now()
    const created = this._serializeCustomer({
      id: candidateId,
      name,
      phone,
      email,
      notes: '',
      createdAt: deterministicId ? entity.createdAt || ts : Date.now(),
      updatedAt: ts
    })
    if (!created) return null
    this.state.customers.push(created)
    if (recordEvent) {
      this.recordUpdateEvent({
        type: 'customer_upsert',
        customerId: created.id,
        customerData: created
      })
    }
    entity.customerId = created.id
    return created
  }

  backfillCustomersFromBikesAndJobs() {
    if (!this.state) return []
    if (!Array.isArray(this.state.customers)) this.state.customers = []
    const deletedSet =
      Array.isArray(this.state.deletedCustomerIds) && this.state.deletedCustomerIds.length > 0
        ? new Set(this.state.deletedCustomerIds)
        : null

    // O(B + J + C) indexed lookup instead of O((B + J) * C) repeated scans
    const byId = new Map()
    const byPhone = new Map()
    const byEmail = new Map()
    const byName = new Map()
    const indexCustomer = (c) => {
      if (!c || !c.id) return
      byId.set(c.id, c)
      const np = this._normalizeCustomerPhone(c.phone)
      if (np.length >= 5 && !byPhone.has(np)) byPhone.set(np, c)
      const ne = this._normalizeCustomerEmail(c.email)
      if (ne && !byEmail.has(ne)) byEmail.set(ne, c)
      const nn = this._normalizeCustomerName(c.name)
      if (nn) {
        if (!byName.has(nn)) byName.set(nn, [])
        byName.get(nn).push(c)
      }
    }
    this.state.customers.forEach(indexCustomer)

    const linkEntity = (entity) => {
      if (!entity) return
      if (entity.customerId && deletedSet && deletedSet.has(entity.customerId)) return
      const name = String(entity.customer?.name || entity.forCustomer?.name || '').trim()
      const phone = String(
        entity.phone || entity.customer?.phone || entity.forCustomer?.phone || ''
      ).trim()
      const email = String(
        entity.email || entity.customer?.email || entity.forCustomer?.email || ''
      ).trim()
      if (!name && !phone && !email) return

      const normPhone = this._normalizeCustomerPhone(phone)
      const normEmail = this._normalizeCustomerEmail(email)
      const normName = this._normalizeCustomerName(name)

      let existing =
        (entity.customerId && byId.get(entity.customerId)) ||
        (normPhone.length >= 5 && byPhone.get(normPhone)) ||
        (normEmail && byEmail.get(normEmail)) ||
        null
      if (!existing && normName && byName.has(normName)) {
        existing =
          byName.get(normName).find((c) => {
            const cPhone = this._normalizeCustomerPhone(c.phone)
            const cEmail = this._normalizeCustomerEmail(c.email)
            if (normPhone && cPhone && normPhone !== cPhone) return false
            if (normEmail && cEmail && normEmail !== cEmail) return false
            return true
          }) || null
      }

      if (existing) {
        if (!existing.name && name) existing.name = name
        if (!existing.phone && phone) {
          existing.phone = phone
          if (normPhone.length >= 5 && !byPhone.has(normPhone)) byPhone.set(normPhone, existing)
        }
        if (!existing.email && email) {
          existing.email = email
          if (normEmail && !byEmail.has(normEmail)) byEmail.set(normEmail, existing)
        }
        entity.customerId = existing.id
        return
      }

      const candidateId =
        entity.customerId || this._deterministicLegacyCustomerId(name, phone, email)
      if (deletedSet && deletedSet.has(candidateId)) return

      const ts = typeof entity.updatedAt === 'number' ? entity.updatedAt : 0
      const created = this._serializeCustomer({
        id: candidateId,
        name,
        phone,
        email,
        notes: '',
        createdAt: entity.createdAt || ts,
        updatedAt: ts
      })
      if (!created) return
      this.state.customers.push(created)
      indexCustomer(created)
      entity.customerId = created.id
    }

    const bikes = this.state.bikes || []
    bikes.forEach(linkEntity)
    const jobs = this.state.jobs || []
    jobs.forEach(linkEntity)
    return this.state.customers
  }

  canManageCustomers(roleOverride) {
    const r = normalizeRole(roleOverride !== undefined ? roleOverride : this.state?.role)
    return r === 'shop'
  }

  _getCustomersCsvHeaders(bikeSlotCount = 6) {
    const slotCount = Math.max(6, Number(bikeSlotCount) || 6)
    const bikeCols = []
    for (let n = 1; n <= slotCount; n++) {
      bikeCols.push(
        `Bike Name ${n}`,
        `Bike Make ${n}`,
        `Bike Model ${n}`,
        `Bike Year ${n}`,
        `Bike Type ${n}`
      )
    }
    return [
      'Workshop ID',
      'External ID',
      'First Name',
      'Last Name',
      'Email',
      'Phone Number',
      'Landline',
      'Address Line 1',
      'Address Line 2',
      'Town',
      'Postcode',
      'Notes',
      ...bikeCols
    ]
  }

  _escapeCsvCell(value) {
    const str = String(value ?? '')
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
  }

  getCustomersCsvTemplate() {
    return this._getCustomersCsvHeaders().join(',') + '\n'
  }

  exportCustomersToCsv() {
    if (!this.canManageCustomers()) {
      throw new Error('Only the Bike Shop Owner or Receptionist can export customers.')
    }
    const customers = this.getCustomers()
    const bikesByCust = customers.map((cust) => this.getBikesForCustomer(cust.id))
    const maxBikeSlots = Math.max(6, ...bikesByCust.map((list) => list.length))
    const headers = this._getCustomersCsvHeaders(maxBikeSlots)
    const lines = [headers.join(',')]

    for (let idx = 0; idx < customers.length; idx++) {
      const cust = customers[idx]
      const storedFirst = String(cust.firstName || '').trim()
      const storedLast = String(cust.lastName || '').trim()
      let firstName = storedFirst
      let lastName = storedLast
      if (!firstName && !lastName && cust.name) {
        const parts = String(cust.name).trim().split(/\s+/)
        firstName = parts[0] || ''
        lastName = parts.slice(1).join(' ')
      }

      const row = [
        cust.id || '',
        cust.externalId || '',
        firstName,
        lastName,
        cust.email || '',
        cust.phone && cust.phone === cust.landline ? '' : cust.phone || '',
        cust.landline || '',
        cust.addressLine1 || '',
        cust.addressLine2 || '',
        cust.town || '',
        cust.postcode || '',
        cust.notes || ''
      ]

      const custBikes = bikesByCust[idx]
      for (let n = 0; n < maxBikeSlots; n++) {
        const bike = custBikes[n]
        if (bike) {
          row.push(
            bike.name || (bike.make || bike.model ? '' : bike.displayName || ''),
            bike.make || '',
            bike.model || '',
            bike.year || '',
            bike.bikeType || ''
          )
        } else {
          row.push('', '', '', '', '')
        }
      }

      lines.push(row.map((v) => this._escapeCsvCell(v)).join(','))
    }

    return lines.join('\n') + '\n'
  }

  _normalizeCsvCustomerHeader(h) {
    return String(h || '')
      .trim()
      .toLowerCase()
      .replace(/[#()[\]:/\\._-]+/g, ' ')
      .replace(/\b(?:e\s*bikes?|bicycles?|cycles?)\b/g, (m) => (m.endsWith('s') ? 'bikes' : 'bike'))
      .replace(/\s+/g, '')
  }

  _namesLookCompatibleForMerge(nameA, nameB) {
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .replace(/^(?:mr|mrs|ms|miss|mx|dr|prof)\b\.?\s*/i, '')
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    const a = norm(nameA)
    const b = norm(nameB)
    if (!a || !b || a === b) return true
    const aParts = a.split(' ').filter(Boolean)
    const bParts = b.split(' ').filter(Boolean)
    if (aParts.length === 0 || bParts.length === 0) return true
    const aLast = aParts[aParts.length - 1]
    const bLast = bParts[bParts.length - 1]
    const aFirst = aParts[0]
    const bFirst = bParts[0]
    const lastSimilar =
      aLast === bLast ||
      (aLast.length >= 3 && bLast.length >= 3 && (aLast.startsWith(bLast) || bLast.startsWith(aLast))) ||
      aLast[0] === bLast[0]
    if (aParts.length === 1 || bParts.length === 1) {
      return aParts[0] === bParts[0] || aLast === bLast
    }
    if (aLast === bLast) {
      return (
        ((aFirst.length <= 2 || bFirst.length <= 2) && aFirst[0] === bFirst[0]) ||
        (aFirst.length >= 2 && bFirst.length >= 2 && aFirst.slice(0, 2) === bFirst.slice(0, 2)) ||
        aFirst.startsWith(bFirst) ||
        bFirst.startsWith(aFirst) ||
        aParts.some((tok) => bParts.includes(tok) && tok !== aLast)
      )
    }
    if (aFirst === bFirst && lastSimilar) return true
    return false
  }

  _extractCustomerBikeColumns(rawHeaders) {
    const headers = rawHeaders.map((h) => this._normalizeCsvCustomerHeader(h))
    const allIndicesOf = (...names) => {
      const out = []
      for (let i = 0; i < headers.length; i++) {
        if (names.includes(headers[i])) out.push(i)
      }
      return out
    }
    const idxOf = (...names) => {
      for (const n of names) {
        const idx = headers.indexOf(n)
        if (idx >= 0) return idx
      }
      return -1
    }

    let maxBikeSlot = 6
    const numberedFieldRegex =
      /^(?:bike)?(id|name|make|brand|model|year|type|color|colour|framenumber|frameno|frame|serialnumber|serialno|serial|notes|description)?(\d+)$|^(?:bike)(\d+)(id|name|make|brand|model|year|type|color|colour|framenumber|frameno|frame|serialnumber|serialno|serial|notes|description)?$/
    for (const h of headers) {
      const m = h.match(numberedFieldRegex)
      if (m) {
        const n = Number(m[2] || m[3])
        if (Number.isInteger(n) && n > maxBikeSlot) maxBikeSlot = n
      }
    }

    const bikeSlots = []
    for (let n = 1; n <= maxBikeSlot; n++) {
      const slot = {
        id: idxOf(`bikeid${n}`, `bike${n}id`),
        name: idxOf(`bikename${n}`, `bike${n}name`, `bike${n}`),
        make: idxOf(`bikemake${n}`, `bike${n}make`, `bikebrand${n}`, `bike${n}brand`, `make${n}`, `brand${n}`),
        model: idxOf(`bikemodel${n}`, `bike${n}model`, `model${n}`),
        year: idxOf(`bikeyear${n}`, `bike${n}year`, `year${n}`),
        type: idxOf(`biketype${n}`, `bike${n}type`, `type${n}`),
        color: idxOf(`bikecolor${n}`, `bikecolour${n}`, `bike${n}color`, `bike${n}colour`, `color${n}`, `colour${n}`),
        frameNumber: idxOf(
          `framenumber${n}`,
          `frameno${n}`,
          `frame${n}`,
          `bikeframenumber${n}`,
          `bikeframeno${n}`,
          `bikeframe${n}`,
          `bike${n}framenumber`,
          `bike${n}frameno`,
          `bike${n}frame`,
          `serialnumber${n}`,
          `serialno${n}`,
          `serial${n}`,
          `bikeserial${n}`,
          `bike${n}serial`
        ),
        notes: idxOf(
          `bikenotes${n}`,
          `bikedescription${n}`,
          `bike${n}notes`,
          `bike${n}description`,
          `notes${n}`
        )
      }
      if (n === 1) {
        if (slot.id < 0) slot.id = idxOf('bikeid')
        if (slot.name < 0) slot.name = idxOf('bikename', 'bike')
        if (slot.make < 0) slot.make = idxOf('bikemake', 'make', 'brand', 'bikebrand')
        if (slot.model < 0) slot.model = idxOf('bikemodel', 'model')
        if (slot.year < 0) slot.year = idxOf('bikeyear', 'year')
        if (slot.type < 0) slot.type = idxOf('biketype', 'type')
        if (slot.color < 0) slot.color = idxOf('bikecolor', 'bikecolour', 'color', 'colour')
        if (slot.frameNumber < 0) {
          slot.frameNumber = idxOf(
            'framenumber',
            'frameno',
            'frame',
            'bikeframe',
            'serialnumber',
            'serial',
            'serialno',
            'vin'
          )
        }
        if (slot.notes < 0) slot.notes = idxOf('bikenotes', 'bikedescription')
      }
      if (Object.values(slot).some((idx) => idx >= 0)) {
        bikeSlots.push(slot)
      }
    }

    // Handle repeated unnumbered bike columns (e.g. "Bike, Bike" or "Bike Make, Bike Model, Bike Make, Bike Model")
    const usedColIndices = new Set(
      bikeSlots.flatMap((slot) => Object.values(slot).filter((idx) => idx >= 0))
    )
    const repeatedFields = {
      name: allIndicesOf('bikename', 'bike').filter((idx) => !usedColIndices.has(idx)),
      make: allIndicesOf('bikemake', 'make', 'brand').filter((idx) => !usedColIndices.has(idx)),
      model: allIndicesOf('bikemodel', 'model').filter((idx) => !usedColIndices.has(idx)),
      year: allIndicesOf('bikeyear', 'year').filter((idx) => !usedColIndices.has(idx)),
      type: allIndicesOf('biketype', 'type').filter((idx) => !usedColIndices.has(idx)),
      color: allIndicesOf('bikecolor', 'bikecolour', 'color', 'colour').filter((idx) => !usedColIndices.has(idx)),
      frameNumber: allIndicesOf('framenumber', 'frameno', 'frame', 'serialnumber', 'serial', 'serialno').filter(
        (idx) => !usedColIndices.has(idx)
      ),
      notes: allIndicesOf('bikenotes', 'bikedescription').filter((idx) => !usedColIndices.has(idx))
    }
    const extraRepeatCount = Math.max(
      0,
      ...Object.values(repeatedFields).map((arr) => arr.length)
    )
    for (let k = 0; k < extraRepeatCount; k++) {
      bikeSlots.push({
        id: -1,
        name: repeatedFields.name[k] ?? -1,
        make: repeatedFields.make[k] ?? -1,
        model: repeatedFields.model[k] ?? -1,
        year: repeatedFields.year[k] ?? -1,
        type: repeatedFields.type[k] ?? -1,
        color: repeatedFields.color[k] ?? -1,
        frameNumber: repeatedFields.frameNumber[k] ?? -1,
        notes: repeatedFields.notes[k] ?? -1
      })
    }

    const multiBikeCols = allIndicesOf('bikes', 'customerbikes', 'bikelist', 'bikesowned')
    return { headers, idxOf, bikeSlots, multiBikeCols, headerCount: headers.length }
  }

  _extractRowBikeCandidates(row, colSpec, cellFn) {
    const candidates = []
    const pushSplitList = (rawVal, allowCommaSplit) => {
      const text = String(rawVal || '').trim()
      if (!text) return
      const splitter = allowCommaSplit ? /[\r\n;|,]+/ : /[\r\n;|]+/
      const items = text
        .split(splitter)
        .map((s) => s.trim())
        .filter(Boolean)
      for (const item of items) {
        let name = item
        let year = ''
        const yearMatch = item.match(/\((19\d{2}|20\d{2})\)$/)
        if (yearMatch) {
          year = yearMatch[1]
          name = item.slice(0, yearMatch.index).trim()
        }
        candidates.push({
          id: '',
          name: name || item,
          make: '',
          model: '',
          year,
          type: '',
          color: '',
          frameNumber: '',
          notes: ''
        })
      }
    }

    for (const slot of colSpec.bikeSlots) {
      const bikeId = cellFn(row, slot.id)
      const bikeName = cellFn(row, slot.name)
      const bikeMake = cellFn(row, slot.make)
      const bikeModel = cellFn(row, slot.model)
      const bikeYear = cellFn(row, slot.year)
      const bikeType = cellFn(row, slot.type)
      const bikeColor = cellFn(row, slot.color)
      const frameNumber = cellFn(row, slot.frameNumber)
      const bikeNotes = cellFn(row, slot.notes)

      // If a standalone single bike/name column contains newline/semicolon/pipe separated bikes
      // and no make/model/year/type/frame/notes exist in that slot, split them into distinct bikes.
      if (
        bikeName &&
        !bikeMake &&
        !bikeModel &&
        !bikeYear &&
        !bikeType &&
        !frameNumber &&
        !bikeNotes &&
        /[\r\n;|]/.test(bikeName)
      ) {
        pushSplitList(bikeName, false)
        continue
      }

      if (
        !bikeId &&
        !bikeName &&
        !bikeMake &&
        !bikeModel &&
        !frameNumber &&
        !bikeType &&
        !bikeYear &&
        !bikeColor &&
        !bikeNotes
      ) {
        continue
      }

      candidates.push({
        id: bikeId,
        name: bikeName,
        make: bikeMake,
        model: bikeModel,
        year: bikeYear,
        type: bikeType,
        color: bikeColor,
        frameNumber,
        notes: bikeNotes
      })
    }

    for (const colIdx of colSpec.multiBikeCols) {
      const raw = cellFn(row, colIdx)
      if (raw) pushSplitList(raw, true)
    }

    // Preserve ragged unheadered trailing cells as extra bikes rather than dropping them
    for (let idx = colSpec.headerCount; idx < row.length; idx++) {
      const extraVal = cellFn(row, idx)
      if (extraVal) {
        pushSplitList(extraVal, false)
      }
    }

    return candidates
  }

  importCustomersFromCsv(csvText) {
    if (!this.canManageCustomers()) {
      throw new Error('Only the Bike Shop Owner or Receptionist can import customers.')
    }
    const rows = this.parseCsvRows(csvText)
    if (rows.length < 2) {
      return {
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        bikesImportedCount: 0,
        mergedDuplicatesCount: 0,
        customers: []
      }
    }

    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.customers)) this.state.customers = []
    if (!Array.isArray(this.state.bikes)) this.state.bikes = []
    this.pruneUpdateLog()

    const { idxOf, bikeSlots, multiBikeCols, headerCount } = this._extractCustomerBikeColumns(rows[0])
    const colSpec = { bikeSlots, multiBikeCols, headerCount }

    const col = {
      id: idxOf('workshopid', 'id', 'customerid', 'clientid'),
      externalId: idxOf('externalid', 'extid', 'reference', 'ref'),
      name: idxOf('name', 'customername', 'fullname', 'customer', 'clientname', 'client', 'contactname', 'contact', 'company'),
      title: idxOf('title', 'salutation'),
      firstName: idxOf('firstname', 'givenname', 'forename'),
      lastName: idxOf('lastname', 'surname', 'familyname'),
      email: idxOf('email', 'emailaddress', 'mail', 'primaryemail', 'emailprimary'),
      phone: idxOf(
        'phonenumber',
        'phone',
        'phonemobile',
        'mobile',
        'mobilephone',
        'cell',
        'cellphone',
        'tel',
        'telephone',
        'contactnumber',
        'primaryphone'
      ),
      landline: idxOf('landline', 'homenumber', 'homephone', 'landlinenumber', 'phonehome'),
      addressLine1: idxOf('addressline1', 'address1', 'streetaddress', 'street', 'address'),
      addressLine2: idxOf('addressline2', 'address2'),
      town: idxOf('town', 'city', 'locality', 'citytown'),
      postcode: idxOf('postcode', 'postalcode', 'zip', 'zipcode'),
      notes: idxOf('notes', 'customernotes', 'receptionnotes', 'comments', 'memo')
    }

    const customerIndexById = new Map()
    const customerByExtId = new Map()
    const customersByEmail = new Map()
    const customersByPhone = new Map()
    const customersByName = new Map()
    const addToBucket = (map, key, cust) => {
      if (!key || !cust) return
      let arr = map.get(key)
      if (!arr) {
        arr = []
        map.set(key, arr)
      }
      if (!arr.includes(cust)) arr.push(cust)
    }
    const indexCustomer = (cust, idx) => {
      if (!cust || !cust.id) return
      customerIndexById.set(cust.id, idx)
      if (cust.externalId) customerByExtId.set(String(cust.externalId).trim(), cust)
      const em = this._normalizeCustomerEmail(cust.email)
      if (em) addToBucket(customersByEmail, em, cust)
      const ph = this._normalizeCustomerPhone(cust.phone)
      if (ph.length >= 5) addToBucket(customersByPhone, ph, cust)
      const ll = this._normalizeCustomerPhone(cust.landline)
      if (ll.length >= 5) addToBucket(customersByPhone, ll, cust)
      const nm = this._normalizeCustomerName(cust.name)
      if (nm) addToBucket(customersByName, nm, cust)
    }
    this.state.customers.forEach((c, idx) => indexCustomer(c, idx))

    const bikesByCustomerId = new Map()
    const bikeById = new Map()
    const unlinkedBikes = []
    this.state.bikes.forEach((b) => {
      if (!b) return
      if (b.id) bikeById.set(b.id, b)
      if (b.customerId) {
        if (!bikesByCustomerId.has(b.customerId)) bikesByCustomerId.set(b.customerId, [])
        bikesByCustomerId.get(b.customerId).push(b)
      } else {
        unlinkedBikes.push(b)
      }
    })

    const deletedCustomerSet =
      Array.isArray(this.state.deletedCustomerIds) && this.state.deletedCustomerIds.length > 0
        ? new Set(this.state.deletedCustomerIds)
        : null
    const deletedBikeSet =
      Array.isArray(this.state.deletedBikeIds) && this.state.deletedBikeIds.length > 0
        ? new Set(this.state.deletedBikeIds)
        : null

    // Track latest updateLog indices for O(1) coalescing across duplicate/re-imported rows in the same batch
    const customerEventIdx = new Map()
    const bikeEventIdx = new Map()
    if (Array.isArray(this.state.updateLog)) {
      for (let idx = 0; idx < this.state.updateLog.length; idx++) {
        const evt = this.state.updateLog[idx]
        if (!evt) continue
        if (evt.type === 'customer_upsert' && evt.customerId) {
          customerEventIdx.set(evt.customerId, idx)
        } else if (evt.type === 'bike_upsert' && evt.bikeId) {
          bikeEventIdx.set(evt.bikeId, idx)
        }
      }
    }
    const upsertBatchEvent = (type, idField, entityId, dataField, entityData) => {
      const idxMap = type === 'customer_upsert' ? customerEventIdx : bikeEventIdx
      const existingPos = idxMap.get(entityId)
      const nextEvt = this.recordUpdateEvent(
        { type, [idField]: entityId, [dataField]: entityData },
        { skipPrune: true }
      )
      if (!nextEvt) return
      if (existingPos !== undefined && this.state.updateLog[existingPos]) {
        const lastIdx = this.state.updateLog.length - 1
        if (lastIdx > existingPos && this.state.updateLog[lastIdx] === nextEvt) {
          this.state.updateLog[existingPos] = nextEvt
          this.state.updateLog.pop()
          idxMap.set(entityId, existingPos)
          return
        }
      }
      const pos = this.state.updateLog.indexOf(nextEvt)
      if (pos >= 0) idxMap.set(entityId, pos)
    }

    const cell = (r, index) => (index >= 0 && index < r.length ? String(r[index] || '').trim() : '')
    const findIndexedMatch = ({ rawId, externalId, name, phone, landline, email }) => {
      if (externalId && customerByExtId.has(externalId)) {
        return customerByExtId.get(externalId)
      }
      const normPhone = this._normalizeCustomerPhone(phone || landline)
      const normEmail = this._normalizeCustomerEmail(email)
      const normName = this._normalizeCustomerName(name)
      const phoneMatches = normPhone.length >= 5 ? customersByPhone.get(normPhone) || [] : []
      const emailMatches = normEmail ? customersByEmail.get(normEmail) || [] : []

      if (rawId) {
        // Explicit different Workshop ID on CSV row: consolidate duplicates of the SAME person
        // (matching contact AND compatible name, or matching BOTH email and phone) without
        // collapsing distinct household members sharing one family email/landline.
        if (phoneMatches.length > 0 && emailMatches.length > 0) {
          const both = phoneMatches.find((c) => emailMatches.includes(c))
          if (both) return both
        }
        const contactCandidates = [...phoneMatches, ...emailMatches]
        for (const cand of contactCandidates) {
          if (this._namesLookCompatibleForMerge(name, cand.name)) {
            return cand
          }
        }
        return null
      }

      if (phoneMatches.length > 0) return phoneMatches[0]
      if (emailMatches.length > 0) return emailMatches[0]
      if (normName) {
        const nameMatches = customersByName.get(normName) || []
        for (const c of nameMatches) {
          const cPhone = this._normalizeCustomerPhone(c.phone || c.landline)
          const cEmail = this._normalizeCustomerEmail(c.email)
          if (normPhone && cPhone && normPhone !== cPhone) continue
          if (normEmail && cEmail && normEmail !== cEmail) continue
          return c
        }
      }
      return null
    }

    let importedCount = 0
    let updatedCount = 0
    let skippedCount = 0
    let bikesImportedCount = 0
    let mergedDuplicatesCount = 0
    const touchedCustomers = []
    const touchedCustomerSet = new Set()
    const now = Date.now()

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]
      const rawId = cell(r, col.id)
      const externalId = cell(r, col.externalId)
      const title = cell(r, col.title)
      const firstName = cell(r, col.firstName)
      const lastName = cell(r, col.lastName)
      const directName = cell(r, col.name)
      const combinedName = [title, firstName, lastName].filter(Boolean).join(' ')
      const name = directName || combinedName
      const rawPhone = cell(r, col.phone)
      const landline = cell(r, col.landline)
      const phone = rawPhone || landline
      const email = cell(r, col.email)
      const addressLine1 = cell(r, col.addressLine1)
      const addressLine2 = cell(r, col.addressLine2)
      const town = cell(r, col.town)
      const postcode = cell(r, col.postcode)
      const notes = cell(r, col.notes)

      const existingById =
        rawId && customerIndexById.has(rawId)
          ? this.state.customers[customerIndexById.get(rawId)]
          : null

      if (!name && !phone && !email) {
        const continuationExisting =
          existingById || (externalId && customerByExtId.get(externalId)) || null
        if (!continuationExisting) {
          skippedCount++
          continue
        }
      }

      const matchedOther = existingById
        ? null
        : findIndexedMatch({ rawId, externalId, name, phone, landline, email })
      const existing = existingById || matchedOther
      const isMergedDuplicate = Boolean(rawId && matchedOther && matchedOther.id !== rawId)
      if (isMergedDuplicate) mergedDuplicatesCount++

      const id =
        existing?.id ||
        rawId ||
        'cust_' + now.toString(36) + '_' + i + '_' + Math.random().toString(36).substring(2, 5)

      const mergedRaw = existing
        ? {
            ...existing,
            id,
            externalId: existing.externalId || externalId || '',
            firstName: firstName || existing.firstName || '',
            lastName: lastName || existing.lastName || '',
            name: (existing.name && isMergedDuplicate ? existing.name : name) || existing.name || '',
            phone: phone || existing.phone || '',
            landline: landline || existing.landline || '',
            email: email || existing.email || '',
            addressLine1: addressLine1 || existing.addressLine1 || '',
            addressLine2: addressLine2 || existing.addressLine2 || '',
            town: town || existing.town || '',
            postcode: postcode || existing.postcode || '',
            notes: notes || existing.notes || '',
            updatedAt: now + i
          }
        : {
            id,
            externalId,
            firstName,
            lastName,
            name,
            phone,
            landline,
            email,
            addressLine1,
            addressLine2,
            town,
            postcode,
            notes,
            createdAt: now + i,
            updatedAt: now + i
          }

      const serialized = this._serializeCustomer(mergedRaw)
      if (!serialized) {
        skippedCount++
        continue
      }

      const existingIdx = customerIndexById.has(id) ? customerIndexById.get(id) : -1
      if (existingIdx >= 0) {
        this.state.customers[existingIdx] = serialized
        if (!touchedCustomerSet.has(id)) updatedCount++
        indexCustomer(serialized, existingIdx)
      } else {
        const pushIdx = this.state.customers.length
        this.state.customers.push(serialized)
        importedCount++
        indexCustomer(serialized, pushIdx)
      }
      if (!touchedCustomerSet.has(id)) {
        touchedCustomerSet.add(id)
        touchedCustomers.push(serialized)
      } else {
        const tIdx = touchedCustomers.findIndex((c) => c.id === id)
        if (tIdx >= 0) touchedCustomers[tIdx] = serialized
      }

      if (deletedCustomerSet && deletedCustomerSet.delete(id)) {
        this.state.deletedCustomerIds = this.state.deletedCustomerIds.filter((d) => d !== id)
      }

      upsertBatchEvent('customer_upsert', 'customerId', id, 'customerData', serialized)

      const linkedList = bikesByCustomerId.get(serialized.id) || []
      const matchedUnlinked =
        unlinkedBikes.length > 0
          ? unlinkedBikes.filter((b) => this._entityMatchesCustomer(b, serialized))
          : []
      const preExistingBikes =
        matchedUnlinked.length > 0 ? [...linkedList, ...matchedUnlinked] : linkedList.slice()
      const claimedExistingIds = new Set()

      const rowBikes = this._extractRowBikeCandidates(r, colSpec, cell)
      for (let sIdx = 0; sIdx < rowBikes.length; sIdx++) {
        const cand = rowBikes[sIdx]
        const bikeName = cand.name
        const bikeMake = cand.make
        const bikeModel = cand.model
        const bikeYear = cand.year
        const bikeType = cand.type
        const bikeColor = cand.color
        const frameNumber = cand.frameNumber
        const bikeNotes = cand.notes

        const matchingById =
          cand.id && !claimedExistingIds.has(cand.id) ? bikeById.get(cand.id) || null : null
        const matchingBike =
          matchingById ||
          preExistingBikes.find((b) => {
            if (claimedExistingIds.has(b.id)) return false
            if (
              frameNumber &&
              b.frameNumber &&
              String(b.frameNumber).trim().toLowerCase() === frameNumber.toLowerCase()
            ) {
              return true
            }
            const bMake = String(b.make || '').trim().toLowerCase()
            const bModel = String(b.model || '').trim().toLowerCase()
            const bName = String(b.name || '').trim().toLowerCase()
            const exactFieldsMatch =
              bMake === bikeMake.toLowerCase() &&
              bModel === bikeModel.toLowerCase() &&
              bName === bikeName.toLowerCase()
            if (exactFieldsMatch) {
              return (
                !frameNumber ||
                !b.frameNumber ||
                String(b.frameNumber).trim().toLowerCase() === frameNumber.toLowerCase()
              )
            }
            // Match single-label vs split Make+Model (e.g. "Brompton C Line" vs make="Brompton" model="C Line")
            const candLabel = (bikeName || `${bikeMake} ${bikeModel}`.trim()).toLowerCase()
            const existingLabel = (bName || `${bMake} ${bModel}`.trim() || String(b.displayName || '').trim().toLowerCase())
            const candIsSingleLabel = Boolean(bikeName) && !bikeMake && !bikeModel
            const existingIsSingleLabel = Boolean(bName || b.displayName) && !bMake && !bModel
            if (
              (candIsSingleLabel || existingIsSingleLabel) &&
              candLabel &&
              existingLabel &&
              candLabel === existingLabel &&
              (!frameNumber ||
                !b.frameNumber ||
                String(b.frameNumber).trim().toLowerCase() === frameNumber.toLowerCase())
            ) {
              return true
            }
            return false
          })

        if (matchingBike) {
          claimedExistingIds.add(matchingBike.id)
          let enriched = false
          if (matchingBike.customerId !== serialized.id) {
            matchingBike.customerId = serialized.id
            if (!bikesByCustomerId.has(serialized.id)) bikesByCustomerId.set(serialized.id, [])
            bikesByCustomerId.get(serialized.id).push(matchingBike)
            enriched = true
          }
          const fillIfMissing = (key, val) => {
            if (val && !String(matchingBike[key] || '').trim()) {
              matchingBike[key] = val
              enriched = true
            }
          }
          fillIfMissing('name', bikeName)
          fillIfMissing('make', bikeMake)
          fillIfMissing('model', bikeModel)
          fillIfMissing('year', bikeYear)
          fillIfMissing('bikeType', bikeType)
          fillIfMissing('frameNumber', frameNumber)
          fillIfMissing('notes', bikeNotes)
          if (bikeColor && matchingBike.color !== bikeColor) {
            matchingBike.color = bikeColor
            enriched = true
          }
          if (enriched) {
            matchingBike.displayName =
              matchingBike.name ||
              `${matchingBike.make || ''} ${matchingBike.model || ''}`.trim() ||
              matchingBike.displayName ||
              'Bike'
            matchingBike.phone = serialized.phone || matchingBike.phone || ''
            matchingBike.customer = {
              name: serialized.name,
              phone: serialized.phone,
              email: serialized.email
            }
            matchingBike.updatedAt = now + i
            upsertBatchEvent('bike_upsert', 'bikeId', matchingBike.id, 'bikeData', matchingBike)
          }
          continue
        }

        const bikeId =
          cand.id ||
          'bike_' +
            now.toString(36) +
            '_' +
            i +
            '_' +
            (sIdx + 1) +
            '_' +
            Math.random().toString(36).substring(2, 5)
        const serializedBike = this._serializeBike({
          id: bikeId,
          name: bikeName,
          make: bikeMake,
          model: bikeModel,
          year: bikeYear,
          bikeType,
          ...(bikeColor ? { color: bikeColor } : {}),
          frameNumber,
          notes: bikeNotes,
          phone: serialized.phone,
          customerId: serialized.id,
          customer: {
            name: serialized.name,
            phone: serialized.phone,
            email: serialized.email
          },
          createdAt: this.getTodayKey(),
          updatedAt: now + i
        })
        if (serializedBike) {
          this.state.bikes.push(serializedBike)
          bikeById.set(serializedBike.id, serializedBike)
          if (!bikesByCustomerId.has(serialized.id)) bikesByCustomerId.set(serialized.id, [])
          bikesByCustomerId.get(serialized.id).push(serializedBike)
          if (deletedBikeSet && deletedBikeSet.delete(serializedBike.id)) {
            this.state.deletedBikeIds = this.state.deletedBikeIds.filter(
              (d) => d !== serializedBike.id
            )
          }
          upsertBatchEvent('bike_upsert', 'bikeId', serializedBike.id, 'bikeData', serializedBike)
          bikesImportedCount++
        }
      }
    }

    if (importedCount > 0 || updatedCount > 0 || bikesImportedCount > 0) {
      this.saveState()
    }

    return {
      importedCount,
      updatedCount,
      skippedCount,
      bikesImportedCount,
      mergedDuplicatesCount,
      customers: touchedCustomers
    }
  }

  _ensureBikeForJob(habit) {
    if (!habit) return
    if (!Array.isArray(this.state.bikes)) this.state.bikes = []

    const bikeId = habit.bike || (habit.theBike && habit.theBike.id) || ''
    let existingBike = bikeId ? this.getBike(bikeId) : null

    if (habit.bikeRecord && typeof habit.bikeRecord === 'object') {
      const recId = habit.bikeRecord.id || bikeId || 'bike_' + habit.id
      const current = this.getBike(recId)
      if (!current) {
        existingBike = this._serializeBike({ ...habit.bikeRecord, id: recId })
        this.state.bikes.push(existingBike)
      } else {
        const mergedHistMap = new Map()
        ;[...(current.history || []), ...(habit.bikeRecord.history || [])].forEach((h) => {
          if (!h || !h.id) return
          const prev = mergedHistMap.get(h.id)
          if (
            !prev ||
            (h.signedOff && !prev.signedOff) ||
            (!prev.signedOff && (h.timestamp || 0) >= (prev.timestamp || 0))
          ) {
            mergedHistMap.set(h.id, h)
          }
        })
        current.make = habit.bikeRecord.make || current.make
        current.model = habit.bikeRecord.model || current.model
        current.color = habit.bikeRecord.color || current.color
        if (habit.bikeRecord.frameNumber) {
          current.frameNumber = habit.bikeRecord.frameNumber
        }
        current.notes = habit.bikeRecord.notes || current.notes
        const recCustName = String(habit.bikeRecord.customer?.name || '').trim()
        const recCustEmail = String(habit.bikeRecord.customer?.email || '').trim()
        const recPhone = (habit.bikeRecord.phone || habit.bikeRecord.customer?.phone || '').trim()
        if (recPhone && !current.phone) {
          current.phone = recPhone
        }
        if (recCustName || recPhone || recCustEmail) {
          if (!current.customer) current.customer = { name: '', phone: '', email: '' }
          if (
            recCustName &&
            (!current.customer.name || current.customer.name === 'Walk-In Customer')
          ) {
            current.customer.name = recCustName
          }
          if (recPhone && !current.customer.phone) current.customer.phone = recPhone
          if (recCustEmail && !current.customer.email) current.customer.email = recCustEmail
        }
        current.history = Array.from(mergedHistMap.values()).sort(
          (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
        )
        existingBike = current
      }
    }

    if (!existingBike && habit.theBike && (habit.theBike.make || habit.theBike.model)) {
      const makeLower = (habit.theBike.make || '').trim().toLowerCase()
      const modelLower = (habit.theBike.model || '').trim().toLowerCase()
      const custLower = (habit.customer?.name || '').trim().toLowerCase()
      existingBike = this.state.bikes.find(
        (b) =>
          (b.make || '').toLowerCase() === makeLower &&
          (b.model || '').toLowerCase() === modelLower &&
          (!custLower || !b.customer?.name || b.customer.name.toLowerCase() === custLower)
      )
      if (!existingBike) {
        const newBikeId =
          bikeId ||
          'bike_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
        existingBike = this._serializeBike({
          id: newBikeId,
          make: habit.theBike.make || '',
          model: habit.theBike.model || '',
          color: habit.theBike.color || habit.colorTheme || '#33B679',
          ...(habit.customerId ? { customerId: habit.customerId } : {}),
          customer: habit.customer || {
            name: '',
            phone: habit.phone || '',
            email: habit.email || ''
          },
          history: []
        })
        this.state.bikes.push(existingBike)
      }
    }

    if (existingBike) {
      if (habit.customerId && !existingBike.customerId) {
        existingBike.customerId = habit.customerId
      } else if (existingBike.customerId && !habit.customerId) {
        habit.customerId = existingBike.customerId
      }
      const bikePhone = (existingBike.phone || existingBike.customer?.phone || '').trim()
      const jobPhone = (habit.phone || habit.customer?.phone || '').trim()
      if (jobPhone && !bikePhone) {
        existingBike.phone = jobPhone
        if (!existingBike.customer) existingBike.customer = { name: '', phone: '', email: '' }
        if (!existingBike.customer.phone) existingBike.customer.phone = jobPhone
      }
      const resolvedPhone = jobPhone || bikePhone
      if (resolvedPhone) {
        if (!habit.phone) habit.phone = resolvedPhone
        if (!habit.customer) {
          habit.customer = { name: existingBike.customer?.name || '', phone: resolvedPhone, email: '' }
        } else if (!habit.customer.phone) {
          habit.customer.phone = resolvedPhone
        }
      }
      habit.bike = existingBike.id
      habit.theBike = {
        id: existingBike.id,
        make: existingBike.make,
        model: existingBike.model,
        color: existingBike.color,
        phone: existingBike.phone || existingBike.customer?.phone || ''
      }
      if (!habit.colorTheme) {
        habit.colorTheme = existingBike.color
      }
    }
  }

  /** Builds the shared domain fields serialized for both workshop state and per-job shares. */
  _serializeJobBase(habit) {
    const base = {
      id: habit.id,
      updatedAt: habit.updatedAt || Date.now(),
      type: habit.type || 'positive',
      description: habit.description || '',
      category: habit.category || 'Repair',
      createdAt: habit.createdAt || this.getTodayKey()
    }
    if (habit.createdByRole) base.createdByRole = habit.createdByRole
    if (habit.shopId) base.shopId = habit.shopId
    if (habit.shopName) base.shopName = habit.shopName
    if (habit.shopPublicKey) base.shopPublicKey = habit.shopPublicKey
    if (Number.isFinite(Number(habit.maxPrice)) && Number(habit.maxPrice) > 0) {
      base.maxPrice = Number(habit.maxPrice)
    }
    if (habit.signOff && typeof habit.signOff === 'object') {
      base.signOff = { ...habit.signOff }
    }
    if (habit.invoice && typeof habit.invoice === 'object') {
      base.invoice = { ...habit.invoice }
    }
    if (habit.walkInCustomerContactSyncAt) {
      base.walkInCustomerContactSyncAt = habit.walkInCustomerContactSyncAt
    }
    if (habit.loanerTag) {
      base.loanerTag = String(habit.loanerTag)
    }
    if (Array.isArray(habit.bookingTriage) && habit.bookingTriage.length > 0) {
      base.bookingTriage = habit.bookingTriage.map((t) => String(t))
    }
    if (Array.isArray(habit.deletedServiceIds) && habit.deletedServiceIds.length > 0) {
      base.deletedServiceIds = Array.from(new Set(habit.deletedServiceIds.filter(Boolean)))
    }
    if (Number(habit.chatClearedAt) > 0) {
      base.chatClearedAt = Number(habit.chatClearedAt)
    }
    if (habit.conversationEnded && typeof habit.conversationEnded === 'object') {
      base.conversationEnded = { ...habit.conversationEnded }
    }
    if (Array.isArray(habit.awaitingParts) && habit.awaitingParts.length > 0) {
      base.awaitingParts = habit.awaitingParts
        .map((p) => this._normalizeAwaitingPartEntry(p))
        .filter(Boolean)
    }
    if (habit.InProgress && (!habit.ToDo || String(habit.InProgress) > String(habit.ToDo))) {
      base.ToDo = habit.InProgress
    }
    STATUSES.forEach((st) => {
      if (habit[st] && (!base[st] || String(habit[st]) > String(base[st]))) base[st] = habit[st]
    })
    return base
  }

  _serializeHabit(habit, cutoffKey) {
    const h = {
      ...this._serializeJobBase(habit),
      name: habit.name || this.deriveNameFromId(habit.id),
      colorTheme:
        habit.colorTheme ||
        (habit.theBike && habit.theBike.color) ||
        this.getDefaultColorForId(habit.id)
    }

    if (habit.ownerPublicKey) h.ownerPublicKey = habit.ownerPublicKey
    if (habit.dailyTarget !== undefined && habit.dailyTarget !== 1) {
      h.dailyTarget = habit.dailyTarget
    }
    if (habit.theBike) h.theBike = habit.theBike
    if (habit.bike) h.bike = habit.bike
    if (habit.customerId) h.customerId = habit.customerId
    if (habit.customer) h.customer = habit.customer
    if (habit.phone !== undefined) h.phone = habit.phone
    if (habit.email !== undefined) h.email = habit.email
    if (habit.forCustomer) h.forCustomer = habit.forCustomer
    if (Array.isArray(habit.services)) h.services = habit.services
    if (habit.due !== undefined) h.due = habit.due
    if (habit.dueAtShop !== undefined) h.dueAtShop = habit.dueAtShop
    if (habit.booking && typeof habit.booking === 'object') {
      h.booking = { ...habit.booking }
    }
    if (habit.shopBilling && typeof habit.shopBilling === 'object') {
      h.shopBilling = { ...habit.shopBilling }
    }
    if (habit.status !== undefined) h.status = habit.status
    if (habit.chatDraft) h.chatDraft = String(habit.chatDraft)
    if (habit.chat && typeof habit.chat === 'object') h.chat = habit.chat
    if (habit.parentId) h.parentId = habit.parentId
    if (habit.parentDependency && habit.parentDependency !== 'none') {
      h.parentDependency = habit.parentDependency
    }
    if (habit.sharing) h.sharing = habit.sharing
    if (habit._lastUploadedDataHash) h._lastUploadedDataHash = habit._lastUploadedDataHash
    if (Array.isArray(habit._notifiedChatMessageIds)) {
      h._notifiedChatMessageIds = habit._notifiedChatMessageIds
    }

    if (habit.logs) {
      const cleanLogs = {}
      let hasLogs = false
      Object.keys(habit.logs).forEach((dateKey) => {
        if (cutoffKey && dateKey < cutoffKey) return
        const log = habit.logs[dateKey]
        if (!log) return
        const count = typeof log === 'number' ? log : typeof log.count === 'number' ? log.count : 0
        const note = typeof log === 'object' ? (log.note || '').trim() : ''
        const status = typeof log === 'object' ? log.status : undefined
        if (count > 0 || note !== '' || status) {
          hasLogs = true
          const logData = { count }
          if (note !== '') logData.note = note
          if (status) logData.status = status
          if (log.unverified) logData.unverified = true
          cleanLogs[dateKey] = logData
        } else {
          hasLogs = true
          cleanLogs[dateKey] = { count: 0 }
        }
      })
      if (hasLogs || cutoffKey) h.logs = cleanLogs
    }

    return h
  }

  splitPayloadIntoBuckets(payload) {
    return splitPayloadIntoBucketsCore(payload || this.getPayloadFromState(), this.CURRENT_YEAR)
  }

  assembleBucketsIntoPayload(bucketMap = {}) {
    return assembleBucketsIntoPayloadCore(bucketMap, this.CURRENT_YEAR)
  }

  getPayloadFromState() {
    const deleted =
      this.state && this.state.deletedJobIds ? this.state.deletedJobIds : []
    const deletedBikes =
      this.state && this.state.deletedBikeIds ? this.state.deletedBikeIds : []
    const deletedCustomers =
      this.state && this.state.deletedCustomerIds ? this.state.deletedCustomerIds : []
    const deletedParts =
      this.state && this.state.deletedPartIds ? this.state.deletedPartIds : []
    const deletedShopPages =
      this.state && this.state.deletedShopPageIds ? this.state.deletedShopPageIds : []
    const jobs = this.state && Array.isArray(this.state.jobs) ? this.state.jobs : []
    const bikes = this.state && this.state.bikes ? this.state.bikes : []
    const customers =
      this.state && Array.isArray(this.state.customers) ? this.state.customers : []
    const parts = this.state && Array.isArray(this.state.parts) ? this.state.parts : []
    const shopPages =
      this.state && Array.isArray(this.state.shopPages) ? this.state.shopPages : []
    const updateLog = this.pruneUpdateLog()
    const serializedJobs = jobs.map((h) => this._serializeHabit(h))
    const serializedBikes = bikes.map((b) => this._serializeBike(b)).filter(Boolean)
    const serializedCustomers = customers.map((c) => this._serializeCustomer(c)).filter(Boolean)
    const serializedParts = parts.map((p) => this._serializePart(p)).filter(Boolean)
    const serializedShopPages = shopPages.map((sp) => this._serializeShopPage(sp)).filter(Boolean)
    return {
      version: 3,
      updatedAt:
        this.state && typeof this.state.updatedAt === 'number'
          ? this.state.updatedAt
          : 0,
      role: this.state ? this.state.role || null : null,
      profile:
        this.state && this.state.profile
          ? { ...this.state.profile }
          : {
              displayName: '',
              ownerName: '',
              shopName: '',
              shopId: '',
              phone: '',
              email: '',
              openingHours: ''
            },
      selectedShopId: this.state && this.state.selectedShopId ? this.state.selectedShopId : '',
      selectedShopPublicKey:
        this.state && this.state.selectedShopPublicKey ? this.state.selectedShopPublicKey : '',
      ...(this.state && this.state.selectedShopInfo
        ? { selectedShopInfo: { ...this.state.selectedShopInfo } }
        : {}),
      customerLocation: this.getCustomerLocation(),
      bikes: serializedBikes,
      deletedBikeIds: deletedBikes.length > 0 ? Array.from(new Set(deletedBikes)) : [],
      customers: serializedCustomers,
      deletedCustomerIds:
        deletedCustomers.length > 0 ? Array.from(new Set(deletedCustomers)) : [],
      parts: serializedParts,
      privateParts:
        this.state && this.state.privateParts && typeof this.state.privateParts === 'object'
          ? { ...this.state.privateParts }
          : {},
      deletedPartIds: deletedParts.length > 0 ? Array.from(new Set(deletedParts)) : [],
      shopPages: serializedShopPages,
      deletedShopPageIds:
        deletedShopPages.length > 0 ? Array.from(new Set(deletedShopPages)) : [],
      jobs: serializedJobs,
      deletedJobIds: deleted.length > 0 ? Array.from(new Set(deleted)) : [],
      ...(Array.isArray(this.state?.directChats) && this.state.directChats.length > 0
        ? { directChats: this.state.directChats.map((dc) => this._serializeDirectChat(dc)).filter(Boolean) }
        : {}),
      ...(Array.isArray(this.state?.deletedDirectChatIds) && this.state.deletedDirectChatIds.length > 0
        ? { deletedDirectChatIds: Array.from(new Set(this.state.deletedDirectChatIds)) }
        : {}),
      updateLog,
      remoteHashHistory:
        this.state && this.state.remoteHashHistory
          ? this.state.remoteHashHistory.slice(0, 30)
          : [],
      selectedJobId:
        this.state && (this.state.selectedJobId || this.state.selectedHabitId)
          ? this.state.selectedJobId || this.state.selectedHabitId
          : 'all',
      selectedYear:
        this.state && this.state.selectedYear ? this.state.selectedYear : this.CURRENT_YEAR,
      showQuickLogOnStartup:
        this.state && this.state.showQuickLogOnStartup
          ? this.state.showQuickLogOnStartup
          : false,
      backgroundSync: Boolean(this.state && this.state.backgroundSync),
      dayBoundaryMode:
        this.state && this.state.dayBoundaryMode ? this.state.dayBoundaryMode : 'midnight',
      allPreferences: (() => {
        const basePrefs =
          this.state && this.state.allPreferences
            ? { ...this.state.allPreferences }
            : {
                sortOrder: 'manual',
                sortReverse: false,
                showStreak: false,
                showCount: true,
                showDuration: false,
                description: ''
              }
        const syncedFeatureOpts = this._serializeFeatureOptionsForSync()
        if (syncedFeatureOpts) {
          basePrefs.featureOptions = syncedFeatureOpts
        } else {
          delete basePrefs.featureOptions
        }
        return basePrefs
      })()
    }
  }

  applyPayloadToState(parsed) {
    if (!parsed) return
    this._lastLoadedRawJson = null
    if (!this.state) this.state = createInitialState()

    if (parsed.role !== undefined) {
      this.state.role = parsed.role === null ? null : normalizeRole(parsed.role)
    }
    if (parsed.profile && typeof parsed.profile === 'object') {
      const shopLabel = String(parsed.profile.shopName || '').trim()
      const inferredOwnerName =
        String(parsed.profile.ownerName || '').trim() ||
        (this.state.role === 'shop' &&
        shopLabel &&
        !isBlankOrGenericDisplayName(parsed.profile.displayName)
          ? String(parsed.profile.displayName || '').trim()
          : '')
      const restoredRoleNames = normalizeRoleNames(parsed.profile.roleNames)
      if (
        this.state.role === 'shop' &&
        !isBlankOrGenericDisplayName(parsed.profile.displayName) &&
        !restoredRoleNames.shop
      ) {
        restoredRoleNames.shop = String(parsed.profile.displayName || '').trim()
      } else if (inferredOwnerName && !restoredRoleNames.shop) {
        restoredRoleNames.shop = inferredOwnerName
      }
      this.state.profile = {
        displayName: parsed.profile.displayName || '',
        ownerName: inferredOwnerName,
        staffNames: normalizeStaffNames(parsed.profile.staffNames),
        roleNames: restoredRoleNames,
        shopName: shopLabel,
        shopId:
          parsed.profile.shopId ||
          (this.state.role === 'shop' && shopLabel ? slugifyShopId(shopLabel) : ''),
        phone: parsed.profile.phone || '',
        email: parsed.profile.email || '',
        openingHours: parsed.profile.openingHours || '',
        geohash: normalizeGeohash(parsed.profile.geohash || '', 8),
        businessAddress: parsed.profile.businessAddress || '',
        vatNumber: parsed.profile.vatNumber || '',
        paymentTerms: parsed.profile.paymentTerms || '',
        bookingEncryptionPublicKey: parsed.profile.bookingEncryptionPublicKey || '',
        bookingEncryptionPrivateKeyJwk: parsed.profile.bookingEncryptionPrivateKeyJwk || '',
        instantBookingEnabled: Boolean(parsed.profile.instantBookingEnabled),
        instantBookingSince: parsed.profile.instantBookingEnabled
          ? String(parsed.profile.instantBookingSince || '').trim()
          : '',
        instantBookingUpdatedAt: Number(parsed.profile.instantBookingUpdatedAt || 0) || 0,
        ...(parsed.profile.lastPublicPublishAt
          ? { lastPublicPublishAt: parsed.profile.lastPublicPublishAt }
          : {})
      }
    }

    if (parsed.remoteHashHistory && Array.isArray(parsed.remoteHashHistory)) {
      const mergedHashes = []
      const seenHashes = new Set()
      ;[...(this.state.remoteHashHistory || []), ...parsed.remoteHashHistory].forEach((item) => {
        const hashStr =
          typeof item === 'string' ? item : item && typeof item.hash === 'string' ? item.hash : ''
        if (!hashStr || seenHashes.has(hashStr)) return
        seenHashes.add(hashStr)
        mergedHashes.push(hashStr)
      })
      this.state.remoteHashHistory = mergedHashes.slice(-50)
    }

    const incomingDeletedBikes = parsed.deletedBikeIds || []
    if (incomingDeletedBikes.length > 0) {
      this.state.deletedBikeIds = Array.from(
        new Set([...(this.state.deletedBikeIds || []), ...incomingDeletedBikes])
      )
    }
    const deletedBikesSet =
      this.state.deletedBikeIds && this.state.deletedBikeIds.length > 0
        ? new Set(this.state.deletedBikeIds)
        : null

    let rawBikes = Array.isArray(parsed.bikes) ? parsed.bikes : []
    if (deletedBikesSet) {
      rawBikes = rawBikes.filter((b) => b && b.id && !deletedBikesSet.has(b.id))
    }
    this.state.bikes = rawBikes.map((b) => this._serializeBike(b)).filter(Boolean)

    const incomingDeletedCustomers = parsed.deletedCustomerIds || []
    if (incomingDeletedCustomers.length > 0) {
      this.state.deletedCustomerIds = Array.from(
        new Set([...(this.state.deletedCustomerIds || []), ...incomingDeletedCustomers])
      )
    }
    const deletedCustomersSet =
      this.state.deletedCustomerIds && this.state.deletedCustomerIds.length > 0
        ? new Set(this.state.deletedCustomerIds)
        : null

    let rawCustomers = Array.isArray(parsed.customers) ? parsed.customers : []
    if (deletedCustomersSet) {
      rawCustomers = rawCustomers.filter((c) => c && c.id && !deletedCustomersSet.has(c.id))
    }
    this.state.customers = rawCustomers.map((c) => this._serializeCustomer(c)).filter(Boolean)

    const incomingDeletedParts = parsed.deletedPartIds || []
    if (incomingDeletedParts.length > 0) {
      this.state.deletedPartIds = Array.from(
        new Set([...(this.state.deletedPartIds || []), ...incomingDeletedParts])
      )
    }
    const deletedPartsSet =
      this.state.deletedPartIds && this.state.deletedPartIds.length > 0
        ? new Set(this.state.deletedPartIds)
        : null

    let rawParts = Array.isArray(parsed.parts) ? parsed.parts : []
    if (deletedPartsSet) {
      rawParts = rawParts.filter((p) => p && p.id && !deletedPartsSet.has(p.id))
    }
    this.state.parts = rawParts.map((p) => this._serializePart(p)).filter(Boolean)

    const restoredPrivateParts = {}
    if (parsed.privateParts && typeof parsed.privateParts === 'object') {
      Object.entries(parsed.privateParts).forEach(([pid, pval]) => {
        if (deletedPartsSet && deletedPartsSet.has(pid)) return
        const s = this._serializePrivatePart(pval, pid, pval?.shopId)
        if (s) restoredPrivateParts[pid] = s
      })
    }
    this.state.parts.forEach((p) => {
      if (
        !restoredPrivateParts[p.id] &&
        (p.cost || p.lastOrder || p.orderedBy || p.supplierId || p.supplierPartNo || p.barcode || p.internalNotes)
      ) {
        const s = this._serializePrivatePart(p, p.id, p.shopId)
        if (s) restoredPrivateParts[p.id] = s
      }
    })
    this.state.privateParts = restoredPrivateParts

    if (parsed.selectedShopId !== undefined) {
      this.state.selectedShopId = String(parsed.selectedShopId || '').trim()
    }
    if (parsed.selectedShopPublicKey !== undefined) {
      this.state.selectedShopPublicKey = String(parsed.selectedShopPublicKey || '').trim()
    }
    if (parsed.selectedShopInfo !== undefined) {
      this.state.selectedShopInfo =
        parsed.selectedShopInfo &&
        typeof parsed.selectedShopInfo === 'object' &&
        parsed.selectedShopInfo.shopId
          ? {
              shopId: String(parsed.selectedShopInfo.shopId || '').trim(),
              shopName: String(parsed.selectedShopInfo.shopName || '').trim(),
              openingHours: String(parsed.selectedShopInfo.openingHours || '').trim(),
              phone: String(parsed.selectedShopInfo.phone || '').trim(),
              geohash: normalizeGeohash(parsed.selectedShopInfo.geohash || '', 8),
              ...(parsed.selectedShopInfo.bookingEncryptionPublicKey
                ? {
                    bookingEncryptionPublicKey: String(
                      parsed.selectedShopInfo.bookingEncryptionPublicKey
                    ).trim()
                  }
                : {}),
              instantBookingEnabled: Boolean(parsed.selectedShopInfo.instantBookingEnabled),
              instantBookingSince: String(parsed.selectedShopInfo.instantBookingSince || '').trim(),
              instantBookingUpdatedAt: Number(parsed.selectedShopInfo.instantBookingUpdatedAt || 0) || 0,
              verifiedShop: Boolean(parsed.selectedShopInfo.verifiedShop),
              verifiedCustomerCount: Number(parsed.selectedShopInfo.verifiedCustomerCount || 0) || 0
            }
          : null
    } else if (!this.state.selectedShopId) {
      this.state.selectedShopInfo = null
    }
    if (parsed.customerLocation && typeof parsed.customerLocation === 'object') {
      this.state.customerLocation = {
        geohash: normalizeGeohash(parsed.customerLocation.geohash || '', 8),
        autoUpdateOnVisit: Boolean(parsed.customerLocation.autoUpdateOnVisit),
        autoDownloadNearby: Boolean(parsed.customerLocation.autoDownloadNearby),
        radiusKm:
          Number(parsed.customerLocation.radiusKm) > 0
            ? Number(parsed.customerLocation.radiusKm)
            : 15,
        updatedAt:
          typeof parsed.customerLocation.updatedAt === 'number'
            ? parsed.customerLocation.updatedAt
            : 0
      }
    }

    const incomingDeletedShopPages = parsed.deletedShopPageIds || []
    if (incomingDeletedShopPages.length > 0) {
      this.state.deletedShopPageIds = Array.from(
        new Set([...(this.state.deletedShopPageIds || []), ...incomingDeletedShopPages])
      )
    }
    const deletedShopPagesSet =
      this.state.deletedShopPageIds && this.state.deletedShopPageIds.length > 0
        ? new Set(this.state.deletedShopPageIds)
        : null

    let rawShopPages = Array.isArray(parsed.shopPages) ? parsed.shopPages : []
    if (deletedShopPagesSet) {
      rawShopPages = rawShopPages.filter((sp) => sp && sp.id && !deletedShopPagesSet.has(sp.id))
    }
    this.state.shopPages = rawShopPages.map((sp) => this._serializeShopPage(sp)).filter(Boolean)

    const incomingDeleted = parsed.deletedJobIds || parsed.deletedHabitIds || []
    if (incomingDeleted.length > 0) {
      this.state.deletedJobIds = Array.from(
        new Set([...(this.state.deletedJobIds || []), ...incomingDeleted])
      )
    }

    const deletedSet =
      this.state.deletedJobIds && this.state.deletedJobIds.length > 0
        ? new Set(this.state.deletedJobIds)
        : null

    let rawJobs = Array.isArray(parsed.jobs)
      ? parsed.jobs
      : Array.isArray(parsed.habits)
        ? parsed.habits
        : []
    if (deletedSet) {
      rawJobs = rawJobs.filter((h) => h && h.id && !deletedSet.has(h.id))
    }

    this.state.jobs = rawJobs.map((h) => {
      const id = h.id
      const derivedName = this.deriveNameFromId(id)
      const derivedColor = this.getDefaultColorForId(id)

      const restoredLogs = {}
      if (h.logs) {
        Object.keys(h.logs).forEach((dateKey) => {
          const entry = h.logs[dateKey]
          if (typeof entry === 'number') {
            restoredLogs[dateKey] = { count: entry, note: '' }
          } else if (entry && typeof entry === 'object') {
            restoredLogs[dateKey] = {
              count: entry.count || 0,
              note: entry.note || '',
              unverified: Boolean(entry.unverified)
            }
            if (entry.status) restoredLogs[dateKey].status = entry.status
          }
        })
      }

      const linkedBike = h.bike ? this.getBike(h.bike) : null
      const theBike = h.theBike || {
        id: linkedBike ? linkedBike.id : h.bike || '',
        make: linkedBike ? linkedBike.make : '',
        model: linkedBike ? linkedBike.model : '',
        color: linkedBike ? linkedBike.color : h.colorTheme || derivedColor
      }

      const customer = h.customer || {
        name: h.forCustomer?.name || '',
        phone: h.phone || h.forCustomer?.phone || '',
        email: h.email || h.forCustomer?.email || ''
      }

      const habitObj = {
        id,
        name:
          h.name ||
          (theBike.make || theBike.model
            ? `${theBike.make} ${theBike.model}`.trim()
            : derivedName),
        type: h.type || 'positive',
        description: h.description || '',
        category: h.category || 'Repair',
        colorTheme: h.colorTheme || theBike.color || derivedColor,
        dailyTarget: h.dailyTarget || 1,
        parentId: h.parentId || null,
        parentDependency: h.parentDependency || 'none',
        createdByRole: h.createdByRole || '',
        shopId: h.shopId || '',
        shopName: h.shopName || '',
        ...(h.shopPublicKey ? { shopPublicKey: h.shopPublicKey } : {}),
        ...(h.ownerPublicKey ? { ownerPublicKey: h.ownerPublicKey } : {}),
        ...(h.forCustomer ? { forCustomer: h.forCustomer } : {}),
        createdAt: h.createdAt || this.getTodayKey(),
        updatedAt: typeof h.updatedAt === 'number' ? h.updatedAt : Date.now(),
        ...(h.booking && typeof h.booking === 'object' ? { booking: { ...h.booking } } : {}),
        ...(h.signOff && typeof h.signOff === 'object' ? { signOff: { ...h.signOff } } : {}),
        ...(h.invoice && typeof h.invoice === 'object' ? { invoice: { ...h.invoice } } : {}),
        ...(h.shopBilling && typeof h.shopBilling === 'object'
          ? { shopBilling: { ...h.shopBilling } }
          : {}),
        ...(h.loanerTag ? { loanerTag: String(h.loanerTag) } : {}),
        ...(Array.isArray(h.bookingTriage) && h.bookingTriage.length > 0
          ? { bookingTriage: h.bookingTriage.map((t) => String(t)) }
          : {}),
        logs: restoredLogs,
        theBike,
        bike: h.bike || theBike.id || '',
        ...(h.customerId ? { customerId: h.customerId } : {}),
        customer,
        phone: h.phone || customer.phone || '',
        email: h.email || customer.email || '',
        services: Array.isArray(h.services) ? h.services : [],
        ...(Number.isFinite(Number(h.maxPrice)) && Number(h.maxPrice) > 0
          ? { maxPrice: Number(h.maxPrice) }
          : {}),
        due: h.due || '',
        dueAtShop: h.dueAtShop || '',
        ...(Number(h.chatClearedAt) > 0 ? { chatClearedAt: Number(h.chatClearedAt) } : {}),
        ...(h.conversationEnded && typeof h.conversationEnded === 'object'
          ? { conversationEnded: { ...h.conversationEnded } }
          : {}),
        ...(Array.isArray(h.awaitingParts) && h.awaitingParts.length > 0
          ? {
              awaitingParts: h.awaitingParts
                .map((p) => this._normalizeAwaitingPartEntry(p))
                .filter(Boolean)
            }
          : {}),
        ...(typeof h.chatDraft === 'string' && h.chatDraft
          ? { chatDraft: h.chatDraft }
          : {}),
        chat: h.chat && typeof h.chat === 'object' ? h.chat : {}
      }

      if (h.bikeRecord) {
        habitObj.bikeRecord = h.bikeRecord
      }

      if (h.InProgress && (!h.ToDo || String(h.InProgress) > String(h.ToDo))) {
        habitObj.ToDo = h.InProgress
      }
      STATUSES.forEach((st) => {
        if (h[st] && (!habitObj[st] || String(h[st]) > String(habitObj[st]))) habitObj[st] = h[st]
      })
      if (!STATUSES.some((st) => habitObj[st])) {
        const normalizedInit = typeof h.status === 'string' ? normalizeJobStatus(h.status) : null
        const initStatus = normalizedInit || 'Booked'
        habitObj[initStatus] = hashNow()
      }
      habitObj.status = getStatus(habitObj)

      if (h.sharing) habitObj.sharing = h.sharing
      if (Array.isArray(h.deletedServiceIds) && h.deletedServiceIds.length > 0) {
        habitObj.deletedServiceIds = Array.from(new Set(h.deletedServiceIds.filter(Boolean)))
      }
      if (h._lastUploadedDataHash) habitObj._lastUploadedDataHash = h._lastUploadedDataHash
      if (Array.isArray(h._notifiedChatMessageIds)) {
        habitObj._notifiedChatMessageIds = h._notifiedChatMessageIds
      }
      this._ensureBikeForJob(habitObj)
      return habitObj
    })

    if (!this._lastKnownJobServiceIds) this._lastKnownJobServiceIds = new Map()
    this._lastKnownJobServiceIds.clear()
    this.state.jobs.forEach((j) => {
      if (!j || !j.id) return
      const svcIds = new Set(
        (Array.isArray(j.services) ? j.services : []).map((s) => s && s.id).filter(Boolean)
      )
      this._lastKnownJobServiceIds.set(j.id, svcIds)
    })

    this.backfillCustomersFromBikesAndJobs()

    const incomingDeletedDirect = parsed.deletedDirectChatIds || []
    if (incomingDeletedDirect.length > 0) {
      this.state.deletedDirectChatIds = Array.from(
        new Set([...(this.state.deletedDirectChatIds || []), ...incomingDeletedDirect])
      )
    }
    const deletedDirectSet =
      this.state.deletedDirectChatIds && this.state.deletedDirectChatIds.length > 0
        ? new Set(this.state.deletedDirectChatIds)
        : null
    let rawDirectChats = Array.isArray(parsed.directChats) ? parsed.directChats : []
    if (deletedDirectSet) {
      rawDirectChats = rawDirectChats.filter((dc) => dc && dc.id && !deletedDirectSet.has(dc.id))
    }
    this.state.directChats = rawDirectChats
      .map((dc) => this._serializeDirectChat(dc))
      .filter(Boolean)

    if (Array.isArray(parsed.updateLog)) {
      this.state.updateLog = parsed.updateLog
    }
    const resolvedSelectedJobId = parsed.selectedJobId || parsed.selectedHabitId || 'all'
    this.state.selectedJobId = resolvedSelectedJobId
    this.state.selectedHabitId = resolvedSelectedJobId
    this.state.selectedYear = parsed.selectedYear || this.CURRENT_YEAR
    this.state.showQuickLogOnStartup = Boolean(parsed.showQuickLogOnStartup)
    if (parsed.backgroundSync !== undefined) {
      this.state.backgroundSync = Boolean(parsed.backgroundSync)
    }
    if (parsed.dayBoundaryMode !== undefined) {
      this.state.dayBoundaryMode = String(parsed.dayBoundaryMode || 'midnight')
    }
    if (parsed.allPreferences && typeof parsed.allPreferences === 'object') {
      const existingLocalStore = this._readFeatureOptionStore()
      this.state.allPreferences = {
        ...(this.state.allPreferences || {
          sortOrder: 'manual',
          sortReverse: false,
          showStreak: false,
          showCount: true,
          showDuration: false,
          description: ''
        }),
        ...parsed.allPreferences
      }
      const syncedNotif = this.state.allPreferences.notificationPrefs
      if (syncedNotif && typeof syncedNotif === 'object' && typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(
            STORAGE_KEYS.NOTIFICATION_PREFS,
            JSON.stringify({
              ready: syncedNotif.ready !== false,
              awaitingCustomer: syncedNotif.awaitingCustomer !== false,
              messages: syncedNotif.messages !== false,
              bookingUpdates: syncedNotif.bookingUpdates !== false
            })
          )
        } catch {
          // ignore storage errors
        }
      }
      const incomingFeatureOpts = parsed.allPreferences.featureOptions
      const mergedStore = this._normalizeFeatureOptionStore(existingLocalStore)
      if (incomingFeatureOpts && typeof incomingFeatureOpts === 'object') {
        const inScopes =
          incomingFeatureOpts.syncScopes && typeof incomingFeatureOpts.syncScopes === 'object'
            ? incomingFeatureOpts.syncScopes
            : {}
        const inTs =
          incomingFeatureOpts.keyUpdatedAt && typeof incomingFeatureOpts.keyUpdatedAt === 'object'
            ? incomingFeatureOpts.keyUpdatedAt
            : {}
        Object.keys(DEFAULT_FEATURE_OPTIONS).forEach((k) => {
          const isIncomingSynced = inScopes[k] === 'sync' && incomingFeatureOpts[k] !== undefined
          if (!isIncomingSynced) return
          const rTs = Number(inTs[k] || incomingFeatureOpts.updatedAt || 0) || 0
          const lTs = Number(mergedStore.keyUpdatedAt[k] || 0) || 0
          if (mergedStore.syncScopes[k] === 'sync') {
            if (rTs >= lTs) {
              mergedStore.values[k] = Boolean(incomingFeatureOpts[k])
              mergedStore.keyUpdatedAt[k] = Math.max(lTs, rTs)
            }
          } else if (lTs === 0) {
            mergedStore.values[k] = Boolean(incomingFeatureOpts[k])
            mergedStore.syncScopes[k] = 'sync'
            mergedStore.keyUpdatedAt[k] = rTs
          }
        })
        mergedStore.updatedAt = Math.max(
          Number(mergedStore.updatedAt || 0) || 0,
          Number(incomingFeatureOpts.updatedAt || 0) || 0
        )
      }
      this._persistFeatureOptionStore(mergedStore)
    }
    this.state.updatedAt =
      typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
    this.emitChange('apply')
  }

  needsAsyncHydration() {
    if (typeof localStorage === 'undefined' || typeof indexedDB === 'undefined') return false
    try {
      const savedEngine =
        localStorage.getItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
        localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.STORAGE_ENGINE)
      const hasLocalCopy = Boolean(
        localStorage.getItem(this.STORAGE_KEY) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.STATE)
      )
      return savedEngine === 'indexedDB' && !hasLocalCopy && !this._idbHydrated
    } catch {
      return false
    }
  }

  loadState() {
    try {
      if (typeof localStorage === 'undefined') return this.state
      const savedEngine =
        localStorage.getItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
        localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.STORAGE_ENGINE)
      if (savedEngine === 'indexedDB' || savedEngine === 'localStorage') {
        this.activeStorageEngine = savedEngine
      }
      const raw =
        localStorage.getItem(this.STORAGE_KEY) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.STATE)
      if (raw) {
        if (raw === this._lastLoadedRawJson) {
          return this.state
        }
        this.applyPayloadToState(JSON.parse(raw))
        this._lastLoadedRawJson = raw
      } else if (
        this.activeStorageEngine === 'indexedDB' &&
        !this._idbHydrated &&
        typeof indexedDB !== 'undefined'
      ) {
        this.IndexedDBDriver.getItem(this.STORAGE_KEY)
          .then((idbRaw) => {
            this._idbHydrated = true
            if (idbRaw) {
              const parsed = typeof idbRaw === 'string' ? JSON.parse(idbRaw) : idbRaw
              this.applyPayloadToState(parsed)
            }
          })
          .catch(() => {})
      }
    } catch (e) {
      console.error('Failed synchronous loadState:', e)
    }
    return this.state
  }

  loadStateAsync() {
    if (this.activeStorageEngine === 'indexedDB' && this._idbHydrated) {
      return Promise.resolve(this.state)
    }
    if (this.activeStorageEngine === 'localStorage' && typeof localStorage !== 'undefined') {
      try {
        const rawLocal =
          localStorage.getItem(this.STORAGE_KEY) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.STATE)
        if (rawLocal && rawLocal === this._lastLoadedRawJson) {
          return Promise.resolve(this.state)
        }
      } catch {
        // fall through to driver
      }
    }
    const driver = this.getDriver()
    return driver
      .getItem(this.STORAGE_KEY)
      .then((raw) => {
        if (this.activeStorageEngine === 'indexedDB') {
          this._idbHydrated = true
        }
        if (raw) {
          if (typeof raw === 'string' && raw === this._lastLoadedRawJson) {
            return this.state
          }
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
          this.applyPayloadToState(parsed)
          if (typeof raw === 'string') {
            this._lastLoadedRawJson = raw
          }
        } else {
          this.loadState()
        }
        return this.state
      })
      .catch(() => this.loadState())
  }

  saveState(skipRemoteSync = false) {
    if (!this.state) return
    if (!skipRemoteSync) {
      const now = Date.now()
      const prevTs = Number(this.state.updatedAt || 0) || 0
      this.state.updatedAt = prevTs >= now ? prevTs + 1 : now
    }
    const payload = this.getPayloadFromState()
    const payloadStr = JSON.stringify(payload)

    const estimatedBytes = this.getLocalStorageUsageBytes(payloadStr)
    const isRunningOutOfSpace = estimatedBytes >= this.localStorageQuotaThresholdBytes

    if (this.activeStorageEngine === 'localStorage' && isRunningOutOfSpace) {
      this.autoMigrateToIndexedDB(payloadStr, 'low_space_threshold')
      if (!skipRemoteSync) {
        if (this.SyncManager && typeof this.SyncManager.isTargetEnabled === 'function') {
          if (
            this.SyncManager.isTargetEnabled('firestore') ||
            this.SyncManager.isTargetEnabled('localLan')
          ) {
            this.SyncManager.broadcastWriteDebounced(null, 300)
          }
        }
        if (
          this.SyncTargets &&
          this.SyncTargets.Firestore &&
          typeof this.SyncTargets.Firestore.syncAllSharedHabits === 'function'
        ) {
          this.SyncTargets.Firestore.syncAllSharedHabits()
        }
      }
      this.emitChange('save')
      return
    }

    let quotaTriggeredMigration = false
    if (typeof localStorage !== 'undefined') {
      if (!isRunningOutOfSpace) {
        try {
          localStorage.setItem(this.STORAGE_KEY, payloadStr)
          localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, this.activeStorageEngine)
          this._lastLoadedRawJson = payloadStr
        } catch (e) {
          if (this.activeStorageEngine === 'localStorage' || this.isQuotaExceededError(e)) {
            quotaTriggeredMigration = true
            this.autoMigrateToIndexedDB(payloadStr, 'quota_exceeded')
          } else {
            console.warn('LocalStorage save fallback warning:', e)
          }
        }
      } else {
        try {
          localStorage.removeItem(this.STORAGE_KEY)
          localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, 'indexedDB')
        } catch (e) {
          // ignore
        }
      }
    }

    if (!skipRemoteSync) {
      if (this.SyncManager && typeof this.SyncManager.isTargetEnabled === 'function') {
        if (
          this.SyncManager.isTargetEnabled('firestore') ||
          this.SyncManager.isTargetEnabled('localLan')
        ) {
          // Pass null so the debounced flush always encrypts the freshest post-merge state.
          this.SyncManager.broadcastWriteDebounced(null, 300)
        }
      }
      if (
        this.SyncTargets &&
        this.SyncTargets.Firestore &&
        typeof this.SyncTargets.Firestore.syncAllSharedHabits === 'function'
      ) {
        this.SyncTargets.Firestore.syncAllSharedHabits()
      }
    }

    if (!quotaTriggeredMigration) {
      const driver = this.getDriver()
      driver.setItem(this.STORAGE_KEY, payloadStr).catch((err) => {
        if (this.activeStorageEngine === 'localStorage' && this.isQuotaExceededError(err)) {
          this.autoMigrateToIndexedDB(payloadStr, 'quota_exceeded')
        } else {
          console.error('Failed to save state to driver:', err)
        }
      })
    }
    this.emitChange('save')
  }

  isJobSignedOff(job) {
    return Boolean(job && job.signOff && job.signOff.signedAt && job.signOff.signature)
  }

  isJobCollected(job) {
    if (!job) return false
    const st = getStatus(job)
    return st === 'Collected' || st === 'filed'
  }

  _signOffServiceKeys(services) {
    const list = Array.isArray(services) ? services : []
    return list
      .map((srv) =>
        JSON.stringify({
          title: String(srv?.title || '').trim(),
          type: String(srv?.type || 'service').trim(),
          num: Number(srv?.num || 1) || 1,
          price: Math.round((Number(srv?.price || 0) || 0) * 100) / 100
        })
      )
      .sort()
  }

  isSignOffStaleForJob(job) {
    if (!this.isJobSignedOff(job)) return false
    const currentKeys = this._signOffServiceKeys(job.services)
    const signedKeys = this._signOffServiceKeys(job.signOff.services)
    if (currentKeys.length !== signedKeys.length) return true
    if (currentKeys.some((key, idx) => key !== signedKeys[idx])) return true
    if (String(job.signOff.invoiceNumber || '') !== String(job.invoice?.invoiceNumber || '')) {
      return true
    }
    return false
  }

  _clearStaleSignOff(job) {
    if (!job || !this.isJobSignedOff(job)) return false
    delete job.signOff
    const bikeId = job.bike || (job.theBike && job.theBike.id) || ''
    const bike = bikeId ? this.getBike(bikeId) : null
    if (bike && Array.isArray(bike.history)) {
      const nextHistory = bike.history.filter(
        (h) => h && !(h.id === `signoff_${job.id}` || (h.jobId === job.id && h.signedOff))
      )
      if (nextHistory.length !== bike.history.length) {
        bike.history = nextHistory
        if (Array.isArray(bike.reminders)) {
          bike.reminders = bike.reminders.filter((r) => r && r.id !== `rem_signoff_${job.id}`)
        }
        bike.updatedAt = Math.max(Number(bike.updatedAt || 0) || 0, Date.now())
        this.recordUpdateEvent({
          type: 'bike_upsert',
          bikeId: bike.id,
          bikeData: this._serializeBike(bike)
        })
      }
    }
    return true
  }

  isJobLockedForCustomer(job, role = this.state?.role) {
    if (!job) return false
    const activeRole = role !== undefined ? role : this.state?.role
    if (activeRole !== 'customer') return false
    if (job.sharing && job.sharing.readOnly) return true
    if (this.isJobSignedOff(job)) return true
    if (job.booking && job.booking.status === 'accepted' && !job.booking.selfBooked) {
      return true
    }
    return false
  }

  isJobWorkLocked(job, role = this.state?.role) {
    if (!job) return false
    if (job.sharing && job.sharing.readOnly) return true
    if (this.isJobCollected(job)) return true
    return this.isJobLockedForCustomer(job, role)
  }

  canUpdateJobStatusTo(job, rawTargetStatus, role = this.state?.role) {
    const targetStatus = normalizeJobStatus(rawTargetStatus)
    if (!job || !targetStatus) return false
    const activeRole = role !== undefined ? role : this.state?.role
    if (job.sharing && job.sharing.readOnly) return false
    if (this.isJobLockedForCustomer(job, activeRole)) return false
    const current = getStatus(job)
    if (current === 'Collected' || current === 'filed') {
      if (activeRole === 'customer') return false
      return current === 'Collected' && targetStatus === 'filed'
    }
    return true
  }

  _isWalkInCustomerSetupWindow(job) {
    return Boolean(
      job &&
        job.booking?.walkInCheckIn &&
        job.booking?.needsShopDetails &&
        !this.isJobSignedOff(job)
    )
  }

  _isWalkInCustomerContactPatchAllowed(job, options = {}) {
    if (this._isWalkInCustomerSetupWindow(job)) return true
    return Boolean(
      options &&
        options.allowWalkInCustomerContactUpdate &&
        job &&
        job.booking?.walkInCheckIn &&
        !this.isJobSignedOff(job)
    )
  }

  isSharedJobUploadBlockedForCurrentRole(job, options = {}) {
    if (!job || !job.sharing || !job.sharing.enabled) return true
    if (job.sharing.readOnly === true) return true
    if (this.state?.role === 'customer' && this.isJobLockedForCustomer(job, 'customer')) {
      // A freshly claimed walk-in ticket or freshly created Instant Booking must still be able
      // to publish its initial encrypted shared_jobs doc so the shop can decrypt it on import.
      const allowInitialInstantUpload = Boolean(
        job.booking?.instantBooked &&
          !this.isJobSignedOff(job) &&
          (!job._lastUploadedDataHash || options.allowInitialInstantBookingUpload)
      )
      if (!this._isWalkInCustomerContactPatchAllowed(job, options) && !allowInitialInstantUpload) {
        return true
      }
    }
    return false
  }

  buildCanonicalSignOffPayload(s) {
    if (!s || typeof s !== 'object') return ''
    const normalizedServices = Array.isArray(s.services)
      ? s.services.map((srv) => ({
          title: String(srv?.title || '').trim(),
          type: String(srv?.type || 'service').trim(),
          num: Number(srv?.num || 1) || 1,
          price: Math.round((Number(srv?.price || 0) || 0) * 100) / 100
        }))
      : []
    return JSON.stringify({
      version: Number(s.version || 1) || 1,
      jobId: String(s.jobId || ''),
      shopId: String(s.shopId || ''),
      shopName: String(s.shopName || ''),
      signedByName: String(s.signedByName || ''),
      signedByRole: String(s.signedByRole || ''),
      signedAt: Number(s.signedAt || 0) || 0,
      signedDate: String(s.signedDate || ''),
      bikeName: String(s.bikeName || ''),
      frameNumber: String(s.frameNumber || ''),
      summary: String(s.summary || ''),
      services: normalizedServices,
      totalCost: Math.round((Number(s.totalCost || 0) || 0) * 100) / 100,
      invoiceNumber: String(s.invoiceNumber || ''),
      note: String(s.note || ''),
      ...(s.recommendedCheck && s.recommendedCheck.title
        ? {
            recommendedCheck: {
              title: String(s.recommendedCheck.title || '').trim(),
              intervalDays: Math.max(1, Number(s.recommendedCheck.intervalDays || 90) || 90)
            }
          }
        : {})
    })
  }

  async verifyJobSignOff(signOff, options = {}) {
    if (
      !signOff ||
      typeof signOff !== 'object' ||
      !signOff.signature ||
      !signOff.signedByPublicKey ||
      !signOff.signedAt
    ) {
      return { valid: false, reason: 'missing_fields' }
    }
    const canonical = this.buildCanonicalSignOffPayload(signOff)
    const message = SIGNING_CONTRACTS.jobSignOff(canonical)
    let valid = false
    try {
      valid = await this.CryptoKeys.verifySignature(
        signOff.signedByPublicKey,
        signOff.signature,
        message
      )
    } catch {
      valid = false
    }
    if (!valid) return { valid: false, reason: 'invalid_signature' }
    const expectedShopKey = String(
      options.shopPublicKey || signOff.shopOwnerPublicKey || ''
    ).trim()
    const allowedKeys = Array.isArray(options.allowedPublicKeys) ? options.allowedPublicKeys : []
    const matchesShopOwnerKey = Boolean(
      expectedShopKey && signOff.signedByPublicKey === expectedShopKey
    )
    const matchesAuthorizedStaffKey = Boolean(
      matchesShopOwnerKey || allowedKeys.includes(signOff.signedByPublicKey)
    )
    return {
      valid: true,
      matchesShopOwnerKey,
      matchesAuthorizedStaffKey
    }
  }

  _stampSignedJobToBikeHistory(job) {
    if (!job || !this.isJobSignedOff(job)) return null
    this._ensureBikeForJob(job)
    const bikeId = job.bike || (job.theBike && job.theBike.id) || ''
    const bike = bikeId ? this.getBike(bikeId) : null
    if (!bike) return null
    if (!Array.isArray(bike.history)) bike.history = []

    const s = job.signOff
    const entryId = `signoff_${job.id}`
    const stampedEntry = {
      id: entryId,
      date: s.signedDate || this.getTodayKey(),
      title: s.summary || job.name || 'Workshop Service',
      notes: s.note || job.description || '',
      cost: Number.isFinite(Number(s.totalCost)) ? Number(s.totalCost) : '',
      shop: s.shopName || job.shopName || '',
      shopId: s.shopId || job.shopId || '',
      jobId: job.id,
      invoiceNumber: s.invoiceNumber || '',
      addedBy: s.signedByName
        ? `${s.signedByName} (${s.shopName || 'Bike Shop'})`
        : s.shopName || 'Bike Shop',
      signedOff: true,
      signOff: { ...s },
      timestamp: s.signedAt || Date.now()
    }

    const existingIdx = bike.history.findIndex(
      (h) => h && (h.id === entryId || (h.jobId === job.id && h.signedOff))
    )
    if (existingIdx >= 0) {
      bike.history[existingIdx] = stampedEntry
    } else {
      bike.history.unshift(stampedEntry)
    }
    if (s.recommendedCheck && s.recommendedCheck.title) {
      const remId = `rem_signoff_${job.id}`
      if (!Array.isArray(bike.reminders)) bike.reminders = []
      if (!bike.reminders.some((r) => r && r.id === remId)) {
        const intervalDays = Math.max(1, Number(s.recommendedCheck.intervalDays || 90) || 90)
        const baseDate = s.signedDate || this.getTodayKey()
        bike.reminders.unshift(
          this._normalizeBikeReminder({
            id: remId,
            title: s.recommendedCheck.title,
            intervalDays,
            lastDoneDate: baseDate,
            nextDueDate: this._addDaysToDateKey(baseDate, intervalDays),
            notes: s.shopName ? `Recommended by ${s.shopName}` : '',
            addedBy: s.shopName || 'Bike Shop'
          })
        )
      }
    }
    bike.updatedAt = Math.max(Number(bike.updatedAt || 0), Number(s.signedAt || 0), Date.now())
    this.recordUpdateEvent({
      type: 'bike_upsert',
      bikeId: bike.id,
      bikeData: this._serializeBike(bike)
    })
    return stampedEntry
  }

  async signOffJob(jobId, { note = '', targetStatus = '', recommendedCheck = null } = {}) {
    if (!this.state || !Array.isArray(this.state.jobs)) return null
    if (this.state.role === 'customer' || !this.hasRole()) {
      throw new Error('Only bike shop staff can sign off a completed job.')
    }
    const job = this.state.jobs.find((h) => h.id === jobId)
    if (!job) return null
    if (job.sharing && job.sharing.readOnly) {
      throw new Error('Cannot sign off a read-only shared job.')
    }
    if (this.isJobSignedOff(job)) {
      if (!this.isJobCollected(job) && this.isSignOffStaleForJob(job)) {
        this._clearStaleSignOff(job)
      } else {
        this._stampSignedJobToBikeHistory(job)
        this.saveState()
        return job.signOff
      }
    }

    this._ensureBikeForJob(job)
    const linkedBike = job.bike ? this.getBike(job.bike) : null
    const now = Date.now()
    const todayKey = this.getTodayKey()
    const currentStatus = getStatus(job)
    const resolvedStatus =
      targetStatus && ['Ready', 'Collected', 'filed'].includes(targetStatus)
        ? targetStatus
        : currentStatus === 'Collected' || currentStatus === 'filed'
          ? currentStatus
          : 'Ready'

    const servicesList = Array.isArray(job.services) ? job.services : []
    const normalizedServices = servicesList.map((srv) => ({
      title: String(srv?.title || 'Workshop Service').trim(),
      type: String(srv?.type || 'service').trim(),
      num: Number(srv?.num || 1) || 1,
      price: Math.round((Number(srv?.price || 0) || 0) * 100) / 100
    }))
    const totalCost =
      Math.round(
        normalizedServices.reduce((sum, srv) => sum + srv.price * srv.num, 0) * 100
      ) / 100
    const summary =
      normalizedServices.length > 0
        ? normalizedServices.map((s) => s.title).join(', ')
        : job.name || 'Workshop Service'

    const shopName =
      this.state.profile?.shopName ||
      job.shopName ||
      job.booking?.shopName ||
      this.state.profile?.displayName ||
      'Bike Shop'
    const shopId = job.shopId || this.getActiveShopId() || ''
    const signedByName = this.state.profile?.displayName || shopName
    const signedByRole = this.state.role || 'shop'
    const bikeName =
      `${linkedBike?.make || job.theBike?.make || ''} ${linkedBike?.model || job.theBike?.model || ''}`.trim() ||
      job.name ||
      'Bicycle'
    const frameNumber = String(linkedBike?.frameNumber || job.bikeRecord?.frameNumber || '').trim()
    const invoiceNumber = String(job.invoice?.invoiceNumber || '').trim()
    const cleanNote = String(note || '').trim()

    const keyPair = await this.CryptoKeys.getOrCreateUserKeyPair()
    this.CLIENT_ID = keyPair.publicKeyBase64

    const shopOwnerPublicKey = String(
      job.shopPublicKey ||
        (this.state.role === 'shop' ? keyPair.publicKeyBase64 : '') ||
        job.ownerPublicKey ||
        ''
    ).trim()

    const unsignedSignOff = {
      version: 1,
      jobId: job.id,
      shopId,
      shopName,
      signedByName,
      signedByRole,
      signedByPublicKey: keyPair.publicKeyBase64,
      ...(shopOwnerPublicKey ? { shopOwnerPublicKey } : {}),
      signedAt: now,
      signedDate: todayKey,
      bikeId: linkedBike ? linkedBike.id : job.bike || '',
      bikeName,
      frameNumber,
      summary,
      services: normalizedServices,
      totalCost,
      invoiceNumber,
      note: cleanNote,
      ...(recommendedCheck && recommendedCheck.title
        ? {
            recommendedCheck: {
              title: String(recommendedCheck.title).trim(),
              intervalDays: Math.max(1, Number(recommendedCheck.intervalDays || 90) || 90)
            }
          }
        : {})
    }

    const canonical = this.buildCanonicalSignOffPayload(unsignedSignOff)
    const [payloadHash, signature] = await Promise.all([
      this.CryptoKeys.sha256Hex(canonical),
      this.CryptoKeys.signPayload(keyPair.privateKey, SIGNING_CONTRACTS.jobSignOff(canonical))
    ])

    const signOff = {
      ...unsignedSignOff,
      payloadHash,
      signature
    }

    if (currentStatus !== resolvedStatus) {
      const currentMaxHash = STATUSES.reduce((maxH, st) => {
        if (job[st] && job[st] >= maxH) return job[st]
        return maxH
      }, '')
      let nextHash = hashNow()
      if (currentMaxHash && nextHash <= currentMaxHash) {
        nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
      }
      job[resolvedStatus] = nextHash
      job.status = resolvedStatus
    }

    if (resolvedStatus === 'Ready' || resolvedStatus === 'Collected') {
      const bikePhone = (
        linkedBike?.phone ||
        linkedBike?.customer?.phone ||
        job.theBike?.phone ||
        ''
      ).trim()
      if (bikePhone) {
        if (!job.phone) job.phone = bikePhone
        if (job.customer && !job.customer.phone) job.customer.phone = bikePhone
      }
    }

    job.signOff = signOff
    job.updatedAt = now
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const signOffLogText = `[Signed Off] Signed off by ${signedByName} (${shopName})${cleanNote ? `: ${cleanNote}` : ''}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${signOffLogText}` : signOffLogText,
      status: getStatus(job)
    }

    this._stampSignedJobToBikeHistory(job)

    await this.saveJob(job, { allowPostSignOffMetadataUpdate: true })
    if (
      this.SyncTargets?.Firestore &&
      job.sharing &&
      job.sharing.enabled &&
      !job.sharing.readOnly
    ) {
      await this.SyncTargets.Firestore.uploadPerHabitBackup(job, true).catch((e) => {
        if (e?.message !== 'Firestore not available in unit test environment') {
          console.warn('[signOffJob] upload warning:', e)
        }
      })
    }

    return signOff
  }

  saveJob(jobData, options = {}) {
    return this.saveHabit(jobData, options)
  }

  saveHabit(habit, options = {}) {
    if (!habit) return Promise.resolve(false)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.jobs)) this.state.jobs = []

    const existingIdx = habit.id ? this.state.jobs.findIndex((h) => h.id === habit.id) : -1
    const existingJob = existingIdx >= 0 ? this.state.jobs[existingIdx] : null
    if (existingJob && !options.allowInternalSync) {
      if (this.isJobLockedForCustomer(existingJob)) {
        if (!this._isWalkInCustomerContactPatchAllowed(existingJob, options)) {
          return Promise.resolve(false)
        }
        if (!this._isWalkInCustomerSetupWindow(existingJob)) {
          // Shop/mechanic already completed bike details concurrently: merge ONLY customer contact fields
          const nextCustomer = {
            ...(existingJob.customer || {}),
            ...(habit.customer?.name ? { name: habit.customer.name } : {}),
            ...(habit.customer?.phone ? { phone: habit.customer.phone } : {}),
            ...(habit.customer?.email ? { email: habit.customer.email } : {})
          }
          habit = {
            ...existingJob,
            customer: nextCustomer,
            phone: habit.phone || nextCustomer.phone || existingJob.phone || '',
            email: habit.email || nextCustomer.email || existingJob.email || '',
            description: existingJob.description || habit.description || '',
            walkInCustomerContactSyncAt: habit.walkInCustomerContactSyncAt || Date.now()
          }
        }
      }
      if (
        this.isJobWorkLocked(existingJob) &&
        !options.allowPostSignOffMetadataUpdate &&
        !this._isWalkInCustomerContactPatchAllowed(existingJob, options)
      ) {
        return Promise.resolve(false)
      }
    }

    if (!habit.id) {
      habit.id = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    }
    if (existingJob && this.isJobCollected(existingJob)) {
      habit = {
        ...habit,
        services: Array.isArray(existingJob.services) ? [...existingJob.services] : habit.services,
        ...(this.isJobSignedOff(existingJob) ? { signOff: { ...existingJob.signOff } } : {})
      }
    } else if (existingJob && this.isJobSignedOff(existingJob)) {
      const candidate = habit && habit.signOff ? habit : existingJob
      if (this.isSignOffStaleForJob(candidate)) {
        this._clearStaleSignOff(existingJob)
        if (habit && habit !== existingJob) delete habit.signOff
      }
    }
    const prevUpdatedAt = Number(existingJob?.updatedAt || habit.updatedAt || 0) || 0
    const nowMs = Date.now()
    habit.updatedAt = nowMs > prevUpdatedAt ? nowMs : prevUpdatedAt + 1
    if (!habit.createdAt) habit.createdAt = this.getTodayKey()
    if (!habit.createdByRole && this.state.role) {
      habit.createdByRole = this.state.role
    }
    if (!habit.shopId) {
      habit.shopId = this.getActiveShopId()
    }
    if (!habit.shopName && this.state.profile?.shopName) {
      habit.shopName = this.state.profile.shopName
    }
    if (Array.isArray(habit.shopPartsCatalogue)) {
      habit.shopPartsCatalogue.forEach((p) => {
        if (!p || !p.id) return
        const pShopId = p.shopId || habit.shopId || this.getActiveShopId()
        const exists = (this.state.parts || []).some(
          (ep) => ep.id === p.id && ep.shopId === pShopId
        )
        if (!exists) {
          this.state.parts.push(this._serializePart({ ...p, shopId: pShopId }))
        }
      })
    }
    if (!habit.logs) habit.logs = {}

    const isPendingExternalBooking = Boolean(
      habit.booking &&
        !habit.booking.selfBooked &&
        habit.booking.status === 'pending' &&
        this.canManageCustomers()
    )
    if (!isPendingExternalBooking) {
      this._ensureCustomerForEntity(habit, {
        deterministicId: Boolean(options.deterministicCustomerId),
        recordEvent: true
      })
    }
    this._ensureBikeForJob(habit)

    if (habit.InProgress) {
      if (!habit.ToDo || String(habit.InProgress) > String(habit.ToDo)) {
        habit.ToDo = habit.InProgress
      }
      delete habit.InProgress
    }
    if (!STATUSES.some((st) => habit[st])) {
      const normalizedInit =
        typeof habit.status === 'string' ? normalizeJobStatus(habit.status) : null
      const initialSt = normalizedInit || 'Booked'
      habit[initialSt] = hashNow()
    }
    habit.status = getStatus(habit)

    const idx = this.state.jobs.findIndex((h) => h.id === habit.id)
    if (!this._lastKnownJobServiceIds) this._lastKnownJobServiceIds = new Map()
    const currentSvcIds = new Set(
      (Array.isArray(habit.services) ? habit.services : []).map((s) => s && s.id).filter(Boolean)
    )
    const knownPrevIds = this._lastKnownJobServiceIds.get(habit.id) || new Set()
    const existingSvcIds = new Set(
      (existingJob && existingJob !== habit && Array.isArray(existingJob.services)
        ? existingJob.services
        : []
      )
        .map((s) => s && s.id)
        .filter(Boolean)
    )
    const nextDeletedServices = new Set(
      Array.isArray(habit.deletedServiceIds) ? habit.deletedServiceIds.filter(Boolean) : []
    )
    knownPrevIds.forEach((sid) => {
      if (!currentSvcIds.has(sid)) nextDeletedServices.add(sid)
    })
    existingSvcIds.forEach((sid) => {
      if (!currentSvcIds.has(sid)) nextDeletedServices.add(sid)
    })
    currentSvcIds.forEach((sid) => nextDeletedServices.delete(sid))
    if (nextDeletedServices.size > 0) {
      habit.deletedServiceIds = Array.from(nextDeletedServices)
    } else if (habit.deletedServiceIds) {
      delete habit.deletedServiceIds
    }
    this._lastKnownJobServiceIds.set(habit.id, currentSvcIds)

    if (Array.isArray(this.state.deletedJobIds) && this.state.deletedJobIds.includes(habit.id)) {
      this.state.deletedJobIds = this.state.deletedJobIds.filter((id) => id !== habit.id)
    }

    if (idx >= 0) {
      this.state.jobs[idx] = { ...this.state.jobs[idx], ...habit }
      habit = this.state.jobs[idx]
    } else {
      this.state.jobs.push(habit)
    }

    this.recordUpdateEvent({
      type: 'habit_upsert',
      habitId: habit.id,
      habitData: this._serializeHabit(habit)
    })

    this.saveState()

    let firestorePromise = Promise.resolve(true)
    if (
      this.SyncTargets &&
      this.SyncTargets.Firestore &&
      habit.sharing &&
      habit.sharing.enabled &&
      !habit.sharing.readOnly &&
      !this.isSharedJobUploadBlockedForCurrentRole(habit, options)
    ) {
      const uploadCall =
        options.allowWalkInCustomerContactUpdate &&
        typeof this.SyncTargets.Firestore.uploadPerHabitBackup === 'function'
          ? this.SyncTargets.Firestore.uploadPerHabitBackup(habit, true, options)
          : this.SyncTargets.Firestore.uploadPerHabitBackupDebounced(habit, 600, options)
      firestorePromise = uploadCall.catch((e) => {
        if (e?.message !== 'Firestore not available in unit test environment') {
          console.warn('Auto upload per-job backup error:', e)
        }
      })
    }

    const driver = this.getDriver()
    if (driver && typeof driver.saveHabit === 'function') {
      return firestorePromise.then(() =>
        driver
          .saveHabit(habit)
          .catch(() => true)
      )
    }
    return firestorePromise
  }

  updateJobStatus(jobId, rawNewStatus, note = '') {
    const newStatus = normalizeJobStatus(rawNewStatus)
    if (!newStatus) return Promise.resolve(false)
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || !this.canUpdateJobStatusTo(job, newStatus)) return Promise.resolve(false)

    const currentMaxHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && job[st] >= maxH) return job[st]
      return maxH
    }, '')
    let nextHash = hashNow()
    if (currentMaxHash && nextHash <= currentMaxHash) {
      nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
    }

    job[newStatus] = nextHash
    job.status = newStatus
    const prevJobUpdated = Number(job.updatedAt || 0) || 0
    job.updatedAt = Math.max(Date.now(), prevJobUpdated + 1)

    if (newStatus === 'Ready' || newStatus === 'Collected') {
      const linkedBike =
        (job.bike && this.getBike(job.bike)) ||
        (job.theBike && job.theBike.id && this.getBike(job.theBike.id))
      const bikePhone = (
        linkedBike?.phone ||
        linkedBike?.customer?.phone ||
        job.theBike?.phone ||
        ''
      ).trim()
      if (bikePhone) {
        if (!job.phone) job.phone = bikePhone
        if (!job.customer) {
          job.customer = {
            name: linkedBike?.customer?.name || '',
            phone: bikePhone,
            email: linkedBike?.customer?.email || ''
          }
        } else if (!job.customer.phone) {
          job.customer.phone = bikePhone
        }
        if (job.theBike && !job.theBike.phone) {
          job.theBike.phone = bikePhone
        }
      }
    }

    const todayKey = this.getTodayKey()
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const statusNote = note
      ? `[${newStatus}] ${note}`
      : existingLog.note
        ? `${existingLog.note} • Status → ${newStatus}`
        : `Status → ${newStatus}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: statusNote,
      status: newStatus
    }

    const shouldSignOffOnCollection =
      (newStatus === 'Collected' || newStatus === 'filed') &&
      this.isWorkshopStaffRole() &&
      !(job.sharing && job.sharing.readOnly) &&
      (!this.isJobSignedOff(job) || this.isSignOffStaleForJob(job))
    if (shouldSignOffOnCollection) {
      return this.signOffJob(job.id, { targetStatus: newStatus }).catch(() =>
        this.saveJob(job, { allowPostSignOffMetadataUpdate: true })
      )
    }

    return this.saveJob(job, {
      allowPostSignOffMetadataUpdate: this.isJobSignedOff(job)
    })
  }

  updateJobDropOffTime(jobId, customerDropOffTime) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    const cleanTime = String(customerDropOffTime || '').trim()
    job.booking = {
      ...(job.booking || { status: 'pending' }),
      customerDropOffTime: cleanTime
    }
    job.updatedAt = Date.now()
    return this.saveJob(job)
  }

  getPendingApprovalBookings() {
    const allJobs = (this.state && Array.isArray(this.state.jobs) && this.state.jobs) || []
    return allJobs
      .filter((j) => j && j.booking && !j.booking.selfBooked && j.booking.status === 'pending')
      .sort(
        (a, b) =>
          (b.booking?.receivedAt || b.updatedAt || 0) -
          (a.booking?.receivedAt || a.updatedAt || 0)
      )
  }

  submitBookingRequestToShop(jobOrId, options = {}) {
    if (!this.SyncTargets?.Firestore?.submitShopBookingRequest) {
      return Promise.resolve({ sent: false, reason: 'UNAVAILABLE' })
    }
    return this.SyncTargets.Firestore.submitShopBookingRequest(jobOrId, options)
  }

  startShopBookingInboxListener(shopId = '') {
    if (!this.SyncTargets?.Firestore?.startShopBookingInboxListener) {
      return Promise.resolve(null)
    }
    return this.SyncTargets.Firestore.startShopBookingInboxListener(shopId)
  }

  stopShopBookingInboxListener() {
    if (this.SyncTargets?.Firestore?.stopShopBookingInboxListener) {
      this.SyncTargets.Firestore.stopShopBookingInboxListener()
    }
  }

  acceptJobBooking(jobId, { shopConfirmedTime = '', note = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const confirmedTime =
      String(shopConfirmedTime || '').trim() || job.booking?.customerDropOffTime || ''
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'accepted',
      customerDropOffTime: job.booking?.customerDropOffTime || '',
      shopConfirmedTime: confirmedTime,
      rejectionReason: '',
      shopName,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    job.Booked = job.Booked || hashNow()
    job.status = getStatus(job)
    job.updatedAt = now
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const acceptMsg = confirmedTime
      ? `[Accepted] Confirmed drop-off time: ${confirmedTime}${note ? ` (${note})` : ''}`
      : `[Accepted] Booking accepted${note ? `: ${note}` : ''}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${acceptMsg}` : acceptMsg,
      status: 'Booked'
    }

    if (job.booking?.bookingRequestId && (job.shopId || this.getActiveShopId())) {
      this.SyncTargets?.Firestore?.acknowledgeShopBookingRequest?.(
        job.shopId || this.getActiveShopId(),
        job.booking.bookingRequestId,
        'accepted'
      ).catch(() => {})
    }

    return this.saveJob(job)
  }

  getInstantBookingPolicy() {
    const profile = this.state?.profile || {}
    const legacyFeatureOn = this.isFeatureEnabled('shopAutoAcceptBookings')
    const hasExplicitProfilePolicy =
      Number(profile.instantBookingUpdatedAt || 0) > 0 ||
      Boolean(String(profile.instantBookingSince || '').trim()) ||
      Boolean(profile.instantBookingEnabled)
    const enabled = hasExplicitProfilePolicy
      ? Boolean(profile.instantBookingEnabled)
      : Boolean(legacyFeatureOn)
    const since = enabled
      ? String(profile.instantBookingSince || '').trim() ||
        (legacyFeatureOn ? this.getTodayKey() : '')
      : ''
    const updatedAt = Number(profile.instantBookingUpdatedAt || 0) || 0
    return { enabled, since, updatedAt }
  }

  setInstantBooking(enabled, { autoAcceptExisting = true, republish = true } = {}) {
    if (!this.state) this.state = createInitialState()
    if (!this.state.profile || typeof this.state.profile !== 'object') {
      this.state.profile = {}
    }
    const nextEnabled = Boolean(enabled)
    const prev = this.getInstantBookingPolicy()
    const now = Date.now()
    const nextSince = nextEnabled ? (prev.enabled && prev.since ? prev.since : this.getTodayKey()) : ''

    this.state.profile.instantBookingEnabled = nextEnabled
    this.state.profile.instantBookingSince = nextSince
    this.state.profile.instantBookingUpdatedAt = now

    this.setFeatureOptions({ shopAutoAcceptBookings: nextEnabled })

    if (
      republish &&
      this.state.role === 'shop' &&
      Boolean(this.state.profile.lastPublicPublishAt) &&
      typeof this.publishPublicShopShare === 'function'
    ) {
      this.publishPublicShopShare().catch(() => {})
    }

    if (nextEnabled && autoAcceptExisting) {
      this.autoAcceptPendingBookings().catch(() => {})
    }

    const policy = { enabled: nextEnabled, since: nextSince, updatedAt: now }
    this.emitChange('instant_booking_policy', policy)
    return policy
  }

  isShopInstantBookingEnabled(shopId = '', shopMeta = null) {
    if (shopMeta && typeof shopMeta === 'object') {
      if (shopMeta.instantBookingEnabled !== undefined) {
        return Boolean(shopMeta.instantBookingEnabled)
      }
      if (shopMeta._bundle && shopMeta._bundle.instantBookingEnabled !== undefined) {
        return Boolean(shopMeta._bundle.instantBookingEnabled)
      }
    }
    const cleanId = String(shopId || this.getSelectedShopId() || '').trim()
    const info = this.state?.selectedShopInfo
    if (info && (!cleanId || info.shopId === cleanId)) {
      return Boolean(info.instantBookingEnabled)
    }
    return false
  }

  reconcilePendingBookingRequests() {
    if (!this.SyncTargets?.Firestore?.reconcilePendingBookingRequests) {
      return Promise.resolve({ checked: 0, updated: 0 })
    }
    return this.SyncTargets.Firestore.reconcilePendingBookingRequests()
  }

  shouldAutoAcceptBookings() {
    return this.isWorkshopStaffRole() && this.getInstantBookingPolicy().enabled
  }

  async autoAcceptPendingBookings({ jobIds = null } = {}) {
    if (!this.shouldAutoAcceptBookings()) return []
    const idFilter = Array.isArray(jobIds) ? new Set(jobIds) : null
    const pending = this.getPendingApprovalBookings().filter(
      (j) => !idFilter || idFilter.has(j.id)
    )
    const accepted = []
    for (const job of pending) {
      const saved = await this.acceptJobBooking(job.id, { note: 'Auto-accepted' })
      if (saved) accepted.push(job.id)
    }
    return accepted
  }

  rescheduleJobBooking(jobId, { shopConfirmedTime = '', note = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const cleanTime = String(shopConfirmedTime || '').trim()
    if (!cleanTime) return Promise.resolve(null)
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'accepted',
      customerDropOffTime: job.booking?.customerDropOffTime || '',
      shopConfirmedTime: cleanTime,
      rejectionReason: '',
      cancellationReason: '',
      shopName,
      rescheduledAt: now,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    job.Booked = job.Booked || hashNow()
    job.status = getStatus(job)
    job.updatedAt = Math.max(now, (Number(job.updatedAt || 0) || 0) + 1)
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const msg = `[Rescheduled] New confirmed drop-off time: ${cleanTime}${note ? ` (${note})` : ''}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${msg}` : msg,
      status: job.status
    }
    return this.saveJob(job)
  }

  cancelJobBooking(jobId, { reason = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const cleanReason =
      String(reason || '').trim() || 'Booking cancelled by bike shop'
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'cancelled',
      cancellationReason: cleanReason,
      rejectionReason: cleanReason,
      shopName,
      cancelledAt: now,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    const currentMaxHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && String(job[st]) >= maxH) return String(job[st])
      return maxH
    }, '')
    let nextHash = hashNow()
    if (currentMaxHash && nextHash <= currentMaxHash) {
      nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
    }
    job.AwaitingCustomer = nextHash
    job.status = 'AwaitingCustomer'
    job.updatedAt = Math.max(now, (Number(job.updatedAt || 0) || 0) + 1)
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const cancelMsg = `[Cancelled] ${cleanReason}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${cancelMsg}` : cancelMsg,
      status: 'AwaitingCustomer'
    }

    if (job.booking?.bookingRequestId && (job.shopId || this.getActiveShopId())) {
      this.SyncTargets?.Firestore?.acknowledgeShopBookingRequest?.(
        job.shopId || this.getActiveShopId(),
        job.booking.bookingRequestId,
        'cancelled'
      ).catch(() => {})
    }

    return this.saveJob(job)
  }

  rejectJobBooking(jobId, { rejectionReason = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const reason =
      String(rejectionReason || '').trim() || 'Unable to accept booking at this time'
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'rejected',
      customerDropOffTime: job.booking?.customerDropOffTime || '',
      shopConfirmedTime: '',
      rejectionReason: reason,
      shopName,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    const currentMaxRejectHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && String(job[st]) >= maxH) return String(job[st])
      return maxH
    }, '')
    let nextRejectHash = hashNow()
    if (currentMaxRejectHash && nextRejectHash <= currentMaxRejectHash) {
      nextRejectHash = (parseInt(currentMaxRejectHash, 36) + 1).toString(36)
    }
    job.AwaitingCustomer = nextRejectHash
    job.status = 'AwaitingCustomer'
    job.updatedAt = now
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const rejectMsg = `[Rejected] ${reason}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${rejectMsg}` : rejectMsg,
      status: 'AwaitingCustomer'
    }

    if (job.booking?.bookingRequestId && (job.shopId || this.getActiveShopId())) {
      this.SyncTargets?.Firestore?.acknowledgeShopBookingRequest?.(
        job.shopId || this.getActiveShopId(),
        job.booking.bookingRequestId,
        'rejected'
      ).catch(() => {})
    }

    return this.saveJob(job)
  }

  deleteJob(jobId) {
    if (!jobId || !this.state) return
    this.state.jobs = (this.state.jobs || []).filter((h) => h.id !== jobId)
    if (!Array.isArray(this.state.deletedJobIds)) this.state.deletedJobIds = []
    if (!this.state.deletedJobIds.includes(jobId)) {
      this.state.deletedJobIds.push(jobId)
    }
    this.recordUpdateEvent({
      type: 'habit_delete',
      habitId: jobId
    })
    if (this.SyncTargets && this.SyncTargets.Firestore) {
      this.SyncTargets.Firestore.stopPerHabitLiveSync(jobId)
    }
    this.saveState()
  }

  saveLog(habitId, dateKey, count, note, unverified, status) {
    if (this.state && Array.isArray(this.state.jobs)) {
      const habit = this.state.jobs.find((h) => h.id === habitId)
      if (habit) {
        if (this.isJobWorkLocked(habit)) return Promise.resolve(false)
        if (!habit.logs) habit.logs = {}
        if (count === 0 && (!note || !note.trim()) && !status) {
          delete habit.logs[dateKey]
        } else {
          habit.logs[dateKey] = {
            count,
            note: note || '',
            ...(status ? { status } : {}),
            ...(unverified ? { unverified: true } : {})
          }
        }
        const prevLogJobUpdated = Number(habit.updatedAt || 0) || 0
        habit.updatedAt = Math.max(Date.now(), prevLogJobUpdated + 1)
      }
    }
    this.recordUpdateEvent({
      type: 'log_update',
      habitId,
      dateKey,
      count,
      note: note || '',
      status
    })
    this.saveState()
    const driver = this.getDriver()
    if (driver && typeof driver.saveLog === 'function') {
      return Promise.resolve(driver.saveLog(habitId, dateKey, count, note, unverified, status)).catch(
        () => true
      )
    }
    return Promise.resolve(true)
  }

  // --- SMART PAYLOAD MERGER (Ported from Habitual, extended with Reusable Bikes & Parts) ---
  mergeStatePayloads(localPayload, remotePayload, options = {}) {
    return mergeStatePayloadsCore(localPayload, remotePayload, this.CURRENT_YEAR, options)
  }

  detectSyncProfileConflicts(localPayload, remotePayload, mergedPayload = null, options = {}) {
    return detectSyncProfileConflictsCore(localPayload, remotePayload, mergedPayload, options)
  }

  resolveProfileConflicts(choices = {}) {
    if (!this.state) this.state = createInitialState()
    if (!this.state.profile) this.state.profile = {}
    const pendingItems = Array.isArray(this.pendingProfileConflicts?.items)
      ? this.pendingProfileConflicts.items
      : []

    if (typeof choices.shopName === 'string' && choices.shopName.trim()) {
      const chosenName = choices.shopName.trim()
      const chosenShopId = slugifyShopId(chosenName)
      this.state.profile.shopName = chosenName
      if (chosenShopId) {
        this.state.profile.shopId = chosenShopId
        if (Array.isArray(this.state.parts)) {
          this.state.parts = this.state.parts.map((p) => (p ? { ...p, shopId: chosenShopId } : p))
        }
        if (this.state.privateParts && typeof this.state.privateParts === 'object') {
          Object.keys(this.state.privateParts).forEach((pid) => {
            if (this.state.privateParts[pid]) {
              this.state.privateParts[pid] = {
                ...this.state.privateParts[pid],
                shopId: chosenShopId
              }
            }
          })
        }
        if (Array.isArray(this.state.shopPages)) {
          this.state.shopPages = this.state.shopPages.map((sp) =>
            sp ? { ...sp, shopId: chosenShopId, shopName: chosenName } : sp
          )
        }
      }
    }

    if (typeof choices.openingHours === 'string' && choices.openingHours.trim()) {
      this.state.profile.openingHours = choices.openingHours.trim()
    }
    if (typeof choices.phone === 'string' && choices.phone.trim()) {
      this.state.profile.phone = choices.phone.trim()
    }
    if (typeof choices.email === 'string' && choices.email.trim()) {
      this.state.profile.email = choices.email.trim()
    }
    if (typeof choices.geohash === 'string' && choices.geohash.trim()) {
      this.state.profile.geohash = normalizeGeohash(choices.geohash.trim(), 8)
    }

    if (choices.items && typeof choices.items === 'object' && pendingItems.length > 0) {
      const activeShopId = this.getActiveShopId()
      const activeShopName = String(this.state.profile.shopName || '').trim()
      const now = Date.now()
      pendingItems.forEach((entry) => {
        const side = choices.items[entry.key]
        if (side !== 'local' && side !== 'remote') return
        const winner = side === 'remote' ? entry.remoteItem : entry.localItem
        if (!winner) return
        const nextTs = Math.max(now, (entry.localItem?.updatedAt || 0) + 1, (entry.remoteItem?.updatedAt || 0) + 1)

        if (entry.kind === 'part' && Array.isArray(this.state.parts)) {
          const idx = this.state.parts.findIndex((p) => p && p.id === entry.id)
          const nextPart = {
            ...winner,
            ...(activeShopId ? { shopId: activeShopId } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.parts[idx] = nextPart
          else this.state.parts.push(nextPart)
        } else if (entry.kind === 'page' && Array.isArray(this.state.shopPages)) {
          const idx = this.state.shopPages.findIndex((sp) => sp && sp.id === entry.id)
          const nextPage = {
            ...winner,
            ...(activeShopId ? { shopId: activeShopId } : {}),
            ...(activeShopName ? { shopName: activeShopName } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.shopPages[idx] = nextPage
          else this.state.shopPages.push(nextPage)
        } else if (entry.kind === 'bike' && Array.isArray(this.state.bikes)) {
          const idx = this.state.bikes.findIndex((b) => b && b.id === entry.id)
          const existing = idx >= 0 ? this.state.bikes[idx] : null
          const nextBike = {
            ...winner,
            ...(existing && Array.isArray(existing.history) ? { history: existing.history } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.bikes[idx] = nextBike
          else this.state.bikes.push(nextBike)
        } else if (entry.kind === 'job' && Array.isArray(this.state.jobs)) {
          const idx = this.state.jobs.findIndex((j) => j && j.id === entry.id)
          const existing = idx >= 0 ? this.state.jobs[idx] : null
          const nextJob = {
            ...winner,
            ...(existing && existing.chat ? { chat: existing.chat } : {}),
            ...(existing && existing.logs ? { logs: existing.logs } : {}),
            ...(existing && Array.isArray(existing.services) ? { services: existing.services } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.jobs[idx] = nextJob
          else this.state.jobs.push(nextJob)
        }
      })
    }

    this.pendingProfileConflicts = null
    const resolvedNow = Date.now()
    const prevResolvedTs = Number(this.state.updatedAt || 0) || 0
    this.state.updatedAt = prevResolvedTs >= resolvedNow ? prevResolvedTs + 1 : resolvedNow
    this.saveState(true)
    const shouldBroadcast = Boolean(
      this.SyncManager &&
        typeof this.SyncManager.broadcastWrite === 'function' &&
        this.SyncManager.settings?.passphrase &&
        (this.SyncManager.isTargetEnabled('firestore') ||
          this.SyncManager.isTargetEnabled('localLan'))
    )
    if (shouldBroadcast) {
      const resolvedPayload = this.getPayloadFromState()
      this.lastConflictBroadcastPromise = this.SyncManager.broadcastWrite(resolvedPayload, {
        force: true
      })
        .catch(() => {})
        .finally(() => {
          this.lastConflictBroadcastPromise = null
          this.emitChange('profile_conflict_resolved', { profile: { ...this.state.profile } })
        })
    } else {
      this.lastConflictBroadcastPromise = null
      this.emitChange('profile_conflict_resolved', { profile: { ...this.state.profile } })
    }
    return { ...this.state.profile }
  }

  canonicalJson(obj, ignoredKeys) {
    return canonicalJsonCore(obj, ignoredKeys)
  }

  computeDataHash(data) {
    return computeDataHashCore(data)
  }

  computeSharedDataHash(data) {
    return computeSharedDataHashCore(data)
  }

  generateShareDocId() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    let autoId = ''
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const vals = new Uint8Array(20)
      crypto.getRandomValues(vals)
      for (let i = 0; i < 20; i++) {
        autoId += chars.charAt(vals[i] % chars.length)
      }
      return autoId
    }
    for (let i = 0; i < 20; i++) {
      autoId += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    return autoId
  }

  generateRandomPassword(length = 16) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    let res = ''
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const vals = new Uint8Array(length)
      crypto.getRandomValues(vals)
      for (let i = 0; i < length; i++) {
        res += chars.charAt(vals[i] % chars.length)
      }
      return res
    }
    for (let i = 0; i < length; i++) {
      res += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    return res
  }

  getPerHabitPayload(habit) {
    if (!habit) return null
    const linkedBike = habit.bike ? this.getBike(habit.bike) : null
    const payload = {
      ...this._serializeJobBase(habit),
      habitId: habit.id,
      name: habit.name,
      dailyTarget: habit.dailyTarget || 1,
      colorTheme: habit.colorTheme || (habit.theBike && habit.theBike.color) || '#33B679',
      enableChat: Boolean(habit.enableChat || (habit.sharing && habit.sharing.enableChat)),
      logs: habit.logs || {},
      shopId: habit.shopId || this.getActiveShopId(),
      shopName: habit.shopName || (this.state.profile && this.state.profile.shopName) || '',
      // Never leak private shop part costs/order info in shared customer job payloads,
      // and avoid bloating every shared job with megabytes of unrelated Base64 part thumbnails.
      shopPartsCatalogue: (() => {
        const usedPartIds = new Set(
          (Array.isArray(habit.services) ? habit.services : [])
            .map((s) => s && s.partId)
            .filter(Boolean)
        )
        const usedTitles = new Set(
          (Array.isArray(habit.services) ? habit.services : [])
            .map((s) => String(s?.title || '').trim().toLowerCase())
            .filter(Boolean)
        )
        const IMAGE_BUDGET_BYTES = 80000
        let embeddedImageBytes = 0
        return this.getPartsCatalogue(habit.shopId || this.getActiveShopId())
          .map((p) => this.toPublicPart(p))
          .filter(Boolean)
          .map((pub) => {
            if (!pub.image) return pub
            const titleKey = String(pub.title || '').trim().toLowerCase()
            const isUsedOnJob = usedPartIds.has(pub.id) || (titleKey && usedTitles.has(titleKey))
            const imgLen = String(pub.image).length
            if (isUsedOnJob || embeddedImageBytes + imgLen <= IMAGE_BUDGET_BYTES) {
              embeddedImageBytes += imgLen
              return pub
            }
            const trimmed = { ...pub }
            delete trimmed.image
            return trimmed
          })
      })(),
      theBike: habit.theBike || { make: '', model: '', color: '#33B679' },
      bike: habit.bike || (linkedBike && linkedBike.id) || '',
      bikeRecord: linkedBike ? this._serializeBike(linkedBike) : null,
      customer: habit.customer || { name: '', phone: '', email: '' },
      phone: habit.phone || (habit.customer && habit.customer.phone) || '',
      email: habit.email || (habit.customer && habit.customer.email) || '',
      services: Array.isArray(habit.services)
        ? habit.services.map((service) => {
            if (!service || typeof service !== 'object' || !('cost' in service)) return service
            const sharedService = { ...service }
            delete sharedService.cost
            return sharedService
          })
        : [],
      due: habit.due || '',
      dueAtShop: habit.dueAtShop || '',
      ...(habit.booking && typeof habit.booking === 'object'
        ? (() => {
            const cleanedBooking = { ...habit.booking }
            delete cleanedBooking.deliveryStatus
            delete cleanedBooking.sentAt
            delete cleanedBooking.receivedAt
            delete cleanedBooking.bookingRequestId
            return { booking: cleanedBooking }
          })()
        : {}),
      ...(() => {
        const p = this.state?.profile || {}
        const fallback = habit.shopBilling || {}
        const billing = {
          shopName: habit.shopName || p.shopName || fallback.shopName || '',
          businessAddress: p.businessAddress || fallback.businessAddress || '',
          phone: p.phone || fallback.phone || '',
          email: p.email || fallback.email || '',
          openingHours: p.openingHours || fallback.openingHours || '',
          vatNumber: p.vatNumber || fallback.vatNumber || '',
          paymentTerms: p.paymentTerms || fallback.paymentTerms || ''
        }
        return Object.values(billing).some(Boolean) ? { shopBilling: billing } : {}
      })(),
      status: getStatus(habit),
      chat: habit.chat || {}
    }

    return payload
  }

  getPerJobPayload(job) {
    return this.getPerHabitPayload(job)
  }

  isSharedJobQueued(jobId) {
    if (!jobId) return false
    try {
      if (typeof localStorage === 'undefined') return false
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.DIRTY_SHARED_JOBS) || '[]')
      return Array.isArray(parsed) && parsed.includes(jobId)
    } catch {
      return false
    }
  }

  enableJobSharing(jobId, options = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.reject(new Error('Job not found'))

    if (!job.sharing) job.sharing = {}
    job.sharing.enabled = true
    job.sharing.docId = job.sharing.docId || options.docId || this.generateShareDocId()
    job.sharing.collection = job.sharing.docId
    job.sharing.password =
      job.sharing.password || options.password || this.generateRandomPassword(16)
    job.sharing.readOnly = Boolean(options.readOnly)
    if (!job.sharing.readOnly) {
      job.sharing.editorSecret =
        job.sharing.editorSecret || options.editorSecret || this.generateRandomPassword(16)
    }
    job.sharing.enableChat = options.enableChat !== false

    this.saveState(true)
    return this.SyncTargets.Firestore.uploadPerHabitBackup(job, true)
      .then((res) => {
        job._shareQueuedOffline = Boolean(res && res.queuedOffline)
        job._shareSyncError = ''
        this.SyncTargets.Firestore.startPerHabitLiveSync(job)
        this.saveState()
        return job
      })
      .catch((err) => {
        const msg = String(err?.message || err || '')
        const isAuthOrRevoked =
          /not an authorized editor|revoked|permission[-_ ]denied|missing or insufficient permissions/i.test(
            msg
          )
        if (isAuthOrRevoked && !options.allowOfflineFallback) {
          throw err
        }
        job._shareQueuedOffline = true
        job._shareSyncError = msg
        this.saveState()
        return job
      })
  }

  getShareLinks(job) {
    if (!job || !job.sharing || !job.sharing.docId || !job.sharing.password) return null
    const baseUrl =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}/jobs`
        : '/jobs'
    const docId = encodeURIComponent(job.sharing.docId)
    const pwd = encodeURIComponent(job.sharing.password)
    if (!job.sharing.readOnly && !job.sharing.editorSecret) {
      job.sharing.editorSecret = this.generateRandomPassword(16)
    }
    const edPart =
      !job.sharing.readOnly && job.sharing.editorSecret
        ? `&ed=${encodeURIComponent(job.sharing.editorSecret)}`
        : ''
    return {
      docId: job.sharing.docId,
      password: job.sharing.password,
      customerUrl: `${baseUrl}#share?col=${docId}&pwd=${pwd}&ro=1&chat=1`,
      editorUrl: `${baseUrl}#share?col=${docId}&pwd=${pwd}&editor=1&chat=1${edPart}`
    }
  }

  _serializeDirectChat(dc) {
    if (!dc || !dc.id) return null
    const docId = String(dc.sharing?.docId || dc.id).trim()
    return {
      id: dc.id,
      title: String(dc.title || dc.name || '').trim(),
      shopId: String(dc.shopId || '').trim(),
      shopName: String(dc.shopName || '').trim(),
      creatorName: String(dc.creatorName || '').trim(),
      participantName: String(dc.participantName || '').trim(),
      createdAt: dc.createdAt || this.getTodayKey(),
      updatedAt: Number(dc.updatedAt || Date.now()) || Date.now(),
      ...(dc.ownerPublicKey ? { ownerPublicKey: dc.ownerPublicKey } : {}),
      ...(dc.shopPublicKey ? { shopPublicKey: String(dc.shopPublicKey).trim() } : {}),
      ...(dc.inboxSent ? { inboxSent: true } : {}),
      ...(dc.inboxRequestId ? { inboxRequestId: String(dc.inboxRequestId).trim() } : {}),
      ...(dc.conversationEnded && typeof dc.conversationEnded === 'object'
        ? { conversationEnded: { ...dc.conversationEnded } }
        : {}),
      ...(dc.chatDraft ? { chatDraft: String(dc.chatDraft) } : {}),
      ...(dc.sharing && typeof dc.sharing === 'object'
        ? {
            sharing: {
              ...dc.sharing,
              enabled: true,
              docId,
              collection: dc.sharing.collection || docId,
              enableChat: true
            }
          }
        : {}),
      chat: dc.chat && typeof dc.chat === 'object' ? { ...dc.chat } : {}
    }
  }

  hasUsedChat() {
    if (!this.state) return false
    if (Array.isArray(this.state.directChats) && this.state.directChats.length > 0) {
      return true
    }
    return (this.state.jobs || []).some(
      (j) =>
        j &&
        (j.conversationEnded ||
          (j.chat && typeof j.chat === 'object' && Object.keys(j.chat).length > 0))
    )
  }

  getDirectChatShareUrl(chat) {
    const docId = chat?.sharing?.docId || chat?.id || ''
    const password = chat?.sharing?.password || ''
    if (!docId || !password) return ''
    const baseUrl =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}/chat`
        : '/chat'
    const params = new URLSearchParams({
      col: docId,
      pwd: password
    })
    if (chat.title) params.set('topic', chat.title)
    if (chat.shopName) params.set('shop', chat.shopName)
    const ownerLabel =
      chat.creatorName ||
      this.state?.profile?.displayName ||
      ''
    if (ownerLabel && !isBlankOrGenericDisplayName(ownerLabel)) {
      params.set('name', ownerLabel)
    }
    return `${baseUrl}#chat?${params.toString()}`
  }

  getConversationDraft(thread) {
    return thread && typeof thread.chatDraft === 'string' ? thread.chatDraft : ''
  }

  setConversationDraft(thread, text) {
    if (!thread || typeof thread !== 'object') return false
    const next = String(text ?? '')
    const prev = this.getConversationDraft(thread)
    if (next === prev) return false
    if (next) {
      thread.chatDraft = next
    } else {
      delete thread.chatDraft
    }
    return true
  }

  getChatConversations(options = {}) {
    if (!this.state) return []
    const role = options.role || this.state.role || null
    const myKey = this.CLIENT_ID || ''
    const ownShopName = String(this.state.profile?.shopName || '').trim()

    const visibleJobs =
      normalizeRole(role) === 'customer'
        ? this.getVisibleJobsForRole('customer')
        : this.state.jobs || []

    const conversations = []

    const normalizeChatMessages = (chatObj) => {
      if (!chatObj || typeof chatObj !== 'object') return []
      return Object.entries(chatObj)
        .filter(([, entry]) => entry && (entry.txt || entry.text || entry.voiceNote))
        .map(([msgId, entry]) => {
          const voiceNote = normalizeVoiceNote(entry.voiceNote)
          return {
            msgId,
            text:
              entry.txt ||
              entry.text ||
              (voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : ''),
            ...(voiceNote ? { voiceNote } : {}),
            senderName: entry.senderName || 'Participant',
            senderRole: entry.senderRole || '',
            senderPublicKey: entry.senderPublicKey || entry.writerPublicKey || '',
            timestamp: Number(entry.timestamp || 0) || 0,
            verified: Boolean(entry.verified)
          }
        })
        .sort((a, b) => a.timestamp - b.timestamp)
    }

    visibleJobs.forEach((job) => {
      if (!job) return
      const msgs = normalizeChatMessages(job.chat)
      const endedMeta =
        job.conversationEnded && typeof job.conversationEnded === 'object'
          ? { ...job.conversationEnded }
          : null
      if (msgs.length === 0 && !endedMeta) return
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null
      const linkedBike = job.bike ? this.getBike(job.bike) : null
      const otherMsg = [...msgs]
        .reverse()
        .find((m) => m.senderPublicKey && m.senderPublicKey !== myKey)
      const shopName =
        String(job.booking?.shopName || job.shopName || '').trim() ||
        (role && role !== 'customer' ? ownShopName : '')
      const customerName = String(
        job.customer?.name || linkedBike?.customer?.name || otherMsg?.senderName || endedMeta?.endedByName || ''
      ).trim()
      const personName =
        role === 'customer'
          ? String(otherMsg?.senderName || shopName || customerName || 'Workshop').trim()
          : String(customerName || otherMsg?.senderName || 'Customer').trim()
      conversations.push({
        id: job.id,
        kind: 'job',
        jobId: job.id,
        docId: job.sharing?.docId || job.sharing?.collection || '',
        password: job.sharing?.password || '',
        jobName: String(job.name || 'Bike Repair').trim(),
        shopName,
        personName,
        title: String(job.name || 'Bike Repair').trim(),
        draft: this.getConversationDraft(job),
        conversationEnded: endedMeta,
        lastMessage: endedMeta
          ? `Ended by ${endedMeta.endedByName || 'other user'}`
          : lastMsg?.text || '',
        lastTimestamp: Math.max(
          lastMsg?.timestamp || 0,
          Number(endedMeta?.endedAt || 0) || 0,
          Number(job.updatedAt || 0) || 0
        ),
        messageCount: msgs.length,
        messages: msgs,
        thread: job
      })
    })

    ;(this.state.directChats || []).forEach((dc) => {
      if (!dc || !dc.id) return
      const msgs = normalizeChatMessages(dc.chat)
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null
      const endedMeta =
        dc.conversationEnded && typeof dc.conversationEnded === 'object'
          ? { ...dc.conversationEnded }
          : null
      const otherMsg = [...msgs]
        .reverse()
        .find((m) => m.senderPublicKey && m.senderPublicKey !== myKey)
      const shopName = String(dc.shopName || '').trim()
      const personName = String(
        otherMsg?.senderName ||
          endedMeta?.endedByName ||
          dc.participantName ||
          dc.creatorName ||
          shopName ||
          'Shared Chat'
      ).trim()
      const topic = String(dc.title || 'Direct Chat').trim()
      conversations.push({
        id: dc.id,
        kind: 'direct',
        jobId: '',
        docId: dc.sharing?.docId || dc.id,
        password: dc.sharing?.password || '',
        jobName: topic,
        shopName,
        personName,
        title: topic,
        draft: this.getConversationDraft(dc),
        conversationEnded: endedMeta,
        lastMessage: endedMeta
          ? `Ended by ${endedMeta.endedByName || 'other user'}`
          : lastMsg?.text || 'Ready to chat via QR or link',
        lastTimestamp: Math.max(
          lastMsg?.timestamp || 0,
          Number(endedMeta?.endedAt || 0) || 0,
          Number(dc.updatedAt || 0) || 0
        ),
        messageCount: msgs.length,
        messages: msgs,
        thread: dc
      })
    })

    conversations.sort((a, b) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0))
    return conversations
  }

  createDirectChat({
    title = '',
    shopId = '',
    shopName = '',
    shopPublicKey = '',
    creatorName = ''
  } = {}) {
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.directChats)) this.state.directChats = []
    const docId =
      'chat_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 8)
    const password = this.generateRandomPassword(16)
    const editorSecret = this.generateRandomPassword(16)
    const resolvedCreator = String(
      creatorName || this.state.profile?.displayName || ''
    ).trim()
    const resolvedShopId = String(shopId || this.getActiveShopId() || '').trim()
    const resolvedShop = String(
      shopName || this.state.profile?.shopName || this.state.selectedShopInfo?.shopName || ''
    ).trim()
    const resolvedShopPk = String(shopPublicKey || '').trim()
    const resolvedTitle =
      String(title || '').trim() ||
      (resolvedShop ? `${resolvedShop} Chat` : 'Direct Chat')
    const chatObj = this._serializeDirectChat({
      id: docId,
      title: resolvedTitle,
      shopId: resolvedShopId,
      shopName: resolvedShop,
      ...(resolvedShopPk ? { shopPublicKey: resolvedShopPk } : {}),
      creatorName: resolvedCreator,
      createdAt: this.getTodayKey(),
      updatedAt: Date.now(),
      ownerPublicKey: this.CLIENT_ID || '',
      sharing: {
        enabled: true,
        docId,
        collection: docId,
        password,
        editorSecret,
        readOnly: false,
        enableChat: true
      },
      chat: {}
    })
    this.state.directChats.unshift(chatObj)
    this.saveState()

    const shareUrl = this.getDirectChatShareUrl(chatObj)
    const shareUpload =
      this.SyncTargets?.Firestore &&
      typeof this.SyncTargets.Firestore.uploadPerHabitBackup === 'function'
        ? this.SyncTargets.Firestore.uploadPerHabitBackup(
            {
              ...chatObj,
              name: chatObj.title,
              category: 'Direct Chat',
              services: []
            },
            true
          ).catch(() => null)
        : Promise.resolve(null)

    return shareUpload.then(() => ({
      conversation: chatObj,
      shareUrl
    }))
  }

  async startDirectChatWithShop(shopOrOpts = {}) {
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.directChats)) this.state.directChats = []

    const bundle = shopOrOpts._bundle || null
    const shopId = String(shopOrOpts.shopId || bundle?.shopId || '').trim()
    if (!shopId) {
      throw new Error('Bike shop ID is required to start a chat.')
    }
    if (typeof this.isWorkshopStaffRole === 'function' && this.isWorkshopStaffRole()) {
      if (this.getActiveShopId() === shopId) {
        throw new Error('Switch to Cyclist role to message your own shop as a customer.')
      }
    }
    if (!this.hasRole()) {
      const guestName = String(this.state.profile?.displayName || '').trim() || 'Cyclist'
      this.setRole('customer', { displayName: guestName })
    }

    const shopName = String(shopOrOpts.shopName || bundle?.shopName || shopId).trim()
    const ownerPublicKey = String(
      shopOrOpts.ownerPublicKey ||
        shopOrOpts.publicKey ||
        bundle?.ownerPublicKey ||
        (this.getSelectedShopId() === shopId ? this.getSelectedShopPublicKey() : '') ||
        ''
    ).trim()
    const bookingEncryptionPublicKey = String(
      shopOrOpts.bookingEncryptionPublicKey ||
        bundle?.bookingEncryptionPublicKey ||
        (this.state.selectedShopInfo?.shopId === shopId
          ? this.state.selectedShopInfo.bookingEncryptionPublicKey
          : '') ||
        ''
    ).trim()

    const existing = (this.state.directChats || []).find(
      (dc) =>
        dc &&
        dc.shopId === shopId &&
        !dc.conversationEnded &&
        dc.sharing?.docId &&
        dc.sharing?.password
    )
    if (existing) {
      if (!existing.inboxSent && this.SyncTargets?.Firestore?.sendDirectChatToShopInbox) {
        this.SyncTargets.Firestore.sendDirectChatToShopInbox(existing, {
          shopId,
          bookingEncryptionPublicKey
        }).catch(() => null)
      }
      if (this.SyncTargets?.Firestore?.ensureAllPerHabitLiveSyncs) {
        this.SyncTargets.Firestore.ensureAllPerHabitLiveSyncs()
      }
      return {
        conversation: existing,
        shareUrl: this.getDirectChatShareUrl(existing),
        reused: true
      }
    }

    const created = await this.createDirectChat({
      title: String(shopOrOpts.title || '').trim() || shopName,
      shopId,
      shopName,
      shopPublicKey: ownerPublicKey,
      creatorName: String(
        shopOrOpts.creatorName || this.state.profile?.displayName || ''
      ).trim()
    })
    const chatObj = created.conversation
    if (this.SyncTargets?.Firestore?.ensureAllPerHabitLiveSyncs) {
      this.SyncTargets.Firestore.ensureAllPerHabitLiveSyncs()
    }
    let inboxResult = null
    if (this.SyncTargets?.Firestore?.sendDirectChatToShopInbox) {
      inboxResult = await this.SyncTargets.Firestore.sendDirectChatToShopInbox(chatObj, {
        shopId,
        bookingEncryptionPublicKey
      }).catch((err) => ({ sent: false, error: err?.message || String(err || '') }))
      if (inboxResult && inboxResult.sent) {
        chatObj.inboxSent = true
        this.saveState(true)
      }
    }
    return {
      conversation: chatObj,
      shareUrl: created.shareUrl,
      inboxResult,
      reused: false
    }
  }

  async joinDirectChatFromParams(
    {
      docId,
      password,
      topic = '',
      shopName = '',
      creatorName = ''
    } = {},
    onOptimisticReady = null
  ) {
    const cleanDocId = String(docId || '').trim()
    const cleanPwd = String(password || '').trim()
    if (!cleanDocId || !cleanPwd) {
      throw new Error('Chat link is missing required ID or key.')
    }
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.directChats)) this.state.directChats = []

    if (!this.hasRole()) {
      const guestName = String(this.state.profile?.displayName || '').trim() || 'Cyclist'
      this.setRole('customer', { displayName: guestName })
    }

    const matchingJob = (this.state.jobs || []).find(
      (j) =>
        j &&
        (j.id === cleanDocId ||
          (j.sharing && (j.sharing.docId === cleanDocId || j.sharing.collection === cleanDocId)))
    )
    if (matchingJob) {
      if (typeof onOptimisticReady === 'function') onOptimisticReady(matchingJob)
      if (this.SyncTargets?.Firestore?.registerUserPublicKeyForChat) {
        await this.SyncTargets.Firestore.registerUserPublicKeyForChat(cleanDocId, cleanPwd, {
          mode: 'chat'
        }).catch(() => null)
      }
      return matchingJob
    }

    const upsertDirect = (remoteMeta = null) => {
      const existing = this.state.directChats.find(
        (dc) =>
          dc &&
          (dc.id === cleanDocId ||
            (dc.sharing &&
              (dc.sharing.docId === cleanDocId || dc.sharing.collection === cleanDocId)))
      )
      const nextChat = this._serializeDirectChat({
        ...(existing || {}),
        id: existing?.id || cleanDocId,
        title:
          String(remoteMeta?.name || remoteMeta?.title || topic || existing?.title || '').trim() ||
          'Direct Chat',
        shopId: remoteMeta?.shopId || existing?.shopId || '',
        shopName: String(remoteMeta?.shopName || shopName || existing?.shopName || '').trim(),
        creatorName: String(
          remoteMeta?.creatorName || creatorName || existing?.creatorName || ''
        ).trim(),
        participantName: String(
          creatorName || remoteMeta?.creatorName || existing?.participantName || ''
        ).trim(),
        updatedAt: Date.now(),
        sharing: {
          ...(existing?.sharing || {}),
          ...(remoteMeta?.sharing || {}),
          enabled: true,
          docId: cleanDocId,
          collection: cleanDocId,
          password: cleanPwd,
          readOnly: true,
          enableChat: true
        },
        chat: {
          ...(existing?.chat || {}),
          ...(remoteMeta?.chat || {})
        }
      })

      const idx = this.state.directChats.findIndex((dc) => dc && dc.id === nextChat.id)
      if (idx >= 0) {
        this.state.directChats[idx] = nextChat
      } else {
        this.state.directChats.unshift(nextChat)
      }
      this.saveState()
      return nextChat
    }

    // Save optimistically right away so scanning a QR or opening a link displays the thread immediately
    // even offline or before cloud registration/metadata hydration finishes.
    const initialChat = upsertDirect(null)
    if (typeof onOptimisticReady === 'function') onOptimisticReady(initialChat)

    if (this.SyncTargets?.Firestore?.registerUserPublicKeyForChat) {
      await this.SyncTargets.Firestore.registerUserPublicKeyForChat(cleanDocId, cleanPwd, {
        mode: 'chat'
      }).catch(() => null)
    }

    let remoteMeta = null
    if (this.SyncTargets?.Firestore?.downloadPerHabitBackup) {
      remoteMeta = await this.SyncTargets.Firestore.downloadPerHabitBackup(cleanDocId, cleanPwd, {
        readOnly: true
      }).catch(() => null)
    }

    return remoteMeta ? upsertDirect(remoteMeta) : initialChat
  }

  _resolveChatSenderName(explicitName = '') {
    return (
      explicitName ||
      this.state?.profile?.displayName ||
      (this.isWorkshopStaffRole() ? 'Workshop' : 'Rider')
    )
  }

  postConversationMessage(thread, text, options = {}) {
    const voiceNote = options?.voiceNote ? normalizeVoiceNote(options.voiceNote) : null
    if (options?.voiceNote && !voiceNote) {
      return null
    }
    const cleanText =
      String(text || '').trim() || (voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : '')
    if (!thread || (!cleanText && !voiceNote)) return null
    const now = Date.now()
    const msgId = options.msgId || `msg_${now}_${Math.random().toString(36).substring(2, 8)}`
    const senderName = this._resolveChatSenderName(options.senderName)
    const activeKey = options.senderPublicKey || this.CLIENT_ID || ''
    if (!thread.chat || typeof thread.chat !== 'object') thread.chat = {}
    if (thread.conversationEnded) {
      delete thread.conversationEnded
    }
    thread.chat[msgId] = {
      txt: cleanText,
      ...(voiceNote ? { voiceNote } : {}),
      senderName,
      senderRole: this.state?.role || 'customer',
      senderPublicKey: activeKey,
      writerPublicKey: activeKey,
      timestamp: now
    }
    delete thread.chatDraft
    thread.updatedAt = Math.max(now, (Number(thread.updatedAt || 0) || 0) + 1)

    const isJobThread = Boolean((this.state?.jobs || []).some((j) => j && j.id === thread.id))
    const hasSharedChannel = Boolean(
      thread.sharing && thread.sharing.enabled && (thread.sharing.docId || thread.sharing.collection)
    )
    if (hasSharedChannel && this.SyncTargets?.Firestore?.sendSharedJobMessage) {
      const shareDocId = thread.sharing.docId || thread.sharing.collection
      this.saveState()
      this.SyncTargets.Firestore.sendSharedJobMessage(
        shareDocId,
        cleanText,
        senderName,
        thread.sharing.password,
        msgId,
        voiceNote ? { voiceNote } : {}
      )
        .then((sentPayload) => {
          if (sentPayload?.senderPublicKey && thread.chat?.[msgId]) {
            thread.chat[msgId].senderPublicKey = sentPayload.senderPublicKey
            thread.chat[msgId].writerPublicKey = sentPayload.senderPublicKey
            this.saveState(true)
          }
        })
        .catch((err) => {
          console.warn('Encrypted chat cloud send fallback (saved locally):', err)
        })
    } else if (isJobThread) {
      this.saveJob(thread, { allowPostSignOffMetadataUpdate: true })
    } else {
      this.saveState()
    }
    return { msgId, entry: thread.chat[msgId] }
  }

  _notifyPeerConversationEnded(thread) {
    if (
      !thread ||
      thread.conversationEnded ||
      !thread.sharing ||
      !thread.sharing.enabled ||
      !(thread.sharing.docId || thread.sharing.collection) ||
      typeof this.SyncTargets?.Firestore?.sendSharedHabitMessage !== 'function'
    ) {
      return Promise.resolve(null)
    }
    const shareDocId = thread.sharing.docId || thread.sharing.collection
    const endedByName = this._resolveChatSenderName()
    const msgId = `end_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`
    return this.SyncTargets.Firestore.sendSharedHabitMessage(
      shareDocId,
      `${endedByName} ended the conversation`,
      endedByName,
      thread.sharing.password,
      msgId,
      {
        type: 'conversation_ended',
        endedByName,
        sharingOverride: { ...thread.sharing }
      }
    ).catch((err) => {
      console.warn('Encrypted conversation-end notice fallback:', err)
      return null
    })
  }

  _requestServerConversationCleanup(thread, { deleteShareDoc = false } = {}) {
    if (
      !thread ||
      !thread.sharing ||
      !thread.sharing.enabled ||
      !(thread.sharing.docId || thread.sharing.collection)
    ) {
      return Promise.resolve(null)
    }
    const shareDocId = thread.sharing.docId || thread.sharing.collection
    const notifyPromise = this._notifyPeerConversationEnded(thread)
    if (typeof this.SyncTargets?.Firestore?.requestSharedConversationDeletion !== 'function') {
      return notifyPromise
    }
    return notifyPromise.finally(() =>
      this.SyncTargets.Firestore.requestSharedConversationDeletion(shareDocId, {
        deleteShareDoc
      }).catch((err) => {
        console.warn('Shared conversation server cleanup request warning:', err)
        return null
      })
    )
  }

  deleteConversation(conversationId) {
    const cleanId = String(conversationId || '').trim()
    if (!cleanId || !this.state) return false

    const directIdx = (this.state.directChats || []).findIndex(
      (dc) =>
        dc &&
        (dc.id === cleanId ||
          (dc.sharing && (dc.sharing.docId === cleanId || dc.sharing.collection === cleanId)))
    )
    if (directIdx >= 0) {
      const removed = this.state.directChats[directIdx]
      this._requestServerConversationCleanup(removed, { deleteShareDoc: true })
      const removedId = removed.id || cleanId
      this.state.directChats.splice(directIdx, 1)
      if (!Array.isArray(this.state.deletedDirectChatIds)) {
        this.state.deletedDirectChatIds = []
      }
      if (!this.state.deletedDirectChatIds.includes(removedId)) {
        this.state.deletedDirectChatIds.push(removedId)
      }
      if (this.SyncTargets?.Firestore?.stopPerHabitLiveSync) {
        this.SyncTargets.Firestore.stopPerHabitLiveSync(removedId)
      }
      this.saveState()
      return true
    }

    const job = (this.state.jobs || []).find((j) => j && j.id === cleanId)
    if (job) {
      this._requestServerConversationCleanup(job, { deleteShareDoc: false })
      const clearedAt = Math.max(Date.now(), (Number(job.chatClearedAt || 0) || 0) + 1)
      job.chat = {}
      delete job.chatDraft
      job.chatClearedAt = clearedAt
      if (job.conversationEnded) {
        delete job.conversationEnded
      }
      if (this.isJobLockedForCustomer(job)) {
        job.updatedAt = Math.max(clearedAt, (Number(job.updatedAt || 0) || 0) + 1)
        this.saveState()
      } else {
        this.saveJob(job, { allowPostSignOffMetadataUpdate: true })
      }
      return true
    }

    return false
  }


  _setupSyncTargets() {
    this.SyncTargets = {
      Firestore: createFirestoreSyncTarget(this),
      LocalLAN: createLocalLanSyncTarget(this)
    }
  }

  _setupSyncManager() {
    this.SyncManager = createSyncManager(this)
  }
}

function applyMixin(TargetClass, MixinClass) {
  Object.getOwnPropertyNames(MixinClass.prototype).forEach((name) => {
    if (name === 'constructor') return
    const desc = Object.getOwnPropertyDescriptor(MixinClass.prototype, name)
    if (desc) Object.defineProperty(TargetClass.prototype, name, desc)
  })
}

applyMixin(LocalFirstCore, PartsCatalogueMethods)
applyMixin(LocalFirstCore, PublicShopsMethods)
applyMixin(LocalFirstCore, ShopPagesMethods)

export const localFirst = new LocalFirstCore()
export default localFirst
