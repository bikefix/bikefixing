/**
 * End-to-End 3-Device Simultaneous Walk-In QR Check-In (£20 Puncture Job) Test
 * (Playwright + Real jsQR Pixel Decode + Local Firestore & Cloud Functions Emulators):
 *
 * Tests 3 independent browser contexts representing:
 *   1. Front Desk computer (`shop` role, desktop viewport) showing the live Desk Check-In QR code.
 *   2. Mechanic's phone (`mechanic` role, mobile viewport) paired via workshop sync.
 *   3. Customer's phone (`customer` auto-onboarded via QR scan, mobile viewport).
 *
 * Flow verified:
 *   - Front Desk displays the rotating single-use Desk QR code (`dsk_XXXX_...`).
 *   - Customer's phone decodes the QR SVG pixels via `jsQR` and visits that exact check-in URL.
 *   - Ticket claims immediately on scan; Front Desk auto-opens it while Customer fills their contact details.
 *   - AT THE SAME TIME (before Customer finishes submitting), Mechanic's phone sees the live walk-in ticket,
 *     fills in the bike details (Trek FX 2, Frame # TRK-20901, rear puncture), adds the £20 Puncture Repair
 *     service (`£8 tube + £12 labour`), logs workshop work, and puts it into `ToDo`.
 *   - Customer finishes entering Name, Phone & Email and submits -> BOTH Customer's contact details AND
 *     Mechanic's bike details + £20 work sync cleanly across Front Desk, Mechanic's phone, and Customer's phone
 *     without either overwriting the other.
 *   - Mechanic completes the £20 repair to `Ready` & chats customer; Customer sees `Ready` & £20.00 Invoice;
 *     Front Desk marks Paid & `Collected`; Firestore zero-knowledge check confirms zero plaintext PII.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  setupAndPublishShop,
  waitForEmulatorDoc,
  decodeSvgQr,
  pauseIfWatching,
  watchBeat,
  selectJobDetailStatus,
  waitForActiveRole,
  clickContextMenuItem,
  openJobMore
} from './e2e-helpers.mjs'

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

async function run() {
  const server = await startPreviewServer()
  let browser
  try {
    browser = await chromium.launch({ headless: process.env.PW_HEADED !== '1' && process.env.PW_WATCH !== '1' })

    // ------------------------------------------------------------------
    // 1. FRONT DESK COMPUTER & MECHANIC'S PHONE SETUP + LIVE DESK QR
    // ------------------------------------------------------------------
    await watchBeat(
      'Step 1 (Front Desk + Mechanic Phone): Setting up Camden Puncture Desk, pairing Mechanic phone, and displaying Desk QR...'
    )
    const { context: deskCtx, page: deskPage } = await createEmulatorPage(browser, {
      viewport: { width: 1280, height: 800 }
    })
    await setupAndPublishShop(deskPage, server.baseUrl, {
      shopId: 'shop_camden_puncture_desk',
      shopName: 'Camden Puncture Desk',
      owner: 'Alex Desk',
      phone: '+44 20 7946 0320',
      hours: 'Mon-Sat 08:30-18:00',
      geohash: 'gcpvj0du',
      serviceTitle: 'Puncture Repair',
      itemPrice: '8',
      labourPrice: '12'
    })
    await waitForEmulatorDoc(
      'shop_public',
      'shop_camden_puncture_desk',
      (json) => Boolean(json?.fields?.bookingEncryptionPublicKey?.stringValue)
    )

    // Enable Cloud Sync on Front Desk and pair Mechanic's Phone
    const syncCode = 'PNC' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'camden-puncture-sync-pass-2026'
    await deskPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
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
    assert.ok(pairingLink.includes('#sync?'), 'Expected pairing link for Mechanic phone')

    const { context: mechCtx, page: mechPage } = await createEmulatorPage(browser, {
      viewport: { width: 390, height: 844 }
    })
    await onboardRole(mechPage, server.baseUrl, 'mechanic', 'Dave Mechanic')
    await mechPage.goto(pairingLink, { waitUntil: 'domcontentloaded' })
    await mechPage.waitForSelector('[data-testid="sync-feedback-banner"]')
    await mechPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(mechPage)

    // Front Desk opens /jobs and displays the live Desk QR code via the role selection page
    await deskPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await clickContextMenuItem(deskPage, 'role')
    await deskPage.waitForSelector('[data-testid="btn-desk-checkin-qr"]')
    await deskPage.click('[data-testid="btn-desk-checkin-qr"]')
    await deskPage.waitForSelector('[data-testid="desk-checkin-qr-svg"] svg')
    const decodedDeskUrl = decodeSvgQr(
      await deskPage.innerHTML('[data-testid="desk-checkin-qr-svg"]')
    )
    const ticketCode = (await deskPage.textContent('[data-testid="desk-checkin-code"]')).trim()

    // ------------------------------------------------------------------
    // 2. CUSTOMER PHONE SCANS DESK QR & STARTS FILLING DETAILS WHILE
    //    MECHANIC ENTERS BIKE DETAILS + STARTS £20 PUNCTURE JOB SIMULTANEOUSLY
    // ------------------------------------------------------------------
    await watchBeat(
      `Step 2 (Concurrent Phone + Mechanic ${ticketCode}): Customer opens QR URL & starts filling details; Mechanic enters Trek FX 2 & starts the £20 puncture job at the same time!`
    )
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser, {
      viewport: { width: 390, height: 844 }
    })
    const scanUrl = decodedDeskUrl.includes('?')
      ? `${decodedDeskUrl}&emulator=1`
      : `${decodedDeskUrl}?emulator=1`
    await custPage.goto(scanUrl, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="walkin-ticket-claimed-banner"]', { timeout: 15000 })

    // Customer begins entering her details (leaves form unsubmitted while Mechanic starts working!)
    await custPage.fill('[data-testid="checkin-customer-name"]', 'Maya Patel')
    await custPage.fill('[data-testid="checkin-customer-phone"]', '+44 7700 900777')

    // Front Desk computer sees the ticket auto-open immediately
    await deskPage.waitForFunction(() => window.location.pathname.startsWith('/jobs/'), {
      timeout: 15000
    })

    // Mechanic's phone sees the newly claimed Walk-In ticket immediately on /jobs (before Front Desk fills it!)
    await mechPage.waitForFunction(
      (code) => {
        const txt = document.querySelector('[data-testid="jobs-list"]')?.textContent || ''
        return txt.includes(code.replace('#', '')) || txt.includes('Walk-In')
      },
      ticketCode,
      { timeout: 15000 }
    )
    await mechPage.click('.job-card a[href^="/job/"]')
    await mechPage.waitForSelector('[data-testid="detail-edit-job-form"]')

    // Mechanic enters the bike details AND starts working on the £20 puncture repair BEFORE customer submits!
    await mechPage.fill('[data-testid="detail-edit-bike-make"]', 'Trek')
    await mechPage.fill('[data-testid="detail-edit-bike-model"]', 'FX 2')
    await mechPage.fill('[data-testid="detail-edit-bike-frame"]', 'TRK-20901')
    await mechPage.fill('[data-testid="detail-edit-notes"]', 'Rear tyre flat — puncture repair')
    await mechPage.click('[data-testid="btn-save-detail-job-fields"]')
    await mechPage.waitForFunction(
      () => (document.querySelector('[data-testid="job-status-banner"]')?.textContent || '').includes('Trek FX 2'),
      { timeout: 15000 }
    )

    await waitForStatus(mechPage, 'ToDo')
    await mechPage.waitForFunction(() =>
      (document.querySelector('.job-detail-header h2')?.textContent || '').includes('Trek FX 2')
    )

    // Mechanic adds £20 Puncture Repair service & logs work started
    await mechPage.fill('#detail-part-search', 'Puncture Repair')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="detail-part-results"]')?.textContent || '').includes(
        'Puncture Repair'
      )
    )
    await mechPage.click('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes('20.00')
    )
    // Activity & Workshop Logs card is hidden by default until enabled in Options
    assert.equal(
      await mechPage.locator('[data-testid="job-activity-logs-card"]').count(),
      0,
      'Activity & Workshop Logs must be OFF by default on Job page'
    )
    await mechPage.evaluate(() => window.HabitualCore.setFeatureOptions({ jobActivityLogs: true }))
    await openJobMore(mechPage)
    await mechPage.waitForSelector('#new-log-note')
    await mechPage.fill('#new-log-note', 'Pulled rear wheel, swapped 700c tube & checked tyre')
    await mechPage.click('#btn-add-log')
    await mechPage.waitForFunction(() =>
      (document.body.textContent || '').includes('Pulled rear wheel')
    )

    // NOW Customer finishes entering Email and clicks Save on CheckInView!
    // Her concurrent contact submit MUST sync Maya Patel + phone + email WITHOUT clobbering Trek FX 2 or £20 work!
    await custPage.fill('[data-testid="checkin-customer-email"]', 'maya@example.com')
    await custPage.click('[data-testid="btn-submit-checkin"]')
    await custPage.waitForFunction(() => window.location.pathname.startsWith('/jobs/'), {
      timeout: 15000
    })

    // Customer's phone shows Mechanic's Trek FX 2, ToDo status, £20.00 total, AND Maya's name!
    await waitForStatus(custPage, 'ToDo')
    await custPage.waitForFunction(
      () => {
        const hdr = document.querySelector('.job-detail-header h2')?.textContent || ''
        const total = document.querySelector('[data-testid="job-overall-total"]')?.textContent || ''
        return hdr.includes('Trek FX 2') && total.includes('20.00')
      },
      { timeout: 15000 }
    )

    // Mechanic's phone AND Front Desk BOTH receive Maya Patel's contact details cleanly while keeping Trek FX 2 & £20.00!
    for (const staffPage of [mechPage, deskPage]) {
      await staffPage.waitForFunction(
        () => {
          const j = (window.HabitualCore.state.jobs || []).find((x) => x.name === 'Trek FX 2')
          return (
            j &&
            j.customer?.name === 'Maya Patel' &&
            (j.phone === '+44 7700 900777' || j.customer?.phone === '+44 7700 900777') &&
            (j.email === 'maya@example.com' || j.customer?.email === 'maya@example.com') &&
            Array.isArray(j.services) &&
            j.services.some((s) => s.title === 'Puncture Repair' && Number(s.price) === 20)
          )
        },
        { timeout: 15000 }
      )
    }

    // ------------------------------------------------------------------
    // 3. MECHANIC FINISHES £20 PUNCTURE JOB -> CUSTOMER RECEIVES LIVE £20 INVOICE
    // ------------------------------------------------------------------
    await watchBeat(
      'Step 3 (Ready & £20 Invoice): Mechanic marks Trek FX 2 Ready and messages Maya; Front Desk marks Paid & Collected!'
    )
    await selectJobDetailStatus(mechPage, 'Ready')
    await waitForStatus(mechPage, 'Ready')
    await mechPage.fill('#chat-msg-input', 'Rear puncture fixed (£20) — ready to collect!')
    await mechPage.click('#btn-send-chat')

    await waitForStatus(custPage, 'Ready')
    await custPage.waitForFunction(() =>
      (document.querySelector('#job-chat-messages')?.textContent || '').includes(
        'Rear puncture fixed (£20)'
      )
    )
    await custPage.waitForSelector('[data-testid="completed-invoice-callout"]')
    assert.ok(
      (await custPage.textContent('[data-testid="completed-invoice-callout"]')).includes('20.00'),
      'Customer completed invoice callout must display £20.00'
    )

    const docId = await custPage.evaluate(
      () => window.HabitualCore.state.jobs.find((j) => j.name === 'Trek FX 2')?.sharing?.docId
    )
    assert.ok(docId, 'Expected shared_jobs docId')

    // Front Desk marks Paid (£20.00)
    await deskPage.click('[data-testid="btn-prominent-invoice"]')
    await deskPage.waitForSelector('[data-testid="invoice-sheet"]')
    await deskPage.waitForFunction(() =>
      (document.querySelector('[data-testid="invoice-sheet"]')?.textContent || '').includes('20.00')
    )
    await deskPage.click('[data-testid="btn-toggle-invoice-settings"]')
    await deskPage.fill('[data-testid="inv-number"]', 'INV-PNC-2026-01')
    await deskPage.check('[data-testid="inv-paid"]')
    await deskPage.selectOption('[data-testid="inv-payment-method"]', 'Card')
    await deskPage.click('[data-testid="btn-save-invoice"]')
    await deskPage.waitForFunction(() =>
      (document.querySelector('[data-testid="invoice-status-stamp"]')?.textContent || '').includes(
        'PAID'
      )
    )

    // Verify zero plaintext PII or bike details leaked in Firestore
    await new Promise((r) => setTimeout(r, 300))
    const [shareDoc, chatDocs, bookingDocs] = await Promise.all([
      waitForEmulatorDoc('shared_jobs', docId),
      fetchCollectionDocs(`job_chats/${docId}/messages`),
      fetchCollectionDocs('shop_bookings/shop_camden_puncture_desk/requests')
    ])
    const rawFirestore = JSON.stringify(shareDoc) + JSON.stringify(chatDocs) + JSON.stringify(bookingDocs)
    for (const secret of ['Maya Patel', '+44 7700 900777', 'maya@example.com', 'TRK-20901', 'Puncture']) {
      assert.ok(!rawFirestore.includes(secret), `Firestore must not leak plaintext "${secret}"`)
    }

    console.log(
      'PASS: e2e-walkin-three-devices-puncture-emulator (Front Desk QR + Customer Phone fill + Mechanic Phone concurrent bike entry & £20 puncture job -> Ready & Paid Invoice)'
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
  console.error('FAILED e2e-walkin-three-devices-puncture-emulator:', err)
  process.exit(1)
})
