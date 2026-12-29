import localFirst from '../localFirst.js'
import { STORAGE_KEYS } from './constants.js'
import {
  DEFAULT_ARRIVAL_RADIUS_M,
  GeoKalmanFilter,
  NAV_GEOHASH_PRECISION,
  bearingBetweenGeohashesDeg,
  blendAnglesDeg,
  computeArrowAngleDeg,
  computeLegProgress,
  computeTiltCompensatedHeadingDeg,
  decodeNavGeohash,
  distanceBetweenGeohashesMeters,
  interpolateHotColdColor,
  shortestAngleDeltaDeg,
  toNavGeohash,
  unwrapAngleDeg
} from './navigationMath.js'

const COMPASS_EMA_ALPHA = 0.25
const MOTION_HEADING_MIN_MPS = 1.8
const MOTION_HEADING_FULL_MPS = 3.5
const PREDICT_INTERVAL_MS = 500
const DEFAULT_ARRIVAL_HOLD_MS = 1500

function normalizeAngle360(deg) {
  const n = Number(deg)
  if (!Number.isFinite(n)) return 0
  return ((n % 360) + 360) % 360
}

function getScreenOrientationAngle(win) {
  if (!win) return 0
  const angle = win.screen?.orientation?.angle
  if (Number.isFinite(Number(angle))) return Number(angle)
  const legacy = win.orientation
  if (Number.isFinite(Number(legacy))) return Number(legacy)
  return 0
}

function sanitizeWaypoint(raw, index = 0) {
  if (!raw || typeof raw !== 'object') return null
  const decoded = decodeNavGeohash(raw.geohash)
  if (!decoded) return null
  const id = String(raw.id || `wp_${Date.now()}_${index}`)
  const label = String(raw.label || '').trim()
  return {
    id,
    geohash: decoded.geohash,
    label,
    reached: Boolean(raw.reached),
    reachedAt: Number.isFinite(Number(raw.reachedAt)) ? Number(raw.reachedAt) : null
  }
}

