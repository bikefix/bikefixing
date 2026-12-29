import { escapeHtml } from '../viewUtils.js'
import { t } from '../../i18n/index.js'

/**
 * Normalizes a phone string into a safe `tel:` href value.
 * Returns empty string if no dialable digits are present.
 */
export function formatTelHref(phone) {
  const cleaned = String(phone || '').replace(/[^\d+]/g, '')
  if (!/\d{3,}/.test(cleaned)) return ''
  return `tel:${cleaned}`
}

/**
 * Validates an external website URL for safe rendering in a link.
 */
export function getSafeExternalUrl(url) {
  const raw = String(url || '').trim()
  if (!raw || /\s/.test(raw)) return ''
  if (!/^https?:\/\/[^/\s]+\.[^/\s]+/i.test(raw)) return ''
  return raw
}

/**
 * Builds the HTML content for a directory bike shop Leaflet popup
 * (including clickable phone, opening hours, and website link).
 */
export function buildDirectoryShopPopupHtml(shop) {
  const name = escapeHtml(shop?.name || '')
  const phone = String(shop?.phone || '').trim()
  const telHref = formatTelHref(phone)
  const phoneHtml = phone
    ? telHref
      ? `📞 <a href="${escapeHtml(telHref)}">${escapeHtml(phone)}</a>`
      : `📞 ${escapeHtml(phone)}`
    : ''
  const hoursHtml = shop?.openingHours ? `🕒 ${escapeHtml(shop.openingHours)}` : ''
  const safeUrl = getSafeExternalUrl(shop?.website)
  const websiteHtml = safeUrl
    ? `<br/><a href="${escapeHtml(safeUrl)}" target="_blank" rel="noopener noreferrer">${escapeHtml(t('home.directory_website'))}</a>`
    : ''
  const detailsHtml = [phoneHtml, hoursHtml].filter(Boolean).join('<br/>')
  const footerNote = detailsHtml
    ? t('home.directory_confirm_note')
    : t('home.independent_shop_popup', { geohash: shop?.geohash || '' })

  return (
    `<strong>${name}</strong>` +
    (detailsHtml ? `<br/><span style="font-size:0.85em;">${detailsHtml}</span>` : '') +
    websiteHtml +
    `<br/><span style="font-size:0.8em; opacity:0.8;">${escapeHtml(footerNote)}</span>`
  )
}

/**
 * Merges two arrays of directory shops, deduplicating by geohash + lowercased name.
 */
export function mergeDirectoryShopLists(existing = [], incoming = []) {
  const byKey = new Map()
  for (const list of [existing, incoming]) {
    if (!Array.isArray(list)) continue
    for (const s of list) {
      if (!s || !s.geohash || !s.name) continue
      const key = `${s.geohash}|${String(s.name).trim().toLowerCase()}`
      const prev = byKey.get(key)
      if (!prev) {
        byKey.set(key, s)
      } else {
        byKey.set(key, {
          ...prev,
          phone: prev.phone || s.phone || '',
          openingHours: prev.openingHours || s.openingHours || '',
          website: prev.website || s.website || ''
        })
      }
    }
  }
  return Array.from(byKey.values())
}
