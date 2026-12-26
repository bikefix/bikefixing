// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, { DEFAULT_SHOP_ID, DEFAULT_SHOP_NAME, DEFAULT_SHOP_PUBLIC_KEY } from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'
import { STORAGE_KEYS } from '../core/constants.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderSyncView } from '../views/SyncView.js'
import { parseBackupFile } from '../core/backupCodec.js'
import { renderHomeView } from '../views/HomeView.js'
import { computeTargetDimensions } from '../imageProcessor.js'

describe('Public Shops, Map & Verification — shop sync, pictures & import/export', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('publishes Bikefix default shop pages with thumbnails in shop_public and renders them on HomeView without a redundant Bikefix badge', async () => {
    // 1. Bikefix (the default shop: shop_bikefix) authors signed Markdown pages in Shop Pages
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    expect(localFirst.getActiveShopId()).toBe('shop_bikefix')

    const homePage = await localFirst.saveShopPage({
      id: 'sp_bikefix_home',
      url: '/',
      title: 'Bikefix Workshop',
      content: '## London Bike Repairs\n\nServing riders since **1995**.',
      image: 'https://bikefix.co.uk/bikefix.png',
      Weight: 1
    })
    const servicingPage = await localFirst.saveShopPage({
      id: 'sp_bikefix_servicing',
      url: '/servicing',
      title: 'Servicing Packages',
      content: 'Full tune-up available.',
      Weight: 2
    })

    const jobsContainer = document.createElement('div')
    const cleanupJobs = renderJobsView(jobsContainer, {}, {}, { section: 'pages' })

    // Page preview list renders a small thumbnail when the page has an image, and omits it when absent
    const homeThumb = jobsContainer.querySelector(`[data-testid="shop-page-row-thumb-${homePage.id}"]`)
    expect(homeThumb).not.toBeNull()
    expect(homeThumb.getAttribute('src')).toBe('https://bikefix.co.uk/bikefix.png')
    expect(
      jobsContainer.querySelector(`[data-testid="shop-page-row-thumb-${servicingPage.id}"]`)
    ).toBeNull()

    // Publish Bikefix's signed public bundle
    const bikefixBundle = await localFirst.buildPublicShopShareBundle()
    expect(bikefixBundle.shopId).toBe('shop_bikefix')
    expect(bikefixBundle.pages.length).toBe(2)
    cleanupJobs()

    // 2. Fresh Customer visits "/" with NO shop manually selected -> sees Bikefix's pages from shop_public
    //    with NO redundant shop badge next to the title!
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Visitor' })
    const noPagesShopBundle = {
      shopId: 'shop_menu_only_cycles',
      shopName: 'Menu Only Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 09:00-17:00',
      pages: [],
      publicParts: [
        {
          id: 'p_menu_only_1',
          shopId: 'shop_menu_only_cycles',
          title: 'Tube Fix',
          itemPrice: 5,
          labourPrice: 10,
          customerSelectable: true
        }
      ]
    }
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(homeContainer, {
      getPublicShops(cb) {
        cb([bikefixBundle, noPagesShopBundle])
        return () => {}
      }
    })

    const cards = Array.from(homeContainer.querySelectorAll('article.card'))
    expect(cards.length).toBe(1)
    expect(cards[0].getAttribute('data-shop-page-id')).toBe(homePage.id)
    expect(cards[0].querySelector('[data-testid="shop-page-badge"]')).toBeNull()
    expect(homeContainer.innerHTML).toContain('<strong>1995</strong>')

    // 3. Customer selects a bike shop that has NO pages of its own -> falls back to showing Bikefix's pages
    //    while keeping the selected shop active for booking!
    localFirst.setSelectedShop('shop_menu_only_cycles', '', [], {
      shopId: 'shop_menu_only_cycles',
      shopName: 'Menu Only Cycles',
      openingHours: 'Mon-Fri 09:00-17:00',
      geohash: 'gcpvj0du'
    })
    const fallbackCards = Array.from(homeContainer.querySelectorAll('article.card'))
    expect(fallbackCards.length).toBe(1)
    expect(fallbackCards[0].getAttribute('data-shop-page-id')).toBe(homePage.id)
    expect(homeContainer.innerHTML).toContain('<strong>1995</strong>')
    expect(homeContainer.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')).toBe(
      '/shop/menu-only-cycles/book'
    )
    cleanupHome()
  })

  it('pins the default bikefix shop to its configured ECDSA public key and auto-selects it for visitors unless dismissed', async () => {
    // 1. Verify exact default bikefix constants and that the pinned key is a valid WebCrypto P-256 SPKI key
    expect(DEFAULT_SHOP_ID).toBe('shop_bikefix')
    expect(DEFAULT_SHOP_NAME).toBe('bikefix')
    expect(DEFAULT_SHOP_PUBLIC_KEY).toBe(
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZtNQHxbkCKV7ejq7FB97guUDNMI7q48qRnydy6iIs6sjZcJ97IZnbyYPkjKC2x1T38LzIXJk47YMxJ7tZhuwvw=='
    )
    const verifiedSpki = await CryptoKeys.verifySignature(
      DEFAULT_SHOP_PUBLIC_KEY,
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
      'test'
    )
    expect(verifiedSpki).toBe(false)

    // 2. Build a signed 'bikefix' bundle (with Customer Menu) and a spoofed 'shop_bikefix' bundle from another key
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_bfx_default_1',
      title: 'Bikefix Standard Service',
      itemPrice: 0,
      labourPrice: 65,
      customerSelectable: true
    })
    const realBikefixBundle = await localFirst.buildPublicShopShareBundle()
    const realBikefixPk = realBikefixBundle.ownerPublicKey

    // Generate a second distinct keypair for a spoofed bundle claiming shopId 'shop_bikefix'
    CryptoKeys._cachedKeyPair = null
    localStorage.removeItem(STORAGE_KEYS.EC_KEYPAIR)
    localStorage.removeItem('bikefix_ec_keypair')
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Spoofer',
      shopName: 'bikefix',
      openingHours: '24/7',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_spoof_1',
      title: 'Spoofed Service',
      itemPrice: 0,
      labourPrice: 1,
      customerSelectable: true
    })
    const spoofedBundle = await localFirst.buildPublicShopShareBundle()
    expect(spoofedBundle.ownerPublicKey).not.toBe(realBikefixPk)

    // 3. Production matching (allowUnpinnedFallback = false) ONLY matches the pinned public key
    expect(
      localFirst.findDefaultBikefixBundle([spoofedBundle], realBikefixPk, false)
    ).toBeNull()
    expect(
      localFirst.findDefaultBikefixBundle([spoofedBundle, realBikefixBundle], realBikefixPk, false)
        ?.ownerPublicKey
    ).toBe(realBikefixPk)

    // 4. Fresh visitor (role unset) automatically selects the pinned bikefix shop & loads its Customer Menu
    localFirst.resetState()
    expect(
      await localFirst.maybeAutoSelectDefaultShop([spoofedBundle], realBikefixPk, false)
    ).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')
    const autoApplied = await localFirst.maybeAutoSelectDefaultShop(
      [spoofedBundle, realBikefixBundle],
      realBikefixPk
    )
    expect(autoApplied).toBe(true)
    expect(localFirst.getSelectedShopId()).toBe('shop_bikefix')
    expect(localFirst.getSelectedShopPublicKey()).toBe(realBikefixPk)
    expect(localFirst.getSelectedShopInfo()?.shopName).toBe('bikefix')
    expect(localFirst.getSelectablePartsForRole('shop_bikefix').map((p) => p.id)).toEqual([
      'p_bfx_default_1'
    ])

    // 5. Clearing the selected shop (footer ×) sets defaultShopDismissed=true so it does NOT re-auto-select
    localFirst.setSelectedShop('')
    expect(localFirst.getSelectedShopId()).toBe('')
    expect(localFirst.isDefaultShopDismissed()).toBe(true)
    const afterDismiss = await localFirst.maybeAutoSelectDefaultShop(
      [realBikefixBundle],
      realBikefixPk
    )
    expect(afterDismiss).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')

    // 6. Workshop roles (e.g. another bike shop owner) do NOT get bikefix auto-selected
    localFirst.resetState()
    localFirst.setRole('shop', { displayName: 'Other Owner', shopName: 'Camden Cycles' })
    const forShopOwner = await localFirst.maybeAutoSelectDefaultShop(
      [realBikefixBundle],
      realBikefixPk
    )
    expect(forShopOwner).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')
  })

  it('lists, selects, refreshes, removes, and clears cached bike shops on /sync without affecting a shop owner own data', async () => {
    // 1. Build two signed public shop bundles
    localFirst.setRole('shop', {
      displayName: 'Camden Owner',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_cache_camden_1',
      title: 'Camden Puncture Fix',
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_cache_camden_1',
      url: '/',
      title: 'Camden Info',
      content: 'Welcome to Camden!',
      Weight: 1
    })
    const camdenBundle = {
      ...(await localFirst.buildPublicShopShareBundle()),
      verifiedShop: true,
      verifiedCustomerCount: 3
    }

    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Hackney Owner',
      shopName: 'Hackney Spoke',
      geohash: 'gcpvj0du',
      openingHours: 'Tue-Sat 09:30-18:00'
    })
    await localFirst.savePart({
      id: 'p_cache_hackney_1',
      title: 'Hackney Brake Bleed',
      itemPrice: 10,
      labourPrice: 25,
      customerSelectable: true
    })
    const hackneyBundle = await localFirst.buildPublicShopShareBundle()

    // 2. Customer caches both shops locally + in mocked SimpleIDB
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Alex' })
    localFirst.setCustomerLocation({ geohash: 'gcpvj0du', radiusKm: 15 })
    await localFirst.downloadLocalShopsPublicContent([camdenBundle, hackneyBundle])

    const idbStore = { shop_public: [camdenBundle, hackneyBundle] }
    const mockSimpleIDB = {
      get: async (k) => idbStore[k],
      set: async (k, v) => {
        idbStore[k] = v
      }
    }

    const syncEl = document.createElement('div')
    renderSyncView(syncEl, { SimpleIDB: mockSimpleIDB })
    await new Promise((r) => setTimeout(r, 60))

    // Both cached shops appear with counts & verified badge on Camden Bikefix
    const section = syncEl.querySelector('[data-testid="cached-shops-section"]')
    expect(section).not.toBeNull()
    expect(section.textContent).toContain('Cached Bike Shops (2)')
    expect(section.textContent).toContain('Camden Bikefix')
    expect(section.textContent).toContain('Hackney Spoke')
    expect(section.querySelector('[data-testid="cached-shop-verified-badge"]')).not.toBeNull()

    // Select Hackney Spoke directly from the cached shops list
    syncEl
      .querySelector('[data-action="select-cached-shop"][data-shop-id="shop_hackney_spoke"]')
      .click()
    await new Promise((r) => setTimeout(r, 60))
    expect(localFirst.getSelectedShopId()).toBe('shop_hackney_spoke')

    // Remove Hackney Spoke -> clears its parts, IDB entry, and active selection while keeping Camden Bikefix
    syncEl
      .querySelector('[data-action="remove-cached-shop"][data-shop-id="shop_hackney_spoke"]')
      .click()
    await new Promise((r) => setTimeout(r, 60))
    expect(localFirst.getSelectedShopId()).toBe('')
    expect(localFirst.state.parts.some((p) => p.shopId === 'shop_hackney_spoke')).toBe(false)
    expect(localFirst.state.parts.some((p) => p.shopId === 'shop_camden_bikefix')).toBe(true)
    expect(idbStore.shop_public.map((b) => b.shopId)).toEqual(['shop_camden_bikefix'])

    // Clear All Cache removes remaining cached shop & empties IDB
    syncEl.querySelector('[data-testid="btn-clear-all-cached-shops"]').click()
    await new Promise((r) => setTimeout(r, 60))
    expect(localFirst.state.parts.length).toBe(0)
    expect(localFirst.state.shopPages.length).toBe(0)
    expect(idbStore.shop_public).toEqual([])
    expect(syncEl.querySelector('[data-testid="cached-shops-section"]').textContent).toContain(
      'Cached Bike Shops (0)'
    )

    // 3. Bike Shop Owner's own workshop data is NEVER listed or removed as a cached external shop
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Own Shop',
      shopName: 'My Own Workshop',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 09:00-17:00'
    })
    await localFirst.savePart({
      id: 'p_own_workshop',
      title: 'My Own Service',
      itemPrice: 0,
      labourPrice: 40,
      customerSelectable: true
    })
    localFirst.state.parts.push({ ...camdenBundle.publicParts[0] })
    expect(localFirst.getCachedShops().map((s) => s.shopId)).toEqual(['shop_camden_bikefix'])
    await localFirst.clearAllCachedShops()
    expect(localFirst.state.parts.map((p) => p.id)).toEqual(['p_own_workshop'])
  })

  it('stores compact max 200x200 Base64 data URL pictures on parts, publishes them in shop_public, and displays thumbnails in catalogue & customer picker', async () => {
    // 1. 200x200 max bounding-box dimension calculation (landscape, portrait, square, no upscaling)
    expect(computeTargetDimensions(1000, 500, 200, 200)).toEqual({ width: 200, height: 100 })
    expect(computeTargetDimensions(500, 1000, 200, 200)).toEqual({ width: 100, height: 200 })
    expect(computeTargetDimensions(800, 800, 200, 200)).toEqual({ width: 200, height: 200 })
    expect(computeTargetDimensions(120, 80, 200, 200)).toEqual({ width: 120, height: 80 })

    // 2. Bike Shop Owner adds a Customer Menu part with a Base64 data URL image in /parts
    const sampleBase64Img = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA=='
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })

    const partsEl = document.createElement('div')
    const cleanupParts = renderJobsView(partsEl, {}, {}, { section: 'parts' })
    partsEl.querySelector('#cat-part-title').value = 'Tanwall Folding Tyre'
    partsEl.querySelector('#cat-part-category').value = 'Tyres'
    partsEl.querySelector('#cat-part-item-price').value = '42'
    partsEl.querySelector('#cat-part-labour-price').value = '12'
    partsEl.querySelector('[data-testid="cat-part-image"]').value = sampleBase64Img
    partsEl
      .querySelector('[data-testid="cat-part-image"]')
      .dispatchEvent(new Event('input', { bubbles: true }))
    expect(partsEl.querySelector('[data-testid="cat-part-image-preview"]').getAttribute('src')).toBe(
      sampleBase64Img
    )
    partsEl.querySelector('[data-testid="cat-part-customer-selectable"]').checked = true
    partsEl.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 80))

    const savedPart = localFirst
      .getPartsCatalogue()
      .find((p) => p.title === 'Tanwall Folding Tyre')
    expect(savedPart).toBeDefined()
    expect(savedPart.image).toBe(sampleBase64Img)

    // Thumbnail renders in the Shop Parts Catalogue
    const catThumb = partsEl.querySelector(`[data-testid="catalogue-part-thumb-${savedPart.id}"]`)
    expect(catThumb).not.toBeNull()
    expect(catThumb.getAttribute('src')).toBe(sampleBase64Img)

    // Dangerous javascript: image URLs are stripped before saving
    partsEl.querySelector('#cat-part-title').value = 'Bad URL Part'
    partsEl.querySelector('[data-testid="cat-part-image"]').value = 'javascript:alert(1)'
    partsEl.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 80))
    const badUrlPart = localFirst.getPartsCatalogue().find((p) => p.title === 'Bad URL Part')
    expect(badUrlPart.image).toBeUndefined()
    cleanupParts()

    // 3. Base64 image persists through E2EE backup/restore AND into shop_public bundle
    const payload = localFirst.getPayloadFromState()
    const publicBundle = await localFirst.buildPublicShopShareBundle()
    const pubPart = publicBundle.publicParts.find((p) => p.id === savedPart.id)
    expect(pubPart?.image).toBe(sampleBase64Img)

    localFirst.resetState()
    localFirst.applyPayloadToState(payload)
    expect(localFirst.getPart(savedPart.id)?.image).toBe(sampleBase64Img)

    // 4. Customer selects the shop and sees the part picture thumbnail in the booking Part Picker!
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Dana' })
    await localFirst.applyPublicShopBundleForCustomer(publicBundle)
    const custJobsEl = document.createElement('div')
    const cleanupCustJobs = renderJobsView(custJobsEl, {}, {}, { section: 'new-job' })
    const pickerThumb = custJobsEl.querySelector(
      `[data-testid="part-picker-thumb-${savedPart.id}"]`
    )
    expect(pickerThumb).not.toBeNull()
    expect(pickerThumb.getAttribute('src')).toBe(sampleBase64Img)
    cleanupCustJobs()
  })

  it('signs a timestamped private-key proof to remove public shop data while preserving local workshop data', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_keep_local_1',
      title: 'Local Service',
      itemPrice: 0,
      labourPrice: 45,
      customerSelectable: true
    })
    localFirst.state.profile.lastPublicPublishAt = Date.now()
    localFirst.saveState(true)

    let capturedBody = null
    const mockFetchOk = async (_url, opts) => {
      capturedBody = JSON.parse(opts.body)
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            result: { success: true, deleted: true, shopId: 'shop_camden_bikefix', deletedPagesCount: 0 }
          })
      }
    }

    const res = await localFirst.removePublicShopShare({ fetchImpl: mockFetchOk })
    expect(res.removed).toBe(true)
    expect(res.deleted).toBe(true)
    expect(localFirst.state.profile.lastPublicPublishAt).toBe(0)
    // Local workshop parts must NOT be deleted when public cloud data is removed
    expect(localFirst.getPartsCatalogue().map((p) => p.id)).toEqual(['p_keep_local_1'])

    // Verify the outbound request carried a genuine ECDSA P-256 signature proving private-key possession
    const reqData = capturedBody?.data
    expect(reqData?.shopId).toBe('shop_camden_bikefix')
    expect(
      await CryptoKeys.verifySignature(
        reqData.ownerPublicKey,
        reqData.signature,
        `delete_shop_public:${reqData.shopId}:${reqData.timestamp}`
      )
    ).toBe(true)

    // Server permission-denied error (wrong private key) surfaces cleanly
    const mockFetchDenied = async () => ({
      ok: false,
      status: 403,
      text: async () =>
        JSON.stringify({
          error: {
            status: 'PERMISSION_DENIED',
            message: "Only the holder of this shop's private key can remove its public data."
          }
        })
    })
    await expect(
      localFirst.removePublicShopShare({ fetchImpl: mockFetchDenied })
    ).rejects.toThrow(/private key/i)
  })

  it('downloads cached bike shop data on /sync in standard Bikefix backup JSON format and imports it cleanly as your own data (both on a fresh device and into an existing shop)', async () => {
    // 1. Build signed public bundles for two shops
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      phone: '+44 20 7946 0001',
      email: 'camden@bikefix.co.uk',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_camden_brake',
      title: 'Hydraulic Brake Bleed',
      itemPrice: 12,
      labourPrice: 35,
      customerSelectable: true,
      jobDescription: '## Included\nFresh mineral oil & pad check',
      image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    })
    await localFirst.saveShopPage({
      id: 'sp_camden_home',
      url: '/',
      title: 'Welcome to Camden Bikefix',
      content: 'Same-day repairs in NW1.',
      published: true
    })
    const camdenBundle = await localFirst.buildPublicShopShareBundle()

    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Hackney Owner',
      shopName: 'Hackney Cycles',
      openingHours: 'Tue-Sun 10:00-18:00',
      geohash: 'gcpvn123'
    })
    await localFirst.savePart({
      id: 'p_hackney_wheel',
      title: 'Wheel Truing',
      itemPrice: 0,
      labourPrice: 28,
      customerSelectable: true
    })
    const hackneyBundle = await localFirst.buildPublicShopShareBundle()

    // 2. Customer caches both shops on their device and opens /sync
    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Alex' })
    await localFirst.applyPublicShopBundleForCustomer(camdenBundle)
    const mockIdb = {
      get: async (key) => (key === 'shop_public' ? [camdenBundle, hackneyBundle] : null),
      set: async () => {}
    }

    // Intercept Blob downloads triggered by clicking Download buttons on /sync
    const downloadedFiles = []
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const origAnchorClick = HTMLAnchorElement.prototype.click
    URL.createObjectURL = vi.fn((blob) => {
      downloadedFiles.push(blob)
      return 'blob:mock-cache-download'
    })
    URL.revokeObjectURL = vi.fn()
    HTMLAnchorElement.prototype.click = vi.fn()

    try {
      const syncEl = document.createElement('div')
      renderSyncView(syncEl, { SimpleIDB: mockIdb })
      await vi.waitFor(() => {
        expect(
          syncEl.querySelector('[data-testid="btn-download-cached-shop-shop_camden_bikefix"]')
        ).not.toBeNull()
        expect(
          syncEl.querySelector('[data-testid="btn-download-cached-shop-shop_hackney_cycles"]')
        ).not.toBeNull()
        expect(syncEl.querySelector('[data-testid="btn-download-all-cached-shops"]')).not.toBeNull()
      })

      // Click per-shop Download button on Camden Bikefix
      syncEl.querySelector('[data-testid="btn-download-cached-shop-shop_camden_bikefix"]').click()
      await vi.waitFor(() => {
        expect(downloadedFiles.length).toBe(1)
      })

      // Click header Download Cache button (exports all cached shops)
      syncEl.querySelector('[data-testid="btn-download-all-cached-shops"]').click()
      await vi.waitFor(() => {
        expect(downloadedFiles.length).toBe(2)
      })
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      HTMLAnchorElement.prototype.click = origAnchorClick
    }

    // Parse exported JSON payloads and verify standard Bikefix backup format + stripped foreign keys
    const readBlobText = (blob) =>
      typeof blob.text === 'function'
        ? blob.text()
        : new Promise((resolve, reject) => {
            const r = new FileReader()
            r.onload = () => resolve(String(r.result || ''))
            r.onerror = () => reject(r.error)
            r.readAsText(blob)
          })

    const singleShopBackup = (await parseBackupFile(await readBlobText(downloadedFiles[0]))).payload
    expect(singleShopBackup.version).toBe(3)
    expect(singleShopBackup.exportedFromCache).toBe(true)
    expect(singleShopBackup.profile.shopName).toBe('Camden Bikefix')
    expect(singleShopBackup.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
    expect(singleShopBackup.profile.geohash).toBe('gcpvj0du')
    expect(singleShopBackup.parts.map((p) => p.id)).toEqual(['p_camden_brake'])
    expect(singleShopBackup.parts[0].ownerPublicKey).toBeUndefined()
    expect(singleShopBackup.parts[0].signature).toBeUndefined()
    expect(singleShopBackup.parts[0].image).toContain('data:image/png;base64,')
    expect(singleShopBackup.shopPages.map((p) => p.id)).toEqual(['sp_camden_home'])
    expect(singleShopBackup.shopPages[0].ownerPublicKey).toBeUndefined()
    expect(singleShopBackup.shopPages[0].signature).toBeUndefined()

    const allCacheBackup = (await parseBackupFile(await readBlobText(downloadedFiles[1]))).payload
    expect(allCacheBackup.parts.map((p) => p.id).sort()).toEqual([
      'p_camden_brake',
      'p_hackney_wheel'
    ])

    // 3. Scenario A: Brand-new blank device imports the downloaded cache JSON as its own data
    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    const freshImportRes = localFirst.importBackupPayload(singleShopBackup)
    expect(freshImportRes.adoptedFromCache).toBe(true)
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
    expect(localFirst.getPartsCatalogue().map((p) => p.id)).toEqual(['p_camden_brake'])
    expect(
      localFirst.getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true }).map((p) => p.id)
    ).toEqual(['sp_camden_home'])

    // 4. Scenario B: Existing Bike Shop Owner ("Brighton Spokes") imports the all-cache backup
    //    -> keeps Brighton Spokes' own shop profile & adopts all parts/pages into shop_brighton_spokes!
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Sam',
      shopName: 'Brighton Spokes',
      openingHours: 'Mon-Fri 08:30-17:30',
      geohash: 'gcpc1234'
    })
    localFirst.importBackupPayload(allCacheBackup)
    expect(localFirst.state.profile.shopName).toBe('Brighton Spokes')
    expect(localFirst.state.profile.shopId).toBe('shop_brighton_spokes')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Fri 08:30-17:30')
    expect(localFirst.getPartsCatalogue().map((p) => p.id).sort()).toEqual([
      'p_camden_brake',
      'p_hackney_wheel'
    ])
    expect(
      localFirst.getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true }).map((p) => p.id)
    ).toEqual(['sp_camden_home'])
  })

  it('exports syncSettings (without plaintext passphrase) and lets users selectively choose which sections to import on /sync', async () => {
    // 1. Create a rich workshop backup on Shop A ("Camden Bikefix")
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      ownerName: 'Marcus',
      shopName: 'Camden Bikefix',
      phone: '+44 20 7946 0001',
      email: 'camden@bikefix.co.uk',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du',
      staffNames: { mechanic: ['Tom', 'Priya'], receptionist: ['Elena'] },
      roleNames: { shop: 'Marcus', mechanic: 'Tom' }
    })
    await localFirst.savePart({
      id: 'p_camden_chain',
      title: '11-Speed Chain Replacement',
      itemPrice: 28,
      labourPrice: 15,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_camden_about',
      url: '/about',
      title: 'About Camden Bikefix',
      content: 'Serving NW1 since 2018.',
      published: true
    })
    await localFirst.saveBike({
      id: 'bike_brompton_1',
      name: 'Brompton M6L',
      make: 'Brompton',
      model: 'M6L',
      frameNumber: 'BR-9911'
    })
    await localFirst.saveJob({
      id: 'job_camden_1',
      title: 'Full Winter Service',
      bikeId: 'bike_brompton_1',
      status: 'pending'
    })
    localFirst.setCustomerLocation({ geohash: 'gcpvj0du', radiusKm: 20 })
    localFirst.SyncTargets.Firestore.setSyncCode('SHOP-CAMDEN1')
    localFirst.SyncTargets.LocalLAN.setServerUrl('http://192.168.1.42:8787')
    localFirst.state.lanSyncDiscovery = {
      addresses: ['192.168.1.42'],
      port: 8787,
      protocol: 'http:',
      serverUrl: 'http://192.168.1.42:8787',
      updatedAt: 123
    }
    localFirst.SyncManager.settings.passphrase = 'super-secret-master-key'
    localFirst.SyncManager.settings.enabledTargets = ['firestore', 'localLan']
    localFirst.SyncManager.saveSyncSettings()

    // Trigger "Export JSON Backup" on /sync and capture the Blob
    const exportedBlobs = []
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const origAnchorClick = HTMLAnchorElement.prototype.click
    URL.createObjectURL = vi.fn((blob) => {
      exportedBlobs.push(blob)
      return 'blob:mock-full-backup'
    })
    URL.revokeObjectURL = vi.fn()
    HTMLAnchorElement.prototype.click = vi.fn()

    let fullBackupJson = ''
    try {
      const exportEl = document.createElement('div')
      renderSyncView(exportEl, {})
      exportEl.querySelector('#btn-export-backup').click()
      await vi.waitFor(() => {
        expect(exportedBlobs.length).toBe(1)
      })
      fullBackupJson = await (typeof exportedBlobs[0].text === 'function'
        ? exportedBlobs[0].text()
        : new Promise((resolve, reject) => {
            const r = new FileReader()
            r.onload = () => resolve(String(r.result || ''))
            r.onerror = () => reject(r.error)
            r.readAsText(exportedBlobs[0])
          }))
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      HTMLAnchorElement.prototype.click = origAnchorClick
    }

    const parsedExport = (await parseBackupFile(fullBackupJson)).payload
    expect(parsedExport.syncSettings).toEqual({
      syncCode: 'SHOP-CAMDEN1',
      enabledTargets: ['firestore', 'localLan'],
      lanServerUrl: 'http://192.168.1.42:8787',
      lanSyncDiscovery: {
        addresses: ['192.168.1.42'],
        port: 8787,
        protocol: 'http:',
        serverUrl: 'http://192.168.1.42:8787',
        updatedAt: 123
      },
      shareMode: false
    })
    // Security: plaintext master passphrase must never leak into exported JSON
    expect(fullBackupJson).not.toContain('super-secret-master-key')

    // 2. Switch to another existing shop ("Brighton Spokes") with its own data & sync code
    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Sam',
      ownerName: 'Sam',
      shopName: 'Brighton Spokes',
      openingHours: 'Mon-Fri 08:30-17:30',
      geohash: 'gcpc1234'
    })
    await localFirst.saveShopPage({
      id: 'sp_brighton_home',
      url: '/',
      title: 'Brighton Spokes Home',
      content: 'By the seafront.',
      published: true
    })
    await localFirst.saveJob({
      id: 'job_brighton_1',
      title: 'Puncture Repair',
      status: 'pending'
    })
    localFirst.SyncTargets.Firestore.setSyncCode('SHOP-BRIGHTON')
    localFirst.SyncTargets.LocalLAN.setServerUrl('http://10.0.0.5:8787')
    localFirst.SyncManager.settings.enabledTargets = ['firestore']
    localFirst.SyncManager.saveSyncSettings()

    const syncEl = document.createElement('div')
    renderSyncView(syncEl, {})

    const selectBackupFile = async (jsonStr, filename = 'camden-backup.json') => {
      const input = syncEl.querySelector('#input-import-backup')
      const file = new File([jsonStr], filename, { type: 'application/json' })
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change'))
      await vi.waitFor(() => {
        expect(syncEl.querySelector('[data-testid="import-backup-options"]')).not.toBeNull()
      })
    }

    // 3. Load full backup -> test Select None -> pick ONLY parts + bikes
    await selectBackupFile(fullBackupJson, 'camden-backup.json')
    expect(syncEl.querySelector('[data-testid="chk-import-profile"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-parts"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-pages"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-bikes"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-jobs"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-settings"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-syncSettings"]').checked).toBe(true)

    syncEl.querySelector('[data-testid="btn-import-select-none"]').click()
    expect(syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').disabled).toBe(true)

    const toggleSection = (key, checked) => {
      const chk = syncEl.querySelector(`[data-testid="chk-import-${key}"]`)
      chk.checked = checked
      chk.dispatchEvent(new Event('change'))
    }
    toggleSection('parts', true)
    toggleSection('bikes', true)
    expect(syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').disabled).toBe(false)

    syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').click()
    expect(syncEl.querySelector('[data-testid="import-backup-options"]')).toBeNull()

    // ONLY parts (adopted into Brighton Spokes) & bikes should be imported!
    expect(localFirst.getPartsCatalogue().map((p) => p.id)).toContain('p_camden_chain')
    expect((localFirst.state.bikes || []).map((b) => b.id)).toEqual(['bike_brompton_1'])
    // Everything else must remain strictly Brighton Spokes' original data
    expect(localFirst.state.profile.shopName).toBe('Brighton Spokes')
    expect(localFirst.state.profile.ownerName).toBe('Sam')
    expect(
      localFirst.getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true }).map((p) => p.id)
    ).toEqual(['sp_brighton_home'])
    expect((localFirst.state.jobs || []).map((j) => j.id)).toEqual(['job_brighton_1'])
    expect(localFirst.SyncTargets.Firestore.getExistingSyncCode()).toBe('SHOP-BRIGHTON')
    expect(localFirst.SyncTargets.LocalLAN.getServerUrl()).toBe('http://10.0.0.5:8787')
    expect(localFirst.SyncManager.settings.enabledTargets).toEqual(['firestore'])

    // 4. Load again and import ONLY local profile & syncSettings
    await selectBackupFile(fullBackupJson, 'camden-backup.json')
    syncEl.querySelector('[data-testid="btn-import-select-none"]').click()
    toggleSection('profile', true)
    toggleSection('syncSettings', true)
    syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').click()

    expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
    expect(localFirst.state.profile.ownerName).toBe('Marcus')
    expect(localFirst.state.profile.staffNames.mechanic).toEqual(['Tom', 'Priya'])
    expect(localFirst.state.profile.roleNames.shop).toBe('Marcus')
    expect(localFirst.SyncTargets.Firestore.getExistingSyncCode()).toBe('SHOP-CAMDEN1')
    expect(localFirst.SyncTargets.LocalLAN.getServerUrl()).toBe('http://192.168.1.42:8787')
    expect(localFirst.state.lanSyncDiscovery.addresses).toEqual(['192.168.1.42'])
    expect(localFirst.SyncManager.settings.enabledTargets).toEqual(['firestore', 'localLan'])
    // Jobs still untouched because jobs was unchecked
    expect((localFirst.state.jobs || []).map((j) => j.id)).toEqual(['job_brighton_1'])

    // 5. Verify cached-shop backup defaults profile checkbox to unchecked on an existing shop
    const cacheExport = {
      ...parsedExport,
      exportedFromCache: true,
      bikes: [],
      jobs: [],
      syncSettings: undefined
    }
    await selectBackupFile(JSON.stringify(cacheExport), 'bikefix_cache_camden.json')
    expect(syncEl.querySelector('[data-testid="chk-import-profile"]').checked).toBe(false)
    expect(syncEl.querySelector('[data-testid="chk-import-parts"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-pages"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-bikes"]').disabled).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-syncSettings"]').disabled).toBe(true)
    syncEl.querySelector('[data-testid="btn-cancel-import-backup"]').click()
    expect(syncEl.querySelector('[data-testid="import-backup-options"]')).toBeNull()
  })

  it('chunks >1 MiB shop_public storefronts cleanly, hydrates & verifies ECDSA signatures, and surfaces publish errors instead of failing silently', async () => {
    const FIRESTORE_MAX_DOC_BYTES = 1048487
    const mockDocs = new Map()
    let simulateOffline = false
    const makeDocRef = (docPath) => ({
      get: async () => ({
        exists: mockDocs.has(docPath),
        data: () => mockDocs.get(docPath)
      }),
      set: async (data, opts) => {
        if (simulateOffline) {
          const err = new Error('Client is offline')
          err.code = 'unavailable'
          throw err
        }
        const serialized = JSON.stringify(data || {})
        if (Buffer.byteLength(serialized, 'utf8') > FIRESTORE_MAX_DOC_BYTES) {
          throw new Error(
            `Document ${docPath} exceeds maximum size of ${FIRESTORE_MAX_DOC_BYTES} bytes.`
          )
        }
        const next = opts && opts.merge && mockDocs.has(docPath)
          ? { ...mockDocs.get(docPath), ...data }
          : { ...data }
        mockDocs.set(docPath, next)
      },
      collection: (subCol) => ({
        doc: (subId) => makeDocRef(`${docPath}/${subCol}/${subId}`)
      })
    })
    const mockDb = {
      collection: (colName) => ({
        doc: (docId) => makeDocRef(`${colName}/${docId}`)
      })
    }

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => mockDb
    localFirst.SyncTargets.Firestore.db = mockDb

    try {
      localFirst.setRole('shop', {
        displayName: 'Alex',
        ownerName: 'Alex',
        shopName: 'Big Storefront Cycles',
        openingHours: 'Mon-Sat 08:30-18:00',
        geohash: 'gcpvj0du',
        phone: '+44 20 7946 0888'
      })
      const kp = await CryptoKeys.getOrCreateUserKeyPair()
      localFirst.CLIENT_ID = kp.publicKeyBase64

      // Add a heavy public storefront (~950 KB across 25 parts with Base64 thumbnails + rich page)
      const chunkThumb = 'data:image/jpeg;base64,' + 'A'.repeat(36000)
      for (let i = 0; i < 25; i++) {
        await localFirst.savePart({
          id: `pub_big_part_${i}`,
          title: `Service Package #${i}`,
          category: 'Servicing',
          itemPrice: 10 + i,
          labourPrice: 25,
          customerSelectable: true,
          image: chunkThumb
        })
      }
      await localFirst.saveShopPage({
        id: 'pub_big_page_1',
        url: '/',
        title: 'Big Storefront Home',
        content: '# Big Storefront Cycles\n\n' + 'Full workshop repairs. '.repeat(300),
        published: true
      })

      // 1. Publishing succeeds via automatic chunking without hitting Firestore's 1 MiB cap!
      const pubRes = await localFirst.publishPublicShopShare()
      expect(pubRes.syncedToCloud).toBe(true)
      expect(pubRes.syncError).toBe('')
      expect(pubRes.chunked).toBe(true)
      expect(pubRes.chunkCount).toBeGreaterThanOrEqual(2)

      const parentDoc = mockDocs.get(`shop_public/${pubRes.shopId}`)
      expect(parentDoc).toBeDefined()
      expect(parentDoc.chunked).toBe(true)
      expect(parentDoc.publicPartCount).toBe(25)
      expect(parentDoc.publicParts).toEqual([])
      expect(parentDoc.pages).toEqual([])
      expect(localFirst.isShopEligibleForPublicMap(parentDoc)).toBe(true)

      const chunkKeys = Array.from(mockDocs.keys()).filter((k) =>
        k.startsWith(`shop_public/${pubRes.shopId}/chunks/`)
      )
      expect(chunkKeys.length).toBe(pubRes.chunkCount)

      // 2. Customer fetches & hydrates the chunked storefront and verifies the full ECDSA signature!
      const fetched = await localFirst.fetchPublicShopBundle(pubRes.shopId)
      expect(fetched.publicParts.length).toBe(25)
      expect(fetched.pages.length).toBe(1)
      const verified = await localFirst.verifyPublicShopShareBundle(fetched, kp.publicKeyBase64)
      expect(verified.valid).toBe(true)
      expect(verified.publicParts.length).toBe(25)
      expect(verified.pages[0].title).toBe('Big Storefront Home')

      // 3. When Firestore is unavailable, publishPublicShopShare surfaces syncError (no silent fail)
      //    and SyncView displays an error banner!
      simulateOffline = true
      const failRes = await localFirst.publishPublicShopShare()
      expect(failRes.syncedToCloud).toBe(false)
      expect(failRes.syncError).toMatch(/offline|reach|network/i)

      const syncEl = document.createElement('div')
      document.body.appendChild(syncEl)
      const cleanupSync = renderSyncView(syncEl, {})
      syncEl.querySelector('#btn-sync-publish-public').click()
      await vi.waitFor(() => {
        const banner = syncEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(banner).not.toBeNull()
        expect(banner.getAttribute('data-feedback-type')).toBe('error')
        expect(banner.textContent).toMatch(/could not publish/i)
      })
      cleanupSync()
      syncEl.remove()

      // 4. Permission-denied diagnostics: distinguish signing-key mismatch vs undeployed chunk rules
      simulateOffline = false
      const makePermErr = () => {
        const err = new Error('Missing or insufficient permissions.')
        err.code = 'permission-denied'
        return err
      }

      // 4a. Existing shop_public doc owned by a different device's ECDSA key -> actionable signing-key message
      const otherKeyDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({
                shopId: pubRes.shopId,
                ownerPublicKey: 'DIFFERENT_DEVICE_PUBKEY_BASE64'
              })
            }),
            set: async () => {
              throw makePermErr()
            },
            collection: () => ({
              doc: () => ({
                set: async () => {
                  throw makePermErr()
                }
              })
            })
          })
        })
      }
      localFirst.SyncTargets.Firestore.init = async () => otherKeyDb
      localFirst.SyncTargets.Firestore.db = otherKeyDb
      const keyMismatchRes = await localFirst.publishPublicShopShare()
      expect(keyMismatchRes.syncedToCloud).toBe(false)
      expect(keyMismatchRes.syncError).toMatch(/different device's ECDSA signing key/i)

      // 4b. Chunked write blocked while ownerPublicKey matches (or doc does not exist yet) -> undeployed rules guidance
      const oldRulesDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({
                shopId: pubRes.shopId,
                ownerPublicKey: kp.publicKeyBase64
              })
            }),
            set: async () => Promise.resolve(),
            collection: () => ({
              doc: () => ({
                set: async () => {
                  throw makePermErr()
                }
              })
            })
          })
        })
      }
      localFirst.SyncTargets.Firestore.init = async () => oldRulesDb
      localFirst.SyncTargets.Firestore.db = oldRulesDb
      const chunkRulesRes = await localFirst.publishPublicShopShare()
      expect(chunkRulesRes.syncedToCloud).toBe(false)
      expect(chunkRulesRes.syncError).toMatch(/firestore\.rules/i)
      expect(chunkRulesRes.syncError).toMatch(/chunks/i)
    } finally {
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

})
