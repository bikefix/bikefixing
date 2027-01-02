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

function generateRandomSyncCode(prefix = 'HAB') {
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
  return `${prefix}-${part1}-${part2}`
}

function getChannelConfigs(core) {
  return {
    workshop: {
      scope: 'workshop',
      collection: COLLECTIONS.WORKSHOP_SYNC,
      codePrefix: 'HAB',
      codeKey: STORAGE_KEYS.SYNC_CODE,
      legacyCodeKey: LEGACY_STORAGE_KEYS.SYNC_CODE,
      authFn: 'authorizeWorkshopSyncDevice',
      revokeFn: 'revokeWorkshopSyncDevice',
      authInputContract: SIGNING_CONTRACTS.workshopSyncAuthInput,
      authorizeContract: SIGNING_CONTRACTS.authorizeWorkshopSyncDevice,
      revokeContract: SIGNING_CONTRACTS.revokeWorkshopSyncDevice,
      writeContract: SIGNING_CONTRACTS.workshopSyncWrite,
      chunkContract: SIGNING_CONTRACTS.workshopSyncChunk,
      label: 'workshop sync',
      getDomainPayload: () =>
        typeof core.getWorkshopPayload === 'function'
          ? core.getWorkshopPayload()
          : core.getPayloadFromState(),
      applyDomainPayload: (p) =>
        typeof core.applyWorkshopPayload === 'function'
          ? core.applyWorkshopPayload(p)
          : core.applyPayloadToState(p),
      saveDomain: (skip) =>
        typeof core.saveDomainState === 'function'
          ? core.saveDomainState('workshop', skip)
          : core.saveState(skip),
      getDomainState: () => core.workshopState || core.state,
      getSyncChannel: () =>
        typeof core.SyncManager?.getChannel === 'function'
          ? core.SyncManager.getChannel('workshop')
          : core.SyncManager,
      supportsLan: true
    },
    rider: {
      scope: 'rider',
      collection: COLLECTIONS.RIDER_SYNC,
      codePrefix: 'RDR',
      codeKey: STORAGE_KEYS.RIDER_SYNC_CODE,
      legacyCodeKey: '',
      authFn: 'authorizeRiderSyncDevice',
      revokeFn: 'revokeRiderSyncDevice',
      authInputContract: SIGNING_CONTRACTS.riderSyncAuthInput,
      authorizeContract: SIGNING_CONTRACTS.authorizeRiderSyncDevice,
      revokeContract: SIGNING_CONTRACTS.revokeRiderSyncDevice,
      writeContract: SIGNING_CONTRACTS.riderSyncWrite,
      chunkContract: SIGNING_CONTRACTS.riderSyncChunk,
      label: 'rider sync',
      getDomainPayload: () =>
        typeof core.getRiderPayload === 'function'
          ? core.getRiderPayload()
          : core.getPayloadFromState(),
      applyDomainPayload: (p) =>
        typeof core.applyRiderPayload === 'function'
          ? core.applyRiderPayload(p)
          : core.applyPayloadToState(p),
      saveDomain: (skip) =>
        typeof core.saveDomainState === 'function'
          ? core.saveDomainState('rider', skip)
          : core.saveState(skip),
      getDomainState: () => core.riderState || core.state,
      getSyncChannel: () =>
        typeof core.SyncManager?.getChannel === 'function'
          ? core.SyncManager.getChannel('rider')
          : core.SyncManager,
      supportsLan: false
    }
  }
}

