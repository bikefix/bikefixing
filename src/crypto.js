import { STORAGE_KEYS, LEGACY_STORAGE_KEYS } from './core/constants.js'

function getSubtleCrypto() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && globalThis.crypto.subtle) {
    return globalThis.crypto.subtle
  }
  if (typeof window !== 'undefined' && window.crypto && window.crypto.subtle) {
    return window.crypto.subtle
  }
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    return crypto.subtle
  }
  return null
}

function getCryptoObj() {
  if (typeof globalThis !== 'undefined' && globalThis.crypto) return globalThis.crypto
  if (typeof window !== 'undefined' && window.crypto) return window.crypto
  if (typeof crypto !== 'undefined') return crypto
  return null
}

export function arrayBufferToBase64(buffer) {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer)
  if (typeof Buffer !== 'undefined' && typeof window === 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  if (typeof btoa !== 'undefined') {
    const chunkSize = 0x8000
    const parts = []
    for (let i = 0; i < bytes.byteLength; i += chunkSize) {
      parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + chunkSize)))
    }
    return btoa(parts.join(''))
  }
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
  }
  throw new Error('No Base64 encoder available')
}

export function base64ToArrayBuffer(base64) {
  if (typeof atob !== 'undefined') {
    const binaryString = atob(base64)
    const len = binaryString.length
    const bytes = new Uint8Array(len)
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i)
    }
    return bytes.buffer
  }
  if (typeof Buffer !== 'undefined') {
    const buf = Buffer.from(base64, 'base64')
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  }
  throw new Error('No Base64 decoder available')
}

async function runGzipStream(bytes, StreamCtor) {
  if (typeof StreamCtor !== 'function') return null
  try {
    const stream = new StreamCtor('gzip')
    const writer = stream.writable.getWriter()
    const writePromise = writer
      .write(bytes)
      .then(() => writer.close())
      .catch((err) => {
        try {
          writer.abort(err)
        } catch {
          // ignore
        }
        throw err
      })
    const reader = stream.readable.getReader()
    const chunks = []
    let total = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      if (value && value.byteLength) {
        chunks.push(value)
        total += value.byteLength
      }
    }
    await writePromise
    const out = new Uint8Array(total)
    let offset = 0
    for (let i = 0; i < chunks.length; i++) {
      out.set(chunks[i], offset)
      offset += chunks[i].byteLength
    }
    return out
  } catch {
    return null
  }
}

function getCompressionStreamCtor() {
  if (typeof globalThis !== 'undefined' && typeof globalThis.CompressionStream === 'function') {
    return globalThis.CompressionStream
  }
  if (typeof window !== 'undefined' && typeof window.CompressionStream === 'function') {
    return window.CompressionStream
  }
  return null
}

function getDecompressionStreamCtor() {
  if (typeof globalThis !== 'undefined' && typeof globalThis.DecompressionStream === 'function') {
    return globalThis.DecompressionStream
  }
  if (typeof window !== 'undefined' && typeof window.DecompressionStream === 'function') {
    return window.DecompressionStream
  }
  return null
}

async function compressBeforeEncrypt(rawBytes) {
  if (!rawBytes || rawBytes.byteLength < 512) return rawBytes
  const gz = await runGzipStream(rawBytes, getCompressionStreamCtor())
  if (gz && gz.byteLength > 0 && gz.byteLength < rawBytes.byteLength) {
    return gz
  }
  return rawBytes
}

async function decompressAfterDecrypt(decryptedBytes) {
  if (
    decryptedBytes &&
    decryptedBytes.byteLength >= 2 &&
    decryptedBytes[0] === 0x1f &&
    decryptedBytes[1] === 0x8b
  ) {
    const raw = await runGzipStream(decryptedBytes, getDecompressionStreamCtor())
    if (!raw) {
      const err = new Error('Could not decompress encrypted payload.')
      err.code = 'CORRUPTED_PAYLOAD'
      throw err
    }
    return raw
  }
  return decryptedBytes
}

