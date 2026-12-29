#!/usr/bin/env node
/**
 * Audit and repair shop links/phones in the TSV files under public/.
 *
 * TSV format:
 *   <id>\t<name>[\t<phone>[\t<openingHours>[\t<website>]]]
 *
 * Usage:
 *   node scripts/check-directory.mjs              # check, write reports, change nothing
 *   node scripts/check-directory.mjs --fix         # apply safe fixes/removals
 *   node scripts/check-directory.mjs --concurrency 4 --timeout 15000
 *
 * Options:
 *   --fix                 Apply fixes (remove dead URLs/phones, normalize syntax/phones)
 *   --concurrency <n>     Parallel checks (default 6)
 *   --timeout <ms>        Per-request timeout (default 12000)
 *   --retries <n>         Retries for 429/5xx/network errors (default 2)
 *   --follow-redirects    Also update URLs that redirect to another URL on the same domain
 *   --report <path>       Markdown report path (default reports/directory-audit.md)
 *   --missing <path>      Missing/lookup TSV path (default reports/directory-missing.tsv)
 *   --help                Show this help
 *
 * The script removes URLs that return 404/410 with no working root, or whose domain
 * does not resolve. 403/429/5xx/TLS/network failures are reported for manual lookup
 * instead of being deleted.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '..')
const PUBLIC_DIR = path.join(ROOT, 'public')
const DEFAULT_REPORT = path.join(ROOT, 'reports', 'directory-audit.md')
const DEFAULT_MISSING = path.join(ROOT, 'reports', 'directory-missing.tsv')

const args = parseArgs(process.argv.slice(2))
if (args.help) {
  console.log('Usage: node scripts/check-directory.mjs [--fix] [options]')
  console.log('')
  console.log('Audits shop websites and phone numbers in public/**/*.tsv.')
  console.log('Without --fix the TSVs are left untouched and a report is written.')
  console.log('')
  console.log('Options:')
  console.log('  --fix                 Apply safe fixes/removals')
  console.log('  --concurrency <n>     Parallel checks (default 6)')
  console.log('  --timeout <ms>        Per-request timeout (default 12000)')
  console.log('  --retries <n>         Retries for 429/5xx/network errors (default 2)')
  console.log('  --follow-redirects    Update same-domain redirects to the final URL')
  console.log('  --report <path>       Markdown report path')
  console.log('  --missing <path>      Missing/lookup TSV path')
  process.exit(0)
}

const FIX = args.fix
const CONCURRENCY = Math.max(1, Number(args.concurrency) || 6)
const TIMEOUT = Math.max(1000, Number(args.timeout) || 12000)
const RETRIES = Math.max(0, Number(args.retries) || 2)
const FOLLOW_REDIRECTS = Boolean(args.followRedirects)
const REPORT_PATH = path.resolve(ROOT, args.report || DEFAULT_REPORT)
const MISSING_PATH = path.resolve(ROOT, args.missing || DEFAULT_MISSING)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const urlCache = new Map()

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const FREE_EMAIL_DOMAINS = [
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'yahoo.com',
  'mail.com',
  'icloud.com',
  'aol.com',
]

function parseArgs(argv) {
  const out = {
    fix: false,
    followRedirects: false,
    concurrency: 6,
    timeout: 12000,
    retries: 2,
    report: null,
    missing: null,
    help: false,
  }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--fix') out.fix = true
    else if (arg === '--follow-redirects') out.followRedirects = true
    else if (arg === '--help' || arg === '-h') out.help = true
    else if (arg === '--concurrency') out.concurrency = argv[++i]
    else if (arg.startsWith('--concurrency=')) out.concurrency = arg.split('=')[1]
    else if (arg === '--timeout') out.timeout = argv[++i]
    else if (arg.startsWith('--timeout=')) out.timeout = arg.split('=')[1]
    else if (arg === '--retries') out.retries = argv[++i]
    else if (arg.startsWith('--retries=')) out.retries = arg.split('=')[1]
    else if (arg === '--report') out.report = argv[++i]
    else if (arg.startsWith('--report=')) out.report = arg.split('=')[1]
    else if (arg === '--missing') out.missing = argv[++i]
    else if (arg.startsWith('--missing=')) out.missing = arg.split('=')[1]
    else {
      console.error(`Unknown argument: ${arg}`)
      process.exit(1)
    }
  }
  return out
}

