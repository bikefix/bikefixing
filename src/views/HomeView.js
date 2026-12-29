import localFirst, {
  DEFAULT_SHOP_ID,
  DEFAULT_SHOP_NAME,
  DEFAULT_SHOP_PUBLIC_KEY,
  decodeGeohashBounds,
  encodeGeohash,
  getDistanceBetweenGeohashesKm
} from '../localFirst.js'
import { renderSafeMarkdown } from '../markdown.js'
import { deduplicateDirectoryShops } from '../core/geoPricing.js'
import { loadDirectoryShopsForGeohash, loadUkDirectoryShops } from '../core/ukDirectoryLookup.js'
import { slugToShopId, getShopBookingPath, escapeHtml, navigateApp } from './viewUtils.js'
import { buildDirectoryShopPopupHtml, mergeDirectoryShopLists } from './utils/directoryMapHelpers.js'
import { getDefaultMapCenter, getLocale, t, tn } from '../i18n/index.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput,
  formatGeohashAreaHint
} from '../postcodeLookup.js'

const DEFAULT_BIKEBOOK_URL = 'https://bikebook.co.uk/mechanic/bikefix/book'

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
  if (deepLinkedShopId && !localFirst.isWorkshopStaffRole()) {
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
  bookBtn.textContent = t('home.book_in')
  bookWrap.appendChild(bookBtn)
  viewEl.appendChild(bookWrap)

  function updateBookInLink() {
    const activeShopId = localFirst.isWorkshopStaffRole()
      ? localFirst.getActiveShopId()
      : localFirst.getSelectedShopId()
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

  let remotePublicShops = []
  let verifiedDefaultBundleKey = ''
  let verifiedDefaultPages = []
  let showShopMap = false
  let shopMapSearchQuery = ''
  let shopSearchQuery = ''
  let showLocationPanel = false
  let locationStatusMsg = ''
  let autoDownloadedThisVisit = false
  let leafletMap = null
  let ukDirectoryShops = Array.isArray(app?.ukDirectoryShops) ? app.ukDirectoryShops : []
  let loadedDirectoryCellKey = Array.isArray(app?.ukDirectoryShops) ? '__preloaded__' : ''
  let lastShopBarSignature = ''
  let lastPagesSignature = ''

  function ensureUkDirectoryLoaded() {
    if (localFirst.isWorkshopStaffRole() || loadedDirectoryCellKey === '__preloaded__') return
    const custGeohash = localFirst.getCustomerLocation()?.geohash || ''
    const fallbackCenter = getDefaultMapCenter(getLocale())
    const nearGeohash = custGeohash || encodeGeohash(fallbackCenter.lat, fallbackCenter.lng, 8)
    const cellKey = nearGeohash.slice(0, 3)
    if (cellKey === loadedDirectoryCellKey) return
    loadedDirectoryCellKey = cellKey
    loadUkDirectoryShops({ preloaded: app?.ukDirectoryShops, nearGeohash })
      .then((list) => {
        if (viewEl.isConnected && !localFirst.isWorkshopStaffRole()) {
          ukDirectoryShops = list
          if (!localFirst.getSelectedShopId()) {
            renderShopSelectorBar()
          }
        }
      })
      .catch(() => {})
  }
  ensureUkDirectoryLoaded()

  let mapGeoRequested = false
  function maybeRequestMapLocation() {
    if (mapGeoRequested) return
    const loc = localFirst.getCustomerLocation()
    if (loc.geohash && !loc.autoUpdateOnVisit) return
    mapGeoRequested = true
    localFirst
      .requestBrowserCustomerLocation()
      .then((res) => {
        if (!showShopMap || !res || !res.geohash || !viewEl.isConnected) return
        const canvasEl = shopMapWrapEl.querySelector('#customer-shop-map')
        if (canvasEl) {
          canvasEl.setAttribute('data-center-geohash', res.geohash)
        }
        if (leafletMap && typeof leafletMap.setView === 'function') {
          leafletMap.setView([res.lat, res.lng], 12)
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
          Number(b.instantBookingUpdatedAt || 0) || Number(existing?.instantBookingUpdatedAt || 0) || 0,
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
    if (localFirst.isWorkshopStaffRole()) return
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

  async function startShopChatFromHome(shop, triggerBtn = null) {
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
      renderShopSelectorBar()
    } finally {
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false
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

  function renderShopMap(shops, allActiveShops = shops) {
    const mapEligibleShops = shops.filter((s) => localFirst.isShopEligibleForPublicMap(s))
    const directoryPins = deduplicateDirectoryShops(ukDirectoryShops, allActiveShops)
    if (!showShopMap || (mapEligibleShops.length === 0 && directoryPins.length === 0)) {
      destroyLeafletMap()
      shopMapWrapEl.style.display = 'none'
      shopMapWrapEl.innerHTML = ''
      return
    }

    const selectedShopId = localFirst.getSelectedShopId()
    const custLoc = localFirst.getCustomerLocation()
    shopMapWrapEl.style.display = ''
    destroyLeafletMap()
    shopMapWrapEl.innerHTML = ''

    const mapCanvas = document.createElement('div')
    mapCanvas.id = 'customer-shop-map'
    mapCanvas.setAttribute('data-testid', 'customer-shop-map')
    if (custLoc.geohash) {
      mapCanvas.setAttribute('data-center-geohash', custLoc.geohash)
    }
    mapCanvas.className = 'customer-shop-map-canvas'
    shopMapWrapEl.appendChild(mapCanvas)

    // Map search input: filters shops by name or their public parts
    if (shops.length > 1) {
      const mapSearchInput = document.createElement('input')
      mapSearchInput.type = 'search'
      mapSearchInput.id = 'shop-map-search-input'
      mapSearchInput.className = 'jobs-search-input'
      mapSearchInput.placeholder = t('home.map_search_placeholder')
      mapSearchInput.value = shopMapSearchQuery
      shopMapWrapEl.appendChild(mapSearchInput)

      mapSearchInput.addEventListener('input', (e) => {
        const nextValue = e.target.value
        const cursor = e.target.selectionStart
        shopMapSearchQuery = nextValue
        renderShopMap(shops, allActiveShops)
        const refocused = shopMapWrapEl.querySelector('#shop-map-search-input')
        if (refocused) {
          refocused.focus({ preventScroll: true })
          const pos = typeof cursor === 'number' ? cursor : refocused.value.length
          try {
            refocused.setSelectionRange(pos, pos)
          } catch {
            // ignore (some input types/browsers)
          }
        }
      })
    }

    const pinsList = document.createElement('div')
    pinsList.className = 'map-shop-pins-list'
    const q = shopMapSearchQuery.toLowerCase().trim()
    const filteredShops = q
      ? shops.filter((shop) => {
          const nameMatch = String(shop.shopName || '').toLowerCase().includes(q)
          const partsMatch = Array.isArray(shop.publicParts)
            ? shop.publicParts.some(
                (p) =>
                  p &&
                  [p.title, p.make, p.model, p.category, p.supplierPartNo, p.id]
                    .filter(Boolean)
                    .some((f) => String(f).toLowerCase().includes(q))
              )
            : false
          return nameMatch || partsMatch
        })
      : shops

    const hasCustLoc = Boolean(custLoc.geohash)

    // Sort nearest first when customer location is shared
    const sortedShops = hasCustLoc
      ? [...filteredShops].sort((a, b) => {
          const distA = a.geohash
            ? getDistanceBetweenGeohashesKm(custLoc.geohash, a.geohash) || Infinity
            : Infinity
          const distB = b.geohash
            ? getDistanceBetweenGeohashesKm(custLoc.geohash, b.geohash) || Infinity
            : Infinity
          return distA - distB
        })
      : filteredShops

    sortedShops.forEach((shop) => {
      const group = document.createElement('span')
      group.className = 'map-shop-pin-group'
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className =
        shop.shopId === selectedShopId ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
      btn.setAttribute('data-testid', `map-shop-pin-${shop.shopId}`)
      const hoursText = shop.openingHours ? ` · ${shop.openingHours}` : ''
      const partsText =
        shop.publicPartCount > 0 ? ` · ${tn('home.menu_items_count', shop.publicPartCount)}` : ''
      const isShopVerified = Boolean(shop.verifiedShop || Number(shop.verifiedCustomerCount || 0) >= 3)
      const verifiedPinText = isShopVerified ? ` · ✓ ${t('home.verified')}` : ''
      const instantPinText = shop.instantBookingEnabled
        ? ` · ⚡ ${
            shop.instantBookingSince
              ? t('home.instant_booking_since', { since: shop.instantBookingSince })
              : t('home.instant_booking')
          }`
        : ''
      const distText = hasCustLoc && shop.geohash
        ? ` · ${getDistanceBetweenGeohashesKm(custLoc.geohash, shop.geohash).toFixed(1)} km`
        : ''
      btn.textContent = `📍 ${shop.shopName}${distText}${hoursText}${partsText}${verifiedPinText}${instantPinText}`
      btn.title = shop.geohash
        ? `${shop.shopName} — ${shop.geohash}${distText.replace(' · ', ' · ')}`
        : shop.shopName
      btn.addEventListener('click', () => {
        selectShop(shop)
      })
      group.appendChild(btn)

      // Center-on-map link when customer has location
      if (hasCustLoc && shop.geohash) {
        const centerBtn = document.createElement('button')
        centerBtn.type = 'button'
        centerBtn.className = 'btn btn-text btn-sm map-shop-center-btn'
        centerBtn.setAttribute('data-testid', `btn-map-center-${shop.shopId}`)
        centerBtn.title = t('home.map_center_title', { shopName: shop.shopName })
        centerBtn.textContent = `⎋ ${t('home.map_center')}`
        centerBtn.addEventListener('click', (e) => {
          e.stopPropagation()
          const b = decodeGeohashBounds(shop.geohash)
          if (b && leafletMap && typeof leafletMap.setView === 'function') {
            leafletMap.setView([b.lat, b.lng], 13)
          }
        })
        group.appendChild(centerBtn)
      }

      const chatBtn = document.createElement('button')
      chatBtn.type = 'button'
      chatBtn.className = 'btn btn-primary btn-sm map-shop-chat-btn'
      chatBtn.setAttribute('data-testid', `btn-map-chat-${shop.shopId}`)
      chatBtn.setAttribute('aria-label', t('home.chat_with_shop', { shopName: shop.shopName }))
      chatBtn.title = t('home.start_encrypted_chat', { shopName: shop.shopName })
      chatBtn.textContent = `💬 ${t('common.chat')}`
      chatBtn.addEventListener('click', () => {
        startShopChatFromHome(shop, chatBtn)
      })
      group.appendChild(chatBtn)
      pinsList.appendChild(group)
    })
    shopMapWrapEl.appendChild(pinsList)

    if (directoryPins.length > 0) {
      const dirNote = document.createElement('p')
      dirNote.className = 'panel-hint'
      dirNote.setAttribute('data-testid', 'map-directory-summary')
      dirNote.style.margin = '6px 0 0'
      dirNote.textContent = t('home.map_directory_summary', {
        activeCount: filteredShops.length,
        dirCount: directoryPins.length
      })
      shopMapWrapEl.appendChild(dirNote)
    }

    // Load Leaflet interactively in real browser environments
    if (typeof window !== 'undefined' && !window.__VITEST__) {
      Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
        .then(([leafletMod]) => {
          const L = leafletMod.default || leafletMod
          if (!L || !mapCanvas.isConnected) return
          const hasCustLoc = Boolean(custLoc.geohash)
          const fallbackCenter = getDefaultMapCenter(getLocale())
          const centerBounds = hasCustLoc
            ? decodeGeohashBounds(custLoc.geohash)
            : mapEligibleShops.length > 0
              ? decodeGeohashBounds(mapEligibleShops[0].geohash)
              : fallbackCenter
          const defaultZoom = hasCustLoc
            ? 12
            : mapEligibleShops.length > 0
              ? 12
              : fallbackCenter.zoom || 6
          leafletMap = L.map(mapCanvas).setView([centerBounds.lat, centerBounds.lng], defaultZoom)
          L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
            attribution: '&copy; OpenStreetMap contributors'
          }).addTo(leafletMap)

          if (hasCustLoc) {
            const userLocRenderer = L.canvas({ padding: 0.5 })
            L.circleMarker([centerBounds.lat, centerBounds.lng], {
              renderer: userLocRenderer,
              interactive: false,
              radius: 7,
              weight: 2,
              color: '#7c3aed',
              fillColor: '#a855f7',
              fillOpacity: 0.85
            }).addTo(leafletMap)
          }

          if (directoryPins.length > 0) {
            const canvasRenderer = L.canvas({ padding: 0.5 })
            const decodedDirPins = directoryPins.map((d) => {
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
            decodedDirPins.forEach((d) => {
              L.circleMarker([d.lat, d.lng], {
                renderer: canvasRenderer,
                interactive: false,
                radius: 5,
                weight: 1,
                color: '#475569',
                fillColor: '#94a3b8',
                fillOpacity: 0.7
              }).addTo(leafletMap)
            })
            leafletMap.on('click', (e) => {
              if (!e?.latlng) return
              const clickPt = leafletMap.latLngToContainerPoint(e.latlng)
              let nearest = null
              let bestDist = 14
              for (const d of decodedDirPins) {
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
            const loadedHomeCells = new Set([
              loadedDirectoryCellKey ||
                encodeGeohash(centerBounds.lat, centerBounds.lng, 8).slice(0, 3)
            ])
            leafletMap.on('moveend', () => {
              if (!leafletMap || loadedDirectoryCellKey === '__preloaded__') return
              const c = leafletMap.getCenter()
              if (!c) return
              const hash = encodeGeohash(c.lat, c.lng, 8)
              const cell = hash.slice(0, 3)
              if (!cell || loadedHomeCells.has(cell)) return
              loadedHomeCells.add(cell)
              loadDirectoryShopsForGeohash(hash)
                .then((incoming) => {
                  if (!viewEl.isConnected || !leafletMap || !Array.isArray(incoming) || !incoming.length) {
                    return
                  }
                  const before = ukDirectoryShops.length
                  ukDirectoryShops = mergeDirectoryShopLists(ukDirectoryShops, incoming)
                  if (ukDirectoryShops.length === before) return
                  const existingKeys = new Set(
                    decodedDirPins.map((d) => `${d.geohash}|${d.name.toLowerCase()}`)
                  )
                  const freshPins = deduplicateDirectoryShops(incoming, allActiveShops)
                  freshPins.forEach((d) => {
                    const key = `${d.geohash}|${String(d.name || '').toLowerCase()}`
                    if (existingKeys.has(key)) return
                    existingKeys.add(key)
                    const b = decodeGeohashBounds(d.geohash)
                    const pin = {
                      name: d.name,
                      geohash: d.geohash,
                      phone: d.phone || '',
                      openingHours: d.openingHours || '',
                      website: d.website || '',
                      lat: b.lat,
                      lng: b.lng
                    }
                    decodedDirPins.push(pin)
                    L.circleMarker([pin.lat, pin.lng], {
                      renderer: canvasRenderer,
                      interactive: false,
                      radius: 5,
                      weight: 1,
                      color: '#475569',
                      fillColor: '#94a3b8',
                      fillOpacity: 0.7
                    }).addTo(leafletMap)
                  })
                })
                .catch(() => {})
            })
          }

          const mapEligibleFiltered = filteredShops.filter((s) =>
            localFirst.isShopEligibleForPublicMap(s)
          )
          const latLngs = []
          mapEligibleFiltered.forEach((shop) => {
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
              tooltipParts.push(`✓ ${t('home.verified')}`)
            }
            if (shop.openingHours) tooltipParts.push(shop.openingHours)
            if (shop.publicPartCount > 0) {
              tooltipParts.push(tn('home.menu_items_count', shop.publicPartCount))
            }
            marker.bindTooltip(tooltipParts.join(' · '))
            marker.on('click', () => {
              selectShop(shop)
            })
          })
          if (!hasCustLoc && latLngs.length > 1) {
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
        <strong>&#128205; ${escapeHtml(t('home.your_location_heading'))}</strong>
        <button type="button" id="btn-close-customer-loc" class="btn btn-text btn-sm">${escapeHtml(t('common.close'))}</button>
      </div>
      <div class="form-row-3" style="margin-bottom: 8px;">
        <label class="form-field">
          <span>${escapeHtml(t('home.postcode_or_area'))}</span>
          <input
            type="text"
            id="input-customer-geohash"
            data-testid="input-customer-geohash"
            placeholder="${escapeHtml(t('home.postcode_placeholder'))}"
            value="${loc.geohash || ''}"
          />
        </label>
        <label class="form-field">
          <span>${escapeHtml(t('home.local_radius'))}</span>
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
            ${escapeHtml(t('home.use_my_gps'))}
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
        <button type="button" id="btn-save-customer-loc" data-testid="btn-save-customer-loc" class="btn btn-secondary btn-sm">
          ${escapeHtml(t('home.save_location'))}
        </button>
        <button type="button" id="btn-download-local-shops" data-testid="btn-download-local-shops" class="btn btn-primary btn-sm">
          ${escapeHtml(t('home.download_local_shops', { count: nearby.length }))}
        </button>
        ${locationStatusMsg ? `<span class="panel-hint" style="margin:0;">${escapeHtml(locationStatusMsg)}</span>` : ''}
      </div>
    `

    locPanelEl.querySelector('#btn-close-customer-loc')?.addEventListener('click', () => {
      showLocationPanel = false
      renderShopSelectorBar()
    })

    locPanelEl.querySelector('#btn-save-customer-loc')?.addEventListener('click', () => {
      const rawLoc = locPanelEl.querySelector('#input-customer-geohash')?.value.trim() || ''
      const radiusKm = Number(locPanelEl.querySelector('#select-customer-radius')?.value || 15)
      if (!rawLoc) {
        localFirst.setCustomerLocation({ geohash: '', radiusKm })
        locationStatusMsg = t('home.location_cleared')
        renderShopSelectorBar()
        return
      }
      if (isRawGeohashInput(rawLoc)) {
        localFirst.setCustomerLocation({ geohash: rawLoc, radiusKm })
        const hint = formatGeohashAreaHint(rawLoc)
        locationStatusMsg = t('home.location_set', {
          label: hint ? `${hint} (${rawLoc})` : rawLoc,
          radius: radiusKm
        })
        renderShopSelectorBar()
        return
      }
      locationStatusMsg = t('home.location_looking_up', { query: rawLoc })
      renderCustomerLocationPanel()
      resolveLocationInput(rawLoc)
        .then((res) => {
          const hash = res?.geohash || resolveLocationSync(rawLoc)
          if (!hash) {
            locationStatusMsg = t('home.location_not_found_hint', { query: rawLoc })
            renderCustomerLocationPanel()
            return
          }
          localFirst.setCustomerLocation({
            geohash: hash,
            locationLabel: res?.label || '',
            radiusKm
          })
          locationStatusMsg = t('home.location_set', {
            label: res?.label || hash,
            radius: radiusKm
          })
          renderShopSelectorBar()
        })
        .catch(() => {
          locationStatusMsg = t('home.location_not_found', { query: rawLoc })
          renderCustomerLocationPanel()
        })
    })

    locPanelEl.querySelector('#btn-update-customer-geo')?.addEventListener('click', () => {
      locationStatusMsg = t('home.finding_location')
      renderCustomerLocationPanel()
      localFirst
        .requestBrowserCustomerLocation()
        .then((updated) => {
          locationStatusMsg = t('home.updated_location', { geohash: updated.geohash })
          renderShopSelectorBar()
        })
        .catch((err) => {
          locationStatusMsg = err.message || t('home.location_unavailable')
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
          locationStatusMsg = t('home.downloaded_shops_short', {
            count: res.downloadedShops.length
          })
          renderShopSelectorBar()
        })
      }
    })

    locPanelEl.querySelector('#btn-download-local-shops')?.addEventListener('click', () => {
      const rawLoc = locPanelEl.querySelector('#input-customer-geohash')?.value.trim() || ''
      const radiusKm = Number(locPanelEl.querySelector('#select-customer-radius')?.value || 15)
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
            renderShopSelectorBar()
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
  }

  function renderShopSelectorBar() {
    // Bike shop selection only applies to cyclists/visitors, not shop owners, receptionists, or mechanics
    if (localFirst.isWorkshopStaffRole()) {
      if (lastShopBarSignature === 'staff') return
      lastShopBarSignature = 'staff'
      showShopMap = false
      showLocationPanel = false
      destroyLeafletMap()
      shopBarEl.style.display = 'none'
      shopBarEl.innerHTML = ''
      locPanelEl.style.display = 'none'
      locPanelEl.innerHTML = ''
      shopMapWrapEl.style.display = 'none'
      shopMapWrapEl.innerHTML = ''
      return
    }
    ensureUkDirectoryLoaded()
    const allShops = getMergedAvailableShops()
    // Customers may only select bike shops that have a Customer Menu (and, for public bundles, map eligibility)
    let shops = allShops.filter(
      (s) =>
        localFirst.hasCustomerMenu(s) &&
        (s._bundle ? localFirst.isShopEligibleForPublicMap(s) : true)
    )
    // Filter by shop search query (name or public parts/services)
    const q = shopSearchQuery.toLowerCase().trim()
    if (q) {
      shops = shops.filter((shop) => {
        const nameMatch = String(shop.shopName || '').toLowerCase().includes(q)
        const partsMatch = Array.isArray(shop.publicParts)
          ? shop.publicParts.some(
              (p) =>
                p &&
                [p.title, p.make, p.model, p.category, p.supplierPartNo, p.id]
                  .filter(Boolean)
                  .some((f) => String(f).toLowerCase().includes(q))
            )
          : false
        return nameMatch || partsMatch
      })
    }
    const selectedShopId = localFirst.getSelectedShopId()
    const custLoc = localFirst.getCustomerLocation()
    const hasMappedShops = shops.some((s) => localFirst.isShopEligibleForPublicMap(s))
    const directoryPinsForBar = deduplicateDirectoryShops(ukDirectoryShops, allShops)
    const activeShopForSig = selectedShopId
      ? shops.find((s) => s.shopId === selectedShopId) ||
        allShops.find((s) => s.shopId === selectedShopId)
      : null
    const shopBarSignature = JSON.stringify({
      showLocationPanel,
      showShopMap,
      shopSearchQuery,
      shopMapSearchQuery,
      selectedShopId,
      selectedShopPk: Boolean(localFirst.getSelectedShopPublicKey()),
      loc: [
        custLoc.geohash || '',
        custLoc.radiusKm || 0,
        Boolean(custLoc.autoUpdateOnVisit),
        Boolean(custLoc.autoDownloadNearby)
      ],
      locationStatusMsg,
      hasMappedShops,
      dirCount: directoryPinsForBar.length,
      shops: shops.slice(0, 10).map((s) => [
        s.shopId,
        s.shopName,
        s.distanceKm,
        Boolean(s.verifiedShop),
        Number(s.verifiedCustomerCount || 0),
        Boolean(s.instantBookingEnabled),
        s.instantBookingSince || '',
        s.openingHours || ''
      ]),
      activeShop: activeShopForSig
        ? [
            activeShopForSig.shopId,
            activeShopForSig.shopName,
            activeShopForSig.openingHours || '',
            Boolean(activeShopForSig.verifiedShop),
            Number(activeShopForSig.verifiedCustomerCount || 0),
            Boolean(activeShopForSig.instantBookingEnabled),
            activeShopForSig.instantBookingSince || '',
            Boolean(activeShopForSig.bookingEncryptionPublicKey || activeShopForSig._bundle?.bookingEncryptionPublicKey)
          ]
        : null
    })
    if (shopBarSignature === lastShopBarSignature) return
    lastShopBarSignature = shopBarSignature

    shopBarEl.style.display = ''
    shopBarEl.innerHTML = ''

    const locBtn = document.createElement('button')
    locBtn.type = 'button'
    locBtn.id = 'btn-toggle-customer-location'
    locBtn.className = showLocationPanel ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
    locBtn.setAttribute('data-testid', 'btn-toggle-customer-location')
    const locAreaHint =
      custLoc.locationLabel || (custLoc.geohash ? formatGeohashAreaHint(custLoc.geohash) : '')
    const locShortLabel = locAreaHint ? locAreaHint.split(' · ')[0] : custLoc.geohash
    locBtn.textContent = custLoc.geohash ? `📍 ${locShortLabel}` : `📍 ${t('common.location')}`
    if (custLoc.geohash) {
      locBtn.title = locAreaHint ? `${locAreaHint} (${custLoc.geohash})` : custLoc.geohash
    }
    locBtn.addEventListener('click', () => {
      showLocationPanel = !showLocationPanel
      renderShopSelectorBar()
    })
    shopBarEl.appendChild(locBtn)

    // Shop search: filter public shops by name or their public parts/services
    const shopSearchInput = document.createElement('input')
    shopSearchInput.type = 'search'
    shopSearchInput.id = 'home-shop-search-input'
    shopSearchInput.className = 'jobs-search-input'
    shopSearchInput.placeholder = t('home.shop_search_placeholder')
    shopSearchInput.value = shopSearchQuery
    shopSearchInput.addEventListener('input', (e) => {
      shopSearchQuery = e.target.value
      renderShopSelectorBar()
    })
    shopBarEl.appendChild(shopSearchInput)

    // If a bike shop is already selected, hide the "Select Bike Shop" dropdown & map picker
    // (the persistent footer shows the selected shop with an × button to clear/switch it)
    if (!selectedShopId && shops.length > 0) {
      const dropdownShops = shops.slice(0, 3)
      const label = document.createElement('label')
      label.className = 'customer-shop-label'
      const span = document.createElement('span')
      span.textContent = shops.length > 3 ? t('home.nearest_3_shops') : t('common.bike_shop')
      label.appendChild(span)

      const select = document.createElement('select')
      select.id = 'customer-shop-select'
      select.className = 'form-select'
      select.setAttribute('data-testid', 'customer-shop-select')

      const defaultOpt = document.createElement('option')
      defaultOpt.value = ''
      defaultOpt.textContent = t('home.default_bikefix_option')
      select.appendChild(defaultOpt)

      dropdownShops.forEach((shop) => {
        const opt = document.createElement('option')
        opt.value = shop.shopId
        opt.textContent =
          shop.distanceKm !== null ? `${shop.shopName} (${shop.distanceKm} km)` : shop.shopName
        select.appendChild(opt)
      })

      select.addEventListener('change', () => {
        const chosen = dropdownShops.find((s) => s.shopId === select.value)
        selectShop(chosen || null)
      })

      label.appendChild(select)
      shopBarEl.appendChild(label)
    }

    if (!selectedShopId && (hasMappedShops || directoryPinsForBar.length > 0)) {
      const mapBtn = document.createElement('button')
      mapBtn.type = 'button'
      mapBtn.id = 'btn-toggle-shop-map'
      mapBtn.className = showShopMap ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'
      mapBtn.setAttribute('data-testid', 'btn-toggle-shop-map')
      mapBtn.textContent = showShopMap ? t('home.hide_map') : t('home.show_map')
      mapBtn.addEventListener('click', () => {
        showShopMap = !showShopMap
        if (showShopMap) {
          maybeRequestMapLocation()
        }
        renderShopSelectorBar()
      })
      shopBarEl.appendChild(mapBtn)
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
          ? `✓ ${t('home.verified_shop_label', { shopName: activeShop.shopName })}${hoursSuffix}`
          : hasPk
            ? `${activeShop.shopName}${hoursSuffix}`
            : t('home.showing_shop_content', { shopName: `${activeShop.shopName}${hoursSuffix}` })
        shopBarEl.appendChild(badge)
        if (activeShop.instantBookingEnabled) {
          const instantBadge = document.createElement('span')
          instantBadge.className = 'shared-badge'
          instantBadge.setAttribute('data-testid', 'home-instant-booking-badge')
          instantBadge.textContent = activeShop.instantBookingSince
            ? `⚡ ${t('home.instant_booking_since', { since: activeShop.instantBookingSince })}`
            : `⚡ ${t('home.instant_booking')}`
          shopBarEl.appendChild(instantBadge)
        }
        if (
          activeShop.bookingEncryptionPublicKey ||
          activeShop._bundle?.bookingEncryptionPublicKey ||
          localFirst.isShopEligibleForPublicMap(activeShop)
        ) {
          const barChatBtn = document.createElement('button')
          barChatBtn.type = 'button'
          barChatBtn.className = 'btn btn-secondary btn-sm'
          barChatBtn.setAttribute('data-testid', 'btn-bar-chat-shop')
          barChatBtn.textContent = `💬 ${t('common.chat')}`
          barChatBtn.title = t('home.start_encrypted_chat', { shopName: activeShop.shopName })
          barChatBtn.addEventListener('click', () => {
            startShopChatFromHome(activeShop, barChatBtn)
          })
          shopBarEl.appendChild(barChatBtn)
        }
      }
    }

    renderCustomerLocationPanel()
    renderShopMap(selectedShopId ? [] : shops, allShops)
  }

  function renderPages() {
    updateBookInLink()
    renderShopSelectorBar()

    const path =
      params && params.shopSlug
        ? params.pageSlug
          ? `/${String(params.pageSlug).replace(/^\/+/, '')}`
          : '/'
        : (typeof window !== 'undefined' && window.location && window.location.pathname) || '/'

    const isStaffRole = localFirst.isWorkshopStaffRole()
    const isOwnerRole = localFirst.state?.role === 'shop'
    const staffShopId = isStaffRole ? localFirst.getActiveShopId() : ''
    const selectedShopId = isStaffRole ? '' : localFirst.getSelectedShopId()
    const extraPages = getAllExtraPages()
    let matchedShop = []
    if (isStaffRole && staffShopId) {
      // Workshop staff (owner, receptionist, mechanic) always use the bike shop they are part of.
      // Shop owners can also preview their own unpublished private drafts on the site.
      matchedShop = localFirst
        .getShopPages(staffShopId, extraPages, { includeUnpublished: isOwnerRole })
        .filter((sp) => urlMatchesPath(sp.url, path))
    } else if (selectedShopId) {
      matchedShop = localFirst
        .getVerifiedShopPages(selectedShopId, extraPages)
        .filter((sp) => urlMatchesPath(sp.url, path))
    }

    // If no shop is selected OR the shop doesn't have any pages showing on this path,
    // fall back to showing default "bikefix" (pinned to DEFAULT_SHOP_PUBLIC_KEY) pages!
    if (matchedShop.length === 0) {
      const defaultBikefixBundle = localFirst.findDefaultBikefixBundle(remotePublicShops)
      const bundleCacheKey = defaultBikefixBundle
        ? `${defaultBikefixBundle.shopId}|${defaultBikefixBundle.updatedAt || 0}|${defaultBikefixBundle.signature || ''}`
        : ''
      let defaultBikefixPages = []
      if (defaultBikefixBundle) {
        if (bundleCacheKey && bundleCacheKey === verifiedDefaultBundleKey) {
          defaultBikefixPages = verifiedDefaultPages
        } else if (
          localFirst.isLocalTestOrEmulatorEnv() &&
          Array.isArray(defaultBikefixBundle.pages)
        ) {
          defaultBikefixPages = defaultBikefixBundle.pages.filter(
            (sp) => sp && sp.published !== false
          )
        }
      } else {
        defaultBikefixPages = localFirst.getShopPages(DEFAULT_SHOP_ID)
      }
      if (defaultBikefixPages.length > 0) {
        matchedShop = defaultBikefixPages
          .filter((sp) => urlMatchesPath(sp.url, path))
          .map((sp) => ({
            ...sp,
            shopName: sp.shopName || defaultBikefixBundle?.shopName || DEFAULT_SHOP_NAME
          }))
      }
    }

    const matchedPages = matchedShop
      .sort((a, b) => +(a.Weight || 0) - +(b.Weight || 0))
      .map((p) => ({
        ...p,
        // Bike shop content is ALWAYS rendered through XSS-safe Markdown (raw HTML escaped)
        html: renderSafeMarkdown(p.content || '')
      }))

    const isBikeShopOwner = localFirst.state?.role === 'shop'
    const activeShopId = isBikeShopOwner ? String(localFirst.getActiveShopId() || '').trim() : ''
    const ownPublicKey = isBikeShopOwner ? String(localFirst.CLIENT_ID || '').trim() : ''
    const localOwnPagesById = new Map(
      (isBikeShopOwner && Array.isArray(localFirst.state?.shopPages)
        ? localFirst.state.shopPages
        : []
      )
        .filter((lp) => lp && lp.id && activeShopId && lp.shopId === activeShopId)
        .map((lp) => [lp.id, lp])
    )

    const pagesSignature = JSON.stringify({
      path,
      isBikeShopOwner,
      activeShopId,
      ownPublicKey,
      pages: matchedPages.map((page) => {
        const localOwnPage = activeShopId ? localOwnPagesById.get(page.id) : null
        const pageOwnerPk = String(page.ownerPublicKey || '').trim()
        const localOwnerPk = String(localOwnPage?.ownerPublicKey || '').trim()
        const matchesOwnAuthorKey =
          !pageOwnerPk ||
          (localOwnerPk ? pageOwnerPk === localOwnerPk : !ownPublicKey || pageOwnerPk === ownPublicKey)
        const canEdit = Boolean(
          isBikeShopOwner &&
            activeShopId &&
            page.shopId === activeShopId &&
            localOwnPage &&
            matchesOwnAuthorKey
        )
        return [
          page.id || '',
          page.title || '',
          page.html || '',
          page.image || '',
          page.image512 || '',
          page.imageThumb || '',
          page.shopId || '',
          page.shopName || '',
          page.published !== false,
          pageOwnerPk,
          canEdit
        ]
      })
    })
    if (pagesSignature === lastPagesSignature) return
    lastPagesSignature = pagesSignature

    gridEl.innerHTML = ''

    matchedPages.forEach((page) => {
      const col = document.createElement('div')
      col.className = 'page-col'

      const card = document.createElement('article')
      card.className = 'card card-text-variant shop-page-card'
      card.setAttribute('data-shop-page-id', page.id)

      const anchor = document.createElement('a')
      anchor.name = page.title || ''
      card.appendChild(anchor)

      if (page.image || page.image512) {
        const img = document.createElement('img')
        img.className = 'card-img'
        const resolvedFull = page.image || page.image512
        const medSrc = page.image512 || ''
        const resolvedMed = medSrc || resolvedFull

        // Tier 1: tiny 20px blurry colour placeholder while loading
        if (page.imageThumb) {
          img.style.backgroundImage = `url("${page.imageThumb}")`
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
      const isDefaultBikefixPage =
        page.ownerPublicKey === DEFAULT_SHOP_PUBLIC_KEY ||
        page.shopId === DEFAULT_SHOP_ID ||
        String(page.shopId || '').trim().toLowerCase() === DEFAULT_SHOP_NAME ||
        String(page.shopName || '').trim().toLowerCase() === DEFAULT_SHOP_NAME
      if (page.shopName && !isDefaultBikefixPage) {
        const shopBadge = document.createElement('span')
        shopBadge.className = 'local-badge'
        shopBadge.setAttribute('data-testid', 'shop-page-badge')
        shopBadge.style.marginLeft = '8px'
        shopBadge.style.fontSize = '0.75rem'
        shopBadge.textContent = page.shopName
        titleEl.appendChild(shopBadge)
      }
      if (page.published === false) {
        const draftBadge = document.createElement('span')
        draftBadge.className = 'local-badge'
        draftBadge.setAttribute('data-testid', 'shop-page-draft-badge')
        draftBadge.style.marginLeft = '8px'
        draftBadge.style.fontSize = '0.75rem'
        draftBadge.style.background = 'rgba(217, 119, 6, 0.14)'
        draftBadge.style.color = '#b45309'
        draftBadge.textContent = t('home.draft_private')
        titleEl.appendChild(draftBadge)
      }
      card.appendChild(titleEl)

      const textEl = document.createElement('div')
      textEl.className = 'card-text'
      textEl.innerHTML = `<div>${page.html}</div>`
      card.appendChild(textEl)

      const localOwnPage = activeShopId ? localOwnPagesById.get(page.id) : null
      const pageOwnerPk = String(page.ownerPublicKey || '').trim()
      const localOwnerPk = String(localOwnPage?.ownerPublicKey || '').trim()
      const matchesOwnAuthorKey =
        !pageOwnerPk ||
        (localOwnerPk ? pageOwnerPk === localOwnerPk : !ownPublicKey || pageOwnerPk === ownPublicKey)
      const isWrittenByIdentifiedShop = Boolean(
        isBikeShopOwner &&
          activeShopId &&
          page.shopId === activeShopId &&
          localOwnPage &&
          matchesOwnAuthorKey
      )
      if (isWrittenByIdentifiedShop) {
        const actionsEl = document.createElement('div')
        actionsEl.className = 'card-actions'
        const editLink = document.createElement('a')
        editLink.href = `/pages?edit=${encodeURIComponent(page.id)}`
        editLink.className = 'btn btn-primary mx-auto'
        editLink.setAttribute('data-testid', `btn-edit-page-${page.id}`)
        editLink.textContent = t('common.edit')
        actionsEl.appendChild(editLink)
        card.appendChild(actionsEl)
      }

      col.appendChild(card)
      gridEl.appendChild(col)
    })
  }

  renderPages()

  const unsubPublicShops =
    app && typeof app.getPublicShops === 'function'
      ? app.getPublicShops((shops) => {
          remotePublicShops = Array.isArray(shops) ? shops : []

          // Cryptographically verify the pinned default 'bikefix' bundle (DEFAULT_SHOP_PUBLIC_KEY)
          const defaultBundle = localFirst.findDefaultBikefixBundle(remotePublicShops)
          if (defaultBundle && defaultBundle.signature && defaultBundle.ownerPublicKey) {
            const cacheKey = `${defaultBundle.shopId}|${defaultBundle.updatedAt || 0}|${defaultBundle.signature}`
            if (cacheKey !== verifiedDefaultBundleKey) {
              const expectedPk =
                defaultBundle.ownerPublicKey === DEFAULT_SHOP_PUBLIC_KEY ||
                !localFirst.isLocalTestOrEmulatorEnv()
                  ? DEFAULT_SHOP_PUBLIC_KEY
                  : defaultBundle.ownerPublicKey
              localFirst
                .verifyPublicShopShareBundle(defaultBundle, expectedPk)
                .then((res) => {
                  verifiedDefaultBundleKey = cacheKey
                  verifiedDefaultPages = res.valid ? res.pages : []
                  renderPages()
                })
                .catch(() => {})
            }
          }

          // Automatically select pinned default 'bikefix' shop for visitors/customers if not dismissed
          if (!localFirst.isWorkshopStaffRole()) {
            localFirst.maybeAutoSelectDefaultShop(remotePublicShops).catch(() => {})
          }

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
                Boolean(matched.instantBookingEnabled) !== Boolean(curInfo?.instantBookingEnabled) ||
                String(matched.instantBookingSince || '').trim() !==
                  String(curInfo?.instantBookingSince || '').trim() ||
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
                  instantBookingEnabled: Boolean(matched.instantBookingEnabled),
                  instantBookingSince: String(matched.instantBookingSince || '').trim(),
                  instantBookingUpdatedAt: Number(matched.instantBookingUpdatedAt || 0) || 0,
                  verifiedShop: Boolean(matched.verifiedShop),
                  verifiedCustomerCount: Number(matched.verifiedCustomerCount || 0) || 0
                }
              )
            }
          }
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
          renderPages()
        })
      : null

  const unsubLocal = localFirst.subscribe(() => {
    renderPages()
  })

  return () => {
    destroyLeafletMap()
    unsubLocal()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
  }
}
