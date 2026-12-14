import {
  emptyOtherDraft,
  bindOtherPartForm,
  copyPartIntoDraft,
  resolveOtherPartDraft
} from '../otherPart.js'
import localFirst, { STATUSES, normalizeRole, getStatus } from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import {
  filterPartsList,
  renderGroupedPartResultsHtml,
  bindPartPickerNavigation
} from '../partPicker.js'
import { renderSafeMarkdown } from '../markdown.js'
import { formatUserError } from '../core/errorMessages.js'
import {
  formatMoney,
  calcPrice,
  escapeHtml,
  preserveEmulatorQuery,
  renderPartPickerRowHtml,
  renderOtherPartPickerOptionHtml,
  renderOtherPartFormHtml,
  renderBikeHistoryEntryHtml,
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
  renderChatMarkdownPreviewHtml,
  bindChatMarkdownPreview,
  renderConversationEndedBannerHtml,
  renderChatSoundButtonHtml
} from './chat/chatHelpers.js'
import {
  createVoiceNoteRecorder,
  renderVoiceRecordControlsHtml,
  bindVoiceRecorderDom
} from './chat/voiceRecorder.js'
import {
  MECH_REPAIR_BUNDLES,
  BENCH_CHECK_ITEMS,
  CHAT_QUICK_TEMPLATES
} from './jobs/RoleExtrasPanel.js'
import { renderAwaitingPartsHtml, bindAwaitingPartsEvents } from './jobs/AwaitingPartsPanel.js'

export { buildPrintableTicketHtml }

const GENERIC_SHARE_NAMES = new Set(['participant', 'customer', 'shop', 'workshop', 'you'])

function buildSharedJobParticipants(job, { linkedBike = null } = {}) {
  if (!job) return []
  const role = localFirst.state?.role || ''
  const shopName = String(
    job.booking?.shopName ||
      job.shopName ||
      (role && role !== 'customer' ? localFirst.state?.profile?.shopName : '') ||
      ''
  ).trim()
  const customerName = String(
    job.customer?.name || linkedBike?.customer?.name || ''
  ).trim()
  const myKey = String(localFirst.CLIENT_ID || '').trim()
  const myName = String(localFirst.state?.profile?.displayName || '').trim()

  const participants = []
  const seenNames = new Set()
  const addParticipant = (kind, name) => {
    const clean = String(name || '').trim()
    if (!clean) return
    const dedupeKey = clean.toLowerCase()
    if (seenNames.has(dedupeKey)) return
    seenNames.add(dedupeKey)
    participants.push({ kind, name: clean })
  }

  if (shopName) addParticipant('shop', shopName)
  if (customerName) addParticipant('customer', customerName)

  // Chat messages carry the sender's friendly name, so use those to label
  // additional co-editors who joined through an editor link.
  const knownNames = new Set(
    [shopName, customerName, myName].filter(Boolean).map((name) => name.toLowerCase())
  )
  const chatNames = new Map()
  Object.values(job.chat || {}).forEach((entry) => {
    if (!entry) return
    const name = String(entry.senderName || entry.endedByName || '').trim()
    const key = String(entry.senderPublicKey || entry.writerPublicKey || '').trim()
    const lowerName = name.toLowerCase()
    if (!name || GENERIC_SHARE_NAMES.has(lowerName) || lowerName.startsWith('participant (')) {
      return
    }
    if (key && myKey && key === myKey) return
    if (String(entry.senderRole || '').trim().toLowerCase() === 'customer') {
      if (!customerName) addParticipant('customer', name)
      return
    }
    if (knownNames.has(lowerName)) return
    chatNames.set(lowerName, name)
  })
  chatNames.forEach((name) => addParticipant('editor', name))

  return participants.map((participant) => ({
    ...participant,
    isViewer:
      (participant.kind === 'shop' && Boolean(role) && role !== 'customer') ||
      (participant.kind === 'customer' && role === 'customer')
  }))
}

