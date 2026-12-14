// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import jsQR from 'jsqr'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import { CryptoKeys } from '../crypto.js'
import localFirst, {
  STATUSES,
  getStatus,
  STORAGE_KEYS,
  COLLECTIONS,
  SIGNING_CONTRACTS
} from '../localFirst.js'
import {
  normalizeVoiceNote,
  canonicalizeAudioMime,
  MAX_VOICE_NOTE_DATA_URL_CHARS
} from '../core/constants.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView, buildPrintableTicketHtml } from '../views/JobView.js'
import { renderInvoiceView, computeInvoiceTotals } from '../views/InvoiceView.js'
import { renderCustomersView } from '../views/CustomersView.js'
import { renderCheckInView } from '../views/CheckInView.js'
import {
  buildCustomerIndex,
  filterCustomersList,
  renderCustomersPanelHtml
} from '../views/jobs/CustomersPanel.js'
import { renderHomeView } from '../views/HomeView.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderNotificationsView } from '../views/NotificationsView.js'
import { renderOptionsView } from '../views/OptionsView.js'
import { renderRoleOnboarding } from '../views/RoleOnboarding.js'
import { buildDeskCheckInUrl } from '../views/jobs/DeskCheckInModal.js'
import { createLanSyncServer } from '../../scripts/lan-sync-server.js'
import { matchRoute } from '../router/index.js'
import { renderChatView } from '../views/ChatView.js'
import { parseChatShareHashOrQuery, renderChatMessagesToContainer } from '../views/chat/chatHelpers.js'
import { hasMarkdownFormatting } from '../markdown.js'
import { createBackgroundRenderGuard, renderSelectedShopFooter } from '../views/viewUtils.js'
import {
  shopIdToSlug,
  slugToShopId,
  getShopStorefrontPath,
  getShopBookingPath,
  html,
  rawHtml
} from '../views/viewUtils.js'

