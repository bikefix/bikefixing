import { getServerTimestamp } from './firebaseClient.js'
import { COLLECTIONS, STORAGE_KEYS, SIGNING_CONTRACTS } from '../core/constants.js'
import { playFreewheelSound } from '../core/freewheelSound.js'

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
    (item) => item && typeof item.jobId === 'string' && item.jobId
  )
}

function writeOfflineBookingOutbox(entries) {
  const byJobId = new Map()
  ;(entries || []).forEach((item) => {
    if (item && typeof item.jobId === 'string' && item.jobId) {
      byJobId.set(item.jobId, {
        jobId: item.jobId,
        shopId: String(item.shopId || '').trim(),
        bookingEncryptionPublicKey: String(item.bookingEncryptionPublicKey || '').trim(),
        queuedAt: Number(item.queuedAt || Date.now()) || Date.now()
      })
    }
  })
  writeJsonArrayStorage(STORAGE_KEYS.OFFLINE_BOOKING_OUTBOX, Array.from(byJobId.values()))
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
    bookingInboxShopId: '',
    bookingInboxKeyPub: '',
    _processedBookingReqIds: null,
    _inFlightBookingReqIds: {},

    getOfflineBookingOutbox() {
      return readOfflineBookingOutbox()
    },

    _enqueueOfflineBookingRequest(entry) {
      if (!entry || !entry.jobId) return
      const existing = readOfflineBookingOutbox()
      existing.push({
        jobId: entry.jobId,
        shopId: String(entry.shopId || '').trim(),
        bookingEncryptionPublicKey: String(entry.bookingEncryptionPublicKey || '').trim(),
        queuedAt: Date.now()
      })
      writeOfflineBookingOutbox(existing)
    },

    _removeOfflineBookingRequest(jobId) {
      if (!jobId) return
      const next = readOfflineBookingOutbox().filter((item) => item.jobId !== jobId)
      writeOfflineBookingOutbox(next)
    },

    async _resolveShopBookingKey(shopId, explicitKey = '') {
      const cleanExplicit = String(explicitKey || '').trim()
      if (cleanExplicit) return { bookingEncryptionPublicKey: cleanExplicit, ownerPublicKey: '' }

      const selectedInfo = core.state?.selectedShopInfo
      if (
        selectedInfo &&
        selectedInfo.shopId === shopId &&
        String(selectedInfo.bookingEncryptionPublicKey || '').trim()
      ) {
        return {
          bookingEncryptionPublicKey: String(selectedInfo.bookingEncryptionPublicKey).trim(),
          ownerPublicKey: String(core.state?.selectedShopPublicKey || '').trim()
        }
      }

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

      const shopId = String(options.shopId || job.shopId || core.getSelectedShopId() || '').trim()
      if (!shopId) {
        return { sent: false, reason: 'NO_SHOP_ID' }
      }

      const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false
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
      if (
        !freshJob.sharing ||
        !freshJob.sharing.docId ||
        !freshJob.sharing.password ||
        isOffline ||
        freshJob._shareQueuedOffline
      ) {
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
        String(freshJob.booking?.bookingRequestId || '').trim() ||
        'breq_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)

      try {
        await this.init()
        const userKey = await core.CryptoKeys.getOrCreateUserKeyPair()
        core.CLIENT_ID = userKey.publicKeyBase64

        const envelope = {
          v: 1,
          docId: freshJob.sharing.docId,
          password: freshJob.sharing.password,
          editorSecret: freshJob.sharing.editorSecret || '',
          jobId: freshJob.id,
          shopId,
          ...(freshJob.booking?.deskToken ? { deskToken: freshJob.booking.deskToken } : {}),
          submittedAt: Date.now()
        }
        const ciphertext = await core.CryptoKeys.sealForBookingPublicKey(envelope, bookingEncKey)
        const sigPayload = SIGNING_CONTRACTS.shopBookingRequest(shopId, requestId, ciphertext)
        const signature = await core.CryptoKeys.signPayload(userKey.privateKey, sigPayload)

        await this.db
          .collection(COLLECTIONS.SHOP_BOOKINGS)
          .doc(shopId)
          .collection(COLLECTIONS.SHOP_BOOKING_REQUESTS)
          .doc(requestId)
          .set({
            shopId,
            requestId,
            ciphertext,
            writerPublicKey: userKey.publicKeyBase64,
            signature,
            status: 'pending',
            createdAt: getServerTimestamp()
          })

        this._removeOfflineBookingRequest(freshJob.id)
        freshJob.booking = {
          ...(freshJob.booking || { status: 'pending' }),
          deliveryStatus: 'sent',
          bookingRequestId: requestId,
          sentAt: Date.now()
        }
        core.saveState(true)
        core.emitChange('booking_request_sent', {
          jobId: freshJob.id,
          shopId,
          requestId,
          docId: freshJob.sharing.docId
        })
        return { sent: true, shopId, requestId, docId: freshJob.sharing.docId }
      } catch (err) {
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
        core.emitChange('booking_request_queued', {
          jobId: freshJob.id,
          shopId,
          error: String(err?.message || err || '')
        })
        return {
          sent: false,
          queuedOffline: true,
          shopId,
          error: String(err?.message || err || '')
        }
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

    async acknowledgeShopBookingRequest(shopId, requestId, status = 'imported') {
      const cleanShopId = String(shopId || '').trim()
      const cleanReqId = String(requestId || '').trim()
      const cleanStatus = String(status || 'imported').trim()
      if (!cleanShopId || !cleanReqId) return false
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
        return false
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

    async _processIncomingBookingRequest(shopId, requestId, data, bookingPrivateKey) {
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
          this._processedBookingReqIds.add(requestId)
          persistProcessedBookingRequestId(requestId)
          this.acknowledgeShopBookingRequest(shopId, requestId, 'imported').catch(() => {})
          if (existingLocal.sharing?.enabled) {
            this.startPerHabitLiveSync(existingLocal)
          }
          return { alreadyImported: true, jobId: existingLocal.id }
        }

        // If this device is a Receptionist (different ECDSA key from shop owner), register as editor via editorSecret
        const userKey = await core.CryptoKeys.getOrCreateUserKeyPair()
        core.CLIENT_ID = userKey.publicKeyBase64

        const decryptedJob = await this.downloadPerHabitBackup(docId, password, { readOnly: false })
        if (!decryptedJob) {
          return { skipped: true, reason: 'DOWNLOAD_FAILED' }
        }

        const allowedKeys = Array.isArray(decryptedJob.sharing?.allowedPublicKeys)
          ? decryptedJob.sharing.allowedPublicKeys
          : []
        const isAlreadyAuthorized =
          decryptedJob.sharing?.ownerPublicKey === userKey.publicKeyBase64 ||
          allowedKeys.includes(userKey.publicKeyBase64)
        if (!isAlreadyAuthorized && editorSecret) {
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
        if (
          typeof Notification !== 'undefined' &&
          Notification.permission === 'granted' &&
          typeof document !== 'undefined' &&
          document.visibilityState === 'hidden'
        ) {
          try {
            new Notification('New Bike Booking Pending Approval', {
              body: `${decryptedJob.customer?.name || 'Customer'} requested a repair for ${decryptedJob.name || 'a bike'}.`
            })
          } catch {
            // ignore Notification errors
          }
        }

        await core.saveJob(decryptedJob)
        this.startPerHabitLiveSync(decryptedJob)
        this.acknowledgeShopBookingRequest(shopId, requestId, 'imported').catch(() => {})

        core.emitChange('incoming_booking', {
          jobId: decryptedJob.id,
          job: decryptedJob,
          requestId,
          shopId
        })
        return { imported: true, jobId: decryptedJob.id, requestId }
      } catch (err) {
        if (err?.message !== 'Firestore not available in unit test environment') {
          console.warn('[ShopBookingInbox] Could not process incoming booking request:', err)
        }
        return { skipped: true, error: String(err?.message || err || '') }
      } finally {
        delete this._inFlightBookingReqIds[requestId]
      }
    },

    /**
     * Shop Owner / Receptionist-side: listens in real time to `shop_bookings/{shopId}/requests`
     * for incoming sealed customer bookings, decrypts them locally, imports them into Pending Approval,
     * and plays an audible freewheel alert.
     */
    async startShopBookingInboxListener(shopIdOverride = '') {
      if (typeof core.canManageCustomers === 'function' && !core.canManageCustomers()) {
        this.stopShopBookingInboxListener()
        return null
      }
      const shopId = String(shopIdOverride || core.getActiveShopId() || '').trim()
      if (!shopId) return null

      try {
        await this.init()
      } catch {
        return null
      }
      if (!this.db) return null

      let bookingKeyPair
      try {
        bookingKeyPair = await this._ensureShopBookingKeyPair()
      } catch {
        return null
      }
      if (!bookingKeyPair || !bookingKeyPair.privateKey) return null

      if (
        this.bookingInboxUnsubscribe &&
        this.bookingInboxShopId === shopId &&
        this.bookingInboxKeyPub === bookingKeyPair.publicKeyBase64
      ) {
        return this.bookingInboxUnsubscribe
      }

      this.stopShopBookingInboxListener()

      this.bookingInboxShopId = shopId
      this.bookingInboxKeyPub = bookingKeyPair.publicKeyBase64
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
            this._processIncomingBookingRequest(shopId, reqId, d, bookingKeyPair.privateKey).catch(
              () => {}
            )
          })
        },
        (err) => {
          if (err?.message !== 'Firestore not available in unit test environment') {
            console.warn('[ShopBookingInbox] listener note:', err)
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
      this.bookingInboxUnsubscribe = null
      this.bookingInboxShopId = ''
      this.bookingInboxKeyPub = ''
    }
  }
}
