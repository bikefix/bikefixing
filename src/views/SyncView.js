import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { bindProfileConflictEvents } from '../conflictPrompt.js'
import {
  formatUserError,
  isNetworkOrOfflineError,
  isWrongPassphraseError
} from '../core/errorMessages.js'
import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from '../core/constants.js'
import {
  roleLabelFor,
  syncAppUser,
  checkURLHashForDeviceSync,
  triggerFileDownload,
  createBackgroundRenderGuard
} from './viewUtils.js'
import { renderSyncPageHtml } from './sync/syncPageHtml.js'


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
