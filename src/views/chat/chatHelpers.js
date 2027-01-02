import { escapeHtml, escapeAttr, hasActiveAudioPlayback, preserveEmulatorQuery } from '../viewUtils.js'
import { normalizeVoiceNote, formatVoiceNoteLabel } from '../../core/constants.js'
import { renderSafeMarkdown, hasMarkdownFormatting } from '../../markdown.js'
import { DEFAULT_LOCALE, getIntlLocale, getLocale, t, tn } from '../../i18n/index.js'
import { formatShortTime } from '../utils/dateFormat.js'

const MAX_VOICE_BLOB_CACHE = 60
const voiceBlobUrlCache = new Map()

/**
 * Decodes a validated `data:audio/...;base64,...` URI into an in-memory Blob object URL
 * (cached per URI) so mobile/Safari/Chrome `<audio>` playback and seeking work reliably.
 */
export function dataUrlToBlobUrl(dataUrl, { stripParams = false } = {}) {
  const clean = String(dataUrl || '').trim()
  if (!clean) return ''
  if (
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof atob !== 'function'
  ) {
    return ''
  }
  const cacheKey = `${stripParams ? 'base:' : 'full:'}${clean}`
  if (voiceBlobUrlCache.has(cacheKey)) {
    return voiceBlobUrlCache.get(cacheKey)
  }
  const match = clean.match(/^data:(audio\/[^;]+)(?:;[^,]*)?,(.*)$/i)
  const fullMimeMatch = clean.match(/^data:(audio\/[^,]+);base64,(.*)$/i)
  if (!fullMimeMatch) return ''
  try {
    const mime = stripParams && match ? match[1] : fullMimeMatch[1]
    const b64 = fullMimeMatch[2].replace(/\s+/g, '')
    const binStr = atob(b64)
    const bytes = new Uint8Array(binStr.length)
    for (let i = 0; i < binStr.length; i += 1) {
      bytes[i] = binStr.charCodeAt(i)
    }
    const blob = new Blob([bytes], { type: mime })
    const objectUrl = URL.createObjectURL(blob)
    if (voiceBlobUrlCache.size >= MAX_VOICE_BLOB_CACHE) {
      const oldestKey = voiceBlobUrlCache.keys().next().value
      const oldestUrl = voiceBlobUrlCache.get(oldestKey)
      voiceBlobUrlCache.delete(oldestKey)
      if (oldestUrl && typeof URL.revokeObjectURL === 'function') {
        try {
          URL.revokeObjectURL(oldestUrl)
        } catch {
          // ignore
        }
      }
    }
    voiceBlobUrlCache.set(cacheKey, objectUrl)
    return objectUrl
  } catch {
    return ''
  }
}

/** Parses `#chat?col=...&pwd=...` deep links from QR scans or shared chat URLs. */
export function parseChatShareHashOrQuery(rawInput = '') {
  const source =
    rawInput || (typeof window !== 'undefined' ? `${window.location.hash || ''}${window.location.search || ''}` : '')
  if (!source) return null
  const idx = source.indexOf('#chat?')
  const altIdx = idx >= 0 ? idx + 6 : source.startsWith('#chat?') ? 6 : -1
  let queryPart = ''
  if (altIdx >= 0) {
    queryPart = source.slice(altIdx)
  } else if (source.includes('col=') && source.includes('pwd=')) {
    const qMark = source.indexOf('?')
    queryPart = qMark >= 0 ? source.slice(qMark + 1) : source
  } else {
    return null
  }
  const params = new URLSearchParams(queryPart)
  const docId = String(params.get('col') || params.get('docId') || params.get('id') || '').trim()
  const password = String(params.get('pwd') || params.get('password') || '').trim()
  if (!docId || !password) return null
  return {
    docId,
    password,
    topic: String(params.get('topic') || params.get('title') || '').trim(),
    shopName: String(params.get('shop') || '').trim(),
    creatorName: String(params.get('name') || '').trim()
  }
}

