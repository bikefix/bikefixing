import localFirst, {
  decodeGeohashBounds,
  encodeGeohash,
  getDistanceBetweenGeohashesKm
} from '../localFirst.js'
import { deduplicateDirectoryShops } from '../core/geoPricing.js'
import { loadDirectoryShopsForGeohash, loadUkDirectoryShops } from '../core/ukDirectoryLookup.js'
import { escapeHtml, getShopBookingPath, getShopStorefrontPath, navigateApp } from './viewUtils.js'
import { getDefaultMapCenter, getIntlLocale, getLocale, t, tn } from '../i18n/index.js'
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
import {
  decodeNavGeohash,
  distanceBetweenGeohashesMeters,
  toNavGeohash
} from '../core/navigationMath.js'
import {
  buildPlaceShareUrl,
  buildRouteShareUrl,
  parseMapShareHash
} from '../core/riderShareLinks.js'

const MAX_DIRECTORY_LIST_ITEMS = 30
const MAP_SEARCH_DEBOUNCE_MS = 150
const MAP_MOVEEND_DEBOUNCE_MS = 200

const ICON_LINK_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"></path><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"></path></svg>'

const ICON_CHECK_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>'

const ICON_EDIT_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>'

const ICON_DELETE_SVG =
  '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"></path><path d="M10 11v6"></path><path d="M14 11v6"></path><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"></path></svg>'

const ICON_LOCATE_SVG =
  '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="7"></circle><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"></circle><line x1="12" y1="2" x2="12" y2="5"></line><line x1="12" y1="19" x2="12" y2="22"></line><line x1="2" y1="12" x2="5" y2="12"></line><line x1="19" y1="12" x2="22" y2="12"></line></svg>'

function copyTextToClipboard(text) {
  if (!text) return
  if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(text).catch(() => {})
    return
  }
  if (typeof document === 'undefined' || !document.body) return
  try {
    const ta = document.createElement('textarea')
    ta.value = text
    ta.setAttribute('readonly', '')
    ta.style.position = 'fixed'
    ta.style.opacity = '0'
    document.body.appendChild(ta)
    ta.select()
    document.execCommand?.('copy')
    ta.remove()
  } catch {
    // ignore clipboard errors
  }
}

