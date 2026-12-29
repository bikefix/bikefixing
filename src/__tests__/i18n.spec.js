// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { compileTranslations, parseCsv } from '../../scripts/build-i18n.js'
import { STORAGE_KEYS } from '../core/constants.js'
import { getIntlLocale, getLocale, initLocale, setLocale, t, tn } from '../i18n/index.js'
import { renderRoleOnboarding } from '../views/RoleOnboarding.js'
import { resetTestEnv } from './testSetup.js'

describe('i18n CSV compiler & runtime', () => {
  beforeEach(async () => {
    resetTestEnv()
    await setLocale('en', { persist: false, notify: false })
  })

  afterEach(async () => {
    await setLocale('en', { persist: false, notify: false })
  })

  it('parses quoted CSV fields with commas and escaped quotes', () => {
    const csv = [
      'key,en,pl',
      'greeting,"Hello, ""{{name}}""","Cześć, ""{{name}}"""',
      'plain,Cancel,Anuluj'
    ].join('\n')

    const rows = parseCsv(csv)
    expect(rows).toHaveLength(3)
    expect(rows[1]).toEqual(['greeting', 'Hello, "{{name}}"', 'Cześć, "{{name}}"'])

    const compiled = compileTranslations(csv)
    expect(compiled.locales.en.greeting).toBe('Hello, "{{name}}"')
    expect(compiled.locales.pl.greeting).toBe('Cześć, "{{name}}"')
  })

  it('rejects duplicate keys and unknown placeholders in translations', () => {
    expect(() =>
      compileTranslations('key,en,pl\na,Hello,Cześć\na,Again,Znowu\n')
    ).toThrow(/Duplicate translation key/)

    expect(() =>
      compileTranslations('key,en,pl\nmsg,Hello {{name}},Cześć {{typo}}\n')
    ).toThrow(/Unknown placeholder/)
  })

  it('translates strings with {{var}} interpolation and falls back cleanly', async () => {
    expect(t('onboarding.welcome')).toBe('Welcome to Bikefix')
    expect(t('onboarding.role_with_name', { role: 'Rider', name: 'Alex' })).toBe('Rider (Alex)')
    expect(t('nonexistent.key', {}, 'Fallback text')).toBe('Fallback text')
    expect(t('nonexistent.key')).toBe('nonexistent.key')

    await setLocale('pl')
    expect(getLocale()).toBe('pl')
    expect(localStorage.getItem(STORAGE_KEYS.LANGUAGE)).toBe('pl')
    expect(document.documentElement.lang).toBe('pl')
    expect(t('onboarding.welcome')).toBe('Witamy w Bikefix')
    expect(t('onboarding.role_with_name', { role: t('common.rider'), name: 'Ola' })).toBe(
      'Rowerzysta (Ola)'
    )
  })

  it('handles English and Polish plural rules via tn()', async () => {
    expect(tn('status.jobs_count', 1)).toBe('1 job')
    expect(tn('status.jobs_count', 2)).toBe('2 jobs')
    expect(tn('status.jobs_count', 5)).toBe('5 jobs')

    await setLocale('pl')
    expect(tn('status.jobs_count', 1)).toBe('1 zlecenie')
    expect(tn('status.jobs_count', 2)).toBe('2 zlecenia')
    expect(tn('status.jobs_count', 4)).toBe('4 zlecenia')
    expect(tn('status.jobs_count', 5)).toBe('5 zleceń')
    expect(tn('status.jobs_count', 12)).toBe('12 zleceń')
    expect(tn('status.jobs_count', 22)).toBe('22 zlecenia')
  })

  it('restores saved locale from localStorage on initLocale()', async () => {
    localStorage.setItem(STORAGE_KEYS.LANGUAGE, 'pl')
    await initLocale()
    expect(getLocale()).toBe('pl')
    expect(t('common.cancel')).toBe('Anuluj')
  })

  it('switches language live on RoleOnboarding while preserving typed display name', async () => {
    const wrapper = document.createElement('div')
    renderRoleOnboarding(wrapper, () => {})

    expect(wrapper.querySelector('h2').textContent).toBe('Welcome to Bikefix')
    const nameInput = wrapper.querySelector('#onboarding-display-name')
    nameInput.value = 'Marek'

    const select = wrapper.querySelector('#onboarding-language-select')
    select.value = 'pl'
    select.dispatchEvent(new Event('change'))

    // Wait for async setLocale() promise to resolve and re-render
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(wrapper.querySelector('h2').textContent).toBe('Witamy w Bikefix')
    expect(wrapper.querySelector('#onboarding-display-name').value).toBe('Marek')
    expect(wrapper.querySelector('#onboarding-language-select').value).toBe('pl')
  })

  it('resolves BCP-47 Intl locales for dates, times, and speech recognition', async () => {
    expect(getIntlLocale()).toBe('en-GB')
    await setLocale('pl', { persist: false, notify: false })
    expect(getIntlLocale()).toBe('pl-PL')
  })
})
