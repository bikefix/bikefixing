/**
 * Resilient JSONL backup format (`bikefix-jsonl-v1`) with:
 *   - One record per line so a truncated download still recovers intact records.
 *   - Per-record AES-256-GCM encryption (with zero plaintext metadata leakage and
 *     unique line-indexed IVs) when a passphrase is provided.
 *   - Per-line CRC-32 integrity tags on plaintext records so silent bit flips are caught.
 *   - Optional interleaved Reed-Solomon RS(255, 223) parity trailer at the end of the file
 *     to repair byte/burst corruptions inside a complete file (verified by AES-GCM / CRC-32).
 *   - Full backwards-compatible import of legacy single-object `.json` and single-blob
 *     `ENC:...` backups.
 */
import { E2EE, arrayBufferToBase64, base64ToArrayBuffer } from '../crypto.js'
import {
  RS_PARITY_BYTES,
  crc32Hex,
  decodeInterleavedRS,
  encodeInterleavedRS
} from './reedSolomon.js'

export const JSONL_BACKUP_FORMAT = 'bikefix-jsonl-v1'
export const JSONL_RS_SCHEME = 'rs255-223'

function getSubtleCrypto() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle
  }
  if (typeof window !== 'undefined' && window.crypto?.subtle) {
    return window.crypto.subtle
  }
  return null
}

function getCryptoObj() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto) return globalThis.crypto
  if (typeof window !== 'undefined' && window.crypto) return window.crypto
  return null
}

function bytesToHex(bytes) {
  let hex = ''
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0')
  }
  return hex
}

function hexToBytes(hex) {
  const clean = String(hex || '').trim()
  if (clean.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(clean)) return null
  const out = new Uint8Array(clean.length / 2)
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
  }
  return out
}

const KNOWN_ARRAY_SECTIONS = [
  ['bikes', 'bike'],
  ['customers', 'customer'],
  ['parts', 'part'],
  ['shopPages', 'shopPage'],
  ['jobs', 'job'],
  ['updateLog', 'updateLog']
]

const KNOWN_TOMBSTONE_KEYS = [
  'deletedBikeIds',
  'deletedCustomerIds',
  'deletedPartIds',
  'deletedShopPageIds',
  'deletedJobIds',
  'deletedHabitIds'
]

const KNOWN_SETTINGS_KEYS = [
  'selectedShopId',
  'selectedShopPublicKey',
  'selectedShopInfo',
  'customerLocation',
  'selectedJobId',
  'selectedYear',
  'showQuickLogOnStartup',
  'backgroundSync',
  'dayBoundaryMode',
  'allPreferences'
]

const HANDLED_TOP_LEVEL_KEYS = new Set([
  'version',
  'updatedAt',
  'exportedFromCache',
  'role',
  'profile',
  'syncSettings',
  'privateParts',
  'shopOwnerKeypair',
  'habits',
  'bikes',
  'customers',
  'parts',
  'shopPages',
  'jobs',
  'updateLog',
  ...KNOWN_TOMBSTONE_KEYS,
  ...KNOWN_SETTINGS_KEYS
])

function buildRecordsFromPayload(payload, { includeSigningKey = false } = {}) {
  const records = []

  if (payload.role !== undefined) {
    records.push({ t: 'role', d: payload.role })
  }
  if (payload.profile && typeof payload.profile === 'object') {
    records.push({ t: 'profile', d: payload.profile })
  }

  const settings = {}
  let hasSettings = false
  for (const key of KNOWN_SETTINGS_KEYS) {
    if (payload[key] !== undefined) {
      settings[key] = payload[key]
      hasSettings = true
    }
  }
  if (hasSettings) {
    records.push({ t: 'settings', d: settings })
  }

  if (payload.syncSettings && typeof payload.syncSettings === 'object') {
    records.push({ t: 'syncSettings', d: payload.syncSettings })
  }

  for (const [arrKey, recType] of KNOWN_ARRAY_SECTIONS) {
    const arr =
      arrKey === 'jobs'
        ? Array.isArray(payload.jobs)
          ? payload.jobs
          : Array.isArray(payload.habits)
            ? payload.habits
            : []
        : Array.isArray(payload[arrKey])
          ? payload[arrKey]
          : []
    for (const item of arr) {
      if (item !== null && item !== undefined) {
        records.push({ t: recType, d: item })
      }
    }
  }

  if (payload.privateParts && typeof payload.privateParts === 'object') {
    for (const [partId, rec] of Object.entries(payload.privateParts)) {
      if (rec !== null && rec !== undefined) {
        records.push({ t: 'privatePart', id: partId, d: rec })
      }
    }
  }

  for (const key of KNOWN_TOMBSTONE_KEYS) {
    if (Array.isArray(payload[key]) && payload[key].length > 0) {
      records.push({ t: 'tombstones', k: key, d: payload[key] })
    }
  }

  // Only include the Shop Owner's private ECDSA signing key in encrypted backups
  if (
    includeSigningKey &&
    payload.shopOwnerKeypair &&
    typeof payload.shopOwnerKeypair === 'object' &&
    payload.shopOwnerKeypair.privateKeyJwk &&
    payload.shopOwnerKeypair.publicKeySpki
  ) {
    records.push({ t: 'shopOwnerKeypair', d: payload.shopOwnerKeypair })
  }

  const extras = {}
  let hasExtras = false
  for (const [k, v] of Object.entries(payload)) {
    if (!HANDLED_TOP_LEVEL_KEYS.has(k) && v !== undefined) {
      extras[k] = v
      hasExtras = true
    }
  }
  if (hasExtras) {
    records.push({ t: 'extra', d: extras })
  }

  return records
}

