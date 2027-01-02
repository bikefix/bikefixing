import { normalizeRole, isBlankOrGenericDisplayName } from './geoPricing.js'
import { STORAGE_KEYS, normalizeVoiceNote, formatVoiceNoteLabel } from './constants.js'
import { createInitialState } from './stateSchema.js'
import { logger } from './logger.js'
import { t } from '../i18n/index.js'

export class ChatMethods {
  _serializeDirectChat(dc) {
    if (!dc || !dc.id) return null
    const docId = String(dc.sharing?.docId || dc.id).trim()
    return {
      id: dc.id,
      title: String(dc.title || dc.name || '').trim(),
      shopId: String(dc.shopId || '').trim(),
      shopName: String(dc.shopName || '').trim(),
      creatorName: String(dc.creatorName || '').trim(),
      participantName: String(dc.participantName || '').trim(),
      createdAt: dc.createdAt || this.getTodayKey(),
      updatedAt: Number(dc.updatedAt || Date.now()) || Date.now(),
      ...(dc.ownerPublicKey ? { ownerPublicKey: dc.ownerPublicKey } : {}),
      ...(dc.shopPublicKey ? { shopPublicKey: String(dc.shopPublicKey).trim() } : {}),
      ...(dc.inboxSent ? { inboxSent: true } : {}),
      ...(dc.inboxRequestId ? { inboxRequestId: String(dc.inboxRequestId).trim() } : {}),
      ...(dc.conversationEnded && typeof dc.conversationEnded === 'object'
        ? { conversationEnded: { ...dc.conversationEnded } }
        : {}),
      ...(dc.chatDraft ? { chatDraft: String(dc.chatDraft) } : {}),
      ...(dc.sharing && typeof dc.sharing === 'object'
        ? {
            sharing: {
              ...dc.sharing,
              enabled: true,
              docId,
              collection: dc.sharing.collection || docId,
              enableChat: true
            }
          }
        : {}),
      chat: dc.chat && typeof dc.chat === 'object' ? { ...dc.chat } : {}
    }
  }

  hasUsedChat() {
    if (!this.state) return false
    if (Array.isArray(this.state.directChats) && this.state.directChats.length > 0) {
      return true
    }
    return this.getVisibleJobsForRole().some(
      (j) =>
        j &&
        (j.conversationEnded ||
          (j.chat && typeof j.chat === 'object' && Object.keys(j.chat).length > 0))
    )
  }

