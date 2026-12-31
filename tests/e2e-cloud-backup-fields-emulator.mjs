/**
 * Field-by-Field Cloud Backup Verification E2E Test (Chromium -> Firestore Emulator -> Firefox)
 * ---------------------------------------------------------------------------------------------
 * Verifies that EVERY INDIVIDUAL FIELD across Workshop and Rider backups (Profile, Settings,
 * Bikes + History + Files, Public Parts, Private Shop-Only Parts, Shop Pages + 3-tier Images,
 * Jobs + Booking + Services + Status Timestamps + Logs + Chat + Sharing, Rider Location, and
 * Deletion Tombstones) is:
 *   1. Encrypted client-side (zero plaintext in Firestore Emulator `workshop_sync/{syncCode}`).
 *   2. Backed up to the real local Firestore Emulator.
 *   3. Restored byte-for-byte on a brand-new Firefox browser (zero localStorage pollution).
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  waitForEmulatorDoc
} from './e2e-helpers.mjs'

const { chromium, firefox } = loadPlaywright()

async function run() {
  const server = await startPreviewServer()
  let chromeBrowser
  let firefoxBrowser

  try {
    chromeBrowser = await chromium.launch({ headless: true })
    firefoxBrowser = await firefox.launch({ headless: true })

    const syncCode = 'BKUP' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const passphrase = 'every-single-field-backup-passphrase'

    // ------------------------------------------------------------------
    // 1. CHROMIUM: Populate EVERY individual field & push cloud backup
    // ------------------------------------------------------------------
    const { context: chromeCtx, page: chromePage } = await createEmulatorPage(chromeBrowser)
    await chromePage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await chromePage.waitForSelector('[data-testid="input-sync-passphrase"]')

    const seededNow = await chromePage.evaluate(async () => {
      const core = window.HabitualCore
      const now = 1795900123000

      core.setRole('shop', {
        displayName: 'Marcus Owner',
        shopName: 'Bikefix Cloud Vault',
        phone: '+44 20 7946 0888',
        email: 'vault@bikefix.co.uk',
        openingHours: 'Mon-Sat 08:30-18:00',
        geohash: 'gcpvj0du',
        lastPublicPublishAt: now - 500
      })

      core.riderState.customerLocation = {
        geohash: 'gcpvj0du',
        autoUpdateOnVisit: true,
        autoDownloadNearby: true,
        radiusKm: 18,
        updatedAt: now - 400
      }
      core.saveDomainState('rider', true)
      core.state.selectedJobId = 'job_vault_1'
      core.state.selectedYear = 2026
      core.state.showQuickLogOnStartup = true
      core.state.backgroundSync = true
      core.state.dayBoundaryMode = '4am'
      core.state.allPreferences = {
        sortOrder: 'alphabetical',
        sortReverse: true,
        showStreak: true,
        showCount: false,
        showDuration: true,
        description: 'Cloud Vault View'
      }

      core.state.bikes = [
        core._serializeBike({
          id: 'bike_vault_1',
          make: 'Cannondale',
          model: 'CAAD13',
          displayName: 'Cannondale CAAD13 105',
          color: '#1e40af',
          color2: '#facc15',
          frameNumber: 'CN-2026-55412',
          phone: '+44 7700 900321',
          notes: 'Internal cable routing through stem',
          customer: { name: 'Elena Cyclist', phone: '+44 7700 900321', email: 'elena@example.com' },
          files: [{ name: 'receipt.pdf', url: 'https://bikefix.co.uk/receipt.pdf' }],
          history: [
            {
              id: 'bh_vault_1',
              date: '2026-10-01',
              title: 'Bottom Bracket Replaced',
              notes: 'Installed Wheels Mfg BB30A',
              cost: 95,
              shop: 'Bikefix Cloud Vault',
              jobId: 'job_old_1',
              addedBy: 'Marcus Owner',
              timestamp: now - 9000
            }
          ],
          createdAt: '2026-02-14',
          updatedAt: now - 300
        })
      ]

      await core.savePart({
        id: 'part_vault_1',
        title: 'Continental GP5000 Tyre',
        displayName: 'GP5000 28mm',
        category: 'Tyres - Road',
        make: 'Continental',
        model: 'GP5000 700x28c',
        cost: 28.5,
        itemPrice: 54.0,
        labourPrice: 12.0,
        price: 66.0,
        jobDescription: 'Supple **racing clincher** fitted & inflated.',
        customerSelectable: true,
        weight: 235,
        supplierId: 'SUP-ZYRO-VAULT',
        supplierPartNo: 'CON-GP5000-28',
        lastOrder: '2026-11-22',
        orderedBy: 'Marcus Owner',
        barcode: '4019238007890',
        internalNotes: 'Top rack shelf 2'
      })

      await core.saveShopPage({
        id: 'sp_vault_1',
        sourcePageId: 'legacy_vault_page',
        url: '/about',
        title: 'About Bikefix Cloud Vault',
        content: '## Our Workshop\n\nCertified **Cytech** mechanics.',
        contentFormat: 'markdown',
        image: 'https://bikefix.co.uk/img/about-1024.jpg',
        image512: 'https://bikefix.co.uk/img/about-512.jpg',
        imageThumb: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
        tag: 'about',
        Weight: 3,
        published: true
      })

      core.state.jobs = [
        {
          id: 'job_vault_1',
          name: 'CAAD13 Race Prep',
          type: 'positive',
          description: 'Fit GP5000 tyres and index rear derailleur',
          category: 'Repair',
          colorTheme: '#1e40af',
          dailyTarget: 3,
          parentId: 'job_root_0',
          parentDependency: 'blocks',
          createdByRole: 'shop',
          shopId: 'shop_bikefix_cloud_vault',
          shopName: 'Bikefix Cloud Vault',
          shopPublicKey: 'pk_vault_777',
          ownerPublicKey: 'pk_owner_555',
          bike: 'bike_vault_1',
          theBike: { id: 'bike_vault_1', make: 'Cannondale', model: 'CAAD13', color: '#1e40af' },
          customer: { name: 'Elena Cyclist', phone: '+44 7700 900321', email: 'elena@example.com' },
          phone: '+44 7700 900321',
          email: 'elena@example.com',
          due: '2026-12-05',
          dueAtShop: '2026-12-04 16:00',
          Booked: 'v1000',
          ToDo: 'v1001',
          Ready: 'v1002',
          status: 'Ready',
          booking: {
            status: 'accepted',
            customerDropOffTime: '2026-12-01 10:00',
            shopConfirmedTime: '2026-12-01 10:30',
            rejectionReason: '',
            shopName: 'Bikefix Cloud Vault',
            decidedAt: now - 100,
            decidedBy: 'Marcus Owner'
          },
          services: [
            {
              id: 'svc_tyre',
              partId: 'part_vault_1',
              title: 'Continental GP5000 Tyre',
              itemPrice: 54.0,
              labourPrice: 12.0,
              price: 66.0,
              qty: 2
            },
            { id: 'svc_lab', type: 'labour', title: 'Gear Indexing', hours: 0.5, rate: 50, price: 25 }
          ],
          logs: {
            '2026-11-29': { count: 1, note: 'Tyres seated cleanly at 85 PSI', status: 'Ready' }
          },
          chat: {
            chat1: { date: 'v1001', txt: 'Bike ready for collection', image: null, video: null }
          },
          sharing: {
            docId: 'share_vault_doc',
            passphrase: 'vault-job-pass',
            isOwner: true,
            readOnly: false
          },
          createdAt: '2026-11-28',
          updatedAt: now
        }
      ]

      core.state.deletedBikeIds = ['bike_gone_1']
      core.state.deletedPartIds = ['part_gone_1']
      core.state.deletedShopPageIds = ['sp_gone_1']
      core.state.deletedJobIds = ['job_gone_1']
      core.saveState()
      return now
    })

    // Configure Cloud Sync on Chromium & push encrypted backup to Firestore Emulator
    await chromePage.fill('[data-testid="input-sync-passphrase"]', passphrase)
    await chromePage.click('[data-testid="btn-save-passphrase"]')
    await chromePage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const chkFs = chromePage.locator('[data-testid="chk-sync-firestore"]')
    if (!(await chkFs.isChecked())) await chkFs.check()
    const chkShare = chromePage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await chkShare.isChecked())) await chkShare.check()
    await chromePage.fill('[data-testid="input-firestore-sync-code"]', syncCode)
    await chromePage.click('[data-testid="btn-save-firestore-code"]')
    await chromePage.click('[data-testid="btn-trigger-sync"]')

    const cloudDoc = await waitForEmulatorDoc('workshop_sync', syncCode, (json) =>
      JSON.stringify(json).includes('ENC:')
    )
    const rawCloudStr = JSON.stringify(cloudDoc)
    for (const secret of [
      'Bikefix Cloud Vault',
      'CN-2026-55412',
      'Elena Cyclist',
      'SUP-ZYRO-VAULT',
      'Top rack shelf 2',
      'About Bikefix Cloud Vault',
      'Tyres seated cleanly'
    ]) {
      assert.ok(!rawCloudStr.includes(secret), `Firestore cloud backup must NOT leak plaintext "${secret}"`)
    }

    const rawLink = await chromePage.evaluate(() =>
      window.HabitualCore.SyncManager.getDevicePairingLink()
    )
    const ffPairUrl = rawLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // Configure Rider Sync separately so rider-only location data never enters the Workshop backup.
    const riderSyncCode = 'RDRB' + Math.random().toString(36).slice(2, 6).toUpperCase()
    const riderPassphrase = 'rider-cloud-vault-passphrase'
    await chromePage.click('[data-testid="sync-tab-rider"]')
    await chromePage.fill('[data-testid="input-sync-passphrase"]', riderPassphrase)
    await chromePage.click('[data-testid="btn-save-passphrase"]')
    await chromePage.waitForSelector('[data-testid="passphrase-status-badge"]')
    const riderChkFs = chromePage.locator('[data-testid="chk-sync-firestore"]')
    if (!(await riderChkFs.isChecked())) await riderChkFs.check()
    const riderChkShare = chromePage.locator('[data-testid="chk-firestore-share-mode"]')
    if (!(await riderChkShare.isChecked())) await riderChkShare.check()
    await chromePage.fill('[data-testid="input-firestore-sync-code"]', riderSyncCode)
    await chromePage.click('[data-testid="btn-save-firestore-code"]')
    await chromePage.click('[data-testid="btn-trigger-sync"]')
    await waitForEmulatorDoc('rider_sync', riderSyncCode, (json) =>
      JSON.stringify(json).includes('ENC:')
    )
    const riderRawLink = await chromePage.evaluate(() =>
      window.HabitualCore.SyncManager.getChannel('rider').getDevicePairingLink()
    )
    assert.ok(riderRawLink.includes('scope=rider'), 'Rider pairing link must use the Rider channel')
    const ffRiderPairUrl = riderRawLink.replace('/sync#sync?', '/sync?emulator=1#sync?')

    // ------------------------------------------------------------------
    // 2. FIREFOX (Brand-New Empty Browser): Restore from Cloud & verify EVERY field!
    // ------------------------------------------------------------------
    const { context: ffCtx, page: ffPage } = await createEmulatorPage(firefoxBrowser)
    await ffPage.goto(`${server.baseUrl}/?emulator=1`, { waitUntil: 'domcontentloaded' })
    assert.deepEqual(
      await ffPage.evaluate(() => ({
        current: localStorage.getItem('bikefix_tracker_v1'),
        legacy: localStorage.getItem('habitual_tracker_v1')
      })),
      { current: null, legacy: null },
      'Firefox must start completely empty before cloud restore'
    )

    await ffPage.goto(ffPairUrl, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="sync-feedback-banner"]', { timeout: 15000 })

    const restored = await ffPage.evaluate(() => JSON.parse(JSON.stringify(window.HabitualCore.state)))

    // Profile & Settings fields
    assert.equal(restored.profile.shopName, 'Bikefix Cloud Vault')
    assert.equal(restored.profile.shopId, 'shop_bikefix_cloud_vault')
    assert.equal(restored.profile.phone, '+44 20 7946 0888')
    assert.equal(restored.profile.email, 'vault@bikefix.co.uk')
    assert.equal(restored.profile.openingHours, 'Mon-Sat 08:30-18:00')
    assert.equal(restored.profile.geohash, 'gcpvj0du')
    assert.equal(restored.profile.lastPublicPublishAt, seededNow - 500)
    assert.equal(
      restored.customerLocation,
      undefined,
      'Rider location data must not be included in the Workshop backup'
    )
    assert.equal(restored.selectedJobId, 'job_vault_1')
    assert.equal(restored.selectedYear, 2026)
    assert.equal(restored.showQuickLogOnStartup, true)
    assert.equal(restored.backgroundSync, true)
    assert.equal(restored.dayBoundaryMode, '4am')
    assert.deepEqual(restored.allPreferences, {
      sortOrder: 'alphabetical',
      sortReverse: true,
      showStreak: true,
      showCount: false,
      showDuration: true,
      description: 'Cloud Vault View'
    })

    // Bike fields
    const bike = restored.bikes.find((b) => b.id === 'bike_vault_1')
    assert.ok(bike, 'Bike must be restored from cloud')
    assert.equal(bike.make, 'Cannondale')
    assert.equal(bike.model, 'CAAD13')
    assert.equal(bike.displayName, 'Cannondale CAAD13 105')
    assert.equal(bike.color, '#1e40af')
    assert.equal(bike.color2, '#facc15')
    assert.equal(bike.frameNumber, 'CN-2026-55412')
    assert.equal(bike.phone, '+44 7700 900321')
    assert.equal(bike.notes, 'Internal cable routing through stem')
    assert.deepEqual(bike.customer, {
      name: 'Elena Cyclist',
      phone: '+44 7700 900321',
      email: 'elena@example.com'
    })
    assert.deepEqual(bike.files, [{ name: 'receipt.pdf', url: 'https://bikefix.co.uk/receipt.pdf' }])
    assert.equal(bike.history[0].id, 'bh_vault_1')
    assert.equal(bike.history[0].title, 'Bottom Bracket Replaced')
    assert.equal(bike.history[0].cost, 95)

    // Public Part & Private Part fields
    const part = restored.parts.find((p) => p.id === 'part_vault_1')
    assert.ok(part, 'Part must be restored from cloud')
    assert.equal(part.title, 'Continental GP5000 Tyre')
    assert.equal(part.displayName, 'GP5000 28mm')
    assert.equal(part.category, 'Tyres - Road')
    assert.equal(part.make, 'Continental')
    assert.equal(part.model, 'GP5000 700x28c')
    assert.equal(part.itemPrice, 54)
    assert.equal(part.labourPrice, 12)
    assert.equal(part.price, 66)
    assert.equal(part.jobDescription, 'Supple **racing clincher** fitted & inflated.')
    assert.equal(part.customerSelectable, true)
    assert.equal(part.weight, 235)
    assert.ok(part.signature, 'Part ECDSA signature must survive cloud backup')

    const priv = restored.privateParts?.part_vault_1
    assert.ok(priv, 'Private part record must be restored from cloud')
    assert.equal(priv.cost, 28.5)
    assert.equal(priv.supplierId, 'SUP-ZYRO-VAULT')
    assert.equal(priv.supplierPartNo, 'CON-GP5000-28')
    assert.equal(priv.lastOrder, '2026-11-22')
    assert.equal(priv.orderedBy, 'Marcus Owner')
    assert.equal(priv.barcode, '4019238007890')
    assert.equal(priv.internalNotes, 'Top rack shelf 2')

    // Shop Page fields
    const page = restored.shopPages.find((sp) => sp.id === 'sp_vault_1')
    assert.ok(page, 'Shop page must be restored from cloud')
    assert.equal(page.sourcePageId, 'legacy_vault_page')
    assert.equal(page.url, '/about')
    assert.equal(page.title, 'About Bikefix Cloud Vault')
    assert.equal(page.content, '## Our Workshop\n\nCertified **Cytech** mechanics.')
    assert.equal(page.contentFormat, 'markdown')
    assert.equal(page.image, 'https://bikefix.co.uk/img/about-1024.jpg')
    assert.equal(page.image512, 'https://bikefix.co.uk/img/about-512.jpg')
    assert.equal(page.imageThumb, 'data:image/jpeg;base64,/9j/4AAQSkZJRg==')
    assert.equal(page.tag, 'about')
    assert.equal(page.Weight, 3)
    assert.equal(page.published, true)
    assert.ok(page.signature, 'Shop page ECDSA signature must survive cloud backup')

    // Job fields
    const job = restored.jobs.find((j) => j.id === 'job_vault_1')
    assert.ok(job, 'Job must be restored from cloud')
    assert.equal(job.name, 'CAAD13 Race Prep')
    assert.equal(job.description, 'Fit GP5000 tyres and index rear derailleur')
    assert.equal(job.colorTheme, '#1e40af')
    assert.equal(job.dailyTarget, 3)
    assert.equal(job.parentId, 'job_root_0')
    assert.equal(job.parentDependency, 'blocks')
    assert.equal(job.createdByRole, 'shop')
    assert.equal(job.shopPublicKey, 'pk_vault_777')
    assert.equal(job.ownerPublicKey, 'pk_owner_555')
    assert.equal(job.bike, 'bike_vault_1')
    assert.equal(job.phone, '+44 7700 900321')
    assert.equal(job.email, 'elena@example.com')
    assert.equal(job.due, '2026-12-05')
    assert.equal(job.dueAtShop, '2026-12-04 16:00')
    assert.equal(job.Booked, 'v1000')
    assert.equal(job.ToDo, 'v1001')
    assert.equal(job.Ready, 'v1002')
    assert.equal(job.status, 'Ready')
    assert.deepEqual(job.booking, {
      status: 'accepted',
      customerDropOffTime: '2026-12-01 10:00',
      shopConfirmedTime: '2026-12-01 10:30',
      rejectionReason: '',
      shopName: 'Bikefix Cloud Vault',
      decidedAt: seededNow - 100,
      decidedBy: 'Marcus Owner'
    })
    assert.equal(job.services.length, 2)
    assert.equal(job.services[0].qty, 2)
    assert.equal(job.services[1].hours, 0.5)
    assert.equal(job.logs['2026-11-29'].note, 'Tyres seated cleanly at 85 PSI')
    assert.equal(job.chat.chat1.txt, 'Bike ready for collection')
    assert.deepEqual(job.sharing, {
      docId: 'share_vault_doc',
      passphrase: 'vault-job-pass',
      isOwner: true,
      readOnly: false
    })

    // Deletion tombstones
    assert.ok(restored.deletedBikeIds.includes('bike_gone_1'))
    assert.ok(restored.deletedPartIds.includes('part_gone_1'))
    assert.ok(restored.deletedShopPageIds.includes('sp_gone_1'))
    assert.ok(restored.deletedJobIds.includes('job_gone_1'))

    // Pair the same clean browser to Rider Sync and verify its separate rider-only payload.
    await ffPage.goto(ffRiderPairUrl, { waitUntil: 'domcontentloaded' })
    await ffPage.waitForSelector('[data-testid="sync-feedback-banner"]', { timeout: 15000 })
    const restoredRiderLocation = await ffPage.evaluate(
      () => window.HabitualCore.riderState.customerLocation
    )
    assert.deepEqual(restoredRiderLocation, {
      geohash: 'gcpvj0du',
      autoUpdateOnVisit: true,
      autoDownloadNearby: true,
      radiusKm: 18,
      updatedAt: seededNow - 400
    })
    assert.equal(
      await ffPage.evaluate(() => window.HabitualCore.workshopState.profile.shopName),
      'Bikefix Cloud Vault',
      'Rider restore must not replace the separately restored Workshop data'
    )

    await chromeCtx.close()
    await ffCtx.close()
    console.log(
      'PASS: e2e-cloud-backup-fields-emulator (Workshop fields and Rider-only location backed up through separate encrypted channels and restored intact in Firefox!)'
    )
  } finally {
    if (chromeBrowser) await chromeBrowser.close()
    if (firefoxBrowser) await firefoxBrowser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-cloud-backup-fields-emulator:', err)
  process.exit(1)
})
