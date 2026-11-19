import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'
import 'firebase/compat/storage'
import { renderLoginView } from './LoginView.js'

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
              <span class="headline">Upload Image</span>
            </div>
            <div class="card-text">
              <input id="file-upload" type="file" accept="image/*" />
              <div id="file-size-info" class="file-size-info"></div>
            </div>
            <div class="card-actions dialog-actions">
              <button type="button" id="btn-close-dialog" class="btn btn-text">Close</button>
              <button type="button" id="btn-upload-file" class="btn btn-text">Upload</button>
            </div>
          </div>
        </dialog>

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
    <div id="edit-login-container"></div>
  `

  container.appendChild(wrapper)

  const headingTitle = wrapper.querySelector('#edit-heading-title')
  const titleInput = wrapper.querySelector('#field-title')
  const contentInput = wrapper.querySelector('#field-content')
  const contentPreview = wrapper.querySelector('#content-preview')
  const urlInput = wrapper.querySelector('#field-url')
  const imageInput = wrapper.querySelector('#field-image')
  const imagePreview = wrapper.querySelector('#image-preview')
  const tagInput = wrapper.querySelector('#field-tag')
  const weightInput = wrapper.querySelector('#field-weight')
  const dialog = wrapper.querySelector('#upload')
  const fileUpload = wrapper.querySelector('#file-upload')
  const fileSizeInfo = wrapper.querySelector('#file-size-info')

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
    contentPreview.innerHTML = `<div>${contentInput.value}</div>`
  })

  imageInput.addEventListener('input', () => {
    updateImagePreview(imageInput.value)
  })

  fileUpload.addEventListener('change', () => {
    const file = fileUpload.files?.[0]
    if (file) {
      const kb = (file.size / 1024).toFixed(1)
      fileSizeInfo.textContent = `${file.name} (${kb} KB)`
    } else {
      fileSizeInfo.textContent = ''
    }
  })

  wrapper.querySelector('#btn-open-upload').addEventListener('click', () => {
    dialog.showModal()
  })

  wrapper.querySelector('#btn-close-dialog').addEventListener('click', () => {
    dialog.close()
  })

  wrapper.querySelector('#btn-upload-file').addEventListener('click', () => {
    const file = fileUpload.files?.[0]
    if (!file) return
    const storageRef = firebase.storage().ref('pub')
    const fileRef = storageRef.child(file.name)
    fileRef.put(file).then(() => {
      console.log('Uploaded a file')
      fileRef.getDownloadURL().then((url) => {
        console.log(url)
        imageInput.value = url
        updateImagePreview(url)
        dialog.close()
      })
    })
  })

  wrapper.querySelector('#btn-save').addEventListener('click', () => {
    console.log('saving...')
    const uid =
      app?.user?.uid ||
      (typeof firebase.auth === 'function' ? firebase.auth().currentUser?.uid : null)
    if (uid) {
      console.log(uid)
    }

    firebase
      .firestore()
      .collection('anywhere')
      .doc(pageId)
      .set({
        title: titleInput.value,
        content: contentInput.value,
        url: urlInput.value,
        image: imageInput.value,
        tag: tagInput.value,
        Weight: Number(weightInput.value),
        published: true
      })
  })

  app.getData((data) => {
    if (!data || !data[pageId]) return
    console.log(data[pageId])
    const { title = '', content = '', url = '', image = '', tag = '', Weight = 0 } = data[pageId]
    headingTitle.textContent = title
    titleInput.value = title
    contentInput.value = content
    contentPreview.innerHTML = `<div>${content}</div>`
    urlInput.value = url
    imageInput.value = image
    updateImagePreview(image)
    tagInput.value = tag
    weightInput.value = Weight
  })

  const loginContainer = wrapper.querySelector('#edit-login-container')
  const cleanupLogin = renderLoginView(loginContainer, app)

  return () => {
    if (cleanupLogin) cleanupLogin()
  }
}
