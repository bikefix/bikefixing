import localFirst from '../localFirst.js'
import { escapeAttr, escapeHtml, navigateApp, preserveEmulatorQuery } from './viewUtils.js'

const NOTIFICATION_PREF_ROWS = [
  {
    id: 'pref-notif-ready',
    testId: 'pref-notif-ready',
    key: 'ready',
    title: 'Bike Ready (<code>Ready</code>)',
    description: 'Alert me right away when my bike is finished and ready for pickup.'
  },
  {
    id: 'pref-notif-awaiting-customer',
    testId: 'pref-notif-awaiting-customer',
    key: 'awaitingCustomer',
    title: 'Awaiting Cyclist (<code>AwaitingCustomer</code>)',
    description:
      'Alert me when the workshop needs my reply or approval on extra parts/quotes.'
  },
  {
    id: 'pref-notif-messages',
    testId: 'pref-notif-messages',
    key: 'messages',
    title: 'Messages (<code>Job Chat</code>)',
    description: 'Alert me when reception or the mechanic sends me a new message.'
  },
  {
    id: 'pref-notif-booking-updates',
    testId: 'pref-notif-booking-updates',
    key: 'bookingUpdates',
    title: 'Booking Confirmation &amp; Sign-Off Updates',
    description:
      'Alert me when the bike shop accepts my booking, confirms a drop-off time, or signs off the repair.'
  },
  {
    id: 'pref-notif-sound',
    testId: 'pref-notif-sound',
    key: 'sound',
    title: 'Bicycle Freewheel Sound',
    description: 'Play a subtle bicycle freehub click sound when incoming messages arrive.'
  }
]

