const NEW_JOB_DRAFT_HASH_PREFIX = '#draft?'

const AWAITING_STATUS_CODES = { needs_order: 'n', ordered: 'o', arrived: 'a' }
const AWAITING_STATUS_BY_CODE = { n: 'needs_order', o: 'ordered', a: 'arrived' }

function validAwaitingStatus(value) {
  return Object.prototype.hasOwnProperty.call(AWAITING_STATUS_CODES, value) ? value : ''
}

/**
 * Serializes in-progress New Job form values into a URL fragment (`#draft?...`).
 * Keeping draft state behind `#` ensures it stays strictly local to the browser
 * and is never sent in HTTP requests to servers.
 */
export function serializeNewJobDraftToHash(draft = {}) {
  if (!draft || typeof draft !== 'object') return ''
  const params = new URLSearchParams()
  const add = (key, val) => {
    const str = String(val ?? '')
    if (str.trim()) params.set(key, str)
  }
  add('customerId', draft.customerId)
  add('bikeId', draft.bikeId)
  add('make', draft.make)
  add('model', draft.model)
  add('name', draft.name)
  add('phone', draft.phone)
  add('email', draft.email)
  add('color', draft.color)
  add('due', draft.due)
  add('status', draft.status)
  add('dropoff', draft.dropoff)
  add('notes', draft.notes)
  add('shop', draft.shop)
  if (Array.isArray(draft.parts) && draft.parts.length > 0) {
    draft.parts.forEach((p) => {
      if (!p) return
      if (p.type === 'other') {
        const title = String(p.title || '').trim()
        if (!title) return
        const awaitingStatus = validAwaitingStatus(p.awaitingStatus)
        params.append(
          'other',
          JSON.stringify({
            title,
            itemPrice: Math.max(0, Number(p.itemPrice) || 0),
            labourPrice: Math.max(0, Number(p.labourPrice) || 0),
            num: Math.max(1, parseInt(p.num ?? p.qty ?? 1, 10) || 1),
            ...(awaitingStatus ? { awaitingStatus } : {})
          })
        )
        return
      }
      const id = String(p.partId || p.id || '').trim()
      if (!id) return
      const qty = Math.max(1, parseInt(p.num ?? p.qty ?? 1, 10) || 1)
      const awaitingStatus = validAwaitingStatus(p.awaitingStatus)
      params.append(
        'part',
        awaitingStatus
          ? `${id}:${qty}:${AWAITING_STATUS_CODES[awaitingStatus]}`
          : qty > 1
            ? `${id}:${qty}`
            : id
      )
    })
  }
  if (Array.isArray(draft.triage) && draft.triage.length > 0) {
    const encodedTriage = draft.triage.map((t) => String(t || '').trim()).filter(Boolean)
    if (encodedTriage.length > 0) {
      params.set('triage', encodedTriage.join(','))
    }
  }
  const qs = params.toString()
  return qs ? `${NEW_JOB_DRAFT_HASH_PREFIX}${qs}` : ''
}

/**
 * Parses a `#draft?...` URL fragment back into a New Job draft object.
 */
export function parseNewJobDraftFromHash(rawHash = '') {
  const hashStr =
    typeof rawHash === 'string' && rawHash !== ''
      ? rawHash
      : typeof window !== 'undefined' && window.location
        ? String(window.location.hash || '')
        : ''
  if (!hashStr.startsWith(NEW_JOB_DRAFT_HASH_PREFIX)) return null
  const rawQuery = hashStr.slice(NEW_JOB_DRAFT_HASH_PREFIX.length)
  if (!rawQuery) return null
  try {
    const params = new URLSearchParams(rawQuery)
    const draft = {}
    const read = (key) => {
      if (!params.has(key)) return
      const val = params.get(key)
      if (val !== null) draft[key] = val
    }
    read('customerId')
    read('bikeId')
    read('make')
    read('model')
    read('name')
    read('phone')
    read('email')
    read('color')
    read('due')
    read('status')
    read('dropoff')
    read('notes')
    read('shop')

    const parsePartToken = (token) => {
      const clean = String(token || '').trim()
      if (!clean) return null
      const segments = clean.split(':')
      const lastSeg = segments[segments.length - 1]
      const prevSeg = segments[segments.length - 2]
      if (
        segments.length >= 3 &&
        Object.prototype.hasOwnProperty.call(AWAITING_STATUS_BY_CODE, lastSeg) &&
        /^\d+$/.test(prevSeg || '')
      ) {
        return {
          partId: segments.slice(0, -2).join(':'),
          num: Math.max(1, parseInt(prevSeg, 10) || 1),
          awaitingStatus: AWAITING_STATUS_BY_CODE[lastSeg]
        }
      }
      const lastColon = clean.lastIndexOf(':')
      if (lastColon > 0) {
        const maybeQty = clean.slice(lastColon + 1)
        if (/^\d+$/.test(maybeQty)) {
          return {
            partId: clean.slice(0, lastColon),
            num: Math.max(1, parseInt(maybeQty, 10) || 1)
          }
        }
      }
      return { partId: clean, num: 1 }
    }

    const partTokens = params.getAll('part')
    if (partTokens.length === 0 && params.get('parts')) {
      partTokens.push(...params.get('parts').split(','))
    }
    const parsedParts = partTokens.map(parsePartToken).filter((p) => p && p.partId)
    const parsedOtherParts = params
      .getAll('other')
      .map((value) => {
        try {
          const item = JSON.parse(value)
          const title = String(item?.title || '').trim()
          if (!title) return null
          const awaitingStatus = validAwaitingStatus(item.awaitingStatus)
          return {
            type: 'other',
            title,
            itemPrice: Math.max(0, Number(item.itemPrice) || 0),
            labourPrice: Math.max(0, Number(item.labourPrice) || 0),
            num: Math.max(1, parseInt(item.num ?? 1, 10) || 1),
            ...(awaitingStatus ? { awaitingStatus } : {})
          }
        } catch {
          return null
        }
      })
      .filter(Boolean)
    parsedParts.push(...parsedOtherParts)
    if (parsedParts.length > 0) {
      draft.parts = parsedParts
    }

    const rawTriage = params.get('triage')
    if (rawTriage) {
      const parsedTriage = rawTriage
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
      if (parsedTriage.length > 0) {
        draft.triage = parsedTriage
      }
    }
    return Object.keys(draft).length > 0 ? draft : null
  } catch {
    return null
  }
}

/**
 * Updates the current page URL's `#draft?...` fragment in-place using the URL API
 * and `history.replaceState` (without triggering navigation or sending data to any server).
 * Preserves unrelated `#sync?` / `#share?` fragments untouched.
 */
export function writeNewJobDraftToUrlHash(draft = null) {
  if (
    typeof window === 'undefined' ||
    !window.location ||
    !window.history ||
    typeof window.history.replaceState !== 'function'
  ) {
    return ''
  }
  const curHash = String(window.location.hash || '')
  if (curHash && !curHash.startsWith(NEW_JOB_DRAFT_HASH_PREFIX) && curHash !== '#draft') {
    return curHash
  }
  const nextHash = draft ? serializeNewJobDraftToHash(draft) : ''
  try {
    const url = new URL(window.location.href)
    if (url.hash === nextHash) return nextHash
    url.hash = nextHash
    window.history.replaceState(window.history.state, '', url.toString())
    return nextHash
  } catch {
    return ''
  }
}
