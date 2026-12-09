import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatGeohashAreaHint } from '../postcodeLookup.js'
import {
  formatUserError,
  isNetworkOrOfflineError,
  isWrongPassphraseError
} from '../core/errorMessages.js'
import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from '../core/constants.js'
import {
  escapeHtml,
  escapeAttr,
  roleLabelFor,
  roleIconFor,
  syncAppUser,
  checkURLHashForDeviceSync,
  triggerFileDownload,
  getShopStorefrontPath,
  createBackgroundRenderGuard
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
  let feedbackType = 'info'
  let showMasterPassphrase = false
  let cachedIdbPublicShops = []
  let pendingImportBackup = null
  let pairingInProgress = false
  let pairedSummary = null
  let storageStatus = null
  let deviceStatus = null
  let oneTimeRecoveryCode = ''
  let pendingRevokeTarget = null
  let revokeInProgress = false
  let enablingFirestoreInFlight = false
  let destroyed = false
  let feedbackEpoch = 0

  const bgRenderGuard = createBackgroundRenderGuard(wrapper, () => {
    if (!destroyed) render()
  })

  function setFeedback(msg, type = 'info', expectedEpoch = null) {
    if (expectedEpoch !== null && expectedEpoch !== feedbackEpoch) {
      return false
    }
    if (expectedEpoch === null) {
      feedbackEpoch += 1
    }
    feedbackMsg = msg
    feedbackType = type
    return true
  }

  function loadStorageStatus() {
    if (typeof localFirst.getStorageStatus !== 'function') return Promise.resolve()
    return localFirst
      .getStorageStatus()
      .then((st) => {
        storageStatus = st
        if (!destroyed) bgRenderGuard.schedule()
      })
      .catch(() => {})
  }
  loadStorageStatus()

  function loadDeviceStatus() {
    const empty = {
      ownerPublicKey: '',
      allowedPublicKeys: [],
      revokedPublicKeys: [],
      hasRecoveryCode: false
    }
    const tasks = []
    const hasFs =
      typeof localFirst.SyncTargets?.Firestore?.getWorkshopDeviceStatus === 'function' &&
      (localFirst.SyncManager?.isTargetEnabled?.('firestore') ||
        Boolean(localFirst.SyncTargets.Firestore.getExistingSyncCode()))
    if (hasFs) {
      tasks.push(
        localFirst.SyncTargets.Firestore.getWorkshopDeviceStatus().catch(() => empty)
      )
    }
    const hasLan =
      typeof localFirst.SyncTargets?.LocalLAN?.getDeviceStatus === 'function' &&
      localFirst.SyncManager?.isTargetEnabled?.('localLan') &&
      Boolean(localFirst.SyncTargets.LocalLAN.getServerUrl())
    if (hasLan) {
      tasks.push(
        localFirst.SyncTargets.LocalLAN.getDeviceStatus().catch(() => empty)
      )
    }
    if (tasks.length === 0) return Promise.resolve()
    return Promise.all(tasks)
      .then((results) => {
        const merged = results.reduce(
          (acc, st) => ({
            ownerPublicKey: acc.ownerPublicKey || String(st?.ownerPublicKey || '').trim(),
            allowedPublicKeys: Array.from(
              new Set([
                ...acc.allowedPublicKeys,
                ...(Array.isArray(st?.allowedPublicKeys) ? st.allowedPublicKeys : [])
              ])
            ),
            revokedPublicKeys: Array.from(
              new Set([
                ...acc.revokedPublicKeys,
                ...(Array.isArray(st?.revokedPublicKeys) ? st.revokedPublicKeys : [])
              ])
            ),
            hasRecoveryCode: acc.hasRecoveryCode || Boolean(st?.hasRecoveryCode)
          }),
          { ...empty }
        )
        merged.allowedPublicKeys = merged.allowedPublicKeys.filter(
          (pk) => !merged.revokedPublicKeys.includes(pk)
        )
        deviceStatus = merged
        if (!destroyed) bgRenderGuard.schedule()
      })
      .catch(() => {})
  }
  loadDeviceStatus()

  if (typeof localFirst.SyncManager?.registerCurrentDevice === 'function') {
    localFirst.SyncManager.registerCurrentDevice().catch(() => {})
  }

  function loadIdbCachedShops() {
    if (!app || !app.SimpleIDB || typeof app.SimpleIDB.get !== 'function') return Promise.resolve()
    return app.SimpleIDB.get('shop_public')
      .then((list) => {
        cachedIdbPublicShops = Array.isArray(list) ? list : []
        if (!destroyed) bgRenderGuard.schedule()
      })
      .catch(() => {})
  }
  loadIdbCachedShops()

  const pairPromise = checkURLHashForDeviceSync()
  if (pairPromise && typeof pairPromise.then === 'function') {
    pairingInProgress = true
    pairPromise
      .then((res) => {
        pairingInProgress = false
        if (res) {
          updateAppUser()
          const syncedRole = localFirst.state.role || res.pairedRole || 'shop'
          const syncedName =
            localFirst.state.profile?.displayName || res.pairedDisplayName || ''
          const syncedShopName = localFirst.state.profile?.shopName || ''
          const syncedHours = localFirst.state.profile?.openingHours || ''
          const syncedPartsCount = (localFirst.state.parts || []).length
          pairedSummary = {
            code: res.code,
            hadLocalRole: Boolean(res.hadLocalRole),
            editingIdentity: false,
            selectedRole: syncedRole,
            draftName: syncedName
          }
          const details = [
            syncedShopName ? `Shop: ${syncedShopName}` : '',
            syncedHours ? `Hours: ${syncedHours}` : '',
            `Parts: ${syncedPartsCount}`
          ]
            .filter(Boolean)
            .join(' • ')
          setFeedback(
            `Device connected. Sync is ready (Channel ${res.code})${details ? ` — ${details}` : ''}.`,
            'success'
          )
          render()
        }
      })
      .catch((err) => {
        pairingInProgress = false
        pairedSummary = null
        setFeedback(
          formatUserError(err, {
            kind: 'pairing',
            syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode()
          }),
          'error'
        )
        render()
      })
  }

  const unsubSyncChange = localFirst.subscribe((detail) => {
    if (!wrapper.isConnected) {
      unsubSyncChange()
      return
    }
    if (detail && detail.type === 'sync_error') {
      setFeedback(
        detail.message ||
          formatUserError(detail.error, {
            kind: detail.target === 'localLan' ? 'lan' : 'channel',
            syncCode: detail.syncCode || localFirst.SyncTargets.Firestore.getExistingSyncCode()
          }),
        'error'
      )
      render()
      return
    }
    if (
      detail &&
      (detail.type === 'multi_device_sync' ||
        detail.type === 'profile_conflict' ||
        detail.type === 'profile_conflict_resolved' ||
        detail.type === 'selected_shop' ||
        detail.type === 'local_shops_downloaded' ||
        detail.type === 'cached_shops_changed' ||
        detail.type === 'signing_key_restored')
    ) {
      if (detail.type === 'signing_key_restored' && detail.publicKey) {
        publicKeyStr = detail.publicKey
      }
      if (detail.type === 'multi_device_sync' || detail.type === 'signing_key_restored') {
        loadDeviceStatus()
      }
      const activeTag = document.activeElement?.tagName?.toUpperCase()
      if (
        activeTag !== 'INPUT' &&
        activeTag !== 'TEXTAREA' &&
        activeTag !== 'SELECT' &&
        !pairedSummary?.editingIdentity
      ) {
        updateAppUser()
        bgRenderGuard.schedule()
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
    return (
      localStorage.getItem(STORAGE_KEYS.SYNC_SHARE_MODE) ||
      localStorage.getItem(LEGACY_STORAGE_KEYS.SYNC_SHARE_MODE)
    ) === 'true'
  }

  function render({ resetSyncCodeInput = false } = {}) {
    bgRenderGuard.clearPending()
    const existingBackupPass = wrapper.querySelector('#backup-passphrase')?.value || ''
    const existingRevokeCode = wrapper.querySelector('#input-revoke-recovery-code')?.value || ''
    const existingUnlockCode = wrapper.querySelector('#input-unlock-owner-key-code')?.value || ''
    const syncCode = localFirst.SyncTargets.Firestore.getSyncCode()
    const existingSyncCodeEl = wrapper.querySelector('#input-firestore-sync-code')
    const displayedSyncCode =
      !resetSyncCodeInput &&
      existingSyncCodeEl &&
      existingSyncCodeEl.value !== existingSyncCodeEl.defaultValue
        ? existingSyncCodeEl.value
        : syncCode
    const activeInputId =
      typeof document !== 'undefined' &&
      document.activeElement &&
      wrapper.contains(document.activeElement)
        ? document.activeElement.id
        : ''
    const firestoreEnabled = localFirst.SyncManager.isTargetEnabled('firestore')
    const lanEnabled = localFirst.SyncManager.isTargetEnabled('localLan')
    const conflictStrategy = localFirst.SyncManager.getConflictStrategy()
    const existingLanUrlInput = wrapper.querySelector('#input-lan-sync-url')?.value || ''
    const lanUrl = existingLanUrlInput || localFirst.SyncTargets.LocalLAN?.getServerUrl() || ''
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
            Your data stays on this device. Sync it across your devices when you're ready.
          </p>

          ${
            pairingInProgress
              ? `<div class="status-banner status-banner-info" data-testid="sync-pairing-loading">Syncing data from your other device&hellip;</div>`
              : ''
          }
          ${
            feedbackMsg
              ? `<div class="status-banner status-banner-${feedbackType}" data-testid="sync-feedback-banner" data-feedback-type="${feedbackType}"${feedbackType === 'error' ? ' role="alert"' : ''}>${escapeHtml(feedbackMsg)}</div>`
              : ''
          }
          ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}
          ${
            pairedSummary && !localFirst.pendingProfileConflicts
              ? (() => {
                  const activeRole = localFirst.state?.role || pairedSummary.selectedRole || 'shop'
                  const profile = localFirst.state?.profile || {}
                  const activeName = String(profile.displayName || '').trim()
                  const shopName = String(profile.shopName || '').trim()
                  const hours = String(profile.openingHours || '').trim()
                  const areaHint = profile.geohash ? formatGeohashAreaHint(profile.geohash) : ''
                  const partsCount = (localFirst.state?.parts || []).length
                  const pagesCount = (localFirst.state?.shopPages || []).length
                  const bikesCount = (localFirst.state?.bikes || []).length
                  const jobsCount = (localFirst.state?.jobs || []).length
                  const summaryBits = [
                    shopName,
                    hours,
                    areaHint,
                    partsCount > 0 ? `${partsCount} part(s)` : '',
                    pagesCount > 0 ? `${pagesCount} page(s)` : '',
                    bikesCount > 0 ? `${bikesCount} bike(s)` : '',
                    jobsCount > 0 ? `${jobsCount} job(s)` : ''
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  const editRole = pairedSummary.selectedRole || activeRole
                  const isStaffEdit = editRole === 'mechanic' || editRole === 'receptionist'
                  const savedStaff = isStaffEdit ? localFirst.getStaffNames(editRole) : []
                  const staffWord = editRole === 'mechanic' ? 'mechanic' : 'receptionist'
                  return `
                    <div
                      class="sync-card"
                      data-testid="paired-device-welcome-card"
                      style="margin-bottom: 14px; padding: 14px; border: 1px solid rgba(46, 160, 67, 0.45); border-radius: 8px; background: rgba(46, 160, 67, 0.08);"
                    >
                      <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                        <h3 style="margin: 0;">&#9989; Device Paired &amp; Ready</h3>
                        <span class="local-badge" data-testid="paired-active-identity">
                          ${roleIconFor(activeRole)} ${escapeHtml(roleLabelFor(activeRole))}${activeName ? ` &middot; ${escapeHtml(activeName)}` : ''}
                        </span>
                      </div>
                      <p class="panel-hint" style="margin: 6px 0 8px 0;">
                        ${
                          pairedSummary.hadLocalRole
                            ? 'Synced with your workshop while keeping this device&rsquo;s existing role and name.'
                            : 'Set up just like the device you were just using &mdash; no need to retype anything. You can change the role or name for this device anytime.'
                        }
                      </p>
                      ${
                        summaryBits
                          ? `<div class="panel-hint" data-testid="paired-synced-summary" style="margin: 0 0 10px 0; font-weight: 500;">${escapeHtml(summaryBits)}</div>`
                          : ''
                      }
                      <div class="role-toggle-row" style="flex-wrap: wrap; gap: 8px;">
                        <a
                          href="/jobs"
                          id="btn-paired-continue-jobs"
                          data-testid="btn-paired-continue-jobs"
                          class="btn btn-primary btn-sm"
                        >
                          Continue to ${activeRole === 'customer' ? 'My Bikes' : 'Workshop'} &rarr;
                        </a>
                        <button
                          type="button"
                          id="btn-paired-toggle-identity"
                          data-testid="btn-paired-toggle-identity"
                          class="btn btn-secondary btn-sm"
                        >
                          ${pairedSummary.editingIdentity ? 'Hide Role &amp; Name Options' : 'Change Role or Name for This Device'}
                        </button>
                      </div>
                      ${
                        pairedSummary.editingIdentity
                          ? `
                        <div
                          data-testid="paired-identity-editor"
                          style="margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border-dark);"
                        >
                          <div class="panel-hint" style="margin: 0 0 8px 0;">
                            Only changes this device &mdash; your Bike Shop Owner name, shop details, and other devices stay untouched.
                          </div>
                          <div class="role-toggle-row" style="flex-wrap: wrap; gap: 6px; margin-bottom: 10px;">
                            ${['shop', 'mechanic', 'receptionist', 'customer']
                              .map(
                                (r) => `
                              <button
                                type="button"
                                class="btn ${editRole === r ? 'btn-primary' : 'btn-secondary'} btn-sm"
                                data-paired-role="${r}"
                                data-testid="paired-role-${r}"
                              >
                                ${roleIconFor(r)} ${escapeHtml(roleLabelFor(r))}
                              </button>
                            `
                              )
                              .join('')}
                          </div>
                          ${
                            isStaffEdit && savedStaff.length > 0
                              ? `
                            <label class="form-field" style="margin-bottom: 8px;">
                              <span>Saved ${staffWord === 'mechanic' ? 'Mechanics' : 'Receptionists'}</span>
                              <select id="paired-staff-select" data-testid="paired-staff-select" class="form-select">
                                <option value="">-- Choose saved ${staffWord} --</option>
                                ${savedStaff
                                  .map(
                                    (n) =>
                                      `<option value="${escapeAttr(n)}" ${n === pairedSummary.draftName ? 'selected' : ''}>${escapeHtml(n)}</option>`
                                  )
                                  .join('')}
                                <option value="__new__">+ Add new ${staffWord}...</option>
                              </select>
                            </label>
                          `
                              : ''
                          }
                          <label class="form-field" style="margin-bottom: 10px;">
                            <span>${editRole === 'shop' ? 'Owner Name' : editRole === 'mechanic' ? 'Mechanic Name' : editRole === 'receptionist' ? 'Receptionist Name' : 'Your Name'}</span>
                            <input
                              type="text"
                              id="paired-display-name"
                              data-testid="paired-display-name"
                              value="${escapeAttr(pairedSummary.draftName || '')}"
                              placeholder="${isStaffEdit ? `Enter ${staffWord} name` : 'Enter your name'}"
                            />
                          </label>
                          <div class="role-toggle-row" style="gap: 8px;">
                            <button
                              type="button"
                              id="btn-paired-apply-identity"
                              data-testid="btn-paired-apply-identity"
                              class="btn btn-primary btn-sm"
                            >
                              Save Role &amp; Name for This Device
                            </button>
                            <button
                              type="button"
                              id="btn-paired-cancel-identity"
                              class="btn btn-secondary btn-sm"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      `
                          : ''
                      }
                    </div>
                  `
                })()
              : ''
          }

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
                          title="Remove your public shop listing from the cloud"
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
            <h3>&#128272; Sync Passphrase</h3>
            <p class="panel-hint">
              Use the same passphrase on each device to sync your data.
            </p>
            <div class="role-toggle-row" style="align-items: center;">
              <input
                type="${showMasterPassphrase ? 'text' : 'password'}"
                id="input-sync-passphrase"
                data-testid="input-sync-passphrase"
                value="${displayedPassphrase.replace(/"/g, '&quot;')}"
                placeholder="Enter or create a passphrase..."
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
                &#127922; Generate Passphrase
              </button>
              <button
                type="button"
                id="btn-save-passphrase"
                data-testid="btn-save-passphrase"
                class="btn btn-primary btn-sm"
              >
                Save Passphrase
              </button>
            </div>
            <div
              id="passphrase-status-badge"
              data-testid="passphrase-status-badge"
              style="display: ${hasPassphrase ? 'inline-flex' : 'none'}; margin-top: 8px; padding: 4px 10px; border-radius: 6px; background: rgba(46, 160, 67, 0.14); color: #7ee2a8; font-size: 0.85rem; font-weight: 600;"
            >
              &#9989; Passphrase saved on this device
            </div>

            <div class="cloud-sync-card" style="margin-top: 16px; padding: 14px; border: 1px solid var(--border-dark); border-radius: 8px;">
              <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                <div>
                  <strong>&#128293; Cloud Sync Across Devices</strong>
                  <div class="panel-hint" style="margin: 2px 0 0 0;">
                    Sync updates across your devices in real time.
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
                    Show the code, link, and QR to connect another device.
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
                    <span>Sync code (use on each device)</span>
                    <div class="role-toggle-row">
                      <input
                        type="text"
                        id="input-firestore-sync-code"
                        data-testid="input-firestore-sync-code"
                        value="${escapeAttr(displayedSyncCode)}"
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
                        : `<span class="panel-hint">Save a passphrase to create a pairing link and QR code.</span>`
                    }
                  </div>

                  ${
                    qrSvgHtml
                      ? `
                    <div id="firestore-sync-qr-wrapper" data-testid="firestore-sync-qr-wrapper" style="margin-top: 12px; text-align: center;">
                      <div style="font-size: 0.85rem; font-weight: 600; margin-bottom: 6px;">
                        &#128241; Scan to pair a device
                      </div>
                      <div id="firestore-sync-qr-display" data-testid="firestore-sync-qr-display" style="display: inline-block;">
                        ${qrSvgHtml}
                      </div>
                      <div class="panel-hint" style="margin-top: 4px;">
                        ${(() => {
                          const curRole = localFirst.state?.role
                          const curName = String(localFirst.state?.profile?.displayName || '').trim()
                          const curShop = String(localFirst.state?.profile?.shopName || '').trim()
                          const who = [curRole ? roleLabelFor(curRole) : '', curName, curShop]
                            .filter(Boolean)
                            .join(' · ')
                          return who
                            ? `Sets up the new device just like this one (${escapeHtml(who)}) with all your synced data ready — no retyping. They can switch role or name anytime.`
                            : 'Sets up sync automatically on the scanned device.'
                        })()}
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
                Sync workshop devices over local Wi-Fi using a relay on the reception PC or a Raspberry Pi.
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

            <div
              class="form-field"
              data-testid="conflict-strategy-section"
              style="margin-top: 14px; padding: 12px; border-radius: 8px; border: 1px solid var(--border-dark);"
            >
              <strong>&#9878;&#65039; Merge Conflict Handling (This Device Only)</strong>
              <p class="panel-hint" style="margin: 4px 0 10px 0;">
                New items added on different devices are always merged together. Choose what happens on <strong>this device</strong> if the same shop detail, part, page, bike, or job was edited on two devices before syncing (saved only on this device):
              </p>
              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 8px;">
                ${[
                  {
                    value: 'local',
                    label: 'Prefer Local (Default)',
                    desc: 'Keep this device’s edits on conflicts. Non-conflicting cloud updates still sync automatically.'
                  },
                  {
                    value: 'cloud',
                    label: 'Prefer Cloud',
                    desc: 'Let the synced cloud/other device version win when conflicting edits occur.'
                  },
                  {
                    value: 'ask',
                    label: 'Ask Me',
                    desc: 'Pause and ask me to pick between this device and the cloud for each conflict.'
                  }
                ]
                  .map(
                    (opt) => `
                  <label
                    style="display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border: 1px solid ${conflictStrategy === opt.value ? 'var(--accent, #ed6803)' : 'var(--border-dark)'}; border-radius: 6px; cursor: pointer;"
                  >
                    <input
                      type="radio"
                      name="sync-conflict-strategy"
                      value="${opt.value}"
                      data-conflict-strategy="${opt.value}"
                      data-testid="conflict-strategy-${opt.value}"
                      ${conflictStrategy === opt.value ? 'checked' : ''}
                      style="margin-top: 2px;"
                    />
                    <span>
                      <span style="display: block; font-weight: 600; font-size: 0.9rem;">${opt.label}</span>
                      <span class="panel-hint" style="display: block; margin: 2px 0 0 0;">${opt.desc}</span>
                    </span>
                  </label>
                `
                  )
                  .join('')}
              </div>
            </div>
          </div>

          <hr class="section-divider" />

          ${(() => {
            const isStaffRole = localFirst.isWorkshopStaffRole()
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
                      ? `<p class="panel-hint" style="margin-top: 6px;">${
                          isStaffRole
                            ? 'No cached external bike shops on this device.'
                            : 'No cached shops. Select one on the home page or download nearby shops for offline use.'
                        }</p>`
                      : cachedShops
                          .map((shop) => {
                            const canSelect =
                              !isStaffRole &&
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
                                    ${!isStaffRole && shop.isSelected ? '<span class="local-badge" data-testid="cached-shop-selected-badge">Selected</span>' : ''}
                                  </div>
                                  <div class="panel-hint" style="margin: 3px 0 0 0;">${escapeHtml(metaBits)}</div>
                                </div>
                                <div style="display:flex; flex-wrap:wrap; gap:6px; flex-shrink:0;">
                                  ${
                                    canSelect
                                      ? `<button type="button" class="btn btn-primary btn-sm" data-action="select-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}">Select</button>`
                                      : ''
                                  }
                                  ${
                                    !isStaffRole
                                      ? `<a href="${escapeAttr(getShopStorefrontPath(shop.shopId))}" class="btn btn-secondary btn-sm">View</a>`
                                      : ''
                                  }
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
            <span>Device sync ID</span>
            <input type="text" id="device-public-key" readonly value="${publicKeyStr}" />
          </label>

          ${(() => {
            const ownerKey = String(deviceStatus?.ownerPublicKey || '').trim()
            const allowedKeys = Array.isArray(deviceStatus?.allowedPublicKeys)
              ? deviceStatus.allowedPublicKeys
              : []
            const revokedKeys = Array.isArray(deviceStatus?.revokedPublicKeys)
              ? deviceStatus.revokedPublicKeys
              : []
            const registry = localFirst.SyncManager?.getRegisteredDevices?.() || []
            const combinedKeys = Array.from(new Set([
              ownerKey,
              ...allowedKeys,
              ...revokedKeys,
              ...registry.map((d) => d?.publicKey).filter(Boolean)
            ].filter(Boolean)))
            const isOwner = Boolean(ownerKey && publicKeyStr && ownerKey === publicKeyStr)
            const canManageRecovery = !ownerKey || isOwner
            const recoveryHash = localFirst.SyncManager?.getRecoveryCodeHash?.() || ''
            const hasRecoveryConfigured = Boolean(recoveryHash || deviceStatus?.hasRecoveryCode)
            const canUnlockOwnerKey = Boolean(
              localFirst.SyncManager?.hasRecoverableOwnerSigningKey?.()
            )
            const rows = combinedKeys.map((key) => {
              const meta = registry.find((d) => d?.publicKey === key)
              const active =
                !revokedKeys.includes(key) &&
                (allowedKeys.includes(key) || key === ownerKey || (!ownerKey && key === publicKeyStr))
              const isCurrent = key === publicKeyStr
              const shortKey = `${key.slice(0, 12)}...${key.slice(-8)}`
              const displayLabel = meta?.name || (key === ownerKey ? 'Channel Owner' : 'Paired Device')
              return `
                <div data-testid="sync-device-${escapeAttr(key)}" style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 0; border-top:1px solid var(--border-dark);">
                  <div style="min-width:0;">
                    <strong>${escapeHtml(displayLabel)}</strong>
                    ${isCurrent ? '<span class="local-badge" style="margin-left:6px;">This device</span>' : ''}
                    <div class="panel-hint" style="overflow:hidden; text-overflow:ellipsis;">
                      ${escapeHtml(shortKey)} &bull; ${active ? 'Authorized' : 'Revoked'}
                    </div>
                  </div>
                  ${
                    isOwner && !isCurrent && active && !revokedKeys.includes(key)
                      ? `<button type="button" class="btn btn-secondary btn-sm" data-action="revoke-sync-device" data-public-key="${escapeAttr(key)}" data-device-label="${escapeAttr(displayLabel)}">Revoke</button>`
                      : ''
                  }
                </div>
              `
            }).join('')
            return `
              <div class="sync-card" data-testid="sync-device-management" style="margin-top:12px; padding:12px; border:1px solid var(--border-dark); border-radius:8px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                  <h3 style="margin:0;">Connected Devices</h3>
                  ${
                    canManageRecovery
                      ? `<button type="button" id="btn-generate-recovery-code" class="btn btn-secondary btn-sm">${hasRecoveryConfigured ? 'Generate New Recovery Code' : 'Generate Recovery Code'}</button>`
                      : ''
                  }
                </div>
                <p class="panel-hint">
                  ${isOwner ? 'Owner-only controls are available on this device. Revocation immediately removes authorization to sync.' : !ownerKey ? 'Once Cloud or LAN Sync is active, this device becomes the Channel Owner.' : 'The channel owner controls device revocation.'}
                  ${hasRecoveryConfigured ? ' An offline Recovery Code is configured.' : canManageRecovery ? ' Generate and securely store an offline Recovery Code before revoking devices.' : ''}
                </p>
                ${
                  oneTimeRecoveryCode
                    ? `
                  <div data-testid="one-time-recovery-code-box" style="margin:8px 0; padding:10px; border-radius:6px; background: rgba(46, 160, 67, 0.12); border: 1px solid rgba(46, 160, 67, 0.35);">
                    <div style="font-size:0.85rem; margin-bottom:4px;"><strong>One-Time Offline Recovery Code</strong> (save safely &mdash; shown once; protects device revocation &amp; Owner key recovery):</div>
                    <code style="display:block; font-size:0.95rem; word-break:break-all; margin-bottom:6px;">${escapeHtml(oneTimeRecoveryCode)}</code>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      <button type="button" id="btn-copy-recovery-code" class="btn btn-primary btn-sm">Copy Code</button>
                      <button type="button" id="btn-dismiss-recovery-code" class="btn btn-secondary btn-sm">I Saved It</button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${
                  canUnlockOwnerKey
                    ? `
                  <div data-testid="unlock-owner-key-box" style="margin:8px 0; padding:10px; border-radius:6px; background: rgba(56, 139, 253, 0.1); border: 1px solid rgba(56, 139, 253, 0.35);">
                    <div style="font-size:0.85rem; margin-bottom:6px;">
                      <strong>Restore shop owner access:</strong> Enter your 24-digit recovery code to restore owner and storefront access on this device.
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                      <input type="password" id="input-unlock-owner-key-code" data-testid="input-unlock-owner-key-code" placeholder="24-digit Recovery Code (dashes optional)" style="flex:1; min-width:200px;" />
                      <button type="button" id="btn-unlock-owner-key" data-testid="btn-unlock-owner-key" class="btn btn-primary btn-sm">Restore Access</button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${
                  pendingRevokeTarget
                    ? `
                  <div data-testid="inline-revoke-device-form" style="margin:8px 0; padding:10px; border-radius:6px; background: rgba(248, 81, 73, 0.1); border: 1px solid rgba(248, 81, 73, 0.35);">
                    <div style="font-size:0.85rem; margin-bottom:6px;">
                      <strong>Revoke ${escapeHtml(pendingRevokeTarget.label || 'Paired Device')}</strong>
                      (<code>${escapeHtml(`${pendingRevokeTarget.publicKey.slice(0, 12)}...${pendingRevokeTarget.publicKey.slice(-8)}`)}</code>):
                      Enter your 24-digit recovery code to remove this device and update the sync passphrase.
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                      <input type="password" id="input-revoke-recovery-code" data-testid="input-revoke-recovery-code" placeholder="24-digit Recovery Code (dashes optional)" style="flex:1; min-width:200px;" ${revokeInProgress ? 'disabled' : ''} />
                      <button type="button" id="btn-confirm-revoke-device" data-testid="btn-confirm-revoke-device" class="btn btn-primary btn-sm" ${revokeInProgress ? 'disabled' : ''}>${revokeInProgress ? 'Revoking...' : 'Confirm Revoke'}</button>
                      <button type="button" id="btn-cancel-revoke-device" data-testid="btn-cancel-revoke-device" class="btn btn-secondary btn-sm" ${revokeInProgress ? 'disabled' : ''}>Cancel</button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${rows || '<div class="panel-hint">No paired devices found yet.</div>'}
              </div>
            `
          })()}

          ${(() => {
            const engineLabel =
              localFirst.activeStorageEngine === 'indexedDB' ? 'IndexedDB' : 'localStorage'
            const pendingChatCount =
              typeof localFirst.SyncTargets?.Firestore?.getOfflineChatOutbox === 'function'
                ? localFirst.SyncTargets.Firestore.getOfflineChatOutbox().length
                : 0
            const pendingJobsCount =
              typeof localFirst.SyncTargets?.Firestore?.getDirtySharedJobIds === 'function'
                ? localFirst.SyncTargets.Firestore.getDirtySharedJobIds().length
                : 0
            const pendingTotal = pendingChatCount + pendingJobsCount
            const persisted = Boolean(storageStatus?.persisted)
            const usageStr =
              storageStatus && Number.isFinite(storageStatus.usageBytes)
                ? ` · ${formatApproxSize(storageStatus.usageBytes)} used`
                : ''
            return `
              <div class="storage-persistence-status" data-testid="storage-persistence-status" style="margin-top: 10px; padding: 10px; border-radius: 6px; background: rgba(127, 127, 127, 0.08); font-size: 0.85rem;">
                <div>
                  <strong>Local Storage:</strong> <code>${engineLabel}</code>${usageStr} &bull;
                  ${
                    persisted
                      ? '<span style="color: var(--success, #2ea043);">Protected against browser eviction</span>'
                      : '<span>Best-effort browser storage</span>'
                  }
                </div>
                ${
                  !persisted && storageStatus?.supported
                    ? `<button type="button" id="btn-request-persistent-storage" class="btn btn-secondary btn-sm" style="margin-top: 6px;">Request Persistent Storage</button>`
                    : ''
                }
                ${
                  pendingTotal > 0
                    ? `<div style="margin-top: 6px;">
                        <span>${pendingTotal} offline update(s) queued for automatic sync on reconnect.</span>
                        <button type="button" id="btn-flush-offline-queues" class="btn btn-secondary btn-sm" style="margin-left: 6px;">Retry Now</button>
                      </div>`
                    : ''
                }
              </div>
            `
          })()}

          <hr class="section-divider" />

          <div class="backup-section">
            <h3>Local JSON Backup</h3>
            <label class="form-field">
              <span>Backup passphrase (recommended; preserves shop publishing access)</span>
              <input type="password" id="backup-passphrase" placeholder="Optional passphrase" />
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
                        key: 'customers',
                        label: 'Customers Directory',
                        available: s.customersCount > 0,
                        detail: `${s.customersCount} customer(s)`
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
                      },
                      ...(s.hasSigningKey
                        ? [
                            {
                              key: 'signingKey',
                              label: 'Shop access key',
                              available: true,
                              detail: 'Restores access to your public listing and shared jobs'
                            }
                          ]
                        : [])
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
    if (existingBackupPass) {
      const bpEl = wrapper.querySelector('#backup-passphrase')
      if (bpEl) bpEl.value = existingBackupPass
    }
    if (existingRevokeCode) {
      const rcEl = wrapper.querySelector('#input-revoke-recovery-code')
      if (rcEl) rcEl.value = existingRevokeCode
    }
    if (existingUnlockCode) {
      const ucEl = wrapper.querySelector('#input-unlock-owner-key-code')
      if (ucEl) ucEl.value = existingUnlockCode
    }
    if (activeInputId && !resetSyncCodeInput) {
      const refocusEl = wrapper.querySelector(`#${activeInputId}`)
      if (refocusEl && typeof refocusEl.focus === 'function') {
        refocusEl.focus()
      }
    }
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

    wrapper.querySelector('#btn-generate-recovery-code')?.addEventListener('click', () => {
      localFirst.SyncManager.generateRecoveryCode()
        .then(({ code, syncedTargets }) => {
          oneTimeRecoveryCode = code
          const syncNote =
            Array.isArray(syncedTargets) && syncedTargets.length > 0
              ? ` Synced hash to ${syncedTargets.join(' & ')}.`
              : ''
          setFeedback(
            `Recovery Code generated and displayed below. Store it offline — it is required to revoke paired devices.${syncNote}`,
            'success'
          )
          loadDeviceStatus()
          render()
        })
        .catch((err) => {
          setFeedback(`Could not generate Recovery Code: ${formatUserError(err)}`, 'error')
          render()
        })
    })

    wrapper.querySelector('#btn-copy-recovery-code')?.addEventListener('click', () => {
      if (oneTimeRecoveryCode && navigator.clipboard) {
        navigator.clipboard.writeText(oneTimeRecoveryCode).catch(() => {})
      }
      const btn = wrapper.querySelector('#btn-copy-recovery-code')
      if (btn) btn.textContent = 'Copied!'
    })

    wrapper.querySelector('#btn-dismiss-recovery-code')?.addEventListener('click', () => {
      oneTimeRecoveryCode = ''
      render()
    })

    wrapper.querySelector('#btn-unlock-owner-key')?.addEventListener('click', () => {
      const codeInput = wrapper.querySelector('#input-unlock-owner-key-code')
      const recoveryCode = codeInput ? codeInput.value.trim() : ''
      if (!recoveryCode) {
        setFeedback('Enter your 24-digit recovery code to restore shop owner access.', 'error')
        render()
        return
      }
      localFirst.SyncManager.unlockOwnerSigningKeyWithRecoveryCode(recoveryCode)
        .then((res) => {
          if (res?.publicKey) publicKeyStr = res.publicKey
          setFeedback(
            'Shop owner access restored. This device can manage the public storefront.',
            'success'
          )
          loadDeviceStatus()
          render()
        })
        .catch((err) => {
          setFeedback(`Could not restore shop owner access: ${formatUserError(err)}`, 'error')
          render()
        })
    })

    wrapper.querySelectorAll('[data-action="revoke-sync-device"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const publicKey = btn.getAttribute('data-public-key') || ''
        if (!publicKey) return
        const label = btn.getAttribute('data-device-label') || 'Paired Device'
        pendingRevokeTarget = { publicKey, label }
        revokeInProgress = false
        render()
        wrapper.querySelector('#input-revoke-recovery-code')?.focus()
      })
    })

    wrapper.querySelector('#btn-cancel-revoke-device')?.addEventListener('click', () => {
      pendingRevokeTarget = null
      revokeInProgress = false
      render()
    })

    wrapper.querySelector('#btn-confirm-revoke-device')?.addEventListener('click', () => {
      if (!pendingRevokeTarget || revokeInProgress) return
      const inputEl = wrapper.querySelector('#input-revoke-recovery-code')
      const recoveryCode = inputEl ? inputEl.value.trim() : ''
      if (!recoveryCode) {
        setFeedback('Enter your offline 24-digit Recovery Code to confirm device revocation.', 'error')
        render()
        return
      }
      const targetKey = pendingRevokeTarget.publicKey
      revokeInProgress = true
      render()
      localFirst.SyncManager.revokeDevice(targetKey, recoveryCode)
        .then(() => {
          localFirst.SyncManager.markDeviceRevoked(targetKey)
          return localFirst.SyncManager.generateAndRotateMasterPassphrase().then(() => {
            pendingRevokeTarget = null
            revokeInProgress = false
            setFeedback(
              'Device removed and sync passphrase updated. Re-pair your trusted devices using the new link.',
              'success'
            )
            loadDeviceStatus()
            render()
          })
        })
        .catch((err) => {
          revokeInProgress = false
          setFeedback(`Could not revoke device: ${formatUserError(err)}`, 'error')
          render()
        })
    })

    wrapper.querySelector('#btn-paired-toggle-identity')?.addEventListener('click', () => {
      if (!pairedSummary) return
      pairedSummary.editingIdentity = !pairedSummary.editingIdentity
      if (pairedSummary.editingIdentity) {
        pairedSummary.selectedRole = localFirst.state?.role || pairedSummary.selectedRole || 'shop'
        pairedSummary.draftName =
          String(localFirst.state?.profile?.displayName || '').trim() ||
          localFirst.getNameForRole(pairedSummary.selectedRole) ||
          ''
      }
      render()
    })

    wrapper.querySelectorAll('[data-paired-role]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!pairedSummary) return
        const nextRole = btn.getAttribute('data-paired-role') || ''
        if (!nextRole) return
        pairedSummary.selectedRole = nextRole
        pairedSummary.draftName = localFirst.getNameForRole(nextRole) || ''
        render()
      })
    })

    wrapper.querySelector('#paired-staff-select')?.addEventListener('change', (e) => {
      if (!pairedSummary) return
      const picked = e.target.value
      const nameInput = wrapper.querySelector('#paired-display-name')
      if (picked === '__new__') {
        pairedSummary.draftName = ''
        if (nameInput) {
          nameInput.value = ''
          nameInput.focus()
        }
      } else if (picked) {
        pairedSummary.draftName = picked
        if (nameInput) nameInput.value = picked
      }
    })

    wrapper.querySelector('#paired-display-name')?.addEventListener('input', (e) => {
      if (!pairedSummary) return
      pairedSummary.draftName = e.target.value
    })

    wrapper.querySelector('#btn-paired-cancel-identity')?.addEventListener('click', () => {
      if (!pairedSummary) return
      pairedSummary.editingIdentity = false
      render()
    })

    wrapper.querySelector('#btn-paired-apply-identity')?.addEventListener('click', () => {
      if (!pairedSummary) return
      const targetRole = pairedSummary.selectedRole || localFirst.state?.role || 'shop'
      const typedName = wrapper.querySelector('#paired-display-name')?.value.trim() || ''
      const chosenName =
        typedName || localFirst.getNameForRole(targetRole) || roleLabelFor(targetRole)
      localFirst.setRole(targetRole, { displayName: chosenName })
      updateAppUser()
      pairedSummary.editingIdentity = false
      pairedSummary.selectedRole = targetRole
      pairedSummary.draftName = chosenName
      setFeedback(
        `This device is now set as ${roleLabelFor(targetRole)} (${chosenName}) — shop details and synced data unchanged.`,
        'success'
      )
      render()
    })

    wrapper.querySelector('#btn-sync-publish-public')?.addEventListener('click', () => {
      localFirst.publishPublicShopShare().then((res) => {
        if (!res.syncedToCloud) {
          setFeedback(
            res.syncError
              ? `Could not publish public shop listing: ${res.syncError}`
              : 'Could not reach cloud Firestore right now. Connect to the internet to sync your Customer Menu & opening hours to the map.',
            'error'
          )
        } else if (res.readiness?.listedOnMap) {
          setFeedback(
            `Synced "${res.shopName}" (${res.publicParts.length} Customer Menu item(s), opening hours: ${res.openingHours}) to the cloud. Eligible for public map listing!`,
            'success'
          )
        } else {
          const missing = (res.readiness?.missingItems || []).join(', ')
          setFeedback(
            `Synced to cloud, but not yet listed on the public map. Still needed: ${missing}.`,
            'info'
          )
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
          'Remove your bike shop’s public listing, pages, and Customer Menu from the cloud? Your local workshop data will stay on this device.'
        )
      ) {
        return
      }
      localFirst
        .removePublicShopShare({ simpleIdb: app?.SimpleIDB || null })
        .then((res) => {
          cachedIdbPublicShops = cachedIdbPublicShops.filter((b) => b && b.shopId !== res.shopId)
          setFeedback(
            res.deleted
              ? `Removed public data for "${res.shopId}". Your local workshop data is unchanged.`
              : `No public cloud listing was found for "${res.shopId}".`,
            res.deleted ? 'success' : 'info'
          )
          render()
        })
        .catch((err) => {
          setFeedback(`Could not remove public data: ${formatUserError(err)}`, 'error')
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
          setFeedback('Sync passphrase created and saved.', 'success')
          render()
        })
        .catch((err) => {
          setFeedback(
            formatUserError(err, {
              kind: 'channel',
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode()
            }),
            'error'
          )
          render()
        })
    })

    wrapper.querySelector('#btn-save-passphrase')?.addEventListener('click', () => {
      const val = wrapper.querySelector('#input-sync-passphrase')?.value.trim() || ''
      if (!val) {
        setFeedback('Enter a sync passphrase first.', 'error')
        render()
        return
      }
      localFirst.SyncManager.updatePassphrase(val)
        .then(() => {
          setFeedback(
            'Sync passphrase saved.',
            'success'
          )
          render()
        })
        .catch((err) => {
          setFeedback(
            formatUserError(err, {
              kind: 'channel',
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode()
            }),
            'error'
          )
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
          setFeedback('Enter and save a sync passphrase first.', 'error')
          render()
          return
        }
        const code = localFirst.SyncTargets.Firestore.getSyncCode()
        const ensurePass =
          currentPass !== localFirst.SyncManager.settings.passphrase
            ? localFirst.SyncManager.updatePassphrase(currentPass)
            : Promise.resolve()

        enablingFirestoreInFlight = true
        ensurePass
          .then(() =>
            localFirst.SyncTargets.Firestore.validateChannelAccess(code, currentPass)
              .catch((err) => {
                if (isNetworkOrOfflineError(err)) return true
                throw err
              })
              .then(() => {
                enablingFirestoreInFlight = false
                if (destroyed) return
                const latestCode = localFirst.SyncTargets.Firestore.getExistingSyncCode()
                if (latestCode && latestCode !== code) {
                  // User already saved a different sync code while channel validation was in flight
                  if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
                    localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
                  }
                  bgRenderGuard.schedule()
                  return
                }
                if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
                  localFirst.SyncManager.toggleTarget('firestore', true)
                }
                setFeedback(
                  `Encrypted Multi-Device Cloud Sync enabled on channel ${code}!`,
                  'success'
                )
                bgRenderGuard.schedule()
              })
          )
          .catch((err) => {
            enablingFirestoreInFlight = false
            if (destroyed) return
            e.target.checked = false
            setFeedback(formatUserError(err, { kind: 'channel', syncCode: code }), 'error')
            render()
          })
      } else {
        localFirst.SyncManager.toggleTarget('firestore', false)
        setFeedback('Multi-Device Cloud Sync disabled.', 'info')
        render()
      }
    })

    wrapper.querySelector('#chk-firestore-share-mode')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked)
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.SYNC_SHARE_MODE, checked ? 'true' : 'false')
        } catch {
          // ignore
        }
      }
      if (checked && localFirst.SyncManager.settings.passphrase) {
        const hasFs = localFirst.SyncManager.isTargetEnabled('firestore')
        const hasLan = localFirst.SyncManager.isTargetEnabled('localLan')
        if (!hasFs && !hasLan && !enablingFirestoreInFlight && localFirst.hasRole()) {
          localFirst.SyncManager.toggleTarget('firestore', true)
        } else if (hasFs || hasLan) {
          localFirst.SyncManager.broadcastWrite().catch(() => {})
        }
      }
      render()
    })

    wrapper.querySelector('#btn-save-firestore-code')?.addEventListener('click', () => {
      const rawCode = wrapper.querySelector('#input-firestore-sync-code')?.value.trim() || ''
      if (!rawCode) {
        setFeedback('Please enter or paste a Sync Channel Code first.', 'error')
        render()
        return
      }
      const formatted = localFirst.SyncTargets.Firestore.setSyncCode(rawCode)
      const typedPass = wrapper.querySelector('#input-sync-passphrase')?.value.trim() || ''
      const currentPass = typedPass || localFirst.SyncManager.settings.passphrase
      if (!currentPass) {
        setFeedback(
          `Sync code set to ${formatted}. Save a sync passphrase to start syncing.`,
          'info'
        )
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
      const hasFsBefore = localFirst.SyncManager.isTargetEnabled('firestore')
      const hasLanBefore = localFirst.SyncManager.isTargetEnabled('localLan')
      if (!hasFsBefore && !hasLanBefore) {
        localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
      }
      const fsActive = localFirst.SyncManager.isTargetEnabled('firestore')
      const lanActive = localFirst.SyncManager.isTargetEnabled('localLan')
      // Pull & merge FIRST so joining an existing sync code downloads the shop details
      // (name, phone, email, opening hours, location, and owner name) before any write-back.
      const actionEpoch = ++feedbackEpoch
      localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true, throwOnTargetError: true })
        .then(() => {
          if (fsActive) {
            localFirst.SyncTargets.Firestore.startLiveSync()
          }
          if (lanActive && localFirst.SyncTargets.LocalLAN) {
            localFirst.SyncTargets.LocalLAN.startLiveSync()
          }
          updateAppUser()
          setFeedback(
            `Saved & synced with multi-device channel ${formatted}!`,
            'success',
            actionEpoch
          )
          render({ resetSyncCodeInput: true })
        })
        .catch((err) => {
          if (isWrongPassphraseError(err)) {
            setFeedback(
              formatUserError(err, { kind: 'channel', syncCode: formatted }),
              'error',
              actionEpoch
            )
            render()
            return
          }
          if (fsActive) {
            localFirst.SyncTargets.Firestore.startLiveSync()
          }
          if (lanActive && localFirst.SyncTargets.LocalLAN) {
            localFirst.SyncTargets.LocalLAN.startLiveSync()
          }
          if (isNetworkOrOfflineError(err)) {
            setFeedback(
              `Sync Code saved (${formatted}), but could not reach ${fsActive ? 'Cloud Sync' : 'Local LAN Sync'} right now — check your connection. Your local data is safe and will sync once reachable.`,
              'error',
              actionEpoch
            )
          } else {
            setFeedback(
              formatUserError(err, { kind: fsActive ? 'channel' : 'lan', syncCode: formatted }),
              'error',
              actionEpoch
            )
          }
          render()
        })
    })

    wrapper.querySelector('#btn-gen-firestore-code')?.addEventListener('click', () => {
      const newCode = localFirst.SyncTargets.Firestore.generateNewSyncCode()
      if (localFirst.SyncManager.settings.passphrase) {
        const hasFs = localFirst.SyncManager.isTargetEnabled('firestore')
        const hasLan = localFirst.SyncManager.isTargetEnabled('localLan')
        if (!hasFs && !hasLan) {
          localFirst.SyncManager.toggleTarget('firestore', true)
        }
        if (localFirst.SyncManager.isTargetEnabled('firestore')) {
          localFirst.SyncManager.postToFirestoreIfReady()
        } else if (hasLan) {
          localFirst.SyncTargets.LocalLAN?.startLiveSync?.()
          localFirst.SyncManager.broadcastWrite(null, { force: true }).catch(() => {})
        }
      }
      setFeedback(`Generated new Sync Channel Code: ${newCode}`, 'success')
      render({ resetSyncCodeInput: true })
    })

    wrapper.querySelector('#btn-copy-firestore-code')?.addEventListener('click', () => {
      const code = localFirst.SyncTargets.Firestore.getSyncCode()
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).catch(() => {})
      }
      setFeedback(`Sync Channel Code (${code}) copied to clipboard!`, 'success')
      render()
    })

    wrapper.querySelector('#btn-copy-sync-link')?.addEventListener('click', () => {
      if (localFirst.SyncManager.settings.passphrase) {
        const hasFs = localFirst.SyncManager.isTargetEnabled('firestore')
        const hasLan = localFirst.SyncManager.isTargetEnabled('localLan')
        if (!hasFs && !hasLan && localFirst.hasRole()) {
          localFirst.SyncManager.toggleTarget('firestore', true)
        } else if (hasFs || hasLan) {
          localFirst.SyncManager.broadcastWrite().catch(() => {})
        }
      }
      const link = localFirst.SyncManager.getDevicePairingLink()
      if (link && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).catch(() => {})
      }
      setFeedback('Multi-Device Pairing Link copied to clipboard!', 'success')
      render()
    })

    wrapper.querySelectorAll('[data-conflict-strategy]').forEach((radio) => {
      radio.addEventListener('change', (e) => {
        if (!e.target.checked) return
        const nextStrategy = localFirst.SyncManager.setConflictStrategy(e.target.value)
        const labels = {
          local: 'Prefer Local',
          cloud: 'Prefer Cloud',
          ask: 'Ask Me'
        }
        setFeedback(
          `Saved per-device conflict preference: ${labels[nextStrategy] || nextStrategy} (only applies to this device).`,
          'success'
        )
        render()
      })
    })

    wrapper.querySelector('#toggle-lan-sync')?.addEventListener('change', (e) => {
      const enabled = Boolean(e.target.checked)
      const urlVal = wrapper.querySelector('#input-lan-sync-url')?.value.trim() || ''
      if (urlVal && localFirst.SyncTargets.LocalLAN) {
        localFirst.SyncTargets.LocalLAN.setServerUrl(urlVal)
      }
      localFirst.SyncManager.toggleTarget('localLan', enabled)
      setFeedback(
        enabled ? 'Local Wi-Fi LAN Sync enabled.' : 'Local Wi-Fi LAN Sync disabled.',
        enabled ? 'success' : 'info'
      )
      render()
    })

    wrapper.querySelector('#btn-save-lan-sync')?.addEventListener('click', () => {
      const urlVal = wrapper.querySelector('#input-lan-sync-url')?.value.trim() || ''
      if (!urlVal) {
        setFeedback(
          'Please enter your Local LAN Sync Server URL (e.g. http://192.168.1.50:8787).',
          'error'
        )
        render()
        return
      }
      const lanActionEpoch = ++feedbackEpoch
      localFirst.SyncTargets.LocalLAN.setServerUrl(urlVal)
      localFirst.SyncTargets.LocalLAN.testConnection(urlVal)
        .then(() => {
          if (!localFirst.SyncManager.isTargetEnabled('localLan')) {
            localFirst.SyncManager.toggleTarget('localLan', true, { skipAutoSync: true })
          }
          localFirst.SyncTargets.LocalLAN.startLiveSync()
          if (!localFirst.SyncManager.settings.passphrase) {
            return Promise.resolve()
          }
          return localFirst.SyncManager.pullAndMergeAll({
            detectConflicts: true,
            throwOnTargetError: true
          })
        })
        .then(() => {
          setFeedback(
            `Connected to Local LAN Sync Server (${urlVal})!`,
            'success',
            lanActionEpoch
          )
          render()
        })
        .catch((err) => {
          setFeedback(
            formatUserError(err, {
              kind: 'lan',
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode(),
              lanUrl: urlVal
            }),
            'error',
            lanActionEpoch
          )
          render()
        })
    })

    wrapper.querySelector('#btn-trigger-sync')?.addEventListener('click', () => {
      const currentPass = localFirst.SyncManager.settings.passphrase
      if (!currentPass) {
        setFeedback(
          'Enter and save a sync passphrase before syncing.',
          'error'
        )
        render()
        return
      }
      if (
        !localFirst.SyncManager.isTargetEnabled('firestore') &&
        !localFirst.SyncManager.isTargetEnabled('localLan')
      ) {
        localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
      }
      const syncCode = localFirst.SyncTargets.Firestore.getSyncCode()
      const lanOnly =
        localFirst.SyncManager.isTargetEnabled('localLan') &&
        !localFirst.SyncManager.isTargetEnabled('firestore')
      localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true, throwOnTargetError: true })
        .then((res) => {
          updateAppUser()
          setFeedback(
            res?.conflicts
              ? `Pages and parts merged on channel ${syncCode}. Please choose your preferred Shop Name / Opening Hours below.`
              : `Multi-device sync complete on channel ${syncCode}!`,
            res?.conflicts ? 'info' : 'success'
          )
          render()
        })
        .catch((err) => {
          setFeedback(
            formatUserError(err, {
              kind: lanOnly ? 'lan' : 'channel',
              syncCode,
              lanUrl: localFirst.SyncTargets.LocalLAN?.getServerUrl() || ''
            }),
            'error'
          )
          render()
        })
    })

    const exportCacheBackup = (shopId = null) => {
      const payload = localFirst.exportCachedShopsAsBackupPayload(shopId, cachedIdbPublicShops)
      if (!payload) {
        setFeedback('No cached bike shop data available to download.', 'error')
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
      exportPromise
        .then((contentStr) => {
          triggerFileDownload(contentStr, filename)
          const label = shopId ? payload.profile?.shopName || shopId : 'all cached bike shops'
          setFeedback(
            `Downloaded backup for ${label} (${payload.parts.length} menu item(s), ${payload.shopPages.length} page(s)).`,
            'success'
          )
          render()
        })
        .catch((err) => {
          setFeedback(`Backup export failed: ${formatUserError(err)}`, 'error')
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
            localFirst.isWorkshopStaffRole()
              ? cachedIdbPublicShops.filter((b) => b && b.shopId === localFirst.getActiveShopId())
              : []
          setFeedback(
            `Cleared ${res.removedShopsCount} cached bike shop(s) (${res.removedPartsCount} menu item(s), ${res.removedPagesCount} page(s)).`,
            'success'
          )
          render()
        })
        .catch((err) => {
          setFeedback(`Could not clear cached shops: ${formatUserError(err)}`, 'error')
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
      setFeedback(
        refreshedCount > 0
          ? `Refreshed ${refreshedCount} of ${shops.length} cached bike shop(s) from the cloud.`
          : 'Could not reach the cloud to refresh cached shops right now.',
        refreshedCount > 0 ? 'success' : 'error'
      )
      render()
    })

    wrapper.querySelectorAll('[data-action="select-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (localFirst.isWorkshopStaffRole()) return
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
              setFeedback(
                ok
                  ? `Selected "${cached.shopName}" from cached shops.`
                  : `Could not verify cached bundle for "${cached.shopName}" — signature check failed.`,
                ok ? 'success' : 'error'
              )
              render()
            })
            .catch((err) => {
              setFeedback(`Could not select "${cached.shopName}": ${formatUserError(err)}`, 'error')
              render()
            })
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
          setFeedback(`Selected "${cached.shopName}" from cached shops.`, 'success')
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
              setFeedback(
                res.refreshed
                  ? `Refreshed "${res.shopName}" (${res.partsCount} menu item(s), ${res.pagesCount} page(s)).`
                  : res.invalidSignature
                    ? `Rejected update for "${shopId}" because it could not be verified.`
                    : `Could not refresh "${shopId}" from the cloud right now.`,
                res.refreshed ? 'success' : 'error'
              )
              render()
            })
          )
          .catch((err) => {
            setFeedback(`Refresh error: ${formatUserError(err)}`, 'error')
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
            setFeedback(
              `Removed cached shop (${res.removedPartsCount} menu item(s), ${res.removedPagesCount} page(s) cleared).`,
              'info'
            )
            render()
          })
          .catch((err) => {
            setFeedback(`Remove error: ${formatUserError(err)}`, 'error')
            render()
          })
      })
    })

    wrapper.querySelector('#btn-request-persistent-storage')?.addEventListener('click', () => {
      localFirst
        .requestPersistentStorage()
        .then((st) => {
          storageStatus = st
          setFeedback(
            st.persisted
              ? 'Browser granted persistent storage — local workshop data is protected from automatic eviction.'
              : 'Browser kept best-effort storage (installing as a PWA or enabling Cloud/LAN Sync ensures durability).',
            st.persisted ? 'success' : 'info'
          )
          render()
        })
        .catch(() => {})
    })

    wrapper.querySelector('#btn-flush-offline-queues')?.addEventListener('click', () => {
      localFirst
        .flushOfflineQueues()
        .then((res) => {
          setFeedback(
            res.offline
              ? 'Still offline — queued updates will sync automatically once back online.'
              : `Synced ${res.chatFlushed} queued chat message(s) and ${res.jobsFlushed} shared job(s).`,
            res.offline ? 'info' : 'success'
          )
          render()
        })
        .catch(() => {})
    })

    wrapper.querySelector('#btn-export-backup')?.addEventListener('click', () => {
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const basePayload = {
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
      // Only include the Shop Owner's private ECDSA signing key when the backup IS encrypted!
      const exportPromise = pwd
        ? (localFirst.state?.role === 'shop' &&
          localFirst.CryptoKeys &&
          typeof localFirst.CryptoKeys.exportStoredKeyPair === 'function'
            ? localFirst.CryptoKeys.exportStoredKeyPair()
                .then((kp) =>
                  kp && kp.privateKeyJwk && kp.publicKeySpki
                    ? { ...basePayload, shopOwnerKeypair: kp }
                    : basePayload
                )
                .catch(() => basePayload)
            : Promise.resolve(basePayload)
          ).then((enriched) => localFirst.E2EE.encrypt(enriched, pwd))
        : Promise.resolve(JSON.stringify(basePayload, null, 2))

      exportPromise
        .then((contentStr) => {
          triggerFileDownload(contentStr, `bikefix_backup_${localFirst.getTodayKey()}.json`)
          setFeedback(
            pwd
              ? 'Passphrase-protected backup exported.'
              : 'Backup exported without a passphrase. Shop publishing access is not included.',
            'success'
          )
          render()
        })
        .catch((err) => {
          setFeedback(`Backup export failed: ${formatUserError(err)}`, 'error')
          render()
        })
    })

    wrapper.querySelector('#input-import-backup')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0]
      if (!file) return
      const fileName = file.name || 'backup.json'
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const reader = new FileReader()
      reader.onerror = () => {
        try {
          e.target.value = ''
        } catch {
          // ignore
        }
        pendingImportBackup = null
        setFeedback(`Could not read "${fileName}". Please try selecting the file again.`, 'error')
        render()
      }
      reader.onload = (ev) => {
        try {
          e.target.value = ''
        } catch {
          // ignore
        }
        const rawText = String(ev.target?.result || '').trim()
        if (!rawText) {
          pendingImportBackup = null
          setFeedback(`"${fileName}" is empty — nothing to import.`, 'error')
          render()
          return
        }
        const parsePromise = rawText.startsWith('ENC:')
          ? localFirst.E2EE.decrypt(rawText, pwd)
          : Promise.resolve().then(() => JSON.parse(rawText))

        parsePromise
          .then((imported) => {
            if (!imported || typeof imported !== 'object' || Array.isArray(imported)) {
              throw new Error(
                `"${fileName}" does not appear to be a valid Bikefix backup file.`
              )
            }
            const summary = localFirst.summarizeBackupPayload(imported)
            const hasAnySection = Boolean(
              summary &&
                (summary.hasProfile ||
                  summary.partsCount > 0 ||
                  summary.pagesCount > 0 ||
                  summary.bikesCount > 0 ||
                  summary.customersCount > 0 ||
                  summary.jobsCount > 0 ||
                  summary.hasSettings ||
                  summary.hasSyncSettings ||
                  summary.hasSigningKey)
            )
            if (!hasAnySection) {
              throw new Error(
                `"${fileName}" does not contain any recognizable Bikefix backup data (no profile, parts, pages, bikes, jobs, or settings found).`
              )
            }
            const hasOwnShop =
              localFirst.state?.role === 'shop' &&
              Boolean(String(localFirst.state?.profile?.shopName || '').trim())
            pendingImportBackup = {
              fileName,
              payload: imported,
              summary,
              selection: {
                profile: summary.hasProfile && !(summary.exportedFromCache && hasOwnShop),
                parts: summary.partsCount > 0,
                pages: summary.pagesCount > 0,
                bikes: summary.bikesCount > 0,
                customers: summary.customersCount > 0,
                jobs: summary.jobsCount > 0,
                settings: summary.hasSettings && !summary.exportedFromCache,
                syncSettings: summary.hasSyncSettings,
                signingKey: summary.hasSigningKey
              }
            }
            setFeedback(
              `Loaded "${pendingImportBackup.fileName}". Select which data to import below.`,
              'info'
            )
            render()
          })
          .catch((err) => {
            pendingImportBackup = null
            setFeedback(formatUserError(err, { kind: 'backup', fileName }), 'error')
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
        customers: s.customersCount > 0,
        jobs: s.jobsCount > 0,
        settings: s.hasSettings,
        syncSettings: s.hasSyncSettings,
        signingKey: s.hasSigningKey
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
        customers: false,
        jobs: false,
        settings: false,
        syncSettings: false,
        signingKey: false
      }
      render()
    })

    wrapper.querySelector('#btn-cancel-import-backup')?.addEventListener('click', () => {
      pendingImportBackup = null
      setFeedback('Import cancelled.', 'info')
      render()
    })

    wrapper.querySelector('#btn-confirm-import-backup')?.addEventListener('click', () => {
      if (!pendingImportBackup) return
      const sel = pendingImportBackup.selection
      const anySelected = Object.values(sel).some(Boolean)
      if (!anySelected) {
        setFeedback('Please select at least one section to import.', 'error')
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
          sel.customers ? `${res.customersCount} customer(s)` : '',
          sel.jobs ? `${res.jobsCount} job(s)` : '',
          sel.settings ? 'preferences' : '',
          sel.syncSettings && res.syncSettingsApplied ? 'sync settings' : '',
          sel.signingKey && res.signingKeyQueued ? 'shop access' : ''
        ]
          .filter(Boolean)
          .join(', ')
        setFeedback(
          res.adoptedFromCache
            ? `Imported cached shop data (${importedSummary}) as your own!`
            : `Imported selected backup data (${importedSummary})!`,
          'success'
        )
        if (res.signingKeyQueued && res.signingKeyPromise) {
          res.signingKeyPromise.then((restored) => {
            if (restored && !destroyed) {
              publicKeyStr = localFirst.CLIENT_ID || publicKeyStr
              updateAppUser()
              render()
            }
          })
        }
        render()
      } catch (err) {
        setFeedback(formatUserError(err, { kind: 'backup' }), 'error')
        render()
      }
    })
  }

  render()
  return () => {
    destroyed = true
    unsubSyncChange()
    bgRenderGuard.destroy()
  }
}
