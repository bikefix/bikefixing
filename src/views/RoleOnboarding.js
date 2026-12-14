import localFirst, { normalizeGeohash, encodeGeohash } from '../localFirst.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput,
  formatGeohashAreaHint
} from '../postcodeLookup.js'
import { escapeAttr, createGeohashMapController, preserveEmulatorQuery } from './viewUtils.js'
import { attachShopDirectoryAssist } from '../core/ukDirectoryLookup.js'

export function renderRoleOnboarding(wrapper, onSelected, options = {}) {
  const {
    canCancel = false,
    onCancel = null,
    onShopSetupChange = null,
    onOpenDeskQr = null
  } = options
  if (typeof onShopSetupChange === 'function') onShopSetupChange(false)
  const savedWorkshopName = localFirst.getNameForRole('shop')
  const savedRiderName = localFirst.getNameForRole('customer')
  const showDeskQrLink = localFirst.canManageCustomers()
  const initialNameVal = canCancel ? '' : localFirst.state.profile?.displayName || ''
  wrapper.innerHTML = `
    <div class="card edit-card role-onboarding-card" data-testid="role-onboarding">
      <div class="card-title" style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
        <h2>${canCancel ? 'Switch Role' : 'Welcome to Bikefix'}</h2>
        ${
          canCancel
            ? `<button type="button" id="btn-cancel-role-switch" data-testid="btn-cancel-role-switch" class="btn btn-text btn-sm">Cancel</button>`
            : ''
        }
      </div>
      <div class="card-text">
        <p class="onboarding-subtitle">
          Choose your mode. Data stays on this device; no account is needed.
        </p>

        <label class="form-field">
          <span>Your Name (optional — saved on this device)</span>
          <input type="text" id="onboarding-display-name" placeholder="e.g. Alex or Sam" value="${escapeAttr(
            initialNameVal
          )}" />
        </label>

        <div class="role-choice-grid">
          <button type="button" id="btn-choose-customer" class="role-choice-btn" data-role="customer">
            <span class="role-icon">&#128690;</span>
            <span class="role-title">Rider${savedRiderName ? ` (${escapeAttr(savedRiderName)})` : ''}</span>
            <span class="role-desc">
              Manage your bikes, book repairs, and track live updates from your workshop.
            </span>
          </button>

          <button type="button" id="btn-choose-shop" class="role-choice-btn" data-role="shop">
            <span class="role-icon">&#128295;</span>
            <span class="role-title">Workshop${savedWorkshopName ? ` (${escapeAttr(savedWorkshopName)})` : ''}</span>
            <span class="role-desc">
              Manage workshop jobs, customers, parts catalogue, and public shop pages.
            </span>
          </button>
        </div>
        <div style="margin-top: 12px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
          <button
            type="button"
            id="btn-pwa-install-onboarding"
            data-testid="btn-pwa-install-onboarding"
            class="btn btn-primary btn-sm"
            style="display:${typeof window !== 'undefined' && window.__BIKEFIX_INSTALL_PROMPT__ ? '' : 'none'};"
          >
            Install App
          </button>
          <div style="display:flex; align-items:center; flex-wrap:wrap; gap:8px;">
            ${
              showDeskQrLink
                ? `<a
                    href="${escapeAttr(preserveEmulatorQuery('/desk-qr'))}"
                    id="btn-desk-checkin-qr"
                    data-testid="btn-desk-checkin-qr"
                    class="btn btn-secondary btn-sm"
                    title="Show or print your front-desk walk-in customer check-in QR code"
                  >
                    Desk QR
                  </a>`
                : ''
            }
            <a
              href="${escapeAttr(preserveEmulatorQuery('/options'))}"
              id="link-onboarding-options"
              data-testid="onboarding-options-link"
              class="btn btn-secondary btn-sm"
            >
              &#9881;&#65039; Optional Features &amp; Sync
            </a>
          </div>
        </div>
      </div>
    </div>
  `

  const cancelBtn = wrapper.querySelector('#btn-cancel-role-switch')
  if (cancelBtn && typeof onCancel === 'function') {
    cancelBtn.addEventListener('click', () => onCancel())
  }

  const deskQrLink = wrapper.querySelector('#btn-desk-checkin-qr')
  if (deskQrLink && typeof onOpenDeskQr === 'function') {
    deskQrLink.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return
      }
      e.preventDefault()
      onOpenDeskQr()
    })
  }

  const nameInput = wrapper.querySelector('#onboarding-display-name')

  wrapper.querySelector('#btn-choose-shop').addEventListener('click', () => {
    const existingProfile = localFirst.state.profile || {}
    const hasFilledShopProfile = Boolean(String(existingProfile.shopName || '').trim())
    if (hasFilledShopProfile) {
      const typedName = nameInput.value.trim()
      const workshopDisplayName =
        typedName ||
        localFirst.getNameForRole('shop') ||
        existingProfile.ownerName ||
        existingProfile.shopName ||
        'Workshop'
      localFirst.setRole('shop', {
        displayName: workshopDisplayName,
        ...(existingProfile.ownerName ? {} : { ownerName: typedName || workshopDisplayName }),
        shopName: existingProfile.shopName
      })
      if (onSelected) onSelected('shop')
      return
    }
    renderShopOwnerSetup(wrapper, nameInput.value.trim(), onSelected, options)
  })

  wrapper.querySelector('#btn-choose-customer').addEventListener('click', () => {
    const displayName =
      nameInput.value.trim() || localFirst.getNameForRole('customer') || 'Rider'
    localFirst.setRole('customer', { displayName })
    if (onSelected) onSelected('customer')
  })

  const onboardingInstallBtn = wrapper.querySelector('#btn-pwa-install-onboarding')
  if (onboardingInstallBtn) {
    onboardingInstallBtn.addEventListener('click', async () => {
      const promptEvent = typeof window !== 'undefined' ? window.__BIKEFIX_INSTALL_PROMPT__ : null
      if (!promptEvent) return
      promptEvent.prompt()
      try {
        await promptEvent.userChoice
      } catch {
        // ignore
      }
      window.__BIKEFIX_INSTALL_PROMPT__ = null
      onboardingInstallBtn.style.display = 'none'
    })
  }
}

