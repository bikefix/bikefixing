import localFirst from '../../localFirst.js'
import { navigateApp, triggerFileDownload } from '../viewUtils.js'
import { bindPendingBookingsEvents } from './PendingBookingsPanel.js'
import { getLoadedJobsSection } from './jobsSectionLoaders.js'

export function bindJobsDashboardEvents(wrapper, ctx) {
    const dismissBtn = wrapper.querySelector('#btn-dismiss-banner')
    if (dismissBtn) {
      dismissBtn.addEventListener('click', () => {
        ctx.statusBannerMsg = ''
        ctx.render()
      })
    }

    wrapper
      .querySelector('#btn-enable-ready-notifications')
      ?.addEventListener('click', async () => {
        const nextPerm = await localFirst.requestBrowserNotificationPermission()
        if (nextPerm === 'granted') {
          const targetJob = ctx.pendingNotificationPromptJob
          ctx.pendingNotificationPromptJob = null
          ctx.navigateToNotificationsPage(targetJob)
          return
        }
        if (ctx.pendingNotificationPromptJob) {
          ctx.pendingNotificationPromptJob = {
            ...ctx.pendingNotificationPromptJob,
            denied: nextPerm === 'denied'
          }
        }
        ctx.render()
      })

    wrapper.querySelector('#btn-dismiss-notif-prompt')?.addEventListener('click', () => {
      localFirst.dismissNotification('browser_notif_optin')
      ctx.pendingNotificationPromptJob = null
      ctx.render()
    })

    const dismissSafetyBtn = wrapper.querySelector('#btn-dismiss-safety-banner')
    if (dismissSafetyBtn) {
      dismissSafetyBtn.addEventListener('click', () => {
        ctx.backupBannerDismissed = true
        localFirst.dismissNotification('data_safety_banner')
        ctx.render()
      })
    }

    wrapper.querySelector('#btn-dismiss-map-notice')?.addEventListener('click', () => {
      localFirst.dismissNotification('map_listing_notice')
      ctx.render()
    })

    wrapper.querySelector('#btn-banner-publish-public')?.addEventListener('click', () => {
      const preCheck = localFirst.getMapListingReadiness()
      localFirst.publishPublicShopShare().then((res) => {
        if (!res.syncedToCloud) {
          ctx.setBanner(
            res.syncError
              ? `Could not publish public shop listing: ${res.syncError}`
              : `Signed public bundle built locally, but could not sync to the cloud right now. Your shop will appear on the map once synced to the cloud.`,
            res.syncError ? 'error' : 'info'
          )
          return
        }
        if (res.readiness?.listedOnMap) {
          ctx.setBanner(
            `Synced "${res.shopName}" to the cloud (${res.publicParts.length} Customer Menu item(s), opening hours: ${res.openingHours}). Your shop is now eligible to appear on the public map!`,
            'success'
          )
        } else {
          const missing = (res.readiness?.missingItems || preCheck.missingItems).join(', ')
          ctx.setBanner(
            `Synced public data for "${res.shopName}", but your shop will not be listed on the map until you also add: ${missing}.`,
            'info'
          )
        }
      })
    })

    wrapper.querySelectorAll('[data-action="dismiss-notification"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const notifId = btn.getAttribute('data-notification-id')
        if (notifId) {
          localFirst.dismissNotification(notifId)
          ctx.render()
        }
      })
    })

    const quickExportBtn = wrapper.querySelector('#btn-quick-export-backup')
    if (quickExportBtn) {
      quickExportBtn.addEventListener('click', () => {
        const payload = localFirst.getPayloadFromState()
        import('../../core/backupCodec.js')
          .then(({ serializeBackupToJsonl }) => serializeBackupToJsonl(payload, { includeRS: true }))
          .then((jsonlStr) => {
            try {
              if (
                typeof Blob !== 'undefined' &&
                typeof URL !== 'undefined' &&
                typeof URL.createObjectURL === 'function'
              ) {
                triggerFileDownload(jsonlStr, `bikefix-backup-${localFirst.getTodayKey()}.jsonl`)
              }
            } catch {
              // ignore in headless/jsdom
            }
            try {
              localStorage.setItem('bikefix_last_backup_at', String(Date.now()))
            } catch {
              // ignore
            }
            ctx.setBanner('Exported JSONL backup!', 'success')
          })
          .catch(() => {
            ctx.setBanner('Could not export backup.', 'error')
          })
      })
    }

    wrapper.querySelectorAll('[data-action="open-role-switcher"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.showRoleSwitcher = true
        ctx.isInShopOwnerSetup = false
        ctx.render()
      })
    })

    const toggleCustomersBtn = wrapper.querySelector('#btn-toggle-customers')
    if (toggleCustomersBtn) {
      toggleCustomersBtn.addEventListener('click', () => {
        if (ctx.app && ctx.app.router && typeof ctx.app.router.push === 'function') {
          ctx.app.router.push('/customers')
          return
        }
        ctx.showCustomersPanel = !ctx.showCustomersPanel
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.showShopPages = false
        ctx.showPartsCatalogue = false
        ctx.showCreateForm = false
        ctx.showImportForm = false
        ctx.showAddBikeForm = false
        ctx.syncRouteUrl(ctx.showCustomersPanel ? '/customers' : '/jobs')
        ctx.render()
      })
    }

    bindPendingBookingsEvents(wrapper, { setBanner: ctx.setBanner })

    if (ctx.showCustomersPanel) {
      getLoadedJobsSection('customersPanel')?.bindCustomersPanelEvents(wrapper, {
      getCustomers: () => ctx.cachedCustomers,
      getCustomerIndex: () => ctx.cachedCustomerIndex,
      getCustomerSearchQuery: () => ctx.customerSearchQuery,
      setCustomerSearchQuery: (q) => {
        ctx.customerSearchQuery = q
      },
      getCustomerDrillPath: () => ctx.customerDrillPath,
      setCustomerDrillPath: (val) => {
        ctx.customerDrillPath = Array.isArray(val) ? val : []
      },
      getShowAddCustomerForm: () => ctx.showAddCustomerForm,
      setShowAddCustomerForm: (val) => {
        ctx.showAddCustomerForm = Boolean(val)
      },
      getEditingCustomerId: () => ctx.editingCustomerId,
      setEditingCustomerId: (id) => {
        ctx.editingCustomerId = id
      },
      getExpandedCustomerId: () => ctx.expandedCustomerId,
      setExpandedCustomerId: (id) => {
        ctx.expandedCustomerId = id
      },
      onBookInForCustomer: (customerId, bikeId = '') => {
        ctx.preselectedCustomerId = customerId
        const custBikes =
          ctx.cachedCustomerIndex?.bikesByCustomerId.get(customerId) ||
          localFirst.getBikesForCustomer(customerId)
        const resolvedBikeId = bikeId || (custBikes.length === 1 ? custBikes[0].id : '')
        ctx.preselectedBikeId = resolvedBikeId
        ctx.explicitNewBikeForCustomer = false
        const custObj =
          ctx.cachedCustomerIndex?.byId.get(customerId) || localFirst.getCustomer(customerId) || null
        const resolvedBike = resolvedBikeId
          ? custBikes.find((b) => b.id === resolvedBikeId) || localFirst.getBike(resolvedBikeId)
          : null
        ctx.prefillCustomerName = custObj?.name || resolvedBike?.customer?.name || ''
        ctx.prefillCustomerPhone =
          custObj?.phone || resolvedBike?.phone || resolvedBike?.customer?.phone || ''
        ctx.prefillCustomerEmail = custObj?.email || resolvedBike?.customer?.email || ''
        ctx.prefillMake = resolvedBike?.make || ''
        ctx.prefillModel = resolvedBike?.model || ''
        ctx.prefillBikeColor =
          resolvedBike?.color && resolvedBike.color.toLowerCase() !== '#33b679'
            ? resolvedBike.color
            : ''
        ctx.newJobCustomerSearchQuery = ''
        ctx.showCustomersPanel = false
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.showShopPages = false
        ctx.showPartsCatalogue = false
        ctx.showAddBikeForm = false
        ctx.showImportForm = false
        ctx.showCreateForm = true
        ctx.syncRouteUrl('/jobs/new')
        ctx.render()
      },
      setBanner: ctx.setBanner,
      render: ctx.render
    })
    }

    if (ctx.showShopPages) {
      getLoadedJobsSection('pagesManager')?.bindShopPagesEvents(wrapper, {
      app: ctx.app,
      getEditingShopPageId: () => ctx.editingShopPageId,
      setEditingShopPageId: (id) => {
        ctx.editingShopPageId = id
      },
      onClose: () => {
        ctx.showShopPages = false
        ctx.editingShopPageId = null
        ctx.syncRouteUrl('/jobs')
        ctx.render()
      },
      setBanner: ctx.setBanner,
      render: ctx.render
    })
    }

    const togglePartsBtn = wrapper.querySelector('#btn-toggle-parts-catalogue')
    if (togglePartsBtn) {
      togglePartsBtn.addEventListener('click', () => {
        ctx.showPartsCatalogue = !ctx.showPartsCatalogue
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.showCustomersPanel = false
        ctx.showShopPages = false
        ctx.showAddBikeForm = false
        ctx.showCreateForm = false
        ctx.showImportForm = false
        ctx.syncRouteUrl(ctx.showPartsCatalogue ? '/parts' : '/jobs')
        ctx.render()
      })
    }

    if (ctx.showPartsCatalogue) {
      getLoadedJobsSection('partsCatalogue')?.bindPartsCatalogueEvents(wrapper, {
      app: ctx.app,
      getEditingPartId: () => ctx.editingPartId,
      setEditingPartId: (id) => {
        ctx.editingPartId = id
      },
      getPartsSearchQuery: () => ctx.partsSearchQuery,
      setPartsSearchQuery: (q) => {
        ctx.partsSearchQuery = q
      },
      getPartsCatPath: () => ctx.partsCatPath,
      setPartsCatPath: (p) => {
        ctx.partsCatPath = p
      },
      onClose: () => {
        ctx.showPartsCatalogue = false
        ctx.partsCatPath = ''
        ctx.syncRouteUrl('/jobs')
        ctx.render()
      },
      setBanner: ctx.setBanner,
      render: ctx.render
    })
    }

    if (localFirst.state.role === 'customer') {
      getLoadedJobsSection('bikesPanel')?.bindBikesPanelEvents(wrapper, {
      getEditingBikeId: () => ctx.editingBikeId,
      setEditingBikeId: (id) => {
        ctx.editingBikeId = id
      },
      getExpandedBikeHistoryId: () => ctx.expandedBikeHistoryId,
      setExpandedBikeHistoryId: (id) => {
        ctx.expandedBikeHistoryId = id
      },
      setShowAddBikeForm: (val) => {
        ctx.showAddBikeForm = val
      },
      onToggleCollapsed: () => {
        const curCollapsed =
          ctx.bikesSectionCollapsed !== null
            ? ctx.bikesSectionCollapsed
            : (localFirst.state.bikes || []).length > 12
        ctx.bikesSectionCollapsed = !curCollapsed
        ctx.render()
      },
      onShowMoreBikes: () => {
        ctx.visibleBikesLimit += 24
        ctx.render()
      },
      setBanner: ctx.setBanner,
      render: ctx.render
    })
    }

    wrapper.querySelector('#btn-show-more-jobs')?.addEventListener('click', () => {
      ctx.visibleJobsLimit += 40
      if (typeof ctx.updateJobsListInPlace !== 'function' || !ctx.updateJobsListInPlace()) {
        ctx.render()
      }
    })

    wrapper.querySelectorAll('.job-card[data-job-href]').forEach((card) => {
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

    const toggleAddBikeBtn = wrapper.querySelector('#btn-toggle-add-bike')
    if (toggleAddBikeBtn) {
      toggleAddBikeBtn.addEventListener('click', () => {
        ctx.showAddBikeForm = !ctx.showAddBikeForm
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.showCreateForm = false
        ctx.showCustomersPanel = false
        ctx.showShopPages = false
        ctx.showImportForm = false
        ctx.showPartsCatalogue = false
        ctx.syncRouteUrl('/jobs')
        ctx.render()
      })
    }

    wrapper.querySelectorAll('[data-action="new-job-for-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        ctx.resetNewJobFormState({ clearHash: true })
        ctx.preselectedBikeId = btn.getAttribute('data-bike-id') || ''
        const pickedBike = ctx.preselectedBikeId ? localFirst.getBike(ctx.preselectedBikeId) : null
        ctx.preselectedCustomerId = pickedBike?.customerId || ''
        ctx.showCreateForm = true
        ctx.showDeskCheckInModal = false
        ctx.deskCheckInPrintPlacard = false
        ctx.showCustomersPanel = false
        ctx.showAddBikeForm = false
        ctx.showImportForm = false
        ctx.showPartsCatalogue = false
        ctx.syncRouteUrl('/jobs/new')
        ctx.render()
      })
    })

    wrapper.querySelectorAll('[data-action="filter-by-bike"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bId = btn.getAttribute('data-bike-id')
        ctx.bikeFilterId = ctx.bikeFilterId === bId ? '' : bId
        ctx.render()
      })
    })

    const clearBikeFilterBtn = wrapper.querySelector('#btn-clear-bike-filter')
    if (clearBikeFilterBtn) {
      clearBikeFilterBtn.addEventListener('click', () => {
        ctx.bikeFilterId = ''
        ctx.render()
      })
    }

}
