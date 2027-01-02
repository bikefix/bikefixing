const FMT_CACHE = new Map()
const FMT_CACHE_MAX = 24

function normalizeLocale(locale) {
  if (!locale || (Array.isArray(locale) && locale.length === 0)) return undefined
  return locale
}

export function getCachedDateTimeFormat(locale, key, options) {
  const normLocale = normalizeLocale(locale)
  const cacheKey = `${Array.isArray(normLocale) ? normLocale.join(',') : normLocale || 'default'}|${key}`
  const existing = FMT_CACHE.get(cacheKey)
  if (existing) {
    FMT_CACHE.delete(cacheKey)
    FMT_CACHE.set(cacheKey, existing)
    return existing
  }
  const formatter = new Intl.DateTimeFormat(normLocale, options)
  if (FMT_CACHE.size >= FMT_CACHE_MAX) {
    const oldestKey = FMT_CACHE.keys().next().value
    if (oldestKey !== undefined) FMT_CACHE.delete(oldestKey)
  }
  FMT_CACHE.set(cacheKey, formatter)
  return formatter
}

export function formatShortDayMonth(date, locale, includeYear = false) {
  const key = includeYear ? 'dmy' : 'dm'
  const options = includeYear
    ? { day: 'numeric', month: 'short', year: 'numeric' }
    : { day: 'numeric', month: 'short' }
  return getCachedDateTimeFormat(locale, key, options).format(date)
}

export function formatShortTime(date, locale) {
  return getCachedDateTimeFormat(locale, 'hm', { hour: '2-digit', minute: '2-digit' }).format(date)
}
