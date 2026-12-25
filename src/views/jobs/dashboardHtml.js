import localFirst, { STATUSES, getStatus, getJobPricingBreakdown } from '../../localFirst.js'
import {
  escapeAttr,
  escapeHtml,
  calcPrice,
  formatMoney,
  preserveEmulatorQuery
} from '../viewUtils.js'
import { renderProfileConflictCardHtml } from '../../conflictPrompt.js'
import { renderOptionalDashboardBannersHtml } from './RoleExtrasPanel.js'
import { getAwaitingPartsForJob, renderAwaitingPartsHtml } from './AwaitingPartsPanel.js'
import { renderAddBikePanelHtml, renderBikesListSectionHtml } from './BikesPanel.js'
import { renderCustomersPanelHtml } from './CustomersPanel.js'
import { renderDeskCheckInModalHtml } from './DeskCheckInModal.js'
import { renderPartsCatalogueHtml } from './PartsCataloguePanel.js'
import { renderPendingBookingsSectionHtml } from './PendingBookingsPanel.js'
import { renderShareModalHtml } from './ShareModal.js'
import { renderShopPagesPanelHtml } from './PagesManagerPanel.js'

export function renderJobsListInnerHtml({
  app,
  bikeById,
  filteredChatMatches = [],
  filteredCustomers = [],
  filteredJobs = [],
  filteredParts = [],
  filteredPendingJobs = [],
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
          partsCatPath
            ? `
          <div class="card edit-card category-header-card" style="margin-bottom: 12px;">
            <div class="card-title">
              <h2>Category: ${escapeHtml(partsCatPath)}</h2>
            </div>
          </div>
        `
            : ''
        }
        ${
          searchQuery.trim() && filteredCustomers.length > 0
            ? richSearchCards
              ? richSearchCards.renderRichCustomerSearchResultsHtml({
                  filteredCustomers,
                  searchQuery
                })
              : `
          <div class="card edit-card customer-search-results-card" data-testid="customer-search-results">
            <div class="card-title">
              <h2>👥 Customers matching "${escapeHtml(searchQuery)}"</h2>
            </div>
            <div class="card-text">
              <ul class="customer-search-list">
                ${filteredCustomers
                  .slice(0, 10)
                  .map(
                    (c) => `
                    <li class="customer-search-item">
                      <span>
                        <strong>${escapeHtml(c.name || 'Unnamed Customer')}</strong>
                        ${c.phone ? `<span class="panel-hint">&#128222; ${escapeHtml(c.phone)}</span>` : ''}
                        ${c.email ? `<span class="panel-hint">&#9993; ${escapeHtml(c.email)}</span>` : ''}
                      </span>
                      <a href="/customers?edit=${encodeURIComponent(c.id)}" class="btn btn-secondary btn-sm" data-testid="search-edit-customer-${escapeAttr(c.id)}">Edit</a>
                    </li>
                  `
                  )
                  .join('')}
              </ul>
            </div>
          </div>
        `
            : ''
        }
        ${
          searchQuery.trim() && filteredParts.length > 0
            ? richSearchCards
              ? richSearchCards.renderRichPartsSearchResultsHtml({
                  filteredParts,
                  searchQuery,
                  app
                })
              : `
          <div class="card edit-card parts-search-results-card" data-testid="parts-search-results">
            <div class="card-title">
              <h2>🔧 Parts matching "${escapeHtml(searchQuery)}"</h2>
            </div>
            <div class="card-text">
              <ul class="customer-search-list">
                ${filteredParts
                  .slice(0, 10)
                  .map(
                    (p) => `
                    <li class="customer-search-item">
                      <span>
                        <strong>${escapeHtml(p.title || p.displayName || 'Unnamed Part')}</strong>
                        ${p.category ? `<span class="panel-hint">${escapeHtml(p.category)}</span>` : ''}
                        ${p.make ? `<span class="panel-hint">${escapeHtml(p.make)}</span>` : ''}
                      </span>
                      <a href="/parts?edit=${encodeURIComponent(p.id)}" class="btn btn-secondary btn-sm" data-testid="search-edit-part-${escapeAttr(p.id)}">Edit</a>
                    </li>
                  `
                  )
                  .join('')}
              </ul>
            </div>
          </div>
        `
            : ''
        }
        ${
          searchQuery.trim() && filteredChatMatches.length > 0
            ? richSearchCards
              ? richSearchCards.renderRichChatSearchResultsHtml({
                  filteredChatMatches,
                  searchQuery
                })
              : `
          <div class="card edit-card chat-search-results-card" data-testid="chat-search-results">
            <div class="card-title">
              <h2>💬 Chat matching "${escapeHtml(searchQuery)}"</h2>
            </div>
            <div class="card-text">
              <ul class="customer-search-list">
                ${filteredChatMatches
                  .slice(0, 10)
                  .map((m) => {
                    const snippet =
                      m.text.length > 140 ? `${m.text.slice(0, 140)}…` : m.text
                    const jobLabel = m.job.name || m.job.customer?.name || 'Job'
                    return `
                    <li class="customer-search-item">
                      <span class="chat-search-summary">
                        <strong>${escapeHtml(jobLabel)}</strong>
                        ${m.senderName ? `<span class="panel-hint">${escapeHtml(m.senderName)}:</span>` : ''}
                        ${snippet ? `<span class="chat-search-snippet">${escapeHtml(snippet)}</span>` : ''}
                        ${m.matchCount > 1 ? `<span class="panel-hint">(${m.matchCount} messages)</span>` : ''}
                      </span>
                      <a href="${escapeAttr(preserveEmulatorQuery(`/job/${m.job.id}`))}" class="btn btn-secondary btn-sm" data-testid="search-open-chat-job-${escapeAttr(m.job.id)}">Open Job</a>
                    </li>
                  `
                  })
                  .join('')}
              </ul>
            </div>
          </div>
        `
            : ''
        }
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
              <p>${
                statusFilter === 'PendingApproval'
                  ? 'No customer bookings are currently waiting for approval.'
                  : isCustomer
                    ? 'You have no active repair jobs yet.'
                    : 'No workshop jobs match the current filter.'
              }</p>
              <p class="panel-hint">
                ${
                  isShop
                    ? 'Click "+" above to book in a bike locally, or select another status queue from the top bar.'
                    : 'Scan a Tracking QR link from your bike shop, or click "+" above to book a repair for your bike.'
                }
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

                  const isShared = Boolean(job.sharing && job.sharing.enabled)
                  const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
                  const isSignedOff = localFirst.isJobSignedOff(job)
                  const allowedCardStatuses = STATUSES.filter(
                    (s) => s === st || localFirst.canUpdateJobStatusTo(job, s, role)
                  )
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
                  const pricing = getJobPricingBreakdown(job.services)
                  const awaitingParts = getAwaitingPartsForJob(job)
                  const isStaffCardView = isShop
                  const canManageAwaitingParts =
                    isStaffCardView &&
                    st === 'AwaitingParts' &&
                    !isReadOnly &&
                    !localFirst.isJobWorkLocked(job, role)
                  const hideCardBodyForAwaitingParts =
                    canManageAwaitingParts && awaitingParts.length > 0
                  const jobHref = preserveEmulatorQuery(`/job/${job.id}`)
                  const bookingStatusBadge =
                    job.booking && !job.booking.selfBooked
                      ? job.booking.status === 'accepted'
                        ? job.booking.instantBooked
                          ? `<span class="shared-badge" data-testid="job-card-instant-booking-badge">&#9889; Instant Booking${job.booking.instantBookingSince ? ` (since ${escapeAttr(job.booking.instantBookingSince)})` : ''}</span>`
                          : ''
                        : job.booking.status === 'cancelled'
                          ? `<span class="shared-badge" data-testid="job-card-cancelled-badge" style="background: rgba(220, 38, 38, 0.14); color: #b91c1c;">&#10060; Cancelled</span>`
                          : job.booking.status === 'rejected'
                            ? `<span class="shared-badge" style="background: rgba(220, 38, 38, 0.14); color: #b91c1c;">&#10060; Rejected</span>`
                            : job.booking.deliveryStatus === 'sent'
                              ? `<span class="shared-badge" data-testid="booking-delivery-badge">&#128232; Sent to ${escapeAttr(job.booking.shopName || job.shopName || 'Bike Shop')} &mdash; Pending Approval</span>`
                              : job.booking.deliveryStatus === 'queued_offline'
                                ? `<span class="local-badge" data-testid="booking-delivery-badge">&#128225; Saved Offline &mdash; Will Auto-Send</span>`
                                : `<span class="local-badge">&#9203; Pending Shop Confirmation</span>`
                      : ''
                  const hasBookingMeta = Boolean(
                    job.booking &&
                      !job.booking.selfBooked &&
                      (bookingStatusBadge ||
                        job.booking.customerDropOffTime ||
                        job.booking.shopConfirmedTime ||
                        ((job.booking.status === 'rejected' || job.booking.status === 'cancelled') &&
                          (job.booking.cancellationReason || job.booking.rejectionReason)))
                  )

                  return `
                    <article
                      class="card edit-card job-card"
                      data-job-id="${job.id}"
                      data-job-href="${escapeAttr(jobHref)}"
                      tabindex="0"
                      style="border-left: 5px solid ${escapeAttr(bikeColor)};"
                    >
                      <div class="job-card-header">
                        <div>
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
                              ? `<span class="walkin-badge" data-testid="walkin-needs-details-badge">&#128690; Walk-In &mdash; Fill Out</span>`
                              : ''
                          }
                          ${
                            isSignedOff
                              ? `<span class="signoff-verified-badge" data-testid="job-card-signoff-badge">&#9989; Signed Off</span>`
                              : ''
                          }
                          ${
                            job.customer?.name
                              ? `<span class="job-customer-name"> ${escapeAttr(job.customer.name)}</span>`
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
                            isPreSharedShopBooking
                              ? ''
                              : isShared
                                ? `<span class="shared-badge" title="Shared job">
                                    &#128274; ${
                                      isCustomer && isReadOnly
                                        ? 'Live Shop Tracking'
                                        : isShop
                                          ? 'Tracking QR Active'
                                          : 'Shared'
                                    }
                                  </span>`
                                : !(isCustomer && job.booking && !job.booking.selfBooked)
                                  ? '<span class="local-badge">Local Only</span>'
                                  : ''
                          }
                        </div>
                        <div class="job-status-Wrap">
                          ${
                            !isReadOnly && isShop && allowedCardStatuses.length > 1
                              ? `
                            <select class="form-select status-select" data-action="change-status" data-job-id="${job.id}">
                              ${allowedCardStatuses
                                .map(
                                  (s) =>
                                    `<option value="${s}" ${s === st ? 'selected' : ''}>${s}</option>`
                                )
                                .join('')}
                            </select>
                          `
                              : `<span class="status-pill status-${st}">${st}</span>`
                          }
                        </div>
                      </div>

                      <div class="card-text job-card-body">
                        ${
                          canManageAwaitingParts
                            ? renderAwaitingPartsHtml(job, {
                                canEdit: true,
                                variant: 'card'
                              })
                            : ''
                        }
                        ${
                          hideCardBodyForAwaitingParts
                            ? ''
                            : `
                        ${job.description ? `<p class="job-desc">${escapeAttr(job.description)}</p>` : ''}
                        <div class="job-meta-row">
                          <span><strong>Total:</strong> ${calcPrice(job.services, app)}</span>
                          <span><strong>Parts:</strong> ${formatMoney(pricing.partsTotal, app)}</span>
                          <span><strong>Labour:</strong> ${formatMoney(pricing.labourTotal, app)}</span>
                          ${job.due ? `<span><strong>Due:</strong> ${job.due}</span>` : ''}
                        </div>
                        ${
                          hasBookingMeta
                            ? `<div class="job-meta-row" data-testid="job-card-booking-${escapeAttr(job.id)}" style="margin-top: 6px; padding: 6px 8px; background: rgba(15,23,42,0.04); border-radius: 6px; flex-wrap: wrap; gap: 8px;">
                                ${bookingStatusBadge}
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
                                  (job.booking.status === 'rejected' ||
                                    job.booking.status === 'cancelled') &&
                                  (job.booking.cancellationReason || job.booking.rejectionReason)
                                    ? `<span><strong>Reason:</strong> ${escapeAttr(job.booking.cancellationReason || job.booking.rejectionReason)}</span>`
                                    : ''
                                }
                                ${
                                  isShop &&
                                  job.booking.status === 'accepted' &&
                                  job.booking.instantBooked &&
                                  !isSignedOff
                                    ? `<a href="${escapeAttr(jobHref)}" class="btn btn-secondary btn-sm" data-testid="btn-card-manage-instant-${escapeAttr(job.id)}">Reschedule / Cancel</a>`
                                    : ''
                                }
                              </div>`
                            : job.booking?.shopConfirmedTime || job.booking?.customerDropOffTime
                              ? `<div class="job-meta-row" style="margin-top: 4px;">
                                  <span><strong>Drop-off:</strong> ${escapeAttr(job.booking.shopConfirmedTime || job.booking.customerDropOffTime)}</span>
                                </div>`
                              : ''
                        }
                        ${
                          job.services && job.services.length
                            ? `<div class="job-services-summary">
                                <strong>Items:</strong> ${job.services
                                  .map(
                                    (s) =>
                                      `${escapeHtml(s.title)}${s.type === 'labour' ? ' [Labour]' : ''} (${formatMoney((s.price || 0) * (s.num || 1), app)})`
                                  )
                                  .join(', ')}
                              </div>`
                            : ''
                        }
                        `
                        }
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
                  Show more jobs (${filteredJobs.length - visibleJobsLimit} remaining)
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
  filteredChatMatches = [], filteredCustomers, filteredJobs, filteredParts = [], filteredPendingJobs, historyCountByBikeId, isBikesCollapsed,
  jobsByBikeId, partsCatPath, partsCatalogue, partsSearchQuery, richSearchCards = null,
  shareModalPrintMode, showAddBikeForm, showAddCustomerForm, showCustomersPanel,
  showDeskCheckInModal, showImportForm, showPartsCatalogue, showPendingSection,
  showShopPages, statusFilter, visibleBikesLimit, visibleJobsLimit
}) {
  const jobsHeaderContent = `
        ${
          isCustomer
            ? `
        <div class="jobs-header-top">
          <div class="jobs-header-actions">
            <a href="/notifications" class="btn btn-secondary btn-sm" data-testid="nav-notifications-link">&#128276; Notifications</a>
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
          isCustomer && pendingNotificationPromptJob
            ? `<div class="card edit-card notification-optin-card" data-testid="notification-optin-prompt" role="region" aria-label="Bike Ready Notifications">
                <div class="notification-optin-card-row">
                  <div>
                    <strong>&#128276; Would you like to be alerted when your bike is ready?</strong>
                    <div class="panel-hint" style="margin: 4px 0 0;">
                      ${
                        pendingNotificationPromptJob.denied
                          ? 'Browser notifications are currently blocked in site settings. Allow them in your browser settings to get alerts when your bike is ready, awaiting your reply, or has new messages.'
                          : `Turn on browser notifications so we can alert you when <strong>${escapeAttr(pendingNotificationPromptJob.name)}</strong> is ready, awaiting your reply, or has new messages.`
                      }
                    </div>
                  </div>
                  <div class="role-toggle-row">
                    ${
                      pendingNotificationPromptJob.denied
                        ? `<a href="/notifications${pendingNotificationPromptJob.id ? `?job=${encodeURIComponent(pendingNotificationPromptJob.id)}` : ''}" class="btn btn-secondary btn-sm" id="btn-open-notification-settings" data-testid="btn-open-notification-settings">Notification Settings</a>`
                        : `<button type="button" id="btn-enable-ready-notifications" data-testid="btn-enable-ready-notifications" class="btn btn-primary btn-sm">&#128276; Yes, Alert Me</button>`
                    }
                    <button type="button" id="btn-dismiss-notif-prompt" data-testid="btn-dismiss-notif-prompt" class="btn btn-text btn-sm">No thanks</button>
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
                      j.booking.status === 'cancelled')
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
                      const heading = b.rescheduledAt
                        ? 'Rescheduled'
                        : b.instantBooked
                          ? 'Confirmed (Instant Booking)'
                          : 'Accepted'
                      return `
                        <div class="status-banner status-banner-success" data-testid="booking-decision-alert" data-booking-status="accepted" data-job-id="${escapeAttr(j.id)}">
                          <span>&#9989; <strong>${heading}</strong> by ${shopLbl} for <strong>${escapeAttr(j.name)}</strong>!${confirmed}${requested}</span>
                          <a href="/job/${escapeAttr(j.id)}" class="btn btn-secondary btn-sm">View Job</a>
                        </div>
                      `
                    }
                    if (b.status === 'cancelled') {
                      return `
                        <div class="status-banner status-banner-error" data-testid="booking-decision-alert" data-booking-status="cancelled" data-job-id="${escapeAttr(j.id)}">
                          <span>&#10060; <strong>Cancelled</strong> by ${shopLbl} for <strong>${escapeAttr(j.name)}</strong>. Reason: ${escapeAttr(b.cancellationReason || b.rejectionReason || 'No reason provided')}</span>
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
                      <strong>Not on the public map:</strong> Add opening hours and a Customer Menu item, then sync it to the cloud.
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
                  <span>&#9888;&#65039; Data stays on this browser. Enable Sync or export a backup to protect workshop records.</span>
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
              placeholder="Search workshop jobs..."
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
            <h2>Desk QR</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              Front-desk walk-in check-in QR codes at <code>/desk-qr</code> are managed in <strong>Workshop</strong> mode.
            </p>
            <div class="role-toggle-row">
              <button type="button" class="btn btn-primary btn-sm" data-action="open-role-switcher">Switch Role</button>
              <a href="/jobs" class="btn btn-secondary btn-sm" data-history-back>Back to Jobs</a>
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        showDeskCheckInModal && isShop
          ? renderDeskCheckInModalHtml({
              open: true,
              printPlacard: deskCheckInPrintPlacard,
              ready: deskCheckInKeyReady,
              deskToken: activeDeskCheckInToken
            })
          : ''
      }

      ${
        showShopPages && !isShop
          ? `
        <div class="card edit-card jobs-panel" data-testid="route-role-notice">
          <div class="card-title">
            <h2>Shop Pages</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              Storefront pages at <code>/pages</code> are managed in <strong>Workshop</strong> mode.
            </p>
            <div class="role-toggle-row">
              <button type="button" class="btn btn-primary btn-sm" data-action="open-role-switcher">Switch Role</button>
              <a href="/jobs" class="btn btn-secondary btn-sm" data-history-back>Back to Jobs</a>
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
            <h2>Parts Catalogue</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              Riders don&rsquo;t need a personal parts list &mdash; choose a bike shop when booking a job to browse their verified Customer Menu.
            </p>
            <div class="role-toggle-row">
              <a href="/jobs/new" class="btn btn-primary btn-sm">Book a Repair Job</a>
              <a href="/jobs" class="btn btn-secondary btn-sm" data-history-back>Back to Jobs</a>
            </div>
          </div>
        </div>
      `
          : ''
      }

      ${
        showShopPages && isShop
          ? renderShopPagesPanelHtml({ displayName, editingShopPageId })
          : ''
      }

      ${
        showPartsCatalogue && !isCustomer
          ? renderPartsCatalogueHtml({
              partsCatalogue,
              shopOwnerName: displayName,
              app,
              editingPartId,
              partsSearchQuery,
              partsCatPath
            })
          : ''
      }

      ${
        showCustomersPanel && isShop
          ? renderCustomersPanelHtml({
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
              Paste the link or enter the Share ID and key from your bike shop.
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
        isShowingJobsList
          ? `
      <div class="jobs-list" data-testid="jobs-list">
        ${renderJobsListInnerHtml({
          app,
          bikeById,
          filteredChatMatches,
          filteredCustomers,
          filteredJobs,
          filteredParts,
          filteredPendingJobs,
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
        isShowingJobsList && isCustomer
          ? renderBikesListSectionHtml({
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

      ${isShowingJobsList && isCustomer && showAddBikeForm ? renderAddBikePanelHtml({ isCustomer, displayName }) : ''}

      ${renderShareModalHtml(activeShareModalJobId, {
        printMode: shareModalPrintMode,
        app
      })}
    `
}
