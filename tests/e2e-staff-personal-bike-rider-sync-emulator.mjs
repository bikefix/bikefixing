/**
 * Staff Personal Bike, Dual-Store Option A Isolation, rider_sync & Context Menu Badge E2E Test
 *
 * Verifies:
 *   1. Device A (Staff Phone, dual-hat) sets up Workshop (`Camden Cycles`) with customer,
 *      part (private cost), and job, enables Workshop Sync (`workshop_sync`), then switches
 *      via the context menu "Rider" item (`nav-menu-switch-role`) to Rider mode, adds a
 *      personal bike (`Brompton T Line`) and saved place, and enables Rider Sync (`rider_sync`).
 *   2. Device B (Personal Tablet) pairs via Rider pairing link (`#sync?scope=rider...`):
 *      receives `Brompton T Line` & saved place, with ZERO workshop customers/parts/jobs/shop profile.
 *   3. Device C (Workshop Bench) pairs via Workshop pairing link (`#sync?scope=workshop...`):
 *      receives workshop customer/part/job, with ZERO personal bike or saved places.
 *   4. Cross-role live unread badge: Device A switches back to Workshop via "Workshop" in the
 *      context menu; an unread message arrives on Device A's personal Rider chat ->
 *      `nav-more-unread-badge` shows `1`, opening menu shows `nav-menu-switch-role` ("Rider")
 *      with `nav-menu-switch-role-badge` showing `1` -> clicking "Rider" switches straight
 *      to Rider mode where the unread message is visible.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  clickContextMenuItem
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
    // 1. Device A (Staff Phone): Workshop + Workshop Sync
    // ------------------------------------------------------------------
    const { context: staffCtx, page: staffPage } = await createEmulatorPage(chromeBrowser)
    await onboardRole(staffPage, server.baseUrl, 'shop', 'Alex Staff', {
      shopName: 'Camden Cycles',
      phone: '+44 20 7946 0010',
      hours: 'Mon-Fri 09:00-18:00',
      location: 'gcpvj0du'
    })

    await staffPage.evaluate(async () => {
      await window.BikefixCore.saveCustomer({
        id: 'cust_ws_secret',
        name: 'Secret Workshop Client',
        phone: '+44 7700 900123'
      })
      await window.BikefixCore.savePart({
        id: 'part_ws_secret',
        title: 'Workshop Only Bearing',
        itemPrice: 25,
        labourPrice: 15
      })
      window.BikefixCore.savePrivatePart('part_ws_secret', { cost: 9, internalNotes: 'Drawer 4' })
      await window.BikefixCore.saveJob({
        id: 'job_ws_only',
        name: 'Client Specialized Repair',
        customer: { name: 'Secret Workshop Client', phone: '+44 7700 900123' },
        status: 'ToDo'
      })
    })

    const wsCode = 'HAB' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const wsPass = 'workshop-only-pass-2026'
    await staffPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await staffPage.waitForSelector('[data-testid="sync-channel-tabs"]')
    await staffPage.fill('[data-testid="input-sync-passphrase"]', wsPass)
    await staffPage.click('[data-testid="btn-save-passphrase"]')
    await staffPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const wsShare = staffPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await wsShare.isChecked())) await wsShare.check()
    await staffPage.fill('[data-testid="input-firestore-sync-code"]', wsCode)
    await staffPage.click('[data-testid="btn-save-firestore-code"]')
    await staffPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      wsCode
    )
    const wsPairingLink = await staffPage.evaluate(
      () => window.BikefixCore.SyncManager.getChannel('workshop').getDevicePairingLink()
    )
    assert.ok(wsPairingLink.includes('scope=workshop'), 'Workshop pairing link must include scope=workshop')

    // Switch to Rider directly via the context menu "Rider" item
    await clickContextMenuItem(staffPage, 'switch-role')
    await staffPage.waitForFunction(() => window.BikefixCore.state.role === 'customer')

    // Add personal bike & saved places in Rider mode, then reload so riderPlacesStore hydrates them.
    await staffPage.evaluate(async () => {
      await window.BikefixCore.saveBike({
        id: 'bike_staff_personal',
        make: 'Brompton',
        model: 'T Line Urban',
        frameNumber: 'BRM-TLINE-01'
      })
      window.BikefixCore.setCustomerLocation({ geohash: 'gcpvj0xx', radiusKm: 10 })
      localStorage.setItem(
        'bikefix_rider_saved_places',
        JSON.stringify([
          {
            id: 'place_home',
            name: 'Home Bike Shed',
            geohash: 'gcpvj0du',
            arrivalText: 'Side gate',
            createdAt: Date.now(),
            updatedAt: Date.now()
          },
          {
            id: 'place_cafe',
            name: 'Riverside Cafe',
            geohash: 'gcpvj0dv',
            arrivalText: 'Bike racks',
            createdAt: Date.now(),
            updatedAt: Date.now()
          }
        ])
      )
    })
    await staffPage.reload({ waitUntil: 'domcontentloaded' })
    await staffPage.waitForFunction(() => window.BikefixCore?.state?.role === 'customer')
    await staffPage.goto(`${server.baseUrl}/map?emulator=1`, { waitUntil: 'domcontentloaded' })
    await staffPage.waitForFunction(
      () => document.querySelectorAll('[data-testid="map-saved-place-card"]').length === 2
    )
    await staffPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })

    // Enable Rider Sync on /sync Rider tab with a DIFFERENT code & passphrase
    const riderCode = 'RDR' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const riderPass = 'personal-rider-pass-2026'
    await staffPage.waitForSelector('[data-testid="sync-tab-rider"]')
    await staffPage.click('[data-testid="sync-tab-rider"]')
    // Workshop-only LAN & Public Map sections must NOT appear on Rider tab
    assert.equal(await staffPage.locator('[data-testid="lan-sync-section"]').count(), 0)
    assert.equal(await staffPage.locator('[data-testid="sync-public-map-section"]').count(), 0)

    await staffPage.fill('[data-testid="input-sync-passphrase"]', riderPass)
    await staffPage.click('[data-testid="btn-save-passphrase"]')
    await staffPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const riderShare = staffPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await riderShare.isChecked())) await riderShare.check()
    await staffPage.fill('[data-testid="input-firestore-sync-code"]', riderCode)
    await staffPage.click('[data-testid="btn-save-firestore-code"]')
    await staffPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      riderCode
    )
    const riderPairingLink = await staffPage.evaluate(
      () => window.BikefixCore.SyncManager.getChannel('rider').getDevicePairingLink()
    )
    assert.ok(riderPairingLink.includes('scope=rider'), 'Rider pairing link must include scope=rider')
    assert.ok(!riderPairingLink.includes(wsPass), 'Rider pairing link must never contain workshop passphrase')

    // ------------------------------------------------------------------
    // 2. Device B (Personal Tablet): pairs via Rider link -> ZERO workshop data
    // ------------------------------------------------------------------
    const { context: tabletCtx, page: tabletPage } = await createEmulatorPage(firefoxBrowser)
    const tabletPairUrl = riderPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')
    await tabletPage.goto(tabletPairUrl, { waitUntil: 'domcontentloaded' })
    await tabletPage.waitForFunction(
      () => (window.BikefixCore?.riderState?.bikes || []).some((b) => b.id === 'bike_staff_personal'),
      { timeout: 20000 }
    )
    const tabletCheck = await tabletPage.evaluate(() => ({
      role: window.BikefixCore.state.role,
      riderBikes: window.BikefixCore.riderState.bikes.map((b) => b.id),
      riderPlacesRaw: localStorage.getItem('bikefix_rider_saved_places') || '',
      riderRoutes: window.BikefixCore.riderState.savedRoutes.map((route) => ({
        name: route.name,
        stops: route.stops.map((stop) => stop.name)
      })),
      wsCustomers: window.BikefixCore.workshopState.customers.length,
      wsParts: window.BikefixCore.workshopState.parts.length,
      wsJobs: window.BikefixCore.workshopState.jobs.length,
      wsShopName: window.BikefixCore.workshopState.profile.shopName || '',
      riderShopName: window.BikefixCore.riderState.profile.shopName || ''
    }))
    assert.equal(tabletCheck.role, 'customer')
    assert.deepEqual(tabletCheck.riderBikes, ['bike_staff_personal'])
    assert.ok(tabletCheck.riderPlacesRaw.includes('Home Bike Shed'), 'Personal tablet should sync saved places')
    assert.deepEqual(tabletCheck.riderRoutes, [], 'New Rider device should start with no saved routes')

    // Saving a route on an already-paired device should sync it live to the Rider tablet.
    await staffPage.goto(`${server.baseUrl}/map?emulator=1`, { waitUntil: 'domcontentloaded' })
    await staffPage.waitForFunction(
      () => document.querySelectorAll('[data-testid="map-saved-place-card"]').length === 2
    )
    await staffPage.click('[data-testid="map-place-add-to-route-0"]')
    await staffPage.click('[data-testid="map-place-add-to-route-1"]')
    await staffPage.waitForSelector('[data-testid="map-route-name-input"]')
    await staffPage.fill('[data-testid="map-route-name-input"]', 'Home to Riverside Cafe')
    await staffPage.click('[data-testid="map-route-save-btn"]')
    await staffPage.waitForFunction(() =>
      (document.querySelector('[data-testid="map-saved-routes-list"]')?.textContent || '').includes(
        'Home to Riverside Cafe'
      )
    )
    await tabletPage.waitForFunction(
      () =>
        window.BikefixCore?.riderState?.savedRoutes?.some(
          (route) =>
            route.name === 'Home to Riverside Cafe' &&
            route.stops.some((stop) => stop.name === 'Home Bike Shed') &&
            route.stops.some((stop) => stop.name === 'Riverside Cafe')
        ),
      { timeout: 20000 }
    )
    await tabletPage.goto(`${server.baseUrl}/map?emulator=1`, { waitUntil: 'domcontentloaded' })
    await tabletPage.waitForFunction(() =>
      (document.querySelector('[data-testid="map-saved-routes-list"]')?.textContent || '').includes(
        'Home to Riverside Cafe'
      )
    )
    const tabletRouteText = await tabletPage.textContent('[data-testid="map-saved-routes-list"]')
    assert.ok(tabletRouteText.includes('Home Bike Shed'))
    assert.ok(tabletRouteText.includes('Riverside Cafe'))
    assert.equal(tabletCheck.wsCustomers, 0, 'Personal tablet must have ZERO workshop customers')
    assert.equal(tabletCheck.wsParts, 0, 'Personal tablet must have ZERO workshop parts')
    assert.equal(tabletCheck.wsJobs, 0, 'Personal tablet must have ZERO workshop jobs')
    assert.equal(tabletCheck.wsShopName, '', 'Personal tablet must have ZERO workshop profile')
    assert.equal(tabletCheck.riderShopName, '', 'Rider profile must have ZERO workshop shopName')

    // ------------------------------------------------------------------
    // 3. Device C (Workshop Bench): pairs via Workshop link -> ZERO personal bike/places
    // ------------------------------------------------------------------
    const { context: benchCtx, page: benchPage } = await createEmulatorPage(chromeBrowser)
    const benchPairUrl = wsPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')
    await benchPage.goto(benchPairUrl, { waitUntil: 'domcontentloaded' })
    await benchPage.waitForFunction(
      () => (window.BikefixCore?.workshopState?.jobs || []).some((j) => j.id === 'job_ws_only'),
      { timeout: 20000 }
    )
    const benchCheck = await benchPage.evaluate(() => ({
      role: window.BikefixCore.state.role,
      wsCustomers: window.BikefixCore.workshopState.customers.map((c) => c.id),
      wsParts: window.BikefixCore.workshopState.parts.map((p) => p.id),
      wsJobs: window.BikefixCore.workshopState.jobs.map((j) => j.id),
      riderBikes: window.BikefixCore.riderState.bikes.length,
      riderRoutes: window.BikefixCore.riderState.savedRoutes.length,
      riderPlacesRaw: localStorage.getItem('bikefix_rider_saved_places') || ''
    }))
    assert.equal(benchCheck.role, 'shop')
    assert.ok(benchCheck.wsCustomers.includes('cust_ws_secret'))
    assert.ok(benchCheck.wsParts.includes('part_ws_secret'))
    assert.ok(benchCheck.wsJobs.includes('job_ws_only'))
    assert.equal(benchCheck.riderBikes, 0, 'Workshop bench must have ZERO personal bikes')
    assert.equal(benchCheck.riderRoutes, 0, 'Workshop bench must have ZERO personal saved routes')
    assert.equal(benchCheck.riderPlacesRaw, '', 'Workshop bench must have ZERO personal saved places')

    // ------------------------------------------------------------------
    // 4. Live cross-role unread badge on Device A
    // ------------------------------------------------------------------
    await clickContextMenuItem(staffPage, 'switch-role')
    await staffPage.waitForFunction(() => window.BikefixCore.state.role === 'shop')

    // Simulate incoming unread chat message on Device A's personal Rider job while in Workshop mode
    await staffPage.evaluate(() => {
      window.BikefixCore.riderState.jobs.push({
        id: 'job_rider_ping',
        name: 'My Brompton Tune',
        jobContext: 'personal',
        status: 'Ready',
        chat: {
          m_remote_1: {
            txt: 'Your Brompton T Line is ready!',
            senderName: 'Rival Shop',
            senderPublicKey: 'pk_rival_shop_xyz',
            timestamp: Date.now() + 500
          }
        }
      })
      window.BikefixCore.saveDomainState('rider', true)
      window.BikefixCore.emitChange('multi_device_sync', { domain: 'rider' })
    })

    await staffPage.waitForFunction(
      () => document.querySelector('[data-testid="nav-more-unread-badge"]')?.textContent === '1'
    )
    await staffPage.click('[data-testid="nav-more-icon"]')
    await staffPage.waitForSelector('[data-testid="nav-menu-switch-role-badge"]', { state: 'visible' })
    const badgeText = await staffPage.textContent('[data-testid="nav-menu-switch-role-badge"]')
    assert.equal(badgeText.trim(), '1')
    const switchLabel = await staffPage.textContent('[data-testid="nav-menu-switch-role"]')
    assert.ok(switchLabel.includes('Rider'), `Expected switch item to say Rider, got: ${switchLabel}`)

    await staffPage.click('[data-testid="nav-menu-switch-role"]')
    await staffPage.waitForFunction(() => window.BikefixCore.state.role === 'customer')

    console.log(
      'PASS: e2e-staff-personal-bike-rider-sync-emulator (Option A isolation + separate workshop_sync/rider_sync + live saved route sync + context menu switch-role unread badge verified!)'
    )

    await staffCtx.close()
    await tabletCtx.close()
    await benchCtx.close()
  } finally {
    await chromeBrowser?.close()
    await firefoxBrowser?.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-staff-personal-bike-rider-sync-emulator:', err)
  process.exit(1)
})
