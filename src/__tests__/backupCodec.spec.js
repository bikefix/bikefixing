// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import { E2EE, CryptoKeys } from '../crypto.js'
import {
  crc32Hex,
  encodeInterleavedRS,
  decodeInterleavedRS,
  RS_MAX_ERRORS_PER_BLOCK
} from '../core/reedSolomon.js'
import {
  JSONL_BACKUP_FORMAT,
  serializeBackupToJsonl,
  parseBackupFile
} from '../core/backupCodec.js'

function makeSamplePayload(ownerKp = null) {
  return {
    version: 3,
    updatedAt: 1795900000000,
    role: 'shop',
    profile: {
      shopId: 'shop_camden_cycles',
      shopName: 'Camden Cycles',
      ownerName: 'Marcus',
      openingHours: 'Mon-Sat 09:00-18:00',
      phone: '+44 20 7946 0001'
    },
    selectedShopId: 'shop_camden_cycles',
    dayBoundaryMode: '4am',
    allPreferences: { sortOrder: 'manual', showCount: true },
    syncSettings: {
      syncCode: 'CAMDEN-99',
      enabledTargets: ['firestore'],
      shareMode: true
    },
    bikes: Array.from({ length: 6 }, (_, i) => ({
      id: `bike_${i + 1}`,
      make: i % 2 === 0 ? 'Brompton' : 'Specialized',
      model: `Model ${i + 1}`,
      notes: `Custom bike notes ${i + 1}`
    })),
    customers: [
      { id: 'cust_1', name: 'Clara Rider', phone: '+44 7700 900123' },
      { id: 'cust_2', name: 'Devon Cyclist', phone: '+44 7700 900456' }
    ],
    parts: [
      { id: 'part_1', title: 'Puncture Repair', itemPrice: 6, labourPrice: 12 },
      { id: 'part_2', title: 'Hydraulic Bleed', itemPrice: 10, labourPrice: 30 }
    ],
    privateParts: {
      part_1: { partId: 'part_1', cost: 2.5, supplierId: 'SUP-MADISON', internalNotes: 'Bin A1' }
    },
    shopPages: [
      { id: 'sp_1', url: '/', title: 'Welcome', content: 'Fast bike repairs!', published: true }
    ],
    jobs: Array.from({ length: 12 }, (_, i) => ({
      id: `job_${i + 1}`,
      name: `Repair Job #${i + 1}`,
      status: i % 3 === 0 ? 'Ready' : 'ToDo',
      description: `Detailed workshop note for job ${i + 1}`
    })),
    deletedJobIds: ['job_old_1', 'job_old_2'],
    deletedBikeIds: ['bike_old_1'],
    ...(ownerKp ? { shopOwnerKeypair: ownerKp } : {})
  }
}

describe('Reed-Solomon RS(255, 223) error correction', () => {
  it('computes deterministic IEEE CRC-32 hex', () => {
    expect(crc32Hex('123456789')).toBe('cbf43926')
  })

  it('repairs up to 16 corrupted bytes in a single block (short & full length)', () => {
    for (const len of [1, 17, 100, 223]) {
      const original = new Uint8Array(len)
      for (let i = 0; i < len; i++) original[i] = (i * 37 + 13) & 0xff
      const { interleave, parity } = encodeInterleavedRS(original)
      expect(interleave).toBe(1)

      const corrupt = new Uint8Array(original)
      const count = Math.min(RS_MAX_ERRORS_PER_BLOCK, len)
      for (let e = 0; e < count; e++) {
        const pos = Math.floor((e * len) / count)
        corrupt[pos] ^= 0x5a
      }

      const res = decodeInterleavedRS(corrupt, parity, interleave)
      expect(res.ok).toBe(true)
      expect(res.uncorrectableBlocks).toBe(0)
      expect(res.repairedBytes).toBe(count)
      expect(res.data).toEqual(original)
    }
  })

  it('repairs contiguous burst corruptions across interleaved blocks', () => {
    // 1000 bytes -> 5 interleaved stripes -> up to 80 contiguous corrupted bytes repaired!
    const original = new Uint8Array(1000)
    for (let i = 0; i < original.length; i++) original[i] = (i * 73 + 19) & 0xff
    const { interleave, parity } = encodeInterleavedRS(original)
    expect(interleave).toBe(5)

    const corrupt = new Uint8Array(original)
    for (let i = 300; i < 365; i++) {
      corrupt[i] ^= 0xff
    }

    const res = decodeInterleavedRS(corrupt, parity, interleave)
    expect(res.ok).toBe(true)
    expect(res.repairedBytes).toBe(65)
    expect(res.data).toEqual(original)
  })

  it('reports uncorrectable when errors exceed 16 bytes per stripe', () => {
    const original = new Uint8Array(200)
    for (let i = 0; i < original.length; i++) original[i] = i & 0xff
    const { interleave, parity } = encodeInterleavedRS(original)
    const corrupt = new Uint8Array(original)
    for (let i = 0; i < 18; i++) corrupt[i * 5] ^= 0xaa

    const res = decodeInterleavedRS(corrupt, parity, interleave)
    expect(res.ok).toBe(false)
    expect(res.uncorrectableBlocks).toBe(1)
  })
})

