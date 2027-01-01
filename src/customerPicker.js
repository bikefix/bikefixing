function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

export const CUSTOMER_PICKER_GROUP_COUNT = 12
export const CUSTOMER_PICKER_MAX_LEAF_ITEMS = 6

export function getCustomerDisplayName(customer) {
  const raw = String(
    customer?.name || customer?.phone || customer?.email || 'Unnamed Customer'
  )
    .trim()
    .replace(/\s+/g, ' ')
  return raw || 'Unnamed Customer'
}

export function getCustomerSortKey(customer) {
  return getCustomerDisplayName(customer)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
}

function longestCommonPrefixLen(a, b) {
  const len = Math.min(a.length, b.length)
  let i = 0
  while (i < len && a.charCodeAt(i) === b.charCodeAt(i)) {
    i++
  }
  return i
}

function distinguishingPrefixLen(a, b) {
  return longestCommonPrefixLen(a, b) + 1
}

function skipTrailingSpaceLen(str, rawLen) {
  let len = Math.max(1, Math.min(rawLen, str.length))
  while (len < str.length && str[len - 1] === ' ') {
    len++
  }
  return len
}

function extractPrefix(displayName, sortKey, rawLen) {
  const nfcDisplay = String(displayName || '').normalize('NFC')
  const src = nfcDisplay.length === sortKey.length ? nfcDisplay : sortKey
  const len = skipTrailingSpaceLen(src, rawLen)
  let out = src.slice(0, len).trimEnd()
  if (out.length > 0) {
    out = out[0].toUpperCase() + out.slice(1)
  }
  return out
}

function formatGroupLabel(group, prevGroup, nextGroup) {
  const firstKey = group.startKey
  const lastKey = group.endKey
  const firstDisplay = group.firstDisplay
  const lastDisplay = group.lastDisplay
  const prevKey = prevGroup ? prevGroup.endKey : null
  const nextKey = nextGroup ? nextGroup.startKey : null

  const lcpFL = longestCommonPrefixLen(firstKey, lastKey)

  // Show more of the first and last records so the range is clearer
  const MIN_DISPLAY_CHARS = 12

  let startLen =
    prevKey === null
      ? Math.min(MIN_DISPLAY_CHARS, firstKey.length)
      : Math.min(
          Math.max(skipTrailingSpaceLen(firstKey, distinguishingPrefixLen(prevKey, firstKey)), MIN_DISPLAY_CHARS),
          firstKey.length
        )
  let endLen =
    nextKey === null
      ? Math.min(MIN_DISPLAY_CHARS, lastKey.length)
      : Math.min(
          Math.max(skipTrailingSpaceLen(lastKey, distinguishingPrefixLen(lastKey, nextKey)), MIN_DISPLAY_CHARS),
          lastKey.length
        )

  if (startLen <= lcpFL && endLen <= lcpFL) {
    const sharedLen = skipTrailingSpaceLen(firstKey, Math.max(startLen, endLen))
    if (sharedLen <= lcpFL) {
      return extractPrefix(firstDisplay, firstKey, sharedLen)
    }
  }

  if (startLen <= lcpFL) {
    startLen = skipTrailingSpaceLen(firstKey, Math.min(lcpFL + 1, firstKey.length))
  }
  if (endLen <= lcpFL) {
    endLen = skipTrailingSpaceLen(lastKey, Math.min(lcpFL + 1, lastKey.length))
  }

  const startPrefix = extractPrefix(firstDisplay, firstKey, startLen)
  const endPrefix = extractPrefix(lastDisplay, lastKey, endLen)
  if (startPrefix.toLowerCase() === endPrefix.toLowerCase()) {
    return startPrefix
  }
  return `${startPrefix} – ${endPrefix}`
}

function toSortedEntries(customers = []) {
  const safe = Array.isArray(customers) ? customers.filter(Boolean) : []
  const entries = safe.map((customer) => ({
    customer,
    displayName: getCustomerDisplayName(customer),
    sortKey: getCustomerSortKey(customer)
  }))
  entries.sort((a, b) => {
    if (a.sortKey < b.sortKey) return -1
    if (a.sortKey > b.sortKey) return 1
    return String(a.customer?.id || '').localeCompare(String(b.customer?.id || ''))
  })
  return entries
}

