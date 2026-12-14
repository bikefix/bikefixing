import assert from 'node:assert/strict'
import {
  clearEmulatorData,
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  waitForEmulatorDoc,
  waitForActiveRole,
  clickContextMenuItem
} from './e2e-helpers.mjs'

const { chromium, firefox } = loadPlaywright()

async function run() {
  await clearEmulatorData()
  const server = await startPreviewServer()
  let chromeBrowser
  let ffBrowser

  try {
    chromeBrowser = await chromium.launch({ headless: true })
    ffBrowser = await firefox.launch({ headless: true })

    // =========================================================================
    // 1. CHROMIUM (Shop Owner): Set up shop & enable Cloud Sync
    // =========================================================================
    const chrome = await createEmulatorPage(chromeBrowser)
    const chromePage = chrome.page
    await chromePage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('#onboarding-display-name')
    await chromePage.fill('#onboarding-display-name', 'Bristol Bikefix')
    await chromePage.click('#btn-choose-shop')
    await chromePage.waitForSelector('[data-testid="shop-owner-setup"]')
    await chromePage.fill('#onboarding-owner-name', 'Marcus')
    await chromePage.fill('#onboarding-shop-phone', '+44 117 496 0010')
    await chromePage.fill('#onboarding-shop-hours', 'Mon-Sat 09:00-18:00')
    await chromePage.fill('#onboarding-shop-geohash', 'gcnht800')
    await chromePage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(chromePage)

    // Enable Cloud Sync on Chromium
    const syncCode = 'FFRL' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'firefox-role-switch-passphrase'
    await chromePage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="input-sync-passphrase"]')
    await chromePage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await chromePage.click('[data-testid="btn-save-passphrase"]')
    await chromePage.waitForSelector('[data-testid="passphrase-status-badge"]')

    const chkFirestore = chromePage.locator('[data-testid="chk-sync-firestore"]')
    if (!(await chkFirestore.isChecked())) {
      await chkFirestore.check()
      await chromePage.waitForFunction(
        () =>
          (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
            'Cloud Sync'
          )
      )
    }
    const chkShareMode = chromePage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShareMode.isChecked())) {
      await chkShareMode.check()
    }
    await chromePage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await chromePage.click('[data-testid="btn-save-firestore-code"]')
    await chromePage.click('[data-testid="btn-trigger-sync"]')
    await waitForEmulatorDoc('workshop_sync', syncCode, (d) => Boolean(d?.fields?.ciphertext))

    // Grab pairing link from Chromium
    const rawPairingLink = await chromePage.evaluate(() =>
      window.HabitualCore.SyncManager.getDevicePairingLink()
    )
    const firefoxPairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // =========================================================================
    // 2. FIREFOX: Pair via Cloud Sync link, then switch roles repeatedly!
    // =========================================================================
    const ff = await createEmulatorPage(ffBrowser)
    const ffPage = ff.page
    const ffErrors = []
    ffPage.on('pageerror', (err) => ffErrors.push(err.message))

    await ffPage.goto(firefoxPairingUrl, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForFunction(
      () => window.HabitualCore?.state?.role === 'shop',
      { timeout: 15000 }
    )
    await ffPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(ffPage)

    // 2a. Open role switcher via context menu in Firefox while Cloud Sync is active.
    // Wait 1200ms (past the 300ms debounced sync & Firestore onSnapshot round-trip)
    // and assert the role switcher stays open and does NOT snap back to 'shop'!
    await clickContextMenuItem(ffPage, 'role')
    await ffPage.waitForSelector('[data-testid="role-onboarding"]')
    await ffPage.waitForTimeout(1200)
    const onboardingStillVisible = await ffPage.isVisible('[data-testid="role-onboarding"]')
    assert.equal(
      onboardingStillVisible,
      true,
      'Firefox role switcher snapped closed during active Cloud Sync!'
    )

    // 2b. Switch to Mechanic in Firefox
    await ffPage.fill('#onboarding-display-name', 'Sam Mechanic')
    await ffPage.click('#btn-choose-mechanic')
    await ffPage.waitForSelector('[data-testid="mechanic-todo-banner"]')
    await ffPage.waitForTimeout(800)
    let ffState = await ffPage.evaluate(() => ({
      role: window.HabitualCore.state.role,
      displayName: window.HabitualCore.state.profile?.displayName,
      badge: document.querySelector('[data-testid="nav-menu-role"]')?.textContent || ''
    }))
    assert.equal(ffState.role, 'mechanic', 'Firefox should be in mechanic role')
    assert.ok(ffState.badge.includes('Mechanic'), `Expected Mechanic badge, got: ${ffState.badge}`)

    // 2c. Switch to Receptionist in Firefox
    await clickContextMenuItem(ffPage, 'role')
    await ffPage.waitForSelector('[data-testid="role-onboarding"]')
    await ffPage.fill('#onboarding-display-name', 'Jo Reception')
    await ffPage.click('#btn-choose-receptionist')
    await ffPage.waitForSelector('[data-testid="receptionist-inshop-panel"]')
    ffState = await ffPage.evaluate(() => ({
      role: window.HabitualCore.state.role,
      badge: document.querySelector('[data-testid="nav-menu-role"]')?.textContent || ''
    }))
    assert.equal(ffState.role, 'receptionist', 'Firefox should be in receptionist role')
    assert.ok(ffState.badge.includes('Receptionist'), `Expected Receptionist badge, got: ${ffState.badge}`)

    // 2d. Switch to Customer in Firefox
    await clickContextMenuItem(ffPage, 'role')
    await ffPage.waitForSelector('[data-testid="role-onboarding"]')
    await ffPage.fill('#onboarding-display-name', 'Alex Rider')
    await ffPage.click('#btn-choose-customer')
    await waitForActiveRole(ffPage, 'Cyclist')
    ffState = await ffPage.evaluate(() => ({
      role: window.HabitualCore.state.role,
      hasCustomerNotifLink: Boolean(document.querySelector('[data-testid="nav-notifications-link"]')),
      badge: document.querySelector('[data-testid="nav-menu-role"]')?.textContent || ''
    }))
    assert.equal(ffState.role, 'customer', 'Firefox should be in customer role')
    assert.equal(ffState.hasCustomerNotifLink, true, 'Customer view should render notifications link')
    assert.ok(ffState.badge.includes('Cyclist'), 'Context menu role should show Cyclist')

    // 2e. Switch back to Bike Shop Owner when shop profile is ALREADY filled -> skips
    // Shop Owner Setup and goes straight into the workshop, receiving live Cloud Sync updates!
    await clickContextMenuItem(ffPage, 'role')
    await ffPage.waitForSelector('[data-testid="role-onboarding"]')
    await ffPage.click('#btn-choose-shop')
    await ffPage.waitForSelector('[data-testid="shop-jobs-filter-bar"]')
    const setupShown = await ffPage.isVisible('[data-testid="shop-owner-setup"]')
    assert.equal(
      setupShown,
      false,
      'Clicking Bike Shop Owner with an already-filled profile must skip shop setup and go straight to workshop'
    )
    const ownerReturnState = await ffPage.evaluate(() => ({
      role: window.HabitualCore.state.role,
      shopName: window.HabitualCore.state.profile?.shopName,
      displayName: window.HabitualCore.state.profile?.displayName
    }))
    assert.equal(ownerReturnState.role, 'shop')
    assert.equal(ownerReturnState.shopName, 'Bristol Bikefix')
    assert.equal(ownerReturnState.displayName, 'Marcus')

    // Trigger a live sync update from Chromium while Firefox is in the workshop
    await chromePage.evaluate(() => {
      return window.HabitualCore.savePart({
        id: 'part_live_during_switch',
        title: 'Live Sync Chain',
        itemPrice: 22,
        labourPrice: 10,
        customerSelectable: true
      })
    })
    await chromePage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="btn-trigger-sync"]')
    await chromePage.click('[data-testid="btn-trigger-sync"]')
    await ffPage.waitForFunction(
      () => (window.HabitualCore?.state?.parts || []).some((p) => p.id === 'part_live_during_switch'),
      { timeout: 15000 }
    )

    // 2f. Open role switcher and click Cancel -> should stay in 'shop' without losing role
    await clickContextMenuItem(ffPage, 'role')
    await ffPage.waitForSelector('[data-testid="role-onboarding"]')
    await ffPage.waitForSelector('#btn-cancel-role-switch')
    await ffPage.click('#btn-cancel-role-switch')
    await ffPage.waitForSelector('[data-testid="shop-jobs-filter-bar"]')
    const roleAfterCancel = await ffPage.evaluate(() => window.HabitualCore.state.role)
    assert.equal(roleAfterCancel, 'shop', 'Cancel role switch should keep current role')

    // =========================================================================
    // 3. FIREFOX /login role switching + reload persistence + shop profile preservation
    // =========================================================================
    await ffPage.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('#btn-role-customer')
    await ffPage.click('#btn-role-customer')
    await ffPage.waitForFunction(() => window.HabitualCore?.state?.role === 'customer')

    // Reload Firefox and verify Customer role persisted AND shopName/openingHours were NOT wiped!
    await ffPage.reload({ waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('#btn-role-shop')
    const afterReload = await ffPage.evaluate(() => ({
      role: window.HabitualCore.state.role,
      shopName: window.HabitualCore.state.profile?.shopName,
      openingHours: window.HabitualCore.state.profile?.openingHours
    }))
    assert.equal(afterReload.role, 'customer', 'Customer role should persist across reload in Firefox')
    assert.equal(
      afterReload.shopName,
      'Bristol Bikefix',
      'Switching to Customer on /login must not wipe shopName'
    )
    assert.equal(
      afterReload.openingHours,
      'Mon-Sat 09:00-18:00',
      'Switching to Customer on /login must not wipe openingHours'
    )

    // Switch to Mechanic on /login and confirm Chromium's role stayed 'shop'
    await ffPage.click('#btn-role-mechanic')
    await ffPage.waitForFunction(() => window.HabitualCore?.state?.role === 'mechanic')
    await ffPage.waitForTimeout(800)
    const chromeRole = await chromePage.evaluate(() => window.HabitualCore.state.role)
    assert.equal(chromeRole, 'shop', 'Switching role in Firefox must not change Chromium role')

    assert.equal(ffErrors.length, 0, `Unexpected Firefox page errors: ${ffErrors.join('; ')}`)

    console.log(
      'PASS: e2e-firefox-role-switch-emulator (Firefox switches across all 4 roles via /jobs & /login with live Cloud Sync, reload persistence, Cancel, and zero shop-profile loss!)'
    )
  } finally {
    await chromeBrowser?.close()
    await ffBrowser?.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAIL: e2e-firefox-role-switch-emulator:', err)
  process.exit(1)
})
