import {
  encodeGeohash,
  decodeGeohashBounds,
  normalizeGeohash,
  haversineDistanceKm
} from './geoPricing.js'

export const NAV_GEOHASH_PRECISION = 9
export const DEFAULT_ARRIVAL_RADIUS_M = 45

const EARTH_RADIUS_M = 6371000
const DEG_TO_RAD = Math.PI / 180
const RAD_TO_DEG = 180 / Math.PI

const APPROACH_COLOR_STOPS = [
  { t: 0.0, r: 37, g: 130, b: 246 },  // #2582f6 moving away (vivid blue)
  { t: 0.25, r: 96, g: 165, b: 250 }, // #60a5fa sky blue
  { t: 0.5, r: 203, g: 213, b: 225 }, // #cbd5e1 neutral / stationary silver
  { t: 0.75, r: 245, g: 158, b: 11 }, // #f59e0b warm amber
  { t: 1.0, r: 237, g: 104, b: 3 }    // #ed6803 moving towards (vivid orange)
]

export const ARRIVED_GREEN_COLOR = Object.freeze({
  hex: '#22c55e',
  rgb: 'rgb(34, 197, 94)',
  glowRgba: 'rgba(34, 197, 94, 0.55)',
  r: 34,
  g: 197,
  b: 94
})

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

function normalizeAngle360(deg) {
  const n = Number(deg)
  if (!Number.isFinite(n)) return 0
  return ((n % 360) + 360) % 360
}

function toHexByte(n) {
  return clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0')
}

/**
 * Validates finite lat/lng, clamps lat to [-90, 90], wraps lng to [-180, 180],
 * and encodes into a base32 geohash (default precision 9 ≈ 4.8m cell).
 */
export function toNavGeohash(lat, lng, precision = NAV_GEOHASH_PRECISION) {
  const latNum = Number(lat)
  const lngNum = Number(lng)
  if (!Number.isFinite(latNum) || !Number.isFinite(lngNum)) return ''
  const clampedLat = clamp(latNum, -90, 90)
  let wrappedLng = ((lngNum + 180) % 360 + 360) % 360 - 180
  if (wrappedLng === -180 && lngNum > 0) wrappedLng = 180
  return encodeGeohash(clampedLat, wrappedLng, precision)
}

/**
 * Normalizes and decodes a geohash (up to 12 chars). Returns null when invalid/empty.
 */
export function decodeNavGeohash(geohash) {
  const clean = normalizeGeohash(geohash, 12)
  if (!clean) return null
  const bounds = decodeGeohashBounds(clean)
  if (!bounds || !Number.isFinite(bounds.lat) || !Number.isFinite(bounds.lng)) return null
  return {
    geohash: clean,
    lat: bounds.lat,
    lng: bounds.lng,
    sw: bounds.sw,
    ne: bounds.ne
  }
}

/**
 * Returns great-circle distance in meters between two geohashes, or Infinity if invalid.
 */
export function distanceBetweenGeohashesMeters(ghA, ghB) {
  const a = decodeNavGeohash(ghA)
  const b = decodeNavGeohash(ghB)
  if (!a || !b) return Infinity
  return haversineDistanceKm(a.lat, a.lng, b.lat, b.lng) * 1000
}

/**
 * Returns spherical initial bearing in [0, 360) degrees (0=N, 90=E, 180=S, 270=W),
 * or null if either geohash is invalid.
 */
export function bearingBetweenGeohashesDeg(fromGh, toGh) {
  const from = decodeNavGeohash(fromGh)
  const to = decodeNavGeohash(toGh)
  if (!from || !to) return null
  if (from.lat === to.lat && from.lng === to.lng) return 0

  const lat1 = from.lat * DEG_TO_RAD
  const lat2 = to.lat * DEG_TO_RAD
  const dLng = (to.lng - from.lng) * DEG_TO_RAD

  const y = Math.sin(dLng) * Math.cos(lat2)
  const x =
    Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLng)
  return normalizeAngle360(Math.atan2(y, x) * RAD_TO_DEG)
}

