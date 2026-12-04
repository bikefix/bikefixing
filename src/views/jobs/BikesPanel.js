import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml, formatMoney } from '../viewUtils.js'

export function renderAddBikePanelHtml({ isCustomer, displayName }) {
  return `
    <div class="card edit-card jobs-panel" data-testid="add-bike-panel">
      <div class="card-title">
        <h2>Add a Bike</h2>
      </div>
      <div class="card-text">
        <div class="form-row-3">
          <label class="form-field">
            <span>Bike Make</span>
            <input type="text" id="bike-form-make" placeholder="e.g. Brompton, Specialized" />
          </label>
          <label class="form-field">
            <span>Bike Model</span>
            <input type="text" id="bike-form-model" placeholder="e.g. C Line, Allez" />
          </label>
          <label class="form-field">
            <span>Colour</span>
            <input type="color" id="bike-form-color" value="#33B679" />
          </label>
        </div>
        <div class="form-row-3">
          <label class="form-field">
            <span>Owner / Customer Name</span>
            <input type="text" id="bike-form-owner" value="${isCustomer ? displayName : ''}" placeholder="Owner name" />
          </label>
          <label class="form-field">
            <span>Phone Number (for reception)</span>
            <input type="tel" id="bike-form-phone" placeholder="e.g. +44 7700 900123" />
          </label>
          <label class="form-field">
            <span>Frame / Serial Number or Notes (optional)</span>
            <input type="text" id="bike-form-notes" placeholder="e.g. 6-speed, Marathon Plus tyres" />
          </label>
        </div>
      </div>
      <div class="card-actions">
        <button type="button" id="btn-cancel-add-bike" class="btn btn-secondary">Cancel</button>
        <button type="button" id="btn-save-bike" class="btn btn-primary" data-testid="btn-save-bike">Save Bike</button>
      </div>
    </div>
  `
}

