#!/usr/bin/env node
/**
 * Bikefix Zero-Knowledge Local LAN Sync Server
 * --------------------------------------------
 * Syncs workshop tablets/PCs over local shop Wi-Fi WITHOUT Firebase/Firestore.
 * Zero external npm dependencies (uses only Node.js built-ins).
 *
 * Sharded Encrypted Buckets (keeps blobs small even with 800+ parts & images):
 * - /workshop_sync/:code/jobs
 * - /workshop_sync/:code/bikes
 * - /workshop_sync/:code/parts
 * - /workshop_sync/:code/pages
 * - /workshop_sync/:code/buckets   (GET all 4 encrypted buckets at once)
 * - /workshop_sync/:code/events    (SSE live push for all buckets)
 *
 * Security:
 * - Zero-Knowledge: Accepts and stores ONLY AES-256-GCM encrypted (`ENC:...`) blobs.
 * - Cryptographic Auth: Verifies ECDSA P-256 (SHA-256) public-key signatures on every PUT.
 * - Channel Ownership: Pins `ownerPublicKey` on first write and only permits subsequent writes
 *   from `ownerPublicKey`, `allowedPublicKeys`, or a device presenting an owner-signed `pairingProof`.
 *
 * Usage:
 *   npm run lan-sync
 *   PORT=8787 node scripts/lan-sync-server.js
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { webcrypto, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const subtle = webcrypto.subtle
export const VALID_SYNC_BUCKETS = ['jobs', 'bikes', 'parts', 'pages']

function timingSafeEqualHex(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const cleanA = a.trim().toLowerCase()
  const cleanB = b.trim().toLowerCase()
  if (!cleanA || cleanA.length !== cleanB.length) return false
  try {
    return timingSafeEqual(Buffer.from(cleanA, 'utf8'), Buffer.from(cleanB, 'utf8'))
  } catch {
    return false
  }
}

function getLocalLanAddresses() {
  const nets = os.networkInterfaces()
  const addrs = []
  for (const iface of Object.values(nets)) {
    for (const info of iface || []) {
      if (info && info.family === 'IPv4' && !info.internal) {
        addrs.push(info.address)
      }
    }
  }
  return addrs
}

function getServerLanAddresses(server) {
  const address = server.address()
  if (!address || typeof address !== 'object') return []
  if (address.address === '0.0.0.0' || address.address === '::') {
    return getLocalLanAddresses()
  }
  if (address.family === 'IPv4' && !address.address.startsWith('127.')) {
    return [address.address]
  }
  return []
}

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, POST, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}

function sendJson(res, status, obj) {
  setCorsHeaders(res)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

function base64ToUint8Array(b64) {
  return new Uint8Array(Buffer.from(String(b64 || ''), 'base64'))
}

async function verifyEcdsaSignature(publicKeyBase64, signatureBase64, payloadStr) {
  if (!publicKeyBase64 || !signatureBase64 || typeof payloadStr !== 'string') {
    return false
  }
  try {
    const pubKey = await subtle.importKey(
      'spki',
      base64ToUint8Array(publicKeyBase64),
      { name: 'ECDSA', namedCurve: 'P-256' },
      false,
      ['verify']
    )
    const sigBytes = base64ToUint8Array(signatureBase64)
    const dataBytes = new TextEncoder().encode(payloadStr)
    return await subtle.verify(
      { name: 'ECDSA', hash: { name: 'SHA-256' } },
      pubKey,
      sigBytes,
      dataBytes
    )
  } catch {
    return false
  }
}

export function buildLanSyncSignaturePayload(code, ciphertext, updatedAt, bucket = '') {
  const base = {
    code: String(code || '').toUpperCase(),
    ...(bucket ? { bucket } : {}),
    ciphertext,
    updatedAt
  }
  return JSON.stringify(base)
}

export function buildLanPairingProofPayload(code, grantedAt) {
  return JSON.stringify({
    type: 'lan_pair',
    code: String(code || '').toUpperCase(),
    grantedAt
  })
}

export function buildLanRevokePayload(code, targetPublicKey, recoveryKeyHash) {
  return `${String(code || '').trim().toUpperCase()}:revoke_sync:${targetPublicKey}:${recoveryKeyHash}`
}

export function buildLanRecoveryHashPayload(code, recoveryKeyHash) {
  return `${String(code || '').trim().toUpperCase()}:set_recovery:${recoveryKeyHash}`
}

export function buildLanBookingRequestPayload(shopId, requestId, ciphertext) {
  return `shop_booking:${String(shopId || '').trim()}:${String(requestId || '').trim()}:${String(ciphertext || '')}`
}

export function buildLanBookingAckPayload(shopId, requestId, status) {
  return `shop_booking_ack:${String(shopId || '').trim()}:${String(requestId || '').trim()}:${String(status || '').trim()}`
}

const MAX_BOOKING_BODY_BYTES = 2 * 1024 * 1024
const MAX_BOOKINGS_PER_SHOP = 200

export const DEFAULT_MAX_BODY_BYTES = 50 * 1024 * 1024

export function createLanSyncServer(options = {}) {
  const dataFile = options.dataFile || null
  const envLimit = Number(process.env.LAN_SYNC_MAX_BODY_BYTES)
  const configuredLimit = Number(options.maxBodyBytes ?? envLimit)
  const maxBodyBytes =
    Number.isFinite(configuredLimit) && configuredLimit >= 1024
      ? Math.floor(configuredLimit)
      : DEFAULT_MAX_BODY_BYTES
  // Each channel stores: { ownerPublicKey, allowedPublicKeys, buckets: { jobs, bikes, parts, pages }, ciphertext?, updatedAt }
  const channels = new Map()
  const sseClients = new Map()
  // Walk-in / customer zero-knowledge booking dropbox keyed by shopId (isolated from staff sync channels)
  const bookingInboxes = new Map()
  const bookingSseClients = new Map()

  if (dataFile && fs.existsSync(dataFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
      if (saved && typeof saved === 'object') {
        Object.entries(saved).forEach(([code, entry]) => {
          if (entry && typeof entry === 'object') {
            channels.set(code, entry)
          }
        })
      }
    } catch {
      // ignore corrupt or empty initial file
    }
  }

  function persistToDisk() {
    if (!dataFile) return
    const tmpFile = `${dataFile}.${process.pid}.${Date.now()}.tmp`
    try {
      const obj = Object.fromEntries(channels.entries())
      fs.writeFileSync(tmpFile, JSON.stringify(obj, null, 2), 'utf8')
      fs.renameSync(tmpFile, dataFile)
    } catch (err) {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile)
      } catch {
        // ignore cleanup error
      }
      console.warn('[lan-sync] Disk persist warning:', err.message)
    }
  }

  function broadcastSse(code, payload) {
    const clients = sseClients.get(code)
    if (!clients || clients.size === 0) return
    const msg = `data: ${JSON.stringify(payload)}\n\n`
    clients.forEach((clientRes) => {
      try {
        clientRes.write(msg)
      } catch {
        clients.delete(clientRes)
      }
    })
  }

  function broadcastBookingSse(shopId, record) {
    const clients = bookingSseClients.get(shopId)
    if (!clients || clients.size === 0) return
    const msg = `data: ${JSON.stringify(record)}\n\n`
    clients.forEach((clientRes) => {
      try {
        clientRes.write(msg)
      } catch {
        clients.delete(clientRes)
      }
    })
  }

  function readJsonBody(req, res, limitBytes, onJson) {
    const chunks = []
    let totalBytes = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      if (tooLarge) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += buf.length
      if (totalBytes > limitBytes) {
        tooLarge = true
        req.resume()
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => {
      if (tooLarge) {
        sendJson(res, 413, { error: 'Request body too large' })
        return
      }
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
        Promise.resolve(onJson(parsed)).catch(() => {
          sendJson(res, 500, { error: 'Internal server error' })
        })
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' })
      }
    })
  }

  async function handleSignedPut(req, res, code, bucket = '') {
    const chunks = []
    let totalBytes = 0
    let tooLarge = false
    req.on('data', (chunk) => {
      if (tooLarge) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      totalBytes += buf.length
      if (totalBytes > maxBodyBytes) {
        tooLarge = true
        req.resume()
        return
      }
      chunks.push(buf)
    })
    req.on('end', async () => {
      if (tooLarge) {
        const limitMb = Math.round((maxBodyBytes / (1024 * 1024)) * 10) / 10
        sendJson(res, 413, {
          error: `Payload too large (max ${limitMb >= 1 ? `${limitMb} MB` : `${maxBodyBytes} bytes`})`
        })
        return
      }
      const body = Buffer.concat(chunks).toString('utf8')
      try {
        const parsed = JSON.parse(body || '{}')
        if (typeof parsed.ciphertext !== 'string' || !parsed.ciphertext.startsWith('ENC:')) {
          sendJson(res, 400, {
            error: 'Zero-knowledge requirement: ciphertext must start with ENC:'
          })
          return
        }
        const writerPublicKey = String(parsed.writerPublicKey || '').trim()
        const signature = String(parsed.signature || '').trim()
        const updatedAt = typeof parsed.updatedAt === 'number' ? parsed.updatedAt : null
        if (!writerPublicKey || !signature || updatedAt === null) {
          sendJson(res, 401, {
            error: 'ECDSA writerPublicKey, signature, and numeric updatedAt are required'
          })
          return
        }

        // 1. Verify ECDSA P-256 signature
        const sigPayload = buildLanSyncSignaturePayload(code, parsed.ciphertext, updatedAt, bucket)
        const sigValid = await verifyEcdsaSignature(writerPublicKey, signature, sigPayload)
        if (!sigValid) {
          sendJson(res, 403, { error: 'Invalid ECDSA P-256 signature' })
          return
        }

        // 2. Enforce channel ownership & allowedPublicKeys
        const existing = channels.get(code)
        let ownerPublicKey = writerPublicKey
        let allowedPublicKeys = Array.from(
          new Set([
            writerPublicKey,
            ...(Array.isArray(parsed.allowedPublicKeys)
              ? parsed.allowedPublicKeys.filter((pk) => typeof pk === 'string' && pk.trim()).map((pk) => pk.trim())
              : [])
          ])
        )
        let revokedList = []
        let recoveryKeyHash =
          typeof parsed.recoveryKeyHash === 'string'
            ? parsed.recoveryKeyHash.trim().toLowerCase()
            : ''

        if (existing && existing.ownerPublicKey) {
          ownerPublicKey = existing.ownerPublicKey
          recoveryKeyHash =
            typeof existing.recoveryKeyHash === 'string' ? existing.recoveryKeyHash : ''
          const currentAllowed = new Set([
            existing.ownerPublicKey,
            ...(Array.isArray(existing.allowedPublicKeys) ? existing.allowedPublicKeys : [])
          ])
          const revokedPublicKeys = new Set([
            ...(Array.isArray(existing.revokedPublicKeys) ? existing.revokedPublicKeys : [])
          ])
          if (revokedPublicKeys.has(writerPublicKey)) {
            sendJson(res, 403, { error: 'This device key has been revoked' })
            return
          }

          if (!currentAllowed.has(writerPublicKey)) {
            const proof = parsed.pairingProof
            let proofValid = false
            if (proof && typeof proof.grantedAt === 'number' && proof.ownerSignature) {
              const proofPayload = buildLanPairingProofPayload(code, proof.grantedAt)
              proofValid = await verifyEcdsaSignature(
                existing.ownerPublicKey,
                proof.ownerSignature,
                proofPayload
              )
            }
            if (!proofValid) {
              sendJson(res, 403, {
                error: 'Unauthorized public key for this sync channel'
              })
              return
            }
            currentAllowed.add(writerPublicKey)
          }

          if (writerPublicKey === existing.ownerPublicKey) {
            if (Array.isArray(parsed.revokedPublicKeys)) {
              parsed.revokedPublicKeys.forEach((pk) => {
                const cleanPk = typeof pk === 'string' ? pk.trim() : ''
                if (cleanPk && cleanPk !== existing.ownerPublicKey) {
                  revokedPublicKeys.add(cleanPk)
                }
              })
            }
            if (Array.isArray(parsed.allowedPublicKeys)) {
              parsed.allowedPublicKeys.forEach((pk) => {
                const cleanPk = typeof pk === 'string' ? pk.trim() : ''
                if (cleanPk && !revokedPublicKeys.has(cleanPk)) {
                  currentAllowed.add(cleanPk)
                }
              })
            }
            revokedPublicKeys.forEach((pk) => currentAllowed.delete(pk))
            if (typeof parsed.recoveryKeyHash === 'string' && parsed.recoveryKeyHash.trim()) {
              recoveryKeyHash = parsed.recoveryKeyHash.trim().toLowerCase()
            }
          }
          allowedPublicKeys = Array.from(currentAllowed)
          revokedList = Array.from(revokedPublicKeys)
        }

        const bucketRecord = {
          bucket: bucket || 'all',
          ciphertext: parsed.ciphertext,
          writerId: String(parsed.writerId || ''),
          writerPublicKey,
          signature,
          updatedAt
        }

        const nextChannel = {
          ...(existing || {}),
          ownerPublicKey,
          allowedPublicKeys,
          recoveryKeyHash:
            recoveryKeyHash ||
            (writerPublicKey === ownerPublicKey &&
            typeof parsed.recoveryKeyHash === 'string'
              ? parsed.recoveryKeyHash.trim().toLowerCase()
              : ''),
          revokedPublicKeys:
            typeof revokedList !== 'undefined'
              ? revokedList
              : (existing?.revokedPublicKeys || []),
          buckets: { ...((existing && existing.buckets) || {}) },
          updatedAt: Math.max((existing && existing.updatedAt) || 0, updatedAt)
        }

        if (bucket) {
          nextChannel.buckets[bucket] = bucketRecord
        } else {
          nextChannel.ciphertext = parsed.ciphertext
          nextChannel.writerId = bucketRecord.writerId
          nextChannel.writerPublicKey = writerPublicKey
          nextChannel.signature = signature
        }

        channels.set(code, nextChannel)
        persistToDisk()
        broadcastSse(code, bucketRecord)
        sendJson(res, 200, {
          ok: true,
          code,
          bucket: bucket || 'all',
          verified: true,
          ownerPublicKey,
          allowedPublicKeysCount: allowedPublicKeys.length,
          updatedAt
        })
      } catch {
        sendJson(res, 400, { error: 'Invalid JSON body' })
      }
    })
  }

  const server = http.createServer((req, res) => {
    setCorsHeaders(res)
    if (req.method === 'OPTIONS') {
      res.writeHead(204)
      res.end()
      return
    }

    const urlObj = new URL(req.url || '/', 'http://localhost')
    const pathname = urlObj.pathname

    if (req.method === 'GET' && pathname === '/health') {
      const address = server.address()
      sendJson(res, 200, {
        ok: true,
        service: 'bikefix-lan-sync',
        addresses: getServerLanAddresses(server),
        port: typeof address === 'object' && address ? address.port : 8787,
        ecdsaVerified: true,
        shardedBuckets: VALID_SYNC_BUCKETS,
        bookingInbox: true,
        maxBodyBytes,
        channels: channels.size
      })
      return
    }

    // Isolated zero-knowledge walk-in booking dropbox: /booking_inbox/:shopId[/events|/:requestId/ack]
    const bookingEventsMatch = pathname.match(/^\/booking_inbox\/([A-Za-z0-9_-]{3,80})\/events$/)
    if (req.method === 'GET' && bookingEventsMatch) {
      const shopId = bookingEventsMatch[1]
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.write(': connected\n\n')
      if (!bookingSseClients.has(shopId)) bookingSseClients.set(shopId, new Set())
      bookingSseClients.get(shopId).add(res)

      const pending = (bookingInboxes.get(shopId) || []).filter((r) => r && r.status === 'pending')
      pending.forEach((rec) => {
        res.write(`data: ${JSON.stringify(rec)}\n\n`)
      })

      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          clearInterval(heartbeat)
        }
      }, 25000)

      req.on('close', () => {
        clearInterval(heartbeat)
        const set = bookingSseClients.get(shopId)
        if (set) set.delete(res)
      })
      return
    }

    const bookingAckMatch = pathname.match(
      /^\/booking_inbox\/([A-Za-z0-9_-]{3,80})\/([A-Za-z0-9_-]{3,80})\/ack$/
    )
    if (req.method === 'POST' && bookingAckMatch) {
      const shopId = bookingAckMatch[1]
      const requestId = bookingAckMatch[2]
      readJsonBody(req, res, 64 * 1024, async (parsed) => {
        const status = String(parsed.status || 'imported').trim() || 'imported'
        const ackPublicKey = String(parsed.ackPublicKey || '').trim()
        const ackSignature = String(parsed.ackSignature || '').trim()
        if (!ackPublicKey || !ackSignature) {
          sendJson(res, 400, { error: 'ECDSA ackPublicKey and ackSignature are required' })
          return
        }
        const ackPayload = buildLanBookingAckPayload(shopId, requestId, status)
        if (!(await verifyEcdsaSignature(ackPublicKey, ackSignature, ackPayload))) {
          sendJson(res, 403, { error: 'Invalid booking ack ECDSA signature' })
          return
        }
        const list = bookingInboxes.get(shopId) || []
        const rec = list.find((r) => r && r.requestId === requestId)
        if (rec) {
          rec.status = status
          rec.ackPublicKey = ackPublicKey
          rec.ackAt = Date.now()
        }
        sendJson(res, 200, { ok: true, shopId, requestId, status })
      })
      return
    }

    const bookingShopMatch = pathname.match(/^\/booking_inbox\/([A-Za-z0-9_-]{3,80})$/)
    if (bookingShopMatch) {
      const shopId = bookingShopMatch[1]
      if (req.method === 'GET') {
        const pending = (bookingInboxes.get(shopId) || []).filter((r) => r && r.status === 'pending')
        sendJson(res, 200, { shopId, requests: pending })
        return
      }
      if (req.method === 'POST') {
        readJsonBody(req, res, MAX_BOOKING_BODY_BYTES, async (parsed) => {
          const requestId = String(parsed.requestId || '').trim()
          const ciphertext = typeof parsed.ciphertext === 'string' ? parsed.ciphertext : ''
          const writerPublicKey = String(parsed.writerPublicKey || '').trim()
          const signature = String(parsed.signature || '').trim()
          if (!requestId || !/^[A-Za-z0-9_-]{3,80}$/.test(requestId)) {
            sendJson(res, 400, { error: 'Valid requestId is required' })
            return
          }
          if (!ciphertext.startsWith('ENC:')) {
            sendJson(res, 400, {
              error: 'Zero-knowledge requirement: ciphertext must start with ENC:'
            })
            return
          }
          if (!writerPublicKey || !signature) {
            sendJson(res, 401, { error: 'ECDSA writerPublicKey and signature are required' })
            return
          }
          const sigPayload = buildLanBookingRequestPayload(shopId, requestId, ciphertext)
          if (!(await verifyEcdsaSignature(writerPublicKey, signature, sigPayload))) {
            sendJson(res, 403, { error: 'Invalid ECDSA P-256 booking signature' })
            return
          }

          const list = bookingInboxes.get(shopId) || []
          const existingIdx = list.findIndex((r) => r && r.requestId === requestId)
          if (existingIdx !== -1 && list[existingIdx].writerPublicKey !== writerPublicKey) {
            sendJson(res, 403, { error: 'Cannot overwrite booking request from another key' })
            return
          }

          const record = {
            shopId,
            requestId,
            ciphertext,
            writerPublicKey,
            signature,
            status: 'pending',
            createdAt: Date.now()
          }
          if (existingIdx !== -1) {
            list[existingIdx] = record
          } else {
            list.push(record)
            if (list.length > MAX_BOOKINGS_PER_SHOP) {
              list.splice(0, list.length - MAX_BOOKINGS_PER_SHOP)
            }
          }
          bookingInboxes.set(shopId, list)
          broadcastBookingSse(shopId, record)
          sendJson(res, 200, { ok: true, shopId, requestId, status: 'pending', viaLan: true })
        })
        return
      }
    }

    const eventsMatch = pathname.match(/^\/workshop_sync\/([A-Za-z0-9_-]{3,64})\/events$/)
    if (req.method === 'GET' && eventsMatch) {
      const code = eventsMatch[1].toUpperCase()
      res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.write(': connected\n\n')
      if (!sseClients.has(code)) sseClients.set(code, new Set())
      sseClients.get(code).add(res)

      const existing = channels.get(code)
      if (existing) {
        if (existing.buckets) {
          VALID_SYNC_BUCKETS.forEach((b) => {
            if (existing.buckets[b]) {
              res.write(`data: ${JSON.stringify(existing.buckets[b])}\n\n`)
            }
          })
        } else if (existing.ciphertext) {
          res.write(`data: ${JSON.stringify(existing)}\n\n`)
        }
      }

      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          clearInterval(heartbeat)
        }
      }, 25000)

      req.on('close', () => {
        clearInterval(heartbeat)
        const set = sseClients.get(code)
        if (set) set.delete(res)
      })
      return
    }

    // GET all sharded buckets for a sync channel in one request
    const allBucketsMatch = pathname.match(/^\/workshop_sync\/([A-Za-z0-9_-]{3,64})\/buckets$/)
    if (req.method === 'GET' && allBucketsMatch) {
      const code = allBucketsMatch[1].toUpperCase()
      const entry = channels.get(code)
      if (!entry) {
        sendJson(res, 404, { error: 'Channel empty' })
        return
      }
      sendJson(res, 200, {
        code,
        ownerPublicKey: entry.ownerPublicKey || '',
        allowedPublicKeys: entry.allowedPublicKeys || [],
        buckets: entry.buckets || {},
        ...(entry.ciphertext ? { legacyCiphertext: entry.ciphertext } : {}),
        updatedAt: entry.updatedAt || 0
      })
      return
    }

    // Sharded per-bucket endpoints: /workshop_sync/:code/(jobs|bikes|parts|pages)
    const bucketMatch = pathname.match(
      /^\/workshop_sync\/([A-Za-z0-9_-]{3,64})\/(jobs|bikes|parts|pages)$/
    )
    if (bucketMatch) {
      const code = bucketMatch[1].toUpperCase()
      const bucket = bucketMatch[2]
      if (req.method === 'GET') {
        const entry = channels.get(code)
        const bRec = entry && entry.buckets && entry.buckets[bucket]
        if (!bRec) {
          sendJson(res, 404, { error: `Bucket "${bucket}" empty` })
          return
        }
        sendJson(res, 200, bRec)
        return
      }
      if (req.method === 'PUT') {
        handleSignedPut(req, res, code, bucket)
        return
      }
    }

    const devicesMatch = pathname.match(/^\/workshop_sync\/([A-Za-z0-9_-]{3,64})\/devices$/)
    if (req.method === 'GET' && devicesMatch) {
      const code = devicesMatch[1].toUpperCase()
      const entry = channels.get(code)
      if (!entry || !entry.ownerPublicKey) {
        sendJson(res, 200, {
          ownerPublicKey: '',
          allowedPublicKeys: [],
          revokedPublicKeys: [],
          hasRecoveryCode: false
        })
        return
      }
      sendJson(res, 200, {
        ownerPublicKey: entry.ownerPublicKey,
        allowedPublicKeys: Array.isArray(entry.allowedPublicKeys) ? entry.allowedPublicKeys : [],
        revokedPublicKeys: Array.isArray(entry.revokedPublicKeys) ? entry.revokedPublicKeys : [],
        hasRecoveryCode: Boolean(entry.recoveryKeyHash)
      })
      return
    }

    const recoveryMatch = pathname.match(/^\/workshop_sync\/([A-Za-z0-9_-]{3,64})\/recovery$/)
    if (req.method === 'POST' && recoveryMatch) {
      const code = recoveryMatch[1].toUpperCase()
      const MAX_CTRL_BYTES = 64 * 1024
      const chunks = []
      let totalBytes = 0
      let tooLarge = false
      req.on('data', (chunk) => {
        if (tooLarge) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += buf.length
        if (totalBytes > MAX_CTRL_BYTES) {
          tooLarge = true
          req.resume()
          return
        }
        chunks.push(buf)
      })
      req.on('end', async () => {
        if (tooLarge) {
          sendJson(res, 413, { error: 'Recovery request body too large' })
          return
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          const recoveryKeyHash = String(parsed.recoveryKeyHash || '').trim().toLowerCase()
          const ownerPublicKey = String(parsed.ownerPublicKey || '').trim()
          const signature = String(parsed.signature || '').trim()
          const entry = channels.get(code)
          if (!entry || !entry.ownerPublicKey) {
            sendJson(res, 404, { error: 'Channel empty' })
            return
          }
          if (!recoveryKeyHash || !ownerPublicKey || !signature) {
            sendJson(res, 400, { error: 'Missing recovery fields' })
            return
          }
          if (ownerPublicKey !== entry.ownerPublicKey) {
            sendJson(res, 403, { error: 'Only the channel owner can set the Recovery Code' })
            return
          }
          const payload = buildLanRecoveryHashPayload(code, recoveryKeyHash)
          if (!await verifyEcdsaSignature(ownerPublicKey, signature, payload)) {
            sendJson(res, 403, { error: 'Invalid owner signature' })
            return
          }
          entry.recoveryKeyHash = recoveryKeyHash
          channels.set(code, entry)
          persistToDisk()
          sendJson(res, 200, { ok: true, hasRecoveryCode: true })
        } catch {
          sendJson(res, 400, { error: 'Invalid recovery request' })
        }
      })
      return
    }

    const revokeMatch = pathname.match(/^\/workshop_sync\/([A-Za-z0-9_-]{3,64})\/revoke$/)
    if (req.method === 'POST' && revokeMatch) {
      const code = revokeMatch[1].toUpperCase()
      const MAX_CTRL_BYTES = 64 * 1024
      const chunks = []
      let totalBytes = 0
      let tooLarge = false
      req.on('data', (chunk) => {
        if (tooLarge) return
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        totalBytes += buf.length
        if (totalBytes > MAX_CTRL_BYTES) {
          tooLarge = true
          req.resume()
          return
        }
        chunks.push(buf)
      })
      req.on('end', async () => {
        if (tooLarge) {
          sendJson(res, 413, { error: 'Revocation request body too large' })
          return
        }
        try {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
          const targetPublicKey = String(parsed.targetPublicKey || '').trim()
          const recoveryKeyHash = String(parsed.recoveryKeyHash || '').trim().toLowerCase()
          const ownerPublicKey = String(parsed.ownerPublicKey || '').trim()
          const signature = String(parsed.signature || '').trim()
          const entry = channels.get(code)
          if (!entry || !entry.ownerPublicKey) {
            sendJson(res, 404, { error: 'Channel empty' })
            return
          }
          if (targetPublicKey === entry.ownerPublicKey) {
            sendJson(res, 400, { error: 'The owner device cannot revoke itself' })
            return
          }
          if (!targetPublicKey || !recoveryKeyHash || !ownerPublicKey || !signature) {
            sendJson(res, 400, { error: 'Missing revocation fields' })
            return
          }
          if (ownerPublicKey !== entry.ownerPublicKey) {
            sendJson(res, 403, { error: 'Only the channel owner can revoke devices' })
            return
          }
          const storedHash = String(entry.recoveryKeyHash || '').trim().toLowerCase()
          if (!storedHash || !timingSafeEqualHex(storedHash, recoveryKeyHash)) {
            sendJson(res, 403, { error: 'Invalid Recovery Code' })
            return
          }
          const payload = buildLanRevokePayload(code, targetPublicKey, recoveryKeyHash)
          if (!await verifyEcdsaSignature(ownerPublicKey, signature, payload)) {
            sendJson(res, 403, { error: 'Invalid owner signature' })
            return
          }
          entry.allowedPublicKeys = (entry.allowedPublicKeys || []).filter((pk) => pk !== targetPublicKey)
          entry.revokedPublicKeys = Array.from(new Set([
            ...(entry.revokedPublicKeys || []),
            targetPublicKey
          ]))
          channels.set(code, entry)
          persistToDisk()
          sendJson(res, 200, {
            ok: true,
            revokedPublicKey: targetPublicKey,
            allowedPublicKeys: entry.allowedPublicKeys,
            revokedPublicKeys: entry.revokedPublicKeys
          })
        } catch {
          sendJson(res, 400, { error: 'Invalid revocation request' })
        }
      })
      return
    }

    // Legacy monolithic channel endpoint: /workshop_sync/:code
    const syncMatch = pathname.match(/^\/workshop_sync\/([A-Za-z0-9_-]{3,64})$/)
    if (syncMatch) {
      const code = syncMatch[1].toUpperCase()
      if (req.method === 'GET') {
        const entry = channels.get(code)
        if (!entry) {
          sendJson(res, 404, { error: 'Channel empty' })
          return
        }
        sendJson(res, 200, entry)
        return
      }
      if (req.method === 'PUT') {
        handleSignedPut(req, res, code, '')
        return
      }
    }

    sendJson(res, 404, { error: 'Not found' })
  })

  return {
    server,
    channels,
    listen(port = 8787, host = '0.0.0.0') {
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
          const addr = server.address()
          resolve({
            port: typeof addr === 'object' && addr ? addr.port : port,
            host
          })
        })
      })
    },
    close() {
      const clientMaps = [sseClients, bookingSseClients]
      clientMaps.forEach((clientMap) => {
        clientMap.forEach((clients) => {
          clients.forEach((clientRes) => {
            try {
              clientRes.end()
            } catch {
              // ignore
            }
          })
          clients.clear()
        })
      })
      return new Promise((resolve) => server.close(() => resolve()))
    }
  }
}

// Run standalone when invoked directly from CLI
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)
if (isDirectRun) {
  const port = Number(process.env.PORT) || 8787
  const dataFile =
    process.env.LAN_SYNC_DATA_FILE || path.resolve(process.cwd(), '.workshop-sync-data.json')
  const instance = createLanSyncServer({ dataFile })
  instance
    .listen(port, '0.0.0.0')
    .then(({ port: boundPort }) => {
      const ips = getLocalLanAddresses()
      console.log(
        `Bikefix Local LAN Sync Server running (Sharded jobs/bikes/parts/pages • Zero-Knowledge ENC: + ECDSA P-256)`
      )
      console.log(`  Local:   http://localhost:${boundPort}`)
      ips.forEach((ip) => {
        console.log(`  Wi-Fi:   http://${ip}:${boundPort}`)
      })
      console.log(`  Storage: ${dataFile}`)
    })
    .catch((err) => {
      console.error('Failed to start LAN sync server:', err)
      process.exit(1)
    })
}
