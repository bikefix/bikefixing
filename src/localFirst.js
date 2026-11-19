import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'
import { CryptoKeys, E2EE } from './crypto.js'
import store from './store.js'

export const STATUSES = [
  'Booked',
  'ToDo',
  'Ready',
  'AwaitingCustomer',
  'AwaitingParts',
  'Collected',
  'filed'
]

export const COLOR_PALETTE = [
  '#795548',
  '#E67C73',
  '#D50000',
  '#F4511E',
  '#EF6C00',
  '#F09300',
  '#009688',
  '#0B8043',
  '#7CB342',
  '#33B679',
  '#039BE5',
  '#3F51B5',
  '#7986CB',
  '#8E24AA'
]

export function formatDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function hashNow(n = 0) {
  return Math.floor(Date.now() / (15 * 60 * 1000) + n).toString(36)
}

export function getStatus(job) {
  if (!job) return 'Booked'
  const legacyJob = { ...job, ...(typeof job.status === 'object' ? job.status : {}) }
  if (typeof job.status === 'string' && STATUSES.includes(job.status) && !legacyJob[job.status]) {
    return job.status
  }
  return STATUSES.reduce((a, v) => {
    if (legacyJob[v] && (!legacyJob[a] || legacyJob[a] <= legacyJob[v])) {
      return v
    }
    return a
  }, 'Booked')
}

const STORAGE_KEY = 'habitual_tracker_v1'
const CURRENT_YEAR = new Date().getFullYear()

function createInitialState() {
  const habits = []
  return {
    version: 2,
    role: null, // 'shop' | 'customer' | null (null triggers first-time prompt)
    profile: {
      displayName: '',
      shopName: '',
      phone: '',
      email: ''
    },
    habits,
    get jobs() {
      return this.habits
    },
    set jobs(val) {
      this.habits = Array.isArray(val) ? val : []
    },
    deletedHabitIds: [],
    get deletedJobIds() {
      return this.deletedHabitIds
    },
    set deletedJobIds(val) {
      this.deletedHabitIds = Array.isArray(val) ? val : []
    },
    remoteHashHistory: [],
    updateLog: [],
    selectedHabitId: 'all',
    selectedYear: CURRENT_YEAR,
    showQuickLogOnStartup: false,
    backgroundSync: false,
    dayBoundaryMode: 'midnight',
    allPreferences: {
      sortOrder: 'manual',
      sortReverse: false,
      showStreak: false,
      showCount: true,
      showDuration: false,
      description: ''
    },
    updatedAt: Date.now()
  }
}

export const LocalStorageDriver = {
  name: 'localStorage',
  getItem(key) {
    try {
      if (typeof localStorage === 'undefined') return Promise.resolve(null)
      return Promise.resolve(localStorage.getItem(key))
    } catch (e) {
      return Promise.reject(e)
    }
  },
  setItem(key, value) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(key, value)
      }
      return Promise.resolve()
    } catch (e) {
      return Promise.reject(e)
    }
  },
  removeItem(key) {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.removeItem(key)
      }
      return Promise.resolve()
    } catch (e) {
      return Promise.reject(e)
    }
  },
  saveLog() {
    return Promise.resolve(true)
  },
  saveHabit() {
    return Promise.resolve(true)
  },
  saveSettings() {
    return Promise.resolve(true)
  }
}

