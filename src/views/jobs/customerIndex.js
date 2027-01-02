import localFirst from '../../localFirst.js'
import { getCustomerDisplayName, getCustomerSortKey } from '../../customerPicker.js'

export const DEFAULT_VISIBLE_CUSTOMERS_LIMIT = 40

const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i
const PHONE_QUERY_RE = /^[\d\s\-().+]+$/

function appendBikeToHaystack(b) {
  if (!b) return ''
  let out = ''
  if (b.name) out += b.name + ' '
  if (b.displayName) out += b.displayName + ' '
  if (b.make) out += b.make + ' '
  if (b.model) out += b.model + ' '
  if (b.year) out += b.year + ' '
  if (b.bikeType) out += b.bikeType + ' '
  if (b.frameNumber) out += b.frameNumber + ' '
  if (b.notes) out += b.notes + ' '
  if (b.color && !HEX_COLOR_RE.test(String(b.color).trim())) out += b.color + ' '
  if (b.color2 && !HEX_COLOR_RE.test(String(b.color2).trim())) out += b.color2 + ' '
  return out
}

export function formatBikeShortLabel(b) {
  if (!b) return ''
  const makeModel = `${b.make || ''} ${b.model || ''}`.trim()
  return makeModel || String(b.displayName || b.name || b.bikeType || '').trim()
}

function normalizePhone(phone) {
  return localFirst._normalizeCustomerPhone(phone)
}

function normalizeEmail(email) {
  return String(email || '')
    .trim()
    .toLowerCase()
}

function normalizeName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function appendToMapArray(map, key, item) {
  if (!key) return
  let arr = map.get(key)
  if (!arr) {
    arr = []
    map.set(key, arr)
  }
  arr.push(item)
}

/**
 * Builds an O(C + B + J) lookup and search index for customers, their linked bikes,
 * and their linked jobs. Matches `localFirst._entityMatchesCustomer()` semantics
 * without quadratic scans per customer or per search keystroke.
 */
