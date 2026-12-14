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
})
