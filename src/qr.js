// Offline ISO/IEC 18004 QR Code Generator (Versions 1–40, EC Levels L/M/Q/H)
// Implements full Reed-Solomon multi-block interleaving, alignment patterns,
// BCH(15,5) format info, BCH(18,6) version info, dark module, and optimal 8-mask
// penalty evaluation, rendering crisp integer-grid SVG paths with a 4-module quiet zone.

const ECC_LEVELS = {
  L: { index: 0, formatBits: 1 },
  M: { index: 1, formatBits: 0 },
  Q: { index: 2, formatBits: 3 },
  H: { index: 3, formatBits: 2 }
}

// ISO/IEC 18004 Table 9: ECC codewords per block [ecLevelIndex][version]
const ECC_CODEWORDS_PER_BLOCK = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30]
]

// ISO/IEC 18004 Table 9: Number of RS error correction blocks [ecLevelIndex][version]
const NUM_ERROR_CORRECTION_BLOCKS = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81]
]

function getBit(val, bitIdx) {
  return ((val >>> bitIdx) & 1) !== 0
}

function utf8Encode(str) {
  if (typeof TextEncoder !== 'undefined') {
    return Array.from(new TextEncoder().encode(String(str)))
  }
  const out = []
  const s = String(str)
  for (let i = 0; i < s.length; i++) {
    let cp = s.charCodeAt(i)
    if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < s.length) {
      const next = s.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = 0x10000 + ((cp - 0xd800) << 10) + (next - 0xdc00)
        i++
      }
    }
    if (cp < 0x80) {
      out.push(cp)
    } else if (cp < 0x800) {
      out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f))
    } else if (cp < 0x10000) {
      out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f))
    } else {
      out.push(
        0xf0 | (cp >> 18),
        0x80 | ((cp >> 12) & 0x3f),
        0x80 | ((cp >> 6) & 0x3f),
        0x80 | (cp & 0x3f)
      )
    }
  }
  return out
}

function getNumRawDataModules(ver) {
  let result = (16 * ver + 128) * ver + 64
  if (ver >= 2) {
    const numAlign = Math.floor(ver / 7) + 2
    result -= (25 * numAlign - 10) * numAlign - 55
    if (ver >= 7) result -= 36
  }
  return result
}

function getNumDataCodewords(ver, eclIdx) {
  return (
    Math.floor(getNumRawDataModules(ver) / 8) -
    ECC_CODEWORDS_PER_BLOCK[eclIdx][ver] * NUM_ERROR_CORRECTION_BLOCKS[eclIdx][ver]
  )
}

function getAlignmentPatternPositions(ver) {
  if (ver === 1) return []
  const numAlign = Math.floor(ver / 7) + 2
  const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (numAlign * 2 - 2)) * 2
  const result = [6]
  for (let pos = ver * 4 + 10; result.length < numAlign; pos -= step) {
    result.splice(1, 0, pos)
  }
  return result
}

function reedSolomonMultiply(x, y) {
  let z = 0
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d)
    z ^= ((y >>> i) & 1) * x
  }
  return z
}

function reedSolomonComputeDivisor(degree) {
  const result = new Uint8Array(degree)
  result[degree - 1] = 1
  let root = 1
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < result.length; j++) {
      result[j] = reedSolomonMultiply(result[j], root)
      if (j + 1 < result.length) {
        result[j] ^= result[j + 1]
      }
    }
    root = reedSolomonMultiply(root, 0x02)
  }
  return result
}

function reedSolomonComputeRemainder(data, divisor) {
  const result = new Uint8Array(divisor.length)
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ result[0]
    for (let j = 0; j < result.length - 1; j++) {
      result[j] = result[j + 1]
    }
    result[result.length - 1] = 0
    for (let j = 0; j < divisor.length; j++) {
      result[j] ^= reedSolomonMultiply(divisor[j], factor)
    }
  }
  return result
}

function addEccAndInterleave(dataBytes, ver, eclIdx) {
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[eclIdx][ver]
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[eclIdx][ver]
  const rawCodewords = Math.floor(getNumRawDataModules(ver) / 8)
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks)
  const shortBlockLen = Math.floor(rawCodewords / numBlocks)

  const blocks = []
  const rsDiv = reedSolomonComputeDivisor(blockEccLen)
  let offset = 0
  for (let i = 0; i < numBlocks; i++) {
    const dataLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1)
    const dat = dataBytes.slice(offset, offset + dataLen)
    offset += dataLen
    const ecc = reedSolomonComputeRemainder(dat, rsDiv)
    blocks.push({ dat, ecc })
  }

  const result = new Uint8Array(rawCodewords)
  let outIdx = 0
  const maxDataLen = shortBlockLen - blockEccLen + 1
  for (let i = 0; i < maxDataLen; i++) {
    for (let j = 0; j < blocks.length; j++) {
      if (i < blocks[j].dat.length) {
        result[outIdx++] = blocks[j].dat[i]
      }
    }
  }
  for (let i = 0; i < blockEccLen; i++) {
    for (let j = 0; j < blocks.length; j++) {
      result[outIdx++] = blocks[j].ecc[i]
    }
  }
  return result
}

