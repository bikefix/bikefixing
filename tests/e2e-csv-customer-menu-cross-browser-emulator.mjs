/**
 * Cross-Browser CSV Import -> Customer Menu E2E Test (Chromium -> Firefox)
 * ------------------------------------------------------------------------
 * Launches TWO completely separate browser engines (Chromium and Firefox) against
 * the local Vite preview server + Firebase Firestore & Functions Emulators:
 *
 * 1. Chromium (Bike Shop Owner) imports a CSV file containing:
 *    - A service with an HTML Job Description (auto-converted to Markdown & auto-marked
 *      on the Customer Menu even when Visible to Customer is left blank) + private cost/supplier.
 *    - A part explicitly marked Visible to Customer = true + private cost/supplier.
 *    - An internal workshop-only part marked Visible to Customer = false + private cost/supplier.
 * 2. Verifies Chromium's Parts panel converts HTML -> Markdown, auto-checks Customer Menu,
 *    and renders live Markdown preview.
 * 3. Chromium publishes the ECDSA-signed Customer Menu to Firestore Emulator (`shop_public`).
 * 4. Audits Firestore Emulator directly to guarantee workshop-only parts and ALL private
 *    cost/supplier/order fields are stripped from `shop_public`.
 * 5. Brand-new Firefox browser (verified empty localStorage, zero data pollution) onboards
 *    as a Customer, adds a bike, selects the Bike Shop in "+ Job", and verifies:
 *    - Both Customer Menu items appear with converted Markdown rendered while adding the job.
 *    - The workshop-only part is NOT visible to the customer.
 *    - No private cost/supplier metadata leaks to Firefox.
 *    - Staging the service shows its Markdown description, and saving + viewing JobView preserves it.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc
} from './e2e-helpers.mjs'

const { chromium, firefox } = loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let chromeBrowser
  let firefoxBrowser

  try {
    chromeBrowser = await chromium.launch({ headless: true })
    firefoxBrowser = await firefox.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. CHROMIUM (Bike Shop Owner): Onboard & Import CSV with Customer Menu
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(chromeBrowser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Sam Owner')
    await shopPage.click('#btn-choose-shop')

    await shopPage.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Hackney Bike Works')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Sat 09:00-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await shopPage.waitForSelector('[data-testid="active-role-badge"]')

    // Open Parts panel and import CSV (using exact template header columns)
    await shopPage.click('[data-testid="btn-parts-catalogue"]')
    await shopPage.waitForSelector('[data-testid="btn-import-parts-csv"]')

    const csvContent = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer',
      '"csv_html_svc","Servicing","All","Full Drivetrain Service",11.50,15.00,45.00,"<p>Complete <strong>drivetrain clean</strong> and brake safety check.</p><ul><li>Degrease chain</li><li>Check pad wear</li></ul>",0,"SUP-MADISON","MAD-991","2026-11-22","Sam Buyer","501234500001",""',
      '"csv_tube_pub","Tyres","Schwalbe","Puncture & Tube Replacement",3.25,8.00,12.00,"Includes **new inner tube** and rim tape inspection.",150,"SUP-ZYRO","ZYR-204","2026-11-21","Workshop","501234500002","true"',
      '"csv_internal_kit","Workshop","Park Tool","Workshop Bearing Press Kit",42.00,0.00,0.00,"Internal mechanic tool consumable",900,"SUP-PARK","PK-777","2026-11-19","Sam Buyer","501234500003","false"'
    ].join('\n')

    await shopPage.setInputFiles('[data-testid="parts-csv-file"]', {
      name: 'hackney-parts.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csvContent, 'utf8')
    })

    // Wait for all 3 imported items to appear in the shop's Parts panel
    await shopPage.waitForFunction(() => {
      const txt = document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || ''
      return (
        txt.includes('Full Drivetrain Service') &&
        txt.includes('Puncture & Tube Replacement') &&
        txt.includes('Workshop Bearing Press Kit')
      )
    })

    // Verify HTML-to-Markdown conversion & automatic Customer Menu marking in the Parts editor
    const servicingSummary = shopPage.locator(
      '[data-testid="parts-catalogue-table"] summary.part-picker-category-header:has-text("Servicing")'
    )
    if ((await servicingSummary.count()) > 0) {
      await servicingSummary.first().click()
    }
    await shopPage.click(
      '[data-catalogue-part-id]:has-text("Full Drivetrain Service") [data-edit-catalogue-part]'
    )
    await shopPage.waitForSelector('#cat-part-job-description')

    const isAutoCustomerMenu = await shopPage.isChecked('#cat-part-customer-selectable')
    assert.equal(
      isAutoCustomerMenu,
      true,
      'HTML-described CSV item must be auto-marked on the Customer Menu'
    )
    const convertedMd = await shopPage.inputValue('#cat-part-job-description')
    assert.ok(
      convertedMd.includes('**drivetrain clean**') && convertedMd.includes('- Degrease chain'),
      `Expected HTML to convert to Markdown on import, got: ${convertedMd}`
    )
    assert.ok(
      !convertedMd.includes('<p>') && !convertedMd.includes('<ul>'),
      `Raw HTML tags must not remain after CSV import: ${convertedMd}`
    )
    const previewHtml = await shopPage.innerHTML('#cat-part-markdown-preview')
    assert.ok(
      previewHtml.includes('<strong>drivetrain clean</strong>'),
      `Live Customer Preview should render Markdown bold, got: ${previewHtml}`
    )

    // Publish Customer Menu & Opening Hours to Firestore Emulator via /sync
    await shopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="btn-sync-publish-public"]')
    await shopPage.click('[data-testid="btn-sync-publish-public"]')

    // Audit Firestore Emulator `shop_public/shop_hackney_bike_works` directly
    const pubDoc = await waitForEmulatorDoc(
      'shop_public',
      'shop_hackney_bike_works',
      (json) => Boolean(json?.fields?.signature?.stringValue)
    )
    const rawPubDoc = JSON.stringify(pubDoc)
    assert.ok(rawPubDoc.includes('Full Drivetrain Service'), 'Auto-marked HTML service must be published')
    assert.ok(rawPubDoc.includes('Puncture & Tube Replacement'), 'Explicit Customer Menu part must be published')
    assert.ok(!rawPubDoc.includes('Workshop Bearing Press Kit'), 'Workshop-only part must NOT be published')
    assert.ok(!rawPubDoc.includes('SUP-MADISON'), 'Private Supplier_ID must NOT leak to shop_public')
    assert.ok(!rawPubDoc.includes('MAD-991'), 'Private Supplier Part No must NOT leak to shop_public')
    assert.ok(!rawPubDoc.includes('Sam Buyer'), 'Private Ordered by must NOT leak to shop_public')
    assert.ok(!rawPubDoc.includes('2026-11-22'), 'Private Last Order must NOT leak to shop_public')
    assert.ok(!rawPubDoc.includes('SUP-ZYRO'), 'Private Zyro supplier must NOT leak to shop_public')
    assert.ok(!rawPubDoc.includes('SUP-PARK'), 'Private Park supplier must NOT leak to shop_public')

    // ------------------------------------------------------------------
    // 2. FIREFOX (Fresh Customer Browser): Zero data pollution check,
    //    select Bike Shop, see Customer Menu + rendered Markdown, NO private/internal parts
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(firefoxBrowser)

    // Verify Firefox starts completely empty
    await custPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    const ffPreState = await custPage.evaluate(() => localStorage.getItem('habitual_v2_state'))
    assert.equal(ffPreState, null, 'Firefox customer browser must start with empty localStorage')

    await onboardRole(custPage, server.baseUrl, 'customer', 'Taylor Cyclist')

    // Customer adds their bike
    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Specialized')
    await custPage.fill('#bike-form-model', 'Allez')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="bikes-list-section"]')?.textContent || '').includes(
        'Specialized Allez'
      )
    )

    // Customer opens "+ Job" and selects "Hackney Bike Works" from the Bike Shop dropdown
    await custPage.click('[data-action="new-job-for-bike"]')
    await custPage.waitForSelector('[data-testid="new-job-shop-select"]')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="new-job-shop-select"]')?.textContent || '').includes(
        'Hackney Bike Works'
      )
    )
    await custPage.selectOption('[data-testid="new-job-shop-select"]', 'shop_hackney_bike_works')

    // Wait for verified Customer Menu items to load into the picker
    await custPage.waitForFunction(() => {
      const txt = document.querySelector('[data-testid="new-job-part-results"]')?.textContent || ''
      return txt.includes('Full Drivetrain Service') && txt.includes('Puncture & Tube Replacement')
    })

    // Expand category details if collapsed so rendered descriptions are visible in the DOM
    const custSummaries = custPage.locator(
      '[data-testid="new-job-part-results"] summary.part-picker-category-header'
    )
    const summaryCount = await custSummaries.count()
    for (let i = 0; i < summaryCount; i++) {
      const parentOpen = await custSummaries
        .nth(i)
        .evaluate((el) => Boolean(el.closest('details')?.open))
      if (!parentOpen) {
        await custSummaries.nth(i).click()
      }
    }

    const pickerHtml = await custPage.innerHTML('[data-testid="new-job-part-results"]')
    const pickerText = (await custPage.textContent('[data-testid="new-job-part-results"]')) || ''

    // Customer MUST see both Customer Menu titles in the tree-style picker,
    // WITHOUT cluttering the tree list with their Markdown descriptions yet
    assert.ok(
      pickerText.includes('Full Drivetrain Service') &&
        pickerText.includes('Puncture & Tube Replacement'),
      `Customer tree picker in Firefox must list both Customer Menu items: ${pickerText}`
    )
    assert.ok(
      !pickerHtml.includes('drivetrain clean') &&
        !pickerHtml.includes('Degrease chain') &&
        !pickerHtml.includes('new inner tube'),
      `Customer tree picker must NOT display part descriptions before adding: ${pickerHtml}`
    )

    // Customer MUST NOT see workshop-only part or ANY private cost/supplier info
    assert.ok(
      !pickerText.includes('Workshop Bearing Press Kit'),
      'Workshop-only CSV item (Visible to Customer = false) must NOT be visible to customer'
    )
    assert.ok(!pickerText.includes('SUP-MADISON'), 'Private supplier must not leak to Firefox')
    assert.ok(!pickerText.includes('Sam Buyer'), 'Private buyer must not leak to Firefox')
    assert.ok(!pickerText.includes('11.50'), 'Private wholesale cost must not leak to Firefox')

    // Customer adds "Full Drivetrain Service" & "Emergency Puncture Kit" ->
    // ONLY ONCE ADDED do their rendered Markdown descriptions appear!
    await custPage.click(
      '[data-testid="new-job-part-results"] [data-action="stage-new-job-part"][data-part-id="csv_html_svc"]'
    )
    await custPage.click(
      '[data-testid="new-job-part-results"] [data-action="stage-new-job-part"][data-part-id="csv_tube_pub"]'
    )

    const stagedHtml = await custPage.innerHTML('[data-testid="new-job-staged-parts"]')
    assert.ok(
      stagedHtml.includes('Full Drivetrain Service') &&
        stagedHtml.includes('<strong>drivetrain clean</strong>') &&
        stagedHtml.includes('Degrease chain') &&
        stagedHtml.includes('Check pad wear') &&
        stagedHtml.includes('<strong>new inner tube</strong>'),
      `Staged parts must display rendered Markdown descriptions once added: ${stagedHtml}`
    )

    // Save the job and verify JobView also displays the description cleanly
    await custPage.click('[data-testid="btn-save-new-job"]')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
        'Full Drivetrain Service'
      )
    )
    await custPage.click('[data-testid="jobs-list"] a[href^="/job/"]')
    await custPage.waitForFunction(() =>
      (document.body.innerHTML || '').includes('<strong>drivetrain clean</strong>')
    )

    await shopCtx.close()
    await custCtx.close()
    console.log(
      'PASS: e2e-csv-customer-menu-cross-browser-emulator (Chromium CSV import + HTML->Markdown + Firestore Emulator -> Firefox Customer sees Customer Menu & rendered Markdown, workshop-only & private fields hidden!)'
    )
  } finally {
    if (chromeBrowser) await chromeBrowser.close()
    if (firefoxBrowser) await firefoxBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-csv-customer-menu-cross-browser-emulator:', err)
  process.exit(1)
})
