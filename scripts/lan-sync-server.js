#!/usr/bin/env node
/**
 * Bikefix Zero-Knowledge Local LAN Sync Server
 * --------------------------------------------
 * Syncs workshop tablets/PCs over local shop Wi-Fi WITHOUT Firebase/Firestore.
 * Zero external npm dependencies (uses only Node.js built-ins).
 *
 * Security: Accepts and stores ONLY AES-256-GCM encrypted (`ENC:...`) blobs.
 * The server never sees customer names, phone numbers, jobs, bikes, or prices.
 *
 * Usage:
 *   npm run lan-sync
 *   PORT=8787 node scripts/lan-sync-server.js
 */

import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)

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

function setCorsHeaders(res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Access-Control-Allow-Methods', 'GET, PUT, OPTIONS')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
}

function sendJson(res, status, obj) {
  setCorsHeaders(res)
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(obj))
}

export function createLanSyncServer(options = {}) {
  const dataFile = options.dataFile || null
  const channels = new Map()
  const sseClients = new Map()

  if (dataFile && fs.existsSync(dataFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(dataFile, 'utf8'))
      if (saved && typeof saved === 'object') {
        Object.entries(saved).forEach(([code, entry]) => {
          if (entry && typeof entry.ciphertext === 'string' && entry.ciphertext.startsWith('ENC:')) {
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
    try {
      const obj = Object.fromEntries(channels.entries())
      fs.writeFileSync(dataFile, JSON.stringify(obj, null, 2), 'utf8')
    } catch (err) {
      console.warn('[lan-sync] Disk persist warning:', err.message)
    }
  }

  function broadcastSse(code, entry) {
    const clients = sseClients.get(code)
    if (!clients || clients.size === 0) return
    const msg = `data: ${JSON.stringify(entry)}\n\n`
    clients.forEach((clientRes) => {
      try {
        clientRes.write(msg)
      } catch {
        clients.delete(clientRes)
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
      sendJson(res, 200, {
        ok: true,
        service: 'bikefix-lan-sync',
        channels: channels.size
      })
      return
    }

    const eventsMatch = pathname.match(/^\/sync\/([A-Za-z0-9_-]{3,64})\/events$/)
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
        res.write(`data: ${JSON.stringify(existing)}\n\n`)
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

    const syncMatch = pathname.match(/^\/sync\/([A-Za-z0-9_-]{3,64})$/)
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
        let body = ''
        let tooLarge = false
        req.on('data', (chunk) => {
          body += chunk
          if (body.length > 10 * 1024 * 1024) {
            tooLarge = true
            req.destroy()
          }
        })
        req.on('end', () => {
          if (tooLarge) {
            sendJson(res, 413, { error: 'Payload too large (max 10 MB)' })
            return
          }
          try {
            const parsed = JSON.parse(body || '{}')
            if (typeof parsed.ciphertext !== 'string' || !parsed.ciphertext.startsWith('ENC:')) {
              sendJson(res, 400, {
                error: 'Zero-knowledge requirement: ciphertext must start with ENC:'
              })
              return
            }
            const entry = {
              ciphertext: parsed.ciphertext,
              writerId: String(parsed.writerId || ''),
              updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now()
            }
            channels.set(code, entry)
            persistToDisk()
            broadcastSse(code, entry)
            sendJson(res, 200, { ok: true, code, updatedAt: entry.updatedAt })
          } catch {
            sendJson(res, 400, { error: 'Invalid JSON body' })
          }
        })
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
      sseClients.forEach((clients) => {
        clients.forEach((clientRes) => {
          try {
            clientRes.end()
          } catch {
            // ignore
          }
        })
        clients.clear()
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
    process.env.LAN_SYNC_DATA_FILE || path.resolve(process.cwd(), '.lan-sync-data.json')
  const instance = createLanSyncServer({ dataFile })
  instance
    .listen(port, '0.0.0.0')
    .then(({ port: boundPort }) => {
      const ips = getLocalLanAddresses()
      console.log(`Bikefix Local LAN Sync Server running (Zero-Knowledge ENC: only)`)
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
