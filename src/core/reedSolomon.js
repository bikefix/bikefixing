/**
 * Pure-JS GF(2^8) Reed-Solomon RS(255, 223) error correction with interleaving + CRC-32.
 *
 * Uses the standard primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11d).
 * Each codeword carries up to 223 data bytes and 32 parity bytes (~14.3% overhead)
 * and can repair up to 16 corrupted bytes per interleaved stripe.
 *
 * Interleaving stripes bytes across N = ceil(data.length / 223) codewords so that
 * a single contiguous burst corruption of up to 16 * N bytes can be fully repaired.
 */

export const RS_DATA_BYTES = 223
export const RS_PARITY_BYTES = 32
export const RS_MAX_ERRORS_PER_BLOCK = RS_PARITY_BYTES / 2 // 16

const GF_EXP = new Uint8Array(512)
const GF_LOG = new Uint8Array(256)

;(function initGaloisField() {
  let x = 1
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x
    GF_LOG[x] = i
    x <<= 1
    if (x & 0x100) x ^= 0x11d
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255]
  }
})()

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0
  return GF_EXP[GF_LOG[a] + GF_LOG[b]]
}

function gfDiv(a, b) {
  if (b === 0) throw new Error('GF division by zero')
  if (a === 0) return 0
  return GF_EXP[(GF_LOG[a] + 255 - GF_LOG[b]) % 255]
}

function gfPow(a, power) {
  if (power === 0) return 1
  if (a === 0) return 0
  return GF_EXP[(GF_LOG[a] * power) % 255]
}

function gfInv(a) {
  if (a === 0) throw new Error('GF inverse of zero')
  return GF_EXP[255 - GF_LOG[a]]
}

/** Multiply two polynomials represented highest-degree-first. */
function polyMul(p, q) {
  const r = new Uint8Array(p.length + q.length - 1)
  for (let j = 0; j < q.length; j++) {
    for (let i = 0; i < p.length; i++) {
      r[i + j] ^= gfMul(p[i], q[j])
    }
  }
  return r
}

/** Add two polynomials represented highest-degree-first. */
function polyAdd(p, q) {
  const len = Math.max(p.length, q.length)
  const r = new Uint8Array(len)
  for (let i = 0; i < p.length; i++) r[i + len - p.length] = p[i]
  for (let i = 0; i < q.length; i++) r[i + len - q.length] ^= q[i]
  return r
}

/** Scale a polynomial by a GF scalar. */
function polyScale(p, x) {
  const r = new Uint8Array(p.length)
  for (let i = 0; i < p.length; i++) r[i] = gfMul(p[i], x)
  return r
}

/** Evaluate a highest-degree-first polynomial at x using Horner's method. */
function polyEval(p, x) {
  let y = p[0]
  for (let i = 1; i < p.length; i++) {
    y = gfMul(y, x) ^ p[i]
  }
  return y
}

function generatorPoly(nsym) {
  let g = new Uint8Array([1])
  for (let i = 0; i < nsym; i++) {
    g = polyMul(g, new Uint8Array([1, gfPow(2, i)]))
  }
  return g
}

const GEN_POLY_32 = generatorPoly(RS_PARITY_BYTES)

/** Compute RS parity bytes for a single codeword payload of length <= RS_DATA_BYTES. */
function rsEncodeBlock(msg) {
  const buf = new Uint8Array(msg.length + RS_PARITY_BYTES)
  buf.set(msg, 0)
  for (let i = 0; i < msg.length; i++) {
    const coef = buf[i]
    if (coef !== 0) {
      for (let j = 1; j < GEN_POLY_32.length; j++) {
        buf[i + j] ^= gfMul(GEN_POLY_32[j], coef)
      }
    }
  }
  return buf.slice(msg.length)
}

/** Compute syndromes S_0 .. S_{nsym-1} for received codeword (highest-degree-first). */
function rsCalcSyndromes(msg) {
  const synd = new Uint8Array(RS_PARITY_BYTES)
  for (let i = 0; i < RS_PARITY_BYTES; i++) {
    synd[i] = polyEval(msg, gfPow(2, i))
  }
  return synd
}

