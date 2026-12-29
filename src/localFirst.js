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
  statusHashToMs,
  normalizeJobStatus,
  getStatus,
  getJobPricingBreakdown,
  STORAGE_KEY,
  CURRENT_YEAR,
  slugifyShopId,
  isBlankOrGenericDisplayName,
  normalizeStaffNames,
  normalizeRoleNames
} from './core/geoPricing.js'
import { LocalStorageDriver, IndexedDBDriver } from './core/storageDrivers.js'
import {
  splitPayloadIntoBuckets as splitPayloadIntoBucketsCore,
  assembleBucketsIntoPayload as assembleBucketsIntoPayloadCore
} from './core/syncMerge.js'
import { normalizeLanSyncDiscovery } from './core/lanDiscovery.js'
import { createFirestoreSyncTarget } from './sync/firestoreTarget.js'
import { createLocalLanSyncTarget } from './sync/localLanTarget.js'
import { createSyncManager } from './sync/syncManager.js'
import {
  STORAGE_KEYS,
  LEGACY_STORAGE_KEYS,
  migrateLegacyStorageKeys,
  COLLECTIONS,
  SIGNING_CONTRACTS,
  DEFAULT_NOTIFICATION_PREFS,
  DEFAULT_FEATURE_OPTIONS,
  FEATURE_OPTION_DEFS
} from './core/constants.js'
import { createInitialState } from './core/stateSchema.js'
import { PartsCatalogueMethods } from './core/partsCatalogueMixin.js'
import { PublicShopsMethods } from './core/publicShopsMixin.js'
import { ShopPagesMethods } from './core/shopPagesMixin.js'
import { ChatMethods } from './core/chatMixin.js'
import { SyncSharingMethods } from './core/syncSharingMixin.js'
import { JobsMethods } from './core/jobsMixin.js'
import { normalizePartEvents, seedPartEventsFromAwaitingParts } from './core/partEvents.js'
import { SignOffMethods } from './core/signOffMixin.js'
import { CustomerCsvMethods } from './core/customerCsvMixin.js'
import { CustomersMethods } from './core/customersMixin.js'
import { BikesMethods } from './core/bikesMixin.js'
import { JobPartsMethods } from './core/jobPartsMixin.js'
import { RolesMethods } from './core/rolesMixin.js'
import { NotificationsMethods } from './core/notificationsMixin.js'
import { StorageMethods } from './core/storageMixin.js'
import { FeatureOptionsMethods } from './core/featureOptionsMixin.js'
import { logger } from './core/logger.js'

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
  statusHashToMs,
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
      logger.warn(`Could not migrate legacy storage key "${legacyKey}":`, error)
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
    this._stateRev = 0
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
      } catch {
        // ignore
      }
    }
    return 'cli_' + Math.random().toString(36).slice(2) + Date.now().toString(36)
  }

  emitChange(type = 'state', detail = {}) {
    this._stateRev = (this._stateRev || 0) + 1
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
    const normalizedContext =
      habit.jobContext === 'shop'
        ? 'workshop'
        : habit.jobContext === 'customer' || habit.jobContext === 'rider'
          ? 'personal'
          : habit.jobContext
    if (normalizedContext === 'workshop' || normalizedContext === 'personal') {
      base.jobContext = normalizedContext
    }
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
    if (Array.isArray(habit.partEvents)) {
      base.partEvents = normalizePartEvents(habit.partEvents)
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
      lanSyncDiscovery: normalizeLanSyncDiscovery(this.state?.lanSyncDiscovery),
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
        currency: parsed.profile.currency || '',
        defaultReadyMessage: parsed.profile.defaultReadyMessage || '',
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
        ...(h.conversationEnded &&
        typeof h.conversationEnded === 'object' &&
        !(
          Number(h.chatClearedAt) > 0 &&
          (Number(h.conversationEnded.endedAt || 0) || 0) <= Number(h.chatClearedAt)
        )
          ? { conversationEnded: { ...h.conversationEnded } }
          : {}),
        ...(Array.isArray(h.awaitingParts) && h.awaitingParts.length > 0
          ? {
              awaitingParts: h.awaitingParts
                .map((p) => this._normalizeAwaitingPartEntry(p))
                .filter(Boolean)
            }
          : {}),
        ...(() => {
          const restoredPartEvents = Array.isArray(h.partEvents)
            ? normalizePartEvents(h.partEvents)
            : []
          const restoredAwaiting = Array.isArray(h.awaitingParts) ? h.awaitingParts : []
          const partEvents =
            restoredPartEvents.length > 0
              ? restoredPartEvents
              : restoredAwaiting.length > 0
                ? seedPartEventsFromAwaitingParts(restoredAwaiting, h.updatedAt)
                : restoredPartEvents
          return partEvents.length > 0 ? { partEvents } : {}
        })(),
        ...(typeof h.chatDraft === 'string' && h.chatDraft
          ? { chatDraft: h.chatDraft }
          : {}),
        chat: h.chat && typeof h.chat === 'object' ? h.chat : {}
      }

      if (h.bikeRecord) {
        habitObj.bikeRecord = h.bikeRecord
      }
      const restoredContext =
        h.jobContext === 'shop'
          ? 'workshop'
          : h.jobContext === 'customer' || h.jobContext === 'rider'
            ? 'personal'
            : h.jobContext
      if (restoredContext === 'workshop' || restoredContext === 'personal') {
        habitObj.jobContext = restoredContext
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
      rawDirectChats = rawDirectChats.filter(
        (dc) =>
          dc &&
          dc.id &&
          !deletedDirectSet.has(dc.id) &&
          !(dc.sharing?.docId && deletedDirectSet.has(dc.sharing.docId)) &&
          !(dc.sharing?.collection && deletedDirectSet.has(dc.sharing.collection))
      )
    }
    this.state.directChats = rawDirectChats
      .map((dc) => this._serializeDirectChat(dc))
      .filter(Boolean)

    if (Array.isArray(parsed.updateLog)) {
      this.state.updateLog = parsed.updateLog
    }
    if (parsed.lanSyncDiscovery !== undefined) {
      this.state.lanSyncDiscovery = normalizeLanSyncDiscovery(parsed.lanSyncDiscovery)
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
            this.dispatchEvent(new Event('idb_hydrated'))
          })
          .catch(() => {})
      }
    } catch (e) {
      logger.error('Failed synchronous loadState:', e)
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
          this.dispatchEvent(new Event('idb_hydrated'))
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

  saveState(skipRemoteSync = false, options = {}) {
    if (!this.state) return
    const silent = Boolean(options?.silent)
    if (!skipRemoteSync) {
      const now = Date.now()
      const prevTs = Number(this.state.updatedAt || 0) || 0
      this.state.updatedAt = prevTs >= now ? prevTs + 1 : now
    }
    const payload = this.getPayloadFromState()
    const payloadStr = JSON.stringify(payload)

    const estimatedBytes =
      this.activeStorageEngine === 'indexedDB' &&
      payloadStr.length * 2 >= this.localStorageQuotaThresholdBytes
        ? payloadStr.length * 2
        : this.getLocalStorageUsageBytes(payloadStr)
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
      if (!silent) this.emitChange('save')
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
            logger.warn('LocalStorage save fallback warning:', e)
          }
        }
      } else {
        try {
          localStorage.removeItem(this.STORAGE_KEY)
          localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, 'indexedDB')
        } catch {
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
      driver.setItem(this.STORAGE_KEY, payloadStr, payload).catch((err) => {
        if (this.activeStorageEngine === 'localStorage' && this.isQuotaExceededError(err)) {
          this.autoMigrateToIndexedDB(payloadStr, 'quota_exceeded')
        } else {
          logger.error('Failed to save state to driver:', err)
        }
      })
    }
    if (!silent) this.emitChange('save')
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
applyMixin(LocalFirstCore, ChatMethods)
applyMixin(LocalFirstCore, SyncSharingMethods)
applyMixin(LocalFirstCore, JobsMethods)
applyMixin(LocalFirstCore, SignOffMethods)
applyMixin(LocalFirstCore, CustomerCsvMethods)
applyMixin(LocalFirstCore, CustomersMethods)
applyMixin(LocalFirstCore, BikesMethods)
applyMixin(LocalFirstCore, JobPartsMethods)
applyMixin(LocalFirstCore, RolesMethods)
applyMixin(LocalFirstCore, NotificationsMethods)
applyMixin(LocalFirstCore, StorageMethods)
applyMixin(LocalFirstCore, FeatureOptionsMethods)

export const localFirst = new LocalFirstCore()
export default localFirst