/**
 * Returns the shortest signed angle delta from `fromDeg` to `toDeg` in (-180, 180].
 */
export function shortestAngleDeltaDeg(fromDeg, toDeg) {
  let delta = ((Number(toDeg) - Number(fromDeg)) % 360 + 540) % 360 - 180
  if (delta === -180) delta = 180
  return delta
}

/**
 * Unwraps `targetDeg` relative to `prevUnwrappedDeg` so CSS rotations take the shortest path
 * across the 0°/360° boundary.
 */
export function unwrapAngleDeg(prevUnwrappedDeg, targetDeg) {
  if (!Number.isFinite(Number(prevUnwrappedDeg))) {
    return normalizeAngle360(targetDeg)
  }
  const prev = Number(prevUnwrappedDeg)
  return prev + shortestAngleDeltaDeg(prev, targetDeg)
}

/**
 * Computes arrow rotation angle in [0, 360) degrees.
 * When a compass heading is available, returns bearing relative to device heading.
 * Otherwise falls back to North-up mode (raw target bearing).
 */
export function computeArrowAngleDeg(targetBearingDeg, compassHeadingDeg) {
  const bearing = Number(targetBearingDeg)
  if (!Number.isFinite(bearing)) return 0
  if (compassHeadingDeg !== null && compassHeadingDeg !== undefined && Number.isFinite(Number(compassHeadingDeg))) {
    return normalizeAngle360(bearing - Number(compassHeadingDeg))
  }
  return normalizeAngle360(bearing)
}

/**
 * Circularly interpolates from angleA toward angleB by weightB in [0, 1].
 */
export function blendAnglesDeg(angleA, angleB, weightB) {
  const a = normalizeAngle360(angleA)
  const w = clamp(Number.isFinite(Number(weightB)) ? Number(weightB) : 0, 0, 1)
  return normalizeAngle360(a + w * shortestAngleDeltaDeg(a, angleB))
}

/**
 * Computes tilt-compensated compass heading in [0, 360) degrees from W3C DeviceOrientation
 * angles (alpha, beta, gamma) and screen orientation angle.
 * When upright (20° < beta < 160°), projects device -Z (back of phone) onto Earth East-North
 * using the Z-X'-Y'' rotation matrix so handlebar-mounted phones point accurately.
 */
export function computeTiltCompensatedHeadingDeg({ alpha, beta, gamma, screenAngle = 0 } = {}) {
  if (alpha === null || alpha === undefined || !Number.isFinite(Number(alpha))) {
    return null
  }
  const aDeg = Number(alpha)
  const hasBeta = beta !== null && beta !== undefined && Number.isFinite(Number(beta))
  const hasGamma = gamma !== null && gamma !== undefined && Number.isFinite(Number(gamma))

  if (hasBeta && hasGamma) {
    const bDeg = Number(beta)
    const gDeg = Number(gamma)
    if (bDeg > 20 && bDeg < 160) {
      const a = aDeg * DEG_TO_RAD
      const b = bDeg * DEG_TO_RAD
      const g = gDeg * DEG_TO_RAD
      const zEast = -Math.cos(a) * Math.sin(g) - Math.sin(a) * Math.sin(b) * Math.cos(g)
      const zNorth = -Math.sin(a) * Math.sin(g) + Math.cos(a) * Math.sin(b) * Math.cos(g)
      if (Math.hypot(zEast, zNorth) > 0.15) {
        return normalizeAngle360(Math.atan2(zEast, zNorth) * RAD_TO_DEG)
      }
    }
  }

  return normalizeAngle360(360 - aDeg + (Number(screenAngle) || 0))
}

const CARDINAL_KEYS = ['n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw']

/**
 * Maps a bearing in degrees to one of the 8 cardinal/intercardinal keys:
 * 'n', 'ne', 'e', 'se', 's', 'sw', 'w', 'nw', or '' if invalid.
 */
