import localFirst, { STATUSES, getStatus, statusHashToMs } from '../../localFirst.js'
import {
  escapeAttr,
  escapeHtml,
  calcPrice,
  preserveEmulatorQuery
} from '../viewUtils.js'
import { renderProfileConflictCardHtml } from '../../conflictPrompt.js'
import { renderOptionalDashboardBannersHtml } from './RoleExtrasPanel.js'
import { renderPendingBookingsSectionHtml } from './PendingBookingsPanel.js'
import { getIntlLocale, t } from '../../i18n/index.js'
import { formatShortDayMonth } from '../utils/dateFormat.js'

function formatTodoDate(hash) {
  const ms = statusHashToMs(hash)
  if (!ms) return ''
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return ''
  const sameYear = d.getFullYear() === new Date().getFullYear()
  try {
    return formatShortDayMonth(d, getIntlLocale(), !sameYear)
  } catch {
    return d.toISOString().slice(0, 10)
  }
}

export function renderJobsListInnerHtml({
  app,
  bikeById,
  customerIndex = null,
  filedSearchMatchesCount = 0,
  filteredChatMatches = [],
  filteredCustomers = [],
  filteredJobs = [],
  filteredParts = [],
  filteredPendingJobs = [],
  includeFiledInSearch = false,
  isCustomer,
  isShop,
  partsCatPath,
  richSearchCards = null,
  role,
  searchQuery,
  showPendingSection,
  statusFilter,
  visibleJobsLimit
}) {
  return `
        ${
          showPendingSection
            ? renderPendingBookingsSectionHtml({
                pendingJobs: filteredPendingJobs,
                bikeById,
                app
              })
            : ''
        }
        ${
          filteredJobs.length === 0 &&
          !showPendingSection &&
          !(searchQuery.trim() && filteredCustomers.length > 0) &&
          !(searchQuery.trim() && filteredParts.length > 0) &&
          !(searchQuery.trim() && filteredChatMatches.length > 0)
            ? `
          <div class="card edit-card empty-jobs-card">
            <div class="card-text">
              <p>${escapeHtml(
                statusFilter === 'PendingApproval'
                  ? t('jobs.empty_pending')
                  : isCustomer
                    ? t('jobs.empty_customer')
                    : t('jobs.empty_shop')
              )}</p>
              <p class="panel-hint">
                ${escapeHtml(
                  isShop
                    ? t('jobs.empty_hint_shop')
                    : t('jobs.empty_hint_customer')
                )}
              </p>
            </div>
          </div>
        `
            : filteredJobs
                .slice(0, visibleJobsLimit)
                .map((job) => {
                  const st = getStatus(job)
                  const linkedBike = job.bike ? bikeById.get(job.bike) || null : null
                  const bikeColor =
                    linkedBike?.color || job.colorTheme || job.theBike?.color || '#33B679'
                  const isPlaceholderWalkInBike = Boolean(
                    linkedBike && linkedBike.make === 'Walk-in' && linkedBike.model === 'Bike'
                  )
                  const bikeTitle =
                    linkedBike && !isPlaceholderWalkInBike
                      ? `${linkedBike.make || ''} ${linkedBike.model || ''}`.trim()
                      : job.theBike &&
                          !(job.theBike.make === 'Walk-in' && job.theBike.model === 'Bike') &&
                          (job.theBike.make || job.theBike.model)
                        ? `${job.theBike.make || ''} ${job.theBike.model || ''}`.trim()
                        : job.name
                  const isWalkInNeedsDetails = Boolean(
                    !isCustomer && job.booking?.walkInCheckIn && job.booking?.needsShopDetails
                  )

                  const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
                  const allowedCardStatuses = STATUSES.filter(
                    (s) => s === st || localFirst.canUpdateJobStatusTo(job, s, role)
                  )
                  const todoDateLabel = job.ToDo ? formatTodoDate(job.ToDo) : ''
                  const jobHref = preserveEmulatorQuery(`/job/${job.id}`)

                  return `
                    <article
                      class="card edit-card job-card job-card-minimal"
                      data-job-id="${job.id}"
                      data-job-href="${escapeAttr(jobHref)}"
                      tabindex="0"
                      style="border-left: 5px solid ${escapeAttr(bikeColor)};"
                    >
                      <div class="job-card-header">
                        <div class="job-status-Wrap">
                          ${
                            !isReadOnly && isShop && allowedCardStatuses.length > 1
                              ? `
                            <select class="form-select status-select" data-action="change-status" data-job-id="${job.id}">
                              ${allowedCardStatuses
                                .map(
                                  (s) =>
                                    `<option value="${s}" ${s === st ? 'selected' : ''}>${escapeHtml(t(`status.${s}`, {}, s))}</option>`
                                )
                                .join('')}
                            </select>
                          `
                              : `<span class="status-pill status-${st}">${escapeHtml(t(`status.${st}`, {}, st))}</span>`
                          }
                        </div>
                        <div class="job-card-main">
                          <a
                            href="/job/${job.id}"
                            class="bike-color-pill job-card-title-link"
                            style="background:${escapeAttr(bikeColor)};color:${
                              app && app.fg ? app.fg(bikeColor) : '#fff'
                            }"
                          >
                            ${escapeAttr(bikeTitle)}
                          </a>
                          ${
                            isWalkInNeedsDetails
                              ? `<span class="walkin-badge" data-testid="walkin-needs-details-badge">&#128690; ${escapeHtml(t('jobs.walkin_fill_out'))}</span>`
                              : ''
                          }
                          ${
                            job.customer?.name
                              ? `<span class="job-customer-name">${escapeAttr(job.customer.name)}</span>`
                              : ''
                          }
                          ${
                            todoDateLabel
                              ? `<span class="job-todo-date" data-testid="job-todo-date">${escapeAttr(todoDateLabel)}</span>`
                              : ''
                          }
                          <span class="job-card-total">${calcPrice(job.services, app)}</span>
                        </div>
                      </div>
                    </article>
                  `
                })
                .join('')
        }
        ${
          filteredJobs.length > visibleJobsLimit
            ? `<div style="text-align: center; margin-top: 10px;">
                <button type="button" id="btn-show-more-jobs" data-testid="btn-show-more-jobs" class="btn btn-secondary">
                  ${escapeHtml(t('jobs.show_more_jobs', { remaining: filteredJobs.length - visibleJobsLimit }))}
                </button>
              </div>`
            : ''
        }
        ${
          searchQuery.trim() &&
          (filteredCustomers.length > 0 ||
            filteredParts.length > 0 ||
            filteredChatMatches.length > 0)
            ? richSearchCards
              ? [
                  richSearchCards.renderRichCustomerSearchResultsHtml({
                    filteredCustomers,
                    searchQuery,
                    bikesByCustomerId: customerIndex?.bikesByCustomerId || null,
                    jobsByCustomerId: customerIndex?.jobsByCustomerId || null
                  }),
                  richSearchCards.renderRichPartsSearchResultsHtml({
                    filteredParts,
                    searchQuery,
                    partsCatPath,
                    app
                  }),
                  richSearchCards.renderRichChatSearchResultsHtml({
                    filteredChatMatches,
                    searchQuery
                  })
                ].join('')
              : `
          <div class="card edit-card" data-testid="search-results-loading">
            <div class="card-text">
              <p class="panel-hint" style="margin:0;">${escapeHtml(t('jobs.loading_search_matches'))}</p>
            </div>
          </div>
        `
            : ''
        }
        ${
          isShop && searchQuery.trim() && !includeFiledInSearch && filedSearchMatchesCount > 0
            ? `<div style="text-align: center; margin-top: 10px;">
                <button
                  type="button"
                  id="btn-include-filed-search"
                  data-testid="btn-include-filed-search"
                  class="btn btn-secondary"
                >
                  ${escapeHtml(t('jobs.show_more_archived', { count: filedSearchMatchesCount }))}
                </button>
              </div>`
            : ''
        }
  `
}

