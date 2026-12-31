import {
  normalizeRole,
  normalizeGeohash,
  normalizeJobStatus,
  getStatus,
  slugifyShopId,
  isBlankOrGenericDisplayName,
  normalizeStaffNames,
  mergeStaffNames,
  normalizeRoleNames
} from './geoPricing.js'
import { STORAGE_KEYS } from './constants.js'
import { DEFAULT_CURRENCY, normalizeCurrency } from './currency.js'
import { createInitialState } from './stateSchema.js'

export class RolesMethods {
  hasRole() {
    return Boolean(this.state && normalizeRole(this.state.role))
  }

  isWorkshopStaffRole(roleOverride) {
    const role = normalizeRole(roleOverride !== undefined ? roleOverride : this.state?.role)
    return role === 'shop'
  }

  getShopCurrency(job = null) {
    const jobCur = job?.currency || job?.shopBilling?.currency || ''
    if (jobCur) return normalizeCurrency(jobCur)
    if (this.isWorkshopStaffRole()) {
      return normalizeCurrency(this.state?.profile?.currency, DEFAULT_CURRENCY)
    }
    return normalizeCurrency(this.state?.profile?.currency, DEFAULT_CURRENCY)
  }

  getLastShopStatusTab() {
    const validTabs = [
      'PendingApproval',
      'Booked',
      'ToDo',
      'AwaitingCustomer',
      'AwaitingParts',
      'Ready',
      'Collected'
    ]
    let saved = ''
    if (typeof localStorage !== 'undefined') {
      try {
        saved = String(localStorage.getItem(STORAGE_KEYS.LAST_STATUS_TAB) || '').trim()
      } catch {
        // ignore
      }
    }
    if (saved && saved !== 'PendingApproval') {
      saved = normalizeJobStatus(saved) || saved
    }
    const candidate = validTabs.includes(saved) ? saved : 'Booked'
    if (candidate === 'PendingApproval') {
      const instantOn = Boolean(this.getInstantBookingPolicy?.()?.enabled)
      const hasPending = (this.state?.jobs || []).some(
        (job) => job && job.booking && !job.booking.selfBooked && job.booking.status === 'pending'
      )
      if (instantOn && !hasPending) return 'Booked'
    }
    return candidate
  }

