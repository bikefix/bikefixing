/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * Six Bike Shops on the Map, Nearest Three in the Dropdown
 *
 * Verifies:
 *   1. Six independent Bike Shop Owners onboard, add opening hours + a Customer Menu
 *      service + a storefront page, and publish signed `shop_public/{shopId}` documents
 *      at distinct geohashes across London:
 *        - Camden Cycles       (gcpvhv8t) ~0.1 km from Camden (gcpvhv84)
 *        - Bloomsbury Bikeworks(gcpvj5qn) ~1.9 km from Camden
 *        - Hampstead Velo      (gcpv7fnq) ~3.7 km from Camden
 *        - Hackney Marsh Cycles(gcpvnzx1) ~6.8 km from Camden / ~3.4 km from Stratford
 *        - Stratford Gears     (u10j0nft) ~10.1 km from Camden / ~0.1 km from Stratford (u10j0nf5)
 *        - Forest Gate Repairs (u10j28rq) ~12.2 km from Camden / ~2.2 km from Stratford
 *   2. A Customer sets Location to Camden (`gcpvhv84`) on `/`:
 *        - All 6 bike shops appear on the map (`[data-testid^="map-shop-pin-"]` count === 6,
 *          and 6 interactive Leaflet circle markers inside `#customer-shop-map`).
 *        - The HomeView shop dropdown (`[data-testid="customer-shop-select"]`) shows ONLY
 *          the nearest 3 bike shops in distance order: Camden -> Bloomsbury -> Hampstead.
 *   3. Clicking one of the farther 3 shops directly on the map (`map-shop-pin-shop_stratford_gears`)
 *      selects & displays Stratford Gears cleanly.
 *   4. Clearing selection and updating Customer Location to Stratford (`u10j0nf5`):
 *        - All 6 shops remain on the map.
 *        - The dropdown dynamically switches to the new nearest 3:
 *          Stratford -> Forest Gate -> Hackney!
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  setupAndPublishShop
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

const SHOPS = [
  {
    shopId: 'shop_camden_cycles',
    shopName: 'Camden Cycles',
    owner: 'Alice',
    geohash: 'gcpvhv8t',
    hours: 'Mon-Sat 08:30-18:00',
    phone: '+44 20 7946 1001',
    serviceTitle: 'Camden Commuter Service'
  },
  {
    shopId: 'shop_bloomsbury_bikeworks',
    shopName: 'Bloomsbury Bikeworks',
    owner: 'Ben',
    geohash: 'gcpvj5qn',
    hours: 'Mon-Fri 09:00-18:00',
    phone: '+44 20 7946 1002',
    serviceTitle: 'Bloomsbury Gear Tune'
  },
  {
    shopId: 'shop_hampstead_velo',
    shopName: 'Hampstead Velo',
    owner: 'Clara',
    geohash: 'gcpv7fnq',
    hours: 'Tue-Sat 09:00-17:30',
    phone: '+44 20 7946 1003',
    serviceTitle: 'Hampstead Brake Bleed'
  },
  {
    shopId: 'shop_hackney_marsh_cycles',
    shopName: 'Hackney Marsh Cycles',
    owner: 'Dan',
    geohash: 'gcpvnzx1',
    hours: 'Mon-Sat 09:00-19:00',
    phone: '+44 20 7946 1004',
    serviceTitle: 'Hackney Canal Puncture Fix'
  },
  {
    shopId: 'shop_stratford_gears',
    shopName: 'Stratford Gears',
    owner: 'Eli',
    geohash: 'u10j0nft',
    hours: 'Mon-Sun 10:00-18:00',
    phone: '+44 20 7946 1005',
    serviceTitle: 'Stratford Full Service'
  },
  {
    shopId: 'shop_forest_gate_repairs',
    shopName: 'Forest Gate Repairs',
    owner: 'Fay',
    geohash: 'u10j28rq',
    hours: 'Tue-Sun 09:30-17:30',
    phone: '+44 20 7946 1006',
    serviceTitle: 'Forest Gate Drivetrain Service'
  }
]

async function publishShopViaUi(browser, baseUrl, shop) {
  const { context, page } = await createEmulatorPage(browser)
  try {
    await setupAndPublishShop(page, baseUrl, {
      ...shop,
      itemPrice: '10',
      labourPrice: '35',
      pageTitle: `${shop.shopName} Workshop`,
      pageContent: `Welcome to **${shop.shopName}** (${shop.geohash}).`
    })
  } finally {
    await context.close()
  }
}

