// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import localFirst, { getStatus, getJobPricingBreakdown, formatDateKey } from '../localFirst.js'
import { E2EE } from '../crypto.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'

describe('Parts Catalogue, Pictures & Storefront Pages — parts catalogue', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('manages the Parts Catalogue and adds Parts and Labour to a job with accurate pricing breakdown', async () => {
    localFirst.setRole('mechanic', { displayName: 'Dave Mechanic' })

    // 1. Add a new part to the Parts Catalogue
    const newPart = await localFirst.savePart({
      id: 'part_shimano_cassette',
      title: 'Shimano 11-Speed Cassette',
      category: 'Drivetrain',
      make: 'Shimano',
      itemPrice: 45,
      labourPrice: 20,
      cost: 24
    })
    expect(newPart.price).toBe(65)
    expect(
      localFirst.getPartsCatalogue().some((p) => p.id === 'part_shimano_cassette')
    ).toBe(true)

    // 2. Create a ToDo job and add both the catalogue part and extra workshop labour
    await localFirst.saveJob({
      id: 'job_drivetrain_overhaul',
      name: 'Canyon Endurace',
      status: 'ToDo',
      services: []
    })

    await localFirst.addJobPart('job_drivetrain_overhaul', {
      partId: 'part_shimano_cassette',
      num: 1
    })
    await localFirst.addJobLabour('job_drivetrain_overhaul', {
      title: 'Bottom Bracket Servicing & Ultrasonic Clean',
      hours: 1.5,
      rate: 40
    })

    const job = localFirst.state.habits.find((j) => j.id === 'job_drivetrain_overhaul')
    expect(job.services.length).toBe(2)

    const breakdown = getJobPricingBreakdown(job.services)
    // Part itemPrice = 45; Fitting labour (20) + 1.5h * 40 (60) = 80; Total = 125
    expect(breakdown.partsTotal).toBe(45)
    expect(breakdown.labourTotal).toBe(80)
    expect(breakdown.total).toBe(125)

    // Verify JobView renders only the single Total at the bottom below the services table
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_drivetrain_overhaul' })
    expect(detailContainer.querySelector('[data-testid="job-parts-total"]')).toBeNull()
    expect(detailContainer.querySelector('[data-testid="job-labour-total"]')).toBeNull()
    const totalRow = detailContainer.querySelector('[data-testid="job-total-row"]')
    expect(totalRow).not.toBeNull()
    expect(totalRow.textContent.trim()).toBe('Total: £125.00')
    expect(detailContainer.querySelector('[data-testid="job-overall-total"]').textContent).toBe(
      '£125.00'
    )
    const servicesListEl = detailContainer.querySelector('.services-list')
    expect(
      servicesListEl.compareDocumentPosition(totalRow) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()
    const tableHeaders = Array.from(detailContainer.querySelectorAll('.services-table thead th')).map(
      (th) => th.textContent.trim()
    )
    expect(tableHeaders).toEqual([])
    const firstRowCells = Array.from(
      detailContainer.querySelectorAll('.services-table tbody tr')[0].querySelectorAll('td')
    ).map((td) => td.textContent.trim())
    expect(firstRowCells.slice(1)).toEqual(['1', '£65.00', '£65.00'])
    const labourRowCells = Array.from(
      detailContainer.querySelectorAll('.services-table tbody tr')[1].querySelectorAll('td')
    ).map((td) => td.textContent.trim())
    expect(labourRowCells.slice(1)).toEqual(['1.5', '£40.00', '£60.00'])
  })

  it('keeps the Parts Catalogue unique to each Bike Shop Owner', async () => {
    // 1. First Bike Shop Owner: Camden Bikefix
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    expect(localFirst.getActiveShopId()).toBe('shop_camden_bikefix')
    expect(localFirst.getPartsCatalogue().length).toBe(0)

    await localFirst.savePart({
      id: 'part_camden_tyre',
      title: 'Camden Custom Brompton Tanwall Tyre',
      itemPrice: 42,
      labourPrice: 15
    })
    expect(localFirst.getPartsCatalogue().length).toBe(1)
    expect(localFirst.getPartsCatalogue()[0].title).toBe('Camden Custom Brompton Tanwall Tyre')

    // 2. Second Bike Shop Owner: Soho Cycles
    localFirst.setRole('shop', { displayName: 'Soho Cycles', shopName: 'Soho Cycles' })
    expect(localFirst.getActiveShopId()).toBe('shop_soho_cycles')
    // Soho Cycles must NOT see Camden Bikefix's parts catalogue!
    expect(localFirst.getPartsCatalogue().length).toBe(0)

    await localFirst.savePart({
      id: 'part_soho_chain',
      title: 'Soho Gold Track Chain',
      itemPrice: 30,
      labourPrice: 12
    })
    expect(localFirst.getPartsCatalogue().length).toBe(1)
    expect(localFirst.getPartsCatalogue()[0].title).toBe('Soho Gold Track Chain')

    // 3. Switching back to Camden Bikefix shows only Camden Bikefix's catalogue
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    expect(localFirst.getPartsCatalogue().length).toBe(1)
    expect(localFirst.getPartsCatalogue()[0].title).toBe('Camden Custom Brompton Tanwall Tyre')
  })

  it('[Habitual Feature 37] tombstones deleted jobs, bikes, and parts and propagates deletions across devices via mergeStatePayloads', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })

    await localFirst.saveBike({ id: 'bike_del_1', make: 'Trek', model: 'FX3' })
    await localFirst.saveBike({ id: 'bike_keep_2', make: 'Brompton', model: 'P Line' })

    await localFirst.savePart({ id: 'part_del_1', title: 'Old Rim Tape', itemPrice: 4 })
    await localFirst.savePart({ id: 'part_keep_2', title: 'SwissStop Pads', itemPrice: 22 })

    await localFirst.saveJob({ id: 'job_del_1', name: 'Trek FX3 Tune', status: 'ToDo' })
    await localFirst.saveJob({ id: 'job_keep_2', name: 'Brompton P Line Tune', status: 'ToDo' })

    // Delete 1 bike, 1 part, and 1 job on Device A
    localFirst.deleteBike('bike_del_1')
    localFirst.deletePart('part_del_1')
    localFirst.deleteJob('job_del_1')

    expect(localFirst.state.deletedBikeIds).toContain('bike_del_1')
    expect(localFirst.state.deletedPartIds).toContain('part_del_1')
    expect(localFirst.state.deletedHabitIds).toContain('job_del_1')

    // Device B still has all 2 bikes, 2 parts, and 2 jobs in its local state
    const deviceBPayload = {
      bikes: [
        { id: 'bike_del_1', make: 'Trek', model: 'FX3' },
        { id: 'bike_keep_2', make: 'Brompton', model: 'P Line' }
      ],
      parts: [
        { id: 'part_del_1', title: 'Old Rim Tape', shopId: 'shop_camden_bikefix', itemPrice: 4 },
        { id: 'part_keep_2', title: 'SwissStop Pads', shopId: 'shop_camden_bikefix', itemPrice: 22 }
      ],
      habits: [
        { id: 'job_del_1', name: 'Trek FX3 Tune', status: 'ToDo' },
        { id: 'job_keep_2', name: 'Brompton P Line Tune', status: 'ToDo' }
      ],
      deletedBikeIds: [],
      deletedPartIds: [],
      deletedHabitIds: []
    }

    const deviceAPayload = localFirst.getPayloadFromState()
    const merged = localFirst.mergeStatePayloads(deviceBPayload, deviceAPayload)

    expect(merged.bikes.map((b) => b.id)).toEqual(['bike_keep_2'])
    expect(merged.parts.map((p) => p.id)).toEqual(['part_keep_2'])
    expect(merged.jobs.map((h) => h.id)).toEqual(['job_keep_2'])
    expect(merged.deletedBikeIds).toContain('bike_del_1')
    expect(merged.deletedPartIds).toContain('part_del_1')
    expect(merged.deletedJobIds).toContain('job_del_1')
  })

  it('[Bikefix + Habitual] includes Shop Parts Catalogue and Bike Record inside shared job payloads so recipients can view bike history and parts', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })

    const bike = await localFirst.saveBike({
      id: 'bike_shared_payload_1',
      make: 'Omnium',
      model: 'Cargo V3',
      color: '#EF6C00',
      history: [{ id: 'bh_1', date: '2026-01-10', title: 'Steering rod bearing greased' }]
    })

    await localFirst.savePart({
      id: 'part_omnium_kickstand',
      title: 'Omnium Heavy Duty Kickstand',
      itemPrice: 55,
      labourPrice: 15
    })

    await localFirst.saveJob({
      id: 'job_omnium_1',
      name: 'Omnium Cargo V3 Service',
      bike: bike.id,
      status: 'ToDo',
      services: []
    })

    const savedJobObj = localFirst.state.habits.find((h) => h.id === 'job_omnium_1')
    const perJobPayload = localFirst.getPerJobPayload(savedJobObj)
    expect(perJobPayload.shopId).toBe('shop_camden_bikefix')
    expect(perJobPayload.bikeRecord).not.toBeNull()
    expect(perJobPayload.bikeRecord.make).toBe('Omnium')
    expect(perJobPayload.bikeRecord.history.length).toBe(1)
    expect(Array.isArray(perJobPayload.shopPartsCatalogue)).toBe(true)
    expect(
      perJobPayload.shopPartsCatalogue.some((p) => p.title === 'Omnium Heavy Duty Kickstand')
    ).toBe(true)

    // Formatting helper check from Habitual Feature 1
    expect(formatDateKey(new Date(2026, 0, 5))).toBe('2026-01-05')
  })

  it('keeps the Parts page available to staff and blocks customers from the Parts route', () => {
    const staffRoles = ['shop', 'mechanic', 'receptionist']

    for (const role of staffRoles) {
      localFirst.setRole(role, { displayName: `Staff (${role})` })
      const c = document.createElement('div')
      const cleanup = renderJobsView(c, {}, {}, { section: 'parts' })
      const panel = c.querySelector('[data-testid="parts-catalogue-panel"]')
      expect(panel).not.toBeNull()
      expect(panel.textContent).toContain('Bike Shop Staff Only')
      cleanup()
    }

    localFirst.setRole('customer', { displayName: 'Alice Customer' })
    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {}, {}, { section: 'parts' })
    expect(custContainer.querySelector('[data-testid="btn-parts-catalogue"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="parts-catalogue-panel"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
  })

  it('imports parts and services from CSV with quoted fields, escaped quotes, NaN prices, and empty placeholder rows', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Cycle Hub' })

    const sampleCsv = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode',
      '2D82A8F3,Transmission  - Rear Mech,Shimano,XTR Rear Mech M970SGS,15.75,74.95,0,,0,MAD72D8X,,,,',
      '45D90873,Transmission - Front Mech,Shimano,"XT, 28.6",9.9,20,0,,0,MAD72D8X,,,,',
      'FG1AGR2SD,Recumbent - HP - Suspension,HP Velotechnik,"Susp.fork Grind 1""AH bl disc  ",133.61,127,0,,0,HPVELO141,FG1AGR2SD,,,',
      'HABKND,Recumbent - HP -E Bike,HP Velotechnik,Retrofit-kit Neodrives        ,2344.54,NaN,0,,0,HPVELO146,HABKND,,,',
      '2C8057BN,Brake Service,Bleed Hydraulic Brake (one),,0,0,30,"<p>Hydraulic brakes, ""fresh"" fluid.</p>",5.5,,,,,',
      '1NJrRa7gMWA2YRlCYJfy,,,,0,0,0,,0,,,,,',
      'E3LCKsysj0wZ9rqVqdkk,Brakes - Disc Rotor - 160 center lock,,,0,0,0,,0,,,,,'
    ].join('\r\n')

    const res = localFirst.importPartsFromCsv(sampleCsv)
    expect(res.importedCount).toBe(5)
    expect(res.updatedCount).toBe(0)
    expect(res.skippedCount).toBe(2)

    const frontMech = localFirst.getPart('45D90873')
    expect(frontMech).not.toBeNull()
    expect(frontMech.title).toBe('XT, 28.6')
    expect(frontMech.make).toBe('Shimano')
    expect(frontMech.cost).toBe(9.9)
    expect(frontMech.itemPrice).toBe(20)
    expect(frontMech.supplierId).toBe('MAD72D8X')

    const fork = localFirst.getPart('FG1AGR2SD')
    expect(fork.title).toBe('Susp.fork Grind 1"AH bl disc')
    expect(fork.supplierPartNo).toBe('FG1AGR2SD')

    const ebikeKit = localFirst.getPart('HABKND')
    expect(ebikeKit.itemPrice).toBe(0) // NaN sanitized to 0

    const bleedService = localFirst.getPart('2C8057BN')
    expect(bleedService.title).toBe('Bleed Hydraulic Brake (one)')
    expect(bleedService.make).toBe('')
    expect(bleedService.labourPrice).toBe(30)
    expect(bleedService.price).toBe(30)
    expect(bleedService.weight).toBe(5.5)
    expect(bleedService.jobDescription).toBe('Hydraulic brakes, "fresh" fluid.')
    expect(bleedService.customerSelectable).toBe(true)

    // Re-importing the same CSV updates existing records instead of duplicating
    const reimport = localFirst.importPartsFromCsv(sampleCsv)
    expect(reimport.importedCount).toBe(0)
    expect(reimport.updatedCount).toBe(5)
    expect(localFirst.getPartsCatalogue().length).toBe(5)

    // Verify UI Import CSV button + file input in Parts panel
    const container = document.createElement('div')
    renderJobsView(container, {}, {}, { section: 'parts' })
    const partsTable = container.querySelector('[data-testid="parts-catalogue-table"]')
    const partsAddForm = container.querySelector('[data-testid="parts-add-form"]')
    expect(partsTable.compareDocumentPosition(partsAddForm) & 4).toBeTruthy()
    const fileInput = container.querySelector('[data-testid="parts-csv-file"]')
    const importBtn = container.querySelector('[data-testid="btn-import-parts-csv"]')
    expect(importBtn).not.toBeNull()
    expect(fileInput).not.toBeNull()

    const mockFile = { name: 'sample.csv', text: async () => sampleCsv }
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true })
    fileInput.dispatchEvent(new Event('change'))
    await new Promise((r) => setTimeout(r, 15))
    expect(container.querySelector('[data-testid="parts-csv-import-prompt"]').style.display).not.toBe('none')
    container.querySelector('[data-testid="btn-csv-merge-import"]').click()
    await new Promise((r) => setTimeout(r, 15))
    container
      .querySelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn[data-part-category="Transmission"]')
      ?.click()
    expect(container.querySelector('[data-testid="parts-catalogue-table"]').textContent).toContain('XTR Rear Mech M970SGS')
    // Imported Cost values are stored behind the scenes but never shown in the panel
    expect(container.querySelector('#cat-part-cost')).toBeNull()
    expect(container.querySelector('[data-testid="parts-catalogue-table"]').textContent).not.toContain('15.75')
  })

  it('allows editing bikes, parts, and jobs inline from JobsView', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Cycle Hub' })

    // Seed a bike, a part, and a job
    const bike = await localFirst.saveBike({
      id: 'bike_edit_1',
      make: 'Trek',
      model: 'FX 2',
      color: '#33B679',
      phone: '07700900111',
      notes: 'Original notes',
      customer: { name: 'Chris', phone: '07700900111', email: '' }
    })

    const part = await localFirst.savePart({
      id: 'part_edit_1',
      title: 'Brake Cable',
      category: 'Brakes',
      make: 'Shimano',
      itemPrice: 5,
      labourPrice: 10,
      cost: 2
    })

    localFirst.saveHabit({
      id: 'job_edit_1',
      bike: bike.id,
      theBike: { id: bike.id, make: 'Trek', model: 'FX 2', color: '#33B679' },
      customer: { name: 'Chris', phone: '07700900111', email: '' },
      phone: '07700900111',
      description: 'Front brake loose',
      status: 'Booked',
      Booked: 'h1',
      services: [{ id: 's1', title: 'Brake Tune', price: 20 }]
    })

    // 1. Edit Bike (bikes list is customer/cyclist-only; seed bike in riderState)
    const riderBikeSeed = JSON.parse(JSON.stringify(bike))
    localFirst.setRole('customer', { displayName: 'Chris' })
    localFirst.riderState.bikes = [{ ...riderBikeSeed, bikeContext: 'personal' }]
    const custBikeContainer = document.createElement('div')
    const cleanupCustBike = renderJobsView(custBikeContainer, {})
    custBikeContainer.querySelector(`[data-testid="btn-edit-bike-${bike.id}"]`).click()
    expect(custBikeContainer.querySelector(`[data-testid="edit-bike-form-${bike.id}"]`)).not.toBeNull()
    custBikeContainer.querySelector(`#edit-bike-model-${bike.id}`).value = 'FX 3 Disc'
    custBikeContainer.querySelector(`#edit-bike-phone-${bike.id}`).value = '07700900222'
    custBikeContainer.querySelector(`#edit-bike-notes-${bike.id}`).value = 'Updated notes'
    custBikeContainer.querySelector(`[data-testid="btn-save-edit-bike-${bike.id}"]`).click()
    cleanupCustBike()

    const updatedBike = localFirst.getBike(bike.id)
    expect(updatedBike.model).toBe('FX 3 Disc')
    expect(updatedBike.phone).toBe('07700900222')
    expect(updatedBike.notes).toBe('Updated notes')

    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Cycle Hub' })
    // 2. Edit Part
    const partsContainer = document.createElement('div')
    const cleanupParts = renderJobsView(partsContainer, {}, {}, { section: 'parts' })
    expect(partsContainer.querySelector('[data-testid="bikes-list-section"]')).toBeNull()
    partsContainer.querySelector(`[data-testid="btn-edit-part-${part.id}"]`).click()
    expect(partsContainer.querySelector('#cat-part-cost')).toBeNull()
    expect(partsContainer.querySelector('#cat-part-title').value).toBe('Brake Cable')
    partsContainer.querySelector('#cat-part-title').value = 'Stainless Brake Cable'
    partsContainer.querySelector('#cat-part-item-price').value = '8'
    partsContainer.querySelector('#cat-part-labour-price').value = '15'
    partsContainer.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 10))

    const updatedPart = localFirst.getPart(part.id)
    expect(updatedPart.title).toBe('Stainless Brake Cable')
    expect(updatedPart.itemPrice).toBe(8)
    expect(updatedPart.labourPrice).toBe(15)
    expect(updatedPart.price).toBe(23)
    // Cost is hidden in the UI but the stored value survives a UI edit untouched
    expect(updatedPart.cost).toBe(2)
    expect(localFirst.getPrivatePart(part.id)?.cost).toBe(2)
    cleanupParts()

    // 3. Edit Job in JobView (opened from Jobs list) + delete action in context menu
    const detailContainer = document.createElement('div')
    const detailRoutes = []
    const detailApp = createTestContextMenuApp({
      router: { push: (u) => detailRoutes.push(u) }
    })
    const cleanupDetail = renderJobView(detailContainer, detailApp, { id: 'job_edit_1' })
    detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]').click()
    expect(detailContainer.querySelector('[data-testid="detail-edit-job-form"]')).not.toBeNull()
    detailContainer.querySelector('#detail-edit-customer-name').value = 'Chris Evans'
    detailContainer.querySelector('#detail-edit-customer-phone').value = '07700900333'
    detailContainer.querySelector('#detail-edit-notes').value = 'Replace front & rear brake cables'
    detailContainer.querySelector('[data-testid="btn-save-detail-job-fields"]').click()
    await new Promise((r) => setTimeout(r, 15))
    detailContainer.querySelector('[data-status-step="Ready"]').click()
    await new Promise((r) => setTimeout(r, 15))
    const confirmReady = detailContainer.querySelector('#btn-ready-message-confirm')
    if (confirmReady) {
      confirmReady.click()
      await new Promise((r) => setTimeout(r, 15))
    }
    await new Promise((r) => setTimeout(r, 15))

    const updatedJob = localFirst.state.habits.find((h) => h.id === 'job_edit_1')
    expect(updatedJob.customer.name).toBe('Chris Evans')
    expect(updatedJob.phone).toBe('07700900333')
    expect(updatedJob.description).toBe('Replace front & rear brake cables')
    expect(getStatus(updatedJob)).toBe('Ready')

    detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-delete-job"]').click()
    expect(localFirst.state.habits.some((h) => h.id === 'job_edit_1')).toBe(false)
    expect(detailRoutes).toContain('/jobs')
    cleanupDetail()
  })

  it('filters parts in the Parts panel using the parts search input', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Cycle Hub' })
    await localFirst.savePart({
      id: 'part_s1',
      title: 'XTR Rear Mech M970SGS',
      category: 'Transmission - Rear Mech',
      make: 'Shimano',
      supplierPartNo: 'RDM970SGS',
      itemPrice: 74.95,
      labourPrice: 15
    })
    await localFirst.savePart({
      id: 'part_s2',
      title: 'Marathon Plus 700 x 35',
      category: 'Tyres - 622',
      make: 'Schwalbe',
      supplierPartNo: 'BOH311',
      itemPrice: 42,
      labourPrice: 10
    })

    const container = document.createElement('div')
    renderJobsView(container, {}, {}, { section: 'parts' })

    const searchInput = container.querySelector('[data-testid="parts-search-input"]')
    expect(searchInput).not.toBeNull()
    expect(container.querySelectorAll('[data-catalogue-part-id]').length).toBe(2)

    vi.useFakeTimers()
    try {
      // Filter by make (updates table in-place without recreating #parts-search-input)
      searchInput.value = 'Schwalbe'
      searchInput.dispatchEvent(new Event('input'))
      vi.advanceTimersByTime(120)
      expect(container.querySelector('[data-testid="parts-search-input"]')).toBe(searchInput)
      let rows = container.querySelectorAll('[data-catalogue-part-id]')
      expect(rows.length).toBe(1)
      expect(rows[0].getAttribute('data-catalogue-part-id')).toBe('part_s2')

      // Filter by supplier part no
      const searchInput2 = container.querySelector('[data-testid="parts-search-input"]')
      expect(searchInput2).toBe(searchInput)
      searchInput2.value = 'RDM970SGS'
      searchInput2.dispatchEvent(new Event('input'))
      vi.advanceTimersByTime(120)
      rows = container.querySelectorAll('[data-catalogue-part-id]')
      expect(rows.length).toBe(1)
      expect(rows[0].getAttribute('data-catalogue-part-id')).toBe('part_s1')
    } finally {
      vi.useRealTimers()
    }
  })

  it('syncs parts across devices even when devices have different display names or roles (shopId unification + live Parts panel refresh)', async () => {
    // Device A (Bike Shop Owner "Camden Bikefix") adds a part
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    await localFirst.savePart({
      id: 'part_sync_1',
      title: 'Schwalbe Marathon Plus 700x35',
      category: 'Tyres',
      make: 'Schwalbe',
      itemPrice: 42,
      labourPrice: 10
    })
    const payloadA = localFirst.getPayloadFromState()
    expect(payloadA.parts.length).toBe(1)
    expect(payloadA.profile.shopId).toBe('shop_camden_bikefix')

    // Device B (onboarded separately as Receptionist "Front Desk Tablet" with empty shopId)
    localFirst.resetState()
    localFirst.setRole('receptionist', { displayName: 'Front Desk Tablet' })
    expect(localFirst.getPartsCatalogue().length).toBe(0)
    const payloadB = localFirst.getPayloadFromState()

    // Merge Device A's payload into Device B (even if Device B's timestamp is newer)
    payloadB.updatedAt = payloadA.updatedAt + 5000
    const merged = localFirst.mergeStatePayloads(payloadB, payloadA)
    localFirst.applyPayloadToState(merged)
    localFirst.saveState(true)

    // Device B must immediately see Device A's parts in getPartsCatalogue()
    const partsOnB = localFirst.getPartsCatalogue()
    expect(partsOnB.length).toBe(1)
    expect(partsOnB[0].title).toBe('Schwalbe Marathon Plus 700x35')

    // Also verify when Parts panel is already open on Device B, a live multi_device_sync refreshes it
    const container = document.createElement('div')
    renderJobsView(container, {}, {}, { section: 'parts' })
    expect(container.querySelector('[data-testid="parts-catalogue-table"]').textContent).toContain(
      'Schwalbe Marathon Plus 700x35'
    )

    // Simulate another part arriving via live multi_device_sync while Parts panel is open
    const nextPayloadA = {
      ...payloadA,
      updatedAt: Date.now() + 10000,
      parts: [
        ...payloadA.parts,
        {
          id: 'part_sync_2',
          shopId: 'shop_camden_bikefix',
          title: 'KMC X10 Chain',
          category: 'Chains',
          make: 'KMC',
          itemPrice: 28,
          labourPrice: 12,
          price: 40,
          updatedAt: Date.now() + 10000
        }
      ]
    }
    const merged2 = localFirst.mergeStatePayloads(localFirst.getPayloadFromState(), nextPayloadA)
    localFirst.applyPayloadToState(merged2)
    localFirst.saveState(true)
    localFirst.emitChange('multi_device_sync', { syncCode: 'TEST' })

    expect(container.querySelector('[data-testid="parts-catalogue-table"]').textContent).toContain(
      'KMC X10 Chain'
    )
  })

  it('preserves each device role, merges concurrent offline edits (bikes, jobs, parts), enforces part/bike tombstones, and syncs shop geohash', async () => {
    // 1. Device A (Bike Shop Owner with 8-char geohash) creates a bike, two parts, and a job
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 9:00-18:00'
    })
    const bike = await localFirst.saveBike({
      id: 'bike_conc_1',
      make: 'Brompton',
      model: 'C Line',
      phone: '+44 7700 900111',
      history: [{ id: 'bh_a1', date: '2026-11-01', title: 'New Tyres', timestamp: 1000 }]
    })
    await localFirst.savePart({ id: 'part_keep', title: 'Inner Tube', itemPrice: 6, labourPrice: 10 })
    await localFirst.savePart({ id: 'part_del', title: 'Old Discontinued Grip', itemPrice: 8, labourPrice: 0 })
    await localFirst.saveJob({
      id: 'job_conc_1',
      bike: bike.id,
      name: 'Brompton C Line',
      status: 'ToDo',
      services: [{ id: 'svc_base', type: 'labour', title: 'Safety Check', price: 25, num: 1 }]
    })
    const snapshotBase = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    // 2. Device A goes offline and: adds Part A, adds bike history bh_a2, adds a job part, and deletes part_del
    await localFirst.savePart({ id: 'part_from_a', title: 'Shimano Chain', itemPrice: 22, labourPrice: 10 })
    await localFirst.addBikeHistoryEntry('bike_conc_1', {
      id: 'bh_a2',
      date: '2026-11-20',
      title: 'Rear Wheel True',
      timestamp: 2000
    })
    await localFirst.addJobPart('job_conc_1', { title: 'Brake Pads', itemPrice: 12, labourPrice: 8 })
    localFirst.deletePart('part_del')
    const payloadA = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    // 3. Device B (Mechanic tablet) starts from snapshotBase while offline, adds Part B, adds bike history bh_b1,
    //    adds workshop labour to the SAME job, and still has part_del locally
    localFirst.resetState()
    localFirst.applyPayloadToState(snapshotBase)
    localFirst.setRole('mechanic', { displayName: 'Alex Mechanic' })
    await localFirst.savePart({ id: 'part_from_b', title: 'Gear Cable', itemPrice: 5, labourPrice: 10 })
    await localFirst.addBikeHistoryEntry('bike_conc_1', {
      id: 'bh_b1',
      date: '2026-11-21',
      title: 'Bottom Bracket Greased',
      timestamp: 2500
    })
    await localFirst.addJobLabour('job_conc_1', { title: 'Hub Adjustment', hours: 1, rate: 30 })
    const payloadB = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    // 4. Merge Device A into Device B
    const mergedOnB = localFirst.mergeStatePayloads(payloadB, payloadA)
    localFirst.applyPayloadToState(mergedOnB)
    localFirst.saveState(true)

    // Role preservation: Device B stays Workshop ('shop', normalized from legacy 'mechanic')
    expect(localFirst.state.role).toBe('shop')

    // Shop geohash & profile synced cleanly
    expect(localFirst.state.profile.geohash).toBe('gcpvj0du')

    // Concurrent bike history entries from BOTH devices survived
    const mergedBike = localFirst.getBike('bike_conc_1')
    const histIds = mergedBike.history.map((h) => h.id)
    expect(histIds).toContain('bh_a1')
    expect(histIds).toContain('bh_a2')
    expect(histIds).toContain('bh_b1')

    // Concurrent job services from BOTH devices (Mechanic's labour + Shop's part + base) survived
    const mergedJob = localFirst.state.habits.find((j) => j.id === 'job_conc_1')
    const svcTitles = mergedJob.services.map((s) => s.title)
    expect(svcTitles).toContain('Safety Check')
    expect(svcTitles).toContain('Brake Pads')
    expect(svcTitles).toContain('Hub Adjustment')

    // Concurrent parts from BOTH devices survived, AND deleted part_del was NOT resurrected
    const partIds = localFirst.getPartsCatalogue().map((p) => p.id)
    expect(partIds).toContain('part_keep')
    expect(partIds).toContain('part_from_a')
    expect(partIds).toContain('part_from_b')
    expect(partIds).not.toContain('part_del')

    // 5. Wrong Master Passphrase safety: decrypting with wrong passphrase rejects without corrupting local state
    const encrypted = await E2EE.encrypt(payloadA, 'right-passphrase-123')
    await expect(E2EE.decrypt(encrypted, 'wrong-passphrase-999')).rejects.toThrow()
    expect(localFirst.getPartsCatalogue().length).toBe(3)
  })

  it('allows searching and adding multiple parts when creating a job and on JobView', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    await localFirst.savePart({
      id: 'p_tyre_1',
      title: 'Schwalbe Marathon Plus 700x35',
      make: 'Schwalbe',
      category: 'Tyres',
      supplierPartNo: 'SCH-700-35',
      itemPrice: 38,
      labourPrice: 12
    })
    await localFirst.savePart({
      id: 'p_tube_1',
      title: 'Continental Race 28 Inner Tube',
      make: 'Continental',
      category: 'Tubes',
      supplierPartNo: 'CON-TUBE-28',
      itemPrice: 7,
      labourPrice: 8
    })
    await localFirst.savePart({
      id: 'p_chain_1',
      title: 'KMC X10 10-Speed Chain',
      make: 'KMC',
      category: 'Chains',
      supplierPartNo: 'KMC-X10',
      itemPrice: 25,
      labourPrice: 15
    })

    // 1. Create New Job: search for "schwalbe", add it twice (qty becomes 2), then search "tube", add it too
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {}, {}, { section: 'new-job' })

    jobsContainer.querySelector('#new-bike-make').value = 'Surly'
    jobsContainer.querySelector('#new-bike-model').value = 'Long Haul Trucker'

    const searchInp = jobsContainer.querySelector('[data-testid="new-job-part-search"]')
    vi.useFakeTimers()
    try {
      searchInp.value = 'schwalbe 700'
      searchInp.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)
      const resultsText1 = jobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent
      expect(resultsText1).toContain('Schwalbe Marathon Plus 700x35')
      expect(resultsText1).not.toContain('KMC X10 10-Speed Chain')

      // Click each item itself to stage it; repeated clicks increment quantity.
      jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tyre_1"]').click()
      jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tyre_1"]').click()

      // Now search for tube and click its tile.
      searchInp.value = 'CON-TUBE'
      searchInp.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)
      jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tube_1"]').click()
    } finally {
      vi.useRealTimers()
    }

    jobsContainer.querySelector('[data-action="open-other-part"]').click()
    const otherForm = jobsContainer.querySelector('[data-testid="new-job-other-form"]')
    expect(otherForm).not.toBeNull()
    expect(otherForm.querySelector('#new-job-other-cost')).toBeNull()
    otherForm.querySelector('#new-job-other-name').value = 'Brake cable end'
    otherForm.querySelector('#new-job-other-name').dispatchEvent(new Event('input', { bubbles: true }))
    otherForm.querySelector('#new-job-other-item-price').value = '6'
    otherForm
      .querySelector('#new-job-other-item-price')
      .dispatchEvent(new Event('input', { bubbles: true }))
    otherForm.querySelector('#new-job-other-labour-price').value = '4'
    otherForm
      .querySelector('#new-job-other-labour-price')
      .dispatchEvent(new Event('input', { bubbles: true }))
    otherForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 20))

    const stagedText = jobsContainer.querySelector('[data-testid="new-job-staged-parts"]').textContent
    expect(stagedText).toContain('Schwalbe Marathon Plus 700x35')
    expect(stagedText).toContain('Continental Race 28 Inner Tube')
    expect(stagedText).toContain('Brake cable end')
    expect(stagedText).toContain('Selected Parts (4)')

    // Save job and verify both staged parts and quantities are saved
    jobsContainer.querySelector('[data-testid="btn-save-to-booked-job"]').click()
    const createdJob = localFirst.state.habits.find((j) => j.name === 'Surly Long Haul Trucker')
    expect(createdJob).toBeDefined()
    const createdCard = jobsContainer.querySelector(`[data-job-id="${createdJob.id}"]`)
    expect(createdCard).not.toBeNull()
    expect(createdCard.textContent).toContain('Surly Long Haul Trucker')
    expect(createdCard.querySelector('.job-services-summary')).toBeNull()
    const tyreSvc = createdJob.services.find((s) => s.partId === 'p_tyre_1')
    const tubeSvc = createdJob.services.find((s) => s.partId === 'p_tube_1')
    expect(tyreSvc).toBeDefined()
    expect(tyreSvc.num).toBe(2)
    expect(tubeSvc).toBeDefined()
    expect(tubeSvc.num).toBe(1)
    const customSvc = createdJob.services.find((s) => s.title === 'Brake cable end')
    expect(customSvc).toMatchObject({ itemPrice: 6, labourPrice: 4, cost: 0 })
    expect(localFirst.getPerHabitPayload(createdJob).services.find((s) => s.title === 'Brake cable end')).not
      .toHaveProperty('cost')

    // 2. Job Detail page: shows link to /parts (without redundant custom/select forms),
    //    searches for "kmc" in the new parts picker, and adds chain via quick-add button
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: createdJob.id })
    const managePartsLink = detailContainer.querySelector('[data-testid="link-manage-parts"]')
    expect(managePartsLink).not.toBeNull()
    expect(managePartsLink.getAttribute('href')).toBe('/parts')
    expect(detailContainer.querySelector('#detail-catalogue-part-select')).toBeNull()
    expect(detailContainer.querySelector('#add-part-title')).toBeNull()
    expect(detailContainer.querySelector('#add-labour-title')).toBeNull()

    const detailSearch = detailContainer.querySelector('[data-testid="detail-part-search"]')
    vi.useFakeTimers()
    try {
      detailSearch.value = 'kmc'
      detailSearch.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)
    } finally {
      vi.useRealTimers()
    }
    const detailResultsText = detailContainer.querySelector('[data-testid="detail-part-results"]').textContent
    expect(detailResultsText).toContain('KMC X10 10-Speed Chain')
    expect(detailResultsText).not.toContain('Schwalbe Marathon Plus 700x35')

    detailContainer.querySelector('[data-detail-quick-add-part="p_chain_1"]').click()
    await new Promise((r) => setTimeout(r, 10))

    const updatedJob = localFirst.state.habits.find((j) => j.id === createdJob.id)
    expect(updatedJob.services.some((s) => s.partId === 'p_chain_1')).toBe(true)
    expect(updatedJob.services.length).toBe(4)
  })

})
