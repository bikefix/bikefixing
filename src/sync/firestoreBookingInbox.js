import { getServerTimestamp } from './firebaseClient.js'
import { COLLECTIONS, STORAGE_KEYS, SIGNING_CONTRACTS } from '../core/constants.js'
import { hashNow } from '../core/geoPricing.js'
import { playFreewheelSound } from '../core/freewheelSound.js'
import { logger } from '../core/logger.js'
import { t } from '../i18n/index.js'

const MAX_STORED_PROCESSED_IDS = 300

function readJsonArrayStorage(key) {
  if (typeof localStorage === 'undefined') return []
  try {
    const parsed = JSON.parse(localStorage.getItem(key) || '[]')
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function writeJsonArrayStorage(key, list) {
  if (typeof localStorage === 'undefined') return
  try {
    if (!Array.isArray(list) || list.length === 0) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, JSON.stringify(list))
    }
  } catch {
    // ignore storage errors
  }
}

function readOfflineBookingOutbox() {
  return readJsonArrayStorage(STORAGE_KEYS.OFFLINE_BOOKING_OUTBOX).filter(
    (item) =>
      item &&
      ((typeof item.jobId === 'string' && item.jobId) ||
        (typeof item.directChatId === 'string' && item.directChatId))
  )
}

function writeOfflineBookingOutbox(entries) {
  const byKey = new Map()
  ;(entries || []).forEach((item) => {
    const key =
      item && typeof item.directChatId === 'string' && item.directChatId
        ? `chat:${item.directChatId}`
        : item && typeof item.jobId === 'string' && item.jobId
          ? `job:${item.jobId}`
          : ''
    if (key) {
      byKey.set(key, {
        ...(item.jobId ? { jobId: item.jobId } : {}),
        ...(item.directChatId ? { directChatId: item.directChatId, kind: 'direct_chat' } : {}),
        shopId: String(item.shopId || '').trim(),
        bookingEncryptionPublicKey: String(item.bookingEncryptionPublicKey || '').trim(),
        queuedAt: Number(item.queuedAt || Date.now()) || Date.now()
      })
    }
  })
  writeJsonArrayStorage(STORAGE_KEYS.OFFLINE_BOOKING_OUTBOX, Array.from(byKey.values()))
}

function readProcessedBookingRequestIds() {
  return new Set(
    readJsonArrayStorage(STORAGE_KEYS.PROCESSED_BOOKING_REQUESTS).filter(
      (id) => typeof id === 'string' && id
    )
  )
}

function persistProcessedBookingRequestId(requestId) {
  if (!requestId) return
  const list = readJsonArrayStorage(STORAGE_KEYS.PROCESSED_BOOKING_REQUESTS).filter(
    (id) => typeof id === 'string' && id && id !== requestId
  )
  list.push(requestId)
  if (list.length > MAX_STORED_PROCESSED_IDS) {
    list.splice(0, list.length - MAX_STORED_PROCESSED_IDS)
  }
  writeJsonArrayStorage(STORAGE_KEYS.PROCESSED_BOOKING_REQUESTS, list)
}

