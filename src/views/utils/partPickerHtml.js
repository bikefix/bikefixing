import localFirst, { normalizeRole } from '../../localFirst.js'
import { escapeAttr, escapeHtml, formatMoney } from './textFormat.js'

export function sanitizePartImageSrc(raw) {
  const src = String(raw || '').trim()
  if (!src) return ''
  if (/^(data:image\/(png|jpe?g|webp|gif);base64,|https?:\/\/|\/)/i.test(src)) {
    return src
  }
  return ''
}

export function formatPartPriceHtml(
  part,
  app = null,
  { includeTotal = false, role = localFirst.state?.role } = {}
) {
  const itemPrice = +(part?.itemPrice || 0)
  const labourPrice = +(part?.labourPrice || 0)
  const hasItem = Number.isFinite(itemPrice) && Math.round(itemPrice * 100) > 0
  const hasLabour = Number.isFinite(labourPrice) && Math.round(labourPrice * 100) > 0
  if (!hasItem && !hasLabour) return ''
  if (normalizeRole(role) === 'shop') {
    const total = (hasItem ? itemPrice : 0) + (hasLabour ? labourPrice : 0)
    const val = formatMoney(total, app)
    return includeTotal ? `<strong>${val}</strong>` : val
  }
  if (hasItem && hasLabour) {
    const base = `Part ${formatMoney(itemPrice, app)} + Labour ${formatMoney(labourPrice, app)}`
    return includeTotal
      ? `${base} = <strong>${formatMoney(itemPrice + labourPrice, app)}</strong>`
      : base
  }
  if (hasItem) {
    const val = formatMoney(itemPrice, app)
    return includeTotal ? `Part <strong>${val}</strong>` : `Part ${val}`
  }
  const val = formatMoney(labourPrice, app)
  return includeTotal ? `Labour <strong>${val}</strong>` : `Labour ${val}`
}

export function renderPartPickerRowHtml(part, options = {}) {
  const { app = null, buttonAttrs = '', role = localFirst.state?.role } = options
  const safeImg = sanitizePartImageSrc(part.image)
  const priceHtml = formatPartPriceHtml(part, app, { role })

  return `
    <button type="button" class="part-picker-row part-picker-row-clickable" ${buttonAttrs}>
      <div class="part-picker-item-body">
        ${
          safeImg
            ? `<img
                src="${escapeAttr(safeImg)}"
                alt="${escapeAttr(part.title || 'Part photo')}"
                class="part-picker-thumb"
                data-testid="part-picker-thumb-${escapeAttr(part.id || '')}"
                loading="lazy"
                decoding="async"
                onerror="this.style.display='none'"
              />`
            : ''
        }
        <div class="part-picker-info">
          <div class="part-picker-title">
            <strong>${escapeHtml(part.title)}</strong>
          </div>
          ${priceHtml ? `<span class="part-picker-price">${priceHtml}</span>` : ''}
        </div>
      </div>
    </button>
  `
}

export function renderOtherPartPickerOptionHtml() {
  return `
    <button
      type="button"
      class="part-picker-row part-picker-row-clickable part-picker-other-option"
      data-action="open-other-part"
    >
      <span class="part-picker-title"><strong>Other</strong></span>
      <span class="panel-hint">Add a custom part or service</span>
    </button>
  `
}

function renderOtherCheckHtml(prefix, key, idSuffix, label, checked, extraClass = '') {
  return `
    <label class="inline-check-label part-picker-other-check ${extraClass}">
      <input
        type="checkbox"
        id="${prefix}-other-${idSuffix}"
        data-testid="${prefix}-other-${idSuffix}"
        data-other-flag="${key}"
        ${checked ? 'checked' : ''}
      />
      <span>${escapeHtml(label)}</span>
    </label>
  `
}

function renderOtherTextFieldHtml(prefix, key, idSuffix, label, value, extraAttrs = '') {
  return `
    <label class="form-field">
      <span>${escapeHtml(label)}</span>
      <input type="text" id="${prefix}-other-${idSuffix}" data-other-field="${key}" value="${escapeAttr(value ?? '')}" ${extraAttrs} />
    </label>
  `
}

