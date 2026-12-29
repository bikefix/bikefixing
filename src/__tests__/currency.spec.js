// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  formatCurrency,
  getCurrencySymbol,
  normalizeCurrency,
  parsePriceValue
} from '../core/currency.js'
import { setLocale } from '../i18n/index.js'
import localFirst from '../localFirst.js'
import { buildInvoiceSheetHtml } from '../views/InvoiceView.js'
import { resetTestEnv } from './testSetup.js'

describe('Multi-currency formatting, parsing & shop currency propagation', () => {
  beforeEach(async () => {
    resetTestEnv()
    await setLocale('en', { persist: false, notify: false })
  })

  afterEach(async () => {
    await setLocale('en', { persist: false, notify: false })
  })

  it('normalizes ISO 4217 currency codes and falls back to GBP', () => {
    expect(normalizeCurrency('pln')).toBe('PLN')
    expect(normalizeCurrency(' eur ')).toBe('EUR')
    expect(normalizeCurrency('')).toBe('GBP')
    expect(normalizeCurrency('invalid')).toBe('GBP')
  })

  it('parses UK, US, and European decimal-comma prices across currencies', () => {
    expect(parsePriceValue('£20.00')).toBe(20)
    expect(parsePriceValue('$1,250.50')).toBe(1250.5)
    expect(parsePriceValue('25,50 zł')).toBe(25.5)
    expect(parsePriceValue('1 250,75 €')).toBe(1250.75)
    expect(parsePriceValue('1.250,50 PLN')).toBe(1250.5)
    expect(parsePriceValue('not-a-price')).toBeNaN()
  })

  it('formats currencies and extracts symbols via Intl.NumberFormat', () => {
    expect(formatCurrency(20, 'GBP', 'en')).toBe('£20.00')
    expect(getCurrencySymbol('GBP', 'en')).toBe('£')
    expect(getCurrencySymbol('EUR', 'en')).toBe('€')
    expect(getCurrencySymbol('PLN', 'pl')).toBe('zł')
    const plnFormatted = formatCurrency(45.5, 'PLN', 'pl')
    expect(plnFormatted).toContain('45,50')
    expect(plnFormatted).toContain('zł')
  })

  it('imports parts CSV rows with Polish złoty and European decimal commas', () => {
    localFirst.setRole('shop', { displayName: 'Warszawa Bikes', currency: 'PLN' })
    const csv = [
      'ID,Category,Make,Model,Cost,Price,Labour,Visible to Customer',
      'p1,Tyres,Schwalbe,Marathon,"45,00 zł","79,99 zł","30,00 zł",true',
      'p2,Brakes,Shimano,Pads,"12,50 €","24,50 €","15,00 €",true'
    ].join('\n')
    const res = localFirst.importPartsFromCsv(csv)
    expect(res.importedCount).toBe(2)
    expect(res.nanPriceCount).toBe(0)
    const parts = localFirst.getPartsCatalogue()
    const tyre = parts.find((p) => p.title.includes('Marathon'))
    expect(tyre.itemPrice).toBe(79.99)
    expect(tyre.labourPrice).toBe(30)
    const pads = parts.find((p) => p.title.includes('Pads'))
    expect(pads.itemPrice).toBe(24.5)
    expect(pads.labourPrice).toBe(15)
  })

  it('uses shop currency for workshop & selected shop currency for cyclists, including invoices', async () => {
    localFirst.setRole('shop', { displayName: 'Warszawa Bikes', shopName: 'Warszawa Bikes', currency: 'PLN' })
    expect(localFirst.getShopCurrency()).toBe('PLN')

    await localFirst.saveJob({
      id: 'job_pln_1',
      name: 'Kross Hexagon',
      status: 'Ready',
      services: [{ title: 'Przegląd', price: 120, num: 1, type: 'labour' }],
      shopBilling: { shopName: 'Warszawa Bikes', currency: 'PLN' }
    })
    const job = localFirst.state.jobs.find((j) => j.id === 'job_pln_1')

    await setLocale('pl', { persist: false, notify: false })
    const invoiceHtml = buildInvoiceSheetHtml(job)
    expect(invoiceHtml).toContain('120,00')
    expect(invoiceHtml).toContain('zł')

    // Switch to customer viewing a Euro shop
    localFirst.setRole('customer', { displayName: 'Anna' })
    localFirst.setSelectedShop('berlin_bikes', '', [], {
      shopId: 'berlin_bikes',
      shopName: 'Berlin Bikes',
      currency: 'EUR'
    })
    expect(localFirst.getShopCurrency()).toBe('EUR')
    // A job from a PLN shop still reports PLN even while another shop is selected
    expect(localFirst.getShopCurrency(job)).toBe('PLN')
  })
})
