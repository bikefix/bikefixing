/**
 * N-way sync convergence + booking accept/reject race stress test.
 *
 * Sets up one Shop Owner device plus N paired workshop staff devices (Chromium contexts) sharing a
 * single E2EE sync channel, then verifies:
 *
 *   1. Concurrent additive convergence: every device creates a distinct part at the same time and
 *      all N+1 devices converge to the full union.
 *   2. Last-write-wins convergence: devices update the same part in a staggered order and every
 *      device converges on the newest title (strictly increasing updatedAt).
 *   3. Booking decision race: Owner accepts a pending booking, then a Receptionist rejects the same
 *      booking a moment later. Because booking decisions are Last-Write-Wins on `booking.decidedAt`,
 *      every device must converge on the later rejection without duplicating the job.
 *   4. Zero-knowledge: the Firestore `workshop_sync` doc contains only `ENC:` ciphertext, with no
 *      plaintext part titles or customer PII.
 *
 * Env knobs:
 *   E2E_CONVERGENCE_STAFF   number of paired staff devices (default 3)
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc,
  setupCloudSyncChannel,
  pairWorkshopDevice
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()
const STAFF_DEVICES = Math.max(1, Number(process.env.E2E_CONVERGENCE_STAFF || 3))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function waitForConvergedPartTitle(pages, partId, expectedTitle, timeout = 30000) {
  await Promise.all(
    pages.map((page) =>
      page.waitForFunction(
        ({ id, title }) => {
          const part = (window.HabitualCore?.state?.parts || []).find((p) => p && p.id === id)
          return Boolean(part && part.title === title)
        },
        { id: partId, title: expectedTitle },
        { timeout }
      )
    )
  )
}

async function waitForBooking(page, jobId, expectedStatus, expectedDecidedAt = null, timeout = 30000) {
  await page.waitForFunction(
    ({ id, status, decidedAt }) => {
      const job = (window.HabitualCore?.state?.jobs || []).find((j) => j && j.id === id)
      if (!job || !job.booking) return false
      if (job.booking.status !== status) return false
      if (decidedAt !== null && Number(job.booking.decidedAt) !== Number(decidedAt)) return false
      return true
    },
    { id: jobId, status: expectedStatus, decidedAt: expectedDecidedAt },
    { timeout }
  )
}

async function run() {
  const server = await startPreviewServer()
  const browser = await chromium.launch({ headless: true })
  const contexts = []
  const staffContexts = []
  const staffPages = []
  const pageErrors = []

  try {
    const syncCode = 'NWAY' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'nway-convergence-pass-2026'
    const sharedPartId = `race_shared_part_${Date.now().toString(36)}`

    const { context: ownerCtx, page: ownerPage } = await createEmulatorPage(browser)
    contexts.push(ownerCtx)
    ownerPage.on('pageerror', (err) => pageErrors.push(`owner: ${err.message}`))
    await onboardRole(ownerPage, server.baseUrl, 'shop', 'Race Owner')

    await ownerPage.goto(`${server.baseUrl}/parts?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.waitForFunction(() => Boolean(window.HabitualCore))
    await ownerPage.evaluate(async (id) => {
      const core = window.HabitualCore
      await core.savePart({
        id,
        title: 'Shared Race Part',
        category: 'Race',
        itemPrice: 10,
        labourPrice: 2,
        customerSelectable: true,
        shopId: core.getActiveShopId()
      })
    }, sharedPartId)
    await waitForConvergedPartTitle([ownerPage], sharedPartId, 'Shared Race Part')

    await setupCloudSyncChannel(ownerPage, server.baseUrl, syncCode, passphrase)
    await waitForEmulatorDoc(
      'workshop_sync',
      syncCode,
      (json) => JSON.stringify(json).includes('ENC:'),
      20000
    )

    const roles = ['receptionist', 'mechanic', 'receptionist']
    for (let i = 0; i < STAFF_DEVICES; i++) {
      const { context, page } = await createEmulatorPage(browser)
      contexts.push(context)
      staffContexts.push(context)
      staffPages.push(page)
      page.on('pageerror', (err) => pageErrors.push(`staff${i}: ${err.message}`))
      await onboardRole(
        page,
        server.baseUrl,
        roles[i % roles.length],
        `Race Staff ${i + 1}`
      )
      await pairWorkshopDevice(ownerPage, page)
      await page.waitForFunction(
        (id) => (window.HabitualCore?.state?.parts || []).some((p) => p && p.id === id),
        sharedPartId,
        { timeout: 30000 }
      )
    }

    const allPages = [ownerPage, ...staffPages]
    const deviceCount = allPages.length

    // ------------------------------------------------------------------
    // 1. Concurrent additive convergence (distinct parts, all devices at once)
    // ------------------------------------------------------------------
    await Promise.all(
      allPages.map((page, index) =>
        page.evaluate(async ({ index }) => {
          const core = window.HabitualCore
          await core.savePart({
            id: `race_part_${index}`,
            title: `Race Part ${index}`,
            category: 'Race',
            itemPrice: index,
            labourPrice: 1,
            customerSelectable: true,
            shopId: core.getActiveShopId()
          })
        }, { index })
      )
    )

    await Promise.all(
      allPages.map((page) =>
        page.waitForFunction(
          (expected) => {
            const ids = (window.HabitualCore?.state?.parts || [])
              .filter((p) => p && p.id && p.id.startsWith('race_part_'))
              .map((p) => p.id)
            return new Set(ids).size === expected
          },
          deviceCount,
          { timeout: 30000 }
        )
      )
    )

    for (const page of allPages) {
      const ids = await page.evaluate(() =>
        (window.HabitualCore?.state?.parts || [])
          .filter((p) => p && p.id && p.id.startsWith('race_part_'))
          .map((p) => p.id)
          .sort()
      )
      assert.deepEqual(
        ids,
        Array.from({ length: deviceCount }, (_, i) => `race_part_${i}`).sort(),
        'every device must converge on the union of concurrently-created parts'
      )
    }

    // ------------------------------------------------------------------
    // 2. Staggered LWW convergence on one shared part
    // ------------------------------------------------------------------
    for (let index = 0; index < allPages.length; index++) {
      const page = allPages[index]
      const nextTitle = `Shared Race Part v${index + 1}`
      await page.evaluate(
        async ({ id, title }) => {
          const core = window.HabitualCore
          const current = (core.state.parts || []).find((p) => p && p.id === id)
          if (!current) throw new Error('shared part missing locally before staggered update')
          await core.savePart({ ...current, title })
        },
        { id: sharedPartId, title: nextTitle }
      )
      await waitForConvergedPartTitle(allPages, sharedPartId, nextTitle)
      await sleep(40)
    }
    const finalPartTitle = `Shared Race Part v${allPages.length}`
    await waitForConvergedPartTitle(allPages, sharedPartId, finalPartTitle)

    // ------------------------------------------------------------------
    // 3. Booking accept/reject decision race
    // ------------------------------------------------------------------
    const bookingJobId = 'race_pending_booking'
    await ownerPage.evaluate(async ({ jobId }) => {
      const core = window.HabitualCore
      await core.saveJob({
        id: jobId,
        name: 'Race Booking Bike',
        description: 'Pending booking used to stress accept/reject races.',
        status: 'Booked',
        customer: { name: 'Race Customer', phone: '07700 900123' },
        theBike: { make: 'Trek', model: 'FX 2' },
        booking: {
          status: 'pending',
          selfBooked: false,
          customerDropOffTime: '2026-12-20 10:00',
          receivedAt: Date.now()
        },
        services: [],
        shopId: core.getActiveShopId()
      })
    }, { jobId: bookingJobId })

    await Promise.all(
      allPages.map((page) => waitForBooking(page, bookingJobId, 'pending'))
    )

    await ownerPage.evaluate((jobId) => {
      return window.HabitualCore.acceptJobBooking(jobId, {
        shopConfirmedTime: '2026-12-20 11:00'
      })
    }, bookingJobId)
    await waitForBooking(ownerPage, bookingJobId, 'accepted')

    await sleep(150)

    const rejecter = staffPages[0]
    await rejecter.evaluate((jobId) => {
      return window.HabitualCore.rejectJobBooking(jobId, {
        rejectionReason: 'Race reject: workshop fully booked'
      })
    }, bookingJobId)

    const rejectedDecision = await rejecter.evaluate((jobId) => {
      const job = (window.HabitualCore?.state?.jobs || []).find((j) => j && j.id === jobId)
      return Number(job?.booking?.decidedAt || 0)
    }, bookingJobId)
    assert.ok(rejectedDecision > 0, 'rejection must record a decidedAt timestamp')

    await Promise.all(
      allPages.map((page) =>
        waitForBooking(page, bookingJobId, 'rejected', rejectedDecision, 30000)
      )
    )

    for (const page of allPages) {
      const jobs = await page.evaluate((jobId) =>
        (window.HabitualCore?.state?.jobs || []).filter((j) => j && j.id === jobId),
        bookingJobId
      )
      assert.equal(jobs.length, 1, 'accept/reject race must not duplicate the booking job')
      assert.equal(jobs[0].booking.status, 'rejected', 'later rejection must win on every device')
      assert.equal(
        Number(jobs[0].booking.decidedAt),
        rejectedDecision,
        'every device must converge on the same winning decision timestamp'
      )
      assert.ok(
        String(jobs[0].booking.rejectionReason || '').includes('Race reject'),
        'rejection reason must survive convergence'
      )
    }

    // ------------------------------------------------------------------
    // 4. Zero-knowledge check
    // ------------------------------------------------------------------
    const syncDoc = await waitForEmulatorDoc(
      'workshop_sync',
      syncCode,
      (json) => JSON.stringify(json).includes('ENC:'),
      20000
    )
    const rawDoc = JSON.stringify(syncDoc)
    assert.ok(!rawDoc.includes('Shared Race Part'), 'sync doc must not leak part titles')
    assert.ok(!rawDoc.includes('Race Customer'), 'sync doc must not leak customer names')
    assert.ok(!rawDoc.includes('07700 900123'), 'sync doc must not leak customer phone numbers')

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join(' | ')}`)
    console.log(
      `PASS: e2e-sync-convergence-race-emulator (${deviceCount} devices, concurrent part union, staggered LWW, accept/reject booking race, zero-knowledge)`
    )
  } finally {
    for (const context of contexts) {
      await context.close().catch(() => {})
    }
    await browser.close().catch(() => {})
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-sync-convergence-race-emulator:', err)
  process.exit(1)
})
