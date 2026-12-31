/**
 * Local Cloud Functions + Firestore Emulator Test Suite
 * -----------------------------------------------------
 * Invokes and verifies all 6 zero-knowledge / ECDSA P-256 Cloud Functions locally
 * against the real Firebase Functions Emulator (127.0.0.1:5001) and Firestore Emulator (127.0.0.1:8080):
 *
 * 1. `verifyAndWriteShare` (https.onCall):
 *    - Rejects missing fields, plaintext (non-ENC:) payloads, forged signatures, and unauthorized writers.
 *    - Accepts valid owner-signed ENC: writes and persists ownerPublicKey + allowedPublicKeys.
 * 2. `onShareDocumentWrite` (firestore onWrite trigger on `shared_jobs/{docId}`):
 *    - Automatically reverts tampered/forged direct writes back to the valid previous state.
 *    - Allows valid owner-signed updates to persist.
 * 3. `createInviteToken` & `redeemInviteToken` (https.onCall):
 *    - Enforces ECDSA signature & owner/editor auth on invite creation.
 *    - Atomically redeems single-use invite token, marks used=true, adds coEditor to allowedPublicKeys.
 *    - Rejects replay of an already-used invite token.
 *    - Grants coEditor write permission on `verifyAndWriteShare`.
 * 4. `verifyAndWriteChatMessage` (https.onCall):
 *    - Rejects forged signatures and unauthorized attackers.
 *    - Persists authorized coEditor-signed encrypted chat messages to `job_chats/{docId}/messages/{msgId}`.
 * 5. `onHabitChatMessageWrite` (firestore onWrite trigger on `job_chats/{docId}/messages/{msgId}`):
 *    - Automatically deletes forged/unsigned or unauthorized direct chat message writes.
 *    - Keeps valid authorized participant-signed messages.
 */
import assert from 'node:assert/strict'
import { createHash, webcrypto } from 'node:crypto'

const subtle = webcrypto.subtle
const sha256Hex = (str) => createHash('sha256').update(String(str)).digest('hex')
const PROJECT_ID = 'bikefix-248611'
const REGION = 'europe-west2'
const FUNCTIONS_BASE = `http://127.0.0.1:5001/${PROJECT_ID}/${REGION}`
const FIRESTORE_BASE = `http://127.0.0.1:8080/v1/projects/${PROJECT_ID}/databases/(default)/documents`

async function generateEcdsaKeyPair() {
  const kp = await subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  )
  const spki = await subtle.exportKey('spki', kp.publicKey)
  return {
    privateKey: kp.privateKey,
    publicKeyBase64: Buffer.from(spki).toString('base64')
  }
}

async function signPayload(privateKey, payloadStr) {
  const sig = await subtle.sign(
    { name: 'ECDSA', hash: { name: 'SHA-256' } },
    privateKey,
    new TextEncoder().encode(payloadStr)
  )
  return Buffer.from(sig).toString('base64')
}

async function callFunction(name, data) {
  const res = await fetch(`${FUNCTIONS_BASE}/${name}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ data })
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = { raw: text }
  }
  return { status: res.status, ok: res.ok, json }
}

async function getFirestoreDoc(docPath) {
  const res = await fetch(`${FIRESTORE_BASE}/${docPath}`, {
    headers: { Authorization: 'Bearer owner' }
  })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Firestore GET ${docPath} failed: ${res.status}`)
  return res.json()
}

