import localFirst from '../../localFirst.js'

const DESK_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const ACTIVE_DESK_TOKEN_STORAGE_KEY = 'bikefix_active_desk_checkin_token'
const CLAIMED_DESK_TOKENS_STORAGE_KEY = 'bikefix_claimed_desk_checkin_tokens'

export function extractDeskCodeFromToken(token) {
  const clean = String(token || '').trim()
  const match = clean.match(/^dsk_([A-Z0-9]{4})_/i)
  if (match) return match[1].toUpperCase()
  return clean.slice(-4).toUpperCase()
}

export function generateDeskCheckInToken() {
  let code = ''
  for (let i = 0; i < 4; i++) {
    code += DESK_CODE_ALPHABET[Math.floor(Math.random() * DESK_CODE_ALPHABET.length)]
  }
  const tsPart = Date.now().toString(36).slice(-4)
  const randPart = Math.random().toString(36).slice(2, 6)
  return `dsk_${code}_${tsPart}${randPart}`
}

function readClaimedDeskTokens() {
  if (typeof localStorage === 'undefined') return []
  try {
    const parsed = JSON.parse(localStorage.getItem(CLAIMED_DESK_TOKENS_STORAGE_KEY) || '[]')
    return Array.isArray(parsed) ? parsed.filter((t) => typeof t === 'string' && t) : []
  } catch {
    return []
  }
}

export function markDeskTokenClaimed(token) {
  const clean = String(token || '').trim()
  if (!clean || typeof localStorage === 'undefined') return
  try {
    const list = readClaimedDeskTokens().filter((t) => t !== clean)
    list.push(clean)
    if (list.length > 100) list.splice(0, list.length - 100)
    localStorage.setItem(CLAIMED_DESK_TOKENS_STORAGE_KEY, JSON.stringify(list))
  } catch {
    // ignore storage errors
  }
}

export function isDeskTokenClaimed(token) {
  const clean = String(token || '').trim()
  if (!clean) return false
  if (readClaimedDeskTokens().includes(clean)) return true
  return (localFirst.state?.jobs || []).some(
    (j) => j && j.booking && j.booking.deskToken === clean
  )
}

export function getOrCreateActiveDeskToken() {
  if (typeof localStorage !== 'undefined') {
    try {
      const existing = String(localStorage.getItem(ACTIVE_DESK_TOKEN_STORAGE_KEY) || '').trim()
      if (existing && !isDeskTokenClaimed(existing)) {
        return existing
      }
    } catch {
      // ignore
    }
  }
  return rotateActiveDeskToken()
}

export function rotateActiveDeskToken(claimedToken = '') {
  if (claimedToken) markDeskTokenClaimed(claimedToken)
  let next = generateDeskCheckInToken()
  while (next === claimedToken || isDeskTokenClaimed(next)) {
    next = generateDeskCheckInToken()
  }
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(ACTIVE_DESK_TOKEN_STORAGE_KEY, next)
    } catch {
      // ignore
    }
  }
  return next
}
