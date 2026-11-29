import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'

export function checkURLHashForDeviceSync() {
  if (typeof window === 'undefined' || !window.location) return null
  const hash = window.location.hash || ''
  const search = window.location.search || ''

  if (
    !hash.startsWith('#sync?') &&
    !hash.startsWith('#share-sync?') &&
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

export function renderSyncView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'sync-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let publicKeyStr = localFirst.CLIENT_ID || ''
  let feedbackMsg = ''
  let showMasterPassphrase = false

  const pairPromise = checkURLHashForDeviceSync()
  if (pairPromise && typeof pairPromise.then === 'function') {
    pairPromise
      .then((res) => {
        if (res) {
          updateAppUser()
          const syncedShopName = localFirst.state.profile?.shopName || ''
          const syncedHours = localFirst.state.profile?.openingHours || ''
          const syncedPartsCount = (localFirst.state.parts || []).length
          const details = [
            syncedShopName ? `Shop: ${syncedShopName}` : '',
            syncedHours ? `Hours: ${syncedHours}` : '',
            `Parts: ${syncedPartsCount}`
          ]
            .filter(Boolean)
            .join(' • ')
          feedbackMsg = `Device Connected! Master Passphrase & Multi-Device Sync configured (Channel ${res.code})${details ? ` — ${details}` : ''}.`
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
        const pkEl = wrapper.querySelector('#device-public-key')
        if (pkEl) pkEl.value = publicKeyStr
      }
    })
    .catch(() => {})

  function roleLabelFor(r) {
    if (r === 'shop') return 'Bike Shop Owner'
    if (r === 'mechanic') return 'Mechanic'
    if (r === 'receptionist') return 'Receptionist'
    return 'Customer'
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

  function isFirestoreShareMode() {
    if (typeof localStorage === 'undefined') return false
    return localStorage.getItem('habitual_firestore_share_mode') === 'true'
  }

  function render() {
    const syncCode = localFirst.SyncTargets.Firestore.getSyncCode()
    const firestoreEnabled = localFirst.SyncManager.isTargetEnabled('firestore')
    const lanEnabled = localFirst.SyncManager.isTargetEnabled('localLan')
    const lanUrl = localFirst.SyncTargets.LocalLAN?.getServerUrl() || ''
    const savedPassphrase = localFirst.SyncManager.settings.passphrase || ''
    const hasPassphrase = Boolean(savedPassphrase.trim())
    const isShareMode = isFirestoreShareMode()
    const pairingUrl = hasPassphrase
      ? localFirst.SyncManager.getDevicePairingLink(syncCode, savedPassphrase)
      : ''
    const qrSvgHtml =
      isShareMode && pairingUrl
        ? generateQRCodeSVG(pairingUrl, 260, { fgColor: '#000000', bgColor: '#ffffff' })
        : ''

    wrapper.innerHTML = `
      <div class="card edit-card" data-testid="sync-page">
        <div class="card-title job-card-header">
          <h2>Data Sync &amp; Backup</h2>
          <div class="role-toggle-row">
            <a href="/login" class="btn btn-secondary btn-sm">Profile &amp; Role</a>
            <a href="/jobs" class="btn btn-secondary btn-sm">Jobs</a>
          </div>
        </div>
        <div class="card-text">
          <p class="panel-hint">
            Your data stays local on this device and can be synced across workshop devices with end-to-end <strong>AES-256-GCM</strong> encryption and <strong>ECDSA P-256</strong> signatures.
          </p>

          ${feedbackMsg ? `<div class="status-banner status-banner-info" data-testid="sync-feedback-banner">${feedbackMsg}</div>` : ''}
          ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}

          ${
            localFirst.state?.role === 'shop'
              ? (() => {
                  const readiness = localFirst.getMapListingReadiness()
                  return `
                    <div class="sync-card" data-testid="sync-public-map-section" style="margin-bottom: 14px; padding: 12px; border: 1px solid rgba(255,255,255,0.12); border-radius: 8px;">
                      <h3 style="margin-top: 0;">Public Map Listing (Cloud)</h3>
                      <p class="panel-hint" style="margin-top: 4px;">
                        Your bike shop will <strong>not be listed on the public map</strong> until you set your location, add <strong>opening hours</strong>, add at least one item to your <strong>Customer Menu</strong>, and sync it to the cloud.
                      </p>
                      <div class="role-toggle-row" style="flex-wrap: wrap; gap: 10px; margin: 8px 0; font-size: 0.9rem;">
                        <span>${readiness.hasLocation ? '✓' : '○'} Location ${readiness.hasLocation ? `(${readiness.geohash})` : '(<a href="/login">Set</a>)'}</span>
                        <span>${readiness.hasOpeningHours ? '✓' : '○'} Opening Hours ${readiness.hasOpeningHours ? '' : '(<a href="/login">Set</a>)'}</span>
                        <span>${readiness.hasPublicParts ? '✓' : '○'} Customer Menu (${readiness.publicPartsCount})</span>
                        <span>${readiness.publishedToCloud ? '✓' : '○'} Synced to Cloud</span>
                      </div>
                      <button
                        type="button"
                        id="btn-sync-publish-public"
                        data-testid="btn-sync-publish-public"
                        class="btn btn-primary btn-sm"
                      >
                        Sync Customer Menu &amp; Opening Hours to Cloud
                      </button>
                    </div>
                  `
                })()
              : ''
          }

          <div class="multi-device-sync-section" data-testid="multi-device-sync-section">
            <h3>&#128272; Master Encryption Passphrase (E2EE)</h3>
            <p class="panel-hint">
              Your Master Passphrase encrypts all your jobs, bikes, parts, and pages with <strong>AES-256-GCM</strong> before syncing across your devices.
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
                        placeholder="e.g. SHOP-892X"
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
                        &#128241; Scan to Connect Another Workshop Device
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
                    ${lanEnabled ? 'checked' : ''}
                  />
                  <span>Enable LAN Sync</span>
                </label>
              </div>
              <p class="panel-hint" style="margin-top: 0;">
                Sync all workshop tablets over local Wi-Fi using a tiny self-hosted relay (<code>npm run lan-sync</code> on the reception PC or a Raspberry Pi). Still 100% AES-256-GCM encrypted &amp; ECDSA verified.
              </p>
              <div class="role-toggle-row">
                <input
                  type="url"
                  id="input-lan-sync-url"
                  data-testid="input-lan-sync-url"
                  placeholder="http://192.168.1.50:8787"
                  value="${lanUrl.replace(/"/g, '&quot;')}"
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

  function bindEvents() {
    bindProfileConflictEvents(wrapper, localFirst, (resolved) => {
      updateAppUser()
      feedbackMsg = `Saved chosen shop details (${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}) and synced across devices.`
      render()
    })

    wrapper.querySelector('#btn-sync-publish-public')?.addEventListener('click', () => {
      localFirst.publishPublicShopShare().then((res) => {
        if (!res.syncedToCloud) {
          feedbackMsg =
            'Could not reach cloud Firestore right now. Connect to the internet to sync your Customer Menu & opening hours to the map.'
        } else if (res.readiness?.listedOnMap) {
          feedbackMsg = `Synced "${res.shopName}" (${res.publicParts.length} Customer Menu item(s), opening hours: ${res.openingHours}) to the cloud. Eligible for public map listing!`
        } else {
          const missing = (res.readiness?.missingItems || []).join(', ')
          feedbackMsg = `Synced to cloud, but not yet listed on the public map. Still needed: ${missing}.`
        }
        render()
      })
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
        } catch {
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
      if (
        !localFirst.SyncManager.isTargetEnabled('firestore') &&
        !localFirst.SyncManager.isTargetEnabled('localLan')
      ) {
        localFirst.SyncManager.toggleTarget('firestore', true)
      }
      localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
        .then((res) => {
          updateAppUser()
          feedbackMsg = res?.conflicts
            ? `Pages and parts merged on channel ${localFirst.SyncTargets.Firestore.getSyncCode()}. Please choose your preferred Shop Name / Opening Hours below.`
            : `Multi-device sync complete on channel ${localFirst.SyncTargets.Firestore.getSyncCode()}!`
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
