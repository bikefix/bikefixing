import localFirst from '../../localFirst.js'
import {
  formatUserError,
  isNetworkOrOfflineError,
  isWrongPassphraseError
} from '../../core/errorMessages.js'
import { STORAGE_KEYS } from '../../core/constants.js'

export function bindFirestoreEvents(wrapper, ctx) {
    const syncChan = () => (typeof ctx.getSyncChannel === 'function' ? ctx.getSyncChannel() : localFirst.SyncManager)
    const fsChan = () => (typeof ctx.getFsChannel === 'function' ? ctx.getFsChannel() : localFirst.SyncTargets.Firestore)
    const isRiderTab = () => ctx.activeSyncTab === 'rider'

    wrapper.querySelector('#btn-toggle-show-passphrase')?.addEventListener('click', () => {
      ctx.showMasterPassphrase = !ctx.showMasterPassphrase
      ctx.render()
    })

    wrapper.querySelector('#btn-gen-passphrase')?.addEventListener('click', () => {
      const generated = localFirst.generateRandomPassword(20)
      ctx.showMasterPassphrase = true
      syncChan().updatePassphrase(generated)
        .then(() => {
          ctx.setFeedback('Sync passphrase created and saved.', 'success')
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(
            formatUserError(err, {
              kind: 'channel',
              syncCode: fsChan().getExistingSyncCode()
            }),
            'error'
          )
          ctx.render()
        })
    })

    wrapper.querySelector('#btn-save-passphrase')?.addEventListener('click', () => {
      const val = wrapper.querySelector('#input-sync-passphrase')?.value.trim() || ''
      if (!val) {
        ctx.setFeedback('Enter a sync passphrase first.', 'error')
        ctx.render()
        return
      }
      syncChan().updatePassphrase(val)
        .then(() => {
          ctx.setFeedback(
            'Sync passphrase saved.',
            'success'
          )
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(
            formatUserError(err, {
              kind: 'channel',
              syncCode: fsChan().getExistingSyncCode()
            }),
            'error'
          )
          ctx.render()
        })
    })

    wrapper.querySelector('#chk-sync-firestore')?.addEventListener('change', (e) => {
      const wantEnable = Boolean(e.target.checked)
      if (wantEnable) {
        const currentPass =
          wrapper.querySelector('#input-sync-passphrase')?.value.trim() ||
          syncChan().settings.passphrase
        if (!currentPass) {
          e.target.checked = false
          ctx.setFeedback('Enter and save a sync passphrase first.', 'error')
          ctx.render()
          return
        }
        const code = fsChan().getSyncCode()
        const ensurePass =
          currentPass !== syncChan().settings.passphrase
            ? syncChan().updatePassphrase(currentPass)
            : Promise.resolve()

        ctx.enablingFirestoreInFlight = true
        ensurePass
          .then(() =>
            fsChan().validateChannelAccess(code, currentPass)
              .catch((err) => {
                if (isNetworkOrOfflineError(err)) return true
                throw err
              })
              .then(() => {
                ctx.enablingFirestoreInFlight = false
                if (ctx.destroyed) return
                const latestCode = fsChan().getExistingSyncCode()
                if (latestCode && latestCode !== code) {
                  if (!syncChan().isTargetEnabled('firestore')) {
                    syncChan().toggleTarget('firestore', true, { skipAutoSync: true })
                  }
                  ctx.bgRenderGuard.schedule()
                  return
                }
                if (!syncChan().isTargetEnabled('firestore')) {
                  syncChan().toggleTarget('firestore', true)
                }
                ctx.setFeedback(
                  `Encrypted ${isRiderTab() ? 'Rider' : 'Workshop'} Cloud Sync enabled on channel ${code}!`,
                  'success'
                )
                ctx.bgRenderGuard.schedule()
              })
          )
          .catch((err) => {
            ctx.enablingFirestoreInFlight = false
            if (ctx.destroyed) return
            e.target.checked = false
            ctx.setFeedback(formatUserError(err, { kind: 'channel', syncCode: code }), 'error')
            ctx.render()
          })
      } else {
        syncChan().toggleTarget('firestore', false)
        ctx.setFeedback(`${isRiderTab() ? 'Rider' : 'Workshop'} Cloud Sync disabled.`, 'info')
        ctx.render()
      }
    })

    wrapper.querySelector('#chk-firestore-share-mode')?.addEventListener('change', (e) => {
      const checked = Boolean(e.target.checked)
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(
            isRiderTab() ? STORAGE_KEYS.RIDER_SYNC_SHARE_MODE : STORAGE_KEYS.SYNC_SHARE_MODE,
            checked ? 'true' : 'false'
          )
        } catch {
          // ignore
        }
      }
      if (checked && syncChan().settings.passphrase) {
        const hasFs = syncChan().isTargetEnabled('firestore')
        const hasLan = !isRiderTab() && syncChan().isTargetEnabled('localLan')
        if (!hasFs && !hasLan && !ctx.enablingFirestoreInFlight && localFirst.hasRole()) {
          syncChan().toggleTarget('firestore', true)
        } else if (hasFs || hasLan) {
          syncChan().broadcastWrite().catch(() => {})
        }
      }
      ctx.render()
    })

    wrapper.querySelector('#btn-save-firestore-code')?.addEventListener('click', () => {
      const rawCode = wrapper.querySelector('#input-firestore-sync-code')?.value.trim() || ''
      if (!rawCode) {
        ctx.setFeedback('Please enter or paste a Sync Channel Code first.', 'error')
        ctx.render()
        return
      }
      const formatted = fsChan().setSyncCode(rawCode)
      const typedPass = wrapper.querySelector('#input-sync-passphrase')?.value.trim() || ''
      const currentPass = typedPass || syncChan().settings.passphrase
      if (!currentPass) {
        ctx.setFeedback(
          `Sync code set to ${formatted}. Save a sync passphrase to start syncing.`,
          'info'
        )
        ctx.render()
        return
      }
      if (currentPass !== syncChan().settings.passphrase) {
        syncChan().settings.passphrase = currentPass
        syncChan().saveSyncSettings()
        if (localFirst.E2EE && localFirst.E2EE._keyCache) {
          localFirst.E2EE._keyCache.clear()
        }
      }
      const hasFsBefore = syncChan().isTargetEnabled('firestore')
      const hasLanBefore = !isRiderTab() && syncChan().isTargetEnabled('localLan')
      if (!hasFsBefore && !hasLanBefore) {
        syncChan().toggleTarget('firestore', true, { skipAutoSync: true })
      }
      const fsActive = syncChan().isTargetEnabled('firestore')
      const lanActive = !isRiderTab() && syncChan().isTargetEnabled('localLan')
      const actionEpoch = ++ctx.feedbackEpoch
      syncChan().pullAndMergeAll({ detectConflicts: !isRiderTab(), throwOnTargetError: true })
        .then(() => {
          if (fsActive) {
            fsChan().startLiveSync()
          }
          if (lanActive && localFirst.SyncTargets.LocalLAN) {
            localFirst.SyncTargets.LocalLAN.startLiveSync()
          }
          ctx.updateAppUser()
          ctx.setFeedback(
            `Saved & synced with ${isRiderTab() ? 'Rider' : 'Workshop'} channel ${formatted}!`,
            'success',
            actionEpoch
          )
          ctx.render({ resetSyncCodeInput: true })
        })
        .catch((err) => {
          if (isWrongPassphraseError(err)) {
            ctx.setFeedback(
              formatUserError(err, { kind: 'channel', syncCode: formatted }),
              'error',
              actionEpoch
            )
            ctx.render()
            return
          }
          if (fsActive) {
            fsChan().startLiveSync()
          }
          if (lanActive && localFirst.SyncTargets.LocalLAN) {
            localFirst.SyncTargets.LocalLAN.startLiveSync()
          }
          if (isNetworkOrOfflineError(err)) {
            ctx.setFeedback(
              `Sync Code saved (${formatted}), but could not reach ${fsActive ? 'Cloud Sync' : 'Local LAN Sync'} right now — check your connection. Your local data is safe and will sync once reachable.`,
              'error',
              actionEpoch
            )
          } else {
            ctx.setFeedback(
              formatUserError(err, { kind: fsActive ? 'channel' : 'lan', syncCode: formatted }),
              'error',
              actionEpoch
            )
          }
          ctx.render()
        })
    })

    wrapper.querySelector('#btn-gen-firestore-code')?.addEventListener('click', () => {
      const newCode = fsChan().generateNewSyncCode()
      if (syncChan().settings.passphrase) {
        const hasFs = syncChan().isTargetEnabled('firestore')
        const hasLan = !isRiderTab() && syncChan().isTargetEnabled('localLan')
        if (!hasFs && !hasLan) {
          syncChan().toggleTarget('firestore', true)
        }
        if (syncChan().isTargetEnabled('firestore')) {
          syncChan().postToFirestoreIfReady()
        } else if (hasLan) {
          localFirst.SyncTargets.LocalLAN?.startLiveSync?.()
          syncChan().broadcastWrite(null, { force: true }).catch(() => {})
        }
      }
      ctx.setFeedback(`Generated new Sync Channel Code: ${newCode}`, 'success')
      ctx.render({ resetSyncCodeInput: true })
    })

    wrapper.querySelector('#btn-copy-firestore-code')?.addEventListener('click', () => {
      const code = fsChan().getSyncCode()
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).catch(() => {})
      }
      ctx.setFeedback(`Sync Channel Code (${code}) copied to clipboard!`, 'success')
      ctx.render()
    })

    wrapper.querySelector('#btn-copy-sync-link')?.addEventListener('click', () => {
      if (syncChan().settings.passphrase) {
        const hasFs = syncChan().isTargetEnabled('firestore')
        const hasLan = !isRiderTab() && syncChan().isTargetEnabled('localLan')
        if (!hasFs && !hasLan && localFirst.hasRole()) {
          syncChan().toggleTarget('firestore', true)
        } else if (hasFs || hasLan) {
          syncChan().broadcastWrite().catch(() => {})
        }
      }
      const link = syncChan().getDevicePairingLink()
      if (link && navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(link).catch(() => {})
      }
      ctx.setFeedback('Multi-Device Pairing Link copied to clipboard!', 'success')
      ctx.render()
    })

    wrapper.querySelector('#btn-copy-workshop-link')?.addEventListener('click', () => {
      const wsSyncChan =
        typeof ctx.getSyncChannel === 'function'
          ? ctx.getSyncChannel('workshop')
          : localFirst.SyncManager
      const wsFsChan =
        typeof ctx.getFsChannel === 'function'
          ? ctx.getFsChannel('workshop')
          : localFirst.SyncTargets.Firestore
      const copyWorkshopPairingLink = (chan) => {
        const hasFs = chan.isTargetEnabled('firestore')
        const hasLan = chan.isTargetEnabled('localLan')
        if (!hasFs && !hasLan && localFirst.hasRole()) {
          chan.toggleTarget('firestore', true)
        } else if (hasFs || hasLan) {
          chan.broadcastWrite().catch(() => {})
        }
        const link = chan.getDevicePairingLink()
        if (link && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(link).catch(() => {})
        }
        ctx.setFeedback('Workshop pairing link copied to clipboard!', 'success')
        ctx.render()
      }
      const savedPass = String(wsSyncChan.settings?.passphrase || '').trim()
      const typedPass = !isRiderTab()
        ? (wrapper.querySelector('#input-sync-passphrase')?.value.trim() || '')
        : ''
      if (savedPass && (!typedPass || typedPass === savedPass)) {
        copyWorkshopPairingLink(wsSyncChan)
        return
      }
      const nextPass = typedPass || localFirst.generateRandomPassword(20)
      wsSyncChan
        .updatePassphrase(nextPass)
        .then(() => copyWorkshopPairingLink(wsSyncChan))
        .catch((err) => {
          ctx.setFeedback(
            formatUserError(err, {
              kind: 'channel',
              syncCode: wsFsChan.getExistingSyncCode()
            }),
            'error'
          )
          ctx.render()
        })
    })

    wrapper.querySelector('#toggle-lan-sync')?.addEventListener('change', (e) => {
      const enabled = Boolean(e.target.checked)
      const urlVal = wrapper.querySelector('#input-lan-sync-url')?.value.trim() || ''
      if (!enabled) {
        localFirst.SyncManager.toggleTarget('localLan', false)
        ctx.setFeedback('Local Wi-Fi LAN Sync disabled.', 'info')
        ctx.render()
        return
      }
      const connect = urlVal
        ? localFirst.SyncTargets.LocalLAN.testConnection(urlVal).then(() =>
            ctx.discoverLanServer({ preferredUrl: urlVal, enableAfterDiscovery: true })
          )
        : ctx.discoverLanServer({ enableAfterDiscovery: true })
      connect
        .then(() => {
          if (ctx.destroyed) return
          ctx.setFeedback('Local Wi-Fi LAN Sync enabled and connected.', 'success')
          ctx.render()
        })
        .catch((err) => {
          if (ctx.destroyed) return
          e.target.checked = false
          ctx.setFeedback(
            formatUserError(err, {
              kind: 'lan',
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode(),
              lanUrl: urlVal
            }),
            'error'
          )
          ctx.render()
        })
    })

    wrapper.querySelector('#btn-save-lan-sync')?.addEventListener('click', () => {
      const urlVal = wrapper.querySelector('#input-lan-sync-url')?.value.trim() || ''
      if (!urlVal) {
        ctx.setFeedback(
          'Please enter your Local LAN Sync Server URL (e.g. http://192.168.1.50:8787).',
          'error'
        )
        ctx.render()
        return
      }
      const lanActionEpoch = ++ctx.feedbackEpoch
      localFirst.SyncTargets.LocalLAN.testConnection(urlVal)
        .then(() =>
          ctx.discoverLanServer({
            preferredUrl: urlVal,
            enableAfterDiscovery: true
          })
        )
        .then(() => {
          ctx.setFeedback(
            `Connected to Local LAN Sync Server (${urlVal})!`,
            'success',
            lanActionEpoch
          )
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(
            formatUserError(err, {
              kind: 'lan',
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode(),
              lanUrl: urlVal
            }),
            'error',
            lanActionEpoch
          )
          ctx.render()
        })
    })

    wrapper.querySelector('#btn-discover-lan-sync')?.addEventListener('click', () => {
      ctx.discoverLanServer()
        .then((result) => {
          ctx.setFeedback(`Found Local LAN Sync Server (${result.serverUrl}).`, 'success')
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(
            formatUserError(err, {
              kind: 'lan',
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode()
            }),
            'error'
          )
          ctx.render()
        })
    })

}
