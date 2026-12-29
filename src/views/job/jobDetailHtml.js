import localFirst, { STATUSES } from '../../localFirst.js'
import { renderSafeMarkdown } from '../../markdown.js'
import {
  formatMoney,
  calcPrice,
  getActiveCurrency,
  getActiveCurrencySymbol,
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
import { t, tn } from '../../i18n/index.js'
import { formatJobLogNote } from '../../i18n/automatedMessages.js'

export function renderReadyMessageModalHtml({ job, defaultMessage, currentMessage }) {
  const defaultFallback = defaultMessage || t('job.ready_default_msg')
  const initial = currentMessage || defaultFallback
  return `
    <div class="card edit-card ready-message-modal" data-testid="ready-message-modal">
      <div class="card-title">
        <h3>&#128690; ${escapeHtml(t('job.ready_modal_title', { jobName: job.name }))}</h3>
      </div>
      <div class="card-text">
        <p class="panel-hint" style="margin: 0 0 8px;">
          ${escapeHtml(t('job.ready_modal_hint'))}
        </p>
        <label class="form-field" style="margin: 0;">
          <span>${escapeHtml(t('job.ready_message_label'))}</span>
          <textarea
            id="ready-message-input"
            data-testid="ready-message-input"
            rows="3"
            style="width: 100%;">${escapeHtml(initial)}</textarea>
        </label>
        <div class="panel-hint" style="margin: 6px 0 0; font-size: 0.82rem; color: var(--text-secondary);">
          ${escapeHtml(t('job.ready_leave_blank'))} <strong>${escapeHtml(defaultFallback)}</strong>
        </div>
      </div>
      <div class="card-actions" style="justify-content: flex-end; gap: 8px;">
        <button type="button" id="btn-ready-message-cancel" data-testid="btn-ready-message-cancel" class="btn btn-secondary btn-sm">${escapeHtml(t('common.cancel'))}</button>
        <button type="button" id="btn-ready-message-confirm" data-testid="btn-ready-message-confirm" class="btn btn-primary btn-sm">${escapeHtml(t('job.ready_confirm_btn'))}</button>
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
                  &#9989; <strong>${escapeHtml(
                    job.booking?.deskCode
                      ? t('job.walkin_customer_checked_in_code', {
                          shopName: job.booking?.shopName || job.shopName || t('common.bike_shop'),
                          code: job.booking.deskCode
                        })
                      : t('job.walkin_customer_checked_in', {
                          shopName: job.booking?.shopName || job.shopName || t('common.bike_shop')
                        })
                  )}</strong>
                  ${escapeHtml(t('job.walkin_customer_hint'))}
                </span>
              </div>
            `
            : `
              <div class="status-banner status-banner-info" data-testid="walkin-staff-alert-banner">
                <span>
                  &#128690; <strong>${escapeHtml(t('job.walkin_staff_heading'))}${job.booking?.deskCode ? ` <code data-testid="walkin-ticket-code-badge">#${escapeHtml(job.booking.deskCode)}</code>` : ''}:</strong>
                  ${escapeHtml(t('job.walkin_staff_body', { customerName: job.customer?.name || t('jobs.create.customer_fallback') }))}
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
                  &#9989; <strong>${escapeHtml(
                    job.booking.rescheduledAt
                      ? t('jobs.booking_rescheduled')
                      : job.booking.instantBooked
                        ? t('jobs.booking_confirmed_instant')
                        : t('jobs.booking_accepted')
                  )}</strong> ${escapeHtml(t('jobs.booking_by_for', { shop: job.booking.shopName || job.shopName || t('common.bike_shop'), jobName: job.name }))}
                  ${job.booking.shopConfirmedTime ? escapeHtml(t('jobs.booking_confirmed_time', { time: job.booking.shopConfirmedTime })) : ''}
                  ${job.booking.customerDropOffTime ? ` (${escapeHtml(isCustomer ? t('job.you_requested') : t('job.customer_requested'))}: ${escapeHtml(job.booking.customerDropOffTime)})` : ''}
                </span>
                <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(localFirst.getBookingDecisionNotificationId(job))}" data-testid="btn-dismiss-booking-alert" aria-label="${escapeAttr(t('jobs.dismiss_notification'))}">&times;</button>
              </div>
            `
                : ''
              : job.booking.status === 'cancelled'
                ? `
              <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="cancelled">
                <span>
                  &#10060; <strong>${escapeHtml(t('jobs.booking_cancelled'))}</strong> ${escapeHtml(
                    t('jobs.booking_reason_by_for', {
                      shop: job.booking.shopName || job.shopName || t('common.bike_shop'),
                      jobName: job.name,
                      reason:
                        job.booking.cancellationReason ||
                        job.booking.rejectionReason ||
                        t('jobs.no_reason_provided')
                    })
                  )}
                </span>
                <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(localFirst.getBookingDecisionNotificationId(job))}" data-testid="btn-dismiss-booking-alert" aria-label="${escapeAttr(t('jobs.dismiss_notification'))}">&times;</button>
              </div>
            `
                : `
              <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="rejected">
                <span>
                  &#10060; <strong>${escapeHtml(t('jobs.booking_rejected'))}</strong> ${escapeHtml(
                    t('jobs.booking_reason_by_for', {
                      shop: job.booking.shopName || job.shopName || t('common.bike_shop'),
                      jobName: job.name,
                      reason: job.booking.rejectionReason || t('jobs.no_reason_provided')
                    })
                  )}
                </span>
                <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(localFirst.getBookingDecisionNotificationId(job))}" data-testid="btn-dismiss-booking-alert" aria-label="${escapeAttr(t('jobs.dismiss_notification'))}">&times;</button>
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
                (tpl) =>
                  `<button type="button" class="btn btn-text btn-sm" data-chat-template="${escapeHtml(t(tpl.textKey, {}, tpl.text))}">${escapeHtml(t(tpl.labelKey, {}, tpl.label))}</button>`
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
                  placeholder="${escapeAttr(t('job.chat_name_placeholder'))}"
                  class="chat-guest-name-input"
                  required
                />`
              : ''
          }
          <div class="chat-input-row" style="align-items: flex-end; margin-top: 8px; margin-bottom: 0;">
            <textarea
              rows="1"
              id="chat-msg-input"
              placeholder="${escapeAttr(job.conversationEnded ? t('job.chat_ended_placeholder') : t('job.chat_write_placeholder'))}"
              ${job.conversationEnded ? 'disabled' : ''}
            ></textarea>
            ${renderVoiceRecordControlsHtml({
              ...voiceRecorder.getState(),
              disabled: Boolean(job.conversationEnded)
            })}
            ${renderChatSoundButtonHtml(chatSoundOn)}
            <button type="button" id="btn-send-chat" class="btn btn-primary btn-sm" style="flex-shrink: 0;" ${job.conversationEnded ? 'disabled' : ''}>${escapeHtml(t('job.send_btn'))}</button>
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
                <span data-testid="job-current-status">${escapeHtml(t(`status.${st}`, {}, st))}</span>
                <span class="status-dropdown-caret" aria-hidden="true">${statusDropdownOpen ? '&#9652;' : '&#9662;'}</span>
              </button>
              <div
                class="status-dropdown-menu ${statusDropdownOpen ? 'open' : ''}"
                data-testid="status-dropdown-menu"
                role="listbox"
                aria-label="${escapeAttr(t('job.status_stages_aria'))}"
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
                      ${escapeHtml(t(`status.${s}`, {}, s))}
                    </button>
                  `
                }).join('')}
              </div>
            </div>
          </div>
          <div class="job-detail-sub">
            ${job.customer?.name ? `<span> ${escapeHtml(job.customer.name)}</span>` : ''}
            ${job.phone || job.customer?.phone ? `<span>${escapeHtml(job.phone || job.customer.phone)}</span>` : ''}
            ${!showBookingWorkflow && directDropOffTime ? `<span><strong>${escapeHtml(t('job.dropoff_label'))}</strong> ${escapeHtml(directDropOffTime)}</span>` : ''}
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
                    ? `&#9989; ${escapeHtml(t('job.completed_invoice_paid'))}`
                    : `&#129534; ${escapeHtml(t('job.completed_invoice_ready'))}`
                }
              </div>
              <div class="completed-invoice-callout-meta">
                <span><strong>${escapeHtml(t('job.status_label'))}</strong> ${escapeHtml(t(`status.${st}`, {}, st))}</span>
                <span><strong>${escapeHtml(t('job.total_label'))}</strong> ${calcPrice(job.services, app)}</span>
                ${
                  job.invoice?.invoiceNumber
                    ? `<span><strong>${escapeHtml(t('job.ref_label'))}</strong> ${escapeHtml(job.invoice.invoiceNumber)}</span>`
                    : ''
                }
              </div>
            </div>
            <a
              href="/jobs/${encodeURIComponent(job.id)}/invoice"
              class="btn btn-primary completed-invoice-callout-btn"
              data-testid="btn-prominent-invoice"
            >
              &#129534; ${escapeHtml(isCustomer ? t('nav.view_invoice') : t('job.open_print_invoice'))} &rarr;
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
                <strong>&#9989; ${escapeHtml(t('job.signed_off_by', { shopName: job.signOff.shopName || job.shopName || t('common.bike_shop') }))}</strong>
                <div class="job-signoff-meta">
                  <span>${escapeHtml(
                    job.signOff.signedDate
                      ? t('job.signed_by_on', {
                          name: job.signOff.signedByName || t('job.workshop_staff_fallback'),
                          date: job.signOff.signedDate
                        })
                      : t('job.signed_by', {
                          name: job.signOff.signedByName || t('job.workshop_staff_fallback')
                        })
                  )}</span>
                  ${job.signOff.invoiceNumber ? `<span>&bull; ${escapeHtml(t('job.ref_label'))} ${escapeHtml(job.signOff.invoiceNumber)}</span>` : ''}
                </div>
              </div>
              <span
                class="signoff-verify-pill"
                data-testid="job-signoff-verify-badge"
                data-signoff-verify-badge="job_main_signoff"
              >&#128274; ${escapeHtml(t('job.verifying'))}</span>
            </div>
            ${
              job.signOff.note
                ? `<div class="job-signoff-note" data-testid="job-signoff-note">&ldquo;${escapeHtml(job.signOff.note)}&rdquo;</div>`
                : ''
            }
            <div class="panel-hint" style="margin: 6px 0 0; font-size: 0.82rem;">
              ${escapeHtml(isCollected ? t('job.signoff_locked_hint') : t('job.signoff_ready_hint'))}
            </div>
          </div>
          `
              : isCustomerLocked
                ? `
          <div class="customer-locked-notice" data-testid="customer-job-locked-notice">
            &#128274; <strong>${escapeHtml(t('job.managed_by_shop', { shopName: job.booking?.shopName || job.shopName || t('job.the_bike_shop') }))}</strong>
            ${escapeHtml(t('job.customer_locked_hint'))}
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
                &#128257; <strong>${escapeHtml(tn('job.returning_visits', customerVisitRecall.totalVisits))}</strong>
                ${escapeHtml(t('job.last_visit', { date: customerVisitRecall.lastVisit?.date || '', name: customerVisitRecall.lastVisit?.name || '' }))}${customerVisitRecall.lastVisit?.cost > 0 ? ` (${formatMoney(customerVisitRecall.lastVisit.cost, app)})` : ''}
              </span>
            </div>
          `
              : ''
          }

          ${
            isDetailEditOpen
              ? `
          <div class="bike-history-drawer detail-edit-job-panel" data-testid="detail-edit-job-form" style="margin-bottom: 14px;">
            <h4 style="margin-top: 0;">${walkInNeedsDetails ? `&#128221; ${escapeHtml(t('job.edit_walkin_heading'))}` : `&#9998;&#65039; ${escapeHtml(t('job.edit_details_heading'))}`}</h4>
            <div class="form-row-3">
              <label class="form-field">
                <span>${escapeHtml(t('common.bike_make'))}</span>
                <input
                  type="text"
                  id="detail-edit-bike-make"
                  data-testid="detail-edit-bike-make"
                  placeholder="${escapeAttr(t('jobs.create.make_placeholder'))}"
                  value="${escapeHtml(linkedBike?.make === 'Walk-in' ? '' : linkedBike?.make || (job.theBike?.make === 'Walk-in' ? '' : job.theBike?.make || ''))}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('common.bike_model'))}</span>
                <input
                  type="text"
                  id="detail-edit-bike-model"
                  data-testid="detail-edit-bike-model"
                  placeholder="${escapeAttr(t('jobs.create.model_placeholder'))}"
                  value="${escapeHtml(linkedBike?.model === 'Bike' && linkedBike?.make === 'Walk-in' ? '' : linkedBike?.model || (job.theBike?.model === 'Bike' && job.theBike?.make === 'Walk-in' ? '' : job.theBike?.model || ''))}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('jobs.create.bike_colour'))}</span>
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
                <span>${escapeHtml(t('job.frame_number'))}</span>
                <input
                  type="text"
                  id="detail-edit-bike-frame"
                  data-testid="detail-edit-bike-frame"
                  placeholder="e.g. BRM-88412"
                  value="${escapeHtml(linkedBike?.frameNumber || job.bikeRecord?.frameNumber || '')}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('jobs.create.due_date'))}</span>
                <input
                  type="date"
                  id="detail-edit-due"
                  data-testid="detail-edit-due"
                  value="${escapeHtml(job.due || '')}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('job.max_price_label', { currency: getActiveCurrencySymbol(job) }))}</span>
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
                <span>${escapeHtml(t('jobs.create.customer_name'))}</span>
                <input
                  type="text"
                  id="detail-edit-customer-name"
                  data-testid="detail-edit-customer-name"
                  value="${escapeHtml(job.customer?.name || '')}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('job.customer_phone'))}</span>
                <input
                  type="tel"
                  id="detail-edit-customer-phone"
                  data-testid="detail-edit-customer-phone"
                  value="${escapeHtml(job.phone || job.customer?.phone || linkedBike?.phone || '')}"
                />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('job.customer_email'))}</span>
                <input
                  type="email"
                  id="detail-edit-customer-email"
                  data-testid="detail-edit-customer-email"
                  value="${escapeHtml(job.email || job.customer?.email || linkedBike?.customer?.email || '')}"
                />
              </label>
            </div>
            <label class="form-field">
              <span>${escapeHtml(t('job.workshop_notes_label'))}</span>
              <textarea
                id="detail-edit-notes"
                data-testid="detail-edit-notes"
                rows="2"
                placeholder="${escapeAttr(t('job.workshop_notes_placeholder'))}"
              >${escapeHtml(job.description || '')}</textarea>
            </label>
            <div class="role-toggle-row" style="align-items: center; flex-wrap: wrap; gap: 10px;">
              <button
                type="button"
                id="btn-save-detail-job-fields"
                data-testid="btn-save-detail-job-fields"
                class="btn btn-primary btn-sm"
              >
                ${walkInNeedsDetails ? `&#9989; ${escapeHtml(t('job.save_send_todo'))}` : escapeHtml(t('job.save_job_details'))}
              </button>
              <button
                type="button"
                id="btn-cancel-detail-job-fields"
                class="btn btn-secondary btn-sm"
              >
                ${escapeHtml(t('common.cancel'))}
              </button>
              ${
                walkInNeedsDetails
                  ? `<span class="panel-hint" style="margin: 0; font-size: 0.82rem;">${escapeHtml(t('job.walkin_todo_hint'))}</span>`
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
              <label for="job-loaner-tag-input" style="font-weight:600; font-size:0.85rem;">${escapeHtml(t('job.loaner_tag_label'))}</label>
              <input type="text" id="job-loaner-tag-input" data-testid="job-loaner-tag-input" value="${escapeHtml(job.loanerTag || '')}" placeholder="${escapeAttr(t('job.loaner_tag_placeholder'))}" style="max-width: 220px;" />
              <button type="button" id="btn-save-loaner-tag" data-testid="btn-save-loaner-tag" class="btn btn-secondary btn-sm">${escapeHtml(t('job.save_loaner_tag'))}</button>
            </div>
          `
              : ''
          }

          ${renderAwaitingPartsHtml(job, { variant: 'detail', canEdit: canEditPartsLabour })}

          <div class="services-list">
            ${
              (job.services || []).length === 0
                ? `<p class="panel-hint">${escapeHtml(t('job.no_parts_labour'))}</p>`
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
                                displaySrv.lastOrder ? `<div class="panel-hint" style="margin: 3px 0 0; font-size: 0.75rem; color: var(--text-secondary);">${escapeHtml(t('job.last_order_label', { value: displaySrv.lastOrder }))}</div>` : '',
                                displaySrv.orderedBy ? `<div class="panel-hint" style="margin: 3px 0 0; font-size: 0.75rem; color: var(--text-secondary);">${escapeHtml(t('job.ordered_by_label', { value: displaySrv.orderedBy }))}</div>` : '',
                                displaySrv.internalNotes ? `<div class="panel-hint" style="margin: 3px 0 0; font-size: 0.75rem; color: var(--text-secondary);">${escapeHtml(t('job.notes_label', { value: displaySrv.internalNotes }))}</div>` : ''
                              ].filter(Boolean).join('')
                            : ''
                          return `
                            <tr
                              data-service-index="${idx}"
                              ${canEditPartsLabour ? `class="service-row-editable" title="${escapeAttr(t('job.service_row_delete_title'))}"` : ''}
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
            <span><strong>${escapeHtml(t('job.total_label'))}</strong> <span data-testid="job-overall-total">${calcPrice(job.services, app)}</span></span>
          </div>

          ${
            canEditPartsLabour
              ? `
            <div class="bike-history-drawer" data-testid="job-parts-labour-editor">
              ${
                !isCustomer && featureOptions.mechBundles
                  ? `
                <div data-testid="mech-repair-bundles" style="margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--border-dark);">
                  <div style="font-weight:600; font-size:0.88rem; margin-bottom:6px;">&#9889; ${escapeHtml(t('job.repair_bundles_heading'))}</div>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    ${MECH_REPAIR_BUNDLES.map((b) => {
                      const jobCur = getActiveCurrency(job)
                      const bundleLabel =
                        jobCur === 'GBP'
                          ? b.label
                          : `${b.title} (${formatMoney((b.itemPrice || 0) + (b.labourPrice || 0), app, jobCur)})`
                      return `<button type="button" class="btn btn-secondary btn-sm" data-mech-bundle="${escapeHtml(b.id)}" data-testid="btn-mech-bundle-${escapeHtml(b.id)}">${escapeHtml(bundleLabel)}</button>`
                    }).join('')}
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
                    <strong style="font-size:0.88rem;">&#128736; ${escapeHtml(t('job.bench_checklist_heading'))}</strong>
                    <button type="button" id="btn-copy-bench-checks" data-testid="btn-copy-bench-checks" class="btn btn-text btn-sm">
                      ${escapeHtml(t('job.copy_to_signoff'))}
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
                          <strong>${escapeHtml(t('job.previously_fitted'))}</strong> ${bikeConsumablesRecall.map((c) => escapeHtml(c.title)).join(', ')}
                        </div>`
                      : ''
                  }
                </div>
              `
                  : ''
              }
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom: 8px;">
                <h4 style="margin: 0;">${escapeHtml(t('job.add_from_parts_list'))}</h4>
              </div>
              <div class="part-picker-box" style="margin-bottom: 0;">
                <div style="margin-bottom: 6px;">
                  <input
                    type="search"
                    id="detail-part-search"
                    data-testid="detail-part-search"
                    placeholder="${escapeAttr(t('jobs.create.search_parts_placeholder'))}"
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
        <summary class="card edit-card job-more-summary" data-testid="job-more-summary">${escapeHtml(t('common.more'))}</summary>
        <div class="job-more-content">
          ${
            !isCustomer
              ? `<div style="margin-bottom: 10px;">
                  <a href="${escapeHtml(preserveEmulatorQuery('/parts'))}" class="btn btn-secondary btn-sm" data-testid="link-manage-parts">${escapeHtml(t('job.manage_parts_link'))}</a>
                </div>`
              : ''
          }
          ${
            canSignOff
              ? `
            <div class="shop-signoff-panel ${isJobCompleted ? 'is-ready' : ''}" data-testid="shop-signoff-panel">
              ${
                isCollected
                  ? `<p class="panel-hint" style="margin: 0 0 10px;">${escapeHtml(t('job.signoff_collected_hint'))}</p>`
                  : ''
              }
              <div class="add-log-row" style="margin-bottom: 8px;">
                <input
                  type="text"
                  id="signoff-note-input"
                  data-testid="signoff-note-input"
                  placeholder="${escapeAttr(t('job.signoff_note_placeholder'))}"
                />
                <button
                  type="button"
                  id="btn-signoff-job"
                  data-testid="btn-signoff-job"
                  class="btn ${isJobCompleted ? 'btn-primary' : 'btn-secondary'} btn-sm"
                >
                  &#9997;&#65039; ${escapeHtml(isJobCompleted ? t('job.signoff_save_history') : t('job.finish_signoff'))}
                </button>
              </div>
              ${
                featureOptions.mechBenchChecklist
                  ? `
                <label class="form-field" style="margin: 0; font-size: 0.85rem;">
                  <span>${escapeHtml(t('job.recommended_check_label'))}</span>
                  <select id="signoff-recommended-check" data-testid="signoff-recommended-check" class="form-select">
                    <option value="">${escapeHtml(t('job.recommended_none'))}</option>
                    <option value="Check Chain Wear|90">${escapeHtml(t('job.recommended_chain_wear'))}</option>
                    <option value="Oil &amp; Wipe Chain|14">${escapeHtml(t('job.recommended_oil_chain'))}</option>
                    <option value="Check Tyre Pressure|30">${escapeHtml(t('job.recommended_tyre_pressure'))}</option>
                    <option value="Brake &amp; Safety Check|180">${escapeHtml(t('job.recommended_brake_safety'))}</option>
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
              <h3>&#128690; ${escapeHtml(t('job.bike_history_heading', { bike: `${linkedBike.make || ''} ${linkedBike.model || ''}`.trim() }))}</h3>
            </div>
            <span class="local-badge">${escapeHtml(tn('job.history_records', bikeFullHistory.length))}</span>
          </div>
          <div class="card-text">
            <div class="form-row-3 add-bike-history-form">
              <input type="date" id="job-bh-date" value="${localFirst.getTodayKey()}" />
              <input type="text" id="job-bh-title" placeholder="${escapeAttr(t('job.history_title_placeholder'))}" />
              <input type="text" id="job-bh-notes" placeholder="${escapeAttr(t('job.history_notes_placeholder'))}" />
            </div>
            <div class="card-actions" style="padding-top: 6px; margin-bottom: 12px;">
              <button type="button" id="btn-job-add-bike-history" class="btn btn-secondary btn-sm" data-testid="btn-job-add-bike-history">
                ${escapeHtml(t('job.add_to_bike_history'))}
              </button>
              <button type="button" id="btn-job-export-bike-history" class="btn btn-secondary btn-sm" data-testid="btn-job-export-bike-history">
                &#128228; ${escapeHtml(t('job.export_bike_history'))}
              </button>
              <span id="job-bike-history-export-status" class="panel-hint" style="margin-left:8px;"></span>
            </div>

            <div class="job-logs-list" data-testid="job-bike-history-list">
              ${
                bikeFullHistory.length === 0
                  ? `<p class="panel-hint">${escapeHtml(t('job.no_bike_history'))}</p>`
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
          <h3>${escapeHtml(t('job.activity_logs_heading'))}</h3>
        </div>
        <div class="card-text">
          ${
            canAddWorkshopLog
              ? `
          <div class="add-log-row" data-testid="workshop-log-editor">
            <input type="text" id="new-log-note" placeholder="${escapeAttr(t('job.add_progress_note_placeholder'))}" />
            ${
              featureOptions.mechChatTemplates
                ? `<button type="button" id="btn-dictate-log" data-testid="btn-dictate-log" class="btn btn-secondary btn-sm" title="${escapeAttr(t('job.dictate_title'))}">&#127908; ${escapeHtml(t('job.dictate_btn'))}</button>`
                : ''
            }
            <button type="button" id="btn-add-log" class="btn btn-primary btn-sm">${escapeHtml(t('job.save_log_btn'))}</button>
          </div>
          `
              : ''
          }
          <div class="job-logs-list">
            ${
              logDates.length === 0
                ? `<p class="panel-hint">${escapeHtml(t('job.no_logs_yet'))}</p>`
                : logDates
                    .map((d) => {
                      const entry = job.logs[d]
                      return `
                        <div class="job-log-item">
                          <strong>${escapeHtml(d)}</strong>
                          ${entry.status ? `<span class="status-pill">${escapeHtml(t(`status.${entry.status}`, {}, entry.status))}</span>` : ''}
                          <span>${escapeHtml(formatJobLogNote(entry.note, entry.count || 1))}</span>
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
            &#128274; ${escapeHtml(
              isCustomer
                ? t('job.synced_with_customer_summary', {
                    shopName: job.booking?.shopName || job.shopName || t('common.bike_shop')
                  })
                : t('job.synced_with_staff_summary', {
                    customerName:
                      job.customer?.name ||
                      linkedBike?.customer?.name ||
                      t('jobs.create.customer_fallback')
                  })
            )}
          </summary>
          <div class="card-text" style="padding-top: 12px;">
            <p class="panel-hint" style="margin-top: 0;">
              &#128274; ${escapeHtml(t('job.syncs_realtime_hint'))}
            </p>
            ${sharedParticipantsHtml}
            <div class="tracking-qr-box" data-testid="job-detail-tracking-qr">
              <div class="tracking-qr-svg">${localFirst.generateQRCodeSVG(links.customerUrl, 192)}</div>
              <p class="tracking-qr-caption">
                ${escapeHtml(t('job.scan_open_another_device'))}
              </p>
            </div>
            <label class="form-field">
              <span>${escapeHtml(isCustomer ? t('job.cyclist_tracking_link') : t('job.customer_tracking_link'))}</span>
              <input type="text" readonly value="${escapeHtml(links.customerUrl)}" />
            </label>
            ${
              !isReadOnly && !isCustomer
                ? `
              <label class="form-field">
                <span>${escapeHtml(t('job.coeditor_link'))}</span>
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
              &#128225; ${escapeHtml(t('job.saved_offline_notice', { shopName: job.booking?.shopName || job.shopName || t('job.the_bike_shop') }))}
            </p>
          </div>
        </div>
      `
            : `
        <div class="card edit-card" data-testid="shared-job-sync-card">
          <div class="card-title">
            <h3>${escapeHtml(t('job.shared_sync_heading'))}</h3>
          </div>
          <div class="card-text">
            ${
              isShared && links
                ? `
              <p class="panel-hint">
                &#128274; ${escapeHtml(t('job.syncs_realtime_hint'))}
              </p>
              ${sharedParticipantsHtml}
              <div class="tracking-qr-box" data-testid="job-detail-tracking-qr">
                <div class="tracking-qr-svg">${localFirst.generateQRCodeSVG(links.customerUrl, 192)}</div>
                <p class="tracking-qr-caption">
                  ${escapeHtml(t('job.scan_track_and_chat'))}
                </p>
              </div>
              <label class="form-field">
                <span>${escapeHtml(isCustomer ? t('job.cyclist_tracking_link') : t('job.customer_tracking_link'))}</span>
                <input type="text" readonly value="${escapeHtml(links.customerUrl)}" />
              </label>
              ${
                !isReadOnly && !isCustomer
                  ? `
                <label class="form-field">
                  <span>${escapeHtml(t('job.coeditor_link'))}</span>
                  <input type="text" readonly value="${escapeHtml(links.editorUrl)}" />
                </label>
              `
                  : ''
              }
            `
                : `
              <p class="panel-hint">
                ${escapeHtml(t('job.local_only_hint'))}
              </p>
              <button type="button" id="btn-enable-job-share" class="btn btn-primary btn-sm">
                ${escapeHtml(t('job.enable_sharing_btn'))}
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
            <h3>${escapeHtml(t('job.booking_section_heading'))}</h3>
          </div>
          <div class="card-text">
            <div class="job-meta-row" style="flex-wrap: wrap; gap: 10px; margin-bottom: 8px;">
              <span>
                <strong>${escapeHtml(t('job.booking_status_label'))}</strong>
                <span data-testid="booking-status-label">
                  ${
                    job.booking?.status === 'accepted'
                      ? job.booking?.instantBooked
                        ? `&#9889; ${escapeHtml(t('job.booking_status_accepted_instant'))}`
                        : `&#9989; ${escapeHtml(t('jobs.booking_accepted'))}`
                      : job.booking?.status === 'cancelled'
                        ? `&#10060; ${escapeHtml(t('jobs.booking_cancelled'))}`
                        : job.booking?.status === 'rejected'
                          ? `&#10060; ${escapeHtml(t('jobs.booking_rejected'))}`
                          : `&#9203; ${escapeHtml(t('job.booking_status_pending'))}`
                  }
                </span>
              </span>
              <span>
                <strong>${escapeHtml(t('job.customer_dropoff_label'))}</strong>
                <span data-testid="customer-dropoff-display">${escapeHtml(job.booking?.customerDropOffTime || t('job.not_set_yet'))}</span>
              </span>
              <span>
                <strong>${escapeHtml(t('job.shop_confirmed_time_label'))}</strong>
                <span data-testid="shop-confirmed-dropoff-display">${escapeHtml(job.booking?.shopConfirmedTime || t('job.awaiting_shop'))}</span>
              </span>
              ${
                job.booking?.status === 'rejected' && job.booking?.rejectionReason
                  ? `<span><strong>${escapeHtml(t('job.rejection_reason_label'))}</strong> <span data-testid="booking-rejection-reason-display">${escapeHtml(job.booking.rejectionReason)}</span></span>`
                  : ''
              }
              ${
                job.booking?.status === 'cancelled' &&
                (job.booking?.cancellationReason || job.booking?.rejectionReason)
                  ? `<span><strong>${escapeHtml(t('job.cancellation_reason_label'))}</strong> <span data-testid="booking-cancellation-reason-display">${escapeHtml(job.booking.cancellationReason || job.booking.rejectionReason)}</span></span>`
                  : ''
              }
            </div>

            ${
              isCustomer && !isReadOnly && !isBookingAccepted
                ? `
                  <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                    <label class="form-field" style="margin: 0;">
                      <span>${escapeHtml(t('job.when_bring_bike'))}</span>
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
                      ${escapeHtml(t('job.save_dropoff_time'))}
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
                        <span>${escapeHtml(t('job.shop_confirmed_dropoff_input'))}</span>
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
                        ${escapeHtml(t('job.accept_job_btn'))}
                      </button>
                    </div>
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>${escapeHtml(t('job.rejection_reason_input'))}</span>
                        <input
                          type="text"
                          id="shop-rejection-reason"
                          data-testid="shop-rejection-reason"
                          placeholder="${escapeAttr(t('job.rejection_reason_placeholder'))}"
                          value="${escapeHtml(job.booking?.rejectionReason || '')}"
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-reject-job"
                        data-testid="btn-reject-job"
                        class="btn btn-secondary btn-sm"
                      >
                        ${escapeHtml(t('job.reject_job_btn'))}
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
                        <span>${escapeHtml(t('job.reschedule_dropoff_input'))}</span>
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
                        ${escapeHtml(t('job.reschedule_btn'))}
                      </button>
                    </div>
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>${escapeHtml(t('job.cancel_booking_reason_input'))}</span>
                        <input
                          type="text"
                          id="shop-cancel-reason"
                          data-testid="shop-cancel-reason"
                          placeholder="${escapeAttr(t('job.cancel_booking_reason_placeholder'))}"
                          value=""
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-cancel-booking"
                        data-testid="btn-cancel-booking"
                        class="btn btn-secondary btn-sm"
                      >
                        ${escapeHtml(t('job.cancel_booking_btn'))}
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
