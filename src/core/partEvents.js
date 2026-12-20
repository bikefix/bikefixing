import { normalizeAwaitingPartStatus } from './awaitingParts.js'

export const PART_EVENT_TYPES = ['request', 'order', 'arrival', 'remove']

function normalizeTitle(title) {
  return String(title || '').trim().toLowerCase()
}

export function createPartEventId() {
  return 'peve_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8)
}

export function getPartEventKey({ partId = '', title = '' } = {}) {
  if (partId) return `id:${String(partId)}`
  return `title:${normalizeTitle(title)}`
}

export function findPartEventKey(events, { partId = '', title = '' } = {}) {
  const normalizedTitle = normalizeTitle(title)
  const titleMatch = events.find(
    (event) =>
      event.key.startsWith('title:') &&
      normalizeTitle(event.title) === normalizedTitle &&
      event.type !== 'remove'
  )
  if (titleMatch) return titleMatch.key
  if (partId) return `id:${String(partId)}`
  return `title:${normalizedTitle}`
}

export function normalizePartEvent(raw) {
  if (!raw || typeof raw !== 'object') return null
  const type = PART_EVENT_TYPES.includes(raw.type) ? raw.type : null
  if (!type) return null
  const title = String(raw.title || '').trim()
  const partId = String(raw.partId || '').trim()
  const key = String(raw.key || getPartEventKey({ partId, title }))
  if (!key) return null
  const rawQty = Number(type === 'remove' ? 1 : raw.qty)
  const qty = Number.isFinite(rawQty) && rawQty > 0 ? Math.min(999, Math.floor(rawQty)) : 1
  const at =
    Number(raw.at) > 0
      ? Number(raw.at)
      : Number(raw.timestamp) > 0
        ? Number(raw.timestamp)
        : Date.now()
  const event = {
    id: String(raw.id || createPartEventId()),
    type,
    key,
    qty,
    at,
    by: String(raw.by || ''),
    title,
    ...(partId ? { partId } : {})
  }
  if (raw.amends) event.amends = String(raw.amends)
  return event
}

export function normalizePartEvents(list) {
  if (!Array.isArray(list)) return []
  const byId = new Map()
  list.forEach((raw) => {
    const event = normalizePartEvent(raw)
    if (event) byId.set(event.id, event)
  })
  return Array.from(byId.values())
}

function sortPartEvents(events) {
  return events.slice().sort((a, b) => a.at - b.at || a.id.localeCompare(b.id))
}

export function seedPartEventsFromAwaitingParts(awaitingParts, fallbackAt = 0, by = '') {
  if (!Array.isArray(awaitingParts)) return []
  return awaitingParts
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null
      const title = String(entry.title || '').trim()
      if (!title) return null
      const status = normalizeAwaitingPartStatus(entry.status)
      const type = status === 'ordered' ? 'order' : status === 'arrived' ? 'arrival' : 'request'
      const qty = Number(entry.num) > 0 ? Math.min(999, Math.floor(Number(entry.num))) : 1
      return normalizePartEvent({
        type,
        key: getPartEventKey(entry),
        partId: entry.partId,
        title,
        qty,
        at: Number(entry.addedAt) > 0 ? Number(entry.addedAt) : Number(fallbackAt) > 0 ? Number(fallbackAt) : Date.now(),
        by: entry.orderedBy || entry.requestedBy || by || ''
      })
    })
    .filter(Boolean)
}

export function createPartEventsFromAwaiting(awaitingParts, by = '') {
  return seedPartEventsFromAwaitingParts(awaitingParts, Date.now(), by)
}

export function ensurePartEvents(job) {
  if (!job) return []
  if (!Array.isArray(job.partEvents)) {
    job.partEvents = seedPartEventsFromAwaitingParts(job.awaitingParts, job.updatedAt)
  } else if (job.partEvents.length === 0 && Array.isArray(job.awaitingParts) && job.awaitingParts.length > 0) {
    job.partEvents = seedPartEventsFromAwaitingParts(job.awaitingParts, job.updatedAt)
  } else {
    job.partEvents = normalizePartEvents(job.partEvents)
  }
  return job.partEvents
}

function getPartEventsForJob(job) {
  if (!job) return []
  if (Array.isArray(job.partEvents)) return ensurePartEvents(job)
  return seedPartEventsFromAwaitingParts(job.awaitingParts, job.updatedAt)
}

function applyAmendment(state, event, byId) {
  const target = byId.get(event.amends)
  if (!target) return
  if (event.type === 'order' && (target.type === 'request' || target.type === 'order')) {
    state.qty = event.qty
    state.openOrderId = target.id
    state.openRequestId = target.type === 'request' ? '' : state.openRequestId
    state.orderedBy = event.by
    state.orderedAt = event.at
    if (event.partId) state.partId = event.partId
    if (event.title) state.title = event.title
    state.status = state.arrivedQty >= state.qty ? 'arrived' : 'ordered'
    return
  }
  if (event.type === 'request' && (target.type === 'request' || target.type === 'order')) {
    state.qty = event.qty
    state.openRequestId = target.id
    state.openOrderId = target.type === 'order' ? '' : state.openOrderId
    state.requestedBy = event.by
    state.requestedAt = event.at
    if (event.partId) state.partId = event.partId
    if (event.title) state.title = event.title
    state.status = state.arrivedQty >= state.qty ? 'arrived' : 'needs_order'
    return
  }
  if (event.type === 'arrival' && target.type === 'arrival') {
    state.arrivedQty = event.qty
    state.arrivedBy = event.by
    state.arrivedAt = event.at
    const activeQty = Math.max(state.qty, state.arrivedQty)
    state.status =
      state.arrivedQty >= activeQty
        ? 'arrived'
        : state.openOrderId
          ? 'ordered'
          : 'needs_order'
  }
}

