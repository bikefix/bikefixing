/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * End-to-End Customer Notification Onboarding, /notifications Preferences & Real-Time Alerts
 *
 * Verifies:
 *   1. Customer A saves a new job when browser notifications are OFF (`permission === 'default'`):
 *      - App checks permission and renders `[data-testid="notification-optin-prompt"]` asking
 *        whether they want to be alerted when their bike is ready.
 *      - Customer clicks "Yes, Alert Me" -> calls `Notification.requestPermission()` ->
 *        once granted, navigates automatically to `/notifications`.
 *   2. On `/notifications`, Ready, Awaiting Customer, Messages, and Booking Updates are all
 *      defaulted ON (`checked === true`).
 *   3. Customer saves a subsequent job when notifications ARE already ON -> immediately taken
 *      to `/notifications`, customizes alerts (unchecks Awaiting Customer, keeps Ready & Messages
 *      ON), and saves.
 *   4. Shop updates job on Firebase -> AwaitingCustomer alert respects disabled toggle (suppressed),
 *      while Ready and Messages fire live browser `Notification(...)` alerts on Customer!
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  selectBookingShop,
  setupAndPublishShop,
  selectJobDetailStatus,
  openJobMore
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

function installMockNotificationScript() {
  return (initPerm) => {
    const STORAGE_PERM_KEY = '__bikefix_test_notif_perm'
    const STORAGE_CALLS_KEY = '__bikefix_test_notif_calls'
    const persistedPerm = sessionStorage.getItem(STORAGE_PERM_KEY) || initPerm
    const persistedCalls = parseInt(sessionStorage.getItem(STORAGE_CALLS_KEY) || '0', 10) || 0
    const state = {
      permission: persistedPerm,
      requestCalls: persistedCalls,
      shown: []
    }
    window.__TEST_NOTIFICATIONS__ = state

    function MockNotification(title, options = {}) {
      state.shown.push({
        title: String(title || ''),
        body: String(options.body || ''),
        tag: String(options.tag || '')
      })
    }
    Object.defineProperty(MockNotification, 'permission', {
      get: () => state.permission,
      configurable: true
    })
    MockNotification.requestPermission = async () => {
      state.requestCalls += 1
      state.permission = 'granted'
      sessionStorage.setItem(STORAGE_CALLS_KEY, String(state.requestCalls))
      sessionStorage.setItem(STORAGE_PERM_KEY, 'granted')
      return 'granted'
    }
    window.Notification = MockNotification
  }
}

