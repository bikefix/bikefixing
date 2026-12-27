import localFirst, { STATUSES } from '../../localFirst.js'
import { renderSafeMarkdown } from '../../markdown.js'
import {
  formatMoney,
  calcPrice,
  escapeHtml,
  escapeAttr,
  preserveEmulatorQuery,
  renderBikeHistoryEntryHtml
} from '../viewUtils.js'
import { buildPrintableTicketHtml } from '../printTicket.js'
import {
  renderChatMarkdownPreviewHtml,
  renderConversationEndedBannerHtml,
  renderChatSoundButtonHtml,
  renderChatNotificationWarningHtml
} from '../chat/chatHelpers.js'
import { renderVoiceRecordControlsHtml } from '../chat/voiceRecorder.js'
import {
  MECH_REPAIR_BUNDLES,
  BENCH_CHECK_ITEMS,
  CHAT_QUICK_TEMPLATES
} from '../jobs/RoleExtrasPanel.js'
import { renderAwaitingPartsHtml } from '../jobs/AwaitingPartsPanel.js'

export function renderReadyMessageModalHtml({ job, defaultMessage, currentMessage }) {
  const initial = currentMessage || defaultMessage || 'Your bike is ready for collection!'
  return `
    <div class="card edit-card ready-message-modal" data-testid="ready-message-modal">
      <div class="card-title">
        <h3>&#128690; Set Ready Message for ${escapeHtml(job.name)}</h3>
      </div>
      <div class="card-text">
        <p class="panel-hint" style="margin: 0 0 8px;">
          Customise the message sent to the customer when this bike is marked Ready.
        </p>
        <label class="form-field" style="margin: 0;">
          <span>Ready Message</span>
          <textarea
            id="ready-message-input"
            data-testid="ready-message-input"
            rows="3"
            style="width: 100%;">${escapeHtml(initial)}</textarea>
        </label>
        <div class="panel-hint" style="margin: 6px 0 0; font-size: 0.82rem; color: var(--text-secondary);">
          Leave blank to use the default: <strong>${escapeHtml(defaultMessage || 'Your bike is ready for collection!')}</strong>
        </div>
      </div>
      <div class="card-actions" style="justify-content: flex-end; gap: 8px;">
        <button type="button" id="btn-ready-message-cancel" data-testid="btn-ready-message-cancel" class="btn btn-secondary btn-sm">Cancel</button>
        <button type="button" id="btn-ready-message-confirm" data-testid="btn-ready-message-confirm" class="btn btn-primary btn-sm">Set &amp; Move to Ready</button>
      </div>
    </div>
  `
}

