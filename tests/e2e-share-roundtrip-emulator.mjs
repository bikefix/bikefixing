/**
 * Adapted from ~/habitual/tests/test-share-roundtrip-emulator-playwright.js
 * and test-firefox-chrome-readonly-emulator-playwright.js for Bikefix.
 *
 * Verifies against the real local Firestore Emulator:
 * 1. Shop Owner creates a bike (with phone) & job and shares it via Firestore Emulator.
 * 2. Customer imports the Read-Only share link (#share?col=...&pwd=...&ro=1).
 * 3. Read-Only Customer cannot edit or change status, and does not overwrite Firestore.
 * 4. Shop Owner marks the job Ready (linking the bike's phone number); Customer pulls
 *    and verifies the signed, encrypted update.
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
  const server = await startPreviewServer(4174)
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // 1. Shop Owner creates a bike with phone number and a repair job
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await onboardRole(shopPage, server.baseUrl, 'shop', 'Camden Bikefix')

    await shopPage.click('[data-testid="btn-add-bike"]')
    await shopPage.fill('#bike-form-make', 'Surly')
    await shopPage.fill('#bike-form-model', 'Long Haul Trucker')
    await shopPage.fill('#bike-form-owner', 'Sam Rider')
    await shopPage.fill('#bike-form-phone', '+44 7700 900777')
    await shopPage.click('[data-testid="btn-save-bike"]')

    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="bikes-list-section"]')?.textContent.includes('Surly Long Haul Trucker')
    )

    await shopPage.click('[data-action="new-job-for-bike"]')
    await shopPage.fill('#new-service-title', 'Full Touring Service')
    await shopPage.fill('#new-job-notes', 'Check spokes and bottom bracket')
    await shopPage.click('[data-testid="btn-save-new-job"]')

    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Full Touring Service')
    )

    // Share the job and capture the Read-Only link
    await shopPage.click('[data-action="share-job"]')
    await shopPage.waitForSelector('[data-testid="share-job-modal"]')
    const readOnlyUrl = await shopPage.inputValue('#share-customer-url')
    assert.ok(readOnlyUrl.includes('#share?col='), 'Expected #share?col= in read-only link')
    assert.ok(readOnlyUrl.includes('ro=1'), 'Expected ro=1 flag in read-only link')

    const hashParams = new URLSearchParams(readOnlyUrl.split('?')[1])
    const docId = hashParams.get('col')
    assert.ok(docId, 'Expected docId in share URL')

    const initialDoc = await waitForEmulatorDoc(
      'shared_jobs',
      docId,
      (json) => json?.fields?.ciphertext?.stringValue?.startsWith('ENC:')
    )
    const initialCipher = initialDoc.fields.ciphertext.stringValue
    assert.ok(!initialCipher.includes('Surly'), 'Ciphertext must not leak plaintext bike make')
    assert.ok(!initialCipher.includes('Sam Rider'), 'Ciphertext must not leak customer name')

    // Close share modal on Shop page
    await shopPage.click('#btn-close-share-modal')

    // 2. Customer imports the Read-Only link on a separate browser context
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Sam Rider')

    await custPage.click('#btn-toggle-import')
    await custPage.fill('#import-share-link', readOnlyUrl)
    await custPage.click('#btn-confirm-import')

    await custPage.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Surly Long Haul Trucker')
    )

    // Verify Read-Only enforcement in UI: no status select, no edit job button
    const custEditBtn = await custPage.$('[data-action="edit-job"]')
    const custStatusSelect = await custPage.$('[data-action="change-status"]')
    assert.equal(custEditBtn, null, 'Read-only viewer must not see Edit Job button')
    assert.equal(custStatusSelect, null, 'Read-only viewer must not see status dropdown')

    // Verify Read-Only viewer did not overwrite the Firestore document
    const docAfterReadOnly = await waitForEmulatorDoc('shared_jobs', docId)
    assert.equal(
      docAfterReadOnly.fields.ciphertext.stringValue,
      initialCipher,
      'Read-only import must not overwrite owner ciphertext in Firestore'
    )

    // 3. Shop Owner updates the job status to Ready -> pushes new encrypted snapshot
    await shopPage.selectOption('[data-action="change-status"]', 'Ready')

    await waitForEmulatorDoc(
      'shared_jobs',
      docId,
      (json) =>
        json?.fields?.ciphertext?.stringValue?.startsWith('ENC:') &&
        json.fields.ciphertext.stringValue !== initialCipher
    )

    // 4. Customer re-imports / syncs the updated shared job and sees Ready status + phone
    await custPage.click('#btn-toggle-import')
    await custPage.fill('#import-share-link', readOnlyUrl)
    await custPage.click('#btn-confirm-import')

    await custPage.waitForFunction(() => {
      const jobsList = document.querySelector('[data-testid="jobs-list"]')
      return (
        jobsList &&
        jobsList.textContent.includes('Ready') &&
        jobsList.textContent.includes('+44 7700 900777')
      )
    })

    console.log('PASS: e2e-share-roundtrip-emulator (Read-Only enforcement + live Firestore round-trip)')
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-share-roundtrip-emulator:', err)
  process.exit(1)
})
