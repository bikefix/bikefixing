/**
 * Cross-Browser 3-Device Parts & Customers Live Sync E2E Test (Chromium <-> Firefox <-> WebKit)
 * --------------------------------------------------------------------------------------------
 * Launches three separate browser engines against Vite preview + Firebase Firestore & Functions Emulators:
 *   - Chromium: Shop Owner ("Alice Owner" at "Camden Sync Shop")
 *   - Firefox:  Receptionist ("Clara Desk") paired via Device Pairing Link
 *   - WebKit:   Mechanic ("Leo Wrench") paired via Device Pairing Link
 *
 * Verifies end-to-end across all devices:
 *   1. Parts Catalogue sync (manual create with Weight, CSV import with ECDSA signing, edits,
 *      deletions / tombstones, private fields like cost, and live updates across Chromium, Firefox,
 *      and WebKit without reload).
 *   2. Customers Directory sync (manual add, CSV batch import of multiple customers, implicit
 *      customer creation from saving a job, edits, deletions / tombstones, live UI updates in
 *      `/customers`, and verifying Mechanic sync preserves encrypted customers without wiping them).
 *   3. Zero-knowledge verification: Firestore Emulator `workshop_sync` doc holds strictly `ENC:`
 *      ciphertext with zero plaintext leaks of part titles, private costs, or customer PII.
 *   4. Weight ordering, hidden HTML/Markdown descriptions in the picker, and inline `+ Add (N)` / `−`
 *      stepper inside JobView on synced parts.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc
} from './e2e-helpers.mjs'

const { chromium, firefox, webkit } = loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let chromeBrowser
  let firefoxBrowser
  let webkitBrowser

  try {
    chromeBrowser = await chromium.launch({ headless: true })
    firefoxBrowser = await firefox.launch({ headless: true })
    webkitBrowser = await webkit.launch({ headless: true })

    const syncCode = 'PCSY' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'parts-customers-sync-pass-2026'

    // ------------------------------------------------------------------
    // 1. CHROMIUM (Shop Owner): Set up shop, parts (manual + CSV), customers (manual + CSV + job)
    // ------------------------------------------------------------------
    const { context: ownerCtx, page: ownerPage } = await createEmulatorPage(chromeBrowser)
    await ownerPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForSelector('#onboarding-display-name')
    await ownerPage.fill('#onboarding-display-name', 'Alice Owner')
    await ownerPage.click('#btn-choose-shop')

    await ownerPage.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await ownerPage.fill('#onboarding-shop-name', 'Camden Sync Shop')
    await ownerPage.fill('#onboarding-shop-hours', 'Mon-Sat 08:30-18:00')
    await ownerPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await ownerPage.click('[data-testid="btn-complete-shop-setup"]')
    await ownerPage.waitForSelector('[data-testid="active-role-badge"]')

    // Add 2 manual parts (including Weight & Scratch Deleted Part) and import 1 CSV part with HTML/Markdown
    await ownerPage.goto(`${server.baseUrl}/parts?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForSelector('#cat-part-title')

    await ownerPage.fill('#cat-part-title', 'Safety Check')
    await ownerPage.fill('#cat-part-category', 'Servicing')
    await ownerPage.fill('#cat-part-item-price', '0')
    await ownerPage.fill('#cat-part-labour-price', '25')
    await ownerPage.fill('#cat-part-cost', '0')
    await ownerPage.fill('#cat-part-weight', '0')
    await ownerPage.fill('#cat-part-ordered-by', 'Alice Buyer')
    await ownerPage.click('[data-testid="btn-save-catalogue-part"]')
    await ownerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Safety Check'
      )
    )

    await ownerPage.fill('#cat-part-title', 'Scratch Sync Part')
    await ownerPage.fill('#cat-part-category', 'Test')
    await ownerPage.fill('#cat-part-item-price', '5')
    await ownerPage.click('[data-testid="btn-save-catalogue-part"]')
    await ownerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Scratch Sync Part'
      )
    )

    const partsCsv = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode',
      'csv_sync_cable,Cables,Shimano,Optislick Gear Cable,4.50,12.00,15.00,"<p>Includes <strong>inner and outer</strong> gear cable.</p>",10,SUP-MAD,Y60098011,2026-12-01,Alice Buyer,4524667001'
    ].join('\n')
    await ownerPage.setInputFiles('[data-testid="parts-csv-file"]', {
      name: 'parts-import.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(partsCsv, 'utf8')
    })
    // Since Scratch Sync Part already exists, confirm keeping current parts and adding CSV parts
    await ownerPage.waitForSelector('[data-testid="btn-csv-merge-import"]')
    await ownerPage.click('[data-testid="btn-csv-merge-import"]')
    await ownerPage.waitForFunction(() => {
      const p = (window.HabitualCore?.state?.parts || []).find((x) => x.id === 'csv_sync_cable')
      return Boolean(p && p.signature)
    })

    // Go to /customers and add 1 customer manually + 2 customers via CSV + 1 via New Job
    await ownerPage.goto(`${server.baseUrl}/customers?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForSelector('[data-testid="btn-add-customer"]')
    await ownerPage.click('[data-testid="btn-add-customer"]')
    await ownerPage.fill('[data-testid="cust-form-name"]', 'Sam Hill')
    await ownerPage.fill('[data-testid="cust-form-phone"]', '07700 900111')
    await ownerPage.fill('[data-testid="cust-form-email"]', 'sam.hill@example.com')
    await ownerPage.fill('[data-testid="cust-form-notes"]', 'VIP commuter')
    await ownerPage.click('[data-testid="btn-save-customer"]')
    await ownerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="customers-list"]')?.textContent || '').includes(
        'Sam Hill'
      )
    )

    const customersCsv = [
      'First Name,Last Name,Email,Phone,Address 1,Town,Post Code',
      'Jo,Reed,jo.reed@example.com,07700900222,10 Canal Rd,London,E2 9AA',
      'Mia,Bell,mia.bell@example.com,07700900333,25 King St,London,NW1 4AB'
    ].join('\n')
    await ownerPage.setInputFiles('[data-testid="customers-csv-file"]', {
      name: 'customers-import.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(customersCsv, 'utf8')
    })
    await ownerPage.waitForFunction(() => {
      const txt = document.querySelector('[data-testid="customers-list"]')?.textContent || ''
      return txt.includes('Jo Reed') && txt.includes('Mia Bell')
    })

    // Save a ToDo job with another customer (verifying _ensureCustomerForEntity customer_upsert sync)
    await ownerPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForSelector('#btn-toggle-create')
    await ownerPage.click('#btn-toggle-create')
    await ownerPage.fill('#new-bike-make', 'Brompton')
    await ownerPage.fill('#new-bike-model', 'C Line')
    await ownerPage.fill('#new-customer-name', 'Ben Rider')
    await ownerPage.fill('#new-customer-phone', '07700 900444')
    await ownerPage.fill('#new-customer-email', 'ben.rider@example.com')
    await ownerPage.click('#btn-save-job')
    await ownerPage.waitForFunction(() =>
      (document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes(
        'Brompton C Line'
      )
    )
    const jobId = await ownerPage.evaluate(
      () =>
        (window.HabitualCore?.state?.jobs || []).find((j) => j.name === 'Brompton C Line')?.id || ''
    )
    assert.ok(jobId, 'Expected saved jobId')

    // Enable E2EE Cloud Sync and verify Firestore doc holds strictly ENC: ciphertext
    await ownerPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await ownerPage.click('[data-testid="btn-save-passphrase"]')
    await ownerPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkFirestore = ownerPage.locator('[data-testid="chk-sync-firestore"]')
    if (!(await chkFirestore.isChecked())) await chkFirestore.check()
    const chkShare = ownerPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await ownerPage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await ownerPage.click('[data-testid="btn-save-firestore-code"]')
    await ownerPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      syncCode
    )
    await ownerPage.click('[data-testid="btn-trigger-sync"]')

    const syncDoc = await waitForEmulatorDoc('workshop_sync', syncCode, (json) =>
      JSON.stringify(json).includes('ENC:')
    )
    const rawDoc = JSON.stringify(syncDoc)
    assert.ok(!rawDoc.includes('Sam Hill'), 'Firestore doc must not leak customer name')
    assert.ok(!rawDoc.includes('07700 900111'), 'Firestore doc must not leak customer phone')
    assert.ok(!rawDoc.includes('Safety Check'), 'Firestore doc must not leak parts')
    assert.ok(!rawDoc.includes('Y60098011'), 'Firestore doc must not leak supplier part number')

    const rawPairingLink = await ownerPage.evaluate(() =>
      window.HabitualCore?.SyncManager?.getDevicePairingLink?.()
    )
    assert.ok(rawPairingLink && rawPairingLink.includes('#sync?code='), 'Expected pairing link')
    const pairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // ------------------------------------------------------------------
    // 2. FIREFOX (Receptionist) & WEBKIT (Mechanic): Pair cleanly and verify initial Parts & Customers
    // ------------------------------------------------------------------
    const { context: recepCtx, page: recepPage } = await createEmulatorPage(firefoxBrowser)
    await onboardRole(recepPage, server.baseUrl, 'receptionist', 'Clara Desk')
    await recepPage.goto(pairingUrl, { waitUntil: 'domcontentloaded' })
    await recepPage.waitForSelector('[data-testid="sync-feedback-banner"]')

    await recepPage.goto(`${server.baseUrl}/customers?emulator=1`, { waitUntil: 'domcontentloaded' })
    await recepPage.waitForFunction(
      () => {
        const txt = document.querySelector('[data-testid="customers-list"]')?.textContent || ''
        return (
          txt.includes('Sam Hill') &&
          txt.includes('Jo Reed') &&
          txt.includes('Mia Bell') &&
          txt.includes('Ben Rider')
        )
      },
      { timeout: 15000 }
    )

    // Verify Firefox Receptionist sees parts too (compact tiles show title + price; make stays synced in state)
    await recepPage.goto(`${server.baseUrl}/parts?emulator=1`, { waitUntil: 'domcontentloaded' })
    await recepPage.waitForFunction(
      () => {
        const txt = document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || ''
        const syncedCsvPart = (window.HabitualCore?.state?.parts || []).find(
          (p) => p.id === 'csv_sync_cable'
        )
        return (
          txt.includes('Safety Check') &&
          txt.includes('Weight 0') &&
          txt.includes('Optislick Gear Cable') &&
          syncedCsvPart?.make === 'Shimano' &&
          txt.includes('Scratch Sync Part')
        )
      },
      { timeout: 15000 }
    )

    // Verify WebKit Mechanic pairs and receives all parts (while keeping Mechanic role & preserving customers)
    const { context: mechCtx, page: mechPage } = await createEmulatorPage(webkitBrowser)
    await onboardRole(mechPage, server.baseUrl, 'mechanic', 'Leo Wrench')
    await mechPage.goto(pairingUrl, { waitUntil: 'domcontentloaded' })
    await mechPage.waitForSelector('[data-testid="sync-feedback-banner"]')
    await mechPage.waitForFunction(
      () =>
        (window.HabitualCore?.state?.parts || []).some((p) => p.title === 'Safety Check') &&
        (window.HabitualCore?.state?.customers || []).some((c) => c.name === 'Sam Hill'),
      { timeout: 15000 }
    )

    // Keep Chromium on /customers and WebKit on /parts so we test LIVE UI updates without reloading
    await ownerPage.goto(`${server.baseUrl}/customers?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForSelector('[data-testid="customers-list"]')
    await mechPage.goto(`${server.baseUrl}/parts?emulator=1`, { waitUntil: 'domcontentloaded' })
    await mechPage.waitForSelector('[data-testid="parts-catalogue-table"]')

    // ------------------------------------------------------------------
    // 3. TWO-WAY LIVE SYNC: Firefox Receptionist modifies Parts & Customers
    // ------------------------------------------------------------------
    // Delete "Scratch Sync Part" and add "Continental GP5000" (Weight -5) on Firefox
    const scratchPartId = await recepPage.evaluate(
      () =>
        (window.HabitualCore?.state?.parts || []).find((p) => p.title === 'Scratch Sync Part')?.id ||
        ''
    )
    assert.ok(scratchPartId, 'Expected Scratch Sync Part id on Receptionist device')
    await recepPage.click(`[data-delete-catalogue-part="${scratchPartId}"]`)
    await recepPage.fill('#cat-part-title', 'Continental GP5000')
    await recepPage.fill('#cat-part-category', 'Tyres')
    await recepPage.fill('#cat-part-item-price', '52')
    await recepPage.fill('#cat-part-labour-price', '10')
    await recepPage.fill('#cat-part-weight', '-5')
    await recepPage.click('[data-testid="btn-save-catalogue-part"]')
    await recepPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Continental GP5000'
      )
    )

    // WebKit Mechanic sees new part LIVE + deleted Scratch part gone LIVE
    await mechPage.waitForFunction(
      () => {
        const txt = document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || ''
        return txt.includes('Continental GP5000') && !txt.includes('Scratch Sync Part')
      },
      { timeout: 15000 }
    )

    // Firefox Receptionist edits Sam Hill, adds Tara Wheel, and deletes Mia Bell in /customers
    await recepPage.goto(`${server.baseUrl}/customers?emulator=1`, { waitUntil: 'domcontentloaded' })
    await recepPage.waitForSelector('[data-testid="customers-list"]')
    const { samId, miaId } = await recepPage.evaluate(() => {
      const custs = window.HabitualCore?.state?.customers || []
      return {
        samId: custs.find((c) => c.name === 'Sam Hill')?.id || '',
        miaId: custs.find((c) => c.name === 'Mia Bell')?.id || ''
      }
    })
    assert.ok(samId && miaId, 'Expected Sam Hill and Mia Bell IDs in Firefox')

    await recepPage.click(`[data-testid="btn-edit-customer-${samId}"]`)
    await recepPage.fill(`#edit-cust-notes-${samId}`, 'Collected lock')
    await recepPage.click(`[data-testid="btn-save-edit-customer-${samId}"]`)

    await recepPage.click(`[data-testid="btn-delete-customer-${miaId}"]`)

    await recepPage.click('[data-testid="btn-add-customer"]')
    await recepPage.fill('[data-testid="cust-form-name"]', 'Tara Wheel')
    await recepPage.fill('[data-testid="cust-form-phone"]', '07700 900777')
    await recepPage.fill('[data-testid="cust-form-email"]', 'tara.wheel@example.com')
    await recepPage.click('[data-testid="btn-save-customer"]')
    await recepPage.waitForFunction(() =>
      (document.querySelector('[data-testid="customers-list"]')?.textContent || '').includes(
        'Tara Wheel'
      )
    )

    // Chromium Owner (open live on /customers without reload) sees all 3 customer mutations LIVE
    await ownerPage.waitForFunction(
      () => {
        const txt = document.querySelector('[data-testid="customers-list"]')?.textContent || ''
        return (
          txt.includes('Tara Wheel') &&
          txt.includes('Collected lock') &&
          !txt.includes('Mia Bell')
        )
      },
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 4. WEBKIT MECHANIC opens Job Detail -> verifies weight order, no Markdown in picker,
    //    inline `+ Add` / `− + Add (N)` stepper, and syncs updated job back to Chromium WITHOUT
    //    wiping encrypted customers!
    // ------------------------------------------------------------------
    await mechPage.goto(`${server.baseUrl}/job/${encodeURIComponent(jobId)}?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await mechPage.waitForSelector('[data-testid="detail-part-results"]')

    // Confirm #detail-catalogue-part-qty is absent, Continental GP5000 (weight -5) appears first,
    // and CSV part HTML/Markdown description ("inner and outer") is hidden in the picker
    const pickerState = await mechPage.evaluate(() => {
      const resultsEl = document.querySelector('[data-testid="detail-part-results"]')
      const rows = Array.from(resultsEl?.querySelectorAll('.part-picker-row') || [])
      return {
        hasTopQtyInput: Boolean(document.querySelector('#detail-catalogue-part-qty')),
        rowTexts: rows.map((r) => r.textContent || ''),
        resultsText: resultsEl?.textContent || ''
      }
    })
    assert.equal(pickerState.hasTopQtyInput, false, 'Top quantity input must be removed')
    assert.ok(
      !pickerState.resultsText.includes('inner and outer'),
      'Part picker must NOT render HTML/Markdown descriptions'
    )
    assert.ok(
      pickerState.rowTexts[0]?.includes('Continental GP5000'),
      `Lowest-weight part (Continental GP5000, weight -5) must sort first; got: ${pickerState.rowTexts.join(' | ')}`
    )

    const gpPartId = await mechPage.evaluate(
      () =>
        (window.HabitualCore?.state?.parts || []).find((p) => p.title === 'Continental GP5000')
          ?.id || ''
    )
    assert.ok(gpPartId, 'Expected Continental GP5000 partId on Mechanic device')

    // Stepper: "+ Add" -> "+ Add (1)" -> "+ Add (2)" -> "-" -> "+ Add (1)"
    const addSel = `[data-testid="detail-part-results"] [data-detail-quick-add-part="${gpPartId}"]`
    const decSel = `[data-testid="detail-part-results"] [data-detail-quick-dec-part="${gpPartId}"]`
    assert.equal((await mechPage.textContent(addSel)).trim(), '+ Add')
    await mechPage.click(addSel)
    await mechPage.waitForFunction(
      (sel) => (document.querySelector(sel)?.textContent || '').trim() === '+ Add (1)',
      addSel
    )
    await mechPage.click(addSel)
    await mechPage.waitForFunction(
      (sel) => (document.querySelector(sel)?.textContent || '').trim() === '+ Add (2)',
      addSel
    )
    await mechPage.click(decSel)
    await mechPage.waitForFunction(
      (sel) => (document.querySelector(sel)?.textContent || '').trim() === '+ Add (1)',
      addSel
    )

    // Verify Chromium Owner sees Continental GP5000 in the job's Services table AND still has all customers intact!
    await ownerPage.goto(`${server.baseUrl}/job/${encodeURIComponent(jobId)}?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await ownerPage.waitForFunction(
      () => {
        const servicesTxt = document.querySelector('.services-table')?.textContent || ''
        const custs = window.HabitualCore?.state?.customers || []
        return (
          servicesTxt.includes('Continental GP5000') &&
          custs.some((c) => c.name === 'Tara Wheel') &&
          !custs.some((c) => c.name === 'Mia Bell')
        )
      },
      { timeout: 15000 }
    )

    await ownerCtx.close()
    await recepCtx.close()
    await mechCtx.close()
    console.log(
      'PASS: e2e-parts-customers-multi-device-sync-emulator (3-engine E2EE sync of Parts + Customers, CSV batch imports, tombstones, weight order, hidden Markdown in picker, and inline + Add (N)/- stepper!)'
    )
  } finally {
    if (chromeBrowser) await chromeBrowser.close()
    if (firefoxBrowser) await firefoxBrowser.close()
    if (webkitBrowser) await webkitBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-parts-customers-multi-device-sync-emulator:', err)
  process.exit(1)
})
