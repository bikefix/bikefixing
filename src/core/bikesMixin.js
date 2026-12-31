import { getStatus, normalizeRole } from './geoPricing.js'
import { createInitialState } from './stateSchema.js'

export class BikesMethods {
  _normalizeBikeHistoryEntry(entry = {}) {
    if (!entry || typeof entry !== 'object') return null
    const id =
      String(entry.id || '').trim() ||
      'bh_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6)
    const shop = String(entry.shop || entry.signOff?.shopName || '').trim()
    const shopId = String(entry.shopId || entry.signOff?.shopId || '').trim()
    const invoiceNumber = String(
      entry.invoiceNumber || entry.signOff?.invoiceNumber || ''
    ).trim()
    return {
      id,
      date: String(entry.date || '').trim() || this.getTodayKey(),
      title: String(entry.title || '').trim() || 'Service / Maintenance',
      notes: String(entry.notes || '').trim(),
      cost: entry.cost !== undefined && entry.cost !== '' ? Number(entry.cost) : '',
      shop,
      ...(shopId ? { shopId } : {}),
      jobId: String(entry.jobId || '').trim(),
      ...(invoiceNumber ? { invoiceNumber } : {}),
      addedBy: String(entry.addedBy || '').trim(),
      ...(entry.status ? { status: String(entry.status).trim() } : {}),
      ...(entry.signedOff ? { signedOff: true } : {}),
      ...(entry.signOff && typeof entry.signOff === 'object'
        ? { signOff: { ...entry.signOff } }
        : {}),
      timestamp: Number(entry.timestamp) || Date.now()
    }
  }

  // --- REUSABLE BIKES & BIKE HISTORY API ---

  _serializeBike(bike) {
    if (!bike) return null
    const id = bike.id || 'bike_' + Date.now().toString(36)
    const make = (bike.make || '').trim()
    const model = (bike.model || '').trim()
    const bikeName = String(bike.name || bike.bikeName || '').trim()
    const bikeYear = String(bike.year || bike.bikeYear || '').trim()
    const bikeType = String(bike.bikeType || bike.type || '').trim()
    const color = bike.color || this.getDefaultColorForId(id)
    const phone = (bike.phone || bike.customer?.phone || '').trim()
    const customer = {
      name: bike.customer?.name || '',
      phone,
      email: bike.customer?.email || ''
    }
    return {
      id,
      make,
      model,
      displayName: bike.displayName || bikeName || `${make} ${model}`.trim() || 'Bike',
      ...(bikeName ? { name: bikeName } : {}),
      ...(bikeYear ? { year: bikeYear } : {}),
      ...(bikeType ? { bikeType } : {}),
      color,
      color2: bike.color2 || '',
      frameNumber: bike.frameNumber || '',
      phone,
      notes: bike.notes || '',
      ...(bike.customerId ? { customerId: bike.customerId } : {}),
      ...(bike.bikeContext === 'workshop' || bike.bikeContext === 'personal'
        ? { bikeContext: bike.bikeContext }
        : {}),
      customer,
      files: Array.isArray(bike.files) ? bike.files : [],
      history: Array.isArray(bike.history)
        ? bike.history.map((entry) => this._normalizeBikeHistoryEntry(entry)).filter(Boolean)
        : [],
      reminders: Array.isArray(bike.reminders)
        ? bike.reminders.map((r) => this._normalizeBikeReminder(r)).filter(Boolean)
        : [],
      createdAt: bike.createdAt || this.getTodayKey(),
      updatedAt: bike.updatedAt || Date.now()
    }
  }

  _addDaysToDateKey(dateKey, days) {
    const clean = String(dateKey || this.getTodayKey()).trim()
    const baseMs = Date.parse(`${clean}T12:00:00Z`)
    const safeBase = Number.isFinite(baseMs) ? baseMs : Date.now()
    const offsetDays = Math.max(1, Number(days || 14) || 14)
    const dt = new Date(safeBase + offsetDays * 86400000)
    return dt.toISOString().slice(0, 10)
  }

  _normalizeBikeReminder(rem) {
    if (!rem || typeof rem !== 'object') return null
    const title = String(rem.title || '').trim()
    if (!title) return null
    const intervalDays = Math.max(1, Math.min(3650, Math.round(Number(rem.intervalDays || 30) || 30)))
    const lastDoneDate = String(rem.lastDoneDate || this.getTodayKey()).trim()
    const nextDueDate = String(
      rem.nextDueDate || this._addDaysToDateKey(lastDoneDate, intervalDays)
    ).trim()
    return {
      id:
        String(rem.id || '').trim() ||
        'rem_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6),
      title,
      intervalDays,
      lastDoneDate,
      nextDueDate,
      notes: String(rem.notes || '').trim(),
      addedBy: String(rem.addedBy || '').trim(),
      updatedAt: Number(rem.updatedAt) || Date.now()
    }
  }

