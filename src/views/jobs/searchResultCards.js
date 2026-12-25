import localFirst from '../../localFirst.js'
import { renderGroupedPartResultsHtml } from '../../partPicker.js'
import {
  escapeAttr,
  escapeHtml,
  formatPartPriceHtml,
  preserveEmulatorQuery,
  sanitizePartImageSrc
} from '../viewUtils.js'

export function renderRichCustomerSearchResultsHtml({
  filteredCustomers = [],
  searchQuery = '',
  bikesByCustomerId = null,
  jobsByCustomerId = null
}) {
  if (!searchQuery.trim() || filteredCustomers.length === 0) return ''

  return `
    <div class="card edit-card customer-search-results-card" data-testid="customer-search-results">
      <div class="card-title">
        <h2>&#128101; Customers matching &ldquo;${escapeHtml(searchQuery)}&rdquo;</h2>
      </div>
      <div class="card-text">
        <div class="bikes-grid">
          ${filteredCustomers
            .slice(0, 10)
            .map((cust) => {
              const custBikes =
                (bikesByCustomerId && bikesByCustomerId.get(cust.id)) ||
                localFirst.getBikesForCustomer?.(cust.id) ||
                []
              const custJobs =
                (jobsByCustomerId && jobsByCustomerId.get(cust.id)) || []
              const address = [cust.addressLine1, cust.town, cust.postcode]
                .filter(Boolean)
                .join(', ')
              return `
                <div class="bike-item-card customer-item-card" data-customer-id="${escapeAttr(cust.id)}">
                  <div class="job-card-header">
                    <div class="customer-card-summary">
                      <strong class="customer-card-name">${escapeHtml(cust.name || cust.phone || cust.email || 'Unnamed Customer')}</strong>
                      ${cust.phone ? `<span class="local-badge">&#128222; ${escapeHtml(cust.phone)}</span>` : ''}
                      ${cust.landline && cust.landline !== cust.phone ? `<span class="local-badge">&#9742; ${escapeHtml(cust.landline)}</span>` : ''}
                      ${cust.email ? `<span class="local-badge">&#9993; ${escapeHtml(cust.email)}</span>` : ''}
                      ${address ? `<span class="local-badge">&#128205; ${escapeHtml(address)}</span>` : ''}
                      <span class="local-badge">${custBikes.length} Bike${custBikes.length === 1 ? '' : 's'}</span>
                      ${custJobs.length > 0 ? `<span class="local-badge">${custJobs.length} Job${custJobs.length === 1 ? '' : 's'}</span>` : ''}
                      ${cust.notes ? `<span class="panel-hint" style="margin:0;">${escapeHtml(cust.notes)}</span>` : ''}
                    </div>
                    <div class="role-toggle-row">
                      <a
                        href="${escapeAttr(preserveEmulatorQuery(`/customers?edit=${encodeURIComponent(cust.id)}`))}"
                        class="btn btn-secondary btn-sm"
                        data-testid="search-edit-customer-${escapeAttr(cust.id)}"
                      >Edit</a>
                    </div>
                  </div>
                </div>
              `
            })
            .join('')}
        </div>
      </div>
    </div>
  `
}

export function renderRichPartsSearchResultsHtml({
  filteredParts = [],
  searchQuery = '',
  partsCatPath = '',
  app = null
}) {
  if (!searchQuery.trim() || filteredParts.length === 0) return ''

  const list = filteredParts.slice(0, 24)
  const pickerHtml = renderGroupedPartResultsHtml(
    list,
    (p) => {
      const safePartImg = sanitizePartImageSrc(p.image)
      const priceHtml = formatPartPriceHtml(p, app, { includeTotal: true })
      return `
        <div class="part-picker-row part-picker-row-catalogue" data-catalogue-part-id="${escapeAttr(p.id)}">
          <div class="part-picker-item-body">
            ${
              safePartImg
                ? `<img src="${escapeAttr(safePartImg)}" alt="${escapeAttr(p.title || p.displayName || '')}" class="thumb-56" />`
                : ''
            }
            <div class="part-picker-item-info">
              <div class="part-picker-item-title">${escapeHtml(p.title || p.displayName || 'Unnamed Part')}</div>
              <div class="part-picker-item-meta">
                ${p.category ? `<span class="local-badge">${escapeHtml(p.category)}</span>` : ''}
                ${p.make ? `<span class="local-badge">${escapeHtml(p.make)}</span>` : ''}
                <span class="part-picker-item-price">${priceHtml}</span>
              </div>
            </div>
          </div>
          <div class="part-picker-item-actions">
            <a
              href="${escapeAttr(preserveEmulatorQuery(`/parts?edit=${encodeURIComponent(p.id)}`))}"
              class="btn btn-secondary btn-sm"
              data-testid="search-edit-part-${escapeAttr(p.id)}"
            >Edit</a>
          </div>
        </div>
      `
    },
    { catPath: partsCatPath }
  )

  return `
    <div class="card edit-card parts-search-results-card" data-testid="parts-search-results">
      <div class="card-title">
        <h2>&#128295; Parts matching &ldquo;${escapeHtml(searchQuery)}&rdquo;</h2>
      </div>
      <div class="card-text">
        <div class="part-picker-results">${pickerHtml}</div>
      </div>
    </div>
  `
}