async function writeFirestoreDocAdmin(docPath, fields) {
  const res = await fetch(`${FIRESTORE_BASE}/${docPath}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer owner'
    },
    body: JSON.stringify({ fields })
  })
  if (!res.ok) {
    const body = await res.text()
    throw new Error(`Firestore PATCH ${docPath} failed (${res.status}): ${body}`)
  }
  return res.json()
}

async function waitForCondition(fn, description, timeoutMs = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    const val = await fn()
    if (val) return val
    await new Promise((r) => setTimeout(r, 150))
  }
  throw new Error(`Timed out waiting for: ${description}`)
}

async function run() {
  // Clear emulator DB first
  await fetch(
    `http://127.0.0.1:8080/emulator/v1/projects/${PROJECT_ID}/databases/(default)/documents`,
    { method: 'DELETE' }
  )

  const owner = await generateEcdsaKeyPair()
  const coEditor = await generateEcdsaKeyPair()
  const attacker = await generateEcdsaKeyPair()

  const docId = 'fn_job_' + Math.random().toString(36).slice(2, 8)
  const cipherV1 = 'ENC:v1_encrypted_job_payload_base64'
  const hashV1 = 'hash_v1'
  const sigV1 = await signPayload(owner.privateKey, `${docId}:${cipherV1}:${hashV1}`)

  // ------------------------------------------------------------------
  // 1. verifyAndWriteShare (callable)
  // ------------------------------------------------------------------
  // 1a. Reject plaintext (missing ENC: prefix)
  const badPlain = await callFunction('verifyAndWriteShare', {
    docId,
    ciphertext: '{"plaintext":"not-encrypted"}',
    hashOfdata: hashV1,
    writerPublicKey: owner.publicKeyBase64,
    signature: sigV1
  })
  assert.equal(badPlain.ok, false, 'Expected non-ENC: plaintext write to be rejected')

  // 1b. Reject forged signature
  const badSig = await callFunction('verifyAndWriteShare', {
    docId,
    ciphertext: cipherV1,
    hashOfdata: hashV1,
    writerPublicKey: owner.publicKeyBase64,
    signature: Buffer.from('forged-signature-bytes').toString('base64')
  })
  assert.equal(badSig.ok, false, 'Expected forged ECDSA signature to be rejected')

  // 1c. Accept valid owner-signed ENC: write
  const okCreate = await callFunction('verifyAndWriteShare', {
    docId,
    ciphertext: cipherV1,
    hashOfdata: hashV1,
    writerPublicKey: owner.publicKeyBase64,
    ownerPublicKey: owner.publicKeyBase64,
    signature: sigV1
  })
  assert.equal(okCreate.ok, true, `Expected valid owner write to succeed: ${JSON.stringify(okCreate.json)}`)
  assert.equal(okCreate.json?.result?.success, true)

  const createdDoc = await getFirestoreDoc(`shared_jobs/${docId}`)
  assert.equal(createdDoc?.fields?.ciphertext?.stringValue, cipherV1)
  assert.equal(createdDoc?.fields?.ownerPublicKey?.stringValue, owner.publicKeyBase64)

  // 1d. Reject unauthorized attacker even with attacker's own valid signature
  const atkCipher = 'ENC:attacker_overwrite_attempt'
  const atkSig = await signPayload(attacker.privateKey, `${docId}:${atkCipher}:hash_atk`)
  const atkWrite = await callFunction('verifyAndWriteShare', {
    docId,
    ciphertext: atkCipher,
    hashOfdata: 'hash_atk',
    writerPublicKey: attacker.publicKeyBase64,
    signature: atkSig
  })
  assert.equal(atkWrite.ok, false, 'Unauthorized attacker must be rejected by verifyAndWriteShare')

  // ------------------------------------------------------------------
  // 2. onShareDocumentWrite trigger on `shared_jobs/{docId}`
  // ------------------------------------------------------------------
  // Bypass rules via admin REST to tamper with ciphertext using an invalid signature
  // -> `onShareDocumentWrite` trigger MUST detect the invalid signature and roll back to cipherV1!
  await writeFirestoreDocAdmin(`shared_jobs/${docId}`, {
    ciphertext: { stringValue: 'ENC:tampered_by_rogue_client' },
    hashOfdata: { stringValue: 'bad_hash' },
    writerPublicKey: { stringValue: owner.publicKeyBase64 },
    ownerPublicKey: { stringValue: owner.publicKeyBase64 },
    signature: { stringValue: Buffer.from('not-a-valid-sig').toString('base64') },
    allowedPublicKeys: {
      arrayValue: { values: [{ stringValue: owner.publicKeyBase64 }] }
    }
  })

  await waitForCondition(async () => {
    const doc = await getFirestoreDoc(`shared_jobs/${docId}`)
    return doc?.fields?.ciphertext?.stringValue === cipherV1
  }, 'onShareDocumentWrite to revert tampered shared_jobs document back to cipherV1')

  // Valid owner-signed direct update persists AND runs strictly once (0 write-backs)
  const cipherV2 = 'ENC:v2_valid_owner_update'
  const hashV2 = 'hash_v2'
  const sigV2 = await signPayload(owner.privateKey, `${docId}:${cipherV2}:${hashV2}`)
  const writeV2Resp = await writeFirestoreDocAdmin(`shared_jobs/${docId}`, {
    ciphertext: { stringValue: cipherV2 },
    hashOfdata: { stringValue: hashV2 },
    writerPublicKey: { stringValue: owner.publicKeyBase64 },
    ownerPublicKey: { stringValue: owner.publicKeyBase64 },
    signature: { stringValue: sigV2 },
    allowedPublicKeys: {
      arrayValue: { values: [{ stringValue: owner.publicKeyBase64 }] }
    }
  })
  const v2WriteTime = writeV2Resp.updateTime
  await new Promise((r) => setTimeout(r, 900))
  const afterValidUpdate = await getFirestoreDoc(`shared_jobs/${docId}`)
  assert.equal(
    afterValidUpdate?.fields?.ciphertext?.stringValue,
    cipherV2,
    'Valid owner-signed update must not be reverted'
  )
  assert.equal(
    afterValidUpdate?.updateTime,
    v2WriteTime,
    'Valid owner update must NOT be written back by onShareDocumentWrite (strictly 1 trigger run)'
  )

  // ------------------------------------------------------------------
  // 3. createInviteToken & redeemInviteToken (callables)
  // ------------------------------------------------------------------
  // 3a. Unauthorized attacker cannot create invite token
  const atkInvSig = await signPayload(attacker.privateKey, `${docId}:create_invite`)
  const atkInviteRes = await callFunction('createInviteToken', {
    docId,
    ownerPublicKey: attacker.publicKeyBase64,
    signature: atkInvSig
  })
  assert.equal(atkInviteRes.ok, false, 'Unauthorized attacker must not create invite tokens')

  // 3b. Owner creates single-use invite token
  const ownerInvSig = await signPayload(owner.privateKey, `${docId}:create_invite`)
  const inviteRes = await callFunction('createInviteToken', {
    docId,
    ownerPublicKey: owner.publicKeyBase64,
    signature: ownerInvSig
  })
  assert.equal(inviteRes.ok, true, `Expected createInviteToken to succeed: ${JSON.stringify(inviteRes.json)}`)
  const token = inviteRes.json?.result?.token
  assert.ok(token && token.startsWith('inv_'), `Expected inv_ token, got ${token}`)

  // 3c. coEditor redeems token -> added to allowedPublicKeys & token marked used=true
  const redeemRes = await callFunction('redeemInviteToken', {
    docId,
    token,
    recipientPublicKey: coEditor.publicKeyBase64
  })
  assert.equal(redeemRes.ok, true, `Expected redeemInviteToken to succeed: ${JSON.stringify(redeemRes.json)}`)

  const inviteDoc = await getFirestoreDoc(`job_invites/${token}`)
  assert.equal(inviteDoc?.fields?.used?.booleanValue, true, 'Redeemed invite token must be marked used=true')

  // 3d. Replaying the same single-use invite token fails
  const replayRes = await callFunction('redeemInviteToken', {
    docId,
    token,
    recipientPublicKey: attacker.publicKeyBase64
  })
  assert.equal(replayRes.ok, false, 'Replaying an already-used invite token must fail')

  // 3e. coEditor can now write an authorized update via verifyAndWriteShare!
  const cipherV3 = 'ENC:v3_coeditor_authorized_update'
  const hashV3 = 'hash_v3'
  const sigV3 = await signPayload(coEditor.privateKey, `${docId}:${cipherV3}:${hashV3}`)
  const coEditWrite = await callFunction('verifyAndWriteShare', {
    docId,
    ciphertext: cipherV3,
    hashOfdata: hashV3,
    writerPublicKey: coEditor.publicKeyBase64,
    signature: sigV3
  })
  assert.equal(coEditWrite.ok, true, `Authorized coEditor write failed: ${JSON.stringify(coEditWrite.json)}`)
  const docV3 = await getFirestoreDoc(`shared_jobs/${docId}`)
  assert.equal(docV3?.fields?.ciphertext?.stringValue, cipherV3)

  // ------------------------------------------------------------------
  // 4. verifyAndWriteChatMessage (callable)
  // ------------------------------------------------------------------
  const msgId1 = 'msg_coeditor_1'
  const msgCipher1 = 'ENC:hello_from_coeditor'
  const msgSig1 = await signPayload(coEditor.privateKey, `${docId}:${msgId1}:${msgCipher1}`)

  // 4a. Reject unauthorized attacker chat message
  const atkMsgSig = await signPayload(attacker.privateKey, `${docId}:msg_atk:ENC:spam`)
  const atkChatRes = await callFunction('verifyAndWriteChatMessage', {
    docId,
    msgId: 'msg_atk',
    ciphertext: 'ENC:spam',
    writerPublicKey: attacker.publicKeyBase64,
    signature: atkMsgSig
  })
  assert.equal(atkChatRes.ok, false, 'Unauthorized attacker chat write must fail')

  // 4b. Accept authorized coEditor chat message
  const okChatRes = await callFunction('verifyAndWriteChatMessage', {
    docId,
    msgId: msgId1,
    ciphertext: msgCipher1,
    writerPublicKey: coEditor.publicKeyBase64,
    signature: msgSig1
  })
  assert.equal(okChatRes.ok, true, `Expected coEditor chat write to succeed: ${JSON.stringify(okChatRes.json)}`)
  const chatDoc1 = await getFirestoreDoc(`job_chats/${docId}/messages/${msgId1}`)
  assert.equal(chatDoc1?.fields?.ciphertext?.stringValue, msgCipher1)

  // ------------------------------------------------------------------
  // 5. onHabitChatMessageWrite trigger on `job_chats/{docId}/messages/{msgId}`
  // ------------------------------------------------------------------
  // 5a. Direct forged chat message write is automatically DELETED by trigger
  const badMsgId = 'msg_forged_trigger'
  await writeFirestoreDocAdmin(`job_chats/${docId}/messages/${badMsgId}`, {
    docId: { stringValue: docId },
    msgId: { stringValue: badMsgId },
    ciphertext: { stringValue: 'ENC:forged_msg' },
    writerPublicKey: { stringValue: owner.publicKeyBase64 },
    signature: { stringValue: Buffer.from('bad-sig').toString('base64') }
  })
  await waitForCondition(async () => {
    const doc = await getFirestoreDoc(`job_chats/${docId}/messages/${badMsgId}`)
    return doc === null
  }, 'onHabitChatMessageWrite to delete forged chat message')

  // 5b. Direct unauthorized attacker-signed chat message is automatically DELETED by trigger
  const unauthMsgId = 'msg_unauth_trigger'
  const unauthSig = await signPayload(attacker.privateKey, `${docId}:${unauthMsgId}:ENC:unauth`)
  await writeFirestoreDocAdmin(`job_chats/${docId}/messages/${unauthMsgId}`, {
    docId: { stringValue: docId },
    msgId: { stringValue: unauthMsgId },
    ciphertext: { stringValue: 'ENC:unauth' },
    writerPublicKey: { stringValue: attacker.publicKeyBase64 },
    signature: { stringValue: unauthSig }
  })
  await waitForCondition(async () => {
    const doc = await getFirestoreDoc(`job_chats/${docId}/messages/${unauthMsgId}`)
    return doc === null
  }, 'onHabitChatMessageWrite to delete unauthorized attacker chat message')

  // 5c. Direct valid owner-signed chat message is verified, KEPT, and runs strictly once (0 write-backs)
  const goodMsgId = 'msg_owner_valid_trigger'
  const goodMsgCipher = 'ENC:valid_owner_chat'
  const goodMsgSig = await signPayload(owner.privateKey, `${docId}:${goodMsgId}:${goodMsgCipher}`)
  const goodMsgWrite = await writeFirestoreDocAdmin(`job_chats/${docId}/messages/${goodMsgId}`, {
    docId: { stringValue: docId },
    msgId: { stringValue: goodMsgId },
    ciphertext: { stringValue: goodMsgCipher },
    writerPublicKey: { stringValue: owner.publicKeyBase64 },
    signature: { stringValue: goodMsgSig }
  })
  const goodMsgUpdateTime = goodMsgWrite.updateTime
  await new Promise((r) => setTimeout(r, 900))
  const keptMsg = await getFirestoreDoc(`job_chats/${docId}/messages/${goodMsgId}`)
  assert.equal(
    keptMsg?.fields?.ciphertext?.stringValue,
    goodMsgCipher,
    'Valid owner-signed chat message must be preserved'
  )
  assert.equal(
    keptMsg?.updateTime,
    goodMsgUpdateTime,
    'Valid chat message must NOT be modified by onHabitChatMessageWrite (strictly 1 trigger run)'
  )

  // ------------------------------------------------------------------
  // 6. ANTI-LOOP & SINGLE-EXECUTION REGRESSION TESTS
  // ------------------------------------------------------------------
  // 6a. Owner-Hijack Ping-Pong Loop Prevention:
  //     Attacker overwrites ownerPublicKey + allowedPublicKeys + writerPublicKey with attacker's
  //     own valid signature. Without the server-only rollback guard, Run 1 restores Owner and
  //     Run 2 rejects Owner against Attacker's beforeData, ping-ponging forever!
  const hijackDocId = 'fn_hijack_' + Math.random().toString(36).slice(2, 8)
  const origCipher = 'ENC:owner_original_safe_payload'
  const origHash = 'hash_orig'
  const origSig = await signPayload(owner.privateKey, `${hijackDocId}:${origCipher}:${origHash}`)
  const createHijackDoc = await callFunction('verifyAndWriteShare', {
    docId: hijackDocId,
    ciphertext: origCipher,
    hashOfdata: origHash,
    writerPublicKey: owner.publicKeyBase64,
    ownerPublicKey: owner.publicKeyBase64,
    signature: origSig
  })
  assert.equal(createHijackDoc.ok, true, 'Failed to create baseline doc for owner-hijack test')

  const hijackCipher = 'ENC:attacker_hijacked_owner'
  const hijackHash = 'hash_hijack'
  const hijackSig = await signPayload(
    attacker.privateKey,
    `${hijackDocId}:${hijackCipher}:${hijackHash}`
  )
  await writeFirestoreDocAdmin(`shared_jobs/${hijackDocId}`, {
    ciphertext: { stringValue: hijackCipher },
    hashOfdata: { stringValue: hijackHash },
    writerPublicKey: { stringValue: attacker.publicKeyBase64 },
    ownerPublicKey: { stringValue: attacker.publicKeyBase64 },
    signature: { stringValue: hijackSig },
    allowedPublicKeys: {
      arrayValue: { values: [{ stringValue: attacker.publicKeyBase64 }] }
    }
  })

  // Wait for single rollback back to owner
  const rolledBackDoc = await waitForCondition(async () => {
    const d = await getFirestoreDoc(`shared_jobs/${hijackDocId}`)
    return d?.fields?.ciphertext?.stringValue === origCipher ? d : null
  }, 'onShareDocumentWrite to roll back owner-hijack attempt')
  const rollbackUpdateTime = rolledBackDoc.updateTime

  // Wait 1.5s and verify ZERO ping-pong oscillation and exactly 1 rollback recorded
  await new Promise((r) => setTimeout(r, 1500))
  const settledHijackDoc = await getFirestoreDoc(`shared_jobs/${hijackDocId}`)
  assert.equal(
    settledHijackDoc?.fields?.ciphertext?.stringValue,
    origCipher,
    'Owner-hijack rollback must stay settled on original owner payload (no ping-pong)'
  )
  assert.equal(
    settledHijackDoc?.fields?.ownerPublicKey?.stringValue,
    owner.publicKeyBase64,
    'Owner public key must remain restored'
  )
  assert.equal(
    settledHijackDoc?.updateTime,
    rollbackUpdateTime,
    'No additional writes may occur after rollback completes (loop prevented)'
  )
  const hijackGuard = await getFirestoreDoc(`_function_guards/share_${hijackDocId}`)
  assert.equal(
    Number(hijackGuard?.fields?.totalRollbacks?.integerValue || 0),
    1,
    'Owner-hijack test must record exactly 1 rollback (proving no loop)'
  )
  assert.equal(
    hijackGuard?.fields?.pendingRollback,
    undefined,
    'Pending rollback token must be consumed on follow-up trigger'
  )

  // 6b. Client CANNOT read or forge `_function_guards` (enforced by firestore.rules default deny)
  const unauthGuardRead = await fetch(
    `${FIRESTORE_BASE}/_function_guards/share_${hijackDocId}`
  )
  assert.equal(
    unauthGuardRead.status,
    403,
    'Clients must be denied (403) reading _function_guards'
  )
  const unauthGuardWrite = await fetch(
    `${FIRESTORE_BASE}/_function_guards/share_${hijackDocId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { spoofed: { booleanValue: true } } })
    }
  )
  assert.equal(
    unauthGuardWrite.status,
    403,
    'Clients must be denied (403) writing _function_guards'
  )

  // 6c. Invalid Newly-Created Document Delete-Recreate Loop Prevention:
  //     Without Layer 1 self-validation, deleting an invalid new doc fires onWrite(after=null, before=invalid)
  //     which used to RE-CREATE the invalid doc in an infinite delete <-> recreate loop!
  const badNewDocId = 'fn_bad_new_' + Math.random().toString(36).slice(2, 8)
  await writeFirestoreDocAdmin(`shared_jobs/${badNewDocId}`, {
    ciphertext: { stringValue: 'ENC:forged_new_doc' },
    hashOfdata: { stringValue: 'bad' },
    writerPublicKey: { stringValue: attacker.publicKeyBase64 },
    ownerPublicKey: { stringValue: attacker.publicKeyBase64 },
    signature: { stringValue: Buffer.from('forged-sig').toString('base64') }
  })
  await waitForCondition(async () => {
    const d = await getFirestoreDoc(`shared_jobs/${badNewDocId}`)
    return d === null
  }, 'onShareDocumentWrite to delete invalid newly-created document')

  await new Promise((r) => setTimeout(r, 1500))
  const stillDeleted = await getFirestoreDoc(`shared_jobs/${badNewDocId}`)
  assert.equal(
    stillDeleted,
    null,
    'Deleted invalid new document must NEVER be re-created (no delete<->recreate loop)'
  )
  const badNewGuard = await getFirestoreDoc(`_function_guards/share_${badNewDocId}`)
  assert.equal(
    Number(badNewGuard?.fields?.totalDeletes?.integerValue || 0),
    1,
    'Invalid new document must be deleted exactly once'
  )
  assert.equal(
    Number(badNewGuard?.fields?.totalRollbacks?.integerValue || 0),
    0,
    'Invalid new document must never trigger a rollback recreation'
  )

  // 6d. Unsigned newly-created shared_jobs doc (empty/missing signature & writerPublicKey):
  //     1) Blocked at rules layer (403) for empty strings
  //     2) Deleted strictly once by onShareDocumentCreate if written via admin (zero loop)
  const unsignedDocId = 'fn_unsigned_' + Math.random().toString(36).slice(2, 8)
  const emptySigCreateRes = await fetch(`${FIRESTORE_BASE}/shared_jobs/${unsignedDocId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        ciphertext: { stringValue: 'ENC:unsigned_empty_sig_bypass' },
        writerPublicKey: { stringValue: '' },
        ownerPublicKey: { stringValue: '' },
        signature: { stringValue: '' }
      }
    })
  })
  assert.equal(
    emptySigCreateRes.status,
    403,
    'firestore.rules must reject empty-string signature/writerPublicKey on shared_jobs create'
  )

  await writeFirestoreDocAdmin(`shared_jobs/${unsignedDocId}`, {
    ciphertext: { stringValue: 'ENC:admin_unsigned_doc' }
  })
  await waitForCondition(async () => {
    const d = await getFirestoreDoc(`shared_jobs/${unsignedDocId}`)
    return d === null
  }, 'onShareDocumentCreate to delete completely unsigned shared_jobs document')
  await new Promise((r) => setTimeout(r, 1200))
  assert.equal(
    await getFirestoreDoc(`shared_jobs/${unsignedDocId}`),
    null,
    'Deleted unsigned shared_jobs document must stay deleted (no recursion)'
  )
  const unsignedGuard = await getFirestoreDoc(`_function_guards/share_${unsignedDocId}`)
  assert.equal(
    Number(unsignedGuard?.fields?.totalDeletes?.integerValue || 0),
    1,
    'Unsigned shared_jobs create must be deleted exactly once'
  )

  // 6e. Authorized co-editor trying to hijack ownerPublicKey with a valid co-editor signature
  //     must be rolled back strictly once with zero ping-pong loop!
  const coHijackCipher = 'ENC:coeditor_owner_hijack'
  const coHijackHash = 'hash_cohijack'
  const coHijackSig = await signPayload(
    coEditor.privateKey,
    `${docId}:${coHijackCipher}:${coHijackHash}`
  )
  await writeFirestoreDocAdmin(`shared_jobs/${docId}`, {
    ciphertext: { stringValue: coHijackCipher },
    hashOfdata: { stringValue: coHijackHash },
    writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
    ownerPublicKey: { stringValue: coEditor.publicKeyBase64 },
    signature: { stringValue: coHijackSig },
    allowedPublicKeys: {
      arrayValue: {
        values: [
          { stringValue: owner.publicKeyBase64 },
          { stringValue: coEditor.publicKeyBase64 }
        ]
      }
    }
  })
  await waitForCondition(async () => {
    const d = await getFirestoreDoc(`shared_jobs/${docId}`)
    return (
      d?.fields?.ownerPublicKey?.stringValue === owner.publicKeyBase64 &&
      d?.fields?.ciphertext?.stringValue === cipherV3
    )
  }, 'onShareDocumentWrite to revert co-editor ownerPublicKey hijack back to owner')
  await new Promise((r) => setTimeout(r, 1200))
  const settledCoHijack = await getFirestoreDoc(`shared_jobs/${docId}`)
  assert.equal(
    settledCoHijack?.fields?.ownerPublicKey?.stringValue,
    owner.publicKeyBase64,
    'Owner public key must remain unchanged after co-editor hijack rollback'
  )

  // 6f. Plaintext (non-ENC:) chat message rejected by rules, callable, and onCreate trigger
  const plainChatMsgId = 'msg_plaintext_reject'
  const plainChatSig = await signPayload(
    owner.privateKey,
    `${docId}:${plainChatMsgId}:plaintext_not_encrypted`
  )
  const plainRuleRes = await fetch(
    `${FIRESTORE_BASE}/job_chats/${docId}/messages/${plainChatMsgId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          docId: { stringValue: docId },
          msgId: { stringValue: plainChatMsgId },
          ciphertext: { stringValue: 'plaintext_not_encrypted' },
          writerPublicKey: { stringValue: owner.publicKeyBase64 },
          signature: { stringValue: plainChatSig }
        }
      })
    }
  )
  assert.equal(
    plainRuleRes.status,
    403,
    'firestore.rules must block non-ENC: plaintext chat message writes'
  )

  const plainCallableRes = await callFunction('verifyAndWriteChatMessage', {
    docId,
    msgId: plainChatMsgId,
    ciphertext: 'plaintext_not_encrypted',
    writerPublicKey: owner.publicKeyBase64,
    signature: plainChatSig
  })
  assert.equal(
    plainCallableRes.ok,
    false,
    'verifyAndWriteChatMessage must reject non-ENC: plaintext chat payloads'
  )

  await writeFirestoreDocAdmin(`job_chats/${docId}/messages/${plainChatMsgId}`, {
    docId: { stringValue: docId },
    msgId: { stringValue: plainChatMsgId },
    ciphertext: { stringValue: 'plaintext_not_encrypted' },
    writerPublicKey: { stringValue: owner.publicKeyBase64 },
    signature: { stringValue: plainChatSig }
  })
  await waitForCondition(async () => {
    const d = await getFirestoreDoc(`job_chats/${docId}/messages/${plainChatMsgId}`)
    return d === null
  }, 'onHabitChatMessageWrite to delete non-ENC: plaintext chat message')

  // ------------------------------------------------------------------
  // 7. ZERO-KNOWLEDGE 3-CUSTOMER BACK-AND-FORTH SHOP VERIFICATION
  // ------------------------------------------------------------------
  const shopOwner = await generateEcdsaKeyPair()
  const cust1 = await generateEcdsaKeyPair()
  const cust2 = await generateEcdsaKeyPair()
  const cust3 = await generateEcdsaKeyPair()
  const verifyShopId = 'shop_verify_' + Math.random().toString(36).slice(2, 8)

  // 7a. Client CANNOT forge verifiedShop=true or verifiedCustomerCount=3 on create
  const forgeCreateRes = await fetch(`${FIRESTORE_BASE}/shop_public/${verifyShopId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        shopId: { stringValue: verifyShopId },
        shopName: { stringValue: 'Camden Green Tick Shop' },
        ownerPublicKey: { stringValue: shopOwner.publicKeyBase64 },
        signature: { stringValue: 'sig_initial' },
        verifiedShop: { booleanValue: true },
        verifiedCustomerCount: { integerValue: '3' }
      }
    })
  })
  assert.equal(
    forgeCreateRes.status,
    403,
    'firestore.rules must block client forging verifiedShop=true on shop_public create'
  )

  // 7b. Legitimate shop creation (without verifiedShop / verifiedCustomerCount) succeeds
  const legitCreateRes = await fetch(`${FIRESTORE_BASE}/shop_public/${verifyShopId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        shopId: { stringValue: verifyShopId },
        shopName: { stringValue: 'Camden Green Tick Shop' },
        ownerPublicKey: { stringValue: shopOwner.publicKeyBase64 },
        signature: { stringValue: 'sig_initial' }
      }
    })
  })
  assert.equal(
    legitCreateRes.ok,
    true,
    `Legitimate client shop_public create should succeed, got ${legitCreateRes.status}`
  )

  // 7c. Client CANNOT forge verifiedShop=true on update either
  const forgeUpdateRes = await fetch(
    `${FIRESTORE_BASE}/shop_public/${verifyShopId}?updateMask.fieldPaths=verifiedShop&updateMask.fieldPaths=verifiedCustomerCount`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          verifiedShop: { booleanValue: true },
          verifiedCustomerCount: { integerValue: '3' }
        }
      })
    }
  )
  assert.equal(
    forgeUpdateRes.status,
    403,
    'firestore.rules must block client forging verifiedShop=true on shop_public update'
  )

  // Helper to create a shared job between shopOwner & customer and send signed chat messages
  async function createShopCustomerJob(jobDocId, customerKeyPair) {
    const c = `ENC:job_${jobDocId}`
    const h = `hash_${jobDocId}`
    const s = await signPayload(shopOwner.privateKey, `${jobDocId}:${c}:${h}`)
    const w = await callFunction('verifyAndWriteShare', {
      docId: jobDocId,
      ciphertext: c,
      hashOfdata: h,
      writerPublicKey: shopOwner.publicKeyBase64,
      ownerPublicKey: shopOwner.publicKeyBase64,
      signature: s
    })
    assert.equal(w.ok, true, `Failed to create shared job ${jobDocId}`)
    const invSig = await signPayload(shopOwner.privateKey, `${jobDocId}:create_invite`)
    const inv = await callFunction('createInviteToken', {
      docId: jobDocId,
      ownerPublicKey: shopOwner.publicKeyBase64,
      signature: invSig
    })
    assert.equal(inv.ok, true, `Failed to create invite for ${jobDocId}`)
    const red = await callFunction('redeemInviteToken', {
      docId: jobDocId,
      token: inv.json.result.token,
      recipientPublicKey: customerKeyPair.publicKeyBase64
    })
    assert.equal(red.ok, true, `Failed to redeem invite for ${jobDocId}`)
  }

  async function sendSignedChat(jobDocId, msgId, senderKeyPair, cipherText) {
    const sig = await signPayload(senderKeyPair.privateKey, `${jobDocId}:${msgId}:${cipherText}`)
    const res = await callFunction('verifyAndWriteChatMessage', {
      docId: jobDocId,
      msgId,
      ciphertext: cipherText,
      writerPublicKey: senderKeyPair.publicKeyBase64,
      signature: sig
    })
    assert.equal(res.ok, true, `Failed to send signed chat ${msgId} on ${jobDocId}: ${JSON.stringify(res.json)}`)
  }

  // 7d. Customer 1 sends a ONE-WAY message (no reply from shop yet) -> must stay at 0 (not back-and-forth)
  const jobC1a = `vjob_c1a_${Math.random().toString(36).slice(2, 7)}`
  await createShopCustomerJob(jobC1a, cust1)
  await sendSignedChat(jobC1a, 'm1_cust1', cust1, 'ENC:hi_shop_can_you_fix_my_brake')
  await new Promise((r) => setTimeout(r, 900))
  const shopAfterOneWay = await getFirestoreDoc(`shop_public/${verifyShopId}`)
  assert.equal(
    Number(shopAfterOneWay?.fields?.verifiedCustomerCount?.integerValue || 0),
    0,
    'One-way chat without a reply must NOT increment verifiedCustomerCount'
  )
  assert.equal(
    Boolean(shopAfterOneWay?.fields?.verifiedShop?.booleanValue),
    false,
    'One-way chat must NOT mark shop as verified'
  )

  // 7e. Shop replies to Customer 1 -> back-and-forth! Count becomes 1, still NOT verified (< 3)
  await sendSignedChat(jobC1a, 'm2_shop', shopOwner, 'ENC:yes_bring_it_in_tomorrow')
  await waitForCondition(async () => {
    const d = await getFirestoreDoc(`shop_public/${verifyShopId}`)
    return Number(d?.fields?.verifiedCustomerCount?.integerValue || 0) === 1
  }, 'shop verifiedCustomerCount to become 1 after Customer 1 back-and-forth')
  const shopAfterC1 = await getFirestoreDoc(`shop_public/${verifyShopId}`)
  assert.equal(
    Boolean(shopAfterC1?.fields?.verifiedShop?.booleanValue),
    false,
    'Shop with only 1 customer must NOT be verified yet'
  )

  // 7f. Repeat back-and-forth with the SAME Customer 1 on a 2nd job -> deduplicated, stays 1!
  const jobC1b = `vjob_c1b_${Math.random().toString(36).slice(2, 7)}`
  await createShopCustomerJob(jobC1b, cust1)
  await sendSignedChat(jobC1b, 'm1_cust1_repeat', cust1, 'ENC:second_bike_tuneup')
  await sendSignedChat(jobC1b, 'm2_shop_repeat', shopOwner, 'ENC:sure_see_you_then')
  await new Promise((r) => setTimeout(r, 900))
  const shopAfterC1Repeat = await getFirestoreDoc(`shop_public/${verifyShopId}`)
  assert.equal(
    Number(shopAfterC1Repeat?.fields?.verifiedCustomerCount?.integerValue || 0),
    1,
    'Repeat back-and-forth with the same customer must be deduplicated (stay at 1)'
  )

  // 7g. Customer 2 back-and-forth -> count becomes 2, still NOT verified (< 3)
  const jobC2 = `vjob_c2_${Math.random().toString(36).slice(2, 7)}`
  await createShopCustomerJob(jobC2, cust2)
  await sendSignedChat(jobC2, 'm1_cust2', cust2, 'ENC:wheel_true_quote')
  await sendSignedChat(jobC2, 'm2_shop', shopOwner, 'ENC:20_pounds_ready_by_4pm')
  await waitForCondition(async () => {
    const d = await getFirestoreDoc(`shop_public/${verifyShopId}`)
    return Number(d?.fields?.verifiedCustomerCount?.integerValue || 0) === 2
  }, 'shop verifiedCustomerCount to become 2 after Customer 2 back-and-forth')
  const shopAfterC2 = await getFirestoreDoc(`shop_public/${verifyShopId}`)
  assert.equal(
    Boolean(shopAfterC2?.fields?.verifiedShop?.booleanValue),
    false,
    'Shop with 2 customers must NOT be verified yet'
  )

  // 7h. Customer 3 back-and-forth -> count reaches 3 -> verifiedShop becomes TRUE!
  const jobC3 = `vjob_c3_${Math.random().toString(36).slice(2, 7)}`
  await createShopCustomerJob(jobC3, cust3)
  await sendSignedChat(jobC3, 'm1_cust3', cust3, 'ENC:chain_replacement_today')
  await sendSignedChat(jobC3, 'm2_shop', shopOwner, 'ENC:yep_drop_it_off_anytime')
  await waitForCondition(async () => {
    const d = await getFirestoreDoc(`shop_public/${verifyShopId}`)
    return (
      Number(d?.fields?.verifiedCustomerCount?.integerValue || 0) === 3 &&
      d?.fields?.verifiedShop?.booleanValue === true
    )
  }, 'shop verifiedShop to become true once 3 distinct customers have had back-and-forth chats')

  // 7i. Client CANNOT read or tamper with `_shop_verification` (server-only collection)
  const unauthVerifyRead = await fetch(`${FIRESTORE_BASE}/_shop_verification/shop_${verifyShopId}`)
  assert.equal(unauthVerifyRead.status, 403, 'Clients must be denied (403) reading _shop_verification')

  // 7j. Shop owner can still re-publish shop_public fields (merge update) while preserving verifiedShop=true!
  const republishRes = await fetch(
    `${FIRESTORE_BASE}/shop_public/${verifyShopId}?updateMask.fieldPaths=shopId&updateMask.fieldPaths=shopName&updateMask.fieldPaths=ownerPublicKey&updateMask.fieldPaths=signature`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          shopId: { stringValue: verifyShopId },
          shopName: { stringValue: 'Camden Green Tick Shop Updated' },
          ownerPublicKey: { stringValue: shopOwner.publicKeyBase64 },
          signature: { stringValue: 'sig_updated' }
        }
      })
    }
  )
  assert.equal(
    republishRes.ok,
    true,
    `Shop merge re-publish after verification should succeed, got ${republishRes.status}`
  )
  const shopAfterRepublish = await getFirestoreDoc(`shop_public/${verifyShopId}`)
  assert.equal(
    shopAfterRepublish?.fields?.verifiedShop?.booleanValue,
    true,
    'verifiedShop=true must be preserved across shop re-publishes'
  )
  assert.equal(
    Number(shopAfterRepublish?.fields?.verifiedCustomerCount?.integerValue || 0),
    3,
    'verifiedCustomerCount=3 must be preserved across shop re-publishes'
  )

  // ------------------------------------------------------------------
  // 8. PRIVATE-KEY-VERIFIED DELETION OF PUBLIC SHOP DATA (`deletePublicShopShare`)
  // ------------------------------------------------------------------
  // 8a. Direct unauthenticated client DELETE on shop_public is blocked (403) by firestore.rules
  const directDeleteRes = await fetch(`${FIRESTORE_BASE}/shop_public/${verifyShopId}`, {
    method: 'DELETE'
  })
  assert.equal(
    directDeleteRes.status,
    403,
    'firestore.rules must block direct client DELETE on shop_public'
  )

  // 8b. Forged signature is rejected
  const nowTs = Date.now()
  const forgedDelRes = await callFunction('deletePublicShopShare', {
    shopId: verifyShopId,
    ownerPublicKey: shopOwner.publicKeyBase64,
    timestamp: nowTs,
    signature: Buffer.from('forged-delete-sig').toString('base64')
  })
  assert.equal(forgedDelRes.ok, false, 'Forged signature must be rejected by deletePublicShopShare')

  // 8c. Expired timestamp (> 5 min old) is rejected even with valid owner signature
  const staleTs = Date.now() - 10 * 60 * 1000
  const staleSig = await signPayload(
    shopOwner.privateKey,
    `delete_shop_public:${verifyShopId}:${staleTs}`
  )
  const staleDelRes = await callFunction('deletePublicShopShare', {
    shopId: verifyShopId,
    ownerPublicKey: shopOwner.publicKeyBase64,
    timestamp: staleTs,
    signature: staleSig
  })
  assert.equal(staleDelRes.ok, false, 'Expired timestamp must be rejected by deletePublicShopShare')

  // 8d. Valid signature from a DIFFERENT key (attacker) is rejected with permission-denied
  const atkDelTs = Date.now()
  const atkDelSig = await signPayload(
    attacker.privateKey,
    `delete_shop_public:${verifyShopId}:${atkDelTs}`
  )
  const atkDelRes = await callFunction('deletePublicShopShare', {
    shopId: verifyShopId,
    ownerPublicKey: attacker.publicKeyBase64,
    timestamp: atkDelTs,
    signature: atkDelSig
  })
  assert.equal(
    atkDelRes.ok,
    false,
    'Attacker without the shop private key must be rejected by deletePublicShopShare'
  )
  assert.ok(
    (await getFirestoreDoc(`shop_public/${verifyShopId}`)) !== null,
    'shop_public doc must still exist after rejected delete attempts'
  )

  // 8e. Valid signature from the shop owner's PRIVATE KEY deletes shop_public/{shopId}!
  const ownerDelTs = Date.now()
  const ownerDelSig = await signPayload(
    shopOwner.privateKey,
    `delete_shop_public:${verifyShopId}:${ownerDelTs}`
  )
  const ownerDelRes = await callFunction('deletePublicShopShare', {
    shopId: verifyShopId,
    ownerPublicKey: shopOwner.publicKeyBase64,
    timestamp: ownerDelTs,
    signature: ownerDelSig
  })
  assert.equal(
    ownerDelRes.ok,
    true,
    `Owner private-key deletePublicShopShare should succeed: ${JSON.stringify(ownerDelRes.json)}`
  )
  assert.equal(ownerDelRes.json?.result?.deleted, true)
  assert.equal(
    await getFirestoreDoc(`shop_public/${verifyShopId}`),
    null,
    'shop_public document must be deleted from Firestore once owner proves private key possession'
  )

  // ------------------------------------------------------------------
  // 9. >1 MiB CHUNKED CIPHERTEXT AGAINST REAL FIRESTORE 1,048,487-BYTE LIMIT,
  //    FIRESTORE RULES, AND onShareDocumentCreate CLOUD FUNCTION!
  // ------------------------------------------------------------------
  const { E2EE } = await import('../src/crypto.js')
  const { prepareFirestoreCiphertext, resolveFirestoreCiphertext } = await import(
    '../src/sync/firestoreChunking.js'
  )

  const makeRestDocRef = (relPath) => ({
    async get() {
      const d = await getFirestoreDoc(relPath)
      if (!d) return { exists: false, data: () => null }
      const flat = {}
      Object.entries(d.fields || {}).forEach(([k, v]) => {
        if (v.stringValue !== undefined) flat[k] = v.stringValue
        else if (v.booleanValue !== undefined) flat[k] = v.booleanValue
        else if (v.integerValue !== undefined) flat[k] = Number(v.integerValue)
        else if (v.arrayValue) {
          flat[k] = (v.arrayValue.values || []).map((x) => x.stringValue)
        }
      })
      return { exists: true, data: () => flat }
    },
    async set(obj) {
      const fields = {}
      Object.entries(obj || {}).forEach(([k, v]) => {
        if (typeof v === 'string') fields[k] = { stringValue: v }
        else if (typeof v === 'boolean') fields[k] = { booleanValue: v }
        else if (typeof v === 'number') fields[k] = { integerValue: String(Math.floor(v)) }
        else if (Array.isArray(v)) {
          fields[k] = { arrayValue: { values: v.map((x) => ({ stringValue: String(x) })) } }
        }
      })
      const res = await fetch(`${FIRESTORE_BASE}/${relPath}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields })
      })
      if (!res.ok) {
        const text = await res.text()
        throw new Error(`Firestore client PATCH ${relPath} failed (${res.status}): ${text}`)
      }
    },
    async delete() {
      await fetch(`${FIRESTORE_BASE}/${relPath}`, { method: 'DELETE' })
    },
    collection(subCol) {
      return {
        doc: (subId) => makeRestDocRef(`${relPath}/${subCol}/${subId}`)
      }
    }
  })

  // Generate ~1.2 MB incompressible random data -> ~1.6 MB ENC: ciphertext (> 1,048,487 byte limit!)
  const randomBigStr = (byteLen) => {
    const arr = new Uint8Array(byteLen)
    for (let i = 0; i < byteLen; i += 65536) {
      crypto.getRandomValues(arr.subarray(i, Math.min(i + 65536, byteLen)))
    }
    return Buffer.from(arr).toString('base64')
  }
  const bigPass = 'EmulatorChunkPass2026!'
  const hugePayload = {
    version: 3,
    profile: { shopName: 'Big Photo Cycles' },
    photo1: randomBigStr(600000),
    photo2: randomBigStr(600000)
  }
  const hugeCipher = await E2EE.encrypt(hugePayload, bigPass)
  assert.ok(
    hugeCipher.length > 1200000,
    `Expected incompressible ciphertext > 1.2 MB (got ${hugeCipher.length})`
  )

  // 9a. Sanity check: writing >1.2 MB directly into one Firestore field fails with 400 size error
  const oversizedRes = await fetch(`${FIRESTORE_BASE}/workshop_sync/OVERSIZED_DIRECT_TEST`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ fields: { ciphertext: { stringValue: hugeCipher } } })
  })
  assert.equal(oversizedRes.ok, false, 'Unchunked >1 MiB ciphertext must be rejected by Firestore')

  // 9b. Chunked ECDSA-signed workshop_sync write + read + device authorization + server chunk cleanup!
  const bigSyncCode = 'CHUNK_' + Math.random().toString(36).slice(2, 7).toUpperCase()
  const wsAuthHash = sha256Hex(`bikefix_workshop_sync:${bigSyncCode}:${bigPass}`)
  const wsDocRef = makeRestDocRef(`workshop_sync/${bigSyncCode}`)
  const wsPrepared = await prepareFirestoreCiphertext({
    docRef: wsDocRef,
    fullCiphertext: hugeCipher,
    passphrase: bigPass,
    dataHash: 'bighash123',
    E2EE,
    serverTs: Date.now(),
    signChunk: async (chunkId, chunkCipher) => ({
      writerPublicKey: owner.publicKeyBase64,
      signature: await signPayload(
        owner.privateKey,
        `workshop_sync:${bigSyncCode}:chunk:${chunkId}:${chunkCipher}`
      )
    })
  })
  assert.equal(wsPrepared.chunked, true)
  assert.ok(wsPrepared.chunkCount >= 3, 'Expected >= 3 chunks for >1.6 MB ciphertext')
  const wsParentSig = await signPayload(
    owner.privateKey,
    `workshop_sync:${bigSyncCode}:${wsPrepared.parentCiphertext}:bighash123`
  )
  await wsDocRef.set({
    ciphertext: wsPrepared.parentCiphertext,
    chunked: true,
    chunkPrefix: wsPrepared.chunkPrefix,
    chunkCount: wsPrepared.chunkCount,
    hashOfdata: 'bighash123',
    writerPublicKey: owner.publicKeyBase64,
    ownerPublicKey: owner.publicKeyBase64,
    allowedPublicKeys: [owner.publicKeyBase64],
    channelAuthHash: wsAuthHash,
    signature: wsParentSig,
    updatedAt: Date.now()
  })

  // Wait briefly so onWorkshopSyncCreate verifies the signed manifest (must NOT delete it!)
  await new Promise((r) => setTimeout(r, 700))
  const wsSnap = await wsDocRef.get()
  assert.equal(wsSnap.exists, true, 'onWorkshopSyncCreate must accept valid signed workshop_sync doc')

  // Plaintext chunk under workshop_sync/{code}/chunks MUST be blocked by firestore.rules (403)
  const badWsChunkRes = await fetch(
    `${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}/chunks/forged_plain`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { ciphertext: { stringValue: 'PLAINTEXT_NOT_ENC' } } })
    }
  )
  assert.equal(badWsChunkRes.status, 403, 'Plaintext chunk write must be blocked by firestore.rules')

  // Unauthorized attacker cannot overwrite workshop_sync/{code}, write chunks, OR delete chunks (403)!
  const atkWsSig = await signPayload(attacker.privateKey, `workshop_sync:${bigSyncCode}:ENC:evil:bad`)
  const atkWsWriteRes = await fetch(`${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        ciphertext: { stringValue: 'ENC:evil' },
        hashOfdata: { stringValue: 'bad' },
        writerPublicKey: { stringValue: attacker.publicKeyBase64 },
        ownerPublicKey: { stringValue: owner.publicKeyBase64 },
        signature: { stringValue: atkWsSig }
      }
    })
  })
  assert.equal(atkWsWriteRes.status, 403, 'Unauthorized attacker must be blocked (403) from overwriting workshop_sync')

  const atkWsDeleteChunkRes = await fetch(
    `${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}/chunks/${wsPrepared.chunkPrefix}_0`,
    { method: 'DELETE' }
  )
  assert.equal(
    atkWsDeleteChunkRes.status,
    403,
    'Unauthenticated client DELETE on workshop_sync chunks must be blocked (403)'
  )

  const wsResolved = await resolveFirestoreCiphertext({
    docRef: wsDocRef,
    parentCiphertext: wsSnap.data().ciphertext,
    passphrase: bigPass,
    E2EE
  })
  assert.equal(wsResolved.chunked, true)
  assert.equal(wsResolved.payload.profile.shopName, 'Big Photo Cycles')
  assert.equal(wsResolved.payload.photo1, hugePayload.photo1)
  assert.equal(wsResolved.payload.photo2, hugePayload.photo2)

  // authorizeWorkshopSyncDevice rejects wrong passphrase proof and accepts valid proof for coEditor!
  const wrongWsProof = sha256Hex(`bikefix_workshop_sync:${bigSyncCode}:WRONG_PASS`)
  const wrongWsAuthSig = await signPayload(
    coEditor.privateKey,
    `${bigSyncCode}:authorize_sync:${wrongWsProof}`
  )
  const wrongWsAuthRes = await callFunction('authorizeWorkshopSyncDevice', {
    syncCode: bigSyncCode,
    authProof: wrongWsProof,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: wrongWsAuthSig
  })
  assert.equal(wrongWsAuthRes.ok, false, 'authorizeWorkshopSyncDevice must reject wrong passphrase proof')

  const validWsAuthSig = await signPayload(
    coEditor.privateKey,
    `${bigSyncCode}:authorize_sync:${wsAuthHash}`
  )
  const validWsAuthRes = await callFunction('authorizeWorkshopSyncDevice', {
    syncCode: bigSyncCode,
    authProof: wsAuthHash,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: validWsAuthSig
  })
  assert.equal(validWsAuthRes.ok, true, 'authorizeWorkshopSyncDevice should authorize paired device')

  // Authorized coEditor updates workshop_sync back to inline -> onWorkshopSyncWrite cleans up superseded chunks!
  const smallWsCipher = await E2EE.encrypt({ profile: { shopName: 'Inline After Chunked' } }, bigPass)
  const smallWsSig = await signPayload(
    coEditor.privateKey,
    `workshop_sync:${bigSyncCode}:${smallWsCipher}:smallhash1`
  )
  const coEditorWsPatch = await fetch(
    `${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=chunked&updateMask.fieldPaths=chunkPrefix&updateMask.fieldPaths=chunkCount&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: smallWsCipher },
          chunked: { booleanValue: false },
          chunkPrefix: { stringValue: '' },
          chunkCount: { integerValue: '0' },
          hashOfdata: { stringValue: 'smallhash1' },
          writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
          signature: { stringValue: smallWsSig }
        }
      })
    }
  )
  assert.equal(coEditorWsPatch.ok, true, `Authorized paired device should update workshop_sync: ${await coEditorWsPatch.text()}`)
  await waitForCondition(async () => {
    const oldChunk = await getFirestoreDoc(
      `workshop_sync/${bigSyncCode}/chunks/${wsPrepared.chunkPrefix}_0`
    )
    return oldChunk === null
  }, 'onWorkshopSyncWrite to clean up superseded workshop_sync chunks server-side')

  // 9c. Chunked signed shared_jobs + allowedPublicKeys lock + chatPublicKeys separation + server chunk cleanup!
  const bigShareId = 'big_share_' + Math.random().toString(36).slice(2, 8)
  const bigEditorSecret = 'EditorOnlySecret999!'
  const bigChatAuthHash = sha256Hex(`bikefix_chat_auth:${bigShareId}:${bigPass}`)
  const bigEditorAuthHash = sha256Hex(`bikefix_editor_auth:${bigShareId}:${bigEditorSecret}`)
  const sjDocRef = makeRestDocRef(`shared_jobs/${bigShareId}`)
  const sjPrepared = await prepareFirestoreCiphertext({
    docRef: sjDocRef,
    fullCiphertext: hugeCipher,
    passphrase: bigPass,
    dataHash: 'bigsharehash',
    E2EE,
    serverTs: Date.now(),
    signChunk: async (chunkId, chunkCipher) => ({
      writerPublicKey: owner.publicKeyBase64,
      signature: await signPayload(owner.privateKey, `${bigShareId}:chunk:${chunkId}:${chunkCipher}`)
    })
  })
  const sjSig = await signPayload(
    owner.privateKey,
    `${bigShareId}:${sjPrepared.parentCiphertext}:bigsharehash`
  )
  await sjDocRef.set({
    ciphertext: sjPrepared.parentCiphertext,
    chunked: true,
    chunkPrefix: sjPrepared.chunkPrefix,
    chunkCount: sjPrepared.chunkCount,
    hashOfdata: 'bigsharehash',
    writerPublicKey: owner.publicKeyBase64,
    ownerPublicKey: owner.publicKeyBase64,
    allowedPublicKeys: [owner.publicKeyBase64],
    chatAuthHash: bigChatAuthHash,
    editorAuthHash: bigEditorAuthHash,
    signature: sjSig,
    updatedAt: Date.now()
  })

  // Wait briefly so onShareDocumentCreate finishes verifying the signed manifest (must NOT delete it!)
  await new Promise((r) => setTimeout(r, 800))
  const sjSnap = await sjDocRef.get()
  assert.equal(sjSnap.exists, true, 'onShareDocumentCreate must accept valid signed chunked shared_jobs manifest')

  // Attacker trying to self-append their key to allowedPublicKeys via merge PATCH MUST be blocked (403)!
  const selfAppendAllowedRes = await fetch(
    `${FIRESTORE_BASE}/shared_jobs/${bigShareId}?updateMask.fieldPaths=allowedPublicKeys`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          allowedPublicKeys: {
            arrayValue: {
              values: [
                { stringValue: owner.publicKeyBase64 },
                { stringValue: attacker.publicKeyBase64 }
              ]
            }
          }
        }
      })
    }
  )
  assert.equal(
    selfAppendAllowedRes.status,
    403,
    'Self-appending to shared_jobs allowedPublicKeys via merge PATCH must be blocked (403)'
  )

  // Attacker trying to mutate chatPublicKeys directly MUST be blocked (403)!
  const selfAppendChatRes = await fetch(
    `${FIRESTORE_BASE}/shared_jobs/${bigShareId}?updateMask.fieldPaths=chatPublicKeys`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          chatPublicKeys: {
            arrayValue: { values: [{ stringValue: attacker.publicKeyBase64 }] }
          }
        }
      })
    }
  )
  assert.equal(
    selfAppendChatRes.status,
    403,
    'Direct client write to shared_jobs chatPublicKeys must be blocked (403)'
  )

  // Read-only customer joins chat via registerSharedJobParticipant(mode: 'chat') with share password proof:
  // Customer CAN send verified chat messages, CANNOT escalate to editor with chat proof, and CANNOT edit shared_jobs!
  const roCustomer = await generateEcdsaKeyPair()
  const wrongEditorEscSig = await signPayload(
    roCustomer.privateKey,
    `${bigShareId}:register_editor:${bigChatAuthHash}`
  )
  const escRes = await callFunction('registerSharedJobParticipant', {
    docId: bigShareId,
    mode: 'editor',
    authProof: bigChatAuthHash,
    participantPublicKey: roCustomer.publicKeyBase64,
    signature: wrongEditorEscSig
  })
  assert.equal(escRes.ok, false, 'Chat password proof must NOT grant editor privileges')

  const validChatRegSig = await signPayload(
    roCustomer.privateKey,
    `${bigShareId}:register_chat:${bigChatAuthHash}`
  )
  const chatRegRes = await callFunction('registerSharedJobParticipant', {
    docId: bigShareId,
    mode: 'chat',
    authProof: bigChatAuthHash,
    participantPublicKey: roCustomer.publicKeyBase64,
    signature: validChatRegSig
  })
  assert.equal(chatRegRes.ok, true, 'Valid chat password proof should register customer in chatPublicKeys')

  // Customer sends a verified chat message -> kept by onHabitChatMessageWrite!
  const roMsgId = 'msg_ro_cust_' + Date.now()
  const roMsgCipher = 'ENC:customer_chat_hello'
  const roMsgSig = await signPayload(roCustomer.privateKey, `${bigShareId}:${roMsgId}:${roMsgCipher}`)
  const roMsgRes = await callFunction('verifyAndWriteChatMessage', {
    docId: bigShareId,
    msgId: roMsgId,
    ciphertext: roMsgCipher,
    writerPublicKey: roCustomer.publicKeyBase64,
    signature: roMsgSig
  })
  assert.equal(roMsgRes.ok, true, 'Chat-registered customer should be able to send encrypted chat messages')

  // Customer STILL cannot modify shared_jobs/{bigShareId} (403 — only in chatPublicKeys, not allowedPublicKeys!)
  const roEditSig = await signPayload(roCustomer.privateKey, `${bigShareId}:ENC:zero_price:h0`)
  const roEditRes = await fetch(
    `${FIRESTORE_BASE}/shared_jobs/${bigShareId}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: 'ENC:zero_price' },
          hashOfdata: { stringValue: 'h0' },
          writerPublicKey: { stringValue: roCustomer.publicKeyBase64 },
          signature: { stringValue: roEditSig }
        }
      })
    }
  )
  assert.equal(roEditRes.status, 403, 'Read-only chat customer must be blocked (403) from editing shared_jobs')

  // Unauthorized attacker cannot write chunks under shared_jobs/{docId}/chunks/* (403)
  const atkChunkSig = await signPayload(attacker.privateKey, `${bigShareId}:chunk:evil:ENC:bad`)
  const atkChunkRes = await fetch(`${FIRESTORE_BASE}/shared_jobs/${bigShareId}/chunks/evil`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        ciphertext: { stringValue: 'ENC:bad' },
        writerPublicKey: { stringValue: attacker.publicKeyBase64 },
        signature: { stringValue: atkChunkSig }
      }
    })
  })
  assert.equal(
    atkChunkRes.status,
    403,
    'Unauthorized attacker must be blocked (403) from writing shared_jobs chunks'
  )

  const sjResolved = await resolveFirestoreCiphertext({
    docRef: sjDocRef,
    parentCiphertext: sjSnap.data().ciphertext,
    passphrase: bigPass,
    E2EE
  })
  assert.equal(sjResolved.chunked, true)
  assert.equal(sjResolved.payload.photo1, hugePayload.photo1)
  assert.equal(sjResolved.payload.photo2, hugePayload.photo2)

  // Editor joins via registerSharedJobParticipant(mode: 'editor') with separate editorAuthHash,
  // updates shared_jobs back to inline -> onShareDocumentWrite cleans up superseded shared_jobs chunks!
  const editorRegSig = await signPayload(
    coEditor.privateKey,
    `${bigShareId}:register_editor:${bigEditorAuthHash}`
  )
  const editorRegRes = await callFunction('registerSharedJobParticipant', {
    docId: bigShareId,
    mode: 'editor',
    authProof: bigEditorAuthHash,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: editorRegSig
  })
  assert.equal(editorRegRes.ok, true, 'Valid editor secret proof should register editor in allowedPublicKeys')

  const smallSjCipher = await E2EE.encrypt({ name: 'Inline Shared Job v2' }, bigPass)
  const smallSjSig = await signPayload(
    coEditor.privateKey,
    `${bigShareId}:${smallSjCipher}:smallsjhash`
  )
  const editorSjPatch = await fetch(
    `${FIRESTORE_BASE}/shared_jobs/${bigShareId}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=chunked&updateMask.fieldPaths=chunkPrefix&updateMask.fieldPaths=chunkCount&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: smallSjCipher },
          chunked: { booleanValue: false },
          chunkPrefix: { stringValue: '' },
          chunkCount: { integerValue: '0' },
          hashOfdata: { stringValue: 'smallsjhash' },
          writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
          signature: { stringValue: smallSjSig }
        }
      })
    }
  )
  assert.equal(editorSjPatch.ok, true, `Registered editor should update shared_jobs: ${await editorSjPatch.text()}`)
  await waitForCondition(async () => {
    const oldSjChunk = await getFirestoreDoc(
      `shared_jobs/${bigShareId}/chunks/${sjPrepared.chunkPrefix}_0`
    )
    return oldSjChunk === null
  }, 'onShareDocumentWrite to clean up superseded shared_jobs chunks server-side')

  // 9d. Chunked shop_public/{shopId}/chunks rules, onPublicShopWrite cleanup, & deletePublicShopShare cleanup!
  const chunkedPubShopId = 'shop_chunked_pub_' + Math.random().toString(36).slice(2, 7)
  const chunkedPubOwner = await generateEcdsaKeyPair()
  const pubChunkSig = await signPayload(
    chunkedPubOwner.privateKey,
    `shop_public_chunk:${chunkedPubShopId}:pub_1:0:{}`
  )
  const pubChunkDocRef = makeRestDocRef(`shop_public/${chunkedPubShopId}/chunks/pub_1_0`)
  await pubChunkDocRef.set({
    shopId: chunkedPubShopId,
    ownerPublicKey: chunkedPubOwner.publicKeyBase64,
    chunkPrefix: 'pub_1',
    index: 0,
    total: 1,
    data: JSON.stringify({ pages: [], publicParts: [] }),
    signature: pubChunkSig,
    updatedAt: Date.now()
  })
  const pubParentSig = await signPayload(
    chunkedPubOwner.privateKey,
    `shop_public_parent:${chunkedPubShopId}`
  )
  const pubParentRef = makeRestDocRef(`shop_public/${chunkedPubShopId}`)
  await pubParentRef.set({
    shopId: chunkedPubShopId,
    shopName: 'Chunked Public Shop',
    ownerPublicKey: chunkedPubOwner.publicKeyBase64,
    signature: pubParentSig,
    chunked: true,
    chunkPrefix: 'pub_1',
    chunkCount: 1,
    updatedAt: Date.now()
  })

  // Unauthorized attacker cannot write a chunk under another shop's shop_public/{shopId}/chunks
  const evilPubChunkSig = await signPayload(attacker.privateKey, 'evil_chunk')
  const evilPubChunkRes = await fetch(
    `${FIRESTORE_BASE}/shop_public/${chunkedPubShopId}/chunks/evil_0`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          shopId: { stringValue: chunkedPubShopId },
          ownerPublicKey: { stringValue: attacker.publicKeyBase64 },
          signature: { stringValue: evilPubChunkSig },
          data: { stringValue: '{}' }
        }
      })
    }
  )
  assert.equal(
    evilPubChunkRes.status,
    403,
    'Unauthorized attacker must be blocked (403) from writing shop_public chunks'
  )

  // Republishing shop_public with a new chunkPrefix (pub_2) triggers onPublicShopWrite to delete pub_1_0!
  const pubChunk2Sig = await signPayload(
    chunkedPubOwner.privateKey,
    `shop_public_chunk:${chunkedPubShopId}:pub_2:0:{}`
  )
  await makeRestDocRef(`shop_public/${chunkedPubShopId}/chunks/pub_2_0`).set({
    shopId: chunkedPubShopId,
    ownerPublicKey: chunkedPubOwner.publicKeyBase64,
    chunkPrefix: 'pub_2',
    index: 0,
    total: 1,
    data: JSON.stringify({ pages: [], publicParts: [] }),
    signature: pubChunk2Sig,
    updatedAt: Date.now()
  })
  const pubParentSig2 = await signPayload(
    chunkedPubOwner.privateKey,
    `shop_public_parent:${chunkedPubShopId}:v2`
  )
  await pubParentRef.set({
    shopId: chunkedPubShopId,
    shopName: 'Chunked Public Shop v2',
    ownerPublicKey: chunkedPubOwner.publicKeyBase64,
    signature: pubParentSig2,
    chunked: true,
    chunkPrefix: 'pub_2',
    chunkCount: 1,
    updatedAt: Date.now()
  })
  await waitForCondition(async () => {
    const oldPubChunk = await getFirestoreDoc(`shop_public/${chunkedPubShopId}/chunks/pub_1_0`)
    return oldPubChunk === null
  }, 'onPublicShopWrite to clean up superseded shop_public chunks server-side')
  assert.notEqual(
    await getFirestoreDoc(`shop_public/${chunkedPubShopId}/chunks/pub_2_0`),
    null,
    'Active shop_public chunk pub_2_0 must remain intact after cleanup'
  )

  // Private-key deletePublicShopShare removes BOTH parent shop_public doc AND active pub_2_0 chunk!
  const delChunkedTs = Date.now()
  const delChunkedSig = await signPayload(
    chunkedPubOwner.privateKey,
    `delete_shop_public:${chunkedPubShopId}:${delChunkedTs}`
  )
  const delChunkedRes = await callFunction('deletePublicShopShare', {
    shopId: chunkedPubShopId,
    ownerPublicKey: chunkedPubOwner.publicKeyBase64,
    timestamp: delChunkedTs,
    signature: delChunkedSig
  })
  assert.equal(delChunkedRes.ok, true, 'deletePublicShopShare should delete chunked shop_public')
  assert.equal(await getFirestoreDoc(`shop_public/${chunkedPubShopId}`), null)
  assert.equal(
    await getFirestoreDoc(`shop_public/${chunkedPubShopId}/chunks/pub_2_0`),
    null,
    'deletePublicShopShare must also clean up active shop_public/{shopId}/chunks/* subcollection'
  )

  // ------------------------------------------------------------------
  // 9e. Workshop Device Revocation, Recovery Code, Re-Auth Blocking & Passphrase Rotation!
  // ------------------------------------------------------------------
  // Owner sets recoveryKeyHash on workshop_sync/{bigSyncCode} via owner-signed PATCH
  const recoveryDigits = '111122223333444455556666'
  const recoveryKeyHash = sha256Hex(recoveryDigits)
  const wsRecCipher = await E2EE.encrypt({ profile: { shopName: 'Recovery Configured' } }, bigPass)
  const wsRecSig = await signPayload(
    owner.privateKey,
    `workshop_sync:${bigSyncCode}:${wsRecCipher}:rechash1`
  )
  const setRecRes = await fetch(
    `${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature&updateMask.fieldPaths=recoveryKeyHash`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: wsRecCipher },
          hashOfdata: { stringValue: 'rechash1' },
          writerPublicKey: { stringValue: owner.publicKeyBase64 },
          signature: { stringValue: wsRecSig },
          recoveryKeyHash: { stringValue: recoveryKeyHash }
        }
      })
    }
  )
  assert.equal(
    setRecRes.ok,
    true,
    `Channel owner must be allowed to set recoveryKeyHash on workshop_sync: ${await setRecRes.text()}`
  )

  // Create an unrelated customer's own shared job where coEditor is the job's owner —
  // revoking coEditor from owner's workshop must NOT touch unrelated jobs!
  const unrelatedJobId = 'unrelated_job_' + Math.random().toString(36).slice(2, 7)
  const unrelatedCipher = 'ENC:unrelated_owner_job'
  const unrelatedSig = await signPayload(
    coEditor.privateKey,
    `${unrelatedJobId}:${unrelatedCipher}:unrel1`
  )
  await makeRestDocRef(`shared_jobs/${unrelatedJobId}`).set({
    ciphertext: unrelatedCipher,
    hashOfdata: 'unrel1',
    writerPublicKey: coEditor.publicKeyBase64,
    ownerPublicKey: coEditor.publicKeyBase64,
    allowedPublicKeys: [coEditor.publicKeyBase64],
    signature: unrelatedSig,
    updatedAt: Date.now()
  })

  // Wrong Recovery Code MUST be rejected by revokeWorkshopSyncDevice
  const badRecoveryHash = sha256Hex('999999999999999999999999')
  const badRevSig = await signPayload(
    owner.privateKey,
    `${bigSyncCode}:revoke_sync:${coEditor.publicKeyBase64}:${badRecoveryHash}`
  )
  const badRevRes = await callFunction('revokeWorkshopSyncDevice', {
    syncCode: bigSyncCode,
    targetPublicKey: coEditor.publicKeyBase64,
    recoveryKeyHash: badRecoveryHash,
    ownerPublicKey: owner.publicKeyBase64,
    signature: badRevSig
  })
  assert.equal(badRevRes.ok, false, 'revokeWorkshopSyncDevice must reject wrong Recovery Code')

  // Valid owner-signed revocation with matching Recovery Code succeeds!
  const goodRevSig = await signPayload(
    owner.privateKey,
    `${bigSyncCode}:revoke_sync:${coEditor.publicKeyBase64}:${recoveryKeyHash}`
  )
  const goodRevRes = await callFunction('revokeWorkshopSyncDevice', {
    syncCode: bigSyncCode,
    targetPublicKey: coEditor.publicKeyBase64,
    recoveryKeyHash,
    ownerPublicKey: owner.publicKeyBase64,
    signature: goodRevSig
  })
  assert.equal(goodRevRes.ok, true, `revokeWorkshopSyncDevice should succeed: ${JSON.stringify(goodRevRes.json)}`)

  // Revoked coEditor is blocked (403) from writing workshop_sync AND workshop_sync/chunks/*
  const revWsSig = await signPayload(
    coEditor.privateKey,
    `workshop_sync:${bigSyncCode}:ENC:revoked_write:rh1`
  )
  const revWsWriteRes = await fetch(
    `${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: 'ENC:revoked_write' },
          hashOfdata: { stringValue: 'rh1' },
          writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
          signature: { stringValue: revWsSig }
        }
      })
    }
  )
  assert.equal(revWsWriteRes.status, 403, 'Revoked device must be blocked (403) from workshop_sync writes')

  const revWsChunkSig = await signPayload(
    coEditor.privateKey,
    `workshop_sync:${bigSyncCode}:chunk:rev_0:ENC:revoked`
  )
  const revWsChunkRes = await fetch(
    `${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}/chunks/rev_0`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: 'ENC:revoked' },
          writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
          signature: { stringValue: revWsChunkSig }
        }
      })
    }
  )
  assert.equal(revWsChunkRes.status, 403, 'Revoked device must be blocked (403) from workshop_sync chunk writes')

  // Revoked coEditor CANNOT re-authorize itself via authorizeWorkshopSyncDevice even with old passphrase proof!
  const reAuthWsRes = await callFunction('authorizeWorkshopSyncDevice', {
    syncCode: bigSyncCode,
    authProof: wsAuthHash,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: validWsAuthSig
  })
  assert.equal(reAuthWsRes.ok, false, 'Revoked device must NOT be able to re-authorize via authorizeWorkshopSyncDevice')

  // Revoked coEditor is blocked from owner's shared job chat & re-registration,
  // while Job Owner CAN still send direct chat messages AND unrelatedJobId was untouched!
  const revChatMsgId = 'msg_revoked_' + Date.now()
  const revChatCipher = 'ENC:blocked_revoked_msg'
  const revChatSig = await signPayload(
    coEditor.privateKey,
    `${bigShareId}:${revChatMsgId}:${revChatCipher}`
  )
  const revDirectChatRes = await fetch(
    `${FIRESTORE_BASE}/job_chats/${bigShareId}/messages/${revChatMsgId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          docId: { stringValue: bigShareId },
          msgId: { stringValue: revChatMsgId },
          ciphertext: { stringValue: revChatCipher },
          writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
          signature: { stringValue: revChatSig }
        }
      })
    }
  )
  assert.equal(revDirectChatRes.status, 403, 'Revoked device must be blocked (403) from job_chats writes')

  const revReRegRes = await callFunction('registerSharedJobParticipant', {
    docId: bigShareId,
    mode: 'editor',
    authProof: bigEditorAuthHash,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: editorRegSig
  })
  assert.equal(revReRegRes.ok, false, 'Revoked device must NOT re-join shared_jobs via registerSharedJobParticipant')

  // Job Owner (in ownerPublicKey/allowedPublicKeys, NOT chatPublicKeys) MUST still be allowed to post chat directly!
  const ownerChatMsgId = 'msg_owner_ok_' + Date.now()
  const ownerChatCipher = 'ENC:owner_chat_still_works'
  const ownerChatSig = await signPayload(
    owner.privateKey,
    `${bigShareId}:${ownerChatMsgId}:${ownerChatCipher}`
  )
  const ownerDirectChatRes = await fetch(
    `${FIRESTORE_BASE}/job_chats/${bigShareId}/messages/${ownerChatMsgId}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          docId: { stringValue: bigShareId },
          msgId: { stringValue: ownerChatMsgId },
          ciphertext: { stringValue: ownerChatCipher },
          writerPublicKey: { stringValue: owner.publicKeyBase64 },
          signature: { stringValue: ownerChatSig }
        }
      })
    }
  )
  assert.equal(
    ownerDirectChatRes.ok,
    true,
    `Job owner must be able to send direct job_chats messages: ${await ownerDirectChatRes.text()}`
  )

  const unrelatedAfter = await getFirestoreDoc(`shared_jobs/${unrelatedJobId}`)
  const unrelatedRevoked = unrelatedAfter?.fields?.revokedPublicKeys?.arrayValue?.values || []
  assert.equal(
    unrelatedRevoked.length,
    0,
    'Revoking a workshop device must NOT revoke an unrelated customer/owner job'
  )

  // Owner rotates passphrase + channelAuthHash cleanly on workshop_sync/{bigSyncCode}
  const rotatedPass = 'RotatedMasterPassphrase2026!'
  const rotatedAuthHash = sha256Hex(`bikefix_workshop_sync:${bigSyncCode}:${rotatedPass}`)
  const rotatedCipher = await E2EE.encrypt({ profile: { shopName: 'Rotated Passphrase Shop' } }, rotatedPass)
  const rotatedSig = await signPayload(
    owner.privateKey,
    `workshop_sync:${bigSyncCode}:${rotatedCipher}:rothash1`
  )
  const rotateRes = await fetch(
    `${FIRESTORE_BASE}/workshop_sync/${bigSyncCode}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature&updateMask.fieldPaths=channelAuthHash`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: rotatedCipher },
          hashOfdata: { stringValue: 'rothash1' },
          writerPublicKey: { stringValue: owner.publicKeyBase64 },
          signature: { stringValue: rotatedSig },
          channelAuthHash: { stringValue: rotatedAuthHash }
        }
      })
    }
  )
  assert.equal(
    rotateRes.ok,
    true,
    `Owner must be able to rotate ciphertext & channelAuthHash on workshop_sync: ${await rotateRes.text()}`
  )

  // Signed multi-participant cleanup (`deleteSharedConversation`):
  // - Rejects invalid/forged signatures and unrelated non-participants
  // - Keeps server data intact until ALL active participants have signed
  // - Purges `job_chats/{docId}/messages` AND `shared_jobs/{docId}` (for owner-approved deleteShareDoc) once all sign
  const convId = 'chat_cleanup_' + Date.now()
  const convPass = 'DirectChatCleanupPwd2026!'
  const convAuthHash = sha256Hex(`bikefix_chat_auth:${convId}:${convPass}`)
  const convCipher = 'ENC:direct_chat_meta_cipher'
  const convMetaSig = await signPayload(owner.privateKey, `${convId}:${convCipher}:convHash1`)
  const createConvRes = await fetch(`${FIRESTORE_BASE}/shared_jobs/${convId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        ciphertext: { stringValue: convCipher },
        hashOfdata: { stringValue: 'convHash1' },
        writerPublicKey: { stringValue: owner.publicKeyBase64 },
        signature: { stringValue: convMetaSig },
        ownerPublicKey: { stringValue: owner.publicKeyBase64 },
        allowedPublicKeys: { arrayValue: { values: [{ stringValue: owner.publicKeyBase64 }] } },
        chatAuthHash: { stringValue: convAuthHash }
      }
    })
  })
  assert.equal(createConvRes.ok, true, `Create shared chat doc failed: ${await createConvRes.text()}`)

  const chatGuest = await generateEcdsaKeyPair()
  const stranger = await generateEcdsaKeyPair()
  const guestChatRegSig = await signPayload(
    chatGuest.privateKey,
    `${convId}:register_chat:${convAuthHash}`
  )
  const guestChatRegRes = await callFunction('registerSharedJobParticipant', {
    docId: convId,
    mode: 'chat',
    authProof: convAuthHash,
    participantPublicKey: chatGuest.publicKeyBase64,
    signature: guestChatRegSig
  })
  assert.equal(guestChatRegRes.ok, true, 'Guest must register for direct chat cleanly')

  const m1Id = 'msg_1_' + Date.now()
  const m1Cipher = 'ENC:hello_from_guest'
  const m1Sig = await signPayload(chatGuest.privateKey, `${convId}:${m1Id}:${m1Cipher}`)
  const m1Res = await fetch(`${FIRESTORE_BASE}/job_chats/${convId}/messages/${m1Id}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        docId: { stringValue: convId },
        msgId: { stringValue: m1Id },
        ciphertext: { stringValue: m1Cipher },
        writerPublicKey: { stringValue: chatGuest.publicKeyBase64 },
        signature: { stringValue: m1Sig }
      }
    })
  })
  assert.equal(m1Res.ok, true, 'Guest chat message should be stored on server')

  // Direct client write to locked chat_deletions subcollection must be blocked (403)
  const directDelWrite = await fetch(
    `${FIRESTORE_BASE}/shared_jobs/${convId}/chat_deletions/forged`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: { participantPublicKey: { stringValue: stranger.publicKeyBase64 } } })
    }
  )
  assert.equal(directDelWrite.status, 403, 'Direct writes to chat_deletions must be blocked (403)')

  // Stranger / non-participant must be rejected from deleteSharedConversation
  const strTs = Date.now()
  const strSig = await signPayload(stranger.privateKey, `delete_shared_chat:${convId}:1:${strTs}`)
  const strDelRes = await callFunction('deleteSharedConversation', {
    docId: convId,
    deleteShareDoc: true,
    participantPublicKey: stranger.publicKeyBase64,
    timestamp: strTs,
    signature: strSig
  })
  assert.equal(strDelRes.ok, false, 'Non-participant cannot sign conversation deletion')

  // Forged signature (signed with wrong key) must be rejected
  const forgedChatDelRes = await callFunction('deleteSharedConversation', {
    docId: convId,
    deleteShareDoc: true,
    participantPublicKey: owner.publicKeyBase64,
    timestamp: strTs,
    signature: strSig
  })
  assert.equal(forgedChatDelRes.ok, false, 'Forged deletion signature must be rejected')

  // 1 of 2 participants (owner) deletes first -> stored cleanly, server keeps docs for guest!
  const ownDelTs = Date.now()
  const ownDelSig = await signPayload(owner.privateKey, `delete_shared_chat:${convId}:1:${ownDelTs}`)
  const ownDelRes = await callFunction('deleteSharedConversation', {
    docId: convId,
    deleteShareDoc: true,
    participantPublicKey: owner.publicKeyBase64,
    timestamp: ownDelTs,
    signature: ownDelSig
  })
  assert.equal(ownDelRes.ok, true, `Owner delete call failed: ${JSON.stringify(ownDelRes.json)}`)
  assert.equal(ownDelRes.json?.result?.serverDeleted, false)
  assert.equal(ownDelRes.json?.result?.remainingCount, 1)
  assert.notEqual(await getFirestoreDoc(`job_chats/${convId}/messages/${m1Id}`), null)
  assert.notEqual(await getFirestoreDoc(`shared_jobs/${convId}`), null)

  // 2 of 2 participants (guest) also signs deletion -> server deletes messages AND owner-approved shared_jobs doc!
  const guestDelTs = Date.now()
  const guestDelSig = await signPayload(
    chatGuest.privateKey,
    `delete_shared_chat:${convId}:1:${guestDelTs}`
  )
  const guestDelRes = await callFunction('deleteSharedConversation', {
    docId: convId,
    deleteShareDoc: true,
    participantPublicKey: chatGuest.publicKeyBase64,
    timestamp: guestDelTs,
    signature: guestDelSig
  })
  assert.equal(guestDelRes.ok, true, `Guest delete call failed: ${JSON.stringify(guestDelRes.json)}`)
  assert.equal(guestDelRes.json?.result?.serverDeleted, true)
  assert.equal(guestDelRes.json?.result?.deletedShareDocument, true)
  assert.equal(guestDelRes.json?.result?.remainingCount, 0)
  assert.equal(
    await getFirestoreDoc(`job_chats/${convId}/messages/${m1Id}`),
    null,
    'Encrypted message must be deleted off Firestore once all participants sign'
  )
  assert.equal(
    await getFirestoreDoc(`shared_jobs/${convId}`),
    null,
    'Standalone shared chat doc must be deleted off Firestore once all participants sign'
  )

  // 10. RIDER SYNC (`rider_sync/{syncCode}` rules, triggers, chunking, auth & revocation)
  const riderSyncCode = `RDR-BIG-${Date.now().toString(36).toUpperCase()}`
  const riderPass = 'rider-sync-secret-2026'
  const riderAuthHash = sha256Hex(`bikefix_rider_sync:${riderSyncCode}:${riderPass}`)
  const riderDocRef = makeRestDocRef(`rider_sync/${riderSyncCode}`)
  const riderChunkPrepared = await prepareFirestoreCiphertext({
    docRef: riderDocRef,
    fullCiphertext: `ENC:${'R'.repeat(1_150_000)}`,
    passphrase: riderPass,
    dataHash: 'riderhash1',
    E2EE,
    serverTs: Date.now(),
    signChunk: async (chunkId, chunkCipher) => ({
      writerPublicKey: owner.publicKeyBase64,
      signature: await signPayload(
        owner.privateKey,
        `rider_sync:${riderSyncCode}:chunk:${chunkId}:${chunkCipher}`
      )
    })
  })
  const riderRecCode = '111122223333444455556666'
  const riderRecHash = sha256Hex(riderRecCode)
  const riderCreateSig = await signPayload(
    owner.privateKey,
    `rider_sync:${riderSyncCode}:${riderChunkPrepared.parentCiphertext}:riderhash1`
  )
  const riderCreateRes = await fetch(`${FIRESTORE_BASE}/rider_sync/${riderSyncCode}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        ciphertext: { stringValue: riderChunkPrepared.parentCiphertext },
        chunked: { booleanValue: riderChunkPrepared.chunked },
        chunkPrefix: { stringValue: riderChunkPrepared.chunkPrefix },
        chunkCount: { integerValue: String(riderChunkPrepared.chunkCount) },
        hashOfdata: { stringValue: 'riderhash1' },
        writerPublicKey: { stringValue: owner.publicKeyBase64 },
        ownerPublicKey: { stringValue: owner.publicKeyBase64 },
        channelAuthHash: { stringValue: riderAuthHash },
        recoveryKeyHash: { stringValue: riderRecHash },
        allowedPublicKeys: { arrayValue: { values: [{ stringValue: owner.publicKeyBase64 }] } },
        revokedPublicKeys: { arrayValue: { values: [] } },
        signature: { stringValue: riderCreateSig }
      }
    })
  })
  assert.equal(riderCreateRes.ok, true, `Signed rider_sync create failed: ${await riderCreateRes.text()}`)
  const riderSnap = await riderDocRef.get()
  assert.equal(riderSnap.exists, true, 'onRiderSyncCreate must accept valid signed rider_sync doc')

  // Plaintext chunk under rider_sync MUST be blocked (403)
  const plainRiderChunkRes = await fetch(
    `${FIRESTORE_BASE}/rider_sync/${riderSyncCode}/chunks/forged_plain`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: 'PLAINTEXT_NOT_ENC' },
          writerPublicKey: { stringValue: owner.publicKeyBase64 },
          signature: { stringValue: 'sig' }
        }
      })
    }
  )
  assert.equal(plainRiderChunkRes.status, 403, 'Plaintext chunk under rider_sync must be blocked (403)')

  // Unauthorized attacker blocked (403) from overwriting rider_sync
  const atkRiderSig = await signPayload(attacker.privateKey, `rider_sync:${riderSyncCode}:ENC:evil:bad`)
  const atkRiderRes = await fetch(`${FIRESTORE_BASE}/rider_sync/${riderSyncCode}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      fields: {
        ciphertext: { stringValue: 'ENC:evil' },
        hashOfdata: { stringValue: 'bad' },
        writerPublicKey: { stringValue: attacker.publicKeyBase64 },
        ownerPublicKey: { stringValue: owner.publicKeyBase64 },
        signature: { stringValue: atkRiderSig }
      }
    })
  })
  assert.equal(atkRiderRes.status, 403, 'Unauthorized attacker must be blocked (403) from rider_sync')

  // Wrong passphrase proof rejected by authorizeRiderSyncDevice; valid proof succeeds
  const wrongRiderProof = sha256Hex(`bikefix_rider_sync:${riderSyncCode}:WRONG_PASS`)
  const badRiderAuthSig = await signPayload(
    coEditor.privateKey,
    `${riderSyncCode}:authorize_rider_sync:${wrongRiderProof}`
  )
  const badRiderAuthRes = await callFunction('authorizeRiderSyncDevice', {
    syncCode: riderSyncCode,
    authProof: wrongRiderProof,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: badRiderAuthSig
  })
  assert.equal(badRiderAuthRes.ok, false, 'Wrong passphrase proof must be rejected by authorizeRiderSyncDevice')

  const validRiderAuthSig = await signPayload(
    coEditor.privateKey,
    `${riderSyncCode}:authorize_rider_sync:${riderAuthHash}`
  )
  const goodRiderAuthRes = await callFunction('authorizeRiderSyncDevice', {
    syncCode: riderSyncCode,
    authProof: riderAuthHash,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: validRiderAuthSig
  })
  assert.equal(goodRiderAuthRes.ok, true, `authorizeRiderSyncDevice failed: ${JSON.stringify(goodRiderAuthRes.json)}`)

  // Co-device updates rider_sync back to inline -> onRiderSyncWrite cleans up superseded chunks
  const smallRiderCipher = 'ENC:small_rider_inline'
  const coRiderUpdateSig = await signPayload(
    coEditor.privateKey,
    `rider_sync:${riderSyncCode}:${smallRiderCipher}:ridersmall1`
  )
  const coRiderPatch = await fetch(
    `${FIRESTORE_BASE}/rider_sync/${riderSyncCode}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=chunked&updateMask.fieldPaths=chunkPrefix&updateMask.fieldPaths=chunkCount&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: smallRiderCipher },
          chunked: { booleanValue: false },
          chunkPrefix: { stringValue: '' },
          chunkCount: { integerValue: '0' },
          hashOfdata: { stringValue: 'ridersmall1' },
          writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
          signature: { stringValue: coRiderUpdateSig }
        }
      })
    }
  )
  assert.equal(coRiderPatch.ok, true, `Authorized rider device update failed: ${await coRiderPatch.text()}`)
  await waitForCondition(async () => {
    const staleChunk = await getFirestoreDoc(
      `rider_sync/${riderSyncCode}/chunks/${riderChunkPrepared.chunkPrefix}_0`
    )
    return staleChunk === null
  }, 'onRiderSyncWrite to clean up superseded rider_sync chunks server-side')

  // Owner revokes co-device on rider_sync -> blocked (403) and cannot re-authorize
  const revRiderSig = await signPayload(
    owner.privateKey,
    `${riderSyncCode}:revoke_rider_sync:${coEditor.publicKeyBase64}:${riderRecHash}`
  )
  const revRiderRes = await callFunction('revokeRiderSyncDevice', {
    syncCode: riderSyncCode,
    targetPublicKey: coEditor.publicKeyBase64,
    recoveryKeyHash: riderRecHash,
    ownerPublicKey: owner.publicKeyBase64,
    signature: revRiderSig
  })
  assert.equal(revRiderRes.ok, true, `revokeRiderSyncDevice failed: ${JSON.stringify(revRiderRes.json)}`)

  const revRiderWriteSig = await signPayload(
    coEditor.privateKey,
    `rider_sync:${riderSyncCode}:ENC:revoked:rbad`
  )
  const revRiderWriteRes = await fetch(
    `${FIRESTORE_BASE}/rider_sync/${riderSyncCode}?updateMask.fieldPaths=ciphertext&updateMask.fieldPaths=hashOfdata&updateMask.fieldPaths=writerPublicKey&updateMask.fieldPaths=signature`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fields: {
          ciphertext: { stringValue: 'ENC:revoked' },
          hashOfdata: { stringValue: 'rbad' },
          writerPublicKey: { stringValue: coEditor.publicKeyBase64 },
          signature: { stringValue: revRiderWriteSig }
        }
      })
    }
  )
  assert.equal(revRiderWriteRes.status, 403, 'Revoked device must be blocked (403) from rider_sync')

  const reAuthRiderRes = await callFunction('authorizeRiderSyncDevice', {
    syncCode: riderSyncCode,
    authProof: riderAuthHash,
    participantPublicKey: coEditor.publicKeyBase64,
    signature: validRiderAuthSig
  })
  assert.equal(reAuthRiderRes.ok, false, 'Revoked device must NOT re-authorize on rider_sync')

  console.log(
    'PASS: e2e-cloud-functions-emulator (All ECDSA/Zero-Knowledge Cloud Functions + Anti-Loop Guards + 3-Customer Verification + Locked shared_jobs/workshop_sync/rider_sync Rules + Device Revocation + Passphrase Rotation + Server Chunk Cleanup + Private-Key Shop Delete verified locally!)'
  )
}

run().catch((err) => {
  console.error('FAILED e2e-cloud-functions-emulator:', err)
  process.exit(1)
})
