import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import localFirst, {
  normalizeGeohash,
  encodeGeohash,
  decodeGeohashBounds
} from '../localFirst.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'

function roleLabelFor(role) {
  if (role === 'shop') return 'Bike Shop Owner'
  if (role === 'mechanic') return 'Mechanic'
  if (role === 'receptionist') return 'Receptionist'
  return 'Customer'
}

export function checkURLHashForDeviceSync() {
  if (typeof window === 'undefined' || !window.location) return null
  const hash = String(window.location.hash || '').trim()
  const search = String(window.location.search || '').trim()
  if (
    !hash.includes('sync?') &&
    !hash.includes('pair-device?') &&
    !hash.includes('code=') &&
    !search.includes('syncCode=')
  ) {
    return null
  }

  try {
    const rawQuery =
      hash.includes('?') ? hash.substring(hash.indexOf('?') + 1) : search.replace(/^\?/, '')
    const params = new URLSearchParams(rawQuery)
    const code = params.get('code') || params.get('syncCode') || params.get('col')
    const pass = params.get('pass') || params.get('pwd') || params.get('password')
    const lan = (params.get('lan') || '').trim()
    let lanProof = null
    const rawLp = params.get('lp')
    if (rawLp) {
      try {
        lanProof = JSON.parse(rawLp)
      } catch {
        lanProof = null
      }
    }
    if (!code || !pass) return null

    if (window.history && window.history.replaceState) {
      const safeSearch = new URLSearchParams(window.location.search || '')
      ;['code', 'syncCode', 'col', 'pass', 'pwd', 'password', 'lan', 'lp'].forEach((k) =>
        safeSearch.delete(k)
      )
      const qs = safeSearch.toString()
      window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}`)
    }

    return localFirst.SyncManager.pairDevice(code, pass, lan, lanProof).then((res) => ({
      code: res.syncCode || code,
      merged: Boolean(res.merged)
    }))
  } catch (e) {
    return null
  }
}

export function renderLoginView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'login-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let publicKeyStr = localFirst.CLIENT_ID || ''
  let feedbackMsg = ''
  let showMasterPassphrase = false
  let showGeohashMap = false
  let activeLeafletMap = null

  const pairPromise = checkURLHashForDeviceSync()
  if (pairPromise && typeof pairPromise.then === 'function') {
    pairPromise
      .then((res) => {
        if (res) {
          updateAppUser()
          feedbackMsg = `Personal Device Connected! Master Passphrase & Multi-Device Sync configured (Channel ${res.code}).`
          render()
        }
      })
      .catch((err) => {
        feedbackMsg = `Device pairing error: ${err.message || err}`
        render()
      })
  }

  const unsubSyncChange = localFirst.subscribe((detail) => {
    if (!wrapper.isConnected) {
      unsubSyncChange()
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
        render()
      }
    }
  })

  localFirst.CryptoKeys.getOrCreateUserKeyPair()
    .then((kp) => {
      if (kp && kp.publicKeyBase64) {
        publicKeyStr = kp.publicKeyBase64
        localFirst.CLIENT_ID = kp.publicKeyBase64
        if (app && localFirst.hasRole()) {
          app.user = {
            uid: kp.publicKeyBase64,
            role: localFirst.state.role,
            displayName:
              localFirst.state.profile?.displayName || roleLabelFor(localFirst.state.role)
          }
        }
        render()
      }
    })
    .catch(() => {})

  function render() {
    const role = localFirst.state.role
    const profile = localFirst.state.profile || {}
    const savedPassphrase =
      (localFirst.SyncManager &&
        localFirst.SyncManager.settings &&
        localFirst.SyncManager.settings.passphrase) ||
      ''
    const hasPassphrase = Boolean(savedPassphrase && savedPassphrase.trim().length > 0)
    const firestoreEnabled =
      localFirst.SyncManager &&
      typeof localFirst.SyncManager.isTargetEnabled === 'function' &&
      localFirst.SyncManager.isTargetEnabled('firestore')
    const syncCode =
      localFirst.SyncTargets &&
      localFirst.SyncTargets.Firestore &&
      typeof localFirst.SyncTargets.Firestore.getSyncCode === 'function'
        ? localFirst.SyncTargets.Firestore.getSyncCode()
        : ''
    const isShareMode =
      typeof localStorage !== 'undefined' &&
      localStorage.getItem('habitual_firestore_share_mode') === 'true'
    const pairingUrl =
      hasPassphrase && syncCode
        ? localFirst.SyncManager.getDevicePairingLink(syncCode, savedPassphrase)
        : ''
    const qrSvgHtml =
      isShareMode && pairingUrl && localFirst.generateQRCodeSVG
        ? localFirst.generateQRCodeSVG(pairingUrl, 260, { fgColor: '#000000', bgColor: '#ffffff' })
        : ''

    wrapper.innerHTML = `
      <div class="card edit-card local-identity-card" data-testid="local-identity-view">
        <div class="card-title">
          <h2>Profile, Role &amp; Shop Location</h2>
        </div>
        <div class="card-text">
          <p class="panel-hint">
            Configure your local workshop role, contact info, and shop map location. To sync or back up your data, open <a href="/sync">Data Sync</a>.
          </p>

          ${feedbackMsg ? `<div class="status-banner status-banner-info" data-testid="sync-feedback-banner">${feedbackMsg}</div>` : ''}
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
                &#128690; Customer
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
                value="${(profile.shopName || '').replace(/"/g, '&quot;')}"
                placeholder="e.g. Camden Bikefix"
              />
            </label>
          `
              : ''
          }

          <div class="form-row-3">
            <label class="form-field">
              <span>${role === 'shop' ? 'Your Name (Owner)' : role === 'mechanic' ? 'Mechanic Name' : role === 'receptionist' ? 'Receptionist Name' : 'Your Name'}</span>
              <input type="text" id="identity-display-name" value="${(profile.displayName || '').replace(/"/g, '&quot;')}" placeholder="Display Name" />
            </label>
            <label class="form-field">
              <span>Phone (optional)</span>
              <input type="tel" id="identity-phone" value="${(profile.phone || '').replace(/"/g, '&quot;')}" placeholder="Phone" />
            </label>
            <label class="form-field">
              <span>Email (optional)</span>
              <input type="email" id="identity-email" value="${(profile.email || '').replace(/"/g, '&quot;')}" placeholder="Email" />
            </label>
          </div>

          ${
            role !== 'customer'
              ? `
            <label class="form-field" style="margin-top: 8px;">
              <span>Opening Hours (required for public map listing)</span>
              <input
                type="text"
                id="identity-opening-hours"
                data-testid="input-opening-hours"
                value="${(profile.openingHours || '').replace(/"/g, '&quot;')}"
                placeholder="e.g. Mon–Fri 9:00–18:00, Sat 10:00–16:00"
              />
            </label>

            <label class="form-field" style="margin-top: 8px;">
              <span>Shop Location (8-char Geohash)</span>
              <div class="input-with-icon" style="display: flex; gap: 6px; align-items: center;">
                <input
                  type="text"
                  id="identity-geohash"
                  data-testid="input-shop-geohash"
                  maxlength="8"
                  value="${(profile.geohash || '').replace(/"/g, '&quot;')}"
                  placeholder="e.g. gcpvj0du"
                  style="font-family: monospace; max-width: 180px;"
                />
                <button
                  type="button"
                  id="btn-open-geohash-map"
                  data-testid="btn-open-geohash-map"
                  class="btn btn-secondary btn-sm"
                  title="Pick location on geohash.softeng.co map"
                  aria-label="Open Geohash Map"
                >
                  &#128506;
                </button>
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
                  ${profile.geohash ? `Selected geohash: <code>${profile.geohash}</code>` : 'Click anywhere on the map to generate an 8-character geohash.'}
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
            <a href="/jobs" class="btn btn-secondary btn-sm">Go to Jobs</a>
          </div>
        </div>
      </div>
    `

    bindEvents()
  }

  function updateAppUser() {
    if (!app) return
    if (localFirst.hasRole()) {
      app.user = {
        uid: publicKeyStr || localFirst.CLIENT_ID,
        role: localFirst.state.role,
        displayName:
          localFirst.state.profile?.displayName || roleLabelFor(localFirst.state.role)
      }
    } else {
      app.user = false
    }
  }

  function saveProfileWithRole(targetRole) {
    const displayName =
      wrapper.querySelector('#identity-display-name')?.value.trim() ||
      roleLabelFor(targetRole)
    const shopNameRaw = wrapper.querySelector('#identity-shop-name')?.value.trim()
    const shopName =
      targetRole === 'customer'
        ? ''
        : shopNameRaw ||
          localFirst.state.profile?.shopName ||
          (targetRole === 'shop' ? displayName : '')
    const phone = wrapper.querySelector('#identity-phone')?.value.trim() || ''
    const email = wrapper.querySelector('#identity-email')?.value.trim() || ''
    const openingHoursRaw = wrapper.querySelector('#identity-opening-hours')?.value.trim()
    const openingHours =
      openingHoursRaw !== undefined
        ? openingHoursRaw
        : localFirst.state.profile?.openingHours || ''
    const geohashRaw = wrapper.querySelector('#identity-geohash')?.value.trim()
    const geohash =
      geohashRaw !== undefined
        ? normalizeGeohash(geohashRaw, 8)
        : localFirst.state.profile?.geohash || ''

    localFirst.setRole(targetRole, {
      displayName,
      shopName,
      phone,
      email,
      openingHours: targetRole === 'customer' ? '' : openingHours,
      geohash
    })
    updateAppUser()
    feedbackMsg = `Saved profile as ${roleLabelFor(targetRole)} (${displayName}).`
    render()
  }

  function bindEvents() {
    bindProfileConflictEvents(wrapper, localFirst, (resolved) => {
      updateAppUser()
      feedbackMsg = `Saved chosen shop details (${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}) and synced across devices.`
      render()
    })

    wrapper.querySelector('#btn-role-shop')?.addEventListener('click', () => {
      saveProfileWithRole('shop')
    })

    wrapper.querySelector('#btn-role-mechanic')?.addEventListener('click', () => {
      saveProfileWithRole('mechanic')
    })

    wrapper.querySelector('#btn-role-receptionist')?.addEventListener('click', () => {
      saveProfileWithRole('receptionist')
    })

    wrapper.querySelector('#btn-role-customer')?.addEventListener('click', () => {
      saveProfileWithRole('customer')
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

    const applyGeohashValue = (rawVal) => {
      const hash = normalizeGeohash(rawVal, 8)
      if (!hash) return ''
      const input = wrapper.querySelector('#identity-geohash')
      if (input) input.value = hash
      const readout = wrapper.querySelector('#geohash-map-readout')
      if (readout) readout.innerHTML = `Selected geohash: <code>${hash}</code>`
      if (localFirst.state.profile) {
        localFirst.state.profile.geohash = hash
      }
      return hash
    }

    const destroyLeafletMap = () => {
      if (activeLeafletMap) {
        try {
          activeLeafletMap.remove()
        } catch {
          // ignore
        }
        activeLeafletMap = null
      }
    }

    const geohashInput = wrapper.querySelector('#identity-geohash')
    if (geohashInput) {
      geohashInput.addEventListener('change', (e) => {
        const hash = normalizeGeohash(e.target.value, 8)
        e.target.value = hash
      })
    }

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
    let updateMapVisuals = null
    if (mapEl) {
      destroyLeafletMap()
      const currentHash = wrapper.querySelector('#identity-geohash')?.value.trim() || ''
      const initialBounds = decodeGeohashBounds(currentHash)

      const selectLatLng = (lat, lng) => {
        const hash = encodeGeohash(lat, lng, 8)
        applyGeohashValue(hash)
        if (updateMapVisuals) updateMapVisuals(hash)
        return hash
      }
      mapEl._pickLatLng = selectLatLng

      try {
        const map = L.map(mapEl, { zoomControl: true }).setView(
          [initialBounds.lat, initialBounds.lng],
          currentHash ? 16 : 12
        )
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap contributors',
          maxZoom: 19
        }).addTo(map)

        let cellRect = null
        let pinMarker = null

        updateMapVisuals = (hash) => {
          try {
            const b = decodeGeohashBounds(hash)
            if (cellRect) cellRect.remove()
            if (pinMarker) pinMarker.remove()
            cellRect = L.rectangle([b.sw, b.ne], {
              color: '#ed6803',
              weight: 2,
              fillOpacity: 0.2
            }).addTo(map)
            pinMarker = L.circleMarker([b.lat, b.lng], {
              radius: 6,
              color: '#ed6803',
              fillColor: '#fff',
              fillOpacity: 1
            }).addTo(map)
            map.setView([b.lat, b.lng], Math.max(map.getZoom(), 16))
          } catch {
            // Headless/jsdom environment without SVG/Canvas renderer
          }
        }

        if (currentHash) {
          updateMapVisuals(currentHash)
        }

        map.on('click', (e) => {
          if (e && e.latlng) {
            selectLatLng(e.latlng.lat, e.latlng.lng)
          }
        })

        activeLeafletMap = map
        mapEl._leafletMap = map
        setTimeout(() => {
          try {
            map.invalidateSize()
          } catch {
            // ignore
          }
        }, 50)
      } catch {
        // Headless/jsdom fallback: _pickLatLng still works
      }
    }

    wrapper.querySelector('#btn-geohash-gps')?.addEventListener('click', () => {
      if (typeof navigator !== 'undefined' && navigator.geolocation) {
        navigator.geolocation.getCurrentPosition(
          (pos) => {
            const hash = encodeGeohash(pos.coords.latitude, pos.coords.longitude, 8)
            applyGeohashValue(hash)
            if (updateMapVisuals) updateMapVisuals(hash)
          },
          () => {
            feedbackMsg = 'Could not read GPS location.'
            render()
          }
        )
      }
    })

    wrapper.querySelector('#btn-toggle-show-passphrase')?.addEventListener('click', () => {
      showMasterPassphrase = !showMasterPassphrase
      render()
    })

    wrapper.querySelector('#btn-gen-passphrase')?.addEventListener('click', () => {
      const generated = localFirst.generateRandomPassword(20)
      showMasterPassphrase = true
      localFirst.SyncManager.updatePassphrase(generated)
        .then(() => {
          feedbackMsg = 'Generated and saved strong Master Encryption Passphrase!'
          render()
        })
        .catch((err) => {
          feedbackMsg = `Passphrase error: ${err.message || err}`
          render()
        })
    })

    wrapper.querySelector('#btn-save-passphrase')?.addEventListener('click', () => {
      const val = wrapper.querySelector('#input-sync-passphrase')?.value.trim() || ''
      if (!val) {
        feedbackMsg = 'Please enter a Master Encryption Passphrase first.'
        render()
        return
      }
      localFirst.SyncManager.updatePassphrase(val)
        .then(() => {
          feedbackMsg = 'Master Encryption Passphrase saved and verified (AES-256-GCM)!'
          render()
        })
        .catch((err) => {
          feedbackMsg = `Passphrase update error: ${err.message || err}`
          render()
        })
    })

    wrapper.querySelector('#chk-sync-firestore')?.addEventListener('change', (e) => {
      const wantEnable = Boolean(e.target.checked)
      if (wantEnable) {
        const currentPass =
          wrapper.querySelector('#input-sync-passphrase')?.value.trim() ||
          localFirst.SyncManager.settings.passphrase
        if (!currentPass) {
          e.target.checked = false
          feedbackMsg = 'Please enter and save a Master Encryption Passphrase first!'
          render()
          return
        }
        const ensurePass =
          currentPass !== localFirst.SyncManager.settings.passphrase
            ? localFirst.SyncManager.updatePassphrase(currentPass)
            : Promise.resolve()

        ensurePass
          .then(() => {
            const code = localFirst.SyncTargets.Firestore.getSyncCode()
            return localFirst.SyncTargets.Firestore.validateChannelAccess(code, currentPass)
              .catch(() => true)
              .then(() => {
                localFirst.SyncManager.toggleTarget('firestore', true)
                feedbackMsg = `Encrypted Multi-Device Cloud Sync enabled on channel ${code}!`
                render()
              })
          })
          .catch((err) => {
            e.target.checked = false
            feedbackMsg = `Could not enable sync: ${err.message || err}`
            render()
          })
      } else {
        localFirst.SyncManager.toggleTarget('firestore', false)
        feedbackMsg = 'Multi-Device Cloud Sync disabled.'
        render()
      }
    })

    wrapper.querySelector('#chk-firestore-share-mode')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked)
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem('habitual_firestore_share_mode', checked ? 'true' : 'false')
        } catch (err) {
          // ignore
        }
      }
      render()
    })

    wrapper.querySelector('#btn-save-firestore-code')?.addEventListener('click', () => {
      const rawCode = wrapper.querySelector('#input-firestore-sync-code')?.value.trim() || ''
      if (!rawCode) {
        feedbackMsg = 'Please enter or paste a Sync Channel Code first.'
        render()
        return
      }
      const formatted = localFirst.SyncTargets.Firestore.setSyncCode(rawCode)
      const currentPass = localFirst.SyncManager.settings.passphrase
      if (!currentPass) {
        feedbackMsg = `Sync Code set to ${formatted}. Please save a Master Passphrase to start syncing.`
        render()
        return
      }
      if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
        localFirst.SyncManager.toggleTarget('firestore', true)
      }
      localFirst.SyncManager.postToFirestoreIfReady()
      localFirst.SyncManager.pullAndMergeAll()
        .then(() => {
          feedbackMsg = `Saved & synced with multi-device channel ${formatted}!`
          render()
        })
        .catch(() => {
          feedbackMsg = `Sync Code saved (${formatted}).`
          render()
        })
    })

    wrapper.querySelector('#btn-gen-firestore-code')?.addEventListener('click', () => {
      const newCode = localFirst.SyncTargets.Firestore.generateNewSyncCode()
      if (localFirst.SyncManager.settings.passphrase) {
        if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
          localFirst.SyncManager.toggleTarget('firestore', true)
        }
        localFirst.SyncManager.postToFirestoreIfReady()
      }
      feedbackMsg = `Generated new Sync Channel Code: ${newCode}`
      render()
    })

    wrapper.querySelector('#btn-copy-firestore-code')?.addEventListener('click', () => {
      const code = localFirst.SyncTargets.Firestore.getSyncCode()
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).catch(() => {})
      }
      feedbackMsg = `Sync Channel Code (${code}) copied to clipboard!`
      render()
    })

    wrapper.querySelector('#btn-copy-sync-link')?.addEventListener('click', () => {
      const link = localFirst.SyncManager.getDevicePairingLink()
      if (link && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).catch(() => {})
      }
      feedbackMsg = 'Multi-Device Pairing Link copied to clipboard!'
      render()
    })

    wrapper.querySelector('#toggle-lan-sync')?.addEventListener('change', (e) => {
      const enabled = Boolean(e.target.checked)
      const urlVal = wrapper.querySelector('#input-lan-sync-url')?.value.trim() || ''
      if (urlVal && localFirst.SyncTargets.LocalLAN) {
        localFirst.SyncTargets.LocalLAN.setServerUrl(urlVal)
      }
      localFirst.SyncManager.toggleTarget('localLan', enabled)
      feedbackMsg = enabled
        ? 'Local Wi-Fi LAN Sync enabled.'
        : 'Local Wi-Fi LAN Sync disabled.'
      render()
    })

    wrapper.querySelector('#btn-save-lan-sync')?.addEventListener('click', () => {
      const urlVal = wrapper.querySelector('#input-lan-sync-url')?.value.trim() || ''
      if (!urlVal) {
        feedbackMsg = 'Please enter your Local LAN Sync Server URL (e.g. http://192.168.1.50:8787).'
        render()
        return
      }
      localFirst.SyncTargets.LocalLAN.setServerUrl(urlVal)
      localFirst.SyncTargets.LocalLAN.testConnection(urlVal)
        .then(() => {
          if (!localFirst.SyncManager.isTargetEnabled('localLan')) {
            localFirst.SyncManager.toggleTarget('localLan', true)
          }
          return localFirst.SyncManager.pullAndMergeAll().catch(() => {})
        })
        .then(() => {
          feedbackMsg = `Connected to Local LAN Sync Server (${urlVal})!`
          render()
        })
        .catch((err) => {
          feedbackMsg = `Saved LAN URL, but could not reach server: ${err.message || err}`
          render()
        })
    })

    wrapper.querySelector('#btn-trigger-sync')?.addEventListener('click', () => {
      const currentPass = localFirst.SyncManager.settings.passphrase
      if (!currentPass) {
        feedbackMsg = 'Please enter and save a Master Encryption Passphrase before syncing.'
        render()
        return
      }
      if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
        localFirst.SyncManager.toggleTarget('firestore', true)
      }
      localFirst.SyncManager.pullAndMergeAll()
        .then(() => {
          updateAppUser()
          feedbackMsg = `Multi-device sync complete on channel ${localFirst.SyncTargets.Firestore.getSyncCode()}!`
          render()
        })
        .catch((err) => {
          feedbackMsg = `Sync warning: ${err.message || err}`
          render()
        })
    })

    wrapper.querySelector('#btn-export-backup')?.addEventListener('click', () => {
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const payload = localFirst.getPayloadFromState()
      const exportPromise = pwd
        ? localFirst.E2EE.encrypt(payload, pwd)
        : Promise.resolve(JSON.stringify(payload, null, 2))

      exportPromise.then((contentStr) => {
        const blob = new Blob([contentStr], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `bikefix_backup_${localFirst.getTodayKey()}.json`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        feedbackMsg = pwd
          ? 'Exported AES-256-GCM encrypted backup!'
          : 'Exported local JSON backup!'
        render()
      })
    })

    wrapper.querySelector('#input-import-backup')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0]
      if (!file) return
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const reader = new FileReader()
      reader.onload = (ev) => {
        const rawText = String(ev.target?.result || '').trim()
        const parsePromise = rawText.startsWith('ENC:')
          ? localFirst.E2EE.decrypt(rawText, pwd)
          : Promise.resolve(JSON.parse(rawText))

        parsePromise
          .then((imported) => {
            const merged = localFirst.mergeStatePayloads(
              localFirst.getPayloadFromState(),
              imported
            )
            localFirst.applyPayloadToState(merged)
            localFirst.saveState()
            updateAppUser()
            feedbackMsg = 'Backup restored and merged into local storage!'
            render()
          })
          .catch((err) => {
            feedbackMsg = `Backup restore failed: ${err.message || err}`
            render()
          })
      }
      reader.readAsText(file)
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
    if (typeof window !== 'undefined') {
      window.removeEventListener('bikefix-install-available', onInstallAvailable)
    }
  }
}
