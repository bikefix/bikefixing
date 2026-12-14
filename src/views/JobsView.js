import localFirst, { STATUSES, getStatus } from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import { emptyOtherDraft } from '../otherPart.js'
import { bindProfileConflictEvents } from '../conflictPrompt.js'
import { formatUserError } from '../core/errorMessages.js'
import { primeFreewheelAudio } from '../core/freewheelSound.js'
import {
  escapeHtml,
  roleLabelFor,
  slugToShopId,
  checkURLHashForDeviceSync,
  preserveEmulatorQuery,
  navigateApp,
  verifySignOffBadges,
  parseNewJobDraftFromHash,
  writeNewJobDraftToUrlHash
} from './viewUtils.js'
import { bindShareModalEvents } from './jobs/ShareModal.js'
import { renderCreateJobFormHtml } from './jobs/createJobFormHtml.js'
import { renderJobsDashboardHtml } from './jobs/dashboardHtml.js'
import {
  bindDeskCheckInModalEvents,
  getOrCreateActiveDeskToken,
  rotateActiveDeskToken,
  isDeskTokenClaimed
} from './jobs/DeskCheckInModal.js'
import { bindAwaitingPartsEvents } from './jobs/AwaitingPartsPanel.js'
import { bindJobsDashboardEvents } from './jobs/dashboardEvents.js'
import { bindNewJobFormEvents } from './jobs/newJobFormEvents.js'
import { buildCustomerIndex } from './jobs/CustomersPanel.js'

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

  function prepareDeskCheckInPage() {
    if (!activeDeskCheckInToken || isDeskTokenClaimed(activeDeskCheckInToken)) {
      activeDeskCheckInToken = getOrCreateActiveDeskToken()
    }
    const profile = localFirst.state?.profile || {}
    const hasBookingKey = Boolean(
      profile.bookingEncryptionPublicKey && profile.bookingEncryptionPrivateKeyJwk
    )
    const hasClientId = Boolean(localFirst.CLIENT_ID)
    if (hasBookingKey && hasClientId) {
      deskCheckInKeyReady = true
      localFirst.startShopBookingInboxListener?.().catch(() => {})
      return
    }
    deskCheckInKeyReady = false
    if (deskCheckInInitInFlight) return
    deskCheckInInitInFlight = true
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
        deskCheckInInitInFlight = false
        deskCheckInKeyReady = true
        if (showDeskCheckInModal && !destroyed) render()
      })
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
      window.history.pushState(window.history.state || {}, '', fullUrl)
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
    if (typeof app.router.record === 'function') {
      app.router.record(preserveEmulatorQuery(cleanTarget))
    } else {
      window.history.pushState(window.history.state || {}, '', preserveEmulatorQuery(cleanTarget))
    }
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
    explicitNewBikeForCustomer = false
    newJobCustomerSearchQuery = ''
    newJobCustomerPath = []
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
    newJobOtherFormOpen = false
    newJobOtherDraft = emptyOtherDraft()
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
      if (entry?.type === 'other' && String(entry.title || '').trim()) {
        pendingNewJobParts.push({
          partId: createCustomPartId(),
          custom: true,
          title: String(entry.title).trim(),
          itemPrice: Math.max(0, Number(entry.itemPrice) || 0),
          labourPrice: Math.max(0, Number(entry.labourPrice) || 0),
          num: Math.max(1, parseInt(entry.num || 1, 10) || 1)
        })
        return
      }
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
    if (!targetShop || localFirst.isWorkshopStaffRole()) return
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
    if (localFirst.isWorkshopStaffRole()) {
      pendingDeepLinkShopId = ''
    } else if (localFirst.hasRole()) {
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
        instantBookingEnabled:
          b.instantBookingEnabled !== undefined
            ? Boolean(b.instantBookingEnabled)
            : Boolean(existing?.instantBookingEnabled),
        instantBookingSince:
          b.instantBookingSince !== undefined
            ? String(b.instantBookingSince || '').trim()
            : String(existing?.instantBookingSince || '').trim(),
        instantBookingUpdatedAt:
          Number(b.instantBookingUpdatedAt || 0) ||
          Number(existing?.instantBookingUpdatedAt || 0) ||
          0,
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
            if (!localFirst.isWorkshopStaffRole()) {
              activateDeepLinkedShop(targetShop)
            }
          }
          applyPendingDeepLinkParts()
          handleUrlShareImport()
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
            syncRouteUrl('/desk-qr')
            prepareDeskCheckInPage()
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
        prepareDeskCheckInPage()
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
      setBanner(
        `Saved chosen shop details (${resolved.shopName || 'Shop'}${resolved.openingHours ? ` • ${resolved.openingHours}` : ''}) and synced across devices.`,
        'success'
      )
    })

    const ctx = {
      app,
      render,
      setBanner,
      resetNewJobFormState,
      syncRouteUrl,
      navigateToNotificationsPage,
      applyPendingDeepLinkParts,
      createCustomPartId,
      getMergedAvailableShopsForCustomer,
      importSharedLinkOrCode
    }
    Object.defineProperties(ctx, {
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
    customerSearchQuery: {
      get: () => customerSearchQuery,
      set: (value) => {
        customerSearchQuery = value
      }
    },
    deskCheckInPrintPlacard: {
      get: () => deskCheckInPrintPlacard,
      set: (value) => {
        deskCheckInPrintPlacard = value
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
    isInShopOwnerSetup: {
      get: () => isInShopOwnerSetup,
      set: (value) => {
        isInShopOwnerSetup = value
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
    activeShareModalJobId: {
      get: () => activeShareModalJobId,
      set: (value) => {
        activeShareModalJobId = value
      }
    },
    lastObservedSelectedShopId: {
      get: () => lastObservedSelectedShopId,
      set: (value) => {
        lastObservedSelectedShopId = value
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
    pendingDeepLinkParts: {
      get: () => pendingDeepLinkParts,
      set: (value) => {
        pendingDeepLinkParts = value
      }
    },
    pendingNewJobParts: {
      get: () => pendingNewJobParts,
      set: (value) => {
        pendingNewJobParts = value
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
    syncCreateFormShopContext: {
      get: () => syncCreateFormShopContext,
      set: (value) => {
        syncCreateFormShopContext = value
      }
    },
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
        syncRouteUrl('/jobs')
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
