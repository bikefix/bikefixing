import localFirst, { getStatus } from '../localFirst.js'
import { formatMoney, escapeHtml, escapeAttr } from './viewUtils.js'

export function getDefaultInvoiceNumber(job) {
  if (!job) return 'INV-000001'
  const datePart = String(job.createdAt || localFirst.getTodayKey() || '').slice(0, 4) || String(new Date().getFullYear())
  const cleanId = String(job.id || '')
    .replace(/^job_?/i, '')
    .replace(/[^a-z0-9]/gi, '')
    .toUpperCase()
  const suffix = (cleanId.slice(-6) || '000001').padStart(6, '0')
  return `INV-${datePart}-${suffix}`
}

export function getResolvedInvoiceMeta(job) {
  const inv = job && job.invoice && typeof job.invoice === 'object' ? job.invoice : {}
  const today = localFirst.getTodayKey()
  const issueDate = String(inv.issueDate || today).trim() || today
  const dueDate = String(inv.dueDate || job?.due || issueDate).trim() || issueDate
  const vatRateRaw = Number(inv.vatRate)
  const vatRate = Number.isFinite(vatRateRaw) && vatRateRaw >= 0 && vatRateRaw <= 100 ? vatRateRaw : 0
  const discountRaw = Number(inv.discount)
  const discount = Number.isFinite(discountRaw) && discountRaw > 0 ? discountRaw : 0
  return {
    invoiceNumber: String(inv.invoiceNumber || '').trim() || getDefaultInvoiceNumber(job),
    issueDate,
    dueDate,
    paid: Boolean(inv.paid),
    paidDate: inv.paid ? String(inv.paidDate || today).trim() : String(inv.paidDate || '').trim(),
    paymentMethod: String(inv.paymentMethod || '').trim(),
    vatRate,
    vatMode: inv.vatMode === 'exclusive' ? 'exclusive' : 'inclusive',
    discount,
    notes: String(inv.notes || '').trim()
  }
}

export function computeInvoiceTotals(job) {
  const inv = getResolvedInvoiceMeta(job)
  const rawServices = Array.isArray(job?.services) ? job.services : []
  let partsTotal = 0
  let labourTotal = 0

  const lines = rawServices.map((srv, index) => {
    const qty = Number(srv?.num) > 0 ? Number(srv.num) : 1
    const isLab = srv?.type === 'labour'
    let partUnit = 0
    let labourUnit = 0
    if (isLab) {
      labourUnit = +(srv.price ?? srv.labourPrice ?? 0)
    } else if (srv?.itemPrice !== undefined || srv?.labourPrice !== undefined) {
      const iP = +(srv.itemPrice || 0)
      const lP = +(srv.labourPrice || 0)
      if (iP > 0 || lP > 0) {
        partUnit = iP
        labourUnit = lP
      } else {
        partUnit = +(srv.price || 0)
      }
    } else {
      partUnit = +(srv?.price || 0)
    }
    const partLine = Math.round(partUnit * qty * 100) / 100
    const labourLine = Math.round(labourUnit * qty * 100) / 100
    const lineTotal = Math.round((partLine + labourLine) * 100) / 100
    partsTotal += partLine
    labourTotal += labourLine
    const linkedPart = srv?.partId ? localFirst.getPart(srv.partId) : null
    return {
      index: index + 1,
      title: String(srv?.title || 'Workshop Item'),
      description: String(srv?.description || linkedPart?.jobDescription || '').trim(),
      type: isLab ? 'Labour' : srv?.type === 'part' ? 'Part' : 'Service',
      qty,
      partUnit,
      labourUnit,
      partLine,
      labourLine,
      lineTotal
    }
  })

  partsTotal = Math.round(partsTotal * 100) / 100
  labourTotal = Math.round(labourTotal * 100) / 100
  const grossSubtotal = Math.round((partsTotal + labourTotal) * 100) / 100
  const discount = Math.round(Math.min(grossSubtotal, Math.max(0, inv.discount)) * 100) / 100
  const afterDiscount = Math.round(Math.max(0, grossSubtotal - discount) * 100) / 100

  let netTotal = afterDiscount
  let vatAmount = 0
  let grandTotal = afterDiscount
  if (inv.vatRate > 0) {
    if (inv.vatMode === 'exclusive') {
      netTotal = afterDiscount
      vatAmount = Math.round(netTotal * (inv.vatRate / 100) * 100) / 100
      grandTotal = Math.round((netTotal + vatAmount) * 100) / 100
    } else {
      grandTotal = afterDiscount
      netTotal = Math.round((grandTotal / (1 + inv.vatRate / 100)) * 100) / 100
      vatAmount = Math.round((grandTotal - netTotal) * 100) / 100
    }
  }

  const amountPaid = inv.paid ? grandTotal : 0
  const balanceDue = inv.paid ? 0 : grandTotal

  return {
    meta: inv,
    lines,
    partsTotal,
    labourTotal,
    grossSubtotal,
    discount,
    netTotal,
    vatAmount,
    grandTotal,
    amountPaid,
    balanceDue
  }
}

