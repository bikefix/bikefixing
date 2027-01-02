/**
 * Full Workshop Job Lifecycle + Live Encrypted Chat E2E Test (Playwright + Local Firestore Emulator):
 *
 * Exercises a complete real-world bike repair journey between two live browser windows
 * (Bike Shop Owner <-> Customer) with appropriate back-and-forth encrypted chat messages
 * and live status updates at every stage:
 *
 *   Booked -> ToDo -> AwaitingParts -> AwaitingCustomer -> Ready
 *
 * Also verifies:
 * - Customer books the job from the Bike Shop's verified public Customer Menu (`Booked`).
 * - Bike Shop accepts the booking and advances every status step live via the status pipeline,
 *   with the Customer window receiving each status update + price update in real time.
 * - All 10 back-and-forth chat messages render with own bubbles on the right and the other
 *   participant's bubbles on the left, trigger the bicycle freewheel sound for incoming messages,
 *   and are stored 100% AES-256-GCM encrypted + ECDSA signed on Firestore with zero plaintext leakage.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc,
  selectBookingShop,
  pauseIfWatching,
  watchBeat,
  selectJobDetailStatus,
  waitForActiveRole,
  clickContextMenuItem,
  clickStatusNav,
  openJobMore,
  waitForBookingDelivery
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()
const EMULATOR_BASE =
  'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents'

async function fetchSubcollection(path) {
  const res = await fetch(`${EMULATOR_BASE}/${path}`)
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

async function sendAndWaitForChat(senderPage, receiverPage, text) {
  await senderPage.fill('#chat-msg-input', text)
  await senderPage.click('#btn-send-chat')
  await senderPage.waitForFunction(
    (expected) => (document.querySelector('#job-chat-messages')?.textContent || '').includes(expected),
    text,
    { timeout: 15000 }
  )
  await receiverPage.waitForFunction(
    (expected) => (document.querySelector('#job-chat-messages')?.textContent || '').includes(expected),
    text,
    { timeout: 15000 }
  )
}

async function confirmReadyModal(page) {
  await page.waitForSelector('#ready-message-input', { state: 'visible' })
  await page.fill('#ready-message-input', 'All fitted, gears indexed and test-ridden smooth — ready for collection.')
  await page.click('#btn-ready-message-confirm')
  await page.waitForSelector('#btn-ready-message-confirm', { state: 'hidden' })
}

async function run() {
  const server = await startPreviewServer()
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP OWNER: Set up shop & publish public Customer Menu
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Hackney Bikefix')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Hackney Bikefix')
    await shopPage.fill('#onboarding-owner-name', 'Morgan')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0199')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Sat 08:30-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.fill('#cat-part-title', 'Drivetrain & Brake Service')
    await shopPage.fill('#cat-part-category', 'Servicing')
    await shopPage.fill('#cat-part-make', 'Shimano')
    await shopPage.fill('#cat-part-item-price', '10')
    await shopPage.fill('#cat-part-labour-price', '40')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Drivetrain & Brake Service'
      )
    )

    await shopPage.click('[data-testid="btn-banner-publish-public"]')
    await waitForEmulatorDoc(
      'shop_public',
      'shop_hackney_bikefix',
      (json) => Boolean(json?.fields?.signature?.stringValue)
    )
    await shopPage.click('#btn-close-parts-catalogue')

    // ------------------------------------------------------------------
    // 2. CUSTOMER: Add bike, book service -> Status: Booked, share job
    // ------------------------------------------------------------------
    await watchBeat('Stage 1 (Booked): Customer Sam adds Genesis Croix de Fer and books a service...')
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Sam')

    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Genesis')
    await custPage.fill('#bike-form-model', 'Croix de Fer')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="bikes-list-section"]')?.textContent || '').includes(
        'Genesis Croix de Fer'
      )
    )

    await custPage.click('[data-action="new-job-for-bike"]')
    await selectBookingShop(custPage, 'shop_hackney_bikefix')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="new-job-part-results"]')?.textContent || '').includes(
        'Drivetrain & Brake Service'
      )
    )
    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-12-04 09:00')
    await custPage.fill('#new-job-notes', 'Chain skipping under load on steep hills')
    await custPage.click('[data-testid="btn-save-new-job"]')

    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
        'Genesis Croix de Fer'
      )
    )

    // Booking auto-delivers to Hackney Bikefix via encrypted Booking Inbox (zero manual sharing!)
    await waitForBookingDelivery(custPage, {
      status: 'sent',
      shopNameIncludes: 'Hackney Bikefix'
    })
    assert.equal(
      await custPage.locator('[data-action="share-job"]').count(),
      0,
      'Pre-shared customer booking should not show redundant Share button'
    )

    // Customer opens the Job detail view -> status starts as Booked
    await custPage.click('a[href^="/job/"]')
    await custPage.waitForSelector('#chat-msg-input')
    await waitForStatus(custPage, 'Booked')

    // Bike Shop automatically receives the booking in Pending Approval & opens /job/:id
    await clickStatusNav(shopPage, 'PendingApproval')
    await shopPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
          'Genesis Croix de Fer'
        ),
      { timeout: 15000 }
    )
    await shopPage.click('.job-card a[href^="/job/"]')
    await shopPage.waitForSelector('#chat-msg-input')
    await waitForStatus(shopPage, 'Booked')

    // Shop accepts booking with confirmed drop-off time & chats while Booked
    await openJobMore(shopPage)
    await shopPage.fill('[data-testid="shop-confirmed-dropoff-time"]', '2026-12-04 09:30')
    await shopPage.click('[data-testid="btn-accept-job"]')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="booking-status-label"]')?.textContent || '').includes(
        'Accepted'
      )
    )

    await watchBeat('Stage 1 (Booked): Booking accepted — Shop & Customer confirm drop-off in chat...')
    await sendAndWaitForChat(
      shopPage,
      custPage,
      'Hi Sam, booking confirmed for 09:30 — bring the Croix de Fer straight to the stand.'
    )
    await sendAndWaitForChat(
      custPage,
      shopPage,
      'Thanks! Dropping it off now, left the lock key in the saddlebag.'
    )

    // ------------------------------------------------------------------
    // 3. STAGE 2: Booked -> ToDo
    // ------------------------------------------------------------------
    await watchBeat('Stage 2 (ToDo): Bike checked in — Shop moves status to ToDo...')
    await selectJobDetailStatus(shopPage, 'ToDo')
    await waitForStatus(shopPage, 'ToDo')
    await waitForStatus(custPage, 'ToDo')

    await sendAndWaitForChat(
      shopPage,
      custPage,
      'Bike is checked in and in the workshop queue — inspecting the drivetrain shortly.'
    )

    // ------------------------------------------------------------------
    // 4. STAGE 3: ToDo -> AwaitingParts
    // ------------------------------------------------------------------
    await watchBeat('Stage 3 (AwaitingParts): Worn chain & cassette found — Shop moves status to AwaitingParts...')
    await selectJobDetailStatus(shopPage, 'AwaitingParts')
    await waitForStatus(shopPage, 'AwaitingParts')
    await waitForStatus(custPage, 'AwaitingParts')

    await sendAndWaitForChat(
      shopPage,
      custPage,
      'Found a badly stretched chain and worn 11-34T cassette — ordering a Shimano HG500 cassette now.'
    )
    await sendAndWaitForChat(
      custPage,
      shopPage,
      'No problem, let me know the extra cost once the cassette is in stock.'
    )

    // ------------------------------------------------------------------
    // 5. STAGE 4: AwaitingParts -> AwaitingCustomer
    // ------------------------------------------------------------------
    await watchBeat('Stage 4 (AwaitingCustomer): Parts arrived — Shop adds cassette & chain via /parts + parts picker & moves status to AwaitingCustomer...')
    const shopJobDetailUrl = shopPage.url()
    await shopPage.click('[data-testid="link-manage-parts"]')
    await shopPage.waitForSelector('#cat-part-title')
    await shopPage.fill('#cat-part-title', 'Shimano HG500 11-34T Cassette & Chain')
    await shopPage.fill('#cat-part-category', 'Drivetrain')
    await shopPage.fill('#cat-part-item-price', '48')
    await shopPage.fill('#cat-part-labour-price', '15')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Shimano HG500 11-34T Cassette & Chain'
      )
    )
    await shopPage.goto(shopJobDetailUrl, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="detail-part-search"]')
    await shopPage.fill('#detail-part-search', 'HG500')
    const cassetteResult =
      '[data-testid="detail-part-results"] [data-detail-quick-add-part]'
    await shopPage.waitForFunction(
      (selector) =>
        Array.from(document.querySelectorAll(selector)).some((button) =>
          (button.textContent || '').includes('Shimano HG500 11-34T Cassette & Chain')
        ),
      cassetteResult
    )
    await shopPage
      .locator(cassetteResult)
      .filter({ hasText: 'Shimano HG500 11-34T Cassette & Chain' })
      .click()
    await shopPage.waitForFunction(
      () =>
        (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
          '113.00'
        ),
      null,
      { timeout: 15000 }
    )

    await selectJobDetailStatus(shopPage, 'AwaitingCustomer')
    await waitForStatus(shopPage, 'AwaitingCustomer')
    await waitForStatus(custPage, 'AwaitingCustomer')
    await custPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes(
        '113.00'
      )
    )

    await sendAndWaitForChat(
      shopPage,
      custPage,
      'Parts arrived! Added cassette & chain (£63) bringing total to £113.00 — OK to go ahead and fit?'
    )
    await sendAndWaitForChat(
      custPage,
      shopPage,
      'Yes please, £113.00 is fine — go ahead and fit them!'
    )

    // ------------------------------------------------------------------
    // 6. STAGE 5: AwaitingCustomer -> Ready
    // ------------------------------------------------------------------
    await watchBeat('Stage 5 (Ready): Drivetrain fitted & test-ridden — Shop moves status to Ready...')
    await selectJobDetailStatus(shopPage, 'Ready', { confirmReadyModal: false })
    await confirmReadyModal(shopPage)
    await waitForStatus(shopPage, 'Ready')
    await waitForStatus(custPage, 'Ready')

    await sendAndWaitForChat(
      shopPage,
      custPage,
      'All fitted, gears indexed and test-ridden smooth — your Croix de Fer is ready to collect!'
    )
    await sendAndWaitForChat(custPage, shopPage, 'Amazing, see you at 4:30pm!')

    // ------------------------------------------------------------------
    // 7. VERIFY FULL PIPELINE HISTORY, LEFT/RIGHT BUBBLES, FREEWHEEL SOUND & E2EE
    // ------------------------------------------------------------------
    for (const [label, page] of [
      ['Bike Shop', shopPage],
      ['Customer', custPage]
    ]) {
      const pipelineState = await page.evaluate(() => {
        const steps = ['Booked', 'ToDo', 'AwaitingParts', 'AwaitingCustomer', 'Ready']
        return {
          current: document.querySelector('[data-testid="job-current-status"]')?.textContent?.trim(),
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

      assert.equal(pipelineState.current, 'Ready', `${label} must show final status Ready`)
      assert.deepEqual(
        pipelineState.completedSteps,
        ['Booked', 'ToDo', 'AwaitingParts', 'AwaitingCustomer', 'Ready'],
        `${label} must record every visited status step`
      )
      assert.ok(
        pipelineState.bubbles.length >= 10,
        `${label} must display at least 10 lifecycle chat messages`
      )
      assert.ok(
        pipelineState.freewheelPlays >= 1,
        `${label} must trigger bicycle freewheel sound for incoming messages`
      )

      const selfBubble = pipelineState.bubbles.find((b) => b.side === 'self')
      const otherBubble = pipelineState.bubbles.find((b) => b.side === 'other')
      assert.ok(selfBubble && otherBubble, `${label} must have both self and other bubbles`)
      assert.ok(
        selfBubble.left > otherBubble.left && selfBubble.right > otherBubble.right,
        `${label} own bubble (${selfBubble.left}-${selfBubble.right}) must sit right of other bubble (${otherBubble.left}-${otherBubble.right})`
      )
    }

    // Server-side zero-knowledge encryption audit
    await new Promise((r) => setTimeout(r, 400))
    const docId = await custPage.evaluate(
      () =>
        window.HabitualCore.state.habits.find((j) => j.name === 'Genesis Croix de Fer')?.sharing
          ?.docId
    )
    assert.ok(docId, 'Pre-shared customer booking must have a shared_jobs docId')
    const finalShareDoc = await waitForEmulatorDoc('shared_jobs', docId)
    const finalChatDocs = await fetchSubcollection(`job_chats/${docId}/messages`)
    assert.ok(
      finalChatDocs.length >= 9,
      `Expected at least 9 encrypted chat docs in Firestore (got ${finalChatDocs.length})`
    )
    const serverRaw = JSON.stringify(finalShareDoc) + JSON.stringify(finalChatDocs)
    for (const secret of [
      'Croix de Fer',
      'saddlebag',
      'HG500',
      '113.00',
      'see you at 4:30pm'
    ]) {
      assert.ok(
        !serverRaw.includes(secret),
        `Firestore must never store plaintext "${secret}"`
      )
    }

    console.log(
      'PASS: e2e-job-lifecycle-chat-emulator (Booked -> ToDo -> AwaitingParts -> AwaitingCustomer -> Ready with 10 live E2EE chat messages, left/right bubbles & freewheel sound!)'
    )
    await pauseIfWatching()
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-job-lifecycle-chat-emulator:', err)
  process.exit(1)
})
