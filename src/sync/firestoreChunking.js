/**
 * Transparent multi-document ciphertext chunking for Firestore's 1 MiB field/document limit.
 *
 * - Payloads whose `ENC:...` ciphertext fits within `INLINE_CIPHERTEXT_MAX_CHARS` (~700 KB)
 *   are stored directly on the parent document with zero extra reads or writes.
 * - Larger ciphertexts are encrypted ONCE (preserving atomic full-payload AES-256-GCM
 *   authentication), sliced into ~650 KB `ENC:` chunk documents under `<parent>/chunks/{chunkId}`,
 *   and referenced by a tiny (~220-byte) `ENC:` encrypted manifest on the parent document.
 * - Chunks are always written BEFORE the parent manifest so live `onSnapshot` listeners
 *   never observe half-written updates.
 */

export const INLINE_CIPHERTEXT_MAX_CHARS = 700000
export const CHUNK_SIZE_CHARS = 650000
const CHUNK_WRITE_CONCURRENCY = 4

export function isChunkedManifest(decoded) {
  return Boolean(
    decoded &&
      typeof decoded === 'object' &&
      decoded.__bikefixChunked === 1 &&
      typeof decoded.chunkPrefix === 'string' &&
      decoded.chunkPrefix.length > 0 &&
      Number.isInteger(decoded.chunkCount) &&
      decoded.chunkCount > 0
  )
}

export function sliceCiphertextBody(fullCiphertext, chunkSize = CHUNK_SIZE_CHARS) {
  const rawBody = fullCiphertext.startsWith('ENC:') ? fullCiphertext.slice(4) : fullCiphertext
  const safeSize = Math.max(1024, Number(chunkSize) || CHUNK_SIZE_CHARS)
  const slices = []
  for (let i = 0; i < rawBody.length; i += safeSize) {
    slices.push(rawBody.slice(i, i + safeSize))
  }
  return slices
}

async function runWithConcurrency(items, concurrency, worker) {
  const limit = Math.max(1, concurrency || 1)
  let nextIdx = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const current = nextIdx++
      await worker(items[current], current)
    }
  })
  await Promise.all(runners)
}

/**
 * Prepares a `ENC:...` ciphertext for Firestore storage.
 * If it exceeds `maxInlineChars`, uploads all chunk docs under `docRef.collection('chunks')`
 * first and returns an encrypted tiny manifest ciphertext for the parent doc.
 */
export async function prepareFirestoreCiphertext({
  docRef,
  fullCiphertext,
  passphrase,
  dataHash = '',
  E2EE,
  serverTs = Date.now(),
  signChunk = null,
  maxInlineChars = INLINE_CIPHERTEXT_MAX_CHARS,
  chunkSize = CHUNK_SIZE_CHARS
}) {
  if (!fullCiphertext || !fullCiphertext.startsWith('ENC:')) {
    throw new Error('Zero-bypass encryption error: Outbound ciphertext must start with ENC:.')
  }

  if (fullCiphertext.length <= maxInlineChars) {
    return {
      parentCiphertext: fullCiphertext,
      chunked: false,
      chunkPrefix: '',
      chunkCount: 0
    }
  }

  if (!docRef || typeof docRef.collection !== 'function') {
    throw new Error('Firestore chunked storage requires a valid document reference.')
  }
  if (!passphrase || !String(passphrase).trim()) {
    throw new Error('Passphrase is required to create an encrypted chunk manifest.')
  }

  const slices = sliceCiphertextBody(fullCiphertext, chunkSize)
  const safeHash = String(dataHash || 'h')
    .replace(/[^a-zA-Z0-9]/g, '')
    .slice(0, 12)
  const chunkPrefix = `chk_${safeHash || 'data'}_${Date.now().toString(36)}_${Math.random()
    .toString(36)
    .slice(2, 6)}`
  const chunksCol = docRef.collection('chunks')

  await runWithConcurrency(slices, CHUNK_WRITE_CONCURRENCY, async (bodySlice, index) => {
    const chunkId = `${chunkPrefix}_${index}`
    const chunkCiphertext = 'ENC:' + bodySlice
    const extraFields =
      typeof signChunk === 'function' ? await signChunk(chunkId, chunkCiphertext, index) : {}
    await chunksCol.doc(chunkId).set({
      ciphertext: chunkCiphertext,
      chunkPrefix,
      index,
      total: slices.length,
      updatedAt: serverTs,
      ...(extraFields && typeof extraFields === 'object' ? extraFields : {})
    })
  })

  const manifest = {
    __bikefixChunked: 1,
    chunkPrefix,
    chunkCount: slices.length,
    totalLength: fullCiphertext.length - 4,
    ...(dataHash ? { hashOfdata: dataHash } : {})
  }
  const parentCiphertext = await E2EE.encrypt(manifest, passphrase)
  if (!parentCiphertext || !parentCiphertext.startsWith('ENC:')) {
    throw new Error('Failed to encrypt Firestore chunk manifest.')
  }

  return {
    parentCiphertext,
    chunked: true,
    chunkPrefix,
    chunkCount: slices.length
  }
}

