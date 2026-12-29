import { STORAGE_KEYS } from '../core/constants.js'
import { resolveIntlLocale } from '../core/currency.js'
import enMessages from './locales/en.json'

export const DEFAULT_LOCALE = 'en'

export const SUPPORTED_LOCALES = Object.freeze([
  { code: 'en', label: 'English' },
  { code: 'pl', label: 'Polski' }
])

const LOCALE_LOADERS = {
  en: async () => enMessages,
  pl: () => import('./locales/pl.json').then((m) => m.default || m)
}

const loadedBundles = new Map([['en', enMessages]])
const pluralRulesCache = new Map()
const listeners = new Set()

let currentLocale = DEFAULT_LOCALE

export function normalizeLocale(code) {
  const clean = String(code || '')
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0]
  return Object.prototype.hasOwnProperty.call(LOCALE_LOADERS, clean) ? clean : DEFAULT_LOCALE
}

export function isSupportedLocale(code) {
  const clean = String(code || '')
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0]
  return Object.prototype.hasOwnProperty.call(LOCALE_LOADERS, clean)
}

export function getSavedLocale() {
  if (typeof localStorage === 'undefined') return DEFAULT_LOCALE
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.LANGUAGE)
    if (saved) return normalizeLocale(saved)
  } catch {
    // ignore storage errors
  }
  return DEFAULT_LOCALE
}

export function getLocale() {
  return currentLocale
}

export function getIntlLocale(code = currentLocale) {
  return resolveIntlLocale(code)
}

const DEFAULT_MAP_CENTERS = Object.freeze({
  en: { lat: 54.2, lng: -2.5, zoom: 6 },
  pl: { lat: 52.1, lng: 19.4, zoom: 6 },
  de: { lat: 51.2, lng: 10.4, zoom: 6 },
  fr: { lat: 46.6, lng: 2.2, zoom: 6 },
  es: { lat: 40.4, lng: -3.7, zoom: 6 }
})

export function getDefaultMapCenter(code = currentLocale) {
  const clean = String(code || '').trim().toLowerCase().split(/[-_]/)[0]
  return DEFAULT_MAP_CENTERS[clean] || { lat: 50.0, lng: 10.0, zoom: 5 }
}

export function getLocaleLabel(code = currentLocale) {
  const normalized = normalizeLocale(code)
  return SUPPORTED_LOCALES.find((l) => l.code === normalized)?.label || normalized
}

function getPluralCategory(locale, count) {
  const num = Number(count)
  const safeNum = Number.isFinite(num) ? num : 0
  try {
    let rules = pluralRulesCache.get(locale)
    if (!rules) {
      rules = new Intl.PluralRules(locale)
      pluralRulesCache.set(locale, rules)
    }
    return rules.select(safeNum)
  } catch {
    return safeNum === 1 ? 'one' : 'other'
  }
}

export function interpolate(template, vars = {}) {
  const text = String(template ?? '')
  if (!vars || typeof vars !== 'object') return text
  return text.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, name) => {
    if (Object.prototype.hasOwnProperty.call(vars, name)) {
      const value = vars[name]
      return value === undefined || value === null ? '' : String(value)
    }
    return match
  })
}

function lookupRaw(key, locale = currentLocale) {
  const activeBundle = loadedBundles.get(locale)
  if (activeBundle && Object.prototype.hasOwnProperty.call(activeBundle, key)) {
    return activeBundle[key]
  }
  if (Object.prototype.hasOwnProperty.call(enMessages, key)) {
    return enMessages[key]
  }
  return null
}

/**
 * Translate a key using the active locale, falling back to English, then `fallback` or `key`.
 * Supports `{{variable}}` double-curly interpolation.
 *
 * @param {string} key
 * @param {Record<string, unknown>} [vars]
 * @param {string} [fallback]
 * @returns {string}
 */
export function t(key, vars = {}, fallback = '') {
  const raw = lookupRaw(key, currentLocale)
  const template = raw !== null ? raw : fallback || String(key || '')
  return interpolate(template, vars)
}

