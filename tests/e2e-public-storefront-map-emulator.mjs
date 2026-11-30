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
    // 2. CUSTOMER: Shop without opening hours must NOT appear in the shop menu OR on the public map
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Robin Rider')

    await custPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="customer-shop-selector-bar"]')
    await new Promise((r) => setTimeout(r, 800))

    // Regents Bikeworks must NOT appear in the customer shop dropdown or on the public map because it has no opening hours yet
    const selectBefore = await custPage.$('[data-testid="customer-shop-select"]')
    const selectTextBefore = selectBefore ? (await selectBefore.textContent()) || '' : ''
    assert.ok(
      !selectTextBefore.includes('Regents Bikeworks'),
      `Shop without opening hours must NOT appear in customer shop menu, got: ${selectTextBefore}`
    )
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

    // Before selecting any bike shop, the front-page "book in" button keeps the Bikebook URL
    const initialBookHref = await custPage.getAttribute('[data-testid="home-book-in-btn"]', 'href')
    assert.equal(
      initialBookHref,
      'https://bikebook.co.uk/mechanic/bikefix/book',
      'Front-page book-in link must stay on Bikebook when no shop is selected'
    )

    await custPage.click('[data-testid="map-shop-pin-shop_regents_bikeworks"]')

    await custPage.waitForFunction(() => {
      const ind = document.querySelector('[data-testid="selected-shop-indicator"]')
      return (
        ind &&
        ind.textContent.includes('Regents Bikeworks') &&
        !ind.textContent.includes('✓ Verified') &&
        document.body.textContent.includes('Regents Canal Workshop') &&
        document.body.textContent.includes('Walk-in Repairs')
      )
    })

    // Once a bike shop is selected, the front-page "Select Bike Shop" dropdown is hidden
    assert.equal(
      await custPage.$('[data-testid="customer-shop-select"]'),
      null,
      'Front-page Bike Shop selector must be hidden once a bike shop is selected'
    )

    // Verify XSS never executed and dangerous href was stripped
    const xssResult = await custPage.evaluate(() => ({
      pwned: Boolean(window.__SHOP_XSS__),
      hasBadLink: document.body.innerHTML.includes('javascript:alert'),
      hasEditLink: Boolean(document.querySelector('a[href^="/edit/"]'))
    }))
    assert.equal(xssResult.pwned, false, 'Markdown XSS script must never execute')
    assert.equal(xssResult.hasBadLink, false, 'javascript: links must be stripped from Markdown')
    assert.equal(xssResult.hasEditLink, false, 'Customer must NOT see page Edit button')

    // Persistent Selected Bike Shop Footer must appear with shop name & hours,
    // front-page "book in" must switch to /shop/regents-bikeworks/book,
    // footer must persist across navigation & page reload, and clear cleanly!
    await custPage.waitForSelector('[data-testid="selected-shop-footer"]', { state: 'visible' })
    const selectedBookHref = await custPage.getAttribute('[data-testid="home-book-in-btn"]', 'href')
    assert.equal(
      selectedBookHref,
      '/shop/regents-bikeworks/book',
      `Front-page book-in link must switch to shop booking URL once selected, got: ${selectedBookHref}`
    )
    const homeFooterText = (await custPage.textContent('[data-testid="selected-shop-footer"]')) || ''
    assert.ok(
      homeFooterText.includes('Regents Bikeworks') && !homeFooterText.includes('Verified'),
      `Footer on / must show selected shop without green Verified mark (< 3 customer chats), got: ${homeFooterText}`
    )

    // Navigate to /sync and reload -> footer must persist across routes & reloads
    await custPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="selected-shop-footer"]', { state: 'visible' })
    const syncFooterText = (await custPage.textContent('[data-testid="selected-shop-footer"]')) || ''
    assert.ok(
      syncFooterText.includes('Regents Bikeworks'),
      `Footer must persist on /sync after navigation/reload, got: ${syncFooterText}`
    )

    // Clicking "Book Job" in the footer opens /shop/regents-bikeworks/book with footer still visible
    // and the "Book Job" button hidden while on the booking page!
    await custPage.click('[data-testid="footer-book-job"]')
    await custPage.waitForFunction(() => window.location.pathname === '/shop/regents-bikeworks/book')
    assert.equal(
      await custPage.isVisible('[data-testid="selected-shop-footer"]'),
      true,
      'Selected shop footer must stay visible on /shop/regents-bikeworks/book'
    )
    assert.equal(
      await custPage.$('[data-testid="footer-book-job"]'),
      null,
      'Footer "Book Job" button must be hidden when already on the booking page'
    )
    assert.equal(
      await custPage.$('[data-testid="new-job-shop-select"]'),
      null,
      'Booking form Bike Shop selector must be hidden when a bike shop is already selected'
    )

    // Visiting /shop/regents-bikeworks directly opens the shop storefront, brings back the footer "Book Job" button, & keeps the shop booking link
    await custPage.goto(`${server.baseUrl}/shop/regents-bikeworks?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await custPage.waitForFunction(() =>
      (document.body.textContent || '').includes('Regents Canal Workshop')
    )
    assert.ok(
      await custPage.$('[data-testid="footer-book-job"]'),
      'Footer "Book Job" button should reappear when leaving the booking page'
    )
    assert.equal(
      await custPage.getAttribute('[data-testid="home-book-in-btn"]', 'href'),
      '/shop/regents-bikeworks/book'
    )

    // Clicking Clear in the footer clears the selected shop, hides the footer,
    // and reverts the front-page book-in link back to Bikebook!
    await custPage.click('[data-testid="btn-clear-selected-shop"]')
    await custPage.waitForFunction(() => {
      const f = document.querySelector('[data-testid="selected-shop-footer"]')
      return f && f.style.display === 'none'
    })
    assert.equal(
      await custPage.getAttribute('[data-testid="home-book-in-btn"]', 'href'),
      'https://bikebook.co.uk/mechanic/bikefix/book',
      'Clearing selected shop must revert book-in button back to Bikebook URL'
    )
    assert.ok(
      await custPage.$('[data-testid="customer-shop-select"]'),
      'Clearing selected shop must reveal the Bike Shop selector again'
    )

    // ------------------------------------------------------------------
    // 5. BIKEFIX DEFAULT SHOP: Import Current Pages from Firestore `anywhere`
    //    into `shop_bikefix`, publish to `shop_public/shop_bikefix`, and verify
    //    a fresh visitor on "/" sees Bikefix's verified shop page with ZERO duplicates!
    // ------------------------------------------------------------------
    const anywhereBase =
      'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/anywhere'
    const seedPage1 = await fetch(`${anywhereBase}/legacy_bikefix_home`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
      body: JSON.stringify({
        fields: {
          url: { stringValue: '/' },
          title: { stringValue: 'Bikefix London Workshop' },
          content: {
            stringValue:
              '<h2>Expert Repairs</h2><p>Original <strong>Bikefix</strong> home page content.</p>'
          },
          Weight: { integerValue: '1' },
          published: { booleanValue: true }
        }
      })
    })
    assert.equal(seedPage1.ok, true, 'Failed to seed legacy anywhere page in emulator')

    const { context: bfxCtx, page: bfxPage } = await createEmulatorPage(browser)
    await bfxPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await bfxPage.waitForSelector('#onboarding-display-name')
    await bfxPage.fill('#onboarding-display-name', 'Marcus')
    await bfxPage.click('#btn-choose-shop')
    await bfxPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await bfxPage.fill('#onboarding-shop-name', 'Bikefix')
    await bfxPage.fill('#onboarding-shop-hours', 'Mon-Sat 09:00-18:00')
    await bfxPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await bfxPage.click('[data-testid="btn-complete-shop-setup"]')
    await bfxPage.waitForSelector('[data-testid="active-role-badge"]')

    // Go straight to Shop Pages on /jobs (never visited "/") and click "Import Current Pages"
    await bfxPage.click('[data-testid="btn-shop-pages"]')
    await bfxPage.waitForSelector('[data-testid="btn-import-site-pages"]')
    await bfxPage.click('[data-testid="btn-import-site-pages"]')

    await bfxPage.waitForFunction(() =>
      (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
        'Bikefix London Workshop'
      )
    )

    // Publish Bikefix's imported pages to shop_public/shop_bikefix
    await bfxPage.click('[data-testid="btn-publish-public-shop"]')
    await waitForEmulatorDoc('shop_public', 'shop_bikefix', (json) =>
      JSON.stringify(json).includes('Bikefix London Workshop')
    )

    // Fresh visitor opens "/" without selecting any shop -> sees Bikefix's new shop page (no duplicate!)
    const { context: visCtx, page: visPage } = await createEmulatorPage(browser)
    await visPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await visPage.waitForFunction(() => {
      const cards = Array.from(document.querySelectorAll('article.card'))
      const matching = cards.filter((c) => c.textContent.includes('Bikefix London Workshop'))
      return (
        matching.length === 1 &&
        Boolean(matching[0].getAttribute('data-shop-page-id')) &&
        matching[0].innerHTML.includes('<strong>Bikefix</strong>')
      )
    })

    console.log(
      'PASS: e2e-public-storefront-map-emulator (Map gate + Opening hours + Customer Location + Safe Markdown + ECDSA verification + Import Current Pages Bikefix default transition!)'
    )
    await shopCtx.close()
    await custCtx.close()
    await bfxCtx.close()
    await visCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-public-storefront-map-emulator:', err)
  process.exit(1)
})
