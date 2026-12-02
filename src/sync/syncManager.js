import { STORAGE_KEYS } from '../core/constants.js'
import { ROLES, isBlankOrGenericDisplayName, normalizeRoleNames } from '../core/geoPricing.js'

export function createSyncManager(core) {
  let initialEnabledTargets = []
  let initialPassphrase = ''
  try {
    if (typeof localStorage !== 'undefined') {
      initialEnabledTargets = JSON.parse(localStorage.getItem(STORAGE_KEYS.SYNC_TARGETS) || '[]')
      initialPassphrase = localStorage.getItem(STORAGE_KEYS.SYNC_PASSPHRASE) || ''
    }
  } catch (e) {
    initialEnabledTargets = []
    initialPassphrase = ''
  }

  return {
    settings: {
      enabledTargets: Array.isArray(initialEnabledTargets) ? initialEnabledTargets : [],
      passphrase: initialPassphrase
    },
    writeDebounceTimer: null,

    saveSyncSettings() {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(
            STORAGE_KEYS.SYNC_TARGETS,
            JSON.stringify(this.settings.enabledTargets)
          )
          localStorage.setItem(STORAGE_KEYS.SYNC_PASSPHRASE, this.settings.passphrase || '')
        } catch (e) {
          // ignore
        }
      }
    },

    isTargetEnabled(targetName) {
      return Array.isArray(this.settings.enabledTargets)
        ? this.settings.enabledTargets.includes(targetName)
        : false
    },

    getConflictStrategy() {
      if (typeof localStorage !== 'undefined') {
        try {
          const raw = (localStorage.getItem(STORAGE_KEYS.CONFLICT_STRATEGY) || '').trim()
          if (raw === 'local' || raw === 'cloud' || raw === 'ask') {
            return raw
          }
        } catch {
          // ignore
        }
      }
      return 'local'
    },

    setConflictStrategy(strategy) {
      const normalized =
        strategy === 'cloud' || strategy === 'ask' || strategy === 'local' ? strategy : 'local'
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.CONFLICT_STRATEGY, normalized)
        } catch {
          // ignore
        }
      }
      core.emitChange('sync_settings', { conflictStrategy: normalized })
      return normalized
    },

    getLastSyncMeta() {
      if (typeof localStorage === 'undefined') return { syncedAt: 0, syncedHash: '' }
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.LAST_SYNCED_AT)
        if (!raw) return { syncedAt: 0, syncedHash: '' }
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object') {
          return {
            syncedAt: Number(parsed.syncedAt || 0) || 0,
            syncedHash: String(parsed.syncedHash || '')
          }
        }
      } catch {
        // ignore
      }
      return { syncedAt: 0, syncedHash: '' }
    },

    markSyncedNow(payload = null) {
      if (typeof localStorage === 'undefined') return
      try {
        const target = payload || core.getPayloadFromState()
        const syncedHash = core.computeDataHash(target) || ''
        const syncedAt = Math.max(Date.now(), Number(target?.updatedAt || 0) || 0)
        localStorage.setItem(
          STORAGE_KEYS.LAST_SYNCED_AT,
          JSON.stringify({ syncedAt, syncedHash })
        )
      } catch {
        // ignore
      }
    },

    buildMergeOptions(localPayload) {
      const conflictStrategy = this.getConflictStrategy()
      const meta = this.getLastSyncMeta()
      const localHash = core.computeDataHash(localPayload) || ''
      const localDirty = !meta.syncedHash || localHash !== meta.syncedHash
      return {
        conflictStrategy,
        lastSyncedAt: meta.syncedAt,
        localDirty
      }
    },

    postToFirestoreIfReady() {
      const self = this
      const passphrase = self.settings.passphrase
      const existingCode = core.SyncTargets.Firestore.getExistingSyncCode()
      if (!passphrase || !existingCode) {
        return Promise.resolve()
      }
      const currentPayload = core.getPayloadFromState()
      const currentHash = core.computeDataHash(currentPayload)
      if (
        Array.isArray(core.state.remoteHashHistory) &&
        core.state.remoteHashHistory.includes(currentHash)
      ) {
        return Promise.resolve()
      }
      return core.E2EE.encrypt(currentPayload, passphrase)
        .then((encryptedData) => {
          if (!encryptedData || !encryptedData.startsWith('ENC:')) {
            return Promise.reject(
              new Error(
                'Zero-bypass encryption error: Outbound payload must be AES-256-GCM encrypted.'
              )
            )
          }
          return core.SyncTargets.Firestore.uploadBackup(encryptedData)
        })
        .catch((err) => {
          console.warn('Firestore direct post error:', err)
        })
    },

    toggleTarget(targetName, enable, options = {}) {
      const idx = this.settings.enabledTargets.indexOf(targetName)
      if (enable && idx === -1) {
        this.settings.enabledTargets.push(targetName)
      } else if (!enable && idx !== -1) {
        this.settings.enabledTargets.splice(idx, 1)
      }
      this.saveSyncSettings()

      if (targetName === 'firestore') {
        if (enable) {
          if (!options.skipAutoSync) {
            // Always pull & merge BEFORE any upload so a new device joining an existing
            // sync code downloads the shop profile & jobs instead of overwriting them!
            this.pullAndMergeAll({ detectConflicts: true })
              .catch(() => {})
              .finally(() => {
                if (this.isTargetEnabled('firestore')) {
                  core.SyncTargets.Firestore.startLiveSync()
                }
              })
          }
        } else {
          core.SyncTargets.Firestore.stopLiveSync()
        }
      } else if (targetName === 'localLan' && core.SyncTargets.LocalLAN) {
        if (enable) {
          if (!options.skipAutoSync) {
            core.SyncTargets.LocalLAN.startLiveSync()
            this.pullAndMergeAll({ detectConflicts: true }).catch(() => {})
          }
        } else {
          core.SyncTargets.LocalLAN.stopLiveSync()
        }
      }
    },

    updatePassphrase(newPassphrase) {
      const self = this
      const trimmed = (newPassphrase || '').trim()
      if (!trimmed) {
        return Promise.reject(
          new Error('Master Passphrase cannot be empty for zero-knowledge encryption.')
        )
      }

      const currentPayload = core.getPayloadFromState()
      const beforeHash = core.computeDataHash(currentPayload)
      let generatedCiphertext = null

      return core.E2EE.encrypt(currentPayload, trimmed)
        .then((ciphertext) => {
          if (!ciphertext || !ciphertext.startsWith('ENC:')) {
            throw new Error('Re-encryption failed: Output is not valid ENC: ciphertext.')
          }
          generatedCiphertext = ciphertext
          return core.E2EE.decrypt(ciphertext, trimmed)
        })
        .then((decryptedPayload) => {
          const afterHash = core.computeDataHash(decryptedPayload)
          if (beforeHash !== afterHash) {
            throw new Error(
              `Hash mismatch after re-encryption (${beforeHash} !== ${afterHash})`
            )
          }
          self.settings.passphrase = trimmed
          self.saveSyncSettings()
          if (core.E2EE && core.E2EE._keyCache) {
            core.E2EE._keyCache.clear()
          }
          if (self.isTargetEnabled('firestore') || self.isTargetEnabled('localLan')) {
            // Pull & merge first so a new device entering an existing channel's passphrase
            // inherits the remote shop profile instead of overwriting it with empty local state.
            return self.pullAndMergeAll({ detectConflicts: true })
          }
          return Promise.resolve()
        })
        .then(() => ({ success: true, hash: beforeHash, ciphertext: generatedCiphertext }))
    },

    setPassphrase(passphrase) {
      if (!passphrase || !String(passphrase).trim()) {
        this.settings.passphrase = ''
        this.saveSyncSettings()
        return Promise.resolve()
      }
      return this.updatePassphrase(passphrase)
    },

    setFirestoreSyncCode(code) {
      if (core.SyncTargets && core.SyncTargets.Firestore) {
        return core.SyncTargets.Firestore.setSyncCode(code)
      }
      return ''
    },

    setFirestoreEnabled(enable, options = {}) {
      this.toggleTarget('firestore', Boolean(enable), options)
    },

    getDevicePairingLink(customCode, customPassphrase) {
      const code =
        (customCode || '').trim() ||
        (core.SyncTargets && core.SyncTargets.Firestore
          ? core.SyncTargets.Firestore.getSyncCode()
          : '')
      const pass =
        (customPassphrase || '').trim() || (this.settings && this.settings.passphrase) || ''
      if (!code || !pass) return ''
      const origin =
        typeof window !== 'undefined' && window.location && window.location.origin
          ? window.location.origin
          : ''
      const lanUrl =
        this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN
          ? core.SyncTargets.LocalLAN.getServerUrl()
          : ''
      const lanProof =
        lanUrl && core.SyncTargets?.LocalLAN
          ? core.SyncTargets.LocalLAN.getPairingProof(code)
          : null
      const lanPart = lanUrl ? `&lan=${encodeURIComponent(lanUrl)}` : ''
      const fsPart = lanUrl && this.isTargetEnabled('firestore') ? '&fs=1' : ''
      const proofPart = lanProof
        ? `&lp=${encodeURIComponent(JSON.stringify(lanProof))}`
        : ''
      const activeRole =
        core.state && ROLES.includes(core.state.role) ? core.state.role : ''
      const activeName = String(core.state?.profile?.displayName || '')
        .trim()
        .slice(0, 60)
      const rolePart = activeRole ? `&role=${encodeURIComponent(activeRole)}` : ''
      const namePart =
        activeName && !isBlankOrGenericDisplayName(activeName)
          ? `&name=${encodeURIComponent(activeName)}`
          : ''
      return `${origin}/sync#sync?code=${encodeURIComponent(code)}&pass=${encodeURIComponent(pass)}${lanPart}${fsPart}${proofPart}${rolePart}${namePart}`
    },

    pairDevice(syncCode, passphrase, lanServerUrl = '', lanPairingProof = null, pairingHints = null) {
      const cleanCode = String(syncCode || '').trim().toUpperCase()
      const cleanPass = String(passphrase || '').trim()
      const cleanLan = String(lanServerUrl || '').trim()
      if (!cleanCode || !cleanPass) {
        return Promise.reject(new Error('Both Sync Code and Master Passphrase are required'))
      }
      const hadLocalRole = Boolean(core.hasRole())
      const hadLocalName = !isBlankOrGenericDisplayName(core.state?.profile?.displayName)
      const hints = pairingHints && typeof pairingHints === 'object' ? pairingHints : {}
      const hintRole = ROLES.includes(hints.role) ? hints.role : ''
      const hintName = String(hints.displayName || '')
        .trim()
        .slice(0, 60)

      this.settings.passphrase = cleanPass
      if (core.E2EE && core.E2EE._keyCache) {
        core.E2EE._keyCache.clear()
      }
      const formattedCode = this.setFirestoreSyncCode(cleanCode)
      if (cleanLan && core.SyncTargets?.LocalLAN) {
        core.SyncTargets.LocalLAN.setServerUrl(cleanLan)
        if (lanPairingProof) {
          core.SyncTargets.LocalLAN.setPairingProof(lanPairingProof, formattedCode)
        }
        this.toggleTarget('localLan', true, { skipAutoSync: true })
        if (hints.enableFirestore) {
          this.setFirestoreEnabled(true, { skipAutoSync: true })
        }
      } else {
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(STORAGE_KEYS.SYNC_SHARE_MODE, 'true')
          } catch (e) {
            // ignore
          }
        }
        this.setFirestoreEnabled(true, { skipAutoSync: true })
      }
      this.saveSyncSettings()
      return this.pullAndMergeAll({
        detectConflicts: true,
        skipEmptyUpload: !hadLocalRole,
        skipKeyAdoption: Boolean(hintRole && hintRole !== 'shop'),
        throwOnTargetError: true
      }).then((res) => {
        // When a brand-new device scans a QR code, mirror the exact role & name of the device
        // they were just using (while keeping already-configured devices' local role & name intact).
        if (!hadLocalRole && (hintRole || hintName)) {
          let identityUpdated = false
          const targetRole = hintRole || core.state.role || null
          if (targetRole && core.state.role !== targetRole) {
            core.state.role = targetRole
            identityUpdated = true
          }
          if (!hadLocalName && hintName && !isBlankOrGenericDisplayName(hintName)) {
            if (!core.state.profile || typeof core.state.profile !== 'object') {
              core.state.profile = {}
            }
            if (core.state.profile.displayName !== hintName) {
              core.state.profile.displayName = hintName
              identityUpdated = true
            }
            const nextRoleNames = normalizeRoleNames(core.state.profile.roleNames)
            if (targetRole && nextRoleNames[targetRole] !== hintName) {
              nextRoleNames[targetRole] = hintName
              core.state.profile.roleNames = nextRoleNames
              identityUpdated = true
            }
            if (targetRole === 'shop' && !String(core.state.profile.ownerName || '').trim()) {
              core.state.profile.ownerName = hintName
              identityUpdated = true
            }
          }
          if (identityUpdated) {
            core.saveState(true)
            core.emitChange('multi_device_sync', { hasChanges: true, paired: true })
          }
        }
        if (this.isTargetEnabled('firestore') && core.SyncTargets?.Firestore?.startLiveSync) {
          core.SyncTargets.Firestore.startLiveSync()
        }
        if (this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN?.startLiveSync) {
          core.SyncTargets.LocalLAN.startLiveSync()
        }
        return {
          ...res,
          syncCode: formattedCode,
          hadLocalRole,
          pairedRole: core.state?.role || null,
          pairedDisplayName: core.state?.profile?.displayName || ''
        }
      })
    },

    broadcastWriteDebounced(payload, delayMs = 300) {
      const self = this
      if (self.writeDebounceTimer) {
        clearTimeout(self.writeDebounceTimer)
      }
      return new Promise((resolve) => {
        self.writeDebounceTimer = setTimeout(() => {
          self.writeDebounceTimer = null
          self.broadcastWrite(payload).then(resolve).catch(resolve)
        }, delayMs)
      })
    },

    _attachEncryptedOwnerKeyIfShop(payload) {
      if (!payload) return Promise.resolve(payload)
      if (
        core.state?.role === 'shop' &&
        core.CryptoKeys &&
        typeof core.CryptoKeys.exportStoredKeyPair === 'function'
      ) {
        return core.CryptoKeys.exportStoredKeyPair()
          .then((kp) =>
            kp && kp.privateKeyJwk && kp.publicKeySpki
              ? { ...payload, shopOwnerKeypair: kp }
              : payload
          )
          .catch(() => payload)
      }
      // Preserve an existing owner signing key on the encrypted channel so Mechanic/Receptionist
      // edits never wipe out the Owner's backed-up signing key (without adopting it locally).
      if (
        this._syncedShopOwnerKeypair &&
        this._syncedShopOwnerKeypair.privateKeyJwk &&
        this._syncedShopOwnerKeypair.publicKeySpki
      ) {
        return Promise.resolve({
          ...payload,
          shopOwnerKeypair: this._syncedShopOwnerKeypair
        })
      }
      return Promise.resolve(payload)
    },

    _maybeAdoptSyncedShopOwnerKey(remotePayload, initialLocal) {
      const incomingKp = remotePayload?.shopOwnerKeypair
      if (incomingKp && incomingKp.privateKeyJwk && incomingKp.publicKeySpki) {
        this._syncedShopOwnerKeypair = incomingKp
      }
      if (
        !incomingKp ||
        !incomingKp.privateKeyJwk ||
        !incomingKp.publicKeySpki ||
        core.state?.role !== 'shop' ||
        !core.CryptoKeys ||
        typeof core.CryptoKeys.importStoredKeyPair !== 'function'
      ) {
        return Promise.resolve(false)
      }
      // Never overwrite an already-published shop's own distinct signing keypair
      if (
        initialLocal?.profile?.lastPublicPublishAt &&
        core.CLIENT_ID &&
        core.CLIENT_ID !== incomingKp.publicKeySpki
      ) {
        return Promise.resolve(false)
      }
      if (core.CLIENT_ID === incomingKp.publicKeySpki) {
        return Promise.resolve(false)
      }
      return core.CryptoKeys.importStoredKeyPair(incomingKp)
        .then((restored) => {
          if (restored && restored.publicKeyBase64) {
            core.CLIENT_ID = restored.publicKeyBase64
            core.emitChange('signing_key_restored', { publicKey: restored.publicKeyBase64 })
            return true
          }
          return false
        })
        .catch(() => false)
    },

    broadcastWrite(payload, options = {}) {
      const self = this
      const targets = self.settings.enabledTargets || []
      const passphrase = self.settings.passphrase
      const targetPayload = payload || core.getPayloadFromState()
      const currentHash = core.computeDataHash(targetPayload)

      if (
        (targets.includes('firestore') || targets.includes('localLan')) &&
        (!passphrase || !String(passphrase).trim())
      ) {
        return Promise.resolve()
      }

      const isDuplicateInHistory =
        !options.force &&
        Array.isArray(core.state.remoteHashHistory) &&
        core.state.remoteHashHistory.includes(currentHash)

      const prepareDataPromise = passphrase
        ? self
            ._attachEncryptedOwnerKeyIfShop(targetPayload)
            .then((enrichedPayload) => core.E2EE.encrypt(enrichedPayload, passphrase))
        : Promise.resolve(JSON.stringify(targetPayload))

      return prepareDataPromise.then((encryptedOrPlainText) => {
        const promises = []
        let anyFailed = false
        if (targets.includes('firestore') && !isDuplicateInHistory) {
          if (!passphrase || !encryptedOrPlainText.startsWith('ENC:')) {
            return Promise.reject(
              new Error(
                'Zero-bypass encryption error: Outbound cloud payload must be encrypted with Master Passphrase.'
              )
            )
          }
          promises.push(
            core.SyncTargets.Firestore.uploadBackup(encryptedOrPlainText).catch((e) => {
              anyFailed = true
              if (options.throwOnError) throw e
              console.warn('Firestore Sync Write Warning:', e)
            })
          )
        }
        if (targets.includes('localLan') && core.SyncTargets?.LocalLAN && !isDuplicateInHistory) {
          if (!passphrase || !encryptedOrPlainText.startsWith('ENC:')) {
            return Promise.reject(
              new Error(
                'Zero-bypass encryption error: Outbound LAN payload must be encrypted with Master Passphrase.'
              )
            )
          }
          promises.push(
            core.SyncTargets.LocalLAN.uploadShardedBuckets(targetPayload, passphrase).catch(
              (e) => {
                anyFailed = true
                if (options.throwOnError) throw e
                console.warn('Local LAN Sync Write Warning:', e)
              }
            )
          )
        }
        return Promise.all(promises).then((results) => {
          if (promises.length > 0 && !anyFailed) {
            self.markSyncedNow(targetPayload)
          }
          return results
        })
      })
    },

    pullAndMergeAll(options = {}) {
      const self = this
      const targets = self.settings.enabledTargets || []
      const passphrase = self.settings.passphrase
      if (targets.length === 0) return Promise.resolve({ merged: false })

      const pullPromises = []
      const targetErrors = []
      if (targets.includes('firestore')) {
        pullPromises.push(
          core.SyncTargets.Firestore.downloadBackup().catch((err) => {
            targetErrors.push({ target: 'firestore', error: err })
            return null
          })
        )
      }
      if (targets.includes('localLan') && core.SyncTargets?.LocalLAN) {
        pullPromises.push(
          core.SyncTargets.LocalLAN.downloadShardedBuckets().catch((err) => {
            targetErrors.push({ target: 'localLan', error: err })
            return null
          })
        )
      }

      return Promise.all(pullPromises).then((results) => {
        const validSnapshots = results.filter((r) => r !== null && r !== undefined)
        if (validSnapshots.length === 0) {
          if (targetErrors.length > 0 && targetErrors.length === pullPromises.length) {
            if (options.throwOnTargetError) {
              return Promise.reject(targetErrors[0].error)
            }
          }
          if (options.skipEmptyUpload) {
            return {
              merged: false,
              uploadedLocal: false,
              ...(targetErrors.length > 0 ? { targetErrors } : {})
            }
          }
          return self
            .broadcastWrite(core.getPayloadFromState(), {
              force: true,
              throwOnError: Boolean(options.throwOnTargetError)
            })
            .then(() => ({
              merged: false,
              uploadedLocal: true,
              ...(targetErrors.length > 0 ? { targetErrors } : {})
            }))
        }

        const decodePromises = validSnapshots.map((raw) => {
          if (raw && typeof raw === 'object' && raw.sharded && raw.buckets) {
            if (!passphrase) {
              return Promise.reject(
                new Error(
                  'Sharded backup is encrypted (ENC:), but no Master Passphrase is set.'
                )
              )
            }
            const entries = Object.entries(raw.buckets)
            return Promise.all(
              entries.map(([bucketName, ct]) => {
                if (typeof ct !== 'string' || !ct.startsWith('ENC:')) {
                  return Promise.reject(
                    new Error(`Unencrypted bucket "${bucketName}" rejected.`)
                  )
                }
                return core.E2EE.decrypt(ct, passphrase).then((dec) => [bucketName, dec])
              })
            ).then((pairs) => core.assembleBucketsIntoPayload(Object.fromEntries(pairs)))
          }
          if (raw && typeof raw === 'object' && raw.predecodedPayload) {
            return Promise.resolve(raw.predecodedPayload)
          }
          const rawStr = raw && typeof raw === 'object' ? raw.ciphertext : raw
          if (typeof rawStr === 'string' && rawStr.startsWith('ENC:')) {
            if (!passphrase) {
              return Promise.reject(
                new Error(
                  'Cloud backup is encrypted (ENC:), but no Master Passphrase is set.'
                )
              )
            }
            return core.E2EE.decrypt(rawStr, passphrase)
          }
          return Promise.reject(
            new Error(
              'Unencrypted cloud payload rejected. Zero-knowledge encryption required.'
            )
          )
        })

        return Promise.all(decodePromises).then((decodedPayloads) => {
          const initialLocal = core.getPayloadFromState()
          let currentMerged = initialLocal
          const initialHash = core.computeDataHash(currentMerged)
          const mergeOpts = self.buildMergeOptions(initialLocal)
          const shouldAskOnConflict =
            mergeOpts.conflictStrategy === 'ask' && options.detectConflicts !== false
          let detectedConflicts = null

          decodedPayloads.forEach((remotePayload) => {
            if (remotePayload) {
              const rHash = core.computeDataHash(remotePayload)
              if (rHash) {
                if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                if (!core.state.remoteHashHistory.includes(rHash)) {
                  core.state.remoteHashHistory.push(rHash)
                  if (core.state.remoteHashHistory.length > 50) {
                    core.state.remoteHashHistory.shift()
                  }
                }
              }
              const nextMerged = core.mergeStatePayloads(currentMerged, remotePayload, mergeOpts)
              if (shouldAskOnConflict && !detectedConflicts) {
                detectedConflicts = core.detectSyncProfileConflicts(
                  initialLocal,
                  remotePayload,
                  nextMerged,
                  {
                    lastSyncedAt: mergeOpts.lastSyncedAt,
                    localDirty: mergeOpts.localDirty,
                    includeAllFields: true,
                    includeItems: true
                  }
                )
              }
              currentMerged = nextMerged
            }
          })

          const finalHash = core.computeDataHash(currentMerged)
          const hasChanges = finalHash !== initialHash
          if (hasChanges) {
            core.applyPayloadToState(currentMerged)
            core.saveState(true)
            core.emitChange('multi_device_sync', { hasChanges: true })
          }
          const remoteWithKey = decodedPayloads.find(
            (p) => p && p.shopOwnerKeypair && p.shopOwnerKeypair.privateKeyJwk
          )
          if (remoteWithKey?.shopOwnerKeypair) {
            self._syncedShopOwnerKeypair = remoteWithKey.shopOwnerKeypair
          }
          const adoptKeyPromise =
            !options.skipKeyAdoption && remoteWithKey
              ? self._maybeAdoptSyncedShopOwnerKey(remoteWithKey, initialLocal)
              : Promise.resolve(false)
          if (detectedConflicts) {
            core.pendingProfileConflicts = detectedConflicts
            core.emitChange('profile_conflict', { conflicts: detectedConflicts })
          } else {
            self.markSyncedNow()
          }

          const allRemotesHaveFinalHash =
            decodedPayloads.length > 0 &&
            decodedPayloads.every((p) => core.computeDataHash(p) === finalHash)

          // Defer overwriting remote shop profile / items while the user chooses in "Ask Me" mode;
          // resolveProfileConflicts() will broadcast the winner!
          return adoptKeyPromise.then(() => {
            if (!allRemotesHaveFinalHash && !detectedConflicts) {
              return self
                .broadcastWrite(currentMerged, {
                  force: true,
                  throwOnError: Boolean(options.throwOnTargetError)
                })
                .then(() => ({
                  merged: true,
                  hasChanges,
                  conflicts: null,
                  conflictStrategy: mergeOpts.conflictStrategy
                }))
            }
            return {
              merged: true,
              hasChanges,
              conflicts: detectedConflicts,
              conflictStrategy: mergeOpts.conflictStrategy
            }
          })
        })
      })
    }
  }
}
