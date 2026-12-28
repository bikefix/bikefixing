import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml } from '../viewUtils.js'
import { buildPrintableTicketHtml } from '../printTicket.js'
import { t } from '../../i18n/index.js'

export function renderShareModalHtml(activeShareModalJobId, { printMode = null, app = null } = {}) {
  if (!activeShareModalJobId) return ''
  const job = (localFirst.state.jobs || []).find((h) => h.id === activeShareModalJobId)
  if (!job) return ''
  const links = localFirst.getShareLinks(job)
  const linkedBike = job.bike ? localFirst.getBike(job.bike) : null
  const customerName = job.customer?.name || linkedBike?.customer?.name || ''
  const customerPhone =
    job.phone || job.customer?.phone || linkedBike?.phone || linkedBike?.customer?.phone || ''
  const isQueuedOffline = Boolean(
    job._shareQueuedOffline || localFirst.isSharedJobQueued(job.id)
  )
  const qrSvg = links?.customerUrl ? localFirst.generateQRCodeSVG(links.customerUrl, 240) : ''

  return `
    <div class="share-modal-backdrop" data-testid="share-job-modal">
      <div class="card edit-card share-modal-card">
        <div class="card-title">
          <h2>${escapeHtml(t('share_modal.heading', { jobName: job.name }))}</h2>
          ${
            customerName || customerPhone
              ? `<div class="panel-hint" style="margin: 4px 0 0;">
                  ${customerName ? `<strong>${escapeHtml(customerName)}</strong>` : ''}
                  ${customerName && customerPhone ? ' &middot; ' : ''}
                  ${customerPhone ? escapeHtml(customerPhone) : ''}
                </div>`
              : ''
          }
        </div>
        <div class="card-text">
          ${printMode ? buildPrintableTicketHtml(job, printMode, app) : ''}

          ${
            links
              ? `
            ${
              isQueuedOffline
                ? `<div class="status-banner status-banner-info" data-testid="share-qr-offline-hint" style="margin-bottom: 12px;">
                    <span>${escapeHtml(t('share_modal.offline_hint'))}</span>
                  </div>`
                : ''
            }

            <div class="tracking-qr-box" data-testid="customer-tracking-qr">
              <div class="tracking-qr-svg" data-testid="customer-tracking-qr-svg">${qrSvg}</div>
              <p class="tracking-qr-caption">
                ${escapeHtml(t('share_modal.scan_caption'))}
              </p>
              <div class="role-toggle-row tracking-qr-actions">
                <button type="button" id="btn-copy-customer-url" class="btn btn-primary btn-sm">
                  ${escapeHtml(t('share_modal.copy_tracking_link'))}
                </button>
                <button
                  type="button"
                  id="btn-share-print-receipt"
                  data-testid="btn-share-print-receipt"
                  class="btn btn-secondary btn-sm"
                >
                  ${escapeHtml(t('share_modal.print_receipt_qr'))}
                </button>
                <button
                  type="button"
                  id="btn-share-print-tag"
                  data-testid="btn-share-print-tag"
                  class="btn btn-secondary btn-sm"
                >
                  ${escapeHtml(t('share_modal.print_frame_tag'))}
                </button>
                <a
                  href="/jobs/${encodeURIComponent(job.id)}/invoice"
                  id="btn-share-open-invoice"
                  data-testid="btn-share-open-invoice"
                  class="btn btn-secondary btn-sm"
                >
                  ${escapeHtml(t('nav.invoice'))}
                </a>
              </div>
            </div>

            <label class="form-field">
              <span>${escapeHtml(t('share_modal.customer_link_label'))}</span>
              <input type="text" id="share-customer-url" readonly value="${escapeAttr(links.customerUrl)}" />
            </label>

            <details class="staff-share-details">
              <summary>${escapeHtml(t('share_modal.staff_details_summary'))}</summary>
              <div style="margin-top: 10px;">
                <p class="panel-hint" style="margin-top: 0;">
                  ${escapeHtml(t('share_modal.staff_details_hint'))}
                </p>

                <label class="form-field">
                  <span>${escapeHtml(t('share_modal.co_mechanic_link'))}</span>
                  <div class="input-with-icon">
                    <input type="text" id="share-editor-url" readonly value="${escapeAttr(links.editorUrl)}" />
                    <button type="button" id="btn-copy-editor-url" class="btn btn-secondary btn-sm">${escapeHtml(t('chat.copy_btn'))}</button>
                  </div>
                </label>

                <div class="form-row-2">
                  <label class="form-field">
                    <span>${escapeHtml(t('share_modal.doc_id_label'))}</span>
                    <input type="text" readonly value="${escapeAttr(links.docId)}" />
                  </label>
                  <label class="form-field">
                    <span>${escapeHtml(t('share_modal.access_key_label'))}</span>
                    <input type="text" readonly value="${escapeAttr(links.password)}" />
                  </label>
                </div>

                <div class="invite-token-section">
                  <button type="button" id="btn-generate-single-invite" class="btn btn-secondary btn-sm">
                    ${escapeHtml(t('share_modal.gen_invite_btn'))}
                  </button>
                  <div id="single-invite-output" class="panel-hint"></div>
                </div>
              </div>
            </details>
          `
              : `<p>${escapeHtml(t('share_modal.preparing_link'))}</p>`
          }
        </div>
        <div class="card-actions">
          <button type="button" id="btn-close-share-modal" class="btn btn-primary">${escapeHtml(t('common.done'))}</button>
        </div>
      </div>
    </div>
  `
}