export function bearingToCardinalKey(bearingDeg) {
  if (bearingDeg === null || bearingDeg === undefined || !Number.isFinite(Number(bearingDeg))) {
    return ''
  }
  const normalized = normalizeAngle360(bearingDeg)
  const idx = Math.floor(((normalized + 22.5) % 360) / 45)
  return CARDINAL_KEYS[idx] || ''
}

/**
 * Computes leg progress ratio in [0, 1] from remaining distance and leg start distance.
 */
export function computeLegProgress(
  remainingMeters,
  legStartDistanceMeters,
  arrivalRadiusM = DEFAULT_ARRIVAL_RADIUS_M
) {
  const rem = Number(remainingMeters)
  const start = Number(legStartDistanceMeters)
  const radius = Number.isFinite(Number(arrivalRadiusM)) ? Number(arrivalRadiusM) : DEFAULT_ARRIVAL_RADIUS_M
  if (!Number.isFinite(rem)) return 0
  if (rem <= radius) return 1
  if (!Number.isFinite(start) || start <= radius) return 0
  if (rem >= start) return 0
  return clamp((start - rem) / (start - radius), 0, 1)
}

export const MOTION_MIN_SPEED_MPS = 0.25

/**
 * Computes movement alignment toward the target in [-1, 1]:
 * -1 = moving directly away, 0 = stationary or perpendicular, +1 = moving directly towards.
 */
export function computeApproachScore(model, targetBearingDeg) {
  if (
    !model?.initialized ||
    targetBearingDeg === null ||
    targetBearingDeg === undefined ||
    !Number.isFinite(Number(targetBearingDeg))
  ) {
    return 0
  }
  const vx = Number(model.vx) || 0
  const vy = Number(model.vy) || 0
  const speedMps = Math.hypot(vx, vy)
  if (speedMps < MOTION_MIN_SPEED_MPS) return 0
  const targetRad = Number(targetBearingDeg) * DEG_TO_RAD
  const closingMps = vx * Math.sin(targetRad) + vy * Math.cos(targetRad)
  const cosAlign = clamp(closingMps / speedMps, -1, 1)
  const speedConfidence = clamp((speedMps - MOTION_MIN_SPEED_MPS) / 1.0, 0, 1)
  return clamp(cosAlign * speedConfidence, -1, 1)
}

/**
 * Computes travel heading in [0, 360) degrees from the same Kalman velocity vector
 * (vx, vy) used by computeApproachScore(). Returns null when speed < minSpeedMps.
 */
export function computeMotionHeadingDeg(model, minSpeedMps = MOTION_MIN_SPEED_MPS) {
  if (!model?.initialized) return null
  const vx = Number(model.vx) || 0
  const vy = Number(model.vy) || 0
  const speedMps = Math.hypot(vx, vy)
  if (speedMps < minSpeedMps) return null
  return normalizeAngle360(Math.atan2(vx, vy) * RAD_TO_DEG)
}

/**
 * Returns the navigation arrow color:
 * - green (#22c55e) when arrived within arrival radius
 * - blue (#2582f6) when moving away, neutral silver (#cbd5e1) when stationary/perpendicular,
 *   orange (#ed6803) when moving towards the target.
 */
