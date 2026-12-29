import localFirst, {
  decodeGeohashBounds,
  encodeGeohash,
  getDistanceBetweenGeohashesKm
} from '../localFirst.js'
import { deduplicateDirectoryShops } from '../core/geoPricing.js'
import { loadDirectoryShopsForGeohash, loadUkDirectoryShops } from '../core/ukDirectoryLookup.js'
import { escapeHtml, getShopBookingPath, navigateApp } from './viewUtils.js'
import { getDefaultMapCenter, getLocale, t, tn } from '../i18n/index.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput,
  formatGeohashAreaHint
} from '../postcodeLookup.js'
import {
  buildDirectoryShopPopupHtml,
  formatTelHref,
  getSafeExternalUrl,
  mergeDirectoryShopLists
} from './utils/directoryMapHelpers.js'

const MAX_DIRECTORY_LIST_ITEMS = 30

export function renderMapView(container, app) {
  localFirst.loadState()

  const viewEl = document.createElement('div')
  viewEl.className = 'map-view'
  viewEl.setAttribute('data-testid', 'map-view')

  const headerEl = document.createElement('div')
  headerEl.className = 'map-view-header'
  headerEl.innerHTML = `
    <h1 class="map-view-title">${escapeHtml(t('map.title'))}</h1>
    <p class="map-view-subtitle">${escapeHtml(t('map.subtitle'))}</p>
  `
  viewEl.appendChild(headerEl)

  const toolbarEl = document.createElement('div')
  toolbarEl.className = 'customer-shop-bar map-view-toolbar'
  toolbarEl.setAttribute('data-testid', 'map-view-toolbar')
  viewEl.appendChild(toolbarEl)

  const locPanelEl = document.createElement('div')
  locPanelEl.className = 'customer-shop-map-wrap'
  locPanelEl.setAttribute('data-testid', 'map-location-panel')
  locPanelEl.style.display = 'none'
  viewEl.appendChild(locPanelEl)

  const mapWrapEl = document.createElement('div')
  mapWrapEl.className = 'customer-shop-map-wrap map-view-canvas-wrap'
  viewEl.appendChild(mapWrapEl)

  const mapCanvasEl = document.createElement('div')
  mapCanvasEl.id = 'rider-shop-map-canvas'
  mapCanvasEl.className = 'rider-map-canvas'
  mapCanvasEl.setAttribute('data-testid', 'rider-shop-map-canvas')
  mapWrapEl.appendChild(mapCanvasEl)

  const summaryEl = document.createElement('p')
  summaryEl.className = 'panel-hint'
  summaryEl.setAttribute('data-testid', 'map-directory-summary')
  summaryEl.style.margin = '6px 0 0'
  mapWrapEl.appendChild(summaryEl)

  const resultsEl = document.createElement('div')
  resultsEl.className = 'map-view-results'
  viewEl.appendChild(resultsEl)

  container.appendChild(viewEl)

  let remotePublicShops = []
  let directoryShops = Array.isArray(app?.ukDirectoryShops) ? [...app.ukDirectoryShops] : []
  const loadedCellPrefixes = new Set(
    Array.isArray(app?.ukDirectoryShops) ? ['__preloaded__'] : []
  )
  let searchQuery = ''
  let showLocationPanel = false
  let locationStatusMsg = ''
  let leafletModRef = null
  let leafletMap = null
  let markersLayer = null
  let directoryPinsLayer = null
  let decodedDirPinsForClick = []
  let destroyed = false

  function getAnchorGeohash() {
    const custLoc = localFirst.getCustomerLocation()
    if (custLoc.geohash) return custLoc.geohash
    const fallback = getDefaultMapCenter(getLocale())
    return encodeGeohash(fallback.lat, fallback.lng, 8)
  }

  function loadDirectoryAround(geohash) {
    if (loadedCellPrefixes.has('__preloaded__')) return
    const clean = String(geohash || '').trim().toLowerCase()
    if (clean.length < 3) return
    const cellKey = clean.slice(0, 3)
    if (loadedCellPrefixes.has(cellKey)) return
    loadedCellPrefixes.add(cellKey)

    const loader =
      loadedCellPrefixes.size === 1
        ? loadUkDirectoryShops({ preloaded: app?.ukDirectoryShops, nearGeohash: clean })
        : loadDirectoryShopsForGeohash(clean)

    loader
      .then((incoming) => {
        if (destroyed || !Array.isArray(incoming) || incoming.length === 0) return
        const prevLen = directoryShops.length
        directoryShops = mergeDirectoryShopLists(directoryShops, incoming)
        if (directoryShops.length !== prevLen) {
          syncMapMarkers()
          renderResultsLists()
        }
      })
      .catch(() => {})
  }

  function getAllExtraPages() {
    const fromBundles = []
    remotePublicShops.forEach((b) => {
      if (b && Array.isArray(b.pages)) {
        b.pages.forEach((p) => fromBundles.push(p))
      }
    })
    return fromBundles
  }

  function getMergedActiveShops() {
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
        currency: b.currency || existing?.currency || '',
        publicKey: b.ownerPublicKey || b.publicKey || existing?.publicKey || '',
        bookingEncryptionPublicKey: String(
          b.bookingEncryptionPublicKey || existing?.bookingEncryptionPublicKey || ''
        ).trim(),
        instantBookingEnabled:
          b.instantBookingEnabled !== undefined
            ? Boolean(b.instantBookingEnabled)
            : Boolean(existing?.instantBookingEnabled),
        instantBookingSince:
          b.instantBookingSince !== undefined
            ? String(b.instantBookingSince || '').trim()
            : String(existing?.instantBookingSince || '').trim(),
        instantBookingUpdatedAt:
          Number(b.instantBookingUpdatedAt || 0) ||
          Number(existing?.instantBookingUpdatedAt || 0) ||
          0,
        verifiedShop: Boolean(b.verifiedShop) || Number(b.verifiedCustomerCount || 0) >= 3,
        verifiedCustomerCount: Number(b.verifiedCustomerCount || 0) || 0,
        pageCount: Array.isArray(b.pages) ? b.pages.length : existing?.pageCount || 0,
        publicParts: Array.isArray(b.publicParts) ? b.publicParts : existing?.publicParts || [],
        publicPartCount: Array.isArray(b.publicParts)
          ? b.publicParts.filter((p) => p && p.customerSelectable !== false).length
          : 0,
        _bundle: b
      })
    })
    const custLoc = localFirst.getCustomerLocation()
    return Array.from(byId.values())
      .filter(
        (s) =>
          localFirst.hasCustomerMenu(s) &&
          (s._bundle ? localFirst.isShopEligibleForPublicMap(s) : true)
      )
      .map((s) => {
        const distanceKm =
          custLoc.geohash && s.geohash
            ? Math.round(getDistanceBetweenGeohashesKm(custLoc.geohash, s.geohash) * 10) / 10
            : null
        return { ...s, distanceKm: Number.isFinite(distanceKm) ? distanceKm : null }
      })
      .sort((a, b) => {
        if (a.distanceKm !== null && b.distanceKm !== null && a.distanceKm !== b.distanceKm) {
          return a.distanceKm - b.distanceKm
        }
        if (a.distanceKm !== null && b.distanceKm === null) return -1
        if (a.distanceKm === null && b.distanceKm !== null) return 1
        return a.shopName.localeCompare(b.shopName)
      })
  }

  function getFilteredData() {
    const allActive = getMergedActiveShops()
    const dedupedDir = deduplicateDirectoryShops(directoryShops, allActive)
    const custLoc = localFirst.getCustomerLocation()
    const q = searchQuery.toLowerCase().trim()

    const activeShops = q
      ? allActive.filter((shop) => {
          const nameMatch = String(shop.shopName || '').toLowerCase().includes(q)
          const phoneMatch = String(shop.phone || '').toLowerCase().includes(q)
          const partsMatch = Array.isArray(shop.publicParts)
            ? shop.publicParts.some(
                (p) =>
                  p &&
                  [p.title, p.make, p.model, p.category, p.supplierPartNo, p.id]
                    .filter(Boolean)
                    .some((f) => String(f).toLowerCase().includes(q))
              )
            : false
          return nameMatch || phoneMatch || partsMatch
        })
      : allActive

    const dirWithDist = dedupedDir
      .filter((d) => {
        if (!q) return true
        return (
          String(d.name || '').toLowerCase().includes(q) ||
          String(d.phone || '').toLowerCase().includes(q) ||
          String(d.openingHours || '').toLowerCase().includes(q)
        )
      })
      .map((d) => {
        const dist =
          custLoc.geohash && d.geohash
            ? getDistanceBetweenGeohashesKm(custLoc.geohash, d.geohash)
            : null
        return {
          ...d,
          distanceKm: Number.isFinite(dist) ? Math.round(dist * 10) / 10 : null
        }
      })
      .sort((a, b) => {
        if (a.distanceKm !== null && b.distanceKm !== null && a.distanceKm !== b.distanceKm) {
          return a.distanceKm - b.distanceKm
        }
        if (a.distanceKm !== null && b.distanceKm === null) return -1
        if (a.distanceKm === null && b.distanceKm !== null) return 1
        return a.name.localeCompare(b.name)
      })

    return { activeShops, directoryPins: dirWithDist, allActive }
  }

  function applySelectedShop(shop) {
    if (!shop || !shop.shopId || localFirst.isWorkshopStaffRole()) return
    const meta = {
      shopId: shop.shopId,
      shopName: shop.shopName || '',
      openingHours: shop.openingHours || '',
      phone: shop.phone || '',
      ...(shop.currency || shop._bundle?.currency
        ? { currency: String(shop.currency || shop._bundle?.currency).trim().toUpperCase() }
        : {}),
      geohash: shop.geohash || '',
      bookingEncryptionPublicKey: String(
        shop.bookingEncryptionPublicKey || shop._bundle?.bookingEncryptionPublicKey || ''
      ).trim(),
      instantBookingEnabled: Boolean(
        shop.instantBookingEnabled || shop._bundle?.instantBookingEnabled
      ),
      instantBookingSince: String(
        shop.instantBookingSince || shop._bundle?.instantBookingSince || ''
      ).trim(),
      instantBookingUpdatedAt:
        Number(shop.instantBookingUpdatedAt || shop._bundle?.instantBookingUpdatedAt || 0) || 0,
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

  async function startShopChat(shop, triggerBtn = null) {
    if (!shop || !shop.shopId || localFirst.isWorkshopStaffRole()) return
    if (triggerBtn) triggerBtn.disabled = true
    try {
      if (shop._bundle && shop._bundle.signature) {
        await localFirst.applyPublicShopBundleForCustomer(shop._bundle).catch(() => {})
      }
      const res = await localFirst.startDirectChatWithShop(shop)
      if (res && res.conversation) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app?.route || {} }))
        }
        navigateApp(app, `/chat/${encodeURIComponent(res.conversation.id)}`)
      }
    } catch (err) {
      locationStatusMsg = err?.message || t('home.chat_open_error')
      showLocationPanel = true
      renderLocationPanel()
    } finally {
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false
    }
  }

  function focusDirectoryShopOnMap(shop) {
    if (!shop?.geohash || !leafletMap || !leafletModRef) return
    const b = decodeGeohashBounds(shop.geohash)
    if (!b) return
    leafletMap.setView([b.lat, b.lng], Math.max(leafletMap.getZoom(), 14))
    leafletModRef
      .popup()
      .setLatLng([b.lat, b.lng])
      .setContent(buildDirectoryShopPopupHtml(shop))
      .openOn(leafletMap)
    mapCanvasEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }

  function focusActiveShopOnMap(shop) {
    if (!shop?.geohash || !leafletMap) return
    const b = decodeGeohashBounds(shop.geohash)
    if (!b) return
    leafletMap.setView([b.lat, b.lng], Math.max(leafletMap.getZoom(), 13))
    mapCanvasEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }

  function renderToolbar() {
    const custLoc = localFirst.getCustomerLocation()
    const locAreaHint =
      custLoc.locationLabel || (custLoc.geohash ? formatGeohashAreaHint(custLoc.geohash) : '')
    const locShortLabel = locAreaHint ? locAreaHint.split(' · ')[0] : custLoc.geohash

    let locBtn = toolbarEl.querySelector('[data-testid="map-location-btn"]')
    let searchInput = toolbarEl.querySelector('[data-testid="map-search-input"]')
    let gpsBtn = toolbarEl.querySelector('[data-testid="map-gps-btn"]')

    if (!locBtn) {
      locBtn = document.createElement('button')
      locBtn.type = 'button'
      locBtn.setAttribute('data-testid', 'map-location-btn')
      locBtn.addEventListener('click', () => {
        showLocationPanel = !showLocationPanel
        renderToolbar()
        renderLocationPanel()
      })
      toolbarEl.appendChild(locBtn)
    }
    locBtn.className = showLocationPanel ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
    locBtn.textContent = custLoc.geohash ? `📍 ${locShortLabel}` : `📍 ${t('common.location')}`
    locBtn.title = custLoc.geohash
      ? locAreaHint
        ? `${locAreaHint} (${custLoc.geohash})`
        : custLoc.geohash
      : t('common.location')

    if (!searchInput) {
      searchInput = document.createElement('input')
      searchInput.type = 'search'
      searchInput.id = 'rider-map-search-input'
      searchInput.className = 'jobs-search-input'
      searchInput.setAttribute('data-testid', 'map-search-input')
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value
        syncMapMarkers()
        renderResultsLists()
      })
      toolbarEl.appendChild(searchInput)
    }
    searchInput.placeholder = t('map.search_placeholder')
    if (searchInput.value !== searchQuery) searchInput.value = searchQuery

    if (!gpsBtn) {
      gpsBtn = document.createElement('button')
      gpsBtn.type = 'button'
      gpsBtn.className = 'btn btn-secondary btn-sm'
      gpsBtn.setAttribute('data-testid', 'map-gps-btn')
      gpsBtn.addEventListener('click', () => {
        locationStatusMsg = t('home.finding_location')
        localFirst
          .requestBrowserCustomerLocation()
          .then((res) => {
            if (destroyed || !res?.geohash) return
            locationStatusMsg = t('home.updated_location', { geohash: res.geohash })
            loadDirectoryAround(res.geohash)
            if (leafletMap && typeof leafletMap.setView === 'function') {
              leafletMap.setView([res.lat, res.lng], 12)
            }
            renderToolbar()
            renderLocationPanel()
            syncMapMarkers()
            renderResultsLists()
          })
          .catch((err) => {
            locationStatusMsg = err?.message || t('home.location_unavailable')
            showLocationPanel = true
            renderToolbar()
            renderLocationPanel()
          })
      })
      toolbarEl.appendChild(gpsBtn)
    }
    gpsBtn.textContent = `◎ ${t('home.use_my_gps')}`
  }

  function renderLocationPanel() {
    if (!showLocationPanel) {
      locPanelEl.style.display = 'none'
      locPanelEl.innerHTML = ''
      return
    }
    const loc = localFirst.getCustomerLocation()
    locPanelEl.style.display = ''
    locPanelEl.innerHTML = `
      <div class="job-card-header" style="margin-bottom: 8px;">
        <strong>&#128205; ${escapeHtml(t('home.your_location_heading'))}</strong>
        <button type="button" id="btn-close-map-loc" class="btn btn-text btn-sm">${escapeHtml(t('common.close'))}</button>
      </div>
      <div class="form-row-3" style="margin-bottom: 8px;">
        <label class="form-field">
          <span>${escapeHtml(t('home.postcode_or_area'))}</span>
          <input
            type="text"
            id="input-map-geohash"
            data-testid="input-map-geohash"
            placeholder="${escapeHtml(t('home.postcode_placeholder'))}"
            value="${escapeHtml(loc.geohash || '')}"
          />
        </label>
        <label class="form-field">
          <span>${escapeHtml(t('home.local_radius'))}</span>
          <select id="select-map-radius" class="form-select">
            ${[5, 15, 30, 50]
              .map(
                (km) =>
                  `<option value="${km}" ${loc.radiusKm === km ? 'selected' : ''}>${km} km</option>`
              )
              .join('')}
          </select>
        </label>
        <div class="form-field" style="justify-content: flex-end;">
          <button type="button" id="btn-save-map-loc" data-testid="btn-save-map-loc" class="btn btn-primary btn-sm">
            ${escapeHtml(t('home.save_location'))}
          </button>
        </div>
      </div>
      ${locationStatusMsg ? `<p class="panel-hint" style="margin:0;">${escapeHtml(locationStatusMsg)}</p>` : ''}
    `

    locPanelEl.querySelector('#btn-close-map-loc')?.addEventListener('click', () => {
      showLocationPanel = false
      renderToolbar()
      renderLocationPanel()
    })

    const applyResolvedLocation = (hash, label, radiusKm) => {
      localFirst.setCustomerLocation({ geohash: hash, locationLabel: label || '', radiusKm })
      loadDirectoryAround(hash)
      const b = decodeGeohashBounds(hash)
      if (b && leafletMap && typeof leafletMap.setView === 'function') {
        leafletMap.setView([b.lat, b.lng], 12)
      }
      renderToolbar()
      renderLocationPanel()
      syncMapMarkers()
      renderResultsLists()
    }

    locPanelEl.querySelector('#btn-save-map-loc')?.addEventListener('click', () => {
      const rawLoc = locPanelEl.querySelector('#input-map-geohash')?.value.trim() || ''
      const radiusKm = Number(locPanelEl.querySelector('#select-map-radius')?.value || 15)
      if (!rawLoc) {
        localFirst.setCustomerLocation({ geohash: '', locationLabel: '', radiusKm })
        locationStatusMsg = t('home.location_cleared')
        renderToolbar()
        renderLocationPanel()
        syncMapMarkers()
        renderResultsLists()
        return
      }
      if (isRawGeohashInput(rawLoc)) {
        const hint = formatGeohashAreaHint(rawLoc)
        locationStatusMsg = t('home.location_set', {
          label: hint ? `${hint} (${rawLoc})` : rawLoc,
          radius: radiusKm
        })
        applyResolvedLocation(rawLoc, hint || '', radiusKm)
        return
      }
      locationStatusMsg = t('home.location_looking_up', { query: rawLoc })
      renderLocationPanel()
      resolveLocationInput(rawLoc)
        .then((res) => {
          const hash = res?.geohash || resolveLocationSync(rawLoc)
          if (!hash) {
            locationStatusMsg = t('home.location_not_found_hint', { query: rawLoc })
            renderLocationPanel()
            return
          }
          locationStatusMsg = t('home.location_set', {
            label: res?.label || hash,
            radius: radiusKm
          })
          applyResolvedLocation(hash, res?.label || '', radiusKm)
        })
        .catch(() => {
          locationStatusMsg = t('home.location_not_found', { query: rawLoc })
          renderLocationPanel()
        })
    })
  }

  function syncMapMarkers() {
    const custLoc = localFirst.getCustomerLocation()
    if (custLoc.geohash) {
      mapCanvasEl.setAttribute('data-center-geohash', custLoc.geohash)
    } else {
      mapCanvasEl.removeAttribute('data-center-geohash')
    }

    const { activeShops, directoryPins } = getFilteredData()
    summaryEl.textContent = t('home.map_directory_summary', {
      activeCount: activeShops.length,
      dirCount: directoryPins.length
    })

    if (!leafletMap || !leafletModRef || !markersLayer || !directoryPinsLayer) return
    const L = leafletModRef
    markersLayer.clearLayers()
    directoryPinsLayer.clearLayers()

    if (custLoc.geohash) {
      const b = decodeGeohashBounds(custLoc.geohash)
      if (b) {
        L.circleMarker([b.lat, b.lng], {
          interactive: false,
          radius: 7,
          weight: 2,
          color: '#7c3aed',
          fillColor: '#a855f7',
          fillOpacity: 0.85
        }).addTo(markersLayer)
      }
    }

    const canvasRenderer = L.canvas({ padding: 0.5 })
    decodedDirPinsForClick = directoryPins.map((d) => {
      const b = decodeGeohashBounds(d.geohash)
      return {
        name: d.name,
        geohash: d.geohash,
        phone: d.phone || '',
        openingHours: d.openingHours || '',
        website: d.website || '',
        lat: b.lat,
        lng: b.lng
      }
    })
    decodedDirPinsForClick.forEach((d) => {
      L.circleMarker([d.lat, d.lng], {
        renderer: canvasRenderer,
        interactive: false,
        radius: 5,
        weight: 1,
        color: '#475569',
        fillColor: '#94a3b8',
        fillOpacity: 0.75
      }).addTo(directoryPinsLayer)
    })

    const selectedShopId = localFirst.getSelectedShopId()
    activeShops
      .filter((s) => localFirst.isShopEligibleForPublicMap(s))
      .forEach((shop) => {
        const b = decodeGeohashBounds(shop.geohash)
        if (!b) return
        const marker = L.circleMarker([b.lat, b.lng], {
          radius: shop.shopId === selectedShopId ? 10 : 8,
          color: shop.shopId === selectedShopId ? '#1b7f37' : '#2563eb',
          fillColor: shop.shopId === selectedShopId ? '#33b679' : '#3b82f6',
          fillOpacity: 0.9
        }).addTo(markersLayer)
        const tooltipParts = [shop.shopName]
        if (shop.verifiedShop || Number(shop.verifiedCustomerCount || 0) >= 3) {
          tooltipParts.push(`✓ ${t('home.verified')}`)
        }
        if (shop.openingHours) tooltipParts.push(shop.openingHours)
        if (shop.publicPartCount > 0) {
          tooltipParts.push(tn('home.menu_items_count', shop.publicPartCount))
        }
        marker.bindTooltip(tooltipParts.join(' · '))
        marker.on('click', () => {
          applySelectedShop(shop)
          navigateApp(app, '/')
        })
      })
  }

  function renderResultsLists() {
    const { activeShops, directoryPins } = getFilteredData()
    const selectedShopId = localFirst.getSelectedShopId()
    resultsEl.innerHTML = ''

    if (activeShops.length === 0 && directoryPins.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'panel-hint'
      empty.setAttribute('data-testid', 'map-empty-state')
      empty.textContent = t('map.no_shops_in_area')
      resultsEl.appendChild(empty)
      return
    }

    if (activeShops.length > 0) {
      const activeSection = document.createElement('section')
      activeSection.className = 'map-results-section'
      activeSection.setAttribute('data-testid', 'map-active-shops-list')

      const h2 = document.createElement('h2')
      h2.className = 'map-results-heading'
      h2.textContent = t('map.active_shops_heading', { count: activeShops.length })
      activeSection.appendChild(h2)

      const list = document.createElement('div')
      list.className = 'map-shop-cards'
      activeShops.forEach((shop) => {
        const card = document.createElement('div')
        card.className = 'map-shop-card map-shop-card-active'
        card.setAttribute('data-testid', `map-active-shop-${shop.shopId}`)

        const info = document.createElement('div')
        info.className = 'map-shop-card-info'
        const metaParts = []
        if (shop.distanceKm !== null) metaParts.push(`${shop.distanceKm} km`)
        if (shop.openingHours) metaParts.push(`🕒 ${shop.openingHours}`)
        if (shop.publicPartCount > 0) {
          metaParts.push(tn('home.menu_items_count', shop.publicPartCount))
        }
        if (shop.verifiedShop || Number(shop.verifiedCustomerCount || 0) >= 3) {
          metaParts.push(`✓ ${t('home.verified')}`)
        }
        if (shop.instantBookingEnabled) {
          metaParts.push(`⚡ ${t('home.instant_booking')}`)
        }
        const telHref = formatTelHref(shop.phone)
        info.innerHTML = `
          <div class="map-shop-card-name">${escapeHtml(shop.shopName)}</div>
          ${metaParts.length ? `<div class="map-shop-card-meta">${escapeHtml(metaParts.join(' · '))}</div>` : ''}
          ${
            shop.phone
              ? `<div class="map-shop-card-meta">${
                  telHref
                    ? `<a href="${escapeHtml(telHref)}" data-testid="map-active-phone">📞 ${escapeHtml(shop.phone)}</a>`
                    : `📞 ${escapeHtml(shop.phone)}`
                }</div>`
              : ''
          }
        `
        card.appendChild(info)

        const actions = document.createElement('div')
        actions.className = 'map-shop-card-actions'

        const viewBtn = document.createElement('button')
        viewBtn.type = 'button'
        viewBtn.className =
          shop.shopId === selectedShopId ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
        viewBtn.setAttribute('data-testid', `map-view-shop-${shop.shopId}`)
        viewBtn.textContent = t('map.view_shop')
        viewBtn.addEventListener('click', () => {
          applySelectedShop(shop)
          navigateApp(app, '/')
        })
        actions.appendChild(viewBtn)

        const bookBtn = document.createElement('button')
        bookBtn.type = 'button'
        bookBtn.className = 'btn btn-primary btn-sm'
        bookBtn.setAttribute('data-testid', `map-book-shop-${shop.shopId}`)
        bookBtn.textContent = t('map.book')
        bookBtn.addEventListener('click', () => {
          applySelectedShop(shop)
          navigateApp(app, getShopBookingPath(shop.shopId))
        })
        actions.appendChild(bookBtn)

        const chatBtn = document.createElement('button')
        chatBtn.type = 'button'
        chatBtn.className = 'btn btn-secondary btn-sm'
        chatBtn.setAttribute('data-testid', `map-chat-shop-${shop.shopId}`)
        chatBtn.textContent = `💬 ${t('common.chat')}`
        chatBtn.addEventListener('click', () => startShopChat(shop, chatBtn))
        actions.appendChild(chatBtn)

        if (shop.geohash) {
          const centerBtn = document.createElement('button')
          centerBtn.type = 'button'
          centerBtn.className = 'btn btn-text btn-sm'
          centerBtn.textContent = `⎋ ${t('home.map_center')}`
          centerBtn.addEventListener('click', () => focusActiveShopOnMap(shop))
          actions.appendChild(centerBtn)
        }

        card.appendChild(actions)
        list.appendChild(card)
      })
      activeSection.appendChild(list)
      resultsEl.appendChild(activeSection)
    }

    if (directoryPins.length > 0) {
      const dirSection = document.createElement('section')
      dirSection.className = 'map-results-section'
      dirSection.setAttribute('data-testid', 'map-directory-shops-list')

      const h2 = document.createElement('h2')
      h2.className = 'map-results-heading'
      h2.textContent = t('map.directory_shops_heading', { count: directoryPins.length })
      dirSection.appendChild(h2)

      const list = document.createElement('div')
      list.className = 'map-shop-cards'
      const visiblePins = directoryPins.slice(0, MAX_DIRECTORY_LIST_ITEMS)

      visiblePins.forEach((shop) => {
        const card = document.createElement('div')
        card.className = 'map-shop-card'
        card.setAttribute('data-testid', 'map-directory-shop-card')

        const info = document.createElement('div')
        info.className = 'map-shop-card-info'
        const metaParts = []
        if (shop.distanceKm !== null) metaParts.push(`${shop.distanceKm} km`)
        if (shop.openingHours) metaParts.push(`🕒 ${shop.openingHours}`)
        info.innerHTML = `
          <div class="map-shop-card-name">${escapeHtml(shop.name)}</div>
          ${metaParts.length ? `<div class="map-shop-card-meta">${escapeHtml(metaParts.join(' · '))}</div>` : ''}
        `
        card.appendChild(info)

        const actions = document.createElement('div')
        actions.className = 'map-shop-card-actions'

        const telHref = formatTelHref(shop.phone)
        if (shop.phone && telHref) {
          const callLink = document.createElement('a')
          callLink.href = telHref
          callLink.className = 'btn btn-secondary btn-sm'
          callLink.setAttribute('data-testid', 'map-dir-phone')
          callLink.setAttribute('aria-label', t('map.call_shop', { phone: shop.phone }))
          callLink.textContent = `📞 ${shop.phone}`
          actions.appendChild(callLink)
        } else if (shop.phone) {
          const phoneSpan = document.createElement('span')
          phoneSpan.className = 'map-shop-card-meta'
          phoneSpan.textContent = `📞 ${shop.phone}`
          actions.appendChild(phoneSpan)
        }

        const safeUrl = getSafeExternalUrl(shop.website)
        if (safeUrl) {
          const webLink = document.createElement('a')
          webLink.href = safeUrl
          webLink.target = '_blank'
          webLink.rel = 'noopener noreferrer'
          webLink.className = 'btn btn-text btn-sm'
          webLink.setAttribute('data-testid', 'map-dir-website')
          webLink.textContent = `🌐 ${t('home.directory_website')}`
          actions.appendChild(webLink)
        }

        if (shop.geohash) {
          const centerBtn = document.createElement('button')
          centerBtn.type = 'button'
          centerBtn.className = 'btn btn-text btn-sm'
          centerBtn.setAttribute('data-testid', 'map-dir-center')
          centerBtn.textContent = `⎋ ${t('home.map_center')}`
          centerBtn.addEventListener('click', () => focusDirectoryShopOnMap(shop))
          actions.appendChild(centerBtn)
        }

        card.appendChild(actions)
        list.appendChild(card)
      })
      dirSection.appendChild(list)

      if (directoryPins.length > MAX_DIRECTORY_LIST_ITEMS) {
        const capHint = document.createElement('p')
        capHint.className = 'panel-hint'
        capHint.style.marginTop = '8px'
        capHint.textContent = t('map.directory_showing_cap', {
          shown: MAX_DIRECTORY_LIST_ITEMS,
          total: directoryPins.length
        })
        dirSection.appendChild(capHint)
      }

      resultsEl.appendChild(dirSection)
    }
  }

  function initLeafletMap() {
    if (typeof window === 'undefined' || window.__VITEST__) return
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
      .then(([leafletMod]) => {
        const L = leafletMod.default || leafletMod
        if (!L || destroyed || !mapCanvasEl.isConnected) return
        leafletModRef = L

        const custLoc = localFirst.getCustomerLocation()
        const fallbackCenter = getDefaultMapCenter(getLocale())
        const centerBounds = custLoc.geohash
          ? decodeGeohashBounds(custLoc.geohash)
          : fallbackCenter
        const initialZoom = custLoc.geohash ? 12 : fallbackCenter.zoom || 6

        leafletMap = L.map(mapCanvasEl).setView([centerBounds.lat, centerBounds.lng], initialZoom)
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap contributors'
        }).addTo(leafletMap)

        directoryPinsLayer = L.layerGroup().addTo(leafletMap)
        markersLayer = L.layerGroup().addTo(leafletMap)

        leafletMap.on('click', (e) => {
          if (!e?.latlng || decodedDirPinsForClick.length === 0) return
          const clickPt = leafletMap.latLngToContainerPoint(e.latlng)
          let nearest = null
          let bestDist = 14
          for (const d of decodedDirPinsForClick) {
            const pt = leafletMap.latLngToContainerPoint([d.lat, d.lng])
            const pxDist = Math.hypot(pt.x - clickPt.x, pt.y - clickPt.y)
            if (pxDist < bestDist) {
              bestDist = pxDist
              nearest = d
            }
          }
          if (nearest) {
            L.popup()
              .setLatLng([nearest.lat, nearest.lng])
              .setContent(buildDirectoryShopPopupHtml(nearest))
              .openOn(leafletMap)
          }
        })

        leafletMap.on('moveend', () => {
          if (destroyed || !leafletMap) return
          const center = leafletMap.getCenter()
          if (!center) return
          const centerHash = encodeGeohash(center.lat, center.lng, 8)
          if (centerHash) loadDirectoryAround(centerHash)
        })

        syncMapMarkers()
      })
      .catch(() => {})
  }

  renderToolbar()
  renderLocationPanel()
  syncMapMarkers()
  renderResultsLists()
  loadDirectoryAround(getAnchorGeohash())
  initLeafletMap()

  const unsubPublicShops =
    app && typeof app.getPublicShops === 'function'
      ? app.getPublicShops((shops) => {
          remotePublicShops = Array.isArray(shops) ? shops : []
          syncMapMarkers()
          renderResultsLists()
        })
      : null

  const unsubLocal = localFirst.subscribe(() => {
    const custLoc = localFirst.getCustomerLocation()
    if (custLoc.geohash) loadDirectoryAround(custLoc.geohash)
    renderToolbar()
    syncMapMarkers()
    renderResultsLists()
  })

  return () => {
    destroyed = true
    if (leafletMap) {
      try {
        leafletMap.remove()
      } catch {
        // ignore
      }
      leafletMap = null
    }
    unsubLocal()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
  }
}
