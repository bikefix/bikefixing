/**
 * Customer Multi-Device Cloud Sync + Encrypted Backup & Selective Restore E2E Test
 * (Chromium Customer Laptop <-> Firefox Customer Phone)
 *
 * Verifies:
 *   1. Chromium Customer creates bikes (`Brompton M6L` with history & `Specialized Diverge`),
 *      customizes `/notifications` preferences, enables encrypted Cloud Sync, and downloads
 *      a passphrase-encrypted JSON backup (`ENC:...` with zero plaintext leakage).
 *   2. Firefox Customer opens the Device Pairing Link -> BOTH bikes, bike history, and
 *      notification preferences sync live across engines while Firefox keeps its own
 *      device displayName ("Maya Phone").
 *   3. Bidirectional sync: Firefox adds bike notes -> Chromium receives update live.
 *   4. Clean Firefox Customer context imports the encrypted backup file with passphrase and
 *      uses selective restore checkboxes to restore ONLY Bikes & Service History while
 *      leaving App Preferences at default.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  openSyncMore
} from './e2e-helpers.mjs'

const { chromium, firefox } = loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let chromeBrowser
  let firefoxBrowser

  try {
    chromeBrowser = await chromium.launch({ headless: true })
    firefoxBrowser = await firefox.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. CHROMIUM (Customer Laptop): Add bikes, history, notification prefs & Cloud Sync
    // ------------------------------------------------------------------
    const { context: laptopCtx, page: laptopPage } = await createEmulatorPage(chromeBrowser)
    await onboardRole(laptopPage, server.baseUrl, 'customer', 'Maya Laptop')

    await laptopPage.click('[data-testid="btn-add-bike"]')
    await laptopPage.fill('#bike-form-make', 'Brompton')
    await laptopPage.fill('#bike-form-model', 'M6L')
    await laptopPage.fill('#bike-form-notes', 'Rear rack and dynamo hub')
    await laptopPage.click('[data-testid="btn-save-bike"]')
    await laptopPage.waitForFunction(() => (window.HabitualCore.state.bikes || []).length === 1)

    await laptopPage.click('[data-action="toggle-bike-history"]')
    await laptopPage.fill('input[id^="bh-title-"]', 'Replaced rear hinge')
    await laptopPage.click('[data-action="add-bike-history"]')
    await laptopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="bikes-list-section"]')?.textContent || '').includes(
        'Replaced rear hinge'
      )
    )

    // Customize /notifications preferences (turn Awaiting Customer OFF, keep Ready ON)
    await laptopPage.goto(`${server.baseUrl}/notifications?emulator=1`, { waitUntil: 'domcontentloaded' })
    await laptopPage.uncheck('[data-testid="pref-notif-awaiting-customer"]')
    await laptopPage.waitForFunction(
      () => window.HabitualCore.getNotificationPreferences().awaitingCustomer === false
    )

    // Enable Cloud Sync + export passphrase-encrypted JSON backup
    const syncCode = 'CUST' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'maya-multi-device-pass-2026'
    await laptopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await laptopPage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await laptopPage.click('[data-testid="btn-save-passphrase"]')
    await laptopPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkShare = laptopPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await laptopPage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await laptopPage.click('[data-testid="btn-save-firestore-code"]')
    await laptopPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      syncCode
    )

    const rawPairingLink = await laptopPage.evaluate(
      () => window.HabitualCore?.SyncManager?.getDevicePairingLink?.() || ''
    )
    assert.ok(rawPairingLink.includes('#sync?'), 'Expected customer pairing link')
    const ffPairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    await openSyncMore(laptopPage)
    await laptopPage.fill('#backup-passphrase', 'backup-file-secret-2026')
    const [backupDownload] = await Promise.all([
      laptopPage.waitForEvent('download'),
      laptopPage.click('#btn-export-backup')
    ])
    const backupPath = await backupDownload.path()
    const encryptedBackupStr = fs.readFileSync(backupPath, 'utf8')
    assert.ok(encryptedBackupStr.includes('ENC:'), 'Encrypted JSON backup must store ENC: payload')
    assert.ok(!encryptedBackupStr.includes('Brompton'), 'Encrypted backup must have zero plaintext')
    assert.ok(
      !encryptedBackupStr.includes('Replaced rear hinge'),
      'Encrypted backup must not leak bike history plaintext'
    )

    // ------------------------------------------------------------------
    // 2. FIREFOX (Customer Phone): Pairs via link -> receives bikes, history & prefs live!
    // ------------------------------------------------------------------
    const { context: phoneCtx, page: phonePage } = await createEmulatorPage(firefoxBrowser)
    await onboardRole(phonePage, server.baseUrl, 'customer', 'Maya Phone')
    await phonePage.goto(ffPairingUrl, { waitUntil: 'domcontentloaded' })
    await phonePage.waitForSelector('[data-testid="sync-feedback-banner"]')
    await phonePage.waitForFunction(
      () => (window.HabitualCore?.state?.bikes || []).some((b) => b.make === 'Brompton'),
      { timeout: 15000 }
    )

    const phoneHydrated = await phonePage.evaluate(() => ({
      role: window.HabitualCore.state.role,
      displayName: window.HabitualCore.state.profile?.displayName,
      bikeNotes: window.HabitualCore.state.bikes?.[0]?.notes,
      historyTitle: window.HabitualCore.state.bikes?.[0]?.history?.[0]?.title,
      awaitingCustomerPref: window.HabitualCore.getNotificationPreferences().awaitingCustomer
    }))
    assert.equal(phoneHydrated.role, 'customer')
    assert.equal(phoneHydrated.displayName, 'Maya Phone', 'Device-specific name must stay Maya Phone')
    assert.equal(phoneHydrated.bikeNotes, 'Rear rack and dynamo hub')
    assert.equal(phoneHydrated.historyTitle, 'Replaced rear hinge')
    assert.equal(phoneHydrated.awaitingCustomerPref, false)

    // Bidirectional sync: Firefox Phone adds bike #2 -> Chromium Laptop sees bike #2 live!
    await phonePage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await phonePage.click('[data-testid="btn-add-bike"]')
    await phonePage.fill('#bike-form-make', 'Specialized')
    await phonePage.fill('#bike-form-model', 'Diverge')
    await phonePage.click('[data-testid="btn-save-bike"]')

    await laptopPage.waitForFunction(
      () => (window.HabitualCore?.state?.bikes || []).some((b) => b.make === 'Specialized'),
      { timeout: 15000 }
    )

    // ------------------------------------------------------------------
    // 3. CLEAN FIREFOX RESTORE: Encrypted File Selective Import (Bikes ONLY, not Settings)
    // ------------------------------------------------------------------
    const { context: restoreCtx, page: restorePage } = await createEmulatorPage(firefoxBrowser)
    await onboardRole(restorePage, server.baseUrl, 'customer', 'Maya New Phone')
    await restorePage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await openSyncMore(restorePage)
    await restorePage.fill('#backup-passphrase', 'backup-file-secret-2026')
    await restorePage.setInputFiles('#input-import-backup', {
      name: backupDownload.suggestedFilename() || 'bikefix-backup.json',
      mimeType: 'application/json',
      buffer: Buffer.from(encryptedBackupStr, 'utf8')
    })
    await restorePage.waitForSelector('[data-testid="import-backup-options"]')
    await restorePage.click('[data-testid="btn-import-select-none"]')
    await restorePage.check('[data-testid="chk-import-bikes"]')
    await restorePage.click('[data-testid="btn-confirm-import-backup"]')
    await restorePage.waitForFunction(
      () => (window.HabitualCore?.state?.bikes || []).some((b) => b.make === 'Brompton'),
      { timeout: 15000 }
    )
    const restoredState = await restorePage.evaluate(() => ({
      bikesCount: (window.HabitualCore.state.bikes || []).length,
      historyTitle: window.HabitualCore.state.bikes?.[0]?.history?.[0]?.title || '',
      awaitingCustomerPref: window.HabitualCore.getNotificationPreferences().awaitingCustomer
    }))
    assert.equal(restoredState.bikesCount, 1)
    assert.equal(restoredState.historyTitle, 'Replaced rear hinge')
    assert.equal(
      restoredState.awaitingCustomerPref,
      true,
      'Unchecked Settings section must keep default preferences on selective restore'
    )

    console.log(
      'PASS: e2e-customer-multi-device-sync-backup-emulator (Chromium <-> Firefox customer Cloud Sync, bidirectional bike sync, ENC: backup export & selective restore!)'
    )
    await laptopCtx.close()
    await phoneCtx.close()
    await restoreCtx.close()
  } finally {
    if (firefoxBrowser) await firefoxBrowser.close()
    if (chromeBrowser) await chromeBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-customer-multi-device-sync-backup-emulator:', err)
  process.exit(1)
})
