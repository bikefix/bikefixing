export function renderAboutView(container, app, params = {}) {
  const pageId = params.id || ''
  const wrapper = document.createElement('div')
  wrapper.className = 'about'

  wrapper.innerHTML = `
    <h1>This is an edit page for id: ${pageId}</h1>
    <div class="card edit-card">
      <div class="card-title">
        <h2>Edit Page</h2>
      </div>
      <div class="card-text">
        <label class="form-field">
          <span>Title</span>
          <input type="text" id="about-title" value="loading..." />
        </label>
        <label class="form-field">
          <span>Content</span>
          <textarea id="about-content" rows="6">loading...</textarea>
        </label>
      </div>
      <div class="card-actions">
        <button type="button" id="btn-about-save" class="btn btn-primary">Save</button>
      </div>
    </div>
  `

  container.appendChild(wrapper)

  const titleInput = wrapper.querySelector('#about-title')
  const contentInput = wrapper.querySelector('#about-content')

  wrapper.querySelector('#btn-about-save').addEventListener('click', () => {
    console.log('saving...')
  })

  if (pageId) {
    app.getData((data) => {
      if (!data || !data[pageId]) return
      const { title = '', content = '' } = data[pageId]
      titleInput.value = title
      contentInput.value = content
    })
  }
}
