import localFirst from '../../localFirst.js'
import {
  filterPartsList,
  renderGroupedPartResultsHtml,
  bindPartPickerNavigation
} from '../../partPicker.js'
import { renderSafeMarkdown } from '../../markdown.js'
import { loadImageFromFile, processImageSource } from '../../imageProcessor.js'
import {
  escapeAttr,
  escapeHtml,
  formatMoney,
  formatPartPriceHtml,
  sanitizePartImageSrc
} from '../viewUtils.js'

export function renderPartsCatalogueHtml({
  partsCatalogue,
  shopOwnerName,
  app,
  editingPartId,
  partsSearchQuery,
  partsCatPath = ''
}) {
  const shopLabel = localFirst.state?.profile?.shopName || shopOwnerName || 'Bike Shop'
  const editingPart = editingPartId
    ? partsCatalogue.find((p) => p.id === editingPartId) || null
    : null
  const q = partsSearchQuery.trim()
  const filteredParts = filterPartsList(partsCatalogue, q)
  const showMargins = localFirst.state?.role === 'shop' && localFirst.isFeatureEnabled('shopMargins')
  let marginTracked = 0
  let totalProfitSum = 0
  let totalRevenueSum = 0
  if (showMargins) {
    filteredParts.forEach((p) => {
      const priv = localFirst.getPrivatePart(p.id)
      const costNum = Number(priv?.cost || 0)
      const revNum = (+p.itemPrice || 0) + (+p.labourPrice || 0)
      if (costNum > 0 && revNum > 0) {
        marginTracked += 1
        totalProfitSum += revNum - costNum
        totalRevenueSum += revNum
      }
    })
  }
  const avgMarginPct =
    totalRevenueSum > 0 ? Math.round((totalProfitSum / totalRevenueSum) * 100) : 0
  return `
    <div class="card edit-card jobs-panel" data-testid="parts-catalogue-panel">
      <div class="card-title job-card-header">
        <div>
          <h2>Parts (${q ? `${filteredParts.length} / ${partsCatalogue.length}` : partsCatalogue.length})</h2>
          <span class="local-badge">Bike Shop Staff Only &bull; ${shopLabel}</span>
        </div>
        <button type="button" id="btn-close-parts-catalogue" class="btn btn-text btn-sm">Close</button>
      </div>
      <div class="card-text">
        <div data-testid="parts-add-form">
        <div class="form-row-3">
          <label class="form-field">
            <span>Part</span>
            <input type="text" id="cat-part-title" placeholder="Name" value="${escapeAttr(editingPart ? editingPart.title : '')}" />
          </label>
          <label class="form-field">
            <span>Category</span>
            <input type="text" id="cat-part-category" placeholder="Category" value="${escapeAttr(editingPart ? editingPart.category || 'Parts' : 'Parts')}" />
          </label>
          <label class="form-field">
            <span>Make</span>
            <input type="text" id="cat-part-make" placeholder="Make" value="${escapeAttr(editingPart ? editingPart.make || '' : '')}" />
          </label>
        </div>
        <div class="form-row-3">
          <label class="form-field">
            <span>Part (£)</span>
            <input type="number" id="cat-part-item-price" value="${editingPart ? editingPart.itemPrice ?? 0 : 20}" min="0" step="0.01" />
          </label>
          <label class="form-field">
            <span>Labour (£)</span>
            <input type="number" id="cat-part-labour-price" value="${editingPart ? editingPart.labourPrice ?? 0 : 15}" min="0" step="0.01" />
          </label>
          <label class="form-field">
            <span>Cost (£, private)</span>
            <input type="number" id="cat-part-cost" value="${editingPart ? editingPart.cost ?? 0 : 10}" min="0" step="0.01" />
          </label>
        </div>
        <div class="form-row-3" style="margin-top: 6px;">
          <label class="form-field">
            <span>Weight (order)</span>
            <input
              type="number"
              id="cat-part-weight"
              data-testid="cat-part-weight"
              placeholder="e.g. 10 (lower first)"
              step="any"
              value="${editingPart && editingPart.weight !== undefined && editingPart.weight !== '' ? escapeAttr(editingPart.weight) : ''}"
            />
          </label>
        </div>
        <div class="form-row-3" data-testid="private-part-fields" style="margin-top: 6px;">
          <label class="form-field">
            <span>Last Ordered (private)</span>
            <input
              type="text"
              id="cat-part-last-order"
              data-testid="cat-part-last-order"
              placeholder="e.g. 2026-11-20"
              value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.lastOrder || editingPart.lastOrder || '' : '')}"
            />
          </label>
          <label class="form-field">
            <span>Ordered By (private)</span>
            <input
              type="text"
              id="cat-part-ordered-by"
              data-testid="cat-part-ordered-by"
              placeholder="e.g. Alex"
              value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.orderedBy || editingPart.orderedBy || '' : '')}"
            />
          </label>
          <label class="form-field">
            <span>Internal Notes (private)</span>
            <input
              type="text"
              id="cat-part-internal-notes"
              data-testid="cat-part-internal-notes"
              placeholder="Supplier shelf / margin notes"
              value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.internalNotes || editingPart.internalNotes || '' : '')}"
            />
          </label>
        </div>
        <div class="form-field part-upload-box">
          <span>Part picture (optional; resized to max 200&times;200)</span>
          <div class="flex-row-wrap" style="gap:10px; margin-top:4px; display:flex;">
            <img
              id="cat-part-image-preview"
              data-testid="cat-part-image-preview"
              alt="Part preview"
              class="thumb-64"
              src="${escapeAttr(sanitizePartImageSrc(editingPart?.image))}"
              style="display:${sanitizePartImageSrc(editingPart?.image) ? 'block' : 'none'};"
            />
            <div style="flex:1; min-width:200px; display:flex; flex-direction:column; gap:6px;">
              <div class="flex-row-wrap">
                <input type="file" id="cat-part-image-file" data-testid="cat-part-image-file" accept="image/*" />
                <button
                  type="button"
                  id="btn-clear-cat-part-image"
                  data-testid="btn-clear-cat-part-image"
                  class="btn btn-text btn-sm"
                  style="display:${sanitizePartImageSrc(editingPart?.image) ? 'inline-flex' : 'none'};"
                >
                  &times; Remove Picture
                </button>
              </div>
              <input
                type="text"
                id="cat-part-image"
                data-testid="cat-part-image"
                placeholder="Or paste Base64 data:image/... string or image URL"
                value="${escapeAttr(editingPart?.image || '')}"
              />
              <div id="cat-part-image-info" data-testid="cat-part-image-info" class="panel-hint" style="margin:0;"></div>
            </div>
          </div>
        </div>
        <label class="inline-check-label" style="margin-bottom: 10px;">
          <input
            type="checkbox"
            id="cat-part-customer-selectable"
            data-testid="cat-part-customer-selectable"
            ${editingPart?.customerSelectable ? 'checked' : ''}
          />
          <span>Show on Customer Menu</span>
        </label>
        <div
          id="cat-part-markdown-editor-wrap"
          data-testid="cat-part-markdown-editor-wrap"
          class="markdown-editor-wrap"
          style="display: ${editingPart?.customerSelectable ? 'block' : 'none'};"
        >
          <label class="form-field" style="margin-bottom: 8px;">
            <span>Customer Menu Description (Markdown)</span>
            <textarea
              id="cat-part-job-description"
              data-testid="cat-part-job-description"
              rows="7"
              style="width: 100%; min-height: 150px; font-family: monospace; resize: vertical;"
              placeholder="Describe the service or part. Markdown supported."
            >${escapeAttr(editingPart?.jobDescription || editingPart?.content || '')}</textarea>
          </label>
          <div style="margin-top: 8px;">
            <div style="font-size: 0.8rem; font-weight: 600; opacity: 0.75; margin-bottom: 4px;">
              Customer Preview
            </div>
            <div
              id="cat-part-markdown-preview"
              data-testid="cat-part-markdown-preview"
              class="markdown-preview-box"
            >${
              editingPart?.jobDescription || editingPart?.content
                ? renderSafeMarkdown(editingPart.jobDescription || editingPart.content)
                : '<span class="panel-hint" style="margin:0;">Preview will appear here as you type Markdown above.</span>'
            }</div>
          </div>
        </div>
        <div class="card-actions" style="padding-top: 0; margin-bottom: 14px;">
          <button type="button" id="btn-save-catalogue-part" class="btn btn-primary btn-sm" data-testid="btn-save-catalogue-part">
            ${editingPart ? 'Save Part' : '+ Add Part'}
          </button>
          ${
            editingPart
              ? `<button type="button" id="btn-save-as-new-part" class="btn btn-secondary btn-sm" data-testid="btn-save-as-new-part">Save as New</button>`
              : ''
          }
          ${
            editingPart
              ? `<button type="button" id="btn-cancel-edit-part" class="btn btn-secondary btn-sm" data-testid="btn-cancel-edit-part">Cancel Edit</button>`
              : ''
          }
        </div>
        </div>
        <div class="card-actions" style="padding-top: 0; margin-bottom: 14px;">
          <input type="file" id="parts-csv-file" accept=".csv,text/csv" style="display:none" data-testid="parts-csv-file" />
          <button type="button" id="btn-import-parts-csv" class="btn btn-secondary btn-sm" data-testid="btn-import-parts-csv">
            Import CSV
          </button>
          <button type="button" id="btn-download-parts-csv-template" class="btn btn-secondary btn-sm" data-testid="btn-download-parts-csv-template">
            CSV Template
          </button>
          ${
            partsCatalogue.length === 0
              ? `<button type="button" id="btn-seed-shop-parts" class="btn btn-secondary btn-sm">
                  Load Starter Parts
                </button>`
              : ''
          }
        </div>
        <div
          id="parts-csv-import-prompt"
          data-testid="parts-csv-import-prompt"
          class="status-banner status-banner-info"
          style="display:none; flex-direction:column; align-items:flex-start; gap:8px; margin-bottom:12px;"
        ></div>

        <div class="parts-filters" data-testid="shop-parts-filter-bar">
          <input
            type="search"
            id="parts-search-input"
            class="parts-search-input"
            data-testid="parts-search-input"
            placeholder="Search parts by name, make, category, or part no..."
            value="${escapeAttr(partsSearchQuery)}"
          />
        </div>
        ${
          showMargins
            ? `<div class="status-banner status-banner-info" data-testid="shop-margins-summary" style="margin-bottom: 10px;">
                <span>&#128200; <strong>Wholesale Margins (${marginTracked} costed items):</strong> Avg Margin ${avgMarginPct}% · Est. Unit Profit Sum ${formatMoney(totalProfitSum, app)}</span>
              </div>`
            : ''
        }

        <div class="part-picker-results" data-testid="parts-catalogue-table" style="max-height: 440px;">
          ${
            filteredParts.length === 0
              ? `<div class="panel-hint" style="margin:0;">${
                  q ? `No parts match "${escapeAttr(partsSearchQuery)}".` : 'No parts yet.'
                }</div>`
              : renderGroupedPartResultsHtml(
                  filteredParts,
                  (p) => {
                    const weightLabel =
                      p.weight !== undefined && p.weight !== '' ? `Weight ${p.weight}` : ''
                    const total = (+p.itemPrice || 0) + (+p.labourPrice || 0)
                    const priv = localFirst.getPrivatePart(p.id)
                    const privCostNum = Number(priv?.cost || 0)
                    const marginText =
                      showMargins && privCostNum > 0 && total > 0
                        ? `Profit ${formatMoney(total - privCostNum, app)} (${Math.round(((total - privCostNum) / total) * 100)}%)`
                        : ''
                    const privBits = priv
                      ? [
                          priv.cost ? `Cost ${formatMoney(priv.cost, app)}` : '',
                          marginText,
                          priv.lastOrder ? `Last ordered: ${priv.lastOrder}` : '',
                          priv.orderedBy ? `By: ${priv.orderedBy}` : '',
                          priv.internalNotes ? priv.internalNotes : ''
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : ''
                    const safePartImg = sanitizePartImageSrc(p.image)
                    const priceHtml = formatPartPriceHtml(p, app, { includeTotal: true })
                    return `
                    <div class="part-picker-row part-picker-row-catalogue" data-catalogue-part-id="${escapeAttr(p.id)}">
                      <div class="part-picker-item-body">
                        ${
                          safePartImg
                            ? `<img
                                src="${escapeAttr(safePartImg)}"
                                alt="${escapeAttr(p.title || 'Part photo')}"
                                data-testid="catalogue-part-thumb-${escapeAttr(p.id)}"
                                class="part-picker-thumb"
                                loading="lazy"
                                decoding="async"
                                onerror="this.style.display='none'"
                              />`
                            : ''
                        }
                        <div class="part-picker-info">
                          <div class="part-picker-catalogue-head">
                            <div class="part-picker-title"><strong>${escapeAttr(p.title)}</strong></div>
                            <div class="part-picker-catalogue-actions">
                              <button
                                type="button"
                                class="btn btn-text btn-sm part-picker-icon-btn"
                                data-edit-catalogue-part="${escapeAttr(p.id)}"
                                data-testid="btn-edit-part-${escapeAttr(p.id)}"
                                aria-label="Edit ${escapeAttr(p.title)}"
                                title="Edit part"
                              >
                                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">
                                  <path d="M12 20h9"></path>
                                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path>
                                </svg>
                              </button>
                              <button
                                type="button"
                                class="btn btn-text btn-sm part-picker-icon-btn"
                                data-delete-catalogue-part="${escapeAttr(p.id)}"
                                aria-label="Delete ${escapeAttr(p.title)}"
                                title="Delete part"
                              >&times;</button>
                            </div>
                          </div>
                          ${weightLabel ? `<span class="part-picker-meta">${escapeAttr(weightLabel)}</span>` : ''}
                          ${
                            privBits
                              ? `<span class="part-picker-meta" data-testid="catalogue-private-part-${escapeAttr(p.id)}">Private: ${escapeAttr(privBits)}</span>`
                              : ''
                          }
                        </div>
                      </div>
                      <div class="part-picker-catalogue-footer">
                        ${priceHtml ? `<span class="part-picker-price">${priceHtml}</span>` : '<span></span>'}
                        <label class="part-picker-menu-toggle" title="Show on Customer Menu">
                          <input
                            type="checkbox"
                            data-toggle-customer-part="${escapeAttr(p.id)}"
                            data-testid="toggle-customer-part-${escapeAttr(p.id)}"
                            ${p.customerSelectable ? 'checked' : ''}
                          />
                          <span>${p.customerSelectable ? 'Menu' : 'Shop'}</span>
                        </label>
                      </div>
                    </div>
                  `
                  },
                  { catPath: partsCatPath }
                )
          }
        </div>
      </div>
    </div>
  `
}

