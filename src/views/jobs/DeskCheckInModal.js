import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml, getShopCheckInPath } from '../viewUtils.js'
import { t } from '../../i18n/index.js'

const DESK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ACTIVE_DESK_TOKEN_STORAGE_KEY = 'bikefix_active_desk_checkin_token'
const CLAIMED_DESK_TOKENS_STORAGE_KEY = 'bikefix_claimed_desk_checkin_tokens'

export function extractDeskCodeFromToken(token) {
  const clean = String(token || '').trim()
  const match = clean.match(/^dsk_([A-Z0-9]{4})_/i)
  if (match) return match[1].toUpperCase()
  return clean.slice(-4).toUpperCase()
}

export function generateDeskCheckInToken() {
  let code = ''
  for (let i = 0; i < 4; i++) {
    code += DESK_CODE_ALPHABET[Math.floor(Math.random() * DESK_CODE_ALPHABET.length)]
  }
  const tsPart = Date.now().toString(36).slice(-4)
  const randPart = Math.random().toString(36).slice(2, 6)
  return `dsk_${code}_${tsPart}${randPart}`
}

function readClaimedDeskTokens() {
  if (typeof localStorage === 'undefined') return []
  try {
    const parsed = JSON.parse(localStorage.getItem(CLAIMED_DESK_TOKENS_STORAGE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === 'string' && t) : []
  } catch {
    return []
  }
}

export function markDeskTokenClaimed(token) {
  const clean = String(token || '').trim()
  if (!clean || typeof localStorage === 'undefined') return
  try {
    const list = readClaimedDeskTokens().filter((t) => t !== clean)
    list.push(clean)
    if (list.length > 100) list.splice(0, list.length - 100)
    localStorage.setItem(CLAIMED_DESK_TOKENS_STORAGE_KEY, JSON.stringify(list))
  } catch {
    // ignore storage errors
  }
}

export function isDeskTokenClaimed(token) {
  const clean = String(token || '').trim()
  if (!clean) return false
  if (readClaimedDeskTokens().includes(clean)) return true
  return (localFirst.state?.jobs || []).some(
    (j) => j && j.booking && j.booking.deskToken === clean
  )
}

export function getOrCreateActiveDeskToken() {
  if (typeof localStorage !== 'undefined') {
    try {
      const existing = String(localStorage.getItem(ACTIVE_DESK_TOKEN_STORAGE_KEY) || '').trim()
      if (existing && !isDeskTokenClaimed(existing)) {
        return existing
      }
    } catch {
      // ignore
    }
  }
  return rotateActiveDeskToken()
}

export function rotateActiveDeskToken(claimedToken = '') {
  if (claimedToken) markDeskTokenClaimed(claimedToken)
  let next = generateDeskCheckInToken()
  while (next === claimedToken || isDeskTokenClaimed(next)) {
    next = generateDeskCheckInToken()
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ACTIVE_DESK_TOKEN_STORAGE_KEY, next)
    } catch {
      // ignore
    }
  }
  return next
}

export function buildDeskCheckInUrl({
  origin = typeof window !== 'undefined' && window.location ? window.location.origin : '',
  shopId = localFirst.getActiveShopId(),
  shopName = localFirst.state?.profile?.shopName ||
    localFirst.state?.profile?.displayName ||
    'Bike Shop',
  deskToken = getOrCreateActiveDeskToken(),
  bookingEncryptionPublicKey = localFirst.state?.profile?.bookingEncryptionPublicKey || '',
  ownerPublicKey = localFirst.CLIENT_ID || '',
  isPublished = Boolean(localFirst.state?.profile?.lastPublicPublishAt),
  lanUrl = ''
} = {}) {
  const path = getShopCheckInPath(shopId)
  const cleanOrigin = String(origin || '').replace(/\/+$/, '')
  const query = deskToken ? `?t=${encodeURIComponent(deskToken)}` : ''
  const baseUrl = `${cleanOrigin}${path}${query}`
  const cleanLanUrl = /^https?:\/\/[^/\s]+/i.test(String(lanUrl || '').trim())
    ? String(lanUrl).trim().replace(/\/+$/, '')
    : ''
  if (isPublished && !cleanLanUrl) {
    return baseUrl
  }
  const params = new URLSearchParams()
  if (!isPublished) {
    if (shopName) params.set('n', shopName)
    if (ownerPublicKey) params.set('pk', ownerPublicKey)
  }
  if (!isPublished || cleanLanUrl) {
    if (bookingEncryptionPublicKey) params.set('bk', bookingEncryptionPublicKey)
  }
  if (cleanLanUrl) {
    params.set('lan', cleanLanUrl)
  }
  const hashStr = params.toString()
  return hashStr ? `${baseUrl}#${hashStr}` : baseUrl
}