function createChannelController(core, target, cfg) {
  const activeScope = () =>
    typeof core.getActiveDomain === 'function' && core.getActiveDomain() === 'rider'
      ? 'rider'
      : 'workshop'
  const pushRemoteHash = (hash) => {
    if (!hash) return
    const st = cfg.getDomainState()
    if (!st) return
    if (!Array.isArray(st.remoteHashHistory)) st.remoteHashHistory = []
    if (!st.remoteHashHistory.includes(hash)) {
      st.remoteHashHistory.push(hash)
      if (st.remoteHashHistory.length > 50) st.remoteHashHistory.shift()
    }
  }

  const channel = {
    scope: cfg.scope,
    collection: cfg.collection,
    unsubscribe: null,
    lastSentCiphertext: null,
    lastSeenRemoteKey: null,
    lastSyncedHashKey: null,
    _uploadChain: null,
    _incomingChain: null,

    getSyncCode() {
      if (typeof localStorage === 'undefined') return `${cfg.codePrefix}-DEFAULT`
      let code =
        localStorage.getItem(cfg.codeKey) ||
        (cfg.legacyCodeKey ? localStorage.getItem(cfg.legacyCodeKey) : '')
      if (!code) {
        code = generateRandomSyncCode(cfg.codePrefix)
        try {
          localStorage.setItem(cfg.codeKey, code)
        } catch {
          // ignore
        }
      }
      return code
    },

    getExistingSyncCode() {
      if (typeof localStorage === 'undefined') return ''
      return (
        localStorage.getItem(cfg.codeKey) ||
        (cfg.legacyCodeKey ? localStorage.getItem(cfg.legacyCodeKey) : '') ||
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
          const st = cfg.getDomainState()
          if (st) st.remoteHashHistory = []
        }
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(cfg.codeKey, formatted)
          } catch {
            // ignore
          }
        }
        const syncChan = cfg.getSyncChannel()
        if (
          syncChan &&
          typeof syncChan.isTargetEnabled === 'function' &&
          syncChan.isTargetEnabled('firestore')
        ) {
          this.startLiveSync()
        }
      }
      return formatted
    },

    generateNewSyncCode() {
      return this.setSyncCode(generateRandomSyncCode(cfg.codePrefix))
    },

    validateChannelAccess(syncCode, passphrase) {
      if (!syncCode) {
        return Promise.reject(new Error('No Sync Code provided.'))
      }
      if (!passphrase || !String(passphrase).trim()) {
        return Promise.reject(new Error('Master Passphrase is required to validate channel.'))
      }

      return target
        .init()
        .then(() => target.db.collection(cfg.collection).doc(syncCode).get())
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
      return target
        .init()
        .then(() => target.db.collection(cfg.collection).doc(cleanCode).get())
        .then((doc) => {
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
      const syncChan = cfg.getSyncChannel()
      const normalizedRecovery =
        typeof syncChan?.normalizeRecoveryCode === 'function'
          ? syncChan.normalizeRecoveryCode(recoveryCode)
          : String(recoveryCode || '').replace(/\D/g, '')
      if (!cleanCode || !cleanTarget) {
        return Promise.reject(new Error('A Sync Code and target device key are required.'))
      }
      if (!normalizedRecovery) {
        return Promise.reject(new Error('The Recovery Code is required to revoke a device.'))
      }
      return core.CryptoKeys.getOrCreateUserKeyPair().then((ownerKey) =>
        core.CryptoKeys.sha256Hex(normalizedRecovery).then((recoveryHash) => {
          const payload = cfg.revokeContract(cleanCode, cleanTarget, recoveryHash)
          return core.CryptoKeys.signPayload(ownerKey.privateKey, payload).then((signature) =>
            core
              .callCloudFunction(cfg.revokeFn, {
                syncCode: cleanCode,
                targetPublicKey: cleanTarget,
                recoveryKeyHash: recoveryHash,
                ownerPublicKey: ownerKey.publicKeyBase64,
                signature
              })
              .then((result) => {
                if (
                  cfg.supportsLan &&
                  syncChan &&
                  typeof syncChan.isTargetEnabled === 'function' &&
                  syncChan.isTargetEnabled('localLan') &&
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

      const hasPrecomputedHash =
        Boolean(options.dataHash) &&
        options.stateRev !== undefined &&
        options.stateRev === (core._mutationRev || 0)
      const initialRev = core._mutationRev || 0
      const initialDataHash = hasPrecomputedHash
        ? options.dataHash
        : core.computeDataHash(cfg.getDomainPayload())
      const syncChan = cfg.getSyncChannel()

      const runUpload = async () => {
        const syncCode = String(self.getSyncCode() || '').trim().toUpperCase()
        let currentRev = core._mutationRev || 0
        let currentDataHash = initialDataHash
        let currentPayload = null
        if (currentRev !== initialRev) {
          currentPayload = cfg.getDomainPayload()
          currentDataHash = core.computeDataHash(currentPayload)
        }
        const passphrase = syncChan?.settings?.passphrase || ''
        if (!passphrase) {
          throw new Error('Master Passphrase is required for cloud upload.')
        }

        let outboundCiphertext = encryptedText
        if (!options.forcePassphraseRotation && currentDataHash !== initialDataHash) {
          const enriched =
            cfg.scope === 'workshop' &&
            typeof syncChan?._attachEncryptedOwnerKeyIfShop === 'function'
              ? await syncChan._attachEncryptedOwnerKeyIfShop(currentPayload)
              : currentPayload
          outboundCiphertext = await core.E2EE.encrypt(enriched, passphrase)
        }

        await target.init()
        const docRef = target.db.collection(cfg.collection).doc(syncCode)
        return Promise.all([
          docRef.get(),
          core.CryptoKeys.getOrCreateUserKeyPair(),
          core.CryptoKeys.sha256Hex(cfg.authInputContract(syncCode, passphrase))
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
            if (
              !overrideCiphertext &&
              !options.forcePassphraseRotation &&
              (core._mutationRev || 0) !== currentRev
            ) {
              const latestStatePayload = cfg.getDomainPayload()
              const latestStateHash = core.computeDataHash(latestStatePayload)
              currentRev = core._mutationRev || 0
              if (latestStateHash && latestStateHash !== hashToWrite) {
                const enrichedLatest =
                  cfg.scope === 'workshop' &&
                  typeof syncChan?._attachEncryptedOwnerKeyIfShop === 'function'
                    ? await syncChan._attachEncryptedOwnerKeyIfShop(latestStatePayload)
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
                  cfg.chunkContract(syncCode, chunkId, chunkCipher)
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
                pushRemoteHash(hashToWrite)
              }
              const sigPayload = cfg.writeContract(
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
                  syncChan && typeof syncChan.getRecoveryCodeHash === 'function'
                    ? syncChan.getRecoveryCodeHash()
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
                    new Error(`Only the ${cfg.scope} channel owner can rotate the encryption passphrase.`)
                  )
                }
                if (existingRevoked.includes(userKey.publicKeyBase64)) {
                  const err = new Error('This device key has been revoked from this sync channel.')
                  err.code = 'UNAUTHORIZED'
                  return Promise.reject(err)
                }
                const localRecoveryHash =
                  syncChan && typeof syncChan.getRecoveryCodeHash === 'function'
                    ? syncChan.getRecoveryCodeHash()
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
                      cfg.authorizeContract(syncCode, channelAuthHash)
                    ).then((authSig) =>
                      core.callCloudFunction(
                        cfg.authFn,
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
                  const st = cfg.getDomainState()
                  const remoteAlreadySeen = Boolean(
                    remoteHash &&
                      Array.isArray(st?.remoteHashHistory) &&
                      st.remoteHashHistory.includes(remoteHash)
                  )
                  const mergePeerAndUpload = (peerPayload, allowedKeysOverride = existingAllowed) => {
                    if (!peerPayload) {
                      return performUpload({
                        isOwnerWrite,
                        existingOwner,
                        existingAllowed: allowedKeysOverride
                      })
                    }
                    pushRemoteHash(remoteHash)
                    const latestLocal = cfg.getDomainPayload()
                    const latestLocalHash = core.computeDataHash(latestLocal)
                    const mergeOpts = {
                      ...(syncChan?.buildMergeOptions ? syncChan.buildMergeOptions(latestLocal) : {}),
                      domain: cfg.scope
                    }
                    const merged = core.mergeStatePayloads(latestLocal, peerPayload, mergeOpts)
                    const mergedHash = core.computeDataHash(merged)
                    if (mergedHash !== latestLocalHash) {
                      cfg.applyDomainPayload(merged)
                      cfg.saveDomain(true)
                      core.emitChange('multi_device_sync', {
                        domain: cfg.scope,
                        syncCode,
                        remoteHash
                      })
                    }
                    const appliedPayload = cfg.getDomainPayload()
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
                      cfg.scope === 'workshop' &&
                      typeof syncChan?._attachEncryptedOwnerKeyIfShop === 'function'
                        ? syncChan._attachEncryptedOwnerKeyIfShop(appliedPayload)
                        : Promise.resolve(appliedPayload)
                    return enrichPromise
                      .then((enriched) => core.E2EE.encrypt(enriched, passphrase))
                      .then((reEncrypted) =>
                        performUpload({
                          isOwnerWrite,
                          existingOwner,
                          existingAllowed: allowedKeysOverride,
                          overrideCiphertext: reEncrypted,
                          overrideDataHash: appliedHash
                        })
                      )
                  }

                  if (isAlreadyAuthorized) {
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
                      return resolvePeerPromise.then((peerPayload) =>
                        mergePeerAndUpload(peerPayload, existingAllowed)
                      )
                    }
                    return performUpload({ isOwnerWrite, existingOwner, existingAllowed })
                  }

                  return docRef.get().then((freshSnap) => {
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
                    }).then((resolved) =>
                      mergePeerAndUpload(resolved?.payload || null, freshAllowed)
                    )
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
      const syncChan = cfg.getSyncChannel()
      return target.init().then(() => {
        const docRef = target.db.collection(cfg.collection).doc(syncCode)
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
              pushRemoteHash(data.hashOfdata)
            }
            const passphrase = syncChan?.settings?.passphrase || ''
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
      const syncChan = cfg.getSyncChannel()
      if (self.unsubscribe) {
        self.unsubscribe()
        self.unsubscribe = null
      }

      return target
        .init()
        .then(() => {
          self.unsubscribe = target.db
            .collection(cfg.collection)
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
                    `Unencrypted live Firestore ${cfg.label} payload rejected by zero-knowledge policy.`
                  )
                  return
                }

                const localPayload = cfg.getDomainPayload()
                const localHash = core.computeDataHash(localPayload)
                if (data.hashOfdata && data.hashOfdata === localHash) {
                  pushRemoteHash(data.hashOfdata)
                  return
                }

                const passphrase = syncChan?.settings?.passphrase || ''
                if (!passphrase) return

                const remoteSnapshotKey = `${syncCode}:${passphrase}:${data.ciphertext}`
                if (self.lastSeenRemoteKey && self.lastSeenRemoteKey === remoteSnapshotKey) {
                  return
                }

                const processSnapshot = () => {
                  if (self.lastSeenRemoteKey && self.lastSeenRemoteKey === remoteSnapshotKey) {
                    return Promise.resolve()
                  }
                  const docRef = target.db.collection(cfg.collection).doc(syncCode)
                  return resolveFirestoreCiphertext({
                    docRef,
                    parentCiphertext: data.ciphertext,
                    passphrase,
                    E2EE: core.E2EE
                  })
                    .then((resolved) => resolved?.payload || null)
                    .then((remotePayload) => {
                      if (!remotePayload) return
                      const currentLocal = cfg.getDomainPayload()
                      const currentHash = core.computeDataHash(currentLocal)
                      const remoteHash =
                        data.hashOfdata || core.computeDataHash(remotePayload)
                      const wasLocalDirty = Boolean(
                        syncChan?.buildMergeOptions &&
                          syncChan.buildMergeOptions(currentLocal).localDirty
                      )
                      pushRemoteHash(remoteHash)

                      let needsWriteBack = false
                      if (currentHash !== remoteHash) {
                        const mergeOpts = {
                          ...(syncChan?.buildMergeOptions
                            ? syncChan.buildMergeOptions(currentLocal)
                            : {}),
                          domain: cfg.scope
                        }
                        const merged = core.mergeStatePayloads(
                          currentLocal,
                          remotePayload,
                          mergeOpts
                        )
                        const detectedConflicts =
                          cfg.scope === 'workshop' && mergeOpts.conflictStrategy === 'ask'
                            ? core.detectSyncProfileConflicts(currentLocal, remotePayload, merged, {
                                lastSyncedAt: mergeOpts.lastSyncedAt,
                                localDirty: mergeOpts.localDirty,
                                includeAllFields: true,
                                includeItems: true
                              })
                            : null
                        const mergedHash = core.computeDataHash(merged)
                        if (mergedHash !== currentHash) {
                          cfg.applyDomainPayload(merged)
                          cfg.saveDomain(true)
                          core.emitChange('multi_device_sync', {
                            domain: cfg.scope,
                            syncCode,
                            remoteHash
                          })
                        }
                        const appliedHash =
                          mergedHash !== currentHash
                            ? core.computeDataHash(cfg.getDomainPayload())
                            : currentHash
                        const computeShared =
                          typeof core.computeSharedDataHash === 'function'
                            ? (p) => core.computeSharedDataHash(p)
                            : (p) => core.computeDataHash(p)
                        needsWriteBack =
                          !detectedConflicts &&
                          computeShared(merged) !== computeShared(remotePayload)
                        if (
                          cfg.scope === 'workshop' &&
                          remotePayload.wrappedShopOwnerKeypair &&
                          syncChan?._captureWrappedOwnerKey
                        ) {
                          syncChan._captureWrappedOwnerKey(remotePayload)
                        }
                        if (detectedConflicts) {
                          core.pendingProfileConflicts = detectedConflicts
                          core.emitChange('profile_conflict', { conflicts: detectedConflicts })
                        } else if (!needsWriteBack && syncChan?.markSyncedNow) {
                          self.lastSyncedHashKey = `${syncCode}:${appliedHash}`
                          syncChan.markSyncedNow()
                        } else if (needsWriteBack) {
                          self.lastSyncedHashKey = null
                          const targetMgr =
                            cfg.scope === activeScope() && core.SyncManager
                              ? core.SyncManager
                              : syncChan
                          if (typeof targetMgr?.broadcastWriteDebounced === 'function') {
                            targetMgr.broadcastWriteDebounced(null, 300)
                          }
                        }
                      } else {
                        self.lastSyncedHashKey = `${syncCode}:${remoteHash}`
                        if (wasLocalDirty && syncChan?.markSyncedNow) {
                          syncChan.markSyncedNow()
                        }
                      }
                      self.lastSeenRemoteKey = remoteSnapshotKey
                    })
                    .catch((err) => {
                      logger.warn(`Firestore live ${cfg.label} decrypt error:`, err)
                      if (isWrongPassphraseError(err)) {
                        core.emitChange('sync_error', {
                          target: 'firestore',
                          domain: cfg.scope,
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
                logger.warn(`Firestore multi-device ${cfg.label} onSnapshot error:`, err)
              }
            )
        })
        .catch((e) => {
          logger.warn(`Firestore live ${cfg.label} init warning:`, e)
        })
    },

    stopLiveSync() {
      if (this.unsubscribe) {
        this.unsubscribe()
        this.unsubscribe = null
      }
    }
  }

  return channel
}

export function createFirestoreBackupMethods(core) {
  let channels = null
  const ensureChannels = (fallbackTarget) => {
    const target = core.SyncTargets?.Firestore || fallbackTarget
    if (!channels && target && typeof target.init === 'function') {
      const cfgs = getChannelConfigs(core)
      channels = {
        workshop: createChannelController(core, target, cfgs.workshop),
        rider: createChannelController(core, target, cfgs.rider)
      }
    }
    return channels
  }
  const activeScope = () =>
    typeof core.getActiveDomain === 'function' && core.getActiveDomain() === 'rider'
      ? 'rider'
      : 'workshop'

  return {
    getChannel(scope = null) {
      const chs = ensureChannels(this)
      return scope === 'rider' ? chs.rider : scope === 'workshop' ? chs.workshop : chs[activeScope()]
    },
    getSyncCode(scope = null) {
      return this.getChannel(scope).getSyncCode()
    },
    getExistingSyncCode(scope = null) {
      return this.getChannel(scope).getExistingSyncCode()
    },
    setSyncCode(newCode, scope = null) {
      return this.getChannel(scope).setSyncCode(newCode)
    },
    generateNewSyncCode(scope = null) {
      return this.getChannel(scope).generateNewSyncCode()
    },
    validateChannelAccess(syncCode, passphrase, scope = null) {
      return this.getChannel(scope).validateChannelAccess(syncCode, passphrase)
    },
    getWorkshopDeviceStatus(syncCode = '', scope = null) {
      return this.getChannel(scope).getWorkshopDeviceStatus(syncCode)
    },
    revokeWorkshopDevice(targetPublicKey, recoveryCode, scope = null) {
      return this.getChannel(scope).revokeWorkshopDevice(targetPublicKey, recoveryCode)
    },
    uploadBackup(encryptedText, options = {}) {
      return this.getChannel(options.scope || null).uploadBackup(encryptedText, options)
    },
    downloadBackup(scope = null) {
      return this.getChannel(scope).downloadBackup()
    },
    startLiveSync(scope = null) {
      return this.getChannel(scope).startLiveSync()
    },
    stopLiveSync(scope = null) {
      return this.getChannel(scope).stopLiveSync()
    },
    stopAllLiveSyncs() {
      const chs = ensureChannels(this)
      const active = activeScope()
      if (typeof this.stopLiveSync === 'function') {
        this.stopLiveSync()
      }
      if (active === 'rider') chs.workshop.stopLiveSync()
      else chs.rider.stopLiveSync()
    }
  }
}
