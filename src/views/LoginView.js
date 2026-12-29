import localFirst, { normalizeGeohash, encodeGeohash } from '../localFirst.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput,
  formatGeohashAreaHint
} from '../postcodeLookup.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatUserError } from '../core/errorMessages.js'
import { DEFAULT_CURRENCY, renderCurrencyOptionsHtml } from '../core/currency.js'
import { attachShopDirectoryAssist } from '../core/ukDirectoryLookup.js'
import {
  escapeHtml,
  escapeAttr,
  roleLabelFor,
  syncAppUser,
  checkURLHashForDeviceSync,
  createGeohashMapController
} from './viewUtils.js'
import { t } from '../i18n/index.js'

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
  let lastRenderedHtml = null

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
            t('profile.device_connected', { code: res.code }),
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
    render({ onlyIfChanged: true })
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

  function render(options = {}) {
    const onlyIfChanged = Boolean(options?.onlyIfChanged)
    const role = localFirst.state.role
    const profile = localFirst.state.profile || {}

    const nextHtml = `
      <div class="card edit-card local-identity-card" data-testid="local-identity-view">
        <div class="card-title">
          <h2>${escapeHtml(t('nav.profile'))}</h2>
        </div>
        <div class="card-text">
          <p class="panel-hint">
            ${escapeHtml(t('profile.subtitle'))} (<a href="/sync">${escapeHtml(t('profile.data_sync'))}</a>)
          </p>

          ${
            feedbackMsg
              ? `<div class="status-banner status-banner-${feedbackType}" data-testid="sync-feedback-banner" data-feedback-type="${feedbackType}"${feedbackType === 'error' ? ' role="alert"' : ''}>${escapeHtml(feedbackMsg)}</div>`
              : ''
          }
          ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}

          <div class="form-field">
            <div class="role-toggle-row">
              <button
                type="button"
                id="btn-role-shop"
                class="btn ${role === 'shop' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-shop"
              >
                &#128295; ${escapeHtml(t('common.workshop'))}
              </button>
              <button
                type="button"
                id="btn-role-customer"
                class="btn ${role === 'customer' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-customer"
              >
                &#128690; ${escapeHtml(t('common.rider'))}
              </button>
            </div>
          </div>

          ${
            role !== 'customer'
              ? `
            <label class="form-field" style="margin-bottom: 8px;">
              <span>${escapeHtml(t('profile.shop_name'))}</span>
              <input
                type="text"
                id="identity-shop-name"
                data-testid="input-shop-name"
                value="${escapeAttr(profile.shopName || '')}"
                placeholder="${escapeAttr(t('profile.shop_name_placeholder'))}"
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

          <div class="form-row-3">
            <label class="form-field">
              <span>${escapeHtml(t('onboarding.your_name'))}</span>
              <input
                type="text"
                id="identity-display-name"
                value="${escapeAttr(profile.displayName || '')}"
                placeholder="${escapeAttr(t('profile.display_name_placeholder'))}"
              />
            </label>
            <label class="form-field">
              <span>${escapeHtml(t('profile.phone_optional'))}</span>
              <input type="tel" id="identity-phone" value="${escapeAttr(profile.phone || '')}" placeholder="${escapeAttr(t('common.phone'))}" />
            </label>
            <label class="form-field">
              <span>${escapeHtml(t('jobs.create.email_optional'))}</span>
              <input type="email" id="identity-email" value="${escapeAttr(profile.email || '')}" placeholder="${escapeAttr(t('common.email'))}" />
            </label>
          </div>

          ${
            role !== 'customer'
              ? `
            <label class="form-field" style="margin-top: 8px;">
              <span>${escapeHtml(t('jobs.map_notice_opening_hours'))}</span>
              <input
                type="text"
                id="identity-opening-hours"
                data-testid="input-opening-hours"
                value="${escapeAttr(profile.openingHours || '')}"
                placeholder="${escapeAttr(t('profile.opening_hours_placeholder'))}"
              />
            </label>

            <div class="form-row-3" style="margin-top: 8px;">
              <label class="form-field">
                <span>${escapeHtml(t('profile.shop_address'))}</span>
                <input
                  type="text"
                  id="identity-business-address"
                  data-testid="input-business-address"
                  value="${escapeAttr(profile.businessAddress || '')}"
                  placeholder="${escapeAttr(t('profile.shop_address_placeholder'))}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('profile.vat_number'))}</span>
                <input
                  type="text"
                  id="identity-vat-number"
                  data-testid="input-vat-number"
                  value="${escapeAttr(profile.vatNumber || '')}"
                  placeholder="${escapeAttr(t('invoice.vat_reg_placeholder'))}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('profile.currency_label'))}</span>
                <select
                  id="identity-currency"
                  data-testid="input-shop-currency"
                  class="form-select"
                >
                  ${renderCurrencyOptionsHtml(profile.currency || DEFAULT_CURRENCY)}
                </select>
              </label>
            </div>

            <label class="form-field" style="margin-top: 8px;">
              <span>${escapeHtml(t('invoice.payment_terms_bank'))}</span>
              <input
                type="text"
                id="identity-payment-terms"
                data-testid="input-payment-terms"
                value="${escapeAttr(profile.paymentTerms || '')}"
                placeholder="${escapeAttr(t('profile.payment_terms_placeholder'))}"
              />
            </label>

            <label class="form-field" style="margin-top: 8px;">
              <span>${escapeHtml(t('profile.default_ready_message'))}</span>
              <textarea
                id="identity-default-ready-message"
                data-testid="input-default-ready-message"
                rows="2"
                placeholder="${escapeAttr(t('profile.default_ready_placeholder'))}">${escapeAttr(profile.defaultReadyMessage || '')}</textarea>
              <div class="panel-hint" style="margin: 4px 0 0; font-size: 0.82rem; color: var(--text-secondary);">
                ${escapeHtml(t('profile.default_ready_hint'))}
              </div>
            </label>

            <label class="form-field" style="margin-top: 8px;">
              <span>${escapeHtml(t('profile.shop_location'))}</span>
              <div class="input-with-icon" style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
                <input
                  type="text"
                  id="identity-geohash"
                  data-testid="input-shop-geohash"
                  value="${escapeAttr(profile.geohash || '')}"
                  placeholder="${escapeAttr(t('home.postcode_placeholder'))}"
                  style="min-width: 180px; max-width: 220px;"
                />
                <button
                  type="button"
                  id="btn-lookup-geohash"
                  data-testid="btn-lookup-geohash"
                  class="btn btn-secondary btn-sm"
                >
                  ${escapeHtml(t('profile.find_btn'))}
                </button>
                <button
                  type="button"
                  id="btn-open-geohash-map"
                  data-testid="btn-open-geohash-map"
                  class="btn btn-secondary btn-sm"
                  title="${escapeAttr(t('profile.pick_location_map_title'))}"
                  aria-label="${escapeAttr(t('profile.open_location_map_aria'))}"
                >
                  &#128506;
                </button>
              </div>
              <div id="profile-location-hint" data-testid="profile-location-hint" class="panel-hint" style="margin: 4px 0 0 0;">
                ${
                  profile.geohash
                    ? (() => {
                        const hint =
                          profile.locationLabel || formatGeohashAreaHint(profile.geohash)
                        return hint
                          ? `${escapeHtml(t('profile.area_label'))} <strong>${escapeAttr(hint)}</strong> (<code>${escapeAttr(profile.geohash)}</code>)`
                          : `${escapeHtml(t('profile.location_code_label'))} <code>${escapeAttr(profile.geohash)}</code>`
                      })()
                    : escapeHtml(t('profile.enter_postcode_or_map'))
                }
              </div>
            </label>

            ${
              showGeohashMap
                ? `
              <div class="bike-history-drawer" data-testid="geohash-map-modal" style="margin: 10px 0;">
                <div class="job-card-header" style="margin-bottom: 8px;">
                  <strong>${escapeHtml(t('profile.set_shop_location'))}</strong>
                  <div class="role-toggle-row">
                    <button type="button" id="btn-geohash-gps" class="btn btn-secondary btn-sm">${escapeHtml(t('profile.use_gps'))}</button>
                    <button type="button" id="btn-close-geohash-map" class="btn btn-text btn-sm">${escapeHtml(t('common.close'))}</button>
                  </div>
                </div>
                <div
                  id="geohash-leaflet-map"
                  data-testid="geohash-leaflet-map"
                  style="width: 100%; height: 320px; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; overflow: hidden;"
                ></div>
                <div id="geohash-map-readout" class="panel-hint" style="margin-top: 6px;">
                  ${profile.geohash ? `${escapeHtml(t('profile.selected_geohash'))} <code>${escapeAttr(profile.geohash)}</code>` : escapeHtml(t('profile.click_map_location'))}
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
              ${escapeHtml(t('profile.save_local_profile'))}
            </button>
            <button
              type="button"
              id="btn-pwa-install"
              data-testid="btn-pwa-install"
              class="btn btn-primary btn-sm"
              style="display:${typeof window !== 'undefined' && window.__BIKEFIX_INSTALL_PROMPT__ ? '' : 'none'};"
            >
              ${escapeHtml(t('onboarding.install_app'))}
            </button>
            <a href="/sync" class="btn btn-secondary btn-sm">${escapeHtml(t('profile.data_sync'))}</a>
            <a href="/notifications" class="btn btn-secondary btn-sm" data-testid="nav-notifications-link">&#128276; ${escapeHtml(t('jobs.notifications_btn'))}</a>
            ${
              localFirst.canManageCustomers(role)
                ? `<a href="/customers" class="btn btn-secondary btn-sm" data-testid="nav-customers-link">${escapeHtml(t('nav.customers'))}</a>`
                : ''
            }
            <a href="/jobs" class="btn btn-secondary btn-sm">${escapeHtml(t('profile.go_to_jobs'))}</a>
          </div>
        </div>
      </div>
    `
    if (onlyIfChanged && nextHtml === lastRenderedHtml) return false
    lastRenderedHtml = nextHtml
    wrapper.innerHTML = nextHtml

    bindEvents()
    return true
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
    const currencyRaw = wrapper.querySelector('#identity-currency')?.value.trim()
    const currency =
      targetRole === 'customer'
        ? localFirst.state.profile?.currency || ''
        : currencyRaw !== undefined
          ? currencyRaw
          : localFirst.state.profile?.currency || ''
    const defaultReadyMessage =
      targetRole === 'customer'
        ? localFirst.state.profile?.defaultReadyMessage || ''
        : wrapper.querySelector('#identity-default-ready-message')?.value.trim() || ''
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
        currency,
        defaultReadyMessage,
        geohash: resolvedGeohash
      })
      updateAppUser()
      setFeedback(t('profile.saved_as', { role: roleLabelFor(targetRole), name: displayName }), 'success')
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
      const details = `${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}`
      setFeedback(t('profile.conflict_resolved', { details }), 'success')
      render()
    })

    ;[
      ['#btn-role-shop', 'shop'],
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

    const applyGeohashValue = (rawVal, explicitLabel = '', { notifyDirectory = true } = {}) => {
      const hash = normalizeGeohash(rawVal, 8)
      if (!hash) return ''
      const input = wrapper.querySelector('#identity-geohash')
      if (input) input.value = hash
      const hint = explicitLabel || formatGeohashAreaHint(hash)
      const readout = wrapper.querySelector('#geohash-map-readout')
      if (readout) {
        readout.innerHTML = hint
          ? `${escapeHtml(t('profile.selected_location'))} <strong>${escapeAttr(hint)}</strong> (<code>${escapeAttr(hash)}</code>)`
          : `${escapeHtml(t('profile.selected_location'))} <code>${escapeAttr(hash)}</code>`
      }
      const hintEl = wrapper.querySelector('#profile-location-hint')
      if (hintEl) {
        hintEl.innerHTML = hint
          ? `${escapeHtml(t('profile.area_label'))} <strong>${escapeAttr(hint)}</strong> (<code>${escapeAttr(hash)}</code>)`
          : `${escapeHtml(t('profile.location_code_label'))} <code>${escapeAttr(hash)}</code>`
      }
      if (localFirst.state.profile) {
        localFirst.state.profile.geohash = hash
        if (explicitLabel) {
          localFirst.state.profile.locationLabel = explicitLabel
        }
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
      if (hintEl) hintEl.textContent = t('home.location_looking_up', { query: raw })
      const res = await resolveLocationInput(raw)
      if (res && res.geohash) {
        applyGeohashValue(res.geohash, res.label)
      } else if (hintEl) {
        hintEl.textContent = t('profile.lookup_not_found', { query: raw })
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
            setFeedback(t('profile.gps_error'), 'error')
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