function subdivideSortedEntries(sortedEntries, options = {}) {
  const maxBuckets = Math.max(
    2,
    Number.isFinite(Number(options?.groupCount))
      ? Math.floor(Number(options.groupCount))
      : CUSTOMER_PICKER_GROUP_COUNT
  )
  const maxLeafItems = Math.max(
    1,
    Number.isFinite(Number(options?.maxLeafItems))
      ? Math.floor(Number(options.maxLeafItems))
      : CUSTOMER_PICKER_MAX_LEAF_ITEMS
  )
  const selectedCustomerId = String(options?.selectedCustomerId || '')

  const total = sortedEntries.length
  if (total <= maxLeafItems) {
    return {
      isLeaf: true,
      items: sortedEntries.map((e) => e.customer),
      groups: []
    }
  }

  // Group identical normalized keys into atomic runs so identical names are never split across buttons
  const runs = []
  for (let i = 0; i < total; i++) {
    const entry = sortedEntries[i]
    const lastRun = runs[runs.length - 1]
    if (lastRun && lastRun.key === entry.sortKey) {
      lastRun.endIdx = i + 1
      lastRun.count += 1
    } else {
      runs.push({
        key: entry.sortKey,
        displayName: entry.displayName,
        startIdx: i,
        endIdx: i + 1,
        count: 1
      })
    }
  }

  if (runs.length <= 1) {
    return {
      isLeaf: true,
      items: sortedEntries.map((e) => e.customer),
      groups: []
    }
  }

  const bucketCount = Math.min(maxBuckets, runs.length, Math.floor(total / 2))
  if (bucketCount <= 1) {
    return {
      isLeaf: true,
      items: sortedEntries.map((e) => e.customer),
      groups: []
    }
  }

  const cumulative = new Array(runs.length + 1)
  cumulative[0] = 0
  for (let i = 0; i < runs.length; i++) {
    cumulative[i + 1] = cumulative[i] + runs[i].count
  }

  const cuts = [0]
  let prevRun = 0
  for (let b = 0; b < bucketCount - 1; b++) {
    const remainingBuckets = bucketCount - b
    const remainingItems = total - cumulative[prevRun]
    const idealSize = remainingItems / remainingBuckets
    const targetCount = cumulative[prevRun] + idealSize

    const minRun = prevRun + 1
    const maxRun = runs.length - (remainingBuckets - 1)

    if (minRun >= maxRun) {
      cuts.push(minRun)
      prevRun = minRun
      continue
    }

    let closestRun = minRun
    let closestDist = Math.abs(cumulative[minRun] - targetCount)
    for (let r = minRun + 1; r <= maxRun; r++) {
      const dist = Math.abs(cumulative[r] - targetCount)
      if (dist < closestDist) {
        closestDist = dist
        closestRun = r
      }
    }

    const tolerance = Math.max(1, idealSize * 0.25)
    const lowCount = Math.max(cumulative[prevRun] + 1, targetCount - tolerance)
    const highCount = targetCount + tolerance

    let bestRun = -1
    let bestDiffLen = Infinity
    let bestDist = Infinity

    for (let r = minRun; r <= maxRun; r++) {
      const cnt = cumulative[r]
      if (cnt < lowCount || cnt > highCount) continue
      const thisSize = cnt - cumulative[prevRun]
      const restItems = total - cnt
      if (idealSize >= 2 && (thisSize < 2 || restItems < (remainingBuckets - 1) * 2)) {
        continue
      }
      const dLen = distinguishingPrefixLen(runs[r - 1].key, runs[r].key)
      const dist = Math.abs(cnt - targetCount)
      if (dLen < bestDiffLen || (dLen === bestDiffLen && dist < bestDist)) {
        bestDiffLen = dLen
        bestDist = dist
        bestRun = r
      }
    }

    const chosenRun = bestRun !== -1 ? bestRun : closestRun
    cuts.push(chosenRun)
    prevRun = chosenRun
  }
  cuts.push(runs.length)

  const rawGroups = []
  for (let b = 0; b < cuts.length - 1; b++) {
    const firstRun = runs[cuts[b]]
    const lastRun = runs[cuts[b + 1] - 1]
    const slice = sortedEntries.slice(firstRun.startIdx, lastRun.endIdx)
    const items = slice.map((e) => e.customer)
    const hasSelected = Boolean(
      selectedCustomerId && items.some((c) => c && c.id === selectedCustomerId)
    )
    rawGroups.push({
      startKey: firstRun.key,
      endKey: lastRun.key,
      firstDisplay: firstRun.displayName,
      lastDisplay: lastRun.displayName,
      items,
      count: items.length,
      hasSelected
    })
  }

  const groups = rawGroups.map((group, idx) => ({
    label: formatGroupLabel(
      group,
      idx > 0 ? rawGroups[idx - 1] : null,
      idx < rawGroups.length - 1 ? rawGroups[idx + 1] : null
    ),
    startKey: group.startKey,
    endKey: group.endKey,
    items: group.items,
    count: group.count,
    hasSelected: group.hasSelected
  }))

  return {
    isLeaf: false,
    items: [],
    groups
  }
}

