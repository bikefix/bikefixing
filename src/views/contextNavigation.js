import { getStatus } from '../localFirst.js'
import { t, tn } from '../i18n/index.js'
import { preserveEmulatorQuery, roleIconFor, roleLabelFor } from './viewUtils.js'

export function getBackNavigationTarget(pathname = '/', localFirst = null, options = {}) {
  const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
  const search = typeof options.search === 'string' ? options.search : ''
  const historyDepth = Number.isFinite(options.historyDepth) ? options.historyDepth : 0
  const hasRole = Boolean(localFirst?.hasRole?.())
  const isStaff = Boolean(localFirst?.isWorkshopStaffRole?.())
  const defaultFallback = hasRole ? '/jobs' : '/'

  if (clean === '/') return null

  if (clean === '/jobs' || clean === '/bike' || clean === '/people') {
    const params = new URLSearchParams(search)
    return params.get('switchRole') === '1' ? '/jobs' : null
  }

  const invoiceMatch = clean.match(/^\/jobs?\/([^/]+)\/invoice$/)
  if (invoiceMatch) {
    return `/jobs/${encodeURIComponent(decodeURIComponent(invoiceMatch[1]))}`
  }

  if (clean === '/jobs/new') {
    return defaultFallback
  }

  if (/^\/jobs?\/[^/]+$/.test(clean)) {
    return '/jobs'
  }

  const shopSubMatch = clean.match(/^\/shop\/([^/]+)\/(.+)$/)
  if (shopSubMatch) {
    return isStaff ? '/jobs' : `/shop/${encodeURIComponent(decodeURIComponent(shopSubMatch[1]))}`
  }

  if (/^\/shop\/[^/]+$/.test(clean)) {
    return historyDepth > 0 ? '/' : null
  }

  return defaultFallback
}

export function getContextNavigationItems(localFirst) {
  if (!localFirst?.hasRole?.()) return []

  const role = localFirst.state?.role
  const items = []
  const roleLabel = roleLabelFor(role)
  const displayName = localFirst.state.profile?.displayName || roleLabel

  items.push({
    id: 'role',
    label: `${roleLabel} (${displayName})`,
    icon: roleIconFor(role),
    href: '/jobs?switchRole=1'
  })

  const otherRole = role === 'shop' ? 'customer' : 'shop'
  const otherUnread =
    typeof localFirst.getOtherRoleUnreadChatCount === 'function'
      ? localFirst.getOtherRoleUnreadChatCount()
      : 0
  items.push({
    id: 'switch-role',
    label: roleLabelFor(otherRole),
    icon: roleIconFor(otherRole),
    targetRole: otherRole,
    ...(otherUnread > 0 ? { badge: otherUnread } : {})
  })

  if (localFirst.isWorkshopStaffRole?.(role) || role === 'shop') {
    const pageCount = localFirst.getShopPages(null, [], { includeUnpublished: true }).length
    items.push(
      { id: 'customers', label: t('nav.customers'), href: '/customers' },
      { id: 'parts', label: t('nav.parts'), href: '/parts' },
      { id: 'pages', label: t('nav.pages_count', { count: pageCount }), href: '/pages' }
    )
  }

  items.push(
    { id: 'profile', label: t('nav.profile'), href: '/profile' },
    { id: 'sync', label: t('nav.sync'), href: '/sync' },
    { id: 'options', label: t('common.options'), href: '/options' }
  )

  return items
}

export function getJobContextNavigationItems(localFirst, job, options = {}) {
  if (!localFirst?.hasRole?.() || !job || !job.id) return []

  const role = localFirst.state?.role
  const isCustomer = role === 'customer'
  const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
  const isSignedOff =
    typeof localFirst.isJobSignedOff === 'function' ? localFirst.isJobSignedOff(job) : false
  const isWorkLocked =
    typeof localFirst.isJobWorkLocked === 'function'
      ? localFirst.isJobWorkLocked(job, role)
      : isSignedOff
  const canEditJobDetails = !isCustomer && !isReadOnly && !isWorkLocked
  const st = getStatus(job)
  const isJobCompleted = st === 'Ready' || st === 'Collected' || st === 'filed'
  const isDetailEditOpen = Boolean(options.isDetailEditOpen)

  const items = []

  if (canEditJobDetails) {
    items.push({
      id: 'edit-details',
      label: isDetailEditOpen ? t('nav.close_details') : t('nav.edit_details'),
      ...(isDetailEditOpen ? { primary: true } : {}),
      ...(typeof options.onToggleEdit === 'function' ? { onClick: options.onToggleEdit } : {})
    })
  }

  if (typeof localFirst.hasUsedChat === 'function' && localFirst.hasUsedChat()) {
    items.push({
      id: 'chats',
      label: t('nav.chats'),
      href: `/chat/${encodeURIComponent(job.id)}`
    })
  }

  items.push({
    id: 'invoice',
    label: isJobCompleted ? t('nav.view_invoice') : t('nav.invoice'),
    ...(isJobCompleted ? { icon: '&#129534;', primary: true } : {}),
    href: `/jobs/${encodeURIComponent(job.id)}/invoice`
  })

  if (!isCustomer) {
    items.push({
      id: 'print-tag',
      label: t('nav.print_tag'),
      ...(typeof options.onPrintTag === 'function' ? { onClick: options.onPrintTag } : {})
    })
  }

  items.push({
    id: 'print-receipt',
    label: t('nav.receipt'),
    ...(typeof options.onPrintReceipt === 'function' ? { onClick: options.onPrintReceipt } : {})
  })

  if (!isCustomer && !isReadOnly && st !== 'filed') {
    items.push({
      id: 'archive-job',
      label: t('nav.archive_job'),
      attrs: { 'data-job-id': job.id },
      ...(typeof options.onArchive === 'function' ? { onClick: options.onArchive } : {})
    })
  }

  if (!isReadOnly) {
    items.push({
      id: 'delete-job',
      label: t('common.delete'),
      danger: true,
      attrs: { 'data-job-id': job.id },
      ...(typeof options.onDelete === 'function' ? { onClick: options.onDelete } : {})
    })
  }

  return items
}

