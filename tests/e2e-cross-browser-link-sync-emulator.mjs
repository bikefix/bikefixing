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
    await chromePage.waitForSelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await chromePage.click('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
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
    const ffPreState = await ffPage.evaluate(() => ({
      current: localStorage.getItem('bikefix_tracker_v1'),
      legacy: localStorage.getItem('habitual_tracker_v1')
    }))
    assert.deepEqual(ffPreState, { current: null, legacy: null }, 'Firefox must start with empty state')

    // Open the exact pairing link in Firefox
    await ffPage.goto(firefoxPairingUrl, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="sync-feedback-banner"]', { timeout: 15000 })

    const bannerText = (await ffPage.textContent('[data-testid="sync-feedback-banner"]')) || ''
    assert.ok(
      bannerText.includes('Device connected. Sync is ready'),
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
    await ffPage.waitForSelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await ffPage.click('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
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
    //    Set Firefox to its OWN local role (mechanic) & user name ("Sam Mechanic"),
    //    then update EVERY OTHER setting on Chromium ("Alice Owner" / shop) and verify:
    //    - Firefox strictly preserves its OWN role ("mechanic") & displayName ("Sam Mechanic")
    //    - EVERY OTHER setting syncs live from Chromium -> Firefox!
    // ------------------------------------------------------------------
    await ffPage.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="input-shop-name"]')
    await ffPage.fill('#identity-display-name', 'Sam Mechanic')
    await ffPage.click('[data-testid="select-role-mechanic"]')
    await ffPage.waitForFunction(() => {
      const core = window.HabitualCore
      return core.state.role === 'mechanic' && core.state.profile?.displayName === 'Sam Mechanic'
    })

    // Chromium updates Shop Name, Opening Hours, Phone, Email, Geohash + all app settings
    await chromePage.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="input-shop-name"]')
    await chromePage.fill('[data-testid="input-shop-name"]', updatedShopName)
    await chromePage.fill('[data-testid="input-opening-hours"]', updatedHours)
    await chromePage.fill('#identity-phone', '+44 20 7946 0123')
    await chromePage.fill('#identity-email', 'hello@camdencycleworks.co.uk')
    await chromePage.fill('[data-testid="input-shop-geohash"]', 'gcpvj0dv')
    await chromePage.click('#btn-save-profile')

    // Also update non-profile app settings on Chromium and broadcast
    await chromePage.evaluate(() => {
      const core = window.HabitualCore
      core.state.customerLocation = {
        geohash: 'gcpvj0dv',
        autoUpdateOnVisit: true,
        autoDownloadNearby: true,
        radiusKm: 30,
        updatedAt: Date.now()
      }
      core.state.showQuickLogOnStartup = true
      core.state.backgroundSync = true
      core.state.dayBoundaryMode = '4am'
      core.state.selectedShopId = 'shop_camden_cycle_works_hq'
      core.state.selectedShopPublicKey = 'pk_shop_synced_123'
      core.state.selectedJobId = 'job_pinned_99'
      core.state.selectedYear = 2027
      core.state.allPreferences = {
        sortOrder: 'alphabetical',
        sortReverse: true,
        showStreak: true,
        showCount: false,
        showDuration: true,
        description: 'Synced workshop prefs'
      }
      core.saveState()
    })

    // Firefox receives the updated Shop Name, Opening Hours, Phone, Email, Geohash & ALL settings LIVE
    // while strictly keeping its OWN device role (mechanic) and user name (Sam Mechanic)!
    await ffPage.waitForFunction(
      ([expectedName, expectedHours]) => {
        const core = window.HabitualCore
        const nameEl = document.querySelector('[data-testid="input-shop-name"]')
        const hoursEl = document.querySelector('[data-testid="input-opening-hours"]')
        return (
          nameEl?.value === expectedName &&
          hoursEl?.value === expectedHours &&
          core.state.dayBoundaryMode === '4am' &&
          core.state.allPreferences?.sortOrder === 'alphabetical'
        )
      },
      [updatedShopName, updatedHours],
      { timeout: 15000 }
    )

    const ffSettingsSnapshot = await ffPage.evaluate(() => {
      const core = window.HabitualCore
      return {
        role: core.state.role,
        displayName: core.state.profile?.displayName,
        shopName: core.state.profile?.shopName,
        openingHours: core.state.profile?.openingHours,
        phone: core.state.profile?.phone,
        email: core.state.profile?.email,
        geohash: core.state.profile?.geohash,
        customerLocation: core.getCustomerLocation(),
        showQuickLogOnStartup: core.state.showQuickLogOnStartup,
        backgroundSync: core.state.backgroundSync,
        dayBoundaryMode: core.state.dayBoundaryMode,
        selectedShopId: core.state.selectedShopId,
        selectedShopPublicKey: core.state.selectedShopPublicKey,
        selectedJobId: core.state.selectedJobId,
        selectedYear: core.state.selectedYear,
        allPreferences: core.state.allPreferences
      }
    })

    // Device-local fields MUST stay untouched on Firefox
    assert.equal(ffSettingsSnapshot.role, 'mechanic', 'Firefox device role must NOT be overwritten by sync')
    assert.equal(
      ffSettingsSnapshot.displayName,
      'Sam Mechanic',
      'Firefox device user displayName must NOT be overwritten by sync'
    )

    // EVERY OTHER setting MUST have synced from Chromium -> Firefox
    assert.equal(ffSettingsSnapshot.shopName, updatedShopName)
    assert.equal(ffSettingsSnapshot.openingHours, updatedHours)
    assert.equal(ffSettingsSnapshot.phone, '+44 20 7946 0123')
    assert.equal(ffSettingsSnapshot.email, 'hello@camdencycleworks.co.uk')
    assert.equal(ffSettingsSnapshot.geohash, 'gcpvj0dv')
    assert.equal(ffSettingsSnapshot.customerLocation.geohash, 'gcpvj0dv')
    assert.equal(ffSettingsSnapshot.customerLocation.autoUpdateOnVisit, true)
    assert.equal(ffSettingsSnapshot.customerLocation.autoDownloadNearby, true)
    assert.equal(ffSettingsSnapshot.customerLocation.radiusKm, 30)
    assert.equal(ffSettingsSnapshot.showQuickLogOnStartup, true)
    assert.equal(ffSettingsSnapshot.backgroundSync, true)
    assert.equal(ffSettingsSnapshot.dayBoundaryMode, '4am')
    assert.equal(ffSettingsSnapshot.selectedShopId, 'shop_camden_cycle_works_hq')
    assert.equal(ffSettingsSnapshot.selectedShopPublicKey, 'pk_shop_synced_123')
    assert.equal(ffSettingsSnapshot.selectedJobId, 'job_pinned_99')
    assert.equal(ffSettingsSnapshot.selectedYear, 2027)
    assert.deepEqual(ffSettingsSnapshot.allPreferences, {
      sortOrder: 'alphabetical',
      sortReverse: true,
      showStreak: true,
      showCount: false,
      showDuration: true,
      description: 'Synced workshop prefs'
    })

    // Chromium adds a 3rd part -> Firefox receives it live too!
    await ffPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="btn-parts-catalogue"]')
    await ffPage.click('[data-testid="btn-parts-catalogue"]')
    await ffPage.waitForSelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await ffPage.click('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')

    await chromePage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="btn-parts-catalogue"]')
    await chromePage.click('[data-testid="btn-parts-catalogue"]')
    await chromePage.waitForSelector('#cat-part-title')
    await chromePage.fill('#cat-part-title', 'DT Swiss Tubeless Tape 25mm')
    await chromePage.fill('#cat-part-make', 'DT Swiss')
    await chromePage.fill('#cat-part-item-price', '14')
    await chromePage.fill('#cat-part-labour-price', '10')
    await chromePage.click('[data-testid="btn-save-catalogue-part"]')
    await chromePage.click('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await chromePage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'DT Swiss Tubeless Tape 25mm'
      )
    )

    // Firefox receives the 3rd part LIVE with its Parts panel already open!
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
      'PASS: e2e-cross-browser-link-sync-emulator (Chromium -> Firefox zero-pollution sync synced ALL settings + Parts + Private Parts + Shop Name + Opening Hours while keeping ONLY device role & user displayName local!)'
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
