import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from '../core/constants.js'
import { normalizeRole, isBlankOrGenericDisplayName, normalizeRoleNames } from '../core/geoPricing.js'
import { logger } from '../core/logger.js'

const CHANNEL_STORAGE = {
  workshop: {
    scope: 'workshop',
    targetsKey: STORAGE_KEYS.SYNC_TARGETS,
    legacyTargetsKey: LEGACY_STORAGE_KEYS.SYNC_TARGETS,
    passphraseKey: STORAGE_KEYS.SYNC_PASSPHRASE,
    legacyPassphraseKey: LEGACY_STORAGE_KEYS.SYNC_PASSPHRASE,
    lastSyncedAtKey: STORAGE_KEYS.LAST_SYNCED_AT,
    deviceRegistryKey: STORAGE_KEYS.DEVICE_REGISTRY,
    recoveryCodeHashKey: STORAGE_KEYS.RECOVERY_CODE_HASH,
    shareModeKey: STORAGE_KEYS.SYNC_SHARE_MODE,
    supportsLan: true,
    defaultRole: 'shop',
    getPayload: (core) =>
      typeof core.getWorkshopPayload === 'function'
        ? core.getWorkshopPayload()
        : core.getPayloadFromState(),
    applyPayload: (core, p) =>
      typeof core.applyWorkshopPayload === 'function'
        ? core.applyWorkshopPayload(p)
        : core.applyPayloadToState(p),
    saveDomain: (core, skip) =>
      typeof core.saveDomainState === 'function'
        ? core.saveDomainState('workshop', skip)
        : core.saveState(skip),
    getDomainState: (core) => core.workshopState || core.state
  },
  rider: {
    scope: 'rider',
    targetsKey: STORAGE_KEYS.RIDER_SYNC_TARGETS,
    legacyTargetsKey: '',
    passphraseKey: STORAGE_KEYS.RIDER_SYNC_PASSPHRASE,
    legacyPassphraseKey: '',
    lastSyncedAtKey: STORAGE_KEYS.RIDER_LAST_SYNCED_AT,
    deviceRegistryKey: STORAGE_KEYS.RIDER_DEVICE_REGISTRY,
    recoveryCodeHashKey: STORAGE_KEYS.RIDER_RECOVERY_CODE_HASH,
    shareModeKey: STORAGE_KEYS.RIDER_SYNC_SHARE_MODE,
    supportsLan: false,
    defaultRole: 'customer',
    getPayload: (core) =>
      typeof core.getRiderPayload === 'function'
        ? core.getRiderPayload()
        : core.getPayloadFromState(),
    applyPayload: (core, p) =>
      typeof core.applyRiderPayload === 'function'
        ? core.applyRiderPayload(p)
        : core.applyPayloadToState(p),
    saveDomain: (core, skip) =>
      typeof core.saveDomainState === 'function'
        ? core.saveDomainState('rider', skip)
        : core.saveState(skip),
    getDomainState: (core) => core.riderState || core.state
  }
}

