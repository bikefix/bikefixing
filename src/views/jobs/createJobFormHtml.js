import localFirst from '../../localFirst.js'
import { isBlankOrGenericDisplayName } from '../../core/geoPricing.js'
import { escapeAttr, escapeHtml } from '../viewUtils.js'
import { formatBikeShortLabel } from './CustomersPanel.js'
import { BOOKING_TRIAGE_ITEMS } from './RoleExtrasPanel.js'
import { t } from '../../i18n/index.js'

export function renderCreateJobFormHtml({
  allBikes, allCustomers, explicitNewBikeForCustomer,
  isCustomer, isShop, newJobCustomerSearchQuery, newJobPartSearchQuery,
  otherWorkshopBikes, prefillBikeColor, prefillCustomerEmail, prefillCustomerName,
  prefillCustomerPhone, prefillDropOff, prefillDue, prefillMake,
  prefillModel, prefillNotes, prefillTriage,
  preselectedBikeId, selectedBikeForCreate, selectedCustomerBikes, selectedCustomerForCreate,
  statusBannerMsg, statusBannerType
}) {
  return `        ${
          statusBannerMsg
            ? `<div class="status-banner status-banner-${statusBannerType}" data-testid="status-banner" style="margin-bottom: 10px;">
                <span>${escapeHtml(statusBannerMsg)}</span>
                <button type="button" id="btn-dismiss-banner" class="btn btn-text btn-sm">&times;</button>
              </div>`
            : ''
        }
        <div class="card edit-card jobs-panel booking-page-card" data-testid="create-job-panel">
          <div class="card-text">
            ${
              isCustomer
                ? `<div id="new-job-shop-context" data-testid="new-job-shop-context"></div>`
                : ''
            }
            ${
              isCustomer && localFirst.getSelectedShopId()
                ? (() => {
                    const profileName = String(localFirst.state?.profile?.displayName || '').trim()
                    const prefilledRiderName =
                      prefillCustomerName ||
                      selectedBikeForCreate?.customer?.name ||
                      (!isBlankOrGenericDisplayName(profileName) ? profileName : '')
                    return `
              <label class="form-field" style="margin-bottom: 10px;">
                <span>${escapeHtml(t('jobs.create.your_name_required'))}</span>
                <input
                  type="text"
                  id="new-customer-name"
                  data-testid="new-customer-name"
                  placeholder="${escapeAttr(t('jobs.create.enter_your_name'))}"
                  required
                  value="${escapeAttr(prefilledRiderName)}"
                />
              </label>
            `
                  })()
                : ''
            }
            ${
              isShop
                ? `
              <div class="reception-customer-picker" data-testid="reception-customer-picker">
                ${
                  selectedCustomerForCreate
                    ? `
                  <div class="selected-customer-chip" data-testid="selected-customer-chip">
                    <div>
                      <strong>${escapeHtml(t('jobs.create.returning_customer'))}</strong> ${escapeHtml(selectedCustomerForCreate.name || selectedCustomerForCreate.phone || selectedCustomerForCreate.email || t('jobs.create.customer_fallback'))}
                      ${selectedCustomerForCreate.phone ? `<span class="local-badge">&#128222; ${escapeHtml(selectedCustomerForCreate.phone)}</span>` : ''}
                      ${selectedCustomerForCreate.email ? `<span class="local-badge">&#9993; ${escapeHtml(selectedCustomerForCreate.email)}</span>` : ''}
                    </div>
                    <button type="button" id="btn-clear-selected-customer" class="btn btn-secondary btn-sm" data-testid="btn-new-customer-inline">
                      ${escapeHtml(t('jobs.create.new_different_customer'))}
                    </button>
                  </div>
                `
                    : ''
                }
                ${
                  selectedCustomerForCreate && selectedCustomerBikes.length > 1
                    ? `
                  <div class="customer-bike-picker" data-testid="customer-bike-options">
                    <div class="customer-bike-picker-label">
                      ${escapeHtml(t('jobs.create.choose_bike_for', { name: selectedCustomerForCreate.name || t('jobs.create.this_customer'), count: selectedCustomerBikes.length }))}
                    </div>
                    <div class="customer-picker-item-list">
                      ${selectedCustomerBikes
                        .map((b) => {
                          const makeModel = `${b.make || ''} ${b.model || ''}`.trim()
                          const label = formatBikeShortLabel(b) || 'Bike'
                          const meta = [
                            b.year,
                            b.bikeType,
                            b.frameNumber ? `#${b.frameNumber}` : ''
                          ]
                            .filter(Boolean)
                            .join(' · ')
                          const isSelected = preselectedBikeId === b.id
                          const swatchColor =
                            b.color && /^#[0-9a-f]{3,8}$/i.test(String(b.color).trim())
                              ? b.color
                              : ''
                          return `
                            <button
                              type="button"
                              class="customer-picker-option customer-bike-option ${isSelected ? 'active' : ''}"
                              data-action="pick-customer-bike"
                              data-bike-id="${escapeAttr(b.id)}"
                              data-testid="pick-customer-bike-${escapeAttr(b.id)}"
                              aria-pressed="${isSelected ? 'true' : 'false'}"
                            >
                              <span class="customer-bike-option-main">
                                ${
                                  swatchColor
                                    ? `<span class="customer-bike-swatch" style="background-color: ${escapeAttr(swatchColor)};" aria-hidden="true"></span>`
                                    : ''
                                }
                                <strong>${escapeHtml(label)}</strong>
                                ${
                                  b.displayName &&
                                  makeModel &&
                                  b.displayName.trim().toLowerCase() !== makeModel.toLowerCase()
                                    ? `<span class="panel-hint" style="margin:0;">(${escapeHtml(b.displayName.trim())})</span>`
                                    : ''
                                }
                              </span>
                              ${meta ? `<span class="panel-hint" style="margin:0;">${escapeHtml(meta)}</span>` : ''}
                            </button>
                          `
                        })
                        .join('')}
                      <button
                        type="button"
                        class="customer-picker-option customer-bike-option ${!preselectedBikeId && explicitNewBikeForCustomer ? 'active' : ''}"
                        data-action="pick-customer-bike"
                        data-bike-id=""
                        data-testid="pick-customer-bike-new"
                        aria-pressed="${!preselectedBikeId && explicitNewBikeForCustomer ? 'true' : 'false'}"
                      >
                        <span><strong>${escapeHtml(t('jobs.create.add_new_bike'))}</strong></span>
                      </button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${
                  !selectedCustomerForCreate && allCustomers.length > 0
                    ? `
                  <div class="customer-picker-dropdown" data-testid="new-job-customer-picker-dropdown">
                    <label class="form-field" style="margin-bottom: 0;">
                      <span>${escapeHtml(t('jobs.create.find_customer'))}</span>
                      <input
                        type="search"
                        id="new-job-customer-search"
                        data-testid="new-job-customer-search"
                        placeholder="${escapeAttr(t('jobs.create.find_customer_placeholder'))}"
                        value="${escapeAttr(newJobCustomerSearchQuery)}"
                      />
                    </label>
                    <div id="new-job-customer-results" class="customer-picker-results" data-testid="new-job-customer-results"></div>
                  </div>
                `
                    : ''
                }
              </div>

              <div class="form-row-3" data-testid="receptionist-top-customer-fields">
                <label class="form-field">
                  <span>${escapeHtml(isCustomer ? t('onboarding.your_name') : t('jobs.create.customer_name'))}</span>
                  <input type="text" id="new-customer-name" placeholder="${escapeAttr(t('jobs.create.name_placeholder'))}" value="${escapeAttr(
                    prefillCustomerName ||
                      selectedCustomerForCreate?.name ||
                      selectedBikeForCreate?.customer?.name ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>${escapeHtml(t('jobs.create.phone_number'))}</span>
                  <input type="tel" id="new-customer-phone" placeholder="${escapeAttr(t('jobs.create.phone_placeholder'))}" value="${escapeAttr(
                    prefillCustomerPhone ||
                      selectedCustomerForCreate?.phone ||
                      selectedBikeForCreate?.phone ||
                      selectedBikeForCreate?.customer?.phone ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>${escapeHtml(t('jobs.create.email_optional'))}</span>
                  <input type="email" id="new-customer-email" placeholder="${escapeAttr(t('jobs.create.email_optional'))}" value="${escapeAttr(
                    prefillCustomerEmail ||
                      selectedCustomerForCreate?.email ||
                      selectedBikeForCreate?.customer?.email ||
                      ''
                  )}" />
                </label>
              </div>
            `
                : ''
            }
            ${
              allBikes.length > 0
                ? `
              <label class="form-field">
                <span>${escapeHtml(
                  selectedCustomerForCreate
                    ? t('jobs.create.choose_saved_bike_for', {
                        name: selectedCustomerForCreate.name || t('jobs.create.customer_fallback')
                      })
                    : t('jobs.create.reuse_saved_bike')
                )}</span>
                <select id="new-job-bike-select" class="form-select" data-testid="new-job-bike-select">
                  <option value="">${escapeHtml(
                    selectedCustomerForCreate &&
                    selectedCustomerBikes.length > 1 &&
                    !explicitNewBikeForCustomer
                      ? t('jobs.create.select_or_add_for', {
                          name: selectedCustomerForCreate.name || t('jobs.create.customer_fallback')
                        })
                      : selectedCustomerForCreate?.name
                        ? t('jobs.create.create_new_bike_for', { name: selectedCustomerForCreate.name })
                        : t('jobs.create.create_new_bike')
                  )}</option>
                  ${
                    selectedCustomerForCreate && selectedCustomerBikes.length > 0
                      ? `
                    <optgroup label="${escapeAttr(
                      t('jobs.create.customers_bikes', {
                        name: selectedCustomerForCreate.name || t('jobs.create.customer_fallback')
                      })
                    )}">
                      ${selectedCustomerBikes
                        .map(
                          (b) => `
                          <option value="${escapeAttr(b.id)}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                            ${escapeHtml(formatBikeShortLabel(b) || t('jobs.create.bike_fallback'))}
                          </option>
                        `
                        )
                        .join('')}
                    </optgroup>
                  `
                      : ''
                  }
                  ${
                    otherWorkshopBikes.length > 0
                      ? selectedCustomerForCreate && selectedCustomerBikes.length > 0
                        ? `
                      <optgroup label="${escapeAttr(t('jobs.create.other_workshop_bikes'))}">
                        ${otherWorkshopBikes
                          .map(
                            (b) => `
                            <option value="${escapeAttr(b.id)}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                              ${escapeHtml(`${b.make || ''} ${b.model || ''}`.trim() || 'Bike')} ${b.customer?.name ? `(${escapeHtml(b.customer.name)})` : ''}
                            </option>
                          `
                          )
                          .join('')}
                      </optgroup>
                    `
                        : otherWorkshopBikes
                            .map(
                              (b) => `
                              <option value="${escapeAttr(b.id)}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                                ${escapeHtml(`${b.make || ''} ${b.model || ''}`.trim() || 'Bike')} ${b.customer?.name ? `(${escapeHtml(b.customer.name)})` : ''}
                              </option>
                            `
                            )
                            .join('')
                      : ''
                  }
                </select>
              </label>
            `
                : ''
            }

            <div class="form-row-2">
              <label class="form-field">
                <span>${escapeHtml(t('common.bike_make'))}</span>
                <input type="text" id="new-bike-make" placeholder="${escapeAttr(t('jobs.create.make_placeholder'))}" value="${escapeAttr(
                  prefillMake || (selectedBikeForCreate ? selectedBikeForCreate.make : '')
                )}" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('common.bike_model'))}</span>
                <input type="text" id="new-bike-model" placeholder="${escapeAttr(t('jobs.create.model_placeholder'))}" value="${escapeAttr(
                  prefillModel || (selectedBikeForCreate ? selectedBikeForCreate.model : '')
                )}" />
              </label>
            </div>

            <div class="form-row-2">
              <label class="form-field">
                <span>${escapeHtml(t('jobs.create.bike_colour'))}</span>
                <input type="color" id="new-bike-color" value="${escapeAttr(
                  prefillBikeColor || selectedBikeForCreate?.color || '#33B679'
                )}" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('jobs.create.due_date'))}</span>
                <input type="date" id="new-job-due" value="${escapeAttr(
                  prefillDue || localFirst.getTodayKey()
                )}" />
              </label>
            </div>

            <label class="form-field" style="margin-bottom: 10px;">
              <span>${escapeHtml(isCustomer ? t('jobs.create.preferred_dropoff') : t('jobs.create.dropoff_optional'))}</span>
              <input
                type="text"
                id="new-job-dropoff-time"
                data-testid="new-job-dropoff-time"
                placeholder="${escapeAttr(t('jobs.create.dropoff_placeholder'))}"
                value="${escapeAttr(prefillDropOff)}"
              />
            </label>

            <div class="part-picker-box" data-testid="new-job-part-picker">
              <label class="form-field" style="margin-bottom: 6px;">
                <span>${escapeHtml(t('jobs.create.add_parts_shop'))}</span>
                <input
                  type="search"
                  id="new-job-part-search"
                  data-testid="new-job-part-search"
                  placeholder="${escapeAttr(t('jobs.create.search_parts_placeholder'))}"
                  value="${escapeAttr(newJobPartSearchQuery)}"
                />
              </label>
              <div id="new-job-part-results" class="part-picker-results" data-testid="new-job-part-results"></div>
              <div id="new-job-other-part-form"></div>
              <div id="new-job-staged-parts" class="staged-parts-list" data-testid="new-job-staged-parts"></div>
            </div>

            <label class="form-field">
              <span>${escapeHtml(t('jobs.create.problem_notes'))}</span>
              <textarea id="new-job-notes" rows="3" placeholder="${escapeAttr(t('jobs.create.problem_notes_placeholder'))}">${escapeAttr(prefillNotes)}</textarea>
            </label>
            ${
              localFirst.isFeatureEnabled('shopBookingTriage')
                ? `
              <div data-testid="booking-triage-section" style="margin-top: 8px; padding: 10px; border: 1px solid var(--border-dark); border-radius: 8px;">
                <div style="font-weight:600; font-size:0.88rem; margin-bottom:6px;">&#128221; ${escapeHtml(t('jobs.create.quick_triage'))}</div>
                <div style="display:flex; flex-wrap:wrap; gap:10px;">
                  ${BOOKING_TRIAGE_ITEMS.map(
                    (item) => `
                    <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.86rem; cursor:pointer;">
                      <input type="checkbox" data-booking-triage-id="${escapeAttr(item.id)}" data-booking-triage-label="${escapeAttr(item.label)}" data-testid="chk-triage-${escapeAttr(item.id)}" ${prefillTriage.includes(item.id) ? 'checked' : ''} />
                      <span>${escapeHtml(item.label)}</span>
                    </label>
                  `
                  ).join('')}
                </div>
              </div>
            `
                : ''
            }
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-create" class="btn btn-secondary">${escapeHtml(t('common.cancel'))}</button>
            ${
              isShop
                ? `
              <button type="button" id="btn-save-to-booked-job" class="btn btn-secondary" data-testid="btn-save-to-booked-job">${escapeHtml(t('jobs.create.save_to_booked'))}</button>
              <button type="button" id="btn-save-to-todo-job" class="btn btn-primary" data-testid="btn-save-to-todo-job">${escapeHtml(t('jobs.create.save_to_todo'))}</button>
            `
                : `
              <button type="button" id="btn-save-job" class="btn btn-primary" data-testid="btn-save-new-job">${escapeHtml(
                isCustomer && localFirst.getSelectedShopId()
                  ? t('jobs.create.send_booking_request')
                  : t('jobs.create.save_job')
              )}</button>
            `
            }
          </div>
        </div>
      `
}
