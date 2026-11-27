import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'
import 'firebase/compat/storage'
import localFirst from '../localFirst.js'
import { htmlToMarkdown, renderSafeMarkdown } from '../markdown.js'
import {
  ASPECT_RATIO_PRESETS,
  loadImageFromFile,
  processImageSource
} from '../imageProcessor.js'

export function renderEditView(container, app, params = {}) {
  const pageId = params.id || ''
  const wrapper = document.createElement('div')
  wrapper.className = 'about'

  wrapper.innerHTML = `
    <div class="card edit-card">
      <div class="card-title">
        <h2>Edit Page: <span id="edit-heading-title">loading...</span></h2>
      </div>
      <div class="card-text">
        <label class="form-field">
          <span>Title</span>
          <input type="text" id="field-title" value="loading..." />
        </label>

        <label class="form-field">
          <span>Content</span>
          <textarea id="field-content" rows="6">loading...</textarea>
        </label>

        <div id="content-preview" class="content-preview"><div>loading...</div></div>
        <br />

        <label class="form-field">
          <span>url</span>
          <input type="text" id="field-url" value="" />
        </label>

        <div class="form-field">
          <span>image</span>
          <div class="input-with-icon">
            <input type="text" id="field-image" value="" />
            <button type="button" id="btn-open-upload" class="icon-btn" title="Upload Image" aria-label="Upload Image">
              &#8682;
            </button>
          </div>
        </div>

        <dialog id="upload" class="upload-dialog">
          <div class="card">
            <div class="card-title">
              <span class="headline">Upload &amp; Crop Image (Max 1024px)</span>
            </div>
            <div class="card-text">
              <input id="file-upload" type="file" accept="image/*" />
              <div id="file-size-info" class="file-size-info"></div>

              <div class="form-row-2" style="margin-top: 10px;">
                <label class="form-field">
                  <span>Aspect Ratio</span>
                  <select id="upload-aspect-ratio" class="form-select">
                    ${ASPECT_RATIO_PRESETS.map(
                      (p) => `<option value="${p.id}">${p.label}</option>`
                    ).join('')}
                  </select>
                </label>
                <label class="form-field" style="justify-content: flex-end;">
                  <span style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
                    <input type="checkbox" id="upload-grayscale" />
                    <span>Black &amp; White</span>
                  </span>
                </label>
              </div>

              <div id="upload-custom-ratio-row" class="form-row-2" style="display:none; margin-top: 6px;">
                <label class="form-field">
                  <span>Custom Width Ratio</span>
                  <input type="number" id="upload-custom-w" value="16" min="1" step="0.1" />
                </label>
                <label class="form-field">
                  <span>Custom Height Ratio</span>
                  <input type="number" id="upload-custom-h" value="9" min="1" step="0.1" />
                </label>
              </div>

              <div class="form-row-2" style="margin-top: 6px;">
                <label class="form-field">
                  <span>Crop Horizontal</span>
                  <input type="range" id="upload-focus-x" min="0" max="100" value="50" />
                </label>
                <label class="form-field">
                  <span>Crop Vertical</span>
                  <input type="range" id="upload-focus-y" min="0" max="100" value="50" />
                </label>
              </div>

              <img id="upload-crop-preview" alt="" style="max-width:100%; max-height:220px; display:none; margin-top:8px; border-radius:6px;" />
              <div id="upload-processed-info" class="panel-hint" style="margin-top:4px;"></div>
            </div>
            <div class="card-actions dialog-actions">
              <button type="button" id="btn-close-dialog" class="btn btn-text">Close</button>
              <button type="button" id="btn-upload-file" class="btn btn-primary">Upload Processed</button>
            </div>
          </div>
        </dialog>

        <input type="hidden" id="field-image-512" value="" />
        <input type="hidden" id="field-image-thumb" value="" />
        <img id="image-preview" src="" alt="" style="max-width: 100%; display: none;" />

        <label class="form-field">
          <span>tags</span>
          <input type="text" id="field-tag" value="" />
        </label>

        <label class="form-field">
          <span>Weight</span>
          <input type="number" id="field-weight" value="0" />
        </label>
      </div>
      <div class="card-actions">
        <button type="button" id="btn-save" class="btn btn-primary">Save</button>
      </div>
    </div>
  `

  container.appendChild(wrapper)

  const headingTitle = wrapper.querySelector('#edit-heading-title')
  const titleInput = wrapper.querySelector('#field-title')
  const contentInput = wrapper.querySelector('#field-content')
  const contentPreview = wrapper.querySelector('#content-preview')
  const urlInput = wrapper.querySelector('#field-url')
  const imageInput = wrapper.querySelector('#field-image')
  const image512Input = wrapper.querySelector('#field-image-512')
  const imageThumbInput = wrapper.querySelector('#field-image-thumb')
  const imagePreview = wrapper.querySelector('#image-preview')
  const tagInput = wrapper.querySelector('#field-tag')
  const weightInput = wrapper.querySelector('#field-weight')
  const dialog = wrapper.querySelector('#upload')
  const fileUpload = wrapper.querySelector('#file-upload')
  const fileSizeInfo = wrapper.querySelector('#file-size-info')
  const aspectSelect = wrapper.querySelector('#upload-aspect-ratio')
  const grayscaleCheck = wrapper.querySelector('#upload-grayscale')
  const customRatioRow = wrapper.querySelector('#upload-custom-ratio-row')
  const customWInput = wrapper.querySelector('#upload-custom-w')
  const customHInput = wrapper.querySelector('#upload-custom-h')
  const focusXInput = wrapper.querySelector('#upload-focus-x')
  const focusYInput = wrapper.querySelector('#upload-focus-y')
  const cropPreview = wrapper.querySelector('#upload-crop-preview')
  const processedInfo = wrapper.querySelector('#upload-processed-info')

  let loadedUploadImg = null
  let lastProcessedUpload = null

  async function refreshUploadPreview() {
    if (!loadedUploadImg) return
    customRatioRow.style.display = aspectSelect.value === 'custom' ? '' : 'none'
    try {
      const processed = await processImageSource(loadedUploadImg, {
        maxWidth: 1024,
        mediumWidth: 512,
        thumbWidth: 20,
        aspectRatio: aspectSelect.value,
        customRatioW: customWInput.value,
        customRatioH: customHInput.value,
        focusX: Number(focusXInput.value) / 100,
        focusY: Number(focusYInput.value) / 100,
        grayscale: grayscaleCheck.checked
      })
      lastProcessedUpload = processed
      cropPreview.src = processed.dataUrl
      cropPreview.style.display = 'block'
      processedInfo.textContent = `Output: ${processed.width}×${processed.height}px + ${processed.mediumWidth}×${processed.mediumHeight}px${
        processed.grayscale ? ' (B&W)' : ''
      } • Thumb: ${processed.thumbWidth}×${processed.thumbHeight}px`
    } catch (err) {
      processedInfo.textContent = err.message || 'Could not process image'
    }
  }

  function updateImagePreview(src) {
    if (src) {
      imagePreview.src = src
      imagePreview.style.display = 'block'
    } else {
      imagePreview.removeAttribute('src')
      imagePreview.style.display = 'none'
    }
  }

  titleInput.addEventListener('input', () => {
    headingTitle.textContent = titleInput.value
  })

  contentInput.addEventListener('input', () => {
    if (localFirst.state?.role === 'shop') {
      contentPreview.innerHTML = `<div>${renderSafeMarkdown(contentInput.value)}</div>`
    } else {
      contentPreview.innerHTML = `<div>${contentInput.value}</div>`
    }
  })

  imageInput.addEventListener('input', () => {
    updateImagePreview(imageInput.value)
  })

  fileUpload.addEventListener('change', () => {
    const file = fileUpload.files?.[0]
    if (file) {
      const kb = (file.size / 1024).toFixed(1)
      fileSizeInfo.textContent = `${file.name} (${kb} KB)`
      loadImageFromFile(file)
        .then((img) => {
          loadedUploadImg = img
          return refreshUploadPreview()
        })
        .catch(() => {
          processedInfo.textContent = 'Could not decode image'
        })
    } else {
      fileSizeInfo.textContent = ''
      loadedUploadImg = null
      lastProcessedUpload = null
      cropPreview.style.display = 'none'
      processedInfo.textContent = ''
    }
  })

  ;[aspectSelect, grayscaleCheck, customWInput, customHInput, focusXInput, focusYInput].forEach(
    (el) => {
      if (el) el.addEventListener('input', refreshUploadPreview)
      if (el) el.addEventListener('change', refreshUploadPreview)
    }
  )

  wrapper.querySelector('#btn-open-upload').addEventListener('click', () => {
    dialog.showModal()
  })

  wrapper.querySelector('#btn-close-dialog').addEventListener('click', () => {
    dialog.close()
  })

  wrapper.querySelector('#btn-upload-file').addEventListener('click', async () => {
    const file = fileUpload.files?.[0]
    if (!file) return
    if (!lastProcessedUpload && loadedUploadImg) {
      await refreshUploadPreview()
    }
    const payloadToUpload = lastProcessedUpload?.blob || file
    const payload512 = lastProcessedUpload?.blob512 || null
    const thumbDataUrl = lastProcessedUpload?.thumbnailDataUrl || ''
    const stem = file.name.replace(/\.[^.]+$/, '')
    const storageRef = firebase.storage().ref('pub')
    const fileRef = storageRef.child(`${stem}_1024.jpg`)
    const fileRef512 = payload512 ? storageRef.child(`${stem}_512.jpg`) : null
    Promise.all([
      fileRef.put(payloadToUpload, { contentType: 'image/jpeg' }).then(() => fileRef.getDownloadURL()),
      fileRef512
        ? fileRef512.put(payload512, { contentType: 'image/jpeg' }).then(() => fileRef512.getDownloadURL())
        : Promise.resolve('')
    ])
      .then(([url1024, url512]) => {
        imageInput.value = url1024
        image512Input.value = url512 || url1024
        imageThumbInput.value = thumbDataUrl
        updateImagePreview(url1024)
        dialog.close()
      })
      .catch(() => {
        if (lastProcessedUpload?.dataUrl) {
          imageInput.value = lastProcessedUpload.dataUrl
          image512Input.value = lastProcessedUpload.dataUrl512 || lastProcessedUpload.dataUrl
          imageThumbInput.value = thumbDataUrl
          updateImagePreview(lastProcessedUpload.dataUrl)
          dialog.close()
        }
      })
  })

  wrapper.querySelector('#btn-save').addEventListener('click', () => {
    console.log('saving...')
    const payload = {
      title: titleInput.value,
      content: contentInput.value,
      url: urlInput.value,
      image: imageInput.value,
      image512: image512Input.value || '',
      imageThumb: imageThumbInput.value || '',
      tag: tagInput.value,
      Weight: Number(weightInput.value),
      published: true
    }

    if (localFirst.state?.role === 'shop') {
      localFirst.saveShopPage({
        id: pageId.startsWith('sp_') ? pageId : `sp_site_${localFirst.getActiveShopId()}_${pageId}`,
        ...payload
      })
    }

    try {
      firebase.firestore().collection('anywhere').doc(pageId).set(payload).catch(() => {})
    } catch {
      // Offline or local-only shop edit
    }
  })

  const populateFields = (pageData, isFromGlobalHtml = false) => {
    if (!pageData) return
    const {
      title = '',
      content = '',
      url = '',
      image = '',
      image512 = '',
      imageThumb = '',
      tag = '',
      Weight = 0
    } = pageData
    const isShopOwner = localFirst.state?.role === 'shop'
    const displayContent = isShopOwner && isFromGlobalHtml ? htmlToMarkdown(content) : content
    headingTitle.textContent = title
    titleInput.value = title
    contentInput.value = displayContent
    contentPreview.innerHTML = isShopOwner
      ? `<div>${renderSafeMarkdown(displayContent)}</div>`
      : `<div>${displayContent}</div>`
    urlInput.value = url
    imageInput.value = image
    image512Input.value = image512
    imageThumbInput.value = imageThumb
    updateImagePreview(image)
    tagInput.value = tag
    weightInput.value = Weight
  }

  localFirst.loadState()
  const localShopPage = (localFirst.state?.shopPages || []).find((p) => p && p.id === pageId)
  if (localShopPage) {
    populateFields(localShopPage, false)
  } else if (app && typeof app.getData === 'function') {
    app.getData((data) => {
      if (!data || !data[pageId]) return
      populateFields(data[pageId], true)
    })
  }

  return () => {}
}
