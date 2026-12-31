/**
 * E2E Test: Per-chat composer drafts persist per conversation, clear on send across reload,
 * and are not resurrected by stale paired-device sync snapshots or updateLog replays.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  waitForActiveRole
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()
const STATE_KEY = 'bikefix_workshop_v1'

async function openConversation(page, convId) {
  const row = page.locator(`[data-testid="chat-conv-item"][data-conv-id="${convId}"]`)
  await row.waitFor({ state: 'visible', timeout: 10000 })
  const isOpen = await row.getAttribute('open')
  if (isOpen === null) {
    await row.locator('.chat-conv-head').click()
  }
  await page.waitForSelector('#chat-page-msg-input', { state: 'visible', timeout: 10000 })
}

async function readPersistedDrafts(page, { jobIds = [], directChatId = '' } = {}) {
  return page.evaluate(
    ({ key, jobs, dcId }) => {
      const raw = localStorage.getItem(key)
      const parsed = raw ? JSON.parse(raw) : {}
      const jobDrafts = {}
      for (const id of jobs) {
        const j = (parsed.jobs || []).find((entry) => entry && entry.id === id)
        jobDrafts[id] = j && 'chatDraft' in j ? j.chatDraft : undefined
      }
      const dc = dcId
        ? (parsed.directChats || []).find((entry) => entry && entry.id === dcId)
        : null
      return {
        jobDrafts,
        directDraft: dc && 'chatDraft' in dc ? dc.chatDraft : undefined
      }
    },
    { key: STATE_KEY, jobs: jobIds, dcId: directChatId }
  )
}

async function run() {
  const server = await startPreviewServer()
  let browser
  try {
    browser = await chromium.launch({ headless: true })
    const context = await browser.newContext()
    const page = await context.newPage()
    page.setDefaultTimeout(15000)

    const pageErrors = []
    page.on('pageerror', (err) => pageErrors.push(err.message))

    // 1. Onboard as a bike shop owner
    await page.goto(`${server.baseUrl}/jobs`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#onboarding-display-name')
    await page.fill('#onboarding-display-name', 'Draft Test Owner')
    await page.click('#btn-choose-shop')
    await page.waitForSelector('[data-testid="shop-owner-setup"]')
    await page.fill('#onboarding-shop-name', 'Draft Test Cycles')
    await page.fill('#onboarding-owner-name', 'Alex')
    await page.click('[data-testid="btn-complete-shop-setup"]')
    await waitForActiveRole(page)

    // 2. Seed two job chats and one direct chat
    const directChatId = await page.evaluate(async () => {
      const core = window.HabitualCore
      await core.saveJob({
        id: 'job_draft_e2e_1',
        name: 'Front Brake Bleed',
        status: 'ToDo',
        customer: { name: 'Clara Bell' }
      })
      await core.saveJob({
        id: 'job_draft_e2e_2',
        name: 'Rear Wheel True',
        status: 'ToDo',
        customer: { name: 'Sam Hill' }
      })
      core.postConversationMessage(
        core.state.jobs.find((j) => j.id === 'job_draft_e2e_1'),
        'Hi Clara, checking front brake.',
        { msgId: 'msg_seed_1' }
      )
      core.postConversationMessage(
        core.state.jobs.find((j) => j.id === 'job_draft_e2e_2'),
        'Hi Sam, truing rear wheel.',
        { msgId: 'msg_seed_2' }
      )
      const { conversation } = await core.createDirectChat({
        title: 'Tyre Stock Chat',
        shopName: 'Draft Test Cycles'
      })
      return conversation.id
    })

    // 3. Navigate to /chat and type separate drafts for each conversation
    await page.goto(`${server.baseUrl}/chat`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="chat-page"]')

    const draft1 = 'Draft for bike one'
    const draft2 = 'Draft for bike two'
    const directDraft = 'Draft for direct chat'

    await openConversation(page, 'job_draft_e2e_1')
    await page.fill('#chat-page-msg-input', draft1)
    await page.waitForTimeout(100)

    await openConversation(page, 'job_draft_e2e_2')
    assert.equal(await page.inputValue('#chat-page-msg-input'), '', 'Switching chats must not leak drafts')
    await page.fill('#chat-page-msg-input', draft2)

    await openConversation(page, directChatId)
    assert.equal(await page.inputValue('#chat-page-msg-input'), '', 'Direct chat must start with empty draft')
    await page.fill('#chat-page-msg-input', directDraft)
    // Trigger persistence by switching away once
    await openConversation(page, 'job_draft_e2e_1')
    assert.equal(await page.inputValue('#chat-page-msg-input'), draft1)

    // Reload /chat and verify every chat preserved its own draft
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="chat-page"]')

    await openConversation(page, 'job_draft_e2e_1')
    assert.equal(await page.inputValue('#chat-page-msg-input'), draft1)
    await openConversation(page, 'job_draft_e2e_2')
    assert.equal(await page.inputValue('#chat-page-msg-input'), draft2)
    await openConversation(page, directChatId)
    assert.equal(await page.inputValue('#chat-page-msg-input'), directDraft)

    // Snapshot stale paired-device state (with drafts present + a job edit in updateLog)
    const staleRemoteSnapshot = await page.evaluate(async () => {
      const core = window.HabitualCore
      const job1 = core.state.jobs.find((j) => j.id === 'job_draft_e2e_1')
      job1.description = 'Edited while draft was typed'
      await core.saveJob(job1)
      core.saveState(true)
      return JSON.parse(JSON.stringify(core.getPayloadFromState()))
    })

    // 4. Send job_draft_e2e_1 via Send button -> clears only that draft
    await openConversation(page, 'job_draft_e2e_1')
    assert.equal(await page.inputValue('#chat-page-msg-input'), draft1)
    await page.click('#btn-send-chat-page')
    await page.waitForFunction(
      (txt) => (document.querySelector('#chat-page-messages')?.textContent || '').includes(txt),
      draft1
    )
    assert.equal(await page.inputValue('#chat-page-msg-input'), '', 'Composer must clear immediately on Send click')

    let stored = await readPersistedDrafts(page, {
      jobIds: ['job_draft_e2e_1', 'job_draft_e2e_2'],
      directChatId
    })
    assert.equal(stored.jobDrafts.job_draft_e2e_1, undefined, 'Sent job chatDraft must be deleted from storage')
    assert.equal(stored.jobDrafts.job_draft_e2e_2, draft2, 'Other job chatDraft must remain untouched')
    assert.equal(stored.directDraft, directDraft, 'Direct chatDraft must remain untouched')

    // 5. Send direct chat via Enter key -> clears only direct chat draft
    await openConversation(page, directChatId)
    assert.equal(await page.inputValue('#chat-page-msg-input'), directDraft)
    await page.locator('#chat-page-msg-input').press('Enter')
    await page.waitForFunction(
      (txt) => (document.querySelector('#chat-page-messages')?.textContent || '').includes(txt),
      directDraft
    )
    assert.equal(await page.inputValue('#chat-page-msg-input'), '', 'Direct chat composer must clear on Enter')

    stored = await readPersistedDrafts(page, {
      jobIds: ['job_draft_e2e_1', 'job_draft_e2e_2'],
      directChatId
    })
    assert.equal(stored.jobDrafts.job_draft_e2e_1, undefined)
    assert.equal(stored.directDraft, undefined, 'Sent direct chatDraft must be deleted from storage')
    assert.equal(stored.jobDrafts.job_draft_e2e_2, draft2)

    // 6. Reload /chat and verify cleared drafts stay empty while unsent draft stays
    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="chat-page"]')

    await openConversation(page, 'job_draft_e2e_1')
    assert.equal(await page.inputValue('#chat-page-msg-input'), '', 'Cleared job draft must stay empty after reload')
    await openConversation(page, directChatId)
    assert.equal(await page.inputValue('#chat-page-msg-input'), '', 'Cleared direct draft must stay empty after reload')
    await openConversation(page, 'job_draft_e2e_2')
    assert.equal(await page.inputValue('#chat-page-msg-input'), draft2, 'Unsent draft must still be restored after reload')

    // 7. Merge stale paired-device snapshot containing the old drafts & reload -> must NOT resurrect
    await page.evaluate((stale) => {
      const core = window.HabitualCore
      const freshLocal = JSON.parse(JSON.stringify(core.getPayloadFromState()))
      const merged = core.mergeStatePayloads(freshLocal, stale)
      core.applyPayloadToState(merged)
      core.saveState(true)
    }, staleRemoteSnapshot)

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('[data-testid="chat-page"]')

    await openConversation(page, 'job_draft_e2e_1')
    assert.equal(
      await page.inputValue('#chat-page-msg-input'),
      '',
      'Stale paired-device merge must not resurrect cleared job chatDraft'
    )
    await openConversation(page, directChatId)
    assert.equal(
      await page.inputValue('#chat-page-msg-input'),
      '',
      'Stale paired-device merge must not resurrect cleared direct chatDraft'
    )

    // 8. Job detail view (/jobs/:id) restores unsent draft, clears it on send, and stays empty on reload
    await page.goto(`${server.baseUrl}/jobs/job_draft_e2e_2`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#chat-msg-input', { state: 'visible' })
    assert.equal(await page.inputValue('#chat-msg-input'), draft2)

    await page.click('#btn-send-chat')
    await page.waitForFunction(
      (txt) => (document.querySelector('#job-chat-messages')?.textContent || '').includes(txt),
      draft2
    )
    assert.equal(await page.inputValue('#chat-msg-input'), '', 'Job detail composer must clear on send')

    stored = await readPersistedDrafts(page, {
      jobIds: ['job_draft_e2e_1', 'job_draft_e2e_2'],
      directChatId
    })
    assert.equal(stored.jobDrafts.job_draft_e2e_2, undefined, 'Sent job detail chatDraft must be deleted')

    await page.reload({ waitUntil: 'domcontentloaded' })
    await page.waitForSelector('#chat-msg-input', { state: 'visible' })
    assert.equal(await page.inputValue('#chat-msg-input'), '', 'Job detail composer must remain empty after reload')

    assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`)
    console.log(
      'PASS: e2e-chat-drafts (per-chat drafts persist, clear on send across reload, survive stale paired-device merge)'
    )
    await context.close()
  } finally {
    if (browser) await browser.close()
    await server.stop()
  }
}

run().catch((err) => {
  console.error('FAIL: e2e-chat-drafts:', err)
  process.exit(1)
})
