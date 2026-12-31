// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import { CryptoKeys } from '../crypto.js'
import localFirst, { FEATURE_OPTION_DEFS, STORAGE_KEYS } from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderCheckInView } from '../views/CheckInView.js'
import { renderOptionsView } from '../views/OptionsView.js'
import { renderRoleOnboarding } from '../views/RoleOnboarding.js'
import { buildDeskCheckInUrl } from '../views/jobs/DeskCheckInModal.js'
import { createLanSyncServer } from '../../scripts/lan-sync-server.js'
import { matchRoute } from '../router/index.js'

describe('Jobs, Bikes, Roles & Routing — options & LAN front-desk', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('defaults all /options role features to OFF, lets each role toggle tools on/off, syncs options, and runs reminders, passport, bundles & bench checklist', async () => {
    expect(matchRoute('/options')).toMatchObject({ route: { name: 'options' } })

    // 0. Choose-role onboarding screen exposes a direct link to /options before picking a role
    const onboardEl = document.createElement('div')
    renderRoleOnboarding(onboardEl, () => {})
    const onboardOptLink = onboardEl.querySelector('[data-testid="onboarding-options-link"]')
    expect(onboardOptLink).not.toBeNull()
    expect(onboardOptLink.getAttribute('href')).toBe('/options')

    // 1. All 12 feature options start OFF by default -> minimal uncluttered UI
    localFirst.setRole('customer', { displayName: 'Maya Rider' })
    const savedBike = await localFirst.saveBike({
      id: 'bike_opt_1',
      make: 'Brompton',
      model: 'C Line',
      frameNumber: 'BR-OPT-01',
      customer: { name: 'Maya Rider' }
    })
    await localFirst.saveBikeReminder(savedBike.id, {
      id: 'rem_overdue_chain',
      title: 'Oil & Wipe Chain',
      intervalDays: 14,
      lastDoneDate: '2020-01-01',
      nextDueDate: '2020-01-15'
    })

    const minimalCustEl = document.createElement('div')
    const cleanupMinimalCust = renderJobsView(minimalCustEl, {})
    expect(minimalCustEl.querySelector('[data-testid="nav-options-pill"]')).toBeNull()
    expect(minimalCustEl.querySelector('[data-testid="due-reminders-banner"]')).toBeNull()
    expect(minimalCustEl.querySelector('[data-testid="bike-reminders-panel-bike_opt_1"]')).toBeNull()
    expect(minimalCustEl.querySelector('[data-testid="bike-passport-summary-bike_opt_1"]')).toBeNull()
    cleanupMinimalCust()

    // 2. Customer opens /options and enables Customer features (Reminders & Passport)
    const optEl = document.createElement('div')
    const cleanupOpts = renderOptionsView(optEl, {})
    expect(optEl.querySelector('[data-testid="options-view"]')).not.toBeNull()
    expect(optEl.querySelector('h2')?.textContent).toContain('Extras')
    expect(optEl.querySelector('.card-title .panel-hint')).toBeNull()
    expect(optEl.querySelector('[data-testid="options-group-customer"]')).not.toBeNull()
    expect(optEl.querySelector('[data-testid="options-group-shop"]')).toBeNull()
    expect(optEl.querySelector('[data-testid="opt-toggle-mechBundles"]')).toBeNull()
    expect(optEl.querySelector('[data-testid="opt-toggle-shopAutoAcceptBookings"]')).toBeNull()
    expect(optEl.querySelector('[data-testid="opt-sync-custReminders"]').value).toBe('local')
    optEl.querySelector('[data-testid="btn-options-enable-role"]').click()
    expect(localFirst.isFeatureEnabled('custReminders')).toBe(true)
    expect(localFirst.isFeatureEnabled('custPassport')).toBe(true)
    expect(localFirst.isFeatureEnabled('mechBundles')).toBe(false)
    cleanupOpts()

    // Re-render JobsView -> overdue reminder banner & passport summary now appear cleanly!
    const enabledCustEl = document.createElement('div')
    const cleanupEnabledCust = renderJobsView(enabledCustEl, {})
    expect(enabledCustEl.querySelector('[data-testid="due-reminders-banner"]')).not.toBeNull()
    expect(enabledCustEl.querySelector('[data-testid="due-reminders-banner"]').textContent).toContain(
      'Oil & Wipe Chain'
    )
    expect(enabledCustEl.querySelector('[data-testid="seasonal-care-banner"]')).not.toBeNull()
    expect(enabledCustEl.querySelector('[data-testid="bike-annual-spend-bike_opt_1"]')).not.toBeNull()
    expect(enabledCustEl.querySelector('[data-testid="bike-passport-summary-bike_opt_1"]')).not.toBeNull()
    expect(enabledCustEl.querySelector('[data-testid="bike-reminders-panel-bike_opt_1"]')).not.toBeNull()

    // Test shopBookingTriage checkboxes on Create Job form
    localFirst.setFeatureOptions({ shopBookingTriage: true })
    const triageEl = document.createElement('div')
    const cleanupTriage = renderJobsView(triageEl, {}, {}, { section: 'new-job' })
    expect(triageEl.querySelector('[data-testid="booking-triage-section"]')).not.toBeNull()
    triageEl.querySelector('#new-bike-make').value = 'Specialized'
    triageEl.querySelector('#new-bike-model').value = 'Turbo Vado'
    triageEl.querySelector('[data-testid="chk-triage-ebike_key"]').click()
    triageEl.querySelector('#btn-save-job').click()
    await new Promise((r) => setTimeout(r, 20))
    const triageJob = localFirst.state.jobs.find((j) => j.name === 'Specialized Turbo Vado')
    expect(triageJob.description).toContain('E-Bike battery key included')
    expect(triageJob.bookingTriage).toEqual(['E-Bike battery key included'])
    cleanupTriage()
    localFirst.setFeatureOptions({ shopBookingTriage: false })

    // Mark Done from banner -> resets nextDueDate into the future & stamps bike.history[]
    enabledCustEl.querySelector('[data-testid="btn-banner-complete-reminder"]').click()
    await new Promise((r) => setTimeout(r, 30))
    expect(localFirst.getDueBikeReminders().length).toBe(0)
    expect(localFirst.getBike('bike_opt_1').history.some((h) => h.title === 'Oil & Wipe Chain')).toBe(
      true
    )

    // Printable passport opens on click
    enabledCustEl.querySelector('[data-testid="btn-print-bike-passport-bike_opt_1"]').click()
    expect(enabledCustEl.querySelector('[data-testid="bike-passport-print-sheet"]')).not.toBeNull()
    cleanupEnabledCust()

    // 3. Seed an earlier job for consumables recall, then test Mechanic toggles + Sign-Off recommended check
    const seedBikeCopy = JSON.parse(JSON.stringify(localFirst.riderState.bikes.find((b) => b.id === 'bike_opt_1')))
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
    await localFirst.saveBike({ ...seedBikeCopy, bikeContext: 'workshop' })
    await localFirst.savePart({
      id: 'part_margin_1',
      title: 'KMC X11 Chain',
      itemPrice: 20,
      labourPrice: 10
    })
    localFirst.savePrivatePart('part_margin_1', { cost: 12 })
    await localFirst.saveJob({
      id: 'job_prev_consumable',
      name: 'Brompton C Line',
      bike: 'bike_opt_1',
      status: 'Collected',
      services: [{ title: 'Schwalbe Marathon Rear Tyre', type: 'part', num: 1, price: 38 }]
    })
    await localFirst.saveJob({
      id: 'job_opt_mech_1',
      name: 'Brompton C Line',
      bike: 'bike_opt_1',
      status: 'ToDo',
      services: []
    })

    // Queue-load option (the stored private cost on part_margin_1 stays hidden in the UI)
    localFirst.setFeatureOptions({ shopQueueLoad: true })
    const shopPartsEl = document.createElement('div')
    const cleanupShopParts = renderJobsView(shopPartsEl, {
      route: { path: '/parts', meta: { section: 'parts' } }
    })
    expect(shopPartsEl.querySelector('[data-testid="workshop-queue-load-badge"]')).not.toBeNull()
    expect(shopPartsEl.querySelector('[data-testid="shop-margins-summary"]')).toBeNull()
    expect(shopPartsEl.querySelector('#cat-part-cost')).toBeNull()
    cleanupShopParts()

    // Receptionist Daily Summary, Returning Customer Recall & Loaner Handover Alert
    localFirst.setRole('receptionist', { displayName: 'Claire Desk' })
    localFirst.setFeatureOptions({
      recDeskSummary: true,
      recCollectionAlerts: true,
      recCustomerRecall: true
    })
    const recJobsEl = document.createElement('div')
    const cleanupRecJobs = renderJobsView(recJobsEl, {})
    expect(recJobsEl.querySelector('[data-testid="desk-daily-summary"]')).not.toBeNull()
    cleanupRecJobs()

    const recDetailEl = document.createElement('div')
    const cleanupRecDetail = renderJobView(recDetailEl, {}, { id: 'job_opt_mech_1' })
    expect(recDetailEl.querySelector('[data-testid="returning-customer-recall-banner"]')).not.toBeNull()
    recDetailEl.querySelector('[data-testid="job-loaner-tag-input"]').value = 'Loaner #2'
    recDetailEl.querySelector('[data-testid="btn-save-loaner-tag"]').click()
    await new Promise((r) => setTimeout(r, 20))
    expect(localFirst.state.jobs.find((j) => j.id === 'job_opt_mech_1').loanerTag).toBe('Loaner #2')
    cleanupRecDetail()

    // Mechanic Bundles, Bench Checklist, Consumables Recall & Recommended Check at Sign-Off
    localFirst.setRole('mechanic', { displayName: 'Dave Mech', shopName: 'Camden Cycles' })
    localFirst.setFeatureOptions({
      mechBundles: true,
      mechBenchChecklist: true,
      mechChatTemplates: true
    })
    const mechJobEl = document.createElement('div')
    const cleanupMechJob = renderJobView(mechJobEl, {}, { id: 'job_opt_mech_1' })
    expect(mechJobEl.querySelector('[data-testid="mech-repair-bundles"]')).not.toBeNull()
    expect(mechJobEl.querySelector('[data-testid="mech-bench-checklist"]')).not.toBeNull()
    expect(mechJobEl.querySelector('[data-testid="bike-consumables-recall"]').textContent).toContain(
      'Schwalbe Marathon Rear Tyre'
    )
    expect(mechJobEl.querySelector('[data-testid="chat-quick-templates"]')).not.toBeNull()
    expect(mechJobEl.querySelector('[data-testid="job-loaner-tag-input"]')).not.toBeNull()
    expect(mechJobEl.querySelector('[data-testid="job-activity-logs-card"]')).toBeNull()
    localFirst.setFeatureOptions({ jobActivityLogs: true })
    expect(mechJobEl.querySelector('[data-testid="job-activity-logs-card"]')).not.toBeNull()
    expect(mechJobEl.querySelector('[data-testid="workshop-log-editor"]')).not.toBeNull()
    expect(mechJobEl.querySelector('[data-testid="btn-dictate-log"]')).not.toBeNull()

    // Click 1-Tap Puncture Repair (£20) bundle -> adds £20.00 service
    mechJobEl.querySelector('[data-testid="btn-mech-bundle-puncture_20"]').click()
    await new Promise((r) => setTimeout(r, 40))
    expect(mechJobEl.querySelector('[data-testid="job-overall-total"]').textContent).toContain('20.00')

    // Toggle Front Brake -> Copy Bench Checks to Sign-Off Note -> Select Recommended Check -> Sign Off
    mechJobEl.querySelector('[data-testid="bench-check-frontBrake"]').click()
    mechJobEl.querySelector('[data-testid="btn-copy-bench-checks"]').click()
    expect(mechJobEl.querySelector('[data-testid="signoff-note-input"]').value).toContain(
      'Front Brake: Watch'
    )
    mechJobEl.querySelector('[data-testid="signoff-recommended-check"]').value = 'Check Chain Wear|90'
    mechJobEl.querySelector('[data-testid="btn-signoff-job"]').click()
    await new Promise((r) => setTimeout(r, 80))

    // Sign-off signature verifies cleanly AND auto-created "Check Chain Wear" reminder on bike!
    const signedOptJob = localFirst.state.jobs.find((j) => j.id === 'job_opt_mech_1')
    expect((await localFirst.verifyJobSignOff(signedOptJob.signOff)).valid).toBe(true)
    expect(
      localFirst.getBike('bike_opt_1').reminders.some((r) => r.title === 'Check Chain Wear')
    ).toBe(true)
    cleanupMechJob()

    // 4. Per-feature sync scope defaults to 'local' ("Just this device"), keeping local features off remote payloads
    //    while syncing ONLY features switched to 'sync' ("All devices")!
    const resetOptEl = document.createElement('div')
    const cleanupResetOpt = renderOptionsView(resetOptEl, {})
    expect(resetOptEl.querySelector('[data-testid="options-group-shop"]')).not.toBeNull()
    expect(resetOptEl.querySelector('[data-testid="options-group-customer"]')).toBeNull()
    expect(resetOptEl.querySelector('[data-testid="opt-sync-custReminders"]')).toBeNull()
    expect(resetOptEl.querySelector('[data-testid="opt-sync-mechBundles"]').value).toBe('local')
    expect(resetOptEl.querySelector('[data-testid="opt-toggle-jobActivityLogs"]')).not.toBeNull()
    expect(resetOptEl.querySelector('[data-testid="opt-sync-jobActivityLogs"]').value).toBe('local')

    // Enable jobActivityLogs as 'local' (default) and mechBundles switched to 'sync'
    localFirst.setFeatureOptions({ jobActivityLogs: true })
    resetOptEl.querySelector('[data-testid="opt-toggle-mechBundles"]').click()
    const mechSyncSel = resetOptEl.querySelector('[data-testid="opt-sync-mechBundles"]')
    mechSyncSel.value = 'sync'
    mechSyncSel.dispatchEvent(new Event('change', { bubbles: true }))

    const serializedPayload = localFirst.getPayloadFromState()
    expect(serializedPayload.allPreferences.featureOptions.mechBundles).toBe(true)
    expect(serializedPayload.allPreferences.featureOptions.jobActivityLogs).toBeUndefined()

    // Receiving an empty remote payload preserves local-only jobActivityLogs on this device
    localFirst.applyPayloadToState({ ...serializedPayload, allPreferences: { ...serializedPayload.allPreferences } })
    expect(localFirst.isFeatureEnabled('jobActivityLogs')).toBe(true)

    // Turn All Off in Workshop role resets only Workshop options, leaving Rider options intact
    resetOptEl.querySelector('[data-testid="btn-options-reset-all"]').click()
    const optsAfterWorkshopReset = localFirst.getFeatureOptions()
    FEATURE_OPTION_DEFS.filter((d) => d.role === 'shop').forEach((d) => {
      expect(optsAfterWorkshopReset[d.key]).toBe(false)
    })
    expect(optsAfterWorkshopReset.custReminders).toBe(true)
    expect(optsAfterWorkshopReset.custPassport).toBe(true)
    expect(optsAfterWorkshopReset.custSeasonalAlerts).toBe(true)
    cleanupResetOpt()
  })

  it('shows only the active role options on /options and scopes Turn All Off to that role (showing both when no role is selected)', () => {
    localFirst.setRole(null)
    const noRoleEl = document.createElement('div')
    const cleanupNoRole = renderOptionsView(noRoleEl, {})
    expect(noRoleEl.querySelector('[data-testid="options-group-customer"]')).not.toBeNull()
    expect(noRoleEl.querySelector('[data-testid="options-group-shop"]')).not.toBeNull()
    cleanupNoRole()

    localFirst.setFeatureOptions({
      custReminders: true,
      custPassport: true,
      mechBundles: true
    })
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
    localFirst.setInstantBooking(true, { republish: false, autoAcceptExisting: false })

    // Rider sees only Rider options; resetting Rider options leaves Workshop options & Instant Booking ON
    localFirst.setRole('customer', { displayName: 'Maya Rider' })
    const riderEl = document.createElement('div')
    const cleanupRider = renderOptionsView(riderEl, {})
    expect(riderEl.querySelector('[data-testid="options-group-customer"]')).not.toBeNull()
    expect(riderEl.querySelector('[data-testid="options-group-shop"]')).toBeNull()
    expect(riderEl.querySelector('[data-testid="opt-toggle-shopAutoAcceptBookings"]')).toBeNull()
    riderEl.querySelector('[data-testid="btn-options-reset-all"]').click()
    expect(localFirst.isFeatureEnabled('custReminders')).toBe(false)
    expect(localFirst.isFeatureEnabled('custPassport')).toBe(false)
    expect(localFirst.isFeatureEnabled('mechBundles')).toBe(true)
    expect(localFirst.isFeatureEnabled('shopAutoAcceptBookings')).toBe(true)
    expect(localFirst.getInstantBookingPolicy().enabled).toBe(true)

    // Switching role live while /options is mounted refreshes visible section to Workshop only
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
    expect(riderEl.querySelector('[data-testid="options-group-shop"]')).not.toBeNull()
    expect(riderEl.querySelector('[data-testid="options-group-customer"]')).toBeNull()

    // Re-enable a Rider option, then reset Workshop -> only Workshop options & Instant Booking turn OFF
    localFirst.setFeatureOptions({ custReminders: true })
    riderEl.querySelector('[data-testid="btn-options-reset-all"]').click()
    expect(localFirst.isFeatureEnabled('mechBundles')).toBe(false)
    expect(localFirst.isFeatureEnabled('shopAutoAcceptBookings')).toBe(false)
    expect(localFirst.getInstantBookingPolicy().enabled).toBe(false)
    expect(localFirst.isFeatureEnabled('custReminders')).toBe(true)
    cleanupRider()
  })

  it('exposes optional LAN node in Front-Desk QR hash, delivers offline walk-ins ephemerally over LAN without persisting localLan, and falls back when LAN is unreachable', async () => {
    const lanServer = createLanSyncServer()
    const { port } = await lanServer.listen(0, '127.0.0.1')
    const lanUrl = `http://127.0.0.1:${port}`

    try {
      // 1. Desk QR includes #bk=...&lan=... when localLan is enabled, and omits lan when disabled
      localFirst.setRole('shop', {
        displayName: 'Alex',
        shopName: 'Camden Cycles',
        shopId: 'shop_camden_cycles',
        openingHours: 'Mon-Sat 9:00-18:00'
      })
      localFirst.state.profile.lastPublicPublishAt = Date.now()
      const bookingKp = await CryptoKeys.getOrCreateBookingKeyPair()
      localFirst.state.profile.bookingEncryptionPublicKey = bookingKp.publicKeyBase64
      localFirst.state.profile.bookingEncryptionPrivateKeyJwk = bookingKp.privateKeyJwk
      localFirst.saveState(true)

      const urlWithoutLan = buildDeskCheckInUrl({
        origin: 'https://bikefix.example',
        shopId: 'shop_camden_cycles',
        deskToken: 'dsk_AAAA_1234',
        bookingEncryptionPublicKey: bookingKp.publicKeyBase64,
        isPublished: true
      })
      expect(urlWithoutLan).toBe('https://bikefix.example/shop/camden-cycles/checkin?t=dsk_AAAA_1234')

      localFirst.SyncTargets.LocalLAN.setServerUrl(lanUrl)
      localFirst.SyncManager.toggleTarget('localLan', true, { skipAutoSync: true })

      const shopJobsEl = document.createElement('div')
      const cleanupShopJobs = renderJobsView(shopJobsEl, {
        route: { query: { switchRole: '1' }, meta: { section: 'jobs' } }
      })
      shopJobsEl.querySelector('[data-testid="btn-desk-checkin-qr"]').click()
      await new Promise((r) => setTimeout(r, 20))
      const qrUrlWithLan = shopJobsEl.querySelector('[data-testid="desk-checkin-url"]').value
      const parsedQrUrl = new URL(qrUrlWithLan)
      const qrHashParams = new URLSearchParams(parsedQrUrl.hash.replace(/^#/, ''))
      expect(qrHashParams.get('lan')).toBe(lanUrl)
      expect(qrHashParams.get('bk')).toBe(bookingKp.publicKeyBase64)
      cleanupShopJobs()

      // Rejects unencrypted or bad-signature booking requests on LAN node
      const badBodyRes = await fetch(`${lanUrl}/booking_inbox/shop_camden_cycles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          requestId: 'breq_bad',
          ciphertext: 'PLAINTEXT',
          writerPublicKey: 'pk',
          signature: 'sig'
        })
      })
      expect(badBodyRes.status).toBe(400)

      // 2. Customer scans Desk QR with ONLY shop Wi-Fi (Firestore offline) -> claims over LAN ephemerally!
      resetTestEnv()
      window.location.hash = `#${qrHashParams.toString()}`
      const deskToken = parsedQrUrl.searchParams.get('t')

      const origInit = localFirst.SyncTargets.Firestore.init
      localFirst.SyncTargets.Firestore.init = () =>
        Promise.reject(new Error('Firestore not available in unit test environment'))

      let navigatedTo = ''
      try {
        const checkInEl = document.createElement('div')
        const cleanupCheckIn = renderCheckInView(
          checkInEl,
          {
            route: { query: { t: deskToken } },
            router: {
              replace: (url) => {
                navigatedTo = url
              }
            }
          },
          { shopSlug: 'camden-cycles' }
        )

        await vi.waitFor(
          () => {
            expect(checkInEl.querySelector('[data-testid="walkin-ticket-claimed-banner"]')).not.toBeNull()
          },
          { timeout: 3000 }
        )
        // Temporary LAN check-in must NEVER persist LAN URL or enable localLan on the customer's device!
        expect(localStorage.getItem(STORAGE_KEYS.LAN_SYNC_URL)).toBeNull()
        expect(localFirst.SyncManager.isTargetEnabled('localLan')).toBe(false)

        const lanPendingRes = await fetch(`${lanUrl}/booking_inbox/shop_camden_cycles`).then((r) =>
          r.json()
        )
        expect(lanPendingRes.requests.length).toBe(1)
        expect(lanPendingRes.requests[0].ciphertext.startsWith('ENC:')).toBe(true)

        // Customer adds name + bike -> updates over temporary LAN node too
        checkInEl.querySelector('[data-testid="checkin-customer-name"]').value = 'Samira'
        checkInEl.querySelector('[data-testid="checkin-bike-make"]').value = 'Brompton'
        checkInEl.querySelector('[data-testid="checkin-bike-model"]').value = 'C Line'
        checkInEl
          .querySelector('[data-testid="walkin-checkin-form"]')
          .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await vi.waitFor(
          () => {
            expect(navigatedTo).toMatch(/^\/jobs\/job_/)
          },
          { timeout: 3000 }
        )
        cleanupCheckIn()
      } finally {
        window.location.hash = ''
        localFirst.SyncTargets.Firestore.init = origInit
      }

      // 3. Shop front desk (with localLan enabled) pulls & decrypts the walk-in + contact info from LAN!
      resetTestEnv()
      localFirst.setRole('shop', {
        displayName: 'Alex',
        shopName: 'Camden Cycles',
        shopId: 'shop_camden_cycles'
      })
      localFirst.state.profile.bookingEncryptionPublicKey = bookingKp.publicKeyBase64
      localFirst.state.profile.bookingEncryptionPrivateKeyJwk = bookingKp.privateKeyJwk
      localFirst.SyncTargets.LocalLAN.setServerUrl(lanUrl)
      localFirst.SyncManager.toggleTarget('localLan', true, { skipAutoSync: true })

      const origShopInit = localFirst.SyncTargets.Firestore.init
      localFirst.SyncTargets.Firestore.init = () =>
        Promise.reject(new Error('Firestore not available in unit test environment'))
      try {
        await localFirst.startShopBookingInboxListener('shop_camden_cycles')
        await vi.waitFor(
          async () => {
            const importedJob = localFirst.state.jobs.find(
              (j) => j.booking?.deskToken === deskToken
            )
            expect(importedJob).toBeDefined()
            expect(importedJob.customer.name).toBe('Samira')
            expect(importedJob.name).toContain('Brompton C Line')
            const afterAck = await fetch(`${lanUrl}/booking_inbox/shop_camden_cycles`).then((r) =>
              r.json()
            )
            expect(afterAck.requests.length).toBe(0)
          },
          { timeout: 5000 }
        )
        localFirst.stopShopBookingInboxListener()
      } finally {
        localFirst.SyncTargets.Firestore.init = origShopInit
      }

      // 4. Customer with an unreachable/blocked LAN URL falls back seamlessly without relying on LAN!
      resetTestEnv()
      const origInit2 = localFirst.SyncTargets.Firestore.init
      const origDbSet = localFirst.SyncTargets.Firestore.db
      let firestoreFallbackCalled = false
      localFirst.SyncTargets.Firestore.init = async () => true
      localFirst.SyncTargets.Firestore.db = {
        collection: () => ({
          doc: () => ({
            collection: () => ({
              doc: () => ({
                set: async () => {
                  firestoreFallbackCalled = true
                }
              })
            })
          })
        })
      }
      const origUpload = localFirst.SyncTargets.Firestore.uploadPerHabitBackup
      const origStartLive = localFirst.SyncTargets.Firestore.startPerHabitLiveSync
      localFirst.SyncTargets.Firestore.uploadPerHabitBackup = async (job) => ({
        docId: job.sharing.docId
      })
      localFirst.SyncTargets.Firestore.startPerHabitLiveSync = () => {}
      try {
        await localFirst.saveJob({
          id: 'job_lan_unreachable_test',
          name: 'Fallback Job',
          status: 'Booked',
          shopId: 'shop_camden_cycles'
        })
        const res = await localFirst.submitBookingRequestToShop('job_lan_unreachable_test', {
          shopId: 'shop_camden_cycles',
          bookingEncryptionPublicKey: bookingKp.publicKeyBase64,
          lanUrl: 'http://127.0.0.1:1'
        })
        expect(res).toMatchObject({ sent: true, viaLan: false, viaFirestore: true })
        expect(firestoreFallbackCalled).toBe(true)
        expect(localStorage.getItem(STORAGE_KEYS.LAN_SYNC_URL)).toBeNull()
        expect(localFirst.SyncManager.isTargetEnabled('localLan')).toBe(false)
      } finally {
        localFirst.SyncTargets.Firestore.init = origInit2
        localFirst.SyncTargets.Firestore.db = origDbSet
        localFirst.SyncTargets.Firestore.uploadPerHabitBackup = origUpload
        localFirst.SyncTargets.Firestore.startPerHabitLiveSync = origStartLive
      }
    } finally {
      localFirst.stopShopBookingInboxListener()
      await lanServer.close()
    }
  })

})
