import localFirst from '../localFirst.js'
import { escapeAttr, escapeHtml, navigateApp, preserveEmulatorQuery } from './viewUtils.js'
import { t } from '../i18n/index.js'
import { formatAutomatedText } from '../i18n/automatedMessages.js'

const NOTIFICATION_PREF_ROWS = [
  {
    id: 'pref-notif-ready',
    testId: 'pref-notif-ready',
    key: 'ready',
    titleKey: 'notifications.pref_ready_title',
    descKey: 'notifications.pref_ready_desc'
  },
  {
    id: 'pref-notif-awaiting-customer',
    testId: 'pref-notif-awaiting-customer',
    key: 'awaitingCustomer',
    titleKey: 'notifications.pref_awaiting_title',
    descKey: 'notifications.pref_awaiting_desc'
  },
  {
    id: 'pref-notif-messages',
    testId: 'pref-notif-messages',
    key: 'messages',
    titleKey: 'notifications.pref_messages_title',
    descKey: 'notifications.pref_messages_desc'
  },
  {
    id: 'pref-notif-booking-updates',
    testId: 'pref-notif-booking-updates',
    key: 'bookingUpdates',
    titleKey: 'notifications.pref_booking_title',
    descKey: 'notifications.pref_booking_desc'
  },
  {
    id: 'pref-notif-sound',
    testId: 'pref-notif-sound',
    key: 'sound',
    titleKey: 'notifications.pref_sound_title',
    descKey: 'notifications.pref_sound_desc'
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
    ? t('notifications.saved_focus_job', { jobName: focusJob.name })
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
        title: t('notifications.status_granted_title'),
        tone: 'is-enabled',
        icon: '&#9989;',
        hint: t('notifications.status_granted_hint')
      },
      denied: {
        title: t('notifications.status_denied_title'),
        tone: 'is-blocked',
        icon: '&#9888;&#65039;',
        hint: t('notifications.status_denied_hint')
      },
      unsupported: {
        title: t('notifications.status_unsupported_title'),
        tone: 'is-default',
        icon: '&#128276;',
        hint: t('notifications.status_unsupported_hint')
      },
      default: {
        title: t('notifications.status_default_title'),
        tone: 'is-default',
        icon: '&#128276;',
        hint: t('notifications.status_default_hint')
      }
    }[permission] || {
      title: t('notifications.status_default_title'),
      tone: 'is-default',
      icon: '&#128276;',
      hint: t('notifications.status_default_hint')
    }

    wrapper.innerHTML = `
      <div class="card edit-card notifications-card" data-testid="notifications-view">
        <div class="card-title job-card-header">
          <div>
            <h2>&#128276; ${escapeHtml(t('notifications.heading'))}</h2>
            <p class="panel-hint" style="margin: 4px 0 0;">
              ${escapeHtml(t('notifications.subtitle'))}
            </p>
          </div>
          ${
            focusJob
              ? `<div class="role-toggle-row"><a href="${backHref}" class="btn btn-primary btn-sm" data-testid="btn-notifications-open-job">${escapeHtml(t('notifications.open_ticket'))}</a></div>`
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
                      &#128276; ${escapeHtml(t('notifications.enable_btn'))}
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
                      ${escapeHtml(t('notifications.send_test_btn'))}
                    </button>`
                  : ''
              }
            </div>
          </div>

          ${
            relevantNotifications.length > 0
              ? `<section class="notifications-inbox" data-testid="notifications-inbox" aria-label="${escapeAttr(t('notifications.inbox_aria'))}">
                  <div class="notifications-inbox-header">
                    <h3>${escapeHtml(t('notifications.current_alerts'))}</h3>
                    <span class="panel-hint" style="margin: 0;">${escapeHtml(t('notifications.dismissed_hint'))}</span>
                  </div>
                  <div class="notifications-inbox-list">
                    ${relevantNotifications
                      .map((item) => {
                        const toneClass = `status-banner-${escapeAttr(item.tone || 'info')}`
                        const href = item.href ? preserveEmulatorQuery(item.href) : ''
                        const localizedTitle = formatAutomatedText(
                          item.titleKey,
                          item.titleVars?.headingKey
                            ? { ...item.titleVars, heading: t(item.titleVars.headingKey) }
                            : item.titleVars,
                          item.title
                        )
                        let localizedMessage = formatAutomatedText(
                          item.messageKey,
                          item.messageVars?.headingKey
                            ? { ...item.messageVars, heading: t(item.messageVars.headingKey) }
                            : item.messageVars,
                          item.message
                        )
                        if (item.messageKey === 'auto.notif.inbox_accepted_msg' && item.messageVars) {
                          if (item.messageVars.confirmedTime) {
                            localizedMessage += ` ${t('auto.notif.inbox_confirmed_part', { time: item.messageVars.confirmedTime })}`
                          }
                          if (item.messageVars.requestedTime) {
                            localizedMessage += ` ${t('auto.notif.inbox_requested_part', { time: item.messageVars.requestedTime })}`
                          }
                        }
                        const localizedLinkLabel = item.linkLabelKey
                          ? t(item.linkLabelKey, {}, item.linkLabel || t('notifications.view_link'))
                          : item.linkLabel || t('notifications.view_link')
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
                                <strong>${escapeHtml(localizedTitle)}</strong>
                                ${
                                  item.dismissed
                                    ? `<span class="notifications-dismissed-badge" data-testid="notification-dismissed-badge">${escapeHtml(t('notifications.dismissed_badge'))}</span>`
                                    : ''
                                }
                              </div>
                              <div class="notifications-inbox-message">${escapeHtml(localizedMessage)}</div>
                            </div>
                            <div class="role-toggle-row">
                              ${
                                href
                                  ? `<a href="${escapeAttr(href)}" class="btn btn-secondary btn-sm">${escapeHtml(localizedLinkLabel)}</a>`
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
                                    >${escapeHtml(t('notifications.show_again'))}</button>`
                                  : `<button
                                      type="button"
                                      class="btn btn-text btn-sm"
                                      data-action="dismiss-notification"
                                      data-notification-id="${escapeAttr(item.id)}"
                                      data-testid="btn-dismiss-inbox-notification"
                                      aria-label="${escapeAttr(t('jobs.dismiss_notification'))}"
                                    >${escapeHtml(t('notifications.dismiss_btn'))}</button>`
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
                    <strong>${escapeHtml(t(row.titleKey))}</strong>
                    <span class="panel-hint">${escapeHtml(t(row.descKey))}</span>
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
                &#9989; ${escapeHtml(t('notifications.save_done'))}
              </button>
              <button
                type="button"
                id="btn-reset-notification-defaults"
                data-testid="btn-reset-notification-defaults"
                class="btn btn-secondary btn-sm"
              >
                ${escapeHtml(t('notifications.turn_all_on'))}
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
        feedbackMsg = t('notifications.enabled_feedback')
        feedbackType = 'success'
      } else if (nextPerm === 'denied') {
        feedbackMsg = t('notifications.blocked_feedback')
        feedbackType = 'info'
      }
      render()
    })

    wrapper.querySelector('#btn-send-test-notification')?.addEventListener('click', () => {
      const NotificationCtor = localFirst._getNotificationConstructor?.()
      if (NotificationCtor && NotificationCtor.permission === 'granted') {
        try {
          new NotificationCtor(t('notifications.test_title'), {
            body: t('notifications.test_body'),
            tag: 'bikefix_test_notification'
          })
          feedbackMsg = t('notifications.test_sent')
          feedbackType = 'success'
          render()
        } catch {
          feedbackMsg = t('notifications.test_failed')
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
          feedbackMsg = t('notifications.hidden_feedback')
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
          feedbackMsg = t('notifications.restored_feedback')
          feedbackType = 'success'
          render()
        }
      })
    })

    wrapper.querySelectorAll('#notification-preferences-form input[type="checkbox"]').forEach((el) => {
      el.addEventListener('change', () => {
        applyPreferences(readFormPreferences(), t('notifications.saved_feedback'))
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
        t('notifications.all_on_feedback')
      )
      render()
    })

    wrapper.querySelector('#notification-preferences-form')?.addEventListener('submit', (e) => {
      e.preventDefault()
      applyPreferences(readFormPreferences(), t('notifications.saved_feedback'))
      navigateApp(app, focusJob ? `/jobs/${encodeURIComponent(focusJob.id)}` : '/jobs')
    })
  }

  render()
  return () => {}
}
