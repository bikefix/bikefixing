import localFirst, { getStatus, getJobPricingBreakdown } from '../localFirst.js'
import { formatMoney, calcPrice, escapeHtml } from './viewUtils.js'

export function buildPrintableTicketHtml(job, mode = 'receipt', app = null) {
  if (!job) return ''
  const linkedBike = job.bike ? localFirst.getBike(job.bike) : null
  const bikeName =
    `${linkedBike?.make || job.theBike?.make || ''} ${linkedBike?.model || job.theBike?.model || ''}`.trim() ||
    job.name ||
    'Bike'
  const phone =
    job.phone || job.customer?.phone || linkedBike?.phone || linkedBike?.customer?.phone || ''
  const customerName = job.customer?.name || linkedBike?.customer?.name || ''
  const shopName =
    job.shopName ||
    localFirst.state?.profile?.shopName ||
    localFirst.state?.profile?.displayName ||
    'Bikefix'
  const geohash = localFirst.state?.profile?.geohash || ''
  const st = getStatus(job)
  const pricing = getJobPricingBreakdown(job.services)
  const isTag = mode === 'tag'
  const shareLinks = job.sharing && job.sharing.enabled ? localFirst.getShareLinks(job) : null
  const receiptQrSvg =
    !isTag && shareLinks && shareLinks.customerUrl
      ? localFirst.generateQRCodeSVG(shareLinks.customerUrl, 152)
      : ''

  return `
    <div class="print-ticket-sheet" data-testid="print-ticket-sheet" data-print-mode="${mode}">
      <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:12px;">
        <div>
          <h2 style="margin:0; color:#111;">${escapeHtml(shopName)} — ${isTag ? 'Frame Tag' : 'Customer Receipt'}</h2>
          <div style="font-size:0.85rem; color:#444;">
            Job #${escapeHtml(job.id)} &bull; Date: ${escapeHtml(localFirst.getTodayKey())}${geohash ? ` &bull; Loc: ${escapeHtml(geohash)}` : ''}
          </div>
        </div>
        <div class="no-print" style="display:flex; gap:6px;">
          <button type="button" id="btn-trigger-window-print" class="btn btn-primary btn-sm">Print</button>
          <button type="button" id="btn-close-print-sheet" class="btn btn-secondary btn-sm">Close</button>
        </div>
      </div>
      <hr style="margin:10px 0; border:none; border-top:1px solid #ccc;" />
      <div style="display:flex; flex-wrap:wrap; gap:14px; font-size:0.95rem;">
        <div><strong>Bike:</strong> ${escapeHtml(bikeName)}</div>
        ${customerName ? `<div><strong>Customer:</strong> ${escapeHtml(customerName)}</div>` : ''}
        ${phone ? `<div><strong>Phone:</strong> ${escapeHtml(phone)}</div>` : ''}
        <div><strong>Status:</strong> ${escapeHtml(st)}</div>
        ${job.due ? `<div><strong>Due:</strong> ${escapeHtml(job.due)}</div>` : ''}
      </div>
      ${job.description ? `<p style="margin:8px 0 0; font-size:0.9rem;"><strong>Notes:</strong> ${escapeHtml(job.description)}</p>` : ''}
      ${
        Array.isArray(job.services) && job.services.length > 0
          ? `
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th>Type</th>
              <th>Qty</th>
              <th>Price</th>
            </tr>
          </thead>
          <tbody>
            ${job.services
              .map(
                (s) => `
              <tr>
                <td>${escapeHtml(s.title)}</td>
                <td>${escapeHtml(s.type === 'labour' ? 'Labour' : 'Part')}</td>
                <td>${Number(s.num || 1)}</td>
                <td>${formatMoney((s.price || 0) * (s.num || 1), app)}</td>
              </tr>
            `
              )
              .join('')}
          </tbody>
        </table>
      `
          : ''
      }
      ${
        !isTag
          ? `
        <div style="margin-top:12px; display:flex; justify-content:space-between; align-items:flex-end; flex-wrap:wrap; gap:16px;">
          ${
            receiptQrSvg
              ? `
            <div class="receipt-qr-block" data-testid="receipt-tracking-qr">
              <div class="receipt-qr-svg">${receiptQrSvg}</div>
              <div style="font-size:0.82rem; color:#333; max-width:220px;">
                <strong>Track Your Repair</strong>
                <div>Scan with your phone camera to check live status &amp; message ${escapeHtml(shopName)}.</div>
              </div>
            </div>
          `
              : '<div></div>'
          }
          <div style="text-align:right; font-size:0.95rem; margin-left:auto;">
            <div>Parts: ${formatMoney(pricing.partsTotal, app)} &bull; Labour: ${formatMoney(pricing.labourTotal, app)}</div>
            <div style="font-size:1.1rem; font-weight:700; margin-top:4px;">Total: ${calcPrice(job.services, app)}</div>
          </div>
        </div>
      `
          : ''
      }
    </div>
  `
}
