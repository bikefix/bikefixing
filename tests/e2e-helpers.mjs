import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import net from 'node:net'
import jsQR from 'jsqr'

const require = createRequire(import.meta.url)

function parseTruthyEnv(val) {
  return ['1', 'true', 'yes', 'on'].includes(String(val || '').trim().toLowerCase())
}

export function getWatchConfig() {
  const watch = parseTruthyEnv(process.env.PW_WATCH)
  const headed = watch || parseTruthyEnv(process.env.PW_HEADED) || parseTruthyEnv(process.env.HEADED)
  const rawSlowMo = process.env.PW_SLOWMO
  const slowMo =
    rawSlowMo !== undefined && rawSlowMo !== ''
      ? Math.max(0, Number(rawSlowMo) || 0)
      : watch
        ? 600
        : 0
  const rawPause = process.env.PW_END_PAUSE
  const endPauseMs =
    rawPause !== undefined && rawPause !== ''
      ? Math.max(0, Number(rawPause) || 0)
      : watch
        ? 3000
        : 0
  return { headed, watch, slowMo, endPauseMs }
}

export async function watchBeat(label = '', customMs) {
  const { watch, slowMo } = getWatchConfig()
  if (!watch) return
  if (label) {
    console.log(`[e2e-watch] ${label}`)
  }
  const delay = typeof customMs === 'number' ? customMs : Math.min(1400, Math.max(400, slowMo * 1.5))
  if (delay > 0) {
    await new Promise((r) => setTimeout(r, delay))
  }
}

let didEndPause = false

export async function pauseIfWatching(customMs) {
  const { headed, endPauseMs } = getWatchConfig()
  if (!headed) return
  const ms = typeof customMs === 'number' ? customMs : endPauseMs
  if (ms > 0 && !didEndPause) {
    didEndPause = true
    console.log(`[e2e-watch] Pausing ${(ms / 1000).toFixed(1)}s so you can inspect the browsers...`)
    await new Promise((r) => setTimeout(r, ms))
  }
}

let nextWindowSlot = 0
let windowLayout = {
  cols: 3,
  width: 620,
  height: 860,
  rowStep: 60,
  viewportWidth: 600,
  viewportHeight: 760
}

export function setWatchWindowLayout(opts = {}) {
  windowLayout = {
    ...windowLayout,
    ...opts
  }
  nextWindowSlot = 0
}

async function positionHeadedWindow(context, page, slot) {
  try {
    if (typeof context.newCDPSession !== 'function') return
    const cdp = await context.newCDPSession(page)
    const { windowId } = await cdp.send('Browser.getWindowForTarget')
    const width = windowLayout.width || 620
    const height = windowLayout.height || 860
    const cols = Math.max(1, windowLayout.cols || 3)
    const rowStep = windowLayout.rowStep || 60
    const col = slot % cols
    const row = Math.floor(slot / cols)
    await cdp.send('Browser.setWindowBounds', {
      windowId,
      bounds: {
        left: 16 + col * (width + 12),
        top: 24 + row * rowStep,
        width,
        height
      }
    })
    await cdp.detach().catch(() => {})
  } catch {
    // Non-Chromium engines or window managers without CDP bounds support simply ignore tiling
  }
}

function wrapBrowserForWatch(browser, browserName, cfg) {
  const origNewContext = browser.newContext.bind(browser)
  const origClose = browser.close.bind(browser)

  browser.newContext = async (contextOpts = {}) => {
    const mergedCtxOpts =
      cfg.headed && !contextOpts.viewport
        ? {
            ...contextOpts,
            viewport: {
              width: windowLayout.viewportWidth || 600,
              height: windowLayout.viewportHeight || 760
            }
          }
        : contextOpts
    const context = await origNewContext(mergedCtxOpts)
    const origNewPage = context.newPage.bind(context)
    context.newPage = async (...args) => {
      const page = await origNewPage(...args)
      if (cfg.slowMo > 0) {
        page.setDefaultTimeout(Math.max(15000, cfg.slowMo * 60))
      }
      if (cfg.headed && browserName === 'chromium') {
        const slot = nextWindowSlot++
        await positionHeadedWindow(context, page, slot)
      }
      return page
    }
    return context
  }

  browser.close = async (...args) => {
    await pauseIfWatching()
    return origClose(...args)
  }

  return browser
}

