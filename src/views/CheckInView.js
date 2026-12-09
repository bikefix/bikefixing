import localFirst from '../localFirst.js'
import { escapeAttr, escapeHtml, slugToShopId, navigateApp } from './viewUtils.js'
import { extractDeskCodeFromToken } from './jobs/DeskCheckInModal.js'
import { formatUserError } from '../core/errorMessages.js'

function sanitizeLanUrl(rawUrl) {
  const clean = String(rawUrl || '').trim().replace(/\/+$/, '')
  return /^https?:\/\/[^/\s]+/i.test(clean) ? clean : ''
}

function parseCheckInHashFallback() {
  if (typeof window === 'undefined' || !window.location) {
    return { shopName: '', ownerPublicKey: '', bookingEncryptionPublicKey: '', lanUrl: '' }
  }
  const rawHash = String(window.location.hash || '').replace(/^#/, '')
  if (!rawHash) {
    return { shopName: '', ownerPublicKey: '', bookingEncryptionPublicKey: '', lanUrl: '' }
  }
  try {
    const queryStr = rawHash.includes('?') ? rawHash.slice(rawHash.indexOf('?') + 1) : rawHash
    const params = new URLSearchParams(queryStr)
    return {
      shopName: String(params.get('n') || '').trim(),
      ownerPublicKey: String(params.get('pk') || '').trim(),
      bookingEncryptionPublicKey: String(params.get('bk') || '').trim(),
      lanUrl: sanitizeLanUrl(params.get('lan') || '')
    }
  } catch {
    return { shopName: '', ownerPublicKey: '', bookingEncryptionPublicKey: '', lanUrl: '' }
  }
}

export function renderCheckInView(container, app, params = {}) {
  const wrapper = document.createElement('div')
  wrapper.className = 'checkin-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  const urlQuery =
    typeof window !== 'undefined' && window.location
      ? Object.fromEntries(new URLSearchParams(window.location.search || ''))
      : {}
  const mergedQuery = { ...urlQuery, ...(app?.route?.query || {}) }

  const rawSlug = params.shopSlug || mergedQuery.shop || ''
  const deskToken = String(mergedQuery.t || mergedQuery.token || '').trim()
  const deskCode = deskToken ? extractDeskCodeFromToken(deskToken) : ''
  const shopId = slugToShopId(rawSlug) || String(localFirst.getSelectedShopId() || '').trim()
  const hashFallback = parseCheckInHashFallback()
  // Keep LAN server URL purely ephemeral in memory for this check-in session (never persisted or trusted as user sync server)
  const temporaryLanUrl = hashFallback.lanUrl || sanitizeLanUrl(mergedQuery.lan || '')

  const fallbackNameFromSlug = rawSlug
    ? String(rawSlug)
        .replace(/^shop[_-]/i, '')
        .split(/[-_]+/)
        .filter(Boolean)
        .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
        .join(' ')
    : ''

  let shopName =
    hashFallback.shopName ||
    (localFirst.state?.selectedShopInfo?.shopId === shopId
      ? localFirst.state.selectedShopInfo.shopName
      : '') ||
    fallbackNameFromSlug ||
    'Bike Shop'
  let shopOpeningHours =
    localFirst.state?.selectedShopInfo?.shopId === shopId
      ? localFirst.state.selectedShopInfo.openingHours || ''
      : ''
  let shopPhone =
    localFirst.state?.selectedShopInfo?.shopId === shopId
      ? localFirst.state.selectedShopInfo.phone || ''
      : ''
  let ownerPublicKey =
    hashFallback.ownerPublicKey ||
    (localFirst.state?.selectedShopId === shopId ? localFirst.state?.selectedShopPublicKey || '' : '')
  let bookingEncryptionPublicKey =
    hashFallback.bookingEncryptionPublicKey ||
    (localFirst.state?.selectedShopInfo?.shopId === shopId
      ? localFirst.state.selectedShopInfo.bookingEncryptionPublicKey || ''
      : '')
  let shopVerified = false
  let loadingShop = Boolean(shopId && !bookingEncryptionPublicKey)
  let claimingTicket = false
  let claimedJobId = deskToken
    ? (localFirst.state?.jobs || []).find((j) => j && j.booking?.deskToken === deskToken)?.id || ''
    : ''
  let submitting = false
  let errorMsg = ''
  let destroyed = false

  const existingProfile = localFirst.state?.profile || {}
  const isReturningCustomer = localFirst.state?.role === 'customer'
  const savedBikes = isReturningCustomer ? localFirst.state?.bikes || [] : []

  let draftName =
    isReturningCustomer &&
    existingProfile.displayName !== 'Walk-In Cyclist' &&
    existingProfile.displayName !== 'Walk-In Customer'
      ? String(existingProfile.displayName || '').trim()
      : ''
  let draftPhone = isReturningCustomer ? String(existingProfile.phone || '').trim() : ''
  let draftEmail = isReturningCustomer ? String(existingProfile.email || '').trim() : ''
  let draftSelectedBikeId = ''
  let draftBikeMake = ''
  let draftBikeModel = ''
  let draftNotes = ''

  function captureDrafts() {
    const nameEl = wrapper.querySelector('#checkin-customer-name')
    const phoneEl = wrapper.querySelector('#checkin-customer-phone')
    const emailEl = wrapper.querySelector('#checkin-customer-email')
    const bikeSelEl = wrapper.querySelector('#checkin-saved-bike')
    const makeEl = wrapper.querySelector('#checkin-bike-make')
    const modelEl = wrapper.querySelector('#checkin-bike-model')
    const notesEl = wrapper.querySelector('#checkin-notes')
    if (nameEl) draftName = nameEl.value
    if (phoneEl) draftPhone = phoneEl.value
    if (emailEl) draftEmail = emailEl.value
    if (bikeSelEl) draftSelectedBikeId = bikeSelEl.value
    if (makeEl) draftBikeMake = makeEl.value
    if (modelEl) draftBikeModel = modelEl.value
    if (notesEl) draftNotes = notesEl.value
  }

  function buildJobUrl(jobId) {
    const safeParams = new URLSearchParams(
      typeof window !== 'undefined' && window.location ? window.location.search || '' : ''
    )
    safeParams.delete('t')
    safeParams.delete('token')
    safeParams.delete('lan')
    const qs = safeParams.toString()
    return `/jobs/${encodeURIComponent(jobId)}${qs ? `?${qs}` : ''}`
  }

  function navigateToJob(jobId) {
    navigateApp(app, buildJobUrl(jobId), { replace: true })
  }

  function ensureCustomerSession(customerName = '', customerPhone = '', customerEmail = '') {
    const cleanName = String(customerName || '').trim()
    if (!localFirst.hasRole()) {
      localFirst.setRole('customer', {
        displayName: cleanName || 'Walk-In Cyclist',
        phone: customerPhone,
        email: customerEmail
      })
    } else if (localFirst.state.role === 'customer') {
      const nextProfile = { ...(localFirst.state.profile || {}) }
      if (
        cleanName &&
        (!nextProfile.displayName ||
          nextProfile.displayName === 'Walk-In Cyclist' ||
          nextProfile.displayName === 'Walk-In Customer')
      ) {
        nextProfile.displayName = cleanName
      }
      if (customerPhone && !nextProfile.phone) nextProfile.phone = customerPhone
      if (customerEmail && !nextProfile.email) nextProfile.email = customerEmail
      localFirst.state.profile = nextProfile
      localFirst.saveState(true)
    }

    if (app) {
      app.user = {
        uid: localFirst.CLIENT_ID,
        role: localFirst.state.role || 'customer',
        displayName:
          localFirst.state.profile?.displayName || cleanName || 'Walk-In Cyclist'
      }
    }

    if (shopId && !localFirst.isWorkshopStaffRole()) {
      localFirst.setSelectedShop(shopId, ownerPublicKey || '', [], {
        shopId,
        shopName,
        openingHours: shopOpeningHours,
        phone: shopPhone,
        ...(bookingEncryptionPublicKey ? { bookingEncryptionPublicKey } : {})
      })
    }
  }

  async function claimWalkInJobImmediately({
    customerName = '',
    customerPhone = '',
    customerEmail = '',
    bikeMake = '',
    bikeModel = '',
    notes = '',
    selectedBikeId = ''
  } = {}) {
    if (!shopId) {
      throw new Error('Missing bike shop link — please scan the front-desk QR code again.')
    }
    if (deskToken) {
      const alreadyClaimed = (localFirst.state?.jobs || []).find(
        (j) => j && j.booking?.deskToken === deskToken
      )
      if (alreadyClaimed) {
        claimedJobId = alreadyClaimed.id
        return alreadyClaimed
      }
    }

    ensureCustomerSession(customerName, customerPhone, customerEmail)

    let linkedBike = selectedBikeId ? localFirst.getBike(selectedBikeId) : null
    if (!linkedBike) {
      linkedBike = await localFirst.saveBike({
        make: bikeMake || 'Walk-in',
        model: bikeModel || 'Bike',
        color: '#33B679',
        phone: customerPhone,
        customer: {
          name: customerName,
          phone: customerPhone,
          email: customerEmail
        },
        notes
      })
    }

    const hasBikeTitle = Boolean(
      bikeMake ||
        bikeModel ||
        (linkedBike &&
          linkedBike.make &&
          !(linkedBike.make === 'Walk-in' && linkedBike.model === 'Bike'))
    )
    const fallbackWalkInTitle = deskCode
      ? customerName
        ? `Walk-In #${deskCode} — ${customerName}`
        : `Walk-In #${deskCode}`
      : customerName
        ? `Walk-In Check-In — ${customerName}`
        : 'Walk-In Check-In'
    const jobTitle = hasBikeTitle
      ? `${bikeMake || linkedBike?.make || ''} ${bikeModel || linkedBike?.model || ''}`.trim()
      : fallbackWalkInTitle

    const now = Date.now()
    const jobId = 'job_' + now.toString(36) + '_' + Math.random().toString(36).slice(2, 7)
    const newJob = {
      id: jobId,
      name: jobTitle,
      description: notes,
      status: 'Booked',
      createdByRole: 'customer',
      shopId,
      shopName,
      ...(ownerPublicKey ? { shopPublicKey: ownerPublicKey, ownerPublicKey } : {}),
      bike: linkedBike ? linkedBike.id : '',
      theBike: linkedBike
        ? {
            id: linkedBike.id,
            make: linkedBike.make || '',
            model: linkedBike.model || '',
            color: linkedBike.color || '#33B679'
          }
        : { make: bikeMake || 'Walk-in', model: bikeModel || 'Bike', color: '#33B679' },
      customer: {
        name: customerName,
        phone: customerPhone,
        email: customerEmail
      },
      phone: customerPhone,
      email: customerEmail,
      services: [],
      booking: {
        status: 'accepted',
        walkInCheckIn: true,
        needsShopDetails: true,
        ...(deskToken ? { deskToken, deskCode } : {}),
        customerDropOffTime: 'At desk',
        shopConfirmedTime: 'At desk',
        deliveryStatus: 'sending',
        shopName,
        decidedAt: now,
        decidedBy: deskCode ? `Walk-In Desk QR #${deskCode}` : 'Walk-in Desk Check-In'
      },
      updatedAt: now
    }

    await localFirst.saveJob(newJob)
    claimedJobId = newJob.id

    if (typeof localFirst.submitBookingRequestToShop === 'function') {
      await localFirst.submitBookingRequestToShop(newJob.id, {
        shopId,
        ...(bookingEncryptionPublicKey ? { bookingEncryptionPublicKey } : {}),
        ...(temporaryLanUrl ? { lanUrl: temporaryLanUrl } : {})
      })
    }

    const savedJob = (localFirst.state.jobs || []).find((j) => j.id === newJob.id) || newJob
    if (
      savedJob.sharing?.enabled &&
      typeof localFirst.SyncTargets?.Firestore?.startSharedJobLiveSync === 'function'
    ) {
      localFirst.SyncTargets.Firestore.startSharedJobLiveSync(savedJob)
    }

    return savedJob
  }

  async function autoClaimOnScan() {
    if (!deskToken || claimedJobId || claimingTicket || destroyed || !shopId) return
    claimingTicket = true
    captureDrafts()
    render()
    try {
      await claimWalkInJobImmediately({
        customerName: draftName.trim(),
        customerPhone: draftPhone.trim(),
        customerEmail: draftEmail.trim()
      })
    } catch (err) {
      errorMsg = formatUserError(err, { kind: 'shared_job' })
    } finally {
      claimingTicket = false
      if (!destroyed) {
        captureDrafts()
        render()
      }
    }
  }

  function resolveShopDetails() {
    if (!shopId || typeof localFirst.fetchPublicShopBundle !== 'function') {
      loadingShop = false
      render()
      if (deskToken && !claimedJobId) autoClaimOnScan()
      return
    }
    localFirst
      .fetchPublicShopBundle(shopId)
      .then(async (bundle) => {
        if (destroyed || !bundle) return
        let valid = true
        if (bundle.ownerPublicKey && typeof localFirst.verifyPublicShopShareBundle === 'function') {
          const check = await localFirst
            .verifyPublicShopShareBundle(bundle, bundle.ownerPublicKey)
            .catch(() => ({ valid: false }))
          valid = Boolean(check && check.valid)
        }
        if (destroyed || !valid) return
        if (bundle.shopName) shopName = bundle.shopName
        if (bundle.openingHours) shopOpeningHours = bundle.openingHours
        if (bundle.phone) shopPhone = bundle.phone
        if (bundle.ownerPublicKey) ownerPublicKey = bundle.ownerPublicKey
        if (bundle.bookingEncryptionPublicKey) {
          bookingEncryptionPublicKey = bundle.bookingEncryptionPublicKey
        }
        shopVerified = true
      })
      .catch(() => {})
      .finally(() => {
        if (destroyed) return
        loadingShop = false
        captureDrafts()
        render()
        if (deskToken && !claimedJobId) {
          autoClaimOnScan()
        }
      })
  }

  async function handleSubmit(e) {
    if (e) e.preventDefault()
    if (submitting) return
    captureDrafts()

    const customerName = draftName.trim()
    const customerPhone = draftPhone.trim()
    const customerEmail = draftEmail.trim()
    const bikeMake = draftBikeMake.trim()
    const bikeModel = draftBikeModel.trim()
    const notes = draftNotes.trim()

    if (!claimedJobId && !customerName) {
      errorMsg = 'Please enter your name so the workshop team knows whose bike this is.'
      render()
      wrapper.querySelector('#checkin-customer-name')?.focus()
      return
    }
    if (!shopId) {
      errorMsg = 'Missing bike shop link — please scan the front-desk QR code again.'
      render()
      return
    }

    submitting = true
    errorMsg = ''
    render()

    try {
      let activeJob = claimedJobId
        ? (localFirst.state?.jobs || []).find((j) => j && j.id === claimedJobId)
        : null

      if (!activeJob) {
        activeJob = await claimWalkInJobImmediately({
          customerName,
          customerPhone,
          customerEmail,
          bikeMake,
          bikeModel,
          notes,
          selectedBikeId: draftSelectedBikeId
        })
      } else {
        // Merge ONLY customer-entered fields onto the live claimed job so we never clobber details
        // the front desk team may have already filled in simultaneously!
        ensureCustomerSession(customerName, customerPhone, customerEmail)

        let linkedBike = draftSelectedBikeId
          ? localFirst.getBike(draftSelectedBikeId)
          : activeJob.bike
            ? localFirst.getBike(activeJob.bike)
            : null

        const hasWorkshopBikeDetails = Boolean(
          activeJob &&
            ((activeJob.booking && activeJob.booking.needsShopDetails === false) ||
              (activeJob.theBike &&
                activeJob.theBike.make &&
                !(activeJob.theBike.make === 'Walk-in' && activeJob.theBike.model === 'Bike')))
        )

        if (
          linkedBike &&
          (bikeMake || bikeModel || customerName || customerPhone || customerEmail || notes)
        ) {
          const isPlaceholder = linkedBike.make === 'Walk-in' && linkedBike.model === 'Bike'
          linkedBike = await localFirst.saveBike({
            ...linkedBike,
            id: linkedBike.id,
            make: hasWorkshopBikeDetails
              ? linkedBike.make
              : bikeMake || (isPlaceholder ? linkedBike.make : linkedBike.make),
            model: hasWorkshopBikeDetails
              ? linkedBike.model
              : bikeModel || (isPlaceholder ? linkedBike.model : linkedBike.model),
            phone: customerPhone || linkedBike.phone || '',
            customer: {
              ...(linkedBike.customer || {}),
              name: customerName || linkedBike.customer?.name || '',
              phone: customerPhone || linkedBike.customer?.phone || '',
              email: customerEmail || linkedBike.customer?.email || ''
            },
            notes: hasWorkshopBikeDetails
              ? linkedBike.notes || notes || ''
              : notes || linkedBike.notes || ''
          })
        }

        const existingIsWalkInTitle = String(activeJob.name || '').startsWith('Walk-In')
        const nextTitle = hasWorkshopBikeDetails
          ? activeJob.name
          : bikeMake || bikeModel
            ? `${bikeMake || ''} ${bikeModel || ''}`.trim()
            : existingIsWalkInTitle && customerName
              ? deskCode
                ? `Walk-In #${deskCode} — ${customerName}`
                : `Walk-In Check-In — ${customerName}`
              : activeJob.name

        const now = Date.now()
        const updatedJob = {
          ...activeJob,
          name: nextTitle,
          description: hasWorkshopBikeDetails
            ? activeJob.description || notes || ''
            : notes || activeJob.description || '',
          bike: linkedBike ? linkedBike.id : activeJob.bike,
          theBike: hasWorkshopBikeDetails
            ? activeJob.theBike
            : {
                ...(activeJob.theBike || {}),
                ...(linkedBike ? { id: linkedBike.id } : {}),
                ...(bikeMake ? { make: bikeMake } : {}),
                ...(bikeModel ? { model: bikeModel } : {})
              },
          ...(linkedBike && !hasWorkshopBikeDetails ? { bikeRecord: linkedBike } : {}),
          customer: {
            ...(activeJob.customer || {}),
            ...(customerName ? { name: customerName } : {}),
            ...(customerPhone ? { phone: customerPhone } : {}),
            ...(customerEmail ? { email: customerEmail } : {})
          },
          phone: customerPhone || activeJob.phone || '',
          email: customerEmail || activeJob.email || '',
          walkInCustomerContactSyncAt: now,
          updatedAt: now
        }
        await localFirst.saveJob(updatedJob, { allowWalkInCustomerContactUpdate: true })
        activeJob = updatedJob
        if (temporaryLanUrl && typeof localFirst.submitBookingRequestToShop === 'function') {
          await localFirst
            .submitBookingRequestToShop(updatedJob.id, {
              shopId,
              ...(bookingEncryptionPublicKey ? { bookingEncryptionPublicKey } : {}),
              lanUrl: temporaryLanUrl,
              lanOnly: true,
              isContactUpdate: true
            })
            .catch(() => {})
        }
      }

      navigateToJob(activeJob.id)
    } catch (err) {
      submitting = false
      errorMsg = formatUserError(err, { kind: 'shared_job' })
      render()
    }
  }

  function render() {
    const activeElId =
      typeof document !== 'undefined' &&
      document.activeElement &&
      wrapper.contains(document.activeElement)
        ? document.activeElement.id
        : ''

    wrapper.innerHTML = `
      <div class="card edit-card walkin-checkin-card" data-testid="walkin-checkin-view">
        <div class="card-title">
          <div class="walkin-checkin-badge-row">
            <span class="walkin-badge" data-testid="walkin-checkin-badge">
              &#128690; Walk-In Check-In${deskCode ? ` &mdash; #${escapeHtml(deskCode)}` : ''}
            </span>
            ${
              shopVerified
                ? '<span class="verified-shop-pill" data-testid="walkin-shop-verified">&#9989; Verified Shop</span>'
                : ''
            }
          </div>
          <h1 data-testid="walkin-shop-heading">Check In at ${escapeHtml(shopName)}</h1>
          <p class="panel-hint" style="margin: 4px 0 0;">
            ${
              claimedJobId
                ? `Ticket${deskCode ? ` <strong>#${escapeHtml(deskCode)}</strong>` : ''} is live at the desk. Add your contact details or open it now.`
                : 'No app or account needed. Enter your details; the shop will add your bike and quote.'
            }
          </p>
          ${
            shopOpeningHours || shopPhone
              ? `<div class="job-meta-row" style="margin-top: 8px; font-size: 0.85rem;">
                  ${shopOpeningHours ? `<span><strong>Hours:</strong> ${escapeHtml(shopOpeningHours)}</span>` : ''}
                  ${shopPhone ? `<span><strong>Phone:</strong> ${escapeHtml(shopPhone)}</span>` : ''}
                </div>`
              : ''
          }
        </div>

        <div class="card-text">
          ${
            errorMsg
              ? `<div class="status-banner status-banner-error" data-testid="walkin-checkin-error" style="margin-bottom: 12px;">
                  <span>${escapeHtml(errorMsg)}</span>
                </div>`
              : ''
          }
          ${
            claimingTicket
              ? `<div class="status-banner status-banner-info" data-testid="walkin-claiming-banner" style="margin-bottom: 12px;">
                  <span>&#9203; Claiming unique Ticket ${deskCode ? `<strong>#${escapeHtml(deskCode)}</strong>` : ''} with ${escapeHtml(shopName)}&hellip;</span>
                </div>`
              : claimedJobId
                ? `<div class="status-banner status-banner-success" data-testid="walkin-ticket-claimed-banner" style="margin-bottom: 12px;">
                    <span>
                      &#9989; <strong>Ticket ${deskCode ? `#${escapeHtml(deskCode)} ` : ''}Claimed!</strong>
                      It is open at ${escapeHtml(shopName)}'s front desk.
                    </span>
                  </div>`
                : loadingShop
                  ? `<div class="status-banner status-banner-info" style="margin-bottom: 12px;">
                      <span>Connecting to ${escapeHtml(shopName)}&hellip; You can enter your details below.</span>
                    </div>`
                  : ''
          }

          <form id="walkin-checkin-form" data-testid="walkin-checkin-form">
            <label class="form-field">
              <span>Your Name${claimedJobId ? ' (optional — or let the desk enter it)' : ' *'}</span>
              <input
                type="text"
                id="checkin-customer-name"
                data-testid="checkin-customer-name"
                ${claimedJobId ? '' : 'required'}
                autocomplete="name"
                placeholder="e.g. Maya Patel"
                value="${escapeAttr(draftName)}"
              />
            </label>

            <div class="form-row-2">
              <label class="form-field">
                <span>Phone (for repair updates)</span>
                <input
                  type="tel"
                  id="checkin-customer-phone"
                  data-testid="checkin-customer-phone"
                  autocomplete="tel"
                  placeholder="e.g. +44 7700 900123"
                  value="${escapeAttr(draftPhone)}"
                />
              </label>
              <label class="form-field">
                <span>Email (optional, for your invoice)</span>
                <input
                  type="email"
                  id="checkin-customer-email"
                  data-testid="checkin-customer-email"
                  autocomplete="email"
                  placeholder="e.g. maya@example.com"
                  value="${escapeAttr(draftEmail)}"
                />
              </label>
            </div>

            ${
              savedBikes.length > 0
                ? `
              <label class="form-field">
                <span>Choose a saved bike (optional)</span>
                <select id="checkin-saved-bike" data-testid="checkin-saved-bike" class="form-select">
                  <option value="">-- New bike / let the shop fill it in --</option>
                  ${savedBikes
                    .map(
                      (b) => `
                    <option value="${escapeAttr(b.id)}" ${draftSelectedBikeId === b.id ? 'selected' : ''}>
                      ${escapeHtml(`${b.make || ''} ${b.model || ''}`.trim() || b.name || 'Saved Bike')}
                    </option>
                  `
                    )
                    .join('')}
                </select>
              </label>
            `
                : ''
            }

            <div class="walkin-optional-box">
              <div class="walkin-optional-title">Optional &mdash; the shop can fill this in</div>
              <div class="form-row-2">
                <label class="form-field" style="margin-bottom: 6px;">
                  <span>Bike Make</span>
                  <input
                    type="text"
                    id="checkin-bike-make"
                    data-testid="checkin-bike-make"
                    placeholder="e.g. Brompton, Trek, Specialized"
                    value="${escapeAttr(draftBikeMake)}"
                  />
                </label>
                <label class="form-field" style="margin-bottom: 6px;">
                  <span>Bike Model</span>
                  <input
                    type="text"
                    id="checkin-bike-model"
                    data-testid="checkin-bike-model"
                    placeholder="e.g. C Line, FX2"
                    value="${escapeAttr(draftBikeModel)}"
                  />
                </label>
              </div>
              <label class="form-field" style="margin-bottom: 0;">
                <span>What needs looking at?</span>
                <textarea
                  id="checkin-notes"
                  data-testid="checkin-notes"
                  rows="2"
                  placeholder="e.g. Rear puncture, gears skipping, full service..."
                >${escapeHtml(draftNotes)}</textarea>
              </label>
            </div>

            <div class="walkin-submit-row">
              <button
                type="submit"
                id="btn-submit-checkin"
                data-testid="btn-submit-checkin"
                class="btn btn-primary walkin-submit-btn"
                ${submitting || claimingTicket ? 'disabled' : ''}
              >
                ${
                  submitting
                    ? 'Saving&hellip;'
                    : claimedJobId
                      ? '&#9989; Save My Details &amp; Open Live Ticket'
                      : '&#9989; Check In &amp; Claim Repair Ticket'
                }
              </button>
              ${
                claimedJobId
                  ? `<button
                      type="button"
                      id="btn-open-claimed-ticket"
                      data-testid="btn-open-claimed-ticket"
                      class="btn btn-secondary walkin-submit-btn"
                      style="margin-top: 8px;"
                    >
                      Skip &mdash; Open Live Ticket Now &rarr;
                    </button>`
                  : ''
              }
            </div>

            <p class="panel-hint" style="margin-top: 10px; font-size: 0.8rem;">
              &#128274; Your details are sent securely to <strong>${escapeHtml(shopName)}</strong>.
            </p>
          </form>
        </div>
      </div>
    `

    wrapper.querySelector('#walkin-checkin-form')?.addEventListener('submit', handleSubmit)
    wrapper.querySelector('#btn-open-claimed-ticket')?.addEventListener('click', () => {
      if (claimedJobId) navigateToJob(claimedJobId)
    })

    if (activeElId) {
      const nextFocus = wrapper.querySelector(`#${activeElId}`)
      if (nextFocus && typeof nextFocus.focus === 'function') {
        nextFocus.focus()
      }
    }
  }

  render()
  resolveShopDetails()

  return () => {
    destroyed = true
  }
}