function makeLineIv(cryptoObj, lineIndex) {
  const iv = new Uint8Array(12)
  // First 4 bytes = line index (big-endian) guarantees uniqueness within the file;
  // last 8 bytes = CSPRNG randomness.
  const idx = lineIndex >>> 0
  iv[0] = (idx >>> 24) & 0xff
  iv[1] = (idx >>> 16) & 0xff
  iv[2] = (idx >>> 8) & 0xff
  iv[3] = idx & 0xff
  cryptoObj.getRandomValues(iv.subarray(4))
  return iv
}

function wrapPlaintextRecord(record) {
  const body = JSON.stringify(record)
  const crc = crc32Hex(body)
  return JSON.stringify({ ...record, c: crc })
}

function verifyAndUnwrapPlaintextLine(line) {
  const parsed = JSON.parse(line)
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Line is not a JSON object')
  }
  if (typeof parsed.c === 'string') {
    const expectedCrc = parsed.c
    const withoutCrc = {}
    for (const [k, v] of Object.entries(parsed)) {
      if (k !== 'c') withoutCrc[k] = v
    }
    const actualCrc = crc32Hex(JSON.stringify(withoutCrc))
    if (actualCrc !== expectedCrc) {
      const err = new Error('Record CRC mismatch')
      err.code = 'CRC_MISMATCH'
      throw err
    }
    return withoutCrc
  }
  return parsed
}

/**
 * Serialize a Bikefix backup payload into resilient JSONL (`bikefix-jsonl-v1`)
 * with optional per-record AES-256-GCM encryption and an interleaved RS(255, 223) trailer.
 */
export async function serializeBackupToJsonl(
  payload,
  { passphrase = '', includeRS = true } = {}
) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error('Invalid backup payload.')
  }
  const cleanPass = String(passphrase || '').trim()
  const encrypted = cleanPass.length > 0
  const enc = new TextEncoder()
  const lines = []

  if (encrypted) {
    const subtle = getSubtleCrypto()
    const cryptoObj = getCryptoObj()
    if (!subtle || !cryptoObj) {
      throw new Error('Web Crypto API is required')
    }
    const salt = cryptoObj.getRandomValues(new Uint8Array(16))
    const key = await E2EE.getKey(cleanPass, salt)

    const metaLine = {
      t: 'meta',
      fmt: JSONL_BACKUP_FORMAT,
      enc: true,
      ...(includeRS ? { rs: true } : {}),
      salt: bytesToHex(salt),
      createdAt: Date.now()
    }
    lines.push(JSON.stringify(metaLine))

    // Store top-level metadata inside encrypted records too so nothing leaks in plaintext
    const headerFields = {}
    if (payload.version !== undefined) headerFields.version = payload.version
    if (payload.updatedAt !== undefined) headerFields.updatedAt = payload.updatedAt
    if (payload.exportedFromCache !== undefined) {
      headerFields.exportedFromCache = Boolean(payload.exportedFromCache)
    }

    const records = [
      { t: 'header', d: headerFields },
      ...buildRecordsFromPayload(payload, { includeSigningKey: true })
    ]

    for (let i = 0; i < records.length; i++) {
      const iv = makeLineIv(cryptoObj, i)
      const plaintext = enc.encode(JSON.stringify(records[i]))
      const cipherBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
      const combined = new Uint8Array(iv.length + cipherBuf.byteLength)
      combined.set(iv, 0)
      combined.set(new Uint8Array(cipherBuf), iv.length)
      lines.push('ENC:' + arrayBufferToBase64(combined.buffer))
    }
  } else {
    const metaRecord = {
      t: 'meta',
      fmt: JSONL_BACKUP_FORMAT,
      enc: false,
      ...(includeRS ? { rs: true } : {}),
      version: payload.version || 3,
      updatedAt: payload.updatedAt || Date.now(),
      ...(payload.exportedFromCache ? { exportedFromCache: true } : {})
    }
    lines.push(wrapPlaintextRecord(metaRecord))

    const records = buildRecordsFromPayload(payload, { includeSigningKey: false })
    for (const rec of records) {
      lines.push(wrapPlaintextRecord(rec))
    }
  }

  let bodyText = lines.join('\n') + '\n'

  if (includeRS) {
    const dataBytes = enc.encode(bodyText)
    const { interleave, parity } = encodeInterleavedRS(dataBytes)
    const rsTrailer = {
      t: 'rs',
      scheme: JSONL_RS_SCHEME,
      interleave,
      dataBytes: dataBytes.length,
      parity: arrayBufferToBase64(parity.buffer),
      crc: crc32Hex(parity)
    }
    bodyText += JSON.stringify(rsTrailer)
  }

  return bodyText
}

