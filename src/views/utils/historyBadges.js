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

const signOffVerifyCacheByFn = new WeakMap()
const SIGNOFF_VERIFY_CACHE_MAX = 200

/**
 * Verifies signed-off records asynchronously and updates matching `[data-signoff-verify-badge]` pills.
 * Caches verification results per `core.verifyJobSignOff` function keyed by signature and canonical payload.
 */
export function verifySignOffBadges(wrapper, items = [], core = localFirst) {
  if (
    !wrapper ||
    !Array.isArray(items) ||
    items.length === 0 ||
    typeof core?.verifyJobSignOff !== 'function'
  ) {
    return
  }
  let cache = signOffVerifyCacheByFn.get(core.verifyJobSignOff)
  if (!cache) {
    cache = new Map()
    signOffVerifyCacheByFn.set(core.verifyJobSignOff, cache)
  }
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
    const canonical =
      typeof core.buildCanonicalSignOffPayload === 'function'
        ? core.buildCanonicalSignOffPayload(signOff)
        : JSON.stringify(signOff)
    const expectedShopKey = String(verifyOpts?.shopPublicKey || signOff.shopOwnerPublicKey || '').trim()
    const allowedKeys = Array.isArray(verifyOpts?.allowedPublicKeys)
      ? [...verifyOpts.allowedPublicKeys].sort().join(',')
      : ''
    const cacheKey = `${signOff.signedByPublicKey || ''}|${signOff.signature || ''}|${canonical}|${expectedShopKey}|${allowedKeys}`
    if (cache.has(cacheKey)) {
      const cached = cache.get(cacheKey)
      cache.delete(cacheKey)
      cache.set(cacheKey, cached)
      updateVerifyBadge(badgeKey, cached)
      return
    }
    core
      .verifyJobSignOff(signOff, verifyOpts)
      .then((res) => {
        if (cache.size >= SIGNOFF_VERIFY_CACHE_MAX) {
          const oldestKey = cache.keys().next().value
          if (oldestKey !== undefined) cache.delete(oldestKey)
        }
        cache.set(cacheKey, res)
        updateVerifyBadge(badgeKey, res)
      })
      .catch(() => updateVerifyBadge(badgeKey, { valid: false }))
  })
}
