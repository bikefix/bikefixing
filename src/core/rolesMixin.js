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
    const selectedCur = this.state?.selectedShopInfo?.currency || ''
    if (selectedCur) return normalizeCurrency(selectedCur)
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
    const profile = this.state?.profile || {}
    const roleNames = normalizeRoleNames(profile.roleNames)
    const currentRole = normalizeRole(this.state?.role)
    const currentDisplay = String(profile.displayName || '').trim()
    if (role === 'shop') {
      return (
        roleNames.shop ||
        (currentRole === 'shop' && !isBlankOrGenericDisplayName(currentDisplay)
          ? currentDisplay
          : '') ||
        String(profile.ownerName || '').trim()
      )
    }
    if (role === 'customer') {
      if (roleNames.customer) return roleNames.customer
      if (currentRole === 'customer' && !isBlankOrGenericDisplayName(currentDisplay)) {
        return currentDisplay
      }
    }
    return ''
  }

  setRole(rawRole, profileUpdates = {}) {
    const role = rawRole === null ? null : normalizeRole(rawRole)
    if (rawRole !== null && !role) {
      throw new Error('Role must be "workshop" ("shop"), "rider" ("customer"), or null')
    }
    const prevRole = normalizeRole(this.state?.role)
    const prevProfile = { ...(this.state.profile || {}) }
    const prevStaffNames = normalizeStaffNames(prevProfile.staffNames)
    const prevRoleNames = normalizeRoleNames(prevProfile.roleNames)
    this.state.role = role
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
    if (role === 'shop') {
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
    } else if (profileUpdates.shopId !== undefined) {
      mergedProfile.shopId = profileUpdates.shopId
    }
    if (mergedProfile.ownerName === undefined) {
      mergedProfile.ownerName = String(prevProfile.ownerName || '').trim()
    }
    if (role === 'customer') {
      const cleanName = String(mergedProfile.displayName || '').trim()
      if (!isBlankOrGenericDisplayName(cleanName)) {
        mergedRoleNames.customer = cleanName
      }
    }
    mergedProfile.staffNames = mergedStaffNames
    mergedProfile.roleNames = mergedRoleNames
    this.state.profile = mergedProfile
    // Switching from Workshop staff to Rider (or no role) starts the personal
    // context with no selected shop, so a previously selected/workshop shop is
    // not inherited. This must happen only on the role switch itself: within
    // the Rider role the selected shop persists across reloads (see
    // selectCustomerShopFromHome / booking flows), and an anonymous visitor
    // who picks a shop before onboarding keeps it (prevRole is null there).
    if (prevRole === 'shop' && role !== 'shop' && typeof this.setSelectedShop === 'function') {
      this.setSelectedShop('')
    }
    this.recordUpdateEvent({
      type: 'role_update',
      role,
      profile: this.state.profile
    })
    // Role and displayName are strictly device-local; only trigger remote sync if a shared shop profile field or staff directory actually changed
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
      role !== null &&
      (staffDirectoryChanged ||
        syncedProfileFields.some((k) => (prevProfile[k] || '') !== (mergedProfile[k] || '')))
    this.saveState(!sharedProfileChanged)
    this.emitChange('role', { role, profile: this.state.profile })
    return this.state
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
    const profile = this.state?.profile || {}
    const explicit = String(profile.shopId || '').trim()
    if (explicit) return explicit
    if (this.isWorkshopStaffRole()) {
      return slugifyShopId(String(profile.shopName || '').trim())
    }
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

  getScopedSyncPayload(payload) {
    const source = payload || this.getPayloadFromState()
    if (!source || !Array.isArray(source.jobs)) return source
    const role = normalizeRole(this.state?.role || source.role || null)
    if (!role) return source
    const wanted = role === 'shop' ? 'workshop' : 'personal'
    const jobs = source.jobs.filter((job) => {
      if (!job) return false
      if (this.getJobContext(job) === wanted) return true
      // Legacy jobs with no origin signals at all (pre-context data) travel
      // with either sync channel rather than being dropped by scoping.
      return (
        !this.normalizeJobContext(job.jobContext) &&
        !normalizeRole(job.createdByRole) &&
        !String(job.shopId || '').trim() &&
        !job.booking &&
        !(job.sharing && job.sharing.enabled)
      )
    })
    if (jobs.length === source.jobs.length) return source
    return { ...source, jobs }
  }

  // Role-based job filtering for /jobs:
  // - 'shop' (Workshop): ONLY workshop-context jobs (filtered by status tabs)
  // - 'customer' (Rider): ONLY personal-context jobs (no shop queues/lists)

  getVisibleJobsForRole(roleOverride) {
    const role = normalizeRole(roleOverride || (this.state && this.state.role) || null)
    const allJobs = (this.state && this.state.jobs) || []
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
        // A job shared into / booked at my workshop is visible to my workshop
        // even when it was stamped 'personal' on the originating customer
        // device (device-relative job context).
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