export function renderJobsDashboardHtml({
  backupBannerDismissed, isCustomer, isShop, isShowingJobsList,
  pendingNotificationPromptJob, role, searchQuery, statusBannerMsg,
  statusBannerType, activeDeskCheckInToken, activeShareModalJobId, allBikes,
  allCustomers, allJobsAll, app, bikeById,
  customerDrillPath, customerIndex, customerSearchQuery, deskCheckInKeyReady,
  deskCheckInPrintPlacard, displayName, editingBikeId, editingCustomerId,
  editingPartId, editingShopPageId, expandedBikeHistoryId, expandedCustomerId,
  filedSearchMatchesCount = 0, filteredChatMatches = [], filteredCustomers, filteredJobs, filteredParts = [], filteredPendingJobs, historyCountByBikeId, includeFiledInSearch = false, isBikesCollapsed,
  jobsByBikeId, partsCatPath, partsCatalogue, partsSearchQuery, richSearchCards = null,
  sectionModules = {},
  shareModalPrintMode, showAddBikeForm, showAddCustomerForm, showCustomersPanel,
  showDeskCheckInModal, showImportForm, showPartsCatalogue, showPendingSection,
  showShopPages, statusFilter, visibleBikesLimit, visibleJobsLimit
}) {
  const jobsHeaderContent = `
        ${
          isCustomer || localFirst.getRelevantNotifications().some((n) => n.dismissed)
            ? `
        <div class="jobs-header-top">
          <div class="jobs-header-actions">
            <a href="/notifications" class="btn btn-secondary btn-sm" data-testid="nav-notifications-link">&#128276; ${escapeHtml(t('jobs.notifications_btn'))}</a>
          </div>
        </div>
        `
            : ''
        }

        ${
          statusBannerMsg
            ? `<div class="status-banner status-banner-${statusBannerType}" data-testid="status-banner">
                <span>${escapeHtml(statusBannerMsg)}</span>
                <button type="button" id="btn-dismiss-banner" class="btn btn-text btn-sm">&times;</button>
              </div>`
            : ''
        }
        ${
          isCustomer &&
          pendingNotificationPromptJob &&
          !localFirst.isNotificationDismissed('browser_notif_optin')
            ? `<div class="card edit-card notification-optin-card" data-testid="notification-optin-prompt" role="region" aria-label="${escapeAttr(t('jobs.notif_optin_region'))}">
                <div class="notification-optin-card-row">
                  <div>
                    <strong>&#128276; ${escapeHtml(t('jobs.notif_optin_title'))}</strong>
                    <div class="panel-hint" style="margin: 4px 0 0;">
                      ${
                        pendingNotificationPromptJob.denied
                          ? escapeHtml(t('jobs.notif_optin_denied'))
                          : escapeHtml(t('jobs.notif_optin_prompt', { jobName: pendingNotificationPromptJob.name }))
                      }
                    </div>
                  </div>
                  <div class="role-toggle-row">
                    ${
                      pendingNotificationPromptJob.denied
                        ? `<a href="/notifications${pendingNotificationPromptJob.id ? `?job=${encodeURIComponent(pendingNotificationPromptJob.id)}` : ''}" class="btn btn-secondary btn-sm" id="btn-open-notification-settings" data-testid="btn-open-notification-settings">${escapeHtml(t('jobs.notif_settings_btn'))}</a>`
                        : `<button type="button" id="btn-enable-ready-notifications" data-testid="btn-enable-ready-notifications" class="btn btn-primary btn-sm">&#128276; ${escapeHtml(t('jobs.notif_yes_alert'))}</button>`
                    }
                    <button type="button" id="btn-dismiss-notif-prompt" data-testid="btn-dismiss-notif-prompt" class="btn btn-text btn-sm">${escapeHtml(t('jobs.notif_no_thanks'))}</button>
                  </div>
                </div>
              </div>`
            : ''
        }
        ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}

        ${
          isCustomer
            ? (() => {
                const decidedJobs = localFirst.getVisibleJobsForRole('customer').filter(
                  (j) =>
                    j &&
                    j.booking &&
                    !j.booking.selfBooked &&
                    (j.booking.status === 'accepted' ||
                      j.booking.status === 'rejected' ||
                      j.booking.status === 'cancelled') &&
                    !localFirst.isNotificationDismissed(
                      localFirst.getBookingDecisionNotificationId(j)
                    )
                )
                if (decidedJobs.length === 0) return ''
                return decidedJobs
                  .map((j) => {
                    const b = j.booking
                    const notifId = localFirst.getBookingDecisionNotificationId(j)
                    const shopLbl = b.shopName || j.shopName || t('common.bike_shop')
                    if (b.status === 'accepted') {
                      const confirmed = b.shopConfirmedTime
                        ? ` ${escapeHtml(t('jobs.booking_confirmed_time', { time: b.shopConfirmedTime }))}`
                        : ''
                      const requested = b.customerDropOffTime
                        ? ` ${escapeHtml(t('jobs.booking_requested_time', { time: b.customerDropOffTime }))}`
                        : ''
                      const heading = b.rescheduledAt
                        ? t('jobs.booking_rescheduled')
                        : b.instantBooked
                          ? t('jobs.booking_confirmed_instant')
                          : t('jobs.booking_accepted')
                      return `
                        <div class="status-banner status-banner-success" data-testid="booking-decision-alert" data-booking-status="accepted" data-job-id="${escapeAttr(j.id)}">
                          <span>&#9989; <strong>${escapeHtml(heading)}</strong> ${escapeHtml(t('jobs.booking_by_for', { shop: shopLbl, jobName: j.name }))}${confirmed}${requested}</span>
                          <div class="role-toggle-row">
                            <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">${escapeHtml(t('jobs.view_job'))}</a>
                            <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(notifId)}" data-testid="btn-dismiss-booking-alert" aria-label="${escapeAttr(t('jobs.dismiss_notification'))}">&times;</button>
                          </div>
                        </div>
                      `
                    }
                    if (b.status === 'cancelled') {
                      return `
                        <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="cancelled" data-job-id="${escapeAttr(j.id)}">
                          <span>&#10060; <strong>${escapeHtml(t('jobs.booking_cancelled'))}</strong> ${escapeHtml(t('jobs.booking_reason_by_for', { shop: shopLbl, jobName: j.name, reason: b.cancellationReason || b.rejectionReason || t('jobs.no_reason_provided') }))}</span>
                          <div class="role-toggle-row">
                            <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">${escapeHtml(t('jobs.view_job'))}</a>
                            <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(notifId)}" data-testid="btn-dismiss-booking-alert" aria-label="${escapeAttr(t('jobs.dismiss_notification'))}">&times;</button>
                          </div>
                        </div>
                      `
                    }
                    return `
                      <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="rejected" data-job-id="${escapeAttr(j.id)}">
                        <span>&#10060; <strong>${escapeHtml(t('jobs.booking_rejected'))}</strong> ${escapeHtml(t('jobs.booking_reason_by_for', { shop: shopLbl, jobName: j.name, reason: b.rejectionReason || t('jobs.no_reason_provided') }))}</span>
                        <div class="role-toggle-row">
                          <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">${escapeHtml(t('jobs.view_job'))}</a>
                          <button type="button" class="btn btn-text btn-sm" data-action="dismiss-notification" data-notification-id="${escapeAttr(notifId)}" data-testid="btn-dismiss-booking-alert" aria-label="${escapeAttr(t('jobs.dismiss_notification'))}">&times;</button>
                        </div>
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
                if (readiness.listedOnMap || localFirst.isNotificationDismissed('map_listing_notice')) {
                  return ''
                }
                return `
                  <div class="status-banner status-banner-info" data-testid="map-listing-notice" style="flex-direction: column; align-items: flex-start; gap: 6px;">
                    <div style="display: flex; justify-content: space-between; align-items: flex-start; gap: 8px; width: 100%;">
                      <div>
                        <strong>${escapeHtml(t('jobs.map_notice_heading'))}</strong> ${escapeHtml(t('jobs.map_notice_body'))}
                      </div>
                      <button type="button" id="btn-dismiss-map-notice" data-testid="btn-dismiss-map-notice" class="btn btn-text btn-sm" aria-label="${escapeAttr(t('jobs.dismiss_notification'))}">&times;</button>
                    </div>
                    <div class="role-toggle-row" style="flex-wrap: wrap; gap: 6px; font-size: 0.85rem;">
                      <span>${readiness.hasLocation ? '✓' : '○'} ${escapeHtml(t('common.location'))} ${readiness.hasLocation ? `(${escapeAttr(readiness.geohash)})` : `(<a href="/profile">${escapeHtml(t('jobs.map_notice_set'))}</a>)`}</span>
                      <span>${readiness.hasOpeningHours ? '✓' : '○'} ${escapeHtml(t('jobs.map_notice_opening_hours'))} ${readiness.hasOpeningHours ? '' : `(<a href="/profile">${escapeHtml(t('jobs.map_notice_set'))}</a>)`}</span>
                      <span>${readiness.hasPublicParts ? '✓' : '○'} ${escapeHtml(t('jobs.map_notice_customer_menu', { count: readiness.publicPartsCount }))}</span>
                      <span>${readiness.publishedToCloud ? '✓' : '○'} ${escapeHtml(t('jobs.map_notice_synced'))}</span>
                      <button
                        type="button"
                        id="btn-banner-publish-public"
                        data-testid="btn-banner-publish-public"
                        class="btn btn-secondary btn-sm"
                      >
                        ${escapeHtml(t('jobs.map_notice_sync_btn'))}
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
            const hasCloudSync = Boolean(localFirst.isCloudSyncConfigured())
            const hasRecentBackup =
              typeof localStorage !== 'undefined' &&
              Boolean(localStorage.getItem('bikefix_last_backup_at'))
            if (
              !isCustomer &&
              hasLocalData &&
              !hasCloudSync &&
              !hasRecentBackup &&
              !backupBannerDismissed &&
              !localFirst.isNotificationDismissed('data_safety_banner')
            ) {
              return `
                <div class="status-banner status-banner-info" data-testid="data-safety-banner">
                  <span>&#9888;&#65039; ${escapeHtml(t('jobs.data_safety_banner'))}</span>
                  <div class="role-toggle-row">
                    <a href="/sync" class="btn btn-secondary btn-sm">${escapeHtml(t('jobs.enable_sync'))}</a>
                    <button type="button" id="btn-quick-export-backup" data-testid="btn-quick-export-backup" class="btn btn-secondary btn-sm">${escapeHtml(t('jobs.export_backup'))}</button>
                    <button type="button" id="btn-dismiss-safety-banner" class="btn btn-text btn-sm">&times;</button>
                  </div>
                </div>
              `
            }
            return ''
          })()
        }

        ${renderOptionalDashboardBannersHtml({
          isCustomer,
          featureOptions: localFirst.getFeatureOptions(),
          preserveUrl: preserveEmulatorQuery
        })}

        ${
          isShowingJobsList && isShop
            ? `
          <div class="jobs-filters" data-testid="shop-jobs-filter-bar">
            <input
              type="search"
              id="jobs-search-input"
              class="jobs-search-input"
              placeholder="${escapeAttr(t('jobs.search_placeholder'))}"
              value="${searchQuery.replace(/"/g, '&quot;')}"
            />
          </div>
        `
            : ''
        }
    `.trim()

  return `
      ${
        jobsHeaderContent
          ? `<div class="jobs-header card${showDeskCheckInModal ? ' no-print' : ''}">${jobsHeaderContent}</div>`
          : ''
      }

      ${
        showDeskCheckInModal && !isShop
          ? `
        <div class="card edit-card jobs-panel" data-testid="route-role-notice">
          <div class="card-title">
            <h2>${escapeHtml(t('onboarding.desk_qr'))}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              ${escapeHtml(t('jobs.desk_qr_role_notice'))}
            </p>
            <div class="role-toggle-row">
              <button type="button" class="btn btn-primary btn-sm" data-action="open-role-switcher">${escapeHtml(t('onboarding.switch_role'))}</button>
              <a href="/jobs" class="btn btn-secondary btn-sm" data-history-back>${escapeHtml(t('jobs.back_to_jobs'))}</a>
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        showDeskCheckInModal && isShop
          ? sectionModules.deskCheckIn
            ? sectionModules.deskCheckIn.renderDeskCheckInModalHtml({
                open: true,
                printPlacard: deskCheckInPrintPlacard,
                ready: deskCheckInKeyReady,
                deskToken: activeDeskCheckInToken
              })
            : `<div class="card edit-card jobs-panel" data-testid="jobs-section-loading"><p class="panel-hint" style="margin:0;">Loading&hellip;</p></div>`
          : ''
      }

      ${
        showShopPages && !isShop
          ? `
        <div class="card edit-card jobs-panel" data-testid="route-role-notice">
          <div class="card-title">
            <h2>${escapeHtml(t('jobs.shop_pages_title'))}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              ${escapeHtml(t('jobs.shop_pages_role_notice'))}
            </p>
            <div class="role-toggle-row">
              <button type="button" class="btn btn-primary btn-sm" data-action="open-role-switcher">${escapeHtml(t('onboarding.switch_role'))}</button>
              <a href="/jobs" class="btn btn-secondary btn-sm" data-history-back>${escapeHtml(t('jobs.back_to_jobs'))}</a>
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
            <h2>${escapeHtml(t('jobs.parts_catalogue_title'))}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              ${escapeHtml(t('jobs.parts_catalogue_rider_notice'))}
            </p>
            <div class="role-toggle-row">
              <a href="/jobs/new" class="btn btn-primary btn-sm">${escapeHtml(t('jobs.book_repair_job'))}</a>
              <a href="/jobs" class="btn btn-secondary btn-sm" data-history-back>${escapeHtml(t('jobs.back_to_jobs'))}</a>
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        showShopPages && isShop
          ? sectionModules.pagesManager
            ? sectionModules.pagesManager.renderShopPagesPanelHtml({ displayName, editingShopPageId })
            : `<div class="card edit-card jobs-panel" data-testid="jobs-section-loading"><p class="panel-hint" style="margin:0;">Loading&hellip;</p></div>`
          : ''
      }

      ${
        showPartsCatalogue && !isCustomer
          ? sectionModules.partsCatalogue
            ? sectionModules.partsCatalogue.renderPartsCatalogueHtml({
                partsCatalogue,
                shopOwnerName: displayName,
                app,
                editingPartId,
                partsSearchQuery,
                partsCatPath
              })
            : `<div class="card edit-card jobs-panel" data-testid="jobs-section-loading"><p class="panel-hint" style="margin:0;">Loading&hellip;</p></div>`
          : ''
      }

      ${
        showCustomersPanel && isShop
          ? sectionModules.customersPanel
            ? sectionModules.customersPanel.renderCustomersPanelHtml({
                customers: allCustomers,
                customerSearchQuery,
                showAddCustomerForm,
                editingCustomerId,
                expandedCustomerId,
                customerDrillPath,
                customerIndex,
                totalLinkedBikes: allBikes.length,
                totalJobs: allJobsAll.length
              })
            : `<div class="card edit-card jobs-panel" data-testid="jobs-section-loading"><p class="panel-hint" style="margin:0;">Loading&hellip;</p></div>`
          : ''
      }

      ${
        showImportForm
          ? `
        <div class="card edit-card jobs-panel" data-testid="import-shared-job-panel">
          <div class="card-title">
            <h2>${escapeHtml(isCustomer ? t('jobs.import_title_customer') : t('jobs.import_title_shop'))}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint">
              ${escapeHtml(t('jobs.import_hint'))}
            </p>
            <label class="form-field">
              <span>${escapeHtml(t('jobs.import_link_label'))}</span>
              <input type="text" id="import-share-link" placeholder="${escapeAttr(t('jobs.import_link_placeholder'))}" />
            </label>
            <label class="form-field">
              <span>${escapeHtml(t('jobs.import_key_label'))}</span>
              <input type="text" id="import-share-pwd" placeholder="${escapeAttr(t('jobs.import_key_placeholder'))}" />
            </label>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-import" class="btn btn-secondary">${escapeHtml(t('common.cancel'))}</button>
            <button type="button" id="btn-confirm-import" class="btn btn-primary">${escapeHtml(t('jobs.import_confirm'))}</button>
          </div>
        </div>
      `
          : ''
      }

      ${
        isShowingJobsList
          ? `
      <div class="jobs-list" data-testid="jobs-list">
        ${renderJobsListInnerHtml({
          app,
          bikeById,
          filedSearchMatchesCount,
          filteredChatMatches,
          filteredCustomers,
          filteredJobs,
          filteredParts,
          filteredPendingJobs,
          includeFiledInSearch,
          isCustomer,
          isShop,
          partsCatPath,
          richSearchCards,
          role,
          searchQuery,
          showPendingSection,
          statusFilter,
          visibleJobsLimit
        })}
      </div>
      `
          : ''
      }

      ${
        isShowingJobsList && isCustomer && sectionModules.bikesPanel
          ? sectionModules.bikesPanel.renderBikesListSectionHtml({
              allBikes,
              expandedBikeHistoryId,
              editingBikeId,
              isShop,
              app,
              jobsByBikeId,
              historyCountByBikeId,
              bikesCollapsed: isBikesCollapsed,
              visibleBikesLimit,
              isCustomer,
              showAddBikeForm
            })
          : ''
      }

      ${isShowingJobsList && isCustomer && showAddBikeForm && sectionModules.bikesPanel ? sectionModules.bikesPanel.renderAddBikePanelHtml({ isCustomer, displayName }) : ''}

      ${
        activeShareModalJobId && sectionModules.shareModal
          ? sectionModules.shareModal.renderShareModalHtml(activeShareModalJobId, {
              printMode: shareModalPrintMode,
              app
            })
          : ''
      }
    `
}
