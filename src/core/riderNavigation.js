import localFirst from '../localFirst.js'
import { STORAGE_KEYS } from './constants.js'
import { getIntlLocale, t } from '../i18n/index.js'
import {
  DEFAULT_ARRIVAL_RADIUS_M,
  GeoKalmanFilter,
  MOTION_MIN_SPEED_MPS,
  NAV_GEOHASH_PRECISION,
  bearingBetweenGeohashesDeg,
  blendAnglesDeg,
  computeApproachScore,
  computeArrowAngleDeg,
  computeLegProgress,
  computeMotionHeadingDeg,
  computeNavigationArrowColor,
  computeTiltCompensatedHeadingDeg,
  decodeNavGeohash,
  distanceBetweenGeohashesMeters,
  shortestAngleDeltaDeg,
  toNavGeohash,
  unwrapAngleDeg
} from './navigationMath.js'

const COMPASS_EMA_ALPHA = 0.25
const COMPASS_EMIT_MIN_MS = 100
const MOTION_HEADING_EMA_ALPHA = 0.35
const MOTION_HEADING_ENTER_MPS = 0.45
const MOTION_HEADING_EXIT_MPS = MOTION_MIN_SPEED_MPS
const MOTION_HEADING_FULL_MPS = 1.5
const MOTION_STALE_MS = 10000
const PATH_MIN_STEP_M = 8
const MIN_REVIEW_TRAIL_METERS = 50
const MAX_PATH_POINTS = 2000
const PREDICT_INTERVAL_MS = 500
const TRAIL_PERSIST_MIN_INTERVAL_MS = 10000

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
    placeId: String(raw.placeId || '').trim(),
    geohash: decoded.geohash,
    label,
    arrivalText: String(raw.arrivalText || '').trim(),
    reached: Boolean(raw.reached),
    reachedAt: Number.isFinite(Number(raw.reachedAt)) ? Number(raw.reachedAt) : null
  }
}

