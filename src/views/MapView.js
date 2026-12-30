import localFirst, {
  decodeGeohashBounds,
  encodeGeohash,
  getDistanceBetweenGeohashesKm
} from '../localFirst.js'
import { deduplicateDirectoryShops } from '../core/geoPricing.js'
import { loadDirectoryShopsForGeohash, loadUkDirectoryShops } from '../core/ukDirectoryLookup.js'
import { escapeHtml, getShopBookingPath, getShopStorefrontPath, navigateApp } from './viewUtils.js'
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
import riderNavigation from '../core/riderNavigation.js'
import riderPlacesStore from '../core/riderPlacesStore.js'
import { decodeNavGeohash, toNavGeohash } from '../core/navigationMath.js'

const MAX_DIRECTORY_LIST_ITEMS = 30

export function renderMapView(container, app) {
  localFirst.loadState()

  const viewEl = document.createElement('div')
  viewEl.className = 'map-view'
  viewEl.setAttribute('data-testid', 'map-view')

  const mapWrapEl = document.createElement('div')
  mapWrapEl.className = 'customer-shop-map-wrap map-view-canvas-wrap'
  viewEl.appendChild(mapWrapEl)

  const mapCanvasEl = document.createElement('div')
  mapCanvasEl.id = 'rider-shop-map-canvas'
  mapCanvasEl.className = 'rider-map-canvas'
  mapCanvasEl.setAttribute('data-testid', 'rider-shop-map-canvas')
  mapWrapEl.appendChild(mapCanvasEl)

  const waypointsBarEl = document.createElement('div')
  waypointsBarEl.className = 'map-nav-waypoints-bar'
  waypointsBarEl.setAttribute('data-testid', 'map-nav-waypoints-bar')
  waypointsBarEl.hidden = true
  mapWrapEl.appendChild(waypointsBarEl)

  const testNavPopupHostEl = document.createElement('div')
  testNavPopupHostEl.className = 'map-nav-popup-host'
  mapWrapEl.appendChild(testNavPopupHostEl)

  const placesRoutesPanelEl = document.createElement('section')
  placesRoutesPanelEl.className = 'map-places-routes-panel'
  placesRoutesPanelEl.setAttribute('data-testid', 'map-places-routes-panel')
  placesRoutesPanelEl.hidden = true
  viewEl.appendChild(placesRoutesPanelEl)

  const shopsSectionEl = document.createElement('section')
  shopsSectionEl.className = 'map-shops-section'
  shopsSectionEl.setAttribute('data-testid', 'map-shops-section')
  viewEl.appendChild(shopsSectionEl)

  const toolbarEl = document.createElement('div')
  toolbarEl.className = 'customer-shop-bar map-view-toolbar'
  toolbarEl.setAttribute('data-testid', 'map-view-toolbar')
  shopsSectionEl.appendChild(toolbarEl)

  const locPanelEl = document.createElement('div')
  locPanelEl.className = 'customer-shop-map-wrap'
  locPanelEl.setAttribute('data-testid', 'map-location-panel')
  locPanelEl.style.display = 'none'
  shopsSectionEl.appendChild(locPanelEl)

  const summaryEl = document.createElement('p')
  summaryEl.className = 'panel-hint'
  summaryEl.setAttribute('data-testid', 'map-directory-summary')
  summaryEl.style.margin = '6px 0 0'
  shopsSectionEl.appendChild(summaryEl)

  const resultsEl = document.createElement('div')
  resultsEl.className = 'map-view-results'
  shopsSectionEl.appendChild(resultsEl)

  container.appendChild(viewEl)

  let remotePublicShops = []
  let directoryShops = Array.isArray(app?.ukDirectoryShops) ? [...app.ukDirectoryShops] : []
  const loadedCellPrefixes = new Set(
    Array.isArray(app?.ukDirectoryShops) ? ['__preloaded__'] : []
  )
  let searchQuery = ''
  let showLocationPanel = false
  let locationStatusMsg = ''
  let autoDownloadedThisVisit = false
  let leafletModRef = null
  let leafletMap = null
  let markersLayer = null
  let directoryPinsLayer = null
  let savedPlacesLayer = null
  let waypointsLayer = null
  let decodedDirPinsForClick = []
  let placeEditorDraft = null
  let routeNameDraft = ''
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

  function cacheShopBundleForCustomer(shop) {
    if (!shop || !shop.shopId || localFirst.isWorkshopStaffRole()) return
    if (shop._bundle && shop._bundle.signature) {
      localFirst.applyPublicShopBundleForCustomer(shop._bundle).catch(() => {})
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
    const nearby = loc.geohash ? localFirst.findLocalBikeShops(remotePublicShops) : []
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
      <div class="role-toggle-row" style="margin-bottom: 8px; flex-wrap: wrap; gap: 10px;">
        <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; cursor:pointer;">
          <input type="checkbox" id="toggle-customer-auto-locate" data-testid="toggle-customer-auto-locate" ${loc.autoUpdateOnVisit ? 'checked' : ''} />
          <span>${escapeHtml(t('home.auto_locate_label'))}</span>
        </label>
        <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; cursor:pointer;">
          <input type="checkbox" id="toggle-customer-auto-download" data-testid="toggle-customer-auto-download" ${loc.autoDownloadNearby ? 'checked' : ''} />
          <span>${escapeHtml(t('home.auto_download_label'))}</span>
        </label>
      </div>
      <div class="role-toggle-row" style="gap: 8px; flex-wrap: wrap;">
        <button type="button" id="btn-download-local-shops" data-testid="btn-download-local-shops" class="btn btn-primary btn-sm">
          ${escapeHtml(t('home.download_local_shops', { count: nearby.length }))}
        </button>
        ${locationStatusMsg ? `<span class="panel-hint" style="margin:0;">${escapeHtml(locationStatusMsg)}</span>` : ''}
      </div>
    `

    locPanelEl.querySelector('#btn-close-map-loc')?.addEventListener('click', () => {
      showLocationPanel = false
      renderToolbar()
      renderLocationPanel()
    })

    locPanelEl.querySelector('#toggle-customer-auto-locate')?.addEventListener('change', (e) => {
      localFirst.setCustomerLocation({ autoUpdateOnVisit: Boolean(e.target.checked) })
    })

    locPanelEl.querySelector('#toggle-customer-auto-download')?.addEventListener('change', (e) => {
      const enabled = Boolean(e.target.checked)
      localFirst.setCustomerLocation({ autoDownloadNearby: enabled })
      if (enabled && remotePublicShops.length > 0) {
        localFirst.downloadLocalShopsPublicContent(remotePublicShops).then((res) => {
          locationStatusMsg = t('home.downloaded_shops_short', {
            count: res.downloadedShops.length
          })
          renderLocationPanel()
        })
      }
    })

    locPanelEl.querySelector('#btn-download-local-shops')?.addEventListener('click', () => {
      const rawLoc = locPanelEl.querySelector('#input-map-geohash')?.value.trim() || ''
      const radiusKm = Number(locPanelEl.querySelector('#select-map-radius')?.value || 15)
      const runDownload = (gh) => {
        if (gh) localFirst.setCustomerLocation({ geohash: gh, radiusKm })
        localFirst
          .downloadLocalShopsPublicContent(remotePublicShops, { geohash: gh, radiusKm })
          .then((res) => {
            locationStatusMsg = t('home.downloaded_shops_detail', {
              shops: res.downloadedShops.length,
              pages: res.pagesCount,
              parts: res.partsCount
            })
            renderToolbar()
            renderLocationPanel()
            syncMapMarkers()
            renderResultsLists()
          })
      }
      if (!rawLoc || isRawGeohashInput(rawLoc)) {
        runDownload(rawLoc)
        return
      }
      resolveLocationInput(rawLoc)
        .then((res) => runDownload(res?.geohash || resolveLocationSync(rawLoc)))
        .catch(() => runDownload(resolveLocationSync(rawLoc)))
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

    activeShops
      .filter((s) => localFirst.isShopEligibleForPublicMap(s))
      .forEach((shop) => {
        const b = decodeGeohashBounds(shop.geohash)
        if (!b) return
        const marker = L.circleMarker([b.lat, b.lng], {
          radius: 8,
          color: '#2563eb',
          fillColor: '#3b82f6',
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
        marker.on('click', (e) => {
          if (e && L.DomEvent && typeof L.DomEvent.stopPropagation === 'function') {
            L.DomEvent.stopPropagation(e)
          }
          cacheShopBundleForCustomer(shop)
          navigateApp(app, getShopStorefrontPath(shop.shopId))
        })
      })
  }

  function buildMapNavPopupEl({
    geohash,
    label = '',
    arrivalText = '',
    placeId = '',
    directoryShop = null,
    onClose = null
  } = {}) {
    const popupEl = document.createElement('div')
    popupEl.className = 'map-nav-popup'
    popupEl.setAttribute('data-testid', 'map-nav-popup')

    const infoEl = document.createElement('div')
    infoEl.className = 'map-nav-popup-info'
    if (directoryShop) {
      infoEl.innerHTML = buildDirectoryShopPopupHtml(directoryShop)
    } else {
      const hint = formatGeohashAreaHint(geohash)
      const heading = label || hint || geohash
      infoEl.innerHTML = `<strong>${escapeHtml(heading)}</strong><br/><span class="map-nav-popup-geohash">${escapeHtml(geohash)}</span>`
      if (arrivalText) {
        infoEl.innerHTML += `<br/><span style="font-size:0.8em;">🔊 ${escapeHtml(arrivalText)}</span>`
      }
    }
    popupEl.appendChild(infoEl)

    const actionsEl = document.createElement('div')
    actionsEl.className = 'map-nav-popup-actions'

    const navState = riderNavigation.getState()
    const hasUnreached = navState.waypoints.some((wp) => !wp.reached)

    const startBtn = document.createElement('button')
    startBtn.type = 'button'
    startBtn.className = 'map-nav-popup-btn map-nav-popup-btn-primary'
    startBtn.setAttribute('data-testid', 'map-nav-start-arrow')
    startBtn.textContent = hasUnreached ? t('map.nav_add_and_show_arrow') : t('map.nav_show_arrow')
    startBtn.addEventListener('click', () => {
      onClose?.()
      riderNavigation.requestCompassPermissionIfNeeded()
      riderNavigation.startNavigationWithPoint({ geohash, label, arrivalText, placeId })
    })
    actionsEl.appendChild(startBtn)

    const addBtn = document.createElement('button')
    addBtn.type = 'button'
    addBtn.className = 'map-nav-popup-btn map-nav-popup-btn-secondary'
    addBtn.setAttribute('data-testid', 'map-nav-add-waypoint')
    addBtn.textContent = t('map.nav_add_waypoint')
    addBtn.addEventListener('click', () => {
      riderNavigation.addWaypoint({ geohash, label, arrivalText, placeId })
      onClose?.()
    })
    actionsEl.appendChild(addBtn)

    const savePlaceBtn = document.createElement('button')
    savePlaceBtn.type = 'button'
    savePlaceBtn.className = 'map-nav-popup-btn map-nav-popup-btn-save'
    savePlaceBtn.setAttribute('data-testid', 'map-nav-save-place')
    savePlaceBtn.textContent = placeId ? t('map.nav_edit_place') : t('map.nav_save_place')
    savePlaceBtn.addEventListener('click', () => {
      onClose?.()
      openPlaceEditor({ id: placeId, name: label, geohash, arrivalText })
    })
    actionsEl.appendChild(savePlaceBtn)

    popupEl.appendChild(actionsEl)
    return popupEl
  }

  function openPlaceEditor({ id = '', name = '', geohash = '', arrivalText = '' } = {}) {
    if (localFirst.isWorkshopStaffRole() || !geohash) return
    placeEditorDraft = {
      id: String(id || '').trim(),
      name: String(name || '').trim(),
      geohash: String(geohash || '').trim(),
      arrivalText: String(arrivalText || '').trim()
    }
    renderPlacesRoutesPanel()
    const nameInput = placesRoutesPanelEl.querySelector('[data-testid="map-place-name-input"]')
    nameInput?.focus?.()
    placesRoutesPanelEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }

  function renderPlacesRoutesPanel() {
    if (localFirst.isWorkshopStaffRole()) {
      placesRoutesPanelEl.hidden = true
      placesRoutesPanelEl.innerHTML = ''
      return
    }
    const places = riderPlacesStore.getPlaces()
    const routes = riderPlacesStore.getRoutes()
    placesRoutesPanelEl.hidden = false
    placesRoutesPanelEl.innerHTML = ''

    if (placeEditorDraft) {
      const editorEl = document.createElement('div')
      editorEl.className = 'map-place-editor'
      editorEl.setAttribute('data-testid', 'map-place-editor')

      const isEdit = Boolean(placeEditorDraft.id)
      editorEl.innerHTML = `
        <div class="map-place-editor-header">
          <strong>${escapeHtml(isEdit ? t('map.nav_update_place_btn') : t('map.nav_save_place'))}</strong>
          <span class="map-nav-popup-geohash" style="color:var(--text-secondary);">${escapeHtml(placeEditorDraft.geohash)}</span>
        </div>
        <div class="form-row-2">
          <label class="form-field">
            <span>${escapeHtml(t('map.nav_place_name_label'))}</span>
            <input
              type="text"
              data-testid="map-place-name-input"
              placeholder="${escapeHtml(t('map.nav_place_name_placeholder'))}"
              value="${escapeHtml(placeEditorDraft.name)}"
            />
          </label>
          <label class="form-field">
            <span>${escapeHtml(t('map.nav_arrival_tts_label'))}</span>
            <input
              type="text"
              data-testid="map-place-arrival-text-input"
              placeholder="${escapeHtml(t('map.nav_arrival_tts_placeholder'))}"
              value="${escapeHtml(placeEditorDraft.arrivalText)}"
            />
          </label>
        </div>
        <div class="map-place-editor-actions">
          <button type="button" class="btn btn-primary btn-sm" data-testid="map-place-save-btn">
            ${escapeHtml(isEdit ? t('map.nav_update_place_btn') : t('map.nav_save_place_btn'))}
          </button>
          <button type="button" class="btn btn-secondary btn-sm" data-testid="map-place-cancel-btn">
            ${escapeHtml(t('common.cancel'))}
          </button>
        </div>
      `

      const nameInput = editorEl.querySelector('[data-testid="map-place-name-input"]')
      const ttsInput = editorEl.querySelector('[data-testid="map-place-arrival-text-input"]')
      nameInput?.addEventListener('input', (e) => {
        if (placeEditorDraft) placeEditorDraft.name = e.target.value
      })
      ttsInput?.addEventListener('input', (e) => {
        if (placeEditorDraft) placeEditorDraft.arrivalText = e.target.value
      })
      editorEl.querySelector('[data-testid="map-place-save-btn"]')?.addEventListener('click', () => {
        const draft = placeEditorDraft
        if (!draft) return
        const saved = riderPlacesStore.savePlace({
          id: draft.id,
          name: nameInput ? nameInput.value : draft.name,
          geohash: draft.geohash,
          arrivalText: ttsInput ? ttsInput.value : draft.arrivalText
        })
        if (saved) {
          placeEditorDraft = null
          renderPlacesRoutesPanel()
          syncSavedPlaceMarkers()
        }
      })
      editorEl.querySelector('[data-testid="map-place-cancel-btn"]')?.addEventListener('click', () => {
        placeEditorDraft = null
        renderPlacesRoutesPanel()
      })

      placesRoutesPanelEl.appendChild(editorEl)
    }

    const gridEl = document.createElement('div')
    gridEl.className = 'map-places-routes-grid'

    // Saved Places section
    const placesSection = document.createElement('div')
    placesSection.className = 'map-saved-section'
    placesSection.setAttribute('data-testid', 'map-saved-places-list')

    const placesHeading = document.createElement('h2')
    placesHeading.className = 'map-saved-heading'
    placesHeading.textContent = t('map.nav_places_heading', { count: places.length })
    placesSection.appendChild(placesHeading)

    if (places.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'panel-hint'
      empty.style.margin = '0'
      empty.textContent = t('map.nav_places_empty_hint')
      placesSection.appendChild(empty)
    } else {
      const list = document.createElement('div')
      list.className = 'map-saved-list'
      places.forEach((place, idx) => {
        const card = document.createElement('div')
        card.className = 'map-saved-card'
        card.setAttribute('data-testid', 'map-saved-place-card')

        const title = document.createElement('div')
        title.className = 'map-saved-card-title'
        title.textContent = place.name
        card.appendChild(title)

        const meta = document.createElement('div')
        meta.className = 'map-saved-card-meta'
        meta.textContent = place.arrivalText
          ? `${place.geohash} · 🔊 ${place.arrivalText}`
          : place.geohash
        card.appendChild(meta)

        const actions = document.createElement('div')
        actions.className = 'map-saved-card-actions'

        const goBtn = document.createElement('button')
        goBtn.type = 'button'
        goBtn.className = 'btn btn-primary btn-sm'
        goBtn.setAttribute('data-testid', `map-place-go-${idx}`)
        goBtn.textContent = t('map.nav_go')
        goBtn.addEventListener('click', () => {
          riderNavigation.requestCompassPermissionIfNeeded()
          riderNavigation.loadRouteWaypoints([place], { start: true })
        })
        actions.appendChild(goBtn)

        const addToRouteBtn = document.createElement('button')
        addToRouteBtn.type = 'button'
        addToRouteBtn.className = 'btn btn-secondary btn-sm'
        addToRouteBtn.setAttribute('data-testid', `map-place-add-to-route-${idx}`)
        addToRouteBtn.textContent = t('map.nav_add_to_route')
        addToRouteBtn.addEventListener('click', () => {
          riderNavigation.addWaypoint({
            placeId: place.id,
            geohash: place.geohash,
            label: place.name,
            arrivalText: place.arrivalText
          })
        })
        actions.appendChild(addToRouteBtn)

        if (place.arrivalText) {
          const testTtsBtn = document.createElement('button')
          testTtsBtn.type = 'button'
          testTtsBtn.className = 'btn btn-text btn-sm'
          testTtsBtn.setAttribute('data-testid', `map-place-test-tts-${idx}`)
          testTtsBtn.textContent = `🔊 ${t('map.nav_test_tts')}`
          testTtsBtn.addEventListener('click', () => {
            riderNavigation.speakArrivalPreview(place.arrivalText)
          })
          actions.appendChild(testTtsBtn)
        }

        const editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = 'btn btn-text btn-sm'
        editBtn.setAttribute('data-testid', `map-place-edit-${idx}`)
        editBtn.textContent = t('map.nav_edit_place')
        editBtn.addEventListener('click', () => {
          openPlaceEditor({
            id: place.id,
            name: place.name,
            geohash: place.geohash,
            arrivalText: place.arrivalText
          })
        })
        actions.appendChild(editBtn)

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'btn btn-text btn-sm'
        delBtn.setAttribute('data-testid', `map-place-delete-${idx}`)
        delBtn.textContent = t('common.delete')
        delBtn.addEventListener('click', () => {
          riderPlacesStore.deletePlace(place.id)
          syncSavedPlaceMarkers()
        })
        actions.appendChild(delBtn)

        card.appendChild(actions)
        list.appendChild(card)
      })
      placesSection.appendChild(list)
    }
    gridEl.appendChild(placesSection)

    // Saved Routes section
    const routesSection = document.createElement('div')
    routesSection.className = 'map-saved-section'
    routesSection.setAttribute('data-testid', 'map-saved-routes-list')

    const routesHeading = document.createElement('h2')
    routesHeading.className = 'map-saved-heading'
    routesHeading.textContent = t('map.nav_routes_heading', { count: routes.length })
    routesSection.appendChild(routesHeading)

    if (routes.length === 0) {
      const empty = document.createElement('p')
      empty.className = 'panel-hint'
      empty.style.margin = '0'
      empty.textContent = t('map.nav_routes_empty_hint')
      routesSection.appendChild(empty)
    } else {
      const list = document.createElement('div')
      list.className = 'map-saved-list'
      routes.forEach((route, idx) => {
        const card = document.createElement('div')
        card.className = 'map-saved-card'
        card.setAttribute('data-testid', 'map-saved-route-card')

        const title = document.createElement('div')
        title.className = 'map-saved-card-title'
        title.textContent = route.name
        card.appendChild(title)

        const meta = document.createElement('div')
        meta.className = 'map-saved-card-meta'
        meta.textContent = route.stops.map((s) => s.name).join(' → ')
        card.appendChild(meta)

        const actions = document.createElement('div')
        actions.className = 'map-saved-card-actions'

        const rideBtn = document.createElement('button')
        rideBtn.type = 'button'
        rideBtn.className = 'btn btn-primary btn-sm'
        rideBtn.setAttribute('data-testid', `map-route-start-${idx}`)
        rideBtn.textContent = t('map.nav_ride_route')
        rideBtn.addEventListener('click', () => {
          riderNavigation.requestCompassPermissionIfNeeded()
          riderNavigation.loadRouteWaypoints(route.stops, { start: true })
        })
        actions.appendChild(rideBtn)

        const loadBtn = document.createElement('button')
        loadBtn.type = 'button'
        loadBtn.className = 'btn btn-secondary btn-sm'
        loadBtn.setAttribute('data-testid', `map-route-load-${idx}`)
        loadBtn.textContent = t('map.nav_load_route')
        loadBtn.addEventListener('click', () => {
          riderNavigation.loadRouteWaypoints(route.stops, { start: false })
        })
        actions.appendChild(loadBtn)

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'btn btn-text btn-sm'
        delBtn.setAttribute('data-testid', `map-route-delete-${idx}`)
        delBtn.textContent = t('common.delete')
        delBtn.addEventListener('click', () => {
          riderPlacesStore.deleteRoute(route.id)
        })
        actions.appendChild(delBtn)

        card.appendChild(actions)
        list.appendChild(card)
      })
      routesSection.appendChild(list)
    }
    gridEl.appendChild(routesSection)

    placesRoutesPanelEl.appendChild(gridEl)
  }

  function syncSavedPlaceMarkers() {
    if (!leafletMap || !leafletModRef || !savedPlacesLayer) return
    const L = leafletModRef
    savedPlacesLayer.clearLayers()
    if (localFirst.isWorkshopStaffRole()) return

    const places = riderPlacesStore.getPlaces()
    places.forEach((place) => {
      const b = decodeNavGeohash(place.geohash)
      if (!b) return
      const initial = escapeHtml((place.name || '★').charAt(0).toUpperCase())
      const icon = L.divIcon({
        className: 'map-saved-place-pin-wrap',
        html: `<div class="map-saved-place-pin">${initial}</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      })
      const marker = L.marker([b.lat, b.lng], { icon }).addTo(savedPlacesLayer)
      marker.bindTooltip(place.name)
      marker.on('click', (e) => {
        if (e && L.DomEvent && typeof L.DomEvent.stopPropagation === 'function') {
          L.DomEvent.stopPropagation(e)
        }
        const popupEl = buildMapNavPopupEl({
          geohash: place.geohash,
          label: place.name,
          arrivalText: place.arrivalText,
          placeId: place.id,
          onClose: () => leafletMap?.closePopup?.()
        })
        L.popup().setLatLng([b.lat, b.lng]).setContent(popupEl).openOn(leafletMap)
      })
    })
  }

  function renderWaypointsBar(navStateOverride) {
    const isStaff = localFirst.isWorkshopStaffRole()
    const navState = navStateOverride || riderNavigation.getState()
    const waypoints = navState.waypoints || []
    if (isStaff || waypoints.length === 0) {
      waypointsBarEl.hidden = true
      waypointsBarEl.innerHTML = ''
      return
    }

    waypointsBarEl.hidden = false
    waypointsBarEl.innerHTML = ''

    const headerRow = document.createElement('div')
    headerRow.className = 'map-nav-waypoints-header'

    const titleEl = document.createElement('strong')
    titleEl.className = 'map-nav-waypoints-title'
    titleEl.textContent = t('map.nav_waypoints_heading', { count: waypoints.length })
    headerRow.appendChild(titleEl)

    const headerActions = document.createElement('div')
    headerActions.className = 'map-nav-waypoints-actions'

    const showArrowBtn = document.createElement('button')
    showArrowBtn.type = 'button'
    showArrowBtn.className = 'btn btn-primary btn-sm'
    showArrowBtn.setAttribute('data-testid', 'map-nav-bar-show-arrow')
    showArrowBtn.textContent = t('map.nav_show_arrow')
    showArrowBtn.addEventListener('click', () => {
      riderNavigation.requestCompassPermissionIfNeeded()
      riderNavigation.openOverlay()
    })
    headerActions.appendChild(showArrowBtn)

    const clearBtn = document.createElement('button')
    clearBtn.type = 'button'
    clearBtn.className = 'btn btn-secondary btn-sm'
    clearBtn.setAttribute('data-testid', 'map-nav-clear')
    clearBtn.textContent = t('map.nav_clear_route')
    clearBtn.addEventListener('click', () => {
      riderNavigation.clear()
    })
    headerActions.appendChild(clearBtn)

    headerRow.appendChild(headerActions)
    waypointsBarEl.appendChild(headerRow)

    const chipsEl = document.createElement('div')
    chipsEl.className = 'map-nav-waypoints-chips'

    waypoints.forEach((wp, idx) => {
      const chip = document.createElement('span')
      const isActive = idx === navState.activeIndex && !navState.completed
      chip.className = 'map-nav-waypoint-chip'
      if (wp.reached) chip.classList.add('is-reached')
      if (isActive) chip.classList.add('is-active')
      chip.setAttribute('data-testid', `map-nav-wp-chip-${idx}`)

      const num = document.createElement('span')
      num.className = 'map-nav-waypoint-num'
      num.textContent = String(idx + 1)
      chip.appendChild(num)

      const labelSpan = document.createElement('span')
      labelSpan.className = 'map-nav-waypoint-label'
      labelSpan.textContent = wp.label || wp.geohash
      labelSpan.title = wp.geohash
      chip.appendChild(labelSpan)

      const removeBtn = document.createElement('button')
      removeBtn.type = 'button'
      removeBtn.className = 'map-nav-waypoint-remove'
      removeBtn.setAttribute('data-testid', `map-nav-remove-wp-${idx}`)
      removeBtn.setAttribute('aria-label', t('map.nav_remove_waypoint'))
      removeBtn.textContent = '×'
      removeBtn.addEventListener('click', () => {
        riderNavigation.removeWaypoint(wp.id)
      })
      chip.appendChild(removeBtn)

      chipsEl.appendChild(chip)
    })

    waypointsBarEl.appendChild(chipsEl)

    const saveRow = document.createElement('div')
    saveRow.className = 'map-route-save-row'

    const routeNameInput = document.createElement('input')
    routeNameInput.type = 'text'
    routeNameInput.setAttribute('data-testid', 'map-route-name-input')
    routeNameInput.placeholder = t('map.nav_route_name_placeholder')
    routeNameInput.value = routeNameDraft
    routeNameInput.addEventListener('input', (e) => {
      routeNameDraft = e.target.value
    })
    saveRow.appendChild(routeNameInput)

    const saveRouteBtn = document.createElement('button')
    saveRouteBtn.type = 'button'
    saveRouteBtn.className = 'btn btn-secondary btn-sm'
    saveRouteBtn.setAttribute('data-testid', 'map-route-save-btn')
    saveRouteBtn.textContent = t('map.nav_save_route')
    saveRouteBtn.addEventListener('click', () => {
      const stops = waypoints.map((wp) => ({
        placeId: wp.placeId || '',
        name: wp.label || wp.geohash,
        geohash: wp.geohash,
        arrivalText: wp.arrivalText || ''
      }))
      const saved = riderPlacesStore.saveRoute({
        name: routeNameInput.value.trim() || routeNameDraft.trim(),
        stops
      })
      if (saved) {
        routeNameDraft = ''
        routeNameInput.value = ''
      }
    })
    saveRow.appendChild(saveRouteBtn)

    waypointsBarEl.appendChild(saveRow)
  }

  function syncWaypointMarkers(navStateOverride) {
    if (!leafletMap || !leafletModRef || !waypointsLayer) return
    const L = leafletModRef
    waypointsLayer.clearLayers()
    if (localFirst.isWorkshopStaffRole()) return

    const navState = navStateOverride || riderNavigation.getState()
    const waypoints = navState.waypoints || []
    if (waypoints.length === 0) return

    const lineCoords = []
    if (navState.currentGeohash) {
      const curBounds = decodeNavGeohash(navState.currentGeohash)
      if (curBounds) lineCoords.push([curBounds.lat, curBounds.lng])
    }

    waypoints.forEach((wp, idx) => {
      const b = decodeNavGeohash(wp.geohash)
      if (!b) return
      if (!wp.reached || idx === navState.activeIndex) {
        lineCoords.push([b.lat, b.lng])
      }
      const isActive = idx === navState.activeIndex && !navState.completed
      const pinClasses = ['map-nav-waypoint-pin']
      if (wp.reached) pinClasses.push('is-reached')
      if (isActive) pinClasses.push('is-active')
      const icon = L.divIcon({
        className: 'map-nav-waypoint-icon-wrap',
        html: `<div class="${pinClasses.join(' ')}">${idx + 1}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      })
      const wpMarker = L.marker([b.lat, b.lng], { icon }).addTo(waypointsLayer)
      wpMarker.bindTooltip(wp.label || t('map.nav_waypoint_label', { index: idx + 1 }))
    })

    if (lineCoords.length >= 2) {
      L.polyline(lineCoords, {
        color: '#2582f6',
        weight: 3,
        opacity: 0.78,
        dashArray: '8 8'
      }).addTo(waypointsLayer)
    }
  }

  // Expose synchronous helper for headless/jsdom unit tests to simulate map clicks
  mapCanvasEl._openNavPopupAt = (lat, lng, label = '') => {
    testNavPopupHostEl.innerHTML = ''
    if (localFirst.isWorkshopStaffRole()) return null
    const gh = toNavGeohash(lat, lng)
    if (!gh) return null
    const popupEl = buildMapNavPopupEl({
      geohash: gh,
      label,
      onClose: () => {
        testNavPopupHostEl.innerHTML = ''
      }
    })
    testNavPopupHostEl.appendChild(popupEl)
    return popupEl
  }

  function renderResultsLists() {
    const { activeShops, directoryPins } = getFilteredData()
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
        viewBtn.className = 'btn btn-secondary btn-sm'
        viewBtn.setAttribute('data-testid', `map-view-shop-${shop.shopId}`)
        viewBtn.textContent = t('map.view_shop')
        viewBtn.addEventListener('click', () => {
          cacheShopBundleForCustomer(shop)
          navigateApp(app, getShopStorefrontPath(shop.shopId))
        })
        actions.appendChild(viewBtn)

        const bookBtn = document.createElement('button')
        bookBtn.type = 'button'
        bookBtn.className = 'btn btn-primary btn-sm'
        bookBtn.setAttribute('data-testid', `map-book-shop-${shop.shopId}`)
        bookBtn.textContent = t('map.book')
        bookBtn.addEventListener('click', () => {
          cacheShopBundleForCustomer(shop)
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
        savedPlacesLayer = L.layerGroup().addTo(leafletMap)
        waypointsLayer = L.layerGroup().addTo(leafletMap)

        leafletMap.on('click', (e) => {
          if (!e?.latlng) return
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
          if (localFirst.isWorkshopStaffRole()) {
            if (nearest) {
              L.popup()
                .setLatLng([nearest.lat, nearest.lng])
                .setContent(buildDirectoryShopPopupHtml(nearest))
                .openOn(leafletMap)
            }
            return
          }
          const targetLat = nearest ? nearest.lat : e.latlng.lat
          const targetLng = nearest ? nearest.lng : e.latlng.lng
          const targetGh = nearest ? nearest.geohash : toNavGeohash(targetLat, targetLng)
          const targetLabel = nearest ? nearest.name : ''
          const popupEl = buildMapNavPopupEl({
            geohash: targetGh,
            label: targetLabel,
            directoryShop: nearest || null,
            onClose: () => leafletMap?.closePopup?.()
          })
          L.popup().setLatLng([targetLat, targetLng]).setContent(popupEl).openOn(leafletMap)
        })

        leafletMap.on('moveend', () => {
          if (destroyed || !leafletMap) return
          const center = leafletMap.getCenter()
          if (!center) return
          const centerHash = encodeGeohash(center.lat, center.lng, 8)
          if (centerHash) loadDirectoryAround(centerHash)
        })

        syncMapMarkers()
        syncSavedPlaceMarkers()
        syncWaypointMarkers()
      })
      .catch(() => {})
  }

  renderToolbar()
  renderLocationPanel()
  syncMapMarkers()
  renderWaypointsBar()
  renderPlacesRoutesPanel()
  renderResultsLists()
  loadDirectoryAround(getAnchorGeohash())
  initLeafletMap()

  const unsubNav = riderNavigation.subscribe((navState) => {
    renderWaypointsBar(navState)
    syncWaypointMarkers(navState)
  })

  const unsubPlaces = riderPlacesStore.subscribe(() => {
    renderPlacesRoutesPanel()
    syncSavedPlaceMarkers()
  })

  const unsubPublicShops =
    app && typeof app.getPublicShops === 'function'
      ? app.getPublicShops((shops) => {
          remotePublicShops = Array.isArray(shops) ? shops : []
          const loc = localFirst.getCustomerLocation()
          if (
            !localFirst.isWorkshopStaffRole() &&
            !autoDownloadedThisVisit &&
            loc.autoDownloadNearby &&
            loc.geohash &&
            remotePublicShops.length > 0
          ) {
            autoDownloadedThisVisit = true
            localFirst.downloadLocalShopsPublicContent(remotePublicShops).catch(() => {})
          }
          syncMapMarkers()
          renderResultsLists()
        })
      : null

  const unsubLocal = localFirst.subscribe(() => {
    const custLoc = localFirst.getCustomerLocation()
    if (custLoc.geohash) loadDirectoryAround(custLoc.geohash)
    renderToolbar()
    syncMapMarkers()
    renderWaypointsBar()
    renderPlacesRoutesPanel()
    syncSavedPlaceMarkers()
    syncWaypointMarkers()
    if (localFirst.isWorkshopStaffRole()) {
      placeEditorDraft = null
      testNavPopupHostEl.innerHTML = ''
    }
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
    unsubNav()
    unsubPlaces()
    unsubLocal()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
  }
}
