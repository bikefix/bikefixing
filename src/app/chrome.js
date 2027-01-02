import localFirst, { getStatus } from '../localFirst.js'
import { STORAGE_KEYS } from '../core/constants.js'
import { preserveEmulatorQuery } from '../views/viewUtils.js'
import { getStaffStatusNavigationData } from '../views/statusNavigation.js'
import {
  buildContextNavigationSections,
  getBackNavigationTarget,
  getContextNavigationSignature,
  renderContextNavigationMenu
} from '../views/contextNavigation.js'
import { renderStatusIconSvg } from './appHelpers.js'
import { getLocale, t, tn } from '../i18n/index.js'
import { getLoadedRiderNavRuntime, preloadRiderNavRuntime } from './riderNavLoader.js'

export function mountAppChrome(root, app) {
    const shellEl = root.querySelector('.app-shell')
    const headerEl = root.querySelector('.app-header')
    const isCheckInRoute = (pathname = '') => {
      const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
      return clean === '/checkin' || /^\/shop\/[^/]+\/checkin$/.test(clean)
    }
    const isBookingRoute = (pathname = '') => {
      const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
      return clean === '/jobs/new' || /^\/shop\/[^/]+\/(book|jobs\/new)$/.test(clean)
    }
    const isJobLogoHiddenRoute = (pathname = '') => {
      const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
      return (
        isBookingRoute(clean) ||
        clean === '/jobs' ||
        clean === '/bike' ||
        clean === '/people' ||
        clean === '/map' ||
        clean === '/chat' ||
        /^\/chat\/[^/]+$/.test(clean) ||
        /^\/jobs?\/[^/]+(\/invoice)?$/.test(clean)
      )
    }
    const isRouteWithin = (pathname = '', base = '') => {
      const clean = String(pathname || '/').replace(/\/+$/, '') || '/'
      return clean === base || clean.startsWith(`${base}/`)
    }
    // On a job detail page there is no ?status= query, so derive the status from
    // the current job and highlight that icon in the top menu.
    const getJobPageStatus = (pathname = '') => {
      const clean = String(pathname || '').replace(/\/+$/, '') || '/'
      const match = clean.match(/^\/jobs?\/([^/]+)$/)
      if (!match) return ''
      const jobId = decodeURIComponent(match[1])
      if (!jobId || jobId === 'new') return ''
      const job = (localFirst.state.jobs || []).find((entry) => entry.id === jobId)
      if (!job) return ''
      const pendingApproval = Boolean(
        job.booking && !job.booking.selfBooked && job.booking.status === 'pending'
      )
      if (pendingApproval && localFirst.isWorkshopStaffRole()) {
        return 'PendingApproval'
      }
      return getStatus(job)
    }
    const backNavEl = root.querySelector('[data-testid="nav-back-btn"]')
    const chatNavEl = root.querySelector('[data-testid="nav-chat-icon"]')
    const statusIconsEl = root.querySelector('[data-testid="staff-status-icons"]')
    const jobsNavEl = root.querySelector('[data-testid="nav-jobs-icon"]')
    const mapNavEl = root.querySelector('[data-testid="nav-map-icon"]')
    const navArrowBtnEl = root.querySelector('[data-testid="nav-arrow-icon"]')
    const navArrowIconSvgEl = navArrowBtnEl?.querySelector('.nav-arrow-icon-svg')
    const addJobNavEl = root.querySelector('[data-testid="btn-new-job"]')
    let activeRiderNav = null
    let syncNavOverlay = null
    let riderNavAttached = false
    let riderNavLoading = false
    let lastNavIconVisible = null
    let lastNavIconAngle = null
    let lastNavIconMetaSig = ''
    let navIsolated = false
    const setNavigationIsolationMode = (enabled) => {
      const next = Boolean(enabled)
      if (next === navIsolated) return
      navIsolated = next
      if (app) app._navIsolated = next

      if (next) {
        app?.router?.suspendView?.()
        localFirst.SyncManager?.stopAllLiveSyncs?.()
        localFirst.SyncTargets?.Firestore?.stopAllSharedJobLiveSyncs?.()
        localFirst.stopShopBookingInboxListener?.()
        return
      }

      app?.router?.resumeView?.()
      if (localFirst.SyncManager && !localFirst.SyncManager._pairingInFlight) {
        localFirst.SyncManager.startAllEnabledLiveSyncs?.()
      }
      localFirst.SyncTargets?.Firestore?.startAllSharedJobLiveSyncs?.()
      if (
        (typeof localFirst.canManageCustomers === 'function' && localFirst.canManageCustomers()) ||
        (typeof localFirst.hasConfiguredWorkshop === 'function' && localFirst.hasConfiguredWorkshop())
      ) {
        localFirst.startShopBookingInboxListener?.().catch?.(() => {})
      }
      syncChrome()
    }
    const syncNavChrome = (stateOverride) => {
      if (!root.isConnected) return
      if (!activeRiderNav && !stateOverride) {
        if (navArrowBtnEl && lastNavIconVisible !== false) {
          lastNavIconVisible = false
          lastNavIconAngle = null
          lastNavIconMetaSig = ''
          navArrowBtnEl.hidden = true
          navArrowBtnEl.style.color = ''
          navArrowBtnEl.style.borderColor = ''
        }
        return
      }
      const navState = stateOverride || activeRiderNav.getState()
      const showOverlay = Boolean(navState.active && navState.overlayVisible)
      const showIcon = Boolean(navState.active && !navState.overlayVisible)
      setNavigationIsolationMode(showOverlay)
      if (navArrowBtnEl) {
        if (!showIcon) {
          if (lastNavIconVisible !== false) {
            lastNavIconVisible = false
            lastNavIconAngle = null
            lastNavIconMetaSig = ''
            navArrowBtnEl.hidden = true
            navArrowBtnEl.style.color = ''
            navArrowBtnEl.style.borderColor = ''
          }
        } else {
          if (lastNavIconVisible !== true) {
            lastNavIconVisible = true
            navArrowBtnEl.hidden = false
          }
          const colorHex = navState.color?.hex || '#2582f6'
          const displayDeg = Math.round(
            Number.isFinite(navState.arrowAngleDeg) ? navState.arrowAngleDeg : 0
          )
          const progressPct = Math.round(Math.max(0, Math.min(1, navState.legProgress || 0)) * 100)
          const angle = Number.isFinite(navState.continuousArrowAngleDeg)
            ? navState.continuousArrowAngleDeg
            : 0
          const metaSig = `${colorHex}|${displayDeg}|${progressPct}|${getLocale()}`
          if (metaSig !== lastNavIconMetaSig) {
            lastNavIconMetaSig = metaSig
            navArrowBtnEl.setAttribute('data-color', colorHex)
            navArrowBtnEl.setAttribute('data-angle', String(displayDeg))
            navArrowBtnEl.setAttribute('data-progress', String(progressPct))
            navArrowBtnEl.setAttribute('aria-label', t('nav.open_navigation_arrow'))
            navArrowBtnEl.title = t('nav.open_navigation_arrow')
            navArrowBtnEl.style.color = colorHex
            navArrowBtnEl.style.borderColor = colorHex
          }
          if (navArrowIconSvgEl && angle !== lastNavIconAngle) {
            lastNavIconAngle = angle
            navArrowIconSvgEl.style.transform = `rotate(${angle}deg)`
          }
        }
      }
      if (typeof syncNavOverlay === 'function') syncNavOverlay(navState)
    }
    const attachRiderNav = (runtime) => {
      if (riderNavAttached || !runtime?.riderNavigation || !runtime?.mountRiderNavOverlay) return
      riderNavAttached = true
      riderNavLoading = false
      activeRiderNav = runtime.riderNavigation
      syncNavOverlay = runtime.mountRiderNavOverlay(root, activeRiderNav)
      activeRiderNav.subscribe((navState) => {
        syncNavChrome(navState)
      })
      activeRiderNav.resumeIfActive()
      syncNavChrome(activeRiderNav.enforceRoleAccess())
    }
    const maybeEnsureRiderNav = ({ force = false } = {}) => {
      if (riderNavAttached) return
      const loaded = getLoadedRiderNavRuntime()
      if (loaded) {
        attachRiderNav(loaded)
        return
      }
      if (riderNavLoading) return
      const curPath = typeof window !== 'undefined' ? window.location.pathname : '/'
      let hasSavedRoute = false
      if (typeof localStorage !== 'undefined' && !localFirst.isWorkshopStaffRole()) {
        try {
          hasSavedRoute = Boolean(localStorage.getItem(STORAGE_KEYS.RIDER_NAV_ROUTE))
        } catch {
          hasSavedRoute = false
        }
      }
      if (!force && !hasSavedRoute && !isRouteWithin(curPath, '/map')) return
      riderNavLoading = true
      preloadRiderNavRuntime()
        .then((rt) => {
          riderNavLoading = false
          if (root.isConnected) attachRiderNav(rt)
        })
        .catch(() => {
          riderNavLoading = false
        })
    }
    const contextNavEl = root.querySelector('[data-testid="context-navigation"]')
    const contextMenuButtonEl = root.querySelector('[data-testid="nav-more-icon"]')
    const contextMenuEl = root.querySelector('[data-testid="nav-more-menu"]')
    let contextMenuOpen = false
    let contextMenuSignature = ''
    let lastStatusIconsSignature = ''
    let lastUnreadSig = ''
    let cachedUnreadCount = 0
    let cachedOtherRoleUnread = 0
    let cachedShowChat = false
    let contextMenuPointerActive = false
    let pendingContextMenuSync = false
    const activeContextMenuActions = new Map()
    const setContextMenuOpen = (open) => {
      contextMenuOpen = Boolean(open)
      if (contextMenuButtonEl) {
        contextMenuButtonEl.setAttribute('aria-expanded', String(contextMenuOpen))
      }
      if (contextMenuEl) contextMenuEl.hidden = !contextMenuOpen
    }
    const setNavCurrent = (el, active) => {
      if (!el) return
      if (active) el.setAttribute('aria-current', 'page')
      else el.removeAttribute('aria-current')
    }
    const syncChrome = () => {
      if (!root.isConnected) return
      const pathname = typeof window !== 'undefined' ? window.location.pathname : '/'
      const search = typeof window !== 'undefined' ? window.location.search : ''
      const onBookingPage = typeof window !== 'undefined' && isBookingRoute(pathname)
      const onCheckInPage = typeof window !== 'undefined' && isCheckInRoute(pathname)
      const hideLogo = typeof window !== 'undefined' && isJobLogoHiddenRoute(pathname)
      if (headerEl) headerEl.style.display = onCheckInPage ? 'none' : ''
      if (shellEl) {
        shellEl.classList.toggle('is-booking-page', onBookingPage)
        shellEl.classList.toggle('is-checkin-page', onCheckInPage)
        shellEl.classList.toggle('hide-app-logo', hideLogo)
      }
      if (root) {
        root.classList.toggle('is-booking-page', onBookingPage)
        root.classList.toggle('is-checkin-page', onCheckInPage)
        root.classList.toggle('hide-app-logo', hideLogo)
      }
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('is-checkin-page', onCheckInPage)
      }
      if (backNavEl) {
        backNavEl.setAttribute('aria-label', t('common.back'))
        backNavEl.title = t('common.back')
        const historyDepth =
          typeof window !== 'undefined' &&
          Number.isFinite(window.history?.state?.__bikefixHistoryDepth)
            ? window.history.state.__bikefixHistoryDepth
            : 0
        const backTarget = getBackNavigationTarget(pathname, localFirst, {
          search,
          historyDepth
        })
        backNavEl.hidden = !backTarget
        if (backTarget) {
          backNavEl.href = preserveEmulatorQuery(backTarget)
        }
      }
      if (addJobNavEl) {
        addJobNavEl.setAttribute('aria-label', t('nav.add_job'))
        addJobNavEl.title = t('nav.add_job')
        addJobNavEl.href = preserveEmulatorQuery('/jobs/new')
        setNavCurrent(addJobNavEl, onBookingPage)
      }
      const readAtRaw =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem(STORAGE_KEYS.CHAT_READ_AT) || ''
          : ''
      const nextUnreadSig = `${localFirst.state?.role || ''}|${localFirst._stateRev || 0}|${readAtRaw}|${localFirst.CLIENT_ID || ''}`
      if (nextUnreadSig !== lastUnreadSig) {
        lastUnreadSig = nextUnreadSig
        cachedShowChat =
          typeof localFirst.hasUsedChat === 'function' && localFirst.hasUsedChat()
        cachedUnreadCount =
          cachedShowChat && typeof localFirst.getUnreadChatCount === 'function'
            ? localFirst.getUnreadChatCount()
            : 0
        cachedOtherRoleUnread =
          localFirst.hasRole() && typeof localFirst.getOtherRoleUnreadChatCount === 'function'
            ? localFirst.getOtherRoleUnreadChatCount()
            : 0
      }
      if (chatNavEl) {
        const showChat = cachedShowChat
        chatNavEl.style.display = showChat ? '' : 'none'
        setNavCurrent(chatNavEl, isRouteWithin(pathname, '/chat'))
        const unreadCount = cachedUnreadCount
        const unreadLabel = tn('nav.unread_messages', unreadCount)
        chatNavEl.setAttribute(
          'aria-label',
          unreadCount > 0 ? t('nav.open_chat_unread', { unread: unreadLabel }) : t('nav.open_chat')
        )
        chatNavEl.title = unreadCount > 0 ? unreadLabel : t('nav.open_chat')
        const unreadBadge = chatNavEl.querySelector('.status-nav-badge')
        if (unreadBadge) {
          unreadBadge.textContent = String(unreadCount)
          unreadBadge.hidden = unreadCount === 0
        }
      }
      const staffNavigation = getStaffStatusNavigationData(localFirst)
      const isStaff = staffNavigation.visible
      if (statusIconsEl) {
        statusIconsEl.setAttribute('aria-label', t('nav.job_status_categories'))
        statusIconsEl.hidden = !isStaff
        const rawStatusParam = new URLSearchParams(
          typeof window !== 'undefined' ? window.location.search : ''
        ).get('status')
        const statusParam =
          rawStatusParam && rawStatusParam !== 'PendingApproval'
            ? localFirst.normalizeJobStatus?.(rawStatusParam) || rawStatusParam
            : rawStatusParam
        if (statusParam) {
          localFirst.setLastShopStatusTab?.(statusParam)
        }
        const activeStatus =
          statusParam ||
          getJobPageStatus(pathname) ||
          localFirst.getLastShopStatusTab?.() ||
          'Booked'
        const nextStatusIconsSignature = `${getLocale()}|${activeStatus}|${staffNavigation.items.map((i) => `${i.status}:${i.count}:${i.label}`).join(',')}`
        if (nextStatusIconsSignature !== lastStatusIconsSignature) {
          lastStatusIconsSignature = nextStatusIconsSignature
          statusIconsEl.replaceChildren(
            ...staffNavigation.items.map((item) => {
              const link = document.createElement('a')
              const slug = item.status
                .replace(/([a-z])([A-Z])/g, '$1-$2')
                .toLowerCase()
              link.className = 'btn btn-secondary btn-sm status-nav-icon-link'
              link.href = preserveEmulatorQuery(
                `/jobs?status=${encodeURIComponent(item.status)}`
              )
              link.setAttribute('data-testid', `nav-status-${slug}`)
              link.setAttribute(
                'aria-label',
                `${item.label}: ${tn('status.jobs_count', item.count)}`
              )
              link.title = `${item.label} (${item.count})`
              if (item.status === activeStatus) link.setAttribute('aria-current', 'page')
              link.insertAdjacentHTML('afterbegin', renderStatusIconSvg(item.status))
              const badge = document.createElement('span')
              badge.className = 'status-nav-badge'
              badge.setAttribute('aria-hidden', 'true')
              badge.textContent = String(item.count)
              badge.hidden = item.count === 0
              link.appendChild(badge)
              return link
            })
          )
        }
      }
      if (jobsNavEl) {
        jobsNavEl.setAttribute('aria-label', t('nav.open_bikefix_jobs'))
        jobsNavEl.title = t('nav.open_bikefix')
        jobsNavEl.style.display = isStaff ? 'none' : ''
      }
      if (mapNavEl) {
        mapNavEl.setAttribute('aria-label', t('nav.open_map'))
        mapNavEl.title = t('nav.open_map')
        mapNavEl.href = preserveEmulatorQuery('/map')
        mapNavEl.style.display = isStaff ? 'none' : ''
        setNavCurrent(mapNavEl, isRouteWithin(pathname, '/map'))
      }
      if (activeRiderNav) {
        const enforcedNavState = activeRiderNav.enforceRoleAccess()
        syncNavChrome(enforcedNavState)
      } else {
        syncNavChrome(null)
        maybeEnsureRiderNav()
      }
      const otherRoleUnread = cachedOtherRoleUnread
      if (contextMenuButtonEl) {
        const unreadMoreLabel =
          otherRoleUnread > 0 ? tn('nav.unread_messages', otherRoleUnread) : ''
        contextMenuButtonEl.setAttribute(
          'aria-label',
          otherRoleUnread > 0
            ? `${t('nav.more_navigation')} (${unreadMoreLabel})`
            : t('nav.more_navigation')
        )
        contextMenuButtonEl.title =
          otherRoleUnread > 0 ? `${t('common.more')} (${unreadMoreLabel})` : t('common.more')
        const moreBadge = contextMenuButtonEl.querySelector('[data-testid="nav-more-unread-badge"]')
        if (moreBadge) {
          moreBadge.textContent = String(otherRoleUnread)
          moreBadge.hidden = otherRoleUnread === 0
        }
      }
      if (contextNavEl) {
        const hasRole = localFirst.hasRole()
        contextNavEl.hidden = !hasRole
        if (!hasRole) setContextMenuOpen(false)
      }
      const { baseItems, extraItems } = buildContextNavigationSections(
        localFirst,
        app._pageContextMenuItems
      )
      activeContextMenuActions.clear()
      ;[...baseItems, ...extraItems].forEach((item) => {
        if (typeof item.onClick === 'function') {
          activeContextMenuActions.set(item.id, item.onClick)
        }
      })
      const nextContextMenuSignature = getContextNavigationSignature(baseItems, extraItems)
      if (contextMenuEl && nextContextMenuSignature !== contextMenuSignature) {
        if (contextMenuPointerActive) {
          pendingContextMenuSync = true
        } else {
          contextMenuSignature = nextContextMenuSignature
          renderContextNavigationMenu(contextMenuEl, { baseItems, extraItems })
        }
      }
    }
    app._syncChrome = syncChrome
    maybeEnsureRiderNav()
    syncChrome()
    const onContextMenuPointerDown = () => {
      contextMenuPointerActive = true
    }
    const onContextMenuPointerRelease = () => {
      if (!contextMenuPointerActive) return
      setTimeout(() => {
        contextMenuPointerActive = false
        if (pendingContextMenuSync) {
          pendingContextMenuSync = false
          syncChrome()
        }
      }, 0)
    }
    contextMenuEl?.addEventListener('pointerdown', onContextMenuPointerDown, true)
    contextMenuEl?.addEventListener('mousedown', onContextMenuPointerDown, true)
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerup', onContextMenuPointerRelease, true)
      window.addEventListener('mouseup', onContextMenuPointerRelease, true)
      window.addEventListener('pointercancel', onContextMenuPointerRelease, true)
    }
    addJobNavEl?.addEventListener('click', (event) => {
      const curPath = typeof window !== 'undefined' ? window.location.pathname : '/'
      if (isBookingRoute(curPath)) {
        event.preventDefault()
      }
    })
    navArrowBtnEl?.addEventListener('click', () => {
      if (!activeRiderNav) {
        maybeEnsureRiderNav({ force: true })
        return
      }
      activeRiderNav.requestCompassPermissionIfNeeded()
      activeRiderNav.openOverlay()
    })
    if (typeof window !== 'undefined') {
      window.addEventListener('bikefix-rider-nav-ready', () => {
        if (!root.isConnected) return
        maybeEnsureRiderNav({ force: true })
      })
    }
    contextMenuButtonEl?.addEventListener('click', () => {
      setContextMenuOpen(!contextMenuOpen)
    })
    contextMenuEl?.addEventListener('click', (event) => {
      const itemEl = event.target?.closest?.('[role="menuitem"]')
      if (!itemEl) return
      contextMenuPointerActive = false
      pendingContextMenuSync = false
      setContextMenuOpen(false)
      if (itemEl.tagName === 'BUTTON') {
        const itemId = itemEl.getAttribute('data-menu-item-id') || ''
        if (itemId === 'switch-role') {
          const targetRole = itemEl.getAttribute('data-target-role') || ''
          const curPath = typeof window !== 'undefined' ? window.location.pathname : '/'
          const stayOnChat = isRouteWithin(curPath, '/chat')
          if (targetRole === 'shop' && !localFirst.hasConfiguredWorkshop?.()) {
            const dest = preserveEmulatorQuery('/jobs?switchRole=1')
            if (app?.router?.push) app.router.push(dest)
            else if (typeof window !== 'undefined') window.location.href = dest
            return
          }
          if (targetRole === 'customer' || targetRole === 'shop') {
            localFirst.switchRole(targetRole)
            if (app) {
              app.user = {
                uid: localFirst.CLIENT_ID,
                role: localFirst.state.role,
                displayName:
                  localFirst.state.profile?.displayName ||
                  (targetRole === 'shop' ? 'Workshop' : 'Rider')
              }
            }
            const nextDest = preserveEmulatorQuery(stayOnChat ? '/chat' : '/jobs')
            syncChrome()
            if (app?.router?.replace) {
              app.router.replace(nextDest)
            } else if (typeof window !== 'undefined') {
              window.location.href = nextDest
            }
            return
          }
        }
        const handler = activeContextMenuActions.get(itemId)
        if (typeof handler === 'function') handler(event)
      }
    })
    contextNavEl?.addEventListener('keydown', (event) => {
      const menuItems = [...(contextMenuEl?.querySelectorAll('[role="menuitem"]') || [])]
      const currentIndex = menuItems.indexOf(event.target)
      if (event.target === contextMenuButtonEl && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
        event.preventDefault()
        setContextMenuOpen(true)
        const target =
          event.key === 'ArrowDown' ? menuItems[0] : menuItems[menuItems.length - 1]
        target?.focus()
        return
      }
      if (currentIndex < 0) return
      let nextIndex = currentIndex
      if (event.key === 'ArrowDown') nextIndex = (currentIndex + 1) % menuItems.length
      else if (event.key === 'ArrowUp') {
        nextIndex = (currentIndex - 1 + menuItems.length) % menuItems.length
      } else if (event.key === 'Home') nextIndex = 0
      else if (event.key === 'End') nextIndex = menuItems.length - 1
      else return
      event.preventDefault()
      menuItems[nextIndex]?.focus()
    })
    document.addEventListener('click', (event) => {
      if (!contextNavEl?.contains(event.target)) setContextMenuOpen(false)
    })
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && contextMenuOpen) {
        setContextMenuOpen(false)
        contextMenuButtonEl?.focus()
      }
    })
    if (typeof window !== 'undefined') {
      window.addEventListener('bikefix-route-change', syncChrome)
      window.addEventListener('bikefix-locale-change', syncChrome)
    }
    localFirst.subscribe((detail) => {
      if (navIsolated) return
      if (
        !detail ||
        detail.type === 'save' ||
        detail.type === 'apply' ||
        detail.type === 'multi_device_sync' ||
        detail.type === 'reset' ||
        detail.type === 'role' ||
        detail.type === 'shop_pages' ||
        detail.type === 'chat_read'
      ) {
        syncChrome()
      }
      if (
        detail &&
        (detail.type === 'role' ||
          detail.type === 'multi_device_sync' ||
          detail.type === 'public_shop_published' ||
          detail.type === 'apply')
      ) {
        if (
          detail.type === 'multi_device_sync' &&
          typeof localFirst.SyncTargets?.Firestore?.ensureAllSharedJobLiveSyncs === 'function'
        ) {
          localFirst.SyncTargets.Firestore.ensureAllSharedJobLiveSyncs()
        }
        if (
          (typeof localFirst.canManageCustomers === 'function' && localFirst.canManageCustomers()) ||
          (typeof localFirst.hasConfiguredWorkshop === 'function' && localFirst.hasConfiguredWorkshop())
        ) {
          if (typeof localFirst.startShopBookingInboxListener === 'function') {
            localFirst.startShopBookingInboxListener().catch(() => {})
          }
        } else if (typeof localFirst.stopShopBookingInboxListener === 'function') {
          localFirst.stopShopBookingInboxListener()
        }
      }
    })

}