export function createFirestoreBookingInboxMethods(core) {
  return {
    bookingInboxUnsubscribe: null,
    bookingInboxLanUnsubscribe: null,
    bookingInboxShopId: '',
    bookingInboxKeyPub: '',
    _processedBookingReqIds: null,
    _inFlightBookingReqIds: {},

    getOfflineBookingOutbox() {
      return readOfflineBookingOutbox()
    },

    _enqueueOfflineBookingRequest(entry) {
      if (!entry || (!entry.jobId && !entry.directChatId)) return
      const existing = readOfflineBookingOutbox()
      existing.push({
        ...(entry.jobId ? { jobId: entry.jobId } : {}),
        ...(entry.directChatId ? { directChatId: entry.directChatId, kind: 'direct_chat' } : {}),
        shopId: String(entry.shopId || '').trim(),
        bookingEncryptionPublicKey: String(entry.bookingEncryptionPublicKey || '').trim(),
        queuedAt: Date.now()
      })
      writeOfflineBookingOutbox(existing)
    },

    _removeOfflineBookingRequest(id) {
      if (!id) return
      const next = readOfflineBookingOutbox().filter(
        (item) => item.jobId !== id && item.directChatId !== id
      )
      writeOfflineBookingOutbox(next)
    },

    async _resolveShopBookingKey(shopId, explicitKey = '') {
      const cleanExplicit = String(explicitKey || '').trim()
      if (cleanExplicit) return { bookingEncryptionPublicKey: cleanExplicit, ownerPublicKey: '' }

      if (typeof core.fetchPublicShopBundle === 'function') {
        const bundle = await core.fetchPublicShopBundle(shopId).catch(() => null)
        if (bundle && bundle.ownerPublicKey && bundle.bookingEncryptionPublicKey) {
          const verified =
            typeof core.verifyPublicShopShareBundle === 'function'
              ? await core.verifyPublicShopShareBundle(bundle, bundle.ownerPublicKey).catch(() => ({
                  valid: false
                }))
              : { valid: true }
          if (verified && verified.valid) {
            return {
              bookingEncryptionPublicKey: String(bundle.bookingEncryptionPublicKey).trim(),
              ownerPublicKey: String(bundle.ownerPublicKey || '').trim()
            }
          }
        }
      }

      return { bookingEncryptionPublicKey: '', ownerPublicKey: '' }
    },

    async _sealAndDispatchInboxEnvelope({
      requestId,
      shopId,
      envelope,
      bookingEncKey,
      ephemeralLanUrl = '',
      lanOnly = false,
      skipFirestore = false
    }) {
      let envelopeSealed = false
      let lanSent = false
      let firestoreSent = false
      let lastFirestoreErr = null

      try {
        const userKey = await core.CryptoKeys.getOrCreateUserKeyPair()
        core.CLIENT_ID = userKey.publicKeyBase64

        const ciphertext = await core.CryptoKeys.sealForBookingPublicKey(envelope, bookingEncKey)
        const sigPayload = SIGNING_CONTRACTS.shopBookingRequest(shopId, requestId, ciphertext)
        const signature = await core.CryptoKeys.signPayload(userKey.privateKey, sigPayload)
        envelopeSealed = true

        const requestDoc = {
          shopId,
          requestId,
          ciphertext,
          writerPublicKey: userKey.publicKeyBase64,
          signature,
          status: 'pending'
        }

        if (ephemeralLanUrl && typeof core.SyncTargets?.LocalLAN?.postBookingRequest === 'function') {
          const lanRes = await core.SyncTargets.LocalLAN.postBookingRequest(
            ephemeralLanUrl,
            shopId,
            requestDoc
          ).catch(() => ({ sent: false }))
          lanSent = Boolean(lanRes && lanRes.sent)
        }

        if (!lanOnly && !skipFirestore) {
          try {
            await this.init()
            await this.db
              .collection(COLLECTIONS.SHOP_BOOKINGS)
              .doc(shopId)
              .collection(COLLECTIONS.SHOP_BOOKING_REQUESTS)
              .doc(requestId)
              .set({
                ...requestDoc,
                createdAt: getServerTimestamp()
              })
            firestoreSent = true
          } catch (fsErr) {
            lastFirestoreErr = fsErr
          }
        }
      } catch (err) {
        lastFirestoreErr = err
      }

      return { envelopeSealed, lanSent, firestoreSent, lastFirestoreErr }
    },

    async sendDirectChatToShopInbox(directChat, options = {}) {
      if (!directChat || !directChat.sharing?.docId || !directChat.sharing?.password) {
        return { sent: false, reason: 'NO_DIRECT_CHAT' }
      }
      const shopId = String(options.shopId || directChat.shopId || '').trim()
      if (!shopId) return { sent: false, reason: 'NO_SHOP_ID' }

      const resolved = await this._resolveShopBookingKey(
        shopId,
        options.bookingEncryptionPublicKey || ''
      )
      const bookingEncKey = resolved.bookingEncryptionPublicKey
      const docId = directChat.sharing.docId || directChat.id
      if (!bookingEncKey) {
        return { sent: false, reason: 'NO_SHOP_BOOKING_KEY', shopId, docId }
      }

      const requestId =
        String(directChat.inboxRequestId || '').trim() ||
        'creq_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false
      const dispatch = await this._sealAndDispatchInboxEnvelope({
        requestId,
        shopId,
        bookingEncKey,
        skipFirestore: isOffline,
        envelope: {
          v: 1,
          kind: 'direct_chat',
          docId,
          password: directChat.sharing.password,
          editorSecret: directChat.sharing.editorSecret || '',
          shopId,
          shopName: String(directChat.shopName || '').trim(),
          title: String(directChat.title || '').trim(),
          creatorName: String(directChat.creatorName || '').trim(),
          submittedAt: Date.now()
        }
      })

      if (dispatch.firestoreSent) {
        this._removeOfflineBookingRequest(directChat.id)
        directChat.inboxSent = true
        directChat.inboxRequestId = requestId
        core.saveState(true)
        return { sent: true, viaFirestore: true, shopId, requestId, docId }
      }

      this._enqueueOfflineBookingRequest({
        directChatId: directChat.id,
        shopId,
        bookingEncryptionPublicKey: bookingEncKey
      })
      return {
        sent: false,
        queuedOffline: true,
        shopId,
        docId,
        error: String(dispatch.lastFirestoreErr?.message || dispatch.lastFirestoreErr || '')
      }
    },

    /**
     * Customer-side: automatically uploads the E2EE shared_jobs document and sends an
     * ECDH-sealed, ECDSA-signed booking request into `shop_bookings/{shopId}/requests/{requestId}`
     * so the Bike Shop Owner / Receptionist receives it live in their Pending Approval queue.
     */
    async submitShopBookingRequest(jobOrId, options = {}) {
      const job =
        typeof jobOrId === 'string'
          ? (core.state?.jobs || []).find((j) => j && j.id === jobOrId)
          : jobOrId
      if (!job || !job.id) {
        return { sent: false, reason: 'JOB_NOT_FOUND' }
      }

      const shopId = String(options.shopId || job.shopId || '').trim()
      if (!shopId) {
        return { sent: false, reason: 'NO_SHOP_ID' }
      }

      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false
      const rawLanUrl = String(options.lanUrl || '').trim().replace(/\/+$/, '')
      const ephemeralLanUrl = /^https?:\/\/[^/\s]+/i.test(rawLanUrl) ? rawLanUrl : ''
      const lanOnly = Boolean(options.lanOnly && ephemeralLanUrl)
      const isContactUpdate = Boolean(options.isContactUpdate)
      const resolved = await this._resolveShopBookingKey(
        shopId,
        options.bookingEncryptionPublicKey || ''
      )
      const bookingEncKey = resolved.bookingEncryptionPublicKey
      if (resolved.ownerPublicKey && !job.shopPublicKey) {
        job.shopPublicKey = resolved.ownerPublicKey
        job.ownerPublicKey = resolved.ownerPublicKey
      }

      if (!bookingEncKey) {
        if (lanOnly) {
          return { sent: false, reason: 'NO_SHOP_BOOKING_KEY', shopId }
        }
        if (isOffline) {
          this._enqueueOfflineBookingRequest({
            jobId: job.id,
            shopId,
            bookingEncryptionPublicKey: ''
          })
          job.booking = {
            ...(job.booking || { status: 'pending' }),
            deliveryStatus: 'queued_offline'
          }
          core.saveState(true)
          core.emitChange('booking_request_queued', { jobId: job.id, shopId })
          return { sent: false, queuedOffline: true, shopId }
        }
        return { sent: false, reason: 'NO_SHOP_BOOKING_KEY', shopId }
      }

      // Ensure shared_jobs/{docId} exists (with shop's ownerPublicKey pre-authorized in allowedPublicKeys)
      await core.enableJobSharing(job.id, { allowOfflineFallback: true })
      const freshJob = (core.state?.jobs || []).find((j) => j && j.id === job.id) || job
      const missingSharing =
        !freshJob.sharing || !freshJob.sharing.docId || !freshJob.sharing.password
      if (missingSharing || (!ephemeralLanUrl && (isOffline || freshJob._shareQueuedOffline))) {
        if (lanOnly) {
          return { sent: false, reason: 'NO_SHARED_JOB', shopId }
        }
        this._enqueueOfflineBookingRequest({
          jobId: freshJob.id,
          shopId,
          bookingEncryptionPublicKey: bookingEncKey
        })
        freshJob.booking = {
          ...(freshJob.booking || { status: 'pending' }),
          deliveryStatus: 'queued_offline'
        }
        core.saveState(true)
        core.emitChange('booking_request_queued', { jobId: freshJob.id, shopId })
        return { sent: false, queuedOffline: true, shopId }
      }

      const requestId =
        !isContactUpdate && String(freshJob.booking?.bookingRequestId || '').trim()
          ? String(freshJob.booking.bookingRequestId).trim()
          : 'breq_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)

      const userKey = await core.CryptoKeys.getOrCreateUserKeyPair()
      core.CLIENT_ID = userKey.publicKeyBase64

      // Include E2EE snapshot encrypted with the job password when sending over LAN/offline
      // so the workshop can import the booking even with zero internet/Firestore access.
      const shouldAttachSnapshot = Boolean(ephemeralLanUrl || isOffline || freshJob._shareQueuedOffline)
      const sharedJobCiphertext =
        shouldAttachSnapshot && core.E2EE && typeof core.getPerHabitPayload === 'function'
          ? await core.E2EE.encrypt(
              core.getPerHabitPayload(freshJob),
              freshJob.sharing.password
            ).catch(() => '')
          : ''

      const envelope = {
        v: 1,
        docId: freshJob.sharing.docId,
        password: freshJob.sharing.password,
        editorSecret: freshJob.sharing.editorSecret || '',
        jobId: freshJob.id,
        shopId,
        ...(freshJob.booking?.deskToken ? { deskToken: freshJob.booking.deskToken } : {}),
        ...(isContactUpdate ? { isContactUpdate: true } : {}),
        ...(sharedJobCiphertext ? { sharedJobCiphertext } : {}),
        submittedAt: Date.now()
      }

      const {
        envelopeSealed,
        lanSent,
        firestoreSent,
        lastFirestoreErr
      } = await this._sealAndDispatchInboxEnvelope({
        requestId,
        shopId,
        envelope,
        bookingEncKey,
        ephemeralLanUrl,
        lanOnly,
        skipFirestore: isOffline || Boolean(freshJob._shareQueuedOffline)
      })

      if (lanOnly) {
        return {
          sent: lanSent,
          viaLan: lanSent,
          viaFirestore: false,
          shopId,
          requestId,
          docId: freshJob.sharing.docId
        }
      }

      if (firestoreSent) {
        this._removeOfflineBookingRequest(freshJob.id)
      } else {
        this._enqueueOfflineBookingRequest({
          jobId: freshJob.id,
          shopId,
          bookingEncryptionPublicKey: bookingEncKey
        })
      }

      if (firestoreSent || (envelopeSealed && lanSent)) {
        freshJob.booking = {
          ...(freshJob.booking || { status: 'pending' }),
          deliveryStatus: 'sent',
          bookingRequestId: requestId,
          ...(lanSent && !firestoreSent ? { deliveredVia: 'lan' } : {}),
          sentAt: Date.now()
        }
        core.saveState(true)
        if (firestoreSent && !isContactUpdate && !freshJob.booking?.walkInCheckIn) {
          this.watchOutgoingBookingRequest(shopId, requestId, freshJob.id).catch(() => {})
        }
        core.emitChange('booking_request_sent', {
          jobId: freshJob.id,
          shopId,
          requestId,
          docId: freshJob.sharing.docId,
          viaLan: lanSent,
          viaFirestore: firestoreSent
        })
        return {
          sent: true,
          viaLan: lanSent,
          viaFirestore: firestoreSent,
          shopId,
          requestId,
          docId: freshJob.sharing.docId
        }
      }

      freshJob.booking = {
        ...(freshJob.booking || { status: 'pending' }),
        deliveryStatus: 'queued_offline'
      }
      core.saveState(true)
      const errMsg = String(lastFirestoreErr?.message || lastFirestoreErr || '')
      core.emitChange('booking_request_queued', {
        jobId: freshJob.id,
        shopId,
        error: errMsg
      })
      return {
        sent: false,
        queuedOffline: true,
        shopId,
        error: errMsg
      }
    },

    async flushOfflineBookingOutbox() {
      const entries = readOfflineBookingOutbox()
      if (entries.length === 0) return { attempted: 0, flushed: 0 }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { attempted: 0, flushed: 0, offline: true }
      }
      let flushed = 0
      for (const entry of entries) {
        if (entry.directChatId) {
          const dc = (core.state?.directChats || []).find(
            (c) => c && c.id === entry.directChatId
          )
          if (!dc) {
            this._removeOfflineBookingRequest(entry.directChatId)
            continue
          }
          const res = await this.sendDirectChatToShopInbox(dc, {
            shopId: entry.shopId,
            bookingEncryptionPublicKey: entry.bookingEncryptionPublicKey
          }).catch(() => null)
          if (res && res.sent) flushed += 1
          continue
        }
        const job = (core.state?.jobs || []).find((j) => j && j.id === entry.jobId)
        if (!job) {
          this._removeOfflineBookingRequest(entry.jobId)
          continue
        }
        const res = await this.submitShopBookingRequest(job, {
          shopId: entry.shopId,
          bookingEncryptionPublicKey: entry.bookingEncryptionPublicKey
        }).catch(() => null)
        if (res && res.sent) {
          flushed += 1
        }
      }
      return { attempted: entries.length, flushed }
    },

    async _applyBookingRequestServerStamp(jobId, requestData) {
      if (!requestData || typeof requestData.instantBookingConfirmed !== 'boolean') {
        return { applied: false }
      }
      const job = (core.state?.jobs || []).find((j) => j && j.id === jobId)
      if (!job || !job.booking) return { applied: false }
      if (
        job.booking.status === 'rejected' ||
        job.booking.status === 'cancelled' ||
        job.booking.selfBooked ||
        job.booking.walkInCheckIn
      ) {
        return { applied: false }
      }

      const now = Date.now()
      const shopName = job.booking.shopName || job.shopName || 'Bike Shop'
      if (requestData.instantBookingConfirmed === true) {
        const alreadyVerified =
          job.booking.status === 'accepted' &&
          Boolean(job.booking.instantBooked) &&
          !job.booking.instantBookingPendingVerify &&
          Number(job.booking.instantBookingVerifiedAt || 0) > 0
        if (alreadyVerified) return { applied: false, confirmed: true }

        const confirmedTime =
          String(job.booking.shopConfirmedTime || '').trim() ||
          String(job.booking.customerDropOffTime || '').trim()
        job.booking = {
          ...job.booking,
          status: 'accepted',
          instantBooked: true,
          instantBookingPendingVerify: false,
          instantBookingVerifiedAt: now,
          instantBookingSince:
            String(requestData.instantBookingSince || '').trim() ||
            String(job.booking.instantBookingSince || '').trim(),
          shopConfirmedTime: confirmedTime,
          rejectionReason: '',
          decidedAt: job.booking.decidedAt || now,
          decidedBy: job.booking.decidedBy || `${shopName} (Instant Booking)`
        }
        job.updatedAt = Math.max(now, (Number(job.updatedAt || 0) || 0) + 1)
        await core.saveJob(job)
        core.emitChange('booking_instant_confirmed', {
          jobId: job.id,
          shopId: job.shopId,
          booking: { ...job.booking }
        })
        return { applied: true, confirmed: true }
      }

      // Server verified shop does NOT have Instant Booking enabled:
      // revert any optimistic instant confirmation from a stale client cache.
      if (job.booking.instantBookingPendingVerify || (job.booking.instantBooked && !job.booking.instantBookingVerifiedAt)) {
        job.booking = {
          ...job.booking,
          status: 'pending',
          instantBooked: false,
          instantBookingPendingVerify: false,
          shopConfirmedTime: '',
          decidedAt: 0,
          decidedBy: ''
        }
        job.updatedAt = Math.max(now, (Number(job.updatedAt || 0) || 0) + 1)
        await core.saveJob(job)
        core.emitChange('booking_instant_reverted', {
          jobId: job.id,
          shopId: job.shopId,
          booking: { ...job.booking }
        })
        return { applied: true, confirmed: false }
      }
      return { applied: false, confirmed: false }
    },

    async watchOutgoingBookingRequest(shopId, requestId, jobId) {
      const cleanShopId = String(shopId || '').trim()
      const cleanReqId = String(requestId || '').trim()
      if (!cleanShopId || !cleanReqId || !jobId) return null
      if (!this._outgoingBookingWatchers) this._outgoingBookingWatchers = new Map()
      const watchKey = `${cleanShopId}:${cleanReqId}`
      if (this._outgoingBookingWatchers.has(watchKey)) {
        return this._outgoingBookingWatchers.get(watchKey)
      }
      try {
        await this.init()
        const docRef = this.db
          .collection(COLLECTIONS.SHOP_BOOKINGS)
          .doc(cleanShopId)
          .collection(COLLECTIONS.SHOP_BOOKING_REQUESTS)
          .doc(cleanReqId)
        const unsub = docRef.onSnapshot(
          (snap) => {
            if (!snap || !snap.exists) return
            const data = snap.data() || {}
            if (typeof data.instantBookingConfirmed === 'boolean') {
              this._applyBookingRequestServerStamp(jobId, data).catch(() => {})
              const stop = this._outgoingBookingWatchers?.get(watchKey)
              if (typeof stop === 'function') {
                stop()
                this._outgoingBookingWatchers.delete(watchKey)
              }
            }
          },
          () => {}
        )
        this._outgoingBookingWatchers.set(watchKey, unsub)
        return unsub
      } catch {
        return null
      }
    },

    async reconcilePendingBookingRequests() {
      const jobs = Array.isArray(core.state?.jobs) ? core.state.jobs : []
      const candidates = jobs.filter(
        (j) =>
          j &&
          j.booking &&
          !j.booking.selfBooked &&
          j.booking.bookingRequestId &&
          j.booking.deliveryStatus === 'sent' &&
          j.booking.deliveredVia !== 'lan' &&
          (j.booking.status === 'pending' || Boolean(j.booking.instantBookingPendingVerify))
      )
      if (candidates.length === 0) return { checked: 0, updated: 0 }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return { checked: 0, updated: 0, offline: true }
      }
      let checked = 0
      let updated = 0
      try {
        await this.init()
        for (const job of candidates) {
          const shopId = String(job.shopId || '').trim()
          const reqId = String(job.booking.bookingRequestId || '').trim()
          if (!shopId || !reqId) continue
          checked += 1
          try {
            const snap = await this.db
              .collection(COLLECTIONS.SHOP_BOOKINGS)
              .doc(shopId)
              .collection(COLLECTIONS.SHOP_BOOKING_REQUESTS)
              .doc(reqId)
              .get()
            if (!snap || !snap.exists) continue
            const data = snap.data() || {}
            if (typeof data.instantBookingConfirmed === 'boolean') {
              const res = await this._applyBookingRequestServerStamp(job.id, data)
              if (res.applied) updated += 1
            } else if (data.status === 'pending') {
              await this.watchOutgoingBookingRequest(shopId, reqId, job.id)
            }
          } catch {
            // ignore individual doc read failure
          }
        }
      } catch {
        // ignore Firestore init error in offline/unit test mode
      }
      return { checked, updated }
    },

    async acknowledgeShopBookingRequest(
      shopId,
      requestId,
      status = 'imported',
      { viaLan = false } = {}
    ) {
      const cleanShopId = String(shopId || '').trim()
      const cleanReqId = String(requestId || '').trim()
      const cleanStatus = String(status || 'imported').trim()
      if (!cleanShopId || !cleanReqId) return false
      if (viaLan && typeof core.SyncTargets?.LocalLAN?.acknowledgeBookingRequest === 'function') {
        await core.SyncTargets.LocalLAN.acknowledgeBookingRequest(
          cleanShopId,
          cleanReqId,
          cleanStatus
        ).catch(() => false)
      }
      try {
        await this.init()
        const userKey = await core.CryptoKeys.getOrCreateUserKeyPair()
        const ackPayload = SIGNING_CONTRACTS.shopBookingAck(cleanShopId, cleanReqId, cleanStatus)
        const ackSignature = await core.CryptoKeys.signPayload(userKey.privateKey, ackPayload)
        await this.db
          .collection(COLLECTIONS.SHOP_BOOKINGS)
          .doc(cleanShopId)
          .collection(COLLECTIONS.SHOP_BOOKING_REQUESTS)
          .doc(cleanReqId)
          .update({
            status: cleanStatus,
            ackPublicKey: userKey.publicKeyBase64,
            ackSignature,
            ackAt: getServerTimestamp()
          })
        return true
      } catch {
        return viaLan
      }
    },

    async _ensureShopBookingKeyPair() {
      const profile = core.state?.profile || {}
      if (profile.bookingEncryptionPrivateKeyJwk && profile.bookingEncryptionPublicKey) {
        try {
          return await core.CryptoKeys.importBookingKeyPair({
            privateKeyJwk: profile.bookingEncryptionPrivateKeyJwk,
            publicKeySpki: profile.bookingEncryptionPublicKey
          })
        } catch {
          // fall through to getOrCreateBookingKeyPair
        }
      }
      return core.CryptoKeys.getOrCreateBookingKeyPair()
    },

    async _processIncomingDirectChatRequest(
      shopId,
      requestId,
      writerPk,
      envelope,
      { viaLan = false } = {}
    ) {
      const docId = String(envelope?.docId || '').trim()
      const password = String(envelope?.password || '').trim()
      const editorSecret = String(envelope?.editorSecret || '').trim()
      if (!docId || !password) {
        return { skipped: true, reason: 'INCOMPLETE_ENVELOPE' }
      }
      if (!core.state) core.state = { directChats: [] }
      if (!Array.isArray(core.state.directChats)) core.state.directChats = []

      const deletedDirectIds = Array.isArray(core.state.deletedDirectChatIds)
        ? core.state.deletedDirectChatIds
        : []
      if (deletedDirectIds.includes(docId)) {
        this._processedBookingReqIds.add(requestId)
        persistProcessedBookingRequestId(requestId)
        this.acknowledgeShopBookingRequest(shopId, requestId, 'imported', { viaLan }).catch(
          () => {}
        )
        return { skipped: true, reason: 'DIRECT_CHAT_DELETED', directChatId: docId }
      }

      const existing = core.state.directChats.find(
        (dc) =>
          dc &&
          (dc.id === docId ||
            (dc.sharing && (dc.sharing.docId === docId || dc.sharing.collection === docId)))
      )
      if (existing) {
        this._processedBookingReqIds.add(requestId)
        persistProcessedBookingRequestId(requestId)
        this.acknowledgeShopBookingRequest(shopId, requestId, 'imported', { viaLan }).catch(
          () => {}
        )
        if (typeof this.ensureAllPerHabitLiveSyncs === 'function') {
          this.ensureAllPerHabitLiveSyncs()
        }
        return { alreadyImported: true, directChatId: existing.id }
      }

      const userKey = await core.CryptoKeys.getOrCreateUserKeyPair()
      core.CLIENT_ID = userKey.publicKeyBase64

      const remoteMeta = await this.downloadPerHabitBackup(docId, password, {
        readOnly: false
      }).catch(() => null)

      const allowedKeys = Array.isArray(remoteMeta?.sharing?.allowedPublicKeys)
        ? remoteMeta.sharing.allowedPublicKeys
        : []
      const isAlreadyAuthorized =
        remoteMeta?.sharing?.ownerPublicKey === userKey.publicKeyBase64 ||
        allowedKeys.includes(userKey.publicKeyBase64)
      if (!isAlreadyAuthorized && typeof this.registerUserPublicKeyForChat === 'function') {
        await this.registerUserPublicKeyForChat(
          docId,
          password,
          editorSecret ? { mode: 'editor', editorSecret } : { mode: 'chat' }
        ).catch(() => {})
      }

      const customerName = String(envelope?.creatorName || remoteMeta?.creatorName || '').trim()
      const shopLabel = String(
        envelope?.shopName || remoteMeta?.shopName || core.state?.profile?.shopName || ''
      ).trim()
      const topic =
        customerName ||
        String(envelope?.title || remoteMeta?.name || remoteMeta?.title || '').trim() ||
        shopLabel ||
        'Direct Chat'
      const directChat = core._serializeDirectChat({
        id: docId,
        title: topic,
        shopId: String(envelope?.shopId || shopId || '').trim(),
        shopName: shopLabel,
        creatorName: customerName,
        participantName: customerName || 'Cyclist',
        updatedAt: Date.now(),
        ownerPublicKey: remoteMeta?.sharing?.ownerPublicKey || writerPk || '',
        sharing: {
          ...(remoteMeta?.sharing || {}),
          enabled: true,
          docId,
          collection: docId,
          password,
          ...(editorSecret ? { editorSecret } : {}),
          readOnly: false,
          enableChat: true
        },
        chat: { ...(remoteMeta?.chat || {}) }
      })

      core.state.directChats.unshift(directChat)
      this._processedBookingReqIds.add(requestId)
      persistProcessedBookingRequestId(requestId)
      playFreewheelSound()
      if (
        typeof Notification !== 'undefined' &&
        Notification.permission === 'granted' &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        try {
          new Notification('New Encrypted Bike Shop Chat', {
            body: `${customerName || 'A cyclist'} started a chat with ${shopLabel || 'your shop'}.`
          })
        } catch {
          // ignore Notification errors
        }
      }

      core.saveState(true)
      if (typeof this.ensureAllPerHabitLiveSyncs === 'function') {
        this.ensureAllPerHabitLiveSyncs()
      }
      this.acknowledgeShopBookingRequest(shopId, requestId, 'imported', { viaLan }).catch(() => {})

      core.emitChange('incoming_direct_chat', {
        directChatId: directChat.id,
        directChat,
        requestId,
        shopId,
        viaLan
      })
      return { imported: true, directChatId: directChat.id, requestId, viaLan }
    },

    async _processIncomingBookingRequest(
      shopId,
      requestId,
      data,
      bookingPrivateKey,
      { viaLan = false } = {}
    ) {
      if (!data || data.status !== 'pending') return { skipped: true }
      if (!this._processedBookingReqIds) {
        this._processedBookingReqIds = readProcessedBookingRequestIds()
      }
      if (this._processedBookingReqIds.has(requestId) || this._inFlightBookingReqIds[requestId]) {
        return { skipped: true }
      }

      const ciphertext = String(data.ciphertext || '')
      const writerPk = String(data.writerPublicKey || '').trim()
      const signature = String(data.signature || '').trim()
      if (!ciphertext.startsWith('ENC:') || !writerPk || !signature) {
        return { skipped: true, reason: 'MALFORMED' }
      }

      this._inFlightBookingReqIds[requestId] = true
      try {
        const sigPayload = SIGNING_CONTRACTS.shopBookingRequest(shopId, requestId, ciphertext)
        const sigOk = await core.CryptoKeys.verifySignature(writerPk, signature, sigPayload)
        if (!sigOk) {
          return { skipped: true, reason: 'INVALID_SIGNATURE' }
        }

        const envelope = await core.CryptoKeys.unsealWithBookingPrivateKey(
          ciphertext,
          bookingPrivateKey
        )
        const docId = String(envelope?.docId || '').trim()
        const password = String(envelope?.password || '').trim()
        const editorSecret = String(envelope?.editorSecret || '').trim()
        const envelopeJobId = String(envelope?.jobId || '').trim()
        if (!docId || !password) {
          return { skipped: true, reason: 'INCOMPLETE_ENVELOPE' }
        }

        if (envelope?.kind === 'direct_chat') {
          return await this._processIncomingDirectChatRequest(shopId, requestId, writerPk, envelope, {
            viaLan
          })
        }

        const envelopeDeskToken = String(envelope?.deskToken || '').trim()
        const existingLocal = (core.state?.jobs || []).find(
          (j) =>
            j &&
            ((j.sharing && (j.sharing.docId === docId || j.sharing.collection === docId)) ||
              (envelopeJobId && j.id === envelopeJobId) ||
              (j.booking && j.booking.bookingRequestId === requestId) ||
              (envelopeDeskToken && j.booking?.deskToken === envelopeDeskToken))
        )
        if (existingLocal) {
          if (envelope.isContactUpdate && envelope.sharedJobCiphertext && core.E2EE) {
            const contactSnap = await core.E2EE.decrypt(
              envelope.sharedJobCiphertext,
              password
            ).catch(() => null)
            if (contactSnap && typeof contactSnap === 'object') {
              await core.saveJob(
                {
                  ...existingLocal,
                  ...(contactSnap.name ? { name: contactSnap.name } : {}),
                  ...(contactSnap.description ? { description: contactSnap.description } : {}),
                  ...(contactSnap.customer ? { customer: contactSnap.customer } : {}),
                  ...(contactSnap.phone ? { phone: contactSnap.phone } : {}),
                  ...(contactSnap.email ? { email: contactSnap.email } : {}),
                  ...(contactSnap.theBike ? { theBike: contactSnap.theBike } : {}),
                  ...(contactSnap.bikeRecord ? { bikeRecord: contactSnap.bikeRecord } : {}),
                  walkInCustomerContactSyncAt:
                    contactSnap.walkInCustomerContactSyncAt || Date.now(),
                  updatedAt: Math.max(existingLocal.updatedAt || 0, contactSnap.updatedAt || Date.now())
                },
                { allowWalkInCustomerContactUpdate: true, deterministicCustomerId: true }
              )
            }
          }
          this._processedBookingReqIds.add(requestId)
          persistProcessedBookingRequestId(requestId)
          this.acknowledgeShopBookingRequest(shopId, requestId, 'imported', { viaLan }).catch(
            () => {}
          )
          if (existingLocal.sharing?.enabled && !existingLocal._shareQueuedOffline) {
            this.startPerHabitLiveSync(existingLocal)
          }
          return { alreadyImported: true, jobId: existingLocal.id }
        }

        // If this device is a Receptionist (different ECDSA key from shop owner), register as editor via editorSecret
        const userKey = await core.CryptoKeys.getOrCreateUserKeyPair()
        core.CLIENT_ID = userKey.publicKeyBase64

        let decryptedJob = await this.downloadPerHabitBackup(docId, password, {
          readOnly: false
        }).catch(() => null)
        let importedViaLanSnapshot = false
        if (!decryptedJob && envelope.sharedJobCiphertext && core.E2EE) {
          decryptedJob = await core.E2EE.decrypt(envelope.sharedJobCiphertext, password).catch(
            () => null
          )
          if (decryptedJob) importedViaLanSnapshot = true
        }
        if (!decryptedJob) {
          return { skipped: true, reason: 'DOWNLOAD_FAILED' }
        }

        const allowedKeys = Array.isArray(decryptedJob.sharing?.allowedPublicKeys)
          ? decryptedJob.sharing.allowedPublicKeys
          : []
        const isAlreadyAuthorized =
          decryptedJob.sharing?.ownerPublicKey === userKey.publicKeyBase64 ||
          allowedKeys.includes(userKey.publicKeyBase64)
        if (!isAlreadyAuthorized && editorSecret && !importedViaLanSnapshot) {
          await this.registerUserPublicKeyForChat(docId, password, {
            mode: 'editor',
            editorSecret
          }).catch(() => {})
        }

        decryptedJob.sharing = {
          ...(decryptedJob.sharing || {}),
          enabled: true,
          docId,
          collection: docId,
          password,
          readOnly: false,
          enableChat: true,
          ...(editorSecret ? { editorSecret } : {})
        }
        decryptedJob.booking = {
          ...(decryptedJob.booking || {}),
          status: decryptedJob.booking?.status || 'pending',
          bookingRequestId: requestId,
          receivedAt: Date.now()
        }
        // Inbox imports land in THIS workshop's queue, whatever context the
        // originating rider device stamped on its own copy.
        decryptedJob.jobContext = 'workshop'
        if (!decryptedJob.shopId) {
          decryptedJob.shopId = shopId
        }
        // Prevent redundant immediate re-upload of unchanged remote job on initial import
        decryptedJob._lastUploadedDataHash = core.computeDataHash(
          core.getPerHabitPayload(decryptedJob)
        )

        this._processedBookingReqIds.add(requestId)
        persistProcessedBookingRequestId(requestId)
        playFreewheelSound()
        const isServerInstantStamped = data.instantBookingConfirmed === true
        const willAutoAccept =
          !decryptedJob.booking.selfBooked &&
          (isServerInstantStamped ||
            (decryptedJob.booking.status === 'pending' &&
              typeof core.shouldAutoAcceptBookings === 'function' &&
              core.shouldAutoAcceptBookings()))
        if (willAutoAccept) {
          const shopName =
            core.state?.profile?.shopName ||
            core.state?.profile?.displayName ||
            decryptedJob.shopName ||
            'Bike Shop'
          const confirmedTime =
            String(decryptedJob.booking?.shopConfirmedTime || '').trim() ||
            String(decryptedJob.booking?.customerDropOffTime || '').trim()
          const nowTs = Date.now()
          const todayKey =
            typeof core.getTodayKey === 'function'
              ? core.getTodayKey()
              : new Date(nowTs).toISOString().slice(0, 10)
          decryptedJob.booking = {
            ...(decryptedJob.booking || {}),
            status: 'accepted',
            instantBooked: true,
            instantBookingPendingVerify: false,
            ...(isServerInstantStamped ? { instantBookingVerifiedAt: nowTs } : {}),
            ...(data.instantBookingSince
              ? { instantBookingSince: String(data.instantBookingSince).trim() }
              : {}),
            customerDropOffTime: decryptedJob.booking?.customerDropOffTime || '',
            shopConfirmedTime: confirmedTime,
            rejectionReason: '',
            shopName,
            decidedAt: decryptedJob.booking?.decidedAt || nowTs,
            decidedBy:
              decryptedJob.booking?.decidedBy || `${shopName} (Instant Booking)`,
            decidedByPublicKey: core.CLIENT_ID || ''
          }
          decryptedJob.Booked = decryptedJob.Booked || hashNow()
          decryptedJob.status = 'Booked'
          decryptedJob.updatedAt = Math.max(nowTs, (Number(decryptedJob.updatedAt || 0) || 0) + 1)
          if (!decryptedJob.logs) decryptedJob.logs = {}
          const existingLog = decryptedJob.logs[todayKey] || { count: 0, note: '' }
          const acceptMsg = confirmedTime
            ? `[Instant Booking] Confirmed drop-off time: ${confirmedTime}`
            : '[Instant Booking] Booking confirmed automatically'
          if (!String(existingLog.note || '').includes(acceptMsg)) {
            decryptedJob.logs[todayKey] = {
              count: (existingLog.count || 0) + 1,
              note: existingLog.note ? `${existingLog.note} • ${acceptMsg}` : acceptMsg,
              status: 'Booked'
            }
          }
        }
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted' &&
          typeof document !== 'undefined' &&
          document.visibilityState === 'hidden'
        ) {
          try {
            new Notification(
              willAutoAccept ? t('auto.notif.instant_push_title') : t('auto.notif.pending_push_title'),
              {
                body: t('auto.notif.booking_push_body', {
                  customerName: decryptedJob.customer?.name || 'Customer',
                  jobName: decryptedJob.name || 'a bike'
                })
              }
            )
          } catch {
            // ignore Notification errors
          }
        }

        const wsJobs = core.workshopState?.jobs || core.state?.jobs || []
        const existingAfterAwait = wsJobs.find(
          (j) =>
            j &&
            (j.id === decryptedJob.id ||
              (j.sharing && (j.sharing.docId === docId || j.sharing.collection === docId)) ||
              (j.booking && j.booking.bookingRequestId === requestId) ||
              (envelopeDeskToken && j.booking?.deskToken === envelopeDeskToken))
        )
        if (existingAfterAwait) {
          if (editorSecret && existingAfterAwait.sharing && !existingAfterAwait.sharing.editorSecret) {
            existingAfterAwait.sharing.editorSecret = editorSecret
            if (typeof core.saveDomainState === 'function') core.saveDomainState('workshop', true)
            else core.saveState(true)
          }
          if (
            !importedViaLanSnapshot &&
            existingAfterAwait.sharing?.enabled &&
            !existingAfterAwait._shareQueuedOffline
          ) {
            this.startPerHabitLiveSync(existingAfterAwait)
          }
          return { alreadyImported: true, jobId: existingAfterAwait.id }
        }

        // Merge shop's private part metadata into job services
        if (Array.isArray(decryptedJob.services)) {
          decryptedJob.services.forEach((srv) => {
            if (srv && srv.type !== 'labour' && srv.partId) {
              const priv = core.getPrivatePart(srv.partId)
              if (priv) {
                if (priv.cost !== undefined && priv.cost !== null) srv.cost = priv.cost
                if (priv.lastOrder) srv.lastOrder = priv.lastOrder
                if (priv.orderedBy) srv.orderedBy = priv.orderedBy
                if (priv.internalNotes) srv.internalNotes = priv.internalNotes
              }
            }
          })
        }
        if (core.workshopState && core.state !== core.workshopState) {
          const prevState = core.state
          const prevRole = core._activeRole
          core.state = core.workshopState
          core._activeRole = 'shop'
          try {
            await core.saveJob(decryptedJob, { deterministicCustomerId: true })
          } finally {
            core.state = prevState
            core._activeRole = prevRole
          }
        } else {
          await core.saveJob(decryptedJob, { deterministicCustomerId: true })
        }
        if (!importedViaLanSnapshot) {
          this.startPerHabitLiveSync(decryptedJob)
        }
        if (willAutoAccept) {
          await this.acknowledgeShopBookingRequest(shopId, requestId, 'accepted', {
            viaLan
          }).catch(() => {})
        } else {
          this.acknowledgeShopBookingRequest(shopId, requestId, 'imported', {
            viaLan
          }).catch(() => {})
        }
        const autoAccepted = Boolean(willAutoAccept)

        core.emitChange('incoming_booking', {
          jobId: decryptedJob.id,
          job: decryptedJob,
          requestId,
          shopId,
          viaLan,
          autoAccepted
        })
        return { imported: true, jobId: decryptedJob.id, requestId, viaLan, autoAccepted }
      } catch (err) {
        if (err?.message !== 'Firestore not available in unit test environment') {
          logger.warn('[ShopBookingInbox] Could not process incoming booking request:', err)
        }
        return { skipped: true, error: String(err?.message || err || '') }
      } finally {
        delete this._inFlightBookingReqIds[requestId]
      }
    },

    /**
     * Shop Owner / Receptionist-side: listens in real time to `shop_bookings/{shopId}/requests`
     * AND any configured Local LAN booking inbox for incoming sealed customer bookings, decrypts them
     * locally, imports them, and plays an audible freewheel alert.
     */
    async startShopBookingInboxListener(shopIdOverride = '') {
      const canListen =
        (typeof core.canManageCustomers === 'function' && core.canManageCustomers()) ||
        (typeof core.hasConfiguredWorkshop === 'function' && core.hasConfiguredWorkshop())
      if (!canListen) {
        this.stopShopBookingInboxListener()
        return null
      }
      const shopId = String(
        shopIdOverride ||
          (typeof core.getMyWorkshopShopId === 'function' ? core.getMyWorkshopShopId() : '') ||
          core.getActiveShopId() ||
          ''
      ).trim()
      if (!shopId) return null

      let bookingKeyPair
      try {
        bookingKeyPair = await this._ensureShopBookingKeyPair()
      } catch {
        return null
      }
      if (!bookingKeyPair || !bookingKeyPair.privateKey) return null

      const wsSync =
        typeof core.SyncManager?.getChannel === 'function'
          ? core.SyncManager.getChannel('workshop')
          : core.SyncManager
      const wantsLan = Boolean(
        wsSync?.isTargetEnabled?.('localLan') &&
          core.SyncTargets?.LocalLAN?.getServerUrl?.()
      )
      const lanSatisfied = wantsLan
        ? Boolean(this.bookingInboxLanUnsubscribe)
        : !this.bookingInboxLanUnsubscribe

      if (
        (this.bookingInboxUnsubscribe || this.bookingInboxLanUnsubscribe) &&
        lanSatisfied &&
        this.bookingInboxShopId === shopId &&
        this.bookingInboxKeyPub === bookingKeyPair.publicKeyBase64
      ) {
        return this.bookingInboxUnsubscribe || this.bookingInboxLanUnsubscribe
      }

      this.stopShopBookingInboxListener()

      this.bookingInboxShopId = shopId
      this.bookingInboxKeyPub = bookingKeyPair.publicKeyBase64

      const enqueueIncoming = (reqId, rec, { viaLan = false } = {}) => {
        const task = () =>
          this._processIncomingBookingRequest(shopId, reqId, rec, bookingKeyPair.privateKey, {
            viaLan
          }).catch(() => {})
        const next = (this._bookingQueueChain || Promise.resolve()).then(task, task)
        this._bookingQueueChain = next
        return next
      }

      if (
        core.SyncManager?.isTargetEnabled?.('localLan') &&
        core.SyncTargets?.LocalLAN?.getServerUrl?.() &&
        typeof core.SyncTargets?.LocalLAN?.startBookingInboxSync === 'function'
      ) {
        this.bookingInboxLanUnsubscribe = core.SyncTargets.LocalLAN.startBookingInboxSync(
          shopId,
          (rec) => {
            const reqId = String(rec?.requestId || '').trim()
            if (!reqId) return
            enqueueIncoming(reqId, rec, { viaLan: true })
          }
        )
      }

      try {
        await this.init()
      } catch {
        return this.bookingInboxLanUnsubscribe || null
      }
      if (!this.db) return this.bookingInboxLanUnsubscribe || null

      const query = this.db
        .collection(COLLECTIONS.SHOP_BOOKINGS)
        .doc(shopId)
        .collection(COLLECTIONS.SHOP_BOOKING_REQUESTS)
        .where('status', '==', 'pending')

      const unsub = query.onSnapshot(
        (snapshot) => {
          if (!snapshot || typeof snapshot.forEach !== 'function') return
          snapshot.forEach((doc) => {
            const d = doc.data() || {}
            const reqId = String(d.requestId || doc.id || '').trim()
            if (!reqId) return
            enqueueIncoming(reqId, d)
          })
        },
        (err) => {
          if (err?.message !== 'Firestore not available in unit test environment') {
            logger.warn('[ShopBookingInbox] listener note:', err)
          }
        }
      )

      this.bookingInboxUnsubscribe = unsub
      return unsub
    },

    stopShopBookingInboxListener() {
      if (typeof this.bookingInboxUnsubscribe === 'function') {
        try {
          this.bookingInboxUnsubscribe()
        } catch {
          // ignore
        }
      }
      if (typeof this.bookingInboxLanUnsubscribe === 'function') {
        try {
          this.bookingInboxLanUnsubscribe()
        } catch {
          // ignore
        }
      }
      this.bookingInboxUnsubscribe = null
      this.bookingInboxLanUnsubscribe = null
      this.bookingInboxShopId = ''
      this.bookingInboxKeyPub = ''
    }
  }
}
