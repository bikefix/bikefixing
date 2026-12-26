// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import localFirst, { STATUSES, getStatus, STORAGE_KEYS, COLLECTIONS, SIGNING_CONTRACTS } from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderHomeView } from '../views/HomeView.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderRoleOnboarding } from '../views/RoleOnboarding.js'
import { matchRoute } from '../router/index.js'
import { shopIdToSlug, slugToShopId, getShopStorefrontPath, getShopBookingPath, html, rawHtml } from '../views/viewUtils.js'

describe('Jobs, Bikes, Roles & Routing — roles, jobs & bikes', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('prompts first-time visitors on /jobs to choose Workshop or Rider', () => {
    const container = document.createElement('div')
    expect(localFirst.hasRole()).toBe(false)

    renderJobsView(container, {})

    const onboarding = container.querySelector('[data-testid="role-onboarding"]')
    expect(onboarding).not.toBeNull()
    expect(onboarding.textContent).toContain('Workshop')
    expect(onboarding.textContent).toContain('Rider')
    expect(onboarding.textContent).toContain(
      'Manage your bikes, book repairs, and track live updates from your workshop.'
    )
    expect(onboarding.textContent).toContain(
      'Manage workshop jobs, customers, parts catalogue, and public shop pages.'
    )

    // Choose "Workshop" -> shows Workshop setup step before proceeding when shopName is unset
    const nameInput = container.querySelector('#onboarding-display-name')
    nameInput.value = 'Camden Bikefix'
    container.querySelector('#btn-choose-shop').click()

    expect(localFirst.hasRole()).toBe(false)
    const shopSetup = container.querySelector('[data-testid="shop-owner-setup"]')
    expect(shopSetup).not.toBeNull()
    expect(shopSetup.textContent).toContain(
      'Add your shop details to continue. Data stays on this device until you publish or sync.'
    )
    expect(container.querySelector('#onboarding-shop-name').value).toBe('Camden Bikefix')

    container.querySelector('#onboarding-owner-name').value = 'Alex'
    container.querySelector('#onboarding-shop-phone').value = '+44 20 7946 0001'
    container.querySelector('#onboarding-shop-geohash').value = 'gcpvj0du'
    container.querySelector('#btn-complete-shop-setup').click()

    expect(localFirst.hasRole()).toBe(true)
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
    expect(localFirst.state.profile.displayName).toBe('Alex')
    expect(localFirst.state.profile.phone).toBe('+44 20 7946 0001')
    expect(localFirst.state.profile.geohash).toBe('gcpvj0du')
    expect(localFirst.state.profile.shopId).toBe('shop_camden_bikefix')

    // Onboarding is replaced by the local-first jobs dashboard
    expect(container.querySelector('[data-testid="role-onboarding"]')).toBeNull()
    expect(container.querySelector('[data-testid="shop-owner-setup"]')).toBeNull()
    expect(container.querySelector('[data-testid="active-role-badge"]')).toBeNull()
  })

  it('allows selecting Customer role on first visit and persists locally', () => {
    const container = document.createElement('div')
    renderJobsView(container, {})

    container.querySelector('#btn-choose-customer').click()

    expect(localFirst.state.role).toBe('customer')
    const rawSaved = localStorage.getItem(localFirst.STORAGE_KEY)
    expect(rawSaved).toBeTruthy()
    const parsed = JSON.parse(rawSaved)
    expect(parsed.version).toBe(3)
    expect(parsed.role).toBe('customer')
  })

  it('creates, updates status, logs notes, and persists repair jobs 100% locally', async () => {
    const container = document.createElement('div')
    localFirst.setRole('shop', { displayName: 'Bikefix Workshop' })

    renderJobsView(container, {}, {}, { section: 'new-job' })
    expect(container.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()

    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#new-customer-name').value = 'Sarah'
    container.querySelector('#new-job-notes').value = 'Replace rear brake cable'

    container.querySelector('[data-testid="btn-save-to-booked-job"]').click()

    expect(localFirst.state.habits.length).toBe(1)
    const job = localFirst.state.habits[0]
    expect(job.name).toBe('Brompton C Line')
    expect(job.customer.name).toBe('Sarah')
    expect(job.services).toEqual([])
    expect(job.maxPrice).toBe(45)
    expect(getStatus(job)).toBe('Booked')

    // Update status locally to Ready
    await localFirst.updateJobStatus(job.id, 'Ready', 'Bike is ready for collection')
    expect(getStatus(localFirst.state.habits[0])).toBe('Ready')

    // Render single JobView and verify details
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: job.id })
    expect(
      detailContainer.querySelector('[data-testid="job-current-status"]').textContent
    ).toBe('Ready')
    expect(detailContainer.textContent).toContain('Brompton C Line')
  })

  it('shop new-job form offers Save to To Do / Save to Booked (both open the job page; Booked also enables its Tracking QR)', async () => {
    localFirst.setRole('shop', { displayName: 'Bikefix Workshop' })
    await localFirst.savePart({
      id: 'p_todo_table',
      title: 'Inner Tube',
      itemPrice: 10,
      labourPrice: 5
    })

    // 1. Buttons replace the old "Save Job" / "Book In & Show Tracking QR" + Initial Status dropdown
    const routes = []
    const app = { router: { push: (url) => routes.push(url) } }
    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobsView(el, app, {}, { section: 'new-job' })
    try {
      expect(el.querySelector('#new-job-status')).toBeNull()
      expect(el.querySelector('[data-testid="btn-save-to-todo-job"]')?.textContent.trim()).toBe(
        'Save to To Do'
      )
      expect(el.querySelector('[data-testid="btn-save-to-booked-job"]')?.textContent.trim()).toBe(
        'Save to Booked'
      )
      const btnTexts = Array.from(el.querySelectorAll('button')).map((b) => b.textContent.trim())
      expect(btnTexts).not.toContain('Save Job')
      expect(btnTexts).not.toContain('Book In & Show Tracking QR')

      // 2. Staging a part shows the minimal items table (Item / Qty / Price)
      expect(el.querySelector('[data-testid="new-job-staged-parts-table"]')).toBeNull()
      el.querySelector('[data-action="stage-new-job-part"][data-part-id="p_todo_table"]').click()
      const itemsTable = el.querySelector('[data-testid="new-job-staged-parts-table"]')
      expect(itemsTable).not.toBeNull()
      expect(itemsTable.textContent).toContain('Inner Tube')
      expect(itemsTable.querySelectorAll('tbody tr').length).toBe(1)
      expect(itemsTable.querySelector('[data-stage-qty-idx="0"]')?.value).toBe('1')
      expect(itemsTable.querySelector('.staged-part-price')?.textContent).toContain('15')
      expect(el.querySelector('[data-testid="new-job-staged-parts"]').textContent).toContain(
        'Selected Parts (1)'
      )
      // The staged table mirrors the job-page services table (same class/columns)
      expect(itemsTable.classList.contains('services-table')).toBe(true)
      expect(itemsTable.querySelector('[data-testid="private-part-info-p_todo_table"]')).toBeNull()

      // Mark the staged part waiting (mirrors the job-page awaiting-parts panel)
      el.querySelector('[data-testid="btn-stage-awaiting-part"]').click()
      const awaitingSel = el.querySelector('[data-testid="staged-awaiting-part-status"]')
      expect(awaitingSel?.value).toBe('needs_order')
      awaitingSel.value = 'ordered'
      awaitingSel.dispatchEvent(new Event('change', { bubbles: true }))
      expect(el.querySelector('[data-testid="staged-awaiting-part-status"]')?.value).toBe('ordered')
      expect(window.location.hash).toContain('p_todo_table%3A1%3Ao')

      // 3. Save to To Do -> waiting part puts the job in AwaitingParts (like the job page),
      //    saves unshared, and opens the job page
      el.querySelector('#new-bike-make').value = 'Trek'
      el.querySelector('#new-bike-model').value = 'Domane'
      el.querySelector('#new-job-notes').value = 'Gear index'
      el.querySelector('[data-testid="btn-save-to-todo-job"]').click()
      const todoJob = localFirst.state.jobs.find((j) => j.name === 'Trek Domane')
      expect(todoJob).toBeTruthy()
      expect(getStatus(todoJob)).toBe('AwaitingParts')
      expect(todoJob.awaitingParts).toEqual([
        { partId: 'p_todo_table', title: 'Inner Tube', num: 1, status: 'ordered' }
      ])
      expect(todoJob.services?.[0]?.title).toBe('Inner Tube')
      expect(todoJob.sharing?.enabled).toBeFalsy()
      expect(routes).toEqual([`/jobs/${todoJob.id}`])
      routes.length = 0

      // The opened job page shows the waiting part in its awaiting-parts panel, no private info
      const todoDetailEl = document.createElement('div')
      const cleanupTodoDetail = renderJobView(todoDetailEl, {}, { id: todoJob.id })
      try {
        expect(todoDetailEl.querySelector('[data-testid="job-awaiting-parts"]')).not.toBeNull()
        expect(todoDetailEl.querySelector('[data-testid="awaiting-part-status"]')?.value).toBe(
          'ordered'
        )
        expect(todoDetailEl.querySelector('.services-table [data-testid^="private-part-info-"]')).toBeNull()

        // Everything after the parts picker sits in the collapsed "More" accordion
        const moreDetails = todoDetailEl.querySelector('[data-testid="job-more-details"]')
        expect(moreDetails?.open).toBe(false)
        expect(
          todoDetailEl.querySelector('[data-testid="job-more-summary"]')?.textContent.trim()
        ).toBe('More')
        expect(moreDetails?.querySelector('[data-testid="shop-signoff-panel"]')).not.toBeNull()
        expect(moreDetails?.querySelector('[data-testid="job-bike-history-card"]')).not.toBeNull()

        // Once expanded, it stays open across re-renders
        moreDetails.open = true
        moreDetails.dispatchEvent(new Event('toggle'))
        await localFirst.saveJob(todoJob)
        await new Promise((r) => setTimeout(r, 20))
        expect(todoDetailEl.querySelector('[data-testid="job-more-details"]')?.open).toBe(true)
      } finally {
        cleanupTodoDetail()
      }
    } finally {
      cleanup()
      el.remove()
    }

    // 3. Save to Booked -> shared Booked job, opens its job page (where the Tracking QR lives)
    const el2 = document.createElement('div')
    document.body.appendChild(el2)
    const cleanup2 = renderJobsView(el2, app, {}, { section: 'new-job' })
    let bookedJob
    try {
      el2.querySelector('#new-bike-make').value = 'Brompton'
      el2.querySelector('#new-bike-model').value = 'C Line'
      el2.querySelector('#new-job-notes').value = 'Brake cable'
      el2.querySelector('[data-testid="btn-save-to-booked-job"]').click()
      await new Promise((r) => setTimeout(r, 20))
      bookedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
      expect(bookedJob).toBeTruthy()
      expect(getStatus(bookedJob)).toBe('Booked')
      expect(bookedJob.sharing?.enabled).toBe(true)
      expect(routes).toEqual([`/jobs/${bookedJob.id}`])
      expect(el2.querySelector('[data-testid="share-job-modal"]')).toBeNull()
    } finally {
      cleanup2()
      el2.remove()
    }

    const detailEl = document.createElement('div')
    const cleanupDetail = renderJobView(detailEl, {}, { id: bookedJob.id })
    try {
      expect(detailEl.querySelector('[data-testid="job-detail-tracking-qr"] svg')).not.toBeNull()
    } finally {
      cleanupDetail()
    }
  })

  it('separates reusable bikes from jobs and tracks both past jobs and customer bike history', async () => {
    localFirst.setRole('customer', { displayName: 'Alex' })

    // 1. Add a reusable bike
    const savedBike = await localFirst.saveBike({
      make: 'Brompton',
      model: 'C Line Explore',
      color: '#009688',
      customer: { name: 'Alex' }
    })
    expect(localFirst.state.bikes.length).toBe(1)
    expect(savedBike.id).toBeTruthy()

    // 2. Customer adds past bike history (e.g. previous maintenance done)
    await localFirst.addBikeHistoryEntry(savedBike.id, {
      date: '2026-04-12',
      title: 'Fitted Schwalbe Marathon Racer tyres',
      notes: 'Front and rear tyres + tubes'
    })

    // 3. Create two separate jobs reusing the exact same bike
    await localFirst.saveJob({
      id: 'job_spring_tuneup',
      name: 'Spring Tune-Up',
      bike: savedBike.id,
      services: [{ title: 'Gear Adjustment', price: 25, num: 1 }],
      status: 'Collected',
      createdAt: '2026-06-01'
    })

    await localFirst.saveJob({
      id: 'job_autumn_service',
      name: 'Autumn Service',
      bike: savedBike.id,
      services: [{ title: 'Brake Pads & Chain', price: 65, num: 1 }],
      status: 'ToDo',
      createdAt: '2026-11-19'
    })

    // Still only 1 reusable bike in state.bikes, linked to 2 jobs
    expect(localFirst.state.bikes.length).toBe(1)
    const bikeJobs = localFirst.getJobsForBike(savedBike.id)
    expect(bikeJobs.length).toBe(2)

    // Full bike history includes both the 2 workshop jobs and the customer's manual entry
    const fullHistory = localFirst.getBikeFullHistory(savedBike.id)
    expect(fullHistory.length).toBe(3)
    expect(fullHistory.some((h) => h.title.includes('Schwalbe Marathon Racer'))).toBe(true)
    expect(fullHistory.some((h) => h.title.includes('Gear Adjustment'))).toBe(true)
    expect(fullHistory.some((h) => h.title.includes('Brake Pads & Chain'))).toBe(true)

    // 4. Customer can also add bike history directly from the JobView UI
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_autumn_service' })
    expect(detailContainer.querySelector('[data-testid="job-bike-history-card"]')).not.toBeNull()

    detailContainer.querySelector('#job-bh-title').value = 'Oiled chain and checked hinge clamps'
    detailContainer.querySelector('#job-bh-notes').value = 'Done at home'
    detailContainer.querySelector('[data-testid="btn-job-add-bike-history"]').click()

    await new Promise((r) => setTimeout(r, 20))
    const updatedHistory = localFirst.getBikeFullHistory(savedBike.id)
    expect(updatedHistory.length).toBe(4)
    expect(
      detailContainer.querySelector('[data-testid="job-bike-history-list"]').textContent
    ).toContain('Oiled chain and checked hinge clamps')
  })

  it('enforces role-specific job visibility and defaults shop owners to Booked jobs', async () => {
    // Seed 3 jobs: 1 Booked (shop), 1 ToDo (shop), 1 Customer job (Ready)
    localFirst.setRole('shop', { displayName: 'Bikefix Owner' })
    await localFirst.saveJob({
      id: 'job_booked_1',
      name: 'Trek FX (Booked)',
      customer: { name: 'Other Customer' },
      createdByRole: 'shop',
      status: 'Booked'
    })
    await localFirst.saveJob({
      id: 'job_todo_1',
      name: 'Specialized Sirrus (ToDo)',
      customer: { name: 'Other Customer' },
      createdByRole: 'shop',
      status: 'ToDo'
    })
    await localFirst.saveJob({
      id: 'job_customer_own',
      name: 'Alex Brompton',
      customer: { name: 'Alex' },
      createdByRole: 'customer',
      status: 'Ready'
    })
    await localFirst.saveJob({
      id: 'job_collected_staff',
      name: 'Collected Trek',
      createdByRole: 'shop',
      status: 'Collected'
    })

    // 1. Workshop defaults to Booked when no previous status tab has been picked on this device.
    const shopContainer = document.createElement('div')
    renderJobsView(shopContainer, {})
    expect(shopContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(shopContainer.querySelector('[data-testid="job-status-categories"]')).toBeNull()
    expect(shopContainer.querySelectorAll('.job-card').length).toBe(1)
    expect(shopContainer.querySelector('.job-card').textContent).toContain('Trek FX (Booked)')

    // 2. Selecting ToDo shows ToDo jobs AND persists ToDo as the remembered status tab on this device
    const todoShopContainer = document.createElement('div')
    renderJobsView(todoShopContainer, { route: { query: { status: 'ToDo' } } })
    expect(todoShopContainer.querySelectorAll('.job-card').length).toBe(1)
    expect(todoShopContainer.querySelector('.job-card').textContent).toContain(
      'Specialized Sirrus (ToDo)'
    )
    expect(localFirst.getLastShopStatusTab()).toBe('ToDo')

    // Re-opening /jobs without a ?status= query remembers ToDo (including when legacy staff roles normalize to Workshop)
    localFirst.setRole('mechanic', { displayName: 'Dave Mechanic' })
    expect(localFirst.state.role).toBe('shop')
    const rememberedContainer = document.createElement('div')
    renderJobsView(rememberedContainer, {})
    expect(rememberedContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(rememberedContainer.querySelector('[data-testid="job-status-categories"]')).toBeNull()
    expect(rememberedContainer.querySelector('[data-testid="mechanic-todo-banner"]')).toBeNull()
    const rememberedCards = rememberedContainer.querySelectorAll('.job-card')
    expect(rememberedCards.length).toBe(1)
    expect(rememberedCards[0].textContent).toContain('Specialized Sirrus (ToDo)')

    const collectedContainer = document.createElement('div')
    renderJobsView(collectedContainer, { route: { query: { status: 'Collected' } } })
    expect(collectedContainer.querySelectorAll('.job-card').length).toBe(1)
    expect(collectedContainer.querySelector('.job-card').textContent).toContain('Collected Trek')
    expect(localFirst.getLastShopStatusTab()).toBe('Collected')

    // 3. Rider does NOT see shop filter lists or other shop jobs — only their own job
    localFirst.setRole('rider', { displayName: 'Alex' })
    expect(localFirst.state.role).toBe('customer')
    // Clear bikes created while in shop mode so rider only owns their job
    localFirst.state.bikes = []
    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {})
    expect(custContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="job-status-categories"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="mechanic-todo-banner"]')).toBeNull()
    const custCards = custContainer.querySelectorAll('.job-card')
    expect(custCards.length).toBe(1)
    expect(custCards[0].textContent).toContain('Alex Brompton')
  })

  it('keeps rider and workshop jobs separate for a dual-hat user', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    expect(localFirst.state.profile.shopId).toBe('shop_camden_cycles')

    // Workshop job created in Workshop mode (stamped by saveJob)
    await localFirst.saveJob({
      id: 'job_ws',
      name: 'Workshop Job',
      customer: { name: 'Jamie' },
      status: 'Booked'
    })
    // External customer booking imported into MY shop (customer-originated)
    await localFirst.saveJob({
      id: 'job_imported',
      name: 'Imported Booking',
      customer: { name: 'Sam' },
      createdByRole: 'customer',
      shopId: 'shop_camden_cycles',
      booking: { status: 'pending', bookingRequestId: 'breq_1' },
      status: 'Booked'
    })
    // My own bike booked into my own shop counts as a workshop job
    await localFirst.saveJob({
      id: 'job_self',
      name: 'Own Bike At Own Shop',
      customer: { name: 'Alex' },
      createdByRole: 'customer',
      shopId: 'shop_camden_cycles',
      booking: { status: 'accepted', selfBooked: true },
      status: 'Booked'
    })

    // Same person/device, now acting as Rider (shop identity is retained)
    localFirst.setRole('rider', { displayName: 'Alex' })
    expect(localFirst.state.role).toBe('customer')
    expect(localFirst.state.profile.shopId).toBe('shop_camden_cycles')

    // Personal booking pending approval at a rival shop
    await localFirst.saveJob({
      id: 'job_personal',
      name: 'My Brompton At Rivals',
      customer: { name: 'Alex' },
      booking: { status: 'pending', shopName: 'Rival Cycles' },
      status: 'Booked'
    })
    // Tracked job another shop created for me
    await localFirst.saveJob({
      id: 'job_tracked',
      name: 'Tracked At Rivals',
      customer: { name: 'Alex' },
      createdByRole: 'shop',
      shopId: 'shop_rival_cycles',
      sharing: { enabled: true, docId: 'doc_tracked', password: 'pw' },
      booking: { status: 'accepted', shopName: 'Rival Cycles' },
      status: 'Ready'
    })

    const byId = (id) => localFirst.state.jobs.find((j) => j.id === id)
    expect(byId('job_ws').jobContext).toBe('workshop')
    expect(byId('job_personal').jobContext).toBe('personal')

    // Legacy (unstamped) jobs derive the same contexts from shopId/createdByRole
    const imported = byId('job_imported')
    delete imported.jobContext
    expect(localFirst.getJobContext(imported)).toBe('workshop')
    const selfBooked = byId('job_self')
    delete selfBooked.jobContext
    expect(localFirst.getJobContext(selfBooked)).toBe('workshop')
    const tracked = byId('job_tracked')
    delete tracked.jobContext
    expect(localFirst.getJobContext(tracked)).toBe('personal')

    const shopVisible = localFirst.getVisibleJobsForRole('shop').map((j) => j.id)
    expect(shopVisible).toEqual(
      expect.arrayContaining(['job_ws', 'job_imported', 'job_self'])
    )
    expect(shopVisible).not.toContain('job_personal')
    expect(shopVisible).not.toContain('job_tracked')

    const riderVisible = localFirst.getVisibleJobsForRole('customer').map((j) => j.id)
    expect(riderVisible).toEqual(expect.arrayContaining(['job_personal', 'job_tracked']))
    expect(riderVisible).not.toContain('job_ws')
    expect(riderVisible).not.toContain('job_imported')
    expect(riderVisible).not.toContain('job_self')

    // Pending Approval is a workshop queue: the rival-shop pending booking
    // must not leak into it, the imported one must.
    const pendingIds = localFirst.getPendingApprovalBookings().map((j) => j.id)
    expect(pendingIds).toContain('job_imported')
    expect(pendingIds).not.toContain('job_personal')

    // Backup-sync payloads are scoped to the current role's context
    const riderScopedIds = localFirst.getScopedSyncPayload().jobs.map((j) => j.id)
    expect(riderScopedIds.sort()).toEqual(['job_personal', 'job_tracked'])

    localFirst.setRole('shop', { displayName: 'Alex' })
    const shopScopedIds = localFirst.getScopedSyncPayload().jobs.map((j) => j.id)
    expect(shopScopedIds.sort()).toEqual(['job_imported', 'job_self', 'job_ws'])

    // Context is device-relative: it never travels in a shared-job payload
    expect(localFirst.getPerHabitPayload(byId('job_ws')).jobContext).toBeUndefined()
  })

  it('shows awaiting-part states on the jobs card and moves arrived parts back to Parts & Labour', async () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    await localFirst.savePart({
      id: 'part_await_brake_pads',
      title: 'Shimano B01S Brake Pads',
      category: 'Brakes',
      itemPrice: 18,
      labourPrice: 8
    })
    await localFirst.saveJob({
      id: 'job_awaiting_parts_1',
      name: 'Brompton G Line',
      description: 'Customer reports squealing rear brake',
      status: 'ToDo',
      services: [
        { id: 'svc_await_labour', type: 'labour', title: 'Brake service', price: 30, num: 1 }
      ]
    })
    await localFirst.updateJobStatus('job_awaiting_parts_1', 'AwaitingParts', 'Waiting for parts')

    // Awaited parts are normalised/merged and stay separate from billable services.
    await localFirst.addJobAwaitingPart('job_awaiting_parts_1', {
      title: 'Shimano B01S Brake Pads',
      num: 1
    })
    const awaited = await localFirst.addJobAwaitingPart('job_awaiting_parts_1', {
      partId: 'part_await_brake_pads',
      title: 'Shimano B01S Brake Pads',
      num: 1
    })
    expect(awaited).toHaveLength(1)
    expect(awaited[0]).toMatchObject({
      partId: 'part_await_brake_pads',
      title: 'Shimano B01S Brake Pads',
      num: 2,
      status: 'needs_order'
    })
    let storedJob = localFirst.state.jobs.find((j) => j.id === 'job_awaiting_parts_1')
    expect(storedJob.services).toHaveLength(1)

    // The /jobs card is minimal (no inline awaiting-parts panel, description, or services summary).
    const listEl = document.createElement('div')
    const cleanupList = renderJobsView(listEl, { route: { query: { status: 'AwaitingParts' } } })
    let card = listEl.querySelector('.job-card')
    expect(card).not.toBeNull()
    expect(card.textContent).toContain('Brompton G Line')
    expect(card.querySelector('[data-testid="job-card-awaiting-parts"]')).toBeNull()
    expect(card.querySelector('.job-desc')).toBeNull()
    expect(card.querySelector('.job-services-summary')).toBeNull()
    expect(card.textContent).not.toContain('Customer reports squealing rear brake')
    expect(card.textContent).not.toContain('Total:')
    cleanupList()

    // The full job page still contains the parts & labour and the awaited parts list.
    const detailEl = document.createElement('div')
    const cleanupDetail = renderJobView(detailEl, {}, { id: 'job_awaiting_parts_1' })
    expect(detailEl.textContent).toContain('Shimano B01S Brake Pads')
    expect(detailEl.textContent).toContain('Brake service')
    expect(detailEl.querySelector('[data-testid="job-awaiting-parts"]')).not.toBeNull()
    const stateSelect = detailEl.querySelector('[data-testid="awaiting-part-status"]')
    expect(stateSelect.value).toBe('needs_order')
    stateSelect.value = 'ordered'
    stateSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => {
      expect(localFirst.getJobAwaitingParts('job_awaiting_parts_1')[0].status).toBe('ordered')
    })

    // Arrived is transient: note arrival in chat, return the part to Parts & Labour, then remove it.
    const orderedSelect = detailEl.querySelector('[data-testid="awaiting-part-status"]')
    orderedSelect.value = 'arrived'
    orderedSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => {
      expect(localFirst.getJobAwaitingParts('job_awaiting_parts_1')).toHaveLength(0)
    })
    storedJob = localFirst.state.jobs.find((j) => j.id === 'job_awaiting_parts_1')
    expect(storedJob.awaitingParts).toBeUndefined()
    // Returns to the status it was in before AwaitingParts (ToDo in this case).
    expect(getStatus(storedJob)).toBe('ToDo')
    expect(storedJob.services).toHaveLength(2)
    expect(
      storedJob.services.some(
        (s) => s.title === 'Shimano B01S Brake Pads' && s.num === 2 && s.price === 26
      )
    ).toBe(true)
    expect(
      Object.values(storedJob.chat || {}).some((msg) =>
        String(msg.txt || '').includes('Arrived: Shimano B01S Brake Pads')
      )
    ).toBe(true)
    expect(
      Object.values(storedJob.chat || {}).some((msg) =>
        String(msg.txt || '').includes('Job moved back to To-Do')
      )
    ).toBe(true)
    await vi.waitFor(() => {
      expect(detailEl.querySelector('[data-testid="job-awaiting-parts"]')).toBeNull()
    })
    expect(detailEl.querySelector('.services-table').textContent).toContain(
      'Shimano B01S Brake Pads'
    )
    cleanupDetail()

    // Removing a waited part keeps the job otherwise intact.
    await localFirst.addJobAwaitingPart('job_awaiting_parts_1', {
      title: 'Continental Race Tube',
      num: 1
    })
    const remaining = await localFirst.removeJobAwaitingPart(
      'job_awaiting_parts_1',
      'title:continental race tube'
    )
    expect(remaining.map((p) => p.title)).not.toContain('Continental Race Tube')

    // No separate InProgress status exists; jobs stay in ToDo until Ready (legacy InProgress normalizes to ToDo).
    expect(STATUSES).not.toContain('InProgress')
    await localFirst.saveJob({
      id: 'job_awaiting_return_booked',
      name: 'Brompton P Line',
      status: 'AwaitingParts',
      services: []
    })
    await localFirst.addJobAwaitingPart('job_awaiting_return_booked', { title: 'Chain', num: 1 })
    let bookedJob = localFirst.state.jobs.find((j) => j.id === 'job_awaiting_return_booked')
    bookedJob.Booked = '1'
    delete bookedJob.ToDo
    await localFirst.saveJob(bookedJob)
    await localFirst.setJobAwaitingPartStatus('job_awaiting_return_booked', 'title:chain', 'arrived')
    bookedJob = localFirst.state.jobs.find((j) => j.id === 'job_awaiting_return_booked')
    expect(getStatus(bookedJob)).toBe('Booked')

    await localFirst.saveJob({
      id: 'job_awaiting_return_todo',
      name: 'Brompton T Line',
      status: 'InProgress',
      services: []
    })
    expect(getStatus(localFirst.state.jobs.find((j) => j.id === 'job_awaiting_return_todo'))).toBe(
      'ToDo'
    )
    await localFirst.updateJobStatus('job_awaiting_return_todo', 'AwaitingParts', 'Waiting for part')
    await localFirst.addJobAwaitingPart('job_awaiting_return_todo', { title: 'Tyre', num: 1 })
    await localFirst.setJobAwaitingPartStatus('job_awaiting_return_todo', 'title:tyre', 'arrived')
    const todoReturnJob = localFirst.state.jobs.find((j) => j.id === 'job_awaiting_return_todo')
    expect(getStatus(todoReturnJob)).toBe('ToDo')
  })

  it('includes valid PWA manifest, offline service worker, and index.html manifest link', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const root = process.cwd()

    const manifestRaw = fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8')
    const manifest = JSON.parse(manifestRaw)
    expect(manifest.short_name).toBe('Bikefix')
    expect(manifest.start_url).toBe('/jobs')
    expect(manifest.display).toBe('standalone')
    expect(Array.isArray(manifest.icons) && manifest.icons.length > 0).toBe(true)

    const swRaw = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8')
    expect(swRaw).toContain('CACHE_NAME')
    expect(swRaw).toContain('/index.html')
    // Offline hardening: self-refreshing precache from the build manifest so
    // deploys without a version bump still cache the new lazy chunks.
    expect(swRaw).toContain('precache-manifest.json')
    expect(swRaw).toContain('PRECACHE_ASSETS')
    expect(swRaw).toContain('refreshPrecache')

    const viteRaw = fs.readFileSync(path.join(root, 'vite.config.js'), 'utf8')
    expect(viteRaw).toContain("fileName: 'sw.js'")
    expect(viteRaw).toContain('precache-manifest.json')

    const htmlRaw = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    expect(htmlRaw).toContain('rel="manifest"')
    expect(htmlRaw).toContain('theme-color')
  })

  it('routes /shop/:shopSlug and /shop/:shopSlug/book and switches front-page book-in link only when a shop is selected', () => {
    expect(shopIdToSlug('shop_regents_bikeworks')).toBe('regents-bikeworks')
    expect(slugToShopId('regents-bikeworks')).toBe('shop_regents_bikeworks')
    expect(slugToShopId('shop_regents_bikeworks')).toBe('shop_regents_bikeworks')
    expect(getShopStorefrontPath('shop_regents_bikeworks')).toBe('/shop/regents-bikeworks')
    expect(getShopStorefrontPath('shop_regents_bikeworks', '/servicing')).toBe(
      '/shop/regents-bikeworks/servicing'
    )
    expect(getShopBookingPath('shop_regents_bikeworks')).toBe('/shop/regents-bikeworks/book')

    expect(matchRoute('/shop/regents-bikeworks')).toMatchObject({
      route: { name: 'shop-home' },
      params: { shopSlug: 'regents-bikeworks' }
    })
    expect(matchRoute('/shop/regents-bikeworks/book')).toMatchObject({
      route: { name: 'shop-book', meta: { section: 'new-job' } },
      params: { shopSlug: 'regents-bikeworks' }
    })
    expect(matchRoute('/shop/regents-bikeworks/jobs/new')).toMatchObject({
      route: { name: 'shop-job-new', meta: { section: 'new-job' } },
      params: { shopSlug: 'regents-bikeworks' }
    })
    expect(matchRoute('/shop/regents-bikeworks/servicing')).toMatchObject({
      route: { name: 'shop-page' },
      params: { shopSlug: 'regents-bikeworks', pageSlug: 'servicing' }
    })

    // Front page "book in" button keeps Bikebook URL when NO shop is selected
    const homeEl = document.createElement('div')
    const cleanupHome = renderHomeView(homeEl, {})
    const bookBtn = homeEl.querySelector('[data-testid="home-book-in-btn"]')
    expect(bookBtn.getAttribute('href')).toBe('https://bikebook.co.uk/mechanic/bikefix/book')

    // Once a bike shop is selected, "book in" switches to that shop's dedicated booking URL
    localFirst.setSelectedShop('shop_regents_bikeworks', 'pk_regents', [], {
      shopId: 'shop_regents_bikeworks',
      shopName: 'Regents Bikeworks'
    })
    expect(bookBtn.getAttribute('href')).toBe('/shop/regents-bikeworks/book')

    // Clearing the selected shop switches "book in" right back to Bikebook
    localFirst.setSelectedShop('')
    expect(bookBtn.getAttribute('href')).toBe('https://bikebook.co.uk/mechanic/bikefix/book')
    cleanupHome()
  })

  it('clears the selected shop only when switching from Workshop staff to Rider', () => {
    // A Rider's selected shop is preserved when re-setting the same role
    // (e.g. onboarding / profile edits) ...
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    localFirst.setSelectedShop('shop_regents_bikeworks', 'pk_regents', [], {
      shopId: 'shop_regents_bikeworks',
      shopName: 'Regents Bikeworks'
    })
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    expect(localFirst.getSelectedShopId()).toBe('shop_regents_bikeworks')

    // ... but switching Workshop -> Rider does not inherit the old shop.
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Bikefix' })
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    expect(localFirst.getSelectedShopId()).toBe('')
    expect(localFirst.state.selectedShopId).toBe('')
  })

  it('auto-calculates the contact threshold as 10% above selected items', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_max_1',
      title: 'Full Gear Service',
      itemPrice: 15,
      labourPrice: 45, // £60 total
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_max_2',
      title: 'Inner Tube',
      itemPrice: 8,
      labourPrice: 12, // £20 total
      customerSelectable: true
    })

    const container = document.createElement('div')
    const cleanup = renderJobsView(container, {}, {}, { section: 'new-job' })

    // Both items share the default Parts category button -> click it to view them
    container
      .querySelector('[data-testid="new-job-part-results"] button.part-picker-cat-btn')
      ?.click()

    // Adding a £60 item -> the saved max price is £66.00 (+10%)
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_1"]').click()
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_2"]').click()

    // Changing quantity of first item to 2 (£120 + £20 = £140) -> £154.00 (+10%)
    const qtyInput = container.querySelector('[data-stage-qty-idx="0"]')
    qtyInput.value = '2'
    qtyInput.dispatchEvent(new Event('change', { bubbles: true }))

    // Saving the job persists maxPrice through serialization & displays it on JobView
    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('[data-testid="btn-save-to-todo-job"]').click()
    cleanup()

    const savedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
    expect(savedJob.maxPrice).toBe(154)

    const payload = localFirst.getPayloadFromState()
    localFirst.resetState()
    localFirst.applyPayloadToState(payload)
    expect(localFirst.state.jobs.find((j) => j.id === savedJob.id)?.maxPrice).toBe(154)

    const detailEl = document.createElement('div')
    const detailApp = createTestContextMenuApp()
    const cleanupDetail = renderJobView(detailEl, detailApp, { id: savedJob.id })
    detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]').click()
    expect(detailEl.querySelector('[data-testid="detail-edit-max-price"]').value).toBe('154')
    cleanupDetail()
  })

  it('remembers per-device Your Name across Workshop and Rider on /profile, Switch Mode, and multi-device sync', () => {
    // 1. Workshop sets up shop profile
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      phone: '+44 20 7946 0001',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    // 2. On /profile, only Workshop and Rider mode buttons exist (no saved staff dropdowns)
    const profileEl = document.createElement('div')
    renderLoginView(profileEl, {})
    expect(profileEl.querySelector('[data-testid="select-saved-staff"]')).toBeNull()
    expect(profileEl.querySelector('#btn-role-mechanic')).toBeNull()
    expect(profileEl.querySelector('#btn-role-receptionist')).toBeNull()

    // Switch to Rider with name "Clara Rider"
    profileEl.querySelector('#identity-display-name').value = 'Clara Rider'
    profileEl.querySelector('#btn-role-customer').click()
    expect(localFirst.state.role).toBe('customer')
    expect(localFirst.state.profile.displayName).toBe('Clara Rider')
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    // Switching back to Workshop WITHOUT typing restores this device's Workshop name ("Marcus")
    profileEl.querySelector('#btn-role-shop').click()
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.displayName).toBe('Marcus')

    // Updating Your Name on this Workshop device to "Priya Spoke" keeps ownerName intact
    profileEl.querySelector('#identity-display-name').value = 'Priya Spoke'
    profileEl.querySelector('#btn-save-profile').click()
    expect(localFirst.state.profile.displayName).toBe('Priya Spoke')
    expect(localFirst.state.profile.roleNames.shop).toBe('Priya Spoke')
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    // 3. Switch Mode (RoleOnboarding) offers Rider and Workshop with per-device Your Name
    const switchEl = document.createElement('div')
    let chosenRole = ''
    renderRoleOnboarding(
      switchEl,
      (r) => {
        chosenRole = r
      },
      { canCancel: true }
    )
    expect(switchEl.querySelector('[data-testid="onboarding-mechanic-select"]')).toBeNull()
    expect(switchEl.querySelector('[data-testid="onboarding-receptionist-select"]')).toBeNull()
    expect(switchEl.querySelector('#btn-choose-shop').textContent).toContain('Priya Spoke')
    expect(switchEl.querySelector('#btn-choose-customer').textContent).toContain('Clara Rider')

    switchEl.querySelector('#btn-choose-customer').click()
    expect(chosenRole).toBe('customer')
    expect(localFirst.state.profile.displayName).toBe('Clara Rider')

    localFirst.setRole('shop', { displayName: 'Priya Spoke' })

    // 4. Multi-device sync keeps each Workshop device's own local Your Name while preserving ownerName
    const payloadDeviceA = localFirst.getPayloadFromState()
    const payloadDeviceB = {
      ...payloadDeviceA,
      updatedAt: (payloadDeviceA.updatedAt || 0) + 1000,
      role: 'mechanic',
      profile: {
        ...payloadDeviceA.profile,
        displayName: 'Tariq Wrench',
        roleNames: { shop: 'Tariq Wrench' }
      }
    }
    const merged = localFirst.mergeStatePayloads(payloadDeviceA, payloadDeviceB)
    expect(merged.role).toBe('shop')
    expect(merged.profile.ownerName).toBe('Marcus')
    expect(merged.profile.displayName).toBe('Priya Spoke')
    expect(merged.profile.roleNames.shop).toBe('Priya Spoke')
  })

  it('auto-escapes unsafe interpolations in html`` templates and exposes centralized storage/signing constants', () => {
    const xss = '<img src=x onerror=alert(1)>'
    const rendered = html`<div title="${xss}">${xss}${rawHtml('<strong>safe</strong>')}</div>`
    expect(rendered).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(rendered).not.toContain('<img src=x')
    expect(rendered).toContain('<strong>safe</strong>')

    expect(STORAGE_KEYS.STATE).toBe('bikefix_tracker_v1')
    expect(COLLECTIONS.WORKSHOP_SYNC).toBe('workshop_sync')
    expect(COLLECTIONS.SHOP_PUBLIC).toBe('shop_public')
    expect(SIGNING_CONTRACTS.deletePublicShop('shop_camden', 12345)).toBe(
      'delete_shop_public:shop_camden:12345'
    )
  })

  it('allows importing a workshop backup directly from the join existing workshop instructions screen', async () => {
    const el = document.createElement('div')
    let selectedRole = null
    renderRoleOnboarding(el, (role) => {
      selectedRole = role
    })

    el.querySelector('[data-testid="btn-choose-join-workshop"]').click()
    expect(el.querySelector('[data-testid="join-workshop-instructions"]')).not.toBeNull()
    expect(el.textContent).toContain('Import a backup')
    expect(el.querySelector('[data-testid="join-workshop-input-import-backup"]')).not.toBeNull()

    const backupPayload = {
      version: 3,
      updatedAt: Date.now(),
      role: 'shop',
      profile: {
        shopId: 'shop_imported_1',
        shopName: 'Restored Spokes',
        ownerName: 'Jamie',
        displayName: 'Jamie'
      },
      parts: [],
      shopPages: [],
      bikes: [],
      customers: [],
      jobs: []
    }

    const fileInput = el.querySelector('[data-testid="join-workshop-input-import-backup"]')
    const file = new File([JSON.stringify(backupPayload)], 'workshop-backup.json', {
      type: 'application/json'
    })
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
    fileInput.dispatchEvent(new Event('change'))

    await new Promise((r) => setTimeout(r, 30))

    expect(el.querySelector('[data-testid="join-import-backup-options"]')).not.toBeNull()
    expect(el.querySelector('[data-testid="chk-join-import-profile"]').checked).toBe(true)

    el.querySelector('[data-testid="btn-join-confirm-import-backup"]').click()
    expect(selectedRole).toBe('shop')
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.shopName).toBe('Restored Spokes')
  })

  it('renders minimal job cards with only the walk-in badge, ToDo date, total price, and silent status ordering', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Minimal Cycles',
      shopId: 'shop_minimal_cycles'
    })
    const bucket = 15 * 60 * 1000
    const hashAt = (ms) => Math.floor(ms / bucket).toString(36)
    const tDay1 = Date.UTC(2026, 11, 10, 12, 0, 0)
    const tDay2 = Date.UTC(2026, 11, 20, 12, 0, 0)
    const tDay3 = Date.UTC(2026, 11, 25, 12, 0, 0)

    await localFirst.saveJob({
      id: 'todo_new',
      name: 'Newer Trek',
      customer: { name: 'Bob Builder', phone: '07700 900111' },
      description: 'Should not show on card',
      services: [{ title: 'Chain', price: 30, num: 1 }],
      ToDo: hashAt(tDay3),
      status: 'ToDo'
    })
    await localFirst.saveJob({
      id: 'todo_old',
      name: 'Older Brompton',
      customer: { name: 'Alice Rider', phone: '07700 900222' },
      booking: { walkInCheckIn: true, needsShopDetails: true },
      services: [{ title: 'Service', price: 55, num: 1 }],
      ToDo: hashAt(tDay1),
      status: 'ToDo'
    })
    await localFirst.saveJob({
      id: 'cust_wait_old',
      name: 'Old Chat Bike',
      chat: { m1: { txt: 'Hi', timestamp: tDay1 } },
      AwaitingCustomer: hashAt(tDay2),
      status: 'AwaitingCustomer'
    })
    await localFirst.saveJob({
      id: 'cust_wait_new',
      name: 'New Chat Bike',
      chat: { m1: { txt: 'Latest reply', timestamp: tDay3 } },
      AwaitingCustomer: hashAt(tDay1),
      status: 'AwaitingCustomer'
    })
    await localFirst.saveJob({
      id: 'parts_new',
      name: 'Parts Newer',
      AwaitingParts: hashAt(tDay3),
      status: 'AwaitingParts'
    })
    await localFirst.saveJob({
      id: 'parts_old',
      name: 'Parts Older',
      AwaitingParts: hashAt(tDay1),
      status: 'AwaitingParts'
    })
    await localFirst.saveJob({
      id: 'ready_new',
      name: 'Ready Newer',
      Ready: hashAt(tDay3),
      status: 'Ready'
    })
    await localFirst.saveJob({
      id: 'ready_old',
      name: 'Ready Older',
      Ready: hashAt(tDay1),
      status: 'Ready'
    })
    await localFirst.saveJob({
      id: 'col_old',
      name: 'Collected Older',
      Collected: hashAt(tDay1),
      status: 'Collected'
    })
    await localFirst.saveJob({
      id: 'col_new',
      name: 'Collected Newer',
      Collected: hashAt(tDay3),
      status: 'Collected'
    })

    const getOrder = (status) => {
      const container = document.createElement('div')
      const cleanup = renderJobsView(container, { route: { query: { status } } })
      const ids = Array.from(container.querySelectorAll('.job-card')).map((c) =>
        c.getAttribute('data-job-id')
      )
      const html = container.innerHTML
      cleanup()
      return { ids, container, html }
    }

    // ToDo: longest in ToDo first + minimal card content
    const todo = getOrder('ToDo')
    expect(todo.ids).toEqual(['todo_old', 'todo_new'])
    expect(todo.container.querySelector('[data-testid="walkin-needs-details-badge"]')).not.toBeNull()
    expect(todo.container.querySelector('[data-testid="job-phone-badge"]')).toBeNull()
    expect(todo.container.querySelector('.job-desc')).toBeNull()
    expect(todo.container.querySelector('.job-services-summary')).toBeNull()
    expect(todo.container.querySelector('.local-badge')).toBeNull()
    expect(todo.container.querySelector('.shared-badge')).toBeNull()
    expect(todo.container.querySelector('[data-testid="job-card-signoff-badge"]')).toBeNull()
    const firstCard = todo.container.querySelector('.job-card[data-job-id="todo_old"]')
    expect(firstCard.textContent).toContain('Older Brompton')
    expect(firstCard.textContent).toContain('Alice Rider')
    expect(firstCard.textContent).toContain('10 Dec')
    expect(firstCard.textContent).toContain('55')
    expect(firstCard.querySelector('[data-action="change-status"]')).not.toBeNull()
    expect(todo.html.toLowerCase()).not.toContain('ordered by')
    expect(todo.html.toLowerCase()).not.toContain('sorted by')

    // AwaitingCustomer: most recent communication first
    expect(getOrder('AwaitingCustomer').ids).toEqual(['cust_wait_new', 'cust_wait_old'])
    // AwaitingParts: longest waiting first
    expect(getOrder('AwaitingParts').ids).toEqual(['parts_old', 'parts_new'])
    // Ready: longest ready first
    expect(getOrder('Ready').ids).toEqual(['ready_old', 'ready_new'])
    // Collected: most recently collected first
    expect(getOrder('Collected').ids).toEqual(['col_new', 'col_old'])
  })

})
