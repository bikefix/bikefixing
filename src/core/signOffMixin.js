import { STATUSES, hashNow, normalizeJobStatus, getStatus } from './geoPricing.js'
import { SIGNING_CONTRACTS } from './constants.js'
import { logger } from './logger.js'

export class SignOffMethods {
  isJobSignedOff(job) {
    return Boolean(job && job.signOff && job.signOff.signedAt && job.signOff.signature)
  }

  isJobCollected(job) {
    if (!job) return false
    const st = getStatus(job)
    return st === 'Collected' || st === 'filed'
  }

  _signOffServiceKeys(services) {
    const list = Array.isArray(services) ? services : []
    return list
      .map((srv) =>
        JSON.stringify({
          title: String(srv?.title || '').trim(),
          type: String(srv?.type || 'service').trim(),
          num: Number(srv?.num || 1) || 1,
          price: Math.round((Number(srv?.price || 0) || 0) * 100) / 100
        })
      )
      .sort()
  }

  isSignOffStaleForJob(job) {
    if (!this.isJobSignedOff(job)) return false
    const currentKeys = this._signOffServiceKeys(job.services)
    const signedKeys = this._signOffServiceKeys(job.signOff.services)
    if (currentKeys.length !== signedKeys.length) return true
    if (currentKeys.some((key, idx) => key !== signedKeys[idx])) return true
    if (String(job.signOff.invoiceNumber || '') !== String(job.invoice?.invoiceNumber || '')) {
      return true
    }
    return false
  }

  _clearStaleSignOff(job) {
    if (!job || !this.isJobSignedOff(job)) return false
    delete job.signOff
    const bikeId = job.bike || (job.theBike && job.theBike.id) || ''
    const bike = bikeId ? this.getBike(bikeId) : null
    if (bike && Array.isArray(bike.history)) {
      const nextHistory = bike.history.filter(
        (h) => h && !(h.id === `signoff_${job.id}` || (h.jobId === job.id && h.signedOff))
      )
      if (nextHistory.length !== bike.history.length) {
        bike.history = nextHistory
        if (Array.isArray(bike.reminders)) {
          bike.reminders = bike.reminders.filter((r) => r && r.id !== `rem_signoff_${job.id}`)
        }
        bike.updatedAt = Math.max(Number(bike.updatedAt || 0) || 0, Date.now())
        this.recordUpdateEvent({
          type: 'bike_upsert',
          bikeId: bike.id,
          bikeData: this._serializeBike(bike)
        })
      }
    }
    return true
  }

  isJobLockedForCustomer(job, role = this.state?.role) {
    if (!job) return false
    const activeRole = role !== undefined ? role : this.state?.role
    if (activeRole !== 'customer') return false
    if (job.sharing && job.sharing.readOnly) return true
    if (this.isJobSignedOff(job)) return true
    if (job.booking && job.booking.status === 'accepted' && !job.booking.selfBooked) {
      return true
    }
    return false
  }

  isJobWorkLocked(job, role = this.state?.role) {
    if (!job) return false
    if (job.sharing && job.sharing.readOnly) return true
    if (this.isJobCollected(job)) return true
    return this.isJobLockedForCustomer(job, role)
  }

  canUpdateJobStatusTo(job, rawTargetStatus, role = this.state?.role) {
    const targetStatus = normalizeJobStatus(rawTargetStatus)
    if (!job || !targetStatus) return false
    const activeRole = role !== undefined ? role : this.state?.role
    if (job.sharing && job.sharing.readOnly) return false
    if (this.isJobLockedForCustomer(job, activeRole)) return false
    const current = getStatus(job)
    if (current === 'Collected' || current === 'filed') {
      if (activeRole === 'customer') return false
      return current === 'Collected' && targetStatus === 'filed'
    }
    return true
  }

  _isWalkInCustomerSetupWindow(job) {
    return Boolean(
      job &&
        job.booking?.walkInCheckIn &&
        job.booking?.needsShopDetails &&
        !this.isJobSignedOff(job)
    )
  }

  _isWalkInCustomerContactPatchAllowed(job, options = {}) {
    if (this._isWalkInCustomerSetupWindow(job)) return true
    return Boolean(
      options &&
        options.allowWalkInCustomerContactUpdate &&
        job &&
        job.booking?.walkInCheckIn &&
        !this.isJobSignedOff(job)
    )
  }