export function bindPartsCatalogueEvents(
  wrapper,
  {
    getEditingPartId,
    setEditingPartId,
    setPartsSearchQuery,
    setPartsCatPath,
    onClose,
    setBanner,
    render
  }
) {
  const partsTableEl = wrapper.querySelector('[data-testid="parts-catalogue-table"]')
  if (partsTableEl) {
    bindPartPickerNavigation(partsTableEl, (nextPath) => {
      if (typeof setPartsCatPath === 'function') setPartsCatPath(nextPath)
      render()
    })
  }
  const closePartsBtn = wrapper.querySelector('#btn-close-parts-catalogue')
  if (closePartsBtn) {
    closePartsBtn.addEventListener('click', () => {
      onClose()
    })
  }

  const saveCatPartBtn = wrapper.querySelector('#btn-save-catalogue-part')
  if (saveCatPartBtn) {
    saveCatPartBtn.addEventListener('click', () => {
      const title = wrapper.querySelector('#cat-part-title')?.value.trim() || ''
      const category = wrapper.querySelector('#cat-part-category')?.value.trim() || 'Parts'
      const make = wrapper.querySelector('#cat-part-make')?.value.trim() || ''
      const itemPrice = parseFloat(wrapper.querySelector('#cat-part-item-price')?.value || '0')
      const labourPrice = parseFloat(
        wrapper.querySelector('#cat-part-labour-price')?.value || '0'
      )
      const cost = parseFloat(wrapper.querySelector('#cat-part-cost')?.value || '0') || 0
      const rawWeight = wrapper.querySelector('#cat-part-weight')?.value?.trim() ?? ''
      const weightVal =
        rawWeight !== '' && Number.isFinite(Number(rawWeight)) ? Number(rawWeight) : ''
      const lastOrder = wrapper.querySelector('#cat-part-last-order')?.value.trim() || ''
      const orderedBy = wrapper.querySelector('#cat-part-ordered-by')?.value.trim() || ''
      const internalNotes = wrapper.querySelector('#cat-part-internal-notes')?.value.trim() || ''
      const customerSelectable = Boolean(
        wrapper.querySelector('#cat-part-customer-selectable')?.checked
      )
      const jobDescription =
        wrapper.querySelector('#cat-part-job-description')?.value.trim() || ''
      const image = sanitizePartImageSrc(wrapper.querySelector('#cat-part-image')?.value || '')
      if (!title) return
      const editingPartId = getEditingPartId()
      const existingPart = editingPartId ? localFirst.getPart(editingPartId) : null
      const payload = existingPart
        ? {
            ...existingPart,
            id: editingPartId,
            title,
            displayName: title,
            category,
            make,
            itemPrice,
            labourPrice,
            cost,
            weight: weightVal,
            lastOrder,
            orderedBy,
            internalNotes,
            jobDescription,
            image,
            customerSelectable
          }
        : {
            title,
            category,
            make,
            itemPrice,
            labourPrice,
            cost,
            weight: weightVal,
            lastOrder,
            orderedBy,
            internalNotes,
            jobDescription,
            image,
            customerSelectable
          }
      const wasEditing = Boolean(editingPartId)
      setEditingPartId(null)
      localFirst.savePart(payload).then(() => {
        setBanner(
          wasEditing ? `Updated part "${title}"!` : `Added "${title}" to Shop Parts!`,
          'success'
        )
      })
    })
  }

  const saveAsNewPartBtn = wrapper.querySelector('#btn-save-as-new-part')
  if (saveAsNewPartBtn) {
    saveAsNewPartBtn.addEventListener('click', () => {
      const title = wrapper.querySelector('#cat-part-title')?.value.trim() || ''
      const category = wrapper.querySelector('#cat-part-category')?.value.trim() || 'Parts'
      const make = wrapper.querySelector('#cat-part-make')?.value.trim() || ''
      const itemPrice = parseFloat(wrapper.querySelector('#cat-part-item-price')?.value || '0')
      const labourPrice = parseFloat(
        wrapper.querySelector('#cat-part-labour-price')?.value || '0'
      )
      const cost = parseFloat(wrapper.querySelector('#cat-part-cost')?.value || '0') || 0
      const rawWeight = wrapper.querySelector('#cat-part-weight')?.value?.trim() ?? ''
      const weightVal =
        rawWeight !== '' && Number.isFinite(Number(rawWeight)) ? Number(rawWeight) : ''
      const lastOrder = wrapper.querySelector('#cat-part-last-order')?.value.trim() || ''
      const orderedBy = wrapper.querySelector('#cat-part-ordered-by')?.value.trim() || ''
      const internalNotes = wrapper.querySelector('#cat-part-internal-notes')?.value.trim() || ''
      const customerSelectable = Boolean(
        wrapper.querySelector('#cat-part-customer-selectable')?.checked
      )
      const jobDescription =
        wrapper.querySelector('#cat-part-job-description')?.value.trim() || ''
      const image = sanitizePartImageSrc(wrapper.querySelector('#cat-part-image')?.value || '')
      if (!title) return
      setEditingPartId(null)
      localFirst.savePart({
        title,
        category,
        make,
        itemPrice,
        labourPrice,
        cost,
        weight: weightVal,
        lastOrder,
        orderedBy,
        internalNotes,
        jobDescription,
        image,
        customerSelectable
      }).then(() => {
        setBanner(`Added "${title}" as new part!`, 'success')
      })
    })
  }

  const catPartImgFile = wrapper.querySelector('#cat-part-image-file')
  const catPartImgInput = wrapper.querySelector('#cat-part-image')
  const catPartImgPreview = wrapper.querySelector('#cat-part-image-preview')
  const catPartImgInfo = wrapper.querySelector('#cat-part-image-info')
  const clearCatPartImgBtn = wrapper.querySelector('#btn-clear-cat-part-image')

  const syncCatPartImgPreview = (rawSrc, infoText = '') => {
    const safe = sanitizePartImageSrc(rawSrc)
    if (catPartImgPreview) {
      catPartImgPreview.src = safe
      catPartImgPreview.style.display = safe ? 'block' : 'none'
    }
    if (clearCatPartImgBtn) {
      clearCatPartImgBtn.style.display = safe ? 'inline-flex' : 'none'
    }
    if (catPartImgInfo && infoText !== null) {
      catPartImgInfo.textContent = infoText
    }
  }

  if (catPartImgFile) {
    catPartImgFile.addEventListener('change', () => {
      const f = catPartImgFile.files?.[0]
      if (!f) return
      if (catPartImgInfo) catPartImgInfo.textContent = 'Resizing to max 200×200...'
      loadImageFromFile(f)
        .then((img) =>
          processImageSource(img, {
            maxWidth: 200,
            maxHeight: 200,
            mediumWidth: 200,
            mimeType: 'image/jpeg',
            quality: 0.78
          })
        )
        .then((res) => {
          if (catPartImgInput) catPartImgInput.value = res.dataUrl
          const approxKb = (res.dataUrl.length / 1024).toFixed(1)
          syncCatPartImgPreview(
            res.dataUrl,
            `Resized to ${res.width}×${res.height}px (${approxKb} KB Base64 data URL — ready for Firestore)`
          )
        })
        .catch((err) => {
          if (catPartImgInfo) {
            catPartImgInfo.textContent = err?.message || 'Could not decode image'
          }
        })
    })
  }

  if (catPartImgInput) {
    catPartImgInput.addEventListener('input', () => {
      const val = catPartImgInput.value.trim()
      const safe = sanitizePartImageSrc(val)
      syncCatPartImgPreview(
        safe,
        val && !safe ? 'Please enter a valid data:image/... or https:// URL.' : ''
      )
    })
  }

  if (clearCatPartImgBtn) {
    clearCatPartImgBtn.addEventListener('click', () => {
      if (catPartImgInput) catPartImgInput.value = ''
      if (catPartImgFile) catPartImgFile.value = ''
      syncCatPartImgPreview('', '')
    })
  }

  const catCustMenuCb = wrapper.querySelector('#cat-part-customer-selectable')
  const catMdWrap = wrapper.querySelector('#cat-part-markdown-editor-wrap')
  const catMdTextarea = wrapper.querySelector('#cat-part-job-description')
  const catMdPreview = wrapper.querySelector('#cat-part-markdown-preview')
  if (catCustMenuCb && catMdWrap) {
    catCustMenuCb.addEventListener('change', () => {
      catMdWrap.style.display = catCustMenuCb.checked ? 'block' : 'none'
    })
  }
  if (catMdTextarea && catMdPreview) {
    catMdTextarea.addEventListener('input', () => {
      const mdVal = catMdTextarea.value.trim()
      catMdPreview.innerHTML = mdVal
        ? renderSafeMarkdown(mdVal)
        : '<span class="panel-hint" style="margin:0;">Preview will appear here as you type Markdown above.</span>'
    })
  }

  const partsSearchInput = wrapper.querySelector('#parts-search-input')
  if (partsSearchInput) {
    partsSearchInput.addEventListener('input', (e) => {
      const q = e.target.value
      setPartsSearchQuery(q)
      render()
      const refocused = wrapper.querySelector('#parts-search-input')
      if (refocused) {
        refocused.focus()
        refocused.setSelectionRange(q.length, q.length)
      }
    })
  }

  wrapper.querySelectorAll('[data-toggle-customer-part]').forEach((cb) => {
    cb.addEventListener('change', () => {
      const partId = cb.getAttribute('data-toggle-customer-part') || ''
      if (!partId) return
      localFirst.togglePartCustomerSelectable(partId).then(() => {
        render()
      })
    })
  })

  const cancelEditPartBtn = wrapper.querySelector('#btn-cancel-edit-part')
  if (cancelEditPartBtn) {
    cancelEditPartBtn.addEventListener('click', () => {
      setEditingPartId(null)
      render()
    })
  }

  wrapper.querySelectorAll('[data-edit-catalogue-part]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const partId = btn.getAttribute('data-edit-catalogue-part')
      setEditingPartId(getEditingPartId() === partId ? null : partId)
      render()
    })
  })

  const seedShopPartsBtn = wrapper.querySelector('#btn-seed-shop-parts')
  if (seedShopPartsBtn) {
    seedShopPartsBtn.addEventListener('click', () => {
      localFirst.seedDefaultPartsForShop()
      render()
    })
  }

  const downloadCsvTemplateBtn = wrapper.querySelector('#btn-download-parts-csv-template')
  if (downloadCsvTemplateBtn) {
    downloadCsvTemplateBtn.addEventListener('click', () => {
      const csv = localFirst.getPartsCsvTemplate()
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = 'parts-template.csv'
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 1000)
    })
  }

  const importCsvBtn = wrapper.querySelector('#btn-import-parts-csv')
  const importCsvInput = wrapper.querySelector('#parts-csv-file')
  const importPromptEl = wrapper.querySelector('#parts-csv-import-prompt')

  const runCsvImport = (csvText, { replaceExisting = false } = {}) => {
    if (importPromptEl) {
      importPromptEl.style.display = 'none'
      importPromptEl.innerHTML = ''
    }
    const res = localFirst.importPartsFromCsv(csvText, { replaceExisting })
    const total = res.importedCount + res.updatedCount
    if (total > 0) {
      const extras = []
      if (res.deletedCount > 0) {
        extras.push(`deleted ${res.deletedCount} current`)
      }
      if (res.convertedHtmlCount > 0) {
        extras.push(`${res.convertedHtmlCount} HTML→Markdown`)
      }
      if (res.customerMenuCount > 0) {
        extras.push(`${res.customerMenuCount} on Customer Menu`)
      }
      if (res.duplicateRowsCount > 0) {
        extras.push(`${res.duplicateRowsCount} duplicate rows skipped`)
      }
      if (res.disambiguatedIdCount > 0) {
        extras.push(`${res.disambiguatedIdCount} duplicate IDs renamed`)
      }
      if (res.nanPriceCount > 0) {
        extras.push(`${res.nanPriceCount} NaN/invalid prices set to £0`)
      }
      extras.push(`${res.skippedCount} skipped`)
      setBanner(
        `Imported ${res.importedCount} new and updated ${res.updatedCount} parts (${extras.join(', ')}).`,
        'success'
      )
    } else {
      setBanner('No valid parts found in CSV.', 'error')
    }
  }

  if (importCsvBtn && importCsvInput) {
    importCsvBtn.addEventListener('click', () => {
      importCsvInput.click()
    })
    importCsvInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0]
      try {
        importCsvInput.value = ''
      } catch {
        // JSDOM file inputs may not allow setting value
      }
      if (!file) return
      const csvText =
        typeof file.text === 'function'
          ? await file.text()
          : await new Promise((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(String(reader.result || ''))
              reader.onerror = () => reject(reader.error)
              reader.readAsText(file)
            })
      const preview =
        typeof localFirst.previewPartsCsv === 'function'
          ? localFirst.previewPartsCsv(csvText)
          : { readyCount: 1, skippedCount: 0, duplicateRowsCount: 0, nanPriceCount: 0 }
      if (preview.readyCount === 0) {
        setBanner('No valid parts found in CSV.', 'error')
        return
      }
      const existingCount = localFirst.getPartsCatalogue().length
      if (existingCount > 0 && importPromptEl) {
        const notes = [`${preview.readyCount} part(s) ready`]
        if (preview.duplicateRowsCount > 0) notes.push(`${preview.duplicateRowsCount} duplicate rows skipped`)
        if (preview.nanPriceCount > 0) notes.push(`${preview.nanPriceCount} NaN/invalid prices → £0`)
        if (preview.skippedCount > 0) notes.push(`${preview.skippedCount} empty/metadata rows skipped`)
        importPromptEl.style.display = 'flex'
        importPromptEl.innerHTML = `
          <div>
            <strong>You currently have ${existingCount} part${existingCount === 1 ? '' : 's'}.</strong>
            Do you want to delete your current parts before importing
            ${file.name ? `<code>${escapeHtml(file.name)}</code>` : 'this CSV'}?
          </div>
          <div class="panel-hint" style="margin:0;">${escapeHtml(notes.join(' · '))}</div>
          <div style="display:flex; gap:8px; flex-wrap:wrap;">
            <button type="button" class="btn btn-danger btn-sm" data-testid="btn-csv-replace-import">
              Delete Current Parts &amp; Import
            </button>
            <button type="button" class="btn btn-primary btn-sm" data-testid="btn-csv-merge-import">
              Keep Current Parts &amp; Import
            </button>
            <button type="button" class="btn btn-secondary btn-sm" data-testid="btn-csv-cancel-import">
              Cancel
            </button>
          </div>
        `
        importPromptEl
          .querySelector('[data-testid="btn-csv-replace-import"]')
          ?.addEventListener('click', () => runCsvImport(csvText, { replaceExisting: true }))
        importPromptEl
          .querySelector('[data-testid="btn-csv-merge-import"]')
          ?.addEventListener('click', () => runCsvImport(csvText, { replaceExisting: false }))
        importPromptEl
          .querySelector('[data-testid="btn-csv-cancel-import"]')
          ?.addEventListener('click', () => {
            importPromptEl.style.display = 'none'
            importPromptEl.innerHTML = ''
          })
        return
      }
      runCsvImport(csvText, { replaceExisting: false })
    })
  }

  wrapper.querySelectorAll('[data-delete-catalogue-part]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const partId = btn.getAttribute('data-delete-catalogue-part')
      if (getEditingPartId() === partId) setEditingPartId(null)
      localFirst.deletePart(partId)
      render()
    })
  })
}
