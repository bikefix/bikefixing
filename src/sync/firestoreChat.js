import {
  COLLECTIONS,
  STORAGE_KEYS,
  SIGNING_CONTRACTS,
  MAX_CHAT_CIPHERTEXT_CHARS,
  normalizeVoiceNote,
  formatVoiceNoteLabel
} from '../core/constants.js'
import { logger } from '../core/logger.js'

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

function readOfflineChatDeleteOutbox() {
  if (typeof localStorage === 'undefined') return []
  try {
    const parsed = JSON.parse(
      localStorage.getItem(STORAGE_KEYS.OFFLINE_CHAT_DELETE_OUTBOX) || '[]'
    )
    return Array.isArray(parsed) ? parsed.filter((d) => d && d.docId) : []
  } catch {
    return []
  }
}

function writeOfflineChatDeleteOutbox(items) {
  if (typeof localStorage === 'undefined') return
  try {
    if (!items || items.length === 0) {
      localStorage.removeItem(STORAGE_KEYS.OFFLINE_CHAT_DELETE_OUTBOX)
    } else {
      localStorage.setItem(STORAGE_KEYS.OFFLINE_CHAT_DELETE_OUTBOX, JSON.stringify(items))
    }
  } catch {
    // ignore storage errors
  }
}

function enqueueOfflineChatDelete(entry) {
  const list = readOfflineChatDeleteOutbox()
  const idx = list.findIndex((item) => item.docId === entry.docId)
  if (idx >= 0) {
    list[idx] = {
      docId: entry.docId,
      deleteShareDoc: Boolean(list[idx].deleteShareDoc || entry.deleteShareDoc)
    }
  } else {
    list.push({ docId: entry.docId, deleteShareDoc: Boolean(entry.deleteShareDoc) })
  }
  writeOfflineChatDeleteOutbox(list)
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

function findChatThreadByDocId(core, docId) {
  if (typeof core.findThreadAcrossDomains === 'function') {
    const hit = core.findThreadAcrossDomains(docId)
    if (hit && hit.thread) return hit.thread
  }
  const candidates = [
    ...(core.state?.jobs || []),
    ...(core.state?.directChats || [])
  ]
  return candidates.find(
    (h) =>
      h &&
      (h.id === docId ||
        (h.sharing && (h.sharing.docId === docId || h.sharing.collection === docId)))
  )
}

function saveChatThreadDomain(core, threadId, skipRemote = true) {
  if (typeof core.findThreadAcrossDomains === 'function' && typeof core.saveDomainState === 'function') {
    const hit = core.findThreadAcrossDomains(threadId)
    if (hit && hit.domain) {
      core.saveDomainState(hit.domain, skipRemote)
      return
    }
  }
  if (typeof core.saveState === 'function') {
    core.saveState(skipRemote)
  }
}

export function createFirestoreChatMethods(core) {
  return {
  getOfflineChatOutbox() {
    return readOfflineChatOutbox()
  },

  getOfflineChatDeleteOutbox() {
    return readOfflineChatDeleteOutbox()
  },

  flushOfflineChatDeleteOutbox() {
    const queued = readOfflineChatDeleteOutbox()
    if (queued.length === 0) {
      return Promise.resolve({ attempted: 0, flushed: 0, remaining: 0 })
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      return Promise.resolve({ attempted: 0, flushed: 0, remaining: queued.length })
    }
    const self = this
    return (async () => {
      const remaining = []
      let flushed = 0
      for (const item of queued) {
        try {
          const res = await self.requestSharedConversationDeletion(item.docId, {
            deleteShareDoc: Boolean(item.deleteShareDoc),
            skipQueueOnOffline: true
          })
          if (res && res.queuedOffline) {
            remaining.push(item)
          } else {
            flushed += 1
          }
        } catch (err) {
          if (isTransientNetworkError(err)) {
            remaining.push(item)
          }
        }
      }
      writeOfflineChatDeleteOutbox(remaining)
      return { attempted: queued.length, flushed, remaining: remaining.length }
    })()
  },

  requestSharedConversationDeletion(docId, options = {}) {
    const cleanDocId = String(docId || '').trim()
    if (!cleanDocId) return Promise.resolve(null)
    const deleteShareDoc = Boolean(options.deleteShareDoc)
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      if (!options.skipQueueOnOffline) {
        enqueueOfflineChatDelete({ docId: cleanDocId, deleteShareDoc })
      }
      return Promise.resolve({ queuedOffline: true, docId: cleanDocId })
    }

    const self = this
    const timestamp = Date.now()
    const payload = SIGNING_CONTRACTS.deleteSharedConversation(
      cleanDocId,
      deleteShareDoc,
      timestamp
    )
    return self
      .init()
      .then(() => core.CryptoKeys.getOrCreateUserKeyPair())
      .then((userKey) =>
        core.CryptoKeys.signPayload(userKey.privateKey, payload).then((signature) =>
          core.callCloudFunction(
            'deleteSharedConversation',
            {
              docId: cleanDocId,
              deleteShareDoc,
              participantPublicKey: userKey.publicKeyBase64,
              timestamp,
              signature
            },
            options
          )
        )
      )
      .catch((err) => {
        if (isTransientNetworkError(err)) {
          if (!options.skipQueueOnOffline) {
            enqueueOfflineChatDelete({ docId: cleanDocId, deleteShareDoc })
          }
          return { queuedOffline: true, docId: cleanDocId }
        }
        throw err
      })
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
        let localChatModified = false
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
            const targetThread = findChatThreadByDocId(core, item.docId)
            if (targetThread?.chat?.[item.msgId]?.pending) {
              delete targetThread.chat[item.msgId].pending
              targetThread.chat[item.msgId].synced = true
              localChatModified = true
            }
            flushed += 1
          } catch (err) {
            if (isTransientNetworkError(err)) {
              remaining.push(item)
            }
          }
        }
        writeOfflineChatOutbox(remaining)
        if (localChatModified) {
          if (typeof core.saveDomainState === 'function') {
            core.saveDomainState('workshop', true)
            core.saveDomainState('rider', true)
          } else if (typeof core.saveState === 'function') {
            core.saveState(true)
          }
        }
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
        logger.warn('registerUserPublicKeyForChat warning:', err)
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
              const rawDocs = snapshot.docs
                .filter((d) => !(d.metadata && d.metadata.hasPendingWrites))
                .map((d) => ({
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

                const deletedDirectIds = Array.isArray(core.state?.deletedDirectChatIds)
                  ? core.state.deletedDirectChatIds
                  : []
                const targetJob = findChatThreadByDocId(core, docId)
                if (!targetJob && deletedDirectIds.includes(docId)) {
                  if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
                  return
                }
                const chatClearedAt = Number(targetJob?.chatClearedAt || 0) || 0
                const afterClearMsgs =
                  chatClearedAt > 0
                    ? validMsgs.filter((m) => (Number(m.timestamp || 0) || 0) > chatClearedAt)
                    : validMsgs

                const endControlMsgs = afterClearMsgs.filter(
                  (m) => m && m.type === 'conversation_ended'
                )
                const filteredMsgs = afterClearMsgs.filter(
                  (m) => !m || m.type !== 'conversation_ended'
                )

                let localChatModified = false
                filteredMsgs.forEach((m) => {
                  const msgWriterKey = m.writerPublicKey || m.senderPublicKey || ''
                  const voiceNote = normalizeVoiceNote(m.voiceNote)
                  const msgText =
                    m.text || (voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : '')
                  const alreadyStoredLocally = Boolean(targetJob?.chat?.[m.msgId])
                  if (targetJob && m.msgId && (msgText || voiceNote)) {
                    if (!targetJob.chat) targetJob.chat = {}
                    const existingEntry = targetJob.chat[m.msgId]
                    if (
                      !existingEntry ||
                      existingEntry.pending ||
                      (!existingEntry.verified && m.verified) ||
                      (!existingEntry.voiceNote && voiceNote)
                    ) {
                      const updatedEntry = {
                        ...(existingEntry || {}),
                        txt: msgText,
                        ...(voiceNote ? { voiceNote } : {}),
                        senderName: m.senderName || existingEntry?.senderName || 'Participant',
                        senderRole: m.senderRole || existingEntry?.senderRole || '',
                        senderPublicKey: msgWriterKey || existingEntry?.senderPublicKey || '',
                        writerPublicKey: msgWriterKey || existingEntry?.writerPublicKey || '',
                        timestamp: m.timestamp || existingEntry?.timestamp || Date.now(),
                        verified: Boolean(m.verified),
                        ...(m.verified ? { synced: true } : {})
                      }
                      if (m.verified) {
                        delete updatedEntry.pending
                      }
                      targetJob.chat[m.msgId] = updatedEntry
                      localChatModified = true
                    }
                  }

                  // Trigger notification when a message is posted by a DIFFERENT public key
                  if (
                    msgWriterKey &&
                    msgWriterKey !== core.CLIENT_ID &&
                    !alreadyStoredLocally
                  ) {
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
                      timestamp: m.timestamp || Date.now(),
                      persistSeenEvent: false
                    })
                  }
                })

                const activeEndFromPeer = [...endControlMsgs]
                  .reverse()
                  .find((m) => {
                    const msgKey = m.writerPublicKey || m.senderPublicKey || ''
                    if (myPk && msgKey === myPk) return false
                    if (core.CLIENT_ID && msgKey === core.CLIENT_ID) return false
                    const endTs = Number(m.timestamp || 0) || 0
                    const senderContinuedLater = filteredMsgs.some((fm) => {
                      const fmKey = fm.writerPublicKey || fm.senderPublicKey || ''
                      return (!msgKey || fmKey === msgKey) && (Number(fm.timestamp || 0) || 0) > endTs
                    })
                    return !senderContinuedLater
                  })

                let endedStateChanged = false
                if (targetJob && activeEndFromPeer) {
                  const nextEnd = {
                    endedAt: Number(activeEndFromPeer.timestamp || Date.now()) || Date.now(),
                    endedByName: String(
                      activeEndFromPeer.endedByName || activeEndFromPeer.senderName || 'Other user'
                    ).trim(),
                    endedByRole: String(activeEndFromPeer.senderRole || '').trim(),
                    endedByPublicKey:
                      activeEndFromPeer.writerPublicKey || activeEndFromPeer.senderPublicKey || ''
                  }
                  const prevEndAt = Number(targetJob.conversationEnded?.endedAt || 0) || 0
                  const clearedByTombstone = chatClearedAt > 0 && nextEnd.endedAt <= chatClearedAt
                  if (!clearedByTombstone && (!targetJob.conversationEnded || nextEnd.endedAt > prevEndAt)) {
                    targetJob.conversationEnded = nextEnd
                    localChatModified = true
                    endedStateChanged = true
                    const msgKey = nextEnd.endedByPublicKey
                    if (msgKey && msgKey !== core.CLIENT_ID) {
                      core.NotificationService.notifyJobParticipants({
                        job: targetJob,
                        jobId: targetJob?.id || docId,
                        docId,
                        msgId: activeEndFromPeer.msgId,
                        writerPublicKey: msgKey,
                        senderName: nextEnd.endedByName,
                        senderRole: nextEnd.endedByRole,
                        text: `${nextEnd.endedByName} ended the conversation`,
                        timestamp: nextEnd.endedAt,
                        persistSeenEvent: false
                      })
                    }
                  }
                }

                if (localChatModified && targetJob) {
                  saveChatThreadDomain(core, targetJob.id || docId, true)
                }
                if (endedStateChanged && typeof core.emitChange === 'function') {
                  core.emitChange('conversation_ended', {
                    docId,
                    threadId: targetJob?.id || docId,
                    conversationEnded: targetJob.conversationEnded
                  })
                }

                if (onMessagesUpdatedCallback) onMessagesUpdatedCallback(filteredMsgs)
              })
            },
            () => {
              if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
            },
            { includeMetadataChanges: true }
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

  sendSharedHabitMessage(
    docId,
    text,
    senderName,
    sharedPassword,
    customMsgId = '',
    options = {}
  ) {
    const cleanVoiceNote = options?.voiceNote ? normalizeVoiceNote(options.voiceNote) : null
    if (options?.voiceNote && !cleanVoiceNote) {
      return Promise.reject(
        new Error('Voice note is invalid or too large to encrypt within message size limits.')
      )
    }
    const cleanText =
      String(text || '').trim() ||
      (cleanVoiceNote ? formatVoiceNoteLabel(cleanVoiceNote.durationSec) : '')
    if (!docId || !cleanText) {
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
        text: cleanText,
        ...(cleanVoiceNote ? { voiceNote: cleanVoiceNote } : {}),
        ...(options?.type ? { type: options.type } : {}),
        ...(options?.endedByName ? { endedByName: options.endedByName } : {}),
        senderName:
          senderName ||
          (core.state.profile && core.state.profile.displayName) ||
          (core.isWorkshopStaffRole?.() ? 'Workshop' : 'Rider'),
        senderRole: core.state.role || 'customer',
        senderPublicKey: userKey.publicKeyBase64,
        timestamp: Date.now()
      }

      return core.CryptoKeys.encryptChatMessage(payloadObj, secretKey).then((ciphertext) => {
        if (ciphertext.length > MAX_CHAT_CIPHERTEXT_CHARS) {
          throw new Error('Voice note is too large for an encrypted chat message. Keep it shorter.')
        }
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
                  const localJob = options?.sharingOverride
                    ? { sharing: options.sharingOverride }
                    : findChatThreadByDocId(core, docId)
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