function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

export async function clearEmulatorData() {
  try {
    await fetch(
      'http://127.0.0.1:8080/emulator/v1/projects/bikefix-248611/databases/(default)/documents',
      { method: 'DELETE' }
    )
  } catch {
    // ignore if emulator not running
  }
}

export function loadPlaywright() {
  let pw
  try {
    pw = require('playwright')
  } catch {
    pw = require('/home/marcus/habitual/node_modules/playwright')
  }

  const cfg = getWatchConfig()
  if (!cfg.headed && cfg.slowMo === 0) {
    return pw
  }

  const wrapBrowserType = (browserType, name) => {
    if (!browserType || typeof browserType.launch !== 'function') return browserType
    return new Proxy(browserType, {
      get(target, prop, receiver) {
        if (prop === 'launch') {
          return async (options = {}) => {
            const existingArgs = Array.isArray(options.args) ? options.args : []
            const headedArgs =
              cfg.headed && name === 'chromium' && !existingArgs.includes('--autoplay-policy=no-user-gesture-required')
                ? [...existingArgs, '--autoplay-policy=no-user-gesture-required']
                : existingArgs
            const launchOpts = {
              ...options,
              ...(headedArgs.length > 0 ? { args: headedArgs } : {}),
              ...(cfg.headed ? { headless: false } : {}),
              ...(cfg.slowMo > 0 && options.slowMo === undefined ? { slowMo: cfg.slowMo } : {})
            }
            const browser = await target.launch(launchOpts)
            return wrapBrowserForWatch(browser, name, cfg)
          }
        }
        const val = Reflect.get(target, prop, receiver)
        return typeof val === 'function' ? val.bind(target) : val
      }
    })
  }

  return {
    ...pw,
    chromium: wrapBrowserType(pw.chromium, 'chromium'),
    firefox: wrapBrowserType(pw.firefox, 'firefox'),
    webkit: wrapBrowserType(pw.webkit, 'webkit')
  }
}

