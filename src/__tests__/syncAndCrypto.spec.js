// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import localFirst, { getStatus, generateQRCodeSVG } from '../localFirst.js'
import { CryptoKeys, E2EE } from '../crypto.js'
import {
  STORAGE_KEYS,
  LEGACY_STORAGE_KEYS,
  migrateLegacyStorageKeys,
  SIGNING_CONTRACTS
} from '../core/constants.js'
import jsQR from 'jsqr'
import { encodeQRMatrix } from '../qr.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderSyncView } from '../views/SyncView.js'
import {
  createLanSyncServer,
  buildLanSyncSignaturePayload,
  buildLanRevokePayload
} from '../../scripts/lan-sync-server.js'
import { renderSelectedShopFooter, checkURLHashForDeviceSync } from '../views/viewUtils.js'

describe('Sync, Encryption, LAN & Conflict Resolution', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('migrates legacy Habitual storage keys to Bikefix keys without losing state or sync settings', () => {
    const savedState = JSON.stringify({
      version: 3,
      role: 'shop',
      profile: { displayName: 'Alex', shopName: 'Camden Bikefix' },
      jobs: []
    })
    localStorage.setItem(LEGACY_STORAGE_KEYS.STATE, savedState)
    localStorage.setItem(LEGACY_STORAGE_KEYS.SYNC_CODE, 'OLD123')
    localStorage.setItem(LEGACY_STORAGE_KEYS.SYNC_TARGETS, '["firestore"]')
    localStorage.setItem(LEGACY_STORAGE_KEYS.SYNC_PASSPHRASE, 'existing-passphrase')
    localStorage.setItem(LEGACY_STORAGE_KEYS.SYNC_SHARE_MODE, 'true')

    expect(migrateLegacyStorageKeys()).toEqual([])

    expect(localStorage.getItem(STORAGE_KEYS.STATE)).toBe(savedState)
    expect(localStorage.getItem(STORAGE_KEYS.SYNC_CODE)).toBe('OLD123')
    expect(localStorage.getItem(LEGACY_STORAGE_KEYS.STATE)).toBeNull()
    expect(localStorage.getItem(LEGACY_STORAGE_KEYS.SYNC_CODE)).toBeNull()

    localFirst.resetState()
    localFirst.loadState()
    expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
    expect(localFirst.SyncManager.settings.enabledTargets).toEqual(['firestore'])
    expect(localFirst.SyncManager.settings.passphrase).toBe('existing-passphrase')
  })

  it('encrypts and decrypts job payloads with Zero-Knowledge AES-256-GCM (ENC:...)', async () => {
    const samplePayload = {
      habitId: 'job_test_1',
      name: 'Trek Domane',
      status: 'ToDo',
      services: [{ title: 'Puncture Repair', price: 15, num: 1 }]
    }
    const passphrase = 'shop_secret_key_1234'

    const ciphertext = await E2EE.encrypt(samplePayload, passphrase)
    expect(ciphertext.startsWith('ENC:')).toBe(true)

    const decrypted = await E2EE.decrypt(ciphertext, passphrase)
    expect(decrypted).toEqual(samplePayload)

    // Wrong passphrase must fail decryption
    await expect(E2EE.decrypt(ciphertext, 'wrong_passphrase')).rejects.toThrow()
  })

  it('executes the 3-step ECDSA P-256 signature verification & E2EE decryption pipeline', async () => {
    const docId = 'share_job_99'
    const passphrase = 'shared_job_passphrase'
    const jobPayload = {
      habitId: 'job_99',
      name: 'Specialized Allez',
      status: 'AwaitingParts',
      theBike: { make: 'Specialized', model: 'Allez', color: '#D50000' }
    }

    const keyPair = await CryptoKeys.getOrCreateUserKeyPair()
    expect(keyPair.publicKeyBase64).toBeTruthy()

    const dataHash = localFirst.computeDataHash(jobPayload)
    const ciphertext = await E2EE.encrypt(jobPayload, passphrase)
    const signedString = `${docId}:${ciphertext}:${dataHash}`
    const signature = await CryptoKeys.signPayload(keyPair.privateKey, signedString)

    // Valid signed shared document passes 3-step pipeline
    const validCloudDoc = {
      ciphertext,
      hashOfdata: dataHash,
      writerPublicKey: keyPair.publicKeyBase64,
      ownerPublicKey: keyPair.publicKeyBase64,
      allowedPublicKeys: [keyPair.publicKeyBase64],
      signature
    }

    const verifiedAndDecrypted =
      await localFirst.SyncTargets.Firestore.verifyAndDecryptSharedDocument(
        docId,
        validCloudDoc,
        passphrase
      )
    expect(verifiedAndDecrypted.name).toBe('Specialized Allez')
    expect(verifiedAndDecrypted.status).toBe('AwaitingParts')

    // Step 1 check: Unauthorized writer key must be rejected before decryption
    const otherKeys = await CryptoKeys.generateKeyPair()
    const otherPubBase64 = await CryptoKeys.exportPublicKey(otherKeys.publicKey)
    const otherSig = await CryptoKeys.signPayload(otherKeys.privateKey, signedString)
    const unauthorizedDoc = {
      ...validCloudDoc,
      writerPublicKey: otherPubBase64,
      signature: otherSig
    }
    await expect(
      localFirst.SyncTargets.Firestore.verifyAndDecryptSharedDocument(
        docId,
        unauthorizedDoc,
        passphrase
      )
    ).rejects.toThrow(/Unauthorized writer public key/)

    // Step 2 check: Tampered signature/hash must be rejected
    const tamperedDoc = {
      ...validCloudDoc,
      hashOfdata: 'tampered_hash'
    }
    await expect(
      localFirst.SyncTargets.Firestore.verifyAndDecryptSharedDocument(
        docId,
        tamperedDoc,
        passphrase
      )
    ).rejects.toThrow(/Invalid signature/)
  })

  it('merges local and remote state payloads using Habitual conflict resolution', () => {
    const localPayload = {
      version: 2,
      updatedAt: 1000,
      role: 'shop',
      habits: [
        {
          id: 'job_1',
          name: 'Local Bike',
          updatedAt: 1000,
          Booked: '100',
          logs: { '2026-11-19': { count: 1, note: 'Booked in' } }
        }
      ],
      updateLog: []
    }

    const remotePayload = {
      version: 2,
      updatedAt: 2000,
      role: 'shop',
      habits: [
        {
          id: 'job_1',
          name: 'Local Bike',
          updatedAt: 2000,
          Booked: '100',
          Ready: '200',
          logs: { '2026-11-19': { count: 2, note: 'Wheel trued and ready', status: 'Ready' } }
        },
        {
          id: 'job_2',
          name: 'Second Bike',
          updatedAt: 1500,
          Booked: '150',
          logs: {}
        }
      ],
      updateLog: []
    }

    const merged = localFirst.mergeStatePayloads(localPayload, remotePayload)
    expect(merged.jobs.length).toBe(2)
    const mergedJob1 = merged.jobs.find((h) => h.id === 'job_1')
    expect(getStatus(mergedJob1)).toBe('Ready')
    expect(mergedJob1.logs['2026-11-19'].note).toBe('Wheel trued and ready')
  })

  it('renders Local-First Identity & Data Sync view in place of legacy LoginView', () => {
    const container = document.createElement('div')
    const app = { user: false }
    renderLoginView(container, app)

    expect(container.querySelector('[data-testid="local-identity-view"]')).not.toBeNull()
    container.querySelector('[data-testid="select-role-shop"]').click()

    expect(localFirst.state.role).toBe('shop')
    expect(app.user.role).toBe('shop')
  })

  it('automatically migrates from localStorage to IndexedDB when running out of space or hitting QuotaExceededError', async () => {
    expect(localFirst.activeStorageEngine).toBe('localStorage')

    const idbSetSpy = vi
      .spyOn(localFirst.IndexedDBDriver, 'setItem')
      .mockResolvedValue(undefined)

    const migrationEvents = []
    const unsub = localFirst.subscribe((detail) => {
      if (detail && detail.type === 'storage_migrated') {
        migrationEvents.push(detail)
      }
    })

    // Case 1: Running out of space threshold exceeded
    localFirst.localStorageQuotaThresholdBytes = 200 // Force low threshold (200 bytes)
    localFirst.setRole('shop', { displayName: 'Camden Bikefix' })
    await localFirst.saveJob({
      id: 'job_large_1',
      name: 'Cargo Bike Overhaul',
      description: 'Large job payload triggering automatic migration to IndexedDB'
    })

    await new Promise((r) => setTimeout(r, 20))
    expect(localFirst.activeStorageEngine).toBe('indexedDB')
    expect(localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE)).toBe('indexedDB')
    expect(idbSetSpy).toHaveBeenCalled()
    expect(migrationEvents.length).toBeGreaterThanOrEqual(1)
    expect(migrationEvents[0].from).toBe('localStorage')
    expect(migrationEvents[0].to).toBe('indexedDB')

    // Case 2: Reactive QuotaExceededError thrown by localStorage.setItem
    localFirst.setStorageEngine('localStorage')
    localFirst.localStorageQuotaThresholdBytes = 4 * 1024 * 1024
    expect(localFirst.activeStorageEngine).toBe('localStorage')

    const origSetItem = Storage.prototype.setItem
    let threwOnce = false
    Storage.prototype.setItem = function (k, v) {
      if (k === localFirst.STORAGE_KEY && !threwOnce) {
        threwOnce = true
        const err = new Error('QuotaExceededError: The quota has been exceeded.')
        err.name = 'QuotaExceededError'
        throw err
      }
      return origSetItem.call(this, k, v)
    }

    try {
      localFirst.saveState()
      await new Promise((r) => setTimeout(r, 20))
      expect(localFirst.activeStorageEngine).toBe('indexedDB')
      expect(localStorage.getItem(STORAGE_KEYS.STORAGE_ENGINE)).toBe('indexedDB')

      // Verify Local Storage Engine controls/labels are hidden from the user in both LoginView & JobsView
      const loginContainer = document.createElement('div')
      renderLoginView(loginContainer, {})
      expect(loginContainer.querySelector('#btn-engine-ls')).toBeNull()
      expect(loginContainer.querySelector('#btn-engine-idb')).toBeNull()
      expect(loginContainer.textContent).not.toContain('Local Storage Engine')

      const jobsContainer = document.createElement('div')
      renderJobsView(jobsContainer, {})
      const pill = jobsContainer.querySelector('[data-testid="active-storage-pill"]')
      expect(pill).toBeNull()
      expect(jobsContainer.textContent).not.toContain('indexedDB')
      expect(jobsContainer.textContent).not.toContain('localStorage')
    } finally {
      Storage.prototype.setItem = origSetItem
      unsub()
      idbSetSpy.mockRestore()
    }
  })

  it('supports Habitual multi-device data sharing via Master Passphrase, Sync Channel Code, QR code pairing, and encrypted /habit_data/{syncCode} sync', async () => {
    // 1. Device A: Bike Shop Owner sets up bikes, parts catalogue, and jobs locally
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    const savedBike = await localFirst.saveBike({
      id: 'bike_sync_brompton',
      make: 'Brompton',
      model: 'C Line Explore',
      color: '#009688',
      history: [{ id: 'hist_1', date: '2026-02-01', title: 'Hinge clamp replaced' }]
    })
    expect(savedBike.id).toBe('bike_sync_brompton')

    await localFirst.savePart({
      id: 'part_sync_chain',
      title: 'Brompton 6-Speed Chain',
      itemPrice: 24,
      labourPrice: 15
    })

    await localFirst.saveJob({
      id: 'job_sync_1',
      name: 'Brompton C Line Service',
      bike: 'bike_sync_brompton',
      status: 'ToDo',
      services: [{ title: 'Full Annual Service', price: 75, num: 1 }]
    })

    // Mock Firestore /habit_data/{syncCode} cloud store
    const cloudHabitDataDocs = {}
    const startLiveSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'startLiveSync')
      .mockResolvedValue(undefined)
    const stopLiveSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'stopLiveSync')
      .mockImplementation(() => {})
    const initSpy = vi.spyOn(localFirst.SyncTargets.Firestore, 'init').mockImplementation(() => {
      localFirst.SyncTargets.Firestore.db = {
        collection: (colName) => {
          if (colName !== 'workshop_sync') throw new Error('Unexpected collection ' + colName)
          return {
            doc: (docId) => ({
              get: () =>
                Promise.resolve({
                  exists: Boolean(cloudHabitDataDocs[docId]),
                  data: () => cloudHabitDataDocs[docId] || null
                }),
              set: (data, opts) => {
                cloudHabitDataDocs[docId] =
                  opts && opts.merge
                    ? { ...(cloudHabitDataDocs[docId] || {}), ...data }
                    : { ...data }
                return Promise.resolve()
              }
            })
          }
        }
      }
      return Promise.resolve(localFirst.SyncTargets.Firestore.db)
    })

    try {
      // 2. Device A configures Master Passphrase & Sync Channel Code and uploads encrypted store
      localFirst.SyncTargets.Firestore.setSyncCode('HAB-BIKE99')
      expect(localFirst.SyncTargets.Firestore.getSyncCode()).toBe('HAB-BIKE99')

      const passRes = await localFirst.SyncManager.updatePassphrase('MasterWorkshopKey2026!')
      expect(passRes.success).toBe(true)
      expect(passRes.ciphertext.startsWith('ENC:')).toBe(true)

      localFirst.SyncManager.toggleTarget('firestore', true)
      await localFirst.SyncManager.broadcastWrite()

      // Verify /habit_data/HAB-BIKE99 holds zero-knowledge AES-256-GCM ciphertext
      expect(cloudHabitDataDocs['HAB-BIKE99']).toBeDefined()
      expect(cloudHabitDataDocs['HAB-BIKE99'].ciphertext.startsWith('ENC:')).toBe(true)
      expect(cloudHabitDataDocs['HAB-BIKE99'].ciphertext).not.toContain('Brompton C Line Service')

      // Verify a different device with the WRONG Master Passphrase cannot overwrite the channel
      await expect(
        localFirst.SyncTargets.Firestore.validateChannelAccess('HAB-BIKE99', 'WrongPassphrase')
      ).rejects.toThrow(/different Master Passphrase/)

      // 3. Render dedicated SyncView (/sync) in "Pair Another Device" mode and verify QR code SVG & pairing link
      //    and verify LoginView (/login) does NOT display sync UI
      localStorage.setItem(STORAGE_KEYS.SYNC_SHARE_MODE, 'true')
      const loginOnlyContainer = document.createElement('div')
      renderLoginView(loginOnlyContainer, {})
      expect(loginOnlyContainer.querySelector('[data-testid="multi-device-sync-section"]')).toBeNull()
      expect(loginOnlyContainer.querySelector('[data-testid="lan-sync-section"]')).toBeNull()

      const syncContainer = document.createElement('div')
      renderSyncView(syncContainer, {})

      const syncCodeInput = syncContainer.querySelector('[data-testid="input-firestore-sync-code"]')
      expect(syncCodeInput).not.toBeNull()
      expect(syncCodeInput.value).toBe('HAB-BIKE99')

      const qrDisplay = syncContainer.querySelector('[data-testid="firestore-sync-qr-display"]')
      expect(qrDisplay).not.toBeNull()
      expect(qrDisplay.innerHTML).toContain('<svg')

      const pairingLink = localFirst.SyncManager.getDevicePairingLink()
      expect(pairingLink).toContain('/sync#sync?code=HAB-BIKE99')
      expect(pairingLink).toContain('pass=MasterWorkshopKey2026!')

      // 4. Device B starts completely blank and pairs using the Sync Code + Master Passphrase
      localStorage.clear()
      localFirst.resetState()
      expect(localFirst.state.habits.length).toBe(0)
      expect(localFirst.state.bikes.length).toBe(0)
      expect(localFirst.state.parts.length).toBe(0)

      await localFirst.SyncManager.pairDevice('hab-bike99', 'MasterWorkshopKey2026!')

      expect(localFirst.SyncTargets.Firestore.getSyncCode()).toBe('HAB-BIKE99')
      expect(localFirst.SyncManager.isTargetEnabled('firestore')).toBe(true)
      expect(localFirst.state.habits.length).toBe(1)
      expect(localFirst.state.habits[0].name).toBe('Brompton C Line Service')
      expect(localFirst.state.bikes.length).toBe(1)
      expect(localFirst.state.bikes[0].model).toBe('C Line Explore')
      expect(localFirst.getPartsCatalogue('shop_camden_bikefix').length).toBe(1)
      expect(localFirst.getPartsCatalogue('shop_camden_bikefix')[0].title).toBe(
        'Brompton 6-Speed Chain'
      )
    } finally {
      startLiveSpy.mockRestore()
      stopLiveSpy.mockRestore()
      initSpy.mockRestore()
    }
  })

  it('syncs shared jobs through Firestore using the local copy until real content changes (ignoring signature/timestamp-only updates)', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    const userKp = await CryptoKeys.getOrCreateUserKeyPair()
    localFirst.CLIENT_ID = userKp.publicKeyBase64

    const docId = 'share_doc_brompton_1'
    const passphrase = 'SharedJobSecretKey123'

    await localFirst.saveJob({
      id: 'job_shared_1',
      name: 'Brompton Rear Hinge Repair',
      status: 'ToDo',
      customer: { name: 'Alex', phone: '+447700900123', email: 'alex@example.com' },
      phone: '+447700900123',
      services: [{ title: 'Rear Hinge Pin & Bushings', price: 65, num: 1 }],
      sharing: {
        enabled: true,
        docId,
        collection: docId,
        password: passphrase,
        readOnly: false,
        enableChat: true
      }
    })

    const shareStore = {}
    const shareSnapshotListeners = []
    let shareSetCount = 0

    const initSpy = vi.spyOn(localFirst.SyncTargets.Firestore, 'init').mockImplementation(() => {
      localFirst.SyncTargets.Firestore.db = {
        collection: (colName) => {
          if (colName === 'shared_jobs') {
            return {
              doc: (id) => ({
                get: () =>
                  Promise.resolve({
                    exists: Boolean(shareStore[id]),
                    data: () => shareStore[id] || null
                  }),
                set: (data, opts) => {
                  shareSetCount++
                  shareStore[id] =
                    opts && opts.merge ? { ...(shareStore[id] || {}), ...data } : { ...data }
                  return Promise.resolve()
                },
                onSnapshot: (cb) => {
                  shareSnapshotListeners.push(cb)
                  return () => {}
                }
              })
            }
          }
          if (colName === 'job_chats') {
            return {
              doc: () => ({
                collection: () => ({
                  onSnapshot: () => () => {}
                })
              })
            }
          }
          throw new Error('Unexpected collection ' + colName)
        }
      }
      return Promise.resolve(localFirst.SyncTargets.Firestore.db)
    })

    try {
      const job = localFirst.state.habits.find((h) => h.id === 'job_shared_1')

      // 1. Initial upload writes to Firestore /share/{docId}
      await localFirst.SyncTargets.Firestore.uploadPerHabitBackup(job)
      expect(shareSetCount).toBe(1)
      expect(shareStore[docId]).toBeDefined()
      expect(shareStore[docId].ciphertext.startsWith('ENC:')).toBe(true)

      // 2. Calling uploadPerHabitBackup again when only updatedAt timestamp changed does NOT write to Firestore
      job.updatedAt = Date.now() + 60000
      await localFirst.SyncTargets.Firestore.uploadPerHabitBackup(job)
      expect(shareSetCount).toBe(1)

      // 3. Start live sync on /share/{docId}
      await localFirst.SyncTargets.Firestore.startPerHabitLiveSync(job)
      expect(shareSnapshotListeners.length).toBe(1)

      const saveStateSpy = vi.spyOn(localFirst, 'saveState')

      // 4. Simulate an incoming Firestore snapshot where ONLY the timestamp, ciphertext IV, and ECDSA signature changed
      //    (content is identical). Local copy must be kept without triggering saveState.
      const sameContentPayload = {
        ...localFirst.getPerHabitPayload(job),
        updatedAt: Date.now() + 999999
      }
      const reEncryptedSameContent = await E2EE.encrypt(sameContentPayload, passphrase)
      const sameHash = localFirst.computeDataHash(sameContentPayload)
      const newSig = await CryptoKeys.signPayload(
        userKp.privateKey,
        `${docId}:${reEncryptedSameContent}:${sameHash}`
      )

      shareSnapshotListeners[0]({
        exists: true,
        metadata: { hasPendingWrites: false },
        data: () => ({
          ...shareStore[docId],
          ciphertext: reEncryptedSameContent,
          updatedAt: Date.now() + 999999,
          hashOfdata: sameHash,
          signature: newSig
        })
      })

      await new Promise((r) => setTimeout(r, 40))
      expect(saveStateSpy).not.toHaveBeenCalled()

      // 5. Now simulate an incoming Firestore snapshot where actual job content changed (status -> 'Ready')
      const changedPayload = {
        ...localFirst.getPerHabitPayload(job),
        status: 'Ready',
        Ready: 'zzzzzz',
        updatedAt: Date.now() + 1200000
      }
      const changedCipher = await E2EE.encrypt(changedPayload, passphrase)
      const changedHash = localFirst.computeDataHash(changedPayload)
      const changedSig = await CryptoKeys.signPayload(
        userKp.privateKey,
        `${docId}:${changedCipher}:${changedHash}`
      )

      shareSnapshotListeners[0]({
        exists: true,
        metadata: { hasPendingWrites: false },
        data: () => ({
          ...shareStore[docId],
          ciphertext: changedCipher,
          updatedAt: Date.now() + 1200000,
          hashOfdata: changedHash,
          signature: changedSig
        })
      })

      await new Promise((r) => setTimeout(r, 80))
      expect(saveStateSpy).toHaveBeenCalled()
      expect(getStatus(localFirst.state.habits[0])).toBe('Ready')
      saveStateSpy.mockRestore()
    } finally {
      initSpy.mockRestore()
    }
  })

  it('[Habitual Feature 10 & 45] saveState minimizes stored JSON by omitting empty notes and loadStateAsync restores derived defaults', async () => {
    const defaultColor = localFirst.getDefaultColorForId('dailyBikeCheck')
    localFirst.setRole('shop', { displayName: 'Camden Bikefix' })

    localFirst.state.habits = [
      {
        id: 'dailyBikeCheck',
        category: 'Repair',
        logs: { '2026-10-02': { count: 1, note: '' } }
      }
    ]

    localFirst.saveState(true)
    const rawSaved = localStorage.getItem(localFirst.STORAGE_KEY)
    expect(rawSaved).not.toBeNull()

    const parsed = JSON.parse(rawSaved)
    const savedJob = parsed.jobs[0]
    expect(savedJob.id).toBe('dailyBikeCheck')
    expect(savedJob.logs['2026-10-02'].note).toBeUndefined()

    // Reset in-memory state and restore asynchronously via loadStateAsync()
    localFirst.resetState()
    expect(localFirst.state.habits.length).toBe(0)

    await localFirst.loadStateAsync()
    expect(localFirst.state.habits.length).toBe(1)
    const restoredJob = localFirst.state.habits[0]
    expect(restoredJob.name).toBe('Daily Bike Check')
    expect(restoredJob.colorTheme).toBe(defaultColor)
    expect(restoredJob.logs['2026-10-02'].count).toBe(1)
    expect(restoredJob.logs['2026-10-02'].note).toBe('')
  })

  it('[Habitual Issue #26] CryptoKeys caches ECDSA P-256 keypair in localStorage and encryptChatMessage/decryptChatMessage roundtrips and rejects wrong secret keys', async () => {
    const kp1 = await CryptoKeys.getOrCreateUserKeyPair()
    expect(kp1.publicKey).toBeDefined()
    expect(kp1.privateKey).toBeDefined()
    expect(typeof kp1.publicKeyBase64).toBe('string')
    expect(kp1.publicKeyBase64.length).toBeGreaterThan(50)

    // Subsequent call retrieves the exact same cached keypair from localStorage
    CryptoKeys._cachedKeyPair = null
    const kp2 = await CryptoKeys.getOrCreateUserKeyPair()
    expect(kp2.publicKeyBase64).toBe(kp1.publicKeyBase64)

    // Chat message encryption & decryption roundtrip
    const chatSecret = 'workshop_chat_passphrase_2026!'
    const msgPayload = {
      text: 'Your bottom bracket bearings have arrived!',
      senderName: 'Camden Bikefix',
      senderRole: 'shop',
      senderPublicKey: kp1.publicKeyBase64,
      timestamp: 1700000000000
    }

    const encryptedMsg = await CryptoKeys.encryptChatMessage(msgPayload, chatSecret)
    expect(typeof encryptedMsg).toBe('string')
    expect(encryptedMsg).not.toContain('bottom bracket')

    const decryptedMsg = await CryptoKeys.decryptChatMessage(encryptedMsg, chatSecret)
    expect(decryptedMsg.text).toBe('Your bottom bracket bearings have arrived!')
    expect(decryptedMsg.senderName).toBe('Camden Bikefix')
    expect(decryptedMsg.senderPublicKey).toBe(kp1.publicKeyBase64)

    // Rejects wrong chat secret key
    await expect(CryptoKeys.decryptChatMessage(encryptedMsg, 'wrong_secret_key')).rejects.toThrow()
  })

  it('[Habitual Issue #26] createShareInviteToken and redeemShareInviteToken enforce a single-use cryptographic invite lifecycle', async () => {
    const ownerKp = await CryptoKeys.getOrCreateUserKeyPair()
    const docId = 'share_doc_invite_lifecycle'
    let inviteDoc = null
    let shareDoc = {
      ownerPublicKey: ownerKp.publicKeyBase64,
      allowedPublicKeys: [ownerKp.publicKeyBase64]
    }

    const fnSpy = vi.spyOn(localFirst, 'callCloudFunction').mockImplementation(async (name, data) => {
      if (name === 'createInviteToken') {
        const sigOk = await CryptoKeys.verifySignature(
          data.ownerPublicKey,
          data.signature,
          `${data.docId}:create_invite`
        )
        if (!sigOk) throw new Error('Invalid signature for invite creation.')
        const token = 'inv_mock_' + Math.random().toString(36).slice(2, 10)
        inviteDoc = {
          docId: data.docId,
          ownerPublicKey: data.ownerPublicKey,
          used: false
        }
        return { success: true, token, docId: data.docId }
      }
      if (name === 'redeemInviteToken') {
        if (!inviteDoc || inviteDoc.docId !== data.docId) {
          throw new Error('Invite token not found.')
        }
        if (inviteDoc.used === true) {
          throw new Error('This invite link has already been used.')
        }
        inviteDoc.used = true
        inviteDoc.usedBy = data.recipientPublicKey
        shareDoc.allowedPublicKeys = Array.from(
          new Set([...(shareDoc.allowedPublicKeys || []), data.recipientPublicKey])
        )
        return { success: true, docId: data.docId }
      }
      throw new Error(`Unexpected function ${name}`)
    })

    try {
      // 1. Owner creates a signed single-use invite token via server-side Cloud Function
      const inviteRes = await localFirst.SyncTargets.Firestore.createShareInviteToken(
        docId,
        'InvitePass123'
      )
      expect(inviteRes.token.startsWith('inv_')).toBe(true)
      expect(inviteRes.url).toContain('#share-invite?')
      expect(inviteRes.url).toContain(`col=${docId}`)
      expect(inviteDoc.used).toBe(false)

      // 2. Second device (Mechanic) generates its own keypair and redeems the invite token
      localStorage.removeItem(STORAGE_KEYS.EC_KEYPAIR)
      localStorage.removeItem('bikefix_ec_keypair')
      CryptoKeys._cachedKeyPair = null
      const mechanicKp = await CryptoKeys.getOrCreateUserKeyPair()
      expect(mechanicKp.publicKeyBase64).not.toBe(ownerKp.publicKeyBase64)

      const redeemRes = await localFirst.SyncTargets.Firestore.redeemShareInviteToken(
        docId,
        inviteRes.token
      )
      expect(redeemRes.success).toBe(true)
      expect(shareDoc.allowedPublicKeys).toContain(mechanicKp.publicKeyBase64)
      expect(inviteDoc.used).toBe(true)
      expect(inviteDoc.usedBy).toBe(mechanicKp.publicKeyBase64)

      // 3. Attempting to redeem the same single-use token a second time is rejected
      await expect(
        localFirst.SyncTargets.Firestore.redeemShareInviteToken(docId, inviteRes.token)
      ).rejects.toThrow(/already been used/)
    } finally {
      fnSpy.mockRestore()
    }
  })

  it('[Habitual Issue #26] blocks read-only shared jobs from uploading to Firestore and rejects unauthorized co-editor uploads', async () => {
    const ownerKp = await CryptoKeys.getOrCreateUserKeyPair()
    const docId = 'share_doc_readonly_guard'
    const pass = 'ReadOnlyGuardPass123'

    let firestoreWriteCount = 0
    const initSpy = vi.spyOn(localFirst.SyncTargets.Firestore, 'init').mockImplementation(() => {
      localFirst.SyncTargets.Firestore.db = {
        collection: () => ({
          doc: () => ({
            get: () =>
              Promise.resolve({
                exists: true,
                data: () => ({
                  ownerPublicKey: 'original_shop_owner_pubkey_999',
                  allowedPublicKeys: ['original_shop_owner_pubkey_999']
                })
              }),
            set: () => {
              firestoreWriteCount++
              return Promise.resolve()
            }
          })
        })
      }
      return Promise.resolve(localFirst.SyncTargets.Firestore.db)
    })

    try {
      // 1. Read-Only shared job (customer view link ro=1) returns null immediately without touching Firestore
      const readOnlyJob = {
        id: 'job_ro_1',
        name: 'Read Only Customer Job',
        sharing: {
          enabled: true,
          docId,
          password: pass,
          readOnly: true
        }
      }
      const roResult = await localFirst.SyncTargets.Firestore.uploadPerHabitBackup(readOnlyJob, true)
      expect(roResult).toBeNull()
      expect(firestoreWriteCount).toBe(0)

      // 2. Editable shared job where this device's public key is NOT in allowedPublicKeys on Firestore is rejected
      const uninvitedEditorJob = {
        id: 'job_unauth_editor_1',
        name: 'Uninvited Editor Job',
        sharing: {
          enabled: true,
          docId,
          password: pass,
          readOnly: false,
          ownerPublicKey: 'original_shop_owner_pubkey_999',
          allowedPublicKeys: ['original_shop_owner_pubkey_999']
        }
      }
      expect(ownerKp.publicKeyBase64).not.toBe('original_shop_owner_pubkey_999')
      await expect(
        localFirst.SyncTargets.Firestore.uploadPerHabitBackup(uninvitedEditorJob, true)
      ).rejects.toThrow(/not an authorized editor/)
      expect(firestoreWriteCount).toBe(0)
    } finally {
      initSpy.mockRestore()
    }
  })

  it('[Habitual Feature 38 & QR] generates valid offline SVG QR codes with custom colors and auto-pairs via URL hash #sync?code=...&pass=...', async () => {
    // 1. Offline QR code SVG generation
    const svgDefault = generateQRCodeSVG('https://bikefix.co.uk/login#sync?code=HAB-123456&pass=Secret', 240, {
      fgColor: '#009688',
      bgColor: '#ffffff'
    })
    expect(svgDefault).toContain('<svg')
    expect(svgDefault).toContain('width="240"')
    expect(svgDefault).toContain('fill="#009688"')

    const svgEmpty = generateQRCodeSVG('', 180)
    expect(svgEmpty).toContain('No Link Data')

    // 2. URL hash auto-pairing (#sync?code=HAB-PAIR77&pass=AutoPairKey2026)
    const pullSpy = vi
      .spyOn(localFirst.SyncManager, 'pullAndMergeAll')
      .mockResolvedValue({ merged: true, hasChanges: false })
    const startLiveSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'startLiveSync')
      .mockResolvedValue(undefined)

    try {
      window.location.hash = '#sync?code=HAB-PAIR77&pass=AutoPairKey2026'
      const container = document.createElement('div')
      renderSyncView(container, {})

      await new Promise((r) => setTimeout(r, 40))
      expect(localFirst.SyncTargets.Firestore.getSyncCode()).toBe('HAB-PAIR77')
      expect(localFirst.SyncManager.settings.passphrase).toBe('AutoPairKey2026')
      expect(localFirst.SyncManager.isTargetEnabled('firestore')).toBe(true)
      expect(pullSpy).toHaveBeenCalled()
    } finally {
      window.location.hash = ''
      pullSpy.mockRestore()
      startLiveSpy.mockRestore()
    }
  })

  it('shows a Data Safety warning until sync or backup export, and renders printable Frame Tags & Customer Receipts', () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', geohash: 'gcpvj0du' })
    localFirst.saveHabit({
      id: 'job_print_1',
      name: 'Brompton C Line',
      theBike: { make: 'Brompton', model: 'C Line', color: '#33B679' },
      customer: { name: 'Alex Rider', phone: '+44 7700 900123', email: '' },
      phone: '+44 7700 900123',
      description: 'New chain & gear tune',
      status: 'Ready',
      Ready: 'h1',
      services: [
        { id: 's1', type: 'part', title: 'KMC X9 Chain', price: 25, num: 1 },
        { id: 's2', type: 'labour', title: 'Gear Tune', price: 30, num: 1 }
      ]
    })

    // 1. Data safety warning appears on JobsView when no sync or backup exists
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {})
    expect(jobsContainer.querySelector('[data-testid="data-safety-banner"]')).not.toBeNull()

    // Clicking Export Backup records backup timestamp and clears the warning
    jobsContainer.querySelector('[data-testid="btn-quick-export-backup"]').click()
    expect(localStorage.getItem('bikefix_last_backup_at')).toBeTruthy()
    expect(jobsContainer.querySelector('[data-testid="data-safety-banner"]')).toBeNull()

    // 2. Printable Frame Tag & Customer Receipt on JobView (from context menu)
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})
    const detailContainer = document.createElement('div')
    const detailApp = createTestContextMenuApp()
    renderJobView(detailContainer, detailApp, { id: 'job_print_1' })

    // Print Frame Tag
    detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-print-tag"]').click()
    let sheet = detailContainer.querySelector('[data-testid="print-ticket-sheet"]')
    expect(sheet).not.toBeNull()
    expect(sheet.getAttribute('data-print-mode')).toBe('tag')
    expect(sheet.textContent).toContain('Frame Tag')
    expect(sheet.textContent).toContain('Brompton C Line')
    expect(sheet.textContent).toContain('+44 7700 900123')
    expect(printSpy).toHaveBeenCalledTimes(1)

    // Print Customer Receipt
    detailApp.contextMenuEl.querySelector('[data-testid="nav-menu-print-receipt"]').click()
    sheet = detailContainer.querySelector('[data-testid="print-ticket-sheet"]')
    expect(sheet.getAttribute('data-print-mode')).toBe('receipt')
    expect(sheet.textContent).toContain('Customer Receipt')
    expect(sheet.textContent).toContain('KMC X9 Chain')
    expect(sheet.textContent).toContain('55.00')
    expect(printSpy).toHaveBeenCalledTimes(2)
    printSpy.mockRestore()
  })

  it('syncs two workshop devices over Local LAN HTTP server without Firebase/Firestore (zero-knowledge ENC: only)', async () => {
    const lanServer = createLanSyncServer()
    const { port } = await lanServer.listen(0, '127.0.0.1')
    const lanUrl = `http://127.0.0.1:${port}`

    try {
      // Health check passes
      const health = await localFirst.SyncTargets.LocalLAN.testConnection(lanUrl)
      expect(health.ok).toBe(true)

      // 1. Device A enables ONLY LocalLAN (Firestore disabled!), sets passphrase & code, creates a job, bike, part, and page
      localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
      await localFirst.saveBike({ id: 'bike_lan_1', make: 'Brompton', model: 'P Line' })
      await localFirst.savePart({
        id: 'p_lan_1',
        title: 'LAN Synced Brake Pads',
        itemPrice: 16,
        labourPrice: 10
      })
      await localFirst.saveShopPage({
        id: 'sp_lan_1',
        url: '/',
        title: 'LAN Shop Notice',
        content: '<p>Workshop open!</p>'
      })
      await localFirst.saveJob({
        id: 'job_lan_1',
        bike: 'bike_lan_1',
        name: 'Brompton LAN Sync',
        status: 'ToDo'
      })
      localFirst.SyncTargets.Firestore.setSyncCode('SHOP-LAN1')
      localFirst.SyncTargets.LocalLAN.setServerUrl(lanUrl)
      await localFirst.SyncManager.setPassphrase('local-wifi-secret-99')
      localFirst.SyncManager.toggleTarget('firestore', false)
      localFirst.SyncManager.toggleTarget('localLan', true)
      await localFirst.SyncManager.broadcastWrite()

      // Verify server stored 4 separate encrypted ENC: buckets (jobs, bikes, parts, pages) + pinned ownerPublicKey
      const storedOnServer = lanServer.channels.get('SHOP-LAN1')
      expect(storedOnServer).toBeDefined()
      expect(storedOnServer.ownerPublicKey).toBeTruthy()
      expect(Object.keys(storedOnServer.buckets).sort()).toEqual(['bikes', 'jobs', 'parts', 'pages'].sort())
      for (const b of ['jobs', 'bikes', 'parts', 'pages']) {
        expect(storedOnServer.buckets[b].ciphertext.startsWith('ENC:')).toBe(true)
        expect(storedOnServer.buckets[b].signature).toBeTruthy()
        expect(storedOnServer.buckets[b].ciphertext).not.toContain('LAN Synced Brake Pads')
        expect(storedOnServer.buckets[b].ciphertext).not.toContain('Brompton LAN Sync')
      }

      // Updating ONLY a job re-uploads ONLY the "jobs" bucket (parts/bikes/pages timestamps stay unchanged)
      const partsTsBefore = storedOnServer.buckets.parts.updatedAt
      const bikesTsBefore = storedOnServer.buckets.bikes.updatedAt
      const pagesTsBefore = storedOnServer.buckets.pages.updatedAt
      await new Promise((r) => setTimeout(r, 10))
      localFirst.updateJobStatus('job_lan_1', 'Ready')
      await localFirst.SyncManager.broadcastWrite()
      const afterJobUpdate = lanServer.channels.get('SHOP-LAN1')
      expect(afterJobUpdate.buckets.jobs.updatedAt).toBeGreaterThan(partsTsBefore)
      expect(afterJobUpdate.buckets.parts.updatedAt).toBe(partsTsBefore)
      expect(afterJobUpdate.buckets.bikes.updatedAt).toBe(bikesTsBefore)
      expect(afterJobUpdate.buckets.pages.updatedAt).toBe(pagesTsBefore)

      // Security check 1: Unsigned PUT to a bucket is rejected (401)
      const unsignedRes = await fetch(`${lanUrl}/workshop_sync/SHOP-LAN1/jobs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ciphertext: 'ENC:fake', updatedAt: Date.now() })
      })
      expect(unsignedRes.status).toBe(401)

      // Security check 2: Tampered ECDSA signature is rejected (403)
      const tamperedRes = await fetch(`${lanUrl}/workshop_sync/SHOP-LAN1/jobs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ciphertext: 'ENC:tampered',
          writerPublicKey: storedOnServer.ownerPublicKey,
          signature: afterJobUpdate.buckets.jobs.signature,
          updatedAt: afterJobUpdate.buckets.jobs.updatedAt
        })
      })
      expect(tamperedRes.status).toBe(403)

      // Owner generates a signed pairing proof for workshop tablets
      const pairingProof = await localFirst.SyncTargets.LocalLAN.createPairingProof('SHOP-LAN1')
      const pairingLink = localFirst.SyncManager.getDevicePairingLink()
      expect(pairingLink).toContain('lan=')
      expect(pairingLink).toContain('lp=')
      expect(pairingLink).toContain(encodeURIComponent(lanUrl))

      // Security check 3: An unauthorized second device (different keypair, NO pairingProof) is rejected (403)
      localStorage.removeItem(STORAGE_KEYS.EC_KEYPAIR)
      localStorage.removeItem('bikefix_ec_keypair')
      CryptoKeys._cachedKeyPair = null
      const rogueKp = await CryptoKeys.getOrCreateUserKeyPair()
      const rogueTs = Date.now()
      const rogueCt = 'ENC:roguepayload'
      const rogueSig = await CryptoKeys.signPayload(
        rogueKp.privateKey,
        JSON.stringify({ code: 'SHOP-LAN1', bucket: 'jobs', ciphertext: rogueCt, updatedAt: rogueTs })
      )
      const rogueRes = await fetch(`${lanUrl}/workshop_sync/SHOP-LAN1/jobs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ciphertext: rogueCt,
          writerPublicKey: rogueKp.publicKeyBase64,
          signature: rogueSig,
          updatedAt: rogueTs
        })
      })
      expect(rogueRes.status).toBe(403)

      // 2. Device B (Mechanic tablet with its own keypair + owner's pairingProof) pairs & pulls all 4 sharded buckets
      localFirst.resetState()
      localFirst.setRole('mechanic', { displayName: 'Workshop Tablet' })
      await localFirst.SyncManager.pairDevice(
        'SHOP-LAN1',
        'local-wifi-secret-99',
        lanUrl,
        pairingProof
      )

      expect(localFirst.SyncManager.isTargetEnabled('localLan')).toBe(true)
      expect(localFirst.SyncManager.isTargetEnabled('firestore')).toBe(false)
      expect(localFirst.state.role).toBe('mechanic')
      expect(localFirst.state.habits.some((j) => j.name === 'Brompton LAN Sync')).toBe(true)
      expect(localFirst.state.bikes.some((b) => b.id === 'bike_lan_1')).toBe(true)
      expect(localFirst.getPartsCatalogue().some((p) => p.title === 'LAN Synced Brake Pads')).toBe(
        true
      )
      expect(localFirst.getShopPages('shop_camden_bikefix').some((p) => p.title === 'LAN Shop Notice')).toBe(
        true
      )

      // Device B can now write its own signed updates to the LAN server because its key was authorized via pairingProof
      await localFirst.savePart({
        id: 'p_lan_from_b',
        title: 'Mechanic LAN Cable',
        itemPrice: 5,
        labourPrice: 10
      })
      await localFirst.SyncManager.broadcastWrite()
      const afterB = lanServer.channels.get('SHOP-LAN1')
      expect(afterB.allowedPublicKeys).toContain(rogueKp.publicKeyBase64)
    } finally {
      localFirst.SyncTargets.LocalLAN.stopLiveSync()
      await lanServer.close()
    }
  })

  it('migrates legacy habits and deletedHabitIds payloads into canonical jobs and deletedJobIds without emitting habits', () => {
    const legacyPayload = {
      version: 2,
      role: 'shop',
      profile: { displayName: 'Alex', shopName: 'Camden Bikefix' },
      habits: [
        { id: 'job_keep', name: 'Brompton Service', status: 'ToDo', updatedAt: 1000 },
        { id: 'job_gone', name: 'Deleted Job', status: 'Booked', updatedAt: 900 }
      ],
      deletedHabitIds: ['job_gone']
    }

    localFirst.applyPayloadToState(legacyPayload)

    expect(localFirst.state.jobs.map((j) => j.id)).toEqual(['job_keep'])
    expect(localFirst.state.deletedJobIds).toContain('job_gone')

    const serialized = localFirst.getPayloadFromState()
    expect(serialized.jobs.map((j) => j.id)).toEqual(['job_keep'])
    expect(serialized.deletedJobIds).toContain('job_gone')
    expect(serialized.habits).toBeUndefined()
    expect(serialized.deletedHabitIds).toBeUndefined()

    const buckets = localFirst.splitPayloadIntoBuckets(serialized)
    expect(buckets.jobs.jobs.map((j) => j.id)).toEqual(['job_keep'])
    expect(buckets.jobs.habits).toBeUndefined()
    expect(buckets.jobs.deletedJobIds).toContain('job_gone')
    expect(buckets.jobs.deletedHabitIds).toBeUndefined()
  })

  it('syncs every application and shop setting across devices while keeping only device role and user displayName local', () => {
    // Device B (Mechanic tablet with its own local role & user displayName)
    const deviceBPayload = {
      version: 3,
      updatedAt: 1000,
      role: 'mechanic',
      profile: {
        displayName: 'Sam Mechanic',
        shopName: 'Old Shop Name',
        shopId: 'shop_old_name',
        phone: '',
        email: '',
        openingHours: '',
        geohash: ''
      },
      selectedShopId: 'shop_old_sel',
      selectedShopPublicKey: 'old_pk',
      customerLocation: {
        geohash: '',
        autoUpdateOnVisit: false,
        autoDownloadNearby: false,
        radiusKm: 15,
        updatedAt: 0
      },
      selectedJobId: 'all',
      selectedYear: 2025,
      showQuickLogOnStartup: false,
      backgroundSync: false,
      dayBoundaryMode: 'midnight',
      allPreferences: {
        sortOrder: 'manual',
        sortReverse: false,
        showStreak: false,
        showCount: true,
        showDuration: false,
        description: ''
      },
      bikes: [],
      deletedBikeIds: [],
      parts: [],
      privateParts: {},
      deletedPartIds: [],
      shopPages: [],
      deletedShopPageIds: [],
      jobs: [],
      deletedJobIds: [],
      updateLog: []
    }

    // Device A (Bike Shop Owner desktop with newer updatedAt & all settings configured)
    const deviceAPayload = {
      version: 3,
      updatedAt: 5000,
      role: 'shop',
      profile: {
        displayName: 'Alice Owner',
        shopName: 'Camden Cycle Works',
        shopId: 'shop_camden_cycle_works',
        phone: '+44 20 7946 0999',
        email: 'workshop@camdencycles.co.uk',
        openingHours: 'Mon-Sat 08:30-18:00',
        geohash: 'gcpvj0du',
        lastPublicPublishAt: 4900
      },
      selectedShopId: 'shop_camden_cycle_works',
      selectedShopPublicKey: 'pk_camden_abc123',
      customerLocation: {
        geohash: 'gcpvj0du',
        autoUpdateOnVisit: true,
        autoDownloadNearby: true,
        radiusKm: 25,
        updatedAt: 4800
      },
      selectedJobId: 'job_focus_42',
      selectedYear: 2026,
      showQuickLogOnStartup: true,
      backgroundSync: true,
      dayBoundaryMode: '4am',
      allPreferences: {
        sortOrder: 'alphabetical',
        sortReverse: true,
        showStreak: true,
        showCount: false,
        showDuration: true,
        description: 'Workshop board view'
      },
      bikes: [],
      deletedBikeIds: [],
      parts: [],
      privateParts: {},
      deletedPartIds: [],
      shopPages: [],
      deletedShopPageIds: [],
      jobs: [],
      deletedJobIds: [],
      updateLog: []
    }

    // 1. Direct merge (Firestore sync path) + applyPayloadToState
    const mergedForB = localFirst.mergeStatePayloads(deviceBPayload, deviceAPayload)
    localFirst.applyPayloadToState(mergedForB)
    const restoredB = localFirst.getPayloadFromState()

    // ONLY device role & device user displayName stay local to Device B
    expect(restoredB.role).toBe('mechanic')
    expect(restoredB.profile.displayName).toBe('Sam Mechanic')

    // EVERY other setting MUST have synced from Device A -> Device B
    expect(restoredB.profile.shopName).toBe('Camden Cycle Works')
    expect(restoredB.profile.shopId).toBe('shop_camden_cycle_works')
    expect(restoredB.profile.phone).toBe('+44 20 7946 0999')
    expect(restoredB.profile.email).toBe('workshop@camdencycles.co.uk')
    expect(restoredB.profile.openingHours).toBe('Mon-Sat 08:30-18:00')
    expect(restoredB.profile.geohash).toBe('gcpvj0du')
    expect(restoredB.profile.lastPublicPublishAt).toBe(4900)
    expect(restoredB.selectedShopId).toBe('shop_camden_cycle_works')
    expect(restoredB.selectedShopPublicKey).toBe('pk_camden_abc123')
    expect(restoredB.customerLocation).toEqual({
      geohash: 'gcpvj0du',
      autoUpdateOnVisit: true,
      autoDownloadNearby: true,
      radiusKm: 25,
      updatedAt: 4800
    })
    expect(restoredB.selectedJobId).toBe('job_focus_42')
    expect(restoredB.selectedYear).toBe(2026)
    expect(restoredB.showQuickLogOnStartup).toBe(true)
    expect(restoredB.backgroundSync).toBe(true)
    expect(restoredB.dayBoundaryMode).toBe('4am')
    expect(restoredB.allPreferences).toEqual({
      sortOrder: 'alphabetical',
      sortReverse: true,
      showStreak: true,
      showCount: false,
      showDuration: true,
      description: 'Workshop board view'
    })

    // 2. Sharded LAN bucket round-trip preserves every single setting too
    const buckets = localFirst.splitPayloadIntoBuckets(deviceAPayload)
    const assembled = localFirst.assembleBucketsIntoPayload(buckets)
    const mergedViaLan = localFirst.mergeStatePayloads(deviceBPayload, assembled)
    expect(mergedViaLan.role).toBe('mechanic')
    expect(mergedViaLan.profile.displayName).toBe('Sam Mechanic')
    expect(mergedViaLan.profile.shopName).toBe('Camden Cycle Works')
    expect(mergedViaLan.profile.openingHours).toBe('Mon-Sat 08:30-18:00')
    expect(mergedViaLan.profile.phone).toBe('+44 20 7946 0999')
    expect(mergedViaLan.profile.email).toBe('workshop@camdencycles.co.uk')
    expect(mergedViaLan.profile.geohash).toBe('gcpvj0du')
    expect(mergedViaLan.customerLocation.radiusKm).toBe(25)
    expect(mergedViaLan.showQuickLogOnStartup).toBe(true)
    expect(mergedViaLan.backgroundSync).toBe(true)
    expect(mergedViaLan.dayBoundaryMode).toBe('4am')
    expect(mergedViaLan.allPreferences.sortOrder).toBe('alphabetical')
    expect(mergedViaLan.selectedJobId).toBe('job_focus_42')
    expect(mergedViaLan.selectedYear).toBe(2026)

    // 3. Schema guard: verify EVERY setting key on getPayloadFromState() matches Device A
    //    except the explicitly allowed device-local/internal fields
    const nonSyncedOrCollectionKeys = new Set([
      'version',
      'updatedAt',
      'role',
      'profile',
      'bikes',
      'deletedBikeIds',
      'customers',
      'deletedCustomerIds',
      'parts',
      'privateParts',
      'deletedPartIds',
      'shopPages',
      'deletedShopPageIds',
      'jobs',
      'deletedJobIds',
      'updateLog',
      'remoteHashHistory'
    ])
    Object.keys(restoredB).forEach((key) => {
      if (nonSyncedOrCollectionKeys.has(key)) return
      expect(restoredB[key]).toEqual(deviceAPayload[key])
    })
    Object.keys(deviceAPayload.profile).forEach((pKey) => {
      if (pKey === 'displayName') {
        expect(restoredB.profile.displayName).toBe('Sam Mechanic')
      } else {
        expect(restoredB.profile[pKey]).toEqual(deviceAPayload.profile[pKey])
      }
    })
  })

  it('generates ISO/IEC 18004 scannable QR codes that decode byte-for-byte via an independent QR decoder (jsQR) across versions 1-14, EC levels, long LAN pairing links, and UTF-8', () => {
    const decodeWithJsQR = (text, options = {}) => {
      const qr = encodeQRMatrix(text, options)
      const quiet = 4
      const scale = 4
      const totalModules = qr.size + quiet * 2
      const imgSize = totalModules * scale
      const rgba = new Uint8ClampedArray(imgSize * imgSize * 4)
      rgba.fill(255)
      for (let r = 0; r < qr.size; r++) {
        for (let c = 0; c < qr.size; c++) {
          if (!qr.modules[r][c]) continue
          for (let dy = 0; dy < scale; dy++) {
            for (let dx = 0; dx < scale; dx++) {
              const px = (c + quiet) * scale + dx
              const py = (r + quiet) * scale + dy
              const idx = (py * imgSize + px) * 4
              rgba[idx] = 0
              rgba[idx + 1] = 0
              rgba[idx + 2] = 0
              rgba[idx + 3] = 255
            }
          }
        }
      }
      const decoded = jsQR(rgba, imgSize, imgSize)
      return { qr, decoded }
    }

    // 1. Short payload (Version 1)
    const shortRes = decodeWithJsQR('BIKEFIX-V1')
    expect(shortRes.qr.version).toBe(1)
    expect(shortRes.decoded?.data).toBe('BIKEFIX-V1')

    // 2. Typical Cloud Sync Pairing URL (multi-block RS interleaving)
    const cloudPairingUrl =
      'https://bikefix.co.uk/sync#sync?code=BFIX-9K4M2P&pass=correct-horse-battery-staple-2026'
    const cloudRes = decodeWithJsQR(cloudPairingUrl)
    expect(cloudRes.qr.version).toBeGreaterThanOrEqual(4)
    expect(cloudRes.decoded?.data).toBe(cloudPairingUrl)

    // 3. Long Local LAN Sync Pairing URL with ECDSA pairing proof (Version 10+, 16-bit length + BCH version info!)
    const longLanProof = JSON.stringify({
      channel: 'BFIX-9K4M2P',
      ownerPublicKey: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE' + 'A'.repeat(84),
      sig: 'B'.repeat(86),
      exp: 1893456000000
    })
    const lanPairingUrl = `https://bikefix.co.uk/sync#sync?code=BFIX-9K4M2P&pass=workshop-secret-pass&lan=${encodeURIComponent('http://192.168.1.50:8787')}&lp=${encodeURIComponent(longLanProof)}`
    expect(lanPairingUrl.length).toBeGreaterThan(300)
    const lanRes = decodeWithJsQR(lanPairingUrl)
    expect(lanRes.qr.version).toBeGreaterThanOrEqual(10)
    expect(lanRes.decoded?.data).toBe(lanPairingUrl)

    // 4. UTF-8 payload
    const utf8Url = 'https://bikefix.co.uk/sync#sync?code=CAFÉ&pass=Vélo-2026'
    const utf8Res = decodeWithJsQR(utf8Url)
    expect(utf8Res.decoded?.data).toBe(utf8Url)

    // 5. All 4 EC levels (L, M, Q, H)
    for (const ecLevel of ['L', 'M', 'Q', 'H']) {
      const res = decodeWithJsQR(cloudPairingUrl, { ecLevel })
      expect(res.qr.ecLevel).toBe(ecLevel)
      expect(res.decoded?.data).toBe(cloudPairingUrl)
    }

    // 6. Crisp integer-grid SVG output with shape-rendering="crispEdges" and option aliases
    const svg = generateQRCodeSVG(cloudPairingUrl, 260, { fg: '#111827', bg: '#ffffff' })
    expect(svg).toContain('shape-rendering="crispEdges"')
    expect(svg).toContain('fill="#111827"')
    expect(svg).toContain('<path d="M')
    expect(svg).not.toContain('width="0.')
  })

  it('switches roles cleanly without snapping back during live sync, supports Cancel, and preserves shop profile on /login', () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Bristol Bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcnht800'
    })

    const mountRoleSwitcher = () => {
      const container = document.createElement('div')
      const cleanup = renderJobsView(container, {
        route: { query: { switchRole: '1' }, meta: { section: 'jobs' } }
      })
      return { container, cleanup }
    }

    let activeView = mountRoleSwitcher()
    let container = activeView.container

    // The global menu's role action opens the role switcher WITHOUT wiping state.role to null
    expect(localFirst.state.role).toBe('shop')
    expect(container.querySelector('[data-testid="role-onboarding"]')).not.toBeNull()
    expect(container.querySelector('#btn-cancel-role-switch')).not.toBeNull()

    // Background multi_device_sync event must NOT close the role switcher
    localFirst.emitChange('multi_device_sync', { syncCode: 'TEST' })
    expect(container.querySelector('[data-testid="role-onboarding"]')).not.toBeNull()

    // Clicking Cancel returns to the current role without losing it
    container.querySelector('#btn-cancel-role-switch').click()
    expect(localFirst.state.role).toBe('shop')
    expect(container.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    activeView.cleanup()

    // Clicking Bike Shop Owner when shop profile is already filled skips setup and goes straight to the workshop
    activeView = mountRoleSwitcher()
    container = activeView.container
    container.querySelector('#btn-choose-shop').click()
    expect(container.querySelector('[data-testid="shop-owner-setup"]')).toBeNull()
    expect(container.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.shopName).toBe('Bristol Bikefix')
    expect(localFirst.state.profile.displayName).toBe('Marcus')
    activeView.cleanup()

    // Switch to Mechanic -> Receptionist -> Customer
    activeView = mountRoleSwitcher()
    container = activeView.container
    container.querySelector('#btn-choose-mechanic').click()
    expect(localFirst.state.role).toBe('mechanic')
    activeView.cleanup()

    activeView = mountRoleSwitcher()
    container = activeView.container
    container.querySelector('#btn-choose-receptionist').click()
    expect(localFirst.state.role).toBe('receptionist')
    activeView.cleanup()

    // Switching back to Bike Shop Owner from Receptionist also skips setup and preserves owner name & shop
    activeView = mountRoleSwitcher()
    container = activeView.container
    container.querySelector('#btn-choose-shop').click()
    expect(container.querySelector('[data-testid="shop-owner-setup"]')).toBeNull()
    expect(container.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.displayName).toBe('Marcus')
    expect(localFirst.state.profile.shopName).toBe('Bristol Bikefix')
    activeView.cleanup()

    // Switching to Customer on LoginView must NOT wipe shopName or openingHours
    const loginContainer = document.createElement('div')
    renderLoginView(loginContainer, {})
    loginContainer.querySelector('#btn-role-customer').click()
    expect(localFirst.state.role).toBe('customer')
    expect(localFirst.state.profile.shopName).toBe('Bristol Bikefix')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')

    // When a device has NOT filled out a shop profile yet, Shop Owner setup opens and survives live sync
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'New User' })
    activeView = mountRoleSwitcher()
    const freshContainer = activeView.container
    freshContainer.querySelector('#btn-choose-shop').click()
    expect(freshContainer.querySelector('[data-testid="shop-owner-setup"]')).not.toBeNull()
    localFirst.emitChange('multi_device_sync', { syncCode: 'TEST' })
    expect(freshContainer.querySelector('[data-testid="shop-owner-setup"]')).not.toBeNull()
    activeView.cleanup()
  })

  it('shows a persistent footer with the selected bike shop, preserves shop info across reload/sync, and clears cleanly', () => {
    const footerEl = document.createElement('footer')
    document.body.appendChild(footerEl)

    // Hidden when no bike shop is selected
    expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(false)
    expect(footerEl.style.display).toBe('none')
    expect(document.body.classList.contains('has-selected-shop-footer')).toBe(false)

    // Selecting a shop persists shop metadata and renders the persistent footer
    localFirst.setSelectedShop('shop_regents_bikeworks', 'pk_regents_123', [], {
      shopId: 'shop_regents_bikeworks',
      shopName: 'Regents Bikeworks',
      openingHours: 'Mon-Sat 09:00-18:00',
      phone: '+44 20 7946 0099',
      geohash: 'gcpvj0du'
    })
    expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(true)
    expect(footerEl.style.display).toBe('')
    expect(document.body.classList.contains('has-selected-shop-footer')).toBe(true)
    expect(footerEl.querySelector('[data-testid="selected-shop-footer-name"]').textContent).toBe(
      'Regents Bikeworks'
    )
    expect(footerEl.querySelector('[data-testid="selected-shop-footer-meta"]').textContent).toContain(
      'Mon-Sat 09:00-18:00'
    )
    // Unverified shop (< 3 back-and-forth customer chats) must NOT show the green Verified badge
    expect(footerEl.querySelector('[data-testid="selected-shop-verified-badge"]')).toBeNull()
    expect(footerEl.textContent).not.toContain('Verified')

    // With 2 customers (still < 3), green Verified badge stays hidden
    localFirst.setSelectedShop('shop_regents_bikeworks', 'pk_regents_123', [], {
      shopId: 'shop_regents_bikeworks',
      shopName: 'Regents Bikeworks',
      openingHours: 'Mon-Sat 09:00-18:00',
      phone: '+44 20 7946 0099',
      geohash: 'gcpvj0du',
      verifiedShop: false,
      verifiedCustomerCount: 2
    })
    renderSelectedShopFooter(footerEl, localFirst)
    expect(footerEl.querySelector('[data-testid="selected-shop-verified-badge"]')).toBeNull()

    // Once server verifies the shop (3+ customers with back-and-forth chats), green Verified badge appears
    localFirst.setSelectedShop('shop_regents_bikeworks', 'pk_regents_123', [], {
      shopId: 'shop_regents_bikeworks',
      shopName: 'Regents Bikeworks',
      openingHours: 'Mon-Sat 09:00-18:00',
      phone: '+44 20 7946 0099',
      geohash: 'gcpvj0du',
      verifiedShop: true,
      verifiedCustomerCount: 3
    })
    renderSelectedShopFooter(footerEl, localFirst)
    expect(footerEl.querySelector('[data-testid="selected-shop-verified-badge"]')).not.toBeNull()
    expect(footerEl.textContent).toContain('Verified')
    expect(footerEl.querySelector('a[href="/shop/regents-bikeworks/book"]')).not.toBeNull()
    expect(footerEl.querySelector('a[href="/shop/regents-bikeworks"]')).not.toBeNull()

    // On a booking page (/shop/:slug/book or /jobs/new), keep showing the selected shop
    // in the footer but HIDE the "Book Job" button
    renderSelectedShopFooter(footerEl, localFirst, { pathname: '/shop/regents-bikeworks/book' })
    expect(footerEl.style.display).toBe('')
    expect(footerEl.querySelector('[data-testid="selected-shop-footer-name"]').textContent).toBe(
      'Regents Bikeworks'
    )
    expect(footerEl.querySelector('[data-testid="footer-book-job"]')).toBeNull()

    renderSelectedShopFooter(footerEl, localFirst, { pathname: '/jobs/new' })
    expect(footerEl.querySelector('[data-testid="footer-book-job"]')).toBeNull()

    // Reappears when navigating away from the booking page
    renderSelectedShopFooter(footerEl, localFirst, { pathname: '/jobs' })
    expect(footerEl.querySelector('[data-testid="footer-book-job"]')).not.toBeNull()

    // Persists through payload serialization & restore (reload / multi-device sync)
    const savedPayload = localFirst.getPayloadFromState()
    localFirst.resetState()
    localFirst.applyPayloadToState(savedPayload)
    expect(localFirst.getSelectedShopInfo()).toMatchObject({
      shopId: 'shop_regents_bikeworks',
      shopName: 'Regents Bikeworks',
      openingHours: 'Mon-Sat 09:00-18:00',
      phone: '+44 20 7946 0099'
    })

    // Clicking Clear in the footer clears the selected shop and hides the footer
    footerEl.querySelector('#btn-clear-selected-shop').click()
    expect(localFirst.getSelectedShopId()).toBe('')
    expect(localFirst.getSelectedShopInfo()).toBeNull()
    expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(false)
    expect(footerEl.style.display).toBe('none')
    expect(document.body.classList.contains('has-selected-shop-footer')).toBe(false)

    footerEl.remove()
  })

  it('syncs shop name, phone, email, opening hours, location, and owner name (when blank) via Sync Code without letting mechanic/receptionist name edits overwrite other devices', async () => {
    const cloudDocs = {}
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = vi.fn().mockImplementation(() => {
      localFirst.SyncTargets.Firestore.db = {
        collection: (colName) => {
          expect(colName).toBe('workshop_sync')
          return {
            doc: (docId) => ({
              get: () =>
                Promise.resolve({
                  exists: Boolean(cloudDocs[docId]),
                  data: () => cloudDocs[docId]
                }),
              set: (data, opts) => {
                cloudDocs[docId] =
                  opts && opts.merge ? { ...(cloudDocs[docId] || {}), ...data } : { ...data }
                return Promise.resolve()
              },
              onSnapshot: () => () => {}
            })
          }
        }
      }
      return Promise.resolve(localFirst.SyncTargets.Firestore.db)
    })

    const syncCode = 'HAB-OWNER1'
    const pass = 'shared-workshop-passphrase-2026'

    try {
      // 1. Device A (Owner "Marcus") configures full shop profile & syncs to cloud
      localFirst.setRole('shop', {
        displayName: 'Marcus',
        shopName: 'Camden Bikefix',
        phone: '+44 20 7946 0001',
        email: 'workshop@camdenbikefix.co.uk',
        openingHours: 'Mon-Sat 09:00-18:00',
        geohash: 'gcpvj0du'
      })
      expect(localFirst.state.profile.ownerName).toBe('Marcus')

      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      await localFirst.SyncManager.updatePassphrase(pass)
      localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
      await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
      expect(cloudDocs[syncCode]?.ciphertext?.startsWith('ENC:')).toBe(true)

      const deviceASavedState = JSON.stringify(localFirst.getPayloadFromState())

      // 2. Device B (brand-new blank device) enters Sync Code + Passphrase on /sync and clicks Save & Sync Code
      localFirst.resetState()
      localStorage.removeItem(STORAGE_KEYS.SYNC_CODE)
      localFirst.SyncManager.settings.enabledTargets = []
      localFirst.SyncManager.settings.passphrase = ''
      localStorage.setItem(STORAGE_KEYS.SYNC_SHARE_MODE, 'true')

      const syncElB = document.createElement('div')
      renderSyncView(syncElB, {})
      syncElB.querySelector('#input-sync-passphrase').value = pass
      syncElB.querySelector('#input-firestore-sync-code').value = syncCode
      syncElB.querySelector('#btn-save-firestore-code').click()

      await vi.waitFor(() => {
        expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      })
      expect(localFirst.state.profile.phone).toBe('+44 20 7946 0001')
      expect(localFirst.state.profile.email).toBe('workshop@camdenbikefix.co.uk')
      expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
      expect(localFirst.state.profile.geohash).toBe('gcpvj0du')
      // Blank name on Device B is auto-filled with the shop owner's name
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      expect(localFirst.state.profile.displayName).toBe('Marcus')

      // 3. On Device B, a Mechanic changes their role & local name to "Sam Mechanic" and pushes a job update
      localFirst.setRole('mechanic', { displayName: 'Sam Mechanic' })
      expect(localFirst.state.profile.displayName).toBe('Sam Mechanic')
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      await localFirst.saveJob({ name: 'Wheel Truing', status: 'ToDo' })
      await localFirst.SyncManager.broadcastWrite()

      // 4. Device C (fresh device that left name blank -> generic "Receptionist") syncs AFTER Mechanic pushed
      localFirst.resetState()
      localFirst.setRole('receptionist', { displayName: 'Receptionist' })
      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      localFirst.SyncManager.settings.passphrase = pass
      localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
      await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })

      expect(localFirst.state.role).toBe('receptionist')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      expect(localFirst.state.profile.phone).toBe('+44 20 7946 0001')
      expect(localFirst.state.profile.email).toBe('workshop@camdenbikefix.co.uk')
      expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
      expect(localFirst.state.profile.geohash).toBe('gcpvj0du')
      // Inherits shop owner's name ("Marcus"), NOT the mechanic's name ("Sam Mechanic")!
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      expect(localFirst.state.profile.displayName).toBe('Marcus')

      // 5. Device A pulls Mechanic's update -> keeps "Marcus", then updates phone & hours -> Device B keeps "Sam Mechanic"
      localFirst.resetState()
      localFirst.applyPayloadToState(JSON.parse(deviceASavedState))
      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      localFirst.SyncManager.settings.passphrase = pass
      localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
      await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
      expect(localFirst.state.profile.displayName).toBe('Marcus')
      expect(localFirst.state.jobs.some((j) => j.name === 'Wheel Truing')).toBe(true)

      // Owner updates phone & opening hours
      localFirst.setRole('shop', {
        phone: '+44 20 7946 9999',
        openingHours: 'Tue-Sun 10:00-17:00'
      })
      localFirst.state.updatedAt = Date.now() + 5000
      await localFirst.SyncManager.broadcastWrite()

      // Device B (Mechanic "Sam Mechanic") pulls -> gets updated shop phone/hours, keeps "Sam Mechanic" & mechanic role!
      const mergedOnMechanic = localFirst.mergeStatePayloads(
        {
          version: 3,
          updatedAt: 1000,
          role: 'mechanic',
          profile: {
            displayName: 'Sam Mechanic',
            ownerName: 'Marcus',
            shopName: 'Camden Bikefix',
            shopId: 'shop_camden_bikefix',
            phone: '+44 20 7946 0001',
            email: 'workshop@camdenbikefix.co.uk',
            openingHours: 'Mon-Sat 09:00-18:00',
            geohash: 'gcpvj0du'
          }
        },
        localFirst.getPayloadFromState()
      )
      expect(mergedOnMechanic.role).toBe('mechanic')
      expect(mergedOnMechanic.profile.displayName).toBe('Sam Mechanic')
      expect(mergedOnMechanic.profile.ownerName).toBe('Marcus')
      expect(mergedOnMechanic.profile.phone).toBe('+44 20 7946 9999')
      expect(mergedOnMechanic.profile.openingHours).toBe('Tue-Sun 10:00-17:00')
    } finally {
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('sets up a QR-paired device just like the device they were just using (zero retyping) while allowing local role and name changes', async () => {
    const mockDocs = new Map()
    const mockDb = {
      collection: (colName) => ({
        doc: (docId) => {
          const key = `${colName}/${docId}`
          return {
            get: async () => ({
              exists: mockDocs.has(key),
              data: () => mockDocs.get(key)
            }),
            set: async (data) => {
              mockDocs.set(key, data)
            },
            onSnapshot: () => () => {}
          }
        }
      })
    }

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => mockDb
    localFirst.SyncTargets.Firestore.db = mockDb

    const syncCode = 'QR-DELIGHT1'
    const pass = 'delightful-qr-sync-passphrase'

    try {
      // 1. Device A: Owner sets up shop, staff list, role names, part, page, bike, job, preferences,
      //    and is currently working in Mechanic mode as "Sam"
      localFirst.setRole('shop', {
        displayName: 'Marcus',
        ownerName: 'Marcus',
        shopName: 'Camden Bikefix',
        phone: '+44 20 7946 0001',
        email: 'workshop@camdenbikefix.co.uk',
        openingHours: 'Mon-Sat 09:00-18:00',
        geohash: 'gcpvj0du',
        staffNames: { mechanic: ['Sam', 'Priya'], receptionist: ['Jo'] },
        roleNames: { shop: 'Marcus', mechanic: 'Sam', receptionist: 'Jo' }
      })
      await localFirst.savePart({
        id: 'p_qr_pad',
        title: 'Shimano Resin Brake Pads',
        itemPrice: 14,
        labourPrice: 12,
        customerSelectable: true
      })
      await localFirst.saveShopPage({
        id: 'sp_qr_home',
        url: '/',
        title: 'Camden Bikefix Home',
        content: 'Fast local bike repairs.',
        published: true
      })
      await localFirst.saveBike({
        id: 'bike_qr_1',
        name: 'Genesis Croix de Fer',
        make: 'Genesis',
        model: 'Croix de Fer'
      })
      await localFirst.saveJob({
        id: 'job_qr_1',
        name: 'Brake Pad Swap',
        bikeId: 'bike_qr_1',
        status: 'ToDo'
      })
      localFirst.state.dayBoundaryMode = '4am'
      // Switch Device A to Mechanic "Sam" before generating the QR pairing link
      localFirst.setRole('mechanic', { displayName: 'Sam' })

      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      await localFirst.SyncManager.updatePassphrase(pass)
      localFirst.SyncManager.toggleTarget('firestore', true, { skipAutoSync: true })
      await localFirst.SyncManager.broadcastWrite(localFirst.getPayloadFromState(), { force: true })

      const pairingLink = localFirst.SyncManager.getDevicePairingLink()
      expect(pairingLink).toContain(`code=${syncCode}`)
      expect(pairingLink).toContain('role=mechanic')
      expect(pairingLink).toContain('name=Sam')

      // Verify QR code SVG builds cleanly from this pairing URL
      const qrSvg = generateQRCodeSVG(pairingLink, 260)
      expect(qrSvg).toContain('<svg')

      // 2. Device B: Unconfigured device (even if it browsed home & bumped updatedAt with role: null!)
      //    scans Device A's QR link -> lands on /sync
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localStorage.clear()
      localFirst.resetState()
      localFirst.state.selectedShopId = 'shop_bikefix'
      localFirst.state.updatedAt = Date.now() + 10000
      localFirst.saveState(true)

      const hashPart = pairingLink.substring(pairingLink.indexOf('#'))
      window.history.replaceState(null, '', `/sync${hashPart}`)

      const syncElB = document.createElement('div')
      document.body.appendChild(syncElB)
      const mockApp = { user: false }
      const cleanupB = renderSyncView(syncElB, mockApp)

      await vi.waitFor(() => {
        expect(syncElB.querySelector('[data-testid="paired-device-welcome-card"]')).not.toBeNull()
      })

      // Device B is set up identically to Device A (the exact device they were just using) — zero retyping!
      expect(localFirst.state.role).toBe('mechanic')
      expect(localFirst.state.profile.displayName).toBe('Sam')
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
      expect(localFirst.state.profile.phone).toBe('+44 20 7946 0001')
      expect(localFirst.state.profile.email).toBe('workshop@camdenbikefix.co.uk')
      expect(localFirst.state.profile.geohash).toBe('gcpvj0du')
      expect(localFirst.state.profile.staffNames.mechanic).toEqual(['Sam', 'Priya'])
      expect(localFirst.state.profile.staffNames.receptionist).toEqual(['Jo'])
      expect(localFirst.state.profile.roleNames.receptionist).toBe('Jo')
      expect(localFirst.state.dayBoundaryMode).toBe('4am')
      expect(localFirst.state.parts.map((p) => p.id)).toContain('p_qr_pad')
      expect(localFirst.state.shopPages.map((p) => p.id)).toContain('sp_qr_home')
      expect(localFirst.state.bikes.map((b) => b.id)).toContain('bike_qr_1')
      expect(localFirst.state.jobs.map((j) => j.id)).toContain('job_qr_1')

      // Paired & Ready card shows active identity, shop summary, and Continue CTA
      expect(syncElB.querySelector('[data-testid="paired-active-identity"]').textContent).toContain('Mechanic')
      expect(syncElB.querySelector('[data-testid="paired-active-identity"]').textContent).toContain('Sam')
      expect(syncElB.querySelector('[data-testid="paired-synced-summary"]').textContent).toContain('Camden Bikefix')
      expect(syncElB.querySelector('[data-testid="btn-paired-continue-jobs"]').getAttribute('href')).toBe('/jobs')

      // 3. On Device B, user switches role & name right from the Paired & Ready card to a new Receptionist ("Elena")
      syncElB.querySelector('[data-testid="btn-paired-toggle-identity"]').click()
      expect(syncElB.querySelector('[data-testid="paired-identity-editor"]')).not.toBeNull()

      syncElB.querySelector('[data-testid="paired-role-receptionist"]').click()
      // Auto-fills remembered Receptionist name ("Jo") and lists synced Receptionists in dropdown!
      expect(syncElB.querySelector('[data-testid="paired-display-name"]').value).toBe('Jo')
      expect(syncElB.querySelector('[data-testid="paired-staff-select"]').textContent).toContain('Jo')

      const nameInput = syncElB.querySelector('[data-testid="paired-display-name"]')
      nameInput.value = 'Elena'
      nameInput.dispatchEvent(new Event('input'))
      syncElB.querySelector('[data-testid="btn-paired-apply-identity"]').click()

      expect(localFirst.state.role).toBe('receptionist')
      expect(localFirst.state.profile.displayName).toBe('Elena')
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      expect(localFirst.state.profile.staffNames.receptionist).toEqual(['Jo', 'Elena'])

      // Switching back to Bike Shop Owner pre-fills Marcus AND keeps shopName = Camden Bikefix!
      syncElB.querySelector('[data-testid="btn-paired-toggle-identity"]').click()
      syncElB.querySelector('[data-testid="paired-role-shop"]').click()
      expect(syncElB.querySelector('[data-testid="paired-display-name"]').value).toBe('Marcus')
      syncElB.querySelector('[data-testid="btn-paired-apply-identity"]').click()

      expect(localFirst.state.role).toBe('shop')
      expect(localFirst.state.profile.displayName).toBe('Marcus')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      expect(localFirst.state.profile.shopId).toBe('shop_camden_bikefix')

      cleanupB()
      syncElB.remove()

      // 4. Already-configured Device C (Receptionist "Front Desk") scanning the same QR link
      //    preserves its own local role & name while receiving all synced workshop data!
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localStorage.clear()
      localFirst.resetState()
      localFirst.setRole('receptionist', { displayName: 'Front Desk' })

      window.history.replaceState(null, '', `/sync${hashPart}`)
      const resC = await checkURLHashForDeviceSync()
      expect(resC.hadLocalRole).toBe(true)
      expect(localFirst.state.role).toBe('receptionist')
      expect(localFirst.state.profile.displayName).toBe('Front Desk')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      expect(localFirst.state.jobs.map((j) => j.id)).toContain('job_qr_1')
    } finally {
      window.history.replaceState(null, '', '/')
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('shows clear red error messages for wrong passwords, missing passwords, bad backups, offline sync, invalid LAN URLs, incomplete QR links, and wrong shared-job keys', async () => {
    const mockDocs = new Map()
    let simulateOffline = false
    const mockDb = {
      collection: (colName) => ({
        doc: (docId) => {
          const key = `${colName}/${docId}`
          return {
            get: async () => {
              if (simulateOffline) {
                const err = new Error('Failed to fetch: client is offline')
                err.code = 'unavailable'
                throw err
              }
              return {
                exists: mockDocs.has(key),
                data: () => mockDocs.get(key)
              }
            },
            set: async (data) => {
              if (simulateOffline) {
                const err = new Error('Failed to fetch: client is offline')
                err.code = 'unavailable'
                throw err
              }
              mockDocs.set(key, data)
            },
            onSnapshot: () => () => {}
          }
        }
      })
    }

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => mockDb
    localFirst.SyncTargets.Firestore.db = mockDb

    try {
      // Seed an encrypted cloud sync channel & an encrypted backup file with the REAL passphrase
      const realPass = 'CorrectWorkshopPass2026!'
      const syncCode = 'ERR-TEST1'
      const encryptedChannel = await E2EE.encrypt(
        {
          version: 3,
          updatedAt: Date.now(),
          role: 'shop',
          profile: { shopName: 'Camden Bikefix', ownerName: 'Marcus', displayName: 'Marcus' },
          parts: [],
          shopPages: [],
          bikes: [],
          jobs: []
        },
        realPass
      )
      mockDocs.set(`workshop_sync/${syncCode}`, { ciphertext: encryptedChannel })

      // 1. Backup import errors on /sync
      const syncEl = document.createElement('div')
      document.body.appendChild(syncEl)
      const cleanupSync = renderSyncView(syncEl, {})

      const pickBackup = async (content, name, passVal = '', expectedPattern = null) => {
        const prevText =
          syncEl.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || ''
        const passInput = syncEl.querySelector('#backup-passphrase')
        if (passInput) passInput.value = passVal
        const fileInput = syncEl.querySelector('#input-import-backup')
        const file = new File([content], name, { type: 'application/json' })
        Object.defineProperty(fileInput, 'files', { value: [file], configurable: true })
        fileInput.dispatchEvent(new Event('change'))
        await vi.waitFor(() => {
          const banner = syncEl.querySelector('[data-testid="sync-feedback-banner"]')
          expect(banner).not.toBeNull()
          expect(banner.getAttribute('data-feedback-type')).toBe('error')
          expect(banner.getAttribute('role')).toBe('alert')
          if (expectedPattern) {
            expect(banner.textContent).toMatch(expectedPattern)
          } else {
            expect(banner.textContent).not.toBe(prevText)
          }
        })
        return syncEl.querySelector('[data-testid="sync-feedback-banner"]').textContent
      }

      // 1a. Encrypted backup without passphrase
      await pickBackup(encryptedChannel, 'vault.json', '', /needs a passphrase/i)

      // 1b. Encrypted backup with WRONG passphrase
      await pickBackup(encryptedChannel, 'vault.json', 'WrongBackupPass!', /wrong passphrase/i)

      // 1c. Corrupted ENC: backup
      await pickBackup('ENC:not-valid-base64!!!', 'broken.json', 'anypass', /corrupted or incomplete/i)

      // 1d. Plain non-JSON file (must not throw uncaught!)
      await pickBackup('not json at all', 'notes.txt', '', /not a valid bikefix json backup/i)

      // 1e. Empty file
      await pickBackup('   ', 'empty.json', '', /empty/i)

      // 1f. Valid JSON from another app
      await pickBackup(
        '{"hello":"world"}',
        'other.json',
        '',
        /does not contain any recognizable bikefix backup/i
      )

      // 2. Cloud Sync wrong passphrase on Enable Cloud Sync (#chk-sync-firestore)
      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      syncEl.querySelector('#input-sync-passphrase').value = 'WrongCloudPass!'
      const chkFs = syncEl.querySelector('#chk-sync-firestore')
      chkFs.checked = true
      chkFs.dispatchEvent(new Event('change'))
      await vi.waitFor(() => {
        const b = syncEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(b?.getAttribute('data-feedback-type')).toBe('error')
        expect(b?.textContent).toMatch(/wrong passphrase/i)
      })
      expect(syncEl.querySelector('#chk-sync-firestore').checked).toBe(false)

      // 3. Cloud Sync wrong passphrase on Save & Sync Code (#btn-save-firestore-code)
      const syncCode2 = 'ERR-TEST2'
      mockDocs.set(`workshop_sync/${syncCode2}`, { ciphertext: encryptedChannel })
      localStorage.setItem(STORAGE_KEYS.SYNC_SHARE_MODE, 'true')
      const chkShare = syncEl.querySelector('#chk-firestore-share-mode')
      if (chkShare && !chkShare.checked) {
        chkShare.checked = true
        chkShare.dispatchEvent(new Event('change'))
      }
      syncEl.querySelector('#input-sync-passphrase').value = 'WrongCodePass!'
      syncEl.querySelector('#input-firestore-sync-code').value = syncCode2
      syncEl.querySelector('#btn-save-firestore-code').click()
      await vi.waitFor(() => {
        const b = syncEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(b?.getAttribute('data-feedback-type')).toBe('error')
        expect(b?.textContent).toMatch(/wrong passphrase.*ERR-TEST2/i)
      })

      // 4. Sync Now while offline -> reports network error instead of falsely claiming success!
      simulateOffline = true
      localFirst.SyncManager.settings.passphrase = realPass
      syncEl.querySelector('#btn-trigger-sync').click()
      await vi.waitFor(() => {
        const b = syncEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(b?.getAttribute('data-feedback-type')).toBe('error')
        expect(b?.textContent).toMatch(/could not reach|internet|wi-fi/i)
      })
      simulateOffline = false

      // 5. Invalid Local LAN URL -> clear format error
      syncEl.querySelector('#input-lan-sync-url').value = 'not-a-valid-url'
      syncEl.querySelector('#btn-save-lan-sync').click()
      await vi.waitFor(() => {
        const b = syncEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(b?.getAttribute('data-feedback-type')).toBe('error')
        expect(b?.textContent).toMatch(/http:\/\/ or https:\/\//i)
      })

      cleanupSync()
      syncEl.remove()

      // 6. Incomplete QR pairing link (missing passphrase) -> clear error on /sync
      window.history.replaceState(null, '', `/sync#sync?code=${syncCode}`)
      const syncIncompleteEl = document.createElement('div')
      document.body.appendChild(syncIncompleteEl)
      const cleanupIncomplete = renderSyncView(syncIncompleteEl, {})
      await vi.waitFor(() => {
        const b = syncIncompleteEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(b?.getAttribute('data-feedback-type')).toBe('error')
        expect(b?.textContent).toMatch(/incomplete pairing link.*missing passphrase/i)
      })
      cleanupIncomplete()
      syncIncompleteEl.remove()

      // 7. QR pairing link with WRONG passphrase -> clear wrong-passphrase error on /sync
      window.history.replaceState(null, '', `/sync#sync?code=${syncCode}&pass=WrongQRPass!`)
      const syncWrongQrEl = document.createElement('div')
      document.body.appendChild(syncWrongQrEl)
      const cleanupWrongQr = renderSyncView(syncWrongQrEl, {})
      await vi.waitFor(() => {
        const b = syncWrongQrEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(b?.getAttribute('data-feedback-type')).toBe('error')
        expect(b?.textContent).toMatch(/wrong passphrase/i)
      })
      expect(syncWrongQrEl.querySelector('[data-testid="paired-device-welcome-card"]')).toBeNull()
      cleanupWrongQr()
      syncWrongQrEl.remove()

      // 8. Shared job unlock with empty password & wrong password on JobView
      const sharedCipher = await E2EE.encrypt(
        { habitId: 'shared_err_1', name: 'Surly Disc Trucker', status: 'ToDo' },
        'RightShareKey99!'
      )
      mockDocs.set('shared_jobs/shared_err_1', { ciphertext: sharedCipher })

      localFirst.resetState()
      localFirst.setRole('customer', { displayName: 'Alex' })
      const jobEl = document.createElement('div')
      document.body.appendChild(jobEl)
      const cleanupJob = renderJobView(jobEl, {}, { id: 'shared_err_1' })

      // Empty password click shows error instead of doing nothing
      jobEl.querySelector('#btn-download-job').click()
      expect(jobEl.querySelector('[data-testid="job-unlock-error"]').textContent).toMatch(
        /enter the share key/i
      )

      // Wrong share password shows clear Wrong Share Password error
      jobEl.querySelector('#unlock-job-pwd').value = 'WrongShareKey!'
      jobEl.querySelector('#btn-download-job').click()
      await vi.waitFor(() => {
        expect(jobEl.querySelector('[data-testid="job-unlock-error"]').textContent).toMatch(
          /wrong share key/i
        )
      })
      cleanupJob()
      jobEl.remove()
    } finally {
      window.history.replaceState(null, '', '/')
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('supports per-device merge conflict strategy (default Prefer Local, Prefer Cloud, Ask Me) across profile fields and conflicting items while keeping fast-forward sync working', async () => {
    const mockDocs = new Map()
    const mockDb = {
      collection: (colName) => ({
        doc: (docId) => {
          const key = `${colName}/${docId}`
          return {
            get: async () => ({
              exists: mockDocs.has(key),
              data: () => mockDocs.get(key)
            }),
            set: async (data) => {
              mockDocs.set(key, data)
            },
            onSnapshot: () => () => {}
          }
        }
      })
    }

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => mockDb
    localFirst.SyncTargets.Firestore.db = mockDb

    const syncCode = 'CFL-STRAT1'
    const passphrase = 'ConflictStrategyTestPass2026!'

    const seedBaseState = (baseTs) => {
      localStorage.clear()
      localFirst.resetState()
      localFirst.setRole('shop', {
        displayName: 'Marcus',
        ownerName: 'Marcus',
        shopName: 'Base Workshop',
        openingHours: 'Mon-Fri 09:00-17:00',
        phone: '020 7946 0000'
      })
      localFirst.state.parts = [
        {
          id: 'part_shared',
          title: 'Shimano Chain',
          itemPrice: 20,
          labourPrice: 15,
          stockQty: 5,
          updatedAt: baseTs
        }
      ]
      localFirst.state.shopPages = [
        {
          id: 'page_shared',
          url: '/pricing',
          title: 'Pricing',
          content: 'Base pricing',
          updatedAt: baseTs
        }
      ]
      localFirst.state.bikes = [
        {
          id: 'bike_shared',
          make: 'Brompton',
          model: 'C Line',
          displayName: 'Brompton C Line',
          frameNumber: 'BR-001',
          updatedAt: baseTs
        }
      ]
      localFirst.state.jobs = [
        {
          id: 'job_shared',
          name: 'Annual Service',
          status: 'ToDo',
          notes: 'Initial notes',
          updatedAt: baseTs,
          chat: {
            c_base: { sender: 'Marcus', text: 'Checked in', createdAt: baseTs }
          }
        }
      ]
      localFirst.state.updatedAt = baseTs
      localFirst.saveState(true)
      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      localFirst.SyncManager.settings.passphrase = passphrase
      localFirst.SyncManager.settings.enabledTargets = ['firestore']
      localFirst.SyncManager.saveSyncSettings()
      localFirst.SyncManager.markSyncedNow(localFirst.getPayloadFromState())
    }

    const buildRemotePayload = (remoteTs) => ({
      version: 3,
      updatedAt: remoteTs,
      role: 'shop',
      profile: {
        displayName: 'Remote Bench',
        ownerName: 'Marcus',
        shopName: 'Cloud Workshop',
        openingHours: 'Mon-Sat 08:00-19:00',
        phone: '020 7946 9999'
      },
      parts: [
        {
          id: 'part_shared',
          title: 'Shimano Chain',
          itemPrice: 28,
          labourPrice: 15,
          stockQty: 3,
          updatedAt: remoteTs
        },
        {
          id: 'part_remote_only',
          title: 'Cloud Brake Pads',
          itemPrice: 12,
          labourPrice: 10,
          stockQty: 8,
          updatedAt: remoteTs
        }
      ],
      shopPages: [
        {
          id: 'page_shared',
          url: '/pricing',
          title: 'Cloud Pricing',
          content: 'Cloud updated pricing',
          updatedAt: remoteTs
        }
      ],
      bikes: [
        {
          id: 'bike_shared',
          make: 'Brompton',
          model: 'P Line',
          displayName: 'Brompton P Line',
          frameNumber: 'BR-CLOUD',
          updatedAt: remoteTs
        }
      ],
      jobs: [
        {
          id: 'job_shared',
          name: 'Annual Service',
          status: 'Ready',
          notes: 'Cloud mechanic completed service',
          updatedAt: remoteTs,
          chat: {
            c_base: { sender: 'Marcus', text: 'Checked in', createdAt: remoteTs - 5000 },
            c_remote: { sender: 'Sam', text: 'All done on cloud', createdAt: remoteTs }
          }
        }
      ],
      deletedJobIds: [],
      deletedBikeIds: [],
      deletedPartIds: [],
      deletedShopPageIds: [],
      updateLog: []
    })

    const applyLocalConcurrentEdits = (localTs) => {
      localFirst.state.profile.shopName = 'Local Workshop'
      localFirst.state.profile.openingHours = 'Tue-Fri 10:00-16:00'
      localFirst.state.profile.phone = '020 7946 1111'
      localFirst.state.parts = [
        {
          id: 'part_shared',
          title: 'Shimano Chain',
          itemPrice: 24,
          labourPrice: 15,
          stockQty: 7,
          updatedAt: localTs
        },
        {
          id: 'part_local_only',
          title: 'Local Inner Tube',
          itemPrice: 6,
          labourPrice: 8,
          stockQty: 20,
          updatedAt: localTs
        }
      ]
      localFirst.state.shopPages = [
        {
          id: 'page_shared',
          url: '/pricing',
          title: 'Local Pricing',
          content: 'Local updated pricing',
          updatedAt: localTs
        }
      ]
      localFirst.state.bikes = [
        {
          id: 'bike_shared',
          make: 'Brompton',
          model: 'T Line',
          displayName: 'Brompton T Line',
          frameNumber: 'BR-LOCAL',
          updatedAt: localTs
        }
      ]
      localFirst.state.jobs = [
        {
          id: 'job_shared',
          name: 'Annual Service',
          status: 'AwaitingParts',
          notes: 'Local mechanic replacing cables',
          updatedAt: localTs,
          chat: {
            c_base: { sender: 'Marcus', text: 'Checked in', createdAt: localTs - 5000 },
            c_local: { sender: 'Marcus', text: 'Swapping cables locally', createdAt: localTs }
          }
        }
      ]
      localFirst.state.updatedAt = localTs
      localFirst.saveState(true)
    }

    try {
      const baseTs = Date.now() - 60000
      const localTs = Date.now() + 10000
      const remoteTs = Date.now() + 20000 // Remote timestamp is NEWER than local!

      // 1. Default preference is Prefer Local, stored strictly per-device (never in synced payload)
      seedBaseState(baseTs)
      expect(localFirst.SyncManager.getConflictStrategy()).toBe('local')

      const syncEl = document.createElement('div')
      document.body.appendChild(syncEl)
      const cleanupSync = renderSyncView(syncEl, {})
      expect(syncEl.querySelector('[data-testid="conflict-strategy-local"]').checked).toBe(true)
      expect(syncEl.querySelector('[data-testid="conflict-strategy-cloud"]').checked).toBe(false)
      expect(syncEl.querySelector('[data-testid="conflict-strategy-ask"]').checked).toBe(false)

      // Changing via UI persists to localStorage and never enters synced payload
      const cloudRadio = syncEl.querySelector('[data-testid="conflict-strategy-cloud"]')
      cloudRadio.checked = true
      cloudRadio.dispatchEvent(new Event('change'))
      expect(localFirst.SyncManager.getConflictStrategy()).toBe('cloud')
      expect(localFirst.getPayloadFromState().conflictStrategy).toBeUndefined()

      cleanupSync()
      syncEl.remove()

      // 2. Clean fast-forward: even under default "Prefer Local", when local has NOT edited since last sync,
      //    cloud updates fast-forward cleanly without getting blocked!
      seedBaseState(baseTs)
      expect(localFirst.SyncManager.getConflictStrategy()).toBe('local')
      mockDocs.set(`workshop_sync/${syncCode}`, {
        ciphertext: await E2EE.encrypt(buildRemotePayload(remoteTs), passphrase)
      })
      const ffRes = await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
      expect(ffRes.conflicts).toBeNull()
      expect(localFirst.state.profile.shopName).toBe('Cloud Workshop')
      expect(localFirst.state.parts.find((p) => p.id === 'part_shared').itemPrice).toBe(28)
      expect(localFirst.state.jobs.find((j) => j.id === 'job_shared').status).toBe('Ready')

      // 3. True concurrent conflict under default "Prefer Local":
      //    Local wins on conflicting fields/items even when remote timestamp is newer,
      //    while non-conflicting new items from BOTH sides still merge together!
      seedBaseState(baseTs)
      applyLocalConcurrentEdits(localTs)
      mockDocs.set(`workshop_sync/${syncCode}`, {
        ciphertext: await E2EE.encrypt(buildRemotePayload(remoteTs), passphrase)
      })
      const localRes = await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
      expect(localRes.conflicts).toBeNull()
      expect(localFirst.pendingProfileConflicts).toBeNull()
      expect(localFirst.state.profile.shopName).toBe('Local Workshop')
      expect(localFirst.state.profile.openingHours).toBe('Tue-Fri 10:00-16:00')
      expect(localFirst.state.profile.phone).toBe('020 7946 1111')
      expect(localFirst.state.parts.find((p) => p.id === 'part_shared').itemPrice).toBe(24)
      expect(localFirst.state.parts.map((p) => p.id)).toEqual(
        expect.arrayContaining(['part_shared', 'part_local_only', 'part_remote_only'])
      )
      expect(localFirst.state.shopPages.find((p) => p.id === 'page_shared').title).toBe(
        'Local Pricing'
      )
      expect(localFirst.state.bikes.find((b) => b.id === 'bike_shared').displayName).toBe(
        'Brompton T Line'
      )
      const localJob = localFirst.state.jobs.find((j) => j.id === 'job_shared')
      expect(localJob.status).toBe('AwaitingParts')
      expect(Object.keys(localJob.chat || {})).toEqual(
        expect.arrayContaining(['c_base', 'c_local', 'c_remote'])
      )

      // 4. True concurrent conflict under "Prefer Cloud":
      //    Cloud wins on conflicting fields/items even when local timestamp is newer,
      //    while non-conflicting local additions are still preserved!
      seedBaseState(baseTs)
      localFirst.SyncManager.setConflictStrategy('cloud')
      applyLocalConcurrentEdits(remoteTs + 5000) // Local timestamp NEWER than remote!
      mockDocs.set(`workshop_sync/${syncCode}`, {
        ciphertext: await E2EE.encrypt(buildRemotePayload(remoteTs), passphrase)
      })
      const cloudRes = await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
      expect(cloudRes.conflicts).toBeNull()
      expect(localFirst.state.profile.shopName).toBe('Cloud Workshop')
      expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 08:00-19:00')
      expect(localFirst.state.profile.phone).toBe('020 7946 9999')
      expect(localFirst.state.parts.find((p) => p.id === 'part_shared').itemPrice).toBe(28)
      expect(localFirst.state.parts.map((p) => p.id)).toEqual(
        expect.arrayContaining(['part_shared', 'part_local_only', 'part_remote_only'])
      )
      expect(localFirst.state.shopPages.find((p) => p.id === 'page_shared').title).toBe(
        'Cloud Pricing'
      )
      expect(localFirst.state.bikes.find((b) => b.id === 'bike_shared').displayName).toBe(
        'Brompton P Line'
      )
      expect(localFirst.state.jobs.find((j) => j.id === 'job_shared').status).toBe('Ready')

      // 5. True concurrent conflict under "Ask Me":
      //    SyncView shows conflict card for BOTH profile fields and conflicting items,
      //    supports Keep All Local / Use All Cloud quick buttons and mix-and-match Apply!
      seedBaseState(baseTs)
      localFirst.SyncManager.setConflictStrategy('ask')
      applyLocalConcurrentEdits(localTs)
      mockDocs.set(`workshop_sync/${syncCode}`, {
        ciphertext: await E2EE.encrypt(buildRemotePayload(remoteTs), passphrase)
      })
      const askRes = await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: true })
      expect(askRes.conflicts).not.toBeNull()
      expect(Object.keys(askRes.conflicts.fields)).toEqual(
        expect.arrayContaining(['shopName', 'openingHours', 'phone'])
      )
      expect(askRes.conflicts.items.map((i) => i.key)).toEqual(
        expect.arrayContaining([
          'part:part_shared',
          'page:page_shared',
          'bike:bike_shared',
          'job:job_shared'
        ])
      )

      const askEl = document.createElement('div')
      document.body.appendChild(askEl)
      const cleanupAsk = renderSyncView(askEl, {})

      const card = askEl.querySelector('[data-testid="profile-conflict-card"]')
      expect(card).not.toBeNull()

      // Quick "Use All Cloud" then "Keep All Local" toggles every conflict radio
      askEl.querySelector('[data-testid="btn-conflict-all-remote"]').click()
      expect(askEl.querySelector('[data-testid="conflict-choice-shopName-remote"]').checked).toBe(
        true
      )
      expect(
        askEl.querySelector('[data-testid="conflict-item-part-part_shared-remote"]').checked
      ).toBe(true)
      askEl.querySelector('[data-testid="btn-conflict-all-local"]').click()
      expect(askEl.querySelector('[data-testid="conflict-choice-shopName-local"]').checked).toBe(
        true
      )
      expect(
        askEl.querySelector('[data-testid="conflict-item-part-part_shared-local"]').checked
      ).toBe(true)

      // Mix-and-match: keep local shopName/phone/page/bike, use cloud openingHours/part/job
      askEl.querySelector('[data-testid="conflict-choice-openingHours-remote"]').checked = true
      askEl.querySelector('[data-testid="conflict-item-part-part_shared-remote"]').checked = true
      askEl.querySelector('[data-testid="conflict-item-job-job_shared-remote"]').checked = true
      askEl.querySelector('[data-testid="btn-resolve-profile-conflicts"]').click()

      expect(localFirst.pendingProfileConflicts).toBeNull()
      await vi.waitFor(() => {
        expect(askEl.querySelector('[data-testid="profile-conflict-card"]')).toBeNull()
      })
      expect(localFirst.state.profile.shopName).toBe('Local Workshop')
      expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 08:00-19:00')
      expect(localFirst.state.profile.phone).toBe('020 7946 1111')
      expect(localFirst.state.parts.find((p) => p.id === 'part_shared').itemPrice).toBe(28)
      expect(localFirst.state.shopPages.find((p) => p.id === 'page_shared').title).toBe(
        'Local Pricing'
      )
      expect(localFirst.state.bikes.find((b) => b.id === 'bike_shared').displayName).toBe(
        'Brompton T Line'
      )
      const resolvedJob = localFirst.state.jobs.find((j) => j.id === 'job_shared')
      expect(resolvedJob.status).toBe('Ready')
      expect(Object.keys(resolvedJob.chat || {})).toEqual(
        expect.arrayContaining(['c_base', 'c_local', 'c_remote'])
      )

      cleanupAsk()
      askEl.remove()
    } finally {
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('compresses JSON with gzip before encrypting, stays backwards-compatible with uncompressed ENC: payloads, and transparently chunks >1 MiB payloads across workshop_sync and shared_jobs', async () => {
    const passphrase = 'LargeWorkshopChunkPass2026!'

    // 1. Gzip compression dramatically shrinks repetitive JSON payloads while staying ENC: prefixed
    const repetitiveParts = Array.from({ length: 250 }, (_, i) => ({
      id: `part_gz_${i}`,
      title: `Shimano Deore Brake Pad Set Variant ${i}`,
      category: 'Brakes & Rotors',
      make: 'Shimano',
      model: 'Deore XT M8100',
      itemPrice: 18.5,
      labourPrice: 15,
      jobDescription:
        'High-performance metallic brake pad set with cooling fins for hydraulic disc calipers.'
    }))
    const rawJsonLen = JSON.stringify({ parts: repetitiveParts }).length
    expect(rawJsonLen).toBeGreaterThan(50000)
    const compressedCipher = await E2EE.encrypt({ parts: repetitiveParts }, passphrase)
    expect(compressedCipher.startsWith('ENC:')).toBe(true)
    expect(compressedCipher.length).toBeLessThan(rawJsonLen * 0.25)
    const decodedCompressed = await E2EE.decrypt(compressedCipher, passphrase)
    expect(decodedCompressed.parts.length).toBe(250)
    expect(decodedCompressed.parts[123].title).toBe('Shimano Deore Brake Pad Set Variant 123')

    // 2. Backwards compatibility: legacy uncompressed AES-256-GCM ENC: payloads still decrypt cleanly
    const legacyObj = { version: 3, legacyNote: 'Uncompressed backup from older Bikefix version' }
    const legacySalt = await E2EE.getSaltForPassphrase(passphrase)
    const legacyIv = crypto.getRandomValues(new Uint8Array(12))
    const legacyKey = await E2EE.getKey(passphrase, legacySalt)
    const legacyRawBytes = new TextEncoder().encode(JSON.stringify(legacyObj))
    const legacyEncrypted = new Uint8Array(
      await crypto.subtle.encrypt({ name: 'AES-GCM', iv: legacyIv }, legacyKey, legacyRawBytes)
    )
    const legacyCombined = new Uint8Array(
      legacySalt.length + legacyIv.length + legacyEncrypted.length
    )
    legacyCombined.set(legacySalt, 0)
    legacyCombined.set(legacyIv, legacySalt.length)
    legacyCombined.set(legacyEncrypted, legacySalt.length + legacyIv.length)
    const legacyCiphertext =
      'ENC:' + Buffer.from(legacyCombined).toString('base64')
    const decodedLegacy = await E2EE.decrypt(legacyCiphertext, passphrase)
    expect(decodedLegacy).toEqual(legacyObj)

    // 3. In-memory Firestore mock with full subcollection support (chunks/) AND hard 1,048,487-byte field check!
    const FIRESTORE_MAX_FIELD_BYTES = 1048487
    const mockDocs = new Map()
    const makeDocRef = (docPath) => ({
      get: async () => ({
        exists: mockDocs.has(docPath),
        data: () => mockDocs.get(docPath)
      }),
      set: async (data, opts) => {
        Object.entries(data || {}).forEach(([k, v]) => {
          if (typeof v === 'string' && Buffer.byteLength(v, 'utf8') > FIRESTORE_MAX_FIELD_BYTES) {
            throw new Error(
              `The value of property "${k}" is longer than ${FIRESTORE_MAX_FIELD_BYTES} bytes.`
            )
          }
        })
        const next = opts && opts.merge && mockDocs.has(docPath)
          ? { ...mockDocs.get(docPath), ...data }
          : { ...data }
        mockDocs.set(docPath, next)
      },
      delete: async () => {
        mockDocs.delete(docPath)
      },
      collection: (subCol) => ({
        doc: (subId) => makeDocRef(`${docPath}/${subCol}/${subId}`)
      }),
      onSnapshot: () => () => {}
    })
    const mockDb = {
      collection: (colName) => ({
        doc: (docId) => makeDocRef(`${colName}/${docId}`)
      })
    }

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => mockDb
    localFirst.SyncTargets.Firestore.db = mockDb

    // Build ~1.15 MB of incompressible random Base64 (imitating embedded bike/part photos)
    // so even AFTER gzip the ENC: ciphertext exceeds 1,500,000 bytes (> Firestore 1 MiB limit!)
    const makeRandomBase64 = (byteCount) => {
      const buf = new Uint8Array(byteCount)
      for (let offset = 0; offset < byteCount; offset += 65536) {
        crypto.getRandomValues(buf.subarray(offset, Math.min(offset + 65536, byteCount)))
      }
      return Buffer.from(buf).toString('base64')
    }
    const fakePhotoA = 'data:image/jpeg;base64,' + makeRandomBase64(420000)
    const fakePhotoB = 'data:image/jpeg;base64,' + makeRandomBase64(420000)

    try {
      const syncCode = 'BIG-CHUNK1'
      localStorage.clear()
      localFirst.resetState()
      localFirst.setRole('shop', {
        displayName: 'Marcus',
        ownerName: 'Marcus',
        shopName: 'Mega Photo Workshop',
        openingHours: 'Mon-Sat 08:00-18:00'
      })
      localFirst.state.parts = [
        {
          id: 'part_big_photo_1',
          title: 'Carbon Wheelset Photo A',
          itemPrice: 650,
          labourPrice: 40,
          image: fakePhotoA,
          updatedAt: Date.now()
        },
        {
          id: 'part_big_photo_2',
          title: 'Carbon Wheelset Photo B',
          itemPrice: 720,
          labourPrice: 40,
          image: fakePhotoB,
          updatedAt: Date.now()
        }
      ]
      localFirst.saveState(true)
      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      localFirst.SyncManager.settings.passphrase = passphrase
      localFirst.SyncManager.settings.enabledTargets = ['firestore']
      localFirst.SyncManager.saveSyncSettings()

      // Broadcast >1.5 MB encrypted workshop payload — succeeds without hitting Firestore's 1 MiB cap!
      await localFirst.SyncManager.broadcastWrite(localFirst.getPayloadFromState(), {
        force: true,
        throwOnError: true
      })

      const parentDoc = mockDocs.get(`workshop_sync/${syncCode}`)
      expect(parentDoc).toBeDefined()
      expect(parentDoc.chunked).toBe(true)
      expect(parentDoc.chunkCount).toBeGreaterThanOrEqual(2)
      expect(parentDoc.ciphertext.startsWith('ENC:')).toBe(true)
      expect(parentDoc.ciphertext.length).toBeLessThan(1000)

      const firstChunkKeys = Array.from(mockDocs.keys()).filter((k) =>
        k.startsWith(`workshop_sync/${syncCode}/chunks/`)
      )
      expect(firstChunkKeys.length).toBe(parentDoc.chunkCount)
      firstChunkKeys.forEach((k) => {
        const chunkData = mockDocs.get(k)
        expect(chunkData.ciphertext.startsWith('ENC:')).toBe(true)
        expect(chunkData.ciphertext.length).toBeLessThanOrEqual(650004)
      })

      // Wrong passphrase fails immediately with WRONG_PASSPHRASE on the encrypted manifest
      await expect(
        localFirst.SyncTargets.Firestore.validateChannelAccess(syncCode, 'WrongPassphrase999!')
      ).rejects.toMatchObject({ code: 'WRONG_PASSPHRASE' })

      // Fresh Device B downloads & reassembles all chunks cleanly
      localStorage.clear()
      localFirst.resetState()
      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      localFirst.SyncManager.settings.passphrase = passphrase
      localFirst.SyncManager.settings.enabledTargets = ['firestore']
      localFirst.SyncManager.saveSyncSettings()

      const pullRes = await localFirst.SyncManager.pullAndMergeAll({ throwOnTargetError: true })
      expect(pullRes.merged).toBe(true)
      expect(localFirst.state.profile.shopName).toBe('Mega Photo Workshop')
      expect(localFirst.state.parts.find((p) => p.id === 'part_big_photo_1').image).toBe(fakePhotoA)
      expect(localFirst.state.parts.find((p) => p.id === 'part_big_photo_2').image).toBe(fakePhotoB)

      // Tampering with a single chunk fails full-payload AES-256-GCM authentication
      const tamperedKey = firstChunkKeys[0]
      const origChunk = mockDocs.get(tamperedKey)
      mockDocs.set(tamperedKey, {
        ...origChunk,
        ciphertext:
          origChunk.ciphertext.slice(0, 20) +
          (origChunk.ciphertext[20] === 'A' ? 'B' : 'A') +
          origChunk.ciphertext.slice(21)
      })
      await expect(localFirst.SyncTargets.Firestore.downloadBackup()).rejects.toMatchObject({
        code: 'WRONG_PASSPHRASE'
      })
      mockDocs.set(tamperedKey, origChunk)

      // Updating the chunked backup rotates chunkPrefix (and signs every new chunk + parent doc)
      // so server-side `onWorkshopSyncWrite` can safely delete superseded chunks while client delete stays locked.
      const prevChunkPrefix = parentDoc.chunkPrefix
      expect(prevChunkPrefix).toBeTruthy()
      expect(parentDoc.signature).toBeTruthy()
      expect(parentDoc.channelAuthHash).toBeTruthy()
      localFirst.state.profile.shopName = 'Mega Photo Workshop v2'
      localFirst.saveState(true)
      await localFirst.SyncManager.broadcastWrite(localFirst.getPayloadFromState(), {
        force: true,
        throwOnError: true
      })
      const parentDocV2 = mockDocs.get(`workshop_sync/${syncCode}`)
      expect(parentDocV2.chunked).toBe(true)
      expect(parentDocV2.chunkPrefix).toBeTruthy()
      expect(parentDocV2.chunkPrefix).not.toBe(prevChunkPrefix)
      expect(parentDocV2.signature).toBeTruthy()

      // 4. Shared job catalogue trims heavy unrelated Base64 thumbnails while preserving
      //    thumbnails for parts used on the job AND chunking >1 MiB shared jobs cleanly!
      const unrelatedPhoto = 'data:image/jpeg;base64,' + makeRandomBase64(120000)
      localFirst.state.parts.push({
        id: 'part_unrelated_heavy',
        shopId: localFirst.getActiveShopId(),
        title: 'Unrelated Suspension Fork',
        itemPrice: 450,
        labourPrice: 50,
        image: unrelatedPhoto,
        updatedAt: Date.now()
      })
      const sharedDocId = 'shared_big_chunk_1'
      const sharedPwd = 'BigSharedJobPwd2026!'
      const bigJob = {
        id: 'job_big_1',
        name: 'Custom Tandem Rebuild',
        status: 'ToDo',
        notes: 'Huge photo catalogue attached',
        services: [
          { partId: 'part_big_photo_1', title: 'Carbon Wheelset Photo A', price: 690, num: 1 },
          { partId: 'part_big_photo_2', title: 'Carbon Wheelset Photo B', price: 760, num: 1 }
        ],
        sharing: {
          enabled: true,
          docId: sharedDocId,
          collection: sharedDocId,
          password: sharedPwd
        }
      }
      localFirst.state.jobs = [bigJob]
      localFirst.saveState(true)

      await localFirst.SyncTargets.Firestore.uploadPerHabitBackup(bigJob, true)
      const sharedParent = mockDocs.get(`shared_jobs/${sharedDocId}`)
      expect(sharedParent).toBeDefined()
      expect(sharedParent.chunked).toBe(true)
      expect(sharedParent.chunkCount).toBeGreaterThanOrEqual(2)
      expect(sharedParent.ciphertext.length).toBeLessThan(1000)
      expect(sharedParent.signature).toBeTruthy()
      const sharedChunks = Array.from(mockDocs.keys()).filter((k) =>
        k.startsWith(`shared_jobs/${sharedDocId}/chunks/`)
      )
      expect(sharedChunks.length).toBe(sharedParent.chunkCount)
      sharedChunks.forEach((k) => {
        expect(mockDocs.get(k).signature).toBeTruthy()
        expect(mockDocs.get(k).writerPublicKey).toBe(sharedParent.writerPublicKey)
      })

      const restoredSharedJob = await localFirst.SyncTargets.Firestore.downloadPerHabitBackup(
        sharedDocId,
        sharedPwd
      )
      expect(restoredSharedJob.name).toBe('Custom Tandem Rebuild')
      expect(restoredSharedJob.shopPartsCatalogue.length).toBe(3)
      // Used job parts retain their images, while unrelated heavy catalogue part image is stripped!
      expect(
        restoredSharedJob.shopPartsCatalogue.find((p) => p.id === 'part_big_photo_1').image
      ).toBe(fakePhotoA)
      expect(
        restoredSharedJob.shopPartsCatalogue.find((p) => p.id === 'part_unrelated_heavy').image
      ).toBeUndefined()
      expect(
        restoredSharedJob.shopPartsCatalogue.find((p) => p.id === 'part_unrelated_heavy').title
      ).toBe('Unrelated Suspension Fork')
    } finally {
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('backs up and syncs Shop Owner ECDSA signing key ONLY inside encrypted backups/sync (keeping mechanic keys separate) and hydrates IndexedDB cleanly without onboarding flash', async () => {
    const mockDocs = new Map()
    const mockDb = {
      collection: (colName) => ({
        doc: (docId) => ({
          get: async () => ({
            exists: mockDocs.has(`${colName}/${docId}`),
            data: () => mockDocs.get(`${colName}/${docId}`)
          }),
          set: async (data, opts) => {
            const key = `${colName}/${docId}`
            mockDocs.set(key, opts?.merge && mockDocs.has(key) ? { ...mockDocs.get(key), ...data } : { ...data })
          },
          onSnapshot: () => () => {}
        })
      })
    }
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => mockDb
    localFirst.SyncTargets.Firestore.db = mockDb

    // Intercept downloaded backup contents from SyncView (jsdom Blob lacks .text(), use FileReader)
    const readBlobAsText = (blob) =>
      new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result || ''))
        reader.onerror = reject
        reader.readAsText(blob)
      })
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    let lastDownloadedBlob = null
    URL.createObjectURL = (blob) => {
      lastDownloadedBlob = blob
      return 'blob:mock-backup'
    }
    URL.revokeObjectURL = () => {}

    try {
      // 1. Shop Owner sets up workshop and generates original ECDSA signing keypair
      localStorage.clear()
      CryptoKeys._cachedKeyPair = null
      localFirst.resetState()
      localFirst.setRole('shop', {
        displayName: 'Marcus',
        ownerName: 'Marcus',
        shopName: 'Camden Cycles',
        openingHours: 'Mon-Fri 09:00-18:00',
        geohash: 'gcpvj0du'
      })
      const ownerKp = await CryptoKeys.getOrCreateUserKeyPair()
      localFirst.CLIENT_ID = ownerKp.publicKeyBase64

      // Plaintext JSON export MUST NEVER include shopOwnerKeypair!
      const syncEl = document.createElement('div')
      document.body.appendChild(syncEl)
      const cleanupSync = renderSyncView(syncEl, {})

      syncEl.querySelector('#backup-passphrase').value = ''
      syncEl.querySelector('#btn-export-backup').click()
      await vi.waitFor(() => expect(lastDownloadedBlob).not.toBeNull())
      const plainJsonText = await readBlobAsText(lastDownloadedBlob)
      const plainObj = JSON.parse(plainJsonText)
      expect(plainObj.shopOwnerKeypair).toBeUndefined()

      // Encrypted backup export MUST include shopOwnerKeypair inside ENC: ciphertext!
      lastDownloadedBlob = null
      const backupPass = 'OwnerKeyBackupPass2026!'
      syncEl.querySelector('#backup-passphrase').value = backupPass
      syncEl.querySelector('#btn-export-backup').click()
      await vi.waitFor(() => expect(lastDownloadedBlob).not.toBeNull())
      const encBackupText = await readBlobAsText(lastDownloadedBlob)
      expect(encBackupText.startsWith('ENC:')).toBe(true)
      const decryptedBackup = await E2EE.decrypt(encBackupText, backupPass)
      expect(decryptedBackup.shopOwnerKeypair?.publicKeySpki).toBe(ownerKp.publicKeyBase64)
      expect(decryptedBackup.shopOwnerKeypair?.privateKeyJwk).toBeTruthy()
      cleanupSync()
      syncEl.remove()

      // 2. Wiped replacement device restores the encrypted backup -> recovers exact Shop Owner ECDSA key!
      localStorage.clear()
      CryptoKeys._cachedKeyPair = null
      localFirst.resetState()
      const freshKpBefore = await CryptoKeys.getOrCreateUserKeyPair()
      expect(freshKpBefore.publicKeyBase64).not.toBe(ownerKp.publicKeyBase64)

      const restoreEl = document.createElement('div')
      document.body.appendChild(restoreEl)
      const cleanupRestore = renderSyncView(restoreEl, {})
      restoreEl.querySelector('#backup-passphrase').value = backupPass
      const fileInput = restoreEl.querySelector('#input-import-backup')
      const encFile = new File([encBackupText], 'owner-backup.json', { type: 'text/plain' })
      Object.defineProperty(fileInput, 'files', { value: [encFile], configurable: true })
      fileInput.dispatchEvent(new Event('change'))

      await vi.waitFor(() => {
        expect(restoreEl.querySelector('[data-testid="chk-import-signingKey"]')).not.toBeNull()
      })
      expect(restoreEl.querySelector('[data-testid="chk-import-signingKey"]').checked).toBe(true)
      restoreEl.querySelector('[data-testid="btn-confirm-import-backup"]').click()

      await vi.waitFor(async () => {
        const restoredKp = await CryptoKeys.getOrCreateUserKeyPair()
        expect(restoredKp.publicKeyBase64).toBe(ownerKp.publicKeyBase64)
      })
      expect(localFirst.CLIENT_ID).toBe(ownerKp.publicKeyBase64)
      cleanupRestore()
      restoreEl.remove()

      // 3. Encrypted workshop_sync: Owner's privateKeyJwk is NEVER exposed inside shared workshop_sync —
      //    only a Recovery-Code-wrapped ENC:... envelope is synced! Mechanic devices cannot extract it,
      //    while a replacement Owner device unlocks it via the offline 24-digit Recovery Code!
      const syncCode = 'KEY-SYNC1'
      const syncPass = 'KeySyncChannelPass2026!'
      localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
      localFirst.SyncManager.settings.passphrase = syncPass
      localFirst.SyncManager.settings.enabledTargets = ['firestore']
      localFirst.SyncManager.saveSyncSettings()
      await localFirst.SyncManager.broadcastWrite(localFirst.getPayloadFromState(), {
        force: true,
        throwOnError: true
      })
      const ownerRecovery = await localFirst.SyncManager.generateRecoveryCode()
      expect(ownerRecovery.wrappedOwnerKey).toBe(true)

      // Inspect decrypted workshop_sync payload: MUST NOT contain raw privateKeyJwk!
      const syncedDocRaw = mockDocs.get(`workshop_sync/${syncCode}`)
      const decryptedSharedSync = await E2EE.decrypt(syncedDocRaw.ciphertext, syncPass)
      expect(decryptedSharedSync.shopOwnerKeypair).toBeUndefined()
      expect(JSON.stringify(decryptedSharedSync)).not.toContain('privateKeyJwk')
      expect(decryptedSharedSync.wrappedShopOwnerKeypair?.encryptedKeypair?.startsWith('ENC:')).toBe(
        true
      )
      expect(decryptedSharedSync.wrappedShopOwnerKeypair?.publicKeySpki).toBe(
        ownerKp.publicKeyBase64
      )

      // Mechanic device joins same channel -> keeps its OWN distinct keypair & cannot unlock owner key!
      const authFnSpy = vi
        .spyOn(localFirst, 'callCloudFunction')
        .mockImplementation(async (name, data) => {
          if (name === 'authorizeWorkshopSyncDevice') {
            const wsKey = `workshop_sync/${data.syncCode}`
            const existing = mockDocs.get(wsKey)
            expect(existing).toBeDefined()
            expect(data.authProof).toBe(existing.channelAuthHash)
            const sigOk = await CryptoKeys.verifySignature(
              data.participantPublicKey,
              data.signature,
              `${data.syncCode}:authorize_sync:${data.authProof}`
            )
            expect(sigOk).toBe(true)
            mockDocs.set(wsKey, {
              ...existing,
              allowedPublicKeys: Array.from(
                new Set([...(existing.allowedPublicKeys || []), data.participantPublicKey])
              )
            })
            return { success: true, syncCode: data.syncCode }
          }
          throw new Error(`Unexpected function ${name}`)
        })
      try {
        localStorage.clear()
        CryptoKeys._cachedKeyPair = null
        localFirst.SyncManager._wrappedShopOwnerKeypair = null
        localFirst.resetState()
        localFirst.setRole('mechanic', { displayName: 'Dave Bench' })
        const mechKp = await CryptoKeys.getOrCreateUserKeyPair()
        localFirst.CLIENT_ID = mechKp.publicKeyBase64
        localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
        localFirst.SyncManager.settings.passphrase = syncPass
        localFirst.SyncManager.settings.enabledTargets = ['firestore']
        localFirst.SyncManager.saveSyncSettings()
        await localFirst.SyncManager.pullAndMergeAll({ throwOnTargetError: true })
        expect(authFnSpy).toHaveBeenCalledWith(
          'authorizeWorkshopSyncDevice',
          expect.objectContaining({
            syncCode,
            participantPublicKey: mechKp.publicKeyBase64
          }),
          expect.any(Object)
        )
        expect((await CryptoKeys.getOrCreateUserKeyPair()).publicKeyBase64).toBe(
          mechKp.publicKeyBase64
        )
        expect(localFirst.CLIENT_ID).toBe(mechKp.publicKeyBase64)
        expect(localFirst.SyncManager.hasRecoverableOwnerSigningKey()).toBe(false)

        // Replacement Owner device joins even AFTER Mechanic synced:
        // does NOT auto-adopt without the Recovery Code, rejects wrong Recovery Code,
        // and restores the exact Owner ECDSA keypair via inline /sync Unlock UI with the 24-digit code!
        localStorage.clear()
        CryptoKeys._cachedKeyPair = null
        localFirst.SyncManager._wrappedShopOwnerKeypair = null
        localFirst.resetState()
        localFirst.state.role = 'shop'
        const tempReplacementKp = await CryptoKeys.getOrCreateUserKeyPair()
        localFirst.CLIENT_ID = tempReplacementKp.publicKeyBase64
        localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
        localFirst.SyncManager.settings.passphrase = syncPass
        localFirst.SyncManager.settings.enabledTargets = ['firestore']
        localFirst.SyncManager.saveSyncSettings()
        await localFirst.SyncManager.pullAndMergeAll({ throwOnTargetError: true })
        expect(localFirst.state.role).toBe('shop')
        expect(localFirst.CLIENT_ID).toBe(tempReplacementKp.publicKeyBase64)
        expect(localFirst.SyncManager.hasRecoverableOwnerSigningKey()).toBe(true)
      } finally {
        authFnSpy.mockRestore()
      }

      await expect(
        localFirst.SyncManager.unlockOwnerSigningKeyWithRecoveryCode('0000-0000-0000-0000-0000-0000')
      ).rejects.toThrow(/Invalid Recovery Code/i)

      const unlockEl = document.createElement('div')
      document.body.appendChild(unlockEl)
      const cleanupUnlock = renderSyncView(unlockEl, {})
      await vi.waitFor(() => {
        expect(unlockEl.querySelector('[data-testid="unlock-owner-key-box"]')).not.toBeNull()
      })
      unlockEl.querySelector('[data-testid="input-unlock-owner-key-code"]').value =
        ownerRecovery.code.replace(/-/g, ' ')
      unlockEl.querySelector('[data-testid="btn-unlock-owner-key"]').click()

      await vi.waitFor(async () => {
        const unlockedKp = await CryptoKeys.getOrCreateUserKeyPair()
        expect(unlockedKp.publicKeyBase64).toBe(ownerKp.publicKeyBase64)
        expect(localFirst.CLIENT_ID).toBe(ownerKp.publicKeyBase64)
        expect(localFirst.SyncManager.hasRecoverableOwnerSigningKey()).toBe(false)
      })

      // Inline PWA Revoke UI (no window.prompt!) opens confirmation form inside Connected Devices
      await vi.waitFor(() => {
        expect(unlockEl.querySelector('[data-action="revoke-sync-device"]')).not.toBeNull()
      })
      unlockEl.querySelector('[data-action="revoke-sync-device"]').click()
      expect(unlockEl.querySelector('[data-testid="inline-revoke-device-form"]')).not.toBeNull()
      unlockEl.querySelector('[data-testid="btn-cancel-revoke-device"]').click()
      expect(unlockEl.querySelector('[data-testid="inline-revoke-device-form"]')).toBeNull()
      cleanupUnlock()
      unlockEl.remove()

      // 4. IndexedDB hydration guard: once migrated to IndexedDB (localStorage key removed),
      //    needsAsyncHydration() signals boot to await loadStateAsync() before mounting UI!
      const idbPayload = JSON.stringify(localFirst.getPayloadFromState())
      const origIdbGet = localFirst.IndexedDBDriver.getItem
      const origIndexedDB = globalThis.indexedDB
      globalThis.indexedDB = globalThis.indexedDB || {}
      localFirst.IndexedDBDriver.getItem = async (k) =>
        k === localFirst.STORAGE_KEY ? idbPayload : null

      try {
        localFirst.resetState()
        localStorage.removeItem(localFirst.STORAGE_KEY)
        localStorage.setItem(STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, 'indexedDB')
        localFirst.activeStorageEngine = 'indexedDB'

        expect(localFirst.needsAsyncHydration()).toBe(true)
        await localFirst.loadStateAsync()
        expect(localFirst.needsAsyncHydration()).toBe(false)
        expect(localFirst.hasRole()).toBe(true)
        expect(localFirst.state.profile.shopName).toBe('Camden Cycles')

        // Subsequent synchronous loadState() calls preserve hydrated in-memory state cleanly
        localFirst.loadState()
        expect(localFirst.hasRole()).toBe(true)
        expect(localFirst.state.profile.shopName).toBe('Camden Cycles')
      } finally {
        localFirst.IndexedDBDriver.getItem = origIdbGet
        if (origIndexedDB === undefined) delete globalThis.indexedDB
      }
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('separates shared job chat vs editor secrets, persists offline queues until reconnect, requests persistent storage, and supports configurable LAN body limits', async () => {
    const { createLanSyncServer } = await import('../../scripts/lan-sync-server.js')

    // 1. Shared job links separate customerUrl (no editorSecret) from editorUrl (has ed=),
    //    and editorSecret NEVER leaks into the encrypted getPerHabitPayload()!
    localFirst.resetState()
    localFirst.setRole('shop', { displayName: 'Owner', shopName: 'Hackney Cycles' })
    const job = {
      id: 'job_sep_1',
      name: 'Wheel True',
      status: 'ToDo',
      sharing: {
        enabled: true,
        docId: 'share_sep_1',
        collection: 'share_sep_1',
        password: 'CustomerReadableKey123!',
        readOnly: false,
        enableChat: true
      }
    }
    localFirst.state.jobs = [job]
    localFirst.saveState(true)
    const links = localFirst.getShareLinks(job)
    expect(links.customerUrl).toContain('ro=1')
    expect(links.customerUrl).not.toContain('ed=')
    expect(links.editorUrl).toContain('editor=1')
    expect(links.editorUrl).toContain('ed=')
    expect(job.sharing.editorSecret).toBeTruthy()

    const perHabitPayloadStr = JSON.stringify(localFirst.getPerHabitPayload(job))
    expect(perHabitPayloadStr).not.toContain(job.sharing.editorSecret)

    // 2. registerUserPublicKeyForChat signs SHA-256 proofs for chat vs editor modes
    const regCalls = []
    const regSpy = vi.spyOn(localFirst, 'callCloudFunction').mockImplementation(async (name, data) => {
      regCalls.push({ name, data })
      const payload = `${data.docId}:register_${data.mode}:${data.authProof}`
      const ok = await CryptoKeys.verifySignature(data.participantPublicKey, data.signature, payload)
      expect(ok).toBe(true)
      return { success: true, docId: data.docId, mode: data.mode }
    })
    try {
      await localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(
        'share_sep_1',
        job.sharing.password,
        { mode: 'chat' }
      )
      await localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(
        'share_sep_1',
        job.sharing.password,
        { mode: 'editor', editorSecret: job.sharing.editorSecret }
      )
      expect(regCalls).toHaveLength(2)
      expect(regCalls[0].name).toBe('registerSharedJobParticipant')
      expect(regCalls[0].data.mode).toBe('chat')
      expect(regCalls[1].data.mode).toBe('editor')
      expect(regCalls[0].data.authProof).not.toBe(regCalls[1].data.authProof)
    } finally {
      regSpy.mockRestore()
    }

    // 3. Offline chat outbox & dirty shared job flush on reconnect (zero plaintext in outbox!)
    const uploadedChats = []
    const uploadedJobs = []
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    const mockOfflineDb = {
      collection: (colName) => ({
        doc: (docId) => ({
          get: async () => ({ exists: false, data: () => null }),
          set: async (data) => {
            if (colName === 'shared_jobs') uploadedJobs.push({ docId, data })
          },
          collection: (sub) => ({
            doc: (subId) => ({
              set: async (data) => {
                if (colName === 'job_chats' && sub === 'messages') {
                  uploadedChats.push({ docId, msgId: subId, data })
                }
              }
            })
          })
        })
      })
    }
    localFirst.SyncTargets.Firestore.init = async () => {
      localFirst.SyncTargets.Firestore.db = mockOfflineDb
      return mockOfflineDb
    }

    const origOnLineDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'onLine')
    Object.defineProperty(navigator, 'onLine', { value: false, configurable: true })
    try {
      const chatRes = await localFirst.SyncTargets.Firestore.sendSharedHabitMessage(
        'share_sep_1',
        'Offline brake cable note',
        'Owner',
        job.sharing.password
      )
      expect(chatRes.queuedOffline).toBe(true)
      const outbox = localFirst.SyncTargets.Firestore.getOfflineChatOutbox()
      expect(outbox).toHaveLength(1)
      expect(outbox[0].ciphertext.startsWith('ENC:')).toBe(true)
      expect(JSON.stringify(outbox)).not.toContain('Offline brake cable note')

      const jobOfflineRes = await localFirst.SyncTargets.Firestore.uploadPerHabitBackup(job, true)
      expect(jobOfflineRes.queuedOffline).toBe(true)
      expect(localFirst.SyncTargets.Firestore.getDirtySharedJobIds()).toContain(job.id)

      // Back online -> flushOfflineQueues() delivers both queued chat and dirty shared job!
      Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
      const flushRes = await localFirst.flushOfflineQueues()
      expect(flushRes.chatFlushed).toBe(1)
      expect(flushRes.jobsFlushed).toBe(1)
      expect(localFirst.SyncTargets.Firestore.getOfflineChatOutbox()).toHaveLength(0)
      expect(localFirst.SyncTargets.Firestore.getDirtySharedJobIds()).toHaveLength(0)
      expect(uploadedChats).toHaveLength(1)
      expect(uploadedJobs).toHaveLength(1)
      expect(uploadedJobs[0].data.chatAuthHash).toBeTruthy()
      expect(uploadedJobs[0].data.editorAuthHash).toBeTruthy()
    } finally {
      if (origOnLineDesc) {
        Object.defineProperty(navigator, 'onLine', origOnLineDesc)
      } else {
        Object.defineProperty(navigator, 'onLine', { value: true, configurable: true })
      }
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }

    // 4. Persistent storage request + estimate helper
    const origStorageDesc = Object.getOwnPropertyDescriptor(Navigator.prototype, 'storage')
    const persistMock = vi.fn().mockResolvedValue(true)
    Object.defineProperty(navigator, 'storage', {
      value: {
        persisted: vi.fn().mockResolvedValue(false),
        persist: persistMock,
        estimate: vi.fn().mockResolvedValue({ usage: 2048, quota: 1024 * 1024 * 100 })
      },
      configurable: true
    })
    try {
      const st = await localFirst.requestPersistentStorage()
      expect(persistMock).toHaveBeenCalledTimes(1)
      expect(st.persisted).toBe(true)
      expect(st.usageBytes).toBe(2048)
    } finally {
      if (origStorageDesc) {
        Object.defineProperty(navigator, 'storage', origStorageDesc)
      } else {
        delete navigator.storage
      }
    }

    // 5. Configurable LAN sync maxBodyBytes (default 50 MB, rejects >limit cleanly with 413)
    const lanSrv = createLanSyncServer({ maxBodyBytes: 2048 })
    await new Promise((resolve) => lanSrv.server.listen(0, '127.0.0.1', resolve))
    try {
      const port = lanSrv.server.address().port
      const healthRes = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json())
      expect(healthRes.maxBodyBytes).toBe(2048)
      const tooBigRes = await fetch(`http://127.0.0.1:${port}/workshop_sync/TEST-CAP/jobs`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ciphertext: 'ENC:' + 'A'.repeat(4000) })
      })
      expect(tooBigRes.status).toBe(413)
    } finally {
      await new Promise((resolve) => lanSrv.server.close(resolve))
    }
  })

  it('generates an offline Recovery Code hash and tracks paired/revoked device keys locally', async () => {
    localStorage.removeItem('bikefix_sync_devices')
    localStorage.removeItem('bikefix_sync_recovery_code_hash')
    const recovery = await localFirst.SyncManager.generateRecoveryCode()

    expect(recovery.code).toMatch(/^\d{4}-\d{4}-\d{4}-\d{4}-\d{4}-\d{4}$/)
    expect(recovery.hash).toMatch(/^[a-f0-9]{64}$/)
    expect(localFirst.SyncManager.getRecoveryCodeHash()).toBe(recovery.hash)

    const kp = await CryptoKeys.getOrCreateUserKeyPair()
    await localFirst.SyncManager.registerCurrentDevice()
    expect(localFirst.SyncManager.getRegisteredDevices().some(
      (device) => device.publicKey === kp.publicKeyBase64
    )).toBe(true)

    localFirst.SyncManager.markDeviceRevoked(kp.publicKeyBase64)
    expect(localFirst.SyncManager.getRevokedDevicePublicKeys()).toContain(kp.publicKeyBase64)
  })

  it('revokes a device owner-signature and prevents revoked devices from sending old shared-job chats', async () => {
    const recovery = await localFirst.SyncManager.generateRecoveryCode()
    localFirst.SyncTargets.Firestore.setSyncCode('TEST-REVOKE-CHANNEL')
    const ownerKey = await CryptoKeys.getOrCreateUserKeyPair()
    const targetKey = await CryptoKeys.generateKeyPair()
    const targetPublicKey = await CryptoKeys.exportPublicKey(targetKey.publicKey)

    const fnSpy = vi.spyOn(localFirst, 'callCloudFunction').mockImplementation(
      async (name, data) => {
        expect(name).toBe('revokeWorkshopSyncDevice')
        expect(data.syncCode).toBeTruthy()
        expect(data.targetPublicKey).toBe(targetPublicKey)
        expect(data.recoveryKeyHash).toBe(recovery.hash)
        expect(data.ownerPublicKey).toBe(ownerKey.publicKeyBase64)
        const payload = SIGNING_CONTRACTS.revokeWorkshopSyncDevice(
          data.syncCode,
          data.targetPublicKey,
          data.recoveryKeyHash
        )
        expect(await CryptoKeys.verifySignature(data.ownerPublicKey, data.signature, payload)).toBe(true)
        return { success: true }
      }
    )

    await localFirst.SyncTargets.Firestore.revokeWorkshopDevice(
      targetPublicKey,
      recovery.code
    )
    fnSpy.mockRestore()

    const originalCheck = localFirst.SyncTargets.Firestore.isChatParticipantRevoked
    localFirst.SyncTargets.Firestore.isChatParticipantRevoked = vi
      .fn()
      .mockResolvedValue(true)
    await expect(
      localFirst.SyncTargets.Firestore.sendSharedHabitMessage(
        'shared-revoked-chat',
        'This must be blocked',
        'Revoked Device',
        'old-chat-secret'
      )
    ).rejects.toThrow(/revoked/i)
    localFirst.SyncTargets.Firestore.isChatParticipantRevoked = originalCheck

    const lanServer = createLanSyncServer()
    await new Promise((resolve) => lanServer.server.listen(0, '127.0.0.1', resolve))
    try {
      const port = lanServer.server.address().port
      const base = `http://127.0.0.1:${port}`
      const code = 'LAN-REVOKE-TEST'
      const ownerPayload = buildLanSyncSignaturePayload(code, 'ENC:owner', 123)
      const ownerSignature = await CryptoKeys.signPayload(ownerKey.privateKey, ownerPayload)
      const initRes = await fetch(`${base}/workshop_sync/${code}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ciphertext: 'ENC:owner',
          writerPublicKey: ownerKey.publicKeyBase64,
          signature: ownerSignature,
          updatedAt: 123,
          allowedPublicKeys: [ownerKey.publicKeyBase64, targetPublicKey],
          recoveryKeyHash: recovery.hash
        })
      })
      expect(initRes.status).toBe(200)

      // Verify CORS preflight allows POST for browser LAN revocation
      const corsRes = await fetch(`${base}/workshop_sync/${code}/revoke`, { method: 'OPTIONS' })
      expect(corsRes.status).toBe(204)
      expect(corsRes.headers.get('access-control-allow-methods')).toContain('POST')

      // Verify a non-owner paired device CANNOT revoke the owner via PUT
      const rogueRevokePayload = buildLanSyncSignaturePayload(code, 'ENC:mech_sneaky', 1235)
      const rogueRevokeSig = await CryptoKeys.signPayload(targetKey.privateKey, rogueRevokePayload)
      const mechPutRes = await fetch(`${base}/workshop_sync/${code}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ciphertext: 'ENC:mech_sneaky',
          writerPublicKey: targetPublicKey,
          signature: rogueRevokeSig,
          updatedAt: 1235,
          revokedPublicKeys: [ownerKey.publicKeyBase64]
        })
      })
      expect(mechPutRes.status).toBe(200)

      // Owner PUT without listing targetPublicKey must NOT wipe paired devices out of allowedPublicKeys
      const ownerPayload2 = buildLanSyncSignaturePayload(code, 'ENC:owner2', 1236)
      const ownerSig2 = await CryptoKeys.signPayload(ownerKey.privateKey, ownerPayload2)
      const ownerPut2Res = await fetch(`${base}/workshop_sync/${code}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ciphertext: 'ENC:owner2',
          writerPublicKey: ownerKey.publicKeyBase64,
          signature: ownerSig2,
          updatedAt: 1236
        })
      })
      expect(ownerPut2Res.status).toBe(200)
      const devicesBeforeRevoke = await fetch(`${base}/workshop_sync/${code}/devices`).then((r) => r.json())
      expect(devicesBeforeRevoke.allowedPublicKeys).toContain(targetPublicKey)
      expect(devicesBeforeRevoke.revokedPublicKeys).not.toContain(ownerKey.publicKeyBase64)

      const revokePayload = buildLanRevokePayload(code, targetPublicKey, recovery.hash)
      const revokeSignature = await CryptoKeys.signPayload(ownerKey.privateKey, revokePayload)
      const revokeRes = await fetch(`${base}/workshop_sync/${code}/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetPublicKey,
          recoveryKeyHash: recovery.hash,
          ownerPublicKey: ownerKey.publicKeyBase64,
          signature: revokeSignature
        })
      })
      expect(revokeRes.status).toBe(200)

      const targetPayload = buildLanSyncSignaturePayload(code, 'ENC:revoked', 124)
      const targetSignature = await CryptoKeys.signPayload(targetKey.privateKey, targetPayload)
      const blockedRes = await fetch(`${base}/workshop_sync/${code}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ciphertext: 'ENC:revoked',
          writerPublicKey: targetPublicKey,
          signature: targetSignature,
          updatedAt: 124
        })
      })
      expect(blockedRes.status).toBe(403)
    } finally {
      await new Promise((resolve) => lanServer.server.close(resolve))
    }

    // Recovery Code normalization accepts digits with or without dashes/spaces,
    // and rotateMasterPassphrase re-encrypts an existing Firestore channel cleanly!
    const rawDigits = recovery.code.replace(/\D/g, '')
    expect(localFirst.SyncManager.normalizeRecoveryCode(recovery.code)).toBe(rawDigits)
    expect(localFirst.SyncManager.normalizeRecoveryCode(rawDigits)).toBe(rawDigits)
    expect(await CryptoKeys.sha256Hex(rawDigits)).toBe(recovery.hash)

    const rotDocs = new Map()
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    const rotDb = {
      collection: (col) => ({
        doc: (id) => ({
          get: async () => ({
            exists: rotDocs.has(`${col}/${id}`),
            data: () => rotDocs.get(`${col}/${id}`)
          }),
          set: async (data, opts) => {
            const key = `${col}/${id}`
            rotDocs.set(key, opts?.merge ? { ...(rotDocs.get(key) || {}), ...data } : { ...data })
          },
          collection: () => ({
            doc: () => ({ set: async () => {} })
          })
        })
      })
    }
    localFirst.SyncTargets.Firestore.init = async () => {
      localFirst.SyncTargets.Firestore.db = rotDb
      return rotDb
    }
    try {
      localFirst.resetState()
      localFirst.setRole('shop', { displayName: 'Owner', shopName: 'Rotate Test Cycles' })
      localFirst.SyncTargets.Firestore.setSyncCode('ROT-CH-01')
      localFirst.SyncManager.settings.enabledTargets = ['firestore']
      localFirst.SyncManager.settings.passphrase = 'OldMasterPassphrase2026!'
      localFirst.SyncManager.saveSyncSettings()
      await localFirst.SyncManager.broadcastWrite(localFirst.getPayloadFromState(), {
        force: true,
        throwOnError: true
      })
      const beforeRot = rotDocs.get('workshop_sync/ROT-CH-01')
      expect(beforeRot.channelAuthHash).toBeTruthy()

      const rotRes = await localFirst.SyncManager.generateAndRotateMasterPassphrase()
      expect(rotRes.success).toBe(true)
      expect(rotRes.passphrase).not.toBe('OldMasterPassphrase2026!')
      const afterRot = rotDocs.get('workshop_sync/ROT-CH-01')
      expect(afterRot.channelAuthHash).not.toBe(beforeRot.channelAuthHash)
      expect(afterRot.ciphertext).not.toBe(beforeRot.ciphertext)
      const decryptedAfterRot = await E2EE.decrypt(afterRot.ciphertext, rotRes.passphrase)
      expect(decryptedAfterRot.profile.shopName).toBe('Rotate Test Cycles')
    } finally {
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('syncs customers privately inside the bikes bucket with tombstones & selective backup restore, and NEVER leaks customer PII into shop_public', async () => {
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Privacy Test Cycles',
      openingHours: 'Mon-Fri 9-6',
      geohash: 'gcpvj0du'
    })
    const cAlice = await localFirst.saveCustomer({
      id: 'cust_alice',
      name: 'Alice Secret',
      phone: '07700 900888',
      email: 'alice.secret@example.com',
      notes: 'VIP commuter'
    })
    const cBob = await localFirst.saveCustomer({
      id: 'cust_bob',
      name: 'Bob Removed',
      phone: '07700 900999'
    })

    // 1. Public shop bundle MUST NOT leak any customer PII
    const pubBundle = await localFirst.buildPublicShopShareBundle()
    const pubJson = JSON.stringify(pubBundle)
    expect(pubJson).not.toContain('Alice Secret')
    expect(pubJson).not.toContain('07700 900888')
    expect(pubJson).not.toContain('alice.secret@example.com')
    expect(pubJson).not.toContain('cust_alice')
    expect(pubBundle.customers).toBeUndefined()

    // 2. Sharded LAN/Cloud bikes bucket round-trips customers + tombstones
    const payloadA = localFirst.getPayloadFromState()
    const bucketsA = localFirst.splitPayloadIntoBuckets(payloadA)
    expect(bucketsA.bikes.customers.length).toBe(2)
    expect(bucketsA.jobs.customers).toBeUndefined()
    const assembledA = localFirst.assembleBucketsIntoPayload(bucketsA)
    expect(assembledA.customers.map((c) => c.id).sort()).toEqual(['cust_alice', 'cust_bob'])

    // Device B deletes Bob and updates Alice's notes -> tombstone wins on merge
    const payloadB = JSON.parse(JSON.stringify(assembledA))
    payloadB.customers = payloadB.customers
      .filter((c) => c.id !== cBob.id)
      .map((c) => (c.id === cAlice.id ? { ...c, notes: 'Updated on desk', updatedAt: Date.now() + 5000 } : c))
    payloadB.deletedCustomerIds = [cBob.id]
    payloadB.updatedAt = Date.now() + 5000

    const merged = localFirst.mergeStatePayloads(payloadA, payloadB)
    expect(merged.customers.map((c) => c.id)).toEqual(['cust_alice'])
    expect(merged.customers[0].notes).toBe('Updated on desk')
    expect(merged.deletedCustomerIds).toContain('cust_bob')

    // 3. Backup summary & selective import respects customers checkbox
    const summary = localFirst.summarizeBackupPayload(payloadA)
    expect(summary.customersCount).toBe(2)

    localFirst.resetState()
    localFirst.setRole('shop', { displayName: 'Fresh', shopName: 'Fresh Shop' })
    const resWithoutCustomers = localFirst.importBackupPayload(payloadA, {
      profile: false,
      parts: false,
      pages: false,
      bikes: false,
      customers: false,
      jobs: false,
      settings: false
    })
    expect(resWithoutCustomers.customersCount).toBe(0)
    expect(localFirst.getCustomers().length).toBe(0)

    const resWithCustomers = localFirst.importBackupPayload(payloadA, {
      profile: false,
      parts: false,
      pages: false,
      bikes: false,
      customers: true,
      jobs: false,
      settings: false
    })
    expect(resWithCustomers.customersCount).toBe(2)
    expect(localFirst.getCustomers().length).toBe(2)
  })

  it('syncs batch CSV customers, respects part/customer tombstones against updateLog replay, clears removed fields, and merges single LAN buckets safely', async () => {
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Thames Cycles',
      openingHours: 'Mon-Sat 9-6',
      geohash: 'gcpvj0du'
    })

    // 1. Synchronous customer CSV import creates distinct customer_upsert events for EVERY row (not dropped by 500ms dedup)
    const custCsv = [
      'First Name,Last Name,Email,Phone,Address 1,Town,Post Code',
      'Sam,Hill,sam@example.com,07700900111,10 High St,London,NW1 8QH',
      'Jo,Reed,jo@example.com,07700900222,22 Canal Rd,London,E2 9AA'
    ].join('\n')
    const custImport = localFirst.importCustomersFromCsv(custCsv)
    expect(custImport.importedCount).toBe(2)
    const custUpsertEvents = (localFirst.state.updateLog || []).filter(
      (e) => e.type === 'customer_upsert'
    )
    expect(custUpsertEvents.length).toBe(2)

    // 2. Booking/job saving with customer contact also records customer_upsert
    await localFirst.saveJob({
      id: 'job_auto_cust',
      name: 'Brompton C Line',
      customer: { name: 'Max Rider', phone: '07700900333', email: 'max@example.com' },
      services: []
    })
    const maxCust = localFirst.findMatchingCustomer({ phone: '07700900333' })
    expect(maxCust).not.toBeNull()
    expect(
      (localFirst.state.updateLog || []).some(
        (e) => e.type === 'customer_upsert' && e.customerId === maxCust.id
      )
    ).toBe(true)

    // 3. Clearing optional fields (customer postcode, part weight) stays cleared on merge,
    //    and deletePart tombstone prevents stale remote part_upsert in updateLog from resurrecting the part
    const savedPart = await localFirst.savePart({
      id: 'part_sync_tomb',
      title: 'KMC X11 Chain',
      itemPrice: 28,
      labourPrice: 12,
      weight: 5
    })
    expect(savedPart.weight).toBe(5)

    const beforeDeletePayload = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))
    localFirst.deletePart('part_sync_tomb')
    // Clear Sam's postcode and ensure later updatedAt
    const sam = localFirst.findMatchingCustomer({ email: 'sam@example.com' })
    await localFirst.saveCustomer({
      ...sam,
      postcode: ''
    })
    await localFirst.saveCustomer({
      ...localFirst.findMatchingCustomer({ email: 'jo@example.com' })
    })
    const samUpdated = localFirst.findMatchingCustomer({ email: 'sam@example.com' })
    samUpdated.updatedAt = (beforeDeletePayload.updatedAt || Date.now()) + 10000
    const localAfterEdits = localFirst.getPayloadFromState()

    // Simulate remote side still holding stale Sam with old postcode + stale part_upsert in updateLog
    const remoteSam = beforeDeletePayload.customers.find((c) => c.id === sam.id)
    remoteSam.updatedAt = samUpdated.updatedAt - 5000
    beforeDeletePayload.updateLog = [
      ...(beforeDeletePayload.updateLog || []),
      {
        id: 'evt_stale_part',
        type: 'part_upsert',
        partId: 'part_sync_tomb',
        partData: { ...savedPart, updatedAt: Date.now() + 20000 },
        timestamp: Date.now() + 20000
      }
    ]
    const merged = localFirst.mergeStatePayloads(localAfterEdits, beforeDeletePayload)
    expect(merged.parts.some((p) => p.id === 'part_sync_tomb')).toBe(false)
    expect(merged.deletedPartIds).toContain('part_sync_tomb')
    const mergedSam = merged.customers.find((c) => c.id === sam.id)
    expect(mergedSam.postcode).toBeUndefined()

    // Re-saving a part with a previously deleted ID removes it from deletedPartIds
    await localFirst.savePart({ id: 'part_sync_tomb', title: 'KMC X11 Waxed', itemPrice: 34 })
    expect(localFirst.state.deletedPartIds).not.toContain('part_sync_tomb')

    // 4. Single-bucket LAN SSE merge for parts preserves existing local jobs & settings
    localFirst.SyncManager.settings.passphrase = 'lan-bucket-secret-2026'
    const senderState = {
      ...localFirst.getPayloadFromState(),
      parts: [
        {
          id: 'part_lan_only',
          shopId: localFirst.getActiveShopId(),
          title: 'LAN Synced Rotor',
          itemPrice: 30,
          labourPrice: 15,
          updatedAt: Date.now() + 5000
        }
      ],
      deletedPartIds: []
    }
    const partsBucket = localFirst.splitPayloadIntoBuckets(senderState).parts
    const encPartsBucket = await E2EE.encrypt(partsBucket, 'lan-bucket-secret-2026')
    const applied = await localFirst.SyncTargets.LocalLAN._applyIncomingCiphertext(
      encPartsBucket,
      'other_device_writer',
      'parts'
    )
    expect(applied).toBe(true)
    expect(localFirst.state.parts.some((p) => p.id === 'part_lan_only')).toBe(true)
    expect(localFirst.state.jobs.some((j) => j.id === 'job_auto_cust')).toBe(true)
    expect(localFirst.getCustomers().length).toBeGreaterThanOrEqual(3)
  })

  it('skips redundant cloud write-backs when only device-local role/displayName differ and merges unseen peer edits before uploadBackup overwrites', async () => {
    const pass = 'shared-hash-no-clobber-pass-2026'
    const syncCode = 'SHARED-RACE-01'
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Camden Sync Shop',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveJob({
      id: 'job_shared_race',
      name: 'Brompton C Line',
      status: 'ToDo',
      services: []
    })
    const ownerPayload = localFirst.getPayloadFromState()
    const recepPayload = {
      ...JSON.parse(JSON.stringify(ownerPayload)),
      role: 'receptionist',
      profile: {
        ...ownerPayload.profile,
        displayName: 'Clara Desk'
      }
    }

    // 1. computeSharedDataHash ignores device-local role & profile.displayName
    expect(localFirst.computeDataHash(ownerPayload)).not.toBe(
      localFirst.computeDataHash(recepPayload)
    )
    expect(localFirst.computeSharedDataHash(ownerPayload)).toBe(
      localFirst.computeSharedDataHash(recepPayload)
    )

    // 2. pullAndMergeAll does NOT broadcast a write-back when remote matches on all shared data
    const encRecep = await E2EE.encrypt(recepPayload, pass)
    localFirst.SyncManager.settings.passphrase = pass
    localFirst.SyncManager.settings.enabledTargets = ['firestore']
    localFirst.SyncTargets.Firestore.setSyncCode(syncCode)
    const downloadSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'downloadBackup')
      .mockResolvedValue(encRecep)
    const broadcastSpy = vi
      .spyOn(localFirst.SyncManager, 'broadcastWrite')
      .mockResolvedValue([])
    try {
      const pullRes = await localFirst.SyncManager.pullAndMergeAll({ detectConflicts: false })
      expect(pullRes.merged).toBe(true)
      expect(broadcastSpy).not.toHaveBeenCalled()
    } finally {
      downloadSpy.mockRestore()
      broadcastSpy.mockRestore()
    }

    // 3. uploadBackup merges unseen peer edits (different writerPublicKey) instead of clobbering them
    const peerPayload = JSON.parse(JSON.stringify(recepPayload))
    peerPayload.customers = [
      ...(peerPayload.customers || []),
      {
        id: 'cust_peer_concurrent',
        name: 'Tara Wheel',
        phone: '07700 900777',
        updatedAt: Date.now() + 1000
      }
    ]
    const encPeer = await E2EE.encrypt(peerPayload, pass)
    const peerHash = localFirst.computeDataHash(peerPayload)

    // Local owner concurrently adds a part to the job without having received peer's new customer yet
    const job = localFirst.state.jobs.find((j) => j.id === 'job_shared_race')
    job.services = [
      { id: 'svc_gp5000', title: 'Continental GP5000', itemPrice: 52, labourPrice: 10, price: 62, num: 1 }
    ]
    job.updatedAt = Date.now() + 2000
    localFirst.saveState(true)
    const localEnc = await E2EE.encrypt(localFirst.getPayloadFromState(), pass)

    let uploadedDoc = null
    const ownerKp = await CryptoKeys.getOrCreateUserKeyPair()
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => {}
    localFirst.SyncTargets.Firestore.db = {
      collection: () => ({
        doc: () => ({
          get: async () => ({
            exists: true,
            data: () => ({
              ciphertext: encPeer,
              hashOfdata: peerHash,
              ownerPublicKey: ownerKp.publicKeyBase64,
              writerPublicKey: 'peer_different_device_pubkey_123',
              allowedPublicKeys: [ownerKp.publicKeyBase64, 'peer_different_device_pubkey_123']
            })
          }),
          set: async (docData) => {
            uploadedDoc = docData
          }
        })
      })
    }
    try {
      await localFirst.SyncTargets.Firestore.uploadBackup(localEnc)
      expect(uploadedDoc).not.toBeNull()
      const uploadedDecoded = await E2EE.decrypt(uploadedDoc.ciphertext, pass)
      expect(uploadedDecoded.customers.some((c) => c.name === 'Tara Wheel')).toBe(true)
      const uploadedJob = uploadedDecoded.jobs.find((j) => j.id === 'job_shared_race')
      expect(uploadedJob.services.some((s) => s.title === 'Continental GP5000')).toBe(true)
      expect(localFirst.state.customers.some((c) => c.name === 'Tara Wheel')).toBe(true)
    } finally {
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('prevents removed job services from resurrecting, handles clock skew monotonically, and hardens Firestore & LAN concurrent job sync', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alice Owner',
      shopName: 'Camden Sync Shop',
      openingHours: 'Mon-Sat 09:00-18:00'
    })

    // 1. Removing a service from a job records deletedServiceIds and prevents zombie resurrection on merge/updateLog replay
    await localFirst.saveJob({
      id: 'job_svc_tomb',
      name: 'Trek FX 3',
      status: 'Booked',
      services: [
        { id: 'svc_keep_1', type: 'part', title: 'Inner Tube', itemPrice: 8, labourPrice: 12, price: 20, num: 1 },
        { id: 'svc_drop_2', type: 'part', title: 'Old Saddle', itemPrice: 30, labourPrice: 10, price: 40, num: 1 }
      ]
    })
    const staleDeviceBPayload = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))
    staleDeviceBPayload.jobs[0].services.push({
      id: 'svc_peer_new_3',
      type: 'labour',
      title: 'Gear Tune',
      itemPrice: 0,
      labourPrice: 25,
      price: 25,
      num: 1
    })
    staleDeviceBPayload.updateLog = [
      {
        id: 'evt_stale_peer_job',
        type: 'habit_upsert',
        habitId: 'job_svc_tomb',
        habitData: JSON.parse(JSON.stringify(staleDeviceBPayload.jobs[0])),
        timestamp: Date.now() + 5000
      }
    ]

    const localJob = localFirst.state.jobs.find((j) => j.id === 'job_svc_tomb')
    localJob.services = localJob.services.filter((s) => s.id !== 'svc_drop_2')
    await localFirst.saveJob(localJob)
    expect(localFirst.state.jobs[0].deletedServiceIds).toContain('svc_drop_2')

    const mergedAfterRemoval = localFirst.mergeStatePayloads(
      localFirst.getPayloadFromState(),
      staleDeviceBPayload
    )
    const mergedSvcJob = mergedAfterRemoval.jobs.find((j) => j.id === 'job_svc_tomb')
    expect(mergedSvcJob.services.some((s) => s.id === 'svc_drop_2')).toBe(false)
    expect(mergedSvcJob.services.some((s) => s.id === 'svc_keep_1')).toBe(true)
    expect(mergedSvcJob.services.some((s) => s.id === 'svc_peer_new_3')).toBe(true)

    // 2. Clock skew + repeated job saves: monotonic updatedAt, coalesced habit_upsert, and consistent status/logs
    const aheadUpdatedAt = Date.now() + 600000
    await localFirst.saveJob({
      id: 'job_clock_skew',
      name: 'Canyon Grail',
      status: 'Booked',
      services: []
    })
    const skewJob = localFirst.state.jobs.find((j) => j.id === 'job_clock_skew')
    skewJob.updatedAt = aheadUpdatedAt
    skewJob.logs = { '2026-12-09': { count: 2, note: 'Initial check' } }
    localFirst.saveState(true)

    await localFirst.updateJobStatus('job_clock_skew', 'ToDo', 'Starting strip')
    const afterSkewEdit = localFirst.state.jobs.find((j) => j.id === 'job_clock_skew')
    expect(afterSkewEdit.updatedAt).toBeGreaterThan(aheadUpdatedAt)
    expect(getStatus(afterSkewEdit)).toBe('ToDo')
    expect(
      (localFirst.state.updateLog || []).filter(
        (e) => e.type === 'habit_upsert' && e.habitId === 'job_clock_skew'
      ).length
    ).toBe(1)

    // 3. Re-saving a deleted job ID clears deletedJobIds so it isn't dropped on reload/merge
    localFirst.deleteJob('job_clock_skew')
    expect(localFirst.state.deletedJobIds).toContain('job_clock_skew')
    await localFirst.saveJob({ id: 'job_clock_skew', name: 'Canyon Grail Reopened', status: 'ToDo', services: [] })
    expect(localFirst.state.deletedJobIds).not.toContain('job_clock_skew')
    expect(localFirst.state.jobs.some((j) => j.id === 'job_clock_skew')).toBe(true)

    // 4. broadcastWrite does not block localLan with Firestore remoteHashHistory, and broadcastWriteDebounced uses fresh post-merge state
    const pass = 'Sync-MultiTarget-2026!'
    localFirst.SyncManager.settings.passphrase = pass
    localFirst.SyncManager.settings.enabledTargets = ['localLan']
    localFirst.SyncTargets.Firestore.setSyncCode('MULTI-JOB-01')
    const currentHash = localFirst.computeDataHash(localFirst.getPayloadFromState())
    localFirst.state.remoteHashHistory = [currentHash]
    const lanUploadSpy = vi
      .spyOn(localFirst.SyncTargets.LocalLAN, 'uploadShardedBuckets')
      .mockResolvedValue([])
    try {
      await localFirst.SyncManager.broadcastWrite()
      expect(lanUploadSpy).toHaveBeenCalledTimes(1)
    } finally {
      lanUploadSpy.mockRestore()
    }

    vi.useFakeTimers()
    const capturedBroadcastPayloads = []
    const bwSpy = vi
      .spyOn(localFirst.SyncManager, 'broadcastWrite')
      .mockImplementation(async (p) => {
        capturedBroadcastPayloads.push(p)
        return []
      })
    try {
      localFirst.SyncManager.broadcastWriteDebounced(null, 300)
      await localFirst.saveJob({
        id: 'job_fresh_after_debounce',
        name: 'Fresh Debounce Bike',
        status: 'Booked',
        services: []
      })
      await vi.advanceTimersByTimeAsync(350)
      expect(capturedBroadcastPayloads.length).toBeGreaterThanOrEqual(1)
      const latestSent = capturedBroadcastPayloads[capturedBroadcastPayloads.length - 1]
      expect(latestSent.jobs.some((j) => j.id === 'job_fresh_after_debounce')).toBe(true)
    } finally {
      bwSpy.mockRestore()
      vi.useRealTimers()
    }

    // 5. Same writerPublicKey unseen remote doc is still merged before uploadBackup overwrites,
    //    and concurrent uploadBackup calls serialize cleanly in order
    localFirst.SyncManager.settings.enabledTargets = ['firestore']
    const ownerKp = await CryptoKeys.getOrCreateUserKeyPair()
    const unseenRemotePayload = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))
    unseenRemotePayload.jobs.push({
      id: 'job_from_other_tab',
      name: 'Other Tab Same Key Bike',
      status: 'Ready',
      Ready: (Date.now() + 9000).toString(36),
      services: [],
      updatedAt: Date.now() + 9000
    })
    const encUnseenRemote = await E2EE.encrypt(unseenRemotePayload, pass)
    const unseenRemoteHash = localFirst.computeDataHash(unseenRemotePayload)
    const uploadedDocs = []
    let remoteStateDoc = {
      ciphertext: encUnseenRemote,
      hashOfdata: unseenRemoteHash,
      ownerPublicKey: ownerKp.publicKeyBase64,
      writerPublicKey: ownerKp.publicKeyBase64,
      allowedPublicKeys: [ownerKp.publicKeyBase64]
    }
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => {}
    localFirst.SyncTargets.Firestore.db = {
      collection: () => ({
        doc: () => ({
          get: async () => ({
            exists: true,
            data: () => remoteStateDoc
          }),
          set: async (docData) => {
            await new Promise((r) => setTimeout(r, 20))
            uploadedDocs.push(docData)
            remoteStateDoc = { ...remoteStateDoc, ...docData }
          }
        })
      })
    }
    try {
      const localEnc1 = await E2EE.encrypt(localFirst.getPayloadFromState(), pass)
      const p1 = localFirst.SyncTargets.Firestore.uploadBackup(localEnc1)
      await localFirst.saveJob({
        id: 'job_queued_second',
        name: 'Queued Concurrent Job',
        status: 'ToDo',
        services: []
      })
      const localEnc2 = await E2EE.encrypt(localFirst.getPayloadFromState(), pass)
      const p2 = localFirst.SyncTargets.Firestore.uploadBackup(localEnc2)
      await Promise.all([p1, p2])
      expect(uploadedDocs.length).toBeGreaterThanOrEqual(1)
      const finalDecoded = await E2EE.decrypt(
        uploadedDocs[uploadedDocs.length - 1].ciphertext,
        pass
      )
      expect(finalDecoded.jobs.some((j) => j.id === 'job_from_other_tab')).toBe(true)
      expect(finalDecoded.jobs.some((j) => j.id === 'job_queued_second')).toBe(true)
    } finally {
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }

    // 6. LocalLAN _applyIncomingCiphertext serializes concurrent bucket bursts & pushes unshared merged jobs back
    localFirst.SyncManager.settings.enabledTargets = ['localLan']
    localFirst.SyncManager.markSyncedNow(localFirst.getPayloadFromState())
    await localFirst.saveJob({
      id: 'job_offline_local_lan',
      name: 'Offline Local LAN Bike',
      status: 'Booked',
      services: []
    })
    const remoteLanPartsPayload = {
      ...localFirst.getPayloadFromState(),
      parts: [
        ...(localFirst.getPayloadFromState().parts || []),
        { id: 'part_burst_1', shopId: localFirst.getActiveShopId(), title: 'Burst Part', itemPrice: 12, updatedAt: Date.now() + 3000 }
      ]
    }
    const remoteLanJobsPayload = {
      ...localFirst.getPayloadFromState(),
      jobs: [
        {
          id: 'job_burst_remote',
          name: 'Remote LAN Burst Job',
          status: 'ToDo',
          services: [],
          updatedAt: Date.now() + 4000
        }
      ]
    }
    const encBurstParts = await E2EE.encrypt(
      localFirst.splitPayloadIntoBuckets(remoteLanPartsPayload).parts,
      pass
    )
    const encBurstJobs = await E2EE.encrypt(
      localFirst.splitPayloadIntoBuckets(remoteLanJobsPayload).jobs,
      pass
    )
    const writeBackSpy = vi
      .spyOn(localFirst.SyncManager, 'broadcastWriteDebounced')
      .mockResolvedValue([])
    try {
      const [r1, r2] = await Promise.all([
        localFirst.SyncTargets.LocalLAN._applyIncomingCiphertext(encBurstParts, 'peer_lan_dev', 'parts'),
        localFirst.SyncTargets.LocalLAN._applyIncomingCiphertext(encBurstJobs, 'peer_lan_dev', 'jobs')
      ])
      expect(r1).toBe(true)
      expect(r2).toBe(true)
      expect(localFirst.state.parts.some((p) => p.id === 'part_burst_1')).toBe(true)
      expect(localFirst.state.jobs.some((j) => j.id === 'job_burst_remote')).toBe(true)
      expect(localFirst.state.jobs.some((j) => j.id === 'job_offline_local_lan')).toBe(true)
      expect(writeBackSpy).toHaveBeenCalled()
    } finally {
      writeBackSpy.mockRestore()
    }
  })

  it('prevents multi-device write-back ping-pong across roleNames/ordering differences and never regresses newer records to stale snapshots', async () => {
    localFirst.setRole('shop', {
      displayName: 'Race Owner',
      shopName: 'Convergence Cycles',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    localFirst.setInstantBooking(true, { autoAcceptExisting: false, republish: false })
    const p1 = await localFirst.savePart({
      id: 'race_part_a',
      title: 'Part A',
      itemPrice: 10,
      labourPrice: 2
    })
    const p2 = await localFirst.savePart({
      id: 'race_part_b',
      title: 'Part B',
      itemPrice: 20,
      labourPrice: 5
    })
    // Monotonic savePart updatedAt even when caller supplies a future timestamp
    const futureTs = Date.now() + 60000
    const p1Updated = await localFirst.savePart({
      ...p1,
      title: 'Part A v2',
      updatedAt: futureTs
    })
    expect(p1Updated.updatedAt).toBeGreaterThan(futureTs)

    // Round-trip through applyPayloadToState preserves instantBooking profile fields
    const beforeApply = localFirst.getPayloadFromState()
    localFirst.applyPayloadToState(beforeApply)
    const afterApply = localFirst.getPayloadFromState()
    expect(afterApply.profile.instantBookingEnabled).toBe(true)
    expect(afterApply.profile.instantBookingSince).toBe(beforeApply.profile.instantBookingSince)
    expect(afterApply.profile.instantBookingUpdatedAt).toBe(
      beforeApply.profile.instantBookingUpdatedAt
    )
    expect(localFirst.computeDataHash(afterApply)).toBe(localFirst.computeDataHash(beforeApply))

    // Two receptionists with different local roleNames, staffNames ordering, parts ordering,
    // updateLog contents, and missing default instantBooking keys produce identical computeSharedDataHash
    const basePayload = localFirst.getPayloadFromState()
    const recep1 = JSON.parse(JSON.stringify(basePayload))
    recep1.role = 'receptionist'
    recep1.profile.displayName = 'Race Staff 1'
    recep1.profile.roleNames = { shop: 'Race Owner', receptionist: 'Race Staff 1' }
    recep1.profile.staffNames = { mechanic: ['Race Staff 2'], receptionist: ['Race Staff 1', 'Race Staff 3'] }
    recep1.parts = [p1Updated, p2]
    recep1.updateLog = [{ id: 'evt_only_on_1', timestamp: Date.now(), type: 'part_upsert', partId: 'race_part_a' }]

    const recep3 = JSON.parse(JSON.stringify(basePayload))
    recep3.role = 'receptionist'
    recep3.profile.displayName = 'Race Staff 3'
    recep3.profile.roleNames = { shop: 'Race Owner', receptionist: 'Race Staff 3' }
    recep3.profile.staffNames = { mechanic: ['Race Staff 2'], receptionist: ['Race Staff 3', 'Race Staff 1'] }
    recep3.parts = [p2, p1Updated]
    recep3.updateLog = []

    expect(localFirst.computeSharedDataHash(recep1)).toBe(localFirst.computeSharedDataHash(recep3))

    const mergedOn1 = localFirst.mergeStatePayloads(recep1, recep3, {
      conflictStrategy: 'local',
      lastSyncedAt: Date.now(),
      localDirty: false
    })
    expect(mergedOn1.profile.roleNames.receptionist).toBe('Race Staff 1')
    expect(localFirst.computeSharedDataHash(mergedOn1)).toBe(
      localFirst.computeSharedDataHash(recep3)
    )

    // Clean device (!localDirty) must NEVER revert a newer record (v4) to an older out-of-order snapshot (v3)
    const cleanV4 = JSON.parse(JSON.stringify(basePayload))
    cleanV4.updatedAt = 20000
    cleanV4.parts = [{ ...p1Updated, title: 'Shared Race Part v4', updatedAt: 20000 }]

    const staleV3 = JSON.parse(JSON.stringify(basePayload))
    staleV3.updatedAt = 19000
    staleV3.parts = [{ ...p1Updated, title: 'Shared Race Part v3', updatedAt: 19000 }]

    const mergedAfterStale = localFirst.mergeStatePayloads(cleanV4, staleV3, {
      conflictStrategy: 'local',
      lastSyncedAt: 20000,
      localDirty: false
    })
    expect(mergedAfterStale.parts.find((p) => p.id === 'race_part_a').title).toBe(
      'Shared Race Part v4'
    )

    // Device with unrelated localDirty change (!localChanged && !remoteChanged on this part)
    // still adopts newer remote v4 over older local v3
    const dirtyUnrelatedV3 = JSON.parse(JSON.stringify(staleV3))
    dirtyUnrelatedV3.updatedAt = 25000
    const mergedWhenUnrelatedDirty = localFirst.mergeStatePayloads(dirtyUnrelatedV3, cleanV4, {
      conflictStrategy: 'local',
      lastSyncedAt: 22000,
      localDirty: true
    })
    expect(mergedWhenUnrelatedDirty.parts.find((p) => p.id === 'race_part_a').title).toBe(
      'Shared Race Part v4'
    )

    // Receiving a stale/subset remote snapshot when local state hasn't changed since last upload
    // must invalidate lastSyncedHashKey so the repair write-back is NOT skipped as a duplicate!
    const repairPass = 'repair-writeback-pass-2026'
    const repairCode = 'REPAIR-01'
    localFirst.SyncManager.settings.passphrase = repairPass
    localFirst.SyncManager.settings.enabledTargets = ['firestore']
    localFirst.SyncTargets.Firestore.setSyncCode(repairCode)
    const fullLocalPayload = localFirst.getPayloadFromState()
    const fullLocalHash = localFirst.computeDataHash(fullLocalPayload)
    localFirst.SyncTargets.Firestore.lastSyncedHashKey = `${repairCode}:${fullLocalHash}`

    // Simulate a racing peer overwriting Firestore with a subset missing race_part_b
    const subsetPeerPayload = JSON.parse(JSON.stringify(fullLocalPayload))
    subsetPeerPayload.parts = subsetPeerPayload.parts.filter((p) => p.id !== 'race_part_b')
    const subsetCipher = await E2EE.encrypt(subsetPeerPayload, repairPass)
    const subsetHash = localFirst.computeDataHash(subsetPeerPayload)

    let snapshotCallback = null
    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => {}
    localFirst.SyncTargets.Firestore.db = {
      collection: () => ({
        doc: () => ({
          onSnapshot: (cb) => {
            snapshotCallback = cb
            return () => {}
          }
        })
      })
    }
    const debouncedSpy = vi
      .spyOn(localFirst.SyncManager, 'broadcastWriteDebounced')
      .mockResolvedValue([])
    try {
      await localFirst.SyncTargets.Firestore.startLiveSync()
      expect(typeof snapshotCallback).toBe('function')
      snapshotCallback({
        exists: true,
        metadata: { hasPendingWrites: false },
        data: () => ({
          ciphertext: subsetCipher,
          hashOfdata: subsetHash
        })
      })
      await localFirst.SyncTargets.Firestore._incomingChain
      expect(debouncedSpy).toHaveBeenCalled()
      expect(localFirst.SyncTargets.Firestore.lastSyncedHashKey).toBeNull()
    } finally {
      debouncedSpy.mockRestore()
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })
})
