// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, { generateQRCodeSVG } from '../localFirst.js'
import { E2EE } from '../crypto.js'
import { STORAGE_KEYS } from '../core/constants.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderSyncView } from '../views/SyncView.js'
import { checkURLHashForDeviceSync } from '../views/viewUtils.js'

describe('Sync, Encryption, LAN & Conflict Resolution — device sync, roles & conflicts', () => {
  beforeEach(() => {
    resetTestEnv()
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

    // Switch to Rider -> back to Workshop
    activeView = mountRoleSwitcher()
    container = activeView.container
    container.querySelector('#btn-choose-customer').click()
    expect(localFirst.state.role).toBe('customer')
    activeView.cleanup()

    // Switching back to Workshop from Rider also skips setup and preserves owner name & shop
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
    expect(localFirst.workshopState.profile.shopName).toBe('Bristol Bikefix')
    expect(localFirst.state.profile.shopName).toBeUndefined()
    expect(localFirst.workshopState.profile.openingHours).toBe('Mon-Sat 09:00-18:00')

    // When a device has NOT filled out a shop profile yet, Shop Owner setup opens and survives live sync
    localStorage.clear()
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

  it('keeps no global selected shop state across payload serialize/restore', () => {
    const payload = localFirst.getPayloadFromState()
    expect(payload.selectedShopId).toBeUndefined()
    expect(payload.selectedShopPublicKey).toBeUndefined()
    expect(payload.selectedShopInfo).toBeUndefined()
    // Legacy payloads containing selectedShopId are safely ignored on restore
    localFirst.applyPayloadToState({
      ...payload,
      selectedShopId: 'shop_legacy_removed',
      selectedShopPublicKey: 'pk_legacy_123',
      selectedShopInfo: { shopId: 'shop_legacy_removed', shopName: 'Legacy Shop' }
    })
    expect(localFirst.state.selectedShopId).toBeUndefined()
    expect(localFirst.state.selectedShopPublicKey).toBeUndefined()
    expect(localFirst.state.selectedShopInfo).toBeUndefined()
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

      expect(localFirst.state.role).toBe('shop')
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
      expect(mergedOnMechanic.role).toBe('shop')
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
      expect(pairingLink).toContain('role=shop')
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

      await vi.waitFor(
        () => {
          expect(syncElB.querySelector('[data-testid="paired-device-welcome-card"]')).not.toBeNull()
        },
        { timeout: 10000 }
      )

      // Device B is set up identically to Device A (the exact device they were just using) — zero retyping!
      expect(localFirst.state.role).toBe('shop')
      expect(localFirst.state.profile.displayName).toBe('Sam')
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
      expect(localFirst.state.profile.phone).toBe('+44 20 7946 0001')
      expect(localFirst.state.profile.email).toBe('workshop@camdenbikefix.co.uk')
      expect(localFirst.state.profile.geohash).toBe('gcpvj0du')
      expect(localFirst.state.dayBoundaryMode).toBe('4am')
      expect(localFirst.state.parts.map((p) => p.id)).toContain('p_qr_pad')
      expect(localFirst.state.shopPages.map((p) => p.id)).toContain('sp_qr_home')
      expect(localFirst.state.bikes.map((b) => b.id)).toContain('bike_qr_1')
      expect(localFirst.state.jobs.map((j) => j.id)).toContain('job_qr_1')

      // Paired & Ready card shows active identity, shop summary, and Continue CTA
      expect(syncElB.querySelector('[data-testid="paired-active-identity"]').textContent).toContain('Workshop')
      expect(syncElB.querySelector('[data-testid="paired-active-identity"]').textContent).toContain('Sam')
      expect(syncElB.querySelector('[data-testid="paired-synced-summary"]').textContent).toContain('Camden Bikefix')
      expect(syncElB.querySelector('[data-testid="btn-paired-continue-jobs"]').getAttribute('href')).toBe('/jobs')

      // 3. On Device B, user updates their local Your Name or switches between Rider and Workshop
      syncElB.querySelector('[data-testid="btn-paired-toggle-identity"]').click()
      expect(syncElB.querySelector('[data-testid="paired-identity-editor"]')).not.toBeNull()
      expect(syncElB.querySelector('[data-testid="paired-staff-select"]')).toBeNull()

      const nameInput = syncElB.querySelector('[data-testid="paired-display-name"]')
      nameInput.value = 'Elena'
      nameInput.dispatchEvent(new Event('input'))
      syncElB.querySelector('[data-testid="btn-paired-apply-identity"]').click()

      expect(localFirst.state.role).toBe('shop')
      expect(localFirst.state.profile.displayName).toBe('Elena')
      expect(localFirst.state.profile.ownerName).toBe('Marcus')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')

      // Switching to Rider and back to Workshop remembers per-device Workshop name ("Elena") and keeps shopName!
      syncElB.querySelector('[data-testid="btn-paired-toggle-identity"]').click()
      syncElB.querySelector('[data-testid="paired-role-customer"]').click()
      syncElB.querySelector('[data-testid="btn-paired-apply-identity"]').click()
      expect(localFirst.state.role).toBe('customer')

      syncElB.querySelector('[data-testid="btn-paired-toggle-identity"]').click()
      syncElB.querySelector('[data-testid="paired-role-shop"]').click()
      expect(syncElB.querySelector('[data-testid="paired-display-name"]').value).toBe('Elena')
      syncElB.querySelector('[data-testid="btn-paired-apply-identity"]').click()

      expect(localFirst.state.role).toBe('shop')
      expect(localFirst.state.profile.displayName).toBe('Elena')
      expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
      expect(localFirst.state.profile.shopId).toBe('shop_camden_bikefix')

      cleanupB()
      syncElB.remove()

      // 4. Already-configured Device C (Workshop "Front Desk") scanning the same QR link
      //    preserves its own local role & name while receiving all synced workshop data!
      localFirst.SyncTargets.Firestore.stopLiveSync()
      localStorage.clear()
      localFirst.resetState()
      localFirst.setRole('shop', { displayName: 'Front Desk' })

      window.history.replaceState(null, '', `/sync${hashPart}`)
      const resC = await checkURLHashForDeviceSync()
      expect(resC.hadLocalRole).toBe(true)
      expect(localFirst.state.role).toBe('shop')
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
      expect(syncEl.querySelector('[data-testid="conflict-strategy-section"]')).toBeNull()

      // Changing programmatically persists to localStorage and never enters synced payload
      localFirst.SyncManager.setConflictStrategy('cloud')
      expect(localFirst.SyncManager.getConflictStrategy()).toBe('cloud')
      expect(localFirst.getPayloadFromState().conflictStrategy).toBeUndefined()
      localFirst.SyncManager.setConflictStrategy('local')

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

  it('simplifies SyncView by moving advanced sections into More, hiding merge strategy UI, and offering Copy Workshop Link only when a workshop is configured', async () => {
    const origClipboard = navigator.clipboard
    const writeTextSpy = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: writeTextSpy }
    })

    try {
      // 1. Pure Rider without a configured workshop: no Copy Workshop Link section
      localFirst.setRole('customer', { displayName: 'Alex Rider' })
      expect(localFirst.hasConfiguredWorkshop()).toBe(false)

      const riderEl = document.createElement('div')
      document.body.appendChild(riderEl)
      const cleanupRider = renderSyncView(riderEl, {})

      expect(riderEl.querySelector('[data-testid="conflict-strategy-section"]')).toBeNull()
      expect(riderEl.querySelector('[data-testid="copy-workshop-link-section"]')).toBeNull()
      expect(riderEl.querySelector('[data-testid="btn-copy-workshop-link"]')).toBeNull()

      const riderMore = riderEl.querySelector('[data-testid="sync-more-details"]')
      expect(riderMore).not.toBeNull()
      expect(riderMore.open).toBe(false)

      cleanupRider()
      riderEl.remove()

      // 2. Configured Workshop: basic settings & Copy Workshop Link stay outside More,
      //    advanced sections live inside collapsible More, and More open state persists across re-renders
      localFirst.setRole('shop', { displayName: 'Sam Owner', shopName: 'Canal Cycles' })
      expect(localFirst.hasConfiguredWorkshop()).toBe(true)

      const shopEl = document.createElement('div')
      document.body.appendChild(shopEl)
      const cleanupShop = renderSyncView(shopEl, {})

      expect(shopEl.querySelector('[data-testid="conflict-strategy-section"]')).toBeNull()

      const moreDetails = shopEl.querySelector('[data-testid="sync-more-details"]')
      expect(moreDetails).not.toBeNull()
      expect(moreDetails.open).toBe(false)

      const outsideMore = (sel) => {
        const el = shopEl.querySelector(sel)
        expect(el).not.toBeNull()
        expect(moreDetails.contains(el)).toBe(false)
      }
      outsideMore('[data-testid="copy-workshop-link-section"]')
      outsideMore('[data-testid="btn-copy-workshop-link"]')
      outsideMore('[data-testid="input-sync-passphrase"]')
      outsideMore('[data-testid="chk-sync-firestore"]')
      outsideMore('[data-testid="chk-firestore-share-mode"]')
      outsideMore('[data-testid="btn-trigger-sync"]')

      const insideMore = (sel) => {
        const el = shopEl.querySelector(sel)
        expect(el).not.toBeNull()
        expect(moreDetails.contains(el)).toBe(true)
      }
      insideMore('[data-testid="sync-public-map-section"]')
      insideMore('[data-testid="lan-sync-section"]')
      insideMore('[data-testid="cached-shops-section"]')
      insideMore('[data-testid="sync-device-management"]')
      insideMore('[data-testid="storage-persistence-status"]')
      insideMore('.backup-section')
      insideMore('[data-testid="clear-workshop-section"]')

      // Open More, trigger a re-render via clicking Copy Workshop Link (auto-generates passphrase first time)
      moreDetails.open = true
      moreDetails.dispatchEvent(new Event('toggle'))

      shopEl.querySelector('[data-testid="btn-copy-workshop-link"]').click()
      await vi.waitFor(() => {
        expect(writeTextSpy).toHaveBeenCalledTimes(1)
      })
      const firstLink = writeTextSpy.mock.calls[0][0]
      expect(firstLink).toContain('#sync?')
      expect(firstLink).toContain('scope=workshop')
      expect(shopEl.querySelector('[data-testid="sync-more-details"]').open).toBe(true)
      expect(localFirst.SyncManager.getChannel('workshop').settings.passphrase).toBeTruthy()

      // Clicking again with saved passphrase copies synchronously
      writeTextSpy.mockClear()
      shopEl.querySelector('[data-testid="btn-copy-workshop-link"]').click()
      expect(writeTextSpy).toHaveBeenCalledTimes(1)
      const secondLink = writeTextSpy.mock.calls[0][0]
      expect(secondLink).toBe(firstLink)
      expect(shopEl.querySelector('[data-testid="sync-more-details"]').open).toBe(true)

      cleanupShop()
      shopEl.remove()
    } finally {
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: origClipboard
      })
    }
  })

})
