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

export function getPartQtyMap(services = []) {
  const counts = new Map()
  ;(services || []).forEach((s) => {
    if (!s || s.type === 'labour' || !s.partId) return
    const qty = Number(s.num) > 0 ? Number(s.num) : 1
    counts.set(s.partId, (counts.get(s.partId) || 0) + qty)
  })
  return counts
}

export function getPartSortWeight(part) {
  if (!part || part.weight === undefined || part.weight === null || part.weight === '') {
    return Infinity
  }
  const num = Number(part.weight)
  return Number.isFinite(num) ? num : Infinity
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
  const hasMake = String(bikeMake || '').trim().length >= 2
  filtered.sort((a, b) => {
    if (hasMake) {
      const makeDiff = partMatchesBikeMake(b, bikeMake) - partMatchesBikeMake(a, bikeMake)
      if (makeDiff !== 0) return makeDiff
    }
    return getPartSortWeight(a) - getPartSortWeight(b)
  })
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
    totalCount: 0,
    selectedQty: 0,
    minWeight: Infinity
  }
}

function getSelectedQtyForPart(qtyByPartId, partId) {
  if (!qtyByPartId || !partId) return 0
  const raw =
    typeof qtyByPartId.get === 'function' ? qtyByPartId.get(partId) : qtyByPartId[partId]
  const num = Number(raw)
  return Number.isFinite(num) && num > 0 ? num : 0
}

