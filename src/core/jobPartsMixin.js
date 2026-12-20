import { STATUSES, hashNow, getStatus } from './geoPricing.js'
import { normalizeAwaitingPartStatus } from './awaitingParts.js'
import {
  appendPartEvent,
  derivePartStates,
  getAwaitingPartEntries,
  getPartEventKey,
  syncJobPartStates
} from './partEvents.js'

export class JobPartsMethods {
  addJobLabour(jobId, { title = 'Workshop Labour', hours = 1, rate = 40, price } = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    if (!Array.isArray(job.services)) job.services = []

    const qty = Number(hours) > 0 ? Number(hours) : 1
    const unitRate = price !== undefined ? Number(price) : Number(rate) || 0

    const labourEntry = {
      id: 'lab_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      type: 'labour',
      title: title.trim() || 'Workshop Labour',
      itemPrice: 0,
      labourPrice: unitRate,
      price: unitRate,
      num: qty
    }

    job.services.push(labourEntry)
    return this.saveHabit(job).then(() => labourEntry)
  }

  addJobPart(
    jobId,
    {
      partId = '',
      title = '',
      itemPrice,
      labourPrice,
      cost,
      num = 1,
      includeFittingLabour = true
    } = {}
  ) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    if (!Array.isArray(job.services)) job.services = []

    const cataloguePart = partId ? this.getPart(partId) : null
    const resolvedTitle =
      (title || '').trim() ||
      (cataloguePart ? cataloguePart.title : '') ||
      'Replacement Part'
    const resolvedItemPrice =
      itemPrice !== undefined && itemPrice !== ''
        ? Number(itemPrice)
        : cataloguePart
          ? Number(cataloguePart.itemPrice ?? cataloguePart.price ?? 0)
          : 0
    const resolvedLabourPrice = includeFittingLabour
      ? labourPrice !== undefined && labourPrice !== ''
        ? Number(labourPrice)
        : cataloguePart
          ? Number(cataloguePart.labourPrice ?? 0)
          : 0
      : 0
    const qty = Number(num) > 0 ? Number(num) : 1
    const resolvedPartId = cataloguePart ? cataloguePart.id : partId
    const privateCost = Number(cost)
    const hasPrivateCost =
      this.isWorkshopStaffRole() &&
      cost !== undefined &&
      cost !== '' &&
      Number.isFinite(privateCost) &&
      privateCost >= 0

    if (
      resolvedPartId &&
      !(title || '').trim() &&
      itemPrice === undefined &&
      labourPrice === undefined
    ) {
      const existing = job.services.find(
        (s) => s && s.type !== 'labour' && s.partId === resolvedPartId
      )
      if (existing) {
        existing.num = (Number(existing.num) > 0 ? Number(existing.num) : 1) + qty
        return this.saveHabit(job).then(() => existing)
      }
    }

    const resolvedDescription =
      (cataloguePart && (cataloguePart.jobDescription || cataloguePart.content)) || ''
    const partEntry = {
      id: 'prt_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
      type: 'part',
      partId: resolvedPartId,
      title: resolvedTitle,
      ...(resolvedDescription ? { description: resolvedDescription } : {}),
      itemPrice: resolvedItemPrice,
      labourPrice: resolvedLabourPrice,
      ...(hasPrivateCost ? { cost: privateCost } : {}),
      ...(cataloguePart?.lastOrder ? { lastOrder: cataloguePart.lastOrder } : {}),
      ...(cataloguePart?.orderedBy ? { orderedBy: cataloguePart.orderedBy } : {}),
      ...(cataloguePart?.internalNotes ? { internalNotes: cataloguePart.internalNotes } : {}),
      price: resolvedItemPrice + resolvedLabourPrice,
      num: qty
    }

