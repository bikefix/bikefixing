// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import { CryptoKeys } from '../crypto.js'
import localFirst, { COLLECTIONS, SIGNING_CONTRACTS } from '../localFirst.js'
import { normalizeVoiceNote, canonicalizeAudioMime, MAX_VOICE_NOTE_DATA_URL_CHARS } from '../core/constants.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderHomeView } from '../views/HomeView.js'
import { renderMapView } from '../views/MapView.js'
import { matchRoute } from '../router/index.js'
import { renderChatView } from '../views/ChatView.js'
import {
  parseChatShareHashOrQuery,
  renderChatMessagesToContainer,
  formatChatTimestamp,
  mergeChatMessages,
  renderChatMessageBubblesHtml
} from '../views/chat/chatHelpers.js'
import { hasMarkdownFormatting } from '../markdown.js'
import { mergeStatePayloads } from '../core/syncMerge.js'
import { createBackgroundRenderGuard } from '../views/viewUtils.js'
import { createLongPressContextMenu } from '../views/contextMenu.js'

describe('Jobs, Bikes, Roles & Routing — chat & voice notes', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('starts all conversations closed and toggles the selected one from its header', async () => {
    localFirst.setRole('shop', { displayName: 'Sam Mechanic', shopName: 'Bike Shop' })
    await localFirst.saveJob({
      id: 'job_concertina_toggle',
      name: 'Canyon Endurace',
      status: 'ToDo',
      customer: { name: 'Sam Hill' }
    })
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((job) => job.id === 'job_concertina_toggle'),
      'Ready for collection',
      { msgId: 'msg_concertina_toggle' }
    )
    await localFirst.saveJob({
      id: 'job_concertina_toggle_2',
      name: 'Brompton C Line',
      status: 'Booked',
      customer: { name: 'Alex Rider' }
    })
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((job) => job.id === 'job_concertina_toggle_2'),
      'Checking the hinge clamp',
      { msgId: 'msg_concertina_toggle_2' }
    )

    const wrap = document.createElement('div')
    document.body.appendChild(wrap)
    const cleanup = renderChatView(wrap, {}, { id: 'job_concertina_toggle' })
    try {
      const items = [...wrap.querySelectorAll('[data-testid="chat-conv-item"]')]
      expect(items).toHaveLength(2)
      expect(items.every((item) => !item.open)).toBe(true)
      let conversation = items.find((item) => item.dataset.convId === 'job_concertina_toggle')
      conversation.querySelector('.chat-conv-head').click()
      conversation = wrap.querySelector('[data-conv-id="job_concertina_toggle"]')
      expect(conversation.open).toBe(true)

      conversation.querySelector('[data-testid="chat-conv-menu-btn"]').click()
      const contextMenu = wrap.querySelector('[data-testid="chat-context-menu"]')
      expect(contextMenu).not.toBeNull()
      expect(contextMenu.querySelectorAll('[data-testid="chat-context-share-qr"]')).toHaveLength(1)
      expect(contextMenu.querySelectorAll('[data-testid="chat-context-delete"]')).toHaveLength(1)
      expect(wrap.querySelector('[data-conv-id="job_concertina_toggle"]').open).toBe(true)

      conversation.querySelector('.chat-conv-head').click()
      conversation = wrap.querySelector('[data-testid="chat-conv-item"]')
      expect(conversation.open).toBe(false)

      conversation.querySelector('.chat-conv-head').click()
      conversation = wrap.querySelector('[data-testid="chat-conv-item"]')
      expect(conversation.open).toBe(true)
    } finally {
      cleanup()
      wrap.remove()
    }
  })

  it('defers JobView background sync re-renders while a pointer click is active so buttons are never dropped mid-click', async () => {
    localFirst.setRole('mechanic', { displayName: 'Sam Gecko', shopName: 'Three Engine Cycles' })
    await localFirst.saveJob({
      id: 'job_midclick_guard_1',
      name: 'Canyon Endurace',
      status: 'ToDo',
      theBike: { make: 'Canyon', model: 'Endurace' }
    })

    const container = document.createElement('div')
    const detailApp = createTestContextMenuApp()
    document.body.appendChild(container)
    document.body.appendChild(detailApp.contextMenuEl)
    const cleanup = renderJobView(container, detailApp, { id: 'job_midclick_guard_1' })
    try {
      const statusBtn = container.querySelector('[data-testid="btn-status-dropdown"]')
      expect(statusBtn).not.toBeNull()

      // Simulate pointer press inside JobView followed immediately by a live sync event before click completes
      statusBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      localFirst.emitChange('multi_device_sync', { hasChanges: true })

      // Button must still be connected (not detached by a mid-click innerHTML wipe)
      expect(statusBtn.isConnected).toBe(true)

      window.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      statusBtn.click()
      expect(statusBtn.getAttribute('aria-expanded')).toBe('true')

      // Context menu Edit Details button also remains connected across a live sync and opens the form
      const editBtn = detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-edit-details"]')
      expect(editBtn).not.toBeNull()
      localFirst.emitChange('multi_device_sync', { hasChanges: true })
      expect(editBtn.isConnected).toBe(true)
      editBtn.click()

      expect(container.querySelector('[data-testid="detail-edit-bike-frame"]')).not.toBeNull()
      await new Promise((r) => setTimeout(r, 15))
      // Deferred pointer release timer must keep the edit form open
      expect(container.querySelector('[data-testid="detail-edit-bike-frame"]')).not.toBeNull()
    } finally {
      cleanup()
      container.remove()
      detailApp.contextMenuEl.remove()
    }
  })

  it('reveals the split-pane /chat page once chat is used, switches job/shop/name threads, and supports QR share-link direct chat', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_chat_1',
      name: 'Brompton M6L',
      status: 'ToDo',
      customer: { name: 'Clara Bell', phone: '07700900111' }
    })
    await localFirst.saveJob({
      id: 'job_chat_2',
      name: 'Canyon Roadlite',
      status: 'Booked',
      customer: { name: 'Sam Hill', phone: '07700900222' }
    })

    // 1. Before any chat exists, Chat nav link is hidden
    expect(localFirst.hasUsedChat()).toBe(false)
    let jobsWrap = document.createElement('div')
    document.body.appendChild(jobsWrap)
    let cleanupJobs = renderJobsView(jobsWrap, {})
    expect(jobsWrap.querySelector('[data-testid="nav-chat-link"]')).toBeNull()
    cleanupJobs()
    jobsWrap.remove()

    // 2. Start chatting on both jobs; Chat nav link appears and /chat routes resolve
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_1'),
      'Your hinge clamp is ready to fit',
      { msgId: 'msg_init_1' }
    )
    await new Promise((r) => setTimeout(r, 10))
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_2'),
      'Checking chain wear now',
      { msgId: 'msg_init_2' }
    )
    expect(localFirst.hasUsedChat()).toBe(true)
    expect(matchRoute('/chat').route.name).toBe('chat')
    expect(matchRoute('/chat/job_chat_1').route.name).toBe('chat-thread')

    const jobDetailWrap = document.createElement('div')
    const jobDetailApp = createTestContextMenuApp()
    document.body.appendChild(jobDetailWrap)
    const cleanupDetail = renderJobView(jobDetailWrap, jobDetailApp, { id: 'job_chat_1' })
    const detailChatNav = jobDetailApp.contextMenuEl.querySelector('[data-testid="nav-menu-chats"]')
    expect(detailChatNav).not.toBeNull()
    expect(detailChatNav.getAttribute('href')).toContain('/chat/job_chat_1')
    cleanupDetail()
    jobDetailWrap.remove()

    // 3. Render split-pane ChatView: conversations (job/shop/name) on left, active thread on right
    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const items = Array.from(chatWrap.querySelectorAll('[data-testid="chat-conv-item"]'))
      expect(items.length).toBe(2)
      const listText = chatWrap.querySelector('[data-testid="chat-conversations-list"]').textContent
      expect(listText).toContain('Brompton M6L')
      expect(listText).toContain('Hackney Cycles')
      expect(listText).toContain('Clara Bell')
      expect(listText).toContain('Canyon Roadlite')
      expect(listText).toContain('Sam Hill')

      // Click Brompton M6L on left -> right pane switches to that thread
      const bromptonBtn = items.find((el) => el.getAttribute('data-conv-id') === 'job_chat_1')
      bromptonBtn.click()
      expect(bromptonBtn.querySelector('.chat-conv-title').textContent).toBe('Brompton M6L')
      expect(chatWrap.querySelector('[data-testid="chat-conversation-pane"]').textContent).toContain(
        'Your hinge clamp is ready to fit'
      )

      // Send a message from right pane -> updates thread & underlying job
      const msgInput = chatWrap.querySelector('[data-testid="chat-page-msg-input"]')
      msgInput.value = 'Ready for collection at 5pm!'
      chatWrap.querySelector('[data-testid="btn-send-chat-page"]').click()
      expect(chatWrap.querySelector('#chat-page-messages').textContent).toContain(
        'Ready for collection at 5pm!'
      )
      expect(
        Object.values(localFirst.state.jobs.find((j) => j.id === 'job_chat_1').chat || {}).some(
          (m) => m.txt === 'Ready for collection at 5pm!'
        )
      ).toBe(true)

      // 4. Generate a Share Chat QR code & link
      const topicInput = chatWrap.querySelector('[data-testid="chat-qr-topic-input"]')
      topicInput.value = 'Wheel Build Enquiry'
      chatWrap.querySelector('[data-testid="btn-new-chat-qr"]').click()
      await new Promise((r) => setTimeout(r, 20))

      const qrPanel = chatWrap.querySelector('[data-testid="chat-share-qr-panel"]')
      expect(qrPanel).not.toBeNull()
      expect(chatWrap.querySelector('[data-testid="chat-share-qr-svg"] svg')).not.toBeNull()
      const shareUrl = chatWrap.querySelector('[data-testid="chat-share-url-input"]').value
      expect(shareUrl).toContain('/chat#chat?col=')
      const parsedShare = parseChatShareHashOrQuery(shareUrl)
      expect(parsedShare).toMatchObject({
        topic: 'Wheel Build Enquiry',
        shopName: 'Hackney Cycles',
        creatorName: 'Alice Owner'
      })

      // Ensure directChats sync across devices & tombstones work cleanly
      const buckets = localFirst.splitPayloadIntoBuckets(localFirst.getPayloadFromState())
      const assembled = localFirst.assembleBucketsIntoPayload(buckets)
      expect(assembled.directChats?.some((dc) => dc.title === 'Wheel Build Enquiry')).toBe(true)

      // 5. Context menu button on a conversation deletes it cleanly
      // Clicking the menu button opens the context menu; deleting clears chat + preserves job
      const bromptonConvBtn = Array.from(
        chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')
      ).find((el) => el.getAttribute('data-conv-id') === 'job_chat_1')
      expect(bromptonConvBtn).toBeDefined()
      const menuBtn = bromptonConvBtn.querySelector('[data-testid="chat-conv-menu-btn"]')
      expect(menuBtn).not.toBeNull()
      menuBtn.click()
      const ctxMenu = chatWrap.querySelector('[data-testid="chat-context-menu"]')
      expect(ctxMenu).not.toBeNull()
      chatWrap.querySelector('[data-testid="chat-context-delete"]').click()

      // Job itself still exists with cleared chat and tombstone timestamp so old messages stay cleared on sync
      const preservedJob = localFirst.state.jobs.find((j) => j.id === 'job_chat_1')
      expect(preservedJob).toBeDefined()
      expect(Object.keys(preservedJob.chat || {}).length).toBe(0)
      expect(preservedJob.chatClearedAt).toBeGreaterThan(0)
      expect(
        Array.from(chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')).some(
          (el) => el.getAttribute('data-conv-id') === 'job_chat_1'
        )
      ).toBe(false)

      // 500ms long-press on a direct QR chat deletes the direct chat + records tombstone
      const directChatId = localFirst.state.directChats[0].id
      const directBtn = Array.from(
        chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')
      ).find((el) => el.getAttribute('data-conv-id') === directChatId)
      expect(directBtn).toBeDefined()
      const directMenuBtn = directBtn.querySelector('[data-testid="chat-conv-menu-btn"]')
      expect(directMenuBtn).not.toBeNull()
      directMenuBtn.click()
      expect(chatWrap.querySelector('[data-testid="chat-context-menu"]')).not.toBeNull()
      chatWrap.querySelector('[data-testid="chat-context-delete"]').click()
      expect(localFirst.state.directChats.some((dc) => dc.id === directChatId)).toBe(false)
      expect(localFirst.state.deletedDirectChatIds).toContain(directChatId)

      // 6. Simulate a brand-new person opening the shared QR/link on their device
      resetTestEnv()
      window.history.replaceState({}, '', `/chat#chat?${shareUrl.split('#chat?')[1]}`)
      const guestWrap = document.createElement('div')
      document.body.appendChild(guestWrap)
      const cleanupGuest = renderChatView(guestWrap, {})
      try {
        await new Promise((r) => setTimeout(r, 30))
        expect(guestWrap.querySelector('.chat-conv-title').textContent).toBe(
          'Wheel Build Enquiry'
        )
        expect(guestWrap.querySelector('.chat-conv-sub').textContent).toContain(
          'Hackney Cycles'
        )
        const guestNameEl = guestWrap.querySelector('[data-testid="chat-guest-name-input"]')
        if (guestNameEl) guestNameEl.value = 'Morgan Rider'
        guestWrap.querySelector('[data-testid="chat-page-msg-input"]').value =
          'Hi Alice, can you build 32h rims?'
        guestWrap.querySelector('[data-testid="btn-send-chat-page"]').click()

        expect(guestWrap.querySelector('#chat-page-messages').textContent).toContain(
          'Hi Alice, can you build 32h rims?'
        )
        expect(localFirst.state.directChats.length).toBe(1)
        expect(
          Object.values(localFirst.state.directChats[0].chat || {}).some(
            (m) => m.txt === 'Hi Alice, can you build 32h rims?'
          )
        ).toBe(true)
      } finally {
        cleanupGuest()
        guestWrap.remove()
        window.history.replaceState({}, '', '/')
      }
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('keeps the conversation list scrolled in place when selecting another conversation', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_chat_scroll_1',
      name: 'Brompton M6L',
      status: 'ToDo',
      customer: { name: 'Clara Bell', phone: '07700900111' }
    })
    await localFirst.saveJob({
      id: 'job_chat_scroll_2',
      name: 'Canyon Roadlite',
      status: 'Booked',
      customer: { name: 'Sam Hill', phone: '07700900222' }
    })
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_scroll_1'),
      'Hinge clamp ready',
      { msgId: 'msg_scroll_1' }
    )
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_chat_scroll_2'),
      'Checking chain wear',
      { msgId: 'msg_scroll_2' }
    )

    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const listEl = chatWrap.querySelector('[data-testid="chat-conversations-list"]')
      listEl.scrollTop = 140
      const otherBtn = Array.from(
        chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')
      ).find((el) => !el.classList.contains('is-active'))
      otherBtn.click()

      // Selecting a conversation re-renders the view, but must not reset the list to the top
      const nextListEl = chatWrap.querySelector('[data-testid="chat-conversations-list"]')
      expect(nextListEl).not.toBe(listEl)
      expect(nextListEl.scrollTop).toBe(140)
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('notifies the other participant when a conversation is deleted so they are not left hanging', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    const { conversation: shopDirect } = await localFirst.createDirectChat({
      title: 'Frame Sizing Question'
    })
    const docId = shopDirect.sharing.docId
    const password = shopDirect.sharing.password

    // Mock Firestore /job_chats/{docId}/messages so Device A's delete writes an E2EE envelope that Device B receives
    const chatMessagesDocs = new Map()
    const listeners = new Set()
    const makeMockDb = () => ({
      collection: (col) => ({
        doc: (id) => ({
          get: async () => ({ exists: col === 'shared_jobs' && id === docId, data: () => ({}) }),
          onSnapshot: () => () => {},
          collection: (subCol) => ({
            doc: (msgId) => ({
              set: async (data) => {
                if (col !== 'job_chats' || id !== docId || subCol !== 'messages') return
                chatMessagesDocs.set(msgId, data)
                const snap = {
                  docs: Array.from(chatMessagesDocs.entries()).map(([k, v]) => ({
                    id: k,
                    data: () => v
                  }))
                }
                listeners.forEach((cb) => cb(snap))
              }
            }),
            onSnapshot: (cb) => {
              if (col !== 'job_chats' || id !== docId || subCol !== 'messages') return () => {}
              listeners.add(cb)
              cb({
                docs: Array.from(chatMessagesDocs.entries()).map(([k, v]) => ({
                  id: k,
                  data: () => v
                }))
              })
              return () => listeners.delete(cb)
            }
          })
        })
      })
    })

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async function () {
      this.db = makeMockDb()
      return this.db
    }
    localFirst.SyncTargets.Firestore.db = makeMockDb()

    try {
      // Alice deletes the conversation on her side -> emits encrypted signed conversation_ended envelope
      // plus signed deleteSharedConversation cleanup call
      const cloudCalls = []
      const origCallCloudFn = localFirst.callCloudFunction
      localFirst.callCloudFunction = async (fnName, data) => {
        cloudCalls.push({ fnName, data })
        return { success: true, docId: data?.docId, serverDeleted: false, remainingCount: 1 }
      }
      try {
        expect(localFirst.deleteConversation(shopDirect.id)).toBe(true)
        await vi.waitFor(() => {
          expect(chatMessagesDocs.size).toBe(1)
          expect(
            cloudCalls.some(
              (c) => c.fnName === 'deleteSharedConversation' && c.data?.docId === docId
            )
          ).toBe(true)
        })
        const delCall = cloudCalls.find(
          (c) => c.fnName === 'deleteSharedConversation' && c.data?.docId === docId
        )
        expect(delCall).toBeDefined()
        expect(delCall.data.docId).toBe(docId)
        expect(delCall.data.deleteShareDoc).toBe(true)
        expect(delCall.data.signature).toBeTruthy()
        expect(
          await CryptoKeys.verifySignature(
            delCall.data.participantPublicKey,
            delCall.data.signature,
            SIGNING_CONTRACTS.deleteSharedConversation(docId, true, delCall.data.timestamp)
          )
        ).toBe(true)
      } finally {
        localFirst.callCloudFunction = origCallCloudFn
      }

      // Offline conversation deletes queue cleanly and flush when back online
      const origOnLine = navigator.onLine
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: false })
      try {
        const offlineRes = await localFirst.SyncTargets.Firestore.requestSharedConversationDeletion(
          'doc_offline_cleanup_1',
          { deleteShareDoc: true }
        )
        expect(offlineRes.queuedOffline).toBe(true)
        expect(localFirst.SyncTargets.Firestore.getOfflineChatDeleteOutbox().length).toBe(1)
      } finally {
        Object.defineProperty(navigator, 'onLine', { configurable: true, value: origOnLine })
      }
      const flushedCalls = []
      const origCallOfflineFlush = localFirst.callCloudFunction
      localFirst.callCloudFunction = async (fnName, data) => {
        flushedCalls.push({ fnName, data })
        return { success: true, serverDeleted: true }
      }
      try {
        const flushRes = await localFirst.flushOfflineQueues()
        expect(flushRes.chatDeletesFlushed).toBe(1)
        expect(localFirst.SyncTargets.Firestore.getOfflineChatDeleteOutbox().length).toBe(0)
        expect(flushedCalls.some((c) => c.data?.docId === 'doc_offline_cleanup_1')).toBe(true)
      } finally {
        localFirst.callCloudFunction = origCallOfflineFlush
      }

      // Switch to guest/other device key so messages appear from a different participant
      resetTestEnv()
      const origKp = CryptoKeys.getOrCreateUserKeyPair
      let peerKeyPair = null
      CryptoKeys.getOrCreateUserKeyPair = async () => {
        if (!peerKeyPair) {
          peerKeyPair = await window.crypto.subtle.generateKey(
            { name: 'ECDSA', namedCurve: 'P-256' },
            true,
            ['sign', 'verify']
          )
        }
        const spki = await window.crypto.subtle.exportKey('spki', peerKeyPair.publicKey)
        const pkB64 = btoa(String.fromCharCode(...new Uint8Array(spki)))
        localFirst.CLIENT_ID = pkB64
        return { privateKey: peerKeyPair.privateKey, publicKey: peerKeyPair.publicKey, publicKeyBase64: pkB64 }
      }
      localFirst.SyncTargets.Firestore.init = async function () {
        this.db = makeMockDb()
        return this.db
      }
      localFirst.SyncTargets.Firestore.db = makeMockDb()

      try {
        await localFirst.joinDirectChatFromParams({
          docId,
          password,
          topic: 'Frame Sizing Question',
          shopName: 'Hackney Cycles',
          creatorName: 'Alice Owner'
        })
        const peerWrap = document.createElement('div')
        document.body.appendChild(peerWrap)
        const cleanupPeer = renderChatView(peerWrap, {})
        try {
          await vi.waitFor(() => {
            expect(
              peerWrap.querySelector('[data-testid="conversation-ended-banner"]')
            ).not.toBeNull()
          })
          const endedBanner = peerWrap.querySelector('[data-testid="conversation-ended-banner"]')
          expect(endedBanner).not.toBeNull()
          expect(endedBanner.textContent).toContain('Alice Owner ended this conversation')
          expect(peerWrap.querySelector('[data-testid="chat-conv-ended-badge"]')).not.toBeNull()
          expect(peerWrap.querySelector('[data-testid="chat-page-msg-input"]').disabled).toBe(true)
          expect(peerWrap.querySelector('[data-testid="btn-send-chat-page"]').disabled).toBe(true)

          // Same ended indicator and disabled composer render inside JobView when a shared job chat ends
          await localFirst.saveJob({
            id: 'job_peer_ended',
            name: 'Surly Disc Trucker',
            status: 'ToDo',
            conversationEnded: {
              endedAt: Date.now(),
              endedByName: 'Alice Owner'
            }
          })
          const jobWrap = document.createElement('div')
          document.body.appendChild(jobWrap)
          const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_peer_ended' })
          try {
            const jobEndedBanner = jobWrap.querySelector('[data-testid="conversation-ended-banner"]')
            expect(jobEndedBanner).not.toBeNull()
            expect(jobEndedBanner.textContent).toContain('Alice Owner ended this conversation')
            expect(jobWrap.querySelector('#chat-msg-input').disabled).toBe(true)
            expect(jobWrap.querySelector('#btn-send-chat').disabled).toBe(true)
          } finally {
            cleanupJob()
            jobWrap.remove()
          }

          // Clicking Remove dismisses the ended conversation locally
          peerWrap.querySelector('[data-testid="btn-remove-ended-conv"]').click()
          expect(localFirst.state.directChats.length).toBe(0)
        } finally {
          cleanupPeer()
          peerWrap.remove()
        }
      } finally {
        CryptoKeys.getOrCreateUserKeyPair = origKp
      }
    } finally {
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('records, AES-GCM encrypts, ECDSA signs, syncs, and safely plays voice notes in ChatView and JobView', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    const { conversation: shopDirect } = await localFirst.createDirectChat({
      title: 'Suspension Squeak Chat'
    })
    const docId = shopDirect.sharing.docId
    const password = shopDirect.sharing.password

    // Reject unsafe non-audio URIs and oversized voice payloads
    expect(normalizeVoiceNote({ dataUrl: 'javascript:alert(1)', durationSec: 3 })).toBeNull()
    expect(normalizeVoiceNote({ dataUrl: 'https://evil.test/audio.mp3', durationSec: 3 })).toBeNull()
    expect(
      normalizeVoiceNote({
        dataUrl: 'data:audio/webm;base64,' + 'A'.repeat(MAX_VOICE_NOTE_DATA_URL_CHARS + 10),
        durationSec: 120
      })
    ).toBeNull()
    const oversizedErr = await localFirst.SyncTargets.Firestore.sendSharedHabitMessage(
      docId,
      '',
      'Alice Owner',
      password,
      'msg_too_big',
      {
        voiceNote: {
          dataUrl: 'data:audio/webm;base64,' + 'A'.repeat(MAX_VOICE_NOTE_DATA_URL_CHARS + 50),
          durationSec: 120
        }
      }
    ).catch((e) => e)
    expect(oversizedErr).toBeInstanceOf(Error)

    // Mock Firestore /job_chats/{docId}/messages to verify wire ciphertext is ENC:... & peer decrypts audio
    const storedEnvelopes = []
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    const mockDb = {
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: false, data: () => ({}) }),
          collection: () => ({
            doc: (msgId) => ({
              set: async (data) => {
                storedEnvelopes.push({ msgId, ...data })
              }
            })
          })
        })
      })
    }
    localFirst.SyncTargets.Firestore.init = async function () {
      this.db = mockDb
      return mockDb
    }
    localFirst.SyncTargets.Firestore.db = mockDb

    // Mock MediaRecorder + navigator.mediaDevices.getUserMedia
    const origMediaDevices = navigator.mediaDevices
    const origMediaRecorder = window.MediaRecorder
    let stoppedTrackCount = 0
    class FakeMediaRecorder {
      constructor(stream, opts = {}) {
        this.stream = stream
        this.mimeType = opts.mimeType || 'audio/webm'
        this.state = 'inactive'
        this.ondataavailable = null
        this.onstop = null
      }
      start() {
        this.state = 'recording'
      }
      stop() {
        this.state = 'inactive'
        const sampleBytes = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 1, 2, 3, 4])
        if (this.ondataavailable) {
          this.ondataavailable({ data: new Blob([sampleBytes], { type: this.mimeType }) })
        }
        if (this.onstop) this.onstop()
      }
    }
    FakeMediaRecorder.isTypeSupported = (m) => m === 'audio/webm;codecs=opus' || m === 'audio/webm'
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: async () => ({
          getTracks: () => [{ stop: () => { stoppedTrackCount += 1 } }]
        })
      }
    })
    window.MediaRecorder = FakeMediaRecorder

    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const recBtn = chatWrap.querySelector('[data-testid="btn-record-voice-note"]')
      expect(recBtn).not.toBeNull()
      recBtn.click()
      await new Promise((r) => setTimeout(r, 20))
      expect(
        chatWrap.querySelector('[data-testid="btn-record-voice-note"]').getAttribute('data-recording')
      ).toBe('true')
      expect(chatWrap.querySelector('[data-testid="btn-cancel-voice-note"]')).not.toBeNull()

      // Stop & send encrypted voice note
      chatWrap.querySelector('[data-testid="btn-record-voice-note"]').click()
      await vi.waitFor(
        () => {
          expect(storedEnvelopes.length).toBe(1)
        },
        { timeout: 5000 }
      )

      expect(stoppedTrackCount).toBe(1)
      const audioPlayer = chatWrap.querySelector('[data-testid="chat-voice-note-player"]')
      expect(audioPlayer).not.toBeNull()
      expect(audioPlayer.getAttribute('src')).toMatch(/^data:audio\/webm/i)

      // Wire envelope must be zero-knowledge ENC:... (no plaintext data:audio) and ECDSA-verified
      expect(storedEnvelopes.length).toBe(1)
      const wire = storedEnvelopes[0]
      expect(wire.ciphertext.startsWith('ENC:')).toBe(true)
      expect(wire.ciphertext).not.toContain('data:audio')
      const sigOk = await CryptoKeys.verifySignature(
        wire.writerPublicKey,
        wire.signature,
        `${docId}:${wire.msgId}:${wire.ciphertext}`
      )
      expect(sigOk).toBe(true)

      const decrypted = await CryptoKeys.decryptChatMessage(wire.ciphertext, password)
      expect(decrypted.voiceNote?.dataUrl).toMatch(/^data:audio\/webm/i)
      expect(decrypted.voiceNote?.durationSec).toBeGreaterThanOrEqual(1)

      // JobView also supports voice note recording and encrypted playback
      await localFirst.saveJob({
        id: 'job_voice_1',
        name: 'Brompton P Line',
        status: 'ToDo',
        chat: shopDirect.chat
      })
      const jobWrap = document.createElement('div')
      document.body.appendChild(jobWrap)
      const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_voice_1' })
      try {
        expect(jobWrap.querySelector('[data-testid="chat-voice-note-player"]')).not.toBeNull()
        expect(jobWrap.querySelector('[data-testid="btn-record-voice-note"]')).not.toBeNull()
      } finally {
        cleanupJob()
        jobWrap.remove()
      }
    } finally {
      cleanupChat()
      chatWrap.remove()
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices
      })
      window.MediaRecorder = origMediaRecorder
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('normalizes browser audio MIME params, keeps playing audio alive across live updates, and avoids ChatView subscribe crashes', async () => {
    expect(canonicalizeAudioMime('audio/mp4; codecs="mp4a.40.2"')).toBe(
      'audio/mp4;codecs=mp4a.40.2'
    )
    expect(canonicalizeAudioMime('audio/webm; codecs=opus')).toBe('audio/webm;codecs=opus')

    const safariNote = normalizeVoiceNote({
      dataUrl: 'data:audio/mp4; codecs="mp4a.40.2";base64, AAAA BBBB == ',
      mimeType: 'audio/mp4; codecs="mp4a.40.2"',
      durationSec: 4
    })
    expect(safariNote).not.toBeNull()
    expect(safariNote.dataUrl).toBe('data:audio/mp4;codecs=mp4a.40.2;base64,AAAABBBB==')
    expect(safariNote.mimeType).toBe('audio/mp4;codecs=mp4a.40.2')

    const listEl = document.createElement('div')
    document.body.appendChild(listEl)
    const initialMsgs = [
      {
        msgId: 'msg_audio_1',
        senderName: 'Cyclist',
        senderRole: 'customer',
        timestamp: 1000,
        voiceNote: safariNote
      }
    ]
    renderChatMessagesToContainer(listEl, initialMsgs, { role: 'shop' })
    const liveAudioEl = listEl.querySelector('[data-testid="chat-voice-note-player"]')
    const playBtn = listEl.querySelector('[data-testid="btn-play-voice-note"]')
    const readoutEl = listEl.querySelector('[data-testid="chat-voice-time-readout"]')
    expect(liveAudioEl).not.toBeNull()
    expect(playBtn).not.toBeNull()
    expect(readoutEl?.textContent).toBe('0:00 / 0:04')

    let playCalled = 0
    liveAudioEl.play = () => {
      playCalled += 1
      return Promise.resolve()
    }
    playBtn.click()
    expect(playCalled).toBe(1)

    // Simulate active playback in JSDOM
    Object.defineProperty(liveAudioEl, 'paused', { configurable: true, get: () => false })
    Object.defineProperty(liveAudioEl, 'ended', { configurable: true, get: () => false })

    // Adding a second message incrementally must NOT replace the playing <audio> element
    renderChatMessagesToContainer(
      listEl,
      [
        ...initialMsgs,
        {
          msgId: 'msg_text_2',
          senderName: 'Shop',
          senderRole: 'shop',
          timestamp: 2000,
          text: 'Got it!'
        }
      ],
      { role: 'shop' }
    )
    expect(listEl.querySelectorAll('.chat-msg-item')).toHaveLength(2)
    expect(listEl.querySelector('[data-testid="chat-voice-note-player"]')).toBe(liveAudioEl)

    // createBackgroundRenderGuard defers full re-renders while audio is playing, then runs on pause
    let bgRenders = 0
    const guard = createBackgroundRenderGuard(listEl, () => {
      bgRenders += 1
    })
    expect(guard.schedule()).toBe(false)
    expect(bgRenders).toBe(0)
    Object.defineProperty(liveAudioEl, 'paused', { configurable: true, get: () => true })
    liveAudioEl.dispatchEvent(new Event('pause'))
    await new Promise((r) => setTimeout(r, 15))
    expect(bgRenders).toBe(1)
    guard.destroy()

    // Fallback error box shows after exhausting stage 0 -> 1 -> 2
    liveAudioEl.dispatchEvent(new Event('error'))
    liveAudioEl.dispatchEvent(new Event('error'))
    liveAudioEl.dispatchEvent(new Event('error'))
    const errBox = listEl.querySelector('[data-testid="chat-voice-error"]')
    expect(errBox.hidden).toBe(false)
    expect(errBox.textContent).toContain('Unable to play')

    // ChatView bgRenderGuard handles localFirst.saveState() subscribe events cleanly
    localFirst.setRole('shop', { displayName: 'Bike Shop' })
    await localFirst.saveJob({
      id: 'job_voice_sub',
      name: 'Chain Check',
      status: 'ToDo',
      chat: {
        msg_1: {
          txt: 'Voice note (0:04)',
          voiceNote: safariNote,
          senderName: 'Cyclist',
          senderRole: 'customer',
          timestamp: 1000
        }
      }
    })
    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      localFirst.saveState(true)
      expect(() => localFirst.saveState(true)).not.toThrow()
      expect(chatWrap.querySelector('[data-testid="chat-voice-note-player"]')).not.toBeNull()
    } finally {
      cleanupChat()
      chatWrap.remove()
      listEl.remove()
    }
  })

  it('lets customers start an ECDH-sealed E2EE chat directly with bike shops listed on the map', async () => {
    // 1. Bike Shop publishes a signed public bundle with map location, menu item, and booking key
    const bookingKp = await CryptoKeys.getOrCreateBookingKeyPair()
    localFirst.setRole('shop', {
      displayName: 'Canal Cycles',
      shopName: 'Canal Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00',
      bookingEncryptionPublicKey: bookingKp.publicKeyBase64,
      bookingEncryptionPrivateKeyJwk: bookingKp.privateKeyJwk
    })
    const shopId = localFirst.getActiveShopId()
    await localFirst.savePart({
      id: 'part_map_1',
      title: 'Bronze Service',
      type: 'Labour',
      labourPrice: 55,
      customerSelectable: true
    })
    const bundle = await localFirst.buildPublicShopShareBundle()
    expect(bundle.bookingEncryptionPublicKey).toBe(bookingKp.publicKeyBase64)
    expect(localFirst.isShopEligibleForPublicMap(bundle)).toBe(true)

    // 2. Switch to Customer context with mocked Firestore shared_jobs + shop_bookings inbox
    resetTestEnv()
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    const sharedDocs = new Map()
    const inboxDocs = []

    const fakeDb = {
      collection: (colName) => ({
        doc: (id) => ({
          id,
          get: async () => ({
            exists: colName === COLLECTIONS.SHARED_JOBS ? sharedDocs.has(id) : false,
            data: () => (colName === COLLECTIONS.SHARED_JOBS ? sharedDocs.get(id) : undefined)
          }),
          set: async (data) => {
            if (colName === COLLECTIONS.SHARED_JOBS) sharedDocs.set(id, data)
          },
          collection: () => ({
            doc: (subId) => ({
              set: async (subData) => {
                inboxDocs.push({ shopId: id, requestId: subId, data: subData })
              },
              update: async () => {}
            })
          })
        })
      })
    }
    localFirst.SyncTargets.Firestore.init = async () => fakeDb
    localFirst.SyncTargets.Firestore.db = fakeDb
    localFirst.setRole('customer', { displayName: 'Robin Rider' })

    const homeWrap = document.createElement('div')
    document.body.appendChild(homeWrap)
    const navigatedRoutes = []
    const fakeApp = {
      getPublicShops: (cb) => {
        cb([bundle])
        return () => {}
      },
      router: {
        push: (url) => navigatedRoutes.push(url)
      }
    }

    try {
      const cleanupMap = renderMapView(homeWrap, { ...fakeApp, ukDirectoryShops: [] })
      homeWrap.querySelector('[data-testid="rider-shop-map-canvas"]')._openActiveShopPopup(shopId)
      const mapChatBtn = homeWrap.querySelector(`[data-testid="map-chat-shop-${shopId}"]`)
      expect(mapChatBtn).not.toBeNull()
      mapChatBtn.click()
      await vi.waitFor(() => {
        expect(navigatedRoutes.some((u) => u.startsWith('/chat/'))).toBe(true)
      })
      cleanupMap()

      // Redirected to /chat/<docId> and created a direct chat with the shop pre-authorized
      expect(localFirst.state.directChats.length).toBe(1)
      const custChat = localFirst.state.directChats[0]
      expect(custChat.shopId).toBe(shopId)
      expect(inboxDocs.length).toBe(1)

      const sealedInbox = inboxDocs[0].data
      expect(sealedInbox.ciphertext.startsWith('ENC:')).toBe(true)
      expect(sealedInbox.ciphertext).not.toContain(custChat.sharing.password)
      expect(sealedInbox.ciphertext).not.toContain(custChat.sharing.docId)

      // Calling startDirectChatWithShop again reuses the open thread cleanly
      const reusedRes = await localFirst.startDirectChatWithShop(bundle)
      expect(reusedRes.reused).toBe(true)
      expect(reusedRes.conversation.id).toBe(custChat.id)

      // Shop storefront header (/shop/:slug) offers Chat alongside booking
      await localFirst.applyPublicShopBundleForCustomer(bundle)
      const storefrontEl = document.createElement('div')
      const cleanupStorefront = renderHomeView(storefrontEl, fakeApp, {
        shopSlug: shopId.replace(/^shop_/, '').replace(/_/g, '-')
      })
      expect(storefrontEl.querySelector('[data-testid="btn-bar-chat-shop"]')).not.toBeNull()
      cleanupStorefront()

      // ChatView shows mapped shop picker for cyclists
      const chatWrap = document.createElement('div')
      document.body.appendChild(chatWrap)
      const cleanupChat = renderChatView(chatWrap, fakeApp)
      expect(chatWrap.querySelector('[data-testid="chat-map-shop-select"]')).not.toBeNull()
      cleanupChat()
      chatWrap.remove()

      // 3. Bike Shop receives the sealed direct_chat inbox request without creating a fake job
      resetTestEnv()
      localFirst.SyncTargets.Firestore.init = async () => fakeDb
      localFirst.SyncTargets.Firestore.db = fakeDb
      localFirst.SyncTargets.Firestore._processedBookingReqIds = new Set()
      localFirst.setRole('shop', {
        displayName: 'Canal Cycles',
        shopName: 'Canal Cycles',
        bookingEncryptionPublicKey: bookingKp.publicKeyBase64,
        bookingEncryptionPrivateKeyJwk: bookingKp.privateKeyJwk
      })
      const privKey = (
        await CryptoKeys.importBookingKeyPair({
          privateKeyJwk: bookingKp.privateKeyJwk,
          publicKeySpki: bookingKp.publicKeyBase64
        })
      ).privateKey

      const inboxRes = await localFirst.SyncTargets.Firestore._processIncomingBookingRequest(
        shopId,
        inboxDocs[0].requestId,
        sealedInbox,
        privKey
      )
      expect(inboxRes.imported).toBe(true)
      expect(inboxRes.directChatId).toBe(custChat.id)
      expect(localFirst.state.jobs.length).toBe(0)
      expect(localFirst.state.directChats.length).toBe(1)
      expect(localFirst.state.directChats[0].shopId).toBe(shopId)
      expect(localFirst.state.directChats[0].sharing.password).toBe(custChat.sharing.password)
    } finally {
      homeWrap.remove()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('shows a conditional green-outlined Markdown preview bubble under chat input only when Markdown is used', async () => {
    expect(hasMarkdownFormatting('Plain text with spaces   ')).toBe(false)
    expect(hasMarkdownFormatting('Needs **brake pads** & `cable`')).toBe(true)
    expect(hasMarkdownFormatting('- Check true\n- Adjust limit screw')).toBe(true)

    localFirst.setRole('shop', { displayName: 'Mechanic Sam' })
    await localFirst.saveJob({
      id: 'job_md_preview',
      name: 'Canyon Grail',
      status: 'ToDo',
      chat: {
        msg_init: {
          txt: 'Initial check started',
          senderName: 'Mechanic Sam',
          senderRole: 'shop',
          timestamp: 1000
        }
      }
    })

    // 1. JobView draft Markdown preview bubble
    const jobWrap = document.createElement('div')
    document.body.appendChild(jobWrap)
    const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_md_preview' })
    try {
      const inp = jobWrap.querySelector('#chat-msg-input')
      const jobChatList = jobWrap.querySelector('#job-chat-messages')
      const preview = jobChatList.querySelector('[data-testid="chat-markdown-preview"]')
      expect(inp).not.toBeNull()
      expect(preview).not.toBeNull()
      expect(preview.classList.contains('chat-markdown-preview-bubble')).toBe(true)
      expect(preview.hidden).toBe(true)
      expect(jobChatList.querySelectorAll('.chat-msg-item')).toHaveLength(1)

      // Plain text keeps preview hidden
      inp.value = 'Ready around 4pm'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(true)

      // Typing Markdown reveals sanitized preview bubble inside the chat messages window
      inp.value = 'Fitted **new chain** & `11-34 cassette` <script>alert(1)</script>'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(false)
      expect(jobChatList.querySelectorAll('.chat-msg-item')).toHaveLength(1)
      const bodyHtml = jobWrap.querySelector('[data-testid="chat-markdown-preview-body"]').innerHTML
      expect(bodyHtml).toContain('<strong>new chain</strong>')
      expect(bodyHtml).toContain('<code>11-34 cassette</code>')
      expect(bodyHtml).not.toContain('<script>')

      // Sending clears draft, hides preview, and renders formatted Markdown in chat history
      jobWrap.querySelector('#btn-send-chat').click()
      expect(jobWrap.querySelector('[data-testid="chat-markdown-preview"]').hidden).toBe(true)
      const chatHtml = jobWrap.querySelector('#job-chat-messages').innerHTML
      expect(chatHtml).toContain('<strong>new chain</strong>')
      expect(chatHtml).toContain('<code>11-34 cassette</code>')
    } finally {
      cleanupJob()
      jobWrap.remove()
    }

    // 2. ChatView draft Markdown preview bubble inside #chat-page-messages
    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const inp = chatWrap.querySelector('[data-testid="chat-page-msg-input"]')
      const chatPageList = chatWrap.querySelector('#chat-page-messages')
      const preview = chatPageList.querySelector('[data-testid="chat-markdown-preview"]')
      expect(preview).not.toBeNull()
      expect(preview.hidden).toBe(true)

      inp.value = '- Rear *hub* serviced'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(false)
      expect(chatWrap.querySelector('[data-testid="chat-markdown-preview-body"]').innerHTML).toContain(
        '<li>Rear <em>hub</em> serviced</li>'
      )

      // Reverting to plain text hides preview again
      inp.value = 'Rear hub serviced'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(true)
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('keeps a separate composer draft per chat and persists it', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_draft_1',
      name: 'Draft Bike One',
      status: 'ToDo',
      customer: { name: 'Clara Bell' }
    })
    await localFirst.saveJob({
      id: 'job_draft_2',
      name: 'Draft Bike Two',
      status: 'ToDo',
      customer: { name: 'Sam Hill' }
    })
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_draft_1'),
      'First thread message',
      { msgId: 'msg_draft_1' }
    )
    localFirst.postConversationMessage(
      localFirst.state.jobs.find((j) => j.id === 'job_draft_2'),
      'Second thread message',
      { msgId: 'msg_draft_2' }
    )

    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const getConvBtn = (id) =>
        Array.from(chatWrap.querySelectorAll('[data-testid="chat-conv-item"]')).find(
          (el) => el.getAttribute('data-conv-id') === id
        )
      const getInput = () => chatWrap.querySelector('[data-testid="chat-page-msg-input"]')

      getConvBtn('job_draft_1').click()
      getInput().value = 'Draft for bike one'
      getInput().dispatchEvent(new Event('input'))

      getConvBtn('job_draft_2').click()
      expect(getInput().value).toBe('')

      getInput().value = 'Draft for bike two'
      getInput().dispatchEvent(new Event('input'))

      getConvBtn('job_draft_1').click()
      expect(getInput().value).toBe('Draft for bike one')
      getConvBtn('job_draft_2').click()
      expect(getInput().value).toBe('Draft for bike two')

      const conversations = localFirst.getChatConversations()
      expect(conversations.find((c) => c.id === 'job_draft_1').draft).toBe('Draft for bike one')
      expect(conversations.find((c) => c.id === 'job_draft_2').draft).toBe('Draft for bike two')

      // Drafts live in the persisted local chat data...
      localFirst.saveState(true)
      const persisted = JSON.parse(localStorage.getItem(localFirst.STORAGE_KEY))
      expect(persisted.jobs.find((j) => j.id === 'job_draft_1').chatDraft).toBe(
        'Draft for bike one'
      )
      expect(persisted.jobs.find((j) => j.id === 'job_draft_2').chatDraft).toBe(
        'Draft for bike two'
      )

      // ...and survive reloading that payload into state.
      localFirst.applyPayloadToState(persisted)
      getConvBtn('job_draft_2').click()
      getConvBtn('job_draft_1').click()
      expect(getInput().value).toBe('Draft for bike one')

      // Sending only clears the active chat's draft.
      chatWrap.querySelector('[data-testid="btn-send-chat-page"]').click()
      expect(
        localFirst.getConversationDraft(localFirst.state.jobs.find((j) => j.id === 'job_draft_1'))
      ).toBe('')
      expect(
        localFirst.getConversationDraft(localFirst.state.jobs.find((j) => j.id === 'job_draft_2'))
      ).toBe('Draft for bike two')

      // Direct chats keep their own draft in the same local chat data.
      const { conversation: directConversation } = await localFirst.createDirectChat({
        title: 'Direct Draft Chat',
        shopName: 'Hackney Cycles'
      })
      localFirst.setConversationDraft(directConversation, 'Direct draft text')
      localFirst.saveState(true)
      const directPersisted = JSON.parse(localStorage.getItem(localFirst.STORAGE_KEY))
      expect(
        directPersisted.directChats.find((dc) => dc.id === directConversation.id).chatDraft
      ).toBe('Direct draft text')
      expect(
        localFirst.getChatConversations().find((c) => c.id === directConversation.id).draft
      ).toBe('Direct draft text')
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('restores job detail chat drafts and keeps them out of shared job payloads', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
    await localFirst.saveJob({
      id: 'job_ui_draft',
      name: 'Detail Draft Bike',
      status: 'ToDo',
      customer: { name: 'Casey Rider' }
    })
    const job = localFirst.state.jobs.find((j) => j.id === 'job_ui_draft')
    localFirst.setConversationDraft(job, 'Saved detail draft')

    const jobWrap = document.createElement('div')
    document.body.appendChild(jobWrap)
    const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_ui_draft' })
    try {
      const input = jobWrap.querySelector('#chat-msg-input')
      expect(input.value).toBe('Saved detail draft')

      input.value = 'Updated detail draft'
      input.dispatchEvent(new Event('input'))
      expect(
        localFirst.getConversationDraft(localFirst.state.jobs.find((j) => j.id === 'job_ui_draft'))
      ).toBe('Updated detail draft')

      // Unsent drafts must never be uploaded to the shared customer job.
      const sharedPayload = localFirst.getPerHabitPayload(
        localFirst.state.jobs.find((j) => j.id === 'job_ui_draft')
      )
      expect(sharedPayload.chatDraft).toBeUndefined()
      expect(JSON.stringify(sharedPayload)).not.toContain('Updated detail draft')
    } finally {
      cleanupJob()
      jobWrap.remove()
    }

    // Re-opening the job restores the saved draft.
    const reopenedWrap = document.createElement('div')
    document.body.appendChild(reopenedWrap)
    const cleanupReopened = renderJobView(reopenedWrap, {}, { id: 'job_ui_draft' })
    try {
      expect(reopenedWrap.querySelector('#chat-msg-input').value).toBe('Updated detail draft')
    } finally {
      cleanupReopened()
      reopenedWrap.remove()
    }
  })

  it('keeps chat bubbles green until cloud synchronization completes and clears pending once synced', async () => {
    const origSend = localFirst.SyncTargets.Firestore.sendSharedJobMessage
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Sync Test Bikes' })
    localFirst.saveJob({
      id: 'job_sync_bubble',
      name: 'Chain Replacement',
      status: 'ToDo',
      sharing: {
        enabled: true,
        docId: 'shared_sync_bubble',
        collection: 'shared_sync_bubble',
        password: 'pw_sync_bubble',
        enableChat: true
      }
    })
    const job = localFirst.state.jobs.find((j) => j.id === 'job_sync_bubble')

    try {
      // 1. Offline / queuedOffline keeps the bubble pending (green).
      let offlineSettled = null
      localFirst.SyncTargets.Firestore.sendSharedJobMessage = async () => ({
        queuedOffline: true,
        senderPublicKey: localFirst.CLIENT_ID
      })
      const offlinePost = localFirst.postConversationMessage(job, 'Offline message', {
        msgId: 'msg_offline_1',
        onCloudSendSettled: (res) => {
          offlineSettled = res
        }
      })
      expect(job.chat[offlinePost.msgId].pending).toBe(true)
      await new Promise((r) => setTimeout(r, 10))
      expect(offlineSettled).toMatchObject({ msgId: 'msg_offline_1', ok: true, synced: false })
      expect(job.chat.msg_offline_1.pending).toBe(true)
      expect(job.chat.msg_offline_1.synced).toBeUndefined()

      let merged = mergeChatMessages(job, [])
      let offlineBubbleHtml = renderChatMessageBubblesHtml(merged, {
        clientId: localFirst.CLIENT_ID
      })
      expect(offlineBubbleHtml).toContain('chat-msg-pending')
      expect(offlineBubbleHtml).toContain('data-pending="1"')

      // 2. When a verified remote snapshot arrives for that message, it turns orange (not pending).
      merged = mergeChatMessages(job, [
        {
          msgId: 'msg_offline_1',
          text: 'Offline message',
          senderName: 'Alex',
          senderPublicKey: localFirst.CLIENT_ID,
          timestamp: job.chat.msg_offline_1.timestamp,
          verified: true
        }
      ])
      expect(merged[0].pending).toBe(false)
      expect(merged[0].verified).toBe(true)
      offlineBubbleHtml = renderChatMessageBubblesHtml(merged, {
        clientId: localFirst.CLIENT_ID
      })
      expect(offlineBubbleHtml).not.toContain('chat-msg-pending')

      // 3. Direct failure keeps the bubble pending (green).
      let failSettled = null
      localFirst.SyncTargets.Firestore.sendSharedJobMessage = async () => {
        throw new Error('temporary failure')
      }
      localFirst.postConversationMessage(job, 'Failed message', {
        msgId: 'msg_fail_1',
        onCloudSendSettled: (res) => {
          failSettled = res
        }
      })
      await new Promise((r) => setTimeout(r, 10))
      expect(failSettled).toMatchObject({ msgId: 'msg_fail_1', ok: false, synced: false })
      expect(job.chat.msg_fail_1.pending).toBe(true)

      // 4. Successful cloud sync clears pending and marks synced (orange).
      let okSettled = null
      localFirst.SyncTargets.Firestore.sendSharedJobMessage = async () => ({
        senderPublicKey: localFirst.CLIENT_ID
      })
      localFirst.postConversationMessage(job, 'Synced message', {
        msgId: 'msg_ok_1',
        onCloudSendSettled: (res) => {
          okSettled = res
        }
      })
      expect(job.chat.msg_ok_1.pending).toBe(true)
      await new Promise((r) => setTimeout(r, 10))
      expect(okSettled).toMatchObject({ msgId: 'msg_ok_1', ok: true, synced: true })
      expect(job.chat.msg_ok_1.pending).toBeUndefined()
      expect(job.chat.msg_ok_1.synced).toBe(true)

      // 5. Local-only (non-shared) job messages are never stuck pending.
      localFirst.saveJob({ id: 'job_local_only', name: 'Local Check', status: 'ToDo' })
      const localJob = localFirst.state.jobs.find((j) => j.id === 'job_local_only')
      localFirst.postConversationMessage(localJob, 'Local note', { msgId: 'msg_local_1' })
      expect(localJob.chat.msg_local_1.pending).toBeUndefined()
    } finally {
      localFirst.SyncTargets.Firestore.sendSharedJobMessage = origSend
    }
  })

  it('prevents deleted direct chats from coming back via inbox replay or sharing docId', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Delete Test Cycles' })
    const docId = 'chat_deleted_inbox_doc'
    localFirst.state.directChats = [
      localFirst._serializeDirectChat({
        id: 'local_dc_alias',
        title: 'Deleted Enquiry',
        shopId: 'shop_del_1',
        shopName: 'Delete Test Cycles',
        sharing: {
          enabled: true,
          docId,
          collection: docId,
          password: 'pw_del_test',
          enableChat: true
        },
        chat: {}
      })
    ]

    expect(localFirst.deleteConversation('local_dc_alias')).toBe(true)
    expect(localFirst.state.directChats).toHaveLength(0)
    expect(localFirst.state.deletedDirectChatIds).toContain('local_dc_alias')
    expect(localFirst.state.deletedDirectChatIds).toContain(docId)

    const origAck = localFirst.SyncTargets.Firestore.acknowledgeShopBookingRequest
    localFirst.SyncTargets.Firestore.acknowledgeShopBookingRequest = async () => ({ ok: true })
    try {
      const res = await localFirst.SyncTargets.Firestore._processIncomingDirectChatRequest(
        'shop_del_1',
        'req_del_1',
        'writer_pk_1',
        {
          docId,
          password: 'pw_del_test',
          creatorName: 'Rider',
          shopName: 'Delete Test Cycles'
        }
      )
      expect(res.skipped).toBe(true)
      expect(res.reason).toBe('DIRECT_CHAT_DELETED')
      expect(localFirst.state.directChats).toHaveLength(0)
    } finally {
      localFirst.SyncTargets.Firestore.acknowledgeShopBookingRequest = origAck
    }
  })

  it('ignores local hasPendingWrites chat snapshots until cloud confirms write', async () => {
    const fs = localFirst.SyncTargets.Firestore
    const origInit = fs.init
    const origDb = fs.db
    const origRevoked = fs.isChatParticipantRevoked
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Cloud Ack Bikes' })
    const docId = 'shared_cloud_ack_1'
    const password = 'pw_cloud_ack_1'
    const msgId = 'msg_cloud_ack_1'
    localFirst.saveJob({
      id: 'job_cloud_ack_1',
      name: 'Brake Bleed',
      status: 'ToDo',
      sharing: {
        enabled: true,
        docId,
        collection: docId,
        password,
        enableChat: true
      }
    })
    const job = localFirst.state.jobs.find((j) => j.id === 'job_cloud_ack_1')
    const kp = await localFirst.CryptoKeys.getOrCreateUserKeyPair()
    const payloadObj = {
      text: 'Still sending',
      senderName: 'Alex',
      senderRole: 'shop',
      senderPublicKey: kp.publicKeyBase64,
      timestamp: Date.now()
    }
    const ciphertext = await localFirst.CryptoKeys.encryptChatMessage(payloadObj, password)
    const signature = await localFirst.CryptoKeys.signPayload(kp.privateKey, `${docId}:${msgId}:${ciphertext}`)
    job.chat = {
      [msgId]: {
        txt: payloadObj.text,
        senderName: 'Alex',
        senderRole: 'shop',
        senderPublicKey: kp.publicKeyBase64,
        writerPublicKey: kp.publicKeyBase64,
        timestamp: payloadObj.timestamp,
        pending: true
      }
    }

    let snapshotCb = null
    let listenOptions = null
    const mockDb = {
      collection: () => ({
        doc: () => ({
          onSnapshot: () => () => {},
          collection: () => ({
            onSnapshot: (cb, _err, opts) => {
              snapshotCb = cb
              listenOptions = opts
              return () => {}
            }
          })
        })
      })
    }

    fs.init = async () => mockDb
    fs.db = mockDb
    fs.isChatParticipantRevoked = async () => false

    let lastMsgs = null
    const unsub = fs.subscribeToSharedHabitMessages(docId, password, (msgs) => {
      lastMsgs = msgs
    })
    try {
      await new Promise((r) => setTimeout(r, 20))
      expect(typeof snapshotCb).toBe('function')
      expect(listenOptions).toEqual({ includeMetadataChanges: true })

      // Local latency-compensated write (not yet on cloud server)
      snapshotCb({
        metadata: { hasPendingWrites: true, fromCache: true },
        docs: [
          {
            id: msgId,
            metadata: { hasPendingWrites: true, fromCache: true },
            data: () => ({
              docId,
              msgId,
              ciphertext,
              writerPublicKey: kp.publicKeyBase64,
              signature,
              timestamp: payloadObj.timestamp
            })
          }
        ]
      })
      await new Promise((r) => setTimeout(r, 25))
      expect(lastMsgs).toEqual([])
      expect(job.chat[msgId].pending).toBe(true)
      expect(job.chat[msgId].synced).toBeUndefined()

      // Cloud server ACK arrives (hasPendingWrites becomes false)
      snapshotCb({
        metadata: { hasPendingWrites: false, fromCache: false },
        docs: [
          {
            id: msgId,
            metadata: { hasPendingWrites: false, fromCache: false },
            data: () => ({
              docId,
              msgId,
              ciphertext,
              writerPublicKey: kp.publicKeyBase64,
              signature,
              timestamp: payloadObj.timestamp
            })
          }
        ]
      })
      await new Promise((r) => setTimeout(r, 25))
      expect(lastMsgs).toHaveLength(1)
      expect(lastMsgs[0].msgId).toBe(msgId)
      expect(job.chat[msgId].pending).toBeUndefined()
      expect(job.chat[msgId].synced).toBe(true)
      expect(job.chat[msgId].verified).toBe(true)
    } finally {
      unsub()
      fs.init = origInit
      fs.db = origDb
      fs.isChatParticipantRevoked = origRevoked
    }
  })

  it('clears the ChatView composer and live draft on send even after state replacement', async () => {
    localFirst.setRole('shop', { displayName: 'Alice Owner', shopName: 'Hackney Cycles' })
    await localFirst.saveJob({
      id: 'job_clear_after_replace',
      name: 'Wheel True',
      status: 'ToDo',
      customer: { name: 'Sam Rider' },
      chat: {
        msg_init_replace: {
          txt: 'Initial message',
          senderName: 'Sam Rider',
          senderRole: 'customer',
          timestamp: 1000
        }
      }
    })

    const chatWrap = document.createElement('div')
    document.body.appendChild(chatWrap)
    const cleanupChat = renderChatView(chatWrap, {})
    try {
      const inp = chatWrap.querySelector('[data-testid="chat-page-msg-input"]')
      inp.value = 'Ready now'
      inp.dispatchEvent(new Event('input'))

      // Replace the in-memory job object (simulating a background sync payload apply)
      const cloned = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))
      localFirst.applyPayloadToState(cloned)

      // Send must clear both the input box and the live thread's draft
      chatWrap.querySelector('[data-testid="btn-send-chat-page"]').click()
      expect(chatWrap.querySelector('[data-testid="chat-page-msg-input"]').value).toBe('')
      const liveJob = localFirst.state.jobs.find((j) => j.id === 'job_clear_after_replace')
      expect(localFirst.getConversationDraft(liveJob)).toBe('')
    } finally {
      cleanupChat()
      chatWrap.remove()
    }
  })

  it('tombstones ended job conversations on removal so stale conversationEnded never resurrects during sync merge', () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Tombstone Bikes' })
    const futureEndedAt = Date.now() + 60_000
    localFirst.saveJob({
      id: 'job_ended_tombstone',
      name: 'Rear Wheel True',
      status: 'ToDo',
      chat: {
        [`${futureEndedAt - 5000}-m1`]: {
          txt: 'Wheel is ready',
          senderName: 'Alex',
          senderPublicKey: localFirst.CLIENT_ID,
          timestamp: futureEndedAt - 5000
        }
      },
      conversationEnded: {
        endedAt: futureEndedAt,
        endedByName: 'Casey',
        endedByRole: 'customer',
        endedByPublicKey: 'pk_casey'
      }
    })

    const remoteSnapshot = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    expect(localFirst.deleteConversation('job_ended_tombstone')).toBe(true)
    const jobAfter = localFirst.state.jobs.find((j) => j.id === 'job_ended_tombstone')
    expect(jobAfter.chatClearedAt).toBeGreaterThan(futureEndedAt)
    expect(jobAfter.conversationEnded).toBeUndefined()
    expect(localFirst.getChatConversations()).toHaveLength(0)

    const localSnapshot = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))
    const merged = mergeStatePayloads(localSnapshot, remoteSnapshot)
    const mergedJob = merged.jobs.find((j) => j.id === 'job_ended_tombstone')
    expect(mergedJob.chatClearedAt).toBeGreaterThan(futureEndedAt)
    expect(mergedJob.conversationEnded).toBeUndefined()
    expect(Object.keys(mergedJob.chat || {})).toHaveLength(0)

    localFirst.applyPayloadToState(merged)
    expect(localFirst.getChatConversations()).toHaveLength(0)
  })

  it('does not resurrect a cleared chatDraft from stale paired-device state or updateLog during merge', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Draft Merge Bikes' })
    await localFirst.saveJob({
      id: 'job_draft_merge',
      name: 'Bottom Bracket',
      status: 'ToDo',
      customer: { name: 'Sam Rider' },
      chat: {
        m1: {
          txt: 'Original message',
          senderName: 'Sam Rider',
          senderRole: 'customer',
          timestamp: 1000
        }
      }
    })
    const { conversation: dc } = await localFirst.createDirectChat({
      title: 'Direct Draft Merge',
      shopName: 'Draft Merge Bikes'
    })

    const job = localFirst.state.jobs.find((j) => j.id === 'job_draft_merge')
    localFirst.setConversationDraft(job, 'Stale job draft')
    localFirst.setConversationDraft(dc, 'Stale direct draft')
    // Record an edit while the draft is present so updateLog also holds a stale snapshot
    job.description = 'Checked BB shell'
    await localFirst.saveJob(job)
    localFirst.saveState(true)

    const staleRemoteSnapshot = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    // Sending clears the draft and bumps updatedAt on both threads
    localFirst.postConversationMessage(job, 'Sending job message', { msgId: 'm_job_send' })
    localFirst.postConversationMessage(dc, 'Sending direct message', { msgId: 'm_dc_send' })

    const freshLocalSnapshot = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))
    expect(freshLocalSnapshot.jobs.find((j) => j.id === 'job_draft_merge').chatDraft).toBeUndefined()
    expect(freshLocalSnapshot.directChats.find((d) => d.id === dc.id).chatDraft).toBeUndefined()

    const mergedLocalFirst = mergeStatePayloads(freshLocalSnapshot, staleRemoteSnapshot)
    expect(mergedLocalFirst.jobs.find((j) => j.id === 'job_draft_merge').chatDraft).toBeUndefined()
    expect(mergedLocalFirst.directChats.find((d) => d.id === dc.id).chatDraft).toBeUndefined()

    const mergedRemoteFirst = mergeStatePayloads(staleRemoteSnapshot, freshLocalSnapshot)
    expect(mergedRemoteFirst.jobs.find((j) => j.id === 'job_draft_merge').chatDraft).toBeUndefined()
    expect(mergedRemoteFirst.directChats.find((d) => d.id === dc.id).chatDraft).toBeUndefined()
  })

  it('clears chatDraft on the live thread when postConversationMessage receives a stale reference', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Live Ref Bikes' })
    await localFirst.saveJob({
      id: 'job_stale_ref',
      name: 'Chain Check',
      status: 'ToDo',
      customer: { name: 'Pat Rider' }
    })
    const liveJob = localFirst.state.jobs.find((j) => j.id === 'job_stale_ref')
    localFirst.setConversationDraft(liveJob, 'Draft on live job')
    const staleJobCopy = JSON.parse(JSON.stringify(liveJob))

    localFirst.postConversationMessage(staleJobCopy, 'Sent from stale copy', { msgId: 'm_stale_job' })
    expect(liveJob.chatDraft).toBeUndefined()
    expect(localFirst.state.jobs.find((j) => j.id === 'job_stale_ref').chatDraft).toBeUndefined()

    const { conversation: liveDc } = await localFirst.createDirectChat({
      title: 'Live Ref Direct',
      shopName: 'Live Ref Bikes'
    })
    localFirst.setConversationDraft(liveDc, 'Draft on live direct')
    const staleDcCopy = JSON.parse(JSON.stringify(liveDc))

    localFirst.postConversationMessage(staleDcCopy, 'Sent from stale direct copy', { msgId: 'm_stale_dc' })
    expect(liveDc.chatDraft).toBeUndefined()
    expect(localFirst.state.directChats.find((d) => d.id === liveDc.id).chatDraft).toBeUndefined()
  })

  it('shows days ago instead of time for chat messages from previous days', async () => {
    const now = new Date(2026, 11, 28, 15, 30, 0).getTime()
    const sameDayMorning = new Date(2026, 11, 28, 9, 5, 0).getTime()
    const yesterdayLate = new Date(2026, 11, 27, 23, 55, 0).getTime()
    const threeDaysAgo = new Date(2026, 11, 25, 10, 0, 0).getTime()

    expect(formatChatTimestamp(0, now)).toBe('')
    expect(formatChatTimestamp(sameDayMorning, now)).toBe(
      new Date(sameDayMorning).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    )
    expect(formatChatTimestamp(yesterdayLate, now)).toBe('1 day ago')
    expect(formatChatTimestamp(threeDaysAgo, now)).toBe('3 days ago')

    const twoDaysAgoTs = Date.now() - 2 * 86400000
    const bubbleHtml = renderChatMessageBubblesHtml([
      {
        msgId: 'm_old',
        text: 'Older message',
        senderName: 'Sam',
        senderRole: 'customer',
        timestamp: twoDaysAgoTs
      }
    ])
    expect(bubbleHtml).toContain('2 days ago')
  })

  it('writes localStorage only once per saveState and skips markdown preview for plain hyphenated text', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Perf Cycles' })
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem')
    try {
      setItemSpy.mockClear()
      localFirst.saveState(true)
      const stateKeyWrites = setItemSpy.mock.calls.filter(
        ([key]) => key === localFirst.STORAGE_KEY
      )
      expect(stateKeyWrites).toHaveLength(1)
    } finally {
      setItemSpy.mockRestore()
    }

    await localFirst.saveJob({
      id: 'job_hyphen_preview',
      name: 'Hybrid Commuter',
      status: 'ToDo',
      customer: { name: 'Jo Rider' }
    })
    const jobWrap = document.createElement('div')
    document.body.appendChild(jobWrap)
    const cleanupJob = renderJobView(jobWrap, {}, { id: 'job_hyphen_preview' })
    try {
      const inp = jobWrap.querySelector('#chat-msg-input')
      const preview = jobWrap.querySelector('[data-testid="chat-markdown-preview"]')
      inp.value = '26-inch e-bike drop-off ready at 4-5pm'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(true)

      inp.value = '- 26-inch e-bike ready'
      inp.dispatchEvent(new Event('input'))
      expect(preview.hidden).toBe(false)
      expect(jobWrap.querySelector('[data-testid="chat-markdown-preview-body"]').innerHTML).toContain(
        '<li>26-inch e-bike ready</li>'
      )
    } finally {
      cleanupJob()
      jobWrap.remove()
    }
  })

  it('defers background renders while actively typing in a focused input and flushes on focusout', async () => {
    const host = document.createElement('div')
    const input = document.createElement('input')
    input.type = 'text'
    host.appendChild(input)
    document.body.appendChild(host)

    let renders = 0
    const guard = createBackgroundRenderGuard(host, () => {
      renders += 1
    })

    vi.useFakeTimers()
    try {
      input.focus()
      input.value = 'typing'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      expect(guard.schedule()).toBe(false)
      expect(renders).toBe(0)

      input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
      vi.advanceTimersByTime(10)
      expect(renders).toBe(1)

      // Also flushes after typing idle timeout if input stays focused
      input.dispatchEvent(new Event('input', { bubbles: true }))
      expect(guard.schedule()).toBe(false)
      expect(renders).toBe(1)
      vi.advanceTimersByTime(850)
      expect(renders).toBe(2)
    } finally {
      guard.destroy()
      vi.useRealTimers()
      host.remove()
    }
  })

  it('clears long-press state without scanning the wrapper and opens via contextmenu or hold', () => {
    const host = document.createElement('div')
    const row = document.createElement('div')
    host.appendChild(row)
    document.body.appendChild(host)

    const qsaSpy = vi.spyOn(host, 'querySelectorAll')
    const menu = createLongPressContextMenu(host)
    menu.bindRow(row, {
      key: 'row_1',
      getMenuConfig: () => ({
        title: 'Row 1',
        menuTestId: 'test-ctx-menu',
        deleteTestId: 'test-ctx-del',
        onDelete: () => {}
      })
    })

    vi.useFakeTimers()
    try {
      row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 20, clientY: 20 }))
      expect(row.classList.contains('is-pressing')).toBe(true)
      row.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
      expect(row.classList.contains('is-pressing')).toBe(false)
      expect(qsaSpy).not.toHaveBeenCalled()

      row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 20, clientY: 20 }))
      vi.advanceTimersByTime(520)
      expect(host.querySelector('[data-testid="test-ctx-menu"]')).not.toBeNull()
      expect(menu.shouldSuppressClick()).toBe(true)
      menu.close()
      expect(host.querySelector('[data-testid="test-ctx-menu"]')).toBeNull()

      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 30, clientY: 40 }))
      expect(host.querySelector('[data-testid="test-ctx-menu"]')).not.toBeNull()
      menu.close()
    } finally {
      qsaSpy.mockRestore()
      vi.useRealTimers()
      host.remove()
    }
  })
})
