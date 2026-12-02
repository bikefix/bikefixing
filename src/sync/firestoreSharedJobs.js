import { getServerTimestamp } from './firebaseClient.js'
import { STATUSES, getStatus } from '../core/geoPricing.js'
import { COLLECTIONS } from '../core/constants.js'
import {
  prepareFirestoreCiphertext,
  resolveFirestoreCiphertext
} from './firestoreChunking.js'

export function createFirestoreSharedJobMethods(core) {
  return {
  uploadPerHabitBackupDebounced(habit, delayMs = 600) {
    if (!habit || !habit.id) return Promise.resolve(null)
    const self = this
    const habitId = habit.id

    if (self.perHabitDebounceTimers[habitId]) {
      clearTimeout(self.perHabitDebounceTimers[habitId])
    }

    return new Promise((resolve) => {
      self.perHabitDebounceTimers[habitId] = setTimeout(() => {
        delete self.perHabitDebounceTimers[habitId]
        const freshHabit =
          (core.state && Array.isArray(core.state.jobs)
            ? core.state.jobs.find((h) => h.id === habitId)
            : null) || habit
        self
          .uploadPerHabitBackup(freshHabit)
          .then(resolve)
          .catch((err) => {
            if (err?.message !== 'Firestore not available in unit test environment') {
              console.warn('[uploadPerHabitBackupDebounced] error:', err)
            }
            resolve(null)
          })
      }, delayMs)
    })
  },

  uploadPerHabitBackup(habit, forceUpload = false) {
    if (!habit || !habit.sharing || !habit.sharing.enabled) return Promise.resolve(null)
    if (habit.sharing.readOnly === true) {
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
        self.uploadPerHabitBackup(habit, forceUpload)
      )
    }

    const payload = core.getPerHabitPayload(habit)
    const dataHash = core.computeDataHash(payload)

    if (
      !forceUpload &&
      habit._lastUploadedDataHash &&
      habit._lastUploadedDataHash === dataHash
    ) {
      return Promise.resolve(null)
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
            return null
          }
          const ownerKey =
            existingData && existingData.ownerPublicKey
              ? existingData.ownerPublicKey
              : habit.sharing.ownerPublicKey || userKey.publicKeyBase64
          const allowed =
            existingData && Array.isArray(existingData.allowedPublicKeys)
              ? [...existingData.allowedPublicKeys]
              : Array.isArray(habit.sharing.allowedPublicKeys)
                ? [...habit.sharing.allowedPublicKeys]
                : []

          if (
            allowed.length > 0 &&
            !allowed.includes(userKey.publicKeyBase64) &&
            ownerKey !== userKey.publicKeyBase64
          ) {
            return Promise.reject(
              new Error(
                'Cannot update shared job: Your device key is not an authorized editor.'
              )
            )
          }

          if (ownerKey && !allowed.includes(ownerKey)) allowed.push(ownerKey)
          if (userKey.publicKeyBase64 && !allowed.includes(userKey.publicKeyBase64)) {
            allowed.push(userKey.publicKeyBase64)
          }
          const targetShopPk = String(habit.shopPublicKey || '').trim()
          if (targetShopPk && !allowed.includes(targetShopPk)) {
            allowed.push(targetShopPk)
          }

          const updatedAllowed = Array.from(
            new Set([...allowed, userKey.publicKeyBase64, ownerKey])
          )
          const serverTs = getServerTimestamp()

          return prepareFirestoreCiphertext({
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
              (signature) =>
                docRef
                  .set(
                    {
                      ciphertext: prepared.parentCiphertext,
                      chunked: prepared.chunked,
                      chunkCount: prepared.chunkCount,
                      updatedAt: serverTs,
                      hashOfdata: dataHash,
                      writerPublicKey: userKey.publicKeyBase64,
                      signature,
                      ownerPublicKey: ownerKey,
                      allowedPublicKeys: updatedAllowed
                    },
                    { merge: true }
                  )
                  .then(() => {
                    habit.sharing.ownerPublicKey = ownerKey
                    habit.sharing.allowedPublicKeys = updatedAllowed
                    habit._lastUploadedDataHash = dataHash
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
                .then((remoteJob) => {
                  if (!remoteJob) return
                  const currentTargetJob = core.state.jobs.find(
                    (h) =>
                      (h.sharing &&
                        (h.sharing.docId === docId || h.sharing.collection === docId)) ||
                      h.id === habitId
                  )
                  if (!currentTargetJob) return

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

                  // Detect newly added chat messages in job.chat from a different public key
                  const previousChatKeys = new Set(
                    Object.keys(currentTargetJob.chat || {})
                  )
                  const prevBookingStatus = currentTargetJob.booking?.status || ''
                  const prevBookingDecidedAt = currentTargetJob.booking?.decidedAt || 0

                  const hasPendingLocalUpload = Boolean(
                    self.perHabitDebounceTimers && self.perHabitDebounceTimers[habitId]
                  )
                  const syncFields = [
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
                    'dueAtShop'
                  ]
                  syncFields.forEach((f) => {
                    if (remoteJob[f] !== undefined) {
                      currentTargetJob[f] = remoteJob[f]
                    }
                  })
                  if (Array.isArray(remoteJob.services)) {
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
                  if (remoteJob.booking && typeof remoteJob.booking === 'object') {
                    const localDecidedAt = Number(currentTargetJob.booking?.decidedAt || 0) || 0
                    const remoteDecidedAt = Number(remoteJob.booking.decidedAt || 0) || 0
                    if (!currentTargetJob.booking || remoteDecidedAt >= localDecidedAt) {
                      currentTargetJob.booking = remoteJob.booking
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
                  currentTargetJob.status = getStatus(currentTargetJob)

                  const nextBooking = currentTargetJob.booking
                  if (
                    nextBooking &&
                    (nextBooking.status === 'accepted' || nextBooking.status === 'rejected') &&
                    (nextBooking.status !== prevBookingStatus ||
                      (nextBooking.decidedAt || 0) !== prevBookingDecidedAt) &&
                    nextBooking.decidedByPublicKey !== core.CLIENT_ID
                  ) {
                    core.emitChange('booking_decision_notification', {
                      jobId: currentTargetJob.id,
                      jobName: currentTargetJob.name,
                      booking: { ...nextBooking }
                    })
                  }
                  currentTargetJob.chat = {
                    ...(currentTargetJob.chat || {}),
                    ...(remoteJob.chat || {})
                  }

                  if (remoteJob.chat && typeof remoteJob.chat === 'object') {
                    Object.keys(remoteJob.chat).forEach((chatKey) => {
                      if (!previousChatKeys.has(chatKey)) {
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
                        currentTargetJob.logs[dateKey] = {
                          count: Math.max(lLog.count || 0, rLog.count || 0),
                          note: rLog.note && rLog.note.trim() ? rLog.note : lLog.note || '',
                          ...(rLog.status || lLog.status
                            ? { status: rLog.status || lLog.status }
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
                })
                .catch((err) => {
                  console.warn('Rejected or failed to decrypt shared job snapshot:', err)
                })
            },
            (err) => {
              console.warn('Shared job snapshot error:', err)
            }
          )
        self.perHabitListeners[habitId] = unsub
      })
      .catch((e) => {
        console.warn('Firestore live sync init warning:', e)
      })
  },

  stopPerHabitLiveSync(habitId) {
    if (this.perHabitDebounceTimers && this.perHabitDebounceTimers[habitId]) {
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
    Object.keys(this.perHabitDebounceTimers || {}).forEach((id) => {
      clearTimeout(this.perHabitDebounceTimers[id])
      delete this.perHabitDebounceTimers[id]
    })
    Object.keys(this.perHabitListeners || {}).forEach((id) => {
      this.stopPerHabitLiveSync(id)
    })
    Object.keys(this.perHabitChatListeners || {}).forEach((id) => {
      this.stopPerHabitLiveSync(id)
    })
  },

  startAllPerHabitLiveSyncs() {
    if (!core.state || !Array.isArray(core.state.jobs)) return
    core.state.jobs.forEach((h) => {
      if (h.sharing && h.sharing.enabled) {
        this.startPerHabitLiveSync(h)
      }
    })
  },

  syncAllSharedHabits() {
    if (!core.state || !Array.isArray(core.state.jobs)) return
    core.state.jobs.forEach((h) => {
      if (h.sharing && h.sharing.enabled && !h.sharing.readOnly) {
        this.uploadPerHabitBackupDebounced(h)
      }
    })
  },

  createShareInviteToken(docId, password = '') {
    const self = this
    let userKey = null
    const token =
      'inv_' +
      Math.random().toString(36).substring(2, 12) +
      Math.random().toString(36).substring(2, 12)

    return core.CryptoKeys.getOrCreateUserKeyPair()
      .then((kp) => {
        userKey = kp
        return core.CryptoKeys.signPayload(userKey.privateKey, `${docId}:create_invite`)
      })
      .then((signature) =>
        self.init().then(() => {
          const serverTs = getServerTimestamp()
          return self.db.collection(COLLECTIONS.JOB_INVITES).doc(token).set({
            docId,
            ownerPublicKey: userKey.publicKeyBase64,
            signature,
            used: false,
            createdAt: serverTs
          })
        })
      )
      .then(() => {
        const baseUrl =
          typeof window !== 'undefined' && window.location
            ? `${window.location.origin}/jobs`
            : '/jobs'
        const pwdPart = password ? `&pwd=${encodeURIComponent(password)}` : ''
        const inviteUrl = `${baseUrl}#share-invite?col=${encodeURIComponent(docId)}&token=${encodeURIComponent(token)}${pwdPart}`
        return { token, url: inviteUrl }
      })
  },

  redeemShareInviteToken(docId, token) {
    const self = this
    let userKey = null

    return core.CryptoKeys.getOrCreateUserKeyPair()
      .then((kp) => {
        userKey = kp
        return self.init()
      })
      .then(() => self.db.collection(COLLECTIONS.JOB_INVITES).doc(token).get())
      .then((inviteSnap) => {
        if (!inviteSnap || !inviteSnap.exists) {
          throw new Error('Invite link is invalid or expired.')
        }
        const invData = inviteSnap.data()
        if (invData.docId !== docId) {
          throw new Error('Invite link does not match this job.')
        }
        if (invData.used === true) {
          throw new Error('This invite link has already been used.')
        }

        return self.db
          .collection(COLLECTIONS.SHARED_JOBS)
          .doc(docId)
          .get()
          .then((shareSnap) => {
            if (!shareSnap || !shareSnap.exists) {
              throw new Error('Shared job document not found.')
            }
            const shareData = shareSnap.data() || {}
            const allowed = Array.isArray(shareData.allowedPublicKeys)
              ? shareData.allowedPublicKeys
              : []
            const updatedAllowed = Array.from(
              new Set([...allowed, userKey.publicKeyBase64])
            )
            const serverTs = getServerTimestamp()

            return self.db
              .collection(COLLECTIONS.SHARED_JOBS)
              .doc(docId)
              .set(
                {
                  allowedPublicKeys: updatedAllowed,
                  updatedAt: serverTs
                },
                { merge: true }
              )
              .then(() =>
                self.db
                  .collection(COLLECTIONS.JOB_INVITES)
                  .doc(token)
                  .set(
                    {
                      used: true,
                      usedAt: serverTs,
                      usedBy: userKey.publicKeyBase64
                    },
                    { merge: true }
                  )
              )
              .then(() => {
                const localJob = (core.state.jobs || []).find(
                  (h) =>
                    h.id === docId ||
                    (h.sharing &&
                      (h.sharing.docId === docId || h.sharing.collection === docId))
                )
                if (localJob && localJob.sharing) {
                  localJob.sharing.readOnly = false
                  localJob.sharing.allowedPublicKeys = updatedAllowed
                  core.saveState(true)
                }
                return { success: true, docId }
              })
          })
      })
  },
  }
}
