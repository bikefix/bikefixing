function smImg(url) {
  const cleanUrl = url.replace('https://storage.googleapis.com/bikefix-248611.appspot.com/', '')
  return (
    'https://firebasestorage.googleapis.com/v0/b/bikefix-248611.appspot.com/o/' +
    cleanUrl
      .split('/')
      .join('%2F')
      .replace(/(?:[.])([^.]*)$/, '_20x20.$1?alt=media')
  )
}

function mdImg(url) {
  return url.replace(/(?:[.])([^.]*)$/, '_400x400.$1?alt=media')
}

export function renderHomeView(container, app) {
  const viewEl = document.createElement('div')
  viewEl.className = 'home-view'

  const gridEl = document.createElement('div')
  gridEl.className = 'page-grid px-6'
  viewEl.appendChild(gridEl)

  const bookWrap = document.createElement('div')
  bookWrap.className = 'book-in-container'
  const bookBtn = document.createElement('a')
  bookBtn.href = 'https://bikebook.co.uk/mechanic/bikefix/book'
  bookBtn.className = 'btn btn-primary book-in-btn'
  bookBtn.textContent = 'book in'
  bookWrap.appendChild(bookBtn)
  viewEl.appendChild(bookWrap)

  container.appendChild(viewEl)

  function setPages(pages) {
    if (!pages || typeof pages !== 'object') return
    const path = window.location.pathname || '/'
    const urls = Object.keys(pages).map((p) => pages[p]?.url)

    const matchedPages = Object.keys(pages)
      .filter((k) => {
        const pageUrl = pages[k]?.url
        return (
          pageUrl === path ||
          pageUrl === '/' + path ||
          (pageUrl === '/home' && path === '/')
        )
      })
      .map((k) => ({ ...pages[k], id: k }))
      .sort((a, b) => +a.Weight - +b.Weight)
      .map((p) => {
        const rawContent = p.content || ''
        const html = rawContent
          .split('<a href="/')
          .map((h, i) => {
            if (!i) return h
            const link = '/' + h.substring(0, h.indexOf('"'))
            if (urls.indexOf(link) === -1) {
              console.log('Missing link', link)
            }
            return h.replace('target="_blank"', '')
          })
          .join('<a href="/')
        return { ...p, html }
      })

    console.log(matchedPages)
    gridEl.innerHTML = ''

    matchedPages.forEach((page) => {
      const col = document.createElement('div')
      col.className = 'page-col'

      const card = document.createElement('article')
      card.className = 'card card-text-variant'

      const anchor = document.createElement('a')
      anchor.name = page.title || ''
      card.appendChild(anchor)

      if (page.image) {
        const img = document.createElement('img')
        img.className = 'card-img'
        img.src = mdImg(page.image)
        img.loading = 'lazy'
        img.decoding = 'async'
        img.alt = page.title || ''
        img.style.maxHeight = '300px'
        img.style.backgroundImage = `url("${smImg(page.image)}")`
        img.style.backgroundSize = 'cover'
        img.style.backgroundPosition = 'center'
        card.appendChild(img)
      }

      const titleEl = document.createElement('div')
      titleEl.className = 'card-title'
      titleEl.textContent = page.title || ''
      card.appendChild(titleEl)

      const textEl = document.createElement('div')
      textEl.className = 'card-text'
      textEl.innerHTML = `<div>${page.html}</div>`
      card.appendChild(textEl)

      if (app.user) {
        const actionsEl = document.createElement('div')
        actionsEl.className = 'card-actions'
        const editLink = document.createElement('a')
        editLink.href = `/edit/${page.id}`
        editLink.className = 'btn btn-primary mx-auto'
        editLink.textContent = 'edit'
        actionsEl.appendChild(editLink)
        card.appendChild(actionsEl)
      }

      col.appendChild(card)
      gridEl.appendChild(col)
    })
  }

  console.log(app.user)
  app.getData((data) => {
    setPages(data)
  })
}
