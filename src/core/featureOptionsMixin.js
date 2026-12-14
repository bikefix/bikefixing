import { STORAGE_KEYS, DEFAULT_FEATURE_OPTIONS } from './constants.js'
import { createInitialState } from './stateSchema.js'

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
}
