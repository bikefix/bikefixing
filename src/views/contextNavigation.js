export function getContextNavigationItems(localFirst) {
  if (!localFirst?.hasRole?.()) return []

  const role = localFirst.state?.role
  const items = []

  if (role === 'shop' || role === 'receptionist') {
    items.push({ id: 'customers', label: 'Customers', href: '/customers' })
  }
  if (role === 'shop' || role === 'mechanic' || role === 'receptionist') {
    items.push({ id: 'parts', label: 'Parts', href: '/parts' })
  }
  if (role === 'shop') {
    const pageCount = localFirst.getShopPages(null, [], { includeUnpublished: true }).length
    items.push({ id: 'pages', label: `Pages (${pageCount})`, href: '/pages' })
  }

  items.push(
    { id: 'profile', label: 'Profile', href: '/profile' },
    { id: 'sync', label: 'Sync', href: '/sync' },
    { id: 'options', label: 'Options', href: '/options' }
  )

  return items
}
