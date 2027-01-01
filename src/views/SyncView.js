import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatUserError } from '../core/errorMessages.js'
import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from '../core/constants.js'
import { normalizeLanSyncDiscovery } from '../core/lanDiscovery.js'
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
  let lanDiscoverySignature = JSON.stringify(
    normalizeLanSyncDiscovery(localFirst.state?.lanSyncDiscovery)
  )

  let activeSyncTab = localFirst.state?.role === 'customer' ? 'rider' : 'workshop'
  let pendingClearWorkshop = false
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
  let lanDiscoveryStatus = ''
  let syncMoreOpen = false
  let destroyed = false
  let lastRenderedHtml = null
  let feedbackEpoch = 0

  const bgRenderGuard = createBackgroundRenderGuard(wrapper, () => {
    if (!destroyed) render({ onlyIfChanged: true })
  })

  const getSyncChannel = (scope = activeSyncTab) =>
    typeof localFirst.SyncManager?.getChannel === 'function'
      ? localFirst.SyncManager.getChannel(scope)
      : localFirst.SyncManager
  const getFsChannel = (scope = activeSyncTab) =>
    typeof localFirst.SyncTargets?.Firestore?.getChannel === 'function'
      ? localFirst.SyncTargets.Firestore.getChannel(scope)
      : localFirst.SyncTargets.Firestore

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
    discoverLanServer,
    bgRenderGuard,
    getSyncChannel,
    getFsChannel
  }
  Object.defineProperties(ctx, {
    activeSyncTab: { get: () => activeSyncTab, set: (value) => { activeSyncTab = value === 'rider' ? 'rider' : 'workshop' } },
    pendingClearWorkshop: { get: () => pendingClearWorkshop, set: (value) => { pendingClearWorkshop = Boolean(value) } },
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
    lanDiscoveryStatus: { get: () => lanDiscoveryStatus, set: (value) => { lanDiscoveryStatus = value } },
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
    const fsChan = getFsChannel()
    const syncChan = getSyncChannel()
    const hasFs =
      typeof fsChan?.getWorkshopDeviceStatus === 'function' &&
      (syncChan?.isTargetEnabled?.('firestore') || Boolean(fsChan.getExistingSyncCode()))
    if (hasFs) {
      tasks.push(fsChan.getWorkshopDeviceStatus().catch(() => empty))
    }
    const hasLan =
      activeSyncTab === 'workshop' &&
      typeof localFirst.SyncTargets?.LocalLAN?.getDeviceStatus === 'function' &&
      syncChan?.isTargetEnabled?.('localLan') &&
      Boolean(localFirst.SyncTargets.LocalLAN.getServerUrl())
    if (hasLan) {
      tasks.push(localFirst.SyncTargets.LocalLAN.getDeviceStatus().catch(() => empty))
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
          if (res.scope === 'rider' || res.scope === 'workshop') {
            activeSyncTab = res.scope
          }
          updateAppUser()
          const syncedRole = localFirst.state.role || res.pairedRole || (activeSyncTab === 'rider' ? 'customer' : 'shop')
          const syncedName =
            localFirst.state.profile?.displayName || res.pairedDisplayName || ''
          const details =
            activeSyncTab === 'rider'
              ? [
                  `Bikes: ${(localFirst.riderState?.bikes || []).length}`,
                  `Jobs: ${(localFirst.riderState?.jobs || []).length}`,
                  `Places: ${(localFirst.riderState?.savedPlaces || []).length}`
                ].join(' • ')
              : [
                  localFirst.workshopState?.profile?.shopName
                    ? `Shop: ${localFirst.workshopState.profile.shopName}`
                    : '',
                  localFirst.workshopState?.profile?.openingHours
                    ? `Hours: ${localFirst.workshopState.profile.openingHours}`
                    : '',
                  `Parts: ${(localFirst.workshopState?.parts || []).length}`
                ]
                  .filter(Boolean)
                  .join(' • ')
          pairedSummary = {
            code: res.code,
            scope: activeSyncTab,
            hadLocalRole: Boolean(res.hadLocalRole),
            editingIdentity: false,
            selectedRole: syncedRole,
            draftName: syncedName
          }
          setFeedback(
            `Device connected. ${activeSyncTab === 'rider' ? 'Rider Sync' : 'Workshop Sync'} is ready (Channel ${res.code})${details ? ` — ${details}` : ''}.`,
            'success'
          )
          render()
          if (activeSyncTab === 'workshop' && getSyncChannel('workshop').isTargetEnabled('localLan')) {
            discoverLanServer({
              preferredUrl: localFirst.SyncTargets.LocalLAN.getServerUrl()
            }).catch(() => {})
          }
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
      if (detail.type === 'multi_device_sync' && localFirst.SyncManager.isTargetEnabled('localLan')) {
        const nextDiscoverySignature = JSON.stringify(
          normalizeLanSyncDiscovery(localFirst.state?.lanSyncDiscovery)
        )
        if (nextDiscoverySignature !== lanDiscoverySignature) {
          lanDiscoverySignature = nextDiscoverySignature
          discoverLanServer({
            preferredUrl: localFirst.SyncTargets.LocalLAN.getServerUrl()
          }).catch(() => {})
        }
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

  function isFirestoreShareMode(scope = activeSyncTab) {
    if (typeof localStorage === 'undefined') return false
    if (scope === 'rider') {
      return localStorage.getItem(STORAGE_KEYS.RIDER_SYNC_SHARE_MODE) === 'true'
    }
    return (
      localStorage.getItem(STORAGE_KEYS.SYNC_SHARE_MODE) ||
      localStorage.getItem(LEGACY_STORAGE_KEYS.SYNC_SHARE_MODE)
    ) === 'true'
  }

  function discoverLanServer({ preferredUrl = '', enableAfterDiscovery = false } = {}) {
    lanDiscoveryStatus = 'Looking for the workshop LAN sync node…'
    bgRenderGuard.schedule()
    return localFirst.SyncTargets.LocalLAN.discoverServer(preferredUrl ? [preferredUrl] : [])
      .then((result) => {
        if (!result) {
          throw new Error(
            'No LAN sync node was found. Check that the node is running on this Wi-Fi, or enter its URL manually.'
          )
        }
        if (destroyed) return result

        const nextDiscovery = normalizeLanSyncDiscovery(result.discovery)
        const previousDiscovery = normalizeLanSyncDiscovery(localFirst.state?.lanSyncDiscovery)
        const discoveryChanged =
          nextDiscovery.port !== previousDiscovery.port ||
          nextDiscovery.protocol !== previousDiscovery.protocol ||
          nextDiscovery.serverUrl !== previousDiscovery.serverUrl ||
          JSON.stringify(nextDiscovery.addresses) !== JSON.stringify(previousDiscovery.addresses)
        localFirst.state.lanSyncDiscovery = discoveryChanged
          ? nextDiscovery
          : previousDiscovery
        lanDiscoverySignature = JSON.stringify(localFirst.state.lanSyncDiscovery)
        if (
          result.serverUrl &&
          result.serverUrl !== localFirst.SyncTargets.LocalLAN.getServerUrl()
        ) {
          localFirst.SyncTargets.LocalLAN.setServerUrl(result.serverUrl)
        }
        if (enableAfterDiscovery && !localFirst.SyncManager.isTargetEnabled('localLan')) {
          localFirst.SyncManager.toggleTarget('localLan', true, { skipAutoSync: true })
        }
        if (localFirst.SyncManager.isTargetEnabled('localLan')) {
          localFirst.SyncTargets.LocalLAN.startLiveSync()
        }
        if (discoveryChanged) localFirst.saveState()
        lanDiscoveryStatus = `LAN node found at ${result.serverUrl}.`
        bgRenderGuard.schedule()
        if (enableAfterDiscovery && localFirst.SyncManager.settings.passphrase) {
          return localFirst.SyncManager.pullAndMergeAll({
            detectConflicts: true,
            throwOnTargetError: true
          }).then(() => result)
        }
        return result
      })
      .catch((err) => {
        lanDiscoveryStatus = err.message || 'LAN sync node discovery failed.'
        bgRenderGuard.schedule()
        throw err
      })
  }

  function render({ resetSyncCodeInput = false, onlyIfChanged = false } = {}) {
    bgRenderGuard.clearPending()
    const existingMoreDetails = wrapper.querySelector('[data-testid="sync-more-details"]')
    if (existingMoreDetails) {
      syncMoreOpen = Boolean(existingMoreDetails.open)
    }
    const existingBackupPass = wrapper.querySelector('#backup-passphrase')?.value || ''
    const existingRevokeCode = wrapper.querySelector('#input-revoke-recovery-code')?.value || ''
    const existingUnlockCode = wrapper.querySelector('#input-unlock-owner-key-code')?.value || ''
    const syncChan = getSyncChannel(activeSyncTab)
    const fsChan = getFsChannel(activeSyncTab)
    const workshopFsEnabled = getSyncChannel('workshop').isTargetEnabled('firestore') || getSyncChannel('workshop').isTargetEnabled('localLan')
    const riderFsEnabled = getSyncChannel('rider').isTargetEnabled('firestore')
    const syncCode = fsChan.getSyncCode()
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
    const firestoreEnabled = syncChan.isTargetEnabled('firestore')
    const lanEnabled = activeSyncTab === 'workshop' && syncChan.isTargetEnabled('localLan')
    const hasConfiguredWorkshop = Boolean(localFirst.hasConfiguredWorkshop?.())
    const existingLanUrlInput = wrapper.querySelector('#input-lan-sync-url')?.value || ''
    const lanUrl = existingLanUrlInput || localFirst.SyncTargets.LocalLAN?.getServerUrl() || ''
    const savedPassphrase = syncChan.settings.passphrase || ''
    const existingPassInput = wrapper.querySelector('#input-sync-passphrase')?.value || ''
    const displayedPassphrase = resetSyncCodeInput ? savedPassphrase : savedPassphrase || existingPassInput
    const hasPassphrase = Boolean(savedPassphrase.trim())
    const isShareMode = isFirestoreShareMode(activeSyncTab)
    const pairingUrl = hasPassphrase
      ? syncChan.getDevicePairingLink(syncCode, savedPassphrase)
      : ''
    const qrSvgHtml =
      isShareMode && pairingUrl
        ? generateQRCodeSVG(pairingUrl, 260, { fgColor: '#000000', bgColor: '#ffffff' })
        : ''

    const nextHtml = renderSyncPageHtml({
      activeSyncTab, cachedIdbPublicShops, deviceStatus, displayedPassphrase,
      displayedSyncCode, feedbackMsg, feedbackType, firestoreEnabled,
      hasConfiguredWorkshop, hasPassphrase, isShareMode, lanDiscoveryStatus, lanEnabled, lanUrl,
      oneTimeRecoveryCode, pairedSummary, pairingInProgress, pairingUrl, pendingClearWorkshop,
      pendingImportBackup, pendingRevokeTarget, publicKeyStr, qrSvgHtml, revokeInProgress,
      riderFsEnabled, showMasterPassphrase, storageStatus, syncCode, syncMoreOpen, workshopFsEnabled
    })
    if (onlyIfChanged && nextHtml === lastRenderedHtml) return false
    lastRenderedHtml = nextHtml
    wrapper.innerHTML = nextHtml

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
    const moreDetails = wrapper.querySelector('[data-testid="sync-more-details"]')
    moreDetails?.addEventListener('toggle', () => {
      syncMoreOpen = moreDetails.open
    })

    wrapper.querySelectorAll('[data-sync-tab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextTab = btn.getAttribute('data-sync-tab') === 'rider' ? 'rider' : 'workshop'
        if (nextTab === activeSyncTab) return
        activeSyncTab = nextTab
        pendingClearWorkshop = false
        pendingRevokeTarget = null
        oneTimeRecoveryCode = ''
        deviceStatus = null
        loadDeviceStatus()
        render({ resetSyncCodeInput: true })
      })
    })

    wrapper.querySelector('#btn-clear-workshop-data')?.addEventListener('click', () => {
      pendingClearWorkshop = true
      render()
    })

    wrapper.querySelector('#btn-cancel-clear-workshop')?.addEventListener('click', () => {
      pendingClearWorkshop = false
      render()
    })

    wrapper.querySelector('#btn-confirm-clear-workshop-data')?.addEventListener('click', () => {
      pendingClearWorkshop = false
      localFirst.clearWorkshopData({ disconnectSync: true })
      updateAppUser()
      setFeedback(
        'Workshop data cleared from this device. Your Rider data is untouched.',
        'success'
      )
      render({ resetSyncCodeInput: true })
    })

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
  if (localFirst.SyncManager.isTargetEnabled('localLan')) {
    discoverLanServer({ preferredUrl: localFirst.SyncTargets.LocalLAN.getServerUrl() })
      .catch(() => {})
  }
  return () => {
    destroyed = true
    unsubSyncChange()
    bgRenderGuard.destroy()
  }
}
