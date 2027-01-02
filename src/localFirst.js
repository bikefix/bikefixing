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
import { createInitialWorkshopState, createInitialRiderState } from './core/stateSchema.js'
import { riderPlacesStore } from './core/riderPlacesStore.js'
import { PartsCatalogueMethods } from './core/partsCatalogueMixin.js'
import { PublicShopsMethods } from './core/publicShopsMixin.js'
import { ShopPagesMethods } from './core/shopPagesMixin.js'
import { ChatMethods } from './core/chatMixin.js'
import { SyncSharingMethods } from './core/syncSharingMixin.js'
import { JobsMethods } from './core/jobsMixin.js'
import { normalizePartEvents, seedPartEventsFromAwaitingParts } from './core/partEvents.js'
import { SignOffMethods } from './core/signOffMixin.js'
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
    this._mutationRev = 0
    this.activeStorageEngine =
      (typeof localStorage !== 'undefined' &&
        (localStorage.getItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
          localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.STORAGE_ENGINE))) ||
      'localStorage'
    this.CLIENT_ID = this._initClientId()
    this.workshopState = createInitialWorkshopState()
    this.workshopState.role = null
    this.riderState = createInitialRiderState()
    this._activeRole = null
    this.state = this.workshopState
    this._saveStateDebounceTimer = null
    this._lastKnownJobServiceIds = new Map()
    this._lastLoadedWorkshopJson = null
    this._lastLoadedRiderJson = null
    this._cachedNonStateLsChars = null
    this._cachedNonStateLsLen = null
    this._cachedNonStateLsAt = 0
    this._suppressPlacesSync = false
    this._syncRuntime = null
    this._syncRuntimePromise = null
    this._customerCsvLoaded = false
    this._customerCsvPromise = null
    this.SyncTargets = null
    this.SyncManager = null
    this._ensurePlacesSyncSubscription()
    this._setupNotificationService()
  }

  _ensureDomainStores() {
    if (!this.workshopState) this.workshopState = createInitialWorkshopState()
    if (!this.riderState) this.riderState = createInitialRiderState()
  }

  _ensurePlacesSyncSubscription() {
    if (this._placesUnsub) return
    this._placesUnsub = riderPlacesStore.subscribe(() => {
      if (this._suppressPlacesSync) return
      this._ensureDomainStores()
      const data = riderPlacesStore.exportSyncData()
      this.riderState.savedPlaces = data.savedPlaces
      this.riderState.deletedPlaceIds = data.deletedPlaceIds
      this.riderState.savedRoutes = data.savedRoutes
      this.riderState.deletedRouteIds = data.deletedRouteIds
      this.riderState.savedTrails = data.savedTrails
      this.riderState.deletedTrailIds = data.deletedTrailIds
      this.riderState.updatedAt = Date.now()
      this.saveDomainState('rider', false)
    })
  }

  getActiveDomain() {
    const role = normalizeRole(this._activeRole !== undefined ? this._activeRole : this.state?.role)
    if (role === 'customer') return 'rider'
    if (role === 'shop') return 'workshop'
    return null
  }

  getDomainState(domain) {
    this._ensureDomainStores()
    return domain === 'rider' ? this.riderState : this.workshopState
  }

  get STORAGE_KEY() {
    return this.getActiveStorageKey()
  }

  getActiveStorageKey() {
    return this.getActiveDomain() === 'rider'
      ? STORAGE_KEYS.RIDER_STATE
      : STORAGE_KEYS.WORKSHOP_STATE
  }

  getAllSharedThreadsAcrossDomains() {
    this._ensureDomainStores()
    const out = []
    const addFrom = (st, domain) => {
      if (!st) return
      ;(Array.isArray(st.jobs) ? st.jobs : []).forEach((job) => {
        if (job && job.sharing && job.sharing.enabled) {
          out.push({ thread: job, domain, kind: 'job' })
        }
      })
      ;(Array.isArray(st.directChats) ? st.directChats : []).forEach((dc) => {
        if (dc && dc.sharing && dc.sharing.enabled) {
          out.push({ thread: dc, domain, kind: 'direct' })
        }
      })
    }
    addFrom(this.workshopState, 'workshop')
    addFrom(this.riderState, 'rider')
    return out
  }

  findThreadAcrossDomains(idOrDocId) {
    const clean = String(idOrDocId || '').trim()
    if (!clean) return null
    this._ensureDomainStores()
    const matchThread = (entry) =>
      entry &&
      (entry.id === clean ||
        (entry.sharing &&
          (entry.sharing.docId === clean || entry.sharing.collection === clean)))
    const search = (st, domain) => {
      if (!st) return null
      const job = (Array.isArray(st.jobs) ? st.jobs : []).find(matchThread)
      if (job) return { thread: job, domain, kind: 'job' }
      const dc = (Array.isArray(st.directChats) ? st.directChats : []).find(matchThread)
      if (dc) return { thread: dc, domain, kind: 'direct' }
      return null
    }
    const active = this.getActiveDomain()
    if (active === 'rider') {
      return search(this.riderState, 'rider') || search(this.workshopState, 'workshop')
    }
    return search(this.workshopState, 'workshop') || search(this.riderState, 'rider')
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
    this._mutationRev = (this._mutationRev || 0) + 1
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
      typeof this.SyncTargets.Firestore.stopAllLiveSyncs === 'function'
    ) {
      this.SyncTargets.Firestore.stopAllLiveSyncs()
      if (typeof this.SyncTargets.Firestore.stopAllPerHabitLiveSyncs === 'function') {
        this.SyncTargets.Firestore.stopAllPerHabitLiveSyncs()
      }
      this.SyncTargets.Firestore.lastSentCiphertext = null
    } else if (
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
    this._lastLoadedWorkshopJson = null
    this._lastLoadedRiderJson = null
    this._cachedNonStateLsChars = null
    this._cachedNonStateLsLen = null
    this._cachedNonStateLsAt = 0
    this._mutationRev = 0
    this._lastKnownJobServiceIds = new Map()
    this._suppressPlacesSync = true
    try {
      riderPlacesStore.clearAll({ silent: true })
    } finally {
      this._suppressPlacesSync = false
    }
    this.workshopState = createInitialWorkshopState()
    this.workshopState.role = null
    this.riderState = createInitialRiderState()
    this._activeRole = null
    this.state = this.workshopState
    this._visibleJobsCache = null
    this._visibleBikesCache = null
    this.emitChange('reset')
  }

  clearWorkshopData({ disconnectSync = true } = {}) {
    this._ensureDomainStores()
    if (disconnectSync) {
      if (this.SyncManager?.getChannel) {
        const wsChan = this.SyncManager.getChannel('workshop')
        wsChan.clearWriteDebounce?.()
        wsChan.settings.enabledTargets = []
        wsChan.settings.passphrase = ''
        wsChan.saveSyncSettings?.()
      }
      this.SyncTargets?.Firestore?.getChannel?.('workshop')?.stopLiveSync?.()
      this.SyncTargets?.LocalLAN?.stopLiveSync?.()
      this.stopShopBookingInboxListener?.()
      if (typeof localStorage !== 'undefined') {
        [
          STORAGE_KEYS.SYNC_CODE,
          STORAGE_KEYS.SYNC_PASSPHRASE,
          STORAGE_KEYS.SYNC_TARGETS,
          STORAGE_KEYS.SYNC_SHARE_MODE,
          STORAGE_KEYS.LAST_SYNCED_AT,
          STORAGE_KEYS.DEVICE_REGISTRY,
          STORAGE_KEYS.RECOVERY_CODE_HASH,
          STORAGE_KEYS.WRAPPED_OWNER_KEY,
          STORAGE_KEYS.LAN_SYNC_URL
        ].forEach((k) => {
          try {
            localStorage.removeItem(k)
          } catch {
            // ignore
          }
        })
      }
    }
    this.workshopState = createInitialWorkshopState()
    this._lastLoadedWorkshopJson = null
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.removeItem(STORAGE_KEYS.WORKSHOP_STATE)
      } catch {
        // ignore
      }
    }
    if (typeof indexedDB !== 'undefined' && this.IndexedDBDriver?.removeItem) {
      this.IndexedDBDriver.removeItem(STORAGE_KEYS.WORKSHOP_STATE).catch(() => {})
    }
    if (this._activeRole === 'shop') {
      this._activeRole = 'customer'
      this.state = this.riderState
      this.state.role = 'customer'
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.ACTIVE_ROLE, 'customer')
        } catch {
          // ignore
        }
      }
    }
    this._visibleJobsCache = null
    this._visibleBikesCache = null
    this.emitChange('workshop_cleared', { role: this._activeRole })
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

  _buildJobsArrayForPayload(jobs) {
    return (Array.isArray(jobs) ? jobs : []).map((h) => this._serializeHabit(h))
  }

  _buildAllPreferencesForDomain(domainState, domain) {
    const basePrefs =
      domainState && domainState.allPreferences
        ? { ...domainState.allPreferences }
        : {
            sortOrder: 'manual',
            sortReverse: false,
            showStreak: false,
            showCount: true,
            showDuration: false,
            description: ''
          }
    const syncedFeatureOpts = this._serializeFeatureOptionsForSync(domain)
    if (syncedFeatureOpts) {
      basePrefs.featureOptions = syncedFeatureOpts
    } else {
      delete basePrefs.featureOptions
    }
    return basePrefs
  }

  getWorkshopPayload() {
    this._ensureDomainStores()
    const ws = this.workshopState
    const deleted = ws.deletedJobIds || []
    const deletedBikes = ws.deletedBikeIds || []
    const deletedCustomers = ws.deletedCustomerIds || []
    const deletedParts = ws.deletedPartIds || []
    const deletedShopPages = ws.deletedShopPageIds || []
    const serializedJobs = this._buildJobsArrayForPayload(ws.jobs)
    const serializedBikes = (ws.bikes || []).map((b) => this._serializeBike(b)).filter(Boolean)
    const serializedCustomers = (ws.customers || []).map((c) => this._serializeCustomer(c)).filter(Boolean)
    const serializedParts = (ws.parts || []).map((p) => this._serializePart(p)).filter(Boolean)
    const serializedShopPages = (ws.shopPages || []).map((sp) => this._serializeShopPage(sp)).filter(Boolean)
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    const updateLog = (Array.isArray(ws.updateLog) ? ws.updateLog : []).filter(
      (evt) => evt && typeof evt.timestamp === 'number' && evt.timestamp >= cutoff
    )
    return {
      version: 3,
      domain: 'workshop',
      updatedAt: typeof ws.updatedAt === 'number' ? ws.updatedAt : 0,
      role: this._activeRole === 'shop' ? 'shop' : (ws.role || null),
      profile: ws.profile
        ? { ...ws.profile }
        : {
            displayName: '',
            ownerName: '',
            shopName: '',
            shopId: '',
            phone: '',
            email: '',
            openingHours: ''
          },
      bikes: serializedBikes,
      deletedBikeIds: deletedBikes.length > 0 ? Array.from(new Set(deletedBikes)) : [],
      customers: serializedCustomers,
      deletedCustomerIds: deletedCustomers.length > 0 ? Array.from(new Set(deletedCustomers)) : [],
      parts: serializedParts,
      privateParts:
        ws.privateParts && typeof ws.privateParts === 'object' ? { ...ws.privateParts } : {},
      deletedPartIds: deletedParts.length > 0 ? Array.from(new Set(deletedParts)) : [],
      shopPages: serializedShopPages,
      deletedShopPageIds: deletedShopPages.length > 0 ? Array.from(new Set(deletedShopPages)) : [],
      jobs: serializedJobs,
      deletedJobIds: deleted.length > 0 ? Array.from(new Set(deleted)) : [],
      ...(Array.isArray(ws.directChats) && ws.directChats.length > 0
        ? { directChats: ws.directChats.map((dc) => this._serializeDirectChat(dc)).filter(Boolean) }
        : {}),
      ...(Array.isArray(ws.deletedDirectChatIds) && ws.deletedDirectChatIds.length > 0
        ? { deletedDirectChatIds: Array.from(new Set(ws.deletedDirectChatIds)) }
        : {}),
      updateLog,
      remoteHashHistory: ws.remoteHashHistory ? ws.remoteHashHistory.slice(0, 30) : [],
      lanSyncDiscovery: normalizeLanSyncDiscovery(ws.lanSyncDiscovery),
      selectedJobId: ws.selectedJobId || ws.selectedHabitId || 'all',
      selectedYear: ws.selectedYear || this.CURRENT_YEAR,
      showQuickLogOnStartup: Boolean(ws.showQuickLogOnStartup),
      backgroundSync: Boolean(ws.backgroundSync),
      dayBoundaryMode: ws.dayBoundaryMode || 'midnight',
      allPreferences: this._buildAllPreferencesForDomain(ws, 'workshop')
    }
  }

  getRiderPayload() {
    this._ensureDomainStores()
    const rs = this.riderState
    const deleted = rs.deletedJobIds || []
    const deletedBikes = rs.deletedBikeIds || []
    const serializedJobs = this._buildJobsArrayForPayload(rs.jobs)
    const serializedBikes = (rs.bikes || []).map((b) => this._serializeBike(b)).filter(Boolean)
    const cutoff = Date.now() - 24 * 60 * 60 * 1000
    const updateLog = (Array.isArray(rs.updateLog) ? rs.updateLog : []).filter(
      (evt) => evt && typeof evt.timestamp === 'number' && evt.timestamp >= cutoff
    )
    const placesData = riderPlacesStore.exportSyncData()
    const savedPlaces = placesData.savedPlaces
    const deletedPlaceIds = placesData.deletedPlaceIds
    const savedRoutes = placesData.savedRoutes
    const deletedRouteIds = placesData.deletedRouteIds
    const savedTrails = placesData.savedTrails
    const deletedTrailIds = placesData.deletedTrailIds
    rs.savedPlaces = savedPlaces
    rs.deletedPlaceIds = deletedPlaceIds
    rs.savedRoutes = savedRoutes
    rs.deletedRouteIds = deletedRouteIds
    rs.savedTrails = savedTrails
    rs.deletedTrailIds = deletedTrailIds
    const rp = rs.profile || {}
    const loc = rs.customerLocation || {}
    return {
      version: 3,
      domain: 'rider',
      updatedAt: typeof rs.updatedAt === 'number' ? rs.updatedAt : 0,
      role: 'customer',
      profile: {
        displayName: String(rp.displayName || '').trim(),
        phone: String(rp.phone || '').trim(),
        email: String(rp.email || '').trim(),
        roleNames: {
          customer: String(rp.roleNames?.customer || '').trim()
        }
      },
      customerLocation: {
        geohash: normalizeGeohash(loc.geohash || '', 8),
        autoUpdateOnVisit: Boolean(loc.autoUpdateOnVisit),
        autoDownloadNearby: Boolean(loc.autoDownloadNearby),
        radiusKm: Number(loc.radiusKm) > 0 ? Number(loc.radiusKm) : 15,
        updatedAt: typeof loc.updatedAt === 'number' ? loc.updatedAt : 0
      },
      bikes: serializedBikes,
      deletedBikeIds: deletedBikes.length > 0 ? Array.from(new Set(deletedBikes)) : [],
      jobs: serializedJobs,
      deletedJobIds: deleted.length > 0 ? Array.from(new Set(deleted)) : [],
      ...(Array.isArray(rs.directChats) && rs.directChats.length > 0
        ? { directChats: rs.directChats.map((dc) => this._serializeDirectChat(dc)).filter(Boolean) }
        : {}),
      ...(Array.isArray(rs.deletedDirectChatIds) && rs.deletedDirectChatIds.length > 0
        ? { deletedDirectChatIds: Array.from(new Set(rs.deletedDirectChatIds)) }
        : {}),
      savedPlaces,
      deletedPlaceIds,
      savedRoutes,
      deletedRouteIds,
      savedTrails,
      deletedTrailIds,
      updateLog,
      remoteHashHistory: rs.remoteHashHistory ? rs.remoteHashHistory.slice(0, 30) : [],
      selectedJobId: rs.selectedJobId || rs.selectedHabitId || 'all',
      selectedYear: rs.selectedYear || this.CURRENT_YEAR,
      showQuickLogOnStartup: Boolean(rs.showQuickLogOnStartup),
      backgroundSync: Boolean(rs.backgroundSync),
      dayBoundaryMode: rs.dayBoundaryMode || 'midnight',
      allPreferences: this._buildAllPreferencesForDomain(rs, 'rider')
    }
  }

  getPayloadFromState() {
    if (this.getActiveDomain() === 'rider') {
      return this.getRiderPayload()
    }
    return this.getWorkshopPayload()
  }

  _restoreJobsIntoTargetState(targetState, parsed) {
    const incomingDeleted = parsed.deletedJobIds || parsed.deletedHabitIds || []
    if (incomingDeleted.length > 0) {
      targetState.deletedJobIds = Array.from(
        new Set([...(targetState.deletedJobIds || []), ...incomingDeleted])
      )
    }
    const deletedSet =
      targetState.deletedJobIds && targetState.deletedJobIds.length > 0
        ? new Set(targetState.deletedJobIds)
        : null
    let rawJobs = Array.isArray(parsed.jobs)
      ? parsed.jobs
      : Array.isArray(parsed.habits)
        ? parsed.habits
        : []
    if (deletedSet) {
      rawJobs = rawJobs.filter((h) => h && h.id && !deletedSet.has(h.id))
    }
    const prevState = this.state
    this.state = targetState
    try {
      targetState.jobs = rawJobs.map((h) => this._restoreSingleJob(h))
    } finally {
      this.state = prevState
    }
    if (!this._lastKnownJobServiceIds) this._lastKnownJobServiceIds = new Map()
    targetState.jobs.forEach((j) => {
      if (!j || !j.id) return
      const svcIds = new Set(
        (Array.isArray(j.services) ? j.services : []).map((s) => s && s.id).filter(Boolean)
      )
      this._lastKnownJobServiceIds.set(j.id, svcIds)
    })
  }

  _restoreDirectChatsIntoTargetState(targetState, parsed) {
    const incomingDeletedDirect = parsed.deletedDirectChatIds || []
    if (incomingDeletedDirect.length > 0) {
      targetState.deletedDirectChatIds = Array.from(
        new Set([...(targetState.deletedDirectChatIds || []), ...incomingDeletedDirect])
      )
    }
    const deletedDirectSet =
      targetState.deletedDirectChatIds && targetState.deletedDirectChatIds.length > 0
        ? new Set(targetState.deletedDirectChatIds)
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
    targetState.directChats = rawDirectChats
      .map((dc) => this._serializeDirectChat(dc))
      .filter(Boolean)
  }

  _mergeRemoteHashes(targetState, hashes) {
    if (!Array.isArray(hashes)) return
    const mergedHashes = []
    const seenHashes = new Set()
    ;[...(targetState.remoteHashHistory || []), ...hashes].forEach((item) => {
      const hashStr =
        typeof item === 'string' ? item : item && typeof item.hash === 'string' ? item.hash : ''
      if (!hashStr || seenHashes.has(hashStr)) return
      seenHashes.add(hashStr)
      mergedHashes.push(hashStr)
    })
    targetState.remoteHashHistory = mergedHashes.slice(-50)
  }

  _applyPreferencesIntoTargetState(targetState, parsed, domain) {
    if (!parsed.allPreferences || typeof parsed.allPreferences !== 'object') return
    const existingLocalStore = this._readFeatureOptionStore(domain)
    targetState.allPreferences = {
      ...(targetState.allPreferences || {
        sortOrder: 'manual',
        sortReverse: false,
        showStreak: false,
        showCount: true,
        showDuration: false,
        description: ''
      }),
      ...parsed.allPreferences
    }
    const syncedNotif = targetState.allPreferences.notificationPrefs
    if (
      syncedNotif &&
      typeof syncedNotif === 'object' &&
      typeof localStorage !== 'undefined' &&
      this.getActiveDomain() === domain
    ) {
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
    this._persistFeatureOptionStore(mergedStore, domain)
  }

  applyRiderPayload(parsed, { emit = true } = {}) {
    if (!parsed) return
    this._ensureDomainStores()
    this._lastLoadedRiderJson = null
    const rs = this.riderState
    rs.domain = 'rider'
    rs.role = 'customer'
    if (this._activeRole === null && normalizeRole(parsed.role) === 'customer') {
      this._activeRole = 'customer'
      this.state = this.riderState
    }

    if (parsed.profile && typeof parsed.profile === 'object') {
      const roleNames = normalizeRoleNames(parsed.profile.roleNames)
      const displayName = String(parsed.profile.displayName || '').trim()
      if (!isBlankOrGenericDisplayName(displayName) && !roleNames.customer) {
        roleNames.customer = displayName
      }
      rs.profile = {
        displayName,
        phone: String(parsed.profile.phone || '').trim(),
        email: String(parsed.profile.email || '').trim(),
        roleNames: { customer: roleNames.customer || '' }
      }
    }

    if (parsed.customerLocation && typeof parsed.customerLocation === 'object') {
      rs.customerLocation = {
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

    this._mergeRemoteHashes(rs, parsed.remoteHashHistory)

    const incomingDeletedBikes = parsed.deletedBikeIds || []
    if (incomingDeletedBikes.length > 0) {
      rs.deletedBikeIds = Array.from(
        new Set([...(rs.deletedBikeIds || []), ...incomingDeletedBikes])
      )
    }
    const deletedBikesSet =
      rs.deletedBikeIds && rs.deletedBikeIds.length > 0 ? new Set(rs.deletedBikeIds) : null
    let rawBikes = Array.isArray(parsed.bikes) ? parsed.bikes : []
    if (deletedBikesSet) {
      rawBikes = rawBikes.filter((b) => b && b.id && !deletedBikesSet.has(b.id))
    }
    rs.bikes = rawBikes
      .map((b) => this._serializeBike({ ...b, bikeContext: 'personal' }))
      .filter(Boolean)

    this._restoreJobsIntoTargetState(rs, parsed)
    this._restoreDirectChatsIntoTargetState(rs, parsed)

    if (
      Array.isArray(parsed.savedPlaces) ||
      Array.isArray(parsed.deletedPlaceIds) ||
      Array.isArray(parsed.savedRoutes) ||
      Array.isArray(parsed.deletedRouteIds) ||
      Array.isArray(parsed.savedTrails) ||
      Array.isArray(parsed.deletedTrailIds)
    ) {
      this._suppressPlacesSync = true
      try {
        riderPlacesStore.importSyncData(
          {
            savedPlaces: parsed.savedPlaces,
            deletedPlaceIds: parsed.deletedPlaceIds,
            savedRoutes: parsed.savedRoutes,
            deletedRouteIds: parsed.deletedRouteIds,
            savedTrails: parsed.savedTrails,
            deletedTrailIds: parsed.deletedTrailIds
          },
          { silent: false }
        )
        const syncedPlaces = riderPlacesStore.exportSyncData()
        rs.savedPlaces = syncedPlaces.savedPlaces
        rs.deletedPlaceIds = syncedPlaces.deletedPlaceIds
        rs.savedRoutes = syncedPlaces.savedRoutes
        rs.deletedRouteIds = syncedPlaces.deletedRouteIds
        rs.savedTrails = syncedPlaces.savedTrails
        rs.deletedTrailIds = syncedPlaces.deletedTrailIds
      } finally {
        this._suppressPlacesSync = false
      }
    }

    if (Array.isArray(parsed.updateLog)) rs.updateLog = parsed.updateLog
    const resolvedSelectedJobId = parsed.selectedJobId || parsed.selectedHabitId || 'all'
    rs.selectedJobId = resolvedSelectedJobId
    rs.selectedHabitId = resolvedSelectedJobId
    rs.selectedYear = parsed.selectedYear || this.CURRENT_YEAR
    rs.showQuickLogOnStartup = Boolean(parsed.showQuickLogOnStartup)
    if (parsed.backgroundSync !== undefined) rs.backgroundSync = Boolean(parsed.backgroundSync)
    if (parsed.dayBoundaryMode !== undefined) {
      rs.dayBoundaryMode = String(parsed.dayBoundaryMode || 'midnight')
    }
    this._applyPreferencesIntoTargetState(rs, parsed, 'rider')
    rs.updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
    this._visibleJobsCache = null
    this._visibleBikesCache = null
    this._mutationRev = (this._mutationRev || 0) + 1
    if (emit) this.emitChange('apply', { domain: 'rider' })
  }

  applyWorkshopPayload(parsed, { emit = true } = {}) {
    if (!parsed) return
    this._ensureDomainStores()
    this._lastLoadedWorkshopJson = null
    const ws = this.workshopState
    ws.domain = 'workshop'
    const incomingRole = parsed.role === null ? null : normalizeRole(parsed.role)
    ws.role =
      this._activeRole === 'shop'
        ? 'shop'
        : incomingRole === 'shop'
          ? 'shop'
          : parsed.role === null
            ? null
            : ws.role
    if (this._activeRole === null && incomingRole === 'shop') {
      this._activeRole = 'shop'
      this.state = this.workshopState
    }

    if (parsed.profile && typeof parsed.profile === 'object') {
      const shopLabel = String(parsed.profile.shopName || '').trim()
      const inferredOwnerName =
        String(parsed.profile.ownerName || '').trim() ||
        (shopLabel && !isBlankOrGenericDisplayName(parsed.profile.displayName)
          ? String(parsed.profile.displayName || '').trim()
          : '')
      const restoredRoleNames = normalizeRoleNames(parsed.profile.roleNames)
      if (!isBlankOrGenericDisplayName(parsed.profile.displayName) && !restoredRoleNames.shop) {
        restoredRoleNames.shop = String(parsed.profile.displayName || '').trim()
      } else if (inferredOwnerName && !restoredRoleNames.shop) {
        restoredRoleNames.shop = inferredOwnerName
      }
      ws.profile = {
        displayName: parsed.profile.displayName || '',
        ownerName: inferredOwnerName,
        staffNames: normalizeStaffNames(parsed.profile.staffNames),
        roleNames: restoredRoleNames,
        shopName: shopLabel,
        shopId: parsed.profile.shopId || (shopLabel ? slugifyShopId(shopLabel) : ''),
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

    this._mergeRemoteHashes(ws, parsed.remoteHashHistory)

    const incomingDeletedBikes = parsed.deletedBikeIds || []
    if (incomingDeletedBikes.length > 0) {
      ws.deletedBikeIds = Array.from(
        new Set([...(ws.deletedBikeIds || []), ...incomingDeletedBikes])
      )
    }
    const deletedBikesSet =
      ws.deletedBikeIds && ws.deletedBikeIds.length > 0 ? new Set(ws.deletedBikeIds) : null
    let rawBikes = Array.isArray(parsed.bikes) ? parsed.bikes : []
    if (deletedBikesSet) {
      rawBikes = rawBikes.filter((b) => b && b.id && !deletedBikesSet.has(b.id))
    }
    ws.bikes = rawBikes.map((b) => this._serializeBike(b)).filter(Boolean)

    const incomingDeletedCustomers = parsed.deletedCustomerIds || []
    if (incomingDeletedCustomers.length > 0) {
      ws.deletedCustomerIds = Array.from(
        new Set([...(ws.deletedCustomerIds || []), ...incomingDeletedCustomers])
      )
    }
    const deletedCustomersSet =
      ws.deletedCustomerIds && ws.deletedCustomerIds.length > 0
        ? new Set(ws.deletedCustomerIds)
        : null
    let rawCustomers = Array.isArray(parsed.customers) ? parsed.customers : []
    if (deletedCustomersSet) {
      rawCustomers = rawCustomers.filter((c) => c && c.id && !deletedCustomersSet.has(c.id))
    }
    ws.customers = rawCustomers.map((c) => this._serializeCustomer(c)).filter(Boolean)

    const incomingDeletedParts = parsed.deletedPartIds || []
    if (incomingDeletedParts.length > 0) {
      ws.deletedPartIds = Array.from(
        new Set([...(ws.deletedPartIds || []), ...incomingDeletedParts])
      )
    }
    const deletedPartsSet =
      ws.deletedPartIds && ws.deletedPartIds.length > 0 ? new Set(ws.deletedPartIds) : null
    let rawParts = Array.isArray(parsed.parts) ? parsed.parts : []
    if (deletedPartsSet) {
      rawParts = rawParts.filter((p) => p && p.id && !deletedPartsSet.has(p.id))
    }
    ws.parts = rawParts.map((p) => this._serializePart(p)).filter(Boolean)

    const restoredPrivateParts = {}
    if (parsed.privateParts && typeof parsed.privateParts === 'object') {
      Object.entries(parsed.privateParts).forEach(([pid, pval]) => {
        if (deletedPartsSet && deletedPartsSet.has(pid)) return
        const s = this._serializePrivatePart(pval, pid, pval?.shopId)
        if (s) restoredPrivateParts[pid] = s
      })
    }
    ws.parts.forEach((p) => {
      if (
        !restoredPrivateParts[p.id] &&
        (p.cost || p.lastOrder || p.orderedBy || p.supplierId || p.supplierPartNo || p.barcode || p.internalNotes)
      ) {
        const s = this._serializePrivatePart(p, p.id, p.shopId)
        if (s) restoredPrivateParts[p.id] = s
      }
    })
    ws.privateParts = restoredPrivateParts

    const incomingDeletedShopPages = parsed.deletedShopPageIds || []
    if (incomingDeletedShopPages.length > 0) {
      ws.deletedShopPageIds = Array.from(
        new Set([...(ws.deletedShopPageIds || []), ...incomingDeletedShopPages])
      )
    }
    const deletedShopPagesSet =
      ws.deletedShopPageIds && ws.deletedShopPageIds.length > 0
        ? new Set(ws.deletedShopPageIds)
        : null
    let rawShopPages = Array.isArray(parsed.shopPages) ? parsed.shopPages : []
    if (deletedShopPagesSet) {
      rawShopPages = rawShopPages.filter((sp) => sp && sp.id && !deletedShopPagesSet.has(sp.id))
    }
    ws.shopPages = rawShopPages.map((sp) => this._serializeShopPage(sp)).filter(Boolean)

    this._restoreJobsIntoTargetState(ws, parsed)
    const prevState = this.state
    this.state = ws
    try {
      this.backfillCustomersFromBikesAndJobs()
    } finally {
      this.state = prevState
    }
    this._restoreDirectChatsIntoTargetState(ws, parsed)

    if (Array.isArray(parsed.updateLog)) ws.updateLog = parsed.updateLog
    if (parsed.lanSyncDiscovery !== undefined) {
      ws.lanSyncDiscovery = normalizeLanSyncDiscovery(parsed.lanSyncDiscovery)
    }
    const resolvedSelectedJobId = parsed.selectedJobId || parsed.selectedHabitId || 'all'
    ws.selectedJobId = resolvedSelectedJobId
    ws.selectedHabitId = resolvedSelectedJobId
    ws.selectedYear = parsed.selectedYear || this.CURRENT_YEAR
    ws.showQuickLogOnStartup = Boolean(parsed.showQuickLogOnStartup)
    if (parsed.backgroundSync !== undefined) ws.backgroundSync = Boolean(parsed.backgroundSync)
    if (parsed.dayBoundaryMode !== undefined) {
      ws.dayBoundaryMode = String(parsed.dayBoundaryMode || 'midnight')
    }
    this._applyPreferencesIntoTargetState(ws, parsed, 'workshop')
    ws.updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
    this._visibleJobsCache = null
    this._visibleBikesCache = null
    this._customersSortedCache = null
    this._mutationRev = (this._mutationRev || 0) + 1
    if (emit) this.emitChange('apply', { domain: 'workshop' })
  }

  _restoreSingleJob(h) {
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
  }

  applyPayloadToState(parsed) {
    if (!parsed) return
    this._lastLoadedRawJson = null
    if (parsed.domain === 'rider') {
      this.applyRiderPayload(parsed)
      return
    }
    if (parsed.domain === 'workshop') {
      this.applyWorkshopPayload(parsed)
      return
    }
    const roleHint = normalizeRole(parsed.role)
    if (roleHint === 'customer') {
      this.applyRiderPayload(parsed)
      return
    }
    if (roleHint === 'shop' || this.getActiveDomain() === 'workshop') {
      this.applyWorkshopPayload(parsed)
      return
    }
    if (this.getActiveDomain() === 'rider') {
      this.applyRiderPayload(parsed)
      return
    }
    this.applyWorkshopPayload(parsed)
  }

  _migrateLegacyCombinedState(parsed) {
    if (!parsed || typeof parsed !== 'object') return false
    this._ensureDomainStores()
    const legacyRole = parsed.role === null ? null : normalizeRole(parsed.role)
    const workshopJobs = []
    const riderJobs = []
    const legacyShopId = String(parsed.profile?.shopId || '').trim() || slugifyShopId(parsed.profile?.shopName || '')
    const rawJobs = Array.isArray(parsed.jobs)
      ? parsed.jobs
      : Array.isArray(parsed.habits)
        ? parsed.habits
        : []

    rawJobs.forEach((j) => {
      if (!j || typeof j !== 'object') return
      const ctx = this.normalizeJobContext(j.jobContext)
      let target = ctx
      if (!target) {
        const jShopId = String(j.shopId || '').trim()
        const jCreated = normalizeRole(j.createdByRole)
        if (legacyShopId && jShopId && jShopId === legacyShopId) target = 'workshop'
        else if (jCreated === 'customer' && !j.booking?.receivedAt) target = 'personal'
        else if (legacyShopId && jShopId && jShopId !== legacyShopId) target = 'personal'
        else if (jCreated === 'shop') target = 'workshop'
        else target = legacyRole === 'customer' ? 'personal' : 'workshop'
      }
      if (target === 'personal') riderJobs.push({ ...j, jobContext: 'personal' })
      else workshopJobs.push({ ...j, jobContext: 'workshop' })
    })

    const workshopBikeIds = new Set(workshopJobs.map((j) => j.bike || j.theBike?.id).filter(Boolean))
    const riderBikeIds = new Set(riderJobs.map((j) => j.bike || j.theBike?.id).filter(Boolean))
    const workshopBikes = []
    const riderBikes = []
    ;(Array.isArray(parsed.bikes) ? parsed.bikes : []).forEach((b) => {
      if (!b || typeof b !== 'object') return
      const bCtx = this.normalizeJobContext(b.bikeContext)
      if (bCtx === 'personal' || (!bCtx && riderBikeIds.has(b.id) && !workshopBikeIds.has(b.id))) {
        riderBikes.push({ ...b, bikeContext: 'personal' })
      } else if (bCtx === 'workshop' || (!bCtx && workshopBikeIds.has(b.id))) {
        workshopBikes.push({ ...b, bikeContext: 'workshop' })
      } else if (legacyRole === 'customer') {
        riderBikes.push({ ...b, bikeContext: 'personal' })
      } else {
        workshopBikes.push({ ...b, bikeContext: 'workshop' })
      }
    })

    const workshopChats = []
    const riderChats = []
    ;(Array.isArray(parsed.directChats) ? parsed.directChats : []).forEach((dc) => {
      if (!dc || typeof dc !== 'object') return
      const dcShopId = String(dc.shopId || '').trim()
      if (legacyShopId && dcShopId && dcShopId === legacyShopId && legacyRole !== 'customer') {
        workshopChats.push(dc)
      } else if (legacyRole === 'customer') {
        riderChats.push(dc)
      } else {
        workshopChats.push(dc)
      }
    })

    const placesData = riderPlacesStore.exportSyncData()
    this.applyWorkshopPayload(
      {
        ...parsed,
        domain: 'workshop',
        role: 'shop',
        jobs: workshopJobs,
        bikes: workshopBikes,
        directChats: workshopChats
      },
      { emit: false }
    )
    this.applyRiderPayload(
      {
        domain: 'rider',
        role: 'customer',
        updatedAt: parsed.updatedAt || Date.now(),
        profile: {
          displayName: parsed.profile?.roleNames?.customer || (legacyRole === 'customer' ? parsed.profile?.displayName : '') || '',
          phone: legacyRole === 'customer' ? parsed.profile?.phone || '' : '',
          email: legacyRole === 'customer' ? parsed.profile?.email || '' : '',
          roleNames: { customer: parsed.profile?.roleNames?.customer || '' }
        },
        ...(parsed.customerLocation ? { customerLocation: parsed.customerLocation } : {}),
        jobs: riderJobs,
        deletedJobIds: parsed.deletedJobIds || parsed.deletedHabitIds || [],
        bikes: riderBikes,
        deletedBikeIds: parsed.deletedBikeIds || [],
        directChats: riderChats,
        deletedDirectChatIds: parsed.deletedDirectChatIds || [],
        savedPlaces: placesData.savedPlaces,
        deletedPlaceIds: placesData.deletedPlaceIds,
        savedRoutes: placesData.savedRoutes,
        deletedRouteIds: placesData.deletedRouteIds,
        savedTrails: placesData.savedTrails,
        deletedTrailIds: placesData.deletedTrailIds,
        allPreferences: parsed.allPreferences
      },
      { emit: false }
    )

    this._activeRole = legacyRole
    if (legacyRole === 'customer') {
      this.state = this.riderState
      this.state.role = 'customer'
    } else if (legacyRole === 'shop') {
      this.state = this.workshopState
      this.state.role = 'shop'
    } else {
      this.state = this.workshopState
      this.state.role = null
    }

    if (typeof localStorage !== 'undefined') {
      try {
        if (legacyRole) localStorage.setItem(STORAGE_KEYS.ACTIVE_ROLE, legacyRole)
        else localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROLE)
        localStorage.setItem(STORAGE_KEYS.WORKSHOP_STATE, JSON.stringify(this.getWorkshopPayload()))
        localStorage.setItem(STORAGE_KEYS.RIDER_STATE, JSON.stringify(this.getRiderPayload()))
        localStorage.removeItem(STORAGE_KEYS.STATE)
        localStorage.removeItem(LEGACY_STORAGE_KEYS.STATE)
      } catch {
        // ignore quota errors during migration; normal saveState will spill to IDB
      }
    }
    return true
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
        localStorage.getItem(STORAGE_KEYS.WORKSHOP_STATE) ||
          localStorage.getItem(STORAGE_KEYS.RIDER_STATE) ||
          localStorage.getItem(STORAGE_KEYS.STATE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.STATE)
      )
      return savedEngine === 'indexedDB' && !hasLocalCopy && !this._idbHydrated
    } catch {
      return false
    }
  }

  _syncActiveStatePointerFromStorage() {
    let savedRole = null
    if (typeof localStorage !== 'undefined') {
      try {
        const rawRole = localStorage.getItem(STORAGE_KEYS.ACTIVE_ROLE)
        if (rawRole) savedRole = normalizeRole(rawRole)
      } catch {
        // ignore
      }
    }
    if (savedRole) {
      this._activeRole = savedRole
      this.state = savedRole === 'customer' ? this.riderState : this.workshopState
      this.state.role = savedRole
    } else if (!this._activeRole) {
      this.state = this.workshopState
      this.workshopState.role = this.workshopState.role === 'shop' ? 'shop' : null
    }
  }

  loadState() {
    try {
      if (typeof localStorage === 'undefined') return this.state
      this._ensureDomainStores()
      const savedEngine =
        localStorage.getItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.ACTIVE_STORAGE_ENGINE) ||
        localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.STORAGE_ENGINE)
      if (savedEngine === 'indexedDB' || savedEngine === 'localStorage') {
        this.activeStorageEngine = savedEngine
      }

      const rawWs = localStorage.getItem(STORAGE_KEYS.WORKSHOP_STATE)
      const rawRs = localStorage.getItem(STORAGE_KEYS.RIDER_STATE)
      const rawLegacy =
        localStorage.getItem(STORAGE_KEYS.STATE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.STATE)

      if (!rawWs && !rawRs && rawLegacy) {
        this._migrateLegacyCombinedState(JSON.parse(rawLegacy))
        this.emitChange('apply', { migrated: true })
        return this.state
      }

      let changed = false
      if (rawWs && rawWs !== this._lastLoadedWorkshopJson) {
        this.applyWorkshopPayload(JSON.parse(rawWs), { emit: false })
        this._lastLoadedWorkshopJson = rawWs
        changed = true
      }
      if (rawRs && rawRs !== this._lastLoadedRiderJson) {
        this.applyRiderPayload(JSON.parse(rawRs), { emit: false })
        this._lastLoadedRiderJson = rawRs
        changed = true
      }
      if (!rawWs && !rawRs && this.activeStorageEngine === 'indexedDB' && !this._idbHydrated && typeof indexedDB !== 'undefined') {
        Promise.all([
          this.IndexedDBDriver.getItem(STORAGE_KEYS.WORKSHOP_STATE).catch(() => null),
          this.IndexedDBDriver.getItem(STORAGE_KEYS.RIDER_STATE).catch(() => null),
          this.IndexedDBDriver.getItem(STORAGE_KEYS.STATE).catch(() => null)
        ])
          .then(([idbWs, idbRs, idbLegacy]) => {
            this._idbHydrated = true
            if (!idbWs && !idbRs && idbLegacy) {
              const parsed = typeof idbLegacy === 'string' ? JSON.parse(idbLegacy) : idbLegacy
              this._migrateLegacyCombinedState(parsed)
            } else {
              if (idbWs) {
                this.applyWorkshopPayload(typeof idbWs === 'string' ? JSON.parse(idbWs) : idbWs, { emit: false })
              }
              if (idbRs) {
                this.applyRiderPayload(typeof idbRs === 'string' ? JSON.parse(idbRs) : idbRs, { emit: false })
              }
              this._syncActiveStatePointerFromStorage()
            }
            this.emitChange('apply', { idbHydrated: true })
            this.dispatchEvent(new Event('idb_hydrated'))
          })
          .catch(() => {})
        return this.state
      }
      this._syncActiveStatePointerFromStorage()
      if (changed) {
        this.emitChange('apply')
      }
    } catch (e) {
      logger.error('Failed synchronous loadState:', e)
    }
    return this.state
  }

  loadStateAsync() {
    this._ensureDomainStores()
    if (this.activeStorageEngine === 'indexedDB' && this._idbHydrated) {
      return Promise.resolve(this.state)
    }
    if (this.activeStorageEngine === 'localStorage' && typeof localStorage !== 'undefined') {
      try {
        const rawWs = localStorage.getItem(STORAGE_KEYS.WORKSHOP_STATE)
        const rawRs = localStorage.getItem(STORAGE_KEYS.RIDER_STATE)
        const rawLegacy =
          localStorage.getItem(STORAGE_KEYS.STATE) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.STATE)
        if (!rawWs && !rawRs && rawLegacy) {
          this.loadState()
          return Promise.resolve(this.state)
        }
        if (
          (rawWs || rawRs) &&
          rawWs === this._lastLoadedWorkshopJson &&
          rawRs === this._lastLoadedRiderJson
        ) {
          this._syncActiveStatePointerFromStorage()
          return Promise.resolve(this.state)
        }
      } catch {
        // fall through to driver
      }
    }
    const driver = this.getDriver()
    return Promise.all([
      driver.getItem(STORAGE_KEYS.WORKSHOP_STATE).catch(() => null),
      driver.getItem(STORAGE_KEYS.RIDER_STATE).catch(() => null),
      driver.getItem(STORAGE_KEYS.STATE).catch(() => null)
    ])
      .then(([rawWs, rawRs, rawLegacy]) => {
        if (!rawWs && !rawRs && rawLegacy) {
          const parsed = typeof rawLegacy === 'string' ? JSON.parse(rawLegacy) : rawLegacy
          this._migrateLegacyCombinedState(parsed)
        } else if (rawWs || rawRs) {
          if (rawWs && (typeof rawWs !== 'string' || rawWs !== this._lastLoadedWorkshopJson)) {
            this.applyWorkshopPayload(typeof rawWs === 'string' ? JSON.parse(rawWs) : rawWs, { emit: false })
            if (typeof rawWs === 'string') this._lastLoadedWorkshopJson = rawWs
          }
          if (rawRs && (typeof rawRs !== 'string' || rawRs !== this._lastLoadedRiderJson)) {
            this.applyRiderPayload(typeof rawRs === 'string' ? JSON.parse(rawRs) : rawRs, { emit: false })
            if (typeof rawRs === 'string') this._lastLoadedRiderJson = rawRs
          }
          this._syncActiveStatePointerFromStorage()
          this.emitChange('apply')
        } else {
          this.loadState()
        }
        if (this.activeStorageEngine === 'indexedDB') {
          this._idbHydrated = true
          this.dispatchEvent(new Event('idb_hydrated'))
        }
        return this.state
      })
      .catch(() => this.loadState())
  }

  saveDomainState(domain, skipRemoteSync = false, options = {}) {
    this._ensureDomainStores()
    this._mutationRev = (this._mutationRev || 0) + 1
    const targetDomain = domain === 'rider' ? 'rider' : 'workshop'
    const targetState = targetDomain === 'rider' ? this.riderState : this.workshopState
    const storageKey =
      targetDomain === 'rider' ? STORAGE_KEYS.RIDER_STATE : STORAGE_KEYS.WORKSHOP_STATE
    const silent = Boolean(options?.silent)

    if (!skipRemoteSync) {
      const now = Date.now()
      const prevTs = Number(targetState.updatedAt || 0) || 0
      targetState.updatedAt = prevTs >= now ? prevTs + 1 : now
    }
    const payload = targetDomain === 'rider' ? this.getRiderPayload() : this.getWorkshopPayload()
    const payloadStr = JSON.stringify(payload)

    const payloadBytes = payloadStr.length * 2
    let estimatedBytes
    if (payloadBytes >= this.localStorageQuotaThresholdBytes) {
      estimatedBytes = payloadBytes
    } else if (
      typeof localStorage !== 'undefined' &&
      this.localStorageQuotaThresholdBytes >= 1024 * 1024 &&
      this._cachedNonStateLsChars !== null &&
      this._cachedNonStateLsLen === localStorage.length &&
      Date.now() - this._cachedNonStateLsAt < 30000
    ) {
      const otherKey =
        storageKey === STORAGE_KEYS.RIDER_STATE
          ? STORAGE_KEYS.WORKSHOP_STATE
          : STORAGE_KEYS.RIDER_STATE
      const otherJson =
        storageKey === STORAGE_KEYS.RIDER_STATE
          ? this._lastLoadedWorkshopJson
          : this._lastLoadedRiderJson
      const fastBytes =
        (storageKey.length +
          payloadStr.length +
          (otherJson ? otherKey.length + otherJson.length : 0) +
          this._cachedNonStateLsChars) *
        2
      if (fastBytes < this.localStorageQuotaThresholdBytes * 0.85) {
        estimatedBytes = fastBytes
      } else {
        const usage = this.measureLocalStorageUsage(payloadStr, storageKey)
        estimatedBytes = usage.totalBytes
        this._cachedNonStateLsChars = usage.nonStateChars
        this._cachedNonStateLsLen = usage.keyCount
        this._cachedNonStateLsAt = Date.now()
      }
    } else if (typeof this.measureLocalStorageUsage === 'function') {
      const usage = this.measureLocalStorageUsage(payloadStr, storageKey)
      estimatedBytes = usage.totalBytes
      this._cachedNonStateLsChars = usage.nonStateChars
      this._cachedNonStateLsLen = usage.keyCount
      this._cachedNonStateLsAt = Date.now()
    } else {
      estimatedBytes = this.getLocalStorageUsageBytes(payloadStr, storageKey)
    }
    const isRunningOutOfSpace = estimatedBytes >= this.localStorageQuotaThresholdBytes

    if (this.activeStorageEngine === 'localStorage' && isRunningOutOfSpace) {
      this.autoMigrateToIndexedDB(payloadStr, 'low_space_threshold', storageKey)
    } else {
      let quotaTriggeredMigration = false
      let wroteToLocalStorage = false
      if (typeof localStorage !== 'undefined') {
        if (!isRunningOutOfSpace) {
          try {
            localStorage.setItem(storageKey, payloadStr)
            localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, this.activeStorageEngine)
            wroteToLocalStorage = true
            if (targetDomain === 'rider') this._lastLoadedRiderJson = payloadStr
            else this._lastLoadedWorkshopJson = payloadStr
            this._cachedNonStateLsLen = localStorage.length
          } catch (e) {
            if (this.activeStorageEngine === 'localStorage' || this.isQuotaExceededError(e)) {
              quotaTriggeredMigration = true
              this.autoMigrateToIndexedDB(payloadStr, 'quota_exceeded', storageKey)
            } else {
              logger.warn('LocalStorage save fallback warning:', e)
            }
          }
        } else {
          try {
            localStorage.removeItem(storageKey)
            localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, 'indexedDB')
            this._cachedNonStateLsLen = localStorage.length
          } catch {
            // ignore
          }
        }
      }
      if (!quotaTriggeredMigration) {
        const driver = this.getDriver()
        if (!(driver === this.LocalStorageDriver && wroteToLocalStorage)) {
          driver.setItem(storageKey, payloadStr, payload).catch((err) => {
            if (this.activeStorageEngine === 'localStorage' && this.isQuotaExceededError(err)) {
              this.autoMigrateToIndexedDB(payloadStr, 'quota_exceeded', storageKey)
            } else {
              logger.error('Failed to save state to driver:', err)
            }
          })
        }
      }
    }

    if (!skipRemoteSync) {
      if (this.SyncManager || this.SyncTargets) {
        const channel =
          typeof this.SyncManager?.getChannel === 'function'
            ? this.SyncManager.getChannel(targetDomain)
            : this.SyncManager
        if (channel && typeof channel.isTargetEnabled === 'function') {
          if (channel.isTargetEnabled('firestore') || channel.isTargetEnabled('localLan')) {
            channel.broadcastWriteDebounced(null, 300)
          }
        }
        if (
          this.SyncTargets &&
          this.SyncTargets.Firestore &&
          typeof this.SyncTargets.Firestore.syncAllSharedHabits === 'function'
        ) {
          this.SyncTargets.Firestore.syncAllSharedHabits()
        }
      } else {
        let shouldWakeSync = this.isCloudSyncConfigured()
        if (!shouldWakeSync && typeof localStorage !== 'undefined') {
          try {
            const rawTargets = JSON.parse(localStorage.getItem(STORAGE_KEYS.SYNC_TARGETS) || '[]')
            if (Array.isArray(rawTargets) && rawTargets.includes('localLan')) {
              shouldWakeSync = true
            }
          } catch {
            // ignore malformed JSON
          }
        }
        if (!shouldWakeSync) {
          shouldWakeSync =
            (Array.isArray(targetState.jobs) &&
              targetState.jobs.some((j) => j?.sharing?.enabled)) ||
            (Array.isArray(targetState.directChats) &&
              targetState.directChats.some((c) => c?.sharing?.enabled))
        }
        if (shouldWakeSync) {
          this.ensureSyncReady()
            .then(() => {
              const channel =
                typeof this.SyncManager?.getChannel === 'function'
                  ? this.SyncManager.getChannel(targetDomain)
                  : this.SyncManager
              if (channel && typeof channel.isTargetEnabled === 'function') {
                if (channel.isTargetEnabled('firestore') || channel.isTargetEnabled('localLan')) {
                  channel.broadcastWriteDebounced(null, 300)
                }
              }
              if (
                this.SyncTargets?.Firestore &&
                typeof this.SyncTargets.Firestore.syncAllSharedHabits === 'function'
              ) {
                this.SyncTargets.Firestore.syncAllSharedHabits()
              }
            })
            .catch(() => {})
        }
      }
    }
    if (!silent) this.emitChange('save', { domain: targetDomain })
  }

  saveState(skipRemoteSync = false, options = {}) {
    if (!this.state) return
    const activeDomain = this.getActiveDomain()
    if (typeof localStorage !== 'undefined' && this._activeRole) {
      try {
        localStorage.setItem(STORAGE_KEYS.ACTIVE_ROLE, this._activeRole)
      } catch {
        // ignore
      }
    }
    this.saveDomainState(activeDomain || 'workshop', skipRemoteSync, options)
  }

  isCloudSyncConfigured() {
    if (this.SyncManager) {
      return Boolean(
        this.SyncManager.isTargetEnabled?.('firestore') && this.SyncManager.settings?.passphrase
      )
    }
    if (typeof localStorage === 'undefined') return false
    try {
      const pass = String(localStorage.getItem(STORAGE_KEYS.SYNC_PASSPHRASE) || '').trim()
      if (!pass) return false
      const rawTargets = JSON.parse(localStorage.getItem(STORAGE_KEYS.SYNC_TARGETS) || '[]')
      return Array.isArray(rawTargets) && rawTargets.includes('firestore')
    } catch {
      return false
    }
  }

  ensureCustomerCsvReady() {
    if (this._customerCsvLoaded) return Promise.resolve(this)
    if (!this._customerCsvPromise) {
      this._customerCsvPromise = import('./core/customerCsvMixin.js')
        .then(({ CustomerCsvMethods }) => {
          if (!this._customerCsvLoaded) {
            applyMixin(LocalFirstCore, CustomerCsvMethods)
            this._customerCsvLoaded = true
          }
          return this
        })
        .catch((err) => {
          this._customerCsvPromise = null
          throw err
        })
    }
    return this._customerCsvPromise
  }

  ensureSyncReady() {
    if (this._syncRuntime && this.SyncTargets && this.SyncManager) {
      return Promise.resolve(this)
    }
    if (this._syncRuntime) {
      if (!this.SyncTargets) this._setupSyncTargets()
      if (!this.SyncManager) this._setupSyncManager()
      return Promise.resolve(this)
    }
    if (!this._syncRuntimePromise) {
      this._syncRuntimePromise = import('./sync/syncRuntime.js')
        .then((mod) => {
          this._syncRuntime = mod
          if (!this.SyncTargets) this._setupSyncTargets()
          if (!this.SyncManager) this._setupSyncManager()
          return this
        })
        .catch((err) => {
          this._syncRuntimePromise = null
          throw err
        })
    }
    return this._syncRuntimePromise
  }

  _setupSyncTargets() {
    if (!this._syncRuntime) {
      this.SyncTargets = null
      return
    }
    this.SyncTargets = {
      Firestore: this._syncRuntime.createFirestoreSyncTarget(this),
      LocalLAN: this._syncRuntime.createLocalLanSyncTarget(this)
    }
  }

  _setupSyncManager() {
    if (!this._syncRuntime) {
      this.SyncManager = null
      return
    }
    this.SyncManager = this._syncRuntime.createSyncManager(this)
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
applyMixin(LocalFirstCore, CustomersMethods)
applyMixin(LocalFirstCore, BikesMethods)
applyMixin(LocalFirstCore, JobPartsMethods)
applyMixin(LocalFirstCore, RolesMethods)
applyMixin(LocalFirstCore, NotificationsMethods)
applyMixin(LocalFirstCore, StorageMethods)
applyMixin(LocalFirstCore, FeatureOptionsMethods)

export const localFirst = new LocalFirstCore()
export default localFirst
