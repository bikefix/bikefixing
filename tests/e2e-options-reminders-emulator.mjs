/**
 * E2E Test: Role Options Page (/options) + Bike Maintenance Reminders + Workshop Tools
 * (Playwright Chromium Customer <-> Firefox Workshop with Local Firestore & Functions Emulators):
 *
 * Verifies:
 *   1. Out of the box all optional role enhancements are OFF -> minimal UI on `/jobs`.
 *   2. Customer navigates to `/options`, enables `custReminders` & `custPassport`,
 *      adds an overdue chain & oil maintenance reminder, sees `[data-testid="due-reminders-banner"]`,
 *      marks it Done (logging to bike history), and opens printable Bike Passport.
 *   3. Cross-browser Cloud Sync (`Chromium` Shop/Customer <-> `Firefox` Mechanic) syncs
 *      feature options; Mechanic uses 1-tap Puncture (£20) bundle, Bench Checklist,
 *      and "Recommend Next Check: Check Chain Wear (90d)" at Sign-Off.
 *   4. Turning all options off in `/options` returns `/jobs` immediately to the minimal UI.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole
} from './e2e-helpers.mjs'

const { chromium, firefox } = loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let chromeBrowser
  let firefoxBrowser

  try {
    chromeBrowser = await chromium.launch({ headless: true })
    firefoxBrowser = await firefox.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. CUSTOMER: Choose Role screen links to /options -> Minimal UI -> Reminders & Passport
    // ------------------------------------------------------------------
    const { context: custCtx, page: custPage } = await createEmulatorPage(chromeBrowser)
    await custPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="role-onboarding"]')
    await custPage.waitForSelector('[data-testid="onboarding-options-link"]')
    await custPage.click('[data-testid="onboarding-options-link"]')
    await custPage.waitForSelector('[data-testid="options-view"]')
    await custPage.click('[data-testid="btn-options-back"]')
    await custPage.waitForSelector('[data-testid="role-onboarding"]')
    await onboardRole(custPage, server.baseUrl, 'customer', 'Maya Cycles')

    await custPage.click('[data-testid="btn-add-bike"]')
    await custPage.fill('#bike-form-make', 'Brompton')
    await custPage.fill('#bike-form-model', 'M6L')
    await custPage.click('[data-testid="btn-save-bike"]')
    await custPage.waitForFunction(() => (window.HabitualCore.state.bikes || []).length === 1)

    const bikeId = await custPage.evaluate(() => window.HabitualCore.state.bikes[0].id)
    assert.equal(await custPage.locator(`[data-testid="bike-reminders-panel-${bikeId}"]`).count(), 0)
    assert.equal(await custPage.locator(`[data-testid="bike-passport-summary-${bikeId}"]`).count(), 0)

    // Go to /options and turn ON all Customer features (Reminders, Passport, Seasonal Care)
    await custPage.click('[data-testid="nav-options-pill"]')
    await custPage.waitForSelector('[data-testid="options-view"]')
    await custPage.click('[data-testid="btn-options-enable-role"]')
    await custPage.check('[data-testid="opt-toggle-shopBookingTriage"]')
    await custPage.waitForSelector('[data-testid="options-feedback-banner"]')
    await custPage.click('[data-testid="btn-options-done"]')
    await custPage.waitForSelector(`[data-testid="bike-reminders-panel-${bikeId}"]`)
    await custPage.waitForSelector(`[data-testid="bike-passport-summary-${bikeId}"]`)
    await custPage.waitForSelector(`[data-testid="bike-annual-spend-${bikeId}"]`)
    await custPage.waitForSelector('[data-testid="seasonal-care-banner"]')

    // Quick care log button logs straight to bike history
    await custPage.click('[data-action="quick-care-log"]')
    await custPage.waitForFunction(() =>
      (window.HabitualCore.getBike(window.HabitualCore.state.bikes[0].id)?.history || []).some((h) =>
        String(h.title || '').includes('Oiled')
      )
    )

    // Pre-booking triage questions work cleanly when enabled
    await custPage.click('#btn-toggle-create')
    await custPage.waitForSelector('[data-testid="booking-triage-section"]')
    await custPage.fill('#new-bike-make', 'Canyon')
    await custPage.fill('#new-bike-model', 'Grail')
    await custPage.check('[data-testid="chk-triage-tubeless"]')
    await custPage.click('[data-testid="btn-save-new-job"]')
    await custPage.waitForFunction(() =>
      (window.HabitualCore.state.jobs || []).some(
        (j) => j.name === 'Canyon Grail' && String(j.description || '').includes('Tubeless tyres fitted')
      )
    )

    // Seed an overdue "Oil & Wipe Chain" reminder & trigger UI refresh -> due banner appears cleanly
    await custPage.evaluate(async (bId) => {
      await window.HabitualCore.saveBikeReminder(bId, {
        id: 'rem_chain_e2e',
        title: 'Oil & Wipe Chain',
        intervalDays: 14,
        lastDoneDate: '2021-01-01',
        nextDueDate: '2021-01-15'
      })
      window.HabitualCore.emitChange('state')
    }, bikeId)
    await custPage.waitForSelector('[data-testid="due-reminders-banner"]')
    await custPage.click('[data-testid="btn-banner-complete-reminder"]')
    await custPage.waitForFunction(() => window.HabitualCore.getDueBikeReminders().length === 0)

    // Open Printable Bike Passport
    await custPage.click(`[data-testid="btn-print-bike-passport-${bikeId}"]`)
    await custPage.waitForSelector('[data-testid="bike-passport-print-sheet"]')

    // Turn All Off via /options -> verifies uncluttered UI returns immediately
    await custPage.click('[data-testid="nav-options-pill"]')
    await custPage.waitForSelector('[data-testid="options-view"]')
    await custPage.click('[data-testid="btn-options-reset-all"]')
    await custPage.click('[data-testid="btn-options-done"]')
    await custPage.waitForSelector('[data-testid="bikes-list-section"]')
    assert.equal(await custPage.locator(`[data-testid="bike-reminders-panel-${bikeId}"]`).count(), 0)
    assert.equal(await custPage.locator('[data-testid="seasonal-care-banner"]').count(), 0)
    await custCtx.close()

    // ------------------------------------------------------------------
    // 2. WORKSHOP CROSS-BROWSER: Chromium Shop/Receptionist <-> Firefox Mechanic
    //    All Workshop & Mechanic Options, Margins, Daily Desk Summary, Overdue Pickup, Returning Recall & Sign-Off Check
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(chromeBrowser)
    await onboardRole(shopPage, server.baseUrl, 'shop', 'Alex Shop')

    await shopPage.click('[data-testid="nav-options-pill"]')
    await shopPage.waitForSelector('[data-testid="options-view"]')
    // By default every option is set to "Just this device" ('local')
    assert.equal(await shopPage.inputValue('[data-testid="opt-sync-shopMargins"]'), 'local')
    assert.equal(await shopPage.inputValue('[data-testid="opt-sync-mechBundles"]'), 'local')

    // Keep shop & desk tools local to Chromium, while marking mechanic tools as "All devices (Sync)"!
    await shopPage.check('[data-testid="opt-toggle-shopMargins"]')
    await shopPage.check('[data-testid="opt-toggle-shopQueueLoad"]')
    await shopPage.check('[data-testid="opt-toggle-recDeskSummary"]')
    await shopPage.check('[data-testid="opt-toggle-recCollectionAlerts"]')
    await shopPage.check('[data-testid="opt-toggle-recCustomerRecall"]')
    await shopPage.check('[data-testid="opt-toggle-mechBundles"]')
    await shopPage.check('[data-testid="opt-toggle-mechBenchChecklist"]')
    await shopPage.check('[data-testid="opt-toggle-mechChatTemplates"]')
    await shopPage.selectOption('[data-testid="opt-sync-mechBundles"]', 'sync')
    await shopPage.selectOption('[data-testid="opt-sync-mechBenchChecklist"]', 'sync')
    await shopPage.selectOption('[data-testid="opt-sync-mechChatTemplates"]', 'sync')
    await shopPage.click('[data-testid="btn-options-done"]')

    const syncCode = 'OPT' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'options-cross-browser-pass-2026'
    await shopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await shopPage.click('[data-testid="btn-save-passphrase"]')
    await shopPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkShare = shopPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await shopPage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await shopPage.click('[data-testid="btn-save-firestore-code"]')
    await shopPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      syncCode
    )

    // Seed costed part + prior visit (for consumables & customer recall) + overdue Ready job + ToDo job
    await shopPage.evaluate(async () => {
      const part = await window.HabitualCore.savePart({
        id: 'part_e2e_margin',
        title: 'Shimano 11sp Chain',
        itemPrice: 20,
        labourPrice: 10
      })
      window.HabitualCore.savePrivatePart(part.id, { cost: 12 })

      const b = await window.HabitualCore.saveBike({
        id: 'bike_opt_e2e_shop',
        make: 'Trek',
        model: 'Domane',
        frameNumber: 'TRK-OPT-99',
        customer: { name: 'Maya Returning', phone: '+44 7700 900444' }
      })
      await window.HabitualCore.saveJob({
        id: 'job_prev_visit_e2e',
        name: 'Trek Domane',
        bike: b.id,
        customer: { name: 'Maya Returning', phone: '+44 7700 900444' },
        status: 'Collected',
        services: [{ title: 'Continental GP5000 Tyre', type: 'part', num: 1, price: 45 }]
      })
      const fourDaysAgoHash = (Date.now() - 4 * 86400000).toString(36)
      await window.HabitualCore.saveJob({
        id: 'job_overdue_ready_e2e',
        name: 'Overdue Pickup Special',
        status: 'Ready',
        Ready: fourDaysAgoHash,
        updatedAt: Date.now() - 4 * 86400000
      })
      await window.HabitualCore.saveJob({
        id: 'job_opt_e2e_1',
        name: 'Trek Domane',
        bike: b.id,
        customer: { name: 'Maya Returning', phone: '+44 7700 900444' },
        status: 'ToDo',
        services: []
      })
    })
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="workshop-queue-load-badge"]')
    await shopPage.waitForSelector('[data-testid="desk-daily-summary"]')
    await shopPage.waitForSelector('[data-testid="collection-followup-banner"]')

    // Shop Margins visible in Parts Catalogue on Chromium
    await shopPage.click('[data-testid="btn-parts-catalogue"]')
    await shopPage.waitForSelector('[data-testid="shop-margins-summary"]')
    assert.ok(
      (await shopPage.textContent('[data-testid="shop-margins-summary"]')).includes('60%'),
      'Shop Margins must display 60% margin summary'
    )
    await shopPage.click('#btn-close-parts-catalogue')

    // Returning Customer Recall & Loaner Tag handover alert on Shop/Receptionist Chromium
    await shopPage.goto(`${server.baseUrl}/job/job_opt_e2e_1?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await shopPage.waitForSelector('[data-testid="returning-customer-recall-banner"]')
    await shopPage.fill('[data-testid="job-loaner-tag-input"]', 'Lock #7')
    await shopPage.click('[data-testid="btn-save-loaner-tag"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-status-banner"]')?.textContent || '').includes(
        'Saved courtesy loaner tag: Lock #7'
      )
    )

    const rawPairingLink = await shopPage.evaluate(
      () => window.HabitualCore?.SyncManager?.getDevicePairingLink?.() || ''
    )
    const ffPairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // Firefox Mechanic receives synced options + To-Do job -> uses 1-tap Puncture (£20) bundle, Bench Check, Consumables Recall, Quick Chat Template & Next-Check Sign-Off!
    const { context: mechCtx, page: mechPage } = await createEmulatorPage(firefoxBrowser)
    await onboardRole(mechPage, server.baseUrl, 'mechanic', 'Sam Mech')
    await mechPage.goto(ffPairingUrl, { waitUntil: 'domcontentloaded' })
    await mechPage.waitForSelector('[data-testid="sync-feedback-banner"]')
    const ffSyncedOpts = await mechPage.evaluate(() => ({
      opts: window.HabitualCore.getFeatureOptions(),
      scopes: window.HabitualCore.getFeatureOptionSyncScopes()
    }))
    assert.equal(ffSyncedOpts.opts.mechBundles, true, 'Synced mechBundles must be ON in Firefox')
    assert.equal(ffSyncedOpts.scopes.mechBundles, 'sync', 'Synced mechBundles must keep sync scope in Firefox')
    assert.equal(ffSyncedOpts.opts.mechBenchChecklist, true, 'Synced mechBenchChecklist must be ON in Firefox')
    assert.equal(ffSyncedOpts.opts.mechChatTemplates, true, 'Synced mechChatTemplates must be ON in Firefox')
    assert.equal(ffSyncedOpts.opts.shopMargins, false, 'Device-local shopMargins must NOT sync to Firefox')
    assert.equal(ffSyncedOpts.opts.shopQueueLoad, false, 'Device-local shopQueueLoad must NOT sync to Firefox')
    assert.equal(ffSyncedOpts.opts.recDeskSummary, false, 'Device-local recDeskSummary must NOT sync to Firefox')

    await mechPage.goto(`${server.baseUrl}/job/job_opt_e2e_1?emulator=1`, {
      waitUntil: 'domcontentloaded'
    })
    await mechPage.waitForSelector('[data-testid="mech-repair-bundles"]')
    await mechPage.waitForSelector('[data-testid="mech-bench-checklist"]')
    await mechPage.waitForSelector('[data-testid="bike-consumables-recall"]')
    assert.ok(
      (await mechPage.textContent('[data-testid="bike-consumables-recall"]')).includes(
        'Continental GP5000 Tyre'
      ),
      'Consumables recall must surface previously fitted tyre'
    )
    await mechPage.waitForSelector('[data-testid="chat-quick-templates"]')
    await mechPage.waitForSelector('[data-testid="btn-dictate-log"]')
    await mechPage.click('[data-testid="chat-quick-templates"] button:first-child')
    assert.ok(
      (await mechPage.inputValue('#chat-msg-input')).includes('Chain and cassette'),
      'Quick chat template must populate chat input'
    )

    await mechPage.click('[data-testid="btn-mech-bundle-puncture_20"]')
    await mechPage.waitForFunction(() =>
      (document.querySelector('[data-testid="job-overall-total"]')?.textContent || '').includes('20.00')
    )
    await mechPage.click('[data-testid="btn-copy-bench-checks"]')
    await mechPage.selectOption('[data-testid="signoff-recommended-check"]', 'Check Chain Wear|90')
    await mechPage.click('[data-testid="btn-signoff-job"]')
    await mechPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="job-signoff-verify-badge"]')
          ?.getAttribute('data-verified') === 'true',
      { timeout: 15000 }
    )
    const hasAutoReminder = await mechPage.evaluate(() =>
      (window.HabitualCore.getBike('bike_opt_e2e_shop')?.reminders || []).some(
        (r) => r.title === 'Check Chain Wear'
      )
    )
    assert.equal(hasAutoReminder, true, 'Sign-off recommended check must add bike maintenance reminder')

    // On Chromium front desk, marking the signed-off job Collected prompts Loaner handover reminder!
    await shopPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="job-signoff-verify-badge"]')
          ?.getAttribute('data-verified') === 'true',
      { timeout: 15000 }
    )
    await shopPage.click('[data-status-step="Collected"]')
    await shopPage.waitForFunction(() => {
      const txt = document.querySelector('[data-testid="job-status-banner"]')?.textContent || ''
      return txt.includes('Handover Alert') && txt.includes('Lock #7')
    })

    console.log(
      'PASS: e2e-options-reminders-emulator (All 12 /options role tools + local/sync per-feature scope verified end-to-end across Chromium & Firefox!)'
    )
    await mechCtx.close()
    await shopCtx.close()
  } finally {
    if (firefoxBrowser) await firefoxBrowser.close()
    if (chromeBrowser) await chromeBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-options-reminders-emulator:', err)
  process.exit(1)
})
