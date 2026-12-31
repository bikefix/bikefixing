import { STORAGE_KEYS } from './constants.js'
import {
  NAV_GEOHASH_PRECISION,
  decodeNavGeohash,
  distanceBetweenGeohashesMeters,
  toNavGeohash
} from './navigationMath.js'

const MAX_SAVED_TRAIL_POINTS = 2000

function clonePlace(place) {
  return { ...place }
}

function cloneTrail(trail) {
  return {
    ...trail,
    points: trail.points.map((pt) => ({ ...pt }))
  }
}

function sanitizeTrailPoints(rawPoints) {
  if (!Array.isArray(rawPoints)) return []
  return rawPoints
    .map((entry) => {
      const rawGh = Array.isArray(entry) ? entry[0] : entry?.geohash
      const rawColor = Array.isArray(entry) ? entry[1] : entry?.color
      const decoded = decodeNavGeohash(rawGh)
      if (!decoded) return null
      const color = typeof rawColor === 'string' && rawColor ? rawColor : '#ed6803'
      return { geohash: decoded.geohash, color }
    })
    .filter(Boolean)
    .slice(-MAX_SAVED_TRAIL_POINTS)
}

function computeTrailDistanceMeters(points) {
  if (!Array.isArray(points) || points.length < 2) return 0
  let total = 0
  for (let i = 1; i < points.length; i++) {
    const seg = distanceBetweenGeohashesMeters(points[i - 1].geohash, points[i].geohash)
    if (Number.isFinite(seg) && seg > 0) total += seg
  }
  return Math.round(total)
}

