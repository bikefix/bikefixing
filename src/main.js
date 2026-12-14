import './assets/main.css'

import SimpleIDB from './simpleIDB.js'
import { createRouter } from './router/index.js'
import { CryptoKeys, E2EE } from './crypto.js'
import localFirst from './localFirst.js'
import { renderAppShellHtml } from './app/appShellHtml.js'
import { gbpFormatter } from './app/appHelpers.js'
import { getPublicShops } from './app/publicShops.js'
import { mountAppChrome } from './app/chrome.js'
import { initApp } from './app/bootstrap.js'

export { localFirst, CryptoKeys, E2EE }

export function asyncUser(field = 'uid') {
  return localFirst.loadStateAsync().then(() =>
    CryptoKeys.getOrCreateUserKeyPair().then((kp) => {
      const uid = (kp && kp.publicKeyBase64) || localFirst.CLIENT_ID
      const localUser = {
        uid,
        role: localFirst.state.role,
        displayName:
          localFirst.state.profile?.displayName ||
          (localFirst.isWorkshopStaffRole() ? 'Workshop' : 'Rider'),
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
  asyncUser,
  SimpleIDB,
  fs: null,
  _pageContextMenuItems: [],
  setPageContextMenuItems(items = []) {
    this._pageContextMenuItems = Array.isArray(items) ? items : []
    if (typeof this._syncChrome === 'function') {
      this._syncChrome()
    }
  },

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
    return getPublicShops(this, cb)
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

    root.innerHTML = renderAppShellHtml()

    mountAppChrome(root, this)

    const outlet = root.querySelector('#router-outlet')
    this.router = createRouter(outlet, this)
    return this.router.resolve()
  }
}

initApp(app, asyncUser)
