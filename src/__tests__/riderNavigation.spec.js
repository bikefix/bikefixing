// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import localFirst from '../localFirst.js'
import { resetTestEnv } from './testSetup.js'
import {
  GeoKalmanFilter,
  NAV_GEOHASH_PRECISION,
  bearingBetweenGeohashesDeg,
  bearingToCardinalKey,
  computeArrowAngleDeg,
  computeLegProgress,
  decodeNavGeohash,
  distanceBetweenGeohashesMeters,
  interpolateHotColdColor,
  shortestAngleDeltaDeg,
  toNavGeohash,
  unwrapAngleDeg
} from '../core/navigationMath.js'
import { createRiderNavigation, riderNavigation } from '../core/riderNavigation.js'
import { renderAppShellHtml } from '../app/appShellHtml.js'
import { mountAppChrome } from '../app/chrome.js'
import { renderMapView } from '../views/MapView.js'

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

  it('computes leg progress and interpolates hot/cold blue-to-orange colors', () => {
    expect(computeLegProgress(1000, 1000, 30)).toBe(0)
    expect(computeLegProgress(1200, 1000, 30)).toBe(0)
    expect(computeLegProgress(515, 1000, 30)).toBeCloseTo(0.5, 2)
    expect(computeLegProgress(30, 1000, 30)).toBe(1)
    expect(computeLegProgress(10, 1000, 30)).toBe(1)

    const cold = interpolateHotColdColor(0)
    const green = interpolateHotColdColor(0.75)
    const hot = interpolateHotColdColor(1)

    expect(cold.hex).toBe('#2582f6')
    expect(cold.b).toBeGreaterThan(cold.g)
    expect(green.hex).toBe('#22c55e')
    expect(green.g).toBeGreaterThan(green.r)
    expect(green.g).toBeGreaterThan(green.b)
    expect(hot.hex).toBe('#ed6803')
    expect(hot.r).toBeGreaterThan(hot.g)
    expect(hot.g).toBeGreaterThan(hot.b)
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

  it('transitions multi-waypoint queue: blue start -> warm -> orange arrival -> blue to next -> orange finish', () => {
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
      now: () => clock,
      arrivalRadiusM: 30,
      arrivalHoldMs: 1500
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

    // Initial fix at start -> cold blue, ~0% progress
    let state = nav.handlePositionFix({ lat: startLat, lng: startLng, timestamp: clock })
    expect(state.activeIndex).toBe(0)
    expect(state.legProgress).toBe(0)
    expect(state.color.hex).toBe('#2582f6')
    expect(state.targetBearingDeg).toBeCloseTo(0, 0)

    // Halfway to wp1 -> warming
    clock += 10000
    state = nav.handlePositionFix({ lat: 52.4725, lng: startLng, timestamp: clock })
    expect(state.legProgress).toBeGreaterThan(0.3)
    expect(state.legProgress).toBeLessThan(0.8)

    // Arrive at wp1 -> holds hot orange for arrivalHoldMs
    clock += 10000
    state = nav.handlePositionFix({ lat: wp1Lat, lng: wp1Lng, timestamp: clock, accuracy: 5 })
    expect(state.holdingArrival).toBe(true)
    expect(state.legProgress).toBe(1)
    expect(state.color.hex).toBe('#ed6803')
    expect(state.waypoints[0].reached).toBe(true)
    expect(state.activeIndex).toBe(0)

    // After hold timer, advances to wp2 and resets back to blue
    vi.advanceTimersByTime(1500)
    state = nav.getState()
    expect(state.holdingArrival).toBe(false)
    expect(state.activeIndex).toBe(1)
    expect(state.legProgress).toBe(0)
    expect(state.color.hex).toBe('#2582f6')
    expect(state.targetBearingDeg).toBeCloseTo(90, 0)

    // Arrive at final waypoint -> completed hot orange
    clock += 20000
    state = nav.handlePositionFix({ lat: wp2Lat, lng: wp2Lng, timestamp: clock, accuracy: 5 })
    expect(state.completed).toBe(true)
    expect(state.legProgress).toBe(1)
    expect(state.color.hex).toBe('#ed6803')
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

    // Switching to workshop staff hides overlay, top arrow icon, waypoint bar, and disables map nav popup
    topArrowIcon.click()
    expect(overlay.hidden).toBe(false)
    localFirst.setRole('shop', { displayName: 'Workshop Owner' })
    expect(overlay.hidden).toBe(true)
    expect(topArrowIcon.hidden).toBe(true)
    expect(wpBar.hidden).toBe(true)
    expect(mapCanvas._openNavPopupAt(52.48, 1.75, 'Blocked')).toBeNull()
    expect(riderNavigation.getState().overlayVisible).toBe(false)

    cleanupMap()
    root.remove()
  })
})