export function buildInvoiceSheetHtml(job, app = null) {
  if (!job) return ''
  const totals = computeInvoiceTotals(job)
  const { meta, lines } = totals
  const linkedBike = job.bike ? localFirst.getBike(job.bike) : null
  const linkedCustomer = job.customerId ? localFirst.getCustomer(job.customerId) : null
  const profile = localFirst.state?.profile || {}
  const snap = job.shopBilling || {}
  const isStaff = localFirst.state?.role && localFirst.state.role !== 'customer'

  const shopName =
    (isStaff ? profile.shopName : '') ||
    snap.shopName ||
    job.shopName ||
    profile.shopName ||
    profile.displayName ||
    'Bikefix Workshop'
  const shopAddress = (isStaff ? profile.businessAddress : '') || snap.businessAddress || ''
  const shopPhone = (isStaff ? profile.phone : '') || snap.phone || ''
  const shopEmail = (isStaff ? profile.email : '') || snap.email || ''
  const shopHours = (isStaff ? profile.openingHours : '') || snap.openingHours || ''
  const vatNumber = (isStaff ? profile.vatNumber : '') || snap.vatNumber || ''
  const paymentTerms = (isStaff ? profile.paymentTerms : '') || snap.paymentTerms || ''

  const customerName =
    job.customer?.name || linkedCustomer?.name || linkedBike?.customer?.name || ''
  const customerPhone =
    job.phone ||
    job.customer?.phone ||
    linkedCustomer?.phone ||
    linkedBike?.phone ||
    linkedBike?.customer?.phone ||
    ''
  const customerEmail =
    job.email || job.customer?.email || linkedCustomer?.email || linkedBike?.customer?.email || ''

  const bikeMakeModel =
    `${linkedBike?.make || job.theBike?.make || ''} ${linkedBike?.model || job.theBike?.model || ''}`.trim() ||
    job.name ||
    'Bicycle'
  const frameNumber = linkedBike?.frameNumber || ''
  const jobStatus = getStatus(job)
  const shareLinks = job.sharing && job.sharing.enabled ? localFirst.getShareLinks(job) : null
  const qrSvg =
    shareLinks && shareLinks.customerUrl
      ? localFirst.generateQRCodeSVG(shareLinks.customerUrl, 116)
      : ''

  return `
    <article class="invoice-sheet" data-testid="invoice-sheet">
      <header class="invoice-header">
        <div class="invoice-shop-block">
          <h1 class="invoice-shop-name">${escapeHtml(shopName)}</h1>
          ${shopAddress ? `<div class="invoice-meta-line">${escapeHtml(shopAddress)}</div>` : ''}
          ${
            shopPhone || shopEmail
              ? `<div class="invoice-meta-line">${[shopPhone, shopEmail].filter(Boolean).map(escapeHtml).join(' &bull; ')}</div>`
              : ''
          }
          ${shopHours ? `<div class="invoice-meta-line">Hours: ${escapeHtml(shopHours)}</div>` : ''}
          ${vatNumber ? `<div class="invoice-meta-line"><strong>VAT Reg:</strong> ${escapeHtml(vatNumber)}</div>` : ''}
        </div>

        <div class="invoice-title-block">
          <div class="invoice-doc-heading">INVOICE</div>
          <div class="invoice-status-stamp ${meta.paid ? 'paid' : 'due'}" data-testid="invoice-status-stamp">
            ${meta.paid ? 'PAID' : 'BALANCE DUE'}
          </div>
          <dl class="invoice-ref-grid">
            <dt>Invoice #</dt>
            <dd data-testid="invoice-number-display">${escapeHtml(meta.invoiceNumber)}</dd>
            <dt>Issue Date</dt>
            <dd>${escapeHtml(meta.issueDate)}</dd>
            <dt>Due Date</dt>
            <dd>${escapeHtml(meta.dueDate)}</dd>
            <dt>Job Ref</dt>
            <dd>${escapeHtml(job.id)}</dd>
          </dl>
        </div>
      </header>

      <section class="invoice-parties-grid">
        <div class="invoice-party-card">
          <div class="invoice-section-label">Bill To</div>
          <div class="invoice-party-primary">${escapeHtml(customerName || 'Walk-in Customer')}</div>
          ${customerPhone ? `<div class="invoice-meta-line">Phone: ${escapeHtml(customerPhone)}</div>` : ''}
          ${customerEmail ? `<div class="invoice-meta-line">Email: ${escapeHtml(customerEmail)}</div>` : ''}
        </div>

        <div class="invoice-party-card">
          <div class="invoice-section-label">Bicycle &amp; Repair</div>
          <div class="invoice-party-primary">${escapeHtml(bikeMakeModel)}</div>
          ${frameNumber ? `<div class="invoice-meta-line">Frame / Serial #: ${escapeHtml(frameNumber)}</div>` : ''}
          <div class="invoice-meta-line">Status: ${escapeHtml(jobStatus)}</div>
          ${job.description ? `<div class="invoice-meta-line">Work Notes: ${escapeHtml(job.description)}</div>` : ''}
        </div>
      </section>

      <section class="invoice-items-section">
        <table class="invoice-table" data-testid="invoice-items-table">
          <thead>
            <tr>
              <th style="width: 32px;">#</th>
              <th>Item / Description</th>
              <th>Type</th>
              <th class="num-col">Qty</th>
              <th class="num-col">Parts</th>
              <th class="num-col">Labour</th>
              <th class="num-col">Total</th>
            </tr>
          </thead>
          <tbody>
            ${
              lines.length === 0
                ? `<tr><td colspan="7" style="text-align:center; color:#555; padding:18px;">No parts or labour added yet.</td></tr>`
                : lines
                    .map(
                      (line) => `
                  <tr>
                    <td>${line.index}</td>
                    <td>
                      <div class="invoice-item-title">${escapeHtml(line.title)}</div>
                      ${line.description ? `<div class="invoice-item-desc">${escapeHtml(line.description)}</div>` : ''}
                    </td>
                    <td>${escapeHtml(line.type)}</td>
                    <td class="num-col">${line.qty}</td>
                    <td class="num-col">${formatMoney(line.partLine, app)}</td>
                    <td class="num-col">${formatMoney(line.labourLine, app)}</td>
                    <td class="num-col"><strong>${formatMoney(line.lineTotal, app)}</strong></td>
                  </tr>
                `
                    )
                    .join('')
            }
          </tbody>
        </table>
      </section>

      <section class="invoice-summary-row">
        <div class="invoice-notes-col">
          ${
            meta.paid
              ? `
            <div class="invoice-payment-confirmation" data-testid="invoice-payment-confirmation">
              <strong>Payment Received</strong>
              <div>
                Paid ${formatMoney(totals.amountPaid, app)}${meta.paymentMethod ? ` via ${escapeHtml(meta.paymentMethod)}` : ''}${meta.paidDate ? ` on ${escapeHtml(meta.paidDate)}` : ''}.
              </div>
            </div>
          `
              : ''
          }
          ${
            paymentTerms
              ? `
            <div class="invoice-note-block">
              <div class="invoice-section-label">Payment Details &amp; Terms</div>
              <div>${escapeHtml(paymentTerms)}</div>
            </div>
          `
              : ''
          }
          ${
            meta.notes
              ? `
            <div class="invoice-note-block">
              <div class="invoice-section-label">Notes</div>
              <div>${escapeHtml(meta.notes)}</div>
            </div>
          `
              : ''
          }
        </div>

        <div class="invoice-totals-box" data-testid="invoice-totals-box">
          <div class="invoice-total-line">
            <span>Parts Subtotal</span>
            <span>${formatMoney(totals.partsTotal, app)}</span>
          </div>
          <div class="invoice-total-line">
            <span>Labour Subtotal</span>
            <span>${formatMoney(totals.labourTotal, app)}</span>
          </div>
          ${
            totals.discount > 0
              ? `
            <div class="invoice-total-line">
              <span>Discount</span>
              <span>&minus;${formatMoney(totals.discount, app)}</span>
            </div>
          `
              : ''
          }
          ${
            meta.vatRate > 0
              ? `
            <div class="invoice-total-line">
              <span>Net (ex VAT)</span>
              <span data-testid="invoice-net-total">${formatMoney(totals.netTotal, app)}</span>
            </div>
            <div class="invoice-total-line">
              <span>${meta.vatMode === 'inclusive' ? `Includes VAT (${meta.vatRate}%)` : `VAT (${meta.vatRate}%)`}</span>
              <span data-testid="invoice-vat-amount">${formatMoney(totals.vatAmount, app)}</span>
            </div>
          `
              : ''
          }
          <div class="invoice-total-line invoice-grand-total">
            <span>Total</span>
            <span data-testid="invoice-grand-total">${formatMoney(totals.grandTotal, app)}</span>
          </div>
          ${
            meta.paid
              ? `
            <div class="invoice-total-line">
              <span>Amount Paid</span>
              <span>&minus;${formatMoney(totals.amountPaid, app)}</span>
            </div>
          `
              : ''
          }
          <div class="invoice-total-line invoice-balance-due">
            <span>Balance Due</span>
            <span data-testid="invoice-balance-due">${formatMoney(totals.balanceDue, app)}</span>
          </div>
        </div>
      </section>

      <footer class="invoice-footer">
        <div class="invoice-footer-text">
          Thank you for riding with <strong>${escapeHtml(shopName)}</strong>.
          ${
            job.signOff && job.signOff.signedAt
              ? `<div class="invoice-signoff-line" data-testid="invoice-signoff-stamp">
                  &#9989; <strong>Signed Off</strong> by ${escapeHtml(job.signOff.signedByName || 'Workshop Staff')} (${escapeHtml(job.signOff.shopName || shopName)})${job.signOff.signedDate ? ` on ${escapeHtml(job.signOff.signedDate)}` : ''}${job.signOff.note ? ` &mdash; ${escapeHtml(job.signOff.note)}` : ''}
                </div>`
              : ''
          }
        </div>
        ${
          qrSvg
            ? `
          <div class="invoice-qr-block" data-testid="invoice-tracking-qr">
            <div class="receipt-qr-svg">${qrSvg}</div>
            <div class="invoice-qr-caption">
              <strong>Track Repair &amp; History</strong>
              <div>Scan to open your live job &amp; messages</div>
            </div>
          </div>
        `
            : ''
        }
      </footer>
    </article>
  `
}

export function renderInvoiceView(container, app, params = {}) {
  const jobId = params.id || ''
  const wrapper = document.createElement('div')
  wrapper.className = 'invoice-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let showSettings = false
  let feedbackMsg = ''
  let feedbackType = 'success'

  function findJob() {
    return (localFirst.state.jobs || []).find(
      (h) => h.id === jobId || (h.sharing && h.sharing.docId === jobId)
    )
  }

  function triggerPrint() {
    if (typeof window !== 'undefined' && typeof window.print === 'function') {
      try {
        window.print()
      } catch {
        // ignore in headless/jsdom
      }
    }
  }

  function render() {
    const job = findJob()
    if (!job) {
      wrapper.innerHTML = `
        <div class="card edit-card no-print" data-testid="invoice-not-found">
          <div class="card-title"><h2>Invoice Not Found</h2></div>
          <div class="card-text">
            <p>Could not find job <code>${escapeHtml(jobId)}</code> locally on this device.</p>
          </div>
          <div class="card-actions">
            <a href="/jobs" class="btn btn-primary" data-history-back>Back to Jobs</a>
          </div>
        </div>
      `
      return
    }

    const role = localFirst.state.role
    const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
    const canEdit = !isReadOnly && role !== 'customer'
    const meta = getResolvedInvoiceMeta(job)
    const profile = localFirst.state.profile || {}

    wrapper.innerHTML = `
      <div class="invoice-toolbar no-print" data-testid="invoice-toolbar">
        <div class="role-toggle-row">
          <a href="/jobs/${escapeAttr(job.id)}" class="btn btn-secondary btn-sm" data-history-back>&larr; Back to Job</a>
          <a href="/jobs" class="btn btn-text btn-sm">All Jobs</a>
        </div>
        <div class="role-toggle-row">
          ${
            canEdit
              ? `
            <button
              type="button"
              id="btn-quick-toggle-paid"
              data-testid="btn-quick-toggle-paid"
              class="btn ${meta.paid ? 'btn-secondary' : 'btn-secondary'} btn-sm"
            >
              ${meta.paid ? '&#9989; Marked Paid' : 'Mark as Paid'}
            </button>
            <button
              type="button"
              id="btn-toggle-invoice-settings"
              data-testid="btn-toggle-invoice-settings"
              class="btn ${showSettings ? 'btn-primary' : 'btn-secondary'} btn-sm"
            >
              ${showSettings ? 'Hide Invoice Settings' : 'Edit Invoice Details'}
            </button>
          `
              : ''
          }
          <button
            type="button"
            id="btn-print-invoice"
            data-testid="btn-print-invoice"
            class="btn btn-primary btn-sm"
          >
            Print / Save PDF
          </button>
        </div>
      </div>

      ${
        feedbackMsg
          ? `<div class="status-banner status-banner-${feedbackType} no-print" data-testid="invoice-feedback">${escapeHtml(feedbackMsg)}</div>`
          : ''
      }

      ${
        canEdit && showSettings
          ? `
        <div class="card edit-card no-print" data-testid="invoice-settings-panel" style="margin-bottom: 16px;">
          <div class="card-title">
            <h3>Invoice Settings</h3>
          </div>
          <div class="card-text">
            <div class="form-row-3">
              <label class="form-field">
                <span>Invoice Number</span>
                <input type="text" id="inv-number" data-testid="inv-number" value="${escapeAttr(meta.invoiceNumber)}" />
              </label>
              <label class="form-field">
                <span>Issue Date</span>
                <input type="date" id="inv-issue-date" data-testid="inv-issue-date" value="${escapeAttr(meta.issueDate)}" />
              </label>
              <label class="form-field">
                <span>Due Date</span>
                <input type="date" id="inv-due-date" data-testid="inv-due-date" value="${escapeAttr(meta.dueDate)}" />
              </label>
            </div>

            <div class="form-row-3">
              <label class="form-field">
                <span>Payment Status</span>
                <label class="inline-check-label" style="margin-top: 8px;">
                  <input type="checkbox" id="inv-paid" data-testid="inv-paid" ${meta.paid ? 'checked' : ''} />
                  <span>Paid in full</span>
                </label>
              </label>
              <label class="form-field">
                <span>Payment Method</span>
                <select id="inv-payment-method" data-testid="inv-payment-method" class="form-select">
                  ${['', 'Card', 'Cash', 'Bank Transfer', 'Cycle to Work', 'Other']
                    .map(
                      (m) =>
                        `<option value="${escapeAttr(m)}" ${meta.paymentMethod === m ? 'selected' : ''}>${m || '-- Select method --'}</option>`
                    )
                    .join('')}
                </select>
              </label>
              <label class="form-field">
                <span>Paid Date</span>
                <input type="date" id="inv-paid-date" data-testid="inv-paid-date" value="${escapeAttr(meta.paidDate || localFirst.getTodayKey())}" />
              </label>
            </div>

            <div class="form-row-3">
              <label class="form-field">
                <span>Discount (&pound;)</span>
                <input type="number" id="inv-discount" data-testid="inv-discount" value="${escapeAttr(meta.discount)}" min="0" step="0.01" />
              </label>
              <label class="form-field">
                <span>VAT Rate (%)</span>
                <input type="number" id="inv-vat-rate" data-testid="inv-vat-rate" value="${escapeAttr(meta.vatRate)}" min="0" max="100" step="0.5" placeholder="0 or 20" />
              </label>
              <label class="form-field">
                <span>VAT Calculation</span>
                <select id="inv-vat-mode" data-testid="inv-vat-mode" class="form-select">
                  <option value="inclusive" ${meta.vatMode === 'inclusive' ? 'selected' : ''}>Prices include VAT (UK retail)</option>
                  <option value="exclusive" ${meta.vatMode === 'exclusive' ? 'selected' : ''}>Add VAT on top</option>
                </select>
              </label>
            </div>

            <label class="form-field">
              <span>Invoice Notes / Warranty (optional)</span>
              <textarea id="inv-notes" data-testid="inv-notes" rows="2" placeholder="e.g. All labour guaranteed for 30 days.">${escapeHtml(meta.notes)}</textarea>
            </label>

            <details class="staff-share-details" style="margin-top: 10px;">
              <summary>Shop Billing Header (saved to Shop Profile for all invoices)</summary>
              <div style="margin-top: 10px;">
                <div class="form-row-2">
                  <label class="form-field">
                    <span>Shop Business Address</span>
                    <input type="text" id="inv-shop-address" data-testid="inv-shop-address" value="${escapeAttr(profile.businessAddress || '')}" placeholder="e.g. 42 Chalk Farm Road, London NW1 8AJ" />
                  </label>
                  <label class="form-field">
                    <span>VAT Registration Number</span>
                    <input type="text" id="inv-shop-vat-number" data-testid="inv-shop-vat-number" value="${escapeAttr(profile.vatNumber || '')}" placeholder="e.g. GB 123 4567 89" />
                  </label>
                </div>
                <label class="form-field">
                  <span>Payment Terms &amp; Bank Details</span>
                  <input type="text" id="inv-shop-payment-terms" data-testid="inv-shop-payment-terms" value="${escapeAttr(profile.paymentTerms || '')}" placeholder="e.g. Due on collection; BACS: 00-00-00 / 12345678" />
                </label>
              </div>
            </details>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-invoice-settings" class="btn btn-secondary btn-sm">Close</button>
            <button type="button" id="btn-save-invoice" data-testid="btn-save-invoice" class="btn btn-primary btn-sm">Save Invoice Details</button>
          </div>
        </div>
      `
          : ''
      }

      ${buildInvoiceSheetHtml(job, app)}
    `

    bindEvents(job)
  }

  function bindEvents(job) {
    wrapper.querySelector('#btn-print-invoice')?.addEventListener('click', () => {
      triggerPrint()
    })

    wrapper.querySelector('#btn-toggle-invoice-settings')?.addEventListener('click', () => {
      showSettings = !showSettings
      render()
    })

    wrapper.querySelector('#btn-cancel-invoice-settings')?.addEventListener('click', () => {
      showSettings = false
      render()
    })

    wrapper.querySelector('#btn-quick-toggle-paid')?.addEventListener('click', () => {
      const current = getResolvedInvoiceMeta(job)
      const nextPaid = !current.paid
      job.invoice = {
        ...current,
        paid: nextPaid,
        paidDate: nextPaid ? current.paidDate || localFirst.getTodayKey() : '',
        updatedAt: Date.now()
      }
      localFirst.saveJob(job, { allowPostSignOffMetadataUpdate: true })
      feedbackMsg = nextPaid ? 'Invoice marked as Paid.' : 'Invoice marked as Unpaid.'
      feedbackType = 'success'
      render()
    })

    wrapper.querySelector('#btn-save-invoice')?.addEventListener('click', () => {
      const invoiceNumber =
        wrapper.querySelector('#inv-number')?.value.trim() || getDefaultInvoiceNumber(job)
      const issueDate = wrapper.querySelector('#inv-issue-date')?.value || localFirst.getTodayKey()
      const dueDate = wrapper.querySelector('#inv-due-date')?.value || issueDate
      const paid = Boolean(wrapper.querySelector('#inv-paid')?.checked)
      const paymentMethod = wrapper.querySelector('#inv-payment-method')?.value || ''
      const paidDate = paid
        ? wrapper.querySelector('#inv-paid-date')?.value || localFirst.getTodayKey()
        : ''
      const discountRaw = parseFloat(wrapper.querySelector('#inv-discount')?.value || '0')
      const discount = Number.isFinite(discountRaw) && discountRaw > 0 ? discountRaw : 0
      const vatRateRaw = parseFloat(wrapper.querySelector('#inv-vat-rate')?.value || '0')
      const vatRate =
        Number.isFinite(vatRateRaw) && vatRateRaw >= 0 && vatRateRaw <= 100 ? vatRateRaw : 0
      const vatMode =
        wrapper.querySelector('#inv-vat-mode')?.value === 'exclusive' ? 'exclusive' : 'inclusive'
      const notes = wrapper.querySelector('#inv-notes')?.value.trim() || ''

      const shopAddress = wrapper.querySelector('#inv-shop-address')?.value.trim()
      const vatNumber = wrapper.querySelector('#inv-shop-vat-number')?.value.trim()
      const paymentTerms = wrapper.querySelector('#inv-shop-payment-terms')?.value.trim()
      const currentRole = localFirst.state.role
      if (
        currentRole &&
        currentRole !== 'customer' &&
        (shopAddress !== undefined || vatNumber !== undefined || paymentTerms !== undefined)
      ) {
        localFirst.setRole(currentRole, {
          ...(shopAddress !== undefined ? { businessAddress: shopAddress } : {}),
          ...(vatNumber !== undefined ? { vatNumber } : {}),
          ...(paymentTerms !== undefined ? { paymentTerms } : {})
        })
      }

      job.invoice = {
        invoiceNumber,
        issueDate,
        dueDate,
        paid,
        paidDate,
        paymentMethod,
        discount,
        vatRate,
        vatMode,
        notes,
        updatedAt: Date.now()
      }
      localFirst.saveJob(job, { allowPostSignOffMetadataUpdate: true })
      feedbackMsg = `Saved invoice ${invoiceNumber}!`
      feedbackType = 'success'
      showSettings = false
      render()
    })
  }

  render()

  const unsub = localFirst.subscribe(() => {
    if (!wrapper.isConnected) {
      unsub()
      return
    }
    if (!showSettings) {
      render()
    }
  })

  return () => {
    unsub()
  }
}
