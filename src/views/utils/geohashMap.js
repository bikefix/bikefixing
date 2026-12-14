import { normalizeGeohash, encodeGeohash, decodeGeohashBounds } from '../../localFirst.js'

export function createGeohashMapController(mapEl, options = {}) {
  if (!mapEl) return null
  const {
    initialHash = '',
    accentColor = '#ed6803',
    onSelect = null,
    onError = null
  } = options

  let mapInstance = null
  let leafletLib = null
  let cellRect = null
  let pinMarker = null
  let destroyed = false

  const updateOverlay = (hash) => {
    const cleanHash = normalizeGeohash(hash, 8)
    if (!mapInstance || !leafletLib || !cleanHash) return
    try {
      const b = decodeGeohashBounds(cleanHash)
      if (!b) return
      if (cellRect) cellRect.remove()
      if (pinMarker) pinMarker.remove()
      cellRect = leafletLib
        .rectangle([b.sw, b.ne], { color: accentColor, weight: 2, fillOpacity: 0.2 })
        .addTo(mapInstance)
      pinMarker = leafletLib
        .circleMarker([b.lat, b.lng], {
          radius: 6,
          color: accentColor,
          fillColor: '#fff',
          fillOpacity: 1
        })
        .addTo(mapInstance)
      mapInstance.setView([b.lat, b.lng], Math.max(mapInstance.getZoom(), 16))
    } catch {
      // Headless/jsdom environment without SVG/Canvas renderer
    }
  }

  const selectLatLng = (lat, lng) => {
    const hash = encodeGeohash(lat, lng, 8)
    if (typeof onSelect === 'function') onSelect(hash)
    updateOverlay(hash)
    return hash
  }

  // Expose synchronous hook for tests and programmatic pin drops
  mapEl._pickLatLng = selectLatLng

  if (typeof window !== 'undefined' && !window.__VITEST__) {
    Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
      .then(([{ default: L }]) => {
        if (destroyed || !mapEl.isConnected) return
        leafletLib = L
        const cleanInitial = normalizeGeohash(initialHash, 8)
        const initialBounds = decodeGeohashBounds(cleanInitial)
        const map = L.map(mapEl, { zoomControl: true }).setView(
          [initialBounds.lat, initialBounds.lng],
          cleanInitial ? 16 : 12
        )
        L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
          attribution: '&copy; OpenStreetMap contributors',
          maxZoom: 19
        }).addTo(map)

        mapInstance = map
        mapEl._leafletMap = map
        if (cleanInitial) updateOverlay(cleanInitial)

        map.on('click', (e) => {
          if (e && e.latlng) selectLatLng(e.latlng.lat, e.latlng.lng)
        })

        setTimeout(() => {
          if (!destroyed && mapInstance) {
            try {
              mapInstance.invalidateSize()
            } catch {
              // ignore
            }
          }
        }, 50)
      })
      .catch((err) => {
        if (!destroyed && typeof onError === 'function') onError(err)
      })
  }

  return {
    updateOverlay,
    selectLatLng,
    destroy() {
      destroyed = true
      if (mapInstance) {
        try {
          mapInstance.remove()
        } catch {
          // ignore
        }
        mapInstance = null
        cellRect = null
        pinMarker = null
      }
    }
  }
}