function buildCategoryTree(list, makeLabel, isMakeSection, qtyByPartId = null) {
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

    const partWeight = getPartSortWeight(part)
    const partSelectedQty = getSelectedQtyForPart(qtyByPartId, part?.id)
    let curr = root
    curr.totalCount += 1
    curr.selectedQty += partSelectedQty
    if (partWeight < curr.minWeight) curr.minWeight = partWeight
    let pathSoFar = ''
    segments.forEach((seg) => {
      const key = seg.toLowerCase()
      pathSoFar = pathSoFar ? `${pathSoFar} - ${seg}` : seg
      if (!curr.children.has(key)) {
        curr.children.set(key, createTreeNode(seg, pathSoFar))
      }
      curr = curr.children.get(key)
      curr.totalCount += 1
      curr.selectedQty += partSelectedQty
      if (partWeight < curr.minWeight) curr.minWeight = partWeight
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

function findNodeInTree(root, segments) {
  let curr = root
  for (const seg of segments) {
    const child = curr.children.get(seg.toLowerCase())
    if (!child) return null
    curr = child
  }
  return curr
}

function compressSingleChildChain(node) {
  let curr = node
  let displayName = node.name
  while (curr.items.length === 0 && curr.children.size === 1) {
    const onlyChild = curr.children.values().next().value
    displayName = `${displayName} - ${onlyChild.name}`
    curr = onlyChild
  }
  return { node: curr, displayName }
}

function renderBreadcrumbsHtml(segments) {
  if (!segments.length) return ''
  const parts = [
    '<button type="button" class="part-picker-breadcrumb-btn" data-part-cat-path="">All</button>'
  ]
  segments.forEach((seg, idx) => {
    const pathVal = segments.slice(0, idx + 1).join(' - ')
    const isLast = idx === segments.length - 1
    parts.push(
      '<span class="part-picker-breadcrumb-sep" aria-hidden="true">/</span>',
      `<button type="button" class="part-picker-breadcrumb-btn${isLast ? ' active' : ''}" data-part-cat-path="${escapeHtml(pathVal)}"${isLast ? ' aria-current="page"' : ''}>${escapeHtml(seg)}</button>`
    )
  })
  return `<div class="part-picker-breadcrumbs" data-testid="part-picker-breadcrumbs">${parts.join('')}</div>`
}

function getEntryWeight(entry) {
  if (entry.isDirectItem) return getPartSortWeight(entry.item)
  return entry.node?.minWeight ?? Infinity
}

function getEntryLabel(entry) {
  if (entry.isDirectItem) {
    return String(entry.item?.title || entry.item?.displayName || '').toLowerCase()
  }
  return String(entry.node?.name || '').toLowerCase()
}

function renderLevelContents(entries, showCatOnFlatRows, depth, renderRow) {
  const sortedEntries = [...entries].sort((a, b) => {
    const aMake = a.isMakeSection ? 1 : 0
    const bMake = b.isMakeSection ? 1 : 0
    if (aMake !== bMake) return bMake - aMake
    const wa = getEntryWeight(a)
    const wb = getEntryWeight(b)
    if (wa !== wb) return wa - wb
    if (Number.isFinite(wa)) {
      return getEntryLabel(a).localeCompare(getEntryLabel(b))
    }
    return 0
  })

  const categoryButtons = []
  const flatItemsHtml = []

  sortedEntries.forEach(({ node, isMakeSection, isDirectItem, item }) => {
    if (isDirectItem) {
      flatItemsHtml.push(renderRow(item, showCatOnFlatRows))
      return
    }
    if (node.totalCount <= 1) {
      collectAllItems(node).forEach((p) => {
        flatItemsHtml.push(renderRow(p, showCatOnFlatRows))
      })
      return
    }
    const { node: target, displayName } = compressSingleChildChain(node)
    const hasSelected = target.selectedQty > 0
    const btnClasses = [
      'part-picker-cat-btn',
      isMakeSection && depth === 0 ? 'part-picker-cat-btn-make' : '',
      hasSelected ? 'part-picker-cat-btn-selected' : ''
    ]
      .filter(Boolean)
      .join(' ')
    const countLabel = hasSelected
      ? `${target.totalCount} items · ${target.selectedQty} added`
      : `${target.totalCount} items`

    categoryButtons.push(`
      <button
        type="button"
        class="${btnClasses}"
        data-part-category="${escapeHtml(target.fullPath)}"
        data-tree-depth="${depth}"
      >
        <span class="part-picker-cat-btn-name">${escapeHtml(displayName)}</span>
        <span class="part-picker-cat-btn-count">${countLabel}</span>
      </button>
    `)
  })

  const gridHtml =
    categoryButtons.length > 0
      ? `<div class="part-picker-cat-grid" data-testid="part-picker-cat-grid">${categoryButtons.join('')}</div>`
      : ''

  const itemsGridHtml =
    flatItemsHtml.length > 0
      ? `<div class="part-picker-item-grid" data-testid="part-picker-item-grid">${flatItemsHtml.join('')}</div>`
      : ''

  return gridHtml + itemsGridHtml
}

/**
 * Render search/catalogue parts with small wrapping category buttons that drill down
 * to show only the selected category's subcategories and parts.
 */
export function renderGroupedPartResultsHtml(matches, bikeMake, renderRow, options = {}) {
  const all = matches || []
  if (all.length === 0) return ''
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

  const qtyByPartId = options?.qtyByPartId || null
  const trees = []
  if (makeMatches.length > 0) {
    trees.push({
      root: buildCategoryTree(makeMatches, makeLabel, true, qtyByPartId),
      isMakeSection: true
    })
  }
  if (rest.length > 0) {
    trees.push({
      root: buildCategoryTree(rest, makeLabel, false, qtyByPartId),
      isMakeSection: false
    })
  }

  const rawPath = String(options?.catPath || '').trim()
  const segments = rawPath ? splitCategorySegments(rawPath) : []

  if (segments.length > 0) {
    const selectedEntries = []
    trees.forEach(({ root, isMakeSection }) => {
      const target = findNodeInTree(root, segments)
      if (!target) return
      target.children.forEach((child) => {
        selectedEntries.push({ node: child, isMakeSection })
      })
      target.items.forEach((item) => {
        selectedEntries.push({ isDirectItem: true, item, isMakeSection })
      })
    })
    if (selectedEntries.length > 0) {
      return (
        renderBreadcrumbsHtml(segments) +
        renderLevelContents(selectedEntries, false, segments.length, renderRow)
      )
    }
  }

  const rootEntries = []
  trees.forEach(({ root, isMakeSection }) => {
    root.children.forEach((child) => {
      rootEntries.push({ node: child, isMakeSection })
    })
  })
  return renderLevelContents(rootEntries, true, 0, renderRow)
}

/**
 * Delegate clicks on drill-down category buttons and breadcrumb buttons inside a picker container.
 */
export function bindPartPickerNavigation(containerEl, onSelectCatPath) {
  if (!containerEl || typeof onSelectCatPath !== 'function') return
  if (containerEl._partPickerNavHandler) {
    containerEl.removeEventListener('click', containerEl._partPickerNavHandler)
  }
  const handler = (e) => {
    const crumbBtn = e.target?.closest?.('[data-part-cat-path]')
    if (crumbBtn && containerEl.contains(crumbBtn)) {
      onSelectCatPath(crumbBtn.getAttribute('data-part-cat-path') || '')
      return
    }
    const catBtn = e.target?.closest?.('button[data-part-category]')
    if (catBtn && containerEl.contains(catBtn)) {
      onSelectCatPath(catBtn.getAttribute('data-part-category') || '')
    }
  }
  containerEl._partPickerNavHandler = handler
  containerEl.addEventListener('click', handler)
}
