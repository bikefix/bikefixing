import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml, formatMoney } from './textFormat.js'

/**
 * Renders a single bike history record (shared between BikesPanel and JobView)
 * preserving shop ECDSA sign-off verification badges and permanent status.
 */
export function renderBikeHistoryEntryHtml(h, { app = null, jobStillExists = false, currentJobId = null } = {}) {
  if (!h) return ''
  const showJobLink = jobStillExists && h.jobId && String(h.jobId) !== String(currentJobId || '')
  return `
    <div class="job-log-item ${h.signedOff ? 'job-log-item-signed' : ''}" data-history-entry-id="${escapeAttr(h.id || '')}">
      <div class="chat-msg-meta">
        <strong>${escapeHtml(h.date || '')}</strong>
        ${
          h.signedOff && h.signOff
            ? `<span class="signoff-verified-badge" data-testid="bike-history-signoff-badge">&#9989; Signed Off by ${escapeHtml(h.shop || h.signOff.shopName || 'Bike Shop')}</span>
               <span class="signoff-verify-pill" data-signoff-verify-badge="${escapeAttr(h.id || '')}">&#128274; Verifying&hellip;</span>`
            : `<span class="local-badge">${escapeHtml(h.type === 'job' ? `Workshop Job (${h.status})` : h.addedBy || 'Bike History')}</span>`
        }
        ${h.cost !== undefined && h.cost !== '' && Number(h.cost) > 0 ? `<span>${formatMoney(h.cost, app)}</span>` : ''}
        ${h.invoiceNumber ? `<span class="local-badge">${escapeHtml(h.invoiceNumber)}</span>` : ''}
        ${
          showJobLink
            ? `<a href="/job/${escapeAttr(h.jobId)}">View Job</a>`
            : !jobStillExists && h.signedOff
              ? `<span class="local-badge" data-testid="permanent-bike-history-badge">Permanent Record</span>`
              : ''
        }
      </div>
      <div><strong>${escapeHtml(h.title || '')}</strong>${h.notes ? ` — ${escapeHtml(h.notes)}` : ''}</div>
    </div>
  `
}

export function triggerFileDownload(contentStr, filename, mimeType = 'application/json') {
  const blob = new Blob([contentStr], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

/**
 * Verifies signed-off records asynchronously and updates matching `[data-signoff-verify-badge]` pills.
 */
export function verifySignOffBadges(wrapper, items = [], core = localFirst) {
  if (!wrapper || !Array.isArray(items) || items.length === 0) return
  const updateVerifyBadge = (badgeKey, check) => {
    const badgeEl = wrapper.querySelector(
      `[data-signoff-verify-badge="${String(badgeKey).replace(/"/g, '\\"')}"]`
    )
    if (!badgeEl) return
    if (check && check.valid) {
      badgeEl.textContent = '🔐 Verified Signature'
      badgeEl.classList.add('is-verified')
      badgeEl.classList.remove('is-invalid')
      badgeEl.setAttribute('data-verified', 'true')
    } else {
      badgeEl.textContent = '⚠️ Signature Mismatch'
      badgeEl.classList.add('is-invalid')
      badgeEl.classList.remove('is-verified')
      badgeEl.setAttribute('data-verified', 'false')
    }
  }
  items.forEach(({ badgeKey, signOff, verifyOpts }) => {
    if (!badgeKey || !signOff) return
    core
      .verifyJobSignOff(signOff, verifyOpts)
      .then((res) => updateVerifyBadge(badgeKey, res))
      .catch(() => updateVerifyBadge(badgeKey, { valid: false }))
  })
}
