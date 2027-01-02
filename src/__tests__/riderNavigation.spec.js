// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import localFirst from '../localFirst.js'
import { resetTestEnv } from './testSetup.js'
import {
  DEFAULT_ARRIVAL_RADIUS_M,
  GeoKalmanFilter,
  NAV_GEOHASH_PRECISION,
  bearingBetweenGeohashesDeg,
  bearingToCardinalKey,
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
} from '../core/navigationMath.js'
import { createRiderNavigation, riderNavigation } from '../core/riderNavigation.js'
import { createRiderPlacesStore, riderPlacesStore } from '../core/riderPlacesStore.js'
import { parseJsurl, stringifyJsurl } from '../core/jsurl.js'
import {
  buildPlaceShareUrl,
  buildRouteShareUrl,
  encodePlaceShareHash,
  encodeRouteShareHash,
  parseMapShareHash
} from '../core/riderShareLinks.js'
import { renderAppShellHtml } from '../app/appShellHtml.js'
import { mountAppChrome } from '../app/chrome.js'
import { createRouter } from '../router/index.js'
import { renderMapView } from '../views/MapView.js'
import { mountRiderNavOverlay } from '../views/RiderNavOverlay.js'

describe('Rider Navigation Math & Kalman Filter', () => {
  it('round-trips 9-char geohashes with coordinate clamping/wrapping', () => {
    const gh = toNavGeohash(52.4789, 1.7512)
    expect(gh).toHaveLength(NAV_GEOHASH_PRECISION)
    const decoded = decodeNavGeohash(gh)
    expect(decoded).toBeTruthy()
    expect(decoded.lat).toBeCloseTo(52.4789, 3)
    expect(decoded.lng).toBeCloseTo(1.7512, 3)

    const wrapped = toNavGeohash(95, 190)
    const wrappedDec = decodeNavGeohash(wrapped)
    expect(wrappedDec.lat).toBeLessThanOrEqual(90)
    expect(wrappedDec.lng).toBeCloseTo(-170, 3)

    expect(toNavGeohash(NaN, 0)).toBe('')
    expect(decodeNavGeohash('')).toBeNull()
  })

  it('computes cardinal bearings accurately (N/E/S/W)', () => {
    const origin = toNavGeohash(52.0, 0.0)
    const north = toNavGeohash(52.01, 0.0)
    const east = toNavGeohash(52.0, 0.01)
    const south = toNavGeohash(51.99, 0.0)
    const west = toNavGeohash(52.0, -0.01)

    expect(bearingBetweenGeohashesDeg(origin, north)).toBeCloseTo(0, 0)
    expect(bearingBetweenGeohashesDeg(origin, east)).toBeCloseTo(90, 0)
    expect(bearingBetweenGeohashesDeg(origin, south)).toBeCloseTo(180, 0)
    expect(bearingBetweenGeohashesDeg(origin, west)).toBeCloseTo(270, 0)
  })

  it('computes compass-relative vs North-up arrow angles and unwraps across 0/360', () => {
    expect(computeArrowAngleDeg(90, null)).toBe(90)
    expect(computeArrowAngleDeg(90, undefined)).toBe(90)
    expect(computeArrowAngleDeg(90, 90)).toBe(0)
    expect(computeArrowAngleDeg(10, 350)).toBe(20)
    expect(computeArrowAngleDeg(350, 10)).toBe(340)

    expect(shortestAngleDeltaDeg(350, 10)).toBe(20)
    expect(shortestAngleDeltaDeg(10, 350)).toBe(-20)
    expect(unwrapAngleDeg(350, 10)).toBe(370)
    expect(unwrapAngleDeg(10, 350)).toBe(-10)
  })

  it('maps bearings to 8 cardinal/intercardinal keys', () => {
    expect(bearingToCardinalKey(0)).toBe('n')
    expect(bearingToCardinalKey(359)).toBe('n')
    expect(bearingToCardinalKey(45)).toBe('ne')
    expect(bearingToCardinalKey(90)).toBe('e')
    expect(bearingToCardinalKey(135)).toBe('se')
    expect(bearingToCardinalKey(180)).toBe('s')
    expect(bearingToCardinalKey(225)).toBe('sw')
    expect(bearingToCardinalKey(270)).toBe('w')
    expect(bearingToCardinalKey(315)).toBe('nw')
    expect(bearingToCardinalKey(null)).toBe('')
    expect(bearingToCardinalKey(NaN)).toBe('')
  })

  it('computes tilt-compensated heading and blends angles across 0/360', () => {
    // Flat phone N/E/S/W
    expect(computeTiltCompensatedHeadingDeg({ alpha: 0, beta: 0, gamma: 0 })).toBeCloseTo(0, 1)
    expect(computeTiltCompensatedHeadingDeg({ alpha: 270, beta: 0, gamma: 0 })).toBeCloseTo(90, 1)
    expect(computeTiltCompensatedHeadingDeg({ alpha: 180, beta: 0, gamma: 0 })).toBeCloseTo(180, 1)
    expect(computeTiltCompensatedHeadingDeg({ alpha: 90, beta: 0, gamma: 0 })).toBeCloseTo(270, 1)
    // Landscape screen angle when flat
    expect(
      computeTiltCompensatedHeadingDeg({ alpha: 0, beta: 0, gamma: 0, screenAngle: 90 })
    ).toBeCloseTo(90, 1)
    // Upright handlebar mount (beta = 90°) N/E/S/W
    expect(computeTiltCompensatedHeadingDeg({ alpha: 0, beta: 90, gamma: 0 })).toBeCloseTo(0, 1)
    expect(computeTiltCompensatedHeadingDeg({ alpha: 270, beta: 90, gamma: 0 })).toBeCloseTo(90, 1)
    expect(computeTiltCompensatedHeadingDeg({ alpha: 180, beta: 90, gamma: 0 })).toBeCloseTo(180, 1)
    expect(computeTiltCompensatedHeadingDeg({ alpha: 90, beta: 90, gamma: 0 })).toBeCloseTo(270, 1)
    // Invalid alpha
    expect(computeTiltCompensatedHeadingDeg({ alpha: NaN, beta: 90, gamma: 0 })).toBeNull()

    // Tilted roll keeps heading finite and in [0, 360)
    const tilted = computeTiltCompensatedHeadingDeg({ alpha: 30, beta: 60, gamma: 15 })
    expect(tilted).toBeGreaterThanOrEqual(0)
    expect(tilted).toBeLessThan(360)

    // Circular blend across 350° -> 10°
    expect(blendAnglesDeg(350, 10, 0)).toBeCloseTo(350, 5)
    expect(blendAnglesDeg(350, 10, 0.5)).toBeCloseTo(0, 5)
    expect(blendAnglesDeg(350, 10, 1)).toBeCloseTo(10, 5)
  })

  it('computes approach score and colors: blue away, orange towards, green on 15m arrival', () => {
    expect(DEFAULT_ARRIVAL_RADIUS_M).toBe(45)
    expect(computeLegProgress(1000, 1000, 15)).toBe(0)
    expect(computeLegProgress(1200, 1000, 15)).toBe(0)
    expect(computeLegProgress(507.5, 1000, 15)).toBeCloseTo(0.5, 2)
    expect(computeLegProgress(15, 1000, 15)).toBe(1)
    expect(computeLegProgress(10, 1000, 15)).toBe(1)

    // Moving North toward target at bearing 0° -> +1
    expect(computeApproachScore({ initialized: true, vx: 0, vy: 3 }, 0)).toBeCloseTo(1, 3)
    // Moving South away from target at bearing 0° -> -1
    expect(computeApproachScore({ initialized: true, vx: 0, vy: -3 }, 0)).toBeCloseTo(-1, 3)
    // Stationary -> 0
    expect(computeApproachScore({ initialized: true, vx: 0.05, vy: 0.05 }, 0)).toBe(0)

    // computeMotionHeadingDeg shares the same velocity vector & floor
    expect(computeMotionHeadingDeg({ initialized: true, vx: 0, vy: 1 })).toBeCloseTo(0, 1)
    expect(computeMotionHeadingDeg({ initialized: true, vx: 1, vy: 0 })).toBeCloseTo(90, 1)
    expect(computeMotionHeadingDeg({ initialized: true, vx: 0, vy: -1 })).toBeCloseTo(180, 1)
    expect(computeMotionHeadingDeg({ initialized: true, vx: -1, vy: 0 })).toBeCloseTo(270, 1)
    expect(computeMotionHeadingDeg({ initialized: true, vx: 0.1, vy: 0.1 })).toBeNull()
    expect(computeMotionHeadingDeg({ initialized: false, vx: 2, vy: 0 })).toBeNull()

    const away = computeNavigationArrowColor({ approachScore: -1, arrived: false })
    const towards = computeNavigationArrowColor({ approachScore: 1, arrived: false })
    const neutral = computeNavigationArrowColor({ approachScore: 0, arrived: false })
    const arrived = computeNavigationArrowColor({ approachScore: -1, arrived: true })

    expect(away.hex).toBe('#2582f6')
    expect(away.b).toBeGreaterThan(away.r)
    expect(towards.hex).toBe('#ed6803')
    expect(towards.r).toBeGreaterThan(towards.b)
    expect(neutral.hex).toBe('#cbd5e1')
    expect(arrived.hex).toBe('#22c55e')
    expect(arrived.g).toBeGreaterThan(arrived.r)
    expect(arrived.g).toBeGreaterThan(arrived.b)
  })

  it('smooths GPS noise, estimates speed/course, and bounds dead-reckoning prediction', () => {
    const filter = new GeoKalmanFilter({ maxPredictGapSec: 3 })
    const baseLat = 52.478
    const baseLng = 1.75
    const t0 = 1_700_000_000_000
    // Moving ~5 m/s due North (~0.000045 deg lat per second)
    const degPerSec = 5 / 111320
    const jitter = [0.00012, -0.0001, 0.00009, -0.00011, 0.00008, -0.00008]

    let lastRawErrM = 0
    let lastFiltErrM = 0
    for (let i = 0; i < 10; i++) {
      const trueLat = baseLat + i * degPerSec
      const trueLng = baseLng
      const noiseLng = jitter[i % jitter.length]
      const rawGh = toNavGeohash(trueLat, trueLng + noiseLng)
      const trueGh = toNavGeohash(trueLat, trueLng)
      const model = filter.updateFromGeohash(rawGh, {
        timestamp: t0 + i * 1000,
        accuracyMeters: 15
      })
      lastRawErrM = distanceBetweenGeohashesMeters(rawGh, trueGh)
      lastFiltErrM = distanceBetweenGeohashesMeters(model.geohash, trueGh)
    }

    const finalModel = filter.getModel()
    expect(finalModel.initialized).toBe(true)
    expect(lastFiltErrM).toBeLessThan(lastRawErrM)
    expect(finalModel.speedMps).toBeGreaterThan(2)
    expect(finalModel.speedMps).toBeLessThan(9)
    expect(Math.abs(shortestAngleDeltaDeg(finalModel.courseDeg, 0))).toBeLessThan(35)

    // Dead-reckoning caps at maxPredictGapSec (3s)
    const pred3s = filter.predict(t0 + 9000 + 3000)
    const pred30s = filter.predict(t0 + 9000 + 30000)
    expect(pred3s.lat).toBeCloseTo(pred30s.lat, 8)
    expect(pred3s.lng).toBeCloseTo(pred30s.lng, 8)
    expect(pred3s.lat).toBeGreaterThan(finalModel.lat)

    // Single-sample GPS teleport spike (~500m in 1s) is rejected without yanking state
    const spikeGh = toNavGeohash(finalModel.lat + 0.005, finalModel.lng + 0.005)
    const afterSpike = filter.updateFromGeohash(spikeGh, {
      timestamp: t0 + 10000,
      accuracyMeters: 10
    })
    expect(afterSpike.lat).toBeCloseTo(finalModel.lat, 8)
    expect(afterSpike.lng).toBeCloseTo(finalModel.lng, 8)
    expect(afterSpike.speedMps).toBeCloseTo(finalModel.speedMps, 6)
  })
})

