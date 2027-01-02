import riderNavigation from '../core/riderNavigation.js'
import { bearingToCardinalKey } from '../core/navigationMath.js'
import { t } from '../i18n/index.js'

const SINGLE_TAP_DELAY_MS = 280
const DOUBLE_TAP_MAX_MS = 350
const DOUBLE_TAP_MAX_PX = 44
const SYNTHETIC_SUPPRESS_MS = 450

export function mountRiderNavOverlay(root, nav = riderNavigation) {
  const host = root.querySelector?.('.app-shell') || root
  const overlayEl = document.createElement('div')
  overlayEl.className = 'rider-nav-overlay'
  overlayEl.setAttribute('data-testid', 'rider-nav-overlay')
  overlayEl.setAttribute('role', 'dialog')
  overlayEl.setAttribute('aria-modal', 'true')
  overlayEl.hidden = true

  const stageEl = document.createElement('div')
  stageEl.className = 'rider-nav-arrow-stage'
  stageEl.innerHTML = `
    <svg
      class="rider-nav-arrow-svg"
      data-testid="rider-nav-arrow"
      viewBox="0 0 120 120"
      role="img"
      aria-hidden="false"
    >
      <path
        d="M60 10 L102 102 L60 80 L18 102 Z"
        fill="none"
        stroke="currentColor"
        stroke-width="5.5"
        stroke-linejoin="round"
        stroke-linecap="round"
      ></path>
    </svg>
  `
  overlayEl.appendChild(stageEl)

  const directionLabelEl = document.createElement('div')
  directionLabelEl.className = 'rider-nav-direction-label'
  directionLabelEl.setAttribute('data-testid', 'rider-nav-direction-label')
  directionLabelEl.hidden = true
  overlayEl.appendChild(directionLabelEl)

  const gpsStatusEl = document.createElement('div')
  gpsStatusEl.className = 'rider-nav-gps-status'
  gpsStatusEl.setAttribute('data-testid', 'rider-nav-gps-status')
  gpsStatusEl.hidden = true
  overlayEl.appendChild(gpsStatusEl)

  const arrivalNoteEl = document.createElement('div')
  arrivalNoteEl.className = 'rider-nav-arrival-note'
  arrivalNoteEl.setAttribute('data-testid', 'rider-nav-arrival-note')
  arrivalNoteEl.hidden = true
  overlayEl.appendChild(arrivalNoteEl)

  const arrivalActionsEl = document.createElement('div')
  arrivalActionsEl.className = 'rider-nav-arrival-actions'
  arrivalActionsEl.setAttribute('data-testid', 'rider-nav-arrival-actions')
  arrivalActionsEl.hidden = true

  const stopEvent = (event) => {
    event.stopPropagation()
  }

  const nextWaypointBtnEl = document.createElement('button')
  nextWaypointBtnEl.type = 'button'
  nextWaypointBtnEl.className = 'rider-nav-action-btn rider-nav-action-primary'
  nextWaypointBtnEl.setAttribute('data-testid', 'rider-nav-next-waypoint')
  nextWaypointBtnEl.textContent = t('map.nav_next_waypoint')
  nextWaypointBtnEl.hidden = true
  nextWaypointBtnEl.addEventListener('pointerup', stopEvent)
  nextWaypointBtnEl.addEventListener('dblclick', stopEvent)
  nextWaypointBtnEl.addEventListener('click', (event) => {
    event.stopPropagation()
    nav.advanceToNextWaypoint()
  })
  arrivalActionsEl.appendChild(nextWaypointBtnEl)

  const closeBtnEl = document.createElement('button')
  closeBtnEl.type = 'button'
  closeBtnEl.className = 'rider-nav-action-btn rider-nav-action-secondary'
  closeBtnEl.setAttribute('data-testid', 'rider-nav-close')
  closeBtnEl.textContent = t('common.close')
  closeBtnEl.addEventListener('pointerup', stopEvent)
  closeBtnEl.addEventListener('dblclick', stopEvent)
  closeBtnEl.addEventListener('click', (event) => {
    event.stopPropagation()
    nav.clear()
  })
  arrivalActionsEl.appendChild(closeBtnEl)

  overlayEl.appendChild(arrivalActionsEl)

  const compassBtnEl = document.createElement('button')
  compassBtnEl.type = 'button'
  compassBtnEl.className = 'rider-nav-compass-btn'
  compassBtnEl.setAttribute('data-testid', 'rider-nav-enable-compass')
  compassBtnEl.textContent = t('map.nav_enable_compass')
  compassBtnEl.hidden = true
  compassBtnEl.addEventListener('pointerup', stopEvent)
  compassBtnEl.addEventListener('dblclick', stopEvent)
  compassBtnEl.addEventListener('click', (event) => {
    event.stopPropagation()
    nav.requestCompassPermissionIfNeeded()
  })
  overlayEl.appendChild(compassBtnEl)

  host.appendChild(overlayEl)

  const arrowEl = overlayEl.querySelector('[data-testid="rider-nav-arrow"]')

  let lastTouchUpAt = 0
  let lastTouchX = 0
  let lastTouchY = 0
  let suppressClickUntil = 0
  let suppressMouseUntil = 0
  let singleTapTimerId = null
  let savedThemeColor = null
  let themeMetaCreated = false

  const syncThemeColor = (oledBlack) => {
    if (typeof document === 'undefined' || !document.head) return
    let meta = document.querySelector('meta[name="theme-color"]')
    if (oledBlack) {
      if (!meta) {
        meta = document.createElement('meta')
        meta.setAttribute('name', 'theme-color')
        document.head.appendChild(meta)
        themeMetaCreated = true
      } else if (savedThemeColor === null) {
        savedThemeColor = meta.getAttribute('content')
      }
      meta.setAttribute('content', '#000000')
      return
    }
    if (!meta) return
    if (themeMetaCreated) {
      meta.remove()
      themeMetaCreated = false
      savedThemeColor = null
    } else if (savedThemeColor !== null) {
      meta.setAttribute('content', savedThemeColor)
      savedThemeColor = null
    }
  }

  const clearSingleTapTimer = () => {
    if (singleTapTimerId !== null) {
      clearTimeout(singleTapTimerId)
      singleTapTimerId = null
    }
  }

  const scheduleSingleTapToggle = () => {
    clearSingleTapTimer()
    singleTapTimerId = setTimeout(() => {
      singleTapTimerId = null
      lastTouchUpAt = 0
      nav.toggleHeadingMode()
    }, SINGLE_TAP_DELAY_MS)
  }

  const handleMinimize = () => {
    clearSingleTapTimer()
    nav.minimizeOverlay()
  }

  const isInteractiveControl = (target) => {
    return Boolean(target && typeof target.closest === 'function' && target.closest('button'))
  }

  overlayEl.addEventListener('pointerup', (event) => {
    if (event.pointerType !== 'touch' || isInteractiveControl(event.target)) return
    const now = Date.now()
    const x = Number(event.clientX || 0)
    const y = Number(event.clientY || 0)
    const dt = now - lastTouchUpAt
    const dist = Math.hypot(x - lastTouchX, y - lastTouchY)
    if (lastTouchUpAt > 0 && dt <= DOUBLE_TAP_MAX_MS && dist <= DOUBLE_TAP_MAX_PX) {
      lastTouchUpAt = 0
      suppressMouseUntil = now + SYNTHETIC_SUPPRESS_MS
      suppressClickUntil = now + SYNTHETIC_SUPPRESS_MS
      event.preventDefault()
      handleMinimize()
      return
    }
    lastTouchUpAt = now
    lastTouchX = x
    lastTouchY = y
    suppressClickUntil = now + SYNTHETIC_SUPPRESS_MS
    scheduleSingleTapToggle()
  })

  overlayEl.addEventListener('click', (event) => {
    if (isInteractiveControl(event.target)) return
    const now = Date.now()
    if (now < suppressClickUntil || now < suppressMouseUntil || event.detail > 1) return
    scheduleSingleTapToggle()
  })

  overlayEl.addEventListener('dblclick', (event) => {
    if (isInteractiveControl(event.target)) return
    clearSingleTapTimer()
    if (Date.now() < suppressMouseUntil) return
    event.preventDefault()
    handleMinimize()
  })

  const onKeyDown = (event) => {
    if (event.key === 'Escape' && !overlayEl.hidden) {
      handleMinimize()
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onKeyDown)
  }

  let lastVisible = null
  let lastAngle = null
  let lastMetaSig = ''
  let lastDirectionSig = ''
  let lastGpsStatusSig = ''
  let lastArrivalNoteSig = ''
  let lastControlsSig = ''

  function syncOverlay(stateOverride) {
    const state = stateOverride || nav.getState()
    const visible = Boolean(state.active && state.overlayVisible)
    if (visible !== lastVisible) {
      lastVisible = visible
      if (!visible) clearSingleTapTimer()
      overlayEl.hidden = !visible
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('rider-nav-fullscreen-open', visible)
      }
      syncThemeColor(visible)
    }
    if (!visible) return

    const colorHex = state.color?.hex || '#2582f6'
    const angle = Number.isFinite(state.continuousArrowAngleDeg)
      ? state.continuousArrowAngleDeg
      : 0
    if (angle !== lastAngle) {
      lastAngle = angle
      stageEl.style.transform = `rotate(${angle}deg)`
    }

    const displayDeg = Math.round(Number.isFinite(state.arrowAngleDeg) ? state.arrowAngleDeg : 0)
    const progressPct = Math.round(Math.max(0, Math.min(1, state.legProgress || 0)) * 100)
    const approachPct = Math.round(Math.max(-1, Math.min(1, state.approachScore || 0)) * 100)
    const arrived = Boolean(state.arrived || state.completed)
    const headingSource = state.headingSource || state.compassMode || 'north-up'
    const wpCount = state.waypoints.length
    const metaSig = `${colorHex}|${displayDeg}|${progressPct}|${approachPct}|${arrived}|${headingSource}|${state.activeIndex}|${wpCount}`
    if (metaSig !== lastMetaSig) {
      lastMetaSig = metaSig
      if (arrowEl) {
        arrowEl.style.color = colorHex
        arrowEl.classList.toggle('is-arrived', arrived)
        arrowEl.setAttribute('data-progress', String(progressPct))
        arrowEl.setAttribute('data-approach', String(approachPct))
        arrowEl.setAttribute('data-color', colorHex)
        arrowEl.setAttribute('data-angle', String(displayDeg))
        arrowEl.setAttribute('data-compass-mode', headingSource)
        arrowEl.setAttribute('data-waypoint-index', String(state.activeIndex))
        arrowEl.setAttribute('data-waypoint-count', String(wpCount))
        arrowEl.setAttribute('data-arrived', String(arrived))
        const ariaLabel = arrived
          ? t('map.nav_arrived_aria')
          : t('map.nav_arrow_aria', {
              degrees: displayDeg,
              progress: progressPct,
              current: state.activeIndex + 1,
              total: Math.max(wpCount, 1)
            })
        arrowEl.setAttribute('aria-label', ariaLabel)
      }
    }

    const showDirectionLabel =
      headingSource === 'north-up' &&
      state.targetBearingDeg !== null &&
      Number.isFinite(state.targetBearingDeg)
    const cardinalKey = showDirectionLabel ? bearingToCardinalKey(state.targetBearingDeg) : ''
    if (cardinalKey !== lastDirectionSig) {
      lastDirectionSig = cardinalKey
      directionLabelEl.hidden = !cardinalKey
      directionLabelEl.textContent = cardinalKey ? t(`map.nav_dir_${cardinalKey}`) : ''
      directionLabelEl.setAttribute('data-cardinal', cardinalKey)
    }

    const showGpsStatus = !arrived && state.targetBearingDeg === null
    const hasGpsError = Boolean(state.gpsError)
    const gpsStatusText = showGpsStatus
      ? hasGpsError
        ? t('map.nav_gps_unavailable')
        : t('map.nav_waiting_for_gps')
      : ''
    const gpsStatusSig = `${showGpsStatus}|${hasGpsError}|${gpsStatusText}`
    if (gpsStatusSig !== lastGpsStatusSig) {
      lastGpsStatusSig = gpsStatusSig
      gpsStatusEl.hidden = !showGpsStatus
      gpsStatusEl.textContent = gpsStatusText
      gpsStatusEl.classList.toggle('is-error', hasGpsError)
    }

    const wpLabel = arrived ? String(state.activeWaypoint?.label || '').trim() : ''
    const wpText = arrived ? String(state.activeWaypoint?.arrivalText || '').trim() : ''
    const arrivalNoteSig = `${arrived}|${wpLabel}|${wpText}`
    if (arrivalNoteSig !== lastArrivalNoteSig) {
      lastArrivalNoteSig = arrivalNoteSig
      arrivalNoteEl.innerHTML = ''
      if (arrived && (wpLabel || wpText)) {
        if (wpLabel) {
          const headingEl = document.createElement('div')
          headingEl.className = 'rider-nav-arrival-title'
          headingEl.textContent = wpLabel
          arrivalNoteEl.appendChild(headingEl)
        }
        if (wpText) {
          const msgEl = document.createElement('div')
          msgEl.className = 'rider-nav-arrival-text'
          msgEl.textContent = wpText
          arrivalNoteEl.appendChild(msgEl)
        }
        arrivalNoteEl.hidden = false
      } else {
        arrivalNoteEl.hidden = true
      }
    }

    const showCompassBtn = Boolean(
      state.compassPermissionState === 'prompt' && !state.hasCompass && !arrived
    )
    const controlsSig = `${arrived}|${Boolean(state.hasNextWaypoint)}|${showCompassBtn}`
    if (controlsSig !== lastControlsSig) {
      lastControlsSig = controlsSig
      arrivalActionsEl.hidden = !arrived
      nextWaypointBtnEl.textContent = t('map.nav_next_waypoint')
      nextWaypointBtnEl.hidden = !(arrived && state.hasNextWaypoint)
      closeBtnEl.textContent =
        arrived && !state.hasNextWaypoint ? t('map.nav_done') : t('common.close')

      compassBtnEl.textContent = t('map.nav_enable_compass')
      compassBtnEl.hidden = !showCompassBtn

      overlayEl.setAttribute('aria-label', t('map.nav_double_tap_to_minimize'))
      overlayEl.setAttribute('title', t('map.nav_double_tap_to_minimize'))
    }
  }

  return syncOverlay
}
