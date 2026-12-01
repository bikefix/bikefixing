// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import jsQR from 'jsqr'
import { encodeQRMatrix } from '../qr.js'
import localFirst, {
  DEFAULT_SHOP_ID,
  DEFAULT_SHOP_NAME,
  DEFAULT_SHOP_PUBLIC_KEY,
  getStatus,
  getJobPricingBreakdown,
  formatDateKey,
  generateQRCodeSVG,
  normalizeGeohash,
  encodeGeohash
} from '../localFirst.js'
import { CryptoKeys, E2EE } from '../crypto.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderRoleOnboarding } from '../views/RoleOnboarding.js'
import { renderSyncView } from '../views/SyncView.js'
import { renderHomeView } from '../views/HomeView.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput,
  lookupOfflineUkPostcode,
  formatGeohashAreaHint
} from '../postcodeLookup.js'
import { matchRoute, normalizePath } from '../router/index.js'
import {
  renderSelectedShopFooter,
  shopIdToSlug,
  slugToShopId,
  getShopStorefrontPath,
  getShopBookingPath
} from '../views/viewUtils.js'
import {
  parseAspectRatio,
  computeCropRect,
  computeTargetDimensions,
  applyGrayscaleToImageData
} from '../imageProcessor.js'
import { createLanSyncServer } from '../../scripts/lan-sync-server.js'