function hasNonZeroSyndrome(synd) {
  for (let i = 0; i < synd.length; i++) {
    if (synd[i] !== 0) return true
  }
  return false
}

/** Find error locator polynomial sigma(x) via Berlekamp-Massey (highest-degree-first). */
function rsFindErrorLocator(synd) {
  let errLoc = new Uint8Array([1])
  let oldLoc = new Uint8Array([1])
  const nsym = synd.length

  for (let i = 0; i < nsym; i++) {
    let delta = synd[i]
    for (let j = 1; j < errLoc.length; j++) {
      delta ^= gfMul(errLoc[errLoc.length - 1 - j], synd[i - j])
    }

    const oldLocShifted = new Uint8Array(oldLoc.length + 1)
    oldLocShifted.set(oldLoc, 0)
    oldLoc = oldLocShifted

    if (delta !== 0) {
      if (oldLoc.length > errLoc.length) {
        const newLoc = polyScale(oldLoc, delta)
        oldLoc = polyScale(errLoc, gfInv(delta))
        errLoc = newLoc
      }
      errLoc = polyAdd(errLoc, polyScale(oldLoc, delta))
    }
  }

  let leadingZeros = 0
  while (leadingZeros < errLoc.length && errLoc[leadingZeros] === 0) {
    leadingZeros++
  }
  if (leadingZeros > 0) errLoc = errLoc.slice(leadingZeros)

  const errs = errLoc.length - 1
  if (errs * 2 > nsym) return null
  return errLoc
}

/** Find error positions (0-indexed from start of msg) via Chien search. */
function rsFindErrors(errLoc, msgLen) {
  const errs = errLoc.length - 1
  const errPos = []
  for (let p = 0; p < msgLen; p++) {
    const XiInv = gfInv(gfPow(2, msgLen - 1 - p))
    if (polyEval(errLoc, XiInv) === 0) {
      errPos.push(p)
    }
  }
  if (errPos.length !== errs) return null
  return errPos
}

/** Repair errors in a single codeword using Forney's algorithm. */
function rsCorrectBlock(codeword) {
  const synd = rsCalcSyndromes(codeword)
  if (!hasNonZeroSyndrome(synd)) {
    return { ok: true, repaired: 0, codeword }
  }

  const errLoc = rsFindErrorLocator(synd)
  if (!errLoc) {
    return { ok: false, repaired: 0, codeword }
  }

  const errPos = rsFindErrors(errLoc, codeword.length)
  if (!errPos) {
    return { ok: false, repaired: 0, codeword }
  }

  // Convert syndromes to reversed order for error evaluator poly Omega(x) = S(x)*Lambda(x) mod x^nsym
  const syndRev = new Uint8Array(RS_PARITY_BYTES)
  for (let i = 0; i < RS_PARITY_BYTES; i++) {
    syndRev[i] = synd[RS_PARITY_BYTES - 1 - i]
  }
  const prod = polyMul(syndRev, errLoc)
  const errEval = prod.slice(Math.max(0, prod.length - RS_PARITY_BYTES))

  // Compute X_k = 2^(msgLen - 1 - pos)
  const coefPos = errPos.map((p) => codeword.length - 1 - p)
  const X = coefPos.map((c) => gfPow(2, c))

  const fixed = new Uint8Array(codeword)
  let repairedCount = 0

  for (let i = 0; i < X.length; i++) {
    const Xi = X[i]
    const XiInv = gfInv(Xi)

    // Formal derivative denominator: prod_{j != i} (1 - X_j * X_i^-1)
    let errLocPrime = 1
    for (let j = 0; j < X.length; j++) {
      if (j !== i) {
        errLocPrime = gfMul(errLocPrime, 1 ^ gfMul(XiInv, X[j]))
      }
    }
    if (errLocPrime === 0) {
      return { ok: false, repaired: 0, codeword }
    }

    const y = polyEval(errEval, XiInv)
    const magnitude = gfDiv(y, errLocPrime)
    if (magnitude !== 0) {
      fixed[errPos[i]] ^= magnitude
      repairedCount++
    }
  }

  // Verify repaired codeword satisfies all syndromes
  if (hasNonZeroSyndrome(rsCalcSyndromes(fixed))) {
    return { ok: false, repaired: 0, codeword }
  }

  return { ok: true, repaired: repairedCount, codeword: fixed }
}