export function createRiderNavigation(options = {}) {
  const isRiderAllowed =
    typeof options.isRiderAllowed === 'function'
      ? options.isRiderAllowed
      : () => !localFirst.isWorkshopStaffRole()
  const getFallbackGeohash =
    typeof options.getFallbackGeohash === 'function'
      ? options.getFallbackGeohash
      : () => localFirst.getCustomerLocation()?.geohash || ''
  const getStorage = () => {
    if (options.storage !== undefined) return options.storage
    try {
      return typeof localStorage !== 'undefined' ? localStorage : null
    } catch {
      return null
    }
  }
  const getWindow = () => {
    if (options.window !== undefined) return options.window
    return typeof window !== 'undefined' ? window : null
  }
  const getNavigator = () => {
    if (options.navigator !== undefined) return options.navigator
    return typeof navigator !== 'undefined' ? navigator : null
  }
  const now = typeof options.now === 'function' ? options.now : () => Date.now()
  const arrivalRadiusM = Number.isFinite(Number(options.arrivalRadiusM))
    ? Number(options.arrivalRadiusM)
    : DEFAULT_ARRIVAL_RADIUS_M
  const arrivalHoldMs = Number.isFinite(Number(options.arrivalHoldMs))
    ? Number(options.arrivalHoldMs)
    : DEFAULT_ARRIVAL_HOLD_MS

  const kalman = new GeoKalmanFilter(options.kalmanOptions)
  const subscribers = new Set()

  let waypoints = []
  let activeIndex = 0
  let active = false
  let overlayVisible = false
  let completed = false
  let holdingArrival = false
  let legStartDistanceM = null
  let compassHeadingDeg = null
  let hasCompass = false
  let preferNorthUp = false
  let compassPermissionState = null
  let receivedAbsoluteEvent = false
  let continuousArrowAngleDeg = 0
  let gpsError = ''
  let nextWpSeq = 1
  let hydrated = false

  function detectInitialCompassPermission() {
    const win = getWindow()
    return typeof win?.DeviceOrientationEvent?.requestPermission === 'function'
      ? 'prompt'
      : 'granted'
  }

  function ensureCompassPermissionState() {
    if (compassPermissionState === null) {
      compassPermissionState = detectInitialCompassPermission()
    }
    return compassPermissionState
  }

  let watchId = null
  let compassListenersAttached = false
  let predictIntervalId = null
  let arrivalHoldTimerId = null
  let wakeLockSentinel = null
  let visibilityListenerAttached = false

  function persistRoute() {
    const storage = getStorage()
    if (!storage) return
    try {
      if (waypoints.length === 0) {
        storage.removeItem(STORAGE_KEYS.RIDER_NAV_ROUTE)
        return
      }
      storage.setItem(
        STORAGE_KEYS.RIDER_NAV_ROUTE,
        JSON.stringify({
          waypoints,
          activeIndex,
          active,
          completed
        })
      )
    } catch {
      // ignore storage errors
    }
  }

  function hydrateIfNeeded() {
    if (hydrated) return
    hydrated = true
    const storage = getStorage()
    if (!storage) return
    try {
      const raw = storage.getItem(STORAGE_KEYS.RIDER_NAV_ROUTE)
      if (!raw) return
      const parsed = JSON.parse(raw)
      if (!parsed || !Array.isArray(parsed.waypoints)) return
      const restored = parsed.waypoints.map((wp, idx) => sanitizeWaypoint(wp, idx)).filter(Boolean)
      if (restored.length === 0) return
      waypoints = restored
      activeIndex = Math.max(0, Math.min(Number(parsed.activeIndex) || 0, restored.length - 1))
      active = Boolean(parsed.active) && isRiderAllowed()
      // Never auto-open fullscreen overlay on reload
      overlayVisible = false
      completed = Boolean(parsed.completed)
    } catch {
      // ignore malformed storage
    }
  }

  function computeSnapshot() {
    hydrateIfNeeded()
    const model = kalman.predict(now())
    const fallbackGh = String(getFallbackGeohash() || '').trim()
    const currentGeohash = model.initialized ? model.geohash : fallbackGh
    const activeWaypoint = waypoints[activeIndex] || null
    const targetGeohash = activeWaypoint ? activeWaypoint.geohash : ''

    const remainingMeters =
      currentGeohash && targetGeohash
        ? distanceBetweenGeohashesMeters(currentGeohash, targetGeohash)
        : Infinity

    const targetBearingDeg =
      currentGeohash && targetGeohash
        ? bearingBetweenGeohashesDeg(currentGeohash, targetGeohash)
        : null

    let legProgress = 0
    if (holdingArrival || completed) {
      legProgress = 1
    } else if (Number.isFinite(remainingMeters)) {
      legProgress = computeLegProgress(remainingMeters, legStartDistanceM, arrivalRadiusM)
    }

    const color = interpolateHotColdColor(legProgress)
    const hasMotionHeading = Boolean(
      model.initialized &&
        model.speedMps >= MOTION_HEADING_MIN_MPS &&
        model.courseDeg !== null &&
        Number.isFinite(model.courseDeg)
    )
    const canUseHeading = Boolean(hasCompass || hasMotionHeading)
    const permissionState = ensureCompassPermissionState()

    let effectiveHeadingDeg = null
    let headingSource = 'north-up'
    if (!preferNorthUp && canUseHeading) {
      if (hasCompass && hasMotionHeading) {
        const span = MOTION_HEADING_FULL_MPS - MOTION_HEADING_MIN_MPS
        const weight = Math.max(0, Math.min(1, (model.speedMps - MOTION_HEADING_MIN_MPS) / span))
        effectiveHeadingDeg = blendAnglesDeg(compassHeadingDeg, model.courseDeg, weight)
        headingSource = 'compass'
      } else if (hasCompass) {
        effectiveHeadingDeg = compassHeadingDeg
        headingSource = 'compass'
      } else {
        effectiveHeadingDeg = model.courseDeg
        headingSource = 'motion'
      }
    }

    const arrowAngleDeg = computeArrowAngleDeg(targetBearingDeg ?? 0, effectiveHeadingDeg)
    if (targetBearingDeg !== null) {
      continuousArrowAngleDeg = unwrapAngleDeg(continuousArrowAngleDeg, arrowAngleDeg)
    }

    return {
      active,
      overlayVisible,
      minimized: active && !overlayVisible,
      completed,
      holdingArrival,
      waypoints: waypoints.map((wp) => ({ ...wp })),
      activeIndex,
      activeWaypoint: activeWaypoint ? { ...activeWaypoint } : null,
      model,
      currentGeohash,
      remainingMeters: Number.isFinite(remainingMeters) ? remainingMeters : null,
      legStartDistanceM,
      legProgress,
      color,
      targetBearingDeg,
      compassHeadingDeg: hasCompass ? compassHeadingDeg : null,
      effectiveHeadingDeg,
      hasCompass,
      preferNorthUp,
      canUseHeading,
      headingSource,
      compassPermissionState: permissionState,
      compassMode: headingSource,
      arrowAngleDeg,
      continuousArrowAngleDeg,
      gpsError
    }
  }

  function emit() {
    const snapshot = computeSnapshot()
    subscribers.forEach((fn) => {
      try {
        fn(snapshot)
      } catch {
        // ignore subscriber errors
      }
    })
    return snapshot
  }

  function releaseWakeLock() {
    if (!wakeLockSentinel) return
    const lock = wakeLockSentinel
    wakeLockSentinel = null
    try {
      lock.release?.().catch?.(() => {})
    } catch {
      // ignore
    }
  }

  function requestWakeLock() {
    const nav = getNavigator()
    if (!nav?.wakeLock || typeof nav.wakeLock.request !== 'function') return
    if (wakeLockSentinel) return
    try {
      nav.wakeLock
        .request('screen')
        .then((sentinel) => {
          if (!active || !overlayVisible || !isRiderAllowed()) {
            sentinel?.release?.().catch?.(() => {})
            return
          }
          wakeLockSentinel = sentinel
          sentinel?.addEventListener?.('release', () => {
            if (wakeLockSentinel === sentinel) wakeLockSentinel = null
          })
        })
        .catch(() => {})
    } catch {
      // ignore
    }
  }

  function onVisibilityChange() {
    const win = getWindow()
    if (win?.document?.visibilityState === 'visible' && active && overlayVisible && isRiderAllowed()) {
      requestWakeLock()
    }
  }

  function applyCompassHeading(heading) {
    if (heading === null || heading === undefined || !Number.isFinite(heading)) {
      return false
    }
    if (!hasCompass || compassHeadingDeg === null) {
      compassHeadingDeg = heading
    } else {
      compassHeadingDeg = normalizeAngle360(
        compassHeadingDeg + COMPASS_EMA_ALPHA * shortestAngleDeltaDeg(compassHeadingDeg, heading)
      )
    }
    hasCompass = true
    emit()
    return true
  }

  function handleAbsoluteOrientationEvent(event) {
    if (!event || event.absolute === false) return false
    if (typeof event.alpha !== 'number' || !Number.isFinite(event.alpha)) return false
    const screenAngle = getScreenOrientationAngle(getWindow())
    const heading = computeTiltCompensatedHeadingDeg({
      alpha: event.alpha,
      beta: event.beta,
      gamma: event.gamma,
      screenAngle
    })
    if (heading === null) return false
    receivedAbsoluteEvent = true
    return applyCompassHeading(heading)
  }

  function handleCompassEvent(event) {
    if (!event) return false
    if (event.type === 'deviceorientationabsolute') {
      return handleAbsoluteOrientationEvent(event)
    }
    const screenAngle = getScreenOrientationAngle(getWindow())
    let heading = null
    if (typeof event.webkitCompassHeading === 'number' && Number.isFinite(event.webkitCompassHeading)) {
      heading = normalizeAngle360(event.webkitCompassHeading + screenAngle)
    } else if (event.absolute === true && typeof event.alpha === 'number' && Number.isFinite(event.alpha)) {
      if (receivedAbsoluteEvent && event.type === 'deviceorientation') {
        return false
      }
      heading = computeTiltCompensatedHeadingDeg({
        alpha: event.alpha,
        beta: event.beta,
        gamma: event.gamma,
        screenAngle
      })
    } else {
      // Ignore non-absolute orientation events so North-up remains active without a true compass
      return false
    }

    return applyCompassHeading(heading)
  }

  function attachCompassListeners() {
    if (compassListenersAttached) return
    const win = getWindow()
    if (!win || typeof win.addEventListener !== 'function') return
    win.addEventListener('deviceorientationabsolute', handleAbsoluteOrientationEvent, true)
    win.addEventListener('deviceorientation', handleCompassEvent, true)
    compassListenersAttached = true
  }

  function detachCompassListeners() {
    if (!compassListenersAttached) return
    const win = getWindow()
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('deviceorientationabsolute', handleAbsoluteOrientationEvent, true)
      win.removeEventListener('deviceorientation', handleCompassEvent, true)
    }
    compassListenersAttached = false
  }

  function startPredictTimer() {
    if (predictIntervalId !== null) return
    predictIntervalId = setInterval(() => {
      if (!active) return
      if (!isRiderAllowed()) {
        enforceRoleAccess()
        return
      }
      if (kalman.initialized) emit()
    }, PREDICT_INTERVAL_MS)
  }

  function stopPredictTimer() {
    if (predictIntervalId === null) return
    clearInterval(predictIntervalId)
    predictIntervalId = null
  }

  function clearArrivalHoldTimer() {
    if (arrivalHoldTimerId === null) return
    clearTimeout(arrivalHoldTimerId)
    arrivalHoldTimerId = null
  }

  function startGpsWatch() {
    if (watchId !== null) return
    const nav = getNavigator()
    if (!nav?.geolocation || typeof nav.geolocation.watchPosition !== 'function') return
    try {
      watchId = nav.geolocation.watchPosition(
        (pos) => {
          if (!pos?.coords) return
          gpsError = ''
          handlePositionFix({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            speed: pos.coords.speed,
            heading: pos.coords.heading,
            timestamp: pos.timestamp || now()
          })
        },
        (err) => {
          gpsError = String(err?.message || 'GPS unavailable')
          emit()
        },
        { enableHighAccuracy: true, maximumAge: 5000, timeout: 15000 }
      )
    } catch (err) {
      gpsError = String(err?.message || 'GPS unavailable')
    }
  }

  function stopGpsWatch() {
    if (watchId === null) return
    const nav = getNavigator()
    try {
      nav?.geolocation?.clearWatch?.(watchId)
    } catch {
      // ignore
    }
    watchId = null
  }

  function startSensors() {
    startGpsWatch()
    attachCompassListeners()
    startPredictTimer()
    const win = getWindow()
    if (!visibilityListenerAttached && win?.document?.addEventListener) {
      win.document.addEventListener('visibilitychange', onVisibilityChange)
      visibilityListenerAttached = true
    }
  }

  function stopSensors() {
    stopGpsWatch()
    detachCompassListeners()
    stopPredictTimer()
    clearArrivalHoldTimer()
    releaseWakeLock()
    const win = getWindow()
    if (visibilityListenerAttached && win?.document?.removeEventListener) {
      win.document.removeEventListener('visibilitychange', onVisibilityChange)
      visibilityListenerAttached = false
    }
  }

  function initLegStartDistanceIfNeeded() {
    const activeWp = waypoints[activeIndex]
    if (!activeWp) {
      legStartDistanceM = null
      return
    }
    const model = kalman.predict(now())
    const currentGh = model.initialized ? model.geohash : String(getFallbackGeohash() || '').trim()
    if (!currentGh) return
    const dist = distanceBetweenGeohashesMeters(currentGh, activeWp.geohash)
    if (Number.isFinite(dist)) {
      legStartDistanceM = Math.max(dist, arrivalRadiusM)
    }
  }

  function resolveInputGeohash({ geohash, lat, lng } = {}) {
    if (geohash) {
      const decoded = decodeNavGeohash(geohash)
      if (decoded) return decoded.geohash
    }
    if (Number.isFinite(Number(lat)) && Number.isFinite(Number(lng))) {
      return toNavGeohash(Number(lat), Number(lng), NAV_GEOHASH_PRECISION)
    }
    return ''
  }

  function addWaypoint({ geohash, lat, lng, label } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return null
    const cleanGh = resolveInputGeohash({ geohash, lat, lng })
    if (!cleanGh) return null

    if (completed) {
      waypoints = []
      activeIndex = 0
      completed = false
      holdingArrival = false
      legStartDistanceM = null
      clearArrivalHoldTimer()
    }

    const wp = {
      id: `wp_${now()}_${nextWpSeq++}`,
      geohash: cleanGh,
      label: String(label || '').trim(),
      reached: false,
      reachedAt: null
    }
    waypoints.push(wp)
    if (waypoints.length === 1) {
      activeIndex = 0
      legStartDistanceM = null
      initLegStartDistanceIfNeeded()
    }
    persistRoute()
    emit()
    return { ...wp }
  }

  function removeWaypoint(id) {
    hydrateIfNeeded()
    const idx = waypoints.findIndex((wp) => wp.id === id)
    if (idx < 0) return false
    const removingActive = idx === activeIndex
    waypoints.splice(idx, 1)

    if (waypoints.length === 0) {
      clear()
      return true
    }

    clearArrivalHoldTimer()
    holdingArrival = false

    if (idx < activeIndex) {
      activeIndex = Math.max(0, activeIndex - 1)
    } else if (activeIndex >= waypoints.length) {
      activeIndex = waypoints.length - 1
    }

    if (removingActive) {
      legStartDistanceM = null
      completed = waypoints.every((wp) => wp.reached)
      initLegStartDistanceIfNeeded()
    }

    persistRoute()
    emit()
    return true
  }

  function startNavigation() {
    hydrateIfNeeded()
    if (!isRiderAllowed() || waypoints.length === 0) return computeSnapshot()
    active = true
    overlayVisible = true
    if (legStartDistanceM === null) {
      initLegStartDistanceIfNeeded()
    }
    startSensors()
    requestWakeLock()
    persistRoute()
    return emit()
  }

  function startNavigationWithPoint({ geohash, lat, lng, label } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return computeSnapshot()
    const cleanGh = resolveInputGeohash({ geohash, lat, lng })
    if (!cleanGh) return computeSnapshot()

    if (completed) {
      waypoints = []
      activeIndex = 0
      completed = false
      holdingArrival = false
      legStartDistanceM = null
      clearArrivalHoldTimer()
    }

    const lastUnreached = [...waypoints].reverse().find((wp) => !wp.reached)
    if (!lastUnreached || lastUnreached.geohash !== cleanGh) {
      waypoints.push({
        id: `wp_${now()}_${nextWpSeq++}`,
        geohash: cleanGh,
        label: String(label || '').trim(),
        reached: false,
        reachedAt: null
      })
      if (waypoints.length === 1) {
        activeIndex = 0
        legStartDistanceM = null
      }
    }
    return startNavigation()
  }

  function openOverlay() {
    hydrateIfNeeded()
    if (!isRiderAllowed() || waypoints.length === 0) return computeSnapshot()
    active = true
    overlayVisible = true
    if (legStartDistanceM === null) {
      initLegStartDistanceIfNeeded()
    }
    startSensors()
    requestWakeLock()
    persistRoute()
    return emit()
  }

  function minimizeOverlay() {
    hydrateIfNeeded()
    if (!active) return computeSnapshot()
    overlayVisible = false
    releaseWakeLock()
    persistRoute()
    return emit()
  }

  function clear() {
    hydrated = true
    stopSensors()
    kalman.reset()
    waypoints = []
    activeIndex = 0
    active = false
    overlayVisible = false
    completed = false
    holdingArrival = false
    legStartDistanceM = null
    compassHeadingDeg = null
    hasCompass = false
    preferNorthUp = false
    receivedAbsoluteEvent = false
    continuousArrowAngleDeg = 0
    gpsError = ''
    persistRoute()
    return emit()
  }

  function enforceRoleAccess() {
    if (isRiderAllowed()) return computeSnapshot()
    const wasVisible = overlayVisible || watchId !== null || compassListenersAttached || predictIntervalId !== null
    overlayVisible = false
    stopSensors()
    if (wasVisible) return emit()
    return computeSnapshot()
  }

  function handlePositionFix({ lat, lng, geohash, accuracy, speed, heading, timestamp } = {}) {
    hydrateIfNeeded()
    const fixGh = geohash
      ? decodeNavGeohash(geohash)?.geohash || ''
      : toNavGeohash(lat, lng, NAV_GEOHASH_PRECISION)
    if (!fixGh) return computeSnapshot()

    const ts = Number.isFinite(Number(timestamp)) ? Number(timestamp) : now()
    const model = kalman.updateFromGeohash(fixGh, {
      timestamp: ts,
      accuracyMeters: Number.isFinite(Number(accuracy)) ? Number(accuracy) : 10,
      speedMps: speed !== null && speed !== undefined ? Number(speed) : null,
      headingDeg: heading !== null && heading !== undefined ? Number(heading) : null
    })

    const activeWp = waypoints[activeIndex]
    if (!activeWp || completed || holdingArrival) {
      return emit()
    }

    const remaining = distanceBetweenGeohashesMeters(model.geohash, activeWp.geohash)
    if (Number.isFinite(remaining)) {
      if (legStartDistanceM === null) {
        legStartDistanceM = Math.max(remaining, arrivalRadiusM)
      }
      if (remaining <= arrivalRadiusM) {
        activeWp.reached = true
        activeWp.reachedAt = ts

        if (activeIndex + 1 < waypoints.length) {
          holdingArrival = true
          persistRoute()
          const arrivalSnapshot = emit()
          clearArrivalHoldTimer()
          arrivalHoldTimerId = setTimeout(() => {
            arrivalHoldTimerId = null
            if (waypoints.length === 0 || activeIndex + 1 >= waypoints.length) {
              holdingArrival = false
              completed = true
              persistRoute()
              emit()
              return
            }
            activeIndex += 1
            holdingArrival = false
            const nextModel = kalman.predict(now())
            const nextWp = waypoints[activeIndex]
            const nextDist =
              nextModel.initialized && nextWp
                ? distanceBetweenGeohashesMeters(nextModel.geohash, nextWp.geohash)
                : Infinity
            legStartDistanceM = Number.isFinite(nextDist) ? Math.max(nextDist, arrivalRadiusM) : null
            persistRoute()
            emit()
          }, arrivalHoldMs)
          return arrivalSnapshot
        }

        completed = true
        holdingArrival = false
        persistRoute()
        return emit()
      }
    }

    return emit()
  }

  function setPreferNorthUp(val) {
    hydrateIfNeeded()
    preferNorthUp = Boolean(val)
    return emit()
  }

  function toggleHeadingMode() {
    hydrateIfNeeded()
    const snapshot = computeSnapshot()
    if (!snapshot.canUseHeading) {
      if (ensureCompassPermissionState() === 'prompt') {
        preferNorthUp = false
      }
      return snapshot
    }
    preferNorthUp = !preferNorthUp
    return emit()
  }

  function requestCompassPermissionIfNeeded() {
    const win = getWindow()
    const ctor = win?.DeviceOrientationEvent
    if (ctor && typeof ctor.requestPermission === 'function') {
      try {
        return Promise.resolve(ctor.requestPermission())
          .then((result) => {
            compassPermissionState = result === 'granted' ? 'granted' : 'denied'
            if (compassPermissionState === 'granted' && active) {
              detachCompassListeners()
              attachCompassListeners()
            }
            emit()
            return compassPermissionState
          })
          .catch(() => {
            compassPermissionState = 'denied'
            emit()
            return 'denied'
          })
      } catch {
        compassPermissionState = 'denied'
        emit()
        return Promise.resolve('denied')
      }
    }
    compassPermissionState = 'granted'
    return Promise.resolve('granted')
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return () => {}
    subscribers.add(fn)
    return () => {
      subscribers.delete(fn)
    }
  }

  function reset({ clearSubscribers = false } = {}) {
    stopSensors()
    kalman.reset()
    waypoints = []
    activeIndex = 0
    active = false
    overlayVisible = false
    completed = false
    holdingArrival = false
    legStartDistanceM = null
    compassHeadingDeg = null
    hasCompass = false
    preferNorthUp = false
    compassPermissionState = null
    receivedAbsoluteEvent = false
    continuousArrowAngleDeg = 0
    gpsError = ''
    hydrated = false
    nextWpSeq = 1
    const storage = getStorage()
    if (storage) {
      try {
        storage.removeItem(STORAGE_KEYS.RIDER_NAV_ROUTE)
      } catch {
        // ignore
      }
    }
    if (clearSubscribers) {
      subscribers.clear()
    }
  }

  return {
    getState: computeSnapshot,
    subscribe,
    addWaypoint,
    removeWaypoint,
    startNavigation,
    startNavigationWithPoint,
    openOverlay,
    minimizeOverlay,
    clear,
    stop: clear,
    enforceRoleAccess,
    handlePositionFix,
    handleCompassEvent,
    setPreferNorthUp,
    toggleHeadingMode,
    requestCompassPermissionIfNeeded,
    reset
  }
}

export const riderNavigation = createRiderNavigation()
export default riderNavigation
