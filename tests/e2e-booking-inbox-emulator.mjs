/**
 * E2E Test (Playwright + Local Firestore & Cloud Functions Emulator):
 * Zero-touch encrypted Customer -> Bike Shop booking inbox & Pending Approval flow:
 * 1. Bike Shop Owner publishes shop to cloud (with ECDH bookingEncryptionPublicKey, never leaking private JWK).
 * 2. Customer in a separate browser selects the shop, books a repair, and clicks "Send Booking Request"
 *    WITHOUT manually sharing or copying any link.
 * 3. Firestore stores ONLY an ENC: sealed envelope in `shop_bookings/{shopId}/requests/{reqId}` (zero plaintext PII).
 * 4. Bike Shop Owner's open `/jobs` page receives the booking LIVE, plays the freewheel alert sound,
 *    and shows it inside the dedicated "Pending Approval" section at the top of `/jobs`.
 * 5. Shop accepts inline with a confirmed drop-off time -> moves to Booked, saves customer to `/customers`,
 *    and Customer receives the live "Accepted" banner immediately.
 * 6. Customer sends a 2nd booking -> Shop rejects inline with a reason -> Customer receives the live "Rejected" banner.
 * 7. Forged unsigned spam injected into `shop_bookings/{shopId}/requests/forged_spam` is deleted by Cloud Functions.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  selectCustomerShopFromHome,
  waitForEmulatorDoc,
  waitForActiveRole,
  clickContextMenuItem,
  clickStatusNav
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP OWNER: Setup shop, add Customer Menu service, publish to cloud
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Camden Cycles')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Camden Cycles')
    await shopPage.fill('#onboarding-owner-name', 'Alex')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0001')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Fri 9:00-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.fill('#cat-part-title', 'Full Gear & Brake Tune')
    await shopPage.fill('#cat-part-category', 'Servicing')
    await shopPage.fill('#cat-part-item-price', '15')
    await shopPage.fill('#cat-part-labour-price', '45')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes(
        'Full Gear & Brake Tune'
      )
    )

    // Publish public storefront to Firestore Emulator & close Parts panel so Shop sits on /jobs
    await shopPage.click('[data-testid="btn-banner-publish-public"]')
    const pubDoc = await waitForEmulatorDoc(
      'shop_public',
      'shop_camden_cycles',
      (json) => Boolean(json?.fields?.bookingEncryptionPublicKey?.stringValue)
    )
    const rawPubJson = JSON.stringify(pubDoc)
    assert.ok(
      pubDoc.fields.bookingEncryptionPublicKey.stringValue.length > 20,
      'shop_public must publish ECDH bookingEncryptionPublicKey'
    )
    assert.ok(
      !rawPubJson.includes('bookingEncryptionPrivateKeyJwk'),
      'shop_public must NEVER contain bookingEncryptionPrivateKeyJwk'
    )
    await shopPage.click('#btn-close-parts-catalogue')

    // Reset freewheel sound counter right before customer submits
    await shopPage.evaluate(() => {
      window.__BIKEFIX_FREEWHEEL_PLAYS__ = 0
    })

    // ------------------------------------------------------------------
    // 2. CUSTOMER: Separate browser, books bike at Camden Cycles (ZERO manual sharing!)
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Jamie Rider')

    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Brompton')
    await custPage.fill('#bike-form-model', 'P Line')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="bikes-list-section"]')?.textContent.includes(
        'Brompton P Line'
      )
    )

    await selectCustomerShopFromHome(custPage, server.baseUrl, 'shop_camden_cycles')
    await custPage.click('[data-action="new-job-for-bike"]')
    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="new-job-part-results"]')?.textContent.includes(
        'Full Gear & Brake Tune'
      )
    )

    // Button should now say "Send Booking Request"
    assert.equal(
      (await custPage.textContent('[data-testid="btn-save-new-job"]')).trim(),
      'Send Booking Request'
    )

    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-10 09:30')
    await custPage.fill('#new-job-notes', 'Rear gear cable slipping in 3rd gear')
    await custPage.click('[data-testid="btn-save-new-job"]')

    // Customer sees "Sent to Camden Cycles — Pending Approval" without clicking Share!
    await custPage.waitForFunction(
      () => {
        const badge = document.querySelector('[data-testid="booking-delivery-badge"]')
        return badge && badge.textContent.includes('Sent to Camden Cycles')
      },
      { timeout: 15000 }
    )

    // Verify Firestore `shop_bookings/shop_camden_cycles/requests` stores ONLY ENC: ciphertext (zero plaintext PII)
    const inboxRes = await fetch(
      'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/shop_bookings/shop_camden_cycles/requests'
    )
    const inboxJson = await inboxRes.json()
    assert.ok(
      Array.isArray(inboxJson.documents) && inboxJson.documents.length >= 1,
      'Expected encrypted booking request in Firestore shop_bookings inbox'
    )
    const rawInboxJson = JSON.stringify(inboxJson)
    assert.ok(rawInboxJson.includes('"ENC:'), 'Inbox payload must be ENC: encrypted')
    assert.ok(!rawInboxJson.includes('Jamie Rider'), 'Customer name must NEVER be plaintext in inbox')
    assert.ok(!rawInboxJson.includes('Brompton'), 'Bike model must NEVER be plaintext in inbox')
    assert.ok(!rawInboxJson.includes('slipping'), 'Notes must NEVER be plaintext in inbox')

    // ------------------------------------------------------------------
    // 3. BIKE SHOP OWNER: Automatically notified LIVE in Pending Approval!
    // ------------------------------------------------------------------
    await clickStatusNav(shopPage, 'PendingApproval')
    await shopPage.waitForFunction(
      () => {
        const sec = document.querySelector('[data-testid="pending-approval-section"]')
        return (
          sec &&
          sec.textContent.includes('Brompton P Line') &&
          sec.textContent.includes('2026-12-10 09:30')
        )
      },
      { timeout: 15000 }
    )

    const soundPlays = await shopPage.evaluate(() => Number(window.__BIKEFIX_FREEWHEEL_PLAYS__ || 0))
    assert.ok(soundPlays >= 1, `Expected freewheel alert sound on incoming booking, got ${soundPlays}`)

    const pendingTabText = await shopPage.getAttribute('[data-testid="nav-status-pending-approval"]', 'title')
    assert.ok(
      pendingTabText && pendingTabText.includes('Pending Approval (1)'),
      `Expected Pending Approval (1) nav item, got: ${pendingTabText}`
    )

    // ------------------------------------------------------------------
    // 4. BIKE SHOP OWNER: Confirms drop-off time & clicks Accept inline
    // ------------------------------------------------------------------
    const acceptJobId = await shopPage.getAttribute('.pending-booking-card', 'data-job-id')
    assert.ok(acceptJobId, 'Expected pending booking job id')
    await shopPage.fill(`[data-testid="pending-confirm-time-${acceptJobId}"]`, '2026-12-10 10:15')
    await shopPage.click(`[data-testid="btn-pending-accept-${acceptJobId}"]`)

    // Pending section disappears and job moves to regular workshop jobs list
    await shopPage.waitForFunction(() => !document.querySelector('[data-testid="pending-approval-section"]'))
    await clickStatusNav(shopPage, 'Booked')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
        'Brompton P Line'
      )
    )
    const shopJobsText = await shopPage.textContent('[data-testid="jobs-list"]')
    assert.ok(shopJobsText.includes('Brompton P Line'), 'Accepted booking should move into active jobs list')

    // ------------------------------------------------------------------
    // 5. CUSTOMER: Immediately receives live "Accepted" alert with both times!
    // ------------------------------------------------------------------
    await custPage.waitForFunction(
      () => {
        const alertEl = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alertEl &&
          alertEl.getAttribute('data-booking-status') === 'accepted' &&
          alertEl.textContent.includes('2026-12-10 10:15') &&
          alertEl.textContent.includes('2026-12-10 09:30')
        )
      },
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 6. SECOND BOOKING -> REJECTED INLINE BY SHOP -> CUSTOMER LIVE ALERT
    // ------------------------------------------------------------------
    await custPage.click('[data-action="new-job-for-bike"]')
    await custPage.waitForSelector('[data-testid="new-job-dropoff-time"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-11 16:45')
    await custPage.fill('#new-job-notes', 'Quick puncture check')
    await custPage.click('[data-testid="btn-save-new-job"]')

    await clickStatusNav(shopPage, 'PendingApproval')
    await shopPage.waitForFunction(
      () => {
        const sec = document.querySelector('[data-testid="pending-approval-section"]')
        return sec && sec.textContent.includes('2026-12-11 16:45')
      },
      { timeout: 15000 }
    )

    const rejectJobId = await shopPage.getAttribute('.pending-booking-card', 'data-job-id')
    const rejectReason = 'Workshop closed Friday afternoon — try Saturday morning'
    await shopPage.fill(`[data-testid="pending-reject-reason-${rejectJobId}"]`, rejectReason)
    await shopPage.click(`[data-testid="btn-pending-reject-${rejectJobId}"]`)

    await shopPage.waitForFunction(() => !document.querySelector('[data-testid="pending-approval-section"]'))

    await custPage.waitForFunction(
      (expected) => {
        const alerts = Array.from(document.querySelectorAll('[data-testid="booking-decision-alert"]'))
        return alerts.some(
          (el) =>
            el.getAttribute('data-booking-status') === 'rejected' &&
            el.textContent.includes(expected)
        )
      },
      rejectReason,
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 7. SECURITY: Forged booking request is automatically deleted by Cloud Function
    // ------------------------------------------------------------------
    const forgedId = 'breq_forged_spam_' + Date.now()
    const forgedWrite = await fetch(
      `http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/shop_bookings/shop_camden_cycles/requests?documentId=${forgedId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fields: {
            shopId: { stringValue: 'shop_camden_cycles' },
            requestId: { stringValue: forgedId },
            ciphertext: { stringValue: 'ENC:forged_payload' },
            writerPublicKey: { stringValue: 'INVALID_PUBLIC_KEY' },
            signature: { stringValue: 'INVALID_SIGNATURE' },
            status: { stringValue: 'pending' }
          }
        })
      }
    )
    assert.ok(forgedWrite.ok, 'Initial write reaches emulator so onCreate Cloud Function can verify & delete')

    // Firestore Emulator dispatches background triggers serially on a single thread;
    // when earlier booking writes trigger cold-start worker spawns (onShareDocumentCreate,
    // onShopBookingRequestCreate, onShopBookingRequestUpdate, onShareDocumentWrite),
    // draining the queue ahead of this forged write can exceed 10s on a cold emulator.
    const startWait = Date.now()
    let deletedByFn = false
    while (Date.now() - startWait < 30000) {
      const checkRes = await fetch(
        `http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/shop_bookings/shop_camden_cycles/requests/${forgedId}`
      )
      if (checkRes.status === 404) {
        deletedByFn = true
        break
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    assert.ok(deletedByFn, 'Cloud Function onShopBookingRequestCreate must delete forged booking requests')

    console.log(
      'PASS: e2e-booking-inbox-emulator (Zero-touch encrypted booking delivery, live Pending Approval + freewheel alert, inline Accept/Reject, and forged-request rejection!)'
    )
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-booking-inbox-emulator:', err)
  process.exit(1)
})