  async saveBikeReminder(bikeId, reminder = {}) {
    const bike = this.getBike(bikeId)
    if (!bike) return null
    const normalized = this._normalizeBikeReminder(reminder)
    if (!normalized) return null
    if (!Array.isArray(bike.reminders)) bike.reminders = []
    const idx = bike.reminders.findIndex((r) => r && r.id === normalized.id)
    if (idx >= 0) bike.reminders[idx] = normalized
    else bike.reminders.unshift(normalized)
    bike.updatedAt = Date.now()
    return await this.saveBike(bike)
  }

  async completeBikeReminder(bikeId, reminderId, { logToHistory = true } = {}) {
    const bike = this.getBike(bikeId)
    if (!bike || !Array.isArray(bike.reminders)) return null
    const idx = bike.reminders.findIndex((r) => r && r.id === reminderId)
    if (idx < 0) return null
    const today = this.getTodayKey()
    const existing = bike.reminders[idx]
    const intervalDays = Math.max(1, Number(existing.intervalDays || 30) || 30)
    bike.reminders[idx] = {
      ...existing,
      lastDoneDate: today,
      nextDueDate: this._addDaysToDateKey(today, intervalDays),
      updatedAt: Date.now()
    }
    if (logToHistory) {
      await this.addBikeHistoryEntry(bikeId, {
        date: today,
        title: existing.title,
        notes: existing.notes || `Maintenance reminder completed (every ${intervalDays}d)`,
        addedBy: this.state?.profile?.displayName || 'Owner'
      })
      return this.getBike(bikeId)
    }
    bike.updatedAt = Date.now()
    return await this.saveBike(bike)
  }

  async deleteBikeReminder(bikeId, reminderId) {
    const bike = this.getBike(bikeId)
    if (!bike || !Array.isArray(bike.reminders)) return null
    bike.reminders = bike.reminders.filter((r) => r && r.id !== reminderId)
    bike.updatedAt = Date.now()
    return await this.saveBike(bike)
  }

  getDueBikeReminders(asOfDate = this.getTodayKey()) {
    const bikes = Array.isArray(this.state?.bikes) ? this.state.bikes : []
    const asOfMs = Date.parse(`${asOfDate}T12:00:00Z`) || Date.now()
    const dueList = []
    bikes.forEach((bike) => {
      if (!bike || !Array.isArray(bike.reminders)) return
      bike.reminders.forEach((r) => {
        if (!r || !r.nextDueDate) return
        if (r.nextDueDate <= asOfDate) {
          const dueMs = Date.parse(`${r.nextDueDate}T12:00:00Z`) || asOfMs
          const daysOverdue = Math.max(0, Math.round((asOfMs - dueMs) / 86400000))
          dueList.push({
            bike,
            reminder: r,
            daysOverdue,
            isDueToday: daysOverdue === 0
          })
        }
      })
    })
    return dueList.sort((a, b) => b.daysOverdue - a.daysOverdue)
  }

  getBikeConsumablesRecall(bikeId, excludeJobId = '') {
    if (!bikeId) return []
    const jobs = this.getJobsForBike(bikeId).filter((j) => j && j.id !== excludeJobId)
    const items = []
    const seen = new Set()
    jobs.forEach((j) => {
      const dateStr = j.createdAt || ''
      ;(j.services || []).forEach((s) => {
        const title = String(s?.title || '').trim()
        if (!title) return
        const key = `${title.toLowerCase()}|${s.type || ''}`
        if (seen.has(key)) return
        seen.add(key)
        items.push({ title, type: s.type || 'part', date: dateStr })
      })
    })
    return items.slice(0, 8)
  }

  getWorkshopQueueLoad() {
    const jobs = (Array.isArray(this.state?.jobs) ? this.state.jobs : []).filter(
      (j) => j && this.getJobContext(j) === 'workshop'
    )
    const todoCount = jobs.filter((j) => j && getStatus(j) === 'ToDo').length
    const level = todoCount >= 5 ? 'busy' : todoCount >= 2 ? 'moderate' : 'light'
    const label =
      level === 'busy'
        ? `Busy Queue (${todoCount} in To-Do)`
        : level === 'moderate'
          ? `Moderate Queue (${todoCount} in To-Do)`
          : `Light Queue (${todoCount} in To-Do)`
    return { todoCount, level, label }
  }

