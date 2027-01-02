// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderSyncView } from '../views/SyncView.js'
import { renderHomeView } from '../views/HomeView.js'
import { renderMapView } from '../views/MapView.js'
import { deduplicateDirectoryShops, parseDirectoryShopsText } from '../core/geoPricing.js'
import fs from 'node:fs'
import path from 'node:path'

describe('Public Shops, Map & Verification — map discovery & directory', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('shows all 6 bike shops on MapView sorted nearest-first when customer location moves, while keeping HomeView free of a shop selector', async () => {
    const specs = [
      { id: 'shop_camden_cycles', name: 'Camden Cycles', gh: 'gcpvhv8t' },
      { id: 'shop_bloomsbury_bikeworks', name: 'Bloomsbury Bikeworks', gh: 'gcpvj5qn' },
      { id: 'shop_hampstead_velo', name: 'Hampstead Velo', gh: 'gcpv7fnq' },
      { id: 'shop_hackney_cycles', name: 'Hackney Marsh Cycles', gh: 'gcpvnzx1' },
      { id: 'shop_stratford_gears', name: 'Stratford Gears', gh: 'u10j0nft' },
      { id: 'shop_forest_gate_repairs', name: 'Forest Gate Repairs', gh: 'u10j28rq' }
    ]

    const bundles = []
    for (const s of specs) {
      localFirst.resetState()
      CryptoKeys._cachedKeyPair = null
      localFirst.setRole('shop', {
        displayName: s.name,
        shopName: s.name,
        openingHours: 'Mon-Sat 09:00-18:00',
        geohash: s.gh
      })
      await localFirst.savePart({
        id: `p_${s.id}`,
        title: `${s.name} Tune`,
        itemPrice: 10,
        labourPrice: 30,
        customerSelectable: true
      })
      await localFirst.saveShopPage({
        id: `pg_${s.id}`,
        url: '/',
        title: `${s.name} Home`,
        content: `Welcome to ${s.name}`,
        Weight: 1
      })
      bundles.push(await localFirst.buildPublicShopShareBundle())
    }

    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Jordan' })
    localFirst.setCustomerLocation({ geohash: 'gcpvhv84', radiusKm: 30 })

    // HomeView has NO global shop selector dropdown or map bar
    const homeEl = document.createElement('div')
    const cleanupHome = renderHomeView(homeEl, {
      getPublicShops(cb) {
        cb(bundles)
        return () => {}
      }
    })
    expect(homeEl.querySelector('[data-testid="customer-shop-select"]')).toBeNull()
    expect(homeEl.querySelector('[data-testid="btn-toggle-shop-map"]')).toBeNull()
    cleanupHome()

    // MapView renders ALL 6 eligible bike shops sorted nearest-first to Camden (gcpvhv84)
    const navigated = []
    const mapContainer = document.createElement('div')
    const cleanupMap = renderMapView(mapContainer, {
      ukDirectoryShops: [],
      router: { push: (url) => navigated.push(url) },
      getPublicShops(cb) {
        cb(bundles)
        return () => {}
      }
    })
    const mapCanvas = mapContainer.querySelector('[data-testid="rider-shop-map-canvas"]')
    expect(mapContainer.querySelectorAll('.map-shop-card-active').length).toBe(0)
    const camdenOrder = mapCanvas
      .getAttribute('data-active-shop-ids')
      .split(',')
      .filter(Boolean)
    expect(camdenOrder.length).toBe(6)
    expect(camdenOrder.slice(0, 3)).toEqual([
      'shop_camden_cycles',
      'shop_bloomsbury_bikeworks',
      'shop_hampstead_velo'
    ])

    // Moving customer location to Stratford (u10j0nf5) re-sorts nearest-first
    localFirst.setCustomerLocation({ geohash: 'u10j0nf5', radiusKm: 30 })
    const stratfordOrder = mapCanvas
      .getAttribute('data-active-shop-ids')
      .split(',')
      .filter(Boolean)
    expect(stratfordOrder.length).toBe(6)
    expect(stratfordOrder.slice(0, 3)).toEqual([
      'shop_stratford_gears',
      'shop_forest_gate_repairs',
      'shop_hackney_marsh_cycles'
    ])

    // Clicking View Shop navigates to /shop/:slug; clicking Book navigates to /shop/:slug/book
    const popupForView = mapCanvas._openActiveShopPopup('shop_stratford_gears')
    popupForView.querySelector('[data-testid="map-view-shop-shop_stratford_gears"]').click()
    const popupForBook = mapCanvas._openActiveShopPopup('shop_stratford_gears')
    popupForBook.querySelector('[data-testid="map-book-shop-shop_stratford_gears"]').click()
    expect(navigated).toEqual(['/shop/stratford-gears', '/shop/stratford-gears/book'])
    expect(localFirst.state.selectedShopId).toBeUndefined()

    cleanupMap()
  })

  it('loads compact geohash-first UK independent bike shops text list and deduplicates against active Bikefix shops on MapView', async () => {
    const txtPath = path.resolve(process.cwd(), 'public/uk-independent-bike-shops.txt')
    const rawText = fs.readFileSync(txtPath, 'utf8')
    const directory = parseDirectoryShopsText(rawText)
    expect(directory.length).toBeGreaterThan(500)
    const rawLines = rawText.trim().split('\n')
    expect(directory.length).toBe(rawLines.length)
    expect(directory.every((s) => typeof s.name === 'string' && s.name.trim() && /^[0-9b-hjkmnp-z]{8}$/.test(s.geohash))).toBe(true)

    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      geohash: 'gcpvhv84',
      openingHours: 'Mon-Sat 9:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_camden',
      title: 'Puncture Repair',
      itemPrice: 5,
      labourPrice: 15,
      customerSelectable: true
    })
    const activeBundle = await localFirst.buildPublicShopShareBundle()

    const sampleDirText = [
      'gcpvhv88 Camden Cycles Ltd',
      'gcpvhv84 Renamed Same Address Shop',
      'gcvj2s1b Biggar Bike Shed'
    ].join('\n')
    const deduped = deduplicateDirectoryShops(sampleDirText, [activeBundle])
    expect(deduped).toEqual([{ name: 'Biggar Bike Shed', geohash: 'gcvj2s1b' }])

    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Pat' })
    const mapEl = document.createElement('div')
    const cleanup = renderMapView(mapEl, {
      ukDirectoryShops: parseDirectoryShopsText(sampleDirText),
      getPublicShops(cb) {
        cb([activeBundle])
        return () => {}
      }
    })
    expect(mapEl.querySelectorAll('.map-shop-card-active').length).toBe(0)
    expect(
      mapEl.querySelector('[data-testid="rider-shop-map-canvas"]')?.getAttribute('data-active-shop-count')
    ).toBe('1')
    expect(mapEl.querySelector('[data-testid="map-directory-summary"]')?.textContent).toContain(
      '1 active Bikefix shop(s) · 1 UK independent bike shops'
    )
    cleanup()
  })

  it('keeps workshop staff locked to their own workshop while cyclists browse /shop/:slug without global shop selection', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus Owner',
      shopName: 'Camden Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_own_camden_1',
      title: 'Camden Full Service',
      itemPrice: 10,
      labourPrice: 50,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_own_camden_pub',
      url: '/',
      title: 'Camden Cycles Workshop',
      content: 'Welcome to **Camden Cycles**.',
      Weight: 1,
      published: true
    })
    await localFirst.saveShopPage({
      id: 'sp_own_camden_draft',
      url: '/',
      title: 'Camden Private Draft',
      content: 'Owner-only draft.',
      Weight: 2,
      published: false
    })
    const camdenBundle = await localFirst.buildPublicShopShareBundle()
    const camdenSavedState = localFirst.getPayloadFromState()

    localStorage.clear()
    localFirst.resetState()
    CryptoKeys._cachedKeyPair = null
    localFirst.setRole('shop', {
      displayName: 'Other Owner',
      shopName: 'Other Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Tue-Sat 09:00-17:30'
    })
    await localFirst.savePart({
      id: 'p_ext_other_1',
      title: 'Other Puncture Fix',
      itemPrice: 5,
      labourPrice: 15,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_ext_other_pub',
      url: '/',
      title: 'Other Cycles Info',
      content: 'External shop content.',
      Weight: 1,
      published: true
    })
    const otherBundle = await localFirst.buildPublicShopShareBundle()

    const mockApp = {
      getPublicShops(cb) {
        cb([camdenBundle, otherBundle])
        return () => {}
      }
    }

    for (const staffRole of ['shop', 'receptionist', 'mechanic']) {
      localFirst.resetState()
      localFirst.applyPayloadToState({ ...camdenSavedState, role: staffRole })
      localFirst.setRole(staffRole, {
        displayName: staffRole === 'shop' ? 'Marcus Owner' : `${staffRole} Staff`,
        shopName: 'Camden Cycles',
        shopId: 'shop_camden_cycles'
      })

      expect(localFirst.isWorkshopStaffRole()).toBe(true)
      expect(localFirst.getActiveShopId()).toBe('shop_camden_cycles')
      expect(await localFirst.applyPublicShopBundleForCustomer(otherBundle)).toBe(false)
      expect(await localFirst.importPublicPartsForShop('shop_other_cycles', otherBundle)).toEqual({
        imported: false,
        shopId: '',
        partCount: 0,
        ownerPublicKey: '',
        shopInfo: null
      })

      // HomeView ignores external /shop/:slug deep-links for workshop staff
      const homeEl = document.createElement('div')
      const cleanupHome = renderHomeView(homeEl, mockApp, { shopSlug: 'other-cycles' })
      expect(homeEl.querySelector('[data-testid="shop-storefront-header"]').style.display).toBe('none')
      expect(
        homeEl.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')
      ).toBe('/shop/camden-cycles/book')
      expect(homeEl.textContent).toContain('Camden Cycles Workshop')
      expect(homeEl.textContent).not.toContain('Other Cycles Info')
      expect(homeEl.textContent).toContain('Camden Private Draft')
      expect(homeEl.querySelector('[data-testid="btn-edit-page-sp_own_camden_pub"]')).not.toBeNull()
      cleanupHome()

      // SyncView hides Select/Selected on cached external shops and protects own workshop
      const idbStore = { shop_public: [camdenBundle, otherBundle] }
      const mockSimpleIDB = {
        get: async (k) => idbStore[k],
        set: async (k, v) => {
          idbStore[k] = v
        }
      }
      expect(localFirst.getCachedShops(idbStore.shop_public).map((s) => s.shopId)).toEqual([
        'shop_other_cycles'
      ])
      const syncEl = document.createElement('div')
      const cleanupSync = renderSyncView(syncEl, { SimpleIDB: mockSimpleIDB })
      await new Promise((r) => setTimeout(r, 60))
      expect(syncEl.querySelector('[data-action="select-cached-shop"]')).toBeNull()
      expect(syncEl.querySelector('[data-testid="cached-shop-selected-badge"]')).toBeNull()
      cleanupSync()

      await localFirst.clearAllCachedShops(mockSimpleIDB)
      expect(localFirst.state.parts.some((p) => p.shopId === 'shop_camden_cycles')).toBe(true)
      expect(localFirst.state.shopPages.some((p) => p.shopId === 'shop_camden_cycles')).toBe(true)
      expect(idbStore.shop_public.map((b) => b.shopId)).toEqual(['shop_camden_cycles'])
    }

    // Switching to Cyclist: visiting /shop/other-cycles shows that storefront without persisting global selection
    localFirst.setRole('customer', { displayName: 'Alex Cyclist' })
    expect(localFirst.isWorkshopStaffRole()).toBe(false)
    expect(await localFirst.applyPublicShopBundleForCustomer(otherBundle)).toBe(true)
    expect(localFirst.state.selectedShopId).toBeUndefined()

    const cyclistStorefront = document.createElement('div')
    const cleanupStorefront = renderHomeView(cyclistStorefront, mockApp, {
      shopSlug: 'other-cycles'
    })
    expect(
      cyclistStorefront.querySelector('[data-testid="shop-storefront-header"]').style.display
    ).toBe('')
    expect(cyclistStorefront.textContent).toContain('Other Cycles Info')
    expect(
      cyclistStorefront.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')
    ).toBe('/shop/other-cycles/book')
    cleanupStorefront()

    // Visiting main '/' shows no shop storefront header and links Book In to /jobs/new
    const cyclistMain = document.createElement('div')
    const cleanupMain = renderHomeView(cyclistMain, mockApp)
    expect(cyclistMain.querySelector('[data-testid="shop-storefront-header"]').style.display).toBe(
      'none'
    )
    expect(cyclistMain.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')).toBe(
      '/jobs/new'
    )
    cleanupMain()
  })

  it('scopes bike shop selection strictly to the booking form on /jobs/new (select, change, cancel/save leave no global state)', async () => {
    localFirst.setRole('shop', {
      displayName: 'Owner A',
      shopName: 'Alpha Cycles',
      currency: 'EUR',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_alpha_1',
      title: 'Alpha Tune',
      itemPrice: 10,
      labourPrice: 20,
      customerSelectable: true
    })
    const alphaBundle = await localFirst.buildPublicShopShareBundle()

    localStorage.clear()
    localFirst.resetState()
    CryptoKeys._cachedKeyPair = null
    localFirst.setRole('shop', {
      displayName: 'Owner B',
      shopName: 'Beta Bikes',
      currency: 'GBP',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_beta_1',
      title: 'Beta Service',
      itemPrice: 5,
      labourPrice: 15,
      customerSelectable: true
    })
    const betaBundle = await localFirst.buildPublicShopShareBundle()

    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Casey Rider' })

    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobsView(
      el,
      {
        getPublicShops(cb) {
          cb([alphaBundle, betaBundle])
          return () => {}
        }
      },
      {},
      { section: 'new-job' }
    )
    try {
      // Inline shop selector shows both shops
      expect(el.querySelector('[data-testid="new-job-shop-selector"]')).not.toBeNull()
      el.querySelector('[data-testid="btn-select-shop-shop_alpha_cycles"]').click()

      await new Promise((r) => setTimeout(r, 30))
      expect(el.querySelector('[data-testid="new-job-shop-context"]').textContent).toContain(
        'Alpha Cycles'
      )
      expect(el.querySelector('#btn-save-job').textContent).toContain('Send Booking Request')
      expect(el.querySelector('[data-testid="new-job-part-results"]').textContent).toContain('€')

      // Change shop mid-booking
      el.querySelector('[data-testid="btn-change-booking-shop"]').click()
      expect(el.querySelector('[data-testid="new-job-shop-selector"]')).not.toBeNull()
      el.querySelector('[data-testid="btn-select-shop-shop_beta_bikes"]').click()
      await new Promise((r) => setTimeout(r, 30))
      expect(el.querySelector('[data-testid="new-job-shop-context"]').textContent).toContain(
        'Beta Bikes'
      )
      expect(el.querySelector('[data-testid="new-job-part-results"]').textContent).toContain('£')

      // No global shop selection persisted
      expect(localFirst.state.selectedShopId).toBeUndefined()
      expect(localFirst.getPayloadFromState().selectedShopId).toBeUndefined()
    } finally {
      cleanup()
      el.remove()
    }
  })
})