export function renderNotificationsView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'notifications-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  const query =
    app?.route?.query ||
    (typeof window !== 'undefined' && window.location
      ? Object.fromEntries(new URLSearchParams(window.location.search || ''))
      : {})
  const focusJobId = String(query.job || '').trim()
  const focusJob = focusJobId
    ? (localFirst.state?.jobs || []).find((j) => j && j.id === focusJobId)
    : null

  let feedbackMsg = focusJob
    ? `Saved "${focusJob.name}"! Choose which alerts you would like to receive below.`
    : ''
  let feedbackType = focusJob ? 'success' : 'info'

  function render() {
    const permission = localFirst.getBrowserNotificationPermission()
    const prefs = {
      ...localFirst.getNotificationPreferences(),
      sound: localFirst.NotificationService?.isSoundEnabled?.() !== false
    }
    const relevantNotifications = localFirst.getRelevantNotifications?.() || []
    const backHref = preserveEmulatorQuery(
      focusJob ? `/jobs/${encodeURIComponent(focusJob.id)}` : '/jobs'
    )

    const statusConfig = {
      granted: {
        title: 'Browser notifications are ON',
        tone: 'is-enabled',
        icon: '&#9989;',
        hint: 'You will receive browser alerts according to your choices below.'
      },
      denied: {
        title: 'Browser notifications are blocked',
        tone: 'is-blocked',
        icon: '&#9888;&#65039;',
        hint: 'Notifications are blocked by your browser site settings. Click the lock/site icon next to the address bar to allow notifications.'
      },
      unsupported: {
        title: 'Browser notifications unavailable',
        tone: 'is-default',
        icon: '&#128276;',
        hint: 'This browser environment does not support desktop/mobile Web Notifications. In-app alerts and freewheel sound remain active.'
      },
      default: {
        title: 'Browser notifications are OFF',
        tone: 'is-default',
        icon: '&#128276;',
        hint: 'Turn on browser notifications to get instant alerts when your bike is ready or the shop messages you.'
      }
    }[permission] || {
      title: 'Browser notifications are OFF',
      tone: 'is-default',
      icon: '&#128276;',
      hint: 'Turn on browser notifications to get instant alerts when your bike is ready or the shop messages you.'
    }

    wrapper.innerHTML = `
      <div class="card edit-card notifications-card" data-testid="notifications-view">
        <div class="card-title job-card-header">
          <div>
            <h2>&#128276; Notification Preferences</h2>
            <p class="panel-hint" style="margin: 4px 0 0;">
              Choose when Bikefix alerts you in your browser while your bike is with the shop.
            </p>
          </div>
          ${
            focusJob
              ? `<div class="role-toggle-row"><a href="${backHref}" class="btn btn-primary btn-sm" data-testid="btn-notifications-open-job">Open Ticket &rarr;</a></div>`
              : ''
          }
        </div>

        <div class="card-text">
          ${
            feedbackMsg
              ? `<div class="status-banner status-banner-${feedbackType}" data-testid="notifications-feedback-banner" style="margin-bottom: 14px;">
                  <span>${escapeHtml(feedbackMsg)}</span>
                </div>`
              : ''
          }

          <div class="notification-permission-box ${statusConfig.tone}" data-testid="browser-notification-status" data-permission="${escapeHtml(permission)}">
            <div>
              <strong>${statusConfig.icon} ${escapeHtml(statusConfig.title)}</strong>
              <div class="panel-hint" style="margin: 4px 0 0;">${escapeHtml(statusConfig.hint)}</div>
            </div>
            <div class="role-toggle-row">
              ${
                permission === 'default' || permission === 'denied'
                  ? `<button
                      type="button"
                      id="btn-enable-browser-notifications"
                      data-testid="btn-enable-browser-notifications"
                      class="btn btn-primary btn-sm"
                    >
                      &#128276; Enable Browser Notifications
                    </button>`
                  : ''
              }
              ${
                permission === 'granted'
                  ? `<button
                      type="button"
                      id="btn-send-test-notification"
                      data-testid="btn-send-test-notification"
                      class="btn btn-secondary btn-sm"
                    >
                      Send Test Alert
                    </button>`
                  : ''
              }
            </div>
          </div>

          ${
            relevantNotifications.length > 0
              ? `<section class="notifications-inbox" data-testid="notifications-inbox" aria-label="Current Notifications">
                  <div class="notifications-inbox-header">
                    <h3>Current Alerts</h3>
                    <span class="panel-hint" style="margin: 0;">Dismissed alerts stay hidden from your dashboard until they are no longer relevant.</span>
                  </div>
                  <div class="notifications-inbox-list">
                    ${relevantNotifications
                      .map((item) => {
                        const toneClass = `status-banner-${escapeAttr(item.tone || 'info')}`
                        const href = item.href ? preserveEmulatorQuery(item.href) : ''
                        return `
                          <div
                            class="status-banner ${toneClass} notifications-inbox-item${item.dismissed ? ' is-dismissed' : ''}"
                            data-testid="notification-inbox-item"
                            data-notification-id="${escapeAttr(item.id)}"
                            data-notification-type="${escapeAttr(item.type)}"
                            data-dismissed="${item.dismissed ? 'true' : 'false'}"
                          >
                            <div class="notifications-inbox-body">
                              <div class="notifications-inbox-title">
                                <strong>${escapeHtml(item.title)}</strong>
                                ${
                                  item.dismissed
                                    ? '<span class="notifications-dismissed-badge" data-testid="notification-dismissed-badge">Dismissed</span>'
                                    : ''
                                }
                              </div>
                              <div class="notifications-inbox-message">${escapeHtml(item.message)}</div>
                            </div>
                            <div class="role-toggle-row">
                              ${
                                href
                                  ? `<a href="${escapeAttr(href)}" class="btn btn-secondary btn-sm">${escapeHtml(item.linkLabel || 'View')}</a>`
                                  : ''
                              }
                              ${
                                item.dismissed
                                  ? `<button
                                      type="button"
                                      class="btn btn-secondary btn-sm"
                                      data-action="restore-notification"
                                      data-notification-id="${escapeAttr(item.id)}"
                                      data-testid="btn-restore-notification"
                                    >Show Again</button>`
                                  : `<button
                                      type="button"
                                      class="btn btn-text btn-sm"
                                      data-action="dismiss-notification"
                                      data-notification-id="${escapeAttr(item.id)}"
                                      data-testid="btn-dismiss-inbox-notification"
                                      aria-label="Dismiss notification"
                                    >Dismiss</button>`
                              }
                            </div>
                          </div>
                        `
                      })
                      .join('')}
                  </div>
                </section>`
              : ''
          }

          <form id="notification-preferences-form" class="notification-prefs-list" data-testid="notification-preferences-form">
            ${NOTIFICATION_PREF_ROWS.map(
              (row) => `
                <label class="notification-pref-row">
                  <input
                    type="checkbox"
                    id="${row.id}"
                    data-testid="${row.testId}"
                    ${prefs[row.key] ? 'checked' : ''}
                  />
                  <div>
                    <strong>${row.title}</strong>
                    <span class="panel-hint">${row.description}</span>
                  </div>
                </label>
              `
            ).join('')}

            <div class="card-actions" style="justify-content: flex-start; padding: 12px 0 0; flex-wrap: wrap; gap: 10px;">
              <button
                type="submit"
                id="btn-save-notification-prefs"
                data-testid="btn-save-notification-prefs"
                class="btn btn-primary"
              >
                &#9989; Save Preferences &amp; Done
              </button>
              <button
                type="button"
                id="btn-reset-notification-defaults"
                data-testid="btn-reset-notification-defaults"
                class="btn btn-secondary btn-sm"
              >
                Turn All On (Default)
              </button>
            </div>
          </form>
        </div>
      </div>
    `

    bindEvents()
  }

  function applyPreferences(nextPrefs, feedback) {
    const { sound, ...alertPrefs } = nextPrefs
    localFirst.setNotificationPreferences(alertPrefs)
    if (sound !== undefined && localFirst.NotificationService?.setSoundEnabled) {
      localFirst.NotificationService.setSoundEnabled(sound)
    }
    feedbackMsg = feedback
    feedbackType = 'success'
  }

  function readFormPreferences() {
    const next = {}
    NOTIFICATION_PREF_ROWS.forEach((row) => {
      next[row.key] = Boolean(wrapper.querySelector(`#${row.id}`)?.checked)
    })
    return next
  }

  function bindEvents() {
    wrapper.querySelector('#btn-enable-browser-notifications')?.addEventListener('click', async () => {
      const nextPerm = await localFirst.requestBrowserNotificationPermission()
      if (nextPerm === 'granted') {
        feedbackMsg = 'Browser notifications enabled! Choose which alerts you want below.'
        feedbackType = 'success'
      } else if (nextPerm === 'denied') {
        feedbackMsg =
          'Notifications were blocked by the browser. Allow notifications in your browser site settings if you change your mind.'
        feedbackType = 'info'
      }
      render()
    })

    wrapper.querySelector('#btn-send-test-notification')?.addEventListener('click', () => {
      const NotificationCtor = localFirst._getNotificationConstructor?.()
      if (NotificationCtor && NotificationCtor.permission === 'granted') {
        try {
          new NotificationCtor('Bikefix Alerts Active', {
            body: 'We will alert you according to your selected bike repair preferences.',
            tag: 'bikefix_test_notification'
          })
          feedbackMsg = 'Test browser alert sent!'
          feedbackType = 'success'
          render()
        } catch {
          feedbackMsg = 'Could not trigger test alert in this browser.'
          feedbackType = 'info'
          render()
        }
      }
    })

    wrapper.querySelectorAll('[data-action="dismiss-notification"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const notifId = btn.getAttribute('data-notification-id')
        if (notifId) {
          localFirst.dismissNotification(notifId)
          feedbackMsg = 'Notification hidden from your dashboard. You can still see it here while it is relevant.'
          feedbackType = 'info'
          render()
        }
      })
    })

    wrapper.querySelectorAll('[data-action="restore-notification"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const notifId = btn.getAttribute('data-notification-id')
        if (notifId) {
          localFirst.restoreDismissedNotification(notifId)
          feedbackMsg = 'Notification restored to your dashboard.'
          feedbackType = 'success'
          render()
        }
      })
    })

    wrapper.querySelectorAll('#notification-preferences-form input[type="checkbox"]').forEach((el) => {
      el.addEventListener('change', () => {
        applyPreferences(readFormPreferences(), 'Notification preferences saved!')
        render()
      })
    })

    wrapper.querySelector('#btn-reset-notification-defaults')?.addEventListener('click', () => {
      applyPreferences(
        {
          ready: true,
          awaitingCustomer: true,
          messages: true,
          bookingUpdates: true,
          sound: true
        },
        'All notification alerts turned on (default).'
      )
      render()
    })

    wrapper.querySelector('#notification-preferences-form')?.addEventListener('submit', (e) => {
      e.preventDefault()
      applyPreferences(readFormPreferences(), 'Notification preferences saved!')
      navigateApp(app, focusJob ? `/jobs/${encodeURIComponent(focusJob.id)}` : '/jobs')
    })
  }

  render()
  return () => {}
}