function chooseVersion(byteLen, eclIdx) {
  for (let ver = 1; ver <= 40; ver++) {
    const ccBits = ver <= 9 ? 8 : 16
    const dataBitsNeeded = 4 + ccBits + byteLen * 8
    const dataCapacityBits = getNumDataCodewords(ver, eclIdx) * 8
    if (dataBitsNeeded <= dataCapacityBits) {
      return ver
    }
  }
  throw new Error(`QR payload too large (${byteLen} bytes)`)
}

function encodeByteDataCodewords(bytes, ver, eclIdx) {
  const dataCapacityBytes = getNumDataCodewords(ver, eclIdx)
  const dataCapacityBits = dataCapacityBytes * 8
  const bits = []
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >>> i) & 1)
    }
  }

  // Byte mode indicator (0100) + character count indicator + UTF-8 payload
  pushBits(0b0100, 4)
  pushBits(bytes.length, ver <= 9 ? 8 : 16)
  for (let i = 0; i < bytes.length; i++) {
    pushBits(bytes[i], 8)
  }

  // Terminator (up to 4 zero bits) + pad to byte boundary
  const terminatorLen = Math.min(4, dataCapacityBits - bits.length)
  for (let i = 0; i < terminatorLen; i++) bits.push(0)
  while (bits.length % 8 !== 0) bits.push(0)

  // Alternating pad bytes 0xEC, 0x11
  let padByte = 0xec
  while (bits.length < dataCapacityBits) {
    pushBits(padByte, 8)
    padByte = padByte === 0xec ? 0x11 : 0xec
  }

  const out = new Uint8Array(dataCapacityBytes)
  for (let i = 0; i < dataCapacityBytes; i++) {
    let b = 0
    for (let j = 0; j < 8; j++) {
      b = (b << 1) | bits[i * 8 + j]
    }
    out[i] = b
  }
  return out
}

function computePenaltyScore(modules, size) {
  let score = 0

  // N1 + N3: adjacent runs & finder-like patterns in rows and columns
  const checkLine = (getCell) => {
    let runColor = getCell(0)
    let runLen = 1
    const runHistory = [0, 0, 0, 0, 0, 0, 0]
    const pushRun = (len) => {
      runHistory.pop()
      runHistory.unshift(len)
    }
    const hasFinderRatio = () => {
      const n = runHistory[1]
      if (n <= 0) return false
      if (
        runHistory[2] !== n ||
        runHistory[3] !== n * 3 ||
        runHistory[4] !== n ||
        runHistory[5] !== n
      ) {
        return false
      }
      return runHistory[0] >= n * 4 || runHistory[6] >= n * 4
    }

    for (let i = 1; i < size; i++) {
      const c = getCell(i)
      if (c === runColor) {
        runLen++
        if (runLen === 5) score += 3
        else if (runLen > 5) score += 1
      } else {
        pushRun(runLen)
        if (!runColor && hasFinderRatio()) score += 40
        runColor = c
        runLen = 1
      }
    }
    pushRun(runLen)
    if (!runColor && hasFinderRatio()) score += 40
  }

  for (let r = 0; r < size; r++) {
    checkLine((c) => modules[r][c])
  }
  for (let c = 0; c < size; c++) {
    checkLine((r) => modules[r][c])
  }

  // N2: 2x2 blocks of the same color
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r][c]
      if (
        color === modules[r][c + 1] &&
        color === modules[r + 1][c] &&
        color === modules[r + 1][c + 1]
      ) {
        score += 3
      }
    }
  }

  // N4: dark/light module balance
  let dark = 0
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (modules[r][c]) dark++
    }
  }
  const total = size * size
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1
  if (k > 0) score += k * 10

  return score
}

/**
 * Encode UTF-8 text into a full ISO/IEC 18004 QR code module matrix.
 * Returns { version, size, ecLevel, mask, modules } where modules[row][col] is 0 or 1.
 */
