export function shopIdToSlug(shopId) {
  const clean = String(shopId || '')
    .trim()
    .toLowerCase()
  if (!clean) return ''
  return clean
    .replace(/^shop_/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function slugToShopId(slug) {
  const clean = String(slug || '')
    .trim()
    .toLowerCase()
  if (!clean) return ''
  const normalized = clean
    .replace(/^shop[_-]/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return normalized ? `shop_${normalized}` : ''
}

export function getShopStorefrontPath(shopId, pagePath = '') {
  const slug = shopIdToSlug(shopId)
  if (!slug) return '/'
  const cleanPage = String(pagePath || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
  return cleanPage ? `/shop/${encodeURIComponent(slug)}/${encodeURIComponent(cleanPage)}` : `/shop/${encodeURIComponent(slug)}`
}

export function getShopBookingPath(shopId) {
  const slug = shopIdToSlug(shopId)
  return slug ? `/shop/${encodeURIComponent(slug)}/book` : '/jobs/new'
}

export function getShopCheckInPath(shopId) {
  const slug = shopIdToSlug(shopId)
  return slug ? `/shop/${encodeURIComponent(slug)}/checkin` : '/checkin'
}

/**
 * Preserves the `?emulator=1` flag across client-side navigations when active.
 */
export function preserveEmulatorQuery(targetUrl) {
  const target = String(targetUrl || '/')
  if (typeof window === 'undefined' || !window.location) return target
  const curParams = new URLSearchParams(window.location.search || '')
  if (curParams.get('emulator') !== '1') return target
  if (/[?&]emulator=1(?:&|$)/.test(target)) return target
  const sep = target.includes('?') ? '&' : '?'
  return `${target}${sep}emulator=1`
}

/**
 * Navigates via the SPA router when available, preserving `?emulator=1`, and
 * falling back to full-page navigation when outside router control.
 */
export function navigateApp(app, targetUrl, { replace = false, allowLocationFallback = true } = {}) {
  const fullUrl = preserveEmulatorQuery(targetUrl)
  const routerMethod = replace ? 'replace' : 'push'
  if (app && app.router && typeof app.router[routerMethod] === 'function') {
    app.router[routerMethod](fullUrl)
    return true
  }
  if (app && app.router && typeof app.router.navigate === 'function') {
    app.router.navigate(fullUrl)
    return true
  }
  if (allowLocationFallback && typeof window !== 'undefined' && window.location) {
    if (replace && typeof window.location.replace === 'function') {
      window.location.replace(fullUrl)
    } else {
      window.location.href = fullUrl
    }
    return true
  }
  return false
}

export function isBookingRoutePath(pathname) {
  const clean = String(pathname || '/')
    .trim()
    .replace(/\/+$/, '') || '/'
  return clean === '/jobs/new' || /^\/shop\/[^/]+\/(book|jobs\/new)$/.test(clean)
}
