/**
 * Fetches UK workshops from Bikebook's public search API and Green Commute Initiative's
 * registered shop directory, filters out national/multi-branch chains & online-only stores,
 * encodes 8-character geohashes matching Bikefix's map (`src/core/geoPricing.js`),
 * deduplicates overlapping entries, and writes compact `public/uk-independent-bike-shops.txt`
 * (`<8-char-geohash> <name>` per line).
 *
 * Usage:
 *   node scripts/fetch-uk-bike-shops.mjs
 *   node scripts/fetch-uk-bike-shops.mjs --from=/path/to/bikebook.json --gci-from=/path/to/gci.json
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  encodeGeohash,
  getDistanceBetweenGeohashesKm,
  normalizeDirectoryShopName
} from '../src/core/geoPricing.js'
import { formatShardLine, groupShopsIntoShards } from './build-shop-directory.mjs'

const DEFAULT_BIKEBOOK_URL =
  'https://search-api.bikebook.co.uk/v2/Business/SearchBusiness?orderBy=Relevance&postcode=&radius=5000&pageNumber=1&pageSize=2000&location=UK&category=Workshop'
const DEFAULT_GCI_URL =
  'https://cdn.storelocatorwidgets.com/json/985171d7acfc9898987e6d13e3d140b9'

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
  /\bspecialized (leicester|rutland)\b/i,
  /\bgiant store\b/i,
  /^giant\s+/i,
  /\bfettle\b/i,
  /\bthe electric bike shop\b/i,
  /\bhawk cycles\b/i,
  /\bwilco\b/i,
  /\balpine bikes\b/i,
  /\btiso\b/i,
  /\bribble cycles\b/i,
  /\bfully charged\b/i,
  /\bonlinebikes\b/i,
  /^the online cycle shop$/i,
  /-\s*online\s*$/i
]

const STOP_WORDS = new Set([
  'the',
  'and',
  'cycle',
  'cycles',
  'bike',
  'bikes',
  'bicycle',
  'bicycles',
  'shop',
  'workshop',
  'centre',
  'repair',
  'repairs',
  'cic',
  'uk',
  'co',
  't',
  'a'
])

function isChainShop(name) {
  const clean = String(name || '').trim()
  if (!clean) return true
  return CHAIN_NAME_PATTERNS.some((re) => re.test(clean))
}

function cleanShopName(rawName) {
  return String(rawName || '')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&amp;/gi, '&')
    .replace(/&apos;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s*\(\+\s*online\)/gi, '')
    .replace(/\s*\(min\.\s*£\d+\s*order\)/gi, '')
    .replace(/\s*\((?:please\s+add|reseller\s+adds)[^)]*\)/gi, '')
    .replace(/\s*\[reseller[^\]]*\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function stripCoreForMatch(name) {
  return normalizeDirectoryShopName(
    String(name || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\bthe\b/gi, ' ')
  )
}

function significantWords(name) {
  return normalizeDirectoryShopName(name)
    .split(' ')
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w))
}

function parseJsonOrJsonp(rawText) {
  const trimmed = String(rawText || '').trim()
  if (!trimmed) return {}
  if (trimmed.startsWith('slw(')) {
    return JSON.parse(trimmed.slice(4).replace(/\);?\s*$/, ''))
  }
  return JSON.parse(trimmed)
}

async function fetchOrReadJson(url, fromFile) {
  if (fromFile) {
    return parseJsonOrJsonp(fs.readFileSync(path.resolve(fromFile), 'utf8'))
  }
  const res = await fetch(url, {
    headers: { 'User-Agent': 'BikefixDirectoryBuilder/1.0' }
  })
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} fetching ${url}`)
  }
  return parseJsonOrJsonp(await res.text())
}

function isDuplicateEntry(candidate, existing) {
  const distKm = getDistanceBetweenGeohashesKm(candidate.geohash, existing.geohash)
  if (
    candidate.norm === existing.norm &&
    (candidate.geohash.slice(0, 6) === existing.geohash.slice(0, 6) || distKm <= 0.5)
  ) {
    return true
  }
  if (candidate.compact && candidate.compact === existing.compact && distKm <= 1.0) {
    return true
  }
  if (
    distKm <= 0.6 &&
    candidate.core &&
    existing.core &&
    Math.min(candidate.core.length, existing.core.length) >= 4 &&
    (candidate.core === existing.core ||
      candidate.core.startsWith(`${existing.core} `) ||
      existing.core.startsWith(`${candidate.core} `))
  ) {
    return true
  }
  if (distKm <= 0.05) {
    return candidate.words.some((w) => w.length >= 3 && existing.words.includes(w))
  }
  return false
}

function sanitizeMeta(value) {
  return String(value || '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function normalizeWebsite(value) {
  const clean = sanitizeMeta(value)
  if (!clean) return ''
  if (/^https?:\/\//i.test(clean)) return clean
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/.*)?$/i.test(clean)) return `https://${clean}`
  return ''
}

function formatBikebookHours(item) {
  const days = [
    ['Mo', item.mondayOpeningTime, item.mondayClosingTime],
    ['Tu', item.tuesdayOpeningTime, item.tuesdayClosingTime],
    ['We', item.wednesdayOpeningTime, item.wednesdayClosingTime],
    ['Th', item.thursdayOpeningTime, item.thursdayClosingTime],
    ['Fr', item.fridayOpeningTime, item.fridayClosingTime],
    ['Sa', item.saturdayOpeningTime, item.saturdayClosingTime],
    ['Su', item.sundayOpeningTime, item.sundayClosingTime]
  ]
  const fmtTime = (t) => {
    const s = String(t || '').trim()
    const m = s.match(/^(\d{1,2}:\d{2})/)
    return m ? m[1] : ''
  }
  const groups = []
  for (const [abbr, openRaw, closeRaw] of days) {
    const open = fmtTime(openRaw)
    const close = fmtTime(closeRaw)
    if (!open || !close) continue
    const range = `${open}-${close}`
    const prev = groups[groups.length - 1]
    if (prev && prev.range === range) {
      prev.end = abbr
    } else {
      groups.push({ start: abbr, end: abbr, range })
    }
  }
  return groups
    .map((g) => `${g.start === g.end ? g.start : `${g.start}-${g.end}`} ${g.range}`)
    .join('; ')
}

function collectNormalizedCandidates(bikebookRaw, gciRaw) {
  const candidates = []

  const bikebookItems = Array.isArray(bikebookRaw?.data)
    ? bikebookRaw.data
    : Array.isArray(bikebookRaw)
      ? bikebookRaw
      : []
  for (const item of bikebookItems) {
    if (!item || item.disabled) continue
    const isUk = item.isoCountry === 'GBR' || item.country === 'United Kingdom'
    if (!isUk) continue
    candidates.push({
      name: item.displayName,
      lat: Number(item.latitude),
      lng: Number(item.longitude),
      phone: sanitizeMeta(item.contactNumber),
      openingHours: formatBikebookHours(item),
      website: normalizeWebsite(item.website)
    })
  }

  const gciStores = Array.isArray(gciRaw?.stores) ? gciRaw.stores : Array.isArray(gciRaw) ? gciRaw : []
  for (const store of gciStores) {
    if (!store) continue
    const country = String(store.country || '').trim().toUpperCase()
    if (country && country !== 'GB' && country !== 'UK') continue
    candidates.push({
      name: store.name,
      lat: Number(store.data?.map_lat),
      lng: Number(store.data?.map_lng),
      phone: sanitizeMeta(store.data?.phone),
      openingHours: sanitizeMeta(store.data?.hours || store.data?.opening_hours),
      website: normalizeWebsite(store.data?.website)
    })
  }

  return candidates
}

async function main() {
  const fromArg = process.argv.find((a) => a.startsWith('--from='))
  const gciFromArg = process.argv.find((a) => a.startsWith('--gci-from='))
  const skipGci = process.argv.includes('--no-gci')

  const bikebookRaw = await fetchOrReadJson(
    DEFAULT_BIKEBOOK_URL,
    fromArg ? fromArg.slice('--from='.length) : ''
  )
  const gciRaw = skipGci
    ? null
    : await fetchOrReadJson(DEFAULT_GCI_URL, gciFromArg ? gciFromArg.slice('--gci-from='.length) : '')

  const candidates = collectNormalizedCandidates(bikebookRaw, gciRaw)
  const seen = []

  for (const raw of candidates) {
    const name = cleanShopName(raw.name)
    const { lat, lng } = raw
    if (!name || !Number.isFinite(lat) || !Number.isFinite(lng)) continue
    if (lat < 49 || lat > 61 || lng < -9 || lng > 2.5) continue
    if (isChainShop(name)) continue

    const geohash = encodeGeohash(lat, lng, 8)
    const norm = normalizeDirectoryShopName(name)
    if (!norm || !geohash) continue

    const entry = {
      name,
      geohash,
      phone: raw.phone || '',
      openingHours: raw.openingHours || '',
      website: raw.website || '',
      norm,
      compact: norm.replace(/\s+/g, ''),
      core: stripCoreForMatch(name),
      words: significantWords(name)
    }

    const dup = seen.find((existing) => isDuplicateEntry(entry, existing))
    if (dup) {
      if (!dup.phone && entry.phone) dup.phone = entry.phone
      if (!dup.openingHours && entry.openingHours) dup.openingHours = entry.openingHours
      if (!dup.website && entry.website) dup.website = entry.website
      continue
    }
    seen.push(entry)
  }

  seen.sort((a, b) => a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base' }))
  const outputLines = seen.map(({ name, geohash }) => `${geohash} ${name}`)

  const __dirname = path.dirname(fileURLToPath(import.meta.url))
  const outPath = path.resolve(__dirname, '../public/uk-independent-bike-shops.txt')
  fs.writeFileSync(outPath, outputLines.join('\n') + '\n', 'utf8')

  const shardDir = path.resolve(__dirname, '../public/directory')
  const shardMap = groupShopsIntoShards(seen)
  fs.mkdirSync(shardDir, { recursive: true })
  const prefixes = [...shardMap.keys()].sort()
  let withPhone = 0
  let withHours = 0
  let withWebsite = 0
  for (const prefix of prefixes) {
    const list = shardMap.get(prefix)
    for (const s of list) {
      if (s.phone) withPhone += 1
      if (s.openingHours) withHours += 1
      if (s.website) withWebsite += 1
    }
    fs.writeFileSync(
      path.join(shardDir, `${prefix}.tsv`),
      list.map(formatShardLine).filter(Boolean).join('\n') + '\n',
      'utf8'
    )
  }
  fs.writeFileSync(
    path.join(shardDir, 'index.json'),
    `${JSON.stringify({ precision: 3, shards: prefixes }, null, 2)}\n`,
    'utf8'
  )

  console.log(
    `Wrote ${seen.length} UK bike shops (${withPhone} phone, ${withHours} hours, ${withWebsite} website) across ${prefixes.length} shards in ${shardDir}`
  )
}

main().catch((err) => {
  console.error('Failed to build UK bike shops list:', err)
  process.exit(1)
})
