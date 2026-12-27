/**
 * E2E Test (Real Chromium against Production `vite preview` Build):
 * Verifies core production workshop & PWA functionality:
 * 1. Production assets served cleanly: `/manifest.webmanifest`, `/sw.js`, `/parts-template.csv`.
 * 2. Mechanic To-Do Queue shows ONLY `ToDo` jobs (excludes `Booked`), allows logging
 *    parts + workshop labour on JobView, renders printable Frame Tag & Customer Receipt,
 *    and removes the job from the To-Do queue once marked `Ready`.
 * 3. Full browser reload (`page.reload()`) confirms 100% offline local persistence.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  onboardRole,
  selectJobDetailStatus,
  clickContextMenuItem,
  clickStatusNav
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function run() {
  const server = await startPreviewServer(4182)
  let browser
  try {
    // ------------------------------------------------------------------
    // 1. Verify production PWA & static template assets on HTTP
    // ------------------------------------------------------------------
    const manifestRes = await fetch(`${server.baseUrl}/manifest.webmanifest`)
    assert.equal(manifestRes.status, 200, 'Expected /manifest.webmanifest HTTP 200')
    const manifest = await manifestRes.json()
    assert.ok(manifest.name, 'Manifest must have a name')
    assert.equal(manifest.display, 'standalone', 'Manifest display should be standalone')

    const swRes = await fetch(`${server.baseUrl}/sw.js`)
    assert.equal(swRes.status, 200, 'Expected /sw.js HTTP 200')
    const swText = await swRes.text()
    assert.ok(swText.includes('self.addEventListener'), 'Service worker must register listeners')

    const csvRes = await fetch(`${server.baseUrl}/parts-template.csv`)
    assert.equal(csvRes.status, 200, 'Expected /parts-template.csv HTTP 200')
    const csvLines = (await csvRes.text()).trim().split(/\r?\n/)
    assert.equal(csvLines.length, 1, 'Template CSV must be header-only (no data rows)')
    assert.equal(
      csvLines[0],
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer'
    )

    // ------------------------------------------------------------------
    // 2. Mechanic To-Do Queue, Parts/Labour Logging, Printable Tag/Receipt
    // ------------------------------------------------------------------
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultTimeout(15000)

    await onboardRole(page, server.baseUrl, 'shop', 'Workshop Alpha')

    // Add a shop part
    await clickContextMenuItem(page, 'parts')
    await page.fill('#cat-part-title', 'KMC X11 Chain')
    await page.fill('#cat-part-category', 'Transmission - Chains')
    await page.fill('#cat-part-make', 'KMC')
    await page.fill('#cat-part-item-price', '30')
    await page.fill('#cat-part-labour-price', '10')
    await page.click('[data-testid="btn-save-catalogue-part"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('KMC X11 Chain')
    )
    await page.click('#btn-close-parts-catalogue')

    // Create 1 Booked job and 1 ToDo job
    await page.click('#btn-toggle-create')
    await page.fill('#new-bike-make', 'Giant')
    await page.fill('#new-bike-model', 'Defy')
    await page.click('[data-testid="btn-save-to-booked-job"]')

    // Save to Booked opens the job page — go back to the list to create the next job
    await page.goto(`${server.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await page.click('#btn-toggle-create')
    await page.fill('#new-bike-make', 'Canyon')
    await page.fill('#new-bike-model', 'Grail')
    await page.click('[data-testid="btn-save-to-todo-job"]')

    // Select ToDo status tab in top bar and set per-device Workshop name on /login
    await page.goto(`${server.baseUrl}/login`, { waitUntil: 'domcontentloaded' })
    await page.fill('#identity-display-name', 'Dave Bench')
    await page.click('[data-testid="select-role-shop"]')
    await page.goto(`${server.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await clickStatusNav(page, 'ToDo')

    // ToDo tab sees ONLY the ToDo job (Canyon Grail), NOT the Booked job (Giant Defy), and remembers ToDo across /jobs visits
    await page.goto(`${server.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="shop-jobs-filter-bar"]')
    const mechJobsText = await page.textContent('[data-testid="jobs-list"]')
    assert.ok(mechJobsText.includes('Canyon Grail'), 'Remembered ToDo tab should show ToDo job')
    assert.ok(!mechJobsText.includes('Giant Defy'), 'Remembered ToDo tab must NOT show Booked job')

    // Open JobView, add KMC X11 Chain part + follow link to /parts to add Hanger Alignment (£20) and pick it on the job
    await page.click('.job-card a[href^="/job/"]')
    await page.waitForSelector('[data-testid="detail-part-search"]')
    await page.fill('[data-testid="detail-part-search"]', 'KMC')
    await page.click('[data-detail-quick-add-part]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="job-overall-total"]')?.textContent.includes('40.00')
    )

    const jobDetailUrl = page.url()
    await page.click('[data-testid="job-more-summary"]')
    await page.click('[data-testid="link-manage-parts"]')
    await page.waitForSelector('#cat-part-title')
    await page.fill('#cat-part-title', 'Hanger Alignment')
    await page.fill('#cat-part-category', 'Workshop Labour')
    await page.fill('#cat-part-item-price', '0')
    await page.fill('#cat-part-labour-price', '20')
    await page.click('[data-testid="btn-save-catalogue-part"]')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Hanger Alignment')
    )

    await page.goto(jobDetailUrl, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="detail-part-search"]')
    await page.fill('[data-testid="detail-part-search"]', 'Hanger Alignment')
    await page.click('[data-detail-quick-add-part]')

    // Expected total: (30 + 10) + 20 = 60.00
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="job-overall-total"]')?.textContent.includes('60.00')
    )

    // Render printable Frame Tag & Customer Receipt from context menu (below horizontal rule)
    await page.evaluate(() => {
      window.print = () => {}
    })
    await page.click('[data-testid="nav-more-icon"]')
    await page.waitForSelector('[data-testid="nav-menu-divider"]', { state: 'visible' })
    const jobMenuState = await page.evaluate(() => ({
      hasInlineJobNav: Boolean(document.querySelector('.job-detail-nav')),
      hasTopBackBtn: Boolean(
        document.querySelector('[data-testid="nav-back-btn"]:not([hidden])')
      ),
      hasTopAddJobBtn: Boolean(document.querySelector('[data-testid="btn-new-job"]')),
      addJob: (() => {
        const button = document.querySelector('[data-testid="btn-new-job"]')
        return {
          borderRadius: getComputedStyle(button).borderRadius,
          height: button.getBoundingClientRect().height
        }
      })(),
      roleItemsInMenu: document.querySelectorAll('[data-testid="nav-menu-role"]').length
    }))
    assert.equal(jobMenuState.hasInlineJobNav, false, 'JobView must not render inline .job-detail-nav')
    assert.equal(jobMenuState.hasTopBackBtn, true, 'Top menu must show left-arrow Back button on JobView')
    assert.equal(jobMenuState.hasTopAddJobBtn, true, 'Top menu must always show + Add Job button')
    const addJobRadius = Number.parseFloat(jobMenuState.addJob.borderRadius)
    assert.ok(addJobRadius > 0, 'Add Job button must have rounded corners')
    assert.ok(
      addJobRadius < jobMenuState.addJob.height / 2,
      'Add Job button must not have a pill-shaped radius'
    )
    assert.equal(jobMenuState.roleItemsInMenu, 1, 'Context menu must keep a single role item')
    await clickContextMenuItem(page, 'print-tag')
    await page.waitForSelector('[data-testid="print-ticket-sheet"]')
    const tagText = await page.textContent('[data-testid="print-ticket-sheet"]')
    assert.ok(tagText.includes('Frame Tag'), 'Frame Tag heading must be shown')
    assert.ok(tagText.includes('Canyon Grail'), 'Frame Tag must include bike name')

    await clickContextMenuItem(page, 'print-receipt')
    await page.waitForFunction(() => {
      const sheet = document.querySelector('[data-testid="print-ticket-sheet"]')
      return sheet && sheet.textContent.includes('Customer Receipt') && sheet.textContent.includes('60.00')
    })

    // Mark Ready -> returns to /jobs -> To-Do queue is now empty!
    await selectJobDetailStatus(page, 'Ready')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="job-current-status"]')?.textContent.trim() === 'Ready'
    )

    // ------------------------------------------------------------------
    // 3. Offline Persistence across full browser reload
    // ------------------------------------------------------------------
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="job-current-status"]')?.textContent.trim() === 'Ready' &&
      document.querySelector('[data-testid="job-overall-total"]')?.textContent.includes('60.00')
    )

    await page.goto(`${server.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes(
        'No workshop jobs match the current filter.'
      )
    )
    await clickStatusNav(page, 'Ready')
    await page.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Canyon Grail')
    )

    console.log(
      'PASS: e2e-workshop-roles-pwa (PWA assets + CSV template + Mechanic To-Do + Parts/Labour + Print Tag/Receipt + Reload persistence!)'
    )
    await context.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-workshop-roles-pwa:', err)
  process.exit(1)
})
