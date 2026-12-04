import { COLLECTIONS, STORAGE_KEYS, SIGNING_CONTRACTS } from '../core/constants.js'

function readOfflineChatOutbox() {
  if (typeof localStorage === 'undefined') return []
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.OFFLINE_CHAT_OUTBOX) || '[]')
    return Array.isArray(parsed)
      ? parsed.filter((m) => m && m.docId && m.msgId && m.ciphertext && m.signature)
      : []
  } catch {
    return []
  }
}

function writeOfflineChatOutbox(items) {
  if (typeof localStorage === 'undefined') return
  try {
    if (!items || items.length === 0) {
      localStorage.removeItem(STORAGE_KEYS.OFFLINE_CHAT_OUTBOX)
    } else {
      localStorage.setItem(STORAGE_KEYS.OFFLINE_CHAT_OUTBOX, JSON.stringify(items))
    }
  } catch {
    // ignore storage errors
  }
}

function enqueueOfflineChatEnvelope(envelope) {
  const list = readOfflineChatOutbox()
  if (!list.some((m) => m.docId === envelope.docId && m.msgId === envelope.msgId)) {
    list.push(envelope)
    writeOfflineChatOutbox(list)
  }
}

function isTransientNetworkError(err) {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true
  const code = String(err?.code || '').toLowerCase()
  if (code === 'permission-denied' || code === 'unauthenticated' || code === 'invalid-argument') {
    return false
  }
  const msg = String(err?.message || err || '').toLowerCase()
  if (msg.includes('permission') || msg.includes('unauthorized') || msg.includes('unit test')) {
    return false
  }
  return (
    code === 'unavailable' ||
    code === 'deadline-exceeded' ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('failed to fetch') ||
    msg.includes('could not reach') ||
    msg.includes('unavailable')
  )
}