/**
 * Translate a pluralized key using `Intl.PluralRules` for the active locale.
 * Looks up `${baseKey}.${pluralCategory}` (e.g. `.one`, `.few`, `.many`, `.other`).
 *
 * @param {string} baseKey
 * @param {number} count
 * @param {Record<string, unknown>} [vars]
 * @returns {string}
 */
export function tn(baseKey, count, vars = {}) {
  const safeVars = { count, ...vars }
  const activeBundle = loadedBundles.get(currentLocale)
  const category = getPluralCategory(currentLocale, count)

  if (activeBundle) {
    const exactKey = `${baseKey}.${category}`
    if (Object.prototype.hasOwnProperty.call(activeBundle, exactKey)) {
      return interpolate(activeBundle[exactKey], safeVars)
    }
    const otherKey = `${baseKey}.other`
    if (Object.prototype.hasOwnProperty.call(activeBundle, otherKey)) {
      return interpolate(activeBundle[otherKey], safeVars)
    }
  }

  const enCategory = getPluralCategory(DEFAULT_LOCALE, count)
  const enExactKey = `${baseKey}.${enCategory}`
  if (Object.prototype.hasOwnProperty.call(enMessages, enExactKey)) {
    return interpolate(enMessages[enExactKey], safeVars)
  }
  const enOtherKey = `${baseKey}.other`
  if (Object.prototype.hasOwnProperty.call(enMessages, enOtherKey)) {
    return interpolate(enMessages[enOtherKey], safeVars)
  }

  return interpolate(baseKey, safeVars)
}

export async function loadLocale(code) {
  const normalized = normalizeLocale(code)
  if (loadedBundles.has(normalized)) {
    return loadedBundles.get(normalized)
  }
  const loader = LOCALE_LOADERS[normalized]
  if (!loader) return enMessages
  const bundle = await loader()
  loadedBundles.set(normalized, bundle || {})
  return loadedBundles.get(normalized)
}

function applyDocumentLang(code) {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.lang = code
  }
}

export function subscribeLocale(listener) {
  if (typeof listener !== 'function') return () => {}
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function emitLocaleChange(locale) {
  listeners.forEach((fn) => {
    try {
      fn(locale)
    } catch {
      // ignore listener errors
    }
  })
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('bikefix-locale-change', { detail: { locale } }))
  }
}

/**
 * Switch the active UI language, persist it to localStorage, and notify listeners.
 *
 * @param {string} code
 * @param {{ persist?: boolean, notify?: boolean }} [options]
 * @returns {Promise<string>}
 */
export async function setLocale(code, options = {}) {
  const { persist = true, notify = true } = options
  const normalized = normalizeLocale(code)
  await loadLocale(normalized)
  const changed = currentLocale !== normalized
  currentLocale = normalized
  applyDocumentLang(normalized)

  if (persist && typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEYS.LANGUAGE, normalized)
    } catch {
      // ignore storage errors
    }
  }

  if (notify && changed) {
    emitLocaleChange(normalized)
  }

  return normalized
}

/**
 * Initialize locale from localStorage before first render.
 * Returns immediately for English so default startup stays synchronous-fast.
 *
 * @returns {Promise<string>}
 */
export function initLocale() {
  const saved = getSavedLocale()
  if (saved === DEFAULT_LOCALE) {
    currentLocale = DEFAULT_LOCALE
    applyDocumentLang(DEFAULT_LOCALE)
    return Promise.resolve(DEFAULT_LOCALE)
  }
  return setLocale(saved, { persist: false, notify: false })
}

export function renderLanguageOptionsHtml(selectedCode = currentLocale) {
  const normalized = normalizeLocale(selectedCode)
  return SUPPORTED_LOCALES.map(
    (loc) =>
      `<option value="${loc.code}"${loc.code === normalized ? ' selected' : ''}>${loc.label}</option>`
  ).join('')
}
