import localFirst, {
  STATUSES,
  IN_SHOP_STATUSES,
  getStatus,
  getJobPricingBreakdown
} from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import {
  filterPartsList,
  renderGroupedPartResultsHtml,
  bindPartPickerNavigation,
  getPartQtyMap
} from '../partPicker.js'
import { renderSafeMarkdown } from '../markdown.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatUserError } from '../core/errorMessages.js'
import { primeFreewheelAudio } from '../core/freewheelSound.js'
import {
  formatMoney,
  escapeAttr,
  escapeHtml,
  calcPrice,
  roleLabelFor,
  roleIconFor,
  slugToShopId,
  checkURLHashForDeviceSync,
  triggerFileDownload,
  renderPartPickerRowHtml,
  preserveEmulatorQuery,
  navigateApp,
  verifySignOffBadges,
  parseNewJobDraftFromHash,
  writeNewJobDraftToUrlHash
} from './viewUtils.js'
import { renderShareModalHtml, bindShareModalEvents } from './jobs/ShareModal.js'
import {
  renderOptionalDashboardBannersHtml,
  BOOKING_TRIAGE_ITEMS
} from './jobs/RoleExtrasPanel.js'
import {
  renderDeskCheckInModalHtml,
  bindDeskCheckInModalEvents,
  getOrCreateActiveDeskToken,
  rotateActiveDeskToken,
  isDeskTokenClaimed
} from './jobs/DeskCheckInModal.js'
import {
  renderPendingBookingsSectionHtml,
  bindPendingBookingsEvents
} from './jobs/PendingBookingsPanel.js'
import {
  renderPartsCatalogueHtml,
  bindPartsCatalogueEvents
} from './jobs/PartsCataloguePanel.js'
import { renderShopPagesPanelHtml, bindShopPagesEvents } from './jobs/PagesManagerPanel.js'
import {
  renderAddBikePanelHtml,
  renderBikesListSectionHtml,
  bindBikesPanelEvents
} from './jobs/BikesPanel.js'
import {
  DEFAULT_VISIBLE_CUSTOMERS_LIMIT,
  buildCustomerIndex,
  renderCustomersPanelHtml,
  bindCustomersPanelEvents,
  filterCustomersList
} from './jobs/CustomersPanel.js'

export { renderRoleOnboarding }