  getDailyDeskSummary(todayKey = this.getTodayKey()) {
    const jobs = (Array.isArray(this.state?.jobs) ? this.state.jobs : []).filter(
      (j) => j && this.getJobContext(j) === 'workshop'
    )
    let checkedInToday = 0
    let readyUnpaid = 0
    let readyPaid = 0
    let collectedToday = 0
    const overdueReady = []
    const now = Date.now()
    const THREE_DAYS_MS = 3 * 86400000

    jobs.forEach((j) => {
      if (!j) return
      const st = getStatus(j)
      if (j.createdAt === todayKey) checkedInToday += 1
      if (st === 'Ready') {
        if (j.invoice?.paid || j.invoice?.status === 'paid') readyPaid += 1
        else readyUnpaid += 1
        const readyTs =
          j.Ready && typeof j.Ready === 'string' && !Number.isNaN(parseInt(j.Ready, 36))
            ? parseInt(j.Ready, 36)
            : Number(j.updatedAt || now)
        const waitMs = now - readyTs
        if (waitMs >= THREE_DAYS_MS || j.loanerTag) {
          overdueReady.push({
            job: j,
            daysWaiting: Math.max(0, Math.floor(waitMs / 86400000)),
            loanerTag: String(j.loanerTag || '').trim()
          })
        }
      } else if (st === 'Collected') {
        const colTs =
          j.Collected && typeof j.Collected === 'string' && !Number.isNaN(parseInt(j.Collected, 36))
            ? parseInt(j.Collected, 36)
            : Number(j.updatedAt || 0)
        if (colTs > 0 && new Date(colTs).toISOString().slice(0, 10) === todayKey) {
          collectedToday += 1
        }
      }
    })
    return { checkedInToday, readyUnpaid, readyPaid, collectedToday, overdueReady }
  }

  getCustomerVisitHistory(job) {
    if (!job || !Array.isArray(this.state?.jobs)) {
      return { totalVisits: 0, lastVisit: null }
    }
    const custId = String(job.customerId || job.customer?.id || '').trim()
    const custPhone = String(job.phone || job.customer?.phone || '')
      .replace(/\s+/g, '')
      .trim()
    const custEmail = String(job.email || job.customer?.email || '')
      .trim()
      .toLowerCase()
    const custName = String(job.customer?.name || '')
      .trim()
      .toLowerCase()
    if (!custId && !custPhone && !custEmail && !custName) {
      return { totalVisits: 0, lastVisit: null }
    }
    const jobContext = this.getJobContext(job)
    const prior = this.state.jobs
      .filter((other) => {
        if (!other || other.id === job.id) return false
        if (this.getJobContext(other) !== jobContext) return false
        const oId = String(other.customerId || other.customer?.id || '').trim()
        const oPhone = String(other.phone || other.customer?.phone || '')
          .replace(/\s+/g, '')
          .trim()
        const oEmail = String(other.email || other.customer?.email || '')
          .trim()
          .toLowerCase()
        const oName = String(other.customer?.name || '')
          .trim()
          .toLowerCase()
        return Boolean(
          (custId && oId && custId === oId) ||
            (custPhone && oPhone && custPhone === oPhone) ||
            (custEmail && oEmail && custEmail === oEmail) ||
            (custName && oName && custName === oName)
        )
      })
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
    const latest = prior[0] || null
    const latestCost = latest
      ? (latest.services || []).reduce((s, srv) => s + +(srv?.price || 0) * +(srv?.num || 1), 0)
      : 0
    return {
      totalVisits: prior.length,
      lastVisit: latest
        ? {
            id: latest.id,
            name: latest.name || 'Service',
            date: latest.createdAt || '',
            cost: latestCost
          }
        : null
    }
  }

  getBike(bikeId) {
    if (!bikeId || !this.state || !Array.isArray(this.state.bikes)) return null
    return this.state.bikes.find((b) => b && b.id === bikeId) || null
  }

