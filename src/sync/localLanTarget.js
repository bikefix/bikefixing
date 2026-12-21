import { SYNC_BUCKETS } from '../core/geoPricing.js'
import { STORAGE_KEYS, SIGNING_CONTRACTS } from '../core/constants.js'
import { formatUserError, isWrongPassphraseError } from '../core/errorMessages.js'
import { normalizeLanSyncDiscovery } from '../core/lanDiscovery.js'

function isIPv4Address(value) {
  const parts = String(value || '').split('.')
  return (
    parts.length === 4 &&
    parts.every((part) => /^\d{1,3}$/.test(part) && Number(part) >= 0 && Number(part) <= 255) &&
    !String(value).startsWith('127.')
  )
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase()
  return host === 'localhost' || host === '::1' || host.startsWith('127.')
}

function createFetchAbortController() {
  if (typeof AbortController === 'undefined') return null
  const controller = new AbortController()
  try {
    if (typeof Request === 'function') {
      new Request('http://localhost/', { signal: controller.signal })
    }
    return controller
  } catch {
    return null
  }
}

export function createLocalLanSyncTarget(core) {
  return {
  eventSource: null,
  pollTimer: null,
  lastSentCiphertext: null,
  lastSentBucketCiphertexts: {},
  lastUploadedBucketHashes: {},

  getServerUrl() {
    if (typeof localStorage === 'undefined') return ''
    return (localStorage.getItem(STORAGE_KEYS.LAN_SYNC_URL) || '').trim().replace(/\/+$/, '')
  },

  setServerUrl(url) {
    const clean = String(url || '').trim().replace(/\/+$/, '')
    this.lastSentCiphertext = null
    this.lastSentBucketCiphertexts = {}
    this.lastUploadedBucketHashes = {}
    if (typeof localStorage !== 'undefined') {
      try {
        if (clean) localStorage.setItem(STORAGE_KEYS.LAN_SYNC_URL, clean)
        else localStorage.removeItem(STORAGE_KEYS.LAN_SYNC_URL)
      } catch {
        // ignore
      }
    }
    if (core.SyncManager && core.SyncManager.isTargetEnabled('localLan')) {
      this.stopLiveSync()
      if (clean) this.startLiveSync()
    }
    return clean
  },

  getSyncCode() {
    return core.SyncTargets.Firestore.getSyncCode()
  },

  getPairingProof(codeOverride = '') {
    if (typeof localStorage === 'undefined') return null
    const code = String(codeOverride || this.getSyncCode() || '').toUpperCase()
    try {
      const raw = localStorage.getItem(`${STORAGE_KEYS.LAN_PAIR_PROOF_PREFIX}${code}`)
      if (!raw) return null
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed.grantedAt === 'number' && parsed.ownerSignature) {
        return parsed
      }
    } catch {
      // ignore
    }
    return null
  },

  setPairingProof(proof, codeOverride = '') {
    if (typeof localStorage === 'undefined') return
    const code = String(codeOverride || this.getSyncCode() || '').toUpperCase()
    try {
      if (proof && typeof proof.grantedAt === 'number' && proof.ownerSignature) {
        localStorage.setItem(`${STORAGE_KEYS.LAN_PAIR_PROOF_PREFIX}${code}`, JSON.stringify(proof))
      } else {
        localStorage.removeItem(`bikefix_lan_pair_proof_${code}`)
      }
    } catch {
      // ignore
    }
  },

  async createPairingProof(codeOverride = '') {
    const code = String(codeOverride || this.getSyncCode() || '').toUpperCase()
    const kp = await core.CryptoKeys.getOrCreateUserKeyPair()
    const grantedAt = Date.now()
    const proofPayload = JSON.stringify({ type: 'lan_pair', code, grantedAt })
    const ownerSignature = await core.CryptoKeys.signPayload(kp.privateKey, proofPayload)
    const proof = { grantedAt, ownerSignature }
    this.setPairingProof(proof, code)
    return proof
  },

  getDeviceStatus(codeOverride = '') {
    const base = this.getServerUrl()
    const code = String(codeOverride || this.getSyncCode() || '').trim().toUpperCase()
    if (!base || !code) {
      return Promise.resolve({
        ownerPublicKey: '',
        allowedPublicKeys: [],
        revokedPublicKeys: [],
        hasRecoveryCode: false
      })
    }
    return fetch(`${base}/workshop_sync/${encodeURIComponent(code)}/devices`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => ({
        ownerPublicKey: String(data?.ownerPublicKey || '').trim(),
        allowedPublicKeys: Array.isArray(data?.allowedPublicKeys) ? data.allowedPublicKeys : [],
        revokedPublicKeys: Array.isArray(data?.revokedPublicKeys) ? data.revokedPublicKeys : [],
        hasRecoveryCode: Boolean(data?.hasRecoveryCode)
      }))
      .catch(() => ({
        ownerPublicKey: '',
        allowedPublicKeys: [],
        revokedPublicKeys: [],
        hasRecoveryCode: false
      }))
  },

  syncRecoveryCodeHash(recoveryHash) {
    const base = this.getServerUrl()
    const code = String(this.getSyncCode() || '').trim().toUpperCase()
    const cleanHash = String(recoveryHash || '').trim().toLowerCase()
    if (!base || !code || !cleanHash) return Promise.resolve(null)
    return core.CryptoKeys.getOrCreateUserKeyPair().then((ownerKey) => {
      const payload = `${code}:set_recovery:${cleanHash}`
      return core.CryptoKeys.signPayload(ownerKey.privateKey, payload).then((signature) =>
        fetch(`${base}/workshop_sync/${encodeURIComponent(code)}/recovery`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            recoveryKeyHash: cleanHash,
            ownerPublicKey: ownerKey.publicKeyBase64,
            signature
          })
        }).then((res) =>
          res.json().catch(() => ({})).then((body) => {
            if (!res.ok) {
              throw new Error(body.error || `LAN recovery code sync failed (HTTP ${res.status})`)
            }
            return body
          })
        )
      )
    })
  },

  revokeDevice(targetPublicKey, recoveryCode) {
    const base = this.getServerUrl()
    const code = String(this.getSyncCode() || '').trim().toUpperCase()
    const cleanTarget = String(targetPublicKey || '').trim()
    const normalizedRecovery =
      typeof core.SyncManager?.normalizeRecoveryCode === 'function'
        ? core.SyncManager.normalizeRecoveryCode(recoveryCode)
        : String(recoveryCode || '').replace(/\D/g, '')
    if (!base || !code || !cleanTarget || !normalizedRecovery) {
      return Promise.reject(new Error('LAN URL, Sync Code, target device, and Recovery Code are required.'))
    }
    return Promise.all([
      core.CryptoKeys.getOrCreateUserKeyPair(),
      core.CryptoKeys.sha256Hex(normalizedRecovery)
    ]).then(([ownerKey, recoveryHash]) => {
      const payload = SIGNING_CONTRACTS.revokeWorkshopSyncDevice(code, cleanTarget, recoveryHash)
      return core.CryptoKeys.signPayload(ownerKey.privateKey, payload).then((signature) =>
        fetch(`${base}/workshop_sync/${encodeURIComponent(code)}/revoke`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            targetPublicKey: cleanTarget,
            recoveryKeyHash: recoveryHash,
            ownerPublicKey: ownerKey.publicKeyBase64,
            signature
          })
        }).then((res) => res.json().catch(() => ({})).then((body) => {
          if (!res.ok) throw new Error(body.error || `LAN revocation failed (HTTP ${res.status})`)
          return body
        }))
      )
    })
  },

  testConnection(urlOverride = '', { timeoutMs = 5000 } = {}) {
    const base = String(urlOverride || this.getServerUrl() || '')
      .trim()
      .replace(/\/+$/, '')
    if (!base) return Promise.reject(new Error('LAN sync server URL is required.'))
    if (!/^https?:\/\/[^/\s]+/i.test(base)) {
      return Promise.reject(
        new Error('Invalid LAN server URL — it should start with http:// or https:// (e.g. http://192.168.1.50:8787).')
      )
    }
    const controller = createFetchAbortController()
    const timeout = controller ? setTimeout(() => controller.abort(), timeoutMs) : null
    return fetch(`${base}/health`, controller ? { signal: controller.signal } : undefined)
      .catch((fetchErr) => {
        const err = new Error(
          `Could not reach LAN sync server at ${base} (${fetchErr?.message || 'network error'}).`
        )
        err.code = 'NETWORK_ERROR'
        throw err
      })
      .then((res) => {
        if (!res.ok) {
          const err = new Error(`LAN server responded with HTTP ${res.status}`)
          if (res.status === 401 || res.status === 403) err.code = 'UNAUTHORIZED'
          throw err
        }
        return res.json()
      })
      .finally(() => {
        if (timeout) clearTimeout(timeout)
      })
  },

  discoverServer(seedUrls = []) {
    const savedDiscovery = normalizeLanSyncDiscovery(core.state?.lanSyncDiscovery)
    const candidates = [
      ...seedUrls,
      savedDiscovery.serverUrl,
      ...savedDiscovery.addresses.map(
        (address) => `${savedDiscovery.protocol}//${address}:${savedDiscovery.port}`
      ),
      this.getServerUrl(),
      'http://127.0.0.1:8787',
      'http://localhost:8787'
    ]
    const uniqueCandidates = Array.from(
      new Set(
        candidates
          .map((candidate) => String(candidate || '').trim().replace(/\/+$/, ''))
          .filter(Boolean)
      )
    ).slice(0, 20)

    return Promise.all(
      uniqueCandidates.map((candidate) =>
        this.testConnection(candidate, { timeoutMs: 1500 })
          .then((health) => ({ candidate, health }))
          .catch(() => null)
      )
    ).then((results) => {
      const reachable = results.find(
        (result) =>
          result?.health?.ok === true &&
          result.health.service === 'bikefix-lan-sync'
      )
      if (!reachable) return null

      const sourceUrl = new URL(reachable.candidate)
      const addresses = Array.isArray(reachable.health.addresses)
        ? reachable.health.addresses.filter(isIPv4Address)
        : []
      if (isIPv4Address(sourceUrl.hostname)) addresses.push(sourceUrl.hostname)
      const port =
        Number(sourceUrl.port) ||
        (isLoopbackHost(sourceUrl.hostname)
          ? Number(reachable.health.port) || 8787
          : sourceUrl.protocol === 'https:'
            ? 443
            : 80)
      const uniqueAddresses = Array.from(new Set(addresses)).slice(0, 16)
      const protocol = sourceUrl.protocol
      const serverUrl = isLoopbackHost(sourceUrl.hostname) ? '' : sourceUrl.origin
      const candidateUrls = uniqueAddresses.map(
        (address) => `${protocol}//${address}:${port}`
      )
      const discovery = normalizeLanSyncDiscovery({
        addresses: uniqueAddresses,
        port,
        protocol,
        serverUrl,
        updatedAt: Date.now()
      })
      const discoveredServerUrl = serverUrl || candidateUrls[0] || reachable.candidate
      if (!discoveredServerUrl) return null
      return {
        serverUrl: discoveredServerUrl,
        discovery
      }
    })
  },

  uploadBackup(encryptedData, bucket = '') {
    const base = this.getServerUrl()
    if (!base) return Promise.resolve(null)
    if (typeof encryptedData !== 'string' || !encryptedData.startsWith('ENC:')) {
      return Promise.reject(
        new Error('Zero-knowledge LAN sync requires AES-256-GCM ENC: ciphertext.')
      )
    }
    const code = String(this.getSyncCode() || '').toUpperCase()
    const updatedAt = Date.now()
    const sigPayload = JSON.stringify({
      code,
      ...(bucket ? { bucket } : {}),
      ciphertext: encryptedData,
      updatedAt
    })
    const pairingProof = this.getPairingProof(code)
    this.lastSentCiphertext = encryptedData
    if (!this.lastSentBucketCiphertexts) this.lastSentBucketCiphertexts = {}
    this.lastSentBucketCiphertexts[bucket || 'all'] = encryptedData

    const targetUrl = bucket
      ? `${base}/workshop_sync/${encodeURIComponent(code)}/${encodeURIComponent(bucket)}`
      : `${base}/workshop_sync/${encodeURIComponent(code)}`

    return core.CryptoKeys.getOrCreateUserKeyPair().then((kp) =>
      core.CryptoKeys.signPayload(kp.privateKey, sigPayload).then((signature) => {
        const recoveryKeyHash =
          typeof core.SyncManager?.getRecoveryCodeHash === 'function'
            ? core.SyncManager.getRecoveryCodeHash()
            : ''
        return fetch(targetUrl, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            ciphertext: encryptedData,
            writerId: core.CLIENT_ID || '',
            writerPublicKey: kp.publicKeyBase64,
            signature,
            updatedAt,
            ...(recoveryKeyHash ? { recoveryKeyHash } : {}),
            ...(pairingProof ? { pairingProof } : {})
          })
        }).then((res) => {
          if (!res.ok) {
            const err = new Error(`LAN sync upload failed (HTTP ${res.status})`)
            if (res.status === 401 || res.status === 403) err.code = 'UNAUTHORIZED'
            throw err
          }
          return res.json()
        })
      })
    )
  },

  uploadShardedBuckets(payload, passphrase, forceAll = false) {
    const self = this
    const run = async () => {
      const base = self.getServerUrl()
      if (!base || !passphrase) return []
      const code = String(self.getSyncCode() || '').toUpperCase()
      const buckets = core.splitPayloadIntoBuckets(payload)
      if (!self.lastUploadedBucketHashes) self.lastUploadedBucketHashes = {}
      const results = []
      for (const bucketName of SYNC_BUCKETS) {
        const bucketObj = buckets[bucketName]
        const hash = core.computeDataHash(bucketObj)
        const scopedKey = `${code}:${bucketName}`
        if (!forceAll && self.lastUploadedBucketHashes[scopedKey] === hash) {
          continue
        }
        const prevHash = self.lastUploadedBucketHashes[scopedKey]
        self.lastUploadedBucketHashes[scopedKey] = hash
        try {
          const encrypted = await core.E2EE.encrypt(bucketObj, passphrase)
          const res = await self.uploadBackup(encrypted, bucketName)
          results.push({ bucket: bucketName, res })
        } catch (err) {
          self.lastUploadedBucketHashes[scopedKey] = prevHash
          throw err
        }
      }
      return results
    }
    const next = (self._uploadChain || Promise.resolve()).then(run, run)
    self._uploadChain = next.catch(() => {})
    return next
  },

  downloadShardedBuckets() {
    const base = this.getServerUrl()
    if (!base) return Promise.resolve(null)
    const code = String(this.getSyncCode() || '').toUpperCase()
    return fetch(`${base}/workshop_sync/${encodeURIComponent(code)}/buckets`).then((res) => {
      if (res.status === 404) return null
      if (!res.ok) {
        const err = new Error(`LAN sharded download failed (HTTP ${res.status})`)
        if (res.status === 401 || res.status === 403) err.code = 'UNAUTHORIZED'
        throw err
      }
      return res.json().then((data) => {
        if (!data) return null
        const out = {}
        SYNC_BUCKETS.forEach((b) => {
          if (data.buckets && data.buckets[b] && data.buckets[b].ciphertext) {
            out[b] = data.buckets[b].ciphertext
          }
        })
        if (Object.keys(out).length > 0) return { sharded: true, buckets: out }
        if (data.legacyCiphertext) return { sharded: false, ciphertext: data.legacyCiphertext }
        return null
      })
    })
  },

  downloadBackup() {
    const base = this.getServerUrl()
    if (!base) return Promise.resolve(null)
    const code = this.getSyncCode()
    return fetch(`${base}/workshop_sync/${encodeURIComponent(code)}`).then((res) => {
      if (res.status === 404) return null
      if (!res.ok) throw new Error(`LAN sync download failed (HTTP ${res.status})`)
      return res.json().then((data) => (data && data.ciphertext ? data.ciphertext : null))
    })
  },

  _applyIncomingCiphertext(ciphertext, writerId, bucket = '') {
    const self = this
    if (!ciphertext || typeof ciphertext !== 'string' || !ciphertext.startsWith('ENC:')) {
      return Promise.resolve(false)
    }
    if (writerId && writerId === core.CLIENT_ID) return Promise.resolve(false)
    const bucketKey = bucket || 'all'
    if (
      ciphertext === self.lastSentCiphertext ||
      (self.lastSentBucketCiphertexts && self.lastSentBucketCiphertexts[bucketKey] === ciphertext)
    ) {
      return Promise.resolve(false)
    }
    const passphrase = core.SyncManager?.settings?.passphrase || ''
    if (!passphrase) return Promise.resolve(false)

    const applyStep = () => {
      const activePassphrase = core.SyncManager?.settings?.passphrase || ''
      if (!activePassphrase) return Promise.resolve(false)
      if (
        ciphertext === self.lastSentCiphertext ||
        (self.lastSentBucketCiphertexts && self.lastSentBucketCiphertexts[bucketKey] === ciphertext)
      ) {
        return Promise.resolve(false)
      }
      return core.E2EE.decrypt(ciphertext, activePassphrase)
        .then((decoded) => {
          if (!decoded) return false
          const currentLocal = core.getPayloadFromState()
          const wasLocalDirty = Boolean(
            core.SyncManager?.buildMergeOptions &&
              core.SyncManager.buildMergeOptions(currentLocal).localDirty
          )
          const remotePayload =
            bucket && SYNC_BUCKETS.includes(bucket)
              ? core.assembleBucketsIntoPayload({
                  ...core.splitPayloadIntoBuckets(currentLocal),
                  [bucket]: decoded
                })
              : decoded
          const mergeOpts = core.SyncManager?.buildMergeOptions
            ? core.SyncManager.buildMergeOptions(currentLocal)
            : {}
          const merged = core.mergeStatePayloads(currentLocal, remotePayload, mergeOpts)
          const detectedConflicts =
            mergeOpts.conflictStrategy === 'ask'
              ? core.detectSyncProfileConflicts(currentLocal, remotePayload, merged, {
                  lastSyncedAt: mergeOpts.lastSyncedAt,
                  localDirty: mergeOpts.localDirty,
                  includeAllFields: true,
                  includeItems: true
                })
              : null
          const beforeHash = core.computeDataHash(currentLocal)
          const afterHash = core.computeDataHash(merged)
          const computeShared =
            typeof core.computeSharedDataHash === 'function'
              ? (p) => core.computeSharedDataHash(p)
              : (p) => core.computeDataHash(p)
          const hasUnpushedMergedLocal =
            wasLocalDirty &&
            !detectedConflicts &&
            computeShared(merged) !== computeShared(remotePayload)

          if (!self.lastSentBucketCiphertexts) self.lastSentBucketCiphertexts = {}
          self.lastSentBucketCiphertexts[bucketKey] = ciphertext

          if (afterHash !== beforeHash) {
            core.applyPayloadToState(merged)
            core.saveState(true)
            core.emitChange('multi_device_sync', {
              target: 'localLan',
              bucket: bucketKey,
              syncCode: self.getSyncCode()
            })
            if (detectedConflicts) {
              core.pendingProfileConflicts = detectedConflicts
              core.emitChange('profile_conflict', { conflicts: detectedConflicts })
            } else if (hasUnpushedMergedLocal && core.SyncManager?.broadcastWriteDebounced) {
              if (self.lastUploadedBucketHashes) {
                const code = String(self.getSyncCode() || '').toUpperCase()
                if (bucket) delete self.lastUploadedBucketHashes[`${code}:${bucket}`]
                else self.lastUploadedBucketHashes = {}
              }
              core.SyncManager.broadcastWriteDebounced(null, 300)
            } else if (!wasLocalDirty && core.SyncManager?.markSyncedNow) {
              core.SyncManager.markSyncedNow()
            }
            return true
          }
          if (detectedConflicts) {
            core.pendingProfileConflicts = detectedConflicts
            core.emitChange('profile_conflict', { conflicts: detectedConflicts })
          } else if (hasUnpushedMergedLocal && core.SyncManager?.broadcastWriteDebounced) {
            if (self.lastUploadedBucketHashes) {
              const code = String(self.getSyncCode() || '').toUpperCase()
              if (bucket) delete self.lastUploadedBucketHashes[`${code}:${bucket}`]
              else self.lastUploadedBucketHashes = {}
            }
            core.SyncManager.broadcastWriteDebounced(null, 300)
          }
          return false
        })
        .catch((err) => {
          if (isWrongPassphraseError(err)) {
            core.emitChange('sync_error', {
              target: 'localLan',
              syncCode: self.getSyncCode(),
              code: 'WRONG_PASSPHRASE',
              message: formatUserError(err, { kind: 'lan', syncCode: self.getSyncCode() })
            })
          }
          return false
        })
    }

    const next = (self._applyChain || Promise.resolve(false)).then(applyStep, applyStep)
    self._applyChain = next.catch(() => false)
    return next
  },

  startLiveSync() {
    this.stopLiveSync()
    const base = this.getServerUrl()
    if (!base) return
    const code = this.getSyncCode()
    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(`${base}/workshop_sync/${encodeURIComponent(code)}/events`)
        es.onmessage = (evt) => {
          try {
            const data = JSON.parse(evt.data || '{}')
            this._applyIncomingCiphertext(data.ciphertext, data.writerId, data.bucket || '')
          } catch {
            // ignore malformed SSE event
          }
        }
        this.eventSource = es
        return
      } catch {
        // Fall back to lightweight LAN polling
      }
    }
    this.pollTimer = setInterval(() => {
      this.downloadShardedBuckets()
        .then((res) => {
          if (!res) return
          if (res.sharded && res.buckets) {
            Object.entries(res.buckets).forEach(([b, ct]) => {
              this._applyIncomingCiphertext(ct, '', b)
            })
          } else if (res.ciphertext) {
            this._applyIncomingCiphertext(res.ciphertext, '', '')
          }
        })
        .catch(() => {})
    }, 5000)
  },

  bookingInboxEventSource: null,
  bookingInboxPollTimer: null,

  _fetchWithTimeout(url, fetchOptions = {}, timeoutMs = 1500) {
    if (typeof fetch !== 'function') {
      return Promise.reject(new Error('Fetch API unavailable'))
    }
    if (typeof AbortController === 'undefined' || !timeoutMs || timeoutMs <= 0) {
      return fetch(url, fetchOptions)
    }
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    return fetch(url, { ...fetchOptions, signal: controller.signal }).finally(() => {
      clearTimeout(timer)
    })
  },

  /**
   * Ephemeral, best-effort post of an encrypted booking envelope directly to a shop's LAN server URL
   * without storing that URL or toggling localLan sync in user settings.
   */
  postBookingRequest(lanUrlOverride, shopId, requestDoc, { timeoutMs = 1500 } = {}) {
    const base = String(lanUrlOverride || '')
      .trim()
      .replace(/\/+$/, '')
    const cleanShopId = String(shopId || '').trim()
    if (
      !/^https?:\/\/[^/\s]+/i.test(base) ||
      !cleanShopId ||
      !requestDoc ||
      typeof requestDoc.ciphertext !== 'string' ||
      !requestDoc.ciphertext.startsWith('ENC:')
    ) {
      return Promise.resolve({ sent: false, reason: 'INVALID_ARGS' })
    }
    return this._fetchWithTimeout(
      `${base}/booking_inbox/${encodeURIComponent(cleanShopId)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(requestDoc)
      },
      timeoutMs
    )
      .then((res) => {
        if (!res || !res.ok) return { sent: false, status: res?.status || 0 }
        return res
          .json()
          .catch(() => ({}))
          .then((body) => ({ sent: true, viaLan: true, ...body }))
      })
      .catch((err) => ({
        sent: false,
        reason: 'LAN_UNREACHABLE',
        error: String(err?.message || err || '')
      }))
  },

  acknowledgeBookingRequest(shopId, requestId, status = 'imported') {
    const base = this.getServerUrl()
    const cleanShopId = String(shopId || '').trim()
    const cleanReqId = String(requestId || '').trim()
    const cleanStatus = String(status || 'imported').trim()
    if (!base || !cleanShopId || !cleanReqId) return Promise.resolve(false)
    return core.CryptoKeys.getOrCreateUserKeyPair()
      .then((userKey) => {
        const ackPayload = SIGNING_CONTRACTS.shopBookingAck(cleanShopId, cleanReqId, cleanStatus)
        return core.CryptoKeys.signPayload(userKey.privateKey, ackPayload).then((ackSignature) =>
          this._fetchWithTimeout(
            `${base}/booking_inbox/${encodeURIComponent(cleanShopId)}/${encodeURIComponent(cleanReqId)}/ack`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                status: cleanStatus,
                ackPublicKey: userKey.publicKeyBase64,
                ackSignature
              })
            },
            2000
          )
        )
      })
      .then((res) => Boolean(res && res.ok))
      .catch(() => false)
  },

  startBookingInboxSync(shopId, onRequest) {
    this.stopBookingInboxSync()
    const base = this.getServerUrl()
    const cleanShopId = String(shopId || '').trim()
    if (!base || !cleanShopId || typeof onRequest !== 'function') return null

    const dispatchRequests = (list) => {
      if (!Array.isArray(list)) return
      list.forEach((rec) => {
        if (rec && rec.requestId && rec.status === 'pending') {
          onRequest(rec)
        }
      })
    }

    const pollOnce = () => {
      this._fetchWithTimeout(
        `${base}/booking_inbox/${encodeURIComponent(cleanShopId)}`,
        {},
        2500
      )
        .then((res) => (res && res.ok ? res.json() : null))
        .then((data) => {
          if (data && Array.isArray(data.requests)) {
            dispatchRequests(data.requests)
          }
        })
        .catch(() => {})
    }

    pollOnce()

    if (typeof EventSource !== 'undefined') {
      try {
        const es = new EventSource(
          `${base}/booking_inbox/${encodeURIComponent(cleanShopId)}/events`
        )
        es.onmessage = (evt) => {
          try {
            const rec = JSON.parse(evt.data || '{}')
            if (rec && rec.requestId && rec.status === 'pending') {
              onRequest(rec)
            }
          } catch {
            // ignore malformed SSE event
          }
        }
        this.bookingInboxEventSource = es
      } catch {
        // fall through to polling
      }
    }

    if (!this.bookingInboxEventSource) {
      this.bookingInboxPollTimer = setInterval(pollOnce, 2500)
    }

    return () => this.stopBookingInboxSync()
  },

  stopBookingInboxSync() {
    if (this.bookingInboxEventSource) {
      try {
        this.bookingInboxEventSource.close()
      } catch {
        // ignore
      }
      this.bookingInboxEventSource = null
    }
    if (this.bookingInboxPollTimer) {
      clearInterval(this.bookingInboxPollTimer)
      this.bookingInboxPollTimer = null
    }
  },

  stopLiveSync() {
    if (this.eventSource) {
      try {
        this.eventSource.close()
      } catch {
        // ignore
      }
      this.eventSource = null
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer)
      this.pollTimer = null
    }
  }
  }
}
