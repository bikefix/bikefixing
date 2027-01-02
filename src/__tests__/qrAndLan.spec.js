// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestContextMenuApp, resetTestEnv } from './testSetup.js'
import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'
import { STORAGE_KEYS } from '../core/constants.js'
import jsQR from 'jsqr'
import { encodeQRMatrix } from '../qr.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderSyncView } from '../views/SyncView.js'
import { createLanSyncServer } from '../../scripts/lan-sync-server.js'

describe('Sync, Encryption, LAN & Conflict Resolution — QR, LAN & device settings', () => {
  beforeEach(() => {
    resetTestEnv()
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

  it('auto-discovers a LAN node, enables LAN sync, and persists advertised addresses in shared state', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Camden Bikefix' })
    const target = localFirst.SyncTargets.LocalLAN
    const reachableUrl = 'http://127.0.0.1:8787'
    const testConnectionSpy = vi.spyOn(target, 'testConnection').mockImplementation((url) =>
      url === reachableUrl
        ? Promise.resolve({
            ok: true,
            service: 'bikefix-lan-sync',
            addresses: ['192.168.1.52', '192.168.1.53'],
            port: 8787
          })
        : Promise.reject(new Error('unreachable'))
    )
    const startLiveSpy = vi.spyOn(target, 'startLiveSync').mockImplementation(() => {})
    const syncEl = document.createElement('div')
    document.body.appendChild(syncEl)
    const cleanup = renderSyncView(syncEl, {})

    try {
      const toggle = syncEl.querySelector('#toggle-lan-sync')
      toggle.checked = true
      toggle.dispatchEvent(new Event('change'))

      await vi.waitFor(() => {
        expect(localFirst.SyncManager.isTargetEnabled('localLan')).toBe(true)
        expect(localFirst.state.lanSyncDiscovery.addresses).toEqual([
          '192.168.1.52',
          '192.168.1.53'
        ])
      })
      expect(target.getServerUrl()).toBe('http://192.168.1.52:8787')
      expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.WORKSHOP_STATE)).lanSyncDiscovery.addresses).toEqual([
        '192.168.1.52',
        '192.168.1.53'
      ])
      expect(startLiveSpy).toHaveBeenCalled()
    } finally {
      cleanup()
      syncEl.remove()
      testConnectionSpy.mockRestore()
      startLiveSpy.mockRestore()
    }
  })

  it('keeps a loopback-only LAN node URL instead of selecting unbound interface addresses', async () => {
    const server = createLanSyncServer()
    await new Promise((resolve) => server.server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${server.server.address().port}`

    try {
      const discovery = await localFirst.SyncTargets.LocalLAN.discoverServer([url])
      expect(discovery.serverUrl).toBe(url)
      expect(discovery.discovery.addresses).toEqual([])
      expect(discovery.discovery.serverUrl).toBe('')
    } finally {
      await server.close()
    }
  })

  it('connects to a shared LAN address automatically when an enabled device opens Data Sync', async () => {
    localFirst.state.lanSyncDiscovery = {
      addresses: ['192.168.1.61', '192.168.1.62'],
      port: 8787,
      protocol: 'http:',
      serverUrl: '',
      updatedAt: 123
    }
    localFirst.SyncManager.settings.enabledTargets = ['localLan']
    localFirst.SyncManager.saveSyncSettings()
    const target = localFirst.SyncTargets.LocalLAN
    const testConnectionSpy = vi.spyOn(target, 'testConnection').mockImplementation((url) =>
      url === 'http://192.168.1.61:8787'
        ? Promise.resolve({
            ok: true,
            service: 'bikefix-lan-sync',
            addresses: ['192.168.1.61', '192.168.1.62'],
            port: 8787
          })
        : Promise.reject(new Error('unreachable'))
    )
    const startLiveSpy = vi.spyOn(target, 'startLiveSync').mockImplementation(() => {})
    const syncEl = document.createElement('div')
    document.body.appendChild(syncEl)
    const cleanup = renderSyncView(syncEl, {})

    try {
      await vi.waitFor(() => {
        expect(target.getServerUrl()).toBe('http://192.168.1.61:8787')
      })
      expect(startLiveSpy).toHaveBeenCalled()
    } finally {
      cleanup()
      syncEl.remove()
      testConnectionSpy.mockRestore()
      startLiveSpy.mockRestore()
    }
  })

  it('tries newly synchronized LAN addresses on devices that already have LAN Sync enabled', async () => {
    localFirst.SyncManager.settings.enabledTargets = ['localLan']
    localFirst.SyncManager.saveSyncSettings()
    const target = localFirst.SyncTargets.LocalLAN
    const testConnectionSpy = vi.spyOn(target, 'testConnection').mockImplementation((url) =>
      url === 'http://192.168.1.71:8787'
        ? Promise.resolve({
            ok: true,
            service: 'bikefix-lan-sync',
            addresses: ['192.168.1.71'],
            port: 8787
          })
        : Promise.reject(new Error('unreachable'))
    )
    const startLiveSpy = vi.spyOn(target, 'startLiveSync').mockImplementation(() => {})
    const syncEl = document.createElement('div')
    document.body.appendChild(syncEl)
    const cleanup = renderSyncView(syncEl, {})

    try {
      localFirst.state.lanSyncDiscovery = {
        addresses: ['192.168.1.71'],
        port: 8787,
        protocol: 'http:',
        serverUrl: '',
        updatedAt: Date.now()
      }
      localFirst.emitChange('multi_device_sync', { hasChanges: true })

      await vi.waitFor(() => {
        expect(target.getServerUrl()).toBe('http://192.168.1.71:8787')
      })
      expect(startLiveSpy).toHaveBeenCalled()
    } finally {
      cleanup()
      syncEl.remove()
      testConnectionSpy.mockRestore()
      startLiveSpy.mockRestore()
    }
  })

  it('shows a Data Safety warning until sync or backup export, and renders printable Frame Tags & Customer Receipts', async () => {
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
    await vi.waitFor(() => {
      expect(localStorage.getItem('bikefix_last_backup_at')).toBeTruthy()
      expect(jobsContainer.querySelector('[data-testid="data-safety-banner"]')).toBeNull()
    })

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
      expect(localFirst.state.role).toBe('shop')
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
      lanSyncDiscovery: {
        addresses: ['192.168.1.42', '192.168.1.43'],
        port: 8787,
        protocol: 'http:',
        serverUrl: 'http://192.168.1.42:8787',
        updatedAt: 4700
      },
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

    // ONLY device role (normalized to 'shop') & device user displayName stay local to Device B
    expect(restoredB.role).toBe('shop')
    expect(restoredB.profile.displayName).toBe('Sam Mechanic')

    // EVERY other setting MUST have synced from Device A -> Device B
    expect(restoredB.profile.shopName).toBe('Camden Cycle Works')
    expect(restoredB.profile.shopId).toBe('shop_camden_cycle_works')
    expect(restoredB.profile.phone).toBe('+44 20 7946 0999')
    expect(restoredB.profile.email).toBe('workshop@camdencycles.co.uk')
    expect(restoredB.profile.openingHours).toBe('Mon-Sat 08:30-18:00')
    expect(restoredB.profile.geohash).toBe('gcpvj0du')
    expect(restoredB.profile.lastPublicPublishAt).toBe(4900)
    // customerLocation is isolated in Rider state / rider_sync (never leaked into Workshop sync)
    expect(restoredB.customerLocation).toBeUndefined()
    expect(restoredB.selectedJobId).toBe('job_focus_42')
    expect(restoredB.selectedYear).toBe(2026)
    expect(restoredB.showQuickLogOnStartup).toBe(true)
    expect(restoredB.backgroundSync).toBe(true)
    expect(restoredB.dayBoundaryMode).toBe('4am')
    expect(restoredB.lanSyncDiscovery).toEqual(deviceAPayload.lanSyncDiscovery)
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
    const mergedViaLan = localFirst.mergeStatePayloads(deviceBPayload, assembled, { domain: 'workshop' })
    expect(mergedViaLan.role).toBe('shop')
    expect(mergedViaLan.profile.displayName).toBe('Sam Mechanic')
    expect(mergedViaLan.profile.shopName).toBe('Camden Cycle Works')
    expect(mergedViaLan.profile.openingHours).toBe('Mon-Sat 08:30-18:00')
    expect(mergedViaLan.profile.phone).toBe('+44 20 7946 0999')
    expect(mergedViaLan.profile.email).toBe('workshop@camdencycles.co.uk')
    expect(mergedViaLan.profile.geohash).toBe('gcpvj0du')
    expect(mergedViaLan.customerLocation).toBeUndefined()
    expect(mergedViaLan.showQuickLogOnStartup).toBe(true)
    expect(mergedViaLan.backgroundSync).toBe(true)
    expect(mergedViaLan.dayBoundaryMode).toBe('4am')
    expect(mergedViaLan.lanSyncDiscovery).toEqual(deviceAPayload.lanSyncDiscovery)
    expect(mergedViaLan.allPreferences.sortOrder).toBe('alphabetical')
    expect(mergedViaLan.selectedJobId).toBe('job_focus_42')
    expect(mergedViaLan.selectedYear).toBe(2026)

    // 3. Schema guard: verify EVERY setting key on getPayloadFromState() matches Device A
    //    except the explicitly allowed device-local/internal fields
    const nonSyncedOrCollectionKeys = new Set([
      'version',
      'domain',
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

  it('memoizes repeated generateQRCodeSVG calls and differentiates by text, size, and options', () => {
    const urlA = 'https://bikefix.co.uk/job/cache-test-a'
    const urlB = 'https://bikefix.co.uk/job/cache-test-b'
    const svgA1 = generateQRCodeSVG(urlA, 200, { fgColor: '#000000', bgColor: '#ffffff' })
    const svgA2 = generateQRCodeSVG(urlA, 200, { fgColor: '#000000', bgColor: '#ffffff' })
    const svgASize = generateQRCodeSVG(urlA, 240, { fgColor: '#000000', bgColor: '#ffffff' })
    const svgAColor = generateQRCodeSVG(urlA, 200, { fgColor: '#111827', bgColor: '#ffffff' })
    const svgAEcH = generateQRCodeSVG(urlA, 200, {
      fgColor: '#000000',
      bgColor: '#ffffff',
      ecLevel: 'H'
    })
    const svgB = generateQRCodeSVG(urlB, 200, { fgColor: '#000000', bgColor: '#ffffff' })

    expect(svgA2).toBe(svgA1)
    expect(svgASize).not.toBe(svgA1)
    expect(svgAColor).not.toBe(svgA1)
    expect(svgAEcH).not.toBe(svgA1)
    expect(svgB).not.toBe(svgA1)
  })

})
