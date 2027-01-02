// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import {
  subdivideCustomersByPrefix,
  resolveCustomerDrillState,
  renderGroupedCustomerResultsHtml,
  bindCustomerPickerNavigation
} from '../customerPicker.js'
import { buildCustomerIndex, filterCustomersList } from '../views/jobs/CustomersPanel.js'
import {
  collectBikeMakeSuggestions,
  filterBikeMakeSuggestions
} from '../views/jobs/customerIndex.js'
import { renderCustomersView } from '../views/CustomersView.js'
import { renderJobsView } from '../views/JobsView.js'

function makeCustomer(id, name, extra = {}) {
  return {
    id,
    name,
    phone: extra.phone || '',
    email: extra.email || '',
    notes: extra.notes || ''
  }
}

describe('Customer 12-Set Prefix Drill-Down Picker', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('renders 6 or fewer customers directly as a leaf without group buttons', () => {
    const customers = [
      makeCustomer('c1', 'Zara Patel'),
      makeCustomer('c2', 'Alice Brown'),
      makeCustomer('c3', 'Mike Chen'),
      makeCustomer('c4', 'Ben Davis'),
      makeCustomer('c5', 'Cara Evans'),
      makeCustomer('c6', 'Dan Foster')
    ]
    const state = subdivideCustomersByPrefix(customers)
    expect(state.isLeaf).toBe(true)
    expect(state.groups).toEqual([])
    expect(state.items.map((c) => c.name)).toEqual([
      'Alice Brown',
      'Ben Davis',
      'Cara Evans',
      'Dan Foster',
      'Mike Chen',
      'Zara Patel'
    ])
  })

  it('subdivides 12+ distinct customers into 12 balanced sets with clean minimal distinguishing name prefixes', () => {
    const names = [
      'Aaron Adams',
      'Alice Baker',
      'Ben Clark',
      'Cara Davies',
      'Clara Evans',
      'Colin Fox',
      'Dan Green',
      'Elena Hall',
      'Fiona Irwin',
      'Gemma Jones',
      'George Kelly',
      'Hannah Lee',
      'Ian Moore',
      'Jack Nash',
      'Kate Osei',
      'Liam Patel',
      'Maya Quinn',
      'Noah Reed',
      'Owen Scott',
      'Priya Shaw',
      'Quinn Taylor',
      'Ruby Upton',
      'Sam Vance',
      'Sarah Ward',
      'Tara White',
      'Uma Wood',
      'Victor Young',
      'Wendy Zhang',
      'Xander Zhou',
      'Zara Patel'
    ]
    const customers = names.map((n, i) => makeCustomer(`c_${i}`, n))
    const state = subdivideCustomersByPrefix(customers)

    expect(state.isLeaf).toBe(false)
    expect(state.groups.length).toBe(12)

    // Every customer is accounted for exactly once in sorted order
    const flattened = state.groups.flatMap((g) => g.items.map((c) => c.name))
    expect(flattened.length).toBe(names.length)
    expect(flattened).toEqual([...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())))

    // Group labels must be non-empty, distinct, and have no trailing spaces
    const labels = state.groups.map((g) => g.label)
    expect(new Set(labels).size).toBe(12)
    labels.forEach((lbl) => {
      expect(lbl.trim()).toBe(lbl)
      expect(lbl.length).toBeGreaterThan(0)
    })

    // With 30 well-spaced names across A-Z, boundaries nudge to clean 1-letter prefixes
    expect(labels[0].startsWith('A')).toBe(true)
    expect(labels[labels.length - 1].includes('Zara')).toBe(true)
  })

  it('uses longer prefixes automatically when names share initial characters or words', () => {
    const customers = [
      'Sam',
      'Sam Adams',
      'Sam Baker',
      'Sam Clark',
      'Sam Davis',
      'Sam Evans',
      'Sam Fox',
      'Sam Green',
      'Sam Hall',
      'Sam Irwin',
      'Sam Jones',
      'Sam Kelly',
      'Sam Lee',
      'Sam Moore',
      'Sam Nash',
      'Sam Osei',
      'Sam Patel',
      'Sam Quinn'
    ].map((n, i) => makeCustomer(`sam_${i}`, n))

    const state = subdivideCustomersByPrefix(customers)
    expect(state.isLeaf).toBe(false)
    expect(state.groups.length).toBeLessThanOrEqual(12)
    expect(state.groups.length).toBeGreaterThan(1)
    // No label should end with an ugly trailing space or collide with its neighbor
    state.groups.forEach((g) => {
      expect(g.label).not.toMatch(/\s$/)
      expect(g.label).toContain('Sam')
    })
    expect(new Set(state.groups.map((g) => g.label)).size).toBe(state.groups.length)
    expect(state.groups[0].label).toMatch(/^Sam\b/)
    expect(state.groups[0].items[0].name).toBe('Sam')
  })

  it('keeps identical customer names together in one bucket and falls back to leaf if all names match', () => {
    const identical = Array.from({ length: 10 }, (_, i) =>
      makeCustomer(`dup_${i}`, 'John Smith', { phone: `07700 90000${i}` })
    )
    const allSame = subdivideCustomersByPrefix(identical)
    expect(allSame.isLeaf).toBe(true)
    expect(allSame.items.length).toBe(10)

    // Mixed: 8 identical John Smiths + 10 other names -> John Smith must not be split across buckets
    const mixed = [
      ...identical.slice(0, 8),
      makeCustomer('a1', 'Alice Adams'),
      makeCustomer('b1', 'Ben Brown'),
      makeCustomer('c1', 'Cara Clark'),
      makeCustomer('d1', 'Dan Davis'),
      makeCustomer('e1', 'Eva Evans'),
      makeCustomer('k1', 'Kate King'),
      makeCustomer('l1', 'Liam Lee'),
      makeCustomer('m1', 'Maya Moore'),
      makeCustomer('n1', 'Noah Nash'),
      makeCustomer('o1', 'Owen Osei')
    ]
    const mixedState = subdivideCustomersByPrefix(mixed)
    expect(mixedState.isLeaf).toBe(false)
    const bucketsWithJohn = mixedState.groups.filter((g) =>
      g.items.some((c) => c.name === 'John Smith')
    )
    expect(bucketsWithJohn.length).toBe(1)
    expect(bucketsWithJohn[0].items.filter((c) => c.name === 'John Smith').length).toBe(8)
  })

  it('supports recursive multi-level drill-down, breadcrumbs, selected highlight, and deletion recovery', () => {
    const customers = Array.from({ length: 72 }, (_, i) => {
      const letter = String.fromCharCode(65 + (i % 26))
      const second = String.fromCharCode(97 + Math.floor(i / 26))
      return makeCustomer(`c_${i}`, `${letter}${second} Customer ${i}`)
    })

    const container = document.createElement('div')
    let path = []
    const selectedId = 'c_12'

    const rerender = () => {
      container.innerHTML = renderGroupedCustomerResultsHtml(
        customers,
        (c) => `<div class="cust-row" data-id="${c.id}">${c.name}</div>`,
        { drillPath: path, selectedCustomerId: selectedId }
      )
      bindCustomerPickerNavigation(
        container,
        () => path,
        (nextPath) => {
          path = nextPath
          rerender()
        }
      )
    }

    rerender()

    // Depth 0: 12 prefix buttons, 1 of which highlights the selected customer
    const depth0Btns = container.querySelectorAll('[data-testid="customer-picker-group-btn"]')
    expect(depth0Btns.length).toBe(12)
    const selectedGroupBtns = container.querySelectorAll('.part-picker-cat-btn-selected')
    expect(selectedGroupBtns.length).toBe(1)
    expect(selectedGroupBtns[0].textContent).toContain('selected')

    // Click the highlighted group -> drills down to depth 1 (6 customers = leaf, <= maxLeafItems)
    selectedGroupBtns[0].click()
    expect(path.length).toBe(1)
    const crumbs1 = container.querySelectorAll('[data-customer-crumb-depth]')
    expect(crumbs1.length).toBe(2)
    expect(crumbs1[0].textContent).toBe('All')

    // Depth 1 is already a leaf (<= 6 customers) containing c_12
    expect(container.querySelector(`[data-id="${selectedId}"]`)).not.toBeNull()

    // Clicking "All" breadcrumb returns to root 12 buttons
    container.querySelector('[data-customer-crumb-depth="-1"]').click()
    expect(path).toEqual([])
    expect(container.querySelectorAll('[data-testid="customer-picker-group-btn"]').length).toBe(12)

    // Deleting every customer in a drilled path gracefully recovers to parent/root
    const staleState = resolveCustomerDrillState(customers, [
      { startKey: 'zzz_missing_1', endKey: 'zzz_missing_2', label: 'Zzz' }
    ])
    expect(staleState.effectivePath).toEqual([])
    expect(staleState.groups.length).toBe(12)
  })

  it('recalculates the 12 prefix sets on the fly while searching across customer details and bikes in both /jobs/new and /customers', () => {
    const firstNames = [
      'Aaron',
      'Bella',
      'Callum',
      'Daisy',
      'Ethan',
      'Freya',
      'Gavin',
      'Holly',
      'Isaac',
      'Jade',
      'Kieran',
      'Luna',
      'Mason',
      'Nora',
      'Oscar',
      'Poppy',
      'Quinn',
      'Rowan',
      'Sienna',
      'Theo',
      'Una',
      'Victor',
      'Willow',
      'Zara'
    ]
    const customers = []
    const bikes = []
    const now = Date.now()

    firstNames.forEach((fn, i) => {
      const cid = `cust_bike_${i}`
      const isBrompton = i < 18 // 18 customers own Brompton bikes, 6 own Trek bikes
      customers.push({
        id: cid,
        name: `${fn} Rider`,
        phone: `07700 200${String(i).padStart(3, '0')}`,
        email: `${fn.toLowerCase()}@example.com`,
        notes: '',
        createdAt: now - i * 1000,
        updatedAt: now - i * 1000
      })
      bikes.push({
        id: `bike_pick_${i}`,
        customerId: cid,
        make: isBrompton ? 'Brompton' : 'Trek',
        model: isBrompton ? (i === 17 ? 'T Line Titanium' : 'C Line') : 'Domane SL',
        bikeType: isBrompton ? 'Folding' : 'Road',
        frameNumber: `FR-B-${100 + i}`,
        notes: i === 17 ? 'Gold chainring upgrade' : '',
        phone: `07700 200${String(i).padStart(3, '0')}`,
        customer: { name: `${fn} Rider` },
        updatedAt: now - i * 100
      })
    })

    localFirst.applyPayloadToState({
      version: 3,
      role: 'receptionist',
      profile: { displayName: 'Jo Desk', shopName: 'Prefix Cycles', shopId: 'prefix_cycles' },
      customers,
      bikes,
      jobs: []
    })
    localFirst.saveState(true)

    // Verify multi-token customer + bike search and bike notes search
    const idx = buildCustomerIndex(localFirst.getCustomers(), localFirst.state.bikes, [])
    expect(filterCustomersList(localFirst.getCustomers(), 'brompton', idx).length).toBe(18)
    expect(filterCustomersList(localFirst.getCustomers(), 'trek', idx).length).toBe(6)
    expect(filterCustomersList(localFirst.getCustomers(), 'rowan brompton', idx).map((c) => c.id)).toEqual([
      'cust_bike_17'
    ])
    expect(filterCustomersList(localFirst.getCustomers(), 'gold chainring', idx).map((c) => c.id)).toEqual([
      'cust_bike_17'
    ])

    // 1. New Job customer picker (/jobs/new)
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
      // New-job picker starts empty until the user types at least 2 characters.
      const resultsEl = newJobEl.querySelector('[data-testid="new-job-customer-results"]')
      expect(
        resultsEl.querySelectorAll('[data-testid="customer-picker-group-btn"]').length
      ).toBe(0)
      expect(resultsEl.querySelectorAll('[data-action="pick-existing-customer"]').length).toBe(0)

      const searchInput = newJobEl.querySelector('[data-testid="new-job-customer-search"]')
      const nameInput = newJobEl.querySelector('#new-customer-name')
      nameInput.value = 'Rowan Rider'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      expect(searchInput.value).toBe('Rowan Rider')
      expect(
        resultsEl.querySelector('[data-testid="pick-customer-cust_bike_17"]')
      ).not.toBeNull()
      expect(resultsEl.querySelectorAll('[data-action="pick-existing-customer"]').length).toBe(1)

      const phoneInput = newJobEl.querySelector('#new-customer-phone')
      phoneInput.value = '07700 200017'
      phoneInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      expect(searchInput.value).toBe('07700 200017')
      expect(resultsEl.querySelectorAll('[data-action="pick-existing-customer"]').length).toBe(1)

      const emailInput = newJobEl.querySelector('#new-customer-email')
      emailInput.value = 'rowan@example.com'
      emailInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      expect(searchInput.value).toBe('rowan@example.com')
      expect(resultsEl.querySelectorAll('[data-action="pick-existing-customer"]').length).toBe(1)

      // Search "Brompton" displays all 18 matching customers directly.
      searchInput.value = 'Brompton'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      const bromptonRows = newJobEl.querySelectorAll(
        '[data-testid="new-job-customer-results"] [data-action="pick-existing-customer"]'
      )
      expect(bromptonRows.length).toBe(18)
      expect(
        newJobEl.querySelector('[data-testid="customer-picker-breadcrumbs"]')
      ).toBeNull()
      const rowanPickBtn = newJobEl.querySelector('[data-testid="pick-customer-cust_bike_17"]')
      expect(rowanPickBtn).not.toBeNull()
      expect(rowanPickBtn.textContent).toContain('Rowan Rider')
      expect(rowanPickBtn.textContent).toContain('Brompton T Line Titanium')

      // Search "Trek" (6 matches) -> shows all 6 directly.
      searchInput.value = 'Trek'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      expect(
        newJobEl.querySelectorAll(
          '[data-testid="new-job-customer-results"] [data-testid="customer-picker-group-btn"]'
        ).length
      ).toBe(0)
      expect(
        newJobEl.querySelectorAll(
          '[data-testid="new-job-customer-results"] .customer-picker-option:not([hidden])'
        ).length
      ).toBe(6)

      // Pick Zara Rider (Trek Domane SL) -> populates form fields and hides customer search box
      newJobEl.querySelector('[data-testid="pick-customer-cust_bike_23"]').click()
      expect(newJobEl.querySelector('#new-customer-name').value).toBe('Zara Rider')
      expect(newJobEl.querySelector('#new-bike-make').value).toBe('Trek')
      expect(newJobEl.querySelector('#new-bike-model').value).toBe('Domane SL')
      expect(newJobEl.querySelector('[data-testid="new-job-customer-search"]')).toBeNull()
    } finally {
      cleanupNewJob()
      newJobEl.remove()
      vi.useRealTimers()
    }

    // 2. Customers Directory (/customers)
    const custPageEl = document.createElement('div')
    document.body.appendChild(custPageEl)
    const cleanupCustPage = renderCustomersView(custPageEl, { router: { push: () => {} } })
    try {
      const searchEl = custPageEl.querySelector('[data-testid="customers-search-input"]')
      expect(
        custPageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]').length
      ).toBe(12)

      // Search by bike ("Brompton") recalculates prefix buttons in-place without recreating input
      vi.useFakeTimers()
      try {
        searchEl.value = 'Brompton'
        searchEl.dispatchEvent(new Event('input', { bubbles: true }))
        vi.advanceTimersByTime(120)
      } finally {
        vi.useRealTimers()
      }
      expect(custPageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchEl)
      const dirBromptonBtns = custPageEl.querySelectorAll('[data-testid="customer-picker-group-btn"]')
      expect(dirBromptonBtns.length).toBeLessThanOrEqual(12)
      expect(dirBromptonBtns.length).toBeGreaterThan(0)

      // Drill down into last group -> renders customer cards including Rowan Rider
      dirBromptonBtns[dirBromptonBtns.length - 1].click()
      expect(custPageEl.querySelector('[data-testid="customers-search-input"]')).toBe(searchEl)
      const rowanCard = custPageEl.querySelector('[data-testid="customer-card-cust_bike_17"]')
      expect(rowanCard).not.toBeNull()
      expect(rowanCard.textContent).toContain('Brompton T Line Titanium')
    } finally {
      cleanupCustPage()
      custPageEl.remove()
    }
  })

  it('auto-selects a single bike when choosing a customer on /jobs/new, and presents bike options when a customer owns multiple bikes', async () => {
    localFirst.setRole('receptionist', { displayName: 'Jo Desk', shopName: 'Camden Cycles' })

    const cSingle = await localFirst.saveCustomer({
      id: 'cust_one_bike',
      name: 'Alice Solo',
      phone: '07700 900111',
      email: 'alice@example.com'
    })
    const bSingle = await localFirst.saveBike({
      id: 'bike_solo_1',
      customerId: cSingle.id,
      make: 'Brompton',
      model: 'C Line',
      color: '#1e88e5',
      phone: cSingle.phone,
      customer: { name: cSingle.name, phone: cSingle.phone, email: cSingle.email }
    })

    const cMulti = await localFirst.saveCustomer({
      id: 'cust_multi_bike',
      name: 'Ben Fleet',
      phone: '07700 900222',
      email: 'ben@example.com'
    })
    const bMulti1 = await localFirst.saveBike({
      id: 'bike_fleet_1',
      customerId: cMulti.id,
      make: 'Trek',
      model: 'Domane SL',
      color: '#e53935',
      frameNumber: 'TRK-101',
      phone: cMulti.phone,
      customer: { name: cMulti.name, phone: cMulti.phone, email: cMulti.email }
    })
    const bMulti2 = await localFirst.saveBike({
      id: 'bike_fleet_2',
      customerId: cMulti.id,
      make: 'Surly',
      model: 'Straggler',
      color: '#43a047',
      frameNumber: 'SRL-202',
      phone: cMulti.phone,
      customer: { name: cMulti.name, phone: cMulti.phone, email: cMulti.email }
    })

    const cNone = await localFirst.saveCustomer({
      id: 'cust_no_bike',
      name: 'Cara Walkin',
      phone: '07700 900333'
    })

    // 1. Selecting from the customer picker in Create New Job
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
      // Customer with 1 bike: auto-selected, no multi-bike chooser shown, Find a customer hidden
      const searchInput = newJobEl.querySelector('[data-testid="new-job-customer-search"]')
      expect(searchInput).not.toBeNull()
      searchInput.value = 'Alice Solo'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      expect(newJobEl.querySelector(`[data-testid="pick-customer-${cSingle.id}"]`)).not.toBeNull()
      newJobEl.querySelector(`[data-testid="pick-customer-${cSingle.id}"]`).click()
      expect(newJobEl.querySelector('#new-customer-name').value).toBe('Alice Solo')
      expect(newJobEl.querySelector('#new-job-bike-select').value).toBe(bSingle.id)
      expect(newJobEl.querySelector('#new-bike-make').value).toBe('Brompton')
      expect(newJobEl.querySelector('#new-bike-model').value).toBe('C Line')
      expect(newJobEl.querySelector('[data-testid="customer-bike-options"]')).toBeNull()
      expect(newJobEl.querySelector('[data-testid="new-job-customer-search"]')).toBeNull()

      // Switching to customer with 2 bikes via the picker
      newJobEl.querySelector('[data-testid="btn-new-customer-inline"]').click()
      const searchInput2 = newJobEl.querySelector('[data-testid="new-job-customer-search"]')
      expect(searchInput2).not.toBeNull()
      searchInput2.value = 'Ben'
      searchInput2.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      newJobEl.querySelector(`[data-testid="pick-customer-${cMulti.id}"]`).click()

      expect(newJobEl.querySelector('#new-customer-name').value).toBe('Ben Fleet')
      expect(newJobEl.querySelector('#new-job-bike-select').value).toBe('')
      expect(newJobEl.querySelector('#new-bike-make').value).toBe('')
      expect(newJobEl.querySelector('#new-bike-model').value).toBe('')

      const bikeOptions = newJobEl.querySelector('[data-testid="customer-bike-options"]')
      expect(bikeOptions).not.toBeNull()
      const opt1 = bikeOptions.querySelector(`[data-testid="pick-customer-bike-${bMulti1.id}"]`)
      const opt2 = bikeOptions.querySelector(`[data-testid="pick-customer-bike-${bMulti2.id}"]`)
      const optNew = bikeOptions.querySelector('[data-testid="pick-customer-bike-new"]')
      expect(opt1).not.toBeNull()
      expect(opt2).not.toBeNull()
      expect(optNew).not.toBeNull()
      expect(opt1.textContent).toContain('Trek Domane SL')
      expect(opt1.textContent).toContain('#TRK-101')
      expect(opt2.textContent).toContain('Surly Straggler')
      expect(opt1.getAttribute('aria-pressed')).toBe('false')
      expect(opt2.getAttribute('aria-pressed')).toBe('false')
      expect(optNew.getAttribute('aria-pressed')).toBe('false')

      // Choosing one of the customer's bikes selects it and fills fields
      opt2.click()
      expect(newJobEl.querySelector('#new-job-bike-select').value).toBe(bMulti2.id)
      expect(newJobEl.querySelector('#new-bike-make').value).toBe('Surly')
      expect(newJobEl.querySelector('#new-bike-model').value).toBe('Straggler')
      expect(
        newJobEl
          .querySelector(`[data-testid="pick-customer-bike-${bMulti2.id}"]`)
          .getAttribute('aria-pressed')
      ).toBe('true')
      expect(
        newJobEl
          .querySelector(`[data-testid="pick-customer-bike-${bMulti1.id}"]`)
          .getAttribute('aria-pressed')
      ).toBe('false')

      // Switching to "+ Add a New Bike" clears bike selection
      newJobEl.querySelector('[data-testid="pick-customer-bike-new"]').click()
      expect(newJobEl.querySelector('#new-job-bike-select').value).toBe('')
      expect(newJobEl.querySelector('#new-bike-make').value).toBe('')
      expect(newJobEl.querySelector('#new-bike-model').value).toBe('')
      expect(
        newJobEl.querySelector('[data-testid="pick-customer-bike-new"]').getAttribute('aria-pressed')
      ).toBe('true')

      // Switching to customer with 0 bikes hides multi-bike chooser and saved-bike dropdown
      newJobEl.querySelector('[data-testid="btn-new-customer-inline"]').click()
      const searchInput3 = newJobEl.querySelector('[data-testid="new-job-customer-search"]')
      expect(searchInput3).not.toBeNull()
      searchInput3.value = 'Cara'
      searchInput3.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      newJobEl.querySelector(`[data-testid="pick-customer-${cNone.id}"]`).click()
      expect(newJobEl.querySelector('#new-customer-name').value).toBe('Cara Walkin')
      expect(newJobEl.querySelector('[data-testid="customer-bike-options"]')).toBeNull()
      expect(newJobEl.querySelector('[data-testid="new-job-customer-search"]')).toBeNull()
      expect(newJobEl.querySelector('#new-job-bike-select')).toBeNull()
    } finally {
      cleanupNewJob()
      newJobEl.remove()
      vi.useRealTimers()
    }

    // 2. Booking in from /customers only appends &bike= when the customer has a single bike
    const routes = []
    const custEl = document.createElement('div')
    const cleanupCust = renderCustomersView(custEl, { router: { push: (u) => routes.push(u) } })
    try {
      custEl.querySelector(`[data-testid="btn-book-in-customer-${cSingle.id}"]`).click()
      custEl.querySelector(`[data-testid="btn-book-in-customer-${cMulti.id}"]`).click()
      expect(routes[0]).toBe(`/jobs/new?customer=${cSingle.id}&bike=${bSingle.id}`)
      expect(routes[1]).toBe(`/jobs/new?customer=${cMulti.id}`)
    } finally {
      cleanupCust()
    }

    // 3. Navigating directly to /jobs/new?customer=<multi> shows bike options unselected and saves the chosen bike
    window.history.replaceState(null, '', `/jobs/new?customer=${cMulti.id}`)
    const directEl = document.createElement('div')
    const cleanupDirect = renderJobsView(
      directEl,
      { route: { query: { customer: cMulti.id } }, router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      expect(directEl.querySelector('#new-job-bike-select').value).toBe('')
      expect(directEl.querySelector('[data-testid="customer-bike-options"]')).not.toBeNull()
      expect(
        directEl.querySelectorAll('[data-testid="customer-bike-options"] [data-action="pick-customer-bike"]')
          .length
      ).toBe(3)
      directEl.querySelector(`[data-testid="pick-customer-bike-${bMulti1.id}"]`).click()
      expect(directEl.querySelector('#new-bike-make').value).toBe('Trek')
      expect(directEl.querySelector('#new-bike-model').value).toBe('Domane SL')
      directEl.querySelector('[data-testid="btn-save-to-todo-job"]').click()
      const savedJob = localFirst.state.jobs.find((j) => j.bike === bMulti1.id)
      expect(savedJob).toBeDefined()
      expect(savedJob.customerId).toBe(cMulti.id)
      expect(savedJob.name).toBe('Trek Domane SL')
    } finally {
      cleanupDirect()
    }
  })

  it('requires 2+ characters, debounces rapid typing, and progressively renders 50 matches at a time on /jobs/new', () => {
    const customers = Array.from({ length: 130 }, (_, i) => ({
      id: `cust_win_${String(i).padStart(3, '0')}`,
      // Intentionally reverse order so we verify pre-sorting in buildCustomerIndex()
      name: `Cyclist ${String(129 - i).padStart(3, '0')}`,
      phone: `07700 300${String(i).padStart(3, '0')}`,
      email: `cyclist${129 - i}@example.com`,
      notes: ''
    }))
    // Add one distinct customer to test debounce cancellation
    customers.push({
      id: 'cust_win_special',
      name: 'Unique Rider',
      phone: '07700 999888',
      email: 'unique@example.com',
      notes: ''
    })

    localFirst.applyPayloadToState({
      version: 3,
      role: 'receptionist',
      profile: { displayName: 'Jo Desk', shopName: 'Window Cycles', shopId: 'window_cycles' },
      customers,
      bikes: [],
      jobs: []
    })
    localFirst.saveState(true)

    vi.useFakeTimers()
    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobsView(
      el,
      { router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      const searchInput = el.querySelector('[data-testid="new-job-customer-search"]')
      const resultsEl = el.querySelector('[data-testid="new-job-customer-results"]')
      const getRows = () => resultsEl.querySelectorAll('[data-action="pick-existing-customer"]')

      // 1. Empty query renders 0 rows and no hint
      expect(getRows().length).toBe(0)
      expect(resultsEl.querySelector('[data-testid="new-job-customer-min-chars-hint"]')).toBeNull()

      // 1-character query immediately renders 0 rows and shows the minimum-characters hint
      searchInput.value = 'C'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      expect(getRows().length).toBe(0)
      expect(resultsEl.querySelector('[data-testid="new-job-customer-min-chars-hint"]')).not.toBeNull()

      // 2. Rapid keystrokes within < 100ms are debounced; only the latest query renders
      searchInput.value = 'Cyclist'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(50)
      expect(getRows().length).toBe(0)
      searchInput.value = 'Unique'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(99)
      expect(getRows().length).toBe(0)
      vi.advanceTimersByTime(2)
      expect(getRows().length).toBe(1)
      expect(resultsEl.querySelector('[data-testid="pick-customer-cust_win_special"]')).not.toBeNull()

      // 3. Matching 130 customers renders first 50 in sorted order with a "50 of 130" footer hint
      searchInput.value = 'Cyclist'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      const firstBatch = getRows()
      expect(firstBatch.length).toBe(50)
      expect(firstBatch[0].textContent).toContain('Cyclist 000')
      expect(firstBatch[49].textContent).toContain('Cyclist 049')
      const hint1 = resultsEl.querySelector('[data-testid="new-job-customer-more-hint"]')
      expect(hint1).not.toBeNull()
      expect(hint1.textContent).toContain('50 of 130')

      // 4. Scrolling near bottom appends the next 50 rows, then the final 30 and removes the hint
      Object.defineProperty(resultsEl, 'clientHeight', { value: 260, configurable: true })
      Object.defineProperty(resultsEl, 'scrollHeight', { value: 1000, configurable: true })
      resultsEl.scrollTop = 750
      resultsEl.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(32)
      expect(getRows().length).toBe(100)
      expect(getRows()[99].textContent).toContain('Cyclist 099')
      expect(resultsEl.querySelector('[data-testid="new-job-customer-more-hint"]').textContent).toContain('100 of 130')

      resultsEl.scrollTop = 800
      resultsEl.dispatchEvent(new Event('scroll'))
      vi.advanceTimersByTime(32)
      expect(getRows().length).toBe(130)
      expect(getRows()[129].textContent).toContain('Cyclist 129')
      expect(resultsEl.querySelector('[data-testid="new-job-customer-more-hint"]')).toBeNull()

      // 5. Clearing back below 2 chars immediately clears results without waiting for debounce
      searchInput.value = ''
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      expect(getRows().length).toBe(0)
      expect(resultsEl.innerHTML).toBe('')
    } finally {
      cleanup()
      el.remove()
      vi.useRealTimers()
    }
  })

  it('scopes #new-job-bike-select to the selected customer in workshop mode and own bikes in rider mode', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner' })

    const c1 = await localFirst.saveCustomer({ id: 'cust_scope_1', name: 'Sam Rider', phone: '07700 100001' })
    const c2 = await localFirst.saveCustomer({ id: 'cust_scope_2', name: 'Pat Commuter', phone: '07700 100002' })
    const b1 = await localFirst.saveBike({
      id: 'bike_scope_1',
      customerId: c1.id,
      make: 'Brompton',
      model: 'P Line',
      customer: { name: c1.name, phone: c1.phone }
    })
    const b2 = await localFirst.saveBike({
      id: 'bike_scope_2',
      customerId: c2.id,
      make: 'Trek',
      model: 'FX 3',
      customer: { name: c2.name, phone: c2.phone }
    })

    // Workshop mode: before selecting a customer, #new-job-bike-select is NOT rendered
    vi.useFakeTimers()
    const shopEl = document.createElement('div')
    document.body.appendChild(shopEl)
    const cleanupShop = renderJobsView(
      shopEl,
      { router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      expect(shopEl.querySelector('#new-job-bike-select')).toBeNull()

      // Selecting Sam Rider shows ONLY Sam's bike (never Pat's bike)
      const search = shopEl.querySelector('[data-testid="new-job-customer-search"]')
      search.value = 'Sam Rider'
      search.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(150)
      shopEl.querySelector(`[data-testid="pick-customer-${c1.id}"]`).click()

      const select = shopEl.querySelector('#new-job-bike-select')
      expect(select).not.toBeNull()
      const optionValues = Array.from(select.querySelectorAll('option')).map((o) => o.value)
      expect(optionValues).toEqual(['', b1.id])
      expect(optionValues).not.toContain(b2.id)
    } finally {
      cleanupShop()
      shopEl.remove()
      vi.useRealTimers()
    }

    // Rider mode with 0 bikes: #new-job-bike-select is null
    localFirst.setRole('customer', { displayName: 'Jordan Rider' })
    const riderEmptyEl = document.createElement('div')
    document.body.appendChild(riderEmptyEl)
    const cleanupRiderEmpty = renderJobsView(
      riderEmptyEl,
      { router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      expect(riderEmptyEl.querySelector('#new-job-bike-select')).toBeNull()
    } finally {
      cleanupRiderEmpty()
      riderEmptyEl.remove()
    }

    // Rider mode with own bikes: shows ONLY rider's own bikes
    const own1 = await localFirst.saveBike({ id: 'bike_own_1', make: 'Canyon', model: 'Endurace' })
    const own2 = await localFirst.saveBike({ id: 'bike_own_2', make: 'Orbea', model: 'Terra' })
    const riderEl = document.createElement('div')
    document.body.appendChild(riderEl)
    const cleanupRider = renderJobsView(
      riderEl,
      { router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      const select = riderEl.querySelector('#new-job-bike-select')
      expect(select).not.toBeNull()
      const optionValues = Array.from(select.querySelectorAll('option')).map((o) => o.value)
      expect(optionValues).toEqual(['', own1.id, own2.id])
    } finally {
      cleanupRider()
      riderEl.remove()
    }
  })

  it('deduplicates, excludes Walk-in, sorts, and filters bike make suggestions', () => {
    const makes = collectBikeMakeSuggestions([
      { make: 'trek' },
      { make: 'Trek' },
      { make: 'TREK' },
      { make: 'Walk-in' },
      { make: '  walk-in  ' },
      { make: '' },
      { make: 'specialized' },
      { make: 'Specialized' },
      { make: 'Cannondale' },
      { make: 'brompton' },
      { make: 'Brompton' },
      { make: 'Giant' },
      { make: 'Orbea' }
    ])
    // Case-insensitive tie-breaking prefers uppercase start & most frequent casing; sorted by freq desc then alpha
    expect(makes).toEqual(['Trek', 'Brompton', 'Specialized', 'Cannondale', 'Giant', 'Orbea'])

    // Prefix tie when casing counts match: uppercase start wins
    const tieMakes = collectBikeMakeSuggestions([{ make: 'specialized' }, { make: 'Specialized' }])
    expect(tieMakes).toEqual(['Specialized'])

    // Filter ranks prefix matches before substring matches
    const filtered = filterBikeMakeSuggestions(
      ['Cannondale', 'Orbea', 'Scott', 'Specialized', 'Kona', 'Bianchi'],
      'an'
    )
    expect(filtered).toEqual(['Cannondale', 'Bianchi'])

    // Prefix beats substring
    const prefixFirst = filterBikeMakeSuggestions(['Orbea', 'Cannondale', 'Norco', 'Orbit'], 'or')
    expect(prefixFirst).toEqual(['Orbea', 'Orbit', 'Norco'])

    // Hides dropdown when exact single match is typed
    expect(filterBikeMakeSuggestions(['Brompton', 'Trek'], 'brompton')).toEqual([])
    expect(filterBikeMakeSuggestions(['Brompton', 'Trek'], '')).toEqual(['Brompton', 'Trek'])
  })

  it('provides dropdown autocomplete on #new-bike-make from customer bikes with click and keyboard support', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner' })
    await localFirst.saveBike({ id: 'mk_1', make: 'Brompton', model: 'C Line' })
    await localFirst.saveBike({ id: 'mk_2', make: 'Brompton', model: 'T Line' })
    await localFirst.saveBike({ id: 'mk_3', make: 'Trek', model: 'Domane' })
    await localFirst.saveBike({ id: 'mk_4', make: 'Bianchi', model: 'Aria' })
    await localFirst.saveBike({ id: 'mk_5', make: 'Walk-in', model: 'Bike' })

    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobsView(
      el,
      { router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      const makeInput = el.querySelector('#new-bike-make')
      const listEl = el.querySelector('[data-testid="new-bike-make-suggestions"]')
      expect(makeInput).not.toBeNull()
      expect(listEl).not.toBeNull()
      expect(listEl.hidden).toBe(true)

      // Opens on focus with deduplicated customer bike makes (excluding Walk-in)
      makeInput.dispatchEvent(new Event('focus'))
      expect(listEl.hidden).toBe(false)
      expect(makeInput.getAttribute('aria-expanded')).toBe('true')
      const allLabels = Array.from(listEl.querySelectorAll('.bike-make-option')).map(
        (b) => b.textContent
      )
      expect(allLabels).toEqual(['Brompton', 'Bianchi', 'Trek'])

      // Filters as user types
      makeInput.value = 'br'
      makeInput.dispatchEvent(new Event('input', { bubbles: true }))
      const filteredLabels = Array.from(listEl.querySelectorAll('.bike-make-option')).map(
        (b) => b.textContent
      )
      expect(filteredLabels).toEqual(['Brompton'])

      // Picks option on click and closes dropdown
      listEl.querySelector('[data-testid="bike-make-option-0"]').click()
      expect(makeInput.value).toBe('Brompton')
      expect(listEl.hidden).toBe(true)
      expect(makeInput.getAttribute('aria-expanded')).toBe('false')

      // Keyboard navigation: ArrowDown + Enter selects option
      makeInput.value = ''
      makeInput.dispatchEvent(new Event('focus'))
      makeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      makeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
      expect(
        listEl.querySelector('[data-testid="bike-make-option-1"]').getAttribute('aria-selected')
      ).toBe('true')
      makeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      expect(makeInput.value).toBe('Bianchi')
      expect(listEl.hidden).toBe(true)

      // Escape closes open dropdown
      makeInput.value = ''
      makeInput.dispatchEvent(new Event('focus'))
      expect(listEl.hidden).toBe(false)
      makeInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      expect(listEl.hidden).toBe(true)
    } finally {
      cleanup()
      el.remove()
    }
  })

  it('mounts the customer picker on /jobs/new when customers arrive asynchronously via sync without losing typed fields', () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Async Cycles' })
    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobsView(
      el,
      { router: { push: () => {} } },
      {},
      { section: 'new-job' }
    )
    try {
      expect(el.querySelector('[data-testid="reception-customer-picker"]')).toBeNull()
      expect(el.querySelector('#new-job-customer-search')).toBeNull()

      const bikeMake = el.querySelector('#new-bike-make')
      bikeMake.value = 'Brompton'

      // Simulate sync delivering customers after /jobs/new already mounted
      const payload = localFirst.getWorkshopPayload()
      payload.customers = [{ id: 'c_async_1', name: 'Synced Rider', phone: '07700900999' }]
      localFirst.applyWorkshopPayload(payload, { emit: false })
      localFirst.emitChange('multi_device_sync', { domain: 'workshop' })

      expect(el.querySelector('[data-testid="reception-customer-picker"]')).not.toBeNull()
      expect(el.querySelector('#new-job-customer-search')).not.toBeNull()
      expect(el.querySelector('#new-bike-make').value).toBe('Brompton')
    } finally {
      cleanup()
      el.remove()
    }
  })
})
