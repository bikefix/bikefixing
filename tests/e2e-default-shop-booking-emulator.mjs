/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * Default `bikefix` shop (`shop_bikefix`) + auto-selected booking + bike record + in-process status pipeline:
 *
 * 1. Shop Owner sets up `Bikefix` (`shop_bikefix`), adds a Customer Menu service, publishes
 *    a Home page & Customer Menu to `shop_public/shop_bikefix`.
 * 2. A fresh visitor opens `/` WITHOUT manually picking a shop -> `bikefix` is auto-selected,
 *    renders its homepage, and switches `[data-testid="home-book-in-btn"]` to `/shop/bikefix/book`.
 * 3. Visitor clicks Book In, completes Customer onboarding on `/shop/bikefix/book`, creates a
 *    bike (`Brompton C Line`) inline, books `Bikefix Full Service` with drop-off time, and
 *    verifies the booking auto-delivers (`Sent to Bikefix`) and the bike appears in My Bikes.
 * 4. `Bikefix` receives the booking in Pending Approval (`Pending Approval (1)`), accepts it with
 *    a confirmed drop-off time, advances it through in-process workshop statuses
 *    (`Booked -> ToDo -> AwaitingParts -> AwaitingCustomer -> Ready`) while the Customer sees
 *    every status update live, and verifies the job filter pills & bike record on `/jobs` and `/bikes`.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  waitForEmulatorDoc,
  selectJobDetailStatus,
  waitForActiveRole,
  clickContextMenuItem,
  clickStatusNav,
  openJobMore
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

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
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. DEFAULT BIKEFIX SHOP: Set up `Bikefix` (shop_bikefix), add a
    //    Customer Menu service + Home page, and publish to `shop_public/shop_bikefix`
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Marcus')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Bikefix')
    await shopPage.fill('#onboarding-owner-name', 'Marcus')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0100')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Sat 09:00-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    // Add a Customer Menu service
    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.fill('#cat-part-title', 'Bikefix Full Service')
    await shopPage.fill('#cat-part-category', 'Servicing')
    await shopPage.fill('#cat-part-make', 'Workshop')
    await shopPage.fill('#cat-part-item-price', '15')
    await shopPage.fill('#cat-part-labour-price', '45')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Bikefix Full Service'
      )
    )
    await shopPage.click('#btn-close-parts-catalogue')

    // Add a published homepage and publish `shop_bikefix` to Firestore
    await clickContextMenuItem(shopPage, 'pages')
    await shopPage.waitForSelector('#shop-page-title')
    await shopPage.fill('#shop-page-url', '/')
    await shopPage.fill('#shop-page-title', 'Bikefix Default Workshop')
    await shopPage.fill('#shop-page-content', '## Welcome to **Bikefix**\n\nDefault UK bike workshop.')
    await shopPage.click('[data-testid="btn-save-shop-page"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
        'Bikefix Default Workshop'
      )
    )
    await shopPage.click('[data-testid="btn-publish-public-shop"]')

    await waitForEmulatorDoc('shop_public', 'shop_bikefix', (json) => {
      const raw = JSON.stringify(json)
      return (
        Boolean(json?.fields?.signature?.stringValue) &&
        raw.includes('Bikefix Full Service') &&
        raw.includes('Bikefix Default Workshop')
      )
    })

    // Navigate shop owner back to /jobs so Pending Approval inbox is ready
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(shopPage)

    // ------------------------------------------------------------------
    // 2. VISITOR -> AUTO-SELECTED DEFAULT SHOP -> BOOK IN -> BIKE & JOB
    // ------------------------------------------------------------------
    const { context: visCtx, page: visPage } = await createEmulatorPage(browser)
    await visPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })

    // Fresh visitor lands on "/" with NO manual shop selection:
    // default `bikefix` is auto-selected and Book In points to `/shop/bikefix/book`.
    await visPage.waitForFunction(
      () => {
        const bookBtn = document.querySelector('[data-testid="home-book-in-btn"]')
        const selectedId = window.HabitualCore?.getSelectedShopId?.() || ''
        return (
          selectedId === 'shop_bikefix' &&
          bookBtn &&
          bookBtn.getAttribute('href') === '/shop/bikefix/book' &&
          (document.body.textContent || '').includes('Bikefix Default Workshop')
        )
      },
      { timeout: 15000 }
    )

    // Click Book In -> lands on `/shop/bikefix/book`, completes customer onboarding,
    // and lands straight on "Book a repair" with Bikefix's Customer Menu loaded.
    await visPage.click('[data-testid="home-book-in-btn"]')
    await visPage.waitForSelector('#onboarding-display-name')
    await visPage.fill('#onboarding-display-name', 'Alex Rider')
    await visPage.click('#btn-choose-customer')

    await visPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="new-job-part-results"]')?.textContent || '').includes(
          'Bikefix Full Service'
        ),
      { timeout: 15000 }
    )

    // Create a bike inline (`Brompton C Line`) and book Bikefix Full Service
    await visPage.fill('#new-bike-make', 'Brompton')
    await visPage.fill('#new-bike-model', 'C Line')
    await visPage.click('[data-action="stage-new-job-part"]')
    await visPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-10 09:30')
    await visPage.fill('#new-job-notes', 'Rear brake squeaks in the wet')
    await visPage.click('[data-testid="btn-save-new-job"]')

    await visPage.waitForFunction(() =>
      (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
        'Brompton C Line'
      )
    )
    await visPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="booking-delivery-badge"]')?.textContent || '').includes(
          'Sent to Bikefix'
        ),
      { timeout: 15000 }
    )
    assert.ok(
      (await visPage.textContent('[data-testid="bikes-list-section"]')).includes('Brompton C Line'),
      'Booking inline with bike make/model must create the bike in customer My Bikes'
    )

    // ------------------------------------------------------------------
    // 3. BIKEFIX RECEIVES BOOKING -> ACCEPTS -> IN-PROCESS PIPELINE -> BIKE CHECK
    // ------------------------------------------------------------------
    await shopPage.waitForFunction(
      () => {
        const pendingTab = document.querySelector('[data-testid="nav-status-pending-approval"]')
        return pendingTab && (pendingTab.getAttribute('title') || '').includes('Pending Approval (1)')
      },
      { timeout: 15000 }
    )
    await clickStatusNav(shopPage, 'PendingApproval')
    await shopPage.waitForSelector('[data-testid="pending-approval-section"]')

    // Customer opens their JobView to watch live status transitions
    await visPage.click('.job-card a[href^="/job/"]')
    await visPage.waitForSelector('[data-testid="job-current-status"]')
    await waitForStatus(visPage, 'Booked')

    // Shop opens JobView, confirms drop-off time & accepts booking
    await shopPage.click('.job-card a[href^="/job/"]')
    await openJobMore(shopPage)
    await shopPage.waitForSelector('[data-testid="shop-booking-decision-panel"]')
    const shopDetailText = await shopPage.textContent('.job-detail-view')
    assert.ok(shopDetailText.includes('2026-12-10 09:30'), 'Shop should see requested drop-off time')
    await shopPage.fill('[data-testid="shop-confirmed-dropoff-time"]', '2026-12-10 10:00')
    await shopPage.click('[data-testid="btn-accept-job"]')

    await visPage.waitForFunction(
      () => {
        const alertEl = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alertEl &&
          alertEl.getAttribute('data-booking-status') === 'accepted' &&
          alertEl.textContent.includes('2026-12-10 10:00')
        )
      },
      { timeout: 15000 }
    )

    // Advance the in-process job through workshop statuses and verify live sync to Customer
    for (const nextStatus of ['ToDo', 'AwaitingParts', 'AwaitingCustomer', 'Ready']) {
      await selectJobDetailStatus(shopPage, nextStatus)
      await waitForStatus(shopPage, nextStatus)
      await waitForStatus(visPage, nextStatus)
    }

    // Shop returns to /jobs -> Pending Approval is empty, `Ready` status filter includes the
    // accepted in-process booking (`Brompton C Line`), `ToDo` excludes it, and workshop Bikes lists the bike.
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="jobs-list"]')
    const pendingApprovalTab = shopPage.locator('[data-testid="nav-status-pending-approval"]')
    assert.equal(await pendingApprovalTab.count(), 1, 'Pending Approval category remains visible')
    assert.ok(
      ((await pendingApprovalTab.getAttribute('title')) || '').includes('Pending Approval (0)'),
      'Accepted booking must leave Pending Approval'
    )
    await clickStatusNav(shopPage, 'Ready')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
        'Brompton C Line'
      )
    )
    await clickStatusNav(shopPage, 'ToDo')
    await shopPage.waitForFunction(
      () =>
        !(document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Brompton C Line'
        )
    )
    await clickStatusNav(shopPage, 'Booked')
    assert.equal(
      await shopPage.$('[data-testid="bikes-list-section"]'),
      null,
      'Bikes list section must be hidden for workshop staff (customer/cyclist only)'
    )
    const shopHasBike = await shopPage.evaluate(() =>
      (window.HabitualCore?.state?.bikes || []).some(
        (b) => `${b.make || ''} ${b.model || ''}`.trim() === 'Brompton C Line'
      )
    )
    assert.equal(shopHasBike, true, 'Workshop state must still retain the checked-in Brompton C Line bike')

    // Customer checks `/bike` and confirms Brompton C Line & its live Ready job status are persisted
    await visPage.goto(`${server.baseUrl}/bike?emulator=1`, { waitUntil: 'domcontentloaded' })
    await visPage.waitForSelector('[data-testid="bikes-list-section"]')
    const custBikesText = await visPage.textContent('[data-testid="bikes-list-section"]')
    assert.ok(custBikesText?.includes('Brompton C Line'), 'Customer /bike must list Brompton C Line')
    const custJobsText = await visPage.textContent('[data-testid="jobs-list"]')
    assert.ok(
      custJobsText?.includes('Brompton C Line') && custJobsText?.includes('Ready'),
      'Customer /bike jobs list must reflect final Ready status'
    )

    console.log(
      'PASS: e2e-default-shop-booking-emulator (Default bikefix auto-selected -> Book In -> Bike created -> Accepted -> In-process statuses synced & verified on /jobs and /bike!)'
    )
    await shopCtx.close()
    await visCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-default-shop-booking-emulator:', err)
  process.exit(1)
})
