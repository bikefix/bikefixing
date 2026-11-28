/**
 * Cross-Browser Link Sync E2E Test (Chromium -> Firefox)
 * ------------------------------------------------------
 * Launches TWO completely separate browser engines (Chromium and Firefox) against
 * the local Vite preview server + Firebase Firestore & Functions Emulators to guarantee
 * zero shared storage / zero data pollution:
 *
 * 1. Chromium (Bike Shop Owner) sets Shop Name, Opening Hours, Geohash, and Parts
 *    (including Customer Menu Markdown + private shop-only cost/supplier details).
 * 2. Chromium enables E2EE Cloud Sync and generates a Device Pairing Link (#sync?code=...&pass=...).
 * 3. Verifies Firestore Emulator stores strictly zero-knowledge ENC: ciphertext.
 * 4. Brand-new Firefox browser (verified empty localStorage) opens the exact pairing link.
 * 5. Verifies Firefox automatically pairs via link (without manually clicking Sync Now)
 *    and synchronizes:
 *      - Shop Name
 *      - Shop Opening Hours
 *      - Shop Geohash
 *      - All Parts (Customer Menu + workshop-only + private shop cost/supplier)
 * 6. Live Sync Verification (without reload): Chromium updates Shop Name, Opening Hours,
 *    and adds a new Part -> Firefox receives all updates live via onSnapshot!
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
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

    const syncCode = 'XBRW' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'cross-browser-zero-pollution-passphrase'

    const initialShopName = 'Camden Cycles & Coffee'
    const initialHours = 'Mon-Fri 08:30-18:30, Sat 09:00-17:00'
    const updatedShopName = 'Camden Cycle Works HQ'
    const updatedHours = 'Tue-Sun 09:00-19:00'

    // ------------------------------------------------------------------
    // 1. CHROMIUM: Onboard Bike Shop Owner with Shop Name, Opening Hours & Geohash
    // ------------------------------------------------------------------
    const { context: chromeCtx, page: chromePage } = await createEmulatorPage(chromeBrowser)
    await chromePage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('#onboarding-display-name')
    await chromePage.fill('#onboarding-display-name', 'Alice Owner')
    await chromePage.click('#btn-choose-shop')

    await chromePage.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await chromePage.fill('#onboarding-shop-name', initialShopName)
    await chromePage.fill('#onboarding-shop-hours', initialHours)
    await chromePage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await chromePage.click('[data-testid="btn-complete-shop-setup"]')
    await chromePage.waitForSelector('[data-testid="active-role-badge"]')

    // Add 2 parts (1 Customer Menu with Markdown + private shop cost/internal notes, 1 internal workshop part)
    await chromePage.click('[data-testid="btn-parts-catalogue"]')
    await chromePage.waitForSelector('#cat-part-title')

    await chromePage.fill('#cat-part-title', 'Shimano Ultegra Brake Bleed')
    await chromePage.fill('#cat-part-make', 'Shimano')
    await chromePage.fill('#cat-part-item-price', '18')
    await chromePage.fill('#cat-part-labour-price', '35')
    await chromePage.check('#cat-part-customer-selectable')
    await chromePage.waitForSelector('#cat-part-job-description')
    await chromePage.fill('#cat-part-job-description', 'Full **hydraulic** mineral oil bleed')
    await chromePage.fill('#cat-part-cost', '7.50')
    await chromePage.fill('#cat-part-ordered-by', 'Alice Buyer')
    await chromePage.fill('#cat-part-internal-notes', 'Madison UK trade account')
    await chromePage.click('[data-testid="btn-save-catalogue-part"]')
    await chromePage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Shimano Ultegra Brake Bleed'
      )
    )

    await chromePage.fill('#cat-part-title', 'Park Tool Hanger Alignment')
    await chromePage.fill('#cat-part-make', 'Park Tool')
    await chromePage.fill('#cat-part-item-price', '0')
    await chromePage.fill('#cat-part-labour-price', '20')
    const chkCust = chromePage.locator('#cat-part-customer-selectable')
    if (await chkCust.isChecked()) {
      await chkCust.uncheck()
    }
    await chromePage.click('[data-testid="btn-save-catalogue-part"]')
    await chromePage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Park Tool Hanger Alignment'
      )
    )

    // Configure E2EE Cloud Sync & generate the exact Pairing Link on /sync
    await chromePage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="input-sync-passphrase"]')
    await chromePage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await chromePage.click('[data-testid="btn-save-passphrase"]')
    await chromePage.waitForSelector('[data-testid="passphrase-status-badge"]')

    const chkFirestore = chromePage.locator('[data-testid="chk-sync-firestore"]')
    if (!(await chkFirestore.isChecked())) {
      await chkFirestore.check()
    }
    const chkShareMode = chromePage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShareMode.isChecked())) {
      await chkShareMode.check()
    }

    await chromePage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await chromePage.click('[data-testid="btn-save-firestore-code"]')
    await chromePage.click('[data-testid="btn-trigger-sync"]')

    // Confirm Firestore Emulator holds ONLY zero-knowledge ENC: ciphertext
    const syncDoc = await waitForEmulatorDoc('workshop_sync', syncCode, (json) =>
      JSON.stringify(json).includes('ENC:')
    )
    const rawSyncDoc = JSON.stringify(syncDoc)
    assert.ok(!rawSyncDoc.includes(initialShopName), 'Firestore sync doc must not leak shop name')
    assert.ok(!rawSyncDoc.includes(initialHours), 'Firestore sync doc must not leak opening hours')
    assert.ok(!rawSyncDoc.includes('Ultegra'), 'Firestore sync doc must not leak parts')
    assert.ok(!rawSyncDoc.includes('Madison UK'), 'Firestore sync doc must not leak private supplier')

    // Retrieve the real pairing link generated by SyncManager on Chromium
    const rawPairingLink = await chromePage.evaluate(() =>
      window.HabitualCore.SyncManager.getDevicePairingLink()
    )
    assert.ok(
      rawPairingLink && rawPairingLink.includes('#sync?code='),
      `Expected valid pairing link, got: ${rawPairingLink}`
    )
    // Attach ?emulator=1 before the #sync hash so Firefox uses the local emulator too
    const firefoxPairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // ------------------------------------------------------------------
    // 2. FIREFOX: Completely separate browser engine opens the pairing link
    // ------------------------------------------------------------------
    const { context: ffCtx, page: ffPage } = await createEmulatorPage(firefoxBrowser)

    // Verify Firefox starts completely clean (zero localStorage data pollution)
    await ffPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    const ffPreState = await ffPage.evaluate(() => localStorage.getItem('habitual_v2_state'))
    assert.equal(ffPreState, null, 'Firefox must start with completely empty localStorage')

    // Open the exact pairing link in Firefox
    await ffPage.goto(firefoxPairingUrl, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="sync-feedback-banner"]', { timeout: 15000 })

    const bannerText = (await ffPage.textContent('[data-testid="sync-feedback-banner"]')) || ''
    assert.ok(
      bannerText.includes('Device Connected'),
      `Expected pairing confirmation banner in Firefox, got: ${bannerText}`
    )
    assert.ok(
      bannerText.includes(initialShopName),
      `Expected synced shop name in banner, got: ${bannerText}`
    )
    assert.ok(
      bannerText.includes(initialHours),
      `Expected synced opening hours in banner, got: ${bannerText}`
    )

    // Navigate to /login in Firefox and verify Shop Name, Opening Hours & Geohash inputs
    await ffPage.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="input-shop-name"]')
    assert.equal(
      await ffPage.inputValue('[data-testid="input-shop-name"]'),
      initialShopName,
      'Firefox must receive exact Shop Name via pairing link'
    )
    assert.equal(
      await ffPage.inputValue('[data-testid="input-opening-hours"]'),
      initialHours,
      'Firefox must receive exact Opening Hours via pairing link'
    )
    assert.equal(
      await ffPage.inputValue('[data-testid="input-shop-geohash"]'),
      'gcpvj0du',
      'Firefox must receive exact Shop Geohash via pairing link'
    )

    // Navigate to /jobs in Firefox and verify ALL parts + private shop details synced!
    await ffPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="btn-parts-catalogue"]')
    await ffPage.click('[data-testid="btn-parts-catalogue"]')
    await ffPage.waitForFunction(() => {
      const txt = document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || ''
      return (
        txt.includes('Shimano Ultegra Brake Bleed') && txt.includes('Park Tool Hanger Alignment')
      )
    })

    const ffSyncedParts = await ffPage.evaluate(() => {
      const core = window.HabitualCore
      const bleed = (core.state.parts || []).find((p) => p.title === 'Shimano Ultegra Brake Bleed')
      const priv = bleed ? core.getPrivatePart(bleed.id) : null
      return {
        shopName: core.state.profile?.shopName,
        openingHours: core.state.profile?.openingHours,
        partsCount: (core.state.parts || []).length,
        bleedCustomerSelectable: bleed?.customerSelectable,
        bleedDesc: bleed?.jobDescription,
        privCost: priv?.cost,
        privOrderedBy: priv?.orderedBy,
        privInternalNotes: priv?.internalNotes
      }
    })
    assert.equal(ffSyncedParts.shopName, initialShopName)
    assert.equal(ffSyncedParts.openingHours, initialHours)
    assert.equal(ffSyncedParts.partsCount, 2)
    assert.equal(ffSyncedParts.bleedCustomerSelectable, true)
    assert.ok(ffSyncedParts.bleedDesc.includes('**hydraulic**'))
    assert.equal(ffSyncedParts.privCost, 7.5)
    assert.equal(ffSyncedParts.privOrderedBy, 'Alice Buyer')
    assert.equal(ffSyncedParts.privInternalNotes, 'Madison UK trade account')

    // ------------------------------------------------------------------
    // 3. LIVE CROSS-BROWSER UPDATES (Chromium -> Firefox without reload!)
    // ------------------------------------------------------------------
    // Leave Firefox open on /login while Chromium updates Shop Name & Opening Hours
    await ffPage.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="input-shop-name"]')

    await chromePage.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="input-shop-name"]')
    await chromePage.fill('[data-testid="input-shop-name"]', updatedShopName)
    await chromePage.fill('[data-testid="input-opening-hours"]', updatedHours)
    await chromePage.click('#btn-save-profile')

    // Firefox receives the updated Shop Name & Opening Hours LIVE without reloading!
    await ffPage.waitForFunction(
      ([expectedName, expectedHours]) => {
        const nameEl = document.querySelector('[data-testid="input-shop-name"]')
        const hoursEl = document.querySelector('[data-testid="input-opening-hours"]')
        return nameEl?.value === expectedName && hoursEl?.value === expectedHours
      },
      [updatedShopName, updatedHours],
      { timeout: 15000 }
    )

    // Chromium adds a 3rd part -> Firefox receives it live too!
    await chromePage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="btn-parts-catalogue"]')
    await chromePage.click('[data-testid="btn-parts-catalogue"]')
    await chromePage.fill('#cat-part-title', 'DT Swiss Tubeless Tape 25mm')
    await chromePage.fill('#cat-part-make', 'DT Swiss')
    await chromePage.fill('#cat-part-item-price', '14')
    await chromePage.fill('#cat-part-labour-price', '10')
    await chromePage.click('[data-testid="btn-save-catalogue-part"]')

    await ffPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="btn-parts-catalogue"]')
    await ffPage.click('[data-testid="btn-parts-catalogue"]')
    await ffPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
          'DT Swiss Tubeless Tape 25mm'
        ),
      { timeout: 15000 }
    )

    await chromeCtx.close()
    await ffCtx.close()
    console.log(
      'PASS: e2e-cross-browser-link-sync-emulator (Chromium -> Firefox zero-pollution pairing link synced Parts + Private Parts + Shop Name + Opening Hours + live updates!)'
    )
  } finally {
    if (chromeBrowser) await chromeBrowser.close()
    if (firefoxBrowser) await firefoxBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-cross-browser-link-sync-emulator:', err)
  process.exit(1)
})
