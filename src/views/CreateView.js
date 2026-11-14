import firebase from 'firebase/compat/app'
import 'firebase/compat/firestore'

export function renderCreateView(container, app, params = {}) {
  const pageId = params.id || ''
  const wrapper = document.createElement('div')
  wrapper.className = 'about'

  wrapper.innerHTML = `
    <div class="card edit-card">
      <div class="card-title">
        <h2>Edit Page: <span id="create-heading-title">loading...</span></h2>
      </div>
      <div class="card-text">
        <label class="form-field">
          <span>Title</span>
          <input type="text" id="create-title" value="loading..." />
        </label>

        <label class="form-field">
          <span>Content</span>
          <textarea id="create-content" rows="6">loading...</textarea>
        </label>

        <div id="create-content-preview" class="content-preview"><div>loading...</div></div>
        <br />

        <label class="form-field">
          <span>url</span>
          <input type="text" id="create-url" value="" />
        </label>

        <label class="form-field">
          <span>image</span>
          <input type="text" id="create-image" value="" />
        </label>

        <label class="form-field">
          <span>tags</span>
          <input type="text" id="create-tag" value="" />
        </label>

        <label class="form-field">
          <span>Weight</span>
          <input type="number" id="create-weight" value="0" />
        </label>
      </div>
      <div class="card-actions">
        <button type="button" id="btn-create-save" class="btn btn-primary">Save</button>
      </div>
    </div>
  `

  container.appendChild(wrapper)

  const headingTitle = wrapper.querySelector('#create-heading-title')
  const titleInput = wrapper.querySelector('#create-title')
  const contentInput = wrapper.querySelector('#create-content')
  const contentPreview = wrapper.querySelector('#create-content-preview')
  const urlInput = wrapper.querySelector('#create-url')
  const imageInput = wrapper.querySelector('#create-image')
  const tagInput = wrapper.querySelector('#create-tag')
  const weightInput = wrapper.querySelector('#create-weight')

  titleInput.addEventListener('input', () => {
    headingTitle.textContent = titleInput.value
  })

  contentInput.addEventListener('input', () => {
    contentPreview.innerHTML = `<div>${contentInput.value}</div>`
  })

  wrapper.querySelector('#btn-create-save').addEventListener('click', () => {
    console.log('saving...')
    const payload = {
      title: titleInput.value,
      content: contentInput.value,
      url: urlInput.value,
      image: imageInput.value,
      tag: tagInput.value,
      Weight: Number(weightInput.value),
      published: true
    }
    const collection = firebase.firestore().collection('anywhere')
    if (pageId) {
      collection.doc(pageId).set(payload)
    } else {
      collection.add(payload)
    }
  })

  if (pageId) {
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
      tagInput.value = tag
      weightInput.value = Weight
    })
  }
}