// Workshop-staff-only extras: "More details" reveals catalogue fields plus
// Add to catalogue / Ordering part (-> Awaiting Parts) / Copy part options.
export function renderOtherPartMoreDetailsHtml(prefix, values = {}) {
  const more = Boolean(values.moreDetails)
  return `
    ${renderOtherCheckHtml(prefix, 'moreDetails', 'more', 'More details', more)}
    ${
      more
        ? `
      <div class="part-picker-other-more" data-testid="${prefix}-other-more-details">
        <div class="form-row-3">
          ${renderOtherTextFieldHtml(prefix, 'category', 'category', 'Category', values.category)}
          ${renderOtherTextFieldHtml(prefix, 'make', 'make', 'Make', values.make)}
          <label class="form-field">
            <span>Weight (order)</span>
            <input type="number" step="any" id="${prefix}-other-weight" data-other-field="weight" value="${escapeAttr(values.weight ?? '')}" />
          </label>
        </div>
        <div class="form-row-3">
          ${renderOtherTextFieldHtml(prefix, 'supplierId', 'supplier-id', 'Supplier ID', values.supplierId)}
          ${renderOtherTextFieldHtml(prefix, 'supplierPartNo', 'supplier-part-no', 'Supplier part no', values.supplierPartNo)}
          ${renderOtherTextFieldHtml(prefix, 'barcode', 'barcode', 'Barcode', values.barcode)}
        </div>
        <div class="part-picker-other-options">
          ${renderOtherCheckHtml(prefix, 'addToCatalogue', 'add-catalogue', 'Add part to catalogue', values.addToCatalogue)}
          ${renderOtherCheckHtml(prefix, 'ordering', 'ordering', 'Ordering part (records order date & who ordered)', values.ordering)}
          ${
            values.ordering
              ? renderOtherCheckHtml(
                  prefix,
                  'awaitParts',
                  'await-parts',
                  'Move job to Awaiting Parts',
                  values.awaitParts,
                  'part-picker-other-sub'
                )
              : ''
          }
          ${renderOtherCheckHtml(prefix, 'copyMode', 'copy', 'Copy part', values.copyMode)}
          ${
            values.copyMode
              ? `<div class="panel-hint part-picker-copy-hint" data-testid="${prefix}-other-copy-hint">Copy mode: the next part you click will be copied into this form instead of being added.</div>`
              : ''
          }
        </div>
      </div>`
        : ''
    }
  `
}

export function renderOtherPartFormHtml(prefix, includePrivateCost, values = {}) {
  return `
    <form class="part-picker-other-form" data-testid="${prefix}-other-form">
      <div class="form-row-3">
        <label class="form-field">
          <span>Name</span>
          <input type="text" id="${prefix}-other-name" value="${escapeAttr(values.title || '')}" required />
        </label>
        <label class="form-field">
          <span>Part (£)</span>
          <input type="number" id="${prefix}-other-item-price" min="0" step="0.01" value="${escapeAttr(values.itemPrice ?? 0)}" />
        </label>
        <label class="form-field">
          <span>Labour (£)</span>
          <input type="number" id="${prefix}-other-labour-price" min="0" step="0.01" value="${escapeAttr(values.labourPrice ?? 0)}" />
        </label>
        ${
          includePrivateCost
            ? `<label class="form-field">
                <span>Cost (£, private)</span>
              <input type="number" id="${prefix}-other-cost" min="0" step="0.01" value="${escapeAttr(values.cost ?? 0)}" />
              </label>`
            : ''
        }
      </div>
      ${includePrivateCost ? renderOtherPartMoreDetailsHtml(prefix, values) : ''}
      <div class="card-actions">
        <button type="submit" class="btn btn-primary btn-sm" data-action="${prefix}-add-other-part">
          Add Other
        </button>
        <button type="button" class="btn btn-secondary btn-sm" data-action="${prefix}-cancel-other-part">
          Cancel
        </button>
      </div>
    </form>
  `
}