export function encodeQRMatrix(text, options = {}) {
  const bytes = utf8Encode(text)
  const requestedEc = String(options.ecLevel || '').toUpperCase()
  // Default to EC Level M for compact URLs (15% damage recovery) and EC Level L for very long
  // URLs (>120 bytes) so modules stay physically larger and easier for phone cameras to focus on.
  const ecKey = ECC_LEVELS[requestedEc] ? requestedEc : bytes.length > 120 ? 'L' : 'M'
  const ecl = ECC_LEVELS[ecKey]
  const ver = chooseVersion(bytes.length, ecl.index)
  const size = ver * 4 + 17

  const dataCodewords = encodeByteDataCodewords(bytes, ver, ecl.index)
  const allCodewords = addEccAndInterleave(dataCodewords, ver, ecl.index)

  const modules = Array.from({ length: size }, () => new Uint8Array(size))
  const isFunction = Array.from({ length: size }, () => new Uint8Array(size))

  const setFunctionModule = (col, row, isDark) => {
    modules[row][col] = isDark ? 1 : 0
    isFunction[row][col] = 1
  }

  // 1. Timing patterns
  for (let i = 0; i < size; i++) {
    setFunctionModule(6, i, i % 2 === 0)
    setFunctionModule(i, 6, i % 2 === 0)
  }

  // 2. Three 7x7 finder patterns + 1-module separators
  const drawFinder = (cx, cy) => {
    for (let dy = -4; dy <= 4; dy++) {
      for (let dx = -4; dx <= 4; dx++) {
        const dist = Math.max(Math.abs(dx), Math.abs(dy))
        const x = cx + dx
        const y = cy + dy
        if (x >= 0 && x < size && y >= 0 && y < size) {
          setFunctionModule(x, y, dist !== 2 && dist !== 4)
        }
      }
    }
  }
  drawFinder(3, 3)
  drawFinder(size - 4, 3)
  drawFinder(3, size - 4)

  // 3. Alignment patterns (5x5)
  const alignPos = getAlignmentPatternPositions(ver)
  for (let i = 0; i < alignPos.length; i++) {
    for (let j = 0; j < alignPos.length; j++) {
      const isCorner =
        (i === 0 && j === 0) ||
        (i === 0 && j === alignPos.length - 1) ||
        (i === alignPos.length - 1 && j === 0)
      if (isCorner) continue
      const cx = alignPos[i]
      const cy = alignPos[j]
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          setFunctionModule(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1)
        }
      }
    }
  }

  // 4. Reserve & draw format info (placeholder mask 0 before optimal mask selection)
  const drawFormatBits = (mask) => {
    const data = (ecl.formatBits << 3) | mask
    let rem = data
    for (let i = 0; i < 10; i++) {
      rem = (rem << 1) ^ ((rem >>> 9) * 0x537)
    }
    const bits = ((data << 10) | rem) ^ 0x5412

    // Copy 1 (top-left)
    for (let i = 0; i <= 5; i++) setFunctionModule(8, i, getBit(bits, i))
    setFunctionModule(8, 7, getBit(bits, 6))
    setFunctionModule(8, 8, getBit(bits, 7))
    setFunctionModule(7, 8, getBit(bits, 8))
    for (let i = 9; i < 15; i++) setFunctionModule(14 - i, 8, getBit(bits, i))

    // Copy 2 (top-right & bottom-left) + mandatory dark module at (8, size - 8)
    for (let i = 0; i < 8; i++) setFunctionModule(size - 1 - i, 8, getBit(bits, i))
    for (let i = 8; i < 15; i++) setFunctionModule(8, size - 15 + i, getBit(bits, i))
    setFunctionModule(8, size - 8, true)
  }
  drawFormatBits(0)

  // 5. Version info (versions 7–40): exact BCH(18,6) with generator 0x1F25
  if (ver >= 7) {
    let rem = ver
    for (let i = 0; i < 12; i++) {
      rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25)
    }
    const bits = (ver << 12) | rem
    for (let i = 0; i < 18; i++) {
      const bit = getBit(bits, i)
      const a = size - 11 + (i % 3)
      const b = Math.floor(i / 3)
      setFunctionModule(a, b, bit)
      setFunctionModule(b, a, bit)
    }
  }

  // 6. Place interleaved data + ECC codewords in standard 2-column upward/downward zigzag
  let bitIdx = 0
  const totalBits = allCodewords.length * 8
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const x = right - j
        const upward = ((right + 1) & 2) === 0
        const y = upward ? size - 1 - vert : vert
        if (!isFunction[y][x] && bitIdx < totalBits) {
          modules[y][x] = ((allCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1)
          bitIdx++
        }
      }
    }
  }

  // 7. Apply mask helper & select the optimal mask (0..7) with minimum penalty score
  const applyMask = (mask) => {
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (isFunction[y][x]) continue
        let invert = false
        switch (mask) {
          case 0:
            invert = (x + y) % 2 === 0
            break
          case 1:
            invert = y % 2 === 0
            break
          case 2:
            invert = x % 3 === 0
            break
          case 3:
            invert = (x + y) % 3 === 0
            break
          case 4:
            invert = (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0
            break
          case 5:
            invert = ((x * y) % 2) + ((x * y) % 3) === 0
            break
          case 6:
            invert = (((x * y) % 2) + ((x * y) % 3)) % 2 === 0
            break
          case 7:
            invert = (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
            break
        }
        if (invert) modules[y][x] ^= 1
      }
    }
  }

  let bestMask = 0
  let bestPenalty = Infinity
  for (let m = 0; m < 8; m++) {
    applyMask(m)
    drawFormatBits(m)
    const penalty = computePenaltyScore(modules, size)
    if (penalty < bestPenalty) {
      bestPenalty = penalty
      bestMask = m
    }
    applyMask(m) // undo mask (XOR is self-inverse)
  }

  applyMask(bestMask)
  drawFormatBits(bestMask)

  return { version: ver, size, ecLevel: ecKey, mask: bestMask, modules }
}

