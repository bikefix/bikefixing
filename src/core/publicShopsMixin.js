import { CryptoKeys, E2EE } from '../crypto.js'
import {
  normalizeGeohash,
  encodeGeohash,
  getDistanceBetweenGeohashesKm
} from './geoPricing.js'
import { COLLECTIONS, SIGNING_CONTRACTS } from './constants.js'
import { createInitialState } from './stateSchema.js'

export class PublicShopsMethods {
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
        await db.collection(COLLECTIONS.SHOP_PUBLIC).doc(bundle.shopId).set(bundle, { merge: true })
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
    const payloadStr = SIGNING_CONTRACTS.deletePublicShop(shopId, timestamp)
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
        const cachedList = await simpleIdb.get(COLLECTIONS.SHOP_PUBLIC)
        if (Array.isArray(cachedList)) {
          await simpleIdb.set(
            COLLECTIONS.SHOP_PUBLIC,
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
      const doc = await db.collection(COLLECTIONS.SHOP_PUBLIC).doc(cleanId).get()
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
        const cachedList = await simpleIdb.get(COLLECTIONS.SHOP_PUBLIC)
        if (Array.isArray(cachedList)) {
          const nextList = cachedList.filter((b) => b && b.shopId !== cleanId)
          removedFromIdb = nextList.length !== cachedList.length
          if (removedFromIdb) {
            await simpleIdb.set(COLLECTIONS.SHOP_PUBLIC, nextList)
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
        const cachedList = await simpleIdb.get(COLLECTIONS.SHOP_PUBLIC)
        if (Array.isArray(cachedList)) {
          cachedList.forEach((b) => {
            if (b && b.shopId && b.shopId !== ownShopId) cachedShopIds.add(b.shopId)
          })
          const remaining = ownShopId
            ? cachedList.filter((b) => b && b.shopId === ownShopId)
            : []
          await simpleIdb.set(COLLECTIONS.SHOP_PUBLIC, remaining)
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
        const cachedList = await simpleIdb.get(COLLECTIONS.SHOP_PUBLIC)
        const nextList = Array.isArray(cachedList)
          ? cachedList.filter((b) => b && b.shopId !== cleanId)
          : []
        nextList.push(bundle)
        await simpleIdb.set(COLLECTIONS.SHOP_PUBLIC, nextList)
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

}
