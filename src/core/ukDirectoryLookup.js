import {
  getDistanceBetweenGeohashesKm,
  getGeohashNeighborhood,
  normalizeDirectoryShopName,
  normalizeGeohash,
  parseDirectoryShopsText
} from './geoPricing.js'
import { formatGeohashAreaHint } from '../postcodeLookup.js'

const UK_DIRECTORY_URL = '/uk-independent-bike-shops.txt'
const DIRECTORY_BASE_URL = '/directory'
const DIRECTORY_INDEX_URL = `${DIRECTORY_BASE_URL}/index.json`

let cachedDirectoryShops = null
let pendingLoadPromise = null
let cachedShardIndex = null
let pendingShardIndexPromise = null
const cachedShardsByPrefix = new Map()
const pendingShardPromises = new Map()

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function formatDistanceLabel(km) {
  if (!Number.isFinite(km)) return ''
  if (km < 1) return `${Math.max(1, Math.round(km * 1000))} m`
  return `${km.toFixed(1)} km`
}

/**
 * Loads the compact shard index (`public/directory/index.json`) listing available 3-char geohash cells.
 */
export async function loadDirectoryShardIndex(options = {}) {
  const { fetchFn = null, forceRefresh = false } = options
  if (!forceRefresh && cachedShardIndex) return cachedShardIndex
  const isVitest = typeof window !== 'undefined' && Boolean(window.__VITEST__)
  if (isVitest && typeof fetchFn !== 'function') {
    return { precision: 3, shards: [] }
  }
  const activeFetch =
    typeof fetchFn === 'function' ? fetchFn : typeof fetch === 'function' ? fetch : null
  if (!activeFetch) return { precision: 3, shards: [] }
  if (!forceRefresh && pendingShardIndexPromise) return pendingShardIndexPromise

  pendingShardIndexPromise = Promise.resolve()
    .then(() => activeFetch(DIRECTORY_INDEX_URL))
    .then((res) => (res && res.ok ? res.json() : null))
    .then((data) => {
      const precision = Number(data?.precision) > 0 ? Number(data.precision) : 3
      const shards = Array.isArray(data?.shards) ? data.shards.map((s) => String(s).trim()) : []
      const normalized = { precision, shards }
      if (!fetchFn) cachedShardIndex = normalized
      return normalized
    })
    .catch(() => ({ precision: 3, shards: [] }))
    .finally(() => {
      pendingShardIndexPromise = null
    })

  return pendingShardIndexPromise
}

/**
 * Fetches only the 3-char geohash shards around `geohash` (center + neighbors) that exist in `index.json`.
 * Zero 404s for empty/unindexed regions, and zero downloads for irrelevant countries.
 */
export async function loadDirectoryShopsForGeohash(geohash, options = {}) {
  const { preloaded = null, fetchFn = null, forceRefresh = false } = options
  if (Array.isArray(preloaded) && preloaded.length > 0) {
    return preloaded
  }
  const clean = normalizeGeohash(geohash, 8)
  if (!clean || clean.length < 3) return []

  const isVitest = typeof window !== 'undefined' && Boolean(window.__VITEST__)
  if (isVitest && typeof fetchFn !== 'function') return []
  const activeFetch =
    typeof fetchFn === 'function' ? fetchFn : typeof fetch === 'function' ? fetch : null
  if (!activeFetch) return []

  const index = await loadDirectoryShardIndex({ fetchFn: activeFetch, forceRefresh })
  if (!index.shards.length) return []

  const availableSet = new Set(index.shards)
  const wanted = getGeohashNeighborhood(clean, index.precision).filter((p) => availableSet.has(p))
  if (wanted.length === 0) return []

  const useCache = !fetchFn && !forceRefresh
  const shardResults = await Promise.all(
    wanted.map((prefix) => {
      if (useCache && cachedShardsByPrefix.has(prefix)) {
        return Promise.resolve(cachedShardsByPrefix.get(prefix))
      }
      if (useCache && pendingShardPromises.has(prefix)) {
        return pendingShardPromises.get(prefix)
      }
      const p = Promise.resolve()
        .then(() => activeFetch(`${DIRECTORY_BASE_URL}/${encodeURIComponent(prefix)}.tsv`))
        .then((res) => (res && res.ok ? res.text() : ''))
        .then((text) => {
          const parsed = parseDirectoryShopsText(text)
          if (useCache) cachedShardsByPrefix.set(prefix, parsed)
          return parsed
        })
        .catch(() => [])
        .finally(() => {
          if (useCache) pendingShardPromises.delete(prefix)
        })
      if (useCache) pendingShardPromises.set(prefix, p)
      return p
    })
  )

  return shardResults.flat()
}

