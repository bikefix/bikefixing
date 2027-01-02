// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { CryptoKeys } from '../crypto.js'
import { STORAGE_KEYS } from '../core/constants.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderHomeView } from '../views/HomeView.js'
import { getFreewheelPlayCount, resetFreewheelPlayState } from '../core/freewheelSound.js'

describe('Public Shops, Map & Verification — publishing & verification', () => {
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
      const savedState = JSON.parse(localStorage.getItem(localFirst.STORAGE_KEY))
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
    // 1. Bike Shop Owner A adds content to "/" from the Pages route
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix'
    })
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {}, {}, { section: 'pages' })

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

    // 3. Customer opens direct storefront URLs /shop/:slug (no global shop dropdown on /)
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Alice' })
    const mockApp = {
      getPublicShops(cb) {
        cb(publicBundles)
        return () => {}
      }
    }

    // On "/", neither non-default shop's content or dropdown is shown
    const mainHome = document.createElement('div')
    const cleanupMainHome = renderHomeView(mainHome, mockApp)
    expect(mainHome.querySelector('[data-testid="customer-shop-select"]')).toBeNull()
    expect(mainHome.textContent).not.toContain('Camden Opening Hours')
    expect(mainHome.textContent).not.toContain('Hackney Same-Day Punctures')
    cleanupMainHome()

    // Direct storefront /shop/camden-bikefix shows Camden's pages
    const camdenHome = document.createElement('div')
    const cleanupCamden = renderHomeView(camdenHome, mockApp, { shopSlug: 'camden-bikefix' })
    expect(camdenHome.textContent).toContain('Camden Opening Hours')
    expect(camdenHome.querySelector('[data-testid="shop-page-badge"]')?.textContent).toBe(
      'Camden Bikefix'
    )
    expect(camdenHome.textContent).toContain('Open Tue-Sat 9am to 6pm in Camden!')
    expect(camdenHome.textContent).not.toContain('Hackney Same-Day Punctures')
    cleanupCamden()

    // Direct storefront /shop/hackney-cycles shows Hackney's pages
    const hackneyHome = document.createElement('div')
    const cleanupHackney = renderHomeView(hackneyHome, mockApp, { shopSlug: 'hackney-cycles' })
    expect(hackneyHome.textContent).toContain('Hackney Same-Day Punctures')
    expect(hackneyHome.textContent).not.toContain('Camden Opening Hours')
    cleanupHackney()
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

    // 3. Customer verifies Shop A's pages and parts against Shop A's public key
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Charlie' })
    localFirst.state.parts = [validPart, tamperedPart]

    // Verify cryptographically
    const remotePages = [validPage, forgedPage]
    const verification = await localFirst.verifyShopItems(
      'shop_camden_bikefix',
      shopAKp.publicKeyBase64,
      remotePages
    )
    expect(verification.validPages.map((p) => p.id)).toEqual(['sp_valid_camden'])
    expect(verification.invalidPages.map((p) => p.id)).toEqual(['sp_forged_camden'])
    expect(verification.validParts.map((p) => p.id)).toEqual(['p_valid_camden'])
    expect(verification.invalidParts.map((p) => p.id)).toEqual(['p_tampered_camden'])

    // 4. Direct storefront /shop/camden-bikefix renders ONLY the genuine signed page from Shop A's public key
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(
      homeContainer,
      {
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
      },
      { shopSlug: 'camden-bikefix' }
    )
    expect(homeContainer.textContent).toContain('Verified Camden Offer')
    expect(homeContainer.textContent).toContain('Camden Bikefix')
    expect(homeContainer.textContent).not.toContain('✓ Verified: Camden Bikefix')
    expect(homeContainer.textContent).not.toContain('Forged Phishing Banner')
    cleanupHome()

    // 5. Customer's booking form part/labour search renders ONLY the genuine signed part and rejects the tampered part
    const custJobsContainer = document.createElement('div')
    renderJobsView(
      custJobsContainer,
      { route: { query: { pk: shopAKp.publicKeyBase64 } } },
      { shopSlug: 'camden-bikefix' },
      { section: 'new-job' }
    )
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

    // 4. Customer opens direct storefront /shop/camden-bikefix and sees verified public content & customer parts (no global selection)
    localFirst.resetState()
    localFirst.setRole('customer', { displayName: 'Dana' })
    expect(await localFirst.applyPublicShopBundleForCustomer(publicBundle)).toBe(true)
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(
      homeContainer,
      {
        getPublicShops(cb) {
          cb([publicBundle])
          return () => {}
        }
      },
      { shopSlug: 'camden-bikefix' }
    )

    expect(homeContainer.textContent).toContain('Camden Workshop Map Info')
    expect(homeContainer.textContent).toContain('Camden Bikefix')
    // Brand-new shop with 0 customer back-and-forth chats must NOT show the green Verified badge yet
    expect(homeContainer.textContent).not.toContain('✓ Verified: Camden Bikefix')
    // Verified public customer-selectable part is available when queried by shopId & publicKey
    const custSelectable = localFirst.getSelectablePartsForRole(
      publicBundle.shopId,
      publicBundle.ownerPublicKey
    )
    expect(custSelectable.map((p) => p.id)).toEqual(['p_pub_1'])
    cleanupHome()

    // 5. Once server marks shop verified (3+ distinct customers with back-and-forth chats), green ✓ Verified appears!
    const verifiedHomeContainer = document.createElement('div')
    const verifiedBundle = { ...publicBundle, verifiedShop: true, verifiedCustomerCount: 3 }
    const cleanupVerifiedHome = renderHomeView(
      verifiedHomeContainer,
      {
        getPublicShops(cb) {
          cb([verifiedBundle])
          return () => {}
        }
      },
      { shopSlug: 'camden-bikefix' }
    )
    expect(verifiedHomeContainer.textContent).toContain('✓ Verified: Camden Bikefix')
    expect(
      verifiedHomeContainer.querySelector('[data-testid="shop-storefront-badge"]').className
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
    expect(localFirst.workshopState.profile.geohash).toBe('')
    expect(localFirst.state.profile.geohash).toBeUndefined()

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
      const { renderMapView } = await import('../views/MapView.js')
      const mapContainer = document.createElement('div')
      const cleanupMap = renderMapView(mapContainer, {
        ukDirectoryShops: [],
        getPublicShops(cb) {
          cb([londonBundle, edinburghBundle])
          return () => {}
        }
      })

      // Geolocation must NOT be requested on initial page load before clicking GPS
      expect(mockGeo).not.toHaveBeenCalled()

      // Clicking GPS asks for location and centralizes the map on the cyclist's location
      mapContainer.querySelector('[data-testid="map-gps-btn"]').click()
      expect(mockGeo).toHaveBeenCalledTimes(1)
      await new Promise((r) => setTimeout(r, 20))
      expect(
        mapContainer.querySelector('[data-testid="rider-shop-map-canvas"]')?.getAttribute('data-center-geohash')
      ).toBe(localFirst.getCustomerLocation().geohash)

      // Open Location panel & click Download Local Shops
      mapContainer.querySelector('[data-testid="map-location-btn"]').click()
      mapContainer.querySelector('[data-testid="btn-download-local-shops"]').click()

      // Verified local London shop's public page & customer part were downloaded; faraway Edinburgh shop was NOT
      await vi.waitFor(() => {
        expect(localFirst.state.shopPages.some((p) => p.id === 'sp_local_london')).toBe(true)
        expect(localFirst.state.parts.some((p) => p.id === 'p_local_london')).toBe(true)
      })
      expect(localFirst.state.shopPages.some((p) => p.id === 'sp_far_edinburgh')).toBe(false)
      cleanupMap()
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
    const mockCustApp = {
      getPublicShops(cb) {
        cb([publicBundle, ineligibleNoHoursBundle, ineligibleNoMenuBundle])
        return () => {}
      }
    }
    const custContainer = document.createElement('div')
    document.body.appendChild(custContainer)
    let cleanupJobs = renderJobsView(custContainer, mockCustApp)

    // Customers do not see a personal Parts Catalogue button
    expect(custContainer.querySelector('[data-testid="btn-parts-catalogue"]')).toBeNull()

    // Customer opens /jobs/new via the top-menu "+" button to book a repair
    cleanupJobs()
    cleanupJobs = renderJobsView(custContainer, mockCustApp, {}, { section: 'new-job' })

    // Removed "Pick Part (optional)" dropdown must not be present
    expect(custContainer.querySelector('#new-job-part-select')).toBeNull()

    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="new-job-shop-selector"]')).not.toBeNull()

    // Shops without a Customer Menu cannot be cached/applied for booking.
    const appliedNoMenu = await localFirst.applyPublicShopBundleForCustomer(ineligibleNoMenuBundle)
    expect(appliedNoMenu).toBe(false)

    // The customer selects Soho Cycles inside the booking form (via /shop/soho-cycles/book)
    custContainer.querySelector('#btn-cancel-create').click()
    const shopImport = await localFirst.importPublicPartsForShop(publicBundle.shopId, publicBundle)
    expect(shopImport.partCount).toBe(1)
    cleanupJobs()
    cleanupJobs = renderJobsView(
      custContainer,
      mockCustApp,
      { shopSlug: 'soho-cycles' },
      { section: 'new-job' }
    )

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

    // Clicking "Change shop" reopens the inline shop selector page; pick Soho Cycles again
    custContainer.querySelector('[data-testid="btn-change-booking-shop"]').click()
    expect(custContainer.querySelector('[data-testid="new-job-shop-select"]')).toBeNull()
    expect(custContainer.querySelector('[data-testid="new-job-shop-selector"]')).not.toBeNull()
    custContainer.querySelector('[data-testid="btn-select-shop-shop_soho_cycles"]').click()
    await vi.waitFor(() => {
      expect(
        custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
      ).toContain('Hydraulic Brake Bleed')
    })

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
    expect(localFirst.state.selectedShopId).toBeUndefined()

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
    const mapAfter = document.createElement('div')
    const { renderMapView } = await import('../views/MapView.js')
    const cleanupMapAfter = renderMapView(mapAfter, {
      ukDirectoryShops: [],
      getPublicShops(cb) {
        cb([readyBundle])
        return () => {}
      }
    })
    expect(mapAfter.querySelector('[data-testid="map-active-shop-shop_hackney_spoke"]')).toBeNull()
    const mapCanvas = mapAfter.querySelector('[data-testid="rider-shop-map-canvas"]')
    expect(mapCanvas.getAttribute('data-active-shop-ids')).toContain('shop_hackney_spoke')
    const popup = mapCanvas._openActiveShopPopup('shop_hackney_spoke')
    expect(popup).not.toBeNull()
    expect(popup.textContent).toContain('Tue-Sat 09:30-18:00')
    expect(popup.textContent).toContain('1 menu items')
    cleanupMapAfter()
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

    // Private part info IS shown in the JobView services table for workshop staff
    const shopJobEl = document.createElement('div')
    const cleanupShopView = renderJobView(shopJobEl, {}, { id: 'job_booking_1' })
    expect(shopJobEl.textContent).toContain('Wholesale fluid bin 4')
    expect(shopJobEl.textContent).toContain('2026-11-18')
    cleanupShopView()

    // Reject with reason
    await localFirst.rejectJobBooking('job_booking_1', {
      rejectionReason: 'Fully booked until Tuesday'
    })
    job = localFirst.state.jobs.find((j) => j.id === 'job_booking_1')
    expect(job.booking.status).toBe('rejected')
    expect(job.booking.rejectionReason).toBe('Fully booked until Tuesday')

    // Customer cannot access private part record (and sees their own copy of the job in riderState)
    const custCopy = JSON.parse(JSON.stringify(job))
    custCopy.jobContext = 'personal'
    localFirst.setRole('customer', { displayName: 'Jamie' })
    localFirst.riderState.jobs.push(custCopy)
    expect(localFirst.getPrivatePart('part_brake_tune')).toBeNull()
    const custJobEl = document.createElement('div')
    const cleanupCustView = renderJobView(custJobEl, {}, { id: 'job_booking_1' })
    expect(custJobEl.querySelector('[data-testid="private-part-info-part_brake_tune"]')).toBeNull()
    expect(custJobEl.querySelector('[data-testid="booking-decision-alert"]').textContent).toContain(
      'Fully booked until Tuesday'
    )
    cleanupCustView()
  })

  it('marks the first HomeView storefront image eager/high priority and lazy-loads subsequent images', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Hero Cycles',
      shopId: 'shop_hero_cycles'
    })
    await localFirst.saveShopPage({
      id: 'pg_hero_1',
      shopId: 'shop_hero_cycles',
      url: '/',
      title: 'First Page',
      Weight: 1,
      published: true,
      content: 'Welcome',
      image: 'data:image/png;base64,AAAA'
    })
    await localFirst.saveShopPage({
      id: 'pg_hero_2',
      shopId: 'shop_hero_cycles',
      url: '/',
      title: 'Second Page',
      Weight: 2,
      published: true,
      content: 'Details',
      image: 'data:image/png;base64,BBBB'
    })

    const homeEl = document.createElement('div')
    const cleanup = renderHomeView(homeEl, {}, { shopSlug: 'hero-cycles' })
    try {
      const imgs = homeEl.querySelectorAll('img.card-img')
      expect(imgs.length).toBe(2)
      expect(imgs[0].loading).toBe('eager')
      expect(imgs[0].fetchPriority).toBe('high')
      expect(imgs[1].loading).toBe('lazy')
    } finally {
      cleanup?.()
    }
  })

})
