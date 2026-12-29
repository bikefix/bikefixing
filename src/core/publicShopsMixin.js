import { CryptoKeys, E2EE } from '../crypto.js'
import {
  normalizeGeohash,
  encodeGeohash,
  getDistanceBetweenGeohashesKm
} from './geoPricing.js'
import { COLLECTIONS, SIGNING_CONTRACTS, STORAGE_KEYS } from './constants.js'
import { createInitialState } from './stateSchema.js'
import { formatUserError } from './errorMessages.js'
import { normalizeLanSyncDiscovery } from './lanDiscovery.js'

const PUBLIC_SHOP_INLINE_MAX_CHARS = 680000
const PUBLIC_SHOP_CHUNK_SIZE_CHARS = 620000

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
      ...(bundle.currency && String(bundle.currency).trim().toUpperCase() !== 'GBP'
        ? { currency: String(bundle.currency).trim().toUpperCase() }
        : {}),
      ...(bundle.bookingEncryptionPublicKey
        ? { bookingEncryptionPublicKey: String(bundle.bookingEncryptionPublicKey).trim() }
        : {}),
      ...(bundle.instantBookingEnabled !== undefined
        ? { instantBookingEnabled: Boolean(bundle.instantBookingEnabled) }
        : {}),
      ...(bundle.instantBookingSince
        ? { instantBookingSince: String(bundle.instantBookingSince).trim() }
        : {}),
      ...(Number(bundle.instantBookingUpdatedAt) > 0
        ? { instantBookingUpdatedAt: Number(bundle.instantBookingUpdatedAt) }
        : {}),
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
    const currency = String(this.state?.profile?.currency || '').trim().toUpperCase()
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
    let bookingKeyPair
    if (
      this.state?.profile?.bookingEncryptionPrivateKeyJwk &&
      this.state?.profile?.bookingEncryptionPublicKey
    ) {
      bookingKeyPair = await CryptoKeys.importBookingKeyPair({
        privateKeyJwk: this.state.profile.bookingEncryptionPrivateKeyJwk,
        publicKeySpki: this.state.profile.bookingEncryptionPublicKey
      }).catch(() => CryptoKeys.getOrCreateBookingKeyPair())
    } else {
      bookingKeyPair = await CryptoKeys.getOrCreateBookingKeyPair()
    }
    const bookingEncryptionPublicKey = bookingKeyPair.publicKeyBase64
    if (
      this.state?.profile &&
      (this.state.profile.bookingEncryptionPublicKey !== bookingEncryptionPublicKey ||
        this.state.profile.bookingEncryptionPrivateKeyJwk !== bookingKeyPair.privateKeyJwk)
    ) {
      this.state.profile.bookingEncryptionPublicKey = bookingEncryptionPublicKey
      this.state.profile.bookingEncryptionPrivateKeyJwk = bookingKeyPair.privateKeyJwk
      stateUpdatedWithSigs = true
    }

    if (stateUpdatedWithSigs) {
      this.saveState(true)
    }

    const instantPolicy =
      typeof this.getInstantBookingPolicy === 'function'
        ? this.getInstantBookingPolicy()
        : {
            enabled: Boolean(this.state?.profile?.instantBookingEnabled),
            since: String(this.state?.profile?.instantBookingSince || '').trim(),
            updatedAt: Number(this.state?.profile?.instantBookingUpdatedAt || 0) || 0
          }

    const baseBundle = {
      type: 'bikefix_shop_public',
      encrypted: false,
      shopId,
      shopName,
      geohash,
      openingHours,
      phone,
      ...(currency && /^[A-Z]{3}$/.test(currency) && currency !== 'GBP' ? { currency } : {}),
      bookingEncryptionPublicKey,
      instantBookingEnabled: Boolean(instantPolicy.enabled),
      ...(instantPolicy.since ? { instantBookingSince: instantPolicy.since } : {}),
      ...(instantPolicy.updatedAt > 0 ? { instantBookingUpdatedAt: instantPolicy.updatedAt } : {}),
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

  async hydratePublicShopBundle(rawBundle, dbOverride = null) {
    if (!rawBundle || typeof rawBundle !== 'object') return rawBundle
    if (
      !rawBundle.chunked ||
      !rawBundle.chunkPrefix ||
      !Number.isInteger(Number(rawBundle.chunkCount)) ||
      Number(rawBundle.chunkCount) <= 0
    ) {
      return rawBundle
    }
    const shopId = String(rawBundle.shopId || '').trim()
    const chunkCount = Number(rawBundle.chunkCount)
    const db = dbOverride || (await this.SyncTargets.Firestore.init().catch(() => null))
    if (!db || !shopId) return rawBundle

    const chunksCol = db.collection(COLLECTIONS.SHOP_PUBLIC).doc(shopId).collection('chunks')
    const snaps = await Promise.all(
      Array.from({ length: chunkCount }, (_, i) =>
        chunksCol.doc(`${rawBundle.chunkPrefix}_${i}`).get()
      )
    )
    const parts = []
    for (let i = 0; i < snaps.length; i++) {
      const snap = snaps[i]
      const cData = snap && snap.exists ? snap.data() : null
      if (
        !cData ||
        typeof cData.data !== 'string' ||
        (rawBundle.ownerPublicKey && cData.ownerPublicKey !== rawBundle.ownerPublicKey)
      ) {
        return rawBundle
      }
      parts.push(cData.data)
    }
    try {
      const parsed = JSON.parse(parts.join(''))
      return {
        ...rawBundle,
        pages: Array.isArray(parsed.pages) ? parsed.pages : [],
        publicParts: Array.isArray(parsed.publicParts) ? parsed.publicParts : []
      }
    } catch {
      return rawBundle
    }
  }

  async publishPublicShopShare(options = {}) {
    const bundle = await this.buildPublicShopShareBundle()
    const maxInlineChars = Number(options.maxInlineChars) || PUBLIC_SHOP_INLINE_MAX_CHARS
    const chunkSize = Math.max(1024, Number(options.chunkSize) || PUBLIC_SHOP_CHUNK_SIZE_CHARS)
    let syncedToCloud = false
    let syncError = ''
    let chunked = false
    let chunkCount = 0
    let attemptedChunkWrite = false
    let serializedLen = 0
    let activeDocRef = null
    try {
      const db = await this.SyncTargets.Firestore.init()
      if (db && bundle.shopId) {
        const docRef = db.collection(COLLECTIONS.SHOP_PUBLIC).doc(bundle.shopId)
        activeDocRef = docRef
        const serializedBundle = JSON.stringify(bundle)
        serializedLen = serializedBundle.length
        if (serializedLen <= maxInlineChars) {
          await docRef.set(
            {
              ...bundle,
              chunked: false,
              chunkCount: 0,
              chunkPrefix: '',
              publicPartCount: Array.isArray(bundle.publicParts) ? bundle.publicParts.length : 0,
              pageCount: Array.isArray(bundle.pages) ? bundle.pages.length : 0
            },
            { merge: true }
          )
        } else {
          const kp = await CryptoKeys.getOrCreateUserKeyPair()
          const payloadStr = JSON.stringify({
            pages: bundle.pages || [],
            publicParts: bundle.publicParts || []
          })
          const slices = []
          for (let i = 0; i < payloadStr.length; i += chunkSize) {
            slices.push(payloadStr.slice(i, i + chunkSize))
          }
          const chunkPrefix = `pub_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
          const chunksCol = docRef.collection('chunks')
          attemptedChunkWrite = true
          for (let i = 0; i < slices.length; i++) {
            const slice = slices[i]
            const chunkSig = await CryptoKeys.signPayload(
              kp.privateKey,
              `shop_public_chunk:${bundle.shopId}:${chunkPrefix}:${i}:${slice}`
            )
            await chunksCol.doc(`${chunkPrefix}_${i}`).set({
              shopId: bundle.shopId,
              ownerPublicKey: bundle.ownerPublicKey,
              chunkPrefix,
              index: i,
              total: slices.length,
              data: slice,
              signature: chunkSig,
              updatedAt: bundle.updatedAt
            })
          }
          attemptedChunkWrite = false
          await docRef.set(
            {
              ...bundle,
              pages: [],
              publicParts: [],
              chunked: true,
              chunkPrefix,
              chunkCount: slices.length,
              publicPartCount: Array.isArray(bundle.publicParts) ? bundle.publicParts.length : 0,
              pageCount: Array.isArray(bundle.pages) ? bundle.pages.length : 0
            },
            { merge: true }
          )
          chunked = true
          chunkCount = slices.length
        }
        syncedToCloud = true
        if (this.state && this.state.profile) {
          this.state.profile.lastPublicPublishAt = bundle.updatedAt
          this.saveState()
          this.emitChange('public_shop_published', { shopId: bundle.shopId })
        }
        if (typeof this.startShopBookingInboxListener === 'function') {
          this.startShopBookingInboxListener(bundle.shopId).catch(() => {})
        }
      } else {
        syncError = 'Cloud Firestore is unavailable right now.'
      }
    } catch (err) {
      const isPermError =
        err?.code === 'permission-denied' ||
        /missing or insufficient permissions|permission[-_ ]denied/i.test(
          String(err?.message || err || '')
        )
      if (isPermError && activeDocRef && typeof activeDocRef.get === 'function') {
        const existingSnap = await activeDocRef.get().catch(() => null)
        const existingData = existingSnap && existingSnap.exists ? existingSnap.data() || {} : null
        if (
          existingData &&
          existingData.ownerPublicKey &&
          existingData.ownerPublicKey !== bundle.ownerPublicKey
        ) {
          syncError = `This shop ID ("${bundle.shopId}") is already published under a different device's ECDSA signing key. Restore an encrypted backup with the original Shop Signing Key (or sync from the original Owner device), remove the old listing if the key was lost, or choose a different Shop Name.`
        } else if (attemptedChunkWrite) {
          const approxKb = Math.max(1, Math.round(serializedLen / 1024))
          syncError = `Chunked storefront write to shop_public/${bundle.shopId}/chunks was rejected by Firestore rules (${approxKb} KB bundle). Deploy the latest firestore.rules and Cloud Functions (firebase deploy --only firestore:rules,functions), or reduce image sizes so the storefront fits inline.`
        } else if (existingData && existingData.shopId && existingData.shopId !== bundle.shopId) {
          syncError = `Existing cloud record shop_public/${bundle.shopId} has a mismatched shopId ("${existingData.shopId}") and cannot be updated.`
        } else {
          syncError = formatUserError(err, { kind: 'channel' })
        }
      } else {
        syncError = formatUserError(err, { kind: 'channel' })
      }
    }
    return {
      ...bundle,
      syncedToCloud,
      syncError,
      chunked,
      chunkCount,
      readiness: this.getMapListingReadiness()
    }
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

  async callCloudFunction(functionName, data = {}, options = {}) {
    const fetchFn = options.fetchImpl || (typeof fetch === 'function' ? fetch : null)
    if (!fetchFn) {
      throw new Error('Network fetch is unavailable.')
    }
    const url = options.url || this.getCloudFunctionUrl(functionName)
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data })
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
        `Cloud Function ${functionName} failed (HTTP ${res.status}).`
      const err = new Error(errMsg)
      if (parsed?.error?.status) err.code = parsed.error.status
      err.httpStatus = res.status
      throw err
    }
    return parsed?.result !== undefined ? parsed.result : parsed || {}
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
        return await this.hydratePublicShopBundle({ shopId: cleanId, ...data }, db)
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
    if (this.isWorkshopStaffRole()) return false
    if (!bundle || !bundle.shopId || !bundle.ownerPublicKey) return false
    const res = await this.verifyPublicShopShareBundle(bundle, bundle.ownerPublicKey)
    if (!res.valid || res.publicParts.length === 0) return false
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) this.state.parts = []
    if (!Array.isArray(this.state.shopPages)) this.state.shopPages = []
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
      const idx = this.state.shopPages.findIndex((existing) => existing && existing.id === sp.id)
      if (idx >= 0) this.state.shopPages[idx] = sp
      else this.state.shopPages.push(sp)
    })

    this.setSelectedShop(bundle.shopId, bundle.ownerPublicKey, res.pages, {
      shopId: bundle.shopId,
      shopName: bundle.shopName || '',
      openingHours: bundle.openingHours || '',
      phone: bundle.phone || '',
      geohash: bundle.geohash || '',
      bookingEncryptionPublicKey: String(bundle.bookingEncryptionPublicKey || '').trim(),
      instantBookingEnabled: Boolean(bundle.instantBookingEnabled),
      instantBookingSince: String(bundle.instantBookingSince || '').trim(),
      instantBookingUpdatedAt: Number(bundle.instantBookingUpdatedAt || 0) || 0,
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
    if (this.isWorkshopStaffRole()) {
      return { imported: false, shopId: '', partCount: 0 }
    }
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
    const label = String(loc.locationLabel || '').trim()
    return {
      geohash: normalizeGeohash(loc.geohash || '', 8),
      ...(label ? { locationLabel: label } : {}),
      autoUpdateOnVisit: Boolean(loc.autoUpdateOnVisit),
      autoDownloadNearby: Boolean(loc.autoDownloadNearby),
      radiusKm: Number(loc.radiusKm) > 0 ? Number(loc.radiusKm) : 15,
      updatedAt: typeof loc.updatedAt === 'number' ? loc.updatedAt : 0
    }
  }

  setCustomerLocation(updates = {}) {
    if (!this.state) this.state = createInitialState()
    const curr = this.getCustomerLocation()
    const nextGeohash =
      updates.geohash !== undefined
        ? normalizeGeohash(updates.geohash, 8)
        : curr.geohash
    const nextLabel =
      updates.locationLabel !== undefined
        ? String(updates.locationLabel || '').trim()
        : nextGeohash !== curr.geohash
          ? ''
          : String(curr.locationLabel || '').trim()
    const next = {
      geohash: nextGeohash,
      ...(nextLabel ? { locationLabel: nextLabel } : {}),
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
    const ownShopId = this.isWorkshopStaffRole() ? this.getActiveShopId() : ''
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
          email: '',
          publicKey: '',
          verifiedShop: false,
          verifiedCustomerCount: 0,
          instantBookingEnabled: false,
          instantBookingSince: '',
          instantBookingUpdatedAt: 0,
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
      if (b.email) entry.email = String(b.email)
      if (b.ownerPublicKey) entry.publicKey = String(b.ownerPublicKey)
      entry.verifiedCustomerCount = Math.max(
        entry.verifiedCustomerCount,
        Number(b.verifiedCustomerCount || 0) || 0
      )
      entry.verifiedShop =
        entry.verifiedShop || Boolean(b.verifiedShop) || entry.verifiedCustomerCount >= 3
      if (b.instantBookingEnabled !== undefined) {
        entry.instantBookingEnabled = Boolean(b.instantBookingEnabled)
      }
      if (b.instantBookingSince) {
        entry.instantBookingSince = String(b.instantBookingSince).trim()
      }
      if (Number(b.instantBookingUpdatedAt) > 0) {
        entry.instantBookingUpdatedAt = Number(b.instantBookingUpdatedAt)
      }
      const bundleParts = Array.isArray(b.publicParts)
        ? b.publicParts.filter((p) => p && p.customerSelectable !== false)
        : []
      entry.publicPartCount = Math.max(entry.publicPartCount, bundleParts.length)
      const bundlePages = Array.isArray(b.pages)
        ? b.pages
        : Array.isArray(b.publicPages)
          ? b.publicPages
          : []
      entry.cachedPagesCount = Math.max(entry.cachedPagesCount, bundlePages.length)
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
   * Build a standard Bikefix v3 JSON backup payload from one or all cached bike shops,
   * in the exact same format as `getPayloadFromState()` so it can be imported directly
   * via "Import Backup File" as your own workshop data.
   */
  exportCachedShopsAsBackupPayload(shopIds = null, idbPublicShops = []) {
    const allCached = this.getCachedShops(idbPublicShops)
    const wantedSet =
      typeof shopIds === 'string' && shopIds.trim()
        ? new Set([shopIds.trim()])
        : Array.isArray(shopIds) && shopIds.length > 0
          ? new Set(shopIds.map((s) => String(s || '').trim()).filter(Boolean))
          : null

    const targetShops = wantedSet
      ? allCached.filter((s) => wantedSet.has(s.shopId))
      : allCached

    if (targetShops.length === 0) return null

    const targetIds = new Set(targetShops.map((s) => s.shopId))
    const primaryShop = targetShops[0]
    const now = Date.now()

    const partsById = new Map()
    const addCleanPart = (rawPart, fallbackShopId) => {
      if (!rawPart || typeof rawPart !== 'object') return
      const shopId = String(rawPart.shopId || fallbackShopId || primaryShop.shopId).trim()
      if (!targetIds.has(shopId)) return
      const cleanRaw = { ...rawPart, shopId }
      delete cleanRaw.ownerPublicKey
      delete cleanRaw.signature
      const serialized = this._serializePart(cleanRaw)
      if (!serialized) return
      delete serialized.ownerPublicKey
      delete serialized.signature
      const prev = partsById.get(serialized.id)
      if (!prev || (serialized.updatedAt || 0) >= (prev.updatedAt || 0)) {
        partsById.set(serialized.id, serialized)
      }
    }

    const pagesById = new Map()
    const addCleanPage = (rawPage, fallbackShopId, fallbackShopName) => {
      if (!rawPage || typeof rawPage !== 'object') return
      const shopId = String(rawPage.shopId || fallbackShopId || primaryShop.shopId).trim()
      if (!targetIds.has(shopId)) return
      const cleanRaw = {
        ...rawPage,
        shopId,
        shopName: rawPage.shopName || fallbackShopName || primaryShop.shopName || '',
        published: rawPage.published !== false
      }
      delete cleanRaw.ownerPublicKey
      delete cleanRaw.signature
      const serialized = this._serializeShopPage(cleanRaw)
      if (!serialized) return
      delete serialized.ownerPublicKey
      delete serialized.signature
      const prev = pagesById.get(serialized.id)
      if (!prev || (serialized.updatedAt || 0) >= (prev.updatedAt || 0)) {
        pagesById.set(serialized.id, serialized)
      }
    }

    targetShops.forEach((shop) => {
      const b = shop._bundle
      if (b && Array.isArray(b.publicParts)) {
        b.publicParts.forEach((p) => addCleanPart(p, shop.shopId))
      }
      const bundlePages =
        b && Array.isArray(b.pages)
          ? b.pages
          : b && Array.isArray(b.publicPages)
            ? b.publicPages
            : []
      bundlePages.forEach((sp) => addCleanPage(sp, shop.shopId, shop.shopName))
    })

    ;(this.state?.parts || []).forEach((p) => {
      if (p && targetIds.has(p.shopId)) addCleanPart(p, p.shopId)
    })
    ;(this.state?.shopPages || []).forEach((sp) => {
      if (sp && targetIds.has(sp.shopId)) addCleanPage(sp, sp.shopId, primaryShop.shopName)
    })

    return {
      version: 3,
      updatedAt: now,
      exportedFromCache: true,
      role: 'shop',
      profile: {
        displayName: '',
        ownerName: '',
        staffNames: { mechanic: [], receptionist: [] },
        roleNames: {},
        shopName: primaryShop.shopName || '',
        shopId: primaryShop.shopId || '',
        phone: primaryShop.phone || '',
        email: primaryShop.email || '',
        openingHours: primaryShop.openingHours || '',
        geohash: normalizeGeohash(primaryShop.geohash || '', 8)
      },
      selectedShopId: '',
      selectedShopPublicKey: '',
      customerLocation: {
        geohash: '',
        autoUpdateOnVisit: false,
        autoDownloadNearby: false,
        radiusKm: 15,
        updatedAt: 0
      },
      bikes: [],
      deletedBikeIds: [],
      parts: Array.from(partsById.values()),
      privateParts: {},
      deletedPartIds: [],
      shopPages: Array.from(pagesById.values()),
      deletedShopPageIds: [],
      jobs: [],
      deletedJobIds: [],
      updateLog: [],
      remoteHashHistory: [],
      selectedJobId: 'all',
      selectedYear: this.CURRENT_YEAR,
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
      }
    }
  }

  /**
   * Inspect a decoded Bikefix backup payload and return item counts / presence flags
   * for each importable category so the user can choose which sections to import.
   */
  summarizeBackupPayload(payload) {
    if (!payload || typeof payload !== 'object') return null
    const p = payload.profile && typeof payload.profile === 'object' ? payload.profile : {}
    const staffCount =
      (Array.isArray(p.staffNames?.mechanic) ? p.staffNames.mechanic.length : 0) +
      (Array.isArray(p.staffNames?.receptionist) ? p.staffNames.receptionist.length : 0)
    const hasProfile = Boolean(
      String(p.shopName || '').trim() ||
        String(p.displayName || '').trim() ||
        String(p.ownerName || '').trim() ||
        String(p.phone || '').trim() ||
        String(p.email || '').trim() ||
        String(p.openingHours || '').trim() ||
        String(p.geohash || '').trim() ||
        staffCount > 0 ||
        (p.roleNames && typeof p.roleNames === 'object' && Object.keys(p.roleNames).length > 0)
    )
    const partsCount = Array.isArray(payload.parts) ? payload.parts.filter(Boolean).length : 0
    const pagesCount = Array.isArray(payload.shopPages)
      ? payload.shopPages.filter(Boolean).length
      : 0
    const bikesCount = Array.isArray(payload.bikes) ? payload.bikes.filter(Boolean).length : 0
    const customersCount = Array.isArray(payload.customers)
      ? payload.customers.filter(Boolean).length
      : 0
    const rawJobs = Array.isArray(payload.jobs)
      ? payload.jobs
      : Array.isArray(payload.habits)
        ? payload.habits
        : []
    const jobsCount = rawJobs.filter(Boolean).length
    const hasSettings = Boolean(
      payload.selectedShopId ||
        payload.customerLocation?.geohash ||
        payload.allPreferences ||
        payload.dayBoundaryMode ||
        payload.showQuickLogOnStartup !== undefined ||
        payload.backgroundSync !== undefined
    )
    const ss =
      payload.syncSettings && typeof payload.syncSettings === 'object'
        ? payload.syncSettings
        : null
    const hasSyncSettings = Boolean(
      ss &&
        (String(ss.syncCode || '').trim() ||
          String(ss.lanServerUrl || '').trim() ||
          Boolean(ss.lanSyncDiscovery?.serverUrl) ||
          (Array.isArray(ss.lanSyncDiscovery?.addresses) &&
            ss.lanSyncDiscovery.addresses.length > 0) ||
          (Array.isArray(ss.enabledTargets) && ss.enabledTargets.length > 0))
    )
    const kp =
      payload.shopOwnerKeypair && typeof payload.shopOwnerKeypair === 'object'
        ? payload.shopOwnerKeypair
        : null
    const hasSigningKey = Boolean(kp && kp.privateKeyJwk && kp.publicKeySpki)
    return {
      exportedFromCache: Boolean(payload.exportedFromCache),
      shopName: String(p.shopName || '').trim(),
      ownerName: String(p.ownerName || p.displayName || '').trim(),
      hasProfile,
      staffCount,
      partsCount,
      pagesCount,
      bikesCount,
      customersCount,
      jobsCount,
      hasSettings,
      hasSyncSettings,
      hasSigningKey,
      syncCode: String(ss?.syncCode || '').trim()
    }
  }

  /**
   * Import a Bikefix JSON backup payload (either a personal backup or a downloaded cached-shop
   * backup) with optional per-section selection:
   * `{ profile, parts, pages, bikes, jobs, settings, syncSettings }`.
   */
  importBackupPayload(importedPayload, sections = null) {
    if (!importedPayload || typeof importedPayload !== 'object') {
      throw new Error('Invalid backup payload.')
    }
    const sel = {
      profile: sections ? Boolean(sections.profile) : true,
      parts: sections ? Boolean(sections.parts) : true,
      pages: sections ? Boolean(sections.pages) : true,
      bikes: sections ? Boolean(sections.bikes) : true,
      customers: sections
        ? sections.customers !== undefined
          ? Boolean(sections.customers)
          : Boolean(sections.bikes || sections.jobs)
        : true,
      jobs: sections ? Boolean(sections.jobs) : true,
      settings: sections ? Boolean(sections.settings) : true,
      syncSettings: sections ? Boolean(sections.syncSettings) : Boolean(importedPayload.syncSettings),
      signingKey: sections
        ? Boolean(sections.signingKey)
        : Boolean(importedPayload.shopOwnerKeypair?.privateKeyJwk)
    }

    const localPayload = this.getPayloadFromState()
    const adoptedFromCache = Boolean(importedPayload.exportedFromCache)
    const hasOwnShop =
      this.state?.role === 'shop' &&
      Boolean(String(this.state?.profile?.shopName || '').trim())
    const importedShopId = String(importedPayload.profile?.shopId || '').trim()
    const targetShopId = hasOwnShop
      ? this.getActiveShopId()
      : importedShopId || this.getActiveShopId()
    const targetShopName = hasOwnShop
      ? String(this.state.profile.shopName || '').trim()
      : String(importedPayload.profile?.shopName || '').trim()
    const adoptForeignShopItems =
      adoptedFromCache ||
      (hasOwnShop && !sel.profile && Boolean(importedShopId) && importedShopId !== targetShopId)

    let incomingParts = sel.parts && Array.isArray(importedPayload.parts) ? importedPayload.parts : []
    let incomingPrivateParts =
      sel.parts &&
      importedPayload.privateParts &&
      typeof importedPayload.privateParts === 'object'
        ? { ...importedPayload.privateParts }
        : {}
    let incomingPages =
      sel.pages && Array.isArray(importedPayload.shopPages) ? importedPayload.shopPages : []

    if (adoptForeignShopItems) {
      incomingParts = incomingParts.filter(Boolean).map((p) => {
        if (!adoptedFromCache && p.shopId && p.shopId !== importedShopId) return p
        const next = { ...p, shopId: targetShopId }
        delete next.ownerPublicKey
        delete next.signature
        return next
      })
      if (Object.keys(incomingPrivateParts).length > 0) {
        const remappedPrivate = {}
        Object.entries(incomingPrivateParts).forEach(([partId, rec]) => {
          if (!rec || typeof rec !== 'object') return
          remappedPrivate[partId] =
            adoptedFromCache || !rec.shopId || rec.shopId === importedShopId
              ? { ...rec, shopId: targetShopId }
              : rec
        })
        incomingPrivateParts = remappedPrivate
      }
      incomingPages = incomingPages.filter(Boolean).map((sp) => {
        if (!adoptedFromCache && sp.shopId && sp.shopId !== importedShopId) return sp
        const next = {
          ...sp,
          shopId: targetShopId,
          shopName: targetShopName || sp.shopName || ''
        }
        delete next.ownerPublicKey
        delete next.signature
        return next
      })
    }

    let incomingProfile = localPayload.profile
    let incomingRole = localPayload.role
    if (sel.profile && importedPayload.profile && typeof importedPayload.profile === 'object') {
      if (adoptedFromCache && hasOwnShop && !sections) {
        // Default cache import into an existing shop preserves existing identity & fills blank fields
        incomingProfile = {
          ...importedPayload.profile,
          shopName: localPayload.profile?.shopName || importedPayload.profile?.shopName || '',
          shopId: targetShopId,
          phone: localPayload.profile?.phone || importedPayload.profile?.phone || '',
          email: localPayload.profile?.email || importedPayload.profile?.email || '',
          openingHours:
            localPayload.profile?.openingHours || importedPayload.profile?.openingHours || '',
          geohash: localPayload.profile?.geohash || importedPayload.profile?.geohash || ''
        }
        incomingRole = localPayload.role
      } else {
        incomingProfile = {
          ...importedPayload.profile,
          ...(adoptedFromCache ? { shopId: targetShopId } : {})
        }
        incomingRole =
          adoptedFromCache && !hasOwnShop
            ? 'shop'
            : importedPayload.role !== undefined
              ? importedPayload.role
              : localPayload.role
      }
    }

    const filteredIncoming = {
      version: importedPayload.version || 3,
      updatedAt: Math.max(Number(importedPayload.updatedAt || 0) || 0, (localPayload.updatedAt || 0) + 1),
      role: incomingRole,
      profile: incomingProfile,
      parts: incomingParts,
      privateParts: incomingPrivateParts,
      deletedPartIds:
        sel.parts && Array.isArray(importedPayload.deletedPartIds)
          ? importedPayload.deletedPartIds
          : [],
      shopPages: incomingPages,
      deletedShopPageIds:
        sel.pages && Array.isArray(importedPayload.deletedShopPageIds)
          ? importedPayload.deletedShopPageIds
          : [],
      bikes: sel.bikes && Array.isArray(importedPayload.bikes) ? importedPayload.bikes : [],
      deletedBikeIds:
        sel.bikes && Array.isArray(importedPayload.deletedBikeIds)
          ? importedPayload.deletedBikeIds
          : [],
      customers:
        sel.customers && Array.isArray(importedPayload.customers) ? importedPayload.customers : [],
      deletedCustomerIds:
        sel.customers && Array.isArray(importedPayload.deletedCustomerIds)
          ? importedPayload.deletedCustomerIds
          : [],
      jobs:
        sel.jobs && Array.isArray(importedPayload.jobs)
          ? importedPayload.jobs
          : sel.jobs && Array.isArray(importedPayload.habits)
            ? importedPayload.habits
            : [],
      deletedJobIds:
        sel.jobs && Array.isArray(importedPayload.deletedJobIds)
          ? importedPayload.deletedJobIds
          : sel.jobs && Array.isArray(importedPayload.deletedHabitIds)
            ? importedPayload.deletedHabitIds
            : [],
      ...(sel.settings
        ? {
            selectedShopId: importedPayload.selectedShopId,
            selectedShopPublicKey: importedPayload.selectedShopPublicKey,
            ...(importedPayload.selectedShopInfo
              ? { selectedShopInfo: importedPayload.selectedShopInfo }
              : {}),
            ...(importedPayload.customerLocation
              ? { customerLocation: importedPayload.customerLocation }
              : {}),
            selectedJobId: importedPayload.selectedJobId,
            selectedYear: importedPayload.selectedYear,
            showQuickLogOnStartup: importedPayload.showQuickLogOnStartup,
            backgroundSync: importedPayload.backgroundSync,
            dayBoundaryMode: importedPayload.dayBoundaryMode,
            ...(importedPayload.allPreferences
              ? { allPreferences: importedPayload.allPreferences }
              : {})
          }
        : {})
    }

    const localForMerge = { ...localPayload }
    if (sel.profile && adoptedFromCache && !hasOwnShop && localForMerge.role === 'customer') {
      localForMerge.role = 'shop'
    }

    const merged = this.mergeStatePayloads(localForMerge, filteredIncoming)

    // Strictly guarantee unselected sections remain 100% untouched
    if (!sel.profile) {
      merged.role = localPayload.role
      merged.profile = { ...localPayload.profile }
    } else if (sections && sel.profile && importedPayload.profile) {
      // User explicitly chose to import profile -> allow imported role/profile/roleNames through
      const impP = importedPayload.profile
      if (importedPayload.role && !adoptedFromCache) {
        merged.role = importedPayload.role
      }
      const nextRoleNames =
        impP.roleNames && typeof impP.roleNames === 'object'
          ? { ...(merged.profile.roleNames || {}), ...impP.roleNames }
          : merged.profile.roleNames
      merged.profile = {
        ...merged.profile,
        ...(nextRoleNames ? { roleNames: nextRoleNames } : {}),
        ...(String(impP.shopName || '').trim() ? { shopName: impP.shopName } : {}),
        ...(String(impP.shopId || '').trim() && !adoptedFromCache ? { shopId: impP.shopId } : {}),
        ...(String(impP.phone || '').trim() ? { phone: impP.phone } : {}),
        ...(String(impP.email || '').trim() ? { email: impP.email } : {}),
        ...(String(impP.openingHours || '').trim() ? { openingHours: impP.openingHours } : {}),
        ...(String(impP.geohash || '').trim() ? { geohash: impP.geohash } : {}),
        ...(String(impP.businessAddress || '').trim()
          ? { businessAddress: impP.businessAddress }
          : {}),
        ...(String(impP.vatNumber || '').trim() ? { vatNumber: impP.vatNumber } : {}),
        ...(String(impP.paymentTerms || '').trim() ? { paymentTerms: impP.paymentTerms } : {}),
        ...(String(impP.currency || '').trim() ? { currency: impP.currency } : {}),
        ...(String(impP.ownerName || '').trim() ? { ownerName: impP.ownerName } : {}),
        ...(String(impP.displayName || '').trim() ? { displayName: impP.displayName } : {})
      }
    }
    if (!sel.parts) {
      merged.parts = localPayload.parts
      merged.privateParts = localPayload.privateParts
      merged.deletedPartIds = localPayload.deletedPartIds
    }
    if (!sel.pages) {
      merged.shopPages = localPayload.shopPages
      merged.deletedShopPageIds = localPayload.deletedShopPageIds
    }
    if (!sel.bikes) {
      merged.bikes = localPayload.bikes
      merged.deletedBikeIds = localPayload.deletedBikeIds
    }
    if (!sel.customers) {
      merged.customers = localPayload.customers
      merged.deletedCustomerIds = localPayload.deletedCustomerIds
    }
    if (!sel.jobs) {
      merged.jobs = localPayload.jobs
      merged.deletedJobIds = localPayload.deletedJobIds
    }
    if (!sel.settings) {
      merged.selectedShopId = localPayload.selectedShopId
      merged.selectedShopPublicKey = localPayload.selectedShopPublicKey
      if (localPayload.selectedShopInfo !== undefined) {
        merged.selectedShopInfo = localPayload.selectedShopInfo
      } else {
        delete merged.selectedShopInfo
      }
      merged.customerLocation = localPayload.customerLocation
      merged.selectedJobId = localPayload.selectedJobId
      merged.selectedYear = localPayload.selectedYear
      merged.showQuickLogOnStartup = localPayload.showQuickLogOnStartup
      merged.backgroundSync = localPayload.backgroundSync
      merged.dayBoundaryMode = localPayload.dayBoundaryMode
      merged.allPreferences = localPayload.allPreferences
    }

    this.applyPayloadToState(merged)
    if (!sel.customers) {
      this.state.customers = Array.isArray(localPayload.customers)
        ? localPayload.customers.map((c) => this._serializeCustomer(c)).filter(Boolean)
        : []
      this.state.deletedCustomerIds = Array.isArray(localPayload.deletedCustomerIds)
        ? [...localPayload.deletedCustomerIds]
        : []
    }
    this.saveState()

    let syncSettingsApplied = false
    if (sel.syncSettings && importedPayload.syncSettings && typeof importedPayload.syncSettings === 'object') {
      const ss = importedPayload.syncSettings
      if (ss.syncCode && this.SyncTargets?.Firestore?.setSyncCode) {
        this.SyncTargets.Firestore.setSyncCode(ss.syncCode)
        syncSettingsApplied = true
      }
      if (ss.lanServerUrl !== undefined && this.SyncTargets?.LocalLAN?.setServerUrl) {
        this.SyncTargets.LocalLAN.setServerUrl(ss.lanServerUrl)
        syncSettingsApplied = true
      }
      if (ss.lanSyncDiscovery !== undefined) {
        this.state.lanSyncDiscovery = normalizeLanSyncDiscovery(ss.lanSyncDiscovery)
        this.saveState(true)
        syncSettingsApplied = true
      }
      if (typeof ss.shareMode === 'boolean' && typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.SYNC_SHARE_MODE, ss.shareMode ? 'true' : 'false')
          syncSettingsApplied = true
        } catch {
          // ignore
        }
      }
      if (Array.isArray(ss.enabledTargets) && this.SyncManager) {
        this.SyncManager.settings.enabledTargets = Array.from(
          new Set(ss.enabledTargets.filter((t) => t === 'firestore' || t === 'localLan'))
        )
        this.SyncManager.saveSyncSettings()
        syncSettingsApplied = true
      }
    }

    let signingKeyPromise = Promise.resolve(false)
    const hasValidKey = Boolean(
      sel.signingKey &&
        importedPayload.shopOwnerKeypair &&
        importedPayload.shopOwnerKeypair.privateKeyJwk &&
        importedPayload.shopOwnerKeypair.publicKeySpki
    )
    if (hasValidKey && typeof CryptoKeys.importStoredKeyPair === 'function') {
      signingKeyPromise = CryptoKeys.importStoredKeyPair(importedPayload.shopOwnerKeypair)
        .then((restored) => {
          if (restored && restored.publicKeyBase64) {
            this.CLIENT_ID = restored.publicKeyBase64
            this.emitChange('signing_key_restored', { publicKey: restored.publicKeyBase64 })
            return true
          }
          return false
        })
        .catch(() => false)
    }

    return {
      merged,
      adoptedFromCache,
      sections: sel,
      partsCount: incomingParts.length,
      pagesCount: incomingPages.length,
      bikesCount: filteredIncoming.bikes.length,
      customersCount: filteredIncoming.customers.length,
      jobsCount: filteredIncoming.jobs.length,
      syncSettingsApplied,
      signingKeyQueued: hasValidKey,
      signingKeyPromise
    }
  }

  /**
   * Remove a single cached external bike shop's local parts, pages, and offline IndexedDB cache.
   * Never removes the active Bike Shop Owner's own workshop data.
   */
  async removeCachedShop(shopId, simpleIdb = null) {
    const cleanId = String(shopId || '').trim()
    if (!cleanId) return { removed: false, removedPartsCount: 0, removedPagesCount: 0 }
    if (this.isWorkshopStaffRole() && cleanId === this.getActiveShopId()) {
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
      if (this.state.selectedShopId === cleanId) {
        this.state.selectedShopId = ''
        this.state.selectedShopPublicKey = ''
        this.state.selectedShopInfo = null
      }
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
    const ownShopId = this.isWorkshopStaffRole() ? this.getActiveShopId() : ''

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
      if (this.state.selectedShopId && this.state.selectedShopId !== ownShopId) {
        this.state.selectedShopId = ''
        this.state.selectedShopPublicKey = ''
        this.state.selectedShopInfo = null
      }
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
    if (this.isWorkshopStaffRole() && cleanId === this.getActiveShopId()) {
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
        bookingEncryptionPublicKey: String(bundle.bookingEncryptionPublicKey || '').trim(),
        instantBookingEnabled: Boolean(bundle.instantBookingEnabled),
        instantBookingSince: String(bundle.instantBookingSince || '').trim(),
        instantBookingUpdatedAt: Number(bundle.instantBookingUpdatedAt || 0) || 0,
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
