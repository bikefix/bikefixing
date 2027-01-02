import localFirst, { STATUSES, getStatus, statusHashToMs } from '../localFirst.js'
import { emptyOtherDraft } from '../otherPart.js'
import { filterPartsList } from '../partPicker.js'
import { bindProfileConflictEvents } from '../conflictPrompt.js'
import { logger } from '../core/logger.js'
import {
  escapeHtml,
  formatUserError,
  roleLabelFor,
  slugToShopId,
  verifySignOffBadges,
  parseNewJobDraftFromHash
} from './viewUtils.js'
import { renderJobsDashboardHtml, renderJobsListInnerHtml } from './jobs/dashboardHtml.js'
import { isDeskTokenClaimed } from './jobs/deskCheckInToken.js'
import { bindJobsDashboardEvents } from './jobs/dashboardEvents.js'
import { createJobsViewHelpers } from './jobs/jobsViewHelpers.js'
import { bindJobsListEvents, bindJobsListCardEvents } from './jobs/jobsListEvents.js'
import { bindJobsViewSubscriptions } from './jobs/jobsSubscriptions.js'
import { buildCustomerIndex, filterCustomersList } from './jobs/customerIndex.js'
import { renderReadyMessageModalHtml } from './job/readyMessageModalHtml.js'
import { ensureJobsSection, getLoadedJobsSection } from './jobs/jobsSectionLoaders.js'

let cachedRichSearchCards = null
let richSearchCardsPromise = null
function ensureRichSearchCards(onLoaded) {
  if (cachedRichSearchCards) return cachedRichSearchCards
  if (!richSearchCardsPromise) {
    richSearchCardsPromise = import('./jobs/searchResultCards.js')
      .then((mod) => {
        cachedRichSearchCards = mod
        return mod
      })
      .catch((err) => {
        logger.warn('Failed to lazy-load searchResultCards:', err)
        richSearchCardsPromise = null
        return null
      })
  }
  richSearchCardsPromise.then((mod) => {
    if (mod && typeof onLoaded === 'function') onLoaded(mod)
  })
  return null
}


