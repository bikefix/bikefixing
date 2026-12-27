/**
 * End-to-End Front-Desk Walk-In QR Check-In -> Shop Fill-Out -> Mechanic Fix -> Chat -> Paid Invoice -> Collection Test
 * (Playwright + Real jsQR Pixel Decode + Local Firestore & Cloud Functions Emulators):
 *
 * Exercises the complete journey of a walk-in customer off the street who has NEVER used Bikefix before:
 *   1. Bike Shop Owner sets up "Camden Desk Cycles" (billing info + parts catalogue + public storefront),
 *      pairs a Mechanic tablet via Cloud Sync, and opens "Desk QR" at the front counter.
 *   2. Captures the rendered Front-Desk SVG QR code AND the printable Counter Sign placard,
 *      decodes the QR code byte-for-byte with jsQR to obtain `/shop/camden-desk-cycles/checkin`.
 *   3. Brand-new Walk-In Customer (empty browser, zero role, never used app before) navigates straight
 *      to the jsQR-decoded URL -> NO role onboarding friction -> enters ONLY Name, Phone, Email &
 *      brief note (leaving Bike Make/Model blank) -> clicks "Check In & Claim Repair Ticket" ->
 *      lands immediately on her live claimed `/jobs/:id` ticket!
 *   4. Shop Front Desk receives the walk-in check-in LIVE (freewheel alert + Walk-In badge + auto-added
 *      to `/customers`, bypassing Pending Approval), opens the job where "Fill Out Walk-In Job Details"
 *      is auto-expanded, fills in Brompton C Line Explore + Frame # BRM-88412 + detailed notes +
 *      initial service (£45), and checks it into `ToDo`.
 *   5. Walk-In Customer's phone updates LIVE with "Brompton C Line Explore" and `ToDo`.
 *   6. Mechanic tablet sees "Brompton C Line Explore" arrive in To-Do, adds "Brompton Gear Cable Kit"
 *      (£30 -> £75.00 total), moves `ToDo -> AwaitingParts -> AwaitingCustomer`, and chats Maya to
 *      confirm the extra £30. Maya approves live in chat; Mechanic finishes and marks `Ready`.
 *   7. Prominent "Job Completed — Invoice Ready" callout appears on both sides. Front Desk opens
 *      `/jobs/:id/invoice`, marks the invoice PAID (Card, £75.00), and marks the job `Collected`.
 *   8. Maya sees `Collected` + "Job Completed — Invoice Paid", views her read-only PAID invoice,
 *      and checks `My Bikes` (`/jobs`) to verify "Brompton C Line Explore" (BRM-88412) is saved
 *      permanently in her bike garage with its completed repair history.
 *   9. Zero-knowledge encryption audit verifies ZERO plaintext customer PII, bike details, frame
 *      number, or chat text exist anywhere in Firestore (`shop_bookings`, `shared_jobs`, `job_chats`).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import jsQR from 'jsqr'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc,
  pauseIfWatching,
  watchBeat,
  selectJobDetailStatus,
  waitForActiveRole,
  clickContextMenuItem,
  clickStatusNav
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()
const EMULATOR_BASE =
  'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents'

function decodeSvgQr(svgMarkup) {
  const vbMatch = String(svgMarkup || '').match(/viewBox="0 0 (\d+) (\d+)"/)
  assert.ok(vbMatch, 'Expected integer viewBox on rendered QR SVG')
  const total = Number(vbMatch[1])
  const dMatch = String(svgMarkup || '').match(/<path[^>]*d="([^"]+)"/)
  assert.ok(dMatch, 'Expected <path d="..."> inside rendered QR SVG')
  const d = dMatch[1]
  const scale = 4
  const imgSize = total * scale
  const rgba = new Uint8ClampedArray(imgSize * imgSize * 4)
  rgba.fill(255)
  const re = /M(\d+),(\d+)h(\d+)v1/g
  let m
  while ((m = re.exec(d)) !== null) {
    const x0 = Number(m[1])
    const y0 = Number(m[2])
    const run = Number(m[3])
    for (let dx = 0; dx < run; dx++) {
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const px = (x0 + dx) * scale + sx
          const py = y0 * scale + sy
          const idx = (py * imgSize + px) * 4
          rgba[idx] = 0
          rgba[idx + 1] = 0
          rgba[idx + 2] = 0
          rgba[idx + 3] = 255
        }
      }
    }
  }
  const res = jsQR(rgba, imgSize, imgSize)
  assert.ok(res && res.data, 'Expected jsQR to decode the rendered Desk Check-In QR SVG')
  return res.data
}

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
  const server = await startPreviewServer()
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. FRONT DESK (Bike Shop Owner): Setup shop, parts, sync & Desk QR
    // ------------------------------------------------------------------
    await watchBeat(
      'Step 1 (Shop Desk): Setting up Camden Desk Cycles, parts catalogue, Mechanic pairing & Front-Desk Walk-In QR...'
    )
    const { context: deskCtx, page: deskPage } = await createEmulatorPage(browser)
    await deskPage.addInitScript(() => {
      window.print = () => {}
    })
    await deskPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await deskPage.waitForSelector('#onboarding-display-name')
    await deskPage.fill('#onboarding-display-name', 'Alex')
    await deskPage.click('#btn-choose-shop')
    await deskPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await deskPage.fill('#onboarding-shop-name', 'Camden Desk Cycles')
    await deskPage.fill('#onboarding-owner-name', 'Alex')
    await deskPage.fill('#onboarding-shop-phone', '+44 20 7946 0888')
    await deskPage.fill('#onboarding-shop-hours', 'Mon-Sat 08:30-18:00')
    await deskPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await deskPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(deskPage)

    // Add 1 Customer Menu service + 1 shop-only part
    await clickContextMenuItem(deskPage, 'parts')
    await deskPage.fill('#cat-part-title', 'Full Workshop Service')
    await deskPage.fill('#cat-part-category', 'Servicing')
    await deskPage.fill('#cat-part-make', 'Workshop')
    await deskPage.fill('#cat-part-item-price', '5')
    await deskPage.fill('#cat-part-labour-price', '40')
    await deskPage.check('[data-testid="cat-part-customer-selectable"]')
    await deskPage.click('[data-testid="btn-save-catalogue-part"]')
    await deskPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Full Workshop Service'
      )
    )

    const custMenuCb = deskPage.locator('[data-testid="cat-part-customer-selectable"]')
    if (await custMenuCb.isChecked()) await custMenuCb.uncheck()
    await deskPage.fill('#cat-part-title', 'Brompton Gear Cable Kit')
    await deskPage.fill('#cat-part-category', 'Cables')
    await deskPage.fill('#cat-part-make', 'Brompton')
    await deskPage.fill('#cat-part-item-price', '18')
    await deskPage.fill('#cat-part-labour-price', '12')
    await deskPage.click('[data-testid="btn-save-catalogue-part"]')
    await deskPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Brompton Gear Cable Kit'
      )
    )

    // Publish public storefront (including public ECDH bookingEncryptionPublicKey)
    await deskPage.click('[data-testid="btn-banner-publish-public"]')
    await waitForEmulatorDoc(
      'shop_public',
      'shop_camden_desk_cycles',
      (json) =>
        Boolean(
          json?.fields?.signature?.stringValue &&
            json?.fields?.bookingEncryptionPublicKey?.stringValue
        )
    )
    await deskPage.click('#btn-close-parts-catalogue')

    // Enable encrypted workshop sync & pair Mechanic tablet
    const syncCode = 'DSK' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'camden-desk-walkin-passphrase-2026'
    await deskPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await deskPage.waitForSelector('[data-testid="input-sync-passphrase"]')
    await deskPage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await deskPage.click('[data-testid="btn-save-passphrase"]')
    await deskPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkShare = deskPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await deskPage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await deskPage.click('[data-testid="btn-save-firestore-code"]')
    await deskPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      syncCode
    )
    const pairingLink = await deskPage.evaluate(
      () => window.HabitualCore?.SyncManager?.getDevicePairingLink?.() || ''
    )
    assert.ok(pairingLink.includes('#sync?'), 'Expected pairing link for Mechanic tablet')

    const { context: mechCtx, page: mechPage } = await createEmulatorPage(browser)
    await onboardRole(mechPage, server.baseUrl, 'mechanic', 'Dave')
    await mechPage.goto(pairingLink, { waitUntil: 'domcontentloaded' })
    await mechPage.waitForSelector('[data-testid="sync-feedback-banner"]')
    await mechPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(mechPage)

    // Front Desk returns to /jobs, opens "Desk QR" from the role selection page (leaving it OPEN!), prints placard & decodes unique QR pixels via jsQR
    await deskPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await clickContextMenuItem(deskPage, 'role')
    await deskPage.waitForSelector('[data-testid="btn-desk-checkin-qr"]')
    await deskPage.click('[data-testid="btn-desk-checkin-qr"]')
    await deskPage.waitForSelector('[data-testid="desk-checkin-qr-modal"]')
    await deskPage.waitForSelector('[data-testid="desk-checkin-qr-svg"] svg')

    const deskQrSvg = await deskPage.innerHTML('[data-testid="desk-checkin-qr-svg"]')
    const expectedDeskUrl = await deskPage.inputValue('[data-testid="desk-checkin-url"]')
    const ticketCode1 = (await deskPage.textContent('[data-testid="desk-checkin-code"]')).trim()
    const decodedDeskUrl = decodeSvgQr(deskQrSvg)
    assert.equal(decodedDeskUrl, expectedDeskUrl, 'Desk QR SVG must decode to exact unique check-in URL')
    assert.ok(
      decodedDeskUrl.includes('/shop/camden-desk-cycles/checkin?t=dsk_'),
      `Expected unique tokenized desk check-in URL, got: ${decodedDeskUrl}`
    )

    // Verify Print QR renders the exact same unique QR code
    await deskPage.click('[data-testid="btn-print-desk-qr"]')
    await deskPage.waitForSelector('[data-testid="desk-checkin-print-placard"]')
    const placardSvg = await deskPage.innerHTML('.desk-checkin-placard-qr')
    assert.equal(decodeSvgQr(placardSvg), expectedDeskUrl, 'Printed ticket QR must decode identically')
    await deskPage.click('#btn-desk-placard-close')

    // ------------------------------------------------------------------
    // 2. WALK-IN CUSTOMER OFF THE STREET SCANS UNIQUE DESK QR ->
    //    INSTANT CLAIM + FRONT DESK COMPUTER AUTO-OPENS THAT EXACT JOB!
    // ------------------------------------------------------------------
    await watchBeat(
      `Step 2 (Walk-In Scan ${ticketCode1}): Maya walks in off the street and scans the unique Desk QR -> ticket immediately pops open on the front desk computer!`
    )
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    const scanUrlWithEmu = decodedDeskUrl.includes('?')
      ? `${decodedDeskUrl}&emulator=1`
      : `${decodedDeskUrl}?emulator=1`
    await custPage.goto(scanUrlWithEmu, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="walkin-checkin-view"]')

    // Must NOT show role-onboarding gate!
    assert.equal(
      await custPage.locator('[data-testid="role-onboarding"]').count(),
      0,
      'Walk-in Desk QR must skip role onboarding completely'
    )
    await custPage.waitForSelector('[data-testid="walkin-shop-verified"]')
    // Ticket is IMMEDIATELY claimed on scan BEFORE customer even types anything!
    await custPage.waitForSelector('[data-testid="walkin-ticket-claimed-banner"]', { timeout: 15000 })

    // Front Desk computer (which still had Desk QR modal open!) IMMEDIATELY closes modal
    // and auto-opens THAT EXACT claimed job with the Fill Out form ready!
    await deskPage.waitForFunction(() => window.location.pathname.startsWith('/jobs/'), {
      timeout: 15000
    })
    await deskPage.waitForSelector('[data-testid="detail-edit-job-form"]')
    const deskBadgeCode = (
      await deskPage.textContent('[data-testid="walkin-ticket-code-badge"]')
    ).trim()
    assert.equal(
      deskBadgeCode,
      ticketCode1,
      `Front desk must auto-open the exact claimed ticket ${ticketCode1} (got ${deskBadgeCode})`
    )
    assert.equal(
      await deskPage.locator('[data-testid="shop-booking-decision-panel"]').count(),
      0,
      'Walk-in check-in must not show Accept/Reject controls'
    )

    // Customer adds her contact details on her phone & opens her live ticket
    await custPage.fill('[data-testid="checkin-customer-name"]', 'Maya Patel')
    await custPage.fill('[data-testid="checkin-customer-phone"]', '+44 7700 900777')
    await custPage.fill('[data-testid="checkin-customer-email"]', 'maya@example.com')
    await custPage.fill('[data-testid="checkin-notes"]', 'Rear gears not shifting cleanly')
    await custPage.click('[data-testid="btn-submit-checkin"]')

    await custPage.waitForFunction(() => window.location.pathname.startsWith('/jobs/'), {
      timeout: 15000
    })
    await custPage.waitForSelector('#chat-msg-input')
    await waitForStatus(custPage, 'Booked')

    const custInit = await custPage.evaluate(() => ({
      role: window.HabitualCore.state.role,
      displayName: window.HabitualCore.state.profile?.displayName,
      hasPrintTag: Boolean(
        document.querySelector('[data-testid="nav-menu-print-tag"], [data-testid="btn-print-tag"]')
      ),
      hasPartsEditor: Boolean(document.querySelector('[data-testid="job-parts-labour-editor"]')),
      hasLockedNotice: Boolean(document.querySelector('[data-testid="customer-job-locked-notice"]')),
      hasWorkshopLogEditor: Boolean(document.querySelector('[data-testid="workshop-log-editor"]')),
      hasSignOffPanel: Boolean(document.querySelector('[data-testid="shop-signoff-panel"]')),
      allStatusDisabled: Array.from(document.querySelectorAll('[data-status-step]')).every(
        (btn) => btn.disabled
      )
    }))
    assert.equal(custInit.role, 'customer', 'Check-in must auto-configure Customer role')
    assert.equal(custInit.displayName, 'Maya Patel', 'Check-in must store customer displayName')
    assert.equal(custInit.hasPrintTag, false, 'Customer view must hide Print Tag')
    assert.equal(custInit.hasPartsEditor, false, 'Claimed walk-in ticket must hide workshop parts editor for customer')
    assert.equal(custInit.hasLockedNotice, true, 'Accepted walk-in ticket must show customer edit-lock notice')
    assert.equal(custInit.hasWorkshopLogEditor, false, 'Accepted walk-in ticket must hide workshop log editor for customer')
    assert.equal(custInit.hasSignOffPanel, false, 'Customer must never see Bike Shop Sign-Off panel')
    assert.equal(custInit.allStatusDisabled, true, 'Customer must not be able to edit job status once accepted')

    // Wait for Maya's name/phone to sync live into Front Desk's open form
    await deskPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="detail-edit-customer-name"]')?.value || '') ===
        'Maya Patel',
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 3. FRONT DESK FILLS OUT BIKE + NOTES WITH ZERO PARTS ->
    //    AUTOMATICALLY MOVES TO MECHANIC TO-DO QUEUE!
    // ------------------------------------------------------------------
    await watchBeat(
      'Step 3 (Front Desk Fill-Out, 0 Parts): Alex fills in Brompton C Line Explore + Frame # with NO parts and clicks Save & Send to To-Do Queue -> lands immediately on Mechanic To-Do!'
    )
    await deskPage.fill('[data-testid="detail-edit-bike-make"]', 'Brompton')
    await deskPage.fill('[data-testid="detail-edit-bike-model"]', 'C Line Explore')
    await deskPage.fill('[data-testid="detail-edit-bike-color"]', '#1e3a8a')
    await deskPage.fill('[data-testid="detail-edit-bike-frame"]', 'BRM-88412')
    await deskPage.fill('[data-testid="detail-edit-max-price"]', '120')
    await deskPage.fill(
      '[data-testid="detail-edit-notes"]',
      '3-speed Sturmey Archer indicator chain & frayed rear gear cable'
    )
    // Intentionally do NOT add any parts yet — clicking Save & Send to To-Do Queue must still put it in To-Do!
    await deskPage.click('[data-testid="btn-save-detail-job-fields"]')

    await waitForStatus(deskPage, 'ToDo')
    await deskPage.waitForFunction(() =>
      (document.querySelector('.job-detail-header h2')?.textContent || '').includes(
        'Brompton C Line Explore'
      )
    )
    const zeroPartsCheck = await deskPage.evaluate(() => {
      const j = window.HabitualCore.state.jobs.find((x) => x.name === 'Brompton C Line Explore')
      return {
        servicesCount: (j?.services || []).length,
        customerCount: (window.HabitualCore.state.customers || []).filter(
          (c) => c.name === 'Maya Patel'
        ).length,
        allCustomers: (window.HabitualCore.state.customers || []).map((c) => ({
          id: c.id,
          name: c.name,
          phone: c.phone,
          email: c.email
        }))
      }
    })
    assert.equal(zeroPartsCheck.servicesCount, 0, 'Job must reach ToDo with zero parts added')
    assert.equal(
      zeroPartsCheck.customerCount,
      1,
      `Maya Patel must be saved to /customers directory (got: ${JSON.stringify(zeroPartsCheck.allCustomers)})`
    )

    // Verify Desk QR has AUTOMATICALLY rotated to a brand-new unique QR for the next walk-in customer!
    const deskJobUrl = deskPage.url()
    await deskPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await clickContextMenuItem(deskPage, 'role')
    await deskPage.waitForSelector('[data-testid="btn-desk-checkin-qr"]')
    await deskPage.click('[data-testid="btn-desk-checkin-qr"]')
    await deskPage.waitForSelector('[data-testid="desk-checkin-qr-svg"] svg')
    const decodedDeskUrlNext = decodeSvgQr(
      await deskPage.innerHTML('[data-testid="desk-checkin-qr-svg"]')
    )
    assert.notEqual(
      decodedDeskUrlNext,
      decodedDeskUrl,
      'Desk QR MUST rotate to a brand-new unique code after a job is claimed'
    )
    await deskPage.click('[data-testid="btn-close-desk-checkin-modal"]')
    await deskPage.goto(deskJobUrl, { waitUntil: 'domcontentloaded' })
    await deskPage.waitForSelector('#chat-msg-input')

    // Maya's phone updates LIVE with her real bike title & ToDo status (even with £0.00 / 0 parts so far)!
    await waitForStatus(custPage, 'ToDo')
    await custPage.waitForFunction(
      () =>
        (document.querySelector('.job-detail-header h2')?.textContent || '').includes(
          'Brompton C Line Explore'
        ),
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 4. MECHANIC RECEIVES 0-PART JOB IN TO-DO, ADDS SERVICE + PARTS & CHATS MAYA
    // ------------------------------------------------------------------
    await watchBeat(
      'Step 4 (Workshop Mechanic): Dave sees the 0-part Brompton C Line Explore in To-Do, adds Service + Brompton Gear Cable Kit (£75 total), chats Maya, and marks Ready...'
    )
    await clickStatusNav(mechPage, 'ToDo')
    await mechPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Brompton C Line Explore'
        ),
      { timeout: 15000 }
    )
    await mechPage.click('.job-card a[href^="/job/"]')
    await mechPage.waitForSelector('#chat-msg-input')
    await waitForStatus(mechPage, 'ToDo')

    await selectJobDetailStatus(mechPage, 'AwaitingParts')
    await waitForStatus(mechPage, 'AwaitingParts')
    await waitForStatus(custPage, 'AwaitingParts')

    await mechPage.fill('#detail-part-search', 'Full Workshop Service')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="detail-part-results"]')?.textContent || '').includes(
        'Full Workshop Service'
      )
    )
    await mechPage.click('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
        '45.00'
      )
    )

    await mechPage.fill('#detail-part-search', 'Brompton Gear Cable Kit')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="detail-part-results"]')?.textContent || '').includes(
        'Brompton Gear Cable Kit'
      )
    )
    await mechPage.click('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
        '75.00'
      )
    )

    await selectJobDetailStatus(mechPage, 'AwaitingCustomer')
    await waitForStatus(mechPage, 'AwaitingCustomer')
    await waitForStatus(custPage, 'AwaitingCustomer')
    await custPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
          '75.00'
        ),
      { timeout: 15000 }
    )

    await sendAndWaitForChat(
      mechPage,
      [custPage, deskPage],
      'Hi Maya, Dave in the workshop — your rear gear cable is snapped. Added a Brompton Gear Cable Kit (£30) bringing the total to £75.00. OK to fit?'
    )
    await sendAndWaitForChat(
      custPage,
      [mechPage, deskPage],
      'Yes please Dave, £75 is totally fine — go ahead!'
    )

    await selectJobDetailStatus(mechPage, 'Ready')
    await waitForStatus(mechPage, 'Ready')
    await waitForStatus(custPage, 'Ready')
    await waitForStatus(deskPage, 'Ready')

    await sendAndWaitForChat(
      mechPage,
      [custPage, deskPage],
      'All fixed and gears shifting crisp — your Brompton is ready to collect at the desk!'
    )

    // ------------------------------------------------------------------
    // 5. PAYMENT, PROMINENT PAID INVOICE, COLLECTION & PERMANENT BIKE HISTORY
    // ------------------------------------------------------------------
    await watchBeat(
      'Step 5 (Invoice & Walk Out Fixed): Prominent Invoice Ready CTA appears, Alex marks Invoice PAID & Collected, and Maya walks out with her fixed Brompton & history!'
    )
    await deskPage.waitForSelector('[data-testid="completed-invoice-callout"]')
    await custPage.waitForSelector('[data-testid="completed-invoice-callout"]')

    // Front Desk clicks prominent Invoice CTA, marks Invoice PAID (Card), returns & marks Collected
    await deskPage.click('[data-testid="btn-prominent-invoice"]')
    await deskPage.waitForSelector('[data-testid="invoice-sheet"]')
    await deskPage.click('[data-testid="btn-toggle-invoice-settings"]')
    await deskPage.fill('[data-testid="inv-number"]', 'INV-WALKIN-2026-01')
    await deskPage.check('[data-testid="inv-paid"]')
    await deskPage.selectOption('[data-testid="inv-payment-method"]', 'Card')
    await deskPage.click('[data-testid="btn-save-invoice"]')
    await deskPage.waitForFunction(() =>
      (document.querySelector('[data-testid="invoice-status-stamp"]')?.textContent || '').includes(
        'PAID'
      )
    )

    // Return to /job/:id and mark Collected (which cryptographically signs off & locks the job)
    await deskPage.click('[data-testid="nav-back-btn"]')
    await deskPage.waitForSelector('[data-testid="btn-status-dropdown"]')
    await selectJobDetailStatus(deskPage, 'Collected')
    await waitForStatus(deskPage, 'Collected')
    await waitForStatus(custPage, 'Collected')

    // Marking Collected automatically signs off & locks the completed job (final invoice total)
    await deskPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="job-signoff-verify-badge"]')
          ?.getAttribute('data-verified') === 'true',
      { timeout: 15000 }
    )
    assert.equal(
      await deskPage.locator('[data-testid="job-parts-labour-editor"]').count(),
      0,
      'Signed-off job must lock parts & labour editing for shop too'
    )

    // Maya receives the cryptographically verified shop sign-off live AND can still chat!
    await custPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="job-signoff-verify-badge"]')
          ?.getAttribute('data-verified') === 'true' &&
        (document.querySelector('[data-testid="job-signoff-banner"]')?.textContent || '').includes(
          'Camden Desk Cycles'
        ),
      { timeout: 15000 }
    )
    await sendAndWaitForChat(
      custPage,
      [deskPage],
      'Thanks Alex, just picked up the Brompton — rides like new!'
    )

    // Capture docId before Maya cleans up the old job card from /jobs later
    const docId = await custPage.evaluate(
      () => window.HabitualCore.state.jobs.find((j) => j.name === 'Brompton C Line Explore')?.sharing?.docId
    )
    assert.ok(docId, 'Expected shared_jobs docId')

    // Maya sees "Job Completed — Invoice Paid" callout & opens her read-only PAID & signed-off invoice!
    await custPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="completed-invoice-callout"]')?.textContent || '').includes(
          'Invoice Paid'
        ),
      { timeout: 15000 }
    )
    await custPage.click('[data-testid="btn-prominent-invoice"]')
    await custPage.waitForSelector('[data-testid="invoice-sheet"]')
    await custPage.waitForFunction(() => {
      const sheet = document.querySelector('[data-testid="invoice-sheet"]')?.textContent || ''
      const stamp = document.querySelector('[data-testid="invoice-status-stamp"]')?.textContent || ''
      const signOffStamp =
        document.querySelector('[data-testid="invoice-signoff-stamp"]')?.textContent || ''
      return (
        sheet.includes('INV-WALKIN-2026-01') &&
        sheet.includes('Brompton C Line Explore') &&
        sheet.includes('75.00') &&
        stamp.includes('PAID') &&
        signOffStamp.includes('Signed Off') &&
        signOffStamp.includes('Camden Desk Cycles')
      )
    })
    assert.equal(
      await custPage.locator('[data-testid="btn-toggle-invoice-settings"]').count(),
      0,
      'Customer invoice must stay read-only'
    )

    // Maya returns to My Bikes (/jobs): confirms Edit is hidden on accepted/signed-off job,
    // expands Brompton History to verify the cryptographically signed-off record,
    // AND deletes the old job card to prove the verified record stays in her bike's history forever!
    await custPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="bikes-list-section"]')
    assert.equal(
      await custPage.locator('[data-testid^="btn-edit-job-"]').count(),
      0,
      'Customer must not see Edit button on accepted/signed-off job card'
    )
    await custPage.waitForFunction(() => {
      const jobs = window.HabitualCore?.state?.jobs || []
      return jobs.some((j) => Boolean(j.signOff && j.signOff.signedAt && j.signOff.signature))
    }, { timeout: 15000 })

    const mayaBikeState = await custPage.evaluate(() => {
      const bike = (window.HabitualCore.state.bikes || []).find(
        (b) => b.make === 'Brompton' && b.model === 'C Line Explore'
      )
      return {
        bikeId: bike?.id || '',
        bikeFound: Boolean(bike),
        frameNumber: bike?.frameNumber || '',
        hasSignedHistory: Boolean(
          (bike?.history || []).some((h) => h.signedOff && h.shop === 'Camden Desk Cycles')
        ),
        jobCount: (window.HabitualCore.state.jobs || []).length,
        freewheelPlays: window.__BIKEFIX_FREEWHEEL_PLAYS__ || 0
      }
    })
    assert.equal(mayaBikeState.bikeFound, true, 'Maya must keep Brompton C Line Explore saved in My Bikes')
    assert.equal(mayaBikeState.frameNumber, 'BRM-88412', 'Maya bike record must include frame number filled in by shop')
    assert.equal(mayaBikeState.hasSignedHistory, true, 'Signed-off job must be permanently stamped into bike.history[]')
    assert.equal(mayaBikeState.jobCount, 1)

    // Open the job card in JobView and delete it from JobView context menu, then verify the signed-off repair STAYS in Brompton's Bike History!
    const jobId = await custPage.evaluate(() => {
      const jobs = window.HabitualCore.state.jobs || []
      return jobs.find((j) => Boolean(j.signOff && j.signOff.signedAt && j.signOff.signature))?.id
    })
    assert.ok(jobId, 'Expected signed-off job ID')
    await custPage.goto(`${server.baseUrl}/job/${encodeURIComponent(jobId)}`, {
      waitUntil: 'domcontentloaded'
    })
    await clickContextMenuItem(custPage, 'delete-job')
    await custPage.waitForSelector('[data-testid="bikes-list-section"]')
    await custPage.waitForFunction(() => (window.HabitualCore.state.jobs || []).length === 0)
    await custPage.click(`[data-action="toggle-bike-history"][data-bike-id="${mayaBikeState.bikeId}"]`)
    await custPage.waitForSelector('[data-testid="bike-history-signoff-badge"]')
    await custPage.waitForSelector('[data-testid="permanent-bike-history-badge"]')
    await custPage.waitForFunction(
      () =>
        document
          .querySelector('[data-signoff-verify-badge^="signoff_"]')
          ?.getAttribute('data-verified') === 'true',
      { timeout: 15000 }
    )

    // Seller Maya exports Brompton's signed bike history file (without seller PII) and hands it to Buyer Sam
    const [historyDownload] = await Promise.all([
      custPage.waitForEvent('download'),
      custPage.click(`[data-testid="btn-export-bike-history-${mayaBikeState.bikeId}"]`)
    ])
    const downloadedPath = await historyDownload.path()
    assert.ok(downloadedPath, 'Expected bike history download file path')
    assert.match(
      historyDownload.suggestedFilename(),
      /^bike-history-brompton-c-line-explore-brm-88412-.*\.json$/
    )
    const exportedHistoryJson = fs.readFileSync(downloadedPath, 'utf8')
    assert.ok(
      !exportedHistoryJson.includes('+44 7700 900777'),
      'Exported bike history must omit seller phone'
    )
    assert.ok(
      !exportedHistoryJson.includes('maya@example.com'),
      'Exported bike history must omit seller email'
    )

    // Brand-new owner ("Sam Buyer", fresh browser context) imports the file on /jobs with ECDSA signature intact
    const { context: buyerCtx, page: buyerPage } = await createEmulatorPage(browser)
    await onboardRole(buyerPage, server.baseUrl, 'customer', 'Sam Buyer')
    await buyerPage.waitForSelector('[data-testid="input-import-bike-history"]', {
      state: 'attached'
    })
    await buyerPage.setInputFiles('[data-testid="input-import-bike-history"]', {
      name: historyDownload.suggestedFilename(),
      mimeType: 'application/json',
      buffer: Buffer.from(exportedHistoryJson, 'utf8')
    })
    await buyerPage.waitForSelector('[data-testid="bike-history-signoff-badge"]')
    await buyerPage.waitForSelector('[data-testid="permanent-bike-history-badge"]')
    await buyerPage.waitForFunction(
      () =>
        document
          .querySelector('[data-signoff-verify-badge^="signoff_"]')
          ?.getAttribute('data-verified') === 'true',
      { timeout: 15000 }
    )
    const buyerBikeState = await buyerPage.evaluate(() => {
      const bike = (window.HabitualCore.state.bikes || [])[0]
      return {
        bikeCount: (window.HabitualCore.state.bikes || []).length,
        make: bike?.make || '',
        model: bike?.model || '',
        frameNumber: bike?.frameNumber || '',
        ownerName: bike?.customer?.name || '',
        signoffShop: (bike?.history || []).find((h) => h.signedOff)?.signOff?.shopName || ''
      }
    })
    assert.equal(buyerBikeState.bikeCount, 1)
    assert.equal(buyerBikeState.make, 'Brompton')
    assert.equal(buyerBikeState.model, 'C Line Explore')
    assert.equal(buyerBikeState.frameNumber, 'BRM-88412')
    assert.equal(buyerBikeState.ownerName, 'Sam Buyer')
    assert.equal(buyerBikeState.signoffShop, 'Camden Desk Cycles')
    await buyerCtx.close()

    // ------------------------------------------------------------------
    // 6. ZERO-KNOWLEDGE ENCRYPTION AUDIT ON FIRESTORE
    // ------------------------------------------------------------------
    await new Promise((r) => setTimeout(r, 300))
    const [shareDoc, chatDocs, bookingDocs] = await Promise.all([
      waitForEmulatorDoc('shared_jobs', docId),
      fetchCollectionDocs(`job_chats/${docId}/messages`),
      fetchCollectionDocs('shop_bookings/shop_camden_desk_cycles/requests')
    ])
    assert.ok(chatDocs.length >= 4, `Expected at least 4 encrypted chat docs (got ${chatDocs.length})`)
    assert.ok(bookingDocs.length >= 1, 'Expected sealed walk-in request doc in shop_bookings')
    const serverRaw = JSON.stringify(shareDoc) + JSON.stringify(chatDocs) + JSON.stringify(bookingDocs)
    for (const secret of [
      'Maya Patel',
      '+44 7700 900777',
      'maya@example.com',
      'Brompton',
      'BRM-88412',
      'Sturmey Archer',
      'Test ridden, 3-speed hub',
      'INV-WALKIN-2026-01',
      '75.00'
    ]) {
      assert.ok(
        !serverRaw.includes(secret),
        `Firestore must NEVER store plaintext "${secret}"`
      )
    }

    console.log(
      'PASS: e2e-walkin-desk-checkin-emulator (Desk QR jsQR decode -> Brand-new walk-in customer claims ticket -> Shop fills out Brompton & frame # -> Mechanic fixes & chats -> Paid Invoice -> Collected -> Permanent customer bike history & zero plaintext!)'
    )
    await pauseIfWatching()
    await deskCtx.close()
    await mechCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-walkin-desk-checkin-emulator:', err)
  process.exit(1)
})
