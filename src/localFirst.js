import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'
import { CryptoKeys, E2EE } from './crypto.js'
import { generateQRCodeSVG } from './qr.js'
import { htmlToMarkdown } from './markdown.js'
import store from './store.js'

export { generateQRCodeSVG }

export const STATUSES = [
  'Booked',
  'ToDo',
  'Ready',
  'AwaitingCustomer',
  'AwaitingParts',
  'Collected',
  'filed'
]

export const ROLES = ['shop', 'mechanic', 'receptionist', 'customer']
export const DEFAULT_SHOP_ID = 'shop_bikefix'
export const DEFAULT_SHOP_NAME = 'bikefix'
export const DEFAULT_SHOP_PUBLIC_KEY =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEXg2+VdFg8YqMsbxwFd/6XQg3RT5HM3cQ4EM6Li1Y2anmV7/qHYCnPfp4jkdqyzbkk4dnKWzfjI6XH03HoXXI6g=='
export const IN_SHOP_STATUSES = ['Ready', 'AwaitingCustomer', 'AwaitingParts', 'ToDo', 'Booked']
export const SYNC_BUCKETS = ['jobs', 'bikes', 'parts', 'pages']

const GEOHASH_BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz'

/**
 * Extract and normalize an 8-character base32 geohash from either a raw geohash
 * or a URL such as https://geohash.softeng.co/gcpvj0du6q.
 */
export function normalizeGeohash(input, length = 8) {
  if (!input) return ''
  let str = String(input).trim()
  if (!str) return ''

  if (/^https?:\/\//i.test(str) || str.includes('geohash.softeng.co')) {
    try {
      const normalizedUrl = /^https?:\/\//i.test(str) ? str : `https://${str}`
      const u = new URL(normalizedUrl)
      const qHash = u.searchParams.get('geohash') || u.searchParams.get('hash') || ''
      const frag = (u.hash || '').replace(/^#\/?/, '')
      const pathSegs = (u.pathname || '').split('/').filter(Boolean)
      const lastSeg = pathSegs.length > 0 ? pathSegs[pathSegs.length - 1] : ''
      str = qHash || frag || lastSeg || ''
    } catch {
      const m = str.match(/geohash\.softeng\.co\/([0-9b-hjkmnp-z]+)/i)
      str = m ? m[1] : ''
    }
  }

  return str
    .toLowerCase()
    .replace(/[^0-9b-hjkmnp-z]/g, '')
    .slice(0, length)
}

/**
 * Encode latitude/longitude into a base32 geohash of the requested precision (default 8).
 */
export function encodeGeohash(lat, lng, precision = 8) {
  let latMin = -90
  let latMax = 90
  let lngMin = -180
  let lngMax = 180
  let isEven = true
  let bit = 0
  let ch = 0
  let hash = ''

  while (hash.length < precision) {
    if (isEven) {
      const mid = (lngMin + lngMax) / 2
      if (lng >= mid) {
        ch |= 1 << (4 - bit)
        lngMin = mid
      } else {
        lngMax = mid
      }
    } else {
      const mid = (latMin + latMax) / 2
      if (lat >= mid) {
        ch |= 1 << (4 - bit)
        latMin = mid
      } else {
        latMax = mid
      }
    }
    isEven = !isEven
    if (bit < 4) {
      bit++
    } else {
      hash += GEOHASH_BASE32[ch]
      bit = 0
      ch = 0
    }
  }
  return hash
}

/**
 * Decode a base32 geohash into its bounding box and center coordinates.
 */
export function decodeGeohashBounds(geohash) {
  const hash = normalizeGeohash(geohash, 12)
  if (!hash) {
    return { lat: 51.5074, lng: -0.1278, sw: [51.49, -0.15], ne: [51.52, -0.10] }
  }
  let latMin = -90
  let latMax = 90
  let lngMin = -180
  let lngMax = 180
  let isEven = true

  for (let i = 0; i < hash.length; i++) {
    const idx = GEOHASH_BASE32.indexOf(hash[i])
    if (idx === -1) break
    for (let mask = 16; mask >= 1; mask >>= 1) {
      if (isEven) {
        const mid = (lngMin + lngMax) / 2
        if (idx & mask) lngMin = mid
        else lngMax = mid
      } else {
        const mid = (latMin + latMax) / 2
        if (idx & mask) latMin = mid
        else latMax = mid
      }
      isEven = !isEven
    }
  }
  return {
    lat: (latMin + latMax) / 2,
    lng: (lngMin + lngMax) / 2,
    sw: [latMin, lngMin],
    ne: [latMax, lngMax]
  }
}

export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180
  const R = 6371
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return R * c
}

export function getDistanceBetweenGeohashesKm(gh1, gh2) {
  const a = normalizeGeohash(gh1, 8)
  const b = normalizeGeohash(gh2, 8)
  if (!a || !b) return Infinity
  const p1 = decodeGeohashBounds(a)
  const p2 = decodeGeohashBounds(b)
  return haversineDistanceKm(p1.lat, p1.lng, p2.lat, p2.lng)
}

