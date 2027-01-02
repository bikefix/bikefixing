import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  setupAndPublishShop,
  clickContextMenuItem,
  selectBookingShop,
  clickStatusNav
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

const OWN_SHOP_ID = 'shop_my_workshop_cycles'
const OTHER_SHOP_ID = 'shop_neighbourhood_bike_repairs'
const BIKE_FRAME = 'DUAL-ROLE-001'
const EMULATOR_BASE =
  'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents'

async function openActiveConversation(page) {
  const activeConversation = page.locator('[data-testid="chat-conv-item"].is-active')
  await activeConversation.waitFor({ state: 'visible' })
  await activeConversation.locator('.chat-conv-head').click()
  await page.waitForSelector('#chat-page-msg-input', { state: 'visible' })
}

async function waitForSubcollectionDocs(path, timeoutMs = 10000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const response = await fetch(`${EMULATOR_BASE}/${path}`)
    if (response.ok) {
      const body = await response.json()
      if (Array.isArray(body.documents) && body.documents.length > 0) return body.documents
    }
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
  throw new Error(`Timed out waiting for emulator documents in /${path}`)
}

async function run() {
  const server = await startPreviewServer()
  let browser
  const contexts = []

  try {
    browser = await chromium.launch({ headless: true })

    const ownShop = await createEmulatorPage(browser)
    contexts.push(ownShop.context)
    await setupAndPublishShop(ownShop.page, server.baseUrl, {
      shopId: OWN_SHOP_ID,
      shopName: 'My Workshop Cycles',
      owner: 'Riley Owner',
      serviceTitle: 'Owner Shop Safety Check',
      itemPrice: '12',
      labourPrice: '28'
    })

    const otherShop = await createEmulatorPage(browser)
    contexts.push(otherShop.context)
    await setupAndPublishShop(otherShop.page, server.baseUrl, {
      shopId: OTHER_SHOP_ID,
      shopName: 'Neighbourhood Bike Repairs',
      owner: 'Taylor Mechanic',
      serviceTitle: 'Neighbour Shop Tune-Up',
      itemPrice: '18',
      labourPrice: '42'
    })

    await ownShop.page.evaluate(() => {
      const core = window.HabitualCore
      core.workshopState.directChats.unshift({
        id: 'workshop_only_thread',
        title: 'Workshop-only dispatch',
        shopId: core.workshopState.profile.shopId,
        shopName: core.workshopState.profile.shopName,
        createdAt: core.getTodayKey(),
        updatedAt: Date.now(),
        chat: {
          workshop_only_message: {
            id: 'workshop_only_message',
            txt: 'Workshop-only dispatch message',
            senderName: 'Workshop Team',
            senderPublicKey: 'workshop-fixture-key',
            timestamp: Date.now()
          }
        }
      })
      core.saveDomainState('workshop', true)
    })

    await clickContextMenuItem(ownShop.page, 'switch-role')
    await ownShop.page.waitForFunction(() => window.HabitualCore.state.role === 'customer')
    await ownShop.page.click('[data-testid="btn-add-bike"]')
    await ownShop.page.fill('#bike-form-make', 'Brompton')
    await ownShop.page.fill('#bike-form-model', 'T Line')
    await ownShop.page.click('#btn-save-bike')
    const bikeId = await ownShop.page.evaluate(async (frameNumber) => {
      const core = window.HabitualCore
      const bike = core.state.bikes.find(
        (entry) => entry.make === 'Brompton' && entry.model === 'T Line'
      )
      if (!bike) return ''
      await core.saveBike({ ...bike, frameNumber })
      return bike.id
    }, BIKE_FRAME)
    assert.ok(bikeId, 'Rider should be able to save a personal bike')

    const ownShopMessage = 'Hi, I run this shop but I am messaging as a rider.'
    await ownShop.page.goto(`${server.baseUrl}/map?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownShop.page.waitForSelector(`[data-testid="map-active-shop-pin-${OWN_SHOP_ID}"]`, {
      timeout: 20000
    })
    await ownShop.page.fill('[data-testid="map-search-input"]', 'My Workshop Cycles')
    await ownShop.page.waitForFunction(
      () => document.querySelectorAll('[data-testid^="map-active-shop-pin-"]').length === 1,
      { timeout: 10000 }
    )
    await ownShop.page.click(`[data-testid="map-active-shop-pin-${OWN_SHOP_ID}"]`)
    await ownShop.page.waitForSelector(`[data-testid="map-chat-shop-${OWN_SHOP_ID}"]`, {
      timeout: 10000
    })
    await ownShop.page.click(`[data-testid="map-chat-shop-${OWN_SHOP_ID}"]`)
    await ownShop.page.waitForSelector('[data-testid="chat-page"]')
    await openActiveConversation(ownShop.page)
    await ownShop.page.fill('#chat-page-msg-input', ownShopMessage)
    await ownShop.page.click('#btn-send-chat-page')
    await ownShop.page.waitForFunction(
      (message) =>
        (document.querySelector('#chat-page-messages')?.textContent || '').includes(message),
      ownShopMessage
    )
    const ownShopInbox = await waitForSubcollectionDocs(
      `shop_bookings/${OWN_SHOP_ID}/requests`
    )
    const ownShopInboxRaw = JSON.stringify(ownShopInbox)
    assert.ok(
      ownShopInbox.some((doc) => doc.fields?.ciphertext?.stringValue?.startsWith('ENC:')),
      'Sending a rider chat to their own shop should create an encrypted shop inbox request'
    )
    assert.ok(
      !ownShopInboxRaw.includes(ownShopMessage),
      'The own-shop message must not be stored in plaintext in the shop inbox'
    )

    const riderChatText = await ownShop.page.textContent('[data-testid="chat-page"]')
    assert.ok(
      riderChatText.includes(ownShopMessage),
      'Rider chat should show the message sent to their shop'
    )
    assert.ok(
      !riderChatText.includes('Workshop-only dispatch message'),
      'Rider chat must not show workshop-only messages'
    )

    await ownShop.page.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownShop.page.waitForSelector('[data-testid="bikes-list-section"]')
    await ownShop.page.click(`[data-action="new-job-for-bike"][data-bike-id="${bikeId}"]`)
    await selectBookingShop(ownShop.page, OTHER_SHOP_ID)
    await ownShop.page.waitForFunction(() =>
      (document.querySelector('[data-testid="new-job-part-results"]')?.textContent || '').includes(
        'Neighbour Shop Tune-Up'
      )
    )
    await ownShop.page.click('[data-action="stage-new-job-part"]')
    await ownShop.page.fill('[data-testid="new-job-dropoff-time"]', '2026-12-31 10:00')
    await ownShop.page.fill('#new-job-notes', 'Please check the rear hub.')
    await ownShop.page.click('[data-testid="btn-save-new-job"]')

    await ownShop.page.waitForFunction(() =>
      window.HabitualCore.state.jobs.some(
        (job) =>
          job.booking?.deliveryStatus === 'sent' &&
          job.booking?.shopName === 'Neighbourhood Bike Repairs'
      )
    )
    const riderBooking = await ownShop.page.evaluate(() =>
      window.HabitualCore.state.jobs.find(
        (job) =>
          job.booking?.deliveryStatus === 'sent' &&
          job.booking?.shopName === 'Neighbourhood Bike Repairs'
      )
    )
    assert.equal(riderBooking.bike, bikeId, 'The booking should retain its rider bike association')

    await clickStatusNav(otherShop.page, 'PendingApproval')
    await otherShop.page.waitForFunction(
      () =>
        (document.querySelector('[data-testid="pending-approval-section"]')?.textContent || '').includes(
          'Brompton T Line'
        ),
      { timeout: 20000 }
    )
    const otherShopJobId = await otherShop.page.evaluate(() => {
      const job = window.HabitualCore.state.jobs.find(
        (entry) => entry.booking?.status === 'pending' && entry.name === 'Brompton T Line'
      )
      return job?.id || ''
    })
    assert.ok(otherShopJobId, "Other shop should receive the rider's bike booking")
    await otherShop.page.fill(`[data-testid="pending-confirm-time-${otherShopJobId}"]`, '2026-12-31 10:30')
    await otherShop.page.click(`[data-testid="btn-pending-accept-${otherShopJobId}"]`)
    await otherShop.page.waitForFunction(
      (jobId) => window.HabitualCore.state.jobs.find((job) => job.id === jobId)?.booking?.status === 'accepted',
      otherShopJobId
    )
    await otherShop.page.evaluate(async (jobId) => {
      await window.HabitualCore.signOffJob(jobId, {
        targetStatus: 'Collected',
        note: 'Neighbour shop service completed.'
      })
    }, otherShopJobId)

    await ownShop.page.waitForFunction(
      ({ bikeId, shopName }) => {
        const bike = window.HabitualCore.state.bikes.find((entry) => entry.id === bikeId)
        return (bike?.history || []).some((record) => record.shop === shopName && record.signedOff)
      },
      { bikeId, shopName: 'Neighbourhood Bike Repairs' },
      { timeout: 30000 }
    )

    await clickContextMenuItem(ownShop.page, 'switch-role')
    await ownShop.page.waitForFunction(() => window.HabitualCore.state.role === 'shop')
    await ownShop.page.goto(`${server.baseUrl}/chat?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownShop.page.waitForSelector('[data-testid="chat-page"]')
    await ownShop.page.waitForFunction(() =>
      (document.querySelector('[data-testid="chat-page"]')?.textContent || '').includes(
        'Workshop-only dispatch message'
      )
    )
    assert.equal(
      await ownShop.page.evaluate(() =>
        window.HabitualCore.state.directChats.some((chat) =>
          Object.values(chat.chat || {}).some((message) => message.txt === 'Workshop-only dispatch message')
        )
      ),
      true,
      'Workshop role should retain its workshop-only conversation'
    )

    await ownShop.page.evaluate(async (bikeId) => {
      const core = window.HabitualCore
      await core.saveBike({
        id: bikeId,
        make: 'Brompton',
        model: 'T Line',
        frameNumber: 'DUAL-ROLE-001'
      })
      await core.saveJob({
        id: 'job_owner_shop_brompton',
        name: 'Brompton T Line',
        bike: bikeId,
        theBike: { id: bikeId, make: 'Brompton', model: 'T Line' },
        customer: { name: 'Riley Rider' },
        status: 'Booked',
        shopId: 'shop_rider_owned_cycles',
        services: [{ title: 'Owner Shop Safety Check', type: 'service', num: 1, price: 40 }]
      })
      await core.signOffJob('job_owner_shop_brompton', {
        targetStatus: 'Collected',
        note: 'Owner shop service completed.'
      })
    }, bikeId)

    await clickContextMenuItem(ownShop.page, 'switch-role')
    await ownShop.page.waitForFunction(() => window.HabitualCore.state.role === 'customer')
    await ownShop.page.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await ownShop.page.waitForSelector('[data-testid="bikes-list-section"]')
    await ownShop.page.waitForFunction(
      ({ bikeId, shopNames }) => {
        const bike = window.HabitualCore.state.bikes.find((entry) => entry.id === bikeId)
        const signedShops = new Set(
          (bike?.history || []).filter((record) => record.signedOff).map((record) => record.shop)
        )
        return shopNames.every((name) => signedShops.has(name))
      },
      { bikeId, shopNames: ['My Workshop Cycles', 'Neighbourhood Bike Repairs'] },
      { timeout: 30000 }
    )

    const finalBikeHistory = await ownShop.page.evaluate((bikeId) => {
      const bike = window.HabitualCore.state.bikes.find((entry) => entry.id === bikeId)
      return (bike?.history || [])
        .filter((record) => record.signedOff)
        .map((record) => ({ shop: record.shop, title: record.title }))
    }, bikeId)
    assert.ok(finalBikeHistory.some((record) => record.shop === 'My Workshop Cycles'))
    assert.ok(finalBikeHistory.some((record) => record.shop === 'Neighbourhood Bike Repairs'))

    console.log(
      'PASS: e2e-rider-workshop-role-journey-emulator (rider-to-own-shop chat isolation + booking at another shop + signed work from both shops in rider bike history)'
    )
  } finally {
    for (const context of contexts) await context.close()
    await browser?.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-rider-workshop-role-journey-emulator:', err)
  process.exit(1)
})
