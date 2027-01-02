// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { CryptoKeys, E2EE } from '../crypto.js'
import { parseBackupFile } from '../core/backupCodec.js'
import { STORAGE_KEYS, SIGNING_CONTRACTS } from '../core/constants.js'
import { renderSyncView } from '../views/SyncView.js'
import {
  renderSyncPageHtml,
  formatUniqueDeviceKey,
  collectChatDeviceNames
} from '../views/sync/syncPageHtml.js'
import { createLanSyncServer, buildLanSyncSignaturePayload, buildLanRevokePayload } from '../../scripts/lan-sync-server.js'

describe('Sync, Encryption, LAN & Conflict Resolution — encrypted backup, chunking & revocation', () => {
  beforeEach(() => {
    resetTestEnv()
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
      const { payload: plainObj, stats: plainStats } = await parseBackupFile(plainJsonText)
      expect(plainStats.format).toBe('bikefix-jsonl-v1')
      expect(plainStats.encrypted).toBe(false)
      expect(plainStats.rsPresent).toBe(true)
      expect(plainObj.shopOwnerKeypair).toBeUndefined()
      expect(plainJsonText).not.toContain('shopOwnerKeypair')

      // Encrypted backup export MUST include shopOwnerKeypair inside ENC: ciphertext lines!
      lastDownloadedBlob = null
      const backupPass = 'OwnerKeyBackupPass2026!'
      syncEl.querySelector('#backup-passphrase').value = backupPass
      syncEl.querySelector('#btn-export-backup').click()
      await vi.waitFor(() => expect(lastDownloadedBlob).not.toBeNull())
      const encBackupText = await readBlobAsText(lastDownloadedBlob)
      expect(encBackupText).toContain('\nENC:')
      expect(encBackupText).not.toContain('shopOwnerKeypair')
      expect(encBackupText).not.toContain('Camden Cycles')
      const { payload: decryptedBackup, stats: encStats } = await parseBackupFile(
        encBackupText,
        backupPass
      )
      expect(encStats.format).toBe('bikefix-jsonl-v1')
      expect(encStats.encrypted).toBe(true)
      expect(encStats.rsPresent).toBe(true)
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
        await localFirst.savePart({ id: 'p_dave_tube', title: '700c Inner Tube', itemPrice: 6 })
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
        // Secondary Workshop device keeps its own keypair unless unlocked with the 24-digit Recovery Code; Riders never see the unlock card
        expect(localFirst.SyncManager.hasRecoverableOwnerSigningKey()).toBe(true)
        localFirst.setRole('customer', { displayName: 'Dave Rider' })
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
      expect(healthRes.service).toBe('bikefix-lan-sync')
      expect(healthRes.port).toBe(port)
      expect(Array.isArray(healthRes.addresses)).toBe(true)
      expect(
        healthRes.addresses.every((address) => /^\d{1,3}(\.\d{1,3}){3}$/.test(address))
      ).toBe(true)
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

  it('labels Connected Devices with chat sender names and starts displayed keys at their unique portion', () => {
    const spkiPrefix = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE'
    const ownerKey = `${spkiPrefix}AlphaOwnerKey1234567890abcdefghijklmnopABCDEFGHIJKLMNOPQRSTUVWXyz12345678901234567890==`
    const mechKey = `${spkiPrefix}BetaMechanicKey9876543210zyxwvutsrqponmZYXWVUTSRQPONMLKJIHGFEDcba09876543210987654321==`
    const silentKey = `${spkiPrefix}GammaSilentKey1111222233334444555566667777888899990000AAAABBBBCCCCDDDDEEEEFFFFGGGGHHHH==`

    // Single P-256 key still strips the shared SPKI DER prefix
    expect(formatUniqueDeviceKey(ownerKey, [ownerKey])).toBe('...AlphaOwnerKe...567890==')
    // Multiple keys with identical prefix start right where they diverge
    expect(formatUniqueDeviceKey(mechKey, [ownerKey, mechKey, silentKey])).toBe('...BetaMechanic...654321==')
    // Keys with an even longer shared prefix extend past where they diverge
    const sharedLongA = `${spkiPrefix}SAME1234567890123456AAAAtrailing000011112222333344445555666677778888==`
    const sharedLongB = `${spkiPrefix}SAME1234567890123456BBBBtrailing000011112222333344445555666677779999==`
    const sharedLongC = `${spkiPrefix}DIFF9999999999999999CCCCtrailing000011112222333344445555666677770000==`
    expect(formatUniqueDeviceKey(sharedLongA, [sharedLongA, sharedLongB, sharedLongC])).toContain('AAAA')
    expect(formatUniqueDeviceKey(sharedLongB, [sharedLongA, sharedLongB, sharedLongC])).toContain('BBBB')
    expect(formatUniqueDeviceKey(sharedLongC, [sharedLongA, sharedLongB, sharedLongC])).toMatch(/^\.\.\.DIFF/)

    localFirst.resetState()
    localFirst.state.jobs = [
      {
        id: 'job_chat_names',
        chat: {
          m1: { senderPublicKey: mechKey, senderName: 'Sam Old', timestamp: 100 },
          m2: { senderPublicKey: mechKey, senderName: 'Sam Wrench', timestamp: 200 },
          m3: { senderPublicKey: mechKey, senderName: 'Participant', timestamp: 300 },
          m4: { senderPublicKey: ownerKey, senderName: 'Alice Owner', timestamp: 250 },
          m5: { senderPublicKey: silentKey, senderName: 'Workshop', timestamp: 150 }
        }
      }
    ]
    localFirst.state.directChats = [
      {
        id: 'dc_chat_names',
        chat: {
          d1: { writerPublicKey: mechKey, senderName: 'Sam Latest', timestamp: 400 }
        }
      }
    ]

    const namesMap = collectChatDeviceNames(localFirst.state)
    expect(namesMap.get(ownerKey)).toBe('Alice Owner')
    expect(namesMap.get(mechKey)).toBe('Sam Latest')
    expect(namesMap.has(silentKey)).toBe(false)

    const html = renderSyncPageHtml({
      cachedIdbPublicShops: [],
      conflictStrategy: 'local',
      deviceStatus: {
        ownerPublicKey: ownerKey,
        allowedPublicKeys: [ownerKey, mechKey, silentKey],
        revokedPublicKeys: [],
        hasRecoveryCode: false
      },
      displayedPassphrase: '',
      displayedSyncCode: 'TEST-CH',
      feedbackMsg: '',
      feedbackType: 'info',
      firestoreEnabled: true,
      hasPassphrase: false,
      isShareMode: false,
      lanDiscoveryStatus: '',
      lanEnabled: false,
      lanUrl: '',
      oneTimeRecoveryCode: '',
      pairedSummary: null,
      pairingInProgress: false,
      pairingUrl: '',
      pendingImportBackup: null,
      pendingRevokeTarget: { publicKey: mechKey, label: 'Sam Latest' },
      publicKeyStr: ownerKey,
      qrSvgHtml: '',
      revokeInProgress: false,
      showMasterPassphrase: false,
      storageStatus: null,
      syncCode: 'TEST-CH'
    })

    const container = document.createElement('div')
    container.innerHTML = html

    const ownerRow = container.querySelector(`[data-testid="sync-device-${ownerKey}"]`)
    const mechRow = container.querySelector(`[data-testid="sync-device-${mechKey}"]`)
    const silentRow = container.querySelector(`[data-testid="sync-device-${silentKey}"]`)

    expect(ownerRow?.textContent).toContain('Alice Owner')
    expect(ownerRow?.textContent).toContain('Channel Owner')
    expect(ownerRow?.textContent).toContain('...AlphaOwnerKe...567890==')
    expect(ownerRow?.textContent).not.toContain('MFkwEwYHKoZI')

    expect(mechRow?.textContent).toContain('Sam Latest')
    expect(mechRow?.textContent).toContain('...BetaMechanic...654321==')
    expect(mechRow?.querySelector('[data-action="revoke-sync-device"]')?.getAttribute('data-device-label')).toBe('Sam Latest')

    expect(silentRow?.textContent).toContain('Paired Device')
    expect(silentRow?.textContent).toContain('...GammaSilentK...GGHHHH==')

    const revokeForm = container.querySelector('[data-testid="inline-revoke-device-form"]')
    expect(revokeForm?.textContent).toContain('...BetaMechanic...654321==')
    expect(revokeForm?.textContent).not.toContain('MFkwEwYHKoZI')
  })

  it('coalesces syncAllSharedHabits without dirty-marking unmodified shared jobs', async () => {
    localFirst.setRole('shop', { displayName: 'Alice Owner', shopName: 'Coalesce Cycles' })
    const job = {
      id: 'job_shared_clean',
      name: 'Clean Shared Bike',
      status: 'ToDo',
      sharing: { enabled: true, docId: 'doc_clean_1', password: 'pw_1' }
    }
    await localFirst.saveJob(job)
    const liveJob = localFirst.state.jobs.find((j) => j.id === 'job_shared_clean')
    liveJob._lastUploadedDataHash = localFirst.computeDataHash(localFirst.getPerHabitPayload(liveJob))
    localStorage.removeItem(STORAGE_KEYS.DIRTY_SHARED_JOBS)

    const uploadSpy = vi
      .spyOn(localFirst.SyncTargets.Firestore, 'uploadPerHabitBackup')
      .mockResolvedValue(null)
    vi.useFakeTimers()
    try {
      localFirst.SyncTargets.Firestore.syncAllSharedHabits()
      expect(localFirst.SyncTargets.Firestore.getDirtySharedJobIds()).toEqual([])
      vi.advanceTimersByTime(650)
      expect(uploadSpy).not.toHaveBeenCalled()
      expect(localFirst.SyncTargets.Firestore.getDirtySharedJobIds()).toEqual([])
    } finally {
      vi.useRealTimers()
      uploadSpy.mockRestore()
    }
  })

  it('uses granular per-record IndexedDB diffing for WORKSHOP_STATE without leaking into legacy STATE or RIDER_STATE', async () => {
    const idb = localFirst.IndexedDBDriver
    const origGetDB = idb.getDB
    const origSnaps = idb._storeSnapshots
    const keyPaths = {
      settings: 'key',
      habits: 'id',
      bikes: 'id',
      customers: 'id',
      parts: 'id',
      logs: 'id'
    }
    const tables = {
      settings: new Map(),
      habits: new Map(),
      bikes: new Map(),
      customers: new Map(),
      parts: new Map(),
      logs: new Map(),
      kv_store: new Map()
    }
    const putCounts = { settings: 0, habits: 0, bikes: 0, customers: 0, parts: 0, logs: 0, kv_store: 0 }
    const makeFakeDb = () => ({
      objectStoreNames: { contains: (name) => Object.prototype.hasOwnProperty.call(tables, name) },
      transaction(names) {
        const tx = {
          oncomplete: null,
          onerror: null,
          objectStore(name) {
            const map = tables[name]
            const kp = keyPaths[name]
            return {
              getAll() {
                const req = { result: Array.from(map.values()), onsuccess: null, onerror: null }
                queueMicrotask(() => req.onsuccess?.())
                return req
              },
              get(k) {
                const req = { result: map.get(k), onsuccess: null, onerror: null }
                queueMicrotask(() => req.onsuccess?.())
                return req
              },
              put(val, explicitKey) {
                const k = kp ? val[kp] : explicitKey
                map.set(k, val)
                putCounts[name] += 1
                const req = { result: k, onsuccess: null, onerror: null }
                queueMicrotask(() => req.onsuccess?.())
                return req
              },
              delete(k) {
                map.delete(k)
                const req = { result: undefined, onsuccess: null, onerror: null }
                queueMicrotask(() => req.onsuccess?.())
                return req
              },
              clear() {
                map.clear()
                const req = { result: undefined, onsuccess: null, onerror: null }
                queueMicrotask(() => req.onsuccess?.())
                return req
              }
            }
          }
        }
        void names
        queueMicrotask(() => tx.oncomplete?.())
        return tx
      }
    })
    idb.getDB = async () => makeFakeDb()
    idb._storeSnapshots = null
    try {
      const p1 = { id: 'p_1', title: 'Tube' }
      const p2 = { id: 'p_2', title: 'Chain' }
      const j1 = { id: 'j_1', name: 'Job 1', logs: { '2026-01-01': { count: 1 } } }
      const payload1 = {
        version: 3,
        domain: 'workshop',
        role: 'shop',
        profile: { shopName: 'IDB Cycles' },
        parts: [p1, p2],
        bikes: [],
        customers: [],
        jobs: [j1]
      }
      await idb.setItem(STORAGE_KEYS.WORKSHOP_STATE, JSON.stringify(payload1), payload1)
      expect(tables.kv_store.has(STORAGE_KEYS.WORKSHOP_STATE)).toBe(false)
      expect(tables.settings.get('domain')?.value).toBe('workshop')

      // Rider state uses granular key-prefixed diffing inside kv_store, isolated from WORKSHOP_STATE
      const origRiderSnaps = idb._riderStoreSnapshots
      idb._riderStoreSnapshots = null
      try {
        const trail1 = { id: 'trail_1', name: 'Morning Loop', points: [{ geohash: 'u12345678', color: '#ed6803' }] }
        const riderPayload1 = {
          domain: 'rider',
          role: 'customer',
          savedTrails: [trail1],
          bikes: [{ id: 'rb_1', make: 'Trek', model: 'Domane' }],
          jobs: [{ id: 'rj_1', name: 'Brake Bleed' }]
        }
        await idb.setItem(STORAGE_KEYS.RIDER_STATE, JSON.stringify(riderPayload1), riderPayload1)
        expect(tables.kv_store.has(STORAGE_KEYS.RIDER_STATE)).toBe(false)
        expect(tables.kv_store.get('__bikefix_rider_trail:trail_1')).toEqual(trail1)

        // Updating a rider bike must NOT re-put unchanged saved trails
        putCounts.kv_store = 0
        const riderPayload2 = {
          ...riderPayload1,
          bikes: [{ id: 'rb_1', make: 'Trek', model: 'Domane SL' }]
        }
        await idb.setItem(STORAGE_KEYS.RIDER_STATE, JSON.stringify(riderPayload2), riderPayload2)
        // Only meta + changed bike should be written (trail and job skipped)
        expect(putCounts.kv_store).toBe(2)

        const loadedRider = await idb.getItem(STORAGE_KEYS.RIDER_STATE)
        expect(loadedRider?.domain).toBe('rider')
        expect(loadedRider?.savedTrails).toEqual([trail1])
        expect(loadedRider?.bikes[0].model).toBe('Domane SL')
        expect(loadedRider?.jobs[0].id).toBe('rj_1')

        // Reset counts and update only p2 — unchanged p1 and j1 must not be re-put
        Object.keys(putCounts).forEach((k) => { putCounts[k] = 0 })
        const payload2 = {
          ...payload1,
          parts: [p1, { id: 'p_2', title: 'Chain Waxed' }]
        }
        await idb.setItem(STORAGE_KEYS.WORKSHOP_STATE, JSON.stringify(payload2), payload2)
        expect(putCounts.parts).toBe(1)
        expect(putCounts.habits).toBe(0)
        expect(putCounts.logs).toBe(0)

        // Legacy STORAGE_KEY must not leak workshop granular stores
        expect(await idb.getItem(STORAGE_KEYS.STATE)).toBeNull()
        const loadedWs = await idb.getItem(STORAGE_KEYS.WORKSHOP_STATE)
        expect(loadedWs?.domain).toBe('workshop')
        expect(loadedWs?.jobs).toHaveLength(1)
        expect(loadedWs?.parts.find((p) => p.id === 'p_2')?.title).toBe('Chain Waxed')

        // Removing WORKSHOP_STATE clears granular workshop stores while preserving RIDER_STATE
        await idb.removeItem(STORAGE_KEYS.WORKSHOP_STATE)
        expect(tables.parts.size).toBe(0)
        expect(tables.habits.size).toBe(0)
        expect((await idb.getItem(STORAGE_KEYS.RIDER_STATE))?.savedTrails).toEqual([trail1])

        // Removing RIDER_STATE clears its prefixed keys cleanly
        await idb.removeItem(STORAGE_KEYS.RIDER_STATE)
        expect(await idb.getItem(STORAGE_KEYS.RIDER_STATE)).toBeNull()
        expect(tables.kv_store.has('__bikefix_rider_trail:trail_1')).toBe(false)
      } finally {
        idb._riderStoreSnapshots = origRiderSnaps
      }
    } finally {
      idb.getDB = origGetDB
      idb._storeSnapshots = origSnaps
    }
  })

  it('skips re-fetching cached precache assets and serves immutable hashed assets cache-first in sw.js', () => {
    const swSource = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8')
    expect(swSource).toContain('skipIfCached')
    expect(swSource).toContain('await cache.match(url)')
    expect(swSource).toContain('PRECACHE_CONCURRENCY')
    expect(swSource).toContain('isImmutableHashedAsset')
    expect(swSource).toContain('if (isImmutableHashedAsset && cached)')

    const viteSource = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.js'), 'utf8')
    expect(viteSource).toContain('i18n')
    expect(viteSource).toContain('locales')
  })

  it('reports cloud sync configuration from localStorage before SyncManager is initialized and restores via ensureSyncReady', async () => {
    const origMgr = localFirst.SyncManager
    const origTargets = localFirst.SyncTargets
    try {
      localFirst.SyncManager = null
      localFirst.SyncTargets = null
      localStorage.removeItem('bikefix_sync_passphrase')
      localStorage.removeItem('bikefix_sync_targets')
      expect(localFirst.isCloudSyncConfigured()).toBe(false)

      localStorage.setItem('bikefix_sync_passphrase', 'demo-pass')
      localStorage.setItem('bikefix_sync_targets', JSON.stringify(['firestore']))
      expect(localFirst.isCloudSyncConfigured()).toBe(true)

      await localFirst.ensureSyncReady()
      expect(localFirst.SyncManager).toBeTruthy()
      expect(localFirst.SyncTargets?.Firestore).toBeTruthy()
    } finally {
      if (!localFirst.SyncManager) localFirst.SyncManager = origMgr
      if (!localFirst.SyncTargets) localFirst.SyncTargets = origTargets
    }
  })

})
