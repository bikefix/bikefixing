import localFirst from '../../localFirst.js'
import {
  checkURLHashForDeviceSync,
  navigateApp,
  preserveEmulatorQuery,
  writeNewJobDraftToUrlHash
} from '../viewUtils.js'
import { emptyOtherDraft } from '../../otherPart.js'
import { formatUserError } from '../../core/errorMessages.js'
import { primeFreewheelAudio } from '../../core/freewheelSound.js'
import { getOrCreateActiveDeskToken, isDeskTokenClaimed } from './deskCheckInToken.js'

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

export function createJobsViewHelpers(wrapper, ctx) {
  function prepareDeskCheckInPage() {
    if (!ctx.activeDeskCheckInToken || isDeskTokenClaimed(ctx.activeDeskCheckInToken)) {
      ctx.activeDeskCheckInToken = getOrCreateActiveDeskToken()
    }
    const profile = localFirst.state?.profile || {}
    const hasBookingKey = Boolean(
      profile.bookingEncryptionPublicKey && profile.bookingEncryptionPrivateKeyJwk
    )
    const hasClientId = Boolean(localFirst.CLIENT_ID)
    if (hasBookingKey && hasClientId) {
      ctx.deskCheckInKeyReady = true
      localFirst.startShopBookingInboxListener?.().catch(() => {})
      return
    }
    ctx.deskCheckInKeyReady = false
    if (ctx.deskCheckInInitInFlight) return
    ctx.deskCheckInInitInFlight = true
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
        ctx.deskCheckInInitInFlight = false
        ctx.deskCheckInKeyReady = true
        if (ctx.showDeskCheckInModal && !ctx.destroyed) ctx.render()
      })
  }

  function ensurePublicShopsSubscription() {
    if (ctx.unsubPublicShops) return
    if (
      localFirst.state?.role === 'customer' &&
      ctx.app &&
      typeof ctx.app.getPublicShops === 'function'
    ) {
      ctx.unsubPublicShops = ctx.app.getPublicShops((shops) => {
        ctx.remotePublicShops = Array.isArray(shops) ? shops : []
        if (
          ctx.showCreateForm &&
          localFirst.state.role === 'customer' &&
          typeof ctx.syncCreateFormShopContext === 'function'
        ) {
          ctx.syncCreateFormShopContext()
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
    const usedRouter = navigateApp(ctx.app, fullUrl, { allowLocationFallback: false })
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
      !ctx.app ||
      !ctx.app.router ||
      typeof window === 'undefined' ||
      !window.history ||
      typeof window.history.pushState !== 'function'
    ) {
      return
    }
    const cleanTarget = String(targetPath || '/jobs').replace(/\/+$/, '') || '/'
    const curPath = (window.location.pathname || '/').replace(/\/+$/, '') || '/'
    if (curPath === cleanTarget) return
    if (typeof ctx.app.router.record === 'function') {
      ctx.app.router.record(preserveEmulatorQuery(cleanTarget))
    } else {
      window.history.pushState(window.history.state || {}, '', preserveEmulatorQuery(cleanTarget))
    }
    if (ctx.app.route) {
      ctx.app.route.path = cleanTarget
    }
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: { path: cleanTarget } }))
    }
  }

  function resetNewJobFormState({ clearHash = true } = {}) {
    ctx.preselectedBikeId = ''
    ctx.preselectedCustomerId = ''
    ctx.explicitNewBikeForCustomer = false
    ctx.newJobCustomerSearchQuery = ''
    ctx.prefillMake = ''
    ctx.prefillModel = ''
    ctx.prefillCustomerName = ''
    ctx.prefillCustomerPhone = ''
    ctx.prefillCustomerEmail = ''
    ctx.prefillBikeColor = ''
    ctx.prefillDue = ''
    ctx.prefillStatus = ''
    ctx.prefillDropOff = ''
    ctx.prefillNotes = ''
    ctx.prefillTriage = []
    ctx.pendingNewJobParts = []
    ctx.pendingDeepLinkParts = []
    ctx.newJobPartSearchQuery = ''
    ctx.newJobPartCatPath = ''
    ctx.newJobOtherFormOpen = false
    ctx.newJobOtherDraft = emptyOtherDraft()
    ctx.newJobMaxPriceValue = '45'
    ctx.bookingShopId = ''
    ctx.bookingShopPublicKey = ''
    ctx.bookingShopInfo = null
    ctx.skipBookingShop = false
    ctx.shopMenuLoadFor = ''
    ctx.newJobShopImportStatus = ''
    if (clearHash) {
      writeNewJobDraftToUrlHash(null)
    }
  }

  function applyPendingDeepLinkParts() {
    if (ctx.pendingDeepLinkParts.length === 0) return
    const selectable = localFirst.getSelectablePartsForRole(
      ctx.bookingShopId || '',
      ctx.bookingShopPublicKey || ''
    )
    const isStaff = localFirst.state?.role && localFirst.state.role !== 'customer'
    const remaining = []
    ctx.pendingDeepLinkParts.forEach((entry) => {
      if (entry?.type === 'other' && String(entry.title || '').trim()) {
        ctx.pendingNewJobParts.push({
          partId: ctx.createCustomPartId(),
          custom: true,
          title: String(entry.title).trim(),
          itemPrice: Math.max(0, Number(entry.itemPrice) || 0),
          labourPrice: Math.max(0, Number(entry.labourPrice) || 0),
          num: Math.max(1, parseInt(entry.num || 1, 10) || 1),
          awaitingStatus: entry.awaitingStatus || ''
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
      const existing = ctx.pendingNewJobParts.find((item) => item.partId === catPart.id)
      if (existing) {
        existing.num = qty
        if (entry?.awaitingStatus) existing.awaitingStatus = entry.awaitingStatus
      } else {
        ctx.pendingNewJobParts.push({
          partId: catPart.id,
          title: catPart.title,
          make: catPart.make || '',
          jobDescription: catPart.jobDescription || catPart.content || '',
          itemPrice: +catPart.itemPrice || 0,
          labourPrice: +catPart.labourPrice || 0,
          num: qty,
          awaitingStatus: entry?.awaitingStatus || ''
        })
      }
    })
    ctx.pendingDeepLinkParts = remaining
  }

  function activateDeepLinkedShop(targetShop) {
    if (!targetShop || localFirst.isWorkshopStaffRole()) return
    ctx.bookingShopId = targetShop
    ctx.skipBookingShop = false
    ctx.shopMenuLoadFor = ''
    ctx.newJobShopImportStatus = ''
    if (typeof localFirst.importPublicPartsForShop === 'function') {
      localFirst
        .importPublicPartsForShop(targetShop)
        .then((res) => {
          if (!wrapper.isConnected || ctx.bookingShopId !== targetShop) return
          if (res?.ownerPublicKey) ctx.bookingShopPublicKey = res.ownerPublicKey
          if (res?.shopInfo) ctx.bookingShopInfo = res.shopInfo
          applyPendingDeepLinkParts()
          if (ctx.showCreateForm && typeof ctx.syncCreateFormShopContext === 'function') {
            ctx.syncCreateFormShopContext()
          } else {
            ctx.render()
          }
        })
        .catch(() => {})
    }
  }

  if (ctx.pendingDeepLinkShopId) {
    if (localFirst.isWorkshopStaffRole()) {
      ctx.pendingDeepLinkShopId = ''
    } else if (localFirst.hasRole()) {
      activateDeepLinkedShop(ctx.pendingDeepLinkShopId)
      ctx.pendingDeepLinkShopId = ''
    }
  }
  applyPendingDeepLinkParts()

  function setBanner(msg, type = 'info') {
    ctx.statusBannerMsg = msg
    ctx.statusBannerType = type
    ctx.render()
  }

  function getMergedAvailableShopsForCustomer() {
    const base = localFirst.getAvailableShops()
    const byId = new Map(base.map((s) => [s.shopId, { ...s }]))
    ;(ctx.remotePublicShops || []).forEach((b) => {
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
        ctx.showImportForm = true
        setBanner(`Enter the share key/password to unlock shared job ${docId}.`, 'info')
        return
      }
      if (wasFreshDevice && isCustomerTrackingQrScan) {
        ctx.isImportingCustomerQr = true
        ctx.customerQrImportError = ''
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

      // Participant registration can wait on the emulator/Cloud Function. It must not
      // block decryption and rendering of an already-verifiable read-only tracking job.
      Promise.resolve(preStep).catch(() => null)

      let importSettled = false
      let retryTimer = null

      const finishImportError = (err) => {
        if (importSettled) return
        importSettled = true
        if (retryTimer) clearTimeout(retryTimer)
        const friendly = formatUserError(err, { kind: 'shared_job' })
        if (ctx.isImportingCustomerQr) {
          ctx.isImportingCustomerQr = false
          ctx.customerQrImportError = friendly
          ctx.render()
          return
        }
        setBanner(friendly, 'error')
      }

      const downloadOnce = () =>
        localFirst.SyncTargets.Firestore.downloadPerHabitBackup(docId, pwdToUse, {
          readOnly: isInvite ? false : readOnly
        })

      const handleDownloadedJob = (decryptedJob) => {
        if (importSettled) return
          if (!decryptedJob) throw new Error('Could not load shared job')
          importSettled = true
          if (retryTimer) clearTimeout(retryTimer)
          if (!localFirst.hasRole() && isCustomerTrackingQrScan) {
            const custDisplayName =
              String(decryptedJob.customer?.name || '').trim() || 'Cyclist'
            localFirst.setRole('customer', { displayName: custDisplayName })
            if (ctx.app) {
              ctx.app.user = {
                uid: localFirst.CLIENT_ID,
                role: 'customer',
                displayName: custDisplayName
              }
            }
          }
          decryptedJob.jobContext =
            localFirst.state.role === 'customer' ? 'personal' : 'workshop'
          const savePromise = localFirst.saveJob(decryptedJob)
          localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
          ctx.isImportingCustomerQr = false
          ctx.customerQrImportError = ''
          if (isCustomerTrackingQrScan && ctx.app && ctx.app.router && typeof ctx.app.router.replace === 'function') {
            const qs =
              typeof window !== 'undefined' && window.location ? window.location.search || '' : ''
            ctx.app.router.replace(`/jobs/${encodeURIComponent(decryptedJob.id)}${qs}`)
          } else {
            setBanner(
              `Shared job "${decryptedJob.name}" verified & saved locally!`,
              'success'
            )
          }
          return savePromise.catch(() => false)
      }

      const attemptImport = () =>
        downloadOnce()
          .then((decryptedJob) => {
            if (importSettled) return
            return handleDownloadedJob(decryptedJob)
          })
          .catch((err) => {
            if (!importSettled) finishImportError(err)
          })

      retryTimer = setTimeout(() => {
        if (!importSettled) attemptImport()
      }, 30000)
      attemptImport()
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
        decryptedJob.jobContext =
          localFirst.state.role === 'customer' ? 'personal' : 'workshop'
        return localFirst.saveJob(decryptedJob).then(() => {
          localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
          ctx.showImportForm = false
          setBanner(`Verified and imported shared job "${decryptedJob.name}"!`, 'success')
        })
      })
      .catch((err) => {
        setBanner(formatUserError(err, { kind: 'shared_job' }), 'error')
      })
  }


  return {
    prepareDeskCheckInPage,
    ensurePublicShopsSubscription,
    ensureShopBookingInboxSubscription,
    navigateToNotificationsPage,
    syncRouteUrl,
    resetNewJobFormState,
    applyPendingDeepLinkParts,
    activateDeepLinkedShop,
    setBanner,
    getMergedAvailableShopsForCustomer,
    handleUrlShareImport,
    importSharedLinkOrCode,
  }
}
