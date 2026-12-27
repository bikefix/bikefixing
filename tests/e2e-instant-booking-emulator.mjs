/**
 * End-to-End Instant Booking test (Firebase Firestore + Functions Emulators):
 *
 * 1. Shop Owner sets up profile + Customer Menu, publishes to cloud, enables
 *    Instant Booking on `/options` (recording `instantBookingSince` and republishing
 *    the signed public bundle), and goes OFFLINE (closes page).
 * 2. Customer opens `/`, sees the Instant Booking badge/date, selects the shop,
 *    and submits a booking with a preferred drop-off time.
 * 3. Cloud Function `onShopBookingRequestCreate` verifies the shop's signed public
 *    policy and stamps `instantBookingConfirmed: true` on the request doc.
 * 4. Customer immediately sees Confirmed (Instant Booking) — never "Pending Approval".
 * 5. Shop Owner reopens `/jobs` (comes back online) -> inbox imports the stamped
 *    request directly as a Booked job (Pending Approval remains 0!).
 * 6. Shop Owner reschedules the confirmed drop-off time -> Customer sees updated time live.
 * 7. Shop Owner cancels the booking with a reason -> Customer sees Cancelled banner live.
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
  openJobMore
} from './e2e-helpers.mjs'

const { chromium } = await loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let browser

  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP OWNER: Publish shop, enable Instant Booking, then go offline
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Instant Cycles')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Instant Cycles')
    await shopPage.fill('#onboarding-owner-name', 'Alex')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0009')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Sat 08:30-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.fill('#cat-part-title', 'Express Puncture Fix')
    await shopPage.fill('#cat-part-item-price', '10')
    await shopPage.fill('#cat-part-labour-price', '15')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Express Puncture Fix'
      )
    )

    // Publish shop first so enabling Instant Booking tests auto-republish
    await shopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="btn-sync-publish-public"]')
    await shopPage.click('[data-testid="btn-sync-publish-public"]')
    await waitForEmulatorDoc('shop_public', 'shop_instant_cycles', (json) =>
      Boolean(json?.fields?.signature?.stringValue)
    )
    await shopPage.waitForFunction(
      () => Number(window.HabitualCore?.state?.profile?.lastPublicPublishAt || 0) > 0,
      { timeout: 10000 }
    )

    // Enable Instant Booking on /options
    await shopPage.goto(`${server.baseUrl}/options?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="opt-toggle-shopAutoAcceptBookings"]')
    await shopPage.check('[data-testid="opt-toggle-shopAutoAcceptBookings"]')
    await shopPage.waitForSelector('[data-testid="instant-booking-since"]')

    await waitForEmulatorDoc('shop_public', 'shop_instant_cycles', (json) =>
      json?.fields?.instantBookingEnabled?.booleanValue === true &&
      Boolean(json?.fields?.instantBookingSince?.stringValue),
      30000
    )

    // Simulate shop going offline by closing its tab (keeping storage in shopCtx!)
    await shopPage.close()

    // ------------------------------------------------------------------
    // 2. CUSTOMER: Sees Instant Booking badge, books while shop is offline,
    //    and receives server-stamped instant confirmation
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Sam Cyclist')
    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Brompton')
    await custPage.fill('#bike-form-model', 'C Line')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForSelector('[data-action="new-job-for-bike"]')

    await selectCustomerShopFromHome(custPage, server.baseUrl, 'shop_instant_cycles')
    await custPage.waitForSelector('[data-testid="selected-shop-instant-booking-badge"]')

    await custPage.click('[data-action="new-job-for-bike"]')
    await custPage.waitForSelector('[data-testid="booking-form-instant-badge"]')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="new-job-part-results"]')?.textContent || '').includes(
        'Express Puncture Fix'
      )
    )
    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-16 09:30')
    await custPage.click('[data-testid="btn-save-new-job"]')

    // Customer immediately sees Confirmed (Instant Booking) & never "Pending Approval"
    await custPage.waitForFunction(
      () => {
        const alert = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alert &&
          alert.getAttribute('data-booking-status') === 'accepted' &&
          alert.textContent.includes('Confirmed (Instant Booking)') &&
          alert.textContent.includes('2026-12-16 09:30')
        )
      },
      { timeout: 15000 }
    )
    const custJobsText = await custPage.textContent('[data-testid="jobs-list"]')
    assert.ok(
      !custJobsText.includes('Pending Approval'),
      'Instant-booked customer job must not show Pending Approval'
    )

    // Verify Cloud Function stamped instantBookingConfirmed=true on the request doc
    await custPage.waitForFunction(
      () =>
        Boolean(
          (window.HabitualCore?.state?.jobs || []).find((j) => j.name === 'Brompton C Line')
            ?.booking?.bookingRequestId
        ),
      { timeout: 15000 }
    )
    const reqId = await custPage.evaluate(
      () =>
        (window.HabitualCore?.state?.jobs || []).find((j) => j.name === 'Brompton C Line')?.booking
          ?.bookingRequestId || ''
    )
    assert.ok(reqId, 'Expected bookingRequestId on customer job')
    await waitForEmulatorDoc(
      'shop_bookings/shop_instant_cycles/requests',
      reqId,
      (json) => json?.fields?.instantBookingConfirmed?.booleanValue === true,
      30000
    )

    // Customer's watcher clears instantBookingPendingVerify once stamp arrives
    await custPage.waitForFunction(
      () => {
        const j = (window.HabitualCore?.state?.jobs || []).find((x) => x.name === 'Brompton C Line')
        return Boolean(j?.booking?.instantBookingVerifiedAt) && !j?.booking?.instantBookingPendingVerify
      },
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 3. SHOP OWNER REOPENS: Sees Booked job directly (NOT Pending Approval!),
    //    reschedules drop-off time, then cancels with reason -> Customer updated live
    // ------------------------------------------------------------------
    const shopPage2 = await shopCtx.newPage()
    await shopPage2.addInitScript(() => {
      window.__USE_FIRESTORE_EMULATOR__ = true
      localStorage.setItem('bikefix_use_firestore_emulator', 'true')
    })
    await shopPage2.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(shopPage2)

    await shopPage2.waitForFunction(
      () =>
        (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Brompton C Line'
        ),
      { timeout: 15000 }
    )
    await shopPage2.waitForFunction(() => {
      const jobs = window.HabitualCore?.state?.jobs || []
      return jobs.some((j) => j.name === 'Brompton C Line' && j.booking?.instantBooked === true)
    }, { timeout: 15000 })

    // Confirm Pending Approval icon is hidden at the top of the page when Instant Booking is active
    assert.equal(
      await shopPage2.locator('[data-testid="nav-status-pending-approval"]').count(),
      0,
      'Pending Approval top nav icon must be hidden when Instant Booking is enabled and queue is empty'
    )

    // Open JobView -> Reschedule drop-off time (target the instant-booked job, not any older card)
    const shopJobCard = shopPage2.locator('.job-card').filter({ hasText: 'Brompton C Line' })
    await shopJobCard.first().waitFor({ state: 'visible', timeout: 15000 })
    const shopJobHref = await shopJobCard.first().getAttribute('data-job-href')
    assert.ok(shopJobHref, 'Expected JobView href on Booked instant job card')
    await shopPage2.goto(`${server.baseUrl}${shopJobHref}`, { waitUntil: 'domcontentloaded' })
    await openJobMore(shopPage2)
    await shopPage2.waitForSelector('[data-testid="shop-booking-manage-panel"]', { state: 'visible', timeout: 30000 })
    
await shopPage2.fill('[data-testid="shop-reschedule-dropoff-time"]', '2026-12-16 11:00')
    await shopPage2.click('[data-testid="btn-reschedule-job"]')
    // Wait for the customer to see the new time first (real-time sync via Firestore)
    // This is more reliable than waiting for the shop's UI to re-render in headless mode
    await shopPage2.waitForTimeout(5000)
    await custPage.waitForFunction(
      () => {
        const alert = document.querySelector('[data-testid="booking-decision-alert"]')
        return alert && alert.textContent.includes('2026-12-16 11:00')
      },
      undefined,
      { timeout: 30000 }
    )
    // Then wait for the shop's display to update (it may lag behind)
    await shopPage2.waitForTimeout(2000)
    await shopPage2.waitForSelector('[data-testid="shop-confirmed-dropoff-display"]', { state: 'visible', timeout: 15000 })
    await shopPage2.waitForFunction(
      () => {
        const el = document.querySelector('[data-testid="shop-confirmed-dropoff-display"]')
        return el && el.textContent?.includes('2026-12-16 11:00')
      },
      undefined,
      { timeout: 30000 }
    )

    // Customer receives live rescheduled time
    await custPage.waitForFunction(
      () => {
        const alert = document.querySelector('[data-testid="booking-decision-alert"]')
        return alert && alert.textContent.includes('2026-12-16 11:00')
      },
      { timeout: 15000 }
    )

    // Shop cancels booking with reason -> Customer receives live Cancelled banner
    await shopPage2.fill('[data-testid="shop-cancel-reason"]', 'Mechanic out sick today')
    await shopPage2.click('[data-testid="btn-cancel-booking"]')
    await shopPage2.waitForFunction(() =>
      (document.querySelector('[data-testid="booking-status-label"]')?.textContent || '').includes(
        'Cancelled'
      )
    )

    await custPage.waitForFunction(
      () => {
        const alert = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alert &&
          alert.getAttribute('data-booking-status') === 'cancelled' &&
          alert.textContent.includes('Mechanic out sick today')
        )
      },
      { timeout: 15000 }
    )

    // Verify Pending Approval icon remains hidden and queue is still empty after cancel
    await shopPage2.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(shopPage2)
    assert.equal(
      await shopPage2.locator('[data-testid="nav-status-pending-approval"]').count(),
      0,
      'Pending Approval top nav icon should remain hidden after cancel'
    )
    const remainingPending = await shopPage2.evaluate(
      () => window.HabitualCore?.getPendingApprovalBookings?.()?.length || 0
    )
    assert.equal(remainingPending, 0, 'No pending bookings should remain')

    console.log(
      'PASS: e2e-instant-booking-emulator (Shop enables Instant Booking & goes offline -> Customer gets server-stamped confirmation -> Shop reopens into Booked -> Live Reschedule & Cancel!)'
    )

    await custCtx.close()
    await shopCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-instant-booking-emulator:', err)
  process.exit(1)
})
