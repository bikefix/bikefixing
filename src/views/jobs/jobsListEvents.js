import localFirst from '../../localFirst.js'
import { bindAwaitingPartsEvents } from './AwaitingPartsPanel.js'
import { bindDeskCheckInModalEvents, rotateActiveDeskToken } from './DeskCheckInModal.js'
import { bindShareModalEvents } from './ShareModal.js'

export function bindJobsListEvents(wrapper, ctx) {
    const searchInput = wrapper.querySelector('#jobs-search-input')
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        ctx.searchQuery = e.target.value
        ctx.render()
        const refocused = wrapper.querySelector('#jobs-search-input')
        if (refocused) {
          refocused.focus()
          refocused.setSelectionRange(ctx.searchQuery.length, ctx.searchQuery.length)
        }
      })
    }

    wrapper.querySelectorAll('[data-action="change-status"]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const jobId = sel.getAttribute('data-job-id')
        const nextSt = sel.value
        if (nextSt === 'Ready' && localFirst.state.role !== 'customer') {
          ctx.pendingReadyJobId = jobId
          ctx.showReadyMessageModal = true
          ctx.render()
          return
        }
        localFirst.updateJobStatus(jobId, nextSt)
      })
    })

    bindAwaitingPartsEvents(wrapper, { onChanged: () => ctx.render() })

    bindDeskCheckInModalEvents(wrapper, {
      onClose: () => {
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.syncRouteUrl('/jobs')
        ctx.render()
      },
      onTogglePrintPlacard: (val) => {
        ctx.deskCheckInPrintPlacard = Boolean(val)
        ctx.render()
      },
      onRotateToken: () => {
        ctx.activeDeskCheckInToken = rotateActiveDeskToken(ctx.activeDeskCheckInToken)
        ctx.deskCheckInPrintPlacard = false
        ctx.render()
      }
    })

    bindShareModalEvents(wrapper, {
      getActiveShareModalJobId: () => ctx.activeShareModalJobId,
      onClose: () => {
        ctx.activeShareModalJobId = null
        ctx.shareModalPrintMode = null
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.render()
      },
      onSetPrintMode: (mode) => {
        ctx.shareModalPrintMode = mode || null
        ctx.render()
      }
    })
}