function sanitizeTrail(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const points = sanitizeTrailPoints(raw.points)
  if (points.length < 2) return null
  const id = String(raw.id || `trail_${Date.now()}_${index}`).trim()
  const computedDist = computeTrailDistanceMeters(points)
  const distanceMeters =
    Number.isFinite(Number(raw.distanceMeters)) && Number(raw.distanceMeters) > 0
      ? Math.round(Number(raw.distanceMeters))
      : computedDist
  const name = String(raw.name || '').trim() || `Ride (${distanceMeters} m)`
  const createdAt = Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : Date.now()
  const updatedAt = Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : createdAt
  return {
    id,
    name,
    points,
    distanceMeters,
    createdAt,
    updatedAt
  }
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
    typeof options.isRiderAllowed === 'function' ? options.isRiderAllowed : () => true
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
  let trails = []
  let deletedPlaceIds = []
  let deletedRouteIds = []
  let deletedTrailIds = []
  let hydrated = false
  let seq = 1

  function loadIdList(storage, key) {
    try {
      const raw = storage.getItem(key)
      if (!raw) return []
      const parsed = JSON.parse(raw)
      return Array.isArray(parsed) ? Array.from(new Set(parsed.filter(Boolean).map(String))) : []
    } catch {
      return []
    }
  }

  function persistIdList(storage, key, list) {
    if (!storage) return
    try {
      if (!Array.isArray(list) || list.length === 0) {
        storage.removeItem(key)
        return
      }
      storage.setItem(key, JSON.stringify(Array.from(new Set(list.filter(Boolean).map(String)))))
    } catch {
      // ignore storage errors
    }
  }

  function hydrateIfNeeded() {
    if (hydrated) return
    hydrated = true
    const storage = getStorage()
    if (!storage) return
    deletedPlaceIds = loadIdList(storage, STORAGE_KEYS.RIDER_SAVED_PLACES_DELETED)
    deletedRouteIds = loadIdList(storage, STORAGE_KEYS.RIDER_SAVED_ROUTES_DELETED)
    deletedTrailIds = loadIdList(storage, STORAGE_KEYS.RIDER_SAVED_TRAILS_DELETED)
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
    try {
      const rawTrails = storage.getItem(STORAGE_KEYS.RIDER_SAVED_TRAILS)
      if (rawTrails) {
        const parsed = JSON.parse(rawTrails)
        if (Array.isArray(parsed)) {
          trails = parsed.map((t, i) => sanitizeTrail(t, i)).filter(Boolean)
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

  function persistTrails() {
    const storage = getStorage()
    if (!storage) return
    try {
      if (trails.length === 0) {
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_TRAILS)
        return
      }
      const serialized = trails.map((tr) => ({
        id: tr.id,
        name: tr.name,
        distanceMeters: tr.distanceMeters,
        createdAt: tr.createdAt,
        updatedAt: tr.updatedAt,
        points: tr.points.map((pt) => [pt.geohash, pt.color])
      }))
      storage.setItem(STORAGE_KEYS.RIDER_SAVED_TRAILS, JSON.stringify(serialized))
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
      routes: routes.map(resolveEnrichedRoute),
      trails: trails.map(cloneTrail)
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
    deletedPlaceIds = deletedPlaceIds.filter((x) => x !== place.id)
    persistIdList(getStorage(), STORAGE_KEYS.RIDER_SAVED_PLACES_DELETED, deletedPlaceIds)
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
    if (!deletedPlaceIds.includes(cleanId)) {
      deletedPlaceIds.push(cleanId)
      persistIdList(getStorage(), STORAGE_KEYS.RIDER_SAVED_PLACES_DELETED, deletedPlaceIds)
    }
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
    deletedRouteIds = deletedRouteIds.filter((x) => x !== route.id)
    persistIdList(getStorage(), STORAGE_KEYS.RIDER_SAVED_ROUTES_DELETED, deletedRouteIds)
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
    if (!deletedRouteIds.includes(cleanId)) {
      deletedRouteIds.push(cleanId)
      persistIdList(getStorage(), STORAGE_KEYS.RIDER_SAVED_ROUTES_DELETED, deletedRouteIds)
    }
    persistRoutes()
    emit()
    return true
  }

  function getTrails() {
    hydrateIfNeeded()
    return trails.map(cloneTrail)
  }

  function getTrailById(id) {
    hydrateIfNeeded()
    const cleanId = String(id || '').trim()
    if (!cleanId) return null
    const found = trails.find((tr) => tr.id === cleanId)
    return found ? cloneTrail(found) : null
  }

  function saveTrail({ id, name, points = [] } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return null

    const ts = now()
    const cleanId = String(id || '').trim()
    const cleanPoints = sanitizeTrailPoints(points)

    if (cleanId) {
      const idx = trails.findIndex((tr) => tr.id === cleanId)
      if (idx >= 0) {
        const existing = trails[idx]
        const nextPoints = cleanPoints.length >= 2 ? cleanPoints : existing.points
        const nextDist =
          cleanPoints.length >= 2 ? computeTrailDistanceMeters(cleanPoints) : existing.distanceMeters
        const updated = {
          ...existing,
          name: String(name || '').trim() || existing.name,
          points: nextPoints,
          distanceMeters: nextDist,
          updatedAt: ts
        }
        trails[idx] = updated
        persistTrails()
        emit()
        return cloneTrail(updated)
      }
    }

    if (cleanPoints.length < 2) return null
    const distanceMeters = computeTrailDistanceMeters(cleanPoints)
    const cleanName = String(name || '').trim() || `Ride (${distanceMeters} m)`
    const trail = {
      id: cleanId || `trail_${ts}_${seq++}`,
      name: cleanName,
      points: cleanPoints,
      distanceMeters,
      createdAt: ts,
      updatedAt: ts
    }
    deletedTrailIds = deletedTrailIds.filter((x) => x !== trail.id)
    persistIdList(getStorage(), STORAGE_KEYS.RIDER_SAVED_TRAILS_DELETED, deletedTrailIds)
    trails.unshift(trail)
    persistTrails()
    emit()
    return cloneTrail(trail)
  }

  function deleteTrail(id) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return false
    const cleanId = String(id || '').trim()
    const idx = trails.findIndex((tr) => tr.id === cleanId)
    if (idx < 0) return false
    trails.splice(idx, 1)
    if (!deletedTrailIds.includes(cleanId)) {
      deletedTrailIds.push(cleanId)
      persistIdList(getStorage(), STORAGE_KEYS.RIDER_SAVED_TRAILS_DELETED, deletedTrailIds)
    }
    persistTrails()
    emit()
    return true
  }

  function exportSyncData() {
    hydrateIfNeeded()
    return {
      savedPlaces: places.map(clonePlace),
      deletedPlaceIds: [...deletedPlaceIds],
      savedRoutes: routes.map((r) => ({ ...r, stops: r.stops.map((s) => ({ ...s })) })),
      deletedRouteIds: [...deletedRouteIds],
      savedTrails: trails.map((tr) => ({
        id: tr.id,
        name: tr.name,
        distanceMeters: tr.distanceMeters,
        createdAt: tr.createdAt,
        updatedAt: tr.updatedAt,
        points: tr.points.map((pt) => [pt.geohash, pt.color])
      })),
      deletedTrailIds: [...deletedTrailIds]
    }
  }

  function importSyncData(data = {}, { silent = false } = {}) {
    if (!data || typeof data !== 'object') return false
    hydrateIfNeeded()
    const storage = getStorage()
    let changed = false

    const incomingDelPlaces = Array.isArray(data.deletedPlaceIds)
      ? data.deletedPlaceIds.filter(Boolean).map(String)
      : []
    const nextDelPlaces = Array.from(new Set([...deletedPlaceIds, ...incomingDelPlaces]))
    if (nextDelPlaces.length !== deletedPlaceIds.length) changed = true
    deletedPlaceIds = nextDelPlaces
    const delPlaceSet = new Set(deletedPlaceIds)

    if (Array.isArray(data.savedPlaces)) {
      const incoming = data.savedPlaces
        .map((p, i) => sanitizePlace(p, i))
        .filter((p) => p && !delPlaceSet.has(p.id))
      if (incoming.length > 0 || delPlaceSet.size > 0) {
        const nextPlaces = incoming
        if (JSON.stringify(nextPlaces) !== JSON.stringify(places)) {
          places = nextPlaces
          changed = true
        }
      }
    } else if (delPlaceSet.size > 0) {
      const filtered = places.filter((p) => !delPlaceSet.has(p.id))
      if (filtered.length !== places.length) {
        places = filtered
        changed = true
      }
    }

    const incomingDelRoutes = Array.isArray(data.deletedRouteIds)
      ? data.deletedRouteIds.filter(Boolean).map(String)
      : []
    const nextDelRoutes = Array.from(new Set([...deletedRouteIds, ...incomingDelRoutes]))
    if (nextDelRoutes.length !== deletedRouteIds.length) changed = true
    deletedRouteIds = nextDelRoutes
    const delRouteSet = new Set(deletedRouteIds)

    if (Array.isArray(data.savedRoutes)) {
      const incoming = data.savedRoutes
        .map((r, i) => sanitizeRoute(r, i))
        .filter((r) => r && !delRouteSet.has(r.id))
      if (incoming.length > 0 || delRouteSet.size > 0) {
        const nextRoutes = incoming
        if (JSON.stringify(nextRoutes) !== JSON.stringify(routes)) {
          routes = nextRoutes
          changed = true
        }
      }
    } else if (delRouteSet.size > 0) {
      const filtered = routes.filter((r) => !delRouteSet.has(r.id))
      if (filtered.length !== routes.length) {
        routes = filtered
        changed = true
      }
    }

    const incomingDelTrails = Array.isArray(data.deletedTrailIds)
      ? data.deletedTrailIds.filter(Boolean).map(String)
      : []
    const nextDelTrails = Array.from(new Set([...deletedTrailIds, ...incomingDelTrails]))
    if (nextDelTrails.length !== deletedTrailIds.length) changed = true
    deletedTrailIds = nextDelTrails
    const delTrailSet = new Set(deletedTrailIds)

    if (Array.isArray(data.savedTrails)) {
      const incoming = data.savedTrails
        .map((tr, i) => sanitizeTrail(tr, i))
        .filter((tr) => tr && !delTrailSet.has(tr.id))
      if (incoming.length > 0 || delTrailSet.size > 0) {
        const nextTrails = incoming
        if (JSON.stringify(nextTrails) !== JSON.stringify(trails)) {
          trails = nextTrails
          changed = true
        }
      }
    } else if (delTrailSet.size > 0) {
      const filtered = trails.filter((tr) => !delTrailSet.has(tr.id))
      if (filtered.length !== trails.length) {
        trails = filtered
        changed = true
      }
    }

    persistPlaces()
    persistRoutes()
    persistTrails()
    persistIdList(storage, STORAGE_KEYS.RIDER_SAVED_PLACES_DELETED, deletedPlaceIds)
    persistIdList(storage, STORAGE_KEYS.RIDER_SAVED_ROUTES_DELETED, deletedRouteIds)
    persistIdList(storage, STORAGE_KEYS.RIDER_SAVED_TRAILS_DELETED, deletedTrailIds)

    if (changed && !silent) {
      emit()
    }
    return changed
  }

  function clearAll({ silent = false } = {}) {
    places = []
    routes = []
    trails = []
    deletedPlaceIds = []
    deletedRouteIds = []
    deletedTrailIds = []
    hydrated = true
    seq = 1
    const storage = getStorage()
    if (storage) {
      try {
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_PLACES)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_ROUTES)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_TRAILS)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_PLACES_DELETED)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_ROUTES_DELETED)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_TRAILS_DELETED)
      } catch {
        // ignore
      }
    }
    if (!silent) emit()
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
    trails = []
    deletedPlaceIds = []
    deletedRouteIds = []
    deletedTrailIds = []
    hydrated = false
    seq = 1
    const storage = getStorage()
    if (storage) {
      try {
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_PLACES)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_ROUTES)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_TRAILS)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_PLACES_DELETED)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_ROUTES_DELETED)
        storage.removeItem(STORAGE_KEYS.RIDER_SAVED_TRAILS_DELETED)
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
    getTrails,
    getTrailById,
    saveTrail,
    deleteTrail,
    exportSyncData,
    importSyncData,
    clearAll,
    subscribe,
    reset
  }
}

export const riderPlacesStore = createRiderPlacesStore()
export default riderPlacesStore