export function createRiderNavigation(options = {}) {
  const isRiderAllowed =
    typeof options.isRiderAllowed === 'function' ? options.isRiderAllowed : () => true
  const getFallbackGeohash =
    typeof options.getFallbackGeohash === 'function'
      ? options.getFallbackGeohash
      : () => localFirst.getCustomerLocation()?.geohash || localFirst.state?.profile?.geohash || ''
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

  const kalman = new GeoKalmanFilter(options.kalmanOptions)
  const subscribers = new Set()

  let waypoints = []
  let activeIndex = 0
  let active = false
  let overlayVisible = false
  let completed = false
  let arrivedAtWaypoint = false
  let lastSpokenWaypointId = ''
  let legStartDistanceM = null
  let pathPoints = []
  let reviewTrail = []
  let reviewWaypoints = []
  let cachedPathPoints = Object.freeze([])
  let cachedPathGeohashes = Object.freeze([])
  let cachedReviewTrail = Object.freeze([])
  let cachedReviewWaypoints = Object.freeze([])
  let lastCompassEmitMs = 0
  let compassHeadingDeg = null
  let hasCompass = false
  let motionHeadingActive = false
  let smoothedMotionHeadingDeg = null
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
  let gpsRetryTimerId = null
  let compassListenersAttached = false
  let predictIntervalId = null
  let wakeLockSentinel = null
  let visibilityListenerAttached = false
  let pageHideListenerAttached = false
  let lastTrailPersistMs = 0
  let trailPersistTimerId = null
  let trailPersistDirty = false

  function rebuildPathCaches() {
    cachedPathPoints = Object.freeze([...pathPoints])
    cachedPathGeohashes = Object.freeze(pathPoints.map((pt) => pt.geohash))
  }

  function rebuildReviewCaches() {
    cachedReviewTrail = Object.freeze(reviewTrail.map((pt) => Object.freeze({ ...pt })))
    cachedReviewWaypoints = Object.freeze([...reviewWaypoints])
  }

  function rebuildTrailCaches() {
    for (let i = 0; i < pathPoints.length; i++) {
      if (!Object.isFrozen(pathPoints[i])) {
        pathPoints[i] = Object.freeze({ ...pathPoints[i] })
      }
    }
    rebuildPathCaches()
    rebuildReviewCaches()
  }

  function clearTrailPersistTimer() {
    if (trailPersistTimerId !== null) {
      clearTimeout(trailPersistTimerId)
      trailPersistTimerId = null
    }
    trailPersistDirty = false
  }

  function parseStoredTrail(rawList) {
    if (!Array.isArray(rawList)) return []
    return rawList
      .map((entry) => {
        const rawGh = Array.isArray(entry) ? entry[0] : entry?.geohash
        const rawColor = Array.isArray(entry) ? entry[1] : entry?.color
        const decoded = decodeNavGeohash(rawGh)
        if (!decoded) return null
        const color = typeof rawColor === 'string' && rawColor ? rawColor : '#cbd5e1'
        return { geohash: decoded.geohash, color }
      })
      .filter(Boolean)
      .slice(-MAX_PATH_POINTS)
  }

  function computeTrailLengthMeters(points) {
    if (!Array.isArray(points) || points.length < 2) return 0
    let total = 0
    for (let i = 1; i < points.length; i++) {
      const seg = distanceBetweenGeohashesMeters(points[i - 1].geohash, points[i].geohash)
      if (Number.isFinite(seg) && seg > 0) total += seg
    }
    return total
  }

  function persistRoute() {
    clearTrailPersistTimer()
    lastTrailPersistMs = now()
    const storage = getStorage()
    if (!storage) return
    try {
      if (waypoints.length === 0 && reviewTrail.length === 0) {
        storage.removeItem(STORAGE_KEYS.RIDER_NAV_ROUTE)
        return
      }
      storage.setItem(
        STORAGE_KEYS.RIDER_NAV_ROUTE,
        JSON.stringify({
          waypoints,
          activeIndex,
          active,
          completed,
          arrivedAtWaypoint,
          pathPoints: pathPoints.map((pt) => [pt.geohash, pt.color]),
          reviewTrail: reviewTrail.map((pt) => [pt.geohash, pt.color]),
          reviewWaypoints: [...reviewWaypoints]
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
      if (!parsed || typeof parsed !== 'object') return
      const restored = Array.isArray(parsed.waypoints)
        ? parsed.waypoints.map((wp, idx) => sanitizeWaypoint(wp, idx)).filter(Boolean)
        : []
      const parsedReview = parseStoredTrail(parsed.reviewTrail)
      const restoredReview =
        computeTrailLengthMeters(parsedReview) >= MIN_REVIEW_TRAIL_METERS ? parsedReview : []
      if (restored.length === 0 && restoredReview.length === 0) return
      if (restored.length > 0) {
        waypoints = restored
        activeIndex = Math.max(0, Math.min(Number(parsed.activeIndex) || 0, restored.length - 1))
        active = Boolean(parsed.active) && isRiderAllowed()
        // Never auto-open fullscreen overlay on reload
        overlayVisible = false
        completed = Boolean(parsed.completed)
        arrivedAtWaypoint = Boolean(parsed.arrivedAtWaypoint)
        pathPoints = parseStoredTrail(parsed.pathPoints)
      }
      reviewTrail = restoredReview
      reviewWaypoints =
        restoredReview.length > 0 && Array.isArray(parsed.reviewWaypoints)
          ? parsed.reviewWaypoints
              .map((gh) => decodeNavGeohash(gh)?.geohash || '')
              .filter(Boolean)
          : []
      rebuildTrailCaches()
    } catch {
      // ignore malformed storage
    }
  }

  function computeSnapshot() {
    hydrateIfNeeded()
    const currentNowMs = now()
    const model = kalman.predict(currentNowMs)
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

    const hasNextWaypoint = activeIndex + 1 < waypoints.length
    const withinArrivalRadius = Number.isFinite(remainingMeters) && remainingMeters <= arrivalRadiusM
    const arrived = Boolean(arrivedAtWaypoint || completed || withinArrivalRadius)

    let legProgress = 0
    if (arrived) {
      legProgress = 1
    } else if (Number.isFinite(remainingMeters)) {
      legProgress = computeLegProgress(remainingMeters, legStartDistanceM, arrivalRadiusM)
    }

    const approachScore = arrived ? 0 : computeApproachScore(model, targetBearingDeg)
    const color = computeNavigationArrowColor({ approachScore, arrived })
    const fixAgeMs =
      model.lastTimestampMs !== null ? Math.max(0, currentNowMs - model.lastTimestampMs) : Infinity
    const rawMotionHeadingDeg =
      fixAgeMs <= MOTION_STALE_MS
        ? computeMotionHeadingDeg(model, MOTION_HEADING_EXIT_MPS)
        : null
    let motionHeadingDeg = null
    if (rawMotionHeadingDeg === null) {
      motionHeadingActive = false
      smoothedMotionHeadingDeg = null
    } else {
      motionHeadingDeg =
        smoothedMotionHeadingDeg !== null ? smoothedMotionHeadingDeg : rawMotionHeadingDeg
      if (model.speedMps >= MOTION_HEADING_ENTER_MPS) {
        motionHeadingActive = true
      }
    }
    const hasMotionHeading = Boolean(motionHeadingActive && motionHeadingDeg !== null)
    const canUseHeading = Boolean(hasCompass || hasMotionHeading)
    const permissionState = ensureCompassPermissionState()

    let effectiveHeadingDeg = null
    let headingSource = 'north-up'
    if (!preferNorthUp && canUseHeading) {
      if (hasCompass && hasMotionHeading) {
        const span = MOTION_HEADING_FULL_MPS - MOTION_HEADING_EXIT_MPS
        const weight = Math.max(0, Math.min(1, (model.speedMps - MOTION_HEADING_EXIT_MPS) / span))
        effectiveHeadingDeg = blendAnglesDeg(compassHeadingDeg, motionHeadingDeg, weight)
        headingSource = 'compass'
      } else if (hasCompass) {
        effectiveHeadingDeg = compassHeadingDeg
        headingSource = 'compass'
      } else {
        effectiveHeadingDeg = motionHeadingDeg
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
      arrived,
      arrivedAtWaypoint,
      hasNextWaypoint,
      waypoints: waypoints.map((wp) => ({ ...wp })),
      pathPoints: cachedPathPoints,
      pathGeohashes: cachedPathGeohashes,
      reviewTrail: cachedReviewTrail,
      reviewWaypoints: cachedReviewWaypoints,
      hasReviewTrail: reviewTrail.length > 0,
      activeIndex,
      activeWaypoint: activeWaypoint ? { ...activeWaypoint } : null,
      model,
      currentGeohash,
      remainingMeters: Number.isFinite(remainingMeters) ? remainingMeters : null,
      legStartDistanceM,
      legProgress,
      approachScore,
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

  function scheduleTrailPersist() {
    const elapsed = now() - lastTrailPersistMs
    if (pathPoints.length <= 1 || lastTrailPersistMs === 0 || elapsed >= TRAIL_PERSIST_MIN_INTERVAL_MS) {
      persistRoute()
      return
    }
    trailPersistDirty = true
    if (trailPersistTimerId === null) {
      trailPersistTimerId = setTimeout(() => {
        trailPersistTimerId = null
        if (trailPersistDirty) {
          persistRoute()
        }
      }, TRAIL_PERSIST_MIN_INTERVAL_MS)
    }
  }

  function onVisibilityChange() {
    const win = getWindow()
    const visibility = win?.document?.visibilityState
    if (visibility === 'hidden' && active) {
      persistRoute()
      stopPredictTimer()
      detachCompassListeners()
      return
    }
    if (visibility === 'visible' && active && isRiderAllowed()) {
      attachCompassListeners()
      startPredictTimer()
      if (overlayVisible) requestWakeLock()
      stopGpsWatch()
      startGpsWatch()
      requestSingleGpsFix()
    }
  }

  function onPageHide() {
    if (active) {
      persistRoute()
    }
  }

  function applyCompassHeading(heading) {
    if (heading === null || heading === undefined || !Number.isFinite(heading)) {
      return false
    }
    const wasFirstCompass = !hasCompass || compassHeadingDeg === null
    if (wasFirstCompass) {
      compassHeadingDeg = heading
    } else {
      compassHeadingDeg = normalizeAngle360(
        compassHeadingDeg + COMPASS_EMA_ALPHA * shortestAngleDeltaDeg(compassHeadingDeg, heading)
      )
    }
    hasCompass = true
    const currentMs = now()
    if (wasFirstCompass || currentMs - lastCompassEmitMs >= COMPASS_EMIT_MIN_MS) {
      lastCompassEmitMs = currentMs
      emit()
    }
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
    if (
      typeof event.webkitCompassHeading === 'number' &&
      Number.isFinite(event.webkitCompassHeading) &&
      event.webkitCompassHeading >= 0 &&
      (event.webkitCompassAccuracy === undefined ||
        event.webkitCompassAccuracy === null ||
        (Number.isFinite(Number(event.webkitCompassAccuracy)) &&
          Number(event.webkitCompassAccuracy) >= 0))
    ) {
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
          if ((err?.code === 2 || err?.code === 3) && active && isRiderAllowed()) {
            if (typeof nav.geolocation.getCurrentPosition === 'function') {
              try {
                nav.geolocation.getCurrentPosition(
                  (pos) => {
                    if (!pos?.coords || !active || !isRiderAllowed()) return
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
                  () => {},
                  { enableHighAccuracy: false, maximumAge: 30000, timeout: 15000 }
                )
              } catch {
                // ignore
              }
            }
            if (gpsRetryTimerId === null) {
              gpsRetryTimerId = setTimeout(() => {
                gpsRetryTimerId = null
                if (!active || !isRiderAllowed()) return
                stopGpsWatch()
                startGpsWatch()
              }, 2000)
            }
          }
        },
        { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 }
      )
    } catch (err) {
      gpsError = String(err?.message || 'GPS unavailable')
    }
  }

  function stopGpsWatch() {
    if (gpsRetryTimerId !== null) {
      clearTimeout(gpsRetryTimerId)
      gpsRetryTimerId = null
    }
    if (watchId === null) return
    const nav = getNavigator()
    try {
      nav?.geolocation?.clearWatch?.(watchId)
    } catch {
      // ignore
    }
    watchId = null
  }

  function requestSingleGpsFix() {
    const nav = getNavigator()
    if (!nav?.geolocation || typeof nav.geolocation.getCurrentPosition !== 'function') return
    try {
      nav.geolocation.getCurrentPosition(
        (pos) => {
          if (!pos?.coords || !active || !isRiderAllowed()) return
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
        () => {},
        { enableHighAccuracy: true, maximumAge: 0, timeout: 10000 }
      )
    } catch {
      // ignore
    }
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
    if (!pageHideListenerAttached && win?.addEventListener) {
      win.addEventListener('pagehide', onPageHide)
      pageHideListenerAttached = true
    }
  }

  function stopSensors() {
    stopGpsWatch()
    detachCompassListeners()
    stopPredictTimer()
    releaseWakeLock()
    if (trailPersistDirty) {
      persistRoute()
    } else {
      clearTrailPersistTimer()
    }
    const win = getWindow()
    if (visibilityListenerAttached && win?.document?.removeEventListener) {
      win.document.removeEventListener('visibilitychange', onVisibilityChange)
      visibilityListenerAttached = false
    }
    if (pageHideListenerAttached && win?.removeEventListener) {
      win.removeEventListener('pagehide', onPageHide)
      pageHideListenerAttached = false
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

  function getSpeechSynthesisApi() {
    if (options.speechSynthesis !== undefined) return options.speechSynthesis
    return getWindow()?.speechSynthesis || null
  }

  function getUtteranceCtor() {
    if (options.SpeechSynthesisUtterance !== undefined) return options.SpeechSynthesisUtterance
    return getWindow()?.SpeechSynthesisUtterance || null
  }

  function cancelSpeech() {
    const synth = getSpeechSynthesisApi()
    if (!synth || typeof synth.cancel !== 'function') return
    try {
      synth.cancel()
    } catch {
      // ignore
    }
  }

  function primeSpeech() {
    const synth = getSpeechSynthesisApi()
    if (!synth || typeof synth.resume !== 'function') return
    try {
      synth.resume()
    } catch {
      // ignore
    }
  }

  function speakText(text) {
    const clean = String(text || '').trim()
    if (!clean) return false
    const synth = getSpeechSynthesisApi()
    const UtteranceCtor = getUtteranceCtor()
    if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') {
      return false
    }
    try {
      synth.cancel?.()
      const utterance = new UtteranceCtor(clean)
      utterance.lang = getIntlLocale()
      synth.speak(utterance)
      return true
    } catch {
      return false
    }
  }

  function announceWaypointArrival(wp) {
    if (!wp || lastSpokenWaypointId === wp.id) return false
    const message =
      String(wp.arrivalText || '').trim() ||
      (wp.label ? t('map.nav_arrived_at_place', { name: wp.label }) : '')
    if (!message) return false
    lastSpokenWaypointId = wp.id
    return speakText(message)
  }

  function addWaypoint({ geohash, lat, lng, label, arrivalText, placeId } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return null
    const cleanGh = resolveInputGeohash({ geohash, lat, lng })
    if (!cleanGh) return null

    if (completed) {
      waypoints = []
      activeIndex = 0
      completed = false
      arrivedAtWaypoint = false
      lastSpokenWaypointId = ''
      legStartDistanceM = null
      pathPoints = []
      rebuildTrailCaches()
    }

    const wp = {
      id: `wp_${now()}_${nextWpSeq++}`,
      placeId: String(placeId || '').trim(),
      geohash: cleanGh,
      label: String(label || '').trim(),
      arrivalText: String(arrivalText || '').trim(),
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

    if (idx < activeIndex) {
      activeIndex = Math.max(0, activeIndex - 1)
    } else if (activeIndex >= waypoints.length) {
      activeIndex = waypoints.length - 1
    }

    if (removingActive) {
      arrivedAtWaypoint = false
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
    reviewTrail = []
    reviewWaypoints = []
    rebuildTrailCaches()
    if (legStartDistanceM === null) {
      initLegStartDistanceIfNeeded()
    }
    primeSpeech()
    startSensors()
    requestWakeLock()
    persistRoute()
    const snapshot = emit()
    if (snapshot.arrived && snapshot.activeWaypoint) {
      announceWaypointArrival(snapshot.activeWaypoint)
    }
    return snapshot
  }

  function startNavigationWithPoint({ geohash, lat, lng, label, arrivalText, placeId } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return computeSnapshot()
    const cleanGh = resolveInputGeohash({ geohash, lat, lng })
    if (!cleanGh) return computeSnapshot()

    if (completed) {
      waypoints = []
      activeIndex = 0
      completed = false
      arrivedAtWaypoint = false
      lastSpokenWaypointId = ''
      legStartDistanceM = null
      pathPoints = []
      rebuildTrailCaches()
    }

    const lastUnreached = [...waypoints].reverse().find((wp) => !wp.reached)
    if (!lastUnreached || lastUnreached.geohash !== cleanGh) {
      waypoints.push({
        id: `wp_${now()}_${nextWpSeq++}`,
        placeId: String(placeId || '').trim(),
        geohash: cleanGh,
        label: String(label || '').trim(),
        arrivalText: String(arrivalText || '').trim(),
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

  function loadRouteWaypoints(stops = [], { start = true } = {}) {
    hydrateIfNeeded()
    if (!isRiderAllowed()) return computeSnapshot()
    const rawStops = Array.isArray(stops) ? stops : []
    const nextWaypoints = []
    for (const stop of rawStops) {
      if (!stop || typeof stop !== 'object') continue
      const cleanGh = resolveInputGeohash({
        geohash: stop.geohash,
        lat: stop.lat,
        lng: stop.lng
      })
      if (!cleanGh) continue
      nextWaypoints.push({
        id: `wp_${now()}_${nextWpSeq++}`,
        placeId: String(stop.placeId || '').trim(),
        geohash: cleanGh,
        label: String(stop.name || stop.label || '').trim(),
        arrivalText: String(stop.arrivalText || '').trim(),
        reached: false,
        reachedAt: null
      })
    }
    if (nextWaypoints.length === 0) return computeSnapshot()

    cancelSpeech()
    waypoints = nextWaypoints
    activeIndex = 0
    completed = false
    arrivedAtWaypoint = false
    lastSpokenWaypointId = ''
    legStartDistanceM = null
    pathPoints = []
    rebuildTrailCaches()
    initLegStartDistanceIfNeeded()
    persistRoute()
    if (start) {
      return startNavigation()
    }
    return emit()
  }

  function openOverlay() {
    hydrateIfNeeded()
    if (!isRiderAllowed() || waypoints.length === 0) return computeSnapshot()
    active = true
    overlayVisible = true
    reviewTrail = []
    reviewWaypoints = []
    rebuildTrailCaches()
    if (legStartDistanceM === null) {
      initLegStartDistanceIfNeeded()
    }
    primeSpeech()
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
    cancelSpeech()
    stopSensors()
    kalman.reset()
    const keepTrail = computeTrailLengthMeters(pathPoints) >= MIN_REVIEW_TRAIL_METERS
    if (keepTrail) {
      reviewTrail = pathPoints.map((pt) => ({ ...pt }))
    }
    if (completed || keepTrail) {
      reviewWaypoints = waypoints.map((wp) => wp.geohash).filter(Boolean)
    } else {
      reviewWaypoints = []
    }
    waypoints = []
    activeIndex = 0
    active = false
    overlayVisible = false
    completed = false
    arrivedAtWaypoint = false
    lastSpokenWaypointId = ''
    legStartDistanceM = null
    pathPoints = []
    rebuildTrailCaches()
    compassHeadingDeg = null
    hasCompass = false
    motionHeadingActive = false
    smoothedMotionHeadingDeg = null
    preferNorthUp = false
    receivedAbsoluteEvent = false
    lastCompassEmitMs = 0
    continuousArrowAngleDeg = 0
    gpsError = ''
    persistRoute()
    return emit()
  }

  function dismissReviewTrail() {
    hydrateIfNeeded()
    if (reviewTrail.length === 0 && reviewWaypoints.length === 0) return computeSnapshot()
    reviewTrail = []
    reviewWaypoints = []
    rebuildTrailCaches()
    persistRoute()
    return emit()
  }

  function enforceRoleAccess() {
    if (isRiderAllowed()) return computeSnapshot()
    const wasVisible = overlayVisible || watchId !== null || compassListenersAttached || predictIntervalId !== null
    overlayVisible = false
    cancelSpeech()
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

    const rawMotionHeading = computeMotionHeadingDeg(model, MOTION_HEADING_EXIT_MPS)
    if (rawMotionHeading === null) {
      smoothedMotionHeadingDeg = null
    } else if (smoothedMotionHeadingDeg === null) {
      smoothedMotionHeadingDeg = rawMotionHeading
    } else {
      smoothedMotionHeadingDeg = normalizeAngle360(
        smoothedMotionHeadingDeg +
          MOTION_HEADING_EMA_ALPHA * shortestAngleDeltaDeg(smoothedMotionHeadingDeg, rawMotionHeading)
      )
    }

    const activeWp = waypoints[activeIndex]
    const remaining = activeWp
      ? distanceBetweenGeohashesMeters(model.geohash, activeWp.geohash)
      : Infinity
    let justArrived = false

    if (activeWp && !completed && !arrivedAtWaypoint && Number.isFinite(remaining)) {
      if (legStartDistanceM === null) {
        legStartDistanceM = Math.max(remaining, arrivalRadiusM)
      }
      if (remaining <= arrivalRadiusM) {
        activeWp.reached = true
        activeWp.reachedAt = ts
        arrivedAtWaypoint = true
        justArrived = true
        if (activeIndex >= waypoints.length - 1) {
          completed = true
        }
      }
    }

    let appendedTrailPoint = false
    if (active && model.geohash) {
      const lastPt = pathPoints[pathPoints.length - 1]
      if (!lastPt || distanceBetweenGeohashesMeters(lastPt.geohash, model.geohash) >= PATH_MIN_STEP_M) {
        const arrivedNow = Boolean(
          arrivedAtWaypoint || completed || (Number.isFinite(remaining) && remaining <= arrivalRadiusM)
        )
        const targetBearing = activeWp
          ? bearingBetweenGeohashesDeg(model.geohash, activeWp.geohash)
          : null
        const score = arrivedNow ? 0 : computeApproachScore(model, targetBearing)
        const pointColor = computeNavigationArrowColor({
          approachScore: score,
          arrived: arrivedNow
        }).hex
        pathPoints.push(Object.freeze({ geohash: model.geohash, color: pointColor }))
        if (pathPoints.length > MAX_PATH_POINTS) {
          pathPoints.splice(0, pathPoints.length - MAX_PATH_POINTS)
        }
        rebuildPathCaches()
        appendedTrailPoint = true
      }
    }

    if (justArrived) {
      persistRoute()
    } else if (appendedTrailPoint) {
      scheduleTrailPersist()
    }

    if (justArrived && activeWp) {
      announceWaypointArrival(activeWp)
    }

    return emit()
  }

  function advanceToNextWaypoint() {
    hydrateIfNeeded()
    cancelSpeech()
    const currentWp = waypoints[activeIndex]
    if (!currentWp) return computeSnapshot()
    if (!currentWp.reached) {
      currentWp.reached = true
      currentWp.reachedAt = now()
    }
    if (activeIndex + 1 < waypoints.length) {
      activeIndex += 1
      arrivedAtWaypoint = false
      lastSpokenWaypointId = ''
      completed = false
      legStartDistanceM = null
      initLegStartDistanceIfNeeded()
      persistRoute()
      return emit()
    }
    completed = true
    arrivedAtWaypoint = true
    persistRoute()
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
    cancelSpeech()
    stopSensors()
    kalman.reset()
    waypoints = []
    activeIndex = 0
    active = false
    overlayVisible = false
    completed = false
    arrivedAtWaypoint = false
    lastSpokenWaypointId = ''
    legStartDistanceM = null
    pathPoints = []
    reviewTrail = []
    reviewWaypoints = []
    rebuildTrailCaches()
    compassHeadingDeg = null
    hasCompass = false
    motionHeadingActive = false
    smoothedMotionHeadingDeg = null
    preferNorthUp = false
    compassPermissionState = null
    receivedAbsoluteEvent = false
    lastCompassEmitMs = 0
    continuousArrowAngleDeg = 0
    gpsError = ''
    hydrated = false
    nextWpSeq = 1
    clearTrailPersistTimer()
    lastTrailPersistMs = 0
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

  function resumeIfActive() {
    hydrateIfNeeded()
    if (active && waypoints.length > 0 && isRiderAllowed()) {
      startSensors()
    }
    return computeSnapshot()
  }

  return {
    getState: computeSnapshot,
    subscribe,
    addWaypoint,
    removeWaypoint,
    startNavigation,
    startNavigationWithPoint,
    loadRouteWaypoints,
    advanceToNextWaypoint,
    speakArrivalPreview: speakText,
    openOverlay,
    minimizeOverlay,
    resumeIfActive,
    clear,
    dismissReviewTrail,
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