export function computeNavigationArrowColor({ approachScore = 0, arrived = false } = {}) {
  if (arrived) return { ...ARRIVED_GREEN_COLOR }
  const score = Number.isFinite(Number(approachScore)) ? clamp(Number(approachScore), -1, 1) : 0
  const t = (score + 1) / 2
  let lower = APPROACH_COLOR_STOPS[0]
  let upper = APPROACH_COLOR_STOPS[APPROACH_COLOR_STOPS.length - 1]
  for (let i = 0; i < APPROACH_COLOR_STOPS.length - 1; i++) {
    const a = APPROACH_COLOR_STOPS[i]
    const b = APPROACH_COLOR_STOPS[i + 1]
    if (t >= a.t && t <= b.t) {
      lower = a
      upper = b
      break
    }
  }
  const span = upper.t - lower.t
  const f = span > 0 ? (t - lower.t) / span : 0
  const r = Math.round(lower.r + (upper.r - lower.r) * f)
  const g = Math.round(lower.g + (upper.g - lower.g) * f)
  const b = Math.round(lower.b + (upper.b - lower.b) * f)
  const hex = `#${toHexByte(r)}${toHexByte(g)}${toHexByte(b)}`
  const rgb = `rgb(${r}, ${g}, ${b})`
  const glowRgba = `rgba(${r}, ${g}, ${b}, 0.55)`
  return { hex, rgb, glowRgba, r, g, b }
}

/**
 * Decoupled 2D constant-velocity Kalman filter operating in a local ENU tangent plane
 * anchored at the initial decoded geohash. All inputs and outputs flow through geohashes.
 */
export class GeoKalmanFilter {
  constructor(options = {}) {
    this.accelStd = Number.isFinite(Number(options.accelStd)) ? Number(options.accelStd) : 0.75
    this.maxGapResetSec = Number.isFinite(Number(options.maxGapResetSec))
      ? Number(options.maxGapResetSec)
      : 60
    this.maxPredictGapSec = Number.isFinite(Number(options.maxPredictGapSec))
      ? Number(options.maxPredictGapSec)
      : 3
    this.maxSpeedMps = Number.isFinite(Number(options.maxSpeedMps))
      ? Number(options.maxSpeedMps)
      : 30
    this.reset()
  }

  reset() {
    this.initialized = false
    this.originLat = 0
    this.originLng = 0
    this.cosOriginLat = 1
    this.lastTimestampMs = null
    this.lastCourseDeg = null
    // Decoupled state vectors: [pos, vel]
    this.x = 0
    this.vx = 0
    this.y = 0
    this.vy = 0
    // 2x2 covariance matrices [[p00, p01], [p10, p11]] (symmetric: p01 === p10)
    this.px = [
      [100, 0],
      [0, 25]
    ]
    this.py = [
      [100, 0],
      [0, 25]
    ]
  }

  _latLngToEnu(lat, lng) {
    const x = (lng - this.originLng) * DEG_TO_RAD * EARTH_RADIUS_M * this.cosOriginLat
    const y = (lat - this.originLat) * DEG_TO_RAD * EARTH_RADIUS_M
    return { x, y }
  }

  _enuToLatLng(x, y) {
    const lat = this.originLat + (y / EARTH_RADIUS_M) * RAD_TO_DEG
    const denom = EARTH_RADIUS_M * Math.max(this.cosOriginLat, 1e-6)
    const lng = this.originLng + (x / denom) * RAD_TO_DEG
    return { lat, lng }
  }

  _predictAxis(pos, vel, P, dt) {
    const q = this.accelStd * this.accelStd
    const dt2 = dt * dt
    const dt3 = dt2 * dt
    const dt4 = dt3 * dt

    const nextPos = pos + vel * dt
    const nextVel = vel

    const p00 = P[0][0] + dt * (P[0][1] + P[1][0]) + dt2 * P[1][1] + 0.25 * dt4 * q
    const p01 = P[0][1] + dt * P[1][1] + 0.5 * dt3 * q
    const p11 = P[1][1] + dt2 * q

    return {
      pos: nextPos,
      vel: nextVel,
      P: [
        [p00, p01],
        [p01, p11]
      ]
    }
  }

  _updatePosAxis(pos, vel, P, measPos, R) {
    const S = P[0][0] + R
    const k0 = P[0][0] / S
    const k1 = P[1][0] / S
    const innov = measPos - pos

    const nextPos = pos + k0 * innov
    const nextVel = vel + k1 * innov

    const p00 = (1 - k0) * P[0][0]
    const p01 = (1 - k0) * P[0][1]
    const p11 = P[1][1] - k1 * P[0][1]

    return {
      pos: nextPos,
      vel: nextVel,
      P: [
        [p00, p01],
        [p01, Math.max(p11, 0)]
      ]
    }
  }

