/**
 * E2E Test (Playwright + Local Firestore & Cloud Functions Emulator):
 * Verifies that a cyclist can discover a bike shop listed on the public map, click Chat
 * directly on the map, deliver an ECDH-sealed + ECDSA-signed direct-chat request to the
 * shop's encrypted inbox, and hold a live two-way E2EE chat without creating a fake job.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc,
  watchBeat,
  waitForActiveRole,
  clickContextMenuItem
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()
const EMULATOR_BASE =
  'http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents'

async function fetchSubcollection(path) {
  const res = await fetch(`${EMULATOR_BASE}/${path}`)
  if (!res.ok) return []
  const json = await res.json()
  return Array.isArray(json.documents) ? json.documents : []
}

async function openActiveConversation(page) {
  const activeConversation = page.locator('[data-testid="chat-conv-item"].is-active')
  await activeConversation.waitFor({ state: 'visible', timeout: 10000 })
  assert.equal(
    await page.locator('[data-testid="chat-conv-item"][open]').count(),
    0,
    'Chat conversations should start closed'
  )
  await activeConversation.locator('.chat-conv-head').click()
  await page.waitForSelector('#chat-page-msg-input', { state: 'visible', timeout: 10000 })
}

async function run() {
  const server = await startPreviewServer()
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // 1. Bike Shop lists itself on the public map (geohash + opening hours + Customer Menu item)
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Islington Spokes')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="shop-owner-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Islington Spokes')
    await shopPage.fill('#onboarding-owner-name', 'Alex')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0321')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Sat 09:00-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.fill('#cat-part-title', 'Puncture Repair')
    await shopPage.fill('#cat-part-category', 'Tyres')
    await shopPage.fill('#cat-part-labour-price', '18')
    await shopPage.check('[data-testid="cat-part-customer-selectable"]')
    await shopPage.click('[data-testid="btn-save-catalogue-part"]')
    await shopPage.waitForFunction(() =>
      document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent.includes('Puncture Repair')
    )
    await shopPage.click('#btn-close-parts-catalogue')
    await shopPage.click('[data-testid="btn-banner-publish-public"]')

    await waitForEmulatorDoc(
      'shop_public',
      'shop_islington_spokes',
      (json) =>
        Boolean(json?.fields?.signature?.stringValue) &&
        Boolean(json?.fields?.bookingEncryptionPublicKey?.stringValue)
    )
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await watchBeat(shopPage)

    // 2. Customer opens Home map and starts an encrypted chat directly from the map pin
    const { context: custCtx, page: custPage } = await createEmulatorPage(browser)
    await onboardRole(custPage, server.baseUrl, 'customer', 'Jamie Cyclist')
    await custPage.goto(`${server.baseUrl}/map?emulator=1`, { waitUntil: 'domcontentloaded' })
    await custPage.waitForSelector('[data-testid="map-active-shop-pin-shop_islington_spokes"]', {
      timeout: 15000
    })

    await custPage.click('[data-testid="map-active-shop-pin-shop_islington_spokes"]')
    await custPage.waitForSelector('[data-testid="map-chat-shop-shop_islington_spokes"]', {
      timeout: 10000
    })
    await custPage.click('[data-testid="map-chat-shop-shop_islington_spokes"]')
    await custPage.waitForSelector('[data-testid="chat-page"]', { timeout: 15000 })
    await openActiveConversation(custPage)

    // Customer sends encrypted question to the bike shop
    const custMsg = 'Hi! Do you have 700x28c tyres in stock today?'
    await custPage.fill('#chat-page-msg-input', custMsg)
    await custPage.click('#btn-send-chat-page')
    await custPage.waitForFunction(
      (txt) => (document.querySelector('#chat-page-messages')?.textContent || '').includes(txt),
      custMsg,
      { timeout: 10000 }
    )

    // 3. Shop automatically receives the sealed direct chat (without creating a job) & replies
    await shopPage.waitForSelector('[data-testid="nav-chat-icon"]', {
      state: 'visible',
      timeout: 15000
    })
    const jobRowsCount = await shopPage.locator('.job-card').count()
    assert.equal(jobRowsCount, 0, 'Map chat must NOT create a fake repair job on /jobs')

    await shopPage.click('[data-testid="nav-chat-icon"]')
    await shopPage.waitForSelector('[data-testid="chat-page"]', { timeout: 10000 })
    await openActiveConversation(shopPage)
    await shopPage.waitForFunction(
      (txt) => (document.querySelector('#chat-page-messages')?.textContent || '').includes(txt),
      custMsg,
      { timeout: 15000 }
    )

    const shopReply = 'Yes! GP5000 700x28c in stock — pop by any time before 6pm.'
    await shopPage.fill('#chat-page-msg-input', shopReply)
    await shopPage.click('#btn-send-chat-page')
    await shopPage.waitForFunction(
      (txt) => (document.querySelector('#chat-page-messages')?.textContent || '').includes(txt),
      shopReply,
      { timeout: 10000 }
    )

    // Customer receives shop's E2EE reply live
    await custPage.waitForFunction(
      (txt) => (document.querySelector('#chat-page-messages')?.textContent || '').includes(txt),
      shopReply,
      { timeout: 15000 }
    )

    // Verify ciphertext zero-knowledge property in Firestore emulator
    const inboxReqs = await fetchSubcollection('shop_bookings/shop_islington_spokes/requests')
    assert.ok(inboxReqs.length >= 1, 'Expected sealed direct chat request in shop_bookings')
    const inboxCipher = inboxReqs[0].fields?.ciphertext?.stringValue || ''
    assert.ok(inboxCipher.startsWith('ENC:'), 'Inbox payload must be ECDH ciphertext')
    assert.ok(!inboxCipher.includes('Jamie Cyclist'), 'No plaintext leakage in shop_bookings')

    console.log(
      'PASS: e2e-map-shop-chat-emulator (Customer clicked Chat on map -> ECDH sealed inbox -> live two-way E2EE chat!)'
    )
    await shopCtx.close()
    await custCtx.close()
  } finally {
    if (browser) await browser.close()
    await server.stop()
  }
}

run().catch((err) => {
  console.error('FAIL: e2e-map-shop-chat-emulator:', err)
  process.exit(1)
})
