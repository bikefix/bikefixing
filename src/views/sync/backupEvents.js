import localFirst from '../../localFirst.js'
import { formatUserError } from '../../core/errorMessages.js'
import { parseBackupFile, serializeBackupToJsonl } from '../../core/backupCodec.js'
import { triggerFileDownload } from '../viewUtils.js'

export function bindBackupEvents(wrapper, ctx) {
    wrapper.querySelector('#btn-trigger-sync')?.addEventListener('click', () => {
      const currentPass = localFirst.SyncManager.settings.passphrase
      if (!currentPass) {
        ctx.setFeedback(
          'Enter and save a sync passphrase before syncing.',
          'error'
        )
        ctx.render()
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
          ctx.updateAppUser()
          ctx.setFeedback(
            res?.conflicts
              ? `Pages and parts merged on channel ${syncCode}. Please choose your preferred Shop Name / Opening Hours below.`
              : `Multi-device sync complete on channel ${syncCode}!`,
            res?.conflicts ? 'info' : 'success'
          )
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(
            formatUserError(err, {
              kind: lanOnly ? 'lan' : 'channel',
              syncCode,
              lanUrl: localFirst.SyncTargets.LocalLAN?.getServerUrl() || ''
            }),
            'error'
          )
          ctx.render()
        })
    })

    const exportCacheBackup = (shopId = null) => {
      const payload = localFirst.exportCachedShopsAsBackupPayload(shopId, ctx.cachedIdbPublicShops)
      if (!payload) {
        ctx.setFeedback('No cached bike shop data available to download.', 'error')
        ctx.render()
        return
      }
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const exportPromise = serializeBackupToJsonl(payload, { passphrase: pwd, includeRS: true })
      const slug = shopId
        ? String(shopId)
            .replace(/^shop_/, '')
            .replace(/[^a-z0-9_-]+/gi, '_')
        : 'all'
      const filename = `bikefix_cache_${slug}_${localFirst.getTodayKey()}.jsonl`
      exportPromise
        .then((contentStr) => {
          triggerFileDownload(contentStr, filename)
          const label = shopId ? payload.profile?.shopName || shopId : 'all cached bike shops'
          ctx.setFeedback(
            `Downloaded backup for ${label} (${payload.parts.length} menu item(s), ${payload.shopPages.length} page(s)).`,
            'success'
          )
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(`Backup export failed: ${formatUserError(err)}`, 'error')
          ctx.render()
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
        .clearAllCachedShops(ctx.app?.SimpleIDB || null)
        .then((res) => {
          ctx.cachedIdbPublicShops =
            localFirst.isWorkshopStaffRole()
              ? ctx.cachedIdbPublicShops.filter((b) => b && b.shopId === localFirst.getActiveShopId())
              : []
          ctx.setFeedback(
            `Cleared ${res.removedShopsCount} cached bike shop(s) (${res.removedPartsCount} menu item(s), ${res.removedPagesCount} page(s)).`,
            'success'
          )
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(`Could not clear cached shops: ${formatUserError(err)}`, 'error')
          ctx.render()
        })
    })

    wrapper.querySelector('#btn-refresh-cached-shops')?.addEventListener('click', async () => {
      const shops = localFirst.getCachedShops(ctx.cachedIdbPublicShops)
      let refreshedCount = 0
      for (const s of shops) {
        try {
          const r = await localFirst.refreshCachedShop(s.shopId, ctx.app?.SimpleIDB || null)
          if (r.refreshed) refreshedCount += 1
        } catch {
          // continue refreshing remaining shops
        }
      }
      await ctx.loadIdbCachedShops()
      ctx.setFeedback(
        refreshedCount > 0
          ? `Refreshed ${refreshedCount} of ${shops.length} cached bike shop(s) from the cloud.`
          : 'Could not reach the cloud to refresh cached shops right now.',
        refreshedCount > 0 ? 'success' : 'error'
      )
      ctx.render()
    })

    wrapper.querySelectorAll('[data-action="select-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (localFirst.isWorkshopStaffRole()) return
        const shopId = btn.getAttribute('data-shop-id') || ''
        if (!shopId) return
        const cached = localFirst
          .getCachedShops(ctx.cachedIdbPublicShops)
          .find((s) => s.shopId === shopId)
        if (!cached) return
        if (cached._bundle && cached._bundle.signature) {
          localFirst
            .applyPublicShopBundleForCustomer(cached._bundle)
            .then((ok) => {
              ctx.setFeedback(
                ok
                  ? `Selected "${cached.shopName}" from cached shops.`
                  : `Could not verify cached bundle for "${cached.shopName}" — signature check failed.`,
                ok ? 'success' : 'error'
              )
              ctx.render()
            })
            .catch((err) => {
              ctx.setFeedback(`Could not select "${cached.shopName}": ${formatUserError(err)}`, 'error')
              ctx.render()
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
          ctx.setFeedback(`Selected "${cached.shopName}" from cached shops.`, 'success')
          ctx.render()
        }
      })
    })

    wrapper.querySelectorAll('[data-action="refresh-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shopId = btn.getAttribute('data-shop-id') || ''
        if (!shopId) return
        localFirst
          .refreshCachedShop(shopId, ctx.app?.SimpleIDB || null)
          .then((res) =>
            ctx.loadIdbCachedShops().then(() => {
              ctx.setFeedback(
                res.refreshed
                  ? `Refreshed "${res.shopName}" (${res.partsCount} menu item(s), ${res.pagesCount} page(s)).`
                  : res.invalidSignature
                    ? `Rejected update for "${shopId}" because it could not be verified.`
                    : `Could not refresh "${shopId}" from the cloud right now.`,
                res.refreshed ? 'success' : 'error'
              )
              ctx.render()
            })
          )
          .catch((err) => {
            ctx.setFeedback(`Refresh error: ${formatUserError(err)}`, 'error')
            ctx.render()
          })
      })
    })

    wrapper.querySelectorAll('[data-action="remove-cached-shop"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const shopId = btn.getAttribute('data-shop-id') || ''
        if (!shopId) return
        localFirst
          .removeCachedShop(shopId, ctx.app?.SimpleIDB || null)
          .then((res) => {
            ctx.cachedIdbPublicShops = ctx.cachedIdbPublicShops.filter((b) => b && b.shopId !== shopId)
            ctx.setFeedback(
              `Removed cached shop (${res.removedPartsCount} menu item(s), ${res.removedPagesCount} page(s) cleared).`,
              'info'
            )
            ctx.render()
          })
          .catch((err) => {
            ctx.setFeedback(`Remove error: ${formatUserError(err)}`, 'error')
            ctx.render()
          })
      })
    })

    wrapper.querySelector('#btn-request-persistent-storage')?.addEventListener('click', () => {
      localFirst
        .requestPersistentStorage()
        .then((st) => {
          ctx.storageStatus = st
          ctx.setFeedback(
            st.persisted
              ? 'Browser granted persistent storage — local workshop data is protected from automatic eviction.'
              : 'Browser kept best-effort storage (installing as a PWA or enabling Cloud/LAN Sync ensures durability).',
            st.persisted ? 'success' : 'info'
          )
          ctx.render()
        })
        .catch(() => {})
    })

    wrapper.querySelector('#btn-flush-offline-queues')?.addEventListener('click', () => {
      localFirst
        .flushOfflineQueues()
        .then((res) => {
          ctx.setFeedback(
            res.offline
              ? 'Still offline — queued updates will sync automatically once back online.'
              : `Synced ${res.chatFlushed} queued chat message(s) and ${res.jobsFlushed} shared job(s).`,
            res.offline ? 'info' : 'success'
          )
          ctx.render()
        })
        .catch(() => {})
    })

    wrapper.querySelector('#btn-export-backup')?.addEventListener('click', () => {
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const { lanSyncDiscovery, ...statePayload } = localFirst.getPayloadFromState()
      const basePayload = {
        ...statePayload,
        syncSettings: {
          syncCode: localFirst.SyncTargets.Firestore.getExistingSyncCode() || '',
          enabledTargets: Array.isArray(localFirst.SyncManager.settings.enabledTargets)
            ? [...localFirst.SyncManager.settings.enabledTargets]
            : [],
          lanServerUrl: localFirst.SyncTargets.LocalLAN?.getServerUrl() || '',
          lanSyncDiscovery,
          shareMode: ctx.isFirestoreShareMode()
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
          ).then((enriched) => serializeBackupToJsonl(enriched, { passphrase: pwd, includeRS: true }))
        : serializeBackupToJsonl(basePayload, { passphrase: '', includeRS: true })

      exportPromise
        .then((contentStr) => {
          triggerFileDownload(contentStr, `bikefix_backup_${localFirst.getTodayKey()}.jsonl`)
          ctx.setFeedback(
            pwd
              ? 'Passphrase-protected backup exported.'
              : 'Backup exported without a passphrase. Shop publishing access is not included.',
            'success'
          )
          ctx.render()
        })
        .catch((err) => {
          ctx.setFeedback(`Backup export failed: ${formatUserError(err)}`, 'error')
          ctx.render()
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
        ctx.pendingImportBackup = null
        ctx.setFeedback(`Could not read "${fileName}". Please try selecting the file again.`, 'error')
        ctx.render()
      }
      reader.onload = (ev) => {
        try {
          e.target.value = ''
        } catch {
          // ignore
        }
        const rawText = String(ev.target?.result || '')
        if (!rawText.trim()) {
          ctx.pendingImportBackup = null
          ctx.setFeedback(`"${fileName}" is empty — nothing to import.`, 'error')
          ctx.render()
          return
        }
        parseBackupFile(rawText, pwd)
          .then(({ payload: imported, stats }) => {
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
            ctx.pendingImportBackup = {
              fileName,
              payload: imported,
              summary,
              stats,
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
            const recoveryNotes = []
            if (stats?.rsRepairedBytes > 0) {
              recoveryNotes.push(
                `repaired ${stats.rsRepairedBytes} corrupted byte(s) via error correction`
              )
            }
            if (stats?.truncated || stats?.skippedLines > 0) {
              recoveryNotes.push(
                `recovered ${stats.recoveredCount} record(s)` +
                  (stats.skippedLines > 0
                    ? `; skipped ${stats.skippedLines} incomplete/damaged line(s)`
                    : ' (file ended early)')
              )
            }
            ctx.setFeedback(
              recoveryNotes.length > 0
                ? `Loaded "${ctx.pendingImportBackup.fileName}" (${recoveryNotes.join(' · ')}). Select which data to import below.`
                : `Loaded "${ctx.pendingImportBackup.fileName}". Select which data to import below.`,
              'info'
            )
            ctx.render()
          })
          .catch((err) => {
            ctx.pendingImportBackup = null
            ctx.setFeedback(formatUserError(err, { kind: 'backup', fileName }), 'error')
            ctx.render()
          })
      }
      reader.readAsText(file)
    })

    wrapper.querySelectorAll('[data-import-section]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        if (!ctx.pendingImportBackup) return
        const key = chk.getAttribute('data-import-section')
        if (!key) return
        ctx.pendingImportBackup.selection[key] = Boolean(e.target.checked)
        ctx.render()
      })
    })

    wrapper.querySelector('#btn-import-select-all')?.addEventListener('click', () => {
      if (!ctx.pendingImportBackup) return
      const s = ctx.pendingImportBackup.summary
      ctx.pendingImportBackup.selection = {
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
      ctx.render()
    })

    wrapper.querySelector('#btn-import-select-none')?.addEventListener('click', () => {
      if (!ctx.pendingImportBackup) return
      ctx.pendingImportBackup.selection = {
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
      ctx.render()
    })

    wrapper.querySelector('#btn-cancel-import-backup')?.addEventListener('click', () => {
      ctx.pendingImportBackup = null
      ctx.setFeedback('Import cancelled.', 'info')
      ctx.render()
    })

    wrapper.querySelector('#btn-confirm-import-backup')?.addEventListener('click', () => {
      if (!ctx.pendingImportBackup) return
      const sel = ctx.pendingImportBackup.selection
      const anySelected = Object.values(sel).some(Boolean)
      if (!anySelected) {
        ctx.setFeedback('Please select at least one section to import.', 'error')
        ctx.render()
        return
      }
      try {
        const res = localFirst.importBackupPayload(ctx.pendingImportBackup.payload, sel)
        ctx.pendingImportBackup = null
        ctx.updateAppUser()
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
        ctx.setFeedback(
          res.adoptedFromCache
            ? `Imported cached shop data (${importedSummary}) as your own!`
            : `Imported selected backup data (${importedSummary})!`,
          'success'
        )
        if (res.signingKeyQueued && res.signingKeyPromise) {
          res.signingKeyPromise.then((restored) => {
            if (restored && !ctx.destroyed) {
              ctx.publicKeyStr = localFirst.CLIENT_ID || ctx.publicKeyStr
              ctx.updateAppUser()
              ctx.render()
            }
          })
        }
        ctx.render()
      } catch (err) {
        ctx.setFeedback(formatUserError(err, { kind: 'backup' }), 'error')
        ctx.render()
      }
    })
}
