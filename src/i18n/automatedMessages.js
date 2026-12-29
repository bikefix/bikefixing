import { t } from './index.js'

const KNOWN_STATUSES = new Set([
  'Booked',
  'ToDo',
  'AwaitingParts',
  'AwaitingCustomer',
  'Ready',
  'Collected',
  'filed'
])

const DEFAULT_REASON_KEYS = Object.freeze({
  'Booking cancelled by bike shop': 'auto.reason.cancelled_default',
  'Unable to accept booking at this time': 'auto.reason.rejected_default',
  'See job details': 'auto.reason.see_job_details',
  'No reason provided': 'auto.reason.no_reason_provided',
  'No reason given': 'auto.reason.no_reason_provided',
  'Auto-accepted': 'auto.log.auto_accepted'
})

function translateStatus(status) {
  const clean = String(status || '').trim()
  if (!clean) return ''
  return KNOWN_STATUSES.has(clean) ? t(`status.${clean}`, {}, clean) : clean
}

export function translateDefaultReason(reason, fallbackKey = '') {
  const clean = String(reason || '').trim()
  if (!clean) return fallbackKey ? t(fallbackKey) : ''
  const mappedKey = DEFAULT_REASON_KEYS[clean]
  return mappedKey ? t(mappedKey, {}, clean) : clean
}

/**
 * Translates structured notification metadata vars (like status codes and known default reasons)
 * without mutating the stored English backend object.
 */
export function localizeAutomatedVars(vars = {}) {
  if (!vars || typeof vars !== 'object') return {}
  const out = { ...vars }
  if (typeof out.status === 'string' && out.status) {
    out.status = translateStatus(out.status)
  }
  if (typeof out.reason === 'string') {
    out.reason = translateDefaultReason(out.reason, 'auto.reason.no_reason_provided')
  }
  if (typeof out.note === 'string' && out.note) {
    out.note = translateDefaultReason(out.note)
  }
  if (typeof out.time === 'string' && out.time === 'Confirmed') {
    out.time = t('auto.reason.confirmed')
  }
  return out
}

/**
 * Renders a localized string from optional `i18nKey` + `i18nVars` metadata,
 * falling back cleanly to the canonical English backend string.
 */
export function formatAutomatedText(key, vars, fallback = '') {
  if (!key) return String(fallback ?? '')
  return t(key, localizeAutomatedVars(vars), String(fallback ?? ''))
}

function formatSingleJobLogSegment(segment) {
  const raw = String(segment || '').trim()
  if (!raw) return ''

  let m = raw.match(/^Status\s*→\s*([A-Za-z]+)$/)
  if (m) {
    return t('auto.log.status_arrow', { status: translateStatus(m[1]) }, raw)
  }

  if (raw === '[filed] Automatically archived after 90 days in Collected') {
    return t('auto.log.auto_archived', {}, raw)
  }

  if (raw === '[Instant Booking] Booking confirmed automatically') {
    return t('auto.log.instant_confirmed', {}, raw)
  }

  m = raw.match(/^\[Instant Booking\]\s*Confirmed drop-off time:\s*(.+)$/)
  if (m) {
    return t('auto.log.instant_confirmed_time', { time: m[1].trim() }, raw)
  }

  m = raw.match(/^\[Accepted\]\s*Confirmed drop-off time:\s*([^(]+?)(?:\s*\((.+)\))?$/)
  if (m) {
    const time = m[1].trim()
    const note = m[2] ? translateDefaultReason(m[2].trim()) : ''
    return note
      ? t('auto.log.accepted_time_note', { time, note }, raw)
      : t('auto.log.accepted_time', { time }, raw)
  }

  m = raw.match(/^\[Accepted\]\s*Booking accepted(?::\s*(.+))?$/)
  if (m) {
    const note = m[1] ? translateDefaultReason(m[1].trim()) : ''
    return note
      ? t('auto.log.accepted_note', { note }, raw)
      : t('auto.log.accepted', {}, raw)
  }

  m = raw.match(/^\[Rescheduled\]\s*New confirmed drop-off time:\s*([^(]+?)(?:\s*\((.+)\))?$/)
  if (m) {
    const time = m[1].trim()
    const note = m[2] ? translateDefaultReason(m[2].trim()) : ''
    return note
      ? t('auto.log.rescheduled_note', { time, note }, raw)
      : t('auto.log.rescheduled', { time }, raw)
  }

  m = raw.match(/^\[Cancelled\]\s*(.+)$/)
  if (m) {
    return t('auto.log.cancelled', { reason: translateDefaultReason(m[1]) }, raw)
  }

  m = raw.match(/^\[Rejected\]\s*(.+)$/)
  if (m) {
    return t('auto.log.rejected', { reason: translateDefaultReason(m[1]) }, raw)
  }

  m = raw.match(/^\[Signed Off\]\s*Signed off by\s+(.+?)\s*\(([^)]+)\)(?::\s*(.+))?$/)
  if (m) {
    const name = m[1].trim()
    const shop = m[2].trim()
    const note = m[3] ? m[3].trim() : ''
    return note
      ? t('auto.log.signed_off_note', { name, shop, note }, raw)
      : t('auto.log.signed_off', { name, shop }, raw)
  }

  m = raw.match(/^\[([A-Za-z]+)\]\s*(.+)$/)
  if (m && KNOWN_STATUSES.has(m[1])) {
    return `[${translateStatus(m[1])}] ${translateDefaultReason(m[2])}`
  }

  return raw
}

/**
 * Formats a persisted English `job.logs[date].note` string for display in the active UI locale.
 * Supports compound ` • `-joined entries while preserving free-text user notes untouched.
 */
export function formatJobLogNote(note, count = 1) {
  const clean = String(note || '').trim()
  if (!clean) {
    return t('auto.log.logged_count', { count: count || 1 }, `Logged (${count || 1})`)
  }
  return clean
    .split(/\s*•\s*/)
    .map((seg) => formatSingleJobLogSegment(seg))
    .filter(Boolean)
    .join(' • ')
}