// --- HABITUAL E2EE (AES-256-GCM + PBKDF2 SHA-256) ---
export const E2EE = {
  _keyCache: new Map(),

  _getSaltHex(saltBytes) {
    if (!saltBytes) return ''
    let hex = ''
    for (let i = 0; i < saltBytes.length; i++) {
      hex += saltBytes[i].toString(16).padStart(2, '0')
    }
    return hex
  },

  getKey(passphrase, saltBytes) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    const saltHex = this._getSaltHex(saltBytes)
    const cacheKey = passphrase + '_' + saltHex

    if (this._keyCache.has(cacheKey)) {
      return Promise.resolve(this._keyCache.get(cacheKey))
    }

    const enc = new TextEncoder()
    const isEmulLocal =
      (typeof window !== 'undefined' &&
        window.location &&
        (window.location.hostname === '127.0.0.1' ||
          window.location.hostname === 'localhost' ||
          window.location.protocol === 'file:' ||
          window.location.search.includes('emulator=true') ||
          (typeof localStorage !== 'undefined' &&
            (localStorage.getItem(STORAGE_KEYS.USE_EMULATOR) ||
              localStorage.getItem(LEGACY_STORAGE_KEYS.USE_EMULATOR)) === 'true'))) ||
      (typeof process !== 'undefined' &&
        process.env &&
        (process.env.VITEST ||
          process.env.NODE_ENV === 'test' ||
          process.env.FIRESTORE_EMULATOR_HOST ||
          process.env.FIREBASE_FIRESTORE_EMULATOR_HOST ||
          process.env.FUNCTIONS_EMULATOR))

    const iterations = isEmulLocal ? 1 : 100000

    return subtle
      .importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey'])
      .then((baseKey) =>
        subtle.deriveKey(
          {
            name: 'PBKDF2',
            salt: saltBytes,
            iterations,
            hash: 'SHA-256'
          },
          baseKey,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt']
        )
      )
      .then((derivedKey) => {
        this._keyCache.set(cacheKey, derivedKey)
        if (this._keyCache.size > 50) {
          const firstKey = this._keyCache.keys().next().value
          this._keyCache.delete(firstKey)
        }
        return derivedKey
      })
  },

  getSaltForPassphrase(passphrase) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    const enc = new TextEncoder()
    return subtle
      .digest('SHA-256', enc.encode('habitual_salt_v1_' + passphrase))
      .then((hashBuffer) => new Uint8Array(hashBuffer, 0, 16))
  },

  encrypt(jsonPayload, passphrase) {
    if (!passphrase || passphrase.trim() === '') {
      return Promise.resolve(JSON.stringify(jsonPayload))
    }
    const subtle = getSubtleCrypto()
    const cryptoObj = getCryptoObj()
    if (!subtle || !cryptoObj) return Promise.reject(new Error('Web Crypto API is required'))

    const enc = new TextEncoder()
    const rawBytes = enc.encode(JSON.stringify(jsonPayload))

    return Promise.all([this.getSaltForPassphrase(passphrase), compressBeforeEncrypt(rawBytes)]).then(
      ([salt, plaintext]) => {
        const iv = cryptoObj.getRandomValues(new Uint8Array(12))
        return this.getKey(passphrase, salt)
          .then((key) => subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext))
          .then((encryptedBuffer) => {
            const encryptedArr = new Uint8Array(encryptedBuffer)
            const combined = new Uint8Array(salt.length + iv.length + encryptedArr.length)
            combined.set(salt, 0)
            combined.set(iv, salt.length)
            combined.set(encryptedArr, salt.length + iv.length)
            return 'ENC:' + arrayBufferToBase64(combined.buffer)
          })
      }
    )
  },

  decrypt(cipherTextString, passphrase) {
    if (!cipherTextString) {
      const err = new Error('Encrypted data is empty.')
      err.code = 'EMPTY_CIPHERTEXT'
      return Promise.reject(err)
    }
    if (!cipherTextString.startsWith('ENC:')) {
      try {
        return Promise.resolve(JSON.parse(cipherTextString))
      } catch {
        const err = new Error('Invalid unencrypted JSON format.')
        err.code = 'INVALID_JSON'
        return Promise.reject(err)
      }
    }

    if (!passphrase || passphrase.trim() === '') {
      const err = new Error('Passphrase required for encrypted data.')
      err.code = 'MISSING_PASSPHRASE'
      return Promise.reject(err)
    }

    const subtle = getSubtleCrypto()
    if (!subtle) {
      const err = new Error('Web Crypto API is required')
      err.code = 'CRYPTO_UNAVAILABLE'
      return Promise.reject(err)
    }

    let bytes
    try {
      bytes = new Uint8Array(base64ToArrayBuffer(cipherTextString.slice(4)))
    } catch {
      const err = new Error('Encrypted data appears corrupted or incomplete.')
      err.code = 'CORRUPTED_CIPHERTEXT'
      return Promise.reject(err)
    }
    if (bytes.length <= 28) {
      const err = new Error('Encrypted data appears corrupted or incomplete.')
      err.code = 'CORRUPTED_CIPHERTEXT'
      return Promise.reject(err)
    }
    const salt = bytes.slice(0, 16)
    const iv = bytes.slice(16, 28)
    const ciphertext = bytes.slice(28)

    return this.getKey(passphrase, salt)
      .then((key) =>
        subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext).catch((e) => {
          if (e && e.name === 'OperationError') {
            const err = new Error(
              'Wrong password or passphrase — could not decrypt this data. Check for typos (passwords are case-sensitive) and try again.'
            )
            err.code = 'WRONG_PASSPHRASE'
            throw err
          }
          throw e
        })
      )
      .then((decryptedBuffer) => decompressAfterDecrypt(new Uint8Array(decryptedBuffer)))
      .then((plainBytes) => {
        const dec = new TextDecoder()
        try {
          return JSON.parse(dec.decode(plainBytes))
        } catch {
          const err = new Error('Decrypted data was not valid JSON and may be corrupted.')
          err.code = 'CORRUPTED_PAYLOAD'
          throw err
        }
      })
  }
}