export function derivePartStates(job) {
  const events = sortPartEvents(getPartEventsForJob(job))
  const byId = new Map(events.map((event) => [event.id, event]))
  const states = new Map()

  events.forEach((event) => {
    let state = states.get(event.key)
    if (!state) {
      state = {
        key: event.key,
        partId: event.partId || '',
        title: event.title || '',
        qty: 0,
        arrivedQty: 0,
        status: 'needs_order',
        requestedBy: '',
        requestedAt: 0,
        orderedBy: '',
        orderedAt: 0,
        arrivedBy: '',
        arrivedAt: 0,
        openRequestId: '',
        openOrderId: '',
        removed: false
      }
      states.set(event.key, state)
    }
    if (state.removed) return

    if (event.type === 'remove') {
      state.removed = true
      return
    }

    if (event.type === 'request') {
      if (event.amends) {
        applyAmendment(state, event, byId)
        return
      }
      if (state.arrivedQty > 0) {
        state.arrivedQty = 0
        state.arrivedBy = ''
        state.arrivedAt = 0
        state.openOrderId = ''
        state.openRequestId = event.id
        state.qty = event.qty
        state.requestedBy = event.by
        state.requestedAt = event.at
        if (event.partId) state.partId = event.partId
        if (event.title) state.title = event.title
        state.status = 'needs_order'
        return
      }
      if (state.openRequestId || state.openOrderId) return
      state.openRequestId = event.id
      state.qty = event.qty
      state.requestedBy = event.by
      state.requestedAt = event.at
      if (event.partId) state.partId = event.partId
      if (event.title) state.title = event.title
      state.status = 'needs_order'
      return
    }

    if (event.type === 'order') {
      if (event.amends) {
        applyAmendment(state, event, byId)
        return
      }
      if (state.arrivedQty > 0) {
        state.arrivedQty = 0
        state.arrivedBy = ''
        state.arrivedAt = 0
        state.openOrderId = event.id
        state.qty = event.qty
        state.orderedBy = event.by
        state.orderedAt = event.at
        if (event.partId) state.partId = event.partId
        if (event.title) state.title = event.title
        state.status = 'ordered'
        return
      }
      if (state.openOrderId) return
      if (state.openRequestId) state.openRequestId = ''
      state.openOrderId = event.id
      state.qty = event.qty
      state.orderedBy = event.by
      state.orderedAt = event.at
      if (event.partId) state.partId = event.partId
      if (event.title) state.title = event.title
      state.status = 'ordered'
      return
    }

    if (event.type === 'arrival') {
      if (event.amends) {
        applyAmendment(state, event, byId)
        return
      }
      state.arrivedQty += event.qty
      state.arrivedBy = event.by
      state.arrivedAt = event.at
      if (event.partId) state.partId = event.partId
      if (event.title) state.title = event.title
      const activeQty = Math.max(state.qty, state.arrivedQty)
      if (state.arrivedQty >= activeQty) {
        state.status = 'arrived'
        state.openRequestId = ''
        state.openOrderId = ''
      } else {
        state.status = state.openOrderId ? 'ordered' : 'needs_order'
      }
    }
  })

  return Array.from(states.values()).filter((state) => !state.removed)
}

function toStoredEntry(state) {
  return {
    ...(state.partId ? { partId: state.partId } : {}),
    title: state.title,
    num: state.qty,
    status: state.status
  }
}

export function getAwaitingPartEntries(states) {
  return (Array.isArray(states) ? states : derivePartStates({}))
    .filter((state) => state.status !== 'arrived')
    .map(toStoredEntry)
}

export function getPartStateEntries(job) {
  return derivePartStates(job).map((state) => ({
    ...toStoredEntry(state),
    key: state.key,
    requestedBy: state.requestedBy,
    requestedAt: state.requestedAt,
    orderedBy: state.orderedBy,
    orderedAt: state.orderedAt,
    arrivedBy: state.arrivedBy,
    arrivedAt: state.arrivedAt,
    openRequestId: state.openRequestId,
    openOrderId: state.openOrderId
  }))
}

export function deriveAwaitingPartsForJob(job) {
  return getPartStateEntries(job).filter((state) => state.status !== 'arrived')
}

export function syncJobPartStates(job) {
  if (!job) return []
  ensurePartEvents(job)
  const states = derivePartStates(job)
  const entries = getAwaitingPartEntries(states)
  if (entries.length > 0) job.awaitingParts = entries
  else delete job.awaitingParts
  return states
}

export function appendPartEvent(job, event = {}) {
  const events = ensurePartEvents(job)
  const normalized = normalizePartEvent({ ...event, at: Date.now() })
  if (!normalized) return null
  events.push(normalized)
  syncJobPartStates(job)
  return normalized
}

export function mergePartEventLists(primaryJob, secondaryJob) {
  const byId = new Map()
  ;[primaryJob, secondaryJob].forEach((job) => {
    if (!job) return
    getPartEventsForJob(job).forEach((event) => {
      if (!byId.has(event.id)) byId.set(event.id, event)
    })
  })
  return sortPartEvents(Array.from(byId.values()))
}