async function run() {
  const server = await startPreviewServer(4191)
  let browser

  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP OWNER: Setup Camden Notify Cycles & publish menu
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await setupAndPublishShop(shopPage, server.baseUrl, {
      shopId: 'shop_camden_notify_cycles',
      shopName: 'Camden Notify Cycles',
      owner: 'Alex',
      phone: '+44 20 7946 0901',
      hours: 'Mon-Sat 9:00-18:00',
      geohash: 'gcpvj0du',
      serviceTitle: 'Full Safety Service',
      itemPrice: '10',
      labourPrice: '50'
    })

    // ------------------------------------------------------------------
    // 2. CUSTOMER WITH NOTIFICATIONS OFF ('default'):
    //    Saves job -> prompted for Bike Ready alert -> grants permission ->
    //    taken to /notifications where all toggles default ON -> disables
    //    AwaitingCustomer & keeps Ready + Messages ON -> returns to job!
    // ------------------------------------------------------------------
    const custCtx = await browser.newContext()
    await custCtx.addInitScript(installMockNotificationScript(), 'default')
    const custPage = await custCtx.newPage()
    custPage.setDefaultTimeout(20000)
    await custPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.evaluate(() => localStorage.setItem('bikefix_use_firestore_emulator', 'true'))

    await onboardRole(custPage, server.baseUrl, 'customer', 'Jamie Notifications')
    await custPage.goto(`${server.baseUrl}/jobs/new?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="create-job-panel"]')
    await selectBookingShop(custPage, 'shop_camden_notify_cycles')
    await custPage.fill('#new-bike-make', 'Trek')
    await custPage.fill('#new-bike-model', 'Domane SL5')
    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-10 10:00')
    await custPage.click('[data-testid="btn-save-new-job"]')

    // Prompt must appear asking whether to alert when bike is ready (not yet on /notifications)
    await custPage.waitForSelector('[data-testid="notification-optin-prompt"]')
    assert.equal(new URL(custPage.url()).pathname, '/jobs')

    // Click "Yes, Alert Me" -> calls Notification.requestPermission() -> redirects straight to /notifications!
    await custPage.click('[data-testid="btn-enable-ready-notifications"]')
    await custPage.waitForFunction(() => window.location.pathname === '/notifications', {
      timeout: 15000
    })
    await custPage.waitForSelector('[data-testid="notifications-view"]')

    const defaultPrefsState = await custPage.evaluate(() => ({
      requestCalls: window.__TEST_NOTIFICATIONS__?.requestCalls || 0,
      permissionAttr: document
        .querySelector('[data-testid="browser-notification-status"]')
        ?.getAttribute('data-permission'),
      ready: Boolean(document.querySelector('[data-testid="pref-notif-ready"]')?.checked),
      awaitingCustomer: Boolean(
        document.querySelector('[data-testid="pref-notif-awaiting-customer"]')?.checked
      ),
      messages: Boolean(document.querySelector('[data-testid="pref-notif-messages"]')?.checked),
      bookingUpdates: Boolean(
        document.querySelector('[data-testid="pref-notif-booking-updates"]')?.checked
      )
    }))
    assert.equal(defaultPrefsState.requestCalls, 1, 'Must call browser Notification.requestPermission()')
    assert.equal(defaultPrefsState.permissionAttr, 'granted')
    assert.equal(defaultPrefsState.ready, true, 'Ready alert must default ON')
    assert.equal(defaultPrefsState.awaitingCustomer, true, 'AwaitingCustomer alert must default ON')
    assert.equal(defaultPrefsState.messages, true, 'Messages alert must default ON')
    assert.equal(defaultPrefsState.bookingUpdates, true, 'Booking updates alert must default ON')

    // Save preferences & return to ticket
    await custPage.click('[data-testid="btn-save-notification-prefs"]')
    await custPage.waitForFunction(() => window.location.pathname.startsWith('/jobs/job_'))

    // ------------------------------------------------------------------
    // 3. CUSTOMER WITH NOTIFICATIONS ALREADY ON ('granted'):
    //    Saving a second job goes straight to /notifications without re-asking!
    //    Customer unchecks AwaitingCustomer, keeps Ready & Messages ON!
    // ------------------------------------------------------------------
    await custPage.goto(`${server.baseUrl}/jobs/new?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="create-job-panel"]')
    await selectBookingShop(custPage, 'shop_camden_notify_cycles')
    await custPage.fill('#new-bike-make', 'Brompton')
    await custPage.fill('#new-bike-model', 'M6L')
    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-11 11:00')
    await custPage.click('[data-testid="btn-save-new-job"]')

    await custPage.waitForFunction(() => window.location.pathname === '/notifications', {
      timeout: 15000
    })
    assert.equal(
      await custPage.evaluate(() => window.__TEST_NOTIFICATIONS__?.requestCalls || 0),
      1,
      'Must NOT re-prompt requestPermission when notifications are already granted'
    )

    // Uncheck AwaitingCustomer so we prove preference filtering works end-to-end
    await custPage.uncheck('[data-testid="pref-notif-awaiting-customer"]')
    await custPage.click('[data-testid="btn-save-notification-prefs"]')
    await custPage.waitForFunction(() => window.location.pathname.startsWith('/jobs/job_'))

    // Clear booking-decision notifications if any, track live alerts for M6L
    const m6lJobId = new URL(custPage.url()).pathname.split('/').pop()
    await custPage.evaluate(() => {
      if (window.__TEST_NOTIFICATIONS__) window.__TEST_NOTIFICATIONS__.shown = []
    })

    // ------------------------------------------------------------------
    // 4. SHOP OWNER ACCEPTS, SETS AwaitingCustomer (SUPPRESSED),
    //    SENDS CHAT MESSAGE (NOTIFIED), AND MARKS Ready (NOTIFIED)!
    // ------------------------------------------------------------------
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForFunction(
      (id) => (window.HabitualCore?.state?.jobs || []).some((j) => j.id === id),
      m6lJobId,
      { timeout: 15000 }
    )
    await shopPage.goto(`${server.baseUrl}/jobs/${encodeURIComponent(m6lJobId)}?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await openJobMore(shopPage)
    await shopPage.waitForSelector('[data-testid="btn-accept-job"]')
    await shopPage.click('[data-testid="btn-accept-job"]')
    await shopPage.waitForFunction(
      () => document.querySelector('[data-testid="shop-booking-decision-panel"]') === null
    )

    // Move to AwaitingCustomer -> must NOT fire browser Notification (customer turned it off)
    await selectJobDetailStatus(shopPage, 'AwaitingCustomer')
    await custPage.waitForFunction(
      () =>
        document.querySelector('[data-testid="job-current-status"]')?.textContent?.trim() ===
        'AwaitingCustomer',
      { timeout: 15000 }
    )
    const afterAwaiting = await custPage.evaluate(() => window.__TEST_NOTIFICATIONS__.shown)
    assert.equal(
      afterAwaiting.some((n) => n.title.includes('Reply Needed')),
      false,
      'AwaitingCustomer browser Notification must be suppressed when unchecked'
    )

    // Send chat message -> must fire browser Notification (Messages is ON)
    await shopPage.fill('#chat-msg-input', 'Hi Jamie, new rear cable fitted — all good?')
    await shopPage.click('#btn-send-chat')
    await custPage.waitForFunction(
      () =>
        (window.__TEST_NOTIFICATIONS__?.shown || []).some((n) =>
          n.body.includes('new rear cable fitted')
        ),
      { timeout: 15000 }
    )

    // Mark Ready -> must fire browser Notification (Ready is ON)
    await selectJobDetailStatus(shopPage, 'Ready')
    await custPage.waitForFunction(
      () =>
        (window.__TEST_NOTIFICATIONS__?.shown || []).some((n) =>
          n.title.includes('Bike Ready: Brompton M6L')
        ),
      { timeout: 15000 }
    )

    console.log(
      'PASS: e2e-customer-notifications-emulator (Ready notification prompt -> requestPermission -> /notifications default all-ON -> preference persistence & Ready/Messages vs disabled AwaitingCustomer browser alerts!)'
    )
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-customer-notifications-emulator:', err)
  process.exit(1)
})
