import { STORAGE_KEYS } from './constants.js'

export const STATUSES = [
  'Booked',
  'ToDo',
  'Ready',
  'AwaitingCustomer',
  'AwaitingParts',
  'Collected',
  'filed'
]

export const ROLES = ['shop', 'customer']

export function normalizeRole(rawRole) {
  if (!rawRole || typeof rawRole !== 'string') return null
  const clean = rawRole.trim().toLowerCase()
  if (
    clean === 'shop' ||
    clean === 'workshop' ||
    clean === 'mechanic' ||
    clean === 'receptionist'
  ) {
    return 'shop'
  }
  if (clean === 'customer' || clean === 'rider' || clean === 'cyclist') {
    return 'customer'
  }
  return null
}
export const DEFAULT_SHOP_ID = 'shop_bikefix'
export const DEFAULT_SHOP_NAME = 'bikefix'
export const DEFAULT_SHOP_PUBLIC_KEY =
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZtNQHxbkCKV7ejq7FB97guUDNMI7q48qRnydy6iIs6sjZcJ97IZnbyYPkjKC2x1T38LzIXJk47YMxJ7tZhuwvw=='
export const IN_SHOP_STATUSES = ['Ready', 'AwaitingCustomer', 'AwaitingParts', 'ToDo', 'Booked']
export const SYNC_BUCKETS = ['jobs', 'bikes', 'parts', 'pages']

const GEOHASH_BASE32 = '0123456789bcdefghjkmnpqrstuvwxyz'

/**
 * Extract and normalize an 8-character base32 geohash from either a raw geohash
 * or a URL such as https://geohash.softeng.co/gcpvj0du6q.
 */
export function normalizeGeohash(input, length = 8) {
  if (!input) return ''
  let str = String(input).trim()
  if (!str) return ''

  if (/^https?:\/\//i.test(str) || str.includes('geohash.softeng.co')) {
    try {
      const normalizedUrl = /^https?:\/\//i.test(str) ? str : `https://${str}`
      const u = new URL(normalizedUrl)
      const qHash = u.searchParams.get('geohash') || u.searchParams.get('hash') || ''
      const frag = (u.hash || '').replace(/^#\/?/, '')
      const pathSegs = (u.pathname || '').split('/').filter(Boolean)
      const lastSeg = pathSegs.length > 0 ? pathSegs[pathSegs.length - 1] : ''
      str = qHash || frag || lastSeg || ''
    } catch {
      const m = str.match(/geohash\.softeng\.co\/([0-9b-hjkmnp-z]+)/i)
      str = m ? m[1] : ''
    }
  }

  return str
    .toLowerCase()
    .replace(/[^0-9b-hjkmnp-z]/g, '')
    .slice(0, length)
}

/**
 * Encode latitude/longitude into a base32 geohash of the requested precision (default 8).
 */
export function encodeGeohash(lat, lng, precision = 8) {
  let latMin = -90
  let latMax = 90
  let lngMin = -180
  let lngMax = 180
  let isEven = true
  let bit = 0
  let ch = 0
  let hash = ''

  while (hash.length < precision) {
    if (isEven) {
      const mid = (lngMin + lngMax) / 2
      if (lng >= mid) {
        ch |= 1 << (4 - bit)
        lngMin = mid
      } else {
        lngMax = mid
      }
    } else {
      const mid = (latMin + latMax) / 2
      if (lat >= mid) {
        ch |= 1 << (4 - bit)
        latMin = mid
      } else {
        latMax = mid
      }
    }
    isEven = !isEven
    if (bit < 4) {
      bit++
    } else {
      hash += GEOHASH_BASE32[ch]
      bit = 0
      ch = 0
    }
  }
  return hash
}

/**
 * Decode a base32 geohash into its bounding box and center coordinates.
 */
export function decodeGeohashBounds(geohash) {
  const hash = normalizeGeohash(geohash, 12)
  if (!hash) {
    return { lat: 51.5074, lng: -0.1278, sw: [51.49, -0.15], ne: [51.52, -0.10] }
  }
  let latMin = -90
  let latMax = 90
  let lngMin = -180
  let lngMax = 180
  let isEven = true

  for (let i = 0; i < hash.length; i++) {
    const idx = GEOHASH_BASE32.indexOf(hash[i])
    if (idx === -1) break
    for (let mask = 16; mask >= 1; mask >>= 1) {
      if (isEven) {
        const mid = (lngMin + lngMax) / 2
        if (idx & mask) lngMin = mid
        else lngMax = mid
      } else {
        const mid = (latMin + latMax) / 2
        if (idx & mask) latMin = mid
        else latMax = mid
      }
      isEven = !isEven
    }
  }
  return {
    lat: (latMin + latMax) / 2,
    lng: (lngMin + lngMax) / 2,
    sw: [latMin, lngMin],
    ne: [latMax, lngMax]
  }
}

export function haversineDistanceKm(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180
  const R = 6371
  const dLat = toRad(lat2 - lat1)
  const dLng = toRad(lng2 - lng1)
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) * Math.sin(dLng / 2)
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
  return R * c
}