// --- HABITUAL CRYPTOKEYS (ECDSA P-256 ZERO-LOGIN DEVICE IDENTITY & SIGNATURES) ---
export const CryptoKeys = {
  arrayBufferToBase64,
  base64ToArrayBuffer,
  _cachedKeyPair: null,
  _inFlightKeyPairPromise: null,
  _cachedBookingKeyPair: null,
  _inFlightBookingKeyPromise: null,

  sha256Hex(input) {
    const subtle = getSubtleCrypto()
    if (!subtle) {
      return Promise.reject(new Error('Web Crypto API is required'))
    }
    const bytes = new TextEncoder().encode(String(input || ''))
    return subtle.digest('SHA-256', bytes).then((buf) =>
      Array.from(new Uint8Array(buf))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('')
    )
  },

  generateKeyPair() {
    const subtle = getSubtleCrypto()
    if (!subtle) {
      return Promise.reject(
        new Error('Web Crypto API (crypto.subtle) is not supported in this environment.')
      )
    }
    return subtle.generateKey(
      {
        name: 'ECDSA',
        namedCurve: 'P-256'
      },
      true,
      ['sign', 'verify']
    )
  },

  exportPublicKey(publicKey) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    return subtle.exportKey('spki', publicKey).then((spkiBuffer) => arrayBufferToBase64(spkiBuffer))
  },

  importPublicKey(spkiBase64) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    try {
      const buffer = base64ToArrayBuffer(spkiBase64)
      return subtle.importKey(
        'spki',
        buffer,
        {
          name: 'ECDSA',
          namedCurve: 'P-256'
        },
        true,
        ['verify']
      )
    } catch (e) {
      return Promise.reject(e)
    }
  },

  exportPrivateKey(privateKey) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    return subtle.exportKey('jwk', privateKey).then((jwk) => JSON.stringify(jwk))
  },

  importPrivateKey(jwkString) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    try {
      const jwk = typeof jwkString === 'string' ? JSON.parse(jwkString) : jwkString
      return subtle.importKey(
        'jwk',
        jwk,
        {
          name: 'ECDSA',
          namedCurve: 'P-256'
        },
        true,
        ['sign']
      )
    } catch (e) {
      return Promise.reject(e)
    }
  },

  getOrCreateUserKeyPair() {
    if (this._cachedKeyPair) {
      return Promise.resolve(this._cachedKeyPair)
    }
    if (this._inFlightKeyPairPromise) {
      return this._inFlightKeyPairPromise
    }

    let stored = null
    if (typeof localStorage !== 'undefined') {
      try {
        const item =
          localStorage.getItem(STORAGE_KEYS.EC_KEYPAIR) ||
          localStorage.getItem(LEGACY_STORAGE_KEYS.EC_KEYPAIR)
        if (item) stored = JSON.parse(item)
      } catch (e) {
        console.warn('Error reading stored keypair:', e)
      }
    }

    const work =
      stored && stored.privateKeyJwk && stored.publicKeySpki
        ? Promise.all([
            this.importPrivateKey(stored.privateKeyJwk),
            this.importPublicKey(stored.publicKeySpki)
          ])
            .then((keys) => {
              const result = {
                privateKey: keys[0],
                publicKey: keys[1],
                publicKeyBase64: stored.publicKeySpki
              }
              this._cachedKeyPair = result
              return result
            })
            .catch(() => this._createNewUserKeyPair())
        : this._createNewUserKeyPair()

    this._inFlightKeyPairPromise = work.finally(() => {
      this._inFlightKeyPairPromise = null
    })
    return this._inFlightKeyPairPromise
  },

  _createNewUserKeyPair() {
    let generatedKeys = null
    let pubSpki = ''
    let privJwk = ''

    return this.generateKeyPair()
      .then((keyPair) => {
        generatedKeys = keyPair
        return this.exportPublicKey(keyPair.publicKey)
      })
      .then((spkiBase64) => {
        pubSpki = spkiBase64
        return this.exportPrivateKey(generatedKeys.privateKey)
      })
      .then((jwkString) => {
        privJwk = jwkString
        if (typeof localStorage !== 'undefined') {
          try {
            const serialized = JSON.stringify({
              privateKeyJwk: privJwk,
              publicKeySpki: pubSpki
            })
            localStorage.setItem(STORAGE_KEYS.EC_KEYPAIR, serialized)
          } catch (e) {
            console.warn('Unable to store keypair in localStorage:', e)
          }
        }
        const result = {
          privateKey: generatedKeys.privateKey,
          publicKey: generatedKeys.publicKey,
          publicKeyBase64: pubSpki
        }
        this._cachedKeyPair = result
        this._inFlightKeyPairPromise = null
        return result
      })
  },

  exportStoredKeyPair() {
    return this.getOrCreateUserKeyPair().then((kp) => {
      if (typeof localStorage !== 'undefined') {
        try {
          const raw =
            localStorage.getItem(STORAGE_KEYS.EC_KEYPAIR) ||
            localStorage.getItem(LEGACY_STORAGE_KEYS.EC_KEYPAIR)
          if (raw) {
            const parsed = JSON.parse(raw)
            if (
              parsed &&
              parsed.privateKeyJwk &&
              parsed.publicKeySpki &&
              parsed.publicKeySpki === kp.publicKeyBase64
            ) {
              return {
                privateKeyJwk: parsed.privateKeyJwk,
                publicKeySpki: parsed.publicKeySpki
              }
            }
          }
        } catch {
          // fall through to live Web Crypto export
        }
      }
      return this.exportPrivateKey(kp.privateKey).then((privateKeyJwk) => ({
        privateKeyJwk,
        publicKeySpki: kp.publicKeyBase64
      }))
    })
  },

  importStoredKeyPair(keyData) {
    if (
      !keyData ||
      typeof keyData !== 'object' ||
      !keyData.privateKeyJwk ||
      !keyData.publicKeySpki
    ) {
      return Promise.reject(new Error('Invalid ECDSA signing keypair payload.'))
    }
    const pubSpki = String(keyData.publicKeySpki).trim()
    const privJwk =
      typeof keyData.privateKeyJwk === 'string'
        ? keyData.privateKeyJwk
        : JSON.stringify(keyData.privateKeyJwk)
    let importedPrivate = null
    let importedPublic = null
    return Promise.all([this.importPrivateKey(privJwk), this.importPublicKey(pubSpki)])
      .then(([priv, pub]) => {
        importedPrivate = priv
        importedPublic = pub
        const probe = 'bikefix_keypair_verify_' + Date.now()
        return this.signPayload(importedPrivate, probe).then((sig) =>
          this.verifySignature(pubSpki, sig, probe).then((ok) => {
            if (!ok) {
              throw new Error('ECDSA private key does not match public key.')
            }
          })
        )
      })
      .then(() => {
        if (typeof localStorage !== 'undefined') {
          try {
            const serialized = JSON.stringify({
              privateKeyJwk: privJwk,
              publicKeySpki: pubSpki
            })
            localStorage.setItem(STORAGE_KEYS.EC_KEYPAIR, serialized)
          } catch (e) {
            console.warn('Unable to store imported keypair in localStorage:', e)
          }
        }
        const result = {
          privateKey: importedPrivate,
          publicKey: importedPublic,
          publicKeyBase64: pubSpki
        }
        this._cachedKeyPair = result
        this._inFlightKeyPairPromise = null
        return result
      })
  },

  signPayload(privateKey, payload) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    const dataStr = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const enc = new TextEncoder()
    const buffer = enc.encode(dataStr)

    return subtle
      .sign(
        {
          name: 'ECDSA',
          hash: { name: 'SHA-256' }
        },
        privateKey,
        buffer
      )
      .then((signatureBuffer) => arrayBufferToBase64(signatureBuffer))
  },

  verifySignature(publicKeyBase64, signatureBase64, payload) {
    if (!publicKeyBase64 || !signatureBase64) {
      return Promise.resolve(false)
    }
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.resolve(false)
    const dataStr = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const enc = new TextEncoder()
    const payloadBuffer = enc.encode(dataStr)

    return this.importPublicKey(publicKeyBase64)
      .then((pubKey) => {
        const sigBuffer = base64ToArrayBuffer(signatureBase64)
        return subtle.verify(
          {
            name: 'ECDSA',
            hash: { name: 'SHA-256' }
          },
          pubKey,
          sigBuffer,
          payloadBuffer
        )
      })
      .catch((err) => {
        console.warn('Signature verification failed with error:', err)
        return false
      })
  },

  encryptChatMessage(payloadObj, secretKey) {
    return E2EE.encrypt(payloadObj, secretKey || 'habitual_chat_default_key')
  },

  decryptChatMessage(ciphertext, secretKey) {
    if (!ciphertext || !ciphertext.startsWith('ENC:')) {
      return Promise.reject(new Error('Invalid ciphertext format'))
    }
    return E2EE.decrypt(ciphertext, secretKey || 'habitual_chat_default_key')
  },

  // --- SHOP BOOKING INBOX ASYMMETRIC SEALING (ECDH P-256 + HKDF-SHA256 + AES-256-GCM) ---
  generateBookingKeyPair() {
    const subtle = getSubtleCrypto()
    if (!subtle) {
      return Promise.reject(
        new Error('Web Crypto API (crypto.subtle) is not supported in this environment.')
      )
    }
    return subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  },

  exportBookingPublicKey(publicKey) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    return subtle.exportKey('spki', publicKey).then((buf) => arrayBufferToBase64(buf))
  },

  importBookingPublicKey(spkiBase64) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    try {
      const buffer = base64ToArrayBuffer(String(spkiBase64 || '').trim())
      return subtle.importKey('spki', buffer, { name: 'ECDH', namedCurve: 'P-256' }, true, [])
    } catch (e) {
      return Promise.reject(e)
    }
  },

  exportBookingPrivateKey(privateKey) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    return subtle.exportKey('jwk', privateKey).then((jwk) => JSON.stringify(jwk))
  },

  importBookingPrivateKey(jwkString) {
    const subtle = getSubtleCrypto()
    if (!subtle) return Promise.reject(new Error('Web Crypto API is required'))
    try {
      const jwk = typeof jwkString === 'string' ? JSON.parse(jwkString) : jwkString
      return subtle.importKey('jwk', jwk, { name: 'ECDH', namedCurve: 'P-256' }, true, [
        'deriveBits'
      ])
    } catch (e) {
      return Promise.reject(e)
    }
  },

  getOrCreateBookingKeyPair() {
    if (this._cachedBookingKeyPair) {
      return Promise.resolve(this._cachedBookingKeyPair)
    }
    if (this._inFlightBookingKeyPromise) {
      return this._inFlightBookingKeyPromise
    }

    let stored = null
    if (typeof localStorage !== 'undefined') {
      try {
        const raw = localStorage.getItem('bikefix_booking_ecdh_keypair')
        if (raw) stored = JSON.parse(raw)
      } catch {
        // ignore storage parse error
      }
    }

    const work =
      stored && stored.privateKeyJwk && stored.publicKeySpki
        ? Promise.all([
            this.importBookingPrivateKey(stored.privateKeyJwk),
            this.importBookingPublicKey(stored.publicKeySpki)
          ])
            .then(([privateKey, publicKey]) => {
              const result = {
                privateKey,
                publicKey,
                publicKeyBase64: stored.publicKeySpki,
                privateKeyJwk: stored.privateKeyJwk
              }
              this._cachedBookingKeyPair = result
              return result
            })
            .catch(() => this._createNewBookingKeyPair())
        : this._createNewBookingKeyPair()

    this._inFlightBookingKeyPromise = work.finally(() => {
      this._inFlightBookingKeyPromise = null
    })
    return this._inFlightBookingKeyPromise
  },

  _createNewBookingKeyPair() {
    let generated = null
    let pubSpki = ''
    let privJwk = ''
    return this.generateBookingKeyPair()
      .then((kp) => {
        generated = kp
        return Promise.all([
          this.exportBookingPublicKey(kp.publicKey),
          this.exportBookingPrivateKey(kp.privateKey)
        ])
      })
      .then(([spki, jwk]) => {
        pubSpki = spki
        privJwk = jwk
        if (typeof localStorage !== 'undefined') {
          try {
            localStorage.setItem(
              'bikefix_booking_ecdh_keypair',
              JSON.stringify({ privateKeyJwk: privJwk, publicKeySpki: pubSpki })
            )
          } catch {
            // ignore storage write error
          }
        }
        const result = {
          privateKey: generated.privateKey,
          publicKey: generated.publicKey,
          publicKeyBase64: pubSpki,
          privateKeyJwk: privJwk
        }
        this._cachedBookingKeyPair = result
        return result
      })
  },

  importBookingKeyPair(keyData) {
    if (!keyData || !keyData.privateKeyJwk || !keyData.publicKeySpki) {
      return Promise.reject(new Error('Invalid booking ECDH keypair payload.'))
    }
    const pubSpki = String(keyData.publicKeySpki).trim()
    const privJwk =
      typeof keyData.privateKeyJwk === 'string'
        ? keyData.privateKeyJwk
        : JSON.stringify(keyData.privateKeyJwk)
    return Promise.all([
      this.importBookingPrivateKey(privJwk),
      this.importBookingPublicKey(pubSpki)
    ]).then(([privateKey, publicKey]) => {
      if (typeof localStorage !== 'undefined') {
        try {
          localStorage.setItem(
            'bikefix_booking_ecdh_keypair',
            JSON.stringify({ privateKeyJwk: privJwk, publicKeySpki: pubSpki })
          )
        } catch {
          // ignore
        }
      }
      const result = {
        privateKey,
        publicKey,
        publicKeyBase64: pubSpki,
        privateKeyJwk: privJwk
      }
      this._cachedBookingKeyPair = result
      this._inFlightBookingKeyPromise = null
      return result
    })
  },

  async sealForBookingPublicKey(payloadObj, recipientPublicKeyBase64) {
    const subtle = getSubtleCrypto()
    const cryptoObj = getCryptoObj()
    if (!subtle || !cryptoObj) {
      throw new Error('Web Crypto API is required')
    }
    const cleanRecipient = String(recipientPublicKeyBase64 || '').trim()
    if (!cleanRecipient) {
      throw new Error('Shop booking encryption public key is required')
    }
    const [recipientKey, ephemeral] = await Promise.all([
      this.importBookingPublicKey(cleanRecipient),
      this.generateBookingKeyPair()
    ])
    const [epkSpki, sharedBits] = await Promise.all([
      this.exportBookingPublicKey(ephemeral.publicKey),
      subtle.deriveBits({ name: 'ECDH', public: recipientKey }, ephemeral.privateKey, 256)
    ])
    const iv = cryptoObj.getRandomValues(new Uint8Array(12))
    const enc = new TextEncoder()
    const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey'])
    const aesKey = await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: iv,
        info: enc.encode('bikefix-shop-booking-v1')
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['encrypt']
    )
    const plainBytes = enc.encode(JSON.stringify(payloadObj))
    const encryptedBuf = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, plainBytes)
    const envelopeJson = JSON.stringify({
      v: 1,
      epk: epkSpki,
      iv: arrayBufferToBase64(iv),
      ct: arrayBufferToBase64(encryptedBuf)
    })
    return 'ENC:' + arrayBufferToBase64(enc.encode(envelopeJson))
  },

  async unsealWithBookingPrivateKey(sealedCiphertext, recipientPrivateKey) {
    const subtle = getSubtleCrypto()
    if (!subtle) throw new Error('Web Crypto API is required')
    if (typeof sealedCiphertext !== 'string' || !sealedCiphertext.startsWith('ENC:')) {
      throw new Error('Invalid sealed booking ciphertext format')
    }
    if (!recipientPrivateKey) {
      throw new Error('Shop booking private key is required')
    }
    const dec = new TextDecoder()
    const enc = new TextEncoder()
    let envelope
    try {
      const jsonBytes = new Uint8Array(base64ToArrayBuffer(sealedCiphertext.slice(4)))
      envelope = JSON.parse(dec.decode(jsonBytes))
    } catch {
      throw new Error('Corrupted sealed booking envelope')
    }
    if (!envelope || !envelope.epk || !envelope.iv || !envelope.ct) {
      throw new Error('Incomplete sealed booking envelope')
    }
    const epk = await this.importBookingPublicKey(envelope.epk)
    const sharedBits = await subtle.deriveBits(
      { name: 'ECDH', public: epk },
      recipientPrivateKey,
      256
    )
    const iv = new Uint8Array(base64ToArrayBuffer(envelope.iv))
    const ct = base64ToArrayBuffer(envelope.ct)
    const hkdfKey = await subtle.importKey('raw', sharedBits, 'HKDF', false, ['deriveKey'])
    const aesKey = await subtle.deriveKey(
      {
        name: 'HKDF',
        hash: 'SHA-256',
        salt: iv,
        info: enc.encode('bikefix-shop-booking-v1')
      },
      hkdfKey,
      { name: 'AES-GCM', length: 256 },
      false,
      ['decrypt']
    )
    const plainBuf = await subtle.decrypt({ name: 'AES-GCM', iv }, aesKey, ct)
    return JSON.parse(dec.decode(new Uint8Array(plainBuf)))
  }
}

