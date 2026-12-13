import localFirst, {
  normalizeGeohash,
  encodeGeohash,
  decodeGeohashBounds
} from '../localFirst.js'

const gbpFormatter = new Intl.NumberFormat('en-GB', {
  style: 'currency',
  currency: 'GBP'
})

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

export function formatMoney(amount, app) {
  if (app && typeof app.money === 'function') return app.money(amount)
  return gbpFormatter.format(+(amount || 0))
}

export function calcPrice(services = [], app) {
  if (app && typeof app.price === 'function') return app.price(services)
  const sum = (services || []).reduce((acc, s) => acc + +(s.price || 0) * +(s.num || 1), 0)
  return formatMoney(sum, app)
}

export function roleLabelFor(role) {
  if (role === 'shop') return 'Bike Shop Owner'
  if (role === 'mechanic') return 'Mechanic'
  if (role === 'receptionist') return 'Receptionist'
  return 'Cyclist'
}

export function roleIconFor(role) {
  if (role === 'shop') return '&#128295;'
  if (role === 'mechanic') return '&#128736;'
  if (role === 'receptionist') return '&#128203;'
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

export function shopIdToSlug(shopId) {
  const clean = String(shopId || '')
    .trim()
    .toLowerCase()
  if (!clean) return ''
  return clean
    .replace(/^shop_/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

export function slugToShopId(slug) {
  const clean = String(slug || '')
    .trim()
    .toLowerCase()
  if (!clean) return ''
  const normalized = clean
    .replace(/^shop[_-]/, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return normalized ? `shop_${normalized}` : ''
}

export function getShopStorefrontPath(shopId, pagePath = '') {
  const slug = shopIdToSlug(shopId)
  if (!slug) return '/'
  const cleanPage = String(pagePath || '')
    .trim()
    .replace(/^\/+|\/+$/g, '')
  return cleanPage ? `/shop/${encodeURIComponent(slug)}/${encodeURIComponent(cleanPage)}` : `/shop/${encodeURIComponent(slug)}`
}

export function getShopBookingPath(shopId) {
  const slug = shopIdToSlug(shopId)
  return slug ? `/shop/${encodeURIComponent(slug)}/book` : '/jobs/new'
}

export function getShopCheckInPath(shopId) {
  const slug = shopIdToSlug(shopId)
  return slug ? `/shop/${encodeURIComponent(slug)}/checkin` : '/checkin'
}

/**
 * Preserves the `?emulator=1` flag across client-side navigations when active.
 */
export function preserveEmulatorQuery(targetUrl) {
  const target = String(targetUrl || '/')
  if (typeof window === 'undefined' || !window.location) return target
  const curParams = new URLSearchParams(window.location.search || '')
  if (curParams.get('emulator') !== '1') return target
  if (/[?&]emulator=1(?:&|$)/.test(target)) return target
  const sep = target.includes('?') ? '&' : '?'
  return `${target}${sep}emulator=1`
}

/**
 * Navigates via the SPA router when available, preserving `?emulator=1`, and
 * falling back to full-page navigation when outside router control.
 */
export function navigateApp(app, targetUrl, { replace = false, allowLocationFallback = true } = {}) {
  const fullUrl = preserveEmulatorQuery(targetUrl)
  const routerMethod = replace ? 'replace' : 'push'
  if (app && app.router && typeof app.router[routerMethod] === 'function') {
    app.router[routerMethod](fullUrl)
    return true
  }
  if (app && app.router && typeof app.router.navigate === 'function') {
    app.router.navigate(fullUrl)
    return true
  }
  if (allowLocationFallback && typeof window !== 'undefined' && window.location) {
    if (replace && typeof window.location.replace === 'function') {
      window.location.replace(fullUrl)
    } else {
      window.location.href = fullUrl
    }
    return true
  }
  return false
}

/**
 * Renders a single bike history record (shared between BikesPanel and JobView)
 * preserving shop ECDSA sign-off verification badges and permanent status.
 */
export function renderBikeHistoryEntryHtml(h, { app = null, jobStillExists = false } = {}) {
  if (!h) return ''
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
          jobStillExists
            ? `<a href="/job/${escapeAttr(h.jobId)}">View Job</a>`
            : h.signedOff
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

/** Snapshots active focus and matching input values across a DOM re-render. */
export function captureInputDrafts(wrapper, fieldIds = [], { onlyDirty = false } = {}) {
  const drafts = {}
  const activeElId =
    typeof document !== 'undefined' &&
    document.activeElement &&
    wrapper &&
    wrapper.contains(document.activeElement)
      ? document.activeElement.id
      : ''
  if (!wrapper) return { drafts, activeElId }
  fieldIds.forEach((id) => {
    const el = wrapper.querySelector(`#${id}`)
    if (!el) return
    if (onlyDirty ? el.value !== el.defaultValue : el.value !== '') {
      drafts[id] = el.value
    }
  })
  return { drafts, activeElId }
}

/** Restores snapshotted draft input values and focus after a DOM re-render. */
export function restoreInputDrafts(wrapper, snapshot, { restoreFocus = true, onlyIfChanged = false } = {}) {
  if (!wrapper || !snapshot) return
  Object.entries(snapshot.drafts || {}).forEach(([id, val]) => {
    const el = wrapper.querySelector(`#${id}`)
    if (el && (!onlyIfChanged || el.value !== val)) {
      el.value = val
    }
  })
  if (restoreFocus && snapshot.activeElId) {
    const refocused = wrapper.querySelector(`#${snapshot.activeElId}`)
    if (refocused && typeof refocused.focus === 'function') {
      refocused.focus()
    }
  }
}

export function hasActiveAudioPlayback(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return false
  const players = rootEl.querySelectorAll('audio')
  for (let i = 0; i < players.length; i += 1) {
    const el = players[i]
    if (el && !el.paused && !el.ended) {
      return true
    }
  }
  return false
}

/**
 * Defers background DOM re-renders while a pointer press or voice note playback is active
 * inside `wrapper` so live sync events never detach buttons or interrupt playing `<audio>`.
 */
export function createBackgroundRenderGuard(wrapper, renderFn) {
  if (typeof wrapper === 'function' && renderFn === undefined) {
    renderFn = wrapper
    wrapper = null
  }
  let isPointerActive = false
  let pendingRender = false
  let resetTimer = null
  const watchedAudio = new WeakSet()

  const flushPendingIfIdle = () => {
    if (!pendingRender || isPointerActive) return
    if (wrapper && hasActiveAudioPlayback(wrapper)) return
    if (wrapper && wrapper.isConnected === false) return
    pendingRender = false
    if (typeof renderFn === 'function') {
      renderFn()
    }
  }

  const watchActiveAudio = () => {
    if (!wrapper || typeof wrapper.querySelectorAll !== 'function') return
    wrapper.querySelectorAll('audio').forEach((audioEl) => {
      if (!audioEl || audioEl.paused || audioEl.ended || watchedAudio.has(audioEl)) return
      watchedAudio.add(audioEl)
      const onAudioStop = () => {
        watchedAudio.delete(audioEl)
        setTimeout(flushPendingIfIdle, 0)
      }
      audioEl.addEventListener('pause', onAudioStop, { once: true })
      audioEl.addEventListener('ended', onAudioStop, { once: true })
    })
  }

  const onPointerDown = () => {
    isPointerActive = true
    if (resetTimer) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
  }
  const onPointerRelease = () => {
    if (!isPointerActive) return
    if (resetTimer) clearTimeout(resetTimer)
    resetTimer = setTimeout(() => {
      resetTimer = null
      isPointerActive = false
      flushPendingIfIdle()
    }, 0)
  }

  if (wrapper && typeof wrapper.addEventListener === 'function') {
    wrapper.addEventListener('pointerdown', onPointerDown, true)
    wrapper.addEventListener('mousedown', onPointerDown, true)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pointerup', onPointerRelease, true)
    window.addEventListener('mouseup', onPointerRelease, true)
    window.addEventListener('pointercancel', onPointerRelease, true)
  }

  return {
    schedule() {
      if (isPointerActive || (wrapper && hasActiveAudioPlayback(wrapper))) {
        pendingRender = true
        if (wrapper && hasActiveAudioPlayback(wrapper)) {
          watchActiveAudio()
        }
        return false
      }
      if (typeof renderFn === 'function') {
        renderFn()
      }
      return true
    },
    clearPending() {
      pendingRender = false
    },
    destroy() {
      pendingRender = false
      isPointerActive = false
      if (resetTimer) {
        clearTimeout(resetTimer)
        resetTimer = null
      }
      if (wrapper && typeof wrapper.removeEventListener === 'function') {
        wrapper.removeEventListener('pointerdown', onPointerDown, true)
        wrapper.removeEventListener('mousedown', onPointerDown, true)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerup', onPointerRelease, true)
        window.removeEventListener('mouseup', onPointerRelease, true)
        window.removeEventListener('pointercancel', onPointerRelease, true)
      }
    }
  }
}

export function checkURLHashForDeviceSync() {
  if (typeof window === 'undefined' || !window.location) return null
  const hash = String(window.location.hash || '').trim()
  const search = String(window.location.search || '').trim()
  if (hash === '#draft' || hash.startsWith('#draft?')) {
    return null
  }
  if (
    !hash.includes('sync?') &&
    !hash.includes('share-sync?') &&
    !hash.includes('pair-device?') &&
    !hash.includes('code=') &&
    !search.includes('syncCode=')
  ) {
    return null
  }

  try {
    const rawQuery = hash.includes('?')
      ? hash.substring(hash.indexOf('?') + 1)
      : search.replace(/^\?/, '')
    const params = new URLSearchParams(rawQuery)
    const code = params.get('code') || params.get('syncCode') || params.get('col')
    const pass = params.get('pass') || params.get('pwd') || params.get('password')
    const lan = (params.get('lan') || '').trim()
    const role = (params.get('role') || '').trim()
    const name = (params.get('name') || '').trim()
    const enableFirestore = params.get('fs') === '1'
    let lanProof = null
    const rawLp = params.get('lp')
    if (rawLp) {
      try {
        lanProof = JSON.parse(rawLp)
      } catch {
        lanProof = null
      }
    }
    if (!code || !pass) {
      const err = new Error(
        !code && !pass
          ? 'Incomplete pairing link — missing sync code and passphrase. Scan the QR code again.'
          : !code
            ? 'Incomplete pairing link — missing sync code. Scan the QR code again.'
            : 'Incomplete pairing link — missing passphrase. Scan the QR code again.'
      )
      err.code = 'INCOMPLETE_PAIRING_LINK'
      return Promise.reject(err)
    }

    if (window.history && window.history.replaceState) {
      const safeSearch = new URLSearchParams(window.location.search || '')
      const keysToStrip = [
        'code',
        'syncCode',
        'col',
        'pass',
        'pwd',
        'password',
        'lan',
        'lp',
        'fs',
        'role',
        'name'
      ]
      keysToStrip.forEach((k) => safeSearch.delete(k))
      const qs = safeSearch.toString()
      window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }

    return localFirst.SyncManager.pairDevice(code, pass, lan, lanProof, {
      role,
      displayName: name,
      enableFirestore
    }).then((res) => ({
      code: res.syncCode || code,
      merged: Boolean(res.merged),
      hadLocalRole: Boolean(res.hadLocalRole),
      pairedRole: res.pairedRole || null,
      pairedDisplayName: res.pairedDisplayName || ''
    }))
  } catch {
    return null
  }
}

export function sanitizePartImageSrc(raw) {
  const src = String(raw || '').trim()
  if (!src) return ''
  if (/^(data:image\/(png|jpe?g|webp|gif);base64,|https?:\/\/|\/)/i.test(src)) {
    return src
  }
  return ''
}

export function formatPartPriceHtml(
  part,
  app = null,
  { includeTotal = false, role = localFirst.state?.role } = {}
) {
  const itemPrice = +(part?.itemPrice || 0)
  const labourPrice = +(part?.labourPrice || 0)
  const hasItem = Number.isFinite(itemPrice) && Math.round(itemPrice * 100) > 0
  const hasLabour = Number.isFinite(labourPrice) && Math.round(labourPrice * 100) > 0
  if (!hasItem && !hasLabour) return ''
  if (role === 'shop' || role === 'receptionist') {
    const total = (hasItem ? itemPrice : 0) + (hasLabour ? labourPrice : 0)
    const val = formatMoney(total, app)
    return includeTotal ? `<strong>${val}</strong>` : val
  }
  if (hasItem && hasLabour) {
    const base = `Part ${formatMoney(itemPrice, app)} + Labour ${formatMoney(labourPrice, app)}`
    return includeTotal
      ? `${base} = <strong>${formatMoney(itemPrice + labourPrice, app)}</strong>`
      : base
  }
  if (hasItem) {
    const val = formatMoney(itemPrice, app)
    return includeTotal ? `Part <strong>${val}</strong>` : `Part ${val}`
  }
  const val = formatMoney(labourPrice, app)
  return includeTotal ? `Labour <strong>${val}</strong>` : `Labour ${val}`
}

export function renderPartPickerRowHtml(part, options = {}) {
  const { app = null, buttonAttrs = '', role = localFirst.state?.role } = options
  const safeImg = sanitizePartImageSrc(part.image)
  const priceHtml = formatPartPriceHtml(part, app, { role })

  return `
    <button type="button" class="part-picker-row part-picker-row-clickable" ${buttonAttrs}>
      <div class="part-picker-item-body">
        ${
          safeImg
            ? `<img
                src="${escapeAttr(safeImg)}"
                alt="${escapeAttr(part.title || 'Part photo')}"
                class="part-picker-thumb"
                data-testid="part-picker-thumb-${escapeAttr(part.id || '')}"
                loading="lazy"
                decoding="async"
                onerror="this.style.display='none'"
              />`
            : ''
        }
        <div class="part-picker-info">
          <div class="part-picker-title">
            <strong>${escapeHtml(part.title)}</strong>
          </div>
          ${priceHtml ? `<span class="part-picker-price">${priceHtml}</span>` : ''}
        </div>
      </div>
    </button>
  `
}

export function renderOtherPartPickerOptionHtml() {
  return `
    <button
      type="button"
      class="part-picker-row part-picker-row-clickable part-picker-other-option"
      data-action="open-other-part"
    >
      <span class="part-picker-title"><strong>Other</strong></span>
      <span class="panel-hint">Add a custom part or service</span>
    </button>
  `
}

function renderOtherCheckHtml(prefix, key, idSuffix, label, checked, extraClass = '') {
  return `
    <label class="inline-check-label part-picker-other-check ${extraClass}">
      <input
        type="checkbox"
        id="${prefix}-other-${idSuffix}"
        data-testid="${prefix}-other-${idSuffix}"
        data-other-flag="${key}"
        ${checked ? 'checked' : ''}
      />
      <span>${escapeHtml(label)}</span>
    </label>
  `
}

function renderOtherTextFieldHtml(prefix, key, idSuffix, label, value, extraAttrs = '') {
  return `
    <label class="form-field">
      <span>${escapeHtml(label)}</span>
      <input type="text" id="${prefix}-other-${idSuffix}" data-other-field="${key}" value="${escapeAttr(value ?? '')}" ${extraAttrs} />
    </label>
  `
}

// Workshop-staff-only extras: "More details" reveals catalogue fields plus
// Add to catalogue / Ordering part (-> Awaiting Parts) / Copy part options.
export function renderOtherPartMoreDetailsHtml(prefix, values = {}) {
  const more = Boolean(values.moreDetails)
  return `
    ${renderOtherCheckHtml(prefix, 'moreDetails', 'more', 'More details', more)}
    ${
      more
        ? `
      <div class="part-picker-other-more" data-testid="${prefix}-other-more-details">
        <div class="form-row-3">
          ${renderOtherTextFieldHtml(prefix, 'category', 'category', 'Category', values.category)}
          ${renderOtherTextFieldHtml(prefix, 'make', 'make', 'Make', values.make)}
          <label class="form-field">
            <span>Weight (order)</span>
            <input type="number" step="any" id="${prefix}-other-weight" data-other-field="weight" value="${escapeAttr(values.weight ?? '')}" />
          </label>
        </div>
        <div class="form-row-3">
          ${renderOtherTextFieldHtml(prefix, 'supplierId', 'supplier-id', 'Supplier ID', values.supplierId)}
          ${renderOtherTextFieldHtml(prefix, 'supplierPartNo', 'supplier-part-no', 'Supplier part no', values.supplierPartNo)}
          ${renderOtherTextFieldHtml(prefix, 'barcode', 'barcode', 'Barcode', values.barcode)}
        </div>
        <div class="part-picker-other-options">
          ${renderOtherCheckHtml(prefix, 'addToCatalogue', 'add-catalogue', 'Add part to catalogue', values.addToCatalogue)}
          ${renderOtherCheckHtml(prefix, 'ordering', 'ordering', 'Ordering part (records order date & who ordered)', values.ordering)}
          ${
            values.ordering
              ? renderOtherCheckHtml(
                  prefix,
                  'awaitParts',
                  'await-parts',
                  'Move job to Awaiting Parts',
                  values.awaitParts,
                  'part-picker-other-sub'
                )
              : ''
          }
          ${renderOtherCheckHtml(prefix, 'copyMode', 'copy', 'Copy part', values.copyMode)}
          ${
            values.copyMode
              ? `<div class="panel-hint part-picker-copy-hint" data-testid="${prefix}-other-copy-hint">Copy mode: the next part you click will be copied into this form instead of being added.</div>`
              : ''
          }
        </div>
      </div>`
        : ''
    }
  `
}

export function renderOtherPartFormHtml(prefix, includePrivateCost, values = {}) {
  return `
    <form class="part-picker-other-form" data-testid="${prefix}-other-form">
      <div class="form-row-3">
        <label class="form-field">
          <span>Name</span>
          <input type="text" id="${prefix}-other-name" value="${escapeAttr(values.title || '')}" required />
        </label>
        <label class="form-field">
          <span>Part (£)</span>
          <input type="number" id="${prefix}-other-item-price" min="0" step="0.01" value="${escapeAttr(values.itemPrice ?? 0)}" />
        </label>
        <label class="form-field">
          <span>Labour (£)</span>
          <input type="number" id="${prefix}-other-labour-price" min="0" step="0.01" value="${escapeAttr(values.labourPrice ?? 0)}" />
        </label>
        ${
          includePrivateCost
            ? `<label class="form-field">
                <span>Cost (£, private)</span>
              <input type="number" id="${prefix}-other-cost" min="0" step="0.01" value="${escapeAttr(values.cost ?? 0)}" />
              </label>`
            : ''
        }
      </div>
      ${includePrivateCost ? renderOtherPartMoreDetailsHtml(prefix, values) : ''}
      <div class="card-actions">
        <button type="submit" class="btn btn-primary btn-sm" data-action="${prefix}-add-other-part">
          Add Other
        </button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="${prefix}-cancel-other-part">
          Cancel
        </button>
      </div>
    </form>
  `
}

export function createGeohashMapController(mapEl, options = {}) {
  if (!mapEl) return null
  const {
    initialHash = '',
    accentColor = '#ed6803',
    onSelect = null,
    onError = null
  } = options

  let mapInstance = null
  let leafletLib = null
  let cellRect = null
  let pinMarker = null
  let destroyed = false

  const updateOverlay = (hash) => {
    const cleanHash = normalizeGeohash(hash, 8)
    if (!mapInstance || !leafletLib || !cleanHash) return
    try {
      const b = decodeGeohashBounds(cleanHash)
      if (!b) return
      if (cellRect) cellRect.remove()
      if (pinMarker) pinMarker.remove()
      cellRect = leafletLib
        .rectangle([b.sw, b.ne], { color: accentColor, weight: 2, fillOpacity: 0.2 })
        .addTo(mapInstance)
      pinMarker = leafletLib
        .circleMarker([b.lat, b.lng], {
          radius: 6,
          color: accentColor,
          fillColor: '#fff',
          fillOpacity: 1
        })
        .addTo(mapInstance)
      mapInstance.setView([b.lat, b.lng], Math.max(mapInstance.getZoom(), 16))
    } catch {
      // Headless/jsdom environment without SVG/Canvas renderer
    }
  }

  const selectLatLng = (lat, lng) => {
    const hash = encodeGeohash(lat, lng, 8)
    if (typeof onSelect === 'function') onSelect(hash)
    updateOverlay(hash)
    return hash
  }

  // Expose synchronous hook for tests and programmatic pin drops
  mapEl._pickLatLng = selectLatLng

  if (typeof window !== 'undefined' && !window.__VITEST__) {
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
      .then(([{ default: L }]) => {
        if (destroyed || !mapEl.isConnected) return
        leafletLib = L
        const cleanInitial = normalizeGeohash(initialHash, 8)
        const initialBounds = decodeGeohashBounds(cleanInitial)
        const map = L.map(mapEl, { zoomControl: true }).setView(
          [initialBounds.lat, initialBounds.lng],
          cleanInitial ? 16 : 12
        )
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap contributors',
          maxZoom: 19
        }).addTo(map)

        mapInstance = map
        mapEl._leafletMap = map
        if (cleanInitial) updateOverlay(cleanInitial)

        map.on('click', (e) => {
          if (e && e.latlng) selectLatLng(e.latlng.lat, e.latlng.lng)
        })

        setTimeout(() => {
          if (!destroyed && mapInstance) {
            try {
              mapInstance.invalidateSize()
            } catch {
              // ignore
            }
          }
        }, 50)
      })
      .catch((err) => {
        if (!destroyed && typeof onError === 'function') onError(err)
      })
  }

  return {
    updateOverlay,
    selectLatLng,
    destroy() {
      destroyed = true
      if (mapInstance) {
        try {
          mapInstance.remove()
        } catch {
          // ignore
        }
        mapInstance = null
        cellRect = null
        pinMarker = null
      }
    }
  }
}

const NEW_JOB_DRAFT_HASH_PREFIX = '#draft?'

/**
 * Serializes in-progress New Job form values into a URL fragment (`#draft?...`).
 * Keeping draft state behind `#` ensures it stays strictly local to the browser
 * and is never sent in HTTP requests to servers.
 */
export function serializeNewJobDraftToHash(draft = {}) {
  if (!draft || typeof draft !== 'object') return ''
  const params = new URLSearchParams()
  const add = (key, val) => {
    const str = String(val ?? '')
    if (str.trim()) params.set(key, str)
  }
  add('customerId', draft.customerId)
  add('bikeId', draft.bikeId)
  add('make', draft.make)
  add('model', draft.model)
  add('name', draft.name)
  add('phone', draft.phone)
  add('email', draft.email)
  add('color', draft.color)
  add('due', draft.due)
  add('status', draft.status)
  add('dropoff', draft.dropoff)
  add('notes', draft.notes)
  if (Array.isArray(draft.parts) && draft.parts.length > 0) {
    draft.parts.forEach((p) => {
      if (!p) return
      if (p.type === 'other') {
        const title = String(p.title || '').trim()
        if (!title) return
        params.append(
          'other',
          JSON.stringify({
            title,
            itemPrice: Math.max(0, Number(p.itemPrice) || 0),
            labourPrice: Math.max(0, Number(p.labourPrice) || 0),
            num: Math.max(1, parseInt(p.num ?? p.qty ?? 1, 10) || 1)
          })
        )
        return
      }
      const id = String(p.partId || p.id || '').trim()
      if (!id) return
      const qty = Math.max(1, parseInt(p.num ?? p.qty ?? 1, 10) || 1)
      params.append('part', qty > 1 ? `${id}:${qty}` : id)
    })
  }
  if (Array.isArray(draft.triage) && draft.triage.length > 0) {
    const encodedTriage = draft.triage.map((t) => String(t || '').trim()).filter(Boolean)
    if (encodedTriage.length > 0) {
      params.set('triage', encodedTriage.join(','))
    }
  }
  const qs = params.toString()
  return qs ? `${NEW_JOB_DRAFT_HASH_PREFIX}${qs}` : ''
}

/**
 * Parses a `#draft?...` URL fragment back into a New Job draft object.
 */
export function parseNewJobDraftFromHash(rawHash = '') {
  const hashStr =
    typeof rawHash === 'string' && rawHash !== ''
      ? rawHash
      : typeof window !== 'undefined' && window.location
        ? String(window.location.hash || '')
        : ''
  if (!hashStr.startsWith(NEW_JOB_DRAFT_HASH_PREFIX)) return null
  const rawQuery = hashStr.slice(NEW_JOB_DRAFT_HASH_PREFIX.length)
  if (!rawQuery) return null
  try {
    const params = new URLSearchParams(rawQuery)
    const draft = {}
    const read = (key) => {
      if (!params.has(key)) return
      const val = params.get(key)
      if (val !== null) draft[key] = val
    }
    read('customerId')
    read('bikeId')
    read('make')
    read('model')
    read('name')
    read('phone')
    read('email')
    read('color')
    read('due')
    read('status')
    read('dropoff')
    read('notes')

    const parsePartToken = (token) => {
      const clean = String(token || '').trim()
      if (!clean) return null
      const lastColon = clean.lastIndexOf(':')
      if (lastColon > 0) {
        const maybeQty = clean.slice(lastColon + 1)
        if (/^\d+$/.test(maybeQty)) {
          return {
            partId: clean.slice(0, lastColon),
            num: Math.max(1, parseInt(maybeQty, 10) || 1)
          }
        }
      }
      return { partId: clean, num: 1 }
    }

    const partTokens = params.getAll('part')
    if (partTokens.length === 0 && params.get('parts')) {
      partTokens.push(...params.get('parts').split(','))
    }
    const parsedParts = partTokens.map(parsePartToken).filter((p) => p && p.partId)
    const parsedOtherParts = params
      .getAll('other')
      .map((value) => {
        try {
          const item = JSON.parse(value)
          const title = String(item?.title || '').trim()
          if (!title) return null
          return {
            type: 'other',
            title,
            itemPrice: Math.max(0, Number(item.itemPrice) || 0),
            labourPrice: Math.max(0, Number(item.labourPrice) || 0),
            num: Math.max(1, parseInt(item.num ?? 1, 10) || 1)
          }
        } catch {
          return null
        }
      })
      .filter(Boolean)
    parsedParts.push(...parsedOtherParts)
    if (parsedParts.length > 0) {
      draft.parts = parsedParts
    }

    const rawTriage = params.get('triage')
    if (rawTriage) {
      const parsedTriage = rawTriage
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      if (parsedTriage.length > 0) {
        draft.triage = parsedTriage
      }
    }
    return Object.keys(draft).length > 0 ? draft : null
  } catch {
    return null
  }
}

/**
 * Updates the current page URL's `#draft?...` fragment in-place using the URL API
 * and `history.replaceState` (without triggering navigation or sending data to any server).
 * Preserves unrelated `#sync?` / `#share?` fragments untouched.
 */
export function writeNewJobDraftToUrlHash(draft = null) {
  if (
    typeof window === 'undefined' ||
    !window.location ||
    !window.history ||
    typeof window.history.replaceState !== 'function'
  ) {
    return ''
  }
  const curHash = String(window.location.hash || '')
  if (curHash && !curHash.startsWith(NEW_JOB_DRAFT_HASH_PREFIX) && curHash !== '#draft') {
    return curHash
  }
  const nextHash = draft ? serializeNewJobDraftToHash(draft) : ''
  try {
    const url = new URL(window.location.href)
    if (url.hash === nextHash) return nextHash
    url.hash = nextHash
    window.history.replaceState(window.history.state, '', url.toString())
    return nextHash
  } catch {
    return ''
  }
}

export function isBookingRoutePath(pathname) {
  const clean = String(pathname || '/')
    .trim()
    .replace(/\/+$/, '') || '/'
  return clean === '/jobs/new' || /^\/shop\/[^/]+\/(book|jobs\/new)$/.test(clean)
}

export function renderSelectedShopFooter(footerEl, core = localFirst, options = {}) {
  if (!footerEl) return false
  const isStaff =
    core && typeof core.isWorkshopStaffRole === 'function'
      ? core.isWorkshopStaffRole()
      : core?.state?.role === 'shop' ||
        core?.state?.role === 'mechanic' ||
        core?.state?.role === 'receptionist'
  const info =
    !isStaff && core && typeof core.getSelectedShopInfo === 'function'
      ? core.getSelectedShopInfo()
      : null
  if (!info || !info.shopId) {
    footerEl.style.display = 'none'
    footerEl.innerHTML = ''
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('has-selected-shop-footer')
    }
    return false
  }

  const currentPath =
    options && options.pathname !== undefined
      ? options.pathname
      : typeof window !== 'undefined' && window.location
        ? window.location.pathname
        : '/'
  const onBookingPage = isBookingRoutePath(currentPath)
  const metaParts = [info.openingHours, info.phone].filter(Boolean)
  const isVerifiedShop = Boolean(info.verifiedShop) || Number(info.verifiedCustomerCount || 0) >= 3
  const verifiedBadge = isVerifiedShop
    ? `<span class="selected-shop-verified" data-testid="selected-shop-verified-badge" title="Verified Bike Shop — confirmed active back-and-forth chats with 3+ customers">&#10003; Verified</span>`
    : ''
  const instantBookingBadge = info.instantBookingEnabled
    ? `<span class="shared-badge" data-testid="selected-shop-instant-booking-badge" title="${escapeAttr(
        info.instantBookingSince
          ? `Instant Booking enabled since ${info.instantBookingSince}`
          : 'Instant Booking enabled — bookings confirm immediately'
      )}">&#9889; Instant Booking${info.instantBookingSince ? ` (since ${escapeHtml(info.instantBookingSince)})` : ''}</span>`
    : ''
  const canStartMapChat =
    !onBookingPage &&
    typeof core.startDirectChatWithShop === 'function' &&
    Boolean(
      info.bookingEncryptionPublicKey ||
        core.getSelectedShopPublicKey?.() ||
        (core.isShopEligibleForPublicMap && core.isShopEligibleForPublicMap(info))
    )

  footerEl.style.display = ''
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.add('has-selected-shop-footer')
  }
  footerEl.innerHTML = `
    <div class="selected-shop-footer-inner">
      <div class="selected-shop-footer-info">
        <span class="selected-shop-footer-label">&#128690; Selected Bike Shop:</span>
        <strong class="selected-shop-footer-name" data-testid="selected-shop-footer-name">${escapeHtml(info.shopName)}</strong>
        ${verifiedBadge}
        ${instantBookingBadge}
        ${metaParts.length > 0 ? `<span class="selected-shop-footer-meta" data-testid="selected-shop-footer-meta">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
      </div>
      <div class="selected-shop-footer-actions">
        <a
          href="${escapeAttr(getShopStorefrontPath(info.shopId))}"
          class="btn btn-secondary btn-sm selected-shop-home-btn"
          data-testid="footer-view-shop"
          title="Shop Home"
          aria-label="Shop Home"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 10.5L12 3l9 7.5"></path>
            <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"></path>
          </svg>
        </a>
        ${
          canStartMapChat
            ? `<button type="button" id="btn-footer-chat-shop" class="btn btn-secondary btn-sm" data-testid="footer-chat-shop" title="Encrypted chat with ${escapeAttr(info.shopName)}">&#128172; Chat</button>`
            : ''
        }
        ${
          onBookingPage
            ? ''
            : `<a href="${escapeAttr(getShopBookingPath(info.shopId))}" class="btn btn-primary btn-sm" data-testid="footer-book-job">Book Job</a>`
        }
        <button type="button" id="btn-clear-selected-shop" class="btn btn-text btn-sm selected-shop-close-btn" data-testid="btn-clear-selected-shop" title="Clear selected bike shop" aria-label="Clear selected bike shop">&times;</button>
      </div>
    </div>
  `

  footerEl.querySelector('#btn-footer-chat-shop')?.addEventListener('click', async () => {
    const btn = footerEl.querySelector('#btn-footer-chat-shop')
    if (btn) btn.disabled = true
    try {
      const res = await core.startDirectChatWithShop({
        shopId: info.shopId,
        shopName: info.shopName,
        ownerPublicKey: core.getSelectedShopPublicKey?.() || '',
        bookingEncryptionPublicKey: info.bookingEncryptionPublicKey || ''
      })
      if (res && res.conversation) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: options.app?.route || {} }))
        }
        navigateApp(options.app, `/chat/${encodeURIComponent(res.conversation.id)}`)
      }
    } catch {
      // keep footer usable if failed
    } finally {
      if (btn && btn.isConnected) btn.disabled = false
    }
  })

  footerEl.querySelector('#btn-clear-selected-shop')?.addEventListener('click', () => {
    core.setSelectedShop('')
  })
  return true
}
