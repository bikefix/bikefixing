import { escapeHtml } from '../viewUtils.js'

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
    return {
      msgId: k,
      text: item.txt || item.text || '',
      senderName: item.senderName || k.split('-')[1] || 'Local',
      senderRole: item.senderRole || '',
      senderPublicKey: item.senderPublicKey || item.writerPublicKey || '',
      writerPublicKey: item.writerPublicKey || item.senderPublicKey || '',
      timestamp: ts,
      verified: Boolean(item.verified)
    }
  })
  const map = new Map()
  ;[...localMsgs, ...(remoteChatMessages || [])].forEach((m) => {
    if (m && (m.text || m.txt)) {
      const key = m.msgId || `${m.timestamp}_${m.text}`
      const prev = map.get(key)
      map.set(key, prev ? { ...prev, ...m, verified: Boolean(prev.verified || m.verified) } : m)
    }
  })
  return Array.from(map.values()).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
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
      return `
        <div class="chat-msg-item ${roleClass} ${sideClass}" data-chat-side="${sideLabel}">
          <div class="chat-msg-meta">
            <strong>${escapeHtml(m.senderName || 'User')}${own ? ' (You)' : ''}</strong>
            <span>${m.timestamp ? new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
          </div>
          <div class="chat-msg-text">${escapeHtml(m.text || '')}</div>
        </div>
      `
    })
    .join('')
}

export function renderConversationEndedBannerHtml(
  conversationEnded,
  { includeRemoveBtn = false } = {}
) {
  if (!conversationEnded || typeof conversationEnded !== 'object') return ''
  const who = String(conversationEnded.endedByName || '').trim() || 'The other user'
  return `
    <div class="status-banner status-banner-info chat-ended-banner" data-testid="conversation-ended-banner" role="status">
      <span><strong>${escapeHtml(who)}</strong> ended this conversation.</span>
      ${
        includeRemoveBtn
          ? `<button type="button" id="btn-remove-ended-conv" data-testid="btn-remove-ended-conv" class="btn btn-secondary btn-sm">Remove</button>`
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
      aria-label="${chatSoundOn ? 'Mute chat sound' : 'Unmute chat sound'}"
      aria-pressed="${chatSoundOn ? 'true' : 'false'}"
      data-sound-enabled="${chatSoundOn ? 'true' : 'false'}"
      title="${chatSoundOn ? 'Chat sound on (click to mute)' : 'Chat sound off (click to unmute)'}"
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
