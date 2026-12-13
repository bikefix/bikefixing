/**
 * Offline flap storm + outbox idempotency stress test.
 *
 * Simulates a device that repeatedly loses and regains connectivity while the user keeps sending
 * encrypted job-chat messages. Messages are queued in the local chat outbox whenever the app sees
 * `navigator.onLine === false`, then flushed to Firestore when connectivity returns.
 *
 * Verifies:
 *   - Offline sends are encrypted and queued (never written as plaintext).
 *   - Re-sending the same msgId while offline dedupes instead of queuing twice.
 *   - Calling flush while "offline" performs zero attempts and preserves the queue.
 *   - Every online/offline flap drains the queue exactly once and converges to zero remaining.
 *   - Repeated flushes are idempotent: Firestore holds exactly one doc per msgId, no duplicates.
 *   - The aggregate `core.flushOfflineQueues()` also drains the outbox.
 *
 * The `navigator.onLine` property alone is toggled (the emulator network stays up) so the test
 * exercises the real offline code path without depending on socket timeout timing.
 */
import assert from 'node:assert/strict'
import {
  loadPlaywright,
  startPreviewServer,
  createEmulatorPage,
  onboardRole,
  waitForEmulatorDoc
} from './e2e-helpers.mjs'

const { chromium } = loadPlaywright()
const EMULATOR_PROJECT = 'bikefix-248611'
const MSG_COLLECTION = 'job_chats'

function messagesUrl(docId) {
  return `http://127.0.0.1:8080/v1/projects/${EMULATOR_PROJECT}/databases/(default)/documents/${MSG_COLLECTION}/${encodeURIComponent(docId)}/messages`
}

async function listMessageIds(docId) {
  const res = await fetch(messagesUrl(docId))
  if (!res.ok) return []
  const json = await res.json().catch(() => ({}))
  const docs = Array.isArray(json.documents) ? json.documents : []
  return docs
    .map((doc) => String(doc?.name || '').split('/').pop())
    .filter(Boolean)
    .sort()
}

async function setNavigatorOnline(page, value) {
  await page.evaluate((online) => {
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      get: () => online
    })
  }, value)
}

async function getOutbox(page) {
  return page.evaluate(() => {
    try {
      return JSON.parse(localStorage.getItem('bikefix_offline_chat_outbox') || '[]')
    } catch {
      return []
    }
  })
}

async function sendChat(page, docId, msgId, text) {
  return page.evaluate(
    async ({ docId, msgId, text }) => {
      return window.HabitualCore.SyncTargets.Firestore.sendSharedHabitMessage(
        docId,
        text,
        'Flap Owner',
        '',
        msgId
      )
    },
    { docId, msgId, text }
  )
}

async function flushChat(page) {
  return page.evaluate(() => window.HabitualCore.SyncTargets.Firestore.flushOfflineChatOutbox())
}

async function flushAll(page) {
  return page.evaluate(() => window.HabitualCore.flushOfflineQueues())
}