function createSyncChannelController(core, cfg) {
  let initialEnabledTargets = []
  let initialPassphrase = ''
  try {
    if (typeof localStorage !== 'undefined') {
      initialEnabledTargets = JSON.parse(
        localStorage.getItem(cfg.targetsKey) ||
          (cfg.legacyTargetsKey ? localStorage.getItem(cfg.legacyTargetsKey) : '') ||
          '[]'
      )
      initialPassphrase =
        localStorage.getItem(cfg.passphraseKey) ||
        (cfg.legacyPassphraseKey ? localStorage.getItem(cfg.legacyPassphraseKey) : '') ||
        ''
    }
  } catch {
    initialEnabledTargets = []
    initialPassphrase = ''
  }

  const getFsChannel = () => {
    const fs = core.SyncTargets?.Firestore
    if (!fs) return null
    const activeScope =
      typeof core.getActiveDomain === 'function' && core.getActiveDomain() === 'rider'
        ? 'rider'
        : 'workshop'
    if (cfg.scope === activeScope) return fs
    return typeof fs.getChannel === 'function' ? fs.getChannel(cfg.scope) : fs
  }

  const getSelfFacade = () => {
    const activeScope =
      typeof core.getActiveDomain === 'function' && core.getActiveDomain() === 'rider'
        ? 'rider'
        : 'workshop'
    return cfg.scope === activeScope && core.SyncManager ? core.SyncManager : null
  }

  const pushRemoteHash = (hash) => {
    if (!hash) return
    const st = cfg.getDomainState(core)
    if (!st) return
    if (!Array.isArray(st.remoteHashHistory)) st.remoteHashHistory = []
    if (!st.remoteHashHistory.includes(hash)) {
      st.remoteHashHistory.push(hash)
      if (st.remoteHashHistory.length > 50) st.remoteHashHistory.shift()
    }
  }

  return {
    scope: cfg.scope,
    supportsLan: cfg.supportsLan,
    settings: {
      enabledTargets: Array.isArray(initialEnabledTargets) ? initialEnabledTargets : [],
      passphrase: initialPassphrase
    },
    writeDebounceTimer: null,
    _writeDebounceResolve: null,
    _pairingInFlight: false,
    _wrappedShopOwnerKeypair: null,

    clearWriteDebounce() {
      if (this.writeDebounceTimer) {
        clearTimeout(this.writeDebounceTimer)
        this.writeDebounceTimer = null
      }
      if (this._writeDebounceResolve) {
        const pendingResolve = this._writeDebounceResolve
        this._writeDebounceResolve = null
        pendingResolve(null)
      }
    },

    saveSyncSettings() {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(cfg.targetsKey, JSON.stringify(this.settings.enabledTargets))
          localStorage.setItem(cfg.passphraseKey, this.settings.passphrase || '')
        } catch {
          // ignore
        }
      }
    },

    isTargetEnabled(targetName) {
      if (targetName === 'localLan' && !cfg.supportsLan) return false
      return Array.isArray(this.settings.enabledTargets)
        ? this.settings.enabledTargets.includes(targetName)
        : false
    },

    getConflictStrategy() {
      if (typeof localStorage !== 'undefined') {
        try {
          const raw = (localStorage.getItem(STORAGE_KEYS.CONFLICT_STRATEGY) || '').trim()
          if (raw === 'local' || raw === 'cloud' || raw === 'ask') {
            return raw
          }
        } catch {
          // ignore
        }
      }
      return 'local'
    },

    setConflictStrategy(strategy) {
      const normalized =
        strategy === 'cloud' || strategy === 'ask' || strategy === 'local' ? strategy : 'local'
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.CONFLICT_STRATEGY, normalized)
        } catch {
          // ignore
        }
      }
      core.emitChange('sync_settings', { conflictStrategy: normalized })
      return normalized
    },

    normalizeRecoveryCode(code) {
      return String(code || '').replace(/\D/g, '')
    },

    getRecoveryCodeHash() {
      if (typeof localStorage === 'undefined') return ''
      try {
        return String(localStorage.getItem(cfg.recoveryCodeHashKey) || '').trim()
      } catch {
        return ''
      }
    },

    setRecoveryCodeHash(hash) {
      if (typeof localStorage === 'undefined') return ''
      const clean = String(hash || '').trim().toLowerCase()
      if (!clean) return ''
      try {
        localStorage.setItem(cfg.recoveryCodeHashKey, clean)
      } catch {
        return ''
      }
      return clean
    },

    _generateUniformString(alphabet, length) {
      const len = alphabet.length
      const maxUnbiased = Math.floor(256 / len) * len
      let out = ''
      const buf = new Uint8Array(Math.max(32, length * 2))
      while (out.length < length) {
        if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
          crypto.getRandomValues(buf)
        } else {
          for (let i = 0; i < buf.length; i++) buf[i] = Math.floor(Math.random() * 256)
        }
        for (let i = 0; i < buf.length && out.length < length; i++) {
          if (buf[i] < maxUnbiased) {
            out += alphabet[buf[i] % len]
          }
        }
      }
      return out
    },

    rotateMasterPassphrase(newPassphrase) {
      const self = this
      const trimmed = (newPassphrase || '').trim()
      if (!trimmed) {
        return Promise.reject(
          new Error('Master Passphrase cannot be empty for zero-knowledge encryption.')
        )
      }
      const previousPassphrase = String(self.settings.passphrase || '').trim()
      const currentPayload = cfg.getPayload(core)
      const beforeHash = core.computeDataHash(currentPayload)
      let generatedCiphertext = null

      return core.E2EE.encrypt(currentPayload, trimmed)
        .then((ciphertext) => {
          if (!ciphertext || !ciphertext.startsWith('ENC:')) {
            throw new Error('Re-encryption failed: Output is not valid ENC: ciphertext.')
          }
          generatedCiphertext = ciphertext
          return core.E2EE.decrypt(ciphertext, trimmed)
        })
        .then((decryptedPayload) => {
          const afterHash = core.computeDataHash(decryptedPayload)
          if (beforeHash !== afterHash) {
            throw new Error(`Hash mismatch after re-encryption (${beforeHash} !== ${afterHash})`)
          }
          self.settings.passphrase = trimmed
          self.saveSyncSettings()
          if (core.E2EE && core.E2EE._keyCache) {
            core.E2EE._keyCache.clear()
          }
          if (self.isTargetEnabled('firestore') || self.isTargetEnabled('localLan')) {
            return self
              .broadcastWrite(currentPayload, {
                force: true,
                throwOnError: true,
                previousPassphrase,
                forcePassphraseRotation: true
              })
              .catch((err) => {
                self.settings.passphrase = previousPassphrase
                self.saveSyncSettings()
                if (core.E2EE && core.E2EE._keyCache) {
                  core.E2EE._keyCache.clear()
                }
                throw err
              })
          }
          return Promise.resolve()
        })
        .then(() => ({
          success: true,
          hash: beforeHash,
          ciphertext: generatedCiphertext,
          passphrase: trimmed
        }))
    },

    generateAndRotateMasterPassphrase() {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
      const passphrase = this._generateUniformString(alphabet, 32)
      return this.rotateMasterPassphrase(passphrase)
    },

    syncRecoveryCodeHashToTargets(recoveryHash) {
      const cleanHash = String(recoveryHash || this.getRecoveryCodeHash() || '').trim().toLowerCase()
      if (!cleanHash) return Promise.resolve({ syncedTargets: [] })
      const tasks = []
      const syncedTargets = []
      if (this.isTargetEnabled('firestore') && this.settings.passphrase) {
        tasks.push(
          this.broadcastWrite(cfg.getPayload(core), {
            force: true,
            forceMetadataSync: true
          })
            .then(() => {
              syncedTargets.push('firestore')
            })
            .catch(() => {})
        )
      }
      if (
        cfg.supportsLan &&
        this.isTargetEnabled('localLan') &&
        core.SyncTargets?.LocalLAN &&
        typeof core.SyncTargets.LocalLAN.syncRecoveryCodeHash === 'function' &&
        core.SyncTargets.LocalLAN.getServerUrl()
      ) {
        tasks.push(
          core.SyncTargets.LocalLAN.syncRecoveryCodeHash(cleanHash)
            .then(() => {
              syncedTargets.push('localLan')
            })
            .catch(() => {})
        )
      }
      return Promise.all(tasks).then(() => ({ syncedTargets }))
    },

    getWrappedOwnerKeypair() {
      if (cfg.scope !== 'workshop') return null
      if (
        this._wrappedShopOwnerKeypair &&
        typeof this._wrappedShopOwnerKeypair.encryptedKeypair === 'string' &&
        this._wrappedShopOwnerKeypair.encryptedKeypair.startsWith('ENC:') &&
        this._wrappedShopOwnerKeypair.publicKeySpki
      ) {
        return this._wrappedShopOwnerKeypair
      }
      if (typeof localStorage === 'undefined') return null
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.WRAPPED_OWNER_KEY)
        if (!raw) return null
        const parsed = JSON.parse(raw)
        if (
          parsed &&
          typeof parsed.encryptedKeypair === 'string' &&
          parsed.encryptedKeypair.startsWith('ENC:') &&
          parsed.publicKeySpki
        ) {
          this._wrappedShopOwnerKeypair = parsed
          return parsed
        }
      } catch {
        // ignore
      }
      return null
    },

    setWrappedOwnerKeypair(envelope) {
      if (cfg.scope !== 'workshop') return null
      if (
        !envelope ||
        typeof envelope.encryptedKeypair !== 'string' ||
        !envelope.encryptedKeypair.startsWith('ENC:') ||
        !envelope.publicKeySpki
      ) {
        return null
      }
      const clean = {
        encryptedKeypair: envelope.encryptedKeypair,
        publicKeySpki: String(envelope.publicKeySpki).trim(),
        wrappedAt: Number(envelope.wrappedAt || Date.now()) || Date.now()
      }
      this._wrappedShopOwnerKeypair = clean
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(STORAGE_KEYS.WRAPPED_OWNER_KEY, JSON.stringify(clean))
        } catch {
          // ignore
        }
      }
      return clean
    },

    hasRecoverableOwnerSigningKey() {
      if (cfg.scope !== 'workshop' || core.state?.role !== 'shop') return false
      const wrapped = this.getWrappedOwnerKeypair()
      if (!wrapped || !wrapped.publicKeySpki) return false
      return Boolean(core.CLIENT_ID && wrapped.publicKeySpki !== core.CLIENT_ID)
    },

    unlockOwnerSigningKeyWithRecoveryCode(recoveryCode) {
      if (cfg.scope !== 'workshop') {
        return Promise.reject(new Error('Owner signing key recovery only applies to Workshop Sync.'))
      }
      const digits = this.normalizeRecoveryCode(recoveryCode)
      if (!digits) {
        return Promise.reject(new Error('Please enter your offline 24-digit Recovery Code.'))
      }
      const wrapped = this.getWrappedOwnerKeypair()
      if (!wrapped || !wrapped.encryptedKeypair) {
        return Promise.reject(
          new Error('No Recovery-Code-wrapped Shop Owner signing key is available on this channel.')
        )
      }
      const wrapPass = `bikefix_owner_recovery:${digits}`
      return core.E2EE.decrypt(wrapped.encryptedKeypair, wrapPass)
        .catch(() => {
          const err = new Error(
            'Invalid Recovery Code — could not unlock the Shop Owner signing key.'
          )
          err.code = 'WRONG_PASSPHRASE'
          throw err
        })
        .then((decryptedKp) => {
          if (
            !decryptedKp ||
            !decryptedKp.privateKeyJwk ||
            !decryptedKp.publicKeySpki ||
            decryptedKp.publicKeySpki !== wrapped.publicKeySpki
          ) {
            throw new Error('Wrapped Shop Owner signing key failed integrity verification.')
          }
          return core.CryptoKeys.importStoredKeyPair(decryptedKp).then((restored) =>
            core.CryptoKeys.sha256Hex(digits).then((hash) => {
              this.setRecoveryCodeHash(hash)
              core.CLIENT_ID = restored.publicKeyBase64
              core.emitChange('signing_key_restored', { publicKey: restored.publicKeyBase64 })
              return { restored: true, publicKey: restored.publicKeyBase64 }
            })
          )
        })
    },

    generateRecoveryCode() {
      const digits = this._generateUniformString('0123456789', 24)
      const formatted = digits.match(/.{1,4}/g)?.join('-') || digits
      const wrapOwnerKeyPromise =
        cfg.scope === 'workshop' &&
        core.CryptoKeys &&
        typeof core.CryptoKeys.exportStoredKeyPair === 'function'
          ? core.CryptoKeys.exportStoredKeyPair()
              .then((kp) => {
                if (!kp || !kp.privateKeyJwk || !kp.publicKeySpki) return null
                return core.E2EE.encrypt(kp, `bikefix_owner_recovery:${digits}`).then(
                  (encryptedKeypair) =>
                    this.setWrappedOwnerKeypair({
                      encryptedKeypair,
                      publicKeySpki: kp.publicKeySpki,
                      wrappedAt: Date.now()
                    })
                )
              })
              .catch(() => null)
          : Promise.resolve(null)

      return Promise.all([core.CryptoKeys.sha256Hex(digits), wrapOwnerKeyPromise]).then(
        ([hash, wrappedOwnerKey]) => {
          this.setRecoveryCodeHash(hash)
          return this.syncRecoveryCodeHashToTargets(hash).then(({ syncedTargets }) => ({
            code: formatted,
            hash,
            wrappedOwnerKey: Boolean(wrappedOwnerKey),
            syncedTargets
          }))
        }
      )
    },

    revokeDevice(targetPublicKey, recoveryCode) {
      const cleanTarget = String(targetPublicKey || '').trim()
      const hasFs = this.isTargetEnabled('firestore')
      const hasLan =
        cfg.supportsLan &&
        this.isTargetEnabled('localLan') &&
        core.SyncTargets?.LocalLAN &&
        Boolean(core.SyncTargets.LocalLAN.getServerUrl())
      const fsChan = getFsChannel()
      if (hasFs && fsChan?.revokeWorkshopDevice) {
        return fsChan.revokeWorkshopDevice(cleanTarget, recoveryCode)
      }
      if (hasLan && core.SyncTargets?.LocalLAN?.revokeDevice) {
        return core.SyncTargets.LocalLAN.revokeDevice(cleanTarget, recoveryCode)
      }
      return Promise.reject(
        new Error('Enable Cloud Sync before revoking a paired device.')
      )
    },

    getRegisteredDevices() {
      if (typeof localStorage === 'undefined') return []
      try {
        const parsed = JSON.parse(localStorage.getItem(cfg.deviceRegistryKey) || '[]')
        return Array.isArray(parsed) ? parsed : []
      } catch {
        return []
      }
    },

    registerCurrentDevice() {
      return core.CryptoKeys.getOrCreateUserKeyPair().then((kp) => {
        const devices = this.getRegisteredDevices()
        const now = Date.now()
        const publicKey = kp.publicKeyBase64
        const st = cfg.getDomainState(core)
        const role = cfg.defaultRole
        const profileName =
          String(st?.profile?.displayName || '').trim() ||
          String(st?.profile?.shopName || '').trim() ||
          'This device'
        const next = devices.filter((d) => d && d.publicKey !== publicKey)
        next.push({
          publicKey,
          name: profileName,
          role,
          pairedAt: devices.find((d) => d?.publicKey === publicKey)?.pairedAt || now,
          lastSeenAt: now,
          revokedAt: 0
        })
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(cfg.deviceRegistryKey, JSON.stringify(next))
          } catch {
            // ignore
          }
        }
        return next
      })
    },

    markDeviceRevoked(publicKey) {
      const clean = String(publicKey || '').trim()
      if (!clean) return []
      const now = Date.now()
      const devices = this.getRegisteredDevices().map((device) =>
        device?.publicKey === clean ? { ...device, revokedAt: now } : device
      )
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(cfg.deviceRegistryKey, JSON.stringify(devices))
        } catch {
          // ignore
        }
      }
      return devices
    },

    getActiveDevicePublicKeys() {
      return this.getRegisteredDevices()
        .filter((device) => device && device.publicKey && !device.revokedAt)
        .map((device) => device.publicKey)
    },

    getRevokedDevicePublicKeys() {
      return this.getRegisteredDevices()
        .filter((device) => device && device.publicKey && device.revokedAt)
        .map((device) => device.publicKey)
    },

    getLastSyncMeta() {
      if (typeof localStorage === 'undefined') return { syncedAt: 0, syncedHash: '' }
      try {
        const raw = localStorage.getItem(cfg.lastSyncedAtKey)
        if (!raw) return { syncedAt: 0, syncedHash: '' }
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object') {
          return {
            syncedAt: Number(parsed.syncedAt || 0) || 0,
            syncedHash: String(parsed.syncedHash || '')
          }
        }
      } catch {
        // ignore
      }
      return { syncedAt: 0, syncedHash: '' }
    },

    markSyncedNow(payload = null, precomputedHash = '') {
      if (typeof localStorage === 'undefined') return
      try {
        const target = payload || cfg.getPayload(core)
        const syncedHash = precomputedHash || core.computeDataHash(target) || ''
        const syncedAt = Math.max(Date.now(), Number(target?.updatedAt || 0) || 0)
        localStorage.setItem(cfg.lastSyncedAtKey, JSON.stringify({ syncedAt, syncedHash }))
      } catch {
        // ignore
      }
    },

    buildMergeOptions(localPayload) {
      const conflictStrategy = this.getConflictStrategy()
      const meta = this.getLastSyncMeta()
      const localHash = core.computeDataHash(localPayload) || ''
      const localDirty = !meta.syncedHash || localHash !== meta.syncedHash
      return {
        conflictStrategy,
        lastSyncedAt: meta.syncedAt,
        localDirty,
        domain: cfg.scope
      }
    },

    postToFirestoreIfReady() {
      const self = this
      const fsChan = getFsChannel()
      const passphrase = self.settings.passphrase
      const existingCode = fsChan?.getExistingSyncCode?.() || ''
      if (!passphrase || !existingCode) {
        return Promise.resolve()
      }
      const currentPayload = cfg.getPayload(core)
      const currentHash = core.computeDataHash(currentPayload)
      if (fsChan?.lastSyncedHashKey === `${existingCode}:${currentHash}`) {
        return Promise.resolve()
      }
      return core.E2EE.encrypt(currentPayload, passphrase)
        .then((encryptedData) => {
          if (!encryptedData || !encryptedData.startsWith('ENC:')) {
            return Promise.reject(
              new Error(
                'Zero-bypass encryption error: Outbound payload must be AES-256-GCM encrypted.'
              )
            )
          }
          return fsChan.uploadBackup(encryptedData, { scope: cfg.scope })
        })
        .catch((err) => {
          logger.warn(`Firestore direct post (${cfg.scope}) error:`, err)
        })
    },

    toggleTarget(targetName, enable, options = {}) {
      if (targetName === 'localLan' && !cfg.supportsLan) return
      const idx = this.settings.enabledTargets.indexOf(targetName)
      if (enable && idx === -1) {
        this.settings.enabledTargets.push(targetName)
      } else if (!enable && idx !== -1) {
        this.settings.enabledTargets.splice(idx, 1)
      }
      this.saveSyncSettings()

      const fsChan = getFsChannel()
      if (targetName === 'firestore') {
        if (enable) {
          if (!options.skipAutoSync) {
            this.pullAndMergeAll({ detectConflicts: cfg.scope === 'workshop' })
              .catch(() => {})
              .finally(() => {
                if (this.isTargetEnabled('firestore') && fsChan) {
                  fsChan.startLiveSync()
                }
              })
          }
        } else if (fsChan) {
          fsChan.stopLiveSync()
        }
      } else if (targetName === 'localLan' && cfg.supportsLan && core.SyncTargets?.LocalLAN) {
        if (enable) {
          if (!options.skipAutoSync) {
            core.SyncTargets.LocalLAN.startLiveSync()
            this.pullAndMergeAll({ detectConflicts: true }).catch(() => {})
          }
        } else {
          core.SyncTargets.LocalLAN.stopLiveSync()
        }
      }
    },

    updatePassphrase(newPassphrase) {
      const self = this
      const trimmed = (newPassphrase || '').trim()
      if (!trimmed) {
        return Promise.reject(
          new Error('Master Passphrase cannot be empty for zero-knowledge encryption.')
        )
      }

      const currentPayload = cfg.getPayload(core)
      const beforeHash = core.computeDataHash(currentPayload)
      let generatedCiphertext = null

      return core.E2EE.encrypt(currentPayload, trimmed)
        .then((ciphertext) => {
          if (!ciphertext || !ciphertext.startsWith('ENC:')) {
            throw new Error('Re-encryption failed: Output is not valid ENC: ciphertext.')
          }
          generatedCiphertext = ciphertext
          return core.E2EE.decrypt(ciphertext, trimmed)
        })
        .then((decryptedPayload) => {
          const afterHash = core.computeDataHash(decryptedPayload)
          if (beforeHash !== afterHash) {
            throw new Error(`Hash mismatch after re-encryption (${beforeHash} !== ${afterHash})`)
          }
          self.settings.passphrase = trimmed
          self.saveSyncSettings()
          if (core.E2EE && core.E2EE._keyCache) {
            core.E2EE._keyCache.clear()
          }
          if (self.isTargetEnabled('firestore') || self.isTargetEnabled('localLan')) {
            return self.pullAndMergeAll({ detectConflicts: cfg.scope === 'workshop' })
          }
          return Promise.resolve()
        })
        .then(() => ({ success: true, hash: beforeHash, ciphertext: generatedCiphertext }))
    },

    setPassphrase(passphrase) {
      if (!passphrase || !String(passphrase).trim()) {
        this.settings.passphrase = ''
        this.saveSyncSettings()
        return Promise.resolve()
      }
      return this.updatePassphrase(passphrase)
    },

    setFirestoreSyncCode(code) {
      const fsChan = getFsChannel()
      return fsChan ? fsChan.setSyncCode(code) : ''
    },

    setFirestoreEnabled(enable, options = {}) {
      this.toggleTarget('firestore', Boolean(enable), options)
    },

    getDevicePairingLink(customCode, customPassphrase) {
      const fsChan = getFsChannel()
      const code = (customCode || '').trim() || (fsChan ? fsChan.getSyncCode() : '')
      const pass = (customPassphrase || '').trim() || (this.settings && this.settings.passphrase) || ''
      if (!code || !pass) return ''
      const origin =
        typeof window !== 'undefined' && window.location && window.location.origin
          ? window.location.origin
          : ''
      const lanUrl =
        cfg.supportsLan && this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN
          ? core.SyncTargets.LocalLAN.getServerUrl()
          : ''
      const lanProof =
        lanUrl && core.SyncTargets?.LocalLAN
          ? core.SyncTargets.LocalLAN.getPairingProof(code)
          : null
      const lanPart = lanUrl ? `&lan=${encodeURIComponent(lanUrl)}` : ''
      const fsPart = lanUrl && this.isTargetEnabled('firestore') ? '&fs=1' : ''
      const proofPart = lanProof ? `&lp=${encodeURIComponent(JSON.stringify(lanProof))}` : ''
      const st = cfg.getDomainState(core)
      const activeRole = cfg.defaultRole
      const activeName = String(st?.profile?.displayName || '').trim().slice(0, 60)
      const rolePart = `&role=${encodeURIComponent(activeRole)}`
      const namePart =
        activeName && !isBlankOrGenericDisplayName(activeName)
          ? `&name=${encodeURIComponent(activeName)}`
          : ''
      const scopePart = `&scope=${encodeURIComponent(cfg.scope)}`
      return `${origin}/sync#sync?code=${encodeURIComponent(code)}&pass=${encodeURIComponent(pass)}${scopePart}${lanPart}${fsPart}${proofPart}${rolePart}${namePart}`
    },

    pairDevice(syncCode, passphrase, lanServerUrl = '', lanPairingProof = null, pairingHints = null) {
      const cleanCode = String(syncCode || '').trim().toUpperCase()
      const cleanPass = String(passphrase || '').trim()
      const cleanLan = cfg.supportsLan ? String(lanServerUrl || '').trim() : ''
      if (!cleanCode || !cleanPass) {
        return Promise.reject(new Error('Both Sync Code and Master Passphrase are required'))
      }
      const hadLocalRole = Boolean(core.hasRole())
      const st = cfg.getDomainState(core)
      const hadLocalName = !isBlankOrGenericDisplayName(st?.profile?.displayName)
      const hints = pairingHints && typeof pairingHints === 'object' ? pairingHints : {}
      const hintRole = cfg.defaultRole
      const hintName = String(hints.displayName || '').trim().slice(0, 60)

      this.settings.passphrase = cleanPass
      if (core.E2EE && core.E2EE._keyCache) {
        core.E2EE._keyCache.clear()
      }
      const formattedCode = this.setFirestoreSyncCode(cleanCode)
      if (cleanLan && cfg.supportsLan && core.SyncTargets?.LocalLAN) {
        core.SyncTargets.LocalLAN.setServerUrl(cleanLan)
        if (lanPairingProof) {
          core.SyncTargets.LocalLAN.setPairingProof(lanPairingProof, formattedCode)
        }
        this.toggleTarget('localLan', true, { skipAutoSync: true })
        if (hints.enableFirestore) {
          this.setFirestoreEnabled(true, { skipAutoSync: true })
        }
      } else {
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(cfg.shareModeKey, 'true')
          } catch {
            // ignore
          }
        }
        this.setFirestoreEnabled(true, { skipAutoSync: true })
      }
      this.saveSyncSettings()
      this._pairingInFlight = true
      const facade = getSelfFacade()
      const pullPromise =
        facade && typeof facade.pullAndMergeAll === 'function'
          ? facade.pullAndMergeAll({
              detectConflicts: cfg.scope === 'workshop',
              skipEmptyUpload: !hadLocalRole,
              skipKeyAdoption: Boolean(hints.role && normalizeRole(hints.role) !== 'shop'),
              throwOnTargetError: true
            })
          : this.pullAndMergeAll({
              detectConflicts: cfg.scope === 'workshop',
              skipEmptyUpload: !hadLocalRole,
              skipKeyAdoption: Boolean(hints.role && normalizeRole(hints.role) !== 'shop'),
              throwOnTargetError: true
            })
      return pullPromise
        .then((res) => {
          this.registerCurrentDevice().catch(() => {})
          if (!hadLocalRole) {
            core.setRole(hintRole, !hadLocalName && hintName ? { displayName: hintName } : {})
          } else if (!hadLocalName && hintName && !isBlankOrGenericDisplayName(hintName)) {
            const targetSt = cfg.getDomainState(core)
            if (targetSt?.profile) {
              targetSt.profile.displayName = hintName
              const nextRoleNames = normalizeRoleNames(targetSt.profile.roleNames)
              nextRoleNames[hintRole] = hintName
              targetSt.profile.roleNames = nextRoleNames
              cfg.saveDomain(core, true)
            }
          }
          const fsChan = getFsChannel()
          if (this.isTargetEnabled('firestore') && fsChan?.startLiveSync) {
            fsChan.startLiveSync()
          }
          if (cfg.supportsLan && this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN?.startLiveSync) {
            core.SyncTargets.LocalLAN.startLiveSync()
          }
          return {
            ...res,
            scope: cfg.scope,
            syncCode: formattedCode,
            hadLocalRole,
            pairedRole: core.state?.role || hintRole,
            pairedDisplayName: cfg.getDomainState(core)?.profile?.displayName || ''
          }
        })
        .finally(() => {
          this._pairingInFlight = false
        })
    },

    broadcastWriteDebounced(payload = null, delayMs = 300) {
      const self = this
      self.clearWriteDebounce()
      return new Promise((resolve) => {
        self._writeDebounceResolve = resolve
        self.writeDebounceTimer = setTimeout(() => {
          self.writeDebounceTimer = null
          if (self._writeDebounceResolve === resolve) {
            self._writeDebounceResolve = null
          }
          const latestPayload = payload || cfg.getPayload(core)
          const facade = getSelfFacade()
          const writePromise =
            facade && typeof facade.broadcastWrite === 'function'
              ? facade.broadcastWrite(latestPayload)
              : self.broadcastWrite(latestPayload)
          writePromise.then(resolve).catch(resolve)
        }, delayMs)
      })
    },

    _attachEncryptedOwnerKeyIfShop(payload) {
      if (cfg.scope !== 'workshop' || !payload) return Promise.resolve(payload)
      const wrapped = this.getWrappedOwnerKeypair()
      if (wrapped && wrapped.encryptedKeypair && wrapped.publicKeySpki) {
        return Promise.resolve({
          ...payload,
          wrappedShopOwnerKeypair: wrapped
        })
      }
      return Promise.resolve(payload)
    },

    _captureWrappedOwnerKey(remotePayload) {
      if (cfg.scope !== 'workshop') return false
      const incomingWrapped = remotePayload?.wrappedShopOwnerKeypair
      if (
        incomingWrapped &&
        typeof incomingWrapped.encryptedKeypair === 'string' &&
        incomingWrapped.encryptedKeypair.startsWith('ENC:') &&
        incomingWrapped.publicKeySpki
      ) {
        this.setWrappedOwnerKeypair(incomingWrapped)
        return true
      }
      return false
    },

    broadcastWrite(payload, options = {}) {
      const self = this
      const targets = self.settings.enabledTargets || []
      const passphrase = self.settings.passphrase
      const stateRev = core._mutationRev || 0
      const targetPayload = payload || cfg.getPayload(core)
      const currentHash = core.computeDataHash(targetPayload)

      if (
        (targets.includes('firestore') || (cfg.supportsLan && targets.includes('localLan'))) &&
        (!passphrase || !String(passphrase).trim())
      ) {
        return Promise.resolve()
      }

      const fsChan = getFsChannel()
      const syncCode = fsChan?.getSyncCode?.() || ''
      const isDuplicateFirestore =
        !options.force &&
        Boolean(syncCode) &&
        fsChan?.lastSyncedHashKey === `${syncCode}:${currentHash}`
      const needsFirestore = targets.includes('firestore') && !isDuplicateFirestore
      const needsLocalLan = Boolean(
        cfg.supportsLan && targets.includes('localLan') && core.SyncTargets?.LocalLAN
      )

      if (!needsFirestore && !needsLocalLan) {
        return Promise.resolve([])
      }

      const prepareDataPromise = !needsFirestore
        ? Promise.resolve('')
        : passphrase
          ? self
              ._attachEncryptedOwnerKeyIfShop(targetPayload)
              .then((enrichedPayload) => core.E2EE.encrypt(enrichedPayload, passphrase))
          : Promise.resolve(JSON.stringify(targetPayload))

      return prepareDataPromise.then((encryptedOrPlainText) => {
        const promises = []
        let anyFailed = false
        if (needsFirestore) {
          if (!passphrase || !encryptedOrPlainText.startsWith('ENC:')) {
            return Promise.reject(
              new Error(
                'Zero-bypass encryption error: Outbound cloud payload must be AES-256-GCM encrypted with Master Passphrase.'
              )
            )
          }
          promises.push(
            fsChan
              .uploadBackup(encryptedOrPlainText, {
                scope: cfg.scope,
                dataHash: currentHash,
                stateRev,
                ...(options.previousPassphrase
                  ? { previousPassphrase: options.previousPassphrase }
                  : {}),
                ...(options.forcePassphraseRotation ? { forcePassphraseRotation: true } : {}),
                ...(options.forceMetadataSync ? { forceMetadataSync: true } : {})
              })
              .catch((e) => {
                anyFailed = true
                if (options.throwOnError) throw e
                logger.warn(`Firestore Sync (${cfg.scope}) Write Warning:`, e)
              })
          )
        }
        if (needsLocalLan) {
          if (!passphrase) {
            return Promise.reject(
              new Error(
                'Zero-bypass encryption error: Outbound LAN payload must be encrypted with Master Passphrase.'
              )
            )
          }
          promises.push(
            core.SyncTargets.LocalLAN.uploadShardedBuckets(
              targetPayload,
              passphrase,
              Boolean(options.forcePassphraseRotation)
            ).catch((e) => {
              anyFailed = true
              if (options.throwOnError) throw e
              logger.warn('Local LAN Sync Write Warning:', e)
            })
          )
        }
        return Promise.all(promises).then((results) => {
          if (promises.length > 0 && !anyFailed) {
            self.markSyncedNow(
              targetPayload,
              (core._mutationRev || 0) === stateRev ? currentHash : ''
            )
          }
          return results
        })
      })
    },

    pullAndMergeAll(options = {}) {
      const self = this
      const targets = (self.settings.enabledTargets || []).filter(
        (t) => t === 'firestore' || (cfg.supportsLan && t === 'localLan')
      )
      const passphrase = self.settings.passphrase
      if (targets.length === 0) return Promise.resolve({ merged: false, scope: cfg.scope })

      const fsChan = getFsChannel()
      const pullPromises = []
      const targetErrors = []
      if (targets.includes('firestore') && fsChan) {
        pullPromises.push(
          fsChan.downloadBackup().catch((err) => {
            targetErrors.push({ target: 'firestore', error: err })
            return null
          })
        )
      }
      if (cfg.supportsLan && targets.includes('localLan') && core.SyncTargets?.LocalLAN) {
        pullPromises.push(
          core.SyncTargets.LocalLAN.downloadShardedBuckets().catch((err) => {
            targetErrors.push({ target: 'localLan', error: err })
            return null
          })
        )
      }

      return Promise.all(pullPromises).then((results) => {
        const validSnapshots = results.filter((r) => r !== null && r !== undefined)
        if (validSnapshots.length === 0) {
          if (targetErrors.length > 0 && targetErrors.length === pullPromises.length) {
            if (options.throwOnTargetError) {
              return Promise.reject(targetErrors[0].error)
            }
          }
          if (options.skipEmptyUpload) {
            return {
              merged: false,
              scope: cfg.scope,
              uploadedLocal: false,
              ...(targetErrors.length > 0 ? { targetErrors } : {})
            }
          }
          return self
            .broadcastWrite(cfg.getPayload(core), {
              force: true,
              throwOnError: Boolean(options.throwOnTargetError)
            })
            .then(() => ({
              merged: false,
              scope: cfg.scope,
              uploadedLocal: true,
              ...(targetErrors.length > 0 ? { targetErrors } : {})
            }))
        }

        const decodePromises = validSnapshots.map((raw) => {
          if (raw && typeof raw === 'object' && raw.sharded && raw.buckets) {
            if (!passphrase) {
              return Promise.reject(
                new Error('Sharded backup is encrypted (ENC:), but no Master Passphrase is set.')
              )
            }
            const entries = Object.entries(raw.buckets)
            return Promise.all(
              entries.map(([bucketName, ct]) => {
                if (typeof ct !== 'string' || !ct.startsWith('ENC:')) {
                  return Promise.reject(new Error(`Unencrypted bucket "${bucketName}" rejected.`))
                }
                return core.E2EE.decrypt(ct, passphrase).then((dec) => [bucketName, dec])
              })
            ).then((pairs) => core.assembleBucketsIntoPayload(Object.fromEntries(pairs)))
          }
          if (raw && typeof raw === 'object' && raw.predecodedPayload) {
            return Promise.resolve(raw.predecodedPayload)
          }
          const rawStr = raw && typeof raw === 'object' ? raw.ciphertext : raw
          if (typeof rawStr === 'string' && rawStr.startsWith('ENC:')) {
            if (!passphrase) {
              return Promise.reject(
                new Error('Cloud backup is encrypted (ENC:), but no Master Passphrase is set.')
              )
            }
            return core.E2EE.decrypt(rawStr, passphrase)
          }
          return Promise.reject(
            new Error('Unencrypted cloud payload rejected. Zero-knowledge encryption required.')
          )
        })

        return Promise.all(decodePromises).then((decodedPayloads) => {
          const initialLocal = cfg.getPayload(core)
          let currentMerged = initialLocal
          const initialHash = core.computeDataHash(currentMerged)
          const mergeOpts = self.buildMergeOptions(initialLocal)
          const shouldAskOnConflict =
            cfg.scope === 'workshop' &&
            mergeOpts.conflictStrategy === 'ask' &&
            options.detectConflicts !== false
          let detectedConflicts = null

          decodedPayloads.forEach((remotePayload) => {
            if (remotePayload) {
              const rHash = core.computeDataHash(remotePayload)
              pushRemoteHash(rHash)
              const nextMerged = core.mergeStatePayloads(currentMerged, remotePayload, mergeOpts)
              if (shouldAskOnConflict && !detectedConflicts) {
                detectedConflicts = core.detectSyncProfileConflicts(
                  initialLocal,
                  remotePayload,
                  nextMerged,
                  {
                    lastSyncedAt: mergeOpts.lastSyncedAt,
                    localDirty: mergeOpts.localDirty,
                    includeAllFields: true,
                    includeItems: true
                  }
                )
              }
              currentMerged = nextMerged
            }
          })

          const finalHash = core.computeDataHash(currentMerged)
          const hasChanges = finalHash !== initialHash
          if (hasChanges) {
            cfg.applyPayload(core, currentMerged)
            cfg.saveDomain(core, true)
            core.emitChange('multi_device_sync', { domain: cfg.scope, hasChanges: true })
          }
          decodedPayloads.forEach((p) => {
            if (cfg.scope === 'workshop' && p && p.wrappedShopOwnerKeypair) {
              self._captureWrappedOwnerKey(p)
            }
          })
          if (detectedConflicts) {
            core.pendingProfileConflicts = detectedConflicts
            core.emitChange('profile_conflict', { conflicts: detectedConflicts })
          } else {
            self.markSyncedNow()
          }

          const computeShared =
            typeof core.computeSharedDataHash === 'function'
              ? (p) => core.computeSharedDataHash(p)
              : (p) => core.computeDataHash(p)
          const finalSharedHash = computeShared(currentMerged)
          const allRemotesHaveFinalHash =
            decodedPayloads.length > 0 &&
            decodedPayloads.every((p) => computeShared(p) === finalSharedHash)

          if (!allRemotesHaveFinalHash && !detectedConflicts) {
            const facade = getSelfFacade()
            const writePromise =
              facade && typeof facade.broadcastWrite === 'function'
                ? facade.broadcastWrite(currentMerged, {
                    force: true,
                    throwOnError: Boolean(options.throwOnTargetError)
                  })
                : self.broadcastWrite(currentMerged, {
                    force: true,
                    throwOnError: Boolean(options.throwOnTargetError)
                  })
            return writePromise
              .then(() => ({
                merged: true,
                scope: cfg.scope,
                hasChanges,
                conflicts: null,
                conflictStrategy: mergeOpts.conflictStrategy
              }))
          }
          return {
            merged: true,
            scope: cfg.scope,
            hasChanges,
            conflicts: detectedConflicts,
            conflictStrategy: mergeOpts.conflictStrategy
          }
        })
      })
    }
  }
}

