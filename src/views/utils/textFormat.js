import localFirst, { normalizeRole } from '../../localFirst.js'
import { formatCurrency, getCurrencySymbol, normalizeCurrency } from '../../core/currency.js'
import { getLocale, t } from '../../i18n/index.js'

export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export const escapeAttr = escapeHtml

const RAW_HTML_SYMBOL = Symbol('bikefix.rawHtml')

/** Mark a pre-sanitized HTML fragment as safe for interpolation in `html\`...\``. */
export function rawHtml(str) {
  return { [RAW_HTML_SYMBOL]: true, value: String(str ?? '') }
}

/** Auto-escaping HTML tagged template helper (interpolated values are escaped by default). */
export function html(strings, ...values) {
  let out = ''
  for (let i = 0; i < strings.length; i++) {
    out += strings[i]
    if (i < values.length) {
      const val = values[i]
      if (val === null || val === undefined || val === false) continue
      if (Array.isArray(val)) {
        out += val
          .map((item) => (item && item[RAW_HTML_SYMBOL] ? item.value : escapeHtml(item)))
          .join('')
      } else if (val && val[RAW_HTML_SYMBOL]) {
        out += val.value
      } else {
        out += escapeHtml(val)
      }
    }
  }
  return out
}

export function getActiveCurrency(job = null) {
  return normalizeCurrency(localFirst.getShopCurrency?.(job))
}

export function getActiveCurrencySymbol(job = null) {
  return getCurrencySymbol(getActiveCurrency(job), getLocale())
}

export function formatMoney(amount, app, currency = '') {
  const resolvedCurrency = currency ? normalizeCurrency(currency) : getActiveCurrency()
  if (app && typeof app.money === 'function') return app.money(amount, resolvedCurrency)
  return formatCurrency(amount, resolvedCurrency, getLocale())
}

export function calcPrice(services = [], app, currency = '') {
  const resolvedCurrency = currency ? normalizeCurrency(currency) : getActiveCurrency()
  if (app && typeof app.price === 'function') return app.price(services, resolvedCurrency)
  const sum = (services || []).reduce((acc, s) => acc + +(s.price || 0) * +(s.num || 1), 0)
  return formatMoney(sum, app, resolvedCurrency)
}

export function roleLabelFor(role) {
  if (normalizeRole(role) === 'shop') return t('common.workshop')
  return t('common.rider')
}

export function roleIconFor(role) {
  if (normalizeRole(role) === 'shop') return '&#128295;'
  return '&#128690;'
}

export function syncAppUser(app, core = localFirst, publicKeyOverride = '') {
  if (!app) return
  if (core.hasRole()) {
    app.user = {
      uid: publicKeyOverride || core.CLIENT_ID,
      role: core.state.role,
      displayName: core.state.profile?.displayName || roleLabelFor(core.state.role)
    }
  } else {
    app.user = false
  }
}
