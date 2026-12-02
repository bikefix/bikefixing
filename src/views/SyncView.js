import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'
import {
  escapeHtml,
  escapeAttr,
  syncAppUser,
  checkURLHashForDeviceSync,
  triggerFileDownload,
  getShopStorefrontPath
} from './viewUtils.js'

function formatApproxSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

export { checkURLHashForDeviceSync }

export function renderSyncView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'sync-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let publicKeyStr = localFirst.CLIENT_ID || ''
  let feedbackMsg = ''
  let showMasterPassphrase = false
  let cachedIdbPublicShops = []
  let pendingImportBackup = null
  let destroyed = false

  function loadIdbCachedShops() {
    if (!app || !app.SimpleIDB || typeof app.SimpleIDB.get !== 'function') return Promise.resolve()
    return app.SimpleIDB.get('shop_public')
      .then((list) => {
        cachedIdbPublicShops = Array.isArray(list) ? list : []
        if (!destroyed) render()
      })
      .catch(() => {})
  }
  loadIdbCachedShops()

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
        detail.type === 'profile_conflict_resolved' ||
        detail.type === 'selected_shop' ||
        detail.type === 'local_shops_downloaded' ||
        detail.type === 'cached_shops_changed')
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

  function updateAppUser() {
    syncAppUser(app, localFirst, publicKeyStr)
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
    const existingPassInput = wrapper.querySelector('#input-sync-passphrase')?.value || ''
    const displayedPassphrase = savedPassphrase || existingPassInput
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
            <a href="/profile" class="btn btn-secondary btn-sm">Profile &amp; Role</a>
            <a href="/jobs" class="btn btn-secondary btn-sm">Jobs</a>
          </div>
        </div>
        <div class="card-text">
          <p class="panel-hint">
            Your data stays local on this device and can be synced across workshop devices with end-to-end <strong>AES-256-GCM</strong> encryption and <strong>ECDSA P-256</strong> signatures.
          </p>

          ${feedbackMsg ? `<div class="status-banner status-banner-info" data-testid="sync-feedback-banner">${escapeHtml(feedbackMsg)}</div>` : ''}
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
                        <span>${readiness.hasLocation ? '✓' : '○'} Location ${readiness.hasLocation ? `(${readiness.geohash})` : '(<a href="/profile">Set</a>)'}</span>
                        <span>${readiness.hasOpeningHours ? '✓' : '○'} Opening Hours ${readiness.hasOpeningHours ? '' : '(<a href="/profile">Set</a>)'}</span>
                        <span>${readiness.hasPublicParts ? '✓' : '○'} Customer Menu (${readiness.publicPartsCount})</span>
                        <span>${readiness.publishedToCloud ? '✓' : '○'} Synced to Cloud</span>
                      </div>
                      <div class="role-toggle-row" style="flex-wrap: wrap; gap: 8px;">
                        <button
                          type="button"
                          id="btn-sync-publish-public"
                          data-testid="btn-sync-publish-public"
                          class="btn btn-primary btn-sm"
                        >
                          Sync Customer Menu &amp; Opening Hours to Cloud
                        </button>
                        <button
                          type="button"
                          id="btn-sync-remove-public"
                          data-testid="btn-sync-remove-public"
                          class="btn btn-secondary btn-sm"
                          title="Cryptographically signed with your device's private key to remove your public shop listing from the cloud"
                        >
                          Remove Public Data
                        </button>
                      </div>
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
                value="${displayedPassphrase.replace(/"/g, '&quot;')}"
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

          ${(() => {
            const cachedShops = localFirst.getCachedShops(cachedIdbPublicShops)
            const totalBytes = cachedShops.reduce((sum, s) => sum + (s.estimatedBytes || 0), 0)
            return `
              <div class="cached-shops-section" data-testid="cached-shops-section" style="margin: 14px 0;">
                <div class="job-card-header" style="margin-bottom: 6px; flex-wrap: wrap; gap: 8px;">
                  <div>
                    <h3 style="margin: 0;">&#128230; Cached Bike Shops (${cachedShops.length})</h3>
                    <div class="panel-hint" style="margin: 2px 0 0 0;">
                      Verified public menus &amp; pages saved locally on this device for fast offline browsing${cachedShops.length > 0 ? ` (&approx;${formatApproxSize(totalBytes)})` : ''}. Downloadable in Bikefix backup format and importable as your own data.
                    </div>
                  </div>
                  ${
                    cachedShops.length > 0
                      ? `
                    <div class="role-toggle-row" style="gap: 6px;">
                      <button type="button" id="btn-download-all-cached-shops" data-testid="btn-download-all-cached-shops" class="btn btn-secondary btn-sm" title="Download all cached bike shops as an importable Bikefix JSON backup">
                        &#11015; Download Cache
                      </button>
                      <button type="button" id="btn-refresh-cached-shops" data-testid="btn-refresh-cached-shops" class="btn btn-secondary btn-sm">
                        &#128260; Refresh All
                      </button>
                      <button type="button" id="btn-clear-all-cached-shops" data-testid="btn-clear-all-cached-shops" class="btn btn-secondary btn-sm">
                        Clear All Cache
                      </button>
                    </div>
                  `
                      : ''
                  }
                </div>

                <div data-testid="cached-shops-list">
                  ${
                    cachedShops.length === 0
                      ? `<p class="panel-hint" style="margin-top: 6px;">No cached bike shops stored on this device yet. Select a shop on the home page or download nearby shops to cache them for offline use.</p>`
                      : cachedShops
                          .map((shop) => {
                            const canSelect =
                              !shop.isSelected &&
                              localFirst.hasCustomerMenu(shop)
                            const metaBits = [
                              `${shop.cachedPartsCount || shop.publicPartCount} menu item(s)`,
                              `${shop.cachedPagesCount} page(s)`,
                              shop.geohash ? shop.geohash : '',
                              shop.openingHours ? shop.openingHours : '',
                              shop.estimatedBytes > 0 ? formatApproxSize(shop.estimatedBytes) : ''
                            ]
                              .filter(Boolean)
                              .join(' · ')
                            return `
                              <div
                                class="job-log-item"
                                data-cached-shop-row="${escapeAttr(shop.shopId)}"
                                style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:8px; padding:10px; border:1px solid var(--border-dark); border-radius:8px;"
                              >
                                <div style="min-width:0; flex:1;">
                                  <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px;">
                                    <strong>${escapeHtml(shop.shopName)}</strong>
                                    ${shop.verifiedShop ? '<span class="shared-badge" data-testid="cached-shop-verified-badge">&#10003; Verified</span>' : ''}
                                    ${shop.isSelected ? '<span class="local-badge" data-testid="cached-shop-selected-badge">Selected</span>' : ''}
                                  </div>
                                  <div class="panel-hint" style="margin: 3px 0 0 0;">${escapeHtml(metaBits)}</div>
                                </div>
                                <div style="display:flex; flex-wrap:wrap; gap:6px; flex-shrink:0;">
                                  ${
                                    canSelect
                                      ? `<button type="button" class="btn btn-primary btn-sm" data-action="select-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}">Select</button>`
                                      : ''
                                  }
                                  <a href="${escapeAttr(getShopStorefrontPath(shop.shopId))}" class="btn btn-secondary btn-sm">View</a>
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="download-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}" data-testid="btn-download-cached-shop-${escapeAttr(shop.shopId)}" title="Download this cached shop in Bikefix backup JSON format (importable as your own data)">Download</button>
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="refresh-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}">Refresh</button>
                                  <button type="button" class="btn btn-text btn-sm" data-action="remove-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}" title="Remove cached shop">&times; Remove</button>
                                </div>
                              </div>
                            `
                          })
                          .join('')
                  }
                </div>
              </div>
            `
          })()}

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
            ${
              pendingImportBackup
                ? (() => {
                    const s = pendingImportBackup.summary
                    const sel = pendingImportBackup.selection
                    const hasOwnShop =
                      localFirst.state?.role === 'shop' &&
                      Boolean(String(localFirst.state?.profile?.shopName || '').trim())
                    const profileBits = [
                      s.shopName,
                      s.ownerName,
                      s.staffCount > 0 ? `${s.staffCount} staff` : ''
                    ]
                      .filter(Boolean)
                      .join(' · ')
                    const items = [
                      {
                        key: 'profile',
                        label: 'Local Profile & Shop Details',
                        available: s.hasProfile,
                        detail: s.hasProfile
                          ? `${profileBits || 'Saved profile'}${s.exportedFromCache && hasOwnShop ? ' (unchecked by default to keep your shop)' : ''}`
                          : 'None in file'
                      },
                      {
                        key: 'parts',
                        label: 'Parts & Pricing Catalogue',
                        available: s.partsCount > 0,
                        detail: `${s.partsCount} item(s)`
                      },
                      {
                        key: 'pages',
                        label: 'Shop Pages',
                        available: s.pagesCount > 0,
                        detail: `${s.pagesCount} page(s)`
                      },
                      {
                        key: 'bikes',
                        label: 'Bikes & Service History',
                        available: s.bikesCount > 0,
                        detail: `${s.bikesCount} bike(s)`
                      },
                      {
                        key: 'jobs',
                        label: 'Repair Jobs & Logs',
                        available: s.jobsCount > 0,
                        detail: `${s.jobsCount} job(s)`
                      },
                      {
                        key: 'settings',
                        label: 'App Preferences & Location',
                        available: s.hasSettings,
                        detail: s.hasSettings
                          ? 'Selected shop, location & UI preferences'
                          : 'None in file'
                      },
                      {
                        key: 'syncSettings',
                        label: 'Sync Settings',
                        available: s.hasSyncSettings,
                        detail: s.hasSyncSettings
                          ? s.syncCode
                            ? `Channel ${s.syncCode}, Cloud/LAN targets`
                            : 'Cloud/LAN sync targets & LAN URL'
                          : 'None in file'
                      }
                    ]
                    const selectedCount = items.filter((it) => it.available && sel[it.key]).length
                    return `
                      <div
                        class="import-options-panel"
                        data-testid="import-backup-options"
                        style="margin-top: 12px; padding: 12px; border: 1px solid var(--border-dark); border-radius: 8px; background: var(--surface-raised);"
                      >
                        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px;">
                          <div>
                            <strong>Choose what to import</strong>
                            <span class="panel-hint" style="margin-left: 6px;">
                              ${escapeHtml(pendingImportBackup.fileName)}${s.exportedFromCache ? ' · Cached shop backup' : ''}
                            </span>
                          </div>
                          <div class="role-toggle-row" style="gap: 6px;">
                            <button type="button" id="btn-import-select-all" data-testid="btn-import-select-all" class="btn btn-text btn-sm">
                              Select All
                            </button>
                            <button type="button" id="btn-import-select-none" data-testid="btn-import-select-none" class="btn btn-text btn-sm">
                              Select None
                            </button>
                          </div>
                        </div>
                        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; margin: 10px 0;">
                          ${items
                            .map(
                              (it) => `
                            <label
                              style="display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border: 1px solid var(--border-dark); border-radius: 6px; cursor: ${it.available ? 'pointer' : 'not-allowed'}; opacity: ${it.available ? '1' : '0.55'};"
                            >
                              <input
                                type="checkbox"
                                data-import-section="${escapeAttr(it.key)}"
                                data-testid="chk-import-${escapeAttr(it.key)}"
                                ${it.available && sel[it.key] ? 'checked' : ''}
                                ${it.available ? '' : 'disabled'}
                                style="margin-top: 2px;"
                              />
                              <span style="min-width: 0;">
                                <span style="display: block; font-weight: 600; font-size: 0.9rem;">${escapeHtml(it.label)}</span>
                                <span class="panel-hint" style="display: block; margin: 2px 0 0 0;">${escapeHtml(it.detail)}</span>
                              </span>
                            </label>
                          `
                            )
                            .join('')}
                        </div>
                        <div class="role-toggle-row" style="gap: 8px; margin-top: 10px;">
                          <button
                            type="button"
                            id="btn-confirm-import-backup"
                            data-testid="btn-confirm-import-backup"
                            class="btn btn-primary btn-sm"
                            ${selectedCount === 0 ? 'disabled' : ''}
                          >
                            Import Selected (${selectedCount})
                          </button>
                          <button
                            type="button"
                            id="btn-cancel-import-backup"
                            data-testid="btn-cancel-import-backup"
                            class="btn btn-secondary btn-sm"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    `
                  })()
                : ''
            }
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

    wrapper.querySelector('#btn-sync-remove-public')?.addEventListener('click', () => {
      if (
        typeof window !== 'undefined' &&
        typeof window.confirm === 'function' &&
        !window.__VITEST__ &&
        !window.confirm(
          'Remove your bike shop’s public listing, storefront pages, and Customer Menu from the cloud? Your local & encrypted workshop data will stay safe on this device. (Verified with your device’s private key.)'
        )
      ) {
        return
      }
      localFirst
        .removePublicShopShare({ simpleIdb: app?.SimpleIDB || null })
        .then((res) => {
          cachedIdbPublicShops = cachedIdbPublicShops.filter((b) => b && b.shopId !== res.shopId)
          feedbackMsg = res.deleted
            ? `Removed public cloud data for "${res.shopId}" (verified with your private key). Your local & encrypted workshop data is untouched.`
            : `No public cloud listing was found for "${res.shopId}".`
          render()
        })
        .catch((err) => {
          feedbackMsg = `Could not remove public data: ${err.message || err}`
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
      const typedPass = wrapper.querySelector('#input-sync-passphrase')?.value.trim() || ''
      const currentPass = typedPass || localFirst.SyncManager.settings.passphrase
      if (!currentPass) {
        feedbackMsg = `Sync Code set to ${formatted}. Please save a Master Passphrase to start syncing.`
        render()
        return
      }
      if (currentPass !== localFirst.SyncManager.settings.passphrase) {
        localFirst.SyncManager.settings.passphrase = currentPass
        localFirst.SyncManager.saveSyncSettings()
        if (localFirst.E2EE && localFirst.E2EE._keyCache) {
          localFirst.E2EE._keyCache.clear()
        }
      }
      if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
        localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
      }
      // Pull & merge FIRST so joining an existing sync code downloads the shop details
      // (name, phone, email, opening hours, location, and owner name) before any write-back.
      localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
        .then(() => {
          localFirst.SyncTargets.Firestore.startLiveSync()
          updateAppUser()
          feedbackMsg = `Saved & synced with multi-device channel ${formatted}!`
          render()
        })
        .catch(() => {
          localFirst.SyncTargets.Firestore.startLiveSync()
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

    const exportCacheBackup = (shopId = null) => {
      const payload = localFirst.exportCachedShopsAsBackupPayload(shopId, cachedIdbPublicShops)
      if (!payload) {
        feedbackMsg = 'No cached bike shop data available to download.'
        render()
        return
      }
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const exportPromise = pwd
        ? localFirst.E2EE.encrypt(payload, pwd)
        : Promise.resolve(JSON.stringify(payload, null, 2))
      const slug = shopId
        ? String(shopId)
            .replace(/^shop_/, '')
            .replace(/[^a-z0-9_-]+/gi, '_')
        : 'all'
      const filename = `bikefix_cache_${slug}_${localFirst.getTodayKey()}.json`
      exportPromise.then((contentStr) => {
        triggerFileDownload(contentStr, filename)
        const label = shopId ? payload.profile?.shopName || shopId : 'all cached bike shops'
        feedbackMsg = pwd
          ? `Downloaded encrypted backup for ${label} (${payload.parts.length} menu item(s), ${payload.shopPages.length} page(s)) — importable as your own data!`
          : `Downloaded backup JSON for ${label} (${payload.parts.length} menu item(s), ${payload.shopPages.length} page(s)) — importable as your own data!`
        render()
      })
    }

    wrapper.querySelector('#btn-download-all-cached-shops')?.addEventListener('click', () => {
      exportCacheBackup(null)
    })

    wrapper.querySelectorAll('[data-action="download-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shopId = btn.getAttribute('data-shop-id') || ''
        if (!shopId) return
        exportCacheBackup(shopId)
      })
    })

    wrapper.querySelector('#btn-clear-all-cached-shops')?.addEventListener('click', () => {
      localFirst
        .clearAllCachedShops(app?.SimpleIDB || null)
        .then((res) => {
          cachedIdbPublicShops =
            localFirst.state?.role === 'shop'
              ? cachedIdbPublicShops.filter((b) => b && b.shopId === localFirst.getActiveShopId())
              : []
          feedbackMsg = `Cleared ${res.removedShopsCount} cached bike shop(s) (${res.removedPartsCount} menu item(s), ${res.removedPagesCount} page(s)).`
          render()
        })
        .catch((err) => {
          feedbackMsg = `Could not clear cached shops: ${err.message || err}`
          render()
        })
    })

    wrapper.querySelector('#btn-refresh-cached-shops')?.addEventListener('click', async () => {
      const shops = localFirst.getCachedShops(cachedIdbPublicShops)
      let refreshedCount = 0
      for (const s of shops) {
        try {
          const r = await localFirst.refreshCachedShop(s.shopId, app?.SimpleIDB || null)
          if (r.refreshed) refreshedCount += 1
        } catch {
          // continue refreshing remaining shops
        }
      }
      await loadIdbCachedShops()
      feedbackMsg =
        refreshedCount > 0
          ? `Refreshed ${refreshedCount} of ${shops.length} cached bike shop(s) from the cloud.`
          : 'Could not reach the cloud to refresh cached shops right now.'
      render()
    })

    wrapper.querySelectorAll('[data-action="select-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shopId = btn.getAttribute('data-shop-id') || ''
        if (!shopId) return
        const cached = localFirst
          .getCachedShops(cachedIdbPublicShops)
          .find((s) => s.shopId === shopId)
        if (!cached) return
        if (cached._bundle && cached._bundle.signature) {
          localFirst
            .applyPublicShopBundleForCustomer(cached._bundle)
            .then((ok) => {
              feedbackMsg = ok
                ? `Selected "${cached.shopName}" from cached shops.`
                : `Could not verify cached bundle for "${cached.shopName}".`
              render()
            })
            .catch(() => {})
        } else {
          localFirst.setSelectedShop(cached.shopId, cached.publicKey || '', [], {
            shopId: cached.shopId,
            shopName: cached.shopName,
            openingHours: cached.openingHours,
            phone: cached.phone,
            geohash: cached.geohash,
            verifiedShop: cached.verifiedShop,
            verifiedCustomerCount: cached.verifiedCustomerCount
          })
          feedbackMsg = `Selected "${cached.shopName}" from cached shops.`
          render()
        }
      })
    })

    wrapper.querySelectorAll('[data-action="refresh-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shopId = btn.getAttribute('data-shop-id') || ''
        if (!shopId) return
        localFirst
          .refreshCachedShop(shopId, app?.SimpleIDB || null)
          .then((res) =>
            loadIdbCachedShops().then(() => {
              feedbackMsg = res.refreshed
                ? `Refreshed "${res.shopName}" (${res.partsCount} menu item(s), ${res.pagesCount} page(s)).`
                : res.invalidSignature
                  ? `Rejected update for "${shopId}" because ECDSA signature verification failed.`
                  : `Could not refresh "${shopId}" from the cloud right now.`
              render()
            })
          )
          .catch((err) => {
            feedbackMsg = `Refresh error: ${err.message || err}`
            render()
          })
      })
    })

    wrapper.querySelectorAll('[data-action="remove-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shopId = btn.getAttribute('data-shop-id') || ''
        if (!shopId) return
        localFirst
          .removeCachedShop(shopId, app?.SimpleIDB || null)
          .then((res) => {
            cachedIdbPublicShops = cachedIdbPublicShops.filter((b) => b && b.shopId !== shopId)
            feedbackMsg = `Removed cached shop (${res.removedPartsCount} menu item(s), ${res.removedPagesCount} page(s) cleared).`
            render()
          })
          .catch((err) => {
            feedbackMsg = `Remove error: ${err.message || err}`
            render()
          })
      })
    })

    wrapper.querySelector('#btn-export-backup')?.addEventListener('click', () => {
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const payload = {
        ...localFirst.getPayloadFromState(),
        syncSettings: {
          syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode() || '',
          enabledTargets: Array.isArray(localFirst.SyncManager.settings.enabledTargets)
            ? [...localFirst.SyncManager.settings.enabledTargets]
            : [],
          lanServerUrl: localFirst.SyncTargets.LocalLAN?.getServerUrl() || '',
          shareMode: isFirestoreShareMode()
        }
      }
      const exportPromise = pwd
        ? localFirst.E2EE.encrypt(payload, pwd)
        : Promise.resolve(JSON.stringify(payload, null, 2))

      exportPromise.then((contentStr) => {
        triggerFileDownload(contentStr, `bikefix_backup_${localFirst.getTodayKey()}.json`)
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
            const summary = localFirst.summarizeBackupPayload(imported)
            if (!summary) {
              throw new Error('Unrecognized backup file format.')
            }
            const hasOwnShop =
              localFirst.state?.role === 'shop' &&
              Boolean(String(localFirst.state?.profile?.shopName || '').trim())
            pendingImportBackup = {
              fileName: file.name || 'backup.json',
              payload: imported,
              summary,
              selection: {
                profile: summary.hasProfile && !(summary.exportedFromCache && hasOwnShop),
                parts: summary.partsCount > 0,
                pages: summary.pagesCount > 0,
                bikes: summary.bikesCount > 0,
                jobs: summary.jobsCount > 0,
                settings: summary.hasSettings && !summary.exportedFromCache,
                syncSettings: summary.hasSyncSettings
              }
            }
            feedbackMsg = `Loaded "${pendingImportBackup.fileName}". Select which data to import below.`
            render()
          })
          .catch((err) => {
            pendingImportBackup = null
            feedbackMsg = `Backup restore failed: ${err.message || err}`
            render()
          })
      }
      reader.readAsText(file)
    })

    wrapper.querySelectorAll('[data-import-section]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        if (!pendingImportBackup) return
        const key = chk.getAttribute('data-import-section')
        if (!key) return
        pendingImportBackup.selection[key] = Boolean(e.target.checked)
        render()
      })
    })

    wrapper.querySelector('#btn-import-select-all')?.addEventListener('click', () => {
      if (!pendingImportBackup) return
      const s = pendingImportBackup.summary
      pendingImportBackup.selection = {
        profile: s.hasProfile,
        parts: s.partsCount > 0,
        pages: s.pagesCount > 0,
        bikes: s.bikesCount > 0,
        jobs: s.jobsCount > 0,
        settings: s.hasSettings,
        syncSettings: s.hasSyncSettings
      }
      render()
    })

    wrapper.querySelector('#btn-import-select-none')?.addEventListener('click', () => {
      if (!pendingImportBackup) return
      pendingImportBackup.selection = {
        profile: false,
        parts: false,
        pages: false,
        bikes: false,
        jobs: false,
        settings: false,
        syncSettings: false
      }
      render()
    })

    wrapper.querySelector('#btn-cancel-import-backup')?.addEventListener('click', () => {
      pendingImportBackup = null
      feedbackMsg = 'Import cancelled.'
      render()
    })

    wrapper.querySelector('#btn-confirm-import-backup')?.addEventListener('click', () => {
      if (!pendingImportBackup) return
      const sel = pendingImportBackup.selection
      const anySelected = Object.values(sel).some(Boolean)
      if (!anySelected) {
        feedbackMsg = 'Please select at least one section to import.'
        render()
        return
      }
      try {
        const res = localFirst.importBackupPayload(pendingImportBackup.payload, sel)
        pendingImportBackup = null
        updateAppUser()
        const importedSummary = [
          sel.profile ? 'profile' : '',
          sel.parts ? `${res.partsCount} part(s)` : '',
          sel.pages ? `${res.pagesCount} page(s)` : '',
          sel.bikes ? `${res.bikesCount} bike(s)` : '',
          sel.jobs ? `${res.jobsCount} job(s)` : '',
          sel.settings ? 'preferences' : '',
          sel.syncSettings && res.syncSettingsApplied ? 'sync settings' : ''
        ]
          .filter(Boolean)
          .join(', ')
        feedbackMsg = res.adoptedFromCache
          ? `Imported cached shop data (${importedSummary}) as your own!`
          : `Imported selected backup data (${importedSummary})!`
        render()
      } catch (err) {
        feedbackMsg = `Backup restore failed: ${err.message || err}`
        render()
      }
    })
  }

  render()
  return () => {
    destroyed = true
    unsubSyncChange()
  }
}