export function renderDeskCheckInModalHtml({
  open = false,
  printPlacard = false,
  ready = true,
  deskToken = ''
} = {}) {
  if (!open) return ''
  const profile = localFirst.state?.profile || {}
  const shopId = localFirst.getActiveShopId()
  const shopName = profile.shopName || profile.displayName || 'Bike Shop'
  const isPublished = Boolean(profile.lastPublicPublishAt)
  const activeToken = deskToken || getOrCreateActiveDeskToken()
  const shortCode = extractDeskCodeFromToken(activeToken)
  const lanEnabled = Boolean(
    localFirst.SyncManager?.isTargetEnabled?.('localLan') &&
      localFirst.SyncTargets?.LocalLAN?.getServerUrl?.()
  )
  const lanUrl = lanEnabled ? localFirst.SyncTargets.LocalLAN.getServerUrl() : ''
  const checkInUrl = buildDeskCheckInUrl({
    shopId,
    shopName,
    deskToken: activeToken,
    bookingEncryptionPublicKey: profile.bookingEncryptionPublicKey || '',
    ownerPublicKey: localFirst.CLIENT_ID || '',
    isPublished,
    lanUrl
  })
  const qrSvg = ready && checkInUrl ? localFirst.generateQRCodeSVG(checkInUrl, 260) : ''
  const qrPrintSvg = ready && checkInUrl ? localFirst.generateQRCodeSVG(checkInUrl, 300) : ''

  return `
    <div class="card edit-card jobs-panel desk-checkin-page" data-testid="desk-checkin-qr-modal">
      <div class="card-title job-card-header no-print">
        <div>
          <h2>${escapeHtml(t('desk_qr.heading'))}</h2>
          <div class="panel-hint" style="margin: 4px 0 0;">
            ${escapeHtml(t('desk_qr.subtitle'))}
          </div>
        </div>
        <button type="button" id="btn-close-desk-checkin-modal" data-testid="btn-close-desk-checkin-modal" class="btn btn-text btn-sm">${escapeHtml(t('common.done'))}</button>
      </div>
      <div class="card-text">
          ${
            printPlacard
              ? `
            <div class="desk-checkin-print-placard" data-testid="desk-checkin-print-placard">
              <div class="desk-checkin-placard-header">
                <h3>${escapeHtml(shopName)}</h3>
                <p>${escapeHtml(t('desk_qr.placard_subtitle', { code: shortCode }))}</p>
              </div>
              <div class="desk-checkin-placard-qr">${qrPrintSvg}</div>
              <ol class="desk-checkin-placard-steps">
                <li>${escapeHtml(t('desk_qr.step_1'))}</li>
                <li>${escapeHtml(t('desk_qr.step_2', { code: shortCode }))}</li>
                <li>${escapeHtml(t('desk_qr.step_3'))}</li>
              </ol>
              ${
                profile.openingHours || profile.phone
                  ? `<div class="desk-checkin-placard-footer">
                      ${profile.openingHours ? `<span>${escapeHtml(profile.openingHours)}</span>` : ''}
                      ${profile.openingHours && profile.phone ? ' &middot; ' : ''}
                      ${profile.phone ? `<span>${escapeHtml(profile.phone)}</span>` : ''}
                    </div>`
                  : ''
              }
              <div class="no-print" style="margin-top: 12px; display: flex; gap: 8px; justify-content: center;">
                <button type="button" id="btn-desk-placard-print-now" class="btn btn-primary btn-sm">
                  ${escapeHtml(t('desk_qr.print_ticket_qr'))}
                </button>
                <button type="button" id="btn-desk-placard-close" class="btn btn-secondary btn-sm">
                  ${escapeHtml(t('desk_qr.hide_print_preview'))}
                </button>
              </div>
            </div>
          `
              : ''
          }

          ${
            !ready
              ? `<p class="panel-hint">${escapeHtml(t('desk_qr.preparing'))}</p>`
              : `
            <div class="status-banner status-banner-info" data-testid="desk-checkin-waiting-banner" style="margin-bottom: 12px;">
              <span>
                &#9203; <strong>${escapeHtml(t('desk_qr.waiting_heading', { code: shortCode }))}</strong>
                <code data-testid="desk-checkin-code" style="display:none;">#${escapeHtml(shortCode)}</code>
                ${escapeHtml(t('desk_qr.waiting_hint'))}${!isPublished ? escapeHtml(t('desk_qr.unlisted_hint')) : ''}
              </span>
            </div>

            <div class="tracking-qr-box" data-testid="desk-checkin-qr-box">
              <div class="tracking-qr-svg" data-testid="desk-checkin-qr-svg">${qrSvg}</div>
              <p class="tracking-qr-caption">
                ${escapeHtml(t('desk_qr.scan_caption', { code: shortCode }))}
              </p>
              <div class="role-toggle-row tracking-qr-actions">
                <button type="button" id="btn-copy-desk-checkin-url" data-testid="btn-copy-desk-checkin-url" class="btn btn-primary btn-sm">
                  ${escapeHtml(t('desk_qr.copy_link'))}
                </button>
                <button type="button" id="btn-rotate-desk-qr" data-testid="btn-rotate-desk-qr" class="btn btn-secondary btn-sm">
                  &#128260; ${escapeHtml(t('desk_qr.new_unique_qr'))}
                </button>
                <button type="button" id="btn-print-desk-qr" data-testid="btn-print-desk-qr" class="btn btn-secondary btn-sm">
                  ${escapeHtml(t('desk_qr.print_qr'))}
                </button>
              </div>
            </div>

            <label class="form-field">
              <span>${escapeHtml(t('desk_qr.unique_link_label', { code: shortCode }))}</span>
              <input type="text" id="desk-checkin-url" data-testid="desk-checkin-url" readonly value="${escapeAttr(checkInUrl)}" />
            </label>
          `
          }
      </div>
    </div>
  `
}

