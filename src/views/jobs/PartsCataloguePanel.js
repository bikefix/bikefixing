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
  formatPartPriceHtml,
  getActiveCurrencySymbol,
  sanitizePartImageSrc
} from '../viewUtils.js'
import { t } from '../../i18n/index.js'

const PARTS_SEARCH_DEBOUNCE_MS = 100
const PARTS_MD_PREVIEW_DEBOUNCE_MS = 100

function renderPartsCatalogueTableInnerHtml({
  filteredParts,
  q,
  partsSearchQuery,
  partsCatPath = '',
  app
}) {
  return filteredParts.length === 0
    ? `<div class="panel-hint" style="margin:0;">${escapeHtml(
        q ? t('parts.no_match', { query: partsSearchQuery }) : t('parts.empty_list')
      )}</div>`
    : renderGroupedPartResultsHtml(
        filteredParts,
        (p) => {
          const weightLabel =
            p.weight !== undefined && p.weight !== '' ? `Weight ${p.weight}` : ''
          const priv = localFirst.getPrivatePart(p.id)
          const privBits = priv
            ? [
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
                        <label class="part-picker-menu-toggle" title="${escapeAttr(t('parts.show_on_menu'))}">
                          <input
                            type="checkbox"
                            data-toggle-customer-part="${escapeAttr(p.id)}"
                            data-testid="toggle-customer-part-${escapeAttr(p.id)}"
                            ${p.customerSelectable ? 'checked' : ''}
                          />
                          <span>${escapeHtml(p.customerSelectable ? t('parts.menu_badge') : t('parts.shop_badge'))}</span>
                        </label>
                      </div>
                    </div>
                  `
        },
        { catPath: partsCatPath }
      )
}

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
  return `
    <div class="card edit-card jobs-panel" data-testid="parts-catalogue-panel">
      <div class="card-title job-card-header">
        <div>
          <h2>${escapeHtml(t('nav.parts'))} (<span data-testid="parts-catalogue-count">${q ? `${filteredParts.length} / ${partsCatalogue.length}` : partsCatalogue.length}</span>)</h2>
          <span class="local-badge">${escapeHtml(t('parts.staff_only'))} &bull; ${escapeHtml(shopLabel)}</span>
        </div>
        <button type="button" id="btn-close-parts-catalogue" class="btn btn-text btn-sm">${escapeHtml(t('common.close'))}</button>
      </div>
      <div class="card-text">
        <div data-testid="parts-add-form">
        <div class="form-row-3">
          <label class="form-field">
            <span>${escapeHtml(t('parts.part_label'))}</span>
            <input type="text" id="cat-part-title" placeholder="${escapeAttr(t('jobs.create.name_placeholder'))}" value="${escapeAttr(editingPart ? editingPart.title : '')}" />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('parts.category_label'))}</span>
            <input type="text" id="cat-part-category" placeholder="${escapeAttr(t('parts.category_label'))}" value="${escapeAttr(editingPart ? editingPart.category || 'Parts' : 'Parts')}" />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('parts.make_label'))}</span>
            <input type="text" id="cat-part-make" placeholder="${escapeAttr(t('parts.make_label'))}" value="${escapeAttr(editingPart ? editingPart.make || '' : '')}" />
          </label>
        </div>
        <div class="form-row-3">
          <label class="form-field">
            <span>${escapeHtml(t('parts.part_price_label', { currency: getActiveCurrencySymbol() }))}</span>
            <input type="number" id="cat-part-item-price" value="${editingPart ? editingPart.itemPrice ?? 0 : 20}" min="0" step="0.01" />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('parts.labour_price_label', { currency: getActiveCurrencySymbol() }))}</span>
            <input type="number" id="cat-part-labour-price" value="${editingPart ? editingPart.labourPrice ?? 0 : 15}" min="0" step="0.01" />
          </label>
        </div>
        <div class="form-row-3" style="margin-top: 6px;">
          <label class="form-field">
            <span>${escapeHtml(t('parts.weight_order_label'))}</span>
            <input
              type="number"
              id="cat-part-weight"
              data-testid="cat-part-weight"
              placeholder="${escapeAttr(t('parts.weight_placeholder'))}"
              step="any"
              value="${editingPart && editingPart.weight !== undefined && editingPart.weight !== '' ? escapeAttr(editingPart.weight) : ''}"
            />
          </label>
        </div>
        <div class="form-row-3" data-testid="private-part-fields" style="margin-top: 6px;">
          <label class="form-field">
            <span>${escapeHtml(t('parts.last_ordered_private'))}</span>
            <input
              type="text"
              id="cat-part-last-order"
              data-testid="cat-part-last-order"
              placeholder="e.g. 2026-11-20"
              value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.lastOrder || editingPart.lastOrder || '' : '')}"
            />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('parts.ordered_by_private'))}</span>
            <input
              type="text"
              id="cat-part-ordered-by"
              data-testid="cat-part-ordered-by"
              placeholder="e.g. Alex"
              value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.orderedBy || editingPart.orderedBy || '' : '')}"
            />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('parts.internal_notes_private'))}</span>
            <input
              type="text"
              id="cat-part-internal-notes"
              data-testid="cat-part-internal-notes"
              placeholder="${escapeAttr(t('parts.internal_notes_placeholder'))}"
              value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.internalNotes || editingPart.internalNotes || '' : '')}"
            />
          </label>
        </div>
        <div class="form-field part-upload-box">
          <span>${escapeHtml(t('parts.picture_label'))}</span>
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
                  &times; ${escapeHtml(t('parts.remove_picture'))}
                </button>
              </div>
              <input
                type="text"
                id="cat-part-image"
                data-testid="cat-part-image"
                placeholder="${escapeAttr(t('parts.image_paste_placeholder'))}"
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
          <span>${escapeHtml(t('parts.show_on_menu'))}</span>
        </label>
        <div
          id="cat-part-markdown-editor-wrap"
          data-testid="cat-part-markdown-editor-wrap"
          class="markdown-editor-wrap"
          style="display: ${editingPart?.customerSelectable ? 'block' : 'none'};"
        >
          <label class="form-field" style="margin-bottom: 8px;">
            <span>${escapeHtml(t('parts.menu_desc_label'))}</span>
            <textarea
              id="cat-part-job-description"
              data-testid="cat-part-job-description"
              rows="7"
              style="width: 100%; min-height: 150px; font-family: monospace; resize: vertical;"
              placeholder="${escapeAttr(t('parts.menu_desc_placeholder'))}"
            >${escapeAttr(editingPart?.jobDescription || editingPart?.content || '')}</textarea>
          </label>
          <div style="margin-top: 8px;">
            <div style="font-size: 0.8rem; font-weight: 600; opacity: 0.75; margin-bottom: 4px;">
              ${escapeHtml(t('parts.customer_preview'))}
            </div>
            <div
              id="cat-part-markdown-preview"
              data-testid="cat-part-markdown-preview"
              class="markdown-preview-box"
            >${
              editingPart?.jobDescription || editingPart?.content
                ? renderSafeMarkdown(editingPart.jobDescription || editingPart.content)
                : `<span class="panel-hint" style="margin:0;">${escapeHtml(t('parts.preview_placeholder'))}</span>`
            }</div>
          </div>
        </div>
        <div class="card-actions" style="padding-top: 0; margin-bottom: 14px;">
          <button type="button" id="btn-save-catalogue-part" class="btn btn-primary btn-sm" data-testid="btn-save-catalogue-part">
            ${escapeHtml(editingPart ? t('parts.save_part') : t('parts.add_part'))}
          </button>
          ${
            editingPart
              ? `<button type="button" id="btn-save-as-new-part" class="btn btn-secondary btn-sm" data-testid="btn-save-as-new-part">${escapeHtml(t('parts.save_as_new'))}</button>`
              : ''
          }
          ${
            editingPart
              ? `<button type="button" id="btn-cancel-edit-part" class="btn btn-secondary btn-sm" data-testid="btn-cancel-edit-part">${escapeHtml(t('pages.cancel_edit_btn'))}</button>`
              : ''
          }
        </div>
        </div>
        <div class="card-actions" style="padding-top: 0; margin-bottom: 14px;">
          <input type="file" id="parts-csv-file" accept=".csv,text/csv" style="display:none" data-testid="parts-csv-file" />
          <button type="button" id="btn-import-parts-csv" class="btn btn-secondary btn-sm" data-testid="btn-import-parts-csv">
            ${escapeHtml(t('customers.import_csv'))}
          </button>
          <button type="button" id="btn-export-parts-csv" class="btn btn-secondary btn-sm" data-testid="btn-export-parts-csv">
            ${escapeHtml(partsCatalogue.length > 0 ? t('parts.export_parts') : t('parts.download_template'))}
          </button>
          ${
            partsCatalogue.length === 0
              ? `<button type="button" id="btn-seed-shop-parts" class="btn btn-secondary btn-sm">
                  ${escapeHtml(t('parts.load_starter_parts'))}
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
            placeholder="${escapeAttr(t('parts.search_placeholder'))}"
            value="${escapeAttr(partsSearchQuery)}"
          />
        </div>
        <div class="part-picker-results" data-testid="parts-catalogue-table" style="max-height: 440px;">
          ${renderPartsCatalogueTableInnerHtml({
            filteredParts,
            q,
            partsSearchQuery,
            partsCatPath,
            app
          })}
        </div>
      </div>
    </div>
  `
}

