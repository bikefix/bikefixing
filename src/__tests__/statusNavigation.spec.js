// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import localFirst from '../localFirst.js'
import { getStaffStatusNavigationData } from '../views/statusNavigation.js'
import { resetTestEnv } from './testSetup.js'

describe('Staff status navigation', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('counts open workshop jobs and separates pending approvals from status categories', async () => {
    localFirst.setRole('shop', { displayName: 'Bike Shop' })
    await localFirst.saveJob({ id: 'job_booked', status: 'Booked' })
    await localFirst.saveJob({ id: 'job_todo', status: 'ToDo' })
    await localFirst.saveJob({
      id: 'job_pending',
      status: 'Booked',
      booking: { status: 'pending', selfBooked: false }
    })
    await localFirst.saveJob({ id: 'job_collected', status: 'Collected' })
    await localFirst.saveJob({ id: 'job_filed', status: 'filed' })

    const menu = getStaffStatusNavigationData(localFirst)
    expect(menu.visible).toBe(true)
    expect(menu.items[0]).toEqual({
      status: 'PendingApproval',
      label: 'Pending Approval',
      count: 1
    })
    expect(menu.items.find((item) => item.status === 'Booked').count).toBe(1)
    expect(menu.items.find((item) => item.status === 'Ready').count).toBe(0)
    expect(menu.items.find((item) => item.status === 'Collected').count).toBe(1)
  })

  it('normalizes legacy staff roles to Workshop categories and hides the menu from Riders', async () => {
    localFirst.setRole('mechanic', { displayName: 'Dave' })
    await localFirst.saveJob({ id: 'job_mechanic_todo', status: 'ToDo' })
    await localFirst.saveJob({
      id: 'job_mechanic_walkin',
      status: 'Booked',
      booking: { walkInCheckIn: true }
    })
    await localFirst.saveJob({ id: 'job_mechanic_ready', status: 'Ready' })

    const workshopMenu = getStaffStatusNavigationData(localFirst)
    expect(workshopMenu.visible).toBe(true)
    expect(workshopMenu.items.map((item) => item.status)).toEqual([
      'PendingApproval',
      'Booked',
      'ToDo',
      'AwaitingCustomer',
      'AwaitingParts',
      'Ready',
      'Collected'
    ])
    expect(workshopMenu.items.find((item) => item.status === 'Ready').count).toBe(1)

    localFirst.setRole('rider', { displayName: 'Clara' })
    expect(getStaffStatusNavigationData(localFirst)).toEqual({
      visible: false,
      items: []
    })
  })

  it('hides Pending Approval from the top nav when Instant Booking is enabled and no pending bookings exist', async () => {
    localFirst.setRole('shop', { displayName: 'Bike Shop' })
    localFirst.setInstantBooking(true, { republish: false, autoAcceptExisting: false })

    const menuWhenEmpty = getStaffStatusNavigationData(localFirst)
    expect(menuWhenEmpty.items.some((item) => item.status === 'PendingApproval')).toBe(false)

    // Safety net: if a pending booking still exists, keep it reachable until cleared
    await localFirst.saveJob({
      id: 'job_leftover_pending',
      status: 'Booked',
      booking: { status: 'pending', selfBooked: false }
    })
    const menuWithPending = getStaffStatusNavigationData(localFirst)
    expect(menuWithPending.items.find((item) => item.status === 'PendingApproval')?.count).toBe(1)

    // Turning Instant Booking off restores the Pending Approval icon even at 0
    await localFirst.acceptJobBooking('job_leftover_pending')
    expect(
      getStaffStatusNavigationData(localFirst).items.some((item) => item.status === 'PendingApproval')
    ).toBe(false)

    localFirst.setInstantBooking(false, { republish: false, autoAcceptExisting: false })
    expect(
      getStaffStatusNavigationData(localFirst).items.find((item) => item.status === 'PendingApproval')
        ?.count
    ).toBe(0)
  })
})
