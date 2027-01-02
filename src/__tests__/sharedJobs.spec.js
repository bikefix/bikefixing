// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import { CryptoKeys } from '../crypto.js'
import localFirst, { getStatus } from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderCheckInView } from '../views/CheckInView.js'
import { renderNotificationsView } from '../views/NotificationsView.js'
import { matchRoute } from '../router/index.js'

describe('Jobs, Bikes, Roles & Routing — shared jobs, sign-off & notifications', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('hides redundant Share buttons/badges on pre-shared shop bookings while keeping walk-in Tracking QR, collapses Shared Job Sync, and tidies customer JobView controls', async () => {
    // 1. Customer view: pre-shared accepted shop booking vs local-only personal job
    localFirst.setRole('customer', { displayName: 'Jamie Rider' })
    await localFirst.saveJob({
      id: 'job_preshared_cust',
      name: 'Brompton P Line',
      createdByRole: 'customer',
      shopId: 'shop_camden_cycles',
      shopName: 'Camden Cycles',
      sharing: { enabled: true, docId: 'doc_pre_1', password: 'pw1', readOnly: false },
      booking: {
        status: 'accepted',
        deliveryStatus: 'sent',
        bookingRequestId: 'breq_1',
        shopName: 'Camden Cycles',
        customerDropOffTime: '2026-12-10 09:30',
        shopConfirmedTime: '2026-12-10 10:00'
      },
      services: [{ id: 's1', type: 'service', title: 'Full Service', price: 60, num: 1 }]
    })
    await localFirst.saveJob({
      id: 'job_local_personal',
      name: 'DIY Gravel Bike',
      createdByRole: 'customer',
      services: []
    })

    const pushedRoutes = []
    const mockApp = { router: { push: (u) => pushedRoutes.push(u) } }
    const custJobsEl = document.createElement('div')
    const cleanupCustJobs = renderJobsView(custJobsEl, mockApp)
    // Pre-shared accepted job card omits "Accepted", ".job-latest-log", and bottom ".job-card-actions" row
    await localFirst.saveLog('job_preshared_cust', '2026-12-08', 1, 'Checked headset', false, 'Booked')
    const preCard = custJobsEl.querySelector('.job-card[data-job-id="job_preshared_cust"]')
    expect(preCard.querySelector('.job-card-actions')).toBeNull()
    expect(preCard.querySelector('.job-latest-log')).toBeNull()
    expect(preCard.textContent).not.toContain('Accepted')
    expect(preCard.textContent).not.toContain('Shared (Editor)')
    expect(preCard.textContent).not.toContain('Checked headset')
    const personalCard = custJobsEl.querySelector('.job-card[data-job-id="job_local_personal"]')
    expect(personalCard.querySelector('.job-card-actions')).toBeNull()
    // Clicking anywhere on the job card opens /job/:id
    personalCard.click()
    expect(pushedRoutes).toContain('/job/job_local_personal')
    cleanupCustJobs()

    // Customer JobView on accepted pre-shared booking: no Print Tag, no workshop parts editor, collapsed Shared Job Sync details
    const custDetailEl = document.createElement('div')
    const custDetailApp = createTestContextMenuApp()
    const cleanupCustDetail = renderJobView(custDetailEl, custDetailApp, { id: 'job_preshared_cust' })
    expect(custDetailApp.contextMenuEl.querySelector('[data-testid="nav-menu-print-tag"]')).toBeNull()
    expect(custDetailApp.contextMenuEl.querySelector('[data-testid="nav-menu-invoice"]')).not.toBeNull()
    expect(
      custDetailApp.contextMenuEl.querySelector('[data-testid="nav-menu-print-receipt"]')
    ).not.toBeNull()
    expect(custDetailEl.querySelector('[data-testid="job-parts-labour-editor"]')).toBeNull()
    const syncDetails = custDetailEl.querySelector('[data-testid="shared-job-sync-details"]')
    expect(syncDetails).not.toBeNull()
    expect(syncDetails.open).toBe(false)
    expect(
      syncDetails.querySelector('[data-testid="shared-job-participants"]').textContent
    ).toContain('Camden Cycles')
    const chatCard = custDetailEl.querySelector('[data-testid="job-chat-card"]')
    const mainCard = custDetailEl.querySelector('[data-testid="job-main-card"]')
    expect(chatCard).not.toBeNull()
    expect(chatCard.querySelector('h3')).toBeNull()
    expect(mainCard).not.toBeNull()
    expect(custDetailEl.querySelector('[data-testid="job-activity-logs-card"]')).toBeNull()
    expect(chatCard.compareDocumentPosition(mainCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(mainCard.compareDocumentPosition(syncDetails) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    localFirst.setFeatureOptions({ jobActivityLogs: true })
    const logsCard = custDetailEl.querySelector('[data-testid="job-activity-logs-card"]')
    expect(logsCard).not.toBeNull()
    const mainCardAfter = custDetailEl.querySelector('[data-testid="job-main-card"]')
    const syncDetailsAfter = custDetailEl.querySelector('[data-testid="shared-job-sync-details"]')
    expect(mainCardAfter.compareDocumentPosition(logsCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(logsCard.compareDocumentPosition(syncDetailsAfter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    localFirst.setFeatureOptions({ jobActivityLogs: false })
    expect(custDetailEl.querySelector('[data-testid="job-activity-logs-card"]')).toBeNull()
    let soundBtn = custDetailEl.querySelector('[data-testid="btn-toggle-chat-sound"]')
    expect(soundBtn).not.toBeNull()
    expect(soundBtn.textContent.trim()).toBe('')
    expect(soundBtn.querySelector('svg')).not.toBeNull()
    expect(soundBtn.querySelector('[data-testid="chat-sound-off-slash"]')).toBeNull()
    soundBtn.click()
    soundBtn = custDetailEl.querySelector('[data-testid="btn-toggle-chat-sound"]')
    expect(soundBtn.textContent.trim()).toBe('')
    expect(soundBtn.querySelector('[data-testid="chat-sound-off-slash"]')).not.toBeNull()
    soundBtn.click()
    cleanupCustDetail()

    // 2. Shop Owner view: accepted online booking arrives in workshopState via shared_jobs,
    //    while a walk-in reception booking STILL shows Tracking QR & full workshop controls!
    const sharedCustJob = JSON.parse(
      JSON.stringify(localFirst.riderState.jobs.find((j) => j.id === 'job_preshared_cust'))
    )
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      shopId: 'shop_camden_cycles'
    })
    localFirst.workshopState.jobs.push({ ...sharedCustJob, jobContext: 'workshop' })
    await localFirst.saveJob({
      id: 'job_walkin_shop',
      name: 'Walk-in Trek FX',
      createdByRole: 'shop',
      shopId: 'shop_camden_cycles',
      services: []
    })

    const shopRoutes = []
    const shopApp = { router: { push: (u) => shopRoutes.push(u) } }
    const shopJobsEl = document.createElement('div')
    const cleanupShopJobs = renderJobsView(shopJobsEl, shopApp)
    const shopOnlineCard = shopJobsEl.querySelector('[data-job-id="job_preshared_cust"]')
    const shopWalkinCard = shopJobsEl.querySelector('[data-job-id="job_walkin_shop"]')
    expect(shopOnlineCard.querySelector('.job-card-actions')).toBeNull()
    expect(shopWalkinCard.querySelector('.job-card-actions')).toBeNull()
    // Clicking status dropdown on card does NOT navigate, clicking card body DOES navigate
    shopWalkinCard.querySelector('[data-action="change-status"]').click()
    expect(shopRoutes.length).toBe(0)
    shopWalkinCard.click()
    expect(shopRoutes).toContain('/job/job_walkin_shop')
    cleanupShopJobs()

    // Shop Owner on JobView still sees Print Tag in context menu and full workshop parts/labour editor,
    // and does NOT see Accept/Reject buttons once already accepted
    const shopDetailEl = document.createElement('div')
    const shopDetailApp = createTestContextMenuApp()
    const cleanupShopDetail = renderJobView(shopDetailEl, shopDetailApp, { id: 'job_preshared_cust' })
    expect(
      shopDetailApp.contextMenuEl.querySelector('[data-testid="nav-menu-print-tag"]')
    ).not.toBeNull()
    expect(shopDetailEl.querySelector('[data-testid="job-parts-labour-editor"]')).not.toBeNull()
    expect(shopDetailEl.querySelector('[data-testid="shared-job-sync-details"]')).not.toBeNull()
    expect(shopDetailEl.querySelector('[data-testid="shop-booking-decision-panel"]')).toBeNull()
    expect(shopDetailEl.querySelector('[data-testid="btn-accept-job"]')).toBeNull()
    cleanupShopDetail()
  })

  it('lists the shop and people a shared job is synced with in the Shared Job Sync panel', async () => {
    localFirst.setRole('customer', { displayName: 'Jamie Rider' })
    await localFirst.saveJob({
      id: 'job_shared_with_list',
      name: 'Shared Touring Bike',
      createdByRole: 'customer',
      shopId: 'shop_camden_cycles',
      shopName: 'Camden Cycles',
      customer: { name: 'Jamie Rider', phone: '07700100157' },
      phone: '07700100157',
      sharing: {
        enabled: true,
        docId: 'doc_shared_with_list',
        password: 'pw-shared-list',
        readOnly: false,
        allowedPublicKeys: ['shop-key', 'mechanic-key']
      },
      chat: {
        '1-shop': {
          txt: 'We have your bike ready.',
          senderName: 'Camden Cycles',
          senderRole: 'shop',
          senderPublicKey: 'shop-key',
          timestamp: 1
        },
        '2-mechanic': {
          txt: 'Serviced the drivetrain.',
          senderName: 'Sam Wrench',
          senderRole: 'mechanic',
          senderPublicKey: 'mechanic-key',
          timestamp: 2
        }
      }
    })

    const customerEl = document.createElement('div')
    const customerApp = createTestContextMenuApp()
    const cleanupCustomer = renderJobView(customerEl, customerApp, {
      id: 'job_shared_with_list'
    })
    const customerParticipants = customerEl.querySelector(
      '[data-testid="shared-job-participants"]'
    )
    expect(customerParticipants).not.toBeNull()
    expect(customerParticipants.textContent).toContain('Bike Shop')
    expect(customerParticipants.textContent).toContain('Camden Cycles')
    expect(customerParticipants.textContent).toContain('Customer')
    expect(customerParticipants.textContent).toContain('Jamie Rider')
    expect(customerParticipants.textContent).toContain('Co-editor')
    expect(customerParticipants.textContent).toContain('Sam Wrench')
    expect(customerParticipants.querySelectorAll('.shared-with-you').length).toBe(1)
    cleanupCustomer()

    const sharedListJob = JSON.parse(
      JSON.stringify(localFirst.riderState.jobs.find((j) => j.id === 'job_shared_with_list'))
    )
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      shopId: 'shop_camden_cycles'
    })
    localFirst.workshopState.jobs.push({ ...sharedListJob, jobContext: 'workshop' })
    const shopEl = document.createElement('div')
    const shopApp = createTestContextMenuApp()
    const cleanupShop = renderJobView(shopEl, shopApp, { id: 'job_shared_with_list' })
    const shopParticipants = shopEl.querySelector('[data-testid="shared-job-participants"]')
    expect(shopParticipants).not.toBeNull()
    expect(shopParticipants.textContent).toContain('Camden Cycles')
    expect(shopParticipants.textContent).toContain('Jamie Rider')
    expect(shopParticipants.textContent).toContain('Sam Wrench')
    expect(shopParticipants.querySelectorAll('.shared-with-you').length).toBe(1)
    cleanupShop()
  })

  it('removes Accept/Reject controls for all roles once accepted and highlights the Invoice link once completed', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      shopId: 'shop_camden_cycles'
    })
    await localFirst.saveJob({
      id: 'job_accept_inv_1',
      name: 'Kona Rove DL',
      createdByRole: 'customer',
      shopId: 'shop_camden_cycles',
      shopName: 'Camden Cycles',
      booking: {
        status: 'pending',
        customerDropOffTime: '2026-12-12 09:00'
      },
      services: [{ id: 's1', type: 'service', title: 'Full Service', price: 85, num: 1 }]
    })

    // 1. While pending: Workshop ('shop' & legacy aliases) sees Accept/Reject; Rider ('customer') does NOT; no completed invoice callout yet
    for (const [role, shouldSeeDecision] of [
      ['shop', true],
      ['receptionist', true],
      ['mechanic', true],
      ['customer', false]
    ]) {
      if (role === 'customer') {
        const custCopy = JSON.parse(
          JSON.stringify(localFirst.workshopState.jobs.find((j) => j.id === 'job_accept_inv_1'))
        )
        localFirst.setRole(role, { displayName: `User ${role}` })
        localFirst.riderState.jobs = [{ ...custCopy, jobContext: 'personal' }]
      } else {
        localFirst.setRole(role, { displayName: `User ${role}` })
      }
      const el = document.createElement('div')
      const roleApp = createTestContextMenuApp()
      const cleanup = renderJobView(el, roleApp, { id: 'job_accept_inv_1' })
      if (shouldSeeDecision) {
        expect(el.querySelector('[data-testid="shop-booking-decision-panel"]')).not.toBeNull()
        expect(el.querySelector('[data-testid="btn-accept-job"]')).not.toBeNull()
      } else {
        expect(el.querySelector('[data-testid="shop-booking-decision-panel"]')).toBeNull()
        expect(el.querySelector('[data-testid="btn-accept-job"]')).toBeNull()
      }
      expect(el.querySelector('[data-testid="completed-invoice-callout"]')).toBeNull()
      expect(
        roleApp.contextMenuEl.querySelector('[data-testid="nav-menu-invoice"]').className
      ).not.toContain('context-nav-item-primary')
      cleanup()
    }

    // 2. Receptionist accepts the booking -> Accept/Reject panel disappears for EVERY role (including Shop Owner who didn't click Accept)
    localFirst.setRole('receptionist', { displayName: 'Claire' })
    await localFirst.acceptJobBooking('job_accept_inv_1', {
      shopConfirmedTime: '2026-12-12 09:30'
    })
    for (const role of ['shop', 'receptionist', 'mechanic', 'customer']) {
      if (role === 'customer') {
        const custCopy = JSON.parse(
          JSON.stringify(localFirst.workshopState.jobs.find((j) => j.id === 'job_accept_inv_1'))
        )
        localFirst.setRole(role, { displayName: `User ${role}` })
        localFirst.riderState.jobs = [{ ...custCopy, jobContext: 'personal' }]
      } else {
        localFirst.setRole(role, { displayName: `User ${role}` })
      }
      const el = document.createElement('div')
      const cleanup = renderJobView(el, {}, { id: 'job_accept_inv_1' })
      expect(el.querySelector('[data-testid="shop-booking-decision-panel"]')).toBeNull()
      expect(el.querySelector('[data-testid="btn-accept-job"]')).toBeNull()
      expect(el.querySelector('[data-testid="btn-reject-job"]')).toBeNull()
      expect(el.querySelector('[data-testid="customer-dropoff-time-input"]')).toBeNull()
      expect(el.querySelector('[data-testid="booking-status-label"]').textContent).toContain(
        'Accepted'
      )
      cleanup()
    }

    // 3. Once completed (Ready / Collected), JobView renders a prominent Invoice callout & upgrades top/card Invoice buttons to btn-primary
    localFirst.setRole('shop', { displayName: 'Alex' })
    await localFirst.updateJobStatus('job_accept_inv_1', 'Ready')

    const invRoutes = []
    const jobsEl = document.createElement('div')
    const cleanupJobs = renderJobsView(jobsEl, {
      route: { query: { status: 'Ready' } },
      router: { push: (u) => invRoutes.push(u) }
    })
    const jobCard = jobsEl.querySelector('[data-job-id="job_accept_inv_1"]')
    expect(jobCard).not.toBeNull()
    expect(jobCard.querySelector('.job-card-actions')).toBeNull()
    jobCard.click()
    expect(invRoutes).toContain('/job/job_accept_inv_1')
    cleanupJobs()

    for (const role of ['shop', 'receptionist', 'customer']) {
      if (role === 'customer') {
        const custCopy = JSON.parse(
          JSON.stringify(localFirst.workshopState.jobs.find((j) => j.id === 'job_accept_inv_1'))
        )
        localFirst.setRole(role, { displayName: `User ${role}` })
        localFirst.riderState.jobs = [{ ...custCopy, jobContext: 'personal' }]
      } else {
        localFirst.setRole(role, { displayName: `User ${role}` })
      }
      const detailEl = document.createElement('div')
      const detailApp = createTestContextMenuApp()
      const cleanupDetail = renderJobView(detailEl, detailApp, { id: 'job_accept_inv_1' })
      const callout = detailEl.querySelector('[data-testid="completed-invoice-callout"]')
      expect(callout).not.toBeNull()
      expect(callout.textContent).toContain('Invoice Ready')
      expect(callout.textContent).toContain('85.00')
      const promBtn = detailEl.querySelector('[data-testid="btn-prominent-invoice"]')
      expect(promBtn).not.toBeNull()
      expect(promBtn.getAttribute('href')).toBe('/jobs/job_accept_inv_1/invoice')
      expect(
        detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-invoice"]').className
      ).toContain('context-nav-item-primary')
      cleanupDetail()
    }
  })

  it('generates a unique rotating Front-Desk QR, auto-claims on scan, auto-opens on front desk, and sends filled walk-ins to To-Do even with zero parts', async () => {
    // 1. Route matching for /shop/:shopSlug/checkin and /checkin
    expect(matchRoute('/shop/camden-cycles/checkin')).toMatchObject({
      route: { name: 'shop-checkin' },
      params: { shopSlug: 'camden-cycles' }
    })
    expect(matchRoute('/checkin')).toMatchObject({
      route: { name: 'checkin' }
    })

    // 2. Desk QR button is visible to Shop Owner & Receptionist, hidden from Mechanic & Customer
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

    let deskNavigatedTo = ''
    const shopJobsEl = document.createElement('div')
    const cleanupShopJobs = renderJobsView(shopJobsEl, {
      route: { query: { switchRole: '1' }, meta: { section: 'jobs' } },
      router: {
        navigate: (url) => {
          deskNavigatedTo = url
        }
      }
    })
    expect(shopJobsEl.querySelector('[data-testid="role-onboarding"]')).not.toBeNull()
    const deskBtn = shopJobsEl.querySelector('[data-testid="btn-desk-checkin-qr"]')
    expect(deskBtn).not.toBeNull()
    expect(deskBtn.getAttribute('href')).toBe('/desk-qr')
    deskBtn.click()
    await new Promise((r) => setTimeout(r, 20))
    expect(shopJobsEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).not.toBeNull()
    expect(shopJobsEl.querySelector('.share-modal-backdrop')).toBeNull()
    expect(shopJobsEl.querySelector('.jobs-title')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    const deskUrl1 = shopJobsEl.querySelector('[data-testid="desk-checkin-url"]').value
    expect(deskUrl1).toContain('/shop/camden-cycles/checkin?t=dsk_')
    expect(shopJobsEl.querySelector('[data-testid="desk-checkin-qr-svg"] svg')).not.toBeNull()

    // Manual rotate generates a distinct unique QR URL
    shopJobsEl.querySelector('[data-testid="btn-rotate-desk-qr"]').click()
    const deskUrl2 = shopJobsEl.querySelector('[data-testid="desk-checkin-url"]').value
    expect(deskUrl2).toContain('/shop/camden-cycles/checkin?t=dsk_')
    expect(deskUrl2).not.toBe(deskUrl1)
    const activeToken = new URL(deskUrl2, 'http://localhost').searchParams.get('t')
    expect(activeToken).toMatch(/^dsk_[A-Z0-9]{4}_/)

    // Print QR preview renders cleanly
    shopJobsEl.querySelector('[data-testid="btn-print-desk-qr"]').click()
    expect(shopJobsEl.querySelector('[data-testid="desk-checkin-print-placard"]')).not.toBeNull()

    // When the active unique deskToken arrives via incoming_booking, front desk auto-opens that exact job & rotates the QR!
    const claimedIncomingJob = {
      id: 'job_desk_claim_test',
      name: 'Walk-In #TEST',
      status: 'Booked',
      booking: {
        status: 'accepted',
        walkInCheckIn: true,
        needsShopDetails: true,
        deskToken: activeToken
      }
    }
    localFirst.emitChange('incoming_booking', { job: claimedIncomingJob })
    expect(deskNavigatedTo).toBe('/jobs/job_desk_claim_test')
    expect(shopJobsEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).toBeNull()
    cleanupShopJobs()

    localFirst.setRole('customer', { displayName: 'Dave Rider' })
    const riderSwitchEl = document.createElement('div')
    const cleanupRiderSwitch = renderJobsView(riderSwitchEl, {
      route: { query: { switchRole: '1' }, meta: { section: 'jobs' } }
    })
    expect(riderSwitchEl.querySelector('[data-testid="role-onboarding"]')).not.toBeNull()
    expect(riderSwitchEl.querySelector('[data-testid="btn-desk-checkin-qr"]')).toBeNull()
    cleanupRiderSwitch()

    // 3. Brand-new walk-in customer (fresh storage, NO role yet) scans /shop/camden-cycles/checkin?t=<token>
    //    -> IMMEDIATELY auto-claims the unique ticket BEFORE even filling out the form!
    resetTestEnv()
    expect(localFirst.hasRole()).toBe(false)
    let submittedReq = null
    const origSubmit = localFirst.submitBookingRequestToShop
    const origFetchBundle = localFirst.fetchPublicShopBundle
    localFirst.fetchPublicShopBundle = async () => ({
      shopId: 'shop_camden_cycles',
      shopName: 'Camden Cycles',
      openingHours: 'Mon-Sat 9:00-18:00',
      bookingEncryptionPublicKey: bookingKp.publicKeyBase64,
      ownerPublicKey: 'pk_shop_owner_test'
    })
    const origVerify = localFirst.verifyPublicShopShareBundle
    localFirst.verifyPublicShopShareBundle = async () => ({ valid: true })
    localFirst.submitBookingRequestToShop = async (jobId, opts) => {
      submittedReq = { jobId, opts }
      return { sent: true, shopId: opts.shopId }
    }

    let navigatedTo = ''
    try {
      const checkInEl = document.createElement('div')
      const cleanupCheckIn = renderCheckInView(
        checkInEl,
        {
          route: { query: { t: activeToken } },
          router: {
            replace: (url) => {
              navigatedTo = url
            }
          }
        },
        { shopSlug: 'camden-cycles' }
      )
      await new Promise((r) => setTimeout(r, 40))

      // Immediately claimed on scan with zero role onboarding!
      expect(checkInEl.querySelector('[data-testid="role-onboarding"]')).toBeNull()
      expect(checkInEl.querySelector('[data-testid="walkin-ticket-claimed-banner"]')).not.toBeNull()
      expect(localFirst.state.role).toBe('customer')
      expect(submittedReq).not.toBeNull()
      expect(submittedReq.opts.shopId).toBe('shop_camden_cycles')

      const claimedJob = localFirst.state.jobs.find((j) => j.id === submittedReq.jobId)
      expect(claimedJob).toBeDefined()
      expect(claimedJob.booking.walkInCheckIn).toBe(true)
      expect(claimedJob.booking.needsShopDetails).toBe(true)
      expect(claimedJob.booking.deskToken).toBe(activeToken)
      expect(claimedJob.services).toEqual([])

      // Customer optionally adds Name + Phone and opens live ticket
      checkInEl.querySelector('[data-testid="checkin-customer-name"]').value = 'Maya Patel'
      checkInEl.querySelector('[data-testid="checkin-customer-phone"]').value = '+44 7700 900777'
      checkInEl
        .querySelector('[data-testid="walkin-checkin-form"]')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 40))
      expect(navigatedTo).toMatch(/^\/jobs\/job_/)
      expect(localFirst.state.profile.displayName).toBe('Maya Patel')
      cleanupCheckIn()

      // 4. Receptionist opens the claimed job (imported into workshopState via shared booking) -> Fill Out Walk-In Job Details form is auto-expanded;
      //    saving with ZERO parts automatically moves the job straight to ToDo for the Mechanic!
      const claimedCopy = JSON.parse(JSON.stringify(claimedJob))
      localFirst.setRole('receptionist', { displayName: 'Claire', shopName: 'Camden Cycles' })
      localFirst.workshopState.jobs.push({ ...claimedCopy, jobContext: 'workshop' })
      const recDetailEl = document.createElement('div')
      const cleanupRecDetail = renderJobView(recDetailEl, {}, { id: claimedJob.id })
      expect(recDetailEl.querySelector('[data-testid="detail-edit-job-form"]')).not.toBeNull()
      recDetailEl.querySelector('[data-testid="detail-edit-bike-make"]').value = 'Brompton'
      recDetailEl.querySelector('[data-testid="detail-edit-bike-model"]').value = 'C Line Explore'
      recDetailEl.querySelector('[data-testid="detail-edit-bike-frame"]').value = 'BRM-88412'
      recDetailEl.querySelector('[data-testid="detail-edit-notes"]').value =
        'Sturmey Archer indicator chain & gear cable'
      recDetailEl.querySelector('[data-testid="btn-save-detail-job-fields"]').click()
      await new Promise((r) => setTimeout(r, 40))

      const filledJob = localFirst.state.jobs.find((j) => j.id === claimedJob.id)
      expect(filledJob.name).toBe('Brompton C Line Explore')
      expect(filledJob.booking.needsShopDetails).toBe(false)
      expect(filledJob.services.length).toBe(0)
      expect(getStatus(filledJob)).toBe('ToDo')
      expect(
        localFirst.getVisibleJobsForRole('mechanic').some((j) => j.id === claimedJob.id)
      ).toBe(true)
      const filledBike = localFirst.getBike(filledJob.bike)
      expect(filledBike.make).toBe('Brompton')
      expect(filledBike.model).toBe('C Line Explore')
      expect(filledBike.frameNumber).toBe('BRM-88412')
      cleanupRecDetail()
    } finally {
      localFirst.submitBookingRequestToShop = origSubmit
      localFirst.fetchPublicShopBundle = origFetchBundle
      localFirst.verifyPublicShopShareBundle = origVerify
    }
  })

  it('locks accepted jobs for customers (keeping chat open), signs off completed jobs cryptographically, and keeps verified sign-off permanently in bike history even after job deletion', async () => {
    // 1. Customer books a job with a bike
    localFirst.setRole('customer', { displayName: 'Sam Rider' })
    const bike = await localFirst.saveBike({
      make: 'Orbea',
      model: 'Avant H40',
      frameNumber: 'ORB-55120',
      color: '#2563eb'
    })
    await localFirst.saveJob({
      id: 'job_lock_signoff_1',
      name: 'Orbea Avant H40',
      bike: bike.id,
      createdByRole: 'customer',
      shopId: 'shop_camden_cycles',
      shopName: 'Camden Cycles',
      status: 'Booked',
      services: [{ id: 'srv_1', title: 'Full Service', type: 'service', num: 1, price: 85 }],
      booking: {
        status: 'pending',
        customerDropOffTime: 'Tomorrow 10:00',
        shopName: 'Camden Cycles',
        deliveryStatus: 'sent'
      },
      sharing: {
        enabled: true,
        docId: 'shared_lock_signoff_1',
        password: 'test-share-password',
        readOnly: false,
        enableChat: true
      }
    })

    // Before acceptance, customer is NOT locked
    let job = localFirst.state.jobs.find((j) => j.id === 'job_lock_signoff_1')
    expect(localFirst.isJobLockedForCustomer(job, 'customer')).toBe(false)
    expect(localFirst.canUpdateJobStatusTo(job, 'ToDo', 'customer')).toBe(true)

    // 2. Shop accepts the booking -> now customer is fully edit-locked (UI + core + sync), chat stays open!
    const incomingLockJob = JSON.parse(
      JSON.stringify(localFirst.riderState.jobs.find((j) => j.id === 'job_lock_signoff_1'))
    )
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    localFirst.workshopState.jobs.push({ ...incomingLockJob, jobContext: 'workshop' })
    await localFirst.acceptJobBooking('job_lock_signoff_1', {
      shopConfirmedTime: 'Tomorrow 10:30'
    })
    const acceptedMirror = JSON.parse(
      JSON.stringify(localFirst.workshopState.jobs.find((j) => j.id === 'job_lock_signoff_1'))
    )

    localFirst.setRole('customer', { displayName: 'Sam Rider' })
    localFirst.riderState.jobs = [{ ...acceptedMirror, jobContext: 'personal' }]
    job = localFirst.state.jobs.find((j) => j.id === 'job_lock_signoff_1')
    expect(localFirst.isJobLockedForCustomer(job, 'customer')).toBe(true)
    expect(localFirst.isSharedJobUploadBlockedForCurrentRole(job)).toBe(true)

    // Programmatic mutations as customer must all be blocked once accepted
    expect(await localFirst.updateJobStatus('job_lock_signoff_1', 'Ready')).toBe(false)
    expect(await localFirst.addJobPart('job_lock_signoff_1', { title: 'Rogue Part', itemPrice: 1 })).toBeNull()
    expect(await localFirst.addJobLabour('job_lock_signoff_1', { title: 'Rogue Labour', rate: 10 })).toBeNull()
    expect(await localFirst.saveLog('job_lock_signoff_1', '2026-12-04', 1, 'Rogue log')).toBe(false)
    expect(await localFirst.saveJob({ ...job, name: 'Tampered Name' })).toBe(false)
    await expect(localFirst.signOffJob('job_lock_signoff_1')).rejects.toThrow(/Only bike shop staff/)
    expect(localFirst.state.jobs.find((j) => j.id === 'job_lock_signoff_1').name).toBe('Orbea Avant H40')

    // Customer JobView hides all edit controls, disables status buttons, shows locked notice, keeps chat open
    const custDetailEl = document.createElement('div')
    const cleanupCustDetail = renderJobView(custDetailEl, {}, { id: 'job_lock_signoff_1' })
    expect(custDetailEl.querySelector('[data-testid="customer-job-locked-notice"]')).not.toBeNull()
    expect(custDetailEl.querySelector('[data-testid="job-parts-labour-editor"]')).toBeNull()
    expect(custDetailEl.querySelector('[data-testid="workshop-log-editor"]')).toBeNull()
    expect(custDetailEl.querySelector('[data-testid="shop-signoff-panel"]')).toBeNull()
    const statusBtns = Array.from(custDetailEl.querySelectorAll('[data-status-step]'))
    expect(statusBtns.length).toBeGreaterThan(0)
    expect(statusBtns.every((b) => b.disabled)).toBe(true)
    expect(custDetailEl.querySelector('#chat-msg-input')).not.toBeNull()
    expect(custDetailEl.querySelector('#btn-send-chat')).not.toBeNull()
    cleanupCustDetail()

    // Customer JobsView hides Edit and + Parts buttons on accepted job card
    const custJobsEl = document.createElement('div')
    const cleanupCustJobs = renderJobsView(custJobsEl, {})
    expect(custJobsEl.querySelector('[data-testid="btn-edit-job-job_lock_signoff_1"]')).toBeNull()
    expect(custJobsEl.querySelector('[data-action="toggle-job-parts-labour"]')).toBeNull()
    cleanupCustJobs()

    // 3. Shop adds a part, completes to Ready, and cryptographically signs off the job
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    await localFirst.addJobPart('job_lock_signoff_1', {
      title: 'Shimano 11-Speed Chain',
      itemPrice: 28,
      labourPrice: 12
    })
    await localFirst.updateJobStatus('job_lock_signoff_1', 'Ready')

    const shopDetailEl = document.createElement('div')
    const cleanupShopDetail = renderJobView(shopDetailEl, {}, { id: 'job_lock_signoff_1' })
    expect(shopDetailEl.querySelector('[data-testid="shop-signoff-panel"]')).not.toBeNull()
    shopDetailEl.querySelector('[data-testid="signoff-note-input"]').value =
      'Test ridden, gears & brakes dialed in'
    shopDetailEl.querySelector('[data-testid="btn-signoff-job"]').click()
    await new Promise((r) => setTimeout(r, 60))

    const signedJob = localFirst.state.jobs.find((j) => j.id === 'job_lock_signoff_1')
    expect(localFirst.isJobSignedOff(signedJob)).toBe(true)
    expect(signedJob.signOff.shopName).toBe('Camden Cycles')
    expect(signedJob.signOff.signedByName).toBe('Alex')
    expect(signedJob.signOff.totalCost).toBe(125)
    expect(signedJob.signOff.note).toBe('Test ridden, gears & brakes dialed in')

    // Cryptographic verification succeeds for authentic signOff and fails if tampered
    const validCheck = await localFirst.verifyJobSignOff(signedJob.signOff)
    expect(validCheck.valid).toBe(true)
    const tamperedCheck = await localFirst.verifyJobSignOff({
      ...signedJob.signOff,
      totalCost: 999
    })
    expect(tamperedCheck.valid).toBe(false)

    // Signed off at Ready is NOT locked yet: extras can still be added to the invoice when the
    // customer arrives (e.g. a lock or light), which clears the preliminary sign-off for re-signing.
    expect(shopDetailEl.querySelector('[data-testid="job-signoff-banner"]')).not.toBeNull()
    expect(shopDetailEl.querySelector('[data-testid="shop-signoff-panel"]')).toBeNull()
    expect(localFirst.isJobWorkLocked(signedJob, 'shop')).toBe(false)
    expect(localFirst.canUpdateJobStatusTo(signedJob, 'ToDo', 'shop')).toBe(true)
    expect(localFirst.canUpdateJobStatusTo(signedJob, 'Collected', 'shop')).toBe(true)
    const lateLock = await localFirst.addJobPart('job_lock_signoff_1', {
      title: 'Late Lock',
      itemPrice: 15,
      labourPrice: 0
    })
    expect(lateLock).not.toBeNull()
    const editedJob = localFirst.state.jobs.find((j) => j.id === 'job_lock_signoff_1')
    expect(localFirst.isJobSignedOff(editedJob)).toBe(false)
    expect(
      localFirst
        .getBike(bike.id)
        .history.find((h) => h.id === 'signoff_job_lock_signoff_1')
    ).toBeUndefined()

    // Fresh shop view at Ready still shows the parts/labour + log editors and sign-off panel
    cleanupShopDetail()
    const shopReadyEl = document.createElement('div')
    const cleanupShopReady = renderJobView(shopReadyEl, {}, { id: 'job_lock_signoff_1' })
    expect(shopReadyEl.querySelector('[data-testid="job-parts-labour-editor"]')).not.toBeNull()
    expect(shopReadyEl.querySelector('[data-testid="shop-signoff-panel"]')).not.toBeNull()
    cleanupShopReady()
    expect(
      await localFirst.saveLog('job_lock_signoff_1', '2026-12-04', 1, 'Added lock at collection')
    ).not.toBe(false)

    // Re-signing at Ready captures the added lock in the signed total
    await localFirst.signOffJob('job_lock_signoff_1')
    const resignedJob = localFirst.state.jobs.find((j) => j.id === 'job_lock_signoff_1')
    expect(localFirst.isJobSignedOff(resignedJob)).toBe(true)
    expect(resignedJob.signOff.totalCost).toBe(140)

    // Marking Collected locks the job: work edits are rejected, only filing remains
    await localFirst.updateJobStatus('job_lock_signoff_1', 'Collected')
    expect(getStatus(localFirst.state.jobs.find((j) => j.id === 'job_lock_signoff_1'))).toBe('Collected')
    expect(localFirst.isJobWorkLocked(resignedJob, 'shop')).toBe(true)
    expect(await localFirst.addJobPart('job_lock_signoff_1', { title: 'Too Late Part', itemPrice: 5 })).toBeNull()
    expect(localFirst.canUpdateJobStatusTo(resignedJob, 'ToDo', 'shop')).toBe(false)
    expect(localFirst.canUpdateJobStatusTo(resignedJob, 'filed', 'shop')).toBe(true)

    // 4. Signed-off repair is permanently stamped into bike.history[] and survives job deletion!
    const stampedBike = localFirst.getBike(bike.id)
    const signedEntry = stampedBike.history.find((h) => h.id === 'signoff_job_lock_signoff_1')
    expect(signedEntry).toBeDefined()
    expect(signedEntry.signedOff).toBe(true)
    expect(signedEntry.shop).toBe('Camden Cycles')
    expect(signedEntry.cost).toBe(140)

    // Customer deletes the old job card from /jobs -> verified history stays on the bike forever!
    localFirst.setRole('customer', { displayName: 'Sam Rider' })
    localFirst.deleteJob('job_lock_signoff_1')
    expect(localFirst.state.jobs.some((j) => j.id === 'job_lock_signoff_1')).toBe(false)
    const historyAfterDelete = localFirst.getBikeFullHistory(bike.id)
    expect(historyAfterDelete.length).toBe(1)
    expect(historyAfterDelete[0].signedOff).toBe(true)
    expect(historyAfterDelete[0].title).toContain('Shimano 11-Speed Chain')
    expect((await localFirst.verifyJobSignOff(historyAfterDelete[0].signOff)).valid).toBe(true)

    const custBikesEl = document.createElement('div')
    const cleanupCustBikes = renderJobsView(custBikesEl, {})
    custBikesEl.querySelector(`[data-action="toggle-bike-history"][data-bike-id="${bike.id}"]`).click()
    await new Promise((r) => setTimeout(r, 50))
    expect(custBikesEl.querySelector('[data-testid="bike-history-signoff-badge"]')).not.toBeNull()
    expect(custBikesEl.querySelector('[data-testid="permanent-bike-history-badge"]')).not.toBeNull()
    expect(
      custBikesEl
        .querySelector('[data-signoff-verify-badge="signoff_job_lock_signoff_1"]')
        ?.getAttribute('data-verified')
    ).toBe('true')
    cleanupCustBikes()
  })

  it('keeps a Ready job editable for collection-time extras and locks + signs off only at Collected', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    const bike = await localFirst.saveBike({
      make: 'Trek',
      model: 'FX 3',
      color: '#3366ff',
      customer: { name: 'Jamie', phone: '07700 900001' }
    })
    await localFirst.saveJob({
      id: 'job_collect_lock_1',
      name: 'Trek FX 3',
      bike: bike.id,
      customer: { name: 'Jamie', phone: '07700 900001' },
      services: [{ id: 'svc_puncture', title: 'Puncture Repair', type: 'service', price: 20, num: 1 }],
      logs: {}
    })
    await localFirst.updateJobStatus('job_collect_lock_1', 'Ready')

    // Ready but unsigned: still fully editable, nothing locked
    let job = localFirst.state.jobs.find((j) => j.id === 'job_collect_lock_1')
    expect(localFirst.isJobSignedOff(job)).toBe(false)
    expect(localFirst.isJobWorkLocked(job, 'shop')).toBe(false)

    // Customer arrives and wants a light added to the invoice before paying
    const light = await localFirst.addJobPart('job_collect_lock_1', {
      title: 'Front Light',
      itemPrice: 18,
      labourPrice: 0
    })
    expect(light).not.toBeNull()

    // Collected: automatically signed off with the final total (incl. the light) and locked
    await localFirst.updateJobStatus('job_collect_lock_1', 'Collected')
    job = localFirst.state.jobs.find((j) => j.id === 'job_collect_lock_1')
    expect(getStatus(job)).toBe('Collected')
    expect(localFirst.isJobSignedOff(job)).toBe(true)
    expect(job.signOff.totalCost).toBe(38)
    expect((await localFirst.verifyJobSignOff(job.signOff)).valid).toBe(true)
    expect(localFirst.isJobWorkLocked(job, 'shop')).toBe(true)
    expect(await localFirst.addJobPart('job_collect_lock_1', { title: 'Too Late', itemPrice: 5 })).toBeNull()
    expect(
      localFirst
        .getBike(bike.id)
        .history.find((h) => h.id === 'signoff_job_collect_lock_1')?.cost
    ).toBe(38)
  })

  it('asks customer for browser notification permission after saving a job, routes to /notifications when enabled (all alerts ON by default), and filters browser alerts per preference', async () => {
    expect(matchRoute('/notifications')).toMatchObject({ route: { name: 'notifications' } })

    // All notification categories default to ON
    expect(localFirst.getNotificationPreferences()).toEqual({
      ready: true,
      awaitingCustomer: true,
      messages: true,
      bookingUpdates: true
    })

    const origNotification = window.Notification
    const dispatchedNotifications = []
    let requestPermissionCalls = 0
    let currentPerm = 'default'
    function MockNotification(title, options = {}) {
      dispatchedNotifications.push({ title, ...options })
    }
    Object.defineProperty(MockNotification, 'permission', {
      get: () => currentPerm,
      configurable: true
    })
    MockNotification.requestPermission = async () => {
      requestPermissionCalls += 1
      currentPerm = 'granted'
      return 'granted'
    }
    window.Notification = MockNotification

    try {
      // 1. Notifications NOT enabled yet (permission === 'default'):
      //    Customer saves a new job -> asks if they want to be alerted when bike is ready ->
      //    clicking "Yes, Alert Me" requests browser permission & then navigates to /notifications
      localFirst.setRole('customer', { displayName: 'Jordan Rider' })
      let pushedUrls = []
      const mockApp = {
        router: {
          push: (url) => {
            pushedUrls.push(url)
          }
        }
      }

      const custEl = document.createElement('div')
      const cleanupCust = renderJobsView(custEl, mockApp, {}, { section: 'new-job' })
      custEl.querySelector('#new-bike-make').value = 'Specialized'
      custEl.querySelector('#new-bike-model').value = 'Allez'
      custEl.querySelector('#btn-save-job').click()
      await new Promise((r) => setTimeout(r, 20))

      // Did not jump away before asking; displays Ready notification opt-in prompt
      expect(pushedUrls.length).toBe(0)
      const promptEl = custEl.querySelector('[data-testid="notification-optin-prompt"]')
      expect(promptEl).not.toBeNull()
      expect(promptEl.textContent).toContain('alerted when your bike is ready')

      // Customer says Yes -> requests browser permission -> browser grants -> redirects to /notifications
      custEl.querySelector('[data-testid="btn-enable-ready-notifications"]').click()
      await new Promise((r) => setTimeout(r, 20))
      expect(requestPermissionCalls).toBe(1)
      expect(pushedUrls.length).toBe(1)
      expect(pushedUrls[0]).toMatch(/^\/notifications\?job=job_/)
      cleanupCust()

      // 2. When notifications ARE already ON (permission === 'granted'):
      //    Saving another new job takes them straight to /notifications
      pushedUrls = []
      const custEl2 = document.createElement('div')
      const cleanupCust2 = renderJobsView(custEl2, mockApp, {}, { section: 'new-job' })
      custEl2.querySelector('#new-bike-make').value = 'Cannondale'
      custEl2.querySelector('#new-bike-model').value = 'CAAD13'
      custEl2.querySelector('#btn-save-job').click()
      await new Promise((r) => setTimeout(r, 20))
      expect(pushedUrls.length).toBe(1)
      expect(pushedUrls[0]).toMatch(/^\/notifications\?job=job_/)
      const secondJobId = new URLSearchParams(pushedUrls[0].split('?')[1]).get('job')
      cleanupCust2()

      // 3. NotificationsView renders Ready, AwaitingCustomer, Messages, BookingUpdates — all checked by default
      const notifEl = document.createElement('div')
      let savedReturnUrl = ''
      const cleanupNotif = renderNotificationsView(notifEl, {
        route: { query: { job: secondJobId } },
        router: {
          push: (url) => {
            savedReturnUrl = url
          }
        }
      })
      expect(notifEl.querySelector('[data-testid="notifications-view"]')).not.toBeNull()
      expect(notifEl.querySelector('[data-testid="pref-notif-ready"]').checked).toBe(true)
      expect(notifEl.querySelector('[data-testid="pref-notif-awaiting-customer"]').checked).toBe(true)
      expect(notifEl.querySelector('[data-testid="pref-notif-messages"]').checked).toBe(true)
      expect(notifEl.querySelector('[data-testid="pref-notif-booking-updates"]').checked).toBe(true)

      // Uncheck AwaitingCustomer -> persists preference and suppresses AwaitingCustomer browser notifications
      const awaitChk = notifEl.querySelector('[data-testid="pref-notif-awaiting-customer"]')
      awaitChk.checked = false
      awaitChk.dispatchEvent(new Event('change', { bubbles: true }))
      expect(localFirst.getNotificationPreferences().awaitingCustomer).toBe(false)
      expect(localFirst.getNotificationPreferences().ready).toBe(true)
      expect(localFirst.getNotificationPreferences().messages).toBe(true)

      notifEl
        .querySelector('[data-testid="notification-preferences-form"]')
        .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      expect(savedReturnUrl).toBe(`/jobs/${secondJobId}`)
      cleanupNotif()

      // 4. Verify NotificationService dispatches browser notifications for Ready & Messages, skips disabled AwaitingCustomer
      const sampleJob = localFirst.state.jobs.find((j) => j.id === secondJobId)
      localFirst.CLIENT_ID = 'cust_pub_key'

      await localFirst.NotificationService.notifyJobStatusChange({
        job: sampleJob,
        prevStatus: 'ToDo',
        nextStatus: 'AwaitingCustomer',
        writerPublicKey: 'shop_pub_key'
      })
      expect(dispatchedNotifications.length).toBe(0)

      await localFirst.NotificationService.notifyJobStatusChange({
        job: sampleJob,
        prevStatus: 'AwaitingCustomer',
        nextStatus: 'Ready',
        writerPublicKey: 'shop_pub_key'
      })
      expect(dispatchedNotifications.length).toBe(1)
      expect(dispatchedNotifications[0].title).toContain('Bike Ready: Cannondale CAAD13')

      await localFirst.NotificationService.notifyJobParticipants({
        job: sampleJob,
        jobId: sampleJob.id,
        docId: 'doc_notif_1',
        msgId: 'msg_notif_1',
        writerPublicKey: 'shop_pub_key',
        senderName: 'Alex',
        senderRole: 'shop',
        text: 'Ready whenever you want to swing by!'
      })
      expect(dispatchedNotifications.length).toBe(2)
      expect(dispatchedNotifications[1].body).toContain('Ready whenever you want to swing by!')
    } finally {
      window.Notification = origNotification
    }
  })

  it('exports portable signed bike history without seller PII and lets a new user import and cryptographically verify signatures', async () => {
    // 1. Shop performs repair and cryptographically signs it off on seller's bike
    localFirst.setRole('shop', {
      displayName: 'Alex Lead Tech',
      shopName: 'Camden Cycles',
      shopId: 'shop_camden'
    })
    await localFirst.saveBike({
      id: 'bike_sell_1',
      make: 'Brompton',
      model: 'C Line Explore',
      frameNumber: 'BRM-771234',
      color: '#1b6ca8',
      notes: 'Brooks B17 saddle',
      customer: {
        id: 'cust_seller_1',
        name: 'Maya Seller',
        phone: '+44 7700 900111',
        email: 'maya.seller@example.com'
      }
    })
    await localFirst.addBikeHistoryEntry('bike_sell_1', {
      id: 'hist_manual_1',
      date: '2026-10-01',
      title: 'Swapped Marathon tyres',
      notes: 'Done at home',
      addedBy: 'Owner'
    })
    await localFirst.saveJob({
      id: 'job_sell_signoff_1',
      name: 'Brompton C Line Explore',
      bike: 'bike_sell_1',
      theBike: {
        id: 'bike_sell_1',
        make: 'Brompton',
        model: 'C Line Explore',
        frameNumber: 'BRM-771234',
        color: '#1b6ca8'
      },
      customer: {
        name: 'Maya Seller',
        phone: '+44 7700 900111',
        email: 'maya.seller@example.com'
      },
      status: 'Ready',
      services: [
        {
          id: 'srv_hub',
          type: 'labour',
          title: 'Sturmey Archer Hub Service',
          labourPrice: 65,
          price: 65,
          num: 1
        }
      ]
    })
    await localFirst.signOffJob('job_sell_signoff_1', {
      note: 'Hub rebuilt & test ridden'
    })

    // Export bike history bundle as Seller (Customer) from their synced personal bike copy and confirm zero seller PII
    const signedBikeMirror = JSON.parse(
      JSON.stringify(localFirst.workshopState.bikes.find((b) => b.id === 'bike_sell_1'))
    )
    const signedJobMirror = JSON.parse(
      JSON.stringify(localFirst.workshopState.jobs.find((j) => j.id === 'job_sell_signoff_1'))
    )
    localFirst.setRole('customer', { displayName: 'Maya Seller' })
    localFirst.riderState.bikes = [{ ...signedBikeMirror, bikeContext: 'personal' }]
    localFirst.riderState.jobs = [{ ...signedJobMirror, jobContext: 'personal' }]
    const bundle = localFirst.exportBikeHistoryBundle('bike_sell_1')
    const bundleJson = JSON.stringify(bundle, null, 2)
    expect(bundle.format).toBe('bikefix_bike_history_v1')
    expect(bundle.bike.make).toBe('Brompton')
    expect(bundle.bike.model).toBe('C Line Explore')
    expect(bundle.bike.frameNumber).toBe('BRM-771234')
    expect(bundle.history.length).toBeGreaterThanOrEqual(2)
    expect(bundle.history.some((h) => h.signedOff && h.signOff?.shopName === 'Camden Cycles')).toBe(true)
    expect(bundleJson).not.toContain('maya.seller@example.com')
    expect(bundleJson).not.toContain('+44 7700 900111')
    expect(bundleJson).not.toContain('cust_seller_1')
    expect(localFirst.getBikeHistoryExportFilename(bundle)).toMatch(
      /^bike-history-brompton-c-line-explore-brm-771234-\d{4}-\d{2}-\d{2}\.json$/
    )

    // Check JobView Export Bike History button triggers download cleanly
    const origCreateObjUrl = URL.createObjectURL
    const origRevokeObjUrl = URL.revokeObjectURL
    let downloadedBlob = null
    URL.createObjectURL = (blob) => {
      downloadedBlob = blob
      return 'blob:test-bike-history'
    }
    URL.revokeObjectURL = () => {}
    try {
      const jobDetailEl = document.createElement('div')
      const cleanupJobDetail = renderJobView(jobDetailEl, {}, { id: 'job_sell_signoff_1' })
      jobDetailEl.querySelector('[data-testid="btn-job-export-bike-history"]').click()
      expect(downloadedBlob).not.toBeNull()
      expect(
        jobDetailEl.querySelector('#job-bike-history-export-status').textContent
      ).toContain('Exported')
      cleanupJobDetail()
    } finally {
      URL.createObjectURL = origCreateObjUrl
      URL.revokeObjectURL = origRevokeObjUrl
    }

    // 2. Brand-new user ("Sam Buyer", 0 bikes, 0 jobs, fresh device keys) imports the JSON file via /jobs UI
    await resetTestEnv()
    localFirst.setRole('customer', {
      displayName: 'Sam Buyer',
      phone: '+44 7700 900999',
      email: 'sam.buyer@example.com'
    })
    expect((localFirst.state.bikes || []).length).toBe(0)

    const buyerJobsEl = document.createElement('div')
    const cleanupBuyerJobs = renderJobsView(buyerJobsEl, {})
    const fileInput = buyerJobsEl.querySelector('[data-testid="input-import-bike-history"]')
    expect(fileInput).not.toBeNull()

    const file = new File([bundleJson], 'brompton-history.json', { type: 'application/json' })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    for (let i = 0; i < 60; i++) {
      const badge = buyerJobsEl.querySelector('[data-signoff-verify-badge]')
      if (badge && badge.getAttribute('data-verified') === 'true') break
      await new Promise((r) => setTimeout(r, 25))
    }

    // Buyer now owns the bike under Sam Buyer, with expanded verified signed history!
    expect(localFirst.state.bikes.length).toBe(1)
    const importedBike = localFirst.state.bikes[0]
    expect(importedBike.make).toBe('Brompton')
    expect(importedBike.model).toBe('C Line Explore')
    expect(importedBike.frameNumber).toBe('BRM-771234')
    expect(importedBike.customer?.name).toBe('Sam Buyer')
    expect(
      buyerJobsEl.querySelector(`[data-testid="bike-history-drawer-${importedBike.id}"]`)
    ).not.toBeNull()
    expect(buyerJobsEl.querySelector('[data-testid="bike-history-signoff-badge"]').textContent).toContain(
      'Camden Cycles'
    )
    expect(buyerJobsEl.querySelector('[data-testid="permanent-bike-history-badge"]')).not.toBeNull()
    const verifyPill = buyerJobsEl.querySelector('[data-signoff-verify-badge]')
    expect(verifyPill).not.toBeNull()
    expect(verifyPill.getAttribute('data-verified')).toBe('true')
    expect(verifyPill.textContent).toContain('Verified Signature')
    cleanupBuyerJobs()

    // 3. Re-importing matches by frameNumber without duplicating the bike, and detects signature tampering
    const secondImportRes = await localFirst.importBikeHistoryBundle(bundleJson)
    expect(secondImportRes.isNewBike).toBe(false)
    expect(localFirst.state.bikes.length).toBe(1)

    const tamperedBundle = JSON.parse(bundleJson)
    const signedIdx = tamperedBundle.history.findIndex((h) => h.signedOff && h.signOff)
    tamperedBundle.history[signedIdx].id = 'signoff_tampered_1'
    tamperedBundle.history[signedIdx].signOff.totalCost = 9999
    const tamperedRes = await localFirst.importBikeHistoryBundle(tamperedBundle)
    expect(tamperedRes.invalidSignatures).toBe(1)
  })

  it('shows claimed Desk QR walk-in jobs immediately to mechanics and preserves concurrent bike/repair work when customer submits contact info', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Desk', shopName: 'Camden Puncture Desk' })
    await localFirst.saveJob({
      id: 'job_regular_booked',
      name: 'Regular Non-WalkIn',
      createdByRole: 'shop',
      status: 'Booked'
    })
    await localFirst.saveJob({
      id: 'job_walkin_concurrent_20',
      name: 'Walk-In #PQ20',
      createdByRole: 'customer',
      status: 'Booked',
      booking: {
        status: 'accepted',
        walkInCheckIn: true,
        needsShopDetails: true,
        deskToken: 'dsk_PQ20_1234',
        deskCode: 'PQ20'
      },
      sharing: { enabled: true, docId: 'doc_walkin_pq20', password: 'pw12345678901234' },
      customer: { name: '', phone: '', email: '' },
      services: []
    })

    // Workshop sees claimed Desk QR walk-in alongside Booked jobs, whereas Rider does not see unowned shop jobs
    const shopVisible = localFirst.getVisibleJobsForRole('mechanic').map((j) => j.id)
    expect(shopVisible).toContain('job_walkin_concurrent_20')
    expect(shopVisible).toContain('job_regular_booked')
    expect(localFirst.getVisibleJobsForRole('customer').map((j) => j.id)).not.toContain(
      'job_regular_booked'
    )

    // Mechanic fills bike & adds £20 Puncture Repair -> moves to ToDo (needsShopDetails: false)
    localFirst.setRole('mechanic', { displayName: 'Dave Mechanic', shopName: 'Camden Puncture Desk' })
    await localFirst.saveJob({
      ...localFirst.state.jobs.find((j) => j.id === 'job_walkin_concurrent_20'),
      name: 'Trek FX 2',
      description: 'Rear wheel puncture',
      theBike: { make: 'Trek', model: 'FX 2', color: '#1b6ca8' },
      booking: {
        status: 'accepted',
        walkInCheckIn: true,
        needsShopDetails: false,
        deskToken: 'dsk_PQ20_1234',
        deskCode: 'PQ20'
      }
    })
    await localFirst.updateJobStatus('job_walkin_concurrent_20', 'ToDo')
    await localFirst.addJobPart('job_walkin_concurrent_20', {
      title: 'Puncture Repair',
      itemPrice: 8,
      labourPrice: 12
    })

    // Customer finishes CheckInView AFTER Mechanic has saved bike/£20 work:
    // allowWalkInCustomerContactUpdate preserves Mechanic's bike, services (£20), & ToDo while merging contact info!
    const mechJobMirror = JSON.parse(
      JSON.stringify(localFirst.workshopState.jobs.find((j) => j.id === 'job_walkin_concurrent_20'))
    )
    localFirst.setRole('customer', { displayName: 'Maya Patel' })
    localFirst.riderState.jobs = [{ ...mechJobMirror, jobContext: 'personal' }]
    const currBeforeCustSave = localFirst.state.jobs.find((j) => j.id === 'job_walkin_concurrent_20')
    const custOk = await localFirst.saveJob(
      {
        ...currBeforeCustSave,
        customer: { name: 'Maya Patel', phone: '+44 7700 900777', email: 'maya@example.com' },
        phone: '+44 7700 900777',
        email: 'maya@example.com',
        services: [], // stale client array must NOT wipe mechanic's £20 Puncture Repair
        status: 'Booked'
      },
      { allowWalkInCustomerContactUpdate: true }
    )
    expect(custOk).not.toBe(false)
    const mergedJob = localFirst.state.jobs.find((j) => j.id === 'job_walkin_concurrent_20')
    expect(mergedJob.customer.name).toBe('Maya Patel')
    expect(mergedJob.phone).toBe('+44 7700 900777')
    expect(mergedJob.email).toBe('maya@example.com')
    expect(mergedJob.name).toBe('Trek FX 2')
    expect(getStatus(mergedJob)).toBe('ToDo')
    expect(mergedJob.services.length).toBe(1)
    expect(mergedJob.services[0].price).toBe(20)
  })

  it('caches verified sign-off badge results across repeated renders and invalidates on tampered payload', async () => {
    const { verifySignOffBadges } = await import('../views/utils/historyBadges.js')
    const buildWrapper = (badgeKey) => {
      const el = document.createElement('div')
      el.innerHTML = `<span class="signoff-verify-pill" data-signoff-verify-badge="${badgeKey}">Verifying…</span>`
      return el
    }
    const baseSignOff = {
      jobId: 'job_cache_1',
      signedByPublicKey: 'pk_shop_1',
      signature: 'sig_valid_1',
      signedAt: 1700000000000,
      summary: 'Tune Up'
    }
    const mockCore = {
      buildCanonicalSignOffPayload: (s) => JSON.stringify(s),
      verifyJobSignOff: vi.fn(async (s) => ({ valid: s.summary === 'Tune Up' }))
    }

    const w1 = buildWrapper('entry_1')
    verifySignOffBadges(w1, [{ badgeKey: 'entry_1', signOff: baseSignOff }], mockCore)
    await vi.waitFor(() => {
      expect(w1.querySelector('[data-signoff-verify-badge="entry_1"]').getAttribute('data-verified')).toBe('true')
    })
    expect(mockCore.verifyJobSignOff).toHaveBeenCalledTimes(1)

    // Identical payload hits cache synchronously without calling verifyJobSignOff again
    const w2 = buildWrapper('entry_1')
    verifySignOffBadges(w2, [{ badgeKey: 'entry_1', signOff: { ...baseSignOff } }], mockCore)
    expect(w2.querySelector('[data-signoff-verify-badge="entry_1"]').getAttribute('data-verified')).toBe('true')
    expect(mockCore.verifyJobSignOff).toHaveBeenCalledTimes(1)

    // Tampered payload misses cache and re-verifies
    const w3 = buildWrapper('entry_1')
    verifySignOffBadges(
      w3,
      [{ badgeKey: 'entry_1', signOff: { ...baseSignOff, summary: 'Tampered' } }],
      mockCore
    )
    await vi.waitFor(() => {
      expect(w3.querySelector('[data-signoff-verify-badge="entry_1"]').getAttribute('data-verified')).toBe('false')
    })
    expect(mockCore.verifyJobSignOff).toHaveBeenCalledTimes(2)
  })

})
