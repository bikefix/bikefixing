import localFirst, {
  decodeGeohashBounds,
  getDistanceBetweenGeohashesKm
} from '../../localFirst.js'
import { isBlankOrGenericDisplayName } from '../../core/geoPricing.js'
import { getDefaultMapCenter, getLocale, t } from '../../i18n/index.js'
import {
  filterPartsList,
  renderGroupedPartResultsHtml,
  bindPartPickerNavigation
} from '../../partPicker.js'
import {
  emptyOtherDraft,
  bindOtherPartForm,
  copyPartIntoDraft,
  resolveOtherPartDraft
} from '../../otherPart.js'
import { renderSafeMarkdown } from '../../markdown.js'
import {
  escapeAttr,
  escapeHtml,
  formatMoney,
  roleLabelFor,
  renderPartPickerRowHtml,
  renderOtherPartPickerOptionHtml,
  renderOtherPartFormHtml,
  writeNewJobDraftToUrlHash,
  navigateApp
} from '../viewUtils.js'
import {
  collectBikeMakeSuggestions,
  filterBikeMakeSuggestions,
  filterCustomersList,
  formatBikeShortLabel
} from './customerIndex.js'
import { logger } from '../../core/logger.js'
import { createPartEventsFromAwaiting } from '../../core/partEvents.js'
import {
  AWAITING_PART_STATUSES,
  AWAITING_PART_STATUS_LABELS,
  normalizeAwaitingPartStatus
} from '../../core/awaitingParts.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput
} from '../../postcodeLookup.js'

const validAwaitingStatus = (value) => (AWAITING_PART_STATUSES.includes(value) ? value : '')
const NEW_JOB_CUSTOMER_SEARCH_MIN_CHARS = 2
const NEW_JOB_CUSTOMER_RESULTS_PAGE_SIZE = 50
const NEW_JOB_CUSTOMER_SEARCH_DEBOUNCE_MS = 100
const NEW_JOB_PART_SEARCH_DEBOUNCE_MS = 100
const NEW_JOB_SHOP_SEARCH_DEBOUNCE_MS = 120
const NEW_JOB_DRAFT_DEBOUNCE_MS = 300

