// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import localFirst, { STORAGE_KEYS, COLLECTIONS } from '../localFirst.js'
import { riderPlacesStore } from '../core/riderPlacesStore.js'
import { mergeRiderPayloads } from '../core/syncMerge.js'
import {
  getContextNavigationItems,
  renderContextNavigationMenu
} from '../views/contextNavigation.js'
import { renderSyncView } from '../views/SyncView.js'
import { resetTestEnv } from './testSetup.js'

describe('Dual local stores (Option A), rider_sync isolation & context menu switch', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('migrates legacy bikefix_tracker_v1 once into separate workshop and rider stores', () => {
    const legacyState = {
      version: 3,
      role: 'shop',
      updatedAt: 1000,
      profile: {
        displayName: 'Alex',
        ownerName: 'Alex',
        shopName: 'Camden Cycles',
        shopId: 'shop_camden_cycles',
        phone: '02079460001',
        openingHours: 'Mon-Fri 9-6',
        geohash: 'gcpvj0du',
        roleNames: { shop: 'Alex', customer: 'Alex Rider' }
      },
      customerLocation: {
        geohash: 'gcpvj0xx',
        autoUpdateOnVisit: true,
        autoDownloadNearby: false,
        radiusKm: 10,
        updatedAt: 900
      },
      customers: [{ id: 'cust_1', name: 'Jamie Customer', phone: '07700900111' }],
      parts: [{ id: 'part_1', title: 'KMC Chain', itemPrice: 20, labourPrice: 10 }],
      privateParts: { part_1: { partId: 'part_1', cost: 8 } },
      shopPages: [{ id: 'page_1', url: '/', title: 'Home', content: 'Welcome' }],
      bikes: [
        { id: 'bike_ws_1', make: 'Trek', model: 'FX 2', bikeContext: 'workshop' },
        { id: 'bike_my_1', make: 'Brompton', model: 'P Line', bikeContext: 'personal', frameNumber: 'BRM-P-99' }
      ],
      jobs: [
        { id: 'job_ws_1', name: 'Customer Trek', shopId: 'shop_camden_cycles', bike: 'bike_ws_1', jobContext: 'workshop', status: 'ToDo' },
        { id: 'job_my_1', name: 'My Brompton Service', shopId: 'shop_other', bike: 'bike_my_1', jobContext: 'personal', status: 'Booked' }
      ]
    }
    localStorage.setItem(STORAGE_KEYS.STATE, JSON.stringify(legacyState))

    localFirst.loadState()

    // Legacy key removed after migration
    expect(localStorage.getItem(STORAGE_KEYS.STATE)).toBeNull()
    expect(localStorage.getItem(STORAGE_KEYS.ACTIVE_ROLE)).toBe('shop')
    expect(localStorage.getItem(STORAGE_KEYS.WORKSHOP_STATE)).not.toBeNull()
    expect(localStorage.getItem(STORAGE_KEYS.RIDER_STATE)).not.toBeNull()

    // Workshop store has only workshop data
    expect(localFirst.workshopState.jobs.map((j) => j.id)).toEqual(['job_ws_1'])
    expect(localFirst.workshopState.bikes.map((b) => b.id)).toEqual(['bike_ws_1'])
    expect(localFirst.workshopState.customers.map((c) => c.id)).toEqual(['cust_1'])
    expect(localFirst.workshopState.parts.map((p) => p.id)).toEqual(['part_1'])
    expect(localFirst.workshopState.privateParts.part_1.cost).toBe(8)

    // Rider store has only personal data
    expect(localFirst.riderState.jobs.map((j) => j.id)).toEqual(['job_my_1'])
    expect(localFirst.riderState.bikes.map((b) => b.id)).toEqual(['bike_my_1'])
    expect(localFirst.riderState.profile.displayName).toBe('Alex Rider')
    expect(localFirst.riderState.customerLocation.geohash).toBe('gcpvj0xx')
    expect(localFirst.riderState.profile.shopName).toBeUndefined()
  })

  it('guarantees zero cross-leakage between getWorkshopPayload and getRiderPayload', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex Owner',
      shopName: 'Camden Cycles',
      phone: '02079460001',
      openingHours: '9-5',
      geohash: 'gcpvj0du',
      bookingEncryptionPrivateKeyJwk: '{"kty":"EC","d":"SECRET"}'
    })
    await localFirst.savePart({ id: 'p1', title: 'Secret Cost Part', itemPrice: 15, labourPrice: 10 })
    localFirst.savePrivatePart('p1', { cost: 4, internalNotes: 'Wholesale bin' })
    await localFirst.saveCustomer({ id: 'c1', name: 'Private Client', phone: '07700900999' })
    await localFirst.saveBike({ id: 'b_shop', make: 'Specialized', model: 'Allez' })
    await localFirst.saveJob({ id: 'j_shop', name: 'Shop Job', bike: 'b_shop', status: 'Booked' })
    await localFirst.saveShopPage({ id: 'sp1', url: '/', title: 'Shop', content: 'Hi' })
    localFirst.setFeatureOptions({ mechBundles: true }, { mechBundles: 'sync' })

    // Switch to Rider and add personal data
    localFirst.setRole('customer', { displayName: 'Alex Personal', phone: '07700900123' })
    await localFirst.saveBike({ id: 'b_personal', make: 'Brompton', model: 'T Line', frameNumber: 'T-123' })
    await localFirst.saveJob({ id: 'j_personal', name: 'Personal Tune', bike: 'b_personal', status: 'Booked' })
    localFirst.setCustomerLocation({ geohash: 'gcpvj0xx', radiusKm: 12 })
    localFirst.setFeatureOptions({ custReminders: true, custPassport: true }, { custReminders: 'sync' })
    riderPlacesStore.savePlace({ id: 'pl_home', name: 'Home', geohash: 'gcpvj0du', arrivalText: 'Door' })

    const riderPayload = localFirst.getRiderPayload()
    const wsPayload = localFirst.getWorkshopPayload()

    // Rider payload MUST NEVER include workshop entities or keys
    expect(riderPayload.domain).toBe('rider')
    expect(riderPayload.customers).toBeUndefined()
    expect(riderPayload.parts).toBeUndefined()
    expect(riderPayload.privateParts).toBeUndefined()
    expect(riderPayload.shopPages).toBeUndefined()
    expect(riderPayload.lanSyncDiscovery).toBeUndefined()
    expect(riderPayload.profile.bookingEncryptionPrivateKeyJwk).toBeUndefined()
    expect(riderPayload.profile.shopName).toBeUndefined()
    expect(riderPayload.bikes.map((b) => b.id)).toEqual(['b_personal'])
    expect(riderPayload.bikes[0].bikeContext).toBe('personal')
    expect(riderPayload.jobs.map((j) => j.id)).toEqual(['j_personal'])
    expect(riderPayload.savedPlaces.map((p) => p.id)).toEqual(['pl_home'])
    expect(riderPayload.customerLocation.geohash).toBe('gcpvj0xx')
    expect(riderPayload.allPreferences.featureOptions.custReminders).toBe(true)
    expect(riderPayload.allPreferences.featureOptions.mechBundles).toBeUndefined()

    // Workshop payload MUST NEVER include personal data
    expect(wsPayload.domain).toBe('workshop')
    expect(wsPayload.customerLocation).toBeUndefined()
    expect(wsPayload.savedPlaces).toBeUndefined()
    expect(wsPayload.savedRoutes).toBeUndefined()
    expect(wsPayload.savedTrails).toBeUndefined()
    expect(wsPayload.bikes.map((b) => b.id)).toEqual(['b_shop'])
    expect(wsPayload.bikes[0].bikeContext).toBe('workshop')
    expect(wsPayload.jobs.map((j) => j.id)).toEqual(['j_shop'])
    expect(wsPayload.allPreferences.featureOptions.mechBundles).toBe(true)
    expect(wsPayload.allPreferences.featureOptions.custReminders).toBeUndefined()
  })

  it('merges rider saved places, routes, trails & tombstones without leaking workshop keys', () => {
    const localRider = {
      version: 3,
      domain: 'rider',
      role: 'customer',
      updatedAt: 1000,
      profile: { displayName: 'Phone', phone: '111', email: '', roleNames: { customer: 'Phone' } },
      savedPlaces: [
        { id: 'pl_1', name: 'Home', geohash: 'gcpvj0du', arrivalText: '', createdAt: 1, updatedAt: 100 },
        { id: 'pl_del', name: 'Old Cafe', geohash: 'gcpvj0xx', arrivalText: '', createdAt: 1, updatedAt: 50 }
      ],
      deletedPlaceIds: [],
      savedRoutes: [
        {
          id: 'rt_1',
          name: 'Commute',
          stops: [{ placeId: 'pl_1', name: 'Home', geohash: 'gcpvj0du', arrivalText: '' }],
          createdAt: 1,
          updatedAt: 100
        },
        {
          id: 'rt_local',
          name: 'Sunday Loop',
          stops: [{ placeId: 'pl_1', name: 'Home', geohash: 'gcpvj0du', arrivalText: '' }],
          createdAt: 2,
          updatedAt: 100
        },
        {
          id: 'rt_deleted',
          name: 'Removed Ride',
          stops: [{ placeId: 'pl_1', name: 'Home', geohash: 'gcpvj0du', arrivalText: '' }],
          createdAt: 3,
          updatedAt: 50
        }
      ],
      deletedRouteIds: [],
      savedTrails: [],
      deletedTrailIds: [],
      bikes: [],
      deletedBikeIds: [],
      jobs: [],
      deletedJobIds: []
    }
    const remoteRider = {
      ...localRider,
      updatedAt: 2000,
      savedPlaces: [
        { id: 'pl_1', name: 'Home Base', geohash: 'gcpvj0du', arrivalText: 'Back gate', createdAt: 1, updatedAt: 200 },
        { id: 'pl_2', name: 'Work', geohash: 'gcpvj0zz', arrivalText: 'Rack', createdAt: 2, updatedAt: 200 }
      ],
      deletedPlaceIds: ['pl_del'],
      savedRoutes: [
        {
          id: 'rt_1',
          name: 'Commute from tablet',
          stops: [
            { placeId: 'pl_1', name: 'Home Base', geohash: 'gcpvj0du', arrivalText: 'Back gate' }
          ],
          createdAt: 1,
          updatedAt: 200
        },
        {
          id: 'rt_remote',
          name: 'Work to Cafe',
          stops: [{ placeId: 'pl_2', name: 'Work', geohash: 'gcpvj0zz', arrivalText: 'Rack' }],
          createdAt: 2,
          updatedAt: 200
        },
        {
          id: 'rt_deleted',
          name: 'Removed Ride',
          stops: [{ placeId: 'pl_1', name: 'Home', geohash: 'gcpvj0du', arrivalText: '' }],
          createdAt: 3,
          updatedAt: 50
        }
      ],
      deletedRouteIds: ['rt_deleted'],
      customers: [{ id: 'injected_cust', name: 'Should Be Stripped' }],
      parts: [{ id: 'injected_part', title: 'Should Be Stripped' }]
    }

    const merged = mergeRiderPayloads(localRider, remoteRider)
    expect(merged.domain).toBe('rider')
    expect(merged.customers).toBeUndefined()
    expect(merged.parts).toBeUndefined()
    expect(merged.savedPlaces.map((p) => p.id).sort()).toEqual(['pl_1', 'pl_2'])
    expect(merged.savedPlaces.find((p) => p.id === 'pl_1').name).toBe('Home Base')
    expect(merged.deletedPlaceIds).toEqual(['pl_del'])
    expect(merged.savedRoutes.map((route) => route.id).sort()).toEqual([
      'rt_1',
      'rt_local',
      'rt_remote'
    ])
    expect(merged.savedRoutes.find((route) => route.id === 'rt_1').name).toBe(
      'Commute from tablet'
    )
    expect(merged.savedRoutes.find((route) => route.id === 'rt_1').stops[0]).toMatchObject({
      name: 'Home Base',
      geohash: 'gcpvj0du'
    })
    expect(merged.deletedRouteIds).toEqual(['rt_deleted'])
  })

  it('clearWorkshopData removes workshop data & disconnects workshop sync while keeping rider data intact', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    await localFirst.saveCustomer({ id: 'c1', name: 'Workshop Customer' })
    await localFirst.saveJob({ id: 'j_ws', name: 'Shop Job', status: 'ToDo' })
    const wsSync = localFirst.SyncManager.getChannel('workshop')
    wsSync.settings.passphrase = 'ws-pass-123'
    wsSync.settings.enabledTargets = ['firestore']
    wsSync.saveSyncSettings()
    localFirst.SyncTargets.Firestore.getChannel('workshop').setSyncCode('HAB-WORK-1111')

    localFirst.setRole('customer', { displayName: 'Alex Personal' })
    await localFirst.saveBike({ id: 'b_mine', make: 'Brompton', model: 'C Line' })
    riderPlacesStore.savePlace({ id: 'pl_mine', name: 'Park', geohash: 'gcpvj0du' })
    const riderSync = localFirst.SyncManager.getChannel('rider')
    riderSync.settings.passphrase = 'rider-pass-999'
    riderSync.settings.enabledTargets = ['firestore']
    riderSync.saveSyncSettings()
    localFirst.SyncTargets.Firestore.getChannel('rider').setSyncCode('RDR-MINE-2222')

    localFirst.clearWorkshopData({ disconnectSync: true })

    expect(localStorage.getItem(STORAGE_KEYS.WORKSHOP_STATE)).toBeNull()
    expect(localStorage.getItem(STORAGE_KEYS.SYNC_PASSPHRASE)).toBeNull()
    expect(localFirst.workshopState.jobs).toEqual([])
    expect(localFirst.workshopState.customers).toEqual([])
    expect(localFirst.hasConfiguredWorkshop()).toBe(false)

    // Rider data & rider_sync remain 100% intact!
    expect(localFirst.riderState.bikes.map((b) => b.id)).toEqual(['b_mine'])
    expect(riderPlacesStore.getPlaces().map((p) => p.id)).toEqual(['pl_mine'])
    expect(riderSync.settings.passphrase).toBe('rider-pass-999')
    expect(riderSync.isTargetEnabled('firestore')).toBe(true)
    expect(localFirst.SyncTargets.Firestore.getChannel('rider').getExistingSyncCode()).toBe('RDR-MINE-2222')
  })

  it('uses separate Firestore collections & pairing links for workshop_sync and rider_sync', () => {
    expect(COLLECTIONS.WORKSHOP_SYNC).toBe('workshop_sync')
    expect(COLLECTIONS.RIDER_SYNC).toBe('rider_sync')

    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    const wsChan = localFirst.SyncManager.getChannel('workshop')
    const riderChan = localFirst.SyncManager.getChannel('rider')

    wsChan.settings.passphrase = 'ws-secret-1'
    riderChan.settings.passphrase = 'rider-secret-2'

    const wsLink = wsChan.getDevicePairingLink('HAB-SHOP-1234', 'ws-secret-1')
    const riderLink = riderChan.getDevicePairingLink('RDR-BIKE-5678', 'rider-secret-2')

    expect(wsLink).toContain('scope=workshop')
    expect(wsLink).toContain('code=HAB-SHOP-1234')
    expect(riderLink).toContain('scope=rider')
    expect(riderLink).toContain('code=RDR-BIKE-5678')
    expect(riderLink).not.toContain('ws-secret-1')

    // /sync renders both tabs cleanly
    const syncEl = document.createElement('div')
    const cleanup = renderSyncView(syncEl, {})
    expect(syncEl.querySelector('[data-testid="sync-channel-tabs"]')).not.toBeNull()
    expect(syncEl.querySelector('[data-testid="sync-tab-workshop"]')).not.toBeNull()
    expect(syncEl.querySelector('[data-testid="sync-tab-rider"]')).not.toBeNull()
    expect(syncEl.querySelector('[data-testid="lan-sync-section"]')).not.toBeNull()
    syncEl.querySelector('[data-testid="sync-tab-rider"]').click()
    expect(syncEl.querySelector('[data-testid="lan-sync-section"]')).toBeNull()
    expect(syncEl.querySelector('[data-testid="sync-public-map-section"]')).toBeNull()
    cleanup()
  })

  it('shows unread message badge on the other role switch item in the context menu', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    localFirst.setRole('customer', { displayName: 'Alex Rider' })

    // Incoming unread message from another device on a Rider job
    localFirst.riderState.jobs.push({
      id: 'job_rider_unread',
      name: 'My Personal Bike',
      jobContext: 'personal',
      status: 'Ready',
      chat: {
        msg_1: {
          txt: 'Your bike is ready!',
          senderName: 'Other Shop',
          senderPublicKey: 'pk_remote_shop_999',
          timestamp: Date.now() + 100
        }
      }
    })

    // Switch back to Workshop mode
    localFirst.switchRole('shop')
    expect(localFirst.getUnreadChatCount()).toBe(0)
    expect(localFirst.getOtherRoleUnreadChatCount()).toBe(1)

    const items = getContextNavigationItems(localFirst)
    const switchItem = items.find((it) => it.id === 'switch-role')
    expect(switchItem).toBeDefined()
    expect(switchItem.label).toBe('Rider')
    expect(switchItem.badge).toBe(1)

    const menuEl = document.createElement('div')
    renderContextNavigationMenu(menuEl, { baseItems: items })
    expect(menuEl.querySelector('[data-testid="nav-menu-switch-role-badge"]').textContent).toBe('1')

    // Marking the Rider conversation read clears the badge immediately
    localFirst.markConversationRead('job_rider_unread')
    expect(localFirst.getOtherRoleUnreadChatCount()).toBe(0)
  })

  it('mirrors ECDSA-signed job sign-off onto matching personal bike in riderState', async () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    await localFirst.saveBike({
      id: 'bike_personal_brompton',
      make: 'Brompton',
      model: 'M6L',
      frameNumber: 'BRM-SAME-FRAME'
    })

    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Camden Cycles' })
    await localFirst.saveBike({
      id: 'bike_ws_copy',
      make: 'Brompton',
      model: 'M6L',
      frameNumber: 'BRM-SAME-FRAME'
    })
    await localFirst.saveJob({
      id: 'job_own_shop_signoff',
      name: 'Brompton M6L',
      bike: 'bike_ws_copy',
      status: 'Ready',
      services: [{ id: 's1', type: 'labour', title: 'Gear tune', labourPrice: 25, price: 25, num: 1 }]
    })

    const spySaveDomain = vi.spyOn(localFirst, 'saveDomainState')
    await localFirst.signOffJob('job_own_shop_signoff', { note: 'Shifting crisp' })

    expect(spySaveDomain).toHaveBeenCalledWith('rider', false)
    const riderBike = localFirst.riderState.bikes.find((b) => b.id === 'bike_personal_brompton')
    expect(riderBike.history.some((h) => h.id === 'signoff_job_own_shop_signoff' && h.signedOff)).toBe(true)
    spySaveDomain.mockRestore()
  })
})
