/** Snapshots active focus and matching input values across a DOM re-render. */
export function captureInputDrafts(wrapper, fieldIds = [], { onlyDirty = false } = {}) {
  const drafts = {}
  const activeElId =
    typeof document !== 'undefined' &&
    document.activeElement &&
    wrapper &&
    wrapper.contains(document.activeElement)
      ? document.activeElement.id
      : ''
  if (!wrapper) return { drafts, activeElId }
  fieldIds.forEach((id) => {
    const el = wrapper.querySelector(`#${id}`)
    if (!el) return
    if (onlyDirty ? el.value !== el.defaultValue : el.value !== '') {
      drafts[id] = el.value
    }
  })
  return { drafts, activeElId }
}

/** Restores snapshotted draft input values and focus after a DOM re-render. */
export function restoreInputDrafts(wrapper, snapshot, { restoreFocus = true, onlyIfChanged = false } = {}) {
  if (!wrapper || !snapshot) return
  Object.entries(snapshot.drafts || {}).forEach(([id, val]) => {
    const el = wrapper.querySelector(`#${id}`)
    if (el && (!onlyIfChanged || el.value !== val)) {
      el.value = val
    }
  })
  if (restoreFocus && snapshot.activeElId) {
    const refocused = wrapper.querySelector(`#${snapshot.activeElId}`)
    if (refocused && typeof refocused.focus === 'function') {
      refocused.focus()
    }
  }
}

export function hasActiveAudioPlayback(rootEl) {
  if (!rootEl || typeof rootEl.querySelectorAll !== 'function') return false
  const players = rootEl.querySelectorAll('audio')
  for (let i = 0; i < players.length; i += 1) {
    const el = players[i]
    if (el && !el.paused && !el.ended) {
      return true
    }
  }
  return false
}

/**
 * Defers background DOM re-renders while a pointer press or voice note playback is active
 * inside `wrapper` so live sync events never detach buttons or interrupt playing `<audio>`.
 */
export function createBackgroundRenderGuard(wrapper, renderFn) {
  if (typeof wrapper === 'function' && renderFn === undefined) {
    renderFn = wrapper
    wrapper = null
  }
  let isPointerActive = false
  let pendingRender = false
  let resetTimer = null
  const watchedAudio = new WeakSet()

  const flushPendingIfIdle = () => {
    if (!pendingRender || isPointerActive) return
    if (wrapper && hasActiveAudioPlayback(wrapper)) return
    if (wrapper && wrapper.isConnected === false) return
    pendingRender = false
    if (typeof renderFn === 'function') {
      renderFn()
    }
  }

  const watchActiveAudio = () => {
    if (!wrapper || typeof wrapper.querySelectorAll !== 'function') return
    wrapper.querySelectorAll('audio').forEach((audioEl) => {
      if (!audioEl || audioEl.paused || audioEl.ended || watchedAudio.has(audioEl)) return
      watchedAudio.add(audioEl)
      const onAudioStop = () => {
        watchedAudio.delete(audioEl)
        setTimeout(flushPendingIfIdle, 0)
      }
      audioEl.addEventListener('pause', onAudioStop, { once: true })
      audioEl.addEventListener('ended', onAudioStop, { once: true })
    })
  }

  const onPointerDown = () => {
    isPointerActive = true
    if (resetTimer) {
      clearTimeout(resetTimer)
      resetTimer = null
    }
  }
  const onPointerRelease = () => {
    if (!isPointerActive) return
    if (resetTimer) clearTimeout(resetTimer)
    resetTimer = setTimeout(() => {
      resetTimer = null
      isPointerActive = false
      flushPendingIfIdle()
    }, 0)
  }

  if (wrapper && typeof wrapper.addEventListener === 'function') {
    wrapper.addEventListener('pointerdown', onPointerDown, true)
    wrapper.addEventListener('mousedown', onPointerDown, true)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pointerup', onPointerRelease, true)
    window.addEventListener('mouseup', onPointerRelease, true)
    window.addEventListener('pointercancel', onPointerRelease, true)
  }

  return {
    schedule() {
      if (isPointerActive || (wrapper && hasActiveAudioPlayback(wrapper))) {
        pendingRender = true
        if (wrapper && hasActiveAudioPlayback(wrapper)) {
          watchActiveAudio()
        }
        return false
      }
      if (typeof renderFn === 'function') {
        renderFn()
      }
      return true
    },
    clearPending() {
      pendingRender = false
    },
    destroy() {
      pendingRender = false
      isPointerActive = false
      if (resetTimer) {
        clearTimeout(resetTimer)
        resetTimer = null
      }
      if (wrapper && typeof wrapper.removeEventListener === 'function') {
        wrapper.removeEventListener('pointerdown', onPointerDown, true)
        wrapper.removeEventListener('mousedown', onPointerDown, true)
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('pointerup', onPointerRelease, true)
        window.removeEventListener('mouseup', onPointerRelease, true)
        window.removeEventListener('pointercancel', onPointerRelease, true)
      }
    }
  }
}
