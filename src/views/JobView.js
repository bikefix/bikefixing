import { emptyOtherDraft } from '../otherPart.js'
import localFirst, { normalizeRole, getStatus } from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import { formatUserError } from '../core/errorMessages.js'
import { isBlankOrGenericDisplayName } from '../core/geoPricing.js'
import {
  calcPrice,
  escapeHtml,
  verifySignOffBadges,
  captureInputDrafts,
  restoreInputDrafts,
  createBackgroundRenderGuard,
  navigateApp
} from './viewUtils.js'
import { buildPrintableTicketHtml } from './printTicket.js'
import { createLongPressContextMenu } from './contextMenu.js'
import { getJobContextNavigationItems } from './contextNavigation.js'
import {
  mergeChatMessages,
  renderChatMessagesToContainer,
} from './chat/chatHelpers.js'
import { createVoiceNoteRecorder } from './chat/voiceRecorder.js'

export { buildPrintableTicketHtml }
import { buildSharedJobParticipants, renderSharedJobParticipantsHtml } from './job/sharedParticipants.js'
import {
  renderJobDetailHtml,
  renderJobServicesListHtml,
  renderJobLogsListHtml
} from './job/jobDetailHtml.js'
import { t } from '../i18n/index.js'
import { translateDefaultReason } from '../i18n/automatedMessages.js'
import { bindJobDetailEvents, bindServiceRowContextMenus } from './job/bindJobDetailEvents.js'
import { bindAwaitingPartsEvents, renderAwaitingPartsHtml } from './jobs/AwaitingPartsPanel.js'
import { renderReadyMessageModalHtml } from './job/readyMessageModalHtml.js'

