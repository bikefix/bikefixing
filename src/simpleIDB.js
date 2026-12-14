import { logger } from './core/logger.js'
function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      return reject(new Error('IndexedDB is not supported in this browser'))
    }
    const request = indexedDB.open('bfDatabase')
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains('bfStore')) {
        db.createObjectStore('bfStore')
      }
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

// Initialize database store on load
openDB().catch((e) => logger.error('SimpleIDB init error:', e))

export default {
  getItem(key, cb) {
    return this.get(key, cb)
  },

  async getAll(letter, cb) {
    const range = IDBKeyRange.bound(letter, String.fromCharCode(letter.charCodeAt(0) + 1))
    const db = await openDB()
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction('bfStore', 'readonly')
        const st = tx.objectStore('bfStore')
        const aRequest = st.getAll(range)
        aRequest.onsuccess = () => {
          if (cb) cb(aRequest.result)
          resolve(aRequest.result)
        }
        aRequest.onerror = () => reject(aRequest.error)
      } catch (e) {
        reject(e)
      }
    })
  },

  async get(key, cb) {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction('bfStore', 'readonly')
        const st = tx.objectStore('bfStore')
        const kRequest = st.getAllKeys()
        kRequest.onsuccess = () => {
          if (kRequest.result.find((k) => k == key)) {
            const gRequest = st.get(key)
            gRequest.onsuccess = () => {
              if (cb) cb(gRequest.result)
              resolve(gRequest.result)
            }
            gRequest.onerror = () => reject(gRequest.error)
          } else {
            if (cb) {
              resolve(cb())
            } else {
              resolve(true)
            }
          }
        }
        kRequest.onerror = () => reject(kRequest.error)
      } catch (e) {
        reject(e)
      }
    })
  },

  async set(key, value) {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('bfStore', 'readwrite')
      const st = tx.objectStore('bfStore')
      const sRequest = st.put(value, key)
      sRequest.onsuccess = () => resolve(true)
      sRequest.onerror = () => reject(sRequest.error)
    })
  },

  async remove(key) {
    const db = await openDB()
    return new Promise((resolve, reject) => {
      const tx = db.transaction('bfStore', 'readwrite')
      const st = tx.objectStore('bfStore')
      const rRequest = st.delete(key)
      rRequest.onsuccess = () => resolve(true)
      rRequest.onerror = () => reject(rRequest.error)
    })
  },

  clear() {
    return new Promise((resolve, reject) => {
      const delRequest = indexedDB.deleteDatabase('bfDatabase')
      delRequest.onsuccess = () => resolve(true)
      delRequest.onerror = () => reject(delRequest.error)
    })
  },

  setItem(key, value) {
    return this.set(key, value)
  },

  x(key, value) {
    return this.et(key, value)
  },

  et(key, value) {
    if (value === undefined) {
      return this.get(key, () => null)
    } else if (typeof value === 'function') {
      return this.get(key, value)
    } else if (value === null) {
      return this.remove(key)
    } else {
      return this.set(key, value)
    }
  },

  removeItem(key) {
    return this.remove(key)
  }
}