export const IndexedDBDriver = {
  name: 'indexedDB',
  dbName: 'habitual_db',
  storeName: 'kv_store',
  dbPromise: null,

  getDB() {
    if (this.dbPromise) return this.dbPromise
    const self = this
    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB not supported in this browser.'))
        return
      }
      const req = indexedDB.open(self.dbName, 2)
      req.onupgradeneeded = (e) => {
        const db = e.target.result
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' })
        }
        if (!db.objectStoreNames.contains('habits')) {
          db.createObjectStore('habits', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('logs')) {
          db.createObjectStore('logs', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains(self.storeName)) {
          db.createObjectStore(self.storeName)
        }
      }
      req.onsuccess = (e) => {
        const db = e.target.result
        db.onversionchange = () => {
          db.close()
          self.dbPromise = null
        }
        resolve(db)
      }
      req.onerror = (e) => {
        self.dbPromise = null
        reject(e.target.error)
      }
    })
    return this.dbPromise
  },

  getItem(key) {
    const self = this
    if (key !== STORAGE_KEY) {
      return this.getDB().then(
        (db) =>
          new Promise((resolve, reject) => {
            const tx = db.transaction(self.storeName, 'readonly')
            const st = tx.objectStore(self.storeName)
            const req = st.get(key)
            req.onsuccess = () => resolve(req.result !== undefined ? req.result : null)
            req.onerror = (e) => reject(e.target.error)
          })
      )
    }

    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          if (
            !db.objectStoreNames.contains('settings') ||
            !db.objectStoreNames.contains('habits') ||
            !db.objectStoreNames.contains('logs')
          ) {
            const tx = db.transaction(self.storeName, 'readonly')
            const req = tx.objectStore(self.storeName).get(key)
            req.onsuccess = () => resolve(req.result !== undefined ? req.result : null)
            req.onerror = (e) => reject(e.target.error)
            return
          }

          const tx = db.transaction(['settings', 'habits', 'logs', self.storeName], 'readonly')
          const settingsReq = tx.objectStore('settings').getAll()
          const habitsReq = tx.objectStore('habits').getAll()
          const logsReq = tx.objectStore('logs').getAll()
          const legacyReq = tx.objectStore(self.storeName).get(key)

          tx.oncomplete = () => {
            const settingsArr = settingsReq.result || []
            const habitsArr = habitsReq.result || []
            const logsArr = logsReq.result || []
            const legacyData = legacyReq.result

            if (settingsArr.length === 0 && habitsArr.length === 0 && logsArr.length === 0) {
              resolve(legacyData !== undefined ? legacyData : null)
              return
            }

            if (legacyData && typeof legacyData === 'string') {
              try {
                const parsedLegacy = JSON.parse(legacyData)
                // Reconstruct granular logs onto habits
                const habitsMap = new Map()
                habitsArr.forEach((h) => {
                  h.logs = h.logs || {}
                  habitsMap.set(h.id, h)
                })
                logsArr.forEach((logEntry) => {
                  const date = logEntry.date || logEntry.id.substring(logEntry.id.length - 10)
                  const habitId =
                    logEntry.habitId || logEntry.id.substring(0, logEntry.id.length - 11)
                  const habit = habitsMap.get(habitId)
                  if (habit) {
                    habit.logs[date] = {
                      count: logEntry.count || 0,
                      note: logEntry.note || ''
                    }
                    if (logEntry.status) habit.logs[date].status = logEntry.status
                    if (logEntry.unverified) habit.logs[date].unverified = true
                  }
                })
                if (habitsArr.length > 0) {
                  parsedLegacy.habits = habitsArr
                }
                settingsArr.forEach((s) => {
                  parsedLegacy[s.key] = s.value
                })
                resolve(parsedLegacy)
                return
              } catch (e) {
                // Continue with granular reconstruction
              }
            }

            const payload = { habits: [] }
            settingsArr.forEach((s) => {
              payload[s.key] = s.value
            })

            const habitsMap = new Map()
            habitsArr.forEach((h) => {
              h.logs = {}
              habitsMap.set(h.id, h)
              payload.habits.push(h)
            })

            logsArr.forEach((logEntry) => {
              const date = logEntry.date || logEntry.id.substring(logEntry.id.length - 10)
              const habitId = logEntry.habitId || logEntry.id.substring(0, logEntry.id.length - 11)
              const habit = habitsMap.get(habitId)
              if (habit) {
                habit.logs[date] = { count: logEntry.count || 0 }
                if (logEntry.note) habit.logs[date].note = logEntry.note
                if (logEntry.status) habit.logs[date].status = logEntry.status
                if (logEntry.unverified) habit.logs[date].unverified = true
              }
            })

            resolve(payload)
          }

          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  setItem(key, value) {
    const self = this
    if (key !== STORAGE_KEY) {
      return this.getDB().then(
        (db) =>
          new Promise((resolve, reject) => {
            const tx = db.transaction(self.storeName, 'readwrite')
            const req = tx.objectStore(self.storeName).put(value, key)
            req.onsuccess = () => resolve()
            req.onerror = (e) => reject(e.target.error)
          })
      )
    }

    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          let payload
          try {
            payload = typeof value === 'string' ? JSON.parse(value) : value
          } catch (e) {
            reject(new Error('Failed to parse state for granular save.'))
            return
          }

          const rawStr = typeof value === 'string' ? value : JSON.stringify(value)

          if (
            !db.objectStoreNames.contains('settings') ||
            !db.objectStoreNames.contains('habits') ||
            !db.objectStoreNames.contains('logs')
          ) {
            const tx = db.transaction(self.storeName, 'readwrite')
            const req = tx.objectStore(self.storeName).put(rawStr, key)
            req.onsuccess = () => resolve()
            req.onerror = (e) => reject(e.target.error)
            return
          }

          const tx = db.transaction(['settings', 'habits', 'logs', self.storeName], 'readwrite')
          tx.objectStore(self.storeName).put(rawStr, key)

          const settingsStore = tx.objectStore('settings')
          const settingKeys = [
            'version',
            'updatedAt',
            'role',
            'profile',
            'selectedHabitId',
            'selectedYear',
            'showQuickLogOnStartup',
            'allPreferences'
          ]
          settingKeys.forEach((k) => {
            if (payload[k] !== undefined) {
              settingsStore.put({ key: k, value: payload[k] })
            }
          })

          const habitsStore = tx.objectStore('habits')
          const logsStore = tx.objectStore('logs')

          habitsStore.clear()
          logsStore.clear()

          const items = payload.habits || payload.jobs || []
          items.forEach((habit) => {
            const habitCopy = { ...habit }
            const logs = habitCopy.logs
            delete habitCopy.logs
            habitsStore.put(habitCopy)

            if (logs) {
              Object.keys(logs).forEach((date) => {
                const logData = logs[date]
                const logRec = {
                  id: `${habit.id}_${date}`,
                  habitId: habit.id,
                  date,
                  count: typeof logData === 'number' ? logData : logData.count || 0,
                  note: logData && typeof logData === 'object' && logData.note ? logData.note : ''
                }
                if (logData && typeof logData === 'object' && logData.status) {
                  logRec.status = logData.status
                }
                if (logData && typeof logData === 'object' && logData.unverified) {
                  logRec.unverified = true
                }
                logsStore.put(logRec)
              })
            }
          })

          tx.oncomplete = () => resolve()
          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  removeItem(key) {
    const self = this
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(self.storeName, 'readwrite')
          const req = tx.objectStore(self.storeName).delete(key)
          req.onsuccess = () => resolve()
          req.onerror = (e) => reject(e.target.error)
        })
    )
  },

  saveLog(habitId, dateKey, count, note, unverified, status) {
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          if (!db.objectStoreNames.contains('logs')) return resolve(false)
          const tx = db.transaction('logs', 'readwrite')
          const st = tx.objectStore('logs')
          if (count === 0 && (!note || note.trim() === '') && !status) {
            st.delete(`${habitId}_${dateKey}`)
          } else {
            const rec = {
              id: `${habitId}_${dateKey}`,
              habitId,
              date: dateKey,
              count,
              note: note || ''
            }
            if (status) rec.status = status
            if (unverified) rec.unverified = true
            st.put(rec)
          }
          tx.oncomplete = () => resolve(true)
          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  saveHabit(habit) {
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          if (!db.objectStoreNames.contains('habits')) return resolve(false)
          const tx = db.transaction('habits', 'readwrite')
          const st = tx.objectStore('habits')
          const copy = { ...habit }
          delete copy.logs
          st.put(copy)
          tx.oncomplete = () => resolve(true)
          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  saveSettings(settings) {
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          if (!db.objectStoreNames.contains('settings')) return resolve(false)
          const tx = db.transaction('settings', 'readwrite')
          const st = tx.objectStore('settings')
          Object.keys(settings).forEach((k) => {
            st.put({ key: k, value: settings[k] })
          })
          tx.oncomplete = () => resolve(true)
          tx.onerror = (e) => reject(e.target.error)
        })
    )
  }
}

class LocalFirstCore extends EventTarget {
  constructor() {
    super()
    this.STORAGE_KEY = STORAGE_KEY
    this.CURRENT_YEAR = CURRENT_YEAR
    this.COLOR_PALETTE = COLOR_PALETTE
    this.CryptoKeys = CryptoKeys
    this.E2EE = E2EE
    this.LocalStorageDriver = LocalStorageDriver
    this.IndexedDBDriver = IndexedDBDriver
    this.activeStorageEngine =
      (typeof localStorage !== 'undefined' && localStorage.getItem('habitual_storage_engine')) ||
      'localStorage'
    this.CLIENT_ID = this._initClientId()
    this.state = createInitialState()
    this._saveStateDebounceTimer = null
    this._setupSyncTargets()
  }