export function buildCustomerIndex(
  customers = [],
  bikes = localFirst.state?.bikes || [],
  jobs = localFirst.state?.jobs || []
) {
  const safeCustomers = Array.isArray(customers) ? customers : []
  const safeBikes = Array.isArray(bikes) ? bikes : []
  const safeJobs = Array.isArray(jobs) ? jobs : []

  const byId = new Map()
  const byPhone = new Map()
  const byEmail = new Map()
  const byName = new Map()
  const custNormById = new Map()
  const bikesByCustomerId = new Map()
  const jobsByCustomerId = new Map()

  for (let i = 0; i < safeCustomers.length; i++) {
    const c = safeCustomers[i]
    if (!c || !c.id) continue
    byId.set(c.id, c)
    bikesByCustomerId.set(c.id, [])
    jobsByCustomerId.set(c.id, [])
    const cPhone = normalizePhone(c.phone)
    const cEmail = normalizeEmail(c.email)
    const cName = normalizeName(c.name)
    custNormById.set(c.id, { phone: cPhone, email: cEmail, name: cName })
    if (cPhone.length >= 5) appendToMapArray(byPhone, cPhone, c)
    if (cEmail) appendToMapArray(byEmail, cEmail, c)
    if (cName) appendToMapArray(byName, cName, c)
  }

  const indexEntities = (entities, targetMap) => {
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i]
      if (!entity) continue
      if (entity.customerId) {
        const bucket = targetMap.get(entity.customerId)
        if (bucket) bucket.push(entity)
        continue
      }

      const ePhone = normalizePhone(entity.phone || entity.customer?.phone)
      const eEmail = normalizeEmail(entity.email || entity.customer?.email)
      const eName = normalizeName(entity.customer?.name)
      let matchedIds = null

      const addMatch = (cust) => {
        if (!cust || !cust.id) return
        if (!matchedIds) {
          matchedIds = new Set([cust.id])
          targetMap.get(cust.id)?.push(entity)
        } else if (!matchedIds.has(cust.id)) {
          matchedIds.add(cust.id)
          targetMap.get(cust.id)?.push(entity)
        }
      }

      if (ePhone.length >= 5) {
        const phoneMatches = byPhone.get(ePhone)
        if (phoneMatches) {
          for (let j = 0; j < phoneMatches.length; j++) addMatch(phoneMatches[j])
        }
      }
      if (eEmail) {
        const emailMatches = byEmail.get(eEmail)
        if (emailMatches) {
          for (let j = 0; j < emailMatches.length; j++) addMatch(emailMatches[j])
        }
      }
      if (eName) {
        const nameMatches = byName.get(eName)
        if (nameMatches) {
          for (let j = 0; j < nameMatches.length; j++) {
            const c = nameMatches[j]
            const cNorm = custNormById.get(c.id)
            if (ePhone && cNorm.phone && ePhone !== cNorm.phone) continue
            if (eEmail && cNorm.email && eEmail !== cNorm.email) continue
            addMatch(c)
          }
        }
      }
    }
  }

  indexEntities(safeBikes, bikesByCustomerId)
  indexEntities(safeJobs, jobsByCustomerId)

  const byUpdatedDesc = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  for (const list of bikesByCustomerId.values()) {
    if (list.length > 1) list.sort(byUpdatedDesc)
  }
  for (const list of jobsByCustomerId.values()) {
    if (list.length > 1) list.sort(byUpdatedDesc)
  }

  const searchEntries = new Array(safeCustomers.length)
  const entryByCustomerId = new Map()
  let entryCount = 0

  for (let i = 0; i < safeCustomers.length; i++) {
    const c = safeCustomers[i]
    if (!c) continue
    const cBikes = bikesByCustomerId.get(c.id) || []
    const cJobs = jobsByCustomerId.get(c.id) || []
    const phoneCompact = custNormById.get(c.id)?.phone ?? normalizePhone(c.phone)
    const landlineCompact = normalizePhone(c.landline)
    let haystack = ''
    if (c.name) haystack += c.name + ' '
    if (c.phone) haystack += c.phone + ' '
    if (phoneCompact) haystack += phoneCompact + ' '
    if (c.landline) haystack += c.landline + ' '
    if (landlineCompact) haystack += landlineCompact + ' '
    if (c.email) haystack += c.email + ' '
    if (c.externalId) haystack += c.externalId + ' '
    if (c.addressLine1) haystack += c.addressLine1 + ' '
    if (c.addressLine2) haystack += c.addressLine2 + ' '
    if (c.town) haystack += c.town + ' '
    if (c.postcode) haystack += c.postcode + ' '
    if (c.notes) haystack += c.notes + ' '
    const indexedBikeIds = cBikes.length > 0 ? new Set() : null
    for (let j = 0; j < cBikes.length; j++) {
      const b = cBikes[j]
      if (b?.id && indexedBikeIds) indexedBikeIds.add(b.id)
      haystack += appendBikeToHaystack(b)
    }
    for (let j = 0; j < cJobs.length; j++) {
      const job = cJobs[j]
      const tb = job?.theBike
      if (tb && (!tb.id || !indexedBikeIds || !indexedBikeIds.has(tb.id))) {
        haystack += appendBikeToHaystack(tb)
      }
    }
    const entry = {
      customer: c,
      displayName: getCustomerDisplayName(c),
      sortKey: getCustomerSortKey(c),
      phoneCompact,
      landlineCompact,
      haystack: haystack.toLowerCase()
    }
    searchEntries[entryCount++] = entry
    if (c.id) entryByCustomerId.set(c.id, entry)
  }
  searchEntries.length = entryCount
  searchEntries.sort((a, b) => {
    if (a.sortKey < b.sortKey) return -1
    if (a.sortKey > b.sortKey) return 1
    const aId = String(a.customer?.id || '')
    const bId = String(b.customer?.id || '')
    return aId < bId ? -1 : aId > bId ? 1 : 0
  })

  return {
    customers: safeCustomers,
    byId,
    bikesByCustomerId,
    jobsByCustomerId,
    searchEntries,
    entryByCustomerId
  }
}

