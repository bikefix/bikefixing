import localFirst, {
  STATUSES,
  IN_SHOP_STATUSES,
  getStatus,
  getJobPricingBreakdown
} from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import { filterPartsList, renderGroupedPartResultsHtml } from '../partPicker.js'
import {
  ASPECT_RATIO_PRESETS,
  loadImageFromFile,
  processImageSource
} from '../imageProcessor.js'
import { renderSafeMarkdown } from '../markdown.js'
import { renderProfileConflictCardHtml, bindProfileConflictEvents } from '../conflictPrompt.js'
import {
  formatMoney,
  escapeAttr,
  calcPrice,
  roleLabelFor,
  roleIconFor,
  slugToShopId,
  getShopStorefrontPath,
  getShopBookingPath,
  checkURLHashForDeviceSync,
  triggerFileDownload,
  renderPartPickerRowHtml,
  sanitizePartImageSrc
} from './viewUtils.js'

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

  let statusFilter = 'All'
  let bikeFilterId = ''
  let searchQuery = ''
  let showCreateForm = initialRouteSection === 'new-job'
  let preselectedBikeId = initialRouteSection === 'new-job' ? (initialQuery.bike || '').trim() : ''
  let prefillMake = initialRouteSection === 'new-job' ? (initialQuery.make || '').trim() : ''
  let prefillModel = initialRouteSection === 'new-job' ? (initialQuery.model || '').trim() : ''
  let prefillDropOff = initialRouteSection === 'new-job' ? (initialQuery.dropoff || '').trim() : ''
  let prefillNotes = initialRouteSection === 'new-job' ? (initialQuery.notes || '').trim() : ''
  let pendingDeepLinkShopId =
    initialRouteSection === 'new-job'
      ? routeShopId || (initialQuery.shop || '').trim()
      : ''
  let pendingDeepLinkPartIds =
    initialRouteSection === 'new-job' && initialQuery.parts
      ? String(initialQuery.parts)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : []
  let pendingNewJobParts = []
  let newJobPartSearchQuery = ''
  let userEditedMaxPrice = false
  let newJobMaxPriceValue = '45'
  let remotePublicShops = []
  let newJobShopImportStatus = ''
  let lastObservedSelectedShopId = localFirst.getSelectedShopId()
  let syncCreateFormShopPicker = null
  const quickPartSearchByJobId = {}
  let showAddBikeForm = false
  let showPartsCatalogue = initialRouteSection === 'parts'
  let showShopPages = initialRouteSection === 'pages'
  let editingShopPageId =
    initialRouteSection === 'pages' ? (initialQuery.edit || '').trim() || null : null
  let partsSearchQuery = ''
  let editingBikeId = null
  let editingPartId = null
  let editingJobId = null
  let expandedBikeHistoryId = null
  let expandedJobPartsLabourId = null
  let showImportForm = false
  let showRoleSwitcher = false
  let isInShopOwnerSetup = false
  let activeShareModalJobId = null
  let backupBannerDismissed = false
  let statusBannerMsg = ''
  let statusBannerType = 'info'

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
    const curParams = new URLSearchParams(window.location.search)
    const keepEmulator = curParams.get('emulator') === '1' ? '?emulator=1' : ''
    window.history.pushState({}, '', `${cleanTarget}${keepEmulator}`)
    if (app.route) {
      app.route.path = cleanTarget
    }
    if (typeof window.dispatchEvent === 'function') {
      window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: { path: cleanTarget } }))
    }
  }

  function applyPendingDeepLinkParts() {
    if (pendingDeepLinkPartIds.length === 0) return
    const selectable = localFirst.getSelectablePartsForRole()
    if (!selectable || selectable.length === 0) return
    const remaining = []
    pendingDeepLinkPartIds.forEach((pid) => {
      const catPart = selectable.find((p) => p && p.id === pid)
      if (!catPart) {
        remaining.push(pid)
        return
      }
      if (!pendingNewJobParts.some((item) => item.partId === catPart.id)) {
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
    })
    pendingDeepLinkPartIds = remaining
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
          if (showCreateForm && typeof syncCreateFormShopPicker === 'function') {
            syncCreateFormShopPicker()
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
              `Personal Device Connected! Master Passphrase & Multi-Device Sync configured (Channel ${res.code}).`,
              'success'
            )
          }
        })
        .catch((err) => {
          setBanner(`Device pairing error: ${err.message || err}`, 'error')
        })
      return
    }

    const shareInfo = parseShareHashOrQuery()
    if (!shareInfo || !shareInfo.docId) return

    const { isInvite, docId, token, password, readOnly, chat } = shareInfo
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState({}, '', window.location.pathname)
    }

    const importJob = (pwdToUse) => {
      if (!pwdToUse) {
        showImportForm = true
        setBanner(`Enter the share key/password to unlock shared job ${docId}.`, 'info')
        return
      }
      setBanner('Verifying ECDSA signature & decrypting shared job...', 'info')
      const preStep =
        isInvite && token
          ? localFirst.SyncTargets.Firestore.redeemShareInviteToken(docId, token)
          : chat
            ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId)
            : Promise.resolve()

      preStep
        .then(() =>
          localFirst.SyncTargets.Firestore.downloadPerHabitBackup(docId, pwdToUse, {
            readOnly: isInvite ? false : readOnly
          })
        )
        .then((decryptedJob) => {
          if (!decryptedJob) throw new Error('Could not load shared job')
          return localFirst.saveJob(decryptedJob).then(() => {
            localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
            setBanner(
              `Shared job "${decryptedJob.name}" verified & saved locally!`,
              'success'
            )
          })
        })
        .catch((err) => {
          setBanner(`Failed to import shared job: ${err.message || err}`, 'error')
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

    setBanner('Verifying cryptographic signature & decrypting shared job...', 'info')
    const preStep = token
      ? localFirst.SyncTargets.Firestore.redeemShareInviteToken(docId, token)
      : chat
        ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId)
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
        setBanner(`Verification or decryption failed: ${err.message || err}`, 'error')
      })
  }

  function render() {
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
    const partsCatalogue = localFirst.getPartsCatalogue()
    const selectedBikeForCreate = preselectedBikeId ? localFirst.getBike(preselectedBikeId) : null

    const filteredJobs = roleVisibleJobs.filter((job) => {
      const st = getStatus(job)
      if ((isShop || isReceptionist) && statusFilter !== 'All' && st !== statusFilter) return false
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
    })

    const headingTitle = showShopPages
      ? 'Shop Pages'
      : showPartsCatalogue
        ? 'Parts Catalogue'
        : showCreateForm
          ? isCustomer
            ? 'Book a Repair Job'
            : 'Add Workshop Job'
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
              ${
                showCreateForm || showPartsCatalogue || showShopPages
                  ? `<a href="/jobs" class="local-first-pill" data-testid="nav-all-jobs-pill">&larr; All Jobs</a>`
                  : ''
              }
            </div>
          </div>
          <div class="jobs-header-actions">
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
            <button type="button" id="btn-toggle-add-bike" class="btn btn-secondary" data-testid="btn-add-bike">
              + Bike
            </button>
            <button type="button" id="btn-toggle-import" class="btn btn-secondary">
              ${isCustomer ? 'Track' : 'Import'}
            </button>
            ${
              isShop || isReceptionist || isCustomer
                ? `
              <button type="button" id="btn-toggle-create" class="btn btn-primary" data-testid="btn-new-job">
                + Job
              </button>
            `
                : ''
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
        ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}

        ${
          isCustomer
            ? (() => {
                const decidedJobs = (localFirst.state.jobs || []).filter(
                  (j) =>
                    j &&
                    j.booking &&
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
                      <strong>Not listed on the public map yet:</strong> Your bike shop will not appear on the customer map until you have <strong>opening hours</strong>, at least one item on your <strong>Customer Menu</strong>, and your Customer Menu <strong>synced to the cloud</strong>.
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
                  <span>&#9888;&#65039; Data is stored only on this browser. Enable Sync or export a backup to avoid losing workshop records.</span>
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

        ${
          isShop
            ? `
          <div class="jobs-filters" data-testid="shop-jobs-filter-bar">
            <input
              type="search"
              id="jobs-search-input"
              class="jobs-search-input"
              placeholder="Search bike make, model, customer, service..."
              value="${searchQuery.replace(/"/g, '&quot;')}"
            />
            <div class="status-tabs">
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
            <div class="job-meta-row" style="margin-bottom: 10px;">
              <span><strong>In Shop:</strong> <span data-testid="receptionist-total-inshop">${receptionistSummary.totalInShop}</span></span>
              <span><strong>Ready:</strong> <span data-testid="receptionist-ready-count">${receptionistSummary.Ready}</span></span>
              <span><strong>Awaiting Customer:</strong> <span data-testid="receptionist-awaiting-customer-count">${receptionistSummary.AwaitingCustomer}</span></span>
              <span><strong>Awaiting Parts:</strong> <span data-testid="receptionist-awaiting-parts-count">${receptionistSummary.AwaitingParts}</span></span>
              <span><strong>Workshop:</strong> <span data-testid="receptionist-workshop-count">${receptionistSummary.ToDo + receptionistSummary.Booked}</span></span>
            </div>
            <input
              type="search"
              id="jobs-search-input"
              class="jobs-search-input"
              placeholder="Search name, phone, email, or bike..."
              value="${searchQuery.replace(/"/g, '&quot;')}"
            />
            <div class="status-tabs">
              ${['All', ...IN_SHOP_STATUSES]
                .map(
                  (st) => `
                    <button
                      type="button"
                      class="status-tab ${statusFilter === st ? 'active' : ''}"
                      data-status-filter="${st}"
                    >
                      ${st === 'All' ? `All (${receptionistSummary.totalInShop})` : `${st} (${receptionistSummary[st] || 0})`}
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
              : isMechanic
                ? `
          <div class="jobs-filters" data-testid="mechanic-todo-banner">
            <span class="panel-hint">
              Showing only jobs currently marked <strong>ToDo</strong> (${filteredJobs.length} job${filteredJobs.length === 1 ? '' : 's'} in queue).
            </span>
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
            <h2>Shop Pages (Bike Shop Owner Only)</h2>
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
            <h2>Parts Catalogue (Bike Shop Staff Only)</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              Customers don&rsquo;t need a personal parts list &mdash; choose a bike shop when booking a job to browse their verified Customer Menu.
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
          ? (() => {
              const myShopId = localFirst.getActiveShopId()
              const myShopPages = localFirst.getShopPages(myShopId, [], {
                includeUnpublished: true
              })
              const publishedPagesCount = myShopPages.filter((p) => p.published !== false).length
              const draftPagesCount = myShopPages.length - publishedPagesCount
              const editingPage = editingShopPageId
                ? myShopPages.find((p) => p.id === editingShopPageId)
                : null
              const knownUrls = Array.from(
                new Set([
                  '/',
                  '/repairs',
                  '/servicing',
                  '/contact',
                  ...myShopPages.map((p) => p.url).filter(Boolean)
                ])
              )
              return `
                <div class="card edit-card jobs-panel" data-testid="shop-pages-panel">
                  <div class="card-title job-card-header">
                    <div>
                      <h2>Shop Page Content</h2>
                      <span class="panel-hint">
                        Add content blocks to pages. Customers who select <strong>${escapeAttr(localFirst.state.profile?.shopName || displayName || 'your shop')}</strong> will see your content on matching pages.
                        ${myShopId ? ` <a href="${escapeAttr(getShopStorefrontPath(myShopId))}">Preview Storefront</a> &bull; Booking URL: <a href="${escapeAttr(getShopBookingPath(myShopId))}"><code>${escapeAttr(getShopBookingPath(myShopId))}</code></a>` : ''}
                      </span>
                    </div>
                    <button type="button" id="btn-close-shop-pages" class="btn btn-text btn-sm">Close</button>
                  </div>
                  <div class="card-text">
                    <div class="job-meta-row" style="margin-bottom: 12px; padding: 8px 10px; background: rgba(15,23,42,0.03); border-radius: 8px;">
                      <span>
                        <strong>Public Share (Signed Only):</strong>
                        ${publishedPagesCount} published page(s)${draftPagesCount > 0 ? ` (${draftPagesCount} private draft${draftPagesCount === 1 ? '' : 's'})` : ''},
                        ${localFirst.getPartsCatalogue(myShopId).filter((p) => p.customerSelectable).length} Customer Menu item(s)
                        ${localFirst.state.profile?.geohash ? ` &bull; Map Pin: <code>${escapeAttr(localFirst.state.profile.geohash)}</code>` : ' &bull; <a href="/profile">Set Map Pin</a>'}
                      </span>
                      <span style="display:inline-flex; flex-wrap:wrap; gap:6px;">
                        <button type="button" id="btn-publish-public-shop" class="btn btn-secondary btn-sm" data-testid="btn-publish-public-shop">
                          Publish Public Share
                        </button>
                        <button type="button" id="btn-remove-public-shop" class="btn btn-text btn-sm" data-testid="btn-remove-public-shop" title="Remove your public shop data from the cloud (requires this shop's private key)">
                          Remove Public Data
                        </button>
                      </span>
                      <span class="panel-hint" style="margin:0;">
                        <strong>Internal Shop Data (Encrypted):</strong> Unpublished draft pages, jobs, bikes, customer info &amp; part costs stay AES-256-GCM encrypted in <a href="/sync">Data Sync</a>.
                      </span>
                    </div>
                    <div class="form-row-3">
                      <label class="form-field">
                        <span>Page URL</span>
                        <input
                          type="text"
                          id="shop-page-url"
                          list="shop-page-url-options"
                          placeholder="/"
                          value="${escapeAttr(editingPage?.url || '/')}"
                        />
                        <datalist id="shop-page-url-options">
                          ${knownUrls.map((u) => `<option value="${escapeAttr(u)}"></option>`).join('')}
                        </datalist>
                      </label>
                      <label class="form-field">
                        <span>Title</span>
                        <input
                          type="text"
                          id="shop-page-title"
                          placeholder="e.g. Opening Hours, Workshop Specials"
                          value="${escapeAttr(editingPage?.title || '')}"
                        />
                      </label>
                      <label class="form-field">
                        <span>Order / Weight</span>
                        <input
                          type="number"
                          id="shop-page-weight"
                          value="${editingPage?.Weight ?? 10}"
                        />
                      </label>
                    </div>
                    <label class="form-field">
                      <span>Content (Markdown &mdash; safe for customers)</span>
                      <textarea
                        id="shop-page-content"
                        rows="4"
                        placeholder="Use Markdown: **bold**, *italic*, # Heading, - list item, [link](https://...)..."
                      >${escapeAttr(editingPage?.content || '')}</textarea>
                    </label>
                    <label class="form-field">
                      <span>Image URL (optional)</span>
                      <input
                        type="text"
                        id="shop-page-image"
                        placeholder="https://... or upload below"
                        value="${escapeAttr(editingPage?.image || '')}"
                      />
                    </label>
                    <input
                      type="hidden"
                      id="shop-page-image-512"
                      value="${escapeAttr(editingPage?.image512 || '')}"
                    />
                    <input
                      type="hidden"
                      id="shop-page-image-thumb"
                      value="${escapeAttr(editingPage?.imageThumb || '')}"
                    />
                    <div class="part-picker-box" data-testid="shop-page-image-uploader">
                      <div class="form-row-3">
                        <label class="form-field">
                          <span>Upload Image (Max 1024px)</span>
                          <input type="file" id="shop-page-image-file" accept="image/*" />
                        </label>
                        <label class="form-field">
                          <span>Aspect Ratio</span>
                          <select id="shop-page-aspect-ratio" class="form-select">
                            ${ASPECT_RATIO_PRESETS.map(
                              (p) => `<option value="${p.id}">${p.label}</option>`
                            ).join('')}
                          </select>
                        </label>
                        <label class="form-field" style="justify-content: flex-end;">
                          <span style="display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
                            <input type="checkbox" id="shop-page-grayscale" />
                            <span>Black &amp; White</span>
                          </span>
                        </label>
                      </div>
                      <div id="shop-page-custom-ratio-row" class="form-row-2" style="display:none; margin-top:4px;">
                        <label class="form-field">
                          <span>Custom W</span>
                          <input type="number" id="shop-page-custom-w" value="16" min="1" step="0.1" />
                        </label>
                        <label class="form-field">
                          <span>Custom H</span>
                          <input type="number" id="shop-page-custom-h" value="9" min="1" step="0.1" />
                        </label>
                      </div>
                      <div class="form-row-2" style="margin-top:4px;">
                        <label class="form-field">
                          <span>Crop Horizontal</span>
                          <input type="range" id="shop-page-focus-x" min="0" max="100" value="50" />
                        </label>
                        <label class="form-field">
                          <span>Crop Vertical</span>
                          <input type="range" id="shop-page-focus-y" min="0" max="100" value="50" />
                        </label>
                      </div>
                      <img id="shop-page-image-preview" alt="" style="max-width:100%; max-height:180px; display:${editingPage?.image ? 'block' : 'none'}; margin-top:6px; border-radius:6px;" src="${escapeAttr(editingPage?.image || '')}" />
                      <div id="shop-page-image-info" class="panel-hint" style="margin:4px 0 0;"></div>
                    </div>
                    <label style="display:inline-flex; align-items:center; gap:8px; margin: 10px 0 4px; font-size:0.9rem; cursor:pointer;">
                      <input
                        type="checkbox"
                        id="shop-page-published"
                        data-testid="shop-page-published"
                        ${editingPage ? (editingPage.published !== false ? 'checked' : '') : 'checked'}
                      />
                      <span><strong>Published</strong> (public on storefront &mdash; uncheck to keep private/draft in your encrypted backup)</span>
                    </label>
                    <div class="card-actions" style="padding-top: 6px; margin-bottom: 14px;">
                      ${
                        editingPage
                          ? `<button type="button" id="btn-cancel-edit-shop-page" class="btn btn-secondary btn-sm">Cancel Edit</button>`
                          : ''
                      }
                      <button type="button" id="btn-save-shop-page" class="btn btn-primary btn-sm" data-testid="btn-save-shop-page">
                        ${editingPage ? 'Update Page Content' : '+ Add Page Content'}
                      </button>
                    </div>

                    <div data-testid="shop-pages-list">
                      ${
                        myShopPages.length === 0
                          ? '<p class="panel-hint">No shop page content added yet.</p>'
                          : myShopPages
                              .map((sp) => {
                                const rawThumbSrc = sp.image512 || sp.image || sp.imageThumb || ''
                                const safeThumbSrc =
                                  /^(https?:\/\/|\/|data:image\/)/i.test(rawThumbSrc.trim())
                                    ? rawThumbSrc.trim()
                                    : ''
                                const safeBgThumb =
                                  sp.imageThumb && /^data:image\//i.test(sp.imageThumb.trim())
                                    ? sp.imageThumb.trim()
                                    : ''
                                return `
                              <div class="job-log-item" data-shop-page-row="${escapeAttr(sp.id)}" style="display:flex; justify-content:space-between; align-items:flex-start; gap:10px; margin-bottom:8px;">
                                <div style="display:flex; align-items:flex-start; gap:10px; min-width:0; flex:1;">
                                  ${
                                    safeThumbSrc
                                      ? `<img
                                          src="${escapeAttr(safeThumbSrc)}"
                                          alt="${escapeAttr(sp.title || 'Page thumbnail')}"
                                          data-testid="shop-page-row-thumb-${escapeAttr(sp.id)}"
                                          loading="lazy"
                                          decoding="async"
                                          onerror="this.style.display='none'"
                                          style="width:56px; height:56px; object-fit:cover; border-radius:6px; flex-shrink:0; border:1px solid rgba(15,23,42,0.14);${safeBgThumb ? ` background-image:url('${escapeAttr(safeBgThumb)}'); background-size:cover; background-position:center;` : ''}"
                                        />`
                                      : ''
                                  }
                                  <div style="min-width:0;">
                                    <div>
                                      <span class="local-badge">${escapeAttr(sp.url)}</span>
                                      ${
                                        sp.published === false
                                          ? '<span class="local-badge" data-testid="shop-page-draft-badge" style="background:rgba(217,119,6,0.14); color:#b45309;">Draft (Private)</span>'
                                          : '<span class="shared-badge" data-testid="shop-page-published-badge">Published</span>'
                                      }
                                      <strong>${escapeAttr(sp.title || 'Untitled')}</strong>
                                      <span class="panel-hint">(Weight: ${sp.Weight ?? 10})</span>
                                    </div>
                                    <div class="panel-hint" style="margin-top:4px;">${escapeAttr((sp.content || '').replace(/<[^>]*>/g, '').slice(0, 140))}</div>
                                  </div>
                                </div>
                                <div style="display:flex; gap:6px; flex-shrink:0;">
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-shop-page-published" data-page-id="${escapeAttr(sp.id)}">${sp.published === false ? 'Publish' : 'Unpublish'}</button>
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="edit-shop-page" data-page-id="${escapeAttr(sp.id)}">Edit</button>
                                  <button type="button" class="btn btn-text btn-sm" data-action="delete-shop-page" data-page-id="${escapeAttr(sp.id)}">&times;</button>
                                </div>
                              </div>
                            `
                              })
                              .join('')
                      }
                    </div>
                  </div>
                </div>
              `
            })()
          : ''
      }

      ${
        showPartsCatalogue && !isCustomer
          ? renderPartsCatalogueHtml(partsCatalogue, displayName, app)
          : ''
      }

      ${
        showAddBikeForm
          ? `
        <div class="card edit-card jobs-panel" data-testid="add-bike-panel">
          <div class="card-title">
            <h2>Add a Bike</h2>
          </div>
          <div class="card-text">
            <div class="form-row-3">
              <label class="form-field">
                <span>Bike Make</span>
                <input type="text" id="bike-form-make" placeholder="e.g. Brompton, Specialized" />
              </label>
              <label class="form-field">
                <span>Bike Model</span>
                <input type="text" id="bike-form-model" placeholder="e.g. C Line, Allez" />
              </label>
              <label class="form-field">
                <span>Colour</span>
                <input type="color" id="bike-form-color" value="#33B679" />
              </label>
            </div>
            <div class="form-row-3">
              <label class="form-field">
                <span>Owner / Customer Name</span>
                <input type="text" id="bike-form-owner" value="${isCustomer ? displayName : ''}" placeholder="Owner name" />
              </label>
              <label class="form-field">
                <span>Phone Number (for reception)</span>
                <input type="tel" id="bike-form-phone" placeholder="e.g. +44 7700 900123" />
              </label>
              <label class="form-field">
                <span>Frame / Serial Number or Notes (optional)</span>
                <input type="text" id="bike-form-notes" placeholder="e.g. 6-speed, Marathon Plus tyres" />
              </label>
            </div>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-add-bike" class="btn btn-secondary">Cancel</button>
            <button type="button" id="btn-save-bike" class="btn btn-primary" data-testid="btn-save-bike">Save Bike</button>
          </div>
        </div>
      `
          : ''
      }

      ${
        !isMechanic
          ? `
        <div class="card edit-card bikes-garage-card" data-testid="bikes-list-section">
          <div class="card-title job-card-header">
            <h3>Bikes (${allBikes.length})</h3>
          </div>
          <div class="card-text">
            ${
              allBikes.length === 0
                ? `<p class="panel-hint">No bikes saved yet. Add a bike or create a job below and your bike will be saved automatically for future reuse.</p>`
                : `<div class="bikes-grid">
                    ${allBikes
                      .map((bike) => {
                        const bikeJobs = localFirst.getJobsForBike(bike.id)
                        const fullHistory = localFirst.getBikeFullHistory(bike.id)
                        const isExpanded = expandedBikeHistoryId === bike.id
                        const isEditingBike = editingBikeId === bike.id
                        const textFg = app && app.fg ? app.fg(bike.color || '#33B679') : '#fff'
                        return `
                          <div class="bike-item-card" data-bike-id="${bike.id}" style="border-left: 4px solid ${bike.color || '#33B679'};">
                            <div class="job-card-header">
                              <div>
                                <span class="bike-color-pill" style="background:${escapeAttr(bike.color || '#33B679')};color:${textFg}">
                                  ${escapeAttr(bike.make || '')} ${escapeAttr(bike.model || '')}
                                </span>
                                ${bike.customer?.name ? `<span class="job-customer-name">${escapeAttr(bike.customer.name)}</span>` : ''}
                                ${bike.phone || bike.customer?.phone ? `<span class="local-badge">📞 ${escapeAttr(bike.phone || bike.customer.phone)}</span>` : ''}
                                ${bike.notes ? `<span class="local-badge">${escapeAttr(bike.notes)}</span>` : ''}
                              </div>
                              <div class="role-toggle-row">
                                <button
                                  type="button"
                                  class="btn btn-secondary btn-sm"
                                  data-action="edit-bike"
                                  data-bike-id="${bike.id}"
                                  data-testid="btn-edit-bike-${bike.id}"
                                >
                                  ${isEditingBike ? 'Close Edit' : 'Edit'}
                                </button>
                                <button
                                  type="button"
                                  class="btn btn-primary btn-sm"
                                  data-action="new-job-for-bike"
                                  data-bike-id="${bike.id}"
                                >
                                  + Job
                                </button>
                                <button
                                  type="button"
                                  class="btn btn-secondary btn-sm"
                                  data-action="toggle-bike-history"
                                  data-bike-id="${bike.id}"
                                >
                                  History (${fullHistory.length}) ${isExpanded ? '&#9650;' : '&#9660;'}
                                </button>
                                ${
                                  isShop && bikeJobs.length > 0
                                    ? `<button type="button" class="btn btn-text btn-sm" data-action="filter-by-bike" data-bike-id="${bike.id}">
                                        ${bikeJobs.length} Job${bikeJobs.length === 1 ? '' : 's'}
                                      </button>`
                                    : ''
                                }
                              </div>
                            </div>

                            ${
                              isEditingBike
                                ? `
                              <div class="bike-history-drawer" data-testid="edit-bike-form-${bike.id}">
                                <h4>Edit Bike</h4>
                                <div class="form-row-3">
                                  <label class="form-field">
                                    <span>Bike Make</span>
                                    <input type="text" id="edit-bike-make-${bike.id}" value="${escapeAttr(bike.make)}" />
                                  </label>
                                  <label class="form-field">
                                    <span>Bike Model</span>
                                    <input type="text" id="edit-bike-model-${bike.id}" value="${escapeAttr(bike.model)}" />
                                  </label>
                                  <label class="form-field">
                                    <span>Colour</span>
                                    <input type="color" id="edit-bike-color-${bike.id}" value="${escapeAttr(bike.color || '#33B679')}" />
                                  </label>
                                </div>
                                <div class="form-row-3">
                                  <label class="form-field">
                                    <span>Owner / Customer Name</span>
                                    <input type="text" id="edit-bike-owner-${bike.id}" value="${escapeAttr(bike.customer?.name || '')}" />
                                  </label>
                                  <label class="form-field">
                                    <span>Phone Number</span>
                                    <input type="tel" id="edit-bike-phone-${bike.id}" value="${escapeAttr(bike.phone || bike.customer?.phone || '')}" />
                                  </label>
                                  <label class="form-field">
                                    <span>Notes</span>
                                    <input type="text" id="edit-bike-notes-${bike.id}" value="${escapeAttr(bike.notes || '')}" />
                                  </label>
                                </div>
                                <div class="card-actions" style="padding-top: 4px;">
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="cancel-edit-bike">Cancel</button>
                                  <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-bike" data-bike-id="${bike.id}" data-testid="btn-save-edit-bike-${bike.id}">Save Bike</button>
                                </div>
                              </div>
                            `
                                : ''
                            }

                            ${
                              isExpanded
                                ? `
                              <div class="bike-history-drawer" data-testid="bike-history-drawer-${bike.id}">
                                <h4>Bike History &amp; Past Jobs Done</h4>
                                <div class="form-row-3 add-bike-history-form">
                                  <input type="date" id="bh-date-${bike.id}" value="${localFirst.getTodayKey()}" />
                                  <input type="text" id="bh-title-${bike.id}" placeholder="What was done? (e.g. New chain &amp; tyres)" />
                                  <input type="text" id="bh-notes-${bike.id}" placeholder="Notes / Shop / Mileage (optional)" />
                                </div>
                                <div class="card-actions" style="padding-top: 6px;">
                                  <button
                                    type="button"
                                    class="btn btn-secondary btn-sm"
                                    data-action="add-bike-history"
                                    data-bike-id="${bike.id}"
                                  >
                                    + Add to Bike History
                                  </button>
                                </div>

                                <div class="job-logs-list" style="margin-top: 10px;">
                                  ${
                                    fullHistory.length === 0
                                      ? '<p class="panel-hint">No history entries for this bike yet.</p>'
                                      : fullHistory
                                          .map(
                                            (h) => `
                                            <div class="job-log-item">
                                              <div class="chat-msg-meta">
                                                <strong>${h.date || ''}</strong>
                                                <span class="local-badge">${h.type === 'job' ? `Workshop Job (${h.status})` : h.addedBy || 'Bike History'}</span>
                                                ${h.cost ? `<span>${formatMoney(h.cost, app)}</span>` : ''}
                                                ${h.jobId ? `<a href="/job/${h.jobId}">View Job</a>` : ''}
                                              </div>
                                              <div><strong>${h.title}</strong>${h.notes ? ` — ${h.notes}` : ''}</div>
                                            </div>
                                          `
                                          )
                                          .join('')
                                  }
                                </div>
                              </div>
                            `
                                : ''
                            }
                          </div>
                        `
                      })
                      .join('')}
                  </div>`
            }
          </div>
        </div>
      `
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
              Paste the share link or enter the <strong>Share ID</strong> and <strong>Encryption Key</strong> provided by the bike shop.
              Before saving locally, your browser verifies the writer's ECDSA P-256 signature and decrypts the AES-256-GCM payload.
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

      ${
        showCreateForm
          ? `
        <div class="card edit-card jobs-panel" data-testid="create-job-panel">
          <div class="card-title">
            <h2>${isShop || isReceptionist ? 'Create New Workshop Job' : 'Book a Repair Job for My Bike'}</h2>
          </div>
          <div class="card-text">
            ${
              isCustomer
                ? `<div id="new-job-shop-picker-wrap" data-testid="new-job-shop-picker-wrap"></div>`
                : ''
            }
            ${
              isReceptionist
                ? `
              <div class="form-row-3" data-testid="receptionist-top-customer-fields">
                <label class="form-field">
                  <span>Customer Name</span>
                  <input type="text" id="new-customer-name" placeholder="Name" value="${
                    selectedBikeForCreate?.customer?.name || ''
                  }" />
                </label>
                <label class="form-field">
                  <span>Phone Number</span>
                  <input type="tel" id="new-customer-phone" placeholder="Phone number" value="${
                    selectedBikeForCreate?.phone || selectedBikeForCreate?.customer?.phone || ''
                  }" />
                </label>
                <label class="form-field">
                  <span>Email (optional)</span>
                  <input type="email" id="new-customer-email" placeholder="Email (optional)" value="${
                    selectedBikeForCreate?.customer?.email || ''
                  }" />
                </label>
              </div>
            `
                : ''
            }
            ${
              allBikes.length > 0
                ? `
              <label class="form-field">
                <span>Reuse a Saved Bike or Create a New Bike</span>
                <select id="new-job-bike-select" class="form-select" data-testid="new-job-bike-select">
                  <option value="">+ Create a New Bike</option>
                  ${allBikes
                    .map(
                      (b) => `
                      <option value="${b.id}" ${preselectedBikeId === b.id ? 'selected' : ''}>
                        ${b.make} ${b.model} ${b.customer?.name ? `(${b.customer.name})` : ''}
                      </option>
                    `
                    )
                    .join('')}
                </select>
              </label>
            `
                : ''
            }

            <div class="form-row-2">
              <label class="form-field">
                <span>Bike Make</span>
                <input type="text" id="new-bike-make" placeholder="e.g. Brompton, Trek" value="${escapeAttr(
                  selectedBikeForCreate ? selectedBikeForCreate.make : prefillMake
                )}" />
              </label>
              <label class="form-field">
                <span>Bike Model</span>
                <input type="text" id="new-bike-model" placeholder="e.g. C Line, Domane" value="${escapeAttr(
                  selectedBikeForCreate ? selectedBikeForCreate.model : prefillModel
                )}" />
              </label>
            </div>

            ${
              !isReceptionist
                ? `
              <div class="form-row-3">
                <label class="form-field">
                  <span>Customer Name</span>
                  <input type="text" id="new-customer-name" placeholder="Name" value="${
                    selectedBikeForCreate?.customer?.name || (isCustomer ? displayName : '')
                  }" />
                </label>
                <label class="form-field">
                  <span>Phone</span>
                  <input type="tel" id="new-customer-phone" placeholder="Phone number" value="${
                    selectedBikeForCreate?.phone || selectedBikeForCreate?.customer?.phone || ''
                  }" />
                </label>
                <label class="form-field">
                  <span>Email (optional)</span>
                  <input type="email" id="new-customer-email" placeholder="Email (optional)" value="${
                    selectedBikeForCreate?.customer?.email || ''
                  }" />
                </label>
              </div>
            `
                : ''
            }

            <div class="form-row-3">
              <label class="form-field">
                <span>Bike Colour</span>
                <input type="color" id="new-bike-color" value="${
                  selectedBikeForCreate?.color || '#33B679'
                }" />
              </label>
              <label class="form-field">
                <span>Due Date</span>
                <input type="date" id="new-job-due" value="${localFirst.getTodayKey()}" />
              </label>
              <label class="form-field">
                <span>Initial Status</span>
                <select id="new-job-status" class="form-select">
                  ${STATUSES.map((st) => `<option value="${st}">${st}</option>`).join('')}
                </select>
              </label>
            </div>

            <label class="form-field" style="margin-bottom: 10px;">
              <span>${isCustomer ? 'When can you bring the bike in? (Preferred Drop-off Time)' : 'Customer Drop-off Time (optional)'}</span>
              <input
                type="text"
                id="new-job-dropoff-time"
                data-testid="new-job-dropoff-time"
                placeholder="e.g. Tomorrow 09:30 or 2026-11-28 10:00"
                value="${escapeAttr(prefillDropOff)}"
              />
            </label>

            <div class="part-picker-box" data-testid="new-job-part-picker">
              <label class="form-field" style="margin-bottom: 6px;">
                <span>Search &amp; Add Shop Parts (pick one or more)</span>
                <input
                  type="search"
                  id="new-job-part-search"
                  data-testid="new-job-part-search"
                  placeholder="Search parts by name, make, category, part #..."
                  value="${escapeAttr(newJobPartSearchQuery)}"
                />
              </label>
              <div id="new-job-part-results" class="part-picker-results" data-testid="new-job-part-results"></div>
              <div id="new-job-staged-parts" class="staged-parts-list" data-testid="new-job-staged-parts"></div>
            </div>

            <div class="form-row-2">
              <label class="form-field">
                <span>Service / Part Description</span>
                <input type="text" id="new-service-title" placeholder="e.g. Full Service, Brake Pads" />
              </label>
              <label class="form-field">
                <span>Max price before contacting you (£)</span>
                <input
                  type="number"
                  id="new-service-price"
                  data-testid="new-job-max-price"
                  value="${escapeAttr(newJobMaxPriceValue)}"
                  step="0.01"
                  min="0"
                />
              </label>
            </div>

            <div class="form-row-2">
              <label class="form-field">
                <span>Additional Labour Description (optional)</span>
                <input type="text" id="new-labour-title" placeholder="e.g. Workshop Labour / Wheel Truing" />
              </label>
              <label class="form-field">
                <span>Additional Labour (£)</span>
                <input type="number" id="new-labour-price" value="0" step="0.01" min="0" />
              </label>
            </div>

            <label class="form-field">
              <span>Notes / Problem Description</span>
              <textarea id="new-job-notes" rows="3" placeholder="Gears slipping, rear brake cable replacement...">${escapeAttr(prefillNotes)}</textarea>
            </label>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-create" class="btn btn-secondary">Cancel</button>
            <button type="button" id="btn-save-job" class="btn btn-primary" data-testid="btn-save-new-job">Save Job</button>
          </div>
        </div>
      `
          : ''
      }

      <div class="jobs-list" data-testid="jobs-list">
        ${
          filteredJobs.length === 0
            ? `
          <div class="card edit-card empty-jobs-card">
            <div class="card-text">
              <p>${
                isMechanic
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
                    ? 'Click "+ New Repair Job" above to book in a bike locally, or move a job to ToDo for the mechanic.'
                    : isMechanic
                      ? 'When a job is marked "ToDo", it will appear here ready for you to add parts, labour, and workshop notes.'
                      : 'Click "Track Shared Job" to open a job link from your bike shop, or "+ Book Job for My Bike" to start one for your bike.'
                }
              </p>
            </div>
          </div>
        `
            : filteredJobs
                .map((job) => {
                  const st = getStatus(job)
                  const linkedBike = job.bike ? localFirst.getBike(job.bike) : null
                  const bikeColor =
                    linkedBike?.color || job.colorTheme || job.theBike?.color || '#33B679'
                  const bikeTitle = linkedBike
                    ? `${linkedBike.make || ''} ${linkedBike.model || ''}`.trim()
                    : job.theBike?.make || job.theBike?.model
                      ? `${job.theBike.make || ''} ${job.theBike.model || ''}`.trim()
                      : job.name
                  const bikeHistoryCount = linkedBike
                    ? localFirst.getBikeFullHistory(linkedBike.id).length
                    : 0
                  const isShared = Boolean(job.sharing && job.sharing.enabled)
                  const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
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
                            st === 'Ready'
                              ? `<span class="shared-badge" data-testid="finished-ready-badge" style="background: rgba(46, 160, 67, 0.16); color: #1b7f37; font-weight: 700;">
                                  &#9989; Ready
                                </span>`
                              : `<span class="local-badge" data-testid="inshop-state-badge">${escapeAttr(st)}</span>`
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
                            isShared
                              ? `<span class="shared-badge" title="Shared via E2EE + ECDSA P-256">
                                  &#128274; Shared ${isReadOnly ? '(View &amp; Chat)' : '(Editor)'}
                                </span>`
                              : '<span class="local-badge">Local Only</span>'
                          }
                        </div>
                        <div class="job-status-Wrap">
                          ${
                            !isReadOnly && (isShop || isMechanic || isReceptionist)
                              ? `
                            <select class="form-select status-select" data-action="change-status" data-job-id="${job.id}">
                              ${STATUSES.map(
                                (s) =>
                                  `<option value="${s}" ${s === st ? 'selected' : ''}>${s}</option>`
                              ).join('')}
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
                          job.booking
                            ? `<div class="job-meta-row" data-testid="job-card-booking-${escapeAttr(job.id)}" style="margin-top: 6px; padding: 6px 8px; background: rgba(15,23,42,0.04); border-radius: 6px; flex-wrap: wrap; gap: 8px;">
                                ${
                                  job.booking.status === 'accepted'
                                    ? `<span class="shared-badge" style="background: rgba(46, 160, 67, 0.16); color: #1b7f37;">&#9989; Accepted</span>`
                                    : job.booking.status === 'rejected'
                                      ? `<span class="shared-badge" style="background: rgba(220, 38, 38, 0.14); color: #b91c1c;">&#10060; Rejected</span>`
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
                          editingJobId === job.id && !isReadOnly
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
                          isPartsLabourExpanded && !isReadOnly
                            ? `
                          <div class="bike-history-drawer" data-testid="job-parts-labour-drawer-${job.id}">
                            <h4>Add Part or Labour</h4>
                            <div class="part-picker-box" style="margin-bottom: 8px;">
                              <div class="form-row-2" style="margin-bottom: 6px;">
                                <input
                                  type="search"
                                  id="quick-part-search-${job.id}"
                                  data-testid="quick-part-search-${job.id}"
                                  data-quick-part-search="${job.id}"
                                  placeholder="Search parts to add..."
                                  value="${escapeAttr(quickPartSearchByJobId[job.id] || '')}"
                                />
                                <input type="number" id="quick-part-qty-${job.id}" value="1" min="1" step="1" placeholder="Qty" />
                              </div>
                              <div
                                id="quick-part-results-${job.id}"
                                class="part-picker-results"
                                data-testid="quick-part-results-${job.id}"
                              ></div>
                            </div>
                            <div class="form-row-2 add-bike-history-form">
                              <select id="quick-part-select-${job.id}" class="form-select">
                                <option value="">-- Select Shop Part --</option>
                                ${localFirst
                                  .getSelectablePartsForRole(job.shopId)
                                  .map(
                                    (p) =>
                                      `<option value="${p.id}">${escapeAttr(p.title)} (Part ${formatMoney(p.itemPrice, app)} + Labour ${formatMoney(p.labourPrice, app)})</option>`
                                  )
                                  .join('')}
                              </select>
                              <button type="button" class="btn btn-secondary btn-sm" data-action="quick-add-catalogue-part" data-job-id="${job.id}">
                                + Add Part
                              </button>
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
                        <a href="/job/${job.id}" class="btn btn-primary btn-sm">
                          Open
                        </a>
                        ${
                          !isReadOnly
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
                          !isReadOnly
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
                          isShop || isReceptionist || (isCustomer && !isReadOnly)
                            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="share-job" data-job-id="${job.id}" data-testid="btn-share-job-${job.id}">
                                Share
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
      </div>

      ${renderShareModalHtml()}
    `

    bindEvents()
  }

  function renderPartsCatalogueHtml(partsCatalogue, shopOwnerName, app) {
    const shopLabel = localFirst.state?.profile?.shopName || shopOwnerName || 'Bike Shop'
    const editingPart = editingPartId
      ? partsCatalogue.find((p) => p.id === editingPartId) || null
      : null
    const q = partsSearchQuery.trim()
    const filteredParts = filterPartsList(partsCatalogue, q)
    return `
      <div class="card edit-card jobs-panel" data-testid="parts-catalogue-panel">
        <div class="card-title job-card-header">
          <div>
            <h2>Parts (${q ? `${filteredParts.length} / ${partsCatalogue.length}` : partsCatalogue.length})</h2>
            <span class="local-badge">Bike Shop Staff Only &bull; ${shopLabel}</span>
          </div>
          <button type="button" id="btn-close-parts-catalogue" class="btn btn-text btn-sm">Close</button>
        </div>
        <div class="card-text">
          <div class="form-row-3">
            <label class="form-field">
              <span>Part</span>
              <input type="text" id="cat-part-title" placeholder="Name" value="${escapeAttr(editingPart ? editingPart.title : '')}" />
            </label>
            <label class="form-field">
              <span>Category</span>
              <input type="text" id="cat-part-category" placeholder="Category" value="${escapeAttr(editingPart ? editingPart.category || 'Parts' : 'Parts')}" />
            </label>
            <label class="form-field">
              <span>Make</span>
              <input type="text" id="cat-part-make" placeholder="Make" value="${escapeAttr(editingPart ? editingPart.make || '' : '')}" />
            </label>
          </div>
          <div class="form-row-3">
            <label class="form-field">
              <span>Part (£)</span>
              <input type="number" id="cat-part-item-price" value="${editingPart ? editingPart.itemPrice ?? 0 : 20}" min="0" step="0.01" />
            </label>
            <label class="form-field">
              <span>Labour (£)</span>
              <input type="number" id="cat-part-labour-price" value="${editingPart ? editingPart.labourPrice ?? 0 : 15}" min="0" step="0.01" />
            </label>
            <label class="form-field">
              <span>Cost (£, private)</span>
              <input type="number" id="cat-part-cost" value="${editingPart ? editingPart.cost ?? 0 : 10}" min="0" step="0.01" />
            </label>
          </div>
          <div class="form-row-3" data-testid="private-part-fields" style="margin-top: 6px;">
            <label class="form-field">
              <span>Last Ordered (private)</span>
              <input
                type="text"
                id="cat-part-last-order"
                data-testid="cat-part-last-order"
                placeholder="e.g. 2026-11-20"
                value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.lastOrder || editingPart.lastOrder || '' : '')}"
              />
            </label>
            <label class="form-field">
              <span>Ordered By (private)</span>
              <input
                type="text"
                id="cat-part-ordered-by"
                data-testid="cat-part-ordered-by"
                placeholder="e.g. Alex"
                value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.orderedBy || editingPart.orderedBy || '' : '')}"
              />
            </label>
            <label class="form-field">
              <span>Internal Notes (private)</span>
              <input
                type="text"
                id="cat-part-internal-notes"
                data-testid="cat-part-internal-notes"
                placeholder="Supplier shelf / margin notes"
                value="${escapeAttr(editingPart ? localFirst.getPrivatePart(editingPart.id)?.internalNotes || editingPart.internalNotes || '' : '')}"
              />
            </label>
          </div>
          <div class="form-field" style="margin-bottom: 10px; padding: 8px 10px; border: 1px dashed rgba(15,23,42,0.18); border-radius: 8px;">
            <span>Part Picture (optional &mdash; auto-resized to max 200&times;200 Base64, stored in Firestore)</span>
            <div style="display:flex; align-items:center; flex-wrap:wrap; gap:10px; margin-top:4px;">
              <img
                id="cat-part-image-preview"
                data-testid="cat-part-image-preview"
                alt="Part preview"
                src="${escapeAttr(sanitizePartImageSrc(editingPart?.image))}"
                style="width:64px; height:64px; object-fit:cover; border-radius:6px; border:1px solid rgba(15,23,42,0.16); display:${sanitizePartImageSrc(editingPart?.image) ? 'block' : 'none'};"
              />
              <div style="flex:1; min-width:200px; display:flex; flex-direction:column; gap:6px;">
                <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px;">
                  <input type="file" id="cat-part-image-file" data-testid="cat-part-image-file" accept="image/*" />
                  <button
                    type="button"
                    id="btn-clear-cat-part-image"
                    data-testid="btn-clear-cat-part-image"
                    class="btn btn-text btn-sm"
                    style="display:${sanitizePartImageSrc(editingPart?.image) ? 'inline-flex' : 'none'};"
                  >
                    &times; Remove Picture
                  </button>
                </div>
                <input
                  type="text"
                  id="cat-part-image"
                  data-testid="cat-part-image"
                  placeholder="Or paste Base64 data:image/... string or image URL"
                  value="${escapeAttr(editingPart?.image || '')}"
                />
                <div id="cat-part-image-info" data-testid="cat-part-image-info" class="panel-hint" style="margin:0;"></div>
              </div>
            </div>
          </div>
          <label style="display: inline-flex; align-items: center; gap: 6px; font-size: 0.88rem; margin-bottom: 10px; cursor: pointer;">
            <input
              type="checkbox"
              id="cat-part-customer-selectable"
              data-testid="cat-part-customer-selectable"
              ${editingPart?.customerSelectable ? 'checked' : ''}
            />
            <span>Show on Customer Menu</span>
          </label>
          <div
            id="cat-part-markdown-editor-wrap"
            data-testid="cat-part-markdown-editor-wrap"
            style="display: ${editingPart?.customerSelectable ? 'block' : 'none'}; margin-bottom: 12px; padding: 10px; border: 1px solid rgba(15,23,42,0.12); border-radius: 8px; background: rgba(15,23,42,0.02);"
          >
            <label class="form-field" style="margin-bottom: 8px;">
              <span>Customer Menu Description (Markdown)</span>
              <textarea
                id="cat-part-job-description"
                data-testid="cat-part-job-description"
                rows="7"
                style="width: 100%; min-height: 150px; font-family: monospace; resize: vertical;"
                placeholder="Describe what is included in this service or part using Markdown (e.g. ## What's included, **bold**, - bullet list, [links](https://...))..."
              >${escapeAttr(editingPart?.jobDescription || editingPart?.content || '')}</textarea>
            </label>
            <div style="margin-top: 8px;">
              <div style="font-size: 0.8rem; font-weight: 600; opacity: 0.75; margin-bottom: 4px;">
                Customer Preview
              </div>
              <div
                id="cat-part-markdown-preview"
                data-testid="cat-part-markdown-preview"
                style="min-height: 64px; padding: 10px 12px; border: 1px solid rgba(15,23,42,0.12); border-radius: 6px;font-size: 0.92rem;"
              >${
                editingPart?.jobDescription || editingPart?.content
                  ? renderSafeMarkdown(editingPart.jobDescription || editingPart.content)
                  : '<span class="panel-hint" style="margin:0;">Preview will appear here as you type Markdown above.</span>'
              }</div>
            </div>
          </div>
          <div class="card-actions" style="padding-top: 0; margin-bottom: 14px;">
            <button type="button" id="btn-save-catalogue-part" class="btn btn-primary btn-sm" data-testid="btn-save-catalogue-part">
              ${editingPart ? 'Save Part' : '+ Add Part'}
            </button>
            ${
              editingPart
                ? `<button type="button" id="btn-cancel-edit-part" class="btn btn-secondary btn-sm" data-testid="btn-cancel-edit-part">Cancel Edit</button>`
                : ''
            }
            <input type="file" id="parts-csv-file" accept=".csv,text/csv" style="display:none" data-testid="parts-csv-file" />
            <button type="button" id="btn-import-parts-csv" class="btn btn-secondary btn-sm" data-testid="btn-import-parts-csv">
              Import CSV
            </button>
            <button type="button" id="btn-download-parts-csv-template" class="btn btn-secondary btn-sm" data-testid="btn-download-parts-csv-template">
              CSV Template
            </button>
            ${
              partsCatalogue.length === 0
                ? `<button type="button" id="btn-seed-shop-parts" class="btn btn-secondary btn-sm">
                    Load Starter Parts
                  </button>`
                : ''
            }
          </div>

          <div style="margin-bottom: 10px;">
            <input
              type="search"
              id="parts-search-input"
              class="form-input"
              data-testid="parts-search-input"
              placeholder="Search parts by name, make, category, or part no..."
              value="${escapeAttr(partsSearchQuery)}"
            />
          </div>

          <div class="part-picker-results" data-testid="parts-catalogue-table" style="max-height: 440px;">
            ${
              filteredParts.length === 0
                ? `<div class="panel-hint" style="margin:0;">${
                    q ? `No parts match "${escapeAttr(partsSearchQuery)}".` : 'No parts yet.'
                  }</div>`
                : renderGroupedPartResultsHtml(filteredParts, '', (p, showCat) => {
                    const meta = [p.make, showCat ? p.category : '', p.supplierPartNo]
                      .filter(Boolean)
                      .join(' · ')
                    const total = (+p.itemPrice || 0) + (+p.labourPrice || 0)
                    const priv = localFirst.getPrivatePart(p.id)
                    const privBits = priv
                      ? [
                          priv.cost ? `Cost ${formatMoney(priv.cost, app)}` : '',
                          priv.lastOrder ? `Last ordered: ${priv.lastOrder}` : '',
                          priv.orderedBy ? `By: ${priv.orderedBy}` : '',
                          priv.internalNotes ? priv.internalNotes : ''
                        ]
                          .filter(Boolean)
                          .join(' · ')
                      : ''
                    const safePartImg = sanitizePartImageSrc(p.image)
                    return `
                      <div class="part-picker-row" data-catalogue-part-id="${escapeAttr(p.id)}">
                        <div style="display:flex; align-items:flex-start; gap:10px; min-width:0; flex:1;">
                          ${
                            safePartImg
                              ? `<img
                                  src="${escapeAttr(safePartImg)}"
                                  alt="${escapeAttr(p.title || 'Part photo')}"
                                  data-testid="catalogue-part-thumb-${escapeAttr(p.id)}"
                                  loading="lazy"
                                  decoding="async"
                                  onerror="this.style.display='none'"
                                  style="width:48px; height:48px; object-fit:cover; border-radius:6px; flex-shrink:0; border:1px solid rgba(15,23,42,0.14);"
                                />`
                              : ''
                          }
                          <div class="part-picker-info">
                            <div><strong>${escapeAttr(p.title)}</strong></div>
                            ${meta ? `<span class="part-picker-meta">${escapeAttr(meta)}</span>` : ''}
                            <span class="part-picker-price">
                              Part ${formatMoney(p.itemPrice, app)} + Labour ${formatMoney(p.labourPrice, app)} = <strong>${formatMoney(total, app)}</strong>
                            </span>
                            ${
                              privBits
                                ? `<span class="part-picker-meta" data-testid="catalogue-private-part-${escapeAttr(p.id)}">Private: ${escapeAttr(privBits)}</span>`
                                : ''
                            }
                          </div>
                        </div>
                        <div style="display:inline-flex; align-items:center; gap:6px; flex-wrap:wrap;">
                          <label style="display:inline-flex; align-items:center; gap:4px; font-size:0.8rem; cursor:pointer;" title="Show on Customer Menu">
                            <input
                              type="checkbox"
                              data-toggle-customer-part="${escapeAttr(p.id)}"
                              data-testid="toggle-customer-part-${escapeAttr(p.id)}"
                              ${p.customerSelectable ? 'checked' : ''}
                            />
                            <span>${p.customerSelectable ? 'Menu' : 'Shop'}</span>
                          </label>
                          <button type="button" class="btn btn-text btn-sm" data-edit-catalogue-part="${escapeAttr(p.id)}" data-testid="btn-edit-part-${escapeAttr(p.id)}">Edit</button>
                          <button type="button" class="btn btn-text btn-sm" data-delete-catalogue-part="${escapeAttr(p.id)}" title="Delete part">&times;</button>
                        </div>
                      </div>
                    `
                  })
            }
          </div>
        </div>
      </div>
    `
  }

  function renderShareModalHtml() {
    if (!activeShareModalJobId) return ''
    const job = (localFirst.state.jobs || []).find((h) => h.id === activeShareModalJobId)
    if (!job) return ''
    const links = localFirst.getShareLinks(job)
    return `
      <div class="share-modal-backdrop" data-testid="share-job-modal">
        <div class="card edit-card share-modal-card">
          <div class="card-title">
            <h2>Share Job: ${job.name}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint">
              This job (and its linked bike history) is encrypted client-side with <strong>AES-256-GCM</strong> (<code>ENC:...</code>) and signed with your device's <strong>ECDSA P-256</strong> private key before syncing to Firestore (<code>/shared_jobs/${
                links ? links.docId : ''
              }</code>).
            </p>
            ${
              links
                ? `
              <label class="form-field">
                <span>Customer Tracking &amp; Chat Link (Read-Only Status + Encrypted Chat)</span>
                <div class="input-with-icon">
                  <input type="text" id="share-customer-url" readonly value="${links.customerUrl}" />
                  <button type="button" id="btn-copy-customer-url" class="btn btn-primary btn-sm">Copy</button>
                </div>
              </label>

              <label class="form-field">
                <span>Co-Mechanic / Editor Link</span>
                <div class="input-with-icon">
                  <input type="text" id="share-editor-url" readonly value="${links.editorUrl}" />
                  <button type="button" id="btn-copy-editor-url" class="btn btn-secondary btn-sm">Copy</button>
                </div>
              </label>

              <div class="form-row-2">
                <label class="form-field">
                  <span>Share Document ID</span>
                  <input type="text" readonly value="${links.docId}" />
                </label>
                <label class="form-field">
                  <span>AES-256-GCM Encryption Key</span>
                  <input type="text" readonly value="${links.password}" />
                </label>
              </div>

              <div class="invite-token-section">
                <button type="button" id="btn-generate-single-invite" class="btn btn-secondary btn-sm">
                  Generate Single-Use Co-Editor Invite Token
                </button>
                <div id="single-invite-output" class="panel-hint"></div>
              </div>
            `
                : '<p>Initializing encrypted share document...</p>'
            }
          </div>
          <div class="card-actions">
            <button type="button" id="btn-close-share-modal" class="btn btn-primary">Done</button>
          </div>
        </div>
      </div>
    `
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
        showImportForm = false
        activeShareModalJobId = null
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

    const toggleShopPagesBtn = wrapper.querySelector('#btn-toggle-shop-pages')
    if (toggleShopPagesBtn) {
      toggleShopPagesBtn.addEventListener('click', () => {
        showShopPages = !showShopPages
        if (!showShopPages) editingShopPageId = null
        showPartsCatalogue = false
        showCreateForm = false
        showImportForm = false
        showAddBikeForm = false
        syncRouteUrl(showShopPages ? '/pages' : '/jobs')
        render()
      })
    }

    const closeShopPagesBtn = wrapper.querySelector('#btn-close-shop-pages')
    if (closeShopPagesBtn) {
      closeShopPagesBtn.addEventListener('click', () => {
        showShopPages = false
        editingShopPageId = null
        syncRouteUrl('/jobs')
        render()
      })
    }

    const cancelEditShopPageBtn = wrapper.querySelector('#btn-cancel-edit-shop-page')
    if (cancelEditShopPageBtn) {
      cancelEditShopPageBtn.addEventListener('click', () => {
        editingShopPageId = null
        render()
      })
    }

    const handlePublishPublicShop = () => {
      const preCheck = localFirst.getMapListingReadiness()
      localFirst.publishPublicShopShare().then((res) => {
        if (!res.syncedToCloud) {
          setBanner(
            `Signed public bundle built locally, but could not sync to the cloud right now. Your shop will appear on the map once synced to the cloud.`,
            'info'
          )
          return
        }
        if (res.readiness?.listedOnMap) {
          setBanner(
            `Synced "${res.shopName}" to the cloud (${res.publicParts.length} Customer Menu item(s), opening hours: ${res.openingHours}). Your shop is now eligible to appear on the public map!`,
            'success'
          )
        } else {
          const missing = (res.readiness?.missingItems || preCheck.missingItems).join(', ')
          setBanner(
            `Synced public data for "${res.shopName}", but your shop will not be listed on the map until you also add: ${missing}.`,
            'info'
          )
        }
      })
    }

    const publishPublicShopBtn = wrapper.querySelector('#btn-publish-public-shop')
    if (publishPublicShopBtn) {
      publishPublicShopBtn.addEventListener('click', handlePublishPublicShop)
    }

    const removePublicShopBtn = wrapper.querySelector('#btn-remove-public-shop')
    if (removePublicShopBtn) {
      removePublicShopBtn.addEventListener('click', () => {
        if (
          typeof window !== 'undefined' &&
          typeof window.confirm === 'function' &&
          !window.__VITEST__ &&
          !window.confirm(
            'Remove your bike shop’s public listing, storefront pages, and Customer Menu from the cloud? Your local & encrypted workshop data will NOT be deleted. (Verified with your private key.)'
          )
        ) {
          return
        }
        localFirst
          .removePublicShopShare({ simpleIdb: app?.SimpleIDB || null })
          .then((res) => {
            setBanner(
              res.deleted
                ? 'Removed public shop data from the cloud (verified with your private key). Local & encrypted data kept.'
                : 'No public shop listing was found in the cloud.',
              'success'
            )
          })
          .catch((err) => {
            setBanner(`Could not remove public data: ${err.message || err}`, 'error')
          })
      })
    }

    const bannerPublishPublicBtn = wrapper.querySelector('#btn-banner-publish-public')
    if (bannerPublishPublicBtn) {
      bannerPublishPublicBtn.addEventListener('click', handlePublishPublicShop)
    }

    const shopPageImageFile = wrapper.querySelector('#shop-page-image-file')
    if (shopPageImageFile) {
      let loadedShopImg = null
      const aspectEl = wrapper.querySelector('#shop-page-aspect-ratio')
      const grayEl = wrapper.querySelector('#shop-page-grayscale')
      const customRowEl = wrapper.querySelector('#shop-page-custom-ratio-row')
      const customWEl = wrapper.querySelector('#shop-page-custom-w')
      const customHEl = wrapper.querySelector('#shop-page-custom-h')
      const focusXEl = wrapper.querySelector('#shop-page-focus-x')
      const focusYEl = wrapper.querySelector('#shop-page-focus-y')
      const previewEl = wrapper.querySelector('#shop-page-image-preview')
      const infoEl = wrapper.querySelector('#shop-page-image-info')
      const imgUrlEl = wrapper.querySelector('#shop-page-image')
      const img512UrlEl = wrapper.querySelector('#shop-page-image-512')
      const thumbUrlEl = wrapper.querySelector('#shop-page-image-thumb')

      if (imgUrlEl && previewEl) {
        imgUrlEl.addEventListener('input', () => {
          const val = imgUrlEl.value.trim()
          if (val && /^(https?:\/\/|\/|data:image\/)/i.test(val)) {
            previewEl.src = val
            previewEl.style.display = 'block'
          } else {
            previewEl.style.display = 'none'
          }
        })
      }

      const reprocessShopImg = async () => {
        if (!loadedShopImg) return
        if (customRowEl) customRowEl.style.display = aspectEl?.value === 'custom' ? '' : 'none'
        try {
          const res = await processImageSource(loadedShopImg, {
            maxWidth: 1024,
            mediumWidth: 512,
            thumbWidth: 20,
            aspectRatio: aspectEl?.value || 'original',
            customRatioW: customWEl?.value || 16,
            customRatioH: customHEl?.value || 9,
            focusX: Number(focusXEl?.value ?? 50) / 100,
            focusY: Number(focusYEl?.value ?? 50) / 100,
            grayscale: Boolean(grayEl?.checked)
          })
          if (imgUrlEl) imgUrlEl.value = res.dataUrl
          if (img512UrlEl) img512UrlEl.value = res.dataUrl512
          if (thumbUrlEl) thumbUrlEl.value = res.thumbnailDataUrl
          if (previewEl) {
            previewEl.src = res.dataUrl
            previewEl.style.display = 'block'
          }
          if (infoEl) {
            infoEl.textContent = `Resized client-side: ${res.width}×${res.height}px + ${res.mediumWidth}×${res.mediumHeight}px${
              res.grayscale ? ' (B&W)' : ''
            } • Thumb: ${res.thumbWidth}×${res.thumbHeight}px`
          }
        } catch (err) {
          if (infoEl) infoEl.textContent = err.message || 'Could not process image'
        }
      }

      shopPageImageFile.addEventListener('change', () => {
        const f = shopPageImageFile.files?.[0]
        if (!f) return
        loadImageFromFile(f)
          .then((img) => {
            loadedShopImg = img
            return reprocessShopImg()
          })
          .catch(() => {
            if (infoEl) infoEl.textContent = 'Could not decode image'
          })
      })

      ;[aspectEl, grayEl, customWEl, customHEl, focusXEl, focusYEl].forEach((ctrl) => {
        if (ctrl) {
          ctrl.addEventListener('input', reprocessShopImg)
          ctrl.addEventListener('change', reprocessShopImg)
        }
      })
    }

    const saveShopPageBtn = wrapper.querySelector('#btn-save-shop-page')
    if (saveShopPageBtn) {
      saveShopPageBtn.addEventListener('click', () => {
        const url = wrapper.querySelector('#shop-page-url')?.value.trim() || '/'
        const title = wrapper.querySelector('#shop-page-title')?.value.trim() || ''
        const content = wrapper.querySelector('#shop-page-content')?.value.trim() || ''
        const image = wrapper.querySelector('#shop-page-image')?.value.trim() || ''
        const image512 = wrapper.querySelector('#shop-page-image-512')?.value.trim() || ''
        const imageThumb = wrapper.querySelector('#shop-page-image-thumb')?.value.trim() || ''
        const weight = parseFloat(wrapper.querySelector('#shop-page-weight')?.value || '10')
        const publishedEl = wrapper.querySelector('#shop-page-published')
        const published = publishedEl ? Boolean(publishedEl.checked) : true
        if (!title && !content) return
        localFirst
          .saveShopPage({
            ...(editingShopPageId ? { id: editingShopPageId } : {}),
            url,
            title,
            content,
            image,
            image512,
            imageThumb,
            Weight: Number.isFinite(weight) ? weight : 10,
            published
          })
          .then(() => {
            const wasEdit = Boolean(editingShopPageId)
            editingShopPageId = null
            setBanner(
              published
                ? wasEdit
                  ? `Updated published page "${title}"!`
                  : `Added published page "${title}" for ${url}!`
                : wasEdit
                  ? `Saved "${title}" as private draft (encrypted backup only).`
                  : `Saved "${title}" as private draft for ${url} (stored in your encrypted backup until published).`,
              'success'
            )
          })
      })
    }

    wrapper.querySelectorAll('[data-action="toggle-shop-page-published"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pId = btn.getAttribute('data-page-id') || ''
        if (!pId) return
        const targetPage = localFirst
          .getShopPages(localFirst.getActiveShopId(), [], { includeUnpublished: true })
          .find((p) => p.id === pId)
        if (!targetPage) return
        const nextPublished = targetPage.published === false
        localFirst
          .saveShopPage({
            ...targetPage,
            published: nextPublished
          })
          .then(() => {
            setBanner(
              nextPublished
                ? `Published "${targetPage.title}"! Click "Publish Public Share" to push it to the public storefront.`
                : `Moved "${targetPage.title}" to private draft (encrypted backup only). Click "Publish Public Share" to remove it from the public storefront.`,
              'success'
            )
          })
      })
    })

    wrapper.querySelectorAll('[data-action="edit-shop-page"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingShopPageId = btn.getAttribute('data-page-id') || null
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="delete-shop-page"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pId = btn.getAttribute('data-page-id') || ''
        if (!pId) return
        localFirst.deleteShopPage(pId)
        if (editingShopPageId === pId) editingShopPageId = null
        render()
      })
    })

    const togglePartsBtn = wrapper.querySelector('#btn-toggle-parts-catalogue')
    if (togglePartsBtn) {
      togglePartsBtn.addEventListener('click', () => {
        showPartsCatalogue = !showPartsCatalogue
        showShopPages = false
        showAddBikeForm = false
        showCreateForm = false
        showImportForm = false
        syncRouteUrl(showPartsCatalogue ? '/parts' : '/jobs')
        render()
      })
    }

    const closePartsBtn = wrapper.querySelector('#btn-close-parts-catalogue')
    if (closePartsBtn) {
      closePartsBtn.addEventListener('click', () => {
        showPartsCatalogue = false
        syncRouteUrl('/jobs')
        render()
      })
    }

    const saveCatPartBtn = wrapper.querySelector('#btn-save-catalogue-part')
    if (saveCatPartBtn) {
      saveCatPartBtn.addEventListener('click', () => {
        const title = wrapper.querySelector('#cat-part-title')?.value.trim() || ''
        const category = wrapper.querySelector('#cat-part-category')?.value.trim() || 'Parts'
        const make = wrapper.querySelector('#cat-part-make')?.value.trim() || ''
        const itemPrice = parseFloat(
          wrapper.querySelector('#cat-part-item-price')?.value || '0'
        )
        const labourPrice = parseFloat(
          wrapper.querySelector('#cat-part-labour-price')?.value || '0'
        )
        const cost = parseFloat(wrapper.querySelector('#cat-part-cost')?.value || '0') || 0
        const lastOrder = wrapper.querySelector('#cat-part-last-order')?.value.trim() || ''
        const orderedBy = wrapper.querySelector('#cat-part-ordered-by')?.value.trim() || ''
        const internalNotes = wrapper.querySelector('#cat-part-internal-notes')?.value.trim() || ''
        const customerSelectable = Boolean(
          wrapper.querySelector('#cat-part-customer-selectable')?.checked
        )
        const jobDescription =
          wrapper.querySelector('#cat-part-job-description')?.value.trim() || ''
        const image = sanitizePartImageSrc(wrapper.querySelector('#cat-part-image')?.value || '')
        if (!title) return
        const existingPart = editingPartId ? localFirst.getPart(editingPartId) : null
        const payload = existingPart
          ? {
              ...existingPart,
              id: editingPartId,
              title,
              displayName: title,
              category,
              make,
              itemPrice,
              labourPrice,
              cost,
              lastOrder,
              orderedBy,
              internalNotes,
              jobDescription,
              image,
              customerSelectable
            }
          : {
              title,
              category,
              make,
              itemPrice,
              labourPrice,
              cost,
              lastOrder,
              orderedBy,
              internalNotes,
              jobDescription,
              image,
              customerSelectable
            }
        const wasEditing = Boolean(editingPartId)
        editingPartId = null
        localFirst.savePart(payload).then(() => {
          setBanner(
            wasEditing ? `Updated part "${title}"!` : `Added "${title}" to Shop Parts!`,
            'success'
          )
        })
      })
    }

    const catPartImgFile = wrapper.querySelector('#cat-part-image-file')
    const catPartImgInput = wrapper.querySelector('#cat-part-image')
    const catPartImgPreview = wrapper.querySelector('#cat-part-image-preview')
    const catPartImgInfo = wrapper.querySelector('#cat-part-image-info')
    const clearCatPartImgBtn = wrapper.querySelector('#btn-clear-cat-part-image')

    const syncCatPartImgPreview = (rawSrc, infoText = '') => {
      const safe = sanitizePartImageSrc(rawSrc)
      if (catPartImgPreview) {
        catPartImgPreview.src = safe
        catPartImgPreview.style.display = safe ? 'block' : 'none'
      }
      if (clearCatPartImgBtn) {
        clearCatPartImgBtn.style.display = safe ? 'inline-flex' : 'none'
      }
      if (catPartImgInfo && infoText !== null) {
        catPartImgInfo.textContent = infoText
      }
    }

    if (catPartImgFile) {
      catPartImgFile.addEventListener('change', () => {
        const f = catPartImgFile.files?.[0]
        if (!f) return
        if (catPartImgInfo) catPartImgInfo.textContent = 'Resizing to max 200×200...'
        loadImageFromFile(f)
          .then((img) =>
            processImageSource(img, {
              maxWidth: 200,
              maxHeight: 200,
              mediumWidth: 200,
              mimeType: 'image/jpeg',
              quality: 0.78
            })
          )
          .then((res) => {
            if (catPartImgInput) catPartImgInput.value = res.dataUrl
            const approxKb = (res.dataUrl.length / 1024).toFixed(1)
            syncCatPartImgPreview(
              res.dataUrl,
              `Resized to ${res.width}×${res.height}px (${approxKb} KB Base64 data URL — ready for Firestore)`
            )
          })
          .catch((err) => {
            if (catPartImgInfo) {
              catPartImgInfo.textContent = err?.message || 'Could not decode image'
            }
          })
      })
    }

    if (catPartImgInput) {
      catPartImgInput.addEventListener('input', () => {
        const val = catPartImgInput.value.trim()
        const safe = sanitizePartImageSrc(val)
        syncCatPartImgPreview(
          safe,
          val && !safe ? 'Please enter a valid data:image/... or https:// URL.' : ''
        )
      })
    }

    if (clearCatPartImgBtn) {
      clearCatPartImgBtn.addEventListener('click', () => {
        if (catPartImgInput) catPartImgInput.value = ''
        if (catPartImgFile) catPartImgFile.value = ''
        syncCatPartImgPreview('', '')
      })
    }

    const catCustMenuCb = wrapper.querySelector('#cat-part-customer-selectable')
    const catMdWrap = wrapper.querySelector('#cat-part-markdown-editor-wrap')
    const catMdTextarea = wrapper.querySelector('#cat-part-job-description')
    const catMdPreview = wrapper.querySelector('#cat-part-markdown-preview')
    if (catCustMenuCb && catMdWrap) {
      catCustMenuCb.addEventListener('change', () => {
        catMdWrap.style.display = catCustMenuCb.checked ? 'block' : 'none'
      })
    }
    if (catMdTextarea && catMdPreview) {
      catMdTextarea.addEventListener('input', () => {
        const mdVal = catMdTextarea.value.trim()
        catMdPreview.innerHTML = mdVal
          ? renderSafeMarkdown(mdVal)
          : '<span class="panel-hint" style="margin:0;">Preview will appear here as you type Markdown above.</span>'
      })
    }

    const partsSearchInput = wrapper.querySelector('#parts-search-input')
    if (partsSearchInput) {
      partsSearchInput.addEventListener('input', (e) => {
        partsSearchQuery = e.target.value
        render()
        const refocused = wrapper.querySelector('#parts-search-input')
        if (refocused) {
          refocused.focus()
          refocused.setSelectionRange(partsSearchQuery.length, partsSearchQuery.length)
        }
      })
    }

    wrapper.querySelectorAll('[data-toggle-customer-part]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const partId = cb.getAttribute('data-toggle-customer-part') || ''
        if (!partId) return
        localFirst.togglePartCustomerSelectable(partId).then(() => {
          render()
        })
      })
    })

    const cancelEditPartBtn = wrapper.querySelector('#btn-cancel-edit-part')
    if (cancelEditPartBtn) {
      cancelEditPartBtn.addEventListener('click', () => {
        editingPartId = null
        render()
      })
    }

    wrapper.querySelectorAll('[data-edit-catalogue-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const partId = btn.getAttribute('data-edit-catalogue-part')
        editingPartId = editingPartId === partId ? null : partId
        render()
      })
    })

    const seedShopPartsBtn = wrapper.querySelector('#btn-seed-shop-parts')
    if (seedShopPartsBtn) {
      seedShopPartsBtn.addEventListener('click', () => {
        localFirst.seedDefaultPartsForShop()
        render()
      })
    }

    const downloadCsvTemplateBtn = wrapper.querySelector('#btn-download-parts-csv-template')
    if (downloadCsvTemplateBtn) {
      downloadCsvTemplateBtn.addEventListener('click', () => {
        const csv = localFirst.getPartsCsvTemplate()
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = 'parts-template.csv'
        document.body.appendChild(a)
        a.click()
        a.remove()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      })
    }

    const importCsvBtn = wrapper.querySelector('#btn-import-parts-csv')
    const importCsvInput = wrapper.querySelector('#parts-csv-file')
    if (importCsvBtn && importCsvInput) {
      importCsvBtn.addEventListener('click', () => {
        importCsvInput.click()
      })
      importCsvInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0]
        if (!file) return
        const csvText =
          typeof file.text === 'function'
            ? await file.text()
            : await new Promise((resolve, reject) => {
                const reader = new FileReader()
                reader.onload = () => resolve(String(reader.result || ''))
                reader.onerror = () => reject(reader.error)
                reader.readAsText(file)
              })
        const res = localFirst.importPartsFromCsv(csvText)
        const total = res.importedCount + res.updatedCount
        if (total > 0) {
          const extras = []
          if (res.convertedHtmlCount > 0) {
            extras.push(`${res.convertedHtmlCount} HTML→Markdown`)
          }
          if (res.customerMenuCount > 0) {
            extras.push(`${res.customerMenuCount} on Customer Menu`)
          }
          extras.push(`${res.skippedCount} skipped`)
          setBanner(
            `Imported ${res.importedCount} new and updated ${res.updatedCount} parts (${extras.join(', ')}).`,
            'success'
          )
        } else {
          setBanner('No valid parts found in CSV.', 'error')
        }
      })
    }

    wrapper.querySelectorAll('[data-delete-catalogue-part]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const partId = btn.getAttribute('data-delete-catalogue-part')
        if (editingPartId === partId) editingPartId = null
        localFirst.deletePart(partId)
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="edit-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bId = btn.getAttribute('data-bike-id')
        editingBikeId = editingBikeId === bId ? null : bId
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="cancel-edit-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        editingBikeId = null
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="save-edit-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bId = btn.getAttribute('data-bike-id')
        const existing = localFirst.getBike(bId)
        if (!existing) return
        const make = wrapper.querySelector(`#edit-bike-make-${bId}`)?.value.trim() || ''
        const model = wrapper.querySelector(`#edit-bike-model-${bId}`)?.value.trim() || ''
        const color =
          wrapper.querySelector(`#edit-bike-color-${bId}`)?.value || existing.color || '#33B679'
        const owner = wrapper.querySelector(`#edit-bike-owner-${bId}`)?.value.trim() || ''
        const phone = wrapper.querySelector(`#edit-bike-phone-${bId}`)?.value.trim() || ''
        const notes = wrapper.querySelector(`#edit-bike-notes-${bId}`)?.value.trim() || ''
        if (!make && !model) return

        localFirst.saveBike({
          ...existing,
          id: bId,
          make,
          model,
          color,
          phone,
          notes,
          customer: {
            ...(existing.customer || {}),
            name: owner,
            phone
          }
        })
        editingBikeId = null
        setBanner(`Updated bike "${make} ${model}"!`, 'success')
      })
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
        if (!existing) return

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
          }
        }

        const prevStatus = getStatus(existing)
        localFirst.saveJob(updatedJob)
        if (newStatus && newStatus !== prevStatus) {
          localFirst.updateJobStatus(jId, newStatus)
        }
        editingJobId = null
        setBanner(`Updated job "${jobName}"!`, 'success')
      })
    })

    const toggleAddBikeBtn = wrapper.querySelector('#btn-toggle-add-bike')
    if (toggleAddBikeBtn) {
      toggleAddBikeBtn.addEventListener('click', () => {
        showAddBikeForm = !showAddBikeForm
        showCreateForm = false
        showShopPages = false
        showImportForm = false
        showPartsCatalogue = false
        syncRouteUrl('/jobs')
        render()
      })
    }

    const cancelAddBikeBtn = wrapper.querySelector('#btn-cancel-add-bike')
    if (cancelAddBikeBtn) {
      cancelAddBikeBtn.addEventListener('click', () => {
        showAddBikeForm = false
        render()
      })
    }

    const saveBikeBtn = wrapper.querySelector('#btn-save-bike')
    if (saveBikeBtn) {
      saveBikeBtn.addEventListener('click', () => {
        const make = wrapper.querySelector('#bike-form-make')?.value.trim() || ''
        const model = wrapper.querySelector('#bike-form-model')?.value.trim() || ''
        const color = wrapper.querySelector('#bike-form-color')?.value || '#33B679'
        const owner = wrapper.querySelector('#bike-form-owner')?.value.trim() || ''
        const phone = wrapper.querySelector('#bike-form-phone')?.value.trim() || ''
        const notes = wrapper.querySelector('#bike-form-notes')?.value.trim() || ''
        if (!make && !model) return

        localFirst.saveBike({
          make,
          model,
          color,
          phone,
          notes,
          customer: { name: owner, phone, email: '' }
        })
        showAddBikeForm = false
        setBanner(`Saved bike "${make} ${model}" locally!`, 'success')
      })
    }

    wrapper.querySelectorAll('[data-action="toggle-bike-history"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bId = btn.getAttribute('data-bike-id')
        expandedBikeHistoryId = expandedBikeHistoryId === bId ? null : bId
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="add-bike-history"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bId = btn.getAttribute('data-bike-id')
        const date = wrapper.querySelector(`#bh-date-${bId}`)?.value || localFirst.getTodayKey()
        const title = wrapper.querySelector(`#bh-title-${bId}`)?.value.trim() || ''
        const notes = wrapper.querySelector(`#bh-notes-${bId}`)?.value.trim() || ''
        if (!title) return
        localFirst.addBikeHistoryEntry(bId, { date, title, notes }).then(() => {
          render()
        })
      })
    })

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
      const hideDescInTree = localFirst.state.role === 'customer'
      resultsEl.innerHTML = renderGroupedPartResultsHtml(matches, bikeMake, (p, showCat) =>
        renderPartPickerRowHtml(p, {
          showCat,
          bikeMake,
          app,
          hideDesc: hideDescInTree,
          buttonAttrs: `data-action="quick-pick-part" data-job-id="${escapeAttr(jId)}" data-part-id="${escapeAttr(p.id)}"`
        })
      )

      resultsEl.querySelectorAll('[data-action="quick-pick-part"]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const partId = btn.getAttribute('data-part-id') || ''
          const qty = parseInt(wrapper.querySelector(`#quick-part-qty-${jId}`)?.value || '1', 10)
          if (!partId) return
          localFirst.addJobPart(jId, { partId, num: Math.max(1, qty || 1) }).then(() => {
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

    wrapper.querySelectorAll('[data-action="quick-add-catalogue-part"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jId = btn.getAttribute('data-job-id')
        const partId = wrapper.querySelector(`#quick-part-select-${jId}`)?.value || ''
        const qty = parseInt(wrapper.querySelector(`#quick-part-qty-${jId}`)?.value || '1', 10)
        if (!partId) return
        localFirst.addJobPart(jId, { partId, num: qty }).then(() => {
          render()
        })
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
        preselectedBikeId = btn.getAttribute('data-bike-id') || ''
        showCreateForm = true
        showAddBikeForm = false
        showImportForm = false
        showPartsCatalogue = false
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

    const bikeSelect = wrapper.querySelector('#new-job-bike-select')
    if (bikeSelect) {
      bikeSelect.addEventListener('change', () => {
        preselectedBikeId = bikeSelect.value
        render()
      })
    }

    const syncMaxPriceFromSelectedItems = () => {
      if (userEditedMaxPrice) return
      const partsTotal = pendingNewJobParts.reduce(
        (acc, item) => acc + ((+item.itemPrice || 0) + (+item.labourPrice || 0)) * (+item.num || 1),
        0
      )
      const labourInputVal = parseFloat(wrapper.querySelector('#new-labour-price')?.value || '0')
      const extraLabour = Number.isFinite(labourInputVal) && labourInputVal > 0 ? labourInputVal : 0
      const baseTotal = partsTotal + extraLabour
      const nextVal =
        baseTotal > 0 ? (Math.round(baseTotal * 1.1 * 100) / 100).toFixed(2) : '45'
      newJobMaxPriceValue = nextVal
      const priceInp = wrapper.querySelector('#new-service-price')
      if (priceInp) priceInp.value = nextVal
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
          }
        })
      })
      stagedEl.querySelectorAll('[data-remove-staged-part]').forEach((remBtn) => {
        remBtn.addEventListener('click', () => {
          const idx = parseInt(remBtn.getAttribute('data-remove-staged-part'), 10)
          pendingNewJobParts.splice(idx, 1)
          renderNewJobStagedParts()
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
            ? `<div class="panel-hint" style="margin:0;">No Customer Menu items listed for this bike shop yet — enter a custom description below.</div>`
            : `<div class="panel-hint" style="margin:0;">Select a bike shop above to load their Customer Menu.</div>`
        } else {
          resultsEl.innerHTML = `<div class="panel-hint" style="margin:0;">No shop parts yet — add parts in Parts or enter a custom item below.</div>`
        }
        return
      }
      const bikeMake = (wrapper.querySelector('#new-bike-make')?.value || '').trim()
      const matches = filterPartsList(allParts, newJobPartSearchQuery, bikeMake)
      if (matches.length === 0) {
        resultsEl.innerHTML = `<div class="panel-hint" style="margin:0;">No parts match "${escapeAttr(newJobPartSearchQuery)}".</div>`
        return
      }
      const hideDescInTree = localFirst.state.role === 'customer'
      resultsEl.innerHTML = renderGroupedPartResultsHtml(matches, bikeMake, (p, showCat) =>
        renderPartPickerRowHtml(p, {
          showCat,
          bikeMake,
          app,
          hideDesc: hideDescInTree,
          descTestId: `part-picker-desc-${p.id}`,
          buttonAttrs: `data-action="stage-new-job-part" data-part-id="${escapeAttr(p.id)}"`
        })
      )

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
        })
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

    const newServicePriceInput = wrapper.querySelector('#new-service-price')
    if (newServicePriceInput) {
      const markUserEditedPrice = (e) => {
        userEditedMaxPrice = true
        newJobMaxPriceValue = e.target.value
      }
      newServicePriceInput.addEventListener('input', markUserEditedPrice)
      newServicePriceInput.addEventListener('change', markUserEditedPrice)
    }

    const newLabourPriceInput = wrapper.querySelector('#new-labour-price')
    if (newLabourPriceInput) {
      newLabourPriceInput.addEventListener('input', () => syncMaxPriceFromSelectedItems())
      newLabourPriceInput.addEventListener('change', () => syncMaxPriceFromSelectedItems())
    }

    const renderNewJobShopPicker = () => {
      const pickerWrap = wrapper.querySelector('#new-job-shop-picker-wrap')
      if (!pickerWrap) return
      const activeSelectedShopId = localFirst.getSelectedShopId()
      lastObservedSelectedShopId = activeSelectedShopId

      // Once a bike shop is already selected, hide the "Select Bike Shop" dropdown
      // (the persistent footer shows the selected shop with an × button to clear/change it)
      if (activeSelectedShopId) {
        pickerWrap.innerHTML = newJobShopImportStatus
          ? `<div id="new-job-shop-import-status" data-testid="new-job-shop-import-status" class="panel-hint" style="margin-bottom: 10px;">${escapeAttr(newJobShopImportStatus)}</div>`
          : ''
        return
      }

      const availableShops = getMergedAvailableShopsForCustomer()
      pickerWrap.innerHTML = `
        <label class="form-field" style="margin-bottom: 10px;">
          <span>Bike Shop (select to load their Customer Menu)</span>
          <select
            id="new-job-shop-select"
            class="form-select"
            data-testid="new-job-shop-select"
          >
            <option value="">-- Select a Bike Shop --</option>
            ${availableShops
              .map((s) => {
                const suffix = s.publicPartCount > 0 ? ` (${s.publicPartCount} menu items)` : ''
                return `<option value="${escapeAttr(s.shopId)}">${escapeAttr(s.shopName || s.shopId)}${suffix}</option>`
              })
              .join('')}
          </select>
          <div
            id="new-job-shop-import-status"
            data-testid="new-job-shop-import-status"
            class="panel-hint"
            style="margin-top: 4px;"
          >${escapeAttr(newJobShopImportStatus)}</div>
        </label>
      `

      const newJobShopSelect = pickerWrap.querySelector('#new-job-shop-select')
      if (newJobShopSelect) {
        newJobShopSelect.addEventListener('change', async () => {
          const chosenShopId = newJobShopSelect.value.trim()
          pendingNewJobParts = []
          userEditedMaxPrice = false
          newJobMaxPriceValue = '45'
          renderNewJobStagedParts()
          const statusEl = pickerWrap.querySelector('#new-job-shop-import-status')

          if (!chosenShopId) {
            localFirst.setSelectedShop('')
            newJobShopImportStatus = ''
            if (statusEl) statusEl.textContent = ''
            renderNewJobPartResults()
            return
          }

          const mergedShops = getMergedAvailableShopsForCustomer()
          const chosenShop = mergedShops.find((s) => s.shopId === chosenShopId)
          if (!chosenShop || !localFirst.hasCustomerMenu(chosenShop)) {
            localFirst.setSelectedShop('')
            newJobShopImportStatus = 'Only bike shops with a Customer Menu can be selected.'
            renderNewJobShopPicker()
            renderNewJobPartResults()
            return
          }
          const shopLabel = chosenShop.shopName || chosenShopId
          newJobShopImportStatus = `Loading Customer Menu from ${shopLabel}...`
          if (statusEl) statusEl.textContent = newJobShopImportStatus

          try {
            const res = await localFirst.importPublicPartsForShop(
              chosenShopId,
              chosenShop._bundle || null
            )
            newJobShopImportStatus =
              res.partCount > 0
                ? `Loaded ${res.partCount} verified Customer Menu item(s) from ${shopLabel}.`
                : `${shopLabel} does not have a Customer Menu published yet and cannot be selected.`
          } catch (err) {
            newJobShopImportStatus = `Could not load Customer Menu from ${shopLabel}: ${err.message}`
          }

          renderNewJobShopPicker()
          renderNewJobPartResults()
        })
      }
    }

    if (showCreateForm && localFirst.state.role === 'customer') {
      renderNewJobShopPicker()
      syncCreateFormShopPicker = () => {
        renderNewJobShopPicker()
        renderNewJobStagedParts()
        renderNewJobPartResults()
      }
    } else {
      syncCreateFormShopPicker = null
    }

    const toggleCreateBtn = wrapper.querySelector('#btn-toggle-create')
    if (toggleCreateBtn) {
      toggleCreateBtn.addEventListener('click', () => {
        showCreateForm = !showCreateForm
        if (!showCreateForm) {
          pendingNewJobParts = []
          newJobPartSearchQuery = ''
          userEditedMaxPrice = false
          newJobMaxPriceValue = '45'
          prefillMake = ''
          prefillModel = ''
          prefillDropOff = ''
          prefillNotes = ''
        }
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
        showCreateForm = false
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
        preselectedBikeId = ''
        prefillMake = ''
        prefillModel = ''
        prefillDropOff = ''
        prefillNotes = ''
        pendingNewJobParts = []
        newJobPartSearchQuery = ''
        userEditedMaxPrice = false
        newJobMaxPriceValue = '45'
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

    const saveJobBtn = wrapper.querySelector('#btn-save-job')
    if (saveJobBtn) {
      saveJobBtn.addEventListener('click', () => {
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
        const serviceTitle = wrapper.querySelector('#new-service-title')?.value.trim() || ''
        const servicePrice = parseFloat(wrapper.querySelector('#new-service-price')?.value || '0')
        const labourTitle = wrapper.querySelector('#new-labour-title')?.value.trim() || ''
        const labourPrice = parseFloat(wrapper.querySelector('#new-labour-price')?.value || '0')
        const notes = wrapper.querySelector('#new-job-notes')?.value.trim() || ''

        let bikeIdToUse = chosenBikeId
        if (bikeIdToUse) {
          localFirst.saveBike({
            id: bikeIdToUse,
            make,
            model,
            color,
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
            const labourPrice = +item.labourPrice || 0
            services.push({
              id: `prt_${baseTs}_${idx}`,
              type: 'part',
              partId: item.partId,
              title: item.title,
              ...(item.jobDescription ? { description: item.jobDescription } : {}),
              itemPrice,
              labourPrice,
              price: itemPrice + labourPrice,
              num: Math.max(1, parseInt(item.num || '1', 10) || 1)
            })
          })
        }

        if (serviceTitle) {
          services.push({
            id: 'srv_' + Date.now(),
            type: 'service',
            title: serviceTitle,
            price: servicePrice || 0,
            num: 1
          })
        }

        if (labourTitle || labourPrice > 0) {
          services.push({
            id: 'lab_' + Date.now(),
            type: 'labour',
            title: labourTitle || 'Workshop Labour',
            itemPrice: 0,
            labourPrice: labourPrice || 0,
            price: labourPrice || 0,
            num: 1
          })
        }

        const chosenShopIdForJob =
          localFirst.state.role === 'customer'
            ? wrapper.querySelector('#new-job-shop-select')?.value.trim() ||
              localFirst.getSelectedShopId() ||
              ''
            : localFirst.getActiveShopId()
        const chosenShopMeta = chosenShopIdForJob
          ? getMergedAvailableShopsForCustomer().find((s) => s.shopId === chosenShopIdForJob)
          : null
        const customerDropOffTime =
          wrapper.querySelector('#new-job-dropoff-time')?.value.trim() || ''
        const targetShopPk =
          chosenShopMeta?.publicKey ||
          (localFirst.state.role === 'customer' ? localFirst.getSelectedShopPublicKey() : '')

        const newJob = {
          id: 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7),
          name: jobName,
          description: notes,
          category: 'Repair',
          colorTheme: color,
          createdByRole: localFirst.state.role || 'customer',
          ...(chosenShopIdForJob ? { shopId: chosenShopIdForJob } : {}),
          ...(chosenShopMeta?.shopName ? { shopName: chosenShopMeta.shopName } : {}),
          ...(targetShopPk ? { shopPublicKey: targetShopPk, ownerPublicKey: targetShopPk } : {}),
          ...(localFirst.state.role === 'customer' || customerDropOffTime
            ? {
                booking: {
                  status: 'pending',
                  customerDropOffTime,
                  shopConfirmedTime: '',
                  rejectionReason: '',
                  shopName: chosenShopMeta?.shopName || ''
                }
              }
            : {}),
          bike: bikeIdToUse,
          theBike: { id: bikeIdToUse, make, model, color },
          customer: { name: custName, phone: custPhone, email: custEmail },
          phone: custPhone,
          email: custEmail,
          services,
          ...(Number.isFinite(servicePrice) && servicePrice > 0 ? { maxPrice: servicePrice } : {}),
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

        localFirst.saveJob(newJob)
        showCreateForm = false
        preselectedBikeId = ''
        prefillMake = ''
        prefillModel = ''
        prefillDropOff = ''
        prefillNotes = ''
        pendingNewJobParts = []
        newJobPartSearchQuery = ''
        userEditedMaxPrice = false
        newJobMaxPriceValue = '45'
        syncRouteUrl('/jobs')
        setBanner(`Saved job "${jobName}" locally!`, 'success')
      })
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
        render()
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
          job.sharing.enableChat = true
          localFirst.saveState(true)
          localFirst.enableJobSharing(jobId).catch((err) => {
            console.warn('Offline or Firestore share upload warning:', err)
          })
        }
        activeShareModalJobId = jobId
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="delete-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jobId = btn.getAttribute('data-job-id')
        localFirst.deleteJob(jobId)
        render()
      })
    })

    const closeShareBtn = wrapper.querySelector('#btn-close-share-modal')
    if (closeShareBtn) {
      closeShareBtn.addEventListener('click', () => {
        activeShareModalJobId = null
        render()
      })
    }

    const copyCustomerBtn = wrapper.querySelector('#btn-copy-customer-url')
    if (copyCustomerBtn) {
      copyCustomerBtn.addEventListener('click', () => {
        const inp = wrapper.querySelector('#share-customer-url')
        if (inp && navigator.clipboard) {
          navigator.clipboard.writeText(inp.value)
        }
        copyCustomerBtn.textContent = 'Copied!'
      })
    }

    const copyEditorBtn = wrapper.querySelector('#btn-copy-editor-url')
    if (copyEditorBtn) {
      copyEditorBtn.addEventListener('click', () => {
        const inp = wrapper.querySelector('#share-editor-url')
        if (inp && navigator.clipboard) {
          navigator.clipboard.writeText(inp.value)
        }
        copyEditorBtn.textContent = 'Copied!'
      })
    }

    const genInviteBtn = wrapper.querySelector('#btn-generate-single-invite')
    if (genInviteBtn) {
      genInviteBtn.addEventListener('click', () => {
        const job = (localFirst.state.jobs || []).find((h) => h.id === activeShareModalJobId)
        if (!job || !job.sharing) return
        const outEl = wrapper.querySelector('#single-invite-output')
        if (outEl) outEl.textContent = 'Generating signed single-use invite token...'
        localFirst.SyncTargets.Firestore.createShareInviteToken(
          job.sharing.docId,
          job.sharing.password
        )
          .then(({ url }) => {
            if (outEl) {
              outEl.innerHTML = `Single-use invite link: <code>${url}</code>`
            }
          })
          .catch((err) => {
            if (outEl) outEl.textContent = `Could not create cloud token: ${err.message}`
          })
      })
    }
  }

  handleUrlShareImport()
  render()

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
      render()
      return
    }
    if (showCreateForm && localFirst.state.role === 'customer') {
      const nextSelectedShopId = localFirst.getSelectedShopId()
      if (nextSelectedShopId !== lastObservedSelectedShopId) {
        lastObservedSelectedShopId = nextSelectedShopId
        if (!nextSelectedShopId) {
          newJobShopImportStatus = ''
          pendingNewJobParts = []
          userEditedMaxPrice = false
          newJobMaxPriceValue = '45'
        }
        if (typeof syncCreateFormShopPicker === 'function') {
          syncCreateFormShopPicker()
        }
      }
    }
    if (detail && detail.type === 'shop_verification' && showCreateForm) {
      const searchEl = wrapper.querySelector('#new-job-part-search')
      if (searchEl) searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    const isSyncEvent = detail && (detail.type === 'multi_device_sync' || detail.type === 'apply')
    const isTypingInPartsForm =
      showPartsCatalogue &&
      (Boolean(editingPartId) ||
        Boolean(wrapper.querySelector('#cat-part-title')?.value.trim()))
    if (
      !showRoleSwitcher &&
      !isInShopOwnerSetup &&
      !showCreateForm &&
      !showImportForm &&
      !showAddBikeForm &&
      !showShopPages &&
      !activeShareModalJobId &&
      (!showPartsCatalogue || (isSyncEvent && !isTypingInPartsForm))
    ) {
      render()
    }
  })

  const unsubPublicShops =
    app && typeof app.getPublicShops === 'function'
      ? app.getPublicShops((shops) => {
          remotePublicShops = Array.isArray(shops) ? shops : []
          localFirst.maybeAutoSelectDefaultShop(remotePublicShops).catch(() => {})
          if (
            showCreateForm &&
            localFirst.state.role === 'customer' &&
            typeof syncCreateFormShopPicker === 'function'
          ) {
            syncCreateFormShopPicker()
          }
        })
      : null

  return () => {
    unsub()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
  }
}
