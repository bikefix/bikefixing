import { normalizeVoiceNote, canonicalizeAudioMime } from '../../core/constants.js'

const PREFERRED_VOICE_MIMES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus',
  'audio/ogg'
]

function ensureAudioDataUrlMime(dataUrl, fallbackMime = 'audio/webm') {
  const cleanFallback = canonicalizeAudioMime(fallbackMime) || 'audio/webm'
  const s = String(dataUrl || '').trim()
  if (/^data:audio\//i.test(s)) return s
  const b64Idx = s.indexOf(';base64,')
  if (b64Idx >= 0 && s.startsWith('data:')) {
    return `data:${cleanFallback}${s.slice(b64Idx)}`
  }
  return s
}

export function blobToAudioDataUrl(blob, fallbackMime = 'audio/webm') {
  return new Promise((resolve, reject) => {
    if (!blob) {
      reject(new Error('No audio recorded'))
      return
    }
    const mime = canonicalizeAudioMime(blob.type || fallbackMime) || 'audio/webm'
    if (typeof FileReader !== 'undefined') {
      const reader = new FileReader()
      reader.onload = () => resolve(ensureAudioDataUrlMime(String(reader.result || ''), mime))
      reader.onerror = () => reject(new Error('Failed to encode audio'))
      reader.readAsDataURL(blob)
      return
    }
    if (typeof blob.arrayBuffer === 'function') {
      blob
        .arrayBuffer()
        .then((buf) => {
          const bytes = new Uint8Array(buf)
          let bin = ''
          for (let i = 0; i < bytes.length; i++) {
            bin += String.fromCharCode(bytes[i])
          }
          const b64 = typeof btoa === 'function' ? btoa(bin) : Buffer.from(bytes).toString('base64')
          resolve(`data:${mime};base64,${b64}`)
        })
        .catch(reject)
      return
    }
    reject(new Error('Audio encoding is unavailable'))
  })
}

export function formatRecordTimer(sec = 0) {
  const clean = Math.max(0, Math.floor(Number(sec) || 0))
  const m = Math.floor(clean / 60)
  const s = clean % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

/**
 * Reusable browser microphone voice-note recorder producing size-bounded `data:audio/...`
 * payloads ready for E2EE `encryptChatMessage` transport.
 */
export function createVoiceNoteRecorder({
  maxBytes = 480000,
  maxDurationSec = 90,
  onRecorded,
  onStateChange,
  onError
} = {}) {
  let mediaStream = null
  let mediaRecorder = null
  let chunks = []
  let totalBytes = 0
  let recording = false
  let cancelled = false
  let startedAt = 0
  let tickTimer = null

  const getMediaRecorderCtor = () =>
    (typeof window !== 'undefined' && window.MediaRecorder) ||
    (typeof globalThis !== 'undefined' && globalThis.MediaRecorder) ||
    null

  const getDurationSec = () => {
    if (!recording || !startedAt) return 0
    return Math.max(0, Math.round((Date.now() - startedAt) / 1000))
  }

  const notifyState = () => {
    if (typeof onStateChange === 'function') {
      onStateChange({ recording, durationSec: getDurationSec() })
    }
  }

  const releaseTracks = () => {
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    if (mediaStream && typeof mediaStream.getTracks === 'function') {
      mediaStream.getTracks().forEach((t) => {
        try {
          t.stop()
        } catch {
          // ignore
        }
      })
    }
    mediaStream = null
    mediaRecorder = null
  }

  const stop = () => {
    if (!recording || !mediaRecorder) return
    cancelled = false
    recording = false
    if (tickTimer) {
      clearInterval(tickTimer)
      tickTimer = null
    }
    try {
      if (mediaRecorder.state !== 'inactive') {
        mediaRecorder.stop()
      } else {
        releaseTracks()
        notifyState()
      }
    } catch {
      releaseTracks()
      notifyState()
    }
  }

  const cancel = () => {
    cancelled = true
    recording = false
    chunks = []
    totalBytes = 0
    if (mediaRecorder && mediaRecorder.state !== 'inactive') {
      try {
        mediaRecorder.stop()
      } catch {
        releaseTracks()
      }
    } else {
      releaseTracks()
    }
    notifyState()
  }

  const start = async () => {
    if (recording) return false
    const RecorderCtor = getMediaRecorderCtor()
    const getUserMedia =
      typeof navigator !== 'undefined' && navigator.mediaDevices?.getUserMedia
        ? navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
        : null
    if (!RecorderCtor || !getUserMedia) {
      if (typeof onError === 'function') {
        onError(new Error('Voice note recording is not supported in this browser.'))
      }
      return false
    }

    let stream
    try {
      stream = await getUserMedia({ audio: true })
    } catch (err) {
      if (typeof onError === 'function') {
        onError(new Error(err?.message || 'Microphone access was denied.'))
      }
      return false
    }

    let mimeType = ''
    if (typeof RecorderCtor.isTypeSupported === 'function') {
      mimeType = PREFERRED_VOICE_MIMES.find((m) => RecorderCtor.isTypeSupported(m)) || ''
    }

    let rec
    try {
      const opts = {
        ...(mimeType ? { mimeType } : {}),
        audioBitsPerSecond: 24000
      }
      rec = new RecorderCtor(stream, opts)
    } catch {
      try {
        rec = mimeType ? new RecorderCtor(stream, { mimeType }) : new RecorderCtor(stream)
      } catch (err2) {
        stream.getTracks?.().forEach((t) => t.stop())
        if (typeof onError === 'function') {
          onError(new Error(err2?.message || 'Could not start voice recorder.'))
        }
        return false
      }
    }

    mediaStream = stream
    mediaRecorder = rec
    chunks = []
    totalBytes = 0
    cancelled = false
    startedAt = Date.now()
    recording = true

    rec.ondataavailable = (evt) => {
      if (!evt || !evt.data || !evt.data.size) return
      totalBytes += evt.data.size
      chunks.push(evt.data)
      if (totalBytes >= maxBytes && recording) {
        stop()
      }
    }

    rec.onstop = async () => {
      const durationSec = Math.max(1, Math.round((Date.now() - startedAt) / 1000))
      const capturedChunks = chunks
      const recMime = canonicalizeAudioMime(rec.mimeType || mimeType) || 'audio/webm'
      const wasCancelled = cancelled
      chunks = []
      totalBytes = 0
      recording = false
      releaseTracks()
      notifyState()

      if (wasCancelled) return
      if (capturedChunks.length === 0) {
        if (typeof onError === 'function') {
          onError(new Error('No audio was captured.'))
        }
        return
      }
      try {
        const blob = new Blob(capturedChunks, { type: recMime })
        if (!blob || blob.size === 0) {
          if (typeof onError === 'function') {
            onError(new Error('No audio was captured.'))
          }
          return
        }
        const dataUrl = await blobToAudioDataUrl(blob, recMime)
        const voiceNote = normalizeVoiceNote({
          dataUrl,
          mimeType: recMime,
          durationSec
        })
        if (!voiceNote) {
          if (typeof onError === 'function') {
            onError(new Error('Voice note is too long or invalid for encrypted chat.'))
          }
          return
        }
        if (typeof onRecorded === 'function') {
          onRecorded(voiceNote)
        }
      } catch (err) {
        if (typeof onError === 'function') {
          onError(err instanceof Error ? err : new Error('Failed to finalize voice note.'))
        }
      }
    }

    rec.onerror = () => {
      cancelled = true
      recording = false
      chunks = []
      totalBytes = 0
      releaseTracks()
      notifyState()
      if (typeof onError === 'function') {
        onError(new Error('Voice note recording failed.'))
      }
    }

    const useTimeslice = !/^audio\/mp4/i.test(rec.mimeType || mimeType || '')
    if (useTimeslice) {
      rec.start(500)
    } else {
      rec.start()
    }
    tickTimer = setInterval(() => {
      if (!recording) return
      if (getDurationSec() >= maxDurationSec) {
        stop()
        return
      }
      notifyState()
    }, 500)
    notifyState()
    return true
  }

  return {
    start,
    stop,
    cancel,
    destroy: cancel,
    getState: () => ({ recording, durationSec: getDurationSec() })
  }
}

export function renderVoiceRecordControlsHtml({
  recording = false,
  durationSec = 0,
  disabled = false
} = {}) {
  const timerLabel = formatRecordTimer(durationSec)
  return `
    <span class="chat-voice-controls" data-testid="chat-voice-controls">
      <button
        type="button"
        class="btn ${recording ? 'btn-danger chat-voice-btn is-recording' : 'btn-text chat-voice-btn'} btn-sm"
        data-testid="btn-record-voice-note"
        data-recording="${recording ? 'true' : 'false'}"
        aria-label="${recording ? `Stop and send encrypted voice note (${timerLabel})` : 'Record encrypted voice note'}"
        title="${recording ? 'Stop & send encrypted voice note' : 'Record encrypted voice note'}"
        ${disabled ? 'disabled' : ''}
      >
        ${
          recording
            ? `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true" style="display:block;"><rect x="6" y="6" width="12" height="12" rx="2"></rect></svg><span class="chat-voice-timer" data-testid="chat-voice-timer">${timerLabel}</span>`
            : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"></path><path d="M19 10v2a7 7 0 0 1-14 0v-2"></path><line x1="12" y1="19" x2="12" y2="23"></line><line x1="8" y1="23" x2="16" y2="23"></line></svg>`
        }
      </button>
      ${
        recording
          ? `<button type="button" class="btn btn-text btn-sm chat-voice-cancel" data-testid="btn-cancel-voice-note" aria-label="Cancel voice note" title="Cancel voice note">&times;</button>`
          : ''
      }
    </span>
  `
}

export function bindVoiceRecorderDom(wrapper, recorder, { disabled = false } = {}) {
  const slot = wrapper.querySelector('[data-testid="chat-voice-controls"]')
  if (!slot) return

  const updateControlsHtml = (state) => {
    const currentSlot = wrapper.querySelector('[data-testid="chat-voice-controls"]')
    if (!currentSlot) return
    const temp = document.createElement('div')
    temp.innerHTML = renderVoiceRecordControlsHtml({
      recording: Boolean(state?.recording),
      durationSec: Number(state?.durationSec || 0),
      disabled
    }).trim()
    const nextEl = temp.firstElementChild
    if (nextEl && currentSlot.parentNode) {
      currentSlot.parentNode.replaceChild(nextEl, currentSlot)
      attachClickListeners(nextEl)
    }
  }

  const attachClickListeners = (rootEl) => {
    rootEl.querySelector('[data-testid="btn-record-voice-note"]')?.addEventListener('click', () => {
      if (disabled) return
      if (recorder.getState().recording) {
        recorder.stop()
      } else {
        recorder.start()
      }
    })
    rootEl.querySelector('[data-testid="btn-cancel-voice-note"]')?.addEventListener('click', () => {
      recorder.cancel()
    })
  }

  attachClickListeners(slot)
  return updateControlsHtml
}