describe('Jobs, Bikes, Roles & Routing', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('prompts first-time visitors on /jobs to choose Workshop or Rider', () => {
    const container = document.createElement('div')
    expect(localFirst.hasRole()).toBe(false)

    renderJobsView(container, {})

    const onboarding = container.querySelector('[data-testid="role-onboarding"]')
    expect(onboarding).not.toBeNull()
    expect(onboarding.textContent).toContain('Choose your mode. Data stays on this device; no account is needed.')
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

    container.querySelector('[data-testid="btn-save-new-job"]').click()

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

    // The /jobs card shows the awaited parts (no picker/search) and hides the usual detail body.
    const listEl = document.createElement('div')
    const cleanupList = renderJobsView(listEl, { route: { query: { status: 'AwaitingParts' } } })
    let card = listEl.querySelector('.job-card')
    expect(card).not.toBeNull()
    expect(card.textContent).toContain('Brompton G Line')
    expect(card.querySelector('[data-testid="job-card-awaiting-parts"]')).not.toBeNull()
    expect(card.querySelector('[data-testid="awaiting-parts-picker"]')).toBeNull()
    expect(card.querySelector('[data-testid="awaiting-part-input"]')).toBeNull()
    expect(card.querySelector('[data-testid="awaiting-part-chip"]').textContent).toContain(
      'Shimano B01S Brake Pads'
    )
    expect(card.querySelector('.job-desc')).toBeNull()
    expect(card.querySelector('.job-services-summary')).toBeNull()
    expect(card.textContent).not.toContain('Customer reports squealing rear brake')
    expect(card.textContent).not.toContain('Total:')

    // Clicking the part's state selector moves it from needs-ordering to ordered.
    let stateSelect = card.querySelector('[data-testid="awaiting-part-status"]')
    expect(stateSelect.value).toBe('needs_order')
    stateSelect.value = 'ordered'
    stateSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await vi.waitFor(() => {
      expect(localFirst.getJobAwaitingParts('job_awaiting_parts_1')[0].status).toBe('ordered')
    })
    card = listEl.querySelector('.job-card')
    expect(card.querySelector('[data-testid="awaiting-part-status"]').value).toBe('ordered')
    expect(card.textContent).toContain('2 ordered')
    cleanupList()

    // The full job page still contains the parts & labour and the awaited parts list.
    const detailEl = document.createElement('div')
    const cleanupDetail = renderJobView(detailEl, {}, { id: 'job_awaiting_parts_1' })
    expect(detailEl.textContent).toContain('Shimano B01S Brake Pads')
    expect(detailEl.textContent).toContain('Brake service')
    expect(detailEl.querySelector('[data-testid="job-awaiting-parts"]')).not.toBeNull()
    stateSelect = detailEl.querySelector('[data-testid="awaiting-part-status"]')
    expect(stateSelect.value).toBe('ordered')

    // Arrived is transient: note arrival in chat, return the part to Parts & Labour, then remove it.
    stateSelect.value = 'arrived'
    stateSelect.dispatchEvent(new Event('change', { bubbles: true }))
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
    container.querySelector('#btn-save-job').click()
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

  it('manages a searchable Customer Directory (auto-backfilled, deduped, tombstone-safe) visible to both shop owner and receptionist', async () => {
    // 1. Legacy payload with bikes & jobs but no customers array -> deterministic backfill
    localFirst.applyPayloadToState({
      version: 3,
      role: 'shop',
      profile: { displayName: 'Marcus', shopName: 'Camden Bikefix' },
      bikes: [
        {
          id: 'bike_legacy_1',
          make: 'Brompton',
          model: 'C Line',
          phone: '07700 900111',
          customer: { name: 'Alice Walker', phone: '07700 900111', email: 'alice@example.com' },
          updatedAt: 1000
        }
      ],
      jobs: []
    })
    const backfilled = localFirst.getCustomers()
    expect(backfilled.length).toBe(1)
    expect(backfilled[0].name).toBe('Alice Walker')
    expect(backfilled[0].id).toMatch(/^cust_legacy_/)
    const legacyId = backfilled[0].id

    // Deleting a backfilled customer must NOT resurrect on reload
    localFirst.deleteCustomer(legacyId)
    expect(localFirst.getCustomers().length).toBe(0)
    const snapAfterDelete = localFirst.getPayloadFromState()
    localFirst.resetState()
    localFirst.applyPayloadToState(snapAfterDelete)
    expect(localFirst.getCustomers().length).toBe(0)

    // 2. Dedupe by phone/email while allowing two same-name customers with DIFFERENT phones
    const c1 = await localFirst.saveCustomer({
      name: 'John Smith',
      phone: '07700 900222',
      email: 'john1@example.com'
    })
    const c1Again = await localFirst.saveCustomer({
      name: 'John Smith',
      phone: '07700-900-222',
      notes: 'Regular commuter'
    })
    expect(c1Again.id).toBe(c1.id)
    expect(c1Again.notes).toBe('Regular commuter')

    const c2 = await localFirst.saveCustomer({
      name: 'John Smith',
      phone: '07700 900333',
      email: 'john2@example.com'
    })
    expect(c2.id).not.toBe(c1.id)
    expect(localFirst.getCustomers().length).toBe(2)

    await localFirst.saveBike({
      id: 'bike_john1',
      make: 'Trek',
      model: 'FX 3',
      customerId: c1.id,
      phone: c1.phone,
      customer: { name: c1.name, phone: c1.phone, email: c1.email }
    })
    expect(localFirst.getBikesForCustomer(c1.id).map((b) => b.id)).toEqual(['bike_john1'])

    // 3. The Customers page is available to owners and receptionists.
    for (const role of ['shop', 'receptionist']) {
      localFirst.setRole(role, { displayName: role === 'shop' ? 'Marcus' : 'Jo Desk' })
      const el = document.createElement('div')
      const routes = []
      const cleanup = renderCustomersView(el, { router: { push: (url) => routes.push(url) } })
      expect(el.querySelector('[data-testid="customers-panel"]')).not.toBeNull()
      expect(el.querySelector('[data-testid="nav-profile-pill"]')).toBeNull()
      expect(el.querySelector('[data-testid="active-storage-pill"]')).toBeNull()

      // Search filters by phone (ignoring hyphens/spaces)
      const searchEl = el.querySelector('[data-testid="customers-search-input"]')
      searchEl.value = '900222'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      expect(el.querySelectorAll('.customer-item-card').length).toBe(1)

      // Booking from a customer navigates with the selected customer and bike.
      el.querySelector(`[data-testid="btn-book-in-customer-${c1.id}"]`).click()
      expect(routes[0]).toContain('/jobs/new?customer=')
      expect(routes[0]).toContain(`bike=bike_john1`)
      cleanup()
    }

    for (const hiddenRole of ['rider', 'customer']) {
      localFirst.setRole(hiddenRole, { displayName: 'Hidden Check' })
      const el = document.createElement('div')
      const cleanup = renderCustomersView(el, {})
      expect(el.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
      expect(el.querySelector('[data-testid="customers-panel"]')).toBeNull()
      cleanup()
    }
  })

  it('books in a new customer inline at reception, displays & prints a jsQR-decodable Tracking QR (even offline), and auto-lands fresh customers scanning the QR', async () => {
    const decodeSvgQr = (svgEl) => {
      const vb = svgEl.getAttribute('viewBox') || ''
      const total = Number(vb.split(/\s+/)[2] || 0)
      const d = svgEl.querySelector('path')?.getAttribute('d') || ''
      const scale = 4
      const imgSize = total * scale
      const rgba = new Uint8ClampedArray(imgSize * imgSize * 4)
      rgba.fill(255)
      const re = /M(\d+),(\d+)h(\d+)v1/g
      let m
      while ((m = re.exec(d)) !== null) {
        const x0 = Number(m[1])
        const y0 = Number(m[2])
        const run = Number(m[3])
        for (let dx = 0; dx < run; dx++) {
          for (let sy = 0; sy < scale; sy++) {
            for (let sx = 0; sx < scale; sx++) {
              const px = (x0 + dx) * scale + sx
              const py = y0 * scale + sy
              const idx = (py * imgSize + px) * 4
              rgba[idx] = 0
              rgba[idx + 1] = 0
              rgba[idx + 2] = 0
              rgba[idx + 3] = 255
            }
          }
        }
      }
      return jsQR(rgba, imgSize, imgSize)?.data || ''
    }

    // Simulate offline reception counter so cloud upload queues cleanly in DIRTY_SHARED_JOBS
    const origOnlineDesc = Object.getOwnPropertyDescriptor(navigator, 'onLine')
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false })
    try {
      localFirst.setRole('receptionist', {
        displayName: 'Maya Desk',
        shopName: 'Camden Cycles'
      })

      const el = document.createElement('div')
      const cleanup = renderJobsView(el, {}, {}, { section: 'new-job' })

      el.querySelector('#new-customer-name').value = 'Priya Patel'
      el.querySelector('#new-customer-phone').value = '07700 900555'
      el.querySelector('#new-customer-email').value = 'priya@example.com'
      el.querySelector('#new-bike-make').value = 'Specialized'
      el.querySelector('#new-bike-model').value = 'Sirrus X'
      el.querySelector('#new-job-notes').value = 'Rear derailleur skipping in 5th'

      el.querySelector('[data-testid="btn-book-in-qr"]').click()
      await new Promise((r) => setTimeout(r, 40))

      // Customer added inline & linked to bike and job
      const savedCustomer = localFirst.getCustomers().find((c) => c.name === 'Priya Patel')
      expect(savedCustomer).toBeTruthy()
      const savedJob = localFirst.state.jobs.find((j) => j.name === 'Specialized Sirrus X')
      expect(savedJob).toBeTruthy()
      expect(savedJob.customerId).toBe(savedCustomer.id)
      expect(savedJob.sharing?.enabled).toBe(true)
      expect(localFirst.isSharedJobQueued(savedJob.id)).toBe(true)

      // ShareModal opens immediately with scannable SVG QR + offline queued notice
      expect(el.querySelector('[data-testid="share-job-modal"]')).not.toBeNull()
      expect(el.querySelector('[data-testid="share-qr-offline-hint"]')).not.toBeNull()
      const modalSvg = el.querySelector('[data-testid="customer-tracking-qr-svg"] svg')
      expect(modalSvg).not.toBeNull()
      const expectedCustomerUrl = el.querySelector('#share-customer-url').value
      expect(expectedCustomerUrl).toContain('#share?col=')
      expect(expectedCustomerUrl).toContain('&ro=1&chat=1')
      expect(decodeSvgQr(modalSvg)).toBe(expectedCustomerUrl)

      // Printable Customer Receipt also embeds the exact same scannable QR SVG
      const receiptHtml = buildPrintableTicketHtml(savedJob, 'receipt', {})
      const receiptWrap = document.createElement('div')
      receiptWrap.innerHTML = receiptHtml
      const receiptSvg = receiptWrap.querySelector('[data-testid="receipt-tracking-qr"] svg')
      expect(receiptSvg).not.toBeNull()
      expect(decodeSvgQr(receiptSvg)).toBe(expectedCustomerUrl)
      cleanup()
    } finally {
      if (origOnlineDesc) {
        Object.defineProperty(navigator, 'onLine', origOnlineDesc)
      } else {
        delete navigator.onLine
      }
    }

    // Brand-new phone scanning a Customer Tracking QR skips RoleOnboarding,
    // auto-sets customer role with their name, and navigates straight to /jobs/<id>
    localFirst.resetState()
    localStorage.clear()
    expect(localFirst.hasRole()).toBe(false)

    const origReg = localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat
    const origDl = localFirst.SyncTargets.Firestore.downloadPerHabitBackup
    const origLive = localFirst.SyncTargets.Firestore.startPerHabitLiveSync
    const origHref = window.location.href
    let navigatedTo = ''
    try {
      localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat = async () => ({ ok: true })
      localFirst.SyncTargets.Firestore.downloadPerHabitBackup = async () => ({
        id: 'job_qr_scan_1',
        name: 'Specialized Sirrus X',
        status: 'Booked',
        Booked: 'h1',
        customer: { name: 'Priya Patel', phone: '07700 900555', email: 'priya@example.com' },
        theBike: { id: 'bike_qr_1', make: 'Specialized', model: 'Sirrus X', color: '#33B679' },
        sharing: { enabled: true, docId: 'doc_qr_1', password: 'secretpassword16', readOnly: true, enableChat: true }
      })
      localFirst.SyncTargets.Firestore.startPerHabitLiveSync = () => {}

      window.history.replaceState(
        {},
        '',
        '/jobs#share?col=doc_qr_1&pwd=secretpassword16&ro=1&chat=1'
      )
      const freshEl = document.createElement('div')
      const mockApp = {
        router: {
          replace(url) {
            navigatedTo = url
          }
        }
      }
      const cleanupFresh = renderJobsView(freshEl, mockApp)
      // Immediately shows loading card (NOT RoleOnboarding!)
      expect(freshEl.querySelector('[data-testid="customer-qr-loading"]')).not.toBeNull()
      expect(freshEl.querySelector('#onboarding-display-name')).toBeNull()

      await new Promise((r) => setTimeout(r, 40))
      expect(localFirst.state.role).toBe('customer')
      expect(localFirst.state.profile.displayName).toBe('Priya Patel')
      expect(navigatedTo).toBe('/jobs/job_qr_scan_1')
      expect(localFirst.state.jobs.some((j) => j.id === 'job_qr_scan_1')).toBe(true)
      cleanupFresh()
    } finally {
      localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat = origReg
      localFirst.SyncTargets.Firestore.downloadPerHabitBackup = origDl
      localFirst.SyncTargets.Firestore.startPerHabitLiveSync = origLive
      window.history.replaceState({}, '', origHref)
    }
  })

  it('renders a dedicated printable invoice page per job (/jobs/:id/invoice) with VAT, discounts, Paid status, shop billing details, QR code, and customer read-only view', async () => {
    expect(matchRoute('/jobs/job_inv_42/invoice')).toMatchObject({
      route: { name: 'job-invoice' },
      params: { id: 'job_inv_42' }
    })
    expect(matchRoute('/job/job_inv_42/invoice')).toMatchObject({
      route: { name: 'job-invoice-legacy' },
      params: { id: 'job_inv_42' }
    })

    localFirst.setRole('shop', {
      displayName: 'Marcus Owner',
      shopName: 'Camden Cycle Works',
      phone: '+44 20 7946 0100',
      email: 'billing@camdencycles.co.uk',
      businessAddress: '42 Chalk Farm Road, London NW1 8AJ',
      vatNumber: 'GB 123 4567 89',
      paymentTerms: 'BACS: 00-00-00 / 12345678'
    })

    await localFirst.saveBike({
      id: 'bike_inv_1',
      make: 'Brompton',
      model: 'C Line Explore',
      frameNumber: 'BR-994411',
      customer: { name: 'Hannah Brooks', phone: '07700 900112', email: 'hannah@example.com' }
    })

    const job = {
      id: 'job_inv_42',
      name: 'Brompton C Line Explore',
      bike: 'bike_inv_1',
      theBike: { id: 'bike_inv_1', make: 'Brompton', model: 'C Line Explore', color: '#33B679' },
      customer: { name: 'Hannah Brooks', phone: '07700 900112', email: 'hannah@example.com' },
      description: 'Full commuter service & drivetrain refresh',
      due: '2026-12-10',
      services: [
        {
          id: 'srv_1',
          type: 'part',
          title: 'Schwalbe Marathon Plus Tyre',
          itemPrice: 38,
          labourPrice: 12,
          price: 50,
          num: 2
        },
        {
          id: 'srv_2',
          type: 'labour',
          title: 'Gear Indexing & Brake Tune',
          labourPrice: 30,
          price: 30,
          num: 1
        }
      ],
      sharing: {
        enabled: true,
        docId: 'doc_inv_42',
        password: 'invoicekey123456',
        readOnly: false,
        enableChat: true
      }
    }
    await localFirst.saveJob(job)

    // Verify math helper across inclusive vs exclusive VAT & discount
    const baseTotals = computeInvoiceTotals(job)
    expect(baseTotals.partsTotal).toBe(76)
    expect(baseTotals.labourTotal).toBe(54)
    expect(baseTotals.grandTotal).toBe(130)
    expect(baseTotals.balanceDue).toBe(130)

    const incVatTotals = computeInvoiceTotals({
      ...job,
      invoice: { discount: 10, vatRate: 20, vatMode: 'inclusive', paid: false }
    })
    expect(incVatTotals.grandTotal).toBe(120)
    expect(incVatTotals.netTotal).toBe(100)
    expect(incVatTotals.vatAmount).toBe(20)

    const excVatTotals = computeInvoiceTotals({
      ...job,
      invoice: { discount: 30, vatRate: 20, vatMode: 'exclusive', paid: true }
    })
    expect(excVatTotals.netTotal).toBe(100)
    expect(excVatTotals.vatAmount).toBe(20)
    expect(excVatTotals.grandTotal).toBe(120)
    expect(excVatTotals.balanceDue).toBe(0)

    // Render InvoiceView as Shop Owner
    const el = document.createElement('div')
    let printCalls = 0
    const origPrint = window.print
    window.print = () => {
      printCalls++
    }
    try {
      const cleanup = renderInvoiceView(el, {}, { id: 'job_inv_42' })
      const sheet = el.querySelector('[data-testid="invoice-sheet"]')
      expect(sheet).not.toBeNull()
      expect(sheet.textContent).toContain('Camden Cycle Works')
      expect(sheet.textContent).toContain('42 Chalk Farm Road, London NW1 8AJ')
      expect(sheet.textContent).toContain('GB 123 4567 89')
      expect(sheet.textContent).toContain('Hannah Brooks')
      expect(sheet.textContent).toContain('BR-994411')
      expect(sheet.textContent).toContain('Schwalbe Marathon Plus Tyre')
      expect(el.querySelector('[data-testid="invoice-grand-total"]').textContent).toContain('130.00')
      expect(el.querySelector('[data-testid="invoice-status-stamp"]').textContent).toContain('BALANCE DUE')
      expect(el.querySelector('[data-testid="invoice-tracking-qr"] svg')).not.toBeNull()

      // Print button triggers window.print()
      el.querySelector('[data-testid="btn-print-invoice"]').click()
      expect(printCalls).toBe(1)

      // Open settings, set custom invoice number, discount, 20% VAT inclusive, mark Paid via Card
      el.querySelector('[data-testid="btn-toggle-invoice-settings"]').click()
      el.querySelector('[data-testid="inv-number"]').value = 'INV-2026-0099'
      el.querySelector('[data-testid="inv-discount"]').value = '10'
      el.querySelector('[data-testid="inv-vat-rate"]').value = '20'
      el.querySelector('[data-testid="inv-vat-mode"]').value = 'inclusive'
      el.querySelector('[data-testid="inv-paid"]').checked = true
      el.querySelector('[data-testid="inv-payment-method"]').value = 'Card'
      el.querySelector('[data-testid="inv-notes"]').value = '30-day labour warranty'
      el.querySelector('[data-testid="btn-save-invoice"]').click()

      expect(el.querySelector('[data-testid="invoice-number-display"]').textContent).toBe('INV-2026-0099')
      expect(el.querySelector('[data-testid="invoice-status-stamp"]').textContent).toContain('PAID')
      expect(el.querySelector('[data-testid="invoice-net-total"]').textContent).toContain('100.00')
      expect(el.querySelector('[data-testid="invoice-vat-amount"]').textContent).toContain('20.00')
      expect(el.querySelector('[data-testid="invoice-grand-total"]').textContent).toContain('120.00')
      expect(el.querySelector('[data-testid="invoice-balance-due"]').textContent).toContain('0.00')
      expect(el.querySelector('[data-testid="invoice-payment-confirmation"]').textContent).toContain('Card')
      expect(el.querySelector('[data-testid="invoice-sheet"]').textContent).toContain('30-day labour warranty')
      cleanup()

      // Round-trip through encrypted sync buckets & shared per-job payload (for customer read-only view)
      const buckets = localFirst.splitPayloadIntoBuckets(localFirst.getPayloadFromState())
      const assembled = localFirst.assembleBucketsIntoPayload(buckets)
      expect(assembled.profile.businessAddress).toBe('42 Chalk Farm Road, London NW1 8AJ')
      expect(assembled.profile.vatNumber).toBe('GB 123 4567 89')
      expect(assembled.jobs.find((j) => j.id === 'job_inv_42')?.invoice?.invoiceNumber).toBe('INV-2026-0099')

      const sharedPayload = localFirst.getPerHabitPayload(
        localFirst.state.jobs.find((j) => j.id === 'job_inv_42')
      )
      expect(sharedPayload.invoice?.invoiceNumber).toBe('INV-2026-0099')
      expect(sharedPayload.shopBilling?.vatNumber).toBe('GB 123 4567 89')

      // Customer viewing their shared read-only invoice sees shop billing + Paid stamp, but NO edit controls
      localFirst.resetState()
      localFirst.setRole('customer', { displayName: 'Hannah Brooks' })
      await localFirst.saveJob({
        ...sharedPayload,
        sharing: { enabled: true, docId: 'doc_inv_42', password: 'invoicekey123456', readOnly: true }
      })
      const custEl = document.createElement('div')
      const cleanupCust = renderInvoiceView(custEl, {}, { id: 'job_inv_42' })
      expect(custEl.querySelector('[data-testid="btn-print-invoice"]')).not.toBeNull()
      expect(custEl.querySelector('[data-testid="btn-toggle-invoice-settings"]')).toBeNull()
      expect(custEl.querySelector('[data-testid="btn-quick-toggle-paid"]')).toBeNull()
      expect(custEl.querySelector('[data-testid="invoice-sheet"]').textContent).toContain(
        '42 Chalk Farm Road, London NW1 8AJ'
      )
      expect(custEl.querySelector('[data-testid="invoice-status-stamp"]').textContent).toContain('PAID')
      cleanupCust()
    } finally {
      window.print = origPrint
    }
  })

  it('skips Accept/Reject booking approval when booking a bike into your own bike shop, while keeping it for external customer bookings', () => {
    // 1. Bike Shop Owner books a bike directly into their own shop (with a drop-off time)
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Cycles',
      shopId: 'shop_camden_cycles'
    })
    const shopEl = document.createElement('div')
    const cleanupShop = renderJobsView(shopEl, {}, {}, { section: 'new-job' })
    shopEl.querySelector('#new-bike-make').value = 'Brompton'
    shopEl.querySelector('#new-bike-model').value = 'T Line'
    shopEl.querySelector('#new-job-dropoff-time').value = 'Tomorrow 09:30'
    shopEl.querySelector('#btn-save-job').click()
    cleanupShop()

    const ownShopJob = localFirst.state.jobs.find((j) => j.name === 'Brompton T Line')
    expect(ownShopJob).toBeTruthy()
    expect(ownShopJob.booking?.status).toBe('accepted')
    expect(ownShopJob.booking?.selfBooked).toBe(true)

    const ownDetailEl = document.createElement('div')
    const cleanupOwnDetail = renderJobView(ownDetailEl, {}, { id: ownShopJob.id })
    expect(ownDetailEl.querySelector('[data-testid="shop-booking-decision-panel"]')).toBeNull()
    expect(ownDetailEl.querySelector('[data-testid="booking-section"]')).toBeNull()
    expect(ownDetailEl.querySelector('[data-testid="booking-decision-alert"]')).toBeNull()
    expect(ownDetailEl.textContent).toContain('Tomorrow 09:30')
    cleanupOwnDetail()

    // 2. Shop Owner temporarily switches to Customer role on the SAME device and books their own bike into their own shop
    localFirst.setRole('customer', { displayName: 'Marcus' })
    localFirst.setSelectedShop('shop_camden_cycles')
    const selfCustEl = document.createElement('div')
    const cleanupSelfCust = renderJobsView(selfCustEl, {}, {}, { section: 'new-job' })
    selfCustEl.querySelector('#new-bike-make').value = 'Surly'
    selfCustEl.querySelector('#new-bike-model').value = 'Straggler'
    selfCustEl.querySelector('#new-job-dropoff-time').value = 'Friday 14:00'
    selfCustEl.querySelector('#btn-save-job').click()
    cleanupSelfCust()

    const selfOwnShopJob = localFirst.state.jobs.find((j) => j.name === 'Surly Straggler')
    expect(selfOwnShopJob.booking?.status).toBe('accepted')
    expect(selfOwnShopJob.booking?.selfBooked).toBe(true)

    localFirst.setRole('shop', { displayName: 'Marcus' })
    const selfDetailEl = document.createElement('div')
    const cleanupSelfDetail = renderJobView(selfDetailEl, {}, { id: selfOwnShopJob.id })
    expect(selfDetailEl.querySelector('[data-testid="shop-booking-decision-panel"]')).toBeNull()
    expect(selfDetailEl.querySelector('[data-testid="booking-section"]')).toBeNull()
    cleanupSelfDetail()

    // 3. External customer booking into another shop STILL requires shop Accept/Reject review
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'External Rider' })
    localFirst.setSelectedShop('shop_other_workshop', 'pk_other_shop_123')
    const extCustEl = document.createElement('div')
    const cleanupExtCust = renderJobsView(extCustEl, {}, {}, { section: 'new-job' })
    extCustEl.querySelector('#new-bike-make').value = 'Trek'
    extCustEl.querySelector('#new-bike-model').value = 'Domane'
    extCustEl.querySelector('#new-job-dropoff-time').value = 'Monday 10:00'
    extCustEl.querySelector('#btn-save-job').click()
    cleanupExtCust()

    const extJob = localFirst.state.jobs.find((j) => j.name === 'Trek Domane')
    expect(extJob.booking?.status).toBe('pending')
    expect(extJob.booking?.selfBooked).toBeUndefined()

    localFirst.setRole('shop', { displayName: 'Other Owner', shopName: 'Other Workshop' })
    const extDetailEl = document.createElement('div')
    const cleanupExtDetail = renderJobView(extDetailEl, {}, { id: extJob.id })
    expect(extDetailEl.querySelector('[data-testid="shop-booking-decision-panel"]')).not.toBeNull()
    expect(extDetailEl.querySelector('[data-testid="btn-accept-job"]')).not.toBeNull()
    expect(extDetailEl.querySelector('[data-testid="btn-reject-job"]')).not.toBeNull()
    const mainCardEl = extDetailEl.querySelector('[data-testid="job-main-card"]')
    const bookingCardEl = extDetailEl.querySelector('[data-testid="booking-section"]')
    expect(mainCardEl).not.toBeNull()
    expect(bookingCardEl).not.toBeNull()
    expect(mainCardEl.compareDocumentPosition(bookingCardEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const cards = Array.from(extDetailEl.querySelectorAll('.edit-card'))
    expect(cards[cards.length - 1].getAttribute('data-testid')).toBe('booking-section')
    cleanupExtDetail()
  })

  it('provides a customer CSV template, export, and CSV import (with 6 bike slots, address/landline, & deduplication) restricted strictly to shop owner and receptionist', async () => {
    const template = localFirst.getCustomersCsvTemplate()
    const templateLines = template.trim().split('\n')
    expect(templateLines.length).toBe(1)
    expect(templateLines[0]).toBe(
      'Workshop ID,External ID,First Name,Last Name,Email,Phone Number,Landline,Address Line 1,Address Line 2,Town,Postcode,Notes,Bike Name 1,Bike Make 1,Bike Model 1,Bike Year 1,Bike Type 1,Bike Name 2,Bike Make 2,Bike Model 2,Bike Year 2,Bike Type 2,Bike Name 3,Bike Make 3,Bike Model 3,Bike Year 3,Bike Type 3,Bike Name 4,Bike Make 4,Bike Model 4,Bike Year 4,Bike Type 4,Bike Name 5,Bike Make 5,Bike Model 5,Bike Year 5,Bike Type 5,Bike Name 6,Bike Make 6,Bike Model 6,Bike Year 6,Bike Type 6'
    )

    const sampleCsv = [
      templateLines[0],
      'cus_e7c7862dbad9b226622a9ad9,EXT-101,"Alice ""Al""",Green,alice@example.com,+447700900401,02079460111,20 Saint Thomas Street,Flat 2,London,SE1 9RS,"Prefers SMS\nrides daily",Commuter,Brompton,C Line,2022,GenericBike,Weekend Ride,,,,ElectricBike,,,,,,,,,,,,,,,,,,,,',
      ',,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      ',,,,,,,,,,,Placeholder note without contact,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,',
      'cus_dd6d20ed19a96887162a45bc,,Bob,Carter,bob@example.com,,02079460222,3a Solway Road,,London,se22 9bg,Landline only contact,Brompton Electric,,,,ElectricBike,Soul Rig,Cotic,Soul,2021,MountainBike,Town Bike,Surly,Steamroller,2019,SingleSpeed,Cargo Mule,Tern,GSD,2023,ECargo,,,,,,,,,,'
    ].join('\n')

    // 1. Blocked for Rider ('customer' / 'rider') and unset role (both API and UI!)
    for (const blockedRole of [null, 'rider', 'customer']) {
      localFirst.setRole(blockedRole, { displayName: blockedRole || 'Anon' })
      expect(() => localFirst.importCustomersFromCsv(sampleCsv)).toThrow(
        /Only the Bike Shop Owner or Receptionist/i
      )
      expect(() => localFirst.exportCustomersToCsv()).toThrow(
        /Only the Bike Shop Owner or Receptionist/i
      )
      expect(renderCustomersPanelHtml({ customers: [] })).toBe('')
      if (blockedRole) {
        const el = document.createElement('div')
        const cleanup = renderCustomersView(el, {})
        expect(el.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
        expect(el.querySelector('[data-testid="btn-import-customers-csv"]')).toBeNull()
        expect(el.querySelector('[data-testid="btn-download-customers-csv-template"]')).toBeNull()
        expect(el.querySelector('[data-testid="btn-export-customers-csv"]')).toBeNull()
        cleanup()
      }
    }

    // 2. Allowed for Bike Shop Owner: imports customers + up to 6 bikes, preserves multiline notes/landline/address, dedupes on re-import
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    const res1 = localFirst.importCustomersFromCsv(sampleCsv)
    expect(res1.importedCount).toBe(2)
    expect(res1.updatedCount).toBe(0)
    expect(res1.skippedCount).toBe(1)
    expect(res1.bikesImportedCount).toBe(6)

    const alice = localFirst.getCustomer('cus_e7c7862dbad9b226622a9ad9')
    expect(alice.externalId).toBe('EXT-101')
    expect(alice.firstName).toBe('Alice "Al"')
    expect(alice.lastName).toBe('Green')
    expect(alice.name).toBe('Alice "Al" Green')
    expect(alice.phone).toBe('+447700900401')
    expect(alice.landline).toBe('02079460111')
    expect(alice.addressLine1).toBe('20 Saint Thomas Street')
    expect(alice.addressLine2).toBe('Flat 2')
    expect(alice.town).toBe('London')
    expect(alice.postcode).toBe('SE1 9RS')
    expect(alice.notes).toBe('Prefers SMS\nrides daily')

    const aliceBikes = localFirst.getBikesForCustomer('cus_e7c7862dbad9b226622a9ad9')
    expect(aliceBikes.length).toBe(2)
    expect(aliceBikes[0].name).toBe('Commuter')
    expect(aliceBikes[0].make).toBe('Brompton')
    expect(aliceBikes[0].year).toBe('2022')
    expect(aliceBikes[0].bikeType).toBe('GenericBike')
    expect(aliceBikes[1].displayName).toBe('Weekend Ride')
    expect(aliceBikes[1].bikeType).toBe('ElectricBike')

    const bob = localFirst.getCustomer('cus_dd6d20ed19a96887162a45bc')
    expect(bob.phone).toBe('02079460222')
    expect(bob.landline).toBe('02079460222')
    expect(bob.postcode).toBe('se22 9bg')
    const bobBikes = localFirst.getBikesForCustomer('cus_dd6d20ed19a96887162a45bc')
    expect(bobBikes.length).toBe(4)
    expect(bobBikes.map((b) => b.displayName)).toEqual([
      'Brompton Electric',
      'Soul Rig',
      'Town Bike',
      'Cargo Mule'
    ])

    // Re-importing the exact same CSV updates existing customers and does NOT duplicate bikes
    const res2 = localFirst.importCustomersFromCsv(sampleCsv)
    expect(res2.importedCount).toBe(0)
    expect(res2.updatedCount).toBe(2)
    expect(res2.bikesImportedCount).toBe(0)
    expect(localFirst.getCustomers().length).toBe(2)
    expect(localFirst.getBikesForCustomer('cus_e7c7862dbad9b226622a9ad9').length).toBe(2)
    expect(localFirst.getBikesForCustomer('cus_dd6d20ed19a96887162a45bc').length).toBe(4)

    // Exporting back to CSV produces the same 42-column format and round-trips without duplicating
    const exportedCsv = localFirst.exportCustomersToCsv()
    expect(exportedCsv.split('\n')[0]).toBe(templateLines[0])
    const resExportRoundTrip = localFirst.importCustomersFromCsv(exportedCsv)
    expect(resExportRoundTrip.importedCount).toBe(0)
    expect(resExportRoundTrip.updatedCount).toBe(2)
    expect(resExportRoundTrip.bikesImportedCount).toBe(0)

    // 3. Allowed for Receptionist too, including legacy single-bike headers & UI file input
    localFirst.setRole('receptionist', { displayName: 'Jo Desk', shopName: 'Camden Cycles' })
    const recEl = document.createElement('div')
    const cleanupRec = renderCustomersView(recEl, {})
    expect(recEl.querySelector('[data-testid="btn-download-customers-csv-template"]')).not.toBeNull()
    expect(recEl.querySelector('[data-testid="btn-export-customers-csv"]')).not.toBeNull()
    expect(recEl.querySelector('[data-testid="btn-import-customers-csv"]')).not.toBeNull()

    const legacySingleBikeCsv = [
      'First Name,Last Name,Mobile,Email Address,Customer Notes,Bike Make,Bike Model,Frame Number,Bike Notes',
      'Sam,Osei,07700 900403,sam.osei@example.com,Calls before pickup,Trek,Checkpoint,TR-202,Tubeless'
    ].join('\n')
    const fileInput = recEl.querySelector('[data-testid="customers-csv-file"]')
    const fakeFile = { text: async () => legacySingleBikeCsv }
    Object.defineProperty(fileInput, 'files', { value: [fakeFile], configurable: true })
    fileInput.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 30))

    const sam = localFirst.getCustomers().find((c) => c.name === 'Sam Osei')
    expect(sam).toBeTruthy()
    expect(localFirst.getBikesForCustomer(sam.id)[0].frameNumber).toBe('TR-202')
    expect(recEl.querySelector('[data-testid="customers-list"]').textContent).toContain('Sam Osei')
    expect(recEl.querySelector('[data-testid="status-banner"]').textContent).toContain('Imported 1 new')
    cleanupRec()
  })

  it('imports all populated bike slots including same-row matching names, partial slots, and 7+ bike columns without duplicating on re-import', () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })

    const csv = [
      'Workshop ID,External ID,First Name,Last Name,Email,Phone Number,Landline,Address Line 1,Address Line 2,Town,Postcode,Notes,Bike Name 1,Bike Make 1,Bike Model 1,Bike Year 1,Bike Type 1,Bike Name 2,Bike Make 2,Bike Model 2,Bike Year 2,Bike Type 2,Bike Name 3,Bike Make 3,Bike Model 3,Bike Year 3,Bike Type 3,Bike Name 4,Bike Make 4,Bike Model 4,Bike Year 4,Bike Type 4,Bike Name 5,Bike Make 5,Bike Model 5,Bike Year 5,Bike Type 5,Bike Name 6,Bike Make 6,Bike Model 6,Bike Year 6,Bike Type 6,Bike Name 7,Bike Make 7,Bike Model 7,Bike Year 7,Bike Type 7',
      'cus_multi,,Aodhan,O\'Shea,aodhan@example.com,+447700900501,,,,,,,Challenge hurricane,Challenge,Hurricane,,Generic Bike,Challenge Hurricane,Challenge,Hurricane,,GenericBike,Brompton H6R,Brompton,H6R,,Folding,Dahon Espresso,Dahon,Espresso,,Folding,Circe Helios,Circe,Helios,,Tandem,Cannondale road,,,,GenericBike,Cargo Seven,Tern,HSD,2024,ECargo',
      'cus_typeonly,,Nina,Patel,nina@example.com,+447700900502,,,,,,,,,,2023,ElectricBike,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,,'
    ].join('\n')

    const res1 = localFirst.importCustomersFromCsv(csv)
    expect(res1.importedCount).toBe(2)
    expect(res1.bikesImportedCount).toBe(8)

    const aodhanBikes = localFirst.getBikesForCustomer('cus_multi')
    expect(aodhanBikes.length).toBe(7)
    expect(aodhanBikes[0].bikeType).toBe('Generic Bike')
    expect(aodhanBikes[1].bikeType).toBe('GenericBike')
    expect(aodhanBikes[6].displayName).toBe('Cargo Seven')

    const ninaBikes = localFirst.getBikesForCustomer('cus_typeonly')
    expect(ninaBikes.length).toBe(1)
    expect(ninaBikes[0].year).toBe('2023')
    expect(ninaBikes[0].bikeType).toBe('ElectricBike')

    // Re-importing the exact same CSV adds 0 duplicate bikes
    const res2 = localFirst.importCustomersFromCsv(csv)
    expect(res2.importedCount).toBe(0)
    expect(res2.updatedCount).toBe(2)
    expect(res2.bikesImportedCount).toBe(0)
    expect(localFirst.getBikesForCustomer('cus_multi').length).toBe(7)
    expect(localFirst.getBikesForCustomer('cus_typeonly').length).toBe(1)

    // Exporting with 7 bikes expands columns dynamically beyond 6 and round-trips cleanly
    const exported7Plus = localFirst.exportCustomersToCsv()
    expect(exported7Plus.split('\n')[0]).toContain('Bike Name 7,Bike Make 7,Bike Model 7,Bike Year 7,Bike Type 7')
    expect(exported7Plus).toContain('Cargo Seven,Tern,HSD,2024,ECargo')
    const resRoundTrip7Plus = localFirst.importCustomersFromCsv(exported7Plus)
    expect(resRoundTrip7Plus.bikesImportedCount).toBe(0)
    expect(localFirst.getBikesForCustomer('cus_multi').length).toBe(7)
  })

  it('consolidates duplicate customer rows across differing Workshop IDs/UK phones, enriches unlinked bikes, and parses flexible bike column formats', async () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })

    // Existing bike saved before CSV import with only UK +44 phone (auto-created phone-only customer)
    await localFirst.saveBike({
      id: 'bike_unlinked_uk',
      name: 'Brompton C Line',
      phone: '+44 7989 344043'
    })

    // 1. Bikebook-style duplicate rows with different Workshop IDs, UK +44 vs 07, and distinct household email-sharer
    const dupCsv = [
      'Workshop ID,External ID,First Name,Last Name,Email,Phone Number,Landline,Address Line 1,Address Line 2,Town,Postcode,Notes,Bike Name 1,Bike Make 1,Bike Model 1,Bike Year 1,Bike Type 1',
      'cus_a1,,Adam,Wagner,adam@example.com,07989344043,,,,,,,Cannondale Red,,,,RoadBike',
      'cus_a2,,Adam ,Wagner,adam@example.com,+44 7989 344043,,,,,,,Specialized White,,,,RoadBike',
      'cus_a3,,Adam,Wagner,adam@example.com,07989344043,,,,,,,Cannondale Red,,,,RoadBike',
      'cus_fam1,,Alice,Brown,family@example.com,07700111222,,,,,,,Alice Commuter,,,,Hybrid',
      'cus_fam2,,Charlie,Green,family@example.com,07700111333,,,,,,,Charlie Gravel,,,,Gravel'
    ].join('\n')

    const dupRes = localFirst.importCustomersFromCsv(dupCsv)
    expect(dupRes.importedCount).toBe(2) // Alice Brown & Charlie Green (Adam matched & upgraded existing +44 phone-only customer)
    expect(dupRes.updatedCount).toBe(1)
    expect(dupRes.mergedDuplicatesCount).toBe(3)

    const adam = localFirst.findMatchingCustomer({ email: 'adam@example.com' })
    expect(adam).toBeTruthy()
    const adamBikes = localFirst.getBikesForCustomer(adam.id)
    // Pre-existing Brompton linked via +44 vs 07 + Cannondale Red + Specialized White (no duplicate Cannondale)
    expect(adamBikes.length).toBe(3)
    expect(adamBikes.some((b) => b.id === 'bike_unlinked_uk' && b.customerId === adam.id)).toBe(true)
    expect(adamBikes.map((b) => b.displayName)).toEqual(
      expect.arrayContaining(['Brompton C Line', 'Cannondale Red', 'Specialized White'])
    )

    // Distinct household members sharing only one family email are NOT wrongly collapsed
    const alices = localFirst.getCustomers().filter((c) => c.email === 'family@example.com')
    expect(alices.length).toBe(2)

    // Pre-existing truly unlinked bike (no customerId) is claimed, enriched with frame/color/make/model, and not duplicated
    localFirst.state.bikes.push(
      localFirst._serializeBike({
        id: 'bike_unlinked_legacy_dana',
        name: 'Trek Domane AL3',
        phone: '07700 900777'
      })
    )

    // 2. Flexible headers (Bicycle 1 Make, Bike #1 - Frame #, Bikes plural cell, repeated columns, continuation row, ragged cell)
    const flexCsv = [
      'Workshop ID,Customer Name,Mobile Phone,Email,Bike 1 Make,Bicycle 1 Model,Bike #1 - Frame #,Bike 1 Colour,Bike Make,Bike Model,Bikes',
      'cus_flex,Dana Patel,+44 7700 900777,dana@example.com,Canyon,Grizl,FR-99,Moss,Giant,Escape,"Town Rig (2021); Track Fixed",Ragged Extra Tandem',
      'cus_flex,,,,Trek,Domane AL3,TR-44,Blue,,,,'
    ].join('\n')

    const flexRes = localFirst.importCustomersFromCsv(flexCsv)
    expect(flexRes.importedCount).toBe(1)
    expect(flexRes.bikesImportedCount).toBe(5)
    const danaBikes = localFirst.getBikesForCustomer('cus_flex')
    expect(danaBikes.length).toBe(6)
    expect(danaBikes.find((b) => b.make === 'Canyon')?.frameNumber).toBe('FR-99')
    expect(danaBikes.find((b) => b.make === 'Canyon')?.color).toBe('Moss')
    expect(danaBikes.some((b) => b.make === 'Giant' && b.model === 'Escape')).toBe(true)
    expect(danaBikes.some((b) => b.displayName === 'Town Rig' && b.year === '2021')).toBe(true)
    expect(danaBikes.some((b) => b.displayName === 'Track Fixed')).toBe(true)
    expect(danaBikes.some((b) => b.displayName === 'Ragged Extra Tandem')).toBe(true)
    const enrichedLegacyTrek = danaBikes.find((b) => b.id === 'bike_unlinked_legacy_dana')
    expect(enrichedLegacyTrek).toBeTruthy()
    expect(enrichedLegacyTrek.customerId).toBe('cus_flex')
    expect(enrichedLegacyTrek.make).toBe('Trek')
    expect(enrichedLegacyTrek.model).toBe('Domane AL3')
    expect(enrichedLegacyTrek.frameNumber).toBe('TR-44')
    expect(enrichedLegacyTrek.color).toBe('Blue')
  })

  it('renders a dedicated /customers page for shop owner & receptionist (with + Book In navigation) and blocks mechanic & customer roles', async () => {
    expect(matchRoute('/customers')).toMatchObject({
      route: { name: 'customers' }
    })

    // 1. Shop Owner sees full dedicated /customers page with stats, CSV controls, and + Book In routing
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    const cust = await localFirst.saveCustomer({
      name: 'Clara Davies',
      phone: '07700 900611',
      email: 'clara@example.com'
    })
    const bike = await localFirst.saveBike({
      make: 'Brompton',
      model: 'G Line',
      customerId: cust.id,
      phone: cust.phone,
      customer: { name: cust.name, phone: cust.phone, email: cust.email }
    })

    let pushedUrl = ''
    const mockApp = {
      router: {
        push(url) {
          pushedUrl = url
        }
      }
    }
    const pageEl = document.createElement('div')
    const cleanupPage = renderCustomersView(pageEl, mockApp)
    expect(pageEl.querySelector('[data-testid="customers-page-header"]')).not.toBeNull()
    expect(pageEl.querySelector('[data-testid="btn-jobs-link"]')).toBeNull()
    expect(pageEl.querySelector('[data-testid="btn-customers-book-in"]')).toBeNull()
    expect(pageEl.querySelector('[data-testid="customers-total-count"]').textContent).toBe('1')
    expect(pageEl.querySelector('[data-testid="customers-panel"]')).not.toBeNull()
    expect(pageEl.querySelector('[data-testid="btn-import-customers-csv"]')).not.toBeNull()
    expect(pageEl.querySelector('[data-testid="btn-download-customers-csv-template"]')).not.toBeNull()
    const customerList = pageEl.querySelector('[data-testid="customers-list-wrap"]')
    const customerSummary = pageEl.querySelector('[data-testid="customers-summary"]')
    expect(customerList.compareDocumentPosition(customerSummary) & 4).toBeTruthy()
    expect(
      customerList.compareDocumentPosition(pageEl.querySelector('[data-testid="btn-add-customer"]')) &
        4
    ).toBeTruthy()
    expect(
      customerList.compareDocumentPosition(
        pageEl.querySelector('[data-testid="btn-import-customers-csv"]')
      ) & 4
    ).toBeTruthy()
    expect(
      customerList.compareDocumentPosition(
        pageEl.querySelector('[data-testid="btn-download-customers-csv-template"]')
      ) & 4
    ).toBeTruthy()
    expect(pageEl.querySelector('.customers-panel h2')).toBeNull()
    pageEl.querySelector('[data-testid="btn-add-customer"]').click()
    const addCustomerForm = pageEl.querySelector('[data-testid="add-customer-form"]')
    expect(addCustomerForm).not.toBeNull()
    expect(
      pageEl
        .querySelector('[data-testid="customers-list-wrap"]')
        .compareDocumentPosition(addCustomerForm) & 4
    ).toBeTruthy()

    pageEl.querySelector(`[data-testid="btn-book-in-customer-${cust.id}"]`).click()
    expect(pushedUrl).toBe(
      `/jobs/new?customer=${encodeURIComponent(cust.id)}&bike=${encodeURIComponent(bike.id)}`
    )
    cleanupPage()

    // 2. Receptionist also has full access to /customers
    localFirst.setRole('receptionist', { displayName: 'Jo Desk', shopName: 'Camden Cycles' })
    const recPageEl = document.createElement('div')
    const cleanupRecPage = renderCustomersView(recPageEl, mockApp)
    expect(recPageEl.querySelector('[data-testid="customers-panel"]')).not.toBeNull()
    expect(recPageEl.querySelector('[data-testid="route-role-notice"]')).toBeNull()
    cleanupRecPage()

    // 3. Rider ('rider' / 'customer') is blocked on /customers with a role notice (zero customer data rendered)
    for (const blockedRole of ['rider', 'customer']) {
      localFirst.setRole(blockedRole, { displayName: `Blocked ${blockedRole}` })
      const blockedEl = document.createElement('div')
      const cleanupBlocked = renderCustomersView(blockedEl, mockApp)
      expect(blockedEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
      expect(blockedEl.querySelector('[data-testid="customers-panel"]')).toBeNull()
      expect(blockedEl.textContent).not.toContain('Clara Davies')
      expect(blockedEl.textContent).not.toContain('07700 900611')
      cleanupBlocked()
    }
  })

  it('skips redundant loadState() re-parses, skips public shops listener for workshop staff, and paginates large jobs/bikes lists', () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Fast Workshop' })
    const bikes = []
    const jobs = []
    for (let i = 0; i < 55; i++) {
      bikes.push({
        id: `bike_perf_${i}`,
        make: 'Brompton',
        model: `Model ${i}`,
        color: '#33B679',
        customer: { name: `Customer ${i}`, phone: `07700 90${String(i).padStart(4, '0')}`, email: '' },
        history: [],
        updatedAt: 1000 + i
      })
      jobs.push({
        id: `job_perf_${i}`,
        name: `Brompton Model ${i}`,
        bike: `bike_perf_${i}`,
        theBike: { id: `bike_perf_${i}`, make: 'Brompton', model: `Model ${i}`, color: '#33B679' },
        customer: { name: `Customer ${i}`, phone: `07700 90${String(i).padStart(4, '0')}`, email: '' },
        status: 'Booked',
        Booked: 'h1',
        services: [],
        logs: {},
        updatedAt: 1000 + i
      })
    }
    localFirst.applyPayloadToState({
      version: 3,
      role: 'shop',
      profile: { displayName: 'Marcus', shopName: 'Fast Workshop' },
      bikes,
      jobs
    })
    localFirst.saveState(true)

    // 1. Calling loadState() again when localStorage has not changed does NOT emit redundant 'apply'
    let applyCount = 0
    const unsub = localFirst.subscribe((d) => {
      if (d?.type === 'apply') applyCount++
    })
    localFirst.loadState()
    localFirst.loadState()
    expect(applyCount).toBe(0)
    unsub()

    // 2. Shop Owner on /jobs does NOT trigger app.getPublicShops(), hides the customer-only bikes list, and paginates >40 jobs
    let publicShopCalls = 0
    const mockApp = {
      getPublicShops() {
        publicShopCalls++
        return () => {}
      }
    }
    const shopEl = document.createElement('div')
    const cleanupShop = renderJobsView(shopEl, mockApp)
    expect(publicShopCalls).toBe(0)
    expect(shopEl.querySelectorAll('.job-card').length).toBe(40)
    expect(shopEl.querySelector('[data-testid="btn-show-more-jobs"]').textContent).toContain(
      '15 remaining'
    )
    expect(shopEl.querySelector('[data-testid="bikes-list-section"]')).toBeNull()

    // Clicking Show more jobs renders the rest
    shopEl.querySelector('[data-testid="btn-show-more-jobs"]').click()
    expect(shopEl.querySelectorAll('.job-card').length).toBe(55)
    cleanupShop()

    // Receptionist and Mechanic also hide the customer-only bikes list
    for (const staffRole of ['receptionist', 'mechanic']) {
      localFirst.setRole(staffRole, { displayName: staffRole })
      const staffEl = document.createElement('div')
      const cleanupStaff = renderJobsView(staffEl, mockApp)
      expect(staffEl.querySelector('[data-testid="bikes-list-section"]')).toBeNull()
      cleanupStaff()
    }

    // 3. Customer role DOES subscribe to public shops on /jobs, auto-collapses >12 bikes, and paginates 24 bikes at a time
    localFirst.setRole('customer', { displayName: 'Rider' })
    const custEl = document.createElement('div')
    const cleanupCust = renderJobsView(custEl, mockApp)
    expect(publicShopCalls).toBe(1)
    expect(custEl.querySelectorAll('.bike-item-card').length).toBe(0)
    expect(custEl.querySelector('[data-testid="btn-toggle-bikes-collapsed"]').textContent).toContain(
      'Show Bikes'
    )
    const bikesSummary = custEl.querySelector('[data-testid="bikes-summary"]')
    expect(bikesSummary.textContent).toContain('55')
    expect(bikesSummary.querySelector('strong')).toBeNull()
    custEl.querySelector('[data-testid="btn-toggle-bikes-collapsed"]').click()
    expect(custEl.querySelectorAll('.bike-item-card').length).toBe(24)
    expect(custEl.querySelector('[data-testid="btn-show-more-bikes"]').textContent).toContain(
      '31 remaining'
    )
    cleanupCust()
  })

  it('indexes, paginates, and searches 200+ customers quickly in-place without losing input focus', () => {
    const now = Date.now()
    const customers = []
    const bikes = []
    const jobs = []
    const makes = ['Trek', 'Specialized', 'Giant', 'Cannondale', 'Brompton']

    for (let i = 0; i < 200; i++) {
      const cid = `cust_scale_${i}`
      const phone = `07700 ${String(100000 + i).slice(0, 3)} ${String(100000 + i).slice(3)}`
      const name = i === 157 ? 'Zara Patel' : `Rider ${String(i).padStart(3, '0')}`
      const email = `rider${i}@example.com`
      customers.push({
        id: cid,
        name,
        phone,
        email,
        notes: i === 157 ? 'VIP Brompton commuter' : '',
        createdAt: now - i * 1000,
        updatedAt: now - i * 500
      })

      bikes.push({
        id: `bike_scale_${i}`,
        // Leave customerId empty on record #42 to verify legacy phone-matching parity
        customerId: i === 42 ? '' : cid,
        make: i === 157 ? 'Brompton' : makes[i % makes.length],
        model: i === 157 ? 'P Line' : `Model ${i}`,
        frameNumber: `FR${50000 + i}`,
        phone,
        customer: { name, phone, email },
        history: [],
        updatedAt: now - i * 200
      })

      jobs.push({
        id: `job_scale_${i}`,
        name: `Service #${i}`,
        customerId: cid,
        bike: `bike_scale_${i}`,
        theBike: { id: `bike_scale_${i}`, make: makes[i % makes.length], model: `Model ${i}` },
        phone,
        customer: { name, phone, email },
        status: 'Booked',
        Booked: 'h1',
        services: [],
        logs: {},
        updatedAt: now - i * 100
      })
    }

    localFirst.applyPayloadToState({
      version: 3,
      role: 'shop',
      profile: { displayName: 'Marcus', shopName: 'Scale Cycles', shopId: 'scale_cycles' },
      customers,
      bikes,
      jobs
    })
    localFirst.saveState(true)

    const allCusts = localFirst.getCustomers()
    expect(allCusts.length).toBe(200)

    // 1. Index matches legacy phone-only bike link & normal customerId links in O(C+B+J)
    const idx = buildCustomerIndex(allCusts, localFirst.state.bikes, localFirst.state.jobs)
    expect(idx.bikesByCustomerId.get('cust_scale_42')?.map((b) => b.id)).toEqual(['bike_scale_42'])
    expect(idx.bikesByCustomerId.get('cust_scale_157')?.map((b) => b.id)).toEqual([
      'bike_scale_157'
    ])
    expect(idx.jobsByCustomerId.get('cust_scale_157')?.length).toBe(1)

    // 2. Indexed search handles name, compact phone (no spaces), email, bike model, and frame number rapidly
    const t0 = performance.now()
    const byName = filterCustomersList(allCusts, 'zara patel', idx)
    const byCompactPhone = filterCustomersList(allCusts, '07700100157', idx)
    const byBikeModel = filterCustomersList(allCusts, 'P Line', idx)
    const byFrame = filterCustomersList(allCusts, 'FR50042', idx)
    const searchElapsedMs = performance.now() - t0
    expect(byName.map((c) => c.id)).toEqual(['cust_scale_157'])
    expect(byCompactPhone.map((c) => c.id)).toEqual(['cust_scale_157'])
    expect(byBikeModel.map((c) => c.id)).toEqual(['cust_scale_157'])
    expect(byFrame.map((c) => c.id)).toEqual(['cust_scale_42'])
    expect(searchElapsedMs).toBeLessThan(50)

    // 3. /customers subdivides 200 customers into 6 prefix sets and updates in-place on drill-down/search/details
    const pageEl = document.createElement('div')
    document.body.appendChild(pageEl)
    const cleanupPage = renderCustomersView(pageEl, { router: { push: () => {} } })
    try {
      expect(pageEl.querySelector('[data-testid="customers-total-count"]').textContent).toBe('200')
      const topGroupBtns = pageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]')
      expect(topGroupBtns.length).toBe(6)
      expect(pageEl.querySelectorAll('.customer-item-card').length).toBe(0)

      const searchInputBefore = pageEl.querySelector('[data-testid="customers-search-input"]')
      // Drilling down into a prefix group updates in-place without recreating the search input
      topGroupBtns[0].click()
      expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)
      expect(pageEl.querySelector('[data-testid="customer-picker-breadcrumbs"]')).not.toBeNull()
      const level1GroupBtns = pageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]')
      expect(level1GroupBtns.length).toBe(6)

      // Searching narrows in-place without recreating the search input element
      searchInputBefore.value = '07700100157'
      searchInputBefore.dispatchEvent(new Event('input', { bubbles: true }))
      expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)
      expect(pageEl.querySelectorAll('.customer-item-card').length).toBe(1)
      expect(pageEl.querySelector('[data-testid="customer-card-cust_scale_157"]')).not.toBeNull()

      // Expanding Bikes & Jobs details works via delegated handler in-place
      pageEl.querySelector('[data-testid="btn-customer-details-cust_scale_157"]').click()
      expect(pageEl.querySelector('[data-testid="customer-details-cust_scale_157"]')).not.toBeNull()
      expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)

      // Clearing search resets back to the 6 top-level prefix buttons in-place
      searchInputBefore.value = ''
      searchInputBefore.dispatchEvent(new Event('input', { bubbles: true }))
      expect(pageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]').length).toBe(6)
      expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)
    } finally {
      cleanupPage()
      pageEl.remove()
    }

    // 4. /jobs/new returning customer picker finds exact match among 200 customers using cached index
    const newJobEl = document.createElement('div')
    document.body.appendChild(newJobEl)
    const cleanupNewJob = renderJobsView(
      newJobEl,
      { router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      const pickerInput = newJobEl.querySelector('[data-testid="new-job-customer-search"]')
      expect(pickerInput).not.toBeNull()
      pickerInput.value = '07700100157'
      pickerInput.dispatchEvent(new Event('input', { bubbles: true }))
      const pickBtn = newJobEl.querySelector('[data-testid="pick-customer-cust_scale_157"]')
      expect(pickBtn).not.toBeNull()
      expect(pickBtn.textContent).toContain('Zara Patel')
      expect(pickBtn.textContent).toContain('Brompton P Line')
    } finally {
      cleanupNewJob()
      newJobEl.remove()
    }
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
    personalCard.querySelector('.job-card-body').click()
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

    // 2. Shop Owner view: accepted online booking hides redundant Tracking QR button on card,
    //    while a walk-in reception booking STILL shows Tracking QR & full workshop controls!
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      shopId: 'shop_camden_cycles'
    })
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
    shopWalkinCard.querySelector('.job-card-body').click()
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

    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      shopId: 'shop_camden_cycles'
    })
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
      localFirst.setRole(role, { displayName: `User ${role}` })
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
      localFirst.setRole(role, { displayName: `User ${role}` })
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
      localFirst.setRole(role, { displayName: `User ${role}` })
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

      // 4. Receptionist opens the claimed job -> Fill Out Walk-In Job Details form is auto-expanded;
      //    saving with ZERO parts automatically moves the job straight to ToDo for the Mechanic!
      localFirst.setRole('receptionist', { displayName: 'Claire', shopName: 'Camden Cycles' })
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
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    await localFirst.acceptJobBooking('job_lock_signoff_1', {
      shopConfirmedTime: 'Tomorrow 10:30'
    })

    localFirst.setRole('customer', { displayName: 'Sam Rider' })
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

    // Export bike history bundle as Seller (Customer) and confirm filename & zero seller PII
    localFirst.setRole('customer', { displayName: 'Maya Seller' })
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
    localFirst.setRole('customer', { displayName: 'Maya Patel' })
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

  it('defaults all /options role features to OFF, lets each role toggle tools on/off, syncs options, and runs reminders, passport, bundles, bench checklist & margins', async () => {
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
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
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

    // Shop Margins option
    localFirst.setFeatureOptions({ shopMargins: true, shopQueueLoad: true })
    const shopPartsEl = document.createElement('div')
    const cleanupShopParts = renderJobsView(shopPartsEl, {
      route: { path: '/parts', meta: { section: 'parts' } }
    })
    expect(shopPartsEl.querySelector('[data-testid="workshop-queue-load-badge"]')).not.toBeNull()
    expect(shopPartsEl.querySelector('[data-testid="shop-margins-summary"]')).not.toBeNull()
    expect(shopPartsEl.querySelector('[data-testid="shop-margins-summary"]').textContent).toContain('60%')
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
    expect(resetOptEl.querySelector('[data-testid="opt-sync-custReminders"]').value).toBe('local')
    expect(resetOptEl.querySelector('[data-testid="opt-sync-mechBundles"]').value).toBe('local')
    expect(resetOptEl.querySelector('[data-testid="opt-toggle-jobActivityLogs"]')).not.toBeNull()
    expect(resetOptEl.querySelector('[data-testid="opt-sync-jobActivityLogs"]').value).toBe('local')

    // Enable shopMargins as 'local' (default) and mechBundles switched to 'sync'
    resetOptEl.querySelector('[data-testid="opt-toggle-shopMargins"]').click()
    resetOptEl.querySelector('[data-testid="opt-toggle-mechBundles"]').click()
    const mechSyncSel = resetOptEl.querySelector('[data-testid="opt-sync-mechBundles"]')
    mechSyncSel.value = 'sync'
    mechSyncSel.dispatchEvent(new Event('change', { bubbles: true }))

    const serializedPayload = localFirst.getPayloadFromState()
    expect(serializedPayload.allPreferences.featureOptions.mechBundles).toBe(true)
    expect(serializedPayload.allPreferences.featureOptions.shopMargins).toBeUndefined()

    // Receiving an empty remote payload preserves local-only shopMargins on this device
    localFirst.applyPayloadToState({ ...serializedPayload, allPreferences: { ...serializedPayload.allPreferences } })
    expect(localFirst.isFeatureEnabled('shopMargins')).toBe(true)

    // Turn All Off resets UI back to clean minimal state
    resetOptEl.querySelector('[data-testid="btn-options-reset-all"]').click()
    expect(Object.values(localFirst.getFeatureOptions()).every((v) => v === false)).toBe(true)
    cleanupResetOpt()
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

  it('defers JobView background sync re-renders while a pointer click is active so buttons are never dropped mid-click', async () => {
    localFirst.setRole('mechanic', { displayName: 'Sam Gecko', shopName: 'Three Engine Cycles' })
    await localFirst.saveJob({
      id: 'job_midclick_guard_1',
      name: 'Canyon Endurace',
      status: 'ToDo',
      theBike: { make: 'Canyon', model: 'Endurace' }
    })

    const container = document.createElement('div')
    const detailApp = createTestContextMenuApp()
    document.body.appendChild(container)
    document.body.appendChild(detailApp.contextMenuEl)
    const cleanup = renderJobView(container, detailApp, { id: 'job_midclick_guard_1' })
    try {
      const statusBtn = container.querySelector('[data-testid="btn-status-dropdown"]')
      expect(statusBtn).not.toBeNull()

      // Simulate pointer press inside JobView followed immediately by a live sync event before click completes
      statusBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      localFirst.emitChange('multi_device_sync', { hasChanges: true })

      // Button must still be connected (not detached by a mid-click innerHTML wipe)
      expect(statusBtn.isConnected).toBe(true)

      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      statusBtn.click()
      expect(statusBtn.getAttribute('aria-expanded')).toBe('true')

      // Context menu Edit Details button also remains connected across a live sync and opens the form
      const editBtn = detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]')
      expect(editBtn).not.toBeNull()
      localFirst.emitChange('multi_device_sync', { hasChanges: true })
      expect(editBtn.isConnected).toBe(true)
      editBtn.click()

      expect(container.querySelector('[data-testid="detail-edit-bike-frame"]')).not.toBeNull()
      await new Promise((r) => setTimeout(r, 15))
      // Deferred pointer release timer must keep the edit form open
      expect(container.querySelector('[data-testid="detail-edit-bike-frame"]')).not.toBeNull()
    } finally {
      cleanup()
      container.remove()
      detailApp.contextMenuEl.remove()
    }
  })

  it('reveals the split-pane /chat page once chat is used, switches job/shop/name threads, and supports QR share-link direct chat', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_chat_1',
      name: 'Brompton M6L',
      status: 'ToDo',
      customer: { name: 'Clara Bell', phone: '07700900111' }
    })
    await localFirst.saveJob({
      id: 'job_chat_2',
      name: 'Canyon Roadlite',
      status: 'Booked',
      customer: { name: 'Sam Hill', phone: '07700900222' }
    })

    // 1. Before any chat exists, Chat nav link is hidden
    expect(localFirst.hasUsedChat()).toBe(false)
    let jobsWrap = document.createElement('div')
    document.body.appendChild(jobsWrap)
    let cleanupJobs = renderJobsView(jobsWrap, {})
    expect(jobsWrap.querySelector('[data-testid="nav-chat-link"]')).toBeNull()
    cleanupJobs()
    jobsWrap.remove()

    // 2. Start chatting on both jobs; Chat nav link appears and /chat routes resolve
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_1'),
      'Your hinge clamp is ready to fit',
      { msgId: 'msg_init_1' }
    )
    await new Promise((r) => setTimeout(r, 10))
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_2'),
      'Checking chain wear now',
      { msgId: 'msg_init_2' }
    )
    expect(localFirst.hasUsedChat()).toBe(true)
    expect(matchRoute('/chat').route.name).toBe('chat')
    expect(matchRoute('/chat/job_chat_1').route.name).toBe('chat-thread')

    const jobDetailWrap = document.createElement('div')
    const jobDetailApp = createTestContextMenuApp()
    document.body.appendChild(jobDetailWrap)
    const cleanupDetail = renderJobView(jobDetailWrap, jobDetailApp, { id: 'job_chat_1' })
    const detailChatNav = jobDetailApp.contextMenuEl.querySelector('[data-testid="nav-menu-chats"]')
    expect(detailChatNav).not.toBeNull()
    expect(detailChatNav.getAttribute('href')).toContain('/chat/job_chat_1')
    cleanupDetail()
    jobDetailWrap.remove()

    // 3. Render split-pane ChatView: conversations (job/shop/name) on left, active thread on right
    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const items = Array.from(chatWrap.querySelectorAll('[data-testid="chat-conv-item"]'))
      expect(items.length).toBe(2)
      const listText = chatWrap.querySelector('[data-testid="chat-conversations-list"]').textContent
      expect(listText).toContain('Brompton M6L')
      expect(listText).toContain('Hackney Cycles')
      expect(listText).toContain('Clara Bell')
      expect(listText).toContain('Canyon Roadlite')
      expect(listText).toContain('Sam Hill')

      // Click Brompton M6L on left -> right pane switches to that thread
      const bromptonBtn = items.find((el) => el.getAttribute('data-conv-id') === 'job_chat_1')
      bromptonBtn.click()
      expect(chatWrap.querySelector('[data-testid="chat-active-title"]').textContent).toBe('Brompton M6L')
      expect(chatWrap.querySelector('[data-testid="chat-conversation-pane"]').textContent).toContain(
        'Your hinge clamp is ready to fit'
      )

      // Send a message from right pane -> updates thread & underlying job
      const msgInput = chatWrap.querySelector('[data-testid="chat-page-msg-input"]')
      msgInput.value = 'Ready for collection at 5pm!'
      chatWrap.querySelector('[data-testid="btn-send-chat-page"]').click()
      expect(chatWrap.querySelector('#chat-page-messages').textContent).toContain(
        'Ready for collection at 5pm!'
      )
      expect(
        Object.values(localFirst.state.jobs.find((j) => j.id === 'job_chat_1').chat || {}).some(
          (m) => m.txt === 'Ready for collection at 5pm!'
        )
      ).toBe(true)

      // 4. Generate a Share Chat QR code & link
      const topicInput = chatWrap.querySelector('[data-testid="chat-qr-topic-input"]')
      topicInput.value = 'Wheel Build Enquiry'
      chatWrap.querySelector('[data-testid="btn-new-chat-qr"]').click()
      await new Promise((r) => setTimeout(r, 20))

      const qrPanel = chatWrap.querySelector('[data-testid="chat-share-qr-panel"]')
      expect(qrPanel).not.toBeNull()
      expect(chatWrap.querySelector('[data-testid="chat-share-qr-svg"] svg')).not.toBeNull()
      const shareUrl = chatWrap.querySelector('[data-testid="chat-share-url-input"]').value
      expect(shareUrl).toContain('/chat#chat?col=')
      const parsedShare = parseChatShareHashOrQuery(shareUrl)
      expect(parsedShare).toMatchObject({
        topic: 'Wheel Build Enquiry',
        shopName: 'Hackney Cycles',
        creatorName: 'Alice Owner'
      })

      // Ensure directChats sync across devices & tombstones work cleanly
      const buckets = localFirst.splitPayloadIntoBuckets(localFirst.getPayloadFromState())
      const assembled = localFirst.assembleBucketsIntoPayload(buckets)
      expect(assembled.directChats?.some((dc) => dc.title === 'Wheel Build Enquiry')).toBe(true)

      // 5. Right-click or long-press on a conversation deletes it cleanly
      // Right-click (contextmenu) deletes a job conversation (clears chat + preserves job)
      const bromptonConvBtn = Array.from(
        chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')
      ).find((el) => el.getAttribute('data-conv-id') === 'job_chat_1')
      expect(bromptonConvBtn).toBeDefined()
      bromptonConvBtn.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 80 })
      )
      const ctxMenu = chatWrap.querySelector('[data-testid="chat-context-menu"]')
      expect(ctxMenu).not.toBeNull()
      chatWrap.querySelector('[data-testid="chat-context-delete"]').click()

      // Job itself still exists with cleared chat and tombstone timestamp so old messages stay cleared on sync
      const preservedJob = localFirst.state.jobs.find((j) => j.id === 'job_chat_1')
      expect(preservedJob).toBeDefined()
      expect(Object.keys(preservedJob.chat || {}).length).toBe(0)
      expect(preservedJob.chatClearedAt).toBeGreaterThan(0)
      expect(
        Array.from(chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')).some(
          (el) => el.getAttribute('data-conv-id') === 'job_chat_1'
        )
      ).toBe(false)

      // 500ms long-press on a direct QR chat deletes the direct chat + records tombstone
      const directChatId = localFirst.state.directChats[0].id
      const directBtn = Array.from(
        chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')
      ).find((el) => el.getAttribute('data-conv-id') === directChatId)
      expect(directBtn).toBeDefined()
      directBtn.dispatchEvent(
        new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 50, clientY: 90 })
      )
      await new Promise((r) => setTimeout(r, 560))
      directBtn.dispatchEvent(
        new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 50, clientY: 90 })
      )
      expect(chatWrap.querySelector('[data-testid="chat-context-menu"]')).not.toBeNull()
      chatWrap.querySelector('[data-testid="chat-context-delete"]').click()
      expect(localFirst.state.directChats.some((dc) => dc.id === directChatId)).toBe(false)
      expect(localFirst.state.deletedDirectChatIds).toContain(directChatId)

      // 6. Simulate a brand-new person opening the shared QR/link on their device
      resetTestEnv()
      window.history.replaceState({}, '', `/chat#chat?${shareUrl.split('#chat?')[1]}`)
      const guestWrap = document.createElement('div')
      document.body.appendChild(guestWrap)
      const cleanupGuest = renderChatView(guestWrap, {})
      try {
        await new Promise((r) => setTimeout(r, 30))
        expect(guestWrap.querySelector('[data-testid="chat-active-title"]').textContent).toBe(
          'Wheel Build Enquiry'
        )
        expect(guestWrap.querySelector('[data-testid="chat-active-meta"]').textContent).toContain(
          'Hackney Cycles'
        )
        const guestNameEl = guestWrap.querySelector('[data-testid="chat-guest-name-input"]')
        if (guestNameEl) guestNameEl.value = 'Morgan Rider'
        guestWrap.querySelector('[data-testid="chat-page-msg-input"]').value =
          'Hi Alice, can you build 32h rims?'
        guestWrap.querySelector('[data-testid="btn-send-chat-page"]').click()

        expect(guestWrap.querySelector('#chat-page-messages').textContent).toContain(
          'Hi Alice, can you build 32h rims?'
        )
        expect(localFirst.state.directChats.length).toBe(1)
        expect(
          Object.values(localFirst.state.directChats[0].chat || {}).some(
            (m) => m.txt === 'Hi Alice, can you build 32h rims?'
          )
        ).toBe(true)
      } finally {
        cleanupGuest()
        guestWrap.remove()
        window.history.replaceState({}, '', '/')
      }
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('keeps the conversation list scrolled in place when selecting another conversation', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_chat_scroll_1',
      name: 'Brompton M6L',
      status: 'ToDo',
      customer: { name: 'Clara Bell', phone: '07700900111' }
    })
    await localFirst.saveJob({
      id: 'job_chat_scroll_2',
      name: 'Canyon Roadlite',
      status: 'Booked',
      customer: { name: 'Sam Hill', phone: '07700900222' }
    })
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_scroll_1'),
      'Hinge clamp ready',
      { msgId: 'msg_scroll_1' }
    )
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_scroll_2'),
      'Checking chain wear',
      { msgId: 'msg_scroll_2' }
    )

    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const listEl = chatWrap.querySelector('[data-testid="chat-conversations-list"]')
      listEl.scrollTop = 140
      const otherBtn = Array.from(
        chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')
      ).find((el) => !el.classList.contains('is-active'))
      otherBtn.click()

      // Selecting a conversation re-renders the view, but must not reset the list to the top
      const nextListEl = chatWrap.querySelector('[data-testid="chat-conversations-list"]')
      expect(nextListEl).not.toBe(listEl)
      expect(nextListEl.scrollTop).toBe(140)
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('notifies the other participant when a conversation is deleted so they are not left hanging', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    const { conversation: shopDirect } = await localFirst.createDirectChat({
      title: 'Frame Sizing Question'
    })
    const docId = shopDirect.sharing.docId
    const password = shopDirect.sharing.password

    // Mock Firestore /job_chats/{docId}/messages so Device A's delete writes an E2EE envelope that Device B receives
    const chatMessagesDocs = new Map()
    const listeners = new Set()
    const makeMockDb = () => ({
      collection: (col) => ({
        doc: (id) => ({
          get: async () => ({ exists: col === 'shared_jobs' && id === docId, data: () => ({}) }),
          onSnapshot: () => () => {},
          collection: (subCol) => ({
            doc: (msgId) => ({
              set: async (data) => {
                if (col !== 'job_chats' || id !== docId || subCol !== 'messages') return
                chatMessagesDocs.set(msgId, data)
                const snap = {
                  docs: Array.from(chatMessagesDocs.entries()).map(([k, v]) => ({
                    id: k,
                    data: () => v
                  }))
                }
                listeners.forEach((cb) => cb(snap))
              }
            }),
            onSnapshot: (cb) => {
              if (col !== 'job_chats' || id !== docId || subCol !== 'messages') return () => {}
              listeners.add(cb)
              cb({
                docs: Array.from(chatMessagesDocs.entries()).map(([k, v]) => ({
                  id: k,
                  data: () => v
                }))
              })
              return () => listeners.delete(cb)
            }
          })
        })
      })
    })

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async function () {
      this.db = makeMockDb()
      return this.db
    }
    localFirst.SyncTargets.Firestore.db = makeMockDb()

    try {
      // Alice deletes the conversation on her side -> emits encrypted signed conversation_ended envelope
      // plus signed deleteSharedConversation cleanup call
      const cloudCalls = []
      const origCallCloudFn = localFirst.callCloudFunction
      localFirst.callCloudFunction = async (fnName, data) => {
        cloudCalls.push({ fnName, data })
        return { success: true, docId: data?.docId, serverDeleted: false, remainingCount: 1 }
      }
      try {
        expect(localFirst.deleteConversation(shopDirect.id)).toBe(true)
        await vi.waitFor(() => {
          expect(chatMessagesDocs.size).toBe(1)
          expect(
            cloudCalls.some(
              (c) => c.fnName === 'deleteSharedConversation' && c.data?.docId === docId
            )
          ).toBe(true)
        })
        const delCall = cloudCalls.find(
          (c) => c.fnName === 'deleteSharedConversation' && c.data?.docId === docId
        )
        expect(delCall).toBeDefined()
        expect(delCall.data.docId).toBe(docId)
        expect(delCall.data.deleteShareDoc).toBe(true)
        expect(delCall.data.signature).toBeTruthy()
        expect(
          await CryptoKeys.verifySignature(
            delCall.data.participantPublicKey,
            delCall.data.signature,
            SIGNING_CONTRACTS.deleteSharedConversation(docId, true, delCall.data.timestamp)
          )
        ).toBe(true)
      } finally {
        localFirst.callCloudFunction = origCallCloudFn
      }

      // Offline conversation deletes queue cleanly and flush when back online
      const origOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
      try {
        const offlineRes = await localFirst.SyncTargets.Firestore.requestSharedConversationDeletion(
          'doc_offline_cleanup_1',
          { deleteShareDoc: true }
        )
        expect(offlineRes.queuedOffline).toBe(true)
        expect(localFirst.SyncTargets.Firestore.getOfflineChatDeleteOutbox().length).toBe(1)
      } finally {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: origOnLine })
      }
      const flushedCalls = []
      const origCallOfflineFlush = localFirst.callCloudFunction
      localFirst.callCloudFunction = async (fnName, data) => {
        flushedCalls.push({ fnName, data })
        return { success: true, serverDeleted: true }
      }
      try {
        const flushRes = await localFirst.flushOfflineQueues()
        expect(flushRes.chatDeletesFlushed).toBe(1)
        expect(localFirst.SyncTargets.Firestore.getOfflineChatDeleteOutbox().length).toBe(0)
        expect(flushedCalls.some((c) => c.data?.docId === 'doc_offline_cleanup_1')).toBe(true)
      } finally {
        localFirst.callCloudFunction = origCallOfflineFlush
      }

      // Switch to guest/other device key so messages appear from a different participant
      resetTestEnv()
      const origKp = CryptoKeys.getOrCreateUserKeyPair
      let peerKeyPair = null
      CryptoKeys.getOrCreateUserKeyPair = async () => {
        if (!peerKeyPair) {
          peerKeyPair = await window.crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign', 'verify']
          )
        }
        const spki = await window.crypto.subtle.exportKey('spki', peerKeyPair.publicKey)
        const pkB64 = btoa(String.fromCharCode(...new Uint8Array(spki)))
        localFirst.CLIENT_ID = pkB64
        return { privateKey: peerKeyPair.privateKey, publicKey: peerKeyPair.publicKey, publicKeyBase64: pkB64 }
      }
      localFirst.SyncTargets.Firestore.init = async function () {
        this.db = makeMockDb()
        return this.db
      }
      localFirst.SyncTargets.Firestore.db = makeMockDb()

      try {
        await localFirst.joinDirectChatFromParams({
          docId,
          password,
          topic: 'Frame Sizing Question',
          shopName: 'Hackney Cycles',
          creatorName: 'Alice Owner'
        })
        const peerWrap = document.createElement('div')
        document.body.appendChild(peerWrap)
        const cleanupPeer = renderChatView(peerWrap, {})
        try {
          await new Promise((r) => setTimeout(r, 60))
          const endedBanner = peerWrap.querySelector('[data-testid="conversation-ended-banner"]')
          expect(endedBanner).not.toBeNull()
          expect(endedBanner.textContent).toContain('Alice Owner ended this conversation')
          expect(peerWrap.querySelector('[data-testid="chat-conv-ended-badge"]')).not.toBeNull()
          expect(peerWrap.querySelector('[data-testid="chat-page-msg-input"]').disabled).toBe(true)
          expect(peerWrap.querySelector('[data-testid="btn-send-chat-page"]').disabled).toBe(true)

          // Same ended indicator and disabled composer render inside JobView when a shared job chat ends
          await localFirst.saveJob({
            id: 'job_peer_ended',
            name: 'Surly Disc Trucker',
            status: 'ToDo',
            conversationEnded: {
              endedAt: Date.now(),
              endedByName: 'Alice Owner'
            }
          })
          const jobWrap = document.createElement('div')
          document.body.appendChild(jobWrap)
          const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_peer_ended' })
          try {
            const jobEndedBanner = jobWrap.querySelector('[data-testid="conversation-ended-banner"]')
            expect(jobEndedBanner).not.toBeNull()
            expect(jobEndedBanner.textContent).toContain('Alice Owner ended this conversation')
            expect(jobWrap.querySelector('#chat-msg-input').disabled).toBe(true)
            expect(jobWrap.querySelector('#btn-send-chat').disabled).toBe(true)
          } finally {
            cleanupJob()
            jobWrap.remove()
          }

          // Clicking Remove dismisses the ended conversation locally
          peerWrap.querySelector('[data-testid="btn-remove-ended-conv"]').click()
          expect(localFirst.state.directChats.length).toBe(0)
        } finally {
          cleanupPeer()
          peerWrap.remove()
        }
      } finally {
        CryptoKeys.getOrCreateUserKeyPair = origKp
      }
    } finally {
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('records, AES-GCM encrypts, ECDSA signs, syncs, and safely plays voice notes in ChatView and JobView', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    const { conversation: shopDirect } = await localFirst.createDirectChat({
      title: 'Suspension Squeak Chat'
    })
    const docId = shopDirect.sharing.docId
    const password = shopDirect.sharing.password

    // Reject unsafe non-audio URIs and oversized voice payloads
    expect(normalizeVoiceNote({ dataUrl: 'javascript:alert(1)', durationSec: 3 })).toBeNull()
    expect(normalizeVoiceNote({ dataUrl: 'https://evil.test/audio.mp3', durationSec: 3 })).toBeNull()
    expect(
      normalizeVoiceNote({
        dataUrl: 'data:audio/webm;base64,' + 'A'.repeat(MAX_VOICE_NOTE_DATA_URL_CHARS + 10),
        durationSec: 120
      })
    ).toBeNull()
    const oversizedErr = await localFirst.SyncTargets.Firestore.sendSharedHabitMessage(
      docId,
      '',
      'Alice Owner',
      password,
      'msg_too_big',
      {
        voiceNote: {
          dataUrl: 'data:audio/webm;base64,' + 'A'.repeat(MAX_VOICE_NOTE_DATA_URL_CHARS + 50),
          durationSec: 120
        }
      }
    ).catch((e) => e)
    expect(oversizedErr).toBeInstanceOf(Error)

    // Mock Firestore /job_chats/{docId}/messages to verify wire ciphertext is ENC:... & peer decrypts audio
    const storedEnvelopes = []
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    const mockDb = {
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: false, data: () => ({}) }),
          collection: () => ({
            doc: (msgId) => ({
              set: async (data) => {
                storedEnvelopes.push({ msgId, ...data })
              }
            })
          })
        })
      })
    }
    localFirst.SyncTargets.Firestore.init = async function () {
      this.db = mockDb
      return mockDb
    }
    localFirst.SyncTargets.Firestore.db = mockDb

    // Mock MediaRecorder + navigator.mediaDevices.getUserMedia
    const origMediaDevices = navigator.mediaDevices
    const origMediaRecorder = window.MediaRecorder
    let stoppedTrackCount = 0
    class FakeMediaRecorder {
      constructor(stream, opts = {}) {
        this.stream = stream
        this.mimeType = opts.mimeType || 'audio/webm'
        this.state = 'inactive'
        this.ondataavailable = null
        this.onstop = null
      }
      start() {
        this.state = 'recording'
      }
      stop() {
        this.state = 'inactive'
        const sampleBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4])
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob([sampleBytes], { type: this.mimeType }) })
        }
        if (this.onstop) this.onstop()
      }
    }
    FakeMediaRecorder.isTypeSupported = (m) => m === 'audio/webm;codecs=opus' || m === 'audio/webm'
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => ({
          getTracks: () => [{ stop: () => { stoppedTrackCount += 1 } }]
        })
      }
    })
    window.MediaRecorder = FakeMediaRecorder

    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const recBtn = chatWrap.querySelector('[data-testid="btn-record-voice-note"]')
      expect(recBtn).not.toBeNull()
      recBtn.click()
      await new Promise((r) => setTimeout(r, 20))
      expect(
        chatWrap.querySelector('[data-testid="btn-record-voice-note"]').getAttribute('data-recording')
      ).toBe('true')
      expect(chatWrap.querySelector('[data-testid="btn-cancel-voice-note"]')).not.toBeNull()

      // Stop & send encrypted voice note
      chatWrap.querySelector('[data-testid="btn-record-voice-note"]').click()
      await vi.waitFor(
        () => {
          expect(storedEnvelopes.length).toBe(1)
        },
        { timeout: 5000 }
      )

      expect(stoppedTrackCount).toBe(1)
      const audioPlayer = chatWrap.querySelector('[data-testid="chat-voice-note-player"]')
      expect(audioPlayer).not.toBeNull()
      expect(audioPlayer.getAttribute('src')).toMatch(/^data:audio\/webm/i)

      // Wire envelope must be zero-knowledge ENC:... (no plaintext data:audio) and ECDSA-verified
      expect(storedEnvelopes.length).toBe(1)
      const wire = storedEnvelopes[0]
      expect(wire.ciphertext.startsWith('ENC:')).toBe(true)
      expect(wire.ciphertext).not.toContain('data:audio')
      const sigOk = await CryptoKeys.verifySignature(
        wire.writerPublicKey,
        wire.signature,
        `${docId}:${wire.msgId}:${wire.ciphertext}`
      )
      expect(sigOk).toBe(true)

      const decrypted = await CryptoKeys.decryptChatMessage(wire.ciphertext, password)
      expect(decrypted.voiceNote?.dataUrl).toMatch(/^data:audio\/webm/i)
      expect(decrypted.voiceNote?.durationSec).toBeGreaterThanOrEqual(1)

      // JobView also supports voice note recording and encrypted playback
      await localFirst.saveJob({
        id: 'job_voice_1',
        name: 'Brompton P Line',
        status: 'ToDo',
        chat: shopDirect.chat
      })
      const jobWrap = document.createElement('div')
      document.body.appendChild(jobWrap)
      const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_voice_1' })
      try {
        expect(jobWrap.querySelector('[data-testid="chat-voice-note-player"]')).not.toBeNull()
        expect(jobWrap.querySelector('[data-testid="btn-record-voice-note"]')).not.toBeNull()
      } finally {
        cleanupJob()
        jobWrap.remove()
      }
    } finally {
      cleanupChat()
      chatWrap.remove()
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices
      })
      window.MediaRecorder = origMediaRecorder
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('normalizes browser audio MIME params, keeps playing audio alive across live updates, and avoids ChatView subscribe crashes', async () => {
    expect(canonicalizeAudioMime('audio/mp4; codecs="mp4a.40.2"')).toBe(
      'audio/mp4;codecs=mp4a.40.2'
    )
    expect(canonicalizeAudioMime('audio/webm; codecs=opus')).toBe('audio/webm;codecs=opus')

    const safariNote = normalizeVoiceNote({
      dataUrl: 'data:audio/mp4; codecs="mp4a.40.2";base64, AAAA BBBB == ',
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      durationSec: 4
    })
    expect(safariNote).not.toBeNull()
    expect(safariNote.dataUrl).toBe('data:audio/mp4;codecs=mp4a.40.2;base64,AAAABBBB==')
    expect(safariNote.mimeType).toBe('audio/mp4;codecs=mp4a.40.2')

    const listEl = document.createElement('div')
    document.body.appendChild(listEl)
    const initialMsgs = [
      {
        msgId: 'msg_audio_1',
        senderName: 'Cyclist',
        senderRole: 'customer',
        timestamp: 1000,
        voiceNote: safariNote
      }
    ]
    renderChatMessagesToContainer(listEl, initialMsgs, { role: 'shop' })
    const liveAudioEl = listEl.querySelector('[data-testid="chat-voice-note-player"]')
    const playBtn = listEl.querySelector('[data-testid="btn-play-voice-note"]')
    const readoutEl = listEl.querySelector('[data-testid="chat-voice-time-readout"]')
    expect(liveAudioEl).not.toBeNull()
    expect(playBtn).not.toBeNull()
    expect(readoutEl?.textContent).toBe('0:00 / 0:04')

    let playCalled = 0
    liveAudioEl.play = () => {
      playCalled += 1
      return Promise.resolve()
    }
    playBtn.click()
    expect(playCalled).toBe(1)

    // Simulate active playback in JSDOM
    Object.defineProperty(liveAudioEl, 'paused', { configurable: true, get: () => false })
    Object.defineProperty(liveAudioEl, 'ended', { configurable: true, get: () => false })

    // Adding a second message incrementally must NOT replace the playing <audio> element
    renderChatMessagesToContainer(
      listEl,
      [
        ...initialMsgs,
        {
          msgId: 'msg_text_2',
          senderName: 'Shop',
          senderRole: 'shop',
          timestamp: 2000,
          text: 'Got it!'
        }
      ],
      { role: 'shop' }
    )
    expect(listEl.querySelectorAll('.chat-msg-item')).toHaveLength(2)
    expect(listEl.querySelector('[data-testid="chat-voice-note-player"]')).toBe(liveAudioEl)

    // createBackgroundRenderGuard defers full re-renders while audio is playing, then runs on pause
    let bgRenders = 0
    const guard = createBackgroundRenderGuard(listEl, () => {
      bgRenders += 1
    })
    expect(guard.schedule()).toBe(false)
    expect(bgRenders).toBe(0)
    Object.defineProperty(liveAudioEl, 'paused', { configurable: true, get: () => true })
    liveAudioEl.dispatchEvent(new Event('pause'))
    await new Promise((r) => setTimeout(r, 15))
    expect(bgRenders).toBe(1)
    guard.destroy()

    // Fallback error box shows after exhausting stage 0 -> 1 -> 2
    liveAudioEl.dispatchEvent(new Event('error'))
    liveAudioEl.dispatchEvent(new Event('error'))
    liveAudioEl.dispatchEvent(new Event('error'))
    const errBox = listEl.querySelector('[data-testid="chat-voice-error"]')
    expect(errBox.hidden).toBe(false)
    expect(errBox.textContent).toContain('Unable to play')

    // ChatView bgRenderGuard handles localFirst.saveState() subscribe events cleanly
    localFirst.setRole('shop', { displayName: 'Bike Shop' })
    await localFirst.saveJob({
      id: 'job_voice_sub',
      name: 'Chain Check',
      status: 'ToDo',
      chat: {
        msg_1: {
          txt: 'Voice note (0:04)',
          voiceNote: safariNote,
          senderName: 'Cyclist',
          senderRole: 'customer',
          timestamp: 1000
        }
      }
    })
    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      localFirst.saveState(true)
      expect(() => localFirst.saveState(true)).not.toThrow()
      expect(chatWrap.querySelector('[data-testid="chat-voice-note-player"]')).not.toBeNull()
    } finally {
      cleanupChat()
      chatWrap.remove()
      listEl.remove()
    }
  })

  it('lets customers start an ECDH-sealed E2EE chat directly with bike shops listed on the map', async () => {
    // 1. Bike Shop publishes a signed public bundle with map location, menu item, and booking key
    const bookingKp = await CryptoKeys.getOrCreateBookingKeyPair()
    localFirst.setRole('shop', {
      displayName: 'Canal Cycles',
      shopName: 'Canal Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00',
      bookingEncryptionPublicKey: bookingKp.publicKeyBase64,
      bookingEncryptionPrivateKeyJwk: bookingKp.privateKeyJwk
    })
    const shopId = localFirst.getActiveShopId()
    await localFirst.savePart({
      id: 'part_map_1',
      title: 'Bronze Service',
      type: 'Labour',
      labourPrice: 55,
      customerSelectable: true
    })
    const bundle = await localFirst.buildPublicShopShareBundle()
    expect(bundle.bookingEncryptionPublicKey).toBe(bookingKp.publicKeyBase64)
    expect(localFirst.isShopEligibleForPublicMap(bundle)).toBe(true)

    // 2. Switch to Customer context with mocked Firestore shared_jobs + shop_bookings inbox
    resetTestEnv()
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    const sharedDocs = new Map()
    const inboxDocs = []

    const fakeDb = {
      collection: (colName) => ({
        doc: (id) => ({
          id,
          get: async () => ({
            exists: colName === COLLECTIONS.SHARED_JOBS ? sharedDocs.has(id) : false,
            data: () => (colName === COLLECTIONS.SHARED_JOBS ? sharedDocs.get(id) : undefined)
          }),
          set: async (data) => {
            if (colName === COLLECTIONS.SHARED_JOBS) sharedDocs.set(id, data)
          },
          collection: () => ({
            doc: (subId) => ({
              set: async (subData) => {
                inboxDocs.push({ shopId: id, requestId: subId, data: subData })
              },
              update: async () => {}
            })
          })
        })
      })
    }
    localFirst.SyncTargets.Firestore.init = async () => fakeDb
    localFirst.SyncTargets.Firestore.db = fakeDb
    localFirst.setRole('customer', { displayName: 'Robin Rider' })

    const homeWrap = document.createElement('div')
    document.body.appendChild(homeWrap)
    const navigatedRoutes = []
    const fakeApp = {
      getPublicShops: (cb) => {
        cb([bundle])
        return () => {}
      },
      router: {
        push: (url) => navigatedRoutes.push(url)
      }
    }

    try {
      renderHomeView(homeWrap, fakeApp)
      homeWrap.querySelector('[data-testid="btn-toggle-shop-map"]').click()
      const mapChatBtn = homeWrap.querySelector(`[data-testid="btn-map-chat-${shopId}"]`)
      expect(mapChatBtn).not.toBeNull()
      mapChatBtn.click()
      await vi.waitFor(() => {
        expect(navigatedRoutes.some((u) => u.startsWith('/chat/'))).toBe(true)
      })

      // Redirected to /chat/<docId> and created a direct chat with the shop pre-authorized
      expect(localFirst.state.directChats.length).toBe(1)
      const custChat = localFirst.state.directChats[0]
      expect(custChat.shopId).toBe(shopId)
      expect(inboxDocs.length).toBe(1)

      const sealedInbox = inboxDocs[0].data
      expect(sealedInbox.ciphertext.startsWith('ENC:')).toBe(true)
      expect(sealedInbox.ciphertext).not.toContain(custChat.sharing.password)
      expect(sealedInbox.ciphertext).not.toContain(custChat.sharing.docId)

      // Calling startDirectChatWithShop again reuses the open thread cleanly
      const reusedRes = await localFirst.startDirectChatWithShop(bundle)
      expect(reusedRes.reused).toBe(true)
      expect(reusedRes.conversation.id).toBe(custChat.id)

      // Selected Shop Footer also offers Chat alongside Book Job
      await localFirst.applyPublicShopBundleForCustomer(bundle)
      const footerEl = document.createElement('footer')
      renderSelectedShopFooter(footerEl, localFirst, { app: fakeApp, pathname: '/' })
      expect(footerEl.querySelector('[data-testid="footer-chat-shop"]')).not.toBeNull()

      // ChatView shows mapped shop picker for cyclists
      const chatWrap = document.createElement('div')
      document.body.appendChild(chatWrap)
      const cleanupChat = renderChatView(chatWrap, fakeApp)
      expect(chatWrap.querySelector('[data-testid="chat-map-shop-select"]').value).toBe(shopId)
      cleanupChat()
      chatWrap.remove()

      // 3. Bike Shop receives the sealed direct_chat inbox request without creating a fake job
      resetTestEnv()
      localFirst.SyncTargets.Firestore.init = async () => fakeDb
      localFirst.SyncTargets.Firestore.db = fakeDb
      localFirst.SyncTargets.Firestore._processedBookingReqIds = new Set()
      localFirst.setRole('shop', {
        displayName: 'Canal Cycles',
        shopName: 'Canal Cycles',
        bookingEncryptionPublicKey: bookingKp.publicKeyBase64,
        bookingEncryptionPrivateKeyJwk: bookingKp.privateKeyJwk
      })
      const privKey = (
        await CryptoKeys.importBookingKeyPair({
          privateKeyJwk: bookingKp.privateKeyJwk,
          publicKeySpki: bookingKp.publicKeyBase64
        })
      ).privateKey

      const inboxRes = await localFirst.SyncTargets.Firestore._processIncomingBookingRequest(
        shopId,
        inboxDocs[0].requestId,
        sealedInbox,
        privKey
      )
      expect(inboxRes.imported).toBe(true)
      expect(inboxRes.directChatId).toBe(custChat.id)
      expect(localFirst.state.jobs.length).toBe(0)
      expect(localFirst.state.directChats.length).toBe(1)
      expect(localFirst.state.directChats[0].shopId).toBe(shopId)
      expect(localFirst.state.directChats[0].sharing.password).toBe(custChat.sharing.password)
    } finally {
      homeWrap.remove()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('shows a conditional green-outlined Markdown preview bubble under chat input only when Markdown is used', async () => {
    expect(hasMarkdownFormatting('Plain text with spaces   ')).toBe(false)
    expect(hasMarkdownFormatting('Needs **brake pads** & `cable`')).toBe(true)
    expect(hasMarkdownFormatting('- Check true\n- Adjust limit screw')).toBe(true)

    localFirst.setRole('shop', { displayName: 'Mechanic Sam' })
    await localFirst.saveJob({
      id: 'job_md_preview',
      name: 'Canyon Grail',
      status: 'ToDo',
      chat: {
        msg_init: {
          txt: 'Initial check started',
          senderName: 'Mechanic Sam',
          senderRole: 'shop',
          timestamp: 1000
        }
      }
    })

    // 1. JobView draft Markdown preview bubble
    const jobWrap = document.createElement('div')
    document.body.appendChild(jobWrap)
    const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_md_preview' })
    try {
      const inp = jobWrap.querySelector('#chat-msg-input')
      const jobChatList = jobWrap.querySelector('#job-chat-messages')
      const preview = jobChatList.querySelector('[data-testid="chat-markdown-preview"]')
      expect(inp).not.toBeNull()
      expect(preview).not.toBeNull()
      expect(preview.classList.contains('chat-markdown-preview-bubble')).toBe(true)
      expect(preview.hidden).toBe(true)
      expect(jobChatList.querySelectorAll('.chat-msg-item')).toHaveLength(1)

      // Plain text keeps preview hidden
      inp.value = 'Ready around 4pm'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(true)

      // Typing Markdown reveals sanitized preview bubble inside the chat messages window
      inp.value = 'Fitted **new chain** & `11-34 cassette` <script>alert(1)</script>'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(false)
      expect(jobChatList.querySelectorAll('.chat-msg-item')).toHaveLength(1)
      const bodyHtml = jobWrap.querySelector('[data-testid="chat-markdown-preview-body"]').innerHTML
      expect(bodyHtml).toContain('<strong>new chain</strong>')
      expect(bodyHtml).toContain('<code>11-34 cassette</code>')
      expect(bodyHtml).not.toContain('<script>')

      // Sending clears draft, hides preview, and renders formatted Markdown in chat history
      jobWrap.querySelector('#btn-send-chat').click()
      expect(jobWrap.querySelector('[data-testid="chat-markdown-preview"]').hidden).toBe(true)
      const chatHtml = jobWrap.querySelector('#job-chat-messages').innerHTML
      expect(chatHtml).toContain('<strong>new chain</strong>')
      expect(chatHtml).toContain('<code>11-34 cassette</code>')
    } finally {
      cleanupJob()
      jobWrap.remove()
    }

    // 2. ChatView draft Markdown preview bubble inside #chat-page-messages
    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const inp = chatWrap.querySelector('[data-testid="chat-page-msg-input"]')
      const chatPageList = chatWrap.querySelector('#chat-page-messages')
      const preview = chatPageList.querySelector('[data-testid="chat-markdown-preview"]')
      expect(preview).not.toBeNull()
      expect(preview.hidden).toBe(true)

      inp.value = '- Rear *hub* serviced'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(false)
      expect(chatWrap.querySelector('[data-testid="chat-markdown-preview-body"]').innerHTML).toContain(
        '<li>Rear <em>hub</em> serviced</li>'
      )

      // Reverting to plain text hides preview again
      inp.value = 'Rear hub serviced'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(true)
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('keeps a separate composer draft per chat and persists it', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_draft_1',
      name: 'Draft Bike One',
      status: 'ToDo',
      customer: { name: 'Clara Bell' }
    })
    await localFirst.saveJob({
      id: 'job_draft_2',
      name: 'Draft Bike Two',
      status: 'ToDo',
      customer: { name: 'Sam Hill' }
    })
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_draft_1'),
      'First thread message',
      { msgId: 'msg_draft_1' }
    )
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_draft_2'),
      'Second thread message',
      { msgId: 'msg_draft_2' }
    )

    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const getConvBtn = (id) =>
        Array.from(chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')).find(
          (el) => el.getAttribute('data-conv-id') === id
        )
      const getInput = () => chatWrap.querySelector('[data-testid="chat-page-msg-input"]')

      getConvBtn('job_draft_1').click()
      getInput().value = 'Draft for bike one'
      getInput().dispatchEvent(new Event('input'))

      getConvBtn('job_draft_2').click()
      expect(getInput().value).toBe('')

      getInput().value = 'Draft for bike two'
      getInput().dispatchEvent(new Event('input'))

      getConvBtn('job_draft_1').click()
      expect(getInput().value).toBe('Draft for bike one')
      getConvBtn('job_draft_2').click()
      expect(getInput().value).toBe('Draft for bike two')

      const conversations = localFirst.getChatConversations()
      expect(conversations.find((c) => c.id === 'job_draft_1').draft).toBe('Draft for bike one')
      expect(conversations.find((c) => c.id === 'job_draft_2').draft).toBe('Draft for bike two')

      // Drafts live in the persisted local chat data...
      localFirst.saveState(true)
      const persisted = JSON.parse(localStorage.getItem(STORAGE_KEYS.STATE))
      expect(persisted.jobs.find((j) => j.id === 'job_draft_1').chatDraft).toBe(
        'Draft for bike one'
      )
      expect(persisted.jobs.find((j) => j.id === 'job_draft_2').chatDraft).toBe(
        'Draft for bike two'
      )

      // ...and survive reloading that payload into state.
      localFirst.applyPayloadToState(persisted)
      getConvBtn('job_draft_2').click()
      getConvBtn('job_draft_1').click()
      expect(getInput().value).toBe('Draft for bike one')

      // Sending only clears the active chat's draft.
      chatWrap.querySelector('[data-testid="btn-send-chat-page"]').click()
      expect(
        localFirst.getConversationDraft(localFirst.state.jobs.find((j) => j.id === 'job_draft_1'))
      ).toBe('')
      expect(
        localFirst.getConversationDraft(localFirst.state.jobs.find((j) => j.id === 'job_draft_2'))
      ).toBe('Draft for bike two')

      // Direct chats keep their own draft in the same local chat data.
      const { conversation: directConversation } = await localFirst.createDirectChat({
        title: 'Direct Draft Chat',
        shopName: 'Hackney Cycles'
      })
      localFirst.setConversationDraft(directConversation, 'Direct draft text')
      localFirst.saveState(true)
      const directPersisted = JSON.parse(localStorage.getItem(STORAGE_KEYS.STATE))
      expect(
        directPersisted.directChats.find((dc) => dc.id === directConversation.id).chatDraft
      ).toBe('Direct draft text')
      expect(
        localFirst.getChatConversations().find((c) => c.id === directConversation.id).draft
      ).toBe('Direct draft text')
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('restores job detail chat drafts and keeps them out of shared job payloads', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_ui_draft',
      name: 'Detail Draft Bike',
      status: 'ToDo',
      customer: { name: 'Casey Rider' }
    })
    const job = localFirst.state.jobs.find((j) => j.id === 'job_ui_draft')
    localFirst.setConversationDraft(job, 'Saved detail draft')

    const jobWrap = document.createElement('div')
    document.body.appendChild(jobWrap)
    const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_ui_draft' })
    try {
      const input = jobWrap.querySelector('#chat-msg-input')
      expect(input.value).toBe('Saved detail draft')

      input.value = 'Updated detail draft'
      input.dispatchEvent(new Event('input'))
      expect(
        localFirst.getConversationDraft(localFirst.state.jobs.find((j) => j.id === 'job_ui_draft'))
      ).toBe('Updated detail draft')

      // Unsent drafts must never be uploaded to the shared customer job.
      const sharedPayload = localFirst.getPerHabitPayload(
        localFirst.state.jobs.find((j) => j.id === 'job_ui_draft')
      )
      expect(sharedPayload.chatDraft).toBeUndefined()
      expect(JSON.stringify(sharedPayload)).not.toContain('Updated detail draft')
    } finally {
      cleanupJob()
      jobWrap.remove()
    }

    // Re-opening the job restores the saved draft.
    const reopenedWrap = document.createElement('div')
    document.body.appendChild(reopenedWrap)
    const cleanupReopened = renderJobView(reopenedWrap, {}, { id: 'job_ui_draft' })
    try {
      expect(reopenedWrap.querySelector('#chat-msg-input').value).toBe('Updated detail draft')
    } finally {
      cleanupReopened()
      reopenedWrap.remove()
    }
  })
})
