/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * Verifies the Public Storefront, Map Listing Gate, Markdown XSS Defense,
 * Customer Location & Nearby Shop Download, and Owner-only Page Editing:
 * 1. Bike Shop Owner completes onboarding (without opening hours first) and sees
 *    the clear "Not listed on the public map yet" notice.
 * 2. Owner adds a Markdown shop page containing valid Markdown + an XSS payload,
 *    plus a Customer Menu item, and publishes without opening hours -> Customer
 *    does NOT see the shop on the public map yet.
 * 3. Owner adds Opening Hours on /login and syncs Customer Menu to the cloud.
 * 4. Customer opens HomeView (/), sees the Bike Shop selector at the bottom,
 *    sets Customer Location, downloads nearby verified shops, clicks Map,
 *    selects the shop pin (showing opening hours + menu item count), verifies
 *    ECDSA-signed Markdown renders cleanly with XSS stripped, and confirms the
 *    page edit button is hidden for non-owners.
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
  const server = await startPreviewServer(4180)
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP OWNER: Onboarding, Map Notice, Markdown Page + Menu Item
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Regents Bikeworks')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Regents Bikeworks')
    await shopPage.fill('#onboarding-owner-name', 'Chris')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0111')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    // Leave opening hours empty first to test the map listing gate!
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await shopPage.waitForSelector('[data-testid="active-role-badge"]')

    // Confirm map-listing notice warns owner they are not on the map yet
    const noticeText = await shopPage.textContent('[data-testid="map-listing-notice"]')
    assert.ok(noticeText.includes('Not listed on the public map yet'), 'Expected map listing notice')
    assert.ok(noticeText.includes('Customer Menu'), 'Expected Customer Menu in map listing notice')

    // Add a Customer Menu item
    await shopPage.click('[data-testid="btn-parts-catalogue"]')
    await shopPage.fill('#cat-part-title', 'Puncture Repair')
    await shopPage.fill('#cat-part-category', 'Tyres')
    await shopPage.fill('#cat-part-item-price', '6')
    await shopPage.fill('#cat-part-labour-price', '14')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Puncture Repair')
    )
    await shopPage.click('#btn-close-parts-catalogue')

    // Add a Markdown shop page containing both safe Markdown and an XSS attempt
    await shopPage.click('[data-testid="btn-shop-pages"]')
    await shopPage.fill('#shop-page-url', '/')
    await shopPage.fill('#shop-page-title', 'Regents Canal Workshop')
    await shopPage.fill(
      '#shop-page-content',
      '## Walk-in Repairs\n\n- Same-day **puncture fixes**\n- [Safe Link](/jobs)\n\n<script>window.__SHOP_XSS__=true</script> [Evil](javascript:alert(1))'
    )
    await shopPage.click('[data-testid="btn-save-shop-page"]')
    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="shop-pages-panel"]')?.textContent.includes('Regents Canal Workshop')
    )
    await shopPage.click('#btn-close-shop-pages')

    // Publish WITHOUT opening hours first
    await shopPage.click('[data-testid="btn-banner-publish-public"]')
    await waitForEmulatorDoc(
      'shop_public',
      'shop_regents_bikeworks',
      (json) => Boolean(json?.fields?.signature?.stringValue)
    )

    // ------------------------------------------------------------------
    // 2. CUSTOMER: Shop without opening hours must NOT appear on public map
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Robin Rider')

    await custPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="customer-shop-select"]')
    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="customer-shop-select"]')?.textContent.includes('Regents Bikeworks')
    )

    // Regents Bikeworks must NOT appear on the public map because it has no opening hours yet
    const mapBtnLoc = custPage.locator('[data-testid="btn-toggle-shop-map"]')
    if ((await mapBtnLoc.count()) > 0) {
      await mapBtnLoc.click()
      await new Promise((r) => setTimeout(r, 300))
      const regentsPinBefore = await custPage.$('[data-testid="map-shop-pin-shop_regents_bikeworks"]')
      assert.equal(
        regentsPinBefore,
        null,
        'Shop without opening hours must not be listed on the public map'
      )
    }

    // ------------------------------------------------------------------
    // 3. OWNER: Adds Opening Hours on /login and re-syncs to Cloud
    // ------------------------------------------------------------------
    await shopPage.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="input-opening-hours"]')
    await shopPage.fill('[data-testid="input-opening-hours"]', 'Mon-Sat 08:30-18:00')
    await shopPage.click('#btn-save-profile')

    await shopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="btn-sync-publish-public"]')
    await shopPage.click('[data-testid="btn-sync-publish-public"]')

    await waitForEmulatorDoc(
      'shop_public',
      'shop_regents_bikeworks',
      (json) => json?.fields?.openingHours?.stringValue === 'Mon-Sat 08:30-18:00'
    )

    // ------------------------------------------------------------------
    // 4. CUSTOMER: Uses Customer Location, opens Map, clicks pin, verifies
    //    signed Markdown renders safely with XSS blocked & no edit button
    // ------------------------------------------------------------------
    await custPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="btn-toggle-shop-map"]')

    // Verify customer location panel & local download
    await custPage.click('[data-testid="btn-toggle-customer-location"]')
    await custPage.fill('[data-testid="input-customer-geohash"]', 'gcpvj0du')
    await custPage.click('[data-testid="btn-download-local-shops"]')
    await custPage.waitForFunction(() =>
      document.body.textContent.includes('Downloaded verified public content from')
    )

    // Open Map and click the Regents Bikeworks pin
    await custPage.click('[data-testid="btn-toggle-shop-map"]')
    await custPage.waitForSelector('[data-testid="map-shop-pin-shop_regents_bikeworks"]')
    const pinText = await custPage.textContent('[data-testid="map-shop-pin-shop_regents_bikeworks"]')
    assert.ok(pinText.includes('Mon-Sat 08:30-18:00'), 'Map pin should show opening hours')
    assert.ok(pinText.includes('1 menu items'), 'Map pin should show Customer Menu item count')

    await custPage.click('[data-testid="map-shop-pin-shop_regents_bikeworks"]')

    await custPage.waitForFunction(() => {
      const ind = document.querySelector('[data-testid="selected-shop-indicator"]')
      return (
        ind &&
        ind.textContent.includes('✓ Verified: Regents Bikeworks') &&
        document.body.textContent.includes('Regents Canal Workshop') &&
        document.body.textContent.includes('Walk-in Repairs')
      )
    })

    // Verify XSS never executed and dangerous href was stripped
    const xssResult = await custPage.evaluate(() => ({
      pwned: Boolean(window.__SHOP_XSS__),
      hasBadLink: document.body.innerHTML.includes('javascript:alert'),
      hasEditLink: Boolean(document.querySelector('a[href^="/edit/"]'))
    }))
    assert.equal(xssResult.pwned, false, 'Markdown XSS script must never execute')
    assert.equal(xssResult.hasBadLink, false, 'javascript: links must be stripped from Markdown')
    assert.equal(xssResult.hasEditLink, false, 'Customer must NOT see page Edit button')

    console.log(
      'PASS: e2e-public-storefront-map-emulator (Map gate + Opening hours + Customer Location + Safe Markdown + ECDSA verification!)'
    )
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-public-storefront-map-emulator:', err)
  process.exit(1)
})