export function renderJobsView(container, app, params = {}, routeMeta = {}) {
  const wrapper = document.createElement('div')
  wrapper.className = 'jobs-view'
  container.appendChild(wrapper)

  localFirst.loadState()
  if (localFirst.isWorkshopStaffRole()) {
    localFirst.autoFileOldCollectedJobs()
  }

  let lastRenderedHtml = null

  const initialRouteSection = routeMeta?.section || app?.route?.meta?.section || 'jobs'
  const initialQuery =
    app?.route?.query ||
    (typeof window !== 'undefined' && window.location
      ? Object.fromEntries(new URLSearchParams(window.location.search))
      : {})
  const routeShopSlug = params?.shopSlug || app?.route?.params?.shopSlug || ''
  const routeShopId = routeShopSlug ? slugToShopId(routeShopSlug) : ''

  const allowDraftHash = initialRouteSection === 'new-job' || initialRouteSection === 'jobs'
  const initialUrlDraft = allowDraftHash ? parseNewJobDraftFromHash() : null

  const initialStatuses = STATUSES.filter((st) => st !== 'filed')
  const rawRequestedStatus = initialQuery.status
  const requestedStatus =
    rawRequestedStatus && rawRequestedStatus !== 'PendingApproval'
      ? localFirst.normalizeJobStatus?.(rawRequestedStatus) || rawRequestedStatus
      : rawRequestedStatus
  const isValidRequestedStatus =
    requestedStatus === 'PendingApproval' || initialStatuses.includes(requestedStatus)
  if (isValidRequestedStatus) {
    localFirst.setLastShopStatusTab?.(requestedStatus)
  }
  let statusFilter = isValidRequestedStatus
    ? requestedStatus
    : localFirst.getLastShopStatusTab?.() || 'Booked'
  let bikeFilterId = ''
  let searchQuery = ''
  let includeFiledInSearch = false
  let showCreateForm = initialRouteSection === 'new-job' || Boolean(initialUrlDraft)
  let preselectedCustomerId =
    initialUrlDraft?.customerId !== undefined
      ? initialUrlDraft.customerId.trim()
      : initialRouteSection === 'new-job'
        ? (initialQuery.customer || '').trim()
        : ''
  let preselectedBikeId =
    initialUrlDraft?.bikeId !== undefined
      ? initialUrlDraft.bikeId.trim()
      : initialRouteSection === 'new-job'
        ? (initialQuery.bike || '').trim()
        : ''
  if (
    preselectedCustomerId &&
    !preselectedBikeId &&
    initialUrlDraft?.bikeId === undefined &&
    !initialUrlDraft?.make &&
    !initialUrlDraft?.model
  ) {
    const custBikes = localFirst.getBikesForCustomer(preselectedCustomerId)
    if (custBikes.length === 1) preselectedBikeId = custBikes[0].id
  }
  let explicitNewBikeForCustomer = false
  let newJobCustomerSearchQuery = ''
  let showCustomersPanel = false
  let customerSearchQuery = ''
  let customerDrillPath = []
  let cachedCustomers = []
  let cachedCustomerIndex = null
  let showAddCustomerForm = false
  let editingCustomerId = null
  let expandedCustomerId = null
  let shareModalPrintMode = null
  let prefillMake =
    initialUrlDraft?.make !== undefined
      ? initialUrlDraft.make
      : initialRouteSection === 'new-job'
        ? (initialQuery.make || '').trim()
        : ''
  let prefillModel =
    initialUrlDraft?.model !== undefined
      ? initialUrlDraft.model
      : initialRouteSection === 'new-job'
        ? (initialQuery.model || '').trim()
        : ''
  let prefillCustomerName =
    initialUrlDraft?.name !== undefined ? initialUrlDraft.name : ''
  let prefillCustomerPhone =
    initialUrlDraft?.phone !== undefined ? initialUrlDraft.phone : ''
  let prefillCustomerEmail =
    initialUrlDraft?.email !== undefined ? initialUrlDraft.email : ''
  let prefillBikeColor =
    initialUrlDraft?.color !== undefined ? initialUrlDraft.color : ''
  let prefillDue = initialUrlDraft?.due !== undefined ? initialUrlDraft.due : ''
  let prefillStatus = initialUrlDraft?.status !== undefined ? initialUrlDraft.status : ''
  let prefillDropOff =
    initialUrlDraft?.dropoff !== undefined
      ? initialUrlDraft.dropoff
      : initialRouteSection === 'new-job'
        ? (initialQuery.dropoff || '').trim()
        : ''
  let prefillNotes =
    initialUrlDraft?.notes !== undefined
      ? initialUrlDraft.notes
      : initialRouteSection === 'new-job'
        ? (initialQuery.notes || '').trim()
        : ''
  let prefillTriage = Array.isArray(initialUrlDraft?.triage) ? [...initialUrlDraft.triage] : []
  let pendingDeepLinkShopId =
    initialRouteSection === 'new-job'
      ? routeShopId || (initialQuery.shop || '').trim() || (initialUrlDraft?.shop || '').trim()
      : ''
  let bookingShopId = ''
  let bookingShopPublicKey =
    initialRouteSection === 'new-job' ? (initialQuery.pk || '').trim() : ''
  let bookingShopInfo = null
  let skipBookingShop = false
  let newJobFormCleanup = null
  let pendingDeepLinkParts =
    Array.isArray(initialUrlDraft?.parts) && initialUrlDraft.parts.length > 0
      ? initialUrlDraft.parts.map((p) =>
          p?.type === 'other'
            ? {
                type: 'other',
                title: p.title || '',
                itemPrice: Number(p.itemPrice) || 0,
                labourPrice: Number(p.labourPrice) || 0,
                num: Math.max(1, parseInt(p.num || 1, 10) || 1),
                awaitingStatus: p.awaitingStatus || ''
              }
            : {
                partId: p.partId,
                num: Math.max(1, parseInt(p.num || 1, 10) || 1),
                awaitingStatus: p.awaitingStatus || ''
              }
        )
      : initialRouteSection === 'new-job' && initialQuery.parts
        ? String(initialQuery.parts)
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
            .map((partId) => ({ partId, num: 1 }))
        : []
  let pendingNewJobParts = []
  let newJobPartSearchQuery = ''
  let newJobPartCatPath = ''
  let newJobOtherFormOpen = false
  let newJobOtherDraft = emptyOtherDraft()
  let newJobMaxPriceValue = '45'
  const createCustomPartId = () =>
    `other_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`
  let remotePublicShops = []
  let newJobShopImportStatus = ''
  let shopMenuLoadFor = ''
  let syncCreateFormShopContext = null
  let showAddBikeForm = false
  let showPartsCatalogue = initialRouteSection === 'parts'
  let showShopPages = initialRouteSection === 'pages'
  let editingShopPageId =
    initialRouteSection === 'pages' ? (initialQuery.edit || '').trim() || null : null
  let partsSearchQuery = ''
  let partsCatPath = ''
  let editingBikeId = null
  let editingPartId =
    initialRouteSection === 'parts' ? (initialQuery.edit || '').trim() || null : null
  let expandedBikeHistoryId = null
  let showImportForm = false
  let showRoleSwitcher = initialQuery.switchRole === '1'
  let isInShopOwnerSetup = false
  let activeShareModalJobId = null
  let showDeskCheckInModal = initialRouteSection === 'desk-qr'
  let deskCheckInPrintPlacard = false
  let showReadyMessageModal = false
  let pendingReadyJobId = ''
  let deskCheckInKeyReady = false
  let deskCheckInInitInFlight = false
  let activeDeskCheckInToken = ''
  let destroyed = false
  let isImportingCustomerQr = false
  let customerQrImportError = ''
  let backupBannerDismissed = false
  let statusBannerMsg = ''
  let statusBannerType = 'info'
  let pendingNotificationPromptJob = null
  let visibleJobsLimit = 40
  let visibleBikesLimit = 24
  let bikesSectionCollapsed = null
  let unsubPublicShops = null
  let isPointerActiveInWrapper = false
  let pendingBackgroundRender = false
  let pointerResetTimer = null
  let cachedJobBikeMaps = null
  let cachedCustomerIndexState = null

  function getOrBuildCustomerIndex(role, allCustomers, allBikes, allJobsAll) {
    const rev = localFirst._stateRev || 0
    if (
      cachedCustomerIndexState &&
      cachedCustomerIndexState.rev === rev &&
      cachedCustomerIndexState.role === role &&
      cachedCustomerIndexState.customersRef === allCustomers &&
      cachedCustomerIndexState.customersLen === allCustomers.length &&
      cachedCustomerIndexState.bikesLen === allBikes.length &&
      cachedCustomerIndexState.jobsLen === allJobsAll.length
    ) {
      return cachedCustomerIndexState.index
    }
    const index = buildCustomerIndex(allCustomers, allBikes, allJobsAll)
    cachedCustomerIndexState = {
      rev,
      role,
      customersRef: allCustomers,
      customersLen: allCustomers.length,
      bikesLen: allBikes.length,
      jobsLen: allJobsAll.length,
      index
    }
    return index
  }

  function getOrBuildJobBikeMaps(role, allBikes, allJobsAll) {
    const rev = localFirst._stateRev || 0
    if (
      cachedJobBikeMaps &&
      cachedJobBikeMaps.rev === rev &&
      cachedJobBikeMaps.role === role &&
      cachedJobBikeMaps.bikesLen === allBikes.length &&
      cachedJobBikeMaps.jobsLen === allJobsAll.length
    ) {
      return cachedJobBikeMaps
    }
    const bikeById = new Map()
    const jobsByBikeId = new Map()
    for (let i = 0; i < allBikes.length; i++) {
      const b = allBikes[i]
      if (b && b.id) bikeById.set(b.id, b)
    }
    for (let i = 0; i < allJobsAll.length; i++) {
      const j = allJobsAll[i]
      if (!j) continue
      const bId = j.bike || j.theBike?.id || ''
      if (!bId) continue
      let list = jobsByBikeId.get(bId)
      if (!list) {
        list = []
        jobsByBikeId.set(bId, list)
      }
      list.push(j)
    }
    const historyCountByBikeId = new Map()
    for (let i = 0; i < allBikes.length; i++) {
      const b = allBikes[i]
      if (!b || !b.id) continue
      const manual = Array.isArray(b.history) ? b.history : []
      const linked = jobsByBikeId.get(b.id) || []
      if (manual.length === 0) {
        historyCountByBikeId.set(b.id, linked.length)
      } else {
        const seenJobIds = new Set()
        for (let m = 0; m < manual.length; m++) {
          if (manual[m]?.jobId) seenJobIds.add(manual[m].jobId)
        }
        let extra = 0
        for (let k = 0; k < linked.length; k++) {
          if (!seenJobIds.has(linked[k].id)) extra++
        }
        historyCountByBikeId.set(b.id, manual.length + extra)
      }
    }
    cachedJobBikeMaps = {
      rev,
      role,
      bikesLen: allBikes.length,
      jobsLen: allJobsAll.length,
      bikeById,
      jobsByBikeId,
      historyCountByBikeId
    }
    return cachedJobBikeMaps
  }

  function computeDashboardSearchData(
    role,
    isShop,
    roleVisibleJobs,
    allCustomers,
    partsCatalogue,
    customerIndex = null
  ) {
    const chatMatchCache = new Map()
    const getMatchingChatEntries = (job, q) => {
      if (!q || !job || !job.chat || typeof job.chat !== 'object') return []
      if (chatMatchCache.has(job)) return chatMatchCache.get(job)
      const entries = Object.values(job.chat)
        .filter((entry) => {
          if (!entry || typeof entry !== 'object') return false
          if (entry.type === 'conversation_ended') return false
          const msgText = String(entry.txt || entry.text || '').trim()
          const sender = String(entry.senderName || '').trim()
          if (!msgText && !sender) return false
          return msgText.toLowerCase().includes(q) || sender.toLowerCase().includes(q)
        })
        .sort((a, b) => (Number(b.timestamp || 0) || 0) - (Number(a.timestamp || 0) || 0))
      chatMatchCache.set(job, entries)
      return entries
    }

    const isPendingApprovalJob = (job) =>
      Boolean(job && job.booking && !job.booking.selfBooked && job.booking.status === 'pending')
    const trimmed = searchQuery.trim()
    const qLower = trimmed ? trimmed.toLowerCase() : ''

    const matchesSearchAndBike = (job) => {
      if (bikeFilterId && job.bike !== bikeFilterId && job.theBike?.id !== bikeFilterId) {
        return false
      }
      if (qLower) {
        const haystack = [
          job.name,
          job.description,
          job.theBike?.make,
          job.theBike?.model,
          job.customer?.name,
          job.customer?.phone,
          job.customer?.email,
          job.phone,
          job.email,
          ...(job.services || []).map((s) => s.title)
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(qLower) && getMatchingChatEntries(job, qLower).length === 0) {
          return false
        }
      }
      return true
    }

    const allPendingApprovalJobs = isShop
      ? roleVisibleJobs
          .filter(isPendingApprovalJob)
          .sort(
            (a, b) =>
              (b.booking?.receivedAt || b.updatedAt || 0) -
              (a.booking?.receivedAt || a.updatedAt || 0)
          )
      : []
    const filteredPendingJobs = allPendingApprovalJobs.filter(matchesSearchAndBike)
    const showPendingSection =
      isShop && filteredPendingJobs.length > 0 && statusFilter === 'PendingApproval' && !trimmed

    const getLatestChatTimestamp = (job) => {
      if (!job || !job.chat || typeof job.chat !== 'object') return 0
      let maxTs = 0
      for (const entry of Object.values(job.chat)) {
        if (!entry || typeof entry !== 'object') continue
        if (entry.type === 'conversation_ended') continue
        const ts = Number(entry.timestamp || entry.createdAt || 0) || 0
        if (ts > maxTs) maxTs = ts
      }
      return maxTs
    }

    const getCreatedAtMs = (job) => {
      if (!job?.createdAt) return 0
      const parsed = Date.parse(job.createdAt)
      return Number.isFinite(parsed) ? parsed : 0
    }

    const sortJobsForStatus = (jobs, status) => {
      if (!Array.isArray(jobs) || jobs.length <= 1) return jobs
      if (status === 'ToDo') {
        return [...jobs].sort((a, b) => {
          const ta = statusHashToMs(a?.ToDo) || getCreatedAtMs(a) || Number(a?.updatedAt || 0) || 0
          const tb = statusHashToMs(b?.ToDo) || getCreatedAtMs(b) || Number(b?.updatedAt || 0) || 0
          return ta - tb
        })
      }
      if (status === 'AwaitingCustomer') {
        return [...jobs].sort((a, b) => {
          const ta =
            getLatestChatTimestamp(a) ||
            statusHashToMs(a?.AwaitingCustomer) ||
            Number(a?.updatedAt || 0) ||
            0
          const tb =
            getLatestChatTimestamp(b) ||
            statusHashToMs(b?.AwaitingCustomer) ||
            Number(b?.updatedAt || 0) ||
            0
          return tb - ta
        })
      }
      if (status === 'AwaitingParts') {
        return [...jobs].sort((a, b) => {
          const ta = statusHashToMs(a?.AwaitingParts) || Number(a?.updatedAt || 0) || 0
          const tb = statusHashToMs(b?.AwaitingParts) || Number(b?.updatedAt || 0) || 0
          return ta - tb
        })
      }
      if (status === 'Ready') {
        return [...jobs].sort((a, b) => {
          const ta = statusHashToMs(a?.Ready) || Number(a?.updatedAt || 0) || 0
          const tb = statusHashToMs(b?.Ready) || Number(b?.updatedAt || 0) || 0
          return ta - tb
        })
      }
      if (status === 'Collected') {
        return [...jobs].sort((a, b) => {
          const ta =
            statusHashToMs(a?.Collected) ||
            Number(a?.signOff?.signedAt || 0) ||
            Number(a?.updatedAt || 0) ||
            0
          const tb =
            statusHashToMs(b?.Collected) ||
            Number(b?.signOff?.signedAt || 0) ||
            Number(b?.updatedAt || 0) ||
            0
          return tb - ta
        })
      }
      return jobs
    }

    let filedSearchMatchesCount = 0
    const rawFilteredJobs =
      isShop && statusFilter === 'PendingApproval'
        ? []
        : roleVisibleJobs.filter((job) => {
            if (isShop && isPendingApprovalJob(job)) return false
            const st = getStatus(job)
            if (isShop && st !== statusFilter && !trimmed) {
              return false
            }
            if (!matchesSearchAndBike(job)) return false
            if (isShop && trimmed && st === 'filed') {
              filedSearchMatchesCount += 1
              if (!includeFiledInSearch) return false
            }
            return true
          })

    const filteredJobs = isShop && !trimmed ? sortJobsForStatus(rawFilteredJobs, statusFilter) : rawFilteredJobs

    const filteredCustomers =
      isShop && trimmed ? filterCustomersList(allCustomers, searchQuery, customerIndex) : []

    const filteredParts =
      isShop && trimmed ? filterPartsList(partsCatalogue, searchQuery) : []

    const filteredChatMatches =
      isShop && trimmed
        ? (() => {
            const matches = []
            for (const job of roleVisibleJobs) {
              if (!job || (isShop && isPendingApprovalJob(job))) continue
              if (!includeFiledInSearch && getStatus(job) === 'filed') continue
              if (bikeFilterId && job.bike !== bikeFilterId && job.theBike?.id !== bikeFilterId) {
                continue
              }
              const entries = getMatchingChatEntries(job, qLower)
              if (entries.length > 0) {
                const latest = entries[0]
                matches.push({
                  job,
                  senderName: String(latest.senderName || '').trim(),
                  text: String(latest.txt || latest.text || '').trim(),
                  matchCount: entries.length,
                  timestamp: Number(latest.timestamp || 0) || 0
                })
              }
            }
            return matches.sort((a, b) => b.timestamp - a.timestamp)
          })()
        : []

    return {
      filteredPendingJobs,
      showPendingSection,
      filteredJobs,
      filedSearchMatchesCount,
      filteredCustomers,
      filteredParts,
      filteredChatMatches
    }
  }

  function updateJobsListInPlace() {
    const listEl = wrapper.querySelector('[data-testid="jobs-list"]')
    if (!listEl) return false
    const role = localFirst.state.role
    const isShop = localFirst.isWorkshopStaffRole(role)
    const isCustomer = !isShop
    const roleVisibleJobs = localFirst.getVisibleJobsForRole(role)
    const allBikes = localFirst.getVisibleBikesForRole(role)
    const { bikeById } = getOrBuildJobBikeMaps(role, allBikes, roleVisibleJobs)
    const allCustomers = searchQuery.trim() ? localFirst.getCustomers() : []
    const customerIndex = searchQuery.trim()
      ? getOrBuildCustomerIndex(role, allCustomers, allBikes, roleVisibleJobs)
      : null
    const partsCatalogue = localFirst.getPartsCatalogue()
    const {
      filteredPendingJobs,
      showPendingSection,
      filteredJobs,
      filedSearchMatchesCount,
      filteredCustomers,
      filteredParts,
      filteredChatMatches
    } = computeDashboardSearchData(
      role,
      isShop,
      roleVisibleJobs,
      allCustomers,
      partsCatalogue,
      customerIndex
    )
    const richSearchCards = searchQuery.trim()
      ? ensureRichSearchCards(() => {
          if (!destroyed && wrapper.isConnected) updateJobsListInPlace()
        })
      : cachedRichSearchCards
    listEl.innerHTML = renderJobsListInnerHtml({
      app,
      bikeById,
      customerIndex,
      filedSearchMatchesCount,
      filteredChatMatches,
      filteredCustomers,
      filteredJobs,
      filteredParts,
      filteredPendingJobs,
      includeFiledInSearch,
      isCustomer,
      isShop,
      partsCatPath,
      richSearchCards,
      role,
      searchQuery,
      showPendingSection,
      statusFilter,
      visibleJobsLimit
    })
    bindJobsListCardEvents(listEl, ctx)
    return true
  }

  const onPointerDownInWrapper = () => {
    isPointerActiveInWrapper = true
    if (pointerResetTimer) {
      clearTimeout(pointerResetTimer)
      pointerResetTimer = null
    }
  }
  const onPointerRelease = () => {
    if (!isPointerActiveInWrapper) return
    if (pointerResetTimer) clearTimeout(pointerResetTimer)
    pointerResetTimer = setTimeout(() => {
      pointerResetTimer = null
      isPointerActiveInWrapper = false
      if (pendingBackgroundRender && wrapper.isConnected) {
        pendingBackgroundRender = false
        render()
      }
    }, 0)
  }
  wrapper.addEventListener('pointerdown', onPointerDownInWrapper, true)
  wrapper.addEventListener('mousedown', onPointerDownInWrapper, true)
  if (typeof window !== 'undefined') {
    window.addEventListener('pointerup', onPointerRelease, true)
    window.addEventListener('mouseup', onPointerRelease, true)
    window.addEventListener('pointercancel', onPointerRelease, true)
  }

  const ctx = {
    app,
    wrapper,
    render,
    updateJobsListInPlace,
    preloadRichSearchCards: () => {
      ensureRichSearchCards(() => {
        if (!destroyed && wrapper.isConnected && searchQuery.trim()) {
          updateJobsListInPlace()
        }
      })
    },
    createCustomPartId,
    onPointerDownInWrapper,
    onPointerRelease
  }
  Object.defineProperties(ctx, {
    activeDeskCheckInToken: { get: () => activeDeskCheckInToken, set: (value) => { activeDeskCheckInToken = value } },
    activeShareModalJobId: { get: () => activeShareModalJobId, set: (value) => { activeShareModalJobId = value } },
    backupBannerDismissed: { get: () => backupBannerDismissed, set: (value) => { backupBannerDismissed = value } },
    bikeFilterId: { get: () => bikeFilterId, set: (value) => { bikeFilterId = value } },
    bikesSectionCollapsed: { get: () => bikesSectionCollapsed, set: (value) => { bikesSectionCollapsed = value } },
    cachedCustomerIndex: { get: () => cachedCustomerIndex, set: (value) => { cachedCustomerIndex = value } },
    cachedCustomers: { get: () => cachedCustomers, set: (value) => { cachedCustomers = value } },
    customerDrillPath: { get: () => customerDrillPath, set: (value) => { customerDrillPath = value } },
    customerQrImportError: { get: () => customerQrImportError, set: (value) => { customerQrImportError = value } },
    customerSearchQuery: { get: () => customerSearchQuery, set: (value) => { customerSearchQuery = value } },
    deskCheckInInitInFlight: { get: () => deskCheckInInitInFlight, set: (value) => { deskCheckInInitInFlight = value } },
    deskCheckInKeyReady: { get: () => deskCheckInKeyReady, set: (value) => { deskCheckInKeyReady = value } },
    deskCheckInPrintPlacard: { get: () => deskCheckInPrintPlacard, set: (value) => { deskCheckInPrintPlacard = value } },
    destroyed: { get: () => destroyed, set: (value) => { destroyed = value } },
    editingBikeId: { get: () => editingBikeId, set: (value) => { editingBikeId = value } },
    editingCustomerId: { get: () => editingCustomerId, set: (value) => { editingCustomerId = value } },
    editingPartId: { get: () => editingPartId, set: (value) => { editingPartId = value } },
    editingShopPageId: { get: () => editingShopPageId, set: (value) => { editingShopPageId = value } },
    expandedBikeHistoryId: { get: () => expandedBikeHistoryId, set: (value) => { expandedBikeHistoryId = value } },
    expandedCustomerId: { get: () => expandedCustomerId, set: (value) => { expandedCustomerId = value } },
    explicitNewBikeForCustomer: { get: () => explicitNewBikeForCustomer, set: (value) => { explicitNewBikeForCustomer = value } },
    bookingShopId: { get: () => bookingShopId, set: (value) => { bookingShopId = value } },
    bookingShopInfo: { get: () => bookingShopInfo, set: (value) => { bookingShopInfo = value } },
    bookingShopPublicKey: { get: () => bookingShopPublicKey, set: (value) => { bookingShopPublicKey = value } },
    isImportingCustomerQr: { get: () => isImportingCustomerQr, set: (value) => { isImportingCustomerQr = value } },
    isInShopOwnerSetup: { get: () => isInShopOwnerSetup, set: (value) => { isInShopOwnerSetup = value } },
    newJobFormCleanup: { get: () => newJobFormCleanup, set: (value) => { newJobFormCleanup = value } },
    skipBookingShop: { get: () => skipBookingShop, set: (value) => { skipBookingShop = Boolean(value) } },
    newJobCustomerSearchQuery: { get: () => newJobCustomerSearchQuery, set: (value) => { newJobCustomerSearchQuery = value } },
    newJobMaxPriceValue: { get: () => newJobMaxPriceValue, set: (value) => { newJobMaxPriceValue = value } },
    newJobOtherDraft: { get: () => newJobOtherDraft, set: (value) => { newJobOtherDraft = value } },
    newJobOtherFormOpen: { get: () => newJobOtherFormOpen, set: (value) => { newJobOtherFormOpen = value } },
    newJobPartCatPath: { get: () => newJobPartCatPath, set: (value) => { newJobPartCatPath = value } },
    newJobPartSearchQuery: { get: () => newJobPartSearchQuery, set: (value) => { newJobPartSearchQuery = value } },
    newJobShopImportStatus: { get: () => newJobShopImportStatus, set: (value) => { newJobShopImportStatus = value } },
    partsCatPath: { get: () => partsCatPath, set: (value) => { partsCatPath = value } },
    partsSearchQuery: { get: () => partsSearchQuery, set: (value) => { partsSearchQuery = value } },
    pendingDeepLinkParts: { get: () => pendingDeepLinkParts, set: (value) => { pendingDeepLinkParts = value } },
    pendingDeepLinkShopId: { get: () => pendingDeepLinkShopId, set: (value) => { pendingDeepLinkShopId = value } },
    pendingNewJobParts: { get: () => pendingNewJobParts, set: (value) => { pendingNewJobParts = value } },
    pendingNotificationPromptJob: { get: () => pendingNotificationPromptJob, set: (value) => { pendingNotificationPromptJob = value } },
    prefillBikeColor: { get: () => prefillBikeColor, set: (value) => { prefillBikeColor = value } },
    prefillCustomerEmail: { get: () => prefillCustomerEmail, set: (value) => { prefillCustomerEmail = value } },
    prefillCustomerName: { get: () => prefillCustomerName, set: (value) => { prefillCustomerName = value } },
    prefillCustomerPhone: { get: () => prefillCustomerPhone, set: (value) => { prefillCustomerPhone = value } },
    prefillDropOff: { get: () => prefillDropOff, set: (value) => { prefillDropOff = value } },
    prefillDue: { get: () => prefillDue, set: (value) => { prefillDue = value } },
    prefillMake: { get: () => prefillMake, set: (value) => { prefillMake = value } },
    prefillModel: { get: () => prefillModel, set: (value) => { prefillModel = value } },
    prefillNotes: { get: () => prefillNotes, set: (value) => { prefillNotes = value } },
    prefillStatus: { get: () => prefillStatus, set: (value) => { prefillStatus = value } },
    prefillTriage: { get: () => prefillTriage, set: (value) => { prefillTriage = value } },
    preselectedBikeId: { get: () => preselectedBikeId, set: (value) => { preselectedBikeId = value } },
    preselectedCustomerId: { get: () => preselectedCustomerId, set: (value) => { preselectedCustomerId = value } },
    remotePublicShops: { get: () => remotePublicShops, set: (value) => { remotePublicShops = value } },
    shareModalPrintMode: { get: () => shareModalPrintMode, set: (value) => { shareModalPrintMode = value } },
    shopMenuLoadFor: { get: () => shopMenuLoadFor, set: (value) => { shopMenuLoadFor = value } },
    showAddBikeForm: { get: () => showAddBikeForm, set: (value) => { showAddBikeForm = value } },
    showAddCustomerForm: { get: () => showAddCustomerForm, set: (value) => { showAddCustomerForm = value } },
    showCreateForm: { get: () => showCreateForm, set: (value) => { showCreateForm = value } },
    showCustomersPanel: { get: () => showCustomersPanel, set: (value) => { showCustomersPanel = value } },
    showDeskCheckInModal: { get: () => showDeskCheckInModal, set: (value) => { showDeskCheckInModal = value } },
    showReadyMessageModal: { get: () => showReadyMessageModal, set: (value) => { showReadyMessageModal = value } },
    pendingReadyJobId: { get: () => pendingReadyJobId, set: (value) => { pendingReadyJobId = value } },
    showImportForm: { get: () => showImportForm, set: (value) => { showImportForm = value } },
    showPartsCatalogue: { get: () => showPartsCatalogue, set: (value) => { showPartsCatalogue = value } },
    showRoleSwitcher: { get: () => showRoleSwitcher, set: (value) => { showRoleSwitcher = value } },
    showShopPages: { get: () => showShopPages, set: (value) => { showShopPages = value } },
    statusBannerMsg: { get: () => statusBannerMsg, set: (value) => { statusBannerMsg = value } },
    statusBannerType: { get: () => statusBannerType, set: (value) => { statusBannerType = value } },
    syncCreateFormShopContext: { get: () => syncCreateFormShopContext, set: (value) => { syncCreateFormShopContext = value } },
    unsubPublicShops: { get: () => unsubPublicShops, set: (value) => { unsubPublicShops = value } },
    visibleBikesLimit: { get: () => visibleBikesLimit, set: (value) => { visibleBikesLimit = value } },
    visibleJobsLimit: { get: () => visibleJobsLimit, set: (value) => { visibleJobsLimit = value } },
    searchQuery: { get: () => searchQuery, set: (value) => { searchQuery = value } },
    includeFiledInSearch: { get: () => includeFiledInSearch, set: (value) => { includeFiledInSearch = Boolean(value) } },
    isPointerActiveInWrapper: { get: () => isPointerActiveInWrapper, set: (value) => { isPointerActiveInWrapper = value } },
    pendingBackgroundRender: { get: () => pendingBackgroundRender, set: (value) => { pendingBackgroundRender = value } },
    pointerResetTimer: { get: () => pointerResetTimer, set: (value) => { pointerResetTimer = value } },
  })
  const helpers = createJobsViewHelpers(wrapper, ctx)
  Object.assign(ctx, {
    setBanner: helpers.setBanner,
    resetNewJobFormState: helpers.resetNewJobFormState,
    syncRouteUrl: helpers.syncRouteUrl,
    navigateToNotificationsPage: helpers.navigateToNotificationsPage,
    applyPendingDeepLinkParts: helpers.applyPendingDeepLinkParts,
    getMergedAvailableShopsForCustomer: helpers.getMergedAvailableShopsForCustomer,
    importSharedLinkOrCode: helpers.importSharedLinkOrCode
  })

  function render(options = {}) {
    pendingBackgroundRender = false
    const onlyIfChanged = Boolean(options?.onlyIfChanged)
    if (isImportingCustomerQr) {
      const nextHtml = `
        <div class="card edit-card" data-testid="customer-qr-loading" style="max-width:520px;margin:32px auto;text-align:center;">
          <div class="card-title">
            <h2>Opening Your Bike Repair Ticket&hellip;</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin:0;">
              Loading your live repair status...
            </p>
          </div>
        </div>
      `
      if (onlyIfChanged && nextHtml === lastRenderedHtml) return false
      lastRenderedHtml = nextHtml
      wrapper.innerHTML = nextHtml
      return true
    }

    if (!localFirst.hasRole() && customerQrImportError) {
      const nextHtml = `
        <div class="card edit-card" data-testid="customer-qr-error" style="max-width:520px;margin:32px auto;">
          <div class="card-title">
            <h2>Could Not Open Repair Tracking Link</h2>
          </div>
          <div class="card-text">
            <div class="status-banner status-banner-error" style="margin-bottom:12px;">
              <span>${escapeHtml(customerQrImportError)}</span>
            </div>
            <p class="panel-hint">
              If the shop was offline when booking your bike in, wait a moment and scan the QR code again, or continue to choose your role below.
            </p>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-dismiss-qr-error" class="btn btn-primary">
              Continue to Setup
            </button>
          </div>
        </div>
      `
      if (onlyIfChanged && nextHtml === lastRenderedHtml) return false
      lastRenderedHtml = nextHtml
      wrapper.innerHTML = nextHtml
      wrapper.querySelector('#btn-dismiss-qr-error')?.addEventListener('click', () => {
        customerQrImportError = ''
        render()
      })
      return true
    }

    const rerenderIfAlive = () => {
      if (!destroyed) render()
    }

    // 1. First-time role check or explicit role switch: Ask if Bike Shop Owner, Mechanic, Receptionist, or Customer
    if (!localFirst.hasRole() || showRoleSwitcher) {
      lastRenderedHtml = null
      const onboardingMod = ensureJobsSection('roleOnboarding', rerenderIfAlive)
      if (!onboardingMod) {
        wrapper.innerHTML = `<div class="card edit-card" data-testid="jobs-section-loading" style="max-width:480px;margin:32px auto;text-align:center;"><p class="panel-hint" style="margin:0;">Loading&hellip;</p></div>`
        return true
      }
      onboardingMod.renderRoleOnboarding(
        wrapper,
        () => {
          showRoleSwitcher = false
          isInShopOwnerSetup = false
          if (app) {
            app.user = {
              uid: localFirst.CLIENT_ID,
              role: localFirst.state.role,
              displayName: localFirst.state.profile?.displayName || localFirst.state.role
            }
          }
          if (pendingDeepLinkShopId) {
            const targetShop = pendingDeepLinkShopId
            pendingDeepLinkShopId = ''
            if (!localFirst.isWorkshopStaffRole()) {
              helpers.activateDeepLinkedShop(targetShop)
            }
          }
          helpers.applyPendingDeepLinkParts()
          helpers.handleUrlShareImport()
          if (initialQuery.switchRole === '1' && app?.router?.replace) {
            app.router.replace('/jobs')
            return
          }
          render()
        },
        {
          canCancel: localFirst.hasRole(),
          onCancel: () => {
            showRoleSwitcher = false
            isInShopOwnerSetup = false
            if (initialQuery.switchRole === '1' && app?.router?.replace) {
              app.router.replace('/jobs')
              return
            }
            render()
          },
          onShopSetupChange: (inSetup) => {
            isInShopOwnerSetup = Boolean(inSetup)
          },
          onOpenDeskQr: () => {
            showRoleSwitcher = false
            isInShopOwnerSetup = false
            showDeskCheckInModal = true
            deskCheckInPrintPlacard = false
            showCustomersPanel = false
            showShopPages = false
            showPartsCatalogue = false
            showCreateForm = false
            showImportForm = false
            showAddBikeForm = false
            helpers.syncRouteUrl('/desk-qr')
            helpers.prepareDeskCheckInPage()
            render()
          }
        }
      )
      return
    }

    const role = localFirst.state.role
    const isShop = localFirst.isWorkshopStaffRole(role)
    const isCustomer = !isShop

    const roleLabel = roleLabelFor(role)
    const displayName = localFirst.state.profile?.displayName || roleLabel

    // Role-based jobs list:
    // - Workshop ('shop'): full list of jobs with status tabs & search
    // - Rider ('customer'): ONLY their own jobs (no shop filter lists)
    const roleVisibleJobs = localFirst.getVisibleJobsForRole(role)
    const allJobsAll = roleVisibleJobs
    const allBikes = localFirst.getVisibleBikesForRole(role)
    const { bikeById, jobsByBikeId, historyCountByBikeId } = getOrBuildJobBikeMaps(
      role,
      allBikes,
      allJobsAll
    )
    const isBikesCollapsed =
      bikesSectionCollapsed !== null ? bikesSectionCollapsed : allBikes.length > 12
    const allCustomers = showCustomersPanel || showCreateForm || searchQuery.trim() ? localFirst.getCustomers() : []
    const customerIndex =
      showCustomersPanel || showCreateForm || searchQuery.trim()
        ? getOrBuildCustomerIndex(role, allCustomers, allBikes, allJobsAll)
        : null
    cachedCustomers = allCustomers
    cachedCustomerIndex = customerIndex
    const partsCatalogue = localFirst.getPartsCatalogue()
    const selectedBikeForCreate = preselectedBikeId ? bikeById.get(preselectedBikeId) || null : null
    const selectedCustomerForCreate = preselectedCustomerId
      ? customerIndex?.byId.get(preselectedCustomerId) ||
        localFirst.getCustomer(preselectedCustomerId)
      : selectedBikeForCreate?.customerId
        ? customerIndex?.byId.get(selectedBikeForCreate.customerId) ||
          localFirst.getCustomer(selectedBikeForCreate.customerId)
        : null
    const selectedCustomerBikes = selectedCustomerForCreate
      ? customerIndex?.bikesByCustomerId.get(selectedCustomerForCreate.id) ||
        localFirst.getBikesForCustomer(selectedCustomerForCreate.id)
      : []
    const selectedCustomerBikeIds = new Set(selectedCustomerBikes.map((b) => b.id))
    const otherWorkshopBikes = selectedCustomerForCreate
      ? allBikes.filter((b) => !selectedCustomerBikeIds.has(b.id))
      : allBikes

    const {
      filteredPendingJobs,
      showPendingSection,
      filteredJobs,
      filedSearchMatchesCount,
      filteredCustomers,
      filteredParts,
      filteredChatMatches
    } = computeDashboardSearchData(
      role,
      isShop,
      roleVisibleJobs,
      allCustomers,
      partsCatalogue,
      customerIndex
    )

    wrapper.classList.toggle('jobs-view-booking-page', Boolean(showCreateForm))

    if (showCreateForm) {
      const newJobFormMod = ensureJobsSection('newJobForm', rerenderIfAlive)
      if (!newJobFormMod) {
        const loadingHtml = `<div class="card edit-card jobs-panel booking-page-card" data-testid="jobs-section-loading" style="max-width:520px;margin:24px auto;text-align:center;"><p class="panel-hint" style="margin:0;">Loading booking form&hellip;</p></div>`
        if (onlyIfChanged && loadingHtml === lastRenderedHtml) return false
        lastRenderedHtml = loadingHtml
        wrapper.innerHTML = loadingHtml
        return true
      }
      const nextHtml = newJobFormMod.renderCreateJobFormHtml({
        allBikes, allCustomers, bookingShopId, explicitNewBikeForCustomer,
        isCustomer, isShop, newJobCustomerSearchQuery, newJobPartSearchQuery,
        otherWorkshopBikes, prefillBikeColor, prefillCustomerEmail, prefillCustomerName,
        prefillCustomerPhone, prefillDropOff, prefillDue, prefillMake,
        prefillModel, prefillNotes, prefillStatus, prefillTriage,
        preselectedBikeId, selectedBikeForCreate, selectedCustomerBikes, selectedCustomerForCreate,
        statusBannerMsg, statusBannerType
      }).trim()
      if (onlyIfChanged && nextHtml === lastRenderedHtml) return false
      lastRenderedHtml = nextHtml
      wrapper.innerHTML = nextHtml
      if (typeof window !== 'undefined') window.__debug_render_create_form = true
      bindEvents()
      return true
    }

    if (showDeskCheckInModal && isShop) {
      if (!activeDeskCheckInToken || isDeskTokenClaimed(activeDeskCheckInToken) || !deskCheckInKeyReady) {
        helpers.prepareDeskCheckInPage()
      }
    }

    const isShowingJobsList =
      !showDeskCheckInModal &&
      !showShopPages &&
      !showPartsCatalogue &&
      !showCustomersPanel &&
      !showImportForm

    const sectionModules = {
      deskCheckIn:
        showDeskCheckInModal && isShop
          ? ensureJobsSection('deskCheckIn', rerenderIfAlive)
          : null,
      pagesManager:
        showShopPages && isShop ? ensureJobsSection('pagesManager', rerenderIfAlive) : null,
      partsCatalogue:
        showPartsCatalogue && !isCustomer
          ? ensureJobsSection('partsCatalogue', rerenderIfAlive)
          : null,
      customersPanel:
        showCustomersPanel && isShop
          ? ensureJobsSection('customersPanel', rerenderIfAlive)
          : null,
      bikesPanel:
        isShowingJobsList && isCustomer ? ensureJobsSection('bikesPanel', rerenderIfAlive) : null,
      shareModal: activeShareModalJobId ? ensureJobsSection('shareModal', rerenderIfAlive) : null
    }

    let nextHtml = renderJobsDashboardHtml({
      backupBannerDismissed, isCustomer, isShop, isShowingJobsList,
      pendingNotificationPromptJob, role, searchQuery, statusBannerMsg,
      statusBannerType, activeDeskCheckInToken, activeShareModalJobId, allBikes,
      allCustomers, allJobsAll, app, bikeById,
      customerDrillPath, customerIndex, customerSearchQuery, deskCheckInKeyReady,
      deskCheckInPrintPlacard, displayName, editingBikeId, editingCustomerId,
      editingPartId, editingShopPageId, expandedBikeHistoryId, expandedCustomerId,
      filteredChatMatches, filteredCustomers, filteredJobs, filteredParts, filteredPendingJobs, filedSearchMatchesCount, historyCountByBikeId, includeFiledInSearch, isBikesCollapsed,
      jobsByBikeId, partsCatPath, partsCatalogue, partsSearchQuery,
      richSearchCards: searchQuery.trim()
        ? ensureRichSearchCards(() => {
            if (!destroyed && wrapper.isConnected) updateJobsListInPlace()
          })
        : cachedRichSearchCards,
      sectionModules,
      shareModalPrintMode, showAddBikeForm, showAddCustomerForm, showCustomersPanel,
      showDeskCheckInModal, showImportForm, showPartsCatalogue, showPendingSection,
      showShopPages, statusFilter, visibleBikesLimit, visibleJobsLimit
    })

    const readyJob =
      showReadyMessageModal && !isCustomer
        ? (localFirst.state.jobs || []).find((j) => j.id === pendingReadyJobId)
        : null
    if (readyJob) {
      const defaultMessage = localFirst.state?.profile?.defaultReadyMessage || ''
      nextHtml += renderReadyMessageModalHtml({
        job: readyJob,
        defaultMessage,
        currentMessage: readyJob.readyMessage || ''
      })
    }

    if (onlyIfChanged && nextHtml === lastRenderedHtml) return false
    lastRenderedHtml = nextHtml
    wrapper.innerHTML = nextHtml

    if (readyJob) {
      const cancelBtn = wrapper.querySelector('#btn-ready-message-cancel')
      const confirmBtn = wrapper.querySelector('#btn-ready-message-confirm')
      const msgInput = wrapper.querySelector('#ready-message-input')
      if (cancelBtn) {
        cancelBtn.addEventListener('click', () => {
          ctx.showReadyMessageModal = false
          ctx.pendingReadyJobId = ''
          ctx.render()
        })
      }
      if (confirmBtn && msgInput) {
        confirmBtn.addEventListener('click', () => {
          const message = msgInput.value.trim()
          const targetId = ctx.pendingReadyJobId
          ctx.showReadyMessageModal = false
          ctx.pendingReadyJobId = ''
          localFirst.updateJobStatus(targetId, 'Ready', message, message)
            .then(() => {
              ctx.statusBannerMsg = `Moved "${readyJob.name}" to Ready.`
              ctx.statusBannerType = 'success'
              ctx.render()
            })
            .catch((err) => {
              ctx.statusBannerMsg = formatUserError(err, { kind: 'shared_job' })
              ctx.statusBannerType = 'error'
              ctx.render()
            })
        })
      }
    }

    const partsAddForm = wrapper.querySelector('[data-testid="parts-add-form"]')
    const partsTable = wrapper.querySelector('[data-testid="parts-catalogue-table"]')
    if (partsAddForm && partsTable) partsTable.after(partsAddForm)

    bindEvents()

    if (expandedBikeHistoryId) {
      const expandedHistory = localFirst.getBikeFullHistory(expandedBikeHistoryId)
      const badgeVerifyTasks = expandedHistory
        .filter((entry) => entry && entry.signedOff && entry.signOff && entry.id)
        .map((entry) => ({ badgeKey: entry.id, signOff: entry.signOff }))
      verifySignOffBadges(wrapper, badgeVerifyTasks)
    }
    return true
  }

  function bindEvents() {
    bindProfileConflictEvents(wrapper, localFirst, (resolved) => {
      helpers.setBanner(
        `Saved chosen shop details (${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}) and synced across devices.`,
        'success'
      )
    })


    bindJobsDashboardEvents(wrapper, ctx)

    if (showCreateForm) {
      getLoadedJobsSection('newJobForm')?.bindNewJobFormEvents(wrapper, ctx)
    }

    bindJobsListEvents(wrapper, ctx)
  }

  helpers.handleUrlShareImport()
  helpers.ensurePublicShopsSubscription()
  render()

  // Re-render after async IndexedDB hydration completes so jobs appear in the list
  const onIdbHydrated = () => {
    if (localFirst.isWorkshopStaffRole()) {
      localFirst.autoFileOldCollectedJobs()
    }
    if (wrapper.isConnected) render()
  }
  localFirst.addEventListener('idb_hydrated', onIdbHydrated)

  const subCleanup = bindJobsViewSubscriptions(wrapper, ctx, helpers)
  const cleanup = () => {
    localFirst.removeEventListener('idb_hydrated', onIdbHydrated)
    if (typeof subCleanup === 'function') subCleanup()
  }
  cleanup.onRouteUpdate = (nextRoute) => {
    if (
      nextRoute?.meta?.section !== 'jobs' ||
      nextRoute?.query?.switchRole ||
      parseNewJobDraftFromHash() ||
      showRoleSwitcher ||
      isInShopOwnerSetup ||
      showCreateForm ||
      showPartsCatalogue ||
      showShopPages ||
      showCustomersPanel ||
      showImportForm ||
      showDeskCheckInModal ||
      activeShareModalJobId ||
      showReadyMessageModal
    ) {
      return false
    }
    const rawNext = nextRoute?.query?.status
    const nextSt =
      rawNext && rawNext !== 'PendingApproval'
        ? localFirst.normalizeJobStatus?.(rawNext) || rawNext
        : rawNext
    const isValid = nextSt === 'PendingApproval' || initialStatuses.includes(nextSt)
    statusFilter = isValid ? nextSt : localFirst.getLastShopStatusTab?.() || statusFilter
    localFirst.setLastShopStatusTab?.(statusFilter)
    visibleJobsLimit = 40
    searchQuery = ''
    includeFiledInSearch = false
    partsCatPath = ''
    bikeFilterId = ''
    const searchEl = wrapper.querySelector('#jobs-search-input')
    if (searchEl && searchEl.value) searchEl.value = ''
    if (!updateJobsListInPlace()) {
      render()
    }
    return true
  }
  return cleanup
}
