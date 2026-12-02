import { COLLECTIONS } from '../core/constants.js'

export function createFirestoreChatMethods(core) {
  return {
  registerUserPublicKeyForChat(docId) {
    if (!docId) return Promise.resolve(null)
    const self = this
    return core.CryptoKeys.getOrCreateUserKeyPair()
      .then((userKey) =>
        self.init().then(() => {
          const pubKey = userKey.publicKeyBase64
          const docRef = self.db.collection(COLLECTIONS.SHARED_JOBS).doc(docId)
          return docRef.get().then((snap) => {
            if (snap && snap.exists) {
              const data = snap.data() || {}
              const allowed = Array.isArray(data.allowedPublicKeys)
                ? data.allowedPublicKeys
                : []
              if (!allowed.includes(pubKey)) {
                const updated = Array.from(new Set([...allowed, pubKey]))
                return docRef.set({ allowedPublicKeys: updated }, { merge: true })
              }
            }
          })
        })
      )
      .catch((err) => {
        console.warn('registerUserPublicKeyForChat warning:', err)
      })
  },

  subscribeToSharedHabitMessages(docId, passphrase, onMessagesUpdatedCallback) {
    if (!docId) return () => {}
    const self = this
    let activeSub = null
    let isCancelled = false
    const secretKey = passphrase || 'habitual_chat_key_' + docId

    self
      .init()
      .then(() => {
        if (isCancelled) return
        const colRef = self.db.collection(COLLECTIONS.JOB_CHATS).doc(docId).collection(COLLECTIONS.JOB_CHAT_MESSAGES)
        activeSub = colRef.onSnapshot(
          (snapshot) => {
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
      .catch(() => {
        if (onMessagesUpdatedCallback) onMessagesUpdatedCallback([])
      })

    return () => {
      isCancelled = true
      if (typeof activeSub === 'function') activeSub()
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

    return core.CryptoKeys.getOrCreateUserKeyPair().then((userKey) => {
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
        return core.CryptoKeys.signPayload(userKey.privateKey, payloadToSign).then((sig) =>
          self.init().then(() =>
            self.db
              .collection(COLLECTIONS.JOB_CHATS)
              .doc(docId)
              .collection(COLLECTIONS.JOB_CHAT_MESSAGES)
              .doc(msgId)
              .set({
                docId,
                msgId,
                ciphertext,
                writerPublicKey: userKey.publicKeyBase64,
                signature: sig,
                timestamp: Date.now()
              })
              .then(() => payloadObj)
          )
        )
      })
    })
  },
  }
}
