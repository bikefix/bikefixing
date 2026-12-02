import { getServerTimestamp } from './firebaseClient.js'
import { STORAGE_KEYS, COLLECTIONS, SIGNING_CONTRACTS } from '../core/constants.js'
import { formatUserError, isWrongPassphraseError } from '../core/errorMessages.js'
import {
  isChunkedManifest,
  prepareFirestoreCiphertext,
  resolveFirestoreCiphertext
} from './firestoreChunking.js'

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
    let code = localStorage.getItem(STORAGE_KEYS.SYNC_CODE)
    if (!code) {
      code = generateRandomSyncCode()
      try {
        localStorage.setItem(STORAGE_KEYS.SYNC_CODE, code)
      } catch (e) {
        // ignore
      }
    }
    return code
  },

  getExistingSyncCode() {
    if (typeof localStorage === 'undefined') return ''
    return localStorage.getItem(STORAGE_KEYS.SYNC_CODE) || ''
  },

  setSyncCode(newCode) {
    if (!newCode) return ''
    const prevCode = this.getExistingSyncCode()
    const formatted = String(newCode).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '')
    if (formatted) {
      if (formatted !== prevCode) {
        this.lastSentCiphertext = null
        if (core.state) {
          core.state.remoteHashHistory = []
        }
      }
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.SYNC_CODE, formatted)
        } catch (e) {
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

  uploadBackup(encryptedText, options = {}) {
    const self = this
    const syncCode = String(self.getSyncCode() || '').trim().toUpperCase()
    if (!encryptedText || !encryptedText.startsWith('ENC:')) {
      return Promise.reject(
        new Error(
          'Zero-bypass encryption error: Outbound cloud payload must be AES-256-GCM encrypted with your Master Passphrase.'
        )
      )
    }

    const currentPayload = core.getPayloadFromState()
    const currentDataHash = core.computeDataHash(currentPayload)

    return self.init().then(() => {
      const docRef = self.db.collection(COLLECTIONS.WORKSHOP_SYNC).doc(syncCode)
      const passphrase =
        core.SyncManager && core.SyncManager.settings
          ? core.SyncManager.settings.passphrase
          : ''
      if (!passphrase) {
        return Promise.reject(new Error('Master Passphrase is required for cloud upload.'))
      }

      return Promise.all([
        docRef.get(),
        core.CryptoKeys.getOrCreateUserKeyPair(),
        core.CryptoKeys.sha256Hex(SIGNING_CONTRACTS.workshopSyncAuthInput(syncCode, passphrase))
      ]).then(([doc, userKey, channelAuthHash]) => {
        core.CLIENT_ID = userKey.publicKeyBase64
        const remoteData = doc && doc.exists && doc.data() ? doc.data() : null

        const performUpload = ({ isOwnerWrite, existingOwner, existingAllowed }) => {
          const serverTs = getServerTimestamp()
          return prepareFirestoreCiphertext({
            docRef,
            fullCiphertext: encryptedText,
            passphrase,
            dataHash: currentDataHash,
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
              if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
              if (currentDataHash && !core.state.remoteHashHistory.includes(currentDataHash)) {
                core.state.remoteHashHistory.push(currentDataHash)
                if (core.state.remoteHashHistory.length > 50) {
                  core.state.remoteHashHistory.shift()
                }
              }
            }
            const sigPayload = SIGNING_CONTRACTS.workshopSyncWrite(
              syncCode,
              prepared.parentCiphertext,
              currentDataHash
            )
            return core.CryptoKeys.signPayload(userKey.privateKey, sigPayload).then((signature) => {
              const ownerPublicKey = isOwnerWrite ? userKey.publicKeyBase64 : existingOwner
              const writeDoc = {
                ciphertext: prepared.parentCiphertext,
                chunked: prepared.chunked,
                chunkPrefix: prepared.chunkPrefix || '',
                chunkCount: prepared.chunkCount,
                updatedAt: serverTs,
                hashOfdata: currentDataHash,
                writerPublicKey: userKey.publicKeyBase64,
                signature,
                ownerPublicKey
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
          return core.E2EE.decrypt(remoteData.ciphertext, passphrase)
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
              if (remoteHash && remoteHash === currentDataHash) {
                return Promise.resolve()
              }
              const existingOwner = String(remoteData.ownerPublicKey || '').trim()
              const existingAllowed = Array.isArray(remoteData.allowedPublicKeys)
                ? [...remoteData.allowedPublicKeys]
                : []
              const isOwnerWrite = !existingOwner || existingOwner === userKey.publicKeyBase64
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

              return authStep.then(() =>
                performUpload({ isOwnerWrite, existingOwner, existingAllowed })
              )
            })
        }
        return performUpload({ isOwnerWrite: true, existingOwner: '', existingAllowed: [] })
      })
    })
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
                console.warn(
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

              const docRef = self.db.collection(COLLECTIONS.WORKSHOP_SYNC).doc(syncCode)
              resolveFirestoreCiphertext({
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

                  if (remoteHash) {
                    if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                    if (!core.state.remoteHashHistory.includes(remoteHash)) {
                      core.state.remoteHashHistory.push(remoteHash)
                      if (core.state.remoteHashHistory.length > 50) {
                        core.state.remoteHashHistory.shift()
                      }
                    }
                  }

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
                    if (
                      remotePayload.shopOwnerKeypair &&
                      core.SyncManager?._maybeAdoptSyncedShopOwnerKey
                    ) {
                      core.SyncManager._maybeAdoptSyncedShopOwnerKey(
                        remotePayload,
                        currentLocal
                      ).catch(() => {})
                    }
                    if (detectedConflicts) {
                      core.pendingProfileConflicts = detectedConflicts
                      core.emitChange('profile_conflict', { conflicts: detectedConflicts })
                    } else if (core.SyncManager?.markSyncedNow) {
                      core.SyncManager.markSyncedNow()
                    }
                  }
                })
                .catch((err) => {
                  console.warn('Firestore live sync decrypt error:', err)
                  if (isWrongPassphraseError(err)) {
                    core.emitChange('sync_error', {
                      target: 'firestore',
                      syncCode,
                      code: 'WRONG_PASSPHRASE',
                      message: formatUserError(err, { kind: 'channel', syncCode })
                    })
                  }
                })
            },
            (err) => {
              console.warn('Firestore multi-device onSnapshot error:', err)
            }
          )
      })
      .catch((e) => {
        console.warn('Firestore live sync init warning:', e)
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