function renderSharedJobParticipantsHtml(participants) {
  if (!participants || participants.length === 0) return ''
  const roleLabels = { shop: 'Bike Shop', customer: 'Customer', editor: 'Co-editor' }
  return `
    <div class="shared-with-block" data-testid="shared-job-participants">
      <p class="shared-with-label">Shared with</p>
      <div class="shared-with-chips">
        ${participants
          .map(
            (participant) => `
          <span class="shared-with-chip" data-share-role="${participant.kind}">
            <span class="shared-with-role">${roleLabels[participant.kind] || 'Person'}</span>
            <strong>${escapeHtml(participant.name)}</strong>
            ${participant.isViewer ? '<span class="shared-with-you">You</span>' : ''}
          </span>
        `
          )
          .join('')}
      </div>
    </div>
  `
}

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

    wrapper.innerHTML = `
      ${activePrintMode ? buildPrintableTicketHtml(job, activePrintMode, app) : ''}

      ${statusBanner ? `<div class="status-banner status-banner-info" data-testid="job-status-banner">${statusBanner}</div>` : ''}

      ${
        isWalkInCheckIn && walkInNeedsDetails
          ? isCustomer
            ? `
              <div class="status-banner status-banner-success" data-testid="walkin-customer-status-banner">
                <span>
                  &#9989; <strong>Checked in at ${escapeHtml(job.booking?.shopName || job.shopName || 'Bike Shop')}${job.booking?.deskCode ? ` (Ticket #${escapeHtml(job.booking.deskCode)})` : ''}!</strong>
                  Ticket claimed. The workshop is adding your bike and repair details.
                </span>
              </div>
            `
            : `
              <div class="status-banner status-banner-info" data-testid="walkin-staff-alert-banner">
                <span>
                  &#128690; <strong>Walk-In Customer Check-In${job.booking?.deskCode ? ` <code data-testid="walkin-ticket-code-badge">#${escapeHtml(job.booking.deskCode)}</code>` : ''}:</strong>
                  ${escapeHtml(job.customer?.name || 'Customer')} claimed this ticket. Add details below to send it to <strong>To-Do</strong>; parts can come later.
                </span>
              </div>
            `
          : job.booking &&
              !job.booking.selfBooked &&
              !isWalkInCheckIn &&
              (job.booking.status === 'accepted' ||
                job.booking.status === 'rejected' ||
                job.booking.status === 'cancelled')
            ? job.booking.status === 'accepted'
              ? `
              <div class="status-banner status-banner-success" data-testid="booking-decision-alert" data-booking-status="accepted">
                <span>
                  &#9989; <strong>${
                    job.booking.rescheduledAt
                      ? 'Rescheduled'
                      : job.booking.instantBooked
                        ? 'Confirmed (Instant Booking)'
                        : 'Accepted'
                  }</strong> by ${escapeHtml(job.booking.shopName || job.shopName || 'Bike Shop')}!
                  ${job.booking.shopConfirmedTime ? `Confirmed drop-off time: <strong>${escapeHtml(job.booking.shopConfirmedTime)}</strong>.` : ''}
                  ${job.booking.customerDropOffTime ? ` (${isCustomer ? 'You requested' : 'Customer requested'}: ${escapeHtml(job.booking.customerDropOffTime)})` : ''}
                </span>
              </div>
            `
              : job.booking.status === 'cancelled'
                ? `
              <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="cancelled">
                <span>
                  &#10060; <strong>Cancelled</strong> by ${escapeHtml(job.booking.shopName || job.shopName || 'Bike Shop')}.
                  Reason: <strong>${escapeHtml(job.booking.cancellationReason || job.booking.rejectionReason || 'No reason provided')}</strong>
                </span>
              </div>
            `
                : `
              <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="rejected">
                <span>
                  &#10060; <strong>Rejected</strong> by ${escapeHtml(job.booking.shopName || job.shopName || 'Bike Shop')}.
                  Reason: <strong>${escapeHtml(job.booking.rejectionReason || 'No reason provided')}</strong>
                </span>
              </div>
            `
            : ''
      }

      <div class="card edit-card" data-testid="job-chat-card">
        <div class="card-text" style="padding: 0;">
          <div id="job-chat-messages" class="job-chat-messages">
            ${
              !job.conversationEnded
                ? renderChatMarkdownPreviewHtml({
                    id: 'job-chat-markdown-preview',
                    testId: 'chat-markdown-preview'
                  })
                : ''
            }
          </div>
          ${renderConversationEndedBannerHtml(job.conversationEnded)}
          ${
            !isCustomer && !job.conversationEnded && featureOptions.mechChatTemplates
              ? `
            <div data-testid="chat-quick-templates" style="display:flex; gap:6px; flex-wrap:wrap; margin: 8px 0;">
              ${CHAT_QUICK_TEMPLATES.map(
                (t) =>
                  `<button type="button" class="btn btn-text btn-sm" data-chat-template="${escapeHtml(t.text)}">${escapeHtml(t.label)}</button>`
              ).join('')}
            </div>
          `
              : ''
          }
          <div class="chat-input-row" style="align-items: flex-end; margin-top: 8px; margin-bottom: 0;">
            <textarea
              rows="1"
              id="chat-msg-input"
              placeholder="${job.conversationEnded ? 'Conversation ended by other user' : 'Write a message about this bike...'}"
              ${job.conversationEnded ? 'disabled' : ''}
            ></textarea>
            ${renderVoiceRecordControlsHtml({
              ...voiceRecorder.getState(),
              disabled: Boolean(job.conversationEnded)
            })}
            ${renderChatSoundButtonHtml(chatSoundOn)}
            <button type="button" id="btn-send-chat" class="btn btn-primary btn-sm" style="flex-shrink: 0;" ${job.conversationEnded ? 'disabled' : ''}>Send</button>
          </div>
        </div>
      </div>

      <div class="card edit-card" data-testid="job-main-card" style="border-top: 5px solid ${bikeColor};">
        <div class="card-title job-detail-header">
          <div class="job-detail-title-row">
            <h2>${job.name}</h2>
            <div class="status-pipeline status-dropdown job-header-status" data-testid="job-status-dropdown">
              <button
                type="button"
                id="btn-status-dropdown"
                data-testid="btn-status-dropdown"
                class="status-step-btn active status-dropdown-trigger"
                aria-haspopup="listbox"
                aria-expanded="${statusDropdownOpen ? 'true' : 'false'}"
              >
                <span data-testid="job-current-status">${st}</span>
                <span class="status-dropdown-caret" aria-hidden="true">${statusDropdownOpen ? '&#9652;' : '&#9662;'}</span>
              </button>
              <div
                class="status-dropdown-menu ${statusDropdownOpen ? 'open' : ''}"
                data-testid="status-dropdown-menu"
                role="listbox"
                aria-label="Job status stages"
              >
                ${STATUSES.map((s) => {
                  const stepAllowed = localFirst.canUpdateJobStatusTo(job, s, role)
                  return `
                    <button
                      type="button"
                      class="status-step-btn ${s === st ? 'active' : ''} ${job[s] ? 'completed' : ''}"
                      data-status-step="${s}"
                      role="option"
                      aria-selected="${s === st ? 'true' : 'false'}"
                      ${stepAllowed ? '' : 'disabled'}
                    >
                      ${s}
                    </button>
                  `
                }).join('')}
              </div>
            </div>
          </div>
          <div class="job-detail-sub">
            ${job.customer?.name ? `<span> ${job.customer.name}</span>` : ''}
            ${job.phone || job.customer?.phone ? `<span>${job.phone || job.customer.phone}</span>` : ''}
            ${!showBookingWorkflow && directDropOffTime ? `<span><strong>Drop-off:</strong> ${escapeHtml(directDropOffTime)}</span>` : ''}
          </div>
        </div>

        <div class="card-text">
          ${
            isJobCompleted
              ? `
          <div class="completed-invoice-callout ${isInvoicePaid ? 'is-paid' : ''}" data-testid="completed-invoice-callout">
            <div class="completed-invoice-callout-body">
              <div class="completed-invoice-callout-title">
                ${
                  isInvoicePaid
                    ? '&#9989; Job Completed &mdash; Invoice Paid'
                    : '&#129534; Job Completed &mdash; Invoice Ready'
                }
              </div>
              <div class="completed-invoice-callout-meta">
                <span><strong>Status:</strong> ${escapeHtml(st)}</span>
                <span><strong>Total:</strong> ${calcPrice(job.services, app)}</span>
                ${
                  job.invoice?.invoiceNumber
                    ? `<span><strong>Ref:</strong> ${escapeHtml(job.invoice.invoiceNumber)}</span>`
                    : ''
                }
              </div>
            </div>
            <a
              href="/jobs/${encodeURIComponent(job.id)}/invoice"
              class="btn btn-primary completed-invoice-callout-btn"
              data-testid="btn-prominent-invoice"
            >
              &#129534; ${isCustomer ? 'View Invoice' : 'Open &amp; Print Invoice'} &rarr;
            </a>
          </div>
          `
              : ''
          }
          ${
            isSignedOff
              ? `
          <div class="job-signoff-banner" data-testid="job-signoff-banner">
            <div class="job-signoff-banner-header">
              <div>
                <strong>&#9989; Signed Off by ${escapeHtml(job.signOff.shopName || job.shopName || 'Bike Shop')}</strong>
                <div class="job-signoff-meta">
                  <span>Signed by <strong>${escapeHtml(job.signOff.signedByName || 'Workshop Staff')}</strong>${job.signOff.signedDate ? ` on ${escapeHtml(job.signOff.signedDate)}` : ''}</span>
                  ${job.signOff.invoiceNumber ? `<span>&bull; Ref: ${escapeHtml(job.signOff.invoiceNumber)}</span>` : ''}
                </div>
              </div>
              <span
                class="signoff-verify-pill"
                data-testid="job-signoff-verify-badge"
                data-signoff-verify-badge="job_main_signoff"
              >&#128274; Verifying&hellip;</span>
            </div>
            ${
              job.signOff.note
                ? `<div class="job-signoff-note" data-testid="job-signoff-note">&ldquo;${escapeHtml(job.signOff.note)}&rdquo;</div>`
                : ''
            }
            <div class="panel-hint" style="margin: 6px 0 0; font-size: 0.82rem;">
              ${
                isCollected
                  ? 'Work details are locked and permanently saved in this bike&rsquo;s service history. You can still message each other in Job Chat above.'
                  : 'Signed off, but not locked yet &mdash; extras can still be added to the invoice while Ready (e.g. a lock or light when the customer arrives). Adding or removing parts clears this sign-off so it can be re-signed when the bike is Collected. You can still message each other in Job Chat above.'
              }
            </div>
          </div>
          `
              : isCustomerLocked
                ? `
          <div class="customer-locked-notice" data-testid="customer-job-locked-notice">
            &#128274; <strong>Managed by ${escapeHtml(job.booking?.shopName || job.shopName || 'the bike shop')}:</strong>
            Only the bike shop can edit this job now that it has been accepted. You can message the workshop in Job Chat above and follow live progress below.
          </div>
          `
                : ''
          }
          ${job.description ? `<p class="job-desc">${job.description}</p>` : ''}
          ${
            !isCustomer && featureOptions.recCustomerRecall && customerVisitRecall.totalVisits > 0
              ? `
            <div class="status-banner status-banner-info" data-testid="returning-customer-recall-banner" style="margin-bottom: 10px;">
              <span>
                &#128257; <strong>Returning Customer (${customerVisitRecall.totalVisits} prior visit${customerVisitRecall.totalVisits === 1 ? '' : 's'}):</strong>
                Last visit ${escapeHtml(customerVisitRecall.lastVisit?.date || '')} &mdash; ${escapeHtml(customerVisitRecall.lastVisit?.name || '')}${customerVisitRecall.lastVisit?.cost > 0 ? ` (${formatMoney(customerVisitRecall.lastVisit.cost, app)})` : ''}
              </span>
            </div>
          `
              : ''
          }

          ${
            isDetailEditOpen
              ? `
          <div class="bike-history-drawer detail-edit-job-panel" data-testid="detail-edit-job-form" style="margin-bottom: 14px;">
            <h4 style="margin-top: 0;">${walkInNeedsDetails ? '&#128221; Fill Out Walk-In Job &amp; Bike Details' : '&#9998;&#65039; Edit Job &amp; Bike Details'}</h4>
            <div class="form-row-3">
              <label class="form-field">
                <span>Bike Make</span>
                <input
                  type="text"
                  id="detail-edit-bike-make"
                  data-testid="detail-edit-bike-make"
                  placeholder="e.g. Brompton, Trek"
                  value="${escapeHtml(linkedBike?.make === 'Walk-in' ? '' : linkedBike?.make || (job.theBike?.make === 'Walk-in' ? '' : job.theBike?.make || ''))}"
                />
              </label>
              <label class="form-field">
                <span>Bike Model</span>
                <input
                  type="text"
                  id="detail-edit-bike-model"
                  data-testid="detail-edit-bike-model"
                  placeholder="e.g. C Line Explore"
                  value="${escapeHtml(linkedBike?.model === 'Bike' && linkedBike?.make === 'Walk-in' ? '' : linkedBike?.model || (job.theBike?.model === 'Bike' && job.theBike?.make === 'Walk-in' ? '' : job.theBike?.model || ''))}"
                />
              </label>
              <label class="form-field">
                <span>Bike Colour</span>
                <input
                  type="color"
                  id="detail-edit-bike-color"
                  data-testid="detail-edit-bike-color"
                  value="${escapeHtml(bikeColor)}"
                />
              </label>
            </div>
            <div class="form-row-3">
              <label class="form-field">
                <span>Frame Number</span>
                <input
                  type="text"
                  id="detail-edit-bike-frame"
                  data-testid="detail-edit-bike-frame"
                  placeholder="e.g. BRM-88412"
                  value="${escapeHtml(linkedBike?.frameNumber || job.bikeRecord?.frameNumber || '')}"
                />
              </label>
              <label class="form-field">
                <span>Due Date</span>
                <input
                  type="date"
                  id="detail-edit-due"
                  data-testid="detail-edit-due"
                  value="${escapeHtml(job.due || '')}"
                />
              </label>
              <label class="form-field">
                <span>Max Price Before Contacting (&pound;)</span>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  id="detail-edit-max-price"
                  data-testid="detail-edit-max-price"
                  placeholder="e.g. 120"
                  value="${Number(job.maxPrice) > 0 ? escapeHtml(String(job.maxPrice)) : ''}"
                />
              </label>
            </div>
            <div class="form-row-3">
              <label class="form-field">
                <span>Customer Name</span>
                <input
                  type="text"
                  id="detail-edit-customer-name"
                  data-testid="detail-edit-customer-name"
                  value="${escapeHtml(job.customer?.name || '')}"
                />
              </label>
              <label class="form-field">
                <span>Customer Phone</span>
                <input
                  type="tel"
                  id="detail-edit-customer-phone"
                  data-testid="detail-edit-customer-phone"
                  value="${escapeHtml(job.phone || job.customer?.phone || linkedBike?.phone || '')}"
                />
              </label>
              <label class="form-field">
                <span>Customer Email</span>
                <input
                  type="email"
                  id="detail-edit-customer-email"
                  data-testid="detail-edit-customer-email"
                  value="${escapeHtml(job.email || job.customer?.email || linkedBike?.customer?.email || '')}"
                />
              </label>
            </div>
            <label class="form-field">
              <span>Workshop Notes &amp; Problem Description</span>
              <textarea
                id="detail-edit-notes"
                data-testid="detail-edit-notes"
                rows="2"
                placeholder="Describe what needs fixing..."
              >${escapeHtml(job.description || '')}</textarea>
            </label>
            <div class="role-toggle-row" style="align-items: center; flex-wrap: wrap; gap: 10px;">
              <button
                type="button"
                id="btn-save-detail-job-fields"
                data-testid="btn-save-detail-job-fields"
                class="btn btn-primary btn-sm"
              >
                ${walkInNeedsDetails ? '&#9989; Save &amp; Send to To-Do Queue' : 'Save Job Details'}
              </button>
              <button
                type="button"
                id="btn-cancel-detail-job-fields"
                class="btn btn-secondary btn-sm"
              >
                Cancel
              </button>
              ${
                walkInNeedsDetails
                  ? '<span class="panel-hint" style="margin: 0; font-size: 0.82rem;">Adds this job to Mechanic To-Do, even without parts.</span>'
                  : ''
              }
            </div>
          </div>
          `
              : ''
          }

          ${
            !isCustomer && featureOptions.recCollectionAlerts
              ? `
            <div class="job-meta-row" data-testid="job-loaner-tag-row" style="margin-bottom: 10px; padding: 8px 10px; border: 1px solid var(--border-dark); border-radius: 6px; align-items:center;">
              <label for="job-loaner-tag-input" style="font-weight:600; font-size:0.85rem;">Courtesy / Loaner Tag:</label>
              <input type="text" id="job-loaner-tag-input" data-testid="job-loaner-tag-input" value="${escapeHtml(job.loanerTag || '')}" placeholder="e.g. Shop Loaner #2 / Lock" style="max-width: 220px;" />
              <button type="button" id="btn-save-loaner-tag" data-testid="btn-save-loaner-tag" class="btn btn-secondary btn-sm">Save Loaner Tag</button>
            </div>
          `
              : ''
          }

          <h3>Parts &amp; Labour</h3>

          ${renderAwaitingPartsHtml(job, { variant: 'detail', canEdit: canEditPartsLabour })}

          <div class="services-list">
            ${
              (job.services || []).length === 0
                ? '<p class="panel-hint">No parts or labour added yet.</p>'
                : `<table class="services-table">
                    <thead>
                      <tr>
                        <th>Item / Description</th>
                        <th>Qty / Hrs</th>
                        <th>Price</th>
                        <th>Line Total</th>
                      </tr>
                    </thead>
                    <tbody>
                      ${(job.services || [])
                        .map((srv, idx) => {
                          const qty = +(srv.num || 1)
                          const isLab = srv.type === 'labour'
                          const partUnit = isLab
                            ? 0
                            : srv.itemPrice !== undefined
                              ? +srv.itemPrice
                              : +(srv.price || 0)
                          const labUnit = isLab
                            ? +(srv.price ?? srv.labourPrice ?? 0)
                            : +(srv.labourPrice || 0)
                          const unitPrice = +(srv.price || partUnit + labUnit)
                          const lineTotal = unitPrice * qty
                          const privPart =
                            !isCustomer && srv.partId ? localFirst.getPrivatePart(srv.partId) : null
                          const privSummary = !isCustomer
                            ? [
                                srv.cost ? `Cost ${formatMoney(srv.cost, app)}` : '',
                                privPart?.cost ? `Cost ${formatMoney(privPart.cost, app)}` : '',
                                privPart?.lastOrder ? `Last ordered: ${privPart.lastOrder}` : '',
                                privPart?.orderedBy ? `By: ${privPart.orderedBy}` : '',
                                privPart?.internalNotes ? privPart.internalNotes : ''
                              ]
                                .filter(Boolean)
                                .join(' · ')
                            : ''
                          const serviceDesc = isCustomer
                            ? srv.description ||
                              (srv.partId ? localFirst.getPart(srv.partId)?.jobDescription || '' : '')
                            : ''
                          return `
                            <tr
                              data-service-index="${idx}"
                              ${canEditPartsLabour ? 'class="service-row-editable" title="Right-click or long-press to delete"' : ''}
                            >
                              <td>
                                <div>${escapeHtml(srv.title)}</div>
                                ${
                                  serviceDesc
                                    ? `<div class="panel-hint" data-testid="job-service-desc-${escapeHtml(srv.partId || idx)}" style="margin: 3px 0 0; font-size: 0.82rem;">${renderSafeMarkdown(serviceDesc)}</div>`
                                    : ''
                                }
                                ${
                                  privSummary
                                    ? `<div class="panel-hint" data-testid="private-part-info-${escapeHtml(srv.partId)}" style="margin: 2px 0 0; font-size: 0.78rem;">Private: ${escapeHtml(privSummary)}</div>`
                                    : ''
                                }
                              </td>
                              <td>${qty}</td>
                              <td>${formatMoney(unitPrice, app)}</td>
                              <td>${formatMoney(lineTotal, app)}</td>
                            </tr>
                          `
                        })
                        .join('')}
                    </tbody>
                  </table>`
            }
          </div>
          <div class="job-meta-row" data-testid="job-total-row" style="margin-top: 8px; margin-bottom: 12px; justify-content: flex-end;">
            <span><strong>Total:</strong> <span data-testid="job-overall-total">${calcPrice(job.services, app)}</span></span>
          </div>

          ${
            canEditPartsLabour
              ? `
            <div class="bike-history-drawer" data-testid="job-parts-labour-editor">
              ${
                !isCustomer && featureOptions.mechBundles
                  ? `
                <div data-testid="mech-repair-bundles" style="margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--border-dark);">
                  <div style="font-weight:600; font-size:0.88rem; margin-bottom:6px;">&#9889; 1-Tap Repair Bundles</div>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    ${MECH_REPAIR_BUNDLES.map(
                      (b) =>
                        `<button type="button" class="btn btn-secondary btn-sm" data-mech-bundle="${escapeHtml(b.id)}" data-testid="btn-mech-bundle-${escapeHtml(b.id)}">${escapeHtml(b.label)}</button>`
                    ).join('')}
                  </div>
                </div>
              `
                  : ''
              }
              ${
                !isCustomer && featureOptions.mechBenchChecklist
                  ? `
                <div data-testid="mech-bench-checklist" style="margin-bottom: 12px; padding-bottom: 10px; border-bottom: 1px solid var(--border-dark);">
                  <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:6px;">
                    <strong style="font-size:0.88rem;">&#128736; Bench Safety Checklist</strong>
                    <button type="button" id="btn-copy-bench-checks" data-testid="btn-copy-bench-checks" class="btn btn-text btn-sm">
                      Copy to Sign-Off Note
                    </button>
                  </div>
                  <div style="display:flex; gap:6px; flex-wrap:wrap;">
                    ${BENCH_CHECK_ITEMS.map((item) => {
                      const val = benchChecks[item.key] || 'Pass'
                      return `<button type="button" class="btn btn-secondary btn-sm" data-bench-check="${escapeHtml(item.key)}" data-testid="bench-check-${escapeHtml(item.key)}">${escapeHtml(item.label)}: ${escapeHtml(val)}</button>`
                    }).join('')}
                  </div>
                  ${
                    bikeConsumablesRecall.length > 0
                      ? `<div class="panel-hint" data-testid="bike-consumables-recall" style="margin-top:6px; font-size:0.82rem;">
                          <strong>Previously fitted on this bike:</strong> ${bikeConsumablesRecall.map((c) => escapeHtml(c.title)).join(', ')}
                        </div>`
                      : ''
                  }
                </div>
              `
                  : ''
              }
              <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom: 8px;">
                <h4 style="margin: 0;">Add from Parts List</h4>
                ${
                  !isCustomer
                    ? `<a href="${escapeHtml(preserveEmulatorQuery('/parts'))}" class="btn btn-secondary btn-sm" data-testid="link-manage-parts">+ Add / Manage Parts &rarr;</a>`
                    : ''
                }
              </div>
              <div class="part-picker-box" style="margin-bottom: 0;">
                <div style="margin-bottom: 6px;">
                  <input
                    type="search"
                    id="detail-part-search"
                    data-testid="detail-part-search"
                    placeholder="Search parts or categories..."
                    style="width: 100%;"
                  />
                </div>
                <div id="detail-part-results" class="part-picker-results" data-testid="detail-part-results"></div>
                <div id="detail-other-part-form"></div>
              </div>
            </div>
          `
              : ''
          }

          ${
            canSignOff
              ? `
            <div class="shop-signoff-panel ${isJobCompleted ? 'is-ready' : ''}" data-testid="shop-signoff-panel">
              <h4 style="margin-top: 0;">&#9997;&#65039; Bike Shop Sign-Off</h4>
              <p class="panel-hint" style="margin: 0 0 10px;">
                ${
                  isCollected
                    ? 'Sign off to lock the work details and add a verified service record to the bike&rsquo;s history.'
                    : 'The job stays editable while Ready so extras can be added at collection (e.g. a lock or light). It locks &mdash; and is signed off &mdash; when marked Collected.'
                }
              </p>
              <div class="add-log-row" style="margin-bottom: 8px;">
                <input
                  type="text"
                  id="signoff-note-input"
                  data-testid="signoff-note-input"
                  placeholder="Optional sign-off note (e.g. Test ridden, brakes &amp; gears checked)..."
                />
                <button
                  type="button"
                  id="btn-signoff-job"
                  data-testid="btn-signoff-job"
                  class="btn ${isJobCompleted ? 'btn-primary' : 'btn-secondary'} btn-sm"
                >
                  &#9997;&#65039; ${isJobCompleted ? 'Sign Off &amp; Save to Bike History' : 'Finish &amp; Sign Off Job'}
                </button>
              </div>
              ${
                featureOptions.mechBenchChecklist
                  ? `
                <label class="form-field" style="margin: 0; font-size: 0.85rem;">
                  <span>Optional Recommended Next Cyclist Check (attaches a reminder to cyclist&rsquo;s bike)</span>
                  <select id="signoff-recommended-check" data-testid="signoff-recommended-check" class="form-select">
                    <option value="">None</option>
                    <option value="Check Chain Wear|90">Check Chain Wear (90 days)</option>
                    <option value="Oil &amp; Wipe Chain|14">Oil &amp; Wipe Chain (14 days)</option>
                    <option value="Check Tyre Pressure|30">Check Tyre Pressure (30 days)</option>
                    <option value="Brake &amp; Safety Check|180">Brake &amp; Safety Check (180 days)</option>
                  </select>
                </label>
              `
                  : ''
              }
            </div>
          `
              : ''
          }
        </div>
      </div>

      ${
        linkedBike
          ? `
        <div class="card edit-card" data-testid="job-bike-history-card">
          <div class="card-title job-card-header">
            <div>
              <h3>&#128690; Bike History: ${linkedBike.make || ''} ${linkedBike.model || ''}</h3>
              <span class="panel-hint">
                This bike is saved separately from the job so it can be reused and track all past maintenance &amp; jobs done.
              </span>
            </div>
            <span class="local-badge">${bikeFullHistory.length} History Record${bikeFullHistory.length === 1 ? '' : 's'}</span>
          </div>
          <div class="card-text">
            <div class="form-row-3 add-bike-history-form">
              <input type="date" id="job-bh-date" value="${localFirst.getTodayKey()}" />
              <input type="text" id="job-bh-title" placeholder="Add past job or maintenance done (e.g. Replaced chain)..." />
              <input type="text" id="job-bh-notes" placeholder="Notes / Shop / Cost (optional)" />
            </div>
            <div class="card-actions" style="padding-top: 6px; margin-bottom: 12px;">
              <button type="button" id="btn-job-add-bike-history" class="btn btn-secondary btn-sm" data-testid="btn-job-add-bike-history">
                + Add to Bike History
              </button>
              <button type="button" id="btn-job-export-bike-history" class="btn btn-secondary btn-sm" data-testid="btn-job-export-bike-history">
                &#128228; Export Bike History
              </button>
              <span id="job-bike-history-export-status" class="panel-hint" style="margin-left:8px;"></span>
            </div>

            <div class="job-logs-list" data-testid="job-bike-history-list">
              ${
                bikeFullHistory.length === 0
                  ? '<p class="panel-hint">No bike history entries yet.</p>'
                  : bikeFullHistory
                      .map((h) => renderBikeHistoryEntryHtml(h, { app, jobStillExists: true }))
                      .join('')
              }
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        featureOptions.jobActivityLogs
          ? `
      <div class="card edit-card" data-testid="job-activity-logs-card">
        <div class="card-title">
          <h3>Activity &amp; Workshop Logs</h3>
        </div>
        <div class="card-text">
          ${
            canAddWorkshopLog
              ? `
          <div class="add-log-row" data-testid="workshop-log-editor">
            <input type="text" id="new-log-note" placeholder="Add a progress note..." />
            ${
              featureOptions.mechChatTemplates
                ? `<button type="button" id="btn-dictate-log" data-testid="btn-dictate-log" class="btn btn-secondary btn-sm" title="Dictate log note">&#127908; Dictate</button>`
                : ''
            }
            <button type="button" id="btn-add-log" class="btn btn-primary btn-sm">Save Log</button>
          </div>
          `
              : ''
          }
          <div class="job-logs-list">
            ${
              logDates.length === 0
                ? '<p class="panel-hint">No logs recorded yet.</p>'
                : logDates
                    .map((d) => {
                      const entry = job.logs[d]
                      return `
                        <div class="job-log-item">
                          <strong>${d}</strong>
                          ${entry.status ? `<span class="status-pill">${entry.status}</span>` : ''}
                          <span>${entry.note || `Logged (${entry.count || 1})`}</span>
                        </div>
                      `
                    })
                    .join('')
            }
          </div>
        </div>
      </div>
      `
          : ''
      }

      ${
        isShared && links && isPreSharedShopBooking
          ? `
        <details class="card edit-card" data-testid="shared-job-sync-details" style="padding: 14px 18px;">
          <summary style="cursor: pointer; font-weight: 600;">
            &#128274; ${
              isCustomer
                ? `Synced with ${escapeHtml(job.booking?.shopName || job.shopName || 'Bike Shop')} &mdash; Open on another device`
                : `Live synced with ${escapeHtml(job.customer?.name || linkedBike?.customer?.name || 'customer')} &mdash; Tracking QR &amp; Co-Editor Link`
            }
          </summary>
          <div class="card-text" style="padding-top: 12px;">
            <p class="panel-hint" style="margin-top: 0;">
              &#128274; This job syncs in real time with the people below.
            </p>
            ${sharedParticipantsHtml}
            <div class="tracking-qr-box" data-testid="job-detail-tracking-qr">
              <div class="tracking-qr-svg">${localFirst.generateQRCodeSVG(links.customerUrl, 192)}</div>
              <p class="tracking-qr-caption">
                Scan to open this repair and chat on another device
              </p>
            </div>
            <label class="form-field">
              <span>${isCustomer ? 'Cyclist Tracking &amp; Chat Link' : 'Customer Tracking &amp; Chat Link'}</span>
              <input type="text" readonly value="${escapeHtml(links.customerUrl)}" />
            </label>
            ${
              !isReadOnly && !isCustomer
                ? `
              <label class="form-field">
                <span>Co-Editor Link</span>
                <input type="text" readonly value="${escapeHtml(links.editorUrl)}" />
              </label>
            `
                : ''
            }
          </div>
        </details>
      `
          : !isShared && isCustomer && job.booking?.deliveryStatus === 'queued_offline'
            ? `
        <div class="card edit-card" data-testid="shared-job-offline-notice">
          <div class="card-text">
            <p class="panel-hint" style="margin: 0;">
              &#128225; Saved offline &mdash; this booking will sync with <strong>${escapeHtml(job.booking?.shopName || job.shopName || 'the bike shop')}</strong> when you&rsquo;re back online.
            </p>
          </div>
        </div>
      `
            : `
        <div class="card edit-card" data-testid="shared-job-sync-card">
          <div class="card-title">
            <h3>Shared Job Sync</h3>
          </div>
          <div class="card-text">
            ${
              isShared && links
                ? `
              <p class="panel-hint">
                &#128274; This job syncs in real time with the people below.
              </p>
              ${sharedParticipantsHtml}
              <div class="tracking-qr-box" data-testid="job-detail-tracking-qr">
                <div class="tracking-qr-svg">${localFirst.generateQRCodeSVG(links.customerUrl, 192)}</div>
                <p class="tracking-qr-caption">
                  Scan to track this repair &amp; chat with the workshop
                </p>
              </div>
              <label class="form-field">
                <span>${isCustomer ? 'Cyclist Tracking &amp; Chat Link' : 'Customer Tracking &amp; Chat Link'}</span>
                <input type="text" readonly value="${escapeHtml(links.customerUrl)}" />
              </label>
              ${
                !isReadOnly && !isCustomer
                  ? `
                <label class="form-field">
                  <span>Co-Editor Link</span>
                  <input type="text" readonly value="${escapeHtml(links.editorUrl)}" />
                </label>
              `
                  : ''
              }
            `
                : `
              <p class="panel-hint">
                This job is only on this device. Enable sharing to create a private link for the customer or another mechanic.
              </p>
              <button type="button" id="btn-enable-job-share" class="btn btn-primary btn-sm">
                Enable Job Sharing
              </button>
            `
            }
          </div>
        </div>
      `
      }

      ${
        showBookingWorkflow
          ? `
        <div class="card edit-card" data-testid="booking-section">
          <div class="card-title">
            <h3>Drop-off Times &amp; Booking Status</h3>
          </div>
          <div class="card-text">
            <div class="job-meta-row" style="flex-wrap: wrap; gap: 10px; margin-bottom: 8px;">
              <span>
                <strong>Booking Status:</strong>
                <span data-testid="booking-status-label">
                  ${
                    job.booking?.status === 'accepted'
                      ? job.booking?.instantBooked
                        ? '&#9889; Accepted (Instant Booking)'
                        : '&#9989; Accepted'
                      : job.booking?.status === 'cancelled'
                        ? '&#10060; Cancelled'
                        : job.booking?.status === 'rejected'
                          ? '&#10060; Rejected'
                          : '&#9203; Pending'
                  }
                </span>
              </span>
              <span>
                <strong>Customer Drop-off Time:</strong>
                <span data-testid="customer-dropoff-display">${escapeHtml(job.booking?.customerDropOffTime || 'Not set yet')}</span>
              </span>
              <span>
                <strong>Shop Confirmed Time:</strong>
                <span data-testid="shop-confirmed-dropoff-display">${escapeHtml(job.booking?.shopConfirmedTime || 'Awaiting shop')}</span>
              </span>
              ${
                job.booking?.status === 'rejected' && job.booking?.rejectionReason
                  ? `<span><strong>Rejection Reason:</strong> <span data-testid="booking-rejection-reason-display">${escapeHtml(job.booking.rejectionReason)}</span></span>`
                  : ''
              }
              ${
                job.booking?.status === 'cancelled' &&
                (job.booking?.cancellationReason || job.booking?.rejectionReason)
                  ? `<span><strong>Cancellation Reason:</strong> <span data-testid="booking-cancellation-reason-display">${escapeHtml(job.booking.cancellationReason || job.booking.rejectionReason)}</span></span>`
                  : ''
              }
            </div>

            ${
              isCustomer && !isReadOnly && !isBookingAccepted
                ? `
                  <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                    <label class="form-field" style="margin: 0;">
                      <span>When can you bring the bike in?</span>
                      <input
                        type="text"
                        id="customer-dropoff-time-input"
                        data-testid="customer-dropoff-time-input"
                        placeholder="e.g. 2026-11-28 09:30"
                        value="${escapeHtml(job.booking?.customerDropOffTime || '')}"
                      />
                    </label>
                    <button
                      type="button"
                      id="btn-save-customer-dropoff-time"
                      data-testid="btn-save-customer-dropoff-time"
                      class="btn btn-secondary btn-sm"
                    >
                      Save Drop-off Time
                    </button>
                  </div>
                `
                : ''
            }

            ${
              canDecideBooking
                ? `
                  <div data-testid="shop-booking-decision-panel" style="margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(15,23,42,0.08);">
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px; margin-bottom: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Shop confirmed drop-off time</span>
                        <input
                          type="text"
                          id="shop-confirmed-dropoff-time"
                          data-testid="shop-confirmed-dropoff-time"
                          placeholder="e.g. 2026-11-28 10:00"
                          value="${escapeHtml(job.booking?.shopConfirmedTime || job.booking?.customerDropOffTime || '')}"
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-accept-job"
                        data-testid="btn-accept-job"
                        class="btn btn-primary btn-sm"
                      >
                        Accept Job
                      </button>
                    </div>
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Rejection Reason</span>
                        <input
                          type="text"
                          id="shop-rejection-reason"
                          data-testid="shop-rejection-reason"
                          placeholder="e.g. Fully booked until next week"
                          value="${escapeHtml(job.booking?.rejectionReason || '')}"
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-reject-job"
                        data-testid="btn-reject-job"
                        class="btn btn-secondary btn-sm"
                      >
                        Reject Job
                      </button>
                    </div>
                  </div>
                `
                : ''
            }
            ${
              canManageConfirmedBooking
                ? `
                  <div data-testid="shop-booking-manage-panel" style="margin-top: 10px; padding-top: 10px; border-top: 1px solid rgba(15,23,42,0.08);">
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px; margin-bottom: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Reschedule confirmed drop-off time</span>
                        <input
                          type="text"
                          id="shop-reschedule-dropoff-time"
                          data-testid="shop-reschedule-dropoff-time"
                          placeholder="e.g. 2026-12-15 11:00"
                          value="${escapeHtml(job.booking?.shopConfirmedTime || job.booking?.customerDropOffTime || '')}"
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-reschedule-job"
                        data-testid="btn-reschedule-job"
                        class="btn btn-secondary btn-sm"
                      >
                        Reschedule
                      </button>
                    </div>
                    <div class="form-row-2" style="align-items: flex-end; gap: 8px;">
                      <label class="form-field" style="margin: 0;">
                        <span>Cancel booking reason</span>
                        <input
                          type="text"
                          id="shop-cancel-reason"
                          data-testid="shop-cancel-reason"
                          placeholder="e.g. Workshop closed for maintenance"
                          value=""
                        />
                      </label>
                      <button
                        type="button"
                        id="btn-cancel-booking"
                        data-testid="btn-cancel-booking"
                        class="btn btn-secondary btn-sm"
                      >
                        Cancel Booking
                      </button>
                    </div>
                  </div>
                `
                : ''
            }
          </div>
        </div>
      `
          : ''
      }
    `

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