describe('Resilient JSONL backup codec (`bikefix-jsonl-v1`)', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('round-trips plaintext JSONL with RS trailer and NEVER includes shopOwnerKeypair', async () => {
    const kp = await CryptoKeys.getOrCreateUserKeyPair()
    const exportedKp = await CryptoKeys.exportStoredKeyPair()
    expect(exportedKp.publicKeySpki).toBe(kp.publicKeyBase64)

    const payload = makeSamplePayload(exportedKp)
    const text = await serializeBackupToJsonl(payload, { includeRS: true })
    const lines = text.trim().split('\n')
    expect(lines.length).toBeGreaterThan(20)
    expect(JSON.parse(lines[0]).fmt).toBe(JSONL_BACKUP_FORMAT)
    expect(JSON.parse(lines[lines.length - 1]).t).toBe('rs')
    expect(text).not.toContain('shopOwnerKeypair')
    expect(text).not.toContain('privateKeyJwk')

    const { payload: restored, stats } = await parseBackupFile(text)
    expect(stats.format).toBe(JSONL_BACKUP_FORMAT)
    expect(stats.encrypted).toBe(false)
    expect(stats.rsPresent).toBe(true)
    expect(stats.rsRepairedBytes).toBe(0)
    expect(stats.skippedLines).toBe(0)
    expect(stats.truncated).toBe(false)
    expect(restored.profile.shopName).toBe('Camden Cycles')
    expect(restored.bikes.length).toBe(6)
    expect(restored.jobs.length).toBe(12)
    expect(restored.privateParts.part_1.supplierId).toBe('SUP-MADISON')
    expect(restored.deletedJobIds).toEqual(['job_old_1', 'job_old_2'])
    expect(restored.shopOwnerKeypair).toBeUndefined()
  })

  it('round-trips encrypted JSONL with zero metadata leakage and includes shopOwnerKeypair', async () => {
    const kp = await CryptoKeys.getOrCreateUserKeyPair()
    const exportedKp = await CryptoKeys.exportStoredKeyPair()
    const payload = makeSamplePayload(exportedKp)
    const pass = 'VaultBackupSecret2026!'

    const text = await serializeBackupToJsonl(payload, { passphrase: pass, includeRS: true })
    for (const secret of [
      'Camden Cycles',
      'Brompton',
      'Clara Rider',
      'SUP-MADISON',
      'Repair Job #1',
      'shopOwnerKeypair',
      'privateKeyJwk',
      '"job"',
      '"bike"'
    ]) {
      expect(text).not.toContain(secret)
    }

    const { payload: restored, stats } = await parseBackupFile(text, pass)
    expect(stats.format).toBe(JSONL_BACKUP_FORMAT)
    expect(stats.encrypted).toBe(true)
    expect(stats.rsPresent).toBe(true)
    expect(stats.skippedLines).toBe(0)
    expect(stats.truncated).toBe(false)
    expect(restored.profile.shopName).toBe('Camden Cycles')
    expect(restored.jobs.length).toBe(12)
    expect(restored.shopOwnerKeypair.publicKeySpki).toBe(kp.publicKeyBase64)
    expect(restored.shopOwnerKeypair.privateKeyJwk).toBe(exportedKp.privateKeyJwk)

    // Missing passphrase -> MISSING_PASSPHRASE
    await expect(parseBackupFile(text, '')).rejects.toMatchObject({ code: 'MISSING_PASSPHRASE' })
    // Wrong passphrase -> WRONG_PASSPHRASE
    await expect(parseBackupFile(text, 'WrongPass!')).rejects.toMatchObject({
      code: 'WRONG_PASSPHRASE'
    })
  })

  it('repairs corrupted bytes in plaintext JSONL (even silent digit flips caught by CRC-32) via RS trailer', async () => {
    const payload = makeSamplePayload()
    const text = await serializeBackupToJsonl(payload, { includeRS: true })
    const bytes = new TextEncoder().encode(text)

    // Flip a digit inside a valid-looking JSON number AND corrupt another line's text
    const priceIdx = text.indexOf('"labourPrice":30')
    expect(priceIdx).toBeGreaterThan(0)
    bytes[priceIdx + '"labourPrice":'.length] = '9'.charCodeAt(0)

    const jobIdx = text.indexOf('Repair Job #4')
    expect(jobIdx).toBeGreaterThan(0)
    for (let i = 0; i < 6; i++) bytes[jobIdx + i] ^= 0x05

    const corruptedText = new TextDecoder().decode(bytes)
    const { payload: restored, stats } = await parseBackupFile(corruptedText)
    expect(stats.rsRepairedBytes).toBeGreaterThanOrEqual(7)
    expect(stats.skippedLines).toBe(0)
    expect(restored.parts.find((p) => p.id === 'part_2').labourPrice).toBe(30)
    expect(restored.jobs.find((j) => j.id === 'job_4').name).toBe('Repair Job #4')
  })

  it('repairs a burst corruption inside an encrypted JSONL backup using RS + AES-GCM verification', async () => {
    const exportedKp = await CryptoKeys.exportStoredKeyPair()
    const payload = makeSamplePayload(exportedKp)
    const pass = 'BurstRepairPass2026!'
    const text = await serializeBackupToJsonl(payload, { passphrase: pass, includeRS: true })

    // Corrupt a contiguous ASCII burst inside an ENC:... line (preserving valid UTF-8 byte length)
    const encIdx = text.indexOf('\nENC:')
    expect(encIdx).toBeGreaterThan(0)
    const targetStart = encIdx + 20
    const chars = text.split('')
    for (let i = 0; i < 24; i++) {
      chars[targetStart + i] = chars[targetStart + i] === 'A' ? 'B' : 'A'
    }
    const corruptedText = chars.join('')

    const { payload: restored, stats } = await parseBackupFile(corruptedText, pass)
    expect(stats.rsRepairedBytes).toBeGreaterThan(0)
    expect(stats.skippedLines).toBe(0)
    expect(restored.jobs.length).toBe(12)
    expect(restored.shopOwnerKeypair.publicKeySpki).toBe(exportedKp.publicKeySpki)
  })

  it('partially recovers intact records when a download is truncated halfway (plaintext & encrypted)', async () => {
    const payload = makeSamplePayload()
    const pass = 'TruncatedPass2026!'

    // Plaintext truncation mid-line
    const plainText = await serializeBackupToJsonl(payload, { includeRS: true })
    const plainCut = plainText.slice(0, Math.floor(plainText.length * 0.55))
    const plainRes = await parseBackupFile(plainCut)
    expect(plainRes.stats.truncated).toBe(true)
    expect(plainRes.stats.skippedLines).toBe(1)
    expect(plainRes.payload.profile.shopName).toBe('Camden Cycles')
    expect(plainRes.payload.bikes.length).toBe(6)
    expect(plainRes.stats.recoveredCount).toBeGreaterThan(5)

    // Encrypted truncation mid-line
    const encText = await serializeBackupToJsonl(payload, { passphrase: pass, includeRS: true })
    const encCut = encText.slice(0, Math.floor(encText.length * 0.55))
    const encRes = await parseBackupFile(encCut, pass)
    expect(encRes.stats.truncated).toBe(true)
    expect(encRes.stats.skippedLines).toBe(1)
    expect(encRes.payload.profile.shopName).toBe('Camden Cycles')
    expect(encRes.payload.bikes.length).toBeGreaterThan(0)
    expect(encRes.stats.recoveredCount).toBeGreaterThan(5)
  })

  it('salvages surviving lines when corruption exceeds the RS budget', async () => {
    const payload = makeSamplePayload()
    const text = await serializeBackupToJsonl(payload, { includeRS: true })
    const lines = text.split('\n')
    // Destroy one entire job line by overwriting with garbage (changing byte length so RS cannot run)
    const jobLineIdx = lines.findIndex((l) => l.includes('"t":"job"'))
    expect(jobLineIdx).toBeGreaterThan(0)
    lines[jobLineIdx] = '{"t":"job","d":"CORRUPTED_BEYOND_REPAIR'
    const mangled = lines.join('\n')

    const { payload: restored, stats } = await parseBackupFile(mangled)
    expect(stats.skippedLines).toBeGreaterThanOrEqual(1)
    expect(restored.profile.shopName).toBe('Camden Cycles')
    expect(restored.bikes.length).toBe(6)
    expect(restored.jobs.length).toBeGreaterThan(0)
    expect(restored.jobs.length).toBeLessThan(12)
  })

  it('remains backwards compatible with legacy .json and single-blob ENC:... backups', async () => {
    const payload = makeSamplePayload()

    const legacyJson = JSON.stringify(payload, null, 2)
    const jsonRes = await parseBackupFile(legacyJson)
    expect(jsonRes.stats.format).toBe('legacy-json')
    expect(jsonRes.payload.profile.shopName).toBe('Camden Cycles')
    expect(jsonRes.payload.jobs.length).toBe(12)

    const legacyEnc = await E2EE.encrypt(payload, 'legacy-pass-123')
    const encRes = await parseBackupFile(legacyEnc, 'legacy-pass-123')
    expect(encRes.stats.format).toBe('legacy-enc')
    expect(encRes.payload.profile.shopName).toBe('Camden Cycles')
    expect(encRes.payload.jobs.length).toBe(12)
  })
})
