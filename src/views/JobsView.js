import localFirst, { STATUSES, getStatus } from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import { emptyOtherDraft } from '../otherPart.js'
import { bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatUserError } from '../core/errorMessages.js'
import {
  escapeHtml,
  roleLabelFor,
  slugToShopId,
  navigateApp,
  verifySignOffBadges,
  parseNewJobDraftFromHash
} from './viewUtils.js'
import { bindShareModalEvents } from './jobs/ShareModal.js'
import { renderCreateJobFormHtml } from './jobs/createJobFormHtml.js'
import { renderJobsDashboardHtml } from './jobs/dashboardHtml.js'
import {
  bindDeskCheckInModalEvents,
  rotateActiveDeskToken,
  isDeskTokenClaimed
} from './jobs/DeskCheckInModal.js'
import { bindAwaitingPartsEvents } from './jobs/AwaitingPartsPanel.js'
import { bindJobsDashboardEvents } from './jobs/dashboardEvents.js'
import { bindNewJobFormEvents } from './jobs/newJobFormEvents.js'
import { createJobsViewHelpers } from './jobs/jobsViewHelpers.js'
import { buildCustomerIndex } from './jobs/CustomersPanel.js'

export { renderRoleOnboarding }


export function renderJobsView(container, app, params = {}, routeMeta = {}) {
  const wrapper = document.createElement('div')
  wrapper.className = 'jobs-view'
  container.appendChild(wrapper)

  localFirst.loadState()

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
  let newJobCustomerPath = []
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
      ? routeShopId || (initialQuery.shop || '').trim()
      : ''
  let pendingDeepLinkParts =
    Array.isArray(initialUrlDraft?.parts) && initialUrlDraft.parts.length > 0
      ? initialUrlDraft.parts.map((p) =>
          p?.type === 'other'
            ? {
                type: 'other',
                title: p.title || '',
                itemPrice: Number(p.itemPrice) || 0,
                labourPrice: Number(p.labourPrice) || 0,
                num: Math.max(1, parseInt(p.num || 1, 10) || 1)
              }
            : {
                partId: p.partId,
                num: Math.max(1, parseInt(p.num || 1, 10) || 1)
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
  let lastObservedSelectedShopId = localFirst.getSelectedShopId()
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
  let editingPartId = null
  let expandedBikeHistoryId = null
  let showImportForm = false
  let showRoleSwitcher = initialQuery.switchRole === '1'
  let isInShopOwnerSetup = false
  let activeShareModalJobId = null
  let showDeskCheckInModal = initialRouteSection === 'desk-qr'
  let deskCheckInPrintPlacard = false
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

  const ctx = { app, wrapper, render, createCustomPartId }
  Object.defineProperties(ctx, {
    activeDeskCheckInToken: {
      get: () => activeDeskCheckInToken,
      set: (value) => {
        activeDeskCheckInToken = value
      }
    },
    activeShareModalJobId: {
      get: () => activeShareModalJobId,
      set: (value) => {
        activeShareModalJobId = value
      }
    },
    backupBannerDismissed: {
      get: () => backupBannerDismissed,
      set: (value) => {
        backupBannerDismissed = value
      }
    },
    bikeFilterId: {
      get: () => bikeFilterId,
      set: (value) => {
        bikeFilterId = value
      }
    },
    bikesSectionCollapsed: {
      get: () => bikesSectionCollapsed,
      set: (value) => {
        bikesSectionCollapsed = value
      }
    },
    cachedCustomerIndex: {
      get: () => cachedCustomerIndex,
      set: (value) => {
        cachedCustomerIndex = value
      }
    },
    cachedCustomers: {
      get: () => cachedCustomers,
      set: (value) => {
        cachedCustomers = value
      }
    },
    customerDrillPath: {
      get: () => customerDrillPath,
      set: (value) => {
        customerDrillPath = value
      }
    },
    customerQrImportError: {
      get: () => customerQrImportError,
      set: (value) => {
        customerQrImportError = value
      }
    },
    customerSearchQuery: {
      get: () => customerSearchQuery,
      set: (value) => {
        customerSearchQuery = value
      }
    },
    deskCheckInInitInFlight: {
      get: () => deskCheckInInitInFlight,
      set: (value) => {
        deskCheckInInitInFlight = value
      }
    },
    deskCheckInKeyReady: {
      get: () => deskCheckInKeyReady,
      set: (value) => {
        deskCheckInKeyReady = value
      }
    },
    deskCheckInPrintPlacard: {
      get: () => deskCheckInPrintPlacard,
      set: (value) => {
        deskCheckInPrintPlacard = value
      }
    },
    destroyed: {
      get: () => destroyed,
      set: (value) => {
        destroyed = value
      }
    },
    editingBikeId: {
      get: () => editingBikeId,
      set: (value) => {
        editingBikeId = value
      }
    },
    editingCustomerId: {
      get: () => editingCustomerId,
      set: (value) => {
        editingCustomerId = value
      }
    },
    editingPartId: {
      get: () => editingPartId,
      set: (value) => {
        editingPartId = value
      }
    },
    editingShopPageId: {
      get: () => editingShopPageId,
      set: (value) => {
        editingShopPageId = value
      }
    },
    expandedBikeHistoryId: {
      get: () => expandedBikeHistoryId,
      set: (value) => {
        expandedBikeHistoryId = value
      }
    },
    expandedCustomerId: {
      get: () => expandedCustomerId,
      set: (value) => {
        expandedCustomerId = value
      }
    },
    explicitNewBikeForCustomer: {
      get: () => explicitNewBikeForCustomer,
      set: (value) => {
        explicitNewBikeForCustomer = value
      }
    },
    isImportingCustomerQr: {
      get: () => isImportingCustomerQr,
      set: (value) => {
        isImportingCustomerQr = value
      }
    },
    isInShopOwnerSetup: {
      get: () => isInShopOwnerSetup,
      set: (value) => {
        isInShopOwnerSetup = value
      }
    },
    lastObservedSelectedShopId: {
      get: () => lastObservedSelectedShopId,
      set: (value) => {
        lastObservedSelectedShopId = value
      }
    },
    newJobCustomerPath: {
      get: () => newJobCustomerPath,
      set: (value) => {
        newJobCustomerPath = value
      }
    },
    newJobCustomerSearchQuery: {
      get: () => newJobCustomerSearchQuery,
      set: (value) => {
        newJobCustomerSearchQuery = value
      }
    },
    newJobMaxPriceValue: {
      get: () => newJobMaxPriceValue,
      set: (value) => {
        newJobMaxPriceValue = value
      }
    },
    newJobOtherDraft: {
      get: () => newJobOtherDraft,
      set: (value) => {
        newJobOtherDraft = value
      }
    },
    newJobOtherFormOpen: {
      get: () => newJobOtherFormOpen,
      set: (value) => {
        newJobOtherFormOpen = value
      }
    },
    newJobPartCatPath: {
      get: () => newJobPartCatPath,
      set: (value) => {
        newJobPartCatPath = value
      }
    },
    newJobPartSearchQuery: {
      get: () => newJobPartSearchQuery,
      set: (value) => {
        newJobPartSearchQuery = value
      }
    },
    newJobShopImportStatus: {
      get: () => newJobShopImportStatus,
      set: (value) => {
        newJobShopImportStatus = value
      }
    },
    partsCatPath: {
      get: () => partsCatPath,
      set: (value) => {
        partsCatPath = value
      }
    },
    partsSearchQuery: {
      get: () => partsSearchQuery,
      set: (value) => {
        partsSearchQuery = value
      }
    },
    pendingDeepLinkParts: {
      get: () => pendingDeepLinkParts,
      set: (value) => {
        pendingDeepLinkParts = value
      }
    },
    pendingDeepLinkShopId: {
      get: () => pendingDeepLinkShopId,
      set: (value) => {
        pendingDeepLinkShopId = value
      }
    },
    pendingNewJobParts: {
      get: () => pendingNewJobParts,
      set: (value) => {
        pendingNewJobParts = value
      }
    },
    pendingNotificationPromptJob: {
      get: () => pendingNotificationPromptJob,
      set: (value) => {
        pendingNotificationPromptJob = value
      }
    },
    prefillBikeColor: {
      get: () => prefillBikeColor,
      set: (value) => {
        prefillBikeColor = value
      }
    },
    prefillCustomerEmail: {
      get: () => prefillCustomerEmail,
      set: (value) => {
        prefillCustomerEmail = value
      }
    },
    prefillCustomerName: {
      get: () => prefillCustomerName,
      set: (value) => {
        prefillCustomerName = value
      }
    },
    prefillCustomerPhone: {
      get: () => prefillCustomerPhone,
      set: (value) => {
        prefillCustomerPhone = value
      }
    },
    prefillDropOff: {
      get: () => prefillDropOff,
      set: (value) => {
        prefillDropOff = value
      }
    },
    prefillDue: {
      get: () => prefillDue,
      set: (value) => {
        prefillDue = value
      }
    },
    prefillMake: {
      get: () => prefillMake,
      set: (value) => {
        prefillMake = value
      }
    },
    prefillModel: {
      get: () => prefillModel,
      set: (value) => {
        prefillModel = value
      }
    },
    prefillNotes: {
      get: () => prefillNotes,
      set: (value) => {
        prefillNotes = value
      }
    },
    prefillStatus: {
      get: () => prefillStatus,
      set: (value) => {
        prefillStatus = value
      }
    },
    prefillTriage: {
      get: () => prefillTriage,
      set: (value) => {
        prefillTriage = value
      }
    },
    preselectedBikeId: {
      get: () => preselectedBikeId,
      set: (value) => {
        preselectedBikeId = value
      }
    },
    preselectedCustomerId: {
      get: () => preselectedCustomerId,
      set: (value) => {
        preselectedCustomerId = value
      }
    },
    remotePublicShops: {
      get: () => remotePublicShops,
      set: (value) => {
        remotePublicShops = value
      }
    },
    shareModalPrintMode: {
      get: () => shareModalPrintMode,
      set: (value) => {
        shareModalPrintMode = value
      }
    },
    shopMenuLoadFor: {
      get: () => shopMenuLoadFor,
      set: (value) => {
        shopMenuLoadFor = value
      }
    },
    showAddBikeForm: {
      get: () => showAddBikeForm,
      set: (value) => {
        showAddBikeForm = value
      }
    },
    showAddCustomerForm: {
      get: () => showAddCustomerForm,
      set: (value) => {
        showAddCustomerForm = value
      }
    },
    showCreateForm: {
      get: () => showCreateForm,
      set: (value) => {
        showCreateForm = value
      }
    },
    showCustomersPanel: {
      get: () => showCustomersPanel,
      set: (value) => {
        showCustomersPanel = value
      }
    },
    showDeskCheckInModal: {
      get: () => showDeskCheckInModal,
      set: (value) => {
        showDeskCheckInModal = value
      }
    },
    showImportForm: {
      get: () => showImportForm,
      set: (value) => {
        showImportForm = value
      }
    },
    showPartsCatalogue: {
      get: () => showPartsCatalogue,
      set: (value) => {
        showPartsCatalogue = value
      }
    },
    showRoleSwitcher: {
      get: () => showRoleSwitcher,
      set: (value) => {
        showRoleSwitcher = value
      }
    },
    showShopPages: {
      get: () => showShopPages,
      set: (value) => {
        showShopPages = value
      }
    },
    statusBannerMsg: {
      get: () => statusBannerMsg,
      set: (value) => {
        statusBannerMsg = value
      }
    },
    statusBannerType: {
      get: () => statusBannerType,
      set: (value) => {
        statusBannerType = value
      }
    },
    syncCreateFormShopContext: {
      get: () => syncCreateFormShopContext,
      set: (value) => {
        syncCreateFormShopContext = value
      }
    },
    unsubPublicShops: {
      get: () => unsubPublicShops,
      set: (value) => {
        unsubPublicShops = value
      }
    },
    visibleBikesLimit: {
      get: () => visibleBikesLimit,
      set: (value) => {
        visibleBikesLimit = value
      }
    },
    visibleJobsLimit: {
      get: () => visibleJobsLimit,
      set: (value) => {
        visibleJobsLimit = value
      }
    },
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

  function render() {
    if (isImportingCustomerQr) {
      wrapper.innerHTML = `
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
      return
    }

    if (!localFirst.hasRole() && customerQrImportError) {
      wrapper.innerHTML = `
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
      wrapper.querySelector('#btn-dismiss-qr-error')?.addEventListener('click', () => {
        customerQrImportError = ''
        render()
      })
      return
    }

    // 1. First-time role check or explicit role switch: Ask if Bike Shop Owner, Mechanic, Receptionist, or Customer
    if (!localFirst.hasRole() || showRoleSwitcher) {
      renderRoleOnboarding(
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
    const allBikes = localFirst.state.bikes || []
    const allJobsAll = localFirst.state.jobs || []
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
    const isBikesCollapsed =
      bikesSectionCollapsed !== null ? bikesSectionCollapsed : allBikes.length > 12
    const allCustomers = showCustomersPanel || showCreateForm ? localFirst.getCustomers() : []
    const customerIndex =
      showCustomersPanel || showCreateForm
        ? buildCustomerIndex(allCustomers, allBikes, allJobsAll)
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

    const isPendingApprovalJob = (job) =>
      Boolean(job && job.booking && !job.booking.selfBooked && job.booking.status === 'pending')
    const matchesSearchAndBike = (job) => {
      if (bikeFilterId && job.bike !== bikeFilterId && job.theBike?.id !== bikeFilterId) {
        return false
      }
      if (isShop && searchQuery.trim()) {
        const q = searchQuery.toLowerCase()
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
        if (!haystack.includes(q)) return false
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
      isShop && filteredPendingJobs.length > 0 && statusFilter === 'PendingApproval'

    const filteredJobs =
      isShop && statusFilter === 'PendingApproval'
        ? []
        : roleVisibleJobs.filter((job) => {
            if (isShop && isPendingApprovalJob(job)) return false
            const st = getStatus(job)
            if (isShop && st !== statusFilter) {
              return false
            }
            return matchesSearchAndBike(job)
          })

    wrapper.classList.toggle('jobs-view-booking-page', Boolean(showCreateForm))

    if (showCreateForm) {
      wrapper.innerHTML = renderCreateJobFormHtml({
        allBikes, allCustomers, displayName, explicitNewBikeForCustomer,
        isCustomer, isShop, newJobCustomerSearchQuery, newJobPartSearchQuery,
        otherWorkshopBikes, prefillBikeColor, prefillCustomerEmail, prefillCustomerName,
        prefillCustomerPhone, prefillDropOff, prefillDue, prefillMake,
        prefillModel, prefillNotes, prefillStatus, prefillTriage,
        preselectedBikeId, selectedBikeForCreate, selectedCustomerBikes, selectedCustomerForCreate,
        statusBannerMsg, statusBannerType
      }).trim()
      bindEvents()
      return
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

    wrapper.innerHTML = renderJobsDashboardHtml({
      backupBannerDismissed, isCustomer, isShop, isShowingJobsList,
      pendingNotificationPromptJob, role, searchQuery, statusBannerMsg,
      statusBannerType, activeDeskCheckInToken, activeShareModalJobId, allBikes,
      allCustomers, allJobsAll, app, bikeById,
      customerDrillPath, customerIndex, customerSearchQuery, deskCheckInKeyReady,
      deskCheckInPrintPlacard, displayName, editingBikeId, editingCustomerId,
      editingPartId, editingShopPageId, expandedBikeHistoryId, expandedCustomerId,
      filteredJobs, filteredPendingJobs, historyCountByBikeId, isBikesCollapsed,
      jobsByBikeId, partsCatPath, partsCatalogue, partsSearchQuery,
      shareModalPrintMode, showAddBikeForm, showAddCustomerForm, showCustomersPanel,
      showDeskCheckInModal, showImportForm, showPartsCatalogue, showPendingSection,
      showShopPages, statusFilter, visibleBikesLimit, visibleJobsLimit
    })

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
  }

  function bindEvents() {
    bindProfileConflictEvents(wrapper, localFirst, (resolved) => {
      helpers.setBanner(
        `Saved chosen shop details (${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}) and synced across devices.`,
        'success'
      )
    })


    bindJobsDashboardEvents(wrapper, ctx)

    bindNewJobFormEvents(wrapper, ctx)

    const searchInput = wrapper.querySelector('#jobs-search-input')
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value
        render()
        const refocused = wrapper.querySelector('#jobs-search-input')
        if (refocused) {
          refocused.focus()
          refocused.setSelectionRange(searchQuery.length, searchQuery.length)
        }
      })
    }

    wrapper.querySelectorAll('[data-action="change-status"]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const jobId = sel.getAttribute('data-job-id')
        localFirst.updateJobStatus(jobId, sel.value)
      })
    })

    bindAwaitingPartsEvents(wrapper, { onChanged: () => render() })

    bindDeskCheckInModalEvents(wrapper, {
      onClose: () => {
        showDeskCheckInModal = false
        deskCheckInPrintPlacard = false
        helpers.syncRouteUrl('/jobs')
        render()
      },
      onTogglePrintPlacard: (val) => {
        deskCheckInPrintPlacard = Boolean(val)
        render()
      },
      onRotateToken: () => {
        activeDeskCheckInToken = rotateActiveDeskToken(activeDeskCheckInToken)
        deskCheckInPrintPlacard = false
        render()
      }
    })

    bindShareModalEvents(wrapper, {
      getActiveShareModalJobId: () => activeShareModalJobId,
      onClose: () => {
        activeShareModalJobId = null
        shareModalPrintMode = null
        showDeskCheckInModal = false
        deskCheckInPrintPlacard = false
        render()
      },
      onSetPrintMode: (mode) => {
        shareModalPrintMode = mode || null
        render()
      }
    })
  }

  helpers.handleUrlShareImport()
  render()

  const safeBackgroundRender = () => {
    if (isPointerActiveInWrapper) {
      pendingBackgroundRender = true
      return
    }
    const draftValues = new Map()
    const activeId =
      typeof document !== 'undefined' &&
      document.activeElement &&
      wrapper.contains(document.activeElement)
        ? document.activeElement.id
        : ''
    wrapper
      .querySelectorAll(
        '[data-testid="pending-approval-section"] input[id], [data-testid="create-job-panel"] input[id], [data-testid="create-job-panel"] textarea[id]'
      )
      .forEach((el) => {
        if (el.id && (el.value || el.id === activeId)) {
          draftValues.set(el.id, el.value)
        }
      })
    render()
    draftValues.forEach((val, id) => {
      const nextEl = wrapper.querySelector(`#${CSS.escape ? CSS.escape(id) : id}`)
      if (nextEl && 'value' in nextEl && nextEl.value !== val) {
        nextEl.value = val
      }
      if (nextEl && id === activeId && typeof nextEl.focus === 'function') {
        nextEl.focus()
      }
    })
  }

  const unsub = localFirst.subscribe((detail) => {
    if (detail && detail.type === 'job_message_notification' && detail.notification) {
      const n = detail.notification
      statusBannerMsg = `New message on "${n.jobName}" from ${n.senderName}: ${n.text}`
      statusBannerType = 'info'
    }
    if (detail && detail.type === 'booking_decision_notification' && detail.booking) {
      const b = detail.booking
      if (b.status === 'accepted') {
        statusBannerMsg = `Accepted by ${b.shopName || 'Bike Shop'}! Confirmed drop-off time: ${b.shopConfirmedTime || b.customerDropOffTime || 'Confirmed'}.`
        statusBannerType = 'success'
      } else if (b.status === 'rejected') {
        statusBannerMsg = `Rejected by ${b.shopName || 'Bike Shop'}. Reason: ${b.rejectionReason || 'No reason given'}`
        statusBannerType = 'error'
      }
      safeBackgroundRender()
      return
    }
    if (showCreateForm && localFirst.state.role === 'customer') {
      const nextSelectedShopId = localFirst.getSelectedShopId()
      if (nextSelectedShopId !== lastObservedSelectedShopId) {
        const hadPreviousShop = Boolean(lastObservedSelectedShopId)
        lastObservedSelectedShopId = nextSelectedShopId
        newJobShopImportStatus = ''
        shopMenuLoadFor = ''
        if (hadPreviousShop) {
          pendingNewJobParts = []
          pendingDeepLinkParts = []
          newJobMaxPriceValue = '45'
          newJobOtherFormOpen = false
          newJobOtherDraft = emptyOtherDraft()
        }
        if (typeof syncCreateFormShopContext === 'function') {
          syncCreateFormShopContext()
        }
      }
    }
    if (detail && detail.type === 'sync_error') {
      statusBannerMsg = detail.message || formatUserError(detail.error, { kind: 'channel' })
      statusBannerType = 'error'
      safeBackgroundRender()
      return
    }
    if (detail && detail.type === 'shop_verification' && showCreateForm) {
      const searchEl = wrapper.querySelector('#new-job-part-search')
      if (searchEl) searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    const handleMatchedDeskClaim = (claimedJob) => {
      if (!claimedJob || !claimedJob.id) return false
      const claimedToken = String(claimedJob.booking?.deskToken || '').trim()
      if (!claimedToken) return false
      const wasActiveToken = Boolean(activeDeskCheckInToken && claimedToken === activeDeskCheckInToken)
      if (wasActiveToken) {
        activeDeskCheckInToken = rotateActiveDeskToken(claimedToken)
      }
      if (showDeskCheckInModal && wasActiveToken) {
        showDeskCheckInModal = false
        deskCheckInPrintPlacard = false
        render()
        if (navigateApp(app, `/jobs/${encodeURIComponent(claimedJob.id)}`)) {
          return true
        }
      }
      return false
    }

    if (detail && detail.type === 'incoming_booking' && detail.job) {
      const incoming = detail.job
      if (incoming.booking?.walkInCheckIn && handleMatchedDeskClaim(incoming)) {
        return
      }
      const who = incoming.customer?.name || 'Walk-in customer'
      const bikeLbl = incoming.name || 'a bike'
      statusBannerMsg = incoming.booking?.walkInCheckIn
        ? `Walk-in check-in at desk: ${who} (${bikeLbl}) — click Fill Out to add bike details!`
        : `New booking request from ${who} (${bikeLbl}) — waiting in Pending Approval!`
      statusBannerType = incoming.booking?.walkInCheckIn ? 'success' : 'info'
      safeBackgroundRender()
      return
    }
    if (
      showDeskCheckInModal &&
      activeDeskCheckInToken &&
      detail &&
      (detail.type === 'multi_device_sync' || detail.type === 'apply')
    ) {
      const syncedClaim = (localFirst.state.jobs || []).find(
        (j) => j && j.booking?.deskToken === activeDeskCheckInToken
      )
      if (syncedClaim && handleMatchedDeskClaim(syncedClaim)) {
        return
      }
    }
    if (
      detail &&
      (detail.type === 'booking_request_sent' || detail.type === 'booking_request_queued')
    ) {
      if (!showCreateForm) {
        safeBackgroundRender()
      }
      return
    }
    if (detail && detail.type === 'role') {
      helpers.ensurePublicShopsSubscription()
      helpers.ensureShopBookingInboxSubscription()
    }
    if (
      detail &&
      (detail.type === 'multi_device_sync' || detail.type === 'public_shop_published')
    ) {
      helpers.ensureShopBookingInboxSubscription()
    }
    const isSyncEvent = detail && (detail.type === 'multi_device_sync' || detail.type === 'apply')
    if (
      isSyncEvent &&
      statusBannerMsg.includes('waiting in Pending Approval') &&
      localFirst.getPendingApprovalBookings().length === 0
    ) {
      statusBannerMsg = ''
    }
    const isTypingInPartsForm =
      showPartsCatalogue &&
      (Boolean(editingPartId) ||
        Boolean(wrapper.querySelector('#cat-part-title')?.value.trim()))
    const isTypingInCustomersForm =
      showCustomersPanel &&
      (showAddCustomerForm || Boolean(editingCustomerId) || Boolean(customerSearchQuery.trim()))
    if (
      !showRoleSwitcher &&
      !isInShopOwnerSetup &&
      !showCreateForm &&
      !showImportForm &&
      !showAddBikeForm &&
      !showShopPages &&
      !activeShareModalJobId &&
      !showDeskCheckInModal &&
      !isTypingInCustomersForm &&
      (!showPartsCatalogue || (isSyncEvent && !isTypingInPartsForm))
    ) {
      safeBackgroundRender()
    }
  })

  helpers.ensurePublicShopsSubscription()
  helpers.ensureShopBookingInboxSubscription()

  return () => {
    destroyed = true
    unsub()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
    if (pointerResetTimer) {
      clearTimeout(pointerResetTimer)
      pointerResetTimer = null
    }
    wrapper.removeEventListener('pointerdown', onPointerDownInWrapper, true)
    wrapper.removeEventListener('mousedown', onPointerDownInWrapper, true)
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerup', onPointerRelease, true)
      window.removeEventListener('mouseup', onPointerRelease, true)
      window.removeEventListener('pointercancel', onPointerRelease, true)
    }
  }
}