/**
 * Interleaved RS(255, 223) encode over an arbitrary byte array.
 * Returns `{ interleave, parity }` where `parity.length === interleave * 32`.
 */
export function encodeInterleavedRS(data) {
  const bytes = data instanceof Uint8Array ? data : new Uint8Array(data)
  if (bytes.length === 0) {
    return { interleave: 0, parity: new Uint8Array(0) }
  }
  const interleave = Math.ceil(bytes.length / RS_DATA_BYTES)
  const parity = new Uint8Array(interleave * RS_PARITY_BYTES)

  for (let b = 0; b < interleave; b++) {
    const stripeLen = Math.min(
      RS_DATA_BYTES,
      Math.max(0, Math.ceil((bytes.length - b) / interleave))
    )
    const stripe = new Uint8Array(stripeLen)
    for (let i = 0; i < stripeLen; i++) {
      stripe[i] = bytes[b + i * interleave]
    }
    const blockParity = rsEncodeBlock(stripe)
    parity.set(blockParity, b * RS_PARITY_BYTES)
  }

  return { interleave, parity }
}

/**
 * Interleaved RS(255, 223) decode & repair over `data` and its `parity` bytes.
 * Returns `{ ok, data, repairedBytes, uncorrectableBlocks }`.
 * Even when some blocks exceed the 16-byte error budget, repaired stripes are
 * still written back so surviving lines remain intact.
 */
export function decodeInterleavedRS(data, parity, expectedInterleave = 0) {
  const bytes = data instanceof Uint8Array ? new Uint8Array(data) : new Uint8Array(data)
  const par = parity instanceof Uint8Array ? parity : new Uint8Array(parity)

  if (bytes.length === 0) {
    return { ok: true, data: bytes, repairedBytes: 0, uncorrectableBlocks: 0 }
  }

  const interleave = expectedInterleave || Math.ceil(bytes.length / RS_DATA_BYTES)
  if (
    interleave !== Math.ceil(bytes.length / RS_DATA_BYTES) ||
    par.length !== interleave * RS_PARITY_BYTES
  ) {
    return {
      ok: false,
      data: bytes,
      repairedBytes: 0,
      uncorrectableBlocks: interleave || 1
    }
  }

  let repairedBytes = 0
  let uncorrectableBlocks = 0

  for (let b = 0; b < interleave; b++) {
    const stripeLen = Math.min(
      RS_DATA_BYTES,
      Math.max(0, Math.ceil((bytes.length - b) / interleave))
    )
    const codeword = new Uint8Array(stripeLen + RS_PARITY_BYTES)
    for (let i = 0; i < stripeLen; i++) {
      codeword[i] = bytes[b + i * interleave]
    }
    codeword.set(par.subarray(b * RS_PARITY_BYTES, (b + 1) * RS_PARITY_BYTES), stripeLen)

    const res = rsCorrectBlock(codeword)
    if (!res.ok) {
      uncorrectableBlocks++
      continue
    }
    if (res.repaired > 0) {
      for (let i = 0; i < stripeLen; i++) {
        const origIdx = b + i * interleave
        if (bytes[origIdx] !== res.codeword[i]) {
          bytes[origIdx] = res.codeword[i]
          repairedBytes++
        }
      }
    }
  }

  return {
    ok: uncorrectableBlocks === 0,
    data: bytes,
    repairedBytes,
    uncorrectableBlocks
  }
}

// --- IEEE 802.3 CRC-32 ---
const CRC32_TABLE = new Uint32Array(256)
;(function initCrc32Table() {
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    }
    CRC32_TABLE[i] = c >>> 0
  }
})()

export function crc32(input) {
  const bytes =
    typeof input === 'string'
      ? new TextEncoder().encode(input)
      : input instanceof Uint8Array
        ? input
        : new Uint8Array(input)
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export function crc32Hex(input) {
  return crc32(input).toString(16).padStart(8, '0')
}
