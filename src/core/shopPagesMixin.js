import { CryptoKeys } from '../crypto.js'
import {
  DEFAULT_SHOP_ID,
  DEFAULT_SHOP_NAME,
  DEFAULT_SHOP_PUBLIC_KEY,
  normalizeGeohash
} from './geoPricing.js'
import { COLLECTIONS } from './constants.js'
import { createInitialState } from './stateSchema.js'

export class ShopPagesMethods {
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

  getVerifiedShopPages(shopId = null, extraPages = [], expectedPublicKey = '') {
    const pages = this.getShopPages(shopId, extraPages)
    const pk = String(expectedPublicKey || '').trim()
    if (!pk) return pages
    return pages.filter((sp) => this._checkOrQueueShopItemVerification('page', sp, pk))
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

    if (this.isWorkshopStaffRole() && this.state?.profile?.shopId) {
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

  /**
   * Locate the default 'bikefix' public shop bundle.
   * Always matches the pinned DEFAULT_SHOP_PUBLIC_KEY first (cryptographic identity).
   * In local emulator / Vitest environments only, falls back to matching shop_bikefix
   * so ephemeral-key tests can exercise the default-shop storefront.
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

  async _publishShopPageToFirestore(page) {
    if (!page || !page.id) return
    try {
      if (!this.SyncTargets?.Firestore) await this.ensureSyncReady()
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
      await db.collection(COLLECTIONS.SHOP_PAGES).doc(page.id).set(docToWrite, { merge: true })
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
      this.emitChange(COLLECTIONS.SHOP_PAGES, { pageId: pageToStore.id })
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
    this.emitChange(COLLECTIONS.SHOP_PAGES, { pageId, deleted: true })
    if (existing) {
      this._publishShopPageToFirestore({
        ...existing,
        published: false,
        updatedAt: Date.now()
      })
    }
  }

}