export function bindPartsCatalogueEvents(
  wrapper,
  {
    app = null,
    getEditingPartId,
    setEditingPartId,
    getPartsSearchQuery = null,
    setPartsSearchQuery,
    getPartsCatPath = null,
    setPartsCatPath,
    onClose,
    setBanner,
    render
  }
) {
  if (typeof wrapper._partsCatalogueCleanup === 'function') {
    wrapper._partsCatalogueCleanup()
  }
  let searchDebounceTimer = null
  let mdPreviewDebounceTimer = null
  let fallbackSearchQuery = ''
  let fallbackCatPath = ''
  wrapper._partsCatalogueCleanup = () => {
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer)
      searchDebounceTimer = null
    }
    if (mdPreviewDebounceTimer !== null) {
      clearTimeout(mdPreviewDebounceTimer)
      mdPreviewDebounceTimer = null
    }
  }
  const readSearchQuery = () =>
    typeof getPartsSearchQuery === 'function' ? String(getPartsSearchQuery() ?? '') : fallbackSearchQuery
  const readCatPath = () =>
    typeof getPartsCatPath === 'function' ? String(getPartsCatPath() ?? '') : fallbackCatPath

  const partsTableEl = wrapper.querySelector('[data-testid="parts-catalogue-table"]')
  const updatePartsTableInPlace = () => {
    if (!partsTableEl) return
    const partsCatalogue = localFirst.getPartsCatalogue()
    const partsSearchQuery = readSearchQuery()
    const q = partsSearchQuery.trim()
    const filteredParts = filterPartsList(partsCatalogue, q)
    const countEl = wrapper.querySelector('[data-testid="parts-catalogue-count"]')
    if (countEl) {
      countEl.textContent = q
        ? `${filteredParts.length} / ${partsCatalogue.length}`
        : String(partsCatalogue.length)
    }
    partsTableEl.innerHTML = renderPartsCatalogueTableInnerHtml({
      filteredParts,
      q,
      partsSearchQuery,
      partsCatPath: readCatPath(),
      app
    })
  }
  if (partsTableEl) {
    bindPartPickerNavigation(partsTableEl, (nextPath) => {
      fallbackCatPath = nextPath || ''
      if (typeof setPartsCatPath === 'function') setPartsCatPath(nextPath)
      updatePartsTableInPlace()
    })
    if (partsTableEl._partsTableChangeHandler) {
      partsTableEl.removeEventListener('change', partsTableEl._partsTableChangeHandler)
    }
    partsTableEl._partsTableChangeHandler = (e) => {
      const cb = e.target?.closest?.('[data-toggle-customer-part]')
      if (!cb || !partsTableEl.contains(cb)) return
      const partId = cb.getAttribute('data-toggle-customer-part') || ''
      if (!partId) return
      localFirst.togglePartCustomerSelectable(partId).then(() => {
        render()
      })
    }
    partsTableEl.addEventListener('change', partsTableEl._partsTableChangeHandler)

    if (partsTableEl._partsTableClickHandler) {
      partsTableEl.removeEventListener('click', partsTableEl._partsTableClickHandler)
    }
    partsTableEl._partsTableClickHandler = (e) => {
      const editBtn = e.target?.closest?.('[data-edit-catalogue-part]')
      if (editBtn && partsTableEl.contains(editBtn)) {
        const partId = editBtn.getAttribute('data-edit-catalogue-part')
        setEditingPartId(getEditingPartId() === partId ? null : partId)
        render()
        return
      }
      const delBtn = e.target?.closest?.('[data-delete-catalogue-part]')
      if (delBtn && partsTableEl.contains(delBtn)) {
        const partId = delBtn.getAttribute('data-delete-catalogue-part')
        if (getEditingPartId() === partId) setEditingPartId(null)
        localFirst.deletePart(partId)
        render()
      }
    }
    partsTableEl.addEventListener('click', partsTableEl._partsTableClickHandler)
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
      // Cost is not shown in the UI; keep any stored value (e.g. from CSV import) untouched.
      const cost =
        Number(localFirst.getPrivatePart(editingPartId)?.cost ?? existingPart?.cost ?? 0) || 0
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
      // Carry the source part's stored cost over silently; it is not shown in the UI.
      const sourcePartId = getEditingPartId()
      const sourcePart = sourcePartId ? localFirst.getPart(sourcePartId) : null
      const cost =
        Number(localFirst.getPrivatePart(sourcePartId)?.cost ?? sourcePart?.cost ?? 0) || 0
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
      if (mdPreviewDebounceTimer !== null) clearTimeout(mdPreviewDebounceTimer)
      mdPreviewDebounceTimer = setTimeout(() => {
        mdPreviewDebounceTimer = null
        const mdVal = catMdTextarea.value.trim()
        catMdPreview.innerHTML = mdVal
          ? renderSafeMarkdown(mdVal)
          : '<span class="panel-hint" style="margin:0;">Preview will appear here as you type Markdown above.</span>'
      }, PARTS_MD_PREVIEW_DEBOUNCE_MS)
    })
  }

  const partsSearchInput = wrapper.querySelector('#parts-search-input')
  if (partsSearchInput) {
    partsSearchInput.addEventListener('input', (e) => {
      const q = e.target.value
      fallbackSearchQuery = q
      fallbackCatPath = ''
      setPartsSearchQuery(q)
      if (typeof setPartsCatPath === 'function') setPartsCatPath('')
      if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer)
      searchDebounceTimer = setTimeout(() => {
        searchDebounceTimer = null
        updatePartsTableInPlace()
      }, PARTS_SEARCH_DEBOUNCE_MS)
    })
  }

  const cancelEditPartBtn = wrapper.querySelector('#btn-cancel-edit-part')
  if (cancelEditPartBtn) {
    cancelEditPartBtn.addEventListener('click', () => {
      setEditingPartId(null)
      render()
    })
  }

  const seedShopPartsBtn = wrapper.querySelector('#btn-seed-shop-parts')
  if (seedShopPartsBtn) {
    seedShopPartsBtn.addEventListener('click', () => {
      localFirst.seedDefaultPartsForShop()
      render()
    })
  }

  const exportCsvBtn = wrapper.querySelector('#btn-export-parts-csv')
  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', () => {
      const hasParts = localFirst.getPartsCatalogue().length > 0
      const csv = hasParts ? localFirst.exportPartsToCsv() : localFirst.getPartsCsvTemplate()
      const filename = hasParts ? 'parts-export.csv' : 'parts-template.csv'
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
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
}
