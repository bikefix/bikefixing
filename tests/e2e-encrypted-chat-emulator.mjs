/**
 * Adapted from ~/habitual/tests/test-3device-encrypted-chat-emulator-playwright.js for Bikefix.
 *
 * Verifies against the real local Firestore Emulator:
 * 1. Device A (Bike Shop Owner) creates a job, shares it, opens /job/:id, chats about the job,
 *    and adds part & labour prices during the conversation.
 * 2. Server-side encryption audit: queries the real local Firestore Emulator REST API for both
 *    /share/{docId} and /share/{docId}/chat and verifies everything is encrypted (ENC: / ciphertext)
 *    with zero plaintext leakage of job details, chat messages, or prices.
 * 3. Device B (Customer) imports the shared job, opens /job/:id, sees the Bike Shop Owner's
 *    decrypted chat messages AND updated parts/labour/overall prices, and replies in chat.
 * 4. Re-verifies the Customer's reply is also encrypted on the Firestore Emulator server.
 * 5. Device C (Uninvited attacker with wrong encryption key) attempts to import the same docId
 *    and is rejected by AES-GCM decryption.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc,
  pauseIfWatching,
  watchBeat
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

async function run() {
  const server = await startPreviewServer(4176)
  let browser
  try {
    browser = await chromium.launch({ headless: true })

    // 1. Device A (Bike Shop Owner) creates and shares a job
    const { context: ctxA, page: pageA } = await createEmulatorPage(browser)
    await onboardRole(pageA, server.baseUrl, 'shop', 'Soho Cycles')

    await pageA.click('#btn-toggle-create')
    await pageA.fill('#new-bike-make', 'Cannondale')
    await pageA.fill('#new-bike-model', 'Topstone')
    await pageA.fill('#new-customer-name', 'Jamie')
    await pageA.fill('#new-service-title', 'Hydraulic Bleed')
    await pageA.fill('#new-service-price', '45')
    await pageA.click('[data-testid="btn-save-new-job"]')

    await pageA.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Cannondale Topstone')
    )

    await pageA.click('[data-action="share-job"]')
    await pageA.waitForSelector('[data-testid="share-job-modal"]')
    const editorUrl = await pageA.inputValue('#share-editor-url')
    const hashParams = new URLSearchParams(editorUrl.split('?')[1])
    const docId = hashParams.get('col')
    assert.ok(docId, 'Expected docId in editor share URL')

    const initialServerDoc = await waitForEmulatorDoc(
      'shared_jobs',
      docId,
      (json) => json?.fields?.ciphertext?.stringValue?.startsWith('ENC:')
    )
    const initialCipher = initialServerDoc.fields.ciphertext.stringValue
    await pageA.click('#btn-close-share-modal')

    // Open Job detail page on Device A: chat + add part & labour prices
    await pageA.click('a[href^="/job/"]')
    await pageA.waitForSelector('#chat-msg-input')

    // Shop person sends initial message
    await watchBeat('Device A (Bike Shop): Sending initial encrypted chat message...')
    await pageA.fill('#chat-msg-input', 'Hi Jamie, inspecting your brakes now.')
    await pageA.click('#btn-send-chat')
    await pageA.waitForFunction(() =>
      document.querySelector('#job-chat-messages')?.textContent.includes('inspecting your brakes now.')
    )
    await watchBeat('Device A (Bike Shop): Adding Shimano Ceramic Pads + Rear Caliper Alignment...')

    // Shop person adds a custom part with item price + fitting labour
    await pageA.fill('#add-part-title', 'Shimano Ceramic Pads')
    await pageA.fill('#add-part-item-price', '24.50')
    await pageA.fill('#add-part-labour-price', '15')
    await pageA.click('[data-testid="btn-add-custom-part"]')

    // Shop person adds additional workshop labour
    await pageA.fill('#add-labour-title', 'Rear Caliper Alignment')
    await pageA.fill('#add-labour-hours', '1')
    await pageA.fill('#add-labour-rate', '20')
    await pageA.click('[data-testid="btn-add-labour"]')

    // Verify updated totals on Device A (45 + 24.50 + 15 + 20 = 104.50)
    await pageA.waitForFunction(() => {
      const total = document.querySelector('[data-testid="job-overall-total"]')?.textContent || ''
      return total.includes('104.50')
    })

    // Shop person posts a message about the added prices in the conversation
    await pageA.fill(
      '#chat-msg-input',
      'Added Shimano Ceramic Pads (24.50) and caliper labour (35) - new total 104.50.'
    )
    await pageA.click('#btn-send-chat')
    await pageA.waitForFunction(() =>
      document.querySelector('#job-chat-messages')?.textContent.includes('new total 104.50.')
    )
    await watchBeat('Device A (Bike Shop): Updated total £104.50 posted in encrypted chat.')

    // Wait for updated encrypted job document on Firestore Emulator
    const updatedServerDoc = await waitForEmulatorDoc(
      'shared_jobs',
      docId,
      (json) =>
        json?.fields?.ciphertext?.stringValue?.startsWith('ENC:') &&
        json.fields.ciphertext.stringValue !== initialCipher
    )

    // 2. Server-side encryption audit on /share/{docId} and /habit_chats/{docId}/messages
    const rawShareDoc = JSON.stringify(updatedServerDoc)
    const forbiddenPlaintext = [
      'Cannondale',
      'Topstone',
      'Jamie',
      'Hydraulic Bleed',
      'Shimano Ceramic Pads',
      'Rear Caliper Alignment',
      '24.50',
      '104.50',
      'inspecting your brakes now'
    ]
    for (const secret of forbiddenPlaintext) {
      assert.ok(
        !rawShareDoc.includes(secret),
        `Firestore /share/${docId} leaked plaintext "${secret}"!`
      )
    }

    // Check /habit_chats/{docId}/messages subcollection on the real local Firestore Emulator
    await new Promise((r) => setTimeout(r, 500))
    const chatDocs = await fetchSubcollection(`job_chats/${docId}/messages`)
    assert.ok(chatDocs.length >= 2, `Expected at least 2 encrypted chat docs in /habit_chats/${docId}/messages`)
    const rawChatDocs = JSON.stringify(chatDocs)
    assert.ok(
      rawChatDocs.includes('ENC:') || rawChatDocs.includes('ciphertext'),
      'Expected encrypted ciphertext in /habit_chats/{docId}/messages'
    )
    for (const secret of forbiddenPlaintext) {
      assert.ok(
        !rawChatDocs.includes(secret),
        `Firestore /habit_chats/${docId}/messages leaked plaintext "${secret}"!`
      )
    }

    // 3. Device B (Customer) imports the shared job, sees prices & chat, and replies
    await watchBeat('Device B (Customer Jamie): Opening second window and importing shared job link...')
    const { context: ctxB, page: pageB } = await createEmulatorPage(browser)
    await onboardRole(pageB, server.baseUrl, 'customer', 'Jamie')

    await pageB.click('#btn-toggle-import')
    await pageB.fill('#import-share-link', editorUrl)
    await pageB.click('#btn-confirm-import')

    await pageB.waitForFunction(() =>
      document.querySelector('[data-testid="jobs-list"]')?.textContent.includes('Cannondale Topstone')
    )

    await pageB.click('a[href^="/job/"]')
    await pageB.waitForSelector('#chat-msg-input')

    // Customer sees both the shop's added prices AND the shop's chat messages
    await pageB.waitForFunction(() => {
      const body = document.body.textContent || ''
      const chat = document.querySelector('#job-chat-messages')?.textContent || ''
      const total = document.querySelector('[data-testid="job-overall-total"]')?.textContent || ''
      return (
        body.includes('Shimano Ceramic Pads') &&
        body.includes('Rear Caliper Alignment') &&
        total.includes('104.50') &&
        chat.includes('inspecting your brakes now.') &&
        chat.includes('new total 104.50.')
      )
    })

    // Customer replies in the conversation
    await watchBeat('Device B (Customer Jamie): Decrypted shop prices & chat — sending reply...')
    await pageB.fill('#chat-msg-input', 'Approved! 104.50 is fine, I will collect at 5pm.')
    await pageB.click('#btn-send-chat')

    await pageB.waitForFunction(() =>
      document.querySelector('#job-chat-messages')?.textContent.includes('I will collect at 5pm.')
    )

    // Bike Shop Owner (Device A) also receives Customer's encrypted reply live in their chat window
    await pageA.waitForFunction(() =>
      document.querySelector('#job-chat-messages')?.textContent.includes('I will collect at 5pm.')
    )
    await watchBeat('Device A (Bike Shop) received Customer Jamie\'s encrypted reply live!')

    // Verify Customer's reply is also encrypted on the Firestore Emulator server
    await new Promise((r) => setTimeout(r, 500))
    const finalServerDoc = await waitForEmulatorDoc('shared_jobs', docId)
    const finalChatDocs = await fetchSubcollection(`job_chats/${docId}/messages`)
    assert.ok(finalChatDocs.length >= 3, 'Expected Customer reply to be stored encrypted in /habit_chats')
    const combinedServerRaw = JSON.stringify(finalServerDoc) + JSON.stringify(finalChatDocs)
    assert.ok(
      !combinedServerRaw.includes('I will collect at 5pm') &&
        !combinedServerRaw.includes('Approved!'),
      'Customer chat reply must never appear in plaintext on the server!'
    )

    // 4. Device C (Uninvited third device with wrong password) tries to import docId -> rejected
    await watchBeat('Device C (Uninvited Mallory): Attempting import with wrong password...')
    const { context: ctxC, page: pageC } = await createEmulatorPage(browser)
    await onboardRole(pageC, server.baseUrl, 'customer', 'Mallory')

    await pageC.click('#btn-toggle-import')
    await pageC.fill('#import-share-link', `${docId}:WRONGKEY12345678`)
    await pageC.click('#btn-confirm-import')

    await pageC.waitForFunction(() => {
      const banner = document.querySelector('[data-testid="status-banner"]')?.textContent || ''
      return (
        banner.toLowerCase().includes('fail') ||
        banner.toLowerCase().includes('error') ||
        banner.toLowerCase().includes('invalid')
      )
    })

    const jobsTextC = await pageC.textContent('[data-testid="jobs-list"]')
    assert.ok(
      !jobsTextC.includes('Cannondale Topstone'),
      'Uninvited device with wrong key must not decrypt or display the job'
    )

    console.log(
      'PASS: e2e-encrypted-chat-emulator (shared job chat + shop price updates + server-side E2EE audit + wrong-key rejection)'
    )
    await pauseIfWatching()
    await ctxA.close()
    await ctxB.close()
    await ctxC.close()
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-encrypted-chat-emulator:', err)
  process.exit(1)
})
