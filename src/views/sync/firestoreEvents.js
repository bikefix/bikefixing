import localFirst from '../../localFirst.js'
import {
  formatUserError,
  isNetworkOrOfflineError,
  isWrongPassphraseError
} from '../../core/errorMessages.js'
import { STORAGE_KEYS } from '../../core/constants.js'

export function bindFirestoreEvents(wrapper, ctx) {
    wrapper.querySelector('#btn-toggle-show-passphrase')?.addEventListener('click', () => {
      ctx.showMasterPassphrase = !ctx.showMasterPassphrase
      ctx.render()
    })

    wrapper.querySelector('#btn-gen-passphrase')?.addEventListener('click', () => {
      const generated = localFirst.generateRandomPassword(20)
      ctx.showMasterPassphrase = true
      localFirst.SyncManager.updatePassphrase(generated)
        .then(() => {
          ctx.setFeedback('Sync passphrase created and saved.', 'success')
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(
            formatUserError(err, {
              kind: 'channel',
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode()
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
      localFirst.SyncManager.updatePassphrase(val)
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
              syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode()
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
          localFirst.SyncManager.settings.passphrase
        if (!currentPass) {
          e.target.checked = false
          ctx.setFeedback('Enter and save a sync passphrase first.', 'error')
          ctx.render()
          return
        }
        const code = localFirst.SyncTargets.Firestore.getSyncCode()
        const ensurePass =
          currentPass !== localFirst.SyncManager.settings.passphrase
            ? localFirst.SyncManager.updatePassphrase(currentPass)
            : Promise.resolve()

        ctx.enablingFirestoreInFlight = true
        ensurePass
          .then(() =>
            localFirst.SyncTargets.Firestore.validateChannelAccess(code, currentPass)
              .catch((err) => {
                if (isNetworkOrOfflineError(err)) return true
                throw err
              })
              .then(() => {
                ctx.enablingFirestoreInFlight = false
                if (ctx.destroyed) return
                const latestCode = localFirst.SyncTargets.Firestore.getExistingSyncCode()
                if (latestCode && latestCode !== code) {
                  // User already saved a different sync code while channel validation was in flight
                  if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
                    localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
                  }
                  ctx.bgRenderGuard.schedule()
                  return
                }
                if (!localFirst.SyncManager.isTargetEnabled('firestore')) {
                  localFirst.SyncManager.toggleTarget('firestore', true)
                }
                ctx.setFeedback(
                  `Encrypted Multi-Device Cloud Sync enabled on channel ${code}!`,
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
        localFirst.SyncManager.toggleTarget('firestore', false)
        ctx.setFeedback('Multi-Device Cloud Sync disabled.', 'info')
        ctx.render()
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
        if (!hasFs && !hasLan && !ctx.enablingFirestoreInFlight && localFirst.hasRole()) {
          localFirst.SyncManager.toggleTarget('firestore', true)
        } else if (hasFs || hasLan) {
          localFirst.SyncManager.broadcastWrite().catch(() => {})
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
      const formatted = localFirst.SyncTargets.Firestore.setSyncCode(rawCode)
      const typedPass = wrapper.querySelector('#input-sync-passphrase')?.value.trim() || ''
      const currentPass = typedPass || localFirst.SyncManager.settings.passphrase
      if (!currentPass) {
        ctx.setFeedback(
          `Sync code set to ${formatted}. Save a sync passphrase to start syncing.`,
          'info'
        )
        ctx.render()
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
      const actionEpoch = ++ctx.feedbackEpoch
      localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true, throwOnTargetError: true })
        .then(() => {
          if (fsActive) {
            localFirst.SyncTargets.Firestore.startLiveSync()
          }
          if (lanActive && localFirst.SyncTargets.LocalLAN) {
            localFirst.SyncTargets.LocalLAN.startLiveSync()
          }
          ctx.updateAppUser()
          ctx.setFeedback(
            `Saved & synced with multi-device channel ${formatted}!`,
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
            localFirst.SyncTargets.Firestore.startLiveSync()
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
      ctx.setFeedback(`Generated new Sync Channel Code: ${newCode}`, 'success')
      ctx.render({ resetSyncCodeInput: true })
    })

    wrapper.querySelector('#btn-copy-firestore-code')?.addEventListener('click', () => {
      const code = localFirst.SyncTargets.Firestore.getSyncCode()
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(code).catch(() => {})
      }
      ctx.setFeedback(`Sync Channel Code (${code}) copied to clipboard!`, 'success')
      ctx.render()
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
      ctx.setFeedback('Multi-Device Pairing Link copied to clipboard!', 'success')
      ctx.render()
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
        ctx.setFeedback(
          `Saved per-device conflict preference: ${labels[nextStrategy] || nextStrategy} (only applies to this device).`,
          'success'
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
