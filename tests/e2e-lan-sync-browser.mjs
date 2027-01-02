/**
 * E2E Test (Real Chromium + Live Zero-Dependency Local LAN Sync Server — No Firebase):
 * Verifies:
 * 1. Boots real `scripts/lan-sync-server.js` with a temp JSON storage file.
 * 2. Device A (Bike Shop Owner) keeps a personal Rider bike isolated from a separate
 *    Workshop bike, then configures LAN Sync and syncs the Workshop bike, part, job, and page.
 * 3. Audits the on-disk `.workshop-sync-data.json` file: verifies all 4 sharded encrypted
 *    buckets (`jobs`, `bikes`, `parts`, `pages`) contain ONLY `ENC:` ciphertext with zero
 *    plaintext leakage of customer/bike/part/cost data.
 * 4. Audits cryptographic auth: unsigned/forged PUT to LAN server is rejected (401/403).
 * 5. Device B (Mechanic) pairs via QR hash `#sync?code=...&pass=...&lan=...&lp=...`,
 *    pulls all 4 sharded buckets, preserves its Mechanic role, and receives live SSE updates
 *    when Device A adds another part without clicking Sync Now.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createLanSyncServer } from '../scripts/lan-sync-server.js'
import {
  loadPlaywright,
  startPreviewServer,
  onboardRole,
  waitForActiveRole,
  getActiveRoleText,
  clickContextMenuItem,
  clickStatusNav,
  openSyncMore
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

async function createPlainPage(browser) {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  return { context, page }
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bikefix-lan-e2e-'))
  const dataFile = path.join(tmpDir, 'workshop-sync-e2e.json')
  const lanServer = createLanSyncServer({ port: 0, dataFile })
  const lanPort = await new Promise((resolve) => {
    lanServer.server.listen(0, '127.0.0.1', () => {
      resolve(lanServer.server.address().port)
    })
  })
  const lanUrl = `http://127.0.0.1:${lanPort}`

  const preview = await startPreviewServer(4181)
  let browser
  try {
    // Health check on live LAN server
    const healthRes = await fetch(`${lanUrl}/health`)
    assert.equal(healthRes.status, 200)
    const healthJson = await healthRes.json()
    assert.equal(healthJson.ok, true)

    browser = await chromium.launch({ headless: true })

    const syncCode = 'LAN' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'lan-zero-knowledge-bikefix-passphrase'

    // ------------------------------------------------------------------
    // 1. DEVICE A (Bike Shop Owner): Add data & sync via Local LAN Server
    // ------------------------------------------------------------------
    const { context: ctxA, page: pageA } = await createPlainPage(browser)
    await onboardRole(pageA, preview.baseUrl, 'shop', 'Pi Workshop')

    await clickContextMenuItem(pageA, 'role')
    await pageA.waitForSelector('#onboarding-display-name')
    await pageA.fill('#onboarding-display-name', 'Private Client Alpha')
    await pageA.click('#btn-choose-customer')
    await waitForActiveRole(pageA, 'Rider')

    await pageA.click('[data-testid="btn-add-bike"]')
    await pageA.fill('#bike-form-make', 'Kona')
    await pageA.fill('#bike-form-model', 'Sutra LTD')
    await pageA.fill('#bike-form-owner', 'Private Client Alpha')
    await pageA.fill('#bike-form-phone', '+44 7700 900123')
    await pageA.click('[data-testid="btn-save-bike"]')

    await clickContextMenuItem(pageA, 'role')
    await pageA.waitForSelector('#onboarding-display-name')
    await pageA.fill('#onboarding-display-name', 'Pi Workshop')
    await pageA.click('#btn-choose-shop')
    await waitForActiveRole(pageA, 'Workshop')

    // Rider bikes are domain-isolated, so create a separate workshop customer bike for this job.
    await pageA.evaluate(async () => {
      await window.HabitualCore.saveBike({
        id: 'bike_lan_workshop_kona',
        make: 'Kona',
        model: 'Sutra LTD',
        phone: '+44 7700 900124',
        customer: { name: 'Workshop Customer Beta', phone: '+44 7700 900124' }
      })
    })
    await pageA.waitForFunction(() =>
      (window.HabitualCore?.state?.bikes || []).some(
        (bike) => bike.make === 'Kona' && bike.model === 'Sutra LTD'
      )
    )

    await pageA.click('[data-testid="btn-new-job"]')
    await pageA.waitForSelector('[data-testid="new-job-customer-search"]')
    assert.equal(
      await pageA.$('#new-job-bike-select'),
      null,
      'Saved-bike dropdown must not show all workshop bikes before selecting a customer'
    )
    await pageA.fill('[data-testid="new-job-customer-search"]', 'Workshop Customer Beta')
    await pageA.waitForSelector('[data-action="pick-existing-customer"]')
    await pageA.click('[data-action="pick-existing-customer"]')
    await pageA.waitForSelector('#new-job-bike-select')
    const savedBikeId = await pageA.evaluate(
      () => (window.HabitualCore?.state?.bikes || []).find((b) => b.model === 'Sutra LTD')?.id || ''
    )
    assert.ok(savedBikeId, 'Expected saved Kona Sutra LTD bike ID')
    assert.equal(
      await pageA.inputValue('#new-job-bike-select'),
      savedBikeId,
      'Picking a 1-bike customer should auto-select their bike'
    )
    await pageA.fill('#new-job-notes', 'Bottom Bracket Overhaul')
    await pageA.click('[data-testid="btn-save-to-todo-job"]')

    // Saving opens the new job page — go back to the jobs list for the parts catalogue
    await pageA.waitForFunction(() => /^\/jobs\/[^/]+$/.test(window.location.pathname))
    await pageA.goto(`${preview.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await clickContextMenuItem(pageA, 'parts')
    await pageA.fill('#cat-part-title', 'Chris King T47 BB')
    await pageA.fill('#cat-part-make', 'Chris King')
    await pageA.fill('#cat-part-item-price', '180')
    await pageA.fill('#cat-part-labour-price', '35')
    await pageA.fill('#cat-part-last-order', '2026-11-15')
    await pageA.click('[data-testid="btn-save-catalogue-part"]')
    await pageA.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Chris King T47 BB')
    )
    // Cost is not shown in the UI any more; seed it behind the scenes via the core API
    await pageA.evaluate(() => {
      const part = window.HabitualCore.getPartsCatalogue().find((p) => p.title === 'Chris King T47 BB')
      if (part) window.HabitualCore.savePrivatePart(part.id, { cost: 112.5 })
    })
    await pageA.click('#btn-close-parts-catalogue')

    // Configure Master Passphrase, Sync Code, and Local LAN Server on /sync
    await pageA.goto(`${preview.baseUrl}/sync`, { waitUntil: 'domcontentloaded' })
    await pageA.waitForSelector('[data-testid="input-sync-passphrase"]')
    await pageA.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await pageA.click('[data-testid="btn-save-passphrase"]')
    await pageA.waitForSelector('[data-testid="passphrase-status-badge"]')

    // Enable Pair Another Device so we can set syncCode and copy the QR pairing link
    const chkShare = pageA.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await pageA.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await pageA.click('[data-testid="btn-save-firestore-code"]')

    // Enable Local LAN Sync (disable Firestore so this is 100% LAN-only!)
    const chkFs = pageA.locator('[data-testid="chk-sync-firestore"]')
    if (await chkFs.isChecked()) await chkFs.uncheck()
    await openSyncMore(pageA)
    await pageA.fill('[data-testid="input-lan-sync-url"]', lanUrl)
    await pageA.click('[data-testid="btn-save-lan-sync"]')

    await pageA.waitForFunction(() =>
      document
        .querySelector('[data-testid="sync-feedback-banner"]')
        ?.textContent.includes('Connected to Local LAN Sync Server')
    )

    // Push all 4 sharded encrypted buckets to the LAN server
    await pageA.click('[data-testid="btn-trigger-sync"]')

    // Wait for the encrypted JSON file on disk to contain all 4 sharded buckets
    let diskRaw = ''
    for (let i = 0; i < 40; i++) {
      if (fs.existsSync(dataFile)) {
        diskRaw = fs.readFileSync(dataFile, 'utf8')
        if (
          diskRaw.includes('"jobs"') &&
          diskRaw.includes('"bikes"') &&
          diskRaw.includes('"parts"') &&
          diskRaw.includes('"pages"') &&
          diskRaw.includes('ENC:')
        ) {
          break
        }
      }
      await new Promise((r) => setTimeout(r, 150))
    }

    const diskParsed = JSON.parse(diskRaw)
    const chan = diskParsed[syncCode]
    assert.ok(chan, `Expected channel ${syncCode} in LAN storage file`)
    for (const b of ['jobs', 'bikes', 'parts', 'pages']) {
      assert.ok(
        chan.buckets?.[b]?.ciphertext?.startsWith('ENC:'),
        `Bucket "${b}" must store AES-256-GCM ENC: ciphertext`
      )
    }
    for (const secret of [
      'Private Client Alpha',
      'Sutra LTD',
      'Workshop Customer Beta',
      'Chris King T47 BB',
      '112.50',
      '+44 7700 900123',
      '+44 7700 900124'
    ]) {
      assert.ok(!diskRaw.includes(secret), `LAN disk file must never leak plaintext "${secret}"`)
    }

    // ------------------------------------------------------------------
    // 2. SECURITY AUDIT: Unsigned / unauthorized PUT must be rejected
    // ------------------------------------------------------------------
    const forgeRes = await fetch(`${lanUrl}/workshop_sync/${syncCode}/jobs`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ciphertext: 'ENC:forgedciphertext',
        writerPublicKey: 'invalid-key',
        signature: 'invalid-sig',
        updatedAt: Date.now()
      })
    })
    assert.ok(
      forgeRes.status === 401 || forgeRes.status === 403,
      `Expected 401/403 on forged LAN PUT, got ${forgeRes.status}`
    )

    // Extract the pairing link (which contains code, pass, lan, and owner-signed lp pairingProof)
    const pairingLink = await pageA.evaluate(async () => {
      const core = window.HabitualCore
      if (core?.SyncTargets?.LocalLAN?.createPairingProof) {
        await core.SyncTargets.LocalLAN.createPairingProof(core.SyncTargets.Firestore.getSyncCode()).catch(() => {})
      }
      return core?.SyncManager?.getDevicePairingLink?.() || ''
    })
    assert.ok(pairingLink.includes('#sync?'), 'Expected #sync? pairing link')
    assert.ok(pairingLink.includes('lan='), 'Expected lan= URL in pairing link')

    // ------------------------------------------------------------------
    // 3. DEVICE B (Mechanic): Pair via QR link, pull all 4 buckets over LAN,
    //    preserve Mechanic role, and receive live SSE update from Device A
    // ------------------------------------------------------------------
    const { context: ctxB, page: pageB } = await createPlainPage(browser)
    await onboardRole(pageB, preview.baseUrl, 'mechanic', 'Workshop Tablet')

    await pageB.goto(pairingLink, { waitUntil: 'domcontentloaded' })
    await pageB.waitForSelector('[data-testid="sync-feedback-banner"]')
    await pageB.goto(`${preview.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await waitForActiveRole(pageB)
    const roleDataB = await pageB.evaluate(() => ({
      riderBikeCount: window.HabitualCore.riderState.bikes.length,
      workshopBikeModels: window.HabitualCore.workshopState.bikes.map((bike) => bike.model)
    }))
    assert.equal(roleDataB.riderBikeCount, 0, 'Workshop LAN pairing must not sync personal Rider bikes')
    assert.ok(roleDataB.workshopBikeModels.includes('Sutra LTD'))

    // Device B preserves its local Workshop identity ("Workshop Tablet") and sees the ToDo job + synced part
    const badgeB = await getActiveRoleText(pageB)
    assert.ok(badgeB.includes('Workshop'), 'Device B must preserve Workshop role after LAN pairing')
    assert.ok(badgeB.includes('Workshop Tablet'), 'Device B must preserve its per-device displayName after LAN pairing')

    await clickStatusNav(pageB, 'ToDo')
    await pageB.waitForFunction(() => {
      const jobs = window.HabitualCore?.state?.jobs || []
      return jobs.some(
        (j) =>
          (j.name === 'Kona Sutra LTD' || (j.theBike?.make === 'Kona' && j.theBike?.model === 'Sutra LTD')) &&
          j.description?.includes('Bottom Bracket Overhaul')
      )
    }, { timeout: 15000 })

    await clickContextMenuItem(pageB, 'parts')
    await pageB.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Chris King T47 BB')
    )

    // Live SSE sync: Device A adds a new part -> appears live on Device B without clicking Sync Now!
    await pageA.goto(`${preview.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await clickContextMenuItem(pageA, 'parts')
    await pageA.fill('#cat-part-title', 'Phil Wood Grease')
    await pageA.fill('#cat-part-item-price', '14')
    await pageA.fill('#cat-part-labour-price', '0')
    await pageA.click('[data-testid="btn-save-catalogue-part"]')

    await pageB.waitForFunction(
      () =>
        document.querySelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
          ?.textContent.includes('2 items'),
      { timeout: 15000 }
    )
    await pageB.click('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn')
    await pageB.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="parts-catalogue-table"]')
          ?.textContent.includes('Phil Wood Grease'),
      { timeout: 15000 }
    )

    console.log(
      'PASS: e2e-lan-sync-browser (Real Local LAN Server + 4 sharded ENC: buckets + ECDSA 401/403 + QR pairing + live SSE sync!)'
    )
    await ctxA.close()
    await ctxB.close()
  } finally {
    if (browser) await browser.close()
    preview.stop()
    await new Promise((r) => lanServer.server.close(r))
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}

run().catch((err) => {
  console.error('FAILED e2e-lan-sync-browser:', err)
  process.exit(1)
})
