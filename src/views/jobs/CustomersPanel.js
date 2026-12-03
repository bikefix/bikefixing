import localFirst, { getStatus } from '../../localFirst.js'
import { escapeAttr, escapeHtml } from '../viewUtils.js'

export function filterCustomersList(customers, query = '') {
  const q = String(query || '').trim().toLowerCase()
  if (!q) return customers
  const qCompact = q.replace(/[\s\-().+]/g, '')
  return customers.filter((c) => {
    if (!c) return false
    const bikes = localFirst.getBikesForCustomer(c.id)
    const phoneCompact = String(c.phone || '').replace(/[\s\-().+]/g, '').toLowerCase()
    const haystack = [
      c.name,
      c.phone,
      phoneCompact,
      c.email,
      c.notes,
      ...bikes.map((b) => `${b.make || ''} ${b.model || ''} ${b.frameNumber || ''}`)
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase()
    if (haystack.includes(q)) return true
    if (qCompact.length >= 3 && phoneCompact && phoneCompact.includes(qCompact)) return true
    return false
  })
}

export function renderCustomersPanelHtml({
  customers = [],
  customerSearchQuery = '',
  showAddCustomerForm = false,
  editingCustomerId = null,
  expandedCustomerId = null
}) {
  if (!localFirst.canManageCustomers()) return ''
  const filtered = filterCustomersList(customers, customerSearchQuery)

  return `
    <div class="card edit-card jobs-panel customers-panel" data-testid="customers-panel">
      <div class="card-title job-card-header">
        <div>
          <h2 style="margin:0;">Customers (${customers.length})</h2>
          <p class="panel-hint" style="margin: 4px 0 0;">
            Previous workshop customers &mdash; private to encrypted workshop sync, never published publicly.
          </p>
        </div>
        <div class="role-toggle-row" style="flex-wrap: wrap;">
          <input type="file" id="customers-csv-file" accept=".csv,text/csv" style="display:none" data-testid="customers-csv-file" />
          <button
            type="button"
            id="btn-import-customers-csv"
            class="btn btn-secondary btn-sm"
            data-testid="btn-import-customers-csv"
          >
            Import CSV
          </button>
          <button
            type="button"
            id="btn-download-customers-csv-template"
            class="btn btn-secondary btn-sm"
            data-testid="btn-download-customers-csv-template"
          >
            CSV Template
          </button>
          <button
            type="button"
            id="btn-toggle-add-customer"
            class="btn btn-primary btn-sm"
            data-testid="btn-add-customer"
          >
            ${showAddCustomerForm ? 'Close Form' : '+ Add Customer'}
          </button>
        </div>
      </div>

      <div class="card-text">
        ${
          showAddCustomerForm
            ? `
          <div class="bike-history-drawer" data-testid="add-customer-form" style="margin-bottom: 14px;">
            <h4 style="margin-top:0;">Add New Customer</h4>
            <div class="form-row-3">
              <label class="form-field">
                <span>Customer Name</span>
                <input type="text" id="cust-form-name" data-testid="cust-form-name" placeholder="e.g. Sarah Jenkins" />
              </label>
              <label class="form-field">
                <span>Phone Number</span>
                <input type="tel" id="cust-form-phone" data-testid="cust-form-phone" placeholder="e.g. 07700 900123" />
              </label>
              <label class="form-field">
                <span>Email (optional)</span>
                <input type="email" id="cust-form-email" data-testid="cust-form-email" placeholder="sarah@example.com" />
              </label>
            </div>
            <label class="form-field">
              <span>Reception Notes (optional)</span>
              <input type="text" id="cust-form-notes" data-testid="cust-form-notes" placeholder="e.g. Prefers text when ready, rides to work daily" />
            </label>
            <div class="card-actions" style="padding-top: 6px;">
              <button type="button" id="btn-cancel-add-customer" class="btn btn-secondary btn-sm">Cancel</button>
              <button type="button" id="btn-save-customer" class="btn btn-primary btn-sm" data-testid="btn-save-customer">Save Customer</button>
            </div>
          </div>
        `
            : ''
        }

        <div class="jobs-search-row" style="margin-bottom: 12px;">
          <input
            type="search"
            id="customers-search-input"
            data-testid="customers-search-input"
            class="jobs-search-input"
            placeholder="Search customers by name, phone, email, or bike..."
            value="${escapeAttr(customerSearchQuery)}"
          />
        </div>

        ${
          filtered.length === 0
            ? `<p class="panel-hint" data-testid="customers-empty-hint">${
                customers.length === 0
                  ? 'No customers saved yet. Click "+ Add Customer" above or book in a job and customers will be added automatically.'
                  : `No customers match "${escapeHtml(customerSearchQuery)}".`
              }</p>`
            : `<div class="bikes-grid" data-testid="customers-list">
                ${filtered
                  .map((cust) => {
                    const custBikes = localFirst.getBikesForCustomer(cust.id)
                    const custJobs = localFirst.getJobsForCustomer(cust.id)
                    const isEditing = editingCustomerId === cust.id
                    const isExpanded = expandedCustomerId === cust.id
                    return `
                      <div class="bike-item-card customer-item-card" data-customer-id="${escapeAttr(cust.id)}" data-testid="customer-card-${escapeAttr(cust.id)}">
                        <div class="job-card-header">
                          <div class="customer-card-summary">
                            <strong class="customer-card-name">${escapeHtml(cust.name || cust.phone || cust.email || 'Unnamed Customer')}</strong>
                            ${cust.phone ? `<span class="local-badge">&#128222; ${escapeHtml(cust.phone)}</span>` : ''}
                            ${cust.email ? `<span class="local-badge">&#9993; ${escapeHtml(cust.email)}</span>` : ''}
                            <span class="local-badge">${custBikes.length} Bike${custBikes.length === 1 ? '' : 's'}</span>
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
                              + Book In
                            </button>
                            <button
                              type="button"
                              class="btn btn-secondary btn-sm"
                              data-action="toggle-customer-details"
                              data-customer-id="${escapeAttr(cust.id)}"
                              data-testid="btn-customer-details-${escapeAttr(cust.id)}"
                            >
                              Bikes &amp; Jobs ${isExpanded ? '&#9650;' : '&#9660;'}
                            </button>
                            <button
                              type="button"
                              class="btn btn-secondary btn-sm"
                              data-action="edit-customer"
                              data-customer-id="${escapeAttr(cust.id)}"
                              data-testid="btn-edit-customer-${escapeAttr(cust.id)}"
                            >
                              ${isEditing ? 'Close' : 'Edit'}
                            </button>
                            <button
                              type="button"
                              class="btn btn-text btn-sm"
                              data-action="delete-customer"
                              data-customer-id="${escapeAttr(cust.id)}"
                              data-testid="btn-delete-customer-${escapeAttr(cust.id)}"
                            >
                              Delete
                            </button>
                          </div>
                        </div>

                        ${
                          isEditing
                            ? `
                          <div class="bike-history-drawer" data-testid="edit-customer-form-${escapeAttr(cust.id)}">
                            <h4>Edit Customer</h4>
                            <div class="form-row-3">
                              <label class="form-field">
                                <span>Customer Name</span>
                                <input type="text" id="edit-cust-name-${escapeAttr(cust.id)}" value="${escapeAttr(cust.name || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Phone Number</span>
                                <input type="tel" id="edit-cust-phone-${escapeAttr(cust.id)}" value="${escapeAttr(cust.phone || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Email</span>
                                <input type="email" id="edit-cust-email-${escapeAttr(cust.id)}" value="${escapeAttr(cust.email || '')}" />
                              </label>
                            </div>
                            <label class="form-field">
                              <span>Notes</span>
                              <input type="text" id="edit-cust-notes-${escapeAttr(cust.id)}" value="${escapeAttr(cust.notes || '')}" />
                            </label>
                            <div class="card-actions" style="padding-top: 4px;">
                              <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-customer">Cancel</button>
                              <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-customer" data-customer-id="${escapeAttr(cust.id)}" data-testid="btn-save-edit-customer-${escapeAttr(cust.id)}">Save Customer</button>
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
                              <h4 style="margin: 0 0 6px;">Saved Bikes (${custBikes.length})</h4>
                              ${
                                custBikes.length === 0
                                  ? '<p class="panel-hint" style="margin:0;">No bikes recorded for this customer yet.</p>'
                                  : `<div class="customer-sublist">
                                      ${custBikes
                                        .map(
                                          (b) => `
                                        <div class="job-log-item customer-subrow">
                                          <span><strong>${escapeHtml(`${b.make || ''} ${b.model || ''}`.trim() || 'Bike')}</strong>${b.notes ? ` &mdash; ${escapeHtml(b.notes)}` : ''}</span>
                                          <button
                                            type="button"
                                            class="btn btn-secondary btn-sm"
                                            data-action="book-in-customer-bike"
                                            data-customer-id="${escapeAttr(cust.id)}"
                                            data-bike-id="${escapeAttr(b.id)}"
                                          >
                                            + Book In This Bike
                                          </button>
                                        </div>
                                      `
                                        )
                                        .join('')}
                                    </div>`
                              }
                            </div>

                            <div>
                              <h4 style="margin: 0 0 6px;">Past &amp; Active Jobs (${custJobs.length})</h4>
                              ${
                                custJobs.length === 0
                                  ? '<p class="panel-hint" style="margin:0;">No jobs recorded for this customer yet.</p>'
                                  : `<div class="customer-sublist">
                                      ${custJobs
                                        .map((j) => {
                                          const st = getStatus(j)
                                          return `
                                            <div class="job-log-item customer-subrow">
                                              <span>
                                                <strong>${escapeHtml(j.name || 'Job')}</strong>
                                                <span class="local-badge">${escapeHtml(st)}</span>
                                                ${j.due ? `<span class="panel-hint" style="margin-left:4px;">Due ${escapeHtml(j.due)}</span>` : ''}
                                              </span>
                                              <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">Open Job</a>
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
                  })
                  .join('')}
              </div>`
        }
      </div>
    </div>
  `
}

export function bindCustomersPanelEvents(
  wrapper,
  {
    getCustomerSearchQuery,
    setCustomerSearchQuery,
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
  const searchInput = wrapper.querySelector('#customers-search-input')
  if (searchInput) {
    searchInput.addEventListener('input', (e) => {
      const nextQ = e.target.value
      setCustomerSearchQuery(nextQ)
      render()
      const refocused = wrapper.querySelector('#customers-search-input')
      if (refocused) {
        refocused.focus()
        refocused.setSelectionRange(nextQ.length, nextQ.length)
      }
    })
  }

  const toggleAddBtn = wrapper.querySelector('#btn-toggle-add-customer')
  if (toggleAddBtn) {
    toggleAddBtn.addEventListener('click', () => {
      setShowAddCustomerForm(!getShowAddCustomerForm())
      render()
    })
  }

  const downloadCsvTemplateBtn = wrapper.querySelector('#btn-download-customers-csv-template')
  if (downloadCsvTemplateBtn) {
    downloadCsvTemplateBtn.addEventListener('click', () => {
      if (!localFirst.canManageCustomers()) return
      const csv = localFirst.getCustomersCsvTemplate()
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'customers-template.csv'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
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

  wrapper.querySelectorAll('[data-action="book-in-customer"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const customerId = btn.getAttribute('data-customer-id') || ''
      if (customerId && typeof onBookInForCustomer === 'function') {
        onBookInForCustomer(customerId, '')
      }
    })
  })

  wrapper.querySelectorAll('[data-action="book-in-customer-bike"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const customerId = btn.getAttribute('data-customer-id') || ''
      const bikeId = btn.getAttribute('data-bike-id') || ''
      if (customerId && typeof onBookInForCustomer === 'function') {
        onBookInForCustomer(customerId, bikeId)
      }
    })
  })

  wrapper.querySelectorAll('[data-action="toggle-customer-details"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cId = btn.getAttribute('data-customer-id')
      setExpandedCustomerId(getExpandedCustomerId() === cId ? null : cId)
      render()
    })
  })

  wrapper.querySelectorAll('[data-action="edit-customer"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cId = btn.getAttribute('data-customer-id')
      setEditingCustomerId(getEditingCustomerId() === cId ? null : cId)
      render()
    })
  })

  wrapper.querySelectorAll('[data-action="cancel-edit-customer"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setEditingCustomerId(null)
      render()
    })
  })

  wrapper.querySelectorAll('[data-action="save-edit-customer"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cId = btn.getAttribute('data-customer-id')
      const existing = localFirst.getCustomer(cId)
      if (!existing) return
      const name = wrapper.querySelector(`#edit-cust-name-${cId}`)?.value.trim() || ''
      const phone = wrapper.querySelector(`#edit-cust-phone-${cId}`)?.value.trim() || ''
      const email = wrapper.querySelector(`#edit-cust-email-${cId}`)?.value.trim() || ''
      const notes = wrapper.querySelector(`#edit-cust-notes-${cId}`)?.value.trim() || ''
      if (!name && !phone && !email) {
        setBanner('Please keep at least a name, phone number, or email.', 'error')
        return
      }
      localFirst
        .saveCustomer({ id: cId, name, phone, email, notes }, { propagateToBikes: true })
        .then((saved) => {
          setEditingCustomerId(null)
          setBanner(`Updated customer "${saved?.name || saved?.phone || 'Customer'}"!`, 'success')
        })
    })
  })

  wrapper.querySelectorAll('[data-action="delete-customer"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const cId = btn.getAttribute('data-customer-id')
      const existing = localFirst.getCustomer(cId)
      if (!existing) return
      localFirst.deleteCustomer(cId)
      if (getEditingCustomerId() === cId) setEditingCustomerId(null)
      if (getExpandedCustomerId() === cId) setExpandedCustomerId(null)
      if (getCustomerSearchQuery()) {
        // Keep current search query intact
      }
      setBanner(`Removed "${existing.name || existing.phone || 'Customer'}" from customer list.`, 'info')
    })
  })
}
