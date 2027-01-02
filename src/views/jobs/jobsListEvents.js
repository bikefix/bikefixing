import localFirst from '../../localFirst.js'
import { bindPartPickerNavigation } from '../../partPicker.js'
import { navigateApp } from '../viewUtils.js'
import { bindAwaitingPartsEvents } from './AwaitingPartsPanel.js'
import { rotateActiveDeskToken } from './deskCheckInToken.js'
import { getLoadedJobsSection } from './jobsSectionLoaders.js'

export function bindJobsListCardEvents(scopeEl, ctx) {
    if (!scopeEl) return
    bindPartPickerNavigation(scopeEl, (nextCatPath) => {
      ctx.partsCatPath = nextCatPath || ''
      if (typeof ctx.updateJobsListInPlace === 'function') {
        ctx.updateJobsListInPlace()
      } else {
        ctx.render()
      }
    })
    scopeEl.querySelectorAll('[data-action="change-status"]').forEach((sel) => {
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

    scopeEl.querySelector('#btn-show-more-jobs')?.addEventListener('click', () => {
      ctx.visibleJobsLimit += 40
      if (typeof ctx.updateJobsListInPlace === 'function') {
        ctx.updateJobsListInPlace()
      } else {
        ctx.render()
      }
    })

    scopeEl.querySelector('#btn-include-filed-search')?.addEventListener('click', () => {
      ctx.includeFiledInSearch = true
      if (typeof ctx.updateJobsListInPlace === 'function') {
        ctx.updateJobsListInPlace()
      } else {
        ctx.render()
      }
    })

    scopeEl.querySelectorAll('.job-card[data-job-href]').forEach((card) => {
      const openCardJob = () => {
        const href = card.getAttribute('data-job-href')
        if (href) {
          navigateApp(ctx.app, href)
        }
      }
      card.addEventListener('click', (e) => {
        if (
          e.target?.closest?.('a, button, select, option, input, textarea, label, .bike-history-drawer')
        ) {
          return
        }
        const selectionText =
          typeof window !== 'undefined' && typeof window.getSelection === 'function'
            ? String(window.getSelection()?.toString() || '')
            : ''
        if (selectionText.trim().length > 0) return
        openCardJob()
      })
      card.addEventListener('keydown', (e) => {
        if (e.target !== card) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          openCardJob()
        }
      })
    })

    bindAwaitingPartsEvents(scopeEl, { onChanged: () => ctx.render() })
}

const JOBS_SEARCH_DEBOUNCE_MS = 100

export function bindJobsListEvents(wrapper, ctx) {
    if (typeof ctx.jobsSearchCleanup === 'function') {
      ctx.jobsSearchCleanup()
      ctx.jobsSearchCleanup = null
    }
    let searchDebounceTimer = null
    ctx.jobsSearchCleanup = () => {
      if (searchDebounceTimer !== null) {
        clearTimeout(searchDebounceTimer)
        searchDebounceTimer = null
      }
    }
    const searchInput = wrapper.querySelector('#jobs-search-input')
    if (searchInput) {
      searchInput.addEventListener('focus', () => {
        if (typeof ctx.preloadRichSearchCards === 'function') {
          ctx.preloadRichSearchCards()
        }
      })
      searchInput.addEventListener('input', (e) => {
        ctx.searchQuery = e.target.value
        ctx.partsCatPath = ''
        ctx.includeFiledInSearch = false
        if (searchDebounceTimer !== null) clearTimeout(searchDebounceTimer)
        searchDebounceTimer = setTimeout(() => {
          searchDebounceTimer = null
          if (ctx.destroyed) return
          if (typeof ctx.updateJobsListInPlace === 'function' && ctx.updateJobsListInPlace()) {
            return
          }
          ctx.render()
          const refocused = wrapper.querySelector('#jobs-search-input')
          if (refocused) {
            refocused.focus()
            refocused.setSelectionRange(ctx.searchQuery.length, ctx.searchQuery.length)
          }
        }, JOBS_SEARCH_DEBOUNCE_MS)
      })
    }

    const listEl = wrapper.querySelector('[data-testid="jobs-list"]')
    if (listEl) {
      bindPartPickerNavigation(listEl, (nextCatPath) => {
        ctx.partsCatPath = nextCatPath || ''
        if (typeof ctx.updateJobsListInPlace === 'function') {
          ctx.updateJobsListInPlace()
        } else {
          ctx.render()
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

    if (ctx.showDeskCheckInModal) {
      getLoadedJobsSection('deskCheckIn')?.bindDeskCheckInModalEvents(wrapper, {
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
    }

    if (ctx.activeShareModalJobId) {
      getLoadedJobsSection('shareModal')?.bindShareModalEvents(wrapper, {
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
}
