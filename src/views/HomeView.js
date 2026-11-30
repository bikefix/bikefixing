import localFirst, {
  DEFAULT_SHOP_ID,
  decodeGeohashBounds,
  getDistanceBetweenGeohashesKm
} from '../localFirst.js'
import { renderSafeMarkdown } from '../markdown.js'
import { slugToShopId, getShopBookingPath } from './viewUtils.js'

const DEFAULT_BIKEBOOK_URL = 'https://bikebook.co.uk/mechanic/bikefix/book'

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

export function renderHomeView(container, app, params = {}) {
  localFirst.loadState()

  // Allow deep-linking to a specific bike shop via /shop/:shopSlug or ?shop=<shopId>&pk=<publicKey>
  const queryParams =
    typeof window !== 'undefined' && window.location && window.location.search
      ? new URLSearchParams(window.location.search)
      : null
  const queryShop = queryParams?.get('shop') || ''
  const queryPk = queryParams?.get('pk') || ''
  const routeShopId = params && params.shopSlug ? slugToShopId(params.shopSlug) : ''
  const deepLinkedShopId = routeShopId || queryShop.trim()
  if (deepLinkedShopId) {
    const existingPk =
      queryPk.trim() ||
      (localFirst.getSelectedShopId() === deepLinkedShopId
        ? localFirst.getSelectedShopPublicKey()
        : '')
    localFirst.setSelectedShop(deepLinkedShopId, existingPk)
  }

  const viewEl = document.createElement('div')
  viewEl.className = 'home-view'

  const gridEl = document.createElement('div')
  gridEl.className = 'page-grid px-6'
  viewEl.appendChild(gridEl)

  const bookWrap = document.createElement('div')
  bookWrap.className = 'book-in-container'
  const bookBtn = document.createElement('a')
  bookBtn.href = DEFAULT_BIKEBOOK_URL
  bookBtn.className = 'btn btn-primary book-in-btn'
  bookBtn.setAttribute('data-testid', 'home-book-in-btn')
  bookBtn.textContent = 'book in'
  bookWrap.appendChild(bookBtn)
  viewEl.appendChild(bookWrap)

  function updateBookInLink() {
    const activeShopId = localFirst.getSelectedShopId()
    if (activeShopId) {
      bookBtn.href = getShopBookingPath(activeShopId)
    } else {
      bookBtn.href = DEFAULT_BIKEBOOK_URL
    }
  }
  updateBookInLink()

  const shopBarEl = document.createElement('div')
  shopBarEl.className = 'customer-shop-bar'
  shopBarEl.setAttribute('data-testid', 'customer-shop-selector-bar')
  viewEl.appendChild(shopBarEl)

  const locPanelEl = document.createElement('div')
  locPanelEl.className = 'customer-shop-map-wrap'
  locPanelEl.setAttribute('data-testid', 'customer-location-panel')
  locPanelEl.style.display = 'none'
  viewEl.appendChild(locPanelEl)

  const shopMapWrapEl = document.createElement('div')
  shopMapWrapEl.className = 'customer-shop-map-wrap'
  shopMapWrapEl.setAttribute('data-testid', 'customer-shop-map-wrap')
  shopMapWrapEl.style.display = 'none'
  viewEl.appendChild(shopMapWrapEl)

  container.appendChild(viewEl)

  let globalPages = {}
  let remoteShopPages = []
  let remotePublicShops = []
  let showShopMap = false
  let showLocationPanel = false
  let locationStatusMsg = ''
  let autoDownloadedThisVisit = false
  let leafletMap = null

  // If the customer opted in to updating their location on every visit, refresh via geolocation
  const initialCustomerLoc = localFirst.getCustomerLocation()
  if (initialCustomerLoc.autoUpdateOnVisit) {
    localFirst.requestBrowserCustomerLocation().catch(() => {})
  }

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
        openingHours: b.openingHours || existing?.openingHours || '',
        phone: b.phone || existing?.phone || '',
        publicKey: b.ownerPublicKey || b.publicKey || existing?.publicKey || '',
        verifiedShop: Boolean(b.verifiedShop) || Number(b.verifiedCustomerCount || 0) >= 3,
        verifiedCustomerCount: Number(b.verifiedCustomerCount || 0) || 0,
        pageCount: Array.isArray(b.pages) ? b.pages.length : existing?.pageCount || 0,
        publicPartCount: Array.isArray(b.publicParts)
          ? b.publicParts.filter((p) => p && p.customerSelectable !== false).length
          : 0,
        _bundle: b
      })
    })
    const custLoc = localFirst.getCustomerLocation()
    const list = Array.from(byId.values()).map((s) => {
      const distanceKm =
        custLoc.geohash && s.geohash
          ? Math.round(getDistanceBetweenGeohashesKm(custLoc.geohash, s.geohash) * 10) / 10
          : null
      return { ...s, distanceKm: Number.isFinite(distanceKm) ? distanceKm : null }
    })
    return list.sort((a, b) => {
      if (a.distanceKm !== null && b.distanceKm !== null && a.distanceKm !== b.distanceKm) {
        return a.distanceKm - b.distanceKm
      }
      if (a.distanceKm !== null && b.distanceKm === null) return -1
      if (a.distanceKm === null && b.distanceKm !== null) return 1
      return a.shopName.localeCompare(b.shopName)
    })
  }

  function selectShop(shop) {
    if (!shop || !shop.shopId) {
      localFirst.setSelectedShop('')
      return
    }
    if (!localFirst.hasCustomerMenu(shop)) {
      return
    }
    showShopMap = false
    const meta = {
      shopId: shop.shopId,
      shopName: shop.shopName || '',
      openingHours: shop.openingHours || '',
      phone: shop.phone || '',
      geohash: shop.geohash || '',
      verifiedShop: Boolean(shop.verifiedShop),
      verifiedCustomerCount: Number(shop.verifiedCustomerCount || 0) || 0
    }
    if (shop._bundle && shop._bundle.signature) {
      localFirst.applyPublicShopBundleForCustomer(shop._bundle).catch(() => {
        localFirst.setSelectedShop(shop.shopId, shop.publicKey || '', getAllExtraPages(), meta)
      })
    } else {
      localFirst.setSelectedShop(shop.shopId, shop.publicKey || '', getAllExtraPages(), meta)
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
    const mappedShops = shops.filter((s) => localFirst.isShopEligibleForPublicMap(s))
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
      const hoursText = shop.openingHours ? ` · ${shop.openingHours}` : ''
      const partsText = shop.publicPartCount > 0 ? ` · ${shop.publicPartCount} menu items` : ''
      const isShopVerified = Boolean(shop.verifiedShop || Number(shop.verifiedCustomerCount || 0) >= 3)
      const verifiedPinText = isShopVerified ? ' · ✓ Verified' : ''
      btn.textContent = `📍 ${shop.shopName} (${shop.geohash})${hoursText}${partsText}${verifiedPinText}`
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
            const tooltipParts = [shop.shopName]
            if (shop.verifiedShop || Number(shop.verifiedCustomerCount || 0) >= 3) {
              tooltipParts.push('✓ Verified')
            }
            if (shop.openingHours) tooltipParts.push(shop.openingHours)
            if (shop.publicPartCount > 0) tooltipParts.push(`${shop.publicPartCount} menu items`)
            marker.bindTooltip(tooltipParts.join(' · '))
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

  function renderCustomerLocationPanel() {
    if (!showLocationPanel) {
      locPanelEl.style.display = 'none'
      locPanelEl.innerHTML = ''
      return
    }
    const loc = localFirst.getCustomerLocation()
    const nearby = loc.geohash ? localFirst.findLocalBikeShops(remotePublicShops) : []
    locPanelEl.style.display = ''
    locPanelEl.innerHTML = `
      <div class="job-card-header" style="margin-bottom: 8px;">
        <strong>&#128205; Your Location (Customer)</strong>
        <button type="button" id="btn-close-customer-loc" class="btn btn-text btn-sm">Close</button>
      </div>
      <div class="form-row-3" style="margin-bottom: 8px;">
        <label class="form-field">
          <span>Your 8-Char Geohash</span>
          <input
            type="text"
            id="input-customer-geohash"
            data-testid="input-customer-geohash"
            placeholder="e.g. gcpvj0du"
            value="${loc.geohash || ''}"
          />
        </label>
        <label class="form-field">
          <span>Local Radius</span>
          <select id="select-customer-radius" data-testid="select-customer-radius" class="form-select">
            ${[5, 15, 30, 50]
              .map(
                (km) =>
                  `<option value="${km}" ${loc.radiusKm === km ? 'selected' : ''}>${km} km</option>`
              )
              .join('')}
          </select>
        </label>
        <div class="form-field" style="justify-content: flex-end;">
          <button type="button" id="btn-update-customer-geo" data-testid="btn-update-customer-geo" class="btn btn-secondary btn-sm">
            Use My GPS
          </button>
        </div>
      </div>
      <div class="role-toggle-row" style="margin-bottom: 8px; flex-wrap: wrap; gap: 10px;">
        <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; cursor:pointer;">
          <input type="checkbox" id="toggle-customer-auto-locate" data-testid="toggle-customer-auto-locate" ${loc.autoUpdateOnVisit ? 'checked' : ''} />
          <span>Update my location on every visit</span>
        </label>
        <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; cursor:pointer;">
          <input type="checkbox" id="toggle-customer-auto-download" data-testid="toggle-customer-auto-download" ${loc.autoDownloadNearby ? 'checked' : ''} />
          <span>Auto-download nearby shops&rsquo; public content</span>
        </label>
      </div>
      <div class="role-toggle-row" style="gap: 8px; flex-wrap: wrap;">
        <button type="button" id="btn-save-customer-loc" data-testid="btn-save-customer-loc" class="btn btn-secondary btn-sm">
          Save Location
        </button>
        <button type="button" id="btn-download-local-shops" data-testid="btn-download-local-shops" class="btn btn-primary btn-sm">
          Download Local Shops (${nearby.length})
        </button>
        ${locationStatusMsg ? `<span class="panel-hint" style="margin:0;">${locationStatusMsg}</span>` : ''}
      </div>
    `

    locPanelEl.querySelector('#btn-close-customer-loc')?.addEventListener('click', () => {
      showLocationPanel = false
      renderShopSelectorBar()
    })

    locPanelEl.querySelector('#btn-save-customer-loc')?.addEventListener('click', () => {
      const gh = locPanelEl.querySelector('#input-customer-geohash')?.value.trim() || ''
      const radiusKm = Number(locPanelEl.querySelector('#select-customer-radius')?.value || 15)
      localFirst.setCustomerLocation({ geohash: gh, radiusKm })
      locationStatusMsg = gh ? `Location set to ${gh} (${radiusKm} km).` : 'Location cleared.'
      renderShopSelectorBar()
    })

    locPanelEl.querySelector('#btn-update-customer-geo')?.addEventListener('click', () => {
      locationStatusMsg = 'Finding your location...'
      renderCustomerLocationPanel()
      localFirst
        .requestBrowserCustomerLocation()
        .then((updated) => {
          locationStatusMsg = `Updated location to ${updated.geohash}.`
          renderShopSelectorBar()
        })
        .catch((err) => {
          locationStatusMsg = err.message || 'Location unavailable.'
          renderCustomerLocationPanel()
        })
    })

    locPanelEl.querySelector('#toggle-customer-auto-locate')?.addEventListener('change', (e) => {
      localFirst.setCustomerLocation({ autoUpdateOnVisit: Boolean(e.target.checked) })
    })

    locPanelEl.querySelector('#toggle-customer-auto-download')?.addEventListener('change', (e) => {
      const enabled = Boolean(e.target.checked)
      localFirst.setCustomerLocation({ autoDownloadNearby: enabled })
      if (enabled && remotePublicShops.length > 0) {
        localFirst.downloadLocalShopsPublicContent(remotePublicShops).then((res) => {
          locationStatusMsg = `Downloaded ${res.downloadedShops.length} local shop(s).`
          renderShopSelectorBar()
        })
      }
    })

    locPanelEl.querySelector('#btn-download-local-shops')?.addEventListener('click', () => {
      const gh = locPanelEl.querySelector('#input-customer-geohash')?.value.trim() || ''
      const radiusKm = Number(locPanelEl.querySelector('#select-customer-radius')?.value || 15)
      if (gh) localFirst.setCustomerLocation({ geohash: gh, radiusKm })
      localFirst.downloadLocalShopsPublicContent(remotePublicShops, { geohash: gh, radiusKm }).then(
        (res) => {
          locationStatusMsg = `Downloaded verified public content from ${res.downloadedShops.length} local shop(s) (${res.pagesCount} page(s), ${res.partsCount} part(s)).`
          renderShopSelectorBar()
        }
      )
    })
  }

  function renderShopSelectorBar() {
    const allShops = getMergedAvailableShops()
    // Customers may only select bike shops that have a Customer Menu (and, for public bundles, map eligibility)
    const shops = allShops.filter(
      (s) =>
        localFirst.hasCustomerMenu(s) &&
        (s._bundle ? localFirst.isShopEligibleForPublicMap(s) : true)
    )
    const selectedShopId = localFirst.getSelectedShopId()
    const custLoc = localFirst.getCustomerLocation()

    shopBarEl.style.display = ''
    shopBarEl.innerHTML = ''

    const locBtn = document.createElement('button')
    locBtn.type = 'button'
    locBtn.id = 'btn-toggle-customer-location'
    locBtn.className = showLocationPanel ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
    locBtn.setAttribute('data-testid', 'btn-toggle-customer-location')
    locBtn.textContent = custLoc.geohash ? `📍 ${custLoc.geohash}` : '📍 Location'
    locBtn.addEventListener('click', () => {
      showLocationPanel = !showLocationPanel
      renderShopSelectorBar()
    })
    shopBarEl.appendChild(locBtn)

    // If a bike shop is already selected, hide the "Select Bike Shop" dropdown & map picker
    // (the persistent footer shows the selected shop with an × button to clear/switch it)
    if (!selectedShopId && shops.length > 0) {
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
        opt.textContent =
          shop.distanceKm !== null ? `${shop.shopName} (${shop.distanceKm} km)` : shop.shopName
        select.appendChild(opt)
      })

      select.addEventListener('change', () => {
        const chosen = shops.find((s) => s.shopId === select.value)
        selectShop(chosen || null)
      })

      label.appendChild(select)
      shopBarEl.appendChild(label)

      const hasMappedShops = shops.some((s) => localFirst.isShopEligibleForPublicMap(s))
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
    }

    if (selectedShopId) {
      const activeShop =
        shops.find((s) => s.shopId === selectedShopId) ||
        allShops.find((s) => s.shopId === selectedShopId)
      if (activeShop) {
        const badge = document.createElement('span')
        const isChatVerified =
          Boolean(activeShop.verifiedShop) || Number(activeShop.verifiedCustomerCount || 0) >= 3
        badge.className = isChatVerified ? 'shared-badge' : 'local-badge'
        badge.setAttribute('data-testid', 'selected-shop-indicator')
        const hasPk = Boolean(localFirst.getSelectedShopPublicKey())
        const hoursSuffix = activeShop.openingHours ? ` · ${activeShop.openingHours}` : ''
        badge.textContent = isChatVerified
          ? `✓ Verified: ${activeShop.shopName}${hoursSuffix}`
          : hasPk
            ? `${activeShop.shopName}${hoursSuffix}`
            : `Showing ${activeShop.shopName}${hoursSuffix} content`
        shopBarEl.appendChild(badge)
      }
    }

    renderCustomerLocationPanel()
    renderShopMap(selectedShopId ? [] : shops)
  }

  function renderPages() {
    updateBookInLink()
    renderShopSelectorBar()

    const pages = globalPages && typeof globalPages === 'object' ? globalPages : {}
    const path =
      params && params.shopSlug
        ? params.pageSlug
          ? `/${String(params.pageSlug).replace(/^\/+/, '')}`
          : '/'
        : (typeof window !== 'undefined' && window.location && window.location.pathname) || '/'
    const urls = Object.keys(pages).map((p) => pages[p]?.url)

    const matchedGlobal = Object.keys(pages)
      .filter((k) => pages[k] && pages[k].published !== false && urlMatchesPath(pages[k]?.url, path))
      .map((k) => ({ ...pages[k], id: k, _isShopPage: false }))

    const selectedShopId = localFirst.getSelectedShopId()
    const extraPages = getAllExtraPages()
    let activeShopIdForPages = selectedShopId
    let matchedShop = []
    if (activeShopIdForPages) {
      matchedShop = localFirst
        .getVerifiedShopPages(activeShopIdForPages, extraPages)
        .filter((sp) => urlMatchesPath(sp.url, path))
        .map((sp) => ({ ...sp, _isShopPage: true }))
    } else {
      // Transition to the new shop data: if default shop "Bikefix" (shop_bikefix) has published
      // pages in shop_public, display Bikefix's verified shop pages by default!
      const defaultBikefixBundle = remotePublicShops.find(
        (b) => b && b.shopId === DEFAULT_SHOP_ID && Array.isArray(b.pages) && b.pages.length > 0
      )
      const defaultBikefixPages = defaultBikefixBundle
        ? defaultBikefixBundle.pages.filter((sp) => sp && sp.published !== false)
        : localFirst.getShopPages(DEFAULT_SHOP_ID)
      if (defaultBikefixPages.length > 0) {
        activeShopIdForPages = DEFAULT_SHOP_ID
        matchedShop = defaultBikefixPages
          .filter((sp) => urlMatchesPath(sp.url, path))
          .map((sp) => ({
            ...sp,
            shopName: sp.shopName || defaultBikefixBundle?.shopName || 'Bikefix',
            _isShopPage: true
          }))
      }
    }

    // Avoid duplicating legacy `anywhere` pages that have already been imported into the active shop
    const importedSourceIds = new Set(
      matchedShop.map((sp) => String(sp.sourcePageId || '').trim()).filter(Boolean)
    )
    const importedTitleKeys = new Set(
      matchedShop.map((sp) => `${normalizePageUrl(sp.url)}|${String(sp.title || '').trim().toLowerCase()}`)
    )
    const filteredGlobal = matchedGlobal.filter((gp) => {
      if (importedSourceIds.has(String(gp.id || '').trim())) return false
      const key = `${normalizePageUrl(gp.url)}|${String(gp.title || '').trim().toLowerCase()}`
      if (importedTitleKeys.has(key)) return false
      return true
    })

    const matchedPages = [...filteredGlobal, ...matchedShop]
      .sort((a, b) => +(a.Weight || 0) - +(b.Weight || 0))
      .map((p) => {
        const rawContent = p.content || ''
        if (p._isShopPage) {
          // Bike shop content is ALWAYS rendered through XSS-safe Markdown (raw HTML escaped)
          return { ...p, html: renderSafeMarkdown(rawContent) }
        }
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

      const isBikeShopOwner = localFirst.state?.role === 'shop'
      const isOwnShopPage =
        page._isShopPage && page.shopId && page.shopId === localFirst.getActiveShopId()
      if (isBikeShopOwner && (!page._isShopPage || isOwnShopPage)) {
        const actionsEl = document.createElement('div')
        actionsEl.className = 'card-actions'
        const editLink = document.createElement('a')
        editLink.href = `/edit/${page.id}`
        editLink.className = 'btn btn-primary mx-auto'
        editLink.setAttribute('data-testid', `btn-edit-page-${page.id}`)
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
          const curSelectedId = localFirst.getSelectedShopId()
          if (curSelectedId) {
            const matched = remotePublicShops.find((s) => s && s.shopId === curSelectedId)
            const curInfo = localFirst.getSelectedShopInfo()
            if (matched && !localFirst.hasCustomerMenu(matched)) {
              localFirst.setSelectedShop('')
            } else if (
              matched &&
              ((matched.shopName && curInfo?.shopName !== matched.shopName) ||
                (matched.openingHours && !curInfo?.openingHours) ||
                (matched.phone && !curInfo?.phone) ||
                Boolean(matched.verifiedShop) !== Boolean(curInfo?.verifiedShop) ||
                (Number(matched.verifiedCustomerCount || 0) || 0) !==
                  (Number(curInfo?.verifiedCustomerCount || 0) || 0))
            ) {
              localFirst.setSelectedShop(
                matched.shopId,
                matched.ownerPublicKey || localFirst.getSelectedShopPublicKey(),
                getAllExtraPages(),
                {
                  shopId: matched.shopId,
                  shopName: matched.shopName || '',
                  openingHours: matched.openingHours || '',
                  phone: matched.phone || '',
                  geohash: matched.geohash || '',
                  verifiedShop: Boolean(matched.verifiedShop),
                  verifiedCustomerCount: Number(matched.verifiedCustomerCount || 0) || 0
                }
              )
            }
          }
          const loc = localFirst.getCustomerLocation()
          if (
            !autoDownloadedThisVisit &&
            loc.autoDownloadNearby &&
            loc.geohash &&
            remotePublicShops.length > 0
          ) {
            autoDownloadedThisVisit = true
            localFirst.downloadLocalShopsPublicContent(remotePublicShops).catch(() => {})
          }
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