  getJobsForBike(bikeId) {
    if (!bikeId || !this.state || !Array.isArray(this.state.jobs)) return []
    const role = normalizeRole(this.state.role)
    const wantedContext = role === 'shop' ? 'workshop' : role === 'customer' ? 'personal' : ''
    return this.state.jobs
      .filter((j) => j && (j.bike === bikeId || (j.theBike && j.theBike.id === bikeId)))
      .filter((j) => !wantedContext || this.getJobContext(j) === wantedContext)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  // Role-based bike filtering for /jobs:
  // - 'shop' (Workshop): workshop-context bikes (plus legacy bikes with no context)
  // - 'customer' (Rider): personal-context bikes (plus legacy bikes with no context)
  getVisibleBikesForRole(roleOverride) {
    const role = normalizeRole(roleOverride || (this.state && this.state.role) || null)
    if (!role) return []
    const domain = role === 'shop' ? 'workshop' : 'rider'
    const domainState =
      typeof this.getDomainState === 'function' ? this.getDomainState(domain) : this.state
    const allBikes = (domainState && domainState.bikes) || []
    const rev = this._stateRev || 0
    let cache = this._visibleBikesCache
    if (
      !cache ||
      cache.rev !== rev ||
      cache.sourceRef !== allBikes ||
      cache.sourceLen !== allBikes.length
    ) {
      cache = { rev, sourceRef: allBikes, sourceLen: allBikes.length, byRole: new Map() }
      this._visibleBikesCache = cache
    }
    const cacheKey = role || '__none__'
    const hit = cache.byRole.get(cacheKey)
    if (hit) return hit
    let result
    if (role === 'shop') {
      result = allBikes.filter((b) => {
        if (!b) return false
        const ctx = this.normalizeJobContext(b.bikeContext)
        return ctx === 'workshop' || !ctx
      })
    } else if (role === 'customer') {
      result = allBikes.filter((b) => {
        if (!b) return false
        const ctx = this.normalizeJobContext(b.bikeContext)
        return ctx === 'personal' || !ctx
      })
    } else {
      result = []
    }
    cache.byRole.set(cacheKey, result)
    return result
  }

  getBikeFullHistory(bikeId) {
    const bike = this.getBike(bikeId)
    const manualEntries = (bike && Array.isArray(bike.history) ? bike.history : []).map((h) => ({
      ...h,
      type: h.signedOff ? 'signed_job' : h.jobId ? 'job_record' : 'manual'
    }))

    const linkedJobs = this.getJobsForBike(bikeId)
    const existingJobIds = new Set(manualEntries.map((m) => m.jobId).filter(Boolean))

    const jobEntries = linkedJobs
      .filter((j) => !existingJobIds.has(j.id))
      .map((job) => {
        const servicesSummary =
          Array.isArray(job.services) && job.services.length > 0
            ? job.services.map((s) => s.title).join(', ')
            : job.name || 'Workshop Service'
        const totalCost = (job.services || []).reduce(
          (sum, s) => sum + +(s.price || 0) * +(s.num || 1),
          0
        )
        const latestLogDate = Object.keys(job.logs || {}).sort().reverse()[0]
        const latestLogNote = latestLogDate ? job.logs[latestLogDate]?.note || '' : ''
        return {
          id: `job_hist_${job.id}`,
          jobId: job.id,
          date: latestLogDate || job.createdAt || job.due || this.getTodayKey(),
          title: servicesSummary,
          notes: job.description || latestLogNote || '',
          status: getStatus(job),
          cost: totalCost,
          type: 'job',
          timestamp: job.updatedAt || 0
        }
      })

    return [...manualEntries, ...jobEntries].sort((a, b) => {
      if (a.date && b.date && a.date !== b.date) {
        return b.date.localeCompare(a.date)
      }
      return (b.timestamp || 0) - (a.timestamp || 0)
    })
  }

  saveBike(bikeData) {
    if (!bikeData) return Promise.resolve(null)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.bikes)) this.state.bikes = []

    const id =
      bikeData.id ||
      'bike_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    const existingIdx = this.state.bikes.findIndex((b) => b.id === id)
    const bikeContextForSave =
      bikeData?.bikeContext ||
      (existingIdx >= 0 ? this.state.bikes[existingIdx]?.bikeContext : undefined) ||
      (this.isWorkshopStaffRole() ? 'workshop' : 'personal')
    const mergedRaw =
      existingIdx >= 0
        ? {
            ...this.state.bikes[existingIdx],
            ...bikeData,
            id,
            bikeContext: bikeContextForSave,
            history: Array.isArray(bikeData.history)
              ? bikeData.history
              : this.state.bikes[existingIdx].history || [],
            updatedAt: Date.now()
          }
        : {
            ...bikeData,
            id,
            bikeContext: bikeContextForSave,
            createdAt: bikeData.createdAt || this.getTodayKey(),
            updatedAt: Date.now()
          }

