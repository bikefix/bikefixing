import localFirst, { decodeGeohashBounds } from '../localFirst.js'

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

function normalizePageUrl(u) {
  const s = String(u || '').trim()
  if (!s) return ''
  return s.startsWith('/') ? s : `/${s}`
}

function urlMatchesPath(pageUrl, path) {
  const norm = normalizePageUrl(pageUrl)
  return (
    norm === path ||
    pageUrl === path ||
    pageUrl === '/' + path ||
    (norm === '/home' && path === '/')
  )
}

export function renderHomeView(container, app) {
  localFirst.loadState()

  // Allow deep-linking to a specific bike shop via ?shop=<shopId>&pk=<publicKey>
  if (typeof window !== 'undefined' && window.location && window.location.search) {
    const sp = new URLSearchParams(window.location.search)
    const queryShop = sp.get('shop')
    const queryPk = sp.get('pk') || ''
    if (queryShop && queryShop.trim()) {
      localFirst.setSelectedShop(queryShop.trim(), queryPk.trim())
    }
  }

  const viewEl = document.createElement('div')
  viewEl.className = 'home-view'

  const shopBarEl = document.createElement('div')
  shopBarEl.className = 'customer-shop-bar'
  shopBarEl.setAttribute('data-testid', 'customer-shop-selector-bar')
  viewEl.appendChild(shopBarEl)

  const shopMapWrapEl = document.createElement('div')
  shopMapWrapEl.className = 'customer-shop-map-wrap'
  shopMapWrapEl.setAttribute('data-testid', 'customer-shop-map-wrap')
  shopMapWrapEl.style.display = 'none'
  viewEl.appendChild(shopMapWrapEl)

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

  let globalPages = {}
  let remoteShopPages = []
  let remotePublicShops = []
  let showShopMap = false
  let leafletMap = null

  function getAllExtraPages() {
    const fromBundles = []
    remotePublicShops.forEach((b) => {
      if (b && Array.isArray(b.pages)) {
        b.pages.forEach((p) => fromBundles.push(p))
      }
    })
    return [...remoteShopPages, ...fromBundles]
  }

  function getMergedAvailableShops() {
    const base = localFirst.getAvailableShops(getAllExtraPages())
    const byId = new Map(base.map((s) => [s.shopId, { ...s }]))
    remotePublicShops.forEach((b) => {
      if (!b || !b.shopId) return
      const existing = byId.get(b.shopId)
      byId.set(b.shopId, {
        shopId: b.shopId,
        shopName: b.shopName || existing?.shopName || b.shopId,
        geohash: b.geohash || existing?.geohash || '',
        publicKey: b.ownerPublicKey || b.publicKey || existing?.publicKey || '',
        pageCount: Array.isArray(b.pages) ? b.pages.length : existing?.pageCount || 0,
        _bundle: b
      })
    })
    return Array.from(byId.values()).sort((a, b) => a.shopName.localeCompare(b.shopName))
  }

  function selectShop(shop) {
    if (!shop || !shop.shopId) {
      localFirst.setSelectedShop('')
      return
    }
    if (shop._bundle && shop._bundle.signature) {
      localFirst.applyPublicShopBundleForCustomer(shop._bundle).catch(() => {
        localFirst.setSelectedShop(shop.shopId, shop.publicKey || '', getAllExtraPages())
      })
    } else {
      localFirst.setSelectedShop(shop.shopId, shop.publicKey || '', getAllExtraPages())
    }
  }

  function destroyLeafletMap() {
    if (leafletMap) {
      try {
        leafletMap.remove()
      } catch {
        // ignore
      }
      leafletMap = null
    }
  }

  function renderShopMap(shops) {
    const mappedShops = shops.filter((s) => s.geohash && s.geohash.length >= 4)
    if (!showShopMap || mappedShops.length === 0) {
      destroyLeafletMap()
      shopMapWrapEl.style.display = 'none'
      shopMapWrapEl.innerHTML = ''
      return
    }

    const selectedShopId = localFirst.getSelectedShopId()
    shopMapWrapEl.style.display = ''
    destroyLeafletMap()
    shopMapWrapEl.innerHTML = ''

    const mapCanvas = document.createElement('div')
    mapCanvas.id = 'customer-shop-map'
    mapCanvas.setAttribute('data-testid', 'customer-shop-map')
    mapCanvas.className = 'customer-shop-map-canvas'
    shopMapWrapEl.appendChild(mapCanvas)

    const pinsList = document.createElement('div')
    pinsList.className = 'map-shop-pins-list'
    mappedShops.forEach((shop) => {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className =
        shop.shopId === selectedShopId ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
      btn.setAttribute('data-testid', `map-shop-pin-${shop.shopId}`)
      btn.textContent = `📍 ${shop.shopName} (${shop.geohash})`
      btn.addEventListener('click', () => {
        selectShop(shop)
      })
      pinsList.appendChild(btn)
    })
    shopMapWrapEl.appendChild(pinsList)

    // Load Leaflet interactively in real browser environments
    if (typeof window !== 'undefined' && !window.__VITEST__) {
      Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
        .then(([leafletMod]) => {
          const L = leafletMod.default || leafletMod
          if (!L || !mapCanvas.isConnected) return
          const firstBounds = decodeGeohashBounds(mappedShops[0].geohash)
          leafletMap = L.map(mapCanvas).setView([firstBounds.lat, firstBounds.lng], 12)
          L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap contributors'
          }).addTo(leafletMap)

          const latLngs = []
          mappedShops.forEach((shop) => {
            const b = decodeGeohashBounds(shop.geohash)
            latLngs.push([b.lat, b.lng])
            const marker = L.circleMarker([b.lat, b.lng], {
              radius: shop.shopId === selectedShopId ? 10 : 8,
              color: shop.shopId === selectedShopId ? '#1b7f37' : '#2563eb',
              fillColor: shop.shopId === selectedShopId ? '#33b679' : '#3b82f6',
              fillOpacity: 0.85
            }).addTo(leafletMap)
            marker.bindTooltip(shop.shopName)
            marker.on('click', () => {
              selectShop(shop)
            })
          })
          if (latLngs.length > 1) {
            leafletMap.fitBounds(latLngs, { padding: [24, 24] })
          }
        })
        .catch(() => {
          // Fallback to clickable pin buttons already rendered above
        })
    }
  }

  function renderShopSelectorBar() {
    const shops = getMergedAvailableShops()
    const selectedShopId = localFirst.getSelectedShopId()

    if (shops.length === 0) {
      shopBarEl.innerHTML = ''
      shopBarEl.style.display = 'none'
      renderShopMap([])
      return
    }

    shopBarEl.style.display = ''
    shopBarEl.innerHTML = ''

    const label = document.createElement('label')
    label.className = 'customer-shop-label'
    const span = document.createElement('span')
    span.textContent = 'Bike Shop'
    label.appendChild(span)

    const select = document.createElement('select')
    select.id = 'customer-shop-select'
    select.className = 'form-select'
    select.setAttribute('data-testid', 'customer-shop-select')

    const defaultOpt = document.createElement('option')
    defaultOpt.value = ''
    defaultOpt.textContent = '-- Default Bikefix --'
    select.appendChild(defaultOpt)

    shops.forEach((shop) => {
      const opt = document.createElement('option')
      opt.value = shop.shopId
      opt.textContent = shop.shopName
      if (shop.shopId === selectedShopId) {
        opt.selected = true
      }
      select.appendChild(opt)
    })

    select.addEventListener('change', () => {
      const chosen = shops.find((s) => s.shopId === select.value)
      selectShop(chosen || null)
    })

    label.appendChild(select)
    shopBarEl.appendChild(label)

    const hasMappedShops = shops.some((s) => s.geohash && s.geohash.length >= 4)
    if (hasMappedShops) {
      const mapBtn = document.createElement('button')
      mapBtn.type = 'button'
      mapBtn.id = 'btn-toggle-shop-map'
      mapBtn.className = showShopMap ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
      mapBtn.setAttribute('data-testid', 'btn-toggle-shop-map')
      mapBtn.textContent = showShopMap ? 'Hide Map' : 'Map'
      mapBtn.addEventListener('click', () => {
        showShopMap = !showShopMap
        renderShopSelectorBar()
      })
      shopBarEl.appendChild(mapBtn)
    }

    const activeShop = shops.find((s) => s.shopId === selectedShopId)
    if (activeShop) {
      const badge = document.createElement('span')
      badge.className = 'shared-badge'
      badge.setAttribute('data-testid', 'selected-shop-indicator')
      const hasPk = Boolean(localFirst.getSelectedShopPublicKey())
      badge.textContent = hasPk
        ? `✓ Verified: ${activeShop.shopName}`
        : `Showing ${activeShop.shopName} content`
      shopBarEl.appendChild(badge)
    }

    renderShopMap(shops)
  }

  function renderPages() {
    renderShopSelectorBar()

    const pages = globalPages && typeof globalPages === 'object' ? globalPages : {}
    const path = (typeof window !== 'undefined' && window.location && window.location.pathname) || '/'
    const urls = Object.keys(pages).map((p) => pages[p]?.url)

    const matchedGlobal = Object.keys(pages)
      .filter((k) => urlMatchesPath(pages[k]?.url, path))
      .map((k) => ({ ...pages[k], id: k, _isShopPage: false }))

    const selectedShopId = localFirst.getSelectedShopId()
    const matchedShop = selectedShopId
      ? localFirst
          .getVerifiedShopPages(selectedShopId, getAllExtraPages())
          .filter((sp) => urlMatchesPath(sp.url, path))
          .map((sp) => ({ ...sp, _isShopPage: true }))
      : []

    const matchedPages = [...matchedGlobal, ...matchedShop]
      .sort((a, b) => +(a.Weight || 0) - +(b.Weight || 0))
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

    gridEl.innerHTML = ''

    matchedPages.forEach((page) => {
      const col = document.createElement('div')
      col.className = 'page-col'

      const card = document.createElement('article')
      card.className = page._isShopPage
        ? 'card card-text-variant shop-page-card'
        : 'card card-text-variant'
      if (page._isShopPage) {
        card.setAttribute('data-shop-page-id', page.id)
      }

      const anchor = document.createElement('a')
      anchor.name = page.title || ''
      card.appendChild(anchor)

      if (page.image || page.image512) {
        const img = document.createElement('img')
        img.className = 'card-img'
        const fullSrc = page.image || page.image512
        const medSrc = page.image512 || ''
        const isDataOrShopImg =
          page._isShopPage ||
          String(fullSrc).startsWith('data:') ||
          String(medSrc).startsWith('data:')

        const resolvedFull = isDataOrShopImg ? fullSrc : mdImg(fullSrc)
        const resolvedMed = medSrc || resolvedFull

        // Tier 1: tiny 20px blurry colour placeholder while loading
        const thumbUrl = page.imageThumb || (!isDataOrShopImg ? smImg(fullSrc) : '')
        if (thumbUrl) {
          img.style.backgroundImage = `url("${thumbUrl}")`
          img.style.backgroundSize = 'cover'
          img.style.backgroundPosition = 'center'
        }

        // Tier 2: load 512px version first; Tier 3: upgrade to 1024px only when displayed wider than 512px
        img.src = resolvedMed
        img.loading = 'lazy'
        img.decoding = 'async'
        img.alt = page.title || ''
        img.style.maxHeight = '300px'

        if (medSrc && resolvedFull && resolvedFull !== medSrc) {
          img.setAttribute('data-src-512', medSrc)
          img.setAttribute('data-src-1024', resolvedFull)
          const maybeUpgradeTo1024 = () => {
            if (img.getAttribute('data-upgraded-1024') === '1') return
            const rectW =
              typeof img.getBoundingClientRect === 'function'
                ? img.getBoundingClientRect().width
                : 0
            const cssW = img.clientWidth || rectW || 0
            if (cssW > 512) {
              img.setAttribute('data-upgraded-1024', '1')
              img.src = resolvedFull
            }
          }
          img.addEventListener('load', maybeUpgradeTo1024)
        }

        card.appendChild(img)
      }

      const titleEl = document.createElement('div')
      titleEl.className = 'card-title'
      titleEl.textContent = page.title || ''
      if (page._isShopPage && page.shopName) {
        const shopBadge = document.createElement('span')
        shopBadge.className = 'local-badge'
        shopBadge.setAttribute('data-testid', 'shop-page-badge')
        shopBadge.style.marginLeft = '8px'
        shopBadge.style.fontSize = '0.75rem'
        shopBadge.textContent = page.shopName
        titleEl.appendChild(shopBadge)
      }
      card.appendChild(titleEl)

      const textEl = document.createElement('div')
      textEl.className = 'card-text'
      textEl.innerHTML = `<div>${page.html}</div>`
      card.appendChild(textEl)

      if (app && app.user && !page._isShopPage) {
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

  renderPages()

  if (app && typeof app.getData === 'function') {
    app.getData((data) => {
      if (data && typeof data === 'object') {
        globalPages = data.pages || data
        renderPages()
      }
    })
  }

  const unsubRemoteShopPages =
    app && typeof app.getShopPages === 'function'
      ? app.getShopPages((pages) => {
          remoteShopPages = Array.isArray(pages) ? pages : []
          renderPages()
        })
      : null

  const unsubPublicShops =
    app && typeof app.getPublicShops === 'function'
      ? app.getPublicShops((shops) => {
          remotePublicShops = Array.isArray(shops) ? shops : []
          renderPages()
        })
      : null

  const unsubLocal = localFirst.subscribe(() => {
    renderPages()
  })

  return () => {
    destroyLeafletMap()
    unsubLocal()
    if (typeof unsubRemoteShopPages === 'function') unsubRemoteShopPages()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
  }
}