export function getDistanceBetweenGeohashesKm(gh1, gh2) {
  const a = normalizeGeohash(gh1, 8)
  const b = normalizeGeohash(gh2, 8)
  if (!a || !b) return Infinity
  const p1 = decodeGeohashBounds(a)
  const p2 = decodeGeohashBounds(b)
  return haversineDistanceKm(p1.lat, p1.lng, p2.lat, p2.lng)
}

/** Normalizes a bike shop display name for directory deduplication matching. */
export function normalizeDirectoryShopName(name) {
  return String(name || '')
    .toLowerCase()
    .replace(/\b(ltd|limited|llp|plc|inc)\b/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/**
 * Parses compact line-based directory text in either:
 *   - Legacy format: `<8-char-geohash> <Shop Name>`
 *   - Extended TSV shard format: `<8-char-geohash>\t<Shop Name>[\t<phone>[\t<openingHours>[\t<website>]]]`
 * Returns `[{ name, geohash, ...(phone/openingHours/website when present) }]`.
 */
export function parseDirectoryShopsText(text = '') {
  if (!text || typeof text !== 'string') return []
  const result = []
  const lines = text.split(/\r?\n/)
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    if (line.includes('\t')) {
      const cols = line.split('\t')
      const geohash = normalizeGeohash(cols[0] || '', 8)
      const name = String(cols[1] || '').trim()
      if (!geohash || !name) continue
      const phone = String(cols[2] || '').trim()
      const openingHours = String(cols[3] || '').trim()
      const website = String(cols[4] || '').trim()
      result.push({
        name,
        geohash,
        ...(phone ? { phone } : {}),
        ...(openingHours ? { openingHours } : {}),
        ...(website ? { website } : {})
      })
      continue
    }
    const match = line.match(/^([0-9b-hjkmnp-z]{8})\s+(.+)$/i)
    if (!match) continue
    const geohash = normalizeGeohash(match[1], 8)
    const name = match[2].trim()
    if (geohash && name) {
      result.push({ name, geohash })
    }
  }
  return result
}

/**
 * Returns the given geohash prefix (e.g. 3-char cell) plus its up to 8 surrounding neighbor cells.
 */
export function getGeohashNeighborhood(geohash = '', precision = 3) {
  const clean = normalizeGeohash(geohash, precision)
  if (!clean || clean.length < precision) return []
  const bounds = decodeGeohashBounds(clean)
  if (!bounds || !Array.isArray(bounds.sw) || !Array.isArray(bounds.ne)) return [clean]
  const latStep = Math.max(bounds.ne[0] - bounds.sw[0], 0.0001)
  const lngStep = Math.max(bounds.ne[1] - bounds.sw[1], 0.0001)
  const prefixes = new Set([clean])
  for (const dLat of [-1, 0, 1]) {
    for (const dLng of [-1, 0, 1]) {
      const lat = Math.max(-89.9, Math.min(89.9, bounds.lat + dLat * latStep))
      let lng = bounds.lng + dLng * lngStep
      if (lng > 180) lng -= 360
      if (lng < -180) lng += 360
      const neighbor = encodeGeohash(lat, lng, precision)
      if (neighbor) prefixes.add(neighbor)
    }
  }
  return [...prefixes]
}

/**
 * Filters a directory list (`[{ name, geohash }]` or raw `<geohash> <name>` text) against active Bikefix shops so
 * shops already live on Bikefix (by normalized name within 25 km or within ~50 m)
 * are never duplicated on the map even before removal from the directory file.
 */
export function deduplicateDirectoryShops(directoryShops = [], activeShops = []) {
  const normalizedList =
    typeof directoryShops === 'string' ? parseDirectoryShopsText(directoryShops) : directoryShops
  if (!Array.isArray(normalizedList) || normalizedList.length === 0) return []
  const activeEntries = (Array.isArray(activeShops) ? activeShops : [])
    .filter((s) => s && (s.shopName || s.name || s.geohash))
    .map((s) => ({
      normName: normalizeDirectoryShopName(s.shopName || s.name || ''),
      geohash: normalizeGeohash(s.geohash || '', 8)
    }))

  const seenKeys = new Set()
  const result = []
  for (const raw of normalizedList) {
    if (!raw || typeof raw !== 'object') continue
    const name = String(raw.name || '').trim()
    const geohash = normalizeGeohash(raw.geohash || '', 8)
    if (!name || !geohash) continue
    const normName = normalizeDirectoryShopName(name)
    if (!normName) continue

    const isActiveDuplicate = activeEntries.some((active) => {
      const distKm =
        active.geohash && geohash ? getDistanceBetweenGeohashesKm(active.geohash, geohash) : Infinity
      if (Number.isFinite(distKm) && distKm <= 0.05) return true
      if (active.normName && active.normName === normName) {
        return !active.geohash || !Number.isFinite(distKm) || distKm <= 25
      }
      return false
    })
    if (isActiveDuplicate) continue

    const dedupeKey = `${normName}|${geohash.slice(0, 6)}`
    if (seenKeys.has(dedupeKey)) continue
    seenKeys.add(dedupeKey)
    const phone = String(raw.phone || '').trim()
    const openingHours = String(raw.openingHours || '').trim()
    const website = String(raw.website || '').trim()
    result.push({
      name,
      geohash,
      ...(phone ? { phone } : {}),
      ...(openingHours ? { openingHours } : {}),
      ...(website ? { website } : {})
    })
  }
  return result
}

export const DEFAULT_PARTS_CATALOGUE = [
  {
    id: 'part_inner_tube',
    title: 'Inner Tube (700c / 26" / 16" Brompton)',
    displayName: 'Inner Tube',
    category: 'Tyres & Tubes',
    make: 'Schwalbe',
    model: 'Standard Butyl',
    cost: 3.5,
    itemPrice: 7.5,
    labourPrice: 12.5,
    price: 20,
    jobDescription: 'Supply and fit replacement inner tube'
  },
  {
    id: 'part_marathon_tyre',
    title: 'Schwalbe Marathon Plus Tyre',
    displayName: 'Marathon Plus Tyre',
    category: 'Tyres & Tubes',
    make: 'Schwalbe',
    model: 'Marathon Plus',
    cost: 22,
    itemPrice: 38,
    labourPrice: 15,
    price: 53,
    jobDescription: 'Supply and fit puncture-resistant tyre'
  },
  {
    id: 'part_brake_pads',
    title: 'Brake Pads (Pair)',
    displayName: 'Brake Pads',
    category: 'Brakes',
    make: 'Kool-Stop / Shimano',
    model: 'Rim / Disc Pads',
    cost: 6,
    itemPrice: 14,
    labourPrice: 15,
    price: 29,
    jobDescription: 'Fit new brake pads and align calliper'
  },
  {
    id: 'part_chain_9_11',
    title: 'Chain (8/9/10/11-Speed)',
    displayName: 'Replacement Chain',
    category: 'Drivetrain',
    make: 'KMC / Shimano',
    model: 'X-Series',
    cost: 12,
    itemPrice: 25,
    labourPrice: 15,
    price: 40,
    jobDescription: 'Size and fit new chain with quick-link'
  },
  {
    id: 'part_gear_cable',
    title: 'Stainless Gear Cable & Outer Set',
    displayName: 'Gear Cable Set',
    category: 'Gears',
    make: 'Jagwire',
    model: 'Pro Stainless',
    cost: 5,
    itemPrice: 12,
    labourPrice: 20,
    price: 32,
    jobDescription: 'Replace inner and outer gear cable and index gears'
  }
]

export const COLOR_PALETTE = [
  '#795548',
  '#E67C73',
  '#D50000',
  '#F4511E',
  '#EF6C00',
  '#F09300',
  '#009688',
  '#0B8043',
  '#7CB342',
  '#33B679',
  '#039BE5',
  '#3F51B5',
  '#7986CB',
  '#8E24AA'
]

export function formatDateKey(date = new Date()) {
  const d = date instanceof Date ? date : new Date(date)
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function hashNow(n = 0) {
  return Math.floor(Date.now() / (15 * 60 * 1000) + n).toString(36)
}

export function statusHashToMs(hash) {
  if (!hash || typeof hash !== 'string') return 0
  const n = parseInt(hash, 36)
  return Number.isFinite(n) && n > 0 ? n * 15 * 60 * 1000 : 0
}

export function normalizeJobStatus(rawStatus) {
  if (!rawStatus || typeof rawStatus !== 'string') return null
  const trimmed = rawStatus.trim()
  if (!trimmed) return null
  if (STATUSES.includes(trimmed)) return trimmed
  const lower = trimmed.toLowerCase().replace(/[\s_-]+/g, '')
  if (lower === 'inprogress') return 'ToDo'
  return STATUSES.find((st) => st.toLowerCase() === lower) || null
}

export function getStatus(job) {
  if (!job) return 'Booked'
  const legacyJob = { ...job, ...(typeof job.status === 'object' ? job.status : {}) }
  if (
    legacyJob.InProgress &&
    (!legacyJob.ToDo || String(legacyJob.InProgress) > String(legacyJob.ToDo))
  ) {
    legacyJob.ToDo = legacyJob.InProgress
  }
  const normalizedStatus = typeof job.status === 'string' ? normalizeJobStatus(job.status) : null
  if (normalizedStatus && !legacyJob[normalizedStatus]) {
    return normalizedStatus
  }
  return STATUSES.reduce((a, v) => {
    if (legacyJob[v] && (!legacyJob[a] || legacyJob[a] <= legacyJob[v])) {
      return v
    }
    return a
  }, 'Booked')
}

export function getJobPricingBreakdown(services = []) {
  let partsTotal = 0
  let labourTotal = 0
  ;(services || []).forEach((s) => {
    const qty = +(s.num || 1)
    if (s.type === 'labour') {
      labourTotal += +(s.price ?? s.labourPrice ?? 0) * qty
    } else if (s.itemPrice !== undefined || s.labourPrice !== undefined) {
      const iPrice = +(s.itemPrice || 0)
      const lPrice = +(s.labourPrice || 0)
      if (iPrice > 0 || lPrice > 0) {
        partsTotal += iPrice * qty
        labourTotal += lPrice * qty
      } else {
        partsTotal += +(s.price || 0) * qty
      }
    } else {
      partsTotal += +(s.price || 0) * qty
    }
  })
  return {
    partsTotal,
    labourTotal,
    total: partsTotal + labourTotal
  }
}

export const STORAGE_KEY = STORAGE_KEYS.STATE
export const CURRENT_YEAR = new Date().getFullYear()

export function slugifyShopId(value) {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned ? `shop_${cleaned}` : ''
}

export const GENERIC_ROLE_DISPLAY_NAMES = new Set([
  'bike shop owner',
  'bike shop',
  'shop',
  'workshop',
  'mechanic',
  'receptionist',
  'customer',
  'cyclist',
  'rider'
])

export function isBlankOrGenericDisplayName(name) {
  const trimmed = String(name || '').trim()
  return !trimmed || GENERIC_ROLE_DISPLAY_NAMES.has(trimmed.toLowerCase())
}

export function normalizeStaffNames(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const dedupeList = (arr) => {
    if (!Array.isArray(arr)) return []
    const seen = new Set()
    const out = []
    arr.forEach((entry) => {
      const clean = String(entry || '').trim()
      if (!clean || isBlankOrGenericDisplayName(clean)) return
      const key = clean.toLowerCase()
      if (seen.has(key)) return
      seen.add(key)
      out.push(clean)
    })
    return out
  }
  return {
    mechanic: dedupeList(src.mechanic),
    receptionist: dedupeList(src.receptionist)
  }
}

export function mergeStaffNames(a, b) {
  const na = normalizeStaffNames(a)
  const nb = normalizeStaffNames(b)
  return normalizeStaffNames({
    mechanic: [...na.mechanic, ...nb.mechanic],
    receptionist: [...na.receptionist, ...nb.receptionist]
  })
}

export function normalizeRoleNames(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const out = {}
  const shopCandidate = String(src.shop || src.receptionist || src.mechanic || '').trim()
  if (shopCandidate && !isBlankOrGenericDisplayName(shopCandidate)) {
    out.shop = shopCandidate
  }
  const customerCandidate = String(src.customer || src.rider || '').trim()
  if (customerCandidate && !isBlankOrGenericDisplayName(customerCandidate)) {
    out.customer = customerCandidate
  }
  return out
}

