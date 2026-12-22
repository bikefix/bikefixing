import { chromium } from 'playwright'
import { createLanSyncServer } from './scripts/lan-sync-server.js'
import { startPreviewServer } from './tests/e2e-helpers.mjs'

const dataFile = '/tmp/kilo/debug-lan-data.json'
const lanServer = createLanSyncServer({ port: 0, dataFile })
const lanPort = await new Promise((resolve) => {
  lanServer.server.listen(0, '127.0.0.1', () => {
    resolve(lanServer.server.address().port)
  })
})
const lanUrl = `http://127.0.0.1:${lanPort}`
console.log('LAN URL:', lanUrl)

const server = await startPreviewServer()
console.log('Preview server:', server.baseUrl)

const browser = await chromium.launch({ headless: true })
const context = await browser.newContext()
const page = await context.newPage()
page.setDefaultTimeout(10000)

await page.addInitScript(() => {
  window.__USE_FIRESTORE_EMULATOR__ = true
  localStorage.setItem('bikefix_use_firestore_emulator', 'true')
})

try {
  await page.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
  console.log('Navigated to sync page')
  
  await page.waitForSelector('#onboarding-display-name', { timeout: 10000 })
  await page.fill('#onboarding-display-name', 'Morgan')
  await page.click('#btn-choose-shop')
  await page.waitForSelector('[data-testid="shop-owner-setup"]')
  await page.fill('#onboarding-shop-name', 'Bristol LAN Cycles')
  await page.fill('#onboarding-owner-name', 'Morgan')
  await page.fill('#onboarding-shop-phone', '+44 117 496 0199')
  await page.fill('#onboarding-shop-hours', 'Mon-Sat 08:30-18:00')
  await page.fill('#onboarding-shop-geohash', 'gcnht123')
  await page.click('[data-testid="btn-complete-shop-setup"]')
  console.log('Shop setup done')
  
  await page.waitForSelector('#input-sync-passphrase', { timeout: 10000 })
  console.log('Passphrase input found')
  
  await page.fill('#input-sync-passphrase', 'test-passphrase')
  await page.click('#btn-save-passphrase')
  await page.waitForSelector('[data-testid="passphrase-status-badge"]', { timeout: 10000 })
  console.log('Passphrase saved')
  
  const chkFs = page.locator('[data-testid="chk-sync-firestore"]')
  if (await chkFs.isChecked()) await chkFs.uncheck()
  console.log('Firestore unchecked')
  
  await page.fill('[data-testid="input-lan-sync-url"]', lanUrl)
  console.log('LAN URL filled:', lanUrl)
  
  const btn = page.locator('[data-testid="btn-save-lan-sync"]')
  console.log('Button count:', await btn.count())
  console.log('Button disabled:', await btn.isDisabled())
  console.log('Button visible:', await btn.isVisible())
  
  await page.click('[data-testid="btn-save-lan-sync"]')
  console.log('Clicked save LAN sync')
  
  try {
    await page.waitForFunction(() =>
      (document.querySelector('[data-testid="sync-feedback-banner"]')?.textContent || '').includes(
        'Connected to Local LAN Sync Server'
      ),
      { timeout: 10000 }
    )
    console.log('SUCCESS: LAN sync connected!')
  } catch (e) {
    console.log('FAILED: Timeout waiting for LAN sync banner')
    const banner = await page.locator('[data-testid="sync-feedback-banner"]').textContent().catch(() => 'NO BANNER')
    console.log('Banner text:', banner)
    
    try {
      const healthRes = await page.evaluate(async (url) => {
        const res = await fetch(url)
        return { status: res.status, body: await res.text() }
      }, `http://127.0.0.1:${lanPort}/health`)
      console.log('Direct fetch from browser:', healthRes)
    } catch (fetchErr) {
      console.log('Direct fetch failed:', fetchErr.message)
    }
  }
} catch (e) {
  console.log('Test error:', e.message)
} finally {
  await browser.close()
  server.stop()
  lanServer.server.close(() => {})
}
