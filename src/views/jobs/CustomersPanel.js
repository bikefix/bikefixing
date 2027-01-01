import localFirst, { getStatus } from '../../localFirst.js'
import {
  getCustomerDisplayName,
  getCustomerSortKey,
  renderGroupedCustomerResultsHtml,
  bindCustomerPickerNavigation
} from '../../customerPicker.js'
import { escapeAttr, escapeHtml } from '../viewUtils.js'
import { t } from '../../i18n/index.js'

export const DEFAULT_VISIBLE_CUSTOMERS_LIMIT = 40
const CUSTOMERS_SEARCH_DEBOUNCE_MS = 100

const HEX_COLOR_RE = /^#[0-9a-f]{3,8}$/i
const PHONE_QUERY_RE = /^[\d\s\-().+]+$/

function appendBikeToHaystack(b) {
  if (!b) return ''
  let out = ''
  if (b.name) out += b.name + ' '
  if (b.displayName) out += b.displayName + ' '
  if (b.make) out += b.make + ' '
  if (b.model) out += b.model + ' '
  if (b.year) out += b.year + ' '
  if (b.bikeType) out += b.bikeType + ' '
  if (b.frameNumber) out += b.frameNumber + ' '
  if (b.notes) out += b.notes + ' '
  if (b.color && !HEX_COLOR_RE.test(String(b.color).trim())) out += b.color + ' '
  if (b.color2 && !HEX_COLOR_RE.test(String(b.color2).trim())) out += b.color2 + ' '
  return out
}

export function formatBikeShortLabel(b) {
  if (!b) return ''
  const makeModel = `${b.make || ''} ${b.model || ''}`.trim()
  return makeModel || String(b.displayName || b.name || b.bikeType || '').trim()
}

function normalizePhone(phone) {
  return localFirst._normalizeCustomerPhone(phone)
}

function normalizeEmail(email) {
  return String(email || '')
    .trim()
    .toLowerCase()
}