export function renderMapView(container, app) {
  localFirst.loadState()

  const viewEl = document.createElement('div')
  viewEl.className = 'map-view'
  viewEl.setAttribute('data-testid', 'map-view')

  const mapWrapEl = document.createElement('div')
  mapWrapEl.className = 'customer-shop-map-wrap map-view-canvas-wrap'
  viewEl.appendChild(mapWrapEl)

  const mapCanvasStageEl = document.createElement('div')
  mapCanvasStageEl.className = 'map-canvas-stage'

  const mapCanvasEl = document.createElement('div')
  mapCanvasEl.id = 'rider-shop-map-canvas'
  mapCanvasEl.className = 'rider-map-canvas'
  mapCanvasEl.setAttribute('data-testid', 'rider-shop-map-canvas')
  mapCanvasStageEl.appendChild(mapCanvasEl)

  const locateBtnEl = document.createElement('button')
  locateBtnEl.type = 'button'
  locateBtnEl.className = 'map-locate-fab'
  locateBtnEl.setAttribute('data-testid', 'map-center-my-location-btn')
  locateBtnEl.setAttribute('aria-label', t('map.center_my_location'))
  locateBtnEl.title = t('map.center_my_location')
  locateBtnEl.innerHTML = ICON_LOCATE_SVG
  locateBtnEl.addEventListener('click', (e) => {
    e.stopPropagation()
    const getFallbackLocGh = () => {
      const navSnap = riderNavigation.getState()
      if (navSnap.model?.initialized && navSnap.currentGeohash) return navSnap.currentGeohash
      const custLoc = localFirst.getCustomerLocation()
      if (custLoc.geohash) return custLoc.geohash
      return String(localFirst.state?.profile?.geohash || '').trim()
    }
    const fallbackGh = getFallbackLocGh()
    if (fallbackGh) {
      focusMapOnGeohashes([fallbackGh], { singleZoom: 15 })
    }
    if (typeof localFirst.requestBrowserCustomerLocation !== 'function') return
    locateBtnEl.classList.add('is-locating')
    localFirst
      .requestBrowserCustomerLocation()
      .then((res) => {
        if (destroyed || !res?.geohash) return
        const preciseGh =
          Number.isFinite(Number(res.lat)) && Number.isFinite(Number(res.lng))
            ? toNavGeohash(Number(res.lat), Number(res.lng)) || res.geohash
            : res.geohash
        loadDirectoryAround(res.geohash)
        focusMapOnGeohashes([preciseGh], { singleZoom: 15 })
        renderToolbar()
        const filteredData = getFilteredData()
        syncMapMarkers(filteredData)
        renderResultsLists(filteredData)
      })
      .catch(() => {
        if (!fallbackGh) {
          const retryGh = getFallbackLocGh()
          if (retryGh) focusMapOnGeohashes([retryGh], { singleZoom: 15 })
        }
      })
      .finally(() => {
        locateBtnEl.classList.remove('is-locating')
      })
  })
  mapCanvasStageEl.appendChild(locateBtnEl)
  mapWrapEl.appendChild(mapCanvasStageEl)

  const reviewTrailBarEl = document.createElement('div')
  reviewTrailBarEl.className = 'map-review-trail-bar'
  reviewTrailBarEl.setAttribute('data-testid', 'map-review-trail-bar')
  reviewTrailBarEl.hidden = true

  const reviewTrailLabelEl = document.createElement('span')
  reviewTrailLabelEl.className = 'map-review-trail-label'
  reviewTrailLabelEl.textContent = t('map.nav_review_trail_label')
  reviewTrailBarEl.appendChild(reviewTrailLabelEl)

  const reviewTrailActionsEl = document.createElement('div')
  reviewTrailActionsEl.className = 'map-review-trail-actions'

  const reviewTrailNameInputEl = document.createElement('input')
  reviewTrailNameInputEl.type = 'text'
  reviewTrailNameInputEl.setAttribute('data-testid', 'map-trail-name-input')
  reviewTrailNameInputEl.placeholder = t('map.nav_trail_name_placeholder')
  reviewTrailActionsEl.appendChild(reviewTrailNameInputEl)

  const reviewTrailSaveBtnEl = document.createElement('button')
  reviewTrailSaveBtnEl.type = 'button'
  reviewTrailSaveBtnEl.className = 'btn btn-primary btn-sm'
  reviewTrailSaveBtnEl.setAttribute('data-testid', 'map-trail-save-btn')
  reviewTrailSaveBtnEl.textContent = t('map.nav_save_trail')
  reviewTrailSaveBtnEl.addEventListener('click', () => {
    const pts = riderNavigation.getState().reviewTrail || []
    if (pts.length < 2) return
    const distM = computeTrailDistanceMeters(pts)
    const fallbackName = t('map.nav_default_trail_name', {
      distance: formatTrailDistance(distM)
    })
    const saved = riderPlacesStore.saveTrail({
      name: reviewTrailNameInputEl.value.trim() || fallbackName,
      points: pts
    })
    if (saved) {
      reviewTrailNameInputEl.value = ''
      selectedSavedTrailId = saved.id
      riderNavigation.dismissReviewTrail()
      syncSavedTrailLayer()
      focusMapOnGeohashes(saved.points)
    }
  })
  reviewTrailActionsEl.appendChild(reviewTrailSaveBtnEl)

  const reviewTrailBtnEl = document.createElement('button')
  reviewTrailBtnEl.type = 'button'
  reviewTrailBtnEl.className = 'btn btn-secondary btn-sm'
  reviewTrailBtnEl.setAttribute('data-testid', 'map-trail-reviewed-btn')
  reviewTrailBtnEl.textContent = t('map.nav_reviewed_btn')
  reviewTrailBtnEl.addEventListener('click', () => {
    reviewTrailNameInputEl.value = ''
    riderNavigation.dismissReviewTrail()
  })
  reviewTrailActionsEl.appendChild(reviewTrailBtnEl)
  reviewTrailBarEl.appendChild(reviewTrailActionsEl)
  mapWrapEl.appendChild(reviewTrailBarEl)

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
  let searchDebounceTimer = null
  let moveEndDebounceTimer = null
  let dirPinsCanvasRenderer = null
  let showLocationPanel = false
  let locationStatusMsg = ''
  let autoDownloadedThisVisit = false
  let leafletModRef = null
  let leafletMap = null
  let pendingFocusRequest = null
  let markersLayer = null
  let directoryPinsLayer = null
  let savedPlacesLayer = null
  let savedTrailLayer = null
  let waypointsLayer = null
  let routeEditLayer = null
  let decodedDirPinsForClick = []
  let placeEditorDraft = null
  let routeEditorDraft = null
  let trailRenameDraft = null
  let selectedSavedTrailId = ''
  let activeGeohashPickTarget = null
  let sharedImport = null
  let routeNameDraft = ''
  let waypointsBarRefs = null
  let lastWaypointsSignature = ''
  let lastWaypointMapSignature = ''
  let lastFittedReviewTrailSig = ''
  let lastLocateBtnLocale = ''
  let lastPathCount = null
  let lastReviewTrailCount = null
  let lastReviewTrailLocale = ''
  let destroyed = false

  function getCanvasRenderer(L) {
    if (!dirPinsCanvasRenderer && typeof L?.canvas === 'function') {
      dirPinsCanvasRenderer = L.canvas({ padding: 0.5 })
    }
    return dirPinsCanvasRenderer || undefined
  }

  function getAnchorGeohash() {
    const custLoc = localFirst.getCustomerLocation()
    if (custLoc.geohash) return custLoc.geohash
    const profileGh = String(localFirst.state?.profile?.geohash || '').trim()
    if (profileGh) return profileGh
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
          const filteredData = getFilteredData()
          syncMapMarkers(filteredData)
          renderResultsLists(filteredData)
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
        if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer)
        searchDebounceTimer = setTimeout(() => {
          searchDebounceTimer = null
          if (destroyed) return
          const filtered = getFilteredData()
          syncMapMarkers(filtered)
          renderResultsLists(filtered)
        }, MAP_SEARCH_DEBOUNCE_MS)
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

  function syncMapMarkers(precomputedData = null) {
    const custLoc = localFirst.getCustomerLocation()
    if (custLoc.geohash) {
      mapCanvasEl.setAttribute('data-center-geohash', custLoc.geohash)
    } else {
      mapCanvasEl.removeAttribute('data-center-geohash')
    }

    const { activeShops, directoryPins } = precomputedData || getFilteredData()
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

    const canvasRenderer = getCanvasRenderer(L)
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

  function updateGeohashPickUiState() {
    mapCanvasEl.classList.toggle('is-picking-pin', Boolean(activeGeohashPickTarget))
    const inputs = placesRoutesPanelEl.querySelectorAll('[data-geohash-pick-kind]')
    inputs.forEach((input) => {
      const kind = input.getAttribute('data-geohash-pick-kind')
      const rawIdx = input.getAttribute('data-geohash-pick-index')
      const isMatch = Boolean(
        activeGeohashPickTarget &&
          activeGeohashPickTarget.kind === kind &&
          (kind !== 'route-stop' || Number(rawIdx) === activeGeohashPickTarget.stopIndex)
      )
      input.classList.toggle('is-picking-pin', isMatch)
      const stopRow = input.closest?.('.map-route-stop-editor')
      if (stopRow) {
        stopRow.classList.toggle('is-picking-pin', isMatch)
      }
    })
    const hints = placesRoutesPanelEl.querySelectorAll('[data-geohash-pick-hint]')
    hints.forEach((hint) => {
      const kind = hint.getAttribute('data-geohash-pick-hint')
      const rawIdx = hint.getAttribute('data-geohash-pick-index')
      const isMatch = Boolean(
        activeGeohashPickTarget &&
          activeGeohashPickTarget.kind === kind &&
          (kind !== 'route-stop' || Number(rawIdx) === activeGeohashPickTarget.stopIndex)
      )
      hint.hidden = !isMatch
    })
  }

  function setGeohashPickTarget(target) {
    activeGeohashPickTarget = target || null
    updateGeohashPickUiState()
    syncRouteEditPreviewMarkers()
  }

  function applyPickedMapGeohash(geohash) {
    if (!activeGeohashPickTarget) return false
    const decoded = decodeNavGeohash(geohash)
    if (!decoded) return false
    const cleanGh = decoded.geohash

    if (activeGeohashPickTarget.kind === 'route-stop') {
      const idx = activeGeohashPickTarget.stopIndex
      if (!routeEditorDraft || !routeEditorDraft.stops[idx]) {
        setGeohashPickTarget(null)
        return false
      }
      routeEditorDraft.stops[idx].geohash = cleanGh
      const input = placesRoutesPanelEl.querySelector(
        `[data-testid="map-route-stop-geohash-${idx}"]`
      )
      if (input) {
        input.value = cleanGh
        input.classList.remove('is-invalid')
      }
      const errEl = placesRoutesPanelEl.querySelector('[data-testid="map-route-edit-error"]')
      if (errEl) {
        errEl.hidden = true
        errEl.textContent = ''
      }
      setGeohashPickTarget(null)
      return true
    }

    if (activeGeohashPickTarget.kind === 'place-editor') {
      if (!placeEditorDraft) {
        setGeohashPickTarget(null)
        return false
      }
      placeEditorDraft.geohash = cleanGh
      const input = placesRoutesPanelEl.querySelector('[data-testid="map-place-geohash-input"]')
      if (input) {
        input.value = cleanGh
        input.classList.remove('is-invalid')
      }
      setGeohashPickTarget(null)
      return true
    }

    return false
  }

  function syncRouteEditPreviewMarkers() {
    if (!leafletMap || !leafletModRef || !routeEditLayer) return
    const L = leafletModRef
    routeEditLayer.clearLayers()
    if (!routeEditorDraft || !Array.isArray(routeEditorDraft.stops)) return

    const coords = []
    routeEditorDraft.stops.forEach((stop, sIdx) => {
      const b = decodeNavGeohash(stop.geohash)
      if (!b) return
      coords.push([b.lat, b.lng])
      const isPicking = Boolean(
        activeGeohashPickTarget &&
          activeGeohashPickTarget.kind === 'route-stop' &&
          activeGeohashPickTarget.stopIndex === sIdx
      )
      const pinClasses = ['map-route-edit-pin']
      if (isPicking) pinClasses.push('is-picking-pin')
      const icon = L.divIcon({
        className: 'map-route-edit-pin-wrap',
        html: `<div class="${pinClasses.join(' ')}">${sIdx + 1}</div>`,
        iconSize: [26, 26],
        iconAnchor: [13, 13]
      })
      const marker = L.marker([b.lat, b.lng], { icon }).addTo(routeEditLayer)
      marker.bindTooltip(stop.name || t('map.nav_waypoint_label', { index: sIdx + 1 }))
    })

    if (coords.length >= 2) {
      L.polyline(coords, {
        renderer: getCanvasRenderer(L),
        color: '#f59e0b',
        weight: 3,
        opacity: 0.9,
        dashArray: '6 6'
      }).addTo(routeEditLayer)
    }
  }

  function focusMapOnGeohashes(items = [], { scrollIntoView = false, singleZoom = 15 } = {}) {
    const list = Array.isArray(items) ? items : [items]
    const coords = list
      .map((item) => {
        const gh = typeof item === 'string' ? item : item?.geohash
        return gh ? decodeNavGeohash(gh) : null
      })
      .filter(Boolean)
      .map((b) => [b.lat, b.lng])
    if (coords.length === 0) return false

    const first = coords[0]
    const allSame =
      coords.length === 1 ||
      coords.every(
        ([lat, lng]) => Math.abs(lat - first[0]) < 1e-6 && Math.abs(lng - first[1]) < 1e-6
      )

    mapCanvasEl.setAttribute('data-focused-mode', allSame ? 'point' : 'bounds')
    mapCanvasEl.setAttribute(
      'data-focused-bounds',
      coords.map(([lat, lng]) => `${lat.toFixed(5)},${lng.toFixed(5)}`).join(';')
    )

    if (leafletMap) {
      if (allSame) {
        leafletMap.setView?.(first, Math.max(leafletMap.getZoom?.() || 0, singleZoom))
      } else if (typeof leafletMap.fitBounds === 'function') {
        leafletMap.fitBounds(coords, { padding: [36, 36], maxZoom: 16 })
      }
      pendingFocusRequest = null
    } else {
      pendingFocusRequest = { items: list, scrollIntoView, singleZoom }
    }

    if (scrollIntoView) {
      mapCanvasEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }
    return true
  }

  function openPlaceEditor({ id = '', name = '', geohash = '', arrivalText = '' } = {}) {
    if (!geohash) return
    placeEditorDraft = {
      id: String(id || '').trim(),
      name: String(name || '').trim(),
      geohash: String(geohash || '').trim(),
      arrivalText: String(arrivalText || '').trim()
    }
    if (activeGeohashPickTarget?.kind === 'place-editor') {
      activeGeohashPickTarget = null
    }
    focusMapOnGeohashes([placeEditorDraft.geohash])
    renderPlacesRoutesPanel()
    const nameInput = placesRoutesPanelEl.querySelector('[data-testid="map-place-name-input"]')
    nameInput?.focus?.()
    placesRoutesPanelEl.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
  }

  function computeTrailDistanceMeters(points) {
    if (!Array.isArray(points) || points.length < 2) return 0
    let total = 0
    for (let i = 1; i < points.length; i++) {
      const seg = distanceBetweenGeohashesMeters(points[i - 1].geohash, points[i].geohash)
      if (Number.isFinite(seg) && seg > 0) total += seg
    }
    return total
  }

  function formatTrailDistance(meters) {
    const m = Number(meters)
    if (!Number.isFinite(m) || m <= 0) return '0 m'
    if (m >= 1000) return `${(m / 1000).toFixed(1)} km`
    return `${Math.round(m)} m`
  }

  function drawColorCodedTrailOnLayer(L, layer, points, { liveCoord = null, liveColor = null } = {}) {
    const renderer = getCanvasRenderer(L)
    const decodedTrail = points
      .map((pt) => {
        const b = decodeNavGeohash(pt.geohash)
        return b ? { lat: b.lat, lng: b.lng, color: pt.color || '#ed6803' } : null
      })
      .filter(Boolean)

    if (decodedTrail.length >= 2) {
      let runColor = decodedTrail[1].color
      let runCoords = [
        [decodedTrail[0].lat, decodedTrail[0].lng],
        [decodedTrail[1].lat, decodedTrail[1].lng]
      ]
      for (let i = 2; i < decodedTrail.length; i++) {
        const curr = decodedTrail[i]
        if (curr.color === runColor) {
          runCoords.push([curr.lat, curr.lng])
        } else {
          L.polyline(runCoords, {
            renderer,
            color: runColor,
            weight: 4,
            opacity: 0.92
          }).addTo(layer)
          const prev = decodedTrail[i - 1]
          runColor = curr.color
          runCoords = [
            [prev.lat, prev.lng],
            [curr.lat, curr.lng]
          ]
        }
      }
      L.polyline(runCoords, {
        renderer,
        color: runColor,
        weight: 4,
        opacity: 0.92
      }).addTo(layer)
    }

    if (decodedTrail.length >= 1) {
      const startPt = decodedTrail[0]
      L.circleMarker([startPt.lat, startPt.lng], {
        renderer,
        interactive: false,
        radius: 5,
        weight: 2,
        color: '#ffffff',
        fillColor: startPt.color,
        fillOpacity: 1
      }).addTo(layer)
      const lastPt = decodedTrail[decodedTrail.length - 1]
      const endCoord = liveCoord || [lastPt.lat, lastPt.lng]
      const endColor = liveColor || lastPt.color
      L.circleMarker(endCoord, {
        renderer,
        interactive: false,
        radius: 7,
        weight: 2,
        color: '#ffffff',
        fillColor: endColor,
        fillOpacity: 1
      }).addTo(layer)
    }

    return decodedTrail
  }

  function syncSavedTrailLayer() {
    const selectedTrail = selectedSavedTrailId
      ? riderPlacesStore.getTrailById(selectedSavedTrailId)
      : null
    if (!selectedTrail) {
      selectedSavedTrailId = ''
      mapCanvasEl.removeAttribute('data-saved-trail-id')
      mapCanvasEl.removeAttribute('data-saved-trail-points')
    } else {
      mapCanvasEl.setAttribute('data-saved-trail-id', selectedTrail.id)
      mapCanvasEl.setAttribute('data-saved-trail-points', String(selectedTrail.points.length))
    }

    if (!leafletMap || !leafletModRef || !savedTrailLayer) return
    savedTrailLayer.clearLayers()
    if (selectedTrail) {
      drawColorCodedTrailOnLayer(leafletModRef, savedTrailLayer, selectedTrail.points)
    }
  }

  function renderPlacesRoutesPanel() {
    const places = riderPlacesStore.getPlaces()
    const routes = riderPlacesStore.getRoutes()
    const trails = riderPlacesStore.getTrails()
    if (selectedSavedTrailId && !trails.some((tr) => tr.id === selectedSavedTrailId)) {
      selectedSavedTrailId = ''
    }
    if (trailRenameDraft && !trails.some((tr) => tr.id === trailRenameDraft.id)) {
      trailRenameDraft = null
    }
    if (routeEditorDraft && !routes.some((r) => r.id === routeEditorDraft.id)) {
      routeEditorDraft = null
      if (activeGeohashPickTarget?.kind === 'route-stop') {
        activeGeohashPickTarget = null
      }
      syncRouteEditPreviewMarkers()
    }
    const hasContent =
      Boolean(sharedImport) ||
      Boolean(placeEditorDraft) ||
      places.length > 0 ||
      routes.length > 0 ||
      trails.length > 0
    placesRoutesPanelEl.hidden = !hasContent
    placesRoutesPanelEl.innerHTML = ''
    if (!hasContent) {
      updateGeohashPickUiState()
      return
    }

    if (sharedImport) {
      const bannerEl = document.createElement('div')
      bannerEl.className = 'map-shared-import-banner'
      bannerEl.setAttribute('data-testid', 'map-shared-import-banner')

      const isPlace = sharedImport.type === 'place'
      const item = isPlace ? sharedImport.place : sharedImport.route
      const heading = isPlace
        ? t('map.nav_shared_place_heading')
        : t('map.nav_shared_route_heading')
      const detailText = isPlace
        ? item.arrivalText
          ? `${item.geohash} · 🔊 ${item.arrivalText}`
          : item.geohash
        : item.stops.map((s) => s.name).join(' → ')

      const infoEl = document.createElement('div')
      infoEl.className = 'map-shared-import-info'
      infoEl.innerHTML = `
        <strong>${escapeHtml(heading)}: ${escapeHtml(item.name)}</strong>
        <div class="map-saved-card-meta">${escapeHtml(detailText)}</div>
      `
      bannerEl.appendChild(infoEl)

      const bannerActions = document.createElement('div')
      bannerActions.className = 'map-saved-card-actions'

      const startBtn = document.createElement('button')
      startBtn.type = 'button'
      startBtn.className = 'btn btn-primary btn-sm'
      startBtn.setAttribute('data-testid', 'map-shared-start-btn')
      startBtn.textContent = isPlace ? t('map.nav_go') : t('map.nav_ride_route')
      startBtn.addEventListener('click', () => {
        riderNavigation.requestCompassPermissionIfNeeded()
        if (isPlace) {
          riderNavigation.loadRouteWaypoints([item], { start: true })
          focusMapOnGeohashes([item])
        } else {
          riderNavigation.loadRouteWaypoints(item.stops, { start: true })
          focusMapOnGeohashes(item.stops)
        }
      })
      bannerActions.appendChild(startBtn)

      const saveBtn = document.createElement('button')
      saveBtn.type = 'button'
      saveBtn.className = 'btn btn-secondary btn-sm'
      saveBtn.setAttribute('data-testid', 'map-shared-save-btn')
      saveBtn.textContent = isPlace ? t('map.nav_save_place_btn') : t('map.nav_save_route')
      saveBtn.addEventListener('click', () => {
        if (isPlace) {
          riderPlacesStore.savePlace({
            name: item.name,
            geohash: item.geohash,
            arrivalText: item.arrivalText
          })
        } else {
          riderPlacesStore.saveRoute({
            name: item.name,
            stops: item.stops
          })
        }
        sharedImport = null
        clearShareHashFromUrl()
        renderPlacesRoutesPanel()
        syncSavedPlaceMarkers()
      })
      bannerActions.appendChild(saveBtn)

      const dismissBtn = document.createElement('button')
      dismissBtn.type = 'button'
      dismissBtn.className = 'btn btn-text btn-sm'
      dismissBtn.setAttribute('data-testid', 'map-shared-dismiss-btn')
      dismissBtn.textContent = t('common.close')
      dismissBtn.addEventListener('click', () => {
        sharedImport = null
        clearShareHashFromUrl()
        renderPlacesRoutesPanel()
      })
      bannerActions.appendChild(dismissBtn)

      bannerEl.appendChild(bannerActions)
      placesRoutesPanelEl.appendChild(bannerEl)
    }

    if (placeEditorDraft) {
      const editorEl = document.createElement('div')
      editorEl.className = 'map-place-editor'
      editorEl.setAttribute('data-testid', 'map-place-editor')

      const isEdit = Boolean(placeEditorDraft.id)
      editorEl.innerHTML = `
        <div class="map-place-editor-header">
          <strong>${escapeHtml(isEdit ? t('map.nav_update_place_btn') : t('map.nav_save_place'))}</strong>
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
            <span>${escapeHtml(t('map.nav_geohash_label'))}</span>
            <input
              type="text"
              class="map-geohash-input"
              data-testid="map-place-geohash-input"
              data-geohash-pick-kind="place-editor"
              value="${escapeHtml(placeEditorDraft.geohash)}"
            />
            <span class="map-geohash-pick-hint" data-testid="map-place-pick-hint" data-geohash-pick-hint="place-editor" hidden>
              ${escapeHtml(t('map.nav_click_map_to_set_pin'))}
            </span>
          </label>
        </div>
        <label class="form-field">
          <span>${escapeHtml(t('map.nav_arrival_tts_label'))}</span>
          <input
            type="text"
            data-testid="map-place-arrival-text-input"
            placeholder="${escapeHtml(t('map.nav_arrival_tts_placeholder'))}"
            value="${escapeHtml(placeEditorDraft.arrivalText)}"
          />
        </label>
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
      const geohashInput = editorEl.querySelector('[data-testid="map-place-geohash-input"]')
      const ttsInput = editorEl.querySelector('[data-testid="map-place-arrival-text-input"]')
      nameInput?.addEventListener('input', (e) => {
        if (placeEditorDraft) placeEditorDraft.name = e.target.value
      })
      geohashInput?.addEventListener('focus', () => {
        setGeohashPickTarget({ kind: 'place-editor' })
      })
      geohashInput?.addEventListener('click', () => {
        setGeohashPickTarget({ kind: 'place-editor' })
      })
      geohashInput?.addEventListener('input', (e) => {
        if (placeEditorDraft) placeEditorDraft.geohash = e.target.value.trim()
        geohashInput.classList.remove('is-invalid')
      })
      ttsInput?.addEventListener('input', (e) => {
        if (placeEditorDraft) placeEditorDraft.arrivalText = e.target.value
      })
      editorEl.querySelector('[data-testid="map-place-save-btn"]')?.addEventListener('click', () => {
        const draft = placeEditorDraft
        if (!draft) return
        const nextGeohash = geohashInput ? geohashInput.value.trim() : draft.geohash
        const saved = riderPlacesStore.savePlace({
          id: draft.id,
          name: nameInput ? nameInput.value : draft.name,
          geohash: nextGeohash,
          arrivalText: ttsInput ? ttsInput.value : draft.arrivalText
        })
        if (saved) {
          placeEditorDraft = null
          if (activeGeohashPickTarget?.kind === 'place-editor') {
            activeGeohashPickTarget = null
          }
          renderPlacesRoutesPanel()
          syncSavedPlaceMarkers()
        } else if (geohashInput) {
          geohashInput.classList.add('is-invalid')
          geohashInput.focus?.()
        }
      })
      editorEl.querySelector('[data-testid="map-place-cancel-btn"]')?.addEventListener('click', () => {
        placeEditorDraft = null
        if (activeGeohashPickTarget?.kind === 'place-editor') {
          activeGeohashPickTarget = null
        }
        renderPlacesRoutesPanel()
      })

      placesRoutesPanelEl.appendChild(editorEl)
    }

    const gridEl = document.createElement('div')
    gridEl.className = 'map-places-routes-grid'

    // Saved Places section
    if (places.length > 0) {
      const placesSection = document.createElement('div')
      placesSection.className = 'map-saved-section'
      placesSection.setAttribute('data-testid', 'map-saved-places-list')

      const placesHeading = document.createElement('h2')
      placesHeading.className = 'map-saved-heading'
      placesHeading.textContent = t('map.nav_places_heading', { count: places.length })
      placesSection.appendChild(placesHeading)

      const list = document.createElement('div')
      list.className = 'map-saved-list'
      places.forEach((place, idx) => {
        const card = document.createElement('div')
        card.className = 'map-saved-card is-clickable'
        card.setAttribute('data-testid', 'map-saved-place-card')
        card.addEventListener('click', (e) => {
          if (e.target?.closest?.('button, a, input')) return
          focusMapOnGeohashes([place], { scrollIntoView: true })
        })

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
          focusMapOnGeohashes([place])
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
          focusMapOnGeohashes(riderNavigation.getState().waypoints, { scrollIntoView: true })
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

        const copyPlaceBtn = document.createElement('button')
        copyPlaceBtn.type = 'button'
        copyPlaceBtn.className = 'btn btn-text btn-sm map-saved-icon-btn'
        copyPlaceBtn.setAttribute('data-testid', `map-place-copy-link-${idx}`)
        copyPlaceBtn.setAttribute('aria-label', t('map.nav_copy_link'))
        copyPlaceBtn.title = t('map.nav_copy_link')
        copyPlaceBtn.innerHTML = ICON_LINK_SVG
        copyPlaceBtn.addEventListener('click', () => {
          const url = buildPlaceShareUrl(place)
          if (!url) return
          copyTextToClipboard(url)
          copyPlaceBtn.setAttribute('data-copied-url', url)
          copyPlaceBtn.classList.add('is-copied')
          copyPlaceBtn.setAttribute('aria-label', t('map.nav_link_copied'))
          copyPlaceBtn.title = t('map.nav_link_copied')
          copyPlaceBtn.innerHTML = ICON_CHECK_SVG
          setTimeout(() => {
            if (!destroyed && copyPlaceBtn.isConnected) {
              copyPlaceBtn.classList.remove('is-copied')
              copyPlaceBtn.setAttribute('aria-label', t('map.nav_copy_link'))
              copyPlaceBtn.title = t('map.nav_copy_link')
              copyPlaceBtn.innerHTML = ICON_LINK_SVG
            }
          }, 2000)
        })
        actions.appendChild(copyPlaceBtn)

        const editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = 'btn btn-text btn-sm map-saved-icon-btn'
        editBtn.setAttribute('data-testid', `map-place-edit-${idx}`)
        editBtn.setAttribute('aria-label', t('map.nav_edit_place'))
        editBtn.title = t('map.nav_edit_place')
        editBtn.innerHTML = ICON_EDIT_SVG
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
        delBtn.className = 'btn btn-text btn-sm map-saved-icon-btn map-saved-icon-btn-danger'
        delBtn.setAttribute('data-testid', `map-place-delete-${idx}`)
        delBtn.setAttribute('aria-label', t('common.delete'))
        delBtn.title = t('common.delete')
        delBtn.innerHTML = ICON_DELETE_SVG
        delBtn.addEventListener('click', () => {
          riderPlacesStore.deletePlace(place.id)
          syncSavedPlaceMarkers()
        })
        actions.appendChild(delBtn)

        card.appendChild(actions)
        list.appendChild(card)
      })
      placesSection.appendChild(list)
      gridEl.appendChild(placesSection)
    }

    // Saved Routes section
    if (routes.length > 0) {
      const routesSection = document.createElement('div')
      routesSection.className = 'map-saved-section'
      routesSection.setAttribute('data-testid', 'map-saved-routes-list')

      const routesHeading = document.createElement('h2')
      routesHeading.className = 'map-saved-heading'
      routesHeading.textContent = t('map.nav_routes_heading', { count: routes.length })
      routesSection.appendChild(routesHeading)

      const list = document.createElement('div')
      list.className = 'map-saved-list'
      routes.forEach((route, idx) => {
        const isEditing = Boolean(routeEditorDraft && routeEditorDraft.id === route.id)
        const card = document.createElement('div')
        card.className = isEditing ? 'map-saved-card is-editing' : 'map-saved-card'
        card.setAttribute('data-testid', 'map-saved-route-card')

        const title = document.createElement('div')
        title.className = 'map-saved-card-title is-clickable'
        title.setAttribute('data-testid', `map-route-title-${idx}`)
        title.textContent = route.name
        title.addEventListener('click', () => {
          focusMapOnGeohashes(route.stops, { scrollIntoView: true })
        })
        card.appendChild(title)

        const meta = document.createElement('div')
        meta.className = 'map-saved-card-meta'
        route.stops.forEach((stop, sIdx) => {
          if (sIdx > 0) {
            meta.appendChild(document.createTextNode(' → '))
          }
          const stopBtn = document.createElement('button')
          stopBtn.type = 'button'
          stopBtn.className = 'map-route-stop-link'
          stopBtn.setAttribute('data-testid', `map-route-${idx}-stop-${sIdx}`)
          stopBtn.textContent = stop.name
          stopBtn.addEventListener('click', (e) => {
            e.stopPropagation()
            focusMapOnGeohashes([stop], { scrollIntoView: true })
          })
          meta.appendChild(stopBtn)
        })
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
          focusMapOnGeohashes(route.stops)
        })
        actions.appendChild(rideBtn)

        const loadBtn = document.createElement('button')
        loadBtn.type = 'button'
        loadBtn.className = 'btn btn-secondary btn-sm'
        loadBtn.setAttribute('data-testid', `map-route-load-${idx}`)
        loadBtn.textContent = t('map.nav_load_route')
        loadBtn.addEventListener('click', () => {
          riderNavigation.loadRouteWaypoints(route.stops, { start: false })
          focusMapOnGeohashes(route.stops, { scrollIntoView: true })
        })
        actions.appendChild(loadBtn)

        const copyRouteBtn = document.createElement('button')
        copyRouteBtn.type = 'button'
        copyRouteBtn.className = 'btn btn-text btn-sm map-saved-icon-btn'
        copyRouteBtn.setAttribute('data-testid', `map-route-copy-link-${idx}`)
        copyRouteBtn.setAttribute('aria-label', t('map.nav_copy_link'))
        copyRouteBtn.title = t('map.nav_copy_link')
        copyRouteBtn.innerHTML = ICON_LINK_SVG
        copyRouteBtn.addEventListener('click', () => {
          const url = buildRouteShareUrl(route)
          if (!url) return
          copyTextToClipboard(url)
          copyRouteBtn.setAttribute('data-copied-url', url)
          copyRouteBtn.classList.add('is-copied')
          copyRouteBtn.setAttribute('aria-label', t('map.nav_link_copied'))
          copyRouteBtn.title = t('map.nav_link_copied')
          copyRouteBtn.innerHTML = ICON_CHECK_SVG
          setTimeout(() => {
            if (!destroyed && copyRouteBtn.isConnected) {
              copyRouteBtn.classList.remove('is-copied')
              copyRouteBtn.setAttribute('aria-label', t('map.nav_copy_link'))
              copyRouteBtn.title = t('map.nav_copy_link')
              copyRouteBtn.innerHTML = ICON_LINK_SVG
            }
          }, 2000)
        })
        actions.appendChild(copyRouteBtn)

        const editRouteBtn = document.createElement('button')
        editRouteBtn.type = 'button'
        editRouteBtn.className = isEditing
          ? 'btn btn-text btn-sm map-saved-icon-btn is-active'
          : 'btn btn-text btn-sm map-saved-icon-btn'
        editRouteBtn.setAttribute('data-testid', `map-route-edit-${idx}`)
        editRouteBtn.setAttribute('aria-label', t('map.nav_edit_route'))
        editRouteBtn.title = t('map.nav_edit_route')
        editRouteBtn.setAttribute('aria-expanded', isEditing ? 'true' : 'false')
        editRouteBtn.innerHTML = ICON_EDIT_SVG
        editRouteBtn.addEventListener('click', () => {
          if (isEditing) {
            routeEditorDraft = null
            if (activeGeohashPickTarget?.kind === 'route-stop') {
              activeGeohashPickTarget = null
            }
          } else {
            routeEditorDraft = {
              id: route.id,
              name: route.name,
              stops: route.stops.map((s) => ({
                placeId: s.placeId || '',
                name: s.name || '',
                geohash: s.geohash || '',
                arrivalText: s.arrivalText || ''
              }))
            }
            activeGeohashPickTarget = null
            focusMapOnGeohashes(route.stops)
          }
          renderPlacesRoutesPanel()
          syncRouteEditPreviewMarkers()
        })
        actions.appendChild(editRouteBtn)

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'btn btn-text btn-sm map-saved-icon-btn map-saved-icon-btn-danger'
        delBtn.setAttribute('data-testid', `map-route-delete-${idx}`)
        delBtn.setAttribute('aria-label', t('common.delete'))
        delBtn.title = t('common.delete')
        delBtn.innerHTML = ICON_DELETE_SVG
        delBtn.addEventListener('click', () => {
          if (routeEditorDraft && routeEditorDraft.id === route.id) {
            routeEditorDraft = null
            setGeohashPickTarget(null)
          }
          riderPlacesStore.deleteRoute(route.id)
        })
        actions.appendChild(delBtn)

        card.appendChild(actions)

        if (isEditing && routeEditorDraft) {
          const concertinaEl = document.createElement('div')
          concertinaEl.className = 'map-route-concertina'
          concertinaEl.setAttribute('data-testid', 'map-route-editor')

          const routeNameField = document.createElement('label')
          routeNameField.className = 'form-field'
          const routeNameSpan = document.createElement('span')
          routeNameSpan.textContent = t('map.nav_route_name_label')
          const routeNameInput = document.createElement('input')
          routeNameInput.type = 'text'
          routeNameInput.setAttribute('data-testid', 'map-route-edit-name-input')
          routeNameInput.placeholder = t('map.nav_route_name_placeholder')
          routeNameInput.value = routeEditorDraft.name
          routeNameInput.addEventListener('input', (e) => {
            if (routeEditorDraft) routeEditorDraft.name = e.target.value
          })
          routeNameField.appendChild(routeNameSpan)
          routeNameField.appendChild(routeNameInput)
          concertinaEl.appendChild(routeNameField)

          const stopListEl = document.createElement('div')
          stopListEl.className = 'map-route-stop-list'

          routeEditorDraft.stops.forEach((stop, sIdx) => {
            const stopRow = document.createElement('div')
            stopRow.className = 'map-route-stop-editor'
            stopRow.setAttribute('data-testid', `map-route-stop-row-${sIdx}`)

            const stopHeader = document.createElement('div')
            stopHeader.className = 'map-route-stop-header'

            const badge = document.createElement('button')
            badge.type = 'button'
            badge.className = 'map-route-stop-badge'
            badge.setAttribute('data-testid', `map-route-stop-center-${sIdx}`)
            badge.title = stop.name || stop.geohash
            badge.textContent = String(sIdx + 1)
            badge.addEventListener('click', () => {
              focusMapOnGeohashes([stop.geohash], { scrollIntoView: true })
            })
            stopHeader.appendChild(badge)

            if (routeEditorDraft.stops.length > 1) {
              const removeStopBtn = document.createElement('button')
              removeStopBtn.type = 'button'
              removeStopBtn.className = 'btn btn-text btn-sm map-saved-icon-btn map-saved-icon-btn-danger'
              removeStopBtn.setAttribute('data-testid', `map-route-stop-remove-${sIdx}`)
              removeStopBtn.setAttribute('aria-label', t('map.nav_remove_waypoint'))
              removeStopBtn.title = t('map.nav_remove_waypoint')
              removeStopBtn.textContent = '×'
              removeStopBtn.addEventListener('click', () => {
                if (!routeEditorDraft || routeEditorDraft.stops.length <= 1) return
                routeEditorDraft.stops.splice(sIdx, 1)
                if (activeGeohashPickTarget?.kind === 'route-stop') {
                  activeGeohashPickTarget = null
                }
                renderPlacesRoutesPanel()
                syncRouteEditPreviewMarkers()
              })
              stopHeader.appendChild(removeStopBtn)
            }
            stopRow.appendChild(stopHeader)

            const fieldsGrid = document.createElement('div')
            fieldsGrid.className = 'map-route-stop-fields'

            // Stop name
            const stopNameField = document.createElement('label')
            stopNameField.className = 'form-field'
            const stopNameSpan = document.createElement('span')
            stopNameSpan.textContent = t('map.nav_place_name_label')
            const stopNameInput = document.createElement('input')
            stopNameInput.type = 'text'
            stopNameInput.setAttribute('data-testid', `map-route-stop-name-${sIdx}`)
            stopNameInput.placeholder = t('map.nav_place_name_placeholder')
            stopNameInput.value = stop.name
            stopNameInput.addEventListener('input', (e) => {
              stop.name = e.target.value
            })
            stopNameField.appendChild(stopNameSpan)
            stopNameField.appendChild(stopNameInput)
            fieldsGrid.appendChild(stopNameField)

            // Stop geohash (click/focus enables map-pick mode)
            const stopGhField = document.createElement('label')
            stopGhField.className = 'form-field'
            const stopGhSpan = document.createElement('span')
            stopGhSpan.textContent = t('map.nav_geohash_label')
            const stopGhInput = document.createElement('input')
            stopGhInput.type = 'text'
            stopGhInput.className = 'map-geohash-input'
            stopGhInput.setAttribute('data-testid', `map-route-stop-geohash-${sIdx}`)
            stopGhInput.setAttribute('data-geohash-pick-kind', 'route-stop')
            stopGhInput.setAttribute('data-geohash-pick-index', String(sIdx))
            stopGhInput.value = stop.geohash
            stopGhInput.addEventListener('focus', () => {
              setGeohashPickTarget({ kind: 'route-stop', stopIndex: sIdx })
            })
            stopGhInput.addEventListener('click', () => {
              setGeohashPickTarget({ kind: 'route-stop', stopIndex: sIdx })
            })
            stopGhInput.addEventListener('input', (e) => {
              stop.geohash = e.target.value.trim()
              stopGhInput.classList.remove('is-invalid')
              const errEl = concertinaEl.querySelector('[data-testid="map-route-edit-error"]')
              if (errEl) {
                errEl.hidden = true
                errEl.textContent = ''
              }
              if (decodeNavGeohash(stop.geohash)) {
                syncRouteEditPreviewMarkers()
              }
            })
            const pickHint = document.createElement('span')
            pickHint.className = 'map-geohash-pick-hint'
            pickHint.setAttribute('data-testid', `map-route-stop-pick-hint-${sIdx}`)
            pickHint.setAttribute('data-geohash-pick-hint', 'route-stop')
            pickHint.setAttribute('data-geohash-pick-index', String(sIdx))
            pickHint.hidden = true
            pickHint.textContent = t('map.nav_click_map_to_set_pin')
            stopGhField.appendChild(stopGhSpan)
            stopGhField.appendChild(stopGhInput)
            stopGhField.appendChild(pickHint)
            fieldsGrid.appendChild(stopGhField)

            // Stop arrival TTS text
            const stopTtsField = document.createElement('label')
            stopTtsField.className = 'form-field map-route-stop-tts-field'
            const stopTtsSpan = document.createElement('span')
            stopTtsSpan.textContent = t('map.nav_arrival_tts_label')
            const stopTtsInput = document.createElement('input')
            stopTtsInput.type = 'text'
            stopTtsInput.setAttribute('data-testid', `map-route-stop-tts-${sIdx}`)
            stopTtsInput.placeholder = t('map.nav_arrival_tts_placeholder')
            stopTtsInput.value = stop.arrivalText
            stopTtsInput.addEventListener('input', (e) => {
              stop.arrivalText = e.target.value
            })
            stopTtsField.appendChild(stopTtsSpan)
            stopTtsField.appendChild(stopTtsInput)
            fieldsGrid.appendChild(stopTtsField)

            stopRow.appendChild(fieldsGrid)
            stopListEl.appendChild(stopRow)
          })

          concertinaEl.appendChild(stopListEl)

          const errorEl = document.createElement('div')
          errorEl.className = 'map-route-edit-error'
          errorEl.setAttribute('data-testid', 'map-route-edit-error')
          errorEl.hidden = true
          concertinaEl.appendChild(errorEl)

          const editorActions = document.createElement('div')
          editorActions.className = 'map-place-editor-actions'

          const saveChangesBtn = document.createElement('button')
          saveChangesBtn.type = 'button'
          saveChangesBtn.className = 'btn btn-primary btn-sm'
          saveChangesBtn.setAttribute('data-testid', 'map-route-edit-save-btn')
          saveChangesBtn.textContent = t('map.nav_save_changes')
          saveChangesBtn.addEventListener('click', () => {
            if (!routeEditorDraft) return
            const liveNameInput = concertinaEl.querySelector(
              '[data-testid="map-route-edit-name-input"]'
            )
            const nameToSave = String(
              liveNameInput ? liveNameInput.value : routeEditorDraft.name
            ).trim()

            const stopsToSave = []
            for (let i = 0; i < routeEditorDraft.stops.length; i++) {
              const s = routeEditorDraft.stops[i]
              const sNameEl = concertinaEl.querySelector(`[data-testid="map-route-stop-name-${i}"]`)
              const sGhEl = concertinaEl.querySelector(
                `[data-testid="map-route-stop-geohash-${i}"]`
              )
              const sTtsEl = concertinaEl.querySelector(`[data-testid="map-route-stop-tts-${i}"]`)
              const rawGh = String(sGhEl ? sGhEl.value : s.geohash).trim()
              const decoded = decodeNavGeohash(rawGh)
              if (!decoded) {
                errorEl.textContent = t('map.nav_invalid_geohash')
                errorEl.hidden = false
                if (sGhEl) {
                  sGhEl.classList.add('is-invalid')
                  sGhEl.focus?.()
                }
                return
              }
              const cleanGh = decoded.geohash
              const cleanName = String(sNameEl ? sNameEl.value : s.name).trim() || cleanGh
              const cleanArrivalText = String(sTtsEl ? sTtsEl.value : s.arrivalText).trim()
              const linked = s.placeId ? riderPlacesStore.getPlaceById(s.placeId) : null
              const matchesLinked =
                Boolean(linked) &&
                linked.name === cleanName &&
                linked.geohash === cleanGh &&
                linked.arrivalText === cleanArrivalText
              stopsToSave.push({
                placeId: matchesLinked ? linked.id : '',
                name: cleanName,
                geohash: cleanGh,
                arrivalText: cleanArrivalText
              })
            }

            const idToSave = routeEditorDraft.id
            routeEditorDraft = null
            setGeohashPickTarget(null)
            riderPlacesStore.saveRoute({
              id: idToSave,
              name: nameToSave,
              stops: stopsToSave
            })
          })
          editorActions.appendChild(saveChangesBtn)

          const cancelEditBtn = document.createElement('button')
          cancelEditBtn.type = 'button'
          cancelEditBtn.className = 'btn btn-secondary btn-sm'
          cancelEditBtn.setAttribute('data-testid', 'map-route-edit-cancel-btn')
          cancelEditBtn.textContent = t('common.cancel')
          cancelEditBtn.addEventListener('click', () => {
            routeEditorDraft = null
            setGeohashPickTarget(null)
            renderPlacesRoutesPanel()
            syncRouteEditPreviewMarkers()
          })
          editorActions.appendChild(cancelEditBtn)

          concertinaEl.appendChild(editorActions)
          card.appendChild(concertinaEl)
        }

        list.appendChild(card)
      })
      routesSection.appendChild(list)
      gridEl.appendChild(routesSection)
    }

    // Saved Trails section
    if (trails.length > 0) {
      const trailsSection = document.createElement('div')
      trailsSection.className = 'map-saved-section'
      trailsSection.setAttribute('data-testid', 'map-saved-trails-list')

      const trailsHeading = document.createElement('h2')
      trailsHeading.className = 'map-saved-heading'
      trailsHeading.textContent = t('map.nav_trails_heading', { count: trails.length })
      trailsSection.appendChild(trailsHeading)

      const list = document.createElement('div')
      list.className = 'map-saved-list'
      trails.forEach((trail, idx) => {
        const isSelected = selectedSavedTrailId === trail.id
        const isRenaming = Boolean(trailRenameDraft && trailRenameDraft.id === trail.id)
        const card = document.createElement('div')
        card.className = [
          'map-saved-card',
          'is-clickable',
          isSelected ? 'is-active' : '',
          isRenaming ? 'is-editing' : ''
        ]
          .filter(Boolean)
          .join(' ')
        card.setAttribute('data-testid', 'map-saved-trail-card')

        const toggleTrail = () => {
          if (selectedSavedTrailId === trail.id) {
            selectedSavedTrailId = ''
          } else {
            selectedSavedTrailId = trail.id
            focusMapOnGeohashes(trail.points, { scrollIntoView: true })
          }
          syncSavedTrailLayer()
          renderPlacesRoutesPanel()
        }

        card.addEventListener('click', (e) => {
          if (e.target?.closest?.('button, a, input')) return
          toggleTrail()
        })

        const title = document.createElement('div')
        title.className = 'map-saved-card-title'
        title.textContent = trail.name
        card.appendChild(title)

        const dateLabel = trail.createdAt
          ? new Intl.DateTimeFormat(getIntlLocale(), {
              dateStyle: 'medium',
              timeStyle: 'short'
            }).format(new Date(trail.createdAt))
          : ''
        const meta = document.createElement('div')
        meta.className = 'map-saved-card-meta'
        meta.textContent = [formatTrailDistance(trail.distanceMeters), dateLabel]
          .filter(Boolean)
          .join(' · ')
        card.appendChild(meta)

        const actions = document.createElement('div')
        actions.className = 'map-saved-card-actions'

        const toggleBtn = document.createElement('button')
        toggleBtn.type = 'button'
        toggleBtn.className = isSelected ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
        toggleBtn.setAttribute('data-testid', `map-trail-toggle-${idx}`)
        toggleBtn.textContent = isSelected ? t('map.nav_hide_trail') : t('map.nav_show_trail')
        toggleBtn.addEventListener('click', toggleTrail)
        actions.appendChild(toggleBtn)

        const editBtn = document.createElement('button')
        editBtn.type = 'button'
        editBtn.className = isRenaming
          ? 'btn btn-text btn-sm map-saved-icon-btn is-active'
          : 'btn btn-text btn-sm map-saved-icon-btn'
        editBtn.setAttribute('data-testid', `map-trail-edit-${idx}`)
        editBtn.setAttribute('aria-label', t('map.nav_edit_trail'))
        editBtn.title = t('map.nav_edit_trail')
        editBtn.setAttribute('aria-expanded', isRenaming ? 'true' : 'false')
        editBtn.innerHTML = ICON_EDIT_SVG
        editBtn.addEventListener('click', () => {
          if (isRenaming) {
            trailRenameDraft = null
          } else {
            trailRenameDraft = { id: trail.id, name: trail.name }
          }
          renderPlacesRoutesPanel()
        })
        actions.appendChild(editBtn)

        const delBtn = document.createElement('button')
        delBtn.type = 'button'
        delBtn.className = 'btn btn-text btn-sm map-saved-icon-btn map-saved-icon-btn-danger'
        delBtn.setAttribute('data-testid', `map-trail-delete-${idx}`)
        delBtn.setAttribute('aria-label', t('common.delete'))
        delBtn.title = t('common.delete')
        delBtn.innerHTML = ICON_DELETE_SVG
        delBtn.addEventListener('click', () => {
          if (selectedSavedTrailId === trail.id) selectedSavedTrailId = ''
          if (trailRenameDraft?.id === trail.id) trailRenameDraft = null
          riderPlacesStore.deleteTrail(trail.id)
          syncSavedTrailLayer()
        })
        actions.appendChild(delBtn)

        card.appendChild(actions)

        if (isRenaming && trailRenameDraft) {
          const renameBox = document.createElement('div')
          renameBox.className = 'map-route-concertina'
          renameBox.setAttribute('data-testid', 'map-trail-rename-editor')

          const nameInput = document.createElement('input')
          nameInput.type = 'text'
          nameInput.setAttribute('data-testid', 'map-trail-rename-input')
          nameInput.placeholder = t('map.nav_trail_name_placeholder')
          nameInput.value = trailRenameDraft.name
          nameInput.addEventListener('input', (e) => {
            if (trailRenameDraft) trailRenameDraft.name = e.target.value
          })
          renameBox.appendChild(nameInput)

          const renameActions = document.createElement('div')
          renameActions.className = 'map-place-editor-actions'

          const saveBtn = document.createElement('button')
          saveBtn.type = 'button'
          saveBtn.className = 'btn btn-primary btn-sm'
          saveBtn.setAttribute('data-testid', 'map-trail-rename-save-btn')
          saveBtn.textContent = t('map.nav_save_changes')
          saveBtn.addEventListener('click', () => {
            if (!trailRenameDraft) return
            const nextName = nameInput.value.trim() || trailRenameDraft.name.trim()
            const idToUpdate = trailRenameDraft.id
            trailRenameDraft = null
            riderPlacesStore.saveTrail({ id: idToUpdate, name: nextName })
          })
          renameActions.appendChild(saveBtn)

          const cancelBtn = document.createElement('button')
          cancelBtn.type = 'button'
          cancelBtn.className = 'btn btn-secondary btn-sm'
          cancelBtn.setAttribute('data-testid', 'map-trail-rename-cancel-btn')
          cancelBtn.textContent = t('common.cancel')
          cancelBtn.addEventListener('click', () => {
            trailRenameDraft = null
            renderPlacesRoutesPanel()
          })
          renameActions.appendChild(cancelBtn)

          renameBox.appendChild(renameActions)
          card.appendChild(renameBox)
        }

        list.appendChild(card)
      })
      trailsSection.appendChild(list)
      gridEl.appendChild(trailsSection)
    }

    if (gridEl.childNodes.length > 0) {
      placesRoutesPanelEl.appendChild(gridEl)
    }
    updateGeohashPickUiState()
  }

  function syncSavedPlaceMarkers() {
    if (!leafletMap || !leafletModRef || !savedPlacesLayer) return
    const L = leafletModRef
    savedPlacesLayer.clearLayers()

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
        if (applyPickedMapGeohash(place.geohash)) return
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

  function ensureWaypointsBarShell() {
    if (waypointsBarRefs) return waypointsBarRefs
    waypointsBarEl.innerHTML = ''

    const headerRow = document.createElement('div')
    headerRow.className = 'map-nav-waypoints-header'

    const titleEl = document.createElement('strong')
    titleEl.className = 'map-nav-waypoints-title'
    headerRow.appendChild(titleEl)

    const headerActions = document.createElement('div')
    headerActions.className = 'map-nav-waypoints-actions'

    const showArrowBtn = document.createElement('button')
    showArrowBtn.type = 'button'
    showArrowBtn.className = 'btn btn-primary btn-sm'
    showArrowBtn.setAttribute('data-testid', 'map-nav-bar-show-arrow')
    showArrowBtn.addEventListener('click', () => {
      riderNavigation.requestCompassPermissionIfNeeded()
      riderNavigation.openOverlay()
    })
    headerActions.appendChild(showArrowBtn)

    const clearBtn = document.createElement('button')
    clearBtn.type = 'button'
    clearBtn.className = 'btn btn-secondary btn-sm'
    clearBtn.setAttribute('data-testid', 'map-nav-clear')
    clearBtn.addEventListener('click', () => {
      riderNavigation.clear()
    })
    headerActions.appendChild(clearBtn)

    headerRow.appendChild(headerActions)
    waypointsBarEl.appendChild(headerRow)

    const chipsEl = document.createElement('div')
    chipsEl.className = 'map-nav-waypoints-chips'
    waypointsBarEl.appendChild(chipsEl)

    const saveRow = document.createElement('div')
    saveRow.className = 'map-route-save-row'

    const routeNameInput = document.createElement('input')
    routeNameInput.type = 'text'
    routeNameInput.setAttribute('data-testid', 'map-route-name-input')
    routeNameInput.value = routeNameDraft
    routeNameInput.addEventListener('input', (e) => {
      routeNameDraft = e.target.value
    })
    saveRow.appendChild(routeNameInput)

    const saveRouteBtn = document.createElement('button')
    saveRouteBtn.type = 'button'
    saveRouteBtn.className = 'btn btn-secondary btn-sm'
    saveRouteBtn.setAttribute('data-testid', 'map-route-save-btn')
    saveRouteBtn.addEventListener('click', () => {
      const liveWaypoints = riderNavigation.getState().waypoints || []
      const stops = liveWaypoints.map((wp) => ({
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

    waypointsBarRefs = {
      titleEl,
      showArrowBtn,
      clearBtn,
      chipsEl,
      routeNameInput,
      saveRouteBtn
    }
    return waypointsBarRefs
  }

  function getCompletedRouteFocusGeohashes(navState) {
    if (!navState || navState.active) return []
    const ghList = []
    if (Array.isArray(navState.reviewTrail)) {
      navState.reviewTrail.forEach((pt) => {
        if (pt?.geohash) ghList.push(pt.geohash)
      })
    }
    if (Array.isArray(navState.reviewWaypoints)) {
      navState.reviewWaypoints.forEach((gh) => {
        if (gh) ghList.push(gh)
      })
    }
    return ghList
  }

  function renderWaypointsBar(navStateOverride) {
    const navState = navStateOverride || riderNavigation.getState()
    const currentLocale = getLocale()
    if (currentLocale !== lastLocateBtnLocale) {
      lastLocateBtnLocale = currentLocale
      locateBtnEl.setAttribute('aria-label', t('map.center_my_location'))
      locateBtnEl.title = t('map.center_my_location')
    }
    const activePathCount =
      navState.active && Array.isArray(navState.pathGeohashes) ? navState.pathGeohashes.length : 0
    const reviewTrailCount =
      !navState.active && Array.isArray(navState.reviewTrail) ? navState.reviewTrail.length : 0
    const shownPathCount = activePathCount > 0 ? activePathCount : reviewTrailCount

    if (shownPathCount !== lastPathCount) {
      lastPathCount = shownPathCount
      if (shownPathCount > 0) {
        mapCanvasEl.setAttribute('data-nav-path-count', String(shownPathCount))
      } else {
        mapCanvasEl.removeAttribute('data-nav-path-count')
      }
    }
    if (reviewTrailCount !== lastReviewTrailCount || currentLocale !== lastReviewTrailLocale) {
      lastReviewTrailCount = reviewTrailCount
      lastReviewTrailLocale = currentLocale
      if (reviewTrailCount > 0) {
        mapCanvasEl.setAttribute('data-nav-review-trail-count', String(reviewTrailCount))
        reviewTrailLabelEl.textContent = t('map.nav_review_trail_label')
        reviewTrailNameInputEl.placeholder = t('map.nav_trail_name_placeholder')
        reviewTrailSaveBtnEl.textContent = t('map.nav_save_trail')
        reviewTrailBtnEl.textContent = t('map.nav_reviewed_btn')
        reviewTrailBarEl.hidden = false
      } else {
        mapCanvasEl.removeAttribute('data-nav-review-trail-count')
        reviewTrailBarEl.hidden = true
      }
    }

    const completedGeohashes = getCompletedRouteFocusGeohashes(navState)
    const completedSig =
      completedGeohashes.length > 0
        ? `${completedGeohashes.length}:${completedGeohashes[0]}:${
            completedGeohashes[completedGeohashes.length - 1]
          }`
        : ''
    if (completedSig && completedSig !== lastFittedReviewTrailSig) {
      lastFittedReviewTrailSig = completedSig
      focusMapOnGeohashes(completedGeohashes)
    } else if (!completedSig) {
      lastFittedReviewTrailSig = ''
    }

    const waypoints = navState.waypoints || []
    if (waypoints.length === 0) {
      waypointsBarEl.hidden = true
      return
    }

    const refs = ensureWaypointsBarShell()
    waypointsBarEl.hidden = false

    const sig = `${getLocale()}|${waypoints
      .map(
        (wp, idx) =>
          `${wp.id}|${wp.label}|${wp.geohash}|${wp.reached}|${
            idx === navState.activeIndex && !navState.completed
          }`
      )
      .join(';')}`
    if (sig === lastWaypointsSignature) return
    lastWaypointsSignature = sig

    refs.titleEl.textContent = t('map.nav_waypoints_heading', { count: waypoints.length })
    refs.showArrowBtn.textContent = t('map.nav_show_arrow')
    refs.clearBtn.textContent = t('map.nav_clear_route')
    refs.routeNameInput.placeholder = t('map.nav_route_name_placeholder')
    refs.saveRouteBtn.textContent = t('map.nav_save_route')

    refs.chipsEl.innerHTML = ''
    waypoints.forEach((wp, idx) => {
      const chip = document.createElement('span')
      const isActive = idx === navState.activeIndex && !navState.completed
      chip.className = 'map-nav-waypoint-chip'
      if (wp.reached) chip.classList.add('is-reached')
      if (isActive) chip.classList.add('is-active')
      chip.setAttribute('data-testid', `map-nav-wp-chip-${idx}`)
      chip.addEventListener('click', (e) => {
        if (e.target?.closest?.('.map-nav-waypoint-remove')) return
        focusMapOnGeohashes([wp], { scrollIntoView: true })
      })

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
      removeBtn.addEventListener('click', (e) => {
        e.stopPropagation()
        riderNavigation.removeWaypoint(wp.id)
      })
      chip.appendChild(removeBtn)

      refs.chipsEl.appendChild(chip)
    })
  }

  function syncWaypointMarkers(navStateOverride) {
    if (!leafletMap || !leafletModRef || !waypointsLayer) return
    const L = leafletModRef

    const navState = navStateOverride || riderNavigation.getState()
    const waypoints = navState.waypoints || []
    const activeTrail =
      navState.active && Array.isArray(navState.pathPoints) && navState.pathPoints.length > 0
        ? navState.pathPoints
        : []
    const reviewTrail =
      !navState.active && Array.isArray(navState.reviewTrail) && navState.reviewTrail.length > 0
        ? navState.reviewTrail
        : []
    const trailToDraw = activeTrail.length > 0 ? activeTrail : reviewTrail
    const isReviewMode = activeTrail.length === 0 && reviewTrail.length > 0
    const reviewTrailSig =
      reviewTrail.length > 0
        ? `${reviewTrail.length}:${reviewTrail[0].geohash}:${reviewTrail[reviewTrail.length - 1].geohash}`
        : ''
    const pathLen = activeTrail.length
    const mapSig = `${navState.active}|${navState.completed}|${navState.activeIndex}|${
      navState.currentGeohash || ''
    }|${navState.color?.hex || ''}|${pathLen}|${reviewTrailSig}|${waypoints
      .map((wp) => `${wp.id}:${wp.geohash}:${wp.reached}`)
      .join(';')}`
    if (mapSig === lastWaypointMapSignature) return
    lastWaypointMapSignature = mapSig

    if (reviewTrail.length === 0) {
      lastFittedReviewTrailSig = ''
    }

    waypointsLayer.clearLayers()
    if (waypoints.length === 0 && trailToDraw.length === 0) return

    if (trailToDraw.length > 0) {
      const liveBounds =
        !isReviewMode && navState.currentGeohash ? decodeNavGeohash(navState.currentGeohash) : null
      drawColorCodedTrailOnLayer(L, waypointsLayer, trailToDraw, {
        liveCoord: liveBounds ? [liveBounds.lat, liveBounds.lng] : null,
        liveColor: isReviewMode ? null : navState.color?.hex || null
      })
    }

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
        renderer: getCanvasRenderer(L),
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
    const gh = toNavGeohash(lat, lng)
    if (!gh) return null
    if (applyPickedMapGeohash(gh)) {
      testNavPopupHostEl.innerHTML = ''
      return null
    }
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

  function renderResultsLists(precomputedData = null) {
    const { activeShops, directoryPins } = precomputedData || getFilteredData()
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
        const initialGeohash =
          custLoc.geohash || String(localFirst.state?.profile?.geohash || '').trim()
        const fallbackCenter = getDefaultMapCenter(getLocale())
        const centerBounds = initialGeohash
          ? decodeGeohashBounds(initialGeohash)
          : fallbackCenter
        const initialZoom = initialGeohash ? 12 : fallbackCenter.zoom || 6

        leafletMap = L.map(mapCanvasEl).setView([centerBounds.lat, centerBounds.lng], initialZoom)
        L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap contributors'
        }).addTo(leafletMap)

        directoryPinsLayer = L.layerGroup().addTo(leafletMap)
        markersLayer = L.layerGroup().addTo(leafletMap)
        savedPlacesLayer = L.layerGroup().addTo(leafletMap)
        savedTrailLayer = L.layerGroup().addTo(leafletMap)
        waypointsLayer = L.layerGroup().addTo(leafletMap)
        routeEditLayer = L.layerGroup().addTo(leafletMap)

        leafletMap.on('click', (e) => {
          if (!e?.latlng) return
          const clickPt = leafletMap.latLngToContainerPoint(e.latlng)
          let latMargin = Infinity
          let lngMargin = Infinity
          const bounds = typeof leafletMap.getBounds === 'function' ? leafletMap.getBounds() : null
          const size = typeof leafletMap.getSize === 'function' ? leafletMap.getSize() : null
          if (bounds && size && size.x > 0 && size.y > 0) {
            const padPx = 24
            latMargin = ((bounds.getNorth() - bounds.getSouth()) / size.y) * padPx
            lngMargin = ((bounds.getEast() - bounds.getWest()) / size.x) * padPx
          }
          let nearest = null
          let bestDist = 14
          for (const d of decodedDirPinsForClick) {
            if (
              Math.abs(d.lat - e.latlng.lat) > latMargin ||
              Math.abs(d.lng - e.latlng.lng) > lngMargin
            ) {
              continue
            }
            const pt = leafletMap.latLngToContainerPoint([d.lat, d.lng])
            const pxDist = Math.hypot(pt.x - clickPt.x, pt.y - clickPt.y)
            if (pxDist < bestDist) {
              bestDist = pxDist
              nearest = d
            }
          }
          const targetLat = nearest ? nearest.lat : e.latlng.lat
          const targetLng = nearest ? nearest.lng : e.latlng.lng
          const targetGh = nearest ? nearest.geohash : toNavGeohash(targetLat, targetLng)
          const targetLabel = nearest ? nearest.name : ''
          if (applyPickedMapGeohash(targetGh)) return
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
          if (moveEndDebounceTimer !== null) clearTimeout(moveEndDebounceTimer)
          moveEndDebounceTimer = setTimeout(() => {
            moveEndDebounceTimer = null
            if (destroyed || !leafletMap) return
            const center = leafletMap.getCenter()
            if (!center) return
            const centerHash = encodeGeohash(center.lat, center.lng, 8)
            if (centerHash) loadDirectoryAround(centerHash)
          }, MAP_MOVEEND_DEBOUNCE_MS)
        })

        syncMapMarkers()
        syncSavedPlaceMarkers()
        syncSavedTrailLayer()
        syncWaypointMarkers()
        syncRouteEditPreviewMarkers()
        leafletMap.invalidateSize?.()
        if (sharedImport) {
          focusMapOnSharedImport()
        } else if (pendingFocusRequest) {
          focusMapOnGeohashes(pendingFocusRequest.items, pendingFocusRequest)
        } else {
          const initialNav = riderNavigation.getState()
          const initialWaypoints = initialNav.waypoints || []
          const completedGeohashes = getCompletedRouteFocusGeohashes(initialNav)
          if (initialWaypoints.length > 0) {
            focusMapOnGeohashes(initialWaypoints)
          } else if (completedGeohashes.length > 0) {
            focusMapOnGeohashes(completedGeohashes)
          }
        }
      })
      .catch(() => {})
  }

  function clearShareHashFromUrl() {
    if (typeof window === 'undefined' || !window.history?.replaceState) return
    if (!parseMapShareHash(window.location.hash)) return
    window.history.replaceState(
      window.history.state,
      '',
      `${window.location.pathname}${window.location.search}`
    )
  }

  function focusMapOnSharedImport() {
    if (!sharedImport) return
    if (sharedImport.type === 'place') {
      focusMapOnGeohashes([sharedImport.place], { singleZoom: 15 })
      return
    }
    if (sharedImport.type === 'route') {
      focusMapOnGeohashes(sharedImport.route.stops, { singleZoom: 15 })
    }
  }

  function applyIncomingShareHash() {
    if (typeof window === 'undefined') return
    const parsed = parseMapShareHash(window.location.hash)
    if (!parsed) return
    sharedImport = parsed
    if (parsed.type === 'route') {
      riderNavigation.loadRouteWaypoints(parsed.route.stops, { start: false })
    }
    renderPlacesRoutesPanel()
    focusMapOnSharedImport()
  }

  const onHashChange = () => {
    applyIncomingShareHash()
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('hashchange', onHashChange)
  }

  applyIncomingShareHash()
  renderToolbar()
  renderLocationPanel()
  syncMapMarkers()
  renderWaypointsBar()
  renderPlacesRoutesPanel()
  renderResultsLists()
  loadDirectoryAround(getAnchorGeohash())
  initLeafletMap()
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('bikefix-rider-nav-ready'))
  }

  const unsubNav = riderNavigation.subscribe((navState) => {
    renderWaypointsBar(navState)
    if (navState.active && navState.overlayVisible) return
    syncWaypointMarkers(navState)
  })

  const unsubPlaces = riderPlacesStore.subscribe(() => {
    renderPlacesRoutesPanel()
    syncSavedPlaceMarkers()
    syncSavedTrailLayer()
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
          const filteredData = getFilteredData()
          syncMapMarkers(filteredData)
          renderResultsLists(filteredData)
        })
      : null

  const unsubLocal = localFirst.subscribe((detail) => {
    if (detail?.type === 'chat_read') return
    const custLoc = localFirst.getCustomerLocation()
    if (custLoc.geohash) loadDirectoryAround(custLoc.geohash)
    renderToolbar()
    const filteredData = getFilteredData()
    syncMapMarkers(filteredData)
    renderWaypointsBar()
    if (
      !routeEditorDraft &&
      !placeEditorDraft &&
      !trailRenameDraft &&
      (typeof document === 'undefined' || !placesRoutesPanelEl.contains(document.activeElement))
    ) {
      renderPlacesRoutesPanel()
    }
    syncSavedPlaceMarkers()
    syncWaypointMarkers()
    renderResultsLists(filteredData)
  })

  return () => {
    destroyed = true
    if (searchDebounceTimer !== null) {
      clearTimeout(searchDebounceTimer)
      searchDebounceTimer = null
    }
    if (moveEndDebounceTimer !== null) {
      clearTimeout(moveEndDebounceTimer)
      moveEndDebounceTimer = null
    }
    dirPinsCanvasRenderer = null
    if (typeof window !== 'undefined') {
      window.removeEventListener('hashchange', onHashChange)
    }
    if (leafletMap) {
      try {
        leafletMap.remove()
      } catch {
        // ignore
      }
      leafletMap = null
    }
    directoryShops = []
    remotePublicShops = []
    decodedDirPinsForClick = []
    markersLayer = null
    directoryPinsLayer = null
    savedPlacesLayer = null
    savedTrailLayer = null
    waypointsLayer = null
    routeEditLayer = null
    leafletModRef = null
    pendingFocusRequest = null
    unsubNav()
    unsubPlaces()
    unsubLocal()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
  }
}
