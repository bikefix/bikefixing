// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  deduplicateDirectoryShops,
  getGeohashNeighborhood,
  parseDirectoryShopsText
} from '../core/geoPricing.js'
import { loadDirectoryShopsForGeohash, loadUkDirectoryShops } from '../core/ukDirectoryLookup.js'
import { getDefaultMapCenter } from '../i18n/index.js'
import localFirst from '../localFirst.js'
import { formatShardLine, groupShopsIntoShards } from '../../scripts/build-shop-directory.mjs'
import { resetTestEnv } from './testSetup.js'

describe('Sharded geohash bike shop directory & locationLabel', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('parses both legacy space-separated and extended TSV shard lines', () => {
    const raw = [
      'gcpvj0u5 Camden Cycles',
      'u3qcnh12\tRowerowy Serwis\t+48 22 123 45 67\tMo-Fr 09:00-18:00\thttps://rowerowy.example.pl',
      'u3qcnh99\tKraków Bike\t+48 12 987 65 43'
    ].join('\n')

    const parsed = parseDirectoryShopsText(raw)
    expect(parsed).toEqual([
      { name: 'Camden Cycles', geohash: 'gcpvj0u5' },
      {
        name: 'Rowerowy Serwis',
        geohash: 'u3qcnh12',
        phone: '+48 22 123 45 67',
        openingHours: 'Mo-Fr 09:00-18:00',
        website: 'https://rowerowy.example.pl'
      },
      {
        name: 'Kraków Bike',
        geohash: 'u3qcnh99',
        phone: '+48 12 987 65 43'
      }
    ])

    const deduped = deduplicateDirectoryShops(parsed, [])
    expect(deduped[1].phone).toBe('+48 22 123 45 67')
    expect(deduped[1].openingHours).toBe('Mo-Fr 09:00-18:00')
    expect(deduped[1].website).toBe('https://rowerowy.example.pl')
  })

  it('groups shops into 3-char geohash shards and formats TSV lines cleanly', () => {
    const shards = groupShopsIntoShards([
      { geohash: 'gcpvj0u5', name: 'Camden Cycles', phone: '+44 20 7946 0001' },
      { geohash: 'u3qcnh12', name: 'Warsaw Bikes', openingHours: 'Mo-Sa 10:00-18:00' },
      { geohash: 'gcpvj0u9', name: 'Decathlon Surrey Quays' } // chain filtered out
    ])
    expect([...shards.keys()].sort()).toEqual(['gcp', 'u3q'])
    expect(formatShardLine(shards.get('gcp')[0])).toBe('gcpvj0u5\tCamden Cycles\t+44 20 7946 0001')
    expect(formatShardLine(shards.get('u3q')[0])).toBe(
      'u3qcnh12\tWarsaw Bikes\t\tMo-Sa 10:00-18:00'
    )
  })

  it('loads only existing neighbor shards from index.json and makes zero 404 requests', async () => {
    const neighbors = getGeohashNeighborhood('u3qcnh12', 3)
    expect(neighbors).toContain('u3q')
    expect(neighbors.length).toBeGreaterThanOrEqual(4)

    const fetchedUrls = []
    const mockFetch = vi.fn(async (url) => {
      fetchedUrls.push(url)
      if (url === '/directory/index.json') {
        return {
          ok: true,
          json: async () => ({ precision: 3, shards: ['gcp', 'u3q'] })
        }
      }
      if (url === '/directory/u3q.tsv') {
        return {
          ok: true,
          text: async () => 'u3qcnh12\tWarsaw Bikes\t+48 22 555 0100\tMo-Fr 10:00-18:00\n'
        }
      }
      return { ok: false, status: 404, text: async () => '' }
    })

    const shops = await loadDirectoryShopsForGeohash('u3qcnh12', { fetchFn: mockFetch })
    expect(shops).toHaveLength(1)
    expect(shops[0].name).toBe('Warsaw Bikes')
    expect(shops[0].phone).toBe('+48 22 555 0100')
    expect(fetchedUrls).toEqual(['/directory/index.json', '/directory/u3q.tsv'])

    // Outside any indexed shard -> returns [] without falling back to UK file
    const outside = await loadUkDirectoryShops({
      nearGeohash: 'dr5regw3', // New York
      fetchFn: mockFetch
    })
    expect(outside).toEqual([])
    expect(fetchedUrls).not.toContain('/uk-independent-bike-shops.txt')
  })

  it('persists locationLabel on customerLocation and provides locale-aware default map centers', () => {
    localFirst.setCustomerLocation({
      geohash: 'u3qcnh12',
      locationLabel: '00-001 · Warszawa',
      radiusKm: 15
    })
    const loc = localFirst.getCustomerLocation()
    expect(loc.geohash).toBe('u3qcnh12')
    expect(loc.locationLabel).toBe('00-001 · Warszawa')

    // Clearing geohash clears locationLabel
    localFirst.setCustomerLocation({ geohash: '' })
    expect(localFirst.getCustomerLocation().locationLabel).toBeUndefined()

    expect(getDefaultMapCenter('pl').lat).toBeCloseTo(52.1, 1)
    expect(getDefaultMapCenter('en').lat).toBeCloseTo(54.2, 1)
  })
})
