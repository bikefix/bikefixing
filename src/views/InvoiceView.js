import localFirst, { getStatus } from '../localFirst.js'
import { formatMoney, getActiveCurrency, getActiveCurrencySymbol, escapeHtml, escapeAttr } from './viewUtils.js'
import { t } from '../i18n/index.js'

const PAYMENT_METHOD_KEYS = {
  Card: 'invoice.method_card',
  Cash: 'invoice.method_cash',
  'Bank Transfer': 'invoice.method_bank_transfer',
  'Cycle to Work': 'invoice.method_cycle_to_work',
  Other: 'invoice.method_other'
}

function translatePaymentMethod(method) {
  const key = PAYMENT_METHOD_KEYS[method]
  return key ? t(key) : method
}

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
  const jobCurrency = getActiveCurrency(job)
  const money = (val) => formatMoney(val, app, jobCurrency)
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
    t('invoice.workshop_fallback')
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
    t('invoice.bicycle_fallback')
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
          ${shopHours ? `<div class="invoice-meta-line">${escapeHtml(t('common.hours'))}: ${escapeHtml(shopHours)}</div>` : ''}
          ${vatNumber ? `<div class="invoice-meta-line"><strong>${escapeHtml(t('invoice.vat_reg'))}</strong> ${escapeHtml(vatNumber)}</div>` : ''}
        </div>

        <div class="invoice-title-block">
          <div class="invoice-doc-heading">${escapeHtml(t('invoice.doc_heading'))}</div>
          <div class="invoice-status-stamp ${meta.paid ? 'paid' : 'due'}" data-testid="invoice-status-stamp">
            ${escapeHtml(meta.paid ? t('invoice.status_paid') : t('invoice.status_due'))}
          </div>
          <dl class="invoice-ref-grid">
            <dt>${escapeHtml(t('invoice.number_label'))}</dt>
            <dd data-testid="invoice-number-display">${escapeHtml(meta.invoiceNumber)}</dd>
            <dt>${escapeHtml(t('invoice.issue_date'))}</dt>
            <dd>${escapeHtml(meta.issueDate)}</dd>
            <dt>${escapeHtml(t('invoice.due_date'))}</dt>
            <dd>${escapeHtml(meta.dueDate)}</dd>
            <dt>${escapeHtml(t('invoice.job_ref'))}</dt>
            <dd>${escapeHtml(job.id)}</dd>
          </dl>
        </div>
      </header>

      <section class="invoice-parties-grid">
        <div class="invoice-party-card">
          <div class="invoice-section-label">${escapeHtml(t('invoice.bill_to'))}</div>
          <div class="invoice-party-primary">${escapeHtml(customerName || t('invoice.walkin_customer'))}</div>
          ${customerPhone ? `<div class="invoice-meta-line">${escapeHtml(t('common.phone'))}: ${escapeHtml(customerPhone)}</div>` : ''}
          ${customerEmail ? `<div class="invoice-meta-line">${escapeHtml(t('common.email'))}: ${escapeHtml(customerEmail)}</div>` : ''}
        </div>

        <div class="invoice-party-card">
          <div class="invoice-section-label">${escapeHtml(t('invoice.bicycle_and_repair'))}</div>
          <div class="invoice-party-primary">${escapeHtml(bikeMakeModel)}</div>
          ${frameNumber ? `<div class="invoice-meta-line">${escapeHtml(t('invoice.frame_serial'))} ${escapeHtml(frameNumber)}</div>` : ''}
          <div class="invoice-meta-line">${escapeHtml(t('job.status_label'))} ${escapeHtml(t(`status.${jobStatus}`, {}, jobStatus))}</div>
          ${job.description ? `<div class="invoice-meta-line">${escapeHtml(t('invoice.work_notes'))} ${escapeHtml(job.description)}</div>` : ''}
        </div>
      </section>

      <section class="invoice-items-section">
        <table class="invoice-table" data-testid="invoice-items-table">
          <thead>
            <tr>
              <th style="width: 32px;">#</th>
              <th>${escapeHtml(t('invoice.col_item_desc'))}</th>
              <th class="num-col">${escapeHtml(t('invoice.col_qty'))}</th>
              <th class="num-col">${escapeHtml(t('invoice.col_price'))}</th>
            </tr>
          </thead>
          <tbody>
            ${
              lines.length === 0
                ? `<tr><td colspan="4" style="text-align:center; color:#555; padding:18px;">${escapeHtml(t('job.no_parts_labour'))}</td></tr>`
                : lines
                    .map(
                      (line) => `
                  <tr>
                    <td>${line.index}</td>
                    <td>
                      <div class="invoice-item-title">${escapeHtml(line.title)}</div>
                      ${line.description ? `<div class="invoice-item-desc">${escapeHtml(line.description)}</div>` : ''}
                    </td>
                    <td class="num-col">${line.qty}</td>
                    <td class="num-col"><strong>${money(line.lineTotal)}</strong></td>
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
              <strong>${escapeHtml(t('invoice.payment_received'))}</strong>
              <div>
                ${escapeHtml(
                  t('invoice.paid_summary', {
                    amount: money(totals.amountPaid),
                    via: meta.paymentMethod
                      ? t('invoice.paid_via', { method: translatePaymentMethod(meta.paymentMethod) })
                      : '',
                    on: meta.paidDate ? t('invoice.paid_on', { date: meta.paidDate }) : ''
                  })
                )}
              </div>
            </div>
          `
              : ''
          }
          ${
            paymentTerms
              ? `
            <div class="invoice-note-block">
              <div class="invoice-section-label">${escapeHtml(t('invoice.payment_details_terms'))}</div>
              <div>${escapeHtml(paymentTerms)}</div>
            </div>
          `
              : ''
          }
          ${
            meta.notes
              ? `
            <div class="invoice-note-block">
              <div class="invoice-section-label">${escapeHtml(t('invoice.notes_heading'))}</div>
              <div>${escapeHtml(meta.notes)}</div>
            </div>
          `
              : ''
          }
        </div>

        <div class="invoice-totals-box" data-testid="invoice-totals-box">
          <div class="invoice-total-line">
            <span>${escapeHtml(t('invoice.parts_subtotal'))}</span>
            <span>${money(totals.partsTotal)}</span>
          </div>
          <div class="invoice-total-line">
            <span>${escapeHtml(t('invoice.labour_subtotal'))}</span>
            <span>${money(totals.labourTotal)}</span>
          </div>
          ${
            totals.discount > 0
              ? `
            <div class="invoice-total-line">
              <span>${escapeHtml(t('invoice.discount'))}</span>
              <span>&minus;${money(totals.discount)}</span>
            </div>
          `
              : ''
          }
          ${
            meta.vatRate > 0
              ? `
            <div class="invoice-total-line">
              <span>${escapeHtml(t('invoice.net_ex_vat'))}</span>
              <span data-testid="invoice-net-total">${money(totals.netTotal)}</span>
            </div>
            <div class="invoice-total-line">
              <span>${escapeHtml(meta.vatMode === 'inclusive' ? t('invoice.includes_vat', { rate: meta.vatRate }) : t('invoice.vat_rate', { rate: meta.vatRate }))}</span>
              <span data-testid="invoice-vat-amount">${money(totals.vatAmount)}</span>
            </div>
          `
              : ''
          }
          <div class="invoice-total-line invoice-grand-total">
            <span>${escapeHtml(t('invoice.total'))}</span>
            <span data-testid="invoice-grand-total">${money(totals.grandTotal)}</span>
          </div>
          ${
            meta.paid
              ? `
            <div class="invoice-total-line">
              <span>${escapeHtml(t('invoice.amount_paid'))}</span>
              <span>&minus;${money(totals.amountPaid)}</span>
            </div>
          `
              : ''
          }
          <div class="invoice-total-line invoice-balance-due">
            <span>${escapeHtml(t('invoice.balance_due'))}</span>
            <span data-testid="invoice-balance-due">${money(totals.balanceDue)}</span>
          </div>
        </div>
      </section>

      <footer class="invoice-footer">
        <div class="invoice-footer-text">
          ${escapeHtml(t('invoice.thank_you', { shopName }))}
          ${
            job.signOff && job.signOff.signedAt
              ? `<div class="invoice-signoff-line" data-testid="invoice-signoff-stamp">
                  &#9989; <strong>${escapeHtml(t('invoice.signed_off_label'))}</strong> ${escapeHtml(
                    job.signOff.signedDate
                      ? t('job.signed_by_on', {
                          name: `${job.signOff.signedByName || t('job.workshop_staff_fallback')} (${job.signOff.shopName || shopName})`,
                          date: job.signOff.signedDate
                        })
                      : t('job.signed_by', {
                          name: `${job.signOff.signedByName || t('job.workshop_staff_fallback')} (${job.signOff.shopName || shopName})`
                        })
                  )}${job.signOff.note ? ` &mdash; ${escapeHtml(job.signOff.note)}` : ''}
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
              <strong>${escapeHtml(t('invoice.track_repair_history'))}</strong>
              <div>${escapeHtml(t('invoice.scan_open_live'))}</div>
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
  let lastRenderedHtml = null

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

  function render(options = {}) {
    const onlyIfChanged = Boolean(options?.onlyIfChanged)
    const job = findJob()
    if (!job) {
      const notFoundHtml = `
        <div class="card edit-card no-print" data-testid="invoice-not-found">
          <div class="card-title"><h2>${escapeHtml(t('invoice.not_found_title'))}</h2></div>
          <div class="card-text">
            <p>${escapeHtml(t('invoice.not_found_body', { jobId }))}</p>
          </div>
          <div class="card-actions">
            <a href="/jobs" class="btn btn-primary" data-history-back>${escapeHtml(t('jobs.back_to_jobs'))}</a>
          </div>
        </div>
      `
      if (onlyIfChanged && notFoundHtml === lastRenderedHtml) return false
      lastRenderedHtml = notFoundHtml
      wrapper.innerHTML = notFoundHtml
      return true
    }

    const role = localFirst.state.role
    const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
    const canEdit = !isReadOnly && role !== 'customer'
    const meta = getResolvedInvoiceMeta(job)
    const profile = localFirst.state.profile || {}

    const nextHtml = `
      <div class="invoice-toolbar no-print" data-testid="invoice-toolbar">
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
              ${meta.paid ? `&#9989; ${escapeHtml(t('invoice.marked_paid'))}` : escapeHtml(t('invoice.mark_as_paid'))}
            </button>
            <button
              type="button"
              id="btn-toggle-invoice-settings"
              data-testid="btn-toggle-invoice-settings"
              class="btn ${showSettings ? 'btn-primary' : 'btn-secondary'} btn-sm"
            >
              ${escapeHtml(showSettings ? t('invoice.hide_settings') : t('invoice.edit_details'))}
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
            ${escapeHtml(t('invoice.print_pdf'))}
          </button>
        </div>
      </div>

      ${
        canEdit && showSettings
          ? `
        <div class="card edit-card no-print" data-testid="invoice-settings-panel" style="margin-bottom: 16px;">
          <div class="card-title">
            <h3>${escapeHtml(t('invoice.settings_heading'))}</h3>
          </div>
          <div class="card-text">
            <div class="form-row-3">
              <label class="form-field">
                <span>${escapeHtml(t('invoice.invoice_number'))}</span>
                <input type="text" id="inv-number" data-testid="inv-number" value="${escapeAttr(meta.invoiceNumber)}" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('invoice.issue_date'))}</span>
                <input type="date" id="inv-issue-date" data-testid="inv-issue-date" value="${escapeAttr(meta.issueDate)}" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('invoice.due_date'))}</span>
                <input type="date" id="inv-due-date" data-testid="inv-due-date" value="${escapeAttr(meta.dueDate)}" />
              </label>
            </div>

            <div class="form-row-3">
              <label class="form-field">
                <span>${escapeHtml(t('invoice.payment_status'))}</span>
                <label class="inline-check-label" style="margin-top: 8px;">
                  <input type="checkbox" id="inv-paid" data-testid="inv-paid" ${meta.paid ? 'checked' : ''} />
                  <span>${escapeHtml(t('invoice.paid_in_full'))}</span>
                </label>
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('invoice.payment_method'))}</span>
                <select id="inv-payment-method" data-testid="inv-payment-method" class="form-select">
                  ${['', 'Card', 'Cash', 'Bank Transfer', 'Cycle to Work', 'Other']
                    .map(
                      (m) =>
                        `<option value="${escapeAttr(m)}" ${meta.paymentMethod === m ? 'selected' : ''}>${escapeHtml(m ? translatePaymentMethod(m) : t('invoice.select_method'))}</option>`
                    )
                    .join('')}
                </select>
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('invoice.paid_date'))}</span>
                <input type="date" id="inv-paid-date" data-testid="inv-paid-date" value="${escapeAttr(meta.paidDate || localFirst.getTodayKey())}" />
              </label>
            </div>

            <div class="form-row-3">
              <label class="form-field">
                <span>${escapeHtml(t('invoice.discount_gbp', { currency: getActiveCurrencySymbol(job) }))}</span>
                <input type="number" id="inv-discount" data-testid="inv-discount" value="${escapeAttr(meta.discount)}" min="0" step="0.01" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('invoice.vat_rate_pct'))}</span>
                <input type="number" id="inv-vat-rate" data-testid="inv-vat-rate" value="${escapeAttr(meta.vatRate)}" min="0" max="100" step="0.5" placeholder="0 or 20" />
              </label>
              <label class="form-field">
                <span>${escapeHtml(t('invoice.vat_calculation'))}</span>
                <select id="inv-vat-mode" data-testid="inv-vat-mode" class="form-select">
                  <option value="inclusive" ${meta.vatMode === 'inclusive' ? 'selected' : ''}>${escapeHtml(t('invoice.vat_inclusive'))}</option>
                  <option value="exclusive" ${meta.vatMode === 'exclusive' ? 'selected' : ''}>${escapeHtml(t('invoice.vat_exclusive'))}</option>
                </select>
              </label>
            </div>

            <label class="form-field">
              <span>${escapeHtml(t('invoice.notes_warranty'))}</span>
              <textarea id="inv-notes" data-testid="inv-notes" rows="2" placeholder="${escapeAttr(t('invoice.notes_placeholder'))}">${escapeHtml(meta.notes)}</textarea>
            </label>

            <details class="staff-share-details" style="margin-top: 10px;">
              <summary>${escapeHtml(t('invoice.shop_billing_summary'))}</summary>
              <div style="margin-top: 10px;">
                <div class="form-row-2">
                  <label class="form-field">
                    <span>${escapeHtml(t('invoice.shop_business_address'))}</span>
                    <input type="text" id="inv-shop-address" data-testid="inv-shop-address" value="${escapeAttr(profile.businessAddress || '')}" placeholder="${escapeAttr(t('invoice.shop_address_placeholder'))}" />
                  </label>
                  <label class="form-field">
                    <span>${escapeHtml(t('invoice.vat_reg_number'))}</span>
                    <input type="text" id="inv-shop-vat-number" data-testid="inv-shop-vat-number" value="${escapeAttr(profile.vatNumber || '')}" placeholder="${escapeAttr(t('invoice.vat_reg_placeholder'))}" />
                  </label>
                </div>
                <label class="form-field">
                  <span>${escapeHtml(t('invoice.payment_terms_bank'))}</span>
                  <input type="text" id="inv-shop-payment-terms" data-testid="inv-shop-payment-terms" value="${escapeAttr(profile.paymentTerms || '')}" placeholder="${escapeAttr(t('invoice.payment_terms_placeholder'))}" />
                </label>
              </div>
            </details>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-invoice-settings" class="btn btn-secondary btn-sm">${escapeHtml(t('common.close'))}</button>
            <button type="button" id="btn-save-invoice" data-testid="btn-save-invoice" class="btn btn-primary btn-sm">${escapeHtml(t('invoice.save_details'))}</button>
          </div>
        </div>
      `
          : ''
      }

      ${buildInvoiceSheetHtml(job, app)}
    `
    if (onlyIfChanged && nextHtml === lastRenderedHtml) return false
    lastRenderedHtml = nextHtml
    wrapper.innerHTML = nextHtml

    bindEvents(job)
    return true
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
      render({ onlyIfChanged: true })
    }
  })

  return () => {
    unsub()
  }
}
