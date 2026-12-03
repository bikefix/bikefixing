import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml } from '../viewUtils.js'
import { buildPrintableTicketHtml } from '../printTicket.js'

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
          <h2>Customer Tracking QR: ${escapeHtml(job.name)}</h2>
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
                    <span>Offline &mdash; this QR code is ready to scan or print now. The encrypted job will finish uploading automatically once back online.</span>
                  </div>`
                : ''
            }

            <div class="tracking-qr-box" data-testid="customer-tracking-qr">
              <div class="tracking-qr-svg" data-testid="customer-tracking-qr-svg">${qrSvg}</div>
              <p class="tracking-qr-caption">
                Ask the customer to scan this QR code with their phone camera to follow their repair status and message the workshop.
              </p>
              <div class="role-toggle-row tracking-qr-actions">
                <button type="button" id="btn-copy-customer-url" class="btn btn-primary btn-sm">
                  Copy Tracking Link
                </button>
                <button
                  type="button"
                  id="btn-share-print-receipt"
                  data-testid="btn-share-print-receipt"
                  class="btn btn-secondary btn-sm"
                >
                  Print Receipt (with QR)
                </button>
                <button
                  type="button"
                  id="btn-share-print-tag"
                  data-testid="btn-share-print-tag"
                  class="btn btn-secondary btn-sm"
                >
                  Print Frame Tag
                </button>
                <a
                  href="/jobs/${encodeURIComponent(job.id)}/invoice"
                  id="btn-share-open-invoice"
                  data-testid="btn-share-open-invoice"
                  class="btn btn-secondary btn-sm"
                >
                  Invoice
                </a>
              </div>
            </div>

            <label class="form-field">
              <span>Customer Tracking &amp; Chat Link (Read-Only Status + Encrypted Chat)</span>
              <input type="text" id="share-customer-url" readonly value="${escapeAttr(links.customerUrl)}" />
            </label>

            <details class="staff-share-details">
              <summary>Staff / Co-Mechanic Access &amp; Encryption Details</summary>
              <div style="margin-top: 10px;">
                <p class="panel-hint" style="margin-top: 0;">
                  Encrypted client-side with <strong>AES-256-GCM</strong> (<code>ENC:...</code>) and signed with your device's <strong>ECDSA P-256</strong> private key at <code>/shared_jobs/${escapeHtml(links.docId)}</code>.
                </p>

                <label class="form-field">
                  <span>Co-Mechanic / Editor Link</span>
                  <div class="input-with-icon">
                    <input type="text" id="share-editor-url" readonly value="${escapeAttr(links.editorUrl)}" />
                    <button type="button" id="btn-copy-editor-url" class="btn btn-secondary btn-sm">Copy</button>
                  </div>
                </label>

                <div class="form-row-2">
                  <label class="form-field">
                    <span>Share Document ID</span>
                    <input type="text" readonly value="${escapeAttr(links.docId)}" />
                  </label>
                  <label class="form-field">
                    <span>AES-256-GCM Encryption Key</span>
                    <input type="text" readonly value="${escapeAttr(links.password)}" />
                  </label>
                </div>

                <div class="invite-token-section">
                  <button type="button" id="btn-generate-single-invite" class="btn btn-secondary btn-sm">
                    Generate Single-Use Co-Editor Invite Token
                  </button>
                  <div id="single-invite-output" class="panel-hint"></div>
                </div>
              </div>
            </details>
          `
              : '<p>Initializing encrypted share document...</p>'
          }
        </div>
        <div class="card-actions">
          <button type="button" id="btn-close-share-modal" class="btn btn-primary">Done</button>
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
      copyCustomerBtn.textContent = 'Copied!'
    })
  }

  const copyEditorBtn = wrapper.querySelector('#btn-copy-editor-url')
  if (copyEditorBtn) {
    copyEditorBtn.addEventListener('click', () => {
      const inp = wrapper.querySelector('#share-editor-url')
      if (inp && navigator.clipboard) {
        navigator.clipboard.writeText(inp.value)
      }
      copyEditorBtn.textContent = 'Copied!'
    })
  }

  const genInviteBtn = wrapper.querySelector('#btn-generate-single-invite')
  if (genInviteBtn) {
    genInviteBtn.addEventListener('click', () => {
      const jobId = getActiveShareModalJobId()
      const job = (localFirst.state.jobs || []).find((h) => h.id === jobId)
      if (!job || !job.sharing) return
      const outEl = wrapper.querySelector('#single-invite-output')
      if (outEl) outEl.textContent = 'Generating signed single-use invite token...'
      localFirst.SyncTargets.Firestore.createShareInviteToken(
        job.sharing.docId,
        job.sharing.password
      )
        .then(({ url }) => {
          if (outEl) {
            outEl.innerHTML = `Single-use invite link: <code>${escapeHtml(url)}</code>`
          }
        })
        .catch((err) => {
          if (outEl) outEl.textContent = `Could not create cloud token: ${err.message}`
        })
    })
  }
}
