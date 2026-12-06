/**
 * Fetches UK workshops from Bikebook's public search API, filters out national/multi-branch
 * chains, encodes 8-character geohashes matching Bikefix's map (`src/core/geoPricing.js`),
 * deduplicates overlapping entries, and writes compact `public/uk-independent-bike-shops.txt`
 * (`<8-char-geohash> <name>` per line).
 *
 * Usage:
 *   node scripts/fetch-uk-bike-shops.mjs
 *   node scripts/fetch-uk-bike-shops.mjs --from=/path/to/cached.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  encodeGeohash,
  getDistanceBetweenGeohashesKm,
  normalizeDirectoryShopName
} from '../src/core/geoPricing.js'

const DEFAULT_SOURCE_URL =
  'https://search-api.bikebook.co.uk/v2/Business/SearchBusiness?orderBy=Relevance&postcode=&radius=5000&pageNumber=1&pageSize=2000&location=UK&category=Workshop'

const CHAIN_NAME_PATTERNS = [
  /\bhalfords\b/i,
  /\bevans cycles\b/i,
  /\bdecathlon\b/i,
  /\bcycle king\b/i,
  /\bcycle surgery\b/i,
  /\bcycle republic\b/i,
  /\bbalfe'?s bikes\b/i,
  /\btredz\b/i,
  /\brutland cycling\b/i,
  /\bleisure lakes\b/i,
  /\btrek bicycle\b/i,
  /\bspecialized concept\b/i,
  /\bgiant store\b/i,
  /\bfettle\b/i,
  /\bthe electric bike shop\b/i,
  /\bhawk cycles\b/i
]

function isChainShop(name) {
  const clean = String(name || '').trim()
  if (!clean) return true
  return CHAIN_NAME_PATTERNS.some((re) => re.test(clean))
}

async function loadRawBusinesses(fromFile) {
  if (fromFile) {
    return JSON.parse(fs.readFileSync(path.resolve(fromFile), 'utf8'))
  }
  const res = await fetch(DEFAULT_SOURCE_URL, {
    headers: { 'User-Agent': 'BikefixDirectoryBuilder/1.0' }
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${DEFAULT_SOURCE_URL}`)
  }
  return res.json()
}

async function main() {
  const fromArg = process.argv.find((a) => a.startsWith('--from='))
  const fromFile = fromArg ? fromArg.slice('--from='.length) : ''
  const raw = await loadRawBusinesses(fromFile)
  const items = Array.isArray(raw?.data) ? raw.data : Array.isArray(raw) ? raw : []

  const seen = []
  const byNameAndArea = new Set()

  for (const item of items) {
    if (!item || item.disabled) continue
    const isUk = item.isoCountry === 'GBR' || item.country === 'United Kingdom'
    if (!isUk) continue

    const name = String(item.displayName || '').trim()
    const lat = Number(item.latitude)
    const lng = Number(item.longitude)
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue
    if (lat < 49 || lat > 61 || lng < -9 || lng > 2.5) continue
    if (isChainShop(name)) continue

    const geohash = encodeGeohash(lat, lng, 8)
    const norm = normalizeDirectoryShopName(name)
    if (!norm || !geohash) continue

    const areaKey = `${norm}|${geohash.slice(0, 6)}`
    if (byNameAndArea.has(areaKey)) continue

    const nearDup = seen.some(
      (existing) =>
        existing._norm === norm &&
        getDistanceBetweenGeohashesKm(existing.geohash, geohash) <= 0.25
    )
    if (nearDup) continue

    byNameAndArea.add(areaKey)
    seen.push({ name, geohash, _norm: norm })
  }

  seen.sort((a, b) => a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' }))
  const outputLines = seen.map(({ name, geohash }) => `${geohash} ${name.replace(/[\r\n]+/g, ' ').trim()}`)

  const __dirname = path.dirname(fileURLToPath(import.meta.url))
  const outPath = path.resolve(__dirname, '../public/uk-independent-bike-shops.txt')
  fs.writeFileSync(outPath, outputLines.join('\n') + '\n', 'utf8')
  console.log(`Wrote ${outputLines.length} independent UK bike shops to ${outPath}`)
}

main().catch((err) => {
  console.error('Failed to build UK bike shops JSON:', err)
  process.exit(1)
})
