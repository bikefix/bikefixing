// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { renderOptionsView } from '../views/OptionsView.js'

async function savePendingBooking(id, dropOff = '2026-12-12 09:00') {
  await localFirst.saveJob({
    id,
    name: `Booking ${id}`,
    createdByRole: 'customer',
    shopId: 'shop_auto_cycles',
    shopName: 'Auto Cycles',
    booking: { status: 'pending', customerDropOffTime: dropOff },
    services: []
  })
}

describe('Shop Owner Auto-Accept Bookings option', () => {
  beforeEach(() => {
    resetTestEnv()
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Auto Cycles',
      shopId: 'shop_auto_cycles'
    })
  })

  it('is OFF by default, listed under Bike Shop Owner options, and leaves bookings pending until enabled', async () => {
    expect(localFirst.isFeatureEnabled('shopAutoAcceptBookings')).toBe(false)
    expect(localFirst.shouldAutoAcceptBookings()).toBe(false)

    await savePendingBooking('job_auto_1')
    expect(await localFirst.autoAcceptPendingBookings()).toEqual([])
    expect(localFirst.getPendingApprovalBookings().map((j) => j.id)).toEqual(['job_auto_1'])

    const el = document.createElement('div')
    renderOptionsView(el, {})
    const shopGroup = el.querySelector('[data-testid="options-group-shop"]')
    const toggle = shopGroup.querySelector('[data-testid="opt-toggle-shopAutoAcceptBookings"]')
    expect(toggle).not.toBeNull()
    expect(toggle.checked).toBe(false)
    expect(shopGroup.textContent).toContain('Auto-Accept Customer Bookings')
  })

  it('accepts already-pending bookings (confirming drop-off time) when toggled on from /options, never touching self-booked jobs', async () => {
    await savePendingBooking('job_auto_a', '2026-12-12 09:00')
    await savePendingBooking('job_auto_b', '2026-12-13 10:30')
    await localFirst.saveJob({
      id: 'job_auto_self',
      name: 'Own shop job',
      booking: { status: 'pending', selfBooked: true },
      services: []
    })

    const el = document.createElement('div')
    renderOptionsView(el, {})
    const toggle = el.querySelector('[data-testid="opt-toggle-shopAutoAcceptBookings"]')
    toggle.checked = true
    toggle.dispatchEvent(new Event('change'))

    await vi.waitFor(() => {
      expect(localFirst.getPendingApprovalBookings()).toEqual([])
    })
    const a = localFirst.state.jobs.find((j) => j.id === 'job_auto_a')
    const b = localFirst.state.jobs.find((j) => j.id === 'job_auto_b')
    expect(a.booking.status).toBe('accepted')
    expect(a.booking.shopConfirmedTime).toBe('2026-12-12 09:00')
    expect(b.booking.status).toBe('accepted')
    expect(b.booking.shopConfirmedTime).toBe('2026-12-13 10:30')
    expect(Object.values(a.logs).some((l) => String(l.note).includes('Auto-accepted'))).toBe(true)

    const selfJob = localFirst.state.jobs.find((j) => j.id === 'job_auto_self')
    expect(selfJob.booking.status).toBe('pending')

    await vi.waitFor(() => {
      expect(el.querySelector('[data-testid="options-feedback-banner"]').textContent).toContain(
        'Auto-accepted 2 pending bookings'
      )
    })
  })

  it('auto-accepts newly arriving bookings while enabled and stops when disabled; customers never auto-accept', async () => {
    localFirst.setFeatureOptions({ shopAutoAcceptBookings: true })
    expect(localFirst.shouldAutoAcceptBookings()).toBe(true)

    await savePendingBooking('job_new_1')
    expect(await localFirst.autoAcceptPendingBookings({ jobIds: ['job_new_1'] })).toEqual([
      'job_new_1'
    ])

    localFirst.setFeatureOptions({ shopAutoAcceptBookings: false })
    await savePendingBooking('job_new_2')
    expect(await localFirst.autoAcceptPendingBookings()).toEqual([])
    expect(localFirst.getPendingApprovalBookings().map((j) => j.id)).toEqual(['job_new_2'])

    localFirst.setFeatureOptions({ shopAutoAcceptBookings: true })
    localFirst.setRole('customer', { displayName: 'Rider' })
    expect(localFirst.shouldAutoAcceptBookings()).toBe(false)
  })
})
