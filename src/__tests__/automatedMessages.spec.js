// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { setLocale } from '../i18n/index.js'
import { formatJobLogNote } from '../i18n/automatedMessages.js'
import { renderNotificationsView } from '../views/NotificationsView.js'
import { renderConversationEndedBannerHtml } from '../views/chat/chatHelpers.js'
import { CHAT_QUICK_TEMPLATES, getSeasonalBikeCareTip } from '../views/jobs/RoleExtrasPanel.js'

describe('Automated messages i18n (English backend, localized UI)', () => {
  beforeEach(async () => {
    resetTestEnv()
    await setLocale('en', { persist: false, notify: false })
  })

  afterEach(async () => {
    await setLocale('en', { persist: false, notify: false })
  })

  it('formats stored English job log notes in the active locale while preserving free text', async () => {
    const compound =
      'Status → Ready • [Accepted] Confirmed drop-off time: 10:30 (Auto-accepted) • [Rejected] Frame cracked • [filed] Automatically archived after 90 days in Collected'
    expect(formatJobLogNote(compound)).toBe(compound)

    await setLocale('pl', { persist: false, notify: false })
    const pl = formatJobLogNote(compound)
    expect(pl).toContain('Status → Gotowe')
    expect(pl).toContain('[Zaakceptowano] Potwierdzony czas dostarczenia: 10:30 (Zaakceptowano automatycznie)')
    expect(pl).toContain('[Odrzucono] Frame cracked')
    expect(pl).toContain('[Zarchiwizowane] Automatycznie zarchiwizowane po 90 dniach od odbioru')
    expect(formatJobLogNote('', 3)).toBe('Zapisano (3)')
    expect(formatJobLogNote('[Signed Off] Signed off by Alex (Spokes): Test ridden')).toBe(
      '[Zatwierdzono] Zatwierdzone przez Alex (Spokes): Test ridden'
    )
    expect(formatJobLogNote('[Instant Booking] Booking confirmed automatically')).toBe(
      '[Rezerwacja natychmiastowa] Rezerwacja potwierdzona automatycznie'
    )
  })

  it('keeps English backend fields in getRelevantNotifications while rendering Polish in NotificationsView', async () => {
    localFirst.setRole('customer', { displayName: 'Jamie' })
    await localFirst.saveJob({
      id: 'job_auto_notif',
      name: 'Trek FX',
      status: 'Booked',
      shopName: 'Spokes',
      booking: {
        status: 'accepted',
        selfBooked: false,
        shopName: 'Spokes',
        customerDropOffTime: '09:00',
        shopConfirmedTime: '10:00',
        decidedAt: Date.now()
      }
    })

    await setLocale('pl', { persist: false, notify: false })

    const items = localFirst.getRelevantNotifications()
    const item = items.find((n) => n.jobId === 'job_auto_notif')
    expect(item).toBeTruthy()
    expect(item.title).toBe('Booking Accepted: Trek FX')
    expect(item.message).toContain('Booking Accepted by Spokes for Trek FX!')
    expect(item.titleKey).toBe('auto.notif.inbox_title_generic')
    expect(item.messageKey).toBe('auto.notif.inbox_accepted_msg')

    const wrap = document.createElement('div')
    document.body.appendChild(wrap)
    const cleanup = renderNotificationsView(wrap, {})
    try {
      const text = wrap.textContent || ''
      expect(text).toContain('Rezerwacja zaakceptowana: Trek FX')
      expect(text).toContain('Potwierdzony czas dostarczenia: 10:00.')
      expect(text).toContain('Zobacz zlecenie')
    } finally {
      cleanup()
      wrap.remove()
    }
  })

  it('keeps English payload in notifyJobStatusChange while dispatching localized browser Notification text', async () => {
    localFirst.setRole('customer', { displayName: 'Jamie' })
    const sent = []
    class MockNotification {
      static permission = 'granted'
      constructor(title, opts) {
        sent.push({ title, ...opts })
      }
    }
    const origGetter = localFirst._getNotificationConstructor
    localFirst._getNotificationConstructor = () => MockNotification
    try {
      await setLocale('pl', { persist: false, notify: false })
      await localFirst.NotificationService.notifyJobStatusChange({
        jobId: 'job_push_pl',
        jobName: 'Giant Escape',
        prevStatus: 'ToDo',
        nextStatus: 'Ready',
        writerPublicKey: 'pk_other_shop',
        job: { id: 'job_push_pl', name: 'Giant Escape', shopName: 'Spokes' }
      })
      expect(sent).toHaveLength(1)
      expect(sent[0].title).toBe('Rower gotowy: Giant Escape')
      expect(sent[0].body).toBe('Giant Escape jest gotowy do odbioru w Spokes!')

      const history = localFirst.NotificationService.history
      expect(history[0].title).toBe('Bike Ready: Giant Escape')
      expect(history[0].text).toBe('Giant Escape is Ready for collection at Spokes!')
    } finally {
      localFirst._getNotificationConstructor = origGetter
      vi.restoreAllMocks()
    }
  })

  it('translates conversation-ended notices, seasonal tips, and quick template metadata', async () => {
    expect(renderConversationEndedBannerHtml({ endedByName: 'Alice' }, { includeRemoveBtn: true }))
      .toContain('ended this conversation.')

    await setLocale('pl', { persist: false, notify: false })
    const banner = renderConversationEndedBannerHtml({ endedByName: 'Alice' }, { includeRemoveBtn: true })
    expect(banner).toContain('zakończył(a) tę rozmowę.')
    expect(banner).toContain('Usuń')

    expect(getSeasonalBikeCareTip('2026-12-15')).toContain('Porada zimowa:')
    expect(getSeasonalBikeCareTip('2026-06-15')).toContain('Porada na dobrą pogodę:')

    expect(CHAT_QUICK_TEMPLATES[0].label).toBe('Approve Chain + Cassette quote')
    expect(CHAT_QUICK_TEMPLATES[0].labelKey).toBe('auto.tpl.quote_label')
    expect(CHAT_QUICK_TEMPLATES[0].textKey).toBe('auto.tpl.quote_text')
  })
})