export function buildContextNavigationSections(localFirst, pageItems = []) {
  const baseItems = getContextNavigationItems(localFirst)
  if (baseItems.length === 0) {
    return { baseItems: [], extraItems: [] }
  }

  const existingIds = new Set(baseItems.map((item) => item.id))
  const existingHrefs = new Set(baseItems.map((item) => item.href).filter(Boolean))
  const extraItems = (Array.isArray(pageItems) ? pageItems : []).filter((item) => {
    if (!item || !item.id || !item.label) return false
    if (existingIds.has(item.id)) return false
    if (item.href && existingHrefs.has(item.href)) return false
    return true
  })

  return { baseItems, extraItems }
}

function normalizeMenuItemForRender(item) {
  return {
    id: item.id,
    label: item.label,
    icon: item.icon || '',
    href: item.href ? preserveEmulatorQuery(item.href) : '',
    primary: Boolean(item.primary),
    danger: Boolean(item.danger),
    badge: Number(item.badge || 0) > 0 ? Number(item.badge) : 0,
    targetRole: item.targetRole || '',
    attrs: item.attrs && typeof item.attrs === 'object' ? item.attrs : null
  }
}

export function getContextNavigationSignature(baseItems = [], extraItems = []) {
  return JSON.stringify({
    base: baseItems.map(normalizeMenuItemForRender),
    extra: extraItems.map(normalizeMenuItemForRender)
  })
}

function createContextNavigationItemEl(item) {
  const normalized = normalizeMenuItemForRender(item)
  const el = document.createElement(normalized.href ? 'a' : 'button')
  if (normalized.href) {
    el.href = normalized.href
  } else {
    el.type = 'button'
  }

  const classNames = ['context-nav-item']
  if (normalized.id === 'role') classNames.push('context-nav-role')
  if (normalized.primary) classNames.push('context-nav-item-primary')
  if (normalized.danger) classNames.push('context-nav-item-danger')
  el.className = classNames.join(' ')

  el.setAttribute('role', 'menuitem')
  el.setAttribute('data-testid', `nav-menu-${normalized.id}`)
  el.setAttribute('data-menu-item-id', normalized.id)
  el.setAttribute(
    'aria-label',
    normalized.id === 'role'
      ? `Switch role: ${normalized.label}`
      : normalized.id === 'switch-role' && normalized.badge > 0
        ? t('nav.switch_to_role_unread', {
            role: normalized.label,
            unread: tn('nav.unread_messages', normalized.badge)
          })
        : normalized.label
  )

  if (normalized.targetRole) {
    el.setAttribute('data-target-role', normalized.targetRole)
  }

  if (normalized.attrs) {
    Object.entries(normalized.attrs).forEach(([attr, val]) => {
      if (val !== undefined && val !== null) el.setAttribute(attr, String(val))
    })
  }

  if (normalized.icon) {
    const icon = document.createElement('span')
    icon.className = 'context-nav-item-icon'
    icon.setAttribute('aria-hidden', 'true')
    icon.innerHTML = normalized.icon
    el.appendChild(icon)
  }

  const label = document.createElement('span')
  label.textContent = normalized.label
  el.appendChild(label)

  if (normalized.badge > 0) {
    const badge = document.createElement('span')
    badge.className = 'context-nav-badge'
    badge.setAttribute('data-testid', `nav-menu-${normalized.id}-badge`)
    badge.setAttribute('aria-hidden', 'true')
    badge.textContent = String(normalized.badge)
    el.appendChild(badge)
  }

  return el
}

export function renderContextNavigationMenu(menuEl, { baseItems = [], extraItems = [] } = {}) {
  if (!menuEl) return
  const nodes = baseItems.map(createContextNavigationItemEl)
  if (extraItems.length > 0) {
    const divider = document.createElement('hr')
    divider.className = 'context-nav-divider'
    divider.setAttribute('data-testid', 'nav-menu-divider')
    nodes.push(divider)
    nodes.push(...extraItems.map(createContextNavigationItemEl))
  }
  menuEl.replaceChildren(...nodes)
}
