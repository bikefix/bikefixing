import { createRequire } from 'node:module'
import { spawn } from 'node:child_process'
import net from 'node:net'

const require = createRequire(import.meta.url)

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
  try {
    return require('playwright')
  } catch {
    return require('/home/marcus/habitual/node_modules/playwright')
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
    './node_modules/.bin/vite',
    ['preview', '--port', String(port), '--host', '127.0.0.1', '--strictPort'],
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

export async function createEmulatorPage(browser) {
  const context = await browser.newContext()
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  await page.addInitScript(() => {
    window.__USE_FIRESTORE_EMULATOR__ = true
    localStorage.setItem('bikefix_use_firestore_emulator', 'true')
  })
  return { context, page }
}

export async function onboardRole(page, baseUrl, role, displayName) {
  await page.goto(`${baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('#onboarding-display-name')
  await page.fill('#onboarding-display-name', displayName)
  const btnMap = {
    shop: '#btn-choose-shop',
    mechanic: '#btn-choose-mechanic',
    receptionist: '#btn-choose-receptionist',
    customer: '#btn-choose-customer'
  }
  await page.click(btnMap[role] || '#btn-choose-shop')
  if (role === 'shop') {
    await page.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await page.click('[data-testid="btn-complete-shop-setup"]')
  }
  await page.waitForSelector('[data-testid="active-role-badge"]')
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
