import {
  emptyOtherDraft,
  bindOtherPartForm,
  copyPartIntoDraft,
  resolveOtherPartDraft
} from '../otherPart.js'
import localFirst, { normalizeRole, getStatus } from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import {
  filterPartsList,
  renderGroupedPartResultsHtml,
  bindPartPickerNavigation
} from '../partPicker.js'
import { formatUserError } from '../core/errorMessages.js'
import {
  escapeHtml,
  preserveEmulatorQuery,
  renderPartPickerRowHtml,
  renderOtherPartPickerOptionHtml,
  renderOtherPartFormHtml,
  triggerFileDownload,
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
  bindChatMarkdownPreview,
} from './chat/chatHelpers.js'
import {
  createVoiceNoteRecorder,
  bindVoiceRecorderDom
} from './chat/voiceRecorder.js'
import {
  MECH_REPAIR_BUNDLES,
  BENCH_CHECK_ITEMS,
} from './jobs/RoleExtrasPanel.js'
import { bindAwaitingPartsEvents } from './jobs/AwaitingPartsPanel.js'

export { buildPrintableTicketHtml }
import { buildSharedJobParticipants, renderSharedJobParticipantsHtml } from './job/sharedParticipants.js'
import { renderJobDetailHtml } from './job/jobDetailHtml.js'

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
  const benchChecks = {}
  let detailPartCatPath = ''
  let detailOtherFormOpen = false
  let detailOtherDraft = emptyOtherDraft()
  let statusDropdownOpen = false
  let jobDraftSaveTimer = null
  let isDestroyed = false
  const serviceContextMenu = createLongPressContextMenu(wrapper)
  const closeServiceContextMenu = () => serviceContextMenu.close()
  let syncJobVoiceControls = null
  const voiceRecorder = createVoiceNoteRecorder({
    onRecorded: (voiceNote) => {
      const currentJob = findJob()
      if (!currentJob || currentJob.conversationEnded) return
      const captionEl = wrapper.querySelector('#chat-msg-input')
      const caption = captionEl?.value.trim() || ''
      if (captionEl) {
        captionEl.value = ''
        captionEl.dispatchEvent(new Event('input'))
      }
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
        onDelete: () => {
          const currentJob = findJob() || job
          localFirst.deleteJob(currentJob.id)
          navigateApp(app, '/jobs')
        }
      })
    )
  }

  function persistJobChatDraft({ save = false } = {}) {
    const job = findJob()
    const inputEl = wrapper.querySelector('#chat-msg-input')
    if (!job || !inputEl) return
    localFirst.setConversationDraft(job, inputEl.value)
    if (save) localFirst.saveState(true)
  }

  function scheduleJobDraftSave() {
    if (jobDraftSaveTimer) clearTimeout(jobDraftSaveTimer)
    jobDraftSaveTimer = setTimeout(() => {
      jobDraftSaveTimer = null
      localFirst.saveState(true)
    }, 300)
  }

  function flushJobDraftSave() {
    if (jobDraftSaveTimer) {
      clearTimeout(jobDraftSaveTimer)
      jobDraftSaveTimer = null
    }
    persistJobChatDraft({ save: true })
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
      localSentMsgIds
    })
  }

  function render() {
    closeServiceContextMenu()
    bgRenderGuard.clearPending()
    if (!localFirst.hasRole()) {
      syncJobContextMenu(null)
      renderRoleOnboarding(wrapper, () => {
        render()
      })
      return
    }

    // Preserve active draft inputs across background sync re-renders
    const draftState = captureInputDrafts(wrapper, [
      'detail-part-search',
      'detail-other-name',
      'detail-other-item-price',
      'detail-other-labour-price',
      'detail-other-cost',
      'new-log-note',
      'signoff-note-input'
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
      wrapper.innerHTML = `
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
    syncJobContextMenu(job, isDetailEditOpen)

    wrapper.innerHTML = renderJobDetailHtml({
      job, role, isCustomer, st,
      isReadOnly, isShared, links, linkedBike,
      sharedParticipantsHtml, bikeColor, bikeFullHistory, logDates,
      showBookingWorkflow, isPreSharedShopBooking, isSignedOff, isCustomerLocked,
      canEditPartsLabour, isBookingAccepted, canDecideBooking, canManageConfirmedBooking,
      isJobCompleted, isCollected, isInvoicePaid, isWalkInCheckIn,
      walkInNeedsDetails, canAddWorkshopLog, canSignOff, featureOptions,
      bikeConsumablesRecall, customerVisitRecall, isDetailEditOpen, directDropOffTime,
      chatSoundOn, activePrintMode, app, benchChecks,
      statusBanner, statusDropdownOpen, voiceRecorder
    })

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
  }

  function bindDetailEvents(job) {
    wrapper.querySelector('#btn-cancel-detail-job-fields')?.addEventListener('click', () => {
      showDetailEditForm = false
      render()
    })

    wrapper.querySelector('#btn-save-detail-job-fields')?.addEventListener('click', async () => {
      const existingLinkedBike = job.bike ? localFirst.getBike(job.bike) : null
      const defaultColor =
        existingLinkedBike?.color || job.colorTheme || job.theBike?.color || '#33B679'
      const make = wrapper.querySelector('#detail-edit-bike-make')?.value.trim() || ''
      const model = wrapper.querySelector('#detail-edit-bike-model')?.value.trim() || ''
      const color =
        wrapper.querySelector('#detail-edit-bike-color')?.value || defaultColor || '#33B679'
      const frameNumber = wrapper.querySelector('#detail-edit-bike-frame')?.value.trim() || ''
      const due = wrapper.querySelector('#detail-edit-due')?.value || ''
      const maxPriceRaw = wrapper.querySelector('#detail-edit-max-price')?.value.trim() || ''
      const maxPriceNum = maxPriceRaw ? Number(maxPriceRaw) : Number(job.maxPrice || 0)
      const custName =
        wrapper.querySelector('#detail-edit-customer-name')?.value.trim() ||
        job.customer?.name ||
        ''
      const custPhone = wrapper.querySelector('#detail-edit-customer-phone')?.value.trim() || ''
      const custEmail = wrapper.querySelector('#detail-edit-customer-email')?.value.trim() || ''
      const notes = wrapper.querySelector('#detail-edit-notes')?.value.trim() || ''

      let updatedBike = existingLinkedBike
      if (job.bike && updatedBike) {
        updatedBike = await localFirst.saveBike({
          ...updatedBike,
          id: updatedBike.id,
          make: make || updatedBike.make,
          model: model || updatedBike.model,
          color,
          frameNumber: frameNumber || updatedBike.frameNumber || '',
          phone: custPhone || updatedBike.phone || '',
          customer: {
            ...(updatedBike.customer || {}),
            name: custName || updatedBike.customer?.name || '',
            phone: custPhone || updatedBike.customer?.phone || '',
            email: custEmail || updatedBike.customer?.email || ''
          },
          notes: notes || updatedBike.notes || ''
        })
      } else if (make || model) {
        updatedBike = await localFirst.saveBike({
          make,
          model,
          color,
          frameNumber,
          phone: custPhone,
          customer: { name: custName, phone: custPhone, email: custEmail },
          notes
        })
      }

      const nextName =
        `${make} ${model}`.trim() ||
        (updatedBike && updatedBike.make !== 'Walk-in'
          ? `${updatedBike.make || ''} ${updatedBike.model || ''}`.trim()
          : '') ||
        job.name

      const now = Date.now()
      const updatedJob = {
        ...job,
        name: nextName,
        description: notes,
        due,
        ...(Number.isFinite(maxPriceNum) && maxPriceNum > 0 ? { maxPrice: maxPriceNum } : {}),
        colorTheme: color,
        bike: updatedBike ? updatedBike.id : job.bike,
        theBike: {
          ...(job.theBike || {}),
          ...(updatedBike ? { id: updatedBike.id } : {}),
          make: make || updatedBike?.make || job.theBike?.make || '',
          model: model || updatedBike?.model || job.theBike?.model || '',
          color
        },
        ...(updatedBike ? { bikeRecord: updatedBike } : {}),
        customer: {
          ...(job.customer || {}),
          name: custName,
          phone: custPhone,
          email: custEmail
        },
        phone: custPhone,
        email: custEmail,
        ...(job.booking
          ? {
              booking: {
                ...job.booking,
                needsShopDetails: false,
                filledOutAt: now,
                decidedAt: Math.max(Number(job.booking.decidedAt || 0) || 0, now)
              }
            }
          : {}),
        updatedAt: now
      }

      const shouldSendWalkInToTodo = Boolean(
        job.booking?.walkInCheckIn && job.booking?.needsShopDetails && getStatus(job) === 'Booked'
      )

      await localFirst.saveJob(updatedJob)
      if (shouldSendWalkInToTodo) {
        await localFirst.updateJobStatus(updatedJob.id, 'ToDo')
      }
      showDetailEditForm = false
      statusBanner = shouldSendWalkInToTodo
        ? `Saved "${nextName}" and added to the To-Do queue!`
        : `Saved details for "${nextName}".`
      render()
    })

    wrapper.querySelector('#btn-trigger-window-print')?.addEventListener('click', () => {
      if (typeof window !== 'undefined' && typeof window.print === 'function') {
        try {
          window.print()
        } catch {
          // ignore
        }
      }
    })

    wrapper.querySelector('#btn-close-print-sheet')?.addEventListener('click', () => {
      activePrintMode = null
      render()
    })

    wrapper.querySelector('#btn-status-dropdown')?.addEventListener('click', (e) => {
      e.stopPropagation()
      statusDropdownOpen = !statusDropdownOpen
      const dropdown = wrapper.querySelector('[data-testid="job-status-dropdown"]')
      const menu = dropdown?.querySelector('[data-testid="status-dropdown-menu"]')
      const trigger = dropdown?.querySelector('#btn-status-dropdown')
      const caret = trigger?.querySelector('.status-dropdown-caret')
      if (menu && trigger) {
        menu.classList.toggle('open', statusDropdownOpen)
        trigger.setAttribute('aria-expanded', statusDropdownOpen ? 'true' : 'false')
        if (caret) caret.innerHTML = statusDropdownOpen ? '&#9652;' : '&#9662;'
      }
    })

    wrapper.querySelectorAll('[data-status-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSt = btn.getAttribute('data-status-step')
        const currentJob = findJob() || job
        if (!localFirst.canUpdateJobStatusTo(currentJob, nextSt)) return
        statusDropdownOpen = false
        if (
          nextSt === 'Collected' &&
          currentJob.loanerTag &&
          (localFirst.isFeatureEnabled('recCollectionAlerts') ||
            localFirst.isFeatureEnabled('recCustomerRecall'))
        ) {
          statusBanner = `Handover Alert: Remember to collect courtesy loaner item (${currentJob.loanerTag})!`
        }
        localFirst.updateJobStatus(currentJob.id, nextSt)
        render()
      })
    })

    const signOffBtn = wrapper.querySelector('#btn-signoff-job')
    if (signOffBtn) {
      signOffBtn.addEventListener('click', async () => {
        if (signOffBtn.disabled) return
        signOffBtn.disabled = true
        const note = wrapper.querySelector('#signoff-note-input')?.value.trim() || ''
        const recRaw = wrapper.querySelector('#signoff-recommended-check')?.value || ''
        let recommendedCheck = null
        if (recRaw && recRaw.includes('|')) {
          const [recTitle, recDays] = recRaw.split('|')
          recommendedCheck = { title: recTitle, intervalDays: parseInt(recDays, 10) || 90 }
        }
        try {
          const signOff = await localFirst.signOffJob(job.id, { note, recommendedCheck })
          if (signOff) {
            statusBanner = `Signed off by ${signOff.signedByName} (${signOff.shopName}) and saved permanently to this bike's history!`
          }
        } catch (err) {
          statusBanner = formatUserError(err, { kind: 'shared_job' })
        }
        render()
      })
    }

    wrapper.querySelector('#btn-save-loaner-tag')?.addEventListener('click', () => {
      const val = wrapper.querySelector('#job-loaner-tag-input')?.value.trim() || ''
      const currentJob = findJob() || job
      currentJob.loanerTag = val
      localFirst.saveJob(currentJob, { allowPostSignOffMetadataUpdate: true }).then(() => {
        statusBanner = val ? `Saved courtesy loaner tag: ${val}` : 'Cleared courtesy loaner tag.'
        render()
      })
    })

    wrapper.querySelectorAll('[data-mech-bundle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bId = btn.getAttribute('data-mech-bundle')
        const bundle = MECH_REPAIR_BUNDLES.find((b) => b.id === bId)
        if (!bundle) return
        await localFirst.addJobPart(job.id, {
          title: bundle.title,
          itemPrice: bundle.itemPrice,
          labourPrice: bundle.labourPrice,
          num: 1
        })
        if (bundle.log) {
          const today = localFirst.getTodayKey()
          const curr = (job.logs && job.logs[today]) || { count: 0, note: '' }
          const combined = curr.note ? `${curr.note} | ${bundle.log}` : bundle.log
          await localFirst.saveLog(job.id, today, (curr.count || 0) + 1, combined, false, getStatus(job))
        }
        statusBanner = `Added bundle: ${bundle.label}`
        render()
      })
    })

    wrapper.querySelectorAll('[data-bench-check]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.getAttribute('data-bench-check')
        if (!k) return
        const order = ['Pass', 'Watch', 'Fix']
        const cur = benchChecks[k] || 'Pass'
        benchChecks[k] = order[(order.indexOf(cur) + 1) % order.length]
        render()
      })
    })

    wrapper.querySelector('#btn-copy-bench-checks')?.addEventListener('click', () => {
      const summaryText = BENCH_CHECK_ITEMS.map(
        (item) => `${item.label}: ${benchChecks[item.key] || 'Pass'}`
      ).join(', ')
      const signOffEl = wrapper.querySelector('#signoff-note-input')
      if (signOffEl) signOffEl.value = summaryText
    })

    wrapper.querySelectorAll('[data-chat-template]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const txt = btn.getAttribute('data-chat-template') || ''
        const inp = wrapper.querySelector('#chat-msg-input')
        if (inp) {
          inp.value = txt
          inp.dispatchEvent(new Event('input'))
          inp.focus()
        }
      })
    })

    wrapper.querySelector('#btn-dictate-log')?.addEventListener('click', () => {
      const SR =
        typeof window !== 'undefined' &&
        (window.SpeechRecognition || window.webkitSpeechRecognition)
      if (!SR) {
        statusBanner = 'Voice dictation is not supported in this browser.'
        render()
        return
      }
      const recognition = new SR()
      recognition.lang = 'en-GB'
      recognition.onresult = (evt) => {
        const spoken = evt?.results?.[0]?.[0]?.transcript || ''
        const noteEl = wrapper.querySelector('#new-log-note')
        if (noteEl && spoken) {
          noteEl.value = noteEl.value ? `${noteEl.value} ${spoken}` : spoken
        }
      }
      recognition.onerror = () => {
        statusBanner = 'Could not capture voice dictation.'
        render()
      }
      recognition.start()
    })

    const renderDetailOtherForm = () => {
      const formWrap = wrapper.querySelector('#detail-other-part-form')
      if (!formWrap) return
      if (!detailOtherFormOpen) {
        formWrap.innerHTML = ''
        return
      }
      formWrap.innerHTML = renderOtherPartFormHtml(
        'detail',
        localFirst.isWorkshopStaffRole(),
        detailOtherDraft
      )
      const form = formWrap.querySelector('form')
      bindOtherPartForm(form, 'detail', detailOtherDraft, renderDetailOtherForm)
      form?.addEventListener('submit', async (event) => {
        event.preventDefault()
        if (!form.checkValidity()) {
          form.reportValidity()
          return
        }
        const { part, awaitParts } = await resolveOtherPartDraft(detailOtherDraft)
        await localFirst.addJobPart(job.id, part)
        if (awaitParts) {
          await localFirst.updateJobStatus(job.id, 'AwaitingParts', `Ordering: ${part.title}`)
        }
        detailOtherFormOpen = false
        detailOtherDraft = emptyOtherDraft()
        render()
      })
      form?.querySelector('[data-action="detail-cancel-other-part"]')?.addEventListener(
        'click',
        () => {
          detailOtherFormOpen = false
          detailOtherDraft = emptyOtherDraft()
          renderDetailOtherForm()
        }
      )
    }

    const renderDetailPartResults = (query = '') => {
      const resultsEl = wrapper.querySelector('#detail-part-results')
      if (!resultsEl) return
      const isCustomerRole = localFirst.state.role === 'customer'
      const allParts = localFirst.getSelectablePartsForRole(job.shopId)
      let partsHtml = ''
      if (allParts.length === 0) {
        partsHtml = !isCustomerRole
          ? `<div class="panel-hint" style="margin:0;">No parts in your parts list yet. <a href="${escapeHtml(preserveEmulatorQuery('/parts'))}" data-testid="link-empty-manage-parts">Add parts on the Parts page &rarr;</a></div>`
          : `<div class="panel-hint" style="margin:0;">No shop parts in catalogue yet. Choose Other to add a custom item.</div>`
      } else {
        const matches = filterPartsList(allParts, query)
        if (matches.length === 0) {
          partsHtml = `<div class="panel-hint" style="margin:0;">No parts match "${escapeHtml(query)}".</div>`
        } else {
          partsHtml = renderGroupedPartResultsHtml(
            matches,
            (p) =>
              renderPartPickerRowHtml(p, {
                app,
                buttonAttrs: `data-detail-quick-add-part="${escapeHtml(p.id)}"`
              }),
            { catPath: detailPartCatPath }
          )
        }
      }
      resultsEl.innerHTML = `${partsHtml}<div class="part-picker-item-grid part-picker-other-grid">${renderOtherPartPickerOptionHtml()}</div>`
      bindPartPickerNavigation(resultsEl, (nextPath) => {
        detailPartCatPath = nextPath
        renderDetailPartResults(detailPartSearchInput?.value || '')
      })
      if (!resultsEl._detailOtherHandler) {
        resultsEl._detailOtherHandler = (event) => {
          const option = event.target?.closest?.('[data-action="open-other-part"]')
          if (!option || !resultsEl.contains(option)) return
          detailOtherFormOpen = !detailOtherFormOpen
          renderDetailOtherForm()
          if (detailOtherFormOpen) {
            wrapper.querySelector('#detail-other-name')?.focus()
          }
        }
        resultsEl.addEventListener('click', resultsEl._detailOtherHandler)
      }

      resultsEl.querySelectorAll('[data-detail-quick-add-part]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const partId = btn.getAttribute('data-detail-quick-add-part') || ''
          if (!partId) return
          if (detailOtherFormOpen && detailOtherDraft.copyMode) {
            const copyFrom = localFirst.getPart(partId)
            if (copyFrom) {
              copyPartIntoDraft(detailOtherDraft, copyFrom)
              renderDetailOtherForm()
            }
            return
          }
          localFirst.addJobPart(job.id, { partId, num: 1 }).then(() => {
            render()
          })
        })
      })
    }

    const detailPartSearchInput = wrapper.querySelector('#detail-part-search')
    if (detailPartSearchInput) {
      renderDetailPartResults(detailPartSearchInput.value || '')
      renderDetailOtherForm()
      detailPartSearchInput.addEventListener('input', (e) => {
        renderDetailPartResults(e.target.value)
      })
    }

    const saveCustDropOffBtn = wrapper.querySelector('#btn-save-customer-dropoff-time')
    if (saveCustDropOffBtn) {
      saveCustDropOffBtn.addEventListener('click', () => {
        const val = wrapper.querySelector('#customer-dropoff-time-input')?.value.trim() || ''
        localFirst.updateJobDropOffTime(job.id, val).then(() => {
          statusBanner = val
            ? `Saved preferred drop-off time: ${val}`
            : 'Cleared preferred drop-off time.'
          render()
        })
      })
    }

    const acceptJobBtn = wrapper.querySelector('#btn-accept-job')
    if (acceptJobBtn) {
      acceptJobBtn.addEventListener('click', () => {
        const shopConfirmedTime =
          wrapper.querySelector('#shop-confirmed-dropoff-time')?.value.trim() || ''
        localFirst.acceptJobBooking(job.id, { shopConfirmedTime }).then(() => {
          statusBanner = `Accepted job! Confirmed drop-off time: ${shopConfirmedTime || 'Confirmed'}.`
          render()
        })
      })
    }

    const rejectJobBtn = wrapper.querySelector('#btn-reject-job')
    if (rejectJobBtn) {
      rejectJobBtn.addEventListener('click', () => {
        const rejectionReason =
          wrapper.querySelector('#shop-rejection-reason')?.value.trim() || ''
        localFirst.rejectJobBooking(job.id, { rejectionReason }).then(() => {
          statusBanner = `Rejected job. Reason: ${rejectionReason || 'Unable to accept booking at this time'}`
          render()
        })
      })
    }

    const rescheduleJobBtn = wrapper.querySelector('#btn-reschedule-job')
    if (rescheduleJobBtn) {
      rescheduleJobBtn.addEventListener('click', () => {
        const nextTime =
          wrapper.querySelector('#shop-reschedule-dropoff-time')?.value.trim() || ''
        if (!nextTime) return
        localFirst.rescheduleJobBooking(job.id, { shopConfirmedTime: nextTime }).then(() => {
          statusBanner = `Rescheduled confirmed drop-off time to ${nextTime}.`
          render()
        })
      })
    }

    const cancelBookingBtn = wrapper.querySelector('#btn-cancel-booking')
    if (cancelBookingBtn) {
      cancelBookingBtn.addEventListener('click', () => {
        const reason = wrapper.querySelector('#shop-cancel-reason')?.value.trim() || ''
        localFirst.cancelJobBooking(job.id, { reason }).then(() => {
          statusBanner = `Cancelled booking. Reason: ${reason || 'Booking cancelled by bike shop'}`
          render()
        })
      })
    }

    wrapper.querySelectorAll('.services-table tbody tr.service-row-editable').forEach((row) => {
      const idx = parseInt(row.getAttribute('data-service-index'), 10)
      if (!Number.isFinite(idx)) return
      serviceContextMenu.bindRow(row, {
        key: idx,
        pressingClass: 'service-row-pressing',
        menuOpenClass: 'service-row-menu-open',
        getMenuConfig: () => {
          const currentJob = findJob() || job
          if (!currentJob || localFirst.isJobWorkLocked(currentJob)) return null
          const srv = Array.isArray(currentJob.services) ? currentJob.services[idx] : null
          if (!srv) return null
          const isLabour = srv.type === 'labour'
          const srvTitle = String(srv.title || '').trim()
          const normalizedTitle = srvTitle.toLowerCase()
          const alreadyAwaiting =
            !isLabour &&
            localFirst
              .getJobAwaitingParts(currentJob)
              .some(
                (p) =>
                  (srv.partId && p.partId === srv.partId) ||
                  String(p.title || '')
                    .trim()
                    .toLowerCase() === normalizedTitle
              )
          const actions = []
          if (!isLabour) {
            actions.push(
              alreadyAwaiting
                ? {
                    label: 'Already waiting for this part',
                    testId: 'service-context-already-waiting',
                    disabled: true
                  }
                : {
                    label: 'Waiting for this part',
                    testId: 'service-context-awaiting',
                    attrs: { 'data-await-part-index': idx },
                    onClick: async () => {
                      const latestJob = findJob() || job
                      if (!latestJob || localFirst.isJobWorkLocked(latestJob)) return
                      const latestSrv = Array.isArray(latestJob.services)
                        ? latestJob.services[idx]
                        : null
                      if (!latestSrv || latestSrv.type === 'labour') return
                      const title = String(latestSrv.title || '').trim() || 'Part'
                      const num = Number(latestSrv.num) > 0 ? Number(latestSrv.num) : 1
                      await localFirst.addJobAwaitingPart(latestJob.id, {
                        partId: latestSrv.partId || '',
                        title,
                        num
                      })
                      if (getStatus(latestJob) !== 'AwaitingParts') {
                        await localFirst.updateJobStatus(
                          latestJob.id,
                          'AwaitingParts',
                          `Waiting for: ${title}`
                        )
                      }
                      statusBanner = `Waiting for part: ${title}.`
                      render()
                    }
                  }
            )
          }
          return {
            title: srvTitle || 'Item',
            menuTestId: 'service-context-menu',
            deleteTestId: 'service-context-delete',
            menuAttrs: { 'data-service-index': idx },
            deleteAttrs: { 'data-remove-service': idx },
            actions,
            onDelete: () => {
              const latestJob = findJob() || job
              if (!latestJob || localFirst.isJobWorkLocked(latestJob)) return
              if (Array.isArray(latestJob.services) && idx >= 0 && idx < latestJob.services.length) {
                latestJob.services.splice(idx, 1)
                localFirst.saveJob(latestJob)
              }
              render()
            }
          }
        }
      })
    })

    bindAwaitingPartsEvents(wrapper, { onChanged: () => render() })

    const addBikeHistBtn = wrapper.querySelector('#btn-job-add-bike-history')
    if (addBikeHistBtn && job.bike) {
      addBikeHistBtn.addEventListener('click', () => {
        const date = wrapper.querySelector('#job-bh-date')?.value || localFirst.getTodayKey()
        const title = wrapper.querySelector('#job-bh-title')?.value.trim() || ''
        const notes = wrapper.querySelector('#job-bh-notes')?.value.trim() || ''
        if (!title) return
        localFirst.addBikeHistoryEntry(job.bike, { date, title, notes }).then(() => {
          render()
        })
      })
    }

    const exportBikeHistBtn = wrapper.querySelector('#btn-job-export-bike-history')
    if (exportBikeHistBtn && job.bike) {
      exportBikeHistBtn.addEventListener('click', () => {
        const statusEl = wrapper.querySelector('#job-bike-history-export-status')
        try {
          const bundle = localFirst.exportBikeHistoryBundle(job.bike)
          const filename = localFirst.getBikeHistoryExportFilename(bundle)
          triggerFileDownload(JSON.stringify(bundle, null, 2), filename, 'application/json')
          if (statusEl) {
            statusEl.textContent = `Exported ${bundle.history.length} record${bundle.history.length === 1 ? '' : 's'} to ${filename}`
          }
        } catch (err) {
          if (statusEl) {
            statusEl.textContent = formatUserError(err, { fallback: 'Could not export bike history.' })
          }
        }
      })
    }

    const addLogBtn = wrapper.querySelector('#btn-add-log')
    if (addLogBtn) {
      addLogBtn.addEventListener('click', () => {
        const note = wrapper.querySelector('#new-log-note')?.value.trim() || ''
        if (!note) return
        const noteEl = wrapper.querySelector('#new-log-note')
        if (noteEl) noteEl.value = ''
        const today = localFirst.getTodayKey()
        const curr = (job.logs && job.logs[today]) || { count: 0, note: '' }
        const combinedNote = curr.note ? `${curr.note} | ${note}` : note
        localFirst.saveLog(job.id, today, (curr.count || 0) + 1, combinedNote, false, getStatus(job))
        render()
      })
    }

    const toggleSoundBtn = wrapper.querySelector('#btn-toggle-chat-sound')
    if (toggleSoundBtn && localFirst.NotificationService) {
      toggleSoundBtn.addEventListener('click', () => {
        const nextOn = !localFirst.NotificationService.isSoundEnabled()
        localFirst.NotificationService.setSoundEnabled(nextOn)
        if (nextOn) {
          localFirst.NotificationService.playIncomingSound({ force: true })
        }
        render()
      })
    }

    const sendChatBtn = wrapper.querySelector('#btn-send-chat')
    const chatInputEl = wrapper.querySelector('#chat-msg-input')
    const chatPreviewEl = wrapper.querySelector('#job-chat-markdown-preview')
    const jobChatMessagesEl = wrapper.querySelector('#job-chat-messages')
    const syncJobDraftPreview = bindChatMarkdownPreview(
      chatInputEl,
      chatPreviewEl,
      jobChatMessagesEl
    )

    const submitChatMessage = () => {
      const inp = wrapper.querySelector('#chat-msg-input')
      const txt = inp?.value.trim() || ''
      if (!txt) return
      if (jobDraftSaveTimer) {
        clearTimeout(jobDraftSaveTimer)
        jobDraftSaveTimer = null
      }
      inp.value = ''
      syncJobDraftPreview()

      const currentJob = findJob() || job
      const posted = localFirst.postConversationMessage(currentJob, txt, {
        senderPublicKey: myPublicKey || localFirst.CLIENT_ID || ''
      })
      if (posted?.msgId) {
        localSentMsgIds.add(posted.msgId)
      }
      renderChatList(currentJob)
      syncJobContextMenu(
        currentJob,
        Boolean(wrapper.querySelector('[data-testid="detail-edit-job-form"]'))
      )
    }
    if (sendChatBtn) {
      sendChatBtn.addEventListener('click', submitChatMessage)
    }
    syncJobVoiceControls = bindVoiceRecorderDom(wrapper, voiceRecorder, {
      disabled: Boolean(job.conversationEnded)
    })
    if (chatInputEl) {
      chatInputEl.addEventListener('input', () => {
        const currentJob = findJob()
        if (!currentJob) return
        localFirst.setConversationDraft(currentJob, chatInputEl.value)
        scheduleJobDraftSave()
      })
      chatInputEl.addEventListener('blur', () => {
        persistJobChatDraft({ save: true })
      })
      chatInputEl.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault()
          submitChatMessage()
        }
      })
    }

    const enableShareBtn = wrapper.querySelector('#btn-enable-job-share')
    if (enableShareBtn) {
      enableShareBtn.addEventListener('click', () => {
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
          .enableJobSharing(job.id, { allowOfflineFallback: true })
          .catch(() => {})
          .finally(() => render())
        setupChatSubscription(job)
        render()
      })
    }
  }

  const renderPreservingDrafts = () => {
    const draftState = captureInputDrafts(
      wrapper,
      [
        'shop-confirmed-dropoff-time',
        'shop-rejection-reason',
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
    render()
    restoreInputDrafts(wrapper, draftState, { onlyIfChanged: true })
  }

  const bgRenderGuard = createBackgroundRenderGuard(wrapper, renderPreservingDrafts)

  const initialJob = findJob()
  if (initialJob) {
    setupChatSubscription(initialJob)
  }
  render()

  const unsubState = localFirst.subscribe((detail) => {
    if (detail && detail.type === 'job_message_notification' && detail.notification) {
      const n = detail.notification
      const currJob = findJob()
      if (
        currJob &&
        (n.jobId === currJob.id ||
          (currJob.sharing && n.docId && currJob.sharing.docId === n.docId))
      ) {
        statusBanner = `New message from ${n.senderName}: ${n.text}`
      }
    }
    if (detail && detail.type === 'booking_decision_notification' && detail.booking) {
      const currJob = findJob()
      if (currJob && (!detail.jobId || detail.jobId === currJob.id)) {
        const b = detail.booking
        statusBanner =
          b.status === 'accepted'
            ? `Accepted by ${b.shopName || 'Bike Shop'}! Confirmed drop-off time: ${b.shopConfirmedTime || b.customerDropOffTime || 'Confirmed'}.`
            : `Rejected by ${b.shopName || 'Bike Shop'}. Reason: ${b.rejectionReason || 'No reason provided'}`
      }
    }
    bgRenderGuard.schedule()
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
    syncJobContextMenu(null)
  }
}