export function isOwnChatMessage(
  msg,
  { myPublicKey = '', clientId = '', role = '', displayName = '', localSentMsgIds = null } = {}
) {
  if (!msg) return false
  if (msg.msgId && localSentMsgIds && localSentMsgIds.has(msg.msgId)) return true
  const activeKey = myPublicKey || clientId || ''
  const msgKey = msg.writerPublicKey || msg.senderPublicKey || ''
  if (msgKey && activeKey) {
    return msgKey === activeKey
  }
  const myRole = String(role || '').trim()
  const myName = String(displayName || '').trim().toLowerCase()
  const msgRole = String(msg.senderRole || '').trim()
  const msgName = String(msg.senderName || '').trim().toLowerCase()
  if (msgRole && myRole && msgRole !== myRole) return false
  if (myName && msgName) return msgName === myName
  return Boolean(msgRole && myRole && msgRole === myRole)
}

export function mergeChatMessages(thread, remoteChatMessages = []) {
  const localMsgs = Object.keys(thread?.chat || {}).map((k) => {
    const item = thread.chat[k]
    const ts = parseInt(k.split('-')[0], 10) || item.timestamp || 0
    const voiceNote = normalizeVoiceNote(item.voiceNote)
    return {
      msgId: k,
      text:
        item.txt ||
        item.text ||
        (voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : ''),
      ...(voiceNote ? { voiceNote } : {}),
      senderName: item.senderName || k.split('-')[1] || t('chat.user'),
      senderRole: item.senderRole || '',
      senderPublicKey: item.senderPublicKey || item.writerPublicKey || '',
      writerPublicKey: item.writerPublicKey || item.senderPublicKey || '',
      timestamp: ts,
      verified: Boolean(item.verified),
      synced: Boolean(item.synced || item.verified),
      pending: Boolean(item.pending && !item.synced && !item.verified)
    }
  })
  const map = new Map()
  ;[...localMsgs, ...(remoteChatMessages || [])].forEach((m) => {
    if (m && (m.text || m.txt || m.voiceNote)) {
      const voiceNote = normalizeVoiceNote(m.voiceNote)
      const normalized = {
        ...m,
        text: m.text || m.txt || (voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : ''),
        ...(voiceNote ? { voiceNote } : {})
      }
      const key = normalized.msgId || `${normalized.timestamp}_${normalized.text}`
      const prev = map.get(key)
      if (prev) {
        const nextVerified = Boolean(prev.verified || normalized.verified)
        const nextSynced = Boolean(prev.synced || normalized.synced || nextVerified)
        const nextPending = nextSynced ? false : Boolean(prev.pending || normalized.pending)
        map.set(key, {
          ...prev,
          ...normalized,
          voiceNote: normalized.voiceNote || prev.voiceNote,
          verified: nextVerified,
          synced: nextSynced,
          pending: nextPending
        })
      } else {
        map.set(key, normalized)
      }
    }
  })
  return Array.from(map.values()).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
}

export function formatChatTimestamp(timestamp, now = Date.now()) {
  const ts = Number(timestamp || 0)
  if (!ts || !Number.isFinite(ts)) return ''
  const msgDate = new Date(ts)
  const nowDate = new Date(now)
  const msgDay = new Date(msgDate.getFullYear(), msgDate.getMonth(), msgDate.getDate()).getTime()
  const today = new Date(nowDate.getFullYear(), nowDate.getMonth(), nowDate.getDate()).getTime()
  const diffDays = Math.round((today - msgDay) / 86400000)
  if (diffDays >= 1) {
    return tn('chat.days_ago', diffDays)
  }
  const timeLocale = getLocale() === DEFAULT_LOCALE ? [] : getIntlLocale()
  return formatShortTime(msgDate, timeLocale)
}

