// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import localFirst, { getStatus, getJobPricingBreakdown, formatDateKey } from '../localFirst.js'
import { E2EE } from '../crypto.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderSyncView } from '../views/SyncView.js'
import { renderHomeView } from '../views/HomeView.js'
import { matchRoute, normalizePath } from '../router/index.js'
import {
  serializeNewJobDraftToHash,
  parseNewJobDraftFromHash,
  writeNewJobDraftToUrlHash,
  checkURLHashForDeviceSync
} from '../views/viewUtils.js'
import { parseAspectRatio, computeCropRect, computeTargetDimensions, applyGrayscaleToImageData } from '../imageProcessor.js'

describe('Parts Catalogue, Pictures & Storefront Pages', () => {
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
    expect(tableHeaders).toEqual(['Item / Description', 'Qty / Hrs', 'Price', 'Line Total'])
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

    // 1. Edit Bike (bikes list is customer/cyclist-only)
    localFirst.setRole('customer', { displayName: 'Chris' })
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

    // Filter by make
    searchInput.value = 'Schwalbe'
    searchInput.dispatchEvent(new Event('input'))
    let rows = container.querySelectorAll('[data-catalogue-part-id]')
    expect(rows.length).toBe(1)
    expect(rows[0].getAttribute('data-catalogue-part-id')).toBe('part_s2')

    // Filter by supplier part no
    const searchInput2 = container.querySelector('[data-testid="parts-search-input"]')
    searchInput2.value = 'RDM970SGS'
    searchInput2.dispatchEvent(new Event('input'))
    rows = container.querySelectorAll('[data-catalogue-part-id]')
    expect(rows.length).toBe(1)
    expect(rows[0].getAttribute('data-catalogue-part-id')).toBe('part_s1')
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

    // Role preservation: Device B stays Mechanic (not flipped to Shop Owner!)
    expect(localFirst.state.role).toBe('mechanic')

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
    searchInp.value = 'schwalbe 700'
    searchInp.dispatchEvent(new Event('input', { bubbles: true }))
    const resultsText1 = jobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(resultsText1).toContain('Schwalbe Marathon Plus 700x35')
    expect(resultsText1).not.toContain('KMC X10 10-Speed Chain')

    // Click each item itself to stage it; repeated clicks increment quantity.
    jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tyre_1"]').click()
    jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tyre_1"]').click()

    // Now search for tube and click its tile.
    searchInp.value = 'CON-TUBE'
    searchInp.dispatchEvent(new Event('input', { bubbles: true }))
    jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tube_1"]').click()

    jobsContainer.querySelector('[data-action="open-other-part"]').click()
    const otherForm = jobsContainer.querySelector('[data-testid="new-job-other-form"]')
    expect(otherForm).not.toBeNull()
    expect(otherForm.querySelector('#new-job-other-cost')).not.toBeNull()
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
    otherForm.querySelector('#new-job-other-cost').value = '1.25'
    otherForm.querySelector('#new-job-other-cost').dispatchEvent(new Event('input', { bubbles: true }))
    otherForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 20))

    const stagedText = jobsContainer.querySelector('[data-testid="new-job-staged-parts"]').textContent
    expect(stagedText).toContain('Schwalbe Marathon Plus 700x35')
    expect(stagedText).toContain('Continental Race 28 Inner Tube')
    expect(stagedText).toContain('Brake cable end')
    expect(stagedText).toContain('Selected Parts (4)')

    // Save job and verify both staged parts and quantities are saved
    jobsContainer.querySelector('#btn-save-job').click()
    const createdJob = localFirst.state.habits.find((j) => j.name === 'Surly Long Haul Trucker')
    expect(createdJob).toBeDefined()
    const createdCardSummary = jobsContainer.querySelector(
      `[data-job-id="${createdJob.id}"] .job-services-summary`
    ).textContent
    expect(createdCardSummary).toContain('Schwalbe Marathon Plus 700x35')
    expect(createdCardSummary).not.toContain('[Part]')
    const tyreSvc = createdJob.services.find((s) => s.partId === 'p_tyre_1')
    const tubeSvc = createdJob.services.find((s) => s.partId === 'p_tube_1')
    expect(tyreSvc).toBeDefined()
    expect(tyreSvc.num).toBe(2)
    expect(tubeSvc).toBeDefined()
    expect(tubeSvc.num).toBe(1)
    const customSvc = createdJob.services.find((s) => s.title === 'Brake cable end')
    expect(customSvc).toMatchObject({ itemPrice: 6, labourPrice: 4, cost: 1.25 })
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
    detailSearch.value = 'kmc'
    detailSearch.dispatchEvent(new Event('input', { bubbles: true }))
    const detailResultsText = detailContainer.querySelector('[data-testid="detail-part-results"]').textContent
    expect(detailResultsText).toContain('KMC X10 10-Speed Chain')
    expect(detailResultsText).not.toContain('Schwalbe Marathon Plus 700x35')

    detailContainer.querySelector('[data-detail-quick-add-part="p_chain_1"]').click()
    await new Promise((r) => setTimeout(r, 10))

    const updatedJob = localFirst.state.habits.find((j) => j.id === createdJob.id)
    expect(updatedJob.services.some((s) => s.partId === 'p_chain_1')).toBe(true)
    expect(updatedJob.services.length).toBe(4)
  })

  it('lets customers add Other parts without exposing a private cost field', async () => {
    localFirst.setRole('customer', { displayName: 'Bike Owner' })
    await localFirst.saveJob({
      id: 'job_customer_other',
      name: 'Customer Bike',
      status: 'Booked',
      services: []
    })

    const detailContainer = document.createElement('div')
    const cleanup = renderJobView(detailContainer, {}, { id: 'job_customer_other' })
    detailContainer.querySelector('[data-action="open-other-part"]').click()

    const form = detailContainer.querySelector('[data-testid="detail-other-form"]')
    expect(form).not.toBeNull()
    expect(form.querySelector('#detail-other-cost')).toBeNull()
    form.querySelector('#detail-other-name').value = 'Custom bell'
    form.querySelector('#detail-other-name').dispatchEvent(new Event('input', { bubbles: true }))
    form.querySelector('#detail-other-item-price').value = '8'
    form
      .querySelector('#detail-other-item-price')
      .dispatchEvent(new Event('input', { bubbles: true }))
    form.querySelector('#detail-other-labour-price').value = '2'
    form
      .querySelector('#detail-other-labour-price')
      .dispatchEvent(new Event('input', { bubbles: true }))
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))

    const customService = localFirst.state.jobs
      .find((job) => job.id === 'job_customer_other')
      .services.find((service) => service.title === 'Custom bell')
    expect(customService).toMatchObject({price: 10 })
    expect(customService).not.toHaveProperty('cost')
    cleanup()
  })

  it('does not prioritize parts by bike make in Create Job or JobView pickers', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    await localFirst.savePart({
      id: 'p_gen_1',
      title: 'Generic Inner Tube',
      make: 'Continental',
      itemPrice: 7,
      labourPrice: 8
    })
    await localFirst.savePart({
      id: 'p_brompton_1',
      title: 'Hinge Clamp Plate',
      make: 'Brompton',
      itemPrice: 14,
      labourPrice: 5
    })
    await localFirst.savePart({
      id: 'p_brompton_2',
      title: 'Brompton Rear Mudguard',
      make: '',
      itemPrice: 24,
      labourPrice: 12
    })

    // 1. Changing the bike make does not change the parts list or add a make-specific category.
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {}, {}, { section: 'new-job' })

    const makeInp = jobsContainer.querySelector('#new-bike-make')
    makeInp.value = 'Brompton'
    makeInp.dispatchEvent(new Event('input', { bubbles: true }))

    const newJobCatBtns = Array.from(
      jobsContainer.querySelectorAll('[data-testid="new-job-part-results"] button.part-picker-cat-btn')
    )
    expect(newJobCatBtns[0].getAttribute('data-part-category')).toBe('General')
    expect(newJobCatBtns[0].classList.contains('part-picker-cat-btn-make')).toBe(false)
    expect(newJobCatBtns[0].textContent).toContain('3 items')
    newJobCatBtns[0].click()
    const newJobDrilledRowEls = Array.from(
      jobsContainer.querySelectorAll('[data-testid="new-job-part-results"] [data-action="stage-new-job-part"]')
    )
    expect(newJobDrilledRowEls.length).toBe(3)
    expect(newJobDrilledRowEls.map((row) => row.textContent).join(' ')).toContain('Hinge Clamp Plate')
    expect(newJobDrilledRowEls.map((row) => row.textContent).join(' ')).toContain(
      'Brompton Rear Mudguard'
    )
    expect(newJobDrilledRowEls.every((row) => row.tagName === 'BUTTON')).toBe(true)
    expect(newJobDrilledRowEls.some((row) => row.querySelector('button'))).toBe(false)
    expect(newJobDrilledRowEls.some((row) => row.classList.contains('part-picker-row-make'))).toBe(
      false
    )
    expect(jobsContainer.querySelector('[data-testid="new-job-part-results"] .part-picker-add-btn')).toBeNull()
    expect(
      jobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).toContain('Generic Inner Tube')

    // Breadcrumb "All" returns back to the root category view
    jobsContainer
      .querySelector('[data-testid="new-job-part-results"] [data-part-cat-path=""]')
      .click()
    expect(jobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent).not.toContain(
      'Generic Inner Tube'
    )

    // 2. JobView also shows normal categories and item tiles regardless of the bike make.
    await localFirst.saveJob({
      id: 'job_brompton_rank',
      name: 'Brompton C Line',
      theBike: { make: 'Brompton', model: 'C Line' },
      status: 'ToDo'
    })
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_brompton_rank' })
    const detailCatBtns = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] button.part-picker-cat-btn')
    )
    expect(detailCatBtns[0].getAttribute('data-part-category')).toBe('General')
    detailCatBtns[0].click()
    const detailRows = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    ).map((r) => r.textContent)
    expect(detailRows.length).toBe(3)
    expect(detailRows.join(' ')).toContain('Hinge Clamp Plate')
    expect(detailRows.join(' ')).toContain('Brompton Rear Mudguard')
    detailContainer
      .querySelector('[data-testid="detail-part-results"] [data-part-cat-path=""]')
      .click()

    // 3. Multi-item categories become small category buttons and drill down to only their items;
    //    single-item categories render flat
    for (let i = 1; i <= 8; i++) {
      await localFirst.savePart({
        id: `p_cat_tyre_${i}`,
        title: `Road Tyre Model ${i}`,
        category: 'Tyres',
        itemPrice: 30 + i,
        labourPrice: 10
      })
    }
    await localFirst.savePart({
      id: 'p_cat_brake_1',
      title: 'KoolStop Brake Pads',
      category: 'Brakes',
      itemPrice: 15,
      labourPrice: 10
    })
    const detailSearch = detailContainer.querySelector('[data-testid="detail-part-search"]')
    detailSearch.value = ''
    detailSearch.dispatchEvent(new Event('input', { bubbles: true }))

    // Multi-item category (Tyres) renders as a compact category button in the grid
    const tyresBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Tyres"]'
    )
    expect(tyresBtn).not.toBeNull()
    expect(tyresBtn.textContent).toContain('8 items')
    // Single-item category (Brakes) is rendered flat without a category button
    expect(
      detailContainer.querySelector(
        '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Brakes"]'
      )
    ).toBeNull()
    expect(detailContainer.querySelector('[data-testid="detail-part-results"]').textContent).toContain(
      'KoolStop Brake Pads'
    )

    // Clicking Tyres shows only its 8 parts plus the category breadcrumb.
    tyresBtn.click()
    expect(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
        .length
    ).toBe(8)
    expect(detailContainer.querySelector('[data-testid="detail-part-results"]').textContent).not.toContain(
      'KoolStop Brake Pads'
    )
    expect(
      detailContainer.querySelector('[data-testid="detail-part-results"] [data-testid="part-picker-breadcrumbs"]')
        .textContent
    ).toContain('Tyres')

    // 4. Verify hyphen-segmented categories drill down level by level (Drivetrain -> Chains / Cassettes)
    await localFirst.savePart({
      id: 'p_tree_1',
      title: 'Shimano B05S Pads',
      category: 'Drivetrain - Chains',
      itemPrice: 18,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tree_2',
      title: 'KMC X11 Chain',
      category: 'Drivetrain - Chains',
      itemPrice: 28,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tree_3',
      title: 'Shimano 11-32 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 45,
      labourPrice: 15
    })
    await localFirst.savePart({
      id: 'p_tree_4',
      title: 'Shimano 11-34 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 49,
      labourPrice: 15
    })
    detailSearch.value = 'Drivetrain'
    detailSearch.dispatchEvent(new Event('input', { bubbles: true }))

    const drivetrainBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain"]'
    )
    expect(drivetrainBtn).not.toBeNull()
    expect(drivetrainBtn.textContent).toContain('4 items')
    drivetrainBtn.click()

    const chainsBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Chains"]'
    )
    const cassettesBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Cassettes"]'
    )
    expect(chainsBtn).not.toBeNull()
    expect(chainsBtn.textContent).toContain('2 items')
    expect(cassettesBtn).not.toBeNull()
    expect(cassettesBtn.textContent).toContain('2 items')

    chainsBtn.click()
    const chainRows = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    ).map((r) => r.textContent)
    expect(chainRows.length).toBe(2)
    expect(chainRows.join(' ')).toContain('KMC X11 Chain')
    expect(chainRows.join(' ')).not.toContain('Cassette')

    // Clicking the parent breadcrumb steps back up to Drivetrain subcategories
    detailContainer
      .querySelector('[data-testid="detail-part-results"] [data-part-cat-path="Drivetrain"]')
      .click()
    expect(
      detailContainer.querySelector(
        '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Cassettes"]'
      )
    ).not.toBeNull()
  })

  it('toggles whether parts are customer-selectable and shows only customer-selectable parts in the customer search box', async () => {
    // 1. Bike Shop Owner creates two parts: one shop-only and one customer-selectable
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix'
    })
    await localFirst.savePart({
      id: 'p_shop_only',
      title: 'Internal Frame Alignment Tooling',
      itemPrice: 60,
      labourPrice: 40,
      customerSelectable: false
    })
    await localFirst.savePart({
      id: 'p_cust_ok',
      title: 'Full Safety Service',
      itemPrice: 0,
      labourPrice: 55,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_toggled_on',
      title: 'Puncture Repair',
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: false
    })

    // On the Parts page, the shop owner toggles "Puncture Repair" in the General category.
    const shopContainer = document.createElement('div')
    renderJobsView(shopContainer, {}, {}, { section: 'parts' })
    shopContainer
      .querySelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn[data-part-category="General"]')
      ?.click()

    const toggleCb = shopContainer.querySelector('[data-testid="toggle-customer-part-p_toggled_on"]')
    expect(toggleCb).not.toBeNull()
    expect(toggleCb.checked).toBe(false)
    toggleCb.checked = true
    toggleCb.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 120))
    expect(localFirst.getPart('p_toggled_on').customerSelectable).toBe(true)

    // 2. Customer selects Camden Bikefix and opens Create Job form
    localFirst.setRole('customer', { displayName: 'Bob' })
    localFirst.setSelectedShop('shop_camden_bikefix')
    await localFirst.verifyAllForSelectedShop()

    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {}, {}, { section: 'new-job' })
    custContainer
      .querySelector('[data-testid="new-job-part-results"] button.part-picker-cat-btn[data-part-category="General"]')
      ?.click()

    const custResults = custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(custResults).toContain('Full Safety Service')
    expect(custResults).toContain('Puncture Repair')
    expect(custResults).not.toContain('Internal Frame Alignment Tooling')

    // Customer stages "Puncture Repair" and saves their job
    custContainer.querySelector('#new-bike-make').value = 'Trek'
    custContainer.querySelector('#new-bike-model').value = 'FX2'
    custContainer
      .querySelector('[data-action="stage-new-job-part"][data-part-id="p_toggled_on"]')
      .click()
    custContainer.querySelector('#btn-save-job').click()

    const custJob = localFirst.state.habits.find((j) => j.name === 'Trek FX2')
    expect(custJob).toBeDefined()
    expect(custJob.services.some((s) => s.partId === 'p_toggled_on')).toBe(true)

    // 3. Customer opens JobView, clicks the "General" category button, and can also search & add "Full Safety Service", still not seeing shop-only parts or staff /parts link
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: custJob.id })
    expect(detailContainer.querySelector('[data-testid="link-manage-parts"]')).toBeNull()
    detailContainer
      .querySelector('[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="General"]')
      ?.click()
    const detailResults = detailContainer.querySelector('[data-testid="detail-part-results"]').textContent
    expect(detailResults).toContain('Full Safety Service')
    expect(detailResults).not.toContain('Internal Frame Alignment Tooling')

    detailContainer.querySelector('[data-detail-quick-add-part="p_cust_ok"]').click()
    await new Promise((r) => setTimeout(r, 10))
    const updatedJob = localFirst.state.habits.find((j) => j.id === custJob.id)
    expect(updatedJob.services.some((s) => s.partId === 'p_cust_ok')).toBe(true)
  })

  it('crops images to user aspect ratio, caps max width at 1024px, creates tiny loading thumbnails, and supports black & white client-side', () => {
    // 1. Aspect ratio parsing (presets + custom)
    expect(parseAspectRatio('original')).toBeNull()
    expect(parseAspectRatio('16:9')).toBeCloseTo(16 / 9, 4)
    expect(parseAspectRatio('1:1')).toBe(1)
    expect(parseAspectRatio('custom', 5, 4)).toBe(1.25)

    // 2. Cropping a 2400x1200 landscape image to 1:1 square with center, left, and right focus
    expect(computeCropRect(2400, 1200, 1, 0.5, 0.5)).toEqual({ sx: 600, sy: 0, sw: 1200, sh: 1200 })
    expect(computeCropRect(2400, 1200, 1, 0, 0.5)).toEqual({ sx: 0, sy: 0, sw: 1200, sh: 1200 })
    expect(computeCropRect(2400, 1200, 1, 1, 0.5)).toEqual({ sx: 1200, sy: 0, sw: 1200, sh: 1200 })

    // 3. Max width capped at 1024px (no upscaling for smaller images) + tiny 24px loading thumbnail
    expect(computeTargetDimensions(2400, 1200, 1024)).toEqual({ width: 1024, height: 512 })
    expect(computeTargetDimensions(800, 600, 1024)).toEqual({ width: 800, height: 600 })
    expect(computeTargetDimensions(1024, 512, 24)).toEqual({ width: 24, height: 12 })

    // 4. Black & White (Rec. 601 grayscale) pixel conversion
    const pixels = { data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]) }
    applyGrayscaleToImageData(pixels)
    // Pure red -> 76, pure green -> 150, alpha preserved at 255
    expect(Array.from(pixels.data)).toEqual([76, 76, 76, 255, 150, 150, 150, 255])

    // 5. HomeView progressive 3-tier loading: 20px thumb background -> 512px initial src -> upgrades to 1024px ONLY when displayed > 512px
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(homeContainer, {
      getPublicShops(cb) {
        cb([
          {
            shopId: 'shop_bikefix',
            shopName: 'bikefix',
            geohash: 'gcpvj0du',
            openingHours: 'Mon-Sat 09:00-18:00',
            pages: [
              {
                id: 'page_with_thumb',
                shopId: 'shop_bikefix',
                shopName: 'bikefix',
                url: '/',
                title: 'Client Resized Photo',
                content: 'Fast loading!',
                image: 'data:image/jpeg;base64,IMG1024',
                image512: 'data:image/jpeg;base64,IMG512',
                imageThumb: 'data:image/jpeg;base64,TINY20',
                Weight: 1,
                published: true
              }
            ],
            publicParts: []
          }
        ])
        return () => {}
      }
    })
    const imgEl = homeContainer.querySelector('img.card-img')
    expect(imgEl).not.toBeNull()
    // Starts with 20px blurry background + 512px src
    expect(imgEl.style.backgroundImage).toContain('data:image/jpeg;base64,TINY20')
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG512')

    // When displayed <= 512px (e.g. 400px card), stays on 512px version
    Object.defineProperty(imgEl, 'clientWidth', { configurable: true, value: 400 })
    imgEl.dispatchEvent(new Event('load'))
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG512')

    // When displayed > 512px (e.g. 800px wide), upgrades to 1024px version
    Object.defineProperty(imgEl, 'clientWidth', { configurable: true, value: 800 })
    imgEl.dispatchEvent(new Event('load'))
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG1024')
    cleanupHome()
  })

  it('hides the page edit button unless user is a Bike Shop Owner and renders shop Markdown safely (blocking XSS)', async () => {
    // 1. Bike Shop Owner creates a signed shop page + Customer Menu item and publishes to shop_public
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'home_intro',
      url: '/',
      title: 'Bikefix Servicing',
      content: '## Workshop Rates\n\n**Full Service** & [repairs](/repairs)',
      Weight: 1
    })
    await localFirst.savePart({
      id: 'p_camden_edit_1',
      title: 'Full Service',
      itemPrice: 0,
      labourPrice: 65,
      customerSelectable: true
    })
    const camdenBundle = await localFirst.buildPublicShopShareBundle()
    const mockApp = {
      getPublicShops(cb) {
        cb([camdenBundle])
        return () => {}
      }
    }

    // 2. Bike Shop Owner DOES see the edit button for their own shop page, pointing to /pages?edit=home_intro
    localFirst.setSelectedShop('shop_camden_bikefix', camdenBundle.ownerPublicKey)
    const ownerHome = document.createElement('div')
    const cleanupOwner = renderHomeView(ownerHome, mockApp)
    const editBtn = ownerHome.querySelector('[data-testid="btn-edit-page-home_intro"]')
    expect(editBtn).not.toBeNull()
    expect(editBtn.getAttribute('href')).toBe('/pages?edit=home_intro')
    cleanupOwner()

    // 3. Customer, Mechanic, and Receptionist must NOT see the edit button on HomeView
    for (const nonOwnerRole of ['customer', 'mechanic', 'receptionist']) {
      localFirst.resetState()
      localFirst.setRole(nonOwnerRole, { displayName: 'StaffOrCust' })
      await localFirst.applyPublicShopBundleForCustomer(camdenBundle)
      const c = document.createElement('div')
      const cleanup = renderHomeView(c, mockApp)
      expect(c.querySelector('[data-testid="btn-edit-page-home_intro"]')).toBeNull()
      cleanup()
    }

    // 4. Even if a shop saves raw <script> or javascript: link in Markdown, HomeView escapes it for customers
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'sp_xss_attempt',
      url: '/',
      title: 'Untrusted Shop Note',
      content: '**Open** <script>window.__xss=1</script> [bad](javascript:alert(1))',
      Weight: 6
    })
    localFirst.setSelectedShop('shop_camden_bikefix')
    const custHome = document.createElement('div')
    const cleanupCustHome = renderHomeView(custHome, {})
    expect(custHome.querySelector('script')).toBeNull()
    expect(custHome.innerHTML).toContain('<strong>Open</strong>')
    expect(custHome.innerHTML).not.toContain('javascript:alert')
    cleanupCustHome()
  })

  it('only shows the article edit link when the page was actually written by the bike shop the user identifies as', async () => {
    // 1. Remote article authored by another shop owner (even with the same colliding shopId) must NOT show edit
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    const collidingRemoteBundle = {
      shopId: 'shop_camden_bikefix',
      shopName: 'Camden Bikefix',
      ownerPublicKey: 'pk_other_shop_owner_999',
      pages: [
        {
          id: 'sp_foreign_colliding',
          shopId: 'shop_camden_bikefix',
          shopName: 'Camden Bikefix',
          url: '/',
          title: 'Other Owner Article',
          content: 'Written by a different shop keypair.',
          Weight: 1,
          published: true,
          ownerPublicKey: 'pk_other_shop_owner_999',
          updatedAt: Date.now()
        }
      ],
      publicParts: []
    }
    const collidingApp = {
      getPublicShops(cb) {
        cb([collidingRemoteBundle])
        return () => {}
      }
    }
    const homeColliding = document.createElement('div')
    const cleanupColliding = renderHomeView(homeColliding, collidingApp)
    expect(homeColliding.textContent).toContain('Other Owner Article')
    expect(homeColliding.querySelector('[data-testid="btn-edit-page-sp_foreign_colliding"]')).toBeNull()
    cleanupColliding()

    // 2. Fallback default bikefix articles must NOT show edit even if a new owner names their shop "Bikefix"
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Official Bikefix',
      shopName: 'Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'sp_default_fallback_1',
      url: '/',
      title: 'Default Bikefix Article',
      content: 'Official storefront article.',
      Weight: 1
    })
    await localFirst.savePart({
      id: 'p_default_bikefix_1',
      title: 'Standard Tune',
      itemPrice: 0,
      labourPrice: 40,
      customerSelectable: true
    })
    const officialBikefixBundle = await localFirst.buildPublicShopShareBundle()

    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Sam',
      shopName: 'Bikefix',
      shopId: officialBikefixBundle.shopId
    })
    const fallbackApp = {
      getPublicShops(cb) {
        cb([officialBikefixBundle])
        return () => {}
      }
    }
    const homeFallback = document.createElement('div')
    const cleanupFallback = renderHomeView(homeFallback, fallbackApp)
    await new Promise((r) => setTimeout(r, 40))
    expect(homeFallback.textContent).toContain('Default Bikefix Article')
    expect(homeFallback.querySelector('[data-testid="btn-edit-page-sp_default_fallback_1"]')).toBeNull()
    cleanupFallback()

    // 3. When the owner authors a page under Shop A, switching identity to Shop B hides the edit link
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })
    await localFirst.saveShopPage({
      id: 'sp_authored_camden',
      url: '/',
      title: 'Camden Authored Article',
      content: 'Authored by Camden Bikefix.',
      Weight: 1
    })
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Other Cycles',
      shopId: 'shop_other_cycles'
    })
    const homeSwitched = document.createElement('div')
    const cleanupSwitched = renderHomeView(homeSwitched, {}, { shopSlug: 'camden-bikefix' })
    expect(homeSwitched.querySelector('[data-testid="btn-edit-page-sp_authored_camden"]')).toBeNull()
    cleanupSwitched()
  })

  it('provides a header-only parts CSV template with Visible to Customer and imports that column', () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })

    const template = localFirst.getPartsCsvTemplate()
    const lines = template.trim().split('\n')
    expect(lines.length).toBe(1)
    expect(lines[0]).toBe(
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer'
    )

    const csvWithVisibility = [
      lines[0],
      'P1,Brakes,Shimano,Brake Pads,4.5,12,8,Replace pads,0,SUP1,BP-1,,,,Yes',
      'P2,Workshop,Park Tool,Frame Jig,50,0,80,Internal,0,SUP1,FJ-1,,,,No',
      'P3,Tyres,Schwalbe,Marathon Plus,18,35,10,,0,SUP2,MP-700,,,,true'
    ].join('\n')

    const res = localFirst.importPartsFromCsv(csvWithVisibility)
    expect(res.importedCount).toBe(3)
    expect(localFirst.getPart('P1').customerSelectable).toBe(true)
    expect(localFirst.getPart('P2').customerSelectable).toBe(false)
    expect(localFirst.getPart('P3').customerSelectable).toBe(true)

    const shopContainer = document.createElement('div')
    const cleanup = renderJobsView(shopContainer, {}, {}, { section: 'parts' })
    expect(shopContainer.querySelector('[data-testid="btn-download-parts-csv-template"]')).not.toBeNull()
    // Parts panel uses the same grouped part-picker display as adding parts to a job
    expect(shopContainer.querySelectorAll('[data-testid="parts-catalogue-table"] .part-picker-row').length).toBe(3)
    cleanup()
  })

  it('converts HTML part descriptions to Markdown, auto-marks them on the Customer Menu, and shows the description while adding a job', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix',
      openingHours: 'Mon-Fri 9:00-18:00',
      geohash: 'gcpvj0du'
    })

    // Import CSV containing 1 service with HTML Job Description and 1 plain internal part with no description
    const csv = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode',
      'SVC_STD,Standard Service,Standard Service,,0,0,95,"<p>Includes <strong>wheel truing</strong> and <a href=""https://example.com/guide"">chain check</a>.</p><script>window.__PART_XSS__=1</script>",3,,,,,',
      'PRT_INT,Transmission - Chains,KMC,X11 Chain,10.75,30,0,,0,RJC123x72,,,,'
    ].join('\n')

    const res = localFirst.importPartsFromCsv(csv)
    expect(res.importedCount).toBe(2)

    const stdSvc = localFirst.getPart('SVC_STD')
    const intPart = localFirst.getPart('PRT_INT')

    // HTML description converted to Markdown (no raw <p>/<script>) AND auto-marked for Customer Menu!
    expect(stdSvc.customerSelectable).toBe(true)
    expect(stdSvc.jobDescription).toContain('**wheel truing**')
    expect(stdSvc.jobDescription).toContain('[chain check](https://example.com/guide)')
    expect(stdSvc.jobDescription).not.toContain('<p>')
    expect(stdSvc.jobDescription).not.toContain('<script>')

    // Plain part without HTML description stays workshop-only
    expect(intPart.customerSelectable).toBe(false)

    // Opening Create Job MUST NOT show HTML/Markdown description in the parts picker, only once staged
    const container = document.createElement('div')
    const cleanupJobs = renderJobsView(container, {}, {}, { section: 'new-job' })

    expect(container.querySelector('[data-testid="part-picker-desc-SVC_STD"]')).toBeNull()
    expect(container.querySelector('[data-testid="new-job-part-results"]').textContent).not.toContain(
      'wheel truing'
    )

    // Stage the service -> description is displayed as part of the job being added!
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="SVC_STD"]').click()
    const stagedDesc = container.querySelector('[data-testid="staged-part-desc-SVC_STD"]')
    expect(stagedDesc).not.toBeNull()
    expect(stagedDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    expect(stagedDesc.querySelector('script')).toBeNull()

    // Save job -> description is persisted on the service, hidden in the table for workshop staff (non-cyclists), and omitted from the parts picker
    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#btn-save-job').click()
    cleanupJobs()

    const savedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
    expect(savedJob).toBeDefined()
    expect(savedJob.services[0].description).toContain('**wheel truing**')

    const jobViewEl = document.createElement('div')
    const cleanupJobView = renderJobView(jobViewEl, {}, { id: savedJob.id })
    expect(jobViewEl.querySelector('[data-testid="job-service-desc-SVC_STD"]')).toBeNull()
    expect(jobViewEl.querySelector('.services-table').textContent).not.toContain('wheel truing')
    expect(jobViewEl.querySelector('[data-testid="detail-part-results"]').textContent).not.toContain(
      'wheel truing'
    )
    cleanupJobView()

    // In Customer mode: tree-style picker MUST NOT show part info until the customer adds the part
    const pubBundle = await localFirst.buildPublicShopShareBundle()
    localFirst.setRole('customer', { displayName: 'Customer Tester' })
    await localFirst.applyPublicShopBundleForCustomer(pubBundle)
    localFirst.setSelectedShop(pubBundle.shopId, pubBundle.ownerPublicKey)
    const custContainer = document.createElement('div')
    const cleanupCust = renderJobsView(custContainer, {}, {}, { section: 'new-job' })

    expect(custContainer.querySelector('[data-testid="part-picker-desc-SVC_STD"]')).toBeNull()
    expect(
      custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).toContain('Standard Service')
    expect(
      custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).not.toContain('wheel truing')

    // Once customer clicks + Add, the information appears in the staged parts list!
    custContainer
      .querySelector('[data-action="stage-new-job-part"][data-part-id="SVC_STD"]')
      .click()
    const custStagedDesc = custContainer.querySelector('[data-testid="staged-part-desc-SVC_STD"]')
    expect(custStagedDesc).not.toBeNull()
    expect(custStagedDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    cleanupCust()

    // For cyclists, JobView's services table DOES show the Markdown description safely
    const custJobViewEl = document.createElement('div')
    const cleanupCustJobView = renderJobView(custJobViewEl, {}, { id: savedJob.id })
    const custJobSvcDesc = custJobViewEl.querySelector('[data-testid="job-service-desc-SVC_STD"]')
    expect(custJobSvcDesc).not.toBeNull()
    expect(custJobSvcDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    cleanupCustJobView()
  })

  it('shows a large Markdown editor with live rendered preview in the Parts panel when Show on Customer Menu is checked', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })

    const container = document.createElement('div')
    const cleanup = renderJobsView(container, {}, {}, { section: 'parts' })

    const mdWrap = container.querySelector('[data-testid="cat-part-markdown-editor-wrap"]')
    const custCb = container.querySelector('[data-testid="cat-part-customer-selectable"]')
    const mdInput = container.querySelector('[data-testid="cat-part-job-description"]')
    const mdPreview = container.querySelector('[data-testid="cat-part-markdown-preview"]')

    // Hidden by default when Show on Customer Menu is unchecked
    expect(mdWrap.style.display).toBe('none')

    // Checking Show on Customer Menu reveals the large Markdown editor & live preview
    custCb.checked = true
    custCb.dispatchEvent(new Event('change', { bubbles: true }))
    expect(mdWrap.style.display).toBe('block')

    // Typing Markdown updates the live preview underneath and strips raw <script>
    mdInput.value = '## Full Tune-Up\n\n- **Brake adjustment**\n- Gear indexing\n<script>window.__MD_XSS__=1</script>'
    mdInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(mdPreview.innerHTML).toContain('Full Tune-Up')
    expect(mdPreview.innerHTML).toContain('<strong>Brake adjustment</strong>')
    expect(mdPreview.querySelector('script')).toBeNull()

    // Saving the part persists the Markdown description and Customer Menu flag
    container.querySelector('#cat-part-title').value = 'Full Tune-Up'
    container.querySelector('#cat-part-item-price').value = '0'
    container.querySelector('#cat-part-labour-price').value = '60'
    container.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 80))

    const saved = localFirst.state.parts.find((p) => p.title === 'Full Tune-Up')
    expect(saved).toBeDefined()
    expect(saved.customerSelectable).toBe(true)
    expect(saved.jobDescription).toContain('**Brake adjustment**')

    // Clicking Edit on that Customer Menu part re-opens the editor visible with its Markdown & preview
    container.querySelector(`[data-testid="btn-edit-part-${saved.id}"]`).click()
    expect(
      container.querySelector('[data-testid="cat-part-markdown-editor-wrap"]').style.display
    ).toBe('block')
    expect(container.querySelector('[data-testid="cat-part-job-description"]').value).toContain(
      '## Full Tune-Up'
    )
    expect(container.querySelector('[data-testid="cat-part-markdown-preview"]').innerHTML).toContain(
      '<strong>Brake adjustment</strong>'
    )

    cleanup()
  })

  it('merges additional pages and parts from both devices and prompts the user to resolve conflicting Shop Name and Opening Hours', async () => {
    // Device B (local) has its own shop name, opening hours, part, and page
    localFirst.setRole('shop', {
      displayName: 'Bob Local',
      shopName: 'Bikefix North',
      openingHours: 'Tue-Sat 08:00-17:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_north_only',
      title: 'North Branch Chain Lube',
      itemPrice: 9,
      labourPrice: 0,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_north_only',
      url: '/north',
      title: 'North Branch Info',
      content: 'North London workshop details'
    })
    const localBefore = localFirst.getPayloadFromState()

    // Device A (remote) has a DIFFERENT shop name, DIFFERENT opening hours, AND its own part + page
    const remotePayload = {
      version: 3,
      updatedAt: Date.now() + 5000,
      role: 'shop',
      profile: {
        displayName: 'Alice Remote',
        shopName: 'Bikefix Central',
        shopId: 'shop_bikefix_central',
        openingHours: 'Mon-Fri 09:00-18:00',
        geohash: 'gcpvj0du'
      },
      parts: [
        {
          id: 'p_central_only',
          shopId: 'shop_bikefix_central',
          title: 'Central Branch Brake Bleed',
          itemPrice: 15,
          labourPrice: 30,
          price: 45,
          customerSelectable: true,
          updatedAt: Date.now() + 5000
        }
      ],
      privateParts: {
        p_central_only: {
          partId: 'p_central_only',
          shopId: 'shop_bikefix_central',
          cost: 6,
          updatedAt: Date.now() + 5000
        }
      },
      shopPages: [
        {
          id: 'sp_central_only',
          shopId: 'shop_bikefix_central',
          shopName: 'Bikefix Central',
          url: '/central',
          title: 'Central Branch Info',
          content: 'Central London workshop details',
          published: true,
          updatedAt: Date.now() + 5000
        }
      ],
      bikes: [],
      jobs: [],
      deletedBikeIds: [],
      deletedPartIds: [],
      deletedShopPageIds: [],
      deletedJobIds: [],
      updateLog: []
    }

    // 1. Merge combines BOTH parts and BOTH pages under one unified shopId
    const merged = localFirst.mergeStatePayloads(localBefore, remotePayload)
    expect(merged.parts.map((p) => p.id).sort()).toEqual(['p_central_only', 'p_north_only'])
    expect(merged.shopPages.map((p) => p.id).sort()).toEqual(['sp_central_only', 'sp_north_only'])
    expect(new Set(merged.parts.map((p) => p.shopId)).size).toBe(1)
    expect(new Set(merged.shopPages.map((p) => p.shopId)).size).toBe(1)

    // 2. Conflict detector flags both Shop Name and Opening Hours
    const conflicts = localFirst.detectSyncProfileConflicts(localBefore, remotePayload, merged)
    expect(conflicts).not.toBeNull()
    expect(conflicts.fields.shopName).toEqual({
      local: 'Bikefix North',
      remote: 'Bikefix Central',
      current: 'Bikefix Central'
    })
    expect(conflicts.fields.openingHours).toEqual({
      local: 'Tue-Sat 08:00-17:00',
      remote: 'Mon-Fri 09:00-18:00',
      current: 'Mon-Fri 09:00-18:00'
    })

    // 3. Render SyncView conflict prompt and choose local shopName + remote openingHours
    localFirst.applyPayloadToState(merged)
    localFirst.saveState(true)
    localFirst.pendingProfileConflicts = conflicts

    const syncContainer = document.createElement('div')
    renderSyncView(syncContainer, {})
    expect(syncContainer.querySelector('[data-testid="profile-conflict-card"]')).not.toBeNull()

    syncContainer.querySelector('[data-testid="conflict-choice-shopName-local"]').checked = true
    syncContainer.querySelector('[data-testid="conflict-choice-openingHours-remote"]').checked = true
    syncContainer.querySelector('[data-testid="btn-resolve-profile-conflicts"]').click()

    expect(localFirst.pendingProfileConflicts).toBeNull()
    expect(syncContainer.querySelector('[data-testid="profile-conflict-card"]')).toBeNull()
    expect(localFirst.state.profile.shopName).toBe('Bikefix North')
    expect(localFirst.state.profile.shopId).toBe('shop_bikefix_north')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Fri 09:00-18:00')
    // Device-local displayName stays untouched!
    expect(localFirst.state.profile.displayName).toBe('Bob Local')
    // ALL merged parts AND ALL merged pages remain visible under the chosen shopId!
    expect(localFirst.getPartsCatalogue().map((p) => p.id).sort()).toEqual([
      'p_central_only',
      'p_north_only'
    ])
    expect(localFirst.getShopPages().map((p) => p.id).sort()).toEqual([
      'sp_central_only',
      'sp_north_only'
    ])

    // 4. Fresh empty device pairing produces NO conflict prompt
    expect(
      localFirst.detectSyncProfileConflicts({ profile: { shopName: '', openingHours: '' } }, remotePayload)
    ).toBeNull()
  })

  it('backs up and restores EVERY individual field of profile, settings, bikes, parts, privateParts, shopPages, jobs, and tombstones through E2EE cloud encryption and sharded LAN buckets', async () => {
    const pass = 'field-level-backup-verification-passphrase'
    const now = 1795900000000

    // Populate EVERY field across EVERY entity in Bikefix
    localFirst.setRole('shop', {
      displayName: 'Marcus Owner',
      shopName: 'Bikefix Flagship',
      phone: '+44 20 7946 0011',
      email: 'team@bikefix.co.uk',
      openingHours: 'Mon-Sat 08:30-18:00',
      geohash: 'gcpvj0du',
      lastPublicPublishAt: now - 500
    })
    localFirst.state.selectedShopId = 'shop_bikefix_flagship'
    localFirst.state.selectedShopPublicKey = 'pk_flagship_999'
    localFirst.state.customerLocation = {
      geohash: 'gcpvj0du',
      autoUpdateOnVisit: true,
      autoDownloadNearby: true,
      radiusKm: 20,
      updatedAt: now - 400
    }
    localFirst.state.selectedJobId = 'job_full_1'
    localFirst.state.selectedYear = 2026
    localFirst.state.showQuickLogOnStartup = true
    localFirst.state.backgroundSync = true
    localFirst.state.dayBoundaryMode = '4am'
    localFirst.state.allPreferences = {
      sortOrder: 'alphabetical',
      sortReverse: true,
      showStreak: true,
      showCount: false,
      showDuration: true,
      description: 'Full workshop backup prefs'
    }

    // 1. Bike with every individual field + history entry + files
    localFirst.state.bikes = [
      localFirst._serializeBike({
        id: 'bike_full_1',
        make: 'Brompton',
        model: 'T Line Urban',
        displayName: 'Brompton T Line Urban (Ti)',
        color: '#c0c0c0',
        color2: '#111111',
        frameNumber: 'TI-2026-88421',
        phone: '+44 7700 900777',
        notes: 'Titanium frame, torque seat clamp to 5Nm',
        customer: { name: 'Clara Rider', phone: '+44 7700 900777', email: 'clara@example.com' },
        files: [{ name: 'frame-photo.jpg', url: 'https://bikefix.co.uk/img/frame.jpg' }],
        history: [
          {
            id: 'bh_1',
            date: '2026-10-15',
            title: 'Annual Hub Service',
            notes: 'Re-greased Sturmey hub',
            cost: 65,
            shop: 'Bikefix Flagship',
            jobId: 'job_prev_1',
            addedBy: 'Marcus Owner',
            timestamp: now - 10000
          }
        ],
        createdAt: '2026-01-10',
        updatedAt: now - 300
      })
    ]

    // 2. Part + associated Private Part with every individual field
    await localFirst.savePart({
      id: 'part_full_1',
      title: 'Shimano Ultegra Disc Pads',
      displayName: 'Ultegra Pads',
      category: 'Brakes - Disc',
      make: 'Shimano',
      model: 'L05A-RF',
      cost: 8.75,
      itemPrice: 19.5,
      labourPrice: 15,
      price: 34.5,
      jobDescription: 'Includes **pad bedding** and rotor wipe.',
      customerSelectable: true,
      weight: 45,
      supplierId: 'SUP-MADISON',
      supplierPartNo: 'Y8PU98010',
      lastOrder: '2026-11-20',
      orderedBy: 'Marcus Owner',
      barcode: '4524667999111',
      internalNotes: 'Drawer A4 wholesale bin'
    })

    // 3. Shop Page with every individual field including 3-tier images & sourcePageId
    await localFirst.saveShopPage({
      id: 'sp_full_1',
      sourcePageId: 'legacy_home_99',
      url: '/servicing',
      title: 'Workshop Servicing Guide',
      content: '## Gold Service\n\nIncludes **full strip-down**.',
      contentFormat: 'markdown',
      image: 'https://bikefix.co.uk/img/service-1024.jpg',
      image512: 'https://bikefix.co.uk/img/service-512.jpg',
      imageThumb: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      tag: 'servicing',
      Weight: 5,
      published: true
    })

    // 4. Job with every individual field (booking, services, status timestamps, logs, chat, sharing)
    localFirst.state.jobs = [
      {
        id: 'job_full_1',
        name: 'Brompton T Line Gold Service',
        type: 'positive',
        description: 'Customer reports slight creak on folding hinge',
        category: 'Repair',
        colorTheme: '#ed6803',
        dailyTarget: 2,
        parentId: 'job_parent_0',
        parentDependency: 'blocks',
        createdByRole: 'customer',
        shopId: 'shop_bikefix_flagship',
        shopName: 'Bikefix Flagship',
        shopPublicKey: 'pk_flagship_999',
        ownerPublicKey: 'pk_customer_111',
        bike: 'bike_full_1',
        theBike: { id: 'bike_full_1', make: 'Brompton', model: 'T Line Urban', color: '#c0c0c0' },
        customer: { name: 'Clara Rider', phone: '+44 7700 900777', email: 'clara@example.com' },
        phone: '+44 7700 900777',
        email: 'clara@example.com',
        due: '2026-12-03',
        dueAtShop: '2026-12-02 17:00',
        Booked: 't1000',
        ToDo: 't1001',
        AwaitingParts: 't1002',
        Ready: 't1003',
        status: 'Ready',
        booking: {
          status: 'accepted',
          customerDropOffTime: '2026-12-01 09:00',
          shopConfirmedTime: '2026-12-01 09:30',
          rejectionReason: '',
          shopName: 'Bikefix Flagship',
          decidedAt: now - 200,
          decidedBy: 'Marcus Owner'
        },
        services: [
          {
            id: 'svc_1',
            partId: 'part_full_1',
            title: 'Shimano Ultegra Disc Pads',
            itemPrice: 19.5,
            labourPrice: 15,
            price: 34.5,
            qty: 2,
            jobDescription: 'Includes **pad bedding** and rotor wipe.'
          },
          { id: 'svc_labour_1', type: 'labour', title: 'Hinge Overhaul', hours: 1.5, rate: 40, price: 60 }
        ],
        logs: {
          '2026-11-29': { count: 1, note: 'Replaced hinge pin & bled brakes', status: 'Ready' }
        },
        chat: {
          m1: { date: 't1001', txt: 'Ready for pickup at 5pm', image: null, video: null }
        },
        sharing: {
          docId: 'share_doc_abc',
          passphrase: 'job-share-secret',
          isOwner: true,
          readOnly: false
        },
        createdAt: '2026-11-28',
        updatedAt: now
      }
    ]

    // 5. Deletion tombstones
    localFirst.state.deletedBikeIds = ['bike_del_1']
    localFirst.state.deletedPartIds = ['part_del_1']
    localFirst.state.deletedShopPageIds = ['sp_del_1']
    localFirst.state.deletedJobIds = ['job_del_1']

    const originalPayload = localFirst.getPayloadFromState()

    // Encrypt full cloud backup payload & verify ZERO plaintext leakage
    const ciphertext = await E2EE.encrypt(originalPayload, pass)
    expect(ciphertext.startsWith('ENC:')).toBe(true)
    for (const secret of [
      'Bikefix Flagship',
      'TI-2026-88421',
      'Clara Rider',
      'SUP-MADISON',
      'Drawer A4 wholesale bin',
      'Workshop Servicing Guide',
      'Replaced hinge pin'
    ]) {
      expect(ciphertext).not.toContain(secret)
    }

    // Restore onto a completely wiped empty device via cloud decryption
    const decrypted = await E2EE.decrypt(ciphertext, pass)
    localFirst.resetState()
    const mergedClean = localFirst.mergeStatePayloads(localFirst.getPayloadFromState(), decrypted)
    localFirst.applyPayloadToState(mergedClean)
    const restored = localFirst.state

    // Assert EVERY individual Profile & Settings field
    expect(restored.profile.shopName).toBe('Bikefix Flagship')
    expect(restored.profile.shopId).toBe('shop_bikefix_flagship')
    expect(restored.profile.phone).toBe('+44 20 7946 0011')
    expect(restored.profile.email).toBe('team@bikefix.co.uk')
    expect(restored.profile.openingHours).toBe('Mon-Sat 08:30-18:00')
    expect(restored.profile.geohash).toBe('gcpvj0du')
    expect(restored.profile.lastPublicPublishAt).toBe(now - 500)
    expect(restored.selectedShopId).toBe('shop_bikefix_flagship')
    expect(restored.selectedShopPublicKey).toBe('pk_flagship_999')
    expect(restored.customerLocation).toEqual({
      geohash: 'gcpvj0du',
      autoUpdateOnVisit: true,
      autoDownloadNearby: true,
      radiusKm: 20,
      updatedAt: now - 400
    })
    expect(restored.selectedJobId).toBe('job_full_1')
    expect(restored.selectedYear).toBe(2026)
    expect(restored.showQuickLogOnStartup).toBe(true)
    expect(restored.backgroundSync).toBe(true)
    expect(restored.dayBoundaryMode).toBe('4am')
    expect(restored.allPreferences).toEqual({
      sortOrder: 'alphabetical',
      sortReverse: true,
      showStreak: true,
      showCount: false,
      showDuration: true,
      description: 'Full workshop backup prefs'
    })

    // Assert EVERY individual Bike field
    const bike = restored.bikes.find((b) => b.id === 'bike_full_1')
    expect(bike).toBeDefined()
    expect(bike.make).toBe('Brompton')
    expect(bike.model).toBe('T Line Urban')
    expect(bike.displayName).toBe('Brompton T Line Urban (Ti)')
    expect(bike.color).toBe('#c0c0c0')
    expect(bike.color2).toBe('#111111')
    expect(bike.frameNumber).toBe('TI-2026-88421')
    expect(bike.phone).toBe('+44 7700 900777')
    expect(bike.notes).toBe('Titanium frame, torque seat clamp to 5Nm')
    expect(bike.customer).toEqual({
      name: 'Clara Rider',
      phone: '+44 7700 900777',
      email: 'clara@example.com'
    })
    expect(bike.files).toEqual([{ name: 'frame-photo.jpg', url: 'https://bikefix.co.uk/img/frame.jpg' }])
    expect(bike.history[0]).toMatchObject({
      id: 'bh_1',
      date: '2026-10-15',
      title: 'Annual Hub Service',
      notes: 'Re-greased Sturmey hub',
      cost: 65,
      shop: 'Bikefix Flagship',
      jobId: 'job_prev_1',
      addedBy: 'Marcus Owner'
    })

    // Assert EVERY individual Part & PrivatePart field
    const part = restored.parts.find((p) => p.id === 'part_full_1')
    expect(part).toMatchObject({
      id: 'part_full_1',
      shopId: 'shop_bikefix_flagship',
      title: 'Shimano Ultegra Disc Pads',
      displayName: 'Ultegra Pads',
      category: 'Brakes - Disc',
      make: 'Shimano',
      model: 'L05A-RF',
      itemPrice: 19.5,
      labourPrice: 15,
      price: 34.5,
      jobDescription: 'Includes **pad bedding** and rotor wipe.',
      customerSelectable: true,
      weight: 45
    })
    expect(part.signature).toBeTruthy()
    expect(restored.privateParts.part_full_1).toMatchObject({
      partId: 'part_full_1',
      shopId: 'shop_bikefix_flagship',
      cost: 8.75,
      supplierId: 'SUP-MADISON',
      supplierPartNo: 'Y8PU98010',
      lastOrder: '2026-11-20',
      orderedBy: 'Marcus Owner',
      barcode: '4524667999111',
      internalNotes: 'Drawer A4 wholesale bin'
    })

    // Assert EVERY individual ShopPage field
    const page = restored.shopPages.find((sp) => sp.id === 'sp_full_1')
    expect(page).toMatchObject({
      id: 'sp_full_1',
      shopId: 'shop_bikefix_flagship',
      sourcePageId: 'legacy_home_99',
      url: '/servicing',
      title: 'Workshop Servicing Guide',
      content: '## Gold Service\n\nIncludes **full strip-down**.',
      contentFormat: 'markdown',
      image: 'https://bikefix.co.uk/img/service-1024.jpg',
      image512: 'https://bikefix.co.uk/img/service-512.jpg',
      imageThumb: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      tag: 'servicing',
      Weight: 5,
      published: true
    })
    expect(page.signature).toBeTruthy()

    // Assert EVERY individual Job field
    const job = restored.jobs.find((j) => j.id === 'job_full_1')
    expect(job).toMatchObject({
      id: 'job_full_1',
      name: 'Brompton T Line Gold Service',
      type: 'positive',
      description: 'Customer reports slight creak on folding hinge',
      category: 'Repair',
      colorTheme: '#ed6803',
      dailyTarget: 2,
      parentId: 'job_parent_0',
      parentDependency: 'blocks',
      createdByRole: 'customer',
      shopId: 'shop_bikefix_flagship',
      shopName: 'Bikefix Flagship',
      shopPublicKey: 'pk_flagship_999',
      ownerPublicKey: 'pk_customer_111',
      bike: 'bike_full_1',
      phone: '+44 7700 900777',
      email: 'clara@example.com',
      due: '2026-12-03',
      dueAtShop: '2026-12-02 17:00',
      Booked: 't1000',
      ToDo: 't1001',
      AwaitingParts: 't1002',
      Ready: 't1003',
      status: 'Ready',
      booking: {
        status: 'accepted',
        customerDropOffTime: '2026-12-01 09:00',
        shopConfirmedTime: '2026-12-01 09:30',
        rejectionReason: '',
        shopName: 'Bikefix Flagship',
        decidedAt: now - 200,
        decidedBy: 'Marcus Owner'
      },
      sharing: {
        docId: 'share_doc_abc',
        passphrase: 'job-share-secret',
        isOwner: true,
        readOnly: false
      }
    })
    expect(job.services.length).toBe(2)
    expect(job.services[0].qty).toBe(2)
    expect(job.services[1].hours).toBe(1.5)
    expect(job.logs['2026-11-29']).toMatchObject({
      count: 1,
      note: 'Replaced hinge pin & bled brakes',
      status: 'Ready'
    })
    expect(job.chat.m1.txt).toBe('Ready for pickup at 5pm')

    // Assert ALL 4 tombstone arrays backed up
    expect(restored.deletedBikeIds).toContain('bike_del_1')
    expect(restored.deletedPartIds).toContain('part_del_1')
    expect(restored.deletedShopPageIds).toContain('sp_del_1')
    expect(restored.deletedJobIds).toContain('job_del_1')

    // Also verify 4-bucket sharded LAN sync preserves every entity & field
    const buckets = localFirst.splitPayloadIntoBuckets(originalPayload)
    const reassembled = localFirst.assembleBucketsIntoPayload(buckets)
    expect(reassembled.bikes[0].frameNumber).toBe('TI-2026-88421')
    expect(reassembled.privateParts.part_full_1.barcode).toBe('4524667999111')
    expect(reassembled.shopPages[0].image512).toBe('https://bikefix.co.uk/img/service-512.jpg')
    expect(reassembled.jobs[0].booking.shopConfirmedTime).toBe('2026-12-01 09:30')
    expect(reassembled.jobs[0].dailyTarget).toBe(2)
    expect(reassembled.jobs[0].ownerPublicKey).toBe('pk_customer_111')
  })

  it('resolves all dedicated routes (/jobs/new, /parts, /pages, /jobs/:id, /profile) with trailing-slash normalization, deep-link prefill, and role guards', async () => {
    // 1. Verify route table & trailing-slash normalization
    expect(normalizePath('/')).toBe('/')
    expect(normalizePath('/parts/')).toBe('/parts')
    expect(normalizePath('/jobs/new///')).toBe('/jobs/new')

    expect(matchRoute('/').route.name).toBe('home')
    expect(matchRoute('/bike').route).toMatchObject({
      name: 'customer-home',
      meta: { section: 'jobs' }
    })
    expect(matchRoute('/people').route).toMatchObject({
      name: 'receptionist-home',
      meta: { section: 'jobs' }
    })
    expect(matchRoute('/jobs').route.name).toBe('jobs')
    expect(matchRoute('/jobs/').route.name).toBe('jobs')
    expect(matchRoute('/jobs/new').route.name).toBe('job-new')
    expect(matchRoute('/jobs/new/').route.meta).toEqual({ section: 'new-job' })
    expect(matchRoute('/jobs/job_abc123')).toMatchObject({
      route: { name: 'job' },
      params: { id: 'job_abc123' }
    })
    expect(matchRoute('/job/job_legacy_1')).toMatchObject({
      route: { name: 'job-legacy' },
      params: { id: 'job_legacy_1' }
    })
    expect(matchRoute('/parts').route).toMatchObject({ name: 'parts', meta: { section: 'parts' } })
    expect(matchRoute('/pages').route).toMatchObject({ name: 'pages', meta: { section: 'pages' } })
    expect(matchRoute('/sync').route.name).toBe('sync')
    expect(matchRoute('/profile').route.name).toBe('profile')
    expect(matchRoute('/login').route.name).toBe('login')
    // Dynamic CMS / storefront slugs fall back to home
    expect(matchRoute('/servicing').route.name).toBe('home')
    expect(matchRoute('/repairs').route.name).toBe('home')

    localFirst.setRole('shop', { displayName: 'Bike Shop Owner', shopName: 'Test Shop' })
    const bikeHomeRoute = matchRoute('/bike').route
    const renderBikeHome = await bikeHomeRoute.load()
    const bikeHomeEl = document.createElement('div')
    const bikeHomeApp = {}
    const cleanupBikeHome = renderBikeHome(
      bikeHomeEl,
      bikeHomeApp,
      {},
      bikeHomeRoute.meta
    )
    expect(localFirst.state.role).toBe('customer')
    expect(bikeHomeApp.user.role).toBe('customer')
    expect(bikeHomeEl.querySelector('.jobs-view')).not.toBeNull()
    expect(bikeHomeEl.querySelector('[data-testid="active-role-badge"]')).toBeNull()
    expect(bikeHomeEl.querySelector('[data-testid="btn-add-bike"]')).not.toBeNull()
    bikeHomeEl.querySelector('[data-testid="btn-add-bike"]').click()
    expect(bikeHomeEl.querySelector('[data-testid="add-bike-panel"]')).not.toBeNull()
    expect(
      bikeHomeEl
        .querySelector('[data-testid="jobs-list"]')
        .compareDocumentPosition(bikeHomeEl.querySelector('[data-testid="bikes-list-section"]')) & 4
    ).toBeTruthy()
    expect(
      bikeHomeEl
        .querySelector('[data-testid="bikes-list-section"]')
        .compareDocumentPosition(bikeHomeEl.querySelector('[data-testid="add-bike-panel"]')) & 4
    ).toBeTruthy()
    cleanupBikeHome?.()

    localFirst.setRole('shop', { displayName: 'Bike Shop Owner', shopName: 'Test Shop' })
    const peopleRoute = matchRoute('/people').route
    const renderPeopleHome = await peopleRoute.load()
    const peopleHomeEl = document.createElement('div')
    const peopleHomeApp = {}
    const cleanupPeopleHome = renderPeopleHome(
      peopleHomeEl,
      peopleHomeApp,
      {},
      peopleRoute.meta
    )
    expect(localFirst.state.role).toBe('receptionist')
    expect(peopleHomeApp.user.role).toBe('receptionist')
    expect(peopleHomeEl.querySelector('[data-testid="receptionist-inshop-panel"]')).not.toBeNull()
    cleanupPeopleHome?.()

    // 2. Bike Shop Owner: /jobs/new opens Create Job directly & prefills deep-link query params
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'part_dl_1',
      title: 'Hydraulic Bleed',
      itemPrice: 12,
      labourPrice: 28,
      customerSelectable: true
    })

    const newJobEl = document.createElement('div')
    const fakeApp = {
      route: {
        name: 'job-new',
        path: '/jobs/new',
        meta: { section: 'new-job' },
        query: {
          make: 'Brompton',
          model: 'T Line',
          dropoff: '2026-12-05 09:30',
          notes: 'Rear brake spongy',
          parts: 'part_dl_1'
        }
      }
    }
    const cleanupNew = renderJobsView(newJobEl, fakeApp, {}, { section: 'new-job' })
    expect(newJobEl.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()
    expect(newJobEl.querySelector('.jobs-header')).toBeNull()
    expect(newJobEl.querySelector('h1, h2')).toBeNull()
    expect(newJobEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    expect(newJobEl.querySelector('[data-testid="bikes-list-section"]')).toBeNull()
    expect(newJobEl.querySelector('#new-bike-make').value).toBe('Brompton')
    expect(newJobEl.querySelector('#new-bike-model').value).toBe('T Line')
    expect(newJobEl.querySelector('#new-job-dropoff-time').value).toBe('2026-12-05 09:30')
    expect(newJobEl.querySelector('#new-job-notes').value).toBe('Rear brake spongy')
    expect(newJobEl.querySelector('[data-testid="new-job-staged-parts"]').textContent).toContain(
      'Hydraulic Bleed'
    )
    newJobEl.querySelector('#btn-cancel-create').click()
    expect(newJobEl.querySelector('[data-testid="create-job-panel"]')).toBeNull()
    expect(newJobEl.querySelector('.jobs-header')).not.toBeNull()
    expect(newJobEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    cleanupNew()

    // 3. Bike Shop Owner: /parts opens Parts panel & /pages opens Shop Pages panel directly
    const partsEl = document.createElement('div')
    const cleanupParts = renderJobsView(partsEl, {}, {}, { section: 'parts' })
    expect(partsEl.querySelector('[data-testid="parts-catalogue-panel"]')).not.toBeNull()
    expect(partsEl.querySelector('.jobs-title')).toBeNull()
    cleanupParts()

    const pagesEl = document.createElement('div')
    const cleanupPages = renderJobsView(pagesEl, {}, {}, { section: 'pages' })
    expect(pagesEl.querySelector('[data-testid="shop-pages-panel"]')).not.toBeNull()
    expect(pagesEl.querySelector('.jobs-title')).toBeNull()
    cleanupPages()

    // Dedicated /desk-qr route opens Desk QR as its own page (not a modal popup)
    expect(matchRoute('/desk-qr').route).toMatchObject({
      name: 'desk-qr',
      meta: { section: 'desk-qr' }
    })
    const deskQrEl = document.createElement('div')
    const cleanupDeskQr = renderJobsView(deskQrEl, {}, {}, { section: 'desk-qr' })
    await new Promise((r) => setTimeout(r, 20))
    expect(deskQrEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).not.toBeNull()
    expect(deskQrEl.querySelector('.share-modal-backdrop')).toBeNull()
    expect(deskQrEl.querySelector('.jobs-title')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="desk-checkin-qr-svg"] svg')).not.toBeNull()
    deskQrEl.querySelector('[data-testid="btn-close-desk-checkin-modal"]').click()
    expect(deskQrEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    cleanupDeskQr()

    // 4. Customer visiting /parts, /pages, and /desk-qr gets helpful role notices (never blank screen)
    localFirst.setRole('customer', { displayName: 'Clara' })
    const custPartsEl = document.createElement('div')
    const cleanupCustParts = renderJobsView(custPartsEl, {}, {}, { section: 'parts' })
    expect(custPartsEl.querySelector('[data-testid="parts-catalogue-panel"]')).toBeNull()
    expect(custPartsEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
    expect(custPartsEl.querySelector('a[href="/jobs/new"]')).not.toBeNull()
    cleanupCustParts()

    const custPagesEl = document.createElement('div')
    const cleanupCustPages = renderJobsView(custPagesEl, {}, {}, { section: 'pages' })
    expect(custPagesEl.querySelector('[data-testid="shop-pages-panel"]')).toBeNull()
    expect(custPagesEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
    cleanupCustPages()

    const custDeskQrEl = document.createElement('div')
    const cleanupCustDeskQr = renderJobsView(custDeskQrEl, {}, {}, { section: 'desk-qr' })
    expect(custDeskQrEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).toBeNull()
    expect(custDeskQrEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
    cleanupCustDeskQr()
  })

  it('keeps global job-status navigation out of embedded JobsView panels', async () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_status_vis_1',
      name: 'Brompton C Line',
      status: 'ToDo'
    })

    // 1. Status categories now live in the global staff header, not inside JobsView.
    const shopJobsEl = document.createElement('div')
    const cleanupShopJobs = renderJobsView(shopJobsEl, {}, {}, { section: 'jobs' })
    expect(shopJobsEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="job-status-categories"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-status-filter]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-new-job"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-jobs-link"]')).toBeNull()

    expect(shopJobsEl.querySelector('[data-testid="btn-parts-catalogue"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-customers"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-shop-pages"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="nav-profile-pill"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="active-storage-pill"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="nav-options-pill"]')).toBeNull()

    // The Pages route opens directly and keeps the Jobs return link.
    const pagesEl = document.createElement('div')
    const cleanupPages = renderJobsView(pagesEl, {}, {}, { section: 'pages' })
    expect(pagesEl.querySelector('[data-testid="shop-pages-panel"]')).not.toBeNull()
    const pagesListNode = pagesEl.querySelector('[data-testid="shop-pages-list"]')
    const pagesFormNode = pagesEl.querySelector('[data-testid="shop-page-form"]')
    expect(pagesListNode).not.toBeNull()
    expect(pagesFormNode).not.toBeNull()
    expect(pagesListNode.compareDocumentPosition(pagesFormNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pagesEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(pagesEl.querySelector('[data-status-filter]')).toBeNull()
    expect(pagesEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    expect(pagesEl.querySelector('[data-testid="btn-new-job"]')).toBeNull()
    expect(pagesEl.querySelector('[data-testid="btn-jobs-link"]')).toBeNull()
    cleanupPages()

    cleanupShopJobs()

    // 2. Receptionist job lists do not render duplicate status categories inside JobsView.
    localFirst.setRole('receptionist', { displayName: 'Sam Desk' })
    const recJobsEl = document.createElement('div')
    const cleanupRecJobs = renderJobsView(recJobsEl, {}, {}, { section: 'jobs' })
    expect(recJobsEl.querySelector('[data-testid="receptionist-inshop-panel"]')).not.toBeNull()
    expect(recJobsEl.querySelector('[data-testid="job-status-categories"]')).toBeNull()
    expect(recJobsEl.querySelector('[data-status-filter]')).toBeNull()
    expect(recJobsEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    cleanupRecJobs()

    const recPartsEl = document.createElement('div')
    const cleanupRecParts = renderJobsView(recPartsEl, {}, {}, { section: 'parts' })
    expect(recPartsEl.querySelector('[data-testid="parts-catalogue-panel"]')).not.toBeNull()
    expect(recPartsEl.querySelector('[data-testid="receptionist-inshop-panel"]')).toBeNull()
    expect(recPartsEl.querySelector('[data-status-filter]')).toBeNull()
    expect(recPartsEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    cleanupRecParts()

    const recPagesEl = document.createElement('div')
    const cleanupRecPages = renderJobsView(recPagesEl, {}, {}, { section: 'pages' })
    expect(recPagesEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
    expect(recPagesEl.querySelector('[data-testid="receptionist-inshop-panel"]')).toBeNull()
    expect(recPagesEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    cleanupRecPages()

    // 3. Individual JobView (/job/:id) -> status pipeline IS shown
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    const jobDetailEl = document.createElement('div')
    const cleanupJobDetail = renderJobView(jobDetailEl, {}, { id: 'job_status_vis_1' })
    expect(jobDetailEl.querySelectorAll('[data-status-step]').length).toBe(7)
    cleanupJobDetail()

    // 4. Customer on /jobs/new -> Initial Status dropdown is hidden and saved job defaults to Booked
    localFirst.setRole('customer', { displayName: 'Clara' })
    const custNewEl = document.createElement('div')
    const cleanupCustNew = renderJobsView(custNewEl, {}, {}, { section: 'new-job' })
    expect(custNewEl.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()
    expect(custNewEl.querySelector('#new-job-status')).toBeNull()
    expect(custNewEl.querySelector('[data-status-filter]')).toBeNull()
    cleanupCustNew()
  })

  it('supports unpublished draft pages stored only in the owner encrypted private blob until published', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_draft_test_1',
      title: 'Safety Check',
      itemPrice: 0,
      labourPrice: 35,
      customerSelectable: true
    })

    // 1. Owner creates 1 published page and 1 unpublished private draft via JobsView (/pages)
    const jobsEl = document.createElement('div')
    const cleanupJobs = renderJobsView(jobsEl, {}, {}, { section: 'pages' })

    // Save published page (checkbox checked by default)
    expect(jobsEl.querySelector('[data-testid="shop-page-published"]').checked).toBe(true)
    jobsEl.querySelector('#shop-page-url').value = '/'
    jobsEl.querySelector('#shop-page-title').value = 'Public Workshop Info'
    jobsEl.querySelector('#shop-page-content').value = 'Open every day!'
    jobsEl.querySelector('[data-testid="btn-save-shop-page"]').click()
    await new Promise((r) => setTimeout(r, 80))

    // Uncheck Published and save private draft page
    jobsEl.querySelector('#shop-page-url').value = '/'
    jobsEl.querySelector('#shop-page-title').value = 'Secret Winter Sale Draft'
    jobsEl.querySelector('#shop-page-content').value = 'Half-price tuneups — internal draft only!'
    jobsEl.querySelector('[data-testid="shop-page-published"]').checked = false
    jobsEl.querySelector('[data-testid="btn-save-shop-page"]').click()
    await new Promise((r) => setTimeout(r, 80))

    // /pages lists BOTH pages, clearly marking the draft as Draft (Private)
    expect(jobsEl.textContent).toContain('1 published page(s) (1 private draft)')
    expect(jobsEl.textContent).toContain('Public Workshop Info')
    expect(jobsEl.textContent).toContain('Secret Winter Sale Draft')
    expect(jobsEl.querySelector('[data-testid="shop-page-draft-badge"]')?.textContent).toContain(
      'Draft (Private)'
    )

    // 2. Public shop bundle MUST EXCLUDE the draft completely; encrypted private blob MUST INCLUDE it!
    const publicBundle = await localFirst.buildPublicShopShareBundle()
    expect(publicBundle.pages.map((p) => p.title)).toEqual(['Public Workshop Info'])
    expect(JSON.stringify(publicBundle)).not.toContain('Secret Winter Sale Draft')
    expect(JSON.stringify(publicBundle)).not.toContain('Half-price tuneups')

    const privateBundle = await localFirst.buildPrivateShopShareBundle('draft-secret-pass')
    expect(privateBundle.ciphertext).not.toContain('Secret Winter Sale Draft')
    const decryptedPrivate = await localFirst.decryptPrivateShopShareBundle(
      privateBundle,
      'draft-secret-pass',
      publicBundle.ownerPublicKey
    )
    const decryptedDraft = decryptedPrivate.shopPages.find(
      (p) => p.title === 'Secret Winter Sale Draft'
    )
    expect(decryptedDraft).toBeDefined()
    expect(decryptedDraft.published).toBe(false)

    // 3. Owner previewing their own shop on HomeView sees BOTH published and draft (marked Draft (Private))
    localFirst.setSelectedShop('shop_camden_bikefix', publicBundle.ownerPublicKey)
    const ownerHome = document.createElement('div')
    const cleanupOwnerHome = renderHomeView(ownerHome, {
      getPublicShops(cb) {
        cb([publicBundle])
        return () => {}
      }
    })
    expect(ownerHome.textContent).toContain('Public Workshop Info')
    expect(ownerHome.textContent).toContain('Secret Winter Sale Draft')
    expect(ownerHome.querySelector('[data-testid="shop-page-draft-badge"]')?.textContent).toBe(
      'Draft (Private)'
    )
    cleanupOwnerHome()

    // 4. Deep-linking /pages?edit=<draftId> pre-loads the draft into the editor (with Published unchecked)
    const draftPage = localFirst
      .getShopPages('shop_camden_bikefix', [], { includeUnpublished: true })
      .find((p) => p.title === 'Secret Winter Sale Draft')
    const editDeepLinkEl = document.createElement('div')
    const cleanupEditDeepLink = renderJobsView(
      editDeepLinkEl,
      { route: { query: { edit: draftPage.id }, meta: { section: 'pages' } } },
      {},
      { section: 'pages' }
    )
    expect(editDeepLinkEl.querySelector('#shop-page-title').value).toBe('Secret Winter Sale Draft')
    expect(editDeepLinkEl.querySelector('[data-testid="shop-page-published"]').checked).toBe(false)
    editDeepLinkEl.querySelector('#shop-page-content').value =
      'Updated internal draft — still private!'
    editDeepLinkEl.querySelector('[data-testid="btn-save-shop-page"]').click()
    await new Promise((r) => setTimeout(r, 80))
    const stillDraft = localFirst
      .getShopPages('shop_camden_bikefix', [], { includeUnpublished: true })
      .find((p) => p.id === draftPage.id)
    expect(stillDraft.published).toBe(false)
    expect(stillDraft.content).toContain('Updated internal draft')
    cleanupEditDeepLink()

    // 5. Publishing the draft via the 1-click Publish button flips published -> true & includes it in shop_public!
    jobsEl
      .querySelector(`[data-action="toggle-shop-page-published"][data-page-id="${draftPage.id}"]`)
      .click()
    await new Promise((r) => setTimeout(r, 80))

    const publicBundleAfterPublish = await localFirst.buildPublicShopShareBundle()
    expect(publicBundleAfterPublish.pages.map((p) => p.title)).toContain('Secret Winter Sale Draft')
    cleanupJobs()

    // 6. Customer viewing the pre-publish bundle NEVER sees the draft; viewing post-publish bundle DOES see it
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Dana' })
    await localFirst.applyPublicShopBundleForCustomer(publicBundle)
    const custHomeBefore = document.createElement('div')
    const cleanupCustBefore = renderHomeView(custHomeBefore, {
      getPublicShops(cb) {
        cb([publicBundle])
        return () => {}
      }
    })
    expect(custHomeBefore.textContent).toContain('Public Workshop Info')
    expect(custHomeBefore.textContent).not.toContain('Secret Winter Sale Draft')
    cleanupCustBefore()

    await localFirst.applyPublicShopBundleForCustomer(publicBundleAfterPublish)
    const custHomeAfter = document.createElement('div')
    const cleanupCustAfter = renderHomeView(custHomeAfter, {
      getPublicShops(cb) {
        cb([publicBundleAfterPublish])
        return () => {}
      }
    })
    expect(custHomeAfter.textContent).toContain('Secret Winter Sale Draft')
    cleanupCustAfter()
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

  it('shows compact total-only prices for shop owner and receptionist, labeled non-zero breakdown for cyclists/mechanics, and omits £0.00', async () => {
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

    // 2. Cyclist (Customer): labeled breakdown omitting any £0.00 component, omitting price line if both £0.00,
    //    and showing only item name + price in picker tiles
    localFirst.setRole('customer', { displayName: 'Ben Cyclist' })
    localFirst.setSelectedShop(shopId)
    await localFirst.verifyAllForSelectedShop()
    const custEl = document.createElement('div')
    const cleanupCust = renderJobsView(custEl, {}, {}, { section: 'new-job' })
    const custBothTile = findPickerTile(custEl, 'data-part-id', 'p_both_nonzero')
    const custBoth = custBothTile?.querySelector('.part-picker-price')
    const custLabour = findPickerTile(custEl, 'data-part-id', 'p_labour_only')?.querySelector('.part-picker-price')
    const custPart = findPickerTile(custEl, 'data-part-id', 'p_part_only')?.querySelector('.part-picker-price')
    const custFree = findPickerTile(custEl, 'data-part-id', 'p_free_item')?.querySelector('.part-picker-price')

    expect(custBothTile?.querySelector('.part-picker-meta')).toBeNull()
    expect(custBothTile?.textContent).not.toContain('KMC-X11')
    expect(custBoth.textContent.trim()).toBe('Part £28.00 + Labour £12.00')
    expect(custLabour.textContent.trim()).toBe('Labour £25.00')
    expect(custLabour.textContent).not.toContain('£0.00')
    expect(custPart.textContent.trim()).toBe('Part £7.50')
    expect(custPart.textContent).not.toContain('£0.00')
    expect(custFree).toBeNull()
    cleanupCust()

    // 3. Mechanic: keeps labeled non-zero breakdown
    localFirst.setRole('mechanic', { displayName: 'Leo Wrench' })
    const mechEl = document.createElement('div')
    const cleanupMech = renderJobView(mechEl, {}, { id: 'job_price_fmt' })
    expect(
      findPickerTile(mechEl, 'data-detail-quick-add-part', 'p_both_nonzero')
        ?.querySelector('.part-picker-price')
        ?.textContent.trim()
    ).toBe('Part £28.00 + Labour £12.00')
    expect(
      findPickerTile(mechEl, 'data-detail-quick-add-part', 'p_labour_only')
        ?.querySelector('.part-picker-price')
        ?.textContent.trim()
    ).toBe('Labour £25.00')
    expect(
      findPickerTile(mechEl, 'data-detail-quick-add-part', 'p_part_only')
        ?.querySelector('.part-picker-price')
        ?.textContent.trim()
    ).toBe('Part £7.50')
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
          { partId: 'part_draft_chain', num: 2 },
          {
            type: 'other',
            title: 'Emergency cable',
            itemPrice: 3.5,
            labourPrice: 4,
            cost: 9876.54,
            num: 1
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
          { partId: 'part_draft_chain', num: 2 },
          {
            type: 'other',
            title: 'Emergency cable',
            itemPrice: 3.5,
            labourPrice: 4,
            num: 1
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
      setInput(el1, '#new-job-status', 'ToDo', 'change')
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
      expect(el2.querySelector('#new-job-status').value).toBe('ToDo')
      expect(el2.querySelector('#new-job-dropoff-time').value).toBe('Friday 09:30')
      expect(el2.querySelector('#new-job-notes').value).toBe('Rear gear cable frayed; code=99')
      expect(el2.querySelector('[data-testid="chk-triage-ebike_key"]').checked).toBe(true)

      const stagedText = el2.querySelector('[data-testid="new-job-staged-parts"]').textContent
      expect(stagedText).toContain('KMC X11 Chain')
      expect(stagedText).toContain('Schwalbe Inner Tube')
      expect(stagedText).toContain('Selected Parts (3)')

      // 4. Saving clears the #draft fragment and persists the restored job
      el2.querySelector('[data-testid="btn-save-new-job"]').click()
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

      // 5. Cancelling clears the #draft fragment too
      window.history.replaceState(null, '', '/jobs/new')
      const el3 = document.createElement('div')
      document.body.appendChild(el3)
      const cleanup3 = renderJobsView(el3, {}, {}, { section: 'new-job' })
      setInput(el3, '#new-bike-make', 'Canyon')
      expect(window.location.hash).toBe('#draft?make=Canyon')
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
      expect(headers).toEqual(['Item / Description', 'Qty / Hrs', 'Price', 'Line Total'])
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
          'AwaitingParts'
        )
      })
      await vi.waitFor(() => {
        expect(detailContainer.querySelector('[data-testid="job-awaiting-parts"]')).not.toBeNull()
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
})