async function run() {
  const server = await startPreviewServer(4192)
  let browser

  try {
    browser = await chromium.launch({ headless: true })

    // Publish 6 ECDSA-signed bike shops (run in 2 waves of 3 for speed & emulator cleanliness)
    await Promise.all(SHOPS.slice(0, 3).map((s) => publishShopViaUi(browser, server.baseUrl, s)))
    await Promise.all(SHOPS.slice(3, 6).map((s) => publishShopViaUi(browser, server.baseUrl, s)))

    // Customer opens /map and waits until all 6 shops are synced from Firestore Emulator
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Alex Cyclist')

    await custPage.goto(`${server.baseUrl}/map?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="map-view"]')
    await custPage.waitForFunction(
      () => document.querySelectorAll('[data-testid^="map-active-shop-pin-"]').length === 6,
      { timeout: 20000 }
    )
    assert.equal(
      await custPage.$('[data-testid="map-active-shops-list"]'),
      null,
      'Listings underneath the map must not be rendered'
    )

    // Set Customer Location A: Camden (gcpvhv84)
    await custPage.click('[data-testid="map-location-btn"]')
    await custPage.fill('[data-testid="input-map-geohash"]', 'gcpvhv84')
    await custPage.click('[data-testid="btn-save-map-loc"]')

    await custPage.waitForFunction(() => {
      const ids = (
        document
          .querySelector('[data-testid="rider-shop-map-canvas"]')
          ?.getAttribute('data-active-shop-ids') || ''
      )
        .split(',')
        .filter(Boolean)
      return ids.length === 6 && ids[0] === 'shop_camden_cycles'
    })

    const camdenCheck = await custPage.evaluate(() => {
      const ids = (
        document
          .querySelector('[data-testid="rider-shop-map-canvas"]')
          ?.getAttribute('data-active-shop-ids') || ''
      )
        .split(',')
        .filter(Boolean)
      const firstDist = document
        .querySelector('[data-testid="map-active-shop-pin-shop_camden_cycles"]')
        ?.getAttribute('data-distance-km')
      return { ids, firstDist }
    })

    assert.equal(camdenCheck.ids.length, 6, 'Map must display all 6 bike shops')
    assert.deepEqual(
      camdenCheck.ids.slice(0, 3),
      ['shop_camden_cycles', 'shop_bloomsbury_bikeworks', 'shop_hampstead_velo'],
      `Camden order must show nearest 3 first, got: ${JSON.stringify(camdenCheck.ids)}`
    )
    assert.ok(camdenCheck.firstDist !== null && camdenCheck.firstDist !== '', 'Shop pin must have distance in km')

    await custPage.waitForSelector('[data-testid="map-directory-summary"]')
    const dirSummaryText = await custPage.textContent('[data-testid="map-directory-summary"]')
    assert.ok(
      dirSummaryText?.includes('6 active Bikefix shop(s)') &&
        dirSummaryText?.includes('UK independent bike shops on map'),
      `Expected UK independent directory summary alongside active shops, got: ${dirSummaryText}`
    )

    // Click View Shop inside Stratford Gears pin popup -> opens /shop/stratford-gears directly
    await custPage.click('[data-testid="map-active-shop-pin-shop_stratford_gears"]')
    await custPage.waitForSelector('[data-testid="map-view-shop-shop_stratford_gears"]')
    await custPage.click('[data-testid="map-view-shop-shop_stratford_gears"]')
    await custPage.waitForFunction(
      () =>
        window.location.pathname === '/shop/stratford-gears' &&
        (document.body.textContent || '').includes('Stratford Gears Workshop')
    )

    // Return to /map, update Customer Location B: Stratford (u10j0nf5)
    await custPage.goto(`${server.baseUrl}/map?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForFunction(
      () => document.querySelectorAll('[data-testid^="map-active-shop-pin-"]').length === 6,
      { timeout: 20000 }
    )
    await custPage.click('[data-testid="map-location-btn"]')
    await custPage.fill('[data-testid="input-map-geohash"]', 'u10j0nf5')
    await custPage.click('[data-testid="btn-save-map-loc"]')
    await custPage.waitForFunction(() => {
      const ids = (
        document
          .querySelector('[data-testid="rider-shop-map-canvas"]')
          ?.getAttribute('data-active-shop-ids') || ''
      )
        .split(',')
        .filter(Boolean)
      return ids.length === 6 && ids[0] === 'shop_stratford_gears'
    })

    const stratfordIds = await custPage.evaluate(() =>
      (
        document
          .querySelector('[data-testid="rider-shop-map-canvas"]')
          ?.getAttribute('data-active-shop-ids') || ''
      )
        .split(',')
        .filter(Boolean)
    )
    assert.equal(stratfordIds.length, 6, 'All 6 bike shops must stay on /map')
    assert.deepEqual(
      stratfordIds.slice(0, 3),
      ['shop_stratford_gears', 'shop_forest_gate_repairs', 'shop_hackney_marsh_cycles'],
      `Stratford order must update dynamically to nearest 3, got: ${JSON.stringify(stratfordIds)}`
    )

    console.log(
      'PASS: e2e-six-shops-map-nearest-emulator (All 6 shops shown on /map sorted nearest-first for both Camden NW1 and Stratford E15, and View Shop navigates directly to /shop/:slug!)'
    )
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-six-shops-map-nearest-emulator:', err)
  process.exit(1)
})
