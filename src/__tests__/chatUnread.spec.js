// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { renderAppShellHtml } from '../app/appShellHtml.js'
import { mountAppChrome } from '../app/chrome.js'
import { renderChatView } from '../views/ChatView.js'

const incomingMessage = (txt, timestamp = Date.now()) => ({
  txt,
  senderName: 'Clara Bell',
  senderRole: 'customer',
  senderPublicKey: 'peer_public_key',
  writerPublicKey: 'peer_public_key',
  timestamp
})

describe('Chat unread badge', () => {
  beforeEach(() => {
    resetTestEnv()
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Hackney Cycles'
    })
  })

  it('counts unseen incoming messages, ignores own messages, and clears the count when read', async () => {
    const now = Date.now()
    await localFirst.saveJob({
      id: 'job_unread_1',
      name: 'Brompton M6L',
      status: 'ToDo',
      customer: { name: 'Clara Bell' },
      chat: {
        msg_peer_1: incomingMessage('Your hinge clamp is ready', now - 3000),
        msg_peer_2: incomingMessage('We also replaced the cable', now - 2000),
        msg_own_1: {
          txt: 'Thanks!',
          senderName: 'Alice Owner',
          senderRole: 'shop',
          senderPublicKey: localFirst.CLIENT_ID,
          writerPublicKey: localFirst.CLIENT_ID,
          timestamp: now - 1000
        }
      }
    })

    const job = localFirst.state.jobs.find((entry) => entry.id === 'job_unread_1')
    const { conversation: directChat } = await localFirst.createDirectChat({
      title: 'Direct Chat'
    })
    directChat.chat = {
      msg_direct_peer: incomingMessage('Direct message', now - 500)
    }
    localFirst.saveState(true)

    expect(localFirst.getUnreadChatCount()).toBe(3)

    // Reading the thread records the latest seen message and clears it from the badge.
    expect(localFirst.markConversationRead(job)).toBe(true)
    expect(localFirst.getUnreadChatCount()).toBe(1)
    expect(localFirst.markConversationRead(directChat)).toBe(true)
    expect(localFirst.getUnreadChatCount()).toBe(0)
    expect(localFirst.markConversationRead(job)).toBe(false)

    // A newer incoming message becomes unread again.
    job.chat.msg_peer_3 = incomingMessage('Ready for collection', now + 1000)
    expect(localFirst.getUnreadChatCount()).toBe(1)
  })

  it('renders the chat nav button like a category icon with an unread badge', async () => {
    const now = Date.now()
    await localFirst.saveJob({
      id: 'job_unread_nav',
      name: 'Canyon Roadlite',
      status: 'ToDo',
      customer: { name: 'Sam Hill' },
      chat: {
        msg_peer_nav: incomingMessage('New message', now - 1000)
      }
    })

    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)
    try {
      mountAppChrome(root, { _pageContextMenuItems: [] })

      const chatNav = root.querySelector('[data-testid="nav-chat-icon"]')
      expect(chatNav.classList.contains('status-nav-icon-link')).toBe(true)
      expect(chatNav.style.display).toBe('')

      const badge = root.querySelector('[data-testid="nav-chat-unread-badge"]')
      expect(badge).not.toBeNull()
      expect(badge.classList.contains('status-nav-badge')).toBe(true)
      expect(badge.hidden).toBe(false)
      expect(badge.textContent).toBe('1')
      expect(chatNav.getAttribute('aria-label')).toContain('1 unread message')
      expect(chatNav.title).toBe('1 unread message')

      localFirst.markConversationRead(
        localFirst.state.jobs.find((entry) => entry.id === 'job_unread_nav')
      )
      expect(badge.hidden).toBe(true)
      expect(chatNav.getAttribute('aria-label')).toBe('Open Chat')
    } finally {
      root.remove()
    }
  })

  it('highlights conversations with unread messages in the ChatView list', async () => {
    const now = Date.now()
    await localFirst.saveJob({
      id: 'job_hi_unread',
      name: 'Brompton M6L',
      status: 'ToDo',
      customer: { name: 'Clara Bell' },
      chat: {
        msg_peer: incomingMessage('Your hinge clamp is ready', now - 1000)
      }
    })
    await localFirst.saveJob({
      id: 'job_hi_read',
      name: 'Canyon Roadlite',
      status: 'Booked',
      customer: { name: 'Sam Hill' },
      chat: {
        msg_own: {
          txt: 'Thanks!',
          senderName: 'Alice Owner',
          senderRole: 'shop',
          senderPublicKey: localFirst.CLIENT_ID,
          writerPublicKey: localFirst.CLIENT_ID,
          timestamp: now - 500
        }
      }
    })

    const wrap = document.createElement('div')
    document.body.appendChild(wrap)
    const cleanup = renderChatView(wrap, {}, { id: 'job_hi_read' })
    try {
      const unreadItem = wrap.querySelector('[data-conv-id="job_hi_unread"]')
      expect(unreadItem).not.toBeNull()
      expect(unreadItem.classList.contains('is-unread')).toBe(true)
      const badge = unreadItem.querySelector('[data-testid="chat-conv-unread-badge"]')
      expect(badge).not.toBeNull()
      expect(badge.textContent).toBe('1')
      expect(unreadItem.getAttribute('aria-label')).toContain('1 unread messages')

      const readItem = wrap.querySelector('[data-conv-id="job_hi_read"]')
      expect(readItem.classList.contains('is-unread')).toBe(false)

      // Opening the unread thread marks it read and clears the highlight.
      unreadItem.click()
      const unreadItemAgain = wrap.querySelector('[data-conv-id="job_hi_unread"]')
      expect(unreadItemAgain.classList.contains('is-unread')).toBe(false)
      expect(unreadItemAgain.querySelector('[data-testid="chat-conv-unread-badge"]')).toBeNull()
      expect(localFirst.getConversationReadAt(localFirst.state.jobs.find((j) => j.id === 'job_hi_unread'))).toBeGreaterThan(0)
    } finally {
      cleanup()
      wrap.remove()
    }
  })

  it('marks the conversation currently open in ChatView as read', async () => {
    const now = Date.now()
    await localFirst.saveJob({
      id: 'job_unread_chat_view',
      name: 'Surly Disc Trucker',
      status: 'ToDo',
      customer: { name: 'Morgan Rider' },
      chat: {
        msg_peer_view: incomingMessage('Can you check the brakes?', now - 1000)
      }
    })
    expect(localFirst.getUnreadChatCount()).toBe(1)

    const wrap = document.createElement('div')
    document.body.appendChild(wrap)
    const cleanup = renderChatView(wrap, {})
    try {
      expect(wrap.querySelector('.chat-conv-title').textContent).toBe(
        'Surly Disc Trucker'
      )
      expect(wrap.textContent).toContain('Can you check the brakes?')
      expect(localFirst.getUnreadChatCount()).toBe(0)
    } finally {
      cleanup()
      wrap.remove()
    }
  })

  it('memoizes unread chat scans in syncChrome across route changes until state or readAt changes', async () => {
    const now = Date.now()
    await localFirst.saveJob({
      id: 'job_unread_memo',
      name: 'Memo Bike',
      status: 'ToDo',
      chat: {
        msg_1: incomingMessage('Hello there', now - 1000)
      }
    })
    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)
    const unreadSpy = vi.spyOn(localFirst, 'getUnreadChatCount')
    try {
      mountAppChrome(root, { _pageContextMenuItems: [] })
      expect(unreadSpy).toHaveBeenCalledTimes(1)

      // Route change with unchanged state/readAt must reuse cached unread count
      window.dispatchEvent(new CustomEvent('bikefix-route-change'))
      window.dispatchEvent(new CustomEvent('bikefix-route-change'))
      expect(unreadSpy).toHaveBeenCalledTimes(1)

      // Marking conversation read invalidates cache and updates badge immediately
      localFirst.markConversationRead(localFirst.state.jobs.find((j) => j.id === 'job_unread_memo'))
      expect(unreadSpy).toHaveBeenCalledTimes(2)
      expect(root.querySelector('[data-testid="nav-chat-unread-badge"]').hidden).toBe(true)
    } finally {
      unreadSpy.mockRestore()
      root.remove()
    }
  })
})
