import localFirst from '../../localFirst.js'
import {
  ASPECT_RATIO_PRESETS,
  loadImageFromFile,
  processImageSource
} from '../../imageProcessor.js'
import { escapeAttr, escapeHtml, getShopStorefrontPath, getShopBookingPath } from '../viewUtils.js'
import { t } from '../../i18n/index.js'

export function renderShopPagesPanelHtml({ displayName, editingShopPageId }) {
  const myShopId = localFirst.getActiveShopId()
  const myShopPages = localFirst.getShopPages(myShopId, [], {
    includeUnpublished: true
  })
  const publishedPagesCount = myShopPages.filter((p) => p.published !== false).length
  const draftPagesCount = myShopPages.length - publishedPagesCount
  const editingPage = editingShopPageId
    ? myShopPages.find((p) => p.id === editingShopPageId)
    : null
  const knownUrls = Array.from(
    new Set([
      '/',
      '/repairs',
      '/servicing',
      '/contact',
      ...myShopPages.map((p) => p.url).filter(Boolean)
    ])
  )
  return `
    <div class="card edit-card jobs-panel" data-testid="shop-pages-panel">
      <div class="card-title job-card-header">
        <div>
          <h2>${escapeHtml(t('pages.heading'))}</h2>
          <span class="panel-hint">
            Add content to pages shown to customers who select <strong>${escapeAttr(localFirst.state.profile?.shopName || displayName || 'your shop')}</strong>.
            ${myShopId ? ` <a href="${escapeAttr(getShopStorefrontPath(myShopId))}">${escapeHtml(t('pages.preview_storefront'))}</a> &bull; ${escapeHtml(t('pages.booking_url_label'))} <a href="${escapeAttr(getShopBookingPath(myShopId))}"><code>${escapeAttr(getShopBookingPath(myShopId))}</code></a>` : ''}
          </span>
        </div>
        <button type="button" id="btn-close-shop-pages" class="btn btn-text btn-sm">${escapeHtml(t('common.close'))}</button>
      </div>
      <div class="card-text">
        <div class="job-meta-row" style="margin-bottom: 12px; padding: 8px 10px; background: rgba(15,23,42,0.03); border-radius: 8px;">
          <span>
            <strong>${escapeHtml(t('pages.public_share_heading'))}</strong>
            ${publishedPagesCount} published page(s)${draftPagesCount > 0 ? ` (${draftPagesCount} private draft${draftPagesCount === 1 ? '' : 's'})` : ''},
            ${localFirst.getPartsCatalogue(myShopId).filter((p) => p.customerSelectable).length} Customer Menu item(s)
            ${localFirst.state.profile?.geohash ? ` &bull; Map Pin: <code>${escapeAttr(localFirst.state.profile.geohash)}</code>` : ` &bull; <a href="/profile">${escapeHtml(t('pages.set_map_pin'))}</a>`}
          </span>
          <span style="display:inline-flex; flex-wrap:wrap; gap:6px;">
            <button type="button" id="btn-publish-public-shop" class="btn btn-secondary btn-sm" data-testid="btn-publish-public-shop">
              ${escapeHtml(t('pages.publish_public_btn'))}
            </button>
            <button type="button" id="btn-remove-public-shop" class="btn btn-text btn-sm" data-testid="btn-remove-public-shop" title="${escapeAttr(t('sync.remove_public_title'))}">
              ${escapeHtml(t('sync.remove_public_btn'))}
            </button>
          </span>
          <span class="panel-hint" style="margin:0;">
            <strong>${escapeHtml(t('pages.private_data_heading'))}</strong> ${escapeHtml(t('pages.private_data_hint'))} <a href="/sync">${escapeHtml(t('profile.data_sync'))}</a>.
          </span>
        </div>
        <div data-testid="shop-pages-list">
          ${
            myShopPages.length === 0
              ? `<p class="panel-hint">${escapeHtml(t('pages.empty_list'))}</p>`
              : myShopPages
                  .map((sp) => {
                    const rawThumbSrc = sp.image512 || sp.image || sp.imageThumb || ''
                    const safeThumbSrc = /^(https?:\/\/|\/|data:image\/)/i.test(rawThumbSrc.trim())
                      ? rawThumbSrc.trim()
                      : ''
                    const safeBgThumb =
                      sp.imageThumb && /^data:image\//i.test(sp.imageThumb.trim())
                        ? sp.imageThumb.trim()
                        : ''
                    return `
                  <div class="job-log-item" data-shop-page-row="${escapeAttr(sp.id)}" style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; margin-bottom:8px;">
                    <div class="flex-row-start">
                      ${
                        safeThumbSrc
                          ? `<img
                              src="${escapeAttr(safeThumbSrc)}"
                              alt="${escapeAttr(sp.title || 'Page thumbnail')}"
                              data-testid="shop-page-row-thumb-${escapeAttr(sp.id)}"
                              class="thumb-56"
                              loading="lazy"
                              decoding="async"
                              onerror="this.style.display='none'"
                              ${safeBgThumb ? `style="background-image:url('${escapeAttr(safeBgThumb)}'); background-size:cover; background-position:center;"` : ''}
                            />`
                          : ''
                      }
                      <div style="min-width:0;">
                        <div>
                          <span class="local-badge">${escapeAttr(sp.url)}</span>
                          ${
                            sp.published === false
                              ? `<span class="local-badge draft-badge" data-testid="shop-page-draft-badge">${escapeHtml(t('home.draft_private'))}</span>`
                              : `<span class="shared-badge" data-testid="shop-page-published-badge">${escapeHtml(t('pages.published_badge'))}</span>`
                          }
                          <strong>${escapeAttr(sp.title || t('pages.untitled'))}</strong>
                          <span class="panel-hint">(Weight: ${sp.Weight ?? 10})</span>
                        </div>
                        <div class="panel-hint" style="margin-top:4px;">${escapeAttr((sp.content || '').replace(/<[^>]*>/g, '').slice(0, 140))}</div>
                      </div>
                    </div>
                    <div style="display:flex; gap:6px; flex-shrink:0;">
                      <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-shop-page-published" data-page-id="${escapeAttr(sp.id)}">${escapeHtml(sp.published === false ? t('pages.publish_btn') : t('pages.unpublish_btn'))}</button>
                      <button type="button" class="btn btn-secondary btn-sm" data-action="edit-shop-page" data-page-id="${escapeAttr(sp.id)}">${escapeHtml(t('bikes.edit_btn'))}</button>
                      <button type="button" class="btn btn-text btn-sm" data-action="delete-shop-page" data-page-id="${escapeAttr(sp.id)}">&times;</button>
                    </div>
                  </div>
                `
                  })
                  .join('')
          }
        </div>

        <div data-testid="shop-page-form" style="margin-top: 16px; padding-top: 14px; border-top: 1px solid var(--border-dark);">
        <div class="form-row-3">
          <label class="form-field">
            <span>${escapeHtml(t('pages.url_label'))}</span>
            <input
              type="text"
              id="shop-page-url"
              list="shop-page-url-options"
              placeholder="/"
              value="${escapeAttr(editingPage?.url || '/')}"
            />
            <datalist id="shop-page-url-options">
              ${knownUrls.map((u) => `<option value="${escapeAttr(u)}"></option>`).join('')}
            </datalist>
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('pages.title_label'))}</span>
            <input
              type="text"
              id="shop-page-title"
              placeholder="${escapeAttr(t('pages.title_placeholder'))}"
              value="${escapeAttr(editingPage?.title || '')}"
            />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('pages.weight_label'))}</span>
            <input
              type="number"
              id="shop-page-weight"
              value="${editingPage?.Weight ?? 10}"
            />
          </label>
        </div>
        <label class="form-field">
          <span>${escapeHtml(t('pages.content_label'))}</span>
          <textarea
            id="shop-page-content"
            rows="4"
            placeholder="Use Markdown: **bold**, *italic*, # Heading, - list item, [link](https://...)..."
          >${escapeAttr(editingPage?.content || '')}</textarea>
        </label>
        <label class="form-field">
          <span>${escapeHtml(t('pages.image_url_label'))}</span>
          <input
            type="text"
            id="shop-page-image"
            placeholder="${escapeAttr(t('pages.image_url_placeholder'))}"
            value="${escapeAttr(editingPage?.image || '')}"
          />
        </label>
        <input
          type="hidden"
          id="shop-page-image-512"
          value="${escapeAttr(editingPage?.image512 || '')}"
        />
        <input
          type="hidden"
          id="shop-page-image-thumb"
          value="${escapeAttr(editingPage?.imageThumb || '')}"
        />
        <div class="part-picker-box" data-testid="shop-page-image-uploader">
          <div class="form-row-3">
            <label class="form-field">
              <span>${escapeHtml(t('pages.upload_image_label'))}</span>
              <input type="file" id="shop-page-image-file" accept="image/*" />
            </label>
            <label class="form-field">
              <span>${escapeHtml(t('pages.aspect_ratio_label'))}</span>
              <select id="shop-page-aspect-ratio" class="form-select">
                ${ASPECT_RATIO_PRESETS.map(
                  (p) => `<option value="${p.id}">${p.label}</option>`
                ).join('')}
              </select>
            </label>
            <label class="form-field" style="justify-content: flex-end;">
              <span style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
                <input type="checkbox" id="shop-page-grayscale" />
                <span>${escapeHtml(t('pages.black_and_white'))}</span>
              </span>
            </label>
          </div>
          <div id="shop-page-custom-ratio-row" class="form-row-2" style="display:none; margin-top:4px;">
            <label class="form-field">
              <span>Custom W</span>
              <input type="number" id="shop-page-custom-w" value="16" min="1" step="0.1" />
            </label>
            <label class="form-field">
              <span>Custom H</span>
              <input type="number" id="shop-page-custom-h" value="9" min="1" step="0.1" />
            </label>
          </div>
          <div class="form-row-2" style="margin-top:4px;">
            <label class="form-field">
              <span>${escapeHtml(t('pages.crop_horizontal'))}</span>
              <input type="range" id="shop-page-focus-x" min="0" max="100" value="50" />
            </label>
            <label class="form-field">
              <span>${escapeHtml(t('pages.crop_vertical'))}</span>
              <input type="range" id="shop-page-focus-y" min="0" max="100" value="50" />
            </label>
          </div>
          <img id="shop-page-image-preview" alt="" style="max-width:100%; max-height:180px; display:${editingPage?.image ? 'block' : 'none'}; margin-top:6px; border-radius:6px;" src="${escapeAttr(editingPage?.image || '')}" />
          <div id="shop-page-image-info" class="panel-hint" style="margin:4px 0 0;"></div>
        </div>
        <label style="display:inline-flex; align-items:center; gap:8px; margin: 10px 0 4px; font-size:0.9rem; cursor:pointer;">
          <input
            type="checkbox"
            id="shop-page-published"
            data-testid="shop-page-published"
            ${editingPage ? (editingPage.published !== false ? 'checked' : '') : 'checked'}
          />
          <span><strong>${escapeHtml(t('pages.published_badge'))}</strong> ${escapeHtml(t('pages.published_checkbox_hint'))}</span>
        </label>
        <div class="card-actions" style="padding-top: 6px; margin-bottom: 0;">
          ${
            editingPage
              ? `<button type="button" id="btn-cancel-edit-shop-page" class="btn btn-secondary btn-sm">${escapeHtml(t('pages.cancel_edit_btn'))}</button>`
              : ''
          }
          <button type="button" id="btn-save-shop-page" class="btn btn-primary btn-sm" data-testid="btn-save-shop-page">
            ${escapeHtml(editingPage ? t('pages.update_page_btn') : t('pages.add_page_btn'))}
          </button>
        </div>
        </div>
      </div>
    </div>
  `
}