export const DEFAULT_PARTS_CATALOGUE = [
  {
    id: 'part_inner_tube',
    title: 'Inner Tube (700c / 26" / 16" Brompton)',
    displayName: 'Inner Tube',
    category: 'Tyres & Tubes',
    make: 'Schwalbe',
    model: 'Standard Butyl',
    cost: 3.5,
    itemPrice: 7.5,
    labourPrice: 12.5,
    price: 20,
    jobDescription: 'Supply and fit replacement inner tube'
  },
  {
    id: 'part_marathon_tyre',
    title: 'Schwalbe Marathon Plus Tyre',
    displayName: 'Marathon Plus Tyre',
    category: 'Tyres & Tubes',
    make: 'Schwalbe',
    model: 'Marathon Plus',
    cost: 22,
    itemPrice: 38,
    labourPrice: 15,
    price: 53,
    jobDescription: 'Supply and fit puncture-resistant tyre'
  },
  {
    id: 'part_brake_pads',
    title: 'Brake Pads (Pair)',
    displayName: 'Brake Pads',
    category: 'Brakes',
    make: 'Kool-Stop / Shimano',
    model: 'Rim / Disc Pads',
    cost: 6,
    itemPrice: 14,
    labourPrice: 15,
    price: 29,
    jobDescription: 'Fit new brake pads and align calliper'
  },
  {
    id: 'part_chain_9_11',
    title: 'Chain (8/9/10/11-Speed)',
    displayName: 'Replacement Chain',
    category: 'Drivetrain',
    make: 'KMC / Shimano',
    model: 'X-Series',
    cost: 12,
    itemPrice: 25,
    labourPrice: 15,
    price: 40,
    jobDescription: 'Size and fit new chain with quick-link'
  },
  {
    id: 'part_gear_cable',
    title: 'Stainless Gear Cable & Outer Set',
    displayName: 'Gear Cable Set',
    category: 'Gears',
    make: 'Jagwire',
    model: 'Pro Stainless',
    cost: 5,
    itemPrice: 12,
    labourPrice: 20,
    price: 32,
    jobDescription: 'Replace inner and outer gear cable and index gears'
  }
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

export function getJobPricingBreakdown(services = []) {
  let partsTotal = 0
  let labourTotal = 0
  ;(services || []).forEach((s) => {
    const qty = +(s.num || 1)
    if (s.type === 'labour') {
      labourTotal += +(s.price ?? s.labourPrice ?? 0) * qty
    } else if (s.itemPrice !== undefined || s.labourPrice !== undefined) {
      const iPrice = +(s.itemPrice || 0)
      const lPrice = +(s.labourPrice || 0)
      if (iPrice > 0 || lPrice > 0) {
        partsTotal += iPrice * qty
        labourTotal += lPrice * qty
      } else {
        partsTotal += +(s.price || 0) * qty
      }
    } else {
      partsTotal += +(s.price || 0) * qty
    }
  })
  return {
    partsTotal,
    labourTotal,
    total: partsTotal + labourTotal
  }
}

const STORAGE_KEY = 'habitual_tracker_v1'
const CURRENT_YEAR = new Date().getFullYear()

function slugifyShopId(value) {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned ? `shop_${cleaned}` : ''
}

const GENERIC_ROLE_DISPLAY_NAMES = new Set([
  'bike shop owner',
  'bike shop',
  'mechanic',
  'receptionist',
  'customer'
])

function isBlankOrGenericDisplayName(name) {
  const trimmed = String(name || '').trim()
  return !trimmed || GENERIC_ROLE_DISPLAY_NAMES.has(trimmed.toLowerCase())
}

function createInitialState() {
  const jobs = []
  const bikes = []
  const parts = []
  const state = {
    version: 3,
    role: null, // 'shop' | 'mechanic' | 'receptionist' | 'customer' | null (null triggers first-time prompt)
    profile: {
      displayName: '',
      ownerName: '',
      shopName: '',
      shopId: '',
      phone: '',
      email: '',
      openingHours: '',
      geohash: ''
    },
    bikes,
    deletedBikeIds: [],
    parts,
    privateParts: {},
    deletedPartIds: [],
    shopPages: [],
    deletedShopPageIds: [],
    selectedShopId: '',
    selectedShopPublicKey: '',
    selectedShopInfo: null,
    defaultShopDismissed: false,
    customerLocation: {
      geohash: '',
      autoUpdateOnVisit: false,
      autoDownloadNearby: false,
      radiusKm: 15,
      updatedAt: 0
    },
    jobs,
    deletedJobIds: [],
    remoteHashHistory: [],
    updateLog: [],
    selectedJobId: 'all',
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
    updatedAt: 0
  }
  // Non-enumerable legacy aliases so JSON.stringify emits only `jobs` / `deletedJobIds`
  // while older callers reading `state.habits` still work transparently.
  Object.defineProperties(state, {
    habits: {
      enumerable: false,
      configurable: true,
      get() {
        return this.jobs
      },
      set(val) {
        this.jobs = Array.isArray(val) ? val : []
      }
    },
    deletedHabitIds: {
      enumerable: false,
      configurable: true,
      get() {
        return this.deletedJobIds
      },
      set(val) {
        this.deletedJobIds = Array.isArray(val) ? val : []
      }
    }
  })
  return state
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
  saveBike() {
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
      const req = indexedDB.open(self.dbName, 4)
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
          const hasBikesStore = db.objectStoreNames.contains('bikes')
          const hasPartsStore = db.objectStoreNames.contains('parts')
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

          const storeNames = ['settings', 'habits', 'logs', self.storeName]
          if (hasBikesStore) storeNames.push('bikes')
          if (hasPartsStore) storeNames.push('parts')

          const tx = db.transaction(storeNames, 'readonly')
          const settingsReq = tx.objectStore('settings').getAll()
          const habitsReq = tx.objectStore('habits').getAll()
          const bikesReq = hasBikesStore ? tx.objectStore('bikes').getAll() : { result: [] }
          const partsReq = hasPartsStore ? tx.objectStore('parts').getAll() : { result: [] }
          const logsReq = tx.objectStore('logs').getAll()
          const legacyReq = tx.objectStore(self.storeName).get(key)

          tx.oncomplete = () => {
            const settingsArr = settingsReq.result || []
            const habitsArr = habitsReq.result || []
            const bikesArr = bikesReq.result || []
            const partsArr = partsReq.result || []
            const logsArr = logsReq.result || []
            const legacyData = legacyReq.result

            if (
              settingsArr.length === 0 &&
              habitsArr.length === 0 &&
              bikesArr.length === 0 &&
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
                if (partsArr.length > 0) parsedLegacy.parts = partsArr
                settingsArr.forEach((s) => {
                  parsedLegacy[s.key] = s.value
                })
                resolve(parsedLegacy)
                return
              } catch (e) {
                // fallback
              }
            }

            const payload = { habits: [], bikes: bikesArr, parts: partsArr }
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
          const hasBikesStore = db.objectStoreNames.contains('bikes')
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
          if (hasPartsStore) storeNames.push('parts')

          const tx = db.transaction(storeNames, 'readwrite')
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

          if (hasBikesStore) {
            const bikesStore = tx.objectStore('bikes')
            bikesStore.clear()
            ;(payload.bikes || []).forEach((bike) => {
              if (bike && bike.id) bikesStore.put({ ...bike })
            })
          }

          if (hasPartsStore) {
            const partsStore = tx.objectStore('parts')
            partsStore.clear()
            ;(payload.parts || []).forEach((part) => {
              if (part && part.id) partsStore.put({ ...part })
            })
          }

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

class LocalFirstCore extends EventTarget {
  constructor() {
    super()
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
    this.activeStorageEngine =
      (typeof localStorage !== 'undefined' && localStorage.getItem('habitual_storage_engine')) ||
      'localStorage'
    this.CLIENT_ID = this._initClientId()
    this.state = createInitialState()
    this._saveStateDebounceTimer = null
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
    if (typeof localStorage !== 'undefined') {
      try {
        // Free the large monolithic state entry in localStorage so metadata keys can still be written
        localStorage.removeItem(this.STORAGE_KEY)
      } catch (e) {
        // ignore
      }
    }
    this.setStorageEngine('indexedDB')
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem('habitual_v2_active_engine', 'indexedDB')
      } catch (e) {
        // ignore
      }
    }
    return this.IndexedDBDriver.setItem(this.STORAGE_KEY, dataStr)
      .catch((err) => {
        console.warn('IndexedDB driver write during auto-migration note:', err)
      })
      .then(() => {
        this.emitChange('storage_migrated', {
          from: previousEngine,
          to: 'indexedDB',
          reason
        })
        return { migrated: true, engine: 'indexedDB', reason }
      })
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
    // Mirror jobs, bikes, and parts into Bikefix's global store
    if (store && this.state) {
      if (Array.isArray(this.state.habits)) {
        const jobsMap = {}
        this.state.habits.forEach((j) => {
          if (j && j.id) jobsMap[j.id] = j
        })
        store.state.jobs = jobsMap
        store.commit('setJobsList', [...this.state.habits])
      }
      if (Array.isArray(this.state.bikes)) {
        const bikesMap = {}
        this.state.bikes.forEach((b) => {
          if (b && b.id) bikesMap[b.id] = b
        })
        store.state.bikes = bikesMap
      }
      if (Array.isArray(this.state.parts)) {
        const partsMap = {}
        this.state.parts.forEach((p) => {
          if (p && p.id) partsMap[p.id] = p
        })
        store.state.parts = partsMap
      }
    }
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
    this.pendingProfileConflicts = null
    this.localStorageQuotaThresholdBytes = 4 * 1024 * 1024
    this.activeStorageEngine =
      (typeof localStorage !== 'undefined' && localStorage.getItem('habitual_storage_engine')) ||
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
        core.emitChange('job_message_notification', { notification })
        return Promise.resolve({ adapter: 'in_app', delivered: true, id: notification.id })
      }
    }

    const defaultBrowserAdapter = {
      name: 'browser_notification',
      enabled: true,
      send(notification) {
        if (
          typeof window !== 'undefined' &&
          typeof window.Notification === 'function' &&
          window.Notification.permission === 'granted'
        ) {
          try {
            new window.Notification(notification.title || 'New Job Message', {
              body: `${notification.senderName || 'Participant'}: ${notification.text || ''}`,
              tag: `bikefix_msg_${notification.docId}_${notification.msgId}`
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

    this.NotificationService = {
      history,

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
          timestamp = Date.now()
        } = eventPayload

        // Only notify when the message was posted by a DIFFERENT public key
        if (writerPublicKey && core.CLIENT_ID && writerPublicKey === core.CLIENT_ID) {
          return Promise.resolve({ skipped: true, reason: 'same_public_key' })
        }

        const targetJob =
          job ||
          (core.state?.jobs || []).find(
            (h) =>
              h.id === jobId ||
              (docId &&
                h.sharing &&
                (h.sharing.docId === docId || h.sharing.collection === docId))
          ) ||
          null

        if (targetJob && msgId) {
          if (!Array.isArray(targetJob._notifiedChatMessageIds)) {
            targetJob._notifiedChatMessageIds = []
          }
          if (targetJob._notifiedChatMessageIds.includes(msgId)) {
            return Promise.resolve({ skipped: true, reason: 'already_notified' })
          }
          targetJob._notifiedChatMessageIds.push(msgId)
          if (targetJob._notifiedChatMessageIds.length > 100) {
            targetJob._notifiedChatMessageIds.shift()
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

        history.unshift(notification)
        if (history.length > 100) history.pop()

        const activeAdapters = this.getAdapters().filter((a) => a && a.enabled !== false)
        return Promise.all(
          activeAdapters.map((adapter) =>
            Promise.resolve()
              .then(() => adapter.send(notification))
              .catch((err) => ({
                adapter: adapter.name,
                delivered: false,
                error: err?.message || String(err)
              }))
          )
        ).then((results) => ({
          skipped: false,
          notification,
          deliveries: results
        }))
      }
    }
  }

  registerNotificationAdapter(name, handlerOrAdapter) {
    return this.NotificationService.registerAdapter(name, handlerOrAdapter)
  }

  unregisterNotificationAdapter(name) {
    return this.NotificationService.unregisterAdapter(name)
  }

  hasRole() {
    return Boolean(this.state && ROLES.includes(this.state.role))
  }

  getActiveShopId() {
    if (this.state && this.state.profile && this.state.profile.shopId) {
      return this.state.profile.shopId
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
    return slugifyShopId(this.CLIENT_ID || 'default_shop')
  }

  setRole(role, profileUpdates = {}) {
    if (role !== null && !ROLES.includes(role)) {
      throw new Error('Role must be "shop", "mechanic", "receptionist", "customer", or null')
    }
    const prevProfile = { ...(this.state.profile || {}) }
    this.state.role = role
    const mergedProfile = {
      ...prevProfile,
      ...profileUpdates
    }
    if (mergedProfile.geohash !== undefined) {
      mergedProfile.geohash = normalizeGeohash(mergedProfile.geohash, 8)
    }
    if (role === 'shop') {
      const shopLabel =
        profileUpdates.shopName ||
        profileUpdates.displayName ||
        mergedProfile.shopName ||
        mergedProfile.displayName ||
        this.CLIENT_ID ||
        'shop'
      mergedProfile.shopName = shopLabel
      mergedProfile.shopId = profileUpdates.shopId || slugifyShopId(shopLabel)
      if (profileUpdates.ownerName !== undefined) {
        mergedProfile.ownerName = String(profileUpdates.ownerName || '').trim()
      } else if (!isBlankOrGenericDisplayName(mergedProfile.displayName)) {
        mergedProfile.ownerName = String(mergedProfile.displayName).trim()
      }
    } else if (profileUpdates.shopId !== undefined) {
      mergedProfile.shopId = profileUpdates.shopId
    }
    if (mergedProfile.ownerName === undefined) {
      mergedProfile.ownerName = String(prevProfile.ownerName || '').trim()
    }
    this.state.profile = mergedProfile
    this.recordUpdateEvent({
      type: 'role_update',
      role,
      profile: this.state.profile
    })
    // Role and displayName are strictly device-local; only trigger remote sync if a shared shop profile field actually changed
    const syncedProfileFields = [
      'shopName',
      'shopId',
      'ownerName',
      'phone',
      'email',
      'openingHours',
      'geohash'
    ]
    const sharedProfileChanged =
      role !== null &&
      syncedProfileFields.some((k) => (prevProfile[k] || '') !== (mergedProfile[k] || ''))
    this.saveState(!sharedProfileChanged)
    this.emitChange('role', { role, profile: this.state.profile })
    return this.state
  }

  // Role-based job filtering for /jobs:
  // - 'shop' (Bike Shop Owner): full list of all workshop jobs
  // - 'mechanic' (Mechanic): ONLY the To-Do list (status === 'ToDo')
  // - 'receptionist' (Receptionist): bikes still in the shop (finished 'Ready' first, plus 'AwaitingCustomer', 'AwaitingParts', 'ToDo', 'Booked'; excludes 'Collected' and 'filed')
  // - 'customer' (Customer): ONLY their own jobs (no shop queues/lists)
  getVisibleJobsForRole(roleOverride) {
    const role = roleOverride || (this.state && this.state.role) || null
    const allJobs = (this.state && this.state.jobs) || []
    if (role === 'shop') {
      return [...allJobs]
    }
    if (role === 'mechanic') {
      return allJobs.filter((job) => getStatus(job) === 'ToDo')
    }
    if (role === 'receptionist') {
      const priorityOrder = {
        Ready: 0,
        AwaitingCustomer: 1,
        AwaitingParts: 2,
        ToDo: 3,
        Booked: 4
      }
      return allJobs
        .filter((job) => {
          const st = getStatus(job)
          return st !== 'Collected' && st !== 'filed'
        })
        .sort((a, b) => {
          const stA = getStatus(a)
          const stB = getStatus(b)
          const pA = priorityOrder[stA] !== undefined ? priorityOrder[stA] : 5
          const pB = priorityOrder[stB] !== undefined ? priorityOrder[stB] : 5
          if (pA !== pB) return pA - pB
          return (b.updatedAt || 0) - (a.updatedAt || 0)
        })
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
          custName !== 'customer' &&
          job.customer?.name &&
          job.customer.name.trim().toLowerCase() === custName
        ) {
          return true
        }
        // Fallback: if created locally on this customer device without a shop tag
        if (
          job.createdByRole !== 'shop' &&
          job.createdByRole !== 'mechanic' &&
          job.createdByRole !== 'receptionist'
        ) {
          return true
        }
        return false
      })
    }
    return []
  }

  getReceptionistInShopSummary() {
    const inShopJobs = this.getVisibleJobsForRole('receptionist')
    const counts = {
      totalInShop: inShopJobs.length,
      Ready: 0,
      AwaitingCustomer: 0,
      AwaitingParts: 0,
      ToDo: 0,
      Booked: 0
    }
    inShopJobs.forEach((job) => {
      const st = getStatus(job)
      if (counts[st] !== undefined) {
        counts[st]++
      }
    })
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
        existing.bikeId === evt.bikeId &&
        existing.partId === evt.partId &&
        existing.dateKey === evt.dateKey &&
        existing.count === evt.count &&
        Math.abs(existing.timestamp - evt.timestamp) < 500
    )

    if (!isDuplicate) {
      this.state.updateLog.push(evt)
    }
    return evt
  }

  // --- PARTS CATALOGUE (UNIQUE PER BIKE SHOP OWNER) & LABOUR / PARTS ON JOBS ---
  _serializePart(part) {
    if (!part) return null
    const shopId = part.shopId || this.getActiveShopId()
    const id =
      part.id ||
      'part_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6)
    const itemPrice = Number(part.itemPrice ?? part.price ?? 0)
    const labourPrice = Number(part.labourPrice ?? 0)
    const total = Number(part.price !== undefined ? part.price : itemPrice + labourPrice)
    const rawDesc = String(part.jobDescription || part.content || '').trim()
    const hasHtmlDesc = /<[a-z][\s\S]*>/i.test(rawDesc)
    const cleanDesc = hasHtmlDesc ? htmlToMarkdown(rawDesc) : rawDesc
    const isCustomerSelectable =
      part.customerSelectable !== undefined ? Boolean(part.customerSelectable) : hasHtmlDesc
    return {
      id,
      shopId,
      ownerPublicKey: part.ownerPublicKey || '',
      signature: part.signature || '',
      title: (part.title || part.displayName || 'Part').trim(),
      displayName: (part.displayName || part.title || 'Part').trim(),
      category: (part.category || 'General').trim(),
      make: (part.make || '').trim(),
      model: (part.model || '').trim(),
      cost: Number.isFinite(Number(part.cost)) ? Number(part.cost) : 0,
      itemPrice: Number.isFinite(itemPrice) ? itemPrice : 0,
      labourPrice: Number.isFinite(labourPrice) ? labourPrice : 0,
      price: Number.isFinite(total) ? total : 0,
      jobDescription: cleanDesc,
      content: cleanDesc,
      ...(part.image ? { image: String(part.image).trim() } : {}),
      customerSelectable: isCustomerSelectable,
      ...(part.weight !== undefined && part.weight !== '' ? { weight: Number(part.weight) || 0 } : {}),
      ...(part.supplierId ? { supplierId: String(part.supplierId).trim() } : {}),
      ...(part.supplierPartNo ? { supplierPartNo: String(part.supplierPartNo).trim() } : {}),
      ...(part.lastOrder ? { lastOrder: String(part.lastOrder).trim() } : {}),
      ...(part.orderedBy ? { orderedBy: String(part.orderedBy).trim() } : {}),
      ...(part.barcode ? { barcode: String(part.barcode).trim() } : {}),
      ...(part.internalNotes ? { internalNotes: String(part.internalNotes).trim() } : {}),
      updatedAt: part.updatedAt || Date.now()
    }
  }

  /**
   * Strip all internal workshop-only fields from a part before exposing it publicly or to customers.
   */
  toPublicPart(part) {
    if (!part || typeof part !== 'object') return null
    const publicFields = { ...part }
    delete publicFields.cost
    delete publicFields.lastOrder
    delete publicFields.orderedBy
    delete publicFields.supplierId
    delete publicFields.supplierPartNo
    delete publicFields.barcode
    delete publicFields.internalNotes
    return publicFields
  }

  _serializePrivatePart(partData, partIdOverride = '', shopIdOverride = '') {
    if (!partData || typeof partData !== 'object') return null
    const partId = String(partIdOverride || partData.partId || partData.id || '').trim()
    if (!partId) return null
    const shopId = String(shopIdOverride || partData.shopId || this.getActiveShopId() || '').trim()
    return {
      partId,
      shopId,
      cost: Number.isFinite(Number(partData.cost)) ? Number(partData.cost) : 0,
      supplierId: String(partData.supplierId || '').trim(),
      supplierPartNo: String(partData.supplierPartNo || '').trim(),
      lastOrder: String(partData.lastOrder || '').trim(),
      orderedBy: String(partData.orderedBy || '').trim(),
      barcode: String(partData.barcode || '').trim(),
      internalNotes: String(partData.internalNotes || '').trim(),
      updatedAt: typeof partData.updatedAt === 'number' ? partData.updatedAt : Date.now()
    }
  }

  /**
   * Get the bike-shop-only private part record associated with a part ID (never exposed to customers).
   */
  getPrivatePart(partId) {
    if (!partId || this.state?.role === 'customer') return null
    const map = this.state?.privateParts
    if (map && typeof map === 'object' && map[partId]) {
      return map[partId]
    }
    // Fallback for legacy parts created before privateParts map existed
    const legacy = (this.state?.parts || []).find((p) => p && p.id === partId)
    if (!legacy) return null
    const hasPrivate =
      legacy.cost ||
      legacy.lastOrder ||
      legacy.orderedBy ||
      legacy.supplierId ||
      legacy.supplierPartNo ||
      legacy.barcode ||
      legacy.internalNotes
    return hasPrivate ? this._serializePrivatePart(legacy, legacy.id, legacy.shopId) : null
  }

  savePrivatePart(partId, privateData = {}) {
    if (!partId || this.state?.role === 'customer') return null
    if (!this.state) this.state = createInitialState()
    if (!this.state.privateParts || typeof this.state.privateParts !== 'object') {
      this.state.privateParts = {}
    }
    const existing = this.state.privateParts[partId] || {}
    const serialized = this._serializePrivatePart(
      { ...existing, ...privateData, updatedAt: Date.now() },
      partId,
      privateData.shopId || existing.shopId || this.getActiveShopId()
    )
    if (!serialized) return null
    this.state.privateParts[partId] = serialized
    this.saveState()
    return serialized
  }

  getPartWithPrivate(partId, shopIdOverride) {
    const base = this.getPart(partId, shopIdOverride)
    if (!base) return null
    if (this.state?.role === 'customer') return this.toPublicPart(base)
    const priv = this.getPrivatePart(partId)
    return priv ? { ...base, ...priv, id: base.id } : base
  }

  getPartsCatalogue(shopIdOverride) {
    const targetShopId = shopIdOverride || this.getActiveShopId()
    if (!this.state || !Array.isArray(this.state.parts)) {
      return []
    }
    return this.state.parts.filter((p) => p && p.shopId === targetShopId)
  }

  getPartSignaturePayload(part) {
    return JSON.stringify({
      id: part.id,
      shopId: part.shopId,
      title: part.title,
      category: part.category || 'General',
      make: part.make || '',
      itemPrice: Number(part.itemPrice || 0),
      labourPrice: Number(part.labourPrice || 0),
      price: Number(part.price || 0),
      customerSelectable: Boolean(part.customerSelectable),
      updatedAt: part.updatedAt
    })
  }

  getShopPageSignaturePayload(page) {
    return JSON.stringify({
      id: page.id,
      shopId: page.shopId,
      url: page.url,
      title: page.title,
      content: page.content,
      image: page.image || '',
      Weight: Number.isFinite(Number(page.Weight)) ? Number(page.Weight) : 10,
      published: page.published !== false,
      updatedAt: page.updatedAt
    })
  }

  getShopPublicBundleSignaturePayload(bundle) {
    return JSON.stringify({
      shopId: bundle.shopId,
      shopName: bundle.shopName,
      geohash: normalizeGeohash(bundle.geohash || '', 8),
      openingHours: String(bundle.openingHours || '').trim(),
      phone: String(bundle.phone || '').trim(),
      pages: (bundle.pages || []).map((p) => ({
        id: p.id,
        url: p.url,
        title: p.title,
        content: p.content,
        Weight: Number.isFinite(Number(p.Weight)) ? Number(p.Weight) : 10,
        updatedAt: p.updatedAt,
        signature: p.signature || ''
      })),
      publicParts: (bundle.publicParts || []).map((p) => ({
        id: p.id,
        title: p.title,
        itemPrice: Number(p.itemPrice || 0),
        labourPrice: Number(p.labourPrice || 0),
        price: Number(p.price || 0),
        customerSelectable: true,
        updatedAt: p.updatedAt,
        signature: p.signature || ''
      })),
      updatedAt: bundle.updatedAt
    })
  }

  /**
   * Build the PUBLIC Bike Shop Share bundle (signed ONLY by the shop's ECDSA public key — NOT encrypted).
   * Strictly excludes internal/private data: no jobs, no bikes, no customer PII, no shop-only parts, no wholesale costs.
   */
  async buildPublicShopShareBundle() {
    const shopId = this.getActiveShopId()
    const shopName =
      this.state?.profile?.shopName || this.state?.profile?.displayName || 'Bike Shop'
    const geohash = normalizeGeohash(this.state?.profile?.geohash || '', 8)
    const openingHours = String(this.state?.profile?.openingHours || '').trim()
    const phone = String(this.state?.profile?.phone || '').trim()
    const kp = await CryptoKeys.getOrCreateUserKeyPair()

    const rawPages = this.getShopPages(shopId).map((p) => ({ ...p }))
    const pages = []
    let stateUpdatedWithSigs = false
    for (const sp of rawPages) {
      let pageOut = sp
      if (!pageOut.signature || pageOut.ownerPublicKey !== kp.publicKeyBase64) {
        const sig = await CryptoKeys.signPayload(
          kp.privateKey,
          this.getShopPageSignaturePayload(pageOut)
        )
        pageOut = { ...pageOut, ownerPublicKey: kp.publicKeyBase64, signature: sig }
        const idx = (this.state.shopPages || []).findIndex(
          (x) => x && x.id === pageOut.id && x.shopId === pageOut.shopId
        )
        if (idx >= 0) {
          this.state.shopPages[idx] = { ...this.state.shopPages[idx], ...pageOut }
          stateUpdatedWithSigs = true
        }
      }
      pages.push(pageOut)
    }

    const rawPublicParts = this.getPartsCatalogue(shopId).filter(
      (p) => p && Boolean(p.customerSelectable)
    )
    const publicParts = []
    for (const p of rawPublicParts) {
      let partToPublish = p
      if (!partToPublish.signature || partToPublish.ownerPublicKey !== kp.publicKeyBase64) {
        const sig = await CryptoKeys.signPayload(
          kp.privateKey,
          this.getPartSignaturePayload(partToPublish)
        )
        partToPublish = {
          ...partToPublish,
          ownerPublicKey: kp.publicKeyBase64,
          signature: sig
        }
        const idx = (this.state.parts || []).findIndex(
          (x) => x && x.id === partToPublish.id && x.shopId === partToPublish.shopId
        )
        if (idx >= 0) {
          this.state.parts[idx] = { ...this.state.parts[idx], ...partToPublish }
          stateUpdatedWithSigs = true
        }
      }
      const pub = this.toPublicPart(partToPublish)
      if (pub) publicParts.push(pub)
    }
    if (stateUpdatedWithSigs) {
      this.saveState(true)
    }

    const baseBundle = {
      type: 'bikefix_shop_public',
      encrypted: false,
      shopId,
      shopName,
      geohash,
      openingHours,
      phone,
      mapListed: Boolean(geohash.length >= 4 && publicParts.length > 0 && openingHours.length > 0),
      pages,
      publicParts,
      ownerPublicKey: kp.publicKeyBase64,
      updatedAt: Date.now()
    }
    const signature = await CryptoKeys.signPayload(
      kp.privateKey,
      this.getShopPublicBundleSignaturePayload(baseBundle)
    )
    return { ...baseBundle, signature }
  }

  /**
   * Returns true only when a shop or public shop bundle has at least 1 Customer Menu item.
   */
  hasCustomerMenu(shopOrBundle) {
    if (!shopOrBundle || typeof shopOrBundle !== 'object') return false
    const bundle = shopOrBundle._bundle || shopOrBundle
    const publicPartCount = Number.isFinite(shopOrBundle.publicPartCount)
      ? shopOrBundle.publicPartCount
      : Array.isArray(bundle.publicParts)
        ? bundle.publicParts.filter((p) => p && p.customerSelectable !== false).length
        : 0
    return publicPartCount > 0
  }

  /**
   * Returns true only when a public shop record has the required public map listing fields:
   * a valid geohash location, at least 1 customer-selectable public part, and opening hours.
   */
  isShopEligibleForPublicMap(shopOrBundle) {
    if (!shopOrBundle || typeof shopOrBundle !== 'object') return false
    const bundle = shopOrBundle._bundle || shopOrBundle
    const geohash = normalizeGeohash(shopOrBundle.geohash || bundle.geohash || '', 8)
    if (geohash.length < 4) return false
    const openingHours = String(
      shopOrBundle.openingHours || bundle.openingHours || ''
    ).trim()
    if (!openingHours) return false
    return this.hasCustomerMenu(shopOrBundle)
  }

  /**
   * Evaluate whether the current Bike Shop Owner meets all requirements to be listed on the public map.
   */
  getMapListingReadiness() {
    const profile = this.state?.profile || {}
    const shopId = this.getActiveShopId()
    const geohash = normalizeGeohash(profile.geohash || '', 8)
    const hasLocation = geohash.length >= 4
    const openingHours = String(profile.openingHours || '').trim()
    const hasOpeningHours = openingHours.length > 0
    const publicPartsCount = this.getPartsCatalogue(shopId).filter(
      (p) => p && Boolean(p.customerSelectable)
    ).length
    const hasPublicParts = publicPartsCount > 0
    const publishedToCloud = Boolean(profile.lastPublicPublishAt)
    const readyToPublish = hasLocation && hasOpeningHours && hasPublicParts
    const listedOnMap = readyToPublish && publishedToCloud

    const missingItems = []
    if (!hasLocation) missingItems.push('shop location (map pin)')
    if (!hasOpeningHours) missingItems.push('opening hours')
    if (!hasPublicParts) missingItems.push('at least 1 Customer Menu item')
    if (!publishedToCloud) missingItems.push('sync/publish public list to the cloud')

    return {
      hasLocation,
      geohash,
      hasOpeningHours,
      openingHours,
      hasPublicParts,
      publicPartsCount,
      publishedToCloud,
      lastPublicPublishAt: profile.lastPublicPublishAt || 0,
      readyToPublish,
      listedOnMap,
      missingItems
    }
  }

  /**
   * Verify a PUBLIC Bike Shop Share bundle using ONLY the shop's ECDSA public key.
   */
  async verifyPublicShopShareBundle(bundle, expectedPublicKey = '') {
    if (!bundle || typeof bundle !== 'object') {
      return { valid: false, pages: [], publicParts: [] }
    }
    const pk = String(expectedPublicKey || bundle.ownerPublicKey || '').trim()
    if (!pk || !bundle.signature || bundle.ownerPublicKey !== pk) {
      return { valid: false, pages: [], publicParts: [] }
    }
    const bundleOk = await CryptoKeys.verifySignature(
      pk,
      bundle.signature,
      this.getShopPublicBundleSignaturePayload(bundle)
    )
    if (!bundleOk) {
      return { valid: false, pages: [], publicParts: [] }
    }
    const validPages = []
    for (const sp of bundle.pages || []) {
      if (await this.verifyShopPage(sp, pk)) validPages.push(sp)
    }
    const validParts = []
    for (const p of bundle.publicParts || []) {
      if (Boolean(p.customerSelectable) && (await this.verifyShopPart(p, pk))) {
        validParts.push(p)
      }
    }
    return { valid: true, pages: validPages, publicParts: validParts }
  }

  /**
   * Build the PRIVATE / INTERNAL Bike Shop Share bundle (AES-256-GCM encrypted + ECDSA signed).
   * Contains internal jobs, bikes, customer details, wholesale part costs, and shop-only parts.
   */
  async buildPrivateShopShareBundle(passphrase) {
    const pass = String(passphrase || '').trim()
    if (!pass) {
      throw new Error('Passphrase is required to encrypt internal bike shop data')
    }
    const kp = await CryptoKeys.getOrCreateUserKeyPair()
    const payload = this.getPayloadFromState()
    const ciphertext = await E2EE.encrypt(payload, pass)
    const updatedAt = Date.now()
    const sigPayload = JSON.stringify({
      type: 'bikefix_shop_private',
      shopId: this.getActiveShopId(),
      ciphertext,
      updatedAt
    })
    const signature = await CryptoKeys.signPayload(kp.privateKey, sigPayload)
    return {
      type: 'bikefix_shop_private',
      encrypted: true,
      shopId: this.getActiveShopId(),
      ciphertext,
      ownerPublicKey: kp.publicKeyBase64,
      signature,
      updatedAt
    }
  }

  /**
   * Verify and decrypt a PRIVATE / INTERNAL Bike Shop Share bundle.
   */
  async decryptPrivateShopShareBundle(envelope, passphrase, expectedPublicKey = '') {
    if (!envelope || typeof envelope.ciphertext !== 'string') {
      throw new Error('Invalid encrypted bike shop bundle')
    }
    const pk = String(expectedPublicKey || envelope.ownerPublicKey || '').trim()
    if (pk) {
      const sigPayload = JSON.stringify({
        type: 'bikefix_shop_private',
        shopId: envelope.shopId,
        ciphertext: envelope.ciphertext,
        updatedAt: envelope.updatedAt
      })
      const sigOk = await CryptoKeys.verifySignature(pk, envelope.signature, sigPayload)
      if (!sigOk) {
        throw new Error('ECDSA signature verification failed for private bike shop bundle')
      }
    }
    return E2EE.decrypt(envelope.ciphertext, String(passphrase || '').trim())
  }

  async publishPublicShopShare() {
    const bundle = await this.buildPublicShopShareBundle()
    let syncedToCloud = false
    try {
      const db = await this.SyncTargets.Firestore.init()
      if (db && bundle.shopId) {
        await db.collection('shop_public').doc(bundle.shopId).set(bundle, { merge: true })
        syncedToCloud = true
        if (this.state && this.state.profile) {
          this.state.profile.lastPublicPublishAt = bundle.updatedAt
          this.saveState()
          this.emitChange('public_shop_published', { shopId: bundle.shopId })
        }
      }
    } catch {
      // Offline or Firestore unavailable — local bundle still returned
    }
    return { ...bundle, syncedToCloud, readiness: this.getMapListingReadiness() }
  }

  getCloudFunctionUrl(functionName) {
    const cleanName = String(functionName || '').trim()
    const isEmulator =
      typeof window !== 'undefined' &&
      window.location &&
      (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
      (window.__USE_FIRESTORE_EMULATOR__ ||
        (typeof localStorage !== 'undefined' &&
          localStorage.getItem('bikefix_use_firestore_emulator') === 'true') ||
        new URLSearchParams(window.location.search || '').get('emulator') === '1')
    if (isEmulator) {
      return `http://127.0.0.1:5001/bikefix-248611/europe-west2/${cleanName}`
    }
    return `https://europe-west2-bikefix-248611.cloudfunctions.net/${cleanName}`
  }

  /**
   * Cryptographically prove possession of this shop's ECDSA P-256 private key and ask
   * the `deletePublicShopShare` Cloud Function to delete `shop_public/{shopId}` (and any
   * legacy `shop_pages` owned by the same public key). Local & encrypted workshop data
   * remain completely untouched.
   */
  async removePublicShopShare(options = {}) {
    const shopId = String(options.shopId || this.getActiveShopId() || '').trim()
    if (!shopId) {
      throw new Error('No active bike shop ID to remove.')
    }
    const kp = await CryptoKeys.getOrCreateUserKeyPair()
    if (!kp || !kp.privateKey || !kp.publicKeyBase64) {
      throw new Error('Device private key is not available.')
    }
    const timestamp = Date.now()
    const payloadStr = `delete_shop_public:${shopId}:${timestamp}`
    const signature = await CryptoKeys.signPayload(kp.privateKey, payloadStr)
    const fetchFn = options.fetchImpl || (typeof fetch === 'function' ? fetch : null)
    if (!fetchFn) {
      throw new Error('Network fetch is unavailable.')
    }

    const url = options.url || this.getCloudFunctionUrl('deletePublicShopShare')
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        data: {
          shopId,
          ownerPublicKey: kp.publicKeyBase64,
          timestamp,
          signature
        }
      })
    })

    const rawText = await res.text()
    let parsed = null
    try {
      parsed = JSON.parse(rawText)
    } catch {
      parsed = null
    }

    if (!res.ok || parsed?.error) {
      const errMsg =
        parsed?.error?.message ||
        parsed?.message ||
        `Could not remove public shop data (HTTP ${res.status}).`
      throw new Error(errMsg)
    }

    const result = parsed?.result || {}
    if (this.state && this.state.profile) {
      this.state.profile.lastPublicPublishAt = 0
      this.saveState(true)
    }

    const simpleIdb = options.simpleIdb || null
    if (simpleIdb && typeof simpleIdb.get === 'function' && typeof simpleIdb.set === 'function') {
      try {
        const cachedList = await simpleIdb.get('shop_public')
        if (Array.isArray(cachedList)) {
          await simpleIdb.set(
            'shop_public',
            cachedList.filter((b) => b && b.shopId !== shopId)
          )
        }
      } catch {
        // ignore IDB error
      }
    }

    this.emitChange('public_shop_removed', { shopId })
    return {
      removed: true,
      deleted: Boolean(result.deleted),
      shopId,
      deletedPagesCount: Number(result.deletedPagesCount || 0),
      readiness: this.getMapListingReadiness()
    }
  }

  /**
   * Fetch a bike shop's signed public bundle directly from Firestore `shop_public/{shopId}`.
   */
  async fetchPublicShopBundle(shopId) {
    const cleanId = String(shopId || '').trim()
    if (!cleanId) return null
    try {
      const db = await this.SyncTargets.Firestore.init()
      if (!db) return null
      const doc = await db.collection('shop_public').doc(cleanId).get()
      if (doc && doc.exists) {
        const data = doc.data() || {}
        return { shopId: cleanId, ...data }
      }
    } catch {
      // Offline or Firestore unavailable
    }
    return null
  }

  /**
   * Import verified public parts from a selected shop's public bundle into the customer's local view.
   */
  async applyPublicShopBundleForCustomer(bundle) {
    if (!bundle || !bundle.shopId || !bundle.ownerPublicKey) return false
    const res = await this.verifyPublicShopShareBundle(bundle, bundle.ownerPublicKey)
    if (!res.valid || res.publicParts.length === 0) return false
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) this.state.parts = []
    if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()

    res.publicParts.forEach((p) => {
      const cacheKey = `part|${p.id}|${p.updatedAt || 0}|${p.signature || ''}|${bundle.ownerPublicKey}`
      this._verifiedShopItemCache.set(cacheKey, 'valid')
      const idx = this.state.parts.findIndex((existing) => existing && existing.id === p.id)
      if (idx >= 0) this.state.parts[idx] = p
      else this.state.parts.push(p)
    })
    res.pages.forEach((sp) => {
      const cacheKey = `page|${sp.id}|${sp.updatedAt || 0}|${sp.signature || ''}|${bundle.ownerPublicKey}`
      this._verifiedShopItemCache.set(cacheKey, 'valid')
    })

    this.setSelectedShop(bundle.shopId, bundle.ownerPublicKey, res.pages, {
      shopId: bundle.shopId,
      shopName: bundle.shopName || '',
      openingHours: bundle.openingHours || '',
      phone: bundle.phone || '',
      geohash: bundle.geohash || '',
      verifiedShop: Boolean(bundle.verifiedShop),
      verifiedCustomerCount: Number(bundle.verifiedCustomerCount || 0) || 0
    })
    return true
  }

  /**
   * Select a bike shop for a customer and import its verified public parts list
   * (from a provided bundle, Firestore `shop_public/{shopId}`, or already-cached local verified parts).
   */
  async importPublicPartsForShop(shopId, bundle = null) {
    const cleanId = String(shopId || '').trim()
    if (!cleanId) {
      this.setSelectedShop('')
      return { imported: false, shopId: '', partCount: 0 }
    }

    let targetBundle = bundle && bundle.shopId === cleanId ? bundle : null
    if (!targetBundle) {
      targetBundle = await this.fetchPublicShopBundle(cleanId)
    }

    let imported = false
    if (targetBundle && targetBundle.signature && targetBundle.ownerPublicKey) {
      imported = await this.applyPublicShopBundleForCustomer(targetBundle)
      if (!imported) {
        this.setSelectedShop('')
        return { imported: false, shopId: cleanId, partCount: 0 }
      }
    }

    if (!imported) {
      this.setSelectedShop(cleanId)
      await this.verifyAllForSelectedShop()
    }

    const parts = this.getSelectablePartsForRole(cleanId)
    if (parts.length === 0) {
      this.setSelectedShop('')
      return { imported: false, shopId: cleanId, partCount: 0 }
    }
    return { imported, shopId: cleanId, partCount: parts.length }
  }

  getCustomerLocation() {
    const loc = (this.state && this.state.customerLocation) || {}
    return {
      geohash: normalizeGeohash(loc.geohash || '', 8),
      autoUpdateOnVisit: Boolean(loc.autoUpdateOnVisit),
      autoDownloadNearby: Boolean(loc.autoDownloadNearby),
      radiusKm: Number(loc.radiusKm) > 0 ? Number(loc.radiusKm) : 15,
      updatedAt: typeof loc.updatedAt === 'number' ? loc.updatedAt : 0
    }
  }

  setCustomerLocation(updates = {}) {
    if (!this.state) this.state = createInitialState()
    const curr = this.getCustomerLocation()
    const next = {
      geohash:
        updates.geohash !== undefined
          ? normalizeGeohash(updates.geohash, 8)
          : curr.geohash,
      autoUpdateOnVisit:
        updates.autoUpdateOnVisit !== undefined
          ? Boolean(updates.autoUpdateOnVisit)
          : curr.autoUpdateOnVisit,
      autoDownloadNearby:
        updates.autoDownloadNearby !== undefined
          ? Boolean(updates.autoDownloadNearby)
          : curr.autoDownloadNearby,
      radiusKm:
        updates.radiusKm !== undefined && Number(updates.radiusKm) > 0
          ? Number(updates.radiusKm)
          : curr.radiusKm,
      updatedAt:
        updates.geohash !== undefined && updates.geohash !== curr.geohash
          ? Date.now()
          : updates.updatedAt || curr.updatedAt || Date.now()
    }
    this.state.customerLocation = next
    this.saveState(true)
    this.emitChange('customer_location', next)
    return next
  }

  requestBrowserCustomerLocation() {
    return new Promise((resolve, reject) => {
      if (typeof navigator === 'undefined' || !navigator.geolocation) {
        reject(new Error('Browser geolocation is not available'))
        return
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          const gh = encodeGeohash(pos.coords.latitude, pos.coords.longitude, 8)
          resolve(this.setCustomerLocation({ geohash: gh, updatedAt: Date.now() }))
        },
        (err) => {
          reject(new Error(err?.message || 'Could not determine your location'))
        },
        { enableHighAccuracy: false, timeout: 8000, maximumAge: 60000 }
      )
    })
  }

  findLocalBikeShops(publicShops = [], options = {}) {
    const loc = this.getCustomerLocation()
    const originGh = normalizeGeohash(options.geohash || loc.geohash || '', 8)
    const radiusKm = Number(options.radiusKm) > 0 ? Number(options.radiusKm) : loc.radiusKm
    if (!originGh) return []
    return (publicShops || [])
      .map((shop) => {
        if (!shop || !shop.geohash) return null
        const dist = getDistanceBetweenGeohashesKm(originGh, shop.geohash)
        if (!Number.isFinite(dist) || dist > radiusKm) return null
        return { ...shop, distanceKm: Math.round(dist * 10) / 10 }
      })
      .filter(Boolean)
      .sort((a, b) => a.distanceKm - b.distanceKm)
  }

  async downloadLocalShopsPublicContent(publicShops = [], options = {}) {
    const nearby = this.findLocalBikeShops(publicShops, options)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.shopPages)) this.state.shopPages = []
    if (!Array.isArray(this.state.parts)) this.state.parts = []
    if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()

    const downloadedShops = []
    const rejectedShops = []
    let pagesCount = 0
    let partsCount = 0

    for (const bundle of nearby) {
      const res = await this.verifyPublicShopShareBundle(bundle, bundle.ownerPublicKey)
      if (!res.valid) {
        rejectedShops.push(bundle.shopId)
        continue
      }
      downloadedShops.push({
        shopId: bundle.shopId,
        shopName: bundle.shopName,
        geohash: bundle.geohash,
        distanceKm: bundle.distanceKm
      })
      res.pages.forEach((sp) => {
        const key = `page|${sp.id}|${sp.updatedAt || 0}|${sp.signature || ''}|${bundle.ownerPublicKey}`
        this._verifiedShopItemCache.set(key, 'valid')
        const idx = this.state.shopPages.findIndex((p) => p && p.id === sp.id)
        if (idx >= 0) this.state.shopPages[idx] = sp
        else this.state.shopPages.push(sp)
        pagesCount += 1
      })
      res.publicParts.forEach((p) => {
        const key = `part|${p.id}|${p.updatedAt || 0}|${p.signature || ''}|${bundle.ownerPublicKey}`
        this._verifiedShopItemCache.set(key, 'valid')
        const idx = this.state.parts.findIndex((existing) => existing && existing.id === p.id)
        if (idx >= 0) this.state.parts[idx] = p
        else this.state.parts.push(p)
        partsCount += 1
      })
    }

    if (downloadedShops.length > 0) {
      this.saveState(true)
      this.emitChange('local_shops_downloaded', {
        shops: downloadedShops,
        pagesCount,
        partsCount
      })
    }

    return { downloadedShops, rejectedShops, pagesCount, partsCount }
  }

  /**
   * List bike shops currently cached locally on this device (parts, pages, and/or offline
   * `shop_public` directory entries). Excludes the user's own workshop when role === 'shop'
   * so workshop owners cannot accidentally wipe their own catalogue/pages.
   */
  getCachedShops(idbPublicShops = []) {
    const ownShopId = this.state?.role === 'shop' ? this.getActiveShopId() : ''
    const selectedShopId = this.getSelectedShopId()
    const selectedInfo = this.getSelectedShopInfo()
    const byId = new Map()

    const ensureEntry = (shopId) => {
      const id = String(shopId || '').trim()
      if (!id || (ownShopId && id === ownShopId)) return null
      if (!byId.has(id)) {
        byId.set(id, {
          shopId: id,
          shopName: id,
          geohash: '',
          openingHours: '',
          phone: '',
          publicKey: '',
          verifiedShop: false,
          verifiedCustomerCount: 0,
          isSelected: id === selectedShopId,
          cachedPartsCount: 0,
          cachedPagesCount: 0,
          publicPartCount: 0,
          inOfflineDirectory: false,
          estimatedBytes: 0,
          updatedAt: 0,
          _bundle: null
        })
      }
      return byId.get(id)
    }

    ;(Array.isArray(idbPublicShops) ? idbPublicShops : []).forEach((b) => {
      if (!b || !b.shopId) return
      const entry = ensureEntry(b.shopId)
      if (!entry) return
      entry.inOfflineDirectory = true
      entry._bundle = b
      if (b.shopName) entry.shopName = String(b.shopName)
      if (b.geohash) entry.geohash = normalizeGeohash(b.geohash, 8)
      if (b.openingHours) entry.openingHours = String(b.openingHours)
      if (b.phone) entry.phone = String(b.phone)
      if (b.ownerPublicKey) entry.publicKey = String(b.ownerPublicKey)
      entry.verifiedCustomerCount = Math.max(
        entry.verifiedCustomerCount,
        Number(b.verifiedCustomerCount || 0) || 0
      )
      entry.verifiedShop =
        entry.verifiedShop || Boolean(b.verifiedShop) || entry.verifiedCustomerCount >= 3
      const bundleParts = Array.isArray(b.publicParts)
        ? b.publicParts.filter((p) => p && p.customerSelectable !== false)
        : []
      entry.publicPartCount = Math.max(entry.publicPartCount, bundleParts.length)
      if (typeof b.updatedAt === 'number' && b.updatedAt > entry.updatedAt) {
        entry.updatedAt = b.updatedAt
      }
      try {
        entry.estimatedBytes += JSON.stringify(b).length
      } catch {
        // ignore
      }
    })

    ;(this.state?.parts || []).forEach((p) => {
      if (!p || !p.shopId) return
      const entry = ensureEntry(p.shopId)
      if (!entry) return
      entry.cachedPartsCount += 1
      if (p.customerSelectable) {
        entry.publicPartCount = Math.max(entry.publicPartCount, entry.cachedPartsCount)
      }
      if (p.shopName && entry.shopName === entry.shopId) entry.shopName = String(p.shopName)
      if (p.ownerPublicKey && !entry.publicKey) entry.publicKey = String(p.ownerPublicKey)
      if (typeof p.updatedAt === 'number' && p.updatedAt > entry.updatedAt) {
        entry.updatedAt = p.updatedAt
      }
      try {
        entry.estimatedBytes += JSON.stringify(p).length
      } catch {
        // ignore
      }
    })

    ;(this.state?.shopPages || []).forEach((sp) => {
      if (!sp || !sp.shopId) return
      const entry = ensureEntry(sp.shopId)
      if (!entry) return
      entry.cachedPagesCount += 1
      if (sp.shopName && entry.shopName === entry.shopId) entry.shopName = String(sp.shopName)
      if (sp.geohash && !entry.geohash) entry.geohash = normalizeGeohash(sp.geohash, 8)
      if (sp.ownerPublicKey && !entry.publicKey) entry.publicKey = String(sp.ownerPublicKey)
      if (typeof sp.updatedAt === 'number' && sp.updatedAt > entry.updatedAt) {
        entry.updatedAt = sp.updatedAt
      }
      try {
        entry.estimatedBytes += JSON.stringify(sp).length
      } catch {
        // ignore
      }
    })

    if (selectedInfo && selectedInfo.shopId) {
      const entry = byId.get(selectedInfo.shopId)
      if (entry) {
        if (selectedInfo.shopName) entry.shopName = selectedInfo.shopName
        if (selectedInfo.openingHours && !entry.openingHours) {
          entry.openingHours = selectedInfo.openingHours
        }
        if (selectedInfo.geohash && !entry.geohash) entry.geohash = selectedInfo.geohash
        if (selectedInfo.verifiedShop) entry.verifiedShop = true
        entry.verifiedCustomerCount = Math.max(
          entry.verifiedCustomerCount,
          Number(selectedInfo.verifiedCustomerCount || 0) || 0
        )
      }
    }

    return Array.from(byId.values()).sort((a, b) => {
      if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1
      return String(a.shopName || a.shopId).localeCompare(String(b.shopName || b.shopId))
    })
  }

  /**
   * Remove a single cached external bike shop's local parts, pages, and offline IndexedDB cache.
   * Never removes the active Bike Shop Owner's own workshop data.
   */
  async removeCachedShop(shopId, simpleIdb = null) {
    const cleanId = String(shopId || '').trim()
    if (!cleanId) return { removed: false, removedPartsCount: 0, removedPagesCount: 0 }
    if (this.state?.role === 'shop' && cleanId === this.getActiveShopId()) {
      return { removed: false, removedPartsCount: 0, removedPagesCount: 0 }
    }
    if (!this.state) this.state = createInitialState()

    const prevParts = Array.isArray(this.state.parts) ? this.state.parts : []
    const prevPages = Array.isArray(this.state.shopPages) ? this.state.shopPages : []
    this.state.parts = prevParts.filter((p) => !p || p.shopId !== cleanId)
    this.state.shopPages = prevPages.filter((sp) => !sp || sp.shopId !== cleanId)
    const removedPartsCount = prevParts.length - this.state.parts.length
    const removedPagesCount = prevPages.length - this.state.shopPages.length

    if (this._verifiedShopItemCache) {
      this._verifiedShopItemCache.clear()
    }

    if (this.getSelectedShopId() === cleanId) {
      this.setSelectedShop('')
    } else {
      this.saveState(true)
    }

    let removedFromIdb = false
    if (simpleIdb && typeof simpleIdb.get === 'function' && typeof simpleIdb.set === 'function') {
      try {
        const cachedList = await simpleIdb.get('shop_public')
        if (Array.isArray(cachedList)) {
          const nextList = cachedList.filter((b) => b && b.shopId !== cleanId)
          removedFromIdb = nextList.length !== cachedList.length
          if (removedFromIdb) {
            await simpleIdb.set('shop_public', nextList)
          }
        }
      } catch {
        // ignore IDB error
      }
    }

    this.emitChange('cached_shops_changed', { shopId: cleanId, action: 'remove' })
    return {
      removed: removedPartsCount > 0 || removedPagesCount > 0 || removedFromIdb,
      removedPartsCount,
      removedPagesCount,
      removedFromIdb
    }
  }

  /**
   * Clear all cached external bike shops from local state and IndexedDB while preserving
   * the user's own workshop data when role === 'shop'.
   */
  async clearAllCachedShops(simpleIdb = null) {
    if (!this.state) this.state = createInitialState()
    const ownShopId = this.state.role === 'shop' ? this.getActiveShopId() : ''

    const prevParts = Array.isArray(this.state.parts) ? this.state.parts : []
    const prevPages = Array.isArray(this.state.shopPages) ? this.state.shopPages : []

    const cachedShopIds = new Set()
    prevParts.forEach((p) => {
      if (p && p.shopId && p.shopId !== ownShopId) cachedShopIds.add(p.shopId)
    })
    prevPages.forEach((sp) => {
      if (sp && sp.shopId && sp.shopId !== ownShopId) cachedShopIds.add(sp.shopId)
    })

    this.state.parts = ownShopId
      ? prevParts.filter((p) => p && p.shopId === ownShopId)
      : []
    this.state.shopPages = ownShopId
      ? prevPages.filter((sp) => sp && sp.shopId === ownShopId)
      : []
    const removedPartsCount = prevParts.length - this.state.parts.length
    const removedPagesCount = prevPages.length - this.state.shopPages.length

    if (this._verifiedShopItemCache) {
      this._verifiedShopItemCache.clear()
    }

    const curSelected = this.getSelectedShopId()
    if (curSelected && curSelected !== ownShopId) {
      this.setSelectedShop('')
    } else {
      this.saveState(true)
    }

    if (simpleIdb && typeof simpleIdb.get === 'function' && typeof simpleIdb.set === 'function') {
      try {
        const cachedList = await simpleIdb.get('shop_public')
        if (Array.isArray(cachedList)) {
          cachedList.forEach((b) => {
            if (b && b.shopId && b.shopId !== ownShopId) cachedShopIds.add(b.shopId)
          })
          const remaining = ownShopId
            ? cachedList.filter((b) => b && b.shopId === ownShopId)
            : []
          await simpleIdb.set('shop_public', remaining)
        }
      } catch {
        // ignore IDB error
      }
    }

    this.emitChange('cached_shops_changed', { action: 'clear_all' })
    return {
      removedShopsCount: cachedShopIds.size,
      removedPartsCount,
      removedPagesCount
    }
  }

  /**
   * Re-fetch and cryptographically verify a cached shop's latest public bundle from Firestore
   * and replace its cached local parts, pages, and offline IndexedDB record.
   */
  async refreshCachedShop(shopId, simpleIdb = null) {
    const cleanId = String(shopId || '').trim()
    if (!cleanId) return { refreshed: false, shopId: '', partsCount: 0, pagesCount: 0 }
    if (this.state?.role === 'shop' && cleanId === this.getActiveShopId()) {
      return { refreshed: false, shopId: cleanId, partsCount: 0, pagesCount: 0 }
    }

    const bundle = await this.fetchPublicShopBundle(cleanId)
    if (!bundle || !bundle.signature || !bundle.ownerPublicKey) {
      return { refreshed: false, shopId: cleanId, partsCount: 0, pagesCount: 0 }
    }

    const res = await this.verifyPublicShopShareBundle(bundle, bundle.ownerPublicKey)
    if (!res.valid) {
      return { refreshed: false, shopId: cleanId, partsCount: 0, pagesCount: 0, invalidSignature: true }
    }

    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) this.state.parts = []
    if (!Array.isArray(this.state.shopPages)) this.state.shopPages = []
    if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()

    // Replace stale cached parts & pages for this shop with freshly verified items
    this.state.parts = this.state.parts.filter((p) => !p || p.shopId !== cleanId)
    res.publicParts.forEach((p) => {
      const cacheKey = `part|${p.id}|${p.updatedAt || 0}|${p.signature || ''}|${bundle.ownerPublicKey}`
      this._verifiedShopItemCache.set(cacheKey, 'valid')
      this.state.parts.push(p)
    })

    this.state.shopPages = this.state.shopPages.filter((sp) => !sp || sp.shopId !== cleanId)
    res.pages.forEach((sp) => {
      const cacheKey = `page|${sp.id}|${sp.updatedAt || 0}|${sp.signature || ''}|${bundle.ownerPublicKey}`
      this._verifiedShopItemCache.set(cacheKey, 'valid')
      this.state.shopPages.push(sp)
    })

    if (this.getSelectedShopId() === cleanId) {
      this.setSelectedShop(cleanId, bundle.ownerPublicKey, res.pages, {
        shopId: cleanId,
        shopName: bundle.shopName || '',
        openingHours: bundle.openingHours || '',
        phone: bundle.phone || '',
        geohash: bundle.geohash || '',
        verifiedShop: Boolean(bundle.verifiedShop),
        verifiedCustomerCount: Number(bundle.verifiedCustomerCount || 0) || 0
      })
    } else {
      this.saveState(true)
    }

    if (simpleIdb && typeof simpleIdb.get === 'function' && typeof simpleIdb.set === 'function') {
      try {
        const cachedList = await simpleIdb.get('shop_public')
        const nextList = Array.isArray(cachedList)
          ? cachedList.filter((b) => b && b.shopId !== cleanId)
          : []
        nextList.push(bundle)
        await simpleIdb.set('shop_public', nextList)
      } catch {
        // ignore IDB error
      }
    }

    this.emitChange('cached_shops_changed', { shopId: cleanId, action: 'refresh' })
    return {
      refreshed: true,
      shopId: cleanId,
      shopName: bundle.shopName || cleanId,
      partsCount: res.publicParts.length,
      pagesCount: res.pages.length
    }
  }

  async verifyShopPart(part, expectedPublicKey) {
    const pk = String(expectedPublicKey || '').trim()
    if (!pk || !part || !part.signature || !part.ownerPublicKey) return false
    if (part.ownerPublicKey !== pk) return false
    try {
      return await CryptoKeys.verifySignature(pk, part.signature, this.getPartSignaturePayload(part))
    } catch {
      return false
    }
  }

  async verifyShopPage(page, expectedPublicKey) {
    const pk = String(expectedPublicKey || '').trim()
    if (!pk || !page || !page.signature || !page.ownerPublicKey) return false
    if (page.ownerPublicKey !== pk) return false
    try {
      return await CryptoKeys.verifySignature(pk, page.signature, this.getShopPageSignaturePayload(page))
    } catch {
      return false
    }
  }

  _checkOrQueueShopItemVerification(kind, item, expectedPublicKey) {
    const pk = String(expectedPublicKey || '').trim()
    if (!pk) return true
    if (!item || !item.id || !item.signature || item.ownerPublicKey !== pk) return false
    if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()
    const cacheKey = `${kind}|${item.id}|${item.updatedAt || 0}|${item.signature}|${pk}`
    const cached = this._verifiedShopItemCache.get(cacheKey)
    if (cached === 'valid') return true
    if (cached === 'invalid' || cached === 'pending') return false

    this._verifiedShopItemCache.set(cacheKey, 'pending')
    const verifyPromise =
      kind === 'part' ? this.verifyShopPart(item, pk) : this.verifyShopPage(item, pk)
    verifyPromise
      .then((isValid) => {
        this._verifiedShopItemCache.set(cacheKey, isValid ? 'valid' : 'invalid')
        if (isValid) {
          this.emitChange('shop_verification', { kind, id: item.id })
        }
      })
      .catch(() => {
        this._verifiedShopItemCache.set(cacheKey, 'invalid')
      })
    return false
  }

  async verifyAllForSelectedShop(extraPages = []) {
    const shopId = this.getSelectedShopId()
    const pk = this.getSelectedShopPublicKey()
    const validPages = []
    const invalidPages = []
    const validParts = []
    const invalidParts = []

    const pages = shopId ? this.getShopPages(shopId, extraPages) : []
    for (const sp of pages) {
      const ok = pk ? await this.verifyShopPage(sp, pk) : true
      if (pk) {
        if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()
        const key = `page|${sp.id}|${sp.updatedAt || 0}|${sp.signature || ''}|${pk}`
        this._verifiedShopItemCache.set(key, ok ? 'valid' : 'invalid')
      }
      if (ok) validPages.push(sp)
      else invalidPages.push(sp)
    }

    const parts = (this.state?.parts || []).filter(
      (p) => p && Boolean(p.customerSelectable) && (!shopId || p.shopId === shopId)
    )
    for (const p of parts) {
      const ok = pk ? await this.verifyShopPart(p, pk) : true
      if (pk) {
        if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()
        const key = `part|${p.id}|${p.updatedAt || 0}|${p.signature || ''}|${pk}`
        this._verifiedShopItemCache.set(key, ok ? 'valid' : 'invalid')
      }
      if (ok) validParts.push(p)
      else invalidParts.push(p)
    }

    this.emitChange('shop_verification', { shopId })
    return { validPages, invalidPages, validParts, invalidParts }
  }

  getSelectablePartsForRole(shopIdOverride = '') {
    if (!this.state || !Array.isArray(this.state.parts)) return []
    if (this.state.role === 'customer') {
      const targetShopId = String(shopIdOverride || this.getSelectedShopId() || '').trim()
      if (!targetShopId) return []
      const selectedPk = this.getSelectedShopPublicKey()
      return this.state.parts.filter((p) => {
        if (!p || !p.customerSelectable) return false
        if (p.shopId !== targetShopId) return false
        if (selectedPk) {
          return this._checkOrQueueShopItemVerification('part', p, selectedPk)
        }
        return true
      })
    }
    return this.getPartsCatalogue(shopIdOverride)
  }

  togglePartCustomerSelectable(partId) {
    if (!partId || !this.state || !Array.isArray(this.state.parts)) return Promise.resolve(null)
    const part = this.state.parts.find((p) => p && p.id === partId)
    if (!part) return Promise.resolve(null)
    return this.savePart({
      ...part,
      signature: '',
      customerSelectable: !part.customerSelectable
    })
  }

  seedDefaultPartsForShop(shopIdOverride) {
    if (!shopIdOverride && this.state?.role === 'customer') return []
    const targetShopId = shopIdOverride || this.getActiveShopId()
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) this.state.parts = []
    const existingForShop = this.getPartsCatalogue(targetShopId)
    if (existingForShop.length > 0) return existingForShop

    const seeded = DEFAULT_PARTS_CATALOGUE.map((p) =>
      this._serializePart({
        ...p,
        id: `${targetShopId}_${p.id}`,
        shopId: targetShopId,
        ownerPublicKey: this.CLIENT_ID || ''
      })
    )
    this.state.parts.push(...seeded)
    this.saveState()
    return seeded
  }

  getPart(partId, shopIdOverride) {
    const inShop = this.getPartsCatalogue(shopIdOverride).find((p) => p.id === partId)
    if (inShop) return inShop
    return (this.state?.parts || []).find((p) => p && p.id === partId) || null
  }

  savePart(partData) {
    if (!partData) return Promise.resolve(null)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) {
      this.state.parts = []
    }

    const shopId = partData.shopId || this.getActiveShopId()
    const id =
      partData.id ||
      'part_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6)
    const itemPrice = Number(partData.itemPrice ?? 0)
    const labourPrice = Number(partData.labourPrice ?? 0)
    const serialized = this._serializePart({
      ...partData,
      id,
      shopId,
      ownerPublicKey: partData.ownerPublicKey || '',
      signature: partData.signature || '',
      itemPrice,
      labourPrice,
      price:
        partData.price !== undefined && partData.itemPrice === undefined
          ? Number(partData.price)
          : itemPrice + labourPrice,
      updatedAt: Date.now()
    })

    const upsertInState = (partToStore) => {
      const existingIdx = this.state.parts.findIndex(
        (p) => p.id === partToStore.id && p.shopId === partToStore.shopId
      )
      if (existingIdx >= 0) {
        this.state.parts[existingIdx] = partToStore
      } else {
        const byIdIdx = this.state.parts.findIndex((p) => p.id === partToStore.id)
        if (byIdIdx >= 0 && this.state.parts[byIdIdx].shopId === partToStore.shopId) {
          this.state.parts[byIdIdx] = partToStore
        } else {
          this.state.parts.push(partToStore)
        }
      }
    }

    // Persist immediately for instant local-first UI responsiveness
    upsertInState(serialized)
    if (this.state.role !== 'customer') {
      if (!this.state.privateParts || typeof this.state.privateParts !== 'object') {
        this.state.privateParts = {}
      }
      const existingPriv = this.state.privateParts[serialized.id] || {}
      const priv = this._serializePrivatePart(
        {
          ...existingPriv,
          ...partData,
          cost: serialized.cost,
          supplierId: serialized.supplierId ?? existingPriv.supplierId ?? '',
          supplierPartNo: serialized.supplierPartNo ?? existingPriv.supplierPartNo ?? '',
          lastOrder: serialized.lastOrder ?? existingPriv.lastOrder ?? '',
          orderedBy: serialized.orderedBy ?? existingPriv.orderedBy ?? '',
          barcode: serialized.barcode ?? existingPriv.barcode ?? '',
          internalNotes: serialized.internalNotes ?? existingPriv.internalNotes ?? '',
          updatedAt: serialized.updatedAt
        },
        serialized.id,
        serialized.shopId
      )
      if (priv) {
        this.state.privateParts[serialized.id] = priv
      }
    }
    this.recordUpdateEvent({
      type: 'part_upsert',
      partId: serialized.id,
      shopId: serialized.shopId,
      partData: serialized
    })
    this.saveState()

    const writeToDriver = (partToStore) => {
      const driver = this.getDriver()
      if (driver && typeof driver.savePart === 'function') {
        return driver
          .savePart(partToStore)
          .catch(() => {})
          .then(() => partToStore)
      }
      return Promise.resolve(partToStore)
    }

    if (!partData._preserveSignature) {
      const stateRef = this.state
      return CryptoKeys.getOrCreateUserKeyPair()
        .then((kp) => {
          const withKey = { ...serialized, ownerPublicKey: kp.publicKeyBase64 }
          return CryptoKeys.signPayload(kp.privateKey, this.getPartSignaturePayload(withKey)).then(
            (sig) => {
              const signed = { ...withKey, signature: sig }
              if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()
              const cacheKey = `part|${signed.id}|${signed.updatedAt}|${signed.signature}|${kp.publicKeyBase64}`
              this._verifiedShopItemCache.set(cacheKey, 'valid')
              // Only update if state wasn't reset and this exact version is still present
              if (this.state === stateRef && Array.isArray(this.state.parts)) {
                const idx = this.state.parts.findIndex(
                  (p) => p && p.id === signed.id && p.updatedAt === signed.updatedAt
                )
                if (idx >= 0) {
                  this.state.parts[idx] = signed
                  // Also attach signature to the matching updateLog event so merge replay never strips it
                  if (Array.isArray(this.state.updateLog)) {
                    for (let i = this.state.updateLog.length - 1; i >= 0; i--) {
                      const evt = this.state.updateLog[i]
                      if (
                        evt &&
                        evt.type === 'part_upsert' &&
                        evt.partId === signed.id &&
                        evt.partData &&
                        evt.partData.updatedAt === signed.updatedAt
                      ) {
                        evt.partData = signed
                        break
                      }
                    }
                  }
                  this.saveState()
                }
              }
              return writeToDriver(signed)
            }
          )
        })
        .catch(() => writeToDriver(serialized))
    }

    return writeToDriver(serialized)
  }

  /**
   * Parse RFC-4180 CSV text into an array of row arrays, supporting quoted fields,
   * embedded commas, newlines inside quotes, and escaped double quotes ("").
   */
  parseCsvRows(csvText) {
    if (!csvText || typeof csvText !== 'string') return []
    const text = csvText.replace(/^\uFEFF/, '')
    const rows = []
    let row = []
    let field = ''
    let inQuotes = false

    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"'
            i++
          } else {
            inQuotes = false
          }
        } else {
          field += ch
        }
      } else if (ch === '"') {
        inQuotes = true
      } else if (ch === ',') {
        row.push(field)
        field = ''
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++
        row.push(field)
        rows.push(row)
        row = []
        field = ''
      } else {
        field += ch
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field)
      rows.push(row)
    }

    return rows.filter((r) => r.some((cell) => String(cell).trim() !== ''))
  }

  /**
   * Import parts/services from a CSV string matching columns like:
   * Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode
   */
  getPartsCsvTemplate() {
    return (
      [
        'Id',
        'Category',
        'Make',
        'Model',
        'Cost',
        'Item Price',
        'Labour Price',
        'Job Description',
        'Weight',
        'Supplier_ID',
        'Supplier Part No',
        'Last Order',
        'Ordered by',
        'Barcode',
        'Visible to Customer'
      ].join(',') + '\n'
    )
  }

  importPartsFromCsv(csvText, shopIdOverride) {
    const rows = this.parseCsvRows(csvText)
    if (rows.length < 2) {
      return { importedCount: 0, updatedCount: 0, skippedCount: 0, parts: [] }
    }

    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) this.state.parts = []

    const shopId = shopIdOverride || this.getActiveShopId()
    const normalizeHeader = (h) => String(h || '').trim().toLowerCase().replace(/[\s_]+/g, '')
    const headers = rows[0].map(normalizeHeader)
    const idxOf = (...names) => {
      for (const n of names) {
        const idx = headers.indexOf(n)
        if (idx >= 0) return idx
      }
      return -1
    }

    const col = {
      id: idxOf('id'),
      category: idxOf('category'),
      make: idxOf('make'),
      model: idxOf('model', 'title', 'name'),
      cost: idxOf('cost'),
      itemPrice: idxOf('itemprice', 'price'),
      labourPrice: idxOf('labourprice', 'laborprice', 'labour'),
      jobDescription: idxOf('jobdescription', 'description', 'content'),
      weight: idxOf('weight'),
      supplierId: idxOf('supplierid', 'supplier'),
      supplierPartNo: idxOf('supplierpartno', 'partno'),
      lastOrder: idxOf('lastorder'),
      orderedBy: idxOf('orderedby'),
      barcode: idxOf('barcode'),
      customerSelectable: idxOf(
        'visibletocustomer',
        'customermenu',
        'customerselectable',
        'customervisible',
        'public'
      )
    }

    const safeBool = (val) => {
      const s = String(val || '').trim().toLowerCase()
      return s === 'true' || s === 'yes' || s === '1' || s === 'y'
    }

    const safeNum = (val) => {
      if (val === undefined || val === null || String(val).trim() === '') return 0
      const n = Number(String(val).trim())
      return Number.isFinite(n) ? n : 0
    }
    const cell = (r, index) => (index >= 0 && index < r.length ? String(r[index] || '').trim() : '')

    let importedCount = 0
    let updatedCount = 0
    let skippedCount = 0
    let convertedHtmlCount = 0
    let customerMenuCount = 0
    const importedParts = []

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]
      const rawId = cell(r, col.id)
      const category = cell(r, col.category)
      const rawMake = cell(r, col.make)
      const rawModel = cell(r, col.model)
      const cost = safeNum(cell(r, col.cost))
      const itemPrice = safeNum(cell(r, col.itemPrice))
      const labourPrice = safeNum(cell(r, col.labourPrice))
      const jobDescription = cell(r, col.jobDescription)

      // Skip empty/metadata placeholder rows (no make/model and no category/price)
      if (!rawMake && !rawModel && (!category || (cost === 0 && itemPrice === 0 && labourPrice === 0))) {
        skippedCount++
        continue
      }

      const title = rawModel || rawMake || category
      const make = rawModel ? rawMake : ''
      const id =
        rawId ||
        'part_' + Date.now().toString(36) + '_' + i + '_' + Math.random().toString(36).substring(2, 5)

      const rawVisCell = cell(r, col.customerSelectable)
      const hasHtmlDesc = /<[a-z][\s\S]*>/i.test(jobDescription)
      const markdownDesc = hasHtmlDesc ? htmlToMarkdown(jobDescription) : jobDescription
      if (hasHtmlDesc) convertedHtmlCount++
      const csvCustomerSelectable =
        rawVisCell !== '' ? safeBool(rawVisCell) : hasHtmlDesc
      if (csvCustomerSelectable) customerMenuCount++

      const serialized = this._serializePart({
        id,
        shopId,
        ownerPublicKey: this.CLIENT_ID || '',
        title,
        displayName: title,
        category: category || 'General',
        make,
        model: rawModel,
        cost,
        itemPrice,
        labourPrice,
        price: itemPrice + labourPrice,
        jobDescription: markdownDesc,
        customerSelectable: csvCustomerSelectable,
        weight: cell(r, col.weight),
        supplierId: cell(r, col.supplierId),
        supplierPartNo: cell(r, col.supplierPartNo),
        lastOrder: cell(r, col.lastOrder),
        orderedBy: cell(r, col.orderedBy),
        barcode: cell(r, col.barcode),
        updatedAt: Date.now()
      })

      const existingIdx = this.state.parts.findIndex((p) => p.id === id && p.shopId === shopId)
      if (existingIdx >= 0) {
        this.state.parts[existingIdx] = serialized
        updatedCount++
      } else {
        this.state.parts.push(serialized)
        importedCount++
      }
      if (!this.state.privateParts || typeof this.state.privateParts !== 'object') {
        this.state.privateParts = {}
      }
      const priv = this._serializePrivatePart(serialized, serialized.id, shopId)
      if (priv) {
        this.state.privateParts[serialized.id] = priv
      }
      importedParts.push(serialized)
    }

    if (importedCount > 0 || updatedCount > 0) {
      this.saveState()
      // Asynchronously ECDSA-sign imported parts with the shop owner's keypair so they verify
      // immediately both locally and when published to the public Customer Menu
      CryptoKeys.getOrCreateUserKeyPair()
        .then(async (kp) => {
          if (!kp || !kp.privateKey || !kp.publicKeyBase64) return
          let signedAny = false
          for (const part of importedParts) {
            const target = (this.state.parts || []).find(
              (x) => x && x.id === part.id && x.shopId === part.shopId
            )
            if (!target) continue
            const sig = await CryptoKeys.signPayload(
              kp.privateKey,
              this.getPartSignaturePayload(target)
            )
            target.ownerPublicKey = kp.publicKeyBase64
            target.signature = sig
            signedAny = true
          }
          if (signedAny) {
            this.saveState(true)
          }
        })
        .catch(() => {})
    }

    return {
      importedCount,
      updatedCount,
      skippedCount,
      convertedHtmlCount,
      customerMenuCount,
      parts: importedParts
    }
  }

  deletePart(partId) {
    if (!partId || !this.state) return
    this.state.parts = (this.state.parts || []).filter((p) => p.id !== partId)
    if (this.state.privateParts && typeof this.state.privateParts === 'object') {
      delete this.state.privateParts[partId]
    }
    if (!Array.isArray(this.state.deletedPartIds)) this.state.deletedPartIds = []
    if (!this.state.deletedPartIds.includes(partId)) {
      this.state.deletedPartIds.push(partId)
    }
    this.recordUpdateEvent({
      type: 'part_delete',
      partId
    })
    this.saveState()
  }

  _serializeShopPage(page = {}) {
    if (!page || typeof page !== 'object') return null
    const id =
      page.id ||
      'sp_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    const rawUrl = String(page.url || '/').trim() || '/'
    const normalizedUrl = rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`
    return {
      id,
      shopId: String(page.shopId || this.getActiveShopId() || '').trim(),
      shopName: String(
        page.shopName ||
          this.state?.profile?.shopName ||
          this.state?.profile?.displayName ||
          'Bike Shop'
      ).trim(),
      geohash: normalizeGeohash(page.geohash || this.state?.profile?.geohash || '', 8),
      url: normalizedUrl,
      title: String(page.title || '').trim(),
      content: String(page.content || ''),
      contentFormat: page.contentFormat === 'html' ? 'html' : 'markdown',
      image: String(page.image || '').trim(),
      image512: String(page.image512 || '').trim(),
      imageThumb: String(page.imageThumb || '').trim(),
      tag: String(page.tag || '').trim(),
      Weight: Number.isFinite(Number(page.Weight)) ? Number(page.Weight) : 10,
      published: page.published !== false,
      ...(page.sourcePageId ? { sourcePageId: String(page.sourcePageId).trim() } : {}),
      ownerPublicKey: String(page.ownerPublicKey || '').trim(),
      signature: String(page.signature || '').trim(),
      updatedAt: typeof page.updatedAt === 'number' ? page.updatedAt : Date.now()
    }
  }

  getShopPages(shopId = null, extraPages = [], options = {}) {
    const includeUnpublished = Boolean(options && options.includeUnpublished)
    const localPages = Array.isArray(this.state?.shopPages) ? this.state.shopPages : []
    const deletedSet = new Set(this.state?.deletedShopPageIds || [])
    const byId = new Map()
    ;(extraPages || []).forEach((p) => {
      if (!p || !p.id || p.published === false || deletedSet.has(p.id)) return
      const existing = byId.get(p.id)
      if (!existing || (p.updatedAt || 0) >= (existing.updatedAt || 0)) {
        byId.set(p.id, p)
      }
    })
    localPages.forEach((p) => {
      if (!p || !p.id || deletedSet.has(p.id)) return
      if (!includeUnpublished && p.published === false) return
      const existing = byId.get(p.id)
      if (!existing || (p.updatedAt || 0) >= (existing.updatedAt || 0)) {
        byId.set(p.id, p)
      }
    })
    const all = Array.from(byId.values())
    if (shopId === '*') return all
    const targetShopId = shopId !== null ? String(shopId || '').trim() : this.getActiveShopId()
    if (!targetShopId) return []
    return all
      .filter((p) => p.shopId === targetShopId)
      .sort((a, b) => (Number(a.Weight) || 0) - (Number(b.Weight) || 0))
  }

  getVerifiedShopPages(shopId = null, extraPages = []) {
    const pages = this.getShopPages(shopId, extraPages)
    const selectedPk = this.getSelectedShopPublicKey()
    if (!selectedPk) return pages
    return pages.filter((sp) => this._checkOrQueueShopItemVerification('page', sp, selectedPk))
  }

  getAvailableShops(extraPages = []) {
    const shopMap = new Map()
    const publicPartIdsByShop = new Map()
    const addShop = (shopId, shopName, geohash = '', pageDelta = 0, publicKey = '') => {
      const id = String(shopId || '').trim()
      if (!id) return
      const existing = shopMap.get(id)
      const label = String(shopName || '').trim() || existing?.shopName || id
      const geo = normalizeGeohash(geohash || '', 8) || existing?.geohash || ''
      const pk = String(publicKey || '').trim() || existing?.publicKey || ''
      shopMap.set(id, {
        shopId: id,
        shopName: label,
        geohash: geo,
        publicKey: pk,
        pageCount: (existing?.pageCount || 0) + pageDelta,
        publicPartCount: existing?.publicPartCount || 0
      })
    }

    const allPages = this.getShopPages('*', extraPages)
    allPages.forEach((p) => {
      addShop(p.shopId, p.shopName, p.geohash, 1, p.ownerPublicKey || '')
    })

    ;(this.state?.parts || []).forEach((p) => {
      if (!p || !p.shopId) return
      if (p.ownerPublicKey || p.customerSelectable) {
        addShop(p.shopId, p.shopName || '', '', 0, p.ownerPublicKey || '')
      }
      if (p.customerSelectable) {
        const sid = String(p.shopId).trim()
        if (!publicPartIdsByShop.has(sid)) publicPartIdsByShop.set(sid, new Set())
        publicPartIdsByShop.get(sid).add(p.id || p.title || String(publicPartIdsByShop.get(sid).size))
      }
    })

    if (this.state?.role === 'shop' && this.state?.profile?.shopId) {
      addShop(
        this.state.profile.shopId,
        this.state.profile.shopName || this.state.profile.displayName || 'My Bike Shop',
        this.state.profile.geohash || '',
        0,
        CryptoKeys._cachedKeyPair?.publicKeyBase64 || ''
      )
    }

    const jobsForShop = this.state?.jobs || []
    jobsForShop.forEach((h) => {
      if (h && h.shopId) {
        addShop(h.shopId, h.shopName || h.shopId, '', 0, h.ownerPublicKey || '')
      }
    })

    return Array.from(shopMap.values())
      .map((s) => ({
        ...s,
        publicPartCount: publicPartIdsByShop.get(s.shopId)?.size || s.publicPartCount || 0
      }))
      .sort((a, b) => a.shopName.localeCompare(b.shopName))
  }

  setSelectedShop(shopId, publicKey = '', extraPages = [], shopMeta = null) {
    if (!this.state) this.state = createInitialState()
    const prevSelectedId = String(this.state.selectedShopId || '').trim()
    const cleanId = String(shopId || '').trim()
    this.state.selectedShopId = cleanId
    const found = cleanId
      ? this.getAvailableShops(extraPages).find((s) => s.shopId === cleanId)
      : null
    let resolvedPk = String(publicKey || '').trim()
    if (!resolvedPk && found && found.publicKey) {
      resolvedPk = found.publicKey
    }
    const isDefaultBikefixId =
      cleanId === DEFAULT_SHOP_ID || cleanId.toLowerCase() === DEFAULT_SHOP_NAME
    if (isDefaultBikefixId && !resolvedPk && !this.isLocalTestOrEmulatorEnv()) {
      resolvedPk = DEFAULT_SHOP_PUBLIC_KEY
    }
    this.state.selectedShopPublicKey = cleanId ? resolvedPk : ''
    if (!cleanId) {
      this.state.selectedShopInfo = null
      if (prevSelectedId) {
        this.state.defaultShopDismissed = true
      }
    } else {
      const prevInfo =
        this.state.selectedShopInfo && this.state.selectedShopInfo.shopId === cleanId
          ? this.state.selectedShopInfo
          : null
      const meta = shopMeta && typeof shopMeta === 'object' ? shopMeta : {}
      const resolvedName =
        String(meta.shopName || '').trim() ||
        (found?.shopName && found.shopName !== cleanId ? found.shopName : '') ||
        String(prevInfo?.shopName || '').trim() ||
        (isDefaultBikefixId ? DEFAULT_SHOP_NAME : '') ||
        found?.shopName ||
        cleanId
      const resolvedVerifiedCount =
        meta.verifiedCustomerCount !== undefined
          ? Number(meta.verifiedCustomerCount) || 0
          : Number(prevInfo?.verifiedCustomerCount) || 0
      const resolvedVerifiedShop =
        meta.verifiedShop !== undefined
          ? Boolean(meta.verifiedShop)
          : Boolean(prevInfo?.verifiedShop) || resolvedVerifiedCount >= 3
      this.state.selectedShopInfo = {
        shopId: cleanId,
        shopName: resolvedName,
        openingHours:
          String(meta.openingHours || '').trim() || String(prevInfo?.openingHours || '').trim(),
        phone: String(meta.phone || '').trim() || String(prevInfo?.phone || '').trim(),
        geohash:
          normalizeGeohash(meta.geohash || '', 8) ||
          normalizeGeohash(found?.geohash || '', 8) ||
          normalizeGeohash(prevInfo?.geohash || '', 8),
        verifiedShop: resolvedVerifiedShop,
        verifiedCustomerCount: resolvedVerifiedCount
      }
    }
    this.saveState(true)
    this.emitChange('selected_shop', {
      shopId: this.state.selectedShopId,
      publicKey: this.state.selectedShopPublicKey,
      shopInfo: this.state.selectedShopInfo
    })
    return this.state.selectedShopId
  }

  isLocalTestOrEmulatorEnv() {
    if (typeof import.meta !== 'undefined' && import.meta.env && import.meta.env.MODE === 'test') {
      return true
    }
    if (typeof window !== 'undefined') {
      if (window.__VITEST__) return true
      try {
        if (
          window.location &&
          new URLSearchParams(window.location.search || '').get('emulator') === '1'
        ) {
          return true
        }
      } catch {
        // ignore
      }
    }
    return false
  }

  isDefaultShopDismissed() {
    return Boolean(this.state?.defaultShopDismissed)
  }

  /**
   * Locate the default 'bikefix' public shop bundle.
   * Always matches the pinned DEFAULT_SHOP_PUBLIC_KEY first (cryptographic identity).
   * In local emulator / Vitest environments only, falls back to matching shop_bikefix
   * so ephemeral-key tests can exercise the default-shop transition.
   */
  findDefaultBikefixBundle(
    publicShops = [],
    expectedPubKey = DEFAULT_SHOP_PUBLIC_KEY,
    allowUnpinnedFallback = this.isLocalTestOrEmulatorEnv()
  ) {
    const list = Array.isArray(publicShops) ? publicShops : []
    const pinnedKey = String(expectedPubKey || '').trim()
    if (pinnedKey) {
      const pinnedMatch = list.find(
        (b) => b && typeof b === 'object' && String(b.ownerPublicKey || '').trim() === pinnedKey
      )
      if (pinnedMatch) return pinnedMatch
    }
    if (!allowUnpinnedFallback) return null
    return (
      list.find(
        (b) =>
          b &&
          typeof b === 'object' &&
          (b.shopId === DEFAULT_SHOP_ID ||
            String(b.shopId || '').trim().toLowerCase() === DEFAULT_SHOP_NAME)
      ) || null
    )
  }

  /**
   * Automatically select the pinned default 'bikefix' shop for visitors and customers
   * when no shop is currently selected and the user has not dismissed it.
   * Requires a cryptographically valid bundle signed by DEFAULT_SHOP_PUBLIC_KEY
   * with at least 1 verified Customer Menu item.
   */
  async maybeAutoSelectDefaultShop(publicShops = [], expectedPubKey = DEFAULT_SHOP_PUBLIC_KEY) {
    if (!this.state) this.loadState()
    if (this.getSelectedShopId()) return false
    if (this.isDefaultShopDismissed()) return false
    const role = this.state?.role
    if (role === 'shop' || role === 'mechanic' || role === 'receptionist') return false

    const bundle = this.findDefaultBikefixBundle(publicShops, expectedPubKey, false)
    if (!bundle || !this.hasCustomerMenu(bundle)) return false
    return this.applyPublicShopBundleForCustomer(bundle)
  }

  getSelectedShopId() {
    return String(this.state?.selectedShopId || '').trim()
  }

  getSelectedShopPublicKey() {
    return String(this.state?.selectedShopPublicKey || '').trim()
  }

  getSelectedShopInfo() {
    const shopId = this.getSelectedShopId()
    if (!shopId) return null
    const stored =
      this.state?.selectedShopInfo && this.state.selectedShopInfo.shopId === shopId
        ? this.state.selectedShopInfo
        : null
    const found = this.getAvailableShops().find((s) => s.shopId === shopId) || null
    const shopName =
      String(stored?.shopName || '').trim() ||
      String(found?.shopName || '').trim() ||
      shopId
    const verifiedCustomerCount = Number(stored?.verifiedCustomerCount || 0) || 0
    return {
      shopId,
      shopName,
      openingHours: String(stored?.openingHours || '').trim(),
      phone: String(stored?.phone || '').trim(),
      geohash: normalizeGeohash(stored?.geohash || found?.geohash || '', 8),
      publicKey: this.getSelectedShopPublicKey(),
      verifiedShop: Boolean(stored?.verifiedShop) || verifiedCustomerCount >= 3,
      verifiedCustomerCount
    }
  }

  async _publishShopPageToFirestore(page) {
    if (!page || !page.id) return
    try {
      const db = await this.SyncTargets.Firestore.init()
      if (!db) return
      let docToWrite = page
      if (!page.signature || !page.ownerPublicKey) {
        const kp = await CryptoKeys.getOrCreateUserKeyPair()
        const withKey = { ...page, ownerPublicKey: kp.publicKeyBase64 }
        const signature = await CryptoKeys.signPayload(
          kp.privateKey,
          this.getShopPageSignaturePayload(withKey)
        )
        docToWrite = { ...withKey, signature }
      }
      await db.collection('shop_pages').doc(page.id).set(docToWrite, { merge: true })
    } catch {
      // Offline or Firestore unavailable — local copy is already persisted
    }
  }

  saveShopPage(pageData = {}) {
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.shopPages)) this.state.shopPages = []

    const shopId = pageData.shopId || this.getActiveShopId()
    const shopName =
      pageData.shopName ||
      this.state.profile?.shopName ||
      this.state.profile?.displayName ||
      'Bike Shop'
    const serialized = this._serializeShopPage({
      ...pageData,
      shopId,
      shopName,
      geohash: pageData.geohash || this.state.profile?.geohash || '',
      updatedAt: Date.now()
    })
    if (!serialized) return Promise.resolve(null)

    const persistShopPage = (pageToStore) => {
      if (Array.isArray(this.state.deletedShopPageIds)) {
        this.state.deletedShopPageIds = this.state.deletedShopPageIds.filter(
          (id) => id !== pageToStore.id
        )
      }

      const idx = this.state.shopPages.findIndex((p) => p.id === pageToStore.id)
      const prevPage = idx !== -1 ? this.state.shopPages[idx] : null
      if (idx !== -1) {
        this.state.shopPages[idx] = pageToStore
      } else {
        this.state.shopPages.push(pageToStore)
      }

      this.saveState(Boolean(pageData._skipRemoteSync))
      this.emitChange('shop_pages', { pageId: pageToStore.id })
      // Unpublished draft pages stay strictly in local state & the AES-256-GCM encrypted private blob.
      // Never write draft page content to plaintext Firestore.
      if (pageToStore.published !== false) {
        this._publishShopPageToFirestore(pageToStore)
      } else if (prevPage && prevPage.published !== false) {
        this._publishShopPageToFirestore({
          id: pageToStore.id,
          shopId: pageToStore.shopId,
          published: false,
          updatedAt: pageToStore.updatedAt
        })
      }
      return pageToStore
    }

    if (!pageData._preserveSignature) {
      return CryptoKeys.getOrCreateUserKeyPair()
        .then((kp) => {
          const withKey = { ...serialized, ownerPublicKey: kp.publicKeyBase64 }
          return CryptoKeys.signPayload(
            kp.privateKey,
            this.getShopPageSignaturePayload(withKey)
          ).then((sig) => {
            const signed = { ...withKey, signature: sig }
            if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()
            const cacheKey = `page|${signed.id}|${signed.updatedAt}|${signed.signature}|${kp.publicKeyBase64}`
            this._verifiedShopItemCache.set(cacheKey, 'valid')
            return persistShopPage(signed)
          })
        })
        .catch(() => persistShopPage(serialized))
    }

    return Promise.resolve(persistShopPage(serialized))
  }

  deleteShopPage(pageId) {
    if (!pageId || !this.state) return
    const existing = (this.state.shopPages || []).find((p) => p.id === pageId)
    this.state.shopPages = (this.state.shopPages || []).filter((p) => p.id !== pageId)
    if (!Array.isArray(this.state.deletedShopPageIds)) this.state.deletedShopPageIds = []
    if (!this.state.deletedShopPageIds.includes(pageId)) {
      this.state.deletedShopPageIds.push(pageId)
    }
    this.saveState(true)
    this.emitChange('shop_pages', { pageId, deleted: true })
    if (existing) {
      this._publishShopPageToFirestore({
        ...existing,
        published: false,
        updatedAt: Date.now()
      })
    }
  }

  addJobLabour(jobId, { title = 'Workshop Labour', hours = 1, rate = 40, price } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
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
      num = 1,
      includeFittingLabour = true
    } = {}
  ) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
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

    const resolvedDescription =
      (cataloguePart && (cataloguePart.jobDescription || cataloguePart.content)) || ''
    const partEntry = {
      id: 'prt_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      type: 'part',
      partId: cataloguePart ? cataloguePart.id : partId,
      title: resolvedTitle,
      ...(resolvedDescription ? { description: resolvedDescription } : {}),
      itemPrice: resolvedItemPrice,
      labourPrice: resolvedLabourPrice,
      price: resolvedItemPrice + resolvedLabourPrice,
      num: qty
    }

    job.services.push(partEntry)
    return this.saveHabit(job).then(() => partEntry)
  }

  // --- REUSABLE BIKES & BIKE HISTORY API ---
  _serializeBike(bike) {
    if (!bike) return null
    const id = bike.id || 'bike_' + Date.now().toString(36)
    const make = (bike.make || '').trim()
    const model = (bike.model || '').trim()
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
      displayName: bike.displayName || `${make} ${model}`.trim() || 'Bike',
      color,
      color2: bike.color2 || '',
      frameNumber: bike.frameNumber || '',
      phone,
      notes: bike.notes || '',
      customer,
      files: Array.isArray(bike.files) ? bike.files : [],
      history: Array.isArray(bike.history)
        ? bike.history.map((entry) => ({
            id: entry.id || 'bh_' + Date.now().toString(36),
            date: entry.date || this.getTodayKey(),
            title: entry.title || '',
            notes: entry.notes || '',
            cost: entry.cost !== undefined && entry.cost !== '' ? Number(entry.cost) : '',
            shop: entry.shop || '',
            jobId: entry.jobId || '',
            addedBy: entry.addedBy || '',
            timestamp: entry.timestamp || Date.now()
          }))
        : [],
      createdAt: bike.createdAt || this.getTodayKey(),
      updatedAt: bike.updatedAt || Date.now()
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
      type: h.jobId ? 'job_record' : 'manual'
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

    const linkedJobs = this.state.jobs || []
    linkedJobs.forEach((job) => {
      if (job.bike === id || (job.theBike && job.theBike.id === id)) {
        job.bike = id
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
        (this.state.role === 'shop'
          ? 'Bike Shop'
          : this.state.role === 'mechanic'
            ? 'Mechanic'
            : 'Customer'),
      timestamp: Date.now()
    }

    bike.history.unshift(newEntry)
    bike.updatedAt = Date.now()

    return this.saveBike(bike).then((savedBike) => {
      const linkedSharedJobs = this.getJobsForBike(bikeId).filter(
        (j) => j.sharing && j.sharing.enabled && !j.sharing.readOnly
      )
      linkedSharedJobs.forEach((j) => {
        j.updatedAt = Date.now()
        this.SyncTargets.Firestore.uploadPerHabitBackupDebounced(j)
      })
      return savedBike
    })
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
          if (h && h.id) mergedHistMap.set(h.id, h)
        })
        current.make = habit.bikeRecord.make || current.make
        current.model = habit.bikeRecord.model || current.model
        current.color = habit.bikeRecord.color || current.color
        current.notes = habit.bikeRecord.notes || current.notes
        const recPhone = (habit.bikeRecord.phone || habit.bikeRecord.customer?.phone || '').trim()
        if (recPhone && !current.phone) {
          current.phone = recPhone
          if (!current.customer) current.customer = { name: '', phone: '', email: '' }
          if (!current.customer.phone) current.customer.phone = recPhone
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

    if (habit.createdByRole) h.createdByRole = habit.createdByRole
    if (habit.shopId) h.shopId = habit.shopId
    if (habit.shopName) h.shopName = habit.shopName
    if (habit.shopPublicKey) h.shopPublicKey = habit.shopPublicKey
    if (habit.ownerPublicKey) h.ownerPublicKey = habit.ownerPublicKey
    if (habit.dailyTarget !== undefined && habit.dailyTarget !== 1) {
      h.dailyTarget = habit.dailyTarget
    }
    if (Number.isFinite(Number(habit.maxPrice)) && Number(habit.maxPrice) > 0) {
      h.maxPrice = Number(habit.maxPrice)
    }
    if (habit.theBike) h.theBike = habit.theBike
    if (habit.bike) h.bike = habit.bike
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
    const src = payload || this.getPayloadFromState()
    const updatedAt = typeof src.updatedAt === 'number' ? src.updatedAt : Date.now()
    const jobsList = Array.isArray(src.jobs)
      ? src.jobs
      : Array.isArray(src.habits)
        ? src.habits
        : []
    const deletedJobs = Array.isArray(src.deletedJobIds)
      ? src.deletedJobIds
      : Array.isArray(src.deletedHabitIds)
        ? src.deletedHabitIds
        : []
    return {
      jobs: {
        version: 3,
        bucket: 'jobs',
        updatedAt,
        role: src.role || null,
        profile: src.profile ? { ...src.profile } : {},
        selectedShopId: src.selectedShopId || '',
        selectedShopPublicKey: src.selectedShopPublicKey || '',
        ...(src.selectedShopInfo ? { selectedShopInfo: { ...src.selectedShopInfo } } : {}),
        customerLocation: src.customerLocation ? { ...src.customerLocation } : undefined,
        jobs: jobsList,
        deletedJobIds: deletedJobs,
        updateLog: Array.isArray(src.updateLog) ? src.updateLog : [],
        selectedJobId: src.selectedJobId || src.selectedHabitId || 'all',
        selectedYear: src.selectedYear || this.CURRENT_YEAR,
        showQuickLogOnStartup: Boolean(src.showQuickLogOnStartup),
        backgroundSync: Boolean(src.backgroundSync),
        dayBoundaryMode: src.dayBoundaryMode || 'midnight',
        allPreferences: src.allPreferences ? { ...src.allPreferences } : undefined
      },
      bikes: {
        version: 3,
        bucket: 'bikes',
        updatedAt,
        bikes: Array.isArray(src.bikes) ? src.bikes : [],
        deletedBikeIds: Array.isArray(src.deletedBikeIds) ? src.deletedBikeIds : []
      },
      parts: {
        version: 3,
        bucket: 'parts',
        updatedAt,
        profile: src.profile
          ? {
              shopId: src.profile.shopId || '',
              shopName: src.profile.shopName || '',
              ownerName: src.profile.ownerName || '',
              openingHours: src.profile.openingHours || '',
              geohash: src.profile.geohash || '',
              phone: src.profile.phone || '',
              email: src.profile.email || '',
              displayName: src.profile.displayName || ''
            }
          : {},
        parts: Array.isArray(src.parts) ? src.parts : [],
        privateParts:
          src.privateParts && typeof src.privateParts === 'object' ? { ...src.privateParts } : {},
        deletedPartIds: Array.isArray(src.deletedPartIds) ? src.deletedPartIds : []
      },
      pages: {
        version: 3,
        bucket: 'pages',
        updatedAt,
        shopPages: Array.isArray(src.shopPages) ? src.shopPages : [],
        deletedShopPageIds: Array.isArray(src.deletedShopPageIds) ? src.deletedShopPageIds : []
      }
    }
  }

  assembleBucketsIntoPayload(bucketMap = {}) {
    const jobsB = bucketMap.jobs || {}
    const bikesB = bucketMap.bikes || {}
    const partsB = bucketMap.parts || {}
    const pagesB = bucketMap.pages || {}
    const updatedAt = Math.max(
      jobsB.updatedAt || 0,
      bikesB.updatedAt || 0,
      partsB.updatedAt || 0,
      pagesB.updatedAt || 0,
      Date.now()
    )
    const jobsProfile = jobsB.profile || {}
    const partsProfile = partsB.profile || {}
    const pickBucketProfile = (key) => {
      const a = jobsProfile[key]
      if (a !== undefined && a !== null && String(a).trim() !== '') return a
      const b = partsProfile[key]
      if (b !== undefined && b !== null && String(b).trim() !== '') return b
      return ''
    }
    const mergedProfile = {
      ...partsProfile,
      ...jobsProfile,
      displayName: pickBucketProfile('displayName'),
      ownerName: pickBucketProfile('ownerName'),
      shopName: pickBucketProfile('shopName'),
      shopId: pickBucketProfile('shopId'),
      phone: pickBucketProfile('phone'),
      email: pickBucketProfile('email'),
      openingHours: pickBucketProfile('openingHours'),
      geohash: pickBucketProfile('geohash')
    }
    const jobsList = Array.isArray(jobsB.jobs)
      ? jobsB.jobs
      : Array.isArray(jobsB.habits)
        ? jobsB.habits
        : []
    const deletedJobIds = Array.isArray(jobsB.deletedJobIds)
      ? jobsB.deletedJobIds
      : Array.isArray(jobsB.deletedHabitIds)
        ? jobsB.deletedHabitIds
        : []
    return {
      version: 3,
      updatedAt,
      role: jobsB.role || null,
      profile: mergedProfile,
      selectedShopId: jobsB.selectedShopId || '',
      selectedShopPublicKey: jobsB.selectedShopPublicKey || '',
      ...(jobsB.selectedShopInfo ? { selectedShopInfo: { ...jobsB.selectedShopInfo } } : {}),
      ...(jobsB.customerLocation ? { customerLocation: { ...jobsB.customerLocation } } : {}),
      jobs: jobsList,
      deletedJobIds,
      updateLog: Array.isArray(jobsB.updateLog) ? jobsB.updateLog : [],
      selectedJobId: jobsB.selectedJobId || jobsB.selectedHabitId || 'all',
      selectedYear: jobsB.selectedYear || this.CURRENT_YEAR,
      ...(jobsB.showQuickLogOnStartup !== undefined
        ? { showQuickLogOnStartup: Boolean(jobsB.showQuickLogOnStartup) }
        : {}),
      ...(jobsB.backgroundSync !== undefined
        ? { backgroundSync: Boolean(jobsB.backgroundSync) }
        : {}),
      ...(jobsB.dayBoundaryMode ? { dayBoundaryMode: jobsB.dayBoundaryMode } : {}),
      ...(jobsB.allPreferences ? { allPreferences: { ...jobsB.allPreferences } } : {}),
      bikes: Array.isArray(bikesB.bikes) ? bikesB.bikes : [],
      deletedBikeIds: Array.isArray(bikesB.deletedBikeIds) ? bikesB.deletedBikeIds : [],
      parts: Array.isArray(partsB.parts) ? partsB.parts : [],
      privateParts:
        partsB.privateParts && typeof partsB.privateParts === 'object'
          ? { ...partsB.privateParts }
          : {},
      deletedPartIds: Array.isArray(partsB.deletedPartIds) ? partsB.deletedPartIds : [],
      shopPages: Array.isArray(pagesB.shopPages) ? pagesB.shopPages : [],
      deletedShopPageIds: Array.isArray(pagesB.deletedShopPageIds) ? pagesB.deletedShopPageIds : []
    }
  }

  getPayloadFromState() {
    const deleted =
      this.state && this.state.deletedJobIds ? this.state.deletedJobIds : []
    const deletedBikes =
      this.state && this.state.deletedBikeIds ? this.state.deletedBikeIds : []
    const deletedParts =
      this.state && this.state.deletedPartIds ? this.state.deletedPartIds : []
    const deletedShopPages =
      this.state && this.state.deletedShopPageIds ? this.state.deletedShopPageIds : []
    const jobs = this.state && Array.isArray(this.state.jobs) ? this.state.jobs : []
    const bikes = this.state && this.state.bikes ? this.state.bikes : []
    const parts = this.state && Array.isArray(this.state.parts) ? this.state.parts : []
    const shopPages =
      this.state && Array.isArray(this.state.shopPages) ? this.state.shopPages : []
    const updateLog = this.pruneUpdateLog()
    const serializedJobs = jobs.map((h) => this._serializeHabit(h))
    const serializedBikes = bikes.map((b) => this._serializeBike(b)).filter(Boolean)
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
      const shopLabel = parsed.profile.shopName || parsed.profile.displayName || ''
      const inferredOwnerName =
        String(parsed.profile.ownerName || '').trim() ||
        (this.state.role === 'shop' && !isBlankOrGenericDisplayName(parsed.profile.displayName)
          ? String(parsed.profile.displayName || '').trim()
          : '')
      this.state.profile = {
        displayName: parsed.profile.displayName || '',
        ownerName: inferredOwnerName,
        shopName: parsed.profile.shopName || '',
        shopId:
          parsed.profile.shopId ||
          (this.state.role === 'shop' && shopLabel ? slugifyShopId(shopLabel) : ''),
        phone: parsed.profile.phone || '',
        email: parsed.profile.email || '',
        openingHours: parsed.profile.openingHours || '',
        geohash: normalizeGeohash(parsed.profile.geohash || '', 8),
        ...(parsed.profile.lastPublicPublishAt
          ? { lastPublicPublishAt: parsed.profile.lastPublicPublishAt }
          : {})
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
        logs: restoredLogs,
        theBike,
        bike: h.bike || theBike.id || '',
        customer,
        phone: h.phone || customer.phone || '',
        email: h.email || customer.email || '',
        services: Array.isArray(h.services) ? h.services : [],
        ...(Number.isFinite(Number(h.maxPrice)) && Number(h.maxPrice) > 0
          ? { maxPrice: Number(h.maxPrice) }
          : {}),
        due: h.due || '',
        dueAtShop: h.dueAtShop || '',
        chat: h.chat && typeof h.chat === 'object' ? h.chat : {}
      }

      if (h.bikeRecord) {
        habitObj.bikeRecord = h.bikeRecord
      }

      STATUSES.forEach((st) => {
        if (h[st]) habitObj[st] = h[st]
      })
      if (!STATUSES.some((st) => habitObj[st])) {
        const initStatus =
          typeof h.status === 'string' && STATUSES.includes(h.status) ? h.status : 'Booked'
        habitObj[initStatus] = hashNow()
      }
      habitObj.status = getStatus(habitObj)

      if (h.sharing) habitObj.sharing = h.sharing
      if (h._lastUploadedDataHash) habitObj._lastUploadedDataHash = h._lastUploadedDataHash
      if (Array.isArray(h._notifiedChatMessageIds)) {
        habitObj._notifiedChatMessageIds = h._notifiedChatMessageIds
      }
      this._ensureBikeForJob(habitObj)
      return habitObj
    })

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
    }
    this.state.updatedAt =
      typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
    this.emitChange('apply')
  }

  loadState() {
    try {
      if (typeof localStorage === 'undefined') return this.state
      const savedEngine =
        localStorage.getItem('habitual_v2_active_engine') ||
        localStorage.getItem('habitual_storage_engine')
      if (savedEngine === 'indexedDB' || savedEngine === 'localStorage') {
        this.activeStorageEngine = savedEngine
      }
      const raw = localStorage.getItem(this.STORAGE_KEY)
      if (raw) {
        this.applyPayloadToState(JSON.parse(raw))
      } else if (this.activeStorageEngine === 'indexedDB' && typeof indexedDB !== 'undefined') {
        this.IndexedDBDriver.getItem(this.STORAGE_KEY)
          .then((idbRaw) => {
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
            this.SyncManager.broadcastWriteDebounced(payload, 300)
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
          localStorage.setItem('habitual_v2_active_engine', this.activeStorageEngine)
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
          localStorage.setItem('habitual_v2_active_engine', 'indexedDB')
        } catch (e) {
          // ignore
        }
      }
    }

    if (!skipRemoteSync) {
      if (this.SyncManager && typeof this.SyncManager.isTargetEnabled === 'function') {
        if (this.SyncManager.isTargetEnabled('firestore')) {
          this.SyncManager.broadcastWriteDebounced(payload, 300)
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

  saveJob(jobData) {
    return this.saveHabit(jobData)
  }

  saveHabit(habit) {
    if (!habit) return Promise.resolve(false)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.jobs)) this.state.jobs = []

    if (!habit.id) {
      habit.id = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    }
    habit.updatedAt = Date.now()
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

    this._ensureBikeForJob(habit)

    if (!STATUSES.some((st) => habit[st])) {
      const initialSt =
        typeof habit.status === 'string' && STATUSES.includes(habit.status)
          ? habit.status
          : 'Booked'
      habit[initialSt] = hashNow()
    }
    habit.status = getStatus(habit)

    const idx = this.state.jobs.findIndex((h) => h.id === habit.id)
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
      return firestorePromise.then(() =>
        driver
          .saveHabit(habit)
          .catch(() => true)
      )
    }
    return firestorePromise
  }

  updateJobStatus(jobId, newStatus, note = '') {
    if (!STATUSES.includes(newStatus)) return Promise.resolve(false)
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(false)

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

    return this.saveJob(job)
  }

  updateJobDropOffTime(jobId, customerDropOffTime) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const cleanTime = String(customerDropOffTime || '').trim()
    job.booking = {
      ...(job.booking || { status: 'pending' }),
      customerDropOffTime: cleanTime
    }
    job.updatedAt = Date.now()
    return this.saveJob(job)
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
    job.Booked = job.Booked || now
    job.status = 'Booked'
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
    job.AwaitingCustomer = now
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
      return Promise.resolve(driver.saveLog(habitId, dateKey, count, note, unverified, status)).catch(
        () => true
      )
    }
    return Promise.resolve(true)
  }

  // --- SMART PAYLOAD MERGER (Ported from Habitual, extended with Reusable Bikes & Parts) ---
  mergeStatePayloads(localPayload, remotePayload) {
    if (!localPayload) return remotePayload
    if (!remotePayload) return localPayload

    const localDel = localPayload.deletedHabitIds || localPayload.deletedJobIds || []
    const remoteDel = remotePayload.deletedHabitIds || remotePayload.deletedJobIds || []
    const mergedDeletedHabitIds = Array.from(new Set([...localDel, ...remoteDel]))
    const deletedSet = mergedDeletedHabitIds.length > 0 ? new Set(mergedDeletedHabitIds) : null

    const localDelBikes = localPayload.deletedBikeIds || []
    const remoteDelBikes = remotePayload.deletedBikeIds || []
    const mergedDeletedBikeIds = Array.from(new Set([...localDelBikes, ...remoteDelBikes]))
    const deletedBikeSet = mergedDeletedBikeIds.length > 0 ? new Set(mergedDeletedBikeIds) : null

    const localDelParts = localPayload.deletedPartIds || []
    const remoteDelParts = remotePayload.deletedPartIds || []
    const mergedDeletedPartIds = Array.from(new Set([...localDelParts, ...remoteDelParts]))
    const deletedPartSet = mergedDeletedPartIds.length > 0 ? new Set(mergedDeletedPartIds) : null

    const localDelShopPages = localPayload.deletedShopPageIds || []
    const remoteDelShopPages = remotePayload.deletedShopPageIds || []
    const mergedDeletedShopPageIds = Array.from(
      new Set([...localDelShopPages, ...remoteDelShopPages])
    )
    const deletedShopPageSet =
      mergedDeletedShopPageIds.length > 0 ? new Set(mergedDeletedShopPageIds) : null

    const remoteIsNewer = (remotePayload.updatedAt || 0) >= (localPayload.updatedAt || 0)

    const primaryProfile = remoteIsNewer ? remotePayload.profile || {} : localPayload.profile || {}
    const secondaryProfile = remoteIsNewer ? localPayload.profile || {} : remotePayload.profile || {}
    const pickNonEmpty = (key) => {
      const a = primaryProfile[key]
      if (a !== undefined && a !== null && String(a).trim() !== '') return a
      const b = secondaryProfile[key]
      if (b !== undefined && b !== null && String(b).trim() !== '') return b
      return ''
    }
    const localDisplayName = String(
      (localPayload.profile && localPayload.profile.displayName) || ''
    ).trim()
    const remoteDisplayName = String(
      (remotePayload.profile && remotePayload.profile.displayName) || ''
    ).trim()
    const extractOwnerName = (payload, fallbackDisplay) => {
      const explicit = String((payload.profile && payload.profile.ownerName) || '').trim()
      if (explicit) return explicit
      if (payload.role === 'shop' && !isBlankOrGenericDisplayName(fallbackDisplay)) {
        return fallbackDisplay
      }
      return ''
    }
    const localOwnerName = extractOwnerName(localPayload, localDisplayName)
    const remoteOwnerName = extractOwnerName(remotePayload, remoteDisplayName)
    const mergedOwnerName = remoteIsNewer
      ? remoteOwnerName || localOwnerName
      : localOwnerName || remoteOwnerName

    // Device-local user name:
    // - If this device already has a custom user name (e.g. a Mechanic or Receptionist), preserve it.
    // - If this device's name is blank (or a generic role placeholder), fill in the shop owner's name
    //   assuming it's the same person syncing a new device; they can change it locally afterwards.
    const mergedDisplayName = !isBlankOrGenericDisplayName(localDisplayName)
      ? localDisplayName
      : mergedOwnerName ||
        (!isBlankOrGenericDisplayName(remoteDisplayName)
          ? remoteDisplayName
          : localDisplayName || remoteDisplayName)

    const mergedPublishAt = Math.max(
      Number(localPayload.profile?.lastPublicPublishAt || 0) || 0,
      Number(remotePayload.profile?.lastPublicPublishAt || 0) || 0
    )
    const mergedProfile = {
      ...secondaryProfile,
      ...primaryProfile,
      displayName: mergedDisplayName,
      ownerName: mergedOwnerName,
      shopName: pickNonEmpty('shopName'),
      shopId: pickNonEmpty('shopId'),
      phone: pickNonEmpty('phone'),
      email: pickNonEmpty('email'),
      openingHours: pickNonEmpty('openingHours'),
      geohash: pickNonEmpty('geohash'),
      ...(mergedPublishAt > 0 ? { lastPublicPublishAt: mergedPublishAt } : {})
    }

    // Merge customerLocation (preferring whichever side has the newer customerLocation.updatedAt,
    // or non-empty geohash / payload updatedAt as tiebreaker)
    const localLoc = localPayload.customerLocation || null
    const remoteLoc = remotePayload.customerLocation || null
    let mergedCustomerLocation
    if (localLoc || remoteLoc) {
      const localLocTs = Number(localLoc?.updatedAt || 0) || 0
      const remoteLocTs = Number(remoteLoc?.updatedAt || 0) || 0
      const preferRemoteLoc =
        remoteLocTs > localLocTs ||
        (remoteLocTs === localLocTs &&
          ((remoteLoc?.geohash && !localLoc?.geohash) || (remoteIsNewer && Boolean(remoteLoc))))
      const primaryLoc = preferRemoteLoc ? remoteLoc || {} : localLoc || {}
      const secondaryLoc = preferRemoteLoc ? localLoc || {} : remoteLoc || {}
      mergedCustomerLocation = {
        geohash: primaryLoc.geohash || secondaryLoc.geohash || '',
        autoUpdateOnVisit: Boolean(
          primaryLoc.autoUpdateOnVisit !== undefined
            ? primaryLoc.autoUpdateOnVisit
            : secondaryLoc.autoUpdateOnVisit
        ),
        autoDownloadNearby: Boolean(
          primaryLoc.autoDownloadNearby !== undefined
            ? primaryLoc.autoDownloadNearby
            : secondaryLoc.autoDownloadNearby
        ),
        radiusKm:
          Number(primaryLoc.radiusKm) > 0
            ? Number(primaryLoc.radiusKm)
            : Number(secondaryLoc.radiusKm) > 0
              ? Number(secondaryLoc.radiusKm)
              : 15,
        updatedAt: Math.max(localLocTs, remoteLocTs)
      }
    }

    const pickSetting = (key, defaultVal) => {
      const primary = remoteIsNewer ? remotePayload : localPayload
      const secondary = remoteIsNewer ? localPayload : remotePayload
      if (primary[key] !== undefined) return primary[key]
      if (secondary[key] !== undefined) return secondary[key]
      return defaultVal
    }

    const primaryPrefs = remoteIsNewer
      ? remotePayload.allPreferences || {}
      : localPayload.allPreferences || {}
    const secondaryPrefs = remoteIsNewer
      ? localPayload.allPreferences || {}
      : remotePayload.allPreferences || {}
    const mergedAllPreferences =
      localPayload.allPreferences || remotePayload.allPreferences
        ? {
            sortOrder: 'manual',
            sortReverse: false,
            showStreak: false,
            showCount: true,
            showDuration: false,
            description: '',
            ...secondaryPrefs,
            ...primaryPrefs
          }
        : undefined

    const merged = {
      version: 3,
      updatedAt: Math.max(localPayload.updatedAt || 0, remotePayload.updatedAt || 0),
      // Device-local role: preserve each device's own local role (e.g. Mechanic tablet vs Receptionist desktop)
      role: localPayload.role || remotePayload.role || null,
      profile: mergedProfile,
      selectedJobId: remoteIsNewer
        ? remotePayload.selectedJobId ||
          remotePayload.selectedHabitId ||
          localPayload.selectedJobId ||
          localPayload.selectedHabitId ||
          'all'
        : localPayload.selectedJobId ||
          localPayload.selectedHabitId ||
          remotePayload.selectedJobId ||
          remotePayload.selectedHabitId ||
          'all',
      selectedYear: remoteIsNewer
        ? remotePayload.selectedYear || localPayload.selectedYear || this.CURRENT_YEAR
        : localPayload.selectedYear || remotePayload.selectedYear || this.CURRENT_YEAR,
      showQuickLogOnStartup: Boolean(pickSetting('showQuickLogOnStartup', false)),
      backgroundSync: Boolean(pickSetting('backgroundSync', false)),
      dayBoundaryMode: String(pickSetting('dayBoundaryMode', 'midnight') || 'midnight'),
      ...(mergedAllPreferences ? { allPreferences: mergedAllPreferences } : {}),
      ...(mergedCustomerLocation ? { customerLocation: mergedCustomerLocation } : {}),
      deletedBikeIds: mergedDeletedBikeIds,
      deletedPartIds: mergedDeletedPartIds,
      deletedShopPageIds: mergedDeletedShopPageIds,
      deletedJobIds: mergedDeletedHabitIds,
      selectedShopId: remoteIsNewer
        ? remotePayload.selectedShopId || localPayload.selectedShopId || ''
        : localPayload.selectedShopId || remotePayload.selectedShopId || '',
      selectedShopPublicKey: remoteIsNewer
        ? remotePayload.selectedShopPublicKey || localPayload.selectedShopPublicKey || ''
        : localPayload.selectedShopPublicKey || remotePayload.selectedShopPublicKey || '',
      selectedShopInfo: remoteIsNewer
        ? remotePayload.selectedShopInfo || localPayload.selectedShopInfo || null
        : localPayload.selectedShopInfo || remotePayload.selectedShopInfo || null,
      bikes: [],
      parts: [],
      shopPages: [],
      jobs: []
    }

    const bikeMap = new Map()
    const processBikeList = (bikes) => {
      if (!Array.isArray(bikes)) return
      bikes.forEach((b) => {
        if (!b || !b.id) return
        if (deletedBikeSet && deletedBikeSet.has(b.id)) return
        if (!bikeMap.has(b.id)) {
          bikeMap.set(b.id, JSON.parse(JSON.stringify(b)))
        } else {
          const existing = bikeMap.get(b.id)
          const histMap = new Map()
          ;[...(existing.history || []), ...(b.history || [])].forEach((entry) => {
            if (entry && entry.id) histMap.set(entry.id, entry)
          })
          const mergedHistory = Array.from(histMap.values()).sort(
            (x, y) => (y.timestamp || 0) - (x.timestamp || 0)
          )
          if ((b.updatedAt || 0) >= (existing.updatedAt || 0)) {
            bikeMap.set(b.id, { ...existing, ...b, history: mergedHistory })
          } else {
            bikeMap.set(b.id, { ...b, ...existing, history: mergedHistory })
          }
        }
      })
    }
    processBikeList(localPayload.bikes)
    processBikeList(remotePayload.bikes)

    const partMap = new Map()
    const processPartList = (parts) => {
      if (!Array.isArray(parts)) return
      parts.forEach((p) => {
        if (!p || !p.id) return
        if (deletedPartSet && deletedPartSet.has(p.id)) return
        const existing = partMap.get(p.id)
        const pTs = p.updatedAt || 0
        const eTs = existing?.updatedAt || 0
        if (!existing || pTs > eTs) {
          partMap.set(p.id, { ...(existing || {}), ...p })
        } else if (pTs === eTs) {
          const mergedPart = { ...existing, ...p }
          if (!mergedPart.signature && existing.signature) mergedPart.signature = existing.signature
          if (!mergedPart.ownerPublicKey && existing.ownerPublicKey) {
            mergedPart.ownerPublicKey = existing.ownerPublicKey
          }
          partMap.set(p.id, mergedPart)
        }
      })
    }
    processPartList(localPayload.parts)
    processPartList(remotePayload.parts)

    const habitMap = new Map()
    const processHabitList = (habits) => {
      if (!Array.isArray(habits)) return
      habits.forEach((h) => {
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

          const mergeServices = (primarySvcs, secondarySvcs) => {
            const svcMap = new Map()
            ;(secondarySvcs || []).forEach((s, idx) => {
              if (!s) return
              const key = s.id || `${s.title || ''}_${s.type || ''}_${idx}`
              svcMap.set(key, s)
            })
            ;(primarySvcs || []).forEach((s, idx) => {
              if (!s) return
              const key = s.id || `${s.title || ''}_${s.type || ''}_${idx}`
              svcMap.set(key, s)
            })
            return Array.from(svcMap.values())
          }

          if (incomingUpdated >= existingUpdated) {
            const updatedHabit = {
              ...existing,
              ...JSON.parse(JSON.stringify(h)),
              services: mergeServices(h.services, existing.services),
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
            existing.services = mergeServices(existing.services, h.services)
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

    processHabitList(localPayload.jobs || localPayload.habits)
    processHabitList(remotePayload.jobs || remotePayload.habits)

    const localLog = Array.isArray(localPayload.updateLog) ? localPayload.updateLog : []
    const remoteLog = Array.isArray(remotePayload.updateLog) ? remotePayload.updateLog : []
    const cutoff24h = Date.now() - 24 * 60 * 60 * 1000

    const mergedLogMap = new Map()
    ;[...localLog, ...remoteLog].forEach((evt) => {
      if (!evt || typeof evt.timestamp !== 'number' || evt.timestamp < cutoff24h) return
      const key =
        evt.id ||
        `${evt.timestamp}_${evt.type}_${evt.habitId || evt.bikeId || evt.partId || ''}_${evt.dateKey || ''}`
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
      } else if (evt.type === 'bike_delete' && evt.bikeId) {
        bikeMap.delete(evt.bikeId)
      } else if (evt.type === 'bike_upsert' && evt.bikeId && evt.bikeData) {
        const existingBike = bikeMap.get(evt.bikeId)
        const histMap = new Map()
        ;[...(existingBike?.history || []), ...(evt.bikeData.history || [])].forEach((entry) => {
          if (entry && entry.id) histMap.set(entry.id, entry)
        })
        const mergedHistory = Array.from(histMap.values()).sort(
          (x, y) => (y.timestamp || 0) - (x.timestamp || 0)
        )
        if (!existingBike || evt.timestamp >= (existingBike.updatedAt || 0)) {
          bikeMap.set(evt.bikeId, {
            ...(existingBike || {}),
            ...evt.bikeData,
            history: mergedHistory
          })
        } else {
          bikeMap.set(evt.bikeId, {
            ...existingBike,
            history: mergedHistory
          })
        }
      } else if (evt.type === 'part_delete' && evt.partId) {
        partMap.delete(evt.partId)
      } else if (evt.type === 'part_upsert' && evt.partId && evt.partData) {
        const existingPart = partMap.get(evt.partId)
        const evtUpdatedAt = evt.partData.updatedAt || evt.timestamp || 0
        const existingUpdatedAt = existingPart?.updatedAt || 0
        if (!existingPart || evtUpdatedAt > existingUpdatedAt) {
          partMap.set(evt.partId, { ...(existingPart || {}), ...evt.partData })
        } else if (evtUpdatedAt === existingUpdatedAt) {
          const mergedPart = { ...existingPart, ...evt.partData }
          if (!mergedPart.signature && existingPart.signature) {
            mergedPart.signature = existingPart.signature
          }
          if (!mergedPart.ownerPublicKey && existingPart.ownerPublicKey) {
            mergedPart.ownerPublicKey = existingPart.ownerPublicKey
          }
          partMap.set(evt.partId, mergedPart)
        }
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
        const mergeSvcs = (a, b) => {
          const m = new Map()
          ;(b || []).forEach((s, i) => {
            if (s) m.set(s.id || `${s.title || ''}_${s.type || ''}_${i}`, s)
          })
          ;(a || []).forEach((s, i) => {
            if (s) m.set(s.id || `${s.title || ''}_${s.type || ''}_${i}`, s)
          })
          return Array.from(m.values())
        }
        if (!existing || evt.timestamp >= (existing.updatedAt || 0)) {
          const updated = {
            ...(existing || {}),
            ...evt.habitData,
            services: mergeSvcs(evt.habitData.services, existing?.services),
            chat: { ...(existing?.chat || {}), ...(evt.habitData.chat || {}) },
            logs: { ...(existing?.logs || {}), ...(evt.habitData.logs || {}) },
            updatedAt: evt.timestamp
          }
          habitMap.set(evt.habitId, updated)
        } else {
          existing.services = mergeSvcs(existing.services, evt.habitData.services)
          existing.chat = { ...(evt.habitData.chat || {}), ...(existing.chat || {}) }
        }
      }
    })

    // Ensure all synced devices on the same personal sync channel share a consistent shopId
    // for parts, private parts, AND shop pages so additional items from both devices merge cleanly.
    const canonicalShopId =
      merged.profile.shopId ||
      Array.from(partMap.values()).find((p) => p && p.shopId)?.shopId ||
      (localPayload.shopPages || remotePayload.shopPages || []).find((sp) => sp && sp.shopId)
        ?.shopId ||
      ''
    if (canonicalShopId) {
      merged.profile.shopId = canonicalShopId
      partMap.forEach((p, id) => {
        if (p && p.shopId !== canonicalShopId) {
          partMap.set(id, { ...p, shopId: canonicalShopId })
        }
      })
    }

    merged.bikes = Array.from(bikeMap.values())
    merged.parts = Array.from(partMap.values())
    const mergedPrivateParts = {}
    const mergePrivMap = (map) => {
      if (!map || typeof map !== 'object') return
      Object.entries(map).forEach(([pid, pv]) => {
        if (!pv || (deletedPartSet && deletedPartSet.has(pid))) return
        const existing = mergedPrivateParts[pid]
        if (!existing || (pv.updatedAt || 0) >= (existing.updatedAt || 0)) {
          mergedPrivateParts[pid] = {
            ...(existing || {}),
            ...pv,
            partId: pid,
            ...(canonicalShopId ? { shopId: canonicalShopId } : {})
          }
        }
      })
    }
    mergePrivMap(localPayload.privateParts)
    mergePrivMap(remotePayload.privateParts)
    merged.privateParts = mergedPrivateParts
    const shopPageMap = new Map()
    const processShopPageList = (pages) => {
      if (!Array.isArray(pages)) return
      pages.forEach((sp) => {
        if (!sp || !sp.id) return
        if (deletedShopPageSet && deletedShopPageSet.has(sp.id)) return
        const existing = shopPageMap.get(sp.id)
        if (!existing || (sp.updatedAt || 0) >= (existing.updatedAt || 0)) {
          shopPageMap.set(sp.id, {
            ...(existing || {}),
            ...sp,
            ...(canonicalShopId ? { shopId: canonicalShopId } : {}),
            ...(merged.profile.shopName ? { shopName: merged.profile.shopName } : {})
          })
        }
      })
    }
    processShopPageList(localPayload.shopPages)
    processShopPageList(remotePayload.shopPages)
    merged.shopPages = Array.from(shopPageMap.values())
    merged.jobs = Array.from(habitMap.values())
    return merged
  }

  /**
   * Detect conflicting non-empty Shop Name or Opening Hours between two devices being merged.
   * Returns null if there are no conflicts (e.g. a brand-new empty device inheriting remote data).
   */
  detectSyncProfileConflicts(localPayload, remotePayload, mergedPayload = null) {
    if (!localPayload || !remotePayload) return null
    const localProf = localPayload.profile || {}
    const remoteProf = remotePayload.profile || {}
    const mergedProf = (mergedPayload && mergedPayload.profile) || {}
    const fields = {}

    const localShopName = String(localProf.shopName || '').trim()
    const remoteShopName = String(remoteProf.shopName || '').trim()
    if (localShopName && remoteShopName && localShopName !== remoteShopName) {
      fields.shopName = {
        local: localShopName,
        remote: remoteShopName,
        current: String(mergedProf.shopName || remoteShopName).trim()
      }
    }

    const localHours = String(localProf.openingHours || '').trim()
    const remoteHours = String(remoteProf.openingHours || '').trim()
    if (localHours && remoteHours && localHours !== remoteHours) {
      fields.openingHours = {
        local: localHours,
        remote: remoteHours,
        current: String(mergedProf.openingHours || remoteHours).trim()
      }
    }

    if (Object.keys(fields).length === 0) return null
    return {
      detectedAt: Date.now(),
      fields
    }
  }

  /**
   * Resolve pending Shop Name / Opening Hours sync conflicts chosen by the user,
   * unifying shopId across all merged parts, privateParts, and shopPages, and broadcasting
   * the winning details + merged data to all synced devices.
   */
  resolveProfileConflicts(choices = {}) {
    if (!this.state) this.state = createInitialState()
    if (!this.state.profile) this.state.profile = {}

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

    this.pendingProfileConflicts = null
    this.saveState()
    if (
      this.SyncManager &&
      typeof this.SyncManager.broadcastWrite === 'function' &&
      (this.SyncManager.isTargetEnabled('firestore') ||
        this.SyncManager.isTargetEnabled('localLan'))
    ) {
      this.SyncManager.broadcastWrite(this.getPayloadFromState()).catch(() => {})
    }
    this.emitChange('profile_conflict_resolved', { profile: { ...this.state.profile } })
    return { ...this.state.profile }
  }

  canonicalJson(
    obj,
    ignoredKeys = [
      'updatedAt',
      'writerId',
      'writerPublicKey',
      'signature',
      'ciphertext',
      'lastSentCiphertext',
      '_lastUploadedDataHash',
      '_notifiedChatMessageIds'
    ]
  ) {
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
    const linkedBike = habit.bike ? this.getBike(habit.bike) : null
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
      shopId: habit.shopId || this.getActiveShopId(),
      shopName: habit.shopName || (this.state.profile && this.state.profile.shopName) || '',
      ...(habit.shopPublicKey ? { shopPublicKey: habit.shopPublicKey } : {}),
      // Never leak private shop part costs/order info in shared customer job payloads
      shopPartsCatalogue: this.getPartsCatalogue(habit.shopId || this.getActiveShopId())
        .map((p) => this.toPublicPart(p))
        .filter(Boolean),
      theBike: habit.theBike || { make: '', model: '', color: '#33B679' },
      bike: habit.bike || (linkedBike && linkedBike.id) || '',
      bikeRecord: linkedBike ? this._serializeBike(linkedBike) : null,
      customer: habit.customer || { name: '', phone: '', email: '' },
      phone: habit.phone || (habit.customer && habit.customer.phone) || '',
      email: habit.email || (habit.customer && habit.customer.email) || '',
      services: Array.isArray(habit.services) ? habit.services : [],
      ...(Number.isFinite(Number(habit.maxPrice)) && Number(habit.maxPrice) > 0
        ? { maxPrice: Number(habit.maxPrice) }
        : {}),
      due: habit.due || '',
      dueAtShop: habit.dueAtShop || '',
      ...(habit.booking && typeof habit.booking === 'object'
        ? { booking: { ...habit.booking } }
        : {}),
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
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.reject(new Error('Job not found'))

    if (!job.sharing) job.sharing = {}
    job.sharing.enabled = true
    job.sharing.docId = job.sharing.docId || options.docId || this.generateShareDocId()
    job.sharing.collection = job.sharing.docId
    job.sharing.password =
      job.sharing.password || options.password || this.generateRandomPassword(16)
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
        unsubscribe: null,
        lastSentCiphertext: null,
        perHabitListeners: {},
        perHabitChatListeners: {},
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

        // --- MULTI-DEVICE PERSONAL STORE SYNC (/habit_data/{syncCode}) ---
        getSyncCode() {
          if (typeof localStorage === 'undefined') return 'HAB-DEFAULT'
          let code = localStorage.getItem('habitual_firestore_sync_code')
          if (!code) {
            const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
            let rand = 'HAB-'
            for (let i = 0; i < 6; i++) {
              rand += chars.charAt(Math.floor(Math.random() * chars.length))
            }
            code = rand
            try {
              localStorage.setItem('habitual_firestore_sync_code', code)
            } catch (e) {
              // ignore
            }
          }
          return code
        },

        getExistingSyncCode() {
          if (typeof localStorage === 'undefined') return ''
          return localStorage.getItem('habitual_firestore_sync_code') || ''
        },

        setSyncCode(newCode) {
          if (!newCode) return ''
          const prevCode = this.getExistingSyncCode()
          const formatted = String(newCode).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '')
          if (formatted) {
            if (formatted !== prevCode) {
              this.lastSentCiphertext = null
              if (core.state) {
                core.state.remoteHashHistory = []
              }
            }
            if (typeof localStorage !== 'undefined') {
              try {
                localStorage.setItem('habitual_firestore_sync_code', formatted)
              } catch (e) {
                // ignore
              }
            }
            if (
              core.SyncManager &&
              typeof core.SyncManager.isTargetEnabled === 'function' &&
              core.SyncManager.isTargetEnabled('firestore')
            ) {
              this.startLiveSync()
            }
          }
          return formatted
        },

        generateNewSyncCode() {
          const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
          let rand = 'HAB-'
          for (let i = 0; i < 6; i++) {
            rand += chars.charAt(Math.floor(Math.random() * chars.length))
          }
          return this.setSyncCode(rand)
        },

        validateChannelAccess(syncCode, passphrase) {
          const self = this
          if (!syncCode) {
            return Promise.reject(new Error('No Sync Code provided.'))
          }
          if (!passphrase || !String(passphrase).trim()) {
            return Promise.reject(new Error('Master Passphrase is required to validate channel.'))
          }

          return self
            .init()
            .then(() => self.db.collection('workshop_sync').doc(syncCode).get())
            .then((doc) => {
              if (!doc || !doc.exists || !doc.data() || !doc.data().ciphertext) {
                return true
              }
              const data = doc.data()
              if (!data.ciphertext.startsWith('ENC:')) {
                return Promise.reject(
                  new Error(
                    'Unencrypted cloud payload rejected. Zero-knowledge encryption required.'
                  )
                )
              }
              return core.E2EE.decrypt(data.ciphertext, passphrase)
                .then(() => true)
                .catch(() =>
                  Promise.reject(
                    new Error(
                      `Sync Code "${syncCode}" already exists in Firestore with a different Master Passphrase!`
                    )
                  )
                )
            })
        },

        uploadBackup(encryptedText) {
          const self = this
          const syncCode = self.getSyncCode()
          if (!encryptedText || !encryptedText.startsWith('ENC:')) {
            return Promise.reject(
              new Error(
                'Zero-bypass encryption error: Outbound cloud payload must be AES-256-GCM encrypted with your Master Passphrase.'
              )
            )
          }

          const currentPayload = core.getPayloadFromState()
          const currentDataHash = core.computeDataHash(currentPayload)

          return self.init().then(() => {
            const docRef = self.db.collection('workshop_sync').doc(syncCode)
            const performUpload = () => {
              if (self.getSyncCode() === syncCode) {
                self.lastSentCiphertext = encryptedText
                if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                if (currentDataHash && !core.state.remoteHashHistory.includes(currentDataHash)) {
                  core.state.remoteHashHistory.push(currentDataHash)
                  if (core.state.remoteHashHistory.length > 50) {
                    core.state.remoteHashHistory.shift()
                  }
                }
              }
              const serverTs =
                typeof firebase !== 'undefined' &&
                firebase.firestore &&
                firebase.firestore.FieldValue
                  ? firebase.firestore.FieldValue.serverTimestamp()
                  : Date.now()
              return docRef.set(
                {
                  ciphertext: encryptedText,
                  updatedAt: serverTs,
                  hashOfdata: currentDataHash
                },
                { merge: true }
              )
            }

            const passphrase =
              core.SyncManager && core.SyncManager.settings
                ? core.SyncManager.settings.passphrase
                : ''
            if (!passphrase) {
              return Promise.reject(new Error('Master Passphrase is required for cloud upload.'))
            }

            return docRef.get().then((doc) => {
              if (doc && doc.exists && doc.data() && doc.data().ciphertext) {
                const remoteData = doc.data()
                if (!remoteData.ciphertext.startsWith('ENC:')) {
                  return Promise.reject(new Error('Unencrypted cloud payload rejected.'))
                }
                return core.E2EE.decrypt(remoteData.ciphertext, passphrase)
                  .catch(() =>
                    Promise.reject(
                      new Error(
                        `Cannot overwrite channel ${syncCode}: Existing cloud data is encrypted with a different Master Passphrase.`
                      )
                    )
                  )
                  .then((remoteDecoded) => {
                    const remoteHash =
                      remoteData.hashOfdata || core.computeDataHash(remoteDecoded)
                    if (remoteHash && remoteHash === currentDataHash) {
                      return Promise.resolve()
                    }
                    return performUpload()
                  })
              }
              return performUpload()
            })
          })
        },

        downloadBackup() {
          const self = this
          const syncCode = self.getSyncCode()
          return self
            .init()
            .then(() => self.db.collection('workshop_sync').doc(syncCode).get())
            .then((doc) => {
              if (doc && doc.exists && doc.data() && doc.data().ciphertext) {
                const data = doc.data()
                if (!data.ciphertext.startsWith('ENC:')) {
                  return Promise.reject(
                    new Error(
                      'Unencrypted cloud payload rejected. Zero-knowledge encryption required.'
                    )
                  )
                }
                if (data.hashOfdata) {
                  if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                  if (!core.state.remoteHashHistory.includes(data.hashOfdata)) {
                    core.state.remoteHashHistory.push(data.hashOfdata)
                    if (core.state.remoteHashHistory.length > 50) {
                      core.state.remoteHashHistory.shift()
                    }
                  }
                }
                return data.ciphertext
              }
              return null
            })
        },

        startLiveSync() {
          const self = this
          const syncCode = self.getSyncCode()
          if (self.unsubscribe) {
            self.unsubscribe()
            self.unsubscribe = null
          }

          return self
            .init()
            .then(() => {
              self.unsubscribe = self.db
                .collection('workshop_sync')
                .doc(syncCode)
                .onSnapshot(
                  (doc) => {
                    if (!doc || !doc.exists) return
                    if (doc.metadata && doc.metadata.hasPendingWrites) return
                    const data = doc.data()
                    if (!data || !data.ciphertext) return
                    if (self.lastSentCiphertext && data.ciphertext === self.lastSentCiphertext) {
                      return
                    }
                    if (!data.ciphertext.startsWith('ENC:')) {
                      console.warn(
                        'Unencrypted live Firestore payload rejected by zero-knowledge policy.'
                      )
                      return
                    }

                    const localPayload = core.getPayloadFromState()
                    const localHash = core.computeDataHash(localPayload)
                    if (data.hashOfdata && data.hashOfdata === localHash) {
                      if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                      if (!core.state.remoteHashHistory.includes(data.hashOfdata)) {
                        core.state.remoteHashHistory.push(data.hashOfdata)
                      }
                      return
                    }

                    const passphrase =
                      core.SyncManager && core.SyncManager.settings
                        ? core.SyncManager.settings.passphrase
                        : ''
                    if (!passphrase) return

                    core.E2EE.decrypt(data.ciphertext, passphrase)
                      .then((remotePayload) => {
                        if (!remotePayload) return
                        const currentLocal = core.getPayloadFromState()
                        const currentHash = core.computeDataHash(currentLocal)
                        const remoteHash =
                          data.hashOfdata || core.computeDataHash(remotePayload)

                        if (remoteHash) {
                          if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                          if (!core.state.remoteHashHistory.includes(remoteHash)) {
                            core.state.remoteHashHistory.push(remoteHash)
                            if (core.state.remoteHashHistory.length > 50) {
                              core.state.remoteHashHistory.shift()
                            }
                          }
                        }

                        if (currentHash !== remoteHash) {
                          const merged = core.mergeStatePayloads(currentLocal, remotePayload)
                          const mergedHash = core.computeDataHash(merged)
                          if (mergedHash !== currentHash) {
                            core.applyPayloadToState(merged)
                            core.saveState(true)
                            core.emitChange('multi_device_sync', { syncCode, remoteHash })
                          }
                        }
                      })
                      .catch((err) => {
                        console.warn('Firestore live sync decrypt error:', err)
                      })
                  },
                  (err) => {
                    console.warn('Firestore multi-device onSnapshot error:', err)
                  }
                )
            })
            .catch((e) => {
              console.warn('Firestore live sync init warning:', e)
            })
        },

        stopLiveSync() {
          if (this.unsubscribe) {
            this.unsubscribe()
            this.unsubscribe = null
          }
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
              const freshHabit =
                (core.state && Array.isArray(core.state.jobs)
                  ? core.state.jobs.find((h) => h.id === habitId)
                  : null) || habit
              self
                .uploadPerHabitBackup(freshHabit)
                .then(resolve)
                .catch((err) => {
                  console.warn('[uploadPerHabitBackupDebounced] error:', err)
                  resolve(null)
                })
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
                    .collection('shared_jobs')
                    .doc(docId)
                    .get()
                    .then((snap) => {
                      const existingData = snap && snap.exists ? snap.data() : null
                      if (
                        !forceUpload &&
                        existingData &&
                        existingData.hashOfdata &&
                        existingData.hashOfdata === dataHash
                      ) {
                        habit._lastUploadedDataHash = dataHash
                        return null
                      }
                      const ownerKey =
                        existingData && existingData.ownerPublicKey
                          ? existingData.ownerPublicKey
                          : habit.sharing.ownerPublicKey || userKey.publicKeyBase64
                      const allowed =
                        existingData && Array.isArray(existingData.allowedPublicKeys)
                          ? [...existingData.allowedPublicKeys]
                          : Array.isArray(habit.sharing.allowedPublicKeys)
                            ? [...habit.sharing.allowedPublicKeys]
                            : []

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

                      if (ownerKey && !allowed.includes(ownerKey)) allowed.push(ownerKey)
                      if (userKey.publicKeyBase64 && !allowed.includes(userKey.publicKeyBase64)) {
                        allowed.push(userKey.publicKeyBase64)
                      }
                      const targetShopPk = String(habit.shopPublicKey || '').trim()
                      if (targetShopPk && !allowed.includes(targetShopPk)) {
                        allowed.push(targetShopPk)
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
                        .collection('shared_jobs')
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
            .then(() => self.db.collection('shared_jobs').doc(docId).get())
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
          if (self.perHabitChatListeners && self.perHabitChatListeners[habitId]) {
            self.perHabitChatListeners[habitId]()
            delete self.perHabitChatListeners[habitId]
          }

          if (habit.sharing.enableChat !== false && habit.enableChat !== false) {
            self.perHabitChatListeners[habitId] = self.subscribeToSharedHabitMessages(
              docId,
              passphrase
            )
          }

          return self
            .init()
            .then(() => {
              const unsub = self.db
                .collection('shared_jobs')
                .doc(docId)
                .onSnapshot(
                  (doc) => {
                    if (!doc.exists) return
                    if (doc.metadata && doc.metadata.hasPendingWrites) return
                    const data = doc.data()
                    if (!data || !data.ciphertext) return

                    const targetJob = core.state.jobs.find(
                      (h) =>
                        (h.sharing &&
                          (h.sharing.docId === docId || h.sharing.collection === docId)) ||
                        h.id === habitId
                    )
                    if (!targetJob) return

                    // Fast pre-decrypt check: if Firestore hashOfdata matches local content hash,
                    // keep using the local copy without decrypting or mutating state
                    const localPayloadBefore = core.getPerHabitPayload(targetJob)
                    const localHashBefore = core.computeDataHash(localPayloadBefore)
                    if (data.hashOfdata && data.hashOfdata === localHashBefore) {
                      targetJob._lastUploadedDataHash = localHashBefore
                      return
                    }

                    self
                      .verifyAndDecryptSharedDocument(docId, data, passphrase)
                      .then((remoteJob) => {
                        if (!remoteJob) return
                        const currentTargetJob = core.state.jobs.find(
                          (h) =>
                            (h.sharing &&
                              (h.sharing.docId === docId || h.sharing.collection === docId)) ||
                            h.id === habitId
                        )
                        if (!currentTargetJob) return

                        const currentLocalPayload = core.getPerHabitPayload(currentTargetJob)
                        const currentLocalHash = core.computeDataHash(currentLocalPayload)
                        const remotePayload = core.getPerHabitPayload({
                          ...currentTargetJob,
                          ...remoteJob,
                          id: currentTargetJob.id
                        })
                        const remoteHash =
                          data.hashOfdata || core.computeDataHash(remotePayload)

                        // Ignore updates where only signature or timestamp changed (no content change)
                        if (
                          currentLocalHash === remoteHash ||
                          core.computeDataHash(remotePayload) === currentLocalHash
                        ) {
                          currentTargetJob._lastUploadedDataHash = currentLocalHash
                          return
                        }

                        // Detect newly added chat messages in job.chat from a different public key
                        const previousChatKeys = new Set(
                          Object.keys(currentTargetJob.chat || {})
                        )
                        const prevBookingStatus = currentTargetJob.booking?.status || ''
                        const prevBookingDecidedAt = currentTargetJob.booking?.decidedAt || 0

                        const syncFields = [
                          'name',
                          'description',
                          'category',
                          'colorTheme',
                          'theBike',
                          'bike',
                          'bikeRecord',
                          'customer',
                          'phone',
                          'email',
                          'services',
                          'maxPrice',
                          'due',
                          'dueAtShop',
                          'booking',
                          'status',
                          ...STATUSES
                        ]
                        syncFields.forEach((f) => {
                          if (remoteJob[f] !== undefined) {
                            currentTargetJob[f] = remoteJob[f]
                          }
                        })
                        core._ensureBikeForJob(currentTargetJob)
                        currentTargetJob.status = getStatus(currentTargetJob)

                        const nextBooking = currentTargetJob.booking
                        if (
                          nextBooking &&
                          (nextBooking.status === 'accepted' || nextBooking.status === 'rejected') &&
                          (nextBooking.status !== prevBookingStatus ||
                            (nextBooking.decidedAt || 0) !== prevBookingDecidedAt) &&
                          nextBooking.decidedByPublicKey !== core.CLIENT_ID
                        ) {
                          core.emitChange('booking_decision_notification', {
                            jobId: currentTargetJob.id,
                            jobName: currentTargetJob.name,
                            booking: { ...nextBooking }
                          })
                        }
                        currentTargetJob.chat = {
                          ...(currentTargetJob.chat || {}),
                          ...(remoteJob.chat || {})
                        }

                        if (remoteJob.chat && typeof remoteJob.chat === 'object') {
                          Object.keys(remoteJob.chat).forEach((chatKey) => {
                            if (!previousChatKeys.has(chatKey)) {
                              const chatEntry = remoteJob.chat[chatKey] || {}
                              const msgWriterKey =
                                chatEntry.senderPublicKey ||
                                chatEntry.writerPublicKey ||
                                data.writerPublicKey ||
                                ''
                              if (
                                msgWriterKey &&
                                msgWriterKey !== core.CLIENT_ID &&
                                (chatEntry.txt || chatEntry.text)
                              ) {
                                core.NotificationService.notifyJobParticipants({
                                  job: currentTargetJob,
                                  jobId: currentTargetJob.id,
                                  docId,
                                  msgId: chatKey,
                                  writerPublicKey: msgWriterKey,
                                  senderName: chatEntry.senderName || 'Participant',
                                  senderRole: chatEntry.senderRole || '',
                                  text: chatEntry.txt || chatEntry.text || '',
                                  timestamp: chatEntry.timestamp || Date.now()
                                })
                              }
                            }
                          })
                        }

                        if (remoteJob.logs) {
                          if (!currentTargetJob.logs) currentTargetJob.logs = {}
                          Object.keys(remoteJob.logs).forEach((dateKey) => {
                            const rLog = remoteJob.logs[dateKey]
                            const lLog = currentTargetJob.logs[dateKey]
                            if (!rLog) return
                            if (!lLog) {
                              currentTargetJob.logs[dateKey] = { ...rLog }
                            } else {
                              currentTargetJob.logs[dateKey] = {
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
                          currentTargetJob.sharing.ownerPublicKey = data.ownerPublicKey
                        }
                        if (Array.isArray(data.allowedPublicKeys)) {
                          currentTargetJob.sharing.allowedPublicKeys = data.allowedPublicKeys
                        }
                        currentTargetJob.sharing.verified = Boolean(
                          data.signature && data.writerPublicKey
                        )

                        const newHashAfterMerge = core.computeDataHash(
                          core.getPerHabitPayload(currentTargetJob)
                        )
                        if (newHashAfterMerge === currentLocalHash) {
                          currentTargetJob._lastUploadedDataHash = newHashAfterMerge
                          return
                        }

                        currentTargetJob.updatedAt = remoteJob.updatedAt || Date.now()
                        currentTargetJob._lastUploadedDataHash = newHashAfterMerge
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
          if (this.perHabitChatListeners && this.perHabitChatListeners[habitId]) {
            this.perHabitChatListeners[habitId]()
            delete this.perHabitChatListeners[habitId]
          }
        },

        stopAllPerHabitLiveSyncs() {
          Object.keys(this.perHabitListeners || {}).forEach((id) => {
            this.stopPerHabitLiveSync(id)
          })
          Object.keys(this.perHabitChatListeners || {}).forEach((id) => {
            this.stopPerHabitLiveSync(id)
          })
        },

        startAllPerHabitLiveSyncs() {
          if (!core.state || !Array.isArray(core.state.jobs)) return
          core.state.jobs.forEach((h) => {
            if (h.sharing && h.sharing.enabled) {
              this.startPerHabitLiveSync(h)
            }
          })
        },

        syncAllSharedHabits() {
          if (!core.state || !Array.isArray(core.state.jobs)) return
          core.state.jobs.forEach((h) => {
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
                return self.db.collection('job_invites').doc(token).set({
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
            .then(() => self.db.collection('job_invites').doc(token).get())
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
                .collection('shared_jobs')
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
                    .collection('shared_jobs')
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
                        .collection('job_invites')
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
                      const localJob = (core.state.jobs || []).find(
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
                const docRef = self.db.collection('shared_jobs').doc(docId)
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
              const colRef = self.db.collection('job_chats').doc(docId).collection('messages')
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

                    const targetJob = (core.state?.jobs || []).find(
                      (h) =>
                        h.id === docId ||
                        (h.sharing &&
                          (h.sharing.docId === docId || h.sharing.collection === docId))
                    )

                    let localChatModified = false
                    validMsgs.forEach((m) => {
                      const msgWriterKey = m.writerPublicKey || m.senderPublicKey || ''
                      if (targetJob && m.msgId && m.text) {
                        if (!targetJob.chat) targetJob.chat = {}
                        if (!targetJob.chat[m.msgId]) {
                          targetJob.chat[m.msgId] = {
                            txt: m.text,
                            senderName: m.senderName || 'Participant',
                            senderRole: m.senderRole || '',
                            senderPublicKey: msgWriterKey,
                            writerPublicKey: msgWriterKey,
                            timestamp: m.timestamp || Date.now(),
                            verified: Boolean(m.verified)
                          }
                          localChatModified = true
                        }
                      }

                      // Trigger notification when a message is posted by a DIFFERENT public key
                      if (msgWriterKey && msgWriterKey !== core.CLIENT_ID) {
                        core.NotificationService.notifyJobParticipants({
                          job: targetJob,
                          jobId: targetJob?.id || docId,
                          docId,
                          msgId: m.msgId,
                          writerPublicKey: msgWriterKey,
                          senderName: m.senderName || 'Participant',
                          senderRole: m.senderRole || '',
                          text: m.text || '',
                          mediaUrl: m.mediaUrl || null,
                          timestamp: m.timestamp || Date.now()
                        })
                      }
                    })

                    if (localChatModified && targetJob) {
                      core.saveState(true)
                    }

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
                (core.state.role === 'shop'
                  ? 'Bike Shop'
                  : core.state.role === 'mechanic'
                    ? 'Mechanic'
                    : core.state.role === 'receptionist'
                      ? 'Receptionist'
                      : 'Customer'),
              senderRole: core.state.role || 'customer',
              senderPublicKey: userKey.publicKeyBase64,
              timestamp: Date.now()
            }

            return core.CryptoKeys.encryptChatMessage(payloadObj, secretKey).then((ciphertext) => {
              const payloadToSign = `${docId}:${msgId}:${ciphertext}`
              return core.CryptoKeys.signPayload(userKey.privateKey, payloadToSign).then((sig) =>
                self.init().then(() =>
                  self.db
                    .collection('job_chats')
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
      },

      LocalLAN: {
        eventSource: null,
        pollTimer: null,
        lastSentCiphertext: null,
        lastUploadedBucketHashes: {},

        getServerUrl() {
          if (typeof localStorage === 'undefined') return ''
          return (localStorage.getItem('bikefix_lan_sync_url') || '').trim().replace(/\/+$/, '')
        },

        setServerUrl(url) {
          const clean = String(url || '').trim().replace(/\/+$/, '')
          if (typeof localStorage !== 'undefined') {
            try {
              if (clean) localStorage.setItem('bikefix_lan_sync_url', clean)
              else localStorage.removeItem('bikefix_lan_sync_url')
            } catch {
              // ignore
            }
          }
          if (core.SyncManager && core.SyncManager.isTargetEnabled('localLan')) {
            this.stopLiveSync()
            if (clean) this.startLiveSync()
          }
          return clean
        },

        getSyncCode() {
          return core.SyncTargets.Firestore.getSyncCode()
        },

        getPairingProof(codeOverride = '') {
          if (typeof localStorage === 'undefined') return null
          const code = String(codeOverride || this.getSyncCode() || '').toUpperCase()
          try {
            const raw = localStorage.getItem(`bikefix_lan_pair_proof_${code}`)
            if (!raw) return null
            const parsed = JSON.parse(raw)
            if (parsed && typeof parsed.grantedAt === 'number' && parsed.ownerSignature) {
              return parsed
            }
          } catch {
            // ignore
          }
          return null
        },

        setPairingProof(proof, codeOverride = '') {
          if (typeof localStorage === 'undefined') return
          const code = String(codeOverride || this.getSyncCode() || '').toUpperCase()
          try {
            if (proof && typeof proof.grantedAt === 'number' && proof.ownerSignature) {
              localStorage.setItem(`bikefix_lan_pair_proof_${code}`, JSON.stringify(proof))
            } else {
              localStorage.removeItem(`bikefix_lan_pair_proof_${code}`)
            }
          } catch {
            // ignore
          }
        },

        async createPairingProof(codeOverride = '') {
          const code = String(codeOverride || this.getSyncCode() || '').toUpperCase()
          const kp = await core.CryptoKeys.getOrCreateUserKeyPair()
          const grantedAt = Date.now()
          const proofPayload = JSON.stringify({ type: 'lan_pair', code, grantedAt })
          const ownerSignature = await core.CryptoKeys.signPayload(kp.privateKey, proofPayload)
          const proof = { grantedAt, ownerSignature }
          this.setPairingProof(proof, code)
          return proof
        },

        testConnection(urlOverride = '') {
          const base = String(urlOverride || this.getServerUrl() || '')
            .trim()
            .replace(/\/+$/, '')
          if (!base) return Promise.reject(new Error('LAN sync server URL is required'))
          return fetch(`${base}/health`).then((res) => {
            if (!res.ok) throw new Error(`LAN server responded with HTTP ${res.status}`)
            return res.json()
          })
        },

        uploadBackup(encryptedData, bucket = '') {
          const base = this.getServerUrl()
          if (!base) return Promise.resolve(null)
          if (typeof encryptedData !== 'string' || !encryptedData.startsWith('ENC:')) {
            return Promise.reject(
              new Error('Zero-knowledge LAN sync requires AES-256-GCM ENC: ciphertext.')
            )
          }
          const code = String(this.getSyncCode() || '').toUpperCase()
          const updatedAt = Date.now()
          const sigPayload = JSON.stringify({
            code,
            ...(bucket ? { bucket } : {}),
            ciphertext: encryptedData,
            updatedAt
          })
          const pairingProof = this.getPairingProof(code)
          this.lastSentCiphertext = encryptedData

          const targetUrl = bucket
            ? `${base}/workshop_sync/${encodeURIComponent(code)}/${encodeURIComponent(bucket)}`
            : `${base}/workshop_sync/${encodeURIComponent(code)}`

          return core.CryptoKeys.getOrCreateUserKeyPair().then((kp) =>
            core.CryptoKeys.signPayload(kp.privateKey, sigPayload).then((signature) =>
              fetch(targetUrl, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  ciphertext: encryptedData,
                  writerId: core.CLIENT_ID || '',
                  writerPublicKey: kp.publicKeyBase64,
                  signature,
                  updatedAt,
                  ...(pairingProof ? { pairingProof } : {})
                })
              }).then((res) => {
                if (!res.ok) throw new Error(`LAN sync upload failed (HTTP ${res.status})`)
                return res.json()
              })
            )
          )
        },

        uploadShardedBuckets(payload, passphrase, forceAll = false) {
          const self = this
          const run = async () => {
            const base = self.getServerUrl()
            if (!base || !passphrase) return []
            const buckets = core.splitPayloadIntoBuckets(payload)
            if (!self.lastUploadedBucketHashes) self.lastUploadedBucketHashes = {}
            const results = []
            for (const bucketName of SYNC_BUCKETS) {
              const bucketObj = buckets[bucketName]
              const hash = core.computeDataHash(bucketObj)
              if (!forceAll && self.lastUploadedBucketHashes[bucketName] === hash) {
                continue
              }
              const prevHash = self.lastUploadedBucketHashes[bucketName]
              self.lastUploadedBucketHashes[bucketName] = hash
              try {
                const encrypted = await core.E2EE.encrypt(bucketObj, passphrase)
                const res = await self.uploadBackup(encrypted, bucketName)
                results.push({ bucket: bucketName, res })
              } catch (err) {
                self.lastUploadedBucketHashes[bucketName] = prevHash
                throw err
              }
            }
            return results
          }
          const next = (self._uploadChain || Promise.resolve()).then(run, run)
          self._uploadChain = next.catch(() => {})
          return next
        },

        downloadShardedBuckets() {
          const base = this.getServerUrl()
          if (!base) return Promise.resolve(null)
          const code = String(this.getSyncCode() || '').toUpperCase()
          return fetch(`${base}/workshop_sync/${encodeURIComponent(code)}/buckets`).then((res) => {
            if (res.status === 404) return null
            if (!res.ok) throw new Error(`LAN sharded download failed (HTTP ${res.status})`)
            return res.json().then((data) => {
              if (!data) return null
              const out = {}
              SYNC_BUCKETS.forEach((b) => {
                if (data.buckets && data.buckets[b] && data.buckets[b].ciphertext) {
                  out[b] = data.buckets[b].ciphertext
                }
              })
              if (Object.keys(out).length > 0) return { sharded: true, buckets: out }
              if (data.legacyCiphertext) return { sharded: false, ciphertext: data.legacyCiphertext }
              return null
            })
          })
        },

        downloadBackup() {
          const base = this.getServerUrl()
          if (!base) return Promise.resolve(null)
          const code = this.getSyncCode()
          return fetch(`${base}/workshop_sync/${encodeURIComponent(code)}`).then((res) => {
            if (res.status === 404) return null
            if (!res.ok) throw new Error(`LAN sync download failed (HTTP ${res.status})`)
            return res.json().then((data) => (data && data.ciphertext ? data.ciphertext : null))
          })
        },

        _applyIncomingCiphertext(ciphertext, writerId, bucket = '') {
          if (!ciphertext || typeof ciphertext !== 'string' || !ciphertext.startsWith('ENC:')) {
            return Promise.resolve(false)
          }
          if (writerId && writerId === core.CLIENT_ID) return Promise.resolve(false)
          if (ciphertext === this.lastSentCiphertext) return Promise.resolve(false)
          const passphrase = core.SyncManager?.settings?.passphrase || ''
          if (!passphrase) return Promise.resolve(false)

          return core.E2EE.decrypt(ciphertext, passphrase)
            .then((decoded) => {
              if (!decoded) return false
              const remotePayload =
                bucket && SYNC_BUCKETS.includes(bucket)
                  ? core.assembleBucketsIntoPayload({ [bucket]: decoded })
                  : decoded
              const currentLocal = core.getPayloadFromState()
              const merged = core.mergeStatePayloads(currentLocal, remotePayload)
              const beforeHash = core.computeDataHash(currentLocal)
              const afterHash = core.computeDataHash(merged)
              if (afterHash !== beforeHash) {
                core.applyPayloadToState(merged)
                core.saveState(true)
                core.emitChange('multi_device_sync', {
                  target: 'localLan',
                  bucket: bucket || 'all',
                  syncCode: this.getSyncCode()
                })
                return true
              }
              return false
            })
            .catch(() => false)
        },

        startLiveSync() {
          this.stopLiveSync()
          const base = this.getServerUrl()
          if (!base) return
          const code = this.getSyncCode()
          if (typeof EventSource !== 'undefined') {
            try {
              const es = new EventSource(`${base}/workshop_sync/${encodeURIComponent(code)}/events`)
              es.onmessage = (evt) => {
                try {
                  const data = JSON.parse(evt.data || '{}')
                  this._applyIncomingCiphertext(data.ciphertext, data.writerId, data.bucket || '')
                } catch {
                  // ignore malformed SSE event
                }
              }
              this.eventSource = es
              return
            } catch {
              // Fall back to lightweight LAN polling
            }
          }
          this.pollTimer = setInterval(() => {
            this.downloadShardedBuckets()
              .then((res) => {
                if (!res) return
                if (res.sharded && res.buckets) {
                  Object.entries(res.buckets).forEach(([b, ct]) => {
                    this._applyIncomingCiphertext(ct, '', b)
                  })
                } else if (res.ciphertext) {
                  this._applyIncomingCiphertext(res.ciphertext, '', '')
                }
              })
              .catch(() => {})
          }, 5000)
        },

        stopLiveSync() {
          if (this.eventSource) {
            try {
              this.eventSource.close()
            } catch {
              // ignore
            }
            this.eventSource = null
          }
          if (this.pollTimer) {
            clearInterval(this.pollTimer)
            this.pollTimer = null
          }
        }
      }
    }
  }

  _setupSyncManager() {
    const core = this
    let initialEnabledTargets = []
    let initialPassphrase = ''
    try {
      if (typeof localStorage !== 'undefined') {
        initialEnabledTargets = JSON.parse(localStorage.getItem('habitual_sync_targets') || '[]')
        initialPassphrase = localStorage.getItem('habitual_sync_passphrase') || ''
      }
    } catch (e) {
      initialEnabledTargets = []
      initialPassphrase = ''
    }

    this.SyncManager = {
      settings: {
        enabledTargets: Array.isArray(initialEnabledTargets) ? initialEnabledTargets : [],
        passphrase: initialPassphrase
      },
      writeDebounceTimer: null,

      saveSyncSettings() {
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(
              'habitual_sync_targets',
              JSON.stringify(this.settings.enabledTargets)
            )
            localStorage.setItem('habitual_sync_passphrase', this.settings.passphrase || '')
          } catch (e) {
            // ignore
          }
        }
      },

      isTargetEnabled(targetName) {
        return Array.isArray(this.settings.enabledTargets)
          ? this.settings.enabledTargets.includes(targetName)
          : false
      },

      postToFirestoreIfReady() {
        const self = this
        const passphrase = self.settings.passphrase
        const existingCode = core.SyncTargets.Firestore.getExistingSyncCode()
        if (!passphrase || !existingCode) {
          return Promise.resolve()
        }
        const currentPayload = core.getPayloadFromState()
        const currentHash = core.computeDataHash(currentPayload)
        if (
          Array.isArray(core.state.remoteHashHistory) &&
          core.state.remoteHashHistory.includes(currentHash)
        ) {
          return Promise.resolve()
        }
        return core.E2EE.encrypt(currentPayload, passphrase)
          .then((encryptedData) => {
            if (!encryptedData || !encryptedData.startsWith('ENC:')) {
              return Promise.reject(
                new Error(
                  'Zero-bypass encryption error: Outbound payload must be AES-256-GCM encrypted.'
                )
              )
            }
            return core.SyncTargets.Firestore.uploadBackup(encryptedData)
          })
          .catch((err) => {
            console.warn('Firestore direct post error:', err)
          })
      },

      toggleTarget(targetName, enable, options = {}) {
        const idx = this.settings.enabledTargets.indexOf(targetName)
        if (enable && idx === -1) {
          this.settings.enabledTargets.push(targetName)
        } else if (!enable && idx !== -1) {
          this.settings.enabledTargets.splice(idx, 1)
        }
        this.saveSyncSettings()

        if (targetName === 'firestore') {
          if (enable) {
            if (!options.skipAutoSync) {
              // Always pull & merge BEFORE any upload so a new device joining an existing
              // sync code downloads the shop profile & jobs instead of overwriting them!
              this.pullAndMergeAll({ detectConflicts: true })
                .catch(() => {})
                .finally(() => {
                  if (this.isTargetEnabled('firestore')) {
                    core.SyncTargets.Firestore.startLiveSync()
                  }
                })
            }
          } else {
            core.SyncTargets.Firestore.stopLiveSync()
          }
        } else if (targetName === 'localLan' && core.SyncTargets.LocalLAN) {
          if (enable) {
            if (!options.skipAutoSync) {
              core.SyncTargets.LocalLAN.startLiveSync()
              this.pullAndMergeAll({ detectConflicts: true }).catch(() => {})
            }
          } else {
            core.SyncTargets.LocalLAN.stopLiveSync()
          }
        }
      },

      updatePassphrase(newPassphrase) {
        const self = this
        const trimmed = (newPassphrase || '').trim()
        if (!trimmed) {
          return Promise.reject(
            new Error('Master Passphrase cannot be empty for zero-knowledge encryption.')
          )
        }

        const currentPayload = core.getPayloadFromState()
        const beforeHash = core.computeDataHash(currentPayload)
        let generatedCiphertext = null

        return core.E2EE.encrypt(currentPayload, trimmed)
          .then((ciphertext) => {
            if (!ciphertext || !ciphertext.startsWith('ENC:')) {
              throw new Error('Re-encryption failed: Output is not valid ENC: ciphertext.')
            }
            generatedCiphertext = ciphertext
            return core.E2EE.decrypt(ciphertext, trimmed)
          })
          .then((decryptedPayload) => {
            const afterHash = core.computeDataHash(decryptedPayload)
            if (beforeHash !== afterHash) {
              throw new Error(
                `Hash mismatch after re-encryption (${beforeHash} !== ${afterHash})`
              )
            }
            self.settings.passphrase = trimmed
            self.saveSyncSettings()
            if (core.E2EE && core.E2EE._keyCache) {
              core.E2EE._keyCache.clear()
            }
            if (self.isTargetEnabled('firestore') || self.isTargetEnabled('localLan')) {
              // Pull & merge first so a new device entering an existing channel's passphrase
              // inherits the remote shop profile instead of overwriting it with empty local state.
              return self.pullAndMergeAll({ detectConflicts: true })
            }
            return Promise.resolve()
          })
          .then(() => ({ success: true, hash: beforeHash, ciphertext: generatedCiphertext }))
      },

      setPassphrase(passphrase) {
        if (!passphrase || !String(passphrase).trim()) {
          this.settings.passphrase = ''
          this.saveSyncSettings()
          return Promise.resolve()
        }
        return this.updatePassphrase(passphrase)
      },

      setFirestoreSyncCode(code) {
        if (core.SyncTargets && core.SyncTargets.Firestore) {
          return core.SyncTargets.Firestore.setSyncCode(code)
        }
        return ''
      },

      setFirestoreEnabled(enable, options = {}) {
        this.toggleTarget('firestore', Boolean(enable), options)
      },

      getDevicePairingLink(customCode, customPassphrase) {
        const code =
          (customCode || '').trim() ||
          (core.SyncTargets && core.SyncTargets.Firestore
            ? core.SyncTargets.Firestore.getSyncCode()
            : '')
        const pass =
          (customPassphrase || '').trim() || (this.settings && this.settings.passphrase) || ''
        if (!code || !pass) return ''
        const origin =
          typeof window !== 'undefined' && window.location && window.location.origin
            ? window.location.origin
            : ''
        const lanUrl =
          this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN
            ? core.SyncTargets.LocalLAN.getServerUrl()
            : ''
        const lanProof =
          lanUrl && core.SyncTargets?.LocalLAN
            ? core.SyncTargets.LocalLAN.getPairingProof(code)
            : null
        const lanPart = lanUrl ? `&lan=${encodeURIComponent(lanUrl)}` : ''
        const proofPart = lanProof
          ? `&lp=${encodeURIComponent(JSON.stringify(lanProof))}`
          : ''
        return `${origin}/sync#sync?code=${encodeURIComponent(code)}&pass=${encodeURIComponent(pass)}${lanPart}${proofPart}`
      },

      pairDevice(syncCode, passphrase, lanServerUrl = '', lanPairingProof = null) {
        const cleanCode = String(syncCode || '').trim().toUpperCase()
        const cleanPass = String(passphrase || '').trim()
        const cleanLan = String(lanServerUrl || '').trim()
        if (!cleanCode || !cleanPass) {
          return Promise.reject(new Error('Both Sync Code and Master Passphrase are required'))
        }
        this.settings.passphrase = cleanPass
        if (core.E2EE && core.E2EE._keyCache) {
          core.E2EE._keyCache.clear()
        }
        const formattedCode = this.setFirestoreSyncCode(cleanCode)
        if (cleanLan && core.SyncTargets?.LocalLAN) {
          core.SyncTargets.LocalLAN.setServerUrl(cleanLan)
          if (lanPairingProof) {
            core.SyncTargets.LocalLAN.setPairingProof(lanPairingProof, formattedCode)
          }
          this.toggleTarget('localLan', true, { skipAutoSync: true })
        } else {
          if (typeof localStorage !== 'undefined') {
            try {
              localStorage.setItem('habitual_firestore_share_mode', 'true')
            } catch (e) {
              // ignore
            }
          }
          this.setFirestoreEnabled(true, { skipAutoSync: true })
        }
        this.saveSyncSettings()
        return this.pullAndMergeAll({ detectConflicts: true }).then((res) => {
          if (this.isTargetEnabled('firestore') && core.SyncTargets?.Firestore?.startLiveSync) {
            core.SyncTargets.Firestore.startLiveSync()
          }
          if (this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN?.startLiveSync) {
            core.SyncTargets.LocalLAN.startLiveSync()
          }
          return {
            ...res,
            syncCode: formattedCode
          }
        })
      },

      broadcastWriteDebounced(payload, delayMs = 300) {
        const self = this
        if (self.writeDebounceTimer) {
          clearTimeout(self.writeDebounceTimer)
        }
        return new Promise((resolve) => {
          self.writeDebounceTimer = setTimeout(() => {
            self.writeDebounceTimer = null
            self.broadcastWrite(payload).then(resolve).catch(resolve)
          }, delayMs)
        })
      },

      broadcastWrite(payload, options = {}) {
        const self = this
        const targets = self.settings.enabledTargets || []
        const passphrase = self.settings.passphrase
        const targetPayload = payload || core.getPayloadFromState()
        const currentHash = core.computeDataHash(targetPayload)

        if (
          (targets.includes('firestore') || targets.includes('localLan')) &&
          (!passphrase || !String(passphrase).trim())
        ) {
          return Promise.resolve()
        }

        const isDuplicateInHistory =
          !options.force &&
          Array.isArray(core.state.remoteHashHistory) &&
          core.state.remoteHashHistory.includes(currentHash)

        const prepareDataPromise = passphrase
          ? core.E2EE.encrypt(targetPayload, passphrase)
          : Promise.resolve(JSON.stringify(targetPayload))

        return prepareDataPromise.then((encryptedOrPlainText) => {
          const promises = []
          if (targets.includes('firestore') && !isDuplicateInHistory) {
            if (!passphrase || !encryptedOrPlainText.startsWith('ENC:')) {
              return Promise.reject(
                new Error(
                  'Zero-bypass encryption error: Outbound cloud payload must be encrypted with Master Passphrase.'
                )
              )
            }
            promises.push(
              core.SyncTargets.Firestore.uploadBackup(encryptedOrPlainText).catch((e) => {
                console.warn('Firestore Sync Write Warning:', e)
              })
            )
          }
          if (targets.includes('localLan') && core.SyncTargets?.LocalLAN && !isDuplicateInHistory) {
            if (!passphrase || !encryptedOrPlainText.startsWith('ENC:')) {
              return Promise.reject(
                new Error(
                  'Zero-bypass encryption error: Outbound LAN payload must be encrypted with Master Passphrase.'
                )
              )
            }
            promises.push(
              core.SyncTargets.LocalLAN.uploadShardedBuckets(targetPayload, passphrase).catch(
                (e) => {
                  console.warn('Local LAN Sync Write Warning:', e)
                }
              )
            )
          }
          return Promise.all(promises)
        })
      },

      pullAndMergeAll(options = {}) {
        const self = this
        const targets = self.settings.enabledTargets || []
        const passphrase = self.settings.passphrase
        if (targets.length === 0) return Promise.resolve({ merged: false })

        const pullPromises = []
        if (targets.includes('firestore')) {
          pullPromises.push(core.SyncTargets.Firestore.downloadBackup().catch(() => null))
        }
        if (targets.includes('localLan') && core.SyncTargets?.LocalLAN) {
          pullPromises.push(core.SyncTargets.LocalLAN.downloadShardedBuckets().catch(() => null))
        }

        return Promise.all(pullPromises).then((results) => {
          const validSnapshots = results.filter((r) => r !== null && r !== undefined)
          if (validSnapshots.length === 0) {
            return self.broadcastWrite(core.getPayloadFromState(), { force: true }).then(() => ({
              merged: false,
              uploadedLocal: true
            }))
          }

          const decodePromises = validSnapshots.map((raw) => {
            if (raw && typeof raw === 'object' && raw.sharded && raw.buckets) {
              if (!passphrase) {
                return Promise.reject(
                  new Error(
                    'Sharded backup is encrypted (ENC:), but no Master Passphrase is set.'
                  )
                )
              }
              const entries = Object.entries(raw.buckets)
              return Promise.all(
                entries.map(([bucketName, ct]) => {
                  if (typeof ct !== 'string' || !ct.startsWith('ENC:')) {
                    return Promise.reject(
                      new Error(`Unencrypted bucket "${bucketName}" rejected.`)
                    )
                  }
                  return core.E2EE.decrypt(ct, passphrase).then((dec) => [bucketName, dec])
                })
              ).then((pairs) => core.assembleBucketsIntoPayload(Object.fromEntries(pairs)))
            }
            const rawStr = raw && typeof raw === 'object' ? raw.ciphertext : raw
            if (typeof rawStr === 'string' && rawStr.startsWith('ENC:')) {
              if (!passphrase) {
                return Promise.reject(
                  new Error(
                    'Cloud backup is encrypted (ENC:), but no Master Passphrase is set.'
                  )
                )
              }
              return core.E2EE.decrypt(rawStr, passphrase)
            }
            return Promise.reject(
              new Error(
                'Unencrypted cloud payload rejected. Zero-knowledge encryption required.'
              )
            )
          })

          return Promise.all(decodePromises).then((decodedPayloads) => {
            const initialLocal = core.getPayloadFromState()
            let currentMerged = initialLocal
            const initialHash = core.computeDataHash(currentMerged)
            let detectedConflicts = null

            decodedPayloads.forEach((remotePayload) => {
              if (remotePayload) {
                const rHash = core.computeDataHash(remotePayload)
                if (rHash) {
                  if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                  if (!core.state.remoteHashHistory.includes(rHash)) {
                    core.state.remoteHashHistory.push(rHash)
                    if (core.state.remoteHashHistory.length > 50) {
                      core.state.remoteHashHistory.shift()
                    }
                  }
                }
                const nextMerged = core.mergeStatePayloads(currentMerged, remotePayload)
                if (options.detectConflicts && !detectedConflicts) {
                  detectedConflicts = core.detectSyncProfileConflicts(
                    initialLocal,
                    remotePayload,
                    nextMerged
                  )
                }
                currentMerged = nextMerged
              }
            })

            const finalHash = core.computeDataHash(currentMerged)
            const hasChanges = finalHash !== initialHash
            if (hasChanges) {
              core.applyPayloadToState(currentMerged)
              core.saveState(true)
              core.emitChange('multi_device_sync', { hasChanges: true })
            }
            if (detectedConflicts) {
              core.pendingProfileConflicts = detectedConflicts
              core.emitChange('profile_conflict', { conflicts: detectedConflicts })
            }

            const allRemotesHaveFinalHash =
              decodedPayloads.length > 0 &&
              decodedPayloads.every((p) => core.computeDataHash(p) === finalHash)

            // Defer overwriting remote shop profile while the user chooses between conflicting
            // shopName / openingHours values; resolveProfileConflicts() will broadcast the winner!
            if (!allRemotesHaveFinalHash && !detectedConflicts) {
              return self.broadcastWrite(currentMerged, { force: true }).then(() => ({
                merged: true,
                hasChanges,
                conflicts: null
              }))
            }
            return { merged: true, hasChanges, conflicts: detectedConflicts }
          })
        })
      }
    }
  }
}

export const localFirst = new LocalFirstCore()
export default localFirst
