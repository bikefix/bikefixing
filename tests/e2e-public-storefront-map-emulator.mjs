/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * Verifies the Public Storefront, Map Listing Gate, Markdown XSS Defense,
 * Customer Location & Nearby Shop Download, and Owner-only Page Editing:
 * 1. Bike Shop Owner completes onboarding (without opening hours first) and sees
 *    the clear "Not on the public map" notice.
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
  waitForRoleOnboarding,
  onboardRole,
  selectCustomerShopFromHome,
  waitForEmulatorDoc,
  waitForActiveRole,
  clickContextMenuItem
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
    await waitForRoleOnboarding(shopPage)
    await shopPage.fill('#onboarding-display-name', 'Regents Bikeworks')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Regents Bikeworks')
    await shopPage.fill('#onboarding-owner-name', 'Chris')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0111')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    // Leave opening hours empty first to test the map listing gate!
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    // Confirm map-listing notice warns owner they are not on the map yet
    const noticeText = await shopPage.textContent('[data-testid="map-listing-notice"]')
    assert.ok(noticeText.includes('Not on the public map'), 'Expected map listing notice')
    assert.ok(noticeText.includes('Customer Menu'), 'Expected Customer Menu in map listing notice')

    // Add a Customer Menu item
    await clickContextMenuItem(shopPage, 'parts')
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
    await clickContextMenuItem(shopPage, 'pages')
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
      document.body.textContent.includes('Downloaded ') &&
      document.body.textContent.includes(' page(s), ') &&
      document.body.textContent.includes(' menu item(s).')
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

    // Verify XSS never executed, dangerous href was stripped, and customer sees NO page edit link
    const xssResult = await custPage.evaluate(() => ({
      pwned: Boolean(window.__SHOP_XSS__),
      hasBadLink: document.body.innerHTML.includes('javascript:alert'),
      hasEditLink: Boolean(
        document.querySelector('a[href^="/pages?edit="], [data-testid^="btn-edit-page-"]')
      )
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

    // Navigate to /sync and reload -> footer must persist across routes & reloads,
    // and Cached Bike Shops panel must list Regents Bikeworks with Refresh working live!
    await custPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="selected-shop-footer"]', { state: 'visible' })
    const syncFooterText = (await custPage.textContent('[data-testid="selected-shop-footer"]')) || ''
    assert.ok(
      syncFooterText.includes('Regents Bikeworks'),
      `Footer must persist on /sync after navigation/reload, got: ${syncFooterText}`
    )
    await custPage.waitForSelector('[data-cached-shop-row="shop_regents_bikeworks"]')
    const cachedSectionText =
      (await custPage.textContent('[data-testid="cached-shops-section"]')) || ''
    assert.ok(
      cachedSectionText.includes('Regents Bikeworks') && cachedSectionText.includes('Selected'),
      `Cached Bike Shops panel on /sync should show Regents Bikeworks as Selected, got: ${cachedSectionText}`
    )
    await custPage.click(
      '[data-action="refresh-cached-shop"][data-shop-id="shop_regents_bikeworks"]'
    )
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
        'Refreshed "Regents Bikeworks"'
      )
    )

    // The selected-shop footer is hidden on the booking page to give the form more room.
    await custPage.click('[data-testid="footer-book-job"]')
    await custPage.waitForFunction(() => window.location.pathname === '/shop/regents-bikeworks/book')
    assert.equal(
      await custPage.isVisible('[data-testid="selected-shop-footer"]'),
      false,
      'Selected shop footer must be hidden on /shop/regents-bikeworks/book'
    )
    assert.equal(
      await custPage.evaluate(() =>
        document.body.classList.contains('has-selected-shop-footer')
      ),
      false,
      'Booking page must not reserve space for the hidden footer'
    )
    assert.equal(
      await custPage.$('[data-testid="footer-book-job"]'),
      null,
      'Footer actions must not be rendered when the footer is hidden'
    )
    assert.equal(
      await custPage.$('[data-testid="new-job-shop-select"]'),
      null,
      'Booking form must not include a Bike Shop selector'
    )

    // Leaving the booking page restores the footer. Clear the selected shop from Home,
    // then verify an unselected booking form offers the shop selector.
    await custPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="selected-shop-footer"]', { state: 'visible' })
    await custPage.click('[data-testid="btn-clear-selected-shop"]')
    await custPage.waitForSelector('[data-testid="customer-shop-select"]', { state: 'visible' })
    await custPage.goto(`${server.baseUrl}/jobs/new?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await custPage.waitForSelector('[data-testid="new-job-shop-selector"]', {
      state: 'visible',
      timeout: 15000
    })
    await selectCustomerShopFromHome(custPage, server.baseUrl, 'shop_regents_bikeworks')
    assert.equal(
      await custPage.$('[data-testid="new-job-shop-select"]'),
      null,
      'Selecting a shop from home must not restore a booking-form selector'
    )
    assert.equal(
      await custPage.isVisible('[data-testid="selected-shop-footer"]'),
      false,
      'Selected shop footer must remain hidden while booking'
    )
    await custPage.fill('#new-bike-make', 'Brompton')

    // Visiting the shop storefront after booking restores the footer and its "Book Job" action.
    await custPage.goto(`${server.baseUrl}/shop/regents-bikeworks?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await custPage.waitForFunction(
      () =>
        window.location.pathname === '/shop/regents-bikeworks' &&
        (document.body.textContent || '').includes('Regents Canal Workshop')
    )
    await custPage.waitForSelector('[data-testid="selected-shop-footer"]', { state: 'visible' })
    assert.equal(
      await custPage.isVisible('[data-testid="footer-book-job"]'),
      true,
      'Footer "Book Job" button should reappear when leaving the booking page'
    )
    assert.equal(
      await custPage.getAttribute('[data-testid="home-book-in-btn"]', 'href'),
      '/shop/regents-bikeworks/book'
    )

    // Live Green ✓ Verified badge test: once server marks shop verified (3+ customers with
    // back-and-forth chats), the live UI immediately displays the green ✓ Verified badge!
    const verifyPatchRes = await fetch(
      'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/shop_public/shop_regents_bikeworks?updateMask.fieldPaths=verifiedShop&updateMask.fieldPaths=verifiedCustomerCount',
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer owner' },
        body: JSON.stringify({
          fields: {
            verifiedShop: { booleanValue: true },
            verifiedCustomerCount: { integerValue: '3' }
          }
        })
      }
    )
    assert.equal(verifyPatchRes.ok, true, 'Failed to patch verifiedShop=true in emulator')
    await custPage.waitForFunction(() => {
      const ind = document.querySelector('[data-testid="selected-shop-indicator"]')
      const footerBadge = document.querySelector('[data-testid="selected-shop-verified-badge"]')
      return (
        ind &&
        ind.textContent.includes('✓ Verified: Regents Bikeworks') &&
        ind.className.includes('shared-badge') &&
        footerBadge &&
        footerBadge.textContent.includes('Verified')
      )
    })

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
    // 5. BIKEFIX DEFAULT SHOP: Create a Bikefix page in Shop Pages,
    //    publish to `shop_public/shop_bikefix`, and verify a fresh visitor
    //    on "/" sees Bikefix's verified shop page with NO redundant Bikefix badge!
    // ------------------------------------------------------------------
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
    await waitForActiveRole(bfxPage)

    // Create a published Bikefix page AND an unpublished private draft page in Shop Pages
    await clickContextMenuItem(bfxPage, 'pages')
    await bfxPage.waitForSelector('#shop-page-title')
    await bfxPage.fill('#shop-page-url', '/')
    await bfxPage.fill('#shop-page-title', 'Bikefix London Workshop')
    await bfxPage.fill(
      '#shop-page-content',
      '## Expert Repairs\n\nOriginal **Bikefix** home page content.'
    )
    await bfxPage.click('[data-testid="btn-save-shop-page"]')

    await bfxPage.waitForFunction(() =>
      (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
        'Bikefix London Workshop'
      )
    )

    // Save an unpublished private draft (uncheck Published) -> must NEVER enter shop_public!
    await bfxPage.fill('#shop-page-url', '/')
    await bfxPage.fill('#shop-page-title', 'Secret Winter Sale Draft')
    await bfxPage.fill('#shop-page-content', 'Internal **private draft** content only.')
    await bfxPage.uncheck('[data-testid="shop-page-published"]')
    await bfxPage.click('[data-testid="btn-save-shop-page"]')
    await bfxPage.waitForFunction(() =>
      (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
        'Secret Winter Sale Draft'
      )
    )

    // Publish Bikefix's public bundle -> Firestore shop_public/shop_bikefix has ONLY the published page
    await bfxPage.click('[data-testid="btn-publish-public-shop"]')
    const bikefixPubDoc = await waitForEmulatorDoc('shop_public', 'shop_bikefix', (json) =>
      JSON.stringify(json).includes('Bikefix London Workshop')
    )
    assert.ok(
      !JSON.stringify(bikefixPubDoc).includes('Secret Winter Sale Draft'),
      'Unpublished draft page MUST NEVER be published to Firestore shop_public'
    )

    // Fresh visitor opens "/" without selecting any shop -> sees published Bikefix page (NO badge) & NO private draft
    const { context: visCtx, page: visPage } = await createEmulatorPage(browser)
    await visPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await visPage.waitForFunction(() => {
      const cards = Array.from(document.querySelectorAll('article.card'))
      const matching = cards.filter((c) => c.textContent.includes('Bikefix London Workshop'))
      return (
        matching.length === 1 &&
        Boolean(matching[0].getAttribute('data-shop-page-id')) &&
        !matching[0].querySelector('[data-testid="shop-page-badge"]') &&
        matching[0].innerHTML.includes('<strong>Bikefix</strong>')
      )
    })
    assert.ok(
      !(await visPage.textContent('body')).includes('Secret Winter Sale Draft'),
      'Public visitor must NEVER see an unpublished private draft page'
    )

    // Bikefix Owner previews "/" -> sees their own private draft with Draft (Private) badge,
    // clicks "edit" (/pages?edit=<id>), checks Published, saves & publishes -> visitor now sees it live!
    await bfxPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await bfxPage.waitForFunction(() => {
      const draftBadge = document.querySelector('[data-testid="shop-page-draft-badge"]')
      return (
        draftBadge &&
        draftBadge.textContent.includes('Draft (Private)') &&
        (document.body.textContent || '').includes('Secret Winter Sale Draft')
      )
    })
    const draftEditHref = await bfxPage.evaluate(() => {
      const cards = Array.from(document.querySelectorAll('article.card'))
      const draftCard = cards.find((c) => c.textContent.includes('Secret Winter Sale Draft'))
      return draftCard?.querySelector('[data-testid^="btn-edit-page-"]')?.getAttribute('href') || ''
    })
    assert.ok(
      draftEditHref.startsWith('/pages?edit='),
      `Expected owner edit link to point to /pages?edit=<id>, got: ${draftEditHref}`
    )
    await bfxPage.goto(`${server.baseUrl}${draftEditHref}&emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await bfxPage.waitForSelector('#shop-page-title')
    assert.equal(
      await bfxPage.inputValue('#shop-page-title'),
      'Secret Winter Sale Draft',
      '/pages?edit=<id> must pre-load the draft title into the editor'
    )
    assert.equal(
      await bfxPage.isChecked('[data-testid="shop-page-published"]'),
      false,
      '/pages?edit=<id> must keep Published unchecked for an unpublished draft'
    )
    await bfxPage.check('[data-testid="shop-page-published"]')
    await bfxPage.click('[data-testid="btn-save-shop-page"]')
    await bfxPage.waitForFunction(() => !document.querySelector('[data-testid="shop-page-draft-badge"]'))
    await bfxPage.click('[data-testid="btn-publish-public-shop"]')
    await waitForEmulatorDoc('shop_public', 'shop_bikefix', (json) =>
      JSON.stringify(json).includes('Secret Winter Sale Draft')
    )
    await visPage.waitForFunction(() =>
      (document.body.textContent || '').includes('Secret Winter Sale Draft')
    )

    // 6. PRIVATE-KEY-VERIFIED REMOVAL OF PUBLIC SHOP DATA FROM /sync:
    //    Bikefix Owner clicks "Remove Public Data" on /sync -> signs delete challenge with private key,
    //    Cloud Function verifies & deletes `shop_public/shop_bikefix` while keeping local data intact!
    await bfxPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await bfxPage.waitForSelector('[data-testid="btn-sync-remove-public"]')
    bfxPage.once('dialog', (dialog) => dialog.accept())
    await bfxPage.click('[data-testid="btn-sync-remove-public"]')
    await bfxPage.waitForFunction(() =>
      (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
        'Removed public data'
      )
    )
    const afterDelCheck = await fetch(
      'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/shop_public/shop_bikefix',
      { headers: { Authorization: 'Bearer owner' } }
    )
    assert.equal(
      afterDelCheck.status,
      404,
      'shop_public/shop_bikefix must be deleted from Firestore after owner clicks Remove Public Data'
    )
    const localPagesStillKept = await bfxPage.evaluate(
      () => window.HabitualCore.getShopPages('shop_bikefix', [], { includeUnpublished: true }).length
    )
    assert.ok(
      localPagesStillKept >= 2,
      `Local workshop pages must remain intact after removing public cloud data, got ${localPagesStillKept}`
    )

    console.log(
      'PASS: e2e-public-storefront-map-emulator (Map gate + Opening hours + Live Green Verified badge + Footer clear/home + Draft/Published privacy + /pages?edit + Private-Key Public Data Removal!)'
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