export function renderBikesListSectionHtml({
  allBikes,
  expandedBikeHistoryId,
  editingBikeId,
  isShop,
  app,
  jobsByBikeId = null,
  historyCountByBikeId = null,
  bikesCollapsed = false,
  visibleBikesLimit = 24
}) {
  const visibleBikes = bikesCollapsed ? [] : allBikes.slice(0, visibleBikesLimit)
  const remainingBikes = bikesCollapsed ? 0 : Math.max(0, allBikes.length - visibleBikes.length)
  return `
    <div class="card edit-card bikes-garage-card" data-testid="bikes-list-section">
      <div class="card-title job-card-header">
        <h3>Bikes (${allBikes.length})</h3>
        ${
          allBikes.length > 0
            ? `<button type="button" id="btn-toggle-bikes-collapsed" data-testid="btn-toggle-bikes-collapsed" class="btn btn-text btn-sm">
                ${bikesCollapsed ? `Show Bikes (${allBikes.length}) &#9660;` : 'Hide &#9650;'}
              </button>`
            : ''
        }
      </div>
      ${
        bikesCollapsed
          ? ''
          : `<div class="card-text">
        ${
          allBikes.length === 0
            ? `<p class="panel-hint">No bikes saved yet. Add a bike or create a job below and your bike will be saved automatically for future reuse.</p>`
            : `<div class="bikes-grid">
                ${visibleBikes
                  .map((bike) => {
                    const bikeJobs = jobsByBikeId
                      ? jobsByBikeId.get(bike.id) || []
                      : localFirst.getJobsForBike(bike.id)
                    const isExpanded = expandedBikeHistoryId === bike.id
                    const fullHistory = isExpanded ? localFirst.getBikeFullHistory(bike.id) : null
                    const historyCount = fullHistory
                      ? fullHistory.length
                      : historyCountByBikeId
                        ? historyCountByBikeId.get(bike.id) || 0
                        : localFirst.getBikeFullHistory(bike.id).length
                    const isEditingBike = editingBikeId === bike.id
                    const textFg = app && app.fg ? app.fg(bike.color || '#33B679') : '#fff'
                    return `
                      <div class="bike-item-card" data-bike-id="${bike.id}" style="border-left: 4px solid ${bike.color || '#33B679'};">
                        <div class="job-card-header">
                          <div>
                            <span class="bike-color-pill" style="background:${escapeAttr(bike.color || '#33B679')};color:${textFg}">
                              ${escapeAttr(bike.make || '')} ${escapeAttr(bike.model || '')}
                            </span>
                            ${bike.customer?.name ? `<span class="job-customer-name">${escapeAttr(bike.customer.name)}</span>` : ''}
                            ${bike.phone || bike.customer?.phone ? `<span class="local-badge">📞 ${escapeAttr(bike.phone || bike.customer.phone)}</span>` : ''}
                            ${bike.notes ? `<span class="local-badge">${escapeAttr(bike.notes)}</span>` : ''}
                          </div>
                          <div class="role-toggle-row">
                            <button
                              type="button"
                              class="btn btn-secondary btn-sm"
                              data-action="edit-bike"
                              data-bike-id="${bike.id}"
                              data-testid="btn-edit-bike-${bike.id}"
                            >
                              ${isEditingBike ? 'Close Edit' : 'Edit'}
                            </button>
                            <button
                              type="button"
                              class="btn btn-primary btn-sm"
                              data-action="new-job-for-bike"
                              data-bike-id="${bike.id}"
                            >
                              + Job
                            </button>
                            <button
                              type="button"
                              class="btn btn-secondary btn-sm"
                              data-action="toggle-bike-history"
                              data-bike-id="${bike.id}"
                            >
                              History (${historyCount}) ${isExpanded ? '&#9650;' : '&#9660;'}
                            </button>
                            ${
                              isShop && bikeJobs.length > 0
                                ? `<button type="button" class="btn btn-text btn-sm" data-action="filter-by-bike" data-bike-id="${bike.id}">
                                    ${bikeJobs.length} Job${bikeJobs.length === 1 ? '' : 's'}
                                  </button>`
                                : ''
                            }
                          </div>
                        </div>

                        ${
                          isEditingBike
                            ? `
                          <div class="bike-history-drawer" data-testid="edit-bike-form-${bike.id}">
                            <h4>Edit Bike</h4>
                            <div class="form-row-3">
                              <label class="form-field">
                                <span>Bike Make</span>
                                <input type="text" id="edit-bike-make-${bike.id}" value="${escapeAttr(bike.make)}" />
                              </label>
                              <label class="form-field">
                                <span>Bike Model</span>
                                <input type="text" id="edit-bike-model-${bike.id}" value="${escapeAttr(bike.model)}" />
                              </label>
                              <label class="form-field">
                                <span>Colour</span>
                                <input type="color" id="edit-bike-color-${bike.id}" value="${escapeAttr(bike.color || '#33B679')}" />
                              </label>
                            </div>
                            <div class="form-row-3">
                              <label class="form-field">
                                <span>Owner / Customer Name</span>
                                <input type="text" id="edit-bike-owner-${bike.id}" value="${escapeAttr(bike.customer?.name || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Phone Number</span>
                                <input type="tel" id="edit-bike-phone-${bike.id}" value="${escapeAttr(bike.phone || bike.customer?.phone || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Notes</span>
                                <input type="text" id="edit-bike-notes-${bike.id}" value="${escapeAttr(bike.notes || '')}" />
                              </label>
                            </div>
                            <div class="card-actions" style="padding-top: 4px;">
                              <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-bike">Cancel</button>
                              <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-bike" data-bike-id="${bike.id}" data-testid="btn-save-edit-bike-${bike.id}">Save Bike</button>
                            </div>
                          </div>
                        `
                            : ''
                        }

                        ${
                          isExpanded
                            ? `
                          <div class="bike-history-drawer" data-testid="bike-history-drawer-${bike.id}">
                            <h4>Bike History &amp; Past Jobs Done</h4>
                            <div class="form-row-3 add-bike-history-form">
                              <input type="date" id="bh-date-${bike.id}" value="${localFirst.getTodayKey()}" />
                              <input type="text" id="bh-title-${bike.id}" placeholder="What was done? (e.g. New chain &amp; tyres)" />
                              <input type="text" id="bh-notes-${bike.id}" placeholder="Notes / Shop / Mileage (optional)" />
                            </div>
                            <div class="card-actions" style="padding-top: 6px;">
                              <button
                                type="button"
                                class="btn btn-secondary btn-sm"
                                data-action="add-bike-history"
                                data-bike-id="${bike.id}"
                              >
                                + Add to Bike History
                              </button>
                            </div>

                            <div class="job-logs-list" style="margin-top: 10px;">
                              ${
                                fullHistory.length === 0
                                  ? '<p class="panel-hint">No history entries for this bike yet.</p>'
                                  : fullHistory
                                      .map((h) => {
                                        const jobStillExists = Boolean(
                                          h.jobId &&
                                            (localFirst.state?.jobs || []).some(
                                              (j) => j && j.id === h.jobId
                                            )
                                        )
                                        return `
                                        <div class="job-log-item ${h.signedOff ? 'job-log-item-signed' : ''}" data-history-entry-id="${escapeAttr(h.id || '')}">
                                          <div class="chat-msg-meta">
                                            <strong>${escapeHtml(h.date || '')}</strong>
                                            ${
                                              h.signedOff && h.signOff
                                                ? `<span class="signoff-verified-badge" data-testid="bike-history-signoff-badge">&#9989; Signed Off by ${escapeHtml(h.shop || h.signOff.shopName || 'Bike Shop')}</span>
                                                   <span class="signoff-verify-pill" data-signoff-verify-badge="${escapeAttr(h.id || '')}">&#128274; Verifying&hellip;</span>`
                                                : `<span class="local-badge">${escapeHtml(h.type === 'job' ? `Workshop Job (${h.status})` : h.addedBy || 'Bike History')}</span>`
                                            }
                                            ${h.cost !== undefined && h.cost !== '' && Number(h.cost) > 0 ? `<span>${formatMoney(h.cost, app)}</span>` : ''}
                                            ${h.invoiceNumber ? `<span class="local-badge">${escapeHtml(h.invoiceNumber)}</span>` : ''}
                                            ${
                                              jobStillExists
                                                ? `<a href="/job/${escapeAttr(h.jobId)}">View Job</a>`
                                                : h.signedOff
                                                  ? `<span class="local-badge" data-testid="permanent-bike-history-badge">Permanent Record</span>`
                                                  : ''
                                            }
                                          </div>
                                          <div><strong>${escapeHtml(h.title || '')}</strong>${h.notes ? ` — ${escapeHtml(h.notes)}` : ''}</div>
                                        </div>
                                      `
                                      })
                                      .join('')
                              }
                            </div>
                          </div>
                        `
                            : ''
                        }
                      </div>
                    `
                  })
                  .join('')}
              </div>
              ${
                remainingBikes > 0
                  ? `<div style="margin-top: 10px; text-align: center;">
                      <button type="button" id="btn-show-more-bikes" data-testid="btn-show-more-bikes" class="btn btn-secondary btn-sm">
                        Show more bikes (${remainingBikes} remaining)
                      </button>
                    </div>`
                  : ''
              }`
        }
      </div>`
      }
    </div>
  `
}