export function filterCustomersList(customers, query = '', customerIndex = null) {
  const safeCustomers = Array.isArray(customers) ? customers : []
  const q = String(query || '').trim().toLowerCase()
  if (!q) return safeCustomers
  const isPurePhoneQuery = PHONE_QUERY_RE.test(q)
  const qCompact = isPurePhoneQuery ? normalizePhone(q) : ''
  const useWholeCompact = isPurePhoneQuery && qCompact.length >= 3
  const tokens = q.split(/\s+/).filter(Boolean)
  const tokenSpecs = tokens.map((tok) => {
    const isPhoneTok = PHONE_QUERY_RE.test(tok)
    const compact = isPhoneTok ? normalizePhone(tok) : ''
    return {
      tok,
      compact: compact.length >= 3 ? compact : ''
    }
  })
  const index = customerIndex || buildCustomerIndex(safeCustomers, localFirst.state?.bikes || [], [])

  const matchesTextAndPhones = (haystack, phoneCompact, landlineCompact) => {
    if (useWholeCompact) {
      if (
        (phoneCompact && phoneCompact.includes(qCompact)) ||
        (landlineCompact && landlineCompact.includes(qCompact))
      ) {
        return true
      }
    }
    if (haystack.includes(q)) return true
    if (tokenSpecs.length <= 1) return false
    for (let t = 0; t < tokenSpecs.length; t++) {
      const spec = tokenSpecs[t]
      const inHaystack = haystack.includes(spec.tok)
      const inPhone =
        spec.compact &&
        ((phoneCompact && phoneCompact.includes(spec.compact)) ||
          (landlineCompact && landlineCompact.includes(spec.compact)))
      if (!inHaystack && !inPhone) return false
    }
    return true
  }

  const matches = []
  const matchesEntry = (entry) =>
    matchesTextAndPhones(entry.haystack, entry.phoneCompact, entry.landlineCompact)

  if (index.customers === safeCustomers) {
    const entries = index.searchEntries
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      if (matchesEntry(entry)) {
        matches.push(entry.customer)
      }
    }
    return matches
  }

  for (let i = 0; i < safeCustomers.length; i++) {
    const c = safeCustomers[i]
    if (!c) continue
    const entry = index.entryByCustomerId.get(c.id)
    if (entry) {
      if (matchesEntry(entry)) {
        matches.push(c)
      }
      continue
    }
    const phoneCompact = normalizePhone(c.phone)
    const landlineCompact = normalizePhone(c.landline)
    const haystack = [
      c.name,
      c.phone,
      phoneCompact,
      c.landline,
      landlineCompact,
      c.email,
      c.addressLine1,
      c.addressLine2,
      c.town,
      c.postcode,
      c.notes
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    if (matchesTextAndPhones(haystack, phoneCompact, landlineCompact)) {
      matches.push(c)
    }
  }
  return matches
}

/**
 * Collects unique bike make suggestions from a list of bikes.
 * Deduplicates case-insensitively (keeping the most frequent casing, preferring
 * uppercase start on ties), excludes blank and "Walk-in" placeholders, and sorts
 * by frequency descending then alphabetically.
 */
export function collectBikeMakeSuggestions(bikes = []) {
  if (!Array.isArray(bikes) || bikes.length === 0) return []
  const byKey = new Map()
  let order = 0

  for (const bike of bikes) {
    const raw = String(bike?.make || '').trim()
    if (!raw) continue
    const key = raw.toLowerCase()
    if (key === 'walk-in') continue

    let entry = byKey.get(key)
    if (!entry) {
      entry = { total: 0, casings: new Map() }
      byKey.set(key, entry)
    }
    entry.total += 1
    let casingInfo = entry.casings.get(raw)
    if (!casingInfo) {
      casingInfo = { count: 0, firstSeen: order++ }
      entry.casings.set(raw, casingInfo)
    }
    casingInfo.count += 1
  }

  const results = []
  for (const entry of byKey.values()) {
    let bestLabel = ''
    let bestInfo = null
    for (const [label, info] of entry.casings.entries()) {
      if (!bestInfo) {
        bestLabel = label
        bestInfo = info
        continue
      }
      if (info.count > bestInfo.count) {
        bestLabel = label
        bestInfo = info
      } else if (info.count === bestInfo.count) {
        const curStartsUpper = label[0] >= 'A' && label[0] <= 'Z'
        const bestStartsUpper = bestLabel[0] >= 'A' && bestLabel[0] <= 'Z'
        if (curStartsUpper && !bestStartsUpper) {
          bestLabel = label
          bestInfo = info
        } else if (curStartsUpper === bestStartsUpper && info.firstSeen < bestInfo.firstSeen) {
          bestLabel = label
          bestInfo = info
        }
      }
    }
    results.push({ label: bestLabel, total: entry.total })
  }

  results.sort(
    (a, b) =>
      b.total - a.total ||
      a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
  )
  return results.map((r) => r.label)
}

/**
 * Filters bike make suggestions by query, ranking prefix matches before
 * substring matches and hiding the dropdown once the exact single match is typed.
 */
export function filterBikeMakeSuggestions(makes = [], query = '', { limit = 12 } = {}) {
  if (!Array.isArray(makes) || makes.length === 0) return []
  const q = String(query || '').trim().toLowerCase()
  if (!q) return makes.slice(0, limit)

  const prefix = []
  const other = []
  for (const make of makes) {
    const lower = String(make || '').toLowerCase()
    if (lower.startsWith(q)) {
      prefix.push(make)
    } else if (lower.includes(q)) {
      other.push(make)
    }
  }
  const combined = [...prefix, ...other]
  if (combined.length === 1 && combined[0].toLowerCase() === q) {
    return []
  }
  return combined.slice(0, limit)
}
