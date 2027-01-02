// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import localFirst from '../localFirst.js'
import {
  buildContextNavigationSections,
  getBackNavigationTarget,
  getContextNavigationItems,
  getJobContextNavigationItems,
  renderContextNavigationMenu
} from '../views/contextNavigation.js'
import { renderJobView } from '../views/JobView.js'
import { renderJobsView } from '../views/JobsView.js'
import { getStatus } from '../core/geoPricing.js'
import { createRouter, matchRoute } from '../router/index.js'
import { renderAppShellHtml } from '../app/appShellHtml.js'
import { mountAppChrome } from '../app/chrome.js'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'

describe('Context navigation menu', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('shows role-appropriate links and includes the shop page count', async () => {
    localFirst.setRole('shop', { displayName: 'Bike Shop' })
    expect(getContextNavigationItems(localFirst)).toEqual([
      {
        id: 'role',
        label: 'Workshop (Bike Shop)',
        icon: '&#128295;',
        href: '/jobs?switchRole=1'
      },
      {
        id: 'switch-role',
        label: 'Rider',
        icon: '&#128690;',
        targetRole: 'customer'
      },
      { id: 'customers', label: 'Customers', href: '/customers' },
      { id: 'parts', label: 'Parts', href: '/parts' },
      { id: 'pages', label: 'Pages (0)', href: '/pages' },
      { id: 'profile', label: 'Profile', href: '/profile' },
      { id: 'sync', label: 'Sync', href: '/sync' },
      { id: 'options', label: 'Options', href: '/options' }
    ])
    await localFirst.saveShopPage({
      id: 'context_menu_page',
      url: '/about',
      title: 'About the shop',
      content: 'Bike repairs'
    })
    expect(getContextNavigationItems(localFirst).find((item) => item.id === 'pages').label).toBe(
      'Pages (1)'
    )

    // Legacy staff roles normalize seamlessly to Workshop ('shop')
    localFirst.setRole('receptionist', { displayName: 'Sam' })
    expect(getContextNavigationItems(localFirst).find((item) => item.id === 'role').label).toBe(
      'Workshop (Sam)'
    )
    expect(getContextNavigationItems(localFirst).map((item) => item.id)).toEqual([
      'role',
      'switch-role',
      'customers',
      'parts',
      'pages',
      'profile',
      'sync',
      'options'
    ])

    localFirst.setRole('mechanic', { displayName: 'Dave' })
    expect(getContextNavigationItems(localFirst).find((item) => item.id === 'role').label).toBe(
      'Workshop (Dave)'
    )
    expect(getContextNavigationItems(localFirst).map((item) => item.id)).toEqual([
      'role',
      'switch-role',
      'customers',
      'parts',
      'pages',
      'profile',
      'sync',
      'options'
    ])

    localFirst.setRole('customer', { displayName: 'Clara' })
    expect(getContextNavigationItems(localFirst).find((item) => item.id === 'role').label).toBe(
      'Rider (Clara)'
    )
    expect(getContextNavigationItems(localFirst).map((item) => item.id)).toEqual([
      'role',
      'switch-role',
      'profile',
      'sync',
      'options'
    ])
  })

  it('hides the menu links until a role is selected', () => {
    expect(getContextNavigationItems(localFirst)).toEqual([])
  })

  it('moves job-page links below a horizontal rule in the context menu without duplicating existing items', async () => {
    localFirst.setRole('shop', { displayName: 'Bike Shop' })
    await localFirst.saveJob({
      id: 'job_ctx_1',
      name: 'Brompton C Line',
      status: 'ToDo',
      services: []
    })
    const job = localFirst.state.jobs.find((j) => j.id === 'job_ctx_1')

    // Before chat is used: no Chats link; excludes role (already in base menu)
    expect(getJobContextNavigationItems(localFirst, job).map((item) => item.id)).toEqual([
      'edit-details',
      'invoice',
      'print-tag',
      'print-receipt',
      'archive-job',
      'delete-job'
    ])

    // Once chat is used: includes Chats link for this job
    localFirst.postConversationMessage(job, 'Brake pads look worn', { msgId: 'ctx_msg_1' })
    expect(getJobContextNavigationItems(localFirst, job).map((item) => item.id)).toEqual([
      'edit-details',
      'chats',
      'invoice',
      'print-tag',
      'print-receipt',
      'archive-job',
      'delete-job'
    ])

    // Deduplicates any extra item whose id or href is already in the base menu
    const sections = buildContextNavigationSections(localFirst, [
      { id: 'role', label: 'Duplicate Role', href: '/jobs?switchRole=1' },
      { id: 'dup-parts', label: 'Parts Again', href: '/parts' },
      ...getJobContextNavigationItems(localFirst, job)
    ])
    expect(sections.extraItems.map((item) => item.id)).toEqual([
      'edit-details',
      'chats',
      'invoice',
      'print-tag',
      'print-receipt',
      'archive-job',
      'delete-job'
    ])

    // Renders <hr> between base items and extra job items
    const menuEl = document.createElement('div')
    renderContextNavigationMenu(menuEl, sections)
    const children = Array.from(menuEl.children)
    const dividerIdx = children.findIndex(
      (el) => el.tagName === 'HR' && el.getAttribute('data-testid') === 'nav-menu-divider'
    )
    expect(dividerIdx).toBe(sections.baseItems.length)
    expect(children.slice(dividerIdx + 1).map((el) => el.getAttribute('data-testid'))).toEqual([
      'nav-menu-edit-details',
      'nav-menu-chats',
      'nav-menu-invoice',
      'nav-menu-print-tag',
      'nav-menu-print-receipt',
      'nav-menu-archive-job',
      'nav-menu-delete-job'
    ])
    expect(menuEl.querySelectorAll('[data-testid="nav-menu-role"]').length).toBe(1)

    // Without extra items, no horizontal rule is rendered
    renderContextNavigationMenu(menuEl, buildContextNavigationSections(localFirst, []))
    expect(menuEl.querySelector('hr')).toBeNull()
  })

  it('wires JobView actions into the context menu, removes inline top links/role badge, and clears on unmount', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_ctx_view',
      name: 'Surly Straggler',
      status: 'ToDo',
      services: []
    })

    const pushed = []
    const app = createTestContextMenuApp({ router: { push: (url) => pushed.push(url) } })
    const container = document.createElement('div')
    const cleanup = renderJobView(container, app, { id: 'job_ctx_view' })

    // Back button now lives in the global top menu (.app-nav), not inline inside JobView
    expect(container.querySelector('.job-detail-nav')).toBeNull()
    expect(container.querySelector('.role-badge')).toBeNull()

    // Context menu has <hr> followed by job actions
    expect(app.contextMenuEl.querySelector('hr[data-testid="nav-menu-divider"]')).not.toBeNull()
    expect(app.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]').textContent).toBe(
      'Edit Details'
    )

    // Clicking Edit Details toggles inline form and updates label to Close Details
    app.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]').click()
    expect(container.querySelector('[data-testid="detail-edit-job-form"]')).not.toBeNull()
    expect(app.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]').textContent).toBe(
      'Close Details'
    )

    // Print Tag and Receipt actions work from the context menu
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})
    app.contextMenuEl.querySelector('[data-testid="nav-menu-print-tag"]').click()
    expect(
      container.querySelector('[data-testid="print-ticket-sheet"]')?.getAttribute('data-print-mode')
    ).toBe('tag')
    app.contextMenuEl.querySelector('[data-testid="nav-menu-print-receipt"]').click()
    expect(
      container.querySelector('[data-testid="print-ticket-sheet"]')?.getAttribute('data-print-mode')
    ).toBe('receipt')
    printSpy.mockRestore()

    // Unmounting JobView clears the divider and job items from the context menu
    cleanup()
    expect(app.contextMenuEl.querySelector('[data-testid="nav-menu-divider"]')).toBeNull()
    expect(app.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]')).toBeNull()
    expect(app.contextMenuEl.querySelector('[data-testid="nav-menu-invoice"]')).toBeNull()
  })

  it('computes top-menu back arrow targets only on non-root routes', () => {
    // Before choosing a role: root routes hide Back, sub-pages fall back to /
    expect(getBackNavigationTarget('/', localFirst)).toBeNull()
    expect(getBackNavigationTarget('/jobs/new', localFirst)).toBe('/')
    expect(getBackNavigationTarget('/shop/camden-cycles', localFirst)).toBeNull()
    expect(
      getBackNavigationTarget('/shop/camden-cycles', localFirst, { historyDepth: 1 })
    ).toBe('/')
    expect(getBackNavigationTarget('/shop/camden-cycles/book', localFirst)).toBe(
      '/shop/camden-cycles'
    )

    // With an active role: main jobs dashboards hide Back; sub-pages and detail views show Back
    localFirst.setRole('shop', { displayName: 'Alex Owner' })
    expect(getBackNavigationTarget('/', localFirst)).toBeNull()
    expect(getBackNavigationTarget('/jobs', localFirst)).toBeNull()
    expect(getBackNavigationTarget('/jobs', localFirst, { search: '?status=ToDo' })).toBeNull()
    expect(getBackNavigationTarget('/jobs', localFirst, { search: '?switchRole=1' })).toBe('/jobs')
    expect(getBackNavigationTarget('/bike', localFirst)).toBeNull()
    expect(getBackNavigationTarget('/people', localFirst)).toBeNull()
    expect(getBackNavigationTarget('/jobs/new', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/jobs/job_123', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/job/job_123', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/jobs/job_123/invoice', localFirst)).toBe('/jobs/job_123')
    expect(getBackNavigationTarget('/parts', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/pages', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/customers', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/chat', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/options', localFirst)).toBe('/jobs')
    expect(getBackNavigationTarget('/sync', localFirst)).toBe('/jobs')
  })

  it('archives a job from the JobView context menu into filed and hides it when already filed', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_archive_1',
      name: 'Kona Rove',
      status: 'Collected',
      services: []
    })

    const pushed = []
    const app = createTestContextMenuApp({ router: { push: (url) => pushed.push(url) } })
    const container = document.createElement('div')
    const cleanup = renderJobView(container, app, { id: 'job_archive_1' })

    const archiveBtn = app.contextMenuEl.querySelector('[data-testid="nav-menu-archive-job"]')
    expect(archiveBtn).not.toBeNull()
    expect(archiveBtn.textContent).toBe('Archive Job')

    archiveBtn.click()
    await Promise.resolve()
    await Promise.resolve()

    const updated = localFirst.state.jobs.find((j) => j.id === 'job_archive_1')
    expect(getStatus(updated)).toBe('filed')
    expect(pushed).toContain('/jobs')
    expect(getJobContextNavigationItems(localFirst, updated).some((i) => i.id === 'archive-job')).toBe(
      false
    )

    cleanup()
  })

  it('excludes filed jobs from search results until more results are requested', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_active_trek',
      name: 'Trek Domane Active',
      status: 'ToDo',
      services: []
    })
    await localFirst.saveJob({
      id: 'job_filed_trek',
      name: 'Trek Domane Archived',
      status: 'filed',
      services: []
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const cleanup = renderJobsView(container, { route: { query: { status: 'ToDo' } } })

    const searchInput = container.querySelector('#jobs-search-input')
    vi.useFakeTimers()
    try {
      searchInput.value = 'Trek Domane'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)

      let cards = Array.from(container.querySelectorAll('.job-card'))
      expect(cards.map((c) => c.getAttribute('data-job-id'))).toEqual(['job_active_trek'])

      const moreBtn = container.querySelector('[data-testid="btn-include-filed-search"]')
      expect(moreBtn).not.toBeNull()
      expect(moreBtn.textContent).toContain('1 archived')

      moreBtn.click()
      cards = Array.from(container.querySelectorAll('.job-card'))
      expect(cards.map((c) => c.getAttribute('data-job-id'))).toEqual([
        'job_active_trek',
        'job_filed_trek'
      ])
      expect(container.querySelector('[data-testid="btn-include-filed-search"]')).toBeNull()

      // Changing search resets includeFiledInSearch
      searchInput.value = 'Trek'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)
      cards = Array.from(container.querySelectorAll('.job-card'))
      expect(cards.map((c) => c.getAttribute('data-job-id'))).toEqual(['job_active_trek'])
      expect(container.querySelector('[data-testid="btn-include-filed-search"]')).not.toBeNull()
    } finally {
      vi.useRealTimers()
    }

    cleanup()
    container.remove()
  })

  it('automatically moves jobs collected more than 90 days ago to filed', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Camden Cycles' })
    const nowMs = Date.now()
    const hashForDaysAgo = (days) =>
      Math.floor((nowMs - days * 24 * 60 * 60 * 1000) / (15 * 60 * 1000)).toString(36)

    await localFirst.saveJob({
      id: 'job_collected_91d',
      name: 'Old Collected Bike',
      Collected: hashForDaysAgo(91),
      services: []
    })
    await localFirst.saveJob({
      id: 'job_collected_89d',
      name: 'Recent Collected Bike',
      Collected: hashForDaysAgo(89),
      services: []
    })

    const archivedIds = localFirst.autoFileOldCollectedJobs(nowMs)
    expect(archivedIds).toEqual(['job_collected_91d'])
    expect(getStatus(localFirst.state.jobs.find((j) => j.id === 'job_collected_91d'))).toBe('filed')
    expect(getStatus(localFirst.state.jobs.find((j) => j.id === 'job_collected_89d'))).toBe(
      'Collected'
    )
  })

  it('switches /jobs?status tabs in-place and toggles root route classes without :has()', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Fast Tabs Cycles' })
    await localFirst.saveJob({ id: 'job_tab_booked', name: 'Booked Bike', status: 'Booked' })
    await localFirst.saveJob({ id: 'job_tab_todo', name: 'Todo Bike', status: 'ToDo' })

    const origHref = window.location.href
    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)
    const outlet = root.querySelector('#router-outlet')
    const jobsRoute = matchRoute('/jobs').route
    const origLoad = jobsRoute.load
    const loadSpy = vi.fn(async () => renderJobsView)
    jobsRoute.load = loadSpy

    const app = { route: { name: 'jobs', path: '/jobs', query: { status: 'Booked' } } }
    mountAppChrome(root, app)
    window.history.replaceState({}, '', '/jobs?status=Booked')
    const router = createRouter(outlet, app)
    app.router = router
    try {
      await router.resolve()
      expect(loadSpy).toHaveBeenCalledTimes(1)
      const initialJobsWrapper = outlet.querySelector('.jobs-view')
      expect(initialJobsWrapper).not.toBeNull()
      expect(outlet.textContent).toContain('Booked Bike')
      expect(root.classList.contains('hide-app-logo')).toBe(true)

      router.push('/jobs?status=ToDo')
      expect(outlet.querySelector('.jobs-view')).toBe(initialJobsWrapper)
      expect(outlet.textContent).toContain('Todo Bike')
      expect(outlet.textContent).not.toContain('Booked Bike')
      expect(loadSpy).toHaveBeenCalledTimes(1)

      window.history.replaceState({}, '', '/jobs/new')
      window.dispatchEvent(new CustomEvent('bikefix-route-change'))
      expect(root.classList.contains('is-booking-page')).toBe(true)
      expect(document.body.classList.contains('is-checkin-page')).toBe(false)

      window.history.replaceState({}, '', '/checkin')
      window.dispatchEvent(new CustomEvent('bikefix-route-change'))
      expect(root.classList.contains('is-checkin-page')).toBe(true)
      expect(document.body.classList.contains('is-checkin-page')).toBe(true)

      window.history.replaceState({}, '', '/jobs')
      window.dispatchEvent(new CustomEvent('bikefix-route-change'))
      expect(document.body.classList.contains('is-checkin-page')).toBe(false)
    } finally {
      jobsRoute.load = origLoad
      router.destroy()
      root.remove()
      document.body.classList.remove('is-checkin-page')
      window.history.replaceState(null, '', origHref)
    }
  })

  it('prefetches lazy route chunks on hover and pointerdown and deduplicates concurrent loads', async () => {
    const { routes, createRouter } = await import('../router/index.js')
    const optionsRoute = routes.find((r) => r.name === 'options')
    const origLoad = optionsRoute.load
    let resolveLoad
    const loadSpy = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveLoad = resolve
        })
    )
    optionsRoute.load = loadSpy

    const outlet = document.createElement('div')
    const link = document.createElement('a')
    link.href = '/options'
    link.textContent = 'Options'
    document.body.appendChild(outlet)
    document.body.appendChild(link)

    const router = createRouter(outlet, {})
    try {
      link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      link.dispatchEvent(new Event('pointerdown', { bubbles: true }))
      await Promise.resolve()
      expect(loadSpy).toHaveBeenCalledTimes(1)

      resolveLoad(() => () => {})
      await Promise.resolve()
      await Promise.resolve()

      link.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
      await Promise.resolve()
      expect(loadSpy).toHaveBeenCalledTimes(1)
    } finally {
      optionsRoute.load = origLoad
      router.destroy()
      outlet.remove()
      link.remove()
    }
  })

  it('lazy-loads a cleared JobsView panel chunk on demand and renders it once resolved', async () => {
    const { renderJobsView } = await import('../views/JobsView.js')
    const { clearJobsSectionCacheForTest } = await import('../views/jobs/jobsSectionLoaders.js')
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Split Cycles' })
    clearJobsSectionCacheForTest('partsCatalogue')

    const container = document.createElement('div')
    document.body.appendChild(container)
    const cleanup = renderJobsView(container, {}, {}, { section: 'parts' })
    try {
      expect(container.querySelector('[data-testid="jobs-section-loading"]')).not.toBeNull()
      await vi.waitFor(() => {
        expect(container.querySelector('[data-testid="parts-catalogue-panel"]')).not.toBeNull()
      })
    } finally {
      cleanup?.()
      container.remove()
    }
  })
})