/** Quick check whether a raw backup file uses the `bikefix-jsonl-v1` format. */
export function isJsonlBackupText(rawText) {
  const text = String(rawText || '').trimStart()
  if (!text.startsWith('{')) return false
  const nlIdx = text.indexOf('\n')
  const firstLine = (nlIdx >= 0 ? text.slice(0, nlIdx) : text).trim()
  if (!firstLine.includes(JSONL_BACKUP_FORMAT)) return false
  try {
    const parsed = JSON.parse(firstLine)
    return Boolean(parsed && parsed.t === 'meta' && parsed.fmt === JSONL_BACKUP_FORMAT)
  } catch {
    return false
  }
}

function splitDataAndRsTrailer(rawText) {
  const normalized = String(rawText || '').replace(/\r\n/g, '\n')
  const marker = '\n{"t":"rs",'
  const idx = normalized.lastIndexOf(marker)
  if (idx < 0) {
    return { dataText: normalized, trailer: null, trailerCorrupt: false }
  }
  const dataText = normalized.slice(0, idx + 1) // include trailing \n before trailer
  const trailerLine = normalized.slice(idx + 1).trim()
  try {
    const parsed = JSON.parse(trailerLine)
    if (
      !parsed ||
      parsed.t !== 'rs' ||
      parsed.scheme !== JSONL_RS_SCHEME ||
      typeof parsed.parity !== 'string' ||
      !Number.isInteger(parsed.dataBytes) ||
      !Number.isInteger(parsed.interleave)
    ) {
      return { dataText, trailer: null, trailerCorrupt: true }
    }
    const parityBytes = new Uint8Array(base64ToArrayBuffer(parsed.parity))
    if (
      parityBytes.length !== parsed.interleave * RS_PARITY_BYTES ||
      crc32Hex(parityBytes) !== parsed.crc
    ) {
      return { dataText, trailer: null, trailerCorrupt: true }
    }
    return {
      dataText,
      trailer: {
        interleave: parsed.interleave,
        dataBytes: parsed.dataBytes,
        parity: parityBytes
      },
      trailerCorrupt: false
    }
  } catch {
    return { dataText, trailer: null, trailerCorrupt: true }
  }
}

