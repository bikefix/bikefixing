/**
 * Adapted from Bikefix's original security privacy test.
 * and test-advanced-flows-emulator-playwright.js for Bikefix.
 *
 * Verifies in a real Chromium browser:
 * 1. Zero-Knowledge Network Isolation: outbound Firestore payloads never contain plaintext secrets.
 * 2. XSS Prevention: HTML/script payloads in bike/part/job fields never execute.
 * 3. Receptionist workflow: Customer Name & Phone at top of Add Job, finishing links bike phone,
 *    handover marks Collected.
 * 4. Parts CSV import, Parts search, and inline editing of bikes, parts, and jobs.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  selectJobDetailStatus
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function run() {
  const server = await startPreviewServer(4177)
  let browser
  try {
    browser = await chromium.launch({ headless: true })
    const { context, page } = await createEmulatorPage(browser)

    // Track outbound Firestore requests for Zero-Knowledge check
    const outboundBodies = []
    page.on('request', (req) => {
      if (req.url().includes('127.0.0.1:8080') && req.postData()) {
        outboundBodies.push(req.postData())
      }
    })

    // 1. Onboard as Receptionist
    await onboardRole(page, server.baseUrl, 'receptionist', 'Sam Reception')

    // Verify Customer Name & Phone are the top fields in Receptionist Add Job
    await page.click('#btn-toggle-create')
    const topOrderOk = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="create-job-panel"]')
      const inputs = Array.from(panel.querySelectorAll('input, select'))
      const nameIdx = inputs.findIndex((el) => el.id === 'new-customer-name')
      const phoneIdx = inputs.findIndex((el) => el.id === 'new-customer-phone')
      const makeIdx = inputs.findIndex((el) => el.id === 'new-bike-make')
      return nameIdx >= 0 && phoneIdx > nameIdx && phoneIdx < makeIdx
    })
    assert.ok(topOrderOk, 'Expected Customer Name & Phone at top of Receptionist Add Job')
    await page.click('#btn-cancel-create')

    // 2. Add a bike with phone number and XSS attempt in notes from the customer garage
    await page.click('#btn-switch-role')
    await page.waitForSelector('#onboarding-display-name')
    await page.fill('#onboarding-display-name', 'Test Customer')
    await page.click('#btn-choose-customer')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="active-role-badge"]')?.textContent.includes('Cyclist')
    )

    const xssPayload = '"/><img src=x onerror="window.__XSS_PWNED__=true">'
    await page.click('[data-testid="btn-add-bike"]')
    await page.fill('#bike-form-make', 'Brompton')
    await page.fill('#bike-form-model', 'T Line')
    await page.fill('#bike-form-owner', 'Secret VIP Customer')
    await page.fill('#bike-form-phone', '+44 7700 900999')
    await page.fill('#bike-form-notes', xssPayload)
    await page.click('[data-testid="btn-save-bike"]')

    await page.waitForFunction(() =>
      document.querySelector('[data-testid="bikes-list-section"]')?.textContent.includes('Brompton T Line')
    )

    // Inline edit the bike
    await page.click('[data-action="edit-bike"]')
    await page.fill('[id^="edit-bike-model-"]', 'T Line Urban')
    await page.click('[data-action="save-edit-bike"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="bikes-list-section"]')?.textContent.includes('Brompton T Line Urban')
    )

    // Return to the front-desk role for workshop-only flows.
    await page.click('#btn-switch-role')
    await page.waitForSelector('#onboarding-display-name')
    await page.fill('#onboarding-display-name', 'Sam Reception')
    await page.click('#btn-choose-receptionist')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="active-role-badge"]')?.textContent.includes('Receptionist')
    )

    // 3. Parts CSV Import, Search, and Inline Edit
    await page.click('[data-testid="btn-parts-catalogue"]')
    const csvContent = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode',
      'CSV_P1,Tyres - 349,Schwalbe,Marathon Plus 16 x 1 3/8,22,42,10,,0,CYDV1x7Z,BOH311,,,',
      'CSV_P2,Transmission - Chains,KMC,"X10, Silver/Grey",13.75,28,0,,0,RJC123x72,K99A,,,',
      'BLANK_ROW,,,,0,0,0,,0,,,,,'
    ].join('\r\n')

    await page.setInputFiles('[data-testid="parts-csv-file"]', {
      name: 'parts.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csvContent, 'utf8')
    })

    await page.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Marathon Plus 16 x 1 3/8')
    )

    // Search parts by supplier part no
    await page.fill('[data-testid="parts-search-input"]', 'K99A')
    await page.waitForFunction(() => {
      const rows = document.querySelectorAll('[data-catalogue-part-id]')
      return rows.length === 1 && rows[0].textContent.includes('X10, Silver/Grey')
    })

    // Edit the searched part inline
    await page.click('[data-testid="btn-edit-part-CSV_P2"]')
    await page.fill('#cat-part-item-price', '31')
    await page.click('[data-testid="btn-save-catalogue-part"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-catalogue-part-id="CSV_P2"]')?.textContent.includes('31.00')
    )
    await page.click('#btn-close-parts-catalogue')

    // 4. Create a job for the bike, edit it, mark Ready, share it (check zero-knowledge), then mark Collected
    await page.click('[data-testid="btn-new-job"]')
    await page.waitForSelector('#new-job-bike-select')
    const savedBikeId = await page.evaluate(
      () =>
        (window.HabitualCore?.state?.bikes || []).find((b) => b.model === 'T Line Urban')?.id || ''
    )
    assert.ok(savedBikeId, 'Expected saved Brompton T Line Urban bike ID')
    await page.selectOption('#new-job-bike-select', savedBikeId)
    await page.fill('#new-job-notes', 'Super Secret Repair')
    await page.click('[data-testid="btn-save-new-job"]')

    await page.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Super Secret Repair')
    )

    // Click anywhere on the job card to open JobView, then edit notes & mark Ready
    await page.click('.job-card .job-card-body')
    await page.waitForSelector('[data-testid="btn-toggle-detail-edit"]')
    await page.click('[data-testid="btn-toggle-detail-edit"]')
    await page.fill('#detail-edit-notes', 'Updated job notes for reception')
    await page.click('#btn-save-detail-job-fields')
    await selectJobDetailStatus(page, 'Ready')

    await page.waitForFunction(() => {
      const detailTxt = document.querySelector('.job-detail-view')?.textContent || ''
      return (
        detailTxt.includes('Updated job notes for reception') &&
        detailTxt.includes('+44 7700 900999') &&
        detailTxt.includes('Ready')
      )
    })

    // Share job from JobView to trigger outbound Firestore Emulator request
    await page.click('#btn-enable-job-share')
    await page.waitForSelector('[data-testid="job-detail-tracking-qr"]')
    await new Promise((r) => setTimeout(r, 600))

    // Verify Zero-Knowledge: outbound Firestore payloads must never leak plaintext secrets
    assert.ok(outboundBodies.length > 0, 'Expected at least one outbound Firestore request')
    for (const body of outboundBodies) {
      assert.ok(!body.includes('Secret VIP Customer'), 'Outbound Firestore body leaked customer name')
      assert.ok(!body.includes('Super Secret Repair'), 'Outbound Firestore body leaked initial job notes')
      assert.ok(!body.includes('Updated job notes for reception'), 'Outbound Firestore body leaked updated job notes')
      assert.ok(!body.includes('+44 7700 900999'), 'Outbound Firestore body leaked phone number')
    }

    // Hand over & mark Collected, then confirm it disappears from Receptionist active /jobs list
    await selectJobDetailStatus(page, 'Collected')
    await page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="job-current-status"]')?.textContent || '').trim() ===
        'Collected'
    )
    await page.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() => {
      const jobs = document.querySelector('[data-testid="jobs-list"]')
      return (
        jobs &&
        !jobs.textContent.includes('Updated job notes for reception') &&
        !jobs.textContent.includes('Brompton T Line Urban')
      )
    })

    // Verify XSS never executed
    const xssPwned = await page.evaluate(() => Boolean(window.__XSS_PWNED__))
    assert.equal(xssPwned, false, 'XSS payload must never execute')

    console.log('PASS: e2e-security-privacy-emulator (Zero-Knowledge + XSS + Receptionist + CSV + Search + Inline Edit)')
    await context.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-security-privacy-emulator:', err)
  process.exit(1)
})
