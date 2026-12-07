/**
 * Cross-Browser Sync Merge & Profile Conflict Resolution E2E Test (Chromium <-> Firefox)
 * --------------------------------------------------------------------------------------
 * Launches TWO separate browser engines (Chromium and Firefox) where BOTH browsers
 * already have their own Shop Name, Opening Hours, Parts, and Shop Pages, then pairs
 * Firefox to Chromium via the QR pairing link:
 *
 * 1. Chromium (Shop A) has:
 *    - Shop Name: "Bikefix Central"
 *    - Opening Hours: "Mon-Fri 09:00-18:00"
 *    - Part A: "Central Shimano Cable Kit"
 *    - Page A: "Central Workshop Info" (/central)
 * 2. Firefox (Shop B) ALREADY has:
 *    - Shop Name: "Bikefix North"
 *    - Opening Hours: "Tue-Sat 08:00-17:00"
 *    - Part B: "North Ceramic Bearings"
 *    - Page B: "North Workshop Info" (/north)
 * 3. Firefox opens Chromium's QR pairing link (/sync?emulator=1#sync?code=...&pass=...):
 *    - Verifies Firefox immediately shows `[data-testid="profile-conflict-card"]` asking
 *      the user which Shop Name and Opening Hours should represent them!
 *    - User picks Firefox's Shop Name ("Bikefix North") and Chromium's Opening Hours
 *      ("Mon-Fri 09:00-18:00") and clicks "Apply & Sync Choice".
 * 4. Verifies BOTH Firefox AND Chromium converge on:
 *    - Shop Name: "Bikefix North"
 *    - Opening Hours: "Mon-Fri 09:00-18:00"
 *    - BOTH Part A AND Part B merged together and visible in the Parts panel!
 *    - BOTH Page A AND Page B merged together and visible in the Shop Pages panel!
 *    - Each browser preserves its OWN device user displayName!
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

    const syncCode = 'CFLX' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'conflict-resolution-merge-passphrase'

    // ------------------------------------------------------------------
    // 1. CHROMIUM (Shop A): "Bikefix Central", Part A, Page A -> Sync
    // ------------------------------------------------------------------
    const { context: chromeCtx, page: chromePage } = await createEmulatorPage(chromeBrowser)
    await chromePage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('#onboarding-display-name')
    await chromePage.fill('#onboarding-display-name', 'Alice Central')
    await chromePage.click('#btn-choose-shop')

    await chromePage.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await chromePage.fill('#onboarding-shop-name', 'Bikefix Central')
    await chromePage.fill('#onboarding-owner-name', 'Alice Central')
    await chromePage.fill('#onboarding-shop-hours', 'Mon-Fri 09:00-18:00')
    await chromePage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await chromePage.click('[data-testid="btn-complete-shop-setup"]')
    await chromePage.waitForSelector('[data-testid="active-role-badge"]')

    // Add Part A on Chromium
    await chromePage.click('[data-testid="btn-parts-catalogue"]')
    await chromePage.waitForSelector('#cat-part-title')
    await chromePage.fill('#cat-part-title', 'Central Shimano Cable Kit')
    await chromePage.fill('#cat-part-item-price', '15')
    await chromePage.fill('#cat-part-labour-price', '20')
    await chromePage.click('[data-testid="btn-save-catalogue-part"]')
    await chromePage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Central Shimano Cable Kit'
      )
    )
    await chromePage.click('#btn-close-parts-catalogue')

    // Add Page A on Chromium
    await chromePage.click('[data-testid="btn-shop-pages"]')
    await chromePage.fill('#shop-page-url', '/central')
    await chromePage.fill('#shop-page-title', 'Central Workshop Info')
    await chromePage.fill('#shop-page-content', '## Central Branch\n\nWalk-in repairs welcome.')
    await chromePage.click('[data-testid="btn-save-shop-page"]')
    await chromePage.waitForFunction(() =>
      (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
        'Central Workshop Info'
      )
    )
    await chromePage.click('#btn-close-shop-pages')

    // Enable Cloud Sync on Chromium and get QR pairing link
    await chromePage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="input-sync-passphrase"]')
    await chromePage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await chromePage.click('[data-testid="btn-save-passphrase"]')
    await chromePage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkFs = chromePage.locator('[data-testid="chk-sync-firestore"]')
    if (!(await chkFs.isChecked())) await chkFs.check()
    const chkShare = chromePage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await chromePage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await chromePage.click('[data-testid="btn-save-firestore-code"]')
    await chromePage.click('[data-testid="btn-trigger-sync"]')

    await waitForEmulatorDoc('workshop_sync', syncCode, (json) =>
      JSON.stringify(json).includes('ENC:')
    )

    const rawPairingLink = await chromePage.evaluate(() =>
      window.HabitualCore.SyncManager.getDevicePairingLink()
    )
    const firefoxPairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // ------------------------------------------------------------------
    // 2. FIREFOX (Shop B): Already has DIFFERENT Shop Name, Opening Hours, Part B, Page B
    // ------------------------------------------------------------------
    const { context: ffCtx, page: ffPage } = await createEmulatorPage(firefoxBrowser)
    await ffPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('#onboarding-display-name')
    await ffPage.fill('#onboarding-display-name', 'Bob North')
    await ffPage.click('#btn-choose-shop')

    await ffPage.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await ffPage.fill('#onboarding-shop-name', 'Bikefix North')
    await ffPage.fill('#onboarding-owner-name', 'Bob North')
    await ffPage.fill('#onboarding-shop-hours', 'Tue-Sat 08:00-17:00')
    await ffPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await ffPage.click('[data-testid="btn-complete-shop-setup"]')
    await ffPage.waitForSelector('[data-testid="active-role-badge"]')

    // Add Part B on Firefox
    await ffPage.click('[data-testid="btn-parts-catalogue"]')
    await ffPage.waitForSelector('#cat-part-title')
    await ffPage.fill('#cat-part-title', 'North Ceramic Bearings')
    await ffPage.fill('#cat-part-item-price', '35')
    await ffPage.fill('#cat-part-labour-price', '25')
    await ffPage.click('[data-testid="btn-save-catalogue-part"]')
    await ffPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'North Ceramic Bearings'
      )
    )
    await ffPage.click('#btn-close-parts-catalogue')

    // Add Page B on Firefox
    await ffPage.click('[data-testid="btn-shop-pages"]')
    await ffPage.fill('#shop-page-url', '/north')
    await ffPage.fill('#shop-page-title', 'North Workshop Info')
    await ffPage.fill('#shop-page-content', '## North Branch\n\nSpecialist wheel builds.')
    await ffPage.click('[data-testid="btn-save-shop-page"]')
    await ffPage.waitForFunction(() =>
      (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
        'North Workshop Info'
      )
    )
    await ffPage.click('#btn-close-shop-pages')

    // ------------------------------------------------------------------
    // 3. FIREFOX switches its per-device Merge Conflict setting from default
    //    "Prefer Local" -> "Ask Me", then scans Chromium's QR Pairing Link ->
    //    Conflict Prompt appears!
    // ------------------------------------------------------------------
    await ffPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="conflict-strategy-section"]')
    assert.equal(
      await ffPage.locator('[data-testid="conflict-strategy-local"]').isChecked(),
      true,
      'Per-device merge conflict strategy must default to Prefer Local'
    )
    await ffPage.check('[data-testid="conflict-strategy-ask"]')
    await ffPage.waitForFunction(
      () => document.querySelector('[data-testid="conflict-strategy-ask"]')?.checked === true
    )

    await ffPage.goto(firefoxPairingUrl, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="profile-conflict-card"]', { timeout: 15000 })

    const conflictText =
      (await ffPage.textContent('[data-testid="profile-conflict-card"]')) || ''
    assert.ok(conflictText.includes('Bikefix North'), 'Conflict prompt must show local shop name')
    assert.ok(conflictText.includes('Bikefix Central'), 'Conflict prompt must show synced shop name')
    assert.ok(
      conflictText.includes('Tue-Sat 08:00-17:00'),
      'Conflict prompt must show local opening hours'
    )
    assert.ok(
      conflictText.includes('Mon-Fri 09:00-18:00'),
      'Conflict prompt must show synced opening hours'
    )

    // User chooses Firefox's Shop Name ("Bikefix North") + Chromium's Opening Hours ("Mon-Fri 09:00-18:00")
    await ffPage.check('[data-testid="conflict-choice-shopName-local"]')
    await ffPage.check('[data-testid="conflict-choice-openingHours-remote"]')
    await ffPage.click('[data-testid="btn-resolve-profile-conflicts"]')

    await ffPage.waitForFunction(
      () => !document.querySelector('[data-testid="profile-conflict-card"]')
    )

    // ------------------------------------------------------------------
    // 4. Verify BOTH browsers now have chosen Shop Name + Hours AND ALL merged Parts + Pages!
    // ------------------------------------------------------------------
    // Verify on Firefox
    await ffPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="btn-parts-catalogue"]')
    await ffPage.click('[data-testid="btn-parts-catalogue"]')
    await ffPage.waitForSelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await ffPage.click('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await ffPage.waitForFunction(() => {
      const t = document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || ''
      return t.includes('Central Shimano Cable Kit') && t.includes('North Ceramic Bearings')
    })
    await ffPage.click('#btn-close-parts-catalogue')

    await ffPage.click('[data-testid="btn-shop-pages"]')
    await ffPage.waitForFunction(() => {
      const t = document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || ''
      return t.includes('Central Workshop Info') && t.includes('North Workshop Info')
    })

    const ffFinal = await ffPage.evaluate(() => ({
      displayName: window.HabitualCore.state.profile?.displayName,
      shopName: window.HabitualCore.state.profile?.shopName,
      openingHours: window.HabitualCore.state.profile?.openingHours,
      conflictStrategy: window.HabitualCore.SyncManager.getConflictStrategy()
    }))
    assert.equal(ffFinal.displayName, 'Bob North', 'Firefox must keep its local user displayName')
    assert.equal(ffFinal.shopName, 'Bikefix North')
    assert.equal(ffFinal.openingHours, 'Mon-Fri 09:00-18:00')
    assert.equal(ffFinal.conflictStrategy, 'ask', 'Firefox must retain its per-device Ask Me strategy')

    // Verify Chromium ALSO receives the resolved Shop Name, Opening Hours, Part B, and Page B live!
    await chromePage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForFunction(
      () => {
        const core = window.HabitualCore
        return (
          core.state.profile?.shopName === 'Bikefix North' &&
          core.state.profile?.openingHours === 'Mon-Fri 09:00-18:00' &&
          core.getPartsCatalogue().some((p) => p.title === 'North Ceramic Bearings') &&
          core.getShopPages().some((p) => p.title === 'North Workshop Info')
        )
      },
      { timeout: 15000 }
    )

    await chromePage.click('[data-testid="btn-parts-catalogue"]')
    await chromePage.waitForSelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await chromePage.click('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await chromePage.waitForFunction(() => {
      const t = document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || ''
      return t.includes('Central Shimano Cable Kit') && t.includes('North Ceramic Bearings')
    })
    await chromePage.click('#btn-close-parts-catalogue')

    await chromePage.click('[data-testid="btn-shop-pages"]')
    await chromePage.waitForFunction(() => {
      const t = document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || ''
      return t.includes('Central Workshop Info') && t.includes('North Workshop Info')
    })

    const chromeFinal = await chromePage.evaluate(() => ({
      displayName: window.HabitualCore.state.profile?.displayName,
      shopName: window.HabitualCore.state.profile?.shopName,
      openingHours: window.HabitualCore.state.profile?.openingHours,
      conflictStrategy: window.HabitualCore.SyncManager.getConflictStrategy()
    }))
    assert.equal(
      chromeFinal.displayName,
      'Alice Central',
      'Chromium must keep its local user displayName'
    )
    assert.equal(chromeFinal.shopName, 'Bikefix North')
    assert.equal(chromeFinal.openingHours, 'Mon-Fri 09:00-18:00')
    assert.equal(
      chromeFinal.conflictStrategy,
      'local',
      'Chromium must keep its own per-device Prefer Local strategy (never overwritten by Firefox)'
    )

    await chromeCtx.close()
    await ffCtx.close()
    console.log(
      'PASS: e2e-sync-merge-conflicts-emulator (Chromium <-> Firefox merged additional Parts & Pages together and resolved conflicting Shop Name + Opening Hours cleanly!)'
    )
  } finally {
    if (chromeBrowser) await chromeBrowser.close()
    if (firefoxBrowser) await firefoxBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-sync-merge-conflicts-emulator:', err)
  process.exit(1)
})
