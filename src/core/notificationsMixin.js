import { STORAGE_KEYS, DEFAULT_NOTIFICATION_PREFS } from './constants.js'
import {
  isFreewheelSoundEnabled,
  setFreewheelSoundEnabled,
  primeFreewheelAudio,
  playFreewheelSound
} from './freewheelSound.js'
import { createInitialState } from './stateSchema.js'
import { formatAutomatedText } from '../i18n/automatedMessages.js'
import { t } from '../i18n/index.js'

export class NotificationsMethods {
  _setupNotificationService() {
    const core = this
    const customAdapters = new Map()
    const history = []

    const defaultInAppAdapter = {
      name: 'in_app',
      enabled: true,
      send(notification) {
        if (notification && notification.type === 'job_chat_message') {
          playFreewheelSound()
        }
        core.emitChange('job_message_notification', { notification })
        return Promise.resolve({ adapter: 'in_app', delivered: true, id: notification.id })
      }
    }

    primeFreewheelAudio()

    const defaultBrowserAdapter = {
      name: 'browser_notification',
      enabled: true,
      send(notification) {
        const prefKey =
          notification.prefKey ||
          (notification.type === 'job_chat_message'
            ? 'messages'
            : notification.status === 'Ready'
              ? 'ready'
              : notification.status === 'AwaitingCustomer'
                ? 'awaitingCustomer'
                : notification.type === 'booking_decision'
                  ? 'bookingUpdates'
                  : '')
        const prefs = core.getNotificationPreferences()
        if (prefKey && prefs[prefKey] === false) {
          return Promise.resolve({
            adapter: 'browser_notification',
            delivered: false,
            reason: 'disabled_by_preference'
          })
        }
        const NotificationCtor = core._getNotificationConstructor()
        if (NotificationCtor && NotificationCtor.permission === 'granted') {
          try {
            const bodyText =
              notification.type === 'job_chat_message'
                ? t(
                    'auto.notif.new_message_body',
                    {
                      senderName: notification.senderName || t('auto.chat.default_participant'),
                      text: notification.text || ''
                    },
                    `${notification.senderName || 'Participant'}: ${notification.text || ''}`
                  )
                : formatAutomatedText(
                    notification.textKey,
                    notification.textVars,
                    notification.text || notification.body || ''
                  )
            const titleText = formatAutomatedText(
              notification.titleKey,
              notification.titleVars,
              notification.title || t('auto.notif.update_title')
            )
            new NotificationCtor(titleText, {
              body: bodyText,
              tag:
                notification.tag ||
                `bikefix_${notification.type || 'msg'}_${notification.docId || notification.jobId}_${notification.msgId || notification.status || '1'}`
            })
            return Promise.resolve({
              adapter: 'browser_notification',
              delivered: true,
              id: notification.id
            })
          } catch (e) {
            return Promise.resolve({
              adapter: 'browser_notification',
              delivered: false,
              reason: e.message
            })
          }
        }
        return Promise.resolve({
          adapter: 'browser_notification',
          delivered: false,
          reason: 'permission_not_granted'
        })
      }
    }

    const findTargetJob = (job, jobId, docId) => {
      if (job) return job
      if (typeof core.findThreadAcrossDomains === 'function') {
        const hit = core.findThreadAcrossDomains(jobId || docId)
        if (hit && hit.kind === 'job') return hit.thread
      }
      return (
        (core.state?.jobs || []).find(
          (h) =>
            h.id === jobId ||
            (docId &&
              h.sharing &&
              (h.sharing.docId === docId || h.sharing.collection === docId))
        ) || null
      )
    }

    const markEventIdSeen = (targetJob, field, eventId, maxSize = 100) => {
      if (!eventId) return false
      if (targetJob) {
        if (!Array.isArray(targetJob[field])) {
          targetJob[field] = []
        }
        if (targetJob[field].includes(eventId)) return true
        targetJob[field].push(eventId)
        if (targetJob[field].length > maxSize) {
          targetJob[field].shift()
        }
        return false
      }
      return false
    }

    const recordAndDispatch = (notification, { includeInAppAdapter = true } = {}) => {
      history.unshift(notification)
      if (history.length > 100) history.pop()
      const adapters = [
        ...(includeInAppAdapter ? [defaultInAppAdapter] : []),
        defaultBrowserAdapter,
        ...Array.from(customAdapters.values())
      ].filter((a) => a && a.enabled !== false)

      return Promise.all(
        adapters.map((adapter) =>
          Promise.resolve()
            .then(() => adapter.send(notification))
            .catch((err) => ({
              adapter: adapter.name,
              delivered: false,
              error: err?.message || String(err)
            }))
        )
      ).then((deliveries) => ({
        skipped: false,
        notification,
        deliveries
      }))
    }

    this.NotificationService = {
      history,

      isSoundEnabled() {
        return isFreewheelSoundEnabled()
      },

      setSoundEnabled(enabled) {
        return setFreewheelSoundEnabled(enabled)
      },

      playIncomingSound(options = {}) {
        return playFreewheelSound(options)
      },

      registerAdapter(name, handlerOrAdapter) {
        if (!name || !handlerOrAdapter) return
        const adapterObj =
          typeof handlerOrAdapter === 'function'
            ? { name, enabled: true, send: handlerOrAdapter }
            : {
                name,
                enabled: handlerOrAdapter.enabled !== false,
                send:
                  typeof handlerOrAdapter.send === 'function'
                    ? handlerOrAdapter.send.bind(handlerOrAdapter)
                    : () => Promise.resolve({ adapter: name, delivered: false })
              }
        customAdapters.set(name, adapterObj)
        return adapterObj
      },

      unregisterAdapter(name) {
        customAdapters.delete(name)
      },

      getAdapters() {
        return [defaultInAppAdapter, defaultBrowserAdapter, ...Array.from(customAdapters.values())]
      },

      getNotifications(filter = {}) {
        return history.filter((item) => {
          if (filter.unreadOnly && item.read) return false
          if (filter.jobId && item.jobId !== filter.jobId && item.docId !== filter.jobId) {
            return false
          }
          if (filter.docId && item.docId !== filter.docId) return false
          return true
        })
      },

      markAsRead(notificationIdOrJobId) {
        let updated = 0
        history.forEach((n) => {
          if (
            !notificationIdOrJobId ||
            n.id === notificationIdOrJobId ||
            n.msgId === notificationIdOrJobId ||
            n.jobId === notificationIdOrJobId ||
            n.docId === notificationIdOrJobId
          ) {
            if (!n.read) {
              n.read = true
              updated++
            }
          }
        })
        if (updated > 0) {
          core.emitChange('notifications_updated', { history: [...history] })
        }
        return updated
      },

      clearNotifications() {
        history.length = 0
        core.emitChange('notifications_updated', { history: [] })
      },

      buildJobRecipients(job, excludePublicKey = '') {
        if (!job) return []
        const recipients = []
        const seenKeys = new Set()

        const custPhone =
          job.phone || (job.customer && job.customer.phone) || (job.forCustomer && job.forCustomer.phone) || ''
        const custEmail =
          job.email || (job.customer && job.customer.email) || (job.forCustomer && job.forCustomer.email) || ''
        const custName =
          (job.customer && job.customer.name) ||
          (job.forCustomer && job.forCustomer.name) ||
          'Customer'

        if (custPhone || custEmail || custName) {
          recipients.push({
            role: 'customer',
            name: custName,
            phone: custPhone,
            email: custEmail,
            channels: [
              ...(custPhone ? ['mms', 'sms'] : []),
              ...(custEmail ? ['email'] : []),
              'in_app'
            ]
          })
        }

        const allowedKeys = Array.isArray(job.sharing?.allowedPublicKeys)
          ? job.sharing.allowedPublicKeys
          : []
        const ownerKey = job.sharing?.ownerPublicKey || ''
        const allKeys = Array.from(new Set([...allowedKeys, ...(ownerKey ? [ownerKey] : [])]))

        allKeys.forEach((pk) => {
          if (!pk || pk === excludePublicKey || seenKeys.has(pk)) return
          seenKeys.add(pk)
          const isLocalDevice = pk === core.CLIENT_ID
          recipients.push({
            publicKey: pk,
            role: pk === ownerKey ? 'shop' : 'participant',
            name:
              isLocalDevice && core.state?.profile?.displayName
                ? core.state.profile.displayName
                : pk === ownerKey
                  ? job.shopName || 'Bike Shop'
                  : `Participant (${pk.slice(0, 8)})`,
            phone: isLocalDevice ? core.state?.profile?.phone || '' : '',
            email: isLocalDevice ? core.state?.profile?.email || '' : '',
            channels: ['in_app', 'mms', 'sms', 'push']
          })
        })

        return recipients
      },

      notifyJobParticipants(eventPayload = {}) {
        const {
          type = 'job_chat_message',
          job = null,
          jobId = job?.id || '',
          docId = job?.sharing?.docId || job?.sharing?.collection || '',
          msgId = '',
          writerPublicKey = '',
          senderName = 'Participant',
          senderRole = '',
          text = '',
          mediaUrl = null,
          timestamp = Date.now(),
          persistSeenEvent = true
        } = eventPayload

        // Only notify when the message was posted by a DIFFERENT public key
        if (writerPublicKey && core.CLIENT_ID && writerPublicKey === core.CLIENT_ID) {
          return Promise.resolve({ skipped: true, reason: 'same_public_key' })
        }

        const targetJob = findTargetJob(job, jobId, docId)

        if (targetJob && msgId) {
          if (markEventIdSeen(targetJob, '_notifiedChatMessageIds', msgId, 100)) {
            return Promise.resolve({ skipped: true, reason: 'already_notified' })
          }
          if (persistSeenEvent && core.state?.jobs?.includes(targetJob)) {
            core.saveState(true)
          }
        } else if (msgId && history.some((h) => h.msgId === msgId && h.docId === docId)) {
          return Promise.resolve({ skipped: true, reason: 'already_notified' })
        }

        const jobName = targetJob?.name || eventPayload.jobName || 'Shared Bike Job'
        const recipients = this.buildJobRecipients(targetJob, writerPublicKey)
        const customerPhone =
          targetJob?.phone ||
          targetJob?.customer?.phone ||
          eventPayload.customerPhone ||
          ''
        const customerEmail =
          targetJob?.email ||
          targetJob?.customer?.email ||
          eventPayload.customerEmail ||
          ''

        const notification = {
          id: 'notif_' + (msgId || Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)),
          type,
          title: `New message on ${jobName}`,
          titleKey: 'auto.notif.new_message_title',
          titleVars: { jobName },
          jobId: targetJob?.id || jobId || docId,
          docId: docId || targetJob?.sharing?.docId || '',
          jobName,
          msgId,
          writerPublicKey,
          senderName,
          senderRole,
          text,
          mediaUrl,
          customerPhone,
          customerEmail,
          recipients,
          // Pre-built MMS / SMS payload for any future messaging transport adapter (Twilio, Vonage, WebPush, etc.)
          mmsPayload: {
            to: customerPhone,
            subject: `Bikefix Update: ${jobName}`,
            body: `[${jobName}] ${senderName}: ${text}`,
            mediaUrl: mediaUrl || null,
            jobId: targetJob?.id || jobId || docId,
            docId: docId || targetJob?.sharing?.docId || '',
            writerPublicKey
          },
          timestamp,
          read: false
        }

        return recordAndDispatch(notification, { includeInAppAdapter: true })
      },

      notifyJobStatusChange(eventPayload = {}) {
        const {
          job = null,
          jobId = job?.id || '',
          docId = job?.sharing?.docId || job?.sharing?.collection || '',
          prevStatus = '',
          nextStatus = '',
          booking = null,
          writerPublicKey = '',
          timestamp = Date.now()
        } = eventPayload

        if (writerPublicKey && core.CLIENT_ID && writerPublicKey === core.CLIENT_ID) {
          return Promise.resolve({ skipped: true, reason: 'same_public_key' })
        }

        const targetJob = findTargetJob(job, jobId, docId)
        const jobName = targetJob?.name || eventPayload.jobName || 'Your Bike'
        const shopName =
          targetJob?.booking?.shopName || targetJob?.shopName || booking?.shopName || 'Bike Shop'

        let prefKey = ''
        let notifType = 'job_status_change'
        let title = ''
        let titleKey = ''
        let titleVars = null
        let text = ''
        let textKey = ''
        let textVars = null
        let eventKey = ''

        if (
          booking &&
          (booking.status === 'accepted' ||
            booking.status === 'rejected' ||
            booking.status === 'cancelled')
        ) {
          prefKey = 'bookingUpdates'
          notifType = 'booking_decision'
          const isRescheduled =
            booking.status === 'accepted' && Number(booking.rescheduledAt || 0) > 0
          eventKey = `booking_${docId || jobId}_${booking.status}_${booking.rescheduledAt || booking.decidedAt || ''}`
          titleVars = { jobName }
          if (booking.status === 'cancelled') {
            const reason = booking.cancellationReason || booking.rejectionReason || 'See job details'
            titleKey = 'auto.notif.booking_cancelled_title'
            title = `Booking Cancelled: ${jobName}`
            textKey = 'auto.notif.booking_cancelled_text'
            textVars = { shopName, reason }
            text = `${shopName} cancelled your booking: ${reason}`
          } else if (booking.status === 'rejected') {
            const reason = booking.rejectionReason || 'See job details'
            titleKey = 'auto.notif.booking_rejected_title'
            title = `Booking Rejected: ${jobName}`
            textKey = 'auto.notif.booking_rejected_text'
            textVars = { shopName, reason }
            text = `${shopName} could not accept: ${reason}`
          } else if (isRescheduled) {
            titleKey = 'auto.notif.booking_rescheduled_title'
            title = `Booking Rescheduled: ${jobName}`
            textKey = booking.shopConfirmedTime
              ? 'auto.notif.booking_rescheduled_text_time'
              : 'auto.notif.booking_rescheduled_text'
            textVars = booking.shopConfirmedTime
              ? { shopName, time: booking.shopConfirmedTime }
              : { shopName }
            text = `${shopName} rescheduled your drop-off time${booking.shopConfirmedTime ? ` to ${booking.shopConfirmedTime}` : ''}.`
          } else {
            titleKey = 'auto.notif.booking_accepted_title'
            title = `Booking Accepted: ${jobName}`
            textKey = booking.shopConfirmedTime
              ? 'auto.notif.booking_accepted_text_time'
              : 'auto.notif.booking_accepted_text'
            textVars = booking.shopConfirmedTime
              ? { shopName, time: booking.shopConfirmedTime }
              : { shopName }
            text = `${shopName} accepted your booking${booking.shopConfirmedTime ? ` (${booking.shopConfirmedTime})` : ''}.`
          }
        } else if (nextStatus === 'Ready' && nextStatus !== prevStatus) {
          prefKey = 'ready'
          eventKey = `status_${docId || jobId}_Ready_${targetJob?.Ready || timestamp}`
          titleKey = 'auto.notif.ready_title'
          titleVars = { jobName }
          title = `Bike Ready: ${jobName}`
          if (targetJob?.readyMessage) {
            textKey = 'auto.notif.ready_text_custom'
            textVars = { jobName, readyMessage: targetJob.readyMessage }
            text = `${jobName} — ${targetJob.readyMessage}`
          } else {
            textKey = 'auto.notif.ready_text'
            textVars = { jobName, shopName }
            text = `${jobName} is Ready for collection at ${shopName}!`
          }
        } else if (nextStatus === 'AwaitingCustomer' && nextStatus !== prevStatus) {
          prefKey = 'awaitingCustomer'
          eventKey = `status_${docId || jobId}_AwaitingCustomer_${targetJob?.AwaitingCustomer || timestamp}`
          titleKey = 'auto.notif.awaiting_customer_title'
          titleVars = { jobName }
          title = `Reply Needed: ${jobName}`
          textKey = 'auto.notif.awaiting_customer_text'
          textVars = { shopName, jobName }
          text = `${shopName} updated ${jobName} to Awaiting Customer — please check your messages or quote.`
        } else {
          return Promise.resolve({ skipped: true, reason: 'status_not_subscribed' })
        }

        if (markEventIdSeen(targetJob, '_notifiedStatusEventIds', eventKey, 50)) {
          return Promise.resolve({ skipped: true, reason: 'already_notified' })
        }

        const notification = {
          id: 'notif_' + eventKey,
          type: notifType,
          prefKey,
          status: nextStatus,
          title,
          ...(titleKey ? { titleKey, titleVars } : {}),
          jobId: targetJob?.id || jobId || docId,
          docId: docId || targetJob?.sharing?.docId || '',
          jobName,
          senderName: shopName,
          text,
          ...(textKey ? { textKey, textVars } : {}),
          writerPublicKey,
          tag: `bikefix_${eventKey}`,
          timestamp,
          read: false
        }

        return recordAndDispatch(notification, { includeInAppAdapter: false }).then((res) => {
          core.emitChange('job_status_notification', { notification })
          return res
        })
      }
    }
  }

  _getNotificationConstructor() {
    if (typeof window !== 'undefined' && typeof window.Notification === 'function') {
      return window.Notification
    }
    if (typeof Notification === 'function') {
      return Notification
    }
    return null
  }

  getBrowserNotificationPermission() {
    const NotificationCtor = this._getNotificationConstructor()
    if (!NotificationCtor) return 'unsupported'
    return NotificationCtor.permission || 'default'
  }

  areBrowserNotificationsEnabled() {
    return this.getBrowserNotificationPermission() === 'granted'
  }

  async requestBrowserNotificationPermission() {
    const NotificationCtor = this._getNotificationConstructor()
    if (!NotificationCtor || typeof NotificationCtor.requestPermission !== 'function') {
      return this.getBrowserNotificationPermission()
    }
    try {
      const result = await NotificationCtor.requestPermission()
      const next = result || NotificationCtor.permission || 'default'
      this.emitChange('notification_permission', { permission: next })
      return next
    } catch {
      return this.getBrowserNotificationPermission()
    }
  }

  getNotificationPreferences() {
    const defaults = { ...DEFAULT_NOTIFICATION_PREFS }
    const statePrefs = this.state?.allPreferences?.notificationPrefs
    if (statePrefs && typeof statePrefs === 'object') {
      return {
        ready: statePrefs.ready !== false,
        awaitingCustomer: statePrefs.awaitingCustomer !== false,
        messages: statePrefs.messages !== false,
        bookingUpdates: statePrefs.bookingUpdates !== false
      }
    }
    if (typeof localStorage === 'undefined') return defaults
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.NOTIFICATION_PREFS)
      if (!raw) return defaults
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object') return defaults
      return {
        ready: parsed.ready !== false,
        awaitingCustomer: parsed.awaitingCustomer !== false,
        messages: parsed.messages !== false,
        bookingUpdates: parsed.bookingUpdates !== false
      }
    } catch {
      return defaults
    }
  }

  setNotificationPreferences(partial = {}) {
    const current = this.getNotificationPreferences()
    const next = {
      ready: partial.ready !== undefined ? Boolean(partial.ready) : current.ready,
      awaitingCustomer:
        partial.awaitingCustomer !== undefined
          ? Boolean(partial.awaitingCustomer)
          : current.awaitingCustomer,
      messages: partial.messages !== undefined ? Boolean(partial.messages) : current.messages,
      bookingUpdates:
        partial.bookingUpdates !== undefined
          ? Boolean(partial.bookingUpdates)
          : current.bookingUpdates
    }
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.NOTIFICATION_PREFS, JSON.stringify(next))
      } catch {
        // ignore storage errors
      }
    }
    if (!this.state) this.state = createInitialState()
    if (!this.state.allPreferences || typeof this.state.allPreferences !== 'object') {
      this.state.allPreferences = {
        sortOrder: 'manual',
        sortReverse: false,
        showStreak: false,
        showCount: true,
        showDuration: false,
        description: ''
      }
    }
    this.state.allPreferences.notificationPrefs = { ...next, updatedAt: Date.now() }
    this.state.updatedAt = Date.now()
    this.saveState()
  this.emitChange('notification_preferences', { preferences: next })
    return next
  }

  registerNotificationAdapter(name, handlerOrAdapter) {
    return this.NotificationService.registerAdapter(name, handlerOrAdapter)
  }

  unregisterNotificationAdapter(name) {
    return this.NotificationService.unregisterAdapter(name)
  }

  getDismissedNotifications() {
    if (typeof localStorage === 'undefined') return {}
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.DISMISSED_NOTIFICATIONS)
      if (!raw) return {}
      const parsed = JSON.parse(raw)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}
    } catch {
      return {}
    }
  }

  _saveDismissedNotifications(map) {
    if (typeof localStorage === 'undefined') return
    try {
      localStorage.setItem(STORAGE_KEYS.DISMISSED_NOTIFICATIONS, JSON.stringify(map || {}))
    } catch {
      // ignore storage errors
    }
  }

  isNotificationDismissed(notificationId) {
    if (!notificationId) return false
    const map = this.getDismissedNotifications()
    return Boolean(map[notificationId])
  }

  dismissNotification(notificationId) {
    if (!notificationId) return false
    const map = this.getDismissedNotifications()
    map[notificationId] = Date.now()
    this._saveDismissedNotifications(map)
    this.emitChange('notifications_updated', { dismissedId: notificationId })
    return true
  }

  restoreDismissedNotification(notificationId) {
    if (!notificationId) return false
    const map = this.getDismissedNotifications()
    if (!map[notificationId]) return false
    delete map[notificationId]
    this._saveDismissedNotifications(map)
    this.emitChange('notifications_updated', { restoredId: notificationId })
    return true
  }

  getBookingDecisionNotificationId(job) {
    if (!job || !job.booking) return ''
    const b = job.booking
    return `booking:${job.id}:${b.status}:${b.rescheduledAt || b.decidedAt || ''}`
  }

  getRelevantNotifications() {
    const role = this.getRole?.() || this.state?.role || ''
    const isCustomer = role === 'customer'
    const isShop = !isCustomer && Boolean(role)
    const dismissedMap = this.getDismissedNotifications()
    const items = []

    const pushItem = (item) => {
      const dismissedAt = dismissedMap[item.id] || null
      items.push({
        ...item,
        dismissed: Boolean(dismissedAt),
        dismissedAt
      })
    }

    if (isCustomer) {
      const visibleJobs =
        typeof this.getVisibleJobsForRole === 'function'
          ? this.getVisibleJobsForRole('customer')
          : this.state?.jobs || []
      visibleJobs.forEach((j) => {
        const b = j?.booking
        if (
          !j ||
          !b ||
          b.selfBooked ||
          (b.status !== 'accepted' && b.status !== 'rejected' && b.status !== 'cancelled')
        ) {
          return
        }
        const id = this.getBookingDecisionNotificationId(j)
        const shopLbl = b.shopName || j.shopName || 'Bike Shop'
        if (b.status === 'accepted') {
          const headingKey = b.rescheduledAt
            ? 'auto.notif.inbox_heading_rescheduled'
            : b.instantBooked
              ? 'auto.notif.inbox_heading_instant'
              : 'auto.notif.inbox_heading_accepted'
          const heading = b.rescheduledAt
            ? 'Booking Rescheduled'
            : b.instantBooked
              ? 'Booking Confirmed (Instant Booking)'
              : 'Booking Accepted'
          const confirmed = b.shopConfirmedTime
            ? ` Confirmed drop-off time: ${b.shopConfirmedTime}.`
            : ''
          const requested = b.customerDropOffTime
            ? ` (Requested: ${b.customerDropOffTime})`
            : ''
          pushItem({
            id,
            type: 'booking_decision',
            tone: 'success',
            jobId: j.id,
            bookingStatus: 'accepted',
            title: `${heading}: ${j.name}`,
            titleKey: 'auto.notif.inbox_title_generic',
            titleVars: { headingKey, jobName: j.name },
            message: `${heading} by ${shopLbl} for ${j.name}!${confirmed}${requested}`,
            messageKey: 'auto.notif.inbox_accepted_msg',
            messageVars: {
              headingKey,
              shopName: shopLbl,
              jobName: j.name,
              confirmedTime: b.shopConfirmedTime || '',
              requestedTime: b.customerDropOffTime || ''
            },
            href: `/job/${j.id}`,
            linkLabel: 'View Job',
            linkLabelKey: 'auto.notif.view_job'
          })
        } else if (b.status === 'cancelled') {
          const reason = b.cancellationReason || b.rejectionReason || 'No reason provided'
          pushItem({
            id,
            type: 'booking_decision',
            tone: 'error',
            jobId: j.id,
            bookingStatus: 'cancelled',
            title: `Booking Cancelled: ${j.name}`,
            titleKey: 'auto.notif.booking_cancelled_title',
            titleVars: { jobName: j.name },
            message: `Cancelled by ${shopLbl} for ${j.name}. Reason: ${reason}`,
            messageKey: 'auto.notif.inbox_cancelled_msg',
            messageVars: { shopName: shopLbl, jobName: j.name, reason },
            href: `/job/${j.id}`,
            linkLabel: 'View Job',
            linkLabelKey: 'auto.notif.view_job'
          })
        } else {
          const reason = b.rejectionReason || 'No reason provided'
          pushItem({
            id,
            type: 'booking_decision',
            tone: 'error',
            jobId: j.id,
            bookingStatus: 'rejected',
            title: `Booking Rejected: ${j.name}`,
            titleKey: 'auto.notif.booking_rejected_title',
            titleVars: { jobName: j.name },
            message: `Rejected by ${shopLbl} for ${j.name}. Reason: ${reason}`,
            messageKey: 'auto.notif.inbox_rejected_msg',
            messageVars: { shopName: shopLbl, jobName: j.name, reason },
            href: `/job/${j.id}`,
            linkLabel: 'View Job',
            linkLabelKey: 'auto.notif.view_job'
          })
        }
      })
    }

    if (isShop && typeof this.getMapListingReadiness === 'function') {
      const readiness = this.getMapListingReadiness()
      if (!readiness.listedOnMap) {
        const missing = []
        if (!readiness.hasLocation) missing.push('location')
        if (!readiness.hasOpeningHours) missing.push('opening hours')
        if (!readiness.hasPublicParts) missing.push('Customer Menu item')
        if (!readiness.publishedToCloud) missing.push('cloud sync')
        pushItem({
          id: 'map_listing_notice',
          type: 'map_listing',
          tone: 'info',
          title: 'Not on the public map',
          message: missing.length
            ? `Still needed: ${missing.join(', ')}.`
            : 'Add opening hours and a Customer Menu item, then sync it to the cloud.',
          href: '/profile',
          linkLabel: 'Open Profile'
        })
      }
    }

    if (!isCustomer) {
      const hasLocalData =
        (this.state?.jobs?.length || 0) + (this.state?.bikes?.length || 0) > 0
      const hasCloudSync = Boolean(
        this.SyncManager?.isTargetEnabled?.('firestore') &&
          this.SyncManager?.settings?.passphrase
      )
      const hasRecentBackup =
        typeof localStorage !== 'undefined' &&
        Boolean(localStorage.getItem(STORAGE_KEYS.LAST_BACKUP_AT))
      if (hasLocalData && !hasCloudSync && !hasRecentBackup) {
        pushItem({
          id: 'data_safety_banner',
          type: 'data_safety',
          tone: 'info',
          title: 'Data stays on this browser',
          message:
            'Enable Sync or export a backup to protect workshop records.',
          href: '/sync',
          linkLabel: 'Enable Sync'
        })
      }
    }

    return items
  }
}