function normalizeName(name) {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function appendToMapArray(map, key, item) {
  if (!key) return
  let arr = map.get(key)
  if (!arr) {
    arr = []
    map.set(key, arr)
  }
  arr.push(item)
}

/**
 * Builds an O(C + B + J) lookup and search index for customers, their linked bikes,
 * and their linked jobs. Matches `localFirst._entityMatchesCustomer()` semantics
 * without quadratic scans per customer or per search keystroke.
 */
export function buildCustomerIndex(
  customers = [],
  bikes = localFirst.state?.bikes || [],
  jobs = localFirst.state?.jobs || []
) {
  const safeCustomers = Array.isArray(customers) ? customers : []
  const safeBikes = Array.isArray(bikes) ? bikes : []
  const safeJobs = Array.isArray(jobs) ? jobs : []

  const byId = new Map()
  const byPhone = new Map()
  const byEmail = new Map()
  const byName = new Map()
  const custNormById = new Map()
  const bikesByCustomerId = new Map()
  const jobsByCustomerId = new Map()

  for (let i = 0; i < safeCustomers.length; i++) {
    const c = safeCustomers[i]
    if (!c || !c.id) continue
    byId.set(c.id, c)
    bikesByCustomerId.set(c.id, [])
    jobsByCustomerId.set(c.id, [])
    const cPhone = normalizePhone(c.phone)
    const cEmail = normalizeEmail(c.email)
    const cName = normalizeName(c.name)
    custNormById.set(c.id, { phone: cPhone, email: cEmail, name: cName })
    if (cPhone.length >= 5) appendToMapArray(byPhone, cPhone, c)
    if (cEmail) appendToMapArray(byEmail, cEmail, c)
    if (cName) appendToMapArray(byName, cName, c)
  }

  const indexEntities = (entities, targetMap) => {
    for (let i = 0; i < entities.length; i++) {
      const entity = entities[i]
      if (!entity) continue
      if (entity.customerId) {
        const bucket = targetMap.get(entity.customerId)
        if (bucket) bucket.push(entity)
        continue
      }

      const ePhone = normalizePhone(entity.phone || entity.customer?.phone)
      const eEmail = normalizeEmail(entity.email || entity.customer?.email)
      const eName = normalizeName(entity.customer?.name)
      let matchedIds = null

      const addMatch = (cust) => {
        if (!cust || !cust.id) return
        if (!matchedIds) {
          matchedIds = new Set([cust.id])
          targetMap.get(cust.id)?.push(entity)
        } else if (!matchedIds.has(cust.id)) {
          matchedIds.add(cust.id)
          targetMap.get(cust.id)?.push(entity)
        }
      }

      if (ePhone.length >= 5) {
        const phoneMatches = byPhone.get(ePhone)
        if (phoneMatches) {
          for (let j = 0; j < phoneMatches.length; j++) addMatch(phoneMatches[j])
        }
      }
      if (eEmail) {
        const emailMatches = byEmail.get(eEmail)
        if (emailMatches) {
          for (let j = 0; j < emailMatches.length; j++) addMatch(emailMatches[j])
        }
      }
      if (eName) {
        const nameMatches = byName.get(eName)
        if (nameMatches) {
          for (let j = 0; j < nameMatches.length; j++) {
            const c = nameMatches[j]
            const cNorm = custNormById.get(c.id)
            if (ePhone && cNorm.phone && ePhone !== cNorm.phone) continue
            if (eEmail && cNorm.email && eEmail !== cNorm.email) continue
            addMatch(c)
          }
        }
      }
    }
  }

  indexEntities(safeBikes, bikesByCustomerId)
  indexEntities(safeJobs, jobsByCustomerId)

  const byUpdatedDesc = (a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)
  for (const list of bikesByCustomerId.values()) {
    if (list.length > 1) list.sort(byUpdatedDesc)
  }
  for (const list of jobsByCustomerId.values()) {
    if (list.length > 1) list.sort(byUpdatedDesc)
  }

  const searchEntries = new Array(safeCustomers.length)
  const entryByCustomerId = new Map()
  let entryCount = 0

  for (let i = 0; i < safeCustomers.length; i++) {
    const c = safeCustomers[i]
    if (!c) continue
    const cBikes = bikesByCustomerId.get(c.id) || []
    const cJobs = jobsByCustomerId.get(c.id) || []
    const phoneCompact = custNormById.get(c.id)?.phone ?? normalizePhone(c.phone)
    const landlineCompact = normalizePhone(c.landline)
    let haystack = ''
    if (c.name) haystack += c.name + ' '
    if (c.phone) haystack += c.phone + ' '
    if (phoneCompact) haystack += phoneCompact + ' '
    if (c.landline) haystack += c.landline + ' '
    if (landlineCompact) haystack += landlineCompact + ' '
    if (c.email) haystack += c.email + ' '
    if (c.externalId) haystack += c.externalId + ' '
    if (c.addressLine1) haystack += c.addressLine1 + ' '
    if (c.addressLine2) haystack += c.addressLine2 + ' '
    if (c.town) haystack += c.town + ' '
    if (c.postcode) haystack += c.postcode + ' '
    if (c.notes) haystack += c.notes + ' '
    const indexedBikeIds = cBikes.length > 0 ? new Set() : null
    for (let j = 0; j < cBikes.length; j++) {
      const b = cBikes[j]
      if (b?.id && indexedBikeIds) indexedBikeIds.add(b.id)
      haystack += appendBikeToHaystack(b)
    }
    for (let j = 0; j < cJobs.length; j++) {
      const job = cJobs[j]
      const tb = job?.theBike
      if (tb && (!tb.id || !indexedBikeIds || !indexedBikeIds.has(tb.id))) {
        haystack += appendBikeToHaystack(tb)
      }
    }
    const entry = {
      customer: c,
      displayName: getCustomerDisplayName(c),
      sortKey: getCustomerSortKey(c),
      phoneCompact,
      landlineCompact,
      haystack: haystack.toLowerCase()
    }
    searchEntries[entryCount++] = entry
    if (c.id) entryByCustomerId.set(c.id, entry)
  }
  searchEntries.length = entryCount
  searchEntries.sort((a, b) => {
    if (a.sortKey < b.sortKey) return -1
    if (a.sortKey > b.sortKey) return 1
    const aId = String(a.customer?.id || '')
    const bId = String(b.customer?.id || '')
    return aId < bId ? -1 : aId > bId ? 1 : 0
  })

  return {
    customers: safeCustomers,
    byId,
    bikesByCustomerId,
    jobsByCustomerId,
    searchEntries,
    entryByCustomerId
  }
}

export function filterCustomersList(customers, query = '', customerIndex = null) {
  const safeCustomers = Array.isArray(customers) ? customers : []
  const q = String(query || '').trim().toLowerCase()
  if (!q) return safeCustomers
  const isPurePhoneQuery = PHONE_QUERY_RE.test(q)
  const qCompact = isPurePhoneQuery ? normalizePhone(q) : ''
  const useWholeCompact = isPurePhoneQuery && qCompact.length >= 3
  const tokens = q.split(/\s+/).filter(Boolean)
  const tokenSpecs = tokens.map((tok) => {
    const isPhoneTok = PHONE_QUERY_RE.test(tok)
    const compact = isPhoneTok ? normalizePhone(tok) : ''
    return {
      tok,
      compact: compact.length >= 3 ? compact : ''
    }
  })
  const index = customerIndex || buildCustomerIndex(safeCustomers, localFirst.state?.bikes || [], [])

  const matchesTextAndPhones = (haystack, phoneCompact, landlineCompact) => {
    if (useWholeCompact) {
      if (
        (phoneCompact && phoneCompact.includes(qCompact)) ||
        (landlineCompact && landlineCompact.includes(qCompact))
      ) {
        return true
      }
    }
    if (haystack.includes(q)) return true
    if (tokenSpecs.length <= 1) return false
    for (let t = 0; t < tokenSpecs.length; t++) {
      const spec = tokenSpecs[t]
      const inHaystack = haystack.includes(spec.tok)
      const inPhone =
        spec.compact &&
        ((phoneCompact && phoneCompact.includes(spec.compact)) ||
          (landlineCompact && landlineCompact.includes(spec.compact)))
      if (!inHaystack && !inPhone) return false
    }
    return true
  }

  const matches = []
  const matchesEntry = (entry) =>
    matchesTextAndPhones(entry.haystack, entry.phoneCompact, entry.landlineCompact)

  if (index.customers === safeCustomers) {
    const entries = index.searchEntries
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i]
      if (matchesEntry(entry)) {
        matches.push(entry.customer)
      }
    }
    return matches
  }

  for (let i = 0; i < safeCustomers.length; i++) {
    const c = safeCustomers[i]
    if (!c) continue
    const entry = index.entryByCustomerId.get(c.id)
    if (entry) {
      if (matchesEntry(entry)) {
        matches.push(c)
      }
      continue
    }
    const phoneCompact = normalizePhone(c.phone)
    const landlineCompact = normalizePhone(c.landline)
    const haystack = [
      c.name,
      c.phone,
      phoneCompact,
      c.landline,
      landlineCompact,
      c.email,
      c.addressLine1,
      c.addressLine2,
      c.town,
      c.postcode,
      c.notes
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    if (matchesTextAndPhones(haystack, phoneCompact, landlineCompact)) {
      matches.push(c)
    }
  }
  return matches
}