    const serialized = this._serializeBike(mergedRaw)
    if (existingIdx >= 0) {
      this.state.bikes[existingIdx] = serialized
    } else {
      this.state.bikes.push(serialized)
    }
    if (this.isWorkshopStaffRole()) {
      this._ensureCustomerForEntity(serialized)
    }

    const linkedJobs = this.state.jobs || []
    linkedJobs.forEach((job) => {
      if (job.bike === id || (job.theBike && job.theBike.id === id)) {
        job.bike = id
        if (serialized.customerId && !job.customerId) {
          job.customerId = serialized.customerId
        }
        job.theBike = {
          id,
          make: serialized.make,
          model: serialized.model,
          color: serialized.color,
          phone: serialized.phone || ''
        }
        job.colorTheme = serialized.color
        if (serialized.phone) {
          if (!job.phone) job.phone = serialized.phone
          if (!job.customer) job.customer = { name: serialized.customer?.name || '', phone: '', email: '' }
          if (!job.customer.phone) job.customer.phone = serialized.phone
        }
      }
    })

    this.recordUpdateEvent({
      type: 'bike_upsert',
      bikeId: id,
      bikeData: serialized
    })

    this.saveState()
    const driver = this.getDriver()
    if (driver && typeof driver.saveBike === 'function') {
      return driver
        .saveBike(serialized)
        .catch(() => {})
        .then(() => serialized)
    }
    return Promise.resolve(serialized)
  }

  addBikeHistoryEntry(bikeId, entry = {}) {
    const bike = this.getBike(bikeId)
    if (!bike) return Promise.resolve(null)
    if (!Array.isArray(bike.history)) bike.history = []

    const newEntry = {
      id:
        entry.id ||
        'bh_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      date: entry.date || this.getTodayKey(),
      title: (entry.title || '').trim() || 'Service / Maintenance',
      notes: (entry.notes || '').trim(),
      cost: entry.cost !== undefined && entry.cost !== '' ? Number(entry.cost) : '',
      shop: (entry.shop || '').trim(),
      jobId: entry.jobId || '',
      addedBy:
        entry.addedBy ||
        this.state.profile?.displayName ||
        (this.isWorkshopStaffRole() ? 'Workshop' : 'Rider'),
      timestamp: Date.now()
    }

    bike.history.unshift(newEntry)
    bike.updatedAt = Date.now()

    return this.saveBike(bike).then((savedBike) => {
      const linkedSharedJobs = this.getJobsForBike(bikeId).filter(
        (j) =>
          j.sharing &&
          j.sharing.enabled &&
          !j.sharing.readOnly &&
          !this.isJobWorkLocked(j)
      )
      linkedSharedJobs.forEach((j) => {
        j.updatedAt = Date.now()
        this.SyncTargets.Firestore.uploadPerHabitBackupDebounced(j)
      })
      return savedBike
    })
  }

  getBikeHistoryExportFilename(bundleOrBike) {
    const b = bundleOrBike?.bike || bundleOrBike || {}
    const slug = `${b.make || ''}-${b.model || ''}-${b.frameNumber || ''}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
    return `bike-history-${slug || 'record'}-${this.getTodayKey()}.json`
  }

  /**
   * Exports a bicycle's specs and complete service history (preserving all shop
   * ECDSA P-256 `signOff` signatures byte-for-byte, while omitting seller PII)
   * so the bike's verified history can be handed over when selling or gifting it.
   */

  exportBikeHistoryBundle(bikeId) {
    const bike = this.getBike(bikeId)
    if (!bike) return null

    const fullHistory = this.getBikeFullHistory(bikeId)
    const exportedHistory = fullHistory
      .map((h) => this._normalizeBikeHistoryEntry(h))
      .filter(Boolean)

    return {
      format: 'bikefix_bike_history_v1',
      version: 1,
      exportedAt: Date.now(),
      bike: {
        make: bike.make || '',
        model: bike.model || '',
        displayName: bike.displayName || `${bike.make || ''} ${bike.model || ''}`.trim() || 'Bike',
        color: bike.color || '#33B679',
        color2: bike.color2 || '',
        frameNumber: bike.frameNumber || '',
        notes: bike.notes || '',
        files: Array.isArray(bike.files) ? bike.files : []
      },
      history: exportedHistory
    }
  }

  /**
   * Imports an exported bike history JSON bundle onto the recipient's device,
   * verifying any ECDSA P-256 shop sign-offs and creating or updating the bike
   * while leaving all shop signatures intact.
   */

  async importBikeHistoryBundle(jsonOrObj, options = {}) {
    let parsed = jsonOrObj
    if (typeof jsonOrObj === 'string') {
      try {
        parsed = JSON.parse(jsonOrObj)
      } catch {
        throw new Error('Invalid bike history file: expected valid JSON.')
      }
    }
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('Invalid bike history file: missing bike or history data.')
    }
    const bikeMeta = parsed.bike && typeof parsed.bike === 'object' ? parsed.bike : null
    const rawHistory = Array.isArray(parsed.history)
      ? parsed.history
      : Array.isArray(bikeMeta?.history)
        ? bikeMeta.history
        : null
    if (!bikeMeta || !rawHistory) {
      throw new Error('Invalid bike history file: missing bike details or history entries.')
    }

    let verifiedSignatures = 0
    let invalidSignatures = 0
    const normalizedEntries = []

    for (const raw of rawHistory) {
      const entry = this._normalizeBikeHistoryEntry(raw)
      if (!entry) continue
      if (entry.signedOff && entry.signOff) {
        const check = await this.verifyJobSignOff(entry.signOff).catch(() => ({ valid: false }))
        if (check && check.valid) {
          verifiedSignatures += 1
        } else {
          invalidSignatures += 1
        }
      }
      normalizedEntries.push(entry)
    }

    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.bikes)) this.state.bikes = []
    const frameNorm = String(bikeMeta.frameNumber || '')
      .trim()
      .toLowerCase()
    let targetBike = options.targetBikeId ? this.getBike(options.targetBikeId) : null
    if (!targetBike && frameNorm) {
      targetBike =
        this.state.bikes.find(
          (b) => b && String(b.frameNumber || '').trim().toLowerCase() === frameNorm
        ) || null
    }

    const histMap = new Map()
    ;(targetBike?.history || []).forEach((h) => {
      if (h && h.id) histMap.set(h.id, h)
    })
    normalizedEntries.forEach((h) => {
      const prev = histMap.get(h.id)
      if (
        !prev ||
        (h.signedOff && !prev.signedOff) ||
        (!prev.signedOff && (h.timestamp || 0) >= (prev.timestamp || 0))
      ) {
        histMap.set(h.id, h)
      }
    })
    const mergedHistory = Array.from(histMap.values()).sort(
      (a, b) => (b.timestamp || 0) - (a.timestamp || 0)
    )

    const profile = this.state?.profile || {}
    const isNewBike = !targetBike
    const nextBikePayload = targetBike
      ? {
          ...targetBike,
          make: targetBike.make || bikeMeta.make || '',
          model: targetBike.model || bikeMeta.model || '',
          color: targetBike.color || bikeMeta.color || '#33B679',
          ...(targetBike.frameNumber || bikeMeta.frameNumber
            ? { frameNumber: targetBike.frameNumber || bikeMeta.frameNumber }
            : {}),
          notes: targetBike.notes || bikeMeta.notes || '',
          history: mergedHistory
        }
      : {
          make: bikeMeta.make || '',
          model: bikeMeta.model || '',
          displayName: bikeMeta.displayName || '',
          color: bikeMeta.color || '#33B679',
          color2: bikeMeta.color2 || '',
          frameNumber: bikeMeta.frameNumber || '',
          notes: bikeMeta.notes || '',
          files: Array.isArray(bikeMeta.files) ? bikeMeta.files : [],
          phone: profile.phone || '',
          customer: {
            name: profile.displayName || '',
            phone: profile.phone || '',
            email: profile.email || ''
          },
          history: mergedHistory
        }

    const savedBike = await this.saveBike(nextBikePayload)
    return {
      bike: savedBike,
      isNewBike,
      importedEntries: normalizedEntries.length,
      totalHistoryCount: savedBike?.history?.length || 0,
      verifiedSignatures,
      invalidSignatures
    }
  }

  deleteBike(bikeId) {
    if (!bikeId || !this.state) return
    this.state.bikes = (this.state.bikes || []).filter((b) => b.id !== bikeId)
    if (!Array.isArray(this.state.deletedBikeIds)) this.state.deletedBikeIds = []
    if (!this.state.deletedBikeIds.includes(bikeId)) {
      this.state.deletedBikeIds.push(bikeId)
    }
    this.recordUpdateEvent({
      type: 'bike_delete',
      bikeId
    })
    this.saveState()
  }

  // --- RECEPTION CUSTOMER DIRECTORY API (Strictly private to encrypted workshop sync) ---
}