  _readChatReadAtStore() {
    if (typeof localStorage === 'undefined') return {}
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.CHAT_READ_AT) || '{}'
      if (this._chatReadAtRawCache === raw && this._chatReadAtParsedCache) {
        return this._chatReadAtParsedCache
      }
      const parsed = JSON.parse(raw)
      const safe = parsed && typeof parsed === 'object' ? parsed : {}
      this._chatReadAtRawCache = raw
      this._chatReadAtParsedCache = safe
      return safe
    } catch {
      return {}
    }
  }

  _writeChatReadAtStore(store) {
    if (typeof localStorage === 'undefined') return
    try {
      const raw = JSON.stringify(store || {})
      localStorage.setItem(STORAGE_KEYS.CHAT_READ_AT, raw)
      this._chatReadAtRawCache = raw
      this._chatReadAtParsedCache = store && typeof store === 'object' ? store : {}
    } catch {
      // ignore storage errors
    }
  }

  getConversationReadAt(threadOrId) {
    const thread =
      threadOrId && typeof threadOrId === 'object'
        ? threadOrId
        : { id: String(threadOrId || '').trim() }
    const threadId = String(thread?.id || '').trim()
    if (!threadId) return 0
    const store = this._readChatReadAtStore()
    return Number(store[threadId] || 0) || 0
  }

  getConversationUnreadCount(threadOrId) {
    const thread =
      threadOrId && typeof threadOrId === 'object'
        ? threadOrId
        : (typeof this.findThreadAcrossDomains === 'function'
            ? this.findThreadAcrossDomains(String(threadOrId || '').trim())?.thread
            : null) ||
          [...(this.state?.jobs || []), ...(this.state?.directChats || [])].find(
            (entry) => entry.id === String(threadOrId || '').trim()
          )
    if (!thread || !thread.chat || typeof thread.chat !== 'object') return 0
    const store = this._readChatReadAtStore()
    const myKey = String(this.CLIENT_ID || '')
    const readAt = Number(store[String(thread.id || '').trim()] || 0) || 0
    let unread = 0
    Object.values(thread.chat).forEach((entry) => {
      if (!entry || typeof entry !== 'object') return
      if (!entry.txt && !entry.text && !entry.voiceNote) return
      if (entry.type === 'conversation_ended') return
      const timestamp = Number(entry.timestamp || 0) || 0
      if (!timestamp || timestamp <= readAt) return
      const writerKey = String(entry.senderPublicKey || entry.writerPublicKey || '').trim()
      if (!writerKey || (myKey && writerKey === myKey)) return
      unread += 1
    })
    return unread
  }

  markConversationRead(threadOrId, options = {}) {
    const thread =
      threadOrId && typeof threadOrId === 'object'
        ? threadOrId
        : (typeof this.findThreadAcrossDomains === 'function'
            ? this.findThreadAcrossDomains(String(threadOrId || '').trim())?.thread
            : null) ||
          [...(this.state?.jobs || []), ...(this.state?.directChats || [])].find((entry) => {
            const cleanId = String(threadOrId || '').trim()
            if (!entry) return false
            return (
              entry.id === cleanId ||
              Boolean(
                entry.sharing &&
                  (entry.sharing.docId === cleanId || entry.sharing.collection === cleanId)
              )
            )
          })
    const threadId = String(thread?.id || '').trim()
    if (!threadId || !thread?.chat || typeof thread.chat !== 'object') return false

    let latestTimestamp = 0
    Object.values(thread.chat).forEach((entry) => {
      const timestamp = Number(entry?.timestamp || 0) || 0
      if (timestamp > latestTimestamp) latestTimestamp = timestamp
    })
    if (!latestTimestamp) return false

    const store = this._readChatReadAtStore()
    const previous = Number(store[threadId] || 0) || 0
    if (latestTimestamp <= previous) return false

    store[threadId] = latestTimestamp
    this._writeChatReadAtStore(store)
    if (options.emit !== false) {
      this.emitChange('chat_read', { conversationId: threadId, readAt: latestTimestamp })
    }
    return true
  }

  _countUnreadMessagesInThreads(threads) {
    const store = this._readChatReadAtStore()
    const myKey = String(this.CLIENT_ID || '')
    let unread = 0
    const list = Array.isArray(threads) ? threads : []
    for (let i = 0; i < list.length; i++) {
      const thread = list[i]
      if (!thread || !thread.chat || typeof thread.chat !== 'object') continue
      const readAt = Number(store[String(thread.id || '').trim()] || 0) || 0
      const chat = thread.chat
      for (const key in chat) {
        if (!Object.prototype.hasOwnProperty.call(chat, key)) continue
        const entry = chat[key]
        if (!entry || typeof entry !== 'object') continue
        if (!entry.txt && !entry.text && !entry.voiceNote) continue
        if (entry.type === 'conversation_ended') continue
        const timestamp = Number(entry.timestamp || 0) || 0
        if (!timestamp || timestamp <= readAt) continue
        const writerKey = String(entry.senderPublicKey || entry.writerPublicKey || '').trim()
        if (!writerKey || (myKey && writerKey === myKey)) continue
        unread += 1
      }
    }
    return unread
  }

  getUnreadChatCountForRole(roleOverride) {
    const role = normalizeRole(roleOverride)
    if (!role) return 0
    const domain = role === 'shop' ? 'workshop' : 'rider'
    const domainState =
      typeof this.getDomainState === 'function' ? this.getDomainState(domain) : this.state
    if (!domainState) return 0
    const jobs = this.getVisibleJobsForRole(role)
    const directChats = Array.isArray(domainState.directChats) ? domainState.directChats : []
    return this._countUnreadMessagesInThreads([...jobs, ...directChats])
  }

  getOtherRoleUnreadChatCount() {
    const role = normalizeRole(this.state?.role)
    if (role === 'shop') return this.getUnreadChatCountForRole('customer')
    if (role === 'customer') return this.getUnreadChatCountForRole('shop')
    return 0
  }

  getUnreadChatCount() {
    const role = normalizeRole(this.state?.role)
    if (!role) return 0
    return this.getUnreadChatCountForRole(role)
  }

  getDirectChatShareUrl(chat) {
    const docId = chat?.sharing?.docId || chat?.id || ''
    const password = chat?.sharing?.password || ''
    if (!docId || !password) return ''
    const baseUrl =
      typeof window !== 'undefined' && window.location
        ? `${window.location.origin}/chat`
        : '/chat'
    const params = new URLSearchParams({
      col: docId,
      pwd: password
    })
    if (chat.title) params.set('topic', chat.title)
    if (chat.shopName) params.set('shop', chat.shopName)
    const ownerLabel =
      chat.creatorName ||
      this.state?.profile?.displayName ||
      ''
    if (ownerLabel && !isBlankOrGenericDisplayName(ownerLabel)) {
      params.set('name', ownerLabel)
    }
    return `${baseUrl}#chat?${params.toString()}`
  }

  getConversationDraft(thread) {
    return thread && typeof thread.chatDraft === 'string' ? thread.chatDraft : ''
  }

  setConversationDraft(thread, text) {
    if (!thread || typeof thread !== 'object') return false
    const next = String(text ?? '')
    const prev = this.getConversationDraft(thread)
    if (next === prev) return false
    if (next) {
      thread.chatDraft = next
    } else {
      delete thread.chatDraft
    }
    return true
  }

  getChatConversations(options = {}) {
    if (!this.state) return []
    const role = options.role || this.state.role || null
    const myKey = this.CLIENT_ID || ''
    const ownShopName = String(this.state.profile?.shopName || '').trim()

    const visibleJobs = normalizeRole(role) ? this.getVisibleJobsForRole(role) : []

    const conversations = []

    const normalizeChatMessages = (chatObj) => {
      if (!chatObj || typeof chatObj !== 'object') return []
      return Object.entries(chatObj)
        .filter(([, entry]) => entry && (entry.txt || entry.text || entry.voiceNote))
        .map(([msgId, entry]) => {
          const voiceNote = normalizeVoiceNote(entry.voiceNote)
          return {
            msgId,
            text:
              entry.txt ||
              entry.text ||
              (voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : ''),
            ...(voiceNote ? { voiceNote } : {}),
            senderName: entry.senderName || 'Participant',
            senderRole: entry.senderRole || '',
            senderPublicKey: entry.senderPublicKey || entry.writerPublicKey || '',
            timestamp: Number(entry.timestamp || 0) || 0,
            verified: Boolean(entry.verified),
            synced: Boolean(entry.synced || entry.verified),
            pending: Boolean(entry.pending && !entry.synced && !entry.verified)
          }
        })
        .sort((a, b) => a.timestamp - b.timestamp)
    }

    visibleJobs.forEach((job) => {
      if (!job) return
      const msgs = normalizeChatMessages(job.chat)
      const endedMeta =
        job.conversationEnded && typeof job.conversationEnded === 'object'
          ? { ...job.conversationEnded }
          : null
      if (msgs.length === 0 && !endedMeta) return
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null
      const linkedBike = job.bike ? this.getBike(job.bike) : null
      const otherMsg = [...msgs]
        .reverse()
        .find((m) => m.senderPublicKey && m.senderPublicKey !== myKey)
      const shopName =
        String(job.booking?.shopName || job.shopName || '').trim() ||
        (role && role !== 'customer' ? ownShopName : '')
      const customerName = String(
        job.customer?.name || linkedBike?.customer?.name || otherMsg?.senderName || endedMeta?.endedByName || ''
      ).trim()
      const personName =
        role === 'customer'
          ? String(otherMsg?.senderName || shopName || customerName || 'Workshop').trim()
          : String(customerName || otherMsg?.senderName || 'Customer').trim()
      conversations.push({
        id: job.id,
        kind: 'job',
        jobId: job.id,
        docId: job.sharing?.docId || job.sharing?.collection || '',
        password: job.sharing?.password || '',
        jobName: String(job.name || 'Bike Repair').trim(),
        shopName,
        personName,
        title: String(job.name || 'Bike Repair').trim(),
        draft: this.getConversationDraft(job),
        conversationEnded: endedMeta,
        lastMessage: endedMeta
          ? t('auto.chat.ended_by', { name: endedMeta.endedByName || t('chat.the_other_user') })
          : lastMsg?.text || '',
        lastTimestamp: Math.max(
          lastMsg?.timestamp || 0,
          Number(endedMeta?.endedAt || 0) || 0,
          Number(job.updatedAt || 0) || 0
        ),
        messageCount: msgs.length,
        messages: msgs,
        thread: job
      })
    })

    ;(this.state.directChats || []).forEach((dc) => {
      if (!dc || !dc.id) return
      const msgs = normalizeChatMessages(dc.chat)
      const lastMsg = msgs.length > 0 ? msgs[msgs.length - 1] : null
      const endedMeta =
        dc.conversationEnded && typeof dc.conversationEnded === 'object'
          ? { ...dc.conversationEnded }
          : null
      const otherMsg = [...msgs]
        .reverse()
        .find((m) => m.senderPublicKey && m.senderPublicKey !== myKey)
      const shopName = String(dc.shopName || '').trim()
      const personName = String(
        otherMsg?.senderName ||
          endedMeta?.endedByName ||
          dc.participantName ||
          dc.creatorName ||
          shopName ||
          'Shared Chat'
      ).trim()
      const topic = String(dc.title || 'Direct Chat').trim()
      conversations.push({
        id: dc.id,
        kind: 'direct',
        jobId: '',
        docId: dc.sharing?.docId || dc.id,
        password: dc.sharing?.password || '',
        jobName: topic,
        shopName,
        personName,
        title: topic,
        draft: this.getConversationDraft(dc),
        conversationEnded: endedMeta,
        lastMessage: endedMeta
          ? t('auto.chat.ended_by', { name: endedMeta.endedByName || t('chat.the_other_user') })
          : lastMsg?.text || t('auto.chat.ready_qr_link'),
        lastTimestamp: Math.max(
          lastMsg?.timestamp || 0,
          Number(endedMeta?.endedAt || 0) || 0,
          Number(dc.updatedAt || 0) || 0
        ),
        messageCount: msgs.length,
        messages: msgs,
        thread: dc
      })
    })

    conversations.sort((a, b) => (b.lastTimestamp || 0) - (a.lastTimestamp || 0))
    return conversations
  }

  createDirectChat({
    title = '',
    shopId = '',
    shopName = '',
    shopPublicKey = '',
    creatorName = ''
  } = {}) {
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.directChats)) this.state.directChats = []
    const docId =
      'chat_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 8)
    const password = this.generateRandomPassword(16)
    const editorSecret = this.generateRandomPassword(16)
    const resolvedCreator = String(
      creatorName || this.state.profile?.displayName || ''
    ).trim()
    const resolvedShopId = String(shopId || this.getActiveShopId() || '').trim()
    const resolvedShop = String(shopName || this.state.profile?.shopName || '').trim()
    const resolvedShopPk = String(shopPublicKey || '').trim()
    const resolvedTitle =
      String(title || '').trim() ||
      (resolvedShop ? `${resolvedShop} Chat` : 'Direct Chat')
    const chatObj = this._serializeDirectChat({
      id: docId,
      title: resolvedTitle,
      shopId: resolvedShopId,
      shopName: resolvedShop,
      ...(resolvedShopPk ? { shopPublicKey: resolvedShopPk } : {}),
      creatorName: resolvedCreator,
      createdAt: this.getTodayKey(),
      updatedAt: Date.now(),
      ownerPublicKey: this.CLIENT_ID || '',
      sharing: {
        enabled: true,
        docId,
        collection: docId,
        password,
        editorSecret,
        readOnly: false,
        enableChat: true
      },
      chat: {}
    })
    this.state.directChats.unshift(chatObj)
    this.saveState()

    const shareUrl = this.getDirectChatShareUrl(chatObj)
    const shareUpload =
      this.SyncTargets?.Firestore &&
      typeof this.SyncTargets.Firestore.uploadPerHabitBackup === 'function'
        ? this.SyncTargets.Firestore.uploadPerHabitBackup(
            {
              ...chatObj,
              name: chatObj.title,
              category: 'Direct Chat',
              services: []
            },
            true
          ).catch(() => null)
        : Promise.resolve(null)

    return shareUpload.then(() => ({
      conversation: chatObj,
      shareUrl
    }))
  }

  async startDirectChatWithShop(shopOrOpts = {}) {
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.directChats)) this.state.directChats = []

    const bundle = shopOrOpts._bundle || null
    const shopId = String(shopOrOpts.shopId || bundle?.shopId || '').trim()
    if (!shopId) {
      throw new Error('Bike shop ID is required to start a chat.')
    }
    if (typeof this.isWorkshopStaffRole === 'function' && this.isWorkshopStaffRole()) {
      if (this.getActiveShopId() === shopId) {
        throw new Error('Switch to Cyclist role to message your own shop as a customer.')
      }
    }
    if (!this.hasRole()) {
      const guestName = String(this.state.profile?.displayName || '').trim() || 'Cyclist'
      this.setRole('customer', { displayName: guestName })
    }

    const shopName = String(shopOrOpts.shopName || bundle?.shopName || shopId).trim()
    const ownerPublicKey = String(
      shopOrOpts.ownerPublicKey ||
        shopOrOpts.publicKey ||
        bundle?.ownerPublicKey ||
        ''
    ).trim()
    const bookingEncryptionPublicKey = String(
      shopOrOpts.bookingEncryptionPublicKey ||
        bundle?.bookingEncryptionPublicKey ||
        ''
    ).trim()

    const existing = (this.state.directChats || []).find(
      (dc) =>
        dc &&
        dc.shopId === shopId &&
        !dc.conversationEnded &&
        dc.sharing?.docId &&
        dc.sharing?.password
    )
    if (existing) {
      if (!existing.inboxSent && this.SyncTargets?.Firestore?.sendDirectChatToShopInbox) {
        this.SyncTargets.Firestore.sendDirectChatToShopInbox(existing, {
          shopId,
          bookingEncryptionPublicKey
        }).catch(() => null)
      }
      if (this.SyncTargets?.Firestore?.ensureAllPerHabitLiveSyncs) {
        this.SyncTargets.Firestore.ensureAllPerHabitLiveSyncs()
      }
      return {
        conversation: existing,
        shareUrl: this.getDirectChatShareUrl(existing),
        reused: true
      }
    }

    const created = await this.createDirectChat({
      title: String(shopOrOpts.title || '').trim() || shopName,
      shopId,
      shopName,
      shopPublicKey: ownerPublicKey,
      creatorName: String(
        shopOrOpts.creatorName || this.state.profile?.displayName || ''
      ).trim()
    })
    const chatObj = created.conversation
    if (this.SyncTargets?.Firestore?.ensureAllPerHabitLiveSyncs) {
      this.SyncTargets.Firestore.ensureAllPerHabitLiveSyncs()
    }
    let inboxResult = null
    if (this.SyncTargets?.Firestore?.sendDirectChatToShopInbox) {
      inboxResult = await this.SyncTargets.Firestore.sendDirectChatToShopInbox(chatObj, {
        shopId,
        bookingEncryptionPublicKey
      }).catch((err) => ({ sent: false, error: err?.message || String(err || '') }))
      if (inboxResult && inboxResult.sent) {
        chatObj.inboxSent = true
        this.saveState(true)
      }
    }
    return {
      conversation: chatObj,
      shareUrl: created.shareUrl,
      inboxResult,
      reused: false
    }
  }

  async joinDirectChatFromParams(
    {
      docId,
      password,
      topic = '',
      shopName = '',
      creatorName = ''
    } = {},
    onOptimisticReady = null
  ) {
    const cleanDocId = String(docId || '').trim()
    const cleanPwd = String(password || '').trim()
    if (!cleanDocId || !cleanPwd) {
      throw new Error('Chat link is missing required ID or key.')
    }
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.directChats)) this.state.directChats = []

    if (!this.hasRole()) {
      const guestName = String(this.state.profile?.displayName || '').trim() || 'Cyclist'
      this.setRole('customer', { displayName: guestName })
    }

    const matchingJob = (this.state.jobs || []).find(
      (j) =>
        j &&
        (j.id === cleanDocId ||
          (j.sharing && (j.sharing.docId === cleanDocId || j.sharing.collection === cleanDocId)))
    )
    if (matchingJob) {
      if (typeof onOptimisticReady === 'function') onOptimisticReady(matchingJob)
      if (this.SyncTargets?.Firestore?.registerUserPublicKeyForChat) {
        await this.SyncTargets.Firestore.registerUserPublicKeyForChat(cleanDocId, cleanPwd, {
          mode: 'chat'
        }).catch(() => null)
      }
      return matchingJob
    }

    const upsertDirect = (remoteMeta = null) => {
      const existing = this.state.directChats.find(
        (dc) =>
          dc &&
          (dc.id === cleanDocId ||
            (dc.sharing &&
              (dc.sharing.docId === cleanDocId || dc.sharing.collection === cleanDocId)))
      )
      const nextChat = this._serializeDirectChat({
        ...(existing || {}),
        id: existing?.id || cleanDocId,
        title:
          String(remoteMeta?.name || remoteMeta?.title || topic || existing?.title || '').trim() ||
          'Direct Chat',
        shopId: remoteMeta?.shopId || existing?.shopId || '',
        shopName: String(remoteMeta?.shopName || shopName || existing?.shopName || '').trim(),
        creatorName: String(
          remoteMeta?.creatorName || creatorName || existing?.creatorName || ''
        ).trim(),
        participantName: String(
          creatorName || remoteMeta?.creatorName || existing?.participantName || ''
        ).trim(),
        updatedAt: Date.now(),
        sharing: {
          ...(existing?.sharing || {}),
          ...(remoteMeta?.sharing || {}),
          enabled: true,
          docId: cleanDocId,
          collection: cleanDocId,
          password: cleanPwd,
          readOnly: true,
          enableChat: true
        },
        chat: {
          ...(existing?.chat || {}),
          ...(remoteMeta?.chat || {})
        }
      })

      const idx = this.state.directChats.findIndex((dc) => dc && dc.id === nextChat.id)
      if (idx >= 0) {
        this.state.directChats[idx] = nextChat
      } else {
        this.state.directChats.unshift(nextChat)
      }
      this.saveState()
      return nextChat
    }

    // Save optimistically right away so scanning a QR or opening a link displays the thread immediately
    // even offline or before cloud registration/metadata hydration finishes.
    const initialChat = upsertDirect(null)
    if (typeof onOptimisticReady === 'function') onOptimisticReady(initialChat)

    if (this.SyncTargets?.Firestore?.registerUserPublicKeyForChat) {
      await this.SyncTargets.Firestore.registerUserPublicKeyForChat(cleanDocId, cleanPwd, {
        mode: 'chat'
      }).catch(() => null)
    }

    let remoteMeta = null
    if (this.SyncTargets?.Firestore?.downloadPerHabitBackup) {
      remoteMeta = await this.SyncTargets.Firestore.downloadPerHabitBackup(cleanDocId, cleanPwd, {
        readOnly: true
      }).catch(() => null)
    }

    return remoteMeta ? upsertDirect(remoteMeta) : initialChat
  }

  _resolveChatSenderName(explicitName = '') {
    return (
      explicitName ||
      this.state?.profile?.displayName ||
      (this.isWorkshopStaffRole() ? 'Workshop' : 'Rider')
    )
  }

  postConversationMessage(thread, text, options = {}) {
    const voiceNote = options?.voiceNote ? normalizeVoiceNote(options.voiceNote) : null
    if (options?.voiceNote && !voiceNote) {
      return null
    }
    const cleanText =
      String(text || '').trim() || (voiceNote ? formatVoiceNoteLabel(voiceNote.durationSec) : '')
    if (!thread || (!cleanText && !voiceNote)) return null
    const now = Date.now()
    const msgId = options.msgId || `msg_${now}_${Math.random().toString(36).substring(2, 8)}`
    const senderName = this._resolveChatSenderName(options.senderName)
    const activeKey = options.senderPublicKey || this.CLIENT_ID || ''
    if (!thread.chat || typeof thread.chat !== 'object') thread.chat = {}
    if (thread.conversationEnded) {
      delete thread.conversationEnded
    }
    const isJobThread = Boolean((this.state?.jobs || []).some((j) => j && j.id === thread.id))
    const hasSharedChannel = Boolean(
      thread.sharing && thread.sharing.enabled && (thread.sharing.docId || thread.sharing.collection)
    )
    const willSendToCloud = Boolean(
      hasSharedChannel && this.SyncTargets?.Firestore?.sendSharedJobMessage
    )
    thread.chat[msgId] = {
      txt: cleanText,
      ...(voiceNote ? { voiceNote } : {}),
      senderName,
      senderRole: this.state?.role || 'customer',
      senderPublicKey: activeKey,
      writerPublicKey: activeKey,
      timestamp: now,
      ...(willSendToCloud ? { pending: true } : {})
    }
    delete thread.chatDraft
    const liveThread = isJobThread
      ? (this.state?.jobs || []).find((j) => j && j.id === thread.id)
      : (this.state?.directChats || []).find((dc) => dc && dc.id === thread.id)
    if (liveThread && liveThread !== thread) {
      delete liveThread.chatDraft
    }
    thread.updatedAt = Math.max(now, (Number(thread.updatedAt || 0) || 0) + 1)

    if (willSendToCloud) {
      const shareDocId = thread.sharing.docId || thread.sharing.collection
      this.saveState()
      this.SyncTargets.Firestore.sendSharedJobMessage(
        shareDocId,
        cleanText,
        senderName,
        thread.sharing.password,
        msgId,
        voiceNote ? { voiceNote } : {}
      )
        .then((sentPayload) => {
          const synced = Boolean(!sentPayload?.queuedOffline)
          if (thread.chat?.[msgId]) {
            let changed = false
            if (sentPayload?.senderPublicKey) {
              thread.chat[msgId].senderPublicKey = sentPayload.senderPublicKey
              thread.chat[msgId].writerPublicKey = sentPayload.senderPublicKey
              changed = true
            }
            if (synced) {
              if (thread.chat[msgId].pending || !thread.chat[msgId].synced) {
                delete thread.chat[msgId].pending
                thread.chat[msgId].synced = true
                changed = true
              }
            }
            if (changed) {
              this.saveState(true)
            }
          }
          if (typeof options.onCloudSendSettled === 'function') {
            options.onCloudSendSettled({ msgId, ok: true, synced, payload: sentPayload })
          }
        })
        .catch((err) => {
          logger.warn('Encrypted chat cloud send fallback (saved locally):', err)
          if (typeof options.onCloudSendSettled === 'function') {
            options.onCloudSendSettled({ msgId, ok: false, synced: false, error: err })
          }
        })
    } else if (isJobThread) {
      if (this.isJobLockedForCustomer(thread)) {
        this.saveState()
      } else {
        this.saveJob(thread, { allowPostSignOffMetadataUpdate: true })
      }
    } else {
      this.saveState()
    }
    return { msgId, entry: thread.chat[msgId] }
  }

  _notifyPeerConversationEnded(thread) {
    if (
      !thread ||
      thread.conversationEnded ||
      !thread.sharing ||
      !thread.sharing.enabled ||
      !(thread.sharing.docId || thread.sharing.collection) ||
      typeof this.SyncTargets?.Firestore?.sendSharedHabitMessage !== 'function'
    ) {
      return Promise.resolve(null)
    }
    const shareDocId = thread.sharing.docId || thread.sharing.collection
    const endedByName = this._resolveChatSenderName()
    const msgId = `end_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`
    return this.SyncTargets.Firestore.sendSharedHabitMessage(
      shareDocId,
      `${endedByName} ended the conversation`,
      endedByName,
      thread.sharing.password,
      msgId,
      {
        type: 'conversation_ended',
        endedByName,
        sharingOverride: { ...thread.sharing }
      }
    ).catch((err) => {
      logger.warn('Encrypted conversation-end notice fallback:', err)
      return null
    })
  }

  _requestServerConversationCleanup(thread, { deleteShareDoc = false } = {}) {
    if (
      !thread ||
      !thread.sharing ||
      !thread.sharing.enabled ||
      !(thread.sharing.docId || thread.sharing.collection)
    ) {
      return Promise.resolve(null)
    }
    const shareDocId = thread.sharing.docId || thread.sharing.collection
    const notifyPromise = this._notifyPeerConversationEnded(thread)
    if (typeof this.SyncTargets?.Firestore?.requestSharedConversationDeletion !== 'function') {
      return notifyPromise
    }
    return notifyPromise.finally(() =>
      this.SyncTargets.Firestore.requestSharedConversationDeletion(shareDocId, {
        deleteShareDoc
      }).catch((err) => {
        logger.warn('Shared conversation server cleanup request warning:', err)
        return null
      })
    )
  }

  deleteConversation(conversationId) {
    const cleanId = String(conversationId || '').trim()
    if (!cleanId || !this.state) return false

    const directIdx = (this.state.directChats || []).findIndex(
      (dc) =>
        dc &&
        (dc.id === cleanId ||
          (dc.sharing && (dc.sharing.docId === cleanId || dc.sharing.collection === cleanId)))
    )
    if (directIdx >= 0) {
      const removed = this.state.directChats[directIdx]
      this._requestServerConversationCleanup(removed, { deleteShareDoc: true })
      const removedId = removed.id || cleanId
      const removedDocId = removed.sharing?.docId || removed.sharing?.collection || ''
      this.state.directChats.splice(directIdx, 1)
      if (!Array.isArray(this.state.deletedDirectChatIds)) {
        this.state.deletedDirectChatIds = []
      }
      ;[removedId, removedDocId, cleanId].forEach((id) => {
        if (id && !this.state.deletedDirectChatIds.includes(id)) {
          this.state.deletedDirectChatIds.push(id)
        }
      })
      if (this.SyncTargets?.Firestore?.stopPerHabitLiveSync) {
        this.SyncTargets.Firestore.stopPerHabitLiveSync(removedId)
      }
      this.saveState()
      return true
    }

    const job = (this.state.jobs || []).find((j) => j && j.id === cleanId)
    if (job) {
      this._requestServerConversationCleanup(job, { deleteShareDoc: false })
      const clearedAt = Math.max(
        Date.now(),
        (Number(job.chatClearedAt || 0) || 0) + 1,
        (Number(job.conversationEnded?.endedAt || 0) || 0) + 1
      )
      job.chat = {}
      delete job.chatDraft
      job.chatClearedAt = clearedAt
      if (job.conversationEnded) {
        delete job.conversationEnded
      }
      if (this.isJobLockedForCustomer(job)) {
        job.updatedAt = Math.max(clearedAt, (Number(job.updatedAt || 0) || 0) + 1)
        this.saveState()
      } else {
        this.saveJob(job, { allowPostSignOffMetadataUpdate: true })
      }
      return true
    }

    return false
  }
}
