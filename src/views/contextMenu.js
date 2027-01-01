import { escapeHtml } from './viewUtils.js'

const LONG_PRESS_MS = 500
const LONG_PRESS_MOVE_TOLERANCE = 10

/**
 * Manages a single viewport-clamped context menu triggered by right-click or 500ms long-press
 * within `wrapper`, including outside-pointer / Escape / resize dismissal and post-long-press
 * click suppression so interactive row buttons don't immediately swallow the menu.
 */
export function createLongPressContextMenu(wrapper, { longPressMs = LONG_PRESS_MS } = {}) {
  let activeMenuEl = null
  let activeRowEl = null
  let pressingRowEl = null
  let cleanupActivePressListeners = null
  let activeKey = null
  let activeOpenedAt = 0
  let activeLongPressTimer = null
  let activePressClass = 'is-pressing'
  let activeMenuOpenClass = 'is-menu-open'
  let cleanupListeners = null
  let suppressNextClickUntil = 0

  function clearLongPress() {
    if (activeLongPressTimer) {
      clearTimeout(activeLongPressTimer)
      activeLongPressTimer = null
    }
    if (cleanupActivePressListeners) {
      cleanupActivePressListeners()
      cleanupActivePressListeners = null
    }
    if (pressingRowEl) {
      pressingRowEl.classList.remove(activePressClass, 'service-row-pressing', 'is-pressing')
      pressingRowEl = null
    }
  }

  function close() {
    clearLongPress()
    if (cleanupListeners) {
      cleanupListeners()
      cleanupListeners = null
    }
    if (activeRowEl) {
      activeRowEl.classList.remove(activeMenuOpenClass, 'service-row-menu-open', 'is-menu-open')
      activeRowEl = null
    }
    if (activeMenuEl && activeMenuEl.parentNode) {
      activeMenuEl.parentNode.removeChild(activeMenuEl)
    }
    activeMenuEl = null
    activeKey = null
    activeOpenedAt = 0
  }

  function open({
    rowEl,
    key,
    title = 'Item',
    clientX = 0,
    clientY = 0,
    menuTestId = 'context-menu',
    deleteTestId = 'context-delete',
    deleteLabel = 'Delete',
    menuAttrs = {},
    deleteAttrs = {},
    actions = [],
    menuOpenClass = 'is-menu-open',
    onDelete
  }) {
    close()

    activeMenuOpenClass = menuOpenClass
    const menu = document.createElement('div')
    menu.className = 'service-context-menu'
    menu.setAttribute('role', 'menu')
    menu.setAttribute('data-testid', menuTestId)
    Object.entries(menuAttrs).forEach(([attr, val]) => {
      if (val !== undefined && val !== null) menu.setAttribute(attr, String(val))
    })

    const renderActionHtml = (action, index) => {
      const actionAttrs = Object.entries(action.attrs || {})
        .filter(([, val]) => val !== undefined && val !== null)
        .map(([attr, val]) => `${escapeHtml(attr)}="${escapeHtml(String(val))}"`)
        .join(' ')
      return `
        <button
          type="button"
          class="service-context-menu-item${action.danger ? ' service-context-menu-danger' : ''}"
          role="menuitem"
          data-context-action-index="${index}"
          data-testid="${escapeHtml(action.testId || `context-action-${index}`)}"
          ${actionAttrs}
          ${action.disabled ? 'disabled' : ''}
        >
          ${escapeHtml(action.label || 'Action')}
        </button>
      `
    }

    const deleteBtnAttrHtml = Object.entries(deleteAttrs)
      .filter(([, val]) => val !== undefined && val !== null)
      .map(([attr, val]) => `${escapeHtml(attr)}="${escapeHtml(String(val))}"`)
      .join(' ')

    menu.innerHTML = `
      <div class="service-context-menu-title">${escapeHtml(title)}</div>
      ${(Array.isArray(actions) ? actions : []).map(renderActionHtml).join('')}
      <button
        type="button"
        class="service-context-menu-item service-context-menu-danger"
        role="menuitem"
        data-testid="${escapeHtml(deleteTestId)}"
        ${deleteBtnAttrHtml}
      >
        ${escapeHtml(deleteLabel)}
      </button>
    `

    wrapper.appendChild(menu)
    activeMenuEl = menu
    activeRowEl = rowEl || null
    activeKey = key
    activeOpenedAt = Date.now()
    if (rowEl) rowEl.classList.add(menuOpenClass)

    let x = Number.isFinite(clientX) ? clientX : 0
    let y = Number.isFinite(clientY) ? clientY : 0
    if (x === 0 && y === 0 && rowEl && typeof rowEl.getBoundingClientRect === 'function') {
      const rect = rowEl.getBoundingClientRect()
      x = rect.left + 24
      y = rect.bottom - 6
    }
    const vw = typeof window !== 'undefined' ? window.innerWidth || 0 : 0
    const vh = typeof window !== 'undefined' ? window.innerHeight || 0 : 0
    const menuW = menu.offsetWidth || 180
    const menuH = menu.offsetHeight || 80
    const margin = 8
    const left = vw > 0 ? Math.max(margin, Math.min(x, vw - menuW - margin)) : Math.max(margin, x)
    const top = vh > 0 ? Math.max(margin, Math.min(y, vh - menuH - margin)) : Math.max(margin, y)
    menu.style.left = `${Math.round(left)}px`
    menu.style.top = `${Math.round(top)}px`

    const deleteBtn = menu.querySelector(`[data-testid="${deleteTestId}"]`)
    if (deleteBtn) {
      deleteBtn.addEventListener('click', () => {
        if (typeof onDelete === 'function') {
          onDelete()
        }
        close()
      })
    }

    const actionList = Array.isArray(actions) ? actions : []
    menu.querySelectorAll('[data-context-action-index]').forEach((btn) => {
      const action = actionList[Number(btn.getAttribute('data-context-action-index'))]
      if (!action || action.disabled) return
      btn.addEventListener('click', () => {
        if (typeof action.onClick === 'function') {
          action.onClick()
        }
        close()
      })
    })

    const onOutsidePointer = (e) => {
      if (activeMenuEl && activeMenuEl.contains(e.target)) return
      close()
    }
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        close()
      }
    }
    const onResize = () => {
      close()
    }

    document.addEventListener('pointerdown', onOutsidePointer, true)
    document.addEventListener('mousedown', onOutsidePointer, true)
    document.addEventListener('touchstart', onOutsidePointer, { capture: true, passive: true })
    document.addEventListener('keydown', onKeyDown, true)
    const detachedWrapper = !wrapper.isConnected
    if (detachedWrapper) {
      wrapper.addEventListener('pointerdown', onOutsidePointer, true)
      wrapper.addEventListener('mousedown', onOutsidePointer, true)
      wrapper.addEventListener('touchstart', onOutsidePointer, { capture: true, passive: true })
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', onResize)
    }
    cleanupListeners = () => {
      document.removeEventListener('pointerdown', onOutsidePointer, true)
      document.removeEventListener('mousedown', onOutsidePointer, true)
      document.removeEventListener('touchstart', onOutsidePointer, { capture: true, passive: true })
      document.removeEventListener('keydown', onKeyDown, true)
      if (detachedWrapper) {
        wrapper.removeEventListener('pointerdown', onOutsidePointer, true)
        wrapper.removeEventListener('mousedown', onOutsidePointer, true)
        wrapper.removeEventListener('touchstart', onOutsidePointer, { capture: true, passive: true })
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', onResize)
      }
    }
  }

  function bindRow(
    rowEl,
    {
      key,
      pressingClass = 'is-pressing',
      menuOpenClass = 'is-menu-open',
      getMenuConfig
    }
  ) {
    if (!rowEl || typeof getMenuConfig !== 'function') return
    let pressStart = null

    const getEventCoords = (e) => {
      const pt = e.touches && e.touches[0] ? e.touches[0] : e
      return {
        x: typeof pt.clientX === 'number' ? pt.clientX : 0,
        y: typeof pt.clientY === 'number' ? pt.clientY : 0
      }
    }

    const moveLongPress = (e) => {
      if (!pressStart || !activeLongPressTimer) return
      const { x, y } = getEventCoords(e)
      if (Math.hypot(x - pressStart.x, y - pressStart.y) > LONG_PRESS_MOVE_TOLERANCE) {
        pressStart = null
        clearLongPress()
      }
    }

    const endLongPress = () => {
      if (!pressStart && !activeLongPressTimer) return
      pressStart = null
      clearLongPress()
    }

    const startLongPress = (e) => {
      if (typeof e.button === 'number' && e.button !== 0) return
      if (activeLongPressTimer) return
      const { x, y } = getEventCoords(e)
      pressStart = { x, y }
      activePressClass = pressingClass
      pressingRowEl = rowEl
      rowEl.classList.add(pressingClass)

      rowEl.addEventListener('pointermove', moveLongPress)
      rowEl.addEventListener('pointerup', endLongPress)
      rowEl.addEventListener('pointercancel', endLongPress)
      rowEl.addEventListener('mousemove', moveLongPress)
      rowEl.addEventListener('mouseup', endLongPress)
      rowEl.addEventListener('mouseleave', endLongPress)
      rowEl.addEventListener('touchmove', moveLongPress, { passive: true })
      rowEl.addEventListener('touchend', endLongPress)
      rowEl.addEventListener('touchcancel', endLongPress)
      cleanupActivePressListeners = () => {
        rowEl.removeEventListener('pointermove', moveLongPress)
        rowEl.removeEventListener('pointerup', endLongPress)
        rowEl.removeEventListener('pointercancel', endLongPress)
        rowEl.removeEventListener('mousemove', moveLongPress)
        rowEl.removeEventListener('mouseup', endLongPress)
        rowEl.removeEventListener('mouseleave', endLongPress)
        rowEl.removeEventListener('touchmove', moveLongPress, { passive: true })
        rowEl.removeEventListener('touchend', endLongPress)
        rowEl.removeEventListener('touchcancel', endLongPress)
      }

      activeLongPressTimer = setTimeout(() => {
        activeLongPressTimer = null
        pressStart = null
        clearLongPress()
        const cfg = getMenuConfig()
        if (!cfg) return
        suppressNextClickUntil = Date.now() + 600
        open({
          rowEl,
          key,
          menuOpenClass,
          clientX: x,
          clientY: y,
          ...cfg
        })
      }, longPressMs)
    }

    rowEl.addEventListener('contextmenu', (e) => {
      e.preventDefault()
      pressStart = null
      clearLongPress()
      if (activeMenuEl && activeKey === key && Date.now() - activeOpenedAt < 700) {
        return
      }
      const cfg = getMenuConfig()
      if (!cfg) return
      open({
        rowEl,
        key,
        menuOpenClass,
        clientX: e.clientX,
        clientY: e.clientY,
        ...cfg
      })
    })

    rowEl.addEventListener('pointerdown', startLongPress)
    rowEl.addEventListener('mousedown', startLongPress)
    rowEl.addEventListener('touchstart', startLongPress, { passive: true })
  }

  return {
    open,
    close,
    bindRow,
    shouldSuppressClick() {
      if (Date.now() < suppressNextClickUntil) {
        suppressNextClickUntil = 0
        return true
      }
      return false
    }
  }
}
