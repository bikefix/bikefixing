// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, { getStatus } from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { serializeNewJobDraftToHash, parseNewJobDraftFromHash, writeNewJobDraftToUrlHash, checkURLHashForDeviceSync } from '../views/viewUtils.js'

describe('Parts Catalogue, Pictures & Storefront Pages — parts UI, pricing & job forms', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('shows active workshop parts on JobView even when the job carries a different or legacy shopId', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Cycles'
    })
    await localFirst.savePart({
      id: 'p_active_1',
      title: 'KMC X11 Waxed Chain',
      category: 'Drivetrain',
      itemPrice: 32,
      labourPrice: 12
    })
    await localFirst.savePart({
      id: 'p_active_2',
      title: 'SwissStop FlashPro Pads',
      category: 'Brakes',
      itemPrice: 18,
      labourPrice: 10
    })

    // Job already has existing services and a different/legacy shopId (e.g. pre-rename or imported job)
    await localFirst.saveJob({
      id: 'job_legacy_shop_id',
      shopId: 'shop_legacy_default',
      name: 'Brompton P Line',
      status: 'Booked',
      services: [{ id: 'srv_existing', title: 'Initial Safety Check', price: 25, num: 1 }]
    })

    const detailEl = document.createElement('div')
    const cleanup = renderJobView(detailEl, {}, { id: 'job_legacy_shop_id' })

    expect(detailEl.querySelector('[data-testid="link-empty-manage-parts"]')).toBeNull()
    const pickerEl = detailEl.querySelector('[data-testid="detail-part-results"]')
    expect(pickerEl.textContent).toContain('KMC X11 Waxed Chain')
    expect(pickerEl.textContent).toContain('SwissStop FlashPro Pads')

    // Staff can click + Add on the part picker row and update the job total
    detailEl.querySelector('[data-detail-quick-add-part="p_active_1"]').click()
    await new Promise((r) => setTimeout(r, 20))
    const updated = localFirst.state.jobs.find((j) => j.id === 'job_legacy_shop_id')
    expect(updated.services.some((s) => s.partId === 'p_active_1')).toBe(true)
    cleanup()
  })

  it('orders categories and parts by ascending numeric weight (0 and negative supported, unweighted last) and exposes Weight in Parts panel', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })

    // Create parts via the Parts panel UI including Weight = 0
    const setupEl = document.createElement('div')
    const cleanupSetup = renderJobsView(setupEl, {}, {}, { section: 'parts' })
    setupEl.querySelector('#cat-part-title').value = 'Safety Check'
    setupEl.querySelector('#cat-part-category').value = 'Servicing'
    setupEl.querySelector('#cat-part-weight').value = '0'
    setupEl.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 20))
    cleanupSetup()

    const savedSafety = localFirst.getPartsCatalogue().find((p) => p.title === 'Safety Check')
    expect(savedSafety.weight).toBe(0)

    await localFirst.savePart({ id: 'w_srv_2', title: 'Full Service', category: 'Servicing', weight: 10 })
    await localFirst.savePart({ id: 'w_acc_1', title: 'Bell Classic', category: 'Accessories' })
    await localFirst.savePart({ id: 'w_acc_2', title: 'Bottle Cage', category: 'Accessories' })
    await localFirst.savePart({ id: 'w_tyre_1', title: 'Tyre Heavy', category: 'Tyres', weight: 30 })
    await localFirst.savePart({ id: 'w_tyre_2', title: 'Tyre Light', category: 'Tyres', weight: 15 })
    await localFirst.savePart({ id: 'w_brk_1', title: 'Brake Pads', category: 'Brakes', weight: 5 })
    await localFirst.savePart({ id: 'w_brk_2', title: 'Brake Cable', category: 'Brakes', weight: 20 })
    await localFirst.savePart({ id: 'w_flat_2', title: 'Flat Unweighted', category: 'MiscB' })
    await localFirst.savePart({ id: 'w_flat_1', title: 'Flat Priority', category: 'MiscA', weight: -5 })

    const jobsEl = document.createElement('div')
    const cleanupJobs = renderJobsView(jobsEl, {}, {}, { section: 'parts' })

    // Category buttons sort by min descendant weight: Servicing (0), Brakes (5), Tyres (15), Accessories (unweighted)
    const rootCatOrder = Array.from(
      jobsEl.querySelectorAll('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    ).map((btn) => btn.getAttribute('data-part-category'))
    expect(rootCatOrder).toEqual(['Servicing', 'Brakes', 'Tyres', 'Accessories'])

    // Flat single-item rows also sort by weight (-5 before unweighted)
    const flatRowTitles = Array.from(
      jobsEl.querySelectorAll('[data-testid="parts-catalogue-table"] .part-picker-row')
    ).map((r) => r.textContent)
    expect(flatRowTitles[0]).toContain('Flat Priority')
    expect(flatRowTitles[0]).toContain('Weight -5')
    expect(flatRowTitles[1]).toContain('Flat Unweighted')

    // Drilling into Tyres orders items by weight ascending (Tyre Light weight 15 before Tyre Heavy weight 30)
    jobsEl
      .querySelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn[data-part-category="Tyres"]')
      .click()
    const tyreRows = Array.from(
      jobsEl.querySelectorAll('[data-testid="parts-catalogue-table"] .part-picker-row')
    ).map((r) => r.textContent)
    expect(tyreRows[0]).toContain('Tyre Light')
    expect(tyreRows[1]).toContain('Tyre Heavy')
    cleanupJobs()
  })

  it('adds parts by clicking their tile without picker quantity or remove controls', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    await localFirst.savePart({
      id: 'p_step_1',
      title: 'Continental Ultra Sport Tyre',
      itemPrice: 22,
      labourPrice: 10
    })

    // 1. Create Job tiles add once per click and have no nested action controls.
    const jobsEl = document.createElement('div')
    const cleanupJobs = renderJobsView(jobsEl, {}, {}, { section: 'new-job' })

    const stageAddBtn = jobsEl.querySelector(
      '[data-action="stage-new-job-part"][data-part-id="p_step_1"]'
    )
    expect(stageAddBtn.tagName).toBe('BUTTON')
    expect(stageAddBtn.textContent).not.toContain('Add')
    expect(stageAddBtn.querySelector('button')).toBeNull()
    expect(stageAddBtn.classList.contains('part-picker-row-selected')).toBe(false)
    expect(jobsEl.querySelector('[data-action="unstage-new-job-part"]')).toBeNull()
    stageAddBtn.click()
    stageAddBtn.click()
    expect(jobsEl.querySelector('[data-testid="new-job-staged-parts"]').textContent).toContain(
      'Selected Parts (2)'
    )
    cleanupJobs()

    // 2. Job Detail item clicks add quantity, with no remove control in the picker.
    await localFirst.saveJob({
      id: 'job_stepper_detail',
      name: 'Trek Domane',
      status: 'ToDo',
      services: []
    })

    const detailEl = document.createElement('div')
    const cleanupDetail = renderJobView(detailEl, {}, { id: 'job_stepper_detail' })
    expect(detailEl.querySelector('#detail-catalogue-part-qty')).toBeNull()

    const quickAddBtn = detailEl.querySelector('[data-detail-quick-add-part="p_step_1"]')
    expect(quickAddBtn.tagName).toBe('BUTTON')
    expect(quickAddBtn.textContent).toContain('Continental Ultra Sport Tyre')
    expect(quickAddBtn.querySelector('button')).toBeNull()
    expect(detailEl.querySelector('[data-detail-quick-dec-part="p_step_1"]')).toBeNull()

    quickAddBtn.click()
    await new Promise((r) => setTimeout(r, 20))
    detailEl.querySelector('[data-detail-quick-add-part="p_step_1"]').click()
    await new Promise((r) => setTimeout(r, 20))
    const job = localFirst.state.jobs.find((j) => j.id === 'job_stepper_detail')
    expect(job.services.length).toBe(1)
    expect(job.services[0].num).toBe(2)
    expect(detailEl.querySelector('[data-detail-quick-dec-part="p_step_1"]')).toBeNull()
    cleanupDetail()
  })

  it('renders catalogue tiles and clickable part tiles without picker selection states', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    await localFirst.savePart({
      id: 'p_tile_1',
      title: 'Brompton Hinge Clamp',
      make: 'Brompton',
      category: 'Frame',
      itemPrice: 18,
      labourPrice: 5
    })
    await localFirst.savePart({
      id: 'p_tile_2',
      title: 'Schwalbe Marathon Plus',
      make: 'Schwalbe',
      category: 'Tyres',
      itemPrice: 38,
      labourPrice: 15
    })
    await localFirst.savePart({
      id: 'p_tile_3',
      title: 'Continental Gatorskin',
      make: 'Continental',
      category: 'Tyres',
      itemPrice: 42,
      labourPrice: 15
    })

    // 1. Parts Catalogue renders category grid and item tile grid
    const catEl = document.createElement('div')
    const cleanupCat = renderJobsView(catEl, {}, {}, { section: 'parts' })
    const catItemGrid = catEl.querySelector(
      '[data-testid="parts-catalogue-table"] [data-testid="part-picker-item-grid"]'
    )
    expect(catItemGrid).not.toBeNull()
    expect(catItemGrid.classList.contains('part-picker-item-grid')).toBe(true)
    const flatCatTile = catItemGrid.querySelector('.part-picker-row.part-picker-row-catalogue')
    expect(flatCatTile).not.toBeNull()
    expect(flatCatTile.querySelector('.part-picker-catalogue-actions')).not.toBeNull()

    // Drilling into Tyres renders both tyre tiles inside part-picker-item-grid
    catEl
      .querySelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn[data-part-category="Tyres"]')
      .click()
    const drilledCatTiles = catEl.querySelectorAll(
      '[data-testid="parts-catalogue-table"] [data-testid="part-picker-item-grid"] .part-picker-row'
    )
    expect(drilledCatTiles.length).toBe(2)
    cleanupCat()

    // 2. JobView uses the whole item tile as the add control.
    await localFirst.saveJob({
      id: 'job_tile_grid',
      name: 'Brompton C Line',
      theBike: { make: 'Brompton', model: 'C Line' },
      status: 'Booked',
      services: []
    })
    const detailEl = document.createElement('div')
    const cleanupDetail = renderJobView(detailEl, {}, { id: 'job_tile_grid' })
    const detailItemGrid = detailEl.querySelector(
      '[data-testid="detail-part-results"] [data-testid="part-picker-item-grid"]'
    )
    expect(detailItemGrid).not.toBeNull()
    const bromptonTile = detailItemGrid.querySelector('[data-detail-quick-add-part="p_tile_1"]')
    expect(bromptonTile.tagName).toBe('BUTTON')
    expect(bromptonTile.classList.contains('part-picker-row-make')).toBe(false)
    expect(bromptonTile.classList.contains('part-picker-row-selected')).toBe(false)
    expect(bromptonTile.querySelector('button')).toBeNull()

    detailEl.querySelector('[data-detail-quick-add-part="p_tile_1"]').click()
    await new Promise((r) => setTimeout(r, 20))
    const addedTile = detailEl.querySelector(
      '[data-testid="detail-part-results"] [data-detail-quick-add-part="p_tile_1"]'
    )
    expect(addedTile.classList.contains('part-picker-row-selected')).toBe(false)
    expect(detailEl.querySelector('[data-detail-quick-dec-part="p_tile_1"]')).toBeNull()

    // 3. Selecting an item inside a category marks its category (and ancestor categories) as selected
    await localFirst.savePart({
      id: 'p_tile_chain_1',
      title: 'KMC X11 Chain',
      category: 'Drivetrain - Chains',
      itemPrice: 28,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tile_chain_2',
      title: 'Shimano 11s Chain',
      category: 'Drivetrain - Chains',
      itemPrice: 32,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tile_cass_1',
      title: 'Shimano 11-32 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 45,
      labourPrice: 15
    })
    await localFirst.savePart({
      id: 'p_tile_cass_2',
      title: 'Shimano 11-34 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 49,
      labourPrice: 15
    })

    // Re-render JobView to pick up new parts, drill into Drivetrain -> Chains, add 2x chain
    cleanupDetail()
    const detailEl2 = document.createElement('div')
    const cleanupDetail2 = renderJobView(detailEl2, {}, { id: 'job_tile_grid' })
    expect(
      detailEl2
        .querySelector('[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain"]')
        .classList.contains('part-picker-cat-btn-selected')
    ).toBe(false)

    detailEl2
      .querySelector('[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain"]')
      .click()
    detailEl2
      .querySelector(
        '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Chains"]'
      )
      .click()
    detailEl2.querySelector('[data-detail-quick-add-part="p_tile_chain_1"]').click()
    await new Promise((r) => setTimeout(r, 20))
    detailEl2.querySelector('[data-detail-quick-add-part="p_tile_chain_1"]').click()
    await new Promise((r) => setTimeout(r, 20))

    // Category counts stay simple and do not show selection state.
    detailEl2
      .querySelector('[data-testid="detail-part-results"] [data-part-cat-path="Drivetrain"]')
      .click()
    const chainsCatBtn = detailEl2.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Chains"]'
    )
    const cassettesCatBtn = detailEl2.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Cassettes"]'
    )
    expect(chainsCatBtn.classList.contains('part-picker-cat-btn-selected')).toBe(false)
    expect(chainsCatBtn.textContent).toContain('2 items')
    expect(cassettesCatBtn.classList.contains('part-picker-cat-btn-selected')).toBe(false)

    // Stepping up to All does not show added-state highlights.
    detailEl2.querySelector('[data-testid="detail-part-results"] [data-part-cat-path=""]').click()
    const drivetrainRootBtn = detailEl2.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain"]'
    )
    const tyresRootBtn = detailEl2.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Tyres"]'
    )
    expect(drivetrainRootBtn.classList.contains('part-picker-cat-btn-selected')).toBe(false)
    expect(drivetrainRootBtn.textContent).toContain('4 items')
    expect(tyresRootBtn.classList.contains('part-picker-cat-btn-selected')).toBe(false)

    expect(detailEl2.querySelector('[data-detail-quick-dec-part]')).toBeNull()
    cleanupDetail2()

    // 4. JobsView cards have no action button row; clicking the card opens the job
    const tileNavRoutes = []
    const jobsListEl = document.createElement('div')
    const cleanupJobsList = renderJobsView(jobsListEl, {
      router: { push: (u) => tileNavRoutes.push(u) }
    })
    const tileCard = jobsListEl.querySelector('[data-job-id="job_tile_grid"]')
    expect(tileCard.querySelector('.job-card-actions')).toBeNull()
    tileCard.click()
    expect(tileNavRoutes).toContain('/job/job_tile_grid')
    cleanupJobsList()
  })

  it('shows compact total-only prices across workshop, cyclist/customer, and legacy mechanic roles, and omits £0.00', async () => {
    localFirst.setRole('shop', { displayName: 'Alice Owner', shopName: 'Camden Cycles' })

    await localFirst.savePart({
      id: 'p_both_nonzero',
      title: 'KMC Chain',
      make: 'KMC',
      supplierPartNo: 'KMC-X11',
      category: 'Drivetrain',
      itemPrice: 28,
      labourPrice: 12,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_labour_only',
      title: 'Safety Check',
      category: 'Servicing',
      itemPrice: 0,
      labourPrice: 25,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_part_only',
      title: 'Inner Tube Supply',
      category: 'Tyres',
      itemPrice: 7.5,
      labourPrice: 0,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_free_item',
      title: 'Free Advice Note',
      category: 'Misc',
      itemPrice: 0,
      labourPrice: 0,
      customerSelectable: true
    })
    await localFirst.saveJob({ id: 'job_price_fmt', name: 'Brompton', status: 'ToDo', services: [] })
    const shopId = localFirst.getActiveShopId()

    const findPickerTile = (rootEl, attr, partId) =>
      rootEl.querySelector(`[${attr}="${partId}"]`)?.closest('.part-picker-row')

    // 1. Bike Shop Owner & Receptionist: compact total only (no Part/Labour label), omit £0.00,
    //    and picker tiles show only item name + price (no make/category/supplier meta clutter)
    for (const staffRole of ['shop', 'receptionist']) {
      localFirst.setRole(staffRole, { displayName: staffRole === 'shop' ? 'Alice Owner' : 'Clara Desk' })

      const partsEl = document.createElement('div')
      const cleanupParts = renderJobsView(partsEl, {}, {}, { section: 'parts' })
      const catBothTile = partsEl.querySelector('[data-catalogue-part-id="p_both_nonzero"]')
      expect(catBothTile.querySelector('.part-picker-price').textContent.trim()).toBe('£40.00')
      const editBtn = catBothTile.querySelector('[data-testid="btn-edit-part-p_both_nonzero"]')
      expect(editBtn).not.toBeNull()
      expect(editBtn.textContent.trim()).toBe('')
      expect(editBtn.querySelector('svg')).not.toBeNull()
      expect(catBothTile.textContent).not.toContain('KMC-X11')
      expect(
        partsEl.querySelector('[data-catalogue-part-id="p_labour_only"] .part-picker-price').textContent.trim()
      ).toBe('£25.00')
      expect(
        partsEl.querySelector('[data-catalogue-part-id="p_part_only"] .part-picker-price').textContent.trim()
      ).toBe('£7.50')
      expect(partsEl.querySelector('[data-catalogue-part-id="p_free_item"] .part-picker-price')).toBeNull()
      cleanupParts()

      const jobEl = document.createElement('div')
      const cleanupJob = renderJobView(jobEl, {}, { id: 'job_price_fmt' })
      const bothTile = findPickerTile(jobEl, 'data-detail-quick-add-part', 'p_both_nonzero')
      expect(bothTile?.querySelector('.part-picker-price')?.textContent.trim()).toBe('£40.00')
      expect(bothTile?.querySelector('.part-picker-meta')).toBeNull()
      expect(bothTile?.querySelector('.part-picker-make-badge')).toBeNull()
      expect(bothTile?.textContent).not.toContain('KMC-X11')
      expect(
        findPickerTile(jobEl, 'data-detail-quick-add-part', 'p_labour_only')
          ?.querySelector('.part-picker-price')
          ?.textContent.trim()
      ).toBe('£25.00')
      expect(
        findPickerTile(jobEl, 'data-detail-quick-add-part', 'p_part_only')
          ?.querySelector('.part-picker-price')
          ?.textContent.trim()
      ).toBe('£7.50')
      expect(
        findPickerTile(jobEl, 'data-detail-quick-add-part', 'p_free_item')?.querySelector('.part-picker-price')
      ).toBeNull()
      cleanupJob()
    }

    // 2. Cyclist (Customer): compact total-only pricing on the booking page without Part/Labour labels,
    //    omitting price line if both £0.00, and showing only item name + price in picker tiles
    //    (seeded from shop's published storefront cache)
    const cachedShopParts = JSON.parse(JSON.stringify(localFirst.workshopState.parts))
    localFirst.setRole('customer', { displayName: 'Ben Cyclist' })
    localFirst.riderState.parts = cachedShopParts
    await localFirst.verifyShopItems(shopId, '')
    const custEl = document.createElement('div')
    const cleanupCust = renderJobsView(
      custEl,
      {},
      { shopSlug: shopId.replace(/^shop_/, '').replace(/_/g, '-') },
      { section: 'new-job' }
    )
    const custBothTile = findPickerTile(custEl, 'data-part-id', 'p_both_nonzero')
    const custBoth = custBothTile?.querySelector('.part-picker-price')
    const custLabour = findPickerTile(custEl, 'data-part-id', 'p_labour_only')?.querySelector('.part-picker-price')
    const custPart = findPickerTile(custEl, 'data-part-id', 'p_part_only')?.querySelector('.part-picker-price')
    const custFree = findPickerTile(custEl, 'data-part-id', 'p_free_item')?.querySelector('.part-picker-price')

    expect(custBothTile?.querySelector('.part-picker-meta')).toBeNull()
    expect(custBothTile?.textContent).not.toContain('KMC-X11')
    expect(custBoth.textContent.trim()).toBe('£40.00')
    expect(custBoth.textContent).not.toContain('Part')
    expect(custBoth.textContent).not.toContain('Labour')
    expect(custLabour.textContent.trim()).toBe('£25.00')
    expect(custLabour.textContent).not.toContain('Labour')
    expect(custLabour.textContent).not.toContain('£0.00')
    expect(custPart.textContent.trim()).toBe('£7.50')
    expect(custPart.textContent).not.toContain('Part')
    expect(custPart.textContent).not.toContain('£0.00')
    expect(custFree).toBeNull()
    cleanupCust()

    // 3. Legacy 'mechanic' normalizes to Workshop: shows compact total-only workshop pricing
    localFirst.setRole('mechanic', { displayName: 'Leo Wrench' })
    const mechEl = document.createElement('div')
    const cleanupMech = renderJobView(mechEl, {}, { id: 'job_price_fmt' })
    expect(
      findPickerTile(mechEl, 'data-detail-quick-add-part', 'p_both_nonzero')
        ?.querySelector('.part-picker-price')
        ?.textContent.trim()
    ).toBe('£40.00')
    expect(
      findPickerTile(mechEl, 'data-detail-quick-add-part', 'p_labour_only')
        ?.querySelector('.part-picker-price')
        ?.textContent.trim()
    ).toBe('£25.00')
    expect(
      findPickerTile(mechEl, 'data-detail-quick-add-part', 'p_part_only')
        ?.querySelector('.part-picker-price')
        ?.textContent.trim()
    ).toBe('£7.50')
    expect(
      findPickerTile(mechEl, 'data-detail-quick-add-part', 'p_free_item')?.querySelector('.part-picker-price')
    ).toBeNull()
    cleanupMech()
  })

  it('stores in-progress new job form values behind the URL #draft fragment and restores them cleanly on reload without leaking to HTTP query params', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex Owner',
      shopName: 'Draft Test Cycles'
    })
    localFirst.setFeatureOptions({ shopBookingTriage: true })
    await localFirst.savePart({
      id: 'part_draft_chain',
      title: 'KMC X11 Chain',
      category: 'Drivetrain',
      itemPrice: 28,
      labourPrice: 12,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'part_draft_tube',
      title: 'Schwalbe Inner Tube',
      category: 'Tyres',
      itemPrice: 7.5,
      labourPrice: 5,
      customerSelectable: true
    })

    const origHref = window.location.href
    window.history.replaceState(null, '', '/jobs/new')
    try {
      // 1. Direct helper round-trip & safety against device-sync hash collision
      const sampleHash = serializeNewJobDraftToHash({
        make: 'Brompton',
        model: 'P Line',
        notes: 'Check code=1234 lock',
        parts: [
          { partId: 'part_draft_chain', num: 2, awaitingStatus: 'ordered' },
          {
            type: 'other',
            title: 'Emergency cable',
            itemPrice: 3.5,
            labourPrice: 4,
            cost: 9876.54,
            num: 1,
            awaitingStatus: 'needs_order'
          }
        ],
        triage: ['ebike_key']
      })
      expect(sampleHash.startsWith('#draft?')).toBe(true)
      expect(sampleHash).not.toContain('9876.54')
      const parsedSample = parseNewJobDraftFromHash(sampleHash)
      expect(parsedSample).toMatchObject({
        make: 'Brompton',
        model: 'P Line',
        notes: 'Check code=1234 lock',
        parts: [
          { partId: 'part_draft_chain', num: 2, awaitingStatus: 'ordered' },
          {
            type: 'other',
            title: 'Emergency cable',
            itemPrice: 3.5,
            labourPrice: 4,
            num: 1,
            awaitingStatus: 'needs_order'
          }
        ],
        triage: ['ebike_key']
      })
      window.history.replaceState(null, '', `/jobs/new${sampleHash}`)
      expect(checkURLHashForDeviceSync()).toBeNull()

      // Must never overwrite an active #sync? fragment
      window.history.replaceState(null, '', '/jobs/new#sync?code=ABC&pass=XYZ')
      writeNewJobDraftToUrlHash({ make: 'ShouldNotOverwrite' })
      expect(window.location.hash).toBe('#sync?code=ABC&pass=XYZ')

      // 2. Live form typing + part staging writes strictly into URL hash (#draft?...)
      window.history.replaceState(null, '', '/jobs/new')
      const el1 = document.createElement('div')
      document.body.appendChild(el1)
      const cleanup1 = renderJobsView(el1, {}, {}, { section: 'new-job' })

      const setInput = (root, sel, val, evt = 'input') => {
        const input = root.querySelector(sel)
        expect(input).not.toBeNull()
        input.value = val
        input.dispatchEvent(new Event(evt, { bubbles: true }))
      }

      setInput(el1, '#new-customer-name', 'Sam Rider')
      setInput(el1, '#new-customer-phone', '07700 900123')
      setInput(el1, '#new-customer-email', 'sam@rider.example')
      setInput(el1, '#new-bike-make', 'Brompton')
      setInput(el1, '#new-bike-model', 'C Line Explore')
      setInput(el1, '#new-bike-color', '#1e40af', 'change')
      setInput(el1, '#new-job-due', '2026-12-22', 'change')
      setInput(el1, '#new-job-dropoff-time', 'Friday 09:30')
      setInput(el1, '#new-job-notes', 'Rear gear cable frayed; code=99')

      const triageChk = el1.querySelector('[data-testid="chk-triage-ebike_key"]')
      expect(triageChk).not.toBeNull()
      triageChk.checked = true
      triageChk.dispatchEvent(new Event('change', { bubbles: true }))

      // Stage chain x2 and tube x1
      el1.querySelector('[data-action="stage-new-job-part"][data-part-id="part_draft_chain"]').click()
      el1.querySelector('[data-action="stage-new-job-part"][data-part-id="part_draft_chain"]').click()
      el1.querySelector('[data-action="stage-new-job-part"][data-part-id="part_draft_tube"]').click()

      const savedUrl = new URL(window.location.href)
      expect(savedUrl.pathname).toBe('/jobs/new')
      expect(savedUrl.search).toBe('')
      expect(savedUrl.hash.startsWith('#draft?')).toBe(true)
      expect(savedUrl.hash).toContain('Sam+Rider')
      expect(savedUrl.hash).toContain('Brompton')
      expect(savedUrl.hash).toContain('part_draft_chain%3A2')
      expect(savedUrl.hash).toContain('part_draft_tube')

      // 3. Simulate full page reload by unmounting and remounting JobsView from the same URL
      cleanup1()
      el1.remove()

      const el2 = document.createElement('div')
      document.body.appendChild(el2)
      const cleanup2 = renderJobsView(el2, {}, {}, { section: 'new-job' })

      expect(el2.querySelector('#new-customer-name').value).toBe('Sam Rider')
      expect(el2.querySelector('#new-customer-phone').value).toBe('07700 900123')
      expect(el2.querySelector('#new-customer-email').value).toBe('sam@rider.example')
      expect(el2.querySelector('#new-bike-make').value).toBe('Brompton')
      expect(el2.querySelector('#new-bike-model').value).toBe('C Line Explore')
      expect(el2.querySelector('#new-bike-color').value).toBe('#1e40af')
      expect(el2.querySelector('#new-job-due').value).toBe('2026-12-22')
      expect(el2.querySelector('#new-job-status')).toBeNull()
      expect(el2.querySelector('#new-job-dropoff-time').value).toBe('Friday 09:30')
      expect(el2.querySelector('#new-job-notes').value).toBe('Rear gear cable frayed; code=99')
      expect(el2.querySelector('[data-testid="chk-triage-ebike_key"]').checked).toBe(true)

      const stagedText = el2.querySelector('[data-testid="new-job-staged-parts"]').textContent
      expect(stagedText).toContain('KMC X11 Chain')
      expect(stagedText).toContain('Schwalbe Inner Tube')
      expect(stagedText).toContain('Selected Parts (3)')

      // 4. Saving clears the #draft fragment and persists the restored job
      el2.querySelector('[data-testid="btn-save-to-todo-job"]').click()
      expect(window.location.hash).toBe('')
      const savedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line Explore')
      expect(savedJob).toBeTruthy()
      expect(savedJob.customer?.name).toBe('Sam Rider')
      expect(savedJob.phone).toBe('07700 900123')
      expect(savedJob.status).toBe('ToDo')
      expect(savedJob.services.find((s) => s.partId === 'part_draft_chain')?.num).toBe(2)
      expect(savedJob.services.find((s) => s.partId === 'part_draft_tube')?.num).toBe(1)

      cleanup2()
      el2.remove()

      // 5. Cancelling clears the #draft fragment too; URL hash writes on trailing-edge debounce
      window.history.replaceState(null, '', '/jobs/new')
      const el3 = document.createElement('div')
      document.body.appendChild(el3)
      const cleanup3 = renderJobsView(el3, {}, {}, { section: 'new-job' })
      vi.useFakeTimers()
      try {
        setInput(el3, '#new-bike-make', 'Canyon')
        expect(window.location.hash).toBe('')
        vi.advanceTimersByTime(350)
        expect(window.location.hash).toBe('#draft?make=Canyon')
      } finally {
        vi.useRealTimers()
      }
      el3.querySelector('#btn-cancel-create').click()
      expect(window.location.hash).toBe('')
      cleanup3()
      el3.remove()
    } finally {
      window.history.replaceState(null, '', origHref)
    }
  })

  it('deletes job table items via right-click or long-press context menu without a trailing delete column', async () => {
    localFirst.setRole('mechanic', { displayName: 'Dave Mechanic' })

    await localFirst.saveJob({
      id: 'job_table_ctx_menu',
      name: 'Surly Long Haul Trucker',
      status: 'ToDo',
      services: [
        { title: 'Inner Tube 700x32', itemPrice: 8, labourPrice: 10, price: 18, num: 1 },
        { title: 'Gear Tune', type: 'labour', price: 25, num: 1 },
        { title: 'Brake Pads', itemPrice: 12, labourPrice: 8, price: 20, num: 1 }
      ]
    })

    const detailContainer = document.createElement('div')
    document.body.appendChild(detailContainer)
    const cleanup = renderJobView(detailContainer, {}, { id: 'job_table_ctx_menu' })

    try {
      // No trailing empty header or inline delete button in the table cells
      const headers = Array.from(detailContainer.querySelectorAll('.services-table thead th')).map(
        (th) => th.textContent.trim()
      )
      expect(headers).toEqual([])
      expect(detailContainer.querySelector('.services-table td [data-remove-service]')).toBeNull()

      // 1. Right-click opens context menu for that row and Escape dismisses it
      let rows = detailContainer.querySelectorAll('.services-table tbody tr')
      expect(rows.length).toBe(3)
      const ctxEvent = new MouseEvent('contextmenu', {
        bubbles: true,
        cancelable: true,
        clientX: 140,
        clientY: 220
      })
      rows[1].dispatchEvent(ctxEvent)
      expect(ctxEvent.defaultPrevented).toBe(true)

      let menu = detailContainer.querySelector('[data-testid="service-context-menu"]')
      expect(menu).not.toBeNull()
      expect(menu.textContent).toContain('Gear Tune')

      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(detailContainer.querySelector('[data-testid="service-context-menu"]')).toBeNull()

      // 2. Right-click + click Delete removes the selected item and updates totals
      rows[1].dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 140, clientY: 220 })
      )
      detailContainer.querySelector('[data-testid="service-context-delete"]').click()

      expect(detailContainer.querySelector('[data-testid="service-context-menu"]')).toBeNull()
      rows = detailContainer.querySelectorAll('.services-table tbody tr')
      expect(rows.length).toBe(2)
      expect(detailContainer.querySelector('.services-table').textContent).not.toContain('Gear Tune')
      expect(detailContainer.querySelector('[data-testid="job-overall-total"]').textContent).toBe('£38.00')

      // 3. Long-press opens context menu (cancelled if released early or moved too far)
      vi.useFakeTimers()
      try {
        // Early release should NOT open menu
        rows[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 50, clientY: 60 }))
        vi.advanceTimersByTime(250)
        rows[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 50, clientY: 60 }))
        vi.advanceTimersByTime(400)
        expect(detailContainer.querySelector('[data-testid="service-context-menu"]')).toBeNull()

        // Dragging > 10px should cancel long press
        rows[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 50, clientY: 60 }))
        vi.advanceTimersByTime(200)
        rows[0].dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 75, clientY: 60 }))
        vi.advanceTimersByTime(400)
        expect(detailContainer.querySelector('[data-testid="service-context-menu"]')).toBeNull()

        // Holding for 500ms opens menu and allows deleting the item
        rows[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 80, clientY: 90 }))
        vi.advanceTimersByTime(500)
        menu = detailContainer.querySelector('[data-testid="service-context-menu"]')
        expect(menu).not.toBeNull()
        expect(menu.textContent).toContain('Inner Tube 700x32')

        // Releasing after menu opens keeps menu open
        rows[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0, clientX: 80, clientY: 90 }))
        expect(detailContainer.querySelector('[data-testid="service-context-menu"]')).not.toBeNull()

        detailContainer.querySelector('[data-testid="service-context-delete"]').click()
        rows = detailContainer.querySelectorAll('.services-table tbody tr')
        expect(rows.length).toBe(1)
        expect(detailContainer.querySelector('.services-table').textContent).not.toContain('Inner Tube 700x32')
        expect(detailContainer.querySelector('[data-testid="job-overall-total"]').textContent).toBe('£20.00')
      } finally {
        vi.useRealTimers()
      }

      // 4. Read-only / locked job does not open delete context menu
      const lockedJob = localFirst.state.jobs.find((j) => j.id === 'job_table_ctx_menu')
      lockedJob.sharing = { enabled: true, readOnly: true }
      await localFirst.saveJob(lockedJob)
      const lockedContainer = document.createElement('div')
      document.body.appendChild(lockedContainer)
      const lockedCleanup = renderJobView(lockedContainer, {}, { id: 'job_table_ctx_menu' })
      try {
        const lockedRow = lockedContainer.querySelector('.services-table tbody tr')
        expect(lockedRow.classList.contains('service-row-editable')).toBe(false)
        lockedRow.dispatchEvent(
          new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 100, clientY: 100 })
        )
        expect(lockedContainer.querySelector('[data-testid="service-context-menu"]')).toBeNull()
      } finally {
        lockedCleanup()
        lockedContainer.remove()
      }
    } finally {
      cleanup()
      detailContainer.remove()
    }
  })

  it('marks a parts-table item as waiting for this part from the context menu', async () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_ctx_waiting_part',
      name: 'Brompton C Line',
      status: 'ToDo',
      services: [
        {
          id: 'svc_wait_pads',
          title: 'Shimano B01S Brake Pads',
          partId: 'part_ctx_brake_pads',
          itemPrice: 18,
          labourPrice: 8,
          price: 26,
          num: 2
        },
        { id: 'svc_wait_labour', type: 'labour', title: 'Brake fitting', price: 20, num: 1 }
      ]
    })

    const detailContainer = document.createElement('div')
    document.body.appendChild(detailContainer)
    const cleanup = renderJobView(detailContainer, {}, { id: 'job_ctx_waiting_part' })

    try {
      // Part row context menu offers both "Waiting for this part" and Delete.
      let partRow = detailContainer.querySelector('.services-table tbody tr')
      partRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 200
        })
      )
      let menu = detailContainer.querySelector('[data-testid="service-context-menu"]')
      expect(menu).not.toBeNull()
      const waitingBtn = menu.querySelector('[data-testid="service-context-awaiting"]')
      expect(waitingBtn).not.toBeNull()
      expect(waitingBtn.textContent).toContain('Waiting for this part')
      expect(menu.querySelector('[data-testid="service-context-delete"]')).not.toBeNull()

      waitingBtn.click()
      expect(detailContainer.querySelector('[data-testid="service-context-menu"]')).toBeNull()
      await vi.waitFor(() => {
        expect(localFirst.getJobAwaitingParts('job_ctx_waiting_part')).toHaveLength(1)
      })
      expect(localFirst.getJobAwaitingParts('job_ctx_waiting_part')[0]).toMatchObject({
        partId: 'part_ctx_brake_pads',
        title: 'Shimano B01S Brake Pads',
        num: 2,
        status: 'needs_order'
      })
      await vi.waitFor(() => {
        expect(getStatus(localFirst.state.jobs.find((j) => j.id === 'job_ctx_waiting_part'))).toBe(
          'ToDo'
        )
      })
      // On the job detail page the awaiting-parts panel still lists the part (now in ToDo).
      await vi.waitFor(() => {
        expect(detailContainer.querySelector('[data-testid="awaiting-part-status"]')?.value).toBe(
          'needs_order'
        )
      })

      // The part stays on the parts & labour table; it is only flagged as waited-for.
      expect(detailContainer.querySelector('.services-table').textContent).toContain(
        'Shimano B01S Brake Pads'
      )

      // Re-opening the menu shows the item as already waiting instead of duplicating it.
      partRow = detailContainer.querySelector('.services-table tbody tr')
      partRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 200
        })
      )
      menu = detailContainer.querySelector('[data-testid="service-context-menu"]')
      expect(menu.querySelector('[data-testid="service-context-awaiting"]')).toBeNull()
      const alreadyBtn = menu.querySelector('[data-testid="service-context-already-waiting"]')
      expect(alreadyBtn).not.toBeNull()
      expect(alreadyBtn.disabled).toBe(true)
      expect(alreadyBtn.textContent).toContain('Already waiting for this part')
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

      // Labour rows do not offer the waiting action.
      const labourRow = detailContainer.querySelectorAll('.services-table tbody tr')[1]
      labourRow.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 200
        })
      )
      menu = detailContainer.querySelector('[data-testid="service-context-menu"]')
      expect(menu.querySelector('[data-testid="service-context-awaiting"]')).toBeNull()
      expect(menu.querySelector('[data-testid="service-context-already-waiting"]')).toBeNull()
      expect(menu.querySelector('[data-testid="service-context-delete"]')).not.toBeNull()
    } finally {
      cleanup()
      detailContainer.remove()
    }
  })

  it('renders JobView status inside a collapsible dropdown showing only the current stage when closed and stage history colours when open', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_status_dd_1',
      name: 'Brompton C Line'
    })
    await localFirst.updateJobStatus('job_status_dd_1', 'Booked')
    await localFirst.updateJobStatus('job_status_dd_1', 'ToDo')

    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobView(el, {}, { id: 'job_status_dd_1' })
    try {
      const titleRow = el.querySelector('.job-detail-title-row')
      expect(titleRow).not.toBeNull()
      expect(titleRow.querySelector('h2')?.textContent).toContain('Brompton C Line')
      expect(titleRow.querySelector('[data-testid="job-status-dropdown"]')).not.toBeNull()
      const trigger = el.querySelector('[data-testid="btn-status-dropdown"]')
      const menu = el.querySelector('[data-testid="status-dropdown-menu"]')
      expect(trigger).not.toBeNull()
      expect(trigger.textContent.trim()).toContain('ToDo')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(menu.classList.contains('open')).toBe(false)

      // Open dropdown -> shows all stages with completed / active classes
      trigger.click()
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(menu.classList.contains('open')).toBe(true)
      expect(el.querySelector('[data-status-step="Booked"]').classList.contains('completed')).toBe(true)
      expect(el.querySelector('[data-status-step="ToDo"]').classList.contains('active')).toBe(true)
      expect(el.querySelector('[data-status-step="Ready"]').classList.contains('completed')).toBe(false)

      // Select Ready -> updates status, marks Ready active, keeps Booked & ToDo completed, and closes dropdown
      el.querySelector('[data-status-step="Ready"]').click()
      const confirmReady = el.querySelector('#btn-ready-message-confirm')
      if (confirmReady) {
        confirmReady.click()
        await new Promise((r) => setTimeout(r, 15))
      }
      const triggerAfter = el.querySelector('[data-testid="btn-status-dropdown"]')
      const menuAfter = el.querySelector('[data-testid="status-dropdown-menu"]')
      expect(triggerAfter.textContent.trim()).toContain('Ready')
      expect(triggerAfter.getAttribute('aria-expanded')).toBe('false')
      expect(menuAfter.classList.contains('open')).toBe(false)
      expect(el.querySelector('[data-status-step="ToDo"]').classList.contains('completed')).toBe(true)
      expect(el.querySelector('[data-status-step="Ready"]').classList.contains('active')).toBe(true)

      // Re-open and verify Escape closes dropdown
      triggerAfter.click()
      expect(menuAfter.classList.contains('open')).toBe(true)
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(menuAfter.classList.contains('open')).toBe(false)
      expect(triggerAfter.getAttribute('aria-expanded')).toBe('false')
    } finally {
      cleanup()
      el.remove()
    }
  })

  it('asks whether to delete current parts on CSV import and handles Excel scientific IDs, NaN/currency prices, and semicolon CSVs', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'CSV Shop' })
    await localFirst.savePart({
      id: 'existing_part_1',
      title: 'Old Innertube 26',
      category: 'Tyres',
      itemPrice: 6,
      labourPrice: 5
    })
    await localFirst.savePart({
      id: 'existing_part_2',
      title: 'Old Brake Block',
      category: 'Brakes',
      itemPrice: 8,
      labourPrice: 10
    })

    // Semicolon-separated CSV with currency formatting, NaN price, exact duplicate row, and Excel-colliding scientific ID
    const messyCsv = [
      'Id;Category;Make;Model;Cost;Item Price;Labour Price;Job Description;Weight',
      '1.30E+14;Transmission - Shifter;Shimano;SL-C6000 Nexus;£7.00;£14.00;£10.00;Clean trigger;1',
      '1.30E+14;Transmission - Shifter;Shimano;SL-C6000 Nexus;£7.00;£14.00;£10.00;Clean trigger;1',
      '1.30E+14;Transmission - Shifter;Shimano;SL-M315 Altus;"£1,250.00";NaN;£12.00;Collided Excel ID;2'
    ].join('\n')

    const preview = localFirst.previewPartsCsv(messyCsv)
    expect(preview.readyCount).toBe(2)
    expect(preview.duplicateRowsCount).toBe(1)
    expect(preview.disambiguatedIdCount).toBe(1)
    expect(preview.nanPriceCount).toBe(1)

    const container = document.createElement('div')
    document.body.appendChild(container)
    const cleanup = renderJobsView(container, {}, {}, { section: 'parts' })
    try {
      const fileInput = container.querySelector('[data-testid="parts-csv-file"]')

      const attachCsv = (csvStr, name = 'messy.csv') => {
        const mockFile = { name, text: async () => csvStr }
        Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true })
        fileInput.dispatchEvent(new Event('change'))
      }

      // 1. Trigger import when existing parts exist -> shows prompt & respects Cancel
      attachCsv(messyCsv)
      await new Promise((r) => setTimeout(r, 15))
      const prompt = container.querySelector('[data-testid="parts-csv-import-prompt"]')
      expect(prompt.style.display).toBe('flex')
      expect(prompt.textContent).toContain('currently have 2 parts')
      container.querySelector('[data-testid="btn-csv-cancel-import"]').click()
      expect(localFirst.getPartsCatalogue().length).toBe(2)

      // 2. Choose "Delete Current Parts & Import" -> deletes old parts, tombstones them, and imports cleaned CSV
      attachCsv(messyCsv)
      await new Promise((r) => setTimeout(r, 15))
      container.querySelector('[data-testid="btn-csv-replace-import"]').click()
      await new Promise((r) => setTimeout(r, 15))

      const catalogue = localFirst.getPartsCatalogue()
      expect(catalogue.length).toBe(2)
      expect(localFirst.getPart('existing_part_1')).toBeNull()
      expect(localFirst.getPart('existing_part_2')).toBeNull()
      expect(localFirst.state.deletedPartIds).toContain('existing_part_1')
      expect(localFirst.state.deletedPartIds).toContain('existing_part_2')

      const altus = catalogue.find((p) => p.title === 'SL-M315 Altus')
      expect(altus).toBeTruthy()
      expect(altus.id).toBe('1.30E+14_2')
      expect(altus.cost).toBe(1250)
      expect(altus.itemPrice).toBe(0)
      expect(altus.labourPrice).toBe(12)

      // 3. Invalid/empty CSV with replaceExisting must NOT wipe existing parts
      const emptyRes = localFirst.importPartsFromCsv('Id,Make,Model\n,,', { replaceExisting: true })
      expect(emptyRes.deletedCount).toBe(0)
      expect(localFirst.getPartsCatalogue().length).toBe(2)
    } finally {
      cleanup()
      container.remove()
    }
  })

  it('updates new-job shop selector search results in-place without recreating the input', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alpha Owner',
      shopName: 'Alpha Cycles',
      currency: 'GBP',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 09:00-17:00'
    })
    await localFirst.savePart({
      id: 'p_sel_alpha',
      title: 'Alpha Tune',
      itemPrice: 0,
      labourPrice: 25,
      customerSelectable: true
    })
    const alphaBundle = await localFirst.buildPublicShopShareBundle()

    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Beta Owner',
      shopName: 'Beta Bikes',
      currency: 'GBP',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 09:00-17:00'
    })
    await localFirst.savePart({
      id: 'p_sel_beta',
      title: 'Beta Tune',
      itemPrice: 0,
      labourPrice: 30,
      customerSelectable: true
    })
    const betaBundle = await localFirst.buildPublicShopShareBundle()

    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Rider' })

    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobsView(
      el,
      {
        getPublicShops(cb) {
          cb([alphaBundle, betaBundle])
          return () => {}
        }
      },
      {},
      { section: 'new-job' }
    )
    vi.useFakeTimers()
    try {
      const searchEl = el.querySelector('#new-job-shop-selector-search')
      expect(searchEl).not.toBeNull()
      searchEl.value = 'Beta'
      searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      expect(el.querySelector('#new-job-shop-selector-search')).toBe(searchEl)
      const listText = el.querySelector('#new-job-shop-selector-list').textContent
      expect(listText).toContain('Beta Bikes')
      expect(listText).not.toContain('Alpha Cycles')
    } finally {
      vi.useRealTimers()
      cleanup()
      el.remove()
    }
  })

  it('toggles JobView bench checklist buttons in-place without rebuilding the DOM', async () => {
    localFirst.setRole('mechanic', { displayName: 'Ben Mechanic', shopName: 'Bench Cycles' })
    localFirst.setFeatureOptions({ mechBenchChecklist: true })
    await localFirst.saveJob({
      id: 'job_bench_inplace',
      name: 'Bench Test Bike',
      status: 'ToDo'
    })

    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobView(el, {}, { id: 'job_bench_inplace' })
    try {
      const btn = el.querySelector('[data-testid="bench-check-frontBrake"]')
      expect(btn).not.toBeNull()
      expect(btn.textContent).toBe('Front Brake: Pass')

      btn.click()
      expect(el.querySelector('[data-testid="bench-check-frontBrake"]')).toBe(btn)
      expect(btn.textContent).toBe('Front Brake: Watch')

      btn.click()
      expect(el.querySelector('[data-testid="bench-check-frontBrake"]')).toBe(btn)
      expect(btn.textContent).toBe('Front Brake: Fix')
    } finally {
      cleanup()
      el.remove()
    }
  })
})