function parseShareHashOrQuery() {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash || ''
  const search = window.location.search || ''

  if (hash.startsWith('#share-invite?') || hash.startsWith('#share?')) {
    const isInvite = hash.startsWith('#share-invite?')
    const qStr = hash.substring(hash.indexOf('?') + 1)
    const params = new URLSearchParams(qStr)
    const docId = params.get('col') || params.get('docId') || params.get('id')
    if (docId) {
      return {
        isInvite,
        docId,
        token: params.get('token') || '',
        password: params.get('pwd') || params.get('password') || '',
        editorSecret: params.get('ed') || '',
        readOnly: params.get('ro') === '1' && params.get('editor') !== '1',
        chat: params.get('chat') === '1'
      }
    }
  }

  if (search) {
    const params = new URLSearchParams(search)
    const docId = params.get('share') || params.get('col')
    if (docId) {
      return {
        isInvite: Boolean(params.get('token')),
        docId,
        token: params.get('token') || '',
        password: params.get('pwd') || params.get('password') || '',
        editorSecret: params.get('ed') || '',
        readOnly: params.get('ro') === '1' && params.get('editor') !== '1',
        chat: params.get('chat') === '1'
      }
    }
  }
  return null
}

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

  let statusFilter = 'All'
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
    if (custBikes.length > 0) preselectedBikeId = custBikes[0].id
  }
  let newJobCustomerSearchQuery = ''
  let showCustomersPanel = false
  let customerSearchQuery = ''
  let visibleCustomersLimit = DEFAULT_VISIBLE_CUSTOMERS_LIMIT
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
      ? initialUrlDraft.parts.map((p) => ({
          partId: p.partId,
          num: Math.max(1, parseInt(p.num || 1, 10) || 1)
        }))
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
  let newJobMaxPriceValue = '45'
  let remotePublicShops = []
  let newJobShopImportStatus = ''
  let lastObservedSelectedShopId = localFirst.getSelectedShopId()
  let shopMenuLoadFor = ''
  let syncCreateFormShopContext = null
  const quickPartSearchByJobId = {}
  const quickPartCatPathByJobId = {}
  let showAddBikeForm = false
  let showPartsCatalogue = initialRouteSection === 'parts'
  let showShopPages = initialRouteSection === 'pages'
  let editingShopPageId =
    initialRouteSection === 'pages' ? (initialQuery.edit || '').trim() || null : null
  let partsSearchQuery = ''
  let partsCatPath = ''
  let editingBikeId = null
  let editingPartId = null
  let editingJobId = null
  let expandedBikeHistoryId = null
  let expandedJobPartsLabourId = null
  let showImportForm = false
  let showRoleSwitcher = false
  let isInShopOwnerSetup = false
  let activeShareModalJobId = null
  let showDeskCheckInModal = false
  let deskCheckInPrintPlacard = false
  let deskCheckInKeyReady = false
  let activeDeskCheckInToken = ''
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

  function ensurePublicShopsSubscription() {
    if (unsubPublicShops) return
    if (
      localFirst.state?.role === 'customer' &&
      app &&
      typeof app.getPublicShops === 'function'
    ) {
      unsubPublicShops = app.getPublicShops((shops) => {
        remotePublicShops = Array.isArray(shops) ? shops : []
        localFirst.maybeAutoSelectDefaultShop(remotePublicShops).catch(() => {})
        if (
          showCreateForm &&
          localFirst.state.role === 'customer' &&
          typeof syncCreateFormShopContext === 'function'
        ) {
          syncCreateFormShopContext()
        }
      })
    }
  }

  function ensureShopBookingInboxSubscription() {
    if (typeof localFirst.canManageCustomers === 'function' && localFirst.canManageCustomers()) {
      primeFreewheelAudio()
      if (typeof localFirst.startShopBookingInboxListener === 'function') {
        localFirst.startShopBookingInboxListener().catch(() => {})
      }
    } else if (typeof localFirst.stopShopBookingInboxListener === 'function') {
      localFirst.stopShopBookingInboxListener()
    }
  }

  function navigateToNotificationsPage(jobObj = null) {
    const targetUrl = jobObj && jobObj.id ? `/notifications?job=${encodeURIComponent(jobObj.id)}` : '/notifications'
    const fullUrl = preserveEmulatorQuery(targetUrl)
    const usedRouter = navigateApp(app, fullUrl, { allowLocationFallback: false })
    if (
      !usedRouter &&
      typeof window !== 'undefined' &&
      window.location &&
      typeof window.history?.pushState === 'function'
    ) {
      window.history.pushState({}, '', fullUrl)
    }
    return usedRouter
  }

  function syncRouteUrl(targetPath) {
    if (
      !app ||
      !app.router ||
      typeof window === 'undefined' ||
      !window.history ||
      typeof window.history.pushState !== 'function'
    ) {
      return
    }
    const cleanTarget = String(targetPath || '/jobs').replace(/\/+$/, '') || '/'
    const curPath = (window.location.pathname || '/').replace(/\/+$/, '') || '/'
    if (curPath === cleanTarget) return
    window.history.pushState({}, '', preserveEmulatorQuery(cleanTarget))
    if (app.route) {
      app.route.path = cleanTarget
    }
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: { path: cleanTarget } }))
    }
  }

  function resetNewJobFormState({ clearHash = true } = {}) {
    preselectedBikeId = ''
    preselectedCustomerId = ''
    newJobCustomerSearchQuery = ''
    prefillMake = ''
    prefillModel = ''
    prefillCustomerName = ''
    prefillCustomerPhone = ''
    prefillCustomerEmail = ''
    prefillBikeColor = ''
    prefillDue = ''
    prefillStatus = ''
    prefillDropOff = ''
    prefillNotes = ''
    prefillTriage = []
    pendingNewJobParts = []
    pendingDeepLinkParts = []
    newJobPartSearchQuery = ''
    newJobPartCatPath = ''
    newJobMaxPriceValue = '45'
    if (clearHash) {
      writeNewJobDraftToUrlHash(null)
    }
  }

  function applyPendingDeepLinkParts() {
    if (pendingDeepLinkParts.length === 0) return
    const selectable = localFirst.getSelectablePartsForRole()
    const isStaff = localFirst.state?.role && localFirst.state.role !== 'customer'
    const remaining = []
    pendingDeepLinkParts.forEach((entry) => {
      const pid = typeof entry === 'string' ? entry : entry?.partId
      const qty = Math.max(1, parseInt(entry?.num || 1, 10) || 1)
      if (!pid) return
      const catPart =
        (Array.isArray(selectable) ? selectable.find((p) => p && p.id === pid) : null) ||
        (isStaff ? localFirst.getPart(pid) : null)
      if (!catPart) {
        remaining.push({ partId: pid, num: qty })
        return
      }
      const existing = pendingNewJobParts.find((item) => item.partId === catPart.id)
      if (existing) {
        existing.num = qty
      } else {
        pendingNewJobParts.push({
          partId: catPart.id,
          title: catPart.title,
          make: catPart.make || '',
          jobDescription: catPart.jobDescription || catPart.content || '',
          itemPrice: +catPart.itemPrice || 0,
          labourPrice: +catPart.labourPrice || 0,
          num: qty
        })
      }
    })
    pendingDeepLinkParts = remaining
  }

  function activateDeepLinkedShop(targetShop) {
    if (!targetShop) return
    const existingPk =
      localFirst.getSelectedShopId() === targetShop ? localFirst.getSelectedShopPublicKey() : ''
    localFirst.setSelectedShop(targetShop, existingPk)
    if (typeof localFirst.importPublicPartsForShop === 'function') {
      localFirst
        .importPublicPartsForShop(targetShop)
        .then(() => {
          applyPendingDeepLinkParts()
          if (!wrapper.isConnected) return
          if (showCreateForm && typeof syncCreateFormShopContext === 'function') {
            syncCreateFormShopContext()
          } else {
            render()
          }
        })
        .catch(() => {})
    }
  }

  if (pendingDeepLinkShopId) {
    if (localFirst.hasRole()) {
      activateDeepLinkedShop(pendingDeepLinkShopId)
      pendingDeepLinkShopId = ''
    } else {
      // Still mark the shop as selected immediately so the persistent footer informs the visitor
      localFirst.setSelectedShop(pendingDeepLinkShopId)
    }
  }
  applyPendingDeepLinkParts()

  function setBanner(msg, type = 'info') {
    statusBannerMsg = msg
    statusBannerType = type
    render()
  }

  function getMergedAvailableShopsForCustomer() {
    const base = localFirst.getAvailableShops()
    const byId = new Map(base.map((s) => [s.shopId, { ...s }]))
    ;(remotePublicShops || []).forEach((b) => {
      if (!b || !b.shopId) return
      const existing = byId.get(b.shopId)
      byId.set(b.shopId, {
        shopId: b.shopId,
        shopName: b.shopName || existing?.shopName || b.shopId,
        geohash: b.geohash || existing?.geohash || '',
        openingHours: b.openingHours || existing?.openingHours || '',
        phone: b.phone || existing?.phone || '',
        publicKey: b.ownerPublicKey || b.publicKey || existing?.publicKey || '',
        bookingEncryptionPublicKey:
          b.bookingEncryptionPublicKey || existing?.bookingEncryptionPublicKey || '',
        publicPartCount: Array.isArray(b.publicParts) ? b.publicParts.length : 0,
        _bundle: b
      })
    })
    return Array.from(byId.values())
      .filter((s) => localFirst.isShopEligibleForPublicMap(s))
      .sort((a, b) =>
        String(a.shopName || a.shopId).localeCompare(String(b.shopName || b.shopId))
      )
  }

  function handleUrlShareImport() {
    const syncPairPromise = checkURLHashForDeviceSync()
    if (syncPairPromise && typeof syncPairPromise.then === 'function') {
      syncPairPromise
        .then((res) => {
          if (res) {
            setBanner(
              `Device connected. Sync is ready (Channel ${res.code}).`,
              'success'
            )
          }
        })
        .catch((err) => {
          setBanner(formatUserError(err, { kind: 'pairing' }), 'error')
        })
      return
    }

    const shareInfo = parseShareHashOrQuery()
    if (!shareInfo || !shareInfo.docId) return

    const { isInvite, docId, token, password, editorSecret, readOnly, chat } = shareInfo
    const isCustomerTrackingQrScan = Boolean(readOnly && !isInvite && password)
    const wasFreshDevice = !localFirst.hasRole()
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState(
        {},
        '',
        `${window.location.pathname}${window.location.search || ''}`
      )
    }

    const importJob = (pwdToUse) => {
      if (!pwdToUse) {
        showImportForm = true
        setBanner(`Enter the share key/password to unlock shared job ${docId}.`, 'info')
        return
      }
      if (wasFreshDevice && isCustomerTrackingQrScan) {
        isImportingCustomerQr = true
        customerQrImportError = ''
      }
      setBanner('Loading shared job...', 'info')
      const preStep =
        isInvite && token
          ? localFirst.SyncTargets.Firestore.redeemShareInviteToken(docId, token)
          : !readOnly && editorSecret
            ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId, pwdToUse, {
                mode: 'editor',
                editorSecret
              })
            : chat
              ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId, pwdToUse, {
                  mode: 'chat'
                })
              : Promise.resolve()

      preStep
        .then(() =>
          localFirst.SyncTargets.Firestore.downloadPerHabitBackup(docId, pwdToUse, {
            readOnly: isInvite ? false : readOnly
          })
        )
        .then((decryptedJob) => {
          if (!decryptedJob) throw new Error('Could not load shared job')
          if (!localFirst.hasRole() && isCustomerTrackingQrScan) {
            const custDisplayName =
              String(decryptedJob.customer?.name || '').trim() || 'Cyclist'
            localFirst.setRole('customer', { displayName: custDisplayName })
            if (app) {
              app.user = {
                uid: localFirst.CLIENT_ID,
                role: 'customer',
                displayName: custDisplayName
              }
            }
          }
          return localFirst.saveJob(decryptedJob).then(() => {
            localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
            isImportingCustomerQr = false
            customerQrImportError = ''
            if (isCustomerTrackingQrScan && app && app.router && typeof app.router.replace === 'function') {
              const qs =
                typeof window !== 'undefined' && window.location ? window.location.search || '' : ''
              app.router.replace(`/jobs/${encodeURIComponent(decryptedJob.id)}${qs}`)
              return
            }
            setBanner(
              `Shared job "${decryptedJob.name}" verified & saved locally!`,
              'success'
            )
          })
        })
        .catch((err) => {
          const friendly = formatUserError(err, { kind: 'shared_job' })
          if (isImportingCustomerQr) {
            isImportingCustomerQr = false
            customerQrImportError = friendly
            render()
            return
          }
          setBanner(friendly, 'error')
        })
    }

    importJob(password)
  }

  function importSharedLinkOrCode(rawInput, explicitPwd = '', asReadOnly = undefined) {
    const trimmed = (rawInput || '').trim()
    if (!trimmed) return

    let docId = trimmed
    let pwd = explicitPwd.trim()
    let token = ''
    let editorSecret = ''
    let readOnly =
      asReadOnly !== undefined ? asReadOnly : localFirst.state.role === 'customer'
    let chat = true

    if (trimmed.includes('#share') || trimmed.includes('?')) {
      const qIdx = trimmed.indexOf('?')
      if (qIdx !== -1) {
        const params = new URLSearchParams(trimmed.substring(qIdx + 1))
        docId = params.get('col') || params.get('docId') || params.get('share') || docId
        pwd = params.get('pwd') || params.get('password') || pwd
        token = params.get('token') || ''
        editorSecret = params.get('ed') || ''
        if (params.get('editor') === '1' || token) readOnly = false
        else if (params.get('ro') === '1') readOnly = true
      }
    } else if (trimmed.includes(':')) {
      const [idPart, pwdPart] = trimmed.split(':')
      docId = idPart.trim()
      if (!pwd && pwdPart) pwd = pwdPart.trim()
    }

    if (!docId || !pwd) {
      setBanner(
        'Please provide both the Share ID and Share Key (or paste a full share link).',
        'error'
      )
      return
    }

    setBanner('Loading shared job...', 'info')
    const preStep = token
      ? localFirst.SyncTargets.Firestore.redeemShareInviteToken(docId, token)
      : !readOnly && editorSecret
        ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId, pwd, {
            mode: 'editor',
            editorSecret
          })
        : chat
          ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId, pwd, {
              mode: 'chat'
            })
          : Promise.resolve()

    preStep
      .then(() =>
        localFirst.SyncTargets.Firestore.downloadPerHabitBackup(docId, pwd, { readOnly })
      )
      .then((decryptedJob) => {
        if (!decryptedJob) throw new Error('Shared job not found')
        return localFirst.saveJob(decryptedJob).then(() => {
          localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
          showImportForm = false
          setBanner(`Verified and imported shared job "${decryptedJob.name}"!`, 'success')
        })
      })
      .catch((err) => {
        setBanner(formatUserError(err, { kind: 'shared_job' }), 'error')
      })
  }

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
            activateDeepLinkedShop(targetShop)
          }
          applyPendingDeepLinkParts()
          handleUrlShareImport()
          render()
        },
        {
          canCancel: localFirst.hasRole(),
          onCancel: () => {
            showRoleSwitcher = false
            isInShopOwnerSetup = false
            render()
          },
          onShopSetupChange: (inSetup) => {
            isInShopOwnerSetup = Boolean(inSetup)
          }
        }
      )
      return
    }

    const role = localFirst.state.role
    const isShop = role === 'shop'
    const isMechanic = role === 'mechanic'
    const isReceptionist = role === 'receptionist'
    const isCustomer = role === 'customer'

    const roleLabel = roleLabelFor(role)
    const roleIcon = roleIconFor(role)
    const displayName = localFirst.state.profile?.displayName || roleLabel

    // Role-based jobs list:
    // - Bike Shop Owner ('shop'): full list of jobs with status tabs & search
    // - Mechanic ('mechanic'): ONLY the To-Do list (status === 'ToDo')
    // - Receptionist ('receptionist'): ONLY bikes currently in the shop (finished 'Ready' first, plus 'AwaitingCustomer', 'AwaitingParts', 'ToDo', 'Booked'; excludes 'Collected' & 'filed')
    // - Customer ('customer'): ONLY their own jobs (no shop filter lists)
    const roleVisibleJobs = localFirst.getVisibleJobsForRole(role)
    const receptionistSummary = isReceptionist ? localFirst.getReceptionistInShopSummary() : null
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
        ? buildCustomerIndex(allCustomers, allBikes, showCustomersPanel ? allJobsAll : [])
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
      if ((isShop || isReceptionist) && searchQuery.trim()) {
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

    const allPendingApprovalJobs =
      isShop || isReceptionist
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
      (isShop || isReceptionist) &&
      filteredPendingJobs.length > 0 &&
      (statusFilter === 'All' || statusFilter === 'PendingApproval')

    const filteredJobs =
      (isShop || isReceptionist) && statusFilter === 'PendingApproval'
        ? []
        : roleVisibleJobs.filter((job) => {
            if ((isShop || isReceptionist) && isPendingApprovalJob(job)) return false
            const st = getStatus(job)
            if ((isShop || isReceptionist) && statusFilter !== 'All' && st !== statusFilter) {
              return false
            }
            return matchesSearchAndBike(job)
          })

    wrapper.classList.toggle('jobs-view-booking-page', Boolean(showCreateForm))

    if (showCreateForm) {
      wrapper.innerHTML = `
        ${
          statusBannerMsg
            ? `<div class="status-banner status-banner-${statusBannerType}" data-testid="status-banner" style="margin-bottom: 10px;">
                <span>${statusBannerMsg}</span>
                <button type="button" id="btn-dismiss-banner" class="btn btn-text btn-sm">&times;</button>
              </div>`
            : ''
        }
        <div class="card edit-card jobs-panel booking-page-card" data-testid="create-job-panel">
          <div class="card-text">
            ${
              isCustomer
                ? `<div id="new-job-shop-context" data-testid="new-job-shop-context"></div>`
                : ''
            }
            ${
              isShop || isReceptionist
                ? `
              <div class="reception-customer-picker" data-testid="reception-customer-picker">
                ${
                  selectedCustomerForCreate
                    ? `
                  <div class="selected-customer-chip" data-testid="selected-customer-chip">
                    <div>
                      <strong>Returning Customer:</strong> ${escapeHtml(selectedCustomerForCreate.name || selectedCustomerForCreate.phone || selectedCustomerForCreate.email || 'Customer')}
                      ${selectedCustomerForCreate.phone ? `<span class="local-badge">&#128222; ${escapeHtml(selectedCustomerForCreate.phone)}</span>` : ''}
                      ${selectedCustomerForCreate.email ? `<span class="local-badge">&#9993; ${escapeHtml(selectedCustomerForCreate.email)}</span>` : ''}
                    </div>
                    <button type="button" id="btn-clear-selected-customer" class="btn btn-secondary btn-sm" data-testid="btn-new-customer-inline">
                      + New / Different Customer
                    </button>
                  </div>
                `
                    : ''
                }
                ${
                  allCustomers.length > 0
                    ? `
                  <label class="form-field" style="margin-bottom: 6px;">
                    <span>Find a customer</span>
                    <input
                      type="search"
                      id="new-job-customer-search"
                      data-testid="new-job-customer-search"
                      placeholder="Search name, phone, email, or bike..."
                      value="${escapeAttr(newJobCustomerSearchQuery)}"
                    />
                  </label>
                  <div id="new-job-customer-results" class="customer-picker-results" data-testid="new-job-customer-results"></div>
                `
                    : ''
                }
              </div>

              <div class="form-row-3" data-testid="receptionist-top-customer-fields">
                <label class="form-field">
                  <span>${isCustomer ? 'Your Name' : 'Customer Name'}</span>
                  <input type="text" id="new-customer-name" placeholder="Name" value="${escapeAttr(
                    prefillCustomerName ||
                      selectedCustomerForCreate?.name ||
                      selectedBikeForCreate?.customer?.name ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>Phone Number</span>
                  <input type="tel" id="new-customer-phone" placeholder="Phone number" value="${escapeAttr(
                    prefillCustomerPhone ||
                      selectedCustomerForCreate?.phone ||
                      selectedBikeForCreate?.phone ||
                      selectedBikeForCreate?.customer?.phone ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>Email (optional)</span>
                  <input type="email" id="new-customer-email" placeholder="Email (optional)" value="${escapeAttr(
                    prefillCustomerEmail ||
                      selectedCustomerForCreate?.email ||
                      selectedBikeForCreate?.customer?.email ||
                      ''
                  )}" />
                </label>
              </div>
            `
                : ''
            }
            ${
              allBikes.length > 0
                ? `
              <label class="form-field">
                <span>${
                  selectedCustomerForCreate
                    ? `Choose ${escapeHtml(selectedCustomerForCreate.name || 'Customer')}'s Saved Bike or Add New`
                    : 'Reuse a Saved Bike or Create a New Bike'
                }</span>
                <select id="new-job-bike-select" class="form-select" data-testid="new-job-bike-select">
                  <option value="">+ Create a New Bike${selectedCustomerForCreate?.name ? ` for ${escapeHtml(selectedCustomerForCreate.name)}` : ''}</option>
                  ${
                    selectedCustomerForCreate && selectedCustomerBikes.length > 0
                      ? `
                    <optgroup label="${escapeAttr(selectedCustomerForCreate.name || 'Customer')}'s Bikes">
                      ${selectedCustomerBikes
                        .map(
                          (b) => `
                          <option value="${escapeAttr(b.id)}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                            ${escapeHtml(`${b.make || ''} ${b.model || ''}`.trim() || 'Bike')}
                          </option>
                        `
                        )
                        .join('')}
                    </optgroup>
                  `
                      : ''
                  }
                  ${
                    otherWorkshopBikes.length > 0
                      ? selectedCustomerForCreate && selectedCustomerBikes.length > 0
                        ? `
                      <optgroup label="Other Workshop Bikes">
                        ${otherWorkshopBikes
                          .map(
                            (b) => `
                            <option value="${escapeAttr(b.id)}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                              ${escapeHtml(`${b.make || ''} ${b.model || ''}`.trim() || 'Bike')} ${b.customer?.name ? `(${escapeHtml(b.customer.name)})` : ''}
                            </option>
                          `
                          )
                          .join('')}
                      </optgroup>
                    `
                        : otherWorkshopBikes
                            .map(
                              (b) => `
                              <option value="${escapeAttr(b.id)}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                                ${escapeHtml(`${b.make || ''} ${b.model || ''}`.trim() || 'Bike')} ${b.customer?.name ? `(${escapeHtml(b.customer.name)})` : ''}
                              </option>
                            `
                            )
                            .join('')
                      : ''
                  }
                </select>
              </label>
            `
                : ''
            }

            <div class="form-row-2">
              <label class="form-field">
                <span>Bike Make</span>
                <input type="text" id="new-bike-make" placeholder="e.g. Brompton, Trek" value="${escapeAttr(
                  prefillMake || (selectedBikeForCreate ? selectedBikeForCreate.make : '')
                )}" />
              </label>
              <label class="form-field">
                <span>Bike Model</span>
                <input type="text" id="new-bike-model" placeholder="e.g. C Line, Domane" value="${escapeAttr(
                  prefillModel || (selectedBikeForCreate ? selectedBikeForCreate.model : '')
                )}" />
              </label>
            </div>

            ${
              !isShop && !isReceptionist
                ? `
              <div class="form-row-3">
                <label class="form-field">
                  <span>${isCustomer ? 'Your Name' : 'Customer Name'}</span>
                  <input type="text" id="new-customer-name" placeholder="Name" value="${escapeAttr(
                    prefillCustomerName ||
                      selectedBikeForCreate?.customer?.name ||
                      (isCustomer ? displayName : '')
                  )}" />
                </label>
                <label class="form-field">
                  <span>Phone</span>
                  <input type="tel" id="new-customer-phone" placeholder="Phone number" value="${escapeAttr(
                    prefillCustomerPhone ||
                      selectedBikeForCreate?.phone ||
                      selectedBikeForCreate?.customer?.phone ||
                      ''
                  )}" />
                </label>
                <label class="form-field">
                  <span>Email (optional)</span>
                  <input type="email" id="new-customer-email" placeholder="Email (optional)" value="${escapeAttr(
                    prefillCustomerEmail || selectedBikeForCreate?.customer?.email || ''
                  )}" />
                </label>
              </div>
            `
                : ''
            }

            <div class="form-row-3">
              <label class="form-field">
                <span>Bike Colour</span>
                <input type="color" id="new-bike-color" value="${escapeAttr(
                  prefillBikeColor || selectedBikeForCreate?.color || '#33B679'
                )}" />
              </label>
              <label class="form-field">
                <span>Due Date</span>
                <input type="date" id="new-job-due" value="${escapeAttr(
                  prefillDue || localFirst.getTodayKey()
                )}" />
              </label>
              <label class="form-field">
                <span>Initial Status</span>
                <select id="new-job-status" class="form-select">
                  ${STATUSES.map(
                    (st) =>
                      `<option value="${st}" ${(prefillStatus || 'Booked') === st ? 'selected' : ''}>${st}</option>`
                  ).join('')}
                </select>
              </label>
            </div>

            <label class="form-field" style="margin-bottom: 10px;">
              <span>${isCustomer ? 'Preferred drop-off time' : 'Drop-off time (optional)'}</span>
              <input
                type="text"
                id="new-job-dropoff-time"
                data-testid="new-job-dropoff-time"
                placeholder="e.g. Tomorrow at 9:30"
                value="${escapeAttr(prefillDropOff)}"
              />
            </label>

            <div class="part-picker-box" data-testid="new-job-part-picker">
              <label class="form-field" style="margin-bottom: 6px;">
                <span>Add parts from the shop</span>
                <input
                  type="search"
                  id="new-job-part-search"
                  data-testid="new-job-part-search"
                  placeholder="Search parts, makes, or categories..."
                  value="${escapeAttr(newJobPartSearchQuery)}"
                />
              </label>
              <div id="new-job-part-results" class="part-picker-results" data-testid="new-job-part-results"></div>
              <div id="new-job-staged-parts" class="staged-parts-list" data-testid="new-job-staged-parts"></div>
            </div>

            <label class="form-field">
              <span>Problem notes</span>
              <textarea id="new-job-notes" rows="3" placeholder="e.g. Slipping gears, rear brake cable...">${escapeAttr(prefillNotes)}</textarea>
            </label>
            ${
              localFirst.isFeatureEnabled('shopBookingTriage')
                ? `
              <div data-testid="booking-triage-section" style="margin-top: 8px; padding: 10px; border: 1px solid var(--border-dark); border-radius: 8px;">
                <div style="font-weight:600; font-size:0.88rem; margin-bottom:6px;">&#128221; Quick Equipment Triage</div>
                <div style="display:flex; flex-wrap:wrap; gap:10px;">
                  ${BOOKING_TRIAGE_ITEMS.map(
                    (item) => `
                    <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.86rem; cursor:pointer;">
                      <input type="checkbox" data-booking-triage-id="${escapeAttr(item.id)}" data-booking-triage-label="${escapeAttr(item.label)}" data-testid="chk-triage-${escapeAttr(item.id)}" ${prefillTriage.includes(item.id) ? 'checked' : ''} />
                      <span>${escapeHtml(item.label)}</span>
                    </label>
                  `
                  ).join('')}
                </div>
              </div>
            `
                : ''
            }
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-create" class="btn btn-secondary">Cancel</button>
            ${
              isShop || isReceptionist
                ? `
              <button type="button" id="btn-save-job" class="btn btn-secondary" data-testid="btn-save-new-job">Save Job</button>
              <button type="button" id="btn-book-in-qr" class="btn btn-primary" data-testid="btn-book-in-qr">Book In &amp; Show Tracking QR</button>
            `
                : `
              <button type="button" id="btn-save-job" class="btn btn-primary" data-testid="btn-save-new-job">${
                isCustomer && localFirst.getSelectedShopId()
                  ? 'Send Booking Request'
                  : 'Save Job'
              }</button>
            `
            }
          </div>
        </div>
      `
      bindEvents()
      return
    }

    const headingTitle = showShopPages
      ? 'Shop Pages'
      : showPartsCatalogue
        ? 'Parts Catalogue'
        : showCustomersPanel
          ? 'Customers'
          : isShop
            ? 'Workshop'
            : isMechanic
              ? 'To-Do'
              : isReceptionist
                ? 'Reception'
                : 'My Bikes'

    wrapper.innerHTML = `
      <div class="jobs-header card">
        <div class="jobs-header-top">
          <div>
            <h1 class="jobs-title">${headingTitle}</h1>
            <div class="role-badge-row">
              <button
                type="button"
                id="btn-switch-role"
                class="role-badge"
                data-testid="active-role-badge"
                title="Click to switch role"
              >
                ${roleIcon} ${roleLabel} (${displayName}) &#9662;
              </button>
              <a
                href="/profile"
                class="local-first-pill"
                data-testid="nav-profile-pill"
                title="Profile, Role &amp; Shop Location"
              >
                Profile
              </a>
              <a
                href="/sync"
                class="local-first-pill"
                data-testid="active-storage-pill"
                title="Data Sync"
              >
                Sync
              </a>
              <a
                href="/options"
                class="local-first-pill"
                data-testid="nav-options-pill"
                title="Optional Features &amp; Role Tools"
              >
                Options
              </a>
              ${
                showCreateForm || showPartsCatalogue || showShopPages || showCustomersPanel
                  ? `<a href="/jobs" class="local-first-pill" data-testid="nav-all-jobs-pill">&larr; All Jobs</a>`
                  : ''
              }
            </div>
          </div>
          <div class="jobs-header-actions">
            ${
              isShop || isReceptionist
                ? `
              <button type="button" id="btn-desk-checkin-qr" class="btn btn-secondary" data-testid="btn-desk-checkin-qr" title="Show or print your front-desk walk-in customer check-in QR code">
                Desk QR
              </button>
              <button type="button" id="btn-toggle-customers" class="btn ${showCustomersPanel ? 'btn-primary' : 'btn-secondary'}" data-testid="btn-customers">
                Customers
              </button>
            `
                : ''
            }
            ${
              isShop
                ? `
              <button type="button" id="btn-toggle-shop-pages" class="btn ${showShopPages ? 'btn-primary' : 'btn-secondary'}" data-testid="btn-shop-pages">
                Pages (${localFirst.getShopPages(null, [], { includeUnpublished: true }).length})
              </button>
            `
                : ''
            }
            ${
              !isCustomer
                ? `
              <button type="button" id="btn-toggle-parts-catalogue" class="btn ${showPartsCatalogue ? 'btn-primary' : 'btn-secondary'}" data-testid="btn-parts-catalogue">
                Parts (${partsCatalogue.length})
              </button>
            `
                : ''
            }
            ${
              isCustomer
                ? `
              <a href="/notifications" class="btn btn-secondary btn-sm" data-testid="nav-notifications-link">&#128276; Notifications</a>
            `
                : ''
            }
            ${
              isShop || isReceptionist || isCustomer
                ? `
              <button type="button" id="btn-toggle-create" class="btn btn-primary" data-testid="btn-new-job">
                + Job
              </button>
            ` : ''
            }
          </div>
        </div>

        ${
          statusBannerMsg
            ? `<div class="status-banner status-banner-${statusBannerType}" data-testid="status-banner">
                <span>${statusBannerMsg}</span>
                <button type="button" id="btn-dismiss-banner" class="btn btn-text btn-sm">&times;</button>
              </div>`
            : ''
        }
        ${
          isCustomer && pendingNotificationPromptJob
            ? `<div class="card edit-card notification-optin-card" data-testid="notification-optin-prompt" role="region" aria-label="Bike Ready Notifications">
                <div class="notification-optin-card-row">
                  <div>
                    <strong>&#128276; Would you like to be alerted when your bike is ready?</strong>
                    <div class="panel-hint" style="margin: 4px 0 0;">
                      ${
                        pendingNotificationPromptJob.denied
                          ? 'Browser notifications are currently blocked in site settings. Allow them in your browser settings to get alerts when your bike is ready, awaiting your reply, or has new messages.'
                          : `Turn on browser notifications so we can alert you when <strong>${escapeAttr(pendingNotificationPromptJob.name)}</strong> is ready, awaiting your reply, or has new messages.`
                      }
                    </div>
                  </div>
                  <div class="role-toggle-row">
                    ${
                      pendingNotificationPromptJob.denied
                        ? `<a href="/notifications${pendingNotificationPromptJob.id ? `?job=${encodeURIComponent(pendingNotificationPromptJob.id)}` : ''}" class="btn btn-secondary btn-sm" id="btn-open-notification-settings" data-testid="btn-open-notification-settings">Notification Settings</a>`
                        : `<button type="button" id="btn-enable-ready-notifications" data-testid="btn-enable-ready-notifications" class="btn btn-primary btn-sm">&#128276; Yes, Alert Me</button>`
                    }
                    <button type="button" id="btn-dismiss-notif-prompt" data-testid="btn-dismiss-notif-prompt" class="btn btn-text btn-sm">No thanks</button>
                  </div>
                </div>
              </div>`
            : ''
        }
        ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}

        ${
          isCustomer
            ? (() => {
                const decidedJobs = (localFirst.state.jobs || []).filter(
                  (j) =>
                    j &&
                    j.booking &&
                    !j.booking.selfBooked &&
                    (j.booking.status === 'accepted' || j.booking.status === 'rejected')
                )
                if (decidedJobs.length === 0) return ''
                return decidedJobs
                  .map((j) => {
                    const b = j.booking
                    const shopLbl = escapeAttr(b.shopName || j.shopName || 'Bike Shop')
                    if (b.status === 'accepted') {
                      const confirmed = b.shopConfirmedTime
                        ? ` Confirmed drop-off time: <strong>${escapeAttr(b.shopConfirmedTime)}</strong>.`
                        : ''
                      const requested = b.customerDropOffTime
                        ? ` (Requested: ${escapeAttr(b.customerDropOffTime)})`
                        : ''
                      return `
                        <div class="status-banner status-banner-success" data-testid="booking-decision-alert" data-booking-status="accepted" data-job-id="${escapeAttr(j.id)}">
                          <span>&#9989; <strong>Accepted</strong> by ${shopLbl} for <strong>${escapeAttr(j.name)}</strong>!${confirmed}${requested}</span>
                          <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">View Job</a>
                        </div>
                      `
                    }
                    return `
                      <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="rejected" data-job-id="${escapeAttr(j.id)}">
                        <span>&#10060; <strong>Rejected</strong> by ${shopLbl} for <strong>${escapeAttr(j.name)}</strong>. Reason: ${escapeAttr(b.rejectionReason || 'No reason provided')}</span>
                        <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">View Job</a>
                      </div>
                    `
                  })
                  .join('')
              })()
            : ''
        }

        ${
          isShop
            ? (() => {
                const readiness = localFirst.getMapListingReadiness()
                if (readiness.listedOnMap) return ''
                return `
                  <div class="status-banner status-banner-info" data-testid="map-listing-notice" style="flex-direction: column; align-items: flex-start; gap: 6px;">
                    <div>
                      <strong>Not on the public map:</strong> Add opening hours and a Customer Menu item, then sync it to the cloud.
                    </div>
                    <div class="role-toggle-row" style="flex-wrap: wrap; gap: 6px; font-size: 0.85rem;">
                      <span>${readiness.hasLocation ? '✓' : '○'} Location ${readiness.hasLocation ? `(${escapeAttr(readiness.geohash)})` : '(<a href="/profile">set</a>)'}</span>
                      <span>${readiness.hasOpeningHours ? '✓' : '○'} Opening Hours ${readiness.hasOpeningHours ? '' : '(<a href="/profile">set</a>)'}</span>
                      <span>${readiness.hasPublicParts ? '✓' : '○'} Customer Menu (${readiness.publicPartsCount})</span>
                      <span>${readiness.publishedToCloud ? '✓' : '○'} Synced to Cloud</span>
                      <button
                        type="button"
                        id="btn-banner-publish-public"
                        data-testid="btn-banner-publish-public"
                        class="btn btn-secondary btn-sm"
                      >
                        Sync Customer Menu to Cloud
                      </button>
                    </div>
                  </div>
                `
              })()
            : ''
        }

        ${
          (() => {
            const hasLocalData =
              (localFirst.state.jobs?.length || 0) + (localFirst.state.bikes?.length || 0) > 0
            const hasCloudSync = Boolean(
              localFirst.SyncManager?.isTargetEnabled?.('firestore') &&
                localFirst.SyncManager?.settings?.passphrase
            )
            const hasRecentBackup =
              typeof localStorage !== 'undefined' &&
              Boolean(localStorage.getItem('bikefix_last_backup_at'))
            if (!isCustomer && hasLocalData && !hasCloudSync && !hasRecentBackup && !backupBannerDismissed) {
              return `
                <div class="status-banner status-banner-info" data-testid="data-safety-banner">
                  <span>&#9888;&#65039; Data stays on this browser. Enable Sync or export a backup to protect workshop records.</span>
                  <div class="role-toggle-row">
                    <a href="/sync" class="btn btn-secondary btn-sm">Enable Sync</a>
                    <button type="button" id="btn-quick-export-backup" data-testid="btn-quick-export-backup" class="btn btn-secondary btn-sm">Export Backup</button>
                    <button type="button" id="btn-dismiss-safety-banner" class="btn btn-text btn-sm">&times;</button>
                  </div>
                </div>
              `
            }
            return ''
          })()
        }

        ${renderOptionalDashboardBannersHtml({
          isCustomer,
          featureOptions: localFirst.getFeatureOptions(),
          preserveUrl: preserveEmulatorQuery
        })}

        ${
          isShop
            ? `
          <div class="jobs-filters" data-testid="shop-jobs-filter-bar">
            <input
              type="search"
              id="jobs-search-input"
              class="jobs-search-input"
              placeholder="Search bikes, customers, or services..."
              value="${searchQuery.replace(/"/g, '&quot;')}"
            />
            <div class="status-tabs">
              ${
                allPendingApprovalJobs.length > 0 || statusFilter === 'PendingApproval'
                  ? `<button
                      type="button"
                      class="status-tab pending-approval-tab ${statusFilter === 'PendingApproval' ? 'active' : ''}"
                      data-status-filter="PendingApproval"
                      data-testid="tab-pending-approval"
                    >
                      &#9203; Pending Approval (${allPendingApprovalJobs.length})
                    </button>`
                  : ''
              }
              ${['All', ...STATUSES]
                .map(
                  (st) => `
                    <button
                      type="button"
                      class="status-tab ${statusFilter === st ? 'active' : ''}"
                      data-status-filter="${st}"
                    >
                      ${st}
                    </button>
                  `
                )
                .join('')}
              ${
                bikeFilterId
                  ? `<button type="button" id="btn-clear-bike-filter" class="status-tab active">
                      Filtered by Bike &times;
                    </button>`
                  : ''
              }
            </div>
          </div>
        `
            : isReceptionist
              ? `
          <div class="jobs-filters" data-testid="receptionist-inshop-panel">
            <input
              type="search"
              id="jobs-search-input"
              class="jobs-search-input"
              placeholder="Search customers or bikes..."
              value="${searchQuery.replace(/"/g, '&quot;')}"
            />
            <div class="status-tabs">
              ${
                allPendingApprovalJobs.length > 0 || statusFilter === 'PendingApproval'
                  ? `<button
                      type="button"
                      class="status-tab pending-approval-tab ${statusFilter === 'PendingApproval' ? 'active' : ''}"
                      data-status-filter="PendingApproval"
                      data-testid="tab-pending-approval"
                    >
                      &#9203; Pending Approval (${allPendingApprovalJobs.length})
                    </button>`
                  : ''
              }
              ${['All', ...IN_SHOP_STATUSES]
                .map(
                  (st) => {
                      return receptionistSummary[st] > 0 || st === 'All'
                        ? `
                          <button
                            type="button"
                            class="status-tab ${statusFilter === st ? 'active' : ''}"
                            data-status-filter="${st}"
                          >
                            ${st === 'All' ? `All (${receptionistSummary.totalInShop})` : `${st} (${receptionistSummary[st] || 0})`}
                          </button>`
                        : ''                    
                  }
                ).join('')
              }
              ${
                bikeFilterId
                  ? `<button type="button" id="btn-clear-bike-filter" class="status-tab active">
                      Filtered by Bike &times;
                    </button>`
                  : ''
              }
            </div>
          </div>
        `
              : ''
        }
      </div>

      ${
        showShopPages && !isShop
          ? `
        <div class="card edit-card jobs-panel" data-testid="route-role-notice">
          <div class="card-title">
            <h2>Shop Pages</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              Storefront pages at <code>/pages</code> are managed by the <strong>Bike Shop Owner</strong> role.
            </p>
            <div class="role-toggle-row">
              <button type="button" class="btn btn-primary btn-sm" data-action="open-role-switcher">Switch Role</button>
              <a href="/jobs" class="btn btn-secondary btn-sm">Back to Jobs</a>
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        showPartsCatalogue && isCustomer
          ? `
        <div class="card edit-card jobs-panel" data-testid="route-role-notice">
          <div class="card-title">
            <h2>Parts Catalogue</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              Cyclists don&rsquo;t need a personal parts list &mdash; choose a bike shop when booking a job to browse their verified Customer Menu.
            </p>
            <div class="role-toggle-row">
              <a href="/jobs/new" class="btn btn-primary btn-sm">Book a Repair Job</a>
              <a href="/jobs" class="btn btn-secondary btn-sm">Back to Jobs</a>
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        showShopPages && isShop
          ? renderShopPagesPanelHtml({ displayName, editingShopPageId })
          : ''
      }

      ${
        showPartsCatalogue && !isCustomer
          ? renderPartsCatalogueHtml({
              partsCatalogue,
              shopOwnerName: displayName,
              app,
              editingPartId,
              partsSearchQuery,
              partsCatPath
            })
          : ''
      }

      ${
        showCustomersPanel && (isShop || isReceptionist)
          ? renderCustomersPanelHtml({
              customers: allCustomers,
              customerSearchQuery,
              showAddCustomerForm,
              editingCustomerId,
              expandedCustomerId,
              visibleCustomersLimit,
              customerIndex,
              totalLinkedBikes: allBikes.length,
              totalJobs: allJobsAll.length
            })
          : ''
      }

      ${
        showImportForm
          ? `
        <div class="card edit-card jobs-panel" data-testid="import-shared-job-panel">
          <div class="card-title">
            <h2>${isCustomer ? 'Track a Shared Job from Your Bike Shop' : 'Import Shared Job'}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint">
              Paste the link or enter the Share ID and key from your bike shop.
            </p>
            <label class="form-field">
              <span>Share Link or Share ID (<code>docId</code> or <code>docId:key</code>)</span>
              <input type="text" id="import-share-link" placeholder="Paste #share?col=... link or Share ID" />
            </label>
            <label class="form-field">
              <span>Encryption Key (if not included in link)</span>
              <input type="text" id="import-share-pwd" placeholder="16-character key" />
            </label>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-import" class="btn btn-secondary">Cancel</button>
            <button type="button" id="btn-confirm-import" class="btn btn-primary">Verify &amp; Import</button>
          </div>
        </div>
      `
          : ''
      }

      <div class="jobs-list" data-testid="jobs-list">
        ${
          showPendingSection
            ? renderPendingBookingsSectionHtml({
                pendingJobs: filteredPendingJobs,
                bikeById,
                app
              })
            : ''
        }
        ${
          filteredJobs.length === 0 && !showPendingSection
            ? `
          <div class="card edit-card empty-jobs-card">
            <div class="card-text">
              <p>${
                statusFilter === 'PendingApproval'
                  ? 'No customer bookings are currently waiting for approval.'
                  : isMechanic
                    ? 'No jobs are currently in the To-Do queue.'
                    : isReceptionist
                      ? 'No bikes are currently in the shop matching this view.'
                      : isCustomer
                        ? 'You have no active repair jobs yet.'
                        : 'No workshop jobs match the current filter.'
              }</p>
              <p class="panel-hint">
                ${
                  isShop || isReceptionist
                    ? 'Click "+Job" above to book in a bike locally, or move a job to ToDo for the mechanic.'
                    : isMechanic
                      ? 'When a job is marked "ToDo", it will appear here ready for you to add parts, labour, and workshop notes.'
                      : 'Scan a Tracking QR link from your bike shop, or click "+ Job" above to book a repair for your bike.'
                }
              </p>
            </div>
          </div>
        `
            : filteredJobs
                .slice(0, visibleJobsLimit)
                .map((job) => {
                  const st = getStatus(job)
                  const linkedBike = job.bike ? bikeById.get(job.bike) || null : null
                  const bikeColor =
                    linkedBike?.color || job.colorTheme || job.theBike?.color || '#33B679'
                  const isPlaceholderWalkInBike = Boolean(
                    linkedBike && linkedBike.make === 'Walk-in' && linkedBike.model === 'Bike'
                  )
                  const bikeTitle =
                    linkedBike && !isPlaceholderWalkInBike
                      ? `${linkedBike.make || ''} ${linkedBike.model || ''}`.trim()
                      : job.theBike &&
                          !(job.theBike.make === 'Walk-in' && job.theBike.model === 'Bike') &&
                          (job.theBike.make || job.theBike.model)
                        ? `${job.theBike.make || ''} ${job.theBike.model || ''}`.trim()
                        : job.name
                  const isWalkInNeedsDetails = Boolean(
                    !isCustomer && job.booking?.walkInCheckIn && job.booking?.needsShopDetails
                  )
                  const bikeHistoryCount = linkedBike
                    ? historyCountByBikeId.get(linkedBike.id) || 0
                    : 0
                  const isShared = Boolean(job.sharing && job.sharing.enabled)
                  const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
                  const isSignedOff = localFirst.isJobSignedOff(job)
                  const isWorkLocked = localFirst.isJobWorkLocked(job, role)
                  const allowedCardStatuses = STATUSES.filter(
                    (s) => s === st || localFirst.canUpdateJobStatusTo(job, s, role)
                  )
                  const isPreSharedShopBooking = Boolean(
                    job.booking &&
                      !job.booking.selfBooked &&
                      (job.booking.deliveryStatus === 'sent' ||
                        job.booking.deliveryStatus === 'queued_offline' ||
                        job.booking.status === 'accepted' ||
                        job.booking.status === 'rejected' ||
                        Boolean(job.booking.bookingRequestId))
                  )
                  const logKeys = Object.keys(job.logs || {}).sort().reverse()
                  const latestLog = logKeys.length > 0 ? job.logs[logKeys[0]] : null
                  const pricing = getJobPricingBreakdown(job.services)
                  const isPartsLabourExpanded = expandedJobPartsLabourId === job.id

                  return `
                    <article class="card edit-card job-card" data-job-id="${job.id}" style="border-left: 5px solid ${bikeColor};">
                      <div class="job-card-header">
                        <div>
                          <span class="bike-color-pill" style="background:${escapeAttr(bikeColor)};color:${
                            app && app.fg ? app.fg(bikeColor) : '#fff'
                          }">
                            ${escapeAttr(bikeTitle)}
                          </span>
                          ${
                            isWalkInNeedsDetails
                              ? `<span class="walkin-badge" data-testid="walkin-needs-details-badge">&#128690; Walk-In Check-In &mdash; Fill Out</span>`
                              : ''
                          }
                          ${
                            st === 'Ready'
                              ? `<span class="shared-badge" data-testid="finished-ready-badge" style="background: rgba(46, 160, 67, 0.16); color: #1b7f37; font-weight: 700;">
                                  &#9989; Ready
                                </span>`
                              : `<span class="local-badge" data-testid="inshop-state-badge">${escapeAttr(st)}</span>`
                          }
                          ${
                            isSignedOff
                              ? `<span class="signoff-verified-badge" data-testid="job-card-signoff-badge">&#9989; Signed Off</span>`
                              : ''
                          }
                          ${
                            job.customer?.name
                              ? `<span class="job-customer-name">Customer: ${escapeAttr(job.customer.name)}</span>`
                              : ''
                          }
                          ${
                            (() => {
                              const displayPhone =
                                job.phone ||
                                job.customer?.phone ||
                                linkedBike?.phone ||
                                linkedBike?.customer?.phone ||
                                ''
                              return displayPhone
                                ? `<span class="local-badge" data-testid="job-phone-badge">&#128222; ${escapeAttr(displayPhone)}</span>`
                                : ''
                            })()
                          }
                          ${
                            linkedBike
                              ? `<span class="local-badge" title="Linked bike">Bike History: ${bikeHistoryCount}</span>`
                              : ''
                          }
                          ${
                            isPreSharedShopBooking
                              ? ''
                              : isShared
                                ? `<span class="shared-badge" title="Shared job">
                                    &#128274; ${
                                      isCustomer && isReadOnly
                                        ? 'Live Shop Tracking'
                                        : isShop || isReceptionist
                                          ? 'Tracking QR Active'
                                          : 'Shared'
                                    }
                                  </span>`
                                : !(isCustomer && job.booking && !job.booking.selfBooked)
                                  ? '<span class="local-badge">Local Only</span>'
                                  : ''
                          }
                        </div>
                        <div class="job-status-Wrap">
                          ${
                            !isReadOnly &&
                            (isShop || isMechanic || isReceptionist) &&
                            allowedCardStatuses.length > 1
                              ? `
                            <select class="form-select status-select" data-action="change-status" data-job-id="${job.id}">
                              ${allowedCardStatuses
                                .map(
                                  (s) =>
                                    `<option value="${s}" ${s === st ? 'selected' : ''}>${s}</option>`
                                )
                                .join('')}
                            </select>
                          `
                              : `<span class="status-pill status-${st}">${st}</span>`
                          }
                        </div>
                      </div>

                      <div class="card-text job-card-body">
                        ${job.description ? `<p class="job-desc">${escapeAttr(job.description)}</p>` : ''}
                        <div class="job-meta-row">
                          <span><strong>Total:</strong> ${calcPrice(job.services, app)}</span>
                          <span><strong>Parts:</strong> ${formatMoney(pricing.partsTotal, app)}</span>
                          <span><strong>Labour:</strong> ${formatMoney(pricing.labourTotal, app)}</span>
                          ${job.due ? `<span><strong>Due:</strong> ${job.due}</span>` : ''}
                        </div>
                        ${
                          job.booking && !job.booking.selfBooked
                            ? `<div class="job-meta-row" data-testid="job-card-booking-${escapeAttr(job.id)}" style="margin-top: 6px; padding: 6px 8px; background: rgba(15,23,42,0.04); border-radius: 6px; flex-wrap: wrap; gap: 8px;">
                                ${
                                  job.booking.status === 'accepted'
                                    ? `<span class="shared-badge" style="background: rgba(46, 160, 67, 0.16); color: #1b7f37;">&#9989; Accepted</span>`
                                    : job.booking.status === 'rejected'
                                      ? `<span class="shared-badge" style="background: rgba(220, 38, 38, 0.14); color: #b91c1c;">&#10060; Rejected</span>`
                                      : job.booking.deliveryStatus === 'sent'
                                        ? `<span class="shared-badge" data-testid="booking-delivery-badge">&#128232; Sent to ${escapeAttr(job.booking.shopName || job.shopName || 'Bike Shop')} &mdash; Pending Approval</span>`
                                        : job.booking.deliveryStatus === 'queued_offline'
                                          ? `<span class="local-badge" data-testid="booking-delivery-badge">&#128225; Saved Offline &mdash; Will Auto-Send</span>`
                                          : `<span class="local-badge">&#9203; Pending Shop Confirmation</span>`
                                }
                                ${
                                  job.booking.customerDropOffTime
                                    ? `<span><strong>Customer drop-off:</strong> ${escapeAttr(job.booking.customerDropOffTime)}</span>`
                                    : ''
                                }
                                ${
                                  job.booking.shopConfirmedTime
                                    ? `<span><strong>Shop confirmed time:</strong> ${escapeAttr(job.booking.shopConfirmedTime)}</span>`
                                    : ''
                                }
                                ${
                                  job.booking.status === 'rejected' && job.booking.rejectionReason
                                    ? `<span><strong>Reason:</strong> ${escapeAttr(job.booking.rejectionReason)}</span>`
                                    : ''
                                }
                              </div>`
                            : job.booking?.shopConfirmedTime || job.booking?.customerDropOffTime
                              ? `<div class="job-meta-row" style="margin-top: 4px;">
                                  <span><strong>Drop-off:</strong> ${escapeAttr(job.booking.shopConfirmedTime || job.booking.customerDropOffTime)}</span>
                                </div>`
                              : ''
                        }
                        ${
                          job.services && job.services.length
                            ? `<div class="job-services-summary">
                                <strong>Items:</strong> ${job.services
                                  .map(
                                    (s) =>
                                      `${s.title}${s.type === 'labour' ? ' [Labour]' : s.type === 'part' ? ' [Part]' : ''} (${formatMoney((s.price || 0) * (s.num || 1), app)})`
                                  )
                                  .join(', ')}
                              </div>`
                            : ''
                        }
                        ${
                          latestLog && latestLog.note
                            ? `<div class="job-latest-log"><strong>Latest Log (${logKeys[0]}):</strong> ${latestLog.note}</div>`
                            : ''
                        }

                        ${
                          editingJobId === job.id && !isWorkLocked
                            ? `
                          <div class="bike-history-drawer" data-testid="edit-job-form-${job.id}">
                            <h4>Edit Job</h4>
                            <div class="form-row-3">
                              <label class="form-field">
                                <span>Customer Name</span>
                                <input type="text" id="edit-job-customer-name-${job.id}" value="${escapeAttr(job.customer?.name || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Phone Number</span>
                                <input type="tel" id="edit-job-customer-phone-${job.id}" value="${escapeAttr(job.phone || job.customer?.phone || linkedBike?.phone || linkedBike?.customer?.phone || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Email (optional)</span>
                                <input type="email" id="edit-job-customer-email-${job.id}" value="${escapeAttr(job.email || job.customer?.email || '')}" />
                              </label>
                            </div>
                            <div class="form-row-3">
                              <label class="form-field">
                                <span>Bike Make</span>
                                <input type="text" id="edit-job-bike-make-${job.id}" value="${escapeAttr(job.theBike?.make || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Bike Model</span>
                                <input type="text" id="edit-job-bike-model-${job.id}" value="${escapeAttr(job.theBike?.model || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Bike Colour</span>
                                <input type="color" id="edit-job-bike-color-${job.id}" value="${escapeAttr(bikeColor)}" />
                              </label>
                            </div>
                            <div class="form-row-2">
                              <label class="form-field">
                                <span>Due Date</span>
                                <input type="date" id="edit-job-due-${job.id}" value="${escapeAttr(job.due || '')}" />
                              </label>
                              <label class="form-field">
                                <span>Status</span>
                                <select id="edit-job-status-${job.id}" class="form-select">
                                  ${STATUSES.map((s) => `<option value="${s}" ${s === st ? 'selected' : ''}>${s}</option>`).join('')}
                                </select>
                              </label>
                            </div>
                            <label class="form-field">
                              <span>Notes / Problem Description</span>
                              <textarea id="edit-job-notes-${job.id}" rows="2">${escapeAttr(job.description || '')}</textarea>
                            </label>
                            <div class="card-actions" style="padding-top: 4px;">
                              <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-job">Cancel</button>
                              <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-job" data-job-id="${job.id}" data-testid="btn-save-edit-job-${job.id}">Save Job</button>
                            </div>
                          </div>
                        `
                            : ''
                        }

                        ${
                          isPartsLabourExpanded && !isWorkLocked
                            ? `
                          <div class="bike-history-drawer" data-testid="job-parts-labour-drawer-${job.id}">
                            <h4>Add Part or Labour</h4>
                            <div class="part-picker-box" style="margin-bottom: 8px;">
                              <div style="margin-bottom: 6px;">
                                <input
                                  type="search"
                                  id="quick-part-search-${job.id}"
                                  data-testid="quick-part-search-${job.id}"
                                  data-quick-part-search="${job.id}"
                                  placeholder="Search parts to add..."
                                  value="${escapeAttr(quickPartSearchByJobId[job.id] || '')}"
                                  style="width: 100%;"
                                />
                              </div>
                              <div
                                id="quick-part-results-${job.id}"
                                class="part-picker-results"
                                data-testid="quick-part-results-${job.id}"
                              ></div>
                            </div>

                            <div class="form-row-3 add-bike-history-form" style="margin-top: 8px;">
                              <input type="text" id="quick-labour-title-${job.id}" placeholder="Labour description (e.g. Wheel Truing)" value="Workshop Labour" />
                              <input type="number" id="quick-labour-price-${job.id}" placeholder="Labour Price (£)" value="25" min="0" step="0.5" />
                              <button type="button" class="btn btn-secondary btn-sm" data-action="quick-add-labour" data-job-id="${job.id}">
                                + Add Labour
                              </button>
                            </div>
                          </div>
                        `
                            : ''
                        }
                      </div>

                      <div class="card-actions job-card-actions">
                        ${
                          st === 'Ready' || st === 'Collected' || st === 'filed'
                            ? `<a href="/jobs/${encodeURIComponent(job.id)}/invoice" class="btn btn-primary btn-sm job-invoice-prominent-btn" data-testid="btn-job-invoice-${escapeAttr(job.id)}">
                                &#129534; View Invoice (${calcPrice(job.services, app)})
                              </a>
                              <a href="/job/${job.id}" class="btn btn-secondary btn-sm">
                                Open
                              </a>`
                            : `<a href="/job/${job.id}" class="btn btn-primary btn-sm">
                                ${isWalkInNeedsDetails ? 'Fill Out' : 'Open'}
                              </a>
                              <a href="/jobs/${encodeURIComponent(job.id)}/invoice" class="btn btn-secondary btn-sm" data-testid="btn-job-invoice-${escapeAttr(job.id)}">
                                Invoice
                              </a>`
                        }
                        ${
                          !isWorkLocked
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="edit-job" data-job-id="${job.id}" data-testid="btn-edit-job-${job.id}">
                                ${editingJobId === job.id ? 'Close' : 'Edit'}
                              </button>`
                            : ''
                        }
                        ${
                          !isReadOnly && isReceptionist && st === 'Ready'
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="mark-collected" data-job-id="${job.id}" data-testid="btn-mark-collected-${job.id}">
                                &#9989; Collected
                              </button>`
                            : ''
                        }
                        ${
                          !isWorkLocked
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="toggle-job-parts-labour" data-job-id="${job.id}">
                                + Parts ${isPartsLabourExpanded ? '&#9650;' : '&#9660;'}
                              </button>`
                            : ''
                        }
                        ${
                          linkedBike && !isMechanic
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="new-job-for-bike" data-bike-id="${linkedBike.id}">
                                + Job
                              </button>`
                            : ''
                        }
                        ${
                          ((isShop || isReceptionist) && !isPreSharedShopBooking) ||
                          (isCustomer && !isReadOnly && !isPreSharedShopBooking)
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="share-job" data-job-id="${job.id}" data-testid="btn-share-job-${job.id}">
                                ${isShop || isReceptionist ? 'Tracking QR' : 'Share'}
                              </button>`
                            : ''
                        }
                        <button type="button" class="btn btn-text btn-sm" data-action="delete-job" data-job-id="${job.id}">
                          Delete
                        </button>
                      </div>
                    </article>
                  `
                })
                .join('')
        }
        ${
          filteredJobs.length > visibleJobsLimit
            ? `<div style="text-align: center; margin-top: 10px;">
                <button type="button" id="btn-show-more-jobs" data-testid="btn-show-more-jobs" class="btn btn-secondary">
                  Show more jobs (${filteredJobs.length - visibleJobsLimit} remaining)
                </button>
              </div>`
            : ''
        }
      </div>

      ${
        isMechanic
          ? `<div class="jobs-filters" data-testid="mechanic-todo-banner">
              <span class="panel-hint">
                Showing only jobs currently marked <strong>ToDo</strong> (${filteredJobs.length} job${filteredJobs.length === 1 ? '' : 's'} in queue).
              </span>
            </div>`
          : ''
      }

      ${
        isCustomer
          ? renderBikesListSectionHtml({
              allBikes,
              expandedBikeHistoryId,
              editingBikeId,
              isShop,
              app,
              jobsByBikeId,
              historyCountByBikeId,
              bikesCollapsed: isBikesCollapsed,
              visibleBikesLimit,
              isCustomer,
              showAddBikeForm
            })
          : ''
      }

      ${isCustomer && showAddBikeForm ? renderAddBikePanelHtml({ isCustomer, displayName }) : ''}

      ${renderShareModalHtml(activeShareModalJobId, {
        printMode: shareModalPrintMode,
        app
      })}
      ${renderDeskCheckInModalHtml({
        open: showDeskCheckInModal,
        printPlacard: deskCheckInPrintPlacard,
        ready: deskCheckInKeyReady,
        deskToken: activeDeskCheckInToken
      })}
    `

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
      setBanner(
        `Saved chosen shop details (${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}) and synced across devices.`,
        'success'
      )
    })

    const switchRoleBtn = wrapper.querySelector('#btn-switch-role')
    if (switchRoleBtn) {
      switchRoleBtn.addEventListener('click', () => {
        showRoleSwitcher = true
        isInShopOwnerSetup = false
        showCreateForm = false
        showAddBikeForm = false
        showPartsCatalogue = false
        showShopPages = false
        showCustomersPanel = false
        showImportForm = false
        activeShareModalJobId = null
        shareModalPrintMode = null
        showDeskCheckInModal = false
        deskCheckInPrintPlacard = false
        statusFilter = 'All'
        bikeFilterId = ''
        searchQuery = ''
        render()
      })
    }

    const dismissBtn = wrapper.querySelector('#btn-dismiss-banner')
    if (dismissBtn) {
      dismissBtn.addEventListener('click', () => {
        statusBannerMsg = ''
        render()
      })
    }

    wrapper
      .querySelector('#btn-enable-ready-notifications')
      ?.addEventListener('click', async () => {
        const nextPerm = await localFirst.requestBrowserNotificationPermission()
        if (nextPerm === 'granted') {
          const targetJob = pendingNotificationPromptJob
          pendingNotificationPromptJob = null
          navigateToNotificationsPage(targetJob)
          return
        }
        if (pendingNotificationPromptJob) {
          pendingNotificationPromptJob = {
            ...pendingNotificationPromptJob,
            denied: nextPerm === 'denied'
          }
        }
        render()
      })

    wrapper.querySelector('#btn-dismiss-notif-prompt')?.addEventListener('click', () => {
      pendingNotificationPromptJob = null
      render()
    })

    const dismissSafetyBtn = wrapper.querySelector('#btn-dismiss-safety-banner')
    if (dismissSafetyBtn) {
      dismissSafetyBtn.addEventListener('click', () => {
        backupBannerDismissed = true
        render()
      })
    }

    const quickExportBtn = wrapper.querySelector('#btn-quick-export-backup')
    if (quickExportBtn) {
      quickExportBtn.addEventListener('click', () => {
        const payload = localFirst.getPayloadFromState()
        const jsonStr = JSON.stringify(payload, null, 2)
        try {
          if (
            typeof Blob !== 'undefined' &&
            typeof URL !== 'undefined' &&
            typeof URL.createObjectURL === 'function'
          ) {
            triggerFileDownload(jsonStr, `bikefix-backup-${localFirst.getTodayKey()}.json`)
          }
        } catch {
          // ignore in headless/jsdom
        }
        try {
          localStorage.setItem('bikefix_last_backup_at', String(Date.now()))
        } catch {
          // ignore
        }
        setBanner('Exported JSON backup!', 'success')
      })
    }

    wrapper.querySelectorAll('[data-action="open-role-switcher"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showRoleSwitcher = true
        isInShopOwnerSetup = false
        render()
      })
    })

    const toggleCustomersBtn = wrapper.querySelector('#btn-toggle-customers')
    if (toggleCustomersBtn) {
      toggleCustomersBtn.addEventListener('click', () => {
        if (app && app.router && typeof app.router.push === 'function') {
          app.router.push('/customers')
          return
        }
        showCustomersPanel = !showCustomersPanel
        showShopPages = false
        showPartsCatalogue = false
        showCreateForm = false
        showImportForm = false
        showAddBikeForm = false
        syncRouteUrl(showCustomersPanel ? '/customers' : '/jobs')
        render()
      })
    }

    bindPendingBookingsEvents(wrapper, { setBanner })

    bindCustomersPanelEvents(wrapper, {
      getCustomers: () => cachedCustomers,
      getCustomerIndex: () => cachedCustomerIndex,
      getCustomerSearchQuery: () => customerSearchQuery,
      setCustomerSearchQuery: (q) => {
        customerSearchQuery = q
      },
      getVisibleCustomersLimit: () => visibleCustomersLimit,
      setVisibleCustomersLimit: (val) => {
        visibleCustomersLimit = val
      },
      getShowAddCustomerForm: () => showAddCustomerForm,
      setShowAddCustomerForm: (val) => {
        showAddCustomerForm = Boolean(val)
      },
      getEditingCustomerId: () => editingCustomerId,
      setEditingCustomerId: (id) => {
        editingCustomerId = id
      },
      getExpandedCustomerId: () => expandedCustomerId,
      setExpandedCustomerId: (id) => {
        expandedCustomerId = id
      },
      onBookInForCustomer: (customerId, bikeId = '') => {
        preselectedCustomerId = customerId
        const custBikes =
          cachedCustomerIndex?.bikesByCustomerId.get(customerId) ||
          localFirst.getBikesForCustomer(customerId)
        preselectedBikeId = bikeId || (custBikes.length > 0 ? custBikes[0].id : '')
        newJobCustomerSearchQuery = ''
        showCustomersPanel = false
        showShopPages = false
        showPartsCatalogue = false
        showAddBikeForm = false
        showImportForm = false
        showCreateForm = true
        syncRouteUrl('/jobs/new')
        render()
      },
      setBanner,
      render
    })

    const toggleShopPagesBtn = wrapper.querySelector('#btn-toggle-shop-pages')
    if (toggleShopPagesBtn) {
      toggleShopPagesBtn.addEventListener('click', () => {
        showShopPages = !showShopPages
        if (!showShopPages) editingShopPageId = null
        showCustomersPanel = false
        showPartsCatalogue = false
        showCreateForm = false
        showImportForm = false
        showAddBikeForm = false
        syncRouteUrl(showShopPages ? '/pages' : '/jobs')
        render()
      })
    }

    bindShopPagesEvents(wrapper, {
      app,
      getEditingShopPageId: () => editingShopPageId,
      setEditingShopPageId: (id) => {
        editingShopPageId = id
      },
      onClose: () => {
        showShopPages = false
        editingShopPageId = null
        syncRouteUrl('/jobs')
        render()
      },
      setBanner,
      render
    })

    const togglePartsBtn = wrapper.querySelector('#btn-toggle-parts-catalogue')
    if (togglePartsBtn) {
      togglePartsBtn.addEventListener('click', () => {
        showPartsCatalogue = !showPartsCatalogue
        showCustomersPanel = false
        showShopPages = false
        showAddBikeForm = false
        showCreateForm = false
        showImportForm = false
        syncRouteUrl(showPartsCatalogue ? '/parts' : '/jobs')
        render()
      })
    }

    bindPartsCatalogueEvents(wrapper, {
      getEditingPartId: () => editingPartId,
      setEditingPartId: (id) => {
        editingPartId = id
      },
      setPartsSearchQuery: (q) => {
        partsSearchQuery = q
      },
      setPartsCatPath: (p) => {
        partsCatPath = p
      },
      onClose: () => {
        showPartsCatalogue = false
        partsCatPath = ''
        syncRouteUrl('/jobs')
        render()
      },
      setBanner,
      render
    })

    bindBikesPanelEvents(wrapper, {
      getEditingBikeId: () => editingBikeId,
      setEditingBikeId: (id) => {
        editingBikeId = id
      },
      getExpandedBikeHistoryId: () => expandedBikeHistoryId,
      setExpandedBikeHistoryId: (id) => {
        expandedBikeHistoryId = id
      },
      setShowAddBikeForm: (val) => {
        showAddBikeForm = val
      },
      onToggleCollapsed: () => {
        const curCollapsed =
          bikesSectionCollapsed !== null
            ? bikesSectionCollapsed
            : (localFirst.state.bikes || []).length > 12
        bikesSectionCollapsed = !curCollapsed
        render()
      },
      onShowMoreBikes: () => {
        visibleBikesLimit += 24
        render()
      },
      setBanner,
      render
    })

    wrapper.querySelector('#btn-show-more-jobs')?.addEventListener('click', () => {
      visibleJobsLimit += 40
      render()
    })

    wrapper.querySelectorAll('[data-action="edit-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jId = btn.getAttribute('data-job-id')
        editingJobId = editingJobId === jId ? null : jId
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="cancel-edit-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingJobId = null
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="save-edit-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jId = btn.getAttribute('data-job-id')
        const existing = (localFirst.state.jobs || []).find((h) => h.id === jId)
        if (!existing || localFirst.isJobWorkLocked(existing)) return

        const custName =
          wrapper.querySelector(`#edit-job-customer-name-${jId}`)?.value.trim() || ''
        const custPhone =
          wrapper.querySelector(`#edit-job-customer-phone-${jId}`)?.value.trim() || ''
        const custEmail =
          wrapper.querySelector(`#edit-job-customer-email-${jId}`)?.value.trim() || ''
        const make = wrapper.querySelector(`#edit-job-bike-make-${jId}`)?.value.trim() || ''
        const model = wrapper.querySelector(`#edit-job-bike-model-${jId}`)?.value.trim() || ''
        const color =
          wrapper.querySelector(`#edit-job-bike-color-${jId}`)?.value ||
          existing.colorTheme ||
          '#33B679'
        const due = wrapper.querySelector(`#edit-job-due-${jId}`)?.value || ''
        const newStatus =
          wrapper.querySelector(`#edit-job-status-${jId}`)?.value || getStatus(existing)
        const notes = wrapper.querySelector(`#edit-job-notes-${jId}`)?.value.trim() || ''

        const jobName =
          `${make} ${model}`.trim() || existing.name || custName || 'Repair Job'

        if (existing.bike) {
          const linkedBike = localFirst.getBike(existing.bike)
          if (linkedBike) {
            localFirst.saveBike({
              ...linkedBike,
              id: linkedBike.id,
              make: make || linkedBike.make,
              model: model || linkedBike.model,
              color,
              phone: custPhone || linkedBike.phone,
              customer: {
                ...(linkedBike.customer || {}),
                name: custName || linkedBike.customer?.name || '',
                phone: custPhone || linkedBike.customer?.phone || '',
                email: custEmail || linkedBike.customer?.email || ''
              }
            })
          }
        }

        const updatedJob = {
          ...existing,
          name: jobName,
          description: notes,
          colorTheme: color,
          due,
          phone: custPhone,
          email: custEmail,
          customer: {
            ...(existing.customer || {}),
            name: custName,
            phone: custPhone,
            email: custEmail
          },
          theBike: {
            ...(existing.theBike || {}),
            id: existing.bike || existing.theBike?.id || '',
            make,
            model,
            color,
            phone: custPhone
          },
          ...(existing.booking
            ? {
                booking: {
                  ...existing.booking,
                  needsShopDetails: false,
                  decidedAt: Math.max(Number(existing.booking.decidedAt || 0) || 0, Date.now())
                }
              }
            : {})
        }

        const prevStatus = getStatus(existing)
        const shouldAutoSendWalkInToTodo = Boolean(
          existing.booking?.walkInCheckIn &&
            existing.booking?.needsShopDetails &&
            prevStatus === 'Booked' &&
            (!newStatus || newStatus === 'Booked')
        )
        localFirst.saveJob(updatedJob)
        if (shouldAutoSendWalkInToTodo) {
          localFirst.updateJobStatus(jId, 'ToDo')
        } else if (newStatus && newStatus !== prevStatus) {
          localFirst.updateJobStatus(jId, newStatus)
        }
        editingJobId = null
        setBanner(
          shouldAutoSendWalkInToTodo
            ? `Saved "${jobName}" and added to the To-Do queue!`
            : `Updated job "${jobName}"!`,
          'success'
        )
      })
    })

    const toggleAddBikeBtn = wrapper.querySelector('#btn-toggle-add-bike')
    if (toggleAddBikeBtn) {
      toggleAddBikeBtn.addEventListener('click', () => {
        showAddBikeForm = !showAddBikeForm
        showCreateForm = false
        showCustomersPanel = false
        showShopPages = false
        showImportForm = false
        showPartsCatalogue = false
        syncRouteUrl('/jobs')
        render()
      })
    }

    wrapper.querySelectorAll('[data-action="toggle-job-parts-labour"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jId = btn.getAttribute('data-job-id')
        expandedJobPartsLabourId = expandedJobPartsLabourId === jId ? null : jId
        render()
      })
    })

    const renderQuickPartResults = (jId) => {
      const resultsEl = wrapper.querySelector(`#quick-part-results-${jId}`)
      if (!resultsEl) return
      const job = (localFirst.state.jobs || []).find((h) => h.id === jId)
      const linkedBike = job?.bike ? localFirst.getBike(job.bike) : null
      const bikeMake = (linkedBike?.make || job?.theBike?.make || '').trim()
      const allParts = localFirst.getSelectablePartsForRole(job?.shopId)
      const q = quickPartSearchByJobId[jId] || ''
      const matches = filterPartsList(allParts, q, bikeMake)
      if (allParts.length === 0) {
        resultsEl.innerHTML = `<div class="panel-hint" style="margin:0;">No shop parts in catalogue yet.</div>`
        return
      }
      if (matches.length === 0) {
        resultsEl.innerHTML = `<div class="panel-hint" style="margin:0;">No parts match "${escapeAttr(q)}".</div>`
        return
      }
      const qtyByPartId = getPartQtyMap(job?.services)
      resultsEl.innerHTML = renderGroupedPartResultsHtml(
        matches,
        bikeMake,
        (p, showCat) =>
          renderPartPickerRowHtml(p, {
            showCat,
            bikeMake,
            app,
            selectedQty: qtyByPartId.get(p.id) || 0,
            buttonAttrs: `data-action="quick-pick-part" data-job-id="${escapeAttr(jId)}" data-part-id="${escapeAttr(p.id)}"`,
            minusButtonAttrs: `data-action="quick-dec-part" data-job-id="${escapeAttr(jId)}" data-part-id="${escapeAttr(p.id)}"`
          }),
        { catPath: quickPartCatPathByJobId[jId] || '', qtyByPartId }
      )
      bindPartPickerNavigation(resultsEl, (nextPath) => {
        quickPartCatPathByJobId[jId] = nextPath
        renderQuickPartResults(jId)
      })

      resultsEl.querySelectorAll('[data-action="quick-pick-part"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const partId = btn.getAttribute('data-part-id') || ''
          if (!partId) return
          localFirst.addJobPart(jId, { partId, num: 1 }).then(() => {
            render()
          })
        })
      })

      resultsEl.querySelectorAll('[data-action="quick-dec-part"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const partId = btn.getAttribute('data-part-id') || ''
          if (!partId) return
          localFirst.decrementJobPart(jId, partId).then(() => {
            render()
          })
        })
      })
    }

    wrapper.querySelectorAll('[data-quick-part-search]').forEach((inp) => {
      const jId = inp.getAttribute('data-quick-part-search')
      renderQuickPartResults(jId)
      inp.addEventListener('input', (e) => {
        quickPartSearchByJobId[jId] = e.target.value
        renderQuickPartResults(jId)
      })
    })

    wrapper.querySelectorAll('[data-action="quick-add-labour"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jId = btn.getAttribute('data-job-id')
        const title =
          wrapper.querySelector(`#quick-labour-title-${jId}`)?.value.trim() || 'Workshop Labour'
        const price = parseFloat(
          wrapper.querySelector(`#quick-labour-price-${jId}`)?.value || '0'
        )
        if (!title) return
        localFirst.addJobLabour(jId, { title, price, hours: 1 }).then(() => {
          render()
        })
      })
    })

    wrapper.querySelectorAll('[data-action="new-job-for-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        resetNewJobFormState({ clearHash: true })
        preselectedBikeId = btn.getAttribute('data-bike-id') || ''
        const pickedBike = preselectedBikeId ? localFirst.getBike(preselectedBikeId) : null
        preselectedCustomerId = pickedBike?.customerId || ''
        showCreateForm = true
        showCustomersPanel = false
        showAddBikeForm = false
        showImportForm = false
        showPartsCatalogue = false
        syncRouteUrl('/jobs/new')
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="filter-by-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bId = btn.getAttribute('data-bike-id')
        bikeFilterId = bikeFilterId === bId ? '' : bId
        render()
      })
    })

    const clearBikeFilterBtn = wrapper.querySelector('#btn-clear-bike-filter')
    if (clearBikeFilterBtn) {
      clearBikeFilterBtn.addEventListener('click', () => {
        bikeFilterId = ''
        render()
      })
    }

    const readCreateFormFieldsIntoDraft = () => {
      if (!showCreateForm || !wrapper.querySelector('[data-testid="create-job-panel"]')) {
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
      const statusVal = wrapper.querySelector('#new-job-status')?.value ?? ''
      const dropoffVal = wrapper.querySelector('#new-job-dropoff-time')?.value ?? ''
      const notesVal = wrapper.querySelector('#new-job-notes')?.value ?? ''
      const checkedTriageIds = Array.from(
        wrapper.querySelectorAll('[data-booking-triage-id]:checked')
      )
        .map((chk) => chk.getAttribute('data-booking-triage-id') || '')
        .filter(Boolean)

      prefillMake = makeVal
      prefillModel = modelVal
      prefillCustomerName =
        isCustomerRole && !prefillCustomerName && custNameVal === defaultCustomerDisplayName
          ? ''
          : custNameVal
      prefillCustomerPhone = custPhoneVal
      prefillCustomerEmail = custEmailVal
      prefillBikeColor = colorVal && colorVal.toLowerCase() !== '#33b679' ? colorVal : ''
      prefillDue = dueVal && dueVal !== localFirst.getTodayKey() ? dueVal : ''
      prefillStatus = statusVal && statusVal !== 'Booked' ? statusVal : ''
      prefillDropOff = dropoffVal
      prefillNotes = notesVal
      prefillTriage = checkedTriageIds

      const combinedParts = []
      const seenPartIds = new Set()
      pendingNewJobParts.forEach((p) => {
        if (p && p.partId && !seenPartIds.has(p.partId)) {
          seenPartIds.add(p.partId)
          combinedParts.push({ partId: p.partId, num: Math.max(1, parseInt(p.num || 1, 10) || 1) })
        }
      })
      pendingDeepLinkParts.forEach((p) => {
        const pid = typeof p === 'string' ? p : p?.partId
        if (pid && !seenPartIds.has(pid)) {
          seenPartIds.add(pid)
          combinedParts.push({ partId: pid, num: Math.max(1, parseInt(p?.num || 1, 10) || 1) })
        }
      })

      return {
        customerId: preselectedCustomerId,
        bikeId: preselectedBikeId,
        make: makeVal,
        model: modelVal,
        name: prefillCustomerName,
        phone: custPhoneVal,
        email: custEmailVal,
        color: prefillBikeColor,
        due: prefillDue,
        status: prefillStatus,
        dropoff: dropoffVal,
        notes: notesVal,
        parts: combinedParts,
        triage: checkedTriageIds
      }
    }

    const persistNewJobDraftToUrlHash = () => {
      const draft = readCreateFormFieldsIntoDraft()
      if (!draft) return
      writeNewJobDraftToUrlHash(draft)
    }

    const bikeSelect = wrapper.querySelector('#new-job-bike-select')
    if (bikeSelect) {
      bikeSelect.addEventListener('change', () => {
        readCreateFormFieldsIntoDraft()
        preselectedBikeId = bikeSelect.value
        const pickedBike = preselectedBikeId ? localFirst.getBike(preselectedBikeId) : null
        if (pickedBike) {
          if (pickedBike.customerId) {
            preselectedCustomerId = pickedBike.customerId
          }
          const linkedCust = preselectedCustomerId
            ? localFirst.getCustomer(preselectedCustomerId)
            : null
          prefillMake = pickedBike.make || ''
          prefillModel = pickedBike.model || ''
          prefillBikeColor =
            pickedBike.color && pickedBike.color.toLowerCase() !== '#33b679'
              ? pickedBike.color
              : ''
          if (linkedCust?.name || pickedBike.customer?.name) {
            prefillCustomerName = linkedCust?.name || pickedBike.customer?.name || ''
          }
          if (linkedCust?.phone || pickedBike.phone || pickedBike.customer?.phone) {
            prefillCustomerPhone =
              linkedCust?.phone || pickedBike.phone || pickedBike.customer?.phone || ''
          }
          if (linkedCust?.email || pickedBike.customer?.email) {
            prefillCustomerEmail = linkedCust?.email || pickedBike.customer?.email || ''
          }
        } else {
          prefillMake = ''
          prefillModel = ''
          prefillBikeColor = ''
        }
        render()
        persistNewJobDraftToUrlHash()
      })
    }

    const renderNewJobCustomerResults = () => {
      const resultsEl = wrapper.querySelector('#new-job-customer-results')
      if (!resultsEl) return
      const q = (newJobCustomerSearchQuery || '').trim()
      if (!q && preselectedCustomerId) {
        resultsEl.innerHTML = ''
        return
      }
      const matches = filterCustomersList(cachedCustomers, q, cachedCustomerIndex).slice(0, 6)
      if (matches.length === 0) {
        resultsEl.innerHTML = q
          ? `<div class="panel-hint" style="margin:4px 0 0;">No match for "${escapeHtml(q)}". Enter their details below to add them.</div>`
          : ''
        return
      }
      resultsEl.innerHTML = matches
        .map((c) => {
          const bikes =
            cachedCustomerIndex?.bikesByCustomerId.get(c.id) || localFirst.getBikesForCustomer(c.id)
          const bikesHint =
            bikes.length > 0
              ? bikes
                  .slice(0, 2)
                  .map((b) => `${b.make || ''} ${b.model || ''}`.trim())
                  .filter(Boolean)
                  .join(', ')
              : ''
          return `
            <button
              type="button"
              class="customer-picker-option ${preselectedCustomerId === c.id ? 'active' : ''}"
              data-action="pick-existing-customer"
              data-customer-id="${escapeAttr(c.id)}"
              data-testid="pick-customer-${escapeAttr(c.id)}"
            >
              <span>
                <strong>${escapeHtml(c.name || c.phone || c.email || 'Customer')}</strong>
                ${c.phone ? ` &middot; ${escapeHtml(c.phone)}` : ''}
                ${c.email ? ` &middot; ${escapeHtml(c.email)}` : ''}
              </span>
              <span class="panel-hint" style="margin:0;">
                ${bikes.length} bike${bikes.length === 1 ? '' : 's'}${bikesHint ? ` (${escapeHtml(bikesHint)})` : ''}
              </span>
            </button>
          `
        })
        .join('')

      resultsEl.querySelectorAll('[data-action="pick-existing-customer"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const custId = btn.getAttribute('data-customer-id') || ''
          if (!custId) return
          readCreateFormFieldsIntoDraft()
          preselectedCustomerId = custId
          newJobCustomerSearchQuery = ''
          const custObj =
            cachedCustomerIndex?.byId.get(custId) || localFirst.getCustomer(custId) || null
          const custBikes =
            cachedCustomerIndex?.bikesByCustomerId.get(custId) ||
            localFirst.getBikesForCustomer(custId)
          const firstBike = custBikes.length > 0 ? custBikes[0] : null
          preselectedBikeId = firstBike ? firstBike.id : ''
          prefillCustomerName = custObj?.name || firstBike?.customer?.name || ''
          prefillCustomerPhone =
            custObj?.phone || firstBike?.phone || firstBike?.customer?.phone || ''
          prefillCustomerEmail = custObj?.email || firstBike?.customer?.email || ''
          prefillMake = firstBike?.make || ''
          prefillModel = firstBike?.model || ''
          prefillBikeColor =
            firstBike?.color && firstBike.color.toLowerCase() !== '#33b679' ? firstBike.color : ''
          render()
          persistNewJobDraftToUrlHash()
        })
      })
    }

    const newJobCustomerSearchInput = wrapper.querySelector('#new-job-customer-search')
    if (newJobCustomerSearchInput) {
      renderNewJobCustomerResults()
      newJobCustomerSearchInput.addEventListener('input', (e) => {
        newJobCustomerSearchQuery = e.target.value
        renderNewJobCustomerResults()
      })
    }

    const clearSelectedCustomerBtn = wrapper.querySelector('#btn-clear-selected-customer')
    if (clearSelectedCustomerBtn) {
      clearSelectedCustomerBtn.addEventListener('click', () => {
        readCreateFormFieldsIntoDraft()
        preselectedCustomerId = ''
        preselectedBikeId = ''
        newJobCustomerSearchQuery = ''
        prefillCustomerName = ''
        prefillCustomerPhone = ''
        prefillCustomerEmail = ''
        prefillMake = ''
        prefillModel = ''
        prefillBikeColor = ''
        render()
        persistNewJobDraftToUrlHash()
        wrapper.querySelector('#new-customer-name')?.focus()
      })
    }

    const syncMaxPriceFromSelectedItems = () => {
      const partsTotal = pendingNewJobParts.reduce(
        (acc, item) => acc + ((+item.itemPrice || 0) + (+item.labourPrice || 0)) * (+item.num || 1),
        0
      )
      const baseTotal = partsTotal
      const nextVal =
        baseTotal > 0 ? (Math.round(baseTotal * 1.1 * 100) / 100).toFixed(2) : '45'
      newJobMaxPriceValue = nextVal
    }

    const renderNewJobStagedParts = () => {
      const stagedEl = wrapper.querySelector('#new-job-staged-parts')
      syncMaxPriceFromSelectedItems()
      if (!stagedEl) return
      if (pendingNewJobParts.length === 0) {
        stagedEl.innerHTML = ''
        return
      }
      const total = pendingNewJobParts.reduce(
        (acc, item) => acc + ((+item.itemPrice || 0) + (+item.labourPrice || 0)) * (+item.num || 1),
        0
      )
      stagedEl.innerHTML = `
        <div class="staged-parts-header">
          <strong>Selected Parts (${pendingNewJobParts.reduce((a, b) => a + (+b.num || 1), 0)})</strong>
          <span>Total: ${formatMoney(total, app)}</span>
        </div>
        ${pendingNewJobParts
          .map((item, idx) => {
            const lineTotal = ((+item.itemPrice || 0) + (+item.labourPrice || 0)) * (+item.num || 1)
            const descMd = item.jobDescription || ''
            return `
              <div class="staged-part-row" data-staged-part-id="${escapeAttr(item.partId)}" style="flex-wrap: wrap;">
                <span class="staged-part-title">${escapeAttr(item.title)}</span>
                <label class="staged-part-qty-wrap">
                  <span>Qty</span>
                  <input type="number" min="1" step="1" class="staged-part-qty" data-stage-qty-idx="${idx}" value="${item.num}" />
                </label>
                <span class="staged-part-price">${formatMoney(lineTotal, app)}</span>
                <button type="button" class="btn btn-text btn-sm" data-remove-staged-part="${idx}" title="Remove part">&times;</button>
                ${
                  descMd
                    ? `<div class="panel-hint" data-testid="staged-part-desc-${escapeAttr(item.partId)}" style="width:100%; margin: 4px 0 0; font-size:0.84rem;">${renderSafeMarkdown(descMd)}</div>`
                    : ''
                }
              </div>
            `
          })
          .join('')}
      `
      stagedEl.querySelectorAll('[data-stage-qty-idx]').forEach((qtyInp) => {
        qtyInp.addEventListener('change', (e) => {
          const idx = parseInt(qtyInp.getAttribute('data-stage-qty-idx'), 10)
          const nextQty = Math.max(1, parseInt(e.target.value || '1', 10) || 1)
          if (pendingNewJobParts[idx]) {
            pendingNewJobParts[idx].num = nextQty
            renderNewJobStagedParts()
            renderNewJobPartResults()
            persistNewJobDraftToUrlHash()
          }
        })
      })
      stagedEl.querySelectorAll('[data-remove-staged-part]').forEach((remBtn) => {
        remBtn.addEventListener('click', () => {
          const idx = parseInt(remBtn.getAttribute('data-remove-staged-part'), 10)
          pendingNewJobParts.splice(idx, 1)
          renderNewJobStagedParts()
          renderNewJobPartResults()
          persistNewJobDraftToUrlHash()
        })
      })
    }

    const renderNewJobPartResults = () => {
      const resultsEl = wrapper.querySelector('#new-job-part-results')
      if (!resultsEl) return
      const allParts = localFirst.getSelectablePartsForRole()
      if (allParts.length === 0) {
        if (localFirst.state.role === 'customer') {
          resultsEl.innerHTML = localFirst.getSelectedShopId()
            ? `<div class="panel-hint" style="margin:0;">No Customer Menu items yet. Enter a description below.</div>`
            : `<div class="panel-hint" style="margin:0;">Choose a shop on the homepage to load its menu.</div>`
        } else {
          resultsEl.innerHTML = `<div class="panel-hint" style="margin:0;">No shop parts yet. Add them in Parts or enter a custom item.</div>`
        }
        return
      }
      const bikeMake = (wrapper.querySelector('#new-bike-make')?.value || '').trim()
      const matches = filterPartsList(allParts, newJobPartSearchQuery, bikeMake)
      if (matches.length === 0) {
        resultsEl.innerHTML = `<div class="panel-hint" style="margin:0;">No parts match "${escapeAttr(newJobPartSearchQuery)}".</div>`
        return
      }
      const qtyByPartId = getPartQtyMap(pendingNewJobParts)
      resultsEl.innerHTML = renderGroupedPartResultsHtml(
        matches,
        bikeMake,
        (p, showCat) =>
          renderPartPickerRowHtml(p, {
            showCat,
            bikeMake,
            app,
            selectedQty: qtyByPartId.get(p.id) || 0,
            buttonAttrs: `data-action="stage-new-job-part" data-part-id="${escapeAttr(p.id)}"`,
            minusButtonAttrs: `data-action="unstage-new-job-part" data-part-id="${escapeAttr(p.id)}"`
          }),
        { catPath: newJobPartCatPath, qtyByPartId }
      )
      bindPartPickerNavigation(resultsEl, (nextPath) => {
        newJobPartCatPath = nextPath
        renderNewJobPartResults()
      })

      resultsEl.querySelectorAll('[data-action="stage-new-job-part"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const partId = btn.getAttribute('data-part-id') || ''
          const catPart = localFirst.getPart(partId)
          if (!catPart) return
          const existing = pendingNewJobParts.find((item) => item.partId === catPart.id)
          if (existing) {
            existing.num = (+existing.num || 1) + 1
          } else {
            pendingNewJobParts.push({
              partId: catPart.id,
              title: catPart.title,
              make: catPart.make || '',
              jobDescription: catPart.jobDescription || catPart.content || '',
              itemPrice: +catPart.itemPrice || 0,
              labourPrice: +catPart.labourPrice || 0,
              num: 1
            })
          }
          renderNewJobStagedParts()
          renderNewJobPartResults()
          persistNewJobDraftToUrlHash()
        })
      })

      resultsEl.querySelectorAll('[data-action="unstage-new-job-part"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const partId = btn.getAttribute('data-part-id') || ''
          const idx = pendingNewJobParts.findIndex((item) => item.partId === partId)
          if (idx < 0) return
          const curQty = +pendingNewJobParts[idx].num || 1
          if (curQty > 1) {
            pendingNewJobParts[idx].num = curQty - 1
          } else {
            pendingNewJobParts.splice(idx, 1)
          }
          renderNewJobStagedParts()
          renderNewJobPartResults()
          persistNewJobDraftToUrlHash()
        })
      })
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
        '#new-job-status',
        '#new-job-dropoff-time',
        '#new-job-notes'
      ]
      draftFieldIds.forEach((sel) => {
        const el = createJobPanelEl.querySelector(sel)
        if (!el) return
        el.addEventListener('input', persistNewJobDraftToUrlHash)
        el.addEventListener('change', persistNewJobDraftToUrlHash)
      })
      createJobPanelEl.querySelectorAll('[data-booking-triage-id]').forEach((chk) => {
        chk.addEventListener('change', persistNewJobDraftToUrlHash)
      })
    }

    const newJobPartSearchInput = wrapper.querySelector('#new-job-part-search')
    if (newJobPartSearchInput) {
      renderNewJobPartResults()
      renderNewJobStagedParts()
      newJobPartSearchInput.addEventListener('input', (e) => {
        newJobPartSearchQuery = e.target.value
        renderNewJobPartResults()
      })
      const newBikeMakeInput = wrapper.querySelector('#new-bike-make')
      if (newBikeMakeInput) {
        newBikeMakeInput.addEventListener('input', () => {
          renderNewJobPartResults()
        })
      }
    }

    const renderNewJobShopContext = () => {
      const contextWrap = wrapper.querySelector('#new-job-shop-context')
      if (!contextWrap) return
      const activeSelectedShopId = localFirst.getSelectedShopId()
      lastObservedSelectedShopId = activeSelectedShopId
      const saveBtn = wrapper.querySelector('#btn-save-job')
      if (saveBtn && localFirst.state.role === 'customer') {
        saveBtn.textContent = activeSelectedShopId ? 'Send Booking Request' : 'Save Job'
      }

      if (!activeSelectedShopId) {
        shopMenuLoadFor = ''
        contextWrap.innerHTML = `
          <div class="panel-hint" data-testid="new-job-shop-context">
            No shop selected. <a href="/">Choose a shop on the homepage</a> to send a booking request.
            You can still save this job locally.
          </div>
        `
        return
      }

      const availableShop = getMergedAvailableShopsForCustomer().find(
        (shop) => shop.shopId === activeSelectedShopId
      )
      const selectedShopInfo = localFirst.getSelectedShopInfo()
      const shopLabel =
        availableShop?.shopName || selectedShopInfo?.shopName || activeSelectedShopId
      const shouldLoadMenu = shopMenuLoadFor !== activeSelectedShopId
      if (shouldLoadMenu) {
        shopMenuLoadFor = activeSelectedShopId
        newJobShopImportStatus = `Loading Customer Menu from ${shopLabel}...`
      }

      contextWrap.innerHTML = `
        <div class="panel-hint" data-testid="new-job-shop-context">
          Booking shop: <strong>${escapeHtml(shopLabel)}</strong>
          <div id="new-job-shop-import-status" data-testid="new-job-shop-import-status" style="margin-top: 4px;">
            ${escapeHtml(newJobShopImportStatus || 'Loading verified Customer Menu...')}
          </div>
        </div>
      `

      if (!shouldLoadMenu) return
      localFirst
        .importPublicPartsForShop(activeSelectedShopId, availableShop?._bundle || null)
        .then((res) => {
          if (!wrapper.isConnected || localFirst.getSelectedShopId() !== activeSelectedShopId) return
          applyPendingDeepLinkParts()
          newJobShopImportStatus =
            res.partCount > 0
              ? `Loaded ${res.partCount} verified Customer Menu item(s) from ${shopLabel}.`
              : `${shopLabel} does not have a verified Customer Menu.`
          renderNewJobShopContext()
          renderNewJobStagedParts()
          renderNewJobPartResults()
        })
        .catch((err) => {
          if (!wrapper.isConnected || localFirst.getSelectedShopId() !== activeSelectedShopId) return
          newJobShopImportStatus = `Could not load Customer Menu from ${shopLabel}: ${err.message}`
          renderNewJobShopContext()
          renderNewJobPartResults()
        })
    }

    if (showCreateForm && localFirst.state.role === 'customer') {
      renderNewJobShopContext()
      syncCreateFormShopContext = () => {
        renderNewJobShopContext()
        renderNewJobStagedParts()
        renderNewJobPartResults()
      }
    } else {
      syncCreateFormShopContext = null
    }

    const toggleCreateBtn = wrapper.querySelector('#btn-toggle-create')
    if (toggleCreateBtn) {
      toggleCreateBtn.addEventListener('click', () => {
        showCreateForm = !showCreateForm
        if (!showCreateForm) {
          resetNewJobFormState({ clearHash: true })
        }
        showCustomersPanel = false
        showShopPages = false
        showImportForm = false
        showAddBikeForm = false
        showPartsCatalogue = false
        syncRouteUrl(showCreateForm ? '/jobs/new' : '/jobs')
        render()
      })
    }

    const toggleImportBtn = wrapper.querySelector('#btn-toggle-import')
    if (toggleImportBtn) {
      toggleImportBtn.addEventListener('click', () => {
        showImportForm = !showImportForm
        if (showCreateForm) {
          resetNewJobFormState({ clearHash: true })
        }
        showCreateForm = false
        showCustomersPanel = false
        showShopPages = false
        showAddBikeForm = false
        showPartsCatalogue = false
        syncRouteUrl('/jobs')
        render()
      })
    }

    const cancelCreateBtn = wrapper.querySelector('#btn-cancel-create')
    if (cancelCreateBtn) {
      cancelCreateBtn.addEventListener('click', () => {
        showCreateForm = false
        resetNewJobFormState({ clearHash: true })
        syncRouteUrl('/jobs')
        render()
      })
    }

    const cancelImportBtn = wrapper.querySelector('#btn-cancel-import')
    if (cancelImportBtn) {
      cancelImportBtn.addEventListener('click', () => {
        showImportForm = false
        render()
      })
    }

    const confirmImportBtn = wrapper.querySelector('#btn-confirm-import')
    if (confirmImportBtn) {
      confirmImportBtn.addEventListener('click', () => {
        const linkVal = wrapper.querySelector('#import-share-link')?.value || ''
        const pwdVal = wrapper.querySelector('#import-share-pwd')?.value || ''
        importSharedLinkOrCode(linkVal, pwdVal)
      })
    }

    const submitNewJob = ({ openTrackingQr = false } = {}) => {
      const chosenBikeId =
        wrapper.querySelector('#new-job-bike-select')?.value || preselectedBikeId || ''
      const make = wrapper.querySelector('#new-bike-make')?.value.trim() || ''
      const model = wrapper.querySelector('#new-bike-model')?.value.trim() || ''
      const custName = wrapper.querySelector('#new-customer-name')?.value.trim() || ''
      const custPhone = wrapper.querySelector('#new-customer-phone')?.value.trim() || ''
      const custEmail = wrapper.querySelector('#new-customer-email')?.value.trim() || ''
      const color = wrapper.querySelector('#new-bike-color')?.value || '#33B679'
      const due = wrapper.querySelector('#new-job-due')?.value || localFirst.getTodayKey()
      const initialStatus = wrapper.querySelector('#new-job-status')?.value || 'Booked'
      const maxPrice = parseFloat(newJobMaxPriceValue)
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

      let customerIdToUse = preselectedCustomerId || ''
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

      if (pendingNewJobParts.length > 0) {
        const baseTs = Date.now()
        pendingNewJobParts.forEach((item, idx) => {
          const itemPrice = +item.itemPrice || 0
          const labourPriceVal = +item.labourPrice || 0
          services.push({
            id: `prt_${baseTs}_${idx}`,
            type: 'part',
            partId: item.partId,
            title: item.title,
            ...(item.jobDescription ? { description: item.jobDescription } : {}),
            itemPrice,
            labourPrice: labourPriceVal,
            price: itemPrice + labourPriceVal,
            num: Math.max(1, parseInt(item.num || '1', 10) || 1)
          })
        })
      }

      const chosenShopIdForJob =
        localFirst.state.role === 'customer'
          ? localFirst.getSelectedShopId() || ''
          : localFirst.getActiveShopId()
      const chosenShopMeta = chosenShopIdForJob
        ? getMergedAvailableShopsForCustomer().find((s) => s.shopId === chosenShopIdForJob)
        : null
      const customerDropOffTime =
        wrapper.querySelector('#new-job-dropoff-time')?.value.trim() || ''
      const targetShopPk =
        chosenShopMeta?.publicKey ||
        (localFirst.state.role === 'customer' ? localFirst.getSelectedShopPublicKey() : '')
      const isStaffBooking = localFirst.state.role !== 'customer'
      const ownShopId = String(localFirst.state.profile?.shopId || '').trim()
      const isBookingIntoOwnShop =
        isStaffBooking ||
        Boolean(
          (ownShopId && chosenShopIdForJob && chosenShopIdForJob === ownShopId) ||
            (targetShopPk && localFirst.CLIENT_ID && targetShopPk === localFirst.CLIENT_ID)
        )
      const resolvedShopName =
        chosenShopMeta?.shopName ||
        (isBookingIntoOwnShop ? localFirst.state.profile?.shopName || '' : '')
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
        ...(chosenShopIdForJob ? { shopId: chosenShopIdForJob } : {}),
        ...(resolvedShopName ? { shopName: resolvedShopName } : {}),
        ...(targetShopPk ? { shopPublicKey: targetShopPk, ownerPublicKey: targetShopPk } : {}),
        ...(bookingBlock ? { booking: bookingBlock } : {}),
        bike: bikeIdToUse,
        theBike: { id: bikeIdToUse, make, model, color },
        ...(customerIdToUse ? { customerId: customerIdToUse } : {}),
        customer: { name: custName, phone: custPhone, email: custEmail },
        phone: custPhone,
        email: custEmail,
        services,
        ...(Number.isFinite(maxPrice) && maxPrice > 0 ? { maxPrice } : {}),
        due,
        status: initialStatus,
        createdAt: todayKey,
        updatedAt: Date.now(),
        logs: {
          [todayKey]: {
            count: 1,
            note: notes ? `[${initialStatus}] ${notes}` : `Status → ${initialStatus}`,
            status: initialStatus
          }
        }
      }

      if (openTrackingQr) {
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
      showCreateForm = false
      resetNewJobFormState({ clearHash: true })

      const isCustomerRole = localFirst.state.role === 'customer'
      const notifPerm =
        isCustomerRole && !openTrackingQr
          ? localFirst.getBrowserNotificationPermission()
          : 'unsupported'
      const shouldRedirectToNotifications = Boolean(
        isCustomerRole && !openTrackingQr && notifPerm === 'granted'
      )

      if (!shouldRedirectToNotifications) {
        syncRouteUrl('/jobs')
        if (isCustomerRole && !openTrackingQr && (notifPerm === 'default' || notifPerm === 'denied')) {
          pendingNotificationPromptJob = {
            id: newJob.id,
            name: jobName,
            denied: notifPerm === 'denied'
          }
        }
      }

      if (openTrackingQr) {
        activeShareModalJobId = newJob.id
        shareModalPrintMode = null
        localFirst
          .enableJobSharing(newJob.id, { allowOfflineFallback: true })
          .catch((err) => {
            console.warn('Offline or Firestore share upload warning:', err)
          })
          .finally(() => {
            if (activeShareModalJobId === newJob.id) {
              render()
            }
          })
        setBanner(`Booked in "${jobName}" — Customer Tracking QR ready!`, 'success')
      } else if (
        isCustomerRole &&
        !isBookingIntoOwnShop &&
        chosenShopIdForJob
      ) {
        const shopDisplay = resolvedShopName || chosenShopIdForJob
        const bookingEncKey =
          chosenShopMeta?.bookingEncryptionPublicKey ||
          (localFirst.state.selectedShopInfo?.shopId === chosenShopIdForJob
            ? localFirst.state.selectedShopInfo.bookingEncryptionPublicKey || ''
            : '')
        if (!shouldRedirectToNotifications) {
          setBanner(`Sending booking request to ${shopDisplay}...`, 'info')
        }
        localFirst
          .submitBookingRequestToShop(newJob.id, {
            shopId: chosenShopIdForJob,
            bookingEncryptionPublicKey: bookingEncKey
          })
          .then((res) => {
            if (!wrapper.isConnected) return
            if (res && res.sent) {
              setBanner(
                `Booking request sent to ${shopDisplay}! Waiting in their Pending Approval queue — you'll see a live update here once they accept or reply.`,
                'success'
              )
            } else if (res && res.queuedOffline) {
              setBanner(
                `Saved "${jobName}" locally — it will auto-send to ${shopDisplay} as soon as you're back online.`,
                'info'
              )
            } else {
              setBanner(
                `Saved job "${jobName}" locally! Use Share to send the booking link to ${shopDisplay}.`,
                'info'
              )
            }
          })
          .catch(() => {
            if (wrapper.isConnected) {
              setBanner(`Saved job "${jobName}" locally!`, 'info')
            }
          })
      } else if (!shouldRedirectToNotifications) {
        setBanner(`Saved job "${jobName}" locally!`, 'success')
      }

      if (shouldRedirectToNotifications) {
        navigateToNotificationsPage(newJob)
      }
    }

    const saveJobBtn = wrapper.querySelector('#btn-save-job')
    if (saveJobBtn) {
      saveJobBtn.addEventListener('click', () => submitNewJob({ openTrackingQr: false }))
    }

    const bookInQrBtn = wrapper.querySelector('#btn-book-in-qr')
    if (bookInQrBtn) {
      bookInQrBtn.addEventListener('click', () => submitNewJob({ openTrackingQr: true }))
    }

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

    wrapper.querySelectorAll('[data-status-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.getAttribute('data-status-filter')
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="change-status"]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const jobId = sel.getAttribute('data-job-id')
        localFirst.updateJobStatus(jobId, sel.value)
      })
    })

    wrapper.querySelectorAll('[data-action="mark-collected"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jobId = btn.getAttribute('data-job-id')
        localFirst.updateJobStatus(jobId, 'Collected', 'Handed over to customer at reception')
        setBanner('Bike marked as Collected and handed over to customer!', 'success')
      })
    })

    wrapper.querySelectorAll('[data-action="share-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jobId = btn.getAttribute('data-job-id')
        const job = (localFirst.state.jobs || []).find((h) => h.id === jobId)
        if (!job) return
        if (!job.sharing || !job.sharing.enabled) {
          if (!job.sharing) job.sharing = {}
          job.sharing.enabled = true
          job.sharing.docId = job.sharing.docId || localFirst.generateShareDocId()
          job.sharing.collection = job.sharing.docId
          job.sharing.password = job.sharing.password || localFirst.generateRandomPassword(16)
          job.sharing.editorSecret =
            job.sharing.editorSecret || localFirst.generateRandomPassword(16)
          job.sharing.enableChat = true
          localFirst.saveState(true)
          localFirst
            .enableJobSharing(jobId, { allowOfflineFallback: true })
            .catch((err) => {
              console.warn('Offline or Firestore share upload warning:', err)
            })
            .finally(() => {
              if (activeShareModalJobId === jobId) {
                render()
              }
            })
        }
        activeShareModalJobId = jobId
        shareModalPrintMode = null
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="delete-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jobId = btn.getAttribute('data-job-id')
        localFirst.deleteJob(jobId)
      })
    })

    const deskQrBtn = wrapper.querySelector('#btn-desk-checkin-qr')
    if (deskQrBtn) {
      deskQrBtn.addEventListener('click', () => {
        // Always ensure we have an unclaimed unique single-use Desk QR token
        if (!activeDeskCheckInToken || isDeskTokenClaimed(activeDeskCheckInToken)) {
          activeDeskCheckInToken = getOrCreateActiveDeskToken()
        }
        showDeskCheckInModal = true
        deskCheckInPrintPlacard = false
        const profile = localFirst.state?.profile || {}
        const hasBookingKey = Boolean(
          profile.bookingEncryptionPublicKey && profile.bookingEncryptionPrivateKeyJwk
        )
        const hasClientId = Boolean(localFirst.CLIENT_ID)
        if (hasBookingKey && hasClientId) {
          deskCheckInKeyReady = true
          localFirst.startShopBookingInboxListener?.().catch(() => {})
          render()
          return
        }
        deskCheckInKeyReady = false
        render()
        Promise.all([
          localFirst.CryptoKeys.getOrCreateUserKeyPair(),
          hasBookingKey
            ? Promise.resolve({
                publicKeyBase64: profile.bookingEncryptionPublicKey,
                privateKeyJwk: profile.bookingEncryptionPrivateKeyJwk
              })
            : localFirst.CryptoKeys.getOrCreateBookingKeyPair()
        ])
          .then(([userKp, bookingKp]) => {
            if (userKp?.publicKeyBase64) {
              localFirst.CLIENT_ID = userKp.publicKeyBase64
            }
            if (
              bookingKp?.publicKeyBase64 &&
              bookingKp?.privateKeyJwk &&
              localFirst.state?.profile
            ) {
              const changed =
                localFirst.state.profile.bookingEncryptionPublicKey !== bookingKp.publicKeyBase64 ||
                localFirst.state.profile.bookingEncryptionPrivateKeyJwk !== bookingKp.privateKeyJwk
              if (changed) {
                localFirst.state.profile.bookingEncryptionPublicKey = bookingKp.publicKeyBase64
                localFirst.state.profile.bookingEncryptionPrivateKeyJwk = bookingKp.privateKeyJwk
                localFirst.saveState()
              }
            }
            localFirst.startShopBookingInboxListener?.().catch(() => {})
          })
          .catch(() => {})
          .finally(() => {
            deskCheckInKeyReady = true
            if (showDeskCheckInModal) render()
          })
      })
    }

    bindDeskCheckInModalEvents(wrapper, {
      onClose: () => {
        showDeskCheckInModal = false
        deskCheckInPrintPlacard = false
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

  handleUrlShareImport()
  render()

  const safeBackgroundRender = () => {
    if (isPointerActiveInWrapper) {
      pendingBackgroundRender = true
      return
    }
    render()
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
      ensurePublicShopsSubscription()
      ensureShopBookingInboxSubscription()
    }
    if (
      detail &&
      (detail.type === 'multi_device_sync' || detail.type === 'public_shop_published')
    ) {
      ensureShopBookingInboxSubscription()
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

  ensurePublicShopsSubscription()
  ensureShopBookingInboxSubscription()

  return () => {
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
