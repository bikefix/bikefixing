import localFirst, { normalizeGeohash, encodeGeohash } from '../localFirst.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput,
  formatGeohashAreaHint
} from '../postcodeLookup.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatUserError } from '../core/errorMessages.js'
import { attachShopDirectoryAssist } from '../core/ukDirectoryLookup.js'
import {
  escapeHtml,
  escapeAttr,
  roleLabelFor,
  syncAppUser,
  checkURLHashForDeviceSync,
  createGeohashMapController
} from './viewUtils.js'

export { checkURLHashForDeviceSync }

export function renderLoginView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'login-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let publicKeyStr = localFirst.CLIENT_ID || ''
  let feedbackMsg = ''
  let feedbackType = 'info'
  let showGeohashMap = false
  let mapController = null
  let directoryAssist = null

  function setFeedback(msg, type = 'info') {
    feedbackMsg = msg
    feedbackType = type
  }

  function destroyLeafletMap() {
    if (mapController) {
      mapController.destroy()
      mapController = null
    }
  }

  function destroyDirectoryAssist() {
    if (directoryAssist) {
      directoryAssist.destroy()
      directoryAssist = null
    }
  }

  function updateAppUser() {
    syncAppUser(app, localFirst, publicKeyStr)
  }

  const pairPromise = checkURLHashForDeviceSync()
  if (pairPromise && typeof pairPromise.then === 'function') {
    pairPromise
      .then((res) => {
        if (res) {
          updateAppUser()
          setFeedback(
            `Device connected. Sync is ready (Channel ${res.code}).`,
            'success'
          )
          render()
        }
      })
      .catch((err) => {
        setFeedback(formatUserError(err, { kind: 'pairing' }), 'error')
        render()
      })
  }

  let isPointerActiveInWrapper = false
  let deferredBackgroundRender = false
  const onWrapperPointerDown = () => {
    isPointerActiveInWrapper = true
  }
  const onWindowPointerUp = () => {
    if (!isPointerActiveInWrapper) return
    isPointerActiveInWrapper = false
    if (deferredBackgroundRender) {
      deferredBackgroundRender = false
      setTimeout(() => {
        if (wrapper.isConnected && !isPointerActiveInWrapper) render()
      }, 0)
    }
  }
  wrapper.addEventListener('pointerdown', onWrapperPointerDown, true)
  wrapper.addEventListener('mousedown', onWrapperPointerDown, true)
  if (typeof window !== 'undefined') {
    window.addEventListener('pointerup', onWindowPointerUp, true)
    window.addEventListener('pointercancel', onWindowPointerUp, true)
    window.addEventListener('mouseup', onWindowPointerUp, true)
  }

  function scheduleBackgroundRender() {
    if (!wrapper.isConnected) return
    if (isPointerActiveInWrapper) {
      deferredBackgroundRender = true
      return
    }
    render()
  }

  const unsubSyncChange = localFirst.subscribe((detail) => {
    if (!wrapper.isConnected) {
      unsubSyncChange()
      return
    }
    if (detail && detail.type === 'sync_error') {
      setFeedback(
        detail.message || formatUserError(detail.error, { kind: 'channel' }),
        'error'
      )
      scheduleBackgroundRender()
      return
    }
    if (
      detail &&
      (detail.type === 'multi_device_sync' ||
        detail.type === 'profile_conflict' ||
        detail.type === 'profile_conflict_resolved')
    ) {
      const activeTag = document.activeElement?.tagName?.toUpperCase()
      if (activeTag !== 'INPUT' && activeTag !== 'TEXTAREA') {
        updateAppUser()
        scheduleBackgroundRender()
      }
    }
  })

  localFirst.CryptoKeys.getOrCreateUserKeyPair()
    .then((kp) => {
      if (kp && kp.publicKeyBase64) {
        publicKeyStr = kp.publicKeyBase64
        localFirst.CLIENT_ID = kp.publicKeyBase64
        updateAppUser()
      }
    })
    .catch(() => {})

  function render() {
    const role = localFirst.state.role
    const profile = localFirst.state.profile || {}

    wrapper.innerHTML = `
      <div class="card edit-card local-identity-card" data-testid="local-identity-view">
        <div class="card-title">
          <h2>Profile, Role &amp; Shop Location</h2>
        </div>
        <div class="card-text">
          <p class="panel-hint">
            Configure your local workshop role, contact info, and shop map location. To sync or back up your data, open <a href="/sync">Data Sync</a>.
          </p>

          ${
            feedbackMsg
              ? `<div class="status-banner status-banner-${feedbackType}" data-testid="sync-feedback-banner" data-feedback-type="${feedbackType}"${feedbackType === 'error' ? ' role="alert"' : ''}>${escapeHtml(feedbackMsg)}</div>`
              : ''
          }
          ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}

          <div class="form-field">
            <span>Active Mode / Role</span>
            <div class="role-toggle-row">
              <button
                type="button"
                id="btn-role-shop"
                class="btn ${role === 'shop' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-shop"
              >
                &#128295; Bike Shop Owner
              </button>
              <button
                type="button"
                id="btn-role-mechanic"
                class="btn ${role === 'mechanic' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-mechanic"
              >
                &#128736; Mechanic
              </button>
              <button
                type="button"
                id="btn-role-receptionist"
                class="btn ${role === 'receptionist' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-receptionist"
              >
                &#128203; Receptionist
              </button>
              <button
                type="button"
                id="btn-role-customer"
                class="btn ${role === 'customer' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-customer"
              >
                &#128690; Cyclist
              </button>
            </div>
          </div>

          ${
            role !== 'customer'
              ? `
            <label class="form-field" style="margin-bottom: 8px;">
              <span>Bike Shop Name</span>
              <input
                type="text"
                id="identity-shop-name"
                data-testid="input-shop-name"
                value="${escapeAttr(profile.shopName || '')}"
                placeholder="e.g. Camden Bikefix"
                autocomplete="off"
              />
              <div
                id="profile-shop-suggestions"
                data-testid="profile-shop-suggestions"
                class="shop-directory-suggestions"
              ></div>
            </label>
          `
              : ''
          }

          ${(() => {
            const isStaffRole = role === 'mechanic' || role === 'receptionist'
            const savedStaff = isStaffRole ? localFirst.getStaffNames(role) : []
            const savedMechCount = localFirst.getStaffNames('mechanic').length
            const savedRecCount = localFirst.getStaffNames('receptionist').length
            const roleWord = role === 'mechanic' ? 'mechanic' : 'receptionist'
            return `
          <div class="form-row-3">
            <label class="form-field">
              <span>${role === 'shop' ? 'Your Name (Owner)' : role === 'mechanic' ? 'Mechanic Name' : role === 'receptionist' ? 'Receptionist Name' : 'Your Name'}</span>
              ${
                isStaffRole && savedStaff.length > 0
                  ? `
                <select
                  id="identity-staff-select"
                  data-testid="select-saved-staff"
                  class="form-select"
                  style="margin-bottom: 6px;"
                >
                  <option value="">-- Choose saved ${roleWord} --</option>
                  ${savedStaff
                    .map(
                      (n) =>
                        `<option value="${escapeAttr(n)}" ${n === (profile.displayName || '') ? 'selected' : ''}>${escapeAttr(n)}</option>`
                    )
                    .join('')}
                  <option value="__new__">+ Add new ${roleWord}...</option>
                </select>
              `
                  : ''
              }
              <input
                type="text"
                id="identity-display-name"
                value="${escapeAttr(profile.displayName || '')}"
                placeholder="${isStaffRole ? `Enter ${roleWord} name` : 'Display Name'}"
              />
              ${
                role === 'shop' && (savedMechCount > 0 || savedRecCount > 0)
                  ? `<div class="panel-hint" style="margin: 4px 0 0 0;">Saved staff: ${savedMechCount} mechanic(s), ${savedRecCount} receptionist(s).</div>`
                  : isStaffRole
                    ? `<div class="panel-hint" style="margin: 4px 0 0 0;">Saved to the ${roleWord} list on save${profile.ownerName ? ` (Shop Owner stays ${escapeAttr(profile.ownerName)})` : ''}.</div>`
                    : ''
              }
            </label>
            <label class="form-field">
              <span>Phone (optional)</span>
              <input type="tel" id="identity-phone" value="${escapeAttr(profile.phone || '')}" placeholder="Phone" />
            </label>
            <label class="form-field">
              <span>Email (optional)</span>
              <input type="email" id="identity-email" value="${escapeAttr(profile.email || '')}" placeholder="Email" />
            </label>
          </div>
          `
          })()}

          ${
            role !== 'customer'
              ? `
            <label class="form-field" style="margin-top: 8px;">
              <span>Opening Hours (required for public map listing)</span>
              <input
                type="text"
                id="identity-opening-hours"
                data-testid="input-opening-hours"
                value="${escapeAttr(profile.openingHours || '')}"
                placeholder="e.g. Mon–Fri 9:00–18:00, Sat 10:00–16:00"
              />
            </label>

            <div class="form-row-2" style="margin-top: 8px;">
              <label class="form-field">
                <span>Shop Address (for Invoices, optional)</span>
                <input
                  type="text"
                  id="identity-business-address"
                  data-testid="input-business-address"
                  value="${escapeAttr(profile.businessAddress || '')}"
                  placeholder="e.g. 42 Chalk Farm Road, London NW1 8AJ"
                />
              </label>
              <label class="form-field">
                <span>VAT Registration Number (optional)</span>
                <input
                  type="text"
                  id="identity-vat-number"
                  data-testid="input-vat-number"
                  value="${escapeAttr(profile.vatNumber || '')}"
                  placeholder="e.g. GB 123 4567 89"
                />
              </label>
            </div>

            <label class="form-field" style="margin-top: 8px;">
              <span>Invoice Payment Terms &amp; Bank Details (optional)</span>
              <input
                type="text"
                id="identity-payment-terms"
                data-testid="input-payment-terms"
                value="${escapeAttr(profile.paymentTerms || '')}"
                placeholder="e.g. Payment due on collection. BACS: 00-00-00 / 12345678"
              />
            </label>

            <label class="form-field" style="margin-top: 8px;">
              <span>Shop Location (Postcode or Area)</span>
              <div class="input-with-icon" style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
                <input
                  type="text"
                  id="identity-geohash"
                  data-testid="input-shop-geohash"
                  value="${escapeAttr(profile.geohash || '')}"
                  placeholder="e.g. NW1 8AF or Camden"
                  style="min-width: 180px; max-width: 220px;"
                />
                <button
                  type="button"
                  id="btn-lookup-geohash"
                  data-testid="btn-lookup-geohash"
                  class="btn btn-secondary btn-sm"
                >
                  Find
                </button>
                <button
                  type="button"
                  id="btn-open-geohash-map"
                  data-testid="btn-open-geohash-map"
                  class="btn btn-secondary btn-sm"
                  title="Pick shop location on map"
                  aria-label="Open Shop Location Map"
                >
                  &#128506;
                </button>
              </div>
              <div id="profile-location-hint" data-testid="profile-location-hint" class="panel-hint" style="margin: 4px 0 0 0;">
                ${
                  profile.geohash
                    ? (() => {
                        const hint = formatGeohashAreaHint(profile.geohash)
                        return hint
                          ? `Area: <strong>${escapeAttr(hint)}</strong> (<code>${escapeAttr(profile.geohash)}</code>)`
                          : `Location code: <code>${escapeAttr(profile.geohash)}</code>`
                      })()
                    : 'Enter a UK postcode (e.g. NW1 8AF), area name, or click the map button.'
                }
              </div>
            </label>

            ${
              showGeohashMap
                ? `
              <div class="bike-history-drawer" data-testid="geohash-map-modal" style="margin: 10px 0;">
                <div class="job-card-header" style="margin-bottom: 8px;">
                  <strong>Click Map to Set Shop Location</strong>
                  <div class="role-toggle-row">
                    <button type="button" id="btn-geohash-gps" class="btn btn-secondary btn-sm">Use GPS</button>
                    <button type="button" id="btn-close-geohash-map" class="btn btn-text btn-sm">Close</button>
                  </div>
                </div>
                <div
                  id="geohash-leaflet-map"
                  data-testid="geohash-leaflet-map"
                  style="width: 100%; height: 320px; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; overflow: hidden;"
                ></div>
                <div id="geohash-map-readout" class="panel-hint" style="margin-top: 6px;">
                  ${profile.geohash ? `Selected geohash: <code>${escapeAttr(profile.geohash)}</code>` : 'Click anywhere on the map to generate an 8-character geohash.'}
                </div>
              </div>
            `
                : ''
            }
          `
              : ''
          }

          <div class="card-actions" style="justify-content: flex-start; padding-left: 0; flex-wrap: wrap;">
            <button type="button" id="btn-save-profile" class="btn btn-primary btn-sm">
              Save Local Profile
            </button>
            <button
              type="button"
              id="btn-pwa-install"
              data-testid="btn-pwa-install"
              class="btn btn-primary btn-sm"
              style="display:${typeof window !== 'undefined' && window.__BIKEFIX_INSTALL_PROMPT__ ? '' : 'none'};"
            >
              Install App
            </button>
            <a href="/sync" class="btn btn-secondary btn-sm">Data Sync</a>
            <a href="/notifications" class="btn btn-secondary btn-sm" data-testid="nav-notifications-link">&#128276; Notifications</a>
            ${
              localFirst.canManageCustomers(role)
                ? `<a href="/customers" class="btn btn-secondary btn-sm" data-testid="nav-customers-link">Customers</a>`
                : ''
            }
            <a href="/jobs" class="btn btn-secondary btn-sm">Go to Jobs</a>
          </div>
        </div>
      </div>
    `

    bindEvents()
  }

  function saveProfileWithRole(targetRole, options = {}) {
    const currentRole = localFirst.state.role
    const currentSavedDisplay = String(localFirst.state.profile?.displayName || '').trim()
    const typedName =
      options.displayNameOverride !== undefined
        ? String(options.displayNameOverride || '').trim()
        : wrapper.querySelector('#identity-display-name')?.value.trim() || ''
    const didEditName =
      options.displayNameOverride !== undefined ||
      (Boolean(typedName) && typedName !== currentSavedDisplay)
    const displayName =
      targetRole === currentRole || didEditName
        ? typedName || localFirst.getNameForRole(targetRole) || roleLabelFor(targetRole)
        : localFirst.getNameForRole(targetRole) || roleLabelFor(targetRole)
    const shopNameRaw = wrapper.querySelector('#identity-shop-name')?.value.trim()
    const shopName =
      targetRole === 'customer'
        ? localFirst.state.profile?.shopName || ''
        : shopNameRaw ||
          localFirst.state.profile?.shopName ||
          (targetRole === 'shop' ? displayName : '')
    const phone = wrapper.querySelector('#identity-phone')?.value.trim() || ''
    const email = wrapper.querySelector('#identity-email')?.value.trim() || ''
    const openingHoursRaw = wrapper.querySelector('#identity-opening-hours')?.value.trim()
    const openingHours =
      targetRole === 'customer'
        ? localFirst.state.profile?.openingHours || ''
        : openingHoursRaw !== undefined
          ? openingHoursRaw
          : localFirst.state.profile?.openingHours || ''
    const businessAddressRaw = wrapper.querySelector('#identity-business-address')?.value.trim()
    const businessAddress =
      targetRole === 'customer'
        ? localFirst.state.profile?.businessAddress || ''
        : businessAddressRaw !== undefined
          ? businessAddressRaw
          : localFirst.state.profile?.businessAddress || ''
    const vatNumberRaw = wrapper.querySelector('#identity-vat-number')?.value.trim()
    const vatNumber =
      targetRole === 'customer'
        ? localFirst.state.profile?.vatNumber || ''
        : vatNumberRaw !== undefined
          ? vatNumberRaw
          : localFirst.state.profile?.vatNumber || ''
    const paymentTermsRaw = wrapper.querySelector('#identity-payment-terms')?.value.trim()
    const paymentTerms =
      targetRole === 'customer'
        ? localFirst.state.profile?.paymentTerms || ''
        : paymentTermsRaw !== undefined
          ? paymentTermsRaw
          : localFirst.state.profile?.paymentTerms || ''
    const geohashRaw = wrapper.querySelector('#identity-geohash')?.value.trim()

    const commitProfile = (resolvedGeohash) => {
      localFirst.setRole(targetRole, {
        displayName,
        shopName,
        phone,
        email,
        openingHours,
        businessAddress,
        vatNumber,
        paymentTerms,
        geohash: resolvedGeohash
      })
      updateAppUser()
      setFeedback(`Saved profile as ${roleLabelFor(targetRole)} (${displayName}).`, 'success')
      render()
    }

    if (geohashRaw === undefined) {
      commitProfile(localFirst.state.profile?.geohash || '')
      return
    }
    if (!geohashRaw) {
      commitProfile('')
      return
    }
    if (isRawGeohashInput(geohashRaw)) {
      commitProfile(normalizeGeohash(geohashRaw, 8))
      return
    }
    resolveLocationInput(geohashRaw)
      .then((res) => commitProfile(res?.geohash || resolveLocationSync(geohashRaw)))
      .catch(() => commitProfile(resolveLocationSync(geohashRaw)))
  }

  function bindEvents() {
    bindProfileConflictEvents(wrapper, localFirst, (resolved) => {
      updateAppUser()
      setFeedback(
        `Saved chosen shop details (${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}) and synced across devices.`,
        'success'
      )
      render()
    })

    ;[
      ['#btn-role-shop', 'shop'],
      ['#btn-role-mechanic', 'mechanic'],
      ['#btn-role-receptionist', 'receptionist'],
      ['#btn-role-customer', 'customer']
    ].forEach(([selector, targetRole]) => {
      wrapper.querySelector(selector)?.addEventListener('click', () => {
        saveProfileWithRole(targetRole)
      })
    })

    wrapper.querySelector('#btn-pwa-install')?.addEventListener('click', async () => {
      const promptEvent = typeof window !== 'undefined' ? window.__BIKEFIX_INSTALL_PROMPT__ : null
      if (!promptEvent) return
      promptEvent.prompt()
      try {
        await promptEvent.userChoice
      } catch {
        // ignore
      }
      window.__BIKEFIX_INSTALL_PROMPT__ = null
      render()
    })

    wrapper.querySelector('#btn-save-profile')?.addEventListener('click', () => {
      saveProfileWithRole(localFirst.state.role || 'customer')
    })

    const staffSelect = wrapper.querySelector('#identity-staff-select')
    if (staffSelect) {
      staffSelect.addEventListener('change', () => {
        const picked = staffSelect.value
        const nameInput = wrapper.querySelector('#identity-display-name')
        if (picked === '__new__') {
          if (nameInput) {
            nameInput.value = ''
            nameInput.focus()
          }
          return
        }
        if (picked) {
          if (nameInput) nameInput.value = picked
          saveProfileWithRole(localFirst.state.role || 'mechanic', {
            displayNameOverride: picked
          })
        }
      })
    }

    const applyGeohashValue = (rawVal, explicitLabel = '', { notifyDirectory = true } = {}) => {
      const hash = normalizeGeohash(rawVal, 8)
      if (!hash) return ''
      const input = wrapper.querySelector('#identity-geohash')
      if (input) input.value = hash
      const hint = explicitLabel || formatGeohashAreaHint(hash)
      const readout = wrapper.querySelector('#geohash-map-readout')
      if (readout) {
        readout.innerHTML = hint
          ? `Selected location: <strong>${escapeAttr(hint)}</strong> (<code>${escapeAttr(hash)}</code>)`
          : `Selected location: <code>${escapeAttr(hash)}</code>`
      }
      const hintEl = wrapper.querySelector('#profile-location-hint')
      if (hintEl) {
        hintEl.innerHTML = hint
          ? `Area: <strong>${escapeAttr(hint)}</strong> (<code>${escapeAttr(hash)}</code>)`
          : `Location code: <code>${escapeAttr(hash)}</code>`
      }
      if (localFirst.state.profile) {
        localFirst.state.profile.geohash = hash
      }
      if (mapController) mapController.updateOverlay(hash)
      if (notifyDirectory && directoryAssist) {
        directoryAssist.notifyLocationResolved(hash, { manual: true })
      }
      return hash
    }

    destroyDirectoryAssist()
    const profileRole = localFirst.state.role || 'customer'
    const profileShopNameInput = wrapper.querySelector('#identity-shop-name')
    const profileSuggestionsEl = wrapper.querySelector('#profile-shop-suggestions')
    if (profileRole === 'shop' && profileShopNameInput && profileSuggestionsEl) {
      directoryAssist = attachShopDirectoryAssist({
        shopNameInput: profileShopNameInput,
        geohashInput: wrapper.querySelector('#identity-geohash'),
        suggestionsEl: profileSuggestionsEl,
        preloadedShops: app?.ukDirectoryShops || null,
        onApplyGeohash: (hash, matchedLabel) => {
          applyGeohashValue(hash, matchedLabel || 'Directory location', { notifyDirectory: false })
        }
      })
    }

    const runProfileLocationLookup = async () => {
      const input = wrapper.querySelector('#identity-geohash')
      const hintEl = wrapper.querySelector('#profile-location-hint')
      const raw = input?.value.trim() || ''
      if (!raw) return
      if (hintEl) hintEl.textContent = `Looking up "${raw}"...`
      const res = await resolveLocationInput(raw)
      if (res && res.geohash) {
        applyGeohashValue(res.geohash, res.label)
      } else if (hintEl) {
        hintEl.textContent = `Could not find "${raw}". Try a UK postcode (e.g. NW1 8AF) or pick on the map.`
      }
    }

    const geohashInput = wrapper.querySelector('#identity-geohash')
    if (geohashInput) {
      geohashInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault()
          runProfileLocationLookup()
        }
      })
    }

    wrapper.querySelector('#btn-lookup-geohash')?.addEventListener('click', () => {
      runProfileLocationLookup()
    })

    wrapper.querySelector('#btn-open-geohash-map')?.addEventListener('click', () => {
      showGeohashMap = !showGeohashMap
      if (!showGeohashMap) destroyLeafletMap()
      render()
    })

    wrapper.querySelector('#btn-close-geohash-map')?.addEventListener('click', () => {
      showGeohashMap = false
      destroyLeafletMap()
      render()
    })

    const mapEl = wrapper.querySelector('#geohash-leaflet-map')
    if (mapEl) {
      destroyLeafletMap()
      mapController = createGeohashMapController(mapEl, {
        initialHash: wrapper.querySelector('#identity-geohash')?.value.trim() || '',
        accentColor: '#ed6803',
        onSelect: (hash) => applyGeohashValue(hash)
      })
    }

    wrapper.querySelector('#btn-geohash-gps')?.addEventListener('click', () => {
      if (typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const hash = encodeGeohash(pos.coords.latitude, pos.coords.longitude, 8)
            applyGeohashValue(hash)
            if (mapController) mapController.updateOverlay(hash)
          },
          () => {
            setFeedback(
              'Could not read GPS location — check browser location permissions or enter a postcode/area instead.',
              'error'
            )
            render()
          }
        )
      }
    })
  }

  const onInstallAvailable = () => {
    const btn = wrapper.querySelector('#btn-pwa-install')
    if (btn) btn.style.display = ''
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('bikefix-install-available', onInstallAvailable)
  }

  render()
  return () => {
    unsubSyncChange()
    destroyLeafletMap()
    destroyDirectoryAssist()
    wrapper.removeEventListener('pointerdown', onWrapperPointerDown, true)
    wrapper.removeEventListener('mousedown', onWrapperPointerDown, true)
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerup', onWindowPointerUp, true)
      window.removeEventListener('pointercancel', onWindowPointerUp, true)
      window.removeEventListener('mouseup', onWindowPointerUp, true)
      window.removeEventListener('bikefix-install-available', onInstallAvailable)
    }
  }
}
