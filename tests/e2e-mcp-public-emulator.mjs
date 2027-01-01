/**
 * Level 1 Public Storefront MCP Server E2E Test (Functions + Firestore Emulators)
 * ------------------------------------------------------------------------------
 * Verifies BOTH the hosted Streamable HTTP MCP endpoint (`mcpPublic` Cloud Function)
 * AND the local stdio CLI (`scripts/mcp-public-server.mjs`) against real ECDSA-signed
 * data published by a Bike Shop Owner browser in the local Firestore Emulator:
 *
 * 1. Chromium (Bike Shop Owner) onboards, imports CSV parts (HTML->Markdown Customer Menu,
 *    explicit Customer Menu, workshop-only internal part, and private cost/supplier data),
 *    adds a storefront Markdown page, and publishes `shop_public` to Firestore Emulator.
 * 2. Seeds a FORGED / TAMPERED `shop_public` document (invalid ECDSA signature) directly
 *    into Firestore Emulator to verify cryptographic rejection.
 * 3. Tests MCP Streamable HTTP (`POST http://127.0.0.1:5001/bikefix-248611/europe-west2/mcpPublic`):
 *    - GET discovery metadata
 *    - `initialize`, `notifications/initialized` (202), `ping`
 *    - `tools/list`, `resources/list`, `resources/templates/list`
 *    - `find_bike_shops`: returns verified shop with opening hours & distance, REJECTS forged shop!
 *    - `get_shop_customer_menu`: returns ONLY verified Customer Menu items + Markdown descriptions,
 *      hides workshop-only parts & leaks ZERO private fields (`cost`, `supplierId`, `orderedBy`, `lastOrder`)!
 *    - `get_shop_details` & `resources/read` (`bikefix://shops`, `bikefix://shops/{shopId}/menu`)
 *    - `search_services_nearby`: finds services across verified shops & compares prices
 *    - `create_booking_link`: validates part IDs, calculates exact parts + labour estimate, returns booking URL
 *    - Rejects `get_shop_details` / `get_shop_customer_menu` on the tampered/forged shop!
 * 4. Tests the local `stdio` MCP bridge (`node scripts/mcp-public-server.mjs`) via stdin/stdout.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  waitForEmulatorDoc,
  waitForActiveRole,
  clickContextMenuItem,
  openSyncMore
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()
const PROJECT_ID = 'bikefix-248611'
const MCP_URL = `http://127.0.0.1:5001/${PROJECT_ID}/europe-west2/mcpPublic`
const FIRESTORE_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`

let rpcId = 1
async function mcpCall(method, params = undefined, isNotification = false) {
  const body = {
    jsonrpc: '2.0',
    method,
    ...(params !== undefined ? { params } : {}),
    ...(isNotification ? {} : { id: rpcId++ })
  }
  const res = await fetch(MCP_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body)
  })
  const text = await res.text()
  let json = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    json = { raw: text }
  }
  return { status: res.status, ok: res.ok, json }
}

async function runStdioMcpCheck() {
  return new Promise((resolve, reject) => {
    const child = spawn('node', ['scripts/mcp-public-server.mjs'], {
      env: { ...process.env, BIKEFIX_MCP_URL: MCP_URL },
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdoutBuf = ''
    let stderrBuf = ''
    const responses = []

    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`stdio MCP timed out. stderr=${stderrBuf}`))
    }, 15000)

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8')
    })

    child.stdout.on('data', (chunk) => {
      stdoutBuf += chunk.toString('utf8')
      const lines = stdoutBuf.split('\n')
      stdoutBuf = lines.pop() || ''
      for (const line of lines) {
        if (!line.trim()) continue
        responses.push(JSON.parse(line))
        if (responses.length === 2) {
          clearTimeout(timer)
          child.kill('SIGTERM')
          resolve(responses)
        }
      }
    })

    child.on('error', (err) => {
      clearTimeout(timer)
      reject(err)
    })

    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 101,
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'e2e-stdio-test', version: '1.0.0' }
        }
      }) + '\n'
    )
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        method: 'notifications/initialized'
      }) + '\n'
    )
    child.stdin.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: 102,
        method: 'tools/call',
        params: {
          name: 'find_bike_shops',
          arguments: { geohash: 'gcpvj0du', radiusKm: 10 }
        }
      }) + '\n'
    )
    child.stdin.end()
  })
}

async function run() {
  const server = await startPreviewServer()
  let browser

  try {
    browser = await chromium.launch({ headless: true })

    // ------------------------------------------------------------------
    // 1. CHROMIUM: Bike Shop Owner imports CSV, adds Page, publishes to Emulator
    // ------------------------------------------------------------------
    const { context: shopCtx, page: shopPage } = await createEmulatorPage(browser)
    await shopPage.goto(`${server.baseUrl}/jobs?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('#onboarding-display-name')
    await shopPage.fill('#onboarding-display-name', 'Morgan Owner')
    await shopPage.click('#btn-choose-shop')

    await shopPage.waitForSelector('[data-testid="btn-complete-shop-setup"]')
    await shopPage.fill('#onboarding-shop-name', 'Islington Spokes')
    await shopPage.fill('#onboarding-shop-phone', '+44 20 7946 0555')
    await shopPage.fill('#onboarding-shop-hours', 'Mon-Sat 08:30-18:00')
    await shopPage.fill('#onboarding-shop-geohash', 'gcpvj0du')
    await shopPage.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(shopPage)

    // Import CSV with HTML Customer Menu service, explicit Customer Menu part, and workshop-only part
    await clickContextMenuItem(shopPage, 'parts')
    await shopPage.waitForSelector('[data-testid="btn-import-parts-csv"]')

    const csvContent = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer',
      '"mcp_bleed","Brakes","Shimano","Hydraulic Brake Bleed",6.50,12.00,32.00,"<p>Full <strong>mineral oil bleed</strong> &amp; lever feel check.</p>",0,"SUP-SECRET-1","SH-99","2026-11-25","Morgan Buyer","500001",""',
      '"mcp_tube","Tyres","Schwalbe","Inner Tube Fitting",3.00,8.00,12.00,"Includes **new tube** and tyre pressure check.",120,"SUP-SECRET-2","SC-44","2026-11-24","Workshop","500002","true"',
      '"mcp_internal","Workshop","Park Tool","Internal Shop Bearing Puller",55.00,0.00,0.00,"Internal workshop tool only",800,"SUP-SECRET-3","PK-11","2026-11-20","Morgan Buyer","500003","false"'
    ].join('\n')

    await shopPage.setInputFiles('[data-testid="parts-csv-file"]', {
      name: 'islington-parts.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(csvContent, 'utf8')
    })

    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="parts-catalogue-table"]')?.textContent || '').includes(
        'Hydraulic Brake Bleed'
      )
    )
    await shopPage.click('#btn-close-parts-catalogue')

    // Add a public storefront Markdown page
    await clickContextMenuItem(shopPage, 'pages')
    await shopPage.fill('#shop-page-url', '/')
    await shopPage.fill('#shop-page-title', 'Welcome to Islington Spokes')
    await shopPage.fill('#shop-page-content', '## Same-Day Repairs\n\nDrop off before 10am!')
    await shopPage.click('[data-testid="btn-save-shop-page"]')
    await shopPage.waitForFunction(() =>
      (document.querySelector('[data-testid="shop-pages-panel"]')?.textContent || '').includes(
        'Welcome to Islington Spokes'
      )
    )
    await shopPage.click('#btn-close-shop-pages')

    // Publish Customer Menu & Pages to Firestore Emulator
    await shopPage.goto(`${server.baseUrl}/sync?emulator=1`, { waitUntil: 'domcontentloaded' })
    await openSyncMore(shopPage)
    await shopPage.waitForSelector('[data-testid="btn-sync-publish-public"]')
    await shopPage.click('[data-testid="btn-sync-publish-public"]')

    await waitForEmulatorDoc('shop_public', 'shop_islington_spokes', (json) =>
      Boolean(json?.fields?.signature?.stringValue)
    )
    await shopPage.waitForFunction(
      () => Number(window.HabitualCore?.state?.profile?.lastPublicPublishAt || 0) > 0,
      { timeout: 10000 }
    )

    // Enable Instant Booking on /options -> auto-republishes signed public bundle with policy + date
    await shopPage.goto(`${server.baseUrl}/options?emulator=1`, { waitUntil: 'domcontentloaded' })
    await shopPage.waitForSelector('[data-testid="opt-toggle-shopAutoAcceptBookings"]')
    await shopPage.check('[data-testid="opt-toggle-shopAutoAcceptBookings"]')
    await shopPage.waitForSelector('[data-testid="instant-booking-since"]')
    await waitForEmulatorDoc('shop_public', 'shop_islington_spokes', (json) =>
      json?.fields?.instantBookingEnabled?.booleanValue === true &&
      Boolean(json?.fields?.instantBookingSince?.stringValue)
    )

    // ------------------------------------------------------------------
    // 2. Seed a FORGED / TAMPERED `shop_public` document directly in Firestore
    // ------------------------------------------------------------------
    const forgeRes = await fetch(`${FIRESTORE_BASE}/shop_public/shop_forged_fake`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer owner'
      },
      body: JSON.stringify({
        fields: {
          shopId: { stringValue: 'shop_forged_fake' },
          shopName: { stringValue: 'Forged Scam Cycles' },
          openingHours: { stringValue: '24/7' },
          geohash: { stringValue: 'gcpvj0du' },
          ownerPublicKey: { stringValue: Buffer.from('fake-key').toString('base64') },
          signature: { stringValue: Buffer.from('forged-signature').toString('base64') },
          updatedAt: { integerValue: String(Date.now()) }
        }
      })
    })
    assert.equal(forgeRes.ok, true, 'Failed to seed forged shop doc in emulator')

    // ------------------------------------------------------------------
    // 3. Test Streamable HTTP MCP Endpoint (`mcpPublic`)
    // ------------------------------------------------------------------
    // 3a. GET metadata
    const getMeta = await fetch(MCP_URL)
    assert.equal(getMeta.status, 200)
    const metaJson = await getMeta.json()
    assert.equal(metaJson.name, 'bikefix-public-mcp')
    assert.equal(metaJson.readOnly, true)
    assert.equal(metaJson.zeroKnowledge, true)

    // 3b. initialize + notifications/initialized + ping
    const initRes = await mcpCall('initialize', {
      protocolVersion: '2025-03-26',
      capabilities: {},
      clientInfo: { name: 'bikefix-e2e', version: '1.0.0' }
    })
    assert.equal(initRes.status, 200)
    assert.equal(initRes.json?.result?.serverInfo?.name, 'bikefix-public-mcp')

    const notifRes = await mcpCall('notifications/initialized', undefined, true)
    assert.equal(notifRes.status, 202, 'MCP notification must return 202 Accepted')

    const pingRes = await mcpCall('ping')
    assert.equal(pingRes.status, 200)
    assert.deepEqual(pingRes.json?.result, {})

    // 3c. tools/list, resources/list, resources/templates/list
    const toolsRes = await mcpCall('tools/list')
    const toolNames = (toolsRes.json?.result?.tools || []).map((t) => t.name)
    for (const expectedTool of [
      'find_bike_shops',
      'get_shop_customer_menu',
      'get_shop_details',
      'search_services_nearby',
      'create_booking_link'
    ]) {
      assert.ok(toolNames.includes(expectedTool), `Expected MCP tool ${expectedTool}`)
    }

    const resList = await mcpCall('resources/list')
    assert.ok(
      (resList.json?.result?.resources || []).some((r) => r.uri === 'bikefix://shops'),
      'Expected bikefix://shops resource'
    )
    const tplList = await mcpCall('resources/templates/list')
    assert.ok(
      (tplList.json?.result?.resourceTemplates || []).some(
        (t) => t.uriTemplate === 'bikefix://shops/{shopId}/menu'
      ),
      'Expected bikefix://shops/{shopId}/menu resource template'
    )

    // 3d. find_bike_shops: returns verified Islington Spokes, REJECTS forged scam shop
    const findRes = await mcpCall('tools/call', {
      name: 'find_bike_shops',
      arguments: { geohash: 'gcpvj0du', radiusKm: 10 }
    })
    const foundData = findRes.json?.result?.structuredContent
    assert.equal(foundData?.count, 1, 'Only the ECDSA-verified shop should be returned')
    assert.equal(foundData?.shops?.[0]?.shopId, 'shop_islington_spokes')
    assert.equal(foundData?.shops?.[0]?.shopName, 'Islington Spokes')
    assert.equal(foundData?.shops?.[0]?.openingHours, 'Mon-Sat 08:30-18:00')
    assert.equal(foundData?.shops?.[0]?.menuItemCount, 2)
    assert.equal(foundData?.shops?.[0]?.verified, true)
    assert.equal(foundData?.shops?.[0]?.verifiedShop, false)
    assert.equal(foundData?.shops?.[0]?.verifiedCustomerCount, 0)
    assert.equal(foundData?.shops?.[0]?.instantBookingEnabled, true)
    assert.ok(
      /^\d{4}-\d{2}-\d{2}$/.test(String(foundData?.shops?.[0]?.instantBookingSince || '')),
      'MCP find_bike_shops must expose instantBookingSince date'
    )
    assert.ok(
      Number(foundData?.shops?.[0]?.instantBookingUpdatedAt || 0) > 0,
      'MCP find_bike_shops must expose instantBookingUpdatedAt'
    )
    assert.ok(
      !JSON.stringify(findRes.json).includes('Forged Scam Cycles'),
      'Forged shop with invalid ECDSA signature MUST be rejected'
    )

    // 3e. get_shop_customer_menu: returns ONLY Customer Menu items, ZERO workshop-only or private fields
    const menuRes = await mcpCall('tools/call', {
      name: 'get_shop_customer_menu',
      arguments: { shopId: 'shop_islington_spokes', bikeMake: 'Shimano' }
    })
    const menuData = menuRes.json?.result?.structuredContent
    const rawMenuStr = JSON.stringify(menuRes.json)
    assert.equal(menuData?.count, 2)
    assert.equal(menuData?.items?.[0]?.id, 'mcp_bleed', 'Shimano bikeMake should sort Hydraulic Brake Bleed first')
    assert.ok(
      menuData?.items?.[0]?.jobDescription?.includes('**mineral oil bleed**'),
      'Converted Markdown description must be returned by MCP'
    )
    assert.ok(!rawMenuStr.includes('Internal Shop Bearing Puller'), 'Workshop-only part must NEVER appear in MCP')
    assert.ok(!rawMenuStr.includes('SUP-SECRET-1'), 'Private Supplier_ID must NEVER leak in MCP')
    assert.ok(!rawMenuStr.includes('Morgan Buyer'), 'Private Ordered by must NEVER leak in MCP')
    assert.ok(!rawMenuStr.includes('"cost"'), 'Private cost field must NEVER appear in MCP')

    // 3f. Forged shop directly requested via get_shop_details MUST be rejected
    const forgedDetail = await mcpCall('tools/call', {
      name: 'get_shop_details',
      arguments: { shopId: 'shop_forged_fake' }
    })
    assert.equal(forgedDetail.json?.result?.isError, true, 'Forged shop must fail ECDSA verification')

    // 3g. get_shop_details on valid shop includes verified storefront pages
    const detailRes = await mcpCall('tools/call', {
      name: 'get_shop_details',
      arguments: { shopId: 'shop_islington_spokes' }
    })
    const detailData = detailRes.json?.result?.structuredContent
    assert.equal(detailData?.shopName, 'Islington Spokes')
    assert.equal(detailData?.pages?.length, 1)
    assert.equal(detailData?.verifiedShop, false)
    assert.equal(detailData?.verifiedCustomerCount, 0)
    assert.equal(detailData?.instantBookingEnabled, true)
    assert.ok(
      /^\d{4}-\d{2}-\d{2}$/.test(String(detailData?.instantBookingSince || '')),
      'MCP get_shop_details must expose instantBookingSince date'
    )
    assert.ok(
      Number(detailData?.instantBookingUpdatedAt || 0) > 0,
      'MCP get_shop_details must expose instantBookingUpdatedAt'
    )

    // 3g2. Once server marks shop verified (3+ customer back-and-forth chats), MCP exposes verifiedShop=true!
    const verifyShopRes = await fetch(
      `${FIRESTORE_BASE}/shop_public/shop_islington_spokes?updateMask.fieldPaths=verifiedShop&updateMask.fieldPaths=verifiedCustomerCount`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer owner'
        },
        body: JSON.stringify({
          fields: {
            verifiedShop: { booleanValue: true },
            verifiedCustomerCount: { integerValue: '3' }
          }
        })
      }
    )
    assert.equal(verifyShopRes.ok, true, 'Failed to patch verifiedShop=true for MCP test')
    const verifiedFindRes = await mcpCall('tools/call', {
      name: 'find_bike_shops',
      arguments: { geohash: 'gcpvj0du', radiusKm: 10 }
    })
    assert.equal(verifiedFindRes.json?.result?.structuredContent?.shops?.[0]?.verifiedShop, true)
    assert.equal(
      verifiedFindRes.json?.result?.structuredContent?.shops?.[0]?.verifiedCustomerCount,
      3
    )
    const verifiedDetailRes = await mcpCall('tools/call', {
      name: 'get_shop_details',
      arguments: { shopId: 'shop_islington_spokes' }
    })
    assert.equal(verifiedDetailRes.json?.result?.structuredContent?.verifiedShop, true)
    assert.equal(verifiedDetailRes.json?.result?.structuredContent?.verifiedCustomerCount, 3)
    assert.equal(detailData?.pages?.[0]?.title, 'Welcome to Islington Spokes')
    assert.ok(detailData?.pages?.[0]?.content?.includes('Same-Day Repairs'))

    // 3h. search_services_nearby finds brake bleed across verified shops
    const searchRes = await mcpCall('tools/call', {
      name: 'search_services_nearby',
      arguments: { query: 'brake bleed', geohash: 'gcpvj0du', radiusKm: 10 }
    })
    const searchData = searchRes.json?.result?.structuredContent
    assert.equal(searchData?.count, 1)
    assert.equal(searchData?.matches?.[0]?.shopId, 'shop_islington_spokes')
    assert.equal(searchData?.matches?.[0]?.part?.totalPrice, 44)

    // 3i. create_booking_link computes transparent estimate & returns deep link
    const bookRes = await mcpCall('tools/call', {
      name: 'create_booking_link',
      arguments: {
        shopId: 'shop_islington_spokes',
        partIds: ['mcp_bleed', 'mcp_tube'],
        bikeMake: 'Brompton',
        bikeModel: 'P Line',
        preferredDropOffTime: '2026-12-01 09:30'
      }
    })
    const bookData = bookRes.json?.result?.structuredContent
    assert.equal(bookData?.estimate?.partsTotal, 20)
    assert.equal(bookData?.estimate?.labourTotal, 44)
    assert.equal(bookData?.estimate?.estimatedTotal, 64)
    assert.ok(
      bookData?.bookingUrl?.includes('/jobs/new?') &&
        bookData?.bookingUrl?.includes('shop=shop_islington_spokes') &&
        bookData?.bookingUrl?.includes('parts=mcp_bleed%2Cmcp_tube'),
      `Unexpected bookingUrl: ${bookData?.bookingUrl}`
    )

    // 3j. resources/read (`bikefix://shops` and `bikefix://shops/{shopId}/menu`)
    const readShops = await mcpCall('resources/read', { uri: 'bikefix://shops' })
    const shopsResourceJson = JSON.parse(readShops.json?.result?.contents?.[0]?.text || '{}')
    assert.equal(shopsResourceJson.shops?.length, 1)
    assert.equal(shopsResourceJson.shops?.[0]?.shopId, 'shop_islington_spokes')

    const readMenu = await mcpCall('resources/read', {
      uri: 'bikefix://shops/shop_islington_spokes/menu'
    })
    const menuResourceJson = JSON.parse(readMenu.json?.result?.contents?.[0]?.text || '{}')
    assert.equal(menuResourceJson.items?.length, 2)

    // ------------------------------------------------------------------
    // 4. Test local `stdio` MCP bridge CLI (`scripts/mcp-public-server.mjs`)
    // ------------------------------------------------------------------
    const stdioResponses = await runStdioMcpCheck()
    assert.equal(stdioResponses[0]?.id, 101)
    assert.equal(stdioResponses[0]?.result?.serverInfo?.name, 'bikefix-public-mcp')
    assert.equal(stdioResponses[1]?.id, 102)
    assert.equal(stdioResponses[1]?.result?.structuredContent?.count, 1)
    assert.equal(
      stdioResponses[1]?.result?.structuredContent?.shops?.[0]?.shopId,
      'shop_islington_spokes'
    )

    await shopCtx.close()
    console.log(
      'PASS: e2e-mcp-public-emulator (Level 1 Public MCP HTTP + stdio verified: ECDSA signature enforcement, forged shop rejection, Customer Menu privacy, nearby search, booking link estimate, resources!)'
    )
  } finally {
    if (browser) await browser.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-mcp-public-emulator:', err)
  process.exit(1)
})