/**
 * Decrypts a Firestore parent document's `ciphertext`. If the decrypted value is a chunked
 * manifest, fetches all chunk documents in parallel, reassembles the full `ENC:` ciphertext,
 * and decrypts & verifies the complete AES-256-GCM payload.
 */
export async function resolveFirestoreCiphertext({
  docRef,
  parentCiphertext,
  passphrase,
  E2EE
}) {
  const decoded = await E2EE.decrypt(parentCiphertext, passphrase)
  if (!isChunkedManifest(decoded)) {
    return {
      payload: decoded,
      fullCiphertext: parentCiphertext,
      chunked: false,
      manifest: null
    }
  }

  if (!docRef || typeof docRef.collection !== 'function') {
    const err = new Error('Chunked cloud data cannot be read without a Firestore reference.')
    err.code = 'CORRUPTED_CIPHERTEXT'
    throw err
  }

  const chunksCol = docRef.collection('chunks')
  const snaps = await Promise.all(
    Array.from({ length: decoded.chunkCount }, (_, i) =>
      chunksCol.doc(`${decoded.chunkPrefix}_${i}`).get()
    )
  )

  const bodyParts = snaps.map((snap, i) => {
    const cData = snap && snap.exists ? snap.data() : null
    if (!cData || typeof cData.ciphertext !== 'string' || !cData.ciphertext.startsWith('ENC:')) {
      const err = new Error(
        `Encrypted cloud backup is missing chunk ${i + 1} of ${decoded.chunkCount}.`
      )
      err.code = 'CORRUPTED_CIPHERTEXT'
      throw err
    }
    return cData.ciphertext.slice(4)
  })

  const fullCiphertext = 'ENC:' + bodyParts.join('')
  const payload = await E2EE.decrypt(fullCiphertext, passphrase)
  return {
    payload,
    fullCiphertext,
    chunked: true,
    manifest: decoded
  }
}

/**
 * Best-effort cleanup of superseded chunk documents after a new manifest commits.
 */
export async function cleanupPreviousChunks({ docRef, prevManifest, currentPrefix = '' }) {
  if (!docRef || typeof docRef.collection !== 'function' || !isChunkedManifest(prevManifest)) {
    return
  }
  if (currentPrefix && prevManifest.chunkPrefix === currentPrefix) return
  const chunksCol = docRef.collection('chunks')
  await Promise.all(
    Array.from({ length: prevManifest.chunkCount }, (_, i) => {
      const ref = chunksCol.doc(`${prevManifest.chunkPrefix}_${i}`)
      return typeof ref.delete === 'function' ? ref.delete().catch(() => {}) : Promise.resolve()
    })
  )
}
