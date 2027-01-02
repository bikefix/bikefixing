import localFirst, { getStatus } from '../../localFirst.js'
import {
  emptyOtherDraft,
  bindOtherPartForm,
  copyPartIntoDraft,
  resolveOtherPartDraft
} from '../../otherPart.js'
import {
  filterPartsList,
  renderGroupedPartResultsHtml,
  bindPartPickerNavigation
} from '../../partPicker.js'
import { formatUserError } from '../../core/errorMessages.js'
import { isBlankOrGenericDisplayName } from '../../core/geoPricing.js'
import { getIntlLocale, t } from '../../i18n/index.js'
import {
  escapeHtml,
  preserveEmulatorQuery,
  renderPartPickerRowHtml,
  renderOtherPartPickerOptionHtml,
  renderOtherPartFormHtml,
  triggerFileDownload
} from '../viewUtils.js'
import {
  bindChatMarkdownPreview,
  bindChatNotificationWarning,
  appendPendingChatMessageBubble
} from '../chat/chatHelpers.js'
import { bindVoiceRecorderDom } from '../chat/voiceRecorder.js'
import { MECH_REPAIR_BUNDLES, BENCH_CHECK_ITEMS } from '../jobs/RoleExtrasPanel.js'
import { bindAwaitingPartsEvents } from '../jobs/AwaitingPartsPanel.js'
import { derivePartStates } from '../../core/partEvents.js'

const DETAIL_PART_SEARCH_DEBOUNCE_MS = 100