  _initClientId() {
    if (typeof localStorage !== 'undefined') {
      try {
        const item =
          localStorage.getItem('habitual_ec_keypair') || localStorage.getItem('bikefix_ec_keypair')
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
    // Also mirror jobs into Bikefix's global store
    if (store && this.state && Array.isArray(this.state.habits)) {
      const jobsMap = {}
      this.state.habits.forEach((j) => {
        if (j && j.id) jobsMap[j.id] = j
      })
      store.state.jobs = jobsMap
      store.commit('setJobsList', [...this.state.habits])
    }
  }

  subscribe(fn) {
    const handler = (e) => fn(e.detail, this.state)
    this.addEventListener('change', handler)
    return () => this.removeEventListener('change', handler)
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
        localStorage.setItem('habitual_storage_engine', engineName)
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
    this.state = createInitialState()
    this.emitChange('reset')
  }

  hasRole() {
    return this.state && (this.state.role === 'shop' || this.state.role === 'customer')
  }

  setRole(role, profileUpdates = {}) {
    if (role !== 'shop' && role !== 'customer' && role !== null) {
      throw new Error('Role must be "shop", "customer", or null')
    }
    this.state.role = role
    this.state.profile = {
      ...(this.state.profile || {}),
      ...profileUpdates
    }
    this.recordUpdateEvent({
      type: 'role_update',
      role,
      profile: this.state.profile
    })
    this.saveState()
    this.emitChange('role', { role, profile: this.state.profile })
    return this.state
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

  recordUpdateEvent(eventData) {
    if (!this.state) return null
    if (!Array.isArray(this.state.updateLog)) this.state.updateLog = []
    this.pruneUpdateLog()

    const now = Date.now()
    const evt = {
      id: 'evt_' + Math.random().toString(36).substring(2, 9) + '_' + now,
      timestamp: now,
      ...(eventData || {})
    }

    const isDuplicate = this.state.updateLog.some(
      (existing) =>
        existing.type === evt.type &&
        existing.habitId === evt.habitId &&
        existing.dateKey === evt.dateKey &&
        existing.count === evt.count &&
        Math.abs(existing.timestamp - evt.timestamp) < 500
    )

    if (!isDuplicate) {
      this.state.updateLog.push(evt)
    }
    return evt
  }

  _serializeHabit(habit, cutoffKey) {
    const h = {
      id: habit.id,
      updatedAt: habit.updatedAt || Date.now(),
      name: habit.name || this.deriveNameFromId(habit.id),
      type: habit.type || 'positive',
      description: habit.description || '',
      category: habit.category || 'Repair',
      colorTheme:
        habit.colorTheme ||
        (habit.theBike && habit.theBike.color) ||
        this.getDefaultColorForId(habit.id),
      createdAt: habit.createdAt || this.getTodayKey()
    }

    // Bikefix Workshop Job fields preserved in Habitual item schema
    if (habit.theBike) h.theBike = habit.theBike
    if (habit.bike) h.bike = habit.bike
    if (habit.customer) h.customer = habit.customer
    if (habit.phone !== undefined) h.phone = habit.phone
    if (habit.email !== undefined) h.email = habit.email
    if (habit.forCustomer) h.forCustomer = habit.forCustomer
    if (Array.isArray(habit.services)) h.services = habit.services
    if (habit.due !== undefined) h.due = habit.due
    if (habit.dueAtShop !== undefined) h.dueAtShop = habit.dueAtShop
    if (habit.status !== undefined) h.status = habit.status
    STATUSES.forEach((st) => {
      if (habit[st]) h[st] = habit[st]
    })
    if (habit.chat && typeof habit.chat === 'object') h.chat = habit.chat
    if (habit.parentId) h.parentId = habit.parentId
    if (habit.parentDependency && habit.parentDependency !== 'none') {
      h.parentDependency = habit.parentDependency
    }
    if (habit.sharing) h.sharing = habit.sharing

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

  getPayloadFromState() {
    const deleted =
      this.state && this.state.deletedHabitIds ? this.state.deletedHabitIds : []
    const habits = this.state && this.state.habits ? this.state.habits : []
    const updateLog = this.pruneUpdateLog()
    const serializedHabits = habits.map((h) => this._serializeHabit(h))
    return {
      version: 2,
      updatedAt:
        this.state && typeof this.state.updatedAt === 'number'
          ? this.state.updatedAt
          : Date.now(),
      role: this.state ? this.state.role || null : null,
      profile:
        this.state && this.state.profile
          ? { ...this.state.profile }
          : { displayName: '', shopName: '', phone: '', email: '' },
      habits: serializedHabits,
      jobs: serializedHabits,
      deletedHabitIds: deleted.length > 0 ? Array.from(new Set(deleted)) : [],
      updateLog,
      remoteHashHistory:
        this.state && this.state.remoteHashHistory
          ? this.state.remoteHashHistory.slice(0, 30)
          : [],
      selectedHabitId:
        this.state && this.state.selectedHabitId ? this.state.selectedHabitId : 'all',
      selectedYear:
        this.state && this.state.selectedYear ? this.state.selectedYear : this.CURRENT_YEAR,
      showQuickLogOnStartup:
        this.state && this.state.showQuickLogOnStartup
          ? this.state.showQuickLogOnStartup
          : false,
      allPreferences:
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
    }
  }

  applyPayloadToState(parsed) {
    if (!parsed) return
    if (!this.state) this.state = createInitialState()

    if (parsed.role !== undefined) {
      this.state.role = parsed.role
    }
    if (parsed.profile && typeof parsed.profile === 'object') {
      this.state.profile = {
        displayName: parsed.profile.displayName || '',
        shopName: parsed.profile.shopName || '',
        phone: parsed.profile.phone || '',
        email: parsed.profile.email || ''
      }
    }

    if (parsed.remoteHashHistory && Array.isArray(parsed.remoteHashHistory)) {
      const hashMap = new Map()
      ;[...(this.state.remoteHashHistory || []), ...parsed.remoteHashHistory].forEach((item) => {
        if (item && item.hash) {
          if (
            !hashMap.has(item.hash) ||
            (item.timestamp || 0) > (hashMap.get(item.hash).timestamp || 0)
          ) {
            hashMap.set(item.hash, item)
          }
        }
      })
      this.state.remoteHashHistory = Array.from(hashMap.values())
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
        .slice(0, 30)
    }

    const incomingDeleted = parsed.deletedHabitIds || parsed.deletedJobIds || []
    if (incomingDeleted.length > 0) {
      this.state.deletedHabitIds = Array.from(
        new Set([...(this.state.deletedHabitIds || []), ...incomingDeleted])
      )
    }

    const deletedSet =
      this.state.deletedHabitIds && this.state.deletedHabitIds.length > 0
        ? new Set(this.state.deletedHabitIds)
        : null

    let rawHabits = parsed.habits || parsed.jobs || []
    if (deletedSet) {
      rawHabits = rawHabits.filter((h) => h && h.id && !deletedSet.has(h.id))
    }

    this.state.habits = rawHabits.map((h) => {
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

      const theBike = h.theBike || {
        make: '',
        model: '',
        color: h.colorTheme || derivedColor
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
        createdAt: h.createdAt || this.getTodayKey(),
        updatedAt: typeof h.updatedAt === 'number' ? h.updatedAt : Date.now(),
        logs: restoredLogs,
        theBike,
        bike: h.bike || '',
        customer,
        phone: h.phone || customer.phone || '',
        email: h.email || customer.email || '',
        services: Array.isArray(h.services) ? h.services : [],
        due: h.due || '',
        dueAtShop: h.dueAtShop || '',
        chat: h.chat && typeof h.chat === 'object' ? h.chat : {}
      }

      STATUSES.forEach((st) => {
        if (h[st]) habitObj[st] = h[st]
      })
      if (!STATUSES.some((st) => habitObj[st])) {
        const initStatus = typeof h.status === 'string' && STATUSES.includes(h.status) ? h.status : 'Booked'
        habitObj[initStatus] = hashNow()
      }
      habitObj.status = getStatus(habitObj)

      if (h.sharing) habitObj.sharing = h.sharing
      return habitObj
    })

    if (Array.isArray(parsed.updateLog)) {
      this.state.updateLog = parsed.updateLog
    }
    this.state.selectedHabitId = parsed.selectedHabitId || 'all'
    this.state.selectedYear = parsed.selectedYear || this.CURRENT_YEAR
    this.state.showQuickLogOnStartup = Boolean(parsed.showQuickLogOnStartup)
    this.state.updatedAt = parsed.updatedAt || Date.now()
    this.emitChange('apply')
  }

  loadState() {
    try {
      if (typeof localStorage === 'undefined') return this.state
      const raw = localStorage.getItem(this.STORAGE_KEY)
      if (raw) {
        this.applyPayloadToState(JSON.parse(raw))
      }
    } catch (e) {
      console.error('Failed synchronous loadState:', e)
    }
    return this.state
  }

  loadStateAsync() {
    const driver = this.getDriver()
    return driver
      .getItem(this.STORAGE_KEY)
      .then((raw) => {
        if (raw) {
          const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw
          this.applyPayloadToState(parsed)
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
      this.state.updatedAt = Date.now()
    }
    const payload = this.getPayloadFromState()
    const payloadStr = JSON.stringify(payload)

    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(this.STORAGE_KEY, payloadStr)
        localStorage.setItem('habitual_v2_active_engine', this.activeStorageEngine)
      } catch (e) {
        console.warn('LocalStorage save fallback warning:', e)
      }
    }

    if (!skipRemoteSync) {
      if (
        this.SyncTargets &&
        this.SyncTargets.Firestore &&
        typeof this.SyncTargets.Firestore.syncAllSharedHabits === 'function'
      ) {
        this.SyncTargets.Firestore.syncAllSharedHabits()
      }
    }

    const driver = this.getDriver()
    driver.setItem(this.STORAGE_KEY, payloadStr).catch((err) => {
      console.error('Failed to save state to driver:', err)
    })
    this.emitChange('save')
  }

  saveJob(jobData) {
    return this.saveHabit(jobData)
  }

  saveHabit(habit) {
    if (!habit) return Promise.resolve(false)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.habits)) this.state.habits = []

    if (!habit.id) {
      habit.id = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    }
    habit.updatedAt = Date.now()
    if (!habit.createdAt) habit.createdAt = this.getTodayKey()
    if (!habit.logs) habit.logs = {}

    if (!STATUSES.some((st) => habit[st])) {
      const initialSt =
        typeof habit.status === 'string' && STATUSES.includes(habit.status)
          ? habit.status
          : 'Booked'
      habit[initialSt] = hashNow()
    }
    habit.status = getStatus(habit)

    const idx = this.state.habits.findIndex((h) => h.id === habit.id)
    if (idx >= 0) {
      this.state.habits[idx] = { ...this.state.habits[idx], ...habit }
      habit = this.state.habits[idx]
    } else {
      this.state.habits.push(habit)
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
      habit.sharing.enabled
    ) {
      firestorePromise = this.SyncTargets.Firestore.uploadPerHabitBackupDebounced(habit).catch(
        (e) => {
          console.warn('Auto upload per-job backup error:', e)
        }
      )
    }

    const driver = this.getDriver()
    if (driver && typeof driver.saveHabit === 'function') {
      return firestorePromise.then(() => driver.saveHabit(habit))
    }
    return firestorePromise
  }

  updateJobStatus(jobId, newStatus, note = '') {
    if (!STATUSES.includes(newStatus)) return Promise.resolve(false)
    const job = (this.state.habits || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(false)

    // Generate monotonically greater status hash so getStatus picks newStatus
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
    job.updatedAt = Date.now()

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

    return this.saveHabit(job)
  }

  deleteJob(jobId) {
    if (!jobId || !this.state) return
    this.state.habits = (this.state.habits || []).filter((h) => h.id !== jobId)
    if (!Array.isArray(this.state.deletedHabitIds)) this.state.deletedHabitIds = []
    if (!this.state.deletedHabitIds.includes(jobId)) {
      this.state.deletedHabitIds.push(jobId)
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
    if (this.state && Array.isArray(this.state.habits)) {
      const habit = this.state.habits.find((h) => h.id === habitId)
      if (habit) {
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
        habit.updatedAt = Date.now()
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
      return Promise.resolve(driver.saveLog(habitId, dateKey, count, note, unverified, status))
    }
    return Promise.resolve(true)
  }

  // --- SMART PAYLOAD MERGER (Ported from Habitual) ---
  mergeStatePayloads(localPayload, remotePayload) {
    if (!localPayload) return remotePayload
    if (!remotePayload) return localPayload

    const localDel = localPayload.deletedHabitIds || localPayload.deletedJobIds || []
    const remoteDel = remotePayload.deletedHabitIds || remotePayload.deletedJobIds || []
    const mergedDeletedHabitIds = Array.from(new Set([...localDel, ...remoteDel]))
    const deletedSet = mergedDeletedHabitIds.length > 0 ? new Set(mergedDeletedHabitIds) : null

    const remoteIsNewer = (remotePayload.updatedAt || 0) >= (localPayload.updatedAt || 0)

    const merged = {
      version: 2,
      updatedAt: Math.max(localPayload.updatedAt || 0, remotePayload.updatedAt || 0),
      role: remoteIsNewer
        ? remotePayload.role || localPayload.role || null
        : localPayload.role || remotePayload.role || null,
      profile: remoteIsNewer
        ? { ...(localPayload.profile || {}), ...(remotePayload.profile || {}) }
        : { ...(remotePayload.profile || {}), ...(localPayload.profile || {}) },
      selectedHabitId: remoteIsNewer
        ? remotePayload.selectedHabitId || localPayload.selectedHabitId || 'all'
        : localPayload.selectedHabitId || remotePayload.selectedHabitId || 'all',
      selectedYear: remoteIsNewer
        ? remotePayload.selectedYear || localPayload.selectedYear || this.CURRENT_YEAR
        : localPayload.selectedYear || remotePayload.selectedYear || this.CURRENT_YEAR,
      deletedHabitIds: mergedDeletedHabitIds,
      habits: []
    }

    const habitMap = new Map()
    const processHabitList = (habits) => {
      ;(habits || []).forEach((h) => {
        if (!h || !h.id) return
        if (deletedSet && deletedSet.has(h.id)) return
        if (!habitMap.has(h.id)) {
          habitMap.set(h.id, JSON.parse(JSON.stringify(h)))
        } else {
          const existing = habitMap.get(h.id)
          const existingUpdated = existing.updatedAt || 0
          const incomingUpdated = h.updatedAt || 0
          const mergedLogs = { ...(existing.logs || {}), ...(h.logs || {}) }
          Object.keys(mergedLogs).forEach((dateKey) => {
            const el = (existing.logs || {})[dateKey]
            const il = (h.logs || {})[dateKey]
            if (el && il) {
              const newer = incomingUpdated >= existingUpdated ? il : el
              const older = incomingUpdated >= existingUpdated ? el : il
              mergedLogs[dateKey] = {
                count: Math.max(el.count || 0, il.count || 0),
                note: newer.note && newer.note.trim() ? newer.note : older.note || '',
                ...(newer.status || older.status ? { status: newer.status || older.status } : {})
              }
            }
          })

          if (incomingUpdated >= existingUpdated) {
            const updatedHabit = {
              ...existing,
              ...JSON.parse(JSON.stringify(h)),
              chat: { ...(existing.chat || {}), ...(h.chat || {}) },
              logs: mergedLogs
            }
            STATUSES.forEach((st) => {
              if (existing[st] && (!updatedHabit[st] || existing[st] > updatedHabit[st])) {
                updatedHabit[st] = existing[st]
              }
            })
            updatedHabit.status = getStatus(updatedHabit)
            habitMap.set(h.id, updatedHabit)
          } else {
            existing.logs = mergedLogs
            existing.chat = { ...(h.chat || {}), ...(existing.chat || {}) }
            STATUSES.forEach((st) => {
              if (h[st] && (!existing[st] || h[st] > existing[st])) {
                existing[st] = h[st]
              }
            })
            existing.status = getStatus(existing)
          }
        }
      })
    }

    processHabitList(localPayload.habits || localPayload.jobs)
    processHabitList(remotePayload.habits || remotePayload.jobs)

    const localLog = Array.isArray(localPayload.updateLog) ? localPayload.updateLog : []
    const remoteLog = Array.isArray(remotePayload.updateLog) ? remotePayload.updateLog : []
    const cutoff24h = Date.now() - 24 * 60 * 60 * 1000

    const mergedLogMap = new Map()
    ;[...localLog, ...remoteLog].forEach((evt) => {
      if (!evt || typeof evt.timestamp !== 'number' || evt.timestamp < cutoff24h) return
      const key =
        evt.id || `${evt.timestamp}_${evt.type}_${evt.habitId || ''}_${evt.dateKey || ''}`
      if (!mergedLogMap.has(key)) mergedLogMap.set(key, evt)
    })

    const mergedUpdateLog = Array.from(mergedLogMap.values()).sort(
      (a, b) => a.timestamp - b.timestamp
    )
    merged.updateLog = mergedUpdateLog

    mergedUpdateLog.forEach((evt) => {
      if (!evt || !evt.type) return
      if (evt.type === 'habit_delete' && evt.habitId) {
        habitMap.delete(evt.habitId)
      } else if (evt.type === 'log_update' && evt.habitId && evt.dateKey) {
        const habit = habitMap.get(evt.habitId)
        if (habit) {
          if (!habit.logs) habit.logs = {}
          if (evt.count === 0 && (!evt.note || !evt.note.trim()) && !evt.status) {
            delete habit.logs[evt.dateKey]
          } else {
            habit.logs[evt.dateKey] = {
              count: evt.count,
              note: evt.note || '',
              ...(evt.status ? { status: evt.status } : {})
            }
          }
          if (evt.timestamp > (habit.updatedAt || 0)) {
            habit.updatedAt = evt.timestamp
          }
        }
      } else if (evt.type === 'habit_upsert' && evt.habitId && evt.habitData) {
        const existing = habitMap.get(evt.habitId)
        if (!existing || evt.timestamp >= (existing.updatedAt || 0)) {
          const updated = { ...(existing || {}), ...evt.habitData, updatedAt: evt.timestamp }
          habitMap.set(evt.habitId, updated)
        }
      }
    })

    merged.habits = Array.from(habitMap.values())
    merged.jobs = merged.habits
    return merged
  }

  canonicalJson(obj, ignoredKeys = ['updatedAt', 'writerId', 'ciphertext', 'lastSentCiphertext']) {
    if (obj === null || typeof obj !== 'object') {
      return JSON.stringify(obj)
    }
    if (Array.isArray(obj)) {
      return '[' + obj.map((item) => this.canonicalJson(item, ignoredKeys)).join(',') + ']'
    }
    const keys = Object.keys(obj).sort()
    const parts = []
    for (let i = 0; i < keys.length; i++) {
      const key = keys[i]
      if (ignoredKeys.includes(key)) continue
      const val = obj[key]
      if (val === undefined) continue
      parts.push(JSON.stringify(key) + ':' + this.canonicalJson(val, ignoredKeys))
    }
    return '{' + parts.join(',') + '}'
  }

  computeDataHash(data) {
    if (data === null || data === undefined) return ''
    let hashData = data
    if (typeof data === 'object' && !Array.isArray(data)) {
      hashData = { ...data }
      delete hashData.updatedAt
    }
    const str = typeof data === 'string' ? data : this.canonicalJson(hashData)
    let h1 = 0x811c9dc5
    let h2 = 0x01000193
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i)
      h1 = Math.imul(h1 ^ ch, 0x01000193)
      h2 = Math.imul(h2 ^ ch, 0x85ebca6b)
    }
    return (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)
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
    const todayStr = this.getTodayKey()
    const payload = {
      habitId: habit.id,
      id: habit.id,
      updatedAt: habit.updatedAt || Date.now(),
      name: habit.name,
      type: habit.type || 'positive',
      description: habit.description || '',
      category: habit.category || 'Repair',
      dailyTarget: habit.dailyTarget || 1,
      colorTheme: habit.colorTheme || (habit.theBike && habit.theBike.color) || '#33B679',
      enableChat: Boolean(habit.enableChat || (habit.sharing && habit.sharing.enableChat)),
      createdAt: habit.createdAt || todayStr,
      logs: habit.logs || {},
      // Bikefix job fields
      theBike: habit.theBike || { make: '', model: '', color: '#33B679' },
      bike: habit.bike || '',
      customer: habit.customer || { name: '', phone: '', email: '' },
      phone: habit.phone || (habit.customer && habit.customer.phone) || '',
      email: habit.email || (habit.customer && habit.customer.email) || '',
      services: Array.isArray(habit.services) ? habit.services : [],
      due: habit.due || '',
      dueAtShop: habit.dueAtShop || '',
      status: getStatus(habit),
      chat: habit.chat || {}
    }

    STATUSES.forEach((st) => {
      if (habit[st]) payload[st] = habit[st]
    })

    return payload
  }

  getPerJobPayload(job) {
    return this.getPerHabitPayload(job)
  }

  enableJobSharing(jobId, options = {}) {
    const job = (this.state.habits || []).find((h) => h.id === jobId)
    if (!job) return Promise.reject(new Error('Job not found'))

    if (!job.sharing) job.sharing = {}
    job.sharing.enabled = true
    job.sharing.docId = job.sharing.docId || options.docId || this.generateShareDocId()
    job.sharing.collection = job.sharing.docId
    job.sharing.password = job.sharing.password || options.password || this.generateRandomPassword(16)
    job.sharing.readOnly = Boolean(options.readOnly)
    job.sharing.enableChat = options.enableChat !== false

    this.saveState(true)
    return this.SyncTargets.Firestore.uploadPerHabitBackup(job, true).then(() => {
      this.SyncTargets.Firestore.startPerHabitLiveSync(job)
      this.saveState(true)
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
    return {
      docId: job.sharing.docId,
      password: job.sharing.password,
      customerUrl: `${baseUrl}#share?col=${docId}&pwd=${pwd}&ro=1&chat=1`,
      editorUrl: `${baseUrl}#share?col=${docId}&pwd=${pwd}&editor=1&chat=1`
    }
  }

  _setupSyncTargets() {
    const core = this

    this.SyncTargets = {
      Firestore: {
        db: null,
        perHabitListeners: {},
        perHabitDebounceTimers: {},
        _inFlightUploadPromises: {},

        init() {
          if (this.db) return Promise.resolve(this.db)
          try {
            if (typeof firebase !== 'undefined' && firebase.firestore) {
              this.db = firebase.firestore()
              return Promise.resolve(this.db)
            }
          } catch (e) {
            return Promise.reject(e)
          }
          return Promise.reject(new Error('Firestore not available'))
        },

        uploadPerHabitBackupDebounced(habit, delayMs = 600) {
          if (!habit || !habit.id) return Promise.resolve(null)
          const self = this
          const habitId = habit.id

          if (self.perHabitDebounceTimers[habitId]) {
            clearTimeout(self.perHabitDebounceTimers[habitId])
          }

          return new Promise((resolve) => {
            self.perHabitDebounceTimers[habitId] = setTimeout(() => {
              delete self.perHabitDebounceTimers[habitId]
              self.uploadPerHabitBackup(habit).then(resolve).catch(resolve)
            }, delayMs)
          })
        },

        uploadPerHabitBackup(habit, forceUpload = false) {
          if (!habit || !habit.sharing || !habit.sharing.enabled) return Promise.resolve(null)
          if (habit.sharing.readOnly === true) {
            return Promise.resolve(null)
          }

          const docId = String(habit.sharing.docId || habit.sharing.collection || '').trim()
          let passphrase = String(habit.sharing.password || '').trim()
          if (!passphrase) {
            passphrase = core.generateRandomPassword(16)
            habit.sharing.password = passphrase
          }
          if (!docId || !passphrase) return Promise.resolve(null)

          const self = this
          if (self._inFlightUploadPromises[docId]) {
            return self._inFlightUploadPromises[docId].then(() =>
              self.uploadPerHabitBackup(habit, forceUpload)
            )
          }

          const payload = core.getPerHabitPayload(habit)
          const dataHash = core.computeDataHash(payload)

          if (
            !forceUpload &&
            habit._lastUploadedDataHash &&
            habit._lastUploadedDataHash === dataHash
          ) {
            return Promise.resolve(null)
          }

          let cipher = ''
          let userKey = null

          const uploadPromise = self
            .init()
            .then(() => core.E2EE.encrypt(payload, passphrase))
            .then((encryptedCipher) => {
              if (!encryptedCipher || !encryptedCipher.startsWith('ENC:')) {
                throw new Error(
                  'Zero-bypass encryption error: Outbound shared job payload must be AES-256-GCM encrypted.'
                )
              }
              cipher = encryptedCipher
              return core.CryptoKeys.getOrCreateUserKeyPair()
            })
            .then((keyPairResult) => {
              userKey = keyPairResult
              core.CLIENT_ID = userKey.publicKeyBase64
              const payloadString = `${docId}:${cipher}:${dataHash}`
              return core.CryptoKeys.signPayload(userKey.privateKey, payloadString).then(
                (signature) =>
                  self.db
                    .collection('share')
                    .doc(docId)
                    .get()
                    .then((snap) => {
                      const existingData = snap && snap.exists ? snap.data() : null
                      const ownerKey =
                        existingData && existingData.ownerPublicKey
                          ? existingData.ownerPublicKey
                          : habit.sharing.ownerPublicKey || userKey.publicKeyBase64
                      const allowed =
                        existingData && Array.isArray(existingData.allowedPublicKeys)
                          ? existingData.allowedPublicKeys
                          : Array.isArray(habit.sharing.allowedPublicKeys)
                            ? habit.sharing.allowedPublicKeys
                            : []

                      if (ownerKey && !allowed.includes(ownerKey)) allowed.push(ownerKey)
                      if (userKey.publicKeyBase64 && !allowed.includes(userKey.publicKeyBase64)) {
                        allowed.push(userKey.publicKeyBase64)
                      }

                      if (
                        allowed.length > 0 &&
                        !allowed.includes(userKey.publicKeyBase64) &&
                        ownerKey !== userKey.publicKeyBase64
                      ) {
                        return Promise.reject(
                          new Error(
                            'Cannot update shared job: Your device key is not an authorized editor.'
                          )
                        )
                      }

                      const updatedAllowed = Array.from(
                        new Set([...allowed, userKey.publicKeyBase64, ownerKey])
                      )
                      const serverTs =
                        typeof firebase !== 'undefined' &&
                        firebase.firestore &&
                        firebase.firestore.FieldValue
                          ? firebase.firestore.FieldValue.serverTimestamp()
                          : Date.now()

                      return self.db
                        .collection('share')
                        .doc(docId)
                        .set(
                          {
                            ciphertext: cipher,
                            updatedAt: serverTs,
                            hashOfdata: dataHash,
                            writerPublicKey: userKey.publicKeyBase64,
                            signature,
                            ownerPublicKey: ownerKey,
                            allowedPublicKeys: updatedAllowed
                          },
                          { merge: true }
                        )
                        .then(() => {
                          habit.sharing.ownerPublicKey = ownerKey
                          habit.sharing.allowedPublicKeys = updatedAllowed
                          habit._lastUploadedDataHash = dataHash
                        })
                    })
              )
            })
            .finally(() => {
              delete self._inFlightUploadPromises[docId]
            })

          self._inFlightUploadPromises[docId] = uploadPromise
          return uploadPromise
        },

        // 3-Step Verification Pipeline: Key Auth -> ECDSA Signature Verify -> Zero-Knowledge Decrypt
        verifyAndDecryptSharedDocument(docId, data, passphrase) {
          if (!data || !data.ciphertext || !data.ciphertext.startsWith('ENC:')) {
            return Promise.reject(
              new Error('Unencrypted cloud payload rejected. Zero-knowledge encryption required.')
            )
          }

          if (data.signature && data.writerPublicKey) {
            const allowed = Array.isArray(data.allowedPublicKeys) ? data.allowedPublicKeys : []
            const owner = data.ownerPublicKey || data.writerPublicKey
            const isAllowed =
              allowed.includes(data.writerPublicKey) || owner === data.writerPublicKey
            if (!isAllowed) {
              return Promise.reject(
                new Error('Unauthorized writer public key for shared document')
              )
            }
            const payloadStr = `${docId}:${data.ciphertext}:${data.hashOfdata || ''}`
            return core.CryptoKeys.verifySignature(
              data.writerPublicKey,
              data.signature,
              payloadStr
            ).then((isValid) => {
              if (!isValid) {
                throw new Error('Invalid signature on shared job document')
              }
              return core.E2EE.decrypt(data.ciphertext, passphrase)
            })
          } else if (data.ownerPublicKey || data.signature) {
            return Promise.reject(new Error('Unsigned update rejected on signed shared document'))
          }

          return core.E2EE.decrypt(data.ciphertext, passphrase)
        },

        downloadPerHabitBackup(docIdParam, passphrase, options = {}) {
          if (!docIdParam || !passphrase) return Promise.resolve(null)
          const self = this
          const docId = String(docIdParam).trim()
          const pwd = String(passphrase).trim()

          return self
            .init()
            .then(() => self.db.collection('share').doc(docId).get())
            .then((doc) => {
              if (!doc || !doc.exists || !doc.data() || !doc.data().ciphertext) {
                throw new Error('Shared job document not found.')
              }
              const data = doc.data()
              return self.verifyAndDecryptSharedDocument(docId, data, pwd).then((decryptedJob) => {
                if (decryptedJob && typeof decryptedJob === 'object') {
                  decryptedJob.id = decryptedJob.habitId || decryptedJob.id || docId
                  decryptedJob.enableChat = decryptedJob.enableChat !== false
                  decryptedJob.sharing = {
                    ...(decryptedJob.sharing || {}),
                    enabled: true,
                    docId,
                    collection: docId,
                    password: pwd,
                    readOnly: options.readOnly !== undefined ? Boolean(options.readOnly) : false,
                    enableChat: true,
                    ownerPublicKey: data.ownerPublicKey || '',
                    writerPublicKey: data.writerPublicKey || '',
                    allowedPublicKeys: Array.isArray(data.allowedPublicKeys)
                      ? data.allowedPublicKeys
                      : [],
                    verified: Boolean(data.signature && data.writerPublicKey)
                  }
                }
                return decryptedJob
              })
            })
        },

        startPerHabitLiveSync(habit) {
          if (!habit || !habit.sharing || !habit.sharing.enabled) return Promise.resolve(null)
          const docId = String(habit.sharing.docId || habit.sharing.collection || '').trim()
          const passphrase = String(habit.sharing.password || '').trim()
          if (!docId || !passphrase) return Promise.resolve(null)
          const self = this
          const habitId = habit.id

          if (self.perHabitListeners[habitId]) {
            self.perHabitListeners[habitId]()
            delete self.perHabitListeners[habitId]
          }

          return self
            .init()
            .then(() => {
              const unsub = self.db
                .collection('share')
                .doc(docId)
                .onSnapshot(
                  (doc) => {
                    if (!doc.exists) return
                    if (doc.metadata && doc.metadata.hasPendingWrites) return
                    const data = doc.data()
                    if (!data || !data.ciphertext) return

                    self
                      .verifyAndDecryptSharedDocument(docId, data, passphrase)
                      .then((remoteJob) => {
                        if (!remoteJob) return
                        const targetJob = core.state.habits.find(
                          (h) =>
                            (h.sharing &&
                              (h.sharing.docId === docId || h.sharing.collection === docId)) ||
                            h.id === habitId
                        )
                        if (!targetJob) return

                        const localHashBefore = core.computeDataHash(
                          core.getPerHabitPayload(targetJob)
                        )
                        const remoteHash =
                          data.hashOfdata ||
                          core.computeDataHash(core.getPerHabitPayload(remoteJob))
                        if (localHashBefore === remoteHash) {
                          targetJob._lastUploadedDataHash = remoteHash
                          return
                        }

                        // Merge fields onto targetJob
                        const syncFields = [
                          'name',
                          'description',
                          'category',
                          'colorTheme',
                          'theBike',
                          'bike',
                          'customer',
                          'phone',
                          'email',
                          'services',
                          'due',
                          'dueAtShop',
                          'status',
                          ...STATUSES
                        ]
                        syncFields.forEach((f) => {
                          if (remoteJob[f] !== undefined) {
                            targetJob[f] = remoteJob[f]
                          }
                        })
                        targetJob.status = getStatus(targetJob)
                        targetJob.chat = { ...(targetJob.chat || {}), ...(remoteJob.chat || {}) }

                        if (remoteJob.logs) {
                          if (!targetJob.logs) targetJob.logs = {}
                          Object.keys(remoteJob.logs).forEach((dateKey) => {
                            const rLog = remoteJob.logs[dateKey]
                            const lLog = targetJob.logs[dateKey]
                            if (!rLog) return
                            if (!lLog) {
                              targetJob.logs[dateKey] = { ...rLog }
                            } else {
                              targetJob.logs[dateKey] = {
                                count: Math.max(lLog.count || 0, rLog.count || 0),
                                note: rLog.note && rLog.note.trim() ? rLog.note : lLog.note || '',
                                ...(rLog.status || lLog.status
                                  ? { status: rLog.status || lLog.status }
                                  : {})
                              }
                            }
                          })
                        }

                        if (data.ownerPublicKey) {
                          targetJob.sharing.ownerPublicKey = data.ownerPublicKey
                        }
                        if (Array.isArray(data.allowedPublicKeys)) {
                          targetJob.sharing.allowedPublicKeys = data.allowedPublicKeys
                        }
                        targetJob.sharing.verified = Boolean(
                          data.signature && data.writerPublicKey
                        )
                        targetJob.updatedAt = remoteJob.updatedAt || Date.now()
                        targetJob._lastUploadedDataHash = core.computeDataHash(
                          core.getPerHabitPayload(targetJob)
                        )
                        core.saveState(true)
                      })
                      .catch((err) => {
                        console.warn('Rejected or failed to decrypt shared job snapshot:', err)
                      })
                  },
                  (err) => {
                    console.warn('Shared job snapshot error:', err)
                  }
                )
              self.perHabitListeners[habitId] = unsub
            })
            .catch((e) => {
              console.warn('Firestore live sync init warning:', e)
            })
        },

        stopPerHabitLiveSync(habitId) {
          if (this.perHabitListeners && this.perHabitListeners[habitId]) {
            this.perHabitListeners[habitId]()
            delete this.perHabitListeners[habitId]
          }
        },

        startAllPerHabitLiveSyncs() {
          if (!core.state || !Array.isArray(core.state.habits)) return
          core.state.habits.forEach((h) => {
            if (h.sharing && h.sharing.enabled) {
              this.startPerHabitLiveSync(h)
            }
          })
        },

        syncAllSharedHabits() {
          if (!core.state || !Array.isArray(core.state.habits)) return
          core.state.habits.forEach((h) => {
            if (h.sharing && h.sharing.enabled && !h.sharing.readOnly) {
              this.uploadPerHabitBackupDebounced(h)
            }
          })
        },

        createShareInviteToken(docId, password = '') {
          const self = this
          let userKey = null
          const token =
            'inv_' +
            Math.random().toString(36).substring(2, 12) +
            Math.random().toString(36).substring(2, 12)

          return core.CryptoKeys.getOrCreateUserKeyPair()
            .then((kp) => {
              userKey = kp
              return core.CryptoKeys.signPayload(userKey.privateKey, `${docId}:create_invite`)
            })
            .then((signature) =>
              self.init().then(() => {
                const serverTs =
                  typeof firebase !== 'undefined' &&
                  firebase.firestore &&
                  firebase.firestore.FieldValue
                    ? firebase.firestore.FieldValue.serverTimestamp()
                    : Date.now()
                return self.db.collection('share_invites').doc(token).set({
                  docId,
                  ownerPublicKey: userKey.publicKeyBase64,
                  signature,
                  used: false,
                  createdAt: serverTs
                })
              })
            )
            .then(() => {
              const baseUrl =
                typeof window !== 'undefined' && window.location
                  ? `${window.location.origin}/jobs`
                  : '/jobs'
              const pwdPart = password ? `&pwd=${encodeURIComponent(password)}` : ''
              const inviteUrl = `${baseUrl}#share-invite?col=${encodeURIComponent(docId)}&token=${encodeURIComponent(token)}${pwdPart}`
              return { token, url: inviteUrl }
            })
        },

        redeemShareInviteToken(docId, token) {
          const self = this
          let userKey = null

          return core.CryptoKeys.getOrCreateUserKeyPair()
            .then((kp) => {
              userKey = kp
              return self.init()
            })
            .then(() => self.db.collection('share_invites').doc(token).get())
            .then((inviteSnap) => {
              if (!inviteSnap || !inviteSnap.exists) {
                throw new Error('Invite link is invalid or expired.')
              }
              const invData = inviteSnap.data()
              if (invData.docId !== docId) {
                throw new Error('Invite link does not match this job.')
              }
              if (invData.used === true) {
                throw new Error('This invite link has already been used.')
              }

              return self.db
                .collection('share')
                .doc(docId)
                .get()
                .then((shareSnap) => {
                  if (!shareSnap || !shareSnap.exists) {
                    throw new Error('Shared job document not found.')
                  }
                  const shareData = shareSnap.data() || {}
                  const allowed = Array.isArray(shareData.allowedPublicKeys)
                    ? shareData.allowedPublicKeys
                    : []
                  const updatedAllowed = Array.from(
                    new Set([...allowed, userKey.publicKeyBase64])
                  )
                  const serverTs =
                    typeof firebase !== 'undefined' &&
                    firebase.firestore &&
                    firebase.firestore.FieldValue
                      ? firebase.firestore.FieldValue.serverTimestamp()
                      : Date.now()

                  return self.db
                    .collection('share')
                    .doc(docId)
                    .set(
                      {
                        allowedPublicKeys: updatedAllowed,
                        updatedAt: serverTs
                      },
                      { merge: true }
                    )
                    .then(() =>
                      self.db
                        .collection('share_invites')
                        .doc(token)
                        .set(
                          {
                            used: true,
                            usedAt: serverTs,
                            usedBy: userKey.publicKeyBase64
                          },
                          { merge: true }
                        )
                    )
                    .then(() => {
                      const localJob = (core.state.habits || []).find(
                        (h) =>
                          h.id === docId ||
                          (h.sharing &&
                            (h.sharing.docId === docId || h.sharing.collection === docId))
                      )
                      if (localJob && localJob.sharing) {
                        localJob.sharing.readOnly = false
                        localJob.sharing.allowedPublicKeys = updatedAllowed
                        core.saveState(true)
                      }
                      return { success: true, docId }
                    })
                })
            })
        },

        registerUserPublicKeyForChat(docId) {
          if (!docId) return Promise.resolve(null)
          const self = this
          return core.CryptoKeys.getOrCreateUserKeyPair()
            .then((userKey) =>
              self.init().then(() => {
                const pubKey = userKey.publicKeyBase64
                const docRef = self.db.collection('share').doc(docId)
                return docRef.get().then((snap) => {
                  if (snap && snap.exists) {
                    const data = snap.data() || {}
                    const allowed = Array.isArray(data.allowedPublicKeys)
                      ? data.allowedPublicKeys
                      : []
                    if (!allowed.includes(pubKey)) {
                      const updated = Array.from(new Set([...allowed, pubKey]))
                      return docRef.set({ allowedPublicKeys: updated }, { merge: true })
                    }
                  }
                })
              })
            )
            .catch((err) => {
              console.warn('registerUserPublicKeyForChat warning:', err)
            })
        },

        subscribeToSharedHabitMessages(docId, passphrase, onMessagesUpdatedCallback) {
          if (!docId) return () => {}
          const self = this
          let activeSub = null
          let isCancelled = false
          const secretKey = passphrase || 'habitual_chat_key_' + docId

          self
            .init()
            .then(() => {
              if (isCancelled) return
              const colRef = self.db.collection('habit_chats').doc(docId).collection('messages')
              activeSub = colRef.onSnapshot(
                (snapshot) => {
                  if (!snapshot || !snapshot.docs) {
                    if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
                    return
                  }
                  const rawDocs = snapshot.docs.map((d) => ({
                    ...(d.data() || {}),
                    msgId: d.id
                  }))
                  Promise.all(
                    rawDocs.map((msg) => {
                      if (!msg.ciphertext || !msg.writerPublicKey || !msg.signature) {
                        return Promise.resolve(null)
                      }
                      const signedStr = `${docId}:${msg.msgId}:${msg.ciphertext}`
                      return core.CryptoKeys.verifySignature(
                        msg.writerPublicKey,
                        msg.signature,
                        signedStr
                      )
                        .then((valid) => {
                          if (!valid) return null
                          return core.CryptoKeys.decryptChatMessage(msg.ciphertext, secretKey)
                        })
                        .then((decrypted) =>
                          decrypted
                            ? {
                                ...decrypted,
                                msgId: msg.msgId,
                                writerPublicKey: msg.writerPublicKey,
                                verified: true
                              }
                            : null
                        )
                        .catch(() => null)
                    })
                  ).then((decryptedList) => {
                    const validMsgs = decryptedList
                      .filter(Boolean)
                      .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
                    if (onMessagesUpdatedCallback) onMessagesUpdatedCallback(validMsgs)
                  })
                },
                () => {
                  if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
                }
              )
            })
            .catch(() => {
              if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
            })

          return () => {
            isCancelled = true
            if (typeof activeSub === 'function') activeSub()
          }
        },

        sendSharedHabitMessage(docId, text, senderName, sharedPassword) {
          if (!docId || !text) {
            return Promise.reject(new Error('docId and message text are required'))
          }
          const self = this
          const msgId =
            'msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8)
          const secretKey = sharedPassword || 'habitual_chat_key_' + docId

          return core.CryptoKeys.getOrCreateUserKeyPair().then((userKey) => {
            const payloadObj = {
              text,
              senderName:
                senderName ||
                (core.state.profile && core.state.profile.displayName) ||
                (core.state.role === 'shop' ? 'Bike Shop' : 'Customer'),
              senderRole: core.state.role || 'customer',
              senderPublicKey: userKey.publicKeyBase64,
              timestamp: Date.now()
            }

            return core.CryptoKeys.encryptChatMessage(payloadObj, secretKey).then((ciphertext) => {
              const payloadToSign = `${docId}:${msgId}:${ciphertext}`
              return core.CryptoKeys.signPayload(userKey.privateKey, payloadToSign).then((sig) =>
                self.init().then(() =>
                  self.db
                    .collection('habit_chats')
                    .doc(docId)
                    .collection('messages')
                    .doc(msgId)
                    .set({
                      docId,
                      msgId,
                      ciphertext,
                      writerPublicKey: userKey.publicKeyBase64,
                      signature: sig,
                      timestamp: Date.now()
                    })
                    .then(() => payloadObj)
                )
              )
            })
          })
        }
      }
    }
  }
}

export const localFirst = new LocalFirstCore()
export default localFirst