  _updateVelAxis(pos, vel, P, measVel, Rv) {
    const S = P[1][1] + Rv
    const k0 = P[0][1] / S
    const k1 = P[1][1] / S
    const innov = measVel - vel

    const nextPos = pos + k0 * innov
    const nextVel = vel + k1 * innov

    const p00 = P[0][0] - k0 * P[1][0]
    const p01 = (1 - k1) * P[0][1]
    const p11 = (1 - k1) * P[1][1]

    return {
      pos: nextPos,
      vel: nextVel,
      P: [
        [Math.max(p00, 0), p01],
        [p01, Math.max(p11, 0)]
      ]
    }
  }

  _initAt(lat, lng, timestampMs, accuracyMeters) {
    const acc = clamp(Number.isFinite(Number(accuracyMeters)) ? Number(accuracyMeters) : 10, 8, 100)
    const posVar = acc * acc
    this.initialized = true
    this.originLat = lat
    this.originLng = lng
    this.cosOriginLat = Math.max(Math.cos(lat * DEG_TO_RAD), 1e-6)
    this.lastTimestampMs = timestampMs
    this.lastCourseDeg = null
    this.x = 0
    this.vx = 0
    this.y = 0
    this.vy = 0
    this.px = [
      [posVar, 0],
      [0, 25]
    ]
    this.py = [
      [posVar, 0],
      [0, 25]
    ]
  }

  _buildSnapshot(x, y, vx, vy, timestampMs) {
    const { lat, lng } = this._enuToLatLng(x, y)
    const geohash = toNavGeohash(lat, lng, NAV_GEOHASH_PRECISION)
    const speedMps = Math.hypot(vx, vy)
    const speedKmh = speedMps * 3.6
    let courseDeg = this.lastCourseDeg
    if (speedMps >= MOTION_MIN_SPEED_MPS) {
      courseDeg = normalizeAngle360(Math.atan2(vx, vy) * RAD_TO_DEG)
    }
    return {
      initialized: this.initialized,
      geohash,
      lat,
      lng,
      vx,
      vy,
      speedMps,
      speedKmh,
      courseDeg,
      lastTimestampMs: timestampMs
    }
  }