export function renderJobView(container, app, params = {}) {
  const jobId = params.id || ''
  const wrapper = document.createElement('div')
  wrapper.className = 'job-detail-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let remoteChatMessages = []
  let unsubChat = null
  let statusBanner = ''
  let activePrintMode = null
  let showDetailEditForm = null
  let myPublicKey = localFirst.CLIENT_ID || ''
  const localSentMsgIds = new Set()
  const pendingMsgIds = new Set()
  const benchChecks = {}
  let detailPartCatPath = ''
  let detailOtherFormOpen = false
  let detailOtherDraft = emptyOtherDraft()
  let statusDropdownOpen = false
  let jobMoreOpen = false
  let lastRenderedHtml = null
  let lastRenderedStatus = null
  let lastRenderedSignedOff = false
  let lastRenderedWorkLocked = false
  let inPlacePatchDepth = 0
  let showReadyMessageModal = false
  let pendingReadyJobId = ''
  let jobDraftSaveTimer = null
  let jobDraftIdleId = null
  let detailPartSearchCleanup = null
  const cancelScheduledJobDraftSave = () => {
    if (jobDraftSaveTimer) {
      clearTimeout(jobDraftSaveTimer)
      jobDraftSaveTimer = null
    }
    if (jobDraftIdleId !== null) {
      if (typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(jobDraftIdleId)
      }
      jobDraftIdleId = null
    }
  }
  let isDestroyed = false
  const serviceContextMenu = createLongPressContextMenu(wrapper)
  const closeServiceContextMenu = () => serviceContextMenu.close()
  let syncJobVoiceControls = null
  const voiceRecorder = createVoiceNoteRecorder({
    onRecorded: (voiceNote) => {
      const currentJob = findJob()
      if (!currentJob || currentJob.conversationEnded) return
      if (
        localFirst.state?.role === 'customer' &&
        isBlankOrGenericDisplayName(localFirst.state?.profile?.displayName)
      ) {
        const riderNameInput = wrapper.querySelector('#chat-rider-name-input')
        const enteredName = riderNameInput?.value.trim() || ''
        if (!enteredName || isBlankOrGenericDisplayName(enteredName)) {
          statusBanner = 'Please enter your name before sending a message.'
          render()
          wrapper.querySelector('#chat-rider-name-input')?.focus()
          return
        }
        localFirst.setRole('customer', { displayName: enteredName })
        if (statusBanner === 'Please enter your name before sending a message.') {
          statusBanner = ''
        }
      }
      cancelScheduledJobDraftSave()
      const captionEl = wrapper.querySelector('#chat-msg-input')
      const caption = captionEl?.value.trim() || ''
      if (captionEl) {
        captionEl.value = ''
      }
      localFirst.setConversationDraft(currentJob, '')
      const posted = localFirst.postConversationMessage(currentJob, caption, {
        senderPublicKey: myPublicKey || localFirst.CLIENT_ID || '',
        voiceNote
      })
      if (posted?.msgId) {
        localSentMsgIds.add(posted.msgId)
      }
      renderChatList(currentJob)
      syncJobContextMenu(
        currentJob,
        Boolean(wrapper.querySelector('[data-testid="detail-edit-job-form"]'))
      )
    },
    onStateChange: (recState) => {
      if (typeof syncJobVoiceControls === 'function') syncJobVoiceControls(recState)
    },
    onError: (err) => {
      statusBanner = err?.message || 'Could not record voice note.'
      render()
    }
  })

  if (localFirst.CryptoKeys && typeof localFirst.CryptoKeys.getOrCreateUserKeyPair === 'function') {
    localFirst.CryptoKeys.getOrCreateUserKeyPair()
      .then((kp) => {
        if (kp && kp.publicKeyBase64) {
          localFirst.CLIENT_ID = kp.publicKeyBase64
          if (kp.publicKeyBase64 !== myPublicKey) {
            myPublicKey = kp.publicKeyBase64
            const curr = findJob()
            if (curr) renderChatList(curr)
          }
        }
      })
      .catch(() => {})
  }

  function findJob() {
    return (localFirst.state.jobs || []).find(
      (h) => h.id === jobId || (h.sharing && h.sharing.docId === jobId)
    )
  }

  function syncJobContextMenu(job, isDetailEditOpen = false) {
    if (typeof app?.setPageContextMenuItems !== 'function') return
    if (isDestroyed || !job) {
      app.setPageContextMenuItems([])
      return
    }
    app.setPageContextMenuItems(
      getJobContextNavigationItems(localFirst, job, {
        isDetailEditOpen,
        onToggleEdit: () => {
          const currentlyOpen = Boolean(
            wrapper.querySelector('[data-testid="detail-edit-job-form"]')
          )
          showDetailEditForm = !currentlyOpen
          render()
        },
        onPrintTag: () => {
          activePrintMode = 'tag'
          render()
          if (typeof window !== 'undefined' && typeof window.print === 'function') {
            try {
              window.print()
            } catch {
              // ignore in headless/jsdom
            }
          }
        },
        onPrintReceipt: () => {
          activePrintMode = 'receipt'
          render()
          if (typeof window !== 'undefined' && typeof window.print === 'function') {
            try {
              window.print()
            } catch {
              // ignore in headless/jsdom
            }
          }
        },
        onArchive: () => {
          const currentJob = findJob() || job
          localFirst.updateJobStatus(currentJob.id, 'filed')
          navigateApp(app, '/jobs')
        },
        onDelete: () => {
          const currentJob = findJob() || job
          localFirst.deleteJob(currentJob.id)
          navigateApp(app, '/jobs')
        }
      })
    )
  }

  function persistJobChatDraft({ save = false, silent = false } = {}) {
    const job = findJob()
    const inputEl = wrapper.querySelector('#chat-msg-input')
    if (!job || !inputEl) return false
    const changed = localFirst.setConversationDraft(job, inputEl.value)
    if (save && changed) localFirst.saveState(true, { silent })
    return changed
  }

  function scheduleJobDraftSave() {
    cancelScheduledJobDraftSave()
    jobDraftSaveTimer = setTimeout(() => {
      jobDraftSaveTimer = null
      const persist = () => {
        jobDraftIdleId = null
        localFirst.saveState(true, { silent: true })
      }
      if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
        jobDraftIdleId = window.requestIdleCallback(persist, { timeout: 2000 })
      } else {
        persist()
      }
    }, 1500)
  }

  function flushJobDraftSave() {
    const hadPending = Boolean(jobDraftSaveTimer || jobDraftIdleId !== null)
    cancelScheduledJobDraftSave()
    const changed = persistJobChatDraft({ save: false })
    if (changed || hadPending) {
      localFirst.saveState(true, { silent: true })
    }
  }

  function setupChatSubscription(job) {
    if (unsubChat) {
      unsubChat()
      unsubChat = null
    }
    if (job && job.sharing && job.sharing.enabled && job.sharing.docId) {
      if (
        typeof localFirst.SyncTargets?.Firestore?.startSharedJobLiveSync === 'function' &&
        !localFirst.SyncTargets.Firestore.perHabitListeners?.[job.id]
      ) {
        localFirst.SyncTargets.Firestore.startSharedJobLiveSync(job)
      }
      unsubChat = localFirst.SyncTargets.Firestore.subscribeToSharedJobMessages(
        job.sharing.docId,
        job.sharing.password,
        (msgs) => {
          remoteChatMessages = msgs || []
          remoteChatMessages.forEach((m) => {
            if (m?.msgId) pendingMsgIds.delete(m.msgId)
          })
          renderChatList(job)
        }
      )
    }
  }

  function renderChatList(job) {
    const listEl = wrapper.querySelector('#job-chat-messages')
    if (!listEl || !job) return
    const msgs = mergeChatMessages(job, remoteChatMessages)
    renderChatMessagesToContainer(listEl, msgs, {
      myPublicKey,
      clientId: localFirst.CLIENT_ID || '',
      role: localFirst.state?.role || '',
      displayName: localFirst.state?.profile?.displayName || '',
      localSentMsgIds,
      pendingMsgIds
    })
    localFirst.markConversationRead(job)
  }

  function render(options = {}) {
    const onlyIfChanged = Boolean(options?.onlyIfChanged)
    const existingMoreDetails = wrapper.querySelector('[data-testid="job-more-details"]')
    if (existingMoreDetails) {
      jobMoreOpen = Boolean(existingMoreDetails.open)
    }
    bgRenderGuard.clearPending()
    if (!localFirst.hasRole()) {
      lastRenderedHtml = null
      closeServiceContextMenu()
      syncJobContextMenu(null)
      renderRoleOnboarding(wrapper, () => {
        render()
      })
      return true
    }

    // Merge shop's private part metadata into the job's services for display
    const jobToMerge = findJob()
    if (jobToMerge && localFirst.isWorkshopStaffRole() && Array.isArray(jobToMerge.services)) {
      jobToMerge.services.forEach((srv) => {
        if (srv && srv.type !== 'labour' && srv.partId) {
          const priv = localFirst.getPrivatePart(srv.partId)
          if (priv) {
            if (priv.cost !== undefined && priv.cost !== null) srv.cost = priv.cost
            if (priv.lastOrder) srv.lastOrder = priv.lastOrder
            if (priv.orderedBy) srv.orderedBy = priv.orderedBy
            if (priv.internalNotes) srv.internalNotes = priv.internalNotes
          }
        }
      })
    }

    // Preserve active draft inputs across background sync re-renders
    const draftState = captureInputDrafts(wrapper, [
      'detail-part-search',
      'detail-other-name',
      'detail-other-item-price',
      'detail-other-labour-price',
      'new-log-note',
      'signoff-note-input',
      'shop-confirmed-dropoff-time',
      'shop-rejection-reason',
      'shop-reschedule-dropoff-time',
      'shop-cancel-reason',
      'customer-dropoff-time-input',
      'chat-rider-name-input'
    ])

    const job = findJob()
    if (job) {
      const currentChatInput = wrapper.querySelector('#chat-msg-input')
      if (currentChatInput) {
        localFirst.setConversationDraft(job, currentChatInput.value)
      }
    }
    if (!job) {
      syncJobContextMenu(null)
      const notFoundHtml = `
        <div class="card edit-card">
          <div class="card-title">
            <h2>Job Not Found Locally (${jobId})</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint">
              This job isn't saved here yet. Enter the key from your bike shop to open it.
            </p>
            <label class="form-field">
              <span>Share key for job <code>${jobId}</code></span>
              <input type="text" id="unlock-job-pwd" placeholder="Enter 16-character share key" />
            </label>
            ${statusBanner ? `<div class="status-banner status-banner-error" data-testid="job-unlock-error" role="alert">${escapeHtml(statusBanner)}</div>` : ''}
          </div>
          <div class="card-actions">
            <a href="/jobs" class="btn btn-secondary" data-history-back>Back to Jobs</a>
            <button type="button" id="btn-download-job" class="btn btn-primary">Verify &amp; Download Job</button>
          </div>
        </div>
      `
      if (onlyIfChanged && notFoundHtml === lastRenderedHtml) return false
      closeServiceContextMenu()
      lastRenderedHtml = notFoundHtml
      wrapper.innerHTML = notFoundHtml
      const dlBtn = wrapper.querySelector('#btn-download-job')
      if (dlBtn) {
        dlBtn.addEventListener('click', () => {
          const pwd = wrapper.querySelector('#unlock-job-pwd')?.value.trim() || ''
          if (!pwd) {
            statusBanner = 'Please enter the Share Key / Password from your bike shop first.'
            render()
            return
          }
          localFirst.SyncTargets.Firestore.downloadSharedJobBackup(jobId, pwd, {
            readOnly: localFirst.state.role === 'customer'
          })
            .then((decryptedJob) => {
              if (!decryptedJob) throw new Error('Shared job not found.')
              decryptedJob.jobContext =
                localFirst.state.role === 'customer' ? 'personal' : 'workshop'
              return localFirst.saveJob(decryptedJob).then(() => {
                localFirst.SyncTargets.Firestore.startSharedJobLiveSync(decryptedJob)
                render()
              })
            })
            .catch((err) => {
              statusBanner = formatUserError(err, { kind: 'shared_job' })
              render()
            })
        })
      }
      return
    }

    const role = localFirst.state.role
    const isCustomer = role === 'customer'
    const st = getStatus(job)
    const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
    const isShared = Boolean(job.sharing && job.sharing.enabled)
    const links = localFirst.getShareLinks(job)
    const linkedBike = job.bike ? localFirst.getBike(job.bike) : null
    const sharedParticipantsHtml = renderSharedJobParticipantsHtml(
      buildSharedJobParticipants(job, { linkedBike })
    )
    const bikeColor = linkedBike?.color || job.colorTheme || job.theBike?.color || '#33B679'
    const bikeFullHistory = linkedBike ? localFirst.getBikeFullHistory(linkedBike.id) : []
    const logDates = Object.keys(job.logs || {}).sort().reverse()
    const isSelfBookedOwnShop =
      Boolean(job.booking?.selfBooked) ||
      ((!job.booking || job.booking.status !== 'pending') &&
        normalizeRole(job.createdByRole) === 'shop')
    const showBookingWorkflow =
      !isSelfBookedOwnShop &&
      !job.booking?.walkInCheckIn &&
      (job.createdByRole === 'customer' || Boolean(job.booking))
    const isPreSharedShopBooking = Boolean(
      job.booking &&
        !job.booking.selfBooked &&
        (job.booking.deliveryStatus === 'sent' ||
          job.booking.deliveryStatus === 'queued_offline' ||
          job.booking.status === 'accepted' ||
          job.booking.status === 'rejected' ||
          job.booking.status === 'cancelled' ||
          Boolean(job.booking.bookingRequestId))
    )
    const isSignedOff = localFirst.isJobSignedOff(job)
    const isCustomerLocked = localFirst.isJobLockedForCustomer(job, role)
    const isWorkLocked = localFirst.isJobWorkLocked(job, role)
    const canEditPartsLabour = !isWorkLocked
    const isBookingAccepted = job.booking?.status === 'accepted'
    const isBookingCancelled = job.booking?.status === 'cancelled'
    const canDecideBooking =
      !isReadOnly &&
      localFirst.canManageCustomers() &&
      !isBookingAccepted &&
      !isBookingCancelled &&
      !isSignedOff
    const canManageConfirmedBooking =
      !isReadOnly &&
      localFirst.canManageCustomers() &&
      isBookingAccepted &&
      !isSelfBookedOwnShop &&
      !isSignedOff
    const isJobCompleted = st === 'Ready' || st === 'Collected' || st === 'filed'
    const isCollected = st === 'Collected' || st === 'filed'
    const isInvoicePaid = Boolean(job.invoice?.paid || job.invoice?.status === 'paid')
    const isWalkInCheckIn = Boolean(job.booking?.walkInCheckIn)
    const walkInNeedsDetails = Boolean(isWalkInCheckIn && job.booking?.needsShopDetails)
    const canEditJobDetails = !isCustomer && !isReadOnly && !isWorkLocked
    const canAddWorkshopLog = !isWorkLocked
    const canSignOff = !isCustomer && !isReadOnly && !isSignedOff
    const featureOptions = localFirst.getFeatureOptions()
    const bikeConsumablesRecall =
      !isCustomer && featureOptions.mechBenchChecklist && job.bike
        ? localFirst.getBikeConsumablesRecall(job.bike, job.id)
        : []
    const customerVisitRecall =
      !isCustomer && featureOptions.recCustomerRecall
        ? localFirst.getCustomerVisitHistory(job)
        : { totalVisits: 0, lastVisit: null }
    const isDetailEditOpen = canEditJobDetails
      ? showDetailEditForm !== null
        ? showDetailEditForm
        : walkInNeedsDetails
      : false
    const directDropOffTime =
      job.booking?.shopConfirmedTime || job.booking?.customerDropOffTime || ''
    const chatSoundOn = localFirst.NotificationService?.isSoundEnabled?.() !== false
    const needsRiderChatName = Boolean(
      isCustomer && isBlankOrGenericDisplayName(localFirst.state?.profile?.displayName)
    )
    const notificationPermission = localFirst.getBrowserNotificationPermission?.() || 'unsupported'
    syncJobContextMenu(job, isDetailEditOpen)

    let nextHtml = renderJobDetailHtml({
      job, role, isCustomer, st,
      isReadOnly, isShared, links, linkedBike,
      sharedParticipantsHtml, bikeColor, bikeFullHistory, logDates,
      showBookingWorkflow, isPreSharedShopBooking, isSignedOff, isCustomerLocked,
      canEditPartsLabour, isBookingAccepted, canDecideBooking, canManageConfirmedBooking,
      isJobCompleted, isCollected, isInvoicePaid, isWalkInCheckIn,
      walkInNeedsDetails, canAddWorkshopLog, canSignOff, featureOptions,
      bikeConsumablesRecall, customerVisitRecall, isDetailEditOpen, directDropOffTime,
      chatSoundOn, activePrintMode, app, benchChecks,
      statusBanner, statusDropdownOpen, voiceRecorder, jobMoreOpen,
      needsRiderChatName, notificationPermission
    })

    const readyJob =
      showReadyMessageModal && !isCustomer
        ? (localFirst.state.jobs || []).find((j) => j.id === pendingReadyJobId) || job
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
    closeServiceContextMenu()
    lastRenderedHtml = nextHtml
    lastRenderedStatus = st
    lastRenderedSignedOff = isSignedOff
    lastRenderedWorkLocked = isWorkLocked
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
              ctx.statusBanner = `Moved "${readyJob.name}" to Ready.`
              ctx.render()
            })
            .catch((err) => {
              ctx.statusBanner = formatUserError(err, { kind: 'shared_job' })
              ctx.render()
            })
        })
      }
    }

    // Restore any in-progress draft input values before binding events so filtered lists reflect them
    const restoredChatInput = wrapper.querySelector('#chat-msg-input')
    if (restoredChatInput) {
      restoredChatInput.value = localFirst.getConversationDraft(job)
    }
    restoreInputDrafts(wrapper, draftState, { restoreFocus: false })

    renderChatList(job)
    bindDetailEvents(job)

    // Asynchronously verify ECDSA P-256 sign-off badges on the job & bike history list
    const badgeVerifyTasks = []
    if (isSignedOff && job.signOff) {
      badgeVerifyTasks.push({
        badgeKey: 'job_main_signoff',
        signOff: job.signOff,
        verifyOpts: {
          shopPublicKey: job.shopPublicKey || job.ownerPublicKey || '',
          allowedPublicKeys: job.sharing?.allowedPublicKeys || []
        }
      })
    }
    bikeFullHistory.forEach((entry) => {
      if (entry && entry.signedOff && entry.signOff && entry.id) {
        badgeVerifyTasks.push({ badgeKey: entry.id, signOff: entry.signOff })
      }
    })
    verifySignOffBadges(wrapper, badgeVerifyTasks)

    restoreInputDrafts(wrapper, { drafts: {}, activeElId: draftState.activeElId })
    return true
  }

  function runSyncWithInPlacePatch(mutationFn, patchFn = null) {
    inPlacePatchDepth++
    let result
    try {
      result = mutationFn()
    } finally {
      inPlacePatchDepth = Math.max(0, inPlacePatchDepth - 1)
    }
    if (typeof patchFn === 'function') patchFn(result)
    return result
  }

  async function runWithInPlacePatch(mutationFn, patchFn = null) {
    inPlacePatchDepth++
    let result
    try {
      result = await mutationFn()
    } finally {
      inPlacePatchDepth = Math.max(0, inPlacePatchDepth - 1)
    }
    if (typeof patchFn === 'function') patchFn(result)
    return result
  }

  function patchPartsSection() {
    if (isDestroyed) return false
    const currentJob = findJob()
    if (!currentJob) {
      render()
      return false
    }
    const nextStatus = getStatus(currentJob)
    const nextSignedOff = localFirst.isJobSignedOff(currentJob)
    const nextWorkLocked = localFirst.isJobWorkLocked(currentJob, localFirst.state.role)
    const servicesEl = wrapper.querySelector('[data-job-section="services-list"]')
    if (
      !servicesEl ||
      nextStatus !== lastRenderedStatus ||
      nextSignedOff !== lastRenderedSignedOff ||
      nextWorkLocked !== lastRenderedWorkLocked
    ) {
      render()
      return false
    }
    closeServiceContextMenu()
    const isCustomer = localFirst.state.role === 'customer'
    const canEditPartsLabour = !nextWorkLocked
    const awaitingEl = wrapper.querySelector('[data-job-section="awaiting-parts"]')
    if (awaitingEl) {
      awaitingEl.innerHTML = renderAwaitingPartsHtml(currentJob, {
        variant: 'detail',
        canEdit: canEditPartsLabour
      })
      bindAwaitingPartsEvents(awaitingEl, {
        runMutation: (fn) => runWithInPlacePatch(fn, null),
        onChanged: () => patchPartsSection()
      })
    }
    servicesEl.innerHTML = renderJobServicesListHtml({
      job: currentJob,
      isCustomer,
      canEditPartsLabour,
      app
    })
    bindServiceRowContextMenus(servicesEl, currentJob, ctx)
    const totalEl = wrapper.querySelector('[data-testid="job-overall-total"]')
    if (totalEl) totalEl.textContent = calcPrice(currentJob.services, app)
    const logsEl = wrapper.querySelector('[data-job-section="activity-logs"]')
    if (logsEl) {
      const logDates = Object.keys(currentJob.logs || {}).sort().reverse()
      logsEl.innerHTML = renderJobLogsListHtml({ job: currentJob, logDates })
    }
    lastRenderedHtml = null
    return true
  }

  function patchLogsSection() {
    if (isDestroyed) return false
    const currentJob = findJob()
    const logsEl = wrapper.querySelector('[data-job-section="activity-logs"]')
    if (!currentJob || !logsEl || getStatus(currentJob) !== lastRenderedStatus) {
      render()
      return false
    }
    const logDates = Object.keys(currentJob.logs || {}).sort().reverse()
    logsEl.innerHTML = renderJobLogsListHtml({ job: currentJob, logDates })
    lastRenderedHtml = null
    return true
  }

  const ctx = {
    app,
    benchChecks,
    localSentMsgIds,
    pendingMsgIds,
    serviceContextMenu,
    voiceRecorder,
    findJob,
    persistJobChatDraft,
    scheduleJobDraftSave,
    cancelScheduledJobDraftSave,
    hasPendingJobDraftSave: () => Boolean(jobDraftSaveTimer || jobDraftIdleId !== null),
    renderChatList,
    setupChatSubscription,
    syncJobContextMenu,
    runSyncWithInPlacePatch,
    runWithInPlacePatch,
    patchPartsSection,
    patchLogsSection,
    render
  }
  Object.defineProperties(ctx, {
    activePrintMode: { get: () => activePrintMode, set: (value) => { activePrintMode = value } },
    detailOtherDraft: { get: () => detailOtherDraft, set: (value) => { detailOtherDraft = value } },
    detailOtherFormOpen: { get: () => detailOtherFormOpen, set: (value) => { detailOtherFormOpen = value } },
    detailPartCatPath: { get: () => detailPartCatPath, set: (value) => { detailPartCatPath = value } },
    jobDraftSaveTimer: { get: () => jobDraftSaveTimer, set: (value) => { jobDraftSaveTimer = value } },
    detailPartSearchCleanup: { get: () => detailPartSearchCleanup, set: (value) => { detailPartSearchCleanup = value } },
    myPublicKey: { get: () => myPublicKey, set: (value) => { myPublicKey = value } },
    showDetailEditForm: { get: () => showDetailEditForm, set: (value) => { showDetailEditForm = value } },
    statusBanner: { get: () => statusBanner, set: (value) => { statusBanner = value } },
    statusDropdownOpen: { get: () => statusDropdownOpen, set: (value) => { statusDropdownOpen = value } },
    jobMoreOpen: { get: () => jobMoreOpen, set: (value) => { jobMoreOpen = value } },
    showReadyMessageModal: { get: () => showReadyMessageModal, set: (value) => { showReadyMessageModal = value } },
    pendingReadyJobId: { get: () => pendingReadyJobId, set: (value) => { pendingReadyJobId = value } },
    syncJobVoiceControls: { get: () => syncJobVoiceControls, set: (value) => { syncJobVoiceControls = value } },
  })

  function bindDetailEvents(job) {
    bindJobDetailEvents(wrapper, job, ctx)
  }

  const renderPreservingDrafts = () => {
    const draftState = captureInputDrafts(
      wrapper,
      [
        'shop-confirmed-dropoff-time',
        'shop-rejection-reason',
        'shop-reschedule-dropoff-time',
        'shop-cancel-reason',
        'customer-dropoff-time-input',
        'detail-edit-bike-make',
        'detail-edit-bike-model',
        'detail-edit-bike-color',
        'detail-edit-bike-frame',
        'detail-edit-due',
        'detail-edit-max-price',
        'detail-edit-customer-name',
        'detail-edit-customer-phone',
        'detail-edit-customer-email',
        'detail-edit-notes',
        'signoff-note-input',
        'signoff-recommended-check',
        'job-loaner-tag-input'
      ],
      { onlyDirty: true }
    )
    const repainted = render({ onlyIfChanged: true })
    if (repainted === false) {
      const curr = findJob()
      if (curr) {
        renderChatList(curr)
        syncJobContextMenu(curr, Boolean(wrapper.querySelector('[data-testid="detail-edit-job-form"]')))
      }
      return
    }
    restoreInputDrafts(wrapper, draftState, { onlyIfChanged: true })
  }

  const bgRenderGuard = createBackgroundRenderGuard(wrapper, renderPreservingDrafts)

  const initialJob = findJob()
  if (initialJob) {
    setupChatSubscription(initialJob)
  }
  render()

  // Trigger re-render after async IndexedDB load completes
  const onIdbHydrated = () => bgRenderGuard.schedule()
  localFirst.addEventListener('idb_hydrated', onIdbHydrated)

  const unsubState = localFirst.subscribe((detail) => {
    if (detail?.type === 'chat_read') return
    if (detail?.type === 'save' && inPlacePatchDepth > 0) return
    if (detail && detail.type === 'job_message_notification' && detail.notification) {
      const n = detail.notification
      const currJob = findJob()
      if (
        currJob &&
        (n.jobId === currJob.id ||
          (currJob.sharing && n.docId && currJob.sharing.docId === n.docId))
      ) {
        statusBanner = t('auto.banner.new_message_from', {
          senderName: n.senderName,
          text: n.text
        })
      }
    }
    if (detail && detail.type === 'booking_decision_notification' && detail.booking) {
      const currJob = findJob()
      if (currJob && (!detail.jobId || detail.jobId === currJob.id)) {
        const b = detail.booking
        const rawTime = b.shopConfirmedTime || b.customerDropOffTime || 'Confirmed'
        statusBanner =
          b.status === 'accepted'
            ? t('auto.banner.booking_accepted', {
                shopName: b.shopName || 'Bike Shop',
                time: rawTime === 'Confirmed' ? t('auto.reason.confirmed') : rawTime
              })
            : t('auto.banner.booking_rejected', {
                shopName: b.shopName || 'Bike Shop',
                reason: translateDefaultReason(
                  b.rejectionReason || 'No reason provided',
                  'auto.reason.no_reason_provided'
                )
              })
      }
    }
    const ran = bgRenderGuard.schedule()
    if (
      !ran &&
      detail &&
      (detail.type === 'apply' ||
        detail.type === 'multi_device_sync' ||
        detail.type === 'save' ||
        detail.type === 'reset')
    ) {
      const curr = findJob()
      if (curr) renderChatList(curr)
    }
  })

  const closeStatusDropdownIfOpen = () => {
    if (!statusDropdownOpen) return
    statusDropdownOpen = false
    const menu = wrapper.querySelector('[data-testid="status-dropdown-menu"]')
    const trigger = wrapper.querySelector('#btn-status-dropdown')
    const caret = trigger?.querySelector('.status-dropdown-caret')
    if (menu) menu.classList.remove('open')
    if (trigger) trigger.setAttribute('aria-expanded', 'false')
    if (caret) caret.innerHTML = '&#9662;'
  }

  const onDocStatusDropdownPointer = (e) => {
    if (!statusDropdownOpen) return
    const dropdown = wrapper.querySelector('[data-testid="job-status-dropdown"]')
    if (dropdown && dropdown.contains(e.target)) return
    closeStatusDropdownIfOpen()
  }

  const onDocStatusDropdownKeyDown = (e) => {
    if (e.key === 'Escape') closeStatusDropdownIfOpen()
  }

  const onPageHide = () => {
    flushJobDraftSave()
  }

  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', onDocStatusDropdownPointer, true)
    document.addEventListener('keydown', onDocStatusDropdownKeyDown, true)
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', onPageHide)
  }

  return () => {
    isDestroyed = true
    unsubState()
    if (unsubChat) unsubChat()
    bgRenderGuard.destroy()
    if (typeof detailPartSearchCleanup === 'function') {
      detailPartSearchCleanup()
      detailPartSearchCleanup = null
    }
    flushJobDraftSave()
    voiceRecorder.destroy()
    closeServiceContextMenu()
    if (typeof document !== 'undefined') {
      document.removeEventListener('pointerdown', onDocStatusDropdownPointer, true)
      document.removeEventListener('keydown', onDocStatusDropdownKeyDown, true)
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('pagehide', onPageHide)
    }
    localFirst.removeEventListener('idb_hydrated', onIdbHydrated)
    syncJobContextMenu(null)
  }
}
