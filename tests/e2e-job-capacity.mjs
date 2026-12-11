/**
 * Browser capacity benchmark for realistic local workshop job volumes.
 *
 * JOB_CAPACITY_COUNTS accepts comma-separated ascending record counts. Optional
 * JOB_CAPACITY_MAX_*_MS variables turn the measured timings into budgets.
 */
import assert from 'node:assert/strict'
import os from 'node:os'
import { loadPlaywright, onboardRole, startPreviewServer } from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()

function parseCounts() {
  const raw = process.env.JOB_CAPACITY_COUNTS || '250,1000,2500,5000'
  const counts = raw.split(',').map((value) => Number(value.trim()))
  assert.ok(
    counts.length > 0 && counts.every((value) => Number.isInteger(value) && value > 0),
    `JOB_CAPACITY_COUNTS must contain positive integers: ${raw}`
  )
  assert.deepEqual(
    counts,
    [...new Set(counts)].sort((a, b) => a - b),
    'JOB_CAPACITY_COUNTS must be unique and ascending'
  )
  return counts
}

function parseBudget(name) {
  const raw = process.env[name]
  if (raw === undefined || raw === '') return null
  const value = Number(raw)
  assert.ok(Number.isFinite(value) && value > 0, `${name} must be a positive number of milliseconds`)
  return value
}

const jobCounts = parseCounts()
const budgets = {
  persistMs: parseBudget('JOB_CAPACITY_MAX_PERSIST_MS'),
  reloadMs: parseBudget('JOB_CAPACITY_MAX_RELOAD_MS'),
  searchMs: parseBudget('JOB_CAPACITY_MAX_SEARCH_MS'),
  showMoreMs: parseBudget('JOB_CAPACITY_MAX_SHOW_MORE_MS'),
  editSaveMs: parseBudget('JOB_CAPACITY_MAX_EDIT_SAVE_MS')
}

