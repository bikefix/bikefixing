import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml, getShopCheckInPath } from '../viewUtils.js'

export function buildDeskCheckInUrl({
  origin = typeof window !== 'undefined' && window.location ? window.location.origin : '',
  shopId = localFirst.getActiveShopId(),
  shopName = localFirst.state?.profile?.shopName ||
    localFirst.state?.profile?.displayName ||
    'Bike Shop',
  bookingEncryptionPublicKey = localFirst.state?.profile?.bookingEncryptionPublicKey || '',
  ownerPublicKey = localFirst.CLIENT_ID || '',
  isPublished = Boolean(localFirst.state?.profile?.lastPublicPublishAt)
} = {}) {
  const path = getShopCheckInPath(shopId)
  const cleanOrigin = String(origin || '').replace(/\/+$/, '')
  const baseUrl = `${cleanOrigin}${path}`
  if (isPublished) {
    return baseUrl
  }
  const params = new URLSearchParams()
  if (shopName) params.set('n', shopName)
  if (ownerPublicKey) params.set('pk', ownerPublicKey)
  if (bookingEncryptionPublicKey) params.set('bk', bookingEncryptionPublicKey)
  const hashStr = params.toString()
  return hashStr ? `${baseUrl}#${hashStr}` : baseUrl
}

export function renderDeskCheckInModalHtml({ open = false, printPlacard = false, ready = true } = {}) {
  if (!open) return ''
  const profile = localFirst.state?.profile || {}
  const shopId = localFirst.getActiveShopId()
  const shopName = profile.shopName || profile.displayName || 'Bike Shop'
  const isPublished = Boolean(profile.lastPublicPublishAt)
  const checkInUrl = buildDeskCheckInUrl({
    shopId,
    shopName,
    bookingEncryptionPublicKey: profile.bookingEncryptionPublicKey || '',
    ownerPublicKey: localFirst.CLIENT_ID || '',
    isPublished
  })
  const qrSvg = ready && checkInUrl ? localFirst.generateQRCodeSVG(checkInUrl, 260) : ''
  const qrPrintSvg = ready && checkInUrl ? localFirst.generateQRCodeSVG(checkInUrl, 300) : ''

  return `
    <div class="share-modal-backdrop" data-testid="desk-checkin-qr-modal">
      <div class="card edit-card share-modal-card">
        <div class="card-title">
          <h2>Front-Desk Walk-In Check-In QR</h2>
          <div class="panel-hint" style="margin: 4px 0 0;">
            Place this QR code on your front counter for walk-in customers &mdash; even if they have never used Bikefix before.
          </div>
        </div>
        <div class="card-text">
          ${
            printPlacard
              ? `
            <div class="desk-checkin-print-placard" data-testid="desk-checkin-print-placard">
              <div class="desk-checkin-placard-header">
                <h3>${escapeHtml(shopName)}</h3>
                <p>Walk-In Bike Repair Check-In</p>
              </div>
              <div class="desk-checkin-placard-qr">${qrPrintSvg}</div>
              <ol class="desk-checkin-placard-steps">
                <li>Point your phone camera at this QR code (no app download or account needed).</li>
                <li>Enter your name &amp; phone number to claim your live repair ticket.</li>
                <li>Hand your bike to the desk &mdash; our team fills in the rest and messages you when it's ready!</li>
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
                  Print Counter Sign Now
                </button>
                <button type="button" id="btn-desk-placard-close" class="btn btn-secondary btn-sm">
                  Hide Print Preview
                </button>
              </div>
            </div>
          `
              : ''
          }

          ${
            !ready
              ? '<p class="panel-hint">Preparing your shop encryption key for walk-in check-in&hellip;</p>'
              : `
            <div class="status-banner ${isPublished ? 'status-banner-success' : 'status-banner-info'}" style="margin-bottom: 12px;">
              <span>
                ${
                  isPublished
                    ? '&#9989; <strong>Ready for your front counter!</strong> When a walk-in customer scans this QR, their repair ticket arrives live in your workshop list so the team can fill out bike details, parts &amp; labour.'
                    : '&#8505;&#65039; <strong>Works immediately (unlisted mode):</strong> Your shop booking key is embedded in this QR so walk-ins can check in without publishing to the public map. Publishing your storefront makes this QR even shorter.'
                }
              </span>
            </div>

            <div class="tracking-qr-box" data-testid="desk-checkin-qr-box">
              <div class="tracking-qr-svg" data-testid="desk-checkin-qr-svg">${qrSvg}</div>
              <p class="tracking-qr-caption">
                Walk-in customers scan this with their phone camera to check themselves in and claim a live repair ticket at <strong>${escapeHtml(shopName)}</strong>.
              </p>
              <div class="role-toggle-row tracking-qr-actions">
                <button type="button" id="btn-copy-desk-checkin-url" data-testid="btn-copy-desk-checkin-url" class="btn btn-primary btn-sm">
                  Copy Check-In Link
                </button>
                <button type="button" id="btn-print-desk-qr" data-testid="btn-print-desk-qr" class="btn btn-secondary btn-sm">
                  Print Counter Sign
                </button>
              </div>
            </div>

            <label class="form-field">
              <span>Front-Desk Walk-In Check-In Link</span>
              <input type="text" id="desk-checkin-url" data-testid="desk-checkin-url" readonly value="${escapeAttr(checkInUrl)}" />
            </label>
          `
          }
        </div>
        <div class="card-actions no-print">
          <button type="button" id="btn-close-desk-checkin-modal" data-testid="btn-close-desk-checkin-modal" class="btn btn-primary">Done</button>
        </div>
      </div>
    </div>
  `
}

export function bindDeskCheckInModalEvents(
  wrapper,
  { onClose, onTogglePrintPlacard } = {}
) {
  wrapper.querySelector('#btn-close-desk-checkin-modal')?.addEventListener('click', () => {
    if (onClose) onClose()
  })

  wrapper.querySelector('#btn-copy-desk-checkin-url')?.addEventListener('click', (e) => {
    const val = wrapper.querySelector('#desk-checkin-url')?.value || ''
    if (val && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).catch(() => {})
    }
    e.currentTarget.textContent = 'Copied!'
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