export function bindShopPagesEvents(
  wrapper,
  {
    app,
    getEditingShopPageId,
    setEditingShopPageId,
    onClose,
    setBanner,
    render
  }
) {
  const closeShopPagesBtn = wrapper.querySelector('#btn-close-shop-pages')
  if (closeShopPagesBtn) {
    closeShopPagesBtn.addEventListener('click', () => {
      onClose()
    })
  }

  const cancelEditShopPageBtn = wrapper.querySelector('#btn-cancel-edit-shop-page')
  if (cancelEditShopPageBtn) {
    cancelEditShopPageBtn.addEventListener('click', () => {
      setEditingShopPageId(null)
      render()
    })
  }

  const handlePublishPublicShop = () => {
    const preCheck = localFirst.getMapListingReadiness()
    localFirst.publishPublicShopShare().then((res) => {
      if (!res.syncedToCloud) {
        setBanner(
          res.syncError
            ? `Could not publish public shop listing: ${res.syncError}`
            : `Signed public bundle built locally, but could not sync to the cloud right now. Your shop will appear on the map once synced to the cloud.`,
          res.syncError ? 'error' : 'info'
        )
        return
      }
      if (res.readiness?.listedOnMap) {
        setBanner(
          `Synced "${res.shopName}" to the cloud (${res.publicParts.length} Customer Menu item(s), opening hours: ${res.openingHours}). Your shop is now eligible to appear on the public map!`,
          'success'
        )
      } else {
        const missing = (res.readiness?.missingItems || preCheck.missingItems).join(', ')
        setBanner(
          `Synced public data for "${res.shopName}", but your shop will not be listed on the map until you also add: ${missing}.`,
          'info'
        )
      }
    })
  }

  const publishPublicShopBtn = wrapper.querySelector('#btn-publish-public-shop')
  if (publishPublicShopBtn) {
    publishPublicShopBtn.addEventListener('click', handlePublishPublicShop)
  }

  const removePublicShopBtn = wrapper.querySelector('#btn-remove-public-shop')
  if (removePublicShopBtn) {
    removePublicShopBtn.addEventListener('click', () => {
      if (
        typeof window !== 'undefined' &&
        typeof window.confirm === 'function' &&
        !window.__VITEST__ &&
        !window.confirm(
          'Remove your public listing, pages, and Customer Menu from the cloud? Your local workshop data will stay on this device.'
        )
      ) {
        return
      }
      localFirst
        .removePublicShopShare({ simpleIdb: app?.SimpleIDB || null })
        .then((res) => {
          setBanner(
            res.deleted
              ? 'Removed public shop data. Local workshop data kept.'
              : 'No public shop listing was found in the cloud.',
            'success'
          )
        })
        .catch((err) => {
          const reason = /private key/i.test(String(err?.message || err))
            ? 'Only the shop owner can remove public data.'
            : err.message || err
          setBanner(`Could not remove public data: ${reason}`, 'error')
        })
    })
  }

  const bannerPublishPublicBtn = wrapper.querySelector('#btn-banner-publish-public')
  if (bannerPublishPublicBtn) {
    bannerPublishPublicBtn.addEventListener('click', handlePublishPublicShop)
  }

  const shopPageImageFile = wrapper.querySelector('#shop-page-image-file')
  if (shopPageImageFile) {
    let loadedShopImg = null
    const aspectEl = wrapper.querySelector('#shop-page-aspect-ratio')
    const grayEl = wrapper.querySelector('#shop-page-grayscale')
    const customRowEl = wrapper.querySelector('#shop-page-custom-ratio-row')
    const customWEl = wrapper.querySelector('#shop-page-custom-w')
    const customHEl = wrapper.querySelector('#shop-page-custom-h')
    const focusXEl = wrapper.querySelector('#shop-page-focus-x')
    const focusYEl = wrapper.querySelector('#shop-page-focus-y')
    const previewEl = wrapper.querySelector('#shop-page-image-preview')
    const infoEl = wrapper.querySelector('#shop-page-image-info')
    const imgUrlEl = wrapper.querySelector('#shop-page-image')
    const img512UrlEl = wrapper.querySelector('#shop-page-image-512')
    const thumbUrlEl = wrapper.querySelector('#shop-page-image-thumb')

    if (imgUrlEl && previewEl) {
      imgUrlEl.addEventListener('input', () => {
        const val = imgUrlEl.value.trim()
        if (val && /^(https?:\/\/|\/|data:image\/)/i.test(val)) {
          previewEl.src = val
          previewEl.style.display = 'block'
        } else {
          previewEl.style.display = 'none'
        }
      })
    }

    const reprocessShopImg = async () => {
      if (!loadedShopImg) return
      if (customRowEl) customRowEl.style.display = aspectEl?.value === 'custom' ? '' : 'none'
      try {
        const res = await processImageSource(loadedShopImg, {
          maxWidth: 1024,
          mediumWidth: 512,
          thumbWidth: 20,
          aspectRatio: aspectEl?.value || 'original',
          customRatioW: customWEl?.value || 16,
          customRatioH: customHEl?.value || 9,
          focusX: Number(focusXEl?.value ?? 50) / 100,
          focusY: Number(focusYEl?.value ?? 50) / 100,
          grayscale: Boolean(grayEl?.checked)
        })
        if (imgUrlEl) imgUrlEl.value = res.dataUrl
        if (img512UrlEl) img512UrlEl.value = res.dataUrl512
        if (thumbUrlEl) thumbUrlEl.value = res.thumbnailDataUrl
        if (previewEl) {
          previewEl.src = res.dataUrl
          previewEl.style.display = 'block'
        }
        if (infoEl) {
          infoEl.textContent = `Resized client-side: ${res.width}×${res.height}px + ${res.mediumWidth}×${res.mediumHeight}px${
            res.grayscale ? ' (B&W)' : ''
          } • Thumb: ${res.thumbWidth}×${res.thumbHeight}px`
        }
      } catch (err) {
        if (infoEl) infoEl.textContent = err.message || 'Could not process image'
      }
    }

    shopPageImageFile.addEventListener('change', () => {
      const f = shopPageImageFile.files?.[0]
      if (!f) return
      loadImageFromFile(f)
        .then((img) => {
          loadedShopImg = img
          return reprocessShopImg()
        })
        .catch(() => {
          if (infoEl) infoEl.textContent = 'Could not decode image'
        })
    })

    let imgProcessTimer = null
    const scheduleReprocessShopImg = () => {
      if (imgProcessTimer !== null) clearTimeout(imgProcessTimer)
      imgProcessTimer = setTimeout(() => {
        imgProcessTimer = null
        reprocessShopImg()
      }, 150)
    }
    const flushReprocessShopImg = () => {
      if (imgProcessTimer !== null) {
        clearTimeout(imgProcessTimer)
        imgProcessTimer = null
      }
      reprocessShopImg()
    }

    ;[aspectEl, grayEl, customWEl, customHEl, focusXEl, focusYEl].forEach((ctrl) => {
      if (ctrl) {
        ctrl.addEventListener('input', scheduleReprocessShopImg)
        ctrl.addEventListener('change', flushReprocessShopImg)
      }
    })
  }

  const saveShopPageBtn = wrapper.querySelector('#btn-save-shop-page')
  if (saveShopPageBtn) {
    saveShopPageBtn.addEventListener('click', () => {
      const url = wrapper.querySelector('#shop-page-url')?.value.trim() || '/'
      const title = wrapper.querySelector('#shop-page-title')?.value.trim() || ''
      const content = wrapper.querySelector('#shop-page-content')?.value.trim() || ''
      const image = wrapper.querySelector('#shop-page-image')?.value.trim() || ''
      const image512 = wrapper.querySelector('#shop-page-image-512')?.value.trim() || ''
      const imageThumb = wrapper.querySelector('#shop-page-image-thumb')?.value.trim() || ''
      const weight = parseFloat(wrapper.querySelector('#shop-page-weight')?.value || '10')
      const publishedEl = wrapper.querySelector('#shop-page-published')
      const published = publishedEl ? Boolean(publishedEl.checked) : true
      if (!title && !content) return
      const editingShopPageId = getEditingShopPageId()
      localFirst
        .saveShopPage({
          ...(editingShopPageId ? { id: editingShopPageId } : {}),
          url,
          title,
          content,
          image,
          image512,
          imageThumb,
          Weight: Number.isFinite(weight) ? weight : 10,
          published
        })
        .then(() => {
          const wasEdit = Boolean(editingShopPageId)
          setEditingShopPageId(null)
          setBanner(
            published
              ? wasEdit
                ? `Updated published page "${title}"!`
                : `Added published page "${title}" for ${url}!`
              : wasEdit
                ? `Saved "${title}" as a private draft.`
                : `Saved "${title}" as a private draft for ${url}.`,
            'success'
          )
        })
    })
  }

  wrapper.querySelectorAll('[data-action="toggle-shop-page-published"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pId = btn.getAttribute('data-page-id') || ''
      if (!pId) return
      const targetPage = localFirst
        .getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true })
        .find((p) => p.id === pId)
      if (!targetPage) return
      const nextPublished = targetPage.published === false
      localFirst
        .saveShopPage({
          ...targetPage,
          published: nextPublished
        })
        .then(() => {
          setBanner(
            nextPublished
              ? `Published "${targetPage.title}"! Click "Publish Public Share" to push it to the public storefront.`
              : `Moved "${targetPage.title}" to a private draft. Publish it to add it back to the storefront.`,
            'success'
          )
        })
    })
  })

  wrapper.querySelectorAll('[data-action="edit-shop-page"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      setEditingShopPageId(btn.getAttribute('data-page-id') || null)
      render()
    })
  })

  wrapper.querySelectorAll('[data-action="delete-shop-page"]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const pId = btn.getAttribute('data-page-id') || ''
      if (!pId) return
      localFirst.deleteShopPage(pId)
      if (getEditingShopPageId() === pId) setEditingShopPageId(null)
      render()
    })
  })
}