export function createSyncManager(core) {
  const channels = {
    workshop: createSyncChannelController(core, CHANNEL_STORAGE.workshop),
    rider: createSyncChannelController(core, CHANNEL_STORAGE.rider)
  }

  const getActiveScope = () =>
    typeof core.getActiveDomain === 'function' && core.getActiveDomain() === 'rider'
      ? 'rider'
      : 'workshop'

  const manager = {
    getChannel(scope = null) {
      if (scope === 'rider') return channels.rider
      if (scope === 'workshop') return channels.workshop
      return channels[getActiveScope()]
    },
    getActiveChannel() {
      return channels[getActiveScope()]
    },
    startAllEnabledLiveSyncs() {
      if (channels.workshop.settings.passphrase && !channels.workshop._pairingInFlight) {
        if (channels.workshop.isTargetEnabled('firestore')) {
          core.SyncTargets?.Firestore?.getChannel?.('workshop')?.startLiveSync?.()
        }
        if (channels.workshop.isTargetEnabled('localLan')) {
          core.SyncTargets?.LocalLAN?.startLiveSync?.()
        }
      }
      if (channels.rider.settings.passphrase && !channels.rider._pairingInFlight) {
        if (channels.rider.isTargetEnabled('firestore')) {
          core.SyncTargets?.Firestore?.getChannel?.('rider')?.startLiveSync?.()
        }
      }
    },
    stopAllLiveSyncs() {
      core.SyncTargets?.Firestore?.stopAllLiveSyncs?.()
      core.SyncTargets?.LocalLAN?.stopLiveSync?.()
    },
    pullAndMergeAllEnabledChannels(options = {}) {
      const tasks = []
      if (
        channels.workshop.settings.passphrase &&
        (channels.workshop.isTargetEnabled('firestore') ||
          channels.workshop.isTargetEnabled('localLan'))
      ) {
        tasks.push(channels.workshop.pullAndMergeAll(options).catch(() => null))
      }
      if (
        channels.rider.settings.passphrase &&
        channels.rider.isTargetEnabled('firestore')
      ) {
        tasks.push(channels.rider.pullAndMergeAll({ ...options, detectConflicts: false }).catch(() => null))
      }
      return Promise.all(tasks)
    },
    get _pairingInFlight() {
      return channels.workshop._pairingInFlight || channels.rider._pairingInFlight
    },
    set _pairingInFlight(val) {
      this.getActiveChannel()._pairingInFlight = Boolean(val)
    },
    get settings() {
      return this.getActiveChannel().settings
    },
    set settings(val) {
      this.getActiveChannel().settings = val
    },
    get writeDebounceTimer() {
      return this.getActiveChannel().writeDebounceTimer
    },
    set writeDebounceTimer(val) {
      this.getActiveChannel().writeDebounceTimer = val
    },
    clearWriteDebounce() {
      channels.workshop.clearWriteDebounce()
      channels.rider.clearWriteDebounce()
    },
    saveSyncSettings() {
      return this.getActiveChannel().saveSyncSettings()
    },
    isTargetEnabled(t) {
      return this.getActiveChannel().isTargetEnabled(t)
    },
    getConflictStrategy() {
      return this.getActiveChannel().getConflictStrategy()
    },
    setConflictStrategy(s) {
      return this.getActiveChannel().setConflictStrategy(s)
    },
    normalizeRecoveryCode(c) {
      return this.getActiveChannel().normalizeRecoveryCode(c)
    },
    getRecoveryCodeHash() {
      return this.getActiveChannel().getRecoveryCodeHash()
    },
    setRecoveryCodeHash(h) {
      return this.getActiveChannel().setRecoveryCodeHash(h)
    },
    rotateMasterPassphrase(p) {
      return this.getActiveChannel().rotateMasterPassphrase(p)
    },
    generateAndRotateMasterPassphrase() {
      return this.getActiveChannel().generateAndRotateMasterPassphrase()
    },
    syncRecoveryCodeHashToTargets(h) {
      return this.getActiveChannel().syncRecoveryCodeHashToTargets(h)
    },
    getWrappedOwnerKeypair() {
      return channels.workshop.getWrappedOwnerKeypair()
    },
    setWrappedOwnerKeypair(e) {
      return channels.workshop.setWrappedOwnerKeypair(e)
    },
    hasRecoverableOwnerSigningKey() {
      return channels.workshop.hasRecoverableOwnerSigningKey()
    },
    unlockOwnerSigningKeyWithRecoveryCode(c) {
      return channels.workshop.unlockOwnerSigningKeyWithRecoveryCode(c)
    },
    generateRecoveryCode() {
      return this.getActiveChannel().generateRecoveryCode()
    },
    revokeDevice(pk, rc) {
      return this.getActiveChannel().revokeDevice(pk, rc)
    },
    getRegisteredDevices() {
      return this.getActiveChannel().getRegisteredDevices()
    },
    registerCurrentDevice() {
      return this.getActiveChannel().registerCurrentDevice()
    },
    markDeviceRevoked(pk) {
      return this.getActiveChannel().markDeviceRevoked(pk)
    },
    getActiveDevicePublicKeys() {
      return this.getActiveChannel().getActiveDevicePublicKeys()
    },
    getRevokedDevicePublicKeys() {
      return this.getActiveChannel().getRevokedDevicePublicKeys()
    },
    getLastSyncMeta() {
      return this.getActiveChannel().getLastSyncMeta()
    },
    markSyncedNow(p) {
      return this.getActiveChannel().markSyncedNow(p)
    },
    buildMergeOptions(p) {
      return this.getActiveChannel().buildMergeOptions(p)
    },
    postToFirestoreIfReady() {
      return this.getActiveChannel().postToFirestoreIfReady()
    },
    toggleTarget(t, enable, options) {
      return this.getActiveChannel().toggleTarget(t, enable, options)
    },
    updatePassphrase(p) {
      return this.getActiveChannel().updatePassphrase(p)
    },
    setPassphrase(p) {
      return this.getActiveChannel().setPassphrase(p)
    },
    setFirestoreSyncCode(c) {
      return this.getActiveChannel().setFirestoreSyncCode(c)
    },
    setFirestoreEnabled(e, o) {
      return this.getActiveChannel().setFirestoreEnabled(e, o)
    },
    getDevicePairingLink(c, p) {
      return this.getActiveChannel().getDevicePairingLink(c, p)
    },
    pairDevice(c, p, lan, proof, hints) {
      return this.getActiveChannel().pairDevice(c, p, lan, proof, hints)
    },
    broadcastWriteDebounced(p, d) {
      return this.getActiveChannel().broadcastWriteDebounced(p, d)
    },
    _attachEncryptedOwnerKeyIfShop(p) {
      return channels.workshop._attachEncryptedOwnerKeyIfShop(p)
    },
    _captureWrappedOwnerKey(p) {
      return channels.workshop._captureWrappedOwnerKey(p)
    },
    broadcastWrite(p, o) {
      return this.getActiveChannel().broadcastWrite(p, o)
    },
    pullAndMergeAll(o) {
      return this.getActiveChannel().pullAndMergeAll(o)
    }
  }

  return manager
}
