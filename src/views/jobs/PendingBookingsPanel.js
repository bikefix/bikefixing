import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml, calcPrice, formatMoney } from '../viewUtils.js'
import { t } from '../../i18n/index.js'

export function renderPendingBookingsSectionHtml({ pendingJobs = [], bikeById, app }) {
  if (!Array.isArray(pendingJobs) || pendingJobs.length === 0) return ''

  const cardsHtml = pendingJobs
    .map((job) => {
      const linkedBike = job.bike && bikeById ? bikeById.get(job.bike) || null : null
      const bikeColor = linkedBike?.color || job.colorTheme || job.theBike?.color || '#d97706'
      const bikeTitle = linkedBike
        ? `${linkedBike.make || ''} ${linkedBike.model || ''}`.trim()
        : job.theBike?.make || job.theBike?.model
          ? `${job.theBike.make || ''} ${job.theBike.model || ''}`.trim()
          : job.name || t('pending.repair_request_fallback')
      const displayPhone =
        job.phone ||
        job.customer?.phone ||
        linkedBike?.phone ||
        linkedBike?.customer?.phone ||
        ''
      const requestedDropOff = String(job.booking?.customerDropOffTime || '').trim()
      const maxPriceNum = Number(job.maxPrice || 0)

      return `
        <article
          class="card edit-card job-card pending-booking-card"
          data-job-id="${escapeAttr(job.id)}"
          data-testid="pending-booking-card-${escapeAttr(job.id)}"
        >
          <div class="job-card-header">
            <div>
              <span
                class="bike-color-pill"
                style="background:${escapeAttr(bikeColor)};color:${
                  app && app.fg ? app.fg(bikeColor) : '#fff'
                }"
              >
                ${escapeHtml(bikeTitle)}
              </span>
              <span class="pending-approval-badge" data-testid="pending-approval-badge">
                &#9203; ${escapeHtml(t('status.PendingApproval'))}
              </span>
              ${
                job.customer?.name
                  ? `<span class="job-customer-name">${escapeHtml(t('pending.customer_label', { name: job.customer.name }))}</span>`
                  : ''
              }
              ${
                displayPhone
                  ? `<span class="local-badge" data-testid="job-phone-badge">&#128222; ${escapeHtml(displayPhone)}</span>`
                  : ''
              }
              ${
                maxPriceNum > 0
                  ? `<span class="local-badge">${escapeHtml(t('pending.max_price', { price: formatMoney(maxPriceNum, app) }))}</span>`
                  : ''
              }
            </div>
            <div class="role-toggle-row">
              <a href="/job/${escapeAttr(job.id)}" class="btn btn-secondary btn-sm">
                ${escapeHtml(t('pending.open_chat'))}
              </a>
            </div>
          </div>

          <div class="card-text job-card-body">
            ${job.description ? `<p class="job-desc">${escapeHtml(job.description)}</p>` : ''}
            <div class="job-meta-row">
              <span><strong>${escapeHtml(t('pending.requested_dropoff'))}</strong> ${escapeHtml(requestedDropOff || t('pending.not_specified'))}</span>
              <span><strong>${escapeHtml(t('pending.est_total'))}</strong> ${calcPrice(job.services, app)}</span>
              ${job.due ? `<span><strong>${escapeHtml(t('pending.due_label'))}</strong> ${escapeHtml(job.due)}</span>` : ''}
            </div>
            ${
              job.services && job.services.length > 0
                ? `<div class="job-services-summary">
                    <strong>${escapeHtml(t('pending.requested_items'))}</strong> ${job.services
                      .map(
                        (s) =>
                          `${escapeHtml(s.title)} (${formatMoney((s.price || 0) * (s.num || 1), app)})`
                      )
                      .join(', ')}
                  </div>`
                : ''
            }

            <div
              class="pending-inline-controls"
              data-testid="pending-inline-controls-${escapeAttr(job.id)}"
            >
              <div class="form-row-2" style="align-items: flex-end; gap: 8px; margin-bottom: 8px;">
                <label class="form-field" style="margin: 0;">
                  <span>${escapeHtml(t('pending.confirm_dropoff'))}</span>
                  <input
                    type="text"
                    id="pending-confirm-time-${escapeAttr(job.id)}"
                    data-testid="pending-confirm-time-${escapeAttr(job.id)}"
                    placeholder="${escapeAttr(t('pending.confirm_dropoff_placeholder'))}"
                    value="${escapeAttr(requestedDropOff)}"
                  />
                </label>
                <button
                  type="button"
                  class="btn btn-primary btn-sm"
                  data-action="pending-accept-job"
                  data-job-id="${escapeAttr(job.id)}"
                  data-testid="btn-pending-accept-${escapeAttr(job.id)}"
                >
                  &#9989; ${escapeHtml(t('pending.accept_booking'))}
                </button>
              </div>
              <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                <label class="form-field" style="margin: 0;">
                  <span>${escapeHtml(t('pending.rejection_reason'))}</span>
                  <input
                    type="text"
                    id="pending-reject-reason-${escapeAttr(job.id)}"
                    data-testid="pending-reject-reason-${escapeAttr(job.id)}"
                    placeholder="${escapeAttr(t('pending.rejection_reason_placeholder'))}"
                  />
                </label>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm"
                  data-action="pending-reject-job"
                  data-job-id="${escapeAttr(job.id)}"
                  data-testid="btn-pending-reject-${escapeAttr(job.id)}"
                >
                  &#10060; ${escapeHtml(t('pending.reject_btn'))}
                </button>
              </div>
            </div>
          </div>
        </article>
      `
    })
    .join('')

  return `
    <section
      class="pending-approval-section"
      data-testid="pending-approval-section"
      aria-label="${escapeAttr(t('pending.section_aria'))}"
    >
      <div class="pending-approval-header">
        <div>
          <h2 style="margin:0; font-size: 1.08rem;">
            &#9203; ${escapeHtml(t('pending.section_heading', { count: pendingJobs.length }))}
          </h2>
        </div>
      </div>
      <div class="pending-approval-cards">
        ${cardsHtml}
      </div>
    </section>
  `
}

export function bindPendingBookingsEvents(wrapper, { setBanner }) {
  const section = wrapper.querySelector('[data-testid="pending-approval-section"]')
  if (!section) return

  section.addEventListener('click', (e) => {
    const btn = e.target?.closest?.('[data-action]')
    if (!btn || !section.contains(btn)) return
    const action = btn.getAttribute('data-action')
    const jobId = btn.getAttribute('data-job-id') || ''
    if (!jobId) return

    const job = (localFirst.state?.jobs || []).find((j) => j && j.id === jobId)
    if (!job) return

    if (action === 'pending-accept-job') {
      const timeInput = section.querySelector(`#pending-confirm-time-${jobId}`)
      const confirmedTime = timeInput ? timeInput.value.trim() : ''
      localFirst.acceptJobBooking(jobId, { shopConfirmedTime: confirmedTime })
      return
    }

    if (action === 'pending-reject-job') {
      const reasonInput = section.querySelector(`#pending-reject-reason-${jobId}`)
      const rejectionReason = reasonInput ? reasonInput.value.trim() : ''
      localFirst.rejectJobBooking(jobId, { rejectionReason })
      setBanner(
        t('pending.rejected_banner', { jobName: job.name }),
        'info'
      )
    }
  })
}
