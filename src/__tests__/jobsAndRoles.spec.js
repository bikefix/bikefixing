// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, {
  getStatus,
  STORAGE_KEYS,
  COLLECTIONS,
  SIGNING_CONTRACTS
} from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderHomeView } from '../views/HomeView.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderRoleOnboarding } from '../views/RoleOnboarding.js'
import { matchRoute } from '../router/index.js'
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

  it('prompts first-time visitors on /jobs to choose Bike Shop or Customer', () => {
    const container = document.createElement('div')
    expect(localFirst.hasRole()).toBe(false)

    renderJobsView(container, {})

    const onboarding = container.querySelector('[data-testid="role-onboarding"]')
    expect(onboarding).not.toBeNull()
    expect(onboarding.textContent).toContain('Bike Shop')
    expect(onboarding.textContent).toContain('Customer')

    // Choose "I'm a Bike Shop" -> shows Bike Shop Owner setup step before proceeding
    const nameInput = container.querySelector('#onboarding-display-name')
    nameInput.value = 'Camden Bikefix'
    container.querySelector('#btn-choose-shop').click()

    expect(localFirst.hasRole()).toBe(false)
    const shopSetup = container.querySelector('[data-testid="shop-owner-setup"]')
    expect(shopSetup).not.toBeNull()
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
    const roleBadgeBtn = container.querySelector('[data-testid="active-role-badge"]')
    expect(roleBadgeBtn.tagName).toBe('BUTTON')
    expect(roleBadgeBtn.id).toBe('btn-switch-role')
    expect(roleBadgeBtn.textContent).toContain('Bike Shop Owner')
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

    renderJobsView(container, {})

    // Open New Job form
    container.querySelector('[data-testid="btn-new-job"]').click()
    expect(container.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()

    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#new-customer-name').value = 'Sarah'
    container.querySelector('#new-service-title').value = 'Full Service'
    container.querySelector('#new-service-price').value = '85'
    container.querySelector('#new-job-notes').value = 'Replace rear brake cable'

    container.querySelector('[data-testid="btn-save-new-job"]').click()

    expect(localFirst.state.habits.length).toBe(1)
    const job = localFirst.state.habits[0]
    expect(job.name).toBe('Brompton C Line')
    expect(job.customer.name).toBe('Sarah')
    expect(job.services[0].price).toBe(85)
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

  it('enforces role-specific job visibility: Shop Owner sees all jobs, Mechanic only sees ToDo list, Customer only sees their jobs without shop filter lists', async () => {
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

    // 1. Bike Shop Owner sees all 3 jobs and the shop filter bar
    const shopContainer = document.createElement('div')
    renderJobsView(shopContainer, {})
    expect(shopContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(shopContainer.querySelectorAll('.job-card').length).toBe(3)

    // 2. Mechanic ONLY sees the To-Do list (job_todo_1) and no full shop filter tabs
    localFirst.setRole('mechanic', { displayName: 'Dave Mechanic' })
    const mechContainer = document.createElement('div')
    renderJobsView(mechContainer, {})
    expect(mechContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(mechContainer.querySelector('[data-testid="mechanic-todo-banner"]')).not.toBeNull()
    const mechCards = mechContainer.querySelectorAll('.job-card')
    expect(mechCards.length).toBe(1)
    expect(mechCards[0].textContent).toContain('Specialized Sirrus (ToDo)')

    // 3. Customer does NOT see shop filter lists or other shop jobs — only their own job
    localFirst.setRole('customer', { displayName: 'Alex' })
    // Clear bikes created while in shop mode so customer only owns their job
    localFirst.state.bikes = []
    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {})
    expect(custContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="mechanic-todo-banner"]')).toBeNull()
    const custCards = custContainer.querySelectorAll('.job-card')
    expect(custCards.length).toBe(1)
    expect(custCards[0].textContent).toContain('Alex Brompton')
  })

  it('supports Receptionist mode focusing on bikes currently in the shop, prioritizing finished (Ready) bikes and providing front-desk handover', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })

    // Create 5 jobs across various states (including Collected and filed which have left the shop)
    await localFirst.saveJob({
      id: 'job_rec_todo',
      name: 'Trek Domane (In Workshop)',
      status: 'ToDo',
      customer: { name: 'Ben', phone: '07700111222' },
      phone: '07700111222',
      services: [{ title: 'Gear Tune', price: 35, num: 1 }]
    })
    await localFirst.saveJob({
      id: 'job_rec_awaiting_parts',
      name: 'Specialized Allez (Waiting Parts)',
      status: 'AwaitingParts',
      customer: { name: 'Chloe', phone: '07700333444' },
      phone: '07700333444',
      services: [{ title: 'Derailleur Hanger', price: 28, num: 1 }]
    })
    await localFirst.saveJob({
      id: 'job_rec_ready',
      name: 'Brompton C Line (Finished)',
      status: 'Ready',
      customer: { name: 'Alice Smith', phone: '07700999888' },
      phone: '07700999888',
      services: [{ title: 'Full Annual Service', price: 85, num: 1 }]
    })
    await localFirst.saveJob({
      id: 'job_rec_collected',
      name: 'Giant Escape (Already Collected)',
      status: 'Collected',
      customer: { name: 'Dan', phone: '07700555666' }
    })
    await localFirst.saveJob({
      id: 'job_rec_filed',
      name: 'Raleigh Classic (Archived)',
      status: 'filed',
      customer: { name: 'Eve', phone: '07700777888' }
    })

    // Switch to Receptionist mode
    localFirst.setRole('receptionist', { displayName: 'Sam Reception' })
    expect(localFirst.state.role).toBe('receptionist')

    // 1. Verify getVisibleJobsForRole('receptionist') only returns bikes STILL IN THE SHOP
    //    (excludes 'Collected' and 'filed') and orders finished 'Ready' bikes first
    const visibleToReceptionist = localFirst.getVisibleJobsForRole()
    expect(visibleToReceptionist.length).toBe(3)
    expect(visibleToReceptionist.map((j) => j.id)).toEqual([
      'job_rec_ready',
      'job_rec_awaiting_parts',
      'job_rec_todo'
    ])

    const summary = localFirst.getReceptionistInShopSummary()
    expect(summary.totalInShop).toBe(3)
    expect(summary.Ready).toBe(1)
    expect(summary.AwaitingParts).toBe(1)
    expect(summary.ToDo).toBe(1)

    // 2. Render /jobs in Receptionist mode and verify front-desk summary counts & cards
    const container = document.createElement('div')
    renderJobsView(container, {})

    expect(container.querySelector('[data-testid="active-role-badge"]').textContent).toContain(
      'Receptionist (Sam Reception)'
    )
    expect(container.querySelector('[data-testid="receptionist-inshop-panel"]')).not.toBeNull()
    expect(
      container.querySelector('[data-testid="receptionist-total-inshop"]').textContent
    ).toBe('3')
    expect(
      container.querySelector('[data-testid="receptionist-ready-count"]').textContent
    ).toBe('1')

    const renderedCards = container.querySelectorAll('.job-card')
    expect(renderedCards.length).toBe(3)
    // First card is the finished Ready Brompton with customer name, phone, and handover button
    expect(renderedCards[0].textContent).toContain('Brompton C Line (Finished)')
    expect(renderedCards[0].textContent).toContain('Ready')
    expect(renderedCards[0].textContent).toContain('Alice Smith')
    expect(renderedCards[0].textContent).toContain('07700999888')

    // 3. Receptionist clicks "Hand Over & Mark Collected" when Alice picks up her finished bike
    const handoverBtn = container.querySelector('[data-testid="btn-mark-collected-job_rec_ready"]')
    expect(handoverBtn).not.toBeNull()
    handoverBtn.click()

    // Bike is now marked Collected and no longer appears in the "Bikes Currently in Shop" list
    const updatedJob = localFirst.state.habits.find((j) => j.id === 'job_rec_ready')
    expect(getStatus(updatedJob)).toBe('Collected')
    expect(localFirst.getVisibleJobsForRole().length).toBe(2)
    expect(
      container.querySelector('[data-testid="receptionist-total-inshop"]').textContent
    ).toBe('2')
    expect(
      container.querySelector('[data-testid="receptionist-ready-count"]').textContent
    ).toBe('0')
  })

  it('stores phone number on a bicycle, links it to the job when completed, and puts customer name & phone at top for receptionist Add Job', () => {
    localFirst.setRole('receptionist', { displayName: 'Sam Reception' })
    const container = document.createElement('div')
    renderJobsView(container, {})

    // 1. Open Add Bike form and save a bike with a phone number
    container.querySelector('#btn-toggle-add-bike').click()
    container.querySelector('#bike-form-make').value = 'Brompton'
    container.querySelector('#bike-form-model').value = 'P Line'
    container.querySelector('#bike-form-owner').value = 'Taylor Swift'
    container.querySelector('#bike-form-phone').value = '+44 7700 900456'
    container.querySelector('#btn-save-bike').click()

    const savedBike = localFirst.state.bikes.find((b) => b.make === 'Brompton' && b.model === 'P Line')
    expect(savedBike).toBeDefined()
    expect(savedBike.phone).toBe('+44 7700 900456')
    expect(savedBike.customer.phone).toBe('+44 7700 900456')

    // Saved bike card shows the phone number
    const bikesPanel = container.querySelector('[data-testid="bikes-list-section"]')
    expect(bikesPanel.textContent).toContain('+44 7700 900456')

    // 2. Open Add Job form in receptionist mode and verify Customer Name & Phone are the top fields
    container.querySelector('#btn-toggle-create').click()
    const createPanel = container.querySelector('[data-testid="create-job-panel"]')
    const topFields = createPanel.querySelector('[data-testid="receptionist-top-customer-fields"]')
    expect(topFields).not.toBeNull()
    const inputs = Array.from(createPanel.querySelectorAll('input, select'))
    const nameIdx = inputs.findIndex((el) => el.id === 'new-customer-name')
    const phoneIdx = inputs.findIndex((el) => el.id === 'new-customer-phone')
    const makeIdx = inputs.findIndex((el) => el.id === 'new-bike-make')
    expect(nameIdx).toBeGreaterThanOrEqual(0)
    expect(phoneIdx).toBeGreaterThan(nameIdx)
    expect(phoneIdx).toBeLessThan(makeIdx)

    // 3. Create a job linked to that bike WITHOUT a phone number on the job itself
    localFirst.saveHabit({
      id: 'job_link_phone_1',
      bike: savedBike.id,
      theBike: { id: savedBike.id, make: 'Brompton', model: 'P Line', color: savedBike.color },
      customer: { name: 'Taylor Swift', phone: '', email: '' },
      phone: '',
      status: 'Booked',
      Booked: 'hash_booked',
      services: [{ id: 's1', title: 'Gear Tune', price: 30 }]
    })
    // Also clear phone directly on job to test completion-time linking explicitly
    const job = localFirst.state.habits.find((j) => j.id === 'job_link_phone_1')
    expect(job).toBeDefined()
    job.phone = ''
    if (job.customer) job.customer.phone = ''

    // 4. Complete the job (mark Ready) -> bicycle's phone number is linked to the job
    localFirst.updateJobStatus('job_link_phone_1', 'Ready', 'All tuned up')
    const completedJob = localFirst.state.habits.find((j) => j.id === 'job_link_phone_1')
    expect(completedJob.phone).toBe('+44 7700 900456')
    expect(completedJob.customer.phone).toBe('+44 7700 900456')

    // Re-render receptionist view and verify the phone badge appears on the finished job card
    renderJobsView(container, {})
    const phoneBadge = container.querySelector('[data-job-id="job_link_phone_1"] [data-testid="job-phone-badge"]')
    expect(phoneBadge).not.toBeNull()
    expect(phoneBadge.textContent).toContain('+44 7700 900456')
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

  it('auto-calculates "Max price before contacting you" as 10% above selected items until the user edits it', async () => {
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

    // Label says "Max price before contacting you (£)"
    expect(container.textContent).toContain('Max price before contacting you (£)')
    const maxPriceInput = container.querySelector('#new-service-price')
    expect(maxPriceInput.value).toBe('45')

    // Adding a £60 item -> automatically sets max price to £66.00 (+10%)
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_1"]').click()
    expect(maxPriceInput.value).toBe('66.00')

    // Adding a £20 item (£80 total) -> automatically updates to £88.00 (+10%)
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_2"]').click()
    expect(maxPriceInput.value).toBe('88.00')

    // Changing quantity of first item to 2 (£120 + £20 = £140) -> £154.00 (+10%)
    const qtyInput = container.querySelector('[data-stage-qty-idx="0"]')
    qtyInput.value = '2'
    qtyInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(maxPriceInput.value).toBe('154.00')

    // Adding £10 additional labour (£150 total) -> £165.00 (+10%)
    const labourInput = container.querySelector('#new-labour-price')
    labourInput.value = '10'
    labourInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(maxPriceInput.value).toBe('165.00')

    // Once user manually edits the max price, further item changes do NOT overwrite it!
    maxPriceInput.value = '200'
    maxPriceInput.dispatchEvent(new Event('input', { bubbles: true }))
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_2"]').click()
    expect(maxPriceInput.value).toBe('200')

    // Saving the job persists maxPrice through serialization & displays it on JobView
    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#btn-save-job').click()
    cleanup()

    const savedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
    expect(savedJob.maxPrice).toBe(200)

    const payload = localFirst.getPayloadFromState()
    localFirst.resetState()
    localFirst.applyPayloadToState(payload)
    expect(localFirst.state.jobs.find((j) => j.id === savedJob.id)?.maxPrice).toBe(200)

    const detailEl = document.createElement('div')
    const cleanupDetail = renderJobView(detailEl, {}, { id: savedJob.id })
    expect(detailEl.querySelector('[data-testid="job-max-price-display"]').textContent).toContain(
      '£200.00'
    )
    cleanupDetail()
  })

  it('remembers separate names per role, keeps the Bike Shop Owner always as the owner, and offers saved mechanics & receptionists in dropdowns across /profile, Switch Role, and sync', () => {
    // 1. Bike Shop Owner sets up their shop
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      phone: '+44 20 7946 0001',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    // 2. On /profile, add two mechanics ("Sam Mechanic" and "Priya Spoke")
    const profileEl = document.createElement('div')
    renderLoginView(profileEl, {})
    profileEl.querySelector('#identity-display-name').value = 'Sam Mechanic'
    profileEl.querySelector('#btn-role-mechanic').click()
    expect(localFirst.state.role).toBe('mechanic')
    expect(localFirst.state.profile.displayName).toBe('Sam Mechanic')
    expect(localFirst.state.profile.ownerName).toBe('Marcus')
    expect(localFirst.getStaffNames('mechanic')).toEqual(['Sam Mechanic'])

    // Add second mechanic
    profileEl.querySelector('#identity-display-name').value = 'Priya Spoke'
    profileEl.querySelector('#btn-save-profile').click()
    expect(localFirst.getStaffNames('mechanic')).toEqual(['Sam Mechanic', 'Priya Spoke'])
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    // Dropdown on /profile lists BOTH saved mechanics and lets you switch directly
    const mechDropdown = profileEl.querySelector('[data-testid="select-saved-staff"]')
    expect(mechDropdown).not.toBeNull()
    const mechOptions = Array.from(mechDropdown.options).map((o) => o.value)
    expect(mechOptions).toContain('Sam Mechanic')
    expect(mechOptions).toContain('Priya Spoke')

    mechDropdown.value = 'Sam Mechanic'
    mechDropdown.dispatchEvent(new Event('change', { bubbles: true }))
    expect(localFirst.state.profile.displayName).toBe('Sam Mechanic')

    // 3. Switch to Receptionist and add two receptionists ("Jo Frontdesk" and "Maya Desk")
    profileEl.querySelector('#identity-display-name').value = 'Jo Frontdesk'
    profileEl.querySelector('#btn-role-receptionist').click()
    profileEl.querySelector('#identity-display-name').value = 'Maya Desk'
    profileEl.querySelector('#btn-save-profile').click()

    expect(localFirst.state.role).toBe('receptionist')
    expect(localFirst.getStaffNames('receptionist')).toEqual(['Jo Frontdesk', 'Maya Desk'])
    expect(localFirst.getStaffNames('mechanic')).toEqual(['Sam Mechanic', 'Priya Spoke'])
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    const recDropdown = profileEl.querySelector('[data-testid="select-saved-staff"]')
    const recOptions = Array.from(recDropdown.options).map((o) => o.value)
    expect(recOptions).toContain('Jo Frontdesk')
    expect(recOptions).toContain('Maya Desk')
    expect(recOptions).not.toContain('Sam Mechanic')

    // 4. Switching back to Bike Shop Owner on /profile WITHOUT typing restores "Marcus" (NOT "Maya Desk"!)
    profileEl.querySelector('#btn-role-shop').click()
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.displayName).toBe('Marcus')
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    // 5. Switch Role (RoleOnboarding) shows BOTH Saved Mechanics and Saved Receptionists dropdowns + Owner name
    const switchEl = document.createElement('div')
    let chosenRole = ''
    renderRoleOnboarding(
      switchEl,
      (r) => {
        chosenRole = r
      },
      { canCancel: true }
    )
    expect(switchEl.querySelector('#btn-choose-shop').textContent).toContain('Marcus')
    const onboardMechSel = switchEl.querySelector('[data-testid="onboarding-mechanic-select"]')
    const onboardRecSel = switchEl.querySelector('[data-testid="onboarding-receptionist-select"]')
    expect(onboardMechSel).not.toBeNull()
    expect(onboardRecSel).not.toBeNull()
    expect(Array.from(onboardMechSel.options).map((o) => o.value)).toContain('Priya Spoke')
    expect(Array.from(onboardRecSel.options).map((o) => o.value)).toContain('Jo Frontdesk')

    // Pick Priya Spoke from the Saved Mechanics dropdown and click Mechanic
    onboardMechSel.value = 'Priya Spoke'
    onboardMechSel.dispatchEvent(new Event('change', { bubbles: true }))
    switchEl.querySelector('#btn-choose-mechanic').click()
    expect(chosenRole).toBe('mechanic')
    expect(localFirst.state.profile.displayName).toBe('Priya Spoke')
    expect(localFirst.state.profile.ownerName).toBe('Marcus')

    // 6. Multi-device sync union-merges staff directories while keeping owner & local role/name intact
    const payloadDeviceA = localFirst.getPayloadFromState()
    const payloadDeviceB = {
      ...payloadDeviceA,
      updatedAt: (payloadDeviceA.updatedAt || 0) + 1000,
      role: 'mechanic',
      profile: {
        ...payloadDeviceA.profile,
        displayName: 'Tariq Wrench',
        staffNames: {
          mechanic: ['Tariq Wrench'],
          receptionist: ['Chloe Desk']
        }
      }
    }
    const merged = localFirst.mergeStatePayloads(payloadDeviceA, payloadDeviceB)
    expect(merged.profile.ownerName).toBe('Marcus')
    expect(merged.profile.displayName).toBe('Priya Spoke')
    expect(merged.profile.staffNames.mechanic).toEqual([
      'Sam Mechanic',
      'Priya Spoke',
      'Tariq Wrench'
    ])
    expect(merged.profile.staffNames.receptionist).toEqual([
      'Jo Frontdesk',
      'Maya Desk',
      'Chloe Desk'
    ])
  })

  it('auto-escapes unsafe interpolations in html`` templates and exposes centralized storage/signing constants', () => {
    const xss = '<img src=x onerror=alert(1)>'
    const rendered = html`<div title="${xss}">${xss}${rawHtml('<strong>safe</strong>')}</div>`
    expect(rendered).toContain('&lt;img src=x onerror=alert(1)&gt;')
    expect(rendered).not.toContain('<img src=x')
    expect(rendered).toContain('<strong>safe</strong>')

    expect(STORAGE_KEYS.STATE).toBe('habitual_tracker_v1')
    expect(COLLECTIONS.WORKSHOP_SYNC).toBe('workshop_sync')
    expect(COLLECTIONS.SHOP_PUBLIC).toBe('shop_public')
    expect(SIGNING_CONTRACTS.deletePublicShop('shop_camden', 12345)).toBe(
      'delete_shop_public:shop_camden:12345'
    )
  })
})
