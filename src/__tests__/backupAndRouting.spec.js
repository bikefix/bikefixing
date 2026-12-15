// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { E2EE } from '../crypto.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderHomeView } from '../views/HomeView.js'
import { matchRoute, normalizePath } from '../router/index.js'

describe('Parts Catalogue, Pictures & Storefront Pages — backup, routes & draft pages', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('backs up and restores EVERY individual field of profile, settings, bikes, parts, privateParts, shopPages, jobs, and tombstones through E2EE cloud encryption and sharded LAN buckets', async () => {
    const pass = 'field-level-backup-verification-passphrase'
    const now = 1795900000000

    // Populate EVERY field across EVERY entity in Bikefix
    localFirst.setRole('shop', {
      displayName: 'Marcus Owner',
      shopName: 'Bikefix Flagship',
      phone: '+44 20 7946 0011',
      email: 'team@bikefix.co.uk',
      openingHours: 'Mon-Sat 08:30-18:00',
      geohash: 'gcpvj0du',
      lastPublicPublishAt: now - 500
    })
    localFirst.state.selectedShopId = 'shop_bikefix_flagship'
    localFirst.state.selectedShopPublicKey = 'pk_flagship_999'
    localFirst.state.customerLocation = {
      geohash: 'gcpvj0du',
      autoUpdateOnVisit: true,
      autoDownloadNearby: true,
      radiusKm: 20,
      updatedAt: now - 400
    }
    localFirst.state.selectedJobId = 'job_full_1'
    localFirst.state.selectedYear = 2026
    localFirst.state.showQuickLogOnStartup = true
    localFirst.state.backgroundSync = true
    localFirst.state.dayBoundaryMode = '4am'
    localFirst.state.allPreferences = {
      sortOrder: 'alphabetical',
      sortReverse: true,
      showStreak: true,
      showCount: false,
      showDuration: true,
      description: 'Full workshop backup prefs'
    }

    // 1. Bike with every individual field + history entry + files
    localFirst.state.bikes = [
      localFirst._serializeBike({
        id: 'bike_full_1',
        make: 'Brompton',
        model: 'T Line Urban',
        displayName: 'Brompton T Line Urban (Ti)',
        color: '#c0c0c0',
        color2: '#111111',
        frameNumber: 'TI-2026-88421',
        phone: '+44 7700 900777',
        notes: 'Titanium frame, torque seat clamp to 5Nm',
        customer: { name: 'Clara Rider', phone: '+44 7700 900777', email: 'clara@example.com' },
        files: [{ name: 'frame-photo.jpg', url: 'https://bikefix.co.uk/img/frame.jpg' }],
        history: [
          {
            id: 'bh_1',
            date: '2026-10-15',
            title: 'Annual Hub Service',
            notes: 'Re-greased Sturmey hub',
            cost: 65,
            shop: 'Bikefix Flagship',
            jobId: 'job_prev_1',
            addedBy: 'Marcus Owner',
            timestamp: now - 10000
          }
        ],
        createdAt: '2026-01-10',
        updatedAt: now - 300
      })
    ]

    // 2. Part + associated Private Part with every individual field
    await localFirst.savePart({
      id: 'part_full_1',
      title: 'Shimano Ultegra Disc Pads',
      displayName: 'Ultegra Pads',
      category: 'Brakes - Disc',
      make: 'Shimano',
      model: 'L05A-RF',
      cost: 8.75,
      itemPrice: 19.5,
      labourPrice: 15,
      price: 34.5,
      jobDescription: 'Includes **pad bedding** and rotor wipe.',
      customerSelectable: true,
      weight: 45,
      supplierId: 'SUP-MADISON',
      supplierPartNo: 'Y8PU98010',
      lastOrder: '2026-11-20',
      orderedBy: 'Marcus Owner',
      barcode: '4524667999111',
      internalNotes: 'Drawer A4 wholesale bin'
    })

    // 3. Shop Page with every individual field including 3-tier images & sourcePageId
    await localFirst.saveShopPage({
      id: 'sp_full_1',
      sourcePageId: 'legacy_home_99',
      url: '/servicing',
      title: 'Workshop Servicing Guide',
      content: '## Gold Service\n\nIncludes **full strip-down**.',
      contentFormat: 'markdown',
      image: 'https://bikefix.co.uk/img/service-1024.jpg',
      image512: 'https://bikefix.co.uk/img/service-512.jpg',
      imageThumb: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      tag: 'servicing',
      Weight: 5,
      published: true
    })

    // 4. Job with every individual field (booking, services, status timestamps, logs, chat, sharing)
    localFirst.state.jobs = [
      {
        id: 'job_full_1',
        name: 'Brompton T Line Gold Service',
        type: 'positive',
        description: 'Customer reports slight creak on folding hinge',
        category: 'Repair',
        colorTheme: '#ed6803',
        dailyTarget: 2,
        parentId: 'job_parent_0',
        parentDependency: 'blocks',
        createdByRole: 'customer',
        shopId: 'shop_bikefix_flagship',
        shopName: 'Bikefix Flagship',
        shopPublicKey: 'pk_flagship_999',
        ownerPublicKey: 'pk_customer_111',
        bike: 'bike_full_1',
        theBike: { id: 'bike_full_1', make: 'Brompton', model: 'T Line Urban', color: '#c0c0c0' },
        customer: { name: 'Clara Rider', phone: '+44 7700 900777', email: 'clara@example.com' },
        phone: '+44 7700 900777',
        email: 'clara@example.com',
        due: '2026-12-03',
        dueAtShop: '2026-12-02 17:00',
        Booked: 't1000',
        ToDo: 't1001',
        AwaitingParts: 't1002',
        Ready: 't1003',
        status: 'Ready',
        booking: {
          status: 'accepted',
          customerDropOffTime: '2026-12-01 09:00',
          shopConfirmedTime: '2026-12-01 09:30',
          rejectionReason: '',
          shopName: 'Bikefix Flagship',
          decidedAt: now - 200,
          decidedBy: 'Marcus Owner'
        },
        services: [
          {
            id: 'svc_1',
            partId: 'part_full_1',
            title: 'Shimano Ultegra Disc Pads',
            itemPrice: 19.5,
            labourPrice: 15,
            price: 34.5,
            qty: 2,
            jobDescription: 'Includes **pad bedding** and rotor wipe.'
          },
          { id: 'svc_labour_1', type: 'labour', title: 'Hinge Overhaul', hours: 1.5, rate: 40, price: 60 }
        ],
        logs: {
          '2026-11-29': { count: 1, note: 'Replaced hinge pin & bled brakes', status: 'Ready' }
        },
        chat: {
          m1: { date: 't1001', txt: 'Ready for pickup at 5pm', image: null, video: null }
        },
        sharing: {
          docId: 'share_doc_abc',
          passphrase: 'job-share-secret',
          isOwner: true,
          readOnly: false
        },
        createdAt: '2026-11-28',
        updatedAt: now
      }
    ]

    // 5. Deletion tombstones
    localFirst.state.deletedBikeIds = ['bike_del_1']
    localFirst.state.deletedPartIds = ['part_del_1']
    localFirst.state.deletedShopPageIds = ['sp_del_1']
    localFirst.state.deletedJobIds = ['job_del_1']

    const originalPayload = localFirst.getPayloadFromState()

    // Encrypt full cloud backup payload & verify ZERO plaintext leakage
    const ciphertext = await E2EE.encrypt(originalPayload, pass)
    expect(ciphertext.startsWith('ENC:')).toBe(true)
    for (const secret of [
      'Bikefix Flagship',
      'TI-2026-88421',
      'Clara Rider',
      'SUP-MADISON',
      'Drawer A4 wholesale bin',
      'Workshop Servicing Guide',
      'Replaced hinge pin'
    ]) {
      expect(ciphertext).not.toContain(secret)
    }

    // Restore onto a completely wiped empty device via cloud decryption
    const decrypted = await E2EE.decrypt(ciphertext, pass)
    localFirst.resetState()
    const mergedClean = localFirst.mergeStatePayloads(localFirst.getPayloadFromState(), decrypted)
    localFirst.applyPayloadToState(mergedClean)
    const restored = localFirst.state

    // Assert EVERY individual Profile & Settings field
    expect(restored.profile.shopName).toBe('Bikefix Flagship')
    expect(restored.profile.shopId).toBe('shop_bikefix_flagship')
    expect(restored.profile.phone).toBe('+44 20 7946 0011')
    expect(restored.profile.email).toBe('team@bikefix.co.uk')
    expect(restored.profile.openingHours).toBe('Mon-Sat 08:30-18:00')
    expect(restored.profile.geohash).toBe('gcpvj0du')
    expect(restored.profile.lastPublicPublishAt).toBe(now - 500)
    expect(restored.selectedShopId).toBe('shop_bikefix_flagship')
    expect(restored.selectedShopPublicKey).toBe('pk_flagship_999')
    expect(restored.customerLocation).toEqual({
      geohash: 'gcpvj0du',
      autoUpdateOnVisit: true,
      autoDownloadNearby: true,
      radiusKm: 20,
      updatedAt: now - 400
    })
    expect(restored.selectedJobId).toBe('job_full_1')
    expect(restored.selectedYear).toBe(2026)
    expect(restored.showQuickLogOnStartup).toBe(true)
    expect(restored.backgroundSync).toBe(true)
    expect(restored.dayBoundaryMode).toBe('4am')
    expect(restored.allPreferences).toEqual({
      sortOrder: 'alphabetical',
      sortReverse: true,
      showStreak: true,
      showCount: false,
      showDuration: true,
      description: 'Full workshop backup prefs'
    })

    // Assert EVERY individual Bike field
    const bike = restored.bikes.find((b) => b.id === 'bike_full_1')
    expect(bike).toBeDefined()
    expect(bike.make).toBe('Brompton')
    expect(bike.model).toBe('T Line Urban')
    expect(bike.displayName).toBe('Brompton T Line Urban (Ti)')
    expect(bike.color).toBe('#c0c0c0')
    expect(bike.color2).toBe('#111111')
    expect(bike.frameNumber).toBe('TI-2026-88421')
    expect(bike.phone).toBe('+44 7700 900777')
    expect(bike.notes).toBe('Titanium frame, torque seat clamp to 5Nm')
    expect(bike.customer).toEqual({
      name: 'Clara Rider',
      phone: '+44 7700 900777',
      email: 'clara@example.com'
    })
    expect(bike.files).toEqual([{ name: 'frame-photo.jpg', url: 'https://bikefix.co.uk/img/frame.jpg' }])
    expect(bike.history[0]).toMatchObject({
      id: 'bh_1',
      date: '2026-10-15',
      title: 'Annual Hub Service',
      notes: 'Re-greased Sturmey hub',
      cost: 65,
      shop: 'Bikefix Flagship',
      jobId: 'job_prev_1',
      addedBy: 'Marcus Owner'
    })

    // Assert EVERY individual Part & PrivatePart field
    const part = restored.parts.find((p) => p.id === 'part_full_1')
    expect(part).toMatchObject({
      id: 'part_full_1',
      shopId: 'shop_bikefix_flagship',
      title: 'Shimano Ultegra Disc Pads',
      displayName: 'Ultegra Pads',
      category: 'Brakes - Disc',
      make: 'Shimano',
      model: 'L05A-RF',
      itemPrice: 19.5,
      labourPrice: 15,
      price: 34.5,
      jobDescription: 'Includes **pad bedding** and rotor wipe.',
      customerSelectable: true,
      weight: 45
    })
    expect(part.signature).toBeTruthy()
    expect(restored.privateParts.part_full_1).toMatchObject({
      partId: 'part_full_1',
      shopId: 'shop_bikefix_flagship',
      cost: 8.75,
      supplierId: 'SUP-MADISON',
      supplierPartNo: 'Y8PU98010',
      lastOrder: '2026-11-20',
      orderedBy: 'Marcus Owner',
      barcode: '4524667999111',
      internalNotes: 'Drawer A4 wholesale bin'
    })

    // Assert EVERY individual ShopPage field
    const page = restored.shopPages.find((sp) => sp.id === 'sp_full_1')
    expect(page).toMatchObject({
      id: 'sp_full_1',
      shopId: 'shop_bikefix_flagship',
      sourcePageId: 'legacy_home_99',
      url: '/servicing',
      title: 'Workshop Servicing Guide',
      content: '## Gold Service\n\nIncludes **full strip-down**.',
      contentFormat: 'markdown',
      image: 'https://bikefix.co.uk/img/service-1024.jpg',
      image512: 'https://bikefix.co.uk/img/service-512.jpg',
      imageThumb: 'data:image/jpeg;base64,/9j/4AAQSkZJRg==',
      tag: 'servicing',
      Weight: 5,
      published: true
    })
    expect(page.signature).toBeTruthy()

    // Assert EVERY individual Job field
    const job = restored.jobs.find((j) => j.id === 'job_full_1')
    expect(job).toMatchObject({
      id: 'job_full_1',
      name: 'Brompton T Line Gold Service',
      type: 'positive',
      description: 'Customer reports slight creak on folding hinge',
      category: 'Repair',
      colorTheme: '#ed6803',
      dailyTarget: 2,
      parentId: 'job_parent_0',
      parentDependency: 'blocks',
      createdByRole: 'customer',
      shopId: 'shop_bikefix_flagship',
      shopName: 'Bikefix Flagship',
      shopPublicKey: 'pk_flagship_999',
      ownerPublicKey: 'pk_customer_111',
      bike: 'bike_full_1',
      phone: '+44 7700 900777',
      email: 'clara@example.com',
      due: '2026-12-03',
      dueAtShop: '2026-12-02 17:00',
      Booked: 't1000',
      ToDo: 't1001',
      AwaitingParts: 't1002',
      Ready: 't1003',
      status: 'Ready',
      booking: {
        status: 'accepted',
        customerDropOffTime: '2026-12-01 09:00',
        shopConfirmedTime: '2026-12-01 09:30',
        rejectionReason: '',
        shopName: 'Bikefix Flagship',
        decidedAt: now - 200,
        decidedBy: 'Marcus Owner'
      },
      sharing: {
        docId: 'share_doc_abc',
        passphrase: 'job-share-secret',
        isOwner: true,
        readOnly: false
      }
    })
    expect(job.services.length).toBe(2)
    expect(job.services[0].qty).toBe(2)
    expect(job.services[1].hours).toBe(1.5)
    expect(job.logs['2026-11-29']).toMatchObject({
      count: 1,
      note: 'Replaced hinge pin & bled brakes',
      status: 'Ready'
    })
    expect(job.chat.m1.txt).toBe('Ready for pickup at 5pm')

    // Assert ALL 4 tombstone arrays backed up
    expect(restored.deletedBikeIds).toContain('bike_del_1')
    expect(restored.deletedPartIds).toContain('part_del_1')
    expect(restored.deletedShopPageIds).toContain('sp_del_1')
    expect(restored.deletedJobIds).toContain('job_del_1')

    // Also verify 4-bucket sharded LAN sync preserves every entity & field
    const buckets = localFirst.splitPayloadIntoBuckets(originalPayload)
    const reassembled = localFirst.assembleBucketsIntoPayload(buckets)
    expect(reassembled.bikes[0].frameNumber).toBe('TI-2026-88421')
    expect(reassembled.privateParts.part_full_1.barcode).toBe('4524667999111')
    expect(reassembled.shopPages[0].image512).toBe('https://bikefix.co.uk/img/service-512.jpg')
    expect(reassembled.jobs[0].booking.shopConfirmedTime).toBe('2026-12-01 09:30')
    expect(reassembled.jobs[0].dailyTarget).toBe(2)
    expect(reassembled.jobs[0].ownerPublicKey).toBe('pk_customer_111')
  })

  it('resolves all dedicated routes (/jobs/new, /parts, /pages, /jobs/:id, /profile) with trailing-slash normalization, deep-link prefill, and role guards', async () => {
    // 1. Verify route table & trailing-slash normalization
    expect(normalizePath('/')).toBe('/')
    expect(normalizePath('/parts/')).toBe('/parts')
    expect(normalizePath('/jobs/new///')).toBe('/jobs/new')

    expect(matchRoute('/').route.name).toBe('home')
    expect(matchRoute('/bike').route).toMatchObject({
      name: 'customer-home',
      meta: { section: 'jobs' }
    })
    expect(matchRoute('/people').route).toMatchObject({
      name: 'receptionist-home',
      meta: { section: 'jobs' }
    })
    expect(matchRoute('/jobs').route.name).toBe('jobs')
    expect(matchRoute('/jobs/').route.name).toBe('jobs')
    expect(matchRoute('/jobs/new').route.name).toBe('job-new')
    expect(matchRoute('/jobs/new/').route.meta).toEqual({ section: 'new-job' })
    expect(matchRoute('/jobs/job_abc123')).toMatchObject({
      route: { name: 'job' },
      params: { id: 'job_abc123' }
    })
    expect(matchRoute('/job/job_legacy_1')).toMatchObject({
      route: { name: 'job-legacy' },
      params: { id: 'job_legacy_1' }
    })
    expect(matchRoute('/parts').route).toMatchObject({ name: 'parts', meta: { section: 'parts' } })
    expect(matchRoute('/pages').route).toMatchObject({ name: 'pages', meta: { section: 'pages' } })
    expect(matchRoute('/sync').route.name).toBe('sync')
    expect(matchRoute('/profile').route.name).toBe('profile')
    expect(matchRoute('/login').route.name).toBe('login')
    // Dynamic CMS / storefront slugs fall back to home
    expect(matchRoute('/servicing').route.name).toBe('home')
    expect(matchRoute('/repairs').route.name).toBe('home')

    localFirst.setRole('shop', { displayName: 'Bike Shop Owner', shopName: 'Test Shop' })
    const bikeHomeRoute = matchRoute('/bike').route
    const renderBikeHome = await bikeHomeRoute.load()
    const bikeHomeEl = document.createElement('div')
    const bikeHomeApp = {}
    const cleanupBikeHome = renderBikeHome(
      bikeHomeEl,
      bikeHomeApp,
      {},
      bikeHomeRoute.meta
    )
    expect(localFirst.state.role).toBe('customer')
    expect(bikeHomeApp.user.role).toBe('customer')
    expect(bikeHomeEl.querySelector('.jobs-view')).not.toBeNull()
    expect(bikeHomeEl.querySelector('[data-testid="active-role-badge"]')).toBeNull()
    expect(bikeHomeEl.querySelector('[data-testid="btn-add-bike"]')).not.toBeNull()
    bikeHomeEl.querySelector('[data-testid="btn-add-bike"]').click()
    expect(bikeHomeEl.querySelector('[data-testid="add-bike-panel"]')).not.toBeNull()
    expect(
      bikeHomeEl
        .querySelector('[data-testid="jobs-list"]')
        .compareDocumentPosition(bikeHomeEl.querySelector('[data-testid="bikes-list-section"]')) & 4
    ).toBeTruthy()
    expect(
      bikeHomeEl
        .querySelector('[data-testid="bikes-list-section"]')
        .compareDocumentPosition(bikeHomeEl.querySelector('[data-testid="add-bike-panel"]')) & 4
    ).toBeTruthy()
    cleanupBikeHome?.()

    localFirst.setRole('shop', { displayName: 'Bike Shop Owner', shopName: 'Test Shop' })
    const peopleRoute = matchRoute('/people').route
    const renderPeopleHome = await peopleRoute.load()
    const peopleHomeEl = document.createElement('div')
    const peopleHomeApp = {}
    const cleanupPeopleHome = renderPeopleHome(
      peopleHomeEl,
      peopleHomeApp,
      {},
      peopleRoute.meta
    )
    expect(localFirst.state.role).toBe('shop')
    expect(peopleHomeApp.user.role).toBe('shop')
    expect(peopleHomeEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    cleanupPeopleHome?.()

    // 2. Bike Shop Owner: /jobs/new opens Create Job directly & prefills deep-link query params
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'part_dl_1',
      title: 'Hydraulic Bleed',
      itemPrice: 12,
      labourPrice: 28,
      customerSelectable: true
    })

    const newJobEl = document.createElement('div')
    const fakeApp = {
      route: {
        name: 'job-new',
        path: '/jobs/new',
        meta: { section: 'new-job' },
        query: {
          make: 'Brompton',
          model: 'T Line',
          dropoff: '2026-12-05 09:30',
          notes: 'Rear brake spongy',
          parts: 'part_dl_1'
        }
      }
    }
    const cleanupNew = renderJobsView(newJobEl, fakeApp, {}, { section: 'new-job' })
    expect(newJobEl.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()
    expect(newJobEl.querySelector('.jobs-header')).toBeNull()
    expect(newJobEl.querySelector('h1, h2')).toBeNull()
    expect(newJobEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    expect(newJobEl.querySelector('[data-testid="bikes-list-section"]')).toBeNull()
    expect(newJobEl.querySelector('#new-bike-make').value).toBe('Brompton')
    expect(newJobEl.querySelector('#new-bike-model').value).toBe('T Line')
    expect(newJobEl.querySelector('#new-job-dropoff-time').value).toBe('2026-12-05 09:30')
    expect(newJobEl.querySelector('#new-job-notes').value).toBe('Rear brake spongy')
    expect(newJobEl.querySelector('[data-testid="new-job-staged-parts"]').textContent).toContain(
      'Hydraulic Bleed'
    )
    newJobEl.querySelector('#btn-cancel-create').click()
    expect(newJobEl.querySelector('[data-testid="create-job-panel"]')).toBeNull()
    expect(newJobEl.querySelector('.jobs-header')).not.toBeNull()
    expect(newJobEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    cleanupNew()

    // 3. Bike Shop Owner: /parts opens Parts panel & /pages opens Shop Pages panel directly
    const partsEl = document.createElement('div')
    const cleanupParts = renderJobsView(partsEl, {}, {}, { section: 'parts' })
    expect(partsEl.querySelector('[data-testid="parts-catalogue-panel"]')).not.toBeNull()
    expect(partsEl.querySelector('.jobs-title')).toBeNull()
    cleanupParts()

    const pagesEl = document.createElement('div')
    const cleanupPages = renderJobsView(pagesEl, {}, {}, { section: 'pages' })
    expect(pagesEl.querySelector('[data-testid="shop-pages-panel"]')).not.toBeNull()
    expect(pagesEl.querySelector('.jobs-title')).toBeNull()
    cleanupPages()

    // Dedicated /desk-qr route opens Desk QR as its own page (not a modal popup)
    expect(matchRoute('/desk-qr').route).toMatchObject({
      name: 'desk-qr',
      meta: { section: 'desk-qr' }
    })
    const deskQrEl = document.createElement('div')
    const cleanupDeskQr = renderJobsView(deskQrEl, {}, {}, { section: 'desk-qr' })
    await new Promise((r) => setTimeout(r, 20))
    expect(deskQrEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).not.toBeNull()
    expect(deskQrEl.querySelector('.share-modal-backdrop')).toBeNull()
    expect(deskQrEl.querySelector('.jobs-title')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="desk-checkin-qr-svg"] svg')).not.toBeNull()
    deskQrEl.querySelector('[data-testid="btn-close-desk-checkin-modal"]').click()
    expect(deskQrEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).toBeNull()
    expect(deskQrEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    cleanupDeskQr()

    // 4. Customer visiting /parts, /pages, and /desk-qr gets helpful role notices (never blank screen)
    localFirst.setRole('customer', { displayName: 'Clara' })
    const custPartsEl = document.createElement('div')
    const cleanupCustParts = renderJobsView(custPartsEl, {}, {}, { section: 'parts' })
    expect(custPartsEl.querySelector('[data-testid="parts-catalogue-panel"]')).toBeNull()
    expect(custPartsEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
    expect(custPartsEl.querySelector('a[href="/jobs/new"]')).not.toBeNull()
    cleanupCustParts()

    const custPagesEl = document.createElement('div')
    const cleanupCustPages = renderJobsView(custPagesEl, {}, {}, { section: 'pages' })
    expect(custPagesEl.querySelector('[data-testid="shop-pages-panel"]')).toBeNull()
    expect(custPagesEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
    cleanupCustPages()

    const custDeskQrEl = document.createElement('div')
    const cleanupCustDeskQr = renderJobsView(custDeskQrEl, {}, {}, { section: 'desk-qr' })
    expect(custDeskQrEl.querySelector('[data-testid="desk-checkin-qr-modal"]')).toBeNull()
    expect(custDeskQrEl.querySelector('[data-testid="route-role-notice"]')).not.toBeNull()
    cleanupCustDeskQr()
  })

  it('keeps global job-status navigation out of embedded JobsView panels', async () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_status_vis_1',
      name: 'Brompton C Line',
      status: 'ToDo'
    })

    // 1. Status categories now live in the global staff header, not inside JobsView.
    const shopJobsEl = document.createElement('div')
    const cleanupShopJobs = renderJobsView(shopJobsEl, {}, {}, { section: 'jobs' })
    expect(shopJobsEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="job-status-categories"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-status-filter]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-new-job"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-jobs-link"]')).toBeNull()

    expect(shopJobsEl.querySelector('[data-testid="btn-parts-catalogue"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-customers"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="btn-shop-pages"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="nav-profile-pill"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="active-storage-pill"]')).toBeNull()
    expect(shopJobsEl.querySelector('[data-testid="nav-options-pill"]')).toBeNull()

    // The Pages route opens directly and keeps the Jobs return link.
    const pagesEl = document.createElement('div')
    const cleanupPages = renderJobsView(pagesEl, {}, {}, { section: 'pages' })
    expect(pagesEl.querySelector('[data-testid="shop-pages-panel"]')).not.toBeNull()
    const pagesListNode = pagesEl.querySelector('[data-testid="shop-pages-list"]')
    const pagesFormNode = pagesEl.querySelector('[data-testid="shop-page-form"]')
    expect(pagesListNode).not.toBeNull()
    expect(pagesFormNode).not.toBeNull()
    expect(pagesListNode.compareDocumentPosition(pagesFormNode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(pagesEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(pagesEl.querySelector('[data-status-filter]')).toBeNull()
    expect(pagesEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    expect(pagesEl.querySelector('[data-testid="btn-new-job"]')).toBeNull()
    expect(pagesEl.querySelector('[data-testid="btn-jobs-link"]')).toBeNull()
    cleanupPages()

    cleanupShopJobs()

    // 2. Legacy staff role normalizes to Workshop and does not render duplicate status categories inside JobsView.
    localFirst.setRole('receptionist', { displayName: 'Sam Desk' })
    const recJobsEl = document.createElement('div')
    const cleanupRecJobs = renderJobsView(recJobsEl, {}, {}, { section: 'jobs' })
    expect(recJobsEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(recJobsEl.querySelector('[data-testid="job-status-categories"]')).toBeNull()
    expect(recJobsEl.querySelector('[data-status-filter]')).toBeNull()
    expect(recJobsEl.querySelector('[data-testid="jobs-list"]')).not.toBeNull()
    cleanupRecJobs()

    const recPartsEl = document.createElement('div')
    const cleanupRecParts = renderJobsView(recPartsEl, {}, {}, { section: 'parts' })
    expect(recPartsEl.querySelector('[data-testid="parts-catalogue-panel"]')).not.toBeNull()
    expect(recPartsEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(recPartsEl.querySelector('[data-status-filter]')).toBeNull()
    expect(recPartsEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    cleanupRecParts()

    const recPagesEl = document.createElement('div')
    const cleanupRecPages = renderJobsView(recPagesEl, {}, {}, { section: 'pages' })
    expect(recPagesEl.querySelector('[data-testid="shop-pages-panel"]')).not.toBeNull()
    expect(recPagesEl.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(recPagesEl.querySelector('[data-testid="jobs-list"]')).toBeNull()
    cleanupRecPages()

    // 3. Individual JobView (/job/:id) -> status pipeline IS shown
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    const jobDetailEl = document.createElement('div')
    const cleanupJobDetail = renderJobView(jobDetailEl, {}, { id: 'job_status_vis_1' })
    expect(jobDetailEl.querySelectorAll('[data-status-step]').length).toBe(7)
    cleanupJobDetail()

    // 4. Customer on /jobs/new -> there is no Initial Status dropdown (shop staff pick the
    //    queue with Save to To Do / Save to Booked) and the saved job defaults to Booked
    localFirst.setRole('customer', { displayName: 'Clara' })
    const custNewEl = document.createElement('div')
    const cleanupCustNew = renderJobsView(custNewEl, {}, {}, { section: 'new-job' })
    expect(custNewEl.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()
    expect(custNewEl.querySelector('#new-job-status')).toBeNull()
    expect(custNewEl.querySelector('[data-status-filter]')).toBeNull()
    cleanupCustNew()
  })

  it('supports unpublished draft pages stored only in the owner encrypted private blob until published', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_draft_test_1',
      title: 'Safety Check',
      itemPrice: 0,
      labourPrice: 35,
      customerSelectable: true
    })

    // 1. Owner creates 1 published page and 1 unpublished private draft via JobsView (/pages)
    const jobsEl = document.createElement('div')
    const cleanupJobs = renderJobsView(jobsEl, {}, {}, { section: 'pages' })

    // Save published page (checkbox checked by default)
    expect(jobsEl.querySelector('[data-testid="shop-page-published"]').checked).toBe(true)
    jobsEl.querySelector('#shop-page-url').value = '/'
    jobsEl.querySelector('#shop-page-title').value = 'Public Workshop Info'
    jobsEl.querySelector('#shop-page-content').value = 'Open every day!'
    jobsEl.querySelector('[data-testid="btn-save-shop-page"]').click()
    await new Promise((r) => setTimeout(r, 80))

    // Uncheck Published and save private draft page
    jobsEl.querySelector('#shop-page-url').value = '/'
    jobsEl.querySelector('#shop-page-title').value = 'Secret Winter Sale Draft'
    jobsEl.querySelector('#shop-page-content').value = 'Half-price tuneups — internal draft only!'
    jobsEl.querySelector('[data-testid="shop-page-published"]').checked = false
    jobsEl.querySelector('[data-testid="btn-save-shop-page"]').click()
    await new Promise((r) => setTimeout(r, 80))

    // /pages lists BOTH pages, clearly marking the draft as Draft (Private)
    expect(jobsEl.textContent).toContain('1 published page(s) (1 private draft)')
    expect(jobsEl.textContent).toContain('Public Workshop Info')
    expect(jobsEl.textContent).toContain('Secret Winter Sale Draft')
    expect(jobsEl.querySelector('[data-testid="shop-page-draft-badge"]')?.textContent).toContain(
      'Draft (Private)'
    )

    // 2. Public shop bundle MUST EXCLUDE the draft completely; encrypted private blob MUST INCLUDE it!
    const publicBundle = await localFirst.buildPublicShopShareBundle()
    expect(publicBundle.pages.map((p) => p.title)).toEqual(['Public Workshop Info'])
    expect(JSON.stringify(publicBundle)).not.toContain('Secret Winter Sale Draft')
    expect(JSON.stringify(publicBundle)).not.toContain('Half-price tuneups')

    const privateBundle = await localFirst.buildPrivateShopShareBundle('draft-secret-pass')
    expect(privateBundle.ciphertext).not.toContain('Secret Winter Sale Draft')
    const decryptedPrivate = await localFirst.decryptPrivateShopShareBundle(
      privateBundle,
      'draft-secret-pass',
      publicBundle.ownerPublicKey
    )
    const decryptedDraft = decryptedPrivate.shopPages.find(
      (p) => p.title === 'Secret Winter Sale Draft'
    )
    expect(decryptedDraft).toBeDefined()
    expect(decryptedDraft.published).toBe(false)

    // 3. Owner previewing their own shop on HomeView sees BOTH published and draft (marked Draft (Private))
    localFirst.setSelectedShop('shop_camden_bikefix', publicBundle.ownerPublicKey)
    const ownerHome = document.createElement('div')
    const cleanupOwnerHome = renderHomeView(ownerHome, {
      getPublicShops(cb) {
        cb([publicBundle])
        return () => {}
      }
    })
    expect(ownerHome.textContent).toContain('Public Workshop Info')
    expect(ownerHome.textContent).toContain('Secret Winter Sale Draft')
    expect(ownerHome.querySelector('[data-testid="shop-page-draft-badge"]')?.textContent).toBe(
      'Draft (Private)'
    )
    cleanupOwnerHome()

    // 4. Deep-linking /pages?edit=<draftId> pre-loads the draft into the editor (with Published unchecked)
    const draftPage = localFirst
      .getShopPages('shop_camden_bikefix', [], { includeUnpublished: true })
      .find((p) => p.title === 'Secret Winter Sale Draft')
    const editDeepLinkEl = document.createElement('div')
    const cleanupEditDeepLink = renderJobsView(
      editDeepLinkEl,
      { route: { query: { edit: draftPage.id }, meta: { section: 'pages' } } },
      {},
      { section: 'pages' }
    )
    expect(editDeepLinkEl.querySelector('#shop-page-title').value).toBe('Secret Winter Sale Draft')
    expect(editDeepLinkEl.querySelector('[data-testid="shop-page-published"]').checked).toBe(false)
    editDeepLinkEl.querySelector('#shop-page-content').value =
      'Updated internal draft — still private!'
    editDeepLinkEl.querySelector('[data-testid="btn-save-shop-page"]').click()
    await new Promise((r) => setTimeout(r, 80))
    const stillDraft = localFirst
      .getShopPages('shop_camden_bikefix', [], { includeUnpublished: true })
      .find((p) => p.id === draftPage.id)
    expect(stillDraft.published).toBe(false)
    expect(stillDraft.content).toContain('Updated internal draft')
    cleanupEditDeepLink()

    // 5. Publishing the draft via the 1-click Publish button flips published -> true & includes it in shop_public!
    jobsEl
      .querySelector(`[data-action="toggle-shop-page-published"][data-page-id="${draftPage.id}"]`)
      .click()
    await new Promise((r) => setTimeout(r, 80))

    const publicBundleAfterPublish = await localFirst.buildPublicShopShareBundle()
    expect(publicBundleAfterPublish.pages.map((p) => p.title)).toContain('Secret Winter Sale Draft')
    cleanupJobs()

    // 6. Customer viewing the pre-publish bundle NEVER sees the draft; viewing post-publish bundle DOES see it
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Dana' })
    await localFirst.applyPublicShopBundleForCustomer(publicBundle)
    const custHomeBefore = document.createElement('div')
    const cleanupCustBefore = renderHomeView(custHomeBefore, {
      getPublicShops(cb) {
        cb([publicBundle])
        return () => {}
      }
    })
    expect(custHomeBefore.textContent).toContain('Public Workshop Info')
    expect(custHomeBefore.textContent).not.toContain('Secret Winter Sale Draft')
    cleanupCustBefore()

    await localFirst.applyPublicShopBundleForCustomer(publicBundleAfterPublish)
    const custHomeAfter = document.createElement('div')
    const cleanupCustAfter = renderHomeView(custHomeAfter, {
      getPublicShops(cb) {
        cb([publicBundleAfterPublish])
        return () => {}
      }
    })
    expect(custHomeAfter.textContent).toContain('Secret Winter Sale Draft')
    cleanupCustAfter()
  })

})
