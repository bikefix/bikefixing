import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from '../core/constants.js'
import { normalizeRole, isBlankOrGenericDisplayName, normalizeRoleNames } from '../core/geoPricing.js'
import { logger } from '../core/logger.js'

export function createSyncManager(core) {
  let initialEnabledTargets = []
  let initialPassphrase = ''
  try {
    if (typeof localStorage !== 'undefined') {
      initialEnabledTargets = JSON.parse(
        localStorage.getItem(STORAGE_KEYS.SYNC_TARGETS) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.SYNC_TARGETS) ||
          '[]'
      )
      initialPassphrase =
        localStorage.getItem(STORAGE_KEYS.SYNC_PASSPHRASE) ||
        localStorage.getItem(LEGACY_STORAGE_KEYS.SYNC_PASSPHRASE) ||
        ''
    }
  } catch {
    initialEnabledTargets = []
    initialPassphrase = ''
  }

  return {
    settings: {
      enabledTargets: Array.isArray(initialEnabledTargets) ? initialEnabledTargets : [],
      passphrase: initialPassphrase
    },
    writeDebounceTimer: null,
    _writeDebounceResolve: null,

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
          localStorage.setItem(
            STORAGE_KEYS.SYNC_TARGETS,
            JSON.stringify(this.settings.enabledTargets)
          )
          localStorage.setItem(STORAGE_KEYS.SYNC_PASSPHRASE, this.settings.passphrase || '')
        } catch {
          // ignore
        }
      }
    },

    isTargetEnabled(targetName) {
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

    normalizeRecoveryCode(code) {
      return String(code || '').replace(/\D/g, '')
    },

    getRecoveryCodeHash() {
      if (typeof localStorage === 'undefined') return ''
      try {
        return String(localStorage.getItem(STORAGE_KEYS.RECOVERY_CODE_HASH) || '').trim()
      } catch {
        return ''
      }
    },

    setRecoveryCodeHash(hash) {
      if (typeof localStorage === 'undefined') return ''
      const clean = String(hash || '').trim().toLowerCase()
      if (!clean) return ''
      try {
        localStorage.setItem(STORAGE_KEYS.RECOVERY_CODE_HASH, clean)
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
      const currentPayload = core.getPayloadFromState()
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
            throw new Error(
              `Hash mismatch after re-encryption (${beforeHash} !== ${afterHash})`
            )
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
                // Roll back local passphrase if cloud/LAN rotation could not commit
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
          this.broadcastWrite(core.getPayloadFromState(), {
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
          // ignore storage quota errors
        }
      }
      return clean
    },

    hasRecoverableOwnerSigningKey() {
      if (core.state?.role !== 'shop') return false
      const wrapped = this.getWrappedOwnerKeypair()
      if (!wrapped || !wrapped.publicKeySpki) return false
      return Boolean(core.CLIENT_ID && wrapped.publicKeySpki !== core.CLIENT_ID)
    },

    unlockOwnerSigningKeyWithRecoveryCode(recoveryCode) {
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
        core.CryptoKeys && typeof core.CryptoKeys.exportStoredKeyPair === 'function'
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
        this.isTargetEnabled('localLan') &&
        core.SyncTargets?.LocalLAN &&
        Boolean(core.SyncTargets.LocalLAN.getServerUrl())
      if (hasFs && core.SyncTargets?.Firestore?.revokeWorkshopDevice) {
        return core.SyncTargets.Firestore.revokeWorkshopDevice(cleanTarget, recoveryCode)
      }
      if (hasLan && core.SyncTargets?.LocalLAN?.revokeDevice) {
        return core.SyncTargets.LocalLAN.revokeDevice(cleanTarget, recoveryCode)
      }
      return Promise.reject(
        new Error('Enable Cloud Sync or Local LAN Sync before revoking a paired device.')
      )
    },

    getRegisteredDevices() {
      if (typeof localStorage === 'undefined') return []
      try {
        const parsed = JSON.parse(localStorage.getItem(STORAGE_KEYS.DEVICE_REGISTRY) || '[]')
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
        const role = core.state?.role || ''
        const profileName =
          String(core.state?.profile?.displayName || '').trim() ||
          String(core.state?.profile?.shopName || '').trim() ||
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
            localStorage.setItem(STORAGE_KEYS.DEVICE_REGISTRY, JSON.stringify(next))
          } catch {
            // Device display metadata is best-effort only.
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
          localStorage.setItem(STORAGE_KEYS.DEVICE_REGISTRY, JSON.stringify(devices))
        } catch {
          // Registry metadata is local display data only.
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

    getLastSyncMeta() {
      if (typeof localStorage === 'undefined') return { syncedAt: 0, syncedHash: '' }
      try {
        const raw = localStorage.getItem(STORAGE_KEYS.LAST_SYNCED_AT)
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

    markSyncedNow(payload = null) {
      if (typeof localStorage === 'undefined') return
      try {
        const target = payload || core.getPayloadFromState()
        const syncedHash = core.computeDataHash(target) || ''
        const syncedAt = Math.max(Date.now(), Number(target?.updatedAt || 0) || 0)
        localStorage.setItem(
          STORAGE_KEYS.LAST_SYNCED_AT,
          JSON.stringify({ syncedAt, syncedHash })
        )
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
        localDirty
      }
    },

    postToFirestoreIfReady() {
      const self = this
      const passphrase = self.settings.passphrase
      const existingCode = core.SyncTargets.Firestore.getExistingSyncCode()
      if (!passphrase || !existingCode) {
        return Promise.resolve()
      }
      const currentPayload =
        typeof core.getScopedSyncPayload === 'function'
          ? core.getScopedSyncPayload()
          : core.getPayloadFromState()
      const currentHash = core.computeDataHash(currentPayload)
      const syncCode =
        typeof core.SyncTargets?.Firestore?.getExistingSyncCode === 'function'
          ? core.SyncTargets.Firestore.getExistingSyncCode()
          : ''
      if (
        syncCode &&
        core.SyncTargets?.Firestore?.lastSyncedHashKey === `${syncCode}:${currentHash}`
      ) {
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
          return core.SyncTargets.Firestore.uploadBackup(encryptedData)
        })
        .catch((err) => {
          logger.warn('Firestore direct post error:', err)
        })
    },

    toggleTarget(targetName, enable, options = {}) {
      const idx = this.settings.enabledTargets.indexOf(targetName)
      if (enable && idx === -1) {
        this.settings.enabledTargets.push(targetName)
      } else if (!enable && idx !== -1) {
        this.settings.enabledTargets.splice(idx, 1)
      }
      this.saveSyncSettings()

      if (targetName === 'firestore') {
        if (enable) {
          if (!options.skipAutoSync) {
            // Always pull & merge BEFORE any upload so a new device joining an existing
            // sync code downloads the shop profile & jobs instead of overwriting them!
            this.pullAndMergeAll({ detectConflicts: true })
              .catch(() => {})
              .finally(() => {
                if (this.isTargetEnabled('firestore')) {
                  core.SyncTargets.Firestore.startLiveSync()
                }
              })
          }
        } else {
          core.SyncTargets.Firestore.stopLiveSync()
        }
      } else if (targetName === 'localLan' && core.SyncTargets.LocalLAN) {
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

      const currentPayload = core.getPayloadFromState()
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
            throw new Error(
              `Hash mismatch after re-encryption (${beforeHash} !== ${afterHash})`
            )
          }
          self.settings.passphrase = trimmed
          self.saveSyncSettings()
          if (core.E2EE && core.E2EE._keyCache) {
            core.E2EE._keyCache.clear()
          }
          if (self.isTargetEnabled('firestore') || self.isTargetEnabled('localLan')) {
            // Pull & merge first so a new device entering an existing channel's passphrase
            // inherits the remote shop profile instead of overwriting it with empty local state.
            return self.pullAndMergeAll({ detectConflicts: true })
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
      if (core.SyncTargets && core.SyncTargets.Firestore) {
        return core.SyncTargets.Firestore.setSyncCode(code)
      }
      return ''
    },

    setFirestoreEnabled(enable, options = {}) {
      this.toggleTarget('firestore', Boolean(enable), options)
    },

    getDevicePairingLink(customCode, customPassphrase) {
      const code =
        (customCode || '').trim() ||
        (core.SyncTargets && core.SyncTargets.Firestore
          ? core.SyncTargets.Firestore.getSyncCode()
          : '')
      const pass =
        (customPassphrase || '').trim() || (this.settings && this.settings.passphrase) || ''
      if (!code || !pass) return ''
      const origin =
        typeof window !== 'undefined' && window.location && window.location.origin
          ? window.location.origin
          : ''
      const lanUrl =
        this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN
          ? core.SyncTargets.LocalLAN.getServerUrl()
          : ''
      const lanProof =
        lanUrl && core.SyncTargets?.LocalLAN
          ? core.SyncTargets.LocalLAN.getPairingProof(code)
          : null
      const lanPart = lanUrl ? `&lan=${encodeURIComponent(lanUrl)}` : ''
      const fsPart = lanUrl && this.isTargetEnabled('firestore') ? '&fs=1' : ''
      const proofPart = lanProof
        ? `&lp=${encodeURIComponent(JSON.stringify(lanProof))}`
        : ''
      const activeRole = normalizeRole(core.state?.role) || ''
      const activeName = String(core.state?.profile?.displayName || '')
        .trim()
        .slice(0, 60)
      const rolePart = activeRole ? `&role=${encodeURIComponent(activeRole)}` : ''
      const namePart =
        activeName && !isBlankOrGenericDisplayName(activeName)
          ? `&name=${encodeURIComponent(activeName)}`
          : ''
      return `${origin}/sync#sync?code=${encodeURIComponent(code)}&pass=${encodeURIComponent(pass)}${lanPart}${fsPart}${proofPart}${rolePart}${namePart}`
    },

    pairDevice(syncCode, passphrase, lanServerUrl = '', lanPairingProof = null, pairingHints = null) {
      const cleanCode = String(syncCode || '').trim().toUpperCase()
      const cleanPass = String(passphrase || '').trim()
      const cleanLan = String(lanServerUrl || '').trim()
      if (!cleanCode || !cleanPass) {
        return Promise.reject(new Error('Both Sync Code and Master Passphrase are required'))
      }
      const hadLocalRole = Boolean(core.hasRole())
      const hadLocalName = !isBlankOrGenericDisplayName(core.state?.profile?.displayName)
      const hints = pairingHints && typeof pairingHints === 'object' ? pairingHints : {}
      const hintRole = normalizeRole(hints.role) || ''
      const hintName = String(hints.displayName || '')
        .trim()
        .slice(0, 60)

      this.settings.passphrase = cleanPass
      if (core.E2EE && core.E2EE._keyCache) {
        core.E2EE._keyCache.clear()
      }
      const formattedCode = this.setFirestoreSyncCode(cleanCode)
      if (cleanLan && core.SyncTargets?.LocalLAN) {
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
            localStorage.setItem(STORAGE_KEYS.SYNC_SHARE_MODE, 'true')
          } catch {
            // ignore
          }
        }
        this.setFirestoreEnabled(true, { skipAutoSync: true })
      }
      this.saveSyncSettings()
      this._pairingInFlight = true
      return this.pullAndMergeAll({
        detectConflicts: true,
        skipEmptyUpload: !hadLocalRole,
        skipKeyAdoption: Boolean(hintRole && hintRole !== 'shop'),
        throwOnTargetError: true
      })
        .then((res) => {
          this.registerCurrentDevice().catch(() => {})
          // When a brand-new device scans a QR code, mirror the exact role & name of the device
          // they were just using (while keeping already-configured devices' local role & name intact).
          if (!hadLocalRole && (hintRole || hintName)) {
            let identityUpdated = false
            const targetRole = hintRole || core.state.role || null
            if (targetRole && core.state.role !== targetRole) {
              core.state.role = targetRole
              identityUpdated = true
            }
            if (!hadLocalName && hintName && !isBlankOrGenericDisplayName(hintName)) {
              if (!core.state.profile || typeof core.state.profile !== 'object') {
                core.state.profile = {}
              }
              if (core.state.profile.displayName !== hintName) {
                core.state.profile.displayName = hintName
                identityUpdated = true
              }
              const nextRoleNames = normalizeRoleNames(core.state.profile.roleNames)
              if (targetRole && nextRoleNames[targetRole] !== hintName) {
                nextRoleNames[targetRole] = hintName
                core.state.profile.roleNames = nextRoleNames
                identityUpdated = true
              }
              if (targetRole === 'shop' && !String(core.state.profile.ownerName || '').trim()) {
                core.state.profile.ownerName = hintName
                identityUpdated = true
              }
            }
            if (identityUpdated) {
              core.saveState(true)
              core.emitChange('multi_device_sync', { hasChanges: true, paired: true })
            }
          }
          if (this.isTargetEnabled('firestore') && core.SyncTargets?.Firestore?.startLiveSync) {
            core.SyncTargets.Firestore.startLiveSync()
          }
          if (this.isTargetEnabled('localLan') && core.SyncTargets?.LocalLAN?.startLiveSync) {
            core.SyncTargets.LocalLAN.startLiveSync()
          }
          return {
            ...res,
            syncCode: formattedCode,
            hadLocalRole,
            pairedRole: core.state?.role || null,
            pairedDisplayName: core.state?.profile?.displayName || ''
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
          const latestPayload = payload || core.getPayloadFromState()
          self.broadcastWrite(latestPayload).then(resolve).catch(resolve)
        }, delayMs)
      })
    },

    _attachEncryptedOwnerKeyIfShop(payload) {
      if (!payload) return Promise.resolve(payload)
      // Strict per-device key isolation: NEVER embed raw privateKeyJwk inside shared workshop_sync.
      // Only carry the Recovery-Code-wrapped ENC:... owner key envelope so paired Mechanic/Receptionist
      // devices cannot extract the Owner's signing key while preserving recovery for a replacement Owner device.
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
      const rawTargetPayload = payload || core.getPayloadFromState()
      const targetPayload =
        typeof core.getScopedSyncPayload === 'function'
          ? core.getScopedSyncPayload(rawTargetPayload)
          : rawTargetPayload
      const currentHash = core.computeDataHash(targetPayload)

      if (
        (targets.includes('firestore') || targets.includes('localLan')) &&
        (!passphrase || !String(passphrase).trim())
      ) {
        return Promise.resolve()
      }

      const syncCode =
        typeof core.SyncTargets?.Firestore?.getSyncCode === 'function'
          ? core.SyncTargets.Firestore.getSyncCode()
          : ''
      const isDuplicateFirestore =
        !options.force &&
        Boolean(syncCode) &&
        core.SyncTargets?.Firestore?.lastSyncedHashKey === `${syncCode}:${currentHash}`
      const needsFirestore = targets.includes('firestore') && !isDuplicateFirestore
      const needsLocalLan = Boolean(targets.includes('localLan') && core.SyncTargets?.LocalLAN)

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
            core.SyncTargets.Firestore.uploadBackup(encryptedOrPlainText, {
              ...(options.previousPassphrase
                ? { previousPassphrase: options.previousPassphrase }
                : {}),
              ...(options.forcePassphraseRotation ? { forcePassphraseRotation: true } : {}),
              ...(options.forceMetadataSync ? { forceMetadataSync: true } : {})
            }).catch((e) => {
              anyFailed = true
              if (options.throwOnError) throw e
              logger.warn('Firestore Sync Write Warning:', e)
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
            ).catch(
              (e) => {
                anyFailed = true
                if (options.throwOnError) throw e
                logger.warn('Local LAN Sync Write Warning:', e)
              }
            )
          )
        }
        return Promise.all(promises).then((results) => {
          if (promises.length > 0 && !anyFailed) {
            self.markSyncedNow()
          }
          return results
        })
      })
    },

    pullAndMergeAll(options = {}) {
      const self = this
      const targets = self.settings.enabledTargets || []
      const passphrase = self.settings.passphrase
      if (targets.length === 0) return Promise.resolve({ merged: false })

      const pullPromises = []
      const targetErrors = []
      if (targets.includes('firestore')) {
        pullPromises.push(
          core.SyncTargets.Firestore.downloadBackup().catch((err) => {
            targetErrors.push({ target: 'firestore', error: err })
            return null
          })
        )
      }
      if (targets.includes('localLan') && core.SyncTargets?.LocalLAN) {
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
              uploadedLocal: false,
              ...(targetErrors.length > 0 ? { targetErrors } : {})
            }
          }
          return self
            .broadcastWrite(core.getPayloadFromState(), {
              force: true,
              throwOnError: Boolean(options.throwOnTargetError)
            })
            .then(() => ({
              merged: false,
              uploadedLocal: true,
              ...(targetErrors.length > 0 ? { targetErrors } : {})
            }))
        }

        const decodePromises = validSnapshots.map((raw) => {
          if (raw && typeof raw === 'object' && raw.sharded && raw.buckets) {
            if (!passphrase) {
              return Promise.reject(
                new Error(
                  'Sharded backup is encrypted (ENC:), but no Master Passphrase is set.'
                )
              )
            }
            const entries = Object.entries(raw.buckets)
            return Promise.all(
              entries.map(([bucketName, ct]) => {
                if (typeof ct !== 'string' || !ct.startsWith('ENC:')) {
                  return Promise.reject(
                    new Error(`Unencrypted bucket "${bucketName}" rejected.`)
                  )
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
                new Error(
                  'Cloud backup is encrypted (ENC:), but no Master Passphrase is set.'
                )
              )
            }
            return core.E2EE.decrypt(rawStr, passphrase)
          }
          return Promise.reject(
            new Error(
              'Unencrypted cloud payload rejected. Zero-knowledge encryption required.'
            )
          )
        })

        return Promise.all(decodePromises).then((decodedPayloads) => {
          const initialLocal = core.getPayloadFromState()
          let currentMerged = initialLocal
          const initialHash = core.computeDataHash(currentMerged)
          const mergeOpts = self.buildMergeOptions(initialLocal)
          const shouldAskOnConflict =
            mergeOpts.conflictStrategy === 'ask' && options.detectConflicts !== false
          let detectedConflicts = null

          decodedPayloads.forEach((remotePayload) => {
            if (remotePayload) {
              const rHash = core.computeDataHash(remotePayload)
              if (rHash) {
                if (!core.state.remoteHashHistory) core.state.remoteHashHistory = []
                if (!core.state.remoteHashHistory.includes(rHash)) {
                  core.state.remoteHashHistory.push(rHash)
                  if (core.state.remoteHashHistory.length > 50) {
                    core.state.remoteHashHistory.shift()
                  }
                }
              }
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
            core.applyPayloadToState(currentMerged)
            core.saveState(true)
            core.emitChange('multi_device_sync', { hasChanges: true })
          }
          decodedPayloads.forEach((p) => {
            if (p && p.wrappedShopOwnerKeypair) {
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

          // Defer overwriting remote shop profile / items while the user chooses in "Ask Me" mode;
          // resolveProfileConflicts() will broadcast the winner!
          if (!allRemotesHaveFinalHash && !detectedConflicts) {
            return self
              .broadcastWrite(currentMerged, {
                force: true,
                throwOnError: Boolean(options.throwOnTargetError)
              })
              .then(() => ({
                merged: true,
                hasChanges,
                conflicts: null,
                conflictStrategy: mergeOpts.conflictStrategy
              }))
          }
          return {
            merged: true,
            hasChanges,
            conflicts: detectedConflicts,
            conflictStrategy: mergeOpts.conflictStrategy
          }
        })
      })
    }
  }
}