function assemblePayloadFromRecords(meta, records) {
  const payload = {
    version: meta?.version || 3,
    updatedAt: meta?.updatedAt || 0
  }
  if (meta?.exportedFromCache) {
    payload.exportedFromCache = true
  }

  for (const rec of records) {
    if (!rec || typeof rec !== 'object') continue
    switch (rec.t) {
      case 'header':
        if (rec.d && typeof rec.d === 'object') {
          if (rec.d.version !== undefined) payload.version = rec.d.version
          if (rec.d.updatedAt !== undefined) payload.updatedAt = rec.d.updatedAt
          if (rec.d.exportedFromCache !== undefined) {
            payload.exportedFromCache = Boolean(rec.d.exportedFromCache)
          }
        }
        break
      case 'role':
        payload.role = rec.d
        break
      case 'profile':
        if (rec.d && typeof rec.d === 'object') payload.profile = rec.d
        break
      case 'settings':
        if (rec.d && typeof rec.d === 'object') {
          Object.assign(payload, rec.d)
        }
        break
      case 'syncSettings':
        if (rec.d && typeof rec.d === 'object') payload.syncSettings = rec.d
        break
      case 'bike':
        if (!Array.isArray(payload.bikes)) payload.bikes = []
        payload.bikes.push(rec.d)
        break
      case 'customer':
        if (!Array.isArray(payload.customers)) payload.customers = []
        payload.customers.push(rec.d)
        break
      case 'part':
        if (!Array.isArray(payload.parts)) payload.parts = []
        payload.parts.push(rec.d)
        break
      case 'privatePart':
        if (!payload.privateParts || typeof payload.privateParts !== 'object') {
          payload.privateParts = {}
        }
        if (rec.id) payload.privateParts[rec.id] = rec.d
        break
      case 'shopPage':
        if (!Array.isArray(payload.shopPages)) payload.shopPages = []
        payload.shopPages.push(rec.d)
        break
      case 'job':
        if (!Array.isArray(payload.jobs)) payload.jobs = []
        payload.jobs.push(rec.d)
        break
      case 'updateLog':
        if (!Array.isArray(payload.updateLog)) payload.updateLog = []
        payload.updateLog.push(rec.d)
        break
      case 'tombstones':
        if (rec.k && Array.isArray(rec.d)) {
          payload[rec.k] = rec.d
        }
        break
      case 'shopOwnerKeypair':
        if (rec.d && typeof rec.d === 'object') {
          payload.shopOwnerKeypair = rec.d
        }
        break
      case 'extra':
        if (rec.d && typeof rec.d === 'object') {
          Object.assign(payload, rec.d)
        }
        break
      default:
        break
    }
  }

  return payload
}

async function parseJsonlLinesPass(dataText, passphrase) {
  const rawLines = dataText.split('\n')
  // Ignore a single empty trailing element after final '\n'
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop()
  }

  if (rawLines.length === 0) {
    const err = new Error('Backup file is empty.')
    err.code = 'EMPTY_CIPHERTEXT'
    throw err
  }

  let meta = null
  try {
    meta = verifyAndUnwrapPlaintextLine(rawLines[0].trim())
  } catch {
    meta = null
  }

  if (!meta || meta.t !== 'meta' || meta.fmt !== JSONL_BACKUP_FORMAT) {
    return {
      metaValid: false,
      meta: null,
      records: [],
      skippedLines: rawLines.length,
      authFailures: 0,
      truncated: !dataText.endsWith('\n')
    }
  }

  const encrypted = Boolean(meta.enc)
  let key = null
  if (encrypted) {
    const cleanPass = String(passphrase || '').trim()
    if (!cleanPass) {
      const err = new Error('Passphrase required for encrypted data.')
      err.code = 'MISSING_PASSPHRASE'
      throw err
    }
    const subtle = getSubtleCrypto()
    if (!subtle) {
      const err = new Error('Web Crypto API is required')
      err.code = 'CRYPTO_UNAVAILABLE'
      throw err
    }
    const saltBytes = hexToBytes(meta.salt)
    if (!saltBytes || saltBytes.length !== 16) {
      return {
        metaValid: false,
        meta,
        records: [],
        skippedLines: rawLines.length,
        authFailures: 0,
        truncated: false
      }
    }
    key = await E2EE.getKey(cleanPass, saltBytes)
  }

  const dec = new TextDecoder()
  const subtle = encrypted ? getSubtleCrypto() : null
  const records = []
  let skippedLines = 0
  let authFailures = 0

  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i].trim()
    if (!line) continue
    if (encrypted) {
      if (!line.startsWith('ENC:')) {
        skippedLines++
        continue
      }
      let bytes
      try {
        bytes = new Uint8Array(base64ToArrayBuffer(line.slice(4)))
      } catch {
        skippedLines++
        continue
      }
      if (bytes.length <= 28) {
        skippedLines++
        continue
      }
      const iv = bytes.subarray(0, 12)
      const ciphertext = bytes.subarray(12)
      try {
        const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext)
        const parsed = JSON.parse(dec.decode(new Uint8Array(plainBuf)))
        if (parsed && typeof parsed === 'object') {
          records.push(parsed)
        } else {
          skippedLines++
        }
      } catch (err) {
        skippedLines++
        if (err && err.name === 'OperationError') {
          authFailures++
        }
      }
    } else {
      try {
        const parsed = verifyAndUnwrapPlaintextLine(line)
        records.push(parsed)
      } catch {
        skippedLines++
      }
    }
  }

  return {
    metaValid: true,
    meta,
    records,
    skippedLines,
    authFailures,
    truncated: false
  }
}