/**
 * Loads and caches directory shops. When `nearGeohash` is provided, loads only the
 * nearby 3-char geohash shards from `/directory/`; otherwise falls back to the legacy UK list.
 * Accepts `preloaded` (or `fetchFn`) for deterministic unit testing.
 */
export async function loadUkDirectoryShops(options = {}) {
  const { preloaded = null, fetchFn = null, forceRefresh = false, nearGeohash = '' } = options
  if (Array.isArray(preloaded) && preloaded.length > 0) {
    return preloaded
  }
  if (nearGeohash) {
    const sharded = await loadDirectoryShopsForGeohash(nearGeohash, { fetchFn, forceRefresh })
    if (sharded.length > 0) return sharded
    // If nearGeohash is outside any indexed shard, return empty instead of downloading UK shops!
    const index = await loadDirectoryShardIndex({ fetchFn, forceRefresh })
    if (index.shards.length > 0) return []
  }
  if (!forceRefresh && Array.isArray(cachedDirectoryShops) && cachedDirectoryShops.length > 0) {
    return cachedDirectoryShops
  }
  const isVitest = typeof window !== 'undefined' && Boolean(window.__VITEST__)
  if (isVitest && typeof fetchFn !== 'function') {
    return []
  }
  const activeFetch =
    typeof fetchFn === 'function' ? fetchFn : typeof fetch === 'function' ? fetch : null
  if (!activeFetch) return []

  if (!forceRefresh && pendingLoadPromise) {
    return pendingLoadPromise
  }

  pendingLoadPromise = Promise.resolve()
    .then(() => activeFetch(UK_DIRECTORY_URL))
    .then((res) => (res && res.ok ? res.text() : ''))
    .then((rawText) => {
      const parsed = parseDirectoryShopsText(rawText)
      if (parsed.length > 0) {
        cachedDirectoryShops = parsed
      }
      return parsed
    })
    .catch(() => [])
    .finally(() => {
      pendingLoadPromise = null
    })

  return pendingLoadPromise
}

/**
 * Matches directory workshops by name for shop-owner autocomplete.
 * Prioritizes exact normalized matches, prefix/word-start matches, and nearby geohashes.
 */
export function findUkDirectoryMatchesByName(
  query,
  directoryShops = [],
  { nearGeohash = '', limit = 6 } = {}
) {
  const qNorm = normalizeDirectoryShopName(query)
  if (!qNorm || qNorm.length < 2 || !Array.isArray(directoryShops) || directoryShops.length === 0) {
    return []
  }
  const nearHash = normalizeGeohash(nearGeohash, 8)
  const matches = []

  for (const shop of directoryShops) {
    if (!shop || !shop.name || !shop.geohash) continue
    const norm = normalizeDirectoryShopName(shop.name)
    if (!norm) continue

    let score = 0
    if (norm === qNorm) {
      score = 3
    } else if (norm.startsWith(qNorm) || norm.includes(` ${qNorm}`)) {
      score = 2
    } else if (norm.includes(qNorm)) {
      score = 1
    }
    if (!score) continue

    const distanceKm = nearHash ? getDistanceBetweenGeohashesKm(nearHash, shop.geohash) : Infinity
    matches.push({
      name: shop.name,
      geohash: shop.geohash,
      norm,
      score,
      distanceKm
    })
  }

  matches.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score
    if (Number.isFinite(a.distanceKm) && Number.isFinite(b.distanceKm)) {
      if (Math.abs(a.distanceKm - b.distanceKm) > 0.01) return a.distanceKm - b.distanceKm
    }
    return a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' })
  })

  return matches.slice(0, Math.max(1, limit))
}

/**
 * Finds the closest directory workshops within `maxDistanceKm` of a resolved geohash.
 */
export function findNearestUkDirectoryShops(
  geohash,
  directoryShops = [],
  { maxDistanceKm = 0.25, limit = 3 } = {}
) {
  const hash = normalizeGeohash(geohash, 8)
  if (!hash || !Array.isArray(directoryShops) || directoryShops.length === 0) return []

  const nearby = []
  for (const shop of directoryShops) {
    if (!shop || !shop.name || !shop.geohash) continue
    const dist = getDistanceBetweenGeohashesKm(hash, shop.geohash)
    if (Number.isFinite(dist) && dist <= maxDistanceKm) {
      nearby.push({ name: shop.name, geohash: shop.geohash, distanceKm: dist })
    }
  }
  nearby.sort(
    (a, b) =>
      a.distanceKm - b.distanceKm || a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' })
  )
  return nearby.slice(0, Math.max(1, limit))
}

