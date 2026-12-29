/**
 * E2E Test: Customer picks a bike shop from 6 shops in the inline
 * shop selector when starting a new job (no shop pre-selected).
 *
 * Verifies:
 *   1. Six bike shops publish signed shop_public bundles to Firestore Emulator.
 *   2. Customer opens /jobs/new with no shop selected → inline shop selector page
 *      appears instead of the old "Choose a shop on the homepage" hint.
 *   3. Shop selector search bar filters shops by name / parts.
 *   4. Selecting a shop returns the customer to the new job page with
 *      the shop context populated and "Send Booking Request" button.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  setupAndPublishShop,
  pauseIfWatching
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
  const server = await startPreviewServer(4193)
  let browser

  try {
    browser = await chromium.launch({ headless: true })

    // Publish 6 ECDSA-signed bike shops
    await Promise.all(SHOPS.slice(0, 3).map((s) => publishShopViaUi(browser, server.baseUrl, s)))
    await Promise.all(SHOPS.slice(3, 6).map((s) => publishShopViaUi(browser, server.baseUrl, s)))

    // Customer opens /jobs/new with no shop selected → inline shop selector page
    const { page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Alex Cyclist')

    await custPage.goto(`${server.baseUrl}/jobs/new?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await custPage.waitForSelector('[data-testid="create-job-panel"]', { timeout: 15000 })

    // Wait for the inline shop selector page (not the old homepage hint)
    await custPage.waitForSelector(
      '[data-testid="new-job-shop-selector"]',
      { timeout: 30000 }
    )

    // Poll for shops to appear (Firestore may take time to sync)
    let shopsFound = false
    for (let i = 0; i < 30; i++) {
      const count = await custPage.locator('[data-testid^="btn-select-shop-"]').count()
      const hasStratford = await custPage.locator('[data-testid="btn-select-shop-shop_stratford_gears"]').count() > 0
      if (count >= 6 && hasStratford) {
        shopsFound = true
        break
      }
      await custPage.waitForTimeout(1000)
    }
    if (!shopsFound) {
      const debug = await custPage.evaluate(() => ({
        count: document.querySelectorAll('[data-testid^="btn-select-shop-"]')?.length || 0,
        names: Array.from(document.querySelectorAll('[data-testid^="btn-select-shop-"]')).map(c => c.textContent?.trim())
      }))
      console.log('DEBUG shops state:', debug)
      throw new Error(`Expected 6+ shops with Stratford Gears, got ${debug.count}: ${debug.names.join(', ')}`)
    }

    // The old "Choose a shop on the homepage" hint should NOT appear
    const shopContextText = await custPage
      .locator('[data-testid="new-job-shop-selector"]')
      .textContent()
    assert.ok(
      shopContextText.includes('Choose a Bike Shop'),
      'Shop selector page shows "Choose a Bike Shop" heading'
    )
    assert.ok(
      !shopContextText.includes('Choose a shop on the homepage'),
      'Old homepage hint is replaced by inline shop selector'
    )

    // All 6 shops should appear in the selector list
    const shopCards = await custPage
      .locator('[data-testid^="btn-select-shop-"]')
      .count()
    assert.ok(
      shopCards >= 6,
      `Shop selector lists all 6 shops (got ${shopCards})`
    )

    // SCENARIO: Search bar filters shops by name
    let searchInput = await custPage.waitForSelector(
      '#new-job-shop-selector-search',
      { timeout: 5000 }
    )
    await searchInput.fill('Stratford')
    await custPage.waitForTimeout(500)

    const stratfordCards = await custPage
      .locator('[data-testid^="btn-select-shop-"]')
      .count()
    assert.ok(
      stratfordCards === 1,
      `Search "Stratford" returns exactly 1 shop (got ${stratfordCards})`
    )

    const stratfordName = await custPage
      .locator('[data-testid="btn-select-shop-shop_stratford_gears"]')
      .locator('..')
      .locator('..')
      .textContent()
    assert.ok(stratfordName.includes('Stratford Gears'), 'Search result shows Stratford Gears')

    // Clear search and select a different shop by name
    searchInput = await custPage.waitForSelector('#new-job-shop-selector-search', { timeout: 5000 })
    await searchInput.fill('')
    await custPage.waitForTimeout(300)
    const allCardsAfterClear = await custPage
      .locator('[data-testid^="btn-select-shop-"]')
      .count()
    assert.ok(
      allCardsAfterClear >= 6,
      `Clearing search shows all 6+ shops again (got ${allCardsAfterClear})`
    )

    // Map toggle button should be available in the selector (while selector page is still visible)
    const mapBtnVisible = await custPage.isVisible(
      '[data-testid="btn-new-job-shop-selector-map"]'
    )
    assert.ok(mapBtnVisible, 'Shop selector page shows Map toggle button')

    // SCENARIO: Select Camden Cycles → returns to new job page with shop context
    await custPage.click('[data-testid="btn-select-shop-shop_camden_cycles"]')
    await custPage.waitForTimeout(2000)

    // Should be back on the new job page with shop context populated
    await custPage.waitForSelector('#new-job-shop-context', { timeout: 15000 })
    const contextText = await custPage
      .locator('#new-job-shop-context')
      .textContent()
    assert.ok(
      contextText.includes('Camden Cycles'),
      `Shop context shows selected shop "Camden Cycles" (got: ${contextText})`
    )

    // Save button should say "Send Booking Request" (not "Save Job")
    const saveBtn = await custPage.waitForSelector('#btn-save-job', { timeout: 5000 })
    const saveBtnText = await saveBtn.textContent()
    assert.ok(
      saveBtnText.includes('Send Booking Request'),
      `Save button says "Send Booking Request" (got: ${saveBtnText})`
    )

    // No persistent global selected shop footer should exist
    assert.equal(await custPage.$('[data-testid="selected-shop-footer"]'), null)

    // "Change shop" button reopens the inline selector so the cyclist can switch mid-booking
    await custPage.click('[data-testid="btn-change-booking-shop"]')
    await custPage.waitForSelector('[data-testid="new-job-shop-selector"]', { timeout: 5000 })

    console.log(
      'PASS: e2e-new-job-shop-selector-emulator (Customer picks from 6 shops in inline shop selector, search filters, returns to new job page with shop context!)'
    )
    await pauseIfWatching()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-new-job-shop-selector-emulator:', err.message)
  process.exit(1)
})