    job.services.push(partEntry)
    return this.saveHabit(job).then(() => partEntry)
  }

  decrementJobPart(jobId, partId, step = 1) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job) || !partId) return Promise.resolve(null)
    if (!Array.isArray(job.services)) return Promise.resolve(null)

    let idx = -1
    for (let i = job.services.length - 1; i >= 0; i -= 1) {
      const s = job.services[i]
      if (s && s.type !== 'labour' && s.partId === partId) {
        idx = i
        break
      }
    }
    if (idx < 0) return Promise.resolve(null)

    const entry = job.services[idx]
    const currentQty = Number(entry.num) > 0 ? Number(entry.num) : 1
    const dec = Number(step) > 0 ? Number(step) : 1
    if (currentQty > dec) {
      entry.num = currentQty - dec
    } else {
      job.services.splice(idx, 1)
    }
    return this.saveHabit(job).then(() => job)
  }

  // --- AWAITING PARTS (parts the workshop is waiting on, separate from billable services) ---

  _normalizeAwaitingPartEntry(entry = {}) {
    if (!entry || typeof entry !== 'object') return null
    const title = String(entry.title || '').trim()
    if (!title) return null
    const partId = String(entry.partId || '').trim()
    const rawNum = Number(entry.num)
    const num = Number.isFinite(rawNum) && rawNum > 0 ? Math.min(999, Math.floor(rawNum)) : 1
    const status = normalizeAwaitingPartStatus(entry.status)
    const addedAt = Number(entry.addedAt) > 0 ? Number(entry.addedAt) : Date.now()
    return {
      ...(partId ? { partId } : {}),
      title,
      num,
      status,
      addedAt
    }
  }

  getJobAwaitingParts(jobOrId) {
    const job =
      typeof jobOrId === 'string'
        ? (this.state.jobs || []).find((h) => h.id === jobOrId)
        : jobOrId
    if (!job) return []
    return getAwaitingPartEntries(derivePartStates(job))
  }

  _partEventActor() {
    return String(
      this.state?.profile?.displayName ||
        this.state?.profile?.shopName ||
        this.state?.role ||
        'Workshop'
    )
  }

  _syncJobStatusWithAwaitingParts(job) {
    const parts = derivePartStates(job).filter((state) => state.status !== 'arrived')
    let desired
    if (parts.length === 0) {
      desired = getStatus(job) === 'AwaitingParts' ? 'ToDo' : null
    } else {
      const allOrdered = parts.every((state) => state.status === 'ordered')
      desired = allOrdered ? 'AwaitingParts' : 'ToDo'
    }
    if (desired && desired !== getStatus(job)) {
      this._setJobStatusFromAwaitingParts(job, desired)
    }
  }

  _returnJobFromAwaitingParts(job) {
    if (getStatus(job) !== 'AwaitingParts') return
    const prevStatus = STATUSES.reduce((best, st) => {
      if (st === 'AwaitingParts') return best
      const h = job[st]
      if (h && (!best || String(h) >= String(job[best]))) return st
      return best
    }, null)
    const returnStatus =
      prevStatus && STATUSES.includes(prevStatus) && prevStatus !== 'AwaitingParts'
        ? prevStatus
        : 'Booked'
    const currentMaxHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && job[st] >= maxH) return job[st]
      return maxH
    }, '')
    let nextHash = hashNow()
    if (currentMaxHash && nextHash <= currentMaxHash) {
      nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
    }
    job[returnStatus] = nextHash
    job.status = returnStatus
    job.updatedAt = Math.max(Date.now(), Number(job.updatedAt || 0) + 1)
    const statusLabel =
      {
        Booked: 'Booked',
        ToDo: 'To-Do',
        AwaitingCustomer: 'Awaiting Customer',
        AwaitingParts: 'Awaiting Parts',
        Ready: 'Ready',
        Collected: 'Collected',
        filed: 'Filed'
      }[returnStatus] || returnStatus
    this.postConversationMessage(
      job,
      `All awaited parts have arrived. Job moved back to ${statusLabel}.`,
      { senderName: 'Workshop' }
    )
  }

  _setJobStatusFromAwaitingParts(job, status) {
    const currentMaxHash = STATUSES.reduce((maxH, st) => {
      if (job[st] && job[st] >= maxH) return job[st]
      return maxH
    }, '')
    let nextHash = hashNow()
    if (currentMaxHash && nextHash <= currentMaxHash) {
      nextHash = (parseInt(currentMaxHash, 36) + 1).toString(36)
    }
    job[status] = nextHash
    job.status = status
    job.updatedAt = Math.max(Date.now(), Number(job.updatedAt || 0) + 1)
  }

  addJobAwaitingPart(jobId, part = {}) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    const entry = this._normalizeAwaitingPartEntry(part)
    if (!entry) return Promise.resolve(null)
    const states = syncJobPartStates(job)
    const normalizedTitle = entry.title.toLowerCase()
    const existing = states.find(
      (state) =>
        (state.partId && entry.partId && state.partId === entry.partId) ||
        String(state.title || '').trim().toLowerCase() === normalizedTitle
    )
    const actor = this._partEventActor()
    if (existing) {
      const qty = Math.min(999, existing.qty + entry.num)
      if (existing.status === 'arrived') {
        appendPartEvent(job, {
          type: 'request',
          key: existing.key,
          partId: existing.partId || entry.partId,
          title: existing.title || entry.title,
          qty,
          by: actor
        })
      } else {
        const type = existing.status === 'ordered' ? 'order' : 'request'
        const amends =
          existing.status === 'ordered'
            ? existing.openOrderId || existing.openRequestId
            : existing.openRequestId || existing.openOrderId
        appendPartEvent(job, {
          type,
          key: existing.key,
          partId: existing.partId || entry.partId,
          title: existing.title || entry.title,
          qty,
          by: actor,
          amends: amends || undefined
        })
      }
    } else {
      appendPartEvent(job, {
        type: entry.status === 'ordered' ? 'order' : 'request',
        key: getPartEventKey(entry),
        partId: entry.partId,
        title: entry.title,
        qty: entry.num,
        by: actor
      })
    }
    return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
  }

  removeJobAwaitingPart(jobId, partKey) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    const key = String(partKey || '').trim()
    if (!key) return Promise.resolve(this.getJobAwaitingParts(job))
    const states = syncJobPartStates(job)
    const entry = states.find((state) => state.key === key)
    if (!entry) return Promise.resolve(this.getJobAwaitingParts(job))
    appendPartEvent(job, {
      type: 'remove',
      key: entry.key,
      partId: entry.partId,
      title: entry.title,
      qty: entry.qty,
      by: this._partEventActor()
    })
    return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
  }

  setJobAwaitingPartStatus(jobId, partKey, status) {
    const job = (this.state.jobs || []).find((h) => h.id === jobId)
    if (!job || this.isJobWorkLocked(job)) return Promise.resolve(null)
    const nextStatus = normalizeAwaitingPartStatus(status)
    const states = syncJobPartStates(job)
    const entry = states.find((state) => state.key === String(partKey || '').trim())
    if (!entry) return Promise.resolve(this.getJobAwaitingParts(job))
    if (nextStatus === entry.status) return Promise.resolve(this.getJobAwaitingParts(job))

    if (nextStatus === 'arrived') {
      if (!Array.isArray(job.services)) job.services = []
      const normalizedTitle = entry.title.toLowerCase()
      const hasService = job.services.some(
        (s) =>
          s &&
          s.type !== 'labour' &&
          ((entry.partId && s.partId === entry.partId) ||
            String(s.title || '').trim().toLowerCase() === normalizedTitle)
      )
      if (!hasService) {
        const cataloguePart = entry.partId ? this.getPart(entry.partId) : null
        const itemPrice = Number(cataloguePart?.itemPrice) || 0
        const labourPrice = Number(cataloguePart?.labourPrice) || 0
        const unitPrice =
          Number(cataloguePart?.price) > 0
            ? Number(cataloguePart.price)
            : itemPrice + labourPrice
        job.services.push({
          id: 'prt_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6),
          type: 'part',
          ...(entry.partId ? { partId: entry.partId } : {}),
          title: entry.title,
          itemPrice,
          labourPrice,
          price: unitPrice,
          num: entry.qty
        })
      }

      appendPartEvent(job, {
        type: 'arrival',
        key: entry.key,
        partId: entry.partId,
        title: entry.title,
        qty: entry.qty,
        by: this._partEventActor()
      })
      this.postConversationMessage(
        job,
        `Arrived: ${entry.title}${entry.qty > 1 ? ` \u00d7${entry.qty}` : ''}.`,
        { senderName: 'Workshop' }
      )

      if (
        derivePartStates(job).every((state) => state.status === 'arrived') &&
        getStatus(job) === 'AwaitingParts'
      ) {
        this._returnJobFromAwaitingParts(job)
      }

      return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
    }

    const type = nextStatus === 'ordered' ? 'order' : 'request'
    const amends =
      nextStatus === 'ordered'
        ? entry.openOrderId || entry.openRequestId
        : entry.openRequestId || entry.openOrderId
    appendPartEvent(job, {
      type,
      key: entry.key,
      partId: entry.partId,
      title: entry.title,
      qty: entry.qty,
      by: this._partEventActor(),
      amends: amends || undefined
    })
    this._syncJobStatusWithAwaitingParts(job)
    return this.saveJob(job).then(() => this.getJobAwaitingParts(job))
  }
}
