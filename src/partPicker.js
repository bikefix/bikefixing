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

function renderLevelContents(entries, showCatOnFlatRows, depth, renderRow) {
  const categoryButtons = []
  const flatItemsHtml = []

  entries.forEach(({ node, isMakeSection, isDirectItem, item }) => {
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
    const btnClasses = [
      'part-picker-cat-btn',
      isMakeSection && depth === 0 ? 'part-picker-cat-btn-make' : ''
    ]
      .filter(Boolean)
      .join(' ')

    categoryButtons.push(`
      <button
        type="button"
        class="${btnClasses}"
        data-part-category="${escapeHtml(target.fullPath)}"
        data-tree-depth="${depth}"
      >
        <span class="part-picker-cat-btn-name">${escapeHtml(displayName)}</span>
        <span class="part-picker-cat-btn-count">${target.totalCount} items</span>
      </button>
    `)
  })

  const gridHtml =
    categoryButtons.length > 0
      ? `<div class="part-picker-cat-grid" data-testid="part-picker-cat-grid">${categoryButtons.join('')}</div>`
      : ''

  return gridHtml + flatItemsHtml.join('')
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

  const trees = []
  if (makeMatches.length > 0) {
    trees.push({ root: buildCategoryTree(makeMatches, makeLabel, true), isMakeSection: true })
  }
  if (rest.length > 0) {
    trees.push({ root: buildCategoryTree(rest, makeLabel, false), isMakeSection: false })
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
