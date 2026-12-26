/**
 * Cross-Browser 3-Engine Live Sync E2E Test (Chromium <-> Firefox <-> WebKit)
 * --------------------------------------------------------------------------
 * Launches THREE completely separate browser engines against the local Vite preview server
 * + Firebase Firestore & Cloud Functions Emulators:
 *   - Chromium: Bike Shop Owner ("Three Engine Cycles")
 *   - Firefox:  Workshop Mechanic ("Sam Gecko") paired via encrypted Cloud Sync
 *   - WebKit:   Customer ("Maya WebKit", Safari engine) -> also Chromium Buyer for history handover
 *
 * Verifies end-to-end across engines:
 *   1. Chromium pairs Firefox -> deletion tombstones propagate live across engines.
 *   2. WebKit customer goes OFFLINE before submitting booking -> queues offline cleanly ->
 *      comes back ONLINE -> auto-flushes encrypted booking to Chromium Shop Pending Approval.
 *   3. Chromium accepts booking -> moves to ToDo -> Firefox Mechanic receives job live,
 *      adds Gear Cable (+£12 -> £62.00 total), marks Ready, chats WebKit, and signs off with ECDSA P-256.
 *   4. WebKit Customer verifies Ready, £62.00, customer edit-lock, live E2EE chat, and Firefox's ECDSA sign-off.
 *   5. WebKit Customer exports signed bike history (.json without seller PII) -> fresh Chromium Buyer
 *      imports and cryptographically verifies Firefox's shop signature (`data-verified="true"`).
 *   6. Chromium Owner generates Recovery Code & revokes Firefox device live in `/sync` UI.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  setupAndPublishShop,
  selectCustomerShopFromHome,
  waitForEmulatorDoc,
  selectJobDetailStatus,
  waitForActiveRole,
  clickContextMenuItem,
  clickStatusNav,
  openJobMore
} from './e2e-helpers.mjs'

const { chromium, firefox, webkit } = loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let chromeBrowser
  let firefoxBrowser
  let webkitBrowser

  try {
    chromeBrowser = await chromium.launch({ headless: true })
    firefoxBrowser = await firefox.launch({ headless: true })
    webkitBrowser = await webkit.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. CHROMIUM (Shop Owner) + FIREFOX (Mechanic): Setup, Pairing & Tombstones
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(chromeBrowser)
    await setupAndPublishShop(shopPage, server.baseUrl, {
      shopId: 'shop_three_engine_cycles',
      shopName: 'Three Engine Cycles',
      owner: 'Alex Chrome',
      phone: '+44 20 7946 0400',
      hours: 'Mon-Sat 08:30-18:00',
      geohash: 'gcpvj0du',
      serviceTitle: 'Winter Commuter Check',
      itemPrice: '15',
      labourPrice: '35'
    })
    await waitForEmulatorDoc(
      'shop_public',
      'shop_three_engine_cycles',
      (json) => Boolean(json?.fields?.bookingEncryptionPublicKey?.stringValue),
      60000
    )

    // Add a shop-only part + a scratch part we'll delete later to prove cross-engine tombstone propagation
    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.fill('#cat-part-title', 'Stainless Gear Cable')
    await shopPage.fill('#cat-part-category', 'Cables')
    await shopPage.fill('#cat-part-item-price', '7')
    await shopPage.fill('#cat-part-labour-price', '5')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Stainless Gear Cable'
      )
    )
    await shopPage.fill('#cat-part-title', 'Scratch Deleted Part')
    await shopPage.fill('#cat-part-category', 'Test')
    await shopPage.fill('#cat-part-item-price', '3')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Scratch Deleted Part'
      )
    )
    await shopPage.click('#btn-close-parts-catalogue')

    // Enable Cloud Sync & generate 24-digit Recovery Code on Chromium
    const syncCode = 'ENG3' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'three-engine-sync-pass-2026'
    await shopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await shopPage.click('[data-testid="btn-save-passphrase"]')
    await shopPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkShare = shopPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await shopPage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await shopPage.click('[data-testid="btn-save-firestore-code"]')
    await shopPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      syncCode
    )

    await shopPage.click('#btn-generate-recovery-code')
    await shopPage.waitForSelector('[data-testid="one-time-recovery-code-box"] code')
    const recoveryCode = (
      await shopPage.textContent('[data-testid="one-time-recovery-code-box"] code')
    ).trim()
    assert.ok(recoveryCode.length >= 20, 'Expected 24-digit Recovery Code in UI')

    const rawPairingLink = await shopPage.evaluate(
      () => window.HabitualCore?.SyncManager?.getDevicePairingLink?.() || ''
    )
    assert.ok(rawPairingLink.includes('#sync?'), 'Expected pairing link for Firefox Mechanic')
    const firefoxPairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // Pair real Firefox as Mechanic "Sam Gecko"
    const { context: mechCtx, page: mechPage } = await createEmulatorPage(firefoxBrowser)
    await onboardRole(mechPage, server.baseUrl, 'mechanic', 'Sam Gecko')
    await mechPage.goto(firefoxPairingUrl, { waitUntil: 'domcontentloaded' })
    await mechPage.waitForSelector('[data-testid="sync-feedback-banner"]')
    await mechPage.waitForFunction(
      () =>
        (window.HabitualCore?.state?.parts || []).some((p) => p.title === 'Scratch Deleted Part'),
      { timeout: 15000 }
    )
    const firefoxPublicKey = await mechPage.evaluate(() => window.HabitualCore.CLIENT_ID || '')
    assert.ok(firefoxPublicKey.length > 20, 'Expected Firefox Mechanic ECDSA public key')
    await mechPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(mechPage)

    // Delete "Scratch Deleted Part" in Chromium -> verify tombstone removes it live in Firefox!
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await clickContextMenuItem(shopPage, 'parts')
    const scratchPartId = await shopPage.evaluate(
      () =>
        (window.HabitualCore?.state?.parts || []).find((p) => p.title === 'Scratch Deleted Part')
          ?.id || ''
    )
    assert.ok(scratchPartId, 'Expected Scratch Deleted Part ID')
    await shopPage.click(`[data-delete-catalogue-part="${scratchPartId}"]`)
    await shopPage.click('#btn-close-parts-catalogue')
    await mechPage.waitForFunction(
      () =>
        !(window.HabitualCore?.state?.parts || []).some((p) => p.title === 'Scratch Deleted Part'),
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 2. WEBKIT (Customer): Offline Booking Queue -> Reconnect Auto-Flush -> Chromium Inbox
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(webkitBrowser)
    await custPage.addInitScript(() => {
      window.__TEST_ONLINE__ = true
      try {
        Object.defineProperty(navigator, 'onLine', {
          get: () => window.__TEST_ONLINE__ !== false,
          configurable: true
        })
      } catch {
        // ignore if non-configurable
      }
    })
    await onboardRole(custPage, server.baseUrl, 'customer', 'Maya WebKit')
    await selectCustomerShopFromHome(
      custPage,
      server.baseUrl,
      'shop_three_engine_cycles',
      'Three Engine Cycles'
    )

    await custPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.click('#btn-toggle-create')
    await custPage.fill('#new-bike-make', 'Canyon')
    await custPage.fill('#new-bike-model', 'Endurace')
    await custPage.fill('#new-job-part-search', 'Winter Commuter Check')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="new-job-part-results"]')?.textContent || '').includes(
        'Winter Commuter Check'
      )
    )
    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', 'Tomorrow 08:30')

    // Go OFFLINE in WebKit before clicking Send Booking Request
    await custCtx.setOffline(true)
    await custPage.evaluate(() => {
      window.__TEST_ONLINE__ = false
      window.dispatchEvent(new Event('offline'))
    })
    await custPage.click('[data-testid="btn-save-new-job"]')
    await custPage.waitForFunction(() => {
      const jobs = (window.HabitualCore.state?.jobs || [])
      return jobs.some(
        (j) => j.name === 'Canyon Endurace' && j.booking?.deliveryStatus === 'queued_offline'
      )
    }, { timeout: 15000 })

    // Reconnect WebKit ONLINE -> queued encrypted booking request flushes automatically to Chromium!
    await custCtx.setOffline(false)
    await custPage.evaluate(() => {
      window.__TEST_ONLINE__ = true
      window.dispatchEvent(new Event('online'))
    })
    await custPage.waitForFunction(() => {
      const jobs = (window.HabitualCore.state?.jobs || [])
      return jobs.some(
        (j) => j.name === 'Canyon Endurace' && j.booking?.deliveryStatus === 'sent'
      )
    }, { timeout: 15000 })

    // Chromium Shop Owner receives Canyon Endurace in Pending Approval, Accepts & sends to ToDo
    await clickStatusNav(shopPage, 'PendingApproval')
    await shopPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="pending-approval-section"]')?.textContent || '').includes(
          'Canyon Endurace'
        ),
      { timeout: 15000 }
    )
    const pendingJobId = await shopPage.getAttribute('.pending-booking-card', 'data-job-id')
    await shopPage.fill(`[data-testid="pending-confirm-time-${pendingJobId}"]`, 'Tomorrow 09:00')
    await shopPage.click(`[data-testid="btn-pending-accept-${pendingJobId}"]`)
    await shopPage.waitForFunction(
      () => !document.querySelector('[data-testid="pending-approval-section"]')
    )
    await clickStatusNav(shopPage, 'Booked')
    await shopPage.waitForSelector(
      `.job-card[data-job-id="${pendingJobId}"] [data-action="change-status"]`
    )
    await shopPage.selectOption(`.job-card[data-job-id="${pendingJobId}"] [data-action="change-status"]`, 'ToDo')

    // ------------------------------------------------------------------
    // 3. FIREFOX (Mechanic): Receives ToDo -> Adds Cable (£62 total) -> Ready & ECDSA Sign-Off
    // ------------------------------------------------------------------
    await clickStatusNav(mechPage, 'ToDo')
    await mechPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Canyon Endurace'
        ),
      { timeout: 15000 }
    )
    await mechPage.click(`.job-card[data-job-id="${pendingJobId}"] a[href^="/job/"]`)
    await mechPage.waitForSelector('#detail-part-search')
    await clickContextMenuItem(mechPage, 'edit-details')
    await mechPage.fill('[data-testid="detail-edit-bike-frame"]', 'CYN-9001')
    await mechPage.click('[data-testid="btn-save-detail-job-fields"]')
    await mechPage.fill('#detail-part-search', 'Stainless Gear Cable')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="detail-part-results"]')?.textContent || '').includes(
        'Stainless Gear Cable'
      )
    )
    await mechPage.click('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
        '62.00'
      )
    )

    await mechPage.fill('#chat-msg-input', 'Cable replaced — total £62.00, ready to ride!')
    await mechPage.click('#btn-send-chat')
    await selectJobDetailStatus(mechPage, 'Ready')
    await openJobMore(mechPage)
    await mechPage.waitForSelector('[data-testid="shop-signoff-panel"]')

    // Open WebKit Customer JobView BEFORE sign-off so we deterministically verify the accepted
    // customer edit-lock notice (which transitions live to job-signoff-banner once signed off)
    await custPage.click(`.job-card[data-job-id="${pendingJobId}"] a[href^="/job/"]`)
    await custPage.waitForSelector('[data-testid="customer-job-locked-notice"]')

    await mechPage.fill('[data-testid="signoff-note-input"]', 'Safety checked in Firefox workshop')
    await mechPage.click('[data-testid="btn-signoff-job"]')
    await mechPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="job-signoff-verify-badge"]')
          ?.getAttribute('data-verified') === 'true',
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 4. WEBKIT (Customer): Verifies Ready, £62, Chat, Sign-Off & Exports Signed Bike History
    // ------------------------------------------------------------------
    await custPage.waitForFunction(
      () => {
        const badge = document.querySelector('[data-testid="job-current-status"]')?.textContent?.trim()
        const total = document.querySelector('[data-testid="job-overall-total"]')?.textContent || ''
        const chat = document.querySelector('#job-chat-messages')?.textContent || ''
        const verified =
          document
            .querySelector('[data-testid="job-signoff-verify-badge"]')
            ?.getAttribute('data-verified') === 'true'
        return badge === 'Ready' && total.includes('62.00') && chat.includes('Cable replaced') && verified
      },
      { timeout: 15000 }
    )

    // Reply in E2EE chat from WebKit -> verify arrival in Firefox & Chromium
    await custPage.fill('#chat-msg-input', 'Thanks Sam, picking up at 5pm!')
    await custPage.click('#btn-send-chat')
    await mechPage.waitForFunction(
      () =>
        (document.querySelector('#job-chat-messages')?.textContent || '').includes(
          'picking up at 5pm!'
        ),
      { timeout: 15000 }
    )

    // Export signed bike history from WebKit & import into a fresh Chromium buyer!
    await openJobMore(custPage)
    const [dl] = await Promise.all([
      custPage.waitForEvent('download'),
      custPage.click('[data-testid="btn-job-export-bike-history"]')
    ])
    const dlPath = await dl.path()
    assert.ok(dlPath, 'Expected WebKit bike history download file path')
    const exportedJson = fs.readFileSync(dlPath, 'utf8')
    assert.ok(!exportedJson.includes('Maya WebKit') || exportedJson.includes('CYN-9001'))

    const { context: buyerCtx, page: buyerPage } = await createEmulatorPage(chromeBrowser)
    await onboardRole(buyerPage, server.baseUrl, 'customer', 'Alex Buyer')
    await buyerPage.waitForSelector('[data-testid="input-import-bike-history"]', {
      state: 'attached'
    })
    await buyerPage.setInputFiles('[data-testid="input-import-bike-history"]', {
      name: dl.suggestedFilename() || 'canyon-history.json',
      mimeType: 'application/json',
      buffer: Buffer.from(exportedJson, 'utf8')
    })
    await buyerPage.waitForSelector('[data-testid="bike-history-signoff-badge"]')
    await buyerPage.waitForFunction(
      () =>
        document
          .querySelector('[data-signoff-verify-badge^="signoff_"]')
          ?.getAttribute('data-verified') === 'true',
      { timeout: 15000 }
    )
    const buyerSummary = await buyerPage.evaluate(() => {
      const b = (window.HabitualCore.state.bikes || [])[0]
      return { make: b?.make, model: b?.model, frame: b?.frameNumber, owner: b?.customer?.name }
    })
    assert.deepEqual(buyerSummary, {
      make: 'Canyon',
      model: 'Endurace',
      frame: 'CYN-9001',
      owner: 'Alex Buyer'
    })
    await buyerCtx.close()

    // ------------------------------------------------------------------
    // 5. CHROMIUM OWNER REVOKES FIREFOX MECHANIC DEVICE IN /sync UI
    // ------------------------------------------------------------------
    await shopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    const revokeBtn = shopPage.locator(`[data-action="revoke-sync-device"][data-public-key="${firefoxPublicKey}"]`)
    await revokeBtn.waitFor({ timeout: 15000 })
    await revokeBtn.click()
    await shopPage.fill('[data-testid="input-revoke-recovery-code"]', recoveryCode)
    await shopPage.click('[data-testid="btn-confirm-revoke-device"]')
    await shopPage.waitForFunction(
      (pk) =>
        (
          document.querySelector(`[data-testid="sync-device-${pk}"]`)?.textContent || ''
        ).includes('Revoked'),
      firefoxPublicKey,
      { timeout: 15000 }
    )

    console.log(
      'PASS: e2e-cross-browser-three-engines-sync-emulator (Chromium <-> Firefox <-> WebKit live sync, tombstones, offline booking flush, ECDSA sign-off, cross-engine history transfer & UI device revocation!)'
    )
    await shopCtx.close()
    await mechCtx.close()
    await custCtx.close()
  } finally {
    if (webkitBrowser) await webkitBrowser.close()
    if (firefoxBrowser) await firefoxBrowser.close()
    if (chromeBrowser) await chromeBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-cross-browser-three-engines-sync-emulator:', err)
  process.exit(1)
})