export function bindShareModalEvents(
  wrapper,
  { getActiveShareModalJobId, onClose, onSetPrintMode }
) {
  const closeShareBtn = wrapper.querySelector('#btn-close-share-modal')
  if (closeShareBtn) {
    closeShareBtn.addEventListener('click', () => {
      onClose()
    })
  }

  const triggerPrintSafe = () => {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      try {
        window.print()
      } catch {
        // ignore in headless/jsdom
      }
    }
  }

  const printReceiptBtn = wrapper.querySelector('#btn-share-print-receipt')
  if (printReceiptBtn && typeof onSetPrintMode === 'function') {
    printReceiptBtn.addEventListener('click', () => {
      onSetPrintMode('receipt')
      triggerPrintSafe()
    })
  }

  const printTagBtn = wrapper.querySelector('#btn-share-print-tag')
  if (printTagBtn && typeof onSetPrintMode === 'function') {
    printTagBtn.addEventListener('click', () => {
      onSetPrintMode('tag')
      triggerPrintSafe()
    })
  }

  const triggerWindowPrintBtn = wrapper.querySelector('#btn-trigger-window-print')
  if (triggerWindowPrintBtn) {
    triggerWindowPrintBtn.addEventListener('click', () => {
      triggerPrintSafe()
    })
  }

  const closePrintSheetBtn = wrapper.querySelector('#btn-close-print-sheet')
  if (closePrintSheetBtn && typeof onSetPrintMode === 'function') {
    closePrintSheetBtn.addEventListener('click', () => {
      onSetPrintMode(null)
    })
  }

  const copyCustomerBtn = wrapper.querySelector('#btn-copy-customer-url')
  if (copyCustomerBtn) {
    copyCustomerBtn.addEventListener('click', () => {
      const inp = wrapper.querySelector('#share-customer-url')
      if (inp && navigator.clipboard) {
        navigator.clipboard.writeText(inp.value)
      }
      copyCustomerBtn.textContent = t('common.copied')
    })
  }

  const copyEditorBtn = wrapper.querySelector('#btn-copy-editor-url')
  if (copyEditorBtn) {
    copyEditorBtn.addEventListener('click', () => {
      const inp = wrapper.querySelector('#share-editor-url')
      if (inp && navigator.clipboard) {
        navigator.clipboard.writeText(inp.value)
      }
      copyEditorBtn.textContent = t('common.copied')
    })
  }

  const genInviteBtn = wrapper.querySelector('#btn-generate-single-invite')
  if (genInviteBtn) {
    genInviteBtn.addEventListener('click', () => {
      const jobId = getActiveShareModalJobId()
      const job = (localFirst.state.jobs || []).find((h) => h.id === jobId)
      if (!job || !job.sharing) return
      const outEl = wrapper.querySelector('#single-invite-output')
      if (outEl) outEl.textContent = t('share_modal.generating_invite')
      localFirst.SyncTargets.Firestore.createShareInviteToken(
        job.sharing.docId,
        job.sharing.password
      )
        .then(({ url }) => {
          if (outEl) {
            outEl.innerHTML = `${escapeHtml(t('share_modal.invite_link_prefix'))} <code>${escapeHtml(url)}</code>`
          }
        })
        .catch((err) => {
          if (outEl) outEl.textContent = t('share_modal.invite_error', { message: err.message })
        })
    })
  }
}