function renderShopOwnerSetup(wrapper, initialName, onSelected, options = {}) {
  const { onShopSetupChange = null } = options
  if (typeof onShopSetupChange === 'function') onShopSetupChange(true)
  const existing = localFirst.state.profile || {}
  const prefillShopName = existing.shopName || initialName || ''
  const prefillOwnerName =
    existing.ownerName ||
    (localFirst.state.role === 'shop' ? existing.displayName : '') ||
    ''
  const prefillPhone = existing.phone || ''
  const prefillOpeningHours = existing.openingHours || ''
  const prefillGeohash = existing.geohash || ''

  let mapController = null
  let mapVisible = false
  let directoryAssist = null

  function destroyMap() {
    if (mapController) {
      mapController.destroy()
      mapController = null
    }
    if (directoryAssist) {
      directoryAssist.destroy()
      directoryAssist = null
    }
  }

  wrapper.innerHTML = `
    <div class="card edit-card role-onboarding-card" data-testid="shop-owner-setup">
      <div class="card-title">
        <h2>Set Up Your Bike Shop</h2>
      </div>
      <div class="card-text">
        <p class="onboarding-subtitle">
          Add your shop details to continue. Data stays on this device until you publish or sync.
        </p>

        <div class="form-row-2">
          <label class="form-field">
            <span>Bike Shop Name</span>
            <input
              type="text"
              id="onboarding-shop-name"
              data-testid="onboarding-shop-name"
              placeholder="e.g. Camden Bikefix"
              value="${escapeAttr(prefillShopName)}"
              autocomplete="off"
            />
            <div
              id="onboarding-shop-suggestions"
              data-testid="onboarding-shop-suggestions"
              class="shop-directory-suggestions"
            ></div>
          </label>
          <label class="form-field">
            <span>Your Name</span>
            <input
              type="text"
              id="onboarding-owner-name"
              data-testid="onboarding-owner-name"
              placeholder="e.g. Alex"
              value="${escapeAttr(prefillOwnerName)}"
            />
          </label>
        </div>

        <div class="form-row-2" style="margin-top: 8px;">
          <label class="form-field">
            <span>Phone Number</span>
            <input
              type="tel"
              id="onboarding-shop-phone"
              data-testid="onboarding-shop-phone"
              placeholder="e.g. +44 20 7946 0001"
              value="${escapeAttr(prefillPhone)}"
            />
          </label>
          <label class="form-field">
            <span>Shop Location (Postcode or Area)</span>
            <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
              <input
                type="text"
                id="onboarding-shop-geohash"
                data-testid="onboarding-shop-geohash"
                placeholder="e.g. NW1 8AF or Camden"
                value="${escapeAttr(prefillGeohash)}"
                style="min-width: 170px; max-width: 210px;"
              />
              <button
                type="button"
                id="btn-onboarding-lookup"
                data-testid="btn-onboarding-lookup"
                class="btn btn-secondary btn-sm"
              >
                Find
              </button>
              <button
                type="button"
                id="btn-onboarding-gps"
                data-testid="btn-onboarding-gps"
                class="btn btn-secondary btn-sm"
              >
                Use GPS
              </button>
              <button
                type="button"
                id="btn-onboarding-map"
                data-testid="btn-onboarding-map"
                class="btn btn-secondary btn-sm"
              >
                Pick on Map
              </button>
            </div>
          </label>
        </div>

        <label class="form-field" style="margin-top: 8px;">
          <span>Opening Hours (required for public map listing)</span>
          <input
            type="text"
            id="onboarding-shop-hours"
            data-testid="onboarding-shop-hours"
            placeholder="e.g. Mon–Fri 9:00–18:00, Sat 10:00–16:00"
            value="${escapeAttr(prefillOpeningHours)}"
          />
        </label>

        <div class="panel-hint" data-testid="onboarding-map-requirement-note" style="margin-top: 8px;">
          <strong>Public Map Listing:</strong> Your bike shop will not be listed on the public customer map until you have opening hours, at least one item on your Customer Menu, and your Customer Menu synced to the cloud.
        </div>

        <div id="onboarding-location-status" class="panel-hint" style="margin-top: 6px;"></div>

        <div
          id="onboarding-map-drawer"
          data-testid="onboarding-map-drawer"
          class="bike-history-drawer"
          style="display: none; margin-top: 10px;"
        >
          <div class="job-card-header" style="margin-bottom: 8px;">
            <strong>Click Map to Set Shop Location</strong>
          </div>
          <div
            id="onboarding-leaflet-map"
            style="width: 100%; height: 280px; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; overflow: hidden;"
          ></div>
          <div id="onboarding-map-readout" class="panel-hint" style="margin-top: 6px;">
            ${prefillGeohash ? `Selected geohash: <code>${escapeAttr(prefillGeohash)}</code>` : 'Click anywhere on the map to generate an 8-character geohash.'}
          </div>
        </div>

        <div class="card-actions" style="justify-content: flex-start; padding-left: 0; margin-top: 16px; gap: 8px; flex-wrap: wrap;">
          <button
            type="button"
            id="btn-complete-shop-setup"
            data-testid="btn-complete-shop-setup"
            class="btn btn-primary"
          >
            Continue to Workshop
          </button>
          <button
            type="button"
            id="btn-join-existing-shop"
            data-testid="btn-join-existing-shop"
            class="btn btn-secondary"
            title="Skip shop setup if you are pairing this device with an existing workshop via Sync"
          >
            Joining Existing Workshop
          </button>
          <button
            type="button"
            id="btn-onboarding-back"
            data-testid="btn-onboarding-back"
            class="btn btn-secondary"
          >
            Back
          </button>
        </div>
      </div>
    </div>
  `

  const shopNameInput = wrapper.querySelector('#onboarding-shop-name')
  const ownerNameInput = wrapper.querySelector('#onboarding-owner-name')
  const phoneInput = wrapper.querySelector('#onboarding-shop-phone')
  const hoursInput = wrapper.querySelector('#onboarding-shop-hours')
  const geohashInput = wrapper.querySelector('#onboarding-shop-geohash')
  const locationStatus = wrapper.querySelector('#onboarding-location-status')
  const mapDrawer = wrapper.querySelector('#onboarding-map-drawer')
  const mapReadout = wrapper.querySelector('#onboarding-map-readout')
  const shopSuggestionsEl = wrapper.querySelector('#onboarding-shop-suggestions')

  function applyHash(hash, label = 'Shop location', { notifyDirectory = true } = {}) {
    geohashInput.value = hash
    const hint = formatGeohashAreaHint(hash)
    const pretty = hint ? `${hint} (${hash})` : hash
    if (mapReadout) mapReadout.innerHTML = `Selected location: <strong>${escapeAttr(pretty)}</strong>`
    if (locationStatus) locationStatus.textContent = `${label} set to ${pretty}.`
    if (notifyDirectory && directoryAssist) {
      directoryAssist.notifyLocationResolved(hash, { manual: true })
    }
  }

  directoryAssist = attachShopDirectoryAssist({
    shopNameInput,
    geohashInput,
    suggestionsEl: shopSuggestionsEl,
    preloadedShops: options.directoryShops || null,
    fetchFn: options.directoryFetch || null,
    onApplyGeohash: (hash, matchedLabel) => {
      applyHash(hash, matchedLabel || 'Directory location', { notifyDirectory: false })
      if (mapController) mapController.updateOverlay(hash)
    }
  })

  async function lookupOnboardingLocation() {
    const raw = geohashInput.value.trim()
    if (!raw) {
      if (locationStatus) locationStatus.textContent = 'Enter a postcode, area, or click Pick on Map.'
      return ''
    }
    if (locationStatus) locationStatus.textContent = `Looking up "${raw}"...`
    const res = await resolveLocationInput(raw)
    if (res && res.geohash) {
      applyHash(res.geohash, res.label)
      if (mapController) mapController.updateOverlay(res.geohash)
      return res.geohash
    }
    if (locationStatus) {
      locationStatus.textContent = `Could not find "${raw}". Try a UK postcode (e.g. NW1 8AF), Use GPS, or Pick on Map.`
    }
    return ''
  }

  wrapper.querySelector('#btn-onboarding-lookup')?.addEventListener('click', () => {
    lookupOnboardingLocation()
  })

  geohashInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      lookupOnboardingLocation()
    }
  })

  wrapper.querySelector('#btn-onboarding-gps').addEventListener('click', () => {
    if (!navigator.geolocation) {
      locationStatus.textContent = 'Geolocation is not supported in this browser.'
      return
    }
    locationStatus.textContent = 'Detecting current GPS location...'
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const hash = encodeGeohash(pos.coords.latitude, pos.coords.longitude, 8)
        applyHash(hash, 'GPS location')
        if (mapController) mapController.updateOverlay(hash)
      },
      (err) => {
        locationStatus.textContent = `Could not get GPS location: ${err.message}`
      },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  })

  wrapper.querySelector('#btn-onboarding-map').addEventListener('click', () => {
    mapVisible = !mapVisible
    mapDrawer.style.display = mapVisible ? 'block' : 'none'
    if (mapVisible) {
      destroyMap()
      mapController = createGeohashMapController(wrapper.querySelector('#onboarding-leaflet-map'), {
        initialHash: geohashInput.value,
        accentColor: '#2196f3',
        onSelect: (hash) => applyHash(hash),
        onError: (err) => {
          if (locationStatus) locationStatus.textContent = `Map unavailable: ${err.message}`
        }
      })
    } else {
      destroyMap()
    }
  })

  wrapper.querySelector('#btn-onboarding-back').addEventListener('click', () => {
    destroyMap()
    renderRoleOnboarding(wrapper, onSelected, options)
  })

  wrapper.querySelector('#btn-join-existing-shop').addEventListener('click', () => {
    destroyMap()
    if (typeof onShopSetupChange === 'function') onShopSetupChange(false)
    const staffName = ownerNameInput.value.trim() || initialName || 'Workshop'
    localFirst.setRole('shop', {
      displayName: staffName
    })
    if (onSelected) onSelected('shop')
  })

  wrapper.querySelector('#btn-complete-shop-setup').addEventListener('click', () => {
    const shopName = shopNameInput.value.trim()
    const ownerName = ownerNameInput.value.trim()
    const phone = phoneInput.value.trim()
    const openingHours = hoursInput?.value.trim() || ''
    const rawLoc = geohashInput.value.trim()

    const finishSetup = (geohash) => {
      destroyMap()
      if (typeof onShopSetupChange === 'function') onShopSetupChange(false)
      localFirst.setRole('shop', {
        displayName: ownerName || shopName || 'Workshop',
        ownerName: ownerName || '',
        shopName: shopName || ownerName || 'Bike Shop',
        phone,
        openingHours,
        geohash
      })
      if (onSelected) onSelected('shop')
    }

    if (!rawLoc) {
      finishSetup('')
      return
    }
    if (isRawGeohashInput(rawLoc)) {
      finishSetup(normalizeGeohash(rawLoc, 8))
      return
    }
    // User typed a postcode or place name directly -> resolve automatically before finishing
    resolveLocationInput(rawLoc)
      .then((res) => finishSetup(res?.geohash || resolveLocationSync(rawLoc)))
      .catch(() => finishSetup(resolveLocationSync(rawLoc)))
  })
}
