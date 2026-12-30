import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'
import riderNavigation from '../core/riderNavigation.js'
import riderPlacesStore from '../core/riderPlacesStore.js'
import {
  buildContextNavigationSections,
  getContextNavigationSignature,
  renderContextNavigationMenu
} from '../views/contextNavigation.js'

export function createTestContextMenuApp(overrides = {}) {
  const menuEl = document.createElement('div')
  menuEl.className = 'context-nav-menu'
  menuEl.setAttribute('data-testid', 'nav-more-menu')
  menuEl.setAttribute('role', 'menu')
  const actions = new Map()
  let lastSignature = ''

  menuEl.addEventListener('click', (event) => {
    const itemEl = event.target?.closest?.('[role="menuitem"]')
    if (!itemEl || itemEl.tagName !== 'BUTTON') return
    const itemId = itemEl.getAttribute('data-menu-item-id') || ''
    const handler = actions.get(itemId)
    if (typeof handler === 'function') handler(event)
  })

  return {
    ...overrides,
    contextMenuEl: menuEl,
    _pageContextMenuItems: [],
    setPageContextMenuItems(items = []) {
      this._pageContextMenuItems = Array.isArray(items) ? items : []
      const sections = buildContextNavigationSections(localFirst, this._pageContextMenuItems)
      actions.clear()
      ;[...sections.baseItems, ...sections.extraItems].forEach((item) => {
        if (typeof item.onClick === 'function') {
          actions.set(item.id, item.onClick)
        }
      })
      const nextSignature = getContextNavigationSignature(sections.baseItems, sections.extraItems)
      if (nextSignature !== lastSignature) {
        lastSignature = nextSignature
        renderContextNavigationMenu(menuEl, sections)
      }
    }
  }
}

export function resetTestEnv() {
  localFirst.clearSubscribers()
  localStorage.clear()
  if (
    typeof window !== 'undefined' &&
    window.location &&
    window.history &&
    typeof window.history.replaceState === 'function' &&
    (window.location.hash || window.location.search)
  ) {
    try {
      window.history.replaceState(null, '', window.location.pathname || '/')
    } catch {
      // ignore non-DOM environments
    }
  }
  CryptoKeys._cachedKeyPair = null
  CryptoKeys._inFlightKeyPairPromise = null
  CryptoKeys._cachedBookingKeyPair = null
  CryptoKeys._inFlightBookingKeyPromise = null
  if (localFirst.SyncTargets?.Firestore) {
    if (typeof localFirst.SyncTargets.Firestore.stopShopBookingInboxListener === 'function') {
      localFirst.SyncTargets.Firestore.stopShopBookingInboxListener()
    }
    localFirst.SyncTargets.Firestore.db = null
  }
  localFirst.resetState()
  riderNavigation.reset({ clearSubscribers: true })
  riderPlacesStore.reset({ clearSubscribers: true })
}