/**
 * Wires bidirectional UK directory assist onto a Bike Shop Name + Shop Location input pair:
 * - Typing shop name suggests matching workshops and auto-fills location when picked/uniquely matched.
 * - Setting location (`Find`, `Use GPS`, `Pick on Map`, or 8-char geohash) guesses blank shop names.
 */
export function attachShopDirectoryAssist({
  shopNameInput,
  geohashInput,
  suggestionsEl,
  onApplyGeohash,
  preloadedShops = null,
  fetchFn = null
}) {
  if (!shopNameInput || !suggestionsEl) {
    return { notifyLocationResolved: async () => {}, destroy: () => {} }
  }

  let shops = Array.isArray(preloadedShops) && preloadedShops.length > 0 ? preloadedShops : null
  let hasManualLocation = Boolean(geohashInput?.value.trim())
  let lastAutoFilledGeohash = ''
  let lastAutoGuessedName = ''
  let blurTimer = null
  let nameSearchTimer = null
  const DIRECTORY_SEARCH_DEBOUNCE_MS = 100
  let destroyed = false

  const getShops = async () => {
    if (shops && shops.length > 0) return shops
    const loaded = await loadUkDirectoryShops({ preloaded: preloadedShops, fetchFn })
    if (!destroyed && loaded.length > 0) shops = loaded
    return shops || []
  }

  const canAutoFillLocation = () => {
    const cur = geohashInput?.value.trim() || ''
    return !cur || (!hasManualLocation && cur === lastAutoFilledGeohash)
  }

  const applyMatchSelection = (match) => {
    if (!match) return
    shopNameInput.value = match.name
    lastAutoGuessedName = ''
    suggestionsEl.innerHTML = ''
    suggestionsEl.style.display = 'none'
    if (canAutoFillLocation() && typeof onApplyGeohash === 'function') {
      lastAutoFilledGeohash = match.geohash
      hasManualLocation = false
      const area = formatGeohashAreaHint(match.geohash)
      onApplyGeohash(match.geohash, area ? `${match.name} (${area})` : match.name)
    }
  }

  const renderNameSuggestions = async () => {
    const query = shopNameInput.value.trim()
    if (query.length < 2) {
      if (!lastAutoGuessedName) {
        suggestionsEl.innerHTML = ''
        suggestionsEl.style.display = 'none'
      }
      return
    }
    const list = await getShops()
    if (destroyed || shopNameInput.value.trim() !== query) {
      return
    }
    const matches = findUkDirectoryMatchesByName(query, list, {
      nearGeohash: geohashInput?.value || '',
      limit: 6
    })
    if (matches.length === 0 || (matches.length === 1 && matches[0].name === query)) {
      suggestionsEl.innerHTML = ''
      suggestionsEl.style.display = 'none'
      return
    }

    suggestionsEl.style.display = 'flex'
    suggestionsEl.innerHTML = matches
      .map((m, idx) => {
        const area = formatGeohashAreaHint(m.geohash)
        const dist = formatDistanceLabel(m.distanceKm)
        const meta = [area, m.geohash, dist ? `${dist} away` : ''].filter(Boolean).join(' · ')
        return `
          <button
            type="button"
            class="shop-directory-option"
            data-testid="shop-directory-suggestion"
            data-dir-idx="${idx}"
          >
            <span class="shop-directory-option-name">${escapeHtml(m.name)}</span>
            <span class="shop-directory-option-meta">${escapeHtml(meta)}</span>
          </button>
        `
      })
      .join('')

    suggestionsEl.querySelectorAll('[data-dir-idx]').forEach((btn) => {
      btn.addEventListener('mousedown', (e) => {
        e.preventDefault()
        if (blurTimer) {
          clearTimeout(blurTimer)
          blurTimer = null
        }
      })
      btn.addEventListener('click', () => {
        const idx = Number(btn.getAttribute('data-dir-idx'))
        applyMatchSelection(matches[idx])
      })
    })
  }

  const notifyLocationResolved = async (rawHash, { manual = true } = {}) => {
    const hash = normalizeGeohash(rawHash, 8)
    if (manual) hasManualLocation = true
    if (!hash) return

    const curName = shopNameInput.value.trim()
    const canGuessName = !curName || curName === lastAutoGuessedName
    if (!canGuessName) return

    const list = await getShops()
    if (destroyed) return
    const latestName = shopNameInput.value.trim()
    if (latestName && latestName !== lastAutoGuessedName) return

    const nearby = findNearestUkDirectoryShops(hash, list, { maxDistanceKm: 0.25, limit: 3 })
    if (nearby.length === 0) {
      if (lastAutoGuessedName && latestName === lastAutoGuessedName) {
        shopNameInput.value = ''
        lastAutoGuessedName = ''
      }
      if (!shopNameInput.value.trim()) {
        suggestionsEl.innerHTML = ''
        suggestionsEl.style.display = 'none'
      }
      return
    }

    const best = nearby[0]
    shopNameInput.value = best.name
    lastAutoGuessedName = best.name
    const alts = nearby.slice(1)

    suggestionsEl.style.display = 'flex'
    suggestionsEl.innerHTML = `
      <div class="shop-directory-guess" data-testid="shop-directory-guess">
        <span>
          Suggested from location (${escapeHtml(formatDistanceLabel(best.distanceKm))}):
          <strong>${escapeHtml(best.name)}</strong>
        </span>
        <div class="shop-directory-guess-actions">
          ${alts
            .map(
              (alt, i) => `
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-testid="shop-directory-guess-alt"
                data-guess-alt="${i}"
              >
                Use ${escapeHtml(alt.name)}
              </button>
            `
            )
            .join('')}
          <button
            type="button"
            class="btn btn-text btn-sm"
            data-testid="btn-clear-guessed-shop"
          >
            Clear
          </button>
        </div>
      </div>
    `

    suggestionsEl.querySelectorAll('[data-guess-alt]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const chosen = alts[Number(btn.getAttribute('data-guess-alt'))]
        if (!chosen) return
        shopNameInput.value = chosen.name
        lastAutoGuessedName = chosen.name
        suggestionsEl.innerHTML = ''
        suggestionsEl.style.display = 'none'
      })
    })
    suggestionsEl.querySelector('[data-testid="btn-clear-guessed-shop"]')?.addEventListener('click', () => {
      shopNameInput.value = ''
      lastAutoGuessedName = ''
      suggestionsEl.innerHTML = ''
      suggestionsEl.style.display = 'none'
      shopNameInput.focus()
    })
  }

  const onNameInput = () => {
    if (shopNameInput.value.trim() !== lastAutoGuessedName) {
      lastAutoGuessedName = ''
    }
    if (nameSearchTimer) {
      clearTimeout(nameSearchTimer)
      nameSearchTimer = null
    }
    if (shopNameInput.value.trim().length < 2) {
      renderNameSuggestions()
      return
    }
    nameSearchTimer = setTimeout(() => {
      nameSearchTimer = null
      if (!destroyed) renderNameSuggestions()
    }, DIRECTORY_SEARCH_DEBOUNCE_MS)
  }

  const onNameBlur = async () => {
    if (nameSearchTimer) {
      clearTimeout(nameSearchTimer)
      nameSearchTimer = null
    }
    const query = shopNameInput.value.trim()
    if (query.length >= 2 && canAutoFillLocation()) {
      const list = await getShops()
      if (!destroyed && canAutoFillLocation() && shopNameInput.value.trim() === query) {
        const qNorm = normalizeDirectoryShopName(query)
        const exact = (list || []).filter((s) => normalizeDirectoryShopName(s.name) === qNorm)
        if (exact.length === 1 && typeof onApplyGeohash === 'function') {
          lastAutoFilledGeohash = exact[0].geohash
          hasManualLocation = false
          const area = formatGeohashAreaHint(exact[0].geohash)
          onApplyGeohash(
            exact[0].geohash,
            area ? `${exact[0].name} (${area})` : exact[0].name
          )
        }
      }
    }
    blurTimer = setTimeout(() => {
      blurTimer = null
      if (!lastAutoGuessedName) {
        suggestionsEl.innerHTML = ''
        suggestionsEl.style.display = 'none'
      }
    }, 150)
  }

  const onGeohashInput = () => {
    const raw = geohashInput?.value.trim() || ''
    hasManualLocation = Boolean(raw)
    lastAutoFilledGeohash = ''
    if (/^[0-9b-hjkmnp-z]{8}$/i.test(raw)) {
      notifyLocationResolved(raw, { manual: true })
    }
  }

  shopNameInput.addEventListener('input', onNameInput)
  shopNameInput.addEventListener('blur', onNameBlur)
  geohashInput?.addEventListener('input', onGeohashInput)

  // Warm the directory cache and guess shop name if location is already prefilled
  if (geohashInput?.value && /^[0-9b-hjkmnp-z]{8}$/i.test(geohashInput.value.trim()) && !shopNameInput.value.trim()) {
    notifyLocationResolved(geohashInput.value.trim(), { manual: false })
  } else {
    getShops().catch(() => {})
  }

  return {
    notifyLocationResolved,
    destroy: () => {
      destroyed = true
      if (blurTimer) clearTimeout(blurTimer)
      if (nameSearchTimer) clearTimeout(nameSearchTimer)
      shopNameInput.removeEventListener('input', onNameInput)
      shopNameInput.removeEventListener('blur', onNameBlur)
      geohashInput?.removeEventListener('input', onGeohashInput)
    }
  }
}
