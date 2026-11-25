function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export function partMatchesBikeMake(part, bikeMake) {
  const makeNorm = String(bikeMake || '')
    .trim()
    .toLowerCase()
  if (!makeNorm || makeNorm.length < 2) return 0
  const pMake = String(part?.make || '')
    .trim()
    .toLowerCase()
  if (pMake && (pMake === makeNorm || pMake.includes(makeNorm) || makeNorm.includes(pMake))) {
    return 2
  }
  const text = [part?.title, part?.displayName, part?.model, part?.category]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
  if (text.includes(makeNorm)) {
    return 1
  }
  return 0
}

export function filterPartsList(parts, query, bikeMake = '') {
  const q = String(query || '')
    .trim()
    .toLowerCase()
  const tokens = q ? q.split(/\s+/).filter(Boolean) : []
  const filtered = !tokens.length
    ? [...(parts || [])]
    : (parts || []).filter((p) => {
        const haystack = [
          p.title,
          p.displayName,
          p.make,
          p.model,
          p.category,
          p.supplierPartNo,
          p.supplierId,
          p.barcode,
          p.id
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        return tokens.every((tok) => haystack.includes(tok))
      })
  if (String(bikeMake || '').trim().length >= 2) {
    filtered.sort((a, b) => partMatchesBikeMake(b, bikeMake) - partMatchesBikeMake(a, bikeMake))
  }
  return filtered
}

function splitCategorySegments(rawCategory) {
  return String(rawCategory || '')
    .split(/\s*[-–—]\s*/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function createTreeNode(name, fullPath) {
  return {
    name,
    fullPath,
    children: new Map(),
    items: [],
    totalCount: 0
  }
}

function buildCategoryTree(list, makeLabel, isMakeSection) {
  const root = createTreeNode('', '')

  list.forEach((part) => {
    let segments = splitCategorySegments(part?.category)
    if (isMakeSection && makeLabel) {
      if (
        segments.length === 0 ||
        segments[0].toLowerCase() !== makeLabel.toLowerCase()
      ) {
        segments = [makeLabel, ...segments]
      }
    } else if (segments.length === 0) {
      segments = ['Other']
    }

    let curr = root
    curr.totalCount += 1
    let pathSoFar = ''
    segments.forEach((seg) => {
      const key = seg.toLowerCase()
      pathSoFar = pathSoFar ? `${pathSoFar} - ${seg}` : seg
      if (!curr.children.has(key)) {
        curr.children.set(key, createTreeNode(seg, pathSoFar))
      }
      curr = curr.children.get(key)
      curr.totalCount += 1
    })
    curr.items.push(part)
  })

  return root
}

function collectAllItems(node, out = []) {
  node.items.forEach((item) => out.push(item))
  node.children.forEach((child) => collectAllItems(child, out))
  return out
}

function renderTreeNode(node, isMakeSection, depth, renderRow) {
  if (node.totalCount <= 1) {
    return collectAllItems(node)
      .map((p) => renderRow(p, true))
      .join('')
  }

  // Compress single-child intermediate chains with no direct items (e.g. "Brompton - General")
  let curr = node
  let displayName = node.name
  while (curr.items.length === 0 && curr.children.size === 1) {
    const onlyChild = curr.children.values().next().value
    displayName = `${displayName} - ${onlyChild.name}`
    curr = onlyChild
  }

  const directHtml = curr.items.map((p) => renderRow(p, false)).join('')
  const childrenHtml = Array.from(curr.children.values())
    .map((child) => renderTreeNode(child, isMakeSection, depth + 1, renderRow))
    .join('')

  const groupClasses = [
    'part-picker-group',
    isMakeSection && depth === 0 ? 'part-picker-group-make' : '',
    depth > 0 ? 'part-picker-subgroup' : ''
  ]
    .filter(Boolean)
    .join(' ')

  return `
    <details class="${groupClasses}" data-part-category="${escapeHtml(curr.fullPath)}" data-tree-depth="${depth}">
      <summary class="part-picker-category-header">
        <span class="part-picker-category-name">${escapeHtml(displayName)}</span>
        <span class="part-picker-category-count">(${curr.totalCount})</span>
      </summary>
      <div class="part-picker-group-items">
        ${directHtml}
        ${childrenHtml}
      </div>
    </details>
  `
}

export function renderGroupedPartResultsHtml(matches, bikeMake, renderRow) {
  const all = matches || []
  const makeLabel = String(bikeMake || '').trim()
  const makeMatches = []
  const rest = []
  all.forEach((p) => {
    if (partMatchesBikeMake(p, makeLabel) > 0) {
      makeMatches.push(p)
    } else {
      rest.push(p)
    }
  })

  const renderSection = (list, isMakeSection) => {
    if (list.length === 0) return ''
    const root = buildCategoryTree(list, makeLabel, isMakeSection)
    return Array.from(root.children.values())
      .map((child) => renderTreeNode(child, isMakeSection, 0, renderRow))
      .join('')
  }

  return renderSection(makeMatches, true) + renderSection(rest, false)
}