  /**
   * Updates the filter using a geohash-encoded fix and optional GPS metadata.
   */
  updateFromGeohash(
    geohash,
    { timestamp = Date.now(), accuracyMeters = 10, speedMps = null, headingDeg = null } = {}
  ) {
    const decoded = decodeNavGeohash(geohash)
    if (!decoded) return this.getModel()

    const ts = Number.isFinite(Number(timestamp)) ? Number(timestamp) : Date.now()
    const acc = clamp(Number.isFinite(Number(accuracyMeters)) ? Number(accuracyMeters) : 10, 8, 100)
    const R = acc * acc

    if (!this.initialized || (this.lastTimestampMs !== null && (ts - this.lastTimestampMs) / 1000 > this.maxGapResetSec)) {
      this._initAt(decoded.lat, decoded.lng, ts, acc)
      if (
        speedMps !== null &&
        speedMps !== undefined &&
        headingDeg !== null &&
        headingDeg !== undefined &&
        Number.isFinite(Number(speedMps)) &&
        Number.isFinite(Number(headingDeg))
      ) {
        const s = Number(speedMps)
        if (s >= 0.5 && s <= this.maxSpeedMps) {
          const rad = normalizeAngle360(headingDeg) * DEG_TO_RAD
          this.vx = s * Math.sin(rad)
          this.vy = s * Math.cos(rad)
          this.lastCourseDeg = normalizeAngle360(headingDeg)
        }
      }
      return this.getModel()
    }

    const rawDt = (ts - this.lastTimestampMs) / 1000
    const dt = clamp(rawDt, 0.05, 30)

    // Predict
    const pxPred = this._predictAxis(this.x, this.vx, this.px, dt)
    const pyPred = this._predictAxis(this.y, this.vy, this.py, dt)

    // Position update from decoded geohash (reject single-sample GPS teleport spikes)
    const meas = this._latLngToEnu(decoded.lat, decoded.lng)
    if (rawDt > 0 && rawDt < 10) {
      const jumpDistM = Math.hypot(meas.x - pxPred.pos, meas.y - pyPred.pos)
      if (jumpDistM / Math.max(rawDt, 1) > this.maxSpeedMps * 1.5) {
        return this.getModel()
      }
    }
    let pxUpd = this._updatePosAxis(pxPred.pos, pxPred.vel, pxPred.P, meas.x, R)
    let pyUpd = this._updatePosAxis(pyPred.pos, pyPred.vel, pyPred.P, meas.y, R)

    // Optional conservative velocity fusion from GPS speed + heading
    if (
      speedMps !== null &&
      speedMps !== undefined &&
      headingDeg !== null &&
      headingDeg !== undefined &&
      Number.isFinite(Number(speedMps)) &&
      Number.isFinite(Number(headingDeg))
    ) {
      const s = Number(speedMps)
      if (s >= 0.5 && s <= this.maxSpeedMps) {
        const rad = normalizeAngle360(headingDeg) * DEG_TO_RAD
        const measVx = s * Math.sin(rad)
        const measVy = s * Math.cos(rad)
        const Rv = 5.0
        pxUpd = this._updateVelAxis(pxUpd.pos, pxUpd.vel, pxUpd.P, measVx, Rv)
        pyUpd = this._updateVelAxis(pyUpd.pos, pyUpd.vel, pyUpd.P, measVy, Rv)
      }
    }

    // Clamp velocity magnitude to maxSpeedMps
    let vx = pxUpd.vel
    let vy = pyUpd.vel
    const speed = Math.hypot(vx, vy)
    if (speed > this.maxSpeedMps) {
      const scale = this.maxSpeedMps / speed
      vx *= scale
      vy *= scale
    }

    this.x = pxUpd.pos
    this.vx = vx
    this.px = pxUpd.P
    this.y = pyUpd.pos
    this.vy = vy
    this.py = pyUpd.P
    this.lastTimestampMs = ts

    if (Math.hypot(vx, vy) >= MOTION_MIN_SPEED_MPS) {
      this.lastCourseDeg = normalizeAngle360(Math.atan2(vx, vy) * RAD_TO_DEG)
    }

    return this.getModel()
  }

  /**
   * Non-mutating dead-reckoning projection capped to `maxPredictGapSec` since the last fix.
   */
  predict(nowMs = Date.now()) {
    if (!this.initialized) {
      return {
        initialized: false,
        geohash: '',
        lat: null,
        lng: null,
        vx: 0,
        vy: 0,
        speedMps: 0,
        speedKmh: 0,
        courseDeg: null,
        lastTimestampMs: null
      }
    }
    const ts = Number.isFinite(Number(nowMs)) ? Number(nowMs) : this.lastTimestampMs
    const dt = clamp((ts - this.lastTimestampMs) / 1000, 0, this.maxPredictGapSec)
    const predX = this.x + this.vx * dt
    const predY = this.y + this.vy * dt
    return this._buildSnapshot(predX, predY, this.vx, this.vy, this.lastTimestampMs)
  }

  getModel() {
    if (!this.initialized) {
      return {
        initialized: false,
        geohash: '',
        lat: null,
        lng: null,
        vx: 0,
        vy: 0,
        speedMps: 0,
        speedKmh: 0,
        courseDeg: null,
        lastTimestampMs: null
      }
    }
    return this._buildSnapshot(this.x, this.y, this.vx, this.vy, this.lastTimestampMs)
  }
}
