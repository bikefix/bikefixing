#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)
const ROOT = path.resolve(__dirname, '..')
const DEFAULT_CSV_PATH = path.join(ROOT, 'src', 'i18n', 'translations.csv')
const DEFAULT_OUT_DIR = path.join(ROOT, 'src', 'i18n', 'locales')

/**
 * RFC 4180 CSV parser supporting quoted fields, embedded commas, escaped quotes (""),
 * and embedded newlines.
 *
 * @param {string} input
 * @returns {string[][]}
 */
export function parseCsv(input) {
  const text = String(input || '').replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }

  if (inQuotes) {
    throw new Error('Malformed CSV: unclosed quoted field')
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field)
    rows.push(row)
  }

  return rows.filter((r) => r.some((cell) => cell.trim() !== ''))
}

/**
 * Extract `{{variable}}` placeholder names from a translation string.
 *
 * @param {string} value
 * @returns {string[]}
 */
export function extractPlaceholders(value) {
  const matches = new Set()
  const re = /\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g
  let m
  while ((m = re.exec(String(value || ''))) !== null) {
    matches.add(m[1])
  }
  return [...matches].sort()
}

/**
 * Compile CSV text into `{ locales: Record<string, Record<string, string>>, warnings: string[] }`.
 *
 * @param {string} csvText
 */
export function compileTranslations(csvText) {
  const rows = parseCsv(csvText)
  if (rows.length < 2) {
    throw new Error('translations.csv must contain a header row and at least one entry')
  }

  const header = rows[0].map((col) => col.trim())
  if (header[0] !== 'key') {
    throw new Error(`First CSV column must be "key", got "${header[0] || ''}"`)
  }
  const langs = header.slice(1).filter(Boolean)
  if (!langs.includes('en')) {
    throw new Error('translations.csv must include an "en" column')
  }

  const locales = {}
  for (const lang of langs) {
    locales[lang] = {}
  }

  const seenKeys = new Set()
  const warnings = []

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r]
    const lineNum = r + 1
    const key = String(row[0] || '').trim()
    if (!key || key.startsWith('#')) continue
    if (seenKeys.has(key)) {
      throw new Error(`Duplicate translation key "${key}" at row ${lineNum}`)
    }
    seenKeys.add(key)

    const enIdx = header.indexOf('en')
    const enValue = row[enIdx] ?? ''
    if (!enValue.trim()) {
      throw new Error(`Missing English ("en") text for key "${key}" at row ${lineNum}`)
    }
    const enVars = extractPlaceholders(enValue)

    for (const lang of langs) {
      const colIdx = header.indexOf(lang)
      const val = row[colIdx] ?? ''
      if (!val.trim()) {
        if (lang !== 'en') {
          warnings.push(`Missing "${lang}" translation for "${key}" (will fall back to en)`)
        }
        continue
      }
      if (lang !== 'en') {
        const langVars = extractPlaceholders(val)
        const unknownVars = langVars.filter((v) => !enVars.includes(v))
        if (unknownVars.length > 0) {
          throw new Error(
            `Unknown placeholder(s) ${unknownVars.map((v) => `{{${v}}}`).join(', ')} in "${lang}" for key "${key}" at row ${lineNum}`
          )
        }
      }
      locales[lang][key] = val
    }
  }

  return { locales, langs, warnings }
}

export function buildI18nFiles(csvPath = DEFAULT_CSV_PATH, outDir = DEFAULT_OUT_DIR) {
  const csvText = fs.readFileSync(csvPath, 'utf8')
  const { locales, langs, warnings } = compileTranslations(csvText)
  fs.mkdirSync(outDir, { recursive: true })

  for (const lang of langs) {
    const sorted = Object.fromEntries(
      Object.entries(locales[lang]).sort(([a], [b]) => a.localeCompare(b))
    )
    const outPath = path.join(outDir, `${lang}.json`)
    fs.writeFileSync(outPath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8')
  }

  return { langs, warnings, counts: Object.fromEntries(langs.map((l) => [l, Object.keys(locales[l]).length])) }
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename)

if (isDirectRun) {
  const result = buildI18nFiles()
  for (const w of result.warnings) {
    console.warn(`[i18n] warning: ${w}`)
  }
  const summary = result.langs.map((l) => `${l} (${result.counts[l]})`).join(', ')
  console.log(`[i18n] Built locales: ${summary}`)
}