export function createFirestoreChatMethods(core) {
  return {
  getOfflineChatOutbox() {
    return readOfflineChatOutbox()
  },

  flushOfflineChatOutbox() {
    const queued = readOfflineChatOutbox()
    if (queued.length === 0) {
      return Promise.resolve({ attempted: 0, flushed: 0, remaining: 0 })
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return Promise.resolve({ attempted: 0, flushed: 0, remaining: queued.length })
    }
    const self = this
    return self
      .init()
      .then(async () => {
        const remaining = []
        let flushed = 0
        for (const item of queued) {
          try {
            const revoked = await self.isChatParticipantRevoked(item.docId)
            if (revoked) continue
            await self.db
              .collection(COLLECTIONS.JOB_CHATS)
              .doc(item.docId)
              .collection(COLLECTIONS.JOB_CHAT_MESSAGES)
              .doc(item.msgId)
              .set({
                docId: item.docId,
                msgId: item.msgId,
                ciphertext: item.ciphertext,
                writerPublicKey: item.writerPublicKey,
                signature: item.signature,
                timestamp: item.timestamp || Date.now()
              })
            flushed += 1
          } catch (err) {
            if (isTransientNetworkError(err)) {
              remaining.push(item)
            }
          }
        }
        writeOfflineChatOutbox(remaining)
        return { attempted: queued.length, flushed, remaining: remaining.length }
      })
      .catch(() => ({ attempted: queued.length, flushed: 0, remaining: queued.length }))
  },

  registerUserPublicKeyForChat(docId, passphrase = '', options = {}) {
    if (!docId) return Promise.resolve(null)
    const cleanMode = options.mode === 'editor' && options.editorSecret ? 'editor' : 'chat'
    const secretForProof =
      cleanMode === 'editor' ? String(options.editorSecret || '').trim() : String(passphrase || '').trim()
    if (!secretForProof) {
      return Promise.resolve(null)
    }

    const authInput =
      cleanMode === 'editor'
        ? SIGNING_CONTRACTS.sharedJobEditorAuthInput(docId, secretForProof)
        : SIGNING_CONTRACTS.sharedJobChatAuthInput(docId, secretForProof)

    return Promise.all([
      core.CryptoKeys.getOrCreateUserKeyPair(),
      core.CryptoKeys.sha256Hex(authInput)
    ])
      .then(([userKey, authProof]) => {
        const payloadToSign = SIGNING_CONTRACTS.registerSharedJobParticipant(
          docId,
          cleanMode,
          authProof
        )
        return core.CryptoKeys.signPayload(userKey.privateKey, payloadToSign).then((signature) =>
          core.callCloudFunction(
            'registerSharedJobParticipant',
            {
              docId,
              mode: cleanMode,
              authProof,
              participantPublicKey: userKey.publicKeyBase64,
              signature
            },
            options
          )
        )
      })
      .catch((err) => {
        console.warn('registerUserPublicKeyForChat warning:', err)
        return null
      })
  },

  isChatParticipantRevoked(docId) {
    if (!docId) return Promise.resolve(false)
    const self = this
    let publicKey = ''
    return Promise.all([
      core.CryptoKeys.getOrCreateUserKeyPair(),
      self.init()
    ]).then(([userKey]) => {
      publicKey = userKey.publicKeyBase64
      return self.db.collection(COLLECTIONS.SHARED_JOBS).doc(docId).get()
    }).then((doc) => {
      if (!doc || !doc.exists) return false
      const data = doc.data() || {}
      const revoked = Array.isArray(data.revokedPublicKeys) ? data.revokedPublicKeys : []
      return revoked.includes(publicKey)
    }).catch(() => false)
  },

  subscribeToSharedHabitMessages(docId, passphrase, onMessagesUpdatedCallback) {
    if (!docId) return () => {}
    const self = this
    let activeSub = null
    let shareWatchSub = null
    let isCancelled = false
    const secretKey = passphrase || 'habitual_chat_key_' + docId
    let revoked = false

    const handleRevoked = () => {
      if (revoked) return
      revoked = true
      if (typeof activeSub === 'function') {
        activeSub()
        activeSub = null
      }
      if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
    }

    Promise.all([self.init(), core.CryptoKeys.getOrCreateUserKeyPair()])
      .then(([, userKey]) => {
        if (isCancelled) return
        const myPk = userKey?.publicKeyBase64 || ''
        return self.isChatParticipantRevoked(docId).then((isRevoked) => {
          if (isCancelled) return
          if (isRevoked) {
            handleRevoked()
            return
          }
          const shareRef = self.db.collection(COLLECTIONS.SHARED_JOBS).doc(docId)
          if (shareRef && typeof shareRef.onSnapshot === 'function') {
            shareWatchSub = shareRef.onSnapshot(
              (shareDoc) => {
                const sData = shareDoc && shareDoc.exists ? shareDoc.data() || {} : null
                const revList = Array.isArray(sData?.revokedPublicKeys) ? sData.revokedPublicKeys : []
                if (myPk && revList.includes(myPk)) {
                  handleRevoked()
                }
              },
              () => {}
            )
          }
          const colRef = self.db
            .collection(COLLECTIONS.JOB_CHATS)
            .doc(docId)
            .collection(COLLECTIONS.JOB_CHAT_MESSAGES)
          activeSub = colRef.onSnapshot(
            (snapshot) => {
              if (revoked) {
                if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
                return
              }
              if (!snapshot || !snapshot.docs) {
                if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
                return
              }
              const rawDocs = snapshot.docs.map((d) => ({
                ...(d.data() || {}),
                msgId: d.id
              }))
              Promise.all(
                rawDocs.map((msg) => {
                  if (!msg.ciphertext || !msg.writerPublicKey || !msg.signature) {
                    return Promise.resolve(null)
                  }
                  const signedStr = `${docId}:${msg.msgId}:${msg.ciphertext}`
                  return core.CryptoKeys.verifySignature(
                    msg.writerPublicKey,
                    msg.signature,
                    signedStr
                  )
                    .then((valid) => {
                      if (!valid) return null
                      return core.CryptoKeys.decryptChatMessage(msg.ciphertext, secretKey)
                    })
                    .then((decrypted) =>
                      decrypted
                        ? {
                            ...decrypted,
                            msgId: msg.msgId,
                            writerPublicKey: msg.writerPublicKey,
                            verified: true
                          }
                        : null
                    )
                    .catch(() => null)
                })
              ).then((decryptedList) => {
                if (revoked || isCancelled) return
                const validMsgs = decryptedList
                  .filter(Boolean)
                  .sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))

                const targetJob = (core.state?.jobs || []).find(
                  (h) =>
                    h.id === docId ||
                    (h.sharing &&
                      (h.sharing.docId === docId || h.sharing.collection === docId))
                )

                let localChatModified = false
                validMsgs.forEach((m) => {
                  const msgWriterKey = m.writerPublicKey || m.senderPublicKey || ''
                  if (targetJob && m.msgId && m.text) {
                    if (!targetJob.chat) targetJob.chat = {}
                    const existingEntry = targetJob.chat[m.msgId]
                    if (!existingEntry || (!existingEntry.verified && m.verified)) {
                      targetJob.chat[m.msgId] = {
                        ...(existingEntry || {}),
                        txt: m.text,
                        senderName: m.senderName || existingEntry?.senderName || 'Participant',
                        senderRole: m.senderRole || existingEntry?.senderRole || '',
                        senderPublicKey: msgWriterKey || existingEntry?.senderPublicKey || '',
                        writerPublicKey: msgWriterKey || existingEntry?.writerPublicKey || '',
                        timestamp: m.timestamp || existingEntry?.timestamp || Date.now(),
                        verified: Boolean(m.verified)
                      }
                      localChatModified = true
                    }
                  }

                  // Trigger notification when a message is posted by a DIFFERENT public key
                  if (msgWriterKey && msgWriterKey !== core.CLIENT_ID) {
                    core.NotificationService.notifyJobParticipants({
                      job: targetJob,
                      jobId: targetJob?.id || docId,
                      docId,
                      msgId: m.msgId,
                      writerPublicKey: msgWriterKey,
                      senderName: m.senderName || 'Participant',
                      senderRole: m.senderRole || '',
                      text: m.text || '',
                      mediaUrl: m.mediaUrl || null,
                      timestamp: m.timestamp || Date.now()
                    })
                  }
                })

                if (localChatModified && targetJob) {
                  core.saveState(true)
                }

                if (onMessagesUpdatedCallback) onMessagesUpdatedCallback(validMsgs)
              })
            },
            () => {
              if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
            }
          )
        })
      })
      .catch(() => {
        if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
      })

    return () => {
      isCancelled = true
      if (typeof activeSub === 'function') activeSub()
      if (typeof shareWatchSub === 'function') shareWatchSub()
    }
  },

  sendSharedHabitMessage(docId, text, senderName, sharedPassword, customMsgId = '') {
    if (!docId || !text) {
      return Promise.reject(new Error('docId and message text are required'))
    }
    const self = this
    const msgId =
      customMsgId ||
      'msg_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8)
    const secretKey = sharedPassword || 'habitual_chat_key_' + docId

    return self.isChatParticipantRevoked(docId).then((revoked) => {
      if (revoked) {
        throw new Error('This device has been revoked from shared-job chat.')
      }
      return core.CryptoKeys.getOrCreateUserKeyPair()
    }).then((userKey) => {
      const payloadObj = {
        text,
        senderName:
          senderName ||
          (core.state.profile && core.state.profile.displayName) ||
          (core.state.role === 'shop'
            ? 'Bike Shop'
            : core.state.role === 'mechanic'
              ? 'Mechanic'
              : core.state.role === 'receptionist'
                ? 'Receptionist'
                : 'Customer'),
        senderRole: core.state.role || 'customer',
        senderPublicKey: userKey.publicKeyBase64,
        timestamp: Date.now()
      }

      return core.CryptoKeys.encryptChatMessage(payloadObj, secretKey).then((ciphertext) => {
        const payloadToSign = `${docId}:${msgId}:${ciphertext}`
        return core.CryptoKeys.signPayload(userKey.privateKey, payloadToSign).then((sig) => {
          const envelope = {
            docId,
            msgId,
            ciphertext,
            writerPublicKey: userKey.publicKeyBase64,
            signature: sig,
            timestamp: Date.now()
          }
          if (typeof navigator !== 'undefined' && navigator.onLine === false) {
            enqueueOfflineChatEnvelope(envelope)
            return { ...payloadObj, queuedOffline: true }
          }
          return self
            .init()
            .then(async () => {
              // Ensure LAN/cloud-synced workshop staff devices (Receptionist, Mechanic) register their
              // ECDSA public key on shared_jobs/{docId} via editorSecret/chat password before posting chat.
              const shareSnap = await self.db
                .collection(COLLECTIONS.SHARED_JOBS)
                .doc(docId)
                .get()
                .catch(() => null)
              if (shareSnap && shareSnap.exists) {
                const sData = shareSnap.data() || {}
                const allowed = Array.isArray(sData.allowedPublicKeys)
                  ? sData.allowedPublicKeys
                  : []
                const chatKeys = Array.isArray(sData.chatPublicKeys) ? sData.chatPublicKeys : []
                const owner = sData.ownerPublicKey || sData.writerPublicKey || ''
                const isAuthorized =
                  owner === userKey.publicKeyBase64 ||
                  allowed.includes(userKey.publicKeyBase64) ||
                  chatKeys.includes(userKey.publicKeyBase64)
                if (!isAuthorized) {
                  const localJob = (core.state?.jobs || []).find(
                    (h) =>
                      h &&
                      (h.id === docId ||
                        (h.sharing &&
                          (h.sharing.docId === docId || h.sharing.collection === docId)))
                  )
                  if (
                    localJob?.sharing &&
                    !localJob.sharing.readOnly &&
                    localJob.sharing.editorSecret
                  ) {
                    await self.registerUserPublicKeyForChat(docId, sharedPassword, {
                      mode: 'editor',
                      editorSecret: localJob.sharing.editorSecret
                    })
                  } else if (sharedPassword) {
                    await self.registerUserPublicKeyForChat(docId, sharedPassword, {
                      mode: 'chat'
                    })
                  }
                }
              }
              return self.db
                .collection(COLLECTIONS.JOB_CHATS)
                .doc(docId)
                .collection(COLLECTIONS.JOB_CHAT_MESSAGES)
                .doc(msgId)
                .set(envelope)
                .then(() => payloadObj)
            })
            .catch((err) => {
              if (isTransientNetworkError(err)) {
                enqueueOfflineChatEnvelope(envelope)
                return { ...payloadObj, queuedOffline: true }
              }
              throw err
            })
        })
      })
    })
  },
  }
}
