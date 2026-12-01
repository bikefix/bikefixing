/**
 * Adapted from ~/habitual/tests/test-multi-device-sync-emulator-playwright.js
 * and test-qr-device-sync-playwright.js for Bikefix.
 *
 * Verifies against the real local Firestore Emulator:
 * 1. Device A configures Master Passphrase & Sync Channel Code on /login.
 * 2. Device A creates a bike, a part, and a job, then syncs encrypted /habit_data/{code}.
 * 3. Firestore Emulator stores AES-256-GCM ciphertext (zero plaintext leakage).
 * 4. Device B pairs via #sync?code=...&pass=... URL hash and decrypts the bike, part, and job.
 * 5. Device A deletes the job (creating a tombstone) and syncs; Device B pulls and removes it.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function run() {
  const server = await startPreviewServer(4175)
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    const syncCode = 'BFIX' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'correct-horse-battery-staple-bikefix'

    // 1. Device A sets up role, bike, part, and job
    const { context: ctxA, page: pageA } = await createEmulatorPage(browser)
    await onboardRole(pageA, server.baseUrl, 'shop', 'Device A Shop')

    await pageA.click('[data-testid="btn-add-bike"]')
    await pageA.fill('#bike-form-make', 'Riese & Muller')
    await pageA.fill('#bike-form-model', 'Load 75')
    await pageA.fill('#bike-form-owner', 'Cargo Owner')
    await pageA.fill('#bike-form-phone', '+44 7700 900888')
    await pageA.click('[data-testid="btn-save-bike"]')

    await pageA.click('[data-action="new-job-for-bike"]')
    await pageA.fill('#new-service-title', 'Belt Tension Check')
    await pageA.click('[data-testid="btn-save-new-job"]')

    await pageA.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Load 75')
    )

    // Also add a shop part on Device A to verify parts sync across devices with different shop names
    await pageA.click('[data-testid="btn-parts-catalogue"]')
    await pageA.fill('#cat-part-title', 'Gates CDX Belt 118T')
    await pageA.fill('#cat-part-make', 'Gates')
    await pageA.fill('#cat-part-item-price', '85')
    await pageA.fill('#cat-part-labour-price', '20')
    await pageA.click('[data-testid="btn-save-catalogue-part"]')
    await pageA.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Gates CDX Belt 118T')
    )
    await pageA.click('#btn-close-parts-catalogue')

    // Configure ALL shop profile fields on /profile, then Master Passphrase + Sync Channel Code on /sync
    await pageA.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageA.waitForSelector('[data-testid="input-shop-geohash"]')
    await pageA.fill('[data-testid="input-shop-name"]', 'Camden Bikefix')
    await pageA.fill('#identity-display-name', 'Marcus Owner')
    await pageA.fill('#identity-phone', '+44 20 7946 0123')
    await pageA.fill('#identity-email', 'workshop@camdenbikefix.co.uk')
    await pageA.fill('[data-testid="input-opening-hours"]', 'Mon-Sat 09:00-18:00')
    await pageA.fill('[data-testid="input-shop-geohash"]', 'gcpvj0du')
    await pageA.click('#btn-save-profile')
    await pageA.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageA.waitForSelector('[data-testid="input-sync-passphrase"]')
    await pageA.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await pageA.click('[data-testid="btn-save-passphrase"]')
    await pageA.waitForSelector('[data-testid="passphrase-status-badge"]')

    // Enable Firestore backup + Pair Another Device panel
    const chkFirestore = pageA.locator('[data-testid="chk-sync-firestore"]')
    if (!(await chkFirestore.isChecked())) {
      await chkFirestore.check()
    }
    const chkShareMode = pageA.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShareMode.isChecked())) {
      await chkShareMode.check()
    }

    await pageA.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await pageA.click('[data-testid="btn-save-firestore-code"]')

    // Verify QR code SVG rendered
    await pageA.waitForSelector('[data-testid="firestore-sync-qr-display"] svg')

    // Trigger explicit sync push to Firestore Emulator
    await pageA.click('[data-testid="btn-trigger-sync"]')

    const syncDoc = await waitForEmulatorDoc(
      'workshop_sync',
      syncCode,
      (json) => {
        const raw = JSON.stringify(json)
        return raw.includes('ENC:')
      }
    )
    const rawSyncDoc = JSON.stringify(syncDoc)
    assert.ok(!rawSyncDoc.includes('Load 75'), 'Multi-device sync payload must not leak bike model')
    assert.ok(!rawSyncDoc.includes(passphrase), 'Multi-device sync payload must never contain passphrase')

    // 2. Device B pairs as Receptionist via #sync?code=...&pass=... URL hash
    const { context: ctxB, page: pageB } = await createEmulatorPage(browser)
    await onboardRole(pageB, server.baseUrl, 'receptionist', 'Front Desk B')

    const pairingHashUrl = `${server.baseUrl}/jobs?emulator=1#sync?code=${encodeURIComponent(syncCode)}&pass=${encodeURIComponent(passphrase)}`
    await pageB.goto(pairingHashUrl, { waitUntil: 'domcontentloaded' })
    await pageB.waitForSelector('[data-testid="active-role-badge"]')

    // Pull & merge on Device B via /sync Sync Now, verify role stays Receptionist & geohash synced
    await pageB.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageB.waitForSelector('[data-testid="btn-trigger-sync"]')
    await pageB.click('[data-testid="btn-trigger-sync"]')
    await pageB.waitForSelector('[data-testid="sync-feedback-banner"]')
    await pageB.goto(`${server.baseUrl}/login?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageB.waitForSelector('[data-testid="input-shop-geohash"]')
    const syncedGeohashB = await pageB.inputValue('[data-testid="input-shop-geohash"]')
    assert.equal(syncedGeohashB, 'gcpvj0du', 'Shop 8-char geohash must sync to Device B')

    await pageB.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    const badgeB = await pageB.textContent('[data-testid="active-role-badge"]')
    assert.ok(badgeB.includes('Receptionist'), 'Device B must preserve its Receptionist role after sync')

    await pageB.waitForFunction(() => {
      const jobs = document.querySelector('[data-testid="jobs-list"]')?.textContent || ''
      const bikes = document.querySelector('[data-testid="bikes-list-section"]')?.textContent || ''
      return jobs.includes('Load 75') && bikes.includes('Riese & Muller Load 75')
    })

    // Verify Device B (different role & name!) sees the synced part from Device A
    await pageB.click('[data-testid="btn-parts-catalogue"]')
    await pageB.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Gates CDX Belt 118T')
    )

    // 3. LIVE real-time sync WITHOUT clicking Sync Now:
    //    Keep Device B's Parts panel open while Device A adds a second part -> appears live on Device B!
    await pageA.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageA.waitForSelector('[data-testid="btn-parts-catalogue"]')
    await pageA.click('[data-testid="btn-parts-catalogue"]')
    await pageA.fill('#cat-part-title', 'Rohloff Oil Change Kit')
    await pageA.fill('#cat-part-make', 'Rohloff')
    await pageA.fill('#cat-part-item-price', '21.99')
    await pageA.fill('#cat-part-labour-price', '25')
    await pageA.click('[data-testid="btn-save-catalogue-part"]')

    // Device B receives the new part LIVE without clicking Sync Now
    await pageB.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Rohloff Oil Change Kit')
    )

    // Device A deletes the first part -> deletion tombstone propagates live to Device B
    const catSummary = pageA.locator('[data-testid="parts-catalogue-table"] summary.part-picker-category-header').first()
    if ((await catSummary.count()) > 0) {
      await catSummary.click()
    }
    await pageA.click('[data-catalogue-part-id]:has-text("Gates CDX Belt 118T") [data-delete-catalogue-part]')
    await pageB.waitForFunction(
      () => !(document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes('Gates CDX Belt 118T')
    )
    await pageB.click('#btn-close-parts-catalogue')
    await pageA.click('#btn-close-parts-catalogue')

    // 4. Device A deletes the job -> tombstone propagates to Device B
    await pageA.waitForSelector('[data-action="delete-job"]')
    pageA.on('dialog', (d) => d.accept())
    await pageA.click('[data-action="delete-job"]')
    await pageA.waitForFunction(
      () => !(document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes('Belt Tension Check')
    )

    await pageB.waitForFunction(
      () => !(document.querySelector('[data-testid="jobs-list"]')?.textContent || '').includes('Belt Tension Check')
    )

    // 5. Device C with wrong passphrase cannot decrypt or overwrite the sync channel
    const { context: ctxC, page: pageC } = await createEmulatorPage(browser)
    await onboardRole(pageC, server.baseUrl, 'shop', 'Wrong Pass Device')
    const wrongPairingUrl = `${server.baseUrl}/jobs?emulator=1#sync?code=${encodeURIComponent(syncCode)}&pass=WRONG-PASSPHRASE`
    await pageC.goto(wrongPairingUrl, { waitUntil: 'domcontentloaded' })
    await new Promise((r) => setTimeout(r, 800))
    const jobsTextC = await pageC.textContent('[data-testid="jobs-list"]')
    assert.ok(!jobsTextC.includes('Load 75'), 'Device with wrong passphrase must not decrypt synced data')
    await ctxC.close()

    // 6. Brand-new blank Device D enters the Sync Code manually on /sync (no pairing link, no prior profile)
    //    and verifies EVERY shop field + Owner Name is filled out on /profile, then edits its own Mechanic name
    //    without overwriting Device A's Owner Name!
    const { context: ctxD, page: pageD } = await createEmulatorPage(browser)
    await pageD.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageD.waitForSelector('[data-testid="input-sync-passphrase"]')
    await pageD.fill('[data-testid="input-sync-passphrase"]', passphrase)
    const chkShareD = pageD.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShareD.isChecked())) {
      await chkShareD.check()
    }
    await pageD.waitForSelector('[data-testid="input-firestore-sync-code"]')
    await pageD.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await pageD.click('[data-testid="btn-save-firestore-code"]')
    await pageD.waitForFunction(
      () =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          'Saved & synced'
        ),
      { timeout: 15000 }
    )

    // Navigate to /profile on Device D and verify ALL 6 form fields are filled in from Device A!
    await pageD.goto(`${server.baseUrl}/profile?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageD.waitForSelector('[data-testid="input-shop-name"]')
    assert.equal(
      await pageD.inputValue('[data-testid="input-shop-name"]'),
      'Camden Bikefix',
      'New device synced via Sync Code must have Bike Shop Name filled out'
    )
    assert.equal(
      await pageD.inputValue('#identity-display-name'),
      'Marcus Owner',
      'New blank device synced via Sync Code must have Owner Name filled out'
    )
    assert.equal(
      await pageD.inputValue('#identity-phone'),
      '+44 20 7946 0123',
      'New device synced via Sync Code must have Phone Number filled out'
    )
    assert.equal(
      await pageD.inputValue('#identity-email'),
      'workshop@camdenbikefix.co.uk',
      'New device synced via Sync Code must have Email Address filled out'
    )
    assert.equal(
      await pageD.inputValue('[data-testid="input-opening-hours"]'),
      'Mon-Sat 09:00-18:00',
      'New device synced via Sync Code must have Opening Hours filled out'
    )
    assert.equal(
      await pageD.inputValue('[data-testid="input-shop-geohash"]'),
      'gcpvj0du',
      'New device synced via Sync Code must have Shop Location filled out'
    )

    // Now switch Device D to a Mechanic with a different name -> stays local and does NOT overwrite Device A!
    await pageD.fill('#identity-display-name', 'Sam Mechanic')
    await pageD.click('[data-testid="select-role-mechanic"]')
    await pageD.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageD.waitForSelector('[data-testid="btn-trigger-sync"]')
    await pageD.click('[data-testid="btn-trigger-sync"]')
    await pageD.waitForSelector('[data-testid="sync-feedback-banner"]')
    await pageD.goto(`${server.baseUrl}/profile?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageD.waitForSelector('#identity-display-name')
    assert.equal(
      await pageD.inputValue('#identity-display-name'),
      'Sam Mechanic',
      'Device D must keep its custom Mechanic name after sync'
    )

    // Verify Device A still has its own Owner Name ("Marcus Owner") untouched
    await pageA.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageA.waitForSelector('[data-testid="btn-trigger-sync"]')
    await pageA.click('[data-testid="btn-trigger-sync"]')
    await pageA.waitForSelector('[data-testid="sync-feedback-banner"]')
    await pageA.goto(`${server.baseUrl}/profile?emulator=1`, { waitUntil: 'domcontentloaded' })
    await pageA.waitForSelector('#identity-display-name')
    assert.equal(
      await pageA.inputValue('#identity-display-name'),
      'Marcus Owner',
      'Device A Owner Name must NOT be overwritten when Device D changes to a Mechanic name'
    )
    await ctxD.close()

    console.log(
      'PASS: e2e-multi-device-sync-emulator (QR pairing + manual Sync Code full profile prefill + owner-name fallback + local staff name preservation + live onSnapshot parts/deletions + wrong-passphrase safety)'
    )
    await ctxA.close()
    await ctxB.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-multi-device-sync-emulator:', err)
  process.exit(1)
})
