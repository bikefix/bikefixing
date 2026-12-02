import { STORAGE_KEYS } from './constants.js'

let sharedAudioCtx = null
let sharedNoiseBuffer = null
let lastPlayedAt = 0
let gesturePrimed = false
let playCount = 0

function getAudioContextConstructor() {
  if (typeof window === 'undefined') return null
  return window.AudioContext || window.webkitAudioContext || null
}

function getOrCreateAudioContext() {
  if (sharedAudioCtx && sharedAudioCtx.state !== 'closed') {
    return sharedAudioCtx
  }
  const AudioCtx = getAudioContextConstructor()
  if (!AudioCtx) return null
  try {
    sharedAudioCtx = new AudioCtx()
    sharedNoiseBuffer = null
    return sharedAudioCtx
  } catch {
    return null
  }
}

function getNoiseBuffer(ctx) {
  if (sharedNoiseBuffer && sharedNoiseBuffer.sampleRate === ctx.sampleRate) {
    return sharedNoiseBuffer
  }
  const length = Math.max(1, Math.floor(ctx.sampleRate * 0.014))
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate)
  const data = buffer.getChannelData(0)
  for (let i = 0; i < length; i++) {
    // Sharp decaying percussive impulse shaped like a steel freehub pawl snap
    const env = Math.pow(1 - i / length, 2.6)
    data[i] = (Math.random() * 2 - 1) * env
  }
  sharedNoiseBuffer = buffer
  return buffer
}

export function isFreewheelSoundEnabled() {
  if (typeof localStorage === 'undefined') return true
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.CHAT_SOUND_ENABLED)
    if (raw === 'false' || raw === '0' || raw === 'off') return false
  } catch {
    // ignore
  }
  return true
}

export function setFreewheelSoundEnabled(enabled) {
  const next = Boolean(enabled)
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEYS.CHAT_SOUND_ENABLED, next ? 'true' : 'false')
    } catch {
      // ignore
    }
  }
  return next
}

export function getFreewheelPlayCount() {
  return playCount
}

export function resetFreewheelPlayState() {
  playCount = 0
  lastPlayedAt = 0
  if (typeof window !== 'undefined') {
    window.__BIKEFIX_FREEWHEEL_PLAYS__ = 0
  }
}

/**
 * Registers one-time passive user gesture listeners so the browser's Web Audio
 * context unlocks cleanly and can play incoming freewheel alerts immediately.
 */
export function primeFreewheelAudio() {
  if (gesturePrimed || typeof window === 'undefined' || !getAudioContextConstructor()) return
  gesturePrimed = true
  const unlock = () => {
    const ctx = getOrCreateAudioContext()
    if (ctx && ctx.state === 'suspended' && typeof ctx.resume === 'function') {
      ctx.resume().catch(() => {})
    }
    window.removeEventListener('pointerdown', unlock, true)
    window.removeEventListener('keydown', unlock, true)
  }
  window.addEventListener('pointerdown', unlock, true)
  window.addEventListener('keydown', unlock, true)
}

/**
 * Synthesizes a realistic bicycle freewheel hub ratchet burst (~0.48s) using
 * the Web Audio API (100% offline, zero external audio files).
 *
 * Models 12 crisp steel-on-aluminum pawl clicks gently decelerating as a rear
 * wheel coasts down briefly.
 */
export function playFreewheelSound(options = {}) {
  const force = Boolean(options.force)
  if (!force && !isFreewheelSoundEnabled()) {
    return { played: false, reason: 'muted' }
  }

  const nowMs = Date.now()
  const minIntervalMs =
    typeof options.minIntervalMs === 'number' ? Math.max(0, options.minIntervalMs) : 250
  if (!force && minIntervalMs > 0 && nowMs - lastPlayedAt < minIntervalMs) {
    return { played: false, reason: 'cooldown' }
  }

  lastPlayedAt = nowMs
  playCount += 1
  if (typeof window !== 'undefined') {
    window.__BIKEFIX_FREEWHEEL_PLAYS__ = playCount
    window.__BIKEFIX_LAST_FREEWHEEL_SOUND_AT__ = nowMs
  }

  const ctx = getOrCreateAudioContext()
  if (!ctx) {
    return { played: true, synthesized: false, reason: 'no_audio_context', playCount }
  }

  const scheduleRatchetBurst = () => {
    try {
      const clickCount =
        typeof options.clicks === 'number' && options.clicks >= 3 && options.clicks <= 24
          ? Math.round(options.clicks)
          : 12
      const baseVolume =
        typeof options.volume === 'number' ? Math.min(0.6, Math.max(0.05, options.volume)) : 0.3

      const masterGain = ctx.createGain()
      masterGain.gain.setValueAtTime(baseVolume, ctx.currentTime)
      masterGain.connect(ctx.destination)

      const noiseBuffer = getNoiseBuffer(ctx)
      let offset = 0.01

      for (let i = 0; i < clickCount; i++) {
        const progress = i / Math.max(1, clickCount - 1)
        const t = ctx.currentTime + offset
        // Slight per-tooth acoustic variance (machined ratchet ring) + coasting fade
        const toothJitter = ((i * 37) % 11) / 11 - 0.5
        const clickLevel = (1 - progress * 0.42) * (0.9 + toothJitter * 0.16)

        // 1. Crisp metallic pawl snap (band-passed noise transient)
        const noise = ctx.createBufferSource()
        noise.buffer = noiseBuffer
        const bandpass = ctx.createBiquadFilter()
        bandpass.type = 'bandpass'
        bandpass.frequency.setValueAtTime(3900 + toothJitter * 700, t)
        bandpass.Q.setValueAtTime(4.2, t)

        const noiseGain = ctx.createGain()
        noiseGain.gain.setValueAtTime(0.0001, t)
        noiseGain.gain.linearRampToValueAtTime(clickLevel * 1.15, t + 0.0008)
        noiseGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.009)

        noise.connect(bandpass)
        bandpass.connect(noiseGain)
        noiseGain.connect(masterGain)
        noise.start(t)
        noise.stop(t + 0.011)

        // 2. Hollow aluminum freehub body tick (very short downward-sweeping triangle)
        const osc = ctx.createOscillator()
        osc.type = 'triangle'
        const startFreq = 2550 + toothJitter * 260
        osc.frequency.setValueAtTime(startFreq, t)
        osc.frequency.exponentialRampToValueAtTime(startFreq * 0.68, t + 0.008)

        const highpass = ctx.createBiquadFilter()
        highpass.type = 'highpass'
        highpass.frequency.setValueAtTime(1250, t)

        const oscGain = ctx.createGain()
        oscGain.gain.setValueAtTime(0.0001, t)
        oscGain.gain.linearRampToValueAtTime(clickLevel * 0.45, t + 0.0007)
        oscGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.0095)

        osc.connect(highpass)
        highpass.connect(oscGain)
        oscGain.connect(masterGain)
        osc.start(t)
        osc.stop(t + 0.011)

        // Coasting deceleration: fast crisp ticks slowing smoothly like a spinning hub
        offset += 0.022 + Math.pow(progress, 1.55) * 0.034
      }
    } catch {
      // Ignore Web Audio errors on restricted devices
    }
  }

  if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
    ctx.resume().then(scheduleRatchetBurst).catch(() => {})
  } else {
    scheduleRatchetBurst()
  }

  return { played: true, synthesized: true, playCount }
}