export function subdivideCustomersByPrefix(customers, options = {}) {
  const sortedEntries = toSortedEntries(customers)
  return subdivideSortedEntries(sortedEntries, options)
}

function resolveSortedEntriesWithIndex(customers, customerIndex) {
  const entryById = customerIndex?.entryByCustomerId
  if (!entryById || typeof entryById.get !== 'function' || !Array.isArray(customers)) {
    return toSortedEntries(customers)
  }
  const len = customers.length
  const out = new Array(len)
  let prevKey = ''
  let prevId = ''
  for (let i = 0; i < len; i++) {
    const c = customers[i]
    if (!c) return toSortedEntries(customers)
    const entry = entryById.get(c.id)
    if (!entry || typeof entry.sortKey !== 'string') {
      return toSortedEntries(customers)
    }
    const id = String(c.id || '')
    if (i > 0 && (entry.sortKey < prevKey || (entry.sortKey === prevKey && id < prevId))) {
      return toSortedEntries(customers)
    }
    prevKey = entry.sortKey
    prevId = id
    out[i] = {
      customer: c,
      displayName: entry.displayName || getCustomerDisplayName(c),
      sortKey: entry.sortKey
    }
  }
  return out
}

export function resolveCustomerDrillState(customers, drillPath = [], options = {}) {
  const sortedEntries = options?.customerIndex
    ? resolveSortedEntriesWithIndex(customers, options.customerIndex)
    : toSortedEntries(customers)
  const safePath = Array.isArray(drillPath) ? drillPath : []
  const effectivePath = []
  let activeEntries = sortedEntries

  for (let i = 0; i < safePath.length; i++) {
    const step = safePath[i]
    if (!step || typeof step.startKey !== 'string' || typeof step.endKey !== 'string') break
    const nextEntries = activeEntries.filter(
      (entry) => entry.sortKey >= step.startKey && entry.sortKey <= step.endKey
    )
    if (nextEntries.length === 0) break
    activeEntries = nextEntries
    effectivePath.push({
      startKey: step.startKey,
      endKey: step.endKey,
      label: String(step.label || '').trim() || `${step.startKey} – ${step.endKey}`
    })
  }

  const level = subdivideSortedEntries(activeEntries, options)
  return {
    effectivePath,
    activeCount: activeEntries.length,
    totalCount: sortedEntries.length,
    ...level
  }
}

function renderBreadcrumbsHtml(pathSteps) {
  if (!pathSteps.length) return ''
  const parts = [
    '<button type="button" class="part-picker-breadcrumb-btn customer-picker-breadcrumb-btn" data-customer-crumb-depth="-1">All</button>'
  ]
  pathSteps.forEach((step, idx) => {
    const isLast = idx === pathSteps.length - 1
    parts.push(
      '<span class="part-picker-breadcrumb-sep" aria-hidden="true">/</span>',
      `<button type="button" class="part-picker-breadcrumb-btn customer-picker-breadcrumb-btn${isLast ? ' active' : ''}" data-customer-crumb-depth="${idx}"${isLast ? ' aria-current="page"' : ''}>${escapeHtml(step.label)}</button>`
    )
  })
  return `<div class="part-picker-breadcrumbs customer-picker-breadcrumbs" data-testid="customer-picker-breadcrumbs">${parts.join('')}</div>`
}

