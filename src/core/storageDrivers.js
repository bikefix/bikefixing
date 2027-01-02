import { STORAGE_KEY } from './geoPricing.js'
import { LEGACY_STORAGE_KEYS, STORAGE_KEYS } from './constants.js'

const isWorkshopOrLegacyStateKey = (key) =>
  key === STORAGE_KEYS.WORKSHOP_STATE || key === STORAGE_KEY

const RIDER_META_KEY = '__bikefix_rider_meta__'
const RIDER_TRAIL_PREFIX = '__bikefix_rider_trail:'
const RIDER_JOB_PREFIX = '__bikefix_rider_job:'
const RIDER_BIKE_PREFIX = '__bikefix_rider_bike:'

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
  saveBike() {
    return Promise.resolve(true)
  },
  saveCustomer() {
    return Promise.resolve(true)
  },
  savePart() {
    return Promise.resolve(true)
  },
  saveSettings() {
    return Promise.resolve(true)
  }
}

export const IndexedDBDriver = {
  name: 'indexedDB',
  // Keep the database name so existing IndexedDB data remains available.
  dbName: 'habitual_db',
  storeName: 'kv_store',
  dbPromise: null,
  _storeSnapshots: null,
  _riderStoreSnapshots: null,

  getDB() {
    if (this.dbPromise) return this.dbPromise
    const self = this
    this.dbPromise = new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB not supported in this browser.'))
        return
      }
      const req = indexedDB.open(self.dbName, 5)
      req.onupgradeneeded = (e) => {
        const db = e.target.result
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' })
        }
        if (!db.objectStoreNames.contains('habits')) {
          db.createObjectStore('habits', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('bikes')) {
          db.createObjectStore('bikes', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('customers')) {
          db.createObjectStore('customers', { keyPath: 'id' })
        }
        if (!db.objectStoreNames.contains('parts')) {
          db.createObjectStore('parts', { keyPath: 'id' })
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
          self._storeSnapshots = null
          self._riderStoreSnapshots = null
        }
        resolve(db)
      }
      req.onerror = (e) => {
        self.dbPromise = null
        self._storeSnapshots = null
        self._riderStoreSnapshots = null
        reject(e.target.error)
      }
    })
    return this.dbPromise
  },

  getItem(key) {
    const self = this
    if (key === STORAGE_KEYS.RIDER_STATE) {
      return this.getDB().then(
        (db) =>
          new Promise((resolve, reject) => {
            const tx = db.transaction(self.storeName, 'readonly')
            const st = tx.objectStore(self.storeName)
            const metaReq = st.get(RIDER_META_KEY)
            const rawReq = st.get(key)
            let resolvedPayload = undefined
            let metaDone = false
            let txComplete = false
            let pendingReads = 0
            let settled = false
            const maybeResolve = () => {
              if (settled || !txComplete || !metaDone || pendingReads > 0) return
              settled = true
              if (resolvedPayload !== undefined) {
                resolvedPayload.savedTrails = resolvedPayload.savedTrails.filter(Boolean)
                resolvedPayload.bikes = resolvedPayload.bikes.filter(Boolean)
                const jk = resolvedPayload.habits ? 'habits' : 'jobs'
                resolvedPayload[jk] = resolvedPayload[jk].filter(Boolean)
                resolve(resolvedPayload)
                return
              }
              resolve(rawReq.result !== undefined ? rawReq.result : null)
            }
            metaReq.onsuccess = () => {
              metaDone = true
              const meta = metaReq.result
              if (!meta || meta.__granularRider !== 1) {
                maybeResolve()
                return
              }
              const trailIds = Array.isArray(meta.trailIds) ? meta.trailIds : []
              const jobIds = Array.isArray(meta.jobIds) ? meta.jobIds : []
              const bikeIds = Array.isArray(meta.bikeIds) ? meta.bikeIds : []
              const savedTrails = new Array(trailIds.length)
              const jobs = new Array(jobIds.length)
              const bikes = new Array(bikeIds.length)
              pendingReads = trailIds.length + jobIds.length + bikeIds.length
              for (let i = 0; i < trailIds.length; i++) {
                const req = st.get(RIDER_TRAIL_PREFIX + trailIds[i])
                req.onsuccess = () => {
                  savedTrails[i] = req.result
                  pendingReads -= 1
                  maybeResolve()
                }
              }
              for (let i = 0; i < jobIds.length; i++) {
                const req = st.get(RIDER_JOB_PREFIX + jobIds[i])
                req.onsuccess = () => {
                  jobs[i] = req.result
                  pendingReads -= 1
                  maybeResolve()
                }
              }
              for (let i = 0; i < bikeIds.length; i++) {
                const req = st.get(RIDER_BIKE_PREFIX + bikeIds[i])
                req.onsuccess = () => {
                  bikes[i] = req.result
                  pendingReads -= 1
                  maybeResolve()
                }
              }
              resolvedPayload = {
                ...meta,
                savedTrails,
                bikes,
                [meta.usesHabitsKey ? 'habits' : 'jobs']: jobs
              }
              delete resolvedPayload.__granularRider
              delete resolvedPayload.trailIds
              delete resolvedPayload.jobIds
              delete resolvedPayload.bikeIds
              delete resolvedPayload.usesHabitsKey
              maybeResolve()
            }
            tx.oncomplete = () => {
              txComplete = true
              maybeResolve()
            }
            tx.onerror = (e) => reject(e.target.error)
          })
      )
    }
    if (!isWorkshopOrLegacyStateKey(key)) {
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
          const hasBikesStore = db.objectStoreNames.contains('bikes')
          const hasCustomersStore = db.objectStoreNames.contains('customers')
          const hasPartsStore = db.objectStoreNames.contains('parts')
          if (
            !db.objectStoreNames.contains('settings') ||
            !db.objectStoreNames.contains('habits') ||
            !db.objectStoreNames.contains('logs')
          ) {
            const tx = db.transaction(self.storeName, 'readonly')
            const store = tx.objectStore(self.storeName)
            const req = store.get(key)
            req.onsuccess = () => {
              if (req.result !== undefined || key !== STORAGE_KEY) {
                resolve(req.result !== undefined ? req.result : null)
                return
              }
              const legacyReq = store.get(LEGACY_STORAGE_KEYS.STATE)
              legacyReq.onsuccess = () =>
                resolve(legacyReq.result !== undefined ? legacyReq.result : null)
              legacyReq.onerror = (e) => reject(e.target.error)
            }
            req.onerror = (e) => reject(e.target.error)
            return
          }

          const storeNames = ['settings', 'habits', 'logs', self.storeName]
          if (hasBikesStore) storeNames.push('bikes')
          if (hasCustomersStore) storeNames.push('customers')
          if (hasPartsStore) storeNames.push('parts')

          const tx = db.transaction(storeNames, 'readonly')
          const settingsReq = tx.objectStore('settings').getAll()
          const habitsReq = tx.objectStore('habits').getAll()
          const bikesReq = hasBikesStore ? tx.objectStore('bikes').getAll() : { result: [] }
          const customersReq = hasCustomersStore
            ? tx.objectStore('customers').getAll()
            : { result: [] }
          const partsReq = hasPartsStore ? tx.objectStore('parts').getAll() : { result: [] }
          const logsReq = tx.objectStore('logs').getAll()
          const legacyReq = tx.objectStore(self.storeName).get(key)
          const previousStateReq =
            key === STORAGE_KEY
              ? tx.objectStore(self.storeName).get(LEGACY_STORAGE_KEYS.STATE)
              : { result: undefined }

          tx.oncomplete = () => {
            const settingsArr = settingsReq.result || []
            const habitsArr = habitsReq.result || []
            const bikesArr = bikesReq.result || []
            const customersArr = customersReq.result || []
            const partsArr = partsReq.result || []
            const logsArr = logsReq.result || []
            const legacyData =
              legacyReq.result !== undefined ? legacyReq.result : previousStateReq.result
            const domainSetting = settingsArr.find((s) => s && s.key === 'domain')
            const storedDomain = domainSetting ? domainSetting.value : ''

            if (key === STORAGE_KEYS.WORKSHOP_STATE) {
              if (legacyData !== undefined) {
                resolve(legacyData)
                return
              }
              if (storedDomain !== 'workshop') {
                resolve(null)
                return
              }
            } else if (storedDomain === 'workshop') {
              resolve(legacyData !== undefined ? legacyData : null)
              return
            }

            if (
              settingsArr.length === 0 &&
              habitsArr.length === 0 &&
              bikesArr.length === 0 &&
              customersArr.length === 0 &&
              partsArr.length === 0 &&
              logsArr.length === 0
            ) {
              resolve(legacyData !== undefined ? legacyData : null)
              return
            }

            if (legacyData && typeof legacyData === 'string') {
              try {
                const parsedLegacy = JSON.parse(legacyData)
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
                if (habitsArr.length > 0) parsedLegacy.habits = habitsArr
                if (bikesArr.length > 0) parsedLegacy.bikes = bikesArr
                if (customersArr.length > 0) parsedLegacy.customers = customersArr
                if (partsArr.length > 0) parsedLegacy.parts = partsArr
                settingsArr.forEach((s) => {
                  parsedLegacy[s.key] = s.value
                })
                resolve(parsedLegacy)
                return
              } catch {
                // fallback
              }
            }

            const payload = {
              habits: [],
              bikes: bikesArr,
              customers: customersArr,
              parts: partsArr
            }
            settingsArr.forEach((s) => {
              if (s.key === '__extraFields' && s.value && typeof s.value === 'object') {
                Object.assign(payload, s.value)
              } else {
                payload[s.key] = s.value
              }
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

            if (key === STORAGE_KEYS.WORKSHOP_STATE || storedDomain === 'workshop') {
              payload.jobs = payload.habits
            }

            resolve(payload)
          }

          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  setItem(key, value, parsedPayload = null) {
    const self = this
    if (key === STORAGE_KEYS.RIDER_STATE) {
      return this.getDB().then(
        (db) =>
          new Promise((resolve, reject) => {
            let payload
            if (parsedPayload && typeof parsedPayload === 'object') {
              payload = parsedPayload
            } else {
              try {
                payload = typeof value === 'string' ? JSON.parse(value) : value
              } catch {
                payload = null
              }
            }
            if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
              const tx = db.transaction(self.storeName, 'readwrite')
              const req = tx.objectStore(self.storeName).put(value, key)
              req.onsuccess = () => resolve()
              req.onerror = (e) => reject(e.target.error)
              return
            }

            const trails = Array.isArray(payload.savedTrails) ? payload.savedTrails.filter((t) => t && t.id) : []
            const usesHabitsKey = !Array.isArray(payload.jobs) && Array.isArray(payload.habits)
            const jobs = (Array.isArray(payload.jobs) ? payload.jobs : usesHabitsKey ? payload.habits : []).filter(
              (j) => j && j.id
            )
            const bikes = Array.isArray(payload.bikes) ? payload.bikes.filter((b) => b && b.id) : []
            const metaPayload = { ...payload }
            delete metaPayload.savedTrails
            delete metaPayload.jobs
            delete metaPayload.habits
            delete metaPayload.bikes
            metaPayload.__granularRider = 1
            metaPayload.usesHabitsKey = usesHabitsKey
            metaPayload.trailIds = trails.map((t) => t.id)
            metaPayload.jobIds = jobs.map((j) => j.id)
            metaPayload.bikeIds = bikes.map((b) => b.id)

            const prevSnaps = self._riderStoreSnapshots
            const nextSnaps = {
              trails: new Map(),
              jobs: new Map(),
              bikes: new Map()
            }

            const tx = db.transaction(self.storeName, 'readwrite')
            const store = tx.objectStore(self.storeName)
            store.delete(STORAGE_KEYS.RIDER_STATE)
            store.put(metaPayload, RIDER_META_KEY)

            const syncPrefixed = (prefix, records, prevMap, nextMap) => {
              for (let i = 0; i < records.length; i++) {
                const rec = records[i]
                const prev = prevMap ? prevMap.get(rec.id) : null
                if (prev && prev.ref === rec) {
                  nextMap.set(rec.id, prev)
                  continue
                }
                const sig = JSON.stringify(rec)
                const prevSig = prev
                  ? prev.sig !== null
                    ? prev.sig
                    : JSON.stringify(prev.ref)
                  : null
                nextMap.set(rec.id, { ref: rec, sig })
                if (prevSig !== sig) {
                  store.put(rec, prefix + rec.id)
                }
              }
              if (prevMap) {
                for (const oldId of prevMap.keys()) {
                  if (!nextMap.has(oldId)) {
                    store.delete(prefix + oldId)
                  }
                }
              }
            }

            syncPrefixed(RIDER_TRAIL_PREFIX, trails, prevSnaps?.trails || null, nextSnaps.trails)
            syncPrefixed(RIDER_JOB_PREFIX, jobs, prevSnaps?.jobs || null, nextSnaps.jobs)
            syncPrefixed(RIDER_BIKE_PREFIX, bikes, prevSnaps?.bikes || null, nextSnaps.bikes)

            tx.oncomplete = () => {
              self._riderStoreSnapshots = nextSnaps
              resolve()
            }
            tx.onerror = (e) => reject(e.target.error)
          })
      )
    }
    if (!isWorkshopOrLegacyStateKey(key)) {
      return this.getDB().then(
        (db) =>
          new Promise((resolve, reject) => {
            const tx = db.transaction(self.storeName, 'readwrite')
            const store = tx.objectStore(self.storeName)
            const req = store.put(value, key)
            req.onsuccess = () => resolve()
            req.onerror = (e) => reject(e.target.error)
          })
      )
    }

    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          let payload
          if (parsedPayload && typeof parsedPayload === 'object') {
            payload = parsedPayload
          } else {
            try {
              payload = typeof value === 'string' ? JSON.parse(value) : value
            } catch {
              reject(new Error('Failed to parse state for granular save.'))
              return
            }
          }

          const rawStr = typeof value === 'string' ? value : JSON.stringify(value)
          const hasBikesStore = db.objectStoreNames.contains('bikes')
          const hasCustomersStore = db.objectStoreNames.contains('customers')
          const hasPartsStore = db.objectStoreNames.contains('parts')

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

          const storeNames = ['settings', 'habits', 'logs', self.storeName]
          if (hasBikesStore) storeNames.push('bikes')
          if (hasCustomersStore) storeNames.push('customers')
          if (hasPartsStore) storeNames.push('parts')

          const tx = db.transaction(storeNames, 'readwrite')
          const kvStore = tx.objectStore(self.storeName)
          const settingsStore = tx.objectStore('settings')
          const settingKeys = [
            'version',
            'domain',
            'updatedAt',
            'role',
            'profile',
            'selectedJobId',
            'selectedHabitId',
            'selectedYear',
            'showQuickLogOnStartup',
            'allPreferences'
          ]
          const reservedKeys = new Set([
            ...settingKeys,
            'habits',
            'jobs',
            'bikes',
            'customers',
            'parts',
            '__extraFields'
          ])
          const extraFields = {}
          Object.keys(payload).forEach((k) => {
            if (!reservedKeys.has(k) && payload[k] !== undefined) {
              extraFields[k] = payload[k]
            }
          })
          // Store extra top-level fields in settings and drop the duplicate
          // full raw JSON blob from kv_store to avoid double-writing/reading.
          kvStore.delete(key)
          if (key === STORAGE_KEY) {
            kvStore.delete(LEGACY_STORAGE_KEYS.STATE)
          } else {
            kvStore.delete(STORAGE_KEYS.WORKSHOP_STATE)
          }

          settingKeys.forEach((k) => {
            if (payload[k] !== undefined) {
              settingsStore.put({ key: k, value: payload[k] })
            }
          })
          settingsStore.put({ key: '__extraFields', value: extraFields })

          const prevSnaps = self._storeSnapshots
          const nextSnaps = {
            habits: new Map(),
            bikes: new Map(),
            customers: new Map(),
            parts: new Map(),
            logs: new Map()
          }

          const syncStore = (store, records, prevMap, nextMap) => {
            if (!prevMap) {
              store.clear()
              for (let i = 0; i < records.length; i++) {
                const rec = records[i]
                if (!rec || !rec.id) continue
                nextMap.set(rec.id, { ref: rec, sig: null })
                store.put(rec)
              }
              return
            }
            for (let i = 0; i < records.length; i++) {
              const rec = records[i]
              if (!rec || !rec.id) continue
              const prev = prevMap.get(rec.id)
              if (prev && prev.ref === rec) {
                // Exact same object reference — skip both JSON.stringify and IDB put
                nextMap.set(rec.id, prev)
                continue
              }
              const sig = JSON.stringify(rec)
              const prevSig = prev ? (prev.sig !== null ? prev.sig : JSON.stringify(prev.ref)) : null
              nextMap.set(rec.id, { ref: rec, sig })
              if (prevSig !== sig) {
                store.put(rec)
              }
            }
            for (const prevId of prevMap.keys()) {
              if (!nextMap.has(prevId)) {
                store.delete(prevId)
              }
            }
          }

          if (hasBikesStore) {
            const bikeRecs = (payload.bikes || []).filter((b) => b && b.id)
            syncStore(
              tx.objectStore('bikes'),
              bikeRecs,
              prevSnaps?.bikes || null,
              nextSnaps.bikes
            )
          }

          if (hasCustomersStore) {
            const custRecs = (payload.customers || []).filter((c) => c && c.id)
            syncStore(
              tx.objectStore('customers'),
              custRecs,
              prevSnaps?.customers || null,
              nextSnaps.customers
            )
          }

          if (hasPartsStore) {
            const partRecs = (payload.parts || []).filter((p) => p && p.id)
            syncStore(
              tx.objectStore('parts'),
              partRecs,
              prevSnaps?.parts || null,
              nextSnaps.parts
            )
          }

          const items = payload.habits || payload.jobs || []
          const habitRecs = []
          const logRecs = []
          for (let i = 0; i < items.length; i++) {
            const habit = items[i]
            if (!habit || !habit.id) continue
            const habitCopy = { ...habit }
            const logs = habitCopy.logs
            delete habitCopy.logs
            habitRecs.push(habitCopy)

            if (logs) {
              const logDates = Object.keys(logs)
              for (let j = 0; j < logDates.length; j++) {
                const date = logDates[j]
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
                logRecs.push(logRec)
              }
            }
          }

          syncStore(
            tx.objectStore('habits'),
            habitRecs,
            prevSnaps?.habits || null,
            nextSnaps.habits
          )
          syncStore(
            tx.objectStore('logs'),
            logRecs,
            prevSnaps?.logs || null,
            nextSnaps.logs
          )

          tx.oncomplete = () => {
            self._storeSnapshots = nextSnaps
            resolve()
          }
          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  removeItem(key) {
    const self = this
    if (key === STORAGE_KEYS.RIDER_STATE) {
      self._riderStoreSnapshots = null
      return this.getDB().then(
        (db) =>
          new Promise((resolve, reject) => {
            const tx = db.transaction(self.storeName, 'readwrite')
            const store = tx.objectStore(self.storeName)
            const metaReq = store.get(RIDER_META_KEY)
            let metaDone = false
            let txComplete = false
            const maybeResolve = () => {
              if (metaDone && txComplete) resolve()
            }
            metaReq.onsuccess = () => {
              const meta = metaReq.result
              if (meta && meta.__granularRider === 1) {
                ;(meta.trailIds || []).forEach((id) => store.delete(RIDER_TRAIL_PREFIX + id))
                ;(meta.jobIds || []).forEach((id) => store.delete(RIDER_JOB_PREFIX + id))
                ;(meta.bikeIds || []).forEach((id) => store.delete(RIDER_BIKE_PREFIX + id))
              }
              store.delete(RIDER_META_KEY)
              store.delete(key)
              metaDone = true
              maybeResolve()
            }
            tx.oncomplete = () => {
              txComplete = true
              maybeResolve()
            }
            tx.onerror = (e) => reject(e.target.error)
          })
      )
    }
    if (isWorkshopOrLegacyStateKey(key)) {
      self._storeSnapshots = null
    }
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          const granularStores = ['settings', 'habits', 'logs', 'bikes', 'customers', 'parts'].filter(
            (name) => db.objectStoreNames.contains(name)
          )
          if (!isWorkshopOrLegacyStateKey(key) || granularStores.length === 0) {
            const tx = db.transaction(self.storeName, 'readwrite')
            const req = tx.objectStore(self.storeName).delete(key)
            req.onsuccess = () => resolve()
            req.onerror = (e) => reject(e.target.error)
            return
          }
          const tx = db.transaction([self.storeName, ...granularStores], 'readwrite')
          tx.objectStore(self.storeName).delete(key)
          if (db.objectStoreNames.contains('settings')) {
            const domainReq = tx.objectStore('settings').get('domain')
            domainReq.onsuccess = () => {
              const storedDomain = domainReq.result?.value || ''
              if (key === STORAGE_KEY || storedDomain === 'workshop') {
                granularStores.forEach((name) => tx.objectStore(name).clear())
              }
            }
          }
          tx.oncomplete = () => resolve()
          tx.onerror = (e) => reject(e.target.error)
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

  saveBike(bike) {
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          if (!db.objectStoreNames.contains('bikes')) return resolve(false)
          const tx = db.transaction('bikes', 'readwrite')
          const st = tx.objectStore('bikes')
          st.put({ ...bike })
          tx.oncomplete = () => resolve(true)
          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  saveCustomer(customer) {
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          if (!db.objectStoreNames.contains('customers')) return resolve(false)
          const tx = db.transaction('customers', 'readwrite')
          const st = tx.objectStore('customers')
          st.put({ ...customer })
          tx.oncomplete = () => resolve(true)
          tx.onerror = (e) => reject(e.target.error)
        })
    )
  },

  savePart(part) {
    return this.getDB().then(
      (db) =>
        new Promise((resolve, reject) => {
          if (!db.objectStoreNames.contains('parts')) return resolve(false)
          const tx = db.transaction('parts', 'readwrite')
          const st = tx.objectStore('parts')
          st.put({ ...part })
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