const QR_SVG_CACHE = new Map()
const QR_SVG_CACHE_MAX = 32

/**
 * Generates a high-contrast, crisp integer-coordinate SVG QR code with a 4-module quiet zone.
 */
export function generateQRCodeSVG(text, size = 240, options = {}) {
  const opts =
    typeof options === 'object' && options !== null
      ? options
      : { fgColor: typeof options === 'string' ? options : '#000000' }
  const fgColor = opts.fgColor || opts.fg || '#000000'
  const bgColor = opts.bgColor || opts.bg || '#ffffff'
  const quietZone = Number.isInteger(opts.quietZone) && opts.quietZone >= 4 ? opts.quietZone : 4

  if (!text) {
    return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg" style="background-color: ${bgColor}; border-radius: 8px; border: 1px solid #d0d7de;"><rect width="100" height="100" fill="${bgColor}"/><text x="50" y="55" fill="${fgColor}" font-size="10" text-anchor="middle">No Link Data</text></svg>`
  }

  const ecLevel = String(opts.ecLevel || '').toUpperCase()
  const cacheKey = `${size}|${fgColor}|${bgColor}|${quietZone}|${ecLevel}|${text}`
  if (QR_SVG_CACHE.has(cacheKey)) {
    const cached = QR_SVG_CACHE.get(cacheKey)
    QR_SVG_CACHE.delete(cacheKey)
    QR_SVG_CACHE.set(cacheKey, cached)
    return cached
  }

  const qr = encodeQRMatrix(text, opts)
  const total = qr.size + quietZone * 2

  // Merge horizontally contiguous dark modules into single exact-integer SVG path runs
  // to eliminate anti-aliasing seams between adjacent cells on HiDPI screens.
  const pathParts = []
  for (let r = 0; r < qr.size; r++) {
    let c = 0
    while (c < qr.size) {
      if (qr.modules[r][c]) {
        const start = c
        while (c < qr.size && qr.modules[r][c]) c++
        const runLen = c - start
        pathParts.push(`M${start + quietZone},${r + quietZone}h${runLen}v1h-${runLen}z`)
      } else {
        c++
      }
    }
  }

  const svg = `<svg width="${size}" height="${size}" viewBox="0 0 ${total} ${total}" xmlns="http://www.w3.org/2000/svg" shape-rendering="crispEdges" role="img" aria-label="QR Code" style="display: block; max-width: 100%; height: auto; background-color: ${bgColor}; border-radius: 8px; box-shadow: 0 4px 12px rgba(0, 0, 0, 0.14);"><rect width="${total}" height="${total}" fill="${bgColor}"/><path d="${pathParts.join('')}" fill="${fgColor}"/></svg>`
  if (QR_SVG_CACHE.size >= QR_SVG_CACHE_MAX) {
    const oldestKey = QR_SVG_CACHE.keys().next().value
    if (oldestKey !== undefined) QR_SVG_CACHE.delete(oldestKey)
  }
  QR_SVG_CACHE.set(cacheKey, svg)
  return svg
}