async function run() {
  const server = await startPreviewServer()
  let browser
  const results = []
  const pageErrors = []

  try {
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultTimeout(30000)
    page.on('pageerror', (err) => pageErrors.push(err.message))

    await onboardRole(page, server.baseUrl, 'shop', 'Capacity Test Shop')
    await page.waitForSelector('[data-testid="jobs-list"]')

    for (const count of jobCounts) {
      const persistStarted = performance.now()
      const payloadBytes = await page.evaluate((jobCount) => {
        const core = window.HabitualCore
        const timestamp = Date.now()
        const description =
          'Workshop inspection, customer-reported symptoms, and repair notes. '.repeat(5)
        const jobs = Array.from({ length: jobCount }, (_, index) => {
          const id = `capacity_job_${index}`
          const isSentinel = index === jobCount - 1
          return {
            id,
            name: isSentinel ? `Capacity ${jobCount} Search Sentinel` : `Workshop Repair ${index}`,
            description,
            status: 'Booked',
            createdAt: new Date(timestamp - index * 60000).toISOString().slice(0, 10),
            updatedAt: timestamp - index * 1000,
            customer: {
              name: `Customer ${index}`,
              phone: `07700 ${String(index).padStart(6, '0')}`,
              email: `customer${index}@capacity.example`
            },
            theBike: {
              make: index % 2 ? 'Trek' : 'Specialized',
              model: index % 3 ? 'FX 2' : 'Sirrus X',
              year: 2022 + (index % 4),
              color: index % 2 ? 'Blue' : 'Red',
              frameNumber: `FRAME-${String(index).padStart(8, '0')}`
            },
            services: [
              { id: `${id}_service_1`, title: 'Safety inspection', type: 'labour', num: 1, price: 25 },
              { id: `${id}_service_2`, title: 'Brake adjustment', type: 'labour', num: 1, price: 18 },
              { id: `${id}_service_3`, title: 'Brake cable', type: 'part', num: 1, price: 8.5 }
            ],
            logs: {
              '2026-12-10': { count: 1, note: 'Checked wheel alignment and brake wear.' },
              '2026-12-11': { count: 1, note: 'Awaiting workshop assessment.' }
            }
          }
        })

        core.state.jobs = jobs
        const serializedPayload = JSON.stringify(core.getPayloadFromState())
        core.saveState(true)
        return new TextEncoder().encode(serializedPayload).byteLength
      }, count)

      await page.waitForFunction(
        async (expectedCount) => {
          const core = window.HabitualCore
          if (!core) return false
          const stored = await core.getDriver().getItem(core.STORAGE_KEY)
          if (!stored) return false
          const payload = typeof stored === 'string' ? JSON.parse(stored) : stored
          return (payload?.jobs || payload?.habits || []).length === expectedCount
        },
        count,
        { timeout: 120000 }
      )
      const persistMs = Math.round(performance.now() - persistStarted)

      const editStarted = performance.now()
      const editedDescription = `Capacity benchmark edit at ${count} jobs.`
      await page.evaluate(async (description) => {
        const core = window.HabitualCore
        const job = core.state.jobs[0]
        await core.saveJob({ ...job, description: `${job.description}\n${description}` })
      }, editedDescription)
      await page.waitForFunction(
        async (description) => {
          const core = window.HabitualCore
          const stored = await core.getDriver().getItem(core.STORAGE_KEY)
          if (!stored) return false
          const payload = typeof stored === 'string' ? JSON.parse(stored) : stored
          const jobs = payload?.jobs || payload?.habits || []
          return jobs[0]?.description?.includes(description)
        },
        editedDescription,
        { timeout: 120000 }
      )
      const editSaveMs = Math.round(performance.now() - editStarted)

      const reloadStarted = performance.now()
      await page.goto(`${server.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
      await page.waitForFunction(
        (expectedCount) => (window.HabitualCore?.state?.jobs || []).length === expectedCount,
        count,
        { timeout: 120000 }
      )
      await page.waitForSelector('[data-testid="jobs-list"]')
      await page.waitForFunction(
        (expectedCards) => document.querySelectorAll('[data-testid="jobs-list"] article.job-card').length === expectedCards,
        Math.min(count, 40)
      )
      const reloadMs = Math.round(performance.now() - reloadStarted)

      const searchStarted = performance.now()
      const sentinelId = `capacity_job_${count - 1}`
      await page.locator('#jobs-search-input').fill(`Capacity ${count} Search Sentinel`)
      await page.waitForFunction(
        (expectedId) =>
          document.querySelector(`[data-testid="jobs-list"] article.job-card[data-job-id="${expectedId}"]`),
        sentinelId
      )
      const searchMs = Math.round(performance.now() - searchStarted)

      await page.locator('#jobs-search-input').fill('')
      await page.waitForFunction(
        (expectedCards) => document.querySelectorAll('[data-testid="jobs-list"] article.job-card').length === expectedCards,
        Math.min(count, 40)
      )

      let showMoreMs = null
      if (count > 40) {
        const showMoreStarted = performance.now()
        await page.locator('[data-testid="btn-show-more-jobs"]').click()
        await page.waitForFunction(
          (expectedCards) =>
            document.querySelectorAll('[data-testid="jobs-list"] article.job-card').length ===
            expectedCards,
          Math.min(count, 80)
        )
        showMoreMs = Math.round(performance.now() - showMoreStarted)
      }

      const storage = await page.evaluate(async () => {
        const estimate = await navigator.storage?.estimate?.()
        return {
          engine: window.HabitualCore?.activeStorageEngine || 'unknown',
          usageBytes: Number.isFinite(estimate?.usage) ? estimate.usage : null,
          quotaBytes: Number.isFinite(estimate?.quota) ? estimate.quota : null
        }
      })

      results.push({
        jobs: count,
        payloadMiB: Number((payloadBytes / (1024 * 1024)).toFixed(2)),
        persistMs,
        editSaveMs,
        reloadMs,
        searchMs,
        showMoreMs,
        ...storage
      })
    }

    console.log(
      `[job-capacity] Browser: Chromium ${browser.version()}, ${os.platform()} ${os.arch()}, CPU: ${os.cpus()[0]?.model || 'unknown'}`
    )
    console.log(`[job-capacity] Counts: ${jobCounts.join(', ')}`)
    console.log(`[job-capacity] Timing budgets (ms): ${JSON.stringify(budgets)}`)
    console.table(results)

    const withinBudgets = results.filter(
      (result) =>
        (budgets.persistMs === null || result.persistMs <= budgets.persistMs) &&
        (budgets.reloadMs === null || result.reloadMs <= budgets.reloadMs) &&
        (budgets.searchMs === null || result.searchMs <= budgets.searchMs) &&
        (budgets.editSaveMs === null || result.editSaveMs <= budgets.editSaveMs) &&
        (budgets.showMoreMs === null ||
          result.showMoreMs === null ||
          result.showMoreMs <= budgets.showMoreMs)
    )
    console.log(
      Object.values(budgets).every((budget) => budget === null)
        ? `[job-capacity] Largest successfully benchmarked volume: ${results[results.length - 1].jobs} jobs (timing budgets unset)`
        : `[job-capacity] Largest sampled volume within configured budgets: ${
            withinBudgets.length ? `${withinBudgets[withinBudgets.length - 1].jobs} jobs` : 'none'
          }`
    )
    console.log(
      `[job-capacity] This is a measured result for this browser/device, not a universal maximum.`
    )

    const overBudget = results.filter((result) => !withinBudgets.includes(result))
    assert.equal(
      overBudget.length,
      0,
      `Configured capacity budgets exceeded at ${overBudget.map((result) => `${result.jobs} jobs`).join(', ')}`
    )
    assert.equal(pageErrors.length, 0, `Unexpected browser errors: ${pageErrors.join('; ')}`)
    console.log('PASS: e2e-job-capacity (jobs persist across reload; search and incremental rendering measured)')
  } finally {
    await browser?.close()
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAIL: e2e-job-capacity:', err)
  process.exit(1)
})
