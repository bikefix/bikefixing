import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatUserError } from '../core/errorMessages.js'
import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from '../core/constants.js'
import {
  syncAppUser,
  checkURLHashForDeviceSync,
  createBackgroundRenderGuard
} from './viewUtils.js'
import { renderSyncPageHtml } from './sync/syncPageHtml.js'
import { bindFirestoreEvents } from './sync/firestoreEvents.js'
import { bindBackupEvents } from './sync/backupEvents.js'
import { bindPairedIdentityEvents } from './sync/pairedIdentityEvents.js'
import { bindRecoveryEvents } from './sync/recoveryEvents.js'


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

  const ctx = {
    app,
    wrapper,
    render,
    setFeedback,
    loadStorageStatus,
    loadDeviceStatus,
    loadIdbCachedShops,
    updateAppUser,
    isFirestoreShareMode,
    bgRenderGuard
  }
  Object.defineProperties(ctx, {
    publicKeyStr: { get: () => publicKeyStr, set: (value) => { publicKeyStr = value } },
    feedbackMsg: { get: () => feedbackMsg, set: (value) => { feedbackMsg = value } },
    feedbackType: { get: () => feedbackType, set: (value) => { feedbackType = value } },
    showMasterPassphrase: { get: () => showMasterPassphrase, set: (value) => { showMasterPassphrase = value } },
    cachedIdbPublicShops: { get: () => cachedIdbPublicShops, set: (value) => { cachedIdbPublicShops = value } },
    pendingImportBackup: { get: () => pendingImportBackup, set: (value) => { pendingImportBackup = value } },
    pairingInProgress: { get: () => pairingInProgress, set: (value) => { pairingInProgress = value } },
    pairedSummary: { get: () => pairedSummary, set: (value) => { pairedSummary = value } },
    storageStatus: { get: () => storageStatus, set: (value) => { storageStatus = value } },
    deviceStatus: { get: () => deviceStatus, set: (value) => { deviceStatus = value } },
    oneTimeRecoveryCode: { get: () => oneTimeRecoveryCode, set: (value) => { oneTimeRecoveryCode = value } },
    pendingRevokeTarget: { get: () => pendingRevokeTarget, set: (value) => { pendingRevokeTarget = value } },
    revokeInProgress: { get: () => revokeInProgress, set: (value) => { revokeInProgress = value } },
    enablingFirestoreInFlight: { get: () => enablingFirestoreInFlight, set: (value) => { enablingFirestoreInFlight = value } },
    destroyed: { get: () => destroyed, set: (value) => { destroyed = value } },
    feedbackEpoch: { get: () => feedbackEpoch, set: (value) => { feedbackEpoch = value } },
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

    wrapper.innerHTML = renderSyncPageHtml({
      cachedIdbPublicShops, conflictStrategy, deviceStatus, displayedPassphrase,
      displayedSyncCode, feedbackMsg, feedbackType, firestoreEnabled,
      hasPassphrase, isShareMode, lanEnabled, lanUrl,
      oneTimeRecoveryCode, pairedSummary, pairingInProgress, pairingUrl, pendingImportBackup,
      pendingRevokeTarget, publicKeyStr, qrSvgHtml, revokeInProgress,
      showMasterPassphrase, storageStatus, syncCode
    })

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

    bindRecoveryEvents(wrapper, ctx)

    bindPairedIdentityEvents(wrapper, ctx)

    bindFirestoreEvents(wrapper, ctx)

    bindBackupEvents(wrapper, ctx)
  }

  render()
  return () => {
    destroyed = true
    unsubSyncChange()
    bgRenderGuard.destroy()
  }
}