export function bindJobDetailEvents(wrapper, job, ctx) {
    if (typeof ctx.detailPartSearchCleanup === 'function') {
      ctx.detailPartSearchCleanup()
      ctx.detailPartSearchCleanup = null
    }
    let detailPartSearchTimer = null
    ctx.detailPartSearchCleanup = () => {
      if (detailPartSearchTimer !== null) {
        clearTimeout(detailPartSearchTimer)
        detailPartSearchTimer = null
      }
    }
    wrapper.querySelectorAll('[data-action="dismiss-notification"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const notifId = btn.getAttribute('data-notification-id')
        if (notifId) {
          localFirst.dismissNotification(notifId)
          ctx.render()
        }
      })
    })

    wrapper.querySelector('#btn-cancel-detail-job-fields')?.addEventListener('click', () => {
      ctx.showDetailEditForm = false
      ctx.render()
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
      ctx.showDetailEditForm = false
      ctx.statusBanner = shouldSendWalkInToTodo
        ? `Saved "${nextName}" and added to the To-Do queue!`
        : `Saved details for "${nextName}".`
      ctx.render()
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
      ctx.activePrintMode = null
      ctx.render()
    })

    // "More" accordion below the parts picker: remember open state across re-renders
    const moreDetails = wrapper.querySelector('[data-testid="job-more-details"]')
    moreDetails?.addEventListener('toggle', () => {
      ctx.jobMoreOpen = moreDetails.open
    })

    wrapper.querySelector('#btn-status-dropdown')?.addEventListener('click', (e) => {
      e.stopPropagation()
      ctx.statusDropdownOpen = !ctx.statusDropdownOpen
      const dropdown = wrapper.querySelector('[data-testid="job-status-dropdown"]')
      const menu = dropdown?.querySelector('[data-testid="status-dropdown-menu"]')
      const trigger = dropdown?.querySelector('#btn-status-dropdown')
      const caret = trigger?.querySelector('.status-dropdown-caret')
      if (menu && trigger) {
        menu.classList.toggle('open', ctx.statusDropdownOpen)
        trigger.setAttribute('aria-expanded', ctx.statusDropdownOpen ? 'true' : 'false')
        if (caret) caret.innerHTML = ctx.statusDropdownOpen ? '&#9652;' : '&#9662;'
      }
    })

    wrapper.querySelectorAll('[data-status-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextSt = btn.getAttribute('data-status-step')
        const currentJob = ctx.findJob() || job
        if (!localFirst.canUpdateJobStatusTo(currentJob, nextSt)) return
        ctx.statusDropdownOpen = false
        if (
          nextSt === 'Collected' &&
          currentJob.loanerTag &&
          (localFirst.isFeatureEnabled('recCollectionAlerts') ||
            localFirst.isFeatureEnabled('recCustomerRecall'))
        ) {
          ctx.statusBanner = `Handover Alert: Remember to collect courtesy loaner item (${currentJob.loanerTag})!`
        }
        if (nextSt === 'Ready' && localFirst.state.role !== 'customer') {
          ctx.pendingReadyJobId = currentJob.id
          ctx.showReadyMessageModal = true
          ctx.render()
          return
        }
        localFirst.updateJobStatus(currentJob.id, nextSt)
        ctx.render()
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
          await localFirst.signOffJob(job.id, { note, recommendedCheck })
        } catch (err) {
          ctx.statusBanner = formatUserError(err, { kind: 'shared_job' })
        }
        ctx.render()
      })
    }

    wrapper.querySelector('#btn-save-loaner-tag')?.addEventListener('click', () => {
      const val = wrapper.querySelector('#job-loaner-tag-input')?.value.trim() || ''
      const currentJob = ctx.findJob() || job
      currentJob.loanerTag = val
      localFirst.saveJob(currentJob, { allowPostSignOffMetadataUpdate: true }).then(() => {
        ctx.render()
      })
    })

    wrapper.querySelectorAll('[data-mech-bundle]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const bId = btn.getAttribute('data-mech-bundle')
        const bundle = MECH_REPAIR_BUNDLES.find((b) => b.id === bId)
        if (!bundle) return
        const applyBundle = async () => {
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
        }
        if (typeof ctx.runWithInPlacePatch === 'function') {
          await ctx.runWithInPlacePatch(applyBundle, () => ctx.patchPartsSection())
        } else {
          await applyBundle()
          ctx.render()
        }
      })
    })

    wrapper.querySelectorAll('[data-bench-check]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const k = btn.getAttribute('data-bench-check')
        if (!k) return
        const order = ['Pass', 'Watch', 'Fix']
        const cur = ctx.benchChecks[k] || 'Pass'
        const nextVal = order[(order.indexOf(cur) + 1) % order.length]
        ctx.benchChecks[k] = nextVal
        const item = BENCH_CHECK_ITEMS.find((entry) => entry.key === k)
        const label = item ? item.label : String(btn.textContent || '').split(':')[0]
        btn.textContent = `${label}: ${nextVal}`
      })
    })

    wrapper.querySelector('#btn-copy-bench-checks')?.addEventListener('click', () => {
      const summaryText = BENCH_CHECK_ITEMS.map(
        (item) => `${item.label}: ${ctx.benchChecks[item.key] || 'Pass'}`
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
        ctx.statusBanner = t('job.dictate_unsupported')
        ctx.render()
        return
      }
      const recognition = new SR()
      recognition.lang = getIntlLocale()
      recognition.onresult = (evt) => {
        const spoken = evt?.results?.[0]?.[0]?.transcript || ''
        const noteEl = wrapper.querySelector('#new-log-note')
        if (noteEl && spoken) {
          noteEl.value = noteEl.value ? `${noteEl.value} ${spoken}` : spoken
        }
      }
      recognition.onerror = () => {
        ctx.statusBanner = t('job.dictate_error')
        ctx.render()
      }
      recognition.start()
    })

    const renderDetailOtherForm = () => {
      const formWrap = wrapper.querySelector('#detail-other-part-form')
      if (!formWrap) return
      if (!ctx.detailOtherFormOpen) {
        formWrap.innerHTML = ''
        return
      }
      formWrap.innerHTML = renderOtherPartFormHtml(
        'detail',
        localFirst.isWorkshopStaffRole(),
        ctx.detailOtherDraft
      )
      const form = formWrap.querySelector('form')
      bindOtherPartForm(form, 'detail', ctx.detailOtherDraft, renderDetailOtherForm)
      form?.addEventListener('submit', async (event) => {
        event.preventDefault()
        if (!form.checkValidity()) {
          form.reportValidity()
          return
        }
        const { part, awaitParts } = await resolveOtherPartDraft(ctx.detailOtherDraft)
        const applyOther = async () => {
          await localFirst.addJobPart(job.id, part)
          if (awaitParts) {
            const awaited = localFirst.getJobAwaitingParts(job)
            const allOrdered = awaited.length > 0 && awaited.every((p) => p.status === 'ordered')
            if (allOrdered) {
              await localFirst.updateJobStatus(job.id, 'AwaitingParts', `Ordering: ${part.title}`)
            }
          }
        }
        if (typeof ctx.runWithInPlacePatch === 'function') {
          await ctx.runWithInPlacePatch(applyOther, null)
          ctx.detailOtherFormOpen = false
          ctx.detailOtherDraft = emptyOtherDraft()
          renderDetailOtherForm()
          ctx.patchPartsSection()
        } else {
          await applyOther()
          ctx.detailOtherFormOpen = false
          ctx.detailOtherDraft = emptyOtherDraft()
          ctx.render()
        }
      })
      form?.querySelector('[data-action="detail-cancel-other-part"]')?.addEventListener(
        'click',
        () => {
          ctx.detailOtherFormOpen = false
          ctx.detailOtherDraft = emptyOtherDraft()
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
                app: ctx.app,
                buttonAttrs: `data-detail-quick-add-part="${escapeHtml(p.id)}"`
              }),
            { catPath: ctx.detailPartCatPath }
          )
        }
      }
      resultsEl.innerHTML = `${partsHtml}<div class="part-picker-item-grid part-picker-other-grid">${renderOtherPartPickerOptionHtml()}</div>`
      bindPartPickerNavigation(resultsEl, (nextPath) => {
        ctx.detailPartCatPath = nextPath
        renderDetailPartResults(detailPartSearchInput?.value || '')
      })
      if (!resultsEl._detailOtherHandler) {
        resultsEl._detailOtherHandler = (event) => {
          const option = event.target?.closest?.('[data-action="open-other-part"]')
          if (!option || !resultsEl.contains(option)) return
          ctx.detailOtherFormOpen = !ctx.detailOtherFormOpen
          renderDetailOtherForm()
          if (ctx.detailOtherFormOpen) {
            wrapper.querySelector('#detail-other-name')?.focus()
          }
        }
        resultsEl.addEventListener('click', resultsEl._detailOtherHandler)
      }

      if (!resultsEl._detailQuickAddHandler) {
        resultsEl._detailQuickAddHandler = (event) => {
          const btn = event.target?.closest?.('[data-detail-quick-add-part]')
          if (!btn || !resultsEl.contains(btn)) return
          const partId = btn.getAttribute('data-detail-quick-add-part') || ''
          if (!partId) return
          if (ctx.detailOtherFormOpen && ctx.detailOtherDraft.copyMode) {
            const copyFrom = localFirst.getPart(partId)
            if (copyFrom) {
              copyPartIntoDraft(ctx.detailOtherDraft, copyFrom)
              renderDetailOtherForm()
            }
            return
          }
          const liveJob = ctx.findJob() || job
          if (typeof ctx.runWithInPlacePatch === 'function') {
            ctx.runWithInPlacePatch(
              () => localFirst.addJobPart(liveJob.id, { partId, num: 1 }),
              () => ctx.patchPartsSection()
            )
          } else {
            localFirst.addJobPart(liveJob.id, { partId, num: 1 }).then(() => {
              ctx.render()
            })
          }
        }
        resultsEl.addEventListener('click', resultsEl._detailQuickAddHandler)
      }
    }

    const detailPartSearchInput = wrapper.querySelector('#detail-part-search')
    if (detailPartSearchInput) {
      renderDetailPartResults(detailPartSearchInput.value || '')
      renderDetailOtherForm()
      detailPartSearchInput.addEventListener('input', (e) => {
        const nextQuery = e.target.value
        if (detailPartSearchTimer !== null) clearTimeout(detailPartSearchTimer)
        detailPartSearchTimer = setTimeout(() => {
          detailPartSearchTimer = null
          renderDetailPartResults(nextQuery)
        }, DETAIL_PART_SEARCH_DEBOUNCE_MS)
      })
    }

    const saveCustDropOffBtn = wrapper.querySelector('#btn-save-customer-dropoff-time')
    if (saveCustDropOffBtn) {
      saveCustDropOffBtn.addEventListener('click', () => {
        const val = wrapper.querySelector('#customer-dropoff-time-input')?.value.trim() || ''
        localFirst.updateJobDropOffTime(job.id, val).then(() => {
          ctx.statusBanner = val
            ? `Saved preferred drop-off time: ${val}`
            : 'Cleared preferred drop-off time.'
          ctx.render()
        })
      })
    }

    const acceptJobBtn = wrapper.querySelector('#btn-accept-job')
    if (acceptJobBtn) {
      acceptJobBtn.addEventListener('click', () => {
        const shopConfirmedTime =
          wrapper.querySelector('#shop-confirmed-dropoff-time')?.value.trim() || ''
        localFirst.acceptJobBooking(job.id, { shopConfirmedTime }).then(() => {
          ctx.render()
        })
      })
    }

    const rejectJobBtn = wrapper.querySelector('#btn-reject-job')
    if (rejectJobBtn) {
      rejectJobBtn.addEventListener('click', () => {
        const rejectionReason =
          wrapper.querySelector('#shop-rejection-reason')?.value.trim() || ''
        localFirst.rejectJobBooking(job.id, { rejectionReason }).then(() => {
          ctx.render()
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
          ctx.render()
        })
      })
    }

    const cancelBookingBtn = wrapper.querySelector('#btn-cancel-booking')
    if (cancelBookingBtn) {
      cancelBookingBtn.addEventListener('click', () => {
        const reason = wrapper.querySelector('#shop-cancel-reason')?.value.trim() || ''
        localFirst.cancelJobBooking(job.id, { reason }).then(() => {
          ctx.render()
        })
      })
    }

    bindServiceRowContextMenus(wrapper, job, ctx)

    bindAwaitingPartsEvents(wrapper, {
      runMutation:
        typeof ctx.runWithInPlacePatch === 'function'
          ? (fn) => ctx.runWithInPlacePatch(fn, null)
          : undefined,
      onChanged: () =>
        typeof ctx.patchPartsSection === 'function' ? ctx.patchPartsSection() : ctx.render()
    })

    const addBikeHistBtn = wrapper.querySelector('#btn-job-add-bike-history')
    if (addBikeHistBtn && job.bike) {
      addBikeHistBtn.addEventListener('click', () => {
        const date = wrapper.querySelector('#job-bh-date')?.value || localFirst.getTodayKey()
        const title = wrapper.querySelector('#job-bh-title')?.value.trim() || ''
        const notes = wrapper.querySelector('#job-bh-notes')?.value.trim() || ''
        if (!title) return
        localFirst.addBikeHistoryEntry(job.bike, { date, title, notes }).then(() => {
          ctx.render()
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
        if (typeof ctx.runWithInPlacePatch === 'function') {
          ctx.runWithInPlacePatch(
            () =>
              localFirst.saveLog(
                job.id,
                today,
                (curr.count || 0) + 1,
                combinedNote,
                false,
                getStatus(job)
              ),
            () => ctx.patchLogsSection()
          )
        } else {
          localFirst.saveLog(job.id, today, (curr.count || 0) + 1, combinedNote, false, getStatus(job))
          ctx.render()
        }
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
        ctx.render()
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

    bindChatNotificationWarning(wrapper, {
      localFirst,
      onPermissionChanged: () => ctx.render()
    })

    const submitChatMessage = () => {
      const inp = wrapper.querySelector('#chat-msg-input')
      const txt = inp?.value.trim() || ''
      if (!txt) return
      let savedRiderName = false
      if (
        localFirst.state?.role === 'customer' &&
        isBlankOrGenericDisplayName(localFirst.state?.profile?.displayName)
      ) {
        const riderNameInput = wrapper.querySelector('#chat-rider-name-input')
        const enteredName = riderNameInput?.value.trim() || ''
        if (!enteredName || isBlankOrGenericDisplayName(enteredName)) {
          ctx.statusBanner = 'Please enter your name before sending a message.'
          ctx.render()
          wrapper.querySelector('#chat-rider-name-input')?.focus()
          return
        }
        localFirst.setRole('customer', { displayName: enteredName })
        savedRiderName = true
        if (ctx.statusBanner === 'Please enter your name before sending a message.') {
          ctx.statusBanner = ''
        }
      }
      if (typeof ctx.cancelScheduledJobDraftSave === 'function') {
        ctx.cancelScheduledJobDraftSave()
      } else if (ctx.jobDraftSaveTimer) {
        clearTimeout(ctx.jobDraftSaveTimer)
        ctx.jobDraftSaveTimer = null
      }
      inp.value = ''

      const currentJob = ctx.findJob() || job
      localFirst.setConversationDraft(currentJob, '')
      if (job && job !== currentJob) localFirst.setConversationDraft(job, '')
      syncJobDraftPreview()
      const msgId = `msg_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`
      const hasSharedChannel = Boolean(
        currentJob?.sharing?.enabled &&
          (currentJob.sharing.docId || currentJob.sharing.collection) &&
          typeof localFirst.SyncTargets?.Firestore?.sendSharedJobMessage === 'function'
      )
      const senderName = localFirst.state?.profile?.displayName || 'You'
      appendPendingChatMessageBubble(jobChatMessagesEl, txt, { senderName, msgId })
      ctx.localSentMsgIds.add(msgId)
      if (hasSharedChannel && ctx.pendingMsgIds) ctx.pendingMsgIds.add(msgId)
      const posted = localFirst.postConversationMessage(currentJob, txt, {
        msgId,
        senderPublicKey: ctx.myPublicKey || localFirst.CLIENT_ID || '',
        onCloudSendSettled: ({ synced } = {}) => {
          if (!synced) return
          if (!ctx.pendingMsgIds?.delete(msgId)) return
          ctx.renderChatList(ctx.findJob() || currentJob)
        }
      })
      if (posted?.msgId) {
        ctx.localSentMsgIds.add(posted.msgId)
      }
      if (savedRiderName) {
        ctx.render()
        return
      }
      ctx.renderChatList(currentJob)
      ctx.syncJobContextMenu(
        currentJob,
        Boolean(wrapper.querySelector('[data-testid="detail-edit-job-form"]'))
      )
    }
    if (sendChatBtn) {
      sendChatBtn.addEventListener('click', submitChatMessage)
    }
    ctx.syncJobVoiceControls = bindVoiceRecorderDom(wrapper, ctx.voiceRecorder, {
      disabled: Boolean(job.conversationEnded)
    })
    if (chatInputEl) {
      chatInputEl.addEventListener('input', () => {
        const currentJob = ctx.findJob()
        if (!currentJob) return
        if (localFirst.setConversationDraft(currentJob, chatInputEl.value)) {
          ctx.scheduleJobDraftSave()
        }
      })
      chatInputEl.addEventListener('blur', (e) => {
        if (e?.relatedTarget?.id === 'btn-send-chat') return
        const hadPending =
          typeof ctx.hasPendingJobDraftSave === 'function'
            ? ctx.hasPendingJobDraftSave()
            : Boolean(ctx.jobDraftSaveTimer)
        if (typeof ctx.cancelScheduledJobDraftSave === 'function') {
          ctx.cancelScheduledJobDraftSave()
        } else if (ctx.jobDraftSaveTimer) {
          clearTimeout(ctx.jobDraftSaveTimer)
          ctx.jobDraftSaveTimer = null
        }
        const changed = ctx.persistJobChatDraft({ save: false })
        if (changed || hadPending) localFirst.saveState(true, { silent: true })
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
          .finally(() => ctx.render())
        ctx.setupChatSubscription(job)
        ctx.render()
      })
    }
}

export function bindServiceRowContextMenus(container, job, ctx) {
  if (!container || !ctx?.serviceContextMenu) return
  container.querySelectorAll('.services-table tbody tr.service-row-editable').forEach((row) => {
    const idx = parseInt(row.getAttribute('data-service-index'), 10)
    if (!Number.isFinite(idx)) return
    ctx.serviceContextMenu.bindRow(row, {
      key: idx,
      pressingClass: 'service-row-pressing',
      menuOpenClass: 'service-row-menu-open',
      getMenuConfig: () => {
        const currentJob = ctx.findJob() || job
        if (!currentJob || localFirst.isJobWorkLocked(currentJob)) return null
        const srv = Array.isArray(currentJob.services) ? currentJob.services[idx] : null
        if (!srv) return null
        const isLabour = srv.type === 'labour'
        const srvTitle = String(srv.title || '').trim()
        const normalizedTitle = srvTitle.toLowerCase()
        const partState = derivePartStates(currentJob).find(
          (state) =>
            (srv.partId && state.partId === srv.partId) ||
            String(state.title || '').trim().toLowerCase() === normalizedTitle
        )
        const alreadyAwaiting = Boolean(partState) && partState.status !== 'arrived'
        const alreadyArrived = Boolean(partState) && partState.status === 'arrived'
        const actions = []
        if (!isLabour) {
          actions.push(
            alreadyAwaiting
              ? {
                  label: 'Already waiting for this part',
                  testId: 'service-context-already-waiting',
                  disabled: true
                }
              : alreadyArrived
                ? {
                    label: 'Already arrived',
                    testId: 'service-context-already-arrived',
                    disabled: true
                  }
                : {
                    label: 'Waiting for this part',
                    testId: 'service-context-awaiting',
                    attrs: { 'data-await-part-index': idx },
                    onClick: async () => {
                      const runAwaiting = async () => {
                        const latestJob = ctx.findJob() || job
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
                        const awaited = localFirst.getJobAwaitingParts(latestJob)
                        const allOrdered =
                          awaited.length > 0 && awaited.every((p) => p.status === 'ordered')
                        if (allOrdered && getStatus(latestJob) !== 'AwaitingParts') {
                          await localFirst.updateJobStatus(
                            latestJob.id,
                            'AwaitingParts',
                            `Waiting for: ${title}`
                          )
                        }
                      }
                      if (typeof ctx.runWithInPlacePatch === 'function') {
                        await ctx.runWithInPlacePatch(runAwaiting, () => ctx.patchPartsSection())
                      } else {
                        await runAwaiting()
                        ctx.render()
                      }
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
            const latestJob = ctx.findJob() || job
            if (!latestJob || localFirst.isJobWorkLocked(latestJob)) return
            if (Array.isArray(latestJob.services) && idx >= 0 && idx < latestJob.services.length) {
              latestJob.services.splice(idx, 1)
              if (typeof ctx.runSyncWithInPlacePatch === 'function') {
                ctx.runSyncWithInPlacePatch(
                  () => localFirst.saveJob(latestJob),
                  () => ctx.patchPartsSection()
                )
              } else if (typeof ctx.runWithInPlacePatch === 'function') {
                ctx.runWithInPlacePatch(
                  () => localFirst.saveJob(latestJob),
                  () => ctx.patchPartsSection()
                )
              } else {
                localFirst.saveJob(latestJob)
                ctx.render()
              }
            }
          }
        }
      }
    })
  })
}
