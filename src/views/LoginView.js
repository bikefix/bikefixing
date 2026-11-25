import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import localFirst, {
  normalizeGeohash,
  encodeGeohash,
  decodeGeohashBounds
} from '../localFirst.js'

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
    if (!code || !pass) return null

    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname)
    }

    return localFirst.SyncManager.pairDevice(code, pass, lan).then((res) => ({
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
          feedbackMsg = `Personal Device Connected! Master Passphrase & Multi-Device Sync configured (Channel ${res.code}).`
          render()
        }
      })
      .catch((err) => {
        feedbackMsg = `Device pairing error: ${err.message || err}`
        render()
      })
  }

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
        ? localFirst.generateQRCodeSVG(pairingUrl, 200)
        : ''

    wrapper.innerHTML = `
      <div class="card edit-card local-identity-card" data-testid="local-identity-view">
        <div class="card-title">
          <h2>Local-First Identity &amp; Multi-Device Sync</h2>
        </div>
        <div class="card-text">
          <p class="panel-hint">
            Your data stays on this device and can be synced across devices with end-to-end <strong>AES-256-GCM</strong> encryption.
          </p>

          ${feedbackMsg ? `<div class="status-banner status-banner-info" data-testid="sync-feedback-banner">${feedbackMsg}</div>` : ''}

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

          <div class="form-row-3">
            <label class="form-field">
              <span>${role === 'shop' ? 'Shop / Owner Name' : role === 'mechanic' ? 'Mechanic Name' : role === 'receptionist' ? 'Receptionist Name' : 'Your Name'}</span>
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

          <div class="card-actions" style="justify-content: flex-start; padding-left: 0;">
            <button type="button" id="btn-save-profile" class="btn btn-primary btn-sm">
              Save Local Profile
            </button>
            <a href="/jobs" class="btn btn-secondary btn-sm">Go to Jobs</a>
          </div>

          <hr class="section-divider" />

          <div class="multi-device-sync-section" data-testid="multi-device-sync-section">
            <h3>&#128272; Master Encryption Passphrase (E2EE)</h3>
            <p class="panel-hint">
              Your Master Passphrase encrypts all your jobs, bikes, bike history, and shop parts with <strong>AES-256-GCM</strong> before syncing across your devices.
            </p>
            <div class="role-toggle-row" style="align-items: center;">
              <input
                type="${showMasterPassphrase ? 'text' : 'password'}"
                id="input-sync-passphrase"
                data-testid="input-sync-passphrase"
                value="${savedPassphrase.replace(/"/g, '&quot;')}"
                placeholder="Enter or generate Master Encryption Passphrase..."
                style="flex: 1; min-width: 220px;"
              />
              <button type="button" id="btn-toggle-show-passphrase" class="btn btn-secondary btn-sm">
                ${showMasterPassphrase ? 'Hide' : 'Show'}
              </button>
              <button
                type="button"
                id="btn-gen-passphrase"
                data-testid="btn-gen-passphrase"
                class="btn btn-secondary btn-sm"
              >
                &#127922; Generate Key
              </button>
              <button
                type="button"
                id="btn-save-passphrase"
                data-testid="btn-save-passphrase"
                class="btn btn-primary btn-sm"
              >
                Save Key
              </button>
            </div>
            <div
              id="passphrase-status-badge"
              data-testid="passphrase-status-badge"
              style="display: ${hasPassphrase ? 'inline-flex' : 'none'}; margin-top: 8px; padding: 4px 10px; border-radius: 6px; background: rgba(46, 160, 67, 0.14); color: #7ee2a8; font-size: 0.85rem; font-weight: 600;"
            >
              &#9989; Master Encryption Key Saved Locally (AES-256-GCM Active)
            </div>

            <div class="cloud-sync-card" style="margin-top: 16px; padding: 14px; border: 1px solid var(--border-dark); border-radius: 8px;">
              <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                <div>
                  <strong>&#128293; Encrypted Multi-Device Cloud Sync (Firestore)</strong>
                  <div class="panel-hint" style="margin: 2px 0 0 0;">
                    Real-time zero-knowledge sync across your phone, tablet, and workshop computer.
                  </div>
                </div>
                <label style="display: inline-flex; align-items: center; gap: 6px; font-weight: 600; cursor: pointer;">
                  <input
                    type="checkbox"
                    id="chk-sync-firestore"
                    data-testid="chk-sync-firestore"
                    ${firestoreEnabled ? 'checked' : ''}
                  />
                  <span>Enable Cloud Sync</span>
                </label>
              </div>

              <div style="margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-dark); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                <div>
                  <strong style="font-size: 0.9rem;">&#128241; Pair / Add Another Device</strong>
                  <div class="panel-hint" style="margin: 2px 0 0 0;">
                    Reveal your Sync Channel Code, Pairing Link, and QR Code to connect another device.
                  </div>
                </div>
                <label style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer;">
                  <input
                    type="checkbox"
                    id="chk-firestore-share-mode"
                    data-testid="chk-firestore-share-mode"
                    ${isShareMode ? 'checked' : ''}
                  />
                  <span>Pair Another Device</span>
                </label>
              </div>

              ${
                !isShareMode
                  ? `
                <div id="firestore-backup-status-banner" data-testid="firestore-backup-status-banner" style="margin-top: 10px; padding: 10px; border-radius: 6px; background: rgba(46, 160, 67, 0.08); border: 1px solid rgba(46, 160, 67, 0.25); font-size: 0.85rem;">
                  <strong>&#9729;&#65039; Cloud Backup Active</strong> &mdash;
                  <span id="firestore-backup-channel-badge">Channel Identifier: <code>${syncCode}</code> &bull; Toggle <em>"Pair Another Device"</em> above to connect a phone, tablet, or second computer.</span>
                </div>
              `
                  : `
                <div id="firestore-sharing-panel" data-testid="firestore-sharing-panel" style="margin-top: 12px; padding: 12px; border-radius: 8px; background: var(--surface-raised); border: 1px solid var(--border-dark);">
                  <label class="form-field" style="margin-bottom: 8px;">
                    <span>Sync Channel Identifier Code (enter same code on all your devices)</span>
                    <div class="role-toggle-row">
                      <input
                        type="text"
                        id="input-firestore-sync-code"
                        data-testid="input-firestore-sync-code"
                        value="${syncCode}"
                        placeholder="e.g. HAB-892X"
                        style="font-family: monospace; font-weight: 700; text-transform: uppercase;"
                      />
                      <button type="button" id="btn-save-firestore-code" data-testid="btn-save-firestore-code" class="btn btn-primary btn-sm">
                        Save &amp; Sync Code
                      </button>
                      <button type="button" id="btn-gen-firestore-code" data-testid="btn-gen-firestore-code" class="btn btn-secondary btn-sm">
                        &#127922; New Code
                      </button>
                      <button type="button" id="btn-copy-firestore-code" data-testid="btn-copy-firestore-code" class="btn btn-secondary btn-sm">
                        &#128203; Copy Code
                      </button>
                    </div>
                  </label>

                  <div class="role-toggle-row" style="margin-top: 8px;">
                    ${
                      pairingUrl
                        ? `
                      <button type="button" id="btn-copy-sync-link" data-testid="btn-copy-sync-link" class="btn btn-secondary btn-sm">
                        &#128279; Copy Device Pairing Link
                      </button>
                    `
                        : `<span class="panel-hint">Save a Master Encryption Passphrase above to generate a one-scan QR code and pairing link.</span>`
                    }
                  </div>

                  ${
                    qrSvgHtml
                      ? `
                    <div id="firestore-sync-qr-wrapper" data-testid="firestore-sync-qr-wrapper" style="margin-top: 12px; text-align: center;">
                      <div style="font-size: 0.85rem; font-weight: 600; margin-bottom: 6px;">
                        &#128241; Scan to Connect Another Personal Device
                      </div>
                      <div id="firestore-sync-qr-display" data-testid="firestore-sync-qr-display" style="display: inline-block;">
                        ${qrSvgHtml}
                      </div>
                      <div class="panel-hint" style="margin-top: 4px;">
                        Configures your Master Passphrase &amp; Sync Channel automatically on the scanned device.
                      </div>
                    </div>
                  `
                      : ''
                  }
                </div>
              `
              }

              <div class="role-toggle-row" style="margin-top: 12px;">
                <button type="button" id="btn-trigger-sync" data-testid="btn-trigger-sync" class="btn btn-primary btn-sm">
                  &#128260; Sync Now (Pull &amp; Merge All Devices)
                </button>
              </div>
            </div>

            <div class="form-field" style="margin-top: 14px; padding: 12px; border-radius: 8px; background: rgba(15, 23, 42, 0.03); border: 1px solid rgba(15, 23, 42, 0.1);" data-testid="lan-sync-section">
              <div class="job-card-header" style="margin-bottom: 6px;">
                <strong>&#128225; Local Wi-Fi Sync (No Cloud / No Firebase)</strong>
                <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; cursor:pointer;">
                  <input
                    type="checkbox"
                    id="toggle-lan-sync"
                    data-testid="toggle-lan-sync"
                    ${localFirst.SyncManager.isTargetEnabled('localLan') ? 'checked' : ''}
                  />
                  <span>Enable LAN Sync</span>
                </label>
              </div>
              <p class="panel-hint" style="margin-top: 0;">
                Sync all workshop tablets over local Wi-Fi using a tiny self-hosted relay (<code>npm run lan-sync</code> on the reception PC or a Raspberry Pi). Still 100% AES-256-GCM encrypted.
              </p>
              <div class="role-toggle-row">
                <input
                  type="url"
                  id="input-lan-sync-url"
                  data-testid="input-lan-sync-url"
                  placeholder="http://192.168.1.50:8787"
                  value="${(localFirst.SyncTargets.LocalLAN?.getServerUrl() || '').replace(/"/g, '&quot;')}"
                />
                <button type="button" id="btn-save-lan-sync" data-testid="btn-save-lan-sync" class="btn btn-secondary btn-sm">
                  Save &amp; Test LAN
                </button>
              </div>
            </div>
          </div>

          <hr class="section-divider" />

          <label class="form-field">
            <span>Device Public Key (ECDSA P-256 SPKI Base64)</span>
            <input type="text" id="device-public-key" readonly value="${publicKeyStr}" />
          </label>

          <hr class="section-divider" />

          <div class="backup-section">
            <h3>Encrypted Local JSON Backup</h3>
            <label class="form-field">
              <span>Backup Passphrase (optional &mdash; leave blank for plain JSON, or set for AES-256-GCM <code>ENC:...</code>)</span>
              <input type="password" id="backup-passphrase" placeholder="Optional E2EE passphrase" />
            </label>
            <div class="role-toggle-row">
              <button type="button" id="btn-export-backup" class="btn btn-secondary btn-sm">
                Export JSON Backup
              </button>
              <label class="btn btn-secondary btn-sm" style="cursor: pointer;">
                Import Backup File
                <input type="file" id="input-import-backup" accept=".json,.txt" style="display: none;" />
              </label>
            </div>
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
    const phone = wrapper.querySelector('#identity-phone')?.value.trim() || ''
    const email = wrapper.querySelector('#identity-email')?.value.trim() || ''
    const geohashRaw = wrapper.querySelector('#identity-geohash')?.value.trim()
    const geohash =
      geohashRaw !== undefined
        ? normalizeGeohash(geohashRaw, 8)
        : localFirst.state.profile?.geohash || ''

    localFirst.setRole(targetRole, {
      displayName,
      shopName: targetRole === 'shop' ? displayName : '',
      phone,
      email,
      geohash
    })
    updateAppUser()
    feedbackMsg = `Saved profile as ${roleLabelFor(targetRole)} (${displayName}).`
    render()
  }

  function bindEvents() {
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

  render()
  return () => {}
}