  isSharedJobUploadBlockedForCurrentRole(job, options = {}) {
    if (!job || !job.sharing || !job.sharing.enabled) return true
    if (job.sharing.readOnly === true) return true
    if (this.state?.role === 'customer' && this.isJobLockedForCustomer(job, 'customer')) {
      // A freshly claimed walk-in ticket or freshly created Instant Booking must still be able
      // to publish its initial encrypted shared_jobs doc so the shop can decrypt it on import.
      const allowInitialInstantUpload = Boolean(
        job.booking?.instantBooked &&
          !this.isJobSignedOff(job) &&
          (!job._lastUploadedDataHash || options.allowInitialInstantBookingUpload)
      )
      if (!this._isWalkInCustomerContactPatchAllowed(job, options) && !allowInitialInstantUpload) {
        return true
      }
    }
    return false
  }

  buildCanonicalSignOffPayload(s) {
    if (!s || typeof s !== 'object') return ''
    const normalizedServices = Array.isArray(s.services)
      ? s.services.map((srv) => ({
          title: String(srv?.title || '').trim(),
          type: String(srv?.type || 'service').trim(),
          num: Number(srv?.num || 1) || 1,
          price: Math.round((Number(srv?.price || 0) || 0) * 100) / 100
        }))
      : []
    return JSON.stringify({
      version: Number(s.version || 1) || 1,
      jobId: String(s.jobId || ''),
      shopId: String(s.shopId || ''),
      shopName: String(s.shopName || ''),
      signedByName: String(s.signedByName || ''),
      signedByRole: String(s.signedByRole || ''),
      signedAt: Number(s.signedAt || 0) || 0,
      signedDate: String(s.signedDate || ''),
      bikeName: String(s.bikeName || ''),
      frameNumber: String(s.frameNumber || ''),
      summary: String(s.summary || ''),
      services: normalizedServices,
      totalCost: Math.round((Number(s.totalCost || 0) || 0) * 100) / 100,
      invoiceNumber: String(s.invoiceNumber || ''),
      note: String(s.note || ''),
      ...(s.recommendedCheck && s.recommendedCheck.title
        ? {
            recommendedCheck: {
              title: String(s.recommendedCheck.title || '').trim(),
              intervalDays: Math.max(1, Number(s.recommendedCheck.intervalDays || 90) || 90)
            }
          }
        : {})
    })
  }

  async verifyJobSignOff(signOff, options = {}) {
    if (
      !signOff ||
      typeof signOff !== 'object' ||
      !signOff.signature ||
      !signOff.signedByPublicKey ||
      !signOff.signedAt
    ) {
      return { valid: false, reason: 'missing_fields' }
    }
    const canonical = this.buildCanonicalSignOffPayload(signOff)
    const message = SIGNING_CONTRACTS.jobSignOff(canonical)
    let valid = false
    try {
      valid = await this.CryptoKeys.verifySignature(
        signOff.signedByPublicKey,
        signOff.signature,
        message
      )
    } catch {
      valid = false
    }
    if (!valid) return { valid: false, reason: 'invalid_signature' }
    const expectedShopKey = String(
      options.shopPublicKey || signOff.shopOwnerPublicKey || ''
    ).trim()
    const allowedKeys = Array.isArray(options.allowedPublicKeys) ? options.allowedPublicKeys : []
    const matchesShopOwnerKey = Boolean(
      expectedShopKey && signOff.signedByPublicKey === expectedShopKey
    )
    const matchesAuthorizedStaffKey = Boolean(
      matchesShopOwnerKey || allowedKeys.includes(signOff.signedByPublicKey)
    )
    return {
      valid: true,
      matchesShopOwnerKey,
      matchesAuthorizedStaffKey
    }
  }

