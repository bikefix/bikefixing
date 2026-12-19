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
  selectJobDetailStatus,
  clickContextMenuItem,
  openJobMore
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
    await page.waitForSelector('[data-testid="create-job-panel"]', { timeout: 15000 })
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

    // 2. Parts CSV Import, Search, and Inline Edit
    await clickContextMenuItem(page, 'parts')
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

    // 4. Create a job with a new bike, edit it, mark Ready, share it (check zero-knowledge), then mark Collected
    const xssPayload = '"/><img src=x onerror="window.__XSS_PWNED__=true">'
    await page.click('[data-testid="btn-new-job"]')
    await page.waitForSelector('#new-bike-make')
    // Leave bike select empty so a new workshop bike is created on save; fill in bike & customer details
    await page.fill('#new-bike-make', 'Brompton')
    await page.fill('#new-bike-model', 'T Line Urban')
    await page.fill('#new-customer-phone', '+44 7700 900999')
    await page.fill('#new-job-notes', xssPayload)
    await page.click('[data-testid="btn-save-to-booked-job"]')

    // Save to Booked opens the job page directly — edit notes & mark Ready there
    await page.waitForSelector('.job-detail-view')
    await clickContextMenuItem(page, 'edit-details')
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

    // Save to Booked already enabled sharing (Tracking QR on the job page) — the outbound
    // Firestore Emulator request carrying the encrypted job has fired by now
    await openJobMore(page)
    await page.waitForSelector('[data-testid="job-detail-tracking-qr"]')
    await new Promise((r) => setTimeout(r, 600))

    // Verify Zero-Knowledge: outbound Firestore payloads must never leak plaintext secrets
    assert.ok(outboundBodies.length > 0, 'Expected at least one outbound Firestore request')
    for (const body of outboundBodies) {
      assert.ok(!body.includes('window.__XSS_PWNED__'), 'Outbound Firestore body leaked XSS payload')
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