export function bindDeskCheckInModalEvents(
  wrapper,
  { onClose, onTogglePrintPlacard, onRotateToken } = {}
) {
  wrapper.querySelector('#btn-close-desk-checkin-modal')?.addEventListener('click', () => {
    if (onClose) onClose()
  })

  wrapper.querySelector('#btn-rotate-desk-qr')?.addEventListener('click', () => {
    if (onRotateToken) onRotateToken()
  })

  wrapper.querySelector('#btn-copy-desk-checkin-url')?.addEventListener('click', (e) => {
    const val = wrapper.querySelector('#desk-checkin-url')?.value || ''
    if (val && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).catch(() => {})
    }
    e.currentTarget.textContent = t('common.copied')
  })

  const triggerPrintSafe = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      try {
        window.print()
      } catch {
        // ignore in headless/jsdom environments
      }
    }
  }

  wrapper.querySelector('#btn-print-desk-qr')?.addEventListener('click', () => {
    if (onTogglePrintPlacard) onTogglePrintPlacard(true)
    setTimeout(triggerPrintSafe, 50)
  })

  wrapper.querySelector('#btn-desk-placard-print-now')?.addEventListener('click', () => {
    triggerPrintSafe()
  })

  wrapper.querySelector('#btn-desk-placard-close')?.addEventListener('click', () => {
    if (onTogglePrintPlacard) onTogglePrintPlacard(false)
  })
}
