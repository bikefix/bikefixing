// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderSyncView } from '../views/SyncView.js'
import { renderHomeView } from '../views/HomeView.js'
import { renderSelectedShopFooter } from '../views/viewUtils.js'
import { deduplicateDirectoryShops, parseDirectoryShopsText } from '../core/geoPricing.js'
import fs from 'node:fs'
import path from 'node:path'

describe('Public Shops, Map & Verification — map discovery & directory', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('shows all 6 bike shops on the map while displaying only the nearest 3 in the HomeView dropdown', async () => {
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

    const container = document.createElement('div')
    const cleanup = renderHomeView(container, {
      getPublicShops(cb) {
        cb(bundles)
        return () => {}
      }
    })

    // Dropdown shows Default + nearest 3 to Camden (gcpvhv84)
    const selectEl = container.querySelector('[data-testid="customer-shop-select"]')
    const optionValues = Array.from(selectEl.querySelectorAll('option'))
      .map((o) => o.value)
      .filter(Boolean)
    expect(optionValues).toEqual([
      'shop_camden_cycles',
      'shop_bloomsbury_bikeworks',
      'shop_hampstead_velo'
    ])

    // Opening the Map renders ALL 6 eligible bike shop pins
    container.querySelector('[data-testid="btn-toggle-shop-map"]').click()
    const mapPins = container.querySelectorAll('[data-testid^="map-shop-pin-"]')
    expect(mapPins.length).toBe(6)

    // Moving customer location to Stratford (u10j0nf5) switches the dropdown to the new nearest 3
    localFirst.setCustomerLocation({ geohash: 'u10j0nf5', radiusKm: 30 })
    const selectEl2 = container.querySelector('[data-testid="customer-shop-select"]')
    const optionValues2 = Array.from(selectEl2.querySelectorAll('option'))
      .map((o) => o.value)
      .filter(Boolean)
    expect(optionValues2).toEqual([
      'shop_stratford_gears',
      'shop_forest_gate_repairs',
      'shop_hackney_marsh_cycles'
    ])
    expect(container.querySelectorAll('[data-testid^="map-shop-pin-"]').length).toBe(6)

    cleanup()
  })

  it('loads compact geohash-first UK independent bike shops text list and deduplicates against active Bikefix shops on the map', async () => {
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

    // Text format: `<8-char-geohash> <Shop Name>` per line
    const sampleDirText = [
      'gcpvhv88 Camden Cycles Ltd',
      'gcpvhv84 Renamed Same Address Shop',
      'gcvj2s1b Biggar Bike Shed'
    ].join('\n')
    const deduped = deduplicateDirectoryShops(sampleDirText, [activeBundle])
    expect(deduped).toEqual([{ name: 'Biggar Bike Shed', geohash: 'gcvj2s1b' }])

    localFirst.setRole('customer', { displayName: 'Pat' })
    localFirst.setSelectedShop('')
    const homeEl = document.createElement('div')
    const cleanup = renderHomeView(homeEl, {
      ukDirectoryShops: parseDirectoryShopsText(sampleDirText),
      getPublicShops(cb) {
        cb([activeBundle])
        return () => {}
      }
    })
    homeEl.querySelector('[data-testid="btn-toggle-shop-map"]').click()
    expect(homeEl.querySelectorAll('[data-testid^="map-shop-pin-"]').length).toBe(1)
    expect(homeEl.querySelector('[data-testid="map-directory-summary"]')?.textContent).toContain(
      '1 active Bikefix shop(s) · 1 UK independent bike shops'
    )
    cleanup()
  })

  it('applies bike shop selection only to cyclists, while shop owners, receptionists, and mechanics always use their own workshop', async () => {
    // 1. Build two distinct signed public shop bundles: Own Workshop ("Camden Cycles") and External ("Other Cycles")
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

    const footerEl = document.createElement('footer')
    document.body.appendChild(footerEl)

    try {
      // 2. Verify all three workshop staff roles: shop owner, receptionist, and mechanic
      for (const staffRole of ['shop', 'receptionist', 'mechanic']) {
        localFirst.resetState()

        // Simulate a visitor who had previously selected an external shop before becoming workshop staff
        await localFirst.applyPublicShopBundleForCustomer(otherBundle)
        expect(localFirst.getSelectedShopId()).toBe('shop_other_cycles')
        expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(true)

        // Hydrate their workshop data and switch into the staff role
        localFirst.applyPayloadToState({
          ...camdenSavedState,
          role: staffRole,
          selectedShopId: 'shop_other_cycles',
          selectedShopPublicKey: otherBundle.ownerPublicKey,
          selectedShopInfo: {
            shopId: 'shop_other_cycles',
            shopName: 'Other Cycles'
          }
        })
        localFirst.setRole(staffRole, {
          displayName: staffRole === 'shop' ? 'Marcus Owner' : `${staffRole} Staff`,
          shopName: 'Camden Cycles',
          shopId: 'shop_camden_cycles'
        })

        // Core getters ignore selectedShopId for workshop staff; mutators are no-ops
        expect(localFirst.isWorkshopStaffRole()).toBe(true)
        expect(localFirst.getActiveShopId()).toBe('shop_camden_cycles')
        expect(localFirst.getSelectedShopId()).toBe('')
        expect(localFirst.getSelectedShopPublicKey()).toBe('')
        expect(localFirst.getSelectedShopInfo()).toBeNull()
        expect(localFirst.setSelectedShop('shop_other_cycles', otherBundle.ownerPublicKey)).toBe('')
        expect(await localFirst.applyPublicShopBundleForCustomer(otherBundle)).toBe(false)
        expect(await localFirst.importPublicPartsForShop('shop_other_cycles', otherBundle)).toEqual({
          imported: false,
          shopId: '',
          partCount: 0
        })
        expect(await localFirst.maybeAutoSelectDefaultShop([otherBundle], otherBundle.ownerPublicKey)).toBe(
          false
        )

        // Persistent Selected Bike Shop footer MUST stay hidden for workshop staff
        expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(false)
        expect(footerEl.style.display).toBe('none')
        expect(document.body.classList.contains('has-selected-shop-footer')).toBe(false)

        // HomeView hides cyclist shop selector/map/location, uses own shop pages & booking link,
        // and ignores external /shop/:slug deep-links for shop selection
        const homeEl = document.createElement('div')
        const cleanupHome = renderHomeView(homeEl, mockApp, { shopSlug: 'other-cycles' })
        expect(homeEl.querySelector('[data-testid="customer-shop-selector-bar"]').style.display).toBe(
          'none'
        )
        expect(homeEl.querySelector('[data-testid="customer-shop-select"]')).toBeNull()
        expect(homeEl.querySelector('[data-testid="btn-toggle-shop-map"]')).toBeNull()
        expect(homeEl.querySelector('[data-testid="btn-toggle-customer-location"]')).toBeNull()
        expect(
          homeEl.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')
        ).toBe('/shop/camden-cycles/book')
        expect(homeEl.textContent).toContain('Camden Cycles Workshop')
        expect(homeEl.textContent).not.toContain('Other Cycles Info')
        expect(homeEl.textContent).toContain('Camden Private Draft')
        expect(homeEl.querySelector('[data-testid="btn-edit-page-sp_own_camden_pub"]')).not.toBeNull()
        cleanupHome()

        // JobsView booking route deep-link to an external shop does NOT switch staff away from their own workshop
        const jobsEl = document.createElement('div')
        const cleanupJobs = renderJobsView(
          jobsEl,
          mockApp,
          { shopSlug: 'other-cycles' },
          { section: 'new-job' }
        )
        expect(localFirst.getSelectedShopId()).toBe('')
        cleanupJobs()

        // SyncView hides Select/Selected on cached external shops and protects own workshop for ALL staff roles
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

        // Clearing external cache preserves own shop's parts & pages for owner, receptionist, AND mechanic
        await localFirst.clearAllCachedShops(mockSimpleIDB)
        expect(localFirst.state.parts.some((p) => p.shopId === 'shop_camden_cycles')).toBe(true)
        expect(localFirst.state.shopPages.some((p) => p.shopId === 'shop_camden_cycles')).toBe(true)
        expect(idbStore.shop_public.map((b) => b.shopId)).toEqual(['shop_camden_cycles'])
      }

      // 3. Switching to Cyclist ('customer') re-enables bike shop selection, selector UI, and footer
      localFirst.setRole('customer', { displayName: 'Alex Cyclist' })
      expect(localFirst.isWorkshopStaffRole()).toBe(false)
      expect(await localFirst.applyPublicShopBundleForCustomer(otherBundle)).toBe(true)
      expect(localFirst.getSelectedShopId()).toBe('shop_other_cycles')
      expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(true)
      expect(footerEl.querySelector('[data-testid="selected-shop-footer-name"]').textContent).toBe(
        'Other Cycles'
      )

      const cyclistHome = document.createElement('div')
      const cleanupCyclistHome = renderHomeView(cyclistHome, mockApp)
      expect(
        cyclistHome.querySelector('[data-testid="customer-shop-selector-bar"]').style.display
      ).toBe('')
      expect(cyclistHome.textContent).toContain('Other Cycles Info')
      expect(
        cyclistHome.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')
      ).toBe('/shop/other-cycles/book')
      cleanupCyclistHome()
    } finally {
      footerEl.remove()
    }
  })
})
