/**
 * Full front-of-shop job journey E2E (Playwright + Firestore Emulator):
 *
 *   Customers list -> pick a customer with their bike -> book it in
 *   -> add catalogue parts -> save to To-Do
 *   -> mark one part as needing ordering -> ordered -> arrived
 *   -> move to Ready -> add a lock to the job
 *   -> move to Collected (auto sign-off) -> open invoice -> mark as Paid
 *
 * This is the "receptionist at the front desk" path: it exercises the customer
 * directory, the prefilled new-job form, the waiting-parts state machine, the
 * editable-while-Ready behaviour (adding a lock at collection) and the invoice.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  setupAndPublishShop,
  selectJobDetailStatus,
  pauseIfWatching,
  watchBeat
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

const SHOP_NAME = 'Riverside Bikefix'
const SHOP_ID = 'shop_riverside_bikefix'

const CUSTOMERS = [
  {
    id: 'cust_amy_adams',
    name: 'Amy Adams',
    phone: '07700 900101',
    email: 'amy.adams@example.com',
    bikeId: 'bike_amy_brompton',
    make: 'Brompton',
    model: 'C Line'
  },
  {
    id: 'cust_ben_baker',
    name: 'Ben Baker',
    phone: '07700 900102',
    email: 'ben.baker@example.com',
    bikeId: 'bike_ben_allez',
    make: 'Specialized',
    model: 'Allez'
  },
  {
    id: 'cust_cara_clark',
    name: 'Cara Clark',
    phone: '07700 900103',
    email: 'cara.clark@example.com',
    bikeId: 'bike_cara_fx3',
    make: 'Trek',
    model: 'FX 3'
  }
]

async function waitForStatus(page, expectedStatus) {
  await page.waitForFunction(
    (st) =>
      document.querySelector('[data-testid="job-current-status"]')?.textContent?.trim() === st,
    expectedStatus,
    { timeout: 15000 }
  )
}

async function stageCataloguePart(page, title) {
  await page.fill('#new-job-part-search', title)
  const row = page
    .locator('#new-job-part-results [data-action="stage-new-job-part"]', { hasText: title })
    .first()
  await row.waitFor({ state: 'visible' })
  await row.click()
  await page.waitForFunction(
    (t) =>
      (document.querySelector('[data-testid="new-job-staged-parts"]')?.textContent || '').includes(
        t
      ),
    title
  )
}

/**
 * Right-clicks a service row and chooses "Waiting for this part". The part is added
 * awaiting in "Needs order" state, but the job stays in To-Do until every awaited
 * part is ordered.
 */
async function markPartWaiting(page, title) {
  const row = page.locator('.services-table tr.service-row-editable', { hasText: title }).first()
  await row.waitFor({ state: 'visible' })
  await row.click({ button: 'right' })
  await page.waitForSelector('[data-testid="service-context-awaiting"]', { state: 'visible' })
  await page.click('[data-testid="service-context-awaiting"]')
  // Job stays in To-Do while any awaited part still needs ordering.
  await page.waitForFunction(
    () => document.querySelector('[data-testid="awaiting-part-status"]')?.value === 'needs_order'
  )
}

async function setAwaitingPartStatus(page, expectedValue, nextValue) {
  const select = page.locator('[data-testid="awaiting-part-status"]')
  await select.waitFor({ state: 'visible' })
  assert.equal(await select.inputValue(), expectedValue)
  await select.selectOption(nextValue)
  await page.waitForFunction(
    (val) => document.querySelector('[data-testid="awaiting-part-status"]')?.value === val,
    nextValue
  )
}

async function addCustomPart(page, { title, itemPrice, labourPrice }) {
  await page.click('#detail-part-results [data-action="open-other-part"]')
  await page.waitForSelector('#detail-other-name', { state: 'visible' })
  await page.fill('#detail-other-name', title)
  await page.fill('#detail-other-item-price', String(itemPrice))
  await page.fill('#detail-other-labour-price', String(labourPrice))
  await page.click('[data-action="detail-add-other-part"]')
  await page.waitForFunction(
    (t) => (document.querySelector('.services-table')?.textContent || '').includes(t),
    title
  )
}

