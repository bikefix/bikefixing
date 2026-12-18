import { getServerTimestamp } from './firebaseClient.js'
import {
  STORAGE_KEYS,
  LEGACY_STORAGE_KEYS,
  COLLECTIONS,
  SIGNING_CONTRACTS
} from '../core/constants.js'
import { formatUserError, isWrongPassphraseError } from '../core/errorMessages.js'
import {
  isChunkedManifest,
  prepareFirestoreCiphertext,
  resolveFirestoreCiphertext
} from './firestoreChunking.js'
import { logger } from '../core/logger.js'

function generateRandomSyncCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
  const bytes = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256)
    }
  }
  let part1 = ''
  let part2 = ''
  for (let i = 0; i < 4; i++) {
    part1 += chars.charAt(bytes[i] % chars.length)
    part2 += chars.charAt(bytes[i + 4] % chars.length)
  }
  return `HAB-${part1}-${part2}`
}

export function createFirestoreBackupMethods(core) {
  return {
  getSyncCode() {
    if (typeof localStorage === 'undefined') return 'HAB-DEFAULT'
    let code =
      localStorage.getItem(STORAGE_KEYS.SYNC_CODE) ||
      localStorage.getItem(LEGACY_STORAGE_KEYS.SYNC_CODE)
    if (!code) {
      code = generateRandomSyncCode()
      try {
        localStorage.setItem(STORAGE_KEYS.SYNC_CODE, code)
      } catch {
        // ignore
      }
    }
    return code
  },

  getExistingSyncCode() {
    if (typeof localStorage === 'undefined') return ''
    return (
      localStorage.getItem(STORAGE_KEYS.SYNC_CODE) ||
      localStorage.getItem(LEGACY_STORAGE_KEYS.SYNC_CODE) ||
      ''
    )
  },

  setSyncCode(newCode) {
    if (!newCode) return ''
    const prevCode = this.getExistingSyncCode()
    const formatted = String(newCode).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '')
    if (formatted) {
      if (formatted !== prevCode) {
        this.lastSentCiphertext = null
        this.lastSeenRemoteKey = null
        this.lastSyncedHashKey = null
        if (core.state) {
          core.state.remoteHashHistory = []
        }
      }
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.SYNC_CODE, formatted)
        } catch {
          // ignore
        }
      }
      if (
        core.SyncManager &&
        typeof core.SyncManager.isTargetEnabled === 'function' &&
        core.SyncManager.isTargetEnabled('firestore')
      ) {
        this.startLiveSync()
      }
    }
    return formatted
  },

  generateNewSyncCode() {
    return this.setSyncCode(generateRandomSyncCode())
  },

  validateChannelAccess(syncCode, passphrase) {
    const self = this
    if (!syncCode) {
      return Promise.reject(new Error('No Sync Code provided.'))
    }
    if (!passphrase || !String(passphrase).trim()) {
      return Promise.reject(new Error('Master Passphrase is required to validate channel.'))
    }

    return self
      .init()
      .then(() => self.db.collection(COLLECTIONS.WORKSHOP_SYNC).doc(syncCode).get())
      .then((doc) => {
        if (!doc || !doc.exists || !doc.data() || !doc.data().ciphertext) {
          return true
        }
        const data = doc.data()
        if (!data.ciphertext.startsWith('ENC:')) {
          return Promise.reject(
            new Error(
              'Unencrypted cloud payload rejected. Zero-knowledge encryption required.'
            )
          )
        }
        return core.E2EE.decrypt(data.ciphertext, passphrase)
          .then(() => true)
          .catch(() => {
            const err = new Error(
              `Sync Code "${syncCode}" already exists in Firestore with a different Master Passphrase!`
            )
            err.code = 'WRONG_PASSPHRASE'
            return Promise.reject(err)
          })
      })
  },

  getWorkshopDeviceStatus(syncCode = '') {
    const cleanCode = String(syncCode || this.getExistingSyncCode() || '').trim().toUpperCase()
    if (!cleanCode) {
      return Promise.resolve({
        ownerPublicKey: '',
        allowedPublicKeys: [],
        revokedPublicKeys: [],
        hasRecoveryCode: false
      })
    }
    return this.init().then(() =>
      this.db.collection(COLLECTIONS.WORKSHOP_SYNC).doc(cleanCode).get()
    ).then((doc) => {
      if (!doc || !doc.exists) {
        return {
          ownerPublicKey: '',
          allowedPublicKeys: [],
          revokedPublicKeys: [],
          hasRecoveryCode: false
        }
      }
      const data = doc.data() || {}
      return {
        ownerPublicKey: String(data.ownerPublicKey || data.writerPublicKey || '').trim(),
        allowedPublicKeys: Array.isArray(data.allowedPublicKeys) ? data.allowedPublicKeys : [],
        revokedPublicKeys: Array.isArray(data.revokedPublicKeys) ? data.revokedPublicKeys : [],
        hasRecoveryCode: Boolean(String(data.recoveryKeyHash || '').trim())
      }
    })
  },

  revokeWorkshopDevice(targetPublicKey, recoveryCode) {
    const cleanCode = String(this.getExistingSyncCode() || '').trim().toUpperCase()
    const cleanTarget = String(targetPublicKey || '').trim()
    const normalizedRecovery =
      typeof core.SyncManager?.normalizeRecoveryCode === 'function'
        ? core.SyncManager.normalizeRecoveryCode(recoveryCode)
        : String(recoveryCode || '').replace(/\D/g, '')
    if (!cleanCode || !cleanTarget) {
      return Promise.reject(new Error('A Sync Code and target device key are required.'))
    }
    if (!normalizedRecovery) {
      return Promise.reject(new Error('The Recovery Code is required to revoke a device.'))
    }
    return core.CryptoKeys.getOrCreateUserKeyPair().then((ownerKey) =>
      core.CryptoKeys.sha256Hex(normalizedRecovery).then((recoveryHash) => {
        const payload = SIGNING_CONTRACTS.revokeWorkshopSyncDevice(
          cleanCode,
          cleanTarget,
          recoveryHash
        )
        return core.CryptoKeys.signPayload(ownerKey.privateKey, payload).then((signature) =>
          core.callCloudFunction('revokeWorkshopSyncDevice', {
            syncCode: cleanCode,
            targetPublicKey: cleanTarget,
            recoveryKeyHash: recoveryHash,
            ownerPublicKey: ownerKey.publicKeyBase64,
            signature
          }).then((result) => {
            if (
              core.SyncManager &&
              typeof core.SyncManager.isTargetEnabled === 'function' &&
              core.SyncManager.isTargetEnabled('localLan') &&
              core.SyncTargets?.LocalLAN &&
              typeof core.SyncTargets.LocalLAN.revokeDevice === 'function' &&
              core.SyncTargets.LocalLAN.getServerUrl()
            ) {
              return core.SyncTargets.LocalLAN.revokeDevice(cleanTarget, recoveryCode)
                .catch((lanErr) => {
                  lanErr.code = lanErr.code || 'LAN_REVOCATION_FAILED'
                  throw lanErr
                })
                .then(() => result)
            }
            return result
          })
        )
      })
    )
  },

  uploadBackup(encryptedText, options = {}) {
    const self = this
    if (!encryptedText || !encryptedText.startsWith('ENC:')) {
      return Promise.reject(
        new Error(
          'Zero-bypass encryption error: Outbound cloud payload must be AES-256-GCM encrypted with your Master Passphrase.'
        )
      )
    }

    const scopedPayload = () =>
      typeof core.getScopedSyncPayload === 'function'
        ? core.getScopedSyncPayload()
        : core.getPayloadFromState()
    const scopedPayloadFrom = (payload) =>
      typeof core.getScopedSyncPayload === 'function'
        ? core.getScopedSyncPayload(payload)
        : payload
    const initialPayload = scopedPayload()
    const initialDataHash = core.computeDataHash(initialPayload)

    const runUpload = async () => {
      const syncCode = String(self.getSyncCode() || '').trim().toUpperCase()
      const currentPayload = scopedPayload()
      const currentDataHash = core.computeDataHash(currentPayload)
      const passphrase =
        core.SyncManager && core.SyncManager.settings
          ? core.SyncManager.settings.passphrase
          : ''
      if (!passphrase) {
        throw new Error('Master Passphrase is required for cloud upload.')
      }

      let outboundCiphertext = encryptedText
      if (!options.forcePassphraseRotation && currentDataHash !== initialDataHash) {
        const enriched =
          typeof core.SyncManager?._attachEncryptedOwnerKeyIfShop === 'function'
            ? await core.SyncManager._attachEncryptedOwnerKeyIfShop(currentPayload)
            : currentPayload
        outboundCiphertext = await core.E2EE.encrypt(enriched, passphrase)
      }

      await self.init()
      const docRef = self.db.collection(COLLECTIONS.WORKSHOP_SYNC).doc(syncCode)
      return Promise.all([
        docRef.get(),
        core.CryptoKeys.getOrCreateUserKeyPair(),
        core.CryptoKeys.sha256Hex(SIGNING_CONTRACTS.workshopSyncAuthInput(syncCode, passphrase))
      ]).then(([doc, userKey, channelAuthHash]) => {
        core.CLIENT_ID = userKey.publicKeyBase64
        const remoteData = doc && doc.exists && doc.data() ? doc.data() : null

        const performUpload = async ({
          isOwnerWrite,
          existingOwner,
          existingAllowed,
          overrideCiphertext = '',
          overrideDataHash = ''
        }) => {
          let cipherToWrite = overrideCiphertext || outboundCiphertext
          let hashToWrite = overrideDataHash || currentDataHash
          if (!overrideCiphertext && !options.forcePassphraseRotation) {
            const latestStatePayload = scopedPayload()
            const latestStateHash = core.computeDataHash(latestStatePayload)
            if (latestStateHash && latestStateHash !== hashToWrite) {
              const enrichedLatest =
                typeof core.SyncManager?._attachEncryptedOwnerKeyIfShop === 'function'
                  ? await core.SyncManager._attachEncryptedOwnerKeyIfShop(latestStatePayload)
                  : latestStatePayload
              cipherToWrite = await core.E2EE.encrypt(enrichedLatest, passphrase)
              hashToWrite = latestStateHash
            }
          }
          const serverTs = getServerTimestamp()
          return prepareFirestoreCiphertext({
            docRef,
            fullCiphertext: cipherToWrite,
            passphrase,
            dataHash: hashToWrite,
            E2EE: core.E2EE,
            serverTs,
            signChunk: (chunkId, chunkCipher) =>
              core.CryptoKeys.signPayload(
                userKey.privateKey,
                SIGNING_CONTRACTS.workshopSyncChunk(syncCode, chunkId, chunkCipher)
              ).then((chunkSig) => ({
                writerPublicKey: userKey.publicKeyBase64,
                signature: chunkSig
              })),
            ...(options.maxInlineChars ? { maxInlineChars: options.maxInlineChars } : {}),
            ...(options.chunkSize ? { chunkSize: options.chunkSize } : {})
          }).then((prepared) => {
            if (self.getSyncCode() === syncCode) {
              self.lastSentCiphertext = prepared.parentCiphertext
              self.lastSyncedHashKey = `${syncCode}:${hashToWrite}`
              if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
              if (hashToWrite && !core.state.remoteHashHistory.includes(hashToWrite)) {
                core.state.remoteHashHistory.push(hashToWrite)
                if (core.state.remoteHashHistory.length > 50) {
                  core.state.remoteHashHistory.shift()
                }
              }
            }
            const sigPayload = SIGNING_CONTRACTS.workshopSyncWrite(
              syncCode,
              prepared.parentCiphertext,
              hashToWrite
            )
            return core.CryptoKeys.signPayload(userKey.privateKey, sigPayload).then((signature) => {
              const ownerPublicKey = isOwnerWrite ? userKey.publicKeyBase64 : existingOwner
              const writeDoc = {
                ciphertext: prepared.parentCiphertext,
                chunked: prepared.chunked,
                chunkPrefix: prepared.chunkPrefix || '',
                chunkCount: prepared.chunkCount,
                updatedAt: serverTs,
                hashOfdata: hashToWrite,
                writerPublicKey: userKey.publicKeyBase64,
                signature,
                ownerPublicKey
              }
              const recoveryKeyHash =
                core.SyncManager && typeof core.SyncManager.getRecoveryCodeHash === 'function'
                  ? core.SyncManager.getRecoveryCodeHash()
                  : ''
              if (isOwnerWrite && recoveryKeyHash) {
                writeDoc.recoveryKeyHash = recoveryKeyHash
              }
              if (isOwnerWrite) {
                writeDoc.channelAuthHash = channelAuthHash
                writeDoc.allowedPublicKeys = Array.from(
                  new Set([...(existingAllowed || []), userKey.publicKeyBase64])
                )
              }
              return docRef.set(writeDoc, { merge: true })
            })
          })
        }

        if (remoteData && remoteData.ciphertext) {
          if (!remoteData.ciphertext.startsWith('ENC:')) {
            return Promise.reject(new Error('Unencrypted cloud payload rejected.'))
          }
          const decryptKeyForVerify =
            options.forcePassphraseRotation && options.previousPassphrase
              ? options.previousPassphrase
              : passphrase
          return core.E2EE.decrypt(remoteData.ciphertext, decryptKeyForVerify)
            .catch(() => {
              const err = new Error(
                `Cannot overwrite channel ${syncCode}: Existing cloud data is encrypted with a different Master Passphrase.`
              )
              err.code = 'WRONG_PASSPHRASE'
              return Promise.reject(err)
            })
            .then((remoteDecoded) => {
              const prevManifest = isChunkedManifest(remoteDecoded) ? remoteDecoded : null
              const remoteHash =
                remoteData.hashOfdata ||
                (prevManifest ? prevManifest.hashOfdata : core.computeDataHash(remoteDecoded))
              const existingOwner = String(remoteData.ownerPublicKey || '').trim()
              const existingAllowed = Array.isArray(remoteData.allowedPublicKeys)
                ? [...remoteData.allowedPublicKeys]
                : []
              const existingRevoked = Array.isArray(remoteData.revokedPublicKeys)
                ? [...remoteData.revokedPublicKeys]
                : []
              const isOwnerWrite = !existingOwner || existingOwner === userKey.publicKeyBase64
              if (options.forcePassphraseRotation && !isOwnerWrite) {
                return Promise.reject(
                  new Error('Only the workshop channel owner can rotate the encryption passphrase.')
                )
              }
              if (existingRevoked.includes(userKey.publicKeyBase64)) {
                const err = new Error('This device key has been revoked from this sync channel.')
                err.code = 'UNAUTHORIZED'
                return Promise.reject(err)
              }
              const localRecoveryHash =
                core.SyncManager && typeof core.SyncManager.getRecoveryCodeHash === 'function'
                  ? core.SyncManager.getRecoveryCodeHash()
                  : ''
              const needsRecoveryHashSync = Boolean(
                options.forceMetadataSync &&
                  isOwnerWrite &&
                  localRecoveryHash &&
                  String(remoteData.recoveryKeyHash || '').trim().toLowerCase() !==
                    localRecoveryHash.toLowerCase()
              )
              if (
                !options.forcePassphraseRotation &&
                !needsRecoveryHashSync &&
                remoteHash &&
                remoteHash === currentDataHash
              ) {
                self.lastSyncedHashKey = `${syncCode}:${remoteHash}`
                return Promise.resolve()
              }
              const isAlreadyAuthorized =
                isOwnerWrite || existingAllowed.includes(userKey.publicKeyBase64)

              const authStep = isAlreadyAuthorized
                ? Promise.resolve()
                : core.CryptoKeys.signPayload(
                    userKey.privateKey,
                    SIGNING_CONTRACTS.authorizeWorkshopSyncDevice(syncCode, channelAuthHash)
                  ).then((authSig) =>
                    core.callCloudFunction(
                      'authorizeWorkshopSyncDevice',
                      {
                        syncCode,
                        authProof: channelAuthHash,
                        participantPublicKey: userKey.publicKeyBase64,
                        signature: authSig
                      },
                      options
                    )
                  )

              return authStep.then(() => {
                if (options.forcePassphraseRotation) {
                  return performUpload({ isOwnerWrite, existingOwner, existingAllowed })
                }
                const remoteAlreadySeen = Boolean(
                  remoteHash &&
                    Array.isArray(core.state.remoteHashHistory) &&
                    core.state.remoteHashHistory.includes(remoteHash)
                )
                if (isAlreadyAuthorized) {
                  // If cloud holds an unseen snapshot (written by another device or restored owner tab),
                  // merge before uploading so concurrent job/customer edits never clobber unseen remote state.
                  if (
                    !remoteAlreadySeen &&
                    remoteHash !== currentDataHash &&
                    !core.pendingProfileConflicts &&
                    typeof core.mergeStatePayloads === 'function'
                  ) {
                    const resolvePeerPromise = prevManifest
                      ? resolveFirestoreCiphertext({
                          docRef,
                          parentCiphertext: remoteData.ciphertext,
                          passphrase,
                          E2EE: core.E2EE
                        }).then((resolved) => resolved?.payload || null)
                      : Promise.resolve(remoteDecoded)
                    return resolvePeerPromise
                      .then((peerPayload) => {
                        if (!peerPayload) {
                          return performUpload({ isOwnerWrite, existingOwner, existingAllowed })
                        }
                        if (remoteHash) {
                          if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                          if (!core.state.remoteHashHistory.includes(remoteHash)) {
                            core.state.remoteHashHistory.push(remoteHash)
                            if (core.state.remoteHashHistory.length > 50) {
                              core.state.remoteHashHistory.shift()
                            }
                          }
                        }
                        const latestLocal = core.getPayloadFromState()
                        const latestLocalHash = core.computeDataHash(latestLocal)
                        const mergeOpts = core.SyncManager?.buildMergeOptions
                          ? core.SyncManager.buildMergeOptions(latestLocal)
                          : {}
                        const merged = core.mergeStatePayloads(
                          latestLocal,
                          peerPayload,
                          mergeOpts
                        )
                        const mergedHash = core.computeDataHash(merged)
                        if (mergedHash !== latestLocalHash) {
                          core.applyPayloadToState(merged)
                          core.saveState(true)
                          core.emitChange('multi_device_sync', {
                            syncCode,
                            remoteHash
                          })
                        }
                        const appliedPayload = scopedPayloadFrom(
                          mergedHash !== latestLocalHash ? core.getPayloadFromState() : latestLocal
                        )
                        const appliedHash = core.computeDataHash(appliedPayload)
                        const computeShared =
                          typeof core.computeSharedDataHash === 'function'
                            ? (p) => core.computeSharedDataHash(p)
                            : (p) => core.computeDataHash(p)
                        if (
                          !needsRecoveryHashSync &&
                          computeShared(merged) === computeShared(peerPayload)
                        ) {
                          self.lastSyncedHashKey = `${syncCode}:${appliedHash}`
                          return Promise.resolve()
                        }
                        const enrichPromise =
                          typeof core.SyncManager?._attachEncryptedOwnerKeyIfShop === 'function'
                            ? core.SyncManager._attachEncryptedOwnerKeyIfShop(appliedPayload)
                            : Promise.resolve(appliedPayload)
                        return enrichPromise
                          .then((enriched) => core.E2EE.encrypt(enriched, passphrase))
                          .then((reEncrypted) =>
                            performUpload({
                              isOwnerWrite,
                              existingOwner,
                              existingAllowed,
                              overrideCiphertext: reEncrypted,
                              overrideDataHash: appliedHash
                            })
                          )
                      })
                  }
                  return performUpload({ isOwnerWrite, existingOwner, existingAllowed })
                }
                // After first-time device authorization, re-check the cloud doc so a concurrent
                // write from another workshop device during auth latency is merged, never overwritten.
                return docRef
                  .get()
                  .then((freshSnap) => {
                    const freshData =
                      freshSnap && freshSnap.exists && freshSnap.data() ? freshSnap.data() : null
                    const freshAllowed =
                      freshData && Array.isArray(freshData.allowedPublicKeys)
                        ? [...freshData.allowedPublicKeys]
                        : existingAllowed
                    if (
                      !freshData ||
                      !freshData.ciphertext ||
                      freshData.ciphertext === remoteData.ciphertext
                    ) {
                      return performUpload({
                        isOwnerWrite,
                        existingOwner,
                        existingAllowed: freshAllowed
                      })
                    }
                    return resolveFirestoreCiphertext({
                      docRef,
                      parentCiphertext: freshData.ciphertext,
                      passphrase,
                      E2EE: core.E2EE
                    })
                      .then((resolved) => resolved?.payload || null)
                      .then((freshRemotePayload) => {
                        if (!freshRemotePayload) {
                          return performUpload({
                            isOwnerWrite,
                            existingOwner,
                            existingAllowed: freshAllowed
                          })
                        }
                        const latestLocal = core.getPayloadFromState()
                        const latestLocalHash = core.computeDataHash(latestLocal)
                        const freshRemoteHash =
                          freshData.hashOfdata || core.computeDataHash(freshRemotePayload)
                        const mergeOpts = core.SyncManager?.buildMergeOptions
                          ? core.SyncManager.buildMergeOptions(latestLocal)
                          : {}
                        const merged = core.mergeStatePayloads(
                          latestLocal,
                          freshRemotePayload,
                          mergeOpts
                        )
                        const mergedHash = core.computeDataHash(merged)
                        if (mergedHash !== latestLocalHash) {
                          core.applyPayloadToState(merged)
                          core.saveState(true)
                          core.emitChange('multi_device_sync', {
                            syncCode,
                            remoteHash: freshRemoteHash
                          })
                        }
                        const appliedPayload = scopedPayloadFrom(
                          mergedHash !== latestLocalHash ? core.getPayloadFromState() : latestLocal
                        )
                        const appliedHash = core.computeDataHash(appliedPayload)
                        const computeShared =
                          typeof core.computeSharedDataHash === 'function'
                            ? (p) => core.computeSharedDataHash(p)
                            : (p) => core.computeDataHash(p)
                        if (
                          mergedHash === freshRemoteHash ||
                          computeShared(merged) === computeShared(freshRemotePayload)
                        ) {
                          self.lastSyncedHashKey = `${syncCode}:${appliedHash}`
                          return Promise.resolve()
                        }
                        return core.E2EE.encrypt(appliedPayload, passphrase).then((reEncrypted) =>
                          performUpload({
                            isOwnerWrite,
                            existingOwner,
                            existingAllowed: freshAllowed,
                            overrideCiphertext: reEncrypted,
                            overrideDataHash: appliedHash
                          })
                        )
                      })
                  })
              })
            })
        }
        return performUpload({ isOwnerWrite: true, existingOwner: '', existingAllowed: [] })
      })
    }
    const next = (self._uploadChain || Promise.resolve()).then(runUpload, runUpload)
    self._uploadChain = next.catch(() => {})
    return next
  },

  downloadBackup() {
    const self = this
    const syncCode = self.getSyncCode()
    return self
      .init()
      .then(() => {
        const docRef = self.db.collection(COLLECTIONS.WORKSHOP_SYNC).doc(syncCode)
        return docRef.get().then((doc) => {
          if (doc && doc.exists && doc.data() && doc.data().ciphertext) {
            const data = doc.data()
            if (!data.ciphertext.startsWith('ENC:')) {
              return Promise.reject(
                new Error(
                  'Unencrypted cloud payload rejected. Zero-knowledge encryption required.'
                )
              )
            }
            if (data.hashOfdata) {
              if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
              if (!core.state.remoteHashHistory.includes(data.hashOfdata)) {
                core.state.remoteHashHistory.push(data.hashOfdata)
                if (core.state.remoteHashHistory.length > 50) {
                  core.state.remoteHashHistory.shift()
                }
              }
            }
            const passphrase =
              core.SyncManager && core.SyncManager.settings
                ? core.SyncManager.settings.passphrase
                : ''
            if (passphrase) {
              self.lastSeenRemoteKey = `${syncCode}:${passphrase}:${data.ciphertext}`
            }
            if (data.chunked && passphrase) {
              return resolveFirestoreCiphertext({
                docRef,
                parentCiphertext: data.ciphertext,
                passphrase,
                E2EE: core.E2EE
              }).then((resolved) => ({
                ciphertext: resolved.fullCiphertext,
                predecodedPayload: resolved.payload
              }))
            }
            return data.ciphertext
          }
          return null
        })
      })
  },

  startLiveSync() {
    const self = this
    const syncCode = self.getSyncCode()
    if (self.unsubscribe) {
      self.unsubscribe()
      self.unsubscribe = null
    }

    return self
      .init()
      .then(() => {
        self.unsubscribe = self.db
          .collection(COLLECTIONS.WORKSHOP_SYNC)
          .doc(syncCode)
          .onSnapshot(
            (doc) => {
              if (!doc || !doc.exists) return
              if (doc.metadata && doc.metadata.hasPendingWrites) return
              const data = doc.data()
              if (!data || !data.ciphertext) return
              if (self.lastSentCiphertext && data.ciphertext === self.lastSentCiphertext) {
                return
              }
              if (!data.ciphertext.startsWith('ENC:')) {
                logger.warn(
                  'Unencrypted live Firestore payload rejected by zero-knowledge policy.'
                )
                return
              }

              const localPayload = core.getPayloadFromState()
              const localHash = core.computeDataHash(localPayload)
              if (data.hashOfdata && data.hashOfdata === localHash) {
                if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                if (!core.state.remoteHashHistory.includes(data.hashOfdata)) {
                  core.state.remoteHashHistory.push(data.hashOfdata)
                }
                return
              }

              const passphrase =
                core.SyncManager && core.SyncManager.settings
                  ? core.SyncManager.settings.passphrase
                  : ''
              if (!passphrase) return

              const remoteSnapshotKey = `${syncCode}:${passphrase}:${data.ciphertext}`
              if (self.lastSeenRemoteKey && self.lastSeenRemoteKey === remoteSnapshotKey) {
                return
              }

              const processSnapshot = () => {
                if (self.lastSeenRemoteKey && self.lastSeenRemoteKey === remoteSnapshotKey) {
                  return Promise.resolve()
                }
                const docRef = self.db.collection(COLLECTIONS.WORKSHOP_SYNC).doc(syncCode)
                return resolveFirestoreCiphertext({
                  docRef,
                  parentCiphertext: data.ciphertext,
                  passphrase,
                  E2EE: core.E2EE
                })
                  .then((resolved) => resolved?.payload || null)
                  .then((remotePayload) => {
                    if (!remotePayload) return
                    const currentLocal = core.getPayloadFromState()
                    const currentHash = core.computeDataHash(currentLocal)
                    const remoteHash =
                      data.hashOfdata || core.computeDataHash(remotePayload)
                    const wasLocalDirty = Boolean(
                      core.SyncManager?.buildMergeOptions &&
                        core.SyncManager.buildMergeOptions(currentLocal).localDirty
                    )

                    if (remoteHash) {
                      if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                      if (!core.state.remoteHashHistory.includes(remoteHash)) {
                        core.state.remoteHashHistory.push(remoteHash)
                        if (core.state.remoteHashHistory.length > 50) {
                          core.state.remoteHashHistory.shift()
                        }
                      }
                    }

                    let needsWriteBack = false
                    if (currentHash !== remoteHash) {
                      const mergeOpts = core.SyncManager?.buildMergeOptions
                        ? core.SyncManager.buildMergeOptions(currentLocal)
                        : {}
                      const merged = core.mergeStatePayloads(currentLocal, remotePayload, mergeOpts)
                      const detectedConflicts =
                        mergeOpts.conflictStrategy === 'ask'
                          ? core.detectSyncProfileConflicts(currentLocal, remotePayload, merged, {
                              lastSyncedAt: mergeOpts.lastSyncedAt,
                              localDirty: mergeOpts.localDirty,
                              includeAllFields: true,
                              includeItems: true
                            })
                          : null
                      const mergedHash = core.computeDataHash(merged)
                      if (mergedHash !== currentHash) {
                        core.applyPayloadToState(merged)
                        core.saveState(true)
                        core.emitChange('multi_device_sync', { syncCode, remoteHash })
                      }
                      const appliedHash =
                        mergedHash !== currentHash
                          ? core.computeDataHash(core.getPayloadFromState())
                          : currentHash
                      const computeShared =
                        typeof core.computeSharedDataHash === 'function'
                          ? (p) => core.computeSharedDataHash(p)
                          : (p) => core.computeDataHash(p)
                      needsWriteBack =
                        !detectedConflicts &&
                        computeShared(merged) !== computeShared(remotePayload)
                      if (
                        remotePayload.wrappedShopOwnerKeypair &&
                        core.SyncManager?._captureWrappedOwnerKey
                      ) {
                        core.SyncManager._captureWrappedOwnerKey(remotePayload)
                      }
                      if (detectedConflicts) {
                        core.pendingProfileConflicts = detectedConflicts
                        core.emitChange('profile_conflict', { conflicts: detectedConflicts })
                      } else if (!needsWriteBack && core.SyncManager?.markSyncedNow) {
                        self.lastSyncedHashKey = `${syncCode}:${appliedHash}`
                        core.SyncManager.markSyncedNow()
                      } else if (needsWriteBack && core.SyncManager?.broadcastWriteDebounced) {
                        // Cloud no longer matches our merged state (e.g. a concurrent peer overwrote
                        // Firestore with a stale subset), so invalidate lastSyncedHashKey before
                        // scheduling write-back or broadcastWrite will drop it as a duplicate.
                        self.lastSyncedHashKey = null
                        core.SyncManager.broadcastWriteDebounced(null, 300)
                      }
                    } else {
                      self.lastSyncedHashKey = `${syncCode}:${remoteHash}`
                      if (wasLocalDirty && core.SyncManager?.markSyncedNow) {
                        core.SyncManager.markSyncedNow()
                      }
                    }
                    self.lastSeenRemoteKey = remoteSnapshotKey
                  })
                  .catch((err) => {
                    logger.warn('Firestore live sync decrypt error:', err)
                    if (isWrongPassphraseError(err)) {
                      core.emitChange('sync_error', {
                        target: 'firestore',
                        syncCode,
                        code: 'WRONG_PASSPHRASE',
                        message: formatUserError(err, { kind: 'channel', syncCode })
                      })
                    }
                  })
              }

              const nextIncoming = (self._incomingChain || Promise.resolve()).then(
                processSnapshot,
                processSnapshot
              )
              self._incomingChain = nextIncoming.catch(() => {})
            },
            (err) => {
              logger.warn('Firestore multi-device onSnapshot error:', err)
            }
          )
      })
      .catch((e) => {
        logger.warn('Firestore live sync init warning:', e)
      })
  },

  stopLiveSync() {
    if (this.unsubscribe) {
      this.unsubscribe()
      this.unsubscribe = null
    }
  },
  }
}
