import { normalizeGeohash, getStatus, slugifyShopId } from './geoPricing.js'
import {
  mergeStatePayloads as mergeStatePayloadsCore,
  detectSyncProfileConflicts as detectSyncProfileConflictsCore,
  canonicalJson as canonicalJsonCore,
  computeDataHash as computeDataHashCore,
  computeSharedDataHash as computeSharedDataHashCore
} from './syncMerge.js'
import { STORAGE_KEYS } from './constants.js'
import { createInitialState } from './stateSchema.js'

export class SyncSharingMethods {
  mergeStatePayloads(localPayload, remotePayload, options = {}) {
    return mergeStatePayloadsCore(localPayload, remotePayload, this.CURRENT_YEAR, options)
  }

  detectSyncProfileConflicts(localPayload, remotePayload, mergedPayload = null, options = {}) {
    return detectSyncProfileConflictsCore(localPayload, remotePayload, mergedPayload, options)
  }

  resolveProfileConflicts(choices = {}) {
    if (!this.state) this.state = createInitialState()
    if (!this.state.profile) this.state.profile = {}
    const pendingItems = Array.isArray(this.pendingProfileConflicts?.items)
      ? this.pendingProfileConflicts.items
      : []

    if (typeof choices.shopName === 'string' && choices.shopName.trim()) {
      const chosenName = choices.shopName.trim()
      const chosenShopId = slugifyShopId(chosenName)
      this.state.profile.shopName = chosenName
      if (chosenShopId) {
        this.state.profile.shopId = chosenShopId
        if (Array.isArray(this.state.parts)) {
          this.state.parts = this.state.parts.map((p) => (p ? { ...p, shopId: chosenShopId } : p))
        }
        if (this.state.privateParts && typeof this.state.privateParts === 'object') {
          Object.keys(this.state.privateParts).forEach((pid) => {
            if (this.state.privateParts[pid]) {
              this.state.privateParts[pid] = {
                ...this.state.privateParts[pid],
                shopId: chosenShopId
              }
            }
          })
        }
        if (Array.isArray(this.state.shopPages)) {
          this.state.shopPages = this.state.shopPages.map((sp) =>
            sp ? { ...sp, shopId: chosenShopId, shopName: chosenName } : sp
          )
        }
      }
    }

    if (typeof choices.openingHours === 'string' && choices.openingHours.trim()) {
      this.state.profile.openingHours = choices.openingHours.trim()
    }
    if (typeof choices.phone === 'string' && choices.phone.trim()) {
      this.state.profile.phone = choices.phone.trim()
    }
    if (typeof choices.email === 'string' && choices.email.trim()) {
      this.state.profile.email = choices.email.trim()
    }
    if (typeof choices.geohash === 'string' && choices.geohash.trim()) {
      this.state.profile.geohash = normalizeGeohash(choices.geohash.trim(), 8)
    }

    if (choices.items && typeof choices.items === 'object' && pendingItems.length > 0) {
      const activeShopId = this.getActiveShopId()
      const activeShopName = String(this.state.profile.shopName || '').trim()
      const now = Date.now()
      pendingItems.forEach((entry) => {
        const side = choices.items[entry.key]
        if (side !== 'local' && side !== 'remote') return
        const winner = side === 'remote' ? entry.remoteItem : entry.localItem
        if (!winner) return
        const nextTs = Math.max(now, (entry.localItem?.updatedAt || 0) + 1, (entry.remoteItem?.updatedAt || 0) + 1)

        if (entry.kind === 'part' && Array.isArray(this.state.parts)) {
          const idx = this.state.parts.findIndex((p) => p && p.id === entry.id)
          const nextPart = {
            ...winner,
            ...(activeShopId ? { shopId: activeShopId } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.parts[idx] = nextPart
          else this.state.parts.push(nextPart)
        } else if (entry.kind === 'page' && Array.isArray(this.state.shopPages)) {
          const idx = this.state.shopPages.findIndex((sp) => sp && sp.id === entry.id)
          const nextPage = {
            ...winner,
            ...(activeShopId ? { shopId: activeShopId } : {}),
            ...(activeShopName ? { shopName: activeShopName } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.shopPages[idx] = nextPage
          else this.state.shopPages.push(nextPage)
        } else if (entry.kind === 'bike' && Array.isArray(this.state.bikes)) {
          const idx = this.state.bikes.findIndex((b) => b && b.id === entry.id)
          const existing = idx >= 0 ? this.state.bikes[idx] : null
          const nextBike = {
            ...winner,
            ...(existing && Array.isArray(existing.history) ? { history: existing.history } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.bikes[idx] = nextBike
          else this.state.bikes.push(nextBike)
        } else if (entry.kind === 'job' && Array.isArray(this.state.jobs)) {
          const idx = this.state.jobs.findIndex((j) => j && j.id === entry.id)
          const existing = idx >= 0 ? this.state.jobs[idx] : null
          const nextJob = {
            ...winner,
            ...(existing && existing.chat ? { chat: existing.chat } : {}),
            ...(existing && existing.logs ? { logs: existing.logs } : {}),
            ...(existing && Array.isArray(existing.services) ? { services: existing.services } : {}),
            updatedAt: nextTs
          }
          if (idx >= 0) this.state.jobs[idx] = nextJob
          else this.state.jobs.push(nextJob)
        }
      })
    }

    this.pendingProfileConflicts = null
    const resolvedNow = Date.now()
    const prevResolvedTs = Number(this.state.updatedAt || 0) || 0
    this.state.updatedAt = prevResolvedTs >= resolvedNow ? prevResolvedTs + 1 : resolvedNow
    this.saveState(true)
    const shouldBroadcast = Boolean(
      this.SyncManager &&
        typeof this.SyncManager.broadcastWrite === 'function' &&
        this.SyncManager.settings?.passphrase &&
        (this.SyncManager.isTargetEnabled('firestore') ||
          this.SyncManager.isTargetEnabled('localLan'))
    )
    if (shouldBroadcast) {
      const resolvedPayload = this.getPayloadFromState()
      this.lastConflictBroadcastPromise = this.SyncManager.broadcastWrite(resolvedPayload, {
        force: true
      })
        .catch(() => {})
        .finally(() => {
          this.lastConflictBroadcastPromise = null
          this.emitChange('profile_conflict_resolved', { profile: { ...this.state.profile } })
        })
    } else {
      this.lastConflictBroadcastPromise = null
      this.emitChange('profile_conflict_resolved', { profile: { ...this.state.profile } })
    }
    return { ...this.state.profile }
  }

  canonicalJson(obj, ignoredKeys) {
    return canonicalJsonCore(obj, ignoredKeys)
  }

  computeDataHash(data) {
    return computeDataHashCore(data)
  }

  computeSharedDataHash(data) {
    return computeSharedDataHashCore(data)
  }

  generateShareDocId() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    let autoId = ''
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const vals = new Uint8Array(20)
      crypto.getRandomValues(vals)
      for (let i = 0; i < 20; i++) {
        autoId += chars.charAt(vals[i] % chars.length)
      }
      return autoId
    }
    for (let i = 0; i < 20; i++) {
      autoId += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    return autoId
  }

  generateRandomPassword(length = 16) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    let res = ''
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
      const vals = new Uint8Array(length)
      crypto.getRandomValues(vals)
      for (let i = 0; i < length; i++) {
        res += chars.charAt(vals[i] % chars.length)
      }
      return res
    }
    for (let i = 0; i < length; i++) {
      res += chars.charAt(Math.floor(Math.random() * chars.length))
    }
    return res
  }

  getPerHabitPayload(habit) {
    if (!habit) return null
    const linkedBike = habit.bike ? this.getBike(habit.bike) : null
    const payload = {
      ...this._serializeJobBase(habit),
      habitId: habit.id,
      name: habit.name,
      dailyTarget: habit.dailyTarget || 1,
      colorTheme: habit.colorTheme || (habit.theBike && habit.theBike.color) || '#33B679',
      enableChat: Boolean(habit.enableChat || (habit.sharing && habit.sharing.enableChat)),
      logs: habit.logs || {},
      shopId: habit.shopId || this.getActiveShopId(),
      shopName: habit.shopName || (this.state.profile && this.state.profile.shopName) || '',
      // Never leak private shop part costs/order info in shared customer job payloads,
      // and avoid bloating every shared job with megabytes of unrelated Base64 part thumbnails.
      shopPartsCatalogue: (() => {
        const usedPartIds = new Set(
          (Array.isArray(habit.services) ? habit.services : [])
            .map((s) => s && s.partId)
            .filter(Boolean)
        )
        const usedTitles = new Set(
          (Array.isArray(habit.services) ? habit.services : [])
            .map((s) => String(s?.title || '').trim().toLowerCase())
            .filter(Boolean)
        )
        const IMAGE_BUDGET_BYTES = 80000
        let embeddedImageBytes = 0
        return this.getPartsCatalogue(habit.shopId || this.getActiveShopId())
          .map((p) => this.toPublicPart(p))
          .filter(Boolean)
          .map((pub) => {
            if (!pub.image) return pub
            const titleKey = String(pub.title || '').trim().toLowerCase()
            const isUsedOnJob = usedPartIds.has(pub.id) || (titleKey && usedTitles.has(titleKey))
            const imgLen = String(pub.image).length
            if (isUsedOnJob || embeddedImageBytes + imgLen <= IMAGE_BUDGET_BYTES) {
              embeddedImageBytes += imgLen
              return pub
            }
            const trimmed = { ...pub }
            delete trimmed.image
            return trimmed
          })
      })(),
      theBike: habit.theBike || { make: '', model: '', color: '#33B679' },
      bike: habit.bike || (linkedBike && linkedBike.id) || '',
      bikeRecord: linkedBike ? this._serializeBike(linkedBike) : null,
      customer: habit.customer || { name: '', phone: '', email: '' },
      phone: habit.phone || (habit.customer && habit.customer.phone) || '',
      email: habit.email || (habit.customer && habit.customer.email) || '',
      services: Array.isArray(habit.services)
        ? habit.services.map((service) => {
            if (!service || typeof service !== 'object' || !('cost' in service)) return service
            const sharedService = { ...service }
            delete sharedService.cost
            return sharedService
          })
        : [],
      due: habit.due || '',
      dueAtShop: habit.dueAtShop || '',
      ...(habit.booking && typeof habit.booking === 'object'
        ? (() => {
            const cleanedBooking = { ...habit.booking }
            delete cleanedBooking.deliveryStatus
            delete cleanedBooking.sentAt
            delete cleanedBooking.receivedAt
            delete cleanedBooking.bookingRequestId
            return { booking: cleanedBooking }
          })()
        : {}),
      ...(() => {
        const p = this.state?.profile || {}
        const fallback = habit.shopBilling || {}
        const billing = {
          shopName: habit.shopName || p.shopName || fallback.shopName || '',
          businessAddress: p.businessAddress || fallback.businessAddress || '',
          phone: p.phone || fallback.phone || '',
          email: p.email || fallback.email || '',
          openingHours: p.openingHours || fallback.openingHours || '',
          vatNumber: p.vatNumber || fallback.vatNumber || '',
          paymentTerms: p.paymentTerms || fallback.paymentTerms || '',
          ...(p.currency || fallback.currency
            ? { currency: String(p.currency || fallback.currency).trim().toUpperCase() }
            : {})
        }
        return Object.values(billing).some(Boolean) ? { shopBilling: billing } : {}
      })(),
      status: getStatus(habit),
      chat: habit.chat || {}
    }
    // jobContext is device-relative (the same shared job is 'workshop' for the
    // shop device and 'personal' for the rider device), so it must never travel
    // in the shared payload — each device stamps/derives its own on import.
    delete payload.jobContext

    return payload
  }

  getPerJobPayload(job) {
    return this.getPerHabitPayload(job)
  }

  isSharedJobQueued(jobId) {
    if (!jobId) return false
    try {
      if (typeof localStorage === 'undefined') return false
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.DIRTY_SHARED_JOBS) || '[]')
      return Array.isArray(parsed) && parsed.includes(jobId)
    } catch {
      return false
    }
  }

  enableJobSharing(jobId, options = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job) return Promise.reject(new Error('Job not found'))

    if (!job.sharing) job.sharing = {}
    job.sharing.enabled = true
    job.sharing.docId = job.sharing.docId || options.docId || this.generateShareDocId()
    job.sharing.collection = job.sharing.docId
    job.sharing.password =
      job.sharing.password || options.password || this.generateRandomPassword(16)
    job.sharing.readOnly = Boolean(options.readOnly)
    if (!job.sharing.readOnly) {
      job.sharing.editorSecret =
        job.sharing.editorSecret || options.editorSecret || this.generateRandomPassword(16)
    }
    job.sharing.enableChat = options.enableChat !== false

    this.saveState(true)
    const ensureReady = this.SyncTargets?.Firestore
      ? Promise.resolve()
      : this.ensureSyncReady()
    return ensureReady
      .then(() => this.SyncTargets.Firestore.uploadPerHabitBackup(job, true))
      .then((res) => {
        job._shareQueuedOffline = Boolean(res && res.queuedOffline)
        job._shareSyncError = ''
        this.SyncTargets.Firestore.startPerHabitLiveSync(job)
        this.saveState()
        return job
      })
      .catch((err) => {
        const msg = String(err?.message || err || '')
        const isAuthOrRevoked =
          /not an authorized editor|revoked|permission[-_ ]denied|missing or insufficient permissions/i.test(
            msg
          )
        if (isAuthOrRevoked && !options.allowOfflineFallback) {
          throw err
        }
        job._shareQueuedOffline = true
        job._shareSyncError = msg
        this.saveState()
        return job
      })
  }

  getShareLinks(job) {
    if (!job || !job.sharing || !job.sharing.docId || !job.sharing.password) return null
    const baseUrl =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}/jobs`
        : '/jobs'
    const docId = encodeURIComponent(job.sharing.docId)
    const pwd = encodeURIComponent(job.sharing.password)
    if (!job.sharing.readOnly && !job.sharing.editorSecret) {
      job.sharing.editorSecret = this.generateRandomPassword(16)
    }
    const edPart =
      !job.sharing.readOnly && job.sharing.editorSecret
        ? `&ed=${encodeURIComponent(job.sharing.editorSecret)}`
        : ''
    return {
      docId: job.sharing.docId,
      password: job.sharing.password,
      customerUrl: `${baseUrl}#share?col=${docId}&pwd=${pwd}&ro=1&chat=1`,
      editorUrl: `${baseUrl}#share?col=${docId}&pwd=${pwd}&editor=1&chat=1${edPart}`
    }
  }
}
