import { getServerTimestamp } from './firebaseClient.js'
import { STATUSES, getStatus } from '../core/geoPricing.js'
import { COLLECTIONS, STORAGE_KEYS, SIGNING_CONTRACTS } from '../core/constants.js'
import {
  prepareFirestoreCiphertext,
  resolveFirestoreCiphertext
} from './firestoreChunking.js'
import { logger } from '../core/logger.js'

let cachedDirtyRaw = null
let cachedDirtyIds = null

function readDirtySharedJobIds() {
  if (typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DIRTY_SHARED_JOBS) || ''
    if (raw === cachedDirtyRaw && Array.isArray(cachedDirtyIds)) {
      return cachedDirtyIds.slice()
    }
    const parsed = raw ? JSON.parse(raw) : []
    const clean = Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string' && id) : []
    cachedDirtyRaw = raw
    cachedDirtyIds = clean
    return clean.slice()
  } catch {
    return []
  }
}

function writeDirtySharedJobIds(ids) {
  if (typeof localStorage === 'undefined') return
  try {
    const unique = Array.from(new Set((ids || []).filter((id) => typeof id === 'string' && id)))
    if (unique.length === 0) {
      localStorage.removeItem(STORAGE_KEYS.DIRTY_SHARED_JOBS)
      cachedDirtyRaw = ''
      cachedDirtyIds = []
    } else {
      const raw = JSON.stringify(unique)
      localStorage.setItem(STORAGE_KEYS.DIRTY_SHARED_JOBS, raw)
      cachedDirtyRaw = raw
      cachedDirtyIds = unique
    }
  } catch {
    // ignore storage errors
  }
}

function markSharedJobDirty(habitId) {
  if (!habitId) return
  const list = readDirtySharedJobIds()
  if (!list.includes(habitId)) {
    list.push(habitId)
    writeDirtySharedJobIds(list)
  }
}

function clearSharedJobDirty(habitId) {
  if (!habitId) return
  const list = readDirtySharedJobIds()
  if (list.includes(habitId)) {
    writeDirtySharedJobIds(list.filter((id) => id !== habitId))
  }
}

