/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * Verifies private part metadata (cost, lastOrder, orderedBy, internalNotes)
 * synchronization across:
 * - Catalogue part creation with private fields
 * - Customer booking flow (metadata NOT leaked to customer)
 * - Shop accepting booking (metadata merged into job services)
 * - JobView re-render after IndexedDB hydration
 * - Public Customer Menu privacy
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  selectCustomerShopFromHome,
  waitForEmulatorDoc,
  waitForActiveRole,
  clickContextMenuItem,
  clickStatusNav,
  openJobMore
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function run() {
  const server = await startPreviewServer(4179)
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // SETUP: Bike Shop creates parts with private metadata
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Test Bike Shop')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Test Bike Shop')
    await shopPage.fill('#onboarding-owner-name', 'Owner')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0002')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Fri 9:00-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    // Create a Customer Menu part WITH private metadata
    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.fill('#cat-part-title', 'Full Suspension Service')
    await shopPage.fill('#cat-part-category', 'Servicing')
    await shopPage.fill('#cat-part-make', 'Fox')
    await shopPage.fill('#cat-part-item-price', '80')
    await shopPage.fill('#cat-part-labour-price', '120')
    await shopPage.fill('#cat-part-last-order', '2026-10-15')
    await shopPage.fill('#cat-part-ordered-by', 'Mechanic Tom')
    await shopPage.fill('#cat-part-internal-notes', 'Requires nitrogen charge tool')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')

    await shopPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="parts-catalogue-table"]')
      return el && el.textContent.includes('Full Suspension Service')
    })

    // Cost is not shown in the UI any more; seed it behind the scenes via the core API
    const seededCost = await shopPage.evaluate(() => {
      const part = window.HabitualCore.getPartsCatalogue().find((p) => p.title === 'Full Suspension Service')
      return part ? window.HabitualCore.savePrivatePart(part.id, { cost: 65 })?.cost : null
    })
    assert.equal(seededCost, 65, 'Private cost must be stored behind the scenes')

    // Publish to Firestore
    await shopPage.click('[data-testid="btn-banner-publish-public"]')
    await waitForEmulatorDoc(
      'shop_public',
      'shop_test_bike_shop',
      (json) => Boolean(json?.fields?.signature?.stringValue)
    )

    // ------------------------------------------------------------------
    // TEST 1: Customer books job - private metadata NOT visible to customer
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Test Customer')

    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Santa Cruz')
    await custPage.fill('#bike-form-model', 'Bronson')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="bikes-list-section"]')?.textContent.includes('Santa Cruz Bronson')
    )

    await selectCustomerShopFromHome(custPage, server.baseUrl, 'shop_test_bike_shop')
    await custPage.click('[data-action="new-job-for-bike"]')

    await custPage.waitForFunction(() => {
      const res = document.querySelector('[data-testid="new-job-part-results"]')
      return res && res.textContent.includes('Full Suspension Service')
    })

    // Verify customer picker shows NO private metadata
    const custPickerText = await custPage.textContent('[data-testid="new-job-part-results"]')
    assert.ok(!custPickerText.includes('Requires nitrogen charge tool'), 'Customer picker: private notes must NOT leak')
    assert.ok(!custPickerText.includes('2026-10-15'), 'Customer picker: private lastOrder must NOT leak')
    assert.ok(!custPickerText.includes('65.00'), 'Customer picker: private cost must NOT leak')
    assert.ok(!custPickerText.includes('Mechanic Tom'), 'Customer picker: private orderedBy must NOT leak')

    // Stage and submit booking
    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-20 10:00')
    await custPage.fill('#new-job-notes', 'Suspension feels harsh')
    await custPage.click('[data-testid="btn-save-new-job"]')

    await custPage.waitForFunction(() => {
      const list = document.querySelector('[data-testid="jobs-list"]')
      return list && list.textContent.includes('Santa Cruz Bronson')
    })

    // Wait for booking to be sent
    await custPage.waitForFunction(
      () => {
        const badge = document.querySelector('[data-testid="booking-delivery-badge"]')
        return badge && badge.textContent.includes('Sent to Test Bike Shop')
      },
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // TEST 2: Shop receives booking, opens JobView - waits for IndexedDB hydration
    //         then verifies private metadata IS visible to shop
    // ------------------------------------------------------------------
    await shopPage.click('#btn-close-parts-catalogue')
    await clickStatusNav(shopPage, 'PendingApproval')

    await shopPage.waitForFunction(
      () => {
        const list = document.querySelector('[data-testid="jobs-list"]')
        return list && list.textContent.includes('Santa Cruz Bronson')
      },
      { timeout: 15000 }
    )

    const shopJobHref = await shopPage.getAttribute('.job-card a[href^="/job/"]', 'href')
    assert.ok(shopJobHref, 'Expected JobView link on shop job card')

    // Navigate and wait for initial render + re-render after IndexedDB hydration
    await shopPage.goto(`${server.baseUrl}${shopJobHref}`, { waitUntil: 'domcontentloaded' })
    await openJobMore(shopPage)
    await shopPage.waitForSelector('[data-testid="shop-booking-decision-panel"]')

    // Wait for private metadata to appear (async IndexedDB hydration triggers re-render)
    await shopPage.waitForFunction(
      () => {
        const detailEl = document.querySelector('.job-detail-view')
        if (!detailEl) return false
        const text = detailEl.textContent || ''
        return text.includes('Requires nitrogen charge tool') &&
               text.includes('2026-10-15') &&
               text.includes('Mechanic Tom')
      },
      { timeout: 10000 }
    )

    // Verify all private metadata fields are present
    const shopDetailText = await shopPage.textContent('.job-detail-view')
    assert.ok(shopDetailText.includes('Requires nitrogen charge tool'), 'Shop JobView: internalNotes visible')
    assert.ok(shopDetailText.includes('2026-10-15'), 'Shop JobView: lastOrder visible')
    assert.ok(shopDetailText.includes('Mechanic Tom'), 'Shop JobView: orderedBy visible')
    // Cost is stored behind the scenes but deliberately never shown, even to the shop
    assert.ok(!shopDetailText.includes('Cost:'), 'Shop JobView: cost hidden from Workshop UI')

    // Verify customer drop-off time is shown
    assert.ok(shopDetailText.includes('2026-12-20 10:00'), 'Shop JobView: customer drop-off time visible')

    // ------------------------------------------------------------------
    // TEST 3: Shop accepts booking with confirmed time
    // ------------------------------------------------------------------
    await shopPage.fill('[data-testid="shop-confirmed-dropoff-time"]', '2026-12-20 11:30')
    await shopPage.click('[data-testid="btn-accept-job"]')

    await shopPage.waitForFunction(() => {
      const label = document.querySelector('[data-testid="booking-status-label"]')?.textContent || ''
      return label.includes('Accepted')
    })

    // After acceptance, verify private metadata still visible in JobView
    const shopDetailAfterAccept = await shopPage.textContent('.job-detail-view')
    assert.ok(shopDetailAfterAccept.includes('Requires nitrogen charge tool'), 'After accept: internalNotes still visible')
    assert.ok(shopDetailAfterAccept.includes('2026-10-15'), 'After accept: lastOrder still visible')
    assert.ok(shopDetailAfterAccept.includes('Mechanic Tom'), 'After accept: orderedBy still visible')

    // ------------------------------------------------------------------
    // TEST 4: Customer opens JobView - private metadata NEVER visible
    // First wait for customer to receive the acceptance alert
    await custPage.waitForFunction(
      () => {
        const alertEl = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alertEl &&
          alertEl.getAttribute('data-booking-status') === 'accepted' &&
          alertEl.textContent.includes('2026-12-20 11:30')
        )
      },
      { timeout: 15000 }
    )

    const custJobHref = await custPage.getAttribute('.job-card a[href^="/job/"]', 'href')
    await custPage.goto(`${server.baseUrl}${custJobHref}`, { waitUntil: 'domcontentloaded' })
    await openJobMore(custPage)
    await custPage.waitForSelector('[data-testid="booking-section"]')

    const custDetailText = await custPage.textContent('.job-detail-view')
    assert.ok(custDetailText.includes('2026-12-20 10:00'), 'Customer: customer drop-off time visible')
    assert.ok(custDetailText.includes('2026-12-20 11:30'), 'Customer: shop confirmed time visible')
    assert.ok(!custDetailText.includes('Requires nitrogen charge tool'), 'Customer: private notes NOT visible')
    assert.ok(!custDetailText.includes('2026-10-15'), 'Customer: private lastOrder NOT visible')
    assert.ok(!custDetailText.includes('Mechanic Tom'), 'Customer: private orderedBy NOT visible')
    assert.ok(!custDetailText.includes('Cost:'), 'Customer: private cost NOT visible')

    // ------------------------------------------------------------------
    // TEST 5: Verify public Customer Menu does NOT contain private metadata
    // ------------------------------------------------------------------
    const pubDoc = await waitForEmulatorDoc(
      'shop_public',
      'shop_test_bike_shop',
      (json) => Boolean(json?.fields?.signature?.stringValue)
    )
    const rawPubJson = JSON.stringify(pubDoc)
    assert.ok(rawPubJson.includes('Full Suspension Service'), 'Public part published')
    assert.ok(!rawPubJson.includes('Requires nitrogen charge tool'), 'Public: internalNotes NOT leaked')
    assert.ok(!rawPubJson.includes('2026-10-15'), 'Public: lastOrder NOT leaked')
    assert.ok(!rawPubJson.includes('65.00'), 'Public: cost NOT leaked')
    assert.ok(!rawPubJson.includes('Mechanic Tom'), 'Public: orderedBy NOT leaked')

    console.log('PASS: e2e-private-parts-sync-emulator (All private metadata sync scenarios verified!)')
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-private-parts-sync-emulator:', err)
  process.exit(1)
})