async function run() {
  const server = await startPreviewServer()
  const browser = await chromium.launch({ headless: true })
  const { context, page } = await createEmulatorPage(browser)
  page.setDefaultTimeout(30000)
  const pageErrors = []
  page.on('pageerror', (err) => pageErrors.push(err.message))

  try {
    const jobId = `flap_job_${Math.random().toString(36).slice(2, 8)}`
    const docId = `flapdoc_${Math.random().toString(36).slice(2, 8)}`
    const expectedIds = new Set()

    await onboardRole(page, server.baseUrl, 'shop', 'Flap Owner')

    // Create a backing shared_jobs/{docId} doc owned by this device so Firestore rules and
    // onHabitChatMessageWrite authorize job_chats/{docId}/messages writes.
    await page.evaluate(
      async ({ jobId, docId }) => {
        const core = window.HabitualCore
        await core.saveJob({
          id: jobId,
          name: 'Offline Flap Job',
          description: 'Shared job backing the offline outbox flap test.',
          status: 'Booked',
          customer: { name: 'Flap Customer', phone: '07700 900124' },
          theBike: { make: 'Trek', model: 'FX 2' },
          services: [],
          shopId: core.getActiveShopId()
        })
        await core.enableJobSharing(jobId, { docId, enableChat: true })
      },
      { jobId, docId }
    )
    await waitForEmulatorDoc(
      'shared_jobs',
      docId,
      (json) => Boolean(json?.fields?.ownerPublicKey?.stringValue),
      20000
    )

    await setNavigatorOnline(page, false)

    const first = await sendChat(page, docId, 'flap_m1', 'offline message one')
    assert.equal(first.queuedOffline, true, 'offline chat send must report queuedOffline')
    expectedIds.add('flap_m1')

    // Duplicate enqueue with the same msgId must not grow the outbox.
    await sendChat(page, docId, 'flap_m1', 'offline message one edited')
    let outbox = await getOutbox(page)
    assert.equal(outbox.length, 1, 'same msgId must not be queued twice')
    assert.ok(
      String(outbox[0].ciphertext || '').startsWith('ENC:'),
      'queued message must be ENC: ciphertext, never plaintext'
    )
    assert.ok(
      !JSON.stringify(outbox).includes('offline message'),
      'plaintext chat text must never reach the outbox'
    )

    await sendChat(page, docId, 'flap_m2', 'offline message two')
    await sendChat(page, docId, 'flap_m3', 'offline message three')
    expectedIds.add('flap_m2')
    expectedIds.add('flap_m3')
    outbox = await getOutbox(page)
    assert.equal(outbox.length, 3, 'distinct offline messages must all be queued')

    // Flap storm: offline -> flush (no-op) -> online -> flush, repeated.
    const ROUNDS = 6
    for (let round = 0; round < ROUNDS; round++) {
      await setNavigatorOnline(page, false)
      const msgId = `flap_round_${round}`
      expectedIds.add(msgId)
      await sendChat(page, docId, msgId, `flap round message ${round}`)

      const offlineFlush = await flushChat(page)
      assert.equal(offlineFlush.attempted, 0, `offline flush ${round} must not attempt sends`)
      assert.ok(offlineFlush.remaining >= 1, `offline flush ${round} must preserve the queue`)

      // Toggle twice to simulate a flapping radio before the next successful flush.
      await setNavigatorOnline(page, true)
      await setNavigatorOnline(page, false)
      const noopFlush = await flushChat(page)
      assert.equal(noopFlush.attempted, 0, 'flap while offline must still no-op')

      await setNavigatorOnline(page, true)
      const onlineFlush =
        round % 2 === 0 ? await flushChat(page) : await flushAll(page)
      if (round % 2 === 0) {
        assert.equal(onlineFlush.remaining, 0, `online flush ${round} must drain the queue`)
        assert.ok(onlineFlush.flushed >= 1, `online flush ${round} must send queued messages`)
      } else {
        assert.ok(
          Number(onlineFlush.chatFlushed || 0) >= 1,
          `aggregate flush ${round} must report chat messages flushed`
        )
      }
      const remaining = await getOutbox(page)
      assert.equal(remaining.length, 0, `outbox must be empty after online flap ${round}`)
    }

    // Repeated flushes after the queue is empty must stay idempotent.
    const idempotentFlush = await flushChat(page)
    assert.equal(idempotentFlush.attempted, 0, 'empty-outbox flush must attempt nothing')
    assert.equal(idempotentFlush.remaining, 0, 'empty-outbox flush must report zero remaining')

    const storedIds = await listMessageIds(docId)
    assert.deepEqual(
      storedIds,
      [...expectedIds].sort(),
      'Firestore must contain exactly one doc per unique msgId (no duplicates, no drops)'
    )

    const rawCollection = await fetch(messagesUrl(docId)).then((r) => r.text())
    assert.ok(!rawCollection.includes('offline message'), 'Firestore must not contain chat plaintext')
    assert.ok(!rawCollection.includes('flap round message'), 'Firestore must not contain chat plaintext')

    assert.deepEqual(pageErrors, [], `unexpected page errors: ${pageErrors.join(' | ')}`)
    console.log(
      `PASS: e2e-offline-outbox-flap-emulator (${ROUNDS} offline/online flaps, ${expectedIds.size} unique messages, dedupe + idempotent flush)`
    )
  } finally {
    await context.close().catch(() => {})
    await browser.close().catch(() => {})
    server.stop()
  }
}

run().catch((err) => {
  console.error('FAILED e2e-offline-outbox-flap-emulator:', err)
  process.exit(1)
})