  _stampSignedJobToBikeHistory(job) {
    if (!job || !this.isJobSignedOff(job)) return null
    this._ensureBikeForJob(job)
    const bikeId = job.bike || (job.theBike && job.theBike.id) || ''
    const bike = bikeId ? this.getBike(bikeId) : null
    if (!bike) return null
    if (!Array.isArray(bike.history)) bike.history = []

    const s = job.signOff
    const entryId = `signoff_${job.id}`
    const stampedEntry = {
      id: entryId,
      date: s.signedDate || this.getTodayKey(),
      title: s.summary || job.name || 'Workshop Service',
      notes: s.note || job.description || '',
      cost: Number.isFinite(Number(s.totalCost)) ? Number(s.totalCost) : '',
      shop: s.shopName || job.shopName || '',
      shopId: s.shopId || job.shopId || '',
      jobId: job.id,
      invoiceNumber: s.invoiceNumber || '',
      addedBy: s.signedByName
        ? `${s.signedByName} (${s.shopName || 'Bike Shop'})`
        : s.shopName || 'Bike Shop',
      signedOff: true,
      signOff: { ...s },
      timestamp: s.signedAt || Date.now()
    }

    const existingIdx = bike.history.findIndex(
      (h) => h && (h.id === entryId || (h.jobId === job.id && h.signedOff))
    )
    if (existingIdx >= 0) {
      bike.history[existingIdx] = stampedEntry
    } else {
      bike.history.unshift(stampedEntry)
    }
    if (s.recommendedCheck && s.recommendedCheck.title) {
      const remId = `rem_signoff_${job.id}`
      if (!Array.isArray(bike.reminders)) bike.reminders = []
      if (!bike.reminders.some((r) => r && r.id === remId)) {
        const intervalDays = Math.max(1, Number(s.recommendedCheck.intervalDays || 90) || 90)
        const baseDate = s.signedDate || this.getTodayKey()
        bike.reminders.unshift(
          this._normalizeBikeReminder({
            id: remId,
            title: s.recommendedCheck.title,
            intervalDays,
            lastDoneDate: baseDate,
            nextDueDate: this._addDaysToDateKey(baseDate, intervalDays),
            notes: s.shopName ? `Recommended by ${s.shopName}` : '',
            addedBy: s.shopName || 'Bike Shop'
          })
        )
      }
    }
    bike.updatedAt = Math.max(Number(bike.updatedAt || 0), Number(s.signedAt || 0), Date.now())
    this.recordUpdateEvent({
      type: 'bike_upsert',
      bikeId: bike.id,
      bikeData: this._serializeBike(bike)
    })

    // Dual-hat own-shop bike: if the signed-off workshop bike matches a personal bike
    // in riderState (by id or non-empty frame number), mirror the verified proof there
    // so it syncs to personal devices via rider_sync without leaking workshop data.
    if (this.riderState && Array.isArray(this.riderState.bikes) && this.state === this.workshopState) {
      const normFrame = String(bike.frameNumber || s.frameNumber || '').trim().toLowerCase()
      const personalBike = this.riderState.bikes.find(
        (rb) =>
          rb &&
          (rb.id === bike.id ||
            (normFrame && String(rb.frameNumber || '').trim().toLowerCase() === normFrame))
      )
      if (personalBike) {
        if (!Array.isArray(personalBike.history)) personalBike.history = []
        const pIdx = personalBike.history.findIndex(
          (h) => h && (h.id === entryId || (h.jobId === job.id && h.signedOff))
        )
        const personalEntry = { ...stampedEntry, signOff: { ...s } }
        if (pIdx >= 0) personalBike.history[pIdx] = personalEntry
        else personalBike.history.unshift(personalEntry)
        personalBike.updatedAt = Math.max(
          Number(personalBike.updatedAt || 0),
          Number(s.signedAt || 0),
          Date.now()
        )
        if (typeof this.saveDomainState === 'function') {
          this.saveDomainState('rider', false)
        }
      }
    }
    return stampedEntry
  }

