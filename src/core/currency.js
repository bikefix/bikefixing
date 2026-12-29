/**
 * Lightweight, zero-dependency multi-currency formatting & parsing built on Intl.NumberFormat.
 *
 * Currency belongs to the bike shop (stored in `profile.currency`, stamped onto jobs/invoices
 * and published shop bundles) so a cyclist in any UI language sees the shop's real currency.
 */

export const DEFAULT_CURRENCY = 'GBP'

export const SUPPORTED_CURRENCIES = Object.freeze([
  { code: 'GBP', label: 'GBP (£) — British Pound' },
  { code: 'EUR', label: 'EUR (€) — Euro' },
  { code: 'PLN', label: 'PLN (zł) — Polish Złoty' },
  { code: 'USD', label: 'USD ($) — US Dollar' },
  { code: 'CAD', label: 'CAD (CA$) — Canadian Dollar' },
  { code: 'AUD', label: 'AUD (A$) — Australian Dollar' },
  { code: 'CHF', label: 'CHF — Swiss Franc' },
  { code: 'SEK', label: 'SEK (kr) — Swedish Krona' },
  { code: 'NOK', label: 'NOK (kr) — Norwegian Krone' },
  { code: 'DKK', label: 'DKK (kr) — Danish Krone' },
  { code: 'CZK', label: 'CZK (Kč) — Czech Koruna' },
  { code: 'HUF', label: 'HUF (Ft) — Hungarian Forint' },
  { code: 'NZD', label: 'NZD (NZ$) — New Zealand Dollar' }
])

const LOCALE_TO_INTL_TAG = Object.freeze({
  en: 'en-GB',
  pl: 'pl-PL',
  de: 'de-DE',
  fr: 'fr-FR',
  es: 'es-ES',
  it: 'it-IT',
  nl: 'nl-NL'
})

const formatterCache = new Map()
const symbolCache = new Map()

export function normalizeCurrency(code, fallback = DEFAULT_CURRENCY) {
  const clean = String(code || '')
    .trim()
    .toUpperCase()
  if (/^[A-Z]{3}$/.test(clean)) return clean
  return fallback
}

export function resolveIntlLocale(locale = 'en') {
  const clean = String(locale || '').trim()
  if (!clean) return 'en-GB'
  if (clean.includes('-')) return clean
  return LOCALE_TO_INTL_TAG[clean.toLowerCase()] || clean
}

function getNumberFormatter(currency, locale = 'en') {
  const cur = normalizeCurrency(currency)
  const intlLocale = resolveIntlLocale(locale)
  const cacheKey = `${intlLocale}|${cur}`
  let fmt = formatterCache.get(cacheKey)
  if (!fmt) {
    try {
      fmt = new Intl.NumberFormat(intlLocale, {
        style: 'currency',
        currency: cur
      })
    } catch {
      fmt = new Intl.NumberFormat('en-GB', {
        style: 'currency',
        currency: DEFAULT_CURRENCY
      })
    }
    formatterCache.set(cacheKey, fmt)
  }
  return fmt
}

/**
 * Parse a price from a number or string in any currency/locale format.
 * Handles `£20.00`, `$1,250.50`, `25,50 zł`, `1 250,50 €`, `1.250,50 EUR`, etc.
 * Returns `NaN` if the input cannot be parsed as a finite number.
 *
 * @param {unknown} value
 * @returns {number}
 */
export function parsePriceValue(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : Number.NaN
  }
  const raw = String(value ?? '').trim()
  if (!raw) return 0

  // Strip currency codes, symbols, and whitespace, keeping digits, sign, dots, and commas
  let cleaned = raw.replace(/[^0-9.,+-]/g, '')
  if (!cleaned) return Number.NaN

  const lastComma = cleaned.lastIndexOf(',')
  const lastDot = cleaned.lastIndexOf('.')

  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) {
      // European format: 1.250,50 -> 1250.50
      cleaned = cleaned.replace(/\./g, '').replace(',', '.')
    } else {
      // US/UK format: 1,250.50 -> 1250.50
      cleaned = cleaned.replace(/,/g, '')
    }
  } else if (lastComma >= 0) {
    const digitsAfter = cleaned.length - lastComma - 1
    const commaCount = (cleaned.match(/,/g) || []).length
    if (commaCount === 1 && digitsAfter >= 1 && digitsAfter <= 2) {
      // European decimal comma: 25,50 -> 25.50
      cleaned = cleaned.replace(',', '.')
    } else {
      // Thousands separator: 1,250 or 1,250,000
      cleaned = cleaned.replace(/,/g, '')
    }
  }

  const num = Number(cleaned)
  return Number.isFinite(num) ? num : Number.NaN
}

/**
 * Format an amount in the given ISO 4217 currency using `Intl.NumberFormat`.
 *
 * @param {unknown} amount
 * @param {string} [currency]
 * @param {string} [locale]
 * @returns {string}
 */
export function formatCurrency(amount, currency = DEFAULT_CURRENCY, locale = 'en') {
  const parsed = typeof amount === 'number' ? amount : parsePriceValue(amount)
  const safeNum = Number.isFinite(parsed) ? parsed : 0
  return getNumberFormatter(currency, locale).format(safeNum)
}

/**
 * Extract the short display symbol for a currency (e.g. `£`, `€`, `zł`, `$`).
 *
 * @param {string} [currency]
 * @param {string} [locale]
 * @returns {string}
 */
export function getCurrencySymbol(currency = DEFAULT_CURRENCY, locale = 'en') {
  const cur = normalizeCurrency(currency)
  const intlLocale = resolveIntlLocale(locale)
  const cacheKey = `${intlLocale}|${cur}`
  if (symbolCache.has(cacheKey)) return symbolCache.get(cacheKey)
  let symbol = cur
  try {
    const parts = getNumberFormatter(cur, intlLocale).formatToParts(0)
    const symPart = parts.find((p) => p.type === 'currency')
    if (symPart && symPart.value) symbol = symPart.value.trim()
  } catch {
    symbol = cur
  }
  symbolCache.set(cacheKey, symbol)
  return symbol
}

export function renderCurrencyOptionsHtml(selectedCode = DEFAULT_CURRENCY) {
  const normalized = normalizeCurrency(selectedCode)
  const hasKnown = SUPPORTED_CURRENCIES.some((c) => c.code === normalized)
  const list = hasKnown
    ? SUPPORTED_CURRENCIES
    : [{ code: normalized, label: normalized }, ...SUPPORTED_CURRENCIES]
  return list
    .map(
      (c) =>
        `<option value="${c.code}"${c.code === normalized ? ' selected' : ''}>${c.label}</option>`
    )
    .join('')
}