// --- LEGACY COMPATIBILITY EXPORTS ---
function importKey(keyAsJson, cb) {
  const subtle = getSubtleCrypto()
  const key = JSON.parse(keyAsJson)
  const hard = key.hard ? new RegExp(key.hard, 'g') : ''

  return subtle
    .importKey('jwk', key, { name: 'ECDSA', namedCurve: 'P-256' }, false, key.key_ops)
    .then((importedKey) => cb(importedKey, hard))
    .catch((e) => {
      console.error(e)
    })
}

function str2ab(str) {
  const buf = new ArrayBuffer(str.length * 2)
  const bufView = new Uint16Array(buf)
  for (let i = 0, strLen = str.length; i < strLen; i++) {
    bufView[i] = str.charCodeAt(i)
  }
  return buf
}

export function sign(string, privateKey, cb = console.log) {
  const subtle = getSubtleCrypto()
  const data = str2ab(string)

  return importKey(privateKey, (key, regx) => {
    const algo = { name: 'ECDSA', hash: { name: 'SHA-256' } }
    if (!regx) {
      return subtle
        .sign(algo, key, data)
        .then((signature) => cb(arrayBufferToBase64(signature)))
        .catch((e) => {
          console.error(e)
        })
    } else {
      const doWork = () =>
        subtle.sign(algo, key, data).then((signature) => {
          const sig = arrayBufferToBase64(signature)
          return regx.test(sig) ? cb(sig) : doWork()
        })
      return doWork()
    }
  })
}