/**
 * Parse a Bikefix backup file (JSONL `bikefix-jsonl-v1`, legacy `.json`, or legacy `ENC:...`).
 * Returns `{ payload, stats }` where `stats` reports recovery details.
 */
export async function parseBackupFile(rawText, passphrase = '') {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) {
    const err = new Error('Backup file is empty.')
    err.code = 'EMPTY_CIPHERTEXT'
    throw err
  }

  // Legacy single-blob encrypted backup (`ENC:...`)
  if (trimmed.startsWith('ENC:')) {
    const payload = await E2EE.decrypt(trimmed, passphrase)
    return {
      payload,
      stats: {
        format: 'legacy-enc',
        encrypted: true,
        recoveredCount: 1,
        skippedLines: 0,
        rsRepairedBytes: 0,
        rsPresent: false,
        truncated: false
      }
    }
  }

  const { dataText, trailer, trailerCorrupt } = splitDataAndRsTrailer(rawText)
  const looksLikeJsonl =
    trailer !== null ||
    trailerCorrupt ||
    isJsonlBackupText(dataText) ||
    (dataText.includes('\nENC:') && dataText.includes(JSONL_BACKUP_FORMAT))

  // Legacy single-object JSON backup
  if (!looksLikeJsonl) {
    const payload = JSON.parse(trimmed)
    return {
      payload,
      stats: {
        format: 'legacy-json',
        encrypted: false,
        recoveredCount: 1,
        skippedLines: 0,
        rsRepairedBytes: 0,
        rsPresent: false,
        truncated: false
      }
    }
  }

  // Fast path: parse lines directly without invoking RS decoder
  let pass = await parseJsonlLinesPass(dataText, passphrase)
  let rsRepairedBytes = 0
  let uncorrectableBlocks = 0

  // If any line (or the meta header) failed and a valid RS trailer exists with matching length,
  // attempt Reed-Solomon byte repair and re-parse.
  const needsRepair = !pass.metaValid || pass.skippedLines > 0
  if (needsRepair && trailer) {
    const enc = new TextEncoder()
    const rawDataBytes = enc.encode(dataText)
    if (rawDataBytes.length === trailer.dataBytes) {
      const rsRes = decodeInterleavedRS(rawDataBytes, trailer.parity, trailer.interleave)
      rsRepairedBytes = rsRes.repairedBytes
      uncorrectableBlocks = rsRes.uncorrectableBlocks
      if (rsRes.repairedBytes > 0) {
        const repairedText = new TextDecoder().decode(rsRes.data)
        const repairedPass = await parseJsonlLinesPass(repairedText, passphrase)
        if (
          repairedPass.metaValid &&
          (!pass.metaValid ||
            repairedPass.records.length > pass.records.length ||
            repairedPass.skippedLines < pass.skippedLines)
        ) {
          pass = repairedPass
        }
      }
    }
  }

  if (!pass.metaValid) {
    const err = new Error('Backup file header is corrupted and could not be repaired.')
    err.code = 'CORRUPTED_PAYLOAD'
    throw err
  }

  // Wrong passphrase check: if encrypted, nothing decrypted, and GCM auth failed
  if (pass.meta.enc && pass.records.length === 0 && pass.authFailures > 0) {
    const err = new Error(
      'Wrong password or passphrase — could not decrypt this data. Check for typos (passwords are case-sensitive) and try again.'
    )
    err.code = 'WRONG_PASSPHRASE'
    throw err
  }

  if (pass.records.length === 0 && pass.skippedLines > 0) {
    const err = new Error('Backup file appears corrupted or incomplete.')
    err.code = 'CORRUPTED_PAYLOAD'
    throw err
  }

  const payload = assemblePayloadFromRecords(pass.meta, pass.records)
  const truncated =
    trailerCorrupt ||
    (Boolean(pass.meta.rs) && trailer === null) ||
    (trailer === null && pass.skippedLines > 0)
  return {
    payload,
    stats: {
      format: JSONL_BACKUP_FORMAT,
      encrypted: Boolean(pass.meta.enc),
      recoveredCount: pass.records.length,
      skippedLines: pass.skippedLines,
      rsRepairedBytes,
      rsPresent: trailer !== null,
      rsUncorrectableBlocks: uncorrectableBlocks,
      truncated
    }
  }
}