export async function waitForServer(url, timeoutMs = 15000) {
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

export async function startPreviewServer() {
  const port = await findFreePort()
  const baseUrl = `http://127.0.0.1:${port}`
  const proc = spawn(
    process.execPath,
    ['./node_modules/vite/bin/vite.js', 'preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort'],
    { stdio: 'ignore' }
  )
  await waitForServer(`${baseUrl}/jobs`)
  return {
    baseUrl,
    port,
    stop: () => {
      try {
        proc.kill('SIGKILL')
      } catch {
        // ignore
      }
    }
  }
}

export async function createEmulatorPage(browser, options = {}) {
  const { slowMo } = getWatchConfig()
  const contextOptions = {}
  if (options && options.viewport) {
    contextOptions.viewport = options.viewport
  }
  const context = await browser.newContext(contextOptions)
  const page = await context.newPage()
  page.setDefaultTimeout(Math.max(15000, slowMo * 60))
  await page.addInitScript(() => {
    window.__USE_FIRESTORE_EMULATOR__ = true
    localStorage.setItem('bikefix_use_firestore_emulator', 'true')
  })
  return { context, page }
}

export async function waitForRoleOnboarding(page, timeout = 15000) {
  try {
    await page.waitForSelector('#onboarding-display-name', { timeout })
  } catch {
    // A slow/cold first load can miss the default timeout even though the app
    // is fine. Reload once and give the bundle a second chance before failing.
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#onboarding-display-name', { timeout: timeout * 2 })
  }
}

export async function waitForActiveRole(page, expectedText = '', timeout = 15000) {
  await page.waitForFunction(
    (expected) => {
      const ctxNav = document.querySelector('[data-testid="context-navigation"]')
      const roleEl = document.querySelector('[data-testid="nav-menu-role"]')
      if (!ctxNav || ctxNav.hasAttribute('hidden') || !roleEl) return false
      if (expected) {
        return (roleEl.textContent || '').includes(expected)
      }
      return Boolean((roleEl.textContent || '').trim())
    },
    expectedText,
    { timeout }
  )
}

export async function getActiveRoleText(page) {
  return page.evaluate(
    () => (document.querySelector('[data-testid="nav-menu-role"]')?.textContent || '').trim()
  )
}

export async function clickContextMenuItem(page, itemId) {
  const menuSel = '[data-testid="nav-more-menu"]'
  const itemSel = `[data-testid="nav-menu-${itemId}"]`
  await page.waitForSelector('[data-testid="nav-more-icon"]', { state: 'visible' })
  if (!(await page.isVisible(menuSel))) {
    await page.click('[data-testid="nav-more-icon"]')
    await page.waitForSelector(itemSel, { state: 'visible' })
  }
  await page.click(itemSel)
}

// Everything after the parts picker on the job page (sign-off, bike history,
// logs, sharing/QR, booking) lives in the collapsed "More" accordion.
export async function openJobMore(page) {
  const detailsSel = '[data-testid="job-more-details"]'
  const summarySel = '[data-testid="job-more-summary"]'
  await page.waitForSelector(summarySel, { state: 'visible' })
  for (let attempt = 0; attempt < 3; attempt++) {
    const isOpen = await page.evaluate(
      (sel) => document.querySelector(sel)?.open === true,
      detailsSel
    )
    if (isOpen) return
    await page.click(summarySel)
    const stayedOpen = await page
      .waitForFunction(
        (sel) => document.querySelector(sel)?.open === true,
        detailsSel,
        { timeout: 1500 }
      )
      .then(() => true)
      .catch(() => false)
    if (stayedOpen) return
  }
  await page.waitForFunction(
    (sel) => document.querySelector(sel)?.open === true,
    detailsSel,
    { timeout: 5000 }
  )
}

// Secondary/advanced sync sections (public map listing, LAN sync, cached shops,
// connected devices/recovery, storage status, JSON backup, clear workshop) live
// in the collapsed "More" accordion on /sync.
export async function openSyncMore(page) {
  const detailsSel = '[data-testid="sync-more-details"]'
  const summarySel = '[data-testid="sync-more-summary"]'
  await page.waitForSelector(summarySel, { state: 'visible' })
  for (let attempt = 0; attempt < 3; attempt++) {
    const isOpen = await page.evaluate(
      (sel) => document.querySelector(sel)?.open === true,
      detailsSel
    )
    if (isOpen) return
    await page.click(summarySel)
    const stayedOpen = await page
      .waitForFunction(
        (sel) => document.querySelector(sel)?.open === true,
        detailsSel,
        { timeout: 1500 }
      )
      .then(() => true)
      .catch(() => false)
    if (stayedOpen) return
  }
  await page.waitForFunction(
    (sel) => document.querySelector(sel)?.open === true,
    detailsSel,
    { timeout: 5000 }
  )
}

export async function clickStatusNav(page, status) {
  const slug = String(status || '')
    .replace(/([a-z])([A-Z])/g, '$1-$2')
    .toLowerCase()
  const sel = `[data-testid="nav-status-${slug}"]`
  await page.waitForSelector(sel, { state: 'visible' })
  await page.click(sel)
}

export async function onboardRole(page, baseUrl, role, displayName) {
  await page.goto(`${baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
  await waitForRoleOnboarding(page)
  await page.fill('#onboarding-display-name', displayName)
  const isRider = role === 'customer' || role === 'rider'
  await page.click(isRider ? '#btn-choose-customer' : '#btn-choose-shop')
  if (!isRider) {
    if (role === 'mechanic' || role === 'receptionist') {
      await page.waitForSelector('[data-testid="btn-join-existing-shop"]')
      await page.click('[data-testid="btn-join-existing-shop"]')
    } else {
      await page.waitForSelector('[data-testid="btn-complete-shop-setup"]')
      await page.click('[data-testid="btn-complete-shop-setup"]')
    }
  }
  await waitForActiveRole(page)
}

export async function selectBookingShop(page, shopId) {
  await page.waitForSelector('[data-testid="new-job-shop-selector"]', { timeout: 30000 })
  const btnSel = `[data-testid="btn-select-shop-${shopId}"]`
  await page.waitForSelector(btnSel, { timeout: 30000 })
  await page.click(btnSel)
  await page.waitForSelector('#new-job-shop-context', { timeout: 30000 })
}

export async function waitForBookingDelivery(
  page,
  { status = 'sent', shopNameIncludes = '', timeout = 15000 } = {}
) {
  await page.waitForFunction(
    ({ expectedStatus, expectedShop }) => {
      const jobs = window.HabitualCore?.state?.jobs || []
      return jobs.some((j) => {
        if (!j?.booking || j.booking.deliveryStatus !== expectedStatus) return false
        if (!expectedShop) return true
        const name = j.booking.shopName || j.shopName || ''
        return name.includes(expectedShop)
      })
    },
    { expectedStatus: status, expectedShop: shopNameIncludes },
    { timeout }
  )
}

export async function waitForEmulatorDoc(collection, docId, predicate, timeoutMs = 10000) {
  const url = `http://127.0.0.1:8080/v1/projects/bikefix-248611/databases/(default)/documents/${collection}/${docId}`
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url)
      if (res.ok) {
        const json = await res.json()
        if (!predicate || predicate(json)) {
          return json
        }
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`Timed out waiting for emulator doc /${collection}/${docId}`)
}

/**
 * Shared E2E helper: opens a shop page, completes Bike Shop Owner onboarding,
 * adds a Customer Menu service (and optional home page), and publishes to `shop_public`.
 */
export async function setupAndPublishShop(
  page,
  baseUrl,
  {
    shopId,
    shopName,
    owner = 'Alex',
    phone = '+44 20 7946 0001',
    hours = 'Mon-Sat 09:00-18:00',
    geohash = 'gcpvj0du',
    serviceTitle = 'Full Safety Service',
    itemPrice = '10',
    labourPrice = '50',
    pageTitle = '',
    pageContent = ''
  }
) {
  await page.goto(`${baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
  await waitForRoleOnboarding(page)
  await page.fill('#onboarding-display-name', shopName)
  await page.click('#btn-choose-shop')
  await page.waitForSelector('[data-testid="shop-owner-setup"]')
  await page.fill('#onboarding-shop-name', shopName)
  await page.fill('#onboarding-owner-name', owner)
  await page.fill('#onboarding-shop-phone', phone)
  await page.fill('#onboarding-shop-hours', hours)
  await page.fill('#onboarding-shop-geohash', geohash)
  await page.click('[data-testid="btn-complete-shop-setup"]')
  await waitForActiveRole(page)

  await clickContextMenuItem(page, 'parts')
  await page.fill('#cat-part-title', serviceTitle)
  await page.fill('#cat-part-category', 'Servicing')
  await page.fill('#cat-part-item-price', String(itemPrice))
  await page.fill('#cat-part-labour-price', String(labourPrice))
  await page.check('[data-testid="cat-part-customer-selectable"]')
  await page.click('[data-testid="btn-save-catalogue-part"]')
  await page.waitForFunction(
    (title) =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        title
      ),
    serviceTitle
  )
  await page.click('#btn-close-parts-catalogue')

  if (pageTitle) {
    await clickContextMenuItem(page, 'pages')
    await page.fill('#shop-page-url', '/')
    await page.fill('#shop-page-title', pageTitle)
    await page.fill('#shop-page-content', pageContent || `Welcome to **${shopName}**.`)
    await page.click('[data-testid="btn-save-shop-page"]')
    await page.waitForFunction(
      (title) =>
        (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
          title
        ),
      pageTitle
    )
    await page.click('#btn-close-shop-pages')
  }

  await page.click('[data-testid="btn-banner-publish-public"]')
  await waitForEmulatorDoc(
    'shop_public',
    shopId,
    (json) => Boolean(json?.fields?.signature?.stringValue)
  )
}

export function decodeSvgQr(svgMarkup) {
  const vbMatch = String(svgMarkup || '').match(/viewBox="0 0 (\d+) (\d+)"/)
  assert.ok(vbMatch, 'Expected integer viewBox on rendered QR SVG')
  const total = Number(vbMatch[1])
  const dMatch = String(svgMarkup || '').match(/<path[^>]*d="([^"]+)"/)
  assert.ok(dMatch, 'Expected <path d="..."> inside rendered QR SVG')
  const d = dMatch[1]
  const scale = 4
  const imgSize = total * scale
  const rgba = new Uint8ClampedArray(imgSize * imgSize * 4)
  rgba.fill(255)
  const re = /M(\d+),(\d+)h(\d+)v1/g
  let m
  while ((m = re.exec(d)) !== null) {
    const x0 = Number(m[1])
    const y0 = Number(m[2])
    const run = Number(m[3])
    for (let dx = 0; dx < run; dx++) {
      for (let sy = 0; sy < scale; sy++) {
        for (let sx = 0; sx < scale; sx++) {
          const px = (x0 + dx) * scale + sx
          const py = y0 * scale + sy
          const idx = (py * imgSize + px) * 4
          rgba[idx] = 0
          rgba[idx + 1] = 0
          rgba[idx + 2] = 0
          rgba[idx + 3] = 255
        }
      }
    }
  }
  const res = jsQR(rgba, imgSize, imgSize)
  assert.ok(res && res.data, 'Expected jsQR to decode rendered QR SVG')
  return res.data
}

/**
 * Configures encrypted Cloud Workshop Sync on `/sync?emulator=1` for an onboarded page.
 */
export async function setupCloudSyncChannel(page, baseUrl, syncCode, passphrase) {
  await page.goto(`${baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
  await page.fill('[data-testid="input-sync-passphrase"]', passphrase)
  await page.click('[data-testid="btn-save-passphrase"]')
  await page.waitForSelector('[data-testid="passphrase-status-badge"]')
  const chkShare = page.locator('[data-testid="chk-firestore-share-mode"]')
  if (!(await chkShare.isChecked())) await chkShare.check()
  await page.fill('[data-testid="input-firestore-sync-code"]', syncCode)
  await page.click('[data-testid="btn-save-firestore-code"]')
  await page.waitForFunction(
    (code) =>
      (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
        code
      ),
    syncCode
  )
}

/**
 * Pairs a secondary workshop page using the owner's active pairing link and waits for sync feedback.
 */
export async function pairWorkshopDevice(sourcePage, targetPage) {
  const rawPairingLink = await sourcePage.evaluate(
    () => window.HabitualCore?.SyncManager?.getDevicePairingLink?.() || ''
  )
  const pairingUrl = rawPairingLink.replace('/sync#sync?', '/sync?emulator=1#sync?')
  await targetPage.goto(pairingUrl, { waitUntil: 'domcontentloaded' })
  await targetPage.waitForSelector('[data-testid="sync-feedback-banner"]')
  return pairingUrl
}

/**
 * Waits for a signed-off job page badge to verify its ECDSA P-256 signature (`data-verified="true"`).
 */
export async function waitForVerifiedSignOff(page, timeout = 15000) {
  await page.waitForFunction(
    () =>
      document
        .querySelector('[data-testid="job-signoff-verify-badge"]')
        ?.getAttribute('data-verified') === 'true',
    { timeout }
  )
}

/**
 * Opens the JobView status dropdown (if closed) and clicks the requested stage button.
 * When moving to 'Ready' as Workshop staff, confirms the Ready Message modal automatically
 * unless `options.confirmReadyModal === false`.
 */
export async function selectJobDetailStatus(page, status, options = {}) {
  await page.waitForSelector('[data-testid="btn-status-dropdown"]')
  const stepSel = `[data-status-step="${status}"]`
  if (!(await page.isVisible(stepSel))) {
    await page.click('[data-testid="btn-status-dropdown"]')
    await page.waitForSelector(stepSel, { state: 'visible' })
  }
  await page.click(stepSel)
  if (status === 'Ready' && options.confirmReadyModal !== false) {
    const confirmSel = '#btn-ready-message-confirm'
    const modalVisible = await page
      .waitForSelector(confirmSel, { state: 'visible', timeout: 3000 })
      .then(() => true)
      .catch(() => false)
    if (modalVisible) {
      if (typeof options.readyMessage === 'string') {
        await page.fill('#ready-message-input', options.readyMessage)
      }
      await page.click(confirmSel)
      await page.waitForSelector(confirmSel, { state: 'hidden' })
    }
  }
}