describe('Rider Navigation Controller', () => {
  beforeEach(() => {
    resetTestEnv()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('colors arrow orange towards, blue away, green within 15m, and advances manually', () => {
    const storageMap = new Map()
    const mockStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    }
    let clock = 1_700_000_000_000
    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: mockStorage,
      window: null,
      navigator: null,
      now: () => clock
    })

    const startLat = 52.47
    const startLng = 1.75
    const wp1Lat = 52.475 // ~556m North
    const wp1Lng = 1.75
    const wp2Lat = 52.475 // ~556m East of wp1
    const wp2Lng = 1.7582

    nav.addWaypoint({ lat: wp1Lat, lng: wp1Lng, label: 'Stop 1' })
    nav.addWaypoint({ lat: wp2Lat, lng: wp2Lng, label: 'Stop 2' })
    nav.startNavigation()

    // Initial stationary fix -> neutral silver
    let state = nav.handlePositionFix({ lat: startLat, lng: startLng, timestamp: clock })
    expect(state.activeIndex).toBe(0)
    expect(state.arrived).toBe(false)
    expect(state.color.hex).toBe('#cbd5e1')
    expect(state.targetBearingDeg).toBeCloseTo(0, 0)

    // Moving towards wp1 (North at 4 m/s) -> orange
    clock += 2000
    state = nav.handlePositionFix({
      lat: startLat + 0.0002,
      lng: startLng,
      speed: 4,
      heading: 0,
      accuracy: 5,
      timestamp: clock
    })
    expect(state.approachScore).toBeGreaterThan(0.5)
    expect(state.color.hex).toBe('#ed6803')

    // Moving away from wp1 (South at 4 m/s) -> blue
    for (let i = 0; i < 4; i++) {
      clock += 1000
      state = nav.handlePositionFix({
        lat: startLat + 0.0001 - i * 0.00004,
        lng: startLng,
        speed: 4,
        heading: 180,
        accuracy: 5,
        timestamp: clock
      })
    }
    expect(state.approachScore).toBeLessThan(-0.5)
    expect(state.color.hex).toBe('#2582f6')

    // 60m south of wp1 is NOT arrived yet (default threshold is 45m)
    clock += 60000
    state = nav.handlePositionFix({
      lat: wp1Lat - 60 / 111320,
      lng: wp1Lng,
      timestamp: clock,
      accuracy: 5
    })
    expect(state.arrived).toBe(false)

    // Within 45m of wp1 -> turns green and waits for manual advance (does NOT auto-advance)
    clock += 10000
    state = nav.handlePositionFix({ lat: wp1Lat, lng: wp1Lng, timestamp: clock, accuracy: 5 })
    expect(state.arrived).toBe(true)
    expect(state.hasNextWaypoint).toBe(true)
    expect(state.color.hex).toBe('#22c55e')
    expect(state.waypoints[0].reached).toBe(true)
    expect(state.activeIndex).toBe(0)

    vi.advanceTimersByTime(5000)
    expect(nav.getState().activeIndex).toBe(0)
    expect(nav.getState().arrived).toBe(true)

    // Manually advance to wp2
    state = nav.advanceToNextWaypoint()
    expect(state.activeIndex).toBe(1)
    expect(state.arrived).toBe(false)
    expect(state.hasNextWaypoint).toBe(false)
    expect(Math.abs(shortestAngleDeltaDeg(state.targetBearingDeg, 90))).toBeLessThan(2)

    // Arrive at final waypoint -> green & completed, no next waypoint
    clock += 60000
    state = nav.handlePositionFix({ lat: wp2Lat, lng: wp2Lng, timestamp: clock, accuracy: 5 })
    expect(state.arrived).toBe(true)
    expect(state.completed).toBe(true)
    expect(state.hasNextWaypoint).toBe(false)
    expect(state.color.hex).toBe('#22c55e')
    expect(state.waypoints[1].reached).toBe(true)

    nav.reset({ clearSubscribers: true })
  })

  it('uses compass headings when absolute/webkitCompassHeading exists, ignores non-absolute events', () => {
    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => toNavGeohash(52.47, 1.75),
      storage: null,
      window: null,
      navigator: null
    })

    nav.startNavigationWithPoint({ lat: 52.47, lng: 1.76, label: 'East' })
    expect(nav.getState().compassMode).toBe('north-up')
    expect(nav.getState().arrowAngleDeg).toBeCloseTo(90, 0)

    // Non-absolute event is ignored (stays North-up)
    expect(nav.handleCompassEvent({ absolute: false, alpha: 90 })).toBe(false)
    expect(nav.getState().compassMode).toBe('north-up')

    // iOS webkitCompassHeading activates compass mode
    expect(nav.handleCompassEvent({ webkitCompassHeading: 90 })).toBe(true)
    expect(nav.getState().compassMode).toBe('compass')
    expect(Math.abs(shortestAngleDeltaDeg(nav.getState().arrowAngleDeg, 0))).toBeLessThan(1)

    // Android absolute event updates heading smoothly
    expect(nav.handleCompassEvent({ absolute: true, alpha: 180 })).toBe(true)
    expect(nav.getState().hasCompass).toBe(true)
    expect(nav.getState().compassHeadingDeg).toBeGreaterThan(90)

    nav.reset({ clearSubscribers: true })
  })

  it('accepts deviceorientationabsolute without explicit absolute:true and handles iOS permission re-attach', async () => {
    const listeners = new Map()
    const requestPermission = vi.fn().mockResolvedValue('granted')
    const mockWin = {
      DeviceOrientationEvent: { requestPermission },
      screen: { orientation: { angle: 0 } },
      addEventListener: vi.fn((type, fn) => {
        listeners.set(type, fn)
      }),
      removeEventListener: vi.fn((type) => {
        listeners.delete(type)
      })
    }

    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => toNavGeohash(52.47, 1.75),
      storage: null,
      window: mockWin,
      navigator: null
    })

    expect(nav.getState().compassPermissionState).toBe('prompt')
    nav.startNavigationWithPoint({ lat: 52.475, lng: 1.75, label: 'North' })
    expect(mockWin.addEventListener).toHaveBeenCalledWith(
      'deviceorientationabsolute',
      expect.any(Function),
      true
    )

    mockWin.addEventListener.mockClear()
    const res = await nav.requestCompassPermissionIfNeeded()
    expect(res).toBe('granted')
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(nav.getState().compassPermissionState).toBe('granted')
    expect(mockWin.removeEventListener).toHaveBeenCalledWith(
      'deviceorientationabsolute',
      expect.any(Function),
      true
    )
    expect(mockWin.addEventListener).toHaveBeenCalledWith(
      'deviceorientationabsolute',
      expect.any(Function),
      true
    )

    // deviceorientationabsolute with absolute: undefined still activates compass
    const absHandler = listeners.get('deviceorientationabsolute')
    expect(absHandler({ type: 'deviceorientationabsolute', alpha: 270, beta: 90, gamma: 0 })).toBe(
      true
    )
    expect(nav.getState().hasCompass).toBe(true)
    expect(nav.getState().headingSource).toBe('compass')
    expect(nav.getState().compassHeadingDeg).toBeCloseTo(90, 0)

    nav.reset({ clearSubscribers: true })
  })

  it('uses Kalman motion heading-up while riding without a compass and blends smoothly when compass is active', () => {
    let clock = 1_700_000_000_000
    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: null,
      window: null,
      navigator: null,
      now: () => clock
    })

    // Target is due East
    nav.startNavigationWithPoint({ lat: 52.47, lng: 1.77, label: 'East' })

    // Move steadily North at ~4 m/s (above MOTION_HEADING_MIN_MPS = 1.8 and FULL = 3.5)
    for (let i = 0; i < 6; i++) {
      nav.handlePositionFix({
        lat: 52.47 + (i * 4) / 111320,
        lng: 1.75,
        speed: 4,
        heading: 0,
        accuracy: 5,
        timestamp: clock
      })
      clock += 1000
    }

    let state = nav.getState()
    expect(state.hasCompass).toBe(false)
    expect(state.headingSource).toBe('motion')
    expect(state.canUseHeading).toBe(true)
    expect(Math.abs(shortestAngleDeltaDeg(state.effectiveHeadingDeg, 0))).toBeLessThan(10)

    // Single-toggle flips to north-up
    state = nav.toggleHeadingMode()
    expect(state.preferNorthUp).toBe(true)
    expect(state.headingSource).toBe('north-up')

    // Toggle back to heading mode
    state = nav.toggleHeadingMode()
    expect(state.preferNorthUp).toBe(false)
    expect(state.headingSource).toBe('motion')

    // When compass is also active (heading = 90°), fast motion (course ~0°) blends heading toward courseDeg
    nav.handleCompassEvent({ webkitCompassHeading: 90 })
    state = nav.getState()
    expect(state.hasCompass).toBe(true)
    expect(state.headingSource).toBe('compass')
    expect(Math.abs(shortestAngleDeltaDeg(state.effectiveHeadingDeg, state.model.courseDeg))).toBeLessThan(15)

    nav.reset({ clearSubscribers: true })
  })

  it('points relative to handlebar travel vector from position-only fixes at slow speed and falls back to N/S/E/W when stationary', () => {
    let clock = 1_700_000_000_000
    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: null,
      window: null,
      navigator: null,
      now: () => clock
    })

    const baseLat = 52.47
    const baseLng = 1.75
    const metersPerDegLng = 111320 * Math.cos((baseLat * Math.PI) / 180)
    const metersPerDegLat = 111320

    // Target is ~2 km due East
    nav.startNavigationWithPoint({
      lat: baseLat,
      lng: baseLng + 2000 / metersPerDegLng,
      label: 'East Target'
    })

    // Position-only fixes (no speed/heading, no compass) moving East at ~1.0 m/s
    for (let i = 0; i < 8; i++) {
      nav.handlePositionFix({
        lat: baseLat,
        lng: baseLng + i / metersPerDegLng,
        accuracy: 5,
        timestamp: clock
      })
      clock += 1000
    }
    clock -= 1000
    let state = nav.getState()
    expect(state.hasCompass).toBe(false)
    expect(state.model.speedMps).toBeLessThan(1.8)
    expect(state.headingSource).toBe('motion')
    expect(state.approachScore).toBeGreaterThan(0.5)
    // Heading East toward target due East -> arrow points straight up (~0°)
    expect(Math.abs(shortestAngleDeltaDeg(state.arrowAngleDeg, 0))).toBeLessThan(15)

    // Turn North at ~1.0 m/s while target is still due East -> arrow points right (~90°)
    const turnLng = baseLng + 7 / metersPerDegLng
    for (let i = 1; i <= 12; i++) {
      clock += 1000
      nav.handlePositionFix({
        lat: baseLat + i / metersPerDegLat,
        lng: turnLng,
        accuracy: 5,
        timestamp: clock
      })
    }
    state = nav.getState()
    expect(state.headingSource).toBe('motion')
    expect(Math.abs(shortestAngleDeltaDeg(state.arrowAngleDeg, 90))).toBeLessThan(20)

    // Turn West (away from East target) at ~1.0 m/s -> arrow points behind (~180°) & blue
    const westLat = baseLat + 12 / metersPerDegLat
    for (let i = 1; i <= 12; i++) {
      clock += 1000
      nav.handlePositionFix({
        lat: westLat,
        lng: turnLng - i / metersPerDegLng,
        accuracy: 5,
        timestamp: clock
      })
    }
    state = nav.getState()
    expect(state.headingSource).toBe('motion')
    expect(state.approachScore).toBeLessThan(-0.4)
    expect(Math.abs(shortestAngleDeltaDeg(state.arrowAngleDeg, 180))).toBeLessThan(25)

    // Advance clock > 10s without new GPS fix -> falls back to north-up (East = 90°)
    clock += 12000
    state = nav.getState()
    expect(state.headingSource).toBe('north-up')
    expect(state.effectiveHeadingDeg).toBeNull()
    expect(Math.abs(shortestAngleDeltaDeg(state.arrowAngleDeg, 90))).toBeLessThan(5)

    // Resume moving West, then stop with stationary fixes -> falls back to north-up
    const stoppedLng = turnLng - 12 / metersPerDegLng
    for (let i = 1; i <= 10; i++) {
      clock += 1000
      nav.handlePositionFix({
        lat: westLat,
        lng: stoppedLng,
        accuracy: 5,
        timestamp: clock
      })
    }
    state = nav.getState()
    expect(state.model.speedMps).toBeLessThan(0.25)
    expect(state.headingSource).toBe('north-up')
    expect(state.effectiveHeadingDeg).toBeNull()

    nav.reset({ clearSubscribers: true })
  })
})