function exportKey(key, cb = console.log) {
  const subtle = getSubtleCrypto()
  return subtle
    .exportKey('jwk', key)
    .then((keydata) => {
      const serialized = JSON.stringify(keydata)
      cb(serialized)
      return serialized
    })
    .catch((err) => {
      console.error(err)
    })
}

export function generate(privateKeyCB, publicKeyCB) {
  const subtle = getSubtleCrypto()
  const keys = {}
  return subtle
    .generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    .then((key) =>
      exportKey(key.privateKey, privateKeyCB)
        .then((privateKey) => {
          keys.privateKey = privateKey
          return exportKey(key.publicKey, publicKeyCB).then((publicKey) => {
            keys.publicKey = publicKey
          })
        })
        .then(() => keys)
    )
    .catch((e) => {
      console.error(e)
    })
}

export function verify(string, signature, publicKey, cb = console.log) {
  const subtle = getSubtleCrypto()
  const data = str2ab(string)
  return importKey(publicKey, (key) => {
    return subtle
      .verify(
        { name: 'ECDSA', hash: { name: 'SHA-256' } },
        key,
        new Uint8Array(base64ToArrayBuffer(signature)),
        data
      )
      .then((isValid) => cb(isValid))
      .catch((e) => {
        console.error(e)
      })
  })
}

export async function sha256(str) {
  const subtle = getSubtleCrypto()
  const buffer = new TextEncoder().encode(str)
  const hash = await subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

async function getKeys(cb = console.log) {
  if (!localStorage.prvKey) {
    await generate(
      (p) => {
        localStorage.prvKey = p
      },
      (p) => {
        localStorage.pubKey = p
      }
    )
    cb(localStorage.prvKey, localStorage.pubKey)
  }
  const { prvKey, pubKey } = localStorage
  return { prvKey, pubKey }
}

export async function getSig(signThis, cb) {
  if (typeof localStorage === 'undefined') {
    console.log('no localStorage')
    return
  }
  const keys = await getKeys()
  const payload = typeof signThis === 'string' ? signThis : JSON.stringify(signThis)
  return sign(payload, keys.prvKey, cb)
}