describe('Local-First Bikefix (Adapted from Habitual)', () => {
  beforeEach(() => {
    localFirst.clearSubscribers()
    localStorage.clear()
    CryptoKeys._cachedKeyPair = null
    localFirst.resetState()
  })

  it('prompts first-time visitors on /jobs to choose Bike Shop or Customer', () => {
    const container = document.createElement('div')
    expect(localFirst.hasRole()).toBe(false)

    renderJobsView(container, {})

    const onboarding = container.querySelector('[data-testid="role-onboarding"]')
    expect(onboarding).not.toBeNull()
    expect(onboarding.textContent).toContain('Bike Shop')
    expect(onboarding.textContent).toContain('Customer')

    // Choose "I'm a Bike Shop" -> shows Bike Shop Owner setup step before proceeding
    const nameInput = container.querySelector('#onboarding-display-name')
    nameInput.value = 'Camden Bikefix'
    container.querySelector('#btn-choose-shop').click()

    expect(localFirst.hasRole()).toBe(false)
    const shopSetup = container.querySelector('[data-testid="shop-owner-setup"]')
    expect(shopSetup).not.toBeNull()
    expect(container.querySelector('#onboarding-shop-name').value).toBe('Camden Bikefix')

    container.querySelector('#onboarding-owner-name').value = 'Alex'
    container.querySelector('#onboarding-shop-phone').value = '+44 20 7946 0001'
    container.querySelector('#onboarding-shop-geohash').value = 'gcpvj0du'
    container.querySelector('#btn-complete-shop-setup').click()

    expect(localFirst.hasRole()).toBe(true)
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
    expect(localFirst.state.profile.displayName).toBe('Alex')
    expect(localFirst.state.profile.phone).toBe('+44 20 7946 0001')
    expect(localFirst.state.profile.geohash).toBe('gcpvj0du')
    expect(localFirst.state.profile.shopId).toBe('shop_camden_bikefix')

    // Onboarding is replaced by the local-first jobs dashboard
    expect(container.querySelector('[data-testid="role-onboarding"]')).toBeNull()
    expect(container.querySelector('[data-testid="shop-owner-setup"]')).toBeNull()
    const roleBadgeBtn = container.querySelector('[data-testid="active-role-badge"]')
    expect(roleBadgeBtn.tagName).toBe('BUTTON')
    expect(roleBadgeBtn.id).toBe('btn-switch-role')
    expect(roleBadgeBtn.textContent).toContain('Bike Shop Owner')
  })

  it('allows selecting Customer role on first visit and persists locally', () => {
    const container = document.createElement('div')
    renderJobsView(container, {})

    container.querySelector('#btn-choose-customer').click()

    expect(localFirst.state.role).toBe('customer')
    const rawSaved = localStorage.getItem(localFirst.STORAGE_KEY)
    expect(rawSaved).toBeTruthy()
    const parsed = JSON.parse(rawSaved)
    expect(parsed.version).toBe(3)
    expect(parsed.role).toBe('customer')
  })

  it('creates, updates status, logs notes, and persists repair jobs 100% locally', async () => {
    const container = document.createElement('div')
    localFirst.setRole('shop', { displayName: 'Bikefix Workshop' })

    renderJobsView(container, {})

    // Open New Job form
    container.querySelector('[data-testid="btn-new-job"]').click()
    expect(container.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()

    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#new-customer-name').value = 'Sarah'
    container.querySelector('#new-service-title').value = 'Full Service'
    container.querySelector('#new-service-price').value = '85'
    container.querySelector('#new-job-notes').value = 'Replace rear brake cable'

    container.querySelector('[data-testid="btn-save-new-job"]').click()

    expect(localFirst.state.habits.length).toBe(1)
    const job = localFirst.state.habits[0]
    expect(job.name).toBe('Brompton C Line')
    expect(job.customer.name).toBe('Sarah')
    expect(job.services[0].price).toBe(85)
    expect(getStatus(job)).toBe('Booked')

    // Update status locally to Ready
    await localFirst.updateJobStatus(job.id, 'Ready', 'Bike is ready for collection')
    expect(getStatus(localFirst.state.habits[0])).toBe('Ready')

    // Render single JobView and verify details
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: job.id })
    expect(
      detailContainer.querySelector('[data-testid="job-current-status"]').textContent
    ).toBe('Ready')
    expect(detailContainer.textContent).toContain('Brompton C Line')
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

  it('separates reusable bikes from jobs and tracks both past jobs and customer bike history', async () => {
    localFirst.setRole('customer', { displayName: 'Alex' })

    // 1. Add a reusable bike
    const savedBike = await localFirst.saveBike({
      make: 'Brompton',
      model: 'C Line Explore',
      color: '#009688',
      customer: { name: 'Alex' }
    })
    expect(localFirst.state.bikes.length).toBe(1)
    expect(savedBike.id).toBeTruthy()

    // 2. Customer adds past bike history (e.g. previous maintenance done)
    await localFirst.addBikeHistoryEntry(savedBike.id, {
      date: '2026-04-12',
      title: 'Fitted Schwalbe Marathon Racer tyres',
      notes: 'Front and rear tyres + tubes'
    })

    // 3. Create two separate jobs reusing the exact same bike
    await localFirst.saveJob({
      id: 'job_spring_tuneup',
      name: 'Spring Tune-Up',
      bike: savedBike.id,
      services: [{ title: 'Gear Adjustment', price: 25, num: 1 }],
      status: 'Collected',
      createdAt: '2026-06-01'
    })

    await localFirst.saveJob({
      id: 'job_autumn_service',
      name: 'Autumn Service',
      bike: savedBike.id,
      services: [{ title: 'Brake Pads & Chain', price: 65, num: 1 }],
      status: 'ToDo',
      createdAt: '2026-11-19'
    })

    // Still only 1 reusable bike in state.bikes, linked to 2 jobs
    expect(localFirst.state.bikes.length).toBe(1)
    const bikeJobs = localFirst.getJobsForBike(savedBike.id)
    expect(bikeJobs.length).toBe(2)

    // Full bike history includes both the 2 workshop jobs and the customer's manual entry
    const fullHistory = localFirst.getBikeFullHistory(savedBike.id)
    expect(fullHistory.length).toBe(3)
    expect(fullHistory.some((h) => h.title.includes('Schwalbe Marathon Racer'))).toBe(true)
    expect(fullHistory.some((h) => h.title.includes('Gear Adjustment'))).toBe(true)
    expect(fullHistory.some((h) => h.title.includes('Brake Pads & Chain'))).toBe(true)

    // 4. Customer can also add bike history directly from the JobView UI
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_autumn_service' })
    expect(detailContainer.querySelector('[data-testid="job-bike-history-card"]')).not.toBeNull()

    detailContainer.querySelector('#job-bh-title').value = 'Oiled chain and checked hinge clamps'
    detailContainer.querySelector('#job-bh-notes').value = 'Done at home'
    detailContainer.querySelector('[data-testid="btn-job-add-bike-history"]').click()

    await new Promise((r) => setTimeout(r, 20))
    const updatedHistory = localFirst.getBikeFullHistory(savedBike.id)
    expect(updatedHistory.length).toBe(4)
    expect(
      detailContainer.querySelector('[data-testid="job-bike-history-list"]').textContent
    ).toContain('Oiled chain and checked hinge clamps')
  })

  it('enforces role-specific job visibility: Shop Owner sees all jobs, Mechanic only sees ToDo list, Customer only sees their jobs without shop filter lists', async () => {
    // Seed 3 jobs: 1 Booked (shop), 1 ToDo (shop), 1 Customer job (Ready)
    localFirst.setRole('shop', { displayName: 'Bikefix Owner' })
    await localFirst.saveJob({
      id: 'job_booked_1',
      name: 'Trek FX (Booked)',
      customer: { name: 'Other Customer' },
      createdByRole: 'shop',
      status: 'Booked'
    })
    await localFirst.saveJob({
      id: 'job_todo_1',
      name: 'Specialized Sirrus (ToDo)',
      customer: { name: 'Other Customer' },
      createdByRole: 'shop',
      status: 'ToDo'
    })
    await localFirst.saveJob({
      id: 'job_customer_own',
      name: 'Alex Brompton',
      customer: { name: 'Alex' },
      createdByRole: 'customer',
      status: 'Ready'
    })

    // 1. Bike Shop Owner sees all 3 jobs and the shop filter bar
    const shopContainer = document.createElement('div')
    renderJobsView(shopContainer, {})
    expect(shopContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).not.toBeNull()
    expect(shopContainer.querySelectorAll('.job-card').length).toBe(3)

    // 2. Mechanic ONLY sees the To-Do list (job_todo_1) and no full shop filter tabs
    localFirst.setRole('mechanic', { displayName: 'Dave Mechanic' })
    const mechContainer = document.createElement('div')
    renderJobsView(mechContainer, {})
    expect(mechContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(mechContainer.querySelector('[data-testid="mechanic-todo-banner"]')).not.toBeNull()
    const mechCards = mechContainer.querySelectorAll('.job-card')
    expect(mechCards.length).toBe(1)
    expect(mechCards[0].textContent).toContain('Specialized Sirrus (ToDo)')

    // 3. Customer does NOT see shop filter lists or other shop jobs — only their own job
    localFirst.setRole('customer', { displayName: 'Alex' })
    // Clear bikes created while in shop mode so customer only owns their job
    localFirst.state.bikes = []
    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {})
    expect(custContainer.querySelector('[data-testid="shop-jobs-filter-bar"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="mechanic-todo-banner"]')).toBeNull()
    const custCards = custContainer.querySelectorAll('.job-card')
    expect(custCards.length).toBe(1)
    expect(custCards[0].textContent).toContain('Alex Brompton')
  })

  it('manages the Parts Catalogue and adds Parts and Labour to a job with accurate pricing breakdown', async () => {
    localFirst.setRole('mechanic', { displayName: 'Dave Mechanic' })

    // 1. Add a new part to the Parts Catalogue
    const newPart = await localFirst.savePart({
      id: 'part_shimano_cassette',
      title: 'Shimano 11-Speed Cassette',
      category: 'Drivetrain',
      make: 'Shimano',
      itemPrice: 45,
      labourPrice: 20,
      cost: 24
    })
    expect(newPart.price).toBe(65)
    expect(
      localFirst.getPartsCatalogue().some((p) => p.id === 'part_shimano_cassette')
    ).toBe(true)

    // 2. Create a ToDo job and add both the catalogue part and extra workshop labour
    await localFirst.saveJob({
      id: 'job_drivetrain_overhaul',
      name: 'Canyon Endurace',
      status: 'ToDo',
      services: []
    })

    await localFirst.addJobPart('job_drivetrain_overhaul', {
      partId: 'part_shimano_cassette',
      num: 1
    })
    await localFirst.addJobLabour('job_drivetrain_overhaul', {
      title: 'Bottom Bracket Servicing & Ultrasonic Clean',
      hours: 1.5,
      rate: 40
    })

    const job = localFirst.state.habits.find((j) => j.id === 'job_drivetrain_overhaul')
    expect(job.services.length).toBe(2)

    const breakdown = getJobPricingBreakdown(job.services)
    // Part itemPrice = 45; Fitting labour (20) + 1.5h * 40 (60) = 80; Total = 125
    expect(breakdown.partsTotal).toBe(45)
    expect(breakdown.labourTotal).toBe(80)
    expect(breakdown.total).toBe(125)

    // Verify JobView renders the Parts Total, Labour Total, and Overall Total
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_drivetrain_overhaul' })
    expect(detailContainer.querySelector('[data-testid="job-parts-total"]').textContent).toBe(
      '£45.00'
    )
    expect(detailContainer.querySelector('[data-testid="job-labour-total"]').textContent).toBe(
      '£80.00'
    )
    expect(detailContainer.querySelector('[data-testid="job-overall-total"]').textContent).toBe(
      '£125.00'
    )
  })

  it('keeps the Parts Catalogue unique to each Bike Shop Owner', async () => {
    // 1. First Bike Shop Owner: Camden Bikefix
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    expect(localFirst.getActiveShopId()).toBe('shop_camden_bikefix')
    expect(localFirst.getPartsCatalogue().length).toBe(0)

    await localFirst.savePart({
      id: 'part_camden_tyre',
      title: 'Camden Custom Brompton Tanwall Tyre',
      itemPrice: 42,
      labourPrice: 15
    })
    expect(localFirst.getPartsCatalogue().length).toBe(1)
    expect(localFirst.getPartsCatalogue()[0].title).toBe('Camden Custom Brompton Tanwall Tyre')

    // 2. Second Bike Shop Owner: Soho Cycles
    localFirst.setRole('shop', { displayName: 'Soho Cycles', shopName: 'Soho Cycles' })
    expect(localFirst.getActiveShopId()).toBe('shop_soho_cycles')
    // Soho Cycles must NOT see Camden Bikefix's parts catalogue!
    expect(localFirst.getPartsCatalogue().length).toBe(0)

    await localFirst.savePart({
      id: 'part_soho_chain',
      title: 'Soho Gold Track Chain',
      itemPrice: 30,
      labourPrice: 12
    })
    expect(localFirst.getPartsCatalogue().length).toBe(1)
    expect(localFirst.getPartsCatalogue()[0].title).toBe('Soho Gold Track Chain')

    // 3. Switching back to Camden Bikefix shows only Camden Bikefix's catalogue
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    expect(localFirst.getPartsCatalogue().length).toBe(1)
    expect(localFirst.getPartsCatalogue()[0].title).toBe('Camden Custom Brompton Tanwall Tyre')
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
    expect(localStorage.getItem('habitual_storage_engine')).toBe('indexedDB')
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
      expect(localStorage.getItem('habitual_storage_engine')).toBe('indexedDB')

      // Verify Local Storage Engine controls/labels are hidden from the user in both LoginView & JobsView
      const loginContainer = document.createElement('div')
      renderLoginView(loginContainer, {})
      expect(loginContainer.querySelector('#btn-engine-ls')).toBeNull()
      expect(loginContainer.querySelector('#btn-engine-idb')).toBeNull()
      expect(loginContainer.textContent).not.toContain('Local Storage Engine')

      const jobsContainer = document.createElement('div')
      renderJobsView(jobsContainer, {})
      const pill = jobsContainer.querySelector('[data-testid="active-storage-pill"]')
      expect(pill).not.toBeNull()
      expect(pill.textContent).not.toContain('indexedDB')
      expect(pill.textContent).not.toContain('localStorage')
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
      localStorage.setItem('habitual_firestore_share_mode', 'true')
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

  it('notifies job participants (and dispatches to pluggable MMS/SMS transport adapters) only when a message from a DIFFERENT public key is posted', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })

    // Generate two distinct ECDSA P-256 keypairs: Shop Keypair (local device) & Customer Keypair (remote sender)
    const shopKp = await CryptoKeys.getOrCreateUserKeyPair()
    localFirst.CLIENT_ID = shopKp.publicKeyBase64

    const rawCustomerKeyPair = await crypto.subtle.generateKey(
      { name: 'ECDSA', namedCurve: 'P-256' },
      true,
      ['sign', 'verify']
    )
    const customerSpki = await crypto.subtle.exportKey('spki', rawCustomerKeyPair.publicKey)
    const customerPubKeyBase64 = CryptoKeys.arrayBufferToBase64(customerSpki)

    const docId = 'share_doc_chat_notify_1'
    const passphrase = 'ChatSharedPassword99'

    await localFirst.saveJob({
      id: 'job_notify_1',
      name: 'Surly Long Haul Trucker',
      status: 'ToDo',
      customer: { name: 'Sarah Connor', phone: '+447700900555', email: 'sarah@example.com' },
      phone: '+447700900555',
      email: 'sarah@example.com',
      sharing: {
        enabled: true,
        docId,
        collection: docId,
        password: passphrase,
        ownerPublicKey: shopKp.publicKeyBase64,
        allowedPublicKeys: [shopKp.publicKeyBase64, customerPubKeyBase64],
        enableChat: true
      }
    })

    // Register a pluggable future MMS / SMS gateway adapter
    const mmsDeliveries = []
    localFirst.registerNotificationAdapter('mms_gateway', (notification) => {
      mmsDeliveries.push({
        to: notification.mmsPayload.to,
        body: notification.mmsPayload.body,
        writerPublicKey: notification.writerPublicKey,
        jobId: notification.jobId
      })
      return Promise.resolve({ adapter: 'mms_gateway', delivered: true })
    })

    const inAppEvents = []
    const unsubEvents = localFirst.subscribe((detail) => {
      if (detail && detail.type === 'job_message_notification') {
        inAppEvents.push(detail.notification)
      }
    })

    let chatSnapshotCallback = null
    const initSpy = vi.spyOn(localFirst.SyncTargets.Firestore, 'init').mockImplementation(() => {
      localFirst.SyncTargets.Firestore.db = {
        collection: (colName) => {
          if (colName === 'job_chats') {
            return {
              doc: () => ({
                collection: () => ({
                  onSnapshot: (cb) => {
                    chatSnapshotCallback = cb
                    return () => {}
                  }
                })
              })
            }
          }
          return {
            doc: () => ({
              onSnapshot: () => () => {}
            })
          }
        }
      }
      return Promise.resolve(localFirst.SyncTargets.Firestore.db)
    })

    try {
      const unsubChat = localFirst.SyncTargets.Firestore.subscribeToSharedHabitMessages(
        docId,
        passphrase
      )
      await new Promise((r) => setTimeout(r, 20))
      expect(chatSnapshotCallback).not.toBeNull()

      // 1. Message posted by the SAME public key (shopKp.publicKeyBase64) -> MUST NOT trigger a notification
      const selfMsgId = 'msg_self_1'
      const selfCipher = await CryptoKeys.encryptChatMessage(
        {
          text: 'We have ordered your new touring tyres.',
          senderName: 'Camden Bikefix',
          senderRole: 'shop',
          senderPublicKey: shopKp.publicKeyBase64,
          timestamp: Date.now()
        },
        passphrase
      )
      const selfSig = await CryptoKeys.signPayload(
        shopKp.privateKey,
        `${docId}:${selfMsgId}:${selfCipher}`
      )

      // 2. Message posted by a DIFFERENT public key (customerPubKeyBase64) -> MUST trigger notification & MMS adapter
      const remoteMsgId = 'msg_customer_2'
      const remoteCipher = await CryptoKeys.encryptChatMessage(
        {
          text: 'Great, please also fit new mudguards while it is in the stand!',
          senderName: 'Sarah Connor',
          senderRole: 'customer',
          senderPublicKey: customerPubKeyBase64,
          timestamp: Date.now() + 1000
        },
        passphrase
      )
      const remoteSig = await CryptoKeys.signPayload(
        rawCustomerKeyPair.privateKey,
        `${docId}:${remoteMsgId}:${remoteCipher}`
      )

      chatSnapshotCallback({
        docs: [
          {
            id: selfMsgId,
            data: () => ({
              docId,
              msgId: selfMsgId,
              ciphertext: selfCipher,
              writerPublicKey: shopKp.publicKeyBase64,
              signature: selfSig,
              timestamp: Date.now()
            })
          },
          {
            id: remoteMsgId,
            data: () => ({
              docId,
              msgId: remoteMsgId,
              ciphertext: remoteCipher,
              writerPublicKey: customerPubKeyBase64,
              signature: remoteSig,
              timestamp: Date.now() + 1000
            })
          }
        ]
      })

      await new Promise((r) => setTimeout(r, 120))

      // Only the message from the DIFFERENT public key triggered a notification
      expect(inAppEvents.length).toBe(1)
      expect(inAppEvents[0].msgId).toBe(remoteMsgId)
      expect(inAppEvents[0].writerPublicKey).toBe(customerPubKeyBase64)
      expect(inAppEvents[0].senderName).toBe('Sarah Connor')
      expect(inAppEvents[0].text).toContain('fit new mudguards')

      // Verify pluggable MMS gateway adapter received the pre-formatted phone payload
      expect(mmsDeliveries.length).toBe(1)
      expect(mmsDeliveries[0].to).toBe('+447700900555')
      expect(mmsDeliveries[0].body).toContain('[Surly Long Haul Trucker] Sarah Connor:')
      expect(mmsDeliveries[0].writerPublicKey).toBe(customerPubKeyBase64)

      // 3. Re-receiving the exact same snapshot does NOT duplicate notifications
      chatSnapshotCallback({
        docs: [
          {
            id: remoteMsgId,
            data: () => ({
              docId,
              msgId: remoteMsgId,
              ciphertext: remoteCipher,
              writerPublicKey: customerPubKeyBase64,
              signature: remoteSig,
              timestamp: Date.now() + 1000
            })
          }
        ]
      })
      await new Promise((r) => setTimeout(r, 80))
      expect(inAppEvents.length).toBe(1)
      expect(mmsDeliveries.length).toBe(1)

      unsubChat()
    } finally {
      unsubEvents()
      localFirst.unregisterNotificationAdapter('mms_gateway')
      initSpy.mockRestore()
    }
  })

  // --- PORTED HABITUAL CORE & CRYPTO/SYNC TESTS + BIKEFIX EXTENSION TESTS ---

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

  it('[Habitual Feature 37] tombstones deleted jobs, bikes, and parts and propagates deletions across devices via mergeStatePayloads', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })

    await localFirst.saveBike({ id: 'bike_del_1', make: 'Trek', model: 'FX3' })
    await localFirst.saveBike({ id: 'bike_keep_2', make: 'Brompton', model: 'P Line' })

    await localFirst.savePart({ id: 'part_del_1', title: 'Old Rim Tape', itemPrice: 4 })
    await localFirst.savePart({ id: 'part_keep_2', title: 'SwissStop Pads', itemPrice: 22 })

    await localFirst.saveJob({ id: 'job_del_1', name: 'Trek FX3 Tune', status: 'ToDo' })
    await localFirst.saveJob({ id: 'job_keep_2', name: 'Brompton P Line Tune', status: 'ToDo' })

    // Delete 1 bike, 1 part, and 1 job on Device A
    localFirst.deleteBike('bike_del_1')
    localFirst.deletePart('part_del_1')
    localFirst.deleteJob('job_del_1')

    expect(localFirst.state.deletedBikeIds).toContain('bike_del_1')
    expect(localFirst.state.deletedPartIds).toContain('part_del_1')
    expect(localFirst.state.deletedHabitIds).toContain('job_del_1')

    // Device B still has all 2 bikes, 2 parts, and 2 jobs in its local state
    const deviceBPayload = {
      bikes: [
        { id: 'bike_del_1', make: 'Trek', model: 'FX3' },
        { id: 'bike_keep_2', make: 'Brompton', model: 'P Line' }
      ],
      parts: [
        { id: 'part_del_1', title: 'Old Rim Tape', shopId: 'shop_camden_bikefix', itemPrice: 4 },
        { id: 'part_keep_2', title: 'SwissStop Pads', shopId: 'shop_camden_bikefix', itemPrice: 22 }
      ],
      habits: [
        { id: 'job_del_1', name: 'Trek FX3 Tune', status: 'ToDo' },
        { id: 'job_keep_2', name: 'Brompton P Line Tune', status: 'ToDo' }
      ],
      deletedBikeIds: [],
      deletedPartIds: [],
      deletedHabitIds: []
    }

    const deviceAPayload = localFirst.getPayloadFromState()
    const merged = localFirst.mergeStatePayloads(deviceBPayload, deviceAPayload)

    expect(merged.bikes.map((b) => b.id)).toEqual(['bike_keep_2'])
    expect(merged.parts.map((p) => p.id)).toEqual(['part_keep_2'])
    expect(merged.jobs.map((h) => h.id)).toEqual(['job_keep_2'])
    expect(merged.deletedBikeIds).toContain('bike_del_1')
    expect(merged.deletedPartIds).toContain('part_del_1')
    expect(merged.deletedJobIds).toContain('job_del_1')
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

    const initSpy = vi.spyOn(localFirst.SyncTargets.Firestore, 'init').mockImplementation(() => {
      localFirst.SyncTargets.Firestore.db = {
        collection: (colName) => ({
          doc: () => ({
            get: () => {
              if (colName === 'job_invites') {
                return Promise.resolve({
                  exists: Boolean(inviteDoc),
                  data: () => inviteDoc
                })
              }
              return Promise.resolve({
                exists: true,
                data: () => shareDoc
              })
            },
            set: (data, opts) => {
              if (colName === 'job_invites') {
                inviteDoc = opts && opts.merge ? { ...(inviteDoc || {}), ...data } : { ...data }
              } else if (colName === 'shared_jobs') {
                shareDoc = opts && opts.merge ? { ...(shareDoc || {}), ...data } : { ...data }
              }
              return Promise.resolve()
            }
          })
        })
      }
      return Promise.resolve(localFirst.SyncTargets.Firestore.db)
    })

    try {
      // 1. Owner creates a signed single-use invite token
      const inviteRes = await localFirst.SyncTargets.Firestore.createShareInviteToken(
        docId,
        'InvitePass123'
      )
      expect(inviteRes.token.startsWith('inv_')).toBe(true)
      expect(inviteRes.url).toContain('#share-invite?')
      expect(inviteRes.url).toContain(`col=${docId}`)
      expect(inviteDoc.used).toBe(false)

      // 2. Second device (Mechanic) generates its own keypair and redeems the invite token
      localStorage.removeItem('habitual_ec_keypair')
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
      initSpy.mockRestore()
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

  it('[Bikefix + Habitual] includes Shop Parts Catalogue and Bike Record inside shared job payloads so recipients can view bike history and parts', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })

    const bike = await localFirst.saveBike({
      id: 'bike_shared_payload_1',
      make: 'Omnium',
      model: 'Cargo V3',
      color: '#EF6C00',
      history: [{ id: 'bh_1', date: '2026-01-10', title: 'Steering rod bearing greased' }]
    })

    await localFirst.savePart({
      id: 'part_omnium_kickstand',
      title: 'Omnium Heavy Duty Kickstand',
      itemPrice: 55,
      labourPrice: 15
    })

    await localFirst.saveJob({
      id: 'job_omnium_1',
      name: 'Omnium Cargo V3 Service',
      bike: bike.id,
      status: 'ToDo',
      services: []
    })

    const savedJobObj = localFirst.state.habits.find((h) => h.id === 'job_omnium_1')
    const perJobPayload = localFirst.getPerJobPayload(savedJobObj)
    expect(perJobPayload.shopId).toBe('shop_camden_bikefix')
    expect(perJobPayload.bikeRecord).not.toBeNull()
    expect(perJobPayload.bikeRecord.make).toBe('Omnium')
    expect(perJobPayload.bikeRecord.history.length).toBe(1)
    expect(Array.isArray(perJobPayload.shopPartsCatalogue)).toBe(true)
    expect(
      perJobPayload.shopPartsCatalogue.some((p) => p.title === 'Omnium Heavy Duty Kickstand')
    ).toBe(true)

    // Formatting helper check from Habitual Feature 1
    expect(formatDateKey(new Date(2026, 0, 5))).toBe('2026-01-05')
  })

  it('supports Receptionist mode focusing on bikes currently in the shop, prioritizing finished (Ready) bikes and providing front-desk handover', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })

    // Create 5 jobs across various states (including Collected and filed which have left the shop)
    await localFirst.saveJob({
      id: 'job_rec_todo',
      name: 'Trek Domane (In Workshop)',
      status: 'ToDo',
      customer: { name: 'Ben', phone: '07700111222' },
      phone: '07700111222',
      services: [{ title: 'Gear Tune', price: 35, num: 1 }]
    })
    await localFirst.saveJob({
      id: 'job_rec_awaiting_parts',
      name: 'Specialized Allez (Waiting Parts)',
      status: 'AwaitingParts',
      customer: { name: 'Chloe', phone: '07700333444' },
      phone: '07700333444',
      services: [{ title: 'Derailleur Hanger', price: 28, num: 1 }]
    })
    await localFirst.saveJob({
      id: 'job_rec_ready',
      name: 'Brompton C Line (Finished)',
      status: 'Ready',
      customer: { name: 'Alice Smith', phone: '07700999888' },
      phone: '07700999888',
      services: [{ title: 'Full Annual Service', price: 85, num: 1 }]
    })
    await localFirst.saveJob({
      id: 'job_rec_collected',
      name: 'Giant Escape (Already Collected)',
      status: 'Collected',
      customer: { name: 'Dan', phone: '07700555666' }
    })
    await localFirst.saveJob({
      id: 'job_rec_filed',
      name: 'Raleigh Classic (Archived)',
      status: 'filed',
      customer: { name: 'Eve', phone: '07700777888' }
    })

    // Switch to Receptionist mode
    localFirst.setRole('receptionist', { displayName: 'Sam Reception' })
    expect(localFirst.state.role).toBe('receptionist')

    // 1. Verify getVisibleJobsForRole('receptionist') only returns bikes STILL IN THE SHOP
    //    (excludes 'Collected' and 'filed') and orders finished 'Ready' bikes first
    const visibleToReceptionist = localFirst.getVisibleJobsForRole()
    expect(visibleToReceptionist.length).toBe(3)
    expect(visibleToReceptionist.map((j) => j.id)).toEqual([
      'job_rec_ready',
      'job_rec_awaiting_parts',
      'job_rec_todo'
    ])

    const summary = localFirst.getReceptionistInShopSummary()
    expect(summary.totalInShop).toBe(3)
    expect(summary.Ready).toBe(1)
    expect(summary.AwaitingParts).toBe(1)
    expect(summary.ToDo).toBe(1)

    // 2. Render /jobs in Receptionist mode and verify front-desk summary counts & cards
    const container = document.createElement('div')
    renderJobsView(container, {})

    expect(container.querySelector('[data-testid="active-role-badge"]').textContent).toContain(
      'Receptionist (Sam Reception)'
    )
    expect(container.querySelector('[data-testid="receptionist-inshop-panel"]')).not.toBeNull()
    expect(
      container.querySelector('[data-testid="receptionist-total-inshop"]').textContent
    ).toBe('3')
    expect(
      container.querySelector('[data-testid="receptionist-ready-count"]').textContent
    ).toBe('1')

    const renderedCards = container.querySelectorAll('.job-card')
    expect(renderedCards.length).toBe(3)
    // First card is the finished Ready Brompton with customer name, phone, and handover button
    expect(renderedCards[0].textContent).toContain('Brompton C Line (Finished)')
    expect(renderedCards[0].textContent).toContain('Ready')
    expect(renderedCards[0].textContent).toContain('Alice Smith')
    expect(renderedCards[0].textContent).toContain('07700999888')

    // 3. Receptionist clicks "Hand Over & Mark Collected" when Alice picks up her finished bike
    const handoverBtn = container.querySelector('[data-testid="btn-mark-collected-job_rec_ready"]')
    expect(handoverBtn).not.toBeNull()
    handoverBtn.click()

    // Bike is now marked Collected and no longer appears in the "Bikes Currently in Shop" list
    const updatedJob = localFirst.state.habits.find((j) => j.id === 'job_rec_ready')
    expect(getStatus(updatedJob)).toBe('Collected')
    expect(localFirst.getVisibleJobsForRole().length).toBe(2)
    expect(
      container.querySelector('[data-testid="receptionist-total-inshop"]').textContent
    ).toBe('2')
    expect(
      container.querySelector('[data-testid="receptionist-ready-count"]').textContent
    ).toBe('0')
  })

  it('shows the simplified Parts panel to all bike shop staff (shop, mechanic, receptionist) and hides it from customers', () => {
    const staffRoles = ['shop', 'mechanic', 'receptionist']

    for (const role of staffRoles) {
      localFirst.setRole(role, { displayName: `Staff (${role})` })
      const c = document.createElement('div')
      renderJobsView(c, {})
      const btn = c.querySelector('[data-testid="btn-parts-catalogue"]')
      expect(btn).not.toBeNull()
      expect(btn.textContent.trim()).toContain('Parts (')

      btn.click()
      const panel = c.querySelector('[data-testid="parts-catalogue-panel"]')
      expect(panel).not.toBeNull()
      expect(panel.textContent).toContain('Bike Shop Staff Only')
    }

    localFirst.setRole('customer', { displayName: 'Alice Customer' })
    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {})
    expect(custContainer.querySelector('[data-testid="btn-parts-catalogue"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="parts-catalogue-panel"]')).toBeNull()
  })

  it('stores phone number on a bicycle, links it to the job when completed, and puts customer name & phone at top for receptionist Add Job', () => {
    localFirst.setRole('receptionist', { displayName: 'Sam Reception' })
    const container = document.createElement('div')
    renderJobsView(container, {})

    // 1. Open Add Bike form and save a bike with a phone number
    container.querySelector('#btn-toggle-add-bike').click()
    container.querySelector('#bike-form-make').value = 'Brompton'
    container.querySelector('#bike-form-model').value = 'P Line'
    container.querySelector('#bike-form-owner').value = 'Taylor Swift'
    container.querySelector('#bike-form-phone').value = '+44 7700 900456'
    container.querySelector('#btn-save-bike').click()

    const savedBike = localFirst.state.bikes.find((b) => b.make === 'Brompton' && b.model === 'P Line')
    expect(savedBike).toBeDefined()
    expect(savedBike.phone).toBe('+44 7700 900456')
    expect(savedBike.customer.phone).toBe('+44 7700 900456')

    // Saved bike card shows the phone number
    const bikesPanel = container.querySelector('[data-testid="bikes-list-section"]')
    expect(bikesPanel.textContent).toContain('+44 7700 900456')

    // 2. Open Add Job form in receptionist mode and verify Customer Name & Phone are the top fields
    container.querySelector('#btn-toggle-create').click()
    const createPanel = container.querySelector('[data-testid="create-job-panel"]')
    const topFields = createPanel.querySelector('[data-testid="receptionist-top-customer-fields"]')
    expect(topFields).not.toBeNull()
    const inputs = Array.from(createPanel.querySelectorAll('input, select'))
    const nameIdx = inputs.findIndex((el) => el.id === 'new-customer-name')
    const phoneIdx = inputs.findIndex((el) => el.id === 'new-customer-phone')
    const makeIdx = inputs.findIndex((el) => el.id === 'new-bike-make')
    expect(nameIdx).toBeGreaterThanOrEqual(0)
    expect(phoneIdx).toBeGreaterThan(nameIdx)
    expect(phoneIdx).toBeLessThan(makeIdx)

    // 3. Create a job linked to that bike WITHOUT a phone number on the job itself
    localFirst.saveHabit({
      id: 'job_link_phone_1',
      bike: savedBike.id,
      theBike: { id: savedBike.id, make: 'Brompton', model: 'P Line', color: savedBike.color },
      customer: { name: 'Taylor Swift', phone: '', email: '' },
      phone: '',
      status: 'Booked',
      Booked: 'hash_booked',
      services: [{ id: 's1', title: 'Gear Tune', price: 30 }]
    })
    // Also clear phone directly on job to test completion-time linking explicitly
    const job = localFirst.state.habits.find((j) => j.id === 'job_link_phone_1')
    expect(job).toBeDefined()
    job.phone = ''
    if (job.customer) job.customer.phone = ''

    // 4. Complete the job (mark Ready) -> bicycle's phone number is linked to the job
    localFirst.updateJobStatus('job_link_phone_1', 'Ready', 'All tuned up')
    const completedJob = localFirst.state.habits.find((j) => j.id === 'job_link_phone_1')
    expect(completedJob.phone).toBe('+44 7700 900456')
    expect(completedJob.customer.phone).toBe('+44 7700 900456')

    // Re-render receptionist view and verify the phone badge appears on the finished job card
    renderJobsView(container, {})
    const phoneBadge = container.querySelector('[data-job-id="job_link_phone_1"] [data-testid="job-phone-badge"]')
    expect(phoneBadge).not.toBeNull()
    expect(phoneBadge.textContent).toContain('+44 7700 900456')
  })

  it('imports parts and services from CSV with quoted fields, escaped quotes, NaN prices, and empty placeholder rows', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Cycle Hub' })

    const sampleCsv = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode',
      '2D82A8F3,Transmission  - Rear Mech,Shimano,XTR Rear Mech M970SGS,15.75,74.95,0,,0,MAD72D8X,,,,',
      '45D90873,Transmission - Front Mech,Shimano,"XT, 28.6",9.9,20,0,,0,MAD72D8X,,,,',
      'FG1AGR2SD,Recumbent - HP - Suspension,HP Velotechnik,"Susp.fork Grind 1""AH bl disc  ",133.61,127,0,,0,HPVELO141,FG1AGR2SD,,,',
      'HABKND,Recumbent - HP -E Bike,HP Velotechnik,Retrofit-kit Neodrives        ,2344.54,NaN,0,,0,HPVELO146,HABKND,,,',
      '2C8057BN,Brake Service,Bleed Hydraulic Brake (one),,0,0,30,"<p>Hydraulic brakes, ""fresh"" fluid.</p>",5.5,,,,,',
      '1NJrRa7gMWA2YRlCYJfy,,,,0,0,0,,0,,,,,',
      'E3LCKsysj0wZ9rqVqdkk,Brakes - Disc Rotor - 160 center lock,,,0,0,0,,0,,,,,'
    ].join('\r\n')

    const res = localFirst.importPartsFromCsv(sampleCsv)
    expect(res.importedCount).toBe(5)
    expect(res.updatedCount).toBe(0)
    expect(res.skippedCount).toBe(2)

    const frontMech = localFirst.getPart('45D90873')
    expect(frontMech).not.toBeNull()
    expect(frontMech.title).toBe('XT, 28.6')
    expect(frontMech.make).toBe('Shimano')
    expect(frontMech.cost).toBe(9.9)
    expect(frontMech.itemPrice).toBe(20)
    expect(frontMech.supplierId).toBe('MAD72D8X')

    const fork = localFirst.getPart('FG1AGR2SD')
    expect(fork.title).toBe('Susp.fork Grind 1"AH bl disc')
    expect(fork.supplierPartNo).toBe('FG1AGR2SD')

    const ebikeKit = localFirst.getPart('HABKND')
    expect(ebikeKit.itemPrice).toBe(0) // NaN sanitized to 0

    const bleedService = localFirst.getPart('2C8057BN')
    expect(bleedService.title).toBe('Bleed Hydraulic Brake (one)')
    expect(bleedService.make).toBe('')
    expect(bleedService.labourPrice).toBe(30)
    expect(bleedService.price).toBe(30)
    expect(bleedService.weight).toBe(5.5)
    expect(bleedService.jobDescription).toBe('Hydraulic brakes, "fresh" fluid.')
    expect(bleedService.customerSelectable).toBe(true)

    // Re-importing the same CSV updates existing records instead of duplicating
    const reimport = localFirst.importPartsFromCsv(sampleCsv)
    expect(reimport.importedCount).toBe(0)
    expect(reimport.updatedCount).toBe(5)
    expect(localFirst.getPartsCatalogue().length).toBe(5)

    // Verify UI Import CSV button + file input in Parts panel
    const container = document.createElement('div')
    renderJobsView(container, {})
    container.querySelector('[data-testid="btn-parts-catalogue"]').click()
    const fileInput = container.querySelector('[data-testid="parts-csv-file"]')
    const importBtn = container.querySelector('[data-testid="btn-import-parts-csv"]')
    expect(importBtn).not.toBeNull()
    expect(fileInput).not.toBeNull()

    const mockFile = { text: async () => sampleCsv }
    Object.defineProperty(fileInput, 'files', { value: [mockFile], configurable: true })
    fileInput.dispatchEvent(new Event('change'))
    await new Promise((r) => setTimeout(r, 10))
    expect(container.querySelector('[data-testid="parts-catalogue-table"]').textContent).toContain('XTR Rear Mech M970SGS')
  })

  it('allows editing bikes, parts, and jobs inline from JobsView', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Cycle Hub' })

    // Seed a bike, a part, and a job
    const bike = await localFirst.saveBike({
      id: 'bike_edit_1',
      make: 'Trek',
      model: 'FX 2',
      color: '#33B679',
      phone: '07700900111',
      notes: 'Original notes',
      customer: { name: 'Chris', phone: '07700900111', email: '' }
    })

    const part = await localFirst.savePart({
      id: 'part_edit_1',
      title: 'Brake Cable',
      category: 'Brakes',
      make: 'Shimano',
      itemPrice: 5,
      labourPrice: 10,
      cost: 2
    })

    localFirst.saveHabit({
      id: 'job_edit_1',
      bike: bike.id,
      theBike: { id: bike.id, make: 'Trek', model: 'FX 2', color: '#33B679' },
      customer: { name: 'Chris', phone: '07700900111', email: '' },
      phone: '07700900111',
      description: 'Front brake loose',
      status: 'Booked',
      Booked: 'h1',
      services: [{ id: 's1', title: 'Brake Tune', price: 20 }]
    })

    const container = document.createElement('div')
    renderJobsView(container, {})

    // 1. Edit Bike
    container.querySelector(`[data-testid="btn-edit-bike-${bike.id}"]`).click()
    expect(container.querySelector(`[data-testid="edit-bike-form-${bike.id}"]`)).not.toBeNull()
    container.querySelector(`#edit-bike-model-${bike.id}`).value = 'FX 3 Disc'
    container.querySelector(`#edit-bike-phone-${bike.id}`).value = '07700900222'
    container.querySelector(`#edit-bike-notes-${bike.id}`).value = 'Updated notes'
    container.querySelector(`[data-testid="btn-save-edit-bike-${bike.id}"]`).click()

    const updatedBike = localFirst.getBike(bike.id)
    expect(updatedBike.model).toBe('FX 3 Disc')
    expect(updatedBike.phone).toBe('07700900222')
    expect(updatedBike.notes).toBe('Updated notes')

    // 2. Edit Part
    container.querySelector('[data-testid="btn-parts-catalogue"]').click()
    container.querySelector(`[data-testid="btn-edit-part-${part.id}"]`).click()
    expect(container.querySelector('#cat-part-title').value).toBe('Brake Cable')
    container.querySelector('#cat-part-title').value = 'Stainless Brake Cable'
    container.querySelector('#cat-part-item-price').value = '8'
    container.querySelector('#cat-part-labour-price').value = '15'
    container.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 10))

    const updatedPart = localFirst.getPart(part.id)
    expect(updatedPart.title).toBe('Stainless Brake Cable')
    expect(updatedPart.itemPrice).toBe(8)
    expect(updatedPart.labourPrice).toBe(15)
    expect(updatedPart.price).toBe(23)

    // 3. Edit Job
    container.querySelector('[data-testid="btn-parts-catalogue"]').click() // close parts panel
    container.querySelector('[data-testid="btn-edit-job-job_edit_1"]').click()
    expect(container.querySelector('[data-testid="edit-job-form-job_edit_1"]')).not.toBeNull()
    container.querySelector('#edit-job-customer-name-job_edit_1').value = 'Chris Evans'
    container.querySelector('#edit-job-customer-phone-job_edit_1').value = '07700900333'
    container.querySelector('#edit-job-notes-job_edit_1').value = 'Replace front & rear brake cables'
    container.querySelector('#edit-job-status-job_edit_1').value = 'Ready'
    container.querySelector('[data-testid="btn-save-edit-job-job_edit_1"]').click()

    const updatedJob = localFirst.state.habits.find((h) => h.id === 'job_edit_1')
    expect(updatedJob.customer.name).toBe('Chris Evans')
    expect(updatedJob.phone).toBe('07700900333')
    expect(updatedJob.description).toBe('Replace front & rear brake cables')
    expect(getStatus(updatedJob)).toBe('Ready')
  })

  it('filters parts in the Parts panel using the parts search input', async () => {
    localFirst.setRole('shop', { displayName: 'Workshop Owner', shopName: 'Cycle Hub' })
    await localFirst.savePart({
      id: 'part_s1',
      title: 'XTR Rear Mech M970SGS',
      category: 'Transmission - Rear Mech',
      make: 'Shimano',
      supplierPartNo: 'RDM970SGS',
      itemPrice: 74.95,
      labourPrice: 15
    })
    await localFirst.savePart({
      id: 'part_s2',
      title: 'Marathon Plus 700 x 35',
      category: 'Tyres - 622',
      make: 'Schwalbe',
      supplierPartNo: 'BOH311',
      itemPrice: 42,
      labourPrice: 10
    })

    const container = document.createElement('div')
    renderJobsView(container, {})
    container.querySelector('[data-testid="btn-parts-catalogue"]').click()

    const searchInput = container.querySelector('[data-testid="parts-search-input"]')
    expect(searchInput).not.toBeNull()
    expect(container.querySelectorAll('[data-catalogue-part-id]').length).toBe(2)

    // Filter by make
    searchInput.value = 'Schwalbe'
    searchInput.dispatchEvent(new Event('input'))
    let rows = container.querySelectorAll('[data-catalogue-part-id]')
    expect(rows.length).toBe(1)
    expect(rows[0].getAttribute('data-catalogue-part-id')).toBe('part_s2')

    // Filter by supplier part no
    const searchInput2 = container.querySelector('[data-testid="parts-search-input"]')
    searchInput2.value = 'RDM970SGS'
    searchInput2.dispatchEvent(new Event('input'))
    rows = container.querySelectorAll('[data-catalogue-part-id]')
    expect(rows.length).toBe(1)
    expect(rows[0].getAttribute('data-catalogue-part-id')).toBe('part_s1')
  })

  it('supports shop 8-character geohash location picker via inline Leaflet OpenStreetMap', () => {
    expect(normalizeGeohash('https://geohash.softeng.co/gcpvj0du6q')).toBe('gcpvj0du')
    expect(normalizeGeohash('GCPVJ0DU9999')).toBe('gcpvj0du')
    expect(encodeGeohash(51.5074, -0.1278, 8)).toBe('gcpvj0du')

    localFirst.setRole('shop', { displayName: 'Camden Bikefix' })
    const container = document.createElement('div')
    renderLoginView(container, {})

    const geohashInput = container.querySelector('[data-testid="input-shop-geohash"]')
    const mapBtn = container.querySelector('[data-testid="btn-open-geohash-map"]')
    expect(geohashInput).not.toBeNull()
    expect(mapBtn).not.toBeNull()

    // Click map icon to open inline Leaflet map
    mapBtn.click()
    const mapEl = container.querySelector('[data-testid="geohash-leaflet-map"]')
    expect(mapEl).not.toBeNull()
    expect(typeof mapEl._pickLatLng).toBe('function')

    // Click / pick Camden, London coordinates on the map -> fills 8-char geohash
    const picked = mapEl._pickLatLng(51.539, -0.1426)
    expect(picked).toHaveLength(8)
    expect(container.querySelector('[data-testid="input-shop-geohash"]').value).toBe(picked)

    // Save profile and verify 8-character geohash is persisted
    container.querySelector('#btn-save-profile').click()
    expect(localFirst.state.profile.geohash).toBe(picked)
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

    // 2. Printable Frame Tag & Customer Receipt on JobView
    const printSpy = vi.spyOn(window, 'print').mockImplementation(() => {})
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_print_1' })

    // Print Frame Tag
    detailContainer.querySelector('[data-testid="btn-print-tag"]').click()
    let sheet = detailContainer.querySelector('[data-testid="print-ticket-sheet"]')
    expect(sheet).not.toBeNull()
    expect(sheet.getAttribute('data-print-mode')).toBe('tag')
    expect(sheet.textContent).toContain('Frame Tag')
    expect(sheet.textContent).toContain('Brompton C Line')
    expect(sheet.textContent).toContain('+44 7700 900123')
    expect(printSpy).toHaveBeenCalledTimes(1)

    // Print Customer Receipt
    detailContainer.querySelector('[data-testid="btn-print-receipt"]').click()
    sheet = detailContainer.querySelector('[data-testid="print-ticket-sheet"]')
    expect(sheet.getAttribute('data-print-mode')).toBe('receipt')
    expect(sheet.textContent).toContain('Customer Receipt')
    expect(sheet.textContent).toContain('KMC X9 Chain')
    expect(sheet.textContent).toContain('55.00')
    expect(printSpy).toHaveBeenCalledTimes(2)
    printSpy.mockRestore()
  })

  it('includes valid PWA manifest, offline service worker, and index.html manifest link', async () => {
    const fs = await import('node:fs')
    const path = await import('node:path')
    const root = process.cwd()

    const manifestRaw = fs.readFileSync(path.join(root, 'public', 'manifest.webmanifest'), 'utf8')
    const manifest = JSON.parse(manifestRaw)
    expect(manifest.short_name).toBe('Bikefix')
    expect(manifest.start_url).toBe('/jobs')
    expect(manifest.display).toBe('standalone')
    expect(Array.isArray(manifest.icons) && manifest.icons.length > 0).toBe(true)

    const swRaw = fs.readFileSync(path.join(root, 'public', 'sw.js'), 'utf8')
    expect(swRaw).toContain('CACHE_NAME')
    expect(swRaw).toContain('/index.html')

    const htmlRaw = fs.readFileSync(path.join(root, 'index.html'), 'utf8')
    expect(htmlRaw).toContain('rel="manifest"')
    expect(htmlRaw).toContain('theme-color')
  })

  it('syncs parts across devices even when devices have different display names or roles (shopId unification + live Parts panel refresh)', async () => {
    // Device A (Bike Shop Owner "Camden Bikefix") adds a part
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    await localFirst.savePart({
      id: 'part_sync_1',
      title: 'Schwalbe Marathon Plus 700x35',
      category: 'Tyres',
      make: 'Schwalbe',
      itemPrice: 42,
      labourPrice: 10
    })
    const payloadA = localFirst.getPayloadFromState()
    expect(payloadA.parts.length).toBe(1)
    expect(payloadA.profile.shopId).toBe('shop_camden_bikefix')

    // Device B (onboarded separately as Receptionist "Front Desk Tablet" with empty shopId)
    localFirst.resetState()
    localFirst.setRole('receptionist', { displayName: 'Front Desk Tablet' })
    expect(localFirst.getPartsCatalogue().length).toBe(0)
    const payloadB = localFirst.getPayloadFromState()

    // Merge Device A's payload into Device B (even if Device B's timestamp is newer)
    payloadB.updatedAt = payloadA.updatedAt + 5000
    const merged = localFirst.mergeStatePayloads(payloadB, payloadA)
    localFirst.applyPayloadToState(merged)
    localFirst.saveState(true)

    // Device B must immediately see Device A's parts in getPartsCatalogue()
    const partsOnB = localFirst.getPartsCatalogue()
    expect(partsOnB.length).toBe(1)
    expect(partsOnB[0].title).toBe('Schwalbe Marathon Plus 700x35')

    // Also verify when Parts panel is already open on Device B, a live multi_device_sync refreshes it
    const container = document.createElement('div')
    renderJobsView(container, {})
    container.querySelector('[data-testid="btn-parts-catalogue"]').click()
    expect(container.querySelector('[data-testid="parts-catalogue-table"]').textContent).toContain(
      'Schwalbe Marathon Plus 700x35'
    )

    // Simulate another part arriving via live multi_device_sync while Parts panel is open
    const nextPayloadA = {
      ...payloadA,
      updatedAt: Date.now() + 10000,
      parts: [
        ...payloadA.parts,
        {
          id: 'part_sync_2',
          shopId: 'shop_camden_bikefix',
          title: 'KMC X10 Chain',
          category: 'Chains',
          make: 'KMC',
          itemPrice: 28,
          labourPrice: 12,
          price: 40,
          updatedAt: Date.now() + 10000
        }
      ]
    }
    const merged2 = localFirst.mergeStatePayloads(localFirst.getPayloadFromState(), nextPayloadA)
    localFirst.applyPayloadToState(merged2)
    localFirst.saveState(true)
    localFirst.emitChange('multi_device_sync', { syncCode: 'TEST' })

    expect(container.querySelector('[data-testid="parts-catalogue-table"]').textContent).toContain(
      'KMC X10 Chain'
    )
  })

  it('preserves each device role, merges concurrent offline edits (bikes, jobs, parts), enforces part/bike tombstones, and syncs shop geohash', async () => {
    // 1. Device A (Bike Shop Owner with 8-char geohash) creates a bike, two parts, and a job
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 9:00-18:00'
    })
    const bike = await localFirst.saveBike({
      id: 'bike_conc_1',
      make: 'Brompton',
      model: 'C Line',
      phone: '+44 7700 900111',
      history: [{ id: 'bh_a1', date: '2026-11-01', title: 'New Tyres', timestamp: 1000 }]
    })
    await localFirst.savePart({ id: 'part_keep', title: 'Inner Tube', itemPrice: 6, labourPrice: 10 })
    await localFirst.savePart({ id: 'part_del', title: 'Old Discontinued Grip', itemPrice: 8, labourPrice: 0 })
    await localFirst.saveJob({
      id: 'job_conc_1',
      bike: bike.id,
      name: 'Brompton C Line',
      status: 'ToDo',
      services: [{ id: 'svc_base', type: 'labour', title: 'Safety Check', price: 25, num: 1 }]
    })
    const snapshotBase = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    // 2. Device A goes offline and: adds Part A, adds bike history bh_a2, adds a job part, and deletes part_del
    await localFirst.savePart({ id: 'part_from_a', title: 'Shimano Chain', itemPrice: 22, labourPrice: 10 })
    await localFirst.addBikeHistoryEntry('bike_conc_1', {
      id: 'bh_a2',
      date: '2026-11-20',
      title: 'Rear Wheel True',
      timestamp: 2000
    })
    await localFirst.addJobPart('job_conc_1', { title: 'Brake Pads', itemPrice: 12, labourPrice: 8 })
    localFirst.deletePart('part_del')
    const payloadA = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    // 3. Device B (Mechanic tablet) starts from snapshotBase while offline, adds Part B, adds bike history bh_b1,
    //    adds workshop labour to the SAME job, and still has part_del locally
    localFirst.resetState()
    localFirst.applyPayloadToState(snapshotBase)
    localFirst.setRole('mechanic', { displayName: 'Alex Mechanic' })
    await localFirst.savePart({ id: 'part_from_b', title: 'Gear Cable', itemPrice: 5, labourPrice: 10 })
    await localFirst.addBikeHistoryEntry('bike_conc_1', {
      id: 'bh_b1',
      date: '2026-11-21',
      title: 'Bottom Bracket Greased',
      timestamp: 2500
    })
    await localFirst.addJobLabour('job_conc_1', { title: 'Hub Adjustment', hours: 1, rate: 30 })
    const payloadB = JSON.parse(JSON.stringify(localFirst.getPayloadFromState()))

    // 4. Merge Device A into Device B
    const mergedOnB = localFirst.mergeStatePayloads(payloadB, payloadA)
    localFirst.applyPayloadToState(mergedOnB)
    localFirst.saveState(true)

    // Role preservation: Device B stays Mechanic (not flipped to Shop Owner!)
    expect(localFirst.state.role).toBe('mechanic')

    // Shop geohash & profile synced cleanly
    expect(localFirst.state.profile.geohash).toBe('gcpvj0du')

    // Concurrent bike history entries from BOTH devices survived
    const mergedBike = localFirst.getBike('bike_conc_1')
    const histIds = mergedBike.history.map((h) => h.id)
    expect(histIds).toContain('bh_a1')
    expect(histIds).toContain('bh_a2')
    expect(histIds).toContain('bh_b1')

    // Concurrent job services from BOTH devices (Mechanic's labour + Shop's part + base) survived
    const mergedJob = localFirst.state.habits.find((j) => j.id === 'job_conc_1')
    const svcTitles = mergedJob.services.map((s) => s.title)
    expect(svcTitles).toContain('Safety Check')
    expect(svcTitles).toContain('Brake Pads')
    expect(svcTitles).toContain('Hub Adjustment')

    // Concurrent parts from BOTH devices survived, AND deleted part_del was NOT resurrected
    const partIds = localFirst.getPartsCatalogue().map((p) => p.id)
    expect(partIds).toContain('part_keep')
    expect(partIds).toContain('part_from_a')
    expect(partIds).toContain('part_from_b')
    expect(partIds).not.toContain('part_del')

    // 5. Wrong Master Passphrase safety: decrypting with wrong passphrase rejects without corrupting local state
    const encrypted = await E2EE.encrypt(payloadA, 'right-passphrase-123')
    await expect(E2EE.decrypt(encrypted, 'wrong-passphrase-999')).rejects.toThrow()
    expect(localFirst.getPartsCatalogue().length).toBe(3)
  })

  it('allows searching and adding multiple parts when creating a job and on JobView', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    await localFirst.savePart({
      id: 'p_tyre_1',
      title: 'Schwalbe Marathon Plus 700x35',
      make: 'Schwalbe',
      category: 'Tyres',
      supplierPartNo: 'SCH-700-35',
      itemPrice: 38,
      labourPrice: 12
    })
    await localFirst.savePart({
      id: 'p_tube_1',
      title: 'Continental Race 28 Inner Tube',
      make: 'Continental',
      category: 'Tubes',
      supplierPartNo: 'CON-TUBE-28',
      itemPrice: 7,
      labourPrice: 8
    })
    await localFirst.savePart({
      id: 'p_chain_1',
      title: 'KMC X10 10-Speed Chain',
      make: 'KMC',
      category: 'Chains',
      supplierPartNo: 'KMC-X10',
      itemPrice: 25,
      labourPrice: 15
    })

    // 1. Create New Job: search for "schwalbe", add it twice (qty becomes 2), then search "tube", add it too
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {})
    jobsContainer.querySelector('#btn-toggle-create').click()

    jobsContainer.querySelector('#new-bike-make').value = 'Surly'
    jobsContainer.querySelector('#new-bike-model').value = 'Long Haul Trucker'

    const searchInp = jobsContainer.querySelector('[data-testid="new-job-part-search"]')
    searchInp.value = 'schwalbe 700'
    searchInp.dispatchEvent(new Event('input', { bubbles: true }))
    const resultsText1 = jobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(resultsText1).toContain('Schwalbe Marathon Plus 700x35')
    expect(resultsText1).not.toContain('KMC X10 10-Speed Chain')

    // Click + Add twice on the tyre (stages qty=2)
    jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tyre_1"]').click()
    jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tyre_1"]').click()

    // Now search for tube and add it
    searchInp.value = 'CON-TUBE'
    searchInp.dispatchEvent(new Event('input', { bubbles: true }))
    jobsContainer.querySelector('[data-action="stage-new-job-part"][data-part-id="p_tube_1"]').click()

    const stagedText = jobsContainer.querySelector('[data-testid="new-job-staged-parts"]').textContent
    expect(stagedText).toContain('Schwalbe Marathon Plus 700x35')
    expect(stagedText).toContain('Continental Race 28 Inner Tube')
    expect(stagedText).toContain('Selected Parts (3)')

    // Save job and verify both staged parts and quantities are saved
    jobsContainer.querySelector('#btn-save-job').click()
    const createdJob = localFirst.state.habits.find((j) => j.name === 'Surly Long Haul Trucker')
    expect(createdJob).toBeDefined()
    const tyreSvc = createdJob.services.find((s) => s.partId === 'p_tyre_1')
    const tubeSvc = createdJob.services.find((s) => s.partId === 'p_tube_1')
    expect(tyreSvc).toBeDefined()
    expect(tyreSvc.num).toBe(2)
    expect(tubeSvc).toBeDefined()
    expect(tubeSvc.num).toBe(1)

    // 2. Job Detail page: search for "kmc" and add chain via quick-add button
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: createdJob.id })
    const detailSearch = detailContainer.querySelector('[data-testid="detail-part-search"]')
    detailSearch.value = 'kmc'
    detailSearch.dispatchEvent(new Event('input', { bubbles: true }))
    const detailResultsText = detailContainer.querySelector('[data-testid="detail-part-results"]').textContent
    expect(detailResultsText).toContain('KMC X10 10-Speed Chain')
    expect(detailResultsText).not.toContain('Schwalbe Marathon Plus 700x35')

    detailContainer.querySelector('[data-detail-quick-add-part="p_chain_1"]').click()
    await new Promise((r) => setTimeout(r, 10))

    const updatedJob = localFirst.state.habits.find((j) => j.id === createdJob.id)
    expect(updatedJob.services.some((s) => s.partId === 'p_chain_1')).toBe(true)
    expect(updatedJob.services.length).toBe(3)
  })

  it('prioritizes parts matching the bike make at the top of the part picker in Create Job and JobView', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    await localFirst.savePart({
      id: 'p_gen_1',
      title: 'Generic Inner Tube',
      make: 'Continental',
      itemPrice: 7,
      labourPrice: 8
    })
    await localFirst.savePart({
      id: 'p_brompton_1',
      title: 'Hinge Clamp Plate',
      make: 'Brompton',
      itemPrice: 14,
      labourPrice: 5
    })
    await localFirst.savePart({
      id: 'p_brompton_2',
      title: 'Brompton Rear Mudguard',
      make: '',
      itemPrice: 24,
      labourPrice: 12
    })

    // 1. In Create Job form, typing "Brompton" into Bike Make immediately puts Brompton parts first
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {})
    jobsContainer.querySelector('#btn-toggle-create').click()

    const makeInp = jobsContainer.querySelector('#new-bike-make')
    makeInp.value = 'Brompton'
    makeInp.dispatchEvent(new Event('input', { bubbles: true }))

    const newJobRows = Array.from(
      jobsContainer.querySelectorAll('[data-testid="new-job-part-results"] .part-picker-row')
    ).map((r) => r.textContent)
    expect(newJobRows[0]).toContain('Hinge Clamp Plate')
    expect(newJobRows[0]).toContain('Brompton match')
    expect(newJobRows[1]).toContain('Brompton Rear Mudguard')
    expect(newJobRows[2]).toContain('Generic Inner Tube')

    // 2. On JobView for a Brompton job, Brompton parts appear at the top by default
    await localFirst.saveJob({
      id: 'job_brompton_rank',
      name: 'Brompton C Line',
      theBike: { make: 'Brompton', model: 'C Line' },
      status: 'ToDo'
    })
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_brompton_rank' })
    const detailRows = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] .part-picker-row')
    ).map((r) => r.textContent)
    expect(detailRows[0]).toContain('Hinge Clamp Plate')
    expect(detailRows[1]).toContain('Brompton Rear Mudguard')
    expect(detailRows[2]).toContain('Generic Inner Tube')

    // 3. Verify categories include ALL matching items (>6), start collapsed as <details>, and concertina open
    for (let i = 1; i <= 8; i++) {
      await localFirst.savePart({
        id: `p_cat_tyre_${i}`,
        title: `Road Tyre Model ${i}`,
        category: 'Tyres',
        itemPrice: 30 + i,
        labourPrice: 10
      })
    }
    await localFirst.savePart({
      id: 'p_cat_brake_1',
      title: 'KoolStop Brake Pads',
      category: 'Brakes',
      itemPrice: 15,
      labourPrice: 10
    })
    const detailSearch = detailContainer.querySelector('[data-testid="detail-part-search"]')
    detailSearch.value = ''
    detailSearch.dispatchEvent(new Event('input', { bubbles: true }))

    // Bike-make matches are categorized at the very top (collapsed when >1 item)
    const allGroups = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] > details.part-picker-group')
    )
    expect(allGroups[0].getAttribute('data-part-category')).toBe('Brompton - General')
    expect(allGroups[0].open).toBe(false)
    expect(allGroups[0].querySelectorAll('.part-picker-row').length).toBe(2)

    // Multi-item category (Tyres) has all 8 items and starts collapsed
    const tyresGroup = detailContainer.querySelector(
      '[data-testid="detail-part-results"] details.part-picker-group[data-part-category="Tyres"]'
    )
    expect(tyresGroup).not.toBeNull()
    expect(tyresGroup.open).toBe(false)
    expect(tyresGroup.querySelectorAll('.part-picker-row').length).toBe(8)
    expect(tyresGroup.querySelector('summary').textContent).toContain('(8)')

    // Single-item category (Brakes) is rendered flat without a <details> group
    expect(
      detailContainer.querySelector(
        '[data-testid="detail-part-results"] details.part-picker-group[data-part-category="Brakes"]'
      )
    ).toBeNull()
    expect(detailContainer.querySelector('[data-testid="detail-part-results"]').textContent).toContain(
      'KoolStop Brake Pads'
    )

    // 4. Verify hyphen-segmented categories build a nested tree
    await localFirst.savePart({
      id: 'p_tree_1',
      title: 'Shimano B05S Pads',
      category: 'Drivetrain - Chains',
      itemPrice: 18,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tree_2',
      title: 'KMC X11 Chain',
      category: 'Drivetrain - Chains',
      itemPrice: 28,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tree_3',
      title: 'Shimano 11-32 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 45,
      labourPrice: 15
    })
    await localFirst.savePart({
      id: 'p_tree_4',
      title: 'Shimano 11-34 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 49,
      labourPrice: 15
    })
    detailSearch.value = 'Drivetrain'
    detailSearch.dispatchEvent(new Event('input', { bubbles: true }))

    const drivetrainRoot = detailContainer.querySelector(
      '[data-testid="detail-part-results"] > details.part-picker-group[data-part-category="Drivetrain"]'
    )
    expect(drivetrainRoot).not.toBeNull()
    expect(drivetrainRoot.open).toBe(false)
    expect(drivetrainRoot.querySelector('summary').textContent).toContain('(4)')

    const chainsSub = drivetrainRoot.querySelector(
      'details.part-picker-subgroup[data-part-category="Drivetrain - Chains"]'
    )
    const cassettesSub = drivetrainRoot.querySelector(
      'details.part-picker-subgroup[data-part-category="Drivetrain - Cassettes"]'
    )
    expect(chainsSub).not.toBeNull()
    expect(chainsSub.open).toBe(false)
    expect(chainsSub.querySelectorAll('.part-picker-row').length).toBe(2)
    expect(cassettesSub).not.toBeNull()
    expect(cassettesSub.open).toBe(false)
    expect(cassettesSub.querySelectorAll('.part-picker-row').length).toBe(2)
  })

  it('allows each bike shop owner to add page content and displays it on pages only when a customer selects that shop', async () => {
    // 1. Bike Shop Owner A adds content to "/" via the JobsView Pages panel
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix'
    })
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {})

    const pagesBtn = jobsContainer.querySelector('[data-testid="btn-shop-pages"]')
    expect(pagesBtn).not.toBeNull()
    pagesBtn.click()

    jobsContainer.querySelector('#shop-page-url').value = '/'
    jobsContainer.querySelector('#shop-page-title').value = 'Camden Opening Hours'
    jobsContainer.querySelector('#shop-page-content').value = '<p>Open Tue-Sat 9am to 6pm in Camden!</p>'
    jobsContainer.querySelector('#shop-page-weight').value = '5'
    jobsContainer.querySelector('[data-testid="btn-save-shop-page"]').click()
    await new Promise((r) => setTimeout(r, 120))

    const camdenPages = localFirst.getShopPages('shop_camden_bikefix')
    expect(camdenPages.length).toBe(1)
    expect(camdenPages[0].title).toBe('Camden Opening Hours')

    // 2. Build public shop bundles for Camden Bikefix, Hackney Cycles, and a third shop with NO Customer Menu
    const publicBundles = [
      {
        shopId: 'shop_camden_bikefix',
        shopName: 'Camden Bikefix',
        geohash: 'gcpvj0du',
        openingHours: 'Tue-Sat 09:00-18:00',
        pages: camdenPages,
        publicParts: [
          {
            id: 'p_camden_menu_1',
            shopId: 'shop_camden_bikefix',
            shopName: 'Camden Bikefix',
            title: 'Camden Puncture Fix',
            itemPrice: 8,
            labourPrice: 12,
            customerSelectable: true
          }
        ]
      },
      {
        shopId: 'shop_hackney_cycles',
        shopName: 'Hackney Cycles',
        geohash: 'gcpvj0du',
        openingHours: 'Mon-Fri 09:00-18:00',
        pages: [
          {
            id: 'sp_hackney_1',
            shopId: 'shop_hackney_cycles',
            shopName: 'Hackney Cycles',
            url: '/',
            title: 'Hackney Same-Day Punctures',
            content: 'Drop in before noon for same-day puncture repair.',
            Weight: 2,
            published: true,
            updatedAt: Date.now()
          }
        ],
        publicParts: [
          {
            id: 'p_hackney_menu_1',
            shopId: 'shop_hackney_cycles',
            shopName: 'Hackney Cycles',
            title: 'Hackney Brake Tune',
            itemPrice: 0,
            labourPrice: 20,
            customerSelectable: true
          }
        ]
      },
      {
        shopId: 'shop_no_menu_cycles',
        shopName: 'No Menu Cycles',
        geohash: 'gcpvj0du',
        openingHours: 'Mon-Fri 09:00-18:00',
        pages: [
          {
            id: 'sp_nomenu_1',
            shopId: 'shop_no_menu_cycles',
            shopName: 'No Menu Cycles',
            url: '/',
            title: 'No Menu Info',
            content: 'We have no customer menu yet.',
            Weight: 3,
            published: true,
            updatedAt: Date.now()
          }
        ],
        publicParts: []
      }
    ]

    // 3. Customer opens HomeView on "/" with shops loaded from shop_public
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Alice' })
    const homeContainer = document.createElement('div')
    const mockApp = {
      getPublicShops(cb) {
        cb(publicBundles)
        return () => {}
      }
    }
    const cleanupHome = renderHomeView(homeContainer, mockApp)

    // Before selecting a bike shop: neither non-default shop's content is shown
    expect(homeContainer.textContent).not.toContain('Camden Opening Hours')
    expect(homeContainer.textContent).not.toContain('Hackney Same-Day Punctures')

    // Shop without Customer Menu must NOT be selectable in the dropdown
    const shopSelect = homeContainer.querySelector('[data-testid="customer-shop-select"]')
    expect(shopSelect).not.toBeNull()
    expect(shopSelect.textContent).toContain('Camden Bikefix')
    expect(shopSelect.textContent).toContain('Hackney Cycles')
    expect(shopSelect.textContent).not.toContain('No Menu Cycles')

    // Customer selects "Camden Bikefix" -> dropdown hides once a shop is selected!
    shopSelect.value = 'shop_camden_bikefix'
    shopSelect.dispatchEvent(new Event('change', { bubbles: true }))

    expect(homeContainer.querySelector('[data-testid="customer-shop-select"]')).toBeNull()
    expect(homeContainer.textContent).toContain('Camden Opening Hours')
    expect(homeContainer.querySelector('[data-testid="shop-page-badge"]')?.textContent).toBe(
      'Camden Bikefix'
    )
    expect(homeContainer.textContent).toContain('Open Tue-Sat 9am to 6pm in Camden!')
    expect(homeContainer.textContent).not.toContain('Hackney Same-Day Punctures')

    // Clearing the selected shop brings back the selector so customer can switch to "Hackney Cycles"
    localFirst.setSelectedShop('')
    const shopSelect2 = homeContainer.querySelector('[data-testid="customer-shop-select"]')
    expect(shopSelect2).not.toBeNull()
    shopSelect2.value = 'shop_hackney_cycles'
    shopSelect2.dispatchEvent(new Event('change', { bubbles: true }))

    expect(homeContainer.querySelector('[data-testid="customer-shop-select"]')).toBeNull()
    expect(homeContainer.textContent).toContain('Hackney Same-Day Punctures')
    expect(homeContainer.textContent).not.toContain('Camden Opening Hours')

    cleanupHome()
  })

  it('toggles whether parts are customer-selectable and shows only customer-selectable parts in the customer search box', async () => {
    // 1. Bike Shop Owner creates two parts: one shop-only and one customer-selectable
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix'
    })
    await localFirst.savePart({
      id: 'p_shop_only',
      title: 'Internal Frame Alignment Tooling',
      itemPrice: 60,
      labourPrice: 40,
      customerSelectable: false
    })
    await localFirst.savePart({
      id: 'p_cust_ok',
      title: 'Full Safety Service',
      itemPrice: 0,
      labourPrice: 55,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_toggled_on',
      title: 'Puncture Repair',
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: false
    })

    // Shop owner toggles "Puncture Repair" on in 1 click inside the Parts panel
    const shopContainer = document.createElement('div')
    renderJobsView(shopContainer, {})
    shopContainer.querySelector('[data-testid="btn-parts-catalogue"]').click()

    const toggleCb = shopContainer.querySelector('[data-testid="toggle-customer-part-p_toggled_on"]')
    expect(toggleCb).not.toBeNull()
    expect(toggleCb.checked).toBe(false)
    toggleCb.checked = true
    toggleCb.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 120))
    expect(localFirst.getPart('p_toggled_on').customerSelectable).toBe(true)

    // 2. Customer selects Camden Bikefix and opens Create Job form
    localFirst.setRole('customer', { displayName: 'Bob' })
    localFirst.setSelectedShop('shop_camden_bikefix')
    await localFirst.verifyAllForSelectedShop()

    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {})
    custContainer.querySelector('#btn-toggle-create').click()

    const custResults = custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(custResults).toContain('Full Safety Service')
    expect(custResults).toContain('Puncture Repair')
    expect(custResults).not.toContain('Internal Frame Alignment Tooling')

    // Customer stages "Puncture Repair" and saves their job
    custContainer.querySelector('#new-bike-make').value = 'Trek'
    custContainer.querySelector('#new-bike-model').value = 'FX2'
    custContainer
      .querySelector('[data-action="stage-new-job-part"][data-part-id="p_toggled_on"]')
      .click()
    custContainer.querySelector('#btn-save-job').click()

    const custJob = localFirst.state.habits.find((j) => j.name === 'Trek FX2')
    expect(custJob).toBeDefined()
    expect(custJob.services.some((s) => s.partId === 'p_toggled_on')).toBe(true)

    // 3. Customer opens JobView and can also search & add "Full Safety Service", still not seeing shop-only parts
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: custJob.id })
    const detailResults = detailContainer.querySelector('[data-testid="detail-part-results"]').textContent
    expect(detailResults).toContain('Full Safety Service')
    expect(detailResults).not.toContain('Internal Frame Alignment Tooling')

    detailContainer.querySelector('[data-detail-quick-add-part="p_cust_ok"]').click()
    await new Promise((r) => setTimeout(r, 10))
    const updatedJob = localFirst.state.habits.find((j) => j.id === custJob.id)
    expect(updatedJob.services.some((s) => s.partId === 'p_cust_ok')).toBe(true)
  })

  it('uses the selected bike shop ECDSA public key to verify all parts, labour, and page content and rejects tampered or forged items', async () => {
    // 1. Bike Shop A generates its ECDSA P-256 keypair and signs a page + a customer-selectable part/labour
    const shopAKp = await CryptoKeys.getOrCreateUserKeyPair()
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix'
    })
    const validPage = await localFirst.saveShopPage({
      id: 'sp_valid_camden',
      url: '/',
      title: 'Verified Camden Offer',
      content: '<p>Free brake check this week.</p>',
      Weight: 5
    })
    const validPart = await localFirst.savePart({
      id: 'p_valid_camden',
      title: 'Verified Tube & Fit',
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: true
    })
    expect(validPage.ownerPublicKey).toBe(shopAKp.publicKeyBase64)
    expect(validPage.signature).toBeTruthy()
    expect(validPart.ownerPublicKey).toBe(shopAKp.publicKeyBase64)
    expect(validPart.signature).toBeTruthy()

    // 2. Attacker / Shop B generates a DIFFERENT ECDSA keypair and tries to forge content & a part using Shop A's shopId
    localStorage.removeItem('habitual_ec_keypair')
    localStorage.removeItem('bikefix_ec_keypair')
    CryptoKeys._cachedKeyPair = null
    const attackerKp = await CryptoKeys.getOrCreateUserKeyPair()
    expect(attackerKp.publicKeyBase64).not.toBe(shopAKp.publicKeyBase64)

    const forgedPageBase = {
      id: 'sp_forged_camden',
      shopId: 'shop_camden_bikefix',
      shopName: 'Camden Bikefix',
      url: '/',
      title: 'Forged Phishing Banner',
      content: '<p>Send money elsewhere!</p>',
      Weight: 1,
      published: true,
      ownerPublicKey: attackerKp.publicKeyBase64,
      updatedAt: Date.now()
    }
    const forgedPageSig = await CryptoKeys.signPayload(
      attackerKp.privateKey,
      localFirst.getShopPageSignaturePayload(forgedPageBase)
    )
    const forgedPage = { ...forgedPageBase, signature: forgedPageSig }

    // Also create a tampered copy of Shop A's genuine part (labourPrice altered from 12 to 999!)
    const tamperedPart = {
      ...validPart,
      id: 'p_tampered_camden',
      title: 'Tampered Labour Price Part',
      labourPrice: 999,
      price: 1007
    }

    // 3. Customer selects Shop A (pinning Shop A's public key)
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Charlie' })
    localFirst.state.parts = [validPart, tamperedPart]
    localFirst.setSelectedShop('shop_camden_bikefix', shopAKp.publicKeyBase64)
    expect(localFirst.getSelectedShopPublicKey()).toBe(shopAKp.publicKeyBase64)

    // Verify cryptographically
    const remotePages = [validPage, forgedPage]
    const verification = await localFirst.verifyAllForSelectedShop(remotePages)
    expect(verification.validPages.map((p) => p.id)).toEqual(['sp_valid_camden'])
    expect(verification.invalidPages.map((p) => p.id)).toEqual(['sp_forged_camden'])
    expect(verification.validParts.map((p) => p.id)).toEqual(['p_valid_camden'])
    expect(verification.invalidParts.map((p) => p.id)).toEqual(['p_tampered_camden'])

    // 4. HomeView renders ONLY the genuine signed page from Shop A's public key (loaded from shop_public)
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(homeContainer, {
      getPublicShops(cb) {
        cb([
          {
            shopId: 'shop_camden_bikefix',
            shopName: 'Camden Bikefix',
            geohash: 'gcpvj0du',
            openingHours: 'Mon-Sat 09:00-18:00',
            ownerPublicKey: shopAKp.publicKeyBase64,
            pages: remotePages,
            publicParts: [validPart]
          }
        ])
        return () => {}
      }
    })
    expect(homeContainer.textContent).toContain('Verified Camden Offer')
    expect(homeContainer.textContent).toContain('Camden Bikefix')
    expect(homeContainer.textContent).not.toContain('✓ Verified: Camden Bikefix')
    expect(homeContainer.textContent).not.toContain('Forged Phishing Banner')
    cleanupHome()

    // 5. Customer's part/labour search box renders ONLY the genuine signed part and rejects the tampered part
    const custJobsContainer = document.createElement('div')
    renderJobsView(custJobsContainer, {})
    custJobsContainer.querySelector('#btn-toggle-create').click()
    const resultsText = custJobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(resultsText).toContain('Verified Tube & Fit')
    expect(resultsText).not.toContain('Tampered Labour Price Part')
  })

  it('splits bike shop share into signed-only public data (selectable on map) and AES-256-GCM encrypted internal shop data', async () => {
    // 1. Bike Shop Owner sets up location geohash, public page, customer-selectable part, shop-only part, and a private customer job
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 9:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'sp_map_camden',
      url: '/',
      title: 'Camden Workshop Map Info',
      content: '<p>Find us by Camden Lock.</p>',
      Weight: 3
    })
    await localFirst.savePart({
      id: 'p_pub_1',
      title: 'Public Puncture Fix',
      cost: 3.5,
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_internal_1',
      title: 'Internal Frame Jig Alignment',
      cost: 50,
      itemPrice: 0,
      labourPrice: 120,
      customerSelectable: false
    })
    await localFirst.saveJob({
      id: 'job_private_1',
      name: 'Secret VIP Bike',
      customer: { name: 'Private Customer', phone: '+44 7700 900999' },
      status: 'ToDo'
    })

    // 2. Build PUBLIC share bundle (signed ONLY — NOT encrypted, strips private/internal data)
    const publicBundle = await localFirst.buildPublicShopShareBundle()
    expect(publicBundle.encrypted).toBe(false)
    expect(publicBundle.geohash).toBe('gcpvj0du')
    expect(publicBundle.ownerPublicKey).toBeTruthy()
    expect(publicBundle.signature).toBeTruthy()
    expect(publicBundle.pages.length).toBe(1)
    expect(publicBundle.publicParts.map((p) => p.id)).toEqual(['p_pub_1'])
    // Wholesale cost, shop-only parts, and customer jobs must NOT be in the public share
    expect(publicBundle.publicParts[0].cost).toBeUndefined()
    expect(JSON.stringify(publicBundle)).not.toContain('Internal Frame Jig Alignment')
    expect(JSON.stringify(publicBundle)).not.toContain('Private Customer')
    expect(JSON.stringify(publicBundle)).not.toContain('+44 7700 900999')

    // Verify public bundle with public key, and confirm tampering fails verification
    const verifyOk = await localFirst.verifyPublicShopShareBundle(
      publicBundle,
      publicBundle.ownerPublicKey
    )
    expect(verifyOk.valid).toBe(true)
    const tamperedPublic = { ...publicBundle, shopName: 'Fake Shop Name' }
    const verifyBad = await localFirst.verifyPublicShopShareBundle(
      tamperedPublic,
      publicBundle.ownerPublicKey
    )
    expect(verifyBad.valid).toBe(false)

    // 3. Build PRIVATE / INTERNAL share bundle (AES-256-GCM encrypted + ECDSA signed)
    const privateBundle = await localFirst.buildPrivateShopShareBundle('shop-secret-pass-2026')
    expect(privateBundle.encrypted).toBe(true)
    expect(privateBundle.ciphertext.startsWith('ENC:')).toBe(true)
    expect(privateBundle.ciphertext).not.toContain('Private Customer')
    expect(privateBundle.ciphertext).not.toContain('Internal Frame Jig Alignment')

    // Decrypting private bundle requires the correct passphrase AND valid signature
    const decryptedInternal = await localFirst.decryptPrivateShopShareBundle(
      privateBundle,
      'shop-secret-pass-2026',
      publicBundle.ownerPublicKey
    )
    expect(decryptedInternal.jobs.some((h) => h.name === 'Secret VIP Bike')).toBe(true)
    expect(decryptedInternal.parts.some((p) => p.id === 'p_internal_1' && p.cost === 50)).toBe(true)
    await expect(
      localFirst.decryptPrivateShopShareBundle(
        privateBundle,
        'wrong-passphrase',
        publicBundle.ownerPublicKey
      )
    ).rejects.toThrow()

    // 4. Customer opens HomeView, clicks Map, selects Camden Bikefix on the map, and sees verified public content & customer parts
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Dana' })
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(homeContainer, {
      getPublicShops(cb) {
        cb([publicBundle])
        return () => {}
      }
    })

    const mapToggleBtn = homeContainer.querySelector('[data-testid="btn-toggle-shop-map"]')
    expect(mapToggleBtn).not.toBeNull()
    mapToggleBtn.click()

    const mapPin = homeContainer.querySelector('[data-testid="map-shop-pin-shop_camden_bikefix"]')
    expect(mapPin).not.toBeNull()
    mapPin.click()
    await new Promise((r) => setTimeout(r, 80))

    expect(localFirst.getSelectedShopPublicKey()).toBe(publicBundle.ownerPublicKey)
    expect(homeContainer.textContent).toContain('Camden Workshop Map Info')
    expect(homeContainer.textContent).toContain('Camden Bikefix')
    // Brand-new shop with 0 customer back-and-forth chats must NOT show the green Verified badge yet
    expect(homeContainer.textContent).not.toContain('✓ Verified: Camden Bikefix')
    // Verified public customer-selectable part is now available to the customer (without shop-only parts)
    const custSelectable = localFirst.getSelectablePartsForRole()
    expect(custSelectable.map((p) => p.id)).toEqual(['p_pub_1'])
    cleanupHome()

    // 5. Once server marks shop verified (3+ distinct customers with back-and-forth chats), green ✓ Verified appears!
    const verifiedHomeContainer = document.createElement('div')
    const verifiedBundle = { ...publicBundle, verifiedShop: true, verifiedCustomerCount: 3 }
    const cleanupVerifiedHome = renderHomeView(verifiedHomeContainer, {
      getPublicShops(cb) {
        cb([verifiedBundle])
        return () => {}
      }
    })
    expect(verifiedHomeContainer.textContent).toContain('✓ Verified: Camden Bikefix')
    expect(
      verifiedHomeContainer.querySelector('[data-testid="selected-shop-indicator"]').className
    ).toContain('shared-badge')
    cleanupVerifiedHome()
  })

  it('crops images to user aspect ratio, caps max width at 1024px, creates tiny loading thumbnails, and supports black & white client-side', () => {
    // 1. Aspect ratio parsing (presets + custom)
    expect(parseAspectRatio('original')).toBeNull()
    expect(parseAspectRatio('16:9')).toBeCloseTo(16 / 9, 4)
    expect(parseAspectRatio('1:1')).toBe(1)
    expect(parseAspectRatio('custom', 5, 4)).toBe(1.25)

    // 2. Cropping a 2400x1200 landscape image to 1:1 square with center, left, and right focus
    expect(computeCropRect(2400, 1200, 1, 0.5, 0.5)).toEqual({ sx: 600, sy: 0, sw: 1200, sh: 1200 })
    expect(computeCropRect(2400, 1200, 1, 0, 0.5)).toEqual({ sx: 0, sy: 0, sw: 1200, sh: 1200 })
    expect(computeCropRect(2400, 1200, 1, 1, 0.5)).toEqual({ sx: 1200, sy: 0, sw: 1200, sh: 1200 })

    // 3. Max width capped at 1024px (no upscaling for smaller images) + tiny 24px loading thumbnail
    expect(computeTargetDimensions(2400, 1200, 1024)).toEqual({ width: 1024, height: 512 })
    expect(computeTargetDimensions(800, 600, 1024)).toEqual({ width: 800, height: 600 })
    expect(computeTargetDimensions(1024, 512, 24)).toEqual({ width: 24, height: 12 })

    // 4. Black & White (Rec. 601 grayscale) pixel conversion
    const pixels = { data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]) }
    applyGrayscaleToImageData(pixels)
    // Pure red -> 76, pure green -> 150, alpha preserved at 255
    expect(Array.from(pixels.data)).toEqual([76, 76, 76, 255, 150, 150, 150, 255])

    // 5. HomeView progressive 3-tier loading: 20px thumb background -> 512px initial src -> upgrades to 1024px ONLY when displayed > 512px
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(homeContainer, {
      getPublicShops(cb) {
        cb([
          {
            shopId: 'shop_bikefix',
            shopName: 'bikefix',
            geohash: 'gcpvj0du',
            openingHours: 'Mon-Sat 09:00-18:00',
            pages: [
              {
                id: 'page_with_thumb',
                shopId: 'shop_bikefix',
                shopName: 'bikefix',
                url: '/',
                title: 'Client Resized Photo',
                content: 'Fast loading!',
                image: 'data:image/jpeg;base64,IMG1024',
                image512: 'data:image/jpeg;base64,IMG512',
                imageThumb: 'data:image/jpeg;base64,TINY20',
                Weight: 1,
                published: true
              }
            ],
            publicParts: []
          }
        ])
        return () => {}
      }
    })
    const imgEl = homeContainer.querySelector('img.card-img')
    expect(imgEl).not.toBeNull()
    // Starts with 20px blurry background + 512px src
    expect(imgEl.style.backgroundImage).toContain('data:image/jpeg;base64,TINY20')
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG512')

    // When displayed <= 512px (e.g. 400px card), stays on 512px version
    Object.defineProperty(imgEl, 'clientWidth', { configurable: true, value: 400 })
    imgEl.dispatchEvent(new Event('load'))
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG512')

    // When displayed > 512px (e.g. 800px wide), upgrades to 1024px version
    Object.defineProperty(imgEl, 'clientWidth', { configurable: true, value: 800 })
    imgEl.dispatchEvent(new Event('load'))
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG1024')
    cleanupHome()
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
      localStorage.removeItem('habitual_ec_keypair')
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

  it('stores a separate customer location updatable on visit and optionally downloads verified public content from local bike shops', async () => {
    // 1. Build signed public bundles for two shops: one in London (Camden: gcpvj0du) and one far away in Edinburgh (gcvwr3q1)
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 9:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'sp_local_london',
      url: '/',
      title: 'Camden Local Special',
      content: '<p>Free chain lube in Camden!</p>'
    })
    await localFirst.savePart({
      id: 'p_local_london',
      title: 'Camden Express Tube',
      itemPrice: 7,
      labourPrice: 10,
      customerSelectable: true
    })
    const londonBundle = await localFirst.buildPublicShopShareBundle()

    // Second shop far away in Edinburgh
    localFirst.resetState()
    localStorage.removeItem('habitual_ec_keypair')
    localStorage.removeItem('bikefix_ec_keypair')
    CryptoKeys._cachedKeyPair = null
    localFirst.setRole('shop', {
      displayName: 'Edinburgh Bikes',
      shopName: 'Edinburgh Bikes',
      geohash: 'gcvwr3q1'
    })
    await localFirst.saveShopPage({
      id: 'sp_far_edinburgh',
      url: '/',
      title: 'Edinburgh Winter Offer',
      content: '<p>Studded tyres in stock.</p>'
    })
    const edinburghBundle = await localFirst.buildPublicShopShareBundle()

    // 2. Customer sets a separate customerLocation in London (does NOT overwrite shop profile.geohash)
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Eva' })
    localFirst.setCustomerLocation({
      geohash: 'gcpvj0du',
      radiusKm: 15,
      autoUpdateOnVisit: true,
      autoDownloadNearby: false
    })
    expect(localFirst.getCustomerLocation().geohash).toBe('gcpvj0du')
    expect(localFirst.state.profile.geohash).toBe('')

    // 3. Only London shop is within 15 km; Edinburgh (~530 km away) is excluded
    const nearby = localFirst.findLocalBikeShops([londonBundle, edinburghBundle])
    expect(nearby.map((s) => s.shopId)).toEqual(['shop_camden_bikefix'])
    expect(nearby[0].distanceKm).toBeLessThan(1)

    // 4. Customer opens HomeView, opens Location panel, and clicks Download Local Shops
    const mockGeo = vi.fn((success) =>
      success({ coords: { latitude: 51.539, longitude: -0.1426 } })
    )
    const origGeo = navigator.geolocation
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: { getCurrentPosition: mockGeo }
    })

    try {
      const homeContainer = document.createElement('div')
      const cleanupHome = renderHomeView(homeContainer, {
        getPublicShops(cb) {
          cb([londonBundle, edinburghBundle])
          return () => {}
        }
      })

      // autoUpdateOnVisit triggered geolocation on visit
      expect(mockGeo).toHaveBeenCalledTimes(1)

      // Open Location panel & click Download Local Shops
      homeContainer.querySelector('[data-testid="btn-toggle-customer-location"]').click()
      homeContainer.querySelector('[data-testid="btn-download-local-shops"]').click()
      await new Promise((r) => setTimeout(r, 80))

      // Verified local London shop's public page & customer part were downloaded; faraway Edinburgh shop was NOT
      expect(localFirst.state.shopPages.some((p) => p.id === 'sp_local_london')).toBe(true)
      expect(localFirst.state.shopPages.some((p) => p.id === 'sp_far_edinburgh')).toBe(false)
      expect(localFirst.state.parts.some((p) => p.id === 'p_local_london')).toBe(true)
      cleanupHome()
    } finally {
      Object.defineProperty(navigator, 'geolocation', {
        configurable: true,
        value: origGeo
      })
    }
  })

  it('hides the page edit button unless user is a Bike Shop Owner and renders shop Markdown safely (blocking XSS)', async () => {
    // 1. Bike Shop Owner creates a signed shop page + Customer Menu item and publishes to shop_public
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'home_intro',
      url: '/',
      title: 'Bikefix Servicing',
      content: '## Workshop Rates\n\n**Full Service** & [repairs](/repairs)',
      Weight: 1
    })
    await localFirst.savePart({
      id: 'p_camden_edit_1',
      title: 'Full Service',
      itemPrice: 0,
      labourPrice: 65,
      customerSelectable: true
    })
    const camdenBundle = await localFirst.buildPublicShopShareBundle()
    const mockApp = {
      getPublicShops(cb) {
        cb([camdenBundle])
        return () => {}
      }
    }

    // 2. Bike Shop Owner DOES see the edit button for their own shop page, pointing to /pages?edit=home_intro
    localFirst.setSelectedShop('shop_camden_bikefix', camdenBundle.ownerPublicKey)
    const ownerHome = document.createElement('div')
    const cleanupOwner = renderHomeView(ownerHome, mockApp)
    const editBtn = ownerHome.querySelector('[data-testid="btn-edit-page-home_intro"]')
    expect(editBtn).not.toBeNull()
    expect(editBtn.getAttribute('href')).toBe('/pages?edit=home_intro')
    cleanupOwner()

    // 3. Customer, Mechanic, and Receptionist must NOT see the edit button on HomeView
    for (const nonOwnerRole of ['customer', 'mechanic', 'receptionist']) {
      localFirst.resetState()
      localFirst.setRole(nonOwnerRole, { displayName: 'StaffOrCust' })
      await localFirst.applyPublicShopBundleForCustomer(camdenBundle)
      const c = document.createElement('div')
      const cleanup = renderHomeView(c, mockApp)
      expect(c.querySelector('[data-testid="btn-edit-page-home_intro"]')).toBeNull()
      cleanup()
    }

    // 4. Even if a shop saves raw <script> or javascript: link in Markdown, HomeView escapes it for customers
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'sp_xss_attempt',
      url: '/',
      title: 'Untrusted Shop Note',
      content: '**Open** <script>window.__xss=1</script> [bad](javascript:alert(1))',
      Weight: 6
    })
    localFirst.setSelectedShop('shop_camden_bikefix')
    const custHome = document.createElement('div')
    const cleanupCustHome = renderHomeView(custHome, {})
    expect(custHome.querySelector('script')).toBeNull()
    expect(custHome.innerHTML).toContain('<strong>Open</strong>')
    expect(custHome.innerHTML).not.toContain('javascript:alert')
    cleanupCustHome()
  })

  it('lets customers pick a bike shop when adding a job and imports that shop public parts list without a personal parts list', async () => {
    // 1. Bike Shop Owner creates one public part and one shop-only part, then builds a signed public bundle
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Soho Cycles',
      openingHours: 'Mon-Sat 9:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_soho_public',
      title: 'Hydraulic Brake Bleed',
      category: 'Brakes',
      itemPrice: 10,
      labourPrice: 25,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_soho_internal',
      title: 'Internal Press Tooling',
      category: 'Workshop',
      itemPrice: 50,
      labourPrice: 50,
      customerSelectable: false
    })
    const publicBundle = await localFirst.buildPublicShopShareBundle()
    expect(publicBundle.publicParts.map((p) => p.id)).toEqual(['p_soho_public'])

    // 2. Fresh Customer device with NO parts of their own
    localFirst.clearSubscribers()
    localStorage.clear()
    CryptoKeys._cachedKeyPair = null
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Sam' })

    expect(localFirst.seedDefaultPartsForShop()).toEqual([])
    expect(localFirst.getSelectablePartsForRole()).toEqual([])

    const ineligibleNoHoursBundle = {
      ...publicBundle,
      shopId: 'shop_no_hours',
      shopName: 'No Hours Workshop',
      openingHours: ''
    }
    const ineligibleNoMenuBundle = {
      ...publicBundle,
      shopId: 'shop_no_menu',
      shopName: 'No Menu Workshop',
      publicParts: []
    }
    const custContainer = document.createElement('div')
    const cleanupJobs = renderJobsView(custContainer, {
      getPublicShops(cb) {
        cb([publicBundle, ineligibleNoHoursBundle, ineligibleNoMenuBundle])
        return () => {}
      }
    })

    // Customers do not see a personal Parts Catalogue button
    expect(custContainer.querySelector('[data-testid="btn-parts-catalogue"]')).toBeNull()

    // Customer clicks "+ Job" to book a repair
    custContainer.querySelector('#btn-toggle-create').click()

    // Removed "Pick Part (optional)" dropdown must not be present
    expect(custContainer.querySelector('#new-job-part-select')).toBeNull()

    const shopSelect = custContainer.querySelector('[data-testid="new-job-shop-select"]')
    expect(shopSelect).not.toBeNull()
    expect(shopSelect.textContent).toContain('Soho Cycles')
    // Shops that would not appear on the map (missing hours or no Customer Menu) must be hidden!
    expect(shopSelect.textContent).not.toContain('No Hours Workshop')
    expect(shopSelect.textContent).not.toContain('No Menu Workshop')
    expect(custContainer.querySelector('[data-testid="new-job-part-results"]').textContent).toContain(
      'Select a bike shop above'
    )

    // Shops without a Customer Menu cannot be selected even directly via bundle import
    const appliedNoMenu = await localFirst.applyPublicShopBundleForCustomer(ineligibleNoMenuBundle)
    expect(appliedNoMenu).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')

    // Customer selects "Soho Cycles" -> imports its verified public parts list & hides the shop dropdown!
    shopSelect.value = publicBundle.shopId
    shopSelect.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 100))

    // Once a bike shop is selected, the "Select Bike Shop" dropdown is hidden
    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).toBeNull()

    const statusText = custContainer.querySelector('[data-testid="new-job-shop-import-status"]').textContent
    expect(statusText).toContain('Loaded 1 verified Customer Menu item(s) from Soho Cycles')

    const resultsText = custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(resultsText).toContain('Hydraulic Brake Bleed')
    expect(resultsText).not.toContain('Internal Press Tooling')

    // Clearing the selected shop (as the footer × button does) brings back the shop dropdown
    localFirst.setSelectedShop('')
    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).not.toBeNull()
    const reselect = custContainer.querySelector('[data-testid="new-job-shop-select"]')
    reselect.value = publicBundle.shopId
    reselect.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 100))
    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).toBeNull()

    // Customer stages the imported public part and saves the job
    custContainer.querySelector('#new-bike-make').value = 'Specialized'
    custContainer.querySelector('#new-bike-model').value = 'Sirrus'
    custContainer
      .querySelector('[data-action="stage-new-job-part"][data-part-id="p_soho_public"]')
      .click()
    custContainer.querySelector('#btn-save-job').click()

    const savedJob = localFirst.state.habits.find((j) => j.name === 'Specialized Sirrus')
    expect(savedJob).toBeDefined()
    expect(savedJob.shopId).toBe(publicBundle.shopId)
    expect(savedJob.shopName).toBe('Soho Cycles')
    expect(savedJob.services.some((s) => s.partId === 'p_soho_public')).toBe(true)

    cleanupJobs()
  })

  it('requires opening hours, customer-available parts, and cloud sync before listing a bike shop on the public map', async () => {
    // 1. Bike Shop Owner sets location only (no opening hours, no customer-available parts)
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Hackney Spoke',
      geohash: 'gcpvj0du'
    })

    const initialReadiness = localFirst.getMapListingReadiness()
    expect(initialReadiness.hasLocation).toBe(true)
    expect(initialReadiness.hasOpeningHours).toBe(false)
    expect(initialReadiness.hasPublicParts).toBe(false)
    expect(initialReadiness.listedOnMap).toBe(false)

    // JobsView clearly informs the bike shop owner they will not be listed on the map yet
    const shopContainer = document.createElement('div')
    const cleanupShop = renderJobsView(shopContainer, {})
    const notice = shopContainer.querySelector('[data-testid="map-listing-notice"]')
    expect(notice).not.toBeNull()
    expect(notice.textContent).toContain('Not listed on the public map yet')
    expect(notice.textContent).toContain('opening hours')
    expect(notice.textContent).toContain('Customer Menu')
    expect(notice.textContent).toContain('synced to the cloud')
    cleanupShop()

    // Public bundle without opening hours or customer-selectable parts is NOT eligible for the map
    const incompleteBundle = await localFirst.buildPublicShopShareBundle()
    expect(incompleteBundle.mapListed).toBe(false)
    expect(localFirst.isShopEligibleForPublicMap(incompleteBundle)).toBe(false)

    // Customer HomeView does NOT show the incomplete shop on the public map
    localFirst.setRole('customer', { displayName: 'Pat' })
    const homeBefore = document.createElement('div')
    const cleanupHomeBefore = renderHomeView(homeBefore, {
      getPublicShops(cb) {
        cb([incompleteBundle])
        return () => {}
      }
    })
    expect(homeBefore.querySelector('[data-testid="btn-toggle-shop-map"]')).toBeNull()
    cleanupHomeBefore()

    // 2. Owner adds opening hours + a customer-selectable part -> now eligible for public map with opening hours displayed
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Hackney Spoke',
      geohash: 'gcpvj0du',
      openingHours: 'Tue-Sat 09:30-18:00'
    })
    await localFirst.savePart({
      id: 'p_hackney_tune',
      title: 'Gear Tune-Up',
      itemPrice: 0,
      labourPrice: 25,
      customerSelectable: true
    })

    const readyBundle = await localFirst.buildPublicShopShareBundle()
    expect(readyBundle.openingHours).toBe('Tue-Sat 09:30-18:00')
    expect(readyBundle.mapListed).toBe(true)
    expect(localFirst.isShopEligibleForPublicMap(readyBundle)).toBe(true)

    localFirst.setRole('customer', { displayName: 'Pat' })
    const homeAfter = document.createElement('div')
    const cleanupHomeAfter = renderHomeView(homeAfter, {
      getPublicShops(cb) {
        cb([readyBundle])
        return () => {}
      }
    })
    const mapBtn = homeAfter.querySelector('[data-testid="btn-toggle-shop-map"]')
    expect(mapBtn).not.toBeNull()
    mapBtn.click()
    const pin = homeAfter.querySelector('[data-testid="map-shop-pin-shop_hackney_spoke"]')
    expect(pin).not.toBeNull()
    expect(pin.textContent).toContain('Tue-Sat 09:30-18:00')
    expect(pin.textContent).toContain('1 menu items')
    cleanupHomeAfter()
  })

  it('provides a header-only parts CSV template with Visible to Customer and imports that column', () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })

    const template = localFirst.getPartsCsvTemplate()
    const lines = template.trim().split('\n')
    expect(lines.length).toBe(1)
    expect(lines[0]).toBe(
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer'
    )

    const csvWithVisibility = [
      lines[0],
      'P1,Brakes,Shimano,Brake Pads,4.5,12,8,Replace pads,0,SUP1,BP-1,,,,Yes',
      'P2,Workshop,Park Tool,Frame Jig,50,0,80,Internal,0,SUP1,FJ-1,,,,No',
      'P3,Tyres,Schwalbe,Marathon Plus,18,35,10,,0,SUP2,MP-700,,,,true'
    ].join('\n')

    const res = localFirst.importPartsFromCsv(csvWithVisibility)
    expect(res.importedCount).toBe(3)
    expect(localFirst.getPart('P1').customerSelectable).toBe(true)
    expect(localFirst.getPart('P2').customerSelectable).toBe(false)
    expect(localFirst.getPart('P3').customerSelectable).toBe(true)

    const shopContainer = document.createElement('div')
    const cleanup = renderJobsView(shopContainer, {})
    shopContainer.querySelector('[data-testid="btn-parts-catalogue"]').click()
    expect(shopContainer.querySelector('[data-testid="btn-download-parts-csv-template"]')).not.toBeNull()
    // Parts panel uses the same grouped part-picker display as adding parts to a job
    expect(shopContainer.querySelectorAll('[data-testid="parts-catalogue-table"] .part-picker-row').length).toBe(3)
    cleanup()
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

  it('associates a private shop-only part record with public parts and supports booking accept/reject with drop-off times', async () => {
    // 1. Bike shop saves a Customer Menu part with private shop-only fields
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      openingHours: 'Mon-Fri 9:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'part_brake_tune',
      title: 'Hydraulic Brake Service',
      category: 'Brakes',
      itemPrice: 12,
      labourPrice: 30,
      cost: 5.75,
      lastOrder: '2026-11-18',
      orderedBy: 'Alex',
      supplierId: 'SUP_MAD',
      supplierPartNo: 'SH-BLEED-1',
      internalNotes: 'Wholesale fluid bin 4',
      customerSelectable: true
    })

    // Private part is linked by partId for the shop and stored in the encrypted parts bucket
    const priv = localFirst.getPrivatePart('part_brake_tune')
    expect(priv).not.toBeNull()
    expect(priv.cost).toBe(5.75)
    expect(priv.lastOrder).toBe('2026-11-18')
    expect(priv.orderedBy).toBe('Alex')
    expect(priv.internalNotes).toBe('Wholesale fluid bin 4')

    const buckets = localFirst.splitPayloadIntoBuckets(localFirst.getPayloadFromState())
    expect(buckets.parts.privateParts.part_brake_tune.cost).toBe(5.75)

    // Public bundle strips ALL private fields
    const pubBundle = await localFirst.buildPublicShopShareBundle()
    const pubPart = pubBundle.publicParts.find((p) => p.id === 'part_brake_tune')
    expect(pubPart).toBeDefined()
    expect(pubPart.cost).toBeUndefined()
    expect(pubPart.lastOrder).toBeUndefined()
    expect(pubPart.orderedBy).toBeUndefined()
    expect(pubPart.supplierId).toBeUndefined()
    expect(pubPart.internalNotes).toBeUndefined()

    // 2. Booking accept (with customer + shop drop-off times) and reject (with reason)
    await localFirst.saveJob({
      id: 'job_booking_1',
      name: 'Brompton P Line',
      shopId: 'shop_camden_cycles',
      services: [{ id: 's1', type: 'part', partId: 'part_brake_tune', title: 'Hydraulic Brake Service', price: 42, num: 1 }],
      booking: {
        status: 'pending',
        customerDropOffTime: '2026-11-28 09:30',
        shopConfirmedTime: '',
        rejectionReason: ''
      }
    })

    await localFirst.acceptJobBooking('job_booking_1', {
      shopConfirmedTime: '2026-11-28 10:15'
    })
    let job = localFirst.state.jobs.find((j) => j.id === 'job_booking_1')
    expect(job.booking.status).toBe('accepted')
    expect(job.booking.customerDropOffTime).toBe('2026-11-28 09:30')
    expect(job.booking.shopConfirmedTime).toBe('2026-11-28 10:15')

    // Shop sees private part info on JobView
    const shopJobEl = document.createElement('div')
    const cleanupShopView = renderJobView(shopJobEl, {}, { id: 'job_booking_1' })
    expect(shopJobEl.querySelector('[data-testid="private-part-info-part_brake_tune"]').textContent).toContain(
      'Wholesale fluid bin 4'
    )
    cleanupShopView()

    // Reject with reason
    await localFirst.rejectJobBooking('job_booking_1', {
      rejectionReason: 'Fully booked until Tuesday'
    })
    job = localFirst.state.jobs.find((j) => j.id === 'job_booking_1')
    expect(job.booking.status).toBe('rejected')
    expect(job.booking.rejectionReason).toBe('Fully booked until Tuesday')

    // Customer cannot access private part record
    localFirst.setRole('customer', { displayName: 'Jamie' })
    expect(localFirst.getPrivatePart('part_brake_tune')).toBeNull()
    const custJobEl = document.createElement('div')
    const cleanupCustView = renderJobView(custJobEl, {}, { id: 'job_booking_1' })
    expect(custJobEl.querySelector('[data-testid="private-part-info-part_brake_tune"]')).toBeNull()
    expect(custJobEl.querySelector('[data-testid="booking-decision-alert"]').textContent).toContain(
      'Fully booked until Tuesday'
    )
    cleanupCustView()
  })

  it('converts HTML part descriptions to Markdown, auto-marks them on the Customer Menu, and shows the description while adding a job', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix',
      openingHours: 'Mon-Fri 9:00-18:00',
      geohash: 'gcpvj0du'
    })

    // Import CSV containing 1 service with HTML Job Description and 1 plain internal part with no description
    const csv = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode',
      'SVC_STD,Standard Service,Standard Service,,0,0,95,"<p>Includes <strong>wheel truing</strong> and <a href=""https://example.com/guide"">chain check</a>.</p><script>window.__PART_XSS__=1</script>",3,,,,,',
      'PRT_INT,Transmission - Chains,KMC,X11 Chain,10.75,30,0,,0,RJC123x72,,,,'
    ].join('\n')

    const res = localFirst.importPartsFromCsv(csv)
    expect(res.importedCount).toBe(2)

    const stdSvc = localFirst.getPart('SVC_STD')
    const intPart = localFirst.getPart('PRT_INT')

    // HTML description converted to Markdown (no raw <p>/<script>) AND auto-marked for Customer Menu!
    expect(stdSvc.customerSelectable).toBe(true)
    expect(stdSvc.jobDescription).toContain('**wheel truing**')
    expect(stdSvc.jobDescription).toContain('[chain check](https://example.com/guide)')
    expect(stdSvc.jobDescription).not.toContain('<p>')
    expect(stdSvc.jobDescription).not.toContain('<script>')

    // Plain part without HTML description stays workshop-only
    expect(intPart.customerSelectable).toBe(false)

    // Opening Create Job shows the rendered Markdown description in the picker AND when staged
    const container = document.createElement('div')
    const cleanupJobs = renderJobsView(container, {})
    container.querySelector('#btn-toggle-create').click()

    const pickerDesc = container.querySelector('[data-testid="part-picker-desc-SVC_STD"]')
    expect(pickerDesc).not.toBeNull()
    expect(pickerDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    expect(pickerDesc.querySelector('script')).toBeNull()

    // Stage the service -> description is displayed as part of the job being added!
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="SVC_STD"]').click()
    const stagedDesc = container.querySelector('[data-testid="staged-part-desc-SVC_STD"]')
    expect(stagedDesc).not.toBeNull()
    expect(stagedDesc.innerHTML).toContain('<strong>wheel truing</strong>')

    // Save job -> description is persisted on the service and rendered safely on JobView
    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#btn-save-job').click()
    cleanupJobs()

    const savedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
    expect(savedJob).toBeDefined()
    expect(savedJob.services[0].description).toContain('**wheel truing**')

    const jobViewEl = document.createElement('div')
    const cleanupJobView = renderJobView(jobViewEl, {}, { id: savedJob.id })
    const jobSvcDesc = jobViewEl.querySelector('[data-testid="job-service-desc-SVC_STD"]')
    expect(jobSvcDesc).not.toBeNull()
    expect(jobSvcDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    cleanupJobView()

    // In Customer mode: tree-style picker MUST NOT show part info until the customer adds the part
    const pubBundle = await localFirst.buildPublicShopShareBundle()
    localFirst.setRole('customer', { displayName: 'Customer Tester' })
    await localFirst.applyPublicShopBundleForCustomer(pubBundle)
    localFirst.setSelectedShop(pubBundle.shopId, pubBundle.ownerPublicKey)
    const custContainer = document.createElement('div')
    const cleanupCust = renderJobsView(custContainer, {})
    custContainer.querySelector('#btn-toggle-create').click()

    expect(custContainer.querySelector('[data-testid="part-picker-desc-SVC_STD"]')).toBeNull()
    expect(
      custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).toContain('Standard Service')
    expect(
      custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).not.toContain('wheel truing')

    // Once customer clicks + Add, the information appears in the staged parts list!
    custContainer
      .querySelector('[data-action="stage-new-job-part"][data-part-id="SVC_STD"]')
      .click()
    const custStagedDesc = custContainer.querySelector('[data-testid="staged-part-desc-SVC_STD"]')
    expect(custStagedDesc).not.toBeNull()
    expect(custStagedDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    cleanupCust()
  })

  it('shows a large Markdown editor with live rendered preview in the Parts panel when Show on Customer Menu is checked', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })

    const container = document.createElement('div')
    const cleanup = renderJobsView(container, {})
    container.querySelector('[data-testid="btn-parts-catalogue"]').click()

    const mdWrap = container.querySelector('[data-testid="cat-part-markdown-editor-wrap"]')
    const custCb = container.querySelector('[data-testid="cat-part-customer-selectable"]')
    const mdInput = container.querySelector('[data-testid="cat-part-job-description"]')
    const mdPreview = container.querySelector('[data-testid="cat-part-markdown-preview"]')

    // Hidden by default when Show on Customer Menu is unchecked
    expect(mdWrap.style.display).toBe('none')

    // Checking Show on Customer Menu reveals the large Markdown editor & live preview
    custCb.checked = true
    custCb.dispatchEvent(new Event('change', { bubbles: true }))
    expect(mdWrap.style.display).toBe('block')

    // Typing Markdown updates the live preview underneath and strips raw <script>
    mdInput.value = '## Full Tune-Up\n\n- **Brake adjustment**\n- Gear indexing\n<script>window.__MD_XSS__=1</script>'
    mdInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(mdPreview.innerHTML).toContain('Full Tune-Up')
    expect(mdPreview.innerHTML).toContain('<strong>Brake adjustment</strong>')
    expect(mdPreview.querySelector('script')).toBeNull()

    // Saving the part persists the Markdown description and Customer Menu flag
    container.querySelector('#cat-part-title').value = 'Full Tune-Up'
    container.querySelector('#cat-part-item-price').value = '0'
    container.querySelector('#cat-part-labour-price').value = '60'
    container.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 80))

    const saved = localFirst.state.parts.find((p) => p.title === 'Full Tune-Up')
    expect(saved).toBeDefined()
    expect(saved.customerSelectable).toBe(true)
    expect(saved.jobDescription).toContain('**Brake adjustment**')

    // Clicking Edit on that Customer Menu part re-opens the editor visible with its Markdown & preview
    container.querySelector(`[data-testid="btn-edit-part-${saved.id}"]`).click()
    expect(
      container.querySelector('[data-testid="cat-part-markdown-editor-wrap"]').style.display
    ).toBe('block')
    expect(container.querySelector('[data-testid="cat-part-job-description"]').value).toContain(
      '## Full Tune-Up'
    )
    expect(container.querySelector('[data-testid="cat-part-markdown-preview"]').innerHTML).toContain(
      '<strong>Brake adjustment</strong>'
    )

    cleanup()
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

  it('publishes Bikefix default shop pages with thumbnails in shop_public and renders them on HomeView without a redundant Bikefix badge', async () => {
    // 1. Bikefix (the default shop: shop_bikefix) authors signed Markdown pages in Shop Pages
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    expect(localFirst.getActiveShopId()).toBe('shop_bikefix')

    const homePage = await localFirst.saveShopPage({
      id: 'sp_bikefix_home',
      url: '/',
      title: 'Bikefix Workshop',
      content: '## London Bike Repairs\n\nServing riders since **1995**.',
      image: 'https://bikefix.co.uk/bikefix.png',
      Weight: 1
    })
    const servicingPage = await localFirst.saveShopPage({
      id: 'sp_bikefix_servicing',
      url: '/servicing',
      title: 'Servicing Packages',
      content: 'Full tune-up available.',
      Weight: 2
    })

    const jobsContainer = document.createElement('div')
    const cleanupJobs = renderJobsView(jobsContainer, {})
    jobsContainer.querySelector('[data-testid="btn-shop-pages"]').click()

    // Page preview list renders a small thumbnail when the page has an image, and omits it when absent
    const homeThumb = jobsContainer.querySelector(`[data-testid="shop-page-row-thumb-${homePage.id}"]`)
    expect(homeThumb).not.toBeNull()
    expect(homeThumb.getAttribute('src')).toBe('https://bikefix.co.uk/bikefix.png')
    expect(
      jobsContainer.querySelector(`[data-testid="shop-page-row-thumb-${servicingPage.id}"]`)
    ).toBeNull()

    // Publish Bikefix's signed public bundle
    const bikefixBundle = await localFirst.buildPublicShopShareBundle()
    expect(bikefixBundle.shopId).toBe('shop_bikefix')
    expect(bikefixBundle.pages.length).toBe(2)
    cleanupJobs()

    // 2. Fresh Customer visits "/" with NO shop manually selected -> sees Bikefix's pages from shop_public
    //    with NO redundant shop badge next to the title!
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Visitor' })
    const noPagesShopBundle = {
      shopId: 'shop_menu_only_cycles',
      shopName: 'Menu Only Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 09:00-17:00',
      pages: [],
      publicParts: [
        {
          id: 'p_menu_only_1',
          shopId: 'shop_menu_only_cycles',
          title: 'Tube Fix',
          itemPrice: 5,
          labourPrice: 10,
          customerSelectable: true
        }
      ]
    }
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(homeContainer, {
      getPublicShops(cb) {
        cb([bikefixBundle, noPagesShopBundle])
        return () => {}
      }
    })

    const cards = Array.from(homeContainer.querySelectorAll('article.card'))
    expect(cards.length).toBe(1)
    expect(cards[0].getAttribute('data-shop-page-id')).toBe(homePage.id)
    expect(cards[0].querySelector('[data-testid="shop-page-badge"]')).toBeNull()
    expect(homeContainer.innerHTML).toContain('<strong>1995</strong>')

    // 3. Customer selects a bike shop that has NO pages of its own -> falls back to showing Bikefix's pages
    //    while keeping the selected shop active for booking!
    localFirst.setSelectedShop('shop_menu_only_cycles', '', [], {
      shopId: 'shop_menu_only_cycles',
      shopName: 'Menu Only Cycles',
      openingHours: 'Mon-Fri 09:00-17:00',
      geohash: 'gcpvj0du'
    })
    const fallbackCards = Array.from(homeContainer.querySelectorAll('article.card'))
    expect(fallbackCards.length).toBe(1)
    expect(fallbackCards[0].getAttribute('data-shop-page-id')).toBe(homePage.id)
    expect(homeContainer.innerHTML).toContain('<strong>1995</strong>')
    expect(homeContainer.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')).toBe(
      '/shop/menu-only-cycles/book'
    )
    cleanupHome()
  })

  it('merges additional pages and parts from both devices and prompts the user to resolve conflicting Shop Name and Opening Hours', async () => {
    // Device B (local) has its own shop name, opening hours, part, and page
    localFirst.setRole('shop', {
      displayName: 'Bob Local',
      shopName: 'Bikefix North',
      openingHours: 'Tue-Sat 08:00-17:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_north_only',
      title: 'North Branch Chain Lube',
      itemPrice: 9,
      labourPrice: 0,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_north_only',
      url: '/north',
      title: 'North Branch Info',
      content: 'North London workshop details'
    })
    const localBefore = localFirst.getPayloadFromState()

    // Device A (remote) has a DIFFERENT shop name, DIFFERENT opening hours, AND its own part + page
    const remotePayload = {
      version: 3,
      updatedAt: Date.now() + 5000,
      role: 'shop',
      profile: {
        displayName: 'Alice Remote',
        shopName: 'Bikefix Central',
        shopId: 'shop_bikefix_central',
        openingHours: 'Mon-Fri 09:00-18:00',
        geohash: 'gcpvj0du'
      },
      parts: [
        {
          id: 'p_central_only',
          shopId: 'shop_bikefix_central',
          title: 'Central Branch Brake Bleed',
          itemPrice: 15,
          labourPrice: 30,
          price: 45,
          customerSelectable: true,
          updatedAt: Date.now() + 5000
        }
      ],
      privateParts: {
        p_central_only: {
          partId: 'p_central_only',
          shopId: 'shop_bikefix_central',
          cost: 6,
          updatedAt: Date.now() + 5000
        }
      },
      shopPages: [
        {
          id: 'sp_central_only',
          shopId: 'shop_bikefix_central',
          shopName: 'Bikefix Central',
          url: '/central',
          title: 'Central Branch Info',
          content: 'Central London workshop details',
          published: true,
          updatedAt: Date.now() + 5000
        }
      ],
      bikes: [],
      jobs: [],
      deletedBikeIds: [],
      deletedPartIds: [],
      deletedShopPageIds: [],
      deletedJobIds: [],
      updateLog: []
    }

    // 1. Merge combines BOTH parts and BOTH pages under one unified shopId
    const merged = localFirst.mergeStatePayloads(localBefore, remotePayload)
    expect(merged.parts.map((p) => p.id).sort()).toEqual(['p_central_only', 'p_north_only'])
    expect(merged.shopPages.map((p) => p.id).sort()).toEqual(['sp_central_only', 'sp_north_only'])
    expect(new Set(merged.parts.map((p) => p.shopId)).size).toBe(1)
    expect(new Set(merged.shopPages.map((p) => p.shopId)).size).toBe(1)

    // 2. Conflict detector flags both Shop Name and Opening Hours
    const conflicts = localFirst.detectSyncProfileConflicts(localBefore, remotePayload, merged)
    expect(conflicts).not.toBeNull()
    expect(conflicts.fields.shopName).toEqual({
      local: 'Bikefix North',
      remote: 'Bikefix Central',
      current: 'Bikefix Central'
    })
    expect(conflicts.fields.openingHours).toEqual({
      local: 'Tue-Sat 08:00-17:00',
      remote: 'Mon-Fri 09:00-18:00',
      current: 'Mon-Fri 09:00-18:00'
    })

    // 3. Render SyncView conflict prompt and choose local shopName + remote openingHours
    localFirst.applyPayloadToState(merged)
    localFirst.saveState(true)
    localFirst.pendingProfileConflicts = conflicts

    const syncContainer = document.createElement('div')
    renderSyncView(syncContainer, {})
    expect(syncContainer.querySelector('[data-testid="profile-conflict-card"]')).not.toBeNull()

    syncContainer.querySelector('[data-testid="conflict-choice-shopName-local"]').checked = true
    syncContainer.querySelector('[data-testid="conflict-choice-openingHours-remote"]').checked = true
    syncContainer.querySelector('[data-testid="btn-resolve-profile-conflicts"]').click()

    expect(localFirst.pendingProfileConflicts).toBeNull()
    expect(syncContainer.querySelector('[data-testid="profile-conflict-card"]')).toBeNull()
    expect(localFirst.state.profile.shopName).toBe('Bikefix North')
    expect(localFirst.state.profile.shopId).toBe('shop_bikefix_north')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Fri 09:00-18:00')
    // Device-local displayName stays untouched!
    expect(localFirst.state.profile.displayName).toBe('Bob Local')
    // ALL merged parts AND ALL merged pages remain visible under the chosen shopId!
    expect(localFirst.getPartsCatalogue().map((p) => p.id).sort()).toEqual([
      'p_central_only',
      'p_north_only'
    ])
    expect(localFirst.getShopPages().map((p) => p.id).sort()).toEqual([
      'sp_central_only',
      'sp_north_only'
    ])

    // 4. Fresh empty device pairing produces NO conflict prompt
    expect(
      localFirst.detectSyncProfileConflicts({ profile: { shopName: '', openingHours: '' } }, remotePayload)
    ).toBeNull()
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

  it('switches roles cleanly without snapping back during live sync, supports Cancel, and preserves shop profile on /login', () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Bristol Bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcnht800'
    })

    const container = document.createElement('div')
    renderJobsView(container, {})

    // Clicking #btn-switch-role opens the role switcher WITHOUT wiping state.role to null
    container.querySelector('#btn-switch-role').click()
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

    // Switching to Bike Shop Owner setup must survive a live sync event
    container.querySelector('#btn-switch-role').click()
    container.querySelector('#btn-choose-shop').click()
    expect(container.querySelector('[data-testid="shop-owner-setup"]')).not.toBeNull()
    localFirst.emitChange('multi_device_sync', { syncCode: 'TEST' })
    expect(container.querySelector('[data-testid="shop-owner-setup"]')).not.toBeNull()

    // Back -> Mechanic -> Receptionist -> Customer
    container.querySelector('#btn-onboarding-back').click()
    container.querySelector('#btn-choose-mechanic').click()
    expect(localFirst.state.role).toBe('mechanic')

    container.querySelector('#btn-switch-role').click()
    container.querySelector('#btn-choose-receptionist').click()
    expect(localFirst.state.role).toBe('receptionist')

    // Switching to Customer on LoginView must NOT wipe shopName or openingHours
    const loginContainer = document.createElement('div')
    renderLoginView(loginContainer, {})
    loginContainer.querySelector('#btn-role-customer').click()
    expect(localFirst.state.role).toBe('customer')
    expect(localFirst.state.profile.shopName).toBe('Bristol Bikefix')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
  })

  it('resolves all dedicated routes (/jobs/new, /parts, /pages, /jobs/:id, /profile) with trailing-slash normalization, deep-link prefill, and role guards', async () => {
    // 1. Verify route table & trailing-slash normalization
    expect(normalizePath('/')).toBe('/')
    expect(normalizePath('/parts/')).toBe('/parts')
    expect(normalizePath('/jobs/new///')).toBe('/jobs/new')

    expect(matchRoute('/').route.name).toBe('home')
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
    expect(newJobEl.querySelector('#new-bike-make').value).toBe('Brompton')
    expect(newJobEl.querySelector('#new-bike-model').value).toBe('T Line')
    expect(newJobEl.querySelector('#new-job-dropoff-time').value).toBe('2026-12-05 09:30')
    expect(newJobEl.querySelector('#new-job-notes').value).toBe('Rear brake spongy')
    expect(newJobEl.querySelector('[data-testid="new-job-staged-parts"]').textContent).toContain(
      'Hydraulic Bleed'
    )
    cleanupNew()

    // 3. Bike Shop Owner: /parts opens Parts panel & /pages opens Shop Pages panel directly
    const partsEl = document.createElement('div')
    const cleanupParts = renderJobsView(partsEl, {}, {}, { section: 'parts' })
    expect(partsEl.querySelector('[data-testid="parts-catalogue-panel"]')).not.toBeNull()
    expect(partsEl.querySelector('.jobs-title').textContent.trim()).toBe('Parts Catalogue')
    cleanupParts()

    const pagesEl = document.createElement('div')
    const cleanupPages = renderJobsView(pagesEl, {}, {}, { section: 'pages' })
    expect(pagesEl.querySelector('[data-testid="shop-pages-panel"]')).not.toBeNull()
    expect(pagesEl.querySelector('.jobs-title').textContent.trim()).toBe('Shop Pages')
    cleanupPages()

    // 4. Customer visiting /parts and /pages gets helpful role notices (never blank screen)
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

  it('routes /shop/:shopSlug and /shop/:shopSlug/book and switches front-page book-in link only when a shop is selected', () => {
    expect(shopIdToSlug('shop_regents_bikeworks')).toBe('regents-bikeworks')
    expect(slugToShopId('regents-bikeworks')).toBe('shop_regents_bikeworks')
    expect(slugToShopId('shop_regents_bikeworks')).toBe('shop_regents_bikeworks')
    expect(getShopStorefrontPath('shop_regents_bikeworks')).toBe('/shop/regents-bikeworks')
    expect(getShopStorefrontPath('shop_regents_bikeworks', '/servicing')).toBe(
      '/shop/regents-bikeworks/servicing'
    )
    expect(getShopBookingPath('shop_regents_bikeworks')).toBe('/shop/regents-bikeworks/book')

    expect(matchRoute('/shop/regents-bikeworks')).toMatchObject({
      route: { name: 'shop-home' },
      params: { shopSlug: 'regents-bikeworks' }
    })
    expect(matchRoute('/shop/regents-bikeworks/book')).toMatchObject({
      route: { name: 'shop-book', meta: { section: 'new-job' } },
      params: { shopSlug: 'regents-bikeworks' }
    })
    expect(matchRoute('/shop/regents-bikeworks/jobs/new')).toMatchObject({
      route: { name: 'shop-job-new', meta: { section: 'new-job' } },
      params: { shopSlug: 'regents-bikeworks' }
    })
    expect(matchRoute('/shop/regents-bikeworks/servicing')).toMatchObject({
      route: { name: 'shop-page' },
      params: { shopSlug: 'regents-bikeworks', pageSlug: 'servicing' }
    })

    // Front page "book in" button keeps Bikebook URL when NO shop is selected
    const homeEl = document.createElement('div')
    const cleanupHome = renderHomeView(homeEl, {})
    const bookBtn = homeEl.querySelector('[data-testid="home-book-in-btn"]')
    expect(bookBtn.getAttribute('href')).toBe('https://bikebook.co.uk/mechanic/bikefix/book')

    // Once a bike shop is selected, "book in" switches to that shop's dedicated booking URL
    localFirst.setSelectedShop('shop_regents_bikeworks', 'pk_regents', [], {
      shopId: 'shop_regents_bikeworks',
      shopName: 'Regents Bikeworks'
    })
    expect(bookBtn.getAttribute('href')).toBe('/shop/regents-bikeworks/book')

    // Clearing the selected shop switches "book in" right back to Bikebook
    localFirst.setSelectedShop('')
    expect(bookBtn.getAttribute('href')).toBe('https://bikebook.co.uk/mechanic/bikefix/book')
    cleanupHome()
  })

  it('auto-calculates "Max price before contacting you" as 10% above selected items until the user edits it', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_max_1',
      title: 'Full Gear Service',
      itemPrice: 15,
      labourPrice: 45, // £60 total
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_max_2',
      title: 'Inner Tube',
      itemPrice: 8,
      labourPrice: 12, // £20 total
      customerSelectable: true
    })

    const container = document.createElement('div')
    const cleanup = renderJobsView(container, {}, {}, { section: 'new-job' })

    // Label says "Max price before contacting you (£)"
    expect(container.textContent).toContain('Max price before contacting you (£)')
    const maxPriceInput = container.querySelector('#new-service-price')
    expect(maxPriceInput.value).toBe('45')

    // Adding a £60 item -> automatically sets max price to £66.00 (+10%)
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_1"]').click()
    expect(maxPriceInput.value).toBe('66.00')

    // Adding a £20 item (£80 total) -> automatically updates to £88.00 (+10%)
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_2"]').click()
    expect(maxPriceInput.value).toBe('88.00')

    // Changing quantity of first item to 2 (£120 + £20 = £140) -> £154.00 (+10%)
    const qtyInput = container.querySelector('[data-stage-qty-idx="0"]')
    qtyInput.value = '2'
    qtyInput.dispatchEvent(new Event('change', { bubbles: true }))
    expect(maxPriceInput.value).toBe('154.00')

    // Adding £10 additional labour (£150 total) -> £165.00 (+10%)
    const labourInput = container.querySelector('#new-labour-price')
    labourInput.value = '10'
    labourInput.dispatchEvent(new Event('input', { bubbles: true }))
    expect(maxPriceInput.value).toBe('165.00')

    // Once user manually edits the max price, further item changes do NOT overwrite it!
    maxPriceInput.value = '200'
    maxPriceInput.dispatchEvent(new Event('input', { bubbles: true }))
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="p_max_2"]').click()
    expect(maxPriceInput.value).toBe('200')

    // Saving the job persists maxPrice through serialization & displays it on JobView
    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#btn-save-job').click()
    cleanup()

    const savedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
    expect(savedJob.maxPrice).toBe(200)

    const payload = localFirst.getPayloadFromState()
    localFirst.resetState()
    localFirst.applyPayloadToState(payload)
    expect(localFirst.state.jobs.find((j) => j.id === savedJob.id)?.maxPrice).toBe(200)

    const detailEl = document.createElement('div')
    const cleanupDetail = renderJobView(detailEl, {}, { id: savedJob.id })
    expect(detailEl.querySelector('[data-testid="job-max-price-display"]').textContent).toContain(
      '£200.00'
    )
    cleanupDetail()
  })

  it('pins the default bikefix shop to its configured ECDSA public key and auto-selects it for visitors unless dismissed', async () => {
    // 1. Verify exact default bikefix constants and that the pinned key is a valid WebCrypto P-256 SPKI key
    expect(DEFAULT_SHOP_ID).toBe('shop_bikefix')
    expect(DEFAULT_SHOP_NAME).toBe('bikefix')
    expect(DEFAULT_SHOP_PUBLIC_KEY).toBe(
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEXg2+VdFg8YqMsbxwFd/6XQg3RT5HM3cQ4EM6Li1Y2anmV7/qHYCnPfp4jkdqyzbkk4dnKWzfjI6XH03HoXXI6g=='
    )
    const verifiedSpki = await CryptoKeys.verifySignature(
      DEFAULT_SHOP_PUBLIC_KEY,
      'invalid-sig',
      'test'
    )
    expect(verifiedSpki).toBe(false)

    // 2. Build a signed 'bikefix' bundle (with Customer Menu) and a spoofed 'shop_bikefix' bundle from another key
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'bikefix',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_bfx_default_1',
      title: 'Bikefix Standard Service',
      itemPrice: 0,
      labourPrice: 65,
      customerSelectable: true
    })
    const realBikefixBundle = await localFirst.buildPublicShopShareBundle()
    const realBikefixPk = realBikefixBundle.ownerPublicKey

    // Generate a second distinct keypair for a spoofed bundle claiming shopId 'shop_bikefix'
    CryptoKeys._cachedKeyPair = null
    localStorage.removeItem('habitual_ec_keypair')
    localStorage.removeItem('bikefix_ec_keypair')
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Spoofer',
      shopName: 'bikefix',
      openingHours: '24/7',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_spoof_1',
      title: 'Spoofed Service',
      itemPrice: 0,
      labourPrice: 1,
      customerSelectable: true
    })
    const spoofedBundle = await localFirst.buildPublicShopShareBundle()
    expect(spoofedBundle.ownerPublicKey).not.toBe(realBikefixPk)

    // 3. Production matching (allowUnpinnedFallback = false) ONLY matches the pinned public key
    expect(
      localFirst.findDefaultBikefixBundle([spoofedBundle], realBikefixPk, false)
    ).toBeNull()
    expect(
      localFirst.findDefaultBikefixBundle([spoofedBundle, realBikefixBundle], realBikefixPk, false)
        ?.ownerPublicKey
    ).toBe(realBikefixPk)

    // 4. Fresh visitor (role unset) automatically selects the pinned bikefix shop & loads its Customer Menu
    localFirst.resetState()
    const autoApplied = await localFirst.maybeAutoSelectDefaultShop(
      [spoofedBundle, realBikefixBundle],
      realBikefixPk
    )
    expect(autoApplied).toBe(true)
    expect(localFirst.getSelectedShopId()).toBe('shop_bikefix')
    expect(localFirst.getSelectedShopPublicKey()).toBe(realBikefixPk)
    expect(localFirst.getSelectedShopInfo()?.shopName).toBe('bikefix')
    expect(localFirst.getSelectablePartsForRole('shop_bikefix').map((p) => p.id)).toEqual([
      'p_bfx_default_1'
    ])

    // 5. Clearing the selected shop (footer ×) sets defaultShopDismissed=true so it does NOT re-auto-select
    localFirst.setSelectedShop('')
    expect(localFirst.getSelectedShopId()).toBe('')
    expect(localFirst.isDefaultShopDismissed()).toBe(true)
    const afterDismiss = await localFirst.maybeAutoSelectDefaultShop(
      [realBikefixBundle],
      realBikefixPk
    )
    expect(afterDismiss).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')

    // 6. Workshop roles (e.g. another bike shop owner) do NOT get bikefix auto-selected
    localFirst.resetState()
    localFirst.setRole('shop', { displayName: 'Other Owner', shopName: 'Camden Cycles' })
    const forShopOwner = await localFirst.maybeAutoSelectDefaultShop(
      [realBikefixBundle],
      realBikefixPk
    )
    expect(forShopOwner).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')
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

  it('lists, selects, refreshes, removes, and clears cached bike shops on /sync without affecting a shop owner own data', async () => {
    // 1. Build two signed public shop bundles
    localFirst.setRole('shop', {
      displayName: 'Camden Owner',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_cache_camden_1',
      title: 'Camden Puncture Fix',
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_cache_camden_1',
      url: '/',
      title: 'Camden Info',
      content: 'Welcome to Camden!',
      Weight: 1
    })
    const camdenBundle = {
      ...(await localFirst.buildPublicShopShareBundle()),
      verifiedShop: true,
      verifiedCustomerCount: 3
    }

    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Hackney Owner',
      shopName: 'Hackney Spoke',
      geohash: 'gcpvj0du',
      openingHours: 'Tue-Sat 09:30-18:00'
    })
    await localFirst.savePart({
      id: 'p_cache_hackney_1',
      title: 'Hackney Brake Bleed',
      itemPrice: 10,
      labourPrice: 25,
      customerSelectable: true
    })
    const hackneyBundle = await localFirst.buildPublicShopShareBundle()

    // 2. Customer caches both shops locally + in mocked SimpleIDB
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Alex' })
    localFirst.setCustomerLocation({ geohash: 'gcpvj0du', radiusKm: 15 })
    await localFirst.downloadLocalShopsPublicContent([camdenBundle, hackneyBundle])

    const idbStore = { shop_public: [camdenBundle, hackneyBundle] }
    const mockSimpleIDB = {
      get: async (k) => idbStore[k],
      set: async (k, v) => {
        idbStore[k] = v
      }
    }

    const syncEl = document.createElement('div')
    renderSyncView(syncEl, { SimpleIDB: mockSimpleIDB })
    await new Promise((r) => setTimeout(r, 60))

    // Both cached shops appear with counts & verified badge on Camden Bikefix
    const section = syncEl.querySelector('[data-testid="cached-shops-section"]')
    expect(section).not.toBeNull()
    expect(section.textContent).toContain('Cached Bike Shops (2)')
    expect(section.textContent).toContain('Camden Bikefix')
    expect(section.textContent).toContain('Hackney Spoke')
    expect(section.querySelector('[data-testid="cached-shop-verified-badge"]')).not.toBeNull()

    // Select Hackney Spoke directly from the cached shops list
    syncEl
      .querySelector('[data-action="select-cached-shop"][data-shop-id="shop_hackney_spoke"]')
      .click()
    await new Promise((r) => setTimeout(r, 60))
    expect(localFirst.getSelectedShopId()).toBe('shop_hackney_spoke')

    // Remove Hackney Spoke -> clears its parts, IDB entry, and active selection while keeping Camden Bikefix
    syncEl
      .querySelector('[data-action="remove-cached-shop"][data-shop-id="shop_hackney_spoke"]')
      .click()
    await new Promise((r) => setTimeout(r, 60))
    expect(localFirst.getSelectedShopId()).toBe('')
    expect(localFirst.state.parts.some((p) => p.shopId === 'shop_hackney_spoke')).toBe(false)
    expect(localFirst.state.parts.some((p) => p.shopId === 'shop_camden_bikefix')).toBe(true)
    expect(idbStore.shop_public.map((b) => b.shopId)).toEqual(['shop_camden_bikefix'])

    // Clear All Cache removes remaining cached shop & empties IDB
    syncEl.querySelector('[data-testid="btn-clear-all-cached-shops"]').click()
    await new Promise((r) => setTimeout(r, 60))
    expect(localFirst.state.parts.length).toBe(0)
    expect(localFirst.state.shopPages.length).toBe(0)
    expect(idbStore.shop_public).toEqual([])
    expect(syncEl.querySelector('[data-testid="cached-shops-section"]').textContent).toContain(
      'Cached Bike Shops (0)'
    )

    // 3. Bike Shop Owner's own workshop data is NEVER listed or removed as a cached external shop
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Own Shop',
      shopName: 'My Own Workshop',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Fri 09:00-17:00'
    })
    await localFirst.savePart({
      id: 'p_own_workshop',
      title: 'My Own Service',
      itemPrice: 0,
      labourPrice: 40,
      customerSelectable: true
    })
    localFirst.state.parts.push({ ...camdenBundle.publicParts[0] })
    expect(localFirst.getCachedShops().map((s) => s.shopId)).toEqual(['shop_camden_bikefix'])
    await localFirst.clearAllCachedShops()
    expect(localFirst.state.parts.map((p) => p.id)).toEqual(['p_own_workshop'])
  })

  it('stores compact max 200x200 Base64 data URL pictures on parts, publishes them in shop_public, and displays thumbnails in catalogue & customer picker', async () => {
    // 1. 200x200 max bounding-box dimension calculation (landscape, portrait, square, no upscaling)
    expect(computeTargetDimensions(1000, 500, 200, 200)).toEqual({ width: 200, height: 100 })
    expect(computeTargetDimensions(500, 1000, 200, 200)).toEqual({ width: 100, height: 200 })
    expect(computeTargetDimensions(800, 800, 200, 200)).toEqual({ width: 200, height: 200 })
    expect(computeTargetDimensions(120, 80, 200, 200)).toEqual({ width: 120, height: 80 })

    // 2. Bike Shop Owner adds a Customer Menu part with a Base64 data URL image in /parts
    const sampleBase64Img = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA=='
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })

    const partsEl = document.createElement('div')
    const cleanupParts = renderJobsView(partsEl, {}, {}, { section: 'parts' })
    partsEl.querySelector('#cat-part-title').value = 'Tanwall Folding Tyre'
    partsEl.querySelector('#cat-part-category').value = 'Tyres'
    partsEl.querySelector('#cat-part-item-price').value = '42'
    partsEl.querySelector('#cat-part-labour-price').value = '12'
    partsEl.querySelector('[data-testid="cat-part-image"]').value = sampleBase64Img
    partsEl
      .querySelector('[data-testid="cat-part-image"]')
      .dispatchEvent(new Event('input', { bubbles: true }))
    expect(partsEl.querySelector('[data-testid="cat-part-image-preview"]').getAttribute('src')).toBe(
      sampleBase64Img
    )
    partsEl.querySelector('[data-testid="cat-part-customer-selectable"]').checked = true
    partsEl.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 80))

    const savedPart = localFirst
      .getPartsCatalogue()
      .find((p) => p.title === 'Tanwall Folding Tyre')
    expect(savedPart).toBeDefined()
    expect(savedPart.image).toBe(sampleBase64Img)

    // Thumbnail renders in the Shop Parts Catalogue
    const catThumb = partsEl.querySelector(`[data-testid="catalogue-part-thumb-${savedPart.id}"]`)
    expect(catThumb).not.toBeNull()
    expect(catThumb.getAttribute('src')).toBe(sampleBase64Img)

    // Dangerous javascript: image URLs are stripped before saving
    partsEl.querySelector('#cat-part-title').value = 'Bad URL Part'
    partsEl.querySelector('[data-testid="cat-part-image"]').value = 'javascript:alert(1)'
    partsEl.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 80))
    const badUrlPart = localFirst.getPartsCatalogue().find((p) => p.title === 'Bad URL Part')
    expect(badUrlPart.image).toBeUndefined()
    cleanupParts()

    // 3. Base64 image persists through E2EE backup/restore AND into shop_public bundle
    const payload = localFirst.getPayloadFromState()
    const publicBundle = await localFirst.buildPublicShopShareBundle()
    const pubPart = publicBundle.publicParts.find((p) => p.id === savedPart.id)
    expect(pubPart?.image).toBe(sampleBase64Img)

    localFirst.resetState()
    localFirst.applyPayloadToState(payload)
    expect(localFirst.getPart(savedPart.id)?.image).toBe(sampleBase64Img)

    // 4. Customer selects the shop and sees the part picture thumbnail in the booking Part Picker!
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Dana' })
    await localFirst.applyPublicShopBundleForCustomer(publicBundle)
    const custJobsEl = document.createElement('div')
    const cleanupCustJobs = renderJobsView(custJobsEl, {}, {}, { section: 'new-job' })
    const pickerThumb = custJobsEl.querySelector(
      `[data-testid="part-picker-thumb-${savedPart.id}"]`
    )
    expect(pickerThumb).not.toBeNull()
    expect(pickerThumb.getAttribute('src')).toBe(sampleBase64Img)
    cleanupCustJobs()
  })

  it('signs a timestamped private-key proof to remove public shop data while preserving local workshop data', async () => {
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_keep_local_1',
      title: 'Local Service',
      itemPrice: 0,
      labourPrice: 45,
      customerSelectable: true
    })
    localFirst.state.profile.lastPublicPublishAt = Date.now()
    localFirst.saveState(true)

    let capturedBody = null
    const mockFetchOk = async (_url, opts) => {
      capturedBody = JSON.parse(opts.body)
      return {
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            result: { success: true, deleted: true, shopId: 'shop_camden_bikefix', deletedPagesCount: 0 }
          })
      }
    }

    const res = await localFirst.removePublicShopShare({ fetchImpl: mockFetchOk })
    expect(res.removed).toBe(true)
    expect(res.deleted).toBe(true)
    expect(localFirst.state.profile.lastPublicPublishAt).toBe(0)
    // Local workshop parts must NOT be deleted when public cloud data is removed
    expect(localFirst.getPartsCatalogue().map((p) => p.id)).toEqual(['p_keep_local_1'])

    // Verify the outbound request carried a genuine ECDSA P-256 signature proving private-key possession
    const reqData = capturedBody?.data
    expect(reqData?.shopId).toBe('shop_camden_bikefix')
    expect(
      await CryptoKeys.verifySignature(
        reqData.ownerPublicKey,
        reqData.signature,
        `delete_shop_public:${reqData.shopId}:${reqData.timestamp}`
      )
    ).toBe(true)

    // Server permission-denied error (wrong private key) surfaces cleanly
    const mockFetchDenied = async () => ({
      ok: false,
      status: 403,
      text: async () =>
        JSON.stringify({
          error: {
            status: 'PERMISSION_DENIED',
            message: "Only the holder of this shop's private key can remove its public data."
          }
        })
    })
    await expect(
      localFirst.removePublicShopShare({ fetchImpl: mockFetchDenied })
    ).rejects.toThrow(/private key/i)
  })

  it('resolves postcodes and area names via free non-Google layered lookup (postcodes.io, offline UK table, OSM Photon, and raw geohash pass-through)', async () => {
    // 1. Raw geohash & geohash.softeng.co URL pass through synchronously without network calls
    expect(isRawGeohashInput('gcpvj0du')).toBe(true)
    expect(isRawGeohashInput('https://geohash.softeng.co/gcpvj0du')).toBe(true)
    expect(isRawGeohashInput('NW1 8AF')).toBe(false)
    expect(isRawGeohashInput('NW1')).toBe(false)

    let fetchCalls = 0
    const neverCalledFetch = async () => {
      fetchCalls++
      throw new Error('Should not fetch for raw geohash')
    }
    const rawRes = await resolveLocationInput('gcpvj0du', { fetchImpl: neverCalledFetch })
    expect(rawRes.geohash).toBe('gcpvj0du')
    expect(rawRes.source).toBe('geohash')
    expect(fetchCalls).toBe(0)

    // 2. UK full postcode via free open-data postcodes.io (no Google)
    const calledUrls = []
    const mockPostcodesIo = async (url) => {
      calledUrls.push(url)
      if (url.includes('/postcodes/NW18AF')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            result: {
              postcode: 'NW1 8AF',
              latitude: 51.5413,
              longitude: -0.1462,
              admin_district: 'Camden',
              admin_ward: 'Camden Town with Primrose Hill'
            }
          })
        }
      }
      if (url.includes('/outcodes/E8')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            result: {
              outcode: 'E8',
              latitude: 51.5453,
              longitude: -0.0554,
              admin_district: ['Hackney']
            }
          })
        }
      }
      return { ok: false, json: async () => ({}) }
    }

    const fullUk = await resolveLocationInput('nw1 8af', { fetchImpl: mockPostcodesIo })
    expect(fullUk.source).toBe('postcodes.io')
    expect(fullUk.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(fullUk.geohash.startsWith('gcpv')).toBe(true)
    expect(fullUk.label).toContain('NW1 8AF')
    expect(calledUrls[0]).toContain('https://api.postcodes.io/postcodes/NW18AF')

    const outcodeUk = await resolveLocationInput('e8', { fetchImpl: mockPostcodesIo })
    expect(outcodeUk.source).toBe('postcodes.io')
    expect(outcodeUk.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(outcodeUk.label).toContain('E8')

    // 3. 100% offline UK postcode fallback when network is unavailable or offlineOnly: true
    const failingFetch = async () => {
      throw new Error('Offline')
    }
    const offlineCamden = await resolveLocationInput('NW1 8AF', { fetchImpl: failingFetch })
    expect(offlineCamden.source).toBe('offline-uk')
    expect(offlineCamden.label).toContain('approx.')
    expect(offlineCamden.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(offlineCamden.geohash.startsWith('gcpv')).toBe(true)

    const offlineEdinburgh = lookupOfflineUkPostcode('EH1 1YZ')
    expect(offlineEdinburgh?.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(offlineEdinburgh?.label).toContain('Edinburgh')
    expect(resolveLocationSync('M1 1AE')).toMatch(/^[0-9b-hjkmnp-z]{8}$/)

    // 4. Town / area / international place name via free OpenStreetMap Photon
    const mockPhoton = async (url) => {
      expect(url).toContain('https://photon.komoot.io/api/')
      return {
        ok: true,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [-0.1372, 50.8225] },
              properties: { name: 'Brighton', city: 'Brighton', country: 'United Kingdom' }
            }
          ]
        })
      }
    }
    const placeRes = await resolveLocationInput('Brighton', { fetchImpl: mockPhoton })
    expect(placeRes.source).toBe('photon')
    expect(placeRes.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(placeRes.label).toContain('Brighton')

    // 5. Reverse area hint gives human-friendly UK district name for a stored geohash
    const hint = formatGeohashAreaHint('gcpvj0du')
    expect(hint).toMatch(/WC1|WC2|Camden|Bloomsbury|Holborn/i)
  })

  it('resolves UK postcodes to 8-char geohashes directly in RoleOnboarding and Profile (LoginView)', async () => {
    const origFetch = globalThis.fetch
    // Force offline fallback deterministically (no live network requests in unit tests)
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline'))
    try {
      // 1. RoleOnboarding: enter UK postcode "NW1 8AF" and complete shop setup
      const onboardEl = document.createElement('div')
      let completed = false
      renderRoleOnboarding(onboardEl, () => {
        completed = true
      })
      onboardEl.querySelector('#btn-choose-shop').click()
      onboardEl.querySelector('#onboarding-shop-name').value = 'Camden Spokes'
      onboardEl.querySelector('#onboarding-shop-geohash').value = 'NW1 8AF'
      onboardEl.querySelector('#btn-complete-shop-setup').click()

      await vi.waitFor(() => {
        expect(completed).toBe(true)
      })
      expect(localFirst.state.profile.geohash).toMatch(/^gcpv[0-9b-hjkmnp-z]{4}$/)

      // 2. LoginView (/profile): enter another UK postcode "E8 3RH" and click Find
      const profileEl = document.createElement('div')
      renderLoginView(profileEl, { navigate: vi.fn(), render: vi.fn() })
      const input = profileEl.querySelector('[data-testid="input-shop-geohash"]')
      input.value = 'E8 3RH'
      profileEl.querySelector('#btn-lookup-geohash').click()

      await vi.waitFor(() => {
        expect(input.value).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
      })
      const resolvedE8 = input.value
      expect(profileEl.querySelector('#profile-location-hint').textContent).toContain('E8')

      // Save profile and verify the resolved 8-char geohash is persisted
      profileEl.querySelector('#btn-save-profile').click()
      expect(localFirst.state.profile.geohash).toBe(resolvedE8)

      // 3. HomeView customer location panel: enter UK postcode "SW1A 1AA" and click Save Location
      localFirst.resetState()
      localFirst.setRole('customer', { displayName: 'Alex' })
      const homeEl = document.createElement('div')
      const cleanupHome = renderHomeView(homeEl, { navigate: vi.fn() }, {})
      homeEl.querySelector('[data-testid="btn-toggle-customer-location"]').click()
      const custInput = homeEl.querySelector('[data-testid="input-customer-geohash"]')
      custInput.value = 'SW1A 1AA'
      homeEl.querySelector('#btn-save-customer-loc').click()

      await vi.waitFor(() => {
        expect(localFirst.getCustomerLocation().geohash).toMatch(/^gcp[0-9b-hjkmnp-z]{5}$/)
      })
      // Friendly area badge on location toggle button (e.g. "📍 SW1")
      expect(homeEl.querySelector('[data-testid="btn-toggle-customer-location"]').textContent).toContain('SW1')
      cleanupHome()
    } finally {
      globalThis.fetch = origFetch
    }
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
      localStorage.removeItem('habitual_firestore_sync_code')
      localFirst.SyncManager.settings.enabledTargets = []
      localFirst.SyncManager.settings.passphrase = ''
      localStorage.setItem('habitual_firestore_share_mode', 'true')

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
})
