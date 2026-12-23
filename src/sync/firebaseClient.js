import { STORAGE_KEYS } from '../core/constants.js'

const FIREBASE_CONFIG = {
  apiKey: 'AIzaSyCn21vUBcaJn5MxXYJb5NbyoMr8XV1gjP8',
  authDomain: 'bikefix-248611.firebaseapp.com',
  projectId: 'bikefix-248611',
  storageBucket: 'bikefix-248611.appspot.com',
  messagingSenderId: '472007851446',
  appId: '1:472007851446:web:e6cd7d1b36344b01079517'
}

let cachedAdapter = null
let cachedDbPromise = null
let cachedServerTimestampFn = null
let emulatorAttached = false

function isUnitTestEnv() {
  return Boolean(
    (typeof process !== 'undefined' && process.env && process.env.VITEST) ||
      (typeof window !== 'undefined' && window.__VITEST__)
  )
}

function wrapDocSnapshot(snap) {
  return {
    id: snap.id,
    exists: snap.exists(),
    data: () => snap.data(),
    metadata: snap.metadata || { hasPendingWrites: false, fromCache: false }
  }
}

function wrapQuerySnapshot(snap) {
  const wrappedDocs = (snap.docs || []).map(wrapDocSnapshot)
  return {
    docs: wrappedDocs,
    empty: snap.empty,
    size: snap.size,
    metadata: snap.metadata || { hasPendingWrites: false, fromCache: false },
    forEach: (cb) => wrappedDocs.forEach(cb)
  }
}

function buildFirestoreAdapter(rawDb, fsMod) {
  const {
    collection,
    doc,
    getDoc,
    getDocs,
    setDoc,
    updateDoc,
    deleteDoc,
    onSnapshot,
    query,
    where
  } = fsMod

  function createDocRefAdapter(docRef) {
    return {
      id: docRef.id,
      collection(subColName) {
        return createCollectionRefAdapter(collection(docRef, subColName))
      },
      get() {
        return getDoc(docRef).then(wrapDocSnapshot)
      },
      set(data, options) {
        return options ? setDoc(docRef, data, options) : setDoc(docRef, data)
      },
      update(data) {
        return updateDoc(docRef, data)
      },
      delete() {
        return deleteDoc(docRef)
      },
      onSnapshot(onNext, onError, options) {
        return options
          ? onSnapshot(docRef, options, (snap) => onNext(wrapDocSnapshot(snap)), onError)
          : onSnapshot(docRef, (snap) => onNext(wrapDocSnapshot(snap)), onError)
      }
    }
  }

  function createQueryAdapter(qRef) {
    return {
      where(field, op, value) {
        return createQueryAdapter(query(qRef, where(field, op, value)))
      },
      get() {
        return getDocs(qRef).then(wrapQuerySnapshot)
      },
      onSnapshot(onNext, onError, options) {
        return options
          ? onSnapshot(qRef, options, (snap) => onNext(wrapQuerySnapshot(snap)), onError)
          : onSnapshot(qRef, (snap) => onNext(wrapQuerySnapshot(snap)), onError)
      }
    }
  }

  function createCollectionRefAdapter(colRef) {
    return {
      doc(docId) {
        return createDocRefAdapter(docId ? doc(colRef, docId) : doc(colRef))
      },
      where(field, op, value) {
        return createQueryAdapter(query(colRef, where(field, op, value)))
      },
      get() {
        return getDocs(colRef).then(wrapQuerySnapshot)
      },
      onSnapshot(onNext, onError, options) {
        return options
          ? onSnapshot(colRef, options, (snap) => onNext(wrapQuerySnapshot(snap)), onError)
          : onSnapshot(colRef, (snap) => onNext(wrapQuerySnapshot(snap)), onError)
      }
    }
  }

  return {
    _raw: rawDb,
    collection(colName) {
      return createCollectionRefAdapter(collection(rawDb, colName))
    }
  }
}

export function getFirestoreDbAsync() {
  if (isUnitTestEnv()) {
    return Promise.reject(new Error('Firestore not available in unit test environment'))
  }
  if (cachedAdapter) return Promise.resolve(cachedAdapter)
  if (cachedDbPromise) return cachedDbPromise

  cachedDbPromise = Promise.all([import('firebase/app'), import('firebase/firestore')])
    .then(([appMod, fsMod]) => {
      cachedServerTimestampFn = fsMod.serverTimestamp
      const firebaseApp =
        appMod.getApps().length > 0 ? appMod.getApp() : appMod.initializeApp(FIREBASE_CONFIG)
      const rawDb = fsMod.getFirestore(firebaseApp)

      if (
        !emulatorAttached &&
        typeof window !== 'undefined' &&
        window.location &&
        (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
        (window.__USE_FIRESTORE_EMULATOR__ ||
          (typeof localStorage !== 'undefined' &&
            localStorage.getItem(STORAGE_KEYS.USE_EMULATOR) === 'true') ||
          new URLSearchParams(window.location.search).get('emulator') === '1')
      ) {
        try {
          fsMod.connectFirestoreEmulator(rawDb, '127.0.0.1', 8080)
          emulatorAttached = true
        } catch {
          // Emulator already attached or not available
        }
      }

      cachedAdapter = buildFirestoreAdapter(rawDb, fsMod)
      return cachedAdapter
    })
    .catch((err) => {
      cachedDbPromise = null
      throw err
    })

  return cachedDbPromise
}

export function getFirestoreDb() {
  if (isUnitTestEnv()) {
    throw new Error('Firestore not available in unit test environment')
  }
  return cachedAdapter
}

export function getServerTimestamp() {
  try {
    return typeof cachedServerTimestampFn === 'function' ? cachedServerTimestampFn() : Date.now()
  } catch {
    return Date.now()
  }
}