export function renderJobDetailHtml({
  job, role, isCustomer, st,
  isReadOnly, isShared, links, linkedBike,
  sharedParticipantsHtml, bikeColor, bikeFullHistory, logDates,
  showBookingWorkflow, isPreSharedShopBooking, isSignedOff, isCustomerLocked,
  canEditPartsLabour, isBookingAccepted, canDecideBooking, canManageConfirmedBooking,
  isJobCompleted, isCollected, isInvoicePaid, isWalkInCheckIn,
  walkInNeedsDetails, canAddWorkshopLog, canSignOff, featureOptions,
  bikeConsumablesRecall, customerVisitRecall, isDetailEditOpen, directDropOffTime,
  chatSoundOn, activePrintMode, app, benchChecks,
  statusBanner, statusDropdownOpen, voiceRecorder, jobMoreOpen,
  needsRiderChatName = false, notificationPermission = 'unsupported'
}) {
  return `      ${activePrintMode ? buildPrintableTicketHtml(job, activePrintMode, app) : ''}

      ${statusBanner ? `<div class="status-banner status-banner-info" data-testid="job-status-banner">${escapeHtml(statusBanner)}</div>` : ''}

      ${
        isWalkInCheckIn && walkInNeedsDetails
          ? isCustomer
            ? `
              <div class="status-banner status-banner-success" data-testid="walkin-customer-status-banner">
                <span>
                  &#9989; <strong>Checked in at ${escapeHtml(job.booking?.shopName || job.shopName || 'Bike Shop')}${job.booking?.deskCode ? ` (Ticket #${escapeHtml(job.booking.deskCode)})` : ''}!</strong>
                  Ticket claimed. The workshop is adding your bike and repair details.
                </span>
              </div>
            `
            : `
              <div class="status-banner status-banner-info" data-testid="walkin-staff-alert-banner">
                <span>
                  &#128690; <strong>Walk-In Customer Check-In${job.booking?.deskCode ? ` <code data-testid="walkin-ticket-code-badge">#${escapeHtml(job.booking.deskCode)}</code>` : ''}:</strong>
                  ${escapeHtml(job.customer?.name || 'Customer')} claimed this ticket. Add details below to send it to <strong>To-Do</strong>; parts can come later.
                </span>
              </div>
            `
          : job.booking &&
              !job.booking.selfBooked &&
              !isWalkInCheckIn &&
              (job.booking.status === 'accepted' ||
                job.booking.status === 'rejected' ||
                job.booking.status === 'cancelled') &&
              !localFirst.isNotificationDismissed(
                localFirst.getBookingDecisionNotificationId(job)
              )
            ? job.booking.status === 'accepted'
              ? isCustomer
                ? `
              <div class="status-banner status-banner-success" data-testid="booking-decision-alert" data-booking-status="accepted">
                <span>
                  &#9989; <strong>${
                    job.booking.rescheduledAt
                      ? 'Rescheduled'
                      : job.booking.instantBooked
                        ? 'Confirmed (Instant Booking)'
                        : 'Accepted'
                  }</strong> by ${escapeHtml(job.booking.shopName || job.shopName || 'Bike Shop')}!
                  ${job.booking.shopConfirmedTime ? `Confirmed drop-off time: <strong>${escapeHtml(job.booking.shopConfirmedTime)}</strong>.` : ''}
                  ${job.booking.customerDropOffTime ? ` (${isCustomer ? 'You requested' : 'Customer requested'}: ${escapeHtml(job.booking.customerDropOffTime)})` : ''}
                </span>
                <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(localFirst.getBookingDecisionNotificationId(job))}" data-testid="btn-dismiss-booking-alert" aria-label="Dismiss notification">&times;</button>
              </div>
            `
                : ''
              : job.booking.status === 'cancelled'
                ? `
              <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="cancelled">
                <span>
                  &#10060; <strong>Cancelled</strong> by ${escapeHtml(job.booking.shopName || job.shopName || 'Bike Shop')}.
                  Reason: <strong>${escapeHtml(job.booking.cancellationReason || job.booking.rejectionReason || 'No reason provided')}</strong>
                </span>
                <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(localFirst.getBookingDecisionNotificationId(job))}" data-testid="btn-dismiss-booking-alert" aria-label="Dismiss notification">&times;</button>
              </div>
            `
                : `
              <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="rejected">
                <span>
                  &#10060; <strong>Rejected</strong> by ${escapeHtml(job.booking.shopName || job.shopName || 'Bike Shop')}.
                  Reason: <strong>${escapeHtml(job.booking.rejectionReason || 'No reason provided')}</strong>
                </span>
                <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(localFirst.getBookingDecisionNotificationId(job))}" data-testid="btn-dismiss-booking-alert" aria-label="Dismiss notification">&times;</button>
              </div>
            `
            : ''
      }

      <div class="card edit-card" data-testid="job-chat-card">
        <div class="card-text" style="padding: 0;">
          <div id="job-chat-messages" class="job-chat-messages">
            ${
              !job.conversationEnded
                ? renderChatMarkdownPreviewHtml({
                    id: 'job-chat-markdown-preview',
                    testId: 'chat-markdown-preview'
                  })
                : ''
            }
          </div>
          ${renderConversationEndedBannerHtml(job.conversationEnded)}
          ${
            !isCustomer && !job.conversationEnded && featureOptions.mechChatTemplates
              ? `
            <div data-testid="chat-quick-templates" style="display:flex; gap:6px; flex-wrap:wrap; margin: 8px 0;">
              ${CHAT_QUICK_TEMPLATES.map(
                (t) =>
                  `<button type="button" class="btn btn-text btn-sm" data-chat-template="${escapeHtml(t.text)}">${escapeHtml(t.label)}</button>`
              ).join('')}
            </div>
          `
              : ''
          }
          ${
            isCustomer && !job.conversationEnded
              ? renderChatNotificationWarningHtml({
                  permission: notificationPermission,
                  jobId: job.id
                })
              : ''
          }
          ${
            needsRiderChatName && !job.conversationEnded
              ? `<input
                  type="text"
                  id="chat-rider-name-input"
                  data-testid="chat-rider-name-input"
                  placeholder="Your name (required to chat)"
                  class="chat-guest-name-input"
                  required
                />`
              : ''
          }
          <div class="chat-input-row" style="align-items: flex-end; margin-top: 8px; margin-bottom: 0;">
            <textarea
              rows="1"
              id="chat-msg-input"
              placeholder="${job.conversationEnded ? 'Conversation ended by other user' : 'Write a message about this bike...'}"
              ${job.conversationEnded ? 'disabled' : ''}
            ></textarea>
            ${renderVoiceRecordControlsHtml({
              ...voiceRecorder.getState(),
              disabled: Boolean(job.conversationEnded)
            })}
            ${renderChatSoundButtonHtml(chatSoundOn)}
            <button type="button" id="btn-send-chat" class="btn btn-primary btn-sm" style="flex-shrink: 0;" ${job.conversationEnded ? 'disabled' : ''}>Send</button>
          </div>
        </div>
      </div>

      <div class="card edit-card" data-testid="job-main-card" style="border-top: 5px solid ${escapeAttr(bikeColor)};">
        <div class="card-title job-detail-header">
          <div class="job-detail-title-row">
            <h2>${escapeHtml(job.name)}</h2>
            <div class="status-pipeline status-dropdown job-header-status" data-testid="job-status-dropdown">
              <button
                type="button"
                id="btn-status-dropdown"
                data-testid="btn-status-dropdown"
                class="status-step-btn active status-dropdown-trigger"
                aria-haspopup="listbox"
                aria-expanded="${statusDropdownOpen ? 'true' : 'false'}"
              >
                <span data-testid="job-current-status">${st}</span>
                <span class="status-dropdown-caret" aria-hidden="true">${statusDropdownOpen ? '&#9652;' : '&#9662;'}</span>
              </button>
              <div
                class="status-dropdown-menu ${statusDropdownOpen ? 'open' : ''}"
                data-testid="status-dropdown-menu"
                role="listbox"
                aria-label="Job status stages"
              >
                ${STATUSES.map((s) => {
                  const stepAllowed = localFirst.canUpdateJobStatusTo(job, s, role)
                  return `
                    <button
                      type="button"
                      class="status-step-btn ${s === st ? 'active' : ''} ${job[s] ? 'completed' : ''}"
                      data-status-step="${s}"
                      role="option"
                      aria-selected="${s === st ? 'true' : 'false'}"
                      ${stepAllowed ? '' : 'disabled'}
                    >
                      ${s}
                    </button>
                  `
                }).join('')}
              </div>
            </div>
          </div>
          <div class="job-detail-sub">
            ${job.customer?.name ? `<span> ${escapeHtml(job.customer.name)}</span>` : ''}
            ${job.phone || job.customer?.phone ? `<span>${escapeHtml(job.phone || job.customer.phone)}</span>` : ''}
            ${!showBookingWorkflow && directDropOffTime ? `<span><strong>Drop-off:</strong> ${escapeHtml(directDropOffTime)}</span>` : ''}
          </div>
        </div>

        <div class="card-text">
          ${
            isJobCompleted
              ? `
          <div class="completed-invoice-callout ${isInvoicePaid ? 'is-paid' : ''}" data-testid="completed-invoice-callout">
            <div class="completed-invoice-callout-body">
              <div class="completed-invoice-callout-title">
                ${
                  isInvoicePaid
                    ? '&#9989; Job Completed &mdash; Invoice Paid'
                    : '&#129534; Job Completed &mdash; Invoice Ready'
                }
              </div>
              <div class="completed-invoice-callout-meta">
                <span><strong>Status:</strong> ${escapeHtml(st)}</span>
                <span><strong>Total:</strong> ${calcPrice(job.services, app)}</span>
                ${
                  job.invoice?.invoiceNumber
                    ? `<span><strong>Ref:</strong> ${escapeHtml(job.invoice.invoiceNumber)}</span>`
                    : ''
                }
              </div>
            </div>
            <a
              href="/jobs/${encodeURIComponent(job.id)}/invoice"
              class="btn btn-primary completed-invoice-callout-btn"
              data-testid="btn-prominent-invoice"
            >
              &#129534; ${isCustomer ? 'View Invoice' : 'Open &amp; Print Invoice'} &rarr;
            </a>
          </div>
          `
              : ''
          }
          ${
            isSignedOff
              ? `
          <div class="job-signoff-banner" data-testid="job-signoff-banner">
            <div class="job-signoff-banner-header">
              <div>
                <strong>&#9989; Signed Off by ${escapeHtml(job.signOff.shopName || job.shopName || 'Bike Shop')}</strong>
                <div class="job-signoff-meta">
                  <span>Signed by <strong>${escapeHtml(job.signOff.signedByName || 'Workshop Staff')}</strong>${job.signOff.signedDate ? ` on ${escapeHtml(job.signOff.signedDate)}` : ''}</span>
                  ${job.signOff.invoiceNumber ? `<span>&bull; Ref: ${escapeHtml(job.signOff.invoiceNumber)}</span>` : ''}
                </div>
              </div>
              <span
                class="signoff-verify-pill"
                data-testid="job-signoff-verify-badge"
                data-signoff-verify-badge="job_main_signoff"
              >&#128274; Verifying&hellip;</span>
            </div>
            ${
              job.signOff.note
                ? `<div class="job-signoff-note" data-testid="job-signoff-note">&ldquo;${escapeHtml(job.signOff.note)}&rdquo;</div>`
                : ''
            }
            <div class="panel-hint" style="margin: 6px 0 0; font-size: 0.82rem;">
              ${
                isCollected
                  ? 'Work details are locked and permanently saved in this bike&rsquo;s service history. You can still message each other in Job Chat above.'
                  : 'Signed off, but not locked yet &mdash; extras can still be added to the invoice while Ready (e.g. a lock or light when the customer arrives). Adding or removing parts clears this sign-off so it can be re-signed when the bike is Collected. You can still message each other in Job Chat above.'
              }
            </div>
          </div>
          `
              : isCustomerLocked
                ? `
          <div class="customer-locked-notice" data-testid="customer-job-locked-notice">
            &#128274; <strong>Managed by ${escapeHtml(job.booking?.shopName || job.shopName || 'the bike shop')}:</strong>
            Only the bike shop can edit this job now that it has been accepted. You can message the workshop in Job Chat above and follow live progress below.
          </div>
          `
                : ''
          }
          ${job.description ? `<p class="job-desc">${escapeHtml(job.description)}</p>` : ''}
          ${
            !isCustomer && featureOptions.recCustomerRecall && customerVisitRecall.totalVisits > 0
              ? `
            <div class="status-banner status-banner-info" data-testid="returning-customer-recall-banner" style="margin-bottom: 10px;">
              <span>
                &#128257; <strong>Returning Customer (${customerVisitRecall.totalVisits} prior visit${customerVisitRecall.totalVisits === 1 ? '' : 's'}):</strong>
                Last visit ${escapeHtml(customerVisitRecall.lastVisit?.date || '')} &mdash; ${escapeHtml(customerVisitRecall.lastVisit?.name || '')}${customerVisitRecall.lastVisit?.cost > 0 ? ` (${formatMoney(customerVisitRecall.lastVisit.cost, app)})` : ''}
              </span>
            </div>
          `
              : ''
          }

          ${
            isDetailEditOpen
              ? `
          <div class="bike-history-drawer detail-edit-job-panel" data-testid="detail-edit-job-form" style="margin-bottom: 14px;">
            <h4 style="margin-top: 0;">${walkInNeedsDetails ? '&#128221; Fill Out Walk-In Job &amp; Bike Details' : '&#9998;&#65039; Edit Job &amp; Bike Details'}</h4>
            <div class="form-row-3">
              <label class="form-field">
                <span>Bike Make</span>
                <input
                  type="text"
                  id="detail-edit-bike-make"
                  data-testid="detail-edit-bike-make"
                  placeholder="e.g. Brompton, Trek"
                  value="${escapeHtml(linkedBike?.make === 'Walk-in' ? '' : linkedBike?.make || (job.theBike?.make === 'Walk-in' ? '' : job.theBike?.make || ''))}"
                />
              </label>
              <label class="form-field">
                <span>Bike Model</span>
                <input
                  type="text"
                  id="detail-edit-bike-model"
                  data-testid="detail-edit-bike-model"
                  placeholder="e.g. C Line Explore"
                  value="${escapeHtml(linkedBike?.model === 'Bike' && linkedBike?.make === 'Walk-in' ? '' : linkedBike?.model || (job.theBike?.model === 'Bike' && job.theBike?.make === 'Walk-in' ? '' : job.theBike?.model || ''))}"
                />
              </label>
              <label class="form-field">
                <span>Bike Colour</span>
                <input
                  type="color"
                  id="detail-edit-bike-color"
                  data-testid="detail-edit-bike-color"
                  value="${escapeHtml(bikeColor)}"
                />
              </label>
            </div>
            <div class="form-row-3">
              <label class="form-field">
                <span>Frame Number</span>
                <input
                  type="text"
                  id="detail-edit-bike-frame"
                  data-testid="detail-edit-bike-frame"
                  placeholder="e.g. BRM-88412"
                  value="${escapeHtml(linkedBike?.frameNumber || job.bikeRecord?.frameNumber || '')}"
                />
              </label>
              <label class="form-field">
                <span>Due Date</span>
                <input
                  type="date"
                  id="detail-edit-due"
                  data-testid="detail-edit-due"
                  value="${escapeHtml(job.due || '')}"
                />
              </label>
              <label class="form-field">
                <span>Max Price Before Contacting (&pound;)</span>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  id="detail-edit-max-price"
                  data-testid="detail-edit-max-price"
                  placeholder="e.g. 120"
                  value="${Number(job.maxPrice) > 0 ? escapeHtml(String(job.maxPrice)) : ''}"
                />
              </label>
            </div>
            <div class="form-row-3">
              <label class="form-field">
                <span>Customer Name</span>
                <input
                  type="text"
                  id="detail-edit-customer-name"
                  data-testid="detail-edit-customer-name"
                  value="${escapeHtml(job.customer?.name || '')}"
                />
              </label>
              <label class="form-field">
                <span>Customer Phone</span>
                <input
                  type="tel"
                  id="detail-edit-customer-phone"
                  data-testid="detail-edit-customer-phone"
                  value="${escapeHtml(job.phone || job.customer?.phone || linkedBike?.phone || '')}"
                />
              </label>
              <label class="form-field">
                <span>Customer Email</span>
                <input
                  type="email"
                  id="detail-edit-customer-email"
                  data-testid="detail-edit-customer-email"
                  value="${escapeHtml(job.email || job.customer?.email || linkedBike?.customer?.email || '')}"
                />
              </label>
            </div>
            <label class="form-field">
              <span>Workshop Notes &amp; Problem Description</span>
              <textarea
                id="detail-edit-notes"
                data-testid="detail-edit-notes"
                rows="2"
                placeholder="Describe what needs fixing..."
              >${escapeHtml(job.description || '')}</textarea>
            </label>
            <div class="role-toggle-row" style="align-items: center; flex-wrap: wrap; gap: 10px;">
              <button
                type="button"
                id="btn-save-detail-job-fields"
                data-testid="btn-save-detail-job-fields"
                class="btn btn-primary btn-sm"
              >
                ${walkInNeedsDetails ? '&#9989; Save &amp; Send to To-Do Queue' : 'Save Job Details'}
              </button>
              <button
                type="button"
                id="btn-cancel-detail-job-fields"
                class="btn btn-secondary btn-sm"
              >
                Cancel
              </button>
              ${
                walkInNeedsDetails
                  ? '<span class="panel-hint" style="margin: 0; font-size: 0.82rem;">Adds this job to Mechanic To-Do, even without parts.</span>'
                  : ''
              }
            </div>
          </div>
          `
              : ''
          }

          ${
            !isCustomer && featureOptions.recCollectionAlerts
              ? `
            <div class="job-meta-row" data-testid="job-loaner-tag-row" style="margin-bottom: 10px; padding: 8px 10px; border: 1px solid var(--border-dark); border-radius: 6px; align-items:center;">
              <label for="job-loaner-tag-input" style="font-weight:600; font-size:0.85rem;">Courtesy / Loaner Tag:</label>
              <input type="text" id="job-loaner-tag-input" data-testid="job-loaner-tag-input" value="${escapeHtml(job.loanerTag || '')}" placeholder="e.g. Shop Loaner #2 / Lock" style="max-width: 220px;" />
              <button type="button" id="btn-save-loaner-tag" data-testid="btn-save-loaner-tag" class="btn btn-secondary btn-sm">Save Loaner Tag</button>
            </div>
          `
              : ''
          }

          ${renderAwaitingPartsHtml(job, { variant: 'detail', canEdit: canEditPartsLabour })}

          <div class="services-list">
            ${
              (job.services || []).length === 0
                ? '<p class="panel-hint">No parts or labour added yet.</p>'
                : `<table class="services-table">
                    <tbody>
                      ${(job.services || [])
                        .map((srv, idx) => {
                          const qty = +(srv.num || 1)
                          const isLab = srv.type === 'labour'
                          const partUnit = isLab
                            ? 0
                            : srv.itemPrice !== undefined
                              ? +srv.itemPrice
                              : +(srv.price || 0)
                          const labUnit = isLab
                            ? +(srv.price ?? srv.labourPrice ?? 0)
                            : +(srv.labourPrice || 0)
                          const unitPrice = +(srv.price || partUnit + labUnit)
                          const lineTotal = unitPrice * qty
                          const serviceDesc = isCustomer
                            ? srv.description ||
                              (srv.partId ? localFirst.getPart(srv.partId)?.jobDescription || '' : '')
                            : ''
                          // For workshop staff, merge private metadata from shop's catalogue for display
                          const priv = !isCustomer && !isLab && srv.partId ? localFirst.getPrivatePart(srv.partId) : null
                          const displaySrv = !isCustomer && !isLab && srv.partId
                            ? { ...srv, ...priv }
                            : srv
                          const privateMeta = !isCustomer && !isLab
                            ? [
                                displaySrv.lastOrder ? `<div class="panel-hint" style="margin: 3px 0 0; font-size: 0.75rem; color: var(--text-secondary);">Last order: ${escapeHtml(displaySrv.lastOrder)}</div>` : '',
                                displaySrv.orderedBy ? `<div class="panel-hint" style="margin: 3px 0 0; font-size: 0.75rem; color: var(--text-secondary);">Ordered by: ${escapeHtml(displaySrv.orderedBy)}</div>` : '',
                                displaySrv.internalNotes ? `<div class="panel-hint" style="margin: 3px 0 0; font-size: 0.75rem; color: var(--text-secondary);">Notes: ${escapeHtml(displaySrv.internalNotes)}</div>` : ''
                              ].filter(Boolean).join('')
                            : ''
                          return `
                            <tr
                              data-service-index="${idx}"
                              ${canEditPartsLabour ? 'class="service-row-editable" title="Right-click or long-press to delete"' : ''}
                            >
                              <td>
                                <div>${escapeHtml(displaySrv.title)}</div>
                                ${
                                  serviceDesc
                                    ? `<div class="panel-hint" data-testid="job-service-desc-${escapeHtml(srv.partId || idx)}" style="margin: 3px 0 0; font-size: 0.82rem;">${renderSafeMarkdown(serviceDesc)}</div>`
                                    : ''
                                }
                                ${privateMeta}
                              </td>
                              <td>${qty}</td>
                              <td>${formatMoney(unitPrice, app)}</td>
                              <td>${formatMoney(lineTotal, app)}</td>
                            </tr>
                          `
                        })
                        .join('')}
                    </tbody>
                  </table>`
            }
          </div>
          <div class="job-meta-row" data-testid="job-total-row" style="margin-top: 8px; margin-bottom: 12px; justify-content: flex-end;">
            <span><strong>Total:</strong> <span data-testid="job-overall-total">${calcPrice(job.services, app)}</span></span>
          </div>

          ${
            canEditPartsLabour
              ? `
            <div class="bike-history-drawer" data-testid="job-parts-labour-editor">
              ${
                !isCustomer && featureOptions.mechBundles
                  ? `
                <div data-testid="mech-repair-bundles" style="margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--border-dark);">
                  <div style="font-weight:600; font-size:0.88rem; margin-bottom:6px;">&#9889; 1-Tap Repair Bundles</div>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    ${MECH_REPAIR_BUNDLES.map(
                      (b) =>
                        `<button type="button" class="btn btn-secondary btn-sm" data-mech-bundle="${escapeHtml(b.id)}" data-testid="btn-mech-bundle-${escapeHtml(b.id)}">${escapeHtml(b.label)}</button>`
                    ).join('')}
                  </div>
                </div>
              `
                  : ''
              }
              ${
                !isCustomer && featureOptions.mechBenchChecklist
                  ? `
                <div data-testid="mech-bench-checklist" style="margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--border-dark);">
                  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
                    <strong style="font-size:0.88rem;">&#128736; Bench Safety Checklist</strong>
                    <button type="button" id="btn-copy-bench-checks" data-testid="btn-copy-bench-checks" class="btn btn-text btn-sm">
                      Copy to Sign-Off Note
                    </button>
                  </div>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    ${BENCH_CHECK_ITEMS.map((item) => {
                      const val = benchChecks[item.key] || 'Pass'
                      return `<button type="button" class="btn btn-secondary btn-sm" data-bench-check="${escapeHtml(item.key)}" data-testid="bench-check-${escapeHtml(item.key)}">${escapeHtml(item.label)}: ${escapeHtml(val)}</button>`
                    }).join('')}
                  </div>
                  ${
                    bikeConsumablesRecall.length > 0
                      ? `<div class="panel-hint" data-testid="bike-consumables-recall" style="margin-top:6px; font-size:0.82rem;">
                          <strong>Previously fitted on this bike:</strong> ${bikeConsumablesRecall.map((c) => escapeHtml(c.title)).join(', ')}
                        </div>`
                      : ''
                  }
                </div>
              `
                  : ''
              }
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom: 8px;">
                <h4 style="margin: 0;">Add from Parts List</h4>
              </div>
              <div class="part-picker-box" style="margin-bottom: 0;">
                <div style="margin-bottom: 6px;">
                  <input
                    type="search"
                    id="detail-part-search"
                    data-testid="detail-part-search"
                    placeholder="Search parts or categories..."
                    style="width: 100%;"
                  />
                </div>
                <div id="detail-part-results" class="part-picker-results" data-testid="detail-part-results"></div>
                <div id="detail-other-part-form"></div>
              </div>
            </div>
          `
              : ''
          }

        </div>
      </div>

      <details class="job-more-details" data-testid="job-more-details" ${jobMoreOpen ? 'open' : ''}>
        <summary class="card edit-card job-more-summary" data-testid="job-more-summary">More</summary>
        <div class="job-more-content">
          ${
            !isCustomer
              ? `<div style="margin-bottom: 10px;">
                  <a href="${escapeHtml(preserveEmulatorQuery('/parts'))}" class="btn btn-secondary btn-sm" data-testid="link-manage-parts">+ Add / Manage Parts &rarr;</a>
                </div>`
              : ''
          }
          ${
            canSignOff
              ? `
            <div class="shop-signoff-panel ${isJobCompleted ? 'is-ready' : ''}" data-testid="shop-signoff-panel">
              ${
                isCollected
                  ? `<p class="panel-hint" style="margin: 0 0 10px;">Sign off to lock the work details and add a verified service record to the bike&rsquo;s history.</p>`
                  : ''
              }
              <div class="add-log-row" style="margin-bottom: 8px;">
                <input
                  type="text"
                  id="signoff-note-input"
                  data-testid="signoff-note-input"
                  placeholder="Optional sign-off note (e.g. Test ridden, brakes &amp; gears checked)..."
                />
                <button
                  type="button"
                  id="btn-signoff-job"
                  data-testid="btn-signoff-job"
                  class="btn ${isJobCompleted ? 'btn-primary' : 'btn-secondary'} btn-sm"
                >
                  &#9997;&#65039; ${isJobCompleted ? 'Sign Off &amp; Save to Bike History' : 'Finish &amp; Sign Off Job'}
                </button>
              </div>
              ${
                featureOptions.mechBenchChecklist
                  ? `
                <label class="form-field" style="margin: 0; font-size: 0.85rem;">
                  <span>Optional Recommended Next Cyclist Check (attaches a reminder to cyclist&rsquo;s bike)</span>
                  <select id="signoff-recommended-check" data-testid="signoff-recommended-check" class="form-select">
                    <option value="">None</option>
                    <option value="Check Chain Wear|90">Check Chain Wear (90 days)</option>
                    <option value="Oil &amp; Wipe Chain|14">Oil &amp; Wipe Chain (14 days)</option>
                    <option value="Check Tyre Pressure|30">Check Tyre Pressure (30 days)</option>
                    <option value="Brake &amp; Safety Check|180">Brake &amp; Safety Check (180 days)</option>
                  </select>
                </label>
              `
                  : ''
              }
            </div>
          `
              : ''
          }

      ${
        linkedBike
          ? `
        <div class="card edit-card" data-testid="job-bike-history-card">
          <div class="card-title job-card-header">
            <div>
              <h3>&#128690; Bike History: ${escapeHtml(linkedBike.make || '')} ${escapeHtml(linkedBike.model || '')}</h3>
            </div>
            <span class="local-badge">${bikeFullHistory.length} History Record${bikeFullHistory.length === 1 ? '' : 's'}</span>
          </div>
          <div class="card-text">
            <div class="form-row-3 add-bike-history-form">
              <input type="date" id="job-bh-date" value="${localFirst.getTodayKey()}" />
              <input type="text" id="job-bh-title" placeholder="Add past job or maintenance done (e.g. Replaced chain)..." />
              <input type="text" id="job-bh-notes" placeholder="Notes / Shop (optional)" />
            </div>
            <div class="card-actions" style="padding-top: 6px; margin-bottom: 12px;">
              <button type="button" id="btn-job-add-bike-history" class="btn btn-secondary btn-sm" data-testid="btn-job-add-bike-history">
                + Add to Bike History
              </button>
              <button type="button" id="btn-job-export-bike-history" class="btn btn-secondary btn-sm" data-testid="btn-job-export-bike-history">
                &#128228; Export Bike History
              </button>
              <span id="job-bike-history-export-status" class="panel-hint" style="margin-left:8px;"></span>
            </div>

            <div class="job-logs-list" data-testid="job-bike-history-list">
              ${
                bikeFullHistory.length === 0
                  ? '<p class="panel-hint">No bike history entries yet.</p>'
                  : bikeFullHistory
                      .map((h) => renderBikeHistoryEntryHtml(h, { app, jobStillExists: true, currentJobId: job?.id }))
                      .join('')
              }
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        featureOptions.jobActivityLogs
          ? `
      <div class="card edit-card" data-testid="job-activity-logs-card">
        <div class="card-title">
          <h3>Activity &amp; Workshop Logs</h3>
        </div>
        <div class="card-text">
          ${
            canAddWorkshopLog
              ? `
          <div class="add-log-row" data-testid="workshop-log-editor">
            <input type="text" id="new-log-note" placeholder="Add a progress note..." />
            ${
              featureOptions.mechChatTemplates
                ? `<button type="button" id="btn-dictate-log" data-testid="btn-dictate-log" class="btn btn-secondary btn-sm" title="Dictate log note">&#127908; Dictate</button>`
                : ''
            }
            <button type="button" id="btn-add-log" class="btn btn-primary btn-sm">Save Log</button>
          </div>
          `
              : ''
          }
          <div class="job-logs-list">
            ${
              logDates.length === 0
                ? '<p class="panel-hint">No logs recorded yet.</p>'
                : logDates
                    .map((d) => {
                      const entry = job.logs[d]
                      return `
                        <div class="job-log-item">
                          <strong>${escapeHtml(d)}</strong>
                          ${entry.status ? `<span class="status-pill">${escapeHtml(entry.status)}</span>` : ''}
                          <span>${escapeHtml(entry.note || `Logged (${entry.count || 1})`)}</span>
                        </div>
                      `
                    })
                    .join('')
            }
          </div>
        </div>
      </div>
      `
          : ''
      }

      ${
        isShared && links && isPreSharedShopBooking
          ? `
        <details class="card edit-card" data-testid="shared-job-sync-details" style="padding: 14px 18px;">
          <summary style="cursor: pointer; font-weight: 600;">
            &#128274; ${
              isCustomer
                ? `Synced with ${escapeHtml(job.booking?.shopName || job.shopName || 'Bike Shop')} &mdash; Open on another device`
                : `Live synced with ${escapeHtml(job.customer?.name || linkedBike?.customer?.name || 'customer')} &mdash; Tracking QR &amp; Co-Editor Link`
            }
          </summary>
          <div class="card-text" style="padding-top: 12px;">
            <p class="panel-hint" style="margin-top: 0;">
              &#128274; This job syncs in real time with the people below.
            </p>
            ${sharedParticipantsHtml}
            <div class="tracking-qr-box" data-testid="job-detail-tracking-qr">
              <div class="tracking-qr-svg">${localFirst.generateQRCodeSVG(links.customerUrl, 192)}</div>
              <p class="tracking-qr-caption">
                Scan to open this repair and chat on another device
              </p>
            </div>
            <label class="form-field">
              <span>${isCustomer ? 'Cyclist Tracking &amp; Chat Link' : 'Customer Tracking &amp; Chat Link'}</span>
              <input type="text" readonly value="${escapeHtml(links.customerUrl)}" />
            </label>
            ${
              !isReadOnly && !isCustomer
                ? `
              <label class="form-field">
                <span>Co-Editor Link</span>
                <input type="text" readonly value="${escapeHtml(links.editorUrl)}" />
              </label>
            `
                : ''
            }
          </div>
        </details>
      `
          : !isShared && isCustomer && job.booking?.deliveryStatus === 'queued_offline'
            ? `
        <div class="card edit-card" data-testid="shared-job-offline-notice">
          <div class="card-text">
            <p class="panel-hint" style="margin: 0;">
              &#128225; Saved offline &mdash; this booking will sync with <strong>${escapeHtml(job.booking?.shopName || job.shopName || 'the bike shop')}</strong> when you&rsquo;re back online.
            </p>
          </div>
        </div>
      `
            : `
        <div class="card edit-card" data-testid="shared-job-sync-card">
          <div class="card-title">
            <h3>Shared Job Sync</h3>
          </div>
          <div class="card-text">
            ${
              isShared && links
                ? `
              <p class="panel-hint">
                &#128274; This job syncs in real time with the people below.
              </p>
              ${sharedParticipantsHtml}
              <div class="tracking-qr-box" data-testid="job-detail-tracking-qr">
                <div class="tracking-qr-svg">${localFirst.generateQRCodeSVG(links.customerUrl, 192)}</div>
                <p class="tracking-qr-caption">
                  Scan to track this repair &amp; chat with the workshop
                </p>
              </div>
              <label class="form-field">
                <span>${isCustomer ? 'Cyclist Tracking &amp; Chat Link' : 'Customer Tracking &amp; Chat Link'}</span>
                <input type="text" readonly value="${escapeHtml(links.customerUrl)}" />
              </label>
              ${
                !isReadOnly && !isCustomer
                  ? `
                <label class="form-field">
                  <span>Co-Editor Link</span>
                  <input type="text" readonly value="${escapeHtml(links.editorUrl)}" />
                </label>
              `
                  : ''
              }
            `
                : `
              <p class="panel-hint">
                This job is only on this device. Enable sharing to create a private link for the customer or another mechanic.
              </p>
              <button type="button" id="btn-enable-job-share" class="btn btn-primary btn-sm">
                Enable Job Sharing
              </button>
            `
            }
          </div>
        </div>
      `
      }

      ${
        showBookingWorkflow
          ? `
        <div class="card edit-card" data-testid="booking-section">
          <div class="card-title">
            <h3>Drop-off Times &amp; Booking Status</h3>
          </div>
          <div class="card-text">
            <div class="job-meta-row" style="flex-wrap: wrap; gap: 10px; margin-bottom: 8px;">
              <span>
                <strong>Booking Status:</strong>
                <span data-testid="booking-status-label">
                  ${
                    job.booking?.status === 'accepted'
                      ? job.booking?.instantBooked
                        ? '&#9889; Accepted (Instant Booking)'
                        : '&#9989; Accepted'
                      : job.booking?.status === 'cancelled'
                        ? '&#10060; Cancelled'
                        : job.booking?.status === 'rejected'
                          ? '&#10060; Rejected'
                          : '&#9203; Pending'
                  }
                </span>
              </span>
              <span>
                <strong>Customer Drop-off Time:</strong>
                <span data-testid="customer-dropoff-display">${escapeHtml(job.booking?.customerDropOffTime || 'Not set yet')}</span>
              </span>
              <span>
                <strong>Shop Confirmed Time:</strong>
                <span data-testid="shop-confirmed-dropoff-display">${escapeHtml(job.booking?.shopConfirmedTime || 'Awaiting shop')}</span>
              </span>
              ${
                job.booking?.status === 'rejected' && job.booking?.rejectionReason
                  ? `<span><strong>Rejection Reason:</strong> <span data-testid="booking-rejection-reason-display">${escapeHtml(job.booking.rejectionReason)}</span></span>`
                  : ''
              }
              ${
                job.booking?.status === 'cancelled' &&
                (job.booking?.cancellationReason || job.booking?.rejectionReason)
                  ? `<span><strong>Cancellation Reason:</strong> <span data-testid="booking-cancellation-reason-display">${escapeHtml(job.booking.cancellationReason || job.booking.rejectionReason)}</span></span>`
                  : ''
              }
            </div>

            ${
              isCustomer && !isReadOnly && !isBookingAccepted
                ? `
                  <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                    <label class="form-field" style="margin: 0;">
                      <span>When can you bring the bike in?</span>
                      <input
                        type="text"
                        id="customer-dropoff-time-input"
                        data-testid="customer-dropoff-time-input"
                        placeholder="e.g. 2026-11-28 09:30"
                        value="${escapeHtml(job.booking?.customerDropOffTime || '')}"
                      />
                    </label>
                    <button
                      type="button"
                      id="btn-save-customer-dropoff-time"
                      data-testid="btn-save-customer-dropoff-time"
                      class="btn btn-secondary btn-sm"
                    >
                      Save Drop-off Time
                    </button>
                  </div>
                `
                : ''
            }

            ${
              canDecideBooking
                ? `
                  <div data-testid="shop-booking-decision-panel" style="margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(15,23,42,0.08);">
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px; margin-bottom: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Shop confirmed drop-off time</span>
                        <input
                          type="text"
                          id="shop-confirmed-dropoff-time"
                          data-testid="shop-confirmed-dropoff-time"
                          placeholder="e.g. 2026-11-28 10:00"
                          value="${escapeHtml(job.booking?.shopConfirmedTime || job.booking?.customerDropOffTime || '')}"
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-accept-job"
                        data-testid="btn-accept-job"
                        class="btn btn-primary btn-sm"
                      >
                        Accept Job
                      </button>
                    </div>
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Rejection Reason</span>
                        <input
                          type="text"
                          id="shop-rejection-reason"
                          data-testid="shop-rejection-reason"
                          placeholder="e.g. Fully booked until next week"
                          value="${escapeHtml(job.booking?.rejectionReason || '')}"
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-reject-job"
                        data-testid="btn-reject-job"
                        class="btn btn-secondary btn-sm"
                      >
                        Reject Job
                      </button>
                    </div>
                  </div>
                `
                : ''
            }
            ${
              canManageConfirmedBooking
                ? `
                  <div data-testid="shop-booking-manage-panel" style="margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(15,23,42,0.08);">
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px; margin-bottom: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Reschedule confirmed drop-off time</span>
                        <input
                          type="text"
                          id="shop-reschedule-dropoff-time"
                          data-testid="shop-reschedule-dropoff-time"
                          placeholder="e.g. 2026-12-15 11:00"
                          value="${escapeHtml(job.booking?.shopConfirmedTime || job.booking?.customerDropOffTime || '')}"
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-reschedule-job"
                        data-testid="btn-reschedule-job"
                        class="btn btn-secondary btn-sm"
                      >
                        Reschedule
                      </button>
                    </div>
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Cancel booking reason</span>
                        <input
                          type="text"
                          id="shop-cancel-reason"
                          data-testid="shop-cancel-reason"
                          placeholder="e.g. Workshop closed for maintenance"
                          value=""
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-cancel-booking"
                        data-testid="btn-cancel-booking"
                        class="btn btn-secondary btn-sm"
                      >
                        Cancel Booking
                      </button>
                    </div>
                  </div>
                `
                : ''
            }
          </div>
        </div>
      `
          : ''
      }
        </div>
      </details>
    `
}
