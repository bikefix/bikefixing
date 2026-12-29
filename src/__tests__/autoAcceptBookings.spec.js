// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import { CryptoKeys } from '../crypto.js'
import localFirst, { SIGNING_CONTRACTS } from '../localFirst.js'
import { renderOptionsView } from '../views/OptionsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderJobsView } from '../views/JobsView.js'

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

describe('Instant Booking (policy, persistence, signatures, customer confirmation, import, cancel & reschedule)', () => {
  beforeEach(() => {
    resetTestEnv()
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Auto Cycles',
      shopId: 'shop_auto_cycles',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
  })

  it('is OFF by default, listed as Instant Booking under Bike Shop Owner options, records date on toggle, and migrates legacy shopAutoAcceptBookings', async () => {
    expect(localFirst.isFeatureEnabled('shopAutoAcceptBookings')).toBe(false)
    expect(localFirst.getInstantBookingPolicy().enabled).toBe(false)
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
    expect(shopGroup.textContent).toContain('Instant Booking')
    expect(shopGroup.textContent).toContain('reschedule or cancel')

    // Legacy migration: if only shopAutoAcceptBookings was previously enabled in feature options
    localFirst.setFeatureOptions({ shopAutoAcceptBookings: true })
    const migrated = localFirst.getInstantBookingPolicy()
    expect(migrated.enabled).toBe(true)
    expect(migrated.since).toBe(localFirst.getTodayKey())
  })

  it('records instantBookingSince / instantBookingUpdatedAt, republishes when already published, and accepts pending bookings on toggle', async () => {
    await savePendingBooking('job_auto_a', '2026-12-12 09:00')
    await savePendingBooking('job_auto_b', '2026-12-13 10:30')
    await localFirst.saveJob({
      id: 'job_auto_self',
      name: 'Own shop job',
      booking: { status: 'pending', selfBooked: true },
      services: []
    })

    // Mark shop as already published so setInstantBooking triggers republish
    localFirst.state.profile.lastPublicPublishAt = Date.now() - 10000
    const publishSpy = vi.spyOn(localFirst, 'publishPublicShopShare').mockResolvedValue({ published: true })

    const el = document.createElement('div')
    renderOptionsView(el, {})
    const toggle = el.querySelector('[data-testid="opt-toggle-shopAutoAcceptBookings"]')
    toggle.checked = true
    toggle.dispatchEvent(new Event('change'))

    expect(publishSpy).toHaveBeenCalledTimes(1)
    const policy = localFirst.getInstantBookingPolicy()
    expect(policy.enabled).toBe(true)
    expect(policy.since).toBe(localFirst.getTodayKey())
    expect(policy.updatedAt).toBeGreaterThan(0)
    expect(el.querySelector('[data-testid="instant-booking-since"]')?.textContent).toContain(
      policy.since
    )

    await vi.waitFor(() => {
      expect(localFirst.getPendingApprovalBookings()).toEqual([])
    })
    const a = localFirst.state.jobs.find((j) => j.id === 'job_auto_a')
    const b = localFirst.state.jobs.find((j) => j.id === 'job_auto_b')
    expect(a.booking.status).toBe('accepted')
    expect(a.booking.shopConfirmedTime).toBe('2026-12-12 09:00')
    expect(b.booking.status).toBe('accepted')
    expect(b.booking.shopConfirmedTime).toBe('2026-12-13 10:30')

    const selfJob = localFirst.state.jobs.find((j) => j.id === 'job_auto_self')
    expect(selfJob.booking.status).toBe('pending')

    // Turning off clears instantBookingSince and updates timestamp
    localFirst.setInstantBooking(false)
    const offPolicy = localFirst.getInstantBookingPolicy()
    expect(offPolicy.enabled).toBe(false)
    expect(offPolicy.since).toBe('')
    expect(offPolicy.updatedAt).toBeGreaterThanOrEqual(policy.updatedAt)
    publishSpy.mockRestore()
  })

  it('maintains ECDSA signature backward compatibility for old shop bundles and signs/verifies new Instant Booking policy fields', async () => {
    await localFirst.savePart({
      id: 'p_ib_1',
      title: 'Safety Check',
      itemPrice: 0,
      labourPrice: 25,
      customerSelectable: true
    })

    // 1. Legacy bundle (no instantBookingEnabled / Since / UpdatedAt) must still verify
    const kp = await CryptoKeys.getOrCreateUserKeyPair()
    const legacyBase = {
      type: 'bikefix_shop_public',
      encrypted: false,
      shopId: 'shop_auto_cycles',
      shopName: 'Auto Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00',
      phone: '',
      pages: [],
      publicParts: [],
      ownerPublicKey: kp.publicKeyBase64,
      updatedAt: Date.now()
    }
    const legacySig = await CryptoKeys.signPayload(
      kp.privateKey,
      localFirst.getShopPublicBundleSignaturePayload(legacyBase)
    )
    const legacyCheck = await localFirst.verifyPublicShopShareBundle({
      ...legacyBase,
      signature: legacySig
    })
    expect(legacyCheck.valid).toBe(true)

    // 2. New bundle with Instant Booking enabled signs and verifies cleanly, and rejects tampering
    localFirst.setInstantBooking(true, { republish: false, autoAcceptExisting: false })
    const bundle = await localFirst.buildPublicShopShareBundle()
    expect(bundle.instantBookingEnabled).toBe(true)
    expect(bundle.instantBookingSince).toBe(localFirst.getTodayKey())
    expect(bundle.instantBookingUpdatedAt).toBeGreaterThan(0)

    const validRes = await localFirst.verifyPublicShopShareBundle(bundle)
    expect(validRes.valid).toBe(true)

    const tamperedRes = await localFirst.verifyPublicShopShareBundle({
      ...bundle,
      instantBookingEnabled: false
    })
    expect(tamperedRes.valid).toBe(false)
  })

  it('creates customer booking as confirmed when shop Instant Booking policy is active, and applies/reverts on server stamp', async () => {
    await localFirst.savePart({
      id: 'p_ib_menu',
      title: 'Puncture Repair',
      itemPrice: 10,
      labourPrice: 15,
      customerSelectable: true
    })
    localFirst.setInstantBooking(true, { republish: false, autoAcceptExisting: false })
    const shopBundle = await localFirst.buildPublicShopShareBundle()

    // Switch to customer and apply verified shop bundle into local cache
    resetTestEnv()
    localFirst.setRole('customer', { displayName: 'Elena Rider' })
    const applied = await localFirst.applyPublicShopBundleForCustomer(shopBundle)
    expect(applied).toBe(true)
    expect(localFirst.isShopInstantBookingEnabled(shopBundle.shopId, shopBundle)).toBe(true)

    // Stub submitBookingRequestToShop so unit test stays offline/deterministic
    const submitSpy = vi
      .spyOn(localFirst, 'submitBookingRequestToShop')
      .mockResolvedValue({ sent: true, viaFirestore: true, requestId: 'breq_inst_1' })

    const el = document.createElement('div')
    document.body.appendChild(el)
    const cleanup = renderJobsView(
      el,
      {
        getPublicShops(cb) {
          cb([shopBundle])
          return () => {}
        }
      },
      { shopSlug: shopBundle.shopId.replace(/^shop_/, '').replace(/_/g, '-') },
      { section: 'new-job' }
    )
    try {
      expect(el.querySelector('[data-testid="booking-form-instant-badge"]')).not.toBeNull()
      el.querySelector('#new-bike-make').value = 'Brompton'
      el.querySelector('#new-bike-model').value = 'C Line'
      el.querySelector('[data-testid="new-job-dropoff-time"]').value = '2026-12-14 09:30'
      el.querySelector('[data-testid="btn-save-new-job"]').click()
      await new Promise((r) => setTimeout(r, 20))
    } finally {
      cleanup()
      el.remove()
      submitSpy.mockRestore()
    }

    const createdJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
    expect(createdJob).toBeTruthy()
    expect(createdJob.booking.status).toBe('accepted')
    expect(createdJob.booking.instantBooked).toBe(true)
    expect(createdJob.booking.shopConfirmedTime).toBe('2026-12-14 09:30')

    // Server stamp confirms -> clears pending verify flag and records instantBookingVerifiedAt
    const confirmRes = await localFirst.SyncTargets.Firestore._applyBookingRequestServerStamp(
      createdJob.id,
      { instantBookingConfirmed: true, instantBookingSince: shopBundle.instantBookingSince }
    )
    expect(confirmRes.applied).toBe(true)
    expect(confirmRes.confirmed).toBe(true)
    expect(createdJob.booking.status).toBe('accepted')
    expect(createdJob.booking.instantBookingPendingVerify).toBe(false)
    expect(createdJob.booking.instantBookingVerifiedAt).toBeGreaterThan(0)

    // Stale-cache test: if customer booked optimistically (pending verify) and server stamps false,
    // booking reverts to pending!
    createdJob.booking.instantBookingPendingVerify = true
    createdJob.booking.instantBookingVerifiedAt = 0
    const revertRes = await localFirst.SyncTargets.Firestore._applyBookingRequestServerStamp(
      createdJob.id,
      { instantBookingConfirmed: false }
    )
    expect(revertRes.applied).toBe(true)
    expect(revertRes.confirmed).toBe(false)
    expect(createdJob.booking.status).toBe('pending')
    expect(createdJob.booking.instantBooked).toBe(false)
    expect(createdJob.booking.shopConfirmedTime).toBe('')
  })

  it('imports server-stamped requests directly as Booked (skipping Pending Approval) and supports Reschedule & Cancel in JobView', async () => {
    const bookingKp = await CryptoKeys.getOrCreateBookingKeyPair()
    const custKp = await CryptoKeys.getOrCreateUserKeyPair()
    const requestId = 'breq_stamped_1'
    const shopId = 'shop_auto_cycles'

    const sealedCipher = await CryptoKeys.sealForBookingPublicKey(
      {
        v: 1,
        docId: 'doc_stamped_1',
        password: 'pw_stamped_1',
        editorSecret: 'ed_stamped_1',
        jobId: 'job_stamped_1',
        shopId,
        submittedAt: Date.now()
      },
      bookingKp.publicKeyBase64
    )
    const sig = await CryptoKeys.signPayload(
      custKp.privateKey,
      SIGNING_CONTRACTS.shopBookingRequest(shopId, requestId, sealedCipher)
    )

    const downloadSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'downloadPerHabitBackup')
      .mockResolvedValue({
        id: 'job_stamped_1',
        name: 'Trek FX 3',
        createdByRole: 'customer',
        shopId,
        shopName: 'Auto Cycles',
        booking: {
          status: 'accepted',
          instantBooked: true,
          customerDropOffTime: '2026-12-15 09:00',
          shopConfirmedTime: '2026-12-15 09:00'
        },
        services: []
      })
    const liveSyncSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'startPerHabitLiveSync')
      .mockImplementation(() => {})
    const ackSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'acknowledgeShopBookingRequest')
      .mockResolvedValue(true)

    const res = await localFirst.SyncTargets.Firestore._processIncomingBookingRequest(
      shopId,
      requestId,
      {
        status: 'pending',
        ciphertext: sealedCipher,
        writerPublicKey: custKp.publicKeyBase64,
        signature: sig,
        instantBookingConfirmed: true,
        instantBookingSince: '2026-12-13'
      },
      bookingKp.privateKey
    )

    expect(res.imported).toBe(true)
    expect(res.autoAccepted).toBe(true)
    expect(localFirst.getPendingApprovalBookings()).toEqual([])
    expect(ackSpy).toHaveBeenCalledWith(shopId, requestId, 'accepted', { viaLan: false })

    const imported = localFirst.state.jobs.find((j) => j.id === 'job_stamped_1')
    expect(imported.booking.status).toBe('accepted')
    expect(imported.booking.instantBooked).toBe(true)
    expect(imported.booking.shopConfirmedTime).toBe('2026-12-15 09:00')

    // Reschedule & Cancel via JobView controls
    const viewEl = document.createElement('div')
    const cleanup = renderJobView(viewEl, {}, { id: imported.id })
    expect(viewEl.querySelector('[data-testid="shop-booking-decision-panel"]')).toBeNull()
    expect(viewEl.querySelector('[data-testid="shop-booking-manage-panel"]')).not.toBeNull()

    viewEl.querySelector('[data-testid="shop-reschedule-dropoff-time"]').value = '2026-12-15 11:30'
    viewEl.querySelector('[data-testid="btn-reschedule-job"]').click()
    await vi.waitFor(() => {
      const fresh = localFirst.state.jobs.find((j) => j.id === 'job_stamped_1')
      expect(fresh.booking.shopConfirmedTime).toBe('2026-12-15 11:30')
      expect(fresh.booking.rescheduledAt).toBeGreaterThan(0)
      expect(
        viewEl.querySelector('[data-testid="shop-confirmed-dropoff-display"]')?.textContent
      ).toContain('2026-12-15 11:30')
    })

    viewEl.querySelector('[data-testid="shop-cancel-reason"]').value = 'Workshop closed for stocktake'
    viewEl.querySelector('[data-testid="btn-cancel-booking"]').click()
    await vi.waitFor(() => {
      const fresh = localFirst.state.jobs.find((j) => j.id === 'job_stamped_1')
      expect(fresh.booking.status).toBe('cancelled')
      expect(fresh.booking.cancellationReason).toBe('Workshop closed for stocktake')
      expect(viewEl.querySelector('[data-testid="booking-status-label"]').textContent).toContain(
        'Cancelled'
      )
      expect(
        viewEl.querySelector('[data-testid="booking-decision-alert"]').getAttribute('data-booking-status')
      ).toBe('cancelled')
    })

    cleanup()
    downloadSpy.mockRestore()
    liveSyncSpy.mockRestore()
    ackSpy.mockRestore()
  })
})