  setLastShopStatusTab(status) {
    const validTabs = [
      'PendingApproval',
      'Booked',
      'ToDo',
      'AwaitingCustomer',
      'AwaitingParts',
      'Ready',
      'Collected'
    ]
    const rawClean = String(status || '').trim()
    const clean =
      rawClean && rawClean !== 'PendingApproval'
        ? normalizeJobStatus(rawClean) || rawClean
        : rawClean
    if (!validTabs.includes(clean)) return this.getLastShopStatusTab()
    if (typeof localStorage !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_KEYS.LAST_STATUS_TAB, clean)
      } catch {
        // ignore
      }
    }
    return clean
  }

  getActiveShopId() {
    if (this.state && this.state.profile && this.state.profile.shopId) {
      return this.state.profile.shopId
    }
    const profileShopName = String(this.state?.profile?.shopName || '').trim()
    if (profileShopName && this.isWorkshopStaffRole()) {
      return slugifyShopId(profileShopName)
    }
    const shopName =
      (this.state &&
        this.state.profile &&
        (this.state.profile.shopName || this.state.profile.displayName)) ||
      ''
    if (shopName && this.state?.role === 'shop') {
      return slugifyShopId(shopName)
    }
    if (this.state && Array.isArray(this.state.jobs)) {
      const jobWithShop = this.state.jobs.find((j) => j && j.shopId)
      if (jobWithShop) return jobWithShop.shopId
    }
    if (this.state && Array.isArray(this.state.parts)) {
      const partWithShop = this.state.parts.find((p) => p && p.shopId)
      if (partWithShop) return partWithShop.shopId
    }
    if (this.state && Array.isArray(this.state.shopPages)) {
      const pageWithShop = this.state.shopPages.find((p) => p && p.shopId)
      if (pageWithShop) return pageWithShop.shopId
    }
    return slugifyShopId(this.CLIENT_ID || 'default_shop')
  }

  getStaffNames(role) {
    const profile = this.state?.profile || {}
    if (role === 'shop') {
      const owner = String(profile.ownerName || '').trim()
      return owner ? [owner] : []
    }
    if (role !== 'mechanic' && role !== 'receptionist') return []
    return [...normalizeStaffNames(profile.staffNames)[role]]
  }

  addStaffName(role, name) {
    if (role !== 'mechanic' && role !== 'receptionist') return []
    const clean = String(name || '').trim()
    if (!clean || isBlankOrGenericDisplayName(clean)) return this.getStaffNames(role)
    if (!this.state) this.state = createInitialState()
    if (!this.state.profile) this.state.profile = createInitialState().profile
    const prevStaff = normalizeStaffNames(this.state.profile.staffNames)
    const nextStaff = mergeStaffNames(prevStaff, { [role]: [clean] })
    const changed = JSON.stringify(prevStaff) !== JSON.stringify(nextStaff)
    this.state.profile.staffNames = nextStaff
    if (changed) {
      this.saveState(false)
      this.emitChange('role', { role: this.state.role, profile: this.state.profile })
    }
    return [...nextStaff[role]]
  }

  removeStaffName(role, name) {
    if (role !== 'mechanic' && role !== 'receptionist') return []
    const clean = String(name || '').trim().toLowerCase()
    if (!clean || !this.state?.profile) return this.getStaffNames(role)
    const prevStaff = normalizeStaffNames(this.state.profile.staffNames)
    const nextList = prevStaff[role].filter((n) => n.toLowerCase() !== clean)
    const nextStaff = { ...prevStaff, [role]: nextList }
    if (JSON.stringify(prevStaff) !== JSON.stringify(nextStaff)) {
      this.state.profile.staffNames = nextStaff
      this.saveState(false)
      this.emitChange('role', { role: this.state.role, profile: this.state.profile })
    }
    return [...nextList]
  }

  getNameForRole(rawRole) {
    const role = normalizeRole(rawRole)
    if (role === 'shop') {
      const profile = this.workshopState?.profile || this.state?.profile || {}
      const roleNames = normalizeRoleNames(profile.roleNames)
      const currentDisplay = String(profile.displayName || '').trim()
      return (
        roleNames.shop ||
        (!isBlankOrGenericDisplayName(currentDisplay) ? currentDisplay : '') ||
        String(profile.ownerName || '').trim()
      )
    }
    if (role === 'customer') {
      const profile = this.riderState?.profile || this.state?.profile || {}
      const roleNames = normalizeRoleNames(profile.roleNames)
      const currentDisplay = String(profile.displayName || '').trim()
      return (
        roleNames.customer ||
        (!isBlankOrGenericDisplayName(currentDisplay) ? currentDisplay : '')
      )
    }
    return ''
  }

  hasConfiguredWorkshop() {
    const ws = this.workshopState
    if (!ws) return false
    const p = ws.profile || {}
    if (String(p.shopName || '').trim() || String(p.shopId || '').trim()) return true
    if (Array.isArray(ws.jobs) && ws.jobs.length > 0) return true
    if (Array.isArray(ws.parts) && ws.parts.length > 0) return true
    if (Array.isArray(ws.customers) && ws.customers.length > 0) return true
    if (Array.isArray(ws.shopPages) && ws.shopPages.length > 0) return true
    const wsSync =
      typeof this.SyncManager?.getChannel === 'function'
        ? this.SyncManager.getChannel('workshop')
        : null
    if (wsSync && (wsSync.isTargetEnabled('firestore') || wsSync.isTargetEnabled('localLan'))) {
      return true
    }
    return false
  }

  setRole(rawRole, profileUpdates = {}) {
    const role = rawRole === null ? null : normalizeRole(rawRole)
    if (rawRole !== null && !role) {
      throw new Error('Role must be "workshop" ("shop"), "rider" ("customer"), or null')
    }
    if (typeof this._ensureDomainStores === 'function') {
      this._ensureDomainStores()
    }
    const prevRole = this._activeRole
    this._activeRole = role
    if (typeof localStorage !== 'undefined') {
      try {
        if (role) localStorage.setItem(STORAGE_KEYS.ACTIVE_ROLE, role)
        else localStorage.removeItem(STORAGE_KEYS.ACTIVE_ROLE)
      } catch {
        // ignore storage errors
      }
    }

    if (role === null) {
      if (this.state) {
        this.state.role = null
      }
      this.emitChange('role', { role: null, profile: this.state?.profile || {} })
      return this.state
    }

    if (role === 'customer') {
      this.state = this.riderState
      this.state.role = 'customer'
      const prevProfile = { ...(this.riderState.profile || {}) }
      const prevRoleNames = normalizeRoleNames(prevProfile.roleNames)
      const riderUpdates = {}
      if (profileUpdates.displayName !== undefined) {
        riderUpdates.displayName = String(profileUpdates.displayName || '').trim()
      }
      if (profileUpdates.phone !== undefined) {
        riderUpdates.phone = String(profileUpdates.phone || '').trim()
      }
      if (profileUpdates.email !== undefined) {
        riderUpdates.email = String(profileUpdates.email || '').trim()
      }
      const nextRoleNames =
        profileUpdates.roleNames !== undefined
          ? normalizeRoleNames({ customer: profileUpdates.roleNames?.customer || prevRoleNames.customer })
          : { customer: prevRoleNames.customer }
      const nextDisplay =
        riderUpdates.displayName !== undefined ? riderUpdates.displayName : prevProfile.displayName || ''
      if (!isBlankOrGenericDisplayName(nextDisplay)) {
        nextRoleNames.customer = nextDisplay
      }
      this.riderState.profile = {
        ...prevProfile,
        ...riderUpdates,
        roleNames: { customer: nextRoleNames.customer || '' }
      }
      if (typeof localStorage !== 'undefined') {
        try {
          const rsPrefs = this.riderState.allPreferences?.notificationPrefs
          if (rsPrefs && typeof rsPrefs === 'object') {
            localStorage.setItem(
              STORAGE_KEYS.NOTIFICATION_PREFS,
              JSON.stringify({
                ready: rsPrefs.ready !== false,
                awaitingCustomer: rsPrefs.awaitingCustomer !== false,
                messages: rsPrefs.messages !== false,
                bookingUpdates: rsPrefs.bookingUpdates !== false
              })
            )
          } else {
            localStorage.removeItem(STORAGE_KEYS.NOTIFICATION_PREFS)
          }
        } catch {
          // ignore
        }
      }
      const riderProfileChanged =
        (prevProfile.displayName || '') !== (this.riderState.profile.displayName || '') ||
        (prevProfile.phone || '') !== (this.riderState.profile.phone || '') ||
        (prevProfile.email || '') !== (this.riderState.profile.email || '')
      if (riderProfileChanged) {
        this.recordUpdateEvent({
          type: 'role_update',
          role: 'customer',
          profile: this.riderState.profile
        })
      }
      if (typeof this.saveDomainState === 'function') {
        this.saveDomainState('rider', !riderProfileChanged)
      } else {
        this.saveState(!riderProfileChanged)
      }
      this._visibleJobsCache = null
      this._visibleBikesCache = null
      this.emitChange('role', { role: 'customer', prevRole, profile: this.riderState.profile })
      return this.state
    }

    // role === 'shop' (Workshop)
    this.state = this.workshopState
    this.state.role = 'shop'
    const prevProfile = { ...(this.workshopState.profile || {}) }
    const prevStaffNames = normalizeStaffNames(prevProfile.staffNames)
    const prevRoleNames = normalizeRoleNames(prevProfile.roleNames)
    const mergedProfile = {
      ...prevProfile,
      ...profileUpdates
    }
    const mergedStaffNames =
      profileUpdates.staffNames !== undefined
        ? mergeStaffNames(prevStaffNames, profileUpdates.staffNames)
        : prevStaffNames
    const mergedRoleNames =
      profileUpdates.roleNames !== undefined
        ? normalizeRoleNames({ ...prevRoleNames, ...profileUpdates.roleNames })
        : { ...prevRoleNames }

    if (mergedProfile.geohash !== undefined) {
      mergedProfile.geohash = normalizeGeohash(mergedProfile.geohash, 8)
    }
    if (mergedProfile.currency !== undefined) {
      const cleanCur = String(mergedProfile.currency || '').trim().toUpperCase()
      mergedProfile.currency = /^[A-Z]{3}$/.test(cleanCur) ? cleanCur : ''
    }
    const explicitShopName = String(profileUpdates.shopName ?? prevProfile.shopName ?? '').trim()
    if (explicitShopName) {
      mergedProfile.shopName = explicitShopName
      mergedProfile.shopId =
        profileUpdates.shopId ||
        (profileUpdates.shopName
          ? slugifyShopId(explicitShopName)
          : prevProfile.shopId || slugifyShopId(explicitShopName))
    } else if (profileUpdates.shopId !== undefined) {
      mergedProfile.shopId = profileUpdates.shopId
    }
    if (profileUpdates.ownerName !== undefined) {
      mergedProfile.ownerName = String(profileUpdates.ownerName || '').trim()
    } else if (
      explicitShopName &&
      !String(prevProfile.ownerName || '').trim() &&
      !isBlankOrGenericDisplayName(mergedProfile.displayName)
    ) {
      mergedProfile.ownerName = String(mergedProfile.displayName).trim()
    }
    const cleanShopName = String(mergedProfile.displayName || '').trim()
    if (!isBlankOrGenericDisplayName(cleanShopName)) {
      mergedRoleNames.shop = cleanShopName
    } else if (mergedProfile.ownerName && !mergedRoleNames.shop) {
      mergedRoleNames.shop = mergedProfile.ownerName
    }
    if (mergedProfile.ownerName === undefined) {
      mergedProfile.ownerName = String(prevProfile.ownerName || '').trim()
    }
    mergedProfile.staffNames = mergedStaffNames
    mergedProfile.roleNames = mergedRoleNames
    this.workshopState.profile = mergedProfile
    if (typeof localStorage !== 'undefined') {
      try {
        const wsPrefs = this.workshopState.allPreferences?.notificationPrefs
        if (wsPrefs && typeof wsPrefs === 'object') {
          localStorage.setItem(
            STORAGE_KEYS.NOTIFICATION_PREFS,
            JSON.stringify({
              ready: wsPrefs.ready !== false,
              awaitingCustomer: wsPrefs.awaitingCustomer !== false,
              messages: wsPrefs.messages !== false,
              bookingUpdates: wsPrefs.bookingUpdates !== false
            })
          )
        } else {
          localStorage.removeItem(STORAGE_KEYS.NOTIFICATION_PREFS)
        }
      } catch {
        // ignore
      }
    }
    this.recordUpdateEvent({
      type: 'role_update',
      role: 'shop',
      profile: this.workshopState.profile
    })
    const syncedProfileFields = [
      'shopName',
      'shopId',
      'ownerName',
      'phone',
      'email',
      'openingHours',
      'geohash',
      'businessAddress',
      'vatNumber',
      'paymentTerms',
      'currency',
      'defaultReadyMessage',
      'bookingEncryptionPublicKey',
      'bookingEncryptionPrivateKeyJwk'
    ]
    const staffDirectoryChanged =
      JSON.stringify(prevStaffNames) !== JSON.stringify(mergedStaffNames)
    const sharedProfileChanged =
      staffDirectoryChanged ||
      syncedProfileFields.some((k) => (prevProfile[k] || '') !== (mergedProfile[k] || ''))
    if (typeof this.saveDomainState === 'function') {
      this.saveDomainState('workshop', !sharedProfileChanged)
    } else {
      this.saveState(!sharedProfileChanged)
    }
    this._visibleJobsCache = null
    this._visibleBikesCache = null
    this.emitChange('role', { role: 'shop', prevRole, profile: this.workshopState.profile })
    return this.state
  }

  switchRole(rawTargetRole) {
    const targetRole = normalizeRole(rawTargetRole)
    if (!targetRole) return this.state
    const existingName = this.getNameForRole(targetRole)
    const currentDisplay = String(this.state?.profile?.displayName || '').trim()
    const profileUpdates = {}
    if (!existingName && !isBlankOrGenericDisplayName(currentDisplay)) {
      profileUpdates.displayName = currentDisplay
    }
    return this.setRole(targetRole, profileUpdates)
  }

  // ---------------------------------------------------------------------------
  // Job context: a dual-hat user (same person/device used as both Rider and
  // Workshop) accumulates both kinds of jobs in one local store. Every job is
  // classified into exactly one context so the two never mix in lists, counts,
  // chat or backup sync:
  //   - 'workshop': a job in MY workshop (created in Workshop mode, booked in
  //     by reception, walk-in desk check-in, or an external booking imported
  //     into my shop) — including my own bike booked into my own shop.
  //   - 'personal': a job where I am the customer (my bookings at other shops
  //     and shop jobs I track via a shared/tracking link).
  // New jobs are stamped with jobContext at creation/import; legacy jobs are
  // derived by getJobContext() from shopId/createdByRole/booking signals.
  // jobContext is device-relative and is stripped from per-job shared payloads
  // (see getPerHabitPayload) — the sending and receiving devices legitimately
  // classify the same shared job differently.
  // ---------------------------------------------------------------------------

  normalizeJobContext(rawContext) {
    const clean = String(rawContext || '').trim().toLowerCase()
    if (clean === 'workshop' || clean === 'shop') return 'workshop'
    if (clean === 'personal' || clean === 'customer' || clean === 'rider') return 'personal'
    return ''
  }

  getMyWorkshopShopId() {
    const profile = this.workshopState?.profile || this.state?.profile || {}
    const explicit = String(profile.shopId || '').trim()
    if (explicit) return explicit
    const shopName = String(profile.shopName || '').trim()
    if (shopName) return slugifyShopId(shopName)
    return ''
  }

  getJobContext(job) {
    if (!job || typeof job !== 'object') return 'personal'
    const explicit = this.normalizeJobContext(job.jobContext)
    if (explicit) return explicit
    const myShopId = this.getMyWorkshopShopId()
    const jobShopId = String(job.shopId || '').trim()
    if (myShopId && jobShopId && jobShopId === myShopId) return 'workshop'
    const created = normalizeRole(job.createdByRole)
    if (created === 'customer') {
      // External booking imported into this workshop (inbox imports carry
      // receivedAt); only reachable when myShopId is unknown on this device.
      if (this.isWorkshopStaffRole() && job.booking?.receivedAt) return 'workshop'
      return 'personal'
    }
    if (myShopId && jobShopId && jobShopId !== myShopId) return 'personal'
    const isExternalBooking = Boolean(
      job.booking &&
        !job.booking.selfBooked &&
        (job.booking.bookingRequestId ||
          job.booking.customerDropOffTime ||
          job.booking.status ||
          (job.sharing && job.sharing.enabled))
    )
    if (isExternalBooking) return 'personal'
    if (!this.isWorkshopStaffRole() && job.sharing && job.sharing.enabled) return 'personal'
    if (created === 'shop') return 'workshop'
    // Legacy / anonymous jobs with no origin signals belong to the current
    // device's context: workshop staff see them as workshop jobs, riders as
    // personal jobs.
    return this.isWorkshopStaffRole() ? 'workshop' : 'personal'
  }

  stampJobContextForCreation(job) {
    if (!job || typeof job !== 'object') return ''
    const existing = this.normalizeJobContext(job.jobContext)
    if (existing) {
      job.jobContext = existing
      return existing
    }
    // A job arriving with an explicit origin different from this device's
    // current role is an import from the other perspective (or legacy data):
    // classify it by derivation (shopId vs my shop, booking signals) instead
    // of blindly stamping it with the current role's context. Import paths
    // that know better set jobContext explicitly before saving.
    const created = normalizeRole(job.createdByRole)
    const current = normalizeRole(this.state?.role)
    if (created && current && created !== current) {
      // Imports may not carry shopId yet at stamp time (saveJob fills it in
      // afterwards); a staff device importing a job is importing it into its
      // own workshop, so derive against the effective shop id.
      const effectiveJob =
        current === 'shop' && !String(job.shopId || '').trim()
          ? { ...job, shopId: this.getMyWorkshopShopId() || this.getActiveShopId() }
          : job
      job.jobContext = this.getJobContext(effectiveJob)
      return job.jobContext
    }
    const myShopId = this.getMyWorkshopShopId()
    const targetShopId = String(job.shopId || '').trim()
    job.jobContext =
      this.isWorkshopStaffRole() || (myShopId && targetShopId && targetShopId === myShopId)
        ? 'workshop'
        : 'personal'
    return job.jobContext
  }

  getScopedSyncPayload(payload, domainOverride = null) {
    if (payload && typeof payload === 'object') {
      return payload
    }
    const domain =
      domainOverride ||
      (typeof this.getActiveDomain === 'function'
        ? this.getActiveDomain()
        : normalizeRole(this.state?.role) === 'customer'
          ? 'rider'
          : 'workshop')
    if (domain === 'rider' && typeof this.getRiderPayload === 'function') {
      return this.getRiderPayload()
    }
    if (typeof this.getWorkshopPayload === 'function') {
      return this.getWorkshopPayload()
    }
    return this.getPayloadFromState()
  }

  // Role-based job filtering for /jobs:
  // - 'shop' (Workshop): ONLY workshopStore jobs
  // - 'customer' (Rider): ONLY riderStore jobs

  getVisibleJobsForRole(roleOverride) {
    const role = normalizeRole(roleOverride || (this.state && this.state.role) || null)
    if (!role) return []
    const domain = role === 'shop' ? 'workshop' : 'rider'
    const domainState =
      typeof this.getDomainState === 'function' ? this.getDomainState(domain) : this.state
    const allJobs = (domainState && domainState.jobs) || []
    const rev = this._stateRev || 0
    const myShopId = role === 'shop' ? this.getMyWorkshopShopId() : ''
    let cache = this._visibleJobsCache
    if (
      !cache ||
      cache.rev !== rev ||
      cache.sourceRef !== allJobs ||
      cache.sourceLen !== allJobs.length ||
      cache.myShopId !== myShopId
    ) {
      cache = { rev, sourceRef: allJobs, sourceLen: allJobs.length, myShopId, byRole: new Map() }
      this._visibleJobsCache = cache
    }
    const cacheKey = role || '__none__'
    const hit = cache.byRole.get(cacheKey)
    if (hit) return hit
    let result
    if (role === 'shop') {
      result = allJobs.filter((job) => {
        if (!job) return false
        if (this.getJobContext(job) === 'workshop') return true
        if (myShopId && String(job.shopId || '').trim() === myShopId && job.sharing?.enabled) return true
        return false
      })
    } else if (role === 'customer') {
      result = allJobs.filter((job) => job && this.getJobContext(job) === 'personal')
    } else {
      result = []
    }
    cache.byRole.set(cacheKey, result)
    return result
  }

  getReceptionistInShopSummary() {
    const visibleJobs = (this.state?.jobs || []).filter((job) => {
      if (!job || this.getJobContext(job) !== 'workshop') return false
      const st = getStatus(job)
      return st !== 'Collected' && st !== 'filed'
    })
    const inShopJobs = []
    let pendingApproval = 0
    const counts = {
      totalInShop: 0,
      pendingApproval: 0,
      Ready: 0,
      AwaitingCustomer: 0,
      AwaitingParts: 0,
      ToDo: 0,
      Booked: 0
    }
    visibleJobs.forEach((job) => {
      if (job && job.booking && !job.booking.selfBooked && job.booking.status === 'pending') {
        pendingApproval++
        return
      }
      inShopJobs.push(job)
      const st = getStatus(job)
      if (counts[st] !== undefined) {
        counts[st]++
      }
    })
    counts.totalInShop = inShopJobs.length
    counts.pendingApproval = pendingApproval
    return {
      ...counts,
      finishedReadyCount: counts.Ready,
      jobs: inShopJobs
    }
  }
}