/**
 * Render customer results with up to 6 balanced alphabetical-prefix drill-down buttons
 * calculated on the fly from the currently matching customers, mirroring partPicker.js.
 */
export function renderGroupedCustomerResultsHtml(matches, renderRow, options = {}) {
  const state = resolveCustomerDrillState(matches, options?.drillPath, options)
  if (state.totalCount === 0) return ''

  const breadcrumbsHtml = renderBreadcrumbsHtml(state.effectivePath)
  const depth = state.effectivePath.length

  if (state.isLeaf) {
    const itemsWrapperClass =
      options?.itemsWrapperClass !== undefined
        ? options.itemsWrapperClass
        : 'customer-picker-item-list'
    const itemsWrapperAttrs =
      options?.itemsWrapperAttrs !== undefined
        ? options.itemsWrapperAttrs
        : 'data-testid="customer-picker-item-grid"'
    const rowsHtml = state.items.map((customer) => renderRow(customer)).join('')
    return `${breadcrumbsHtml}<div class="${escapeHtml(itemsWrapperClass)}" ${itemsWrapperAttrs}>${rowsHtml}</div>`
  }

  const groupButtons = state.groups
    .map((group, idx) => {
      const btnClasses = [
        'part-picker-cat-btn',
        'customer-picker-group-btn',
        group.hasSelected ? 'part-picker-cat-btn-selected' : ''
      ]
        .filter(Boolean)
        .join(' ')
      const countText =
        group.count === 1 ? '1 customer' : `${group.count} customers`
      const countLabel = group.hasSelected ? `${countText} · selected` : countText
      return `
        <button
          type="button"
          class="${btnClasses}"
          data-customer-group-start="${escapeHtml(group.startKey)}"
          data-customer-group-end="${escapeHtml(group.endKey)}"
          data-customer-group-label="${escapeHtml(group.label)}"
          data-customer-prefix="${escapeHtml(group.label)}"
          data-customer-group-idx="${idx}"
          data-tree-depth="${depth}"
          data-testid="customer-picker-group-btn"
        >
          <span class="part-picker-cat-btn-name">${escapeHtml(group.label)}</span>
          <span class="part-picker-cat-btn-count">${escapeHtml(countLabel)}</span>
        </button>
      `
    })
    .join('')

  return `${breadcrumbsHtml}<div class="part-picker-cat-grid customer-picker-group-grid" data-testid="customer-picker-group-grid">${groupButtons}</div>`
}

/**
 * Delegate clicks on customer prefix-group buttons and breadcrumb buttons inside a picker container.
 */
export function bindCustomerPickerNavigation(containerEl, getPath, onSelectPath) {
  if (!containerEl || typeof onSelectPath !== 'function') return
  if (containerEl._customerPickerNavHandler) {
    containerEl.removeEventListener('click', containerEl._customerPickerNavHandler)
  }
  const readCurrentPath = () => {
    const cur = typeof getPath === 'function' ? getPath() : []
    return Array.isArray(cur) ? cur : []
  }
  const handler = (e) => {
    const crumbBtn = e.target?.closest?.('[data-customer-crumb-depth]')
    if (crumbBtn && containerEl.contains(crumbBtn)) {
      const depth = parseInt(crumbBtn.getAttribute('data-customer-crumb-depth') || '-1', 10)
      if (!Number.isFinite(depth) || depth < 0) {
        onSelectPath([])
      } else {
        onSelectPath(readCurrentPath().slice(0, depth + 1))
      }
      return
    }
    const groupBtn = e.target?.closest?.('button[data-customer-group-start]')
    if (groupBtn && containerEl.contains(groupBtn)) {
      const startKey = groupBtn.getAttribute('data-customer-group-start')
      const endKey = groupBtn.getAttribute('data-customer-group-end')
      const label = groupBtn.getAttribute('data-customer-group-label') || ''
      const depth = parseInt(groupBtn.getAttribute('data-tree-depth') || '0', 10)
      if (startKey !== null && endKey !== null) {
        const basePath =
          Number.isFinite(depth) && depth >= 0 ? readCurrentPath().slice(0, depth) : []
        onSelectPath([...basePath, { startKey, endKey, label }])
      }
    }
  }
  containerEl._customerPickerNavHandler = handler
  containerEl.addEventListener('click', handler)
}
