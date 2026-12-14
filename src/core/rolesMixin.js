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
import { createInitialState } from './stateSchema.js'

export class RolesMethods {
  hasRole() {
    return Boolean(this.state && normalizeRole(this.state.role))
  }

  isWorkshopStaffRole(roleOverride) {
    const role = normalizeRole(roleOverride !== undefined ? roleOverride : this.state?.role)
    return role === 'shop'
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

  // Role-based job filtering for /jobs:
  // - 'shop' (Workshop): full list of all workshop jobs (filtered by top-bar status tabs)
  // - 'customer' (Rider): ONLY their own jobs (no shop queues/lists)

  getVisibleJobsForRole(roleOverride) {
    const role = normalizeRole(roleOverride || (this.state && this.state.role) || null)
    const allJobs = (this.state && this.state.jobs) || []
    if (role === 'shop') {
      return [...allJobs]
    }
    if (role === 'customer') {
      const custName = (this.state?.profile?.displayName || '').trim().toLowerCase()
      const myBikeIds = new Set((this.state?.bikes || []).map((b) => b.id))
      return allJobs.filter((job) => {
        if (!job) return false
        if (job.createdByRole === 'customer') return true
        if (job.sharing && job.sharing.enabled) return true
        if (job.bike && myBikeIds.has(job.bike)) return true
        if (
          custName &&
          !isBlankOrGenericDisplayName(custName) &&
          job.customer?.name &&
          job.customer.name.trim().toLowerCase() === custName
        ) {
          return true
        }
        // Fallback: if created locally on this rider device without a shop tag
        if (normalizeRole(job.createdByRole) !== 'shop') {
          return true
        }
        return false
      })
    }
    return []
  }

  getReceptionistInShopSummary() {
    const visibleJobs = (this.state?.jobs || []).filter((job) => {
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
