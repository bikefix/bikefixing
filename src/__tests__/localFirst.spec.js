// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import localFirst, { getStatus } from '../localFirst.js'
import { CryptoKeys, E2EE } from '../crypto.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderLoginView } from '../views/LoginView.js'

describe('Local-First Bikefix (Adapted from Habitual)', () => {
  beforeEach(() => {
    localStorage.clear()
    CryptoKeys._cachedKeyPair = null
    localFirst.resetState()
  })

  it('prompts first-time visitors on /jobs to choose Bike Shop or Customer', () => {
    const container = document.createElement('div')
    expect(localFirst.hasRole()).toBe(false)

    renderJobsView(container, {})

    const onboarding = container.querySelector('[data-testid="role-onboarding"]')
    expect(onboarding).not.toBeNull()
    expect(onboarding.textContent).toContain('Bike Shop')
    expect(onboarding.textContent).toContain('Customer')

    // Choose "I'm a Bike Shop"
    const nameInput = container.querySelector('#onboarding-display-name')
    nameInput.value = 'Camden Bikefix'
    container.querySelector('#btn-choose-shop').click()

    expect(localFirst.hasRole()).toBe(true)
    expect(localFirst.state.role).toBe('shop')
    expect(localFirst.state.profile.displayName).toBe('Camden Bikefix')

    // Onboarding is replaced by the local-first jobs dashboard
    expect(container.querySelector('[data-testid="role-onboarding"]')).toBeNull()
    expect(container.querySelector('[data-testid="active-role-badge"]').textContent).toContain(
      'Bike Shop Mode'
    )
  })

  it('allows selecting Customer role on first visit and persists locally', () => {
    const container = document.createElement('div')
    renderJobsView(container, {})

    container.querySelector('#btn-choose-customer').click()

    expect(localFirst.state.role).toBe('customer')
    const rawSaved = localStorage.getItem(localFirst.STORAGE_KEY)
    expect(rawSaved).toBeTruthy()
    const parsed = JSON.parse(rawSaved)
    expect(parsed.version).toBe(2)
    expect(parsed.role).toBe('customer')
  })

  it('creates, updates status, logs notes, and persists repair jobs 100% locally', async () => {
    const container = document.createElement('div')
    localFirst.setRole('shop', { displayName: 'Bikefix Workshop' })

    renderJobsView(container, {})

    // Open New Job form
    container.querySelector('[data-testid="btn-new-job"]').click()
    expect(container.querySelector('[data-testid="create-job-panel"]')).not.toBeNull()

    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('#new-customer-name').value = 'Sarah'
    container.querySelector('#new-service-title').value = 'Full Service'
    container.querySelector('#new-service-price').value = '85'
    container.querySelector('#new-job-notes').value = 'Replace rear brake cable'

    container.querySelector('[data-testid="btn-save-new-job"]').click()

    expect(localFirst.state.habits.length).toBe(1)
    const job = localFirst.state.habits[0]
    expect(job.name).toBe('Brompton C Line')
    expect(job.customer.name).toBe('Sarah')
    expect(job.services[0].price).toBe(85)
    expect(getStatus(job)).toBe('Booked')

    // Update status locally to Ready
    await localFirst.updateJobStatus(job.id, 'Ready', 'Bike is ready for collection')
    expect(getStatus(localFirst.state.habits[0])).toBe('Ready')

    // Render single JobView and verify details
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: job.id })
    expect(
      detailContainer.querySelector('[data-testid="job-current-status"]').textContent
    ).toBe('Ready')
    expect(detailContainer.textContent).toContain('Brompton C Line')
  })

  it('encrypts and decrypts job payloads with Zero-Knowledge AES-256-GCM (ENC:...)', async () => {
    const samplePayload = {
      habitId: 'job_test_1',
      name: 'Trek Domane',
      status: 'ToDo',
      services: [{ title: 'Puncture Repair', price: 15, num: 1 }]
    }
    const passphrase = 'shop_secret_key_1234'

    const ciphertext = await E2EE.encrypt(samplePayload, passphrase)
    expect(ciphertext.startsWith('ENC:')).toBe(true)

    const decrypted = await E2EE.decrypt(ciphertext, passphrase)
    expect(decrypted).toEqual(samplePayload)

    // Wrong passphrase must fail decryption
    await expect(E2EE.decrypt(ciphertext, 'wrong_passphrase')).rejects.toThrow()
  })

  it('executes the 3-step ECDSA P-256 signature verification & E2EE decryption pipeline', async () => {
    const docId = 'share_job_99'
    const passphrase = 'shared_job_passphrase'
    const jobPayload = {
      habitId: 'job_99',
      name: 'Specialized Allez',
      status: 'AwaitingParts',
      theBike: { make: 'Specialized', model: 'Allez', color: '#D50000' }
    }

    const keyPair = await CryptoKeys.getOrCreateUserKeyPair()
    expect(keyPair.publicKeyBase64).toBeTruthy()

    const dataHash = localFirst.computeDataHash(jobPayload)
    const ciphertext = await E2EE.encrypt(jobPayload, passphrase)
    const signedString = `${docId}:${ciphertext}:${dataHash}`
    const signature = await CryptoKeys.signPayload(keyPair.privateKey, signedString)

    // Valid signed shared document passes 3-step pipeline
    const validCloudDoc = {
      ciphertext,
      hashOfdata: dataHash,
      writerPublicKey: keyPair.publicKeyBase64,
      ownerPublicKey: keyPair.publicKeyBase64,
      allowedPublicKeys: [keyPair.publicKeyBase64],
      signature
    }

    const verifiedAndDecrypted =
      await localFirst.SyncTargets.Firestore.verifyAndDecryptSharedDocument(
        docId,
        validCloudDoc,
        passphrase
      )
    expect(verifiedAndDecrypted.name).toBe('Specialized Allez')
    expect(verifiedAndDecrypted.status).toBe('AwaitingParts')

    // Step 1 check: Unauthorized writer key must be rejected before decryption
    const otherKeys = await CryptoKeys.generateKeyPair()
    const otherPubBase64 = await CryptoKeys.exportPublicKey(otherKeys.publicKey)
    const otherSig = await CryptoKeys.signPayload(otherKeys.privateKey, signedString)
    const unauthorizedDoc = {
      ...validCloudDoc,
      writerPublicKey: otherPubBase64,
      signature: otherSig
    }
    await expect(
      localFirst.SyncTargets.Firestore.verifyAndDecryptSharedDocument(
        docId,
        unauthorizedDoc,
        passphrase
      )
    ).rejects.toThrow(/Unauthorized writer public key/)

    // Step 2 check: Tampered signature/hash must be rejected
    const tamperedDoc = {
      ...validCloudDoc,
      hashOfdata: 'tampered_hash'
    }
    await expect(
      localFirst.SyncTargets.Firestore.verifyAndDecryptSharedDocument(
        docId,
        tamperedDoc,
        passphrase
      )
    ).rejects.toThrow(/Invalid signature/)
  })

  it('merges local and remote state payloads using Habitual conflict resolution', () => {
    const localPayload = {
      version: 2,
      updatedAt: 1000,
      role: 'shop',
      habits: [
        {
          id: 'job_1',
          name: 'Local Bike',
          updatedAt: 1000,
          Booked: '100',
          logs: { '2026-11-19': { count: 1, note: 'Booked in' } }
        }
      ],
      updateLog: []
    }

    const remotePayload = {
      version: 2,
      updatedAt: 2000,
      role: 'shop',
      habits: [
        {
          id: 'job_1',
          name: 'Local Bike',
          updatedAt: 2000,
          Booked: '100',
          Ready: '200',
          logs: { '2026-11-19': { count: 2, note: 'Wheel trued and ready', status: 'Ready' } }
        },
        {
          id: 'job_2',
          name: 'Second Bike',
          updatedAt: 1500,
          Booked: '150',
          logs: {}
        }
      ],
      updateLog: []
    }

    const merged = localFirst.mergeStatePayloads(localPayload, remotePayload)
    expect(merged.habits.length).toBe(2)
    const mergedJob1 = merged.habits.find((h) => h.id === 'job_1')
    expect(getStatus(mergedJob1)).toBe('Ready')
    expect(mergedJob1.logs['2026-11-19'].note).toBe('Wheel trued and ready')
  })

  it('renders Local-First Identity & Data Sync view in place of legacy LoginView', () => {
    const container = document.createElement('div')
    const app = { user: false }
    renderLoginView(container, app)

    expect(container.querySelector('[data-testid="local-identity-view"]')).not.toBeNull()
    container.querySelector('[data-testid="select-role-shop"]').click()

    expect(localFirst.state.role).toBe('shop')
    expect(app.user.role).toBe('shop')
  })
})
