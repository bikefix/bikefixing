const MAX_JSURL_LENGTH = 16000
const MAX_JSURL_DEPTH = 16
const BLOCKED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])
const SAFE_CHAR_RE = /[a-zA-Z0-9._-]/

function encodeJsurlToken(str) {
  let out = ''
  for (let i = 0; i < str.length; i++) {
    const ch = str[i]
    if (SAFE_CHAR_RE.test(ch)) {
      out += ch
    } else {
      const code = str.charCodeAt(i)
      if (code <= 0xff) {
        out += `*${code.toString(16).padStart(2, '0')}`
      } else {
        out += `**${code.toString(16).padStart(4, '0')}`
      }
    }
  }
  return out
}

function countMissingClosingParens(str) {
  let balance = 0
  for (const ch of str) {
    if (ch === '(') balance += 1
    if (ch === ')') {
      balance -= 1
      if (balance < 0) return 0
    }
  }
  return balance
}

/**
 * Serializes a JSON-compatible value into a compact, URL-hash-safe JSURL string
 * compatible with https://github.com/Sage/jsurl.
 */
export function stringifyJsurl(value) {
  if (value === null || value === undefined) return '~null'
  const type = typeof value
  if (type === 'boolean') return value ? '~true' : '~false'
  if (type === 'number') {
    return Number.isFinite(value) ? `~${value}` : '~null'
  }
  if (type === 'string') {
    return `~'${encodeJsurlToken(value)}`
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '~(~)'
    return `~(${value.map((item) => stringifyJsurl(item)).join('')})`
  }
  if (type === 'object') {
    const parts = []
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === 'function' || typeof v === 'symbol') continue
      parts.push(`${encodeJsurlToken(k)}${stringifyJsurl(v)}`)
    }
    return `~(${parts.join('~')})`
  }
  return '~null'
}

/**
 * Parses a JSURL string (with or without a leading `#`, including percent-encoded
 * `%7E...` links) back into a JS value. Returns `null` on malformed/unsafe input.
 */
export function parseJsurl(input) {
  if (typeof input !== 'string') return null
  let str = input.trim()
  if (!str) return null
  if (str.startsWith('#')) str = str.slice(1)
  if (!str || str.length > MAX_JSURL_LENGTH) return null
  if (/^%7e/i.test(str)) {
    try {
      str = decodeURIComponent(str)
    } catch {
      return null
    }
  }
  if (!str || str.length > MAX_JSURL_LENGTH || str[0] !== '~') return null

  let pos = 0

  function parseEscapedSegment(stopAtTildeAndParen) {
    let out = ''
    while (pos < str.length) {
      const ch = str[pos]
      if (stopAtTildeAndParen && (ch === '~' || ch === ')')) break
      if (ch === '*') {
        if (str[pos + 1] === '*') {
          const hex = str.slice(pos + 2, pos + 6)
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null
          out += String.fromCharCode(parseInt(hex, 16))
          pos += 6
        } else {
          const hex = str.slice(pos + 1, pos + 3)
          if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null
          out += String.fromCharCode(parseInt(hex, 16))
          pos += 3
        }
      } else {
        out += ch
        pos += 1
      }
    }
    return out
  }

  function parseValue(depth) {
    if (depth > MAX_JSURL_DEPTH) return { ok: false }
    if (str[pos] !== '~') return { ok: false }
    pos += 1
    if (pos >= str.length) return { ok: false }

    const ch = str[pos]
    if (ch === "'") {
      pos += 1
      const decoded = parseEscapedSegment(true)
      if (decoded === null) return { ok: false }
      return { ok: true, value: decoded }
    }

    if (ch === '(') {
      pos += 1
      if (pos >= str.length) return { ok: false }
      if (str[pos] === ')') {
        pos += 1
        return { ok: true, value: {} }
      }
      if (str[pos] === '~') {
        // Empty array sentinel: ~(~)
        if (str[pos + 1] === ')') {
          pos += 2
          return { ok: true, value: [] }
        }
        const arr = []
        while (pos < str.length && str[pos] !== ')') {
          if (str[pos] !== '~') return { ok: false }
          const elem = parseValue(depth + 1)
          if (!elem.ok) return { ok: false }
          arr.push(elem.value)
        }
        if (str[pos] !== ')') return { ok: false }
        pos += 1
        return { ok: true, value: arr }
      }
      // Object: ~(key~val~key2~val2)
      const obj = {}
      while (pos < str.length) {
        const key = parseEscapedSegment(true)
        if (key === null || !key || str[pos] !== '~') return { ok: false }
        const val = parseValue(depth + 1)
        if (!val.ok) return { ok: false }
        if (!BLOCKED_KEYS.has(key)) {
          obj[key] = val.value
        }
        if (str[pos] === ')') {
          pos += 1
          return { ok: true, value: obj }
        }
        if (str[pos] === '~') {
          pos += 1
          continue
        }
        return { ok: false }
      }
      return { ok: false }
    }

    // Literal / number token until ~ or ) or end
    const start = pos
    while (pos < str.length && str[pos] !== '~' && str[pos] !== ')') {
      pos += 1
    }
    const token = str.slice(start, pos)
    if (token === 'true') return { ok: true, value: true }
    if (token === 'false') return { ok: true, value: false }
    if (token === 'null') return { ok: true, value: null }
    if (/^-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(token)) {
      const num = Number(token)
      if (Number.isFinite(num)) return { ok: true, value: num }
    }
    return { ok: false }
  }

  try {
    const res = parseValue(0)
    if (!res.ok || pos !== str.length) {
      const missingClosingParens = countMissingClosingParens(str)
      if (missingClosingParens > 0) {
        return parseJsurl(`${str}${')'.repeat(missingClosingParens)}`)
      }
      return null
    }
    return res.value
  } catch {
    return null
  }
}
