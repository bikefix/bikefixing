#!/usr/bin/env node
/**
 * Builds 3-character geohash directory shards under `public/directory/<prefix>.tsv`
 * plus `public/directory/index.json` so Bikefix only downloads bike shops near the user.
 *
 * Shard TSV format (tab-separated, trailing empty fields omitted):
 *   <8-char-geohash>\t<name>[\t<phone>[\t<openingHours>[\t<website>]]]
 *
 * Usage:
 *   # Shard the existing UK independent bike shops file:
 *   node scripts/build-shop-directory.mjs
 *
 *   # Fetch & merge OpenStreetMap bicycle shops for a country (ISO 3166-1 alpha-2, e.g. PL, DE, FR):
 *   node scripts/build-shop-directory.mjs --osm-country=PL
 *
 *   # Or fetch & merge OpenStreetMap bicycle shops for a bounding box (south,west,north,east):
 *   node scripts/build-shop-directory.mjs --osm-bbox=52.05,20.80,52.38,21.25
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  encodeGeohash,
  getDistanceBetweenGeohashesKm,
  normalizeDirectoryShopName,
  normalizeGeohash,
  parseDirectoryShopsText
} from '../src/core/geoPricing.js'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT = path.resolve(__dirname, '..')
const DEFAULT_UK_TXT = path.join(ROOT, 'public', 'uk-independent-bike-shops.txt')
const DEFAULT_OUT_DIR = path.join(ROOT, 'public', 'directory')
const SHARD_PRECISION = 3
const OVERPASS_URL = 'https://overpass-api.de/api/interpreter'

const CHAIN_PATTERNS = [
  /\bhalfords\b/i,
  /\bevans cycles\b/i,
  /\bdecathlon\b/i,
  /\bcycle king\b/i,
  /\bcycle surgery\b/i,
  /\bcycle republic\b/i,
  /\btrek bicycle\b/i,
  /\bspecialized concept\b/i,
  /\bgiant store\b/i,
  /\bgo sport\b/i,
  /\bintersport\b/i,
  /\bmartes sport\b/i
]

function sanitizeTsvField(value) {
  return String(value || '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function formatShardLine(shop) {
  const geohash = normalizeGeohash(shop?.geohash || '', 8)
  const name = sanitizeTsvField(shop?.name)
  if (!geohash || !name) return ''
  const fields = [
    geohash,
    name,
    sanitizeTsvField(shop?.phone),
    sanitizeTsvField(shop?.openingHours),
    sanitizeTsvField(shop?.website)
  ]
  while (fields.length > 2 && !fields[fields.length - 1]) {
    fields.pop()
  }
  return fields.join('\t')
}

export function groupShopsIntoShards(shops = []) {
  const byPrefix = new Map()
  const seen = new Map()

  for (const raw of shops) {
    const geohash = normalizeGeohash(raw?.geohash || '', 8)
    const name = sanitizeTsvField(raw?.name)
    if (!geohash || geohash.length < SHARD_PRECISION || !name) continue
    if (CHAIN_PATTERNS.some((re) => re.test(name))) continue
    const normName = normalizeDirectoryShopName(name)
    if (!normName) continue

    const dedupeKey = `${normName}|${geohash.slice(0, 6)}`
    const existing = seen.get(dedupeKey)
    const merged = existing
      ? {
          geohash: existing.geohash,
          name: existing.name,
          phone: existing.phone || sanitizeTsvField(raw?.phone),
          openingHours: existing.openingHours || sanitizeTsvField(raw?.openingHours),
          website: existing.website || sanitizeTsvField(raw?.website)
        }
      : {
          geohash,
          name,
          phone: sanitizeTsvField(raw?.phone),
          openingHours: sanitizeTsvField(raw?.openingHours),
          website: sanitizeTsvField(raw?.website)
        }
    seen.set(dedupeKey, merged)
  }

  for (const shop of seen.values()) {
    const prefix = shop.geohash.slice(0, SHARD_PRECISION)
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, [])
    byPrefix.get(prefix).push(shop)
  }

  for (const list of byPrefix.values()) {
    list.sort((a, b) => a.name.localeCompare(b.name) || a.geohash.localeCompare(b.geohash))
  }

  return byPrefix
}

async function fetchOsmBicycleShops({ country = '', bbox = '' } = {}) {
  const filter = country
    ? `area["ISO3166-1"="${country.toUpperCase()}"][admin_level=2]->.searchArea;
       (
         node["shop"="bicycle"]["name"](area.searchArea);
         way["shop"="bicycle"]["name"](area.searchArea);
       );`
    : `(
         node["shop"="bicycle"]["name"](${bbox});
         way["shop"="bicycle"]["name"](${bbox});
       );`

  const query = `[out:json][timeout:60];\n${filter}\nout center tags;`
  const res = await fetch(OVERPASS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
      'User-Agent': 'BikefixDirectoryBuilder/1.0'
    },
    body: `data=${encodeURIComponent(query)}`
  })
  if (!res.ok) {
    throw new Error(`Overpass API returned HTTP ${res.status}`)
  }
  const data = await res.json()
  const elements = Array.isArray(data?.elements) ? data.elements : []
  const shops = []
  for (const el of elements) {
    const tags = el?.tags || {}
    const lat = Number(el?.lat ?? el?.center?.lat)
    const lng = Number(el?.lon ?? el?.center?.lon)
    const name = sanitizeTsvField(tags.name)
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue
    const geohash = encodeGeohash(lat, lng, 8)
    const phone = sanitizeTsvField(tags.phone || tags['contact:phone'])
    const openingHours = sanitizeTsvField(tags.opening_hours)
    const website = sanitizeTsvField(tags.website || tags['contact:website'])
    shops.push({ geohash, name, phone, openingHours, website })
  }
  return shops
}

function loadExistingShards(outDir) {
  const existing = []
  if (!fs.existsSync(outDir)) return existing
  for (const file of fs.readdirSync(outDir)) {
    if (!file.endsWith('.tsv')) continue
    const content = fs.readFileSync(path.join(outDir, file), 'utf8')
    existing.push(...parseDirectoryShopsText(content))
  }
  return existing
}

export function enrichShopsFromOsm(existingShops = [], osmShops = []) {
  const byPrefix = new Map()
  for (const osm of osmShops) {
    const gh = normalizeGeohash(osm?.geohash || '', 8)
    const norm = normalizeDirectoryShopName(osm?.name || '')
    if (!gh || !norm) continue
    const p3 = gh.slice(0, 3)
    if (!byPrefix.has(p3)) byPrefix.set(p3, [])
    byPrefix.get(p3).push({ ...osm, geohash: gh, norm })
  }

  let enrichedPhone = 0
  let enrichedHours = 0
  let enrichedWebsite = 0

  const out = existingShops.map((shop) => {
    const gh = normalizeGeohash(shop?.geohash || '', 8)
    const norm = normalizeDirectoryShopName(shop?.name || '')
    if (!gh || !norm) return shop
    const candidates = byPrefix.get(gh.slice(0, 3)) || []
    let best = null
    let bestDist = Infinity
    for (const c of candidates) {
      const dist = getDistanceBetweenGeohashesKm(gh, c.geohash)
      if (!Number.isFinite(dist) || dist > 0.4) continue
      const nameOverlap =
        c.norm === norm ||
        (Math.min(c.norm.length, norm.length) >= 4 &&
          (c.norm.includes(norm) || norm.includes(c.norm)))
      if ((nameOverlap || dist <= 0.06) && dist < bestDist) {
        best = c
        bestDist = dist
      }
    }
    if (!best) return shop
    const next = { ...shop }
    if (!next.phone && best.phone) {
      next.phone = best.phone
      enrichedPhone += 1
    }
    if (!next.openingHours && best.openingHours) {
      next.openingHours = best.openingHours
      enrichedHours += 1
    }
    if (!next.website && best.website) {
      next.website = best.website
      enrichedWebsite += 1
    }
    return next
  })

  return { shops: out, enrichedPhone, enrichedHours, enrichedWebsite }
}

export async function buildDirectoryShards({
  ukTxtPath = DEFAULT_UK_TXT,
  outDir = DEFAULT_OUT_DIR,
  osmCountry = '',
  osmBbox = '',
  enrichOsmCountry = '',
  mergeExisting = true
} = {}) {
  let collected = []

  if (mergeExisting) {
    collected.push(...loadExistingShards(outDir))
  }

  if (ukTxtPath && fs.existsSync(ukTxtPath)) {
    const ukText = fs.readFileSync(ukTxtPath, 'utf8')
    collected.push(...parseDirectoryShopsText(ukText))
  }

  if (osmCountry || osmBbox) {
    const osmShops = await fetchOsmBicycleShops({ country: osmCountry, bbox: osmBbox })
    console.log(
      `[directory] Fetched ${osmShops.length} OpenStreetMap bicycle shops (${osmCountry || osmBbox})`
    )
    collected.push(...osmShops)
  }

  if (enrichOsmCountry) {
    const osmShops = await fetchOsmBicycleShops({ country: enrichOsmCountry })
    const res = enrichShopsFromOsm(collected, osmShops)
    collected = res.shops
    console.log(
      `[directory] Enriched from OSM (${enrichOsmCountry}): +${res.enrichedPhone} phone, +${res.enrichedHours} hours, +${res.enrichedWebsite} website`
    )
  }

  const shardMap = groupShopsIntoShards(collected)
  fs.mkdirSync(outDir, { recursive: true })

  const prefixes = [...shardMap.keys()].sort()
  let totalShops = 0
  for (const prefix of prefixes) {
    const list = shardMap.get(prefix)
    totalShops += list.length
    const body = list.map(formatShardLine).filter(Boolean).join('\n') + '\n'
    fs.writeFileSync(path.join(outDir, `${prefix}.tsv`), body, 'utf8')
  }

  const indexPayload = {
    precision: SHARD_PRECISION,
    shards: prefixes
  }
  fs.writeFileSync(
    path.join(outDir, 'index.json'),
    `${JSON.stringify(indexPayload, null, 2)}\n`,
    'utf8'
  )

  return { shardCount: prefixes.length, totalShops, prefixes }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)

if (isDirectRun) {
  const args = process.argv.slice(2)
  const countryArg = args.find((a) => a.startsWith('--osm-country='))
  const bboxArg = args.find((a) => a.startsWith('--osm-bbox='))
  const enrichArg = args.find((a) => a.startsWith('--enrich-osm-country='))
  const osmCountry = countryArg ? countryArg.split('=')[1].trim() : ''
  const osmBbox = bboxArg ? bboxArg.split('=')[1].trim() : ''
  const enrichOsmCountry = enrichArg ? enrichArg.split('=')[1].trim() : ''

  buildDirectoryShards({ osmCountry, osmBbox, enrichOsmCountry })
    .then((res) => {
      console.log(
        `[directory] Built ${res.shardCount} geohash-${SHARD_PRECISION} shards (${res.totalShops} shops) in public/directory/`
      )
    })
    .catch((err) => {
      console.error('[directory] Error:', err.message || err)
      process.exitCode = 1
    })
}
