/**
 * E2E Test (Playwright + Local Firestore Emulator):
 * Customer books a job with a bike & a service from a Bike Shop's Customer Menu,
 * sets preferred drop-off time, shares the job with the Bike Shop, and the Bike Shop
 * rejects the job with a reason. Customer receives the live "Rejected" alert with
 * the shop's exact rejection reason.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function run() {
  const server = await startPreviewServer(4179)
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. BIKE SHOP OWNER: Setup shop, add Customer Menu service & publish
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Soho Bikeworks')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Soho Bikeworks')
    await shopPage.fill('#onboarding-owner-name', 'Maya')
    await shopPage.fill('#onboarding-shop-hours', 'Tue-Sat 9:00-17:30')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await shopPage.waitForSelector('[data-testid="active-role-badge"]')

    await shopPage.click('[data-testid="btn-parts-catalogue"]')
    await shopPage.fill('#cat-part-title', 'Wheel Build & True')
    await shopPage.fill('#cat-part-category', 'Wheels')
    await shopPage.fill('#cat-part-item-price', '0')
    await shopPage.fill('#cat-part-labour-price', '65')
    await shopPage.fill('#cat-part-cost', '0')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')

    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Wheel Build & True')
    )

    await shopPage.click('[data-testid="btn-banner-publish-public"]')
    await waitForEmulatorDoc(
      'shop_public',
      'shop_soho_bikeworks',
      (json) => Boolean(json?.fields?.signature?.stringValue)
    )

    // ------------------------------------------------------------------
    // 2. CUSTOMER: Add bike, select Soho Bikeworks, stage service,
    //    set preferred drop-off time & share job
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Taylor Cyclist')

    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Trek')
    await custPage.fill('#bike-form-model', 'Domane SL5')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="bikes-list-section"]')?.textContent.includes('Trek Domane SL5')
    )

    await custPage.click('[data-action="new-job-for-bike"]')
    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="new-job-shop-select"]')?.textContent.includes('Soho Bikeworks')
    )
    await custPage.selectOption('[data-testid="new-job-shop-select"]', 'shop_soho_bikeworks')

    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="new-job-part-results"]')?.textContent.includes('Wheel Build & True')
    )
    await custPage.click('[data-action="stage-new-job-part"]')
    await custPage.fill('[data-testid="new-job-dropoff-time"]', '2026-11-29 14:00')
    await custPage.click('[data-testid="btn-save-new-job"]')

    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Trek Domane SL5')
    )

    await custPage.click('[data-action="share-job"]')
    await custPage.waitForSelector('[data-testid="share-job-modal"]')
    const editorShareUrl = await custPage.inputValue('#share-editor-url')
    const docId = new URLSearchParams(editorShareUrl.split('?')[1]).get('col')
    assert.ok(docId, 'Expected shared docId')

    await waitForEmulatorDoc(
      'shared_jobs',
      docId,
      (json) => json?.fields?.ciphertext?.stringValue?.startsWith('ENC:')
    )
    await custPage.click('#btn-close-share-modal')

    // ------------------------------------------------------------------
    // 3. BIKE SHOP OWNER: Import customer's job and Reject it with a reason
    // ------------------------------------------------------------------
    await shopPage.click('#btn-close-parts-catalogue')
    await shopPage.click('#btn-toggle-import')
    await shopPage.fill('#import-share-link', editorShareUrl)
    await shopPage.click('#btn-confirm-import')

    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Trek Domane SL5')
    )

    const shopJobHref = await shopPage.getAttribute('.job-card a[href^="/job/"]', 'href')
    await shopPage.goto(`${server.baseUrl}${shopJobHref}`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="shop-booking-decision-panel"]')

    const reasonText = 'Fully booked this weekend — please rebook for Monday morning'
    await shopPage.fill('[data-testid="shop-rejection-reason"]', reasonText)
    await shopPage.click('[data-testid="btn-reject-job"]')

    await shopPage.waitForFunction(
      (expectedReason) => {
        const alertEl = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alertEl &&
          alertEl.getAttribute('data-booking-status') === 'rejected' &&
          alertEl.textContent.includes(expectedReason)
        )
      },
      reasonText
    )

    // ------------------------------------------------------------------
    // 4. CUSTOMER: Receives live "Rejected" alert with the shop's reason
    // ------------------------------------------------------------------
    await custPage.waitForFunction(
      (expectedReason) => {
        const alertEl = document.querySelector('[data-testid="booking-decision-alert"]')
        return (
          alertEl &&
          alertEl.getAttribute('data-booking-status') === 'rejected' &&
          alertEl.textContent.includes('Rejected') &&
          alertEl.textContent.includes(expectedReason)
        )
      },
      reasonText,
      { timeout: 15000 }
    )

    const custJobsText = await custPage.textContent('[data-testid="jobs-list"]')
    assert.ok(custJobsText.includes(reasonText), 'Customer job card should show rejection reason')

    console.log(
      'PASS: e2e-booking-reject-emulator (Bike Shop rejected booking with reason & Customer received live alert!)'
    )
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-booking-reject-emulator:', err)
  process.exit(1)
})