describe('Rider Navigation Map, Fullscreen Overlay & Top Bar Integration', () => {
  beforeEach(() => {
    resetTestEnv()
    window.history.replaceState({}, '', '/map')
  })

  it('offers Show arrow and Add waypoint on map click, minimizes on double-tap/dblclick, and restricts to riders', () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    localFirst.setCustomerLocation({ geohash: toNavGeohash(52.47, 1.75), radiusKm: 15 })

    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)

    const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
    mountAppChrome(root, app)

    const outlet = root.querySelector('#router-outlet')
    const cleanupMap = renderMapView(outlet, app)

    const mapCanvas = root.querySelector('[data-testid="rider-shop-map-canvas"]')
    const overlay = root.querySelector('[data-testid="rider-nav-overlay"]')
    const arrowEl = root.querySelector('[data-testid="rider-nav-arrow"]')
    const topArrowIcon = root.querySelector('[data-testid="nav-arrow-icon"]')
    const jobsIcon = root.querySelector('[data-testid="nav-jobs-icon"]')
    const mapIcon = root.querySelector('[data-testid="nav-map-icon"]')
    const addJobIcon = root.querySelector('[data-testid="btn-new-job"]')

    expect(overlay.hidden).toBe(true)
    expect(topArrowIcon.hidden).toBe(true)

    // Click map as rider -> popup with Add waypoint & Show arrow
    const popup1 = mapCanvas._openNavPopupAt(52.475, 1.75, 'North Stop')
    expect(popup1).toBeTruthy()
    expect(popup1.querySelector('[data-testid="map-nav-start-arrow"]')).toBeTruthy()
    expect(popup1.querySelector('[data-testid="map-nav-add-waypoint"]')).toBeTruthy()

    // Add first waypoint
    popup1.querySelector('[data-testid="map-nav-add-waypoint"]').click()
    const wpBar = root.querySelector('[data-testid="map-nav-waypoints-bar"]')
    expect(wpBar.hidden).toBe(false)
    expect(root.querySelector('[data-testid="map-nav-wp-chip-0"]').textContent).toContain('North Stop')

    // Click map again -> add & show arrow opens fullscreen arrow overlay
    const popup2 = mapCanvas._openNavPopupAt(52.475, 1.76, 'East Stop')
    expect(popup2.querySelector('[data-testid="map-nav-start-arrow"]').textContent).toBe(
      'Add & show arrow'
    )
    popup2.querySelector('[data-testid="map-nav-start-arrow"]').click()

    expect(overlay.hidden).toBe(false)
    expect(arrowEl).toBeTruthy()
    expect(overlay.querySelectorAll('svg').length).toBe(1)
    const arrowPath = arrowEl.querySelector('path')
    expect(arrowPath.getAttribute('fill')).toBe('none')
    expect(arrowPath.getAttribute('stroke')).toBe('currentColor')
    expect(topArrowIcon.hidden).toBe(true)
    expect(document.body.classList.contains('rider-nav-fullscreen-open')).toBe(true)
    expect(root.querySelectorAll('.map-nav-waypoint-chip').length).toBe(2)

    // In North-up mode (no compass), direction label shows underneath the arrow
    const dirLabel = root.querySelector('[data-testid="rider-nav-direction-label"]')
    expect(dirLabel).toBeTruthy()
    expect(dirLabel.hidden).toBe(false)
    expect(dirLabel.textContent).toBe('North')
    expect(dirLabel.getAttribute('data-cardinal')).toBe('n')

    // Once built-in compass activates, direction label hides
    riderNavigation.handleCompassEvent({ webkitCompassHeading: 90 })
    expect(dirLabel.hidden).toBe(true)
    expect(dirLabel.textContent).toBe('')

    // Double-click minimizes arrow to top bar icon alongside bike, map, and add job
    overlay.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    expect(overlay.hidden).toBe(true)
    expect(document.body.classList.contains('rider-nav-fullscreen-open')).toBe(false)
    expect(topArrowIcon.hidden).toBe(false)
    expect(jobsIcon.style.display).toBe('')
    expect(mapIcon.style.display).toBe('')
    expect(addJobIcon).toBeTruthy()

    // Clicking top arrow icon from another route re-opens fullscreen arrow
    window.history.replaceState({}, '', '/jobs')
    window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: { path: '/jobs' } }))
    topArrowIcon.click()
    expect(overlay.hidden).toBe(false)
    expect(topArrowIcon.hidden).toBe(true)

    // Touch double-tap also minimizes the overlay
    const makeTouchUp = () => {
      const evt = new Event('pointerup', { bubbles: true, cancelable: true })
      Object.defineProperty(evt, 'pointerType', { value: 'touch' })
      Object.defineProperty(evt, 'clientX', { value: 120 })
      Object.defineProperty(evt, 'clientY', { value: 120 })
      return evt
    }
    overlay.dispatchEvent(makeTouchUp())
    overlay.dispatchEvent(makeTouchUp())
    expect(overlay.hidden).toBe(true)
    expect(topArrowIcon.hidden).toBe(false)

    // Switching to workshop role keeps the map, overlay, top arrow icon, waypoint bar, and map nav popup available on /map
    topArrowIcon.click()
    expect(overlay.hidden).toBe(false)
    localFirst.setRole('shop', { displayName: 'Workshop Owner' })
    expect(overlay.hidden).toBe(false)
    expect(wpBar.hidden).toBe(false)
    expect(mapCanvas._openNavPopupAt(52.48, 1.75, 'Workshop Stop')).toBeTruthy()
    expect(riderNavigation.getState().overlayVisible).toBe(true)
    overlay.dispatchEvent(makeTouchUp())
    overlay.dispatchEvent(makeTouchUp())
    expect(overlay.hidden).toBe(true)
    expect(topArrowIcon.hidden).toBe(false)

    cleanupMap()
    root.remove()
  })

  it('single-taps to switch between compass and North-up mode while double-tap minimizes without toggling', () => {
    vi.useFakeTimers()
    try {
      localFirst.setRole('customer', { displayName: 'Alex Rider' })
      localFirst.setCustomerLocation({ geohash: toNavGeohash(52.47, 1.75), radiusKm: 15 })

      const root = document.createElement('div')
      root.innerHTML = renderAppShellHtml()
      document.body.appendChild(root)

      const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
      mountAppChrome(root, app)

      const overlay = root.querySelector('[data-testid="rider-nav-overlay"]')
      const dirLabel = root.querySelector('[data-testid="rider-nav-direction-label"]')
      const compassBtn = root.querySelector('[data-testid="rider-nav-enable-compass"]')

      riderNavigation.startNavigationWithPoint({ lat: 52.475, lng: 1.75, label: 'North' })
      riderNavigation.handleCompassEvent({ webkitCompassHeading: 90 })
      expect(overlay.hidden).toBe(false)
      expect(compassBtn.hidden).toBe(true)
      expect(riderNavigation.getState().headingSource).toBe('compass')
      expect(dirLabel.hidden).toBe(true)

      // Single mouse click toggles to North-up after debounce
      overlay.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }))
      expect(riderNavigation.getState().headingSource).toBe('compass')
      vi.advanceTimersByTime(300)
      expect(riderNavigation.getState().preferNorthUp).toBe(true)
      expect(riderNavigation.getState().headingSource).toBe('north-up')
      expect(dirLabel.hidden).toBe(false)
      expect(dirLabel.textContent).toBe('North')

      // Single touch tap toggles back to compass
      const makeTouchUp = () => {
        const evt = new Event('pointerup', { bubbles: true, cancelable: true })
        Object.defineProperty(evt, 'pointerType', { value: 'touch' })
        Object.defineProperty(evt, 'clientX', { value: 100 })
        Object.defineProperty(evt, 'clientY', { value: 100 })
        return evt
      }
      overlay.dispatchEvent(makeTouchUp())
      vi.advanceTimersByTime(300)
      expect(riderNavigation.getState().preferNorthUp).toBe(false)
      expect(riderNavigation.getState().headingSource).toBe('compass')
      expect(dirLabel.hidden).toBe(true)

      // Touch double-tap minimizes without toggling preferNorthUp
      overlay.dispatchEvent(makeTouchUp())
      vi.advanceTimersByTime(100)
      overlay.dispatchEvent(makeTouchUp())
      vi.advanceTimersByTime(400)
      expect(overlay.hidden).toBe(true)
      expect(riderNavigation.getState().preferNorthUp).toBe(false)

      root.remove()
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows Enable compass button when iOS permission is prompt and hides after granting', async () => {
    const origCtor = window.DeviceOrientationEvent
    const requestPermission = vi.fn().mockResolvedValue('granted')
    window.DeviceOrientationEvent = { requestPermission }
    try {
      localFirst.setRole('customer', { displayName: 'Alex Rider' })
      localFirst.setCustomerLocation({ geohash: toNavGeohash(52.47, 1.75), radiusKm: 15 })

      const root = document.createElement('div')
      root.innerHTML = renderAppShellHtml()
      document.body.appendChild(root)

      const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
      mountAppChrome(root, app)

      const overlay = root.querySelector('[data-testid="rider-nav-overlay"]')
      const compassBtn = root.querySelector('[data-testid="rider-nav-enable-compass"]')

      riderNavigation.startNavigationWithPoint({ lat: 52.475, lng: 1.75, label: 'North' })
      expect(overlay.hidden).toBe(false)
      expect(compassBtn.hidden).toBe(false)

      compassBtn.click()
      await new Promise((resolve) => setTimeout(resolve, 0))

      expect(requestPermission).toHaveBeenCalledTimes(1)
      expect(compassBtn.hidden).toBe(true)
      expect(overlay.hidden).toBe(false)

      root.remove()
    } finally {
      window.DeviceOrientationEvent = origCtor
    }
  })

  it('shows Next waypoint and Close when green within 15m, and Close-only at final waypoint', () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })

    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)

    const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
    mountAppChrome(root, app)

    const overlay = root.querySelector('[data-testid="rider-nav-overlay"]')
    const arrowEl = root.querySelector('[data-testid="rider-nav-arrow"]')
    const topArrowIcon = root.querySelector('[data-testid="nav-arrow-icon"]')
    const arrivalActions = root.querySelector('[data-testid="rider-nav-arrival-actions"]')
    const nextBtn = root.querySelector('[data-testid="rider-nav-next-waypoint"]')
    const closeBtn = root.querySelector('[data-testid="rider-nav-close"]')

    const wp1 = { lat: 52.475, lng: 1.75 }
    const wp2 = { lat: 52.475, lng: 1.7582 }
    riderNavigation.addWaypoint({ ...wp1, label: 'Stop 1' })
    riderNavigation.addWaypoint({ ...wp2, label: 'Stop 2' })
    riderNavigation.startNavigation()

    expect(arrivalActions.hidden).toBe(true)

    // Arrive within 15m of Stop 1 -> green + Next waypoint & Close
    const t0 = Date.now()
    riderNavigation.handlePositionFix({ lat: wp1.lat, lng: wp1.lng, accuracy: 5, timestamp: t0 })
    expect(arrowEl.getAttribute('data-color')).toBe('#22c55e')
    expect(arrivalActions.hidden).toBe(false)
    expect(nextBtn.hidden).toBe(false)
    expect(closeBtn.hidden).toBe(false)

    // Click Next waypoint -> advances to Stop 2, hides arrival actions
    nextBtn.click()
    expect(riderNavigation.getState().activeIndex).toBe(1)
    expect(arrivalActions.hidden).toBe(true)
    expect(overlay.hidden).toBe(false)

    // Arrive at final Stop 2 -> green + Close only
    riderNavigation.handlePositionFix({
      lat: wp2.lat,
      lng: wp2.lng,
      accuracy: 5,
      timestamp: t0 + 120000
    })
    expect(arrowEl.getAttribute('data-color')).toBe('#22c55e')
    expect(arrivalActions.hidden).toBe(false)
    expect(nextBtn.hidden).toBe(true)
    expect(closeBtn.hidden).toBe(false)

    // Click Close -> clears navigation and hides overlay & top bar icon
    closeBtn.click()
    expect(overlay.hidden).toBe(true)
    expect(topArrowIcon.hidden).toBe(true)
    expect(riderNavigation.getState().waypoints.length).toBe(0)

    root.remove()
  })

  it('stores saved places and routes with live enrichment and enforces rider-only access', () => {
    const storageMap = new Map()
    const mockStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    }
    let allowed = true
    const store = createRiderPlacesStore({
      isRiderAllowed: () => allowed,
      storage: mockStorage
    })

    const p1 = store.savePlace({
      lat: 52.475,
      lng: 1.75,
      name: 'Harbour Cafe',
      arrivalText: 'Lock up by the patio'
    })
    const p2 = store.savePlace({
      lat: 52.48,
      lng: 1.76,
      name: 'Bike Stand',
      arrivalText: 'Take the side alley'
    })
    expect(store.getPlaces()).toHaveLength(2)

    const route = store.saveRoute({
      name: 'Morning Loop',
      stops: [p1.id, p2.id]
    })
    expect(route.stops.map((s) => s.name)).toEqual(['Harbour Cafe', 'Bike Stand'])

    // Editing a place live-enriches the saved route
    store.savePlace({
      id: p1.id,
      geohash: p1.geohash,
      name: 'Seafront Cafe',
      arrivalText: 'Ring the bell on arrival'
    })
    const enrichedRoute = store.getRoutes()[0]
    expect(enrichedRoute.stops[0].name).toBe('Seafront Cafe')
    expect(enrichedRoute.stops[0].arrivalText).toBe('Ring the bell on arrival')

    // Staff role cannot create/delete places or routes
    allowed = false
    expect(store.savePlace({ lat: 52.49, lng: 1.77, name: 'Blocked' })).toBeNull()
    expect(store.deletePlace(p1.id)).toBe(false)
    expect(store.saveRoute({ name: 'Blocked Route', stops: [p1.id] })).toBeNull()
    expect(store.deleteRoute(route.id)).toBe(false)

    // Delete works for riders
    allowed = true
    expect(store.deleteRoute(route.id)).toBe(true)
    expect(store.getRoutes()).toHaveLength(0)
    expect(store.deletePlace(p2.id)).toBe(true)
    expect(store.getPlaces()).toHaveLength(1)

    store.reset({ clearSubscribers: true })
  })

  it('announces arrival text once via speechSynthesis and cancels on advance/close', () => {
    const speak = vi.fn()
    const cancel = vi.fn()
    const resume = vi.fn()
    class MockUtterance {
      constructor(text) {
        this.text = text
        this.lang = ''
      }
    }

    let clock = 1_700_000_000_000
    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: null,
      window: null,
      navigator: null,
      speechSynthesis: { speak, cancel, resume },
      SpeechSynthesisUtterance: MockUtterance,
      now: () => clock
    })

    const wp1 = { lat: 52.475, lng: 1.75 }
    const wp2 = { lat: 52.48, lng: 1.76 }
    const wp3 = { lat: 52.485, lng: 1.77 }
    nav.loadRouteWaypoints(
      [
        { ...wp1, name: 'Cafe', arrivalText: 'Park next to the blue door' },
        { ...wp2, name: 'Pier', arrivalText: '' },
        { ...wp3, name: '', arrivalText: '' }
      ],
      { start: true }
    )
    expect(resume).toHaveBeenCalled()

    // Arrive at wp1 -> speaks custom arrivalText once
    nav.handlePositionFix({ ...wp1, accuracy: 5, timestamp: clock })
    expect(speak).toHaveBeenCalledTimes(1)
    expect(speak.mock.calls[0][0].text).toBe('Park next to the blue door')

    // Subsequent fix inside 15m does not re-speak
    clock += 2000
    nav.handlePositionFix({ ...wp1, accuracy: 5, timestamp: clock })
    expect(speak).toHaveBeenCalledTimes(1)

    // Advance cancels speech
    cancel.mockClear()
    nav.advanceToNextWaypoint()
    expect(cancel).toHaveBeenCalled()

    // Arrive at wp2 (label only, no custom text) -> speaks fallback "Arrived at Pier"
    clock += 60000
    nav.handlePositionFix({ ...wp2, accuracy: 5, timestamp: clock })
    expect(speak).toHaveBeenCalledTimes(2)
    expect(speak.mock.calls[1][0].text).toBe('Arrived at Pier')

    // Arrive at wp3 (no label, no custom text) -> silent
    nav.advanceToNextWaypoint()
    clock += 60000
    nav.handlePositionFix({ ...wp3, accuracy: 5, timestamp: clock })
    expect(speak).toHaveBeenCalledTimes(2)

    // Close cancels speech
    cancel.mockClear()
    nav.clear()
    expect(cancel).toHaveBeenCalled()

    nav.reset({ clearSubscribers: true })
  })

  it('saves named places, joins them into a named route, rides with arrival note & TTS, and hides panel for staff', () => {
    const origSynth = window.speechSynthesis
    const origUtt = window.SpeechSynthesisUtterance
    const speak = vi.fn()
    const cancel = vi.fn()
    class MockUtterance {
      constructor(text) {
        this.text = text
        this.lang = ''
      }
    }
    window.speechSynthesis = { speak, cancel, resume: vi.fn() }
    window.SpeechSynthesisUtterance = MockUtterance

    try {
      localFirst.setRole('customer', { displayName: 'Alex Rider' })
      localFirst.setCustomerLocation({ geohash: toNavGeohash(52.47, 1.75), radiusKm: 15 })

      const root = document.createElement('div')
      root.innerHTML = renderAppShellHtml()
      document.body.appendChild(root)

      const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
      mountAppChrome(root, app)
      const outlet = root.querySelector('#router-outlet')
      const cleanupMap = renderMapView(outlet, app)

      const mapCanvas = root.querySelector('[data-testid="rider-shop-map-canvas"]')
      const panel = root.querySelector('[data-testid="map-places-routes-panel"]')
      const overlay = root.querySelector('[data-testid="rider-nav-overlay"]')
      const arrivalNote = root.querySelector('[data-testid="rider-nav-arrival-note"]')
      expect(panel.hidden).toBe(true)
      expect(root.querySelector('[data-testid="map-saved-places-list"]')).toBeNull()
      expect(root.querySelector('[data-testid="map-saved-routes-list"]')).toBeNull()
      expect(root.querySelector('[data-testid="map-saved-trails-list"]')).toBeNull()

      // Click map -> Save place #1
      const p1Popup = mapCanvas._openNavPopupAt(52.475, 1.75, '')
      p1Popup.querySelector('[data-testid="map-nav-save-place"]').click()
      root.querySelector('[data-testid="map-place-name-input"]').value = 'Harbour Cafe'
      root.querySelector('[data-testid="map-place-arrival-text-input"]').value = 'Coffee time!'
      root.querySelector('[data-testid="map-place-save-btn"]').click()

      // Click map -> Save place #2
      const p2Popup = mapCanvas._openNavPopupAt(52.48, 1.76, '')
      p2Popup.querySelector('[data-testid="map-nav-save-place"]').click()
      root.querySelector('[data-testid="map-place-name-input"]').value = 'Bike Shed'
      root.querySelector('[data-testid="map-place-arrival-text-input"]').value = 'Lock inside'
      root.querySelector('[data-testid="map-place-save-btn"]').click()

      expect(panel.hidden).toBe(false)
      expect(root.querySelectorAll('[data-testid="map-saved-place-card"]').length).toBe(2)
      expect(root.querySelector('[data-testid="map-saved-routes-list"]')).toBeNull()
      expect(root.querySelector('[data-testid="map-saved-trails-list"]')).toBeNull()

      // Join both saved places into a route & save it
      root.querySelector('[data-testid="map-place-add-to-route-0"]').click()
      root.querySelector('[data-testid="map-place-add-to-route-1"]').click()
      const routeNameInput = root.querySelector('[data-testid="map-route-name-input"]')
      routeNameInput.value = 'Coffee Run'
      routeNameInput.dispatchEvent(new Event('input', { bubbles: true }))
      root.querySelector('[data-testid="map-route-save-btn"]').click()

      const routeCards = root.querySelectorAll('[data-testid="map-saved-route-card"]')
      expect(routeCards.length).toBe(1)
      expect(root.querySelector('[data-testid="map-saved-trails-list"]')).toBeNull()
      expect(routeCards[0].textContent).toContain('Coffee Run')
      expect(routeCards[0].textContent).toContain('Harbour Cafe → Bike Shed')

      // Ride the saved route -> arrive at Stop 1 -> shows arrival note + speaks TTS
      root.querySelector('[data-testid="map-route-start-0"]').click()
      expect(overlay.hidden).toBe(false)
      const firstStop = riderPlacesStore.getRoutes()[0].stops[0]
      riderNavigation.handlePositionFix({
        geohash: firstStop.geohash,
        accuracy: 5,
        timestamp: Date.now()
      })
      expect(arrivalNote.hidden).toBe(false)
      expect(arrivalNote.textContent).toContain('Harbour Cafe')
      expect(arrivalNote.textContent).toContain('Coffee time!')
      expect(speak).toHaveBeenCalledTimes(1)
      expect(speak.mock.calls[0][0].text).toBe('Coffee time!')

      // Close overlay and switch to workshop role -> map places/routes panel stays visible on /map
      root.querySelector('[data-testid="rider-nav-close"]').click()
      localFirst.setRole('shop', { displayName: 'Workshop Owner' })
      expect(panel.hidden).toBe(false)

      cleanupMap()
      root.remove()
    } finally {
      window.speechSynthesis = origSynth
      window.SpeechSynthesisUtterance = origUtt
    }
  })

  it('persists color-coded path across reloads, resumes GPS on wake, and deletes trail when stopped', () => {
    const storageMap = new Map()
    const mockStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    }
    const docListeners = new Map()
    const mockWin = {
      document: {
        visibilityState: 'visible',
        addEventListener: vi.fn((type, fn) => docListeners.set(type, fn)),
        removeEventListener: vi.fn((type) => docListeners.delete(type))
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }
    const watchPosition = vi.fn().mockReturnValue(1)
    const clearWatch = vi.fn()
    const getCurrentPosition = vi.fn()
    const mockNav = { geolocation: { watchPosition, clearWatch, getCurrentPosition } }

    let clock = 1_700_000_000_000
    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: mockStorage,
      window: mockWin,
      navigator: mockNav,
      now: () => clock
    })

    // Before navigation is active, fixes do not record a trail
    nav.handlePositionFix({ lat: 52.47, lng: 1.75, accuracy: 5, timestamp: clock })
    expect(nav.getState().pathGeohashes).toEqual([])

    nav.addWaypoint({ lat: 52.48, lng: 1.75, label: 'Finish' })
    nav.startNavigation()

    // First active fix records point #1
    clock += 1000
    nav.handlePositionFix({ lat: 52.47, lng: 1.75, accuracy: 5, timestamp: clock })
    expect(nav.getState().pathGeohashes).toHaveLength(1)

    // Sub-8m jitter is ignored
    clock += 1000
    nav.handlePositionFix({ lat: 52.47 + 2 / 111320, lng: 1.75, accuracy: 5, timestamp: clock })
    expect(nav.getState().pathGeohashes).toHaveLength(1)

    // Moving >= 8m towards wp1 (North) records orange point #2
    clock += 2000
    nav.handlePositionFix({
      lat: 52.4702,
      lng: 1.75,
      speed: 4,
      heading: 0,
      accuracy: 5,
      timestamp: clock
    })
    expect(nav.getState().pathGeohashes).toHaveLength(2)
    expect(nav.getState().pathPoints[1].color).toBe('#ed6803')

    // Moving >= 8m away from wp1 (South) records blue point #3
    for (let i = 0; i < 4; i++) {
      clock += 1000
      nav.handlePositionFix({
        lat: 52.47015 - i * 0.00008,
        lng: 1.75,
        speed: 4,
        heading: 180,
        accuracy: 5,
        timestamp: clock
      })
    }
    const afterAway = nav.getState().pathPoints
    expect(afterAway.length).toBeGreaterThanOrEqual(3)
    expect(afterAway[afterAway.length - 1].color).toBe('#2582f6')

    // Arriving at wp1 records green point
    clock += 60000
    nav.handlePositionFix({ lat: 52.48, lng: 1.75, accuracy: 5, timestamp: clock })
    const afterArrive = nav.getState().pathPoints
    expect(afterArrive[afterArrive.length - 1].color).toBe('#22c55e')

    // Persists across reload and resumes GPS watch when resumeIfActive() is called
    const reloadedWatch = vi.fn().mockReturnValue(2)
    const reloadedGetCurrent = vi.fn()
    const reloadedDocListeners = new Map()
    const reloadedWin = {
      document: {
        visibilityState: 'visible',
        addEventListener: vi.fn((type, fn) => reloadedDocListeners.set(type, fn)),
        removeEventListener: vi.fn((type) => reloadedDocListeners.delete(type))
      },
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    }
    const restoredNav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: mockStorage,
      window: reloadedWin,
      navigator: {
        geolocation: {
          watchPosition: reloadedWatch,
          clearWatch: vi.fn(),
          getCurrentPosition: reloadedGetCurrent
        }
      },
      now: () => clock
    })
    expect(restoredNav.getState().pathPoints).toEqual(nav.getState().pathPoints)
    restoredNav.resumeIfActive()
    expect(reloadedWatch).toHaveBeenCalledTimes(1)

    // Waking phone from lock triggers a catch-up getCurrentPosition fix
    reloadedDocListeners.get('visibilitychange')?.()
    expect(reloadedGetCurrent).toHaveBeenCalledTimes(1)

    // Stopping travel preserves the trail for review (including across reloads) until dismissed
    const recordedBeforeClear = restoredNav.getState().pathPoints
    restoredNav.clear()
    expect(restoredNav.getState().active).toBe(false)
    expect(restoredNav.getState().pathPoints).toEqual([])
    expect(restoredNav.getState().reviewTrail).toEqual(recordedBeforeClear)
    expect(restoredNav.getState().hasReviewTrail).toBe(true)
    expect(storageMap.size).toBeGreaterThan(0)

    const reviewReloadedNav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: mockStorage,
      window: reloadedWin,
      navigator: {
        geolocation: {
          watchPosition: vi.fn(),
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn()
        }
      },
      now: () => clock
    })
    expect(reviewReloadedNav.getState().active).toBe(false)
    expect(reviewReloadedNav.getState().waypoints).toEqual([])
    expect(reviewReloadedNav.getState().reviewTrail).toEqual(recordedBeforeClear)
    expect(reviewReloadedNav.getState().hasReviewTrail).toBe(true)

    // Clicking Reviewed removes the trail from memory and storage
    reviewReloadedNav.dismissReviewTrail()
    expect(reviewReloadedNav.getState().reviewTrail).toEqual([])
    expect(reviewReloadedNav.getState().hasReviewTrail).toBe(false)
    expect(storageMap.size).toBe(0)
    restoredNav.reset({ clearSubscribers: true })
    reviewReloadedNav.reset({ clearSubscribers: true })

    // Starting a new route clears any lingering review trail
    nav.loadRouteWaypoints([{ lat: 52.485, lng: 1.76, name: 'New Stop' }], { start: true })
    expect(nav.getState().pathGeohashes).toEqual([])
    expect(nav.getState().reviewTrail).toEqual([])

    // Trails shorter than 50m (1 point or ~25m) are discarded immediately without review
    clock += 1000
    nav.handlePositionFix({ lat: 52.472, lng: 1.752, accuracy: 5, timestamp: clock })
    expect(nav.getState().pathGeohashes).toHaveLength(1)
    nav.clear()
    expect(nav.getState().pathGeohashes).toEqual([])
    expect(nav.getState().reviewTrail).toEqual([])
    expect(nav.getState().hasReviewTrail).toBe(false)
    expect(storageMap.size).toBe(0)

    nav.loadRouteWaypoints([{ lat: 52.485, lng: 1.76, name: 'Nearby Stop' }], { start: true })
    clock += 1000
    nav.handlePositionFix({ lat: 52.472, lng: 1.752, accuracy: 5, timestamp: clock })
    clock += 5000
    nav.handlePositionFix({ lat: 52.472 + 25 / 111320, lng: 1.752, accuracy: 5, timestamp: clock })
    expect(nav.getState().pathGeohashes).toHaveLength(2)
    nav.clear()
    expect(nav.getState().pathGeohashes).toEqual([])
    expect(nav.getState().reviewTrail).toEqual([])
    expect(nav.getState().hasReviewTrail).toBe(false)
    expect(storageMap.size).toBe(0)
    nav.reset({ clearSubscribers: true })

    // Map canvas shows active trail, keeps it for review on Done, and removes on Reviewed
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)
    const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
    mountAppChrome(root, app)
    const outlet = root.querySelector('#router-outlet')
    const cleanupMap = renderMapView(outlet, app)
    const mapCanvas = outlet.querySelector('[data-testid="rider-shop-map-canvas"]')
    const reviewBar = outlet.querySelector('[data-testid="map-review-trail-bar"]')
    const reviewedBtn = outlet.querySelector('[data-testid="map-trail-reviewed-btn"]')
    const closeBtn = root.querySelector('[data-testid="rider-nav-close"]')

    expect(mapCanvas.getAttribute('data-nav-path-count')).toBeNull()
    expect(reviewBar.hidden).toBe(true)

    riderNavigation.startNavigationWithPoint({ lat: 52.48, lng: 1.75, label: 'North' })
    const t0 = Date.now()
    riderNavigation.handlePositionFix({ lat: 52.47, lng: 1.75, accuracy: 5, timestamp: t0 })
    riderNavigation.handlePositionFix({ lat: 52.4705, lng: 1.75, accuracy: 5, timestamp: t0 + 10000 })
    expect(mapCanvas.getAttribute('data-nav-path-count')).toBe('2')

    // Arrive at final waypoint -> action button says "Done"
    riderNavigation.handlePositionFix({ lat: 52.48, lng: 1.75, accuracy: 5, timestamp: t0 + 120000 })
    expect(closeBtn.textContent).toBe('Done')

    // Click Done -> overlay closes, trail stays visible with "Reviewed" button
    closeBtn.click()
    expect(mapCanvas.getAttribute('data-nav-path-count')).toBe('3')
    expect(mapCanvas.getAttribute('data-nav-review-trail-count')).toBe('3')
    expect(reviewBar.hidden).toBe(false)
    expect(reviewedBtn.textContent).toBe('Reviewed')

    // Click Reviewed -> removes review trail and hides bar
    reviewedBtn.click()
    expect(mapCanvas.getAttribute('data-nav-path-count')).toBeNull()
    expect(mapCanvas.getAttribute('data-nav-review-trail-count')).toBeNull()
    expect(reviewBar.hidden).toBe(true)
    expect(riderNavigation.getState().reviewTrail).toEqual([])
    cleanupMap()
    root.remove()
  })

  it('encodes and decodes JSURL share links cleanly and rejects malformed/unsafe inputs', () => {
    const sample = {
      t: 'r',
      n: "Café 'Port' (~north) #1 *test* = Łódź",
      s: [
        { g: 'u134xbf31', n: 'Harbour Café', a: 'Stop & lock!' },
        { g: 'u134xc000', n: 'Pier', a: '' }
      ],
      ok: true,
      no: false,
      nil: null,
      num: 42.5,
      emptyArr: [],
      emptyObj: {}
    }
    const encoded = stringifyJsurl(sample)
    expect(encoded.startsWith('~(')).toBe(true)
    expect(parseJsurl(encoded)).toEqual(sample)
    expect(parseJsurl(`#${encoded}`)).toEqual(sample)
    expect(parseJsurl(encodeURIComponent(encoded))).toEqual(sample)
    const nested = { t: 'r', s: [{ g: 'u134xbf31' }] }
    expect(parseJsurl(stringifyJsurl(nested).slice(0, -3))).toEqual(nested)

    // Malformed inputs return null (never throw)
    expect(parseJsurl('')).toBeNull()
    expect(parseJsurl('not-jsurl')).toBeNull()
    expect(parseJsurl('~(unclosed')).toBeNull()
    expect(parseJsurl('~')).toBeNull()

    // Prototype pollution keys are stripped
    const polluted = parseJsurl("~(__proto__~(polluted~true)~safe~'ok)")
    expect(polluted).toEqual({ safe: 'ok' })
    expect(({}).polluted).toBeUndefined()

    // Place & route share link helpers
    const place = { geohash: 'u134xbf31', name: 'Harbour Cafe', arrivalText: 'Coffee time!' }
    const placeUrl = buildPlaceShareUrl(place, 'https://bikefix.example')
    expect(placeUrl.startsWith('https://bikefix.example/map#~(')).toBe(true)
    expect(parseMapShareHash(encodePlaceShareHash(place))).toEqual({
      type: 'place',
      place
    })

    const route = {
      name: 'Morning Loop',
      stops: [place, { geohash: 'u134xc000', name: 'Bike Shed', arrivalText: '' }]
    }
    const routeUrl = buildRouteShareUrl(route, 'https://bikefix.example')
    expect(routeUrl.startsWith('https://bikefix.example/map#~(')).toBe(true)
    expect(parseMapShareHash(encodeRouteShareHash(route))).toEqual({
      type: 'route',
      route
    })
    expect(parseMapShareHash(encodeRouteShareHash(route).slice(0, -3))).toEqual({
      type: 'route',
      route
    })

    // Unrelated hashes are ignored
    expect(parseMapShareHash('#sync?code=ABC&pass=XYZ')).toBeNull()
    expect(parseMapShareHash('#chat?id=123')).toBeNull()
    expect(parseMapShareHash('#draft?make=Trek')).toBeNull()
  })

  it('copies JSURL share links for places and routes and imports them from #~(...) hash', () => {
    const origClipboard = navigator.clipboard
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true
    })

    try {
      localFirst.setRole('customer', { displayName: 'Alex Rider' })
      localFirst.setCustomerLocation({ geohash: toNavGeohash(52.47, 1.75), radiusKm: 15 })

      const p1 = riderPlacesStore.savePlace({
        lat: 52.475,
        lng: 1.75,
        name: 'Harbour Cafe',
        arrivalText: 'Coffee time!'
      })
      const p2 = riderPlacesStore.savePlace({
        lat: 52.48,
        lng: 1.76,
        name: 'Bike Shed',
        arrivalText: 'Lock inside'
      })
      riderPlacesStore.saveRoute({ name: 'Coffee Run', stops: [p1.id, p2.id] })

      const root = document.createElement('div')
      root.innerHTML = renderAppShellHtml()
      document.body.appendChild(root)
      const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
      mountAppChrome(root, app)
      const outlet = root.querySelector('#router-outlet')
      const cleanupMap = renderMapView(outlet, app)

      // Copy place link
      const copyPlaceBtn = root.querySelector('[data-testid="map-place-copy-link-0"]')
      const editPlaceBtn = root.querySelector('[data-testid="map-place-edit-0"]')
      const deletePlaceBtn = root.querySelector('[data-testid="map-place-delete-0"]')
      expect(copyPlaceBtn.querySelector('svg')).toBeTruthy()
      expect(editPlaceBtn.querySelector('svg')).toBeTruthy()
      expect(editPlaceBtn.getAttribute('aria-label')).toBe('Edit')
      expect(deletePlaceBtn.querySelector('svg')).toBeTruthy()
      expect(deletePlaceBtn.getAttribute('aria-label')).toBe('Delete')
      copyPlaceBtn.click()
      expect(writeText).toHaveBeenCalledTimes(1)
      const copiedPlaceUrl = writeText.mock.calls[0][0]
      expect(copiedPlaceUrl).toContain('/map#~(')
      expect(copyPlaceBtn.classList.contains('is-copied')).toBe(true)
      expect(copyPlaceBtn.getAttribute('aria-label')).toBe('Copied!')
      const placeHash = copiedPlaceUrl.slice(copiedPlaceUrl.indexOf('#'))
      expect(parseMapShareHash(placeHash)).toEqual({
        type: 'place',
        place: { name: 'Harbour Cafe', geohash: p1.geohash, arrivalText: 'Coffee time!' }
      })

      // Copy route link
      const copyRouteBtn = root.querySelector('[data-testid="map-route-copy-link-0"]')
      const deleteRouteBtn = root.querySelector('[data-testid="map-route-delete-0"]')
      expect(copyRouteBtn.querySelector('svg')).toBeTruthy()
      expect(deleteRouteBtn.querySelector('svg')).toBeTruthy()
      expect(deleteRouteBtn.getAttribute('aria-label')).toBe('Delete')
      copyRouteBtn.click()
      expect(writeText).toHaveBeenCalledTimes(2)
      const copiedRouteUrl = writeText.mock.calls[1][0]
      expect(copiedRouteUrl).toContain('/map#~(')
      expect(copyRouteBtn.classList.contains('is-copied')).toBe(true)
      expect(copyRouteBtn.getAttribute('aria-label')).toBe('Copied!')
      const routeHash = copiedRouteUrl.slice(copiedRouteUrl.indexOf('#'))

      cleanupMap()
      outlet.innerHTML = ''
      riderPlacesStore.reset({ clearSubscribers: false })

      // Mount /map with shared route hash -> imports into banner & waypoints bar
      window.history.replaceState({}, '', `/map${routeHash}`)
      const cleanupRouteImport = renderMapView(outlet, app)
      const banner = outlet.querySelector('[data-testid="map-shared-import-banner"]')
      expect(banner).toBeTruthy()
      expect(banner.textContent).toContain('Coffee Run')
      expect(outlet.querySelectorAll('.map-nav-waypoint-chip').length).toBe(2)

      // Save imported route -> persists and clears URL hash
      outlet.querySelector('[data-testid="map-shared-save-btn"]').click()
      expect(riderPlacesStore.getRoutes()).toHaveLength(1)
      expect(window.location.hash).toBe('')
      expect(outlet.querySelector('[data-testid="map-shared-import-banner"]')).toBeNull()
      cleanupRouteImport()
      outlet.innerHTML = ''

      // Mount /map with shared place hash -> banner appears & saves into Saved Places
      window.history.replaceState({}, '', `/map${placeHash}`)
      const cleanupPlaceImport = renderMapView(outlet, app)
      const placeBanner = outlet.querySelector('[data-testid="map-shared-import-banner"]')
      expect(placeBanner).toBeTruthy()
      expect(placeBanner.textContent).toContain('Harbour Cafe')
      expect(placeBanner.textContent).toContain('Coffee time!')
      outlet.querySelector('[data-testid="map-shared-save-btn"]').click()
      expect(riderPlacesStore.getPlaces()).toHaveLength(1)
      expect(window.location.hash).toBe('')
      cleanupPlaceImport()
      outlet.innerHTML = ''

      // Workshop role opening a shared /map link still sees the map and import banner
      localFirst.setRole('shop', { displayName: 'Workshop Owner' })
      window.history.replaceState({}, '', `/map${placeHash}`)
      const cleanupStaff = renderMapView(outlet, app)
      expect(outlet.querySelector('[data-testid="rider-shop-map-canvas"]')).toBeTruthy()
      expect(outlet.querySelector('[data-testid="map-places-routes-panel"]').hidden).toBe(false)
      expect(outlet.querySelector('[data-testid="map-shared-import-banner"]')).toBeTruthy()
      cleanupStaff()

      root.remove()
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        value: origClipboard,
        configurable: true
      })
    }
  })

  it('keeps route name input focused across rapid compass and GPS navigation updates', () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })

    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)

    const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
    mountAppChrome(root, app)
    const outlet = root.querySelector('#router-outlet')
    const cleanupMap = renderMapView(outlet, app)

    riderNavigation.addWaypoint({ lat: 52.475, lng: 1.75, label: 'Stop 1' })
    riderNavigation.addWaypoint({ lat: 52.48, lng: 1.76, label: 'Stop 2' })
    riderNavigation.startNavigation()
    riderNavigation.minimizeOverlay()

    const routeNameInput = outlet.querySelector('[data-testid="map-route-name-input"]')
    expect(routeNameInput).toBeTruthy()
    routeNameInput.focus()
    expect(document.activeElement).toBe(routeNameInput)

    routeNameInput.value = 'Seafront'
    routeNameInput.dispatchEvent(new Event('input', { bubbles: true }))

    // Simulate rapid Firefox deviceorientationabsolute stream + GPS fix ticks
    const t0 = Date.now()
    for (let i = 0; i < 10; i++) {
      riderNavigation.handleCompassEvent({
        type: 'deviceorientationabsolute',
        alpha: (i * 15) % 360,
        beta: 45,
        gamma: 0
      })
    }
    riderNavigation.handlePositionFix({ lat: 52.471, lng: 1.75, accuracy: 5, timestamp: t0 })
    riderNavigation.handlePositionFix({ lat: 52.472, lng: 1.75, accuracy: 5, timestamp: t0 + 2000 })

    // Exact same input element stays focused with typed text intact
    expect(outlet.querySelector('[data-testid="map-route-name-input"]')).toBe(routeNameInput)
    expect(document.activeElement).toBe(routeNameInput)
    expect(routeNameInput.value).toBe('Seafront')

    // Finish typing and save -> uses live waypoints and clears input
    routeNameInput.value = 'Seafront Loop'
    routeNameInput.dispatchEvent(new Event('input', { bubbles: true }))
    outlet.querySelector('[data-testid="map-route-save-btn"]').click()

    const saved = riderPlacesStore.getRoutes()
    expect(saved).toHaveLength(1)
    expect(saved[0].name).toBe('Seafront Loop')
    expect(saved[0].stops.map((s) => s.name)).toEqual(['Stop 1', 'Stop 2'])
    expect(routeNameInput.value).toBe('')

    cleanupMap()
    root.remove()
  })

  it('edits saved routes inline via concertina with click-geohash map pin picking and per-stop TTS text', () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    localFirst.setCustomerLocation({ geohash: toNavGeohash(52.47, 1.75), radiusKm: 15 })

    const p1 = riderPlacesStore.savePlace({
      lat: 52.475,
      lng: 1.75,
      name: 'Harbour Cafe',
      arrivalText: 'Lock outside'
    })
    const p2 = riderPlacesStore.savePlace({
      lat: 52.48,
      lng: 1.76,
      name: 'Pier Gate',
      arrivalText: 'Stop for photos'
    })
    riderPlacesStore.saveRoute({ name: 'Coastal Ride', stops: [p1.id, p2.id] })
    riderPlacesStore.saveRoute({ name: 'Quick Return', stops: [p2.id, p1.id] })

    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)

    const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
    mountAppChrome(root, app)
    const outlet = root.querySelector('#router-outlet')
    const cleanupMap = renderMapView(outlet, app)

    const mapCanvas = outlet.querySelector('[data-testid="rider-shop-map-canvas"]')
    const routeCards = () => outlet.querySelectorAll('[data-testid="map-saved-route-card"]')

    // Edit icon buttons exist with aria-expanded="false"
    const editBtn0 = outlet.querySelector('[data-testid="map-route-edit-0"]')
    const editBtn1 = outlet.querySelector('[data-testid="map-route-edit-1"]')
    expect(editBtn0.querySelector('svg')).toBeTruthy()
    expect(editBtn0.getAttribute('aria-expanded')).toBe('false')
    expect(editBtn1.getAttribute('aria-expanded')).toBe('false')

    // Expand route 0 concertina
    editBtn0.click()
    expect(outlet.querySelectorAll('[data-testid="map-route-editor"]')).toHaveLength(1)
    expect(routeCards()[0].querySelector('[data-testid="map-route-editor"]')).toBeTruthy()
    expect(outlet.querySelector('[data-testid="map-route-edit-0"]').getAttribute('aria-expanded')).toBe('true')
    expect(outlet.querySelector('[data-testid="map-route-edit-name-input"]').value).toBe('Coastal Ride')
    expect(outlet.querySelector('[data-testid="map-route-stop-name-0"]').value).toBe('Harbour Cafe')
    expect(outlet.querySelector('[data-testid="map-route-stop-geohash-0"]').value).toBe(p1.geohash)
    expect(outlet.querySelector('[data-testid="map-route-stop-tts-0"]').value).toBe('Lock outside')
    expect(outlet.querySelector('[data-testid="map-route-stop-tts-1"]').value).toBe('Stop for photos')

    // Clicking edit on route 1 collapses route 0 and expands route 1 (concertina)
    outlet.querySelector('[data-testid="map-route-edit-1"]').click()
    expect(outlet.querySelectorAll('[data-testid="map-route-editor"]')).toHaveLength(1)
    expect(routeCards()[0].querySelector('[data-testid="map-route-editor"]')).toBeNull()
    expect(routeCards()[1].querySelector('[data-testid="map-route-editor"]')).toBeTruthy()
    expect(outlet.querySelector('[data-testid="map-route-edit-0"]').getAttribute('aria-expanded')).toBe('false')
    expect(outlet.querySelector('[data-testid="map-route-edit-1"]').getAttribute('aria-expanded')).toBe('true')

    // Clicking edit on route 1 again collapses it
    outlet.querySelector('[data-testid="map-route-edit-1"]').click()
    expect(outlet.querySelector('[data-testid="map-route-editor"]')).toBeNull()

    // Re-open route 0 and click geohash input -> map enters pin-pick mode
    outlet.querySelector('[data-testid="map-route-edit-0"]').click()
    const ghInput0 = outlet.querySelector('[data-testid="map-route-stop-geohash-0"]')
    const pickHint0 = outlet.querySelector('[data-testid="map-route-stop-pick-hint-0"]')
    expect(pickHint0.hidden).toBe(true)
    ghInput0.click()
    expect(mapCanvas.classList.contains('is-picking-pin')).toBe(true)
    expect(ghInput0.classList.contains('is-picking-pin')).toBe(true)
    expect(pickHint0.hidden).toBe(false)

    // Click map to update stop 0 geohash without opening normal nav popup
    const expectedNewGh = toNavGeohash(52.49, 1.78)
    const popupResult = mapCanvas._openNavPopupAt(52.49, 1.78, '')
    expect(popupResult).toBeNull()
    expect(outlet.querySelector('[data-testid="map-nav-popup"]')).toBeNull()
    expect(ghInput0.value).toBe(expectedNewGh)
    expect(mapCanvas.classList.contains('is-picking-pin')).toBe(false)
    expect(pickHint0.hidden).toBe(true)

    // Edit route name, stop 0 TTS, stop 1 name & TTS, then save
    const routeNameInput = outlet.querySelector('[data-testid="map-route-edit-name-input"]')
    routeNameInput.value = 'Sunset Coastal'
    routeNameInput.dispatchEvent(new Event('input', { bubbles: true }))

    const tts0 = outlet.querySelector('[data-testid="map-route-stop-tts-0"]')
    tts0.value = 'Grab espresso by the quay'
    tts0.dispatchEvent(new Event('input', { bubbles: true }))

    const name1 = outlet.querySelector('[data-testid="map-route-stop-name-1"]')
    name1.value = 'North Pier'
    name1.dispatchEvent(new Event('input', { bubbles: true }))

    const tts1 = outlet.querySelector('[data-testid="map-route-stop-tts-1"]')
    tts1.value = 'Turn around at the lighthouse'
    tts1.dispatchEvent(new Event('input', { bubbles: true }))

    outlet.querySelector('[data-testid="map-route-edit-save-btn"]').click()
    expect(outlet.querySelector('[data-testid="map-route-editor"]')).toBeNull()

    // Saved route retains edits instead of being overwritten by original saved place
    const updatedRoute = riderPlacesStore.getRoutes()[0]
    expect(updatedRoute.name).toBe('Sunset Coastal')
    expect(updatedRoute.stops[0].geohash).toBe(expectedNewGh)
    expect(updatedRoute.stops[0].arrivalText).toBe('Grab espresso by the quay')
    expect(updatedRoute.stops[1].name).toBe('North Pier')
    expect(updatedRoute.stops[1].arrivalText).toBe('Turn around at the lighthouse')

    // Original saved place remains intact
    expect(riderPlacesStore.getPlaceById(p1.id).geohash).toBe(p1.geohash)
    expect(riderPlacesStore.getPlaceById(p1.id).arrivalText).toBe('Lock outside')

    // Clicking Ride loads updated waypoints & TTS texts
    outlet.querySelector('[data-testid="map-route-start-0"]').click()
    const navState = riderNavigation.getState()
    expect(navState.waypoints[0].geohash).toBe(expectedNewGh)
    expect(navState.waypoints[0].arrivalText).toBe('Grab espresso by the quay')
    expect(navState.waypoints[1].label).toBe('North Pier')
    expect(navState.waypoints[1].arrivalText).toBe('Turn around at the lighthouse')
    riderNavigation.clear()

    // Place editor geohash input also supports click-geohash-then-click-map
    outlet.querySelector('[data-testid="map-place-edit-0"]').click()
    const placeGhInput = outlet.querySelector('[data-testid="map-place-geohash-input"]')
    placeGhInput.click()
    expect(mapCanvas.classList.contains('is-picking-pin')).toBe(true)
    const expectedPlaceGh = toNavGeohash(52.477, 1.755)
    expect(mapCanvas._openNavPopupAt(52.477, 1.755, '')).toBeNull()
    expect(placeGhInput.value).toBe(expectedPlaceGh)
    outlet.querySelector('[data-testid="map-place-save-btn"]').click()
    expect(riderPlacesStore.getPlaceById(p1.id).geohash).toBe(expectedPlaceGh)

    cleanupMap()
    root.remove()
  })

  it('centers and zooms map to fit when loading, riding, editing, or importing a place or route', () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    localFirst.setCustomerLocation({ geohash: toNavGeohash(52.47, 1.75), radiusKm: 15 })

    const p1 = riderPlacesStore.savePlace({
      lat: 52.475,
      lng: 1.75,
      name: 'Harbour Cafe'
    })
    const p2 = riderPlacesStore.savePlace({
      lat: 52.495,
      lng: 1.79,
      name: 'North Pier'
    })
    const route = riderPlacesStore.saveRoute({ name: 'Pier Run', stops: [p1.id, p2.id] })
    const b1 = decodeNavGeohash(p1.geohash)
    const b2 = decodeNavGeohash(p2.geohash)
    const c1 = `${b1.lat.toFixed(5)},${b1.lng.toFixed(5)}`
    const c2 = `${b2.lat.toFixed(5)},${b2.lng.toFixed(5)}`

    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)
    const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
    mountAppChrome(root, app)
    const outlet = root.querySelector('#router-outlet')
    const cleanupMap = renderMapView(outlet, app)
    const mapCanvas = outlet.querySelector('[data-testid="rider-shop-map-canvas"]')

    // Load 2-stop route -> fits bounds containing both stops
    outlet.querySelector('[data-testid="map-route-load-0"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(`${c1};${c2}`)

    // Ride route -> fits bounds
    outlet.querySelector('[data-testid="map-route-start-0"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')
    riderNavigation.clear()

    // Edit route -> fits bounds
    outlet.querySelector('[data-testid="map-route-edit-0"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')
    outlet.querySelector('[data-testid="map-route-edit-0"]').click()

    // Go to single place -> centers on point
    outlet.querySelector('[data-testid="map-place-go-0"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(c1)
    riderNavigation.clear()

    // Add place 1 (+ Route) -> point; add place 2 -> expands to bounds
    outlet.querySelector('[data-testid="map-place-add-to-route-0"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
    outlet.querySelector('[data-testid="map-place-add-to-route-1"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(`${c1};${c2}`)
    riderNavigation.clear()

    // Tapping a saved place card centers on that place without starting/editing
    outlet.querySelector('[data-testid="map-saved-place-card"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(c1)
    expect(riderNavigation.getState().waypoints).toHaveLength(0)

    // Tapping a stop inside a saved route centers on that stop; tapping route title frames whole route
    outlet.querySelector('[data-testid="map-route-0-stop-1"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(c2)
    outlet.querySelector('[data-testid="map-route-title-0"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(`${c1};${c2}`)

    // Tapping waypoint chips in the active route bar centers on each waypoint; remove does not recenter
    outlet.querySelector('[data-testid="map-route-load-0"]').click()
    outlet.querySelector('[data-testid="map-nav-wp-chip-0"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(c1)
    outlet.querySelector('[data-testid="map-nav-wp-chip-1"]').click()
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(c2)
    outlet.querySelector('[data-testid="map-nav-remove-wp-0"]').click()
    expect(riderNavigation.getState().waypoints).toHaveLength(1)
    expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(c2)
    riderNavigation.clear()

    // Shared place and route hashes also focus the map
    cleanupMap()
    outlet.innerHTML = ''
    window.history.replaceState({}, '', `/map${encodePlaceShareHash(p1)}`)
    const cleanupPlaceImport = renderMapView(outlet, app)
    expect(
      outlet.querySelector('[data-testid="rider-shop-map-canvas"]').getAttribute('data-focused-mode')
    ).toBe('point')
    cleanupPlaceImport()
    outlet.innerHTML = ''

    window.history.replaceState({}, '', `/map${encodeRouteShareHash(route)}`)
    const cleanupRouteImport = renderMapView(outlet, app)
    expect(
      outlet.querySelector('[data-testid="rider-shop-map-canvas"]').getAttribute('data-focused-mode')
    ).toBe('bounds')
    expect(
      outlet
        .querySelector('[data-testid="rider-shop-map-canvas"]')
        .getAttribute('data-focused-bounds')
    ).toBe(`${c1};${c2}`)
    cleanupRouteImport()
    root.remove()
  })

  it('suspends the active view and background syncs during fullscreen navigation, caches trail arrays, and restores /map on exit', async () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    window.history.replaceState({}, '', '/map')

    const stopFsSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'stopLiveSync')
      .mockImplementation(() => {})
    const stopSharedSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'stopAllSharedJobLiveSyncs')
      .mockImplementation(() => {})
    const stopLanSpy = vi
      .spyOn(localFirst.SyncTargets.LocalLAN, 'stopLiveSync')
      .mockImplementation(() => {})
    const stopInboxSpy = vi
      .spyOn(localFirst, 'stopShopBookingInboxListener')
      .mockImplementation(() => {})

    try {
      const root = document.createElement('div')
      root.innerHTML = renderAppShellHtml()
      document.body.appendChild(root)

      const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
      const outlet = root.querySelector('#router-outlet')
      app.router = createRouter(outlet, app)
      mountAppChrome(root, app)
      await app.router.resolve()

      expect(outlet.querySelector('[data-testid="rider-shop-map-canvas"]')).toBeTruthy()
      expect(app.router.isSuspended()).toBe(false)

      // Start fullscreen navigation -> tears down /map view & stops live syncs
      riderNavigation.startNavigationWithPoint({ lat: 52.48, lng: 1.75, label: 'North' })
      expect(app._navIsolated).toBe(true)
      expect(app.router.isSuspended()).toBe(true)
      expect(outlet.children.length).toBe(0)
      expect(stopFsSpy).toHaveBeenCalledTimes(1)
      expect(stopSharedSpy).toHaveBeenCalledTimes(1)
      expect(stopLanSpy).toHaveBeenCalledTimes(1)
      expect(stopInboxSpy).toHaveBeenCalledTimes(1)
      expect(root.querySelector('[data-testid="rider-nav-overlay"]').hidden).toBe(false)

      // Record >= 50m trail while isolated and verify cached pathPoints reference stays stable
      const t0 = Date.now()
      riderNavigation.handlePositionFix({ lat: 52.47, lng: 1.75, accuracy: 5, timestamp: t0 })
      riderNavigation.handlePositionFix({
        lat: 52.4706,
        lng: 1.75,
        accuracy: 5,
        timestamp: t0 + 10000
      })
      const snap1 = riderNavigation.getState()
      const snap2 = riderNavigation.getState()
      expect(snap1.pathPoints).toHaveLength(2)
      expect(snap2.pathPoints).toBe(snap1.pathPoints)
      expect(snap2.pathGeohashes).toBe(snap1.pathGeohashes)

      // Minimize overlay -> remounts /map cleanly with the recorded trail intact
      riderNavigation.minimizeOverlay()
      expect(app._navIsolated).toBe(false)
      expect(app.router.isSuspended()).toBe(false)
      const remountedCanvas = outlet.querySelector('[data-testid="rider-shop-map-canvas"]')
      expect(remountedCanvas).toBeTruthy()
      expect(remountedCanvas.getAttribute('data-nav-path-count')).toBe('2')

      // Re-open overlay, arrive & click Done -> remounts /map with review trail bar visible
      riderNavigation.openOverlay()
      expect(app.router.isSuspended()).toBe(true)
      expect(outlet.children.length).toBe(0)

      riderNavigation.handlePositionFix({
        lat: 52.48,
        lng: 1.75,
        accuracy: 5,
        timestamp: t0 + 120000
      })
      const closeBtn = root.querySelector('[data-testid="rider-nav-close"]')
      expect(closeBtn.textContent).toBe('Done')
      closeBtn.click()

      expect(app._navIsolated).toBe(false)
      expect(app.router.isSuspended()).toBe(false)
      expect(outlet.querySelector('[data-testid="rider-shop-map-canvas"]')).toBeTruthy()
      expect(outlet.querySelector('[data-testid="map-review-trail-bar"]').hidden).toBe(false)
      expect(
        outlet
          .querySelector('[data-testid="rider-shop-map-canvas"]')
          .getAttribute('data-nav-review-trail-count')
      ).toBe('3')

      app.router.destroy()
      root.remove()
    } finally {
      stopFsSpy.mockRestore()
      stopSharedSpy.mockRestore()
      stopLanSpy.mockRestore()
      stopInboxSpy.mockRestore()
    }
  })

  it('saves, displays, renames, and deletes recorded ride trails from the review bar', () => {
    // Store persistence & role guard
    const storageMap = new Map()
    const mockStorage = {
      getItem: (k) => (storageMap.has(k) ? storageMap.get(k) : null),
      setItem: (k, v) => storageMap.set(k, String(v)),
      removeItem: (k) => storageMap.delete(k)
    }
    let allowed = true
    const store = createRiderPlacesStore({
      isRiderAllowed: () => allowed,
      storage: mockStorage
    })

    const samplePoints = [
      { geohash: toNavGeohash(52.47, 1.75), color: '#cbd5e1' },
      { geohash: toNavGeohash(52.471, 1.75), color: '#ed6803' },
      { geohash: toNavGeohash(52.472, 1.75), color: '#22c55e' }
    ]
    expect(store.saveTrail({ name: 'Too Short', points: [samplePoints[0]] })).toBeNull()
    const savedInStore = store.saveTrail({ name: 'Morning Ride', points: samplePoints })
    expect(savedInStore).toBeTruthy()
    expect(savedInStore.distanceMeters).toBeGreaterThan(150)

    const reloadedStore = createRiderPlacesStore({
      isRiderAllowed: () => true,
      storage: mockStorage
    })
    expect(reloadedStore.getTrails()).toHaveLength(1)
    expect(reloadedStore.getTrails()[0].name).toBe('Morning Ride')
    expect(reloadedStore.getTrails()[0].points).toEqual(samplePoints)

    allowed = false
    expect(store.saveTrail({ name: 'Blocked', points: samplePoints })).toBeNull()
    expect(store.deleteTrail(savedInStore.id)).toBe(false)
    allowed = true
    store.saveTrail({ id: savedInStore.id, name: 'Renamed Ride' })
    expect(store.getTrailById(savedInStore.id).name).toBe('Renamed Ride')
    expect(store.deleteTrail(savedInStore.id)).toBe(true)
    expect(store.getTrails()).toEqual([])
    expect(storageMap.get('bikefix_rider_saved_trails')).toBeUndefined()
    store.reset({ clearSubscribers: true })
    reloadedStore.reset({ clearSubscribers: true })

    // UI workflow on /map
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)
    const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
    mountAppChrome(root, app)
    const outlet = root.querySelector('#router-outlet')
    const cleanupMap = renderMapView(outlet, app)
    const mapCanvas = outlet.querySelector('[data-testid="rider-shop-map-canvas"]')
    const reviewBar = outlet.querySelector('[data-testid="map-review-trail-bar"]')

    riderNavigation.startNavigationWithPoint({ lat: 52.48, lng: 1.75, label: 'Finish' })
    const t0 = Date.now()
    riderNavigation.handlePositionFix({ lat: 52.47, lng: 1.75, accuracy: 5, timestamp: t0 })
    riderNavigation.handlePositionFix({
      lat: 52.471,
      lng: 1.75,
      accuracy: 5,
      timestamp: t0 + 10000
    })
    riderNavigation.handlePositionFix({
      lat: 52.48,
      lng: 1.75,
      accuracy: 5,
      timestamp: t0 + 120000
    })
    root.querySelector('[data-testid="rider-nav-close"]').click()
    expect(reviewBar.hidden).toBe(false)

    // Save trail with custom name
    const nameInput = outlet.querySelector('[data-testid="map-trail-name-input"]')
    nameInput.value = 'Seafront Loop'
    outlet.querySelector('[data-testid="map-trail-save-btn"]').click()

    expect(reviewBar.hidden).toBe(true)
    expect(riderNavigation.getState().reviewTrail).toEqual([])
    const savedCards = outlet.querySelectorAll('[data-testid="map-saved-trail-card"]')
    expect(savedCards).toHaveLength(1)
    expect(savedCards[0].textContent).toContain('Seafront Loop')
    expect(mapCanvas.getAttribute('data-saved-trail-id')).toBe(riderPlacesStore.getTrails()[0].id)
    expect(mapCanvas.getAttribute('data-saved-trail-points')).toBe('3')
    expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')

    // Hide and show again
    outlet.querySelector('[data-testid="map-trail-toggle-0"]').click()
    expect(mapCanvas.getAttribute('data-saved-trail-id')).toBeNull()
    outlet.querySelector('[data-testid="map-trail-toggle-0"]').click()
    expect(mapCanvas.getAttribute('data-saved-trail-id')).toBe(riderPlacesStore.getTrails()[0].id)

    // Rename saved trail inline
    outlet.querySelector('[data-testid="map-trail-edit-0"]').click()
    const renameInput = outlet.querySelector('[data-testid="map-trail-rename-input"]')
    renameInput.value = 'Evening Coast'
    renameInput.dispatchEvent(new Event('input', { bubbles: true }))
    outlet.querySelector('[data-testid="map-trail-rename-save-btn"]').click()
    expect(riderPlacesStore.getTrails()[0].name).toBe('Evening Coast')
    expect(outlet.querySelector('[data-testid="map-saved-trail-card"]').textContent).toContain(
      'Evening Coast'
    )

    // Delete saved trail clears map layer and hides empty section & panel
    outlet.querySelector('[data-testid="map-trail-delete-0"]').click()
    expect(riderPlacesStore.getTrails()).toHaveLength(0)
    expect(mapCanvas.getAttribute('data-saved-trail-id')).toBeNull()
    expect(outlet.querySelector('[data-testid="map-saved-trails-list"]')).toBeNull()
    expect(outlet.querySelector('[data-testid="map-places-routes-panel"]').hidden).toBe(true)

    cleanupMap()
    root.remove()
  })

  it('centers on my location via floating button and zooms to fit the whole route on completion', async () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    const fallbackGh = toNavGeohash(52.47, 1.75)
    localFirst.setCustomerLocation({ geohash: fallbackGh, radiusKm: 15 })

    const gpsLat = 52.482
    const gpsLng = 1.765
    const gpsGh = toNavGeohash(gpsLat, gpsLng)
    const gpsSpy = vi.spyOn(localFirst, 'requestBrowserCustomerLocation').mockResolvedValue({
      lat: gpsLat,
      lng: gpsLng,
      geohash: gpsGh
    })

    try {
      const root = document.createElement('div')
      root.innerHTML = renderAppShellHtml()
      document.body.appendChild(root)
      const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
      mountAppChrome(root, app)
      const outlet = root.querySelector('#router-outlet')
      const cleanupMap = renderMapView(outlet, app)
      const mapCanvas = outlet.querySelector('[data-testid="rider-shop-map-canvas"]')
      const locateBtn = outlet.querySelector('[data-testid="map-center-my-location-btn"]')
      expect(locateBtn).toBeTruthy()
      expect(locateBtn.getAttribute('aria-label')).toBe('Center on my location')

      locateBtn.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(gpsSpy).toHaveBeenCalledTimes(1)
      const gpsDec = decodeNavGeohash(gpsGh)
      expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
      expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(
        `${gpsDec.lat.toFixed(5)},${gpsDec.lng.toFixed(5)}`
      )

      // Graceful fallback when GPS rejects
      gpsSpy.mockRejectedValueOnce(new Error('Permission denied'))
      locateBtn.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(mapCanvas.getAttribute('data-focused-mode')).toBe('point')
      const fbDec = decodeNavGeohash(localFirst.getCustomerLocation().geohash)
      expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(
        `${fbDec.lat.toFixed(5)},${fbDec.lng.toFixed(5)}`
      )

      // Complete a 2-stop route -> frames the whole route (trail + stops)
      const wp1 = { lat: 52.47, lng: 1.75 }
      const wp2 = { lat: 52.49, lng: 1.78 }
      riderNavigation.loadRouteWaypoints([wp1, wp2], { start: true })
      const t0 = Date.now()
      riderNavigation.handlePositionFix({ lat: wp1.lat, lng: wp1.lng, accuracy: 5, timestamp: t0 })
      riderNavigation.advanceToNextWaypoint()
      riderNavigation.handlePositionFix({
        lat: wp2.lat,
        lng: wp2.lng,
        accuracy: 5,
        timestamp: t0 + 120000
      })
      expect(riderNavigation.getState().completed).toBe(true)
      root.querySelector('[data-testid="rider-nav-close"]').click()

      expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')
      const focusedBounds = mapCanvas.getAttribute('data-focused-bounds')
      const wp1Dec = decodeNavGeohash(toNavGeohash(wp1.lat, wp1.lng))
      const wp2Dec = decodeNavGeohash(toNavGeohash(wp2.lat, wp2.lng))
      expect(focusedBounds).toContain(`${wp1Dec.lat.toFixed(5)},${wp1Dec.lng.toFixed(5)}`)
      expect(focusedBounds).toContain(`${wp2Dec.lat.toFixed(5)},${wp2Dec.lng.toFixed(5)}`)

      // Completing a 2-stop route without recording a >= 50m trail still frames both stops
      riderNavigation.dismissReviewTrail()
      riderNavigation.loadRouteWaypoints([wp1, wp2], { start: true })
      riderNavigation.advanceToNextWaypoint()
      riderNavigation.advanceToNextWaypoint()
      expect(riderNavigation.getState().completed).toBe(true)
      root.querySelector('[data-testid="rider-nav-close"]').click()
      expect(outlet.querySelector('[data-testid="map-review-trail-bar"]').hidden).toBe(true)
      expect(mapCanvas.getAttribute('data-focused-mode')).toBe('bounds')
      expect(mapCanvas.getAttribute('data-focused-bounds')).toBe(
        `${wp1Dec.lat.toFixed(5)},${wp1Dec.lng.toFixed(5)};${wp2Dec.lat.toFixed(5)},${wp2Dec.lng.toFixed(5)}`
      )

      cleanupMap()
      root.remove()
    } finally {
      gpsSpy.mockRestore()
    }
  })

  it('debounces trail localStorage writes during riding, pauses predict timer & compass while hidden, and diffs overlay DOM writes', () => {
    vi.useFakeTimers()
    try {
      const storageMap = new Map()
      const setItemSpy = vi.fn((k, v) => storageMap.set(k, v))
      const mockStorage = {
        getItem: vi.fn((k) => (storageMap.has(k) ? storageMap.get(k) : null)),
        setItem: setItemSpy,
        removeItem: vi.fn((k) => storageMap.delete(k))
      }
      const docListeners = new Map()
      const winListeners = new Map()
      const mockWin = {
        document: {
          visibilityState: 'visible',
          addEventListener: vi.fn((type, fn) => docListeners.set(type, fn)),
          removeEventListener: vi.fn((type) => docListeners.delete(type))
        },
        addEventListener: vi.fn((type, fn) => winListeners.set(type, fn)),
        removeEventListener: vi.fn((type) => winListeners.delete(type))
      }
      const mockNav = {
        geolocation: {
          watchPosition: vi.fn().mockReturnValue(1),
          clearWatch: vi.fn(),
          getCurrentPosition: vi.fn()
        }
      }
      let clock = 1_700_000_000_000
      const nav = createRiderNavigation({
        isRiderAllowed: () => true,
        getFallbackGeohash: () => '',
        storage: mockStorage,
        window: mockWin,
        navigator: mockNav,
        now: () => clock
      })

      nav.addWaypoint({ lat: 52.49, lng: 1.75, label: 'Destination' })
      nav.startNavigation()
      clock += 1000
      nav.handlePositionFix({ lat: 52.47, lng: 1.75, accuracy: 5, timestamp: clock })
      const writesAfterFirstPoint = setItemSpy.mock.calls.length

      // Rapid trail points within 10s must coalesce instead of writing on every fix
      for (let i = 1; i <= 4; i++) {
        clock += 1000
        nav.handlePositionFix({
          lat: 52.47 + i * 0.00015,
          lng: 1.75,
          accuracy: 5,
          timestamp: clock
        })
      }
      expect(setItemSpy.mock.calls.length).toBe(writesAfterFirstPoint)

      // Backgrounding flushes dirty trail immediately and pauses compass + predict timer
      const emits = []
      const unsub = nav.subscribe((s) => emits.push(s))
      mockWin.document.visibilityState = 'hidden'
      docListeners.get('visibilitychange')?.()
      expect(setItemSpy.mock.calls.length).toBe(writesAfterFirstPoint + 1)
      expect(winListeners.has('deviceorientation')).toBe(false)

      const emitsWhileHidden = emits.length
      vi.advanceTimersByTime(2000)
      expect(emits.length).toBe(emitsWhileHidden)

      // Returning visible re-attaches compass and restarts predict timer
      mockWin.document.visibilityState = 'visible'
      docListeners.get('visibilitychange')?.()
      expect(winListeners.has('deviceorientation')).toBe(true)

      unsub()
      nav.reset({ clearSubscribers: true })

      // Verify overlay skips redundant attribute rewrites when only rotation angle changes
      const host = document.createElement('div')
      document.body.appendChild(host)
      const syncOverlay = mountRiderNavOverlay(host, nav)
      const arrow = host.querySelector('[data-testid="rider-nav-arrow"]')
      const baseState = {
        active: true,
        overlayVisible: true,
        completed: false,
        arrived: false,
        hasNextWaypoint: false,
        waypoints: [{ id: 'w1' }],
        activeIndex: 0,
        activeWaypoint: { id: 'w1', label: 'A', arrivalText: '' },
        color: { hex: '#ed6803' },
        arrowAngleDeg: 10,
        continuousArrowAngleDeg: 10,
        legProgress: 0.25,
        approachScore: 0.5,
        headingSource: 'compass',
        targetBearingDeg: 10,
        compassPermissionState: 'granted',
        hasCompass: true
      }
      syncOverlay(baseState)
      const setAttrSpy = vi.spyOn(arrow, 'setAttribute')
      syncOverlay({ ...baseState, continuousArrowAngleDeg: 12.5 })
      expect(setAttrSpy).not.toHaveBeenCalled()
      expect(host.querySelector('.rider-nav-arrow-stage').style.transform).toBe('rotate(12.5deg)')
      setAttrSpy.mockRestore()
      host.remove()
    } finally {
      vi.useRealTimers()
    }
  })

  it('handles iOS compass/GPS edge cases: ignores invalid webkitCompassHeading, falls back to coarse GPS on timeout, shows GPS status hint, and defers compass prompt', () => {
    // 1. Invalid iOS webkitCompassHeading / negative accuracy are ignored
    let capturedErrCb = null
    const getCurrentPosition = vi.fn((success, _err, opts) => {
      if (opts && opts.enableHighAccuracy === false) {
        success({
          coords: { latitude: 52.47, longitude: 1.75, accuracy: 40, speed: null, heading: null },
          timestamp: 1_700_000_001_000
        })
      }
    })
    const watchPosition = vi.fn((_success, errCb) => {
      capturedErrCb = errCb
      return 1
    })
    const nav = createRiderNavigation({
      isRiderAllowed: () => true,
      getFallbackGeohash: () => '',
      storage: null,
      window: null,
      navigator: {
        geolocation: { watchPosition, clearWatch: vi.fn(), getCurrentPosition }
      },
      now: () => 1_700_000_001_000
    })

    nav.startNavigationWithPoint({ lat: 52.48, lng: 1.75, label: 'North' })
    expect(nav.handleCompassEvent({ webkitCompassHeading: -1 })).toBe(false)
    expect(nav.handleCompassEvent({ webkitCompassHeading: 90, webkitCompassAccuracy: -1 })).toBe(
      false
    )
    expect(nav.getState().hasCompass).toBe(false)
    expect(nav.getState().headingSource).toBe('north-up')

    // 2. GPS timeout triggers coarse getCurrentPosition fallback which clears gpsError and computes bearing
    expect(capturedErrCb).toBeTruthy()
    capturedErrCb({ code: 3, message: 'Timeout' })
    expect(getCurrentPosition).toHaveBeenCalledWith(
      expect.any(Function),
      expect.any(Function),
      expect.objectContaining({ enableHighAccuracy: false })
    )
    expect(nav.getState().gpsError).toBe('')
    expect(nav.getState().targetBearingDeg).toBeCloseTo(0, 0)
    nav.reset({ clearSubscribers: true })

    // 3. Overlay shows Waiting for GPS / error hint when targetBearingDeg is null, then hides when fix arrives
    const host = document.createElement('div')
    document.body.appendChild(host)
    const syncOverlay = mountRiderNavOverlay(host, nav)
    const gpsStatusEl = host.querySelector('[data-testid="rider-nav-gps-status"]')
    const baseState = {
      active: true,
      overlayVisible: true,
      completed: false,
      arrived: false,
      hasNextWaypoint: false,
      waypoints: [{ id: 'w1' }],
      activeIndex: 0,
      activeWaypoint: { id: 'w1', label: 'A', arrivalText: '' },
      color: { hex: '#2582f6' },
      arrowAngleDeg: 0,
      continuousArrowAngleDeg: 0,
      legProgress: 0,
      approachScore: 0,
      headingSource: 'north-up',
      targetBearingDeg: null,
      compassPermissionState: 'prompt',
      hasCompass: false,
      gpsError: ''
    }
    syncOverlay(baseState)
    expect(gpsStatusEl.hidden).toBe(false)
    expect(gpsStatusEl.textContent).toBe('Waiting for GPS…')
    expect(gpsStatusEl.classList.contains('is-error')).toBe(false)

    syncOverlay({ ...baseState, gpsError: 'User denied Geolocation' })
    expect(gpsStatusEl.hidden).toBe(false)
    expect(gpsStatusEl.textContent).toBe('GPS unavailable — check Location permissions')
    expect(gpsStatusEl.classList.contains('is-error')).toBe(true)

    syncOverlay({ ...baseState, targetBearingDeg: 45, gpsError: '' })
    expect(gpsStatusEl.hidden).toBe(true)
    host.remove()

    // 4. Starting navigation from /map on iOS does not fire compass prompt simultaneously with GPS
    const origCtor = window.DeviceOrientationEvent
    const requestPermission = vi.fn().mockResolvedValue('granted')
    window.DeviceOrientationEvent = { requestPermission }
    try {
      localFirst.setRole('customer', { displayName: 'Alex Rider' })
      const root = document.createElement('div')
      root.innerHTML = renderAppShellHtml()
      document.body.appendChild(root)
      const app = { route: { name: 'map', path: '/map' }, ukDirectoryShops: [] }
      mountAppChrome(root, app)
      const outlet = root.querySelector('#router-outlet')
      const cleanupMap = renderMapView(outlet, app)
      const mapCanvas = outlet.querySelector('[data-testid="rider-shop-map-canvas"]')
      const popup = mapCanvas._openNavPopupAt(52.48, 1.75, 'iOS Stop')
      popup.querySelector('[data-testid="map-nav-start-arrow"]').click()
      expect(requestPermission).not.toHaveBeenCalled()
      expect(root.querySelector('[data-testid="rider-nav-enable-compass"]').hidden).toBe(false)
      riderNavigation.clear()
      cleanupMap()
      root.remove()
    } finally {
      window.DeviceOrientationEvent = origCtor
    }
  })
})
