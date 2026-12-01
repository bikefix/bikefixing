import { initializeApp, getApps, getApp } from 'firebase/app'
import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  doc,
  getDoc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  onSnapshot,
  serverTimestamp
} from 'firebase/firestore'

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
let emulatorAttached = false

function wrapDocSnapshot(snap) {
  return {
    id: snap.id,
    exists: snap.exists(),
    data: () => snap.data(),
    metadata: snap.metadata || { hasPendingWrites: false }
  }
}

function wrapQuerySnapshot(snap) {
  const wrappedDocs = (snap.docs || []).map(wrapDocSnapshot)
  return {
    docs: wrappedDocs,
    empty: snap.empty,
    size: snap.size,
    metadata: snap.metadata || { hasPendingWrites: false },
    forEach: (cb) => wrappedDocs.forEach(cb)
  }
}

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
    onSnapshot(onNext, onError) {
      return onSnapshot(docRef, (snap) => onNext(wrapDocSnapshot(snap)), onError)
    }
  }
}

function createCollectionRefAdapter(colRef) {
  return {
    doc(docId) {
      return createDocRefAdapter(docId ? doc(colRef, docId) : doc(colRef))
    },
    get() {
      return getDocs(colRef).then(wrapQuerySnapshot)
    },
    onSnapshot(onNext, onError) {
      return onSnapshot(colRef, (snap) => onNext(wrapQuerySnapshot(snap)), onError)
    }
  }
}

export function getFirebaseApp() {
  return getApps().length > 0 ? getApp() : initializeApp(FIREBASE_CONFIG)
}

export function getFirestoreDb() {
  if (
    (typeof process !== 'undefined' && process.env && process.env.VITEST) ||
    (typeof window !== 'undefined' && window.__VITEST__)
  ) {
    throw new Error('Firestore not available in unit test environment')
  }
  if (cachedAdapter) return cachedAdapter
  const app = getFirebaseApp()
  const rawDb = getFirestore(app)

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
      connectFirestoreEmulator(rawDb, '127.0.0.1', 8080)
      emulatorAttached = true
    } catch {
      // Emulator already attached or not available
    }
  }

  cachedAdapter = {
    _raw: rawDb,
    collection(colName) {
      return createCollectionRefAdapter(collection(rawDb, colName))
    }
  }
  return cachedAdapter
}

export function getServerTimestamp() {
  try {
    return serverTimestamp()
  } catch {
    return Date.now()
  }
}
