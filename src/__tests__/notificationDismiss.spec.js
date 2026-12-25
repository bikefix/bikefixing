// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import localFirst from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderNotificationsView } from '../views/NotificationsView.js'
import { resetTestEnv } from './testSetup.js'

describe('Persistent Notification Dismissal & Notifications Inbox', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('hides a dismissed booking alert across re-renders, shows it on /notifications while relevant, and re-surfaces on reschedule', () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    localFirst.saveJob({
      id: 'job_booking_1',
      name: 'Canyon Endurace',
      status: 'ToDo',
      ToDo: 'h1',
      booking: {
        status: 'accepted',
        selfBooked: false,
        shopName: 'Camden Cycles',
        shopConfirmedTime: 'Tomorrow 10:00',
        decidedAt: 1000
      }
    })

    // Visible on /jobs initially
    const jobsEl1 = document.createElement('div')
    renderJobsView(jobsEl1, {})
    const alert1 = jobsEl1.querySelector('[data-testid="booking-decision-alert"]')
    expect(alert1).not.toBeNull()

    // Dismiss on /jobs
    jobsEl1.querySelector('[data-testid="btn-dismiss-booking-alert"]').click()
    expect(jobsEl1.querySelector('[data-testid="booking-decision-alert"]')).toBeNull()

    // Stays hidden on a fresh /jobs render
    const jobsEl2 = document.createElement('div')
    renderJobsView(jobsEl2, {})
    expect(jobsEl2.querySelector('[data-testid="booking-decision-alert"]')).toBeNull()

    // Also stays hidden on /job/:id
    const detailEl = document.createElement('div')
    renderJobView(detailEl, {}, { id: 'job_booking_1' })
    expect(detailEl.querySelector('[data-testid="booking-decision-alert"]')).toBeNull()

    // Still shown on /notifications with Dismissed badge
    const notifEl = document.createElement('div')
    renderNotificationsView(notifEl, {})
    const inboxItem = notifEl.querySelector(
      '[data-testid="notification-inbox-item"][data-notification-type="booking_decision"]'
    )
    expect(inboxItem).not.toBeNull()
    expect(inboxItem.getAttribute('data-dismissed')).toBe('true')
    expect(inboxItem.querySelector('[data-testid="notification-dismissed-badge"]')).not.toBeNull()

    // Restoring brings it back on /jobs
    inboxItem.querySelector('[data-testid="btn-restore-notification"]').click()
    const jobsEl3 = document.createElement('div')
    renderJobsView(jobsEl3, {})
    expect(jobsEl3.querySelector('[data-testid="booking-decision-alert"]')).not.toBeNull()

    // Dismiss again, then reschedule -> new event ID should re-surface it
    jobsEl3.querySelector('[data-testid="btn-dismiss-booking-alert"]').click()
    expect(jobsEl3.querySelector('[data-testid="booking-decision-alert"]')).toBeNull()

    const job = localFirst.state.jobs.find((j) => j.id === 'job_booking_1')
    localFirst.saveJob(
      {
        ...job,
        booking: {
          ...job.booking,
          rescheduledAt: 2000,
          shopConfirmedTime: 'Friday 14:00'
        }
      },
      { allowInternalSync: true }
    )

    const jobsEl4 = document.createElement('div')
    renderJobsView(jobsEl4, {})
    const rescheduledAlert = jobsEl4.querySelector('[data-testid="booking-decision-alert"]')
    expect(rescheduledAlert).not.toBeNull()
    expect(rescheduledAlert.textContent).toContain('Rescheduled')
  })

  it('persists dismissed shop notices on /jobs and removes them from /notifications once no longer relevant', () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', geohash: 'gcpvj0du' })
    localFirst.saveJob({
      id: 'job_shop_1',
      name: 'Brompton C Line',
      status: 'ToDo',
      ToDo: 'h1'
    })

    const jobsEl1 = document.createElement('div')
    renderJobsView(jobsEl1, {})
    expect(jobsEl1.querySelector('[data-testid="data-safety-banner"]')).not.toBeNull()
    expect(jobsEl1.querySelector('[data-testid="map-listing-notice"]')).not.toBeNull()

    // Dismiss both banners
    jobsEl1.querySelector('#btn-dismiss-safety-banner').click()
    jobsEl1.querySelector('[data-testid="btn-dismiss-map-notice"]').click()

    // Stay hidden on fresh /jobs render, and Notifications link becomes available for shop
    const jobsEl2 = document.createElement('div')
    renderJobsView(jobsEl2, {})
    expect(jobsEl2.querySelector('[data-testid="data-safety-banner"]')).toBeNull()
    expect(jobsEl2.querySelector('[data-testid="map-listing-notice"]')).toBeNull()
    expect(jobsEl2.querySelector('[data-testid="nav-notifications-link"]')).not.toBeNull()

    // Both appear on /notifications as dismissed because they are still relevant
    const notifEl1 = document.createElement('div')
    renderNotificationsView(notifEl1, {})
    expect(
      notifEl1.querySelector('[data-notification-id="data_safety_banner"][data-dismissed="true"]')
    ).not.toBeNull()
    expect(
      notifEl1.querySelector('[data-notification-id="map_listing_notice"][data-dismissed="true"]')
    ).not.toBeNull()

    // Once backup exists, data_safety_banner is no longer relevant and disappears from /notifications
    localStorage.setItem('bikefix_last_backup_at', String(Date.now()))
    const notifEl2 = document.createElement('div')
    renderNotificationsView(notifEl2, {})
    expect(notifEl2.querySelector('[data-notification-id="data_safety_banner"]')).toBeNull()
    expect(
      notifEl2.querySelector('[data-notification-id="map_listing_notice"][data-dismissed="true"]')
    ).not.toBeNull()
  })
})
