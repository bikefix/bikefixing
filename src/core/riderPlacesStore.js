import localFirst from '../localFirst.js'
import { STORAGE_KEYS } from './constants.js'
import { NAV_GEOHASH_PRECISION, decodeNavGeohash, toNavGeohash } from './navigationMath.js'

function clonePlace(place) {
  return { ...place }
}

function sanitizePlace(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const decoded = decodeNavGeohash(raw.geohash)
  if (!decoded) return null
  const id = String(raw.id || `place_${Date.now()}_${index}`).trim()
  const name = String(raw.name || '').trim() || decoded.geohash
  const arrivalText = String(raw.arrivalText || '').trim()
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now()
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt
  return {
    id,
    name,
    geohash: decoded.geohash,
    arrivalText,
    createdAt,
    updatedAt
  }
}

function sanitizeStop(raw) {
  if (!raw || typeof raw !== 'object') return null
  const decoded = decodeNavGeohash(raw.geohash)
  if (!decoded) return null
  return {
    placeId: String(raw.placeId || '').trim(),
    name: String(raw.name || raw.label || '').trim() || decoded.geohash,
    geohash: decoded.geohash,
    arrivalText: String(raw.arrivalText || '').trim()
  }
}

function sanitizeRoute(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const rawStops = Array.isArray(raw.stops) ? raw.stops : []
  const stops = rawStops.map((s) => sanitizeStop(s)).filter(Boolean)
  if (stops.length === 0) return null
  const id = String(raw.id || `route_${Date.now()}_${index}`).trim()
  const name = String(raw.name || '').trim() || stops.map((s) => s.name).join(' → ')
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now()
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt
  return {
    id,
    name,
    stops,
    createdAt,
    updatedAt
  }
}

