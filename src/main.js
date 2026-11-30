import './assets/main.css'

import SimpleIDB from './simpleIDB.js'
import store, { deepEqual } from './store.js'
import { createRouter } from './router/index.js'
import { CryptoKeys, E2EE } from './crypto.js'
import localFirst from './localFirst.js'
import { renderSelectedShopFooter } from './views/viewUtils.js'
import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'

export { deepEqual, localFirst, CryptoKeys, E2EE }

firebase.initializeApp({
  apiKey: 'AIzaSyCn21vUBcaJn5MxXYJb5NbyoMr8XV1gjP8',
  authDomain: 'bikefix-248611.firebaseapp.com',
  projectId: 'bikefix-248611',
  storageBucket: 'bikefix-248611.appspot.com',
  messagingSenderId: '472007851446',
  appId: '1:472007851446:web:e6cd7d1b36344b01079517'
})

const fs = firebase.firestore()
if (
  typeof window !== 'undefined' &&
  window.location &&
  (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') &&
  (window.__USE_FIRESTORE_EMULATOR__ ||
    (typeof localStorage !== 'undefined' &&
      localStorage.getItem('bikefix_use_firestore_emulator') === 'true') ||
    new URLSearchParams(window.location.search).get('emulator') === '1')
) {
  try {
    fs.useEmulator('127.0.0.1', 8080)
  } catch (e) {
    // Emulator already attached or not available
  }
}

const gbpFormatter = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP'
})

export async function getSearchAdapter(apiKey, nodes) {
  const { default: TypesenseInstantSearchAdapter } = await import('typesense-instantsearch-adapter')
  return new TypesenseInstantSearchAdapter({
    server: {
      apiKey,
      nodes
    },
    additionalSearchParameters: {
      query_by: 'name, phone, email, theBikeMake, theBikeModel, theServices'
    }
  })
}

export function asyncUser(field = 'uid') {
  return localFirst.loadStateAsync().then(() =>
    CryptoKeys.getOrCreateUserKeyPair().then((kp) => {
      const uid = (kp && kp.publicKeyBase64) || localFirst.CLIENT_ID
      const localUser = {
        uid,
        role: localFirst.state.role,
        displayName:
          localFirst.state.profile?.displayName ||
          (localFirst.state.role === 'shop'
            ? 'Bike Shop'
            : localFirst.state.role === 'customer'
              ? 'Customer'
              : ''),
        ...(localFirst.state.profile || {})
      }
      if (localFirst.hasRole()) {
        app.user = localUser
      }
      if (!field || field === 'uid' || localUser[field]) {
        return localUser
      }
      return SimpleIDB.get('user').then((cached) => {
        if (cached && typeof cached === 'object' && cached[field]) {
          return { ...localUser, ...cached }
        }
        return localUser
      })
    })
  )
}

