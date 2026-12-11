// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, { DEFAULT_SHOP_ID, DEFAULT_SHOP_NAME, DEFAULT_SHOP_PUBLIC_KEY } from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'
import { STORAGE_KEYS } from '../core/constants.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderSyncView } from '../views/SyncView.js'
import { renderHomeView } from '../views/HomeView.js'
import { renderSelectedShopFooter } from '../views/viewUtils.js'
import { computeTargetDimensions } from '../imageProcessor.js'
import { getFreewheelPlayCount, resetFreewheelPlayState } from '../core/freewheelSound.js'
import { deduplicateDirectoryShops, parseDirectoryShopsText } from '../core/geoPricing.js'
import fs from 'node:fs'
import path from 'node:path'

describe('Public Shops, Map & Verification', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('notifies job participants (and dispatches to pluggable MMS/SMS transport adapters) only when a message from a DIFFERENT public key is posted', async () => {
    resetFreewheelPlayState()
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

      // Only the message from the DIFFERENT public key triggered a notification + freewheel sound
      expect(inAppEvents.length).toBe(1)
      expect(inAppEvents[0].msgId).toBe(remoteMsgId)
      expect(inAppEvents[0].writerPublicKey).toBe(customerPubKeyBase64)
      expect(inAppEvents[0].senderName).toBe('Sarah Connor')
      expect(inAppEvents[0].text).toContain('fit new mudguards')
      expect(getFreewheelPlayCount()).toBe(1)

      // Muting freewheel sound suppresses playback while keeping notifications active
      localFirst.NotificationService.setSoundEnabled(false)
      expect(localFirst.NotificationService.isSoundEnabled()).toBe(false)
      expect(localFirst.NotificationService.playIncomingSound().played).toBe(false)
      expect(getFreewheelPlayCount()).toBe(1)
      localFirst.NotificationService.setSoundEnabled(true)

      // Verify pluggable MMS gateway adapter received the pre-formatted phone payload
      expect(mmsDeliveries.length).toBe(1)
      expect(mmsDeliveries[0].to).toBe('+447700900555')
      expect(mmsDeliveries[0].body).toContain('[Surly Long Haul Trucker] Sarah Connor:')
      expect(mmsDeliveries[0].writerPublicKey).toBe(customerPubKeyBase64)

      // The deduplication marker must survive a reload, not just this service instance.
      const savedState = JSON.parse(localStorage.getItem(STORAGE_KEYS.STATE))
      const savedJob = savedState.jobs.find((job) => job.id === 'job_notify_1')
      expect(savedJob._notifiedChatMessageIds).toContain(remoteMsgId)

      localFirst._setupNotificationService()
      const repeatedNotification = await localFirst.NotificationService.notifyJobParticipants({
        job: localFirst.state.jobs.find((job) => job.id === 'job_notify_1'),
        jobId: 'job_notify_1',
        docId,
        msgId: remoteMsgId,
        writerPublicKey: customerPubKeyBase64,
        senderName: 'Sarah Connor',
        senderRole: 'customer',
        text: 'Great, please also fit new mudguards while it is in the stand!'
      })
      expect(repeatedNotification).toMatchObject({ skipped: true, reason: 'already_notified' })

      // Existing local chat history also suppresses a replay if an older app version
      // persisted the message before its notification marker.
      const currentJob = localFirst.state.jobs.find((job) => job.id === 'job_notify_1')
      delete currentJob._notifiedChatMessageIds
      localFirst.saveState(true)
      localFirst._setupNotificationService()

      // 3. Re-receiving the same snapshot after reload does NOT duplicate notifications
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
    localStorage.removeItem(STORAGE_KEYS.EC_KEYPAIR)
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
    await vi.waitFor(() => {
      expect(localFirst.getSelectedShopPublicKey()).toBe(publicBundle.ownerPublicKey)
    })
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
    localStorage.removeItem(STORAGE_KEYS.EC_KEYPAIR)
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

      // Geolocation must NOT be requested on initial page load before opening the map
      expect(mockGeo).not.toHaveBeenCalled()

      // Opening the Map asks for location and centralizes the map on the cyclist's location
      homeContainer.querySelector('[data-testid="btn-toggle-shop-map"]').click()
      expect(mockGeo).toHaveBeenCalledTimes(1)
      await new Promise((r) => setTimeout(r, 20))
      expect(
        homeContainer.querySelector('[data-testid="customer-shop-map"]')?.getAttribute('data-center-geohash')
      ).toBe(localFirst.getCustomerLocation().geohash)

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

  it('uses the selected bike shop when customers add a job and imports its public parts without a personal parts list', async () => {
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
    document.body.appendChild(custContainer)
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

    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="new-job-shop-context"]').textContent).toContain(
      'Choose a shop on the homepage'
    )
    expect(custContainer.querySelector('[data-testid="new-job-part-results"]').textContent).toContain(
      'Choose a shop on the homepage'
    )

    // Shops without a Customer Menu cannot be selected by applying their bundle directly.
    const appliedNoMenu = await localFirst.applyPublicShopBundleForCustomer(ineligibleNoMenuBundle)
    expect(appliedNoMenu).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')

    // The customer selects the shop from the customer homepage, then returns to the job form.
    custContainer.querySelector('#btn-cancel-create').click()
    const shopImport = await localFirst.importPublicPartsForShop(publicBundle.shopId, publicBundle)
    expect(shopImport.partCount).toBe(1)
    custContainer.querySelector('#btn-toggle-create').click()

    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="new-job-shop-context"]').textContent).toContain(
      'Soho Cycles'
    )
    await vi.waitFor(() => {
      expect(
        custContainer.querySelector('[data-testid="new-job-shop-import-status"]').textContent
      ).toContain('Loaded 1 verified Customer Menu item(s) from Soho Cycles')
    })

    const statusText = custContainer.querySelector('[data-testid="new-job-shop-import-status"]').textContent
    expect(statusText).toContain('Loaded 1 verified Customer Menu item(s) from Soho Cycles')

    const resultsText = custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(resultsText).toContain('Hydraulic Brake Bleed')
    expect(resultsText).not.toContain('Internal Press Tooling')

    // Clearing the selected shop does not bring back a form selector; it points to homepage selection.
    localFirst.setSelectedShop('')
    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="new-job-shop-context"]').textContent).toContain(
      'Choose a shop on the homepage'
    )
    const reselect = await localFirst.importPublicPartsForShop(publicBundle.shopId, publicBundle)
    expect(reselect.partCount).toBe(1)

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

    localFirst.setSelectedShop('')
    cleanupJobs()
    custContainer.remove()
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
    expect(notice.textContent).toContain('Not on the public map')
    expect(notice.textContent).toContain('opening hours')
    expect(notice.textContent).toContain('Customer Menu')
    expect(notice.textContent).toContain('sync it to the cloud')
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
    localFirst.setSelectedShop('')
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

  it('pins the default bikefix shop to its configured ECDSA public key and auto-selects it for visitors unless dismissed', async () => {
    // 1. Verify exact default bikefix constants and that the pinned key is a valid WebCrypto P-256 SPKI key
    expect(DEFAULT_SHOP_ID).toBe('shop_bikefix')
    expect(DEFAULT_SHOP_NAME).toBe('bikefix')
    expect(DEFAULT_SHOP_PUBLIC_KEY).toBe(
      'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZtNQHxbkCKV7ejq7FB97guUDNMI7q48qRnydy6iIs6sjZcJ97IZnbyYPkjKC2x1T38LzIXJk47YMxJ7tZhuwvw=='
    )
    const verifiedSpki = await CryptoKeys.verifySignature(
      DEFAULT_SHOP_PUBLIC_KEY,
      'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA==',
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
    localStorage.removeItem(STORAGE_KEYS.EC_KEYPAIR)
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
    expect(
      await localFirst.maybeAutoSelectDefaultShop([spoofedBundle], realBikefixPk, false)
    ).toBe(false)
    expect(localFirst.getSelectedShopId()).toBe('')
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

  it('downloads cached bike shop data on /sync in standard Bikefix backup JSON format and imports it cleanly as your own data (both on a fresh device and into an existing shop)', async () => {
    // 1. Build signed public bundles for two shops
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      shopName: 'Camden Bikefix',
      phone: '+44 20 7946 0001',
      email: 'camden@bikefix.co.uk',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_camden_brake',
      title: 'Hydraulic Brake Bleed',
      itemPrice: 12,
      labourPrice: 35,
      customerSelectable: true,
      jobDescription: '## Included\nFresh mineral oil & pad check',
      image: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
    })
    await localFirst.saveShopPage({
      id: 'sp_camden_home',
      url: '/',
      title: 'Welcome to Camden Bikefix',
      content: 'Same-day repairs in NW1.',
      published: true
    })
    const camdenBundle = await localFirst.buildPublicShopShareBundle()

    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Hackney Owner',
      shopName: 'Hackney Cycles',
      openingHours: 'Tue-Sun 10:00-18:00',
      geohash: 'gcpvn123'
    })
    await localFirst.savePart({
      id: 'p_hackney_wheel',
      title: 'Wheel Truing',
      itemPrice: 0,
      labourPrice: 28,
      customerSelectable: true
    })
    const hackneyBundle = await localFirst.buildPublicShopShareBundle()

    // 2. Customer caches both shops on their device and opens /sync
    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Alex' })
    await localFirst.applyPublicShopBundleForCustomer(camdenBundle)
    const mockIdb = {
      get: async (key) => (key === 'shop_public' ? [camdenBundle, hackneyBundle] : null),
      set: async () => {}
    }

    // Intercept Blob downloads triggered by clicking Download buttons on /sync
    const downloadedFiles = []
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const origAnchorClick = HTMLAnchorElement.prototype.click
    URL.createObjectURL = vi.fn((blob) => {
      downloadedFiles.push(blob)
      return 'blob:mock-cache-download'
    })
    URL.revokeObjectURL = vi.fn()
    HTMLAnchorElement.prototype.click = vi.fn()

    try {
      const syncEl = document.createElement('div')
      renderSyncView(syncEl, { SimpleIDB: mockIdb })
      await vi.waitFor(() => {
        expect(
          syncEl.querySelector('[data-testid="btn-download-cached-shop-shop_camden_bikefix"]')
        ).not.toBeNull()
        expect(
          syncEl.querySelector('[data-testid="btn-download-cached-shop-shop_hackney_cycles"]')
        ).not.toBeNull()
        expect(syncEl.querySelector('[data-testid="btn-download-all-cached-shops"]')).not.toBeNull()
      })

      // Click per-shop Download button on Camden Bikefix
      syncEl.querySelector('[data-testid="btn-download-cached-shop-shop_camden_bikefix"]').click()
      await vi.waitFor(() => {
        expect(downloadedFiles.length).toBe(1)
      })

      // Click header Download Cache button (exports all cached shops)
      syncEl.querySelector('[data-testid="btn-download-all-cached-shops"]').click()
      await vi.waitFor(() => {
        expect(downloadedFiles.length).toBe(2)
      })
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      HTMLAnchorElement.prototype.click = origAnchorClick
    }

    // Parse exported JSON payloads and verify standard Bikefix backup format + stripped foreign keys
    const readBlobText = (blob) =>
      typeof blob.text === 'function'
        ? blob.text()
        : new Promise((resolve, reject) => {
            const r = new FileReader()
            r.onload = () => resolve(String(r.result || ''))
            r.onerror = () => reject(r.error)
            r.readAsText(blob)
          })

    const singleShopBackup = JSON.parse(await readBlobText(downloadedFiles[0]))
    expect(singleShopBackup.version).toBe(3)
    expect(singleShopBackup.exportedFromCache).toBe(true)
    expect(singleShopBackup.profile.shopName).toBe('Camden Bikefix')
    expect(singleShopBackup.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
    expect(singleShopBackup.profile.geohash).toBe('gcpvj0du')
    expect(singleShopBackup.parts.map((p) => p.id)).toEqual(['p_camden_brake'])
    expect(singleShopBackup.parts[0].ownerPublicKey).toBeUndefined()
    expect(singleShopBackup.parts[0].signature).toBeUndefined()
    expect(singleShopBackup.parts[0].image).toContain('data:image/png;base64,')
    expect(singleShopBackup.shopPages.map((p) => p.id)).toEqual(['sp_camden_home'])
    expect(singleShopBackup.shopPages[0].ownerPublicKey).toBeUndefined()
    expect(singleShopBackup.shopPages[0].signature).toBeUndefined()

    const allCacheBackup = JSON.parse(await readBlobText(downloadedFiles[1]))
    expect(allCacheBackup.parts.map((p) => p.id).sort()).toEqual([
      'p_camden_brake',
      'p_hackney_wheel'
    ])

    // 3. Scenario A: Brand-new blank device imports the downloaded cache JSON as its own data
    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    const freshImportRes = localFirst.importBackupPayload(singleShopBackup)
    expect(freshImportRes.adoptedFromCache).toBe(true)
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Sat 09:00-18:00')
    expect(localFirst.getPartsCatalogue().map((p) => p.id)).toEqual(['p_camden_brake'])
    expect(
      localFirst.getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true }).map((p) => p.id)
    ).toEqual(['sp_camden_home'])

    // 4. Scenario B: Existing Bike Shop Owner ("Brighton Spokes") imports the all-cache backup
    //    -> keeps Brighton Spokes' own shop profile & adopts all parts/pages into shop_brighton_spokes!
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Sam',
      shopName: 'Brighton Spokes',
      openingHours: 'Mon-Fri 08:30-17:30',
      geohash: 'gcpc1234'
    })
    localFirst.importBackupPayload(allCacheBackup)
    expect(localFirst.state.profile.shopName).toBe('Brighton Spokes')
    expect(localFirst.state.profile.shopId).toBe('shop_brighton_spokes')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Fri 08:30-17:30')
    expect(localFirst.getPartsCatalogue().map((p) => p.id).sort()).toEqual([
      'p_camden_brake',
      'p_hackney_wheel'
    ])
    expect(
      localFirst.getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true }).map((p) => p.id)
    ).toEqual(['sp_camden_home'])
  })

  it('exports syncSettings (without plaintext passphrase) and lets users selectively choose which sections to import on /sync', async () => {
    // 1. Create a rich workshop backup on Shop A ("Camden Bikefix")
    localFirst.setRole('shop', {
      displayName: 'Marcus',
      ownerName: 'Marcus',
      shopName: 'Camden Bikefix',
      phone: '+44 20 7946 0001',
      email: 'camden@bikefix.co.uk',
      openingHours: 'Mon-Sat 09:00-18:00',
      geohash: 'gcpvj0du',
      staffNames: { mechanic: ['Tom', 'Priya'], receptionist: ['Elena'] },
      roleNames: { shop: 'Marcus', mechanic: 'Tom' }
    })
    await localFirst.savePart({
      id: 'p_camden_chain',
      title: '11-Speed Chain Replacement',
      itemPrice: 28,
      labourPrice: 15,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_camden_about',
      url: '/about',
      title: 'About Camden Bikefix',
      content: 'Serving NW1 since 2018.',
      published: true
    })
    await localFirst.saveBike({
      id: 'bike_brompton_1',
      name: 'Brompton M6L',
      make: 'Brompton',
      model: 'M6L',
      frameNumber: 'BR-9911'
    })
    await localFirst.saveJob({
      id: 'job_camden_1',
      title: 'Full Winter Service',
      bikeId: 'bike_brompton_1',
      status: 'pending'
    })
    localFirst.setCustomerLocation({ geohash: 'gcpvj0du', radiusKm: 20 })
    localFirst.SyncTargets.Firestore.setSyncCode('SHOP-CAMDEN1')
    localFirst.SyncTargets.LocalLAN.setServerUrl('http://192.168.1.42:8787')
    localFirst.SyncManager.settings.passphrase = 'super-secret-master-key'
    localFirst.SyncManager.settings.enabledTargets = ['firestore', 'localLan']
    localFirst.SyncManager.saveSyncSettings()

    // Trigger "Export JSON Backup" on /sync and capture the Blob
    const exportedBlobs = []
    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const origAnchorClick = HTMLAnchorElement.prototype.click
    URL.createObjectURL = vi.fn((blob) => {
      exportedBlobs.push(blob)
      return 'blob:mock-full-backup'
    })
    URL.revokeObjectURL = vi.fn()
    HTMLAnchorElement.prototype.click = vi.fn()

    let fullBackupJson = ''
    try {
      const exportEl = document.createElement('div')
      renderSyncView(exportEl, {})
      exportEl.querySelector('#btn-export-backup').click()
      await vi.waitFor(() => {
        expect(exportedBlobs.length).toBe(1)
      })
      fullBackupJson = await (typeof exportedBlobs[0].text === 'function'
        ? exportedBlobs[0].text()
        : new Promise((resolve, reject) => {
            const r = new FileReader()
            r.onload = () => resolve(String(r.result || ''))
            r.onerror = () => reject(r.error)
            r.readAsText(exportedBlobs[0])
          }))
    } finally {
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      HTMLAnchorElement.prototype.click = origAnchorClick
    }

    const parsedExport = JSON.parse(fullBackupJson)
    expect(parsedExport.syncSettings).toEqual({
      syncCode: 'SHOP-CAMDEN1',
      enabledTargets: ['firestore', 'localLan'],
      lanServerUrl: 'http://192.168.1.42:8787',
      shareMode: false
    })
    // Security: plaintext master passphrase must never leak into exported JSON
    expect(fullBackupJson).not.toContain('super-secret-master-key')

    // 2. Switch to another existing shop ("Brighton Spokes") with its own data & sync code
    CryptoKeys._cachedKeyPair = null
    localStorage.clear()
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Sam',
      ownerName: 'Sam',
      shopName: 'Brighton Spokes',
      openingHours: 'Mon-Fri 08:30-17:30',
      geohash: 'gcpc1234'
    })
    await localFirst.saveShopPage({
      id: 'sp_brighton_home',
      url: '/',
      title: 'Brighton Spokes Home',
      content: 'By the seafront.',
      published: true
    })
    await localFirst.saveJob({
      id: 'job_brighton_1',
      title: 'Puncture Repair',
      status: 'pending'
    })
    localFirst.SyncTargets.Firestore.setSyncCode('SHOP-BRIGHTON')
    localFirst.SyncTargets.LocalLAN.setServerUrl('http://10.0.0.5:8787')
    localFirst.SyncManager.settings.enabledTargets = ['firestore']
    localFirst.SyncManager.saveSyncSettings()

    const syncEl = document.createElement('div')
    renderSyncView(syncEl, {})

    const selectBackupFile = async (jsonStr, filename = 'camden-backup.json') => {
      const input = syncEl.querySelector('#input-import-backup')
      const file = new File([jsonStr], filename, { type: 'application/json' })
      Object.defineProperty(input, 'files', { value: [file], configurable: true })
      input.dispatchEvent(new Event('change'))
      await vi.waitFor(() => {
        expect(syncEl.querySelector('[data-testid="import-backup-options"]')).not.toBeNull()
      })
    }

    // 3. Load full backup -> test Select None -> pick ONLY parts + bikes
    await selectBackupFile(fullBackupJson, 'camden-backup.json')
    expect(syncEl.querySelector('[data-testid="chk-import-profile"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-parts"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-pages"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-bikes"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-jobs"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-settings"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-syncSettings"]').checked).toBe(true)

    syncEl.querySelector('[data-testid="btn-import-select-none"]').click()
    expect(syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').disabled).toBe(true)

    const toggleSection = (key, checked) => {
      const chk = syncEl.querySelector(`[data-testid="chk-import-${key}"]`)
      chk.checked = checked
      chk.dispatchEvent(new Event('change'))
    }
    toggleSection('parts', true)
    toggleSection('bikes', true)
    expect(syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').disabled).toBe(false)

    syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').click()
    expect(syncEl.querySelector('[data-testid="import-backup-options"]')).toBeNull()

    // ONLY parts (adopted into Brighton Spokes) & bikes should be imported!
    expect(localFirst.getPartsCatalogue().map((p) => p.id)).toContain('p_camden_chain')
    expect((localFirst.state.bikes || []).map((b) => b.id)).toEqual(['bike_brompton_1'])
    // Everything else must remain strictly Brighton Spokes' original data
    expect(localFirst.state.profile.shopName).toBe('Brighton Spokes')
    expect(localFirst.state.profile.ownerName).toBe('Sam')
    expect(
      localFirst.getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true }).map((p) => p.id)
    ).toEqual(['sp_brighton_home'])
    expect((localFirst.state.jobs || []).map((j) => j.id)).toEqual(['job_brighton_1'])
    expect(localFirst.SyncTargets.Firestore.getExistingSyncCode()).toBe('SHOP-BRIGHTON')
    expect(localFirst.SyncTargets.LocalLAN.getServerUrl()).toBe('http://10.0.0.5:8787')
    expect(localFirst.SyncManager.settings.enabledTargets).toEqual(['firestore'])

    // 4. Load again and import ONLY local profile & syncSettings
    await selectBackupFile(fullBackupJson, 'camden-backup.json')
    syncEl.querySelector('[data-testid="btn-import-select-none"]').click()
    toggleSection('profile', true)
    toggleSection('syncSettings', true)
    syncEl.querySelector('[data-testid="btn-confirm-import-backup"]').click()

    expect(localFirst.state.profile.shopName).toBe('Camden Bikefix')
    expect(localFirst.state.profile.ownerName).toBe('Marcus')
    expect(localFirst.state.profile.staffNames.mechanic).toEqual(['Tom', 'Priya'])
    expect(localFirst.state.profile.roleNames.mechanic).toBe('Tom')
    expect(localFirst.SyncTargets.Firestore.getExistingSyncCode()).toBe('SHOP-CAMDEN1')
    expect(localFirst.SyncTargets.LocalLAN.getServerUrl()).toBe('http://192.168.1.42:8787')
    expect(localFirst.SyncManager.settings.enabledTargets).toEqual(['firestore', 'localLan'])
    // Jobs still untouched because jobs was unchecked
    expect((localFirst.state.jobs || []).map((j) => j.id)).toEqual(['job_brighton_1'])

    // 5. Verify cached-shop backup defaults profile checkbox to unchecked on an existing shop
    const cacheExport = {
      ...parsedExport,
      exportedFromCache: true,
      bikes: [],
      jobs: [],
      syncSettings: undefined
    }
    await selectBackupFile(JSON.stringify(cacheExport), 'bikefix_cache_camden.json')
    expect(syncEl.querySelector('[data-testid="chk-import-profile"]').checked).toBe(false)
    expect(syncEl.querySelector('[data-testid="chk-import-parts"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-pages"]').checked).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-bikes"]').disabled).toBe(true)
    expect(syncEl.querySelector('[data-testid="chk-import-syncSettings"]').disabled).toBe(true)
    syncEl.querySelector('[data-testid="btn-cancel-import-backup"]').click()
    expect(syncEl.querySelector('[data-testid="import-backup-options"]')).toBeNull()
  })

  it('chunks >1 MiB shop_public storefronts cleanly, hydrates & verifies ECDSA signatures, and surfaces publish errors instead of failing silently', async () => {
    const FIRESTORE_MAX_DOC_BYTES = 1048487
    const mockDocs = new Map()
    let simulateOffline = false
    const makeDocRef = (docPath) => ({
      get: async () => ({
        exists: mockDocs.has(docPath),
        data: () => mockDocs.get(docPath)
      }),
      set: async (data, opts) => {
        if (simulateOffline) {
          const err = new Error('Client is offline')
          err.code = 'unavailable'
          throw err
        }
        const serialized = JSON.stringify(data || {})
        if (Buffer.byteLength(serialized, 'utf8') > FIRESTORE_MAX_DOC_BYTES) {
          throw new Error(
            `Document ${docPath} exceeds maximum size of ${FIRESTORE_MAX_DOC_BYTES} bytes.`
          )
        }
        const next = opts && opts.merge && mockDocs.has(docPath)
          ? { ...mockDocs.get(docPath), ...data }
          : { ...data }
        mockDocs.set(docPath, next)
      },
      collection: (subCol) => ({
        doc: (subId) => makeDocRef(`${docPath}/${subCol}/${subId}`)
      })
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

    try {
      localFirst.setRole('shop', {
        displayName: 'Alex',
        ownerName: 'Alex',
        shopName: 'Big Storefront Cycles',
        openingHours: 'Mon-Sat 08:30-18:00',
        geohash: 'gcpvj0du',
        phone: '+44 20 7946 0888'
      })
      const kp = await CryptoKeys.getOrCreateUserKeyPair()
      localFirst.CLIENT_ID = kp.publicKeyBase64

      // Add a heavy public storefront (~950 KB across 25 parts with Base64 thumbnails + rich page)
      const chunkThumb = 'data:image/jpeg;base64,' + 'A'.repeat(36000)
      for (let i = 0; i < 25; i++) {
        await localFirst.savePart({
          id: `pub_big_part_${i}`,
          title: `Service Package #${i}`,
          category: 'Servicing',
          itemPrice: 10 + i,
          labourPrice: 25,
          customerSelectable: true,
          image: chunkThumb
        })
      }
      await localFirst.saveShopPage({
        id: 'pub_big_page_1',
        url: '/',
        title: 'Big Storefront Home',
        content: '# Big Storefront Cycles\n\n' + 'Full workshop repairs. '.repeat(300),
        published: true
      })

      // 1. Publishing succeeds via automatic chunking without hitting Firestore's 1 MiB cap!
      const pubRes = await localFirst.publishPublicShopShare()
      expect(pubRes.syncedToCloud).toBe(true)
      expect(pubRes.syncError).toBe('')
      expect(pubRes.chunked).toBe(true)
      expect(pubRes.chunkCount).toBeGreaterThanOrEqual(2)

      const parentDoc = mockDocs.get(`shop_public/${pubRes.shopId}`)
      expect(parentDoc).toBeDefined()
      expect(parentDoc.chunked).toBe(true)
      expect(parentDoc.publicPartCount).toBe(25)
      expect(parentDoc.publicParts).toEqual([])
      expect(parentDoc.pages).toEqual([])
      expect(localFirst.isShopEligibleForPublicMap(parentDoc)).toBe(true)

      const chunkKeys = Array.from(mockDocs.keys()).filter((k) =>
        k.startsWith(`shop_public/${pubRes.shopId}/chunks/`)
      )
      expect(chunkKeys.length).toBe(pubRes.chunkCount)

      // 2. Customer fetches & hydrates the chunked storefront and verifies the full ECDSA signature!
      const fetched = await localFirst.fetchPublicShopBundle(pubRes.shopId)
      expect(fetched.publicParts.length).toBe(25)
      expect(fetched.pages.length).toBe(1)
      const verified = await localFirst.verifyPublicShopShareBundle(fetched, kp.publicKeyBase64)
      expect(verified.valid).toBe(true)
      expect(verified.publicParts.length).toBe(25)
      expect(verified.pages[0].title).toBe('Big Storefront Home')

      // 3. When Firestore is unavailable, publishPublicShopShare surfaces syncError (no silent fail)
      //    and SyncView displays an error banner!
      simulateOffline = true
      const failRes = await localFirst.publishPublicShopShare()
      expect(failRes.syncedToCloud).toBe(false)
      expect(failRes.syncError).toMatch(/offline|reach|network/i)

      const syncEl = document.createElement('div')
      document.body.appendChild(syncEl)
      const cleanupSync = renderSyncView(syncEl, {})
      syncEl.querySelector('#btn-sync-publish-public').click()
      await vi.waitFor(() => {
        const banner = syncEl.querySelector('[data-testid="sync-feedback-banner"]')
        expect(banner).not.toBeNull()
        expect(banner.getAttribute('data-feedback-type')).toBe('error')
        expect(banner.textContent).toMatch(/could not publish/i)
      })
      cleanupSync()
      syncEl.remove()

      // 4. Permission-denied diagnostics: distinguish signing-key mismatch vs undeployed chunk rules
      simulateOffline = false
      const makePermErr = () => {
        const err = new Error('Missing or insufficient permissions.')
        err.code = 'permission-denied'
        return err
      }

      // 4a. Existing shop_public doc owned by a different device's ECDSA key -> actionable signing-key message
      const otherKeyDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({
                shopId: pubRes.shopId,
                ownerPublicKey: 'DIFFERENT_DEVICE_PUBKEY_BASE64'
              })
            }),
            set: async () => {
              throw makePermErr()
            },
            collection: () => ({
              doc: () => ({
                set: async () => {
                  throw makePermErr()
                }
              })
            })
          })
        })
      }
      localFirst.SyncTargets.Firestore.init = async () => otherKeyDb
      localFirst.SyncTargets.Firestore.db = otherKeyDb
      const keyMismatchRes = await localFirst.publishPublicShopShare()
      expect(keyMismatchRes.syncedToCloud).toBe(false)
      expect(keyMismatchRes.syncError).toMatch(/different device's ECDSA signing key/i)

      // 4b. Chunked write blocked while ownerPublicKey matches (or doc does not exist yet) -> undeployed rules guidance
      const oldRulesDb = {
        collection: () => ({
          doc: () => ({
            get: async () => ({
              exists: true,
              data: () => ({
                shopId: pubRes.shopId,
                ownerPublicKey: kp.publicKeyBase64
              })
            }),
            set: async () => Promise.resolve(),
            collection: () => ({
              doc: () => ({
                set: async () => {
                  throw makePermErr()
                }
              })
            })
          })
        })
      }
      localFirst.SyncTargets.Firestore.init = async () => oldRulesDb
      localFirst.SyncTargets.Firestore.db = oldRulesDb
      const chunkRulesRes = await localFirst.publishPublicShopShare()
      expect(chunkRulesRes.syncedToCloud).toBe(false)
      expect(chunkRulesRes.syncError).toMatch(/firestore\.rules/i)
      expect(chunkRulesRes.syncError).toMatch(/chunks/i)
    } finally {
      localFirst.SyncTargets.Firestore.init = origInit
      localFirst.SyncTargets.Firestore.db = origDb
    }
  })

  it('shows all 6 bike shops on the map while displaying only the nearest 3 in the HomeView dropdown', async () => {
    const specs = [
      { id: 'shop_camden_cycles', name: 'Camden Cycles', gh: 'gcpvhv8t' },
      { id: 'shop_bloomsbury_bikeworks', name: 'Bloomsbury Bikeworks', gh: 'gcpvj5qn' },
      { id: 'shop_hampstead_velo', name: 'Hampstead Velo', gh: 'gcpv7fnq' },
      { id: 'shop_hackney_cycles', name: 'Hackney Marsh Cycles', gh: 'gcpvnzx1' },
      { id: 'shop_stratford_gears', name: 'Stratford Gears', gh: 'u10j0nft' },
      { id: 'shop_forest_gate_repairs', name: 'Forest Gate Repairs', gh: 'u10j28rq' }
    ]

    const bundles = []
    for (const s of specs) {
      localFirst.resetState()
      CryptoKeys._cachedKeyPair = null
      localFirst.setRole('shop', {
        displayName: s.name,
        shopName: s.name,
        openingHours: 'Mon-Sat 09:00-18:00',
        geohash: s.gh
      })
      await localFirst.savePart({
        id: `p_${s.id}`,
        title: `${s.name} Tune`,
        itemPrice: 10,
        labourPrice: 30,
        customerSelectable: true
      })
      await localFirst.saveShopPage({
        id: `pg_${s.id}`,
        url: '/',
        title: `${s.name} Home`,
        content: `Welcome to ${s.name}`,
        Weight: 1
      })
      bundles.push(await localFirst.buildPublicShopShareBundle())
    }

    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Jordan' })
    localFirst.setCustomerLocation({ geohash: 'gcpvhv84', radiusKm: 30 })

    const container = document.createElement('div')
    const cleanup = renderHomeView(container, {
      getPublicShops(cb) {
        cb(bundles)
        return () => {}
      }
    })

    // Dropdown shows Default + nearest 3 to Camden (gcpvhv84)
    const selectEl = container.querySelector('[data-testid="customer-shop-select"]')
    const optionValues = Array.from(selectEl.querySelectorAll('option'))
      .map((o) => o.value)
      .filter(Boolean)
    expect(optionValues).toEqual([
      'shop_camden_cycles',
      'shop_bloomsbury_bikeworks',
      'shop_hampstead_velo'
    ])

    // Opening the Map renders ALL 6 eligible bike shop pins
    container.querySelector('[data-testid="btn-toggle-shop-map"]').click()
    const mapPins = container.querySelectorAll('[data-testid^="map-shop-pin-"]')
    expect(mapPins.length).toBe(6)

    // Moving customer location to Stratford (u10j0nf5) switches the dropdown to the new nearest 3
    localFirst.setCustomerLocation({ geohash: 'u10j0nf5', radiusKm: 30 })
    const selectEl2 = container.querySelector('[data-testid="customer-shop-select"]')
    const optionValues2 = Array.from(selectEl2.querySelectorAll('option'))
      .map((o) => o.value)
      .filter(Boolean)
    expect(optionValues2).toEqual([
      'shop_stratford_gears',
      'shop_forest_gate_repairs',
      'shop_hackney_marsh_cycles'
    ])
    expect(container.querySelectorAll('[data-testid^="map-shop-pin-"]').length).toBe(6)

    cleanup()
  })

  it('loads compact geohash-first UK independent bike shops text list and deduplicates against active Bikefix shops on the map', async () => {
    const txtPath = path.resolve(process.cwd(), 'public/uk-independent-bike-shops.txt')
    const rawText = fs.readFileSync(txtPath, 'utf8')
    const directory = parseDirectoryShopsText(rawText)
    expect(directory.length).toBeGreaterThan(500)
    const rawLines = rawText.trim().split('\n')
    expect(directory.length).toBe(rawLines.length)
    expect(directory.every((s) => typeof s.name === 'string' && s.name.trim() && /^[0-9b-hjkmnp-z]{8}$/.test(s.geohash))).toBe(true)

    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Cycles',
      geohash: 'gcpvhv84',
      openingHours: 'Mon-Sat 9:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_camden',
      title: 'Puncture Repair',
      itemPrice: 5,
      labourPrice: 15,
      customerSelectable: true
    })
    const activeBundle = await localFirst.buildPublicShopShareBundle()

    // Text format: `<8-char-geohash> <Shop Name>` per line
    const sampleDirText = [
      'gcpvhv88 Camden Cycles Ltd',
      'gcpvhv84 Renamed Same Address Shop',
      'gcvj2s1b Biggar Bike Shed'
    ].join('\n')
    const deduped = deduplicateDirectoryShops(sampleDirText, [activeBundle])
    expect(deduped).toEqual([{ name: 'Biggar Bike Shed', geohash: 'gcvj2s1b' }])

    localFirst.setRole('customer', { displayName: 'Pat' })
    localFirst.setSelectedShop('')
    const homeEl = document.createElement('div')
    const cleanup = renderHomeView(homeEl, {
      ukDirectoryShops: parseDirectoryShopsText(sampleDirText),
      getPublicShops(cb) {
        cb([activeBundle])
        return () => {}
      }
    })
    homeEl.querySelector('[data-testid="btn-toggle-shop-map"]').click()
    expect(homeEl.querySelectorAll('[data-testid^="map-shop-pin-"]').length).toBe(1)
    expect(homeEl.querySelector('[data-testid="map-directory-summary"]')?.textContent).toContain(
      '1 active Bikefix shop(s) · 1 UK independent bike shops'
    )
    cleanup()
  })

  it('applies bike shop selection only to cyclists, while shop owners, receptionists, and mechanics always use their own workshop', async () => {
    // 1. Build two distinct signed public shop bundles: Own Workshop ("Camden Cycles") and External ("Other Cycles")
    localFirst.setRole('shop', {
      displayName: 'Marcus Owner',
      shopName: 'Camden Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.savePart({
      id: 'p_own_camden_1',
      title: 'Camden Full Service',
      itemPrice: 10,
      labourPrice: 50,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_own_camden_pub',
      url: '/',
      title: 'Camden Cycles Workshop',
      content: 'Welcome to **Camden Cycles**.',
      Weight: 1,
      published: true
    })
    await localFirst.saveShopPage({
      id: 'sp_own_camden_draft',
      url: '/',
      title: 'Camden Private Draft',
      content: 'Owner-only draft.',
      Weight: 2,
      published: false
    })
    const camdenBundle = await localFirst.buildPublicShopShareBundle()
    const camdenSavedState = localFirst.getPayloadFromState()

    localFirst.resetState()
    CryptoKeys._cachedKeyPair = null
    localFirst.setRole('shop', {
      displayName: 'Other Owner',
      shopName: 'Other Cycles',
      geohash: 'gcpvj0du',
      openingHours: 'Tue-Sat 09:00-17:30'
    })
    await localFirst.savePart({
      id: 'p_ext_other_1',
      title: 'Other Puncture Fix',
      itemPrice: 5,
      labourPrice: 15,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_ext_other_pub',
      url: '/',
      title: 'Other Cycles Info',
      content: 'External shop content.',
      Weight: 1,
      published: true
    })
    const otherBundle = await localFirst.buildPublicShopShareBundle()

    const mockApp = {
      getPublicShops(cb) {
        cb([camdenBundle, otherBundle])
        return () => {}
      }
    }

    const footerEl = document.createElement('footer')
    document.body.appendChild(footerEl)

    try {
      // 2. Verify all three workshop staff roles: shop owner, receptionist, and mechanic
      for (const staffRole of ['shop', 'receptionist', 'mechanic']) {
        localFirst.resetState()

        // Simulate a visitor who had previously selected an external shop before becoming workshop staff
        await localFirst.applyPublicShopBundleForCustomer(otherBundle)
        expect(localFirst.getSelectedShopId()).toBe('shop_other_cycles')
        expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(true)

        // Hydrate their workshop data and switch into the staff role
        localFirst.applyPayloadToState({
          ...camdenSavedState,
          role: staffRole,
          selectedShopId: 'shop_other_cycles',
          selectedShopPublicKey: otherBundle.ownerPublicKey,
          selectedShopInfo: {
            shopId: 'shop_other_cycles',
            shopName: 'Other Cycles'
          }
        })
        localFirst.setRole(staffRole, {
          displayName: staffRole === 'shop' ? 'Marcus Owner' : `${staffRole} Staff`,
          shopName: 'Camden Cycles',
          shopId: 'shop_camden_cycles'
        })

        // Core getters ignore selectedShopId for workshop staff; mutators are no-ops
        expect(localFirst.isWorkshopStaffRole()).toBe(true)
        expect(localFirst.getActiveShopId()).toBe('shop_camden_cycles')
        expect(localFirst.getSelectedShopId()).toBe('')
        expect(localFirst.getSelectedShopPublicKey()).toBe('')
        expect(localFirst.getSelectedShopInfo()).toBeNull()
        expect(localFirst.setSelectedShop('shop_other_cycles', otherBundle.ownerPublicKey)).toBe('')
        expect(await localFirst.applyPublicShopBundleForCustomer(otherBundle)).toBe(false)
        expect(await localFirst.importPublicPartsForShop('shop_other_cycles', otherBundle)).toEqual({
          imported: false,
          shopId: '',
          partCount: 0
        })
        expect(await localFirst.maybeAutoSelectDefaultShop([otherBundle], otherBundle.ownerPublicKey)).toBe(
          false
        )

        // Persistent Selected Bike Shop footer MUST stay hidden for workshop staff
        expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(false)
        expect(footerEl.style.display).toBe('none')
        expect(document.body.classList.contains('has-selected-shop-footer')).toBe(false)

        // HomeView hides cyclist shop selector/map/location, uses own shop pages & booking link,
        // and ignores external /shop/:slug deep-links for shop selection
        const homeEl = document.createElement('div')
        const cleanupHome = renderHomeView(homeEl, mockApp, { shopSlug: 'other-cycles' })
        expect(homeEl.querySelector('[data-testid="customer-shop-selector-bar"]').style.display).toBe(
          'none'
        )
        expect(homeEl.querySelector('[data-testid="customer-shop-select"]')).toBeNull()
        expect(homeEl.querySelector('[data-testid="btn-toggle-shop-map"]')).toBeNull()
        expect(homeEl.querySelector('[data-testid="btn-toggle-customer-location"]')).toBeNull()
        expect(
          homeEl.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')
        ).toBe('/shop/camden-cycles/book')
        expect(homeEl.textContent).toContain('Camden Cycles Workshop')
        expect(homeEl.textContent).not.toContain('Other Cycles Info')
        if (staffRole === 'shop') {
          expect(homeEl.textContent).toContain('Camden Private Draft')
          expect(homeEl.querySelector('[data-testid="btn-edit-page-sp_own_camden_pub"]')).not.toBeNull()
        } else {
          expect(homeEl.textContent).not.toContain('Camden Private Draft')
          expect(homeEl.querySelector('[data-testid="btn-edit-page-sp_own_camden_pub"]')).toBeNull()
        }
        cleanupHome()

        // JobsView booking route deep-link to an external shop does NOT switch staff away from their own workshop
        const jobsEl = document.createElement('div')
        const cleanupJobs = renderJobsView(
          jobsEl,
          mockApp,
          { shopSlug: 'other-cycles' },
          { section: 'new-job' }
        )
        expect(localFirst.getSelectedShopId()).toBe('')
        cleanupJobs()

        // SyncView hides Select/Selected on cached external shops and protects own workshop for ALL staff roles
        const idbStore = { shop_public: [camdenBundle, otherBundle] }
        const mockSimpleIDB = {
          get: async (k) => idbStore[k],
          set: async (k, v) => {
            idbStore[k] = v
          }
        }
        expect(localFirst.getCachedShops(idbStore.shop_public).map((s) => s.shopId)).toEqual([
          'shop_other_cycles'
        ])
        const syncEl = document.createElement('div')
        const cleanupSync = renderSyncView(syncEl, { SimpleIDB: mockSimpleIDB })
        await new Promise((r) => setTimeout(r, 60))
        expect(syncEl.querySelector('[data-action="select-cached-shop"]')).toBeNull()
        expect(syncEl.querySelector('[data-testid="cached-shop-selected-badge"]')).toBeNull()
        cleanupSync()

        // Clearing external cache preserves own shop's parts & pages for owner, receptionist, AND mechanic
        await localFirst.clearAllCachedShops(mockSimpleIDB)
        expect(localFirst.state.parts.some((p) => p.shopId === 'shop_camden_cycles')).toBe(true)
        expect(localFirst.state.shopPages.some((p) => p.shopId === 'shop_camden_cycles')).toBe(true)
        expect(idbStore.shop_public.map((b) => b.shopId)).toEqual(['shop_camden_cycles'])
      }

      // 3. Switching to Cyclist ('customer') re-enables bike shop selection, selector UI, and footer
      localFirst.setRole('customer', { displayName: 'Alex Cyclist' })
      expect(localFirst.isWorkshopStaffRole()).toBe(false)
      expect(await localFirst.applyPublicShopBundleForCustomer(otherBundle)).toBe(true)
      expect(localFirst.getSelectedShopId()).toBe('shop_other_cycles')
      expect(renderSelectedShopFooter(footerEl, localFirst)).toBe(true)
      expect(footerEl.querySelector('[data-testid="selected-shop-footer-name"]').textContent).toBe(
        'Other Cycles'
      )

      const cyclistHome = document.createElement('div')
      const cleanupCyclistHome = renderHomeView(cyclistHome, mockApp)
      expect(
        cyclistHome.querySelector('[data-testid="customer-shop-selector-bar"]').style.display
      ).toBe('')
      expect(cyclistHome.textContent).toContain('Other Cycles Info')
      expect(
        cyclistHome.querySelector('[data-testid="home-book-in-btn"]').getAttribute('href')
      ).toBe('/shop/other-cycles/book')
      cleanupCyclistHome()
    } finally {
      footerEl.remove()
    }
  })
})
