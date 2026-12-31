import { STORAGE_KEYS, DEFAULT_FEATURE_OPTIONS, FEATURE_OPTION_DEFS } from './constants.js'
import { createInitialState } from './stateSchema.js'

const RIDER_FEATURE_KEYS = new Set(
  FEATURE_OPTION_DEFS.filter((d) => d.role === 'customer').map((d) => d.key)
)
const WORKSHOP_FEATURE_KEYS = new Set(
  FEATURE_OPTION_DEFS.filter((d) => d.role !== 'customer').map((d) => d.key)
)

function keysForDomain(domain) {
  if (domain === 'rider') return RIDER_FEATURE_KEYS
  if (domain === 'workshop') return WORKSHOP_FEATURE_KEYS
  return new Set(Object.keys(DEFAULT_FEATURE_OPTIONS))
}

export class FeatureOptionsMethods {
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

  _readFeatureOptionStore(domainOverride = null) {
    const base = this._defaultFeatureOptionStore()
    let foundAny = false
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.FEATURE_OPTIONS)
        if (raw) {
          const parsed = this._normalizeFeatureOptionStore(JSON.parse(raw))
          Object.keys(DEFAULT_FEATURE_OPTIONS).forEach((k) => {
            base.values[k] = parsed.values[k]
            base.syncScopes[k] = parsed.syncScopes[k]
            if (parsed.keyUpdatedAt[k]) base.keyUpdatedAt[k] = parsed.keyUpdatedAt[k]
          })
          base.updatedAt = Math.max(base.updatedAt, parsed.updatedAt)
          foundAny = true
        }
      } catch {
        // ignore storage parse error
      }
    }
    const mergeFromOpts = (opts, allowedKeys) => {
      if (!opts || typeof opts !== 'object') return
      const parsed = this._normalizeFeatureOptionStore(opts)
      allowedKeys.forEach((k) => {
        if (opts[k] !== undefined || (opts.values && opts.values[k] !== undefined)) {
          base.values[k] = parsed.values[k]
          base.syncScopes[k] = parsed.syncScopes[k]
          if (parsed.keyUpdatedAt[k]) base.keyUpdatedAt[k] = parsed.keyUpdatedAt[k]
          foundAny = true
        }
      })
      base.updatedAt = Math.max(base.updatedAt, parsed.updatedAt)
    }
    if (domainOverride === 'rider') {
      mergeFromOpts(this.riderState?.allPreferences?.featureOptions, RIDER_FEATURE_KEYS)
    } else if (domainOverride === 'workshop') {
      mergeFromOpts(this.workshopState?.allPreferences?.featureOptions, WORKSHOP_FEATURE_KEYS)
    } else {
      mergeFromOpts(this.workshopState?.allPreferences?.featureOptions, WORKSHOP_FEATURE_KEYS)
      mergeFromOpts(this.riderState?.allPreferences?.featureOptions, RIDER_FEATURE_KEYS)
      if (!foundAny && this.state?.allPreferences?.featureOptions) {
        mergeFromOpts(
          this.state.allPreferences.featureOptions,
          new Set(Object.keys(DEFAULT_FEATURE_OPTIONS))
        )
      }
    }
    return base
  }

  _serializeFeatureOptionsForSync(domainOverride = null) {
    const store = this._readFeatureOptionStore(domainOverride)
    const allowedKeys = keysForDomain(domainOverride)
    const synced = { syncScopes: {}, keyUpdatedAt: {}, updatedAt: 0 }
    let hasAnySynced = false
    allowedKeys.forEach((k) => {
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

  _persistDomainFeatureOptions(targetState, normalized, allowedKeys) {
    if (!targetState) return
    if (!targetState.allPreferences || typeof targetState.allPreferences !== 'object') {
      targetState.allPreferences = {
        sortOrder: 'manual',
        sortReverse: false,
        showStreak: false,
        showCount: true,
        showDuration: false,
        description: ''
      }
    }
    const domainObj = { syncScopes: {}, keyUpdatedAt: {}, updatedAt: 0 }
    let hasCustom = false
    allowedKeys.forEach((k) => {
      domainObj[k] = Boolean(normalized.values[k])
      domainObj.syncScopes[k] = normalized.syncScopes[k]
      if (normalized.keyUpdatedAt[k]) {
        domainObj.keyUpdatedAt[k] = normalized.keyUpdatedAt[k]
        if (normalized.keyUpdatedAt[k] > domainObj.updatedAt) {
          domainObj.updatedAt = normalized.keyUpdatedAt[k]
        }
      }
      if (normalized.values[k] || normalized.syncScopes[k] === 'sync' || normalized.keyUpdatedAt[k]) {
        hasCustom = true
      }
    })
    if (hasCustom) {
      if (domainObj.updatedAt === 0 && normalized.updatedAt > 0) {
        domainObj.updatedAt = normalized.updatedAt
      }
      targetState.allPreferences.featureOptions = domainObj
    } else if (targetState.allPreferences.featureOptions) {
      delete targetState.allPreferences.featureOptions
    }
  }

  _persistFeatureOptionStore(store, domainOverride = null) {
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
    if (!domainOverride || domainOverride === 'workshop') {
      this._persistDomainFeatureOptions(this.workshopState, normalized, WORKSHOP_FEATURE_KEYS)
    }
    if (!domainOverride || domainOverride === 'rider') {
      this._persistDomainFeatureOptions(this.riderState, normalized, RIDER_FEATURE_KEYS)
    }
    if (this.state !== this.workshopState && this.state !== this.riderState) {
      this._persistDomainFeatureOptions(
        this.state,
        normalized,
        new Set(Object.keys(DEFAULT_FEATURE_OPTIONS))
      )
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
    let touchedWorkshop = false
    let touchedRider = false
    Object.keys(DEFAULT_FEATURE_OPTIONS).forEach((k) => {
      let touched = false
      if (partialValues && partialValues[k] !== undefined) {
        store.values[k] = Boolean(partialValues[k])
        store.keyUpdatedAt[k] = now
        touched = true
      }
      if (partialSyncScopes && partialSyncScopes[k] !== undefined) {
        store.syncScopes[k] = partialSyncScopes[k] === 'sync' ? 'sync' : 'local'
        store.keyUpdatedAt[k] = now
        touched = true
      }
      if (touched) {
        if (RIDER_FEATURE_KEYS.has(k)) touchedRider = true
        else touchedWorkshop = true
      }
    })
    store.updatedAt = now
    const saved = this._persistFeatureOptionStore(store)
    if (touchedWorkshop && this.workshopState) {
      this.workshopState.updatedAt = now
      if (typeof this.saveDomainState === 'function') this.saveDomainState('workshop')
      else this.saveState()
    }
    if (touchedRider && this.riderState) {
      this.riderState.updatedAt = now
      if (typeof this.saveDomainState === 'function') this.saveDomainState('rider')
      else this.saveState()
    }
    if (!touchedWorkshop && !touchedRider) {
      this.state.updatedAt = now
      this.saveState()
    }
    this.emitChange('feature_options', { options: saved.values, syncScopes: saved.syncScopes })
    return { ...saved.values }
  }
}
