// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, { getStatus } from '../localFirst.js'
import { CryptoKeys, E2EE } from '../crypto.js'
import { STORAGE_KEYS, LEGACY_STORAGE_KEYS, migrateLegacyStorageKeys } from '../core/constants.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderSyncView } from '../views/SyncView.js'

describe('Sync, Encryption, LAN & Conflict Resolution — crypto, keys & invites', () => {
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

})
