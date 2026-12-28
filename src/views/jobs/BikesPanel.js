import localFirst from '../../localFirst.js'
import { formatUserError } from '../../core/errorMessages.js'
import {
  escapeAttr,
  escapeHtml,
  renderBikeHistoryEntryHtml,
  triggerFileDownload
} from '../viewUtils.js'
import { renderBikeMaintenanceHtml, buildBikePassportPrintHtml } from './RoleExtrasPanel.js'
import { t, tn } from '../../i18n/index.js'

export function renderAddBikePanelHtml({ isCustomer, displayName }) {
  return `
    <div class="card edit-card jobs-panel" data-testid="add-bike-panel">
      <div class="card-title">
        <h2>${escapeHtml(t('bikes.add_heading'))}</h2>
      </div>
      <div class="card-text">
        <div class="form-row-3">
          <label class="form-field">
            <span>${escapeHtml(t('common.bike_make'))}</span>
            <input type="text" id="bike-form-make" placeholder="${escapeAttr(t('jobs.create.make_placeholder'))}" />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('common.bike_model'))}</span>
            <input type="text" id="bike-form-model" placeholder="${escapeAttr(t('jobs.create.model_placeholder'))}" />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('bikes.colour_label'))}</span>
            <input type="color" id="bike-form-color" value="#33B679" />
          </label>
        </div>
        <div class="form-row-3">
          <label class="form-field">
            <span>${escapeHtml(isCustomer ? t('bikes.owner_cyclist') : t('bikes.owner_customer'))}</span>
            <input type="text" id="bike-form-owner" value="${isCustomer ? escapeAttr(displayName) : ''}" placeholder="${escapeAttr(t('bikes.owner_placeholder'))}" />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('bikes.phone_reception'))}</span>
            <input type="tel" id="bike-form-phone" placeholder="${escapeAttr(t('checkin.phone_placeholder'))}" />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('bikes.frame_or_notes'))}</span>
            <input type="text" id="bike-form-notes" placeholder="${escapeAttr(t('bikes.notes_placeholder'))}" />
          </label>
        </div>
      </div>
      <div class="card-actions">
        <button type="button" id="btn-cancel-add-bike" class="btn btn-secondary">${escapeHtml(t('common.cancel'))}</button>
        <button type="button" id="btn-save-bike" class="btn btn-primary" data-testid="btn-save-bike">${escapeHtml(t('bikes.save_bike'))}</button>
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
  visibleBikesLimit = 24,
  isCustomer = false,
  showAddBikeForm = false
}) {
  const visibleBikes = bikesCollapsed ? [] : allBikes.slice(0, visibleBikesLimit)
  const remainingBikes = bikesCollapsed ? 0 : Math.max(0, allBikes.length - visibleBikes.length)
  const custRemindersOn = localFirst.isFeatureEnabled('custReminders')
  const custPassportOn = localFirst.isFeatureEnabled('custPassport')
  const custSeasonalOn = localFirst.isFeatureEnabled('custSeasonalAlerts')
  return `
    <div class="card edit-card bikes-garage-card" data-testid="bikes-list-section">
      <div class="card-title job-card-header">
        <h3>${escapeHtml(t('bikes.heading'))}</h3>
        <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <button
            type="button"
            id="btn-import-bike-history"
            data-testid="btn-import-bike-history"
            class="btn btn-secondary btn-sm"
          >
            &#128229; ${escapeHtml(t('bikes.import_history_btn'))}
          </button>
          <input
            type="file"
            id="input-import-bike-history"
            data-testid="input-import-bike-history"
            accept=".json,application/json"
            style="display:none;"
          />
          <input
            type="file"
            id="input-import-into-bike-history"
            data-testid="input-import-into-bike-history"
            accept=".json,application/json"
            style="display:none;"
          />
          ${
            allBikes.length > 0
              ? `<button type="button" id="btn-toggle-bikes-collapsed" data-testid="btn-toggle-bikes-collapsed" class="btn btn-text btn-sm">
                  ${bikesCollapsed ? `${escapeHtml(t('bikes.show_bikes'))} &#9660;` : `${escapeHtml(t('sync.hide_btn'))} &#9650;`}
                </button>`
              : ''
          }
        </div>
      </div>
      ${
        bikesCollapsed
          ? ''
          : `<div class="card-text">
        ${
          allBikes.length === 0
            ? `<p class="panel-hint">${escapeHtml(t('bikes.empty_list'))}</p>`
            : `<div id="bike-passport-print-container"></div>
              <div class="bikes-grid">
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
                      <div class="bike-item-card" data-bike-id="${escapeAttr(bike.id)}" style="border-left: 4px solid ${escapeAttr(bike.color || '#33B679')};">
                        <div class="job-card-header">
                          <div>
                            <span class="bike-color-pill" style="background:${escapeAttr(bike.color || '#33B679')};color:${textFg}">
                              ${escapeAttr(bike.make || '')} ${escapeAttr(bike.model || '')}
                            </span>
                            ${bike.frameNumber ? `<span class="local-badge">FR: ${escapeHtml(bike.frameNumber)}</span>` : ''}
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
                              ${escapeHtml(isEditingBike ? t('bikes.close_edit') : t('bikes.edit_btn'))}
                            </button>
                            <button
                              type="button"
                              class="btn btn-primary btn-sm"
                              data-action="new-job-for-bike"
                              data-bike-id="${bike.id}"
                            >
                              ${escapeHtml(t('bikes.add_job_btn'))}
                            </button>
                            <button
                              type="button"
                              class="btn btn-secondary btn-sm"
                              data-action="toggle-bike-history"
                              data-bike-id="${bike.id}"
                            >
                              ${escapeHtml(t('bikes.history_btn', { count: historyCount }))} ${isExpanded ? '&#9650;' : '&#9660;'}
                            </button>
                            ${
                              isShop && bikeJobs.length > 0
                                ? `<button type="button" class="btn btn-text btn-sm" data-action="filter-by-bike" data-bike-id="${bike.id}">
                                    ${escapeHtml(tn('status.jobs_count', bikeJobs.length))}
                                  </button>`
                                : ''
                            }
                          </div>
                        </div>

                        ${
                          custPassportOn || custRemindersOn || custSeasonalOn
                            ? renderBikeMaintenanceHtml(bike, {
                                app,
                                passportEnabled: custPassportOn,
                                remindersEnabled: custRemindersOn,
                                seasonalEnabled: custSeasonalOn
                              })
                            : ''
                        }

                        ${
                          isEditingBike
                            ? `
                          <div class="bike-history-drawer" data-testid="edit-bike-form-${bike.id}">
                            <h4>${escapeHtml(t('bikes.edit_heading'))}</h4>
                            <div class="form-row-3">
                              <label class="form-field">
                                <span>${escapeHtml(t('common.bike_make'))}</span>
                                <input type="text" id="edit-bike-make-${bike.id}" value="${escapeAttr(bike.make)}" />
                              </label>
                              <label class="form-field">
                                <span>${escapeHtml(t('common.bike_model'))}</span>
                                <input type="text" id="edit-bike-model-${bike.id}" value="${escapeAttr(bike.model)}" />
                              </label>
                              <label class="form-field">
                                <span>${escapeHtml(t('bikes.colour_label'))}</span>
                                <input type="color" id="edit-bike-color-${bike.id}" value="${escapeAttr(bike.color || '#33B679')}" />
                              </label>
                            </div>
                            <div class="form-row-3">
                              <label class="form-field">
                                <span>${escapeHtml(isCustomer ? t('bikes.owner_cyclist') : t('bikes.owner_customer'))}</span>
                                <input type="text" id="edit-bike-owner-${bike.id}" value="${escapeAttr(bike.customer?.name || '')}" />
                              </label>
                              <label class="form-field">
                                <span>${escapeHtml(t('jobs.create.phone_number'))}</span>
                                <input type="tel" id="edit-bike-phone-${bike.id}" value="${escapeAttr(bike.phone || bike.customer?.phone || '')}" />
                              </label>
                              <label class="form-field">
                                <span>${escapeHtml(t('invoice.notes_heading'))}</span>
                                <input type="text" id="edit-bike-notes-${bike.id}" value="${escapeAttr(bike.notes || '')}" />
                              </label>
                            </div>
                            <div class="card-actions" style="padding-top: 4px;">
                              <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-bike">${escapeHtml(t('common.cancel'))}</button>
                              <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-bike" data-bike-id="${bike.id}" data-testid="btn-save-edit-bike-${bike.id}">${escapeHtml(t('bikes.save_bike'))}</button>
                            </div>
                          </div>
                        `
                            : ''
                        }

                        ${
                          isExpanded
                            ? `
                          <div class="bike-history-drawer" data-testid="bike-history-drawer-${bike.id}">
                            <h4>${escapeHtml(t('bikes.history_drawer_heading'))}</h4>
                            <div class="form-row-3 add-bike-history-form">
                              <input type="date" id="bh-date-${bike.id}" value="${localFirst.getTodayKey()}" />
                              <input type="text" id="bh-title-${bike.id}" placeholder="${escapeAttr(t('bikes.history_what_done'))}" />
                              <input type="text" id="bh-notes-${bike.id}" placeholder="${escapeAttr(t('bikes.history_notes_placeholder'))}" />
                            </div>
                            <div class="card-actions" style="padding-top: 6px;">
                              <button
                                type="button"
                                class="btn btn-secondary btn-sm"
                                data-action="add-bike-history"
                                data-bike-id="${bike.id}"
                              >
                                ${escapeHtml(t('job.add_to_bike_history'))}
                              </button>
                              <button
                                type="button"
                                class="btn btn-secondary btn-sm"
                                data-action="export-bike-history"
                                data-testid="btn-export-bike-history-${escapeAttr(bike.id)}"
                                data-bike-id="${escapeAttr(bike.id)}"
                              >
                                &#128228; ${escapeHtml(t('job.export_bike_history'))}
                              </button>
                              <button
                                type="button"
                                class="btn btn-secondary btn-sm"
                                data-action="import-into-bike-history"
                                data-testid="btn-import-into-bike-history-${escapeAttr(bike.id)}"
                                data-bike-id="${escapeAttr(bike.id)}"
                              >
                                &#128229; ${escapeHtml(t('bikes.import_history_file'))}
                              </button>
                            </div>

                            <div class="job-logs-list" style="margin-top: 10px;">
                              ${
                                fullHistory.length === 0
                                  ? `<p class="panel-hint">${escapeHtml(t('bikes.no_history_yet'))}</p>`
                                  : fullHistory
                                      .map((h) => {
                                        const jobStillExists = Boolean(
                                          h.jobId &&
                                            (localFirst.state?.jobs || []).some(
                                              (j) => j && j.id === h.jobId
                                            )
                                        )
                                        return renderBikeHistoryEntryHtml(h, { app, jobStillExists })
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
                        ${escapeHtml(t('bikes.show_more_bikes', { remaining: remainingBikes }))}
                      </button>
                    </div>`
                  : ''
              }`
        }
      </div>`
      }
      <div class="job-meta-row" style="margin-top: 10px;" data-testid="bikes-summary">
        ${escapeHtml(t('bikes.total_bikes', { count: allBikes.length }))}
      </div>
      ${
        isCustomer
          ? `<div class="card-actions" style="padding-top: 10px;">
              <button type="button" id="btn-toggle-add-bike" class="btn btn-secondary btn-sm" data-testid="btn-add-bike">
                ${escapeHtml(showAddBikeForm ? t('bikes.close_bike_form') : t('bikes.add_bike_btn'))}
              </button>
            </div>`
          : ''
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
      setBanner(t('bikes.updated_banner', { bike: `${make} ${model}` }), 'success')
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
      setBanner(t('bikes.saved_banner', { bike: `${make} ${model}` }), 'success')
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

  wrapper.querySelectorAll('[data-action="export-bike-history"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      try {
        const bundle = localFirst.exportBikeHistoryBundle(bId)
        const filename = localFirst.getBikeHistoryExportFilename(bundle)
        triggerFileDownload(JSON.stringify(bundle, null, 2), filename, 'application/json')
        const bikeTitle = [bundle.bike?.make, bundle.bike?.model].filter(Boolean).join(' ') || 'bike'
        setBanner(
          `Exported ${bundle.history.length} bike history record${bundle.history.length === 1 ? '' : 's'} for "${bikeTitle}" to ${filename}.`,
          'success'
        )
      } catch (err) {
        setBanner(formatUserError(err, { fallback: 'Could not export bike history.' }), 'error')
      }
    })
  })

  async function readUploadedJsonText(file) {
    if (file && typeof file.text === 'function') {
      return await file.text()
    }
    return await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(reader.error || new Error('Could not read file'))
      reader.readAsText(file)
    })
  }

  async function importHistoryFromFileInput(inputEl, targetBikeId = '') {
    const file = inputEl?.files?.[0]
    if (!file) return
    try {
      const rawText = await readUploadedJsonText(file)
      const res = await localFirst.importBikeHistoryBundle(
        rawText,
        targetBikeId ? { targetBikeId } : {}
      )
      setExpandedBikeHistoryId(res.bike.id)
      const bikeTitle = [res.bike?.make, res.bike?.model].filter(Boolean).join(' ') || 'Bike'
      const sigSummary =
        res.verifiedSignatures > 0
          ? ` (${res.verifiedSignatures} signed record${res.verifiedSignatures === 1 ? '' : 's'} verified)`
          : ''
      if (res.invalidSignatures > 0) {
        setBanner(
          `Imported ${res.importedEntries} record${res.importedEntries === 1 ? '' : 's'} for "${bikeTitle}", but ${res.invalidSignatures} signature(s) failed verification.`,
          'error'
        )
      } else {
        setBanner(
          `${res.isNewBike ? 'Imported bike' : 'Updated bike'} "${bikeTitle}" with ${res.importedEntries} history record${res.importedEntries === 1 ? '' : 's'}${sigSummary}!`,
          'success'
        )
      }
      render()
    } catch (err) {
      setBanner(
        formatUserError(err, { fallback: err?.message || 'Could not import bike history file.' }),
        'error'
      )
    } finally {
      if (inputEl) inputEl.value = ''
    }
  }

  const importBikeHistoryBtn = wrapper.querySelector('#btn-import-bike-history')
  const importBikeHistoryInput = wrapper.querySelector('#input-import-bike-history')
  if (importBikeHistoryBtn && importBikeHistoryInput) {
    importBikeHistoryBtn.addEventListener('click', () => importBikeHistoryInput.click())
    importBikeHistoryInput.addEventListener('change', () => {
      importHistoryFromFileInput(importBikeHistoryInput)
    })
  }

  let pendingTargetBikeId = ''
  const importIntoBikeHistoryInput = wrapper.querySelector('#input-import-into-bike-history')
  wrapper.querySelectorAll('[data-action="import-into-bike-history"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      pendingTargetBikeId = btn.getAttribute('data-bike-id') || ''
      if (importIntoBikeHistoryInput) importIntoBikeHistoryInput.click()
    })
  })
  if (importIntoBikeHistoryInput) {
    importIntoBikeHistoryInput.addEventListener('change', () => {
      const targetId = pendingTargetBikeId
      pendingTargetBikeId = ''
      importHistoryFromFileInput(importIntoBikeHistoryInput, targetId)
    })
  }

  wrapper.querySelectorAll('[data-action="quick-care-log"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const title = btn.getAttribute('data-care-title') || ''
      const notes = btn.getAttribute('data-care-notes') || ''
      if (!bId || !title) return
      localFirst.addBikeHistoryEntry(bId, { date: localFirst.getTodayKey(), title, notes }).then(() => {
        setBanner(t('bikes.logged_care_banner', { title }), 'success')
        render()
      })
    })
  })

  wrapper.querySelectorAll('[data-action="add-preset-reminder"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const title = btn.getAttribute('data-rem-title') || ''
      const intervalDays = parseInt(btn.getAttribute('data-rem-days') || '30', 10)
      if (!bId || !title) return
      localFirst.saveBikeReminder(bId, { title, intervalDays }).then(() => {
        setBanner(t('bikes.added_reminder_banner', { title, days: intervalDays }), 'success')
        render()
      })
    })
  })

  wrapper.querySelectorAll('[data-action="add-custom-reminder"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const title = wrapper.querySelector(`#rem-title-${bId}`)?.value.trim() || ''
      const intervalDays = parseInt(wrapper.querySelector(`#rem-days-${bId}`)?.value || '30', 10)
      if (!bId || !title) return
      localFirst.saveBikeReminder(bId, { title, intervalDays }).then(() => {
        setBanner(t('bikes.added_reminder_banner', { title, days: intervalDays }), 'success')
        render()
      })
    })
  })

  wrapper.querySelectorAll('[data-action="complete-bike-reminder"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const rId = btn.getAttribute('data-reminder-id')
      if (!bId || !rId) return
      localFirst.completeBikeReminder(bId, rId).then(() => {
        setBanner(t('bikes.completed_reminder_banner'), 'success')
        render()
      })
    })
  })

  wrapper.querySelectorAll('[data-action="delete-bike-reminder"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const rId = btn.getAttribute('data-reminder-id')
      if (!bId || !rId) return
      localFirst.deleteBikeReminder(bId, rId).then(() => render())
    })
  })

  wrapper.querySelectorAll('[data-action="print-bike-passport"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const bId = btn.getAttribute('data-bike-id')
      const bike = localFirst.getBike(bId)
      const slot = wrapper.querySelector('#bike-passport-print-container')
      if (!bike || !slot) return
      slot.innerHTML = buildBikePassportPrintHtml(bike)
      slot.querySelector('#btn-passport-print-now')?.addEventListener('click', () => {
        if (typeof window !== 'undefined' && typeof window.print === 'function') {
          try {
            window.print()
          } catch {
            // ignore in headless/jsdom
          }
        }
      })
      slot.querySelector('#btn-passport-close')?.addEventListener('click', () => {
        slot.innerHTML = ''
      })
    })
  })
}
