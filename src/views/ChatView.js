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
  formatChatTimestamp,
  renderChatMarkdownPreviewHtml,
  bindChatMarkdownPreview,
  renderConversationEndedBannerHtml,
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
import { t } from '../i18n/index.js'

export function renderChatView(container, app, params = {}) {
  localFirst.loadState()
  const wrapper = document.createElement('div')
  wrapper.className = 'chat-view-root'
  container.appendChild(wrapper)

  let selectedId = params?.id ? decodeURIComponent(String(params.id)) : ''
  const shouldAutoOpen =
    Boolean(selectedId) &&
    (app?.route?.query?.open === '1' ||
      (typeof window !== 'undefined' &&
        new URLSearchParams(window.location.search || '').get('open') === '1'))
  let isConversationOpen = shouldAutoOpen
  let needsInitialScroll = shouldAutoOpen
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
  let draftIdleId = null
  const cancelScheduledDraftSave = () => {
    if (draftSaveTimer) {
      clearTimeout(draftSaveTimer)
      draftSaveTimer = null
    }
    if (draftIdleId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(draftIdleId)
      }
      draftIdleId = null
    }
  }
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
      statusBanner = t('chat.name_required')
      statusBannerType = 'error'
      render()
      wrapper.querySelector('#chat-guest-name-input')?.focus()
      return false
    }
    applyGuestNameFromDom()
    if (statusBanner === t('chat.name_required')) {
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
      cancelScheduledDraftSave()
      const captionEl = wrapper.querySelector('#chat-page-msg-input')
      const caption = captionEl?.value.trim() || ''
      if (captionEl) captionEl.value = ''
      localFirst.setConversationDraft(currentConv.thread, '')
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
      statusBanner = err?.message || t('chat.voice_record_error')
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
    cancelScheduledDraftSave()
    draftSaveTimer = setTimeout(() => {
      draftSaveTimer = null
      const persist = () => {
        draftIdleId = null
        localFirst.saveState(true, { silent: true })
      }
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        draftIdleId = window.requestIdleCallback(persist, { timeout: 2000 })
      } else {
        persist()
      }
    }, 1500)
  }

  function flushDraftSave() {
    const hadPendingSave = Boolean(draftSaveTimer || draftIdleId !== null)
    cancelScheduledDraftSave()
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
          statusBanner = t('chat.joined_banner', {
            title: optimistic.title || optimistic.name || parsed.docId
          })
          statusBannerType = 'success'
          render()
        }
      })
      if (joined) {
        selectedId = joined.id
        showShareQrPanel = false
        statusBanner = t('chat.joined_banner', {
          title: joined.title || joined.name || parsed.docId
        })
        statusBannerType = 'success'
      }
    } catch (err) {
      statusBanner = err?.message || t('chat.join_link_error')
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

    function renderConversationBody(conv) {
      return `
        <section class="card chat-conv-body" data-testid="chat-conversation-pane" aria-label="${escapeAttr(t('chat.active_conv_aria'))}">
          ${showShareQrPanel
            ? `<div class="chat-share-qr-panel" data-testid="chat-share-qr-panel">
                ${activeQrSvg
                  ? `<div class="tracking-qr-svg" data-testid="chat-share-qr-svg">${activeQrSvg}</div>
                    <div class="chat-share-qr-info">
                      <p class="panel-hint" style="margin: 0 0 8px;">
                        ${escapeHtml(t('chat.scan_qr_hint'))}
                      </p>
                      <div class="input-with-icon">
                        <input type="text" id="chat-share-url-input" data-testid="chat-share-url-input" readonly value="${escapeAttr(activeQrUrl)}" />
                        <button type="button" id="btn-copy-chat-share-url" data-testid="btn-copy-chat-share-url" class="btn btn-secondary btn-sm">${escapeHtml(t('chat.copy_btn'))}</button>
                      </div>
                    </div>`
                  : `<div class="chat-share-qr-info">
                      <p class="panel-hint" style="margin: 0 0 8px;">
                        ${escapeHtml(t('chat.enable_qr_hint'))}
                      </p>
                      <button type="button" id="btn-enable-job-chat-qr" class="btn btn-primary btn-sm" data-testid="btn-enable-job-chat-qr">
                        ${escapeHtml(t('chat.enable_share_qr'))}
                      </button>
                    </div>`
                }
              </div>`
            : ''
          }
          <div id="chat-page-messages" class="job-chat-messages chat-page-messages">
            ${!conv.conversationEnded ? renderChatMarkdownPreviewHtml({ id: 'chat-page-markdown-preview', testId: 'chat-markdown-preview' }) : ''}
          </div>
          ${renderConversationEndedBannerHtml(conv.conversationEnded, { includeRemoveBtn: true })}
          <div class="chat-page-composer">
            ${!conv.conversationEnded ? renderChatNotificationWarningHtml({ permission: notificationPermission, jobId: conv.kind === 'job' ? conv.id : '' }) : ''}
            ${needsGuestName && !conv.conversationEnded
              ? `<input type="text" id="chat-guest-name-input" data-testid="chat-guest-name-input" placeholder="${escapeAttr(t('job.chat_name_placeholder'))}" class="chat-guest-name-input" required />`
              : ''
            }
            <div class="chat-input-row" style="margin: 0; align-items: flex-end;">
              <textarea rows="1" id="chat-page-msg-input" data-testid="chat-page-msg-input" placeholder="${escapeAttr(conv.conversationEnded ? t('chat.ended_placeholder') : t('chat.write_placeholder'))}" ${conv.conversationEnded ? 'disabled' : ''}></textarea>
              ${renderVoiceRecordControlsHtml({ ...voiceRecorder.getState(), disabled: Boolean(conv.conversationEnded) })}
              <button type="button" id="btn-send-chat-page" data-testid="btn-send-chat-page" class="btn btn-primary btn-sm" style="flex-shrink: 0;" ${conv.conversationEnded ? 'disabled' : ''}>
                ${escapeHtml(t('job.send_btn'))}
              </button>
            </div>
          </div>
        </section>
      `
    }

    const nextShellHtml = `
      <div class="chat-page-shell" data-testid="chat-page">
        <div class="chat-page-topbar">
          <div class="chat-page-topbar-left">
            <h2 style="margin: 0;">${escapeHtml(t('nav.chats'))}</h2>
          </div>
          <div class="chat-page-topbar-actions">
            ${
              mappableShops.length > 0
                ? `<div class="chat-map-shop-picker" data-testid="chat-map-shop-picker">
                    <select id="chat-map-shop-select" data-testid="chat-map-shop-select" class="form-select chat-map-shop-select" aria-label="${escapeAttr(t('chat.shop_on_map_aria'))}">
                      ${mappableShops
                        .map(
                          (s) =>
                            `<option value="${escapeAttr(s.shopId)}">${escapeHtml(s.shopName)}</option>`
                        )
                        .join('')}
                    </select>
                    <button type="button" id="btn-chat-map-shop" class="btn btn-secondary btn-sm" data-testid="btn-chat-map-shop">&#128172; ${escapeHtml(t('chat.message_shop'))}</button>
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

        <div class="chat-page-layout">
          <div class="chat-concertina" data-testid="chat-conversations-list" aria-label="${escapeAttr(t('chat.conversations_aria'))}">
            ${convs.length === 0
              ? `<div class="panel-hint" style="padding: 16px;" data-testid="chat-empty-list">
                  ${escapeHtml(t('chat.empty_list'))}
                </div>`
                  : convs
                      .map((c) => {
                        const isActive = activeConv && c.id === activeConv.id
                        const subMeta = [c.shopName, c.personName]
                          .filter((s, idx, arr) => s && arr.indexOf(s) === idx && s !== c.jobName)
                          .join(' · ')
                        const timeStr = formatChatTimestamp(c.lastTimestamp)
                        const unreadCount = localFirst.getConversationUnreadCount(c.thread)
                        const lastMsg = c.messages?.[c.messages.length - 1] || null
                        const lastSender = lastMsg ? lastMsg.senderName : ''
                        return `
                      <details class="chat-conv-item ${isActive ? 'is-active' : ''} ${c.conversationEnded ? 'is-ended' : ''} ${unreadCount > 0 ? 'is-unread' : ''}"
                        data-testid="chat-conv-item"
                        data-conv-id="${escapeAttr(c.id)}"
                        ${isActive && isConversationOpen ? 'open' : ''}
                        aria-label="${escapeHtml(c.jobName)}${unreadCount > 0 ? ', ' + String(unreadCount) + ' unread messages' : ''}"
                      >
                        <summary>
                          <div class="chat-conv-head">
                            <div class="chat-conv-title-row">
                              <strong class="chat-conv-title">${escapeHtml(c.jobName)}</strong>
                              ${c.conversationEnded ? `<span class="chat-conv-ended-badge" data-testid="chat-conv-ended-badge">${escapeHtml(t('chat.ended_badge'))}</span>` : ''}
                              ${unreadCount > 0 ? `<span class="chat-conv-unread-badge" data-testid="chat-conv-unread-badge" aria-hidden="true">${unreadCount > 9 ? '9+' : unreadCount}</span>` : ''}
                              ${
                                c.kind === 'job' && c.jobId
                                  ? `<a href="${escapeAttr(preserveEmulatorQuery(`/jobs/${encodeURIComponent(c.jobId)}`))}" class="btn btn-secondary btn-sm chat-conv-open-job" data-testid="chat-conv-open-job" aria-label="${escapeAttr(t('chat.opens_job_aria'))}">${escapeHtml(t('chat.job_btn'))}</a>`
                                  : ''
                              }
                            </div>
                            <button type="button" class="chat-conv-menu-btn" data-testid="chat-conv-menu-btn" data-conv-id="${escapeAttr(c.id)}" aria-label="${escapeAttr(t('common.options'))}">&#8942;</button>
                            <div class="panel-hint chat-conv-sub">${escapeHtml(subMeta) || escapeHtml(t('chat.direct_chat'))}</div>
                            <div class="chat-conv-preview">
                              <span class="chat-conv-preview-text">${escapeHtml(c.lastMessage || t('chat.no_messages_yet'))}</span>
                              ${
                                lastSender || timeStr
                                  ? `<span class="chat-conv-preview-meta">${escapeHtml(lastSender)}${lastSender && timeStr ? ' · ' : ''}${escapeHtml(timeStr)}</span>`
                                  : ''
                              }
                            </div>
                          </div>
                        </summary>
                        ${isActive ? renderConversationBody(c) : ''}
                      </details>
                      `
                      })
                  .join('')
            }
          </div>
        </div>

        <details class="chat-more-details" data-testid="chat-more-details" ${chatMoreOpen ? 'open' : ''}>
          <summary class="card edit-card chat-more-summary" data-testid="chat-more-summary">${escapeHtml(t('common.more'))}</summary>
          <div class="chat-more-content">
            <div class="card edit-card" data-testid="chat-sound-card">
              <button type="button" id="btn-toggle-chat-sound" data-testid="btn-toggle-chat-sound" class="btn btn-secondary btn-sm" style="width:100%; text-align:left;">
                ${escapeHtml(chatSoundOn ? t('chat.mute_sounds') : t('chat.unmute_sounds'))}
              </button>
            </div>
            <div class="card edit-card" data-testid="chat-qr-generator-card">
              <div class="card-title">
                <h3>${escapeHtml(t('chat.new_qr_heading'))}</h3>
              </div>
              <div class="card-text">
                <p class="panel-hint" style="margin-top: 0;">
                  ${escapeHtml(t('chat.new_qr_hint'))}
                </p>
                <div class="chat-page-topbar-actions">
                  <input
                    type="text"
                    id="chat-qr-topic-input"
                    data-testid="chat-qr-topic-input"
                    class="chat-qr-topic-input"
                    placeholder="${escapeAttr(t('chat.qr_topic_placeholder'))}"
                    aria-label="${escapeAttr(t('chat.qr_topic_aria'))}"
                  />
                  <button type="button" id="btn-new-chat-qr" class="btn btn-primary btn-sm" data-testid="btn-new-chat-qr">
                    ${escapeHtml(t('chat.share_chat_qr'))}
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
    if (needsInitialScroll && activeConv && isConversationOpen) {
      needsInitialScroll = false
      const activeEl = wrapper.querySelector('.chat-conv-item.is-active')
      if (activeEl && typeof activeEl.scrollIntoView === 'function') {
        activeEl.scrollIntoView({ block: 'start' })
      }
    } else if (nextSidebarEl && sidebarScrollTop > 0) {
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

    function toggleCurrentChatQr() {
      if (!activeConv) return
      if (activeConv.kind === 'job' && !activeConv.docId && !showShareQrPanel) {
        localFirst.enableJobSharing(activeConv.jobId, { allowOfflineFallback: true }).catch(() => {})
      }
      showShareQrPanel = !showShareQrPanel
      render()
    }

    function getConvMenuConfig(conv) {
      const actions = []
      actions.push({
        label: showShareQrPanel ? t('chat.hide_qr') : t('chat.share_qr'),
        testId: 'chat-context-share-qr',
        onClick: toggleCurrentChatQr
      })
      return {
        title: conv.jobName || t('chat.conversation_fallback'),
        menuTestId: 'chat-context-menu',
        deleteTestId: 'chat-context-delete',
        deleteLabel: t('chat.delete_conversation'),
        menuAttrs: { 'data-conv-id': conv.id },
        deleteAttrs: { 'data-delete-conv': conv.id },
        actions,
        onDelete: () => removeConversationFromView(conv.id)
      }
    }

    wrapper.querySelectorAll('[data-testid="chat-conv-item"]').forEach((row) => {
      const convId = row.getAttribute('data-conv-id') || ''
      const conv = convs.find((c) => c.id === convId)
      row.addEventListener('click', (e) => {
        if (chatContextMenu.shouldSuppressClick()) return
        if (!convId) return
        if (e.target.closest('.chat-conv-body') || e.target.closest('.chat-conv-menu-btn')) return
        cancelScheduledDraftSave()
        persistRenderedDraft({ save: true, silent: true })
        if (activeConv?.id === convId && isConversationOpen) {
          isConversationOpen = false
        } else {
          selectedId = convId
          isConversationOpen = true
        }
        showShareQrPanel = false
        render()
      })
      if (conv) {
        const menuBtn = row.querySelector('[data-testid="chat-conv-menu-btn"]')
        if (menuBtn) {
          menuBtn.addEventListener('click', (e) => {
            e.preventDefault()
            e.stopPropagation()
            const buttonRect = menuBtn.getBoundingClientRect()
            chatContextMenu.open({
              rowEl: row,
              key: conv.id,
              clientX: buttonRect.right,
              clientY: buttonRect.bottom,
              ...getConvMenuConfig(conv)
            })
          })
        }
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
            statusBanner = t('chat.started_local_chat', { shopName: chosen.shopName })
            statusBannerType = 'info'
          } else {
            statusBanner = t('chat.encrypted_chat_opened', { shopName: chosen.shopName })
            statusBannerType = 'success'
          }
          render()
          if (app && typeof window !== 'undefined') {
            window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route || {} }))
          }
        }
      } catch (err) {
        statusBanner = err?.message || t('chat.start_shop_error')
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
        statusBanner = t('chat.qr_ready_banner')
        statusBannerType = 'success'
        render()
        if (app && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app.route || {} }))
        }
      }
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
      statusBanner = t('chat.link_copied')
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
      cancelScheduledDraftSave()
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
      const hadPending = Boolean(draftSaveTimer || draftIdleId !== null)
      cancelScheduledDraftSave()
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