export function renderRichChatSearchResultsHtml({
  filteredChatMatches = [],
  searchQuery = ''
}) {
  if (!searchQuery.trim() || filteredChatMatches.length === 0) return ''

  return `
    <div class="card edit-card chat-search-results-card" data-testid="chat-search-results">
      <div class="card-title">
        <h2>&#128172; Chats matching &ldquo;${escapeHtml(searchQuery)}&rdquo;</h2>
      </div>
      <div class="card-text">
        <div class="chat-concertina">
          ${filteredChatMatches
            .slice(0, 10)
            .map((m) => {
              const job = m.job
              const jobLabel = job.name || job.customer?.name || 'Job'
              const subMeta = [job.shopName, job.customer?.name]
                .filter((s, idx, arr) => s && arr.indexOf(s) === idx && s !== jobLabel)
                .join(' · ')
              const snippet = m.text.length > 140 ? `${m.text.slice(0, 140)}…` : m.text
              const timeStr = m.timestamp
                ? new Date(m.timestamp).toLocaleTimeString([], {
                    hour: '2-digit',
                    minute: '2-digit'
                  })
                : ''
              const unreadCount = localFirst.getConversationUnreadCount?.(job) || 0
              const jobHref = preserveEmulatorQuery(`/jobs/${encodeURIComponent(job.id)}`)
              const chatHref = preserveEmulatorQuery(`/chat/${encodeURIComponent(job.id)}?open=1`)
              return `
                <div class="chat-conv-item ${job.conversationEnded ? 'is-ended' : ''} ${unreadCount > 0 ? 'is-unread' : ''}">
                  <div class="chat-conv-head">
                    <div class="chat-conv-title-row">
                      <a href="${escapeAttr(chatHref)}" class="chat-conv-title-link" data-testid="search-open-chat-${escapeAttr(job.id)}">
                        <strong class="chat-conv-title">${escapeHtml(jobLabel)}</strong>
                      </a>
                      ${job.conversationEnded ? `<span class="chat-conv-ended-badge">Ended</span>` : ''}
                      ${unreadCount > 0 ? `<span class="chat-conv-unread-badge" aria-hidden="true">${unreadCount > 9 ? '9+' : unreadCount}</span>` : ''}
                      <a href="${escapeAttr(jobHref)}" class="btn btn-secondary btn-sm chat-conv-open-job" data-testid="search-open-chat-job-${escapeAttr(job.id)}" aria-label="Opens Job">Job</a>
                    </div>
                    <a href="${escapeAttr(chatHref)}" class="chat-conv-preview-link">
                      <div class="panel-hint chat-conv-sub">${escapeHtml(subMeta) || 'Job Chat'}</div>
                      <div class="chat-conv-preview">
                        <span class="chat-conv-preview-text">${escapeHtml(snippet || 'No messages yet')}</span>
                        ${
                          m.senderName || timeStr || m.matchCount > 1
                            ? `<span class="chat-conv-preview-meta">${[
                                m.senderName,
                                timeStr,
                                m.matchCount > 1 ? `${m.matchCount} matches` : ''
                              ]
                                .filter(Boolean)
                                .map(escapeHtml)
                                .join(' · ')}</span>`
                            : ''
                        }
                      </div>
                    </a>
                  </div>
                </div>
              `
            })
            .join('')}
        </div>
      </div>
    </div>
  `
}
