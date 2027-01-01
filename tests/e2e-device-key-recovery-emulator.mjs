/**
 * Device Unique Keys Storage & Recovery E2E Test (Firestore Emulator)
 *
 * Verifies end-to-end across clean browser contexts:
 *   1. Shop Owner creates a workshop, publishes to create BOTH device unique keys:
 *      - ECDSA P-256 signing keypair (`bikefix_ec_keypair`)
 *      - ECDH P-256 booking inbox keypair (`bikefix_booking_ecdh_keypair`)
 *      enables Cloud Sync, and generates a 24-digit offline Recovery Code.
 *   2. Exports a passphrase-encrypted `.jsonl` backup with Reed-Solomon parity trailer
 *      and verifies zero plaintext leakage (`Camden Key Lab`, `shopOwnerKeypair`, `privateKeyJwk`).
 *   3. Flow A (Backup Recovery + RS repair): Corrupts a burst of bytes inside an encrypted
 *      record line, imports on a clean browser context with the passphrase, confirms RS repairs
 *      the corruption and restores the exact ECDSA signing keypair AND ECDH booking keypair.
 *   4. Flow B (24-digit Recovery Code Recovery): Opens the pairing link on another clean `shop`
 *      browser context, confirms it keeps its own temporary device keypair until unlocked,
 *      rejects a wrong Recovery Code, and unlocks the exact original Shop Owner ECDSA keypair
 *      via `#btn-unlock-owner-key`.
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
    // 1. CHROMIUM OWNER: Create workshop, publish keys, enable sync & Recovery Code
    // ------------------------------------------------------------------
    const { context: ownerCtx, page: ownerPage } = await createEmulatorPage(chromeBrowser)
    await onboardRole(ownerPage, server.baseUrl, 'shop', 'Marcus Key Owner', {
      shopName: 'Camden Key Lab',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })

    // Ensure both ECDSA signing keypair and ECDH booking inbox keypair are created & persisted
    const ownerKeys = await ownerPage.evaluate(async () => {
      const ecKp = await window.HabitualCore.CryptoKeys.getOrCreateUserKeyPair()
      const ecdhKp = await window.HabitualCore.CryptoKeys.getOrCreateBookingKeyPair()
      window.HabitualCore.CLIENT_ID = ecKp.publicKeyBase64
      window.HabitualCore.state.profile.bookingEncryptionPublicKey = ecdhKp.publicKeyBase64
      window.HabitualCore.state.profile.bookingEncryptionPrivateKeyJwk = ecdhKp.privateKeyJwk
      window.HabitualCore.saveState(true)
      return {
        ecPublicKey: ecKp.publicKeyBase64,
        ecdhPublicKey: ecdhKp.publicKeyBase64
      }
    })
    assert.ok(ownerKeys.ecPublicKey.length > 50, 'Expected ECDSA signing public key')
    assert.ok(ownerKeys.ecdhPublicKey.length > 50, 'Expected ECDH booking public key')

    // Enable Cloud Sync + generate 24-digit Recovery Code (wraps owner ECDSA key into workshop_sync)
    const syncCode = 'KEYR' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const syncPass = 'key-recovery-sync-pass-2026'
    const backupPass = 'key-recovery-backup-pass-2026'

    await ownerPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownerPage.fill('[data-testid="input-sync-passphrase"]', syncPass)
    await ownerPage.click('[data-testid="btn-save-passphrase"]')
    await ownerPage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkShare = ownerPage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await ownerPage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await ownerPage.click('[data-testid="btn-save-firestore-code"]')
    await ownerPage.waitForFunction(
      (code) =>
        (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
          code
        ),
      syncCode
    )

    await openSyncMore(ownerPage)
    await ownerPage.click('#btn-generate-recovery-code')
    await ownerPage.waitForSelector('[data-testid="one-time-recovery-code-box"] code')
    const recoveryCode = (
      await ownerPage.textContent('[data-testid="one-time-recovery-code-box"] code')
    ).trim()
    assert.ok(recoveryCode.length >= 20, 'Expected 24-digit Recovery Code')

    // Force push so wrappedShopOwnerKeypair is definitely written to Firestore Emulator
    await ownerPage.evaluate(() =>
      window.HabitualCore.SyncManager.broadcastWrite(window.HabitualCore.getPayloadFromState(), {
        force: true,
        throwOnError: true
      })
    )

    const rawPairingLink = await ownerPage.evaluate(
      () => window.HabitualCore?.SyncManager?.getDevicePairingLink?.() || ''
    )
    assert.ok(rawPairingLink.includes('#sync?'), 'Expected owner pairing link')
    const pairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // Export passphrase-encrypted JSONL backup with RS trailer
    await ownerPage.fill('#backup-passphrase', backupPass)
    const [backupDownload] = await Promise.all([
      ownerPage.waitForEvent('download'),
      ownerPage.click('#btn-export-backup')
    ])
    const filename = backupDownload.suggestedFilename() || 'bikefix_backup.jsonl'
    assert.ok(filename.endsWith('.jsonl'), `Expected .jsonl backup filename, got ${filename}`)
    const backupStr = fs.readFileSync(await backupDownload.path(), 'utf8')
    const lines = backupStr.trim().split('\n')
    assert.ok(lines[0].includes('bikefix-jsonl-v1'), 'Expected JSONL meta header')
    assert.ok(lines[lines.length - 1].includes('"t":"rs"'), 'Expected RS parity trailer')
    assert.ok(backupStr.includes('\nENC:'), 'Expected per-line ENC: ciphertext records')
    assert.ok(!backupStr.includes('Camden Key Lab'), 'Encrypted backup must leak zero plaintext')
    assert.ok(!backupStr.includes('shopOwnerKeypair'), 'Must not leak key record type')
    assert.ok(!backupStr.includes('privateKeyJwk'), 'Must not leak privateKeyJwk')

    // ------------------------------------------------------------------
    // 2. FLOW A: Clean Firefox restores corrupted encrypted `.jsonl` backup (RS repair + keys!)
    // ------------------------------------------------------------------
    const encIdx = backupStr.indexOf('\nENC:')
    const chars = backupStr.split('')
    for (let i = 0; i < 16; i++) {
      const p = encIdx + 20 + i
      chars[p] = chars[p] === 'A' ? 'B' : 'A'
    }
    const corruptedBackupStr = chars.join('')

    const { context: restoreCtx, page: restorePage } = await createEmulatorPage(firefoxBrowser)
    await restorePage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    const freshKeyA = await restorePage.evaluate(async () => {
      const kp = await window.HabitualCore.CryptoKeys.getOrCreateUserKeyPair()
      return kp.publicKeyBase64
    })
    assert.notEqual(freshKeyA, ownerKeys.ecPublicKey, 'Replacement device must start with distinct key')

    await openSyncMore(restorePage)
    await restorePage.fill('#backup-passphrase', backupPass)
    await restorePage.setInputFiles('#input-import-backup', {
      name: filename,
      mimeType: 'application/x-ndjson',
      buffer: Buffer.from(corruptedBackupStr, 'utf8')
    })
    await restorePage.waitForSelector('[data-testid="import-backup-options"]')
    const loadBanner = await restorePage.textContent('[data-testid="sync-feedback-banner"]')
    assert.ok(
      /repaired \d+ corrupted byte/i.test(loadBanner || ''),
      `Expected RS repair notice in banner, got: ${loadBanner}`
    )
    assert.equal(
      await restorePage.isChecked('[data-testid="chk-import-signingKey"]'),
      true,
      'Signing key checkbox must default to checked'
    )
    await restorePage.click('[data-testid="btn-confirm-import-backup"]')
    await restorePage.waitForFunction(
      (expected) => window.HabitualCore.CLIENT_ID === expected,
      ownerKeys.ecPublicKey,
      { timeout: 15000 }
    )
    const restoredKeysA = await restorePage.evaluate(async () => ({
      ecPublicKey: (await window.HabitualCore.CryptoKeys.getOrCreateUserKeyPair()).publicKeyBase64,
      ecdhPublicKey: window.HabitualCore.state.profile?.bookingEncryptionPublicKey || ''
    }))
    assert.equal(restoredKeysA.ecPublicKey, ownerKeys.ecPublicKey)
    assert.equal(restoredKeysA.ecdhPublicKey, ownerKeys.ecdhPublicKey)

    // ------------------------------------------------------------------
    // 3. FLOW B: Clean Firefox recovers Owner ECDSA key via 24-digit Recovery Code
    // ------------------------------------------------------------------
    const { context: recCtx, page: recPage } = await createEmulatorPage(firefoxBrowser)
    await onboardRole(recPage, server.baseUrl, 'shop', 'Replacement Owner', {
      shopName: 'Temp Workshop'
    })
    const tempKeyB = await recPage.evaluate(async () => {
      const kp = await window.HabitualCore.CryptoKeys.getOrCreateUserKeyPair()
      return kp.publicKeyBase64
    })
    assert.notEqual(tempKeyB, ownerKeys.ecPublicKey)

    await recPage.goto(pairingUrl, { waitUntil: 'domcontentloaded' })
    await openSyncMore(recPage)
    await recPage.waitForSelector('[data-testid="unlock-owner-key-box"]', { timeout: 15000 })

    // Must NOT auto-adopt the owner key without the Recovery Code
    const beforeUnlockKey = await recPage.evaluate(() => window.HabitualCore.CLIENT_ID)
    assert.equal(beforeUnlockKey, tempKeyB, 'Must not auto-adopt owner key before Recovery Code')

    // Wrong Recovery Code must fail cleanly
    await recPage.fill('[data-testid="input-unlock-owner-key-code"]', '0000-0000-0000-0000-0000-0000')
    await recPage.click('[data-testid="btn-unlock-owner-key"]')
    await recPage.waitForFunction(
      () =>
        document
          .querySelector('[data-testid="sync-feedback-banner"]')
          ?.getAttribute('data-feedback-type') === 'error',
      { timeout: 10000 }
    )

    // Correct Recovery Code restores exact original Shop Owner ECDSA keypair
    await recPage.fill('[data-testid="input-unlock-owner-key-code"]', recoveryCode)
    await recPage.click('[data-testid="btn-unlock-owner-key"]')
    await recPage.waitForFunction(
      (expected) => window.HabitualCore.CLIENT_ID === expected,
      ownerKeys.ecPublicKey,
      { timeout: 15000 }
    )
    const afterUnlockKey = await recPage.evaluate(async () => {
      const kp = await window.HabitualCore.CryptoKeys.getOrCreateUserKeyPair()
      return kp.publicKeyBase64
    })
    assert.equal(afterUnlockKey, ownerKeys.ecPublicKey)

    console.log(
      'PASS: e2e-device-key-recovery-emulator (Encrypted JSONL + RS burst repair + ECDSA/ECDH keypair restore + 24-digit Recovery Code unlock!)'
    )
    await ownerCtx.close()
    await restoreCtx.close()
    await recCtx.close()
  } finally {
    if (firefoxBrowser) await firefoxBrowser.close()
    if (chromeBrowser) await chromeBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-device-key-recovery-emulator:', err)
  process.exit(1)
})
