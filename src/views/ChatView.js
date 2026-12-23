import localFirst from '../localFirst.js'
import { isBlankOrGenericDisplayName } from '../core/geoPricing.js'
import {
  escapeHtml,
  escapeAttr,
  preserveEmulatorQuery,
  createBackgroundRenderGuard,
  captureInputDrafts,
  restoreInputDrafts
} from './viewUtils.js'
import {
  parseChatShareHashOrQuery,
  mergeChatMessages,
  renderChatMessagesToContainer,
  renderChatMarkdownPreviewHtml,
  bindChatMarkdownPreview,
  renderConversationEndedBannerHtml,
  renderChatSoundButtonHtml,
  renderChatNotificationWarningHtml,
  bindChatNotificationWarning,
  appendPendingChatMessageBubble
} from './chat/chatHelpers.js'
import {
  createVoiceNoteRecorder,
  renderVoiceRecordControlsHtml,
  bindVoiceRecorderDom
} from './chat/voiceRecorder.js'
import { createLongPressContextMenu } from './contextMenu.js'

export function renderChatView(container, app, params = {}) {
  localFirst.loadState()
  const wrapper = document.createElement('div')
  wrapper.className = 'chat-view-root'
  container.appendChild(wrapper)

  let selectedId = params?.id ? decodeURIComponent(String(params.id)) : ''
  let showShareQrPanel = false
  let chatMoreOpen = false
  let remoteChatMessages = []
  let activeChatSub = null
  let activeSubKey = ''
  let myPublicKey = localFirst.CLIENT_ID || ''
  let statusBanner = ''
  let statusBannerType = 'info'
  let remotePublicShops = []
  let unsubPublicShops = null
  const localSentMsgIds = new Set()
  const pendingMsgIds = new Set()
  let renderedConv = null
  let lastRenderedShellHtml = null
  let draftSaveTimer = null
  const chatContextMenu = createLongPressContextMenu(wrapper)
  const getMappablePublicShops = () => {
    if (localFirst.isWorkshopStaffRole()) return []
    const byId = new Map()
    ;(localFirst.getAvailableShops() || []).forEach((s) => {
      if (s && s.shopId && localFirst.isShopEligibleForPublicMap(s)) {
        byId.set(s.shopId, { ...s })
      }
    })
    ;(remotePublicShops || []).forEach((b) => {
      if (!b || !b.shopId || !localFirst.isShopEligibleForPublicMap(b)) return
      const existing = byId.get(b.shopId)
      byId.set(b.shopId, {
        ...(existing || {}),
        shopId: b.shopId,
        shopName: b.shopName || existing?.shopName || b.shopId,
        geohash: b.geohash || existing?.geohash || '',
        openingHours: b.openingHours || existing?.openingHours || '',
        phone: b.phone || existing?.phone || '',
        publicKey: b.ownerPublicKey || b.publicKey || existing?.publicKey || '',
        bookingEncryptionPublicKey: String(
          b.bookingEncryptionPublicKey || existing?.bookingEncryptionPublicKey || ''
        ).trim(),
        _bundle: b
      })
    })
    return Array.from(byId.values()).sort((a, b) => a.shopName.localeCompare(b.shopName))
  }
  const applyGuestNameFromDom = () => {
    const guestNameInput = wrapper.querySelector('#chat-guest-name-input')
    const customName = guestNameInput?.value.trim() || ''
    if (!customName) return
    if (!localFirst.hasRole()) {
      localFirst.setRole('customer', { displayName: customName })
    } else {
      if (!localFirst.state.profile) localFirst.state.profile = {}
      localFirst.state.profile.displayName = customName
      localFirst.saveState(true)
    }
  }

  const requireChatNameFromDom = () => {
    if (!isBlankOrGenericDisplayName(localFirst.state?.profile?.displayName)) {
      return true
    }
    const guestNameInput = wrapper.querySelector('#chat-guest-name-input')
    const enteredName = guestNameInput?.value.trim() || ''
    if (!enteredName || isBlankOrGenericDisplayName(enteredName)) {
      statusBanner = 'Please enter your name before sending a message.'
      statusBannerType = 'error'
      render()
      wrapper.querySelector('#chat-guest-name-input')?.focus()
      return false
    }
    applyGuestNameFromDom()
    if (statusBanner === 'Please enter your name before sending a message.') {
      statusBanner = ''
    }
    return true
  }

  let syncVoiceControls = null
  const voiceRecorder = createVoiceNoteRecorder({
    onRecorded: (voiceNote) => {
      const convs = getConversations()
      const currentConv = getSelectedConversation(convs)
      if (!currentConv || currentConv.conversationEnded) return
      if (!requireChatNameFromDom()) return
      const captionEl = wrapper.querySelector('#chat-page-msg-input')
      const caption = captionEl?.value.trim() || ''
      if (captionEl) captionEl.value = ''
      const posted = localFirst.postConversationMessage(currentConv.thread, caption, {
        senderPublicKey: myPublicKey || localFirst.CLIENT_ID || '',
        voiceNote
      })
      if (posted?.msgId) {
        localSentMsgIds.add(posted.msgId)
      }
      render()
    },
    onStateChange: (recState) => {
      if (typeof syncVoiceControls === 'function') syncVoiceControls(recState)
    },
    onError: (err) => {
      statusBanner = err?.message || 'Could not record voice note.'
      statusBannerType = 'error'
      render()
    }
  })

  if (localFirst.CryptoKeys && typeof localFirst.CryptoKeys.getOrCreateUserKeyPair === 'function') {
    localFirst.CryptoKeys.getOrCreateUserKeyPair()
      .then((kp) => {
        if (kp && kp.publicKeyBase64) {
          myPublicKey = kp.publicKeyBase64
          renderMessagesOnly()
        }
      })
      .catch(() => {})
  }

  function stopChatSubscription() {
    if (typeof activeChatSub === 'function') {
      activeChatSub()
      activeChatSub = null
    }
    activeSubKey = ''
  }

  function ensureChatSubscription(conv) {
    if (!conv || !conv.docId || !conv.password) {
      stopChatSubscription()
      remoteChatMessages = []
      return
    }
    const nextKey = `${conv.docId}:${conv.password}`
    if (activeSubKey === nextKey && activeChatSub) return
    stopChatSubscription()
    remoteChatMessages = []
    activeSubKey = nextKey
    if (typeof localFirst.SyncTargets?.Firestore?.subscribeToSharedHabitMessages === 'function') {
      activeChatSub = localFirst.SyncTargets.Firestore.subscribeToSharedHabitMessages(
        conv.docId,
        conv.password,
        (msgs) => {
          remoteChatMessages = msgs || []
          remoteChatMessages.forEach((m) => {
            if (m?.msgId) pendingMsgIds.delete(m.msgId)
          })
          renderMessagesOnly()
        }
      )
    }
  }

  function getConversations() {
    return localFirst.getChatConversations()
  }

  function getSelectedConversation(conversations) {
    if (!conversations || conversations.length === 0) return null
    if (selectedId) {
      const match = conversations.find((c) => c.id === selectedId || c.docId === selectedId)
      if (match) return match
    }
    selectedId = conversations[0].id
    return conversations[0]
  }

  function findConversationById(convId, conversations = getConversations()) {
    if (!convId) return null
    return conversations.find((c) => c.id === convId || c.docId === convId) || null
  }

  function persistRenderedDraft({ save = false, silent = false } = {}) {
    if (!renderedConv) return
    const inputEl = wrapper.querySelector('#chat-page-msg-input')
    if (!inputEl) return
    const currentConv = findConversationById(renderedConv.id)
    const thread = currentConv?.thread || renderedConv.thread
    const changed = localFirst.setConversationDraft(thread, inputEl.value)
    if (save && changed) localFirst.saveState(true, { silent })
  }

  function scheduleDraftSave() {
    if (draftSaveTimer) clearTimeout(draftSaveTimer)
    draftSaveTimer = setTimeout(() => {
      draftSaveTimer = null
      localFirst.saveState(true, { silent: true })
    }, 1500)
  }

  function flushDraftSave() {
    const hadPendingSave = Boolean(draftSaveTimer)
    if (draftSaveTimer) {
      clearTimeout(draftSaveTimer)
      draftSaveTimer = null
    }
    if (!renderedConv) {
      if (hadPendingSave) localFirst.saveState(true, { silent: true })
      return
    }
    const inputEl = wrapper.querySelector('#chat-page-msg-input')
    if (!inputEl) {
      if (hadPendingSave) localFirst.saveState(true, { silent: true })
      return
    }
    const currentConv = findConversationById(renderedConv.id)
    const thread = currentConv?.thread || renderedConv.thread
    const changed = localFirst.setConversationDraft(thread, inputEl.value)
    if (changed || hadPendingSave) {
      localFirst.saveState(true, { silent: true })
    }
  }

  function getConversationQrUrl(conv) {
    if (!conv) return ''
    if (conv.kind === 'direct') {
      return localFirst.getDirectChatShareUrl(conv.thread)
    }
    const links = localFirst.getShareLinks(conv.thread)
    return links?.customerUrl || ''
  }

  function getOwnChatOptions() {
    return {
      myPublicKey,
      clientId: localFirst.CLIENT_ID || '',
      role: localFirst.state?.role || '',
      displayName: localFirst.state?.profile?.displayName || '',
      localSentMsgIds,
      pendingMsgIds
    }
  }

  function renderMessagesOnly() {
    const listEl = wrapper.querySelector('#chat-page-messages')
    const convs = getConversations()
    const conv = getSelectedConversation(convs)
    if (!listEl || !conv) return
    const hasBannerInDom = Boolean(wrapper.querySelector('[data-testid="conversation-ended-banner"]'))
    if (Boolean(conv.conversationEnded) !== hasBannerInDom) {
      render()
      return
    }
    const msgs = mergeChatMessages(conv.thread, remoteChatMessages)
    renderChatMessagesToContainer(listEl, msgs, getOwnChatOptions())
    localFirst.markConversationRead(conv.thread)
  }

  async function resolveShareHashIfPresent() {
    const parsed = parseChatShareHashOrQuery()
    if (!parsed) return false
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${window.location.search || ''}`
      )
    }
    try {
      const joined = await localFirst.joinDirectChatFromParams(parsed, (optimistic) => {
        if (optimistic) {
          selectedId = optimistic.id
          showShareQrPanel = false
          statusBanner = `Joined chat: ${optimistic.title || optimistic.name || parsed.docId}`
          statusBannerType = 'success'
          render()
        }
      })
      if (joined) {
        selectedId = joined.id
        showShareQrPanel = false
        statusBanner = `Joined chat: ${joined.title || joined.name || parsed.docId}`
        statusBannerType = 'success'
      }
    } catch (err) {
      statusBanner = err?.message || 'Could not join chat link.'
      statusBannerType = 'error'
    }
    render()
    return true
  }

  const bgRenderGuard = createBackgroundRenderGuard(wrapper, () => {
    const active = document.activeElement
    const typingIds = new Set(['chat-page-msg-input', 'chat-guest-name-input', 'chat-qr-topic-input'])
    if (voiceRecorder.getState().recording) {
      renderMessagesOnly()
      return
    }
    if (active && wrapper.contains(active) && typingIds.has(active.id)) {
      renderMessagesOnly()
      return
    }
    const repainted = render({ onlyIfChanged: true })
    if (repainted === false) {
      renderMessagesOnly()
    }
  })

  function render(options = {}) {
    const onlyIfChanged = Boolean(options?.onlyIfChanged)
    const existingMoreDetails = wrapper.querySelector('[data-testid="chat-more-details"]')
    if (existingMoreDetails) {
      chatMoreOpen = Boolean(existingMoreDetails.open)
    }
    chatContextMenu.close()
    bgRenderGuard.clearPending()
    const sidebarEl = wrapper.querySelector('[data-testid="chat-conversations-list"]')
    const sidebarScrollTop = sidebarEl ? sidebarEl.scrollTop : 0
    const convs = getConversations()
    if (renderedConv) {
      const inputEl = wrapper.querySelector('#chat-page-msg-input')
      const previousConv = findConversationById(renderedConv.id, convs)
      if (inputEl) {
        localFirst.setConversationDraft(
          previousConv?.thread || renderedConv.thread,
          inputEl.value
        )
      }
    }
    const drafts = captureInputDrafts(wrapper, [
      'chat-guest-name-input',
      'chat-qr-topic-input'
    ])

    const activeConv = getSelectedConversation(convs)
    ensureChatSubscription(activeConv)
    if (activeConv) localFirst.markConversationRead(activeConv.thread)

    const chatSoundOn = localFirst.NotificationService?.isSoundEnabled?.() !== false
    const needsGuestName = isBlankOrGenericDisplayName(localFirst.state?.profile?.displayName)
    const notificationPermission = localFirst.getBrowserNotificationPermission?.() || 'unsupported'
    const activeQrUrl = activeConv && showShareQrPanel ? getConversationQrUrl(activeConv) : ''
    const activeQrSvg = activeQrUrl ? localFirst.generateQRCodeSVG(activeQrUrl, 200) : ''
    const mappableShops = getMappablePublicShops()
    const currentSelectedShopId = localFirst.getSelectedShopId()

    const showSidebar = convs.length !== 1
    const nextShellHtml = `
      <div class="chat-page-shell" data-testid="chat-page">
        <div class="chat-page-topbar">
          <div class="chat-page-topbar-left">
            <h2 style="margin: 0;">Chats</h2>
          </div>
          <div class="chat-page-topbar-actions">
            ${
              mappableShops.length > 0
                ? `<div class="chat-map-shop-picker" data-testid="chat-map-shop-picker">
                    <select id="chat-map-shop-select" data-testid="chat-map-shop-select" class="form-select chat-map-shop-select" aria-label="Bike shop on map">
                      ${mappableShops
                        .map(
                          (s) =>
                            `<option value="${escapeAttr(s.shopId)}" ${s.shopId === currentSelectedShopId ? 'selected' : ''}>${escapeHtml(s.shopName)}</option>`
                        )
                        .join('')}
                    </select>
                    <button type="button" id="btn-chat-map-shop" class="btn btn-secondary btn-sm" data-testid="btn-chat-map-shop">&#128172; Message Shop</button>
                  </div>`
                : ''
            }
          </div>
        </div>

        ${
          statusBanner
            ? `<div class="status-banner status-banner-${statusBannerType}" data-testid="chat-status-banner" style="margin-bottom: 10px;">
                <span>${escapeHtml(statusBanner)}</span>
                <button type="button" id="btn-dismiss-chat-banner" class="btn btn-text btn-sm">&times;</button>
              </div>`
            : ''
        }

        <div class="chat-page-layout${showSidebar ? '' : ' is-single-conversation'}">
          ${
            showSidebar
              ? `<aside class="card chat-sidebar" data-testid="chat-conversations-list" aria-label="Conversations">
            ${
              convs.length === 0
                ? `<div class="panel-hint" style="padding: 16px;" data-testid="chat-empty-list">
                    No conversations yet. Message on a job or click <strong>+ Share Chat QR</strong> to start a chat via QR code or link.
                  </div>`
                : convs
                    .map((c) => {
                      const isActive = activeConv && c.id === activeConv.id
                      const subMeta = [c.shopName, c.personName]
                        .filter((s, idx, arr) => s && arr.indexOf(s) === idx && s !== c.jobName)
                        .join(' · ')
                      const timeStr = c.lastTimestamp
                        ? new Date(c.lastTimestamp).toLocaleTimeString([], {
                            hour: '2-digit',
                            minute: '2-digit'
                          })
                        : ''
                      const unreadCount = localFirst.getConversationUnreadCount(c.thread)
                      return `
                      <button
                        type="button"
                        class="chat-conv-item ${isActive ? 'is-active' : ''} ${c.conversationEnded ? 'is-ended' : ''} ${unreadCount > 0 ? 'is-unread' : ''}"
                        data-testid="chat-conv-item"
                        data-conv-id="${escapeAttr(c.id)}"
                        aria-label="${escapeHtml(c.jobName)}${unreadCount > 0 ? ', ' + String(unreadCount) + ' unread messages' : ''}"
                      >
                        <div class="chat-conv-top">
                          <strong class="chat-conv-job">${escapeHtml(c.jobName)}</strong>
                          <span class="chat-conv-top-right">
                            ${
                              c.conversationEnded
                                ? `<span class="chat-conv-ended-badge" data-testid="chat-conv-ended-badge">Ended</span>`
                                : ''
                            }
                            ${unreadCount > 0 ? `<span class="chat-conv-unread-badge" data-testid="chat-conv-unread-badge" aria-hidden="true">${unreadCount > 9 ? '9+' : unreadCount}</span>` : ''}
                            ${timeStr ? `<span class="chat-conv-time">${escapeHtml(timeStr)}</span>` : ''}
                          </span>
                        </div>
                        ${
                          subMeta
                            ? `<div class="chat-conv-sub">${escapeHtml(subMeta)}</div>`
                            : ''
                        }
                        <div class="chat-conv-preview">${escapeHtml(c.lastMessage || 'No messages yet')}</div>
                      </button>
                    `
                    })
                    .join('')
            }
          </aside>`
              : ''
          }

          <section class="card chat-main-pane" data-testid="chat-conversation-pane" aria-label="Active Conversation">
            ${
              !activeConv
                ? `<div class="chat-empty-pane">
                    <h3>Start a conversation</h3>
                    <p class="panel-hint">Select a conversation on the left, or click <strong>+ Share Chat QR</strong> to generate a QR code and link someone can scan or open to chat with you.</p>
                  </div>`
                : `
                <div class="chat-pane-header">
                  <div class="chat-pane-title-group">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                      <h3 style="margin: 0;" data-testid="chat-active-title">${escapeHtml(activeConv.jobName)}</h3>
                      ${
                        !showSidebar && activeConv.conversationEnded
                          ? `<span class="chat-conv-ended-badge" data-testid="chat-conv-ended-badge">Ended</span>`
                          : ''
                      }
                    </div>
                    <div class="panel-hint" style="margin: 2px 0 0;" data-testid="chat-active-meta">
                      ${escapeHtml(
                        [activeConv.shopName, activeConv.personName]
                          .filter((s, idx, arr) => s && arr.indexOf(s) === idx)
                          .join(' · ') || 'Direct Chat'
                      )}
                    </div>
                  </div>
                  <div class="chat-pane-header-actions">
                    ${
                      activeConv.kind === 'job' && activeConv.jobId
                        ? `<a href="${escapeAttr(preserveEmulatorQuery(`/jobs/${encodeURIComponent(activeConv.jobId)}`))}" class="btn btn-secondary btn-sm" data-testid="chat-open-job-link">Open Job</a>`
                        : ''
                    }
                    <button
                      type="button"
                      id="btn-share-current-chat-qr"
                      data-testid="btn-share-chat-qr"
                      class="btn ${showShareQrPanel ? 'btn-primary' : 'btn-secondary'} btn-sm"
                    >
                      ${showShareQrPanel ? 'Hide QR' : 'Share QR'}
                    </button>
                    ${renderChatSoundButtonHtml(chatSoundOn)}
                  </div>
                </div>

                ${
                  showShareQrPanel
                    ? `<div class="chat-share-qr-panel" data-testid="chat-share-qr-panel">
                        ${
                          activeQrSvg
                            ? `
                          <div class="tracking-qr-svg" data-testid="chat-share-qr-svg">${activeQrSvg}</div>
                          <div class="chat-share-qr-info">
                            <p class="panel-hint" style="margin: 0 0 8px;">
                              Scan this QR code or open the link below to start chatting.
                            </p>
                            <div class="input-with-icon">
                              <input type="text" id="chat-share-url-input" data-testid="chat-share-url-input" readonly value="${escapeAttr(activeQrUrl)}" />
                              <button type="button" id="btn-copy-chat-share-url" data-testid="btn-copy-chat-share-url" class="btn btn-secondary btn-sm">Copy</button>
                            </div>
                          </div>
                        `
                            : `<div class="chat-share-qr-info">
                            <p class="panel-hint" style="margin: 0 0 8px;">
                              Enable sharing on this job to create a private chat QR code &amp; link.
                            </p>
                            <button type="button" id="btn-enable-job-chat-qr" class="btn btn-primary btn-sm" data-testid="btn-enable-job-chat-qr">
                              Enable Share QR
                            </button>
                          </div>`
                        }
                      </div>`
                    : ''
                }

                <div id="chat-page-messages" class="job-chat-messages chat-page-messages">
                  ${
                    !activeConv.conversationEnded
                      ? renderChatMarkdownPreviewHtml({
                          id: 'chat-page-markdown-preview',
                          testId: 'chat-markdown-preview'
                        })
                      : ''
                  }
                </div>

                ${renderConversationEndedBannerHtml(activeConv.conversationEnded, { includeRemoveBtn: true })}

                <div class="chat-page-composer">
                  ${
                    !activeConv.conversationEnded
                      ? renderChatNotificationWarningHtml({
                          permission: notificationPermission,
                          jobId: activeConv?.kind === 'job' ? activeConv.id : ''
                        })
                      : ''
                  }
                  ${
                    needsGuestName && !activeConv.conversationEnded
                      ? `<input
                          type="text"
                          id="chat-guest-name-input"
                          data-testid="chat-guest-name-input"
                          placeholder="Your name (required to chat)"
                          class="chat-guest-name-input"
                          required
                        />`
                      : ''
                  }
                  <div class="chat-input-row" style="margin: 0; align-items: flex-end;">
                    <textarea
                      rows="1"
                      id="chat-page-msg-input"
                      data-testid="chat-page-msg-input"
                      placeholder="${activeConv.conversationEnded ? 'Conversation ended' : 'Write a message...'}"
                      ${activeConv.conversationEnded ? 'disabled' : ''}
                    ></textarea>
                    ${renderVoiceRecordControlsHtml({
                      ...voiceRecorder.getState(),
                      disabled: Boolean(activeConv.conversationEnded)
                    })}
                    <button
                      type="button"
                      id="btn-send-chat-page"
                      data-testid="btn-send-chat-page"
                      class="btn btn-primary btn-sm"
                      style="flex-shrink: 0;"
                      ${activeConv.conversationEnded ? 'disabled' : ''}
                    >
                      Send
                    </button>
                  </div>
                </div>
              `
            }
          </section>
        </div>

        <details class="chat-more-details" data-testid="chat-more-details" ${chatMoreOpen ? 'open' : ''}>
          <summary class="card edit-card chat-more-summary" data-testid="chat-more-summary">More</summary>
          <div class="chat-more-content">
            <div class="card edit-card" data-testid="chat-qr-generator-card">
              <div class="card-title">
                <h3>New Conversation QR &amp; Link</h3>
              </div>
              <div class="card-text">
                <p class="panel-hint" style="margin-top: 0;">
                  Generate a shareable QR code and link someone can scan or open to start a new chat with you.
                </p>
                <div class="chat-page-topbar-actions">
                  <input
                    type="text"
                    id="chat-qr-topic-input"
                    data-testid="chat-qr-topic-input"
                    class="chat-qr-topic-input"
                    placeholder="Topic or name (optional)"
                    aria-label="Chat QR topic or name"
                  />
                  <button type="button" id="btn-new-chat-qr" class="btn btn-primary btn-sm" data-testid="btn-new-chat-qr">
                    + Share Chat QR
                  </button>
                </div>
              </div>
            </div>
          </div>
        </details>
      </div>
    `

    if (onlyIfChanged && nextShellHtml === lastRenderedShellHtml) {
      renderedConv = activeConv
      return false
    }
    lastRenderedShellHtml = nextShellHtml
    wrapper.innerHTML = nextShellHtml

    const msgListEl = wrapper.querySelector('#chat-page-messages')
    if (msgListEl && activeConv) {
      renderChatMessagesToContainer(
        msgListEl,
        mergeChatMessages(activeConv.thread, remoteChatMessages),
        getOwnChatOptions()
      )
    }

    const chatInputEl = wrapper.querySelector('#chat-page-msg-input')
    if (chatInputEl && activeConv) {
      chatInputEl.value = localFirst.getConversationDraft(activeConv.thread)
    }
    renderedConv = activeConv

    restoreInputDrafts(wrapper, drafts)
    bindEvents(convs, activeConv)
    const nextSidebarEl = wrapper.querySelector('[data-testid="chat-conversations-list"]')
    if (nextSidebarEl && sidebarScrollTop > 0) {
      nextSidebarEl.scrollTop = sidebarScrollTop
    }
    return true
  }

  function bindEvents(convs, activeConv) {
    const moreDetails = wrapper.querySelector('[data-testid="chat-more-details"]')
    moreDetails?.addEventListener('toggle', () => {
      chatMoreOpen = moreDetails.open
    })

    wrapper.querySelector('#btn-dismiss-chat-banner')?.addEventListener('click', () => {
      statusBanner = ''
      render()
    })

    wrapper.querySelector('#btn-remove-ended-conv')?.addEventListener('click', () => {
      if (activeConv) removeConversationFromView(activeConv.id)
    })

    function removeConversationFromView(convId) {
      const deleted = localFirst.deleteConversation(convId)
      if (deleted && selectedId === convId) {
        selectedId = ''
        showShareQrPanel = false
      }
      if (renderedConv && (renderedConv.id === convId || renderedConv.docId === convId)) {
        renderedConv = null
      }
      if (app && typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route || {} }))
      }
      render()
    }

    wrapper.querySelectorAll('[data-testid="chat-conv-item"]').forEach((btn) => {
      const convId = btn.getAttribute('data-conv-id') || ''
      const conv = convs.find((c) => c.id === convId)
      btn.addEventListener('click', () => {
        if (chatContextMenu.shouldSuppressClick()) return
        if (!convId) return
        persistRenderedDraft({ save: true })
        selectedId = convId
        showShareQrPanel = false
        render()
      })
      if (conv) {
        chatContextMenu.bindRow(btn, {
          key: conv.id,
          getMenuConfig: () => ({
            title: conv.jobName || 'Conversation',
            menuTestId: 'chat-context-menu',
            deleteTestId: 'chat-context-delete',
            deleteLabel: 'Delete conversation',
            menuAttrs: { 'data-conv-id': conv.id },
            deleteAttrs: { 'data-delete-conv': conv.id },
            onDelete: () => removeConversationFromView(conv.id)
          })
        })
      }
    })

    wrapper.querySelector('#btn-chat-map-shop')?.addEventListener('click', async () => {
      const selEl = wrapper.querySelector('#chat-map-shop-select')
      const shopId = selEl?.value || ''
      const chosen = getMappablePublicShops().find((s) => s.shopId === shopId)
      if (!chosen) return
      const btn = wrapper.querySelector('#btn-chat-map-shop')
      if (btn) btn.disabled = true
      try {
        if (chosen._bundle && chosen._bundle.signature) {
          await localFirst.applyPublicShopBundleForCustomer(chosen._bundle).catch(() => {})
        }
        const res = await localFirst.startDirectChatWithShop(chosen)
        if (res && res.conversation) {
          selectedId = res.conversation.id
          showShareQrPanel = false
          if (res.inboxResult && res.inboxResult.reason === 'NO_SHOP_BOOKING_KEY') {
            statusBanner = `Started local chat for ${chosen.shopName}. Share the QR link if they haven't enabled encrypted map inbox yet.`
            statusBannerType = 'info'
          } else {
            statusBanner = `Encrypted chat opened with ${chosen.shopName}.`
            statusBannerType = 'success'
          }
          render()
          if (app && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route || {} }))
          }
        }
      } catch (err) {
        statusBanner = err?.message || 'Could not start chat with this bike shop.'
        statusBannerType = 'error'
        render()
      } finally {
        if (btn && btn.isConnected) btn.disabled = false
      }
    })

    wrapper.querySelector('#btn-new-chat-qr')?.addEventListener('click', async () => {
      const topicVal = wrapper.querySelector('#chat-qr-topic-input')?.value.trim() || ''
      const res = await localFirst.createDirectChat({ title: topicVal })
      if (res && res.conversation) {
        selectedId = res.conversation.id
        showShareQrPanel = true
        statusBanner = 'Chat QR code ready! Share the QR or link to start chatting.'
        statusBannerType = 'success'
        render()
        if (app && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route || {} }))
        }
      }
    })

    wrapper.querySelector('#btn-share-current-chat-qr')?.addEventListener('click', async () => {
      if (!activeConv) return
      if (activeConv.kind === 'job' && !activeConv.docId && !showShareQrPanel) {
        await localFirst.enableJobSharing(activeConv.jobId, { allowOfflineFallback: true })
      }
      showShareQrPanel = !showShareQrPanel
      render()
    })

    wrapper.querySelector('#btn-enable-job-chat-qr')?.addEventListener('click', async () => {
      if (!activeConv || activeConv.kind !== 'job') return
      await localFirst.enableJobSharing(activeConv.jobId, { allowOfflineFallback: true })
      showShareQrPanel = true
      render()
    })

    wrapper.querySelector('#btn-copy-chat-share-url')?.addEventListener('click', () => {
      const urlInput = wrapper.querySelector('#chat-share-url-input')
      const val = urlInput?.value || ''
      if (!val) return
      if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(val).catch(() => {})
      } else if (urlInput) {
        urlInput.select()
      }
      statusBanner = 'Chat link copied!'
      statusBannerType = 'success'
      render()
    })

    wrapper.querySelector('#btn-toggle-chat-sound')?.addEventListener('click', () => {
      if (!localFirst.NotificationService) return
      const nextOn = !localFirst.NotificationService.isSoundEnabled()
      localFirst.NotificationService.setSoundEnabled(nextOn)
      if (nextOn) {
        localFirst.NotificationService.playIncomingSound({ force: true })
      }
      render()
    })

    const chatInputEl = wrapper.querySelector('#chat-page-msg-input')
    const chatPreviewEl = wrapper.querySelector('#chat-page-markdown-preview')
    const chatMessagesEl = wrapper.querySelector('#chat-page-messages')
    const syncDraftPreview = bindChatMarkdownPreview(chatInputEl, chatPreviewEl, chatMessagesEl)

    bindChatNotificationWarning(wrapper, {
      localFirst,
      onPermissionChanged: () => render()
    })

    const submitMessage = () => {
      if (!activeConv) return
      const liveConv = findConversationById(activeConv.id) || activeConv
      const liveThread = liveConv.thread
      const inp = wrapper.querySelector('#chat-page-msg-input')
      const txt = inp?.value.trim() || ''
      if (!txt) return
      if (!requireChatNameFromDom()) return
      if (draftSaveTimer) {
        clearTimeout(draftSaveTimer)
        draftSaveTimer = null
      }
      inp.value = ''
      localFirst.setConversationDraft(liveThread, '')
      if (activeConv.thread && activeConv.thread !== liveThread) {
        localFirst.setConversationDraft(activeConv.thread, '')
      }
      syncDraftPreview()
      const msgId = `msg_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`
      const hasSharedChannel = Boolean(
        liveThread?.sharing?.enabled &&
          (liveThread.sharing.docId || liveThread.sharing.collection) &&
          typeof localFirst.SyncTargets?.Firestore?.sendSharedJobMessage === 'function'
      )
      const senderName = localFirst.state?.profile?.displayName || 'You'
      appendPendingChatMessageBubble(chatMessagesEl, txt, { senderName, msgId })
      localSentMsgIds.add(msgId)
      if (hasSharedChannel) pendingMsgIds.add(msgId)
      const posted = localFirst.postConversationMessage(liveThread, txt, {
        msgId,
        senderPublicKey: myPublicKey || localFirst.CLIENT_ID || '',
        onCloudSendSettled: ({ synced } = {}) => {
          if (!synced) return
          if (!pendingMsgIds.delete(msgId)) return
          renderMessagesOnly()
        }
      })
      if (posted?.msgId) {
        localSentMsgIds.add(posted.msgId)
      }
      const hadFocus = typeof document !== 'undefined' && document.activeElement === inp
      render()
      if (hadFocus) {
        wrapper.querySelector('#chat-page-msg-input')?.focus()
      }
    }

    wrapper.querySelector('#btn-send-chat-page')?.addEventListener('click', submitMessage)
    syncVoiceControls = bindVoiceRecorderDom(wrapper, voiceRecorder, {
      disabled: Boolean(activeConv?.conversationEnded)
    })
    chatInputEl?.addEventListener('input', () => {
      if (!activeConv) return
      const liveThread = findConversationById(activeConv.id)?.thread || activeConv.thread
      if (localFirst.setConversationDraft(liveThread, chatInputEl.value)) {
        scheduleDraftSave()
      }
    })
    chatInputEl?.addEventListener('blur', (e) => {
      if (e?.relatedTarget?.id === 'btn-send-chat-page') return
      const hadPending = Boolean(draftSaveTimer)
      if (draftSaveTimer) {
        clearTimeout(draftSaveTimer)
        draftSaveTimer = null
      }
      const currentConv = renderedConv ? findConversationById(renderedConv.id) : null
      const thread = currentConv?.thread || renderedConv?.thread
      const changed = thread ? localFirst.setConversationDraft(thread, chatInputEl.value) : false
      if (changed || hadPending) localFirst.saveState(true, { silent: true })
    })
    chatInputEl?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        submitMessage()
      }
    })
  }

  render()
  resolveShareHashIfPresent()

  if (
    !localFirst.isWorkshopStaffRole() &&
    app &&
    typeof app.getPublicShops === 'function'
  ) {
    unsubPublicShops = app.getPublicShops((shops) => {
      remotePublicShops = Array.isArray(shops) ? shops : []
      bgRenderGuard.schedule()
    })
  }

  const unsubState = localFirst.subscribe((detail) => {
    if (detail?.type === 'chat_read') return
    bgRenderGuard.schedule()
  })

  const onHashChange = () => {
    resolveShareHashIfPresent()
  }
  const onPageHide = () => {
    flushDraftSave()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', onHashChange)
    window.addEventListener('pagehide', onPageHide)
  }

  return () => {
    voiceRecorder.destroy()
    chatContextMenu.close()
    stopChatSubscription()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
    unsubState()
    flushDraftSave()
    bgRenderGuard.destroy()
    if (typeof window !== 'undefined') {
      window.removeEventListener('hashchange', onHashChange)
      window.removeEventListener('pagehide', onPageHide)
    }
  }
}
