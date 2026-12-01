/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * Customer books a job with a bike & a service from a Bike Shop's Customer Menu,
 * verifies private part metadata (cost, lastOrder, orderedBy, internalNotes) stays
 * strictly private to the Bike Shop, sets customer drop-off time, Bike Shop accepts
 * with a confirmed drop-off time, and Customer receives the live "Accepted" alert
 * showing both drop-off times.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function run() {
  const server = await startPreviewServer(4178)
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP OWNER: Setup shop, add Customer Menu service with
    //    associated private part data (cost, lastOrder, orderedBy, notes),
    //    and publish public storefront to Firestore Emulator
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Camden Cycles')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Camden Cycles')
    await shopPage.fill('#onboarding-owner-name', 'Alex')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0001')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Fri 9:00-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await shopPage.waitForSelector('[data-testid="active-role-badge"]')

    // Open Parts panel and add a Customer Menu service with private shop-only metadata
    await shopPage.click('[data-testid="btn-parts-catalogue"]')
    await shopPage.fill('#cat-part-title', 'Full Gear & Brake Tune')
    await shopPage.fill('#cat-part-category', 'Servicing')
    await shopPage.fill('#cat-part-make', 'Shimano')
    await shopPage.fill('#cat-part-item-price', '15')
    await shopPage.fill('#cat-part-labour-price', '45')
    await shopPage.fill('#cat-part-cost', '12.50')
    await shopPage.fill('#cat-part-last-order', '2026-11-20')
    await shopPage.fill('#cat-part-ordered-by', 'Alex')
    await shopPage.fill('#cat-part-internal-notes', 'Shelf B3 wholesale')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')

    await shopPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="parts-catalogue-table"]')
      return (
        el &&
        el.textContent.includes('Full Gear & Brake Tune') &&
        el.textContent.includes('Shelf B3 wholesale')
      )
    })

    // Publish signed public Customer Menu to Firestore Emulator (`shop_public/shop_camden_cycles`)
    await shopPage.click('[data-testid="btn-banner-publish-public"]')
    const pubDoc = await waitForEmulatorDoc(
      'shop_public',
      'shop_camden_cycles',
      (json) => Boolean(json?.fields?.signature?.stringValue)
    )
    const rawPubJson = JSON.stringify(pubDoc)
    assert.ok(rawPubJson.includes('Full Gear & Brake Tune'), 'Public part must be published')
    assert.ok(!rawPubJson.includes('Shelf B3 wholesale'), 'Private internalNotes must NOT leak to shop_public')
    assert.ok(!rawPubJson.includes('2026-11-20'), 'Private lastOrder must NOT leak to shop_public')
    assert.ok(!rawPubJson.includes('12.5'), 'Private wholesale cost must NOT leak to shop_public')

    // ------------------------------------------------------------------
    // 2. CUSTOMER: Separate browser context, add bike, pick Bike Shop's
    //    Customer Menu service, enter customer drop-off time, share job
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Jamie Rider')

    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Brompton')
    await custPage.fill('#bike-form-model', 'P Line')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="bikes-list-section"]')?.textContent.includes('Brompton P Line')
    )

    // Open "+ Job" for this bike, select "Camden Cycles" -> imports verified Customer Menu
    await custPage.click('[data-action="new-job-for-bike"]')
    await custPage.waitForSelector('[data-testid="new-job-shop-select"]')
    await custPage.waitForFunction(() => {
      const sel = document.querySelector('[data-testid="new-job-shop-select"]')
      return sel && sel.textContent.includes('Camden Cycles')
    })
    await custPage.selectOption('[data-testid="new-job-shop-select"]', 'shop_camden_cycles')

    await custPage.waitForFunction(() => {
      const res = document.querySelector('[data-testid="new-job-part-results"]')
      return res && res.textContent.includes('Full Gear & Brake Tune')
    })

    // Confirm customer sees NO private part metadata
    const custPickerText = await custPage.textContent('[data-testid="new-job-part-results"]')
    assert.ok(!custPickerText.includes('Shelf B3 wholesale'), 'Customer must not see private notes')
    assert.ok(!custPickerText.includes('2026-11-20'), 'Customer must not see lastOrder')

    // Stage the shop's Customer Menu service (£15 item + £45 labour = £60) ->
    // "Max price before contacting you" auto-calculates +10% (£66.00), then customer overrides to £75
    await custPage.click('[data-action="stage-new-job-part"]')
    assert.equal(
      await custPage.inputValue('#new-service-price'),
      '66.00',
      'Max price before contacting you should auto-calculate +10% above £60 selected item (£66.00)'
    )
    await custPage.fill('#new-service-price', '75')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-11-28 09:30')
    await custPage.fill('#new-job-notes', 'Rear gear indexing feels stiff')
    await custPage.click('[data-testid="btn-save-new-job"]')

    await custPage.waitForFunction(() => {
      const list = document.querySelector('[data-testid="jobs-list"]')
      return (
        list &&
        list.textContent.includes('Brompton P Line') &&
        list.textContent.includes('Full Gear & Brake Tune') &&
        list.textContent.includes('2026-11-28 09:30')
      )
    })

    // Share job via Firestore Emulator (automatically authorizes Camden Cycles' public key!)
    await custPage.click('[data-action="share-job"]')
    await custPage.waitForSelector('[data-testid="share-job-modal"]')
    const editorShareUrl = await custPage.inputValue('#share-editor-url')
    const docId = new URLSearchParams(editorShareUrl.split('?')[1]).get('col')
    assert.ok(docId, 'Expected shared docId')

    await waitForEmulatorDoc(
      'shared_jobs',
      docId,
      (json) => json?.fields?.ciphertext?.stringValue?.startsWith('ENC:')
    )
    await custPage.click('#btn-close-share-modal')

    // ------------------------------------------------------------------
    // 3. BIKE SHOP OWNER: Import customer's job, view private part info,
    //    set shop confirmed drop-off time & Accept the job
    // ------------------------------------------------------------------
    await shopPage.click('#btn-close-parts-catalogue')
    await shopPage.click('#btn-toggle-import')
    await shopPage.fill('#import-share-link', editorShareUrl)
    await shopPage.click('#btn-confirm-import')

    await shopPage.waitForFunction(() => {
      const list = document.querySelector('[data-testid="jobs-list"]')
      return list && list.textContent.includes('Brompton P Line')
    })

    // Navigate to JobView to inspect private part info & accept with confirmed drop-off time
    const shopJobHref = await shopPage.getAttribute('.job-card a[href^="/job/"]', 'href')
    assert.ok(shopJobHref, 'Expected JobView link on shop job card')
    await shopPage.goto(`${server.baseUrl}${shopJobHref}`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="shop-booking-decision-panel"]')

    // Bike shop sees the customer's requested time, max price (£75.00), AND its own associated private part details
    const shopDetailText = await shopPage.textContent('.job-detail-view')
    assert.ok(shopDetailText.includes('2026-11-28 09:30'), 'Shop should see customer drop-off time')
    const maxPriceDisplay = await shopPage.textContent('[data-testid="job-max-price-display"]')
    assert.ok(
      maxPriceDisplay && maxPriceDisplay.includes('£75.00'),
      `Shop JobView should display customer max price £75.00, got: ${maxPriceDisplay}`
    )
    assert.ok(
      shopDetailText.includes('Shelf B3 wholesale') && shopDetailText.includes('2026-11-20'),
      'Shop should see associated private part details (lastOrder & internalNotes)'
    )

    // Shop confirms a drop-off time and clicks Accept Job
    await shopPage.fill('[data-testid="shop-confirmed-dropoff-time"]', '2026-11-28 10:15')
    await shopPage.click('[data-testid="btn-accept-job"]')

    await shopPage.waitForFunction(() => {
      const alertEl = document.querySelector('[data-testid="booking-decision-alert"]')
      return (
        alertEl &&
        alertEl.textContent.includes('Accepted') &&
        alertEl.textContent.includes('2026-11-28 10:15')
      )
    })

    // ------------------------------------------------------------------
    // 4. CUSTOMER: Receives live "Accepted" alert with both drop-off times
    // ------------------------------------------------------------------
    await custPage.waitForFunction(
      () => {
        const alertEl = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alertEl &&
          alertEl.getAttribute('data-booking-status') === 'accepted' &&
          alertEl.textContent.includes('Accepted') &&
          alertEl.textContent.includes('2026-11-28 10:15') &&
          alertEl.textContent.includes('2026-11-28 09:30')
        )
      },
      { timeout: 15000 }
    )

    // Customer opens JobView and confirms both times are shown and NO private part data leaked
    const custJobHref = await custPage.getAttribute('.job-card a[href^="/job/"]', 'href')
    await custPage.goto(`${server.baseUrl}${custJobHref}`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="booking-section"]')
    const custDetailText = await custPage.textContent('.job-detail-view')
    assert.ok(custDetailText.includes('2026-11-28 09:30'), 'Customer JobView shows customer time')
    assert.ok(custDetailText.includes('2026-11-28 10:15'), 'Customer JobView shows shop confirmed time')
    assert.ok(!custDetailText.includes('Shelf B3 wholesale'), 'Private notes must never appear on customer JobView')
    assert.ok(!custDetailText.includes('2026-11-20'), 'Private lastOrder must never appear on customer JobView')

    console.log(
      'PASS: e2e-booking-accept-emulator (Private parts stay shop-only + Customer booking accepted with both drop-off times & live alert!)'
    )
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-booking-accept-emulator:', err)
  process.exit(1)
})
