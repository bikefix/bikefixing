import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import assert from 'node:assert/strict'

const require = createRequire(import.meta.url)
let playwright
try {
  playwright = require('playwright')
} catch {
  playwright = require('/home/marcus/habitual/node_modules/playwright')
}

const { chromium } = playwright
const PREVIEW_PORT = 4173
const BASE_URL = `http://127.0.0.1:${PREVIEW_PORT}`

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) return
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  throw new Error(`Timed out waiting for server at ${url}`)
}

async function run() {
  const previewProc = spawn(
    './node_modules/.bin/vite',
    ['preview', '--port', String(PREVIEW_PORT), '--host', '127.0.0.1', '--strictPort'],
    { stdio: 'ignore' }
  )

  let browser
  try {
    await waitForServer(`${BASE_URL}/jobs`)
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. CUSTOMER BROWSER CONTEXT: Add Bike + History of Services + Share
    // ------------------------------------------------------------------
    const customerContext = await browser.newContext()
    const customerPage = await customerContext.newPage()

    await customerPage.addInitScript(() => {
      window.__USE_FIRESTORE_EMULATOR__ = true
      localStorage.setItem('bikefix_use_firestore_emulator', 'true')
    })

    await customerPage.goto(`${BASE_URL}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await customerPage.waitForSelector('#onboarding-display-name')

    // Choose Customer role on first visit
    await customerPage.fill('#onboarding-display-name', 'Alice Customer')
    await customerPage.click('#btn-choose-customer')
    await customerPage.waitForSelector('[data-testid="active-role-badge"]')
    const custBadge = await customerPage.textContent('[data-testid="active-role-badge"]')
    assert.ok(custBadge.includes('Customer (Alice Customer)'))

    // Add a reusable bike
    await customerPage.click('[data-testid="btn-add-bike"]')
    await customerPage.fill('#bike-form-make', 'Brompton')
    await customerPage.fill('#bike-form-model', 'C Line Explore')
    await customerPage.fill('#bike-form-notes', '6-speed, Schwalbe Marathon tyres')
    await customerPage.click('[data-testid="btn-save-bike"]')

    await customerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="bikes-list-section"]')
      return el && el.textContent.includes('Brompton C Line Explore')
    })

    // Expand Bike History and add 2 past services
    await customerPage.click('[data-action="toggle-bike-history"]')
    await customerPage.fill('[id^="bh-title-"]', 'Replaced chain & rear sprocket')
    await customerPage.fill('[id^="bh-notes-"]', 'Soho Cycles - 1200 miles')
    await customerPage.click('[data-action="add-bike-history"]')

    await customerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="bikes-list-section"]')
      return el && el.textContent.includes('Replaced chain & rear sprocket')
    })

    await customerPage.fill('[id^="bh-title-"]', 'Rear brake cable & pads')
    await customerPage.fill('[id^="bh-notes-"]', 'Camden Workshop')
    await customerPage.click('[data-action="add-bike-history"]')

    await customerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="bikes-list-section"]')
      return el && el.textContent.includes('Rear brake cable & pads')
    })

    // Book a new repair job for this bike
    await customerPage.click('[data-action="new-job-for-bike"]')
    await customerPage.fill('#new-service-title', 'Hub gear cable adjustment')
    await customerPage.fill('#new-job-notes', '3-speed hub slipping in 2nd gear')
    await customerPage.click('[data-testid="btn-save-new-job"]')

    await customerPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="jobs-list"]')
      return (
        el &&
        el.textContent.includes('Brompton C Line Explore') &&
        el.textContent.includes('Hub gear cable adjustment')
      )
    })

    // Share the job (with linked bike & service history) via local Firestore Emulator
    await customerPage.click('[data-action="share-job"]')
    await customerPage.waitForSelector('[data-testid="share-job-modal"]')
    const editorShareUrl = await customerPage.inputValue('#share-editor-url')
    assert.ok(editorShareUrl.includes('#share?col='), 'Expected #share?col= link')
    assert.ok(editorShareUrl.includes('pwd='), 'Expected encryption key in share link')

    // Extract docId to confirm it was written to the local Firestore Emulator
    const hashParams = new URLSearchParams(editorShareUrl.split('?')[1])
    const docId = hashParams.get('col')
    assert.ok(docId, 'Expected docId in share URL')

    // Wait for async upload to local Firestore Emulator REST API
    let emulatorDocExists = false
    for (let i = 0; i < 30; i++) {
      const res = await fetch(
        `http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/shared_jobs/${docId}`
      )
      if (res.ok) {
        const json = await res.json()
        if (json?.fields?.ciphertext?.stringValue?.startsWith('ENC:')) {
          emulatorDocExists = true
          break
        }
      }
      await new Promise((r) => setTimeout(r, 200))
    }
    assert.ok(
      emulatorDocExists,
      `Expected encrypted ENC: document /share/${docId} to exist in local Firestore Emulator`
    )

    // ------------------------------------------------------------------
    // 2. BIKE SHOP OWNER BROWSER CONTEXT: Separate Device / Keypair
    // ------------------------------------------------------------------
    const shopContext = await browser.newContext()
    const shopPage = await shopContext.newPage()

    await shopPage.addInitScript(() => {
      window.__USE_FIRESTORE_EMULATOR__ = true
      localStorage.setItem('bikefix_use_firestore_emulator', 'true')
    })

    await shopPage.goto(`${BASE_URL}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')

    // Choose Bike Shop Owner role on the second device
    await shopPage.fill('#onboarding-display-name', 'Camden Bikefix')
    await shopPage.click('#btn-choose-shop')
    await shopPage.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await shopPage.waitForSelector('[data-testid="active-role-badge"]')
    const shopBadge = await shopPage.textContent('[data-testid="active-role-badge"]')
    assert.ok(shopBadge.includes('Bike Shop Owner (Camden Bikefix)'))

    // Import the Customer's shared link from the local Firestore Emulator
    await shopPage.click('#btn-toggle-import')
    await shopPage.fill('#import-share-link', editorShareUrl)
    await shopPage.click('#btn-confirm-import')

    await shopPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="status-banner"]')
      return el && el.textContent.includes('Verified and imported shared job')
    })

    // Verify the Bike Shop Owner sees the job and the Customer's reusable bike
    const shopJobsText = await shopPage.textContent('[data-testid="jobs-list"]')
    assert.ok(shopJobsText.includes('Brompton C Line Explore'))
    assert.ok(shopJobsText.includes('Hub gear cable adjustment'))

    // Expand Bike History on the Bike Shop Owner's device and verify both past services arrived
    await shopPage.click('[data-action="toggle-bike-history"]')
    await shopPage.waitForFunction(() => {
      const el = document.querySelector('[data-testid="bikes-list-section"]')
      return (
        el &&
        el.textContent.includes('Replaced chain & rear sprocket') &&
        el.textContent.includes('Rear brake cable & pads')
      )
    })

    console.log(
      'PASS: Customer added a bike with service history and shared it with a Bike Shop Owner via local Firestore Emulator!'
    )
    await customerContext.close()
    await shopContext.close()
  } finally {
    if (browser) await browser.close()
    try {
      previewProc.kill('SIGKILL')
    } catch {
      // ignore
    }
  }
}

run().catch((err) => {
  console.error('E2E Emulator Test Failed:', err)
  process.exit(1)
})