export function renderCustomersListHtml({
  customers = [],
  customerSearchQuery = '',
  editingCustomerId = null,
  expandedCustomerId = null,
  customerDrillPath = [],
  customerIndex = null
}) {
  const index = customerIndex || buildCustomerIndex(customers)
  const filtered = filterCustomersList(customers, customerSearchQuery, index)
  const trimmedQuery = String(customerSearchQuery || '').trim()

  if (filtered.length === 0) {
    return `<p class="panel-hint" data-testid="customers-empty-hint">${escapeHtml(
      customers.length === 0
        ? t('customers.empty_list')
        : t('customers.no_match', { query: customerSearchQuery })
    )}</p>`
  }

  const summaryHint = trimmedQuery
    ? `<p class="panel-hint" data-testid="customers-results-summary" style="margin: 10px 0 0;">${filtered.length} match${filtered.length === 1 ? '' : 'es'} for &ldquo;${escapeHtml(trimmedQuery)}&rdquo;.</p>`
    : ''

  const renderCustomerCard = (cust) => {
    const custBikes = index.bikesByCustomerId.get(cust.id) || []
    const custJobs = index.jobsByCustomerId.get(cust.id) || []
    const isEditing = editingCustomerId === cust.id
    const isExpanded = expandedCustomerId === cust.id
    const bikesHint = custBikes
      .slice(0, 2)
      .map(formatBikeShortLabel)
      .filter(Boolean)
      .join(', ')
    return `
        <div class="bike-item-card customer-item-card" data-customer-id="${escapeAttr(cust.id)}" data-testid="customer-card-${escapeAttr(cust.id)}">
          <div class="job-card-header">
            <div class="customer-card-summary">
              <strong class="customer-card-name">${escapeHtml(cust.name || cust.phone || cust.email || t('customers.unnamed'))}</strong>
              ${cust.phone ? `<span class="local-badge">&#128222; ${escapeHtml(cust.phone)}</span>` : ''}
              ${cust.landline && cust.landline !== cust.phone ? `<span class="local-badge">&#9742; ${escapeHtml(cust.landline)}</span>` : ''}
              ${cust.email ? `<span class="local-badge">&#9993; ${escapeHtml(cust.email)}</span>` : ''}
              ${
                cust.addressLine1 || cust.town || cust.postcode
                  ? `<span class="local-badge">&#128205; ${escapeHtml(
                      [cust.addressLine1, cust.town, cust.postcode].filter(Boolean).join(', ')
                    )}</span>`
                  : ''
              }
              <span class="local-badge">${custBikes.length} Bike${custBikes.length === 1 ? '' : 's'}${bikesHint ? ` (${escapeHtml(bikesHint)})` : ''}</span>
              <span class="local-badge">${custJobs.length} Job${custJobs.length === 1 ? '' : 's'}</span>
              ${cust.notes ? `<span class="panel-hint" style="margin:0;">${escapeHtml(cust.notes)}</span>` : ''}
            </div>
            <div class="role-toggle-row">
              <button
                type="button"
                class="btn btn-primary btn-sm"
                data-action="book-in-customer"
                data-customer-id="${escapeAttr(cust.id)}"
                data-testid="btn-book-in-customer-${escapeAttr(cust.id)}"
              >
                ${escapeHtml(t('customers.book_in_btn'))}
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-action="toggle-customer-details"
                data-customer-id="${escapeAttr(cust.id)}"
                data-testid="btn-customer-details-${escapeAttr(cust.id)}"
              >
                ${escapeHtml(t('customers.bikes_and_jobs'))} ${isExpanded ? '&#9650;' : '&#9660;'}
              </button>
              <button
                type="button"
                class="btn btn-secondary btn-sm"
                data-action="edit-customer"
                data-customer-id="${escapeAttr(cust.id)}"
                data-testid="btn-edit-customer-${escapeAttr(cust.id)}"
              >
                ${escapeHtml(isEditing ? t('common.close') : t('bikes.edit_btn'))}
              </button>
              <button
                type="button"
                class="btn btn-text btn-sm"
                data-action="delete-customer"
                data-customer-id="${escapeAttr(cust.id)}"
                data-testid="btn-delete-customer-${escapeAttr(cust.id)}"
              >
                ${escapeHtml(t('common.delete'))}
              </button>
            </div>
          </div>

          ${
            isEditing
              ? `
            <div class="bike-history-drawer" data-testid="edit-customer-form-${escapeAttr(cust.id)}">
              <h4>${escapeHtml(t('customers.edit_heading'))}</h4>
              <div class="form-row-3">
                <label class="form-field">
                  <span>${escapeHtml(t('jobs.create.customer_name'))}</span>
                  <input type="text" id="edit-cust-name-${escapeAttr(cust.id)}" value="${escapeAttr(cust.name || '')}" />
                </label>
                <label class="form-field">
                  <span>${escapeHtml(t('jobs.create.phone_number'))}</span>
                  <input type="tel" id="edit-cust-phone-${escapeAttr(cust.id)}" value="${escapeAttr(cust.phone || '')}" />
                </label>
                <label class="form-field">
                  <span>${escapeHtml(t('common.email'))}</span>
                  <input type="email" id="edit-cust-email-${escapeAttr(cust.id)}" value="${escapeAttr(cust.email || '')}" />
                </label>
              </div>
              <label class="form-field">
                <span>${escapeHtml(t('invoice.notes_heading'))}</span>
                <input type="text" id="edit-cust-notes-${escapeAttr(cust.id)}" value="${escapeAttr(cust.notes || '')}" />
              </label>
              <div class="card-actions" style="padding-top: 4px;">
                <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-customer">${escapeHtml(t('common.cancel'))}</button>
                <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-customer" data-customer-id="${escapeAttr(cust.id)}" data-testid="btn-save-edit-customer-${escapeAttr(cust.id)}">${escapeHtml(t('customers.save_customer'))}</button>
              </div>
            </div>
          `
              : ''
          }

          ${
            isExpanded
              ? `
            <div class="bike-history-drawer" data-testid="customer-details-${escapeAttr(cust.id)}">
              <div style="margin-bottom: 10px;">
                <h4 style="margin: 0 0 6px;">${escapeHtml(t('customers.saved_bikes_heading', { count: custBikes.length }))}</h4>
                ${
                  custBikes.length === 0
                    ? `<p class="panel-hint" style="margin:0;">${escapeHtml(t('customers.no_bikes_yet'))}</p>`
                    : `<div class="customer-sublist">
                        ${custBikes
                          .map((b) => {
                            const makeModel = `${b.make || ''} ${b.model || ''}`.trim()
                            const primaryLabel =
                              String(b.displayName || b.name || '').trim() || makeModel || t('jobs.create.bike_fallback')
                            const extraMakeModel =
                              makeModel && makeModel.toLowerCase() !== primaryLabel.toLowerCase()
                                ? ` (${makeModel})`
                                : ''
                            const metaBits = [b.year, b.bikeType, b.notes].filter(Boolean).join(' · ')
                            return `
                          <div class="job-log-item customer-subrow">
                            <span><strong>${escapeHtml(primaryLabel)}</strong>${escapeHtml(extraMakeModel)}${metaBits ? ` &mdash; ${escapeHtml(metaBits)}` : ''}</span>
                            <button
                              type="button"
                              class="btn btn-secondary btn-sm"
                              data-action="book-in-customer-bike"
                              data-customer-id="${escapeAttr(cust.id)}"
                              data-bike-id="${escapeAttr(b.id)}"
                            >
                              ${escapeHtml(t('customers.book_in_this_bike'))}
                            </button>
                          </div>
                        `
                          })
                          .join('')}
                      </div>`
                }
              </div>

              <div>
                <h4 style="margin: 0 0 6px;">${escapeHtml(t('customers.past_active_jobs', { count: custJobs.length }))}</h4>
                ${
                  custJobs.length === 0
                    ? `<p class="panel-hint" style="margin:0;">${escapeHtml(t('customers.no_jobs_yet'))}</p>`
                    : `<div class="customer-sublist">
                        ${custJobs
                          .map((j) => {
                            const st = getStatus(j)
                            return `
                              <div class="job-log-item customer-subrow">
                                <span>
                                  <strong>${escapeHtml(j.name || t('chat.job_btn'))}</strong>
                                  <span class="local-badge">${escapeHtml(t(`status.${st}`, {}, st))}</span>
                                  ${j.due ? `<span class="panel-hint" style="margin-left:4px;">${escapeHtml(t('pending.due_label'))} ${escapeHtml(j.due)}</span>` : ''}
                                </span>
                                <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">${escapeHtml(t('customers.open_job'))}</a>
                              </div>
                            `
                          })
                          .join('')}
                      </div>`
                }
              </div>
            </div>
          `
              : ''
          }
        </div>
      `
  }

  const groupedHtml = renderGroupedCustomerResultsHtml(filtered, renderCustomerCard, {
    drillPath: customerDrillPath,
    customerIndex: index,
    itemsWrapperClass: 'bikes-grid',
    itemsWrapperAttrs: 'data-testid="customers-list"'
  })

  return `
    ${groupedHtml}
    ${summaryHint}
  `
}

export function renderCustomersPanelHtml({
  customers = [],
  customerSearchQuery = '',
  showAddCustomerForm = false,
  editingCustomerId = null,
  expandedCustomerId = null,
  customerDrillPath = [],
  customerIndex = null,
  totalLinkedBikes = 0,
  totalJobs = 0
}) {
  if (!localFirst.canManageCustomers()) return ''

  return `
    <div class="card edit-card jobs-panel customers-panel" data-testid="customers-panel">
      <div class="card-text">
        <div class="jobs-search-row" style="margin-bottom: 12px;">
          <input
            type="search"
            id="customers-search-input"
            data-testid="customers-search-input"
            class="jobs-search-input"
            placeholder="${escapeAttr(t('jobs.create.find_customer_placeholder'))}"
            value="${escapeAttr(customerSearchQuery)}"
          />
        </div>

        <div id="customers-list-wrap" data-testid="customers-list-wrap">
          ${renderCustomersListHtml({
            customers,
            customerSearchQuery,
            editingCustomerId,
            expandedCustomerId,
            customerDrillPath,
            customerIndex
          })}
        </div>

        <div class="panel-hint" style="margin: 10px 0 0;">
          ${escapeHtml(t('customers.private_notice'))}
        </div>
        <div class="job-meta-row" style="margin-top: 8px;" data-testid="customers-summary">
          <span><strong>${escapeHtml(t('customers.total_customers'))}</strong> <span data-testid="customers-total-count">${customers.length}</span></span>
          <span><strong>${escapeHtml(t('customers.saved_bikes_label'))}</strong> ${totalLinkedBikes}</span>
          <span><strong>${escapeHtml(t('customers.workshop_jobs_label'))}</strong> ${totalJobs}</span>
        </div>
        <div class="role-toggle-row" style="margin-top: 12px; flex-wrap: wrap;">
          <input type="file" id="customers-csv-file" accept=".csv,text/csv" style="display:none" data-testid="customers-csv-file" />
          <button
            type="button"
            id="btn-import-customers-csv"
            class="btn btn-secondary btn-sm"
            data-testid="btn-import-customers-csv"
          >
            ${escapeHtml(t('customers.import_csv'))}
          </button>
          <button
            type="button"
            id="btn-download-customers-csv-template"
            class="btn btn-secondary btn-sm"
            data-testid="btn-download-customers-csv-template"
          >
            ${escapeHtml(t('customers.csv_template'))}
          </button>
          <button
            type="button"
            id="btn-export-customers-csv"
            class="btn btn-secondary btn-sm"
            data-testid="btn-export-customers-csv"
          >
            ${escapeHtml(t('customers.export_csv'))}
          </button>
          <button
            type="button"
            id="btn-toggle-add-customer"
            class="btn btn-primary btn-sm"
            data-testid="btn-add-customer"
          >
            ${escapeHtml(showAddCustomerForm ? t('customers.close_form') : t('customers.add_customer'))}
          </button>
        </div>
        ${
          showAddCustomerForm
            ? `
          <div class="bike-history-drawer" data-testid="add-customer-form" style="margin-top: 14px;">
            <h4 style="margin-top:0;">${escapeHtml(t('customers.add_new_heading'))}</h4>
            <div class="form-row-3">
              <label class="form-field">
                <span>${escapeHtml(t('jobs.create.customer_name'))}</span>
                <input type="text" id="cust-form-name" data-testid="cust-form-name" placeholder="${escapeAttr(t('checkin.name_placeholder'))}" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('jobs.create.phone_number'))}</span>
                <input type="tel" id="cust-form-phone" data-testid="cust-form-phone" placeholder="${escapeAttr(t('checkin.phone_placeholder'))}" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('jobs.create.email_optional'))}</span>
                <input type="email" id="cust-form-email" data-testid="cust-form-email" placeholder="${escapeAttr(t('checkin.email_placeholder'))}" />
              </label>
            </div>
            <label class="form-field">
              <span>${escapeHtml(t('customers.reception_notes_label'))}</span>
              <input type="text" id="cust-form-notes" data-testid="cust-form-notes" placeholder="${escapeAttr(t('customers.reception_notes_placeholder'))}" />
            </label>
            <div class="card-actions" style="padding-top: 6px;">
              <button type="button" id="btn-cancel-add-customer" class="btn btn-secondary btn-sm">${escapeHtml(t('common.cancel'))}</button>
              <button type="button" id="btn-save-customer" class="btn btn-primary btn-sm" data-testid="btn-save-customer">${escapeHtml(t('customers.save_customer'))}</button>
            </div>
          </div>
        `
            : ''
        }
      </div>
    </div>
  `
}

export function bindCustomersPanelEvents(
  wrapper,
  {
    getCustomers,
    getCustomerIndex,
    getCustomerSearchQuery,
    setCustomerSearchQuery,
    getCustomerDrillPath,
    setCustomerDrillPath,
    getShowAddCustomerForm,
    setShowAddCustomerForm,
    getEditingCustomerId,
    setEditingCustomerId,
    getExpandedCustomerId,
    setExpandedCustomerId,
    onBookInForCustomer,
    setBanner,
    render
  }
) {
  let fallbackDrillPath = []
  const readDrillPath = () =>
    typeof getCustomerDrillPath === 'function' ? getCustomerDrillPath() : fallbackDrillPath
  const writeDrillPath = (val) => {
    const next = Array.isArray(val) ? val : []
    if (typeof setCustomerDrillPath === 'function') {
      setCustomerDrillPath(next)
    } else {
      fallbackDrillPath = next
    }
  }

  const updateListInPlace = () => {
    const listWrap = wrapper.querySelector('#customers-list-wrap')
    if (!listWrap) {
      render()
      return
    }
    const customers =
      typeof getCustomers === 'function' ? getCustomers() : localFirst.getCustomers()
    const customerIndex = typeof getCustomerIndex === 'function' ? getCustomerIndex() : null
    listWrap.innerHTML = renderCustomersListHtml({
      customers,
      customerSearchQuery: getCustomerSearchQuery(),
      editingCustomerId: getEditingCustomerId(),
      expandedCustomerId: getExpandedCustomerId(),
      customerDrillPath: readDrillPath(),
      customerIndex
    })
  }

  if (typeof wrapper._customersSearchCleanup === 'function') {
    wrapper._customersSearchCleanup()
  }
  let searchDebounceTimer = null
  wrapper._customersSearchCleanup = () => {
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer)
      searchDebounceTimer = null
    }
  }

  const searchInput = wrapper.querySelector('#customers-search-input')
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const nextQ = e.target.value
      setCustomerSearchQuery(nextQ)
      writeDrillPath([])
      if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer)
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null
        updateListInPlace()
      }, CUSTOMERS_SEARCH_DEBOUNCE_MS)
    })
  }

  const toggleAddBtn = wrapper.querySelector('#btn-toggle-add-customer')
  if (toggleAddBtn) {
    toggleAddBtn.addEventListener('click', () => {
      setShowAddCustomerForm(!getShowAddCustomerForm())
      render()
    })
  }

  const downloadCsvFile = (filename, csvText) => {
    const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const downloadCsvTemplateBtn = wrapper.querySelector('#btn-download-customers-csv-template')
  if (downloadCsvTemplateBtn) {
    downloadCsvTemplateBtn.addEventListener('click', () => {
      if (!localFirst.canManageCustomers()) return
      downloadCsvFile('customers-template.csv', localFirst.getCustomersCsvTemplate())
    })
  }

  const exportCsvBtn = wrapper.querySelector('#btn-export-customers-csv')
  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', () => {
      if (!localFirst.canManageCustomers()) return
      downloadCsvFile('customers-export.csv', localFirst.exportCustomersToCsv())
    })
  }

  const importCsvBtn = wrapper.querySelector('#btn-import-customers-csv')
  const importCsvInput = wrapper.querySelector('#customers-csv-file')
  if (importCsvBtn && importCsvInput) {
    importCsvBtn.addEventListener('click', () => {
      if (!localFirst.canManageCustomers()) return
      importCsvInput.click()
    })
    importCsvInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0]
      if (!file) return
      try {
        const csvText =
          typeof file.text === 'function'
            ? await file.text()
            : await new Promise((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(String(reader.result || ''))
                reader.onerror = () => reject(reader.error)
                reader.readAsText(file)
              })
        const res = localFirst.importCustomersFromCsv(csvText)
        const total = res.importedCount + res.updatedCount
        if (total > 0) {
          const extras = []
          if (res.bikesImportedCount > 0) {
            extras.push(`${res.bikesImportedCount} bike${res.bikesImportedCount === 1 ? '' : 's'} linked`)
          }
          if (res.mergedDuplicatesCount > 0) {
            extras.push(
              `${res.mergedDuplicatesCount} duplicate row${res.mergedDuplicatesCount === 1 ? '' : 's'} merged`
            )
          }
          extras.push(`${res.skippedCount} skipped`)
          setBanner(
            `Imported ${res.importedCount} new and updated ${res.updatedCount} customers (${extras.join(', ')}).`,
            'success'
          )
        } else {
          setBanner('No valid customers found in CSV.', 'error')
        }
      } catch (err) {
        setBanner(err?.message || 'Could not import customers CSV.', 'error')
      } finally {
        importCsvInput.value = ''
      }
    })
  }

  const cancelAddBtn = wrapper.querySelector('#btn-cancel-add-customer')
  if (cancelAddBtn) {
    cancelAddBtn.addEventListener('click', () => {
      setShowAddCustomerForm(false)
      render()
    })
  }

  const saveAddBtn = wrapper.querySelector('#btn-save-customer')
  if (saveAddBtn) {
    saveAddBtn.addEventListener('click', () => {
      const name = wrapper.querySelector('#cust-form-name')?.value.trim() || ''
      const phone = wrapper.querySelector('#cust-form-phone')?.value.trim() || ''
      const email = wrapper.querySelector('#cust-form-email')?.value.trim() || ''
      const notes = wrapper.querySelector('#cust-form-notes')?.value.trim() || ''
      if (!name && !phone && !email) {
        setBanner('Please enter at least a customer name, phone number, or email.', 'error')
        return
      }
      localFirst.saveCustomer({ name, phone, email, notes }).then((saved) => {
        setShowAddCustomerForm(false)
        setBanner(
          `Saved customer "${saved?.name || saved?.phone || saved?.email || 'Customer'}"!`,
          'success'
        )
      })
    })
  }

  // Event delegation on #customers-list-wrap: avoids binding hundreds of per-card listeners
  // and keeps search/prefix drill-down updates instantaneous without rebinding events.
  const listWrap = wrapper.querySelector('#customers-list-wrap')
  if (listWrap) {
    bindCustomerPickerNavigation(listWrap, readDrillPath, (nextPath) => {
      writeDrillPath(nextPath)
      updateListInPlace()
    })

    listWrap.addEventListener('click', (e) => {
      const actionEl = e.target?.closest?.('[data-action]')
      if (!actionEl || !listWrap.contains(actionEl)) return
      const action = actionEl.getAttribute('data-action')

      if (action === 'book-in-customer') {
        const customerId = actionEl.getAttribute('data-customer-id') || ''
        if (customerId && typeof onBookInForCustomer === 'function') {
          onBookInForCustomer(customerId, '')
        }
        return
      }

      if (action === 'book-in-customer-bike') {
        const customerId = actionEl.getAttribute('data-customer-id') || ''
        const bikeId = actionEl.getAttribute('data-bike-id') || ''
        if (customerId && typeof onBookInForCustomer === 'function') {
          onBookInForCustomer(customerId, bikeId)
        }
        return
      }

      if (action === 'toggle-customer-details') {
        const cId = actionEl.getAttribute('data-customer-id')
        setExpandedCustomerId(getExpandedCustomerId() === cId ? null : cId)
        updateListInPlace()
        return
      }

      if (action === 'edit-customer') {
        const cId = actionEl.getAttribute('data-customer-id')
        setEditingCustomerId(getEditingCustomerId() === cId ? null : cId)
        updateListInPlace()
        return
      }

      if (action === 'cancel-edit-customer') {
        setEditingCustomerId(null)
        updateListInPlace()
        return
      }

      if (action === 'save-edit-customer') {
        const cId = actionEl.getAttribute('data-customer-id')
        const existing = localFirst.getCustomer(cId)
        if (!existing) return
        const name = listWrap.querySelector(`#edit-cust-name-${cId}`)?.value.trim() || ''
        const phone = listWrap.querySelector(`#edit-cust-phone-${cId}`)?.value.trim() || ''
        const email = listWrap.querySelector(`#edit-cust-email-${cId}`)?.value.trim() || ''
        const notes = listWrap.querySelector(`#edit-cust-notes-${cId}`)?.value.trim() || ''
        if (!name && !phone && !email) {
          setBanner('Please keep at least a name, phone number, or email.', 'error')
          return
        }
        localFirst
          .saveCustomer({ id: cId, name, phone, email, notes }, { propagateToBikes: true })
          .then((saved) => {
            setEditingCustomerId(null)
            setBanner(
              `Updated customer "${saved?.name || saved?.phone || 'Customer'}"!`,
              'success'
            )
          })
        return
      }

      if (action === 'delete-customer') {
        const cId = actionEl.getAttribute('data-customer-id')
        const existing = localFirst.getCustomer(cId)
        if (!existing) return
        localFirst.deleteCustomer(cId)
        if (getEditingCustomerId() === cId) setEditingCustomerId(null)
        if (getExpandedCustomerId() === cId) setExpandedCustomerId(null)
        setBanner(
          `Removed "${existing.name || existing.phone || 'Customer'}" from customer list.`,
          'info'
        )
      }
    })
  }
}
