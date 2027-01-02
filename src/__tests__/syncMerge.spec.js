// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, { getStatus } from '../localFirst.js'
import { CryptoKeys, E2EE } from '../crypto.js'

describe('Sync, Encryption, LAN & Conflict Resolution — sync merge, tombstones & write-back', () => {
  beforeEach(() => {
    resetTestEnv()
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
    recep1.profile.roleNames = { shop: 'Race Staff 1' }
    recep1.profile.staffNames = { mechanic: ['Race Staff 2'], receptionist: ['Race Staff 1', 'Race Staff 3'] }
    recep1.parts = [p1Updated, p2]
    recep1.updateLog = [{ id: 'evt_only_on_1', timestamp: Date.now(), type: 'part_upsert', partId: 'race_part_a' }]

    const recep3 = JSON.parse(JSON.stringify(basePayload))
    recep3.role = 'receptionist'
    recep3.profile.displayName = 'Race Staff 3'
    recep3.profile.roleNames = { shop: 'Race Staff 3' }
    recep3.profile.staffNames = { mechanic: ['Race Staff 2'], receptionist: ['Race Staff 3', 'Race Staff 1'] }
    recep3.parts = [p2, p1Updated]
    recep3.updateLog = []

    expect(localFirst.computeSharedDataHash(recep1)).toBe(localFirst.computeSharedDataHash(recep3))

    const mergedOn1 = localFirst.mergeStatePayloads(recep1, recep3, {
      conflictStrategy: 'local',
      lastSyncedAt: Date.now(),
      localDirty: false
    })
    expect(mergedOn1.profile.roleNames.shop).toBe('Race Staff 1')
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

  it('reuses precomputed dataHash from broadcastWrite inside uploadBackup when state has not mutated', async () => {
    localFirst.setRole('shop', { displayName: 'Alex Owner', shopName: 'Hash Cache Cycles' })
    const pass = 'HashCachePass123!'
    localFirst.SyncManager.settings.enabledTargets = ['firestore']
    localFirst.SyncManager.settings.passphrase = pass
    localFirst.SyncTargets.Firestore.setSyncCode('HASHCACHE01')

    const origInit = localFirst.SyncTargets.Firestore.init
    const origDb = localFirst.SyncTargets.Firestore.db
    localFirst.SyncTargets.Firestore.init = async () => {}
    localFirst.SyncTargets.Firestore.db = {
      collection: () => ({
        doc: () => ({
          get: async () => ({ exists: false, data: () => null }),
          set: async () => {}
        })
      })
    }
    const hashSpy = vi.spyOn(localFirst, 'computeDataHash')
    try {
      await localFirst.SyncManager.broadcastWrite(localFirst.getPayloadFromState(), { force: true })
      expect(hashSpy).toHaveBeenCalledTimes(1)
    } finally {
      hashSpy.mockRestore()
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })
})