function formatVoiceClock(sec = 0) {
  const clean = Math.max(0, Math.floor(Number(sec) || 0))
  const m = Math.floor(clean / 60)
  const s = clean % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export function renderChatMessageBubblesHtml(messages = [], ownOpts = {}) {
  if (!messages || messages.length === 0) {
    return '<div class="panel-hint">No messages yet. Send one below.</div>'
  }
  return messages
    .map((m) => {
      const own = isOwnChatMessage(m, ownOpts)
      const roleClass =
        m.senderRole === 'shop' || m.senderRole === 'mechanic' || m.senderRole === 'receptionist'
          ? 'chat-msg-shop'
          : 'chat-msg-customer'
      const sideClass = own ? 'chat-msg-self' : 'chat-msg-other'
      const sideLabel = own ? 'self' : 'other'
      const voiceNote = normalizeVoiceNote(m.voiceNote)
      const msgKey = String(m.msgId || `${m.timestamp || 0}_${m.text || ''}`)
      const isPending = Boolean(
        m.pending || (ownOpts?.pendingMsgIds && m.msgId && ownOpts.pendingMsgIds.has(m.msgId))
      )
      const pendingClass = isPending ? ' chat-msg-pending' : ''
      const pendingAttr = isPending ? ' data-pending="1"' : ''
      const durationSec = voiceNote ? Number(voiceNote.durationSec || 0) : 0
      const voiceHtml = voiceNote
        ? `
          <div class="chat-voice-note-box" data-testid="chat-voice-note-bubble">
            <div class="chat-voice-note-meta">
              <span>&#128274; ${escapeHtml(formatVoiceNoteLabel(durationSec))}</span>
            </div>
            <div class="chat-voice-player-bar" data-testid="chat-voice-player-bar">
              <button
                type="button"
                class="btn btn-primary btn-sm chat-voice-play-btn"
                data-testid="btn-play-voice-note"
                aria-label="${t('chat.play_voice_note')}"
                title="${t('chat.play_voice_note')}"
              >&#9654;</button>
              <input
                type="range"
                class="chat-voice-seek"
                data-testid="chat-voice-seek"
                min="0"
                max="100"
                value="0"
                step="0.1"
                aria-label="Voice note progress"
              />
              <span class="chat-voice-time-readout" data-testid="chat-voice-time-readout">0:00 / ${escapeHtml(formatVoiceClock(durationSec))}</span>
            </div>
            <audio preload="auto" class="chat-voice-audio-el" data-testid="chat-voice-note-player" data-voice-duration="${durationSec}" data-voice-src="${escapeAttr(voiceNote.dataUrl)}" src="${escapeAttr(voiceNote.dataUrl)}"></audio>
            <div class="chat-voice-error" data-testid="chat-voice-error" hidden></div>
          </div>
        `
        : ''
      const defaultVoiceLbl = voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : ''
      const showText = !voiceNote || (m.text && m.text.trim() && m.text.trim() !== defaultVoiceLbl)
      const msgTextHtml = showText
        ? hasMarkdownFormatting(m.text || '')
          ? `<div class="chat-msg-text chat-msg-markdown">${renderSafeMarkdown(m.text || '')}</div>`
          : `<div class="chat-msg-text">${escapeHtml(m.text || '')}</div>`
        : ''
      return `
        <div class="chat-msg-item ${roleClass} ${sideClass}${pendingClass}" data-chat-side="${sideLabel}" data-msg-id="${escapeAttr(msgKey)}"${pendingAttr}>
          <div class="chat-msg-meta">
            <strong>${escapeHtml(m.senderName || t('chat.user'))}${own ? ' (' + t('chat.you') + ')' : ''}</strong>
            <span>${isPending ? t('chat.sending') : formatChatTimestamp(m.timestamp)}</span>
          </div>
          ${voiceHtml}
          ${msgTextHtml}
        </div>
      `
    })
    .join('')
}

export function renderChatMarkdownPreviewHtml({
  id = 'chat-markdown-preview',
  testId = 'chat-markdown-preview'
} = {}) {
  return `
    <div
      id="${escapeAttr(id)}"
      class="chat-markdown-preview-bubble"
      data-testid="${escapeAttr(testId)}"
      data-chat-preview-bubble="1"
      aria-live="polite"
      hidden
    >
      <div class="chat-msg-meta">
        <strong class="chat-preview-badge">&#9998; Preview &middot; not sent yet</strong>
      </div>
      <div class="chat-msg-text chat-msg-markdown" data-testid="${escapeAttr(testId)}-body"></div>
    </div>
  `
}

/**
 * Binds live Markdown detection and conditional preview rendering inside the chat window.
 * The preview bubble stays hidden for plain text and reveals with a green outline
 * whenever Markdown syntax is detected in the unsent draft.
 */
const QUICK_MARKDOWN_HINT_RE =
  /(?:^|\n)\s*(?:#{1,6}\s|[-*+]\s|\d+\.\s|>\s|---+\s*$)|[*_`[\]]/
const MARKDOWN_TAG_RE = /<(?:strong|em|code|a|img|h[1-6]|ul|ol|li|blockquote|hr)\b/i

export function bindChatMarkdownPreview(inputEl, previewEl, listEl = null) {
  let resizeRafId = null
  let lastHeightPx = 0
  let lastValLen = 0
  let lastHasNewline = false
  const scheduleResize = (val) => {
    if (!inputEl || inputEl.tagName !== 'TEXTAREA') return
    if (!val) {
      if (resizeRafId && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(resizeRafId)
        resizeRafId = null
      }
      if (inputEl.style.height) {
        inputEl.style.height = ''
      }
      lastHeightPx = 0
      lastValLen = 0
      lastHasNewline = false
      return
    }
    const applyHeight = () => {
      resizeRafId = null
      if (!inputEl.isConnected) return
      const hasNewline = val.includes('\n')
      const mayShrink =
        lastHeightPx > 40 && (val.length < lastValLen || (lastHasNewline && !hasNewline))
      if (mayShrink) {
        inputEl.style.height = 'auto'
      }
      const sh = inputEl.scrollHeight
      const nextPx = sh > 0 ? Math.min(120, Math.max(40, sh)) : 0
      if (nextPx > 0 && nextPx !== lastHeightPx) {
        inputEl.style.height = `${nextPx}px`
        lastHeightPx = nextPx
      }
      lastValLen = val.length
      lastHasNewline = hasNewline
    }
    if (typeof requestAnimationFrame === 'function') {
      if (resizeRafId) cancelAnimationFrame(resizeRafId)
      resizeRafId = requestAnimationFrame(applyHeight)
    } else {
      applyHeight()
    }
  }

  const update = () => {
    if (!inputEl) return
    const val = String(inputEl.value || '')
    scheduleResize(val)
    if (!previewEl) return
    const bodyEl =
      previewEl.querySelector('.chat-msg-text') || previewEl.lastElementChild || previewEl
    if (val.trim() && QUICK_MARKDOWN_HINT_RE.test(val)) {
      const rendered = renderSafeMarkdown(val)
      if (MARKDOWN_TAG_RE.test(rendered)) {
        bodyEl.innerHTML = rendered
        previewEl.hidden = false
        const scrollHost = listEl || previewEl.parentElement
        if (scrollHost) {
          scrollHost.scrollTop = scrollHost.scrollHeight
        }
        return
      }
    }
    if (!previewEl.hidden || bodyEl.innerHTML) {
      bodyEl.innerHTML = ''
      previewEl.hidden = true
    }
  }

  if (inputEl) {
    inputEl.addEventListener('input', update)
    update()
  }
  return update
}

/**
 * Hydrates `<audio data-testid="chat-voice-note-player">` elements inside `container`
 * with cached Blob URLs, unified cross-browser play/seek UI sync, Firefox WebM duration
 * resolution, and progressive format fallbacks.
 */
export function hydrateVoiceAudioPlayers(container) {
  if (!container || typeof container.querySelectorAll !== 'function') return
  container.querySelectorAll('[data-testid="chat-voice-note-player"]').forEach((audio) => {
    const dataVoiceSrc = audio.getAttribute('data-voice-src') || audio.getAttribute('src') || ''
    if (!dataVoiceSrc) return
    if (audio.dataset.hydratedVoiceSrc !== dataVoiceSrc) {
      audio.dataset.hydratedVoiceSrc = dataVoiceSrc
      audio.dataset.fallbackStage = '0'
      const blobUrl = dataUrlToBlobUrl(dataVoiceSrc)
      if (blobUrl) {
        audio.src = blobUrl
      }
    }
    if (audio.dataset.voiceBound === '1') return
    audio.dataset.voiceBound = '1'

    const boxEl = audio.closest('[data-testid="chat-voice-note-bubble"]') || audio.parentElement
    const playBtn = boxEl?.querySelector('[data-testid="btn-play-voice-note"]')
    const seekEl = boxEl?.querySelector('[data-testid="chat-voice-seek"]')
    const timeEl = boxEl?.querySelector('[data-testid="chat-voice-time-readout"]')
    const errBox = boxEl?.querySelector('[data-testid="chat-voice-error"]')
    const fallbackDuration = Number(audio.getAttribute('data-voice-duration') || '0') || 0

    const getEffectiveDuration = () => {
      const d = Number(audio.duration)
      return Number.isFinite(d) && d > 0 ? d : fallbackDuration
    }

    const syncUi = () => {
      const playing = !audio.paused && !audio.ended
      if (playBtn) {
        playBtn.innerHTML = playing ? '&#10074;&#10074;' : '&#9654;'
        playBtn.classList.toggle('is-playing', playing)
        playBtn.setAttribute('aria-label', playing ? t('chat.pause_voice_note') : t('chat.play_voice_note'))
        playBtn.title = playing ? t('chat.pause_voice_note') : t('chat.play_voice_note')
      }
      const total = getEffectiveDuration()
      const current = audio.ended ? 0 : Math.min(total || Infinity, Number(audio.currentTime || 0) || 0)
      if (seekEl) {
        seekEl.disabled = !(total > 0)
        seekEl.value = total > 0 ? String(Math.min(100, (current / total) * 100)) : '0'
      }
      if (timeEl) {
        timeEl.textContent = `${formatVoiceClock(current)} / ${formatVoiceClock(total)}`
      }
    }

    syncUi()

    if (playBtn) {
      playBtn.addEventListener('click', () => {
        if (errBox) errBox.hidden = true
        if (!audio.paused && !audio.ended) {
          audio.pause()
          syncUi()
          return
        }
        if (typeof document !== 'undefined') {
          document.querySelectorAll('audio').forEach((other) => {
            if (other !== audio && !other.paused && !other.ended) {
              try {
                other.pause()
              } catch {
                // ignore
              }
            }
          })
        }
        if (audio.ended) {
          try {
            audio.currentTime = 0
          } catch {
            // ignore
          }
        }
        try {
          const playRes = audio.play()
          if (playRes && typeof playRes.catch === 'function') {
            playRes.catch(() => {
              syncUi()
              if (errBox) {
                errBox.textContent = t('chat.unable_to_play_voice')
                errBox.hidden = false
              }
            })
          }
        } catch {
          syncUi()
        }
      })
    }

    if (seekEl) {
      const handleSeek = () => {
        const total = getEffectiveDuration()
        if (total > 0) {
          const pct = Math.max(0, Math.min(100, Number(seekEl.value || 0)))
          try {
            audio.currentTime = (pct / 100) * total
          } catch {
            // ignore
          }
        }
        syncUi()
      }
      seekEl.addEventListener('input', handleSeek)
      seekEl.addEventListener('change', handleSeek)
    }

    audio.addEventListener('play', syncUi)
    audio.addEventListener('playing', syncUi)
    audio.addEventListener('pause', syncUi)
    audio.addEventListener('ended', () => {
      try {
        audio.currentTime = 0
      } catch {
        // ignore
      }
      syncUi()
    })
    audio.addEventListener('timeupdate', syncUi)
    audio.addEventListener('durationchange', syncUi)

    audio.addEventListener('loadedmetadata', () => {
      if (audio.duration === Infinity && audio.paused && !audio.dataset.durationProbed) {
        audio.dataset.durationProbed = '1'
        const resetTime = () => {
          if (audio.paused) {
            try {
              audio.currentTime = 0
            } catch {
              // ignore
            }
          }
          syncUi()
        }
        audio.addEventListener('seeked', resetTime, { once: true })
        audio.addEventListener('timeupdate', resetTime, { once: true })
        try {
          audio.currentTime = 1e101
        } catch {
          // ignore
        }
      } else {
        syncUi()
      }
    })

    audio.addEventListener('error', () => {
      const stage = Number(audio.dataset.fallbackStage || '0')
      if (stage === 0) {
        audio.dataset.fallbackStage = '1'
        const bareBlobUrl = dataUrlToBlobUrl(dataVoiceSrc, { stripParams: true })
        if (bareBlobUrl && audio.src !== bareBlobUrl) {
          audio.src = bareBlobUrl
          return
        }
      }
      if (stage <= 1) {
        audio.dataset.fallbackStage = '2'
        if (audio.getAttribute('src') !== dataVoiceSrc) {
          audio.src = dataVoiceSrc
          return
        }
      }
      syncUi()
      if (errBox) {
        errBox.textContent = t('chat.unable_to_play_voice')
        errBox.hidden = false
      }
    })
  })
}

/**
 * Immediately inserts a green pending copy of an outgoing message into the chat list
 * so the user sees instant feedback before persistence/cloud sync completes.
 */
export function appendPendingChatMessageBubble(listEl, text, { senderName = t('chat.you'), msgId = '' } = {}) {
  if (!listEl || typeof document === 'undefined') return null
  const cleanText = String(text || '').trim()
  if (!cleanText) return null
  const bubble = document.createElement('div')
  bubble.className = 'chat-msg-item chat-msg-self chat-msg-pending'
  bubble.setAttribute('data-chat-side', 'self')
  bubble.setAttribute('data-pending', '1')
  bubble.setAttribute('data-chat-pending-bubble', '1')
  bubble.setAttribute('data-testid', 'chat-pending-bubble')
  if (msgId) bubble.setAttribute('data-msg-id', msgId)
  const msgTextHtml = hasMarkdownFormatting(cleanText)
    ? `<div class="chat-msg-text chat-msg-markdown">${renderSafeMarkdown(cleanText)}</div>`
    : `<div class="chat-msg-text">${escapeHtml(cleanText)}</div>`
  bubble.innerHTML = `
    <div class="chat-msg-meta">
      <strong>${escapeHtml(senderName)} (You)</strong>
      <span>${t('chat.sending')}</span>
    </div>
    ${msgTextHtml}
  `
  const previewEl = listEl.querySelector?.('[data-chat-preview-bubble="1"]') || null
  if (previewEl) {
    listEl.insertBefore(bubble, previewEl)
  } else {
    listEl.appendChild(bubble)
  }
  listEl.scrollTop = listEl.scrollHeight
  return bubble
}

function buildMessagesRenderSignature(messages = [], ownOpts = {}) {
  return (messages || [])
    .map((m) => {
      const own = isOwnChatMessage(m, ownOpts) ? '1' : '0'
      const pending =
        m.pending || (ownOpts?.pendingMsgIds && m.msgId && ownOpts.pendingMsgIds.has(m.msgId))
          ? '1'
          : '0'
      const key = String(m.msgId || `${m.timestamp || 0}_${m.text || ''}`)
      const voiceSig = m.voiceNote ? `${m.voiceNote.durationSec || 0}:${String(m.voiceNote.dataUrl || '').length}` : ''
      return `${key}|${own}|${pending}|${m.senderName || ''}|${m.timestamp || 0}|${m.text || ''}|${m.verified ? '1' : '0'}|${voiceSig}`
    })
    .join('\n')
}

/**
 * Updates a chat messages container without destroying unchanged DOM nodes or
 * interrupting an actively playing voice note `<audio>` element.
 */
export function renderChatMessagesToContainer(listEl, messages = [], ownOpts = {}) {
  if (!listEl) return false
  const previewEl = listEl.querySelector?.('[data-chat-preview-bubble="1"]') || null
  const nextSig = buildMessagesRenderSignature(messages, ownOpts)
  const prevSig = listEl.dataset?.chatRenderSig || ''
  const lastMsg = messages && messages.length > 0 ? messages[messages.length - 1] : null
  const nextTailKey = lastMsg ? String(lastMsg.msgId || `${lastMsg.timestamp || 0}_${lastMsg.text || ''}`) : ''
  const prevTailKey = listEl.dataset?.chatTailKey || ''

  const renderedMsgCount = Array.from(listEl.children || []).filter(
    (c) => c && c.getAttribute?.('data-chat-preview-bubble') !== '1'
  ).length

  if (prevSig === nextSig && renderedMsgCount > 0) {
    if (previewEl) listEl.appendChild(previewEl)
    hydrateVoiceAudioPlayers(listEl)
    return false
  }

  const nextHtml = renderChatMessageBubblesHtml(messages, ownOpts)

  if (hasActiveAudioPlayback(listEl) && typeof document !== 'undefined') {
    const temp = document.createElement('div')
    temp.innerHTML = nextHtml
    const nextNodes = Array.from(temp.children)
    const existingById = new Map()
    Array.from(listEl.children).forEach((child) => {
      if (child.getAttribute?.('data-chat-preview-bubble') === '1') return
      const id = child.getAttribute?.('data-msg-id')
      if (id) existingById.set(id, child)
    })

    if (nextNodes.length > 0 && nextNodes.every((n) => n.getAttribute('data-msg-id'))) {
      const keepIds = new Set(nextNodes.map((n) => n.getAttribute('data-msg-id')))
      Array.from(listEl.children).forEach((child) => {
        if (child.getAttribute?.('data-chat-preview-bubble') === '1') return
        const id = child.getAttribute?.('data-msg-id')
        const playingInside = Boolean(
          child.querySelector &&
            Array.from(child.querySelectorAll('audio')).some((a) => !a.paused && !a.ended)
        )
        if (!playingInside && (!id || !keepIds.has(id))) {
          child.remove()
        }
      })

      let cursor =
        listEl.firstElementChild === previewEl ? null : listEl.firstElementChild
      nextNodes.forEach((nextNode) => {
        const id = nextNode.getAttribute('data-msg-id')
        const existing = existingById.get(id)
        if (existing) {
          const playingInside = Array.from(existing.querySelectorAll('audio')).some(
            (a) => !a.paused && !a.ended
          )
          if (playingInside) {
            if (cursor === existing) {
              cursor =
                cursor.nextElementSibling === previewEl ? null : cursor.nextElementSibling
            } else {
              listEl.insertBefore(existing, cursor || previewEl)
            }
            return
          }
          existing.replaceWith(nextNode)
          if (cursor === existing) {
            cursor =
              nextNode.nextElementSibling === previewEl ? null : nextNode.nextElementSibling
          }
        } else {
          listEl.insertBefore(nextNode, cursor || previewEl)
        }
      })

      if (previewEl) listEl.appendChild(previewEl)
      listEl.dataset.chatRenderSig = nextSig
      listEl.dataset.chatTailKey = nextTailKey
      hydrateVoiceAudioPlayers(listEl)
      if (nextTailKey && nextTailKey !== prevTailKey) {
        listEl.scrollTop = listEl.scrollHeight
      }
      return true
    }
  }

  if (previewEl) previewEl.remove()
  listEl.innerHTML = nextHtml
  if (previewEl) listEl.appendChild(previewEl)
  listEl.dataset.chatRenderSig = nextSig
  listEl.dataset.chatTailKey = nextTailKey
  hydrateVoiceAudioPlayers(listEl)
  if (nextTailKey !== prevTailKey || !prevSig) {
    listEl.scrollTop = listEl.scrollHeight
  }
  return true
}

export function renderConversationEndedBannerHtml(
  conversationEnded,
  { includeRemoveBtn = false } = {}
) {
  if (!conversationEnded || typeof conversationEnded !== 'object') return ''
  const who = String(conversationEnded.endedByName || '').trim() || t('chat.the_other_user')
  return `
    <div class="status-banner status-banner-info chat-ended-banner" data-testid="conversation-ended-banner" role="status">
      <span><strong>${escapeHtml(who)}</strong> ${escapeHtml(t('auto.chat.ended_banner_after'))}</span>
      ${
        includeRemoveBtn
          ? `<button type="button" id="btn-remove-ended-conv" data-testid="btn-remove-ended-conv" class="btn btn-secondary btn-sm">${escapeHtml(t('auto.chat.remove_btn'))}</button>`
          : ''
      }
    </div>
  `
}

export function renderChatSoundButtonHtml(chatSoundOn = true) {
  return `
    <button
      type="button"
      id="btn-toggle-chat-sound"
      data-testid="btn-toggle-chat-sound"
      class="btn btn-text btn-sm"
      style="padding: 6px 8px; flex-shrink: 0;"
      aria-label="${chatSoundOn ? t('chat.mute_chat_sound') : t('chat.unmute_chat_sound')}"
      aria-pressed="${chatSoundOn ? 'true' : 'false'}"
      data-sound-enabled="${chatSoundOn ? 'true' : 'false'}"
      title="${chatSoundOn ? t('chat.chat_sound_on') : t('chat.chat_sound_off')}"
    >
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">
        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
        ${
          chatSoundOn
            ? '<path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>'
            : '<line x1="22" y1="2" x2="2" y2="22" data-testid="chat-sound-off-slash"></line>'
        }
      </svg>
    </button>
  `
}

export function renderChatNotificationWarningHtml({
  permission = 'unsupported',
  jobId = ''
} = {}) {
  if (!permission || permission === 'granted' || permission === 'unsupported') {
    return ''
  }
  if (permission === 'denied') {
    const notifHref = jobId
      ? `/notifications?job=${encodeURIComponent(jobId)}`
      : '/notifications'
    return `
      <div class="status-banner status-banner-warning" data-testid="chat-notifications-warning" role="alert" style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin: 8px 0;">
        <span>
          <strong>Notifications are blocked.</strong> We won't be able to tell you when your bike is ready or when there are new chat messages.
        </span>
        <a href="${escapeAttr(preserveEmulatorQuery(notifHref))}" class="btn btn-secondary btn-sm" data-testid="btn-fix-chat-notifications" style="flex-shrink:0;">Fix Notifications</a>
      </div>
    `
  }
  return `
    <div class="status-banner status-banner-warning" data-testid="chat-notifications-warning" role="status" style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; margin: 8px 0;">
      <span>
        <strong>${t('chat.notifications_off_title')}</strong> ${t('chat.notifications_off_body')}
      </span>
      <button type="button" id="btn-enable-chat-notifications" data-testid="btn-enable-chat-notifications" class="btn btn-primary btn-sm" style="flex-shrink:0;">&#128276; ${t('chat.turn_on_notifications')}</button>
    </div>
  `
}

export function bindChatNotificationWarning(container, { localFirst, onPermissionChanged } = {}) {
  const btn = container?.querySelector?.('#btn-enable-chat-notifications')
  if (!btn || typeof localFirst?.requestBrowserNotificationPermission !== 'function') return
  btn.addEventListener('click', () => {
    Promise.resolve(localFirst.requestBrowserNotificationPermission())
      .then(() => {
        if (typeof onPermissionChanged === 'function') onPermissionChanged()
      })
      .catch(() => {
        if (typeof onPermissionChanged === 'function') onPermissionChanged()
      })
  })
}