function walkTsvFiles(dir) {
  const results = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) results.push(...walkTsvFiles(full))
    else if (entry.isFile() && entry.name.endsWith('.tsv')) results.push(full)
  }
  return results
}

function splitLines(content) {
  const trailingNewline = content.endsWith('\n')
  const lines = content.split('\n')
  if (trailingNewline) lines.pop()
  return { lines, trailingNewline }
}

function looksLikePhone(value) {
  const text = (value || '').trim()
  if (!text || /^https?:\/\//i.test(text)) return false
  if (/[A-Za-z]/.test(text)) return false
  const digits = text.replace(/\D/g, '')
  return digits.length >= 9 && digits.length <= 15
}

function parseRow(cols) {
  const row = {
    id: cols[0] || '',
    name: cols[1] || '',
    phone: '',
    hours: '',
    url: '',
    phoneIndex: -1,
    hoursIndex: -1,
    urlIndex: -1,
  }

  const last = (cols[cols.length - 1] || '').trim()
  if (/^https?:\/\//i.test(last)) row.urlIndex = cols.length - 1

  if (row.urlIndex === 2) {
    // id, name, url
  } else if (row.urlIndex === 3) {
    if (looksLikePhone(cols[2])) {
      row.phoneIndex = 2
      row.phone = cols[2] || ''
    } else {
      row.hoursIndex = 2
      row.hours = cols[2] || ''
    }
  } else if (row.urlIndex === 4) {
    row.phoneIndex = 2
    row.phone = cols[2] || ''
    row.hoursIndex = 3
    row.hours = cols[3] || ''
  } else if (cols.length >= 4) {
    row.phoneIndex = 2
    row.phone = cols[2] || ''
    row.hoursIndex = 3
    row.hours = cols[3] || ''
  } else if (cols.length === 3) {
    if (looksLikePhone(cols[2])) {
      row.phoneIndex = 2
      row.phone = cols[2]
    } else {
      row.hoursIndex = 2
      row.hours = cols[2]
    }
  }

  if (row.urlIndex >= 0) row.url = cols[row.urlIndex] || ''

  return row
}

function isPlaceholderUrl(value) {
  const text = value.trim()
  if (/^https?:\/\/(n\/a|na|none|null|tbd|under construction|at present)(\/|$)/i.test(text)) return true
  if (/^https?:\/\/\s*\S*\s*-?\s*(at present|under construction)\s*$/i.test(text)) return true
  if (!/^https?:\/\//i.test(text)) {
    return /(^|\/)(n\/a|na|none|null|tbd|under construction|at present)(\/|$)/i.test(text)
  }
  return false
}

function normalizeUrlInput(raw) {
  const original = raw.trim()
  if (!original) return { value: '', status: 'empty' }
  if (isPlaceholderUrl(original)) return { value: '', status: 'placeholder' }

  let value = original
  let changed = false

  if (/^[^/@\s]+@[^/@\s]+$/.test(value)) {
    return { value: '', status: 'email', note: 'email address instead of a website' }
  }

  const cleaned = value.replace(/^[(\["']+/, '').replace(/[)\]"']+$/, '')
  if (cleaned !== value) {
    value = cleaned
    changed = true
  }

  const duplicateSchemes = [
    [/^https?:\/\/https?:\/\/*/i, 'https://'],
    [/^https?:\/\/https?:-?\/*/i, 'https://'],
    [/^https?:\/\/https?:\s*/i, 'https://'],
  ]
  for (const [pattern, replacement] of duplicateSchemes) {
    const next = value.replace(pattern, replacement)
    if (next !== value) {
      value = next
      changed = true
    }
  }

  value = value.replace(/^https?:\/\/[\]]+/i, 'https://')

  if (/\s+(?:and|\/|[-–—])\s+/i.test(value) || /\s\(|\)\s/.test(value)) {
    return { value: '', status: 'multiple', note: 'more than one URL in the field' }
  }

  if (/\s/.test(value)) {
    const noSpaces = value.replace(/\s+/g, '')
    if (/^https?:\/\/[^\s]+$/i.test(noSpaces)) {
      value = noSpaces
      changed = true
    } else {
      const first = value.match(/^(https?:\/\/[^\s]+)/i)
      if (first) {
        value = first[1]
        changed = true
      } else {
        return { value: '', status: 'invalid', note: 'unparseable URL' }
      }
    }
  }

  if (!/^https?:\/\//i.test(value)) {
    if (/^[a-z0-9][a-z0-9-]*(\.[a-z0-9-]+)+(:\d+)?(\/.*)?$/i.test(value)) {
      value = `https://${value}`
      changed = true
    } else {
      return { value: '', status: 'invalid', note: 'missing scheme' }
    }
  }

  const emailUser = original.match(/^https?:\/\/([^/@]+)@([^/:#]+)/i)
  if (
    emailUser &&
    !emailUser[1].includes('.') &&
    FREE_EMAIL_DOMAINS.some((domain) => emailUser[2].toLowerCase().endsWith(domain))
  ) {
    return { value: '', status: 'email', note: 'email address instead of a website' }
  }

  value = value.replace(/^(\w+:\/\/)[^\/@]*@/, '$1')

  let url
  try {
    url = new URL(value)
  } catch {
    return { value: '', status: 'invalid', note: 'invalid URL' }
  }

  let hostChanged = false
  let hostname = url.hostname.replace(/\.$/, '')
  if (hostname !== url.hostname) {
    url.hostname = hostname
    hostChanged = true
  }
  if (hostname.startsWith('wwww.')) {
    url.hostname = `www.${hostname.slice(4)}`
    hostChanged = true
  } else if (hostname.startsWith('ww.')) {
    url.hostname = `www.${hostname.slice(3)}`
    hostChanged = true
  }
  if (hostname.endsWith('-')) {
    url.hostname = hostname.slice(0, -1)
    hostChanged = true
  }
  if (hostChanged) {
    value = url.toString()
    changed = true
  }

  return { value, status: 'ok', changed }
}

function registrableDomain(hostname) {
  const host = (hostname || '').toLowerCase().replace(/^www\./, '')
  const parts = host.split('.')
  if (parts.length <= 1) return host
  const twoLevelSuffixes = new Set([
    'co.uk',
    'org.uk',
    'ac.uk',
    'gov.uk',
    'me.uk',
    'ltd.uk',
    'plc.uk',
    'com.au',
    'net.au',
    'org.au',
    'co.nz',
    'org.nz',
    'co.jp',
    'org.jp',
    'com.br',
    'com.cn',
    'co.in',
    'org.il',
  ])
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`
  if (twoLevelSuffixes.has(lastTwo) && parts.length > 2) {
    return `${parts[parts.length - 3]}.${lastTwo}`
  }
  return lastTwo
}

async function fetchStatus(url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT)
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': USER_AGENT,
        accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'accept-language': 'en-GB,en;q=0.9',
      },
    })
    return { status: response.status, final: response.url }
  } catch (error) {
    return { status: 0, error: error.cause?.code || error.message }
  } finally {
    clearTimeout(timer)
  }
}

async function checkUrl(url) {
  if (urlCache.has(url)) return urlCache.get(url)

  let result = await fetchStatus(url)
  const retryable =
    result.status === 429 ||
    (result.status >= 500 && result.status < 600) ||
    (result.status === 0 && !/(CERT|SSL|TLS|NOTFOUND|EAI_AGAIN)/i.test(result.error || ''))

  if (retryable && RETRIES > 0) {
    await sleep(800)
    result = await fetchStatus(url)
    if (
      result.status === 429 ||
      (result.status >= 500 && result.status < 600) ||
      result.status === 0
    ) {
      await sleep(1500)
      result = await fetchStatus(url)
    }
  }

  urlCache.set(url, result)
  return result
}

function classify(result) {
  if (result.status >= 200 && result.status < 300) return 'ok'
  if (result.status === 404 || result.status === 410) return 'dead'
  if (result.status === 401 || result.status === 403 || result.status === 407 || result.status === 429) {
    return 'unverified'
  }
  if (result.status >= 500) return 'unverified'
  if (result.status === 0) {
    const error = result.error || ''
    if (/ENOTFOUND|EAI_AGAIN/i.test(error)) return 'dns'
    if (/CERT|SSL|TLS/i.test(error)) return 'tls'
    return 'network'
  }
  return 'unverified'
}

async function isParked(url) {
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(TIMEOUT),
      headers: { 'user-agent': USER_AGENT, accept: 'text/html,*/*;q=0.8' },
    })
    const html = await response.text()
    return /domain (is )?(for sale|parked)|parked domain|this domain may be for sale|buy this domain|atom\.com|hugedomains|expireddomains/i.test(
      html,
    )
  } catch {
    return false
  }
}

async function resolveRoot(url) {
  let parsed
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const root = `${parsed.origin}/`
  const result = await checkUrl(root)
  if (result.status !== 200) return null
  if (await isParked(root)) return null
  return root
}

function addIssue(context, type, severity, field, value, note, action = 'review') {
  context.issues.push({
    type,
    severity,
    file: context.file,
    line: context.line,
    id: context.row.id,
    name: context.row.name,
    field,
    value,
    note,
    action,
    row: context.row,
  })
}

function addAction(context, type, field, before, after, note) {
  context.actions.push({
    type,
    file: context.file,
    line: context.line,
    id: context.row.id,
    name: context.row.name,
    field,
    before,
    after: after || '',
    note,
    row: context.row,
  })
}

async function resolveUrl(context, row) {
  const raw = row.url
  if (!raw) {
    addIssue(context, 'url-missing', 'warning', 'url', '', 'no website listed', 'add')
    return
  }

  const normalized = normalizeUrlInput(raw)
  if (normalized.status === 'placeholder') {
    addIssue(context, 'url-missing', 'warning', 'url', raw, 'placeholder value, not a live website', 'add')
    return
  }
  if (normalized.status === 'email' || normalized.status === 'multiple' || normalized.status === 'invalid') {
    addIssue(context, 'url-invalid', 'error', 'url', raw, normalized.note || 'invalid URL', 'review')
    return
  }

  let url = raw
  let usedNormalized = false

  if (normalized.changed) {
    const candidate = await checkUrl(normalized.value)
    if (classify(candidate) === 'ok') {
      url = normalized.value
      usedNormalized = true
    } else {
      const original = await checkUrl(raw)
      const originalClass = classify(original)
      if (originalClass === 'ok') {
        url = raw
      } else if (originalClass === 'dead' || originalClass === 'dns') {
        url = normalized.value
        usedNormalized = true
      }
    }
  }

  const result = await checkUrl(url)
  const status = classify(result)

  if (status === 'dead') {
    const root = await resolveRoot(url)
    if (root) {
      addAction(context, 'url-root', 'url', url, root, 'path returned 404/410; root URL responds')
      if (FIX) row.newUrl = root
      return
    }
    if (FIX) {
      addAction(context, 'url-removed', 'url', url, '', `${result.status ? `HTTP ${result.status}` : 'domain did not resolve'}; no working root`)
      row.removeUrl = true
      return
    }
    addIssue(
      context,
      'url-dead',
      'error',
      'url',
      url,
      `${result.status ? `HTTP ${result.status}` : 'domain did not resolve'}; no working root`,
      'remove',
    )
    return
  }

  if (status !== 'ok') {
    const detail = result.status ? `HTTP ${result.status}` : result.error || 'request failed'
    addIssue(context, 'url-unverified', 'warning', 'url', url, `${status}: ${detail}`, 'review')
    return
  }

  if (usedNormalized && url !== raw) {
    addAction(context, 'url-fixed', 'url', raw, url, 'normalized URL')
    if (FIX) row.newUrl = url
  }

  if (FOLLOW_REDIRECTS && result.final && result.final !== url) {
    let sameDomain = false
    try {
      sameDomain = registrableDomain(new URL(url).hostname) === registrableDomain(new URL(result.final).hostname)
    } catch {
      sameDomain = false
    }
    if (sameDomain) {
      addAction(context, 'url-redirect', 'url', url, result.final, 'follows redirect to same domain')
      if (FIX) row.newUrl = result.final
    } else {
      addIssue(
        context,
        'url-redirect-domain',
        'warning',
        'url',
        url,
        `redirects to a different domain: ${result.final}`,
        'review',
      )
    }
  }
}

function normalizePhoneNumber(raw) {
  const text = raw.trim()
  if (!text) return { status: 'missing' }
  if (/[A-Za-z]/.test(text.replace(/\+/g, ''))) return { status: 'invalid', reason: 'contains letters' }

  let digits = text.replace(/[\s\-().]/g, '')
  if (digits.startsWith('00')) digits = `+${digits.slice(2)}`

  if (digits.startsWith('+')) {
    if (!/^\d+$/.test(digits.slice(1))) return { status: 'invalid', reason: 'invalid characters' }
    const national = digits.slice(1)
    if (national.startsWith('44') && national.length === 12) return { status: 'ok', e164: `+${national}` }
    return { status: 'invalid', reason: 'not a UK number (expected +44 and 10 digits)' }
  }

  if (digits.startsWith('44') && digits.length === 12) {
    return { status: 'fixed', e164: `+${digits}`, note: 'added +' }
  }

  if (digits.startsWith('0')) {
    if (digits.length === 10 || digits.length === 11) return { status: 'ok', e164: `+44${digits.slice(1)}` }
    if (digits.length > 11) return { status: 'invalid', reason: `too many digits (${digits.length})` }
    return { status: 'invalid', reason: `too few digits (${digits.length})` }
  }

  if (digits.length === 10) {
    return { status: 'fixed', e164: `+44${digits}`, note: 'missing leading 0' }
  }

  return { status: 'invalid', reason: `unexpected length (${digits.length})` }
}

function resolvePhone(context, row) {
  const raw = row.phone
  if (!raw || !raw.trim()) {
    addIssue(context, 'phone-missing', 'warning', 'phone', '', 'no phone number listed', 'add')
    return
  }

  const parts = raw.split(';').map((part) => part.trim()).filter(Boolean)
  const results = parts.map(normalizePhoneNumber)
  const invalid = results.find((result) => result.status === 'invalid')
  if (invalid) {
    if (FIX) {
      addAction(context, 'phone-removed', 'phone', raw, '', invalid.reason)
      row.newPhone = ''
    } else {
      addIssue(context, 'phone-invalid', 'error', 'phone', raw, invalid.reason, 'remove')
    }
    return
  }

  if (results.some((result) => result.status === 'fixed')) {
    const fixed = results.map((result) => result.e164).join('; ')
    addAction(context, 'phone-fixed', 'phone', raw, fixed, 'normalized to E.164')
    if (FIX) row.newPhone = fixed
  }
}

function applyChanges(cols, row) {
  const next = [...cols]
  if (row.removeUrl) {
    if (row.urlIndex === next.length - 1) next.pop()
    else next[row.urlIndex] = ''
  } else if (row.newUrl != null) {
    next[row.urlIndex] = row.newUrl
  }
  if (row.newPhone != null) next[row.phoneIndex] = row.newPhone
  return next
}

function formatTable(headers, rows) {
  const allRows = [headers, ...rows]
  const widths = headers.map((_, index) => Math.max(...allRows.map((row) => String(row[index] ?? '').length)))
  const render = (row) => `| ${row.map((cell, index) => String(cell ?? '').padEnd(widths[index])).join(' | ')} |`
  return [render(headers), `| ${widths.map((width) => '-'.repeat(width)).join(' | ')} |`, ...allRows.slice(1).map(render)].join('\n')
}

const mdEscape = (value) => String(value ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ')

function writeReports(context) {
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true })
  fs.mkdirSync(path.dirname(MISSING_PATH), { recursive: true })

  const byType = (type) => context.issues.filter((entry) => entry.type === type)
  const missingUrl = byType('url-missing')
  const missingPhone = byType('phone-missing')
  const invalidUrl = byType('url-invalid')
  const unverifiedUrl = byType('url-unverified')
  const redirectDomain = byType('url-redirect-domain')
  const invalidPhone = byType('phone-invalid')
  const deadUrl = byType('url-dead')

  const missingUrlWithPhone = missingUrl.filter((entry) => entry.row.phone)
  const missingPhoneWithUrl = missingPhone.filter((entry) => entry.row.url)

  const missingEntries = [
    ...missingUrlWithPhone,
    ...missingPhoneWithUrl,
    ...invalidUrl,
    ...unverifiedUrl,
    ...redirectDomain,
    ...invalidPhone,
    ...(FIX ? [] : deadUrl),
  ]

  const merged = new Map()
  const addMissing = (entry) => {
    const key = `${entry.file}:${entry.line}`
    if (!merged.has(key)) {
      merged.set(key, { ...entry, issues: [entry.type], actions: [entry.action] })
    } else {
      const existing = merged.get(key)
      existing.issues.push(entry.type)
      existing.actions.push(entry.action)
    }
  }

  for (const entry of missingEntries) addMissing(entry)

  const noContactTasks = context.tasks.filter((task) => !task.row.phone && !task.row.url)
  for (const task of noContactTasks) {
    addMissing({
      file: task.file,
      line: task.index + 1,
      row: task.row,
      type: 'no-contact',
      action: 'add',
      field: '',
      value: '',
      note: 'no website or phone number',
    })
  }

  const tsvRows = [...merged.values()].map((entry) => {
    const row = entry.row
    return [
      path.relative(ROOT, entry.file),
      entry.line,
      entry.id,
      entry.name,
      row.phone,
      row.hours,
      row.url,
      [...new Set(entry.issues)].join('; '),
      [...new Set(entry.actions)].join('; '),
    ]
  })

  fs.writeFileSync(
    MISSING_PATH,
    `${['file', 'line', 'id', 'name', 'phone', 'hours', 'url', 'issues', 'action'].join('\t')}\n${tsvRows
      .map((row) => row.map((cell) => String(cell ?? '').replace(/[\t\n\r]/g, ' ')).join('\t'))
      .join('\n')}\n`,
  )

  const actionRows = context.actions.map((entry) => [
    path.relative(ROOT, entry.file),
    entry.line,
    entry.id,
    entry.name,
    entry.field,
    entry.before,
    entry.after || '(removed)',
    entry.note,
  ])

  const issueRows = (entries) =>
    entries.map((entry) => [
      path.relative(ROOT, entry.file),
      entry.line,
      entry.id,
      entry.name,
      entry.field,
      entry.value,
      entry.note,
      entry.action,
    ])

  const sections = []
  sections.push('# Directory audit\n')
  sections.push(`Generated: ${new Date().toISOString()}  `)
  sections.push(`Mode: ${FIX ? 'fix (changes applied)' : 'check (no changes written)'}  `)
  sections.push(`Files scanned: ${context.fileCount}  `)
  sections.push(`Rows scanned: ${context.rowCount}\n`)

  sections.push('## Summary\n')
  sections.push(
    formatTable(
      ['Item', 'Count'],
      [
        ['Rows', context.rowCount],
        ['URLs missing / placeholder', missingUrl.length],
        ['URLs missing but have a phone', missingUrlWithPhone.length],
        ['URLs dead (404/410/no DNS)', deadUrl.length],
        ['URLs unverified (403/429/5xx/TLS/network)', unverifiedUrl.length + redirectDomain.length],
        ['URLs invalid (multiple/email/unparseable)', invalidUrl.length],
        ['Phones missing', missingPhone.length],
        ['Phones missing but have a website', missingPhoneWithUrl.length],
        ['Phones invalid', invalidPhone.length],
        ['URL changes/removals', context.actions.filter((entry) => entry.field === 'url').length],
        ['Phone changes/removals', context.actions.filter((entry) => entry.field === 'phone').length],
      ],
    ),
  )
  sections.push('')

  if (context.actions.length) {
    sections.push('## Changes\n')
    sections.push(
      FIX
        ? 'The following changes were applied to the TSV files.\n'
        : 'Run with `--fix` to apply these safe changes.\n',
    )
    sections.push(
      formatTable(
        ['File', 'Line', 'ID', 'Name', 'Field', 'Before', 'After', 'Note'],
        actionRows.map((row) => row.map(mdEscape)),
      ),
    )
    sections.push('')
  }

  sections.push('## Needs lookup\n')

  const pushSection = (title, entries, emptyMessage) => {
    sections.push(`### ${title} (${entries.length})\n`)
    if (!entries.length) {
      sections.push(`${emptyMessage}\n`)
      return
    }
    sections.push(
      formatTable(
        ['File', 'Line', 'ID', 'Name', 'Field', 'Value', 'Note', 'Action'],
        issueRows(entries).map((row) => row.map(mdEscape)),
      ),
    )
    sections.push('')
  }

  pushSection(
    'Missing website (has a phone)',
    missingUrlWithPhone,
    'No missing websites.',
  )
  pushSection(
    'Missing phone (has a website)',
    missingPhoneWithUrl,
    'No missing phone numbers.',
  )
  pushSection('Dead websites (not removed in check mode)', deadUrl, 'No dead websites.')
  pushSection('Invalid websites (could not be fixed automatically)', invalidUrl, 'No invalid websites.')
  pushSection('Unverified websites (blocked/timeout/server error)', unverifiedUrl, 'No unverified websites.')
  pushSection('Websites redirecting to a different domain', redirectDomain, 'No cross-domain redirects.')
  pushSection('Invalid phone numbers (not removed in check mode)', invalidPhone, 'No invalid phone numbers.')

  sections.push('## Rows with no contact info\n')
  sections.push(
    `${noContactTasks.length} rows have neither a website nor a phone number. They are included in ${path.relative(ROOT, MISSING_PATH)} as "no-contact" rows.\n`,
  )

  fs.writeFileSync(REPORT_PATH, `${sections.join('\n')}\n`)
}

async function processTask(task, context) {
  const contextForTask = { file: task.file, line: task.index + 1, row: task.row, actions: context.actions, issues: context.issues }
  await resolveUrl(contextForTask, task.row)
  resolvePhone(contextForTask, task.row)

  const next = applyChanges(task.cols, task.row)
  task.next = next
  task.changed = next.join('\t') !== task.line
}

async function main() {
  const files = walkTsvFiles(PUBLIC_DIR).sort()
  const context = {
    fileCount: files.length,
    rowCount: 0,
    actions: [],
    issues: [],
    tasks: [],
    files: [],
  }

  for (const file of files) {
    const content = fs.readFileSync(file, 'utf8')
    const { lines, trailingNewline } = splitLines(content)
    context.files.push({ file, lines, trailingNewline })

    lines.forEach((line, index) => {
      if (!line.trim()) return
      context.rowCount += 1
      const cols = line.split('\t')
      const row = parseRow(cols)
      context.tasks.push({ file, lines, index, line, cols, row, trailingNewline })
    })
  }

  let cursor = 0
  async function worker() {
    while (cursor < context.tasks.length) {
      const task = context.tasks[cursor]
      cursor += 1
      await processTask(task, context)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, worker))

  if (FIX) {
    for (const file of context.files) {
      let changed = false
      for (const task of context.tasks) {
        if (task.file !== file.file || !task.changed) continue
        file.lines[task.index] = task.next.join('\t')
        changed = true
      }
      if (changed) {
        fs.writeFileSync(file.file, `${file.lines.join('\n')}${file.trailingNewline ? '\n' : ''}`)
      }
    }
  }

  writeReports(context)

  const byType = (type) => context.issues.filter((entry) => entry.type === type)
  const dead = byType('url-dead').length
  const unverified = byType('url-unverified').length + byType('url-redirect-domain').length
  const invalidUrl = byType('url-invalid').length
  const missingUrl = byType('url-missing').length
  const invalidPhone = byType('phone-invalid').length
  const missingPhone = byType('phone-missing').length

  console.log(`Scanned ${context.fileCount} TSV files, ${context.rowCount} rows.`)
  console.log(`URLs: ${missingUrl} missing, ${dead} dead, ${unverified} unverified, ${invalidUrl} invalid.`)
  console.log(`Phones: ${missingPhone} missing, ${invalidPhone} invalid.`)
  console.log(`Changes: ${context.actions.length}.`)
  console.log(`Report: ${path.relative(ROOT, REPORT_PATH)}`)
  console.log(`Missing list: ${path.relative(ROOT, MISSING_PATH)}`)
  if (!FIX) console.log('No files were modified. Re-run with --fix to apply safe changes.')
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})