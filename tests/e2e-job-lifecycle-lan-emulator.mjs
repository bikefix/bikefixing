/**
 * 4-Device Hybrid LAN + Firebase Full Job Lifecycle E2E Test
 * (Playwright + Live Local LAN Sync Server + Local Firestore & Cloud Functions Emulator):
 *
 * Exercises a complete real-world bike shop workflow across 4 independent devices:
 *   1. Bike Shop Owner (Device 1, LAN Sync + Firebase public storefront)
 *      - Sets up Bristol LAN Cycles, adds public Customer Menu service + shop-only parts
 *        (with private wholesale costs), publishes public storefront to Firebase,
 *        and configures 100% Local LAN Sync (with Firestore workshop backup OFF).
 *   2. Receptionist (Device 2, LAN Sync ONLY for workshop + Firebase for customer inbox/chat)
 *      - Pairs with Bike Shop Owner over LAN, receives booking key & catalogue via LAN,
 *        receives Customer's booking live, accepts with confirmed drop-off time,
 *        chats with Customer, checks bike in (`Booked -> ToDo`), and later hands over
 *        (`Ready -> Collected`).
 *   3. Mechanic (Device 3, LAN Sync ONLY for workshop + Firebase for customer job/chat)
 *      - Pairs with Bike Shop Owner over LAN, watches `ToDo` job arrive live via LAN SSE,
 *        moves `ToDo -> AwaitingParts`, adds LAN-synced shop-only parts from the catalogue,
 *        moves `AwaitingParts -> AwaitingCustomer`, asks Customer about the extra parts in chat,
 *        receives Customer's approval live, fits parts, and moves `AwaitingCustomer -> Ready`.
 *   4. Customer (Device 4, Firebase ONLY — zero LAN access)
 *      - Discovers Bristol LAN Cycles on Firebase, books a bike from the Customer Menu (`Booked`),
 *        chats with Receptionist and Mechanic, approves Mechanic's added parts & updated £169.00
 *        quote, and tracks live status progression all the way to `Collected`.
 *
 * Security & architecture audits verified at the end:
 *   - Firestore `workshop_sync` collection is EMPTY (all staff-to-staff sync stayed on LAN).
 *   - LAN on-disk JSON contains ONLY AES-256-GCM `ENC:` sharded buckets with zero plaintext.
 *   - Firestore `shop_public` contains ONLY Customer Menu items (zero shop-only parts or costs).
 *   - Firestore `shared_jobs` & `job_chats` contain ONLY `ENC:` ciphertext signed by 3 distinct
 *     device ECDSA keys (Receptionist, Mechanic, Customer) with zero plaintext leakage.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLanSyncServer } from '../scripts/lan-sync-server.js'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  selectCustomerShopFromHome,
  waitForEmulatorDoc,
  pauseIfWatching,
  watchBeat,
  setWatchWindowLayout,
  selectJobDetailStatus,
  waitForActiveRole,
  clickContextMenuItem,
  clickStatusNav,
  openJobMore
} from './e2e-helpers.mjs'

setWatchWindowLayout({
  cols: 2,
  width: 720,
  height: 500,
  rowStep: 516,
  viewportWidth: 700,
  viewportHeight: 420
})

const { chromium } = loadPlaywright()
const EMULATOR_BASE =
  'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents'

async function fetchCollectionDocs(collectionPath) {
  const res = await fetch(`${EMULATOR_BASE}/${collectionPath}`)
  if (!res.ok) return []
  const json = await res.json()
  return Array.isArray(json.documents) ? json.documents : []
}

async function waitForStatus(page, expectedStatus) {
  await page.waitForFunction(
    (st) => {
      const badge = document.querySelector('[data-testid="job-current-status"]')?.textContent?.trim()
      const activeBtn = document.querySelector(`[data-status-step="${st}"].active`)
      return badge === st && Boolean(activeBtn)
    },
    expectedStatus,
    { timeout: 15000 }
  )
}

async function sendAndWaitForChat(senderPage, receiverPages, text) {
  const receivers = Array.isArray(receiverPages) ? receiverPages : [receiverPages]
  await senderPage.fill('#chat-msg-input', text)
  await senderPage.click('#btn-send-chat')
  await senderPage.waitForFunction(
    (expected) => (document.querySelector('#job-chat-messages')?.textContent || '').includes(expected),
    text,
    { timeout: 15000 }
  )
  for (const rPage of receivers) {
    await rPage.waitForFunction(
      (expected) =>
        (document.querySelector('#job-chat-messages')?.textContent || '').includes(expected),
      text,
      { timeout: 15000 }
    )
  }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bikefix-lifecycle-lan-e2e-'))
  const dataFile = path.join(tmpDir, 'workshop-sync-lifecycle.json')
  const lanServer = createLanSyncServer({ port: 0, dataFile })
  const lanPort = await new Promise((resolve) => {
    lanServer.server.listen(0, '127.0.0.1', () => {
      resolve(lanServer.server.address().port)
    })
  })
  const lanUrl = `http://127.0.0.1:${lanPort}`

  const server = await startPreviewServer()
  let browser
  try {
    const healthRes = await fetch(`${lanUrl}/health`)
    assert.equal(healthRes.status, 200)

    browser = await chromium.launch({ headless: true })

    const syncCode = 'LAN' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'bristol-lan-zero-knowledge-passphrase'

    // ------------------------------------------------------------------
    // 1. DEVICE 1 — BIKE SHOP OWNER: Set up shop, catalogue, Firebase
    //    public storefront, and Local LAN Sync (with Cloud Sync OFF)
    // ------------------------------------------------------------------
    await watchBeat(
      'Device 1 (Bike Shop Owner): Morgan sets up Bristol LAN Cycles, adds parts, publishes storefront & enables LAN Sync...'
    )
    const { context: ownerCtx, page: ownerPage } = await createEmulatorPage(browser)
    await ownerPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForSelector('#onboarding-display-name')
    await ownerPage.fill('#onboarding-display-name', 'Morgan')
    await ownerPage.click('#btn-choose-shop')
    await ownerPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await ownerPage.fill('#onboarding-shop-name', 'Bristol LAN Cycles')
    await ownerPage.fill('#onboarding-owner-name', 'Morgan')
    await ownerPage.fill('#onboarding-shop-phone', '+44 117 496 0199')
    await ownerPage.fill('#onboarding-shop-hours', 'Mon-Sat 08:30-18:00')
    await ownerPage.fill('#onboarding-shop-geohash', 'gcnht123')
    await ownerPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(ownerPage)

    // Add 1 public Customer Menu service + 2 workshop-only parts with private wholesale costs
    await clickContextMenuItem(ownerPage, 'parts')
    await ownerPage.fill('#cat-part-title', 'Full Safety & Gear Service')
    await ownerPage.fill('#cat-part-category', 'Servicing')
    await ownerPage.fill('#cat-part-make', 'Workshop')
    await ownerPage.fill('#cat-part-item-price', '12')
    await ownerPage.fill('#cat-part-labour-price', '38')
    await ownerPage.check('[data-testid="cat-part-customer-selectable"]')
    await ownerPage.click('[data-testid="btn-save-catalogue-part"]')
    await ownerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Full Safety & Gear Service'
      )
    )

    const custMenuCb = ownerPage.locator('[data-testid="cat-part-customer-selectable"]')
    if (await custMenuCb.isChecked()) await custMenuCb.uncheck()
    await ownerPage.fill('#cat-part-title', 'Shimano CN-HG701 11-Speed Chain')
    await ownerPage.fill('#cat-part-category', 'Drivetrain')
    await ownerPage.fill('#cat-part-make', 'Shimano')
    await ownerPage.fill('#cat-part-item-price', '28')
    await ownerPage.fill('#cat-part-labour-price', '12')
    await ownerPage.click('[data-testid="btn-save-catalogue-part"]')
    await ownerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Shimano CN-HG701 11-Speed Chain'
      )
    )

    if (await custMenuCb.isChecked()) await custMenuCb.uncheck()
    await ownerPage.fill('#cat-part-title', 'Shimano Ultegra 11-34T Cassette')
    await ownerPage.fill('#cat-part-category', 'Drivetrain')
    await ownerPage.fill('#cat-part-make', 'Shimano')
    await ownerPage.fill('#cat-part-item-price', '64')
    await ownerPage.fill('#cat-part-labour-price', '15')
    await ownerPage.click('[data-testid="btn-save-catalogue-part"]')
    await ownerPage.waitForSelector(
      '[data-testid="parts-catalogue-table"] button.part-picker-cat-btn[data-part-category="Drivetrain"]'
    )
    await ownerPage.click(
      '[data-testid="parts-catalogue-table"] button.part-picker-cat-btn[data-part-category="Drivetrain"]'
    )
    await ownerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Shimano Ultegra 11-34T Cassette'
      )
    )

    // Costs are not shown in the UI any more; seed them behind the scenes via the core API
    await ownerPage.evaluate(() => {
      const core = window.HabitualCore
      const chain = core.getPartsCatalogue().find((p) => p.title === 'Shimano CN-HG701 11-Speed Chain')
      if (chain) core.savePrivatePart(chain.id, { cost: 16.5 })
      const cassette = core
        .getPartsCatalogue()
        .find((p) => p.title === 'Shimano Ultegra 11-34T Cassette')
      if (cassette) core.savePrivatePart(cassette.id, { cost: 41 })
    })

    // Publish public storefront (Customer Menu + public ECDH booking key) to Firebase
    await ownerPage.click('[data-testid="btn-banner-publish-public"]')
    const pubDoc = await waitForEmulatorDoc(
      'shop_public',
      'shop_bristol_lan_cycles',
      (json) =>
        Boolean(
          json?.fields?.signature?.stringValue &&
            json?.fields?.bookingEncryptionPublicKey?.stringValue
        )
    )
    const pubRaw = JSON.stringify(pubDoc)
    assert.ok(pubRaw.includes('Full Safety & Gear Service'), 'Public storefront must list Customer Menu item')
    assert.ok(!pubRaw.includes('CN-HG701'), 'Shop-only chain must NOT leak to Firebase shop_public')
    assert.ok(!pubRaw.includes('Ultegra'), 'Shop-only cassette must NOT leak to Firebase shop_public')
    assert.ok(!pubRaw.includes('16.50') && !pubRaw.includes('41.00'), 'Wholesale costs must NOT leak to Firebase')
    await ownerPage.click('#btn-close-parts-catalogue')

    // Configure Master Passphrase, Local LAN Sync FIRST (Firestore Workshop Sync stays OFF!), then Sync Code
    await ownerPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForSelector('[data-testid="input-sync-passphrase"]')
    await ownerPage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await ownerPage.click('[data-testid="btn-save-passphrase"]')
    await ownerPage.waitForSelector('[data-testid="passphrase-status-badge"]')

    const chkFs = ownerPage.locator('[data-testid="chk-sync-firestore"]')
    if (await chkFs.isChecked()) await chkFs.uncheck()
    await ownerPage.fill('[data-testid="input-lan-sync-url"]', lanUrl)
    await ownerPage.click('[data-testid="btn-save-lan-sync"]')
    await ownerPage.waitForFunction(() => {
      const feedback = document.querySelector('[data-testid="sync-feedback-banner"]')
      return (
        feedback?.textContent?.includes('Connected to Local LAN Sync Server') ||
        feedback?.getAttribute('data-feedback-type') === 'error'
      )
    })
    const lanConnectFeedback = await ownerPage
      .locator('[data-testid="sync-feedback-banner"]')
      .textContent()
    assert.ok(
      lanConnectFeedback?.includes('Connected to Local LAN Sync Server'),
      `LAN connection failed: ${lanConnectFeedback}`
    )

    const chkShare = ownerPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await ownerPage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await ownerPage.click('[data-testid="btn-save-firestore-code"]')
    await ownerPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      syncCode
    )

    await ownerPage.click('[data-testid="btn-trigger-sync"]')
    for (let i = 0; i < 40; i++) {
      if (fs.existsSync(dataFile)) {
        const raw = fs.readFileSync(dataFile, 'utf8')
        if (
          raw.includes('"jobs"') &&
          raw.includes('"bikes"') &&
          raw.includes('"parts"') &&
          raw.includes('"pages"')
        ) {
          break
        }
      }
      await new Promise((r) => setTimeout(r, 150))
    }

    const pairingLink = await ownerPage.evaluate(async () => {
      const core = window.HabitualCore
      if (core?.SyncTargets?.LocalLAN?.createPairingProof) {
        await core.SyncTargets.LocalLAN.createPairingProof(
          core.SyncTargets.Firestore.getSyncCode()
        ).catch(() => {})
      }
      return core?.SyncManager?.getDevicePairingLink?.() || ''
    })
    assert.ok(pairingLink.includes('#sync?'), 'Expected #sync? pairing link')
    assert.ok(pairingLink.includes('lan='), 'Expected lan= URL in pairing link')
    assert.ok(!pairingLink.includes('fs=1'), 'LAN-only pairing link must not enable Firestore workshop sync')

    await ownerPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(ownerPage)

    // ------------------------------------------------------------------
    // 2. DEVICE 2 (RECEPTIONIST) & DEVICE 3 (MECHANIC): Pair over LAN ONLY
    // ------------------------------------------------------------------
    await watchBeat(
      'Devices 2 & 3 (Receptionist Claire & Mechanic Dave): Pairing both staff devices to Bike Shop Owner over Local LAN...'
    )
    const { context: receptionCtx, page: receptionPage } = await createEmulatorPage(browser)
    await onboardRole(receptionPage, server.baseUrl, 'receptionist', 'Claire')
    await receptionPage.goto(pairingLink, { waitUntil: 'domcontentloaded' })
    await receptionPage.waitForSelector('[data-testid="sync-feedback-banner"]')
    await receptionPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(receptionPage)

    const { context: mechanicCtx, page: mechanicPage } = await createEmulatorPage(browser)
    await onboardRole(mechanicPage, server.baseUrl, 'mechanic', 'Dave')
    await mechanicPage.goto(pairingLink, { waitUntil: 'domcontentloaded' })
    await mechanicPage.waitForSelector('[data-testid="sync-feedback-banner"]')
    await mechanicPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(mechanicPage)

    // Verify all 3 workshop devices use LAN Sync ONLY (no Firestore workshop_sync) and kept their roles
    const staffCheck = await Promise.all([
      ownerPage.evaluate(() => ({
        role: window.HabitualCore.state.role,
        lan: window.HabitualCore.SyncManager.isTargetEnabled('localLan'),
        fs: window.HabitualCore.SyncManager.isTargetEnabled('firestore'),
        shopId: window.HabitualCore.getActiveShopId()
      })),
      receptionPage.evaluate(() => ({
        role: window.HabitualCore.state.role,
        lan: window.HabitualCore.SyncManager.isTargetEnabled('localLan'),
        fs: window.HabitualCore.SyncManager.isTargetEnabled('firestore'),
        shopId: window.HabitualCore.getActiveShopId(),
        hasBookingPrivKey: Boolean(window.HabitualCore.state.profile?.bookingEncryptionPrivateKeyJwk),
        partCount: (window.HabitualCore.state.parts || []).length
      })),
      mechanicPage.evaluate(() => ({
        role: window.HabitualCore.state.role,
        lan: window.HabitualCore.SyncManager.isTargetEnabled('localLan'),
        fs: window.HabitualCore.SyncManager.isTargetEnabled('firestore'),
        shopId: window.HabitualCore.getActiveShopId(),
        hasChainPart: (window.HabitualCore.state.parts || []).some((p) =>
          String(p.title || '').includes('CN-HG701')
        )
      }))
    ])
    assert.equal(staffCheck[0].role, 'shop')
    assert.equal(staffCheck[0].lan, true)
    assert.equal(staffCheck[0].fs, false)
    assert.equal(staffCheck[1].role, 'shop')
    assert.equal(staffCheck[1].lan, true)
    assert.equal(staffCheck[1].fs, false)
    assert.equal(staffCheck[1].shopId, 'shop_bristol_lan_cycles')
    assert.equal(staffCheck[1].hasBookingPrivKey, true, 'Receptionist device must receive booking decryption key over LAN')
    assert.ok(staffCheck[1].partCount >= 3, 'Receptionist device must receive full Parts Catalogue over LAN')
    assert.equal(staffCheck[2].role, 'shop')
    assert.equal(staffCheck[2].lan, true)
    assert.equal(staffCheck[2].fs, false)
    assert.equal(staffCheck[2].shopId, 'shop_bristol_lan_cycles')
    assert.equal(staffCheck[2].hasChainPart, true, 'Mechanic must receive shop-only parts over LAN')

    // ------------------------------------------------------------------
    // 3. DEVICE 4 — CUSTOMER (Firebase ONLY): Books Orbea Avant H40
    // ------------------------------------------------------------------
    await watchBeat(
      'Device 4 (Customer Sam on Firebase): Adds Orbea Avant H40 and books into Bristol LAN Cycles...'
    )
    const { context: customerCtx, page: customerPage } = await createEmulatorPage(browser)
    await onboardRole(customerPage, server.baseUrl, 'customer', 'Sam')

    const custHasLan = await customerPage.evaluate(() =>
      window.HabitualCore.SyncManager.isTargetEnabled('localLan')
    )
    assert.equal(custHasLan, false, 'Customer device must use Firebase only, never LAN Sync')

    await customerPage.click('[data-testid="btn-add-bike"]')
    await customerPage.fill('#bike-form-make', 'Orbea')
    await customerPage.fill('#bike-form-model', 'Avant H40')
    await customerPage.click('[data-testid="btn-save-bike"]')
    await customerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="bikes-list-section"]')?.textContent || '').includes(
        'Orbea Avant H40'
      )
    )

    await selectCustomerShopFromHome(customerPage, server.baseUrl, 'shop_bristol_lan_cycles')
    await customerPage.click('[data-action="new-job-for-bike"]')
    await customerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="new-job-part-results"]')?.textContent || '').includes(
        'Full Safety & Gear Service'
      )
    )
    const custPartPickerText = await customerPage.textContent('[data-testid="new-job-part-results"]')
    assert.ok(
      !custPartPickerText.includes('CN-HG701') && !custPartPickerText.includes('Ultegra'),
      'Customer menu must NOT show shop-only parts'
    )

    await customerPage.click('[data-action="stage-new-job-part"]')
    await customerPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-04 09:00')
    await customerPage.fill('#new-job-notes', 'Rear gears jumping in middle cogs on hills')
    await customerPage.click('[data-testid="btn-save-new-job"]')

    await customerPage.waitForFunction(
      () => {
        const badge = document.querySelector('[data-testid="booking-delivery-badge"]')
        return badge && badge.textContent.includes('Sent to Bristol LAN Cycles')
      },
      { timeout: 15000 }
    )
    assert.equal(
      await customerPage.locator('[data-action="share-job"]').count(),
      0,
      'Pre-shared customer booking should not show redundant Share button'
    )

    await customerPage.click('a[href^="/job/"]')
    await customerPage.waitForSelector('#chat-msg-input')
    await waitForStatus(customerPage, 'Booked')

    // ------------------------------------------------------------------
    // 4. RECEPTIONIST (LAN + Firebase): Receives booking, accepts, chats
    //    with Customer, and checks bike into the workshop (`Booked -> ToDo`)
    // ------------------------------------------------------------------
    await watchBeat(
      'Stage 1 (Booked -> Accepted): Receptionist Claire receives booking, confirms 09:30 drop-off, and chats with Sam...'
    )
    await clickStatusNav(receptionPage, 'PendingApproval')
    await receptionPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="pending-bookings-panel"]')?.textContent || '').includes(
          'Orbea Avant H40'
        ) ||
        (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Orbea Avant H40'
        ),
      { timeout: 15000 }
    )
    // Bike Shop Owner also sees the booking live!
    await clickStatusNav(ownerPage, 'PendingApproval')
    await ownerPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Orbea Avant H40'
        ),
      { timeout: 15000 }
    )

    // Receptionist opens the job, accepts with confirmed drop-off time, and chats with Customer
    await receptionPage.click('.job-card a[href^="/job/"]')
    await openJobMore(receptionPage)
    await receptionPage.waitForSelector('[data-testid="btn-accept-job"]')
    await waitForStatus(receptionPage, 'Booked')
    await receptionPage.fill('[data-testid="shop-confirmed-dropoff-time"]', '2026-12-04 09:30')
    await receptionPage.click('[data-testid="btn-accept-job"]')

    // Once accepted, Accept/Reject controls disappear immediately on Receptionist AND Pending Approval disappears on Bike Shop Owner!
    assert.equal(
      await receptionPage.locator('[data-testid="shop-booking-decision-panel"]').count(),
      0,
      'Receptionist must not see Accept/Reject controls after accepting the job'
    )
    await ownerPage.waitForFunction(
      () => document.querySelectorAll('[data-testid="pending-bookings-panel"]').length === 0,
      { timeout: 15000 }
    )

    await customerPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="booking-status-label"]')?.textContent || '').includes(
          'Accepted'
        ) &&
        (
          document.querySelector('[data-testid="shop-confirmed-dropoff-display"]')?.textContent || ''
        ).includes('2026-12-04 09:30'),
      { timeout: 15000 }
    )

    await sendAndWaitForChat(
      receptionPage,
      customerPage,
      'Hi Sam, Claire at reception — confirmed for 09:30! Bring the Orbea straight to the front desk.'
    )
    await sendAndWaitForChat(
      customerPage,
      receptionPage,
      'Great, thanks Claire! Dropping it off now.'
    )

    // Bike arrives at reception -> Receptionist checks it in (`Booked -> ToDo`)
    await watchBeat(
      'Stage 2 (ToDo): Receptionist Claire checks the bike in -> appears live in Mechanic Dave To-Do list over LAN!'
    )
    await selectJobDetailStatus(receptionPage, 'ToDo')
    await waitForStatus(receptionPage, 'ToDo')
    await waitForStatus(customerPage, 'ToDo')

    // ------------------------------------------------------------------
    // 5. MECHANIC (LAN + Firebase): Sees ToDo job arrive live over LAN,
    //    adds LAN-synced shop parts, asks Customer about quote, Customer
    //    approves, Mechanic completes repair (`Ready`)
    // ------------------------------------------------------------------
    await clickStatusNav(mechanicPage, 'ToDo')
    await mechanicPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Orbea Avant H40'
        ),
      { timeout: 15000 }
    )
    await mechanicPage.click('.job-card a[href^="/job/"]')
    await mechanicPage.waitForSelector('#chat-msg-input')
    await waitForStatus(mechanicPage, 'ToDo')
    assert.equal(
      await mechanicPage.locator('[data-testid="shop-booking-decision-panel"]').count(),
      0,
      'Mechanic must not see Accept/Reject controls on an accepted job'
    )
    assert.equal(
      await mechanicPage.locator('[data-testid="completed-invoice-callout"]').count(),
      0,
      'Completed invoice callout must not appear before the job is Ready/Collected'
    )
    // Mechanic sees Claire & Sam's earlier chat messages
    await mechanicPage.waitForFunction(
      () =>
        (document.querySelector('#job-chat-messages')?.textContent || '').includes(
          'Dropping it off now'
        ),
      { timeout: 15000 }
    )

    await watchBeat(
      'Stage 3 (AwaitingParts -> AwaitingCustomer): Mechanic Dave adds Shimano chain & Ultegra cassette from LAN catalogue and asks Sam...'
    )
    await selectJobDetailStatus(mechanicPage, 'AwaitingParts')
    await waitForStatus(mechanicPage, 'AwaitingParts')
    await waitForStatus(customerPage, 'AwaitingParts')
    await waitForStatus(receptionPage, 'AwaitingParts')

    // Mechanic adds both shop-only parts from the LAN-synced catalogue via detail quick-add picker
    await mechanicPage.fill('#detail-part-search', 'CN-HG701')
    await mechanicPage.waitForFunction(() =>
      (document.querySelector('[data-testid="detail-part-results"]')?.textContent || '').includes(
        'Shimano CN-HG701 11-Speed Chain'
      )
    )
    await mechanicPage.click('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    await mechanicPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
        '90.00'
      )
    )

    await mechanicPage.fill('#detail-part-search', 'Ultegra')
    await mechanicPage.waitForFunction(() =>
      (document.querySelector('[data-testid="detail-part-results"]')?.textContent || '').includes(
        'Shimano Ultegra 11-34T Cassette'
      )
    )
    await mechanicPage.click('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    await mechanicPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
        '169.00'
      )
    )

    // Move to AwaitingCustomer and ask Customer about the added parts & updated £169.00 total
    await selectJobDetailStatus(mechanicPage, 'AwaitingCustomer')
    await waitForStatus(mechanicPage, 'AwaitingCustomer')
    await waitForStatus(customerPage, 'AwaitingCustomer')
    await waitForStatus(receptionPage, 'AwaitingCustomer')
    await customerPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
          '169.00'
        ),
      { timeout: 15000 }
    )

    await sendAndWaitForChat(
      mechanicPage,
      [customerPage, receptionPage],
      'Hi Sam, Dave in the workshop — your chain and cassette are worn out. Added a Shimano 11-speed chain & Ultegra cassette bringing the total to £169.00. OK to fit?'
    )
    await sendAndWaitForChat(
      customerPage,
      [mechanicPage, receptionPage],
      'Hi Dave, yes £169.00 is great — please go ahead and fit both!'
    )

    await watchBeat(
      'Stage 4 (Ready): Mechanic Dave fits the parts, indexes the gears, and marks the bike Ready...'
    )
    await selectJobDetailStatus(mechanicPage, 'Ready')
    await waitForStatus(mechanicPage, 'Ready')
    await waitForStatus(customerPage, 'Ready')
    await waitForStatus(receptionPage, 'Ready')
    // Once Ready (completed), prominent Invoice callout appears for Customer, Receptionist & Mechanic
    for (const p of [customerPage, receptionPage, mechanicPage]) {
      await p.waitForSelector('[data-testid="completed-invoice-callout"]')
      await p.waitForSelector('[data-testid="btn-prominent-invoice"]')
    }

    await sendAndWaitForChat(
      mechanicPage,
      [customerPage, receptionPage],
      'All fitted and shifting smoothly — passing your Orbea back to reception for collection!'
    )

    // ------------------------------------------------------------------
    // 6. RECEPTIONIST HANDOVER (`Ready -> Collected`) & OWNER AUDIT
    // ------------------------------------------------------------------
    await watchBeat(
      'Stage 5 (Collected): Receptionist Claire messages Sam and marks the bike Collected; Owner Morgan inspects full LAN audit...'
    )
    await sendAndWaitForChat(
      receptionPage,
      [customerPage, mechanicPage],
      'Hi Sam, your Orbea is ready at the front desk whenever you want to collect!'
    )
    await sendAndWaitForChat(
      customerPage,
      [receptionPage, mechanicPage],
      'Amazing, on my way to collect now!'
    )

    await selectJobDetailStatus(receptionPage, 'Collected')
    await waitForStatus(receptionPage, 'Collected')
    await waitForStatus(customerPage, 'Collected')
    await waitForStatus(mechanicPage, 'Collected')

    // Bike Shop Owner sees Collected job on /jobs, opens job, and verifies no Accept panel + prominent Invoice callout
    await ownerPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="nav-status-collected"]')?.getAttribute('title') || '').includes(
          'Collected (1)'
        ),
      { timeout: 15000 }
    )
    await clickStatusNav(ownerPage, 'Collected')
    await ownerPage.waitForSelector('.job-card')
    await ownerPage.click('.job-card')
    await ownerPage.waitForSelector('#chat-msg-input')
    await waitForStatus(ownerPage, 'Collected')
    assert.equal(
      await ownerPage.locator('[data-testid="shop-booking-decision-panel"]').count(),
      0,
      'Bike Shop Owner must not see Accept/Reject controls once Receptionist accepted the job'
    )
    await ownerPage.waitForSelector('[data-testid="completed-invoice-callout"]')
    await ownerPage.waitForSelector('[data-testid="btn-prominent-invoice"]')
    await ownerPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
          '169.00'
        ) &&
        (document.querySelector('#job-chat-messages')?.textContent || '').includes(
          'on my way to collect now'
        ),
      { timeout: 15000 }
    )

    // Verify customer edit-lock is active on accepted job while chat stayed open
    // (at Collected the job auto-signs-off, so the sign-off banner replaces the lock notice)
    const customerLockAudit = await customerPage.evaluate(() => ({
      hasLockNotice: Boolean(
        document.querySelector('[data-testid="customer-job-locked-notice"]') ||
          document.querySelector('[data-testid="job-signoff-banner"]')
      ),
      hasPartsEditor: Boolean(document.querySelector('[data-testid="job-parts-labour-editor"]')),
      hasLogEditor: Boolean(document.querySelector('[data-testid="workshop-log-editor"]')),
      allStatusDisabled: Array.from(document.querySelectorAll('[data-status-step]')).every(
        (b) => b.disabled
      )
    }))
    assert.equal(customerLockAudit.hasLockNotice, true, 'Customer must see accepted edit-lock notice')
    assert.equal(customerLockAudit.hasPartsEditor, false, 'Customer must not see parts editor')
    assert.equal(customerLockAudit.hasLogEditor, false, 'Customer must not see workshop log editor')
    assert.equal(customerLockAudit.allStatusDisabled, true, 'Customer status buttons must all be disabled')

    // Marking Collected automatically signed the completed repair off -> verified sign-off syncs over LAN (Owner & Mechanic) + Firebase (Customer)
    for (const [label, page] of [
      ['Receptionist', receptionPage],
      ['Customer', customerPage],
      ['Bike Shop Owner', ownerPage],
      ['Mechanic', mechanicPage]
    ]) {
      await page.waitForFunction(
        () =>
          document
            .querySelector('[data-testid="job-signoff-verify-badge"]')
            ?.getAttribute('data-verified') === 'true',
        { timeout: 20000 }
      )
      const hasSignedBikeHist = await page.evaluate(() =>
        (window.HabitualCore.state.bikes || []).some((b) =>
          (b.history || []).some((h) => h.signedOff && h.shop === 'Bristol LAN Cycles')
        )
      )
      assert.equal(
        hasSignedBikeHist,
        true,
        `${label} must have the verified signed-off service permanently stamped in bike.history[]`
      )
    }

    // ------------------------------------------------------------------
    // 7. VERIFY ALL 4 DEVICES' LIFECYCLE, CHAT BUBBLES & FREEWHEEL SOUND
    // ------------------------------------------------------------------
    const expectedSteps = ['Booked', 'ToDo', 'AwaitingParts', 'AwaitingCustomer', 'Ready', 'Collected']
    for (const [label, page, expectOwnBubble] of [
      ['Bike Shop Owner', ownerPage, false],
      ['Receptionist', receptionPage, true],
      ['Mechanic', mechanicPage, true],
      ['Customer', customerPage, true]
    ]) {
      const state = await page.evaluate(() => {
        const steps = ['Booked', 'ToDo', 'AwaitingParts', 'AwaitingCustomer', 'Ready', 'Collected']
        return {
          current: document.querySelector('[data-testid="job-current-status"]')?.textContent?.trim(),
          total: document.querySelector('[data-testid="job-overall-total"]')?.textContent?.trim(),
          completedSteps: steps.filter((s) =>
            Boolean(document.querySelector(`[data-status-step="${s}"].completed`))
          ),
          freewheelPlays: window.__BIKEFIX_FREEWHEEL_PLAYS__ || 0,
          bubbles: Array.from(document.querySelectorAll('#job-chat-messages .chat-msg-item')).map(
            (el) => {
              const rect = el.getBoundingClientRect()
              return {
                text: el.querySelector('.chat-msg-text')?.textContent || '',
                side: el.getAttribute('data-chat-side'),
                left: Math.round(rect.left),
                right: Math.round(rect.right)
              }
            }
          )
        }
      })

      assert.equal(state.current, 'Collected', `${label} must show final status Collected`)
      assert.ok(state.total.includes('169.00'), `${label} must show updated £169.00 total (got ${state.total})`)
      assert.deepEqual(
        state.completedSteps,
        expectedSteps,
        `${label} must record every lifecycle step`
      )
      assert.equal(state.bubbles.length, 8, `${label} must display all 8 chat messages`)
      assert.ok(
        state.freewheelPlays >= 1,
        `${label} must trigger bicycle freewheel alert for incoming activity`
      )
      if (expectOwnBubble) {
        const selfBubble = state.bubbles.find((b) => b.side === 'self')
        const otherBubble = state.bubbles.find((b) => b.side === 'other')
        assert.ok(selfBubble && otherBubble, `${label} must have both self and other chat bubbles`)
        assert.ok(
          selfBubble.left > otherBubble.left && selfBubble.right > otherBubble.right,
          `${label} own bubble (${selfBubble.left}-${selfBubble.right}) must sit right of other bubble (${otherBubble.left}-${otherBubble.right})`
        )
      }
    }

    // ------------------------------------------------------------------
    // 8. HYBRID ARCHITECTURE & ZERO-KNOWLEDGE ENCRYPTION AUDITS
    // ------------------------------------------------------------------
    await new Promise((r) => setTimeout(r, 400))

    // (a) Zero workshop_sync documents in Firebase — staff synced 100% over Local LAN!
    const workshopSyncDocs = await fetchCollectionDocs('workshop_sync')
    assert.equal(
      workshopSyncDocs.length,
      0,
      `Expected 0 Firestore workshop_sync docs (internal staff must sync over LAN only, found ${workshopSyncDocs.length})`
    )

    // (b) Local LAN storage file stores ONLY ENC: ciphertext across all 4 sharded buckets
    const lanDiskRaw = fs.readFileSync(dataFile, 'utf8')
    const lanDiskParsed = JSON.parse(lanDiskRaw)
    const lanChannel = lanDiskParsed[syncCode]
    assert.ok(lanChannel, `Expected LAN channel ${syncCode} in ${dataFile}`)
    for (const bucketName of ['jobs', 'bikes', 'parts', 'pages']) {
      assert.ok(
        lanChannel.buckets?.[bucketName]?.ciphertext?.startsWith('ENC:'),
        `LAN bucket "${bucketName}" must store ENC: ciphertext`
      )
    }
    for (const secret of [
      'Orbea',
      'Avant H40',
      'CN-HG701',
      'Ultegra',
      '16.50',
      '41.00',
      '169.00',
      'Claire at reception',
      'Dave in the workshop'
    ]) {
      assert.ok(!lanDiskRaw.includes(secret), `LAN disk file must NEVER leak plaintext "${secret}"`)
    }

    // (c) Firebase shared_jobs & job_chats store ONLY ENC: ciphertext signed by 3 distinct keys
    const docId = await customerPage.evaluate(
      () => window.HabitualCore.state.habits.find((j) => j.name === 'Orbea Avant H40')?.sharing?.docId
    )
    assert.ok(docId, 'Expected shared_jobs docId on Customer job')
    const finalShareDoc = await waitForEmulatorDoc('shared_jobs', docId)
    const finalChatDocs = await fetchCollectionDocs(`job_chats/${docId}/messages`)
    assert.ok(
      finalChatDocs.length >= 7,
      `Expected at least 7 encrypted chat docs in Firestore (got ${finalChatDocs.length})`
    )
    const distinctChatSigners = new Set(
      finalChatDocs
        .map((d) => d?.fields?.writerPublicKey?.stringValue || '')
        .filter(Boolean)
    )
    assert.equal(
      distinctChatSigners.size,
      3,
      `Expected 3 distinct ECDSA signers in job_chats (Receptionist, Mechanic, Customer; got ${distinctChatSigners.size})`
    )
    const firebaseRaw = JSON.stringify(finalShareDoc) + JSON.stringify(finalChatDocs)
    for (const secret of [
      'Orbea',
      'Avant H40',
      'CN-HG701',
      'Ultegra',
      '169.00',
      'Claire at reception',
      'Dave in the workshop',
      'on my way to collect'
    ]) {
      assert.ok(
        !firebaseRaw.includes(secret),
        `Firestore shared_jobs/job_chats must NEVER store plaintext "${secret}"`
      )
    }

    console.log(
      'PASS: e2e-job-lifecycle-lan-emulator (4 Devices: Owner + Receptionist + Mechanic over Local LAN & Customer over Firebase — Booked -> ToDo -> AwaitingParts -> AwaitingCustomer -> Ready -> Collected, 8 E2EE chat messages from 3 ECDSA keys, zero workshop_sync in cloud!)'
    )
    await pauseIfWatching()
    await ownerCtx.close()
    await receptionCtx.close()
    await mechanicCtx.close()
    await customerCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
    await new Promise((r) => lanServer.server.close(r))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

run().catch((err) => {
  console.error('FAILED e2e-job-lifecycle-lan-emulator:', err)
  process.exit(1)
})
