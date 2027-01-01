// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import jsQR from 'jsqr'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView, buildPrintableTicketHtml } from '../views/JobView.js'
import { renderInvoiceView, computeInvoiceTotals } from '../views/InvoiceView.js'
import { renderCustomersView } from '../views/CustomersView.js'
import { buildCustomerIndex, filterCustomersList, renderCustomersPanelHtml } from '../views/jobs/CustomersPanel.js'
import { matchRoute } from '../router/index.js'

describe('Jobs, Bikes, Roles & Routing — customers, booking, invoice & CSV', () => {
  beforeEach(() => {
    resetTestEnv()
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
      vi.useFakeTimers()
      try {
        searchEl.value = '900222'
        searchEl.dispatchEvent(new Event('input', { bubbles: true }))
        vi.advanceTimersByTime(120)
      } finally {
        vi.useRealTimers()
      }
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

      el.querySelector('[data-testid="btn-save-to-booked-job"]').click()
      await new Promise((r) => setTimeout(r, 40))

      // Customer added inline & linked to bike and job
      const savedCustomer = localFirst.getCustomers().find((c) => c.name === 'Priya Patel')
      expect(savedCustomer).toBeTruthy()
      const savedJob = localFirst.state.jobs.find((j) => j.name === 'Specialized Sirrus X')
      expect(savedJob).toBeTruthy()
      expect(savedJob.customerId).toBe(savedCustomer.id)
      expect(savedJob.status).toBe('Booked')
      expect(savedJob.sharing?.enabled).toBe(true)
      expect(localFirst.isSharedJobQueued(savedJob.id)).toBe(true)

      // No share modal on the create page — Save to Booked opens the job page instead
      // (no router in this harness, so JobsView re-renders the list as a fallback)
      expect(el.querySelector('[data-testid="share-job-modal"]')).toBeNull()

      // The job page carries the scannable Tracking QR for the customer
      const detailEl = document.createElement('div')
      const cleanupDetail = renderJobView(detailEl, {}, { id: savedJob.id })
      const detailSvg = detailEl.querySelector('[data-testid="job-detail-tracking-qr"] svg')
      expect(detailSvg).not.toBeNull()
      const expectedCustomerUrl = localFirst.getShareLinks(savedJob).customerUrl
      expect(expectedCustomerUrl).toContain('#share?col=')
      expect(expectedCustomerUrl).toContain('&ro=1&chat=1')
      expect(decodeSvgQr(detailSvg)).toBe(expectedCustomerUrl)
      cleanupDetail()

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
    shopEl.querySelector('[data-testid="btn-save-to-booked-job"]').click()
    cleanupShop()

    const ownShopJob = localFirst.state.jobs.find((j) => j.name === 'Brompton T Line')
    expect(ownShopJob).toBeTruthy()
    expect(ownShopJob.status).toBe('Booked')
    expect(ownShopJob.booking?.status).toBe('accepted')
    expect(ownShopJob.booking?.selfBooked).toBe(true)
    expect(Object.values(ownShopJob.chat || {}).map((m) => m.txt)).toContain(
      'Arrival time: Tomorrow 09:30'
    )

    const ownDetailEl = document.createElement('div')
    const cleanupOwnDetail = renderJobView(ownDetailEl, {}, { id: ownShopJob.id })
    expect(ownDetailEl.querySelector('[data-testid="shop-booking-decision-panel"]')).toBeNull()
    expect(ownDetailEl.querySelector('[data-testid="booking-section"]')).toBeNull()
    expect(ownDetailEl.querySelector('[data-testid="booking-decision-alert"]')).toBeNull()
    expect(ownDetailEl.textContent).toContain('Tomorrow 09:30')
    cleanupOwnDetail()

    // 2. Shop Owner temporarily switches to Customer role on the SAME device and books their own bike into their own shop
    localFirst.setRole('customer', { displayName: 'Marcus' })
    const selfCustEl = document.createElement('div')
    const cleanupSelfCust = renderJobsView(
      selfCustEl,
      {},
      { shopSlug: 'camden-cycles' },
      { section: 'new-job' }
    )
    selfCustEl.querySelector('#new-bike-make').value = 'Surly'
    selfCustEl.querySelector('#new-bike-model').value = 'Straggler'
    selfCustEl.querySelector('#new-job-dropoff-time').value = 'Friday 14:00'
    selfCustEl.querySelector('#btn-save-job').click()
    cleanupSelfCust()

    const selfOwnShopJob = localFirst.riderState.jobs.find((j) => j.name === 'Surly Straggler')
    expect(selfOwnShopJob.booking?.status).toBe('pending')
    expect(selfOwnShopJob.jobContext).toBe('personal')

    // 3. External customer booking into another shop STILL requires shop Accept/Reject review
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'External Rider' })
    const extCustEl = document.createElement('div')
    const cleanupExtCust = renderJobsView(
      extCustEl,
      { route: { query: { pk: 'pk_other_shop_123' } } },
      { shopSlug: 'other-workshop' },
      { section: 'new-job' }
    )
    extCustEl.querySelector('#new-bike-make').value = 'Trek'
    extCustEl.querySelector('#new-bike-model').value = 'Domane'
    extCustEl.querySelector('#new-job-dropoff-time').value = 'Monday 10:00'
    extCustEl.querySelector('#btn-save-job').click()
    cleanupExtCust()

    const extJob = localFirst.state.jobs.find((j) => j.name === 'Trek Domane')
    expect(extJob.booking?.status).toBe('pending')
    expect(extJob.booking?.selfBooked).toBeUndefined()

    localFirst.setRole('shop', { displayName: 'Other Owner', shopName: 'Other Workshop' })
    localFirst.workshopState.jobs.push({ ...JSON.parse(JSON.stringify(extJob)), jobContext: 'workshop' })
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
    const custBikesSeed = JSON.parse(JSON.stringify(localFirst.workshopState.bikes))
    localFirst.setRole('customer', { displayName: 'Rider' })
    localFirst.riderState.bikes = custBikesSeed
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

    // 3. /customers subdivides 200 customers into 12 prefix sets and updates in-place on drill-down/search/details
    const pageEl = document.createElement('div')
    document.body.appendChild(pageEl)
    const cleanupPage = renderCustomersView(pageEl, { router: { push: () => {} } })
    try {
      expect(pageEl.querySelector('[data-testid="customers-total-count"]').textContent).toBe('200')
      const topGroupBtns = pageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]')
      expect(topGroupBtns.length).toBe(12)
      expect(pageEl.querySelectorAll('.customer-item-card').length).toBe(0)

      const searchInputBefore = pageEl.querySelector('[data-testid="customers-search-input"]')
      // Drilling down into a prefix group updates in-place without recreating the search input
      topGroupBtns[0].click()
      expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)
      expect(pageEl.querySelector('[data-testid="customer-picker-breadcrumbs"]')).not.toBeNull()
      const level1GroupBtns = pageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]')
      expect(level1GroupBtns.length).toBeGreaterThan(0)
      expect(level1GroupBtns.length).toBeLessThanOrEqual(12)

      // Searching narrows in-place without recreating the search input element
      vi.useFakeTimers()
      try {
        searchInputBefore.value = '07700100157'
        searchInputBefore.dispatchEvent(new Event('input', { bubbles: true }))
        vi.advanceTimersByTime(120)
        expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)
        expect(pageEl.querySelectorAll('.customer-item-card').length).toBe(1)
        expect(pageEl.querySelector('[data-testid="customer-card-cust_scale_157"]')).not.toBeNull()

        // Expanding Bikes & Jobs details works via delegated handler in-place
        pageEl.querySelector('[data-testid="btn-customer-details-cust_scale_157"]').click()
        expect(pageEl.querySelector('[data-testid="customer-details-cust_scale_157"]')).not.toBeNull()
        expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)

        // Clearing search resets back to the 12 top-level prefix buttons in-place
        searchInputBefore.value = ''
        searchInputBefore.dispatchEvent(new Event('input', { bubbles: true }))
        vi.advanceTimersByTime(120)
        expect(pageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]').length).toBe(12)
        expect(pageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchInputBefore)
      } finally {
        vi.useRealTimers()
      }
    } finally {
      cleanupPage()
      pageEl.remove()
    }

    // 4. /jobs/new returning customer picker finds exact match among 200 customers using cached index
    vi.useFakeTimers()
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
      vi.advanceTimersByTime(150)
      const pickBtn = newJobEl.querySelector('[data-testid="pick-customer-cust_scale_157"]')
      expect(pickBtn).not.toBeNull()
      expect(pickBtn.textContent).toContain('Zara Patel')
      expect(pickBtn.textContent).toContain('Brompton P Line')
    } finally {
      cleanupNewJob()
      newJobEl.remove()
      vi.useRealTimers()
    }
  })

})