  async signOffJob(jobId, { note = '', targetStatus = '', recommendedCheck = null } = {}) {
    if (!this.state || !Array.isArray(this.state.jobs)) return null
    if (this.state.role === 'customer' || !this.hasRole()) {
      throw new Error('Only bike shop staff can sign off a completed job.')
    }
    const job = this.state.jobs.find((h) => h.id === jobId)
    if (!job) return null
    if (job.sharing && job.sharing.readOnly) {
      throw new Error('Cannot sign off a read-only shared job.')
    }
    if (this.isJobSignedOff(job)) {
      if (!this.isJobCollected(job) && this.isSignOffStaleForJob(job)) {
        this._clearStaleSignOff(job)
      } else {
        this._stampSignedJobToBikeHistory(job)
        this.saveState()
        return job.signOff
      }
    }

    this._ensureBikeForJob(job)
    const linkedBike = job.bike ? this.getBike(job.bike) : null
    const now = Date.now()
    const todayKey = this.getTodayKey()
    const currentStatus = getStatus(job)
    const resolvedStatus =
      targetStatus && ['Ready', 'Collected', 'filed'].includes(targetStatus)
        ? targetStatus
        : currentStatus === 'Collected' || currentStatus === 'filed'
          ? currentStatus
          : 'Ready'

    const servicesList = Array.isArray(job.services) ? job.services : []
    const normalizedServices = servicesList.map((srv) => ({
      title: String(srv?.title || 'Workshop Service').trim(),
      type: String(srv?.type || 'service').trim(),
      num: Number(srv?.num || 1) || 1,
      price: Math.round((Number(srv?.price || 0) || 0) * 100) / 100
    }))
    const totalCost =
      Math.round(
        normalizedServices.reduce((sum, srv) => sum + srv.price * srv.num, 0) * 100
      ) / 100
    const summary =
      normalizedServices.length > 0
        ? normalizedServices.map((s) => s.title).join(', ')
        : job.name || 'Workshop Service'

    const shopName =
      this.state.profile?.shopName ||
      job.shopName ||
      job.booking?.shopName ||
      this.state.profile?.displayName ||
      'Bike Shop'
    const shopId = job.shopId || this.getActiveShopId() || ''
    const signedByName = this.state.profile?.displayName || shopName
    const signedByRole = this.state.role || 'shop'
    const bikeName =
      `${linkedBike?.make || job.theBike?.make || ''} ${linkedBike?.model || job.theBike?.model || ''}`.trim() ||
      job.name ||
      'Bicycle'
    const frameNumber = String(linkedBike?.frameNumber || job.bikeRecord?.frameNumber || '').trim()
    const invoiceNumber = String(job.invoice?.invoiceNumber || '').trim()
    const cleanNote = String(note || '').trim()

    const keyPair = await this.CryptoKeys.getOrCreateUserKeyPair()
    this.CLIENT_ID = keyPair.publicKeyBase64

    const shopOwnerPublicKey = String(
      job.shopPublicKey ||
        (this.state.role === 'shop' ? keyPair.publicKeyBase64 : '') ||
        job.ownerPublicKey ||
        ''
    ).trim()

    const unsignedSignOff = {
      version: 1,
      jobId: job.id,
      shopId,
      shopName,
      signedByName,
      signedByRole,
      signedByPublicKey: keyPair.publicKeyBase64,
      ...(shopOwnerPublicKey ? { shopOwnerPublicKey } : {}),
      signedAt: now,
      signedDate: todayKey,
      bikeId: linkedBike ? linkedBike.id : job.bike || '',
      bikeName,
      frameNumber,
      summary,
      services: normalizedServices,
      totalCost,
      invoiceNumber,
      note: cleanNote,
      ...(recommendedCheck && recommendedCheck.title
        ? {
            recommendedCheck: {
              title: String(recommendedCheck.title).trim(),
              intervalDays: Math.max(1, Number(recommendedCheck.intervalDays || 90) || 90)
            }
          }
        : {})
    }

    const canonical = this.buildCanonicalSignOffPayload(unsignedSignOff)
    const [payloadHash, signature] = await Promise.all([
      this.CryptoKeys.sha256Hex(canonical),
      this.CryptoKeys.signPayload(keyPair.privateKey, SIGNING_CONTRACTS.jobSignOff(canonical))
    ])

    const signOff = {
      ...unsignedSignOff,
      payloadHash,
      signature
    }

    if (currentStatus !== resolvedStatus) {
      const currentMaxHash = STATUSES.reduce((maxH, st) => {
        if (job[st] && job[st] >= maxH) return job[st]
        return maxH
      }, '')
      let nextHash = hashNow()
      if (currentMaxHash && nextHash <= currentMaxHash) {
        nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
      }
      job[resolvedStatus] = nextHash
      job.status = resolvedStatus
    }

    if (resolvedStatus === 'Ready' || resolvedStatus === 'Collected') {
      const bikePhone = (
        linkedBike?.phone ||
        linkedBike?.customer?.phone ||
        job.theBike?.phone ||
        ''
      ).trim()
      if (bikePhone) {
        if (!job.phone) job.phone = bikePhone
        if (job.customer && !job.customer.phone) job.customer.phone = bikePhone
      }
    }

    job.signOff = signOff
    job.updatedAt = now
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const signOffLogText = `[Signed Off] Signed off by ${signedByName} (${shopName})${cleanNote ? `: ${cleanNote}` : ''}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${signOffLogText}` : signOffLogText,
      status: getStatus(job)
    }

    this._stampSignedJobToBikeHistory(job)

    await this.saveJob(job, { allowPostSignOffMetadataUpdate: true })
    if (
      this.SyncTargets?.Firestore &&
      job.sharing &&
      job.sharing.enabled &&
      !job.sharing.readOnly
    ) {
      await this.SyncTargets.Firestore.uploadPerHabitBackup(job, true).catch((e) => {
        if (e?.message !== 'Firestore not available in unit test environment') {
          logger.warn('[signOffJob] upload warning:', e)
        }
      })
    }

    return signOff
  }
}