export function createFirestoreSharedJobMethods(core) {
  return {
  getDirtySharedJobIds() {
    return readDirtySharedJobIds()
  },

  flushDirtySharedJobs() {
    const dirtyIds = readDirtySharedJobIds()
    if (dirtyIds.length === 0 || !core.state || !Array.isArray(core.state.jobs)) {
      return Promise.resolve({ attempted: 0, flushed: 0 })
    }
    const self = this
    let flushed = 0
    const jobsToSync = dirtyIds
      .map((id) => core.state.jobs.find((h) => h.id === id))
      .filter(
        (h) =>
          h &&
          h.sharing &&
          h.sharing.enabled &&
          !h.sharing.readOnly &&
          !(
            typeof core.isSharedJobUploadBlockedForCurrentRole === 'function' &&
            core.isSharedJobUploadBlockedForCurrentRole(h)
          )
      )
    return Promise.all(
      jobsToSync.map((job) =>
        self
          .uploadPerHabitBackup(job, true)
          .then(() => {
            flushed += 1
          })
          .catch(() => {})
      )
    ).then(() => ({ attempted: jobsToSync.length, flushed }))
  },

  _clearPerHabitDebounce(habitId) {
    if (this.perHabitDebounceTimers && this.perHabitDebounceTimers[habitId]) {
      clearTimeout(this.perHabitDebounceTimers[habitId])
      delete this.perHabitDebounceTimers[habitId]
    }
    if (this.perHabitDebounceResolvers && this.perHabitDebounceResolvers[habitId]) {
      const pendingResolve = this.perHabitDebounceResolvers[habitId]
      delete this.perHabitDebounceResolvers[habitId]
      pendingResolve(null)
    }
  },

  uploadPerHabitBackupDebounced(habit, delayMs = 600, options = {}) {
    if (!habit || !habit.id) return Promise.resolve(null)
    if (
      typeof core.isSharedJobUploadBlockedForCurrentRole === 'function' &&
      core.isSharedJobUploadBlockedForCurrentRole(habit, options)
    ) {
      this._clearPerHabitDebounce(habit.id)
      clearSharedJobDirty(habit.id)
      return Promise.resolve(null)
    }
    if (habit.sharing && habit.sharing.enabled && !habit.sharing.readOnly) {
      markSharedJobDirty(habit.id)
    }
    const self = this
    const habitId = habit.id

    // Resolve any superseded debounced promise immediately so callers awaiting saveJob() never deadlock.
    self._clearPerHabitDebounce(habitId)

    return new Promise((resolve) => {
      if (!self.perHabitDebounceResolvers) self.perHabitDebounceResolvers = {}
      self.perHabitDebounceResolvers[habitId] = resolve
      self.perHabitDebounceTimers[habitId] = setTimeout(() => {
        delete self.perHabitDebounceTimers[habitId]
        if (
          self.perHabitDebounceResolvers &&
          self.perHabitDebounceResolvers[habitId] === resolve
        ) {
          delete self.perHabitDebounceResolvers[habitId]
        }
        const freshHabit =
          (core.state && Array.isArray(core.state.jobs)
            ? core.state.jobs.find((h) => h.id === habitId)
            : null) || habit
        self
          .uploadPerHabitBackup(freshHabit, false, options)
          .then(resolve)
          .catch((err) => {
            if (err?.message !== 'Firestore not available in unit test environment') {
              logger.warn('[uploadPerHabitBackupDebounced] error:', err)
            }
            resolve(null)
          })
      }, delayMs)
    })
  },

  uploadPerHabitBackup(habit, forceUpload = false, options = {}) {
    if (!habit || !habit.sharing || !habit.sharing.enabled) return Promise.resolve(null)
    if (
      habit.sharing.readOnly === true ||
      (typeof core.isSharedJobUploadBlockedForCurrentRole === 'function' &&
        core.isSharedJobUploadBlockedForCurrentRole(habit, options))
    ) {
      clearSharedJobDirty(habit.id)
      return Promise.resolve(null)
    }

    const docId = String(habit.sharing.docId || habit.sharing.collection || '').trim()
    let passphrase = String(habit.sharing.password || '').trim()
    if (!passphrase) {
      passphrase = core.generateRandomPassword(16)
      habit.sharing.password = passphrase
    }
    if (!docId || !passphrase) return Promise.resolve(null)

    const self = this
    if (self._inFlightUploadPromises[docId]) {
      return self._inFlightUploadPromises[docId].then(() =>
        self.uploadPerHabitBackup(habit, forceUpload, options)
      )
    }

    const payload = core.getPerHabitPayload(habit)
    const dataHash = core.computeDataHash(payload)

    if (
      !forceUpload &&
      habit._lastUploadedDataHash &&
      habit._lastUploadedDataHash === dataHash
    ) {
      clearSharedJobDirty(habit.id)
      return Promise.resolve(null)
    }

    markSharedJobDirty(habit.id)
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return Promise.resolve({ queuedOffline: true, docId })
    }

    let cipher = ''
    let userKey = null

    const uploadPromise = self
      .init()
      .then(() => core.E2EE.encrypt(payload, passphrase))
      .then((encryptedCipher) => {
        if (!encryptedCipher || !encryptedCipher.startsWith('ENC:')) {
          throw new Error(
            'Zero-bypass encryption error: Outbound shared job payload must be AES-256-GCM encrypted.'
          )
        }
        cipher = encryptedCipher
        return core.CryptoKeys.getOrCreateUserKeyPair()
      })
      .then((keyPairResult) => {
        userKey = keyPairResult
        core.CLIENT_ID = userKey.publicKeyBase64
        const docRef = self.db.collection(COLLECTIONS.SHARED_JOBS).doc(docId)
        return docRef.get().then((snap) => {
          const existingData = snap && snap.exists ? snap.data() : null
          if (
            !forceUpload &&
            existingData &&
            existingData.hashOfdata &&
            existingData.hashOfdata === dataHash
          ) {
            habit._lastUploadedDataHash = dataHash
            clearSharedJobDirty(habit.id)
            return null
          }
          const ownerKey =
            existingData && existingData.ownerPublicKey
              ? existingData.ownerPublicKey
              : habit.sharing.ownerPublicKey || userKey.publicKeyBase64
          const isOwnerWrite = !existingData || ownerKey === userKey.publicKeyBase64
          const allowed =
            existingData && Array.isArray(existingData.allowedPublicKeys)
              ? [...existingData.allowedPublicKeys]
              : Array.isArray(habit.sharing.allowedPublicKeys)
                ? [...habit.sharing.allowedPublicKeys]
                : []

          const needsEditorRegistration =
            Boolean(existingData) &&
            !allowed.includes(userKey.publicKeyBase64) &&
            ownerKey !== userKey.publicKeyBase64

          const ensureEditorAuthPromise = needsEditorRegistration
            ? !habit.sharing.readOnly && habit.sharing.editorSecret
              ? self
                  .registerUserPublicKeyForChat(docId, passphrase, {
                    mode: 'editor',
                    editorSecret: habit.sharing.editorSecret
                  })
                  .then((regRes) => {
                    if (!regRes || !regRes.success) {
                      clearSharedJobDirty(habit.id)
                      return Promise.reject(
                        new Error(
                          'Cannot update shared job: Your device key is not an authorized editor.'
                        )
                      )
                    }
                    if (!allowed.includes(userKey.publicKeyBase64)) {
                      allowed.push(userKey.publicKeyBase64)
                    }
                    return true
                  })
              : (() => {
                  clearSharedJobDirty(habit.id)
                  return Promise.reject(
                    new Error(
                      'Cannot update shared job: Your device key is not an authorized editor.'
                    )
                  )
                })()
            : Promise.resolve(true)

          return ensureEditorAuthPromise.then(() => {
            if (isOwnerWrite && !habit.sharing.editorSecret) {
              habit.sharing.editorSecret = core.generateRandomPassword(16)
            }

            const updatedAllowed = [...allowed]
            if (isOwnerWrite) {
              if (ownerKey && !updatedAllowed.includes(ownerKey)) updatedAllowed.push(ownerKey)
              if (userKey.publicKeyBase64 && !updatedAllowed.includes(userKey.publicKeyBase64)) {
                updatedAllowed.push(userKey.publicKeyBase64)
              }
              const targetShopPk = String(habit.shopPublicKey || '').trim()
              if (targetShopPk && !updatedAllowed.includes(targetShopPk)) {
                updatedAllowed.push(targetShopPk)
              }
            }

            const serverTs = getServerTimestamp()
            const authHashPromise = isOwnerWrite
              ? Promise.all([
                  core.CryptoKeys.sha256Hex(
                    SIGNING_CONTRACTS.sharedJobChatAuthInput(docId, passphrase)
                  ),
                  habit.sharing.editorSecret
                    ? core.CryptoKeys.sha256Hex(
                        SIGNING_CONTRACTS.sharedJobEditorAuthInput(
                          docId,
                          habit.sharing.editorSecret
                        )
                      )
                    : Promise.resolve('')
                ])
              : Promise.resolve(['', ''])

            return authHashPromise.then(([chatAuthHash, editorAuthHash]) =>
              prepareFirestoreCiphertext({
                docRef,
                fullCiphertext: cipher,
                passphrase,
                dataHash,
                E2EE: core.E2EE,
                serverTs,
                signChunk: (chunkId, chunkCipher) =>
                  core.CryptoKeys.signPayload(
                    userKey.privateKey,
                    `${docId}:chunk:${chunkId}:${chunkCipher}`
                  ).then((chunkSig) => ({
                    writerPublicKey: userKey.publicKeyBase64,
                    signature: chunkSig
                  }))
              }).then((prepared) => {
                const payloadString = `${docId}:${prepared.parentCiphertext}:${dataHash}`
                return core.CryptoKeys.signPayload(userKey.privateKey, payloadString).then(
                  (signature) => {
                    const writeDoc = {
                      ciphertext: prepared.parentCiphertext,
                      chunked: prepared.chunked,
                      chunkPrefix: prepared.chunkPrefix || '',
                      chunkCount: prepared.chunkCount,
                      updatedAt: serverTs,
                      hashOfdata: dataHash,
                      writerPublicKey: userKey.publicKeyBase64,
                      signature,
                      ownerPublicKey: ownerKey
                    }
                    if (isOwnerWrite) {
                      writeDoc.allowedPublicKeys = updatedAllowed
                      if (chatAuthHash) writeDoc.chatAuthHash = chatAuthHash
                      if (editorAuthHash) writeDoc.editorAuthHash = editorAuthHash
                    }
                    return docRef.set(writeDoc, { merge: true }).then(() => {
                      habit.sharing.ownerPublicKey = ownerKey
                      habit.sharing.allowedPublicKeys = isOwnerWrite ? updatedAllowed : allowed
                      habit._lastUploadedDataHash = dataHash
                      clearSharedJobDirty(habit.id)
                    })
                  }
                )
              })
            )
          })
        })
      })
      .finally(() => {
        delete self._inFlightUploadPromises[docId]
      })

    self._inFlightUploadPromises[docId] = uploadPromise
    return uploadPromise
  },

  verifyAndDecryptSharedDocument(docId, data, passphrase) {
    if (!data || !data.ciphertext || !data.ciphertext.startsWith('ENC:')) {
      return Promise.reject(
        new Error('Unencrypted cloud payload rejected. Zero-knowledge encryption required.')
      )
    }

    const decryptDoc = () => {
      const docRef =
        this.db && typeof this.db.collection === 'function'
          ? this.db.collection(COLLECTIONS.SHARED_JOBS).doc(docId)
          : null
      return resolveFirestoreCiphertext({
        docRef,
        parentCiphertext: data.ciphertext,
        passphrase,
        E2EE: core.E2EE
      }).then((resolved) => resolved.payload)
    }

    if (data.signature && data.writerPublicKey) {
      const allowed = Array.isArray(data.allowedPublicKeys) ? data.allowedPublicKeys : []
      const owner = data.ownerPublicKey || data.writerPublicKey
      const isAllowed =
        allowed.includes(data.writerPublicKey) || owner === data.writerPublicKey
      if (!isAllowed) {
        return Promise.reject(
          new Error('Unauthorized writer public key for shared document')
        )
      }
      const payloadStr = `${docId}:${data.ciphertext}:${data.hashOfdata || ''}`
      return core.CryptoKeys.verifySignature(
        data.writerPublicKey,
        data.signature,
        payloadStr
      ).then((isValid) => {
        if (!isValid) {
          throw new Error('Invalid signature on shared job document')
        }
        return decryptDoc()
      })
    } else if (data.ownerPublicKey || data.signature) {
      return Promise.reject(new Error('Unsigned update rejected on signed shared document'))
    }

    return decryptDoc()
  },

  downloadPerHabitBackup(docIdParam, passphrase, options = {}) {
    if (!docIdParam || !passphrase) return Promise.resolve(null)
    const self = this
    const docId = String(docIdParam).trim()
    const pwd = String(passphrase).trim()

    return self
      .init()
      .then(() => self.db.collection(COLLECTIONS.SHARED_JOBS).doc(docId).get())
      .then((doc) => {
        if (!doc || !doc.exists || !doc.data() || !doc.data().ciphertext) {
          throw new Error('Shared job document not found.')
        }
        const data = doc.data()
        return self.verifyAndDecryptSharedDocument(docId, data, pwd).then((decryptedJob) => {
          if (decryptedJob && typeof decryptedJob === 'object') {
            decryptedJob.id = decryptedJob.habitId || decryptedJob.id || docId
            decryptedJob.enableChat = decryptedJob.enableChat !== false
            decryptedJob.sharing = {
              ...(decryptedJob.sharing || {}),
              enabled: true,
              docId,
              collection: docId,
              password: pwd,
              readOnly: options.readOnly !== undefined ? Boolean(options.readOnly) : false,
              enableChat: true,
              ownerPublicKey: data.ownerPublicKey || '',
              writerPublicKey: data.writerPublicKey || '',
              allowedPublicKeys: Array.isArray(data.allowedPublicKeys)
                ? data.allowedPublicKeys
                : [],
              verified: Boolean(data.signature && data.writerPublicKey)
            }
          }
          return decryptedJob
        })
      })
  },

  startPerHabitLiveSync(habit) {
    if (!habit || !habit.sharing || !habit.sharing.enabled) return Promise.resolve(null)
    const docId = String(habit.sharing.docId || habit.sharing.collection || '').trim()
    const passphrase = String(habit.sharing.password || '').trim()
    if (!docId || !passphrase) return Promise.resolve(null)
    const self = this
    const habitId = habit.id

    if (self.perHabitListeners[habitId]) {
      self.perHabitListeners[habitId]()
      delete self.perHabitListeners[habitId]
    }
    if (self.perHabitChatListeners && self.perHabitChatListeners[habitId]) {
      self.perHabitChatListeners[habitId]()
      delete self.perHabitChatListeners[habitId]
    }

    if (habit.sharing.enableChat !== false && habit.enableChat !== false) {
      self.perHabitChatListeners[habitId] = self.subscribeToSharedHabitMessages(
        docId,
        passphrase
      )
    }

    return self
      .init()
      .then(() => {
        const unsub = self.db
          .collection(COLLECTIONS.SHARED_JOBS)
          .doc(docId)
          .onSnapshot(
            (doc) => {
              if (!doc.exists) return
              if (doc.metadata && doc.metadata.hasPendingWrites) return
              const data = doc.data()
              if (!data || !data.ciphertext) return

              const targetJob = core.state.jobs.find(
                (h) =>
                  (h.sharing &&
                    (h.sharing.docId === docId || h.sharing.collection === docId)) ||
                  h.id === habitId
              )
              if (!targetJob) return

              // Fast pre-decrypt check: if Firestore hashOfdata matches local content hash,
              // keep using the local copy without decrypting or mutating state
              const localPayloadBefore = core.getPerHabitPayload(targetJob)
              const localHashBefore = core.computeDataHash(localPayloadBefore)
              if (data.hashOfdata && data.hashOfdata === localHashBefore) {
                targetJob._lastUploadedDataHash = localHashBefore
                return
              }

              self
                .verifyAndDecryptSharedDocument(docId, data, passphrase)
                .then(async (remoteJob) => {
                  if (!remoteJob) return
                  const currentTargetJob = core.state.jobs.find(
                    (h) =>
                      (h.sharing &&
                        (h.sharing.docId === docId || h.sharing.collection === docId)) ||
                      h.id === habitId
                  )
                  if (!currentTargetJob) return

                  const wasLocalDirtyBeforeSharedSync = Boolean(
                    core.SyncManager &&
                      typeof core.SyncManager.buildMergeOptions === 'function' &&
                      core.SyncManager.buildMergeOptions(core.getPayloadFromState()).localDirty
                  )

                  // Once a customer booking has been accepted (and any initial walk-in details filled),
                  // only the bike shop may modify the job. Reject any post-acceptance job overwrites
                  // signed by the customer's device key on staff devices (chat lives separately in job_chats).
                  const isStaffDevice = Boolean(core.state?.role && core.state.role !== 'customer')
                  const isAcceptedExternalCustomerJob = Boolean(
                    currentTargetJob.createdByRole === 'customer' &&
                      currentTargetJob.booking?.status === 'accepted' &&
                      !currentTargetJob.booking?.selfBooked &&
                      !currentTargetJob.booking?.needsShopDetails
                  )
                  if (
                    isStaffDevice &&
                    isAcceptedExternalCustomerJob &&
                    data.ownerPublicKey &&
                    data.writerPublicKey === data.ownerPublicKey &&
                    data.writerPublicKey !== core.CLIENT_ID
                  ) {
                    if (
                      currentTargetJob.booking?.walkInCheckIn &&
                      remoteJob.walkInCustomerContactSyncAt &&
                      !(
                        typeof core.isJobSignedOff === 'function' &&
                        core.isJobSignedOff(currentTargetJob)
                      )
                    ) {
                      currentTargetJob.customer = {
                        ...(currentTargetJob.customer || {}),
                        ...(remoteJob.customer?.name ? { name: remoteJob.customer.name } : {}),
                        ...(remoteJob.customer?.phone ? { phone: remoteJob.customer.phone } : {}),
                        ...(remoteJob.customer?.email ? { email: remoteJob.customer.email } : {})
                      }
                      currentTargetJob.phone =
                        remoteJob.phone || currentTargetJob.customer.phone || currentTargetJob.phone || ''
                      currentTargetJob.email =
                        remoteJob.email || currentTargetJob.customer.email || currentTargetJob.email || ''
                      if (!currentTargetJob.description && remoteJob.description) {
                        currentTargetJob.description = remoteJob.description
                      }
                      if (typeof core._ensureCustomerForEntity === 'function') {
                        core._ensureCustomerForEntity(currentTargetJob, {
                          deterministicId: true,
                          recordEvent: true
                        })
                      }
                      core._ensureBikeForJob(currentTargetJob)
                      currentTargetJob.updatedAt = Math.max(
                        Number(currentTargetJob.updatedAt || 0) || 0,
                        Number(remoteJob.updatedAt || Date.now()) || Date.now()
                      )
                      core.saveState(true)
                      if (!wasLocalDirtyBeforeSharedSync && core.SyncManager?.markSyncedNow) {
                        core.SyncManager.markSyncedNow()
                      }
                      if (typeof core.emitChange === 'function') {
                        core.emitChange('multi_device_sync', { habitId: currentTargetJob.id })
                      }
                      return
                    }
                    logger.warn(
                      'Ignored post-acceptance job overwrite from customer key on accepted job:',
                      docId
                    )
                    return
                  }

                  const currentLocalPayload = core.getPerHabitPayload(currentTargetJob)
                  const currentLocalHash = core.computeDataHash(currentLocalPayload)
                  const remotePayload = core.getPerHabitPayload({
                    ...currentTargetJob,
                    ...remoteJob,
                    id: currentTargetJob.id
                  })
                  const remoteHash =
                    data.hashOfdata || core.computeDataHash(remotePayload)

                  // Ignore updates where only signature or timestamp changed (no content change)
                  if (
                    currentLocalHash === remoteHash ||
                    core.computeDataHash(remotePayload) === currentLocalHash
                  ) {
                    currentTargetJob._lastUploadedDataHash = currentLocalHash
                    return
                  }

                  const wasAlreadySignedOff = Boolean(
                    typeof core.isJobSignedOff === 'function' &&
                      core.isJobSignedOff(currentTargetJob)
                  )
                  const wasAlreadyLocked = Boolean(
                    wasAlreadySignedOff &&
                      ['Collected', 'filed'].includes(getStatus(currentTargetJob))
                  )
                  let verifiedIncomingSignOff = null
                  if (
                    !wasAlreadyLocked &&
                    remoteJob.signOff &&
                    typeof remoteJob.signOff === 'object' &&
                    remoteJob.signOff.signature &&
                    typeof core.verifyJobSignOff === 'function'
                  ) {
                    const check = await core
                      .verifyJobSignOff(remoteJob.signOff, {
                        shopPublicKey:
                          currentTargetJob.shopPublicKey || remoteJob.shopPublicKey || '',
                        allowedPublicKeys: Array.isArray(data.allowedPublicKeys)
                          ? data.allowedPublicKeys
                          : []
                      })
                      .catch(() => ({ valid: false }))
                    if (check && check.valid) {
                      verifiedIncomingSignOff = { ...remoteJob.signOff }
                    } else {
                      logger.warn('Rejected invalid job signOff signature on shared job:', docId)
                    }
                  }

                  // Detect newly added chat messages in job.chat from a different public key
                  const previousChatKeys = new Set(
                    Object.keys(currentTargetJob.chat || {})
                  )
                  const prevJobStatus = getStatus(currentTargetJob)
                  const prevBookingStatus = currentTargetJob.booking?.status || ''
                  const prevBookingDecidedAt = currentTargetJob.booking?.decidedAt || 0

                  const hasPendingLocalUpload = Boolean(
                    self.perHabitDebounceTimers && self.perHabitDebounceTimers[habitId]
                  )
                  const isStaffPreservingLocalWorkOverWalkInPatch = Boolean(
                    isStaffDevice &&
                      currentTargetJob.booking?.walkInCheckIn &&
                      remoteJob.walkInCustomerContactSyncAt &&
                      data.writerPublicKey === data.ownerPublicKey &&
                      data.writerPublicKey !== core.CLIENT_ID &&
                      (currentTargetJob.booking?.needsShopDetails === false ||
                        (Array.isArray(currentTargetJob.services) &&
                          currentTargetJob.services.length > 0) ||
                        (currentTargetJob.theBike?.make &&
                          currentTargetJob.theBike.make !== 'Walk-in'))
                  )
                  const syncFields = wasAlreadyLocked
                    ? ['bikeRecord', 'shopBilling']
                    : isStaffPreservingLocalWorkOverWalkInPatch
                      ? ['customer', 'phone', 'email']
                      : [
                          'name',
                          'description',
                          'category',
                          'colorTheme',
                          'theBike',
                          'bike',
                          'bikeRecord',
                          'customer',
                          'phone',
                          'email',
                          'maxPrice',
                          'due',
                          'dueAtShop',
                          'shopBilling'
                        ]
                  const keepLocalWalkInContact = Boolean(
                    core.state?.role === 'customer' &&
                      currentTargetJob.walkInCustomerContactSyncAt &&
                      (!remoteJob.walkInCustomerContactSyncAt ||
                        Number(remoteJob.walkInCustomerContactSyncAt) <
                          Number(currentTargetJob.walkInCustomerContactSyncAt))
                  )
                  syncFields.forEach((f) => {
                    if (
                      keepLocalWalkInContact &&
                      (f === 'customer' || f === 'phone' || f === 'email')
                    ) {
                      return
                    }
                    if (remoteJob[f] !== undefined) {
                      currentTargetJob[f] = remoteJob[f]
                    }
                  })
                  if (
                    isStaffPreservingLocalWorkOverWalkInPatch &&
                    !currentTargetJob.description &&
                    remoteJob.description
                  ) {
                    currentTargetJob.description = remoteJob.description
                  }
                  let servicesAppliedFromRemote = false
                  if (
                    !wasAlreadyLocked &&
                    !isStaffPreservingLocalWorkOverWalkInPatch &&
                    Array.isArray(remoteJob.services)
                  ) {
                    servicesAppliedFromRemote = true
                    if (
                      hasPendingLocalUpload &&
                      Array.isArray(currentTargetJob.services) &&
                      currentTargetJob.services.length > 0
                    ) {
                      const svcMap = new Map()
                      remoteJob.services.forEach((s, idx) => {
                        if (!s) return
                        svcMap.set(s.id || `${s.title || ''}_${s.type || ''}_${idx}`, s)
                      })
                      currentTargetJob.services.forEach((s, idx) => {
                        if (!s) return
                        svcMap.set(s.id || `${s.title || ''}_${s.type || ''}_${idx}`, s)
                      })
                      currentTargetJob.services = Array.from(svcMap.values())
                    } else {
                      currentTargetJob.services = remoteJob.services
                    }
                  }
                  if (verifiedIncomingSignOff) {
                    currentTargetJob.signOff = verifiedIncomingSignOff
                  } else if (
                    servicesAppliedFromRemote &&
                    !(remoteJob.signOff && remoteJob.signOff.signature) &&
                    typeof core._clearStaleSignOff === 'function'
                  ) {
                    core._clearStaleSignOff(currentTargetJob)
                  }
                  if (remoteJob.booking && typeof remoteJob.booking === 'object') {
                    const localDecidedAt = Number(currentTargetJob.booking?.decidedAt || 0) || 0
                    const remoteDecidedAt = Number(remoteJob.booking.decidedAt || 0) || 0
                    if (!currentTargetJob.booking || remoteDecidedAt >= localDecidedAt) {
                      currentTargetJob.booking = {
                        ...(currentTargetJob.booking || {}),
                        ...remoteJob.booking
                      }
                    }
                  }
                  if (remoteJob.invoice && typeof remoteJob.invoice === 'object') {
                    const localInvAt = Number(currentTargetJob.invoice?.updatedAt || 0) || 0
                    const remoteInvAt = Number(remoteJob.invoice.updatedAt || 0) || 0
                    if (!currentTargetJob.invoice || remoteInvAt >= localInvAt) {
                      currentTargetJob.invoice = { ...remoteJob.invoice }
                    }
                  }
                  STATUSES.forEach((st) => {
                    const rVal = remoteJob[st]
                    if (rVal !== undefined && rVal !== null && rVal !== '') {
                      const lVal = currentTargetJob[st]
                      if (!lVal || String(rVal) > String(lVal)) {
                        currentTargetJob[st] = rVal
                      }
                    }
                  })
                  core._ensureBikeForJob(currentTargetJob)
                  if (
                    typeof core.isJobSignedOff === 'function' &&
                    core.isJobSignedOff(currentTargetJob) &&
                    typeof core._stampSignedJobToBikeHistory === 'function'
                  ) {
                    core._stampSignedJobToBikeHistory(currentTargetJob)
                  }
                  currentTargetJob.status = getStatus(currentTargetJob)
                  if (
                    core.state?.role === 'customer' &&
                    typeof core.isJobLockedForCustomer === 'function' &&
                    core.isJobLockedForCustomer(currentTargetJob, 'customer') &&
                    !currentTargetJob.booking?.needsShopDetails
                  ) {
                    clearSharedJobDirty(currentTargetJob.id)
                  }
                  if (
                    core.state?.role === 'customer' &&
                    core.state?.profile &&
                    (!core.state.profile.displayName ||
                      core.state.profile.displayName === 'Walk-In Customer') &&
                    currentTargetJob.customer?.name
                  ) {
                    core.state.profile.displayName = currentTargetJob.customer.name
                  }

                  const nextBooking = currentTargetJob.booking
                  const nextJobStatus = getStatus(currentTargetJob)
                  const remoteWriterKey = String(data.writerPublicKey || '')
                  if (
                    nextJobStatus !== prevJobStatus &&
                    (nextJobStatus === 'Ready' || nextJobStatus === 'AwaitingCustomer') &&
                    remoteWriterKey !== core.CLIENT_ID
                  ) {
                    core.NotificationService.notifyJobStatusChange({
                      job: currentTargetJob,
                      jobId: currentTargetJob.id,
                      docId,
                      prevStatus: prevJobStatus,
                      nextStatus: nextJobStatus,
                      writerPublicKey: remoteWriterKey
                    })
                  }
                  if (
                    nextBooking &&
                    (nextBooking.status === 'accepted' ||
                      nextBooking.status === 'rejected' ||
                      nextBooking.status === 'cancelled') &&
                    (nextBooking.status !== prevBookingStatus ||
                      (nextBooking.decidedAt || 0) !== prevBookingDecidedAt) &&
                    nextBooking.decidedByPublicKey !== core.CLIENT_ID
                  ) {
                    core.NotificationService.notifyJobStatusChange({
                      job: currentTargetJob,
                      jobId: currentTargetJob.id,
                      docId,
                      prevStatus: prevJobStatus,
                      nextStatus: nextJobStatus,
                      booking: { ...nextBooking },
                      writerPublicKey: nextBooking.decidedByPublicKey || remoteWriterKey
                    })
                    core.emitChange('booking_decision_notification', {
                      jobId: currentTargetJob.id,
                      jobName: currentTargetJob.name,
                      booking: { ...nextBooking }
                    })
                  }
                  const mergedChatClearedAt = Math.max(
                    Number(currentTargetJob.chatClearedAt || 0) || 0,
                    Number(remoteJob.chatClearedAt || 0) || 0
                  )
                  if (mergedChatClearedAt > 0) {
                    currentTargetJob.chatClearedAt = mergedChatClearedAt
                  }
                  const rawMergedChat = {
                    ...(currentTargetJob.chat || {}),
                    ...(remoteJob.chat || {})
                  }
                  const filteredMergedChat = {}
                  Object.keys(rawMergedChat).forEach((chatKey) => {
                    const entry = rawMergedChat[chatKey]
                    if (!entry) return
                    const ts =
                      Number(entry.timestamp || 0) ||
                      parseInt(String(chatKey).split('-')[0], 10) ||
                      0
                    if (mergedChatClearedAt > 0 && ts <= mergedChatClearedAt) return
                    filteredMergedChat[chatKey] = entry
                  })
                  currentTargetJob.chat = filteredMergedChat

                  if (remoteJob.chat && typeof remoteJob.chat === 'object') {
                    Object.keys(remoteJob.chat).forEach((chatKey) => {
                      if (!previousChatKeys.has(chatKey) && filteredMergedChat[chatKey]) {
                        const chatEntry = remoteJob.chat[chatKey] || {}
                        const msgWriterKey =
                          chatEntry.senderPublicKey ||
                          chatEntry.writerPublicKey ||
                          data.writerPublicKey ||
                          ''
                        if (
                          msgWriterKey &&
                          msgWriterKey !== core.CLIENT_ID &&
                          (chatEntry.txt || chatEntry.text)
                        ) {
                          core.NotificationService.notifyJobParticipants({
                            job: currentTargetJob,
                            jobId: currentTargetJob.id,
                            docId,
                            msgId: chatKey,
                            writerPublicKey: msgWriterKey,
                            senderName: chatEntry.senderName || 'Participant',
                            senderRole: chatEntry.senderRole || '',
                            text: chatEntry.txt || chatEntry.text || '',
                            timestamp: chatEntry.timestamp || Date.now()
                          })
                        }
                      }
                    })
                  }

                  if (remoteJob.logs) {
                    if (!currentTargetJob.logs) currentTargetJob.logs = {}
                    Object.keys(remoteJob.logs).forEach((dateKey) => {
                      const rLog = remoteJob.logs[dateKey]
                      const lLog = currentTargetJob.logs[dateKey]
                      if (!rLog) return
                      if (!lLog) {
                        currentTargetJob.logs[dateKey] = { ...rLog }
                      } else {
                        const rNote = String(rLog.note || '').trim()
                        const lNote = String(lLog.note || '').trim()
                        const mergedNote =
                          lNote && rNote
                            ? lNote.includes(rNote)
                              ? lNote
                              : rNote.includes(lNote)
                                ? rNote
                                : (lLog.count || 0) > (rLog.count || 0)
                                  ? lNote
                                  : rNote
                            : rNote || lNote
                        currentTargetJob.logs[dateKey] = {
                          count: Math.max(lLog.count || 0, rLog.count || 0),
                          note: mergedNote,
                          ...(rLog.status || lLog.status
                            ? { status: (lLog.count || 0) > (rLog.count || 0) ? lLog.status || rLog.status : rLog.status || lLog.status }
                            : {})
                        }
                      }
                    })
                  }

                  if (data.ownerPublicKey) {
                    currentTargetJob.sharing.ownerPublicKey = data.ownerPublicKey
                  }
                  if (Array.isArray(data.allowedPublicKeys)) {
                    currentTargetJob.sharing.allowedPublicKeys = data.allowedPublicKeys
                  }
                  currentTargetJob.sharing.verified = Boolean(
                    data.signature && data.writerPublicKey
                  )

                  const newHashAfterMerge = core.computeDataHash(
                    core.getPerHabitPayload(currentTargetJob)
                  )
                  const remoteMatchesMerged = newHashAfterMerge === remoteHash
                  if (newHashAfterMerge === currentLocalHash) {
                    if (remoteMatchesMerged) {
                      currentTargetJob._lastUploadedDataHash = newHashAfterMerge
                    }
                    return
                  }

                  currentTargetJob.updatedAt = remoteJob.updatedAt || Date.now()
                  if (remoteMatchesMerged) {
                    currentTargetJob._lastUploadedDataHash = newHashAfterMerge
                  } else {
                    currentTargetJob._lastUploadedDataHash = remoteHash
                  }
                  core.saveState(true)
                  if (!wasLocalDirtyBeforeSharedSync && core.SyncManager?.markSyncedNow) {
                    core.SyncManager.markSyncedNow()
                  }
                  if (typeof core.emitChange === 'function') {
                    core.emitChange('multi_device_sync', { habitId: currentTargetJob.id })
                  }
                })
                .catch((err) => {
                  logger.warn('Rejected or failed to decrypt shared job snapshot:', err)
                })
            },
            (err) => {
              logger.warn('Shared job snapshot error:', err)
            }
          )
        self.perHabitListeners[habitId] = unsub
      })
      .catch((e) => {
        logger.warn('Firestore live sync init warning:', e)
      })
  },

  stopPerHabitLiveSync(habitId) {
    if (typeof this._clearPerHabitDebounce === 'function') {
      this._clearPerHabitDebounce(habitId)
    } else if (this.perHabitDebounceTimers && this.perHabitDebounceTimers[habitId]) {
      clearTimeout(this.perHabitDebounceTimers[habitId])
      delete this.perHabitDebounceTimers[habitId]
    }
    if (this.perHabitListeners && this.perHabitListeners[habitId]) {
      this.perHabitListeners[habitId]()
      delete this.perHabitListeners[habitId]
    }
    if (this.perHabitChatListeners && this.perHabitChatListeners[habitId]) {
      this.perHabitChatListeners[habitId]()
      delete this.perHabitChatListeners[habitId]
    }
  },

  stopAllPerHabitLiveSyncs() {
    if (this._syncAllSharedHabitsTimer) {
      clearTimeout(this._syncAllSharedHabitsTimer)
      this._syncAllSharedHabitsTimer = null
    }
    Object.keys(this.perHabitDebounceTimers || {}).forEach((id) => {
      if (typeof this._clearPerHabitDebounce === 'function') {
        this._clearPerHabitDebounce(id)
      } else {
        clearTimeout(this.perHabitDebounceTimers[id])
        delete this.perHabitDebounceTimers[id]
      }
    })
    Object.keys(this.perHabitDebounceResolvers || {}).forEach((id) => {
      if (typeof this._clearPerHabitDebounce === 'function') {
        this._clearPerHabitDebounce(id)
      }
    })
    Object.keys(this.perHabitListeners || {}).forEach((id) => {
      this.stopPerHabitLiveSync(id)
    })
    Object.keys(this.perHabitChatListeners || {}).forEach((id) => {
      this.stopPerHabitLiveSync(id)
    })
  },

  startAllPerHabitLiveSyncs() {
    const entries =
      typeof core.getAllSharedThreadsAcrossDomains === 'function'
        ? core.getAllSharedThreadsAcrossDomains()
        : [
            ...(Array.isArray(core.state?.jobs)
              ? core.state.jobs.filter((h) => h?.sharing?.enabled).map((thread) => ({ thread, kind: 'job' }))
              : []),
            ...(Array.isArray(core.state?.directChats)
              ? core.state.directChats.filter((dc) => dc?.sharing?.enabled).map((thread) => ({ thread, kind: 'direct' }))
              : [])
          ]
    entries.forEach(({ thread, kind }) => {
      if (kind === 'job') {
        this.startPerHabitLiveSync(thread)
      } else {
        const docId = thread?.sharing?.docId || thread?.sharing?.collection
        const pwd = thread?.sharing?.password
        if (docId && pwd && !this.perHabitChatListeners?.[thread.id]) {
          this.perHabitChatListeners[thread.id] = this.subscribeToSharedHabitMessages(docId, pwd)
        }
      }
    })
  },

  ensureAllPerHabitLiveSyncs() {
    const entries =
      typeof core.getAllSharedThreadsAcrossDomains === 'function'
        ? core.getAllSharedThreadsAcrossDomains()
        : [
            ...(Array.isArray(core.state?.jobs)
              ? core.state.jobs.filter((h) => h?.sharing?.enabled).map((thread) => ({ thread, kind: 'job' }))
              : []),
            ...(Array.isArray(core.state?.directChats)
              ? core.state.directChats.filter((dc) => dc?.sharing?.enabled).map((thread) => ({ thread, kind: 'direct' }))
              : [])
          ]
    entries.forEach(({ thread, kind }) => {
      if (kind === 'job') {
        if (!this.perHabitListeners?.[thread.id]) {
          this.startPerHabitLiveSync(thread)
        }
      } else {
        const docId = thread?.sharing?.docId || thread?.sharing?.collection
        const pwd = thread?.sharing?.password
        if (docId && pwd && !this.perHabitChatListeners?.[thread.id]) {
          this.perHabitChatListeners[thread.id] = this.subscribeToSharedHabitMessages(docId, pwd)
        }
      }
    })
  },

  syncAllSharedHabits() {
    if (!core.state || !Array.isArray(core.state.jobs)) return
    const self = this
    if (self._syncAllSharedHabitsTimer) {
      clearTimeout(self._syncAllSharedHabitsTimer)
    }
    self._syncAllSharedHabitsTimer = setTimeout(() => {
      self._syncAllSharedHabitsTimer = null
      if (!core.state || !Array.isArray(core.state.jobs)) return
      core.state.jobs.forEach((h) => {
        if (
          !h ||
          !h.id ||
          !h.sharing ||
          !h.sharing.enabled ||
          h.sharing.readOnly ||
          (typeof core.isSharedJobUploadBlockedForCurrentRole === 'function' &&
            core.isSharedJobUploadBlockedForCurrentRole(h))
        ) {
          return
        }
        if (self.perHabitDebounceTimers && self.perHabitDebounceTimers[h.id]) {
          return
        }
        const payload = core.getPerHabitPayload(h)
        const dataHash = core.computeDataHash(payload)
        if (h._lastUploadedDataHash && h._lastUploadedDataHash === dataHash) {
          return
        }
        self.uploadPerHabitBackup(h, false).catch((err) => {
          if (err?.message !== 'Firestore not available in unit test environment') {
            logger.warn('[syncAllSharedHabits] error:', err)
          }
        })
      })
    }, 600)
  },

  createShareInviteToken(docId, password = '', options = {}) {
    let userKey = null
    return core.CryptoKeys.getOrCreateUserKeyPair()
      .then((kp) => {
        userKey = kp
        return core.CryptoKeys.signPayload(userKey.privateKey, `${docId}:create_invite`)
      })
      .then((signature) =>
        core.callCloudFunction(
          'createInviteToken',
          {
            docId,
            ownerPublicKey: userKey.publicKeyBase64,
            signature
          },
          options
        )
      )
      .then((res) => {
        const token = String(res?.token || '').trim()
        if (!token) {
          throw new Error('Failed to create single-use invite token.')
        }
        const baseUrl =
          typeof window !== 'undefined' && window.location
            ? `${window.location.origin}/jobs`
            : '/jobs'
        const pwdPart = password ? `&pwd=${encodeURIComponent(password)}` : ''
        const inviteUrl = `${baseUrl}#share-invite?col=${encodeURIComponent(docId)}&token=${encodeURIComponent(token)}${pwdPart}`
        return { token, url: inviteUrl }
      })
  },

  redeemShareInviteToken(docId, token, options = {}) {
    let userKey = null

    return core.CryptoKeys.getOrCreateUserKeyPair()
      .then((kp) => {
        userKey = kp
        return core.callCloudFunction(
          'redeemInviteToken',
          {
            docId,
            token,
            recipientPublicKey: userKey.publicKeyBase64
          },
          options
        )
      })
      .then(() => {
        const localJob = (core.state.jobs || []).find(
          (h) =>
            h.id === docId ||
            (h.sharing &&
              (h.sharing.docId === docId || h.sharing.collection === docId))
        )
        if (localJob && localJob.sharing) {
          localJob.sharing.readOnly = false
          const prevAllowed = Array.isArray(localJob.sharing.allowedPublicKeys)
            ? localJob.sharing.allowedPublicKeys
            : []
          if (!prevAllowed.includes(userKey.publicKeyBase64)) {
            localJob.sharing.allowedPublicKeys = [...prevAllowed, userKey.publicKeyBase64]
          }
          core.saveState(true)
        }
        return { success: true, docId }
      })
  },
  }
}
