// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst, { normalizeGeohash, encodeGeohash } from '../localFirst.js'
import { renderLoginView } from '../views/LoginView.js'
import { renderRoleOnboarding } from '../views/RoleOnboarding.js'
import { renderHomeView } from '../views/HomeView.js'
import { resolveLocationInput, resolveLocationSync, isRawGeohashInput, lookupOfflineUkPostcode, formatGeohashAreaHint } from '../postcodeLookup.js'

describe('Postcode & Area Lookup', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('supports shop 8-character geohash location picker via inline Leaflet OpenStreetMap', () => {
    expect(normalizeGeohash('https://geohash.softeng.co/gcpvj0du6q')).toBe('gcpvj0du')
    expect(normalizeGeohash('GCPVJ0DU9999')).toBe('gcpvj0du')
    expect(encodeGeohash(51.5074, -0.1278, 8)).toBe('gcpvj0du')

    localFirst.setRole('shop', { displayName: 'Camden Bikefix' })
    const container = document.createElement('div')
    renderLoginView(container, {})

    const geohashInput = container.querySelector('[data-testid="input-shop-geohash"]')
    const mapBtn = container.querySelector('[data-testid="btn-open-geohash-map"]')
    expect(geohashInput).not.toBeNull()
    expect(mapBtn).not.toBeNull()

    // Click map icon to open inline Leaflet map
    mapBtn.click()
    const mapEl = container.querySelector('[data-testid="geohash-leaflet-map"]')
    expect(mapEl).not.toBeNull()
    expect(typeof mapEl._pickLatLng).toBe('function')

    // Click / pick Camden, London coordinates on the map -> fills 8-char geohash
    const picked = mapEl._pickLatLng(51.539, -0.1426)
    expect(picked).toHaveLength(8)
    expect(container.querySelector('[data-testid="input-shop-geohash"]').value).toBe(picked)

    // Save profile and verify 8-character geohash is persisted
    container.querySelector('#btn-save-profile').click()
    expect(localFirst.state.profile.geohash).toBe(picked)
  })

  it('resolves postcodes and area names via free non-Google layered lookup (postcodes.io, offline UK table, OSM Photon, and raw geohash pass-through)', async () => {
    // 1. Raw geohash & geohash.softeng.co URL pass through synchronously without network calls
    expect(isRawGeohashInput('gcpvj0du')).toBe(true)
    expect(isRawGeohashInput('https://geohash.softeng.co/gcpvj0du')).toBe(true)
    expect(isRawGeohashInput('NW1 8AF')).toBe(false)
    expect(isRawGeohashInput('NW1')).toBe(false)

    let fetchCalls = 0
    const neverCalledFetch = async () => {
      fetchCalls++
      throw new Error('Should not fetch for raw geohash')
    }
    const rawRes = await resolveLocationInput('gcpvj0du', { fetchImpl: neverCalledFetch })
    expect(rawRes.geohash).toBe('gcpvj0du')
    expect(rawRes.source).toBe('geohash')
    expect(fetchCalls).toBe(0)

    // 2. UK full postcode via free open-data postcodes.io (no Google)
    const calledUrls = []
    const mockPostcodesIo = async (url) => {
      calledUrls.push(url)
      if (url.includes('/postcodes/NW18AF')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            result: {
              postcode: 'NW1 8AF',
              latitude: 51.5413,
              longitude: -0.1462,
              admin_district: 'Camden',
              admin_ward: 'Camden Town with Primrose Hill'
            }
          })
        }
      }
      if (url.includes('/outcodes/E8')) {
        return {
          ok: true,
          json: async () => ({
            status: 200,
            result: {
              outcode: 'E8',
              latitude: 51.5453,
              longitude: -0.0554,
              admin_district: ['Hackney']
            }
          })
        }
      }
      return { ok: false, json: async () => ({}) }
    }

    const fullUk = await resolveLocationInput('nw1 8af', { fetchImpl: mockPostcodesIo })
    expect(fullUk.source).toBe('postcodes.io')
    expect(fullUk.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(fullUk.geohash.startsWith('gcpv')).toBe(true)
    expect(fullUk.label).toContain('NW1 8AF')
    expect(calledUrls[0]).toContain('https://api.postcodes.io/postcodes/NW18AF')

    const outcodeUk = await resolveLocationInput('e8', { fetchImpl: mockPostcodesIo })
    expect(outcodeUk.source).toBe('postcodes.io')
    expect(outcodeUk.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(outcodeUk.label).toContain('E8')

    // 3. 100% offline UK postcode fallback when network is unavailable or offlineOnly: true
    const failingFetch = async () => {
      throw new Error('Offline')
    }
    const offlineCamden = await resolveLocationInput('NW1 8AF', { fetchImpl: failingFetch })
    expect(offlineCamden.source).toBe('offline-uk')
    expect(offlineCamden.label).toContain('approx.')
    expect(offlineCamden.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(offlineCamden.geohash.startsWith('gcpv')).toBe(true)

    const offlineEdinburgh = lookupOfflineUkPostcode('EH1 1YZ')
    expect(offlineEdinburgh?.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(offlineEdinburgh?.label).toContain('Edinburgh')
    expect(resolveLocationSync('M1 1AE')).toMatch(/^[0-9b-hjkmnp-z]{8}$/)

    // 4. Town / area / international place name via free OpenStreetMap Photon
    const mockPhoton = async (url) => {
      expect(url).toContain('https://photon.komoot.io/api/')
      return {
        ok: true,
        json: async () => ({
          features: [
            {
              geometry: { coordinates: [-0.1372, 50.8225] },
              properties: { name: 'Brighton', city: 'Brighton', country: 'United Kingdom' }
            }
          ]
        })
      }
    }
    const placeRes = await resolveLocationInput('Brighton', { fetchImpl: mockPhoton })
    expect(placeRes.source).toBe('photon')
    expect(placeRes.geohash).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
    expect(placeRes.label).toContain('Brighton')

    // 5. Reverse area hint gives human-friendly UK district name for a stored geohash
    const hint = formatGeohashAreaHint('gcpvj0du')
    expect(hint).toMatch(/WC1|WC2|Camden|Bloomsbury|Holborn/i)
  })

  it('resolves UK postcodes to 8-char geohashes directly in RoleOnboarding and Profile (LoginView)', async () => {
    const origFetch = globalThis.fetch
    // Force offline fallback deterministically (no live network requests in unit tests)
    globalThis.fetch = vi.fn().mockRejectedValue(new Error('offline'))
    try {
      // 1. RoleOnboarding: enter UK postcode "NW1 8AF" and complete shop setup
      const onboardEl = document.createElement('div')
      let completed = false
      renderRoleOnboarding(onboardEl, () => {
        completed = true
      })
      onboardEl.querySelector('#btn-choose-shop').click()
      onboardEl.querySelector('#onboarding-shop-name').value = 'Camden Spokes'
      onboardEl.querySelector('#onboarding-shop-geohash').value = 'NW1 8AF'
      onboardEl.querySelector('#btn-complete-shop-setup').click()

      await vi.waitFor(() => {
        expect(completed).toBe(true)
      })
      expect(localFirst.state.profile.geohash).toMatch(/^gcpv[0-9b-hjkmnp-z]{4}$/)

      // 2. LoginView (/profile): enter another UK postcode "E8 3RH" and click Find
      const profileEl = document.createElement('div')
      renderLoginView(profileEl, { navigate: vi.fn(), render: vi.fn() })
      const input = profileEl.querySelector('[data-testid="input-shop-geohash"]')
      input.value = 'E8 3RH'
      profileEl.querySelector('#btn-lookup-geohash').click()

      await vi.waitFor(() => {
        expect(input.value).toMatch(/^[0-9b-hjkmnp-z]{8}$/)
      })
      const resolvedE8 = input.value
      expect(profileEl.querySelector('#profile-location-hint').textContent).toContain('E8')

      // Save profile and verify the resolved 8-char geohash is persisted
      profileEl.querySelector('#btn-save-profile').click()
      expect(localFirst.state.profile.geohash).toBe(resolvedE8)

      // 3. HomeView customer location panel: enter UK postcode "SW1A 1AA" and click Save Location
      localFirst.resetState()
      localFirst.setRole('customer', { displayName: 'Alex' })
      const homeEl = document.createElement('div')
      const cleanupHome = renderHomeView(homeEl, { navigate: vi.fn() }, {})
      homeEl.querySelector('[data-testid="btn-toggle-customer-location"]').click()
      const custInput = homeEl.querySelector('[data-testid="input-customer-geohash"]')
      custInput.value = 'SW1A 1AA'
      homeEl.querySelector('#btn-save-customer-loc').click()

      await vi.waitFor(() => {
        expect(localFirst.getCustomerLocation().geohash).toMatch(/^gcp[0-9b-hjkmnp-z]{5}$/)
      })
      // Friendly area badge on location toggle button (e.g. "📍 SW1")
      expect(homeEl.querySelector('[data-testid="btn-toggle-customer-location"]').textContent).toContain('SW1')
      cleanupHome()
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
