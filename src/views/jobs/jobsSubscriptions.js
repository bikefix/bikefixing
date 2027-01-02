import localFirst from '../../localFirst.js'
import { navigateApp } from '../viewUtils.js'
import { formatUserError } from '../../core/errorMessages.js'
import { rotateActiveDeskToken } from './deskCheckInToken.js'
import { t } from '../../i18n/index.js'
import { translateDefaultReason } from '../../i18n/automatedMessages.js'

export function bindJobsViewSubscriptions(wrapper, ctx, helpers) {
  const safeBackgroundRender = () => {
    if (ctx.isPointerActiveInWrapper) {
      ctx.pendingBackgroundRender = true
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
    const repainted = ctx.render({ onlyIfChanged: true })
    if (repainted === false) return
    draftValues.forEach((val, id) => {
      const escapedId =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function' ? CSS.escape(id) : id
      const nextEl = wrapper.querySelector(`#${escapedId}`)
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
      ctx.statusBannerMsg = t('auto.banner.new_message_job', {
        jobName: n.jobName,
        senderName: n.senderName,
        text: n.text
      })
      ctx.statusBannerType = 'info'
    }
    if (detail && detail.type === 'booking_decision_notification' && detail.booking) {
      const b = detail.booking
      if (b.status === 'accepted') {
        const rawTime = b.shopConfirmedTime || b.customerDropOffTime || 'Confirmed'
        ctx.statusBannerMsg = t('auto.banner.booking_accepted', {
          shopName: b.shopName || 'Bike Shop',
          time: rawTime === 'Confirmed' ? t('auto.reason.confirmed') : rawTime
        })
        ctx.statusBannerType = 'success'
      } else if (b.status === 'rejected') {
        ctx.statusBannerMsg = t('auto.banner.booking_rejected', {
          shopName: b.shopName || 'Bike Shop',
          reason: translateDefaultReason(b.rejectionReason || 'No reason given', 'auto.reason.no_reason_provided')
        })
        ctx.statusBannerType = 'error'
      }
      safeBackgroundRender()
      return
    }
    if (detail && detail.type === 'sync_error') {
      ctx.statusBannerMsg = detail.message || formatUserError(detail.error, { kind: 'channel' })
      ctx.statusBannerType = 'error'
      safeBackgroundRender()
      return
    }
    if (detail && detail.type === 'shop_verification' && ctx.showCreateForm) {
      const searchEl = wrapper.querySelector('#new-job-part-search')
      if (searchEl) searchEl.dispatchEvent(new Event('input', { bubbles: true }))
      return
    }
    const handleMatchedDeskClaim = (claimedJob) => {
      if (!claimedJob || !claimedJob.id) return false
      const claimedToken = String(claimedJob.booking?.deskToken || '').trim()
      if (!claimedToken) return false
      const wasActiveToken = Boolean(ctx.activeDeskCheckInToken && claimedToken === ctx.activeDeskCheckInToken)
      if (wasActiveToken) {
        ctx.activeDeskCheckInToken = rotateActiveDeskToken(claimedToken)
      }
      if (ctx.showDeskCheckInModal && wasActiveToken) {
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.render()
        if (navigateApp(ctx.app, `/jobs/${encodeURIComponent(claimedJob.id)}`)) {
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
      ctx.statusBannerMsg = incoming.booking?.walkInCheckIn
        ? `Walk-in check-in at desk: ${who} (${bikeLbl}) — click Fill Out to add bike details!`
        : `New booking request from ${who} (${bikeLbl}) — waiting in Pending Approval!`
      ctx.statusBannerType = incoming.booking?.walkInCheckIn ? 'success' : 'info'
      safeBackgroundRender()
      return
    }
    if (
      ctx.showDeskCheckInModal &&
      ctx.activeDeskCheckInToken &&
      detail &&
      (detail.type === 'multi_device_sync' || detail.type === 'apply')
    ) {
      const syncedClaim = (localFirst.state.jobs || []).find(
        (j) => j && j.booking?.deskToken === ctx.activeDeskCheckInToken
      )
      if (syncedClaim && handleMatchedDeskClaim(syncedClaim)) {
        return
      }
    }
    if (
      detail &&
      (detail.type === 'booking_request_sent' || detail.type === 'booking_request_queued')
    ) {
      if (!ctx.showCreateForm) {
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
      ctx.statusBannerMsg.includes('waiting in Pending Approval') &&
      localFirst.getPendingApprovalBookings().length === 0
    ) {
      ctx.statusBannerMsg = ''
    }
    const isTypingInPartsForm =
      ctx.showPartsCatalogue &&
      (Boolean(ctx.editingPartId) ||
        Boolean(wrapper.querySelector('#cat-part-title')?.value.trim()))
    const isTypingInCustomersForm =
      ctx.showCustomersPanel &&
      (ctx.showAddCustomerForm || Boolean(ctx.editingCustomerId) || Boolean(ctx.customerSearchQuery.trim()))
    if (ctx.showCreateForm && isSyncEvent && localFirst.isWorkshopStaffRole()) {
      const nextCustomers = localFirst.getCustomers()
      const hadPickerInput = Boolean(wrapper.querySelector('#new-job-customer-search'))
      if (!ctx.preselectedCustomerId && !hadPickerInput && nextCustomers.length > 0) {
        safeBackgroundRender()
        return
      }
      if (hadPickerInput && nextCustomers.length !== (ctx.cachedCustomers?.length || 0)) {
        ctx.cachedCustomers = nextCustomers
        ctx.cachedCustomerIndex = null
        if ((ctx.newJobCustomerSearchQuery || '').trim().length >= 2) {
          safeBackgroundRender()
          return
        }
      }
    }
    if (
      !ctx.showRoleSwitcher &&
      !ctx.isInShopOwnerSetup &&
      !ctx.showCreateForm &&
      !ctx.showImportForm &&
      !ctx.showAddBikeForm &&
      !ctx.showShopPages &&
      !ctx.activeShareModalJobId &&
      !ctx.showDeskCheckInModal &&
      !isTypingInCustomersForm &&
      (!ctx.showPartsCatalogue || (isSyncEvent && !isTypingInPartsForm))
    ) {
      safeBackgroundRender()
    }
  })

  helpers.ensurePublicShopsSubscription()
  helpers.ensureShopBookingInboxSubscription()

  return () => {
    ctx.destroyed = true
    if (typeof ctx.newJobFormCleanup === 'function') {
      ctx.newJobFormCleanup()
      ctx.newJobFormCleanup = null
    }
    if (typeof wrapper._partsCatalogueCleanup === 'function') {
      wrapper._partsCatalogueCleanup()
      wrapper._partsCatalogueCleanup = null
    }
    if (typeof wrapper._customersSearchCleanup === 'function') {
      wrapper._customersSearchCleanup()
      wrapper._customersSearchCleanup = null
    }
    if (typeof ctx.jobsSearchCleanup === 'function') {
      ctx.jobsSearchCleanup()
      ctx.jobsSearchCleanup = null
    }
    unsub()
    if (typeof ctx.unsubPublicShops === 'function') ctx.unsubPublicShops()
    if (ctx.pointerResetTimer) {
      clearTimeout(ctx.pointerResetTimer)
      ctx.pointerResetTimer = null
    }
    wrapper.removeEventListener('pointerdown', ctx.onPointerDownInWrapper, true)
    wrapper.removeEventListener('mousedown', ctx.onPointerDownInWrapper, true)
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerup', ctx.onPointerRelease, true)
      window.removeEventListener('mouseup', ctx.onPointerRelease, true)
      window.removeEventListener('pointercancel', ctx.onPointerRelease, true)
    }
  }
}