export const app = {
  user: false,
  localFirst,
  CryptoKeys,
  E2EE,
  store,
  asyncUser,
  SimpleIDB,
  fs,
  deepEqual,
  getSearchAdapter,

  money(c) {
    if (typeof c === 'string') {
      c = c.replace('£', '')
    }
    return gbpFormatter.format(+(c || 0))
  },

  price(services = []) {
    if (services.length) {
      return this.money(
        services.reduce((a, b) => {
          return +a + +b.price * +b.num
        }, 0)
      )
    }
    return this.money(0)
  },

  getPublicShops(cb = () => {}) {
    let unsub = null
    try {
      unsub = fs.collection('shop_public').onSnapshot(
        (snapshot) => {
          const shops = []
          snapshot.forEach((doc) => {
            const d = doc.data() || {}
            if (d.shopId || doc.id) {
              shops.push({ shopId: doc.id, ...d })
            }
          })
          SimpleIDB.set('shop_public', shops).catch(() => {})
          if (cb) cb(shops)
        },
        () => {
          // Offline or permission fallback
        }
      )
    } catch {
      // ignore if Firestore not initialized
    }

    SimpleIDB.get('shop_public')
      .then((cached) => {
        if (Array.isArray(cached) && cached.length > 0 && cb) {
          cb(cached)
        }
      })
      .catch(() => {})

    return () => {
      if (typeof unsub === 'function') unsub()
    }
  },

  fg(bg) {
    const c = bg.substring(1)
    const rgb = parseInt(c, 16)
    const r = (rgb >> 16) & 0xff
    const g = (rgb >> 8) & 0xff
    const b = (rgb >> 0) & 0xff
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b
    return luma > 128 ? '#000' : '#FFF'
  },

  mount(selector) {
    if (this._mounted) return
    this._mounted = true
    const root = document.querySelector(selector)
    if (!root) return

    root.innerHTML = `
      <div class="app-shell">
        <main class="app-main">
          <div class="app-container">
            <header class="app-header">
              <a href="/" class="logo">
                <img alt="bikefix logo" class="logo" src="/bikefix.png" width="300" height="125" />
              </a>
              <nav class="app-nav">
                <a href="/jobs" class="btn btn-secondary btn-sm">#</a>
              </nav>
            </header>
            <div id="router-outlet"></div>
          </div>
        </main>
        <footer
          id="selected-shop-footer"
          class="app-footer selected-shop-footer"
          data-testid="selected-shop-footer"
          aria-live="polite"
          style="display: none;"
        ></footer>
      </div>
    `

    const footerEl = root.querySelector('#selected-shop-footer')
    const syncFooter = () => renderSelectedShopFooter(footerEl, localFirst)
    syncFooter()
    if (typeof window !== 'undefined') {
      window.addEventListener('bikefix-route-change', syncFooter)
    }
    localFirst.subscribe((detail) => {
      if (
        !detail ||
        detail.type === 'selected_shop' ||
        detail.type === 'apply' ||
        detail.type === 'multi_device_sync' ||
        detail.type === 'shop_pages' ||
        detail.type === 'role'
      ) {
        syncFooter()
      }
    })

    const outlet = root.querySelector('#router-outlet')
    this.router = createRouter(outlet, this)
    this.router.resolve()
  }
}

if (typeof window !== 'undefined') {
  window.app = app
  window.HabitualCore = localFirst
}

localFirst.loadState()
if (localFirst.hasRole()) {
  app.user = {
    uid: localFirst.CLIENT_ID,
    role: localFirst.state.role,
    displayName:
      localFirst.state.profile?.displayName ||
      (localFirst.state.role === 'shop'
        ? 'Bike Shop Owner'
        : localFirst.state.role === 'mechanic'
          ? 'Mechanic'
          : localFirst.state.role === 'receptionist'
            ? 'Receptionist'
            : 'Customer')
  }
}

// Mount immediately using local-first state (zero network dependency)
app.mount('#app')

// Register PWA Service Worker & handle install prompt
if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    window.__BIKEFIX_INSTALL_PROMPT__ = e
    window.dispatchEvent(new CustomEvent('bikefix-install-available'))
  })

  if ('serviceWorker' in navigator && !window.location.search.includes('emulator=1')) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {})
    })
  }
}

asyncUser()
  .then((user) => {
    if (user && 'ts_key' in user && 'ts_nodes' in user) {
      getSearchAdapter(user.ts_key, user.ts_nodes)
        .then((adapter) => {
          app.jobSearch = adapter
        })
        .catch(() => {})
    }
    if (localFirst.hasRole()) {
      app.user = user
    }
    if (
      localFirst.SyncManager &&
      typeof localFirst.SyncManager.isTargetEnabled === 'function' &&
      localFirst.SyncManager.settings.passphrase
    ) {
      const hasFs = localFirst.SyncManager.isTargetEnabled('firestore')
      const hasLan = localFirst.SyncManager.isTargetEnabled('localLan')
      if (hasFs) {
        localFirst.SyncTargets.Firestore.startLiveSync()
      }
      if (hasLan && localFirst.SyncTargets.LocalLAN) {
        localFirst.SyncTargets.LocalLAN.startLiveSync()
      }
      if (hasFs || hasLan) {
        localFirst.SyncManager.pullAndMergeAll().catch(() => {})
      }
    }
    localFirst.SyncTargets.Firestore.startAllPerHabitLiveSyncs()
  })
  .catch((e) => {
    console.warn('Local-first startup note:', e)
  })
