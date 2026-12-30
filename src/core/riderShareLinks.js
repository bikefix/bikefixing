import { parseJsurl, stringifyJsurl } from './jsurl.js'
import { decodeNavGeohash } from './navigationMath.js'
import { preserveEmulatorQuery } from '../views/viewUtils.js'

function compactPlacePayload(place) {
  if (!place || typeof place !== 'object') return null
  const decoded = decodeNavGeohash(place.geohash)
  if (!decoded) return null
  const name = String(place.name || place.label || '').trim()
  const arrivalText = String(place.arrivalText || '').trim()
  return {
    g: decoded.geohash,
    ...(name ? { n: name } : {}),
    ...(arrivalText ? { a: arrivalText } : {})
  }
}

export function encodePlaceShareHash(place) {
  const compact = compactPlacePayload(place)
  if (!compact) return ''
  return `#${stringifyJsurl({ t: 'p', ...compact })}`
}

export function encodeRouteShareHash(route) {
  if (!route || typeof route !== 'object') return ''
  const rawStops = Array.isArray(route.stops) ? route.stops : []
  const stops = rawStops.map((s) => compactPlacePayload(s)).filter(Boolean)
  if (stops.length === 0) return ''
  const name = String(route.name || '').trim()
  return `#${stringifyJsurl({ t: 'r', ...(name ? { n: name } : {}), s: stops })}`
}

function resolveOrigin(origin) {
  if (origin) return String(origin).replace(/\/+$/, '')
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin
  }
  return ''
}

export function buildPlaceShareUrl(place, origin) {
  const hash = encodePlaceShareHash(place)
  if (!hash) return ''
  return `${resolveOrigin(origin)}${preserveEmulatorQuery('/map')}${hash}`
}

export function buildRouteShareUrl(route, origin) {
  const hash = encodeRouteShareHash(route)
  if (!hash) return ''
  return `${resolveOrigin(origin)}${preserveEmulatorQuery('/map')}${hash}`
}

/**
 * Parses a `/map#~(...)` JSURL share hash into either:
 * - `{ type: 'place', place: { name, geohash, arrivalText } }`
 * - `{ type: 'route', route: { name, stops: [{ name, geohash, arrivalText }] } }`
 * Returns `null` for empty, malformed, or unrelated hashes (e.g. `#sync?`, `#chat?`, `#draft?`).
 */
export function parseMapShareHash(hash) {
  if (typeof hash !== 'string') return null
  const clean = hash.trim().replace(/^#/, '')
  if (!clean || (!clean.startsWith('~(') && !/^%7e\(/i.test(clean) && !/^%7e%28/i.test(clean))) {
    return null
  }
  const parsed = parseJsurl(clean)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null

  if (parsed.t === 'p') {
    const decoded = decodeNavGeohash(parsed.g)
    if (!decoded) return null
    const name = String(parsed.n || '').trim()
    const arrivalText = String(parsed.a || '').trim()
    return {
      type: 'place',
      place: {
        name: name || decoded.geohash,
        geohash: decoded.geohash,
        arrivalText
      }
    }
  }

  if (parsed.t === 'r' && Array.isArray(parsed.s)) {
    const stops = parsed.s
      .map((raw) => {
        if (!raw || typeof raw !== 'object') return null
        const decoded = decodeNavGeohash(raw.g)
        if (!decoded) return null
        const name = String(raw.n || '').trim()
        const arrivalText = String(raw.a || '').trim()
        return {
          name: name || decoded.geohash,
          geohash: decoded.geohash,
          arrivalText
        }
      })
      .filter(Boolean)
    if (stops.length === 0) return null
    const name = String(parsed.n || '').trim() || stops.map((s) => s.name).join(' → ')
    return {
      type: 'route',
      route: {
        name,
        stops
      }
    }
  }

  return null
}