export function bindNewJobFormEvents(wrapper, ctx) {
    if (typeof ctx.newJobFormCleanup === 'function') {
      ctx.newJobFormCleanup()
      ctx.newJobFormCleanup = null
    }
    // In-between shop selector page state (used when customer starts a new job without a shop)
    let njShopSelectorShowMap = false
    let njShopSelectorSearchQuery = ''
    let njShopSelectorLeafletMap = null
    let njShopSelectorPublicShopsUnsub = null
    let njShopSelectorPublicShopsCache = null
    let njShopSelectorFallbackFetched = false

    let customerSearchDebounceTimer = null
    let customerScrollRafId = null
    let partSearchDebounceTimer = null
    let shopSearchDebounceTimer = null
    let latestSelectorShops = []
    let draftHashTimer = null
    let draftHashPending = false

    const cancelCustomerSearchDebounce = () => {
      if (customerSearchDebounceTimer !== null) {
        clearTimeout(customerSearchDebounceTimer)
        customerSearchDebounceTimer = null
      }
    }

    const cancelPartSearchDebounce = () => {
      if (partSearchDebounceTimer !== null) {
        clearTimeout(partSearchDebounceTimer)
        partSearchDebounceTimer = null
      }
    }

    const cancelShopSearchDebounce = () => {
      if (shopSearchDebounceTimer !== null) {
        clearTimeout(shopSearchDebounceTimer)
        shopSearchDebounceTimer = null
      }
    }

    const cancelScheduledDraftHash = () => {
      if (draftHashTimer !== null) {
        clearTimeout(draftHashTimer)
        draftHashTimer = null
      }
      draftHashPending = false
    }

    ctx.newJobFormCleanup = () => {
      cancelCustomerSearchDebounce()
      if (customerScrollRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(customerScrollRafId)
        customerScrollRafId = null
      }
      cancelPartSearchDebounce()
      cancelShopSearchDebounce()
      cancelScheduledDraftHash()
      destroyNjShopMap()
      if (njShopSelectorPublicShopsUnsub) {
        njShopSelectorPublicShopsUnsub()
        njShopSelectorPublicShopsUnsub = null
      }
    }

    function getAllExtraPagesForNewJob() {
      const extra = []
      const appPages = ctx.app?.shopPages || ctx.app?.pages || []
      if (Array.isArray(appPages)) extra.push(...appPages)
      return extra
    }

    function getPublicShopsForNewJob() {
      if (Array.isArray(ctx.remotePublicShops) && ctx.remotePublicShops.length > 0) {
        return ctx.remotePublicShops
      }
      return Array.isArray(njShopSelectorPublicShopsCache) ? njShopSelectorPublicShopsCache : []
    }

    function buildBookingShopMeta(shop) {
      if (!shop || !shop.shopId) return null
      const bundle = shop._bundle || null
      return {
        shopId: shop.shopId,
        shopName: shop.shopName || bundle?.shopName || shop.shopId,
        openingHours: shop.openingHours || bundle?.openingHours || '',
        phone: shop.phone || bundle?.phone || '',
        ...(shop.currency || bundle?.currency
          ? { currency: String(shop.currency || bundle?.currency).trim().toUpperCase() }
          : {}),
        geohash: shop.geohash || bundle?.geohash || '',
        ...(String(shop.bookingEncryptionPublicKey || bundle?.bookingEncryptionPublicKey || '').trim()
          ? {
              bookingEncryptionPublicKey: String(
                shop.bookingEncryptionPublicKey || bundle?.bookingEncryptionPublicKey
              ).trim()
            }
          : {}),
        instantBookingEnabled: Boolean(
          shop.instantBookingEnabled ?? bundle?.instantBookingEnabled
        ),
        instantBookingSince: String(
          shop.instantBookingSince || bundle?.instantBookingSince || ''
        ).trim(),
        instantBookingUpdatedAt:
          Number(shop.instantBookingUpdatedAt || bundle?.instantBookingUpdatedAt || 0) || 0,
        verifiedShop:
          Boolean(shop.verifiedShop) || Number(shop.verifiedCustomerCount || 0) >= 3,
        verifiedCustomerCount: Number(shop.verifiedCustomerCount || 0) || 0
      }
    }

    function selectBookingShop(shop) {
      if (!shop || !shop.shopId || localFirst.isWorkshopStaffRole()) return
      readCreateFormFieldsIntoDraft()
      const prevShopId = ctx.bookingShopId || ''
      if (prevShopId && prevShopId !== shop.shopId) {
        ctx.pendingNewJobParts = []
        ctx.pendingDeepLinkParts = []
        ctx.newJobOtherFormOpen = false
        ctx.newJobOtherDraft = emptyOtherDraft()
        ctx.newJobMaxPriceValue = '45'
      }
      ctx.bookingShopId = shop.shopId
      ctx.bookingShopPublicKey = String(shop.publicKey || shop._bundle?.ownerPublicKey || '').trim()
      ctx.bookingShopInfo = buildBookingShopMeta(shop)
      ctx.skipBookingShop = false
      ctx.shopMenuLoadFor = ''
      ctx.newJobShopImportStatus = ''
      destroyNjShopMap()
      persistNewJobDraftToUrlHash()
      ctx.render()
    }

    function clearBookingShop({ skip = false } = {}) {
      readCreateFormFieldsIntoDraft()
      ctx.bookingShopId = ''
      ctx.bookingShopPublicKey = ''
      ctx.bookingShopInfo = null
      ctx.skipBookingShop = Boolean(skip)
      ctx.shopMenuLoadFor = ''
      ctx.newJobShopImportStatus = ''
      ctx.pendingNewJobParts = []
      ctx.pendingDeepLinkParts = []
      ctx.newJobOtherFormOpen = false
      ctx.newJobOtherDraft = emptyOtherDraft()
      ctx.newJobMaxPriceValue = '45'
      destroyNjShopMap()
      persistNewJobDraftToUrlHash()
      ctx.render()
    }

    const readCreateFormFieldsIntoDraft = () => {
      if (!ctx.showCreateForm || !wrapper.querySelector('[data-testid="create-job-panel"]')) {
        return null
      }
      const isCustomerRole = localFirst.state?.role === 'customer'
      const defaultCustomerDisplayName = isCustomerRole
        ? localFirst.state?.profile?.displayName || roleLabelFor('customer')
        : ''
      const makeVal = wrapper.querySelector('#new-bike-make')?.value ?? ''
      const modelVal = wrapper.querySelector('#new-bike-model')?.value ?? ''
      const custNameVal = wrapper.querySelector('#new-customer-name')?.value ?? ''
      const custPhoneVal = wrapper.querySelector('#new-customer-phone')?.value ?? ''
      const custEmailVal = wrapper.querySelector('#new-customer-email')?.value ?? ''
      const colorVal = wrapper.querySelector('#new-bike-color')?.value ?? ''
      const dueVal = wrapper.querySelector('#new-job-due')?.value ?? ''
      const dropoffVal = wrapper.querySelector('#new-job-dropoff-time')?.value ?? ''
      const notesVal = wrapper.querySelector('#new-job-notes')?.value ?? ''
      const checkedTriageIds = Array.from(
        wrapper.querySelectorAll('[data-booking-triage-id]:checked')
      )
        .map((chk) => chk.getAttribute('data-booking-triage-id') || '')
        .filter(Boolean)

      ctx.prefillMake = makeVal
      ctx.prefillModel = modelVal
      ctx.prefillCustomerName =
        isCustomerRole && !ctx.prefillCustomerName && custNameVal === defaultCustomerDisplayName
          ? ''
          : custNameVal
      ctx.prefillCustomerPhone = custPhoneVal
      ctx.prefillCustomerEmail = custEmailVal
      ctx.prefillBikeColor = colorVal && colorVal.toLowerCase() !== '#33b679' ? colorVal : ''
      ctx.prefillDue = dueVal && dueVal !== localFirst.getTodayKey() ? dueVal : ''
      ctx.prefillDropOff = dropoffVal
      ctx.prefillNotes = notesVal
      ctx.prefillTriage = checkedTriageIds

      const combinedParts = []
      const seenPartIds = new Set()
      ctx.pendingNewJobParts.forEach((p) => {
        if (p?.custom) {
          combinedParts.push({
            type: 'other',
            title: p.title,
            itemPrice: p.itemPrice,
            labourPrice: p.labourPrice,
            num: Math.max(1, parseInt(p.num || 1, 10) || 1),
            awaitingStatus: validAwaitingStatus(p.awaitingStatus)
          })
          return
        }
        if (p && p.partId && !seenPartIds.has(p.partId)) {
          seenPartIds.add(p.partId)
          combinedParts.push({
            partId: p.partId,
            num: Math.max(1, parseInt(p.num || 1, 10) || 1),
            awaitingStatus: validAwaitingStatus(p.awaitingStatus)
          })
        }
      })
      ctx.pendingDeepLinkParts.forEach((p) => {
        if (p?.type === 'other') {
          combinedParts.push({
            type: 'other',
            title: p.title,
            itemPrice: p.itemPrice,
            labourPrice: p.labourPrice,
            num: Math.max(1, parseInt(p.num || 1, 10) || 1),
            awaitingStatus: validAwaitingStatus(p.awaitingStatus)
          })
          return
        }
        const pid = typeof p === 'string' ? p : p?.partId
        if (pid && !seenPartIds.has(pid)) {
          seenPartIds.add(pid)
          combinedParts.push({
            partId: pid,
            num: Math.max(1, parseInt(p?.num || 1, 10) || 1),
            awaitingStatus: validAwaitingStatus(p?.awaitingStatus)
          })
        }
      })

      return {
        customerId: ctx.preselectedCustomerId,
        bikeId: ctx.preselectedBikeId,
        make: makeVal,
        model: modelVal,
        name: ctx.prefillCustomerName,
        phone: custPhoneVal,
        email: custEmailVal,
        color: ctx.prefillBikeColor,
        due: ctx.prefillDue,
        dropoff: dropoffVal,
        notes: notesVal,
        shop: ctx.bookingShopId || '',
        parts: combinedParts,
        triage: checkedTriageIds
      }
    }

    const persistNewJobDraftToUrlHash = () => {
      cancelScheduledDraftHash()
      const draft = readCreateFormFieldsIntoDraft()
      if (!draft) return
      writeNewJobDraftToUrlHash(draft)
    }

    const schedulePersistNewJobDraftToUrlHash = () => {
      if (draftHashTimer !== null) {
        clearTimeout(draftHashTimer)
      }
      draftHashPending = true
      draftHashTimer = setTimeout(() => {
        draftHashTimer = null
        if (!draftHashPending) return
        draftHashPending = false
        if (ctx.destroyed || !ctx.showCreateForm) return
        const latestDraft = readCreateFormFieldsIntoDraft()
        if (latestDraft) writeNewJobDraftToUrlHash(latestDraft)
      }, NEW_JOB_DRAFT_DEBOUNCE_MS)
    }

    const applySelectedBikeToCreateForm = (nextBikeId, { focusNewBikeInput = false } = {}) => {
      readCreateFormFieldsIntoDraft()
      ctx.preselectedBikeId = nextBikeId || ''
      const pickedBike = ctx.preselectedBikeId ? localFirst.getBike(ctx.preselectedBikeId) : null
      if (pickedBike) {
        ctx.explicitNewBikeForCustomer = false
        if (pickedBike.customerId) {
          ctx.preselectedCustomerId = pickedBike.customerId
        }
        const linkedCust = ctx.preselectedCustomerId
          ? localFirst.getCustomer(ctx.preselectedCustomerId)
          : null
        ctx.prefillMake = pickedBike.make || ''
        ctx.prefillModel = pickedBike.model || ''
        ctx.prefillBikeColor =
          pickedBike.color && pickedBike.color.toLowerCase() !== '#33b679'
            ? pickedBike.color
            : ''
        if (linkedCust?.name || pickedBike.customer?.name) {
          ctx.prefillCustomerName = linkedCust?.name || pickedBike.customer?.name || ''
        }
        if (linkedCust?.phone || pickedBike.phone || pickedBike.customer?.phone) {
          ctx.prefillCustomerPhone =
            linkedCust?.phone || pickedBike.phone || pickedBike.customer?.phone || ''
        }
        if (linkedCust?.email || pickedBike.customer?.email) {
          ctx.prefillCustomerEmail = linkedCust?.email || pickedBike.customer?.email || ''
        }
      } else {
        ctx.explicitNewBikeForCustomer = true
        ctx.prefillMake = ''
        ctx.prefillModel = ''
        ctx.prefillBikeColor = ''
      }
      ctx.render()
      persistNewJobDraftToUrlHash()
      if (!pickedBike && focusNewBikeInput) {
        wrapper.querySelector('#new-bike-make')?.focus()
      }
    }

    const bikeSelect = wrapper.querySelector('#new-job-bike-select')
    if (bikeSelect) {
      bikeSelect.addEventListener('change', () => {
        applySelectedBikeToCreateForm(bikeSelect.value)
      })
    }

    const makeInput = wrapper.querySelector('#new-bike-make')
    const makeSuggestionsEl = wrapper.querySelector('#new-bike-make-suggestions')
    if (makeInput && makeSuggestionsEl) {
      const allMakeSuggestions = collectBikeMakeSuggestions(
        localFirst.getVisibleBikesForRole(localFirst.state?.role)
      )
      let makeOptions = []
      let activeMakeIdx = -1

      const closeMakeSuggestions = () => {
        makeSuggestionsEl.hidden = true
        makeSuggestionsEl.innerHTML = ''
        makeInput.setAttribute('aria-expanded', 'false')
        makeOptions = []
        activeMakeIdx = -1
      }

      const updateActiveMakeHighlight = () => {
        const buttons = makeSuggestionsEl.querySelectorAll('.bike-make-option')
        buttons.forEach((btn, idx) => {
          const isActive = idx === activeMakeIdx
          btn.classList.toggle('active', isActive)
          btn.setAttribute('aria-selected', isActive ? 'true' : 'false')
        })
      }

      const renderMakeSuggestions = (query) => {
        const matches = filterBikeMakeSuggestions(allMakeSuggestions, query)
        if (matches.length === 0) {
          closeMakeSuggestions()
          return
        }
        makeOptions = matches
        activeMakeIdx = -1
        makeSuggestionsEl.innerHTML = matches
          .map(
            (make, idx) =>
              `<button type="button" class="bike-make-option" role="option" aria-selected="false" data-action="pick-bike-make" data-make-value="${escapeAttr(make)}" data-testid="bike-make-option-${idx}">${escapeHtml(make)}</button>`
          )
          .join('')
        makeSuggestionsEl.hidden = false
        makeInput.setAttribute('aria-expanded', 'true')
      }

      const pickMakeSuggestion = (make) => {
        makeInput.value = make
        closeMakeSuggestions()
        persistNewJobDraftToUrlHash()
      }

      makeInput.addEventListener('focus', () => {
        if (allMakeSuggestions.length > 0) renderMakeSuggestions(makeInput.value)
      })
      makeInput.addEventListener('click', () => {
        if (allMakeSuggestions.length > 0) renderMakeSuggestions(makeInput.value)
      })
      makeInput.addEventListener('input', () => {
        renderMakeSuggestions(makeInput.value)
      })
      makeInput.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') {
          if (makeSuggestionsEl.hidden) {
            if (allMakeSuggestions.length > 0) {
              renderMakeSuggestions(makeInput.value)
            }
            return
          }
          e.preventDefault()
          activeMakeIdx = (activeMakeIdx + 1) % makeOptions.length
          updateActiveMakeHighlight()
        } else if (e.key === 'ArrowUp') {
          if (makeSuggestionsEl.hidden || makeOptions.length === 0) return
          e.preventDefault()
          activeMakeIdx = activeMakeIdx <= 0 ? makeOptions.length - 1 : activeMakeIdx - 1
          updateActiveMakeHighlight()
        } else if (e.key === 'Enter') {
          if (!makeSuggestionsEl.hidden && activeMakeIdx >= 0 && makeOptions[activeMakeIdx]) {
            e.preventDefault()
            pickMakeSuggestion(makeOptions[activeMakeIdx])
          }
        } else if (e.key === 'Escape') {
          if (!makeSuggestionsEl.hidden) {
            e.preventDefault()
            closeMakeSuggestions()
          }
        }
      })
      makeInput.addEventListener('blur', () => {
        closeMakeSuggestions()
      })
      makeSuggestionsEl.addEventListener('mousedown', (e) => {
        if (e.target?.closest?.('[data-action="pick-bike-make"]')) {
          e.preventDefault()
        }
      })
      makeSuggestionsEl.addEventListener('click', (e) => {
        const btn = e.target?.closest?.('[data-action="pick-bike-make"]')
        if (!btn) return
        pickMakeSuggestion(btn.getAttribute('data-make-value') || '')
      })
    }

    wrapper.querySelectorAll('[data-action="pick-customer-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bikeId = btn.getAttribute('data-bike-id') || ''
        applySelectedBikeToCreateForm(bikeId, { focusNewBikeInput: !bikeId })
      })
    })

    const selectExistingCustomer = (custId) => {
      if (!custId) return
      cancelCustomerSearchDebounce()
      readCreateFormFieldsIntoDraft()
      ctx.preselectedCustomerId = custId
      ctx.newJobCustomerSearchQuery = ''
      const custObj =
        ctx.cachedCustomerIndex?.byId.get(custId) || localFirst.getCustomer(custId) || null
      const custBikes =
        ctx.cachedCustomerIndex?.bikesByCustomerId.get(custId) ||
        localFirst.getBikesForCustomer(custId)
      const singleBike = custBikes.length === 1 ? custBikes[0] : null
      ctx.preselectedBikeId = singleBike ? singleBike.id : ''
      ctx.explicitNewBikeForCustomer = false
      ctx.prefillCustomerName = custObj?.name || singleBike?.customer?.name || ''
      ctx.prefillCustomerPhone =
        custObj?.phone || singleBike?.phone || singleBike?.customer?.phone || ''
      ctx.prefillCustomerEmail = custObj?.email || singleBike?.customer?.email || ''
      ctx.prefillMake = singleBike?.make || ''
      ctx.prefillModel = singleBike?.model || ''
      ctx.prefillBikeColor =
        singleBike?.color && singleBike.color.toLowerCase() !== '#33b679'
          ? singleBike.color
          : ''
      ctx.render()
      persistNewJobDraftToUrlHash()
    }

    let currentCustomerMatches = []
    let renderedCustomerCount = 0

    const renderCustomerOptionHtml = (customer) => {
      const bikes =
        ctx.cachedCustomerIndex?.bikesByCustomerId.get(customer.id) ||
        localFirst.getBikesForCustomer(customer.id)
      const bikesHint =
        bikes.length > 0
          ? bikes
              .slice(0, 2)
              .map(formatBikeShortLabel)
              .filter(Boolean)
              .join(', ')
          : ''
      return `
        <button
          type="button"
          class="customer-picker-option new-job-customer-option ${ctx.preselectedCustomerId === customer.id ? 'active' : ''}"
          data-action="pick-existing-customer"
          data-customer-id="${escapeAttr(customer.id)}"
          data-testid="pick-customer-${escapeAttr(customer.id)}"
        >
          <span>
            <strong>${escapeHtml(customer.name || customer.phone || customer.email || 'Customer')}</strong>
            ${customer.phone ? ` &middot; ${escapeHtml(customer.phone)}` : ''}
            ${customer.email ? ` &middot; ${escapeHtml(customer.email)}` : ''}
          </span>
          <span class="panel-hint" style="margin:0;">
            ${bikes.length} bike${bikes.length === 1 ? '' : 's'}${bikesHint ? ` (${escapeHtml(bikesHint)})` : ''}
          </span>
        </button>
      `
    }

    const renderMoreHintHtml = (shown, total) =>
      `<div class="panel-hint customer-picker-more-hint" data-testid="new-job-customer-more-hint">Showing ${shown} of ${total} matches &mdash; scroll for more or keep typing to narrow</div>`

    const appendNextCustomerBatch = (resultsEl, { fresh = false } = {}) => {
      const slice = currentCustomerMatches.slice(
        renderedCustomerCount,
        renderedCustomerCount + NEW_JOB_CUSTOMER_RESULTS_PAGE_SIZE
      )
      if (slice.length === 0) return
      renderedCustomerCount += slice.length
      const rowsHtml = slice.map(renderCustomerOptionHtml).join('')
      const total = currentCustomerMatches.length
      const hasMore = renderedCustomerCount < total
      if (fresh) {
        resultsEl.innerHTML = rowsHtml + (hasMore ? renderMoreHintHtml(renderedCustomerCount, total) : '')
        resultsEl.scrollTop = 0
        return
      }
      const existingHint = resultsEl.querySelector('[data-testid="new-job-customer-more-hint"]')
      if (existingHint) {
        existingHint.insertAdjacentHTML('beforebegin', rowsHtml)
        if (hasMore) {
          existingHint.innerHTML = `Showing ${renderedCustomerCount} of ${total} matches &mdash; scroll for more or keep typing to narrow`
        } else {
          existingHint.remove()
        }
      } else {
        resultsEl.insertAdjacentHTML('beforeend', rowsHtml)
        if (hasMore) {
          resultsEl.insertAdjacentHTML('beforeend', renderMoreHintHtml(renderedCustomerCount, total))
        }
      }
    }

    const renderNewJobCustomerResults = () => {
      if (ctx.destroyed || !wrapper.isConnected) return
      const resultsEl = wrapper.querySelector('#new-job-customer-results')
      if (!resultsEl) return
      const q = (ctx.newJobCustomerSearchQuery || '').trim()
      if (!q && ctx.preselectedCustomerId) {
        currentCustomerMatches = []
        renderedCustomerCount = 0
        resultsEl.innerHTML = ''
        return
      }
      if (q.length === 0) {
        currentCustomerMatches = []
        renderedCustomerCount = 0
        resultsEl.innerHTML = ''
        return
      }
      if (q.length < NEW_JOB_CUSTOMER_SEARCH_MIN_CHARS) {
        currentCustomerMatches = []
        renderedCustomerCount = 0
        resultsEl.innerHTML =
          '<div class="panel-hint customer-picker-more-hint" data-testid="new-job-customer-min-chars-hint">Type at least 2 characters to search customers.</div>'
        return
      }
      const matches = filterCustomersList(ctx.cachedCustomers, q, ctx.cachedCustomerIndex)
      if (matches.length === 0) {
        currentCustomerMatches = []
        renderedCustomerCount = 0
        resultsEl.innerHTML = `<div class="panel-hint" style="margin:4px 0 0;">No match for "${escapeHtml(q)}". Enter their details below to add them.</div>`
        return
      }
      currentCustomerMatches = matches
      renderedCustomerCount = 0
      appendNextCustomerBatch(resultsEl, { fresh: true })
    }

    const scheduleRenderNewJobCustomerResults = () => {
      cancelCustomerSearchDebounce()
      if ((ctx.newJobCustomerSearchQuery || '').trim().length < NEW_JOB_CUSTOMER_SEARCH_MIN_CHARS) {
        renderNewJobCustomerResults()
        return
      }
      customerSearchDebounceTimer = setTimeout(() => {
        customerSearchDebounceTimer = null
        if (!ctx.destroyed && wrapper.isConnected && ctx.showCreateForm) {
          renderNewJobCustomerResults()
        }
      }, NEW_JOB_CUSTOMER_SEARCH_DEBOUNCE_MS)
    }

    const newJobCustomerResults = wrapper.querySelector('#new-job-customer-results')
    newJobCustomerResults?.addEventListener('click', (e) => {
      const row = e.target?.closest?.('[data-action="pick-existing-customer"]')
      if (row && newJobCustomerResults.contains(row)) {
        selectExistingCustomer(row.dataset.customerId || '')
      }
    })
    newJobCustomerResults?.addEventListener(
      'scroll',
      () => {
        if (renderedCustomerCount >= currentCustomerMatches.length) return
        const checkLoadMore = () => {
          customerScrollRafId = null
          if (
            renderedCustomerCount < currentCustomerMatches.length &&
            newJobCustomerResults.scrollTop + newJobCustomerResults.clientHeight >=
              newJobCustomerResults.scrollHeight - 60
          ) {
            appendNextCustomerBatch(newJobCustomerResults)
          }
        }
        if (typeof requestAnimationFrame === 'function') {
          if (customerScrollRafId !== null) return
          customerScrollRafId = requestAnimationFrame(checkLoadMore)
        } else {
          checkLoadMore()
        }
      },
      { passive: true }
    )

    const newJobCustomerSearchInput = wrapper.querySelector('#new-job-customer-search')
    if (newJobCustomerSearchInput) {
      renderNewJobCustomerResults()
      newJobCustomerSearchInput.addEventListener('input', (e) => {
        ctx.newJobCustomerSearchQuery = e.target.value
        scheduleRenderNewJobCustomerResults()
      })
    }

    if (newJobCustomerSearchInput && newJobCustomerResults) {
      const customerSearchFields = [
        '#new-customer-name',
        '#new-customer-phone',
        '#new-customer-email'
      ]
      customerSearchFields.forEach((selector) => {
        wrapper.querySelector(selector)?.addEventListener('input', (event) => {
          ctx.newJobCustomerSearchQuery = event.target.value
          newJobCustomerSearchInput.value = event.target.value
          scheduleRenderNewJobCustomerResults()
        })
      })
    }

    const clearSelectedCustomerBtn = wrapper.querySelector('#btn-clear-selected-customer')
    if (clearSelectedCustomerBtn) {
      clearSelectedCustomerBtn.addEventListener('click', () => {
        cancelCustomerSearchDebounce()
        readCreateFormFieldsIntoDraft()
        ctx.preselectedCustomerId = ''
        ctx.preselectedBikeId = ''
        ctx.explicitNewBikeForCustomer = false
        ctx.newJobCustomerSearchQuery = ''
        ctx.prefillCustomerName = ''
        ctx.prefillCustomerPhone = ''
        ctx.prefillCustomerEmail = ''
        ctx.prefillMake = ''
        ctx.prefillModel = ''
        ctx.prefillBikeColor = ''
        ctx.render()
        persistNewJobDraftToUrlHash()
        wrapper.querySelector('#new-customer-name')?.focus()
      })
    }

    const syncMaxPriceFromSelectedItems = () => {
      const partsTotal = ctx.pendingNewJobParts.reduce(
        (acc, item) => acc + ((+item.itemPrice || 0) + (+item.labourPrice || 0)) * (+item.num || 1),
        0
      )
      const baseTotal = partsTotal
      const nextVal =
        baseTotal > 0 ? (Math.round(baseTotal * 1.1 * 100) / 100).toFixed(2) : '45'
      ctx.newJobMaxPriceValue = nextVal
    }

    const renderNewJobStagedParts = () => {
      const stagedEl = wrapper.querySelector('#new-job-staged-parts')
      syncMaxPriceFromSelectedItems()
      if (!stagedEl) return
      if (ctx.pendingNewJobParts.length === 0) {
        stagedEl.innerHTML = ''
        return
      }
      const total = ctx.pendingNewJobParts.reduce(
        (acc, item) => acc + ((+item.itemPrice || 0) + (+item.labourPrice || 0)) * (+item.num || 1),
        0
      )
      const activeCurrency =
        localFirst.state.role === 'customer' ? ctx.bookingShopInfo?.currency || '' : ''
      const isStaff = localFirst.isWorkshopStaffRole()
      stagedEl.innerHTML = `
        <div class="staged-parts-header">
          <strong>Selected Parts (${ctx.pendingNewJobParts.reduce((a, b) => a + (+b.num || 1), 0)})</strong>
          <span>Total: ${formatMoney(total, ctx.app, activeCurrency)}</span>
        </div>
        <table class="services-table" data-testid="new-job-staged-parts-table">
          <tbody>
            ${ctx.pendingNewJobParts
              .map((item, idx) => {
                const qty = Math.max(1, parseInt(item.num || 1, 10) || 1)
                const unitPrice = (+item.itemPrice || 0) + (+item.labourPrice || 0)
                const lineTotal = unitPrice * qty
                const descMd = item.jobDescription || ''
                const awaitingStatus = validAwaitingStatus(item.awaitingStatus)
                return `
                  <tr data-service-index="${idx}" data-staged-part-id="${escapeAttr(item.partId)}">
                    <td>
                      <div>${escapeHtml(item.title)}</div>
                      ${
                        !isStaff && descMd
                          ? `<div class="panel-hint" data-testid="staged-part-desc-${escapeAttr(item.partId)}" style="margin: 3px 0 0; font-size: 0.82rem;">${renderSafeMarkdown(descMd)}</div>`
                          : ''
                      }
                      
                    </td>
                    <td><input type="number" min="1" step="1" class="staged-part-qty" data-stage-qty-idx="${idx}" value="${qty}" aria-label="Qty for ${escapeAttr(item.title)}" /></td>
                    <td>${formatMoney(unitPrice, ctx.app, activeCurrency)}</td>
                    <td class="staged-part-price">${formatMoney(lineTotal, ctx.app, activeCurrency)}</td>
                    <td><button type="button" class="btn btn-text btn-sm" data-remove-staged-part="${idx}" title="Remove part">&times;</button></td>
                    <td>
                      ${
                        isStaff && awaitingStatus
                          ? `<div style="margin-top: 4px;">
                               <span class="awaiting-part-chip" data-testid="staged-awaiting-chip">
                                 <select
                                   class="awaiting-part-state awaiting-part-state-${awaitingStatus}"
                                   data-stage-awaiting-status="${idx}"
                                   data-testid="staged-awaiting-part-status"
                                   aria-label="Status for ${escapeAttr(item.title)}"
                                   title="Update this waiting part"
                                 >
                                   ${AWAITING_PART_STATUSES.map(
                                     (status) =>
                                       `<option value="${status}" ${status === awaitingStatus ? 'selected' : ''}>${escapeHtml(AWAITING_PART_STATUS_LABELS[status])}</option>`
                                   ).join('')}
                                 </select>
                                 <button
                                   type="button"
                                   class="awaiting-part-remove"
                                   data-stage-awaiting-remove="${idx}"
                                   data-testid="btn-remove-staged-awaiting-part"
                                   aria-label="Remove ${escapeAttr(item.title)} from waiting parts"
                                   title="Remove from waiting parts"
                                 >&times;</button>
                               </span>
                             </div>`
                          : isStaff
                            ? `<div style="margin-top: 4px;"><button type="button" class="btn btn-text btn-sm" data-stage-awaiting-idx="${idx}" data-testid="btn-stage-awaiting-part" title="Mark this part as waiting">&#9203;</button></div>`
                            : ''
                      }
                    </td>
                  </tr>
                `
              })
              .join('')}
          </tbody>
        </table>
      `
      stagedEl.querySelectorAll('[data-stage-qty-idx]').forEach((qtyInp) => {
        qtyInp.addEventListener('change', (e) => {
          const idx = parseInt(qtyInp.getAttribute('data-stage-qty-idx'), 10)
          const nextQty = Math.max(1, parseInt(e.target.value || '1', 10) || 1)
          if (ctx.pendingNewJobParts[idx]) {
            ctx.pendingNewJobParts[idx].num = nextQty
            renderNewJobStagedParts()
            persistNewJobDraftToUrlHash()
          }
        })
      })
      stagedEl.querySelectorAll('[data-remove-staged-part]').forEach((remBtn) => {
        remBtn.addEventListener('click', () => {
          const idx = parseInt(remBtn.getAttribute('data-remove-staged-part'), 10)
          ctx.pendingNewJobParts.splice(idx, 1)
          renderNewJobStagedParts()
          persistNewJobDraftToUrlHash()
        })
      })
      stagedEl.querySelectorAll('[data-stage-awaiting-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.getAttribute('data-stage-awaiting-idx'), 10)
          if (ctx.pendingNewJobParts[idx]) {
            ctx.pendingNewJobParts[idx].awaitingStatus = 'needs_order'
            renderNewJobStagedParts()
            persistNewJobDraftToUrlHash()
          }
        })
      })
      stagedEl.querySelectorAll('[data-stage-awaiting-status]').forEach((sel) => {
        sel.addEventListener('change', () => {
          const idx = parseInt(sel.getAttribute('data-stage-awaiting-status'), 10)
          if (ctx.pendingNewJobParts[idx]) {
            ctx.pendingNewJobParts[idx].awaitingStatus = normalizeAwaitingPartStatus(sel.value)
            renderNewJobStagedParts()
            persistNewJobDraftToUrlHash()
          }
        })
      })
      stagedEl.querySelectorAll('[data-stage-awaiting-remove]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const idx = parseInt(btn.getAttribute('data-stage-awaiting-remove'), 10)
          if (ctx.pendingNewJobParts[idx]) {
            ctx.pendingNewJobParts[idx].awaitingStatus = ''
            renderNewJobStagedParts()
            persistNewJobDraftToUrlHash()
          }
        })
      })
    }

    const renderNewJobOtherForm = () => {
      const formWrap = wrapper.querySelector('#new-job-other-part-form')
      if (!formWrap) return
      if (!ctx.newJobOtherFormOpen) {
        formWrap.innerHTML = ''
        return
      }
      formWrap.innerHTML = renderOtherPartFormHtml(
        'new-job',
        localFirst.isWorkshopStaffRole(),
        ctx.newJobOtherDraft
      )
      const form = formWrap.querySelector('form')
      bindOtherPartForm(form, 'new-job', ctx.newJobOtherDraft, renderNewJobOtherForm)
      form?.addEventListener('submit', async (event) => {
        event.preventDefault()
        if (!form.checkValidity()) {
          form.reportValidity()
          return
        }
        const { part, awaitParts } = await resolveOtherPartDraft(ctx.newJobOtherDraft, {
          customId: ctx.createCustomPartId()
        })
        if (awaitParts) part.awaitingStatus = 'needs_order'
        ctx.pendingNewJobParts.push(part)
        renderNewJobStagedParts()
        ctx.newJobOtherFormOpen = false
        ctx.newJobOtherDraft = emptyOtherDraft()
        renderNewJobOtherForm()
        persistNewJobDraftToUrlHash()
      })
      form?.querySelector('[data-action="new-job-cancel-other-part"]')?.addEventListener(
        'click',
        () => {
          ctx.newJobOtherFormOpen = false
          ctx.newJobOtherDraft = emptyOtherDraft()
          renderNewJobOtherForm()
        }
      )
    }

    const renderNewJobPartResults = () => {
      const resultsEl = wrapper.querySelector('#new-job-part-results')
      if (!resultsEl) return
      let partsHtml = ''
      const activeCurrency =
        localFirst.state.role === 'customer' ? ctx.bookingShopInfo?.currency || '' : ''
      const allParts = localFirst.getSelectablePartsForRole(
        ctx.bookingShopId || '',
        ctx.bookingShopPublicKey || ''
      )
      if (allParts.length === 0) {
        if (localFirst.state.role === 'customer') {
          partsHtml = ctx.bookingShopId
            ? `<div class="panel-hint" style="margin:0;">No Customer Menu items yet. Choose Other to add a custom item.</div>`
            : `<div class="panel-hint" style="margin:0;">Choose a bike shop above to load its menu, or choose Other to add a custom item.</div>`
        } else {
          partsHtml = `<div class="panel-hint" style="margin:0;">No shop parts yet. Add them in Parts or choose Other.</div>`
        }
      } else {
        const matches = filterPartsList(allParts, ctx.newJobPartSearchQuery)
        if (matches.length === 0) {
          partsHtml = `<div class="panel-hint" style="margin:0;">No parts match "${escapeAttr(ctx.newJobPartSearchQuery)}".</div>`
        } else {
          partsHtml = renderGroupedPartResultsHtml(
            matches,
            (p) =>
              renderPartPickerRowHtml(p, {
                app: ctx.app,
                currency: activeCurrency,
                buttonAttrs: `data-action="stage-new-job-part" data-part-id="${escapeAttr(p.id)}"`
              }),
            { catPath: ctx.newJobPartCatPath }
          )
        }
      }
      resultsEl.innerHTML = `${partsHtml}<div class="part-picker-item-grid part-picker-other-grid">${renderOtherPartPickerOptionHtml()}</div>`
      bindPartPickerNavigation(resultsEl, (nextPath) => {
        ctx.newJobPartCatPath = nextPath
        renderNewJobPartResults()
      })
      if (!resultsEl._newJobOtherHandler) {
        resultsEl._newJobOtherHandler = (event) => {
          const option = event.target?.closest?.('[data-action="open-other-part"]')
          if (!option || !resultsEl.contains(option)) return
          ctx.newJobOtherFormOpen = !ctx.newJobOtherFormOpen
          renderNewJobOtherForm()
          if (ctx.newJobOtherFormOpen) {
            wrapper.querySelector('#new-job-other-name')?.focus()
          }
        }
        resultsEl.addEventListener('click', resultsEl._newJobOtherHandler)
      }

      if (!resultsEl._newJobStagePartHandler) {
        resultsEl._newJobStagePartHandler = (event) => {
          const btn = event.target?.closest?.('[data-action="stage-new-job-part"]')
          if (!btn || !resultsEl.contains(btn)) return
          const partId = btn.getAttribute('data-part-id') || ''
          const catPart = localFirst.getPart(partId)
          if (!catPart) return
          if (ctx.newJobOtherFormOpen && ctx.newJobOtherDraft.copyMode) {
            copyPartIntoDraft(ctx.newJobOtherDraft, catPart)
            renderNewJobOtherForm()
            return
          }
          const existing = ctx.pendingNewJobParts.find((item) => item.partId === catPart.id)
          if (existing) {
            existing.num = (+existing.num || 1) + 1
          } else {
            ctx.pendingNewJobParts.push({
              partId: catPart.id,
              title: catPart.title,
              make: catPart.make || '',
              jobDescription: catPart.jobDescription || catPart.content || '',
              itemPrice: +catPart.itemPrice || 0,
              labourPrice: +catPart.labourPrice || 0,
              num: 1,
              awaitingStatus: '',
              cost: catPart.cost,
              lastOrder: catPart.lastOrder,
              orderedBy: catPart.orderedBy,
              internalNotes: catPart.internalNotes
            })
          }
          renderNewJobStagedParts()
          persistNewJobDraftToUrlHash()
        }
        resultsEl.addEventListener('click', resultsEl._newJobStagePartHandler)
      }
    }

    const createJobPanelEl = wrapper.querySelector('[data-testid="create-job-panel"]')
    if (createJobPanelEl) {
      const draftFieldIds = [
        '#new-customer-name',
        '#new-customer-phone',
        '#new-customer-email',
        '#new-bike-make',
        '#new-bike-model',
        '#new-bike-color',
        '#new-job-due',
        '#new-job-dropoff-time',
        '#new-job-notes'
      ]
      draftFieldIds.forEach((sel) => {
        const el = createJobPanelEl.querySelector(sel)
        if (!el) return
        el.addEventListener('input', schedulePersistNewJobDraftToUrlHash)
        el.addEventListener('change', persistNewJobDraftToUrlHash)
        el.addEventListener('blur', () => {
          if (draftHashPending) persistNewJobDraftToUrlHash()
        })
      })
      createJobPanelEl.querySelectorAll('[data-booking-triage-id]').forEach((chk) => {
        chk.addEventListener('change', persistNewJobDraftToUrlHash)
      })
    }

    const newJobPartSearchInput = wrapper.querySelector('#new-job-part-search')
    if (newJobPartSearchInput) {
      renderNewJobPartResults()
      renderNewJobStagedParts()
      renderNewJobOtherForm()
      newJobPartSearchInput.addEventListener('input', (e) => {
        ctx.newJobPartSearchQuery = e.target.value
        cancelPartSearchDebounce()
        partSearchDebounceTimer = setTimeout(() => {
          partSearchDebounceTimer = null
          if (!ctx.destroyed && ctx.showCreateForm) {
            renderNewJobPartResults()
          }
        }, NEW_JOB_PART_SEARCH_DEBOUNCE_MS)
      })
    }

    const renderNewJobShopContext = () => {
      const contextWrap = wrapper.querySelector('#new-job-shop-context')
      if (!contextWrap) return
      const activeSelectedShopId = ctx.bookingShopId || ''
      const saveBtn = wrapper.querySelector('#btn-save-job')
      if (saveBtn && localFirst.state.role === 'customer') {
        saveBtn.textContent = activeSelectedShopId
          ? t('jobs.create.send_booking_request')
          : t('jobs.create.save_job')
      }

      if (!activeSelectedShopId) {
        ctx.shopMenuLoadFor = ''
        if (ctx.skipBookingShop) {
          contextWrap.innerHTML = `
            <div class="panel-hint" data-testid="new-job-no-shop-bar" style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; margin-bottom:10px;">
              <span>${escapeHtml(t('jobs.create.personal_job_no_shop'))}</span>
              <button type="button" id="btn-choose-booking-shop" class="btn btn-secondary btn-sm" data-testid="btn-choose-booking-shop">
                ${escapeHtml(t('jobs.create.choose_shop'))}
              </button>
            </div>
          `
          contextWrap.querySelector('#btn-choose-booking-shop')?.addEventListener('click', () => {
            ctx.skipBookingShop = false
            renderNewJobShopContext()
          })
          return
        }
        renderNewJobShopSelectorPage(contextWrap)
        return
      }

      const availableShop = ctx.getMergedAvailableShopsForCustomer().find(
        (shop) => shop.shopId === activeSelectedShopId
      )
      const selectedShopInfo =
        ctx.bookingShopInfo && ctx.bookingShopInfo.shopId === activeSelectedShopId
          ? ctx.bookingShopInfo
          : null
      const shopLabel =
        availableShop?.shopName || selectedShopInfo?.shopName || activeSelectedShopId
      const shouldLoadMenu = ctx.shopMenuLoadFor !== activeSelectedShopId
      if (shouldLoadMenu) {
        ctx.shopMenuLoadFor = activeSelectedShopId
        ctx.newJobShopImportStatus = `Loading Customer Menu from ${shopLabel}...`
      }

      const shopInstantEnabled = localFirst.isShopInstantBookingEnabled(
        activeSelectedShopId,
        availableShop || selectedShopInfo
      )
      const shopInstantSince = String(
        availableShop?.instantBookingSince ||
          availableShop?._bundle?.instantBookingSince ||
          selectedShopInfo?.instantBookingSince ||
          ''
      ).trim()
      contextWrap.innerHTML = `
        <div class="panel-hint" data-testid="new-job-shop-context-inner">
          <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap;">
            <span>
              Booking shop: <strong>${escapeHtml(shopLabel)}</strong>
              ${
                shopInstantEnabled
                  ? ` <span class="shared-badge" data-testid="booking-form-instant-badge">&#9889; Instant Booking${shopInstantSince ? ` (since ${escapeHtml(shopInstantSince)})` : ''}</span>`
                  : ''
              }
            </span>
            <button type="button" id="btn-change-booking-shop" class="btn btn-secondary btn-sm" data-testid="btn-change-booking-shop">
              ${escapeHtml(t('jobs.create.change_shop'))}
            </button>
          </div>
          <div id="new-job-shop-import-status" data-testid="new-job-shop-import-status" style="margin-top: 4px;">
            ${escapeHtml(ctx.newJobShopImportStatus || 'Loading verified Customer Menu...')}
          </div>
        </div>
      `
      contextWrap.querySelector('#btn-change-booking-shop')?.addEventListener('click', () => {
        clearBookingShop({ skip: false })
      })

      if (!shouldLoadMenu) return
      localFirst
        .importPublicPartsForShop(activeSelectedShopId, availableShop?._bundle || null)
        .then((res) => {
          if (!wrapper.isConnected || ctx.bookingShopId !== activeSelectedShopId) return
          const latestAvailable = ctx.getMergedAvailableShopsForCustomer().find(
            (shop) => shop.shopId === activeSelectedShopId
          )
          if (res.ownerPublicKey) ctx.bookingShopPublicKey = res.ownerPublicKey
          if (res.shopInfo) {
            const preferredName =
              latestAvailable?.shopName && latestAvailable.shopName !== activeSelectedShopId
                ? latestAvailable.shopName
                : res.shopInfo.shopName && res.shopInfo.shopName !== activeSelectedShopId
                  ? res.shopInfo.shopName
                  : shopLabel
            ctx.bookingShopInfo = {
              ...(latestAvailable ? buildBookingShopMeta(latestAvailable) : {}),
              ...res.shopInfo,
              shopName: preferredName
            }
          } else if (latestAvailable) {
            ctx.bookingShopInfo = buildBookingShopMeta(latestAvailable)
          }
          const resolvedLabel =
            (latestAvailable?.shopName && latestAvailable.shopName !== activeSelectedShopId
              ? latestAvailable.shopName
              : '') ||
            (res.shopInfo?.shopName && res.shopInfo.shopName !== activeSelectedShopId
              ? res.shopInfo.shopName
              : '') ||
            shopLabel
          ctx.applyPendingDeepLinkParts()
          ctx.newJobShopImportStatus =
            res.partCount > 0
              ? `Loaded ${res.partCount} verified Customer Menu item(s) from ${resolvedLabel}.`
              : `${resolvedLabel} does not have a verified Customer Menu.`
          renderNewJobShopContext()
          renderNewJobStagedParts()
          renderNewJobPartResults()
        })
        .catch((err) => {
          if (!wrapper.isConnected || ctx.bookingShopId !== activeSelectedShopId) return
          ctx.newJobShopImportStatus = `Could not load Customer Menu from ${shopLabel}: ${err.message}`
          renderNewJobShopContext()
          renderNewJobPartResults()
        })
    }

    // -----------------------------------------------------------
    // In-between shop selector page (shown when no shop is selected)
    // -----------------------------------------------------------
    function destroyNjShopMap() {
      if (njShopSelectorLeafletMap) {
        try {
          njShopSelectorLeafletMap.remove()
        } catch {
          /* ignore map teardown errors */
        }
        njShopSelectorLeafletMap = null
      }
    }

    function renderNewJobShopSelectorPage(el) {
      // Render synchronously with cached public shops first
      renderNewJobShopSelectorPageWithShops(el, getPublicShopsForNewJob())

      // Subscribe via app.getPublicShops once per form mount
      if (!njShopSelectorPublicShopsUnsub && typeof ctx.app?.getPublicShops === 'function') {
        njShopSelectorPublicShopsUnsub = ctx.app.getPublicShops((shops) => {
          if (!wrapper.isConnected || ctx.bookingShopId || ctx.skipBookingShop) return
          njShopSelectorPublicShopsCache = shops
          ctx.remotePublicShops = Array.isArray(shops) ? shops : []
          renderNewJobShopSelectorPageWithShops(el, shops)
        })
      }

      // Also fetch directly via Firestore get() as a fallback for initial load
      if (!njShopSelectorFallbackFetched) {
        njShopSelectorFallbackFetched = true
        import('../../sync/firebaseClient.js')
          .then(({ getFirestoreDbAsync }) => getFirestoreDbAsync())
          .then((db) => db.collection('shop_public').get())
          .then((snapshot) => {
            if (!wrapper.isConnected || ctx.bookingShopId || ctx.skipBookingShop) return
            const shops = []
            snapshot.forEach((doc) => {
              const d = doc.data() || {}
              if (d.shopId || doc.id) {
                shops.push({ shopId: doc.id, ...d })
              }
            })
            if (shops.length > 0) {
              njShopSelectorPublicShopsCache = shops
              ctx.remotePublicShops = shops
              renderNewJobShopSelectorPageWithShops(el, shops)
            }
          })
          .catch(() => {
            // Firestore not available; rely on getPublicShops callback
          })
      }
    }

    function filterAndSortSelectorShops(publicShops) {
      const custLoc = localFirst.getCustomerLocation()
      let shops = getAllPublicShopsForSelection(publicShops)
      const q = njShopSelectorSearchQuery.toLowerCase().trim()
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
      shops.sort((a, b) => {
        const da = custLoc.geohash && a.geohash
          ? getDistanceBetweenGeohashesKm(custLoc.geohash, a.geohash) || Infinity
          : Infinity
        const db = custLoc.geohash && b.geohash
          ? getDistanceBetweenGeohashesKm(custLoc.geohash, b.geohash) || Infinity
          : Infinity
        return da - db || a.shopName.localeCompare(b.shopName)
      })
      return { shops, custLoc, q }
    }

    function renderShopSelectorListHtml(shops, custLoc, activeSelectedShopId, q) {
      if (shops.length === 0) {
        return `<div class="panel-hint" style="margin:0;">${q ? `No shops match "${escapeAttr(njShopSelectorSearchQuery)}".` : 'No shops available.'}</div>`
      }
      return shops.map((shop) => {
        const distText = custLoc.geohash && shop.geohash
          ? ` · ${getDistanceBetweenGeohashesKm(custLoc.geohash, shop.geohash).toFixed(1)} km`
          : ''
        const partsText = shop.publicPartCount > 0 ? ` · ${shop.publicPartCount} menu items` : ''
        const isVerified = Boolean(shop.verifiedShop) || Number(shop.verifiedCustomerCount || 0) >= 3
        const verifiedText = isVerified ? ' · ✓ Verified' : ''
        const instantText = shop.instantBookingEnabled ? ' · ⚡ Instant Booking' : ''
        const isSelected = shop.shopId === activeSelectedShopId
        return `
                    <div class="part-picker-row part-picker-row-catalogue" style="padding: 10px 12px; cursor: pointer; border: 1px solid var(--border-dark); border-radius: 6px; margin-bottom: 8px; background:${isSelected ? 'rgba(237, 104, 3, 0.08)' : 'transparent'};">
                      <div class="part-picker-item-body">
                        <div class="part-picker-catalogue-head">
                          <div class="part-picker-title"><strong>${escapeHtml(shop.shopName)}</strong>${verifiedText}${instantText}</div>
                          <div style="font-size: 0.8rem; color: var(--text-secondary);">${shop.openingHours || ''}${distText}${partsText}</div>
                        </div>
                      </div>
                      <div class="part-picker-catalogue-footer" style="justify-content: space-between; align-items: center;">
                        <button type="button" class="btn btn-${isSelected ? 'primary' : 'secondary'} btn-sm"
                          data-testid="btn-select-shop-${escapeAttr(shop.shopId)}"
                          data-shop-id="${escapeAttr(shop.shopId)}">
                          ${isSelected ? 'Selected' : 'Select Shop'}
                        </button>
                        ${shop._bundle && shop.bookingEncryptionPublicKey
                          ? `<button type="button" class="btn btn-text btn-sm map-shop-chat-btn" data-testid="btn-new-job-chat-${escapeAttr(shop.shopId)}">💬 Chat</button>`
                          : ''}
                      </div>
                    </div>
                    `
      }).join('')
    }

    function updateShopSelectorListInPlace(el, publicShops = getPublicShopsForNewJob()) {
      const listEl = el.querySelector('#new-job-shop-selector-list')
      if (!listEl) return false
      const activeSelectedShopId = ctx.bookingShopId || ''
      const { shops, custLoc, q } = filterAndSortSelectorShops(publicShops)
      latestSelectorShops = shops
      listEl.innerHTML = renderShopSelectorListHtml(shops, custLoc, activeSelectedShopId, q)
      if (njShopSelectorShowMap) {
        const mapWrap = el.querySelector('#new-job-shop-selector-map-wrap')
        if (mapWrap) {
          destroyNjShopMap()
          renderNewJobShopMap(mapWrap, shops)
        }
      }
      return true
    }

    function renderNewJobShopSelectorPageWithShops(el, publicShops, { forceShell = false } = {}) {
      if (!forceShell && updateShopSelectorListInPlace(el, publicShops)) {
        return
      }
      const activeSelectedShopId = ctx.bookingShopId || ''
      const { shops, custLoc, q } = filterAndSortSelectorShops(publicShops)
      latestSelectorShops = shops

      el.innerHTML = `
        <div class="card edit-card jobs-panel booking-page-card" data-testid="new-job-shop-selector">
          <div class="card-title job-card-header">
            <div>
              <h2>Choose a Bike Shop</h2>
              <p class="panel-hint" style="margin:0;">Select a shop to send your booking request to.</p>
            </div>
            <button type="button" id="btn-new-job-shop-selector-close" class="btn btn-text btn-sm">Close</button>
          </div>
          <div class="card-text">
            <div class="parts-filters" data-testid="shop-selector-filter-bar">
              <input
                type="search"
                id="new-job-shop-selector-search"
                class="jobs-search-input"
                data-testid="shop-selector-search-input"
                placeholder="Search bike shops by name, parts or services..."
                value="${escapeAttr(njShopSelectorSearchQuery)}"
              />
            </div>
            <div class="role-toggle-row" style="gap: 8px; flex-wrap: wrap; margin-bottom: 8px;">
              <button type="button" id="btn-new-job-shop-selector-map"
                class="${njShopSelectorShowMap ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'}"
                data-testid="btn-new-job-shop-selector-map">
                ${njShopSelectorShowMap ? 'Hide Map' : 'Map'}
              </button>
              <button type="button" id="btn-new-job-shop-selector-loc"
                class="btn btn-secondary btn-sm" data-testid="btn-new-job-shop-selector-loc">
                📍 Location
              </button>
            </div>
            <div id="new-job-shop-selector-map-wrap" class="customer-shop-map-wrap"
              style="display:${njShopSelectorShowMap ? '' : 'none'}; max-height: 420px;"></div>
            <div id="new-job-shop-selector-list" style="max-height: 400px; overflow-y: auto; overscroll-behavior: contain;">
              ${renderShopSelectorListHtml(shops, custLoc, activeSelectedShopId, q)}
            </div>
          </div>
        </div>
      `

      el.querySelector('#btn-new-job-shop-selector-close')?.addEventListener('click', () => {
        clearBookingShop({ skip: true })
      })

      el.querySelector('#btn-new-job-shop-selector-map')?.addEventListener('click', () => {
        njShopSelectorShowMap = !njShopSelectorShowMap
        destroyNjShopMap()
        renderNewJobShopSelectorPageWithShops(el, getPublicShopsForNewJob(), { forceShell: true })
      })

      el.querySelector('#btn-new-job-shop-selector-loc')?.addEventListener('click', () => {
        const existingLoc = el.querySelector('#new-job-loc-panel')
        if (existingLoc) {
          existingLoc.remove()
          return
        }
        const locPanel = document.createElement('div')
        locPanel.id = 'new-job-loc-panel'
        renderCustomerLocationPanelInline(locPanel)
        el.appendChild(locPanel)
      })

      const listEl = el.querySelector('#new-job-shop-selector-list')
      if (listEl) {
        listEl.addEventListener('click', (e) => {
          const selectBtn = e.target?.closest?.('[data-testid^="btn-select-shop-"]')
          if (selectBtn && listEl.contains(selectBtn)) {
            const shopId = selectBtn.getAttribute('data-shop-id')
            const shop = latestSelectorShops.find((s) => s.shopId === shopId)
            if (shop) {
              selectBookingShop(shop)
            }
            return
          }
          const chatBtn = e.target?.closest?.('[data-testid^="btn-new-job-chat-"]')
          if (chatBtn && listEl.contains(chatBtn)) {
            const shopId = chatBtn.getAttribute('data-testid').replace('btn-new-job-chat-', '')
            const shop = latestSelectorShops.find((s) => s.shopId === shopId)
            if (shop) {
              chatBtn.disabled = true
              startDirectChatWithShopInline(shop).finally(() => { chatBtn.disabled = false })
            }
          }
        })
      }

      const searchInput = el.querySelector('#new-job-shop-selector-search')
      if (searchInput) {
        searchInput.addEventListener('input', (e) => {
          njShopSelectorSearchQuery = e.target.value
          cancelShopSearchDebounce()
          shopSearchDebounceTimer = setTimeout(() => {
            shopSearchDebounceTimer = null
            if (ctx.destroyed) return
            updateShopSelectorListInPlace(el)
          }, NEW_JOB_SHOP_SEARCH_DEBOUNCE_MS)
        })
      }

      if (njShopSelectorShowMap) {
        const mapWrap = el.querySelector('#new-job-shop-selector-map-wrap')
        if (mapWrap) {
          renderNewJobShopMap(mapWrap, shops)
        }
      }
    }

    function getAllPublicShopsForSelection(publicShops) {
      const base = localFirst.getAvailableShops(getAllExtraPagesForNewJob())
      const byId = new Map(base.map((s) => [s.shopId, { ...s }]))
      const extra = Array.isArray(publicShops) ? publicShops : []
      extra.forEach((b) => {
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
          bookingEncryptionPublicKey: String(b.bookingEncryptionPublicKey || existing?.bookingEncryptionPublicKey || '').trim(),
          instantBookingEnabled: b.instantBookingEnabled !== undefined ? Boolean(b.instantBookingEnabled) : Boolean(existing?.instantBookingEnabled),
          instantBookingSince: String(b.instantBookingSince || existing?.instantBookingSince || '').trim(),
          verifiedShop: Boolean(b.verifiedShop) || Number(b.verifiedCustomerCount || 0) >= 3,
          verifiedCustomerCount: Number(b.verifiedCustomerCount || 0) || 0,
          publicPartCount: Array.isArray(b.publicParts) ? b.publicParts.filter((p) => p && p.customerSelectable !== false).length : 0,
          _bundle: b
        })
      })
      return Array.from(byId.values()).filter(
        (s) => localFirst.hasCustomerMenu(s) && (s._bundle ? localFirst.isShopEligibleForPublicMap(s) : true)
      )
    }

    function renderNewJobShopMap(mapWrap, shops) {
      mapWrap.style.display = ''
      mapWrap.innerHTML = ''
      const canvas = document.createElement('div')
      canvas.id = 'new-job-shop-map'
      canvas.setAttribute('data-testid', 'new-job-shop-map')
      canvas.className = 'customer-shop-map-canvas'
      mapWrap.appendChild(canvas)

      const custLoc = localFirst.getCustomerLocation()
      if (custLoc.geohash) canvas.setAttribute('data-center-geohash', custLoc.geohash)

      const pinsList = document.createElement('div')
      pinsList.className = 'map-shop-pins-list'
      shops.forEach((shop) => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.className = 'btn btn-secondary btn-sm'
        btn.setAttribute('data-testid', `nj-map-shop-pin-${shop.shopId}`)
        const distText = custLoc.geohash && shop.geohash
          ? ` · ${getDistanceBetweenGeohashesKm(custLoc.geohash, shop.geohash).toFixed(1)} km`
          : ''
        btn.textContent = `📍 ${shop.shopName}${distText}`
        btn.addEventListener('click', () => {
          selectBookingShop(shop)
        })
        pinsList.appendChild(btn)
      })
      mapWrap.appendChild(pinsList)

      if (typeof window !== 'undefined' && !window.__VITEST__) {
        Promise.all([import('leaflet'), import('leaflet/dist/leaflet.css')])
          .then(([leafletMod]) => {
            const L = leafletMod.default || leafletMod
            if (!L || !canvas.isConnected) return
            const centerBounds = custLoc.geohash
              ? decodeGeohashBounds(custLoc.geohash)
              : shops.length > 0 && shops[0].geohash
                ? decodeGeohashBounds(shops[0].geohash)
                : getDefaultMapCenter(getLocale())
            njShopSelectorLeafletMap = L.map(canvas).setView([centerBounds.lat, centerBounds.lng], 12)
            L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
              attribution: '&copy; OpenStreetMap contributors'
            }).addTo(njShopSelectorLeafletMap)
            shops.forEach((shop) => {
              if (!shop.geohash) return
              const b = decodeGeohashBounds(shop.geohash)
              L.circleMarker([b.lat, b.lng], {
                radius: 8, color: '#2563eb', fillColor: '#3b82f6', fillOpacity: 0.85
              }).addTo(njShopSelectorLeafletMap).bindTooltip(shop.shopName)
                .on('click', () => {
                  selectBookingShop(shop)
                })
            })
          })
          .catch(() => {})
      }
    }

    function renderCustomerLocationPanelInline(el) {
      const loc = localFirst.getCustomerLocation()
      el.innerHTML = `
        <div class="job-card-header" style="margin-bottom: 8px;">
          <strong>&#128205; Your Location</strong>
          <button type="button" id="btn-close-nj-loc-panel" class="btn btn-text btn-sm">Close</button>
        </div>
        <div class="form-row-3" style="margin-bottom: 8px;">
          <label class="form-field">
            <span>Your Postcode or Area</span>
            <input type="text" id="nj-input-customer-geohash"
              placeholder="e.g. NW1 8AF or Camden" value="${loc.geohash || ''}" />
          </label>
          <label class="form-field">
            <span>Local Radius</span>
            <select id="nj-select-customer-radius" class="form-select">
              ${[5, 15, 30, 50].map((km) => `<option value="${km}" ${loc.radiusKm === km ? 'selected' : ''}>${km} km</option>`).join('')}
            </select>
          </label>
        </div>
        <div style="display:flex; gap: 8px; flex-wrap: wrap; margin-top: 6px;">
          <button type="button" id="nj-btn-save-customer-loc" class="btn btn-secondary btn-sm">Save Location</button>
          <button type="button" id="nj-btn-download-local-shops" class="btn btn-primary btn-sm">Download Local Shops</button>
        </div>
      `
      el.querySelector('#btn-close-nj-loc-panel')?.addEventListener('click', () => el.remove())
      el.querySelector('#nj-btn-save-customer-loc')?.addEventListener('click', () => {
        const rawLoc = el.querySelector('#nj-input-customer-geohash')?.value.trim() || ''
        const radiusKm = Number(el.querySelector('#nj-select-customer-radius')?.value || 15)
        if (rawLoc) {
          if (isRawGeohashInput(rawLoc)) {
            localFirst.setCustomerLocation({ geohash: rawLoc, radiusKm })
            renderNewJobShopSelectorPage(el.parentElement)
          } else {
            resolveLocationInput(rawLoc)
              .then((res) => {
                const hash = res?.geohash || resolveLocationSync(rawLoc)
                if (!hash) {
                  renderNewJobShopSelectorPage(el.parentElement)
                  return
                }
                localFirst.setCustomerLocation({ geohash: hash, radiusKm })
                renderNewJobShopSelectorPage(el.parentElement)
              })
              .catch(() => {
                renderNewJobShopSelectorPage(el.parentElement)
              })
          }
        } else {
          localFirst.setCustomerLocation({ geohash: '', radiusKm })
          renderNewJobShopSelectorPage(el.parentElement)
        }
      })
      el.querySelector('#nj-btn-download-local-shops')?.addEventListener('click', () => {
        const rawLoc = el.querySelector('#nj-input-customer-geohash')?.value.trim() || ''
        const radiusKm = Number(el.querySelector('#nj-select-customer-radius')?.value || 15)
        localFirst.downloadLocalShopsPublicContent(getPublicShopsForNewJob(), { geohash: rawLoc || undefined, radiusKm })
          .then(() => renderNewJobShopSelectorPage(el.parentElement))
      })
    }

    function startDirectChatWithShopInline(shop) {
      if (shop._bundle && shop._bundle.signature) {
        return localFirst.applyPublicShopBundleForCustomer(shop._bundle).then(() =>
          localFirst.startDirectChatWithShop(shop)
        ).then((res) => {
          if (res && res.conversation) {
            navigateApp(ctx.app, `/chat/${encodeURIComponent(res.conversation.id)}`)
          }
        })
      }
      return localFirst.startDirectChatWithShop(shop).then((res) => {
        if (res && res.conversation) {
          navigateApp(ctx.app, `/chat/${encodeURIComponent(res.conversation.id)}`)
        }
      })
    }

    if (ctx.showCreateForm && localFirst.state.role === 'customer') {
      ctx.syncCreateFormShopContext = () => {
        renderNewJobShopContext()
        renderNewJobStagedParts()
        renderNewJobPartResults()
      }
    } else {
      ctx.syncCreateFormShopContext = null
    }

    // Always render the shop context (shows inline shop selector when no shop selected)
    renderNewJobShopContext()

    const toggleImportBtn = wrapper.querySelector('#btn-toggle-import')
    if (toggleImportBtn) {
      toggleImportBtn.addEventListener('click', () => {
        ctx.showImportForm = !ctx.showImportForm
        if (ctx.showCreateForm) {
          cancelCustomerSearchDebounce()
          cancelScheduledDraftHash()
          ctx.resetNewJobFormState({ clearHash: true })
        }
        ctx.showCreateForm = false
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.showCustomersPanel = false
        ctx.showShopPages = false
        ctx.showAddBikeForm = false
        ctx.showPartsCatalogue = false
        ctx.syncRouteUrl('/jobs')
        ctx.render()
      })
    }

    const cancelCreateBtn = wrapper.querySelector('#btn-cancel-create')
    if (cancelCreateBtn) {
      cancelCreateBtn.addEventListener('click', () => {
        cancelCustomerSearchDebounce()
        cancelScheduledDraftHash()
        ctx.showCreateForm = false
        ctx.resetNewJobFormState({ clearHash: true })
        ctx.syncRouteUrl('/jobs')
        ctx.render()
      })
    }

    const cancelImportBtn = wrapper.querySelector('#btn-cancel-import')
    if (cancelImportBtn) {
      cancelImportBtn.addEventListener('click', () => {
        ctx.showImportForm = false
        ctx.render()
      })
    }

    const confirmImportBtn = wrapper.querySelector('#btn-confirm-import')
    if (confirmImportBtn) {
      confirmImportBtn.addEventListener('click', () => {
        const linkVal = wrapper.querySelector('#import-share-link')?.value || ''
        const pwdVal = wrapper.querySelector('#import-share-pwd')?.value || ''
        ctx.importSharedLinkOrCode(linkVal, pwdVal)
      })
    }

    const submitNewJob = ({ targetStatus = '', openJobDetail = false, enableSharing = false } = {}) => {
      const chosenBikeId =
        wrapper.querySelector('#new-job-bike-select')?.value || ctx.preselectedBikeId || ''
      const make = wrapper.querySelector('#new-bike-make')?.value.trim() || ''
      const model = wrapper.querySelector('#new-bike-model')?.value.trim() || ''
      const isCustomerRole = localFirst.state.role === 'customer'
      const custName = (
        wrapper.querySelector('#new-customer-name')?.value ||
        (isCustomerRole ? localFirst.state?.profile?.displayName || '' : '')
      ).trim() || ''
      if (isCustomerRole) {
        const selectedShopId = ctx.bookingShopId || ''
        const ownShopId = String(localFirst.state.profile?.shopId || '').trim()
        const selectedShopPk = ctx.bookingShopPublicKey || ''
        const isOwnShop = Boolean(
          (ownShopId && selectedShopId && selectedShopId === ownShopId) ||
            (selectedShopPk && localFirst.CLIENT_ID && selectedShopPk === localFirst.CLIENT_ID)
        )
        if (selectedShopId && !isOwnShop) {
          const nameInputEl = wrapper.querySelector('#new-customer-name')
          const effectiveRiderName = String(
            nameInputEl ? nameInputEl.value : custName
          ).trim()
          if (!effectiveRiderName || isBlankOrGenericDisplayName(effectiveRiderName)) {
            ctx.setBanner('Please enter your name before sending your booking request.', 'error')
            nameInputEl?.focus()
            return
          }
          if (isBlankOrGenericDisplayName(localFirst.state?.profile?.displayName)) {
            localFirst.setRole('customer', { displayName: effectiveRiderName })
          }
        }
      }
      const custPhone = (
        wrapper.querySelector('#new-customer-phone')?.value ||
        (isCustomerRole ? localFirst.state?.profile?.phone || '' : '')
      ).trim() || ''
      const custEmail = (
        wrapper.querySelector('#new-customer-email')?.value ||
        (isCustomerRole ? localFirst.state?.profile?.email || '' : '')
      ).trim() || ''
      const color = wrapper.querySelector('#new-bike-color')?.value || '#33B679'
      const due = wrapper.querySelector('#new-job-due')?.value || localFirst.getTodayKey()
      const initialStatus = targetStatus || 'Booked'
      const maxPrice = parseFloat(ctx.newJobMaxPriceValue)
      const rawNotes = wrapper.querySelector('#new-job-notes')?.value.trim() || ''
      const checkedTriage = Array.from(
        wrapper.querySelectorAll('[data-booking-triage-label]:checked')
      )
        .map((chk) => chk.getAttribute('data-booking-triage-label') || '')
        .filter(Boolean)
      const notes =
        checkedTriage.length > 0
          ? [rawNotes, `[Triage: ${checkedTriage.join(', ')}]`].filter(Boolean).join(' ')
          : rawNotes

      let customerIdToUse = ctx.preselectedCustomerId || ''
      if (custName || custPhone || custEmail) {
        const matchedExisting = customerIdToUse
          ? localFirst.getCustomer(customerIdToUse)
          : localFirst.findMatchingCustomer({
              name: custName,
              phone: custPhone,
              email: custEmail
            })
        const nextCustomerId =
          matchedExisting?.id ||
          customerIdToUse ||
          'cust_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
        localFirst.saveCustomer(
          {
            id: nextCustomerId,
            name: custName || matchedExisting?.name || '',
            phone: custPhone || matchedExisting?.phone || '',
            email: custEmail || matchedExisting?.email || ''
          },
          { skipSave: true, propagateToBikes: Boolean(matchedExisting) }
        )
        customerIdToUse = nextCustomerId
      }

      let bikeIdToUse = chosenBikeId
      if (bikeIdToUse) {
        localFirst.saveBike({
          id: bikeIdToUse,
          make,
          model,
          color,
          ...(customerIdToUse ? { customerId: customerIdToUse } : {}),
          phone: custPhone,
          customer: { name: custName, phone: custPhone, email: custEmail }
        })
      } else if (make || model) {
        const newBikeId =
          'bike_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
        localFirst.saveBike({
          id: newBikeId,
          make,
          model,
          color,
          ...(customerIdToUse ? { customerId: customerIdToUse } : {}),
          phone: custPhone,
          customer: { name: custName, phone: custPhone, email: custEmail }
        })
        bikeIdToUse = newBikeId
      }

      const jobName =
        `${make} ${model}`.trim() || (custName ? `${custName}'s Bike` : 'Bike Repair Job')
      const todayKey = localFirst.getTodayKey()
      const services = []

      if (ctx.pendingNewJobParts.length > 0) {
        const baseTs = Date.now()
        ctx.pendingNewJobParts.forEach((item, idx) => {
          const itemPrice = +item.itemPrice || 0
          const labourPriceVal = +item.labourPrice || 0
          services.push({
            id: `prt_${baseTs}_${idx}`,
            type: 'part',
            partId: item.partId,
            title: item.title,
            ...(item.cost !== undefined ? { cost: Math.max(0, Number(item.cost) || 0) } : {}),
            ...(item.lastOrder ? { lastOrder: item.lastOrder } : {}),
            ...(item.orderedBy ? { orderedBy: item.orderedBy } : {}),
            ...(item.internalNotes ? { internalNotes: item.internalNotes } : {}),
            ...(item.jobDescription ? { description: item.jobDescription } : {}),
            itemPrice,
            labourPrice: labourPriceVal,
            price: itemPrice + labourPriceVal,
            num: Math.max(1, parseInt(item.num || '1', 10) || 1)
          })
        })
      }

      // Mirror the job page: parts marked waiting (per-row toggle or the Other form's
      // awaiting-parts flag) land in job.awaitingParts and put the job in AwaitingParts.
      const awaitingParts = localFirst.isWorkshopStaffRole()
        ? ctx.pendingNewJobParts
            .filter((item) => validAwaitingStatus(item.awaitingStatus))
            .map((item) => ({
              partId: item.partId || '',
              title: String(item.title || '').trim(),
              num: Math.max(1, parseInt(item.num || 1, 10) || 1),
              status: validAwaitingStatus(item.awaitingStatus)
            }))
            .filter((entry) => entry.title)
        : []
      const hasAwaitingParts = awaitingParts.length > 0
      const allAwaitingOrdered = hasAwaitingParts && awaitingParts.every((p) => p.status !== 'needs_order')
      const effectiveStatus = allAwaitingOrdered
        ? 'AwaitingParts'
        : hasAwaitingParts
          ? 'ToDo'
          : initialStatus
      const partEvents = hasAwaitingParts
        ? createPartEventsFromAwaiting(
            awaitingParts,
            localFirst.state?.profile?.displayName || ''
          )
        : []

      const chosenShopIdForJob =
        localFirst.state.role === 'customer'
          ? ctx.bookingShopId || ''
          : localFirst.getActiveShopId()
      const chosenShopMeta = chosenShopIdForJob
        ? ctx.getMergedAvailableShopsForCustomer().find((s) => s.shopId === chosenShopIdForJob) ||
          (ctx.bookingShopInfo?.shopId === chosenShopIdForJob ? ctx.bookingShopInfo : null)
        : null
      const isStaffBooking = localFirst.state.role !== 'customer'
      const ownShopId = String(localFirst.state.profile?.shopId || '').trim()
      const targetShopPk =
        chosenShopMeta?.publicKey ||
        (localFirst.state.role === 'customer' ? ctx.bookingShopPublicKey || '' : '')
      const isBookingIntoOwnShop =
        isStaffBooking ||
        Boolean(
          (ownShopId && chosenShopIdForJob && chosenShopIdForJob === ownShopId) ||
            (targetShopPk && localFirst.CLIENT_ID && targetShopPk === localFirst.CLIENT_ID)
        )
      const customerDropOffTime =
        wrapper.querySelector('#new-job-dropoff-time')?.value.trim() || ''
      const resolvedShopName = isStaffBooking
        ? localFirst.state.profile?.shopName || chosenShopMeta?.shopName || ''
        : chosenShopMeta?.shopName ||
          (isBookingIntoOwnShop ? localFirst.state.profile?.shopName || '' : '')
      const isShopInstantBooking =
        !isBookingIntoOwnShop &&
        Boolean(chosenShopIdForJob) &&
        localFirst.isShopInstantBookingEnabled(
          chosenShopIdForJob,
          chosenShopMeta || ctx.bookingShopInfo
        )
      const shopInstantSince = isShopInstantBooking
        ? String(
            chosenShopMeta?.instantBookingSince ||
              chosenShopMeta?._bundle?.instantBookingSince ||
              ctx.bookingShopInfo?.instantBookingSince ||
              ''
          ).trim()
        : ''
      const bookingBlock = isBookingIntoOwnShop
        ? customerDropOffTime || !isStaffBooking
          ? {
              status: 'accepted',
              customerDropOffTime,
              shopConfirmedTime: customerDropOffTime,
              rejectionReason: '',
              shopName: resolvedShopName,
              decidedAt: Date.now(),
              decidedBy:
                localFirst.state.profile?.displayName || resolvedShopName || 'Bike Shop',
              decidedByPublicKey: localFirst.CLIENT_ID || '',
              selfBooked: true
            }
          : null
        : isShopInstantBooking
          ? {
              status: 'accepted',
              instantBooked: true,
              instantBookingPendingVerify: true,
              ...(shopInstantSince ? { instantBookingSince: shopInstantSince } : {}),
              customerDropOffTime,
              shopConfirmedTime: customerDropOffTime,
              rejectionReason: '',
              shopName: resolvedShopName || chosenShopMeta?.shopName || '',
              decidedAt: Date.now(),
              decidedBy: `${resolvedShopName || chosenShopMeta?.shopName || 'Bike Shop'} (Instant Booking)`,
              decidedByPublicKey: targetShopPk || ''
            }
          : {
              status: 'pending',
              customerDropOffTime,
              shopConfirmedTime: '',
              rejectionReason: '',
              shopName: chosenShopMeta?.shopName || ''
            }

      const newJob = {
        id: 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7),
        name: jobName,
        description: notes,
        ...(checkedTriage.length > 0 ? { bookingTriage: checkedTriage } : {}),
        category: 'Repair',
        colorTheme: color,
        createdByRole: localFirst.state.role || 'customer',
        jobContext: localFirst.state.role === 'customer' ? 'personal' : isBookingIntoOwnShop ? 'workshop' : 'personal',
        ...(chosenShopIdForJob ? { shopId: chosenShopIdForJob } : {}),
        ...(resolvedShopName ? { shopName: resolvedShopName } : {}),
        ...(targetShopPk ? { shopPublicKey: targetShopPk, ownerPublicKey: targetShopPk } : {}),
        ...(ctx.bookingShopInfo?.currency ? { currency: ctx.bookingShopInfo.currency } : {}),
        ...(bookingBlock ? { booking: bookingBlock } : {}),
        bike: bikeIdToUse,
        theBike: { id: bikeIdToUse, make, model, color },
        ...(customerIdToUse ? { customerId: customerIdToUse } : {}),
        customer: { name: custName, phone: custPhone, email: custEmail },
        phone: custPhone,
        email: custEmail,
        services,
        ...(awaitingParts.length > 0 ? { awaitingParts } : {}),
        ...(partEvents.length > 0 ? { partEvents } : {}),
        ...(Number.isFinite(maxPrice) && maxPrice > 0 ? { maxPrice } : {}),
        due,
        status: effectiveStatus,
        createdAt: todayKey,
        updatedAt: Date.now(),
        logs: {
          [todayKey]: {
            count: 1,
            note: notes ? `[${effectiveStatus}] ${notes}` : `Status → ${effectiveStatus}`,
            status: effectiveStatus
          }
        }
      }

      if (enableSharing) {
        // Booked-in jobs are shared so the Tracking QR is ready on the job page.
        const shareDocId = localFirst.generateShareDocId()
        newJob.sharing = {
          enabled: true,
          docId: shareDocId,
          collection: shareDocId,
          password: localFirst.generateRandomPassword(16),
          editorSecret: localFirst.generateRandomPassword(16),
          readOnly: false,
          enableChat: true
        }
      }

      localFirst.saveJob(newJob)
      if (customerDropOffTime) {
        const senderName = custName || localFirst.state?.profile?.displayName || 'Customer'
        localFirst.postConversationMessage(
          newJob,
          `Arrival time: ${customerDropOffTime}`,
          {
            senderPublicKey: localFirst.CLIENT_ID || '',
            senderName
          }
        )
      }
      cancelCustomerSearchDebounce()
      cancelScheduledDraftHash()
      ctx.showCreateForm = false
      ctx.resetNewJobFormState({ clearHash: true })

      const notifPerm =
        isCustomerRole && !openJobDetail
          ? localFirst.getBrowserNotificationPermission()
          : 'unsupported'
      const shouldRedirectToNotifications = Boolean(
        isCustomerRole && !openJobDetail && notifPerm === 'granted'
      )

      if (!shouldRedirectToNotifications && !openJobDetail) {
        ctx.syncRouteUrl('/jobs')
        if (isCustomerRole && !openJobDetail && (notifPerm === 'default' || notifPerm === 'denied')) {
          ctx.pendingNotificationPromptJob = {
            id: newJob.id,
            name: jobName,
            denied: notifPerm === 'denied'
          }
        }
      }

      if (openJobDetail) {
        if (enableSharing) {
          localFirst
            .enableJobSharing(newJob.id, { allowOfflineFallback: true })
            .catch((err) => {
              logger.warn('Offline or Firestore share upload warning:', err)
            })
        }
        const jobPath = `/jobs/${encodeURIComponent(newJob.id)}`
        const usedRouter = navigateApp(ctx.app, jobPath, { allowLocationFallback: false })
        if (!usedRouter) {
          ctx.syncRouteUrl(jobPath)
          ctx.render()
        }
        return
      } else if (
        isCustomerRole &&
        !isBookingIntoOwnShop &&
        chosenShopIdForJob
      ) {
        const shopDisplay = resolvedShopName || chosenShopIdForJob
        const bookingEncKey =
          chosenShopMeta?.bookingEncryptionPublicKey ||
          (ctx.bookingShopInfo?.shopId === chosenShopIdForJob
            ? ctx.bookingShopInfo.bookingEncryptionPublicKey || ''
            : '')
        if (!shouldRedirectToNotifications) {
          ctx.setBanner(`Sending booking request to ${shopDisplay}...`, 'info')
        }
        localFirst
          .submitBookingRequestToShop(newJob.id, {
            shopId: chosenShopIdForJob,
            bookingEncryptionPublicKey: bookingEncKey
          })
          .then((res) => {
            if (!wrapper.isConnected) return
            if (res && res.sent) {
              ctx.setBanner(
                isShopInstantBooking
                  ? `Booking confirmed with ${shopDisplay} via Instant Booking!${customerDropOffTime ? ` Confirmed drop-off time: ${customerDropOffTime}.` : ''}`
                  : `Booking request sent to ${shopDisplay}! Waiting in their Pending Approval queue — you'll see a live update here once they accept or reply.`,
                'success'
              )
            } else if (res && res.queuedOffline) {
              ctx.setBanner(
                `Saved "${jobName}" locally — it will auto-send to ${shopDisplay} as soon as you're back online.`,
                'info'
              )
            } else {
              ctx.setBanner(
                `Saved job "${jobName}" locally! Use Share to send the booking link to ${shopDisplay}.`,
                'info'
              )
            }
          })
          .catch(() => {
            if (wrapper.isConnected) {
              ctx.setBanner(`Saved job "${jobName}" locally!`, 'info')
            }
          })
      } else if (!shouldRedirectToNotifications) {
        ctx.setBanner(`Saved job "${jobName}" locally!`, 'success')
      }

      if (shouldRedirectToNotifications) {
        ctx.navigateToNotificationsPage(newJob)
      }
    }

    const saveToTodoBtn = wrapper.querySelector('#btn-save-to-todo-job')
    if (saveToTodoBtn) {
      saveToTodoBtn.addEventListener(
        'click',
        () => submitNewJob({ targetStatus: 'ToDo', openJobDetail: true })
      )
    }

    const saveToBookedBtn = wrapper.querySelector('#btn-save-to-booked-job')
    if (saveToBookedBtn) {
      saveToBookedBtn.addEventListener(
        'click',
        () => submitNewJob({ targetStatus: 'Booked', openJobDetail: true, enableSharing: true })
      )
    }

    const saveJobBtn = wrapper.querySelector('#btn-save-job')
    if (saveJobBtn) {
      saveJobBtn.addEventListener('click', () => submitNewJob())
    }

}