export function bindBikesPanelEvents(
  wrapper,
  {
    getEditingBikeId,
    setEditingBikeId,
    getExpandedBikeHistoryId,
    setExpandedBikeHistoryId,
    setShowAddBikeForm,
    onToggleCollapsed,
    onShowMoreBikes,
    setBanner,
    render
  }
) {
  wrapper.querySelector('#btn-toggle-bikes-collapsed')?.addEventListener('click', () => {
    if (typeof onToggleCollapsed === 'function') onToggleCollapsed()
  })

  wrapper.querySelector('#btn-show-more-bikes')?.addEventListener('click', () => {
    if (typeof onShowMoreBikes === 'function') onShowMoreBikes()
  })
  wrapper.querySelectorAll('[data-action="edit-bike"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      setEditingBikeId(getEditingBikeId() === bId ? null : bId)
      render()
    })
  })

  wrapper.querySelectorAll('[data-action="cancel-edit-bike"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setEditingBikeId(null)
      render()
    })
  })

  wrapper.querySelectorAll('[data-action="save-edit-bike"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const existing = localFirst.getBike(bId)
      if (!existing) return
      const make = wrapper.querySelector(`#edit-bike-make-${bId}`)?.value.trim() || ''
      const model = wrapper.querySelector(`#edit-bike-model-${bId}`)?.value.trim() || ''
      const color =
        wrapper.querySelector(`#edit-bike-color-${bId}`)?.value || existing.color || '#33B679'
      const owner = wrapper.querySelector(`#edit-bike-owner-${bId}`)?.value.trim() || ''
      const phone = wrapper.querySelector(`#edit-bike-phone-${bId}`)?.value.trim() || ''
      const notes = wrapper.querySelector(`#edit-bike-notes-${bId}`)?.value.trim() || ''
      if (!make && !model) return

      localFirst.saveBike({
        ...existing,
        id: bId,
        make,
        model,
        color,
        phone,
        notes,
        customer: {
          ...(existing.customer || {}),
          name: owner,
          phone
        }
      })
      setEditingBikeId(null)
      setBanner(`Updated bike "${make} ${model}"!`, 'success')
    })
  })

  const cancelAddBikeBtn = wrapper.querySelector('#btn-cancel-add-bike')
  if (cancelAddBikeBtn) {
    cancelAddBikeBtn.addEventListener('click', () => {
      setShowAddBikeForm(false)
      render()
    })
  }

  const saveBikeBtn = wrapper.querySelector('#btn-save-bike')
  if (saveBikeBtn) {
    saveBikeBtn.addEventListener('click', () => {
      const make = wrapper.querySelector('#bike-form-make')?.value.trim() || ''
      const model = wrapper.querySelector('#bike-form-model')?.value.trim() || ''
      const color = wrapper.querySelector('#bike-form-color')?.value || '#33B679'
      const owner = wrapper.querySelector('#bike-form-owner')?.value.trim() || ''
      const phone = wrapper.querySelector('#bike-form-phone')?.value.trim() || ''
      const notes = wrapper.querySelector('#bike-form-notes')?.value.trim() || ''
      if (!make && !model) return

      localFirst.saveBike({
        make,
        model,
        color,
        phone,
        notes,
        customer: { name: owner, phone, email: '' }
      })
      setShowAddBikeForm(false)
      setBanner(`Saved bike "${make} ${model}" locally!`, 'success')
    })
  }

  wrapper.querySelectorAll('[data-action="toggle-bike-history"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      setExpandedBikeHistoryId(getExpandedBikeHistoryId() === bId ? null : bId)
      render()
    })
  })

  wrapper.querySelectorAll('[data-action="add-bike-history"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const date = wrapper.querySelector(`#bh-date-${bId}`)?.value || localFirst.getTodayKey()
      const title = wrapper.querySelector(`#bh-title-${bId}`)?.value.trim() || ''
      const notes = wrapper.querySelector(`#bh-notes-${bId}`)?.value.trim() || ''
      if (!title) return
      localFirst.addBikeHistoryEntry(bId, { date, title, notes }).then(() => {
        render()
      })
    })
  })
}
