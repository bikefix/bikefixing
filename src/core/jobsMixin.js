import { STATUSES, hashNow, normalizeJobStatus, getStatus, statusHashToMs } from './geoPricing.js'
import { createInitialState } from './stateSchema.js'
import { logger } from './logger.js'
import { syncJobPartStates } from './partEvents.js'

export class JobsMethods {
  saveJob(jobData, options = {}) {
    return this.saveHabit(jobData, options)
  }

  saveHabit(habit, options = {}) {
    if (!habit) return Promise.resolve(false)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.jobs)) this.state.jobs = []

    const existingIdx = habit.id ? this.state.jobs.findIndex((h) => h.id === habit.id) : -1
    const existingJob = existingIdx >= 0 ? this.state.jobs[existingIdx] : null
    if (existingJob && !Array.isArray(habit.partEvents) && Array.isArray(existingJob.partEvents)) {
      habit.partEvents = existingJob.partEvents
    }
    if (existingJob && !options.allowInternalSync) {
      if (this.isJobLockedForCustomer(existingJob)) {
        if (!this._isWalkInCustomerContactPatchAllowed(existingJob, options)) {
          return Promise.resolve(false)
        }
        if (!this._isWalkInCustomerSetupWindow(existingJob)) {
          // Shop/mechanic already completed bike details concurrently: merge ONLY customer contact fields
          const nextCustomer = {
            ...(existingJob.customer || {}),
            ...(habit.customer?.name ? { name: habit.customer.name } : {}),
            ...(habit.customer?.phone ? { phone: habit.customer.phone } : {}),
            ...(habit.customer?.email ? { email: habit.customer.email } : {})
          }
          habit = {
            ...existingJob,
            customer: nextCustomer,
            phone: habit.phone || nextCustomer.phone || existingJob.phone || '',
            email: habit.email || nextCustomer.email || existingJob.email || '',
            description: existingJob.description || habit.description || '',
            walkInCustomerContactSyncAt: habit.walkInCustomerContactSyncAt || Date.now()
          }
        }
      }
      if (
        this.isJobWorkLocked(existingJob) &&
        !options.allowPostSignOffMetadataUpdate &&
        !this._isWalkInCustomerContactPatchAllowed(existingJob, options)
      ) {
        return Promise.resolve(false)
      }
    }

    if (!habit.id) {
      habit.id = 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    }
    if (existingJob && this.isJobCollected(existingJob)) {
      habit = {
        ...habit,
        services: Array.isArray(existingJob.services) ? [...existingJob.services] : habit.services,
        ...(this.isJobSignedOff(existingJob) ? { signOff: { ...existingJob.signOff } } : {})
      }
    } else if (existingJob && this.isJobSignedOff(existingJob)) {
      const candidate = habit && habit.signOff ? habit : existingJob
      if (this.isSignOffStaleForJob(candidate)) {
        this._clearStaleSignOff(existingJob)
        if (habit && habit !== existingJob) delete habit.signOff
      }
    }
    const prevUpdatedAt = Number(existingJob?.updatedAt || habit.updatedAt || 0) || 0
    const nowMs = Date.now()
    habit.updatedAt = nowMs > prevUpdatedAt ? nowMs : prevUpdatedAt + 1
    if (!habit.createdAt) habit.createdAt = this.getTodayKey()
    if (!habit.createdByRole && this.state.role) {
      habit.createdByRole = this.state.role
    }
    // Job context is stamped once at creation on this device and never changes
    // afterwards (an existing job keeps its local context even if an incoming
    // shared payload carries the other device's classification).
    if (existingJob && habit !== existingJob) {
      const existingContext =
        typeof this.normalizeJobContext === 'function'
          ? this.normalizeJobContext(existingJob.jobContext)
          : ''
      if (existingContext) habit.jobContext = existingContext
    }
    if (
      !existingJob &&
      typeof this.stampJobContextForCreation === 'function' &&
      !this.normalizeJobContext(habit.jobContext)
    ) {
      this.stampJobContextForCreation(habit)
    } else if (typeof this.normalizeJobContext === 'function') {
      habit.jobContext = this.normalizeJobContext(habit.jobContext) || habit.jobContext || ''
      if (!habit.jobContext) delete habit.jobContext
    }
    if (!habit.shopId) {
      habit.shopId = this.getActiveShopId()
    }
    if (!habit.shopName && this.state.profile?.shopName) {
      habit.shopName = this.state.profile.shopName
    }
    // Staff working a job tagged with MY workshop id claims it into the
    // workshop context — e.g. a desk-QR walk-in claimed as Rider on this
    // device, then filled out by Receptionist. (Jobs at other shops keep
    // their personal context even when opened in Workshop mode.)
    if (
      existingJob &&
      typeof this.isWorkshopStaffRole === 'function' &&
      this.isWorkshopStaffRole() &&
      typeof this.getMyWorkshopShopId === 'function'
    ) {
      const myShopId = this.getMyWorkshopShopId()
      if (myShopId && String(habit.shopId || existingJob.shopId || '').trim() === myShopId) {
        habit.jobContext = 'workshop'
      }
    }
    if (Array.isArray(habit.shopPartsCatalogue)) {
      habit.shopPartsCatalogue.forEach((p) => {
        if (!p || !p.id) return
        const pShopId = p.shopId || habit.shopId || this.getActiveShopId()
        const exists = (this.state.parts || []).some(
          (ep) => ep.id === p.id && ep.shopId === pShopId
        )
        if (!exists) {
          this.state.parts.push(this._serializePart({ ...p, shopId: pShopId }))
        }
      })
    }
    if (!habit.logs) habit.logs = {}
    if (Array.isArray(habit.partEvents) || (Array.isArray(habit.awaitingParts) && habit.awaitingParts.length > 0)) {
      syncJobPartStates(habit)
    }

    const isPendingExternalBooking = Boolean(
      habit.booking &&
        !habit.booking.selfBooked &&
        habit.booking.status === 'pending' &&
        this.canManageCustomers()
    )
    if (!isPendingExternalBooking) {
      this._ensureCustomerForEntity(habit, {
        deterministicId: Boolean(options.deterministicCustomerId),
        recordEvent: true
      })
    }
    this._ensureBikeForJob(habit)

    if (habit.InProgress) {
      if (!habit.ToDo || String(habit.InProgress) > String(habit.ToDo)) {
        habit.ToDo = habit.InProgress
      }
      delete habit.InProgress
    }
    if (!STATUSES.some((st) => habit[st])) {
      const normalizedInit =
        typeof habit.status === 'string' ? normalizeJobStatus(habit.status) : null
      const initialSt = normalizedInit || 'Booked'
      habit[initialSt] = hashNow()
    }
    habit.status = getStatus(habit)

    const idx = this.state.jobs.findIndex((h) => h.id === habit.id)
    if (!this._lastKnownJobServiceIds) this._lastKnownJobServiceIds = new Map()
    const currentSvcIds = new Set(
      (Array.isArray(habit.services) ? habit.services : []).map((s) => s && s.id).filter(Boolean)
    )
    const knownPrevIds = this._lastKnownJobServiceIds.get(habit.id) || new Set()
    const existingSvcIds = new Set(
      (existingJob && existingJob !== habit && Array.isArray(existingJob.services)
        ? existingJob.services
        : []
      )
        .map((s) => s && s.id)
        .filter(Boolean)
    )
    const nextDeletedServices = new Set(
      Array.isArray(habit.deletedServiceIds) ? habit.deletedServiceIds.filter(Boolean) : []
    )
    knownPrevIds.forEach((sid) => {
      if (!currentSvcIds.has(sid)) nextDeletedServices.add(sid)
    })
    existingSvcIds.forEach((sid) => {
      if (!currentSvcIds.has(sid)) nextDeletedServices.add(sid)
    })
    currentSvcIds.forEach((sid) => nextDeletedServices.delete(sid))
    if (nextDeletedServices.size > 0) {
      habit.deletedServiceIds = Array.from(nextDeletedServices)
    } else if (habit.deletedServiceIds) {
      delete habit.deletedServiceIds
    }
    this._lastKnownJobServiceIds.set(habit.id, currentSvcIds)

    if (Array.isArray(this.state.deletedJobIds) && this.state.deletedJobIds.includes(habit.id)) {
      this.state.deletedJobIds = this.state.deletedJobIds.filter((id) => id !== habit.id)
    }

    // Merge shop's private part metadata into job services for workshop staff
    if (this.isWorkshopStaffRole() && Array.isArray(habit.services)) {
      habit.services.forEach((srv) => {
        if (srv && srv.type !== 'labour' && srv.partId) {
          const priv = this.getPrivatePart(srv.partId)
          if (priv) {
            if (priv.cost !== undefined && priv.cost !== null) srv.cost = priv.cost
            if (priv.lastOrder) srv.lastOrder = priv.lastOrder
            if (priv.orderedBy) srv.orderedBy = priv.orderedBy
            if (priv.internalNotes) srv.internalNotes = priv.internalNotes
          }
        }
      })
    }

    if (idx >= 0) {
      this.state.jobs[idx] = { ...this.state.jobs[idx], ...habit }
      habit = this.state.jobs[idx]
    } else {
      this.state.jobs.push(habit)
    }

    this.recordUpdateEvent({
      type: 'habit_upsert',
      habitId: habit.id,
      habitData: this._serializeHabit(habit)
    })

    this.saveState()

    let firestorePromise = Promise.resolve(true)
    if (
      this.SyncTargets &&
      this.SyncTargets.Firestore &&
      habit.sharing &&
      habit.sharing.enabled &&
      !habit.sharing.readOnly &&
      !this.isSharedJobUploadBlockedForCurrentRole(habit, options)
    ) {
      const useImmediateUpload = Boolean(
        options.allowWalkInCustomerContactUpdate || options.immediateSharedUpload
      )
      if (
        useImmediateUpload &&
        typeof this.SyncTargets.Firestore._clearPerHabitDebounce === 'function'
      ) {
        this.SyncTargets.Firestore._clearPerHabitDebounce(habit.id)
      }
      const uploadCall =
        useImmediateUpload &&
        typeof this.SyncTargets.Firestore.uploadPerHabitBackup === 'function'
          ? this.SyncTargets.Firestore.uploadPerHabitBackup(habit, true, options)
          : this.SyncTargets.Firestore.uploadPerHabitBackupDebounced(habit, 600, options)
      firestorePromise = uploadCall.catch((e) => {
        if (e?.message !== 'Firestore not available in unit test environment') {
          logger.warn('Auto upload per-job backup error:', e)
        }
      })
    }

    const driver = this.getDriver()
    if (driver && typeof driver.saveHabit === 'function') {
      return firestorePromise.then(() =>
        driver
          .saveHabit(habit)
          .catch(() => true)
      )
    }
    return firestorePromise
  }

  updateJobStatus(jobId, rawNewStatus, note = '', readyMessage = '') {
    const newStatus = normalizeJobStatus(rawNewStatus)
    if (!newStatus) return Promise.resolve(false)
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || !this.canUpdateJobStatusTo(job, newStatus)) return Promise.resolve(false)

    const currentMaxHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && job[st] >= maxH) return job[st]
      return maxH
    }, '')
    let nextHash = hashNow()
    if (currentMaxHash && nextHash <= currentMaxHash) {
      nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
    }

    job[newStatus] = nextHash
    job.status = newStatus
    const prevJobUpdated = Number(job.updatedAt || 0) || 0
    job.updatedAt = Math.max(Date.now(), prevJobUpdated + 1)

    if (newStatus === 'Ready' || newStatus === 'Collected') {
      const linkedBike =
        (job.bike && this.getBike(job.bike)) ||
        (job.theBike && job.theBike.id && this.getBike(job.theBike.id))
      const bikePhone = (
        linkedBike?.phone ||
        linkedBike?.customer?.phone ||
        job.theBike?.phone ||
        ''
      ).trim()
      if (bikePhone) {
        if (!job.phone) job.phone = bikePhone
        if (!job.customer) {
          job.customer = {
            name: linkedBike?.customer?.name || '',
            phone: bikePhone,
            email: linkedBike?.customer?.email || ''
          }
        } else if (!job.customer.phone) {
          job.customer.phone = bikePhone
        }
        if (job.theBike && !job.theBike.phone) {
          job.theBike.phone = bikePhone
        }
      }
    }

    if (newStatus === 'Ready' && readyMessage) {
      job.readyMessage = readyMessage
    }

    const todayKey = this.getTodayKey()
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const statusNote = note
      ? `[${newStatus}] ${note}`
      : existingLog.note
        ? `${existingLog.note} • Status → ${newStatus}`
        : `Status → ${newStatus}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: statusNote,
      status: newStatus
    }

    const shouldSignOffOnCollection =
      (newStatus === 'Collected' || newStatus === 'filed') &&
      this.isWorkshopStaffRole() &&
      !(job.sharing && job.sharing.readOnly) &&
      (!this.isJobSignedOff(job) || this.isSignOffStaleForJob(job))
    if (shouldSignOffOnCollection) {
      return this.signOffJob(job.id, { targetStatus: newStatus }).catch(() =>
        this.saveJob(job, { allowPostSignOffMetadataUpdate: true })
      )
    }

    return this.saveJob(job, {
      allowPostSignOffMetadataUpdate: this.isJobSignedOff(job)
    })
  }

  autoFileOldCollectedJobs(nowMs = Date.now()) {
    if (!this.state || !Array.isArray(this.state.jobs) || !this.isWorkshopStaffRole()) {
      return []
    }
    const HASH_UNIT_MS = 15 * 60 * 1000
    const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000
    const archivedIds = []
    const todayKey = this.getTodayKey()

    for (const job of this.state.jobs) {
      if (!job || (job.sharing && job.sharing.readOnly)) continue
      if (getStatus(job) !== 'Collected') continue
      if (!this.canUpdateJobStatusTo(job, 'filed')) continue

      const collectedAtMs =
        statusHashToMs(job.Collected) || Number(job.signOff?.signedAt || job.updatedAt || 0)

      if (!collectedAtMs || nowMs - collectedAtMs <= NINETY_DAYS_MS) continue

      const currentMaxHash = STATUSES.reduce((maxH, st) => {
        if (job[st] && job[st] >= maxH) return job[st]
        return maxH
      }, '')
      let nextHash = Math.floor(nowMs / HASH_UNIT_MS).toString(36)
      if (currentMaxHash && nextHash <= currentMaxHash) {
        nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
      }

      job.filed = nextHash
      job.status = 'filed'
      const prevJobUpdated = Number(job.updatedAt || 0) || 0
      job.updatedAt = Math.max(nowMs, prevJobUpdated + 1)

      if (!job.logs) job.logs = {}
      const existingLog = job.logs[todayKey] || { count: 0, note: '' }
      const autoNote = '[filed] Automatically archived after 90 days in Collected'
      job.logs[todayKey] = {
        count: (existingLog.count || 0) + 1,
        note: existingLog.note ? `${existingLog.note} • ${autoNote}` : autoNote,
        status: 'filed'
      }

      this.recordUpdateEvent({
        type: 'habit_upsert',
        habitId: job.id,
        habitData: this._serializeHabit(job)
      })
      archivedIds.push(job.id)
    }

    if (archivedIds.length > 0) {
      this.saveState()
    }
    return archivedIds
  }

  updateJobDropOffTime(jobId, customerDropOffTime) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    const cleanTime = String(customerDropOffTime || '').trim()
    job.booking = {
      ...(job.booking || { status: 'pending' }),
      customerDropOffTime: cleanTime
    }
    job.updatedAt = Date.now()
    return this.saveJob(job)
  }

  getPendingApprovalBookings() {
    const allJobs =
      (this.workshopState && Array.isArray(this.workshopState.jobs) && this.workshopState.jobs) ||
      (this.state && Array.isArray(this.state.jobs) && this.state.jobs) ||
      []
    return allJobs
      .filter(
        (j) =>
          j &&
          this.getJobContext(j) === 'workshop' &&
          j.booking &&
          !j.booking.selfBooked &&
          j.booking.status === 'pending'
      )
      .sort(
        (a, b) =>
          (b.booking?.receivedAt || b.updatedAt || 0) -
          (a.booking?.receivedAt || a.updatedAt || 0)
      )
  }

  submitBookingRequestToShop(jobOrId, options = {}) {
    const ensure = this.SyncTargets?.Firestore ? Promise.resolve() : this.ensureSyncReady()
    return ensure.then(() => {
      if (!this.SyncTargets?.Firestore?.submitShopBookingRequest) {
        return { sent: false, reason: 'UNAVAILABLE' }
      }
      return this.SyncTargets.Firestore.submitShopBookingRequest(jobOrId, options)
    })
  }

  startShopBookingInboxListener(shopId = '') {
    const ensure = this.SyncTargets?.Firestore ? Promise.resolve() : this.ensureSyncReady()
    return ensure.then(() => {
      if (!this.SyncTargets?.Firestore?.startShopBookingInboxListener) {
        return null
      }
      return this.SyncTargets.Firestore.startShopBookingInboxListener(shopId)
    })
  }

  stopShopBookingInboxListener() {
    if (this.SyncTargets?.Firestore?.stopShopBookingInboxListener) {
      this.SyncTargets.Firestore.stopShopBookingInboxListener()
    }
  }

  acceptJobBooking(jobId, { shopConfirmedTime = '', note = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const confirmedTime =
      String(shopConfirmedTime || '').trim() || job.booking?.customerDropOffTime || ''
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'accepted',
      customerDropOffTime: job.booking?.customerDropOffTime || '',
      shopConfirmedTime: confirmedTime,
      rejectionReason: '',
      shopName,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    job.Booked = job.Booked || hashNow()
    job.status = getStatus(job)
    job.updatedAt = now
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const acceptMsg = confirmedTime
      ? `[Accepted] Confirmed drop-off time: ${confirmedTime}${note ? ` (${note})` : ''}`
      : `[Accepted] Booking accepted${note ? `: ${note}` : ''}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${acceptMsg}` : acceptMsg,
      status: 'Booked'
    }

    if (job.booking?.bookingRequestId && (job.shopId || this.getActiveShopId())) {
      this.SyncTargets?.Firestore?.acknowledgeShopBookingRequest?.(
        job.shopId || this.getActiveShopId(),
        job.booking.bookingRequestId,
        'accepted'
      ).catch(() => {})
    }

    // Merge shop's private part metadata into job services
    if (Array.isArray(job.services)) {
      job.services.forEach((srv) => {
        if (srv && srv.type !== 'labour' && srv.partId) {
          const priv = this.getPrivatePart(srv.partId)
          if (priv) {
            if (priv.cost !== undefined && priv.cost !== null) srv.cost = priv.cost
            if (priv.lastOrder) srv.lastOrder = priv.lastOrder
            if (priv.orderedBy) srv.orderedBy = priv.orderedBy
            if (priv.internalNotes) srv.internalNotes = priv.internalNotes
          }
        }
      })
    }

    return this.saveJob(job, { immediateSharedUpload: true })
  }

  getInstantBookingPolicy() {
    const profile = this.state?.profile || {}
    const legacyFeatureOn = this.isFeatureEnabled('shopAutoAcceptBookings')
    const hasExplicitProfilePolicy =
      Number(profile.instantBookingUpdatedAt || 0) > 0 ||
      Boolean(String(profile.instantBookingSince || '').trim()) ||
      Boolean(profile.instantBookingEnabled)
    const enabled = hasExplicitProfilePolicy
      ? Boolean(profile.instantBookingEnabled)
      : Boolean(legacyFeatureOn)
    const since = enabled
      ? String(profile.instantBookingSince || '').trim() ||
        (legacyFeatureOn ? this.getTodayKey() : '')
      : ''
    const updatedAt = Number(profile.instantBookingUpdatedAt || 0) || 0
    return { enabled, since, updatedAt }
  }

  setInstantBooking(enabled, { autoAcceptExisting = true, republish = true } = {}) {
    if (!this.state) this.state = createInitialState()
    if (!this.state.profile || typeof this.state.profile !== 'object') {
      this.state.profile = {}
    }
    const nextEnabled = Boolean(enabled)
    const prev = this.getInstantBookingPolicy()
    const now = Date.now()
    const nextSince = nextEnabled ? (prev.enabled && prev.since ? prev.since : this.getTodayKey()) : ''

    this.state.profile.instantBookingEnabled = nextEnabled
    this.state.profile.instantBookingSince = nextSince
    this.state.profile.instantBookingUpdatedAt = now

    this.setFeatureOptions({ shopAutoAcceptBookings: nextEnabled })

    if (
      republish &&
      this.state.role === 'shop' &&
      Boolean(this.state.profile.lastPublicPublishAt) &&
      typeof this.publishPublicShopShare === 'function'
    ) {
      this.publishPublicShopShare().catch(() => {})
    }

    if (nextEnabled && autoAcceptExisting) {
      this.autoAcceptPendingBookings().catch(() => {})
    }

    const policy = { enabled: nextEnabled, since: nextSince, updatedAt: now }
    this.emitChange('instant_booking_policy', policy)
    return policy
  }

  isShopInstantBookingEnabled(shopId = '', shopMeta = null) {
    const cleanId = String(shopId || '').trim()
    if (shopMeta && typeof shopMeta === 'object') {
      if (shopMeta.instantBookingEnabled !== undefined) {
        return Boolean(shopMeta.instantBookingEnabled)
      }
      if (shopMeta._bundle && shopMeta._bundle.instantBookingEnabled !== undefined) {
        return Boolean(shopMeta._bundle.instantBookingEnabled)
      }
    }
    void cleanId
    return false
  }

  reconcilePendingBookingRequests() {
    const ensure = this.SyncTargets?.Firestore ? Promise.resolve() : this.ensureSyncReady()
    return ensure.then(() => {
      if (!this.SyncTargets?.Firestore?.reconcilePendingBookingRequests) {
        return { checked: 0, updated: 0 }
      }
      return this.SyncTargets.Firestore.reconcilePendingBookingRequests()
    })
  }

  shouldAutoAcceptBookings() {
    return this.isWorkshopStaffRole() && this.getInstantBookingPolicy().enabled
  }

  async autoAcceptPendingBookings({ jobIds = null } = {}) {
    if (!this.shouldAutoAcceptBookings()) return []
    const idFilter = Array.isArray(jobIds) ? new Set(jobIds) : null
    const pending = this.getPendingApprovalBookings().filter(
      (j) => !idFilter || idFilter.has(j.id)
    )
    const accepted = []
    for (const job of pending) {
      const saved = await this.acceptJobBooking(job.id, { note: 'Auto-accepted' })
      if (saved) accepted.push(job.id)
    }
    return accepted
  }

  rescheduleJobBooking(jobId, { shopConfirmedTime = '', note = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const cleanTime = String(shopConfirmedTime || '').trim()
    if (!cleanTime) return Promise.resolve(null)
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'accepted',
      customerDropOffTime: job.booking?.customerDropOffTime || '',
      shopConfirmedTime: cleanTime,
      rejectionReason: '',
      cancellationReason: '',
      shopName,
      rescheduledAt: now,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    job.Booked = job.Booked || hashNow()
    job.status = getStatus(job)
    job.updatedAt = Math.max(now, (Number(job.updatedAt || 0) || 0) + 1)
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const msg = `[Rescheduled] New confirmed drop-off time: ${cleanTime}${note ? ` (${note})` : ''}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${msg}` : msg,
      status: job.status
    }
    return this.saveJob(job, { immediateSharedUpload: true })
  }

  cancelJobBooking(jobId, { reason = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const cleanReason =
      String(reason || '').trim() || 'Booking cancelled by bike shop'
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'cancelled',
      cancellationReason: cleanReason,
      rejectionReason: cleanReason,
      shopName,
      cancelledAt: now,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    const currentMaxHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && String(job[st]) >= maxH) return String(job[st])
      return maxH
    }, '')
    let nextHash = hashNow()
    if (currentMaxHash && nextHash <= currentMaxHash) {
      nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
    }
    job.AwaitingCustomer = nextHash
    job.status = 'AwaitingCustomer'
    job.updatedAt = Math.max(now, (Number(job.updatedAt || 0) || 0) + 1)
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const cancelMsg = `[Cancelled] ${cleanReason}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${cancelMsg}` : cancelMsg,
      status: 'AwaitingCustomer'
    }

    if (job.booking?.bookingRequestId && (job.shopId || this.getActiveShopId())) {
      this.SyncTargets?.Firestore?.acknowledgeShopBookingRequest?.(
        job.shopId || this.getActiveShopId(),
        job.booking.bookingRequestId,
        'cancelled'
      ).catch(() => {})
    }

    return this.saveJob(job, { immediateSharedUpload: true })
  }

  rejectJobBooking(jobId, { rejectionReason = '' } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.resolve(null)
    const reason =
      String(rejectionReason || '').trim() || 'Unable to accept booking at this time'
    const shopName =
      this.state?.profile?.shopName ||
      this.state?.profile?.displayName ||
      job.shopName ||
      'Bike Shop'
    const decidedBy = this.state?.profile?.displayName || shopName
    const now = Date.now()
    const todayKey = this.getTodayKey()

    job.booking = {
      ...(job.booking || {}),
      status: 'rejected',
      customerDropOffTime: job.booking?.customerDropOffTime || '',
      shopConfirmedTime: '',
      rejectionReason: reason,
      shopName,
      decidedAt: now,
      decidedBy,
      decidedByPublicKey: this.CLIENT_ID || ''
    }
    const currentMaxRejectHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && String(job[st]) >= maxH) return String(job[st])
      return maxH
    }, '')
    let nextRejectHash = hashNow()
    if (currentMaxRejectHash && nextRejectHash <= currentMaxRejectHash) {
      nextRejectHash = (parseInt(currentMaxRejectHash, 36) + 1).toString(36)
    }
    job.AwaitingCustomer = nextRejectHash
    job.status = 'AwaitingCustomer'
    job.updatedAt = now
    if (!job.logs) job.logs = {}
    const existingLog = job.logs[todayKey] || { count: 0, note: '' }
    const rejectMsg = `[Rejected] ${reason}`
    job.logs[todayKey] = {
      count: (existingLog.count || 0) + 1,
      note: existingLog.note ? `${existingLog.note} • ${rejectMsg}` : rejectMsg,
      status: 'AwaitingCustomer'
    }

    if (job.booking?.bookingRequestId && (job.shopId || this.getActiveShopId())) {
      this.SyncTargets?.Firestore?.acknowledgeShopBookingRequest?.(
        job.shopId || this.getActiveShopId(),
        job.booking.bookingRequestId,
        'rejected'
      ).catch(() => {})
    }

    return this.saveJob(job, { immediateSharedUpload: true })
  }

  deleteJob(jobId) {
    if (!jobId || !this.state) return
    this.state.jobs = (this.state.jobs || []).filter((h) => h.id !== jobId)
    if (!Array.isArray(this.state.deletedJobIds)) this.state.deletedJobIds = []
    if (!this.state.deletedJobIds.includes(jobId)) {
      this.state.deletedJobIds.push(jobId)
    }
    this.recordUpdateEvent({
      type: 'habit_delete',
      habitId: jobId
    })
    if (this.SyncTargets && this.SyncTargets.Firestore) {
      this.SyncTargets.Firestore.stopPerHabitLiveSync(jobId)
    }
    this.saveState()
  }

  saveLog(habitId, dateKey, count, note, unverified, status) {
    if (this.state && Array.isArray(this.state.jobs)) {
      const habit = this.state.jobs.find((h) => h.id === habitId)
      if (habit) {
        if (this.isJobWorkLocked(habit)) return Promise.resolve(false)
        if (!habit.logs) habit.logs = {}
        if (count === 0 && (!note || !note.trim()) && !status) {
          delete habit.logs[dateKey]
        } else {
          habit.logs[dateKey] = {
            count,
            note: note || '',
            ...(status ? { status } : {}),
            ...(unverified ? { unverified: true } : {})
          }
        }
        const prevLogJobUpdated = Number(habit.updatedAt || 0) || 0
        habit.updatedAt = Math.max(Date.now(), prevLogJobUpdated + 1)
      }
    }
    this.recordUpdateEvent({
      type: 'log_update',
      habitId,
      dateKey,
      count,
      note: note || '',
      status
    })
    this.saveState()
    const driver = this.getDriver()
    if (driver && typeof driver.saveLog === 'function') {
      return Promise.resolve(driver.saveLog(habitId, dateKey, count, note, unverified, status)).catch(
        () => true
      )
    }
    return Promise.resolve(true)
  }

  // --- SMART PAYLOAD MERGER (Ported from Habitual, extended with Reusable Bikes & Parts) ---
}
