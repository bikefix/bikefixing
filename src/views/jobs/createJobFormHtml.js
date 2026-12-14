import localFirst, { STATUSES } from '../../localFirst.js'
import { escapeAttr, escapeHtml } from '../viewUtils.js'
import { formatBikeShortLabel } from './CustomersPanel.js'
import { BOOKING_TRIAGE_ITEMS } from './RoleExtrasPanel.js'

export function renderCreateJobFormHtml({
  allBikes, allCustomers, displayName, explicitNewBikeForCustomer,
  isCustomer, isShop, newJobCustomerSearchQuery, newJobPartSearchQuery,
  otherWorkshopBikes, prefillBikeColor, prefillCustomerEmail, prefillCustomerName,
  prefillCustomerPhone, prefillDropOff, prefillDue, prefillMake,
  prefillModel, prefillNotes, prefillStatus, prefillTriage,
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
              isShop
                ? `
              <div class="reception-customer-picker" data-testid="reception-customer-picker">
                ${
                  selectedCustomerForCreate
                    ? `
                  <div class="selected-customer-chip" data-testid="selected-customer-chip">
                    <div>
                      <strong>Returning Customer:</strong> ${escapeHtml(selectedCustomerForCreate.name || selectedCustomerForCreate.phone || selectedCustomerForCreate.email || 'Customer')}
                      ${selectedCustomerForCreate.phone ? `<span class="local-badge">&#128222; ${escapeHtml(selectedCustomerForCreate.phone)}</span>` : ''}
                      ${selectedCustomerForCreate.email ? `<span class="local-badge">&#9993; ${escapeHtml(selectedCustomerForCreate.email)}</span>` : ''}
                    </div>
                    <button type="button" id="btn-clear-selected-customer" class="btn btn-secondary btn-sm" data-testid="btn-new-customer-inline">
                      + New / Different Customer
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
                      Choose a bike for ${escapeHtml(selectedCustomerForCreate.name || 'this customer')} (${selectedCustomerBikes.length} saved):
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
                        <span><strong>+ Add a New Bike</strong></span>
                      </button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${
                  !selectedCustomerForCreate && allCustomers.length > 0
                    ? `
                  <label class="form-field" style="margin-bottom: 6px;">
                    <span>Find a customer</span>
                    <input
                      type="search"
                      id="new-job-customer-search"
                      data-testid="new-job-customer-search"
                      placeholder="Search name, phone, email, or bike..."
                      value="${escapeAttr(newJobCustomerSearchQuery)}"
                    />
                  </label>
                  <div id="new-job-customer-results" class="customer-picker-results" data-testid="new-job-customer-results"></div>
                `
                    : ''
                }
              </div>

              <div class="form-row-3" data-testid="receptionist-top-customer-fields">
                <label class="form-field">
                  <span>${isCustomer ? 'Your Name' : 'Customer Name'}</span>
                  <input type="text" id="new-customer-name" placeholder="Name" value="${escapeAttr(
                    prefillCustomerName ||
                      selectedCustomerForCreate?.name ||
                      selectedBikeForCreate?.customer?.name ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>Phone Number</span>
                  <input type="tel" id="new-customer-phone" placeholder="Phone number" value="${escapeAttr(
                    prefillCustomerPhone ||
                      selectedCustomerForCreate?.phone ||
                      selectedBikeForCreate?.phone ||
                      selectedBikeForCreate?.customer?.phone ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>Email (optional)</span>
                  <input type="email" id="new-customer-email" placeholder="Email (optional)" value="${escapeAttr(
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
                <span>${
                  selectedCustomerForCreate
                    ? `Choose ${escapeHtml(selectedCustomerForCreate.name || 'Customer')}'s Saved Bike or Add New`
                    : 'Reuse a Saved Bike or Create a New Bike'
                }</span>
                <select id="new-job-bike-select" class="form-select" data-testid="new-job-bike-select">
                  <option value="">${
                    selectedCustomerForCreate &&
                    selectedCustomerBikes.length > 1 &&
                    !explicitNewBikeForCustomer
                      ? `Select a bike or add new for ${escapeHtml(selectedCustomerForCreate.name || 'Customer')}...`
                      : `+ Create a New Bike${selectedCustomerForCreate?.name ? ` for ${escapeHtml(selectedCustomerForCreate.name)}` : ''}`
                  }</option>
                  ${
                    selectedCustomerForCreate && selectedCustomerBikes.length > 0
                      ? `
                    <optgroup label="${escapeAttr(selectedCustomerForCreate.name || 'Customer')}'s Bikes">
                      ${selectedCustomerBikes
                        .map(
                          (b) => `
                          <option value="${escapeAttr(b.id)}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                            ${escapeHtml(formatBikeShortLabel(b) || 'Bike')}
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
                      <optgroup label="Other Workshop Bikes">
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
                <span>Bike Make</span>
                <input type="text" id="new-bike-make" placeholder="e.g. Brompton, Trek" value="${escapeAttr(
                  prefillMake || (selectedBikeForCreate ? selectedBikeForCreate.make : '')
                )}" />
              </label>
              <label class="form-field">
                <span>Bike Model</span>
                <input type="text" id="new-bike-model" placeholder="e.g. C Line, Domane" value="${escapeAttr(
                  prefillModel || (selectedBikeForCreate ? selectedBikeForCreate.model : '')
                )}" />
              </label>
            </div>

            ${
              !isShop
                ? `
              <div class="form-row-3">
                <label class="form-field">
                  <span>${isCustomer ? 'Your Name' : 'Customer Name'}</span>
                  <input type="text" id="new-customer-name" placeholder="Name" value="${escapeAttr(
                    prefillCustomerName ||
                      selectedBikeForCreate?.customer?.name ||
                      (isCustomer ? displayName : '')
                  )}" />
                </label>
                <label class="form-field">
                  <span>Phone</span>
                  <input type="tel" id="new-customer-phone" placeholder="Phone number" value="${escapeAttr(
                    prefillCustomerPhone ||
                      selectedBikeForCreate?.phone ||
                      selectedBikeForCreate?.customer?.phone ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>Email (optional)</span>
                  <input type="email" id="new-customer-email" placeholder="Email (optional)" value="${escapeAttr(
                    prefillCustomerEmail || selectedBikeForCreate?.customer?.email || ''
                  )}" />
                </label>
              </div>
            `
                : ''
            }

            <div class="${isCustomer ? 'form-row-2' : 'form-row-3'}">
              <label class="form-field">
                <span>Bike Colour</span>
                <input type="color" id="new-bike-color" value="${escapeAttr(
                  prefillBikeColor || selectedBikeForCreate?.color || '#33B679'
                )}" />
              </label>
              <label class="form-field">
                <span>Due Date</span>
                <input type="date" id="new-job-due" value="${escapeAttr(
                  prefillDue || localFirst.getTodayKey()
                )}" />
              </label>
              ${
                !isCustomer
                  ? `
              <label class="form-field">
                <span>Initial Status</span>
                <select id="new-job-status" class="form-select">
                  ${STATUSES.map(
                    (st) =>
                      `<option value="${st}" ${(prefillStatus || 'Booked') === st ? 'selected' : ''}>${st}</option>`
                  ).join('')}
                </select>
              </label>
              `
                  : ''
              }
            </div>

            <label class="form-field" style="margin-bottom: 10px;">
              <span>${isCustomer ? 'Preferred drop-off time' : 'Drop-off time (optional)'}</span>
              <input
                type="text"
                id="new-job-dropoff-time"
                data-testid="new-job-dropoff-time"
                placeholder="e.g. Tomorrow at 9:30"
                value="${escapeAttr(prefillDropOff)}"
              />
            </label>

            <div class="part-picker-box" data-testid="new-job-part-picker">
              <label class="form-field" style="margin-bottom: 6px;">
                <span>Add parts from the shop</span>
                <input
                  type="search"
                  id="new-job-part-search"
                  data-testid="new-job-part-search"
                  placeholder="Search parts or categories..."
                  value="${escapeAttr(newJobPartSearchQuery)}"
                />
              </label>
              <div id="new-job-part-results" class="part-picker-results" data-testid="new-job-part-results"></div>
              <div id="new-job-other-part-form"></div>
              <div id="new-job-staged-parts" class="staged-parts-list" data-testid="new-job-staged-parts"></div>
            </div>

            <label class="form-field">
              <span>Problem notes</span>
              <textarea id="new-job-notes" rows="3" placeholder="e.g. Slipping gears, rear brake cable...">${escapeAttr(prefillNotes)}</textarea>
            </label>
            ${
              localFirst.isFeatureEnabled('shopBookingTriage')
                ? `
              <div data-testid="booking-triage-section" style="margin-top: 8px; padding: 10px; border: 1px solid var(--border-dark); border-radius: 8px;">
                <div style="font-weight:600; font-size:0.88rem; margin-bottom:6px;">&#128221; Quick Equipment Triage</div>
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
            <button type="button" id="btn-cancel-create" class="btn btn-secondary">Cancel</button>
            ${
              isShop
                ? `
              <button type="button" id="btn-save-job" class="btn btn-secondary" data-testid="btn-save-new-job">Save Job</button>
              <button type="button" id="btn-book-in-qr" class="btn btn-primary" data-testid="btn-book-in-qr">Book In &amp; Show Tracking QR</button>
            `
                : `
              <button type="button" id="btn-save-job" class="btn btn-primary" data-testid="btn-save-new-job">${
                isCustomer && localFirst.getSelectedShopId()
                  ? 'Send Booking Request'
                  : 'Save Job'
              }</button>
            `
            }
          </div>
        </div>
      `
}
