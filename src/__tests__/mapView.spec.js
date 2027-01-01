// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import localFirst from '../localFirst.js'
import { resetTestEnv } from './testSetup.js'
import { matchRoute } from '../router/index.js'
import { renderMapView } from '../views/MapView.js'
import { renderAppShellHtml } from '../app/appShellHtml.js'
import { mountAppChrome } from '../app/chrome.js'
import {
  buildDirectoryShopPopupHtml,
  formatTelHref,
  getSafeExternalUrl
} from '../views/utils/directoryMapHelpers.js'

describe('Rider Map Page (/map) & Top Nav Map Icon', () => {
  beforeEach(() => {
    resetTestEnv()
    window.history.replaceState({}, '', '/')
  })

  it('matches the /map route', () => {
    const matched = matchRoute('/map')
    expect(matched.route.name).toBe('map')
  })

  it('formats directory popups with clickable tel: links, opening hours, and safe websites', () => {
    expect(formatTelHref('01502 218118')).toBe('tel:01502218118')
    expect(formatTelHref('+44 1403 258391')).toBe('tel:+441403258391')
    expect(getSafeExternalUrl('https://dunxcycles.com/')).toBe('https://dunxcycles.com/')
    expect(getSafeExternalUrl('https://under construction')).toBe('')

    const html = buildDirectoryShopPopupHtml({
      name: 'Dunx Cycles',
      geohash: 'u134xcwe',
      phone: '01502 218118',
      openingHours: 'Mo-Sa 09:00-17:30',
      website: 'https://dunxcycles.com/'
    })
    expect(html).toContain('Dunx Cycles')
    expect(html).toContain('href="tel:01502218118"')
    expect(html).toContain('Mo-Sa 09:00-17:30')
    expect(html).toContain('href="https://dunxcycles.com/"')
  })

  it('renders active Bikefix shops and directory shops with phone, hours, website, and search', () => {
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    localFirst.setCustomerLocation({ geohash: 'u134xcwe', radiusKm: 20 })

    const container = document.createElement('div')
    document.body.appendChild(container)

    const app = {
      route: { name: 'map', path: '/map' },
      ukDirectoryShops: [
        {
          geohash: 'u134xcwe',
          name: 'Dunx Cycles',
          phone: '01502218118',
          openingHours: 'Mo-Sa 09:00-17:30',
          website: 'https://dunxcycles.com/'
        },
        {
          geohash: 'u134xb02',
          name: 'Mandarin Cycles Lowestoft',
          phone: '01502515641',
          openingHours: 'Mo-Fr 09:00-17:30',
          website: 'https://Mandarincycles.co.uk'
        }
      ],
      getPublicShops: (cb) => {
        cb([
          {
            shopId: 'bikefix-coastal',
            shopName: 'Coastal Bikefix',
            geohash: 'u134xc00',
            openingHours: 'Tu-Sa 09:00-17:00',
            phone: '01502 999888',
            ownerPublicKey: 'pk-coastal',
            publicParts: [{ id: 'p1', title: 'Puncture Repair', customerSelectable: true }]
          }
        ])
        return () => {}
      }
    }

    const cleanup = renderMapView(container, app)

    expect(container.querySelector('[data-testid="map-view"]')).toBeTruthy()
    expect(container.querySelector('.map-view-header')).toBeNull()
    const mapCanvas = container.querySelector('[data-testid="rider-shop-map-canvas"]')
    const toolbar = container.querySelector('[data-testid="map-view-toolbar"]')
    const activeList = container.querySelector('[data-testid="map-active-shops-list"]')
    const dirList = container.querySelector('[data-testid="map-directory-shops-list"]')
    expect(mapCanvas).toBeTruthy()
    expect(toolbar).toBeTruthy()
    expect(activeList).toBeTruthy()
    expect(dirList).toBeTruthy()
    // Map appears before shop search toolbar and results lists
    expect(mapCanvas.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(toolbar.compareDocumentPosition(activeList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(activeList.compareDocumentPosition(dirList) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(container.querySelector('[data-testid="map-active-shop-bikefix-coastal"]')).toBeTruthy()

    const dirCards = container.querySelectorAll('[data-testid="map-directory-shop-card"]')
    expect(dirCards.length).toBe(2)

    const phoneLinks = [...container.querySelectorAll('[data-testid="map-dir-phone"]')].map((a) =>
      a.getAttribute('href')
    )
    expect(phoneLinks).toContain('tel:01502218118')
    expect(phoneLinks).toContain('tel:01502515641')

    const webLinks = [...container.querySelectorAll('[data-testid="map-dir-website"]')].map((a) =>
      a.getAttribute('href')
    )
    expect(webLinks).toContain('https://dunxcycles.com/')

    // Filter by shop name or phone number
    const searchInput = container.querySelector('[data-testid="map-search-input"]')
    vi.useFakeTimers()
    try {
      searchInput.value = '01502515641'
      searchInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(180)
    } finally {
      vi.useRealTimers()
    }
    expect(container.querySelectorAll('[data-testid="map-directory-shop-card"]').length).toBe(1)
    expect(container.textContent).toContain('Mandarin Cycles Lowestoft')

    cleanup()
    container.remove()
  })

  it('shows the top map icon for riders and visitors, hides it for staff, and highlights on /map', () => {
    const root = document.createElement('div')
    root.innerHTML = renderAppShellHtml()
    document.body.appendChild(root)

    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    window.history.replaceState({}, '', '/map')

    const app = { route: { name: 'map', path: '/map' } }
    mountAppChrome(root, app)

    const mapIcon = root.querySelector('[data-testid="nav-map-icon"]')
    expect(mapIcon).toBeTruthy()
    expect(mapIcon.style.display).toBe('')
    expect(mapIcon.getAttribute('aria-current')).toBe('page')
    expect(mapIcon.getAttribute('href')).toBe('/map')

    // Switch to workshop staff: map icon should hide
    localFirst.setRole('shop', { displayName: 'Workshop Owner' })
    expect(mapIcon.style.display).toBe('none')

    // Switch back to rider on /jobs: visible, not aria-current
    window.history.replaceState({}, '', '/jobs')
    localFirst.setRole('customer', { displayName: 'Alex Rider' })
    expect(mapIcon.style.display).toBe('')
    expect(mapIcon.getAttribute('aria-current')).toBeNull()

    root.remove()
  })
})
