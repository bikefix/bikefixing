/**
 * Zero-dependency HTML -> Markdown converter and XSS-safe Markdown -> HTML renderer
 * for Bike Shop page content.
 *
 * Security guarantee:
 * - `renderSafeMarkdown` HTML-escapes ALL input before applying Markdown syntax,
 *   and strictly allow-lists link/image URL schemes (blocking `javascript:`, `vbscript:`, etc.).
 */

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function decodeHtmlEntities(str) {
  return String(str ?? '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
}

export function isSafeLinkUrl(url) {
  const trimmed = String(url || '').trim()
  if (!trimmed) return false
  if (trimmed.startsWith('/') || trimmed.startsWith('#')) return true
  return /^(https?:|mailto:|tel:)/i.test(trimmed)
}

export function isSafeImageUrl(url) {
  const trimmed = String(url || '').trim()
  if (!trimmed) return false
  if (trimmed.startsWith('/')) return true
  if (/^https?:\/\//i.test(trimmed)) return true
  if (/^data:image\/(jpeg|jpg|png|webp|gif|svg\+xml);base64,/i.test(trimmed)) return true
  return false
}

/**
 * Convert HTML (e.g. from legacy CMS site JSON) into clean, readable Markdown.
 */
export function htmlToMarkdown(html) {
  let str = String(html ?? '')
  if (!str.trim()) return ''

  // Strip dangerous/non-content blocks completely
  str = str.replace(/<(script|style|iframe|object|embed|noscript)[^>]*>[\s\S]*?<\/\1>/gi, '')

  // Normalize line endings
  str = str.replace(/\r\n/g, '\n')

  // Headings h1-h6
  for (let level = 1; level <= 6; level++) {
    const hashes = '#'.repeat(level)
    const re = new RegExp(`<h${level}[^>]*>([\\s\\S]*?)<\\/h${level}>`, 'gi')
    str = str.replace(re, (_, inner) => `\n\n${hashes} ${inner.trim()}\n\n`)
  }

  // Horizontal rules
  str = str.replace(/<hr\s*\/?>/gi, '\n\n---\n\n')

  // Images
  str = str.replace(/<img\b[^>]*>/gi, (tag) => {
    const srcMatch = tag.match(/\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    const altMatch = tag.match(/\balt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i)
    const src = (srcMatch && (srcMatch[1] || srcMatch[2] || srcMatch[3])) || ''
    const alt = (altMatch && (altMatch[1] || altMatch[2] || altMatch[3])) || ''
    if (!isSafeImageUrl(src)) return ''
    return `![${alt.trim()}](${src.trim()})`
  })

  // Links
  str = str.replace(
    /<a\b[^>]*href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))[^>]*>([\s\S]*?)<\/a>/gi,
    (_, h1, h2, h3, label) => {
      const href = (h1 || h2 || h3 || '').trim()
      const cleanLabel = label.replace(/<[^>]+>/g, '').trim() || href
      if (!isSafeLinkUrl(href)) return cleanLabel
      return `[${cleanLabel}](${href})`
    }
  )

  // Blockquotes
  str = str.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
    const lines = inner
      .replace(/<[^>]+>/g, '')
      .trim()
      .split('\n')
      .map((l) => `> ${l.trim()}`)
      .join('\n')
    return `\n\n${lines}\n\n`
  })

  // List items
  str = str.replace(/<li[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => `\n- ${inner.trim()}`)
  str = str.replace(/<\/?(ul|ol)[^>]*>/gi, '\n\n')

  // Inline formatting
  str = str.replace(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `**${inner.trim()}**`)
  str = str.replace(/<(em|i)\b[^>]*>([\s\S]*?)<\/\1>/gi, (_, __, inner) => `*${inner.trim()}*`)
  str = str.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, (_, inner) => `\`${inner.trim()}\``)

  // Line breaks & paragraphs
  str = str.replace(/<br\s*\/?>/gi, '\n')
  str = str.replace(/<\/(p|div|section|article|header|footer)>/gi, '\n\n')
  str = str.replace(/<(p|div|section|article|header|footer)[^>]*>/gi, '')

  // Strip any remaining HTML tags
  str = str.replace(/<[^>]+>/g, '')

  // Decode entities and normalize blank lines
  str = decodeHtmlEntities(str)
  str = str
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return str
}

