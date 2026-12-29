import localFirst from '../localFirst.js'
import riderNavigation from '../core/riderNavigation.js'
import { bearingToCardinalKey } from '../core/navigationMath.js'
import { t } from '../i18n/index.js'

const DOUBLE_TAP_MAX_MS = 350
const DOUBLE_TAP_MAX_PX = 44
const SYNTHETIC_DBLCLICK_SUPPRESS_MS = 400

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
        d="M60 8 L104 104 L60 82 L16 104 Z"
        fill="currentColor"
        stroke="rgba(255,255,255,0.22)"
        stroke-width="2"
        stroke-linejoin="round"
      ></path>
    </svg>
  `
  overlayEl.appendChild(stageEl)

  const directionLabelEl = document.createElement('div')
  directionLabelEl.className = 'rider-nav-direction-label'
  directionLabelEl.setAttribute('data-testid', 'rider-nav-direction-label')
  directionLabelEl.hidden = true
  overlayEl.appendChild(directionLabelEl)

  host.appendChild(overlayEl)

  const arrowEl = overlayEl.querySelector('[data-testid="rider-nav-arrow"]')

  let lastTouchUpAt = 0
  let lastTouchX = 0
  let lastTouchY = 0
  let suppressDblClickUntil = 0

  const handleMinimize = () => {
    nav.minimizeOverlay()
  }

  overlayEl.addEventListener('pointerup', (event) => {
    if (event.pointerType !== 'touch') return
    const now = Date.now()
    const x = Number(event.clientX || 0)
    const y = Number(event.clientY || 0)
    const dt = now - lastTouchUpAt
    const dist = Math.hypot(x - lastTouchX, y - lastTouchY)
    if (lastTouchUpAt > 0 && dt <= DOUBLE_TAP_MAX_MS && dist <= DOUBLE_TAP_MAX_PX) {
      lastTouchUpAt = 0
      suppressDblClickUntil = now + SYNTHETIC_DBLCLICK_SUPPRESS_MS
      event.preventDefault()
      handleMinimize()
      return
    }
    lastTouchUpAt = now
    lastTouchX = x
    lastTouchY = y
  })

  overlayEl.addEventListener('dblclick', (event) => {
    if (Date.now() < suppressDblClickUntil) return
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

  function syncOverlay(stateOverride) {
    const state = stateOverride || nav.getState()
    const visible = !localFirst.isWorkshopStaffRole() && state.active && state.overlayVisible
    overlayEl.hidden = !visible
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('rider-nav-fullscreen-open', visible)
    }

    const colorHex = state.color?.hex || '#2582f6'
    const glowRgba = state.color?.glowRgba || 'rgba(37, 130, 246, 0.55)'
    const angle = Number.isFinite(state.continuousArrowAngleDeg)
      ? state.continuousArrowAngleDeg
      : 0
    const displayDeg = Math.round(Number.isFinite(state.arrowAngleDeg) ? state.arrowAngleDeg : 0)
    const progressPct = Math.round(Math.max(0, Math.min(1, state.legProgress || 0)) * 100)
    const arrived = Boolean(state.holdingArrival || state.completed)

    stageEl.style.transform = `rotate(${angle}deg)`
    if (arrowEl) {
      arrowEl.style.color = colorHex
      arrowEl.style.setProperty('--nav-arrow-glow', glowRgba)
      arrowEl.classList.toggle('is-arrived', arrived)
      arrowEl.setAttribute('data-progress', String(progressPct))
      arrowEl.setAttribute('data-color', colorHex)
      arrowEl.setAttribute('data-angle', String(displayDeg))
      arrowEl.setAttribute('data-compass-mode', state.compassMode || 'north-up')
      arrowEl.setAttribute('data-waypoint-index', String(state.activeIndex))
      arrowEl.setAttribute('data-waypoint-count', String(state.waypoints.length))
      arrowEl.setAttribute('data-arrived', String(arrived))
      const ariaLabel = arrived
        ? t('map.nav_arrived_aria')
        : t('map.nav_arrow_aria', {
            degrees: displayDeg,
            progress: progressPct,
            current: state.activeIndex + 1,
            total: Math.max(state.waypoints.length, 1)
          })
      arrowEl.setAttribute('aria-label', ariaLabel)
    }
    const showDirectionLabel =
      !state.hasCompass &&
      state.targetBearingDeg !== null &&
      Number.isFinite(state.targetBearingDeg)
    const cardinalKey = showDirectionLabel ? bearingToCardinalKey(state.targetBearingDeg) : ''
    directionLabelEl.hidden = !cardinalKey
    directionLabelEl.textContent = cardinalKey ? t(`map.nav_dir_${cardinalKey}`) : ''
    directionLabelEl.setAttribute('data-cardinal', cardinalKey)
    overlayEl.setAttribute('aria-label', t('map.nav_double_tap_to_minimize'))
    overlayEl.setAttribute('title', t('map.nav_double_tap_to_minimize'))
  }

  return syncOverlay
}