async function run() {
  const server = await startPreviewServer()
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP: onboard, add catalogue parts & publish
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await setupAndPublishShop(shopPage, server.baseUrl, {
      shopId: SHOP_ID,
      shopName: SHOP_NAME,
      owner: 'Rana',
      serviceTitle: 'Brake Pads & Fit',
      itemPrice: '15',
      labourPrice: '20'
    })

    // Second catalogue part so the receptionist has a real "parts" list to choose from.
    await shopPage.evaluate(async () => {
      const core = window.HabitualCore
      await core.savePart({
        id: 'part_chain_cassette',
        shopId: core.getActiveShopId(),
        title: 'Chain & Cassette',
        category: 'Drivetrain',
        itemPrice: 45,
        labourPrice: 15
      })
    })

    // ------------------------------------------------------------------
    // 2. CUSTOMERS: seed the directory (3 customers, each with their bike)
    // ------------------------------------------------------------------
    await shopPage.evaluate(async (people) => {
      const core = window.HabitualCore
      for (const p of people) {
        await core.saveCustomer({ id: p.id, name: p.name, phone: p.phone, email: p.email })
        await core.saveBike({
          id: p.bikeId,
          make: p.make,
          model: p.model,
          customerId: p.id,
          phone: p.phone,
          customer: { name: p.name, phone: p.phone, email: p.email }
        })
      }
    }, CUSTOMERS)

    await watchBeat('Customers: opening the customer directory to book in Amy with her Brompton...')
    await shopPage.goto(`${server.baseUrl}/customers?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="customers-list"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="customers-list"]')?.textContent || '').includes(
        'Amy Adams'
      )
    )
    for (const p of CUSTOMERS) {
      assert.ok(
        (await shopPage.textContent('[data-testid="customers-list"]')).includes(p.name),
        `Customer directory should list ${p.name}`
      )
    }

    // Expand Amy's card and book in her specific bike (not just the customer).
    await shopPage.click(`[data-testid="btn-customer-details-${CUSTOMERS[0].id}"]`)
    const bookBikeBtn = `[data-action="book-in-customer-bike"][data-bike-id="${CUSTOMERS[0].bikeId}"]`
    await shopPage.waitForSelector(bookBikeBtn, { state: 'visible' })
    await shopPage.click(bookBikeBtn)
    await shopPage.waitForFunction(() => window.location.pathname === '/jobs/new')

    // ------------------------------------------------------------------
    // 3. NEW JOB: prefilled with the customer + their bike, add parts -> To-Do
    // ------------------------------------------------------------------
    await shopPage.waitForSelector('#new-job-part-search')
    assert.equal(
      await shopPage.inputValue('#new-bike-make'),
      CUSTOMERS[0].make,
      'Booking from the customer directory should prefill their bike make'
    )
    assert.equal(await shopPage.inputValue('#new-bike-model'), CUSTOMERS[0].model)

    await stageCataloguePart(shopPage, 'Brake Pads & Fit')
    await stageCataloguePart(shopPage, 'Chain & Cassette')
    const staged = await shopPage.textContent('[data-testid="new-job-staged-parts"]')
    assert.ok(staged.includes('Brake Pads & Fit'), 'Brake Pads & Fit should be staged')
    assert.ok(staged.includes('Chain & Cassette'), 'Chain & Cassette should be staged')

    await shopPage.click('[data-testid="btn-save-to-todo-job"]')
    await shopPage.waitForFunction(() => window.location.pathname.startsWith('/job/'))
    await waitForStatus(shopPage, 'ToDo')

    // ------------------------------------------------------------------
    // 4. WAITING PARTS: needs ordering -> ordered -> arrived
    // ------------------------------------------------------------------
    await watchBeat('Parts: marking the brake pads as waiting, then ordered, then arrived...')
    await markPartWaiting(shopPage, 'Brake Pads & Fit')

    const awaitingPanel = shopPage.locator('[data-testid="job-awaiting-parts"]')
    await awaitingPanel.waitFor({ state: 'visible' })
    assert.ok(
      (await awaitingPanel.textContent()).includes('Brake Pads & Fit'),
      'Waiting-for-parts panel should show the part'
    )

    // Freshly marked waiting parts start as "Needs order".
    await setAwaitingPartStatus(shopPage, 'needs_order', 'ordered')
    await waitForStatus(shopPage, 'AwaitingParts')

    // Arrived is transient: it fills the part back into the job and returns the
    // job to the status it was in before (To-Do).
    await setAwaitingPartStatus(shopPage, 'ordered', 'arrived')
    await waitForStatus(shopPage, 'ToDo')
    await shopPage.waitForFunction(
      () => !document.querySelector('[data-testid="awaiting-parts-list"]'),
      null,
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 5. READY + add a lock at collection time (job stays editable while Ready)
    // ------------------------------------------------------------------
    await watchBeat('Ready: adding a lock to the job before the customer collects...')
    await selectJobDetailStatus(shopPage, 'Ready')
    await waitForStatus(shopPage, 'Ready')

    await addCustomPart(shopPage, { title: 'Kryptonite Lock', itemPrice: 35, labourPrice: 5 })
    const readyServices = await shopPage.textContent('.services-table')
    assert.ok(readyServices.includes('Kryptonite Lock'), 'Lock should be added to the Ready job')
    assert.ok(readyServices.includes('Brake Pads & Fit'), 'Original parts should remain on the job')

    // ------------------------------------------------------------------
    // 6. COLLECTED -> invoice opens -> mark as Paid
    // ------------------------------------------------------------------
    await watchBeat('Collected: collecting the bike, then marking the invoice as paid...')
    await selectJobDetailStatus(shopPage, 'Collected')
    await waitForStatus(shopPage, 'Collected')

    await shopPage.waitForSelector('[data-testid="completed-invoice-callout"]')
    await shopPage.click('[data-testid="btn-prominent-invoice"]')
    await shopPage.waitForSelector('[data-testid="invoice-sheet"]')

    const stampBefore = await shopPage.textContent('[data-testid="invoice-status-stamp"]')
    assert.ok(stampBefore.includes('BALANCE DUE'), 'Invoice should start unpaid')

    await shopPage.click('[data-testid="btn-quick-toggle-paid"]')
    await shopPage.waitForFunction(
      () =>
        (
          document.querySelector('[data-testid="invoice-status-stamp"]')?.textContent || ''
        ).includes('PAID'),
      null,
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 7. Persistent audit: paid invoice, no waiting parts, lock on the job
    // ------------------------------------------------------------------
    const finalState = await shopPage.evaluate(() =>
      (window.HabitualCore?.state?.jobs || []).map((j) => ({
        id: j.id,
        status: j.status,
        awaiting: Array.isArray(j.awaitingParts) ? j.awaitingParts.length : 0,
        paid: Boolean(j.invoice?.paid || j.invoice?.status === 'paid'),
        services: (j.services || []).map((s) => s.title)
      }))
    )
    const collectedJob = finalState.find((j) => j.status === 'Collected')
    assert.ok(collectedJob, 'A Collected job should exist')
    assert.equal(collectedJob.awaiting, 0, 'No parts should remain in the waiting list')
    assert.equal(collectedJob.paid, true, 'Collected job invoice should be paid')
    assert.ok(
      collectedJob.services.includes('Kryptonite Lock'),
      'The lock added while Ready should stay on the collected job'
    )

    console.log(
      'PASS: e2e-customer-parts-collection-invoice-emulator (customer+bike book-in -> parts -> needs order/ordered/arrived -> Ready + lock -> Collected -> invoice PAID)'
    )
    await pauseIfWatching()
    await shopCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-customer-parts-collection-invoice-emulator:', err)
  process.exit(1)
})