export function createRiderPlacesStore(options = {}) {
  const isRiderAllowed =
    typeof options.isRiderAllowed === 'function'
      ? options.isRiderAllowed
      : () => !localFirst.isWorkshopStaffRole()
  const getStorage = () => {
    if (options.storage !== undefined) return options.storage
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null
    } catch {
      return null
    }
  }
  const now = typeof options.now === 'function' ? options.now : () => Date.now()

  const subscribers = new Set()
  let places = []
  let routes = []
  let hydrated = false
  let seq = 1

  function hydrateIfNeeded() {
    if (hydrated) return
    hydrated = true
    const storage = getStorage()
    if (!storage) return
    try {
      const rawPlaces = storage.getItem(STORAGE_KEYS.RIDER_SAVED_PLACES)
      if (rawPlaces) {
        const parsed = JSON.parse(rawPlaces)
        if (Array.isArray(parsed)) {
          places = parsed.map((p, i) => sanitizePlace(p, i)).filter(Boolean)
        }
      }
    } catch {
      // ignore malformed storage
    }
    try {
      const rawRoutes = storage.getItem(STORAGE_KEYS.RIDER_SAVED_ROUTES)
      if (rawRoutes) {
        const parsed = JSON.parse(rawRoutes)
        if (Array.isArray(parsed)) {
          routes = parsed.map((r, i) => sanitizeRoute(r, i)).filter(Boolean)
        }
      }
    } catch {
      // ignore malformed storage
    }
  }

  function persistPlaces() {
    const storage = getStorage()
    if (!storage) return
    try {
      if (places.length === 0) {
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_PLACES)
        return
      }
      storage.setItem(STORAGE_KEYS.RIDER_SAVED_PLACES, JSON.stringify(places))
    } catch {
      // ignore storage errors
    }
  }

  function persistRoutes() {
    const storage = getStorage()
    if (!storage) return
    try {
      if (routes.length === 0) {
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_ROUTES)
        return
      }
      storage.setItem(STORAGE_KEYS.RIDER_SAVED_ROUTES, JSON.stringify(routes))
    } catch {
      // ignore storage errors
    }
  }

  function resolveEnrichedRoute(route) {
    const placeMap = new Map(places.map((p) => [p.id, p]))
    return {
      ...route,
      stops: route.stops.map((stop) => {
        const live = stop.placeId ? placeMap.get(stop.placeId) : null
        if (live) {
          return {
            placeId: live.id,
            name: live.name,
            geohash: live.geohash,
            arrivalText: live.arrivalText
          }
        }
        return { ...stop }
      })
    }
  }

  function getSnapshot() {
    hydrateIfNeeded()
    return {
      places: places.map(clonePlace),
      routes: routes.map(resolveEnrichedRoute)
    }
  }

  function emit() {
    const snapshot = getSnapshot()
    subscribers.forEach((fn) => {
      try {
        fn(snapshot)
      } catch {
        // ignore subscriber errors
      }
    })
    return snapshot
  }

  function resolveGeohash({ geohash, lat, lng } = {}) {
    if (geohash) {
      const decoded = decodeNavGeohash(geohash)
      if (decoded) return decoded.geohash
    }
    if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
      return toNavGeohash(Number(lat), Number(lng), NAV_GEOHASH_PRECISION)
    }
    return ''
  }

  function getPlaces() {
    hydrateIfNeeded()
    return places.map(clonePlace)
  }

  function getPlaceById(id) {
    hydrateIfNeeded()
    const cleanId = String(id || '').trim()
    if (!cleanId) return null
    const found = places.find((p) => p.id === cleanId)
    return found ? clonePlace(found) : null
  }

  function savePlace({ id, name, geohash, lat, lng, arrivalText } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return null
    const cleanGh = resolveGeohash({ geohash, lat, lng })
    if (!cleanGh) return null

    const ts = now()
    const cleanId = String(id || '').trim()
    const cleanName = String(name || '').trim() || cleanGh
    const cleanArrivalText = String(arrivalText || '').trim()

    if (cleanId) {
      const idx = places.findIndex((p) => p.id === cleanId)
      if (idx >= 0) {
        const updated = {
          ...places[idx],
          name: cleanName,
          geohash: cleanGh,
          arrivalText: cleanArrivalText,
          updatedAt: ts
        }
        places[idx] = updated
        persistPlaces()
        emit()
        return clonePlace(updated)
      }
    }

    const place = {
      id: cleanId || `place_${ts}_${seq++}`,
      name: cleanName,
      geohash: cleanGh,
      arrivalText: cleanArrivalText,
      createdAt: ts,
      updatedAt: ts
    }
    places.push(place)
    persistPlaces()
    emit()
    return clonePlace(place)
  }

  function deletePlace(id) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return false
    const cleanId = String(id || '').trim()
    const idx = places.findIndex((p) => p.id === cleanId)
    if (idx < 0) return false
    places.splice(idx, 1)
    persistPlaces()
    emit()
    return true
  }

  function getRoutes() {
    hydrateIfNeeded()
    return routes.map(resolveEnrichedRoute)
  }

  function saveRoute({ id, name, stops = [] } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return null
    if (!Array.isArray(stops) || stops.length === 0) return null

    const placeMap = new Map(places.map((p) => [p.id, p]))
    const normalizedStops = []
    for (const rawStop of stops) {
      if (typeof rawStop === 'string') {
        const fromId = placeMap.get(rawStop)
        if (fromId) {
          normalizedStops.push({
            placeId: fromId.id,
            name: fromId.name,
            geohash: fromId.geohash,
            arrivalText: fromId.arrivalText
          })
        }
        continue
      }
      if (!rawStop || typeof rawStop !== 'object') continue
      const placeId = String(rawStop.placeId || '').trim()
      const livePlace = placeId ? placeMap.get(placeId) : null
      if (livePlace && !rawStop.geohash) {
        normalizedStops.push({
          placeId: livePlace.id,
          name: livePlace.name,
          geohash: livePlace.geohash,
          arrivalText: livePlace.arrivalText
        })
        continue
      }
      const cleanStop = sanitizeStop({
        placeId,
        name: rawStop.name || rawStop.label || livePlace?.name || '',
        geohash: rawStop.geohash || livePlace?.geohash || '',
        arrivalText:
          rawStop.arrivalText !== undefined ? rawStop.arrivalText : livePlace?.arrivalText || ''
      })
      if (cleanStop) normalizedStops.push(cleanStop)
    }

    if (normalizedStops.length === 0) return null

    const ts = now()
    const cleanId = String(id || '').trim()
    const cleanName = String(name || '').trim() || normalizedStops.map((s) => s.name).join(' → ')

    if (cleanId) {
      const idx = routes.findIndex((r) => r.id === cleanId)
      if (idx >= 0) {
        const updated = {
          ...routes[idx],
          name: cleanName,
          stops: normalizedStops,
          updatedAt: ts
        }
        routes[idx] = updated
        persistRoutes()
        emit()
        return resolveEnrichedRoute(updated)
      }
    }

    const route = {
      id: cleanId || `route_${ts}_${seq++}`,
      name: cleanName,
      stops: normalizedStops,
      createdAt: ts,
      updatedAt: ts
    }
    routes.push(route)
    persistRoutes()
    emit()
    return resolveEnrichedRoute(route)
  }

  function deleteRoute(id) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return false
    const cleanId = String(id || '').trim()
    const idx = routes.findIndex((r) => r.id === cleanId)
    if (idx < 0) return false
    routes.splice(idx, 1)
    persistRoutes()
    emit()
    return true
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {}
    subscribers.add(fn)
    return () => {
      subscribers.delete(fn)
    }
  }

  function reset({ clearSubscribers = false } = {}) {
    places = []
    routes = []
    hydrated = false
    seq = 1
    const storage = getStorage()
    if (storage) {
      try {
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_PLACES)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_ROUTES)
      } catch {
        // ignore
      }
    }
    if (clearSubscribers) {
      subscribers.clear()
    }
  }

  return {
    getPlaces,
    getPlaceById,
    savePlace,
    deletePlace,
    getRoutes,
    saveRoute,
    deleteRoute,
    subscribe,
    reset
  }
}

export const riderPlacesStore = createRiderPlacesStore()
export default riderPlacesStore