function renderInlineMarkdown(escapedLine) {
  let out = escapedLine

  // Inline code first (protect contents)
  const codeTokens = []
  out = out.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeTokens.length
    codeTokens.push(`<code>${code}</code>`)
    return `@@CODE_${idx}@@`
  })

  // Images ![alt](src)
  out = out.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (_, alt, rawSrc) => {
    const src = decodeHtmlEntities(rawSrc)
    if (!isSafeImageUrl(src)) return alt
    return `<img src="${escapeHtml(src)}" alt="${alt}" loading="lazy" style="max-width:100%; border-radius:6px;" />`
  })

  // Links [label](href)
  out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, rawHref) => {
    const href = decodeHtmlEntities(rawHref)
    if (!isSafeLinkUrl(href)) return label
    const isExternal = /^https?:\/\//i.test(href)
    const attrs = isExternal ? ' target="_blank" rel="noopener noreferrer"' : ''
    return `<a href="${escapeHtml(href)}"${attrs}>${label}</a>`
  })

  // Bold & italic
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>')

  // Restore inline code
  out = out.replace(/@@CODE_(\d+)@@/g, (_, idx) => codeTokens[Number(idx)] || '')
  return out
}

/**
 * Render Markdown to strictly sanitized HTML (escapes all raw HTML tags).
 */
export function renderSafeMarkdown(markdown) {
  const escaped = escapeHtml(String(markdown ?? '')).replace(/\r\n/g, '\n')
  if (!escaped.trim()) return ''

  const lines = escaped.split('\n')
  const htmlParts = []
  let inUl = false
  let inOl = false
  let paraLines = []

  const flushParagraph = () => {
    if (paraLines.length === 0) return
    htmlParts.push(`<p>${paraLines.map(renderInlineMarkdown).join('<br />')}</p>`)
    paraLines = []
  }

  const closeLists = () => {
    if (inUl) {
      htmlParts.push('</ul>')
      inUl = false
    }
    if (inOl) {
      htmlParts.push('</ol>')
      inOl = false
    }
  }

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) {
      flushParagraph()
      closeLists()
      continue
    }

    if (/^---+$/.test(line)) {
      flushParagraph()
      closeLists()
      htmlParts.push('<hr />')
      continue
    }

    const headingMatch = line.match(/^(#{1,6})\s+(.+)$/)
    if (headingMatch) {
      flushParagraph()
      closeLists()
      const level = headingMatch[1].length
      htmlParts.push(`<h${level}>${renderInlineMarkdown(headingMatch[2])}</h${level}>`)
      continue
    }

    const bqMatch = line.match(/^&gt;\s?(.*)$/)
    if (bqMatch) {
      flushParagraph()
      closeLists()
      htmlParts.push(`<blockquote>${renderInlineMarkdown(bqMatch[1])}</blockquote>`)
      continue
    }

    const ulMatch = line.match(/^[-*]\s+(.+)$/)
    if (ulMatch) {
      flushParagraph()
      if (inOl) {
        htmlParts.push('</ol>')
        inOl = false
      }
      if (!inUl) {
        htmlParts.push('<ul>')
        inUl = true
      }
      htmlParts.push(`<li>${renderInlineMarkdown(ulMatch[1])}</li>`)
      continue
    }

    const olMatch = line.match(/^\d+\.\s+(.+)$/)
    if (olMatch) {
      flushParagraph()
      if (inUl) {
        htmlParts.push('</ul>')
        inUl = false
      }
      if (!inOl) {
        htmlParts.push('<ol>')
        inOl = true
      }
      htmlParts.push(`<li>${renderInlineMarkdown(olMatch[1])}</li>`)
      continue
    }

    closeLists()
    paraLines.push(line)
  }

  flushParagraph()
  closeLists()
  return htmlParts.join('\n')
}

/**
 * Returns true when `text` contains active Markdown formatting syntax (headings, lists,
 * quotes, rules, emphasis, inline code, links, or images) rather than plain text.
 */
export function hasMarkdownFormatting(text) {
  const str = String(text ?? '')
  if (!str.trim()) return false
  const rendered = renderSafeMarkdown(str)
  return /<(?:strong|em|code|a|img|h[1-6]|ul|ol|li|blockquote|hr)\b/i.test(rendered)
}
