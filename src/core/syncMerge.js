import {
  CURRENT_YEAR,
  STATUSES,
  getStatus,
  isBlankOrGenericDisplayName,
  normalizeRole,
  normalizeStaffNames,
  mergeStaffNames,
  normalizeRoleNames
} from './geoPricing.js'
import {
  derivePartStates,
  getAwaitingPartEntries,
  mergePartEventLists
} from './partEvents.js'
import { normalizeLanSyncDiscovery } from './lanDiscovery.js'

export function splitPayloadIntoBuckets(payload, currentYear = CURRENT_YEAR) {
  const src = payload || {}
  const updatedAt = typeof src.updatedAt === 'number' ? src.updatedAt : Date.now()
  const jobsList = Array.isArray(src.jobs)
    ? src.jobs
    : Array.isArray(src.habits)
      ? src.habits
      : []
  const deletedJobs = Array.isArray(src.deletedJobIds)
    ? src.deletedJobIds
    : Array.isArray(src.deletedHabitIds)
      ? src.deletedHabitIds
      : []
  return {
    jobs: {
      version: 3,
      bucket: 'jobs',
      updatedAt,
      role: src.role || null,
      profile: src.profile ? { ...src.profile } : {},
      customerLocation: src.customerLocation ? { ...src.customerLocation } : undefined,
      jobs: jobsList,
      deletedJobIds: deletedJobs,
      ...(Array.isArray(src.directChats) && src.directChats.length > 0
        ? { directChats: src.directChats }
        : {}),
      ...(Array.isArray(src.deletedDirectChatIds) && src.deletedDirectChatIds.length > 0
        ? { deletedDirectChatIds: src.deletedDirectChatIds }
        : {}),
      updateLog: Array.isArray(src.updateLog) ? src.updateLog : [],
      selectedJobId: src.selectedJobId || src.selectedHabitId || 'all',
      selectedYear: src.selectedYear || currentYear,
      showQuickLogOnStartup: Boolean(src.showQuickLogOnStartup),
      backgroundSync: Boolean(src.backgroundSync),
      dayBoundaryMode: src.dayBoundaryMode || 'midnight',
      ...(src.lanSyncDiscovery !== undefined
        ? { lanSyncDiscovery: normalizeLanSyncDiscovery(src.lanSyncDiscovery) }
        : {}),
      allPreferences: src.allPreferences ? { ...src.allPreferences } : undefined
    },
    bikes: {
      version: 3,
      bucket: 'bikes',
      updatedAt,
      bikes: Array.isArray(src.bikes) ? src.bikes : [],
      deletedBikeIds: Array.isArray(src.deletedBikeIds) ? src.deletedBikeIds : [],
      customers: Array.isArray(src.customers) ? src.customers : [],
      deletedCustomerIds: Array.isArray(src.deletedCustomerIds) ? src.deletedCustomerIds : []
    },
    parts: {
      version: 3,
      bucket: 'parts',
      updatedAt,
      profile: src.profile
        ? {
            shopId: src.profile.shopId || '',
            shopName: src.profile.shopName || '',
            ownerName: src.profile.ownerName || '',
            staffNames: normalizeStaffNames(src.profile.staffNames),
            openingHours: src.profile.openingHours || '',
            geohash: src.profile.geohash || '',
            phone: src.profile.phone || '',
            email: src.profile.email || '',
            businessAddress: src.profile.businessAddress || '',
            vatNumber: src.profile.vatNumber || '',
            paymentTerms: src.profile.paymentTerms || '',
            currency: src.profile.currency || '',
            defaultReadyMessage: src.profile.defaultReadyMessage || '',
            bookingEncryptionPublicKey: src.profile.bookingEncryptionPublicKey || '',
            bookingEncryptionPrivateKeyJwk: src.profile.bookingEncryptionPrivateKeyJwk || '',
            instantBookingEnabled: Boolean(src.profile.instantBookingEnabled),
            instantBookingSince: String(src.profile.instantBookingSince || '').trim(),
            instantBookingUpdatedAt: Number(src.profile.instantBookingUpdatedAt || 0) || 0,
            displayName: src.profile.displayName || ''
          }
        : {},
      parts: Array.isArray(src.parts) ? src.parts : [],
      privateParts:
        src.privateParts && typeof src.privateParts === 'object' ? { ...src.privateParts } : {},
      deletedPartIds: Array.isArray(src.deletedPartIds) ? src.deletedPartIds : []
    },
    pages: {
      version: 3,
      bucket: 'pages',
      updatedAt,
      shopPages: Array.isArray(src.shopPages) ? src.shopPages : [],
      deletedShopPageIds: Array.isArray(src.deletedShopPageIds) ? src.deletedShopPageIds : []
    }
  }
}


export function assembleBucketsIntoPayload(bucketMap = {}, currentYear = CURRENT_YEAR) {
  const jobsB = bucketMap.jobs || {}
  const bikesB = bucketMap.bikes || {}
  const partsB = bucketMap.parts || {}
  const pagesB = bucketMap.pages || {}
  const updatedAt =
    Math.max(
      jobsB.updatedAt || 0,
      bikesB.updatedAt || 0,
      partsB.updatedAt || 0,
      pagesB.updatedAt || 0
    ) || Date.now()
  const jobsProfile = jobsB.profile || {}
  const partsProfile = partsB.profile || {}
  const pickBucketProfile = (key) => {
    const a = jobsProfile[key]
    if (a !== undefined && a !== null && String(a).trim() !== '') return a
    const b = partsProfile[key]
    if (b !== undefined && b !== null && String(b).trim() !== '') return b
    return ''
  }
  const mergedProfile = {
    ...partsProfile,
    ...jobsProfile,
    displayName: pickBucketProfile('displayName'),
    ownerName: pickBucketProfile('ownerName'),
    staffNames: mergeStaffNames(jobsProfile.staffNames, partsProfile.staffNames),
    roleNames: normalizeRoleNames(jobsProfile.roleNames || partsProfile.roleNames),
    shopName: pickBucketProfile('shopName'),
    shopId: pickBucketProfile('shopId'),
    phone: pickBucketProfile('phone'),
    email: pickBucketProfile('email'),
    openingHours: pickBucketProfile('openingHours'),
    geohash: pickBucketProfile('geohash'),
    businessAddress: pickBucketProfile('businessAddress'),
    vatNumber: pickBucketProfile('vatNumber'),
    paymentTerms: pickBucketProfile('paymentTerms'),
    currency: pickBucketProfile('currency'),
    bookingEncryptionPublicKey: pickBucketProfile('bookingEncryptionPublicKey'),
    bookingEncryptionPrivateKeyJwk: pickBucketProfile('bookingEncryptionPrivateKeyJwk'),
    instantBookingEnabled: Boolean(
      (Number(jobsProfile.instantBookingUpdatedAt || 0) || 0) >=
        (Number(partsProfile.instantBookingUpdatedAt || 0) || 0)
        ? jobsProfile.instantBookingEnabled ?? partsProfile.instantBookingEnabled
        : partsProfile.instantBookingEnabled ?? jobsProfile.instantBookingEnabled
    ),
    instantBookingSince:
      (Number(jobsProfile.instantBookingUpdatedAt || 0) || 0) >=
      (Number(partsProfile.instantBookingUpdatedAt || 0) || 0)
        ? String(jobsProfile.instantBookingSince || partsProfile.instantBookingSince || '').trim()
        : String(partsProfile.instantBookingSince || jobsProfile.instantBookingSince || '').trim(),
    instantBookingUpdatedAt: Math.max(
      Number(jobsProfile.instantBookingUpdatedAt || 0) || 0,
      Number(partsProfile.instantBookingUpdatedAt || 0) || 0
    )
  }
  const jobsList = Array.isArray(jobsB.jobs)
    ? jobsB.jobs
    : Array.isArray(jobsB.habits)
      ? jobsB.habits
      : []
  const deletedJobIds = Array.isArray(jobsB.deletedJobIds)
    ? jobsB.deletedJobIds
    : Array.isArray(jobsB.deletedHabitIds)
      ? jobsB.deletedHabitIds
      : []
  return {
    version: 3,
    updatedAt,
    role: jobsB.role || null,
    profile: mergedProfile,
    ...(jobsB.customerLocation ? { customerLocation: { ...jobsB.customerLocation } } : {}),
    jobs: jobsList,
    deletedJobIds,
    ...(Array.isArray(jobsB.directChats) && jobsB.directChats.length > 0
      ? { directChats: jobsB.directChats }
      : {}),
    ...(jobsB.lanSyncDiscovery !== undefined
      ? { lanSyncDiscovery: normalizeLanSyncDiscovery(jobsB.lanSyncDiscovery) }
      : {}),
    ...(Array.isArray(jobsB.deletedDirectChatIds) && jobsB.deletedDirectChatIds.length > 0
      ? { deletedDirectChatIds: jobsB.deletedDirectChatIds }
      : {}),
    updateLog: Array.isArray(jobsB.updateLog) ? jobsB.updateLog : [],
    selectedJobId: jobsB.selectedJobId || jobsB.selectedHabitId || 'all',
    selectedYear: jobsB.selectedYear || currentYear,
    ...(jobsB.showQuickLogOnStartup !== undefined
      ? { showQuickLogOnStartup: Boolean(jobsB.showQuickLogOnStartup) }
      : {}),
    ...(jobsB.backgroundSync !== undefined
      ? { backgroundSync: Boolean(jobsB.backgroundSync) }
      : {}),
    ...(jobsB.dayBoundaryMode ? { dayBoundaryMode: jobsB.dayBoundaryMode } : {}),
    ...(jobsB.allPreferences ? { allPreferences: { ...jobsB.allPreferences } } : {}),
    bikes: Array.isArray(bikesB.bikes) ? bikesB.bikes : [],
    deletedBikeIds: Array.isArray(bikesB.deletedBikeIds) ? bikesB.deletedBikeIds : [],
    customers: Array.isArray(bikesB.customers) ? bikesB.customers : [],
    deletedCustomerIds: Array.isArray(bikesB.deletedCustomerIds) ? bikesB.deletedCustomerIds : [],
    parts: Array.isArray(partsB.parts) ? partsB.parts : [],
    privateParts:
      partsB.privateParts && typeof partsB.privateParts === 'object'
        ? { ...partsB.privateParts }
        : {},
    deletedPartIds: Array.isArray(partsB.deletedPartIds) ? partsB.deletedPartIds : [],
    shopPages: Array.isArray(pagesB.shopPages) ? pagesB.shopPages : [],
    deletedShopPageIds: Array.isArray(pagesB.deletedShopPageIds) ? pagesB.deletedShopPageIds : []
  }
}


function collectDeletedServiceSet(...sources) {
  const deleted = new Set()
  sources.forEach((src) => {
    if (!src || !Array.isArray(src.deletedServiceIds)) return
    src.deletedServiceIds.forEach((id) => {
      if (id) deleted.add(id)
    })
  })
  return deleted
}

function mergeJobServices(primarySvcs, secondarySvcs, deletedServiceSet = null) {
  const svcMap = new Map()
  ;(secondarySvcs || []).forEach((s, idx) => {
    if (!s) return
    if (deletedServiceSet && s.id && deletedServiceSet.has(s.id)) return
    const key = s.id || `${s.title || ''}_${s.type || ''}_${idx}`
    svcMap.set(key, s)
  })
  ;(primarySvcs || []).forEach((s, idx) => {
    if (!s) return
    if (deletedServiceSet && s.id && deletedServiceSet.has(s.id)) return
    const key = s.id || `${s.title || ''}_${s.type || ''}_${idx}`
    svcMap.set(key, s)
  })
  return Array.from(svcMap.values())
}

function mergeJobLogs(primaryLogs, secondaryLogs) {
  const pLogs = primaryLogs || {}
  const sLogs = secondaryLogs || {}
  const mergedLogs = { ...sLogs, ...pLogs }
  Object.keys(mergedLogs).forEach((dateKey) => {
    const pl = pLogs[dateKey]
    const sl = sLogs[dateKey]
    if (pl && sl) {
      mergedLogs[dateKey] = {
        count: Math.max(pl.count || 0, sl.count || 0),
        note: pl.note && String(pl.note).trim() ? pl.note : sl.note || '',
        ...(pl.status || sl.status ? { status: pl.status || sl.status } : {})
      }
    }
  })
  return mergedLogs
}

function mergeJobRecord(
  primary,
  secondary,
  { preserveHighestStatuses = true, unionServices = true } = {}
) {
  const pClone = JSON.parse(JSON.stringify(primary))
  const deletedServiceSet = collectDeletedServiceSet(primary, secondary)
  const mergedBooking = mergeJobBooking(pClone.booking, secondary.booking)
  const mergedSharing = mergeJobSharing(pClone.sharing, secondary.sharing)
  const mergedSignOff = mergeJobSignOff(pClone.signOff, secondary.signOff)
  const mergedServices = unionServices
    ? mergeJobServices(pClone.services, secondary.services, deletedServiceSet)
    : (Array.isArray(pClone.services) ? pClone.services : []).filter(
        (s) => s && !(deletedServiceSet.size > 0 && s.id && deletedServiceSet.has(s.id))
      )
  const mergedChatClearedAt = Math.max(
    Number(pClone.chatClearedAt || 0) || 0,
    Number(secondary.chatClearedAt || 0) || 0
  )
  const rawChat = { ...(secondary.chat || {}), ...(pClone.chat || {}) }
  const mergedChat = {}
  Object.keys(rawChat).forEach((k) => {
    const entry = rawChat[k]
    if (!entry) return
    const ts = Number(entry.timestamp || 0) || parseInt(String(k).split('-')[0], 10) || 0
    if (mergedChatClearedAt > 0 && ts <= mergedChatClearedAt) return
    mergedChat[k] = entry
  })
  const mergedEnd = (() => {
    const pEnd = pClone.conversationEnded
    const sEnd = secondary.conversationEnded
    if (!pEnd && !sEnd) return null
    const newest = (pEnd?.endedAt || 0) >= (sEnd?.endedAt || 0) ? pEnd : sEnd
    if (mergedChatClearedAt > 0 && (Number(newest?.endedAt || 0) || 0) <= mergedChatClearedAt) {
      return null
    }
    const hasNewerMessage = Object.values(mergedChat).some(
      (m) => m && (Number(m.timestamp || 0) || 0) > (Number(newest?.endedAt || 0) || 0)
    )
    return hasNewerMessage ? null : { ...newest }
  })()
  const merged = {
    ...secondary,
    ...pClone,
    ...(mergedBooking ? { booking: mergedBooking } : {}),
    ...(mergedSharing ? { sharing: mergedSharing } : {}),
    ...(mergedSignOff ? { signOff: mergedSignOff } : {}),
    ...(mergedChatClearedAt > 0 ? { chatClearedAt: mergedChatClearedAt } : {}),
    ...(mergedEnd ? { conversationEnded: mergedEnd } : {}),
    services: mergedServices,
    chat: mergedChat,
    logs: mergeJobLogs(pClone.logs, secondary.logs)
  }
  if (typeof pClone.chatDraft === 'string' && pClone.chatDraft) {
    merged.chatDraft = pClone.chatDraft
  } else {
    delete merged.chatDraft
  }
  const mergedPartEvents = mergePartEventLists(pClone, secondary)
  const mergedPartStates = derivePartStates({ partEvents: mergedPartEvents })
  const mergedAwaitingParts = getAwaitingPartEntries(mergedPartStates)
  if (mergedAwaitingParts.length > 0) merged.awaitingParts = mergedAwaitingParts
  else delete merged.awaitingParts
  if (mergedPartEvents.length > 0) merged.partEvents = mergedPartEvents
  else if (Array.isArray(pClone.partEvents) || Array.isArray(secondary.partEvents)) {
    merged.partEvents = []
  }
  if (!mergedEnd && merged.conversationEnded) {
    delete merged.conversationEnded
  }
  if (deletedServiceSet.size > 0) {
    merged.deletedServiceIds = Array.from(deletedServiceSet).sort()
  } else {
    delete merged.deletedServiceIds
  }
  if (preserveHighestStatuses) {
    STATUSES.forEach((st) => {
      if (secondary[st] && (!merged[st] || secondary[st] > merged[st])) {
        merged[st] = secondary[st]
      }
    })
  }
  if (STATUSES.some((st) => merged[st])) {
    merged.status = getStatus(merged)
  }
  if (
    merged.signOff &&
    Array.isArray(merged.signOff.services) &&
    merged.status !== 'Collected' &&
    merged.status !== 'filed' &&
    !signOffMatchesServices(merged.signOff, merged.services)
  ) {
    delete merged.signOff
  }
  return merged
}

function mergeJobBooking(primaryB, secondaryB) {
  if (!primaryB && !secondaryB) return undefined
  if (!primaryB) return { ...secondaryB }
  if (!secondaryB) return { ...primaryB }
  const pDec = Number(primaryB.decidedAt || 0) || 0
  const sDec = Number(secondaryB.decidedAt || 0) || 0
  return sDec > pDec ? { ...primaryB, ...secondaryB } : { ...secondaryB, ...primaryB }
}

function mergeJobSharing(primaryS, secondaryS) {
  if (!primaryS && !secondaryS) return undefined
  const base = { ...(secondaryS || {}), ...(primaryS || {}) }
  const editorSecret = primaryS?.editorSecret || secondaryS?.editorSecret || ''
  if (editorSecret) base.editorSecret = editorSecret
  return base
}

function signOffMatchesServices(signOff, services) {
  if (!signOff) return true
  const normalizeKeys = (list) =>
    (Array.isArray(list) ? list : [])
      .map((srv) =>
        JSON.stringify({
          title: String(srv?.title || '').trim(),
          type: String(srv?.type || 'service').trim(),
          num: Number(srv?.num || 1) || 1,
          price: Math.round((Number(srv?.price || 0) || 0) * 100) / 100
        })
      )
      .sort()
  const currentKeys = normalizeKeys(services)
  const signedKeys = normalizeKeys(signOff.services)
  return (
    currentKeys.length === signedKeys.length &&
    currentKeys.every((key, idx) => key === signedKeys[idx])
  )
}

function mergeJobSignOff(primarySo, secondarySo) {
  const pValid = Boolean(primarySo && primarySo.signedAt && primarySo.signature)
  const sValid = Boolean(secondarySo && secondarySo.signedAt && secondarySo.signature)
  if (pValid && sValid) {
    return Number(secondarySo.signedAt) > Number(primarySo.signedAt)
      ? { ...secondarySo }
      : { ...primarySo }
  }
  if (pValid) return { ...primarySo }
  if (sValid) return { ...secondarySo }
  return undefined
}

export function mergeStatePayloads(
  localPayload,
  remotePayload,
  currentYear = CURRENT_YEAR,
  options = {}
) {
  if (!localPayload) return remotePayload
  if (!remotePayload) return localPayload

  const localDel = localPayload.deletedHabitIds || localPayload.deletedJobIds || []
  const remoteDel = remotePayload.deletedHabitIds || remotePayload.deletedJobIds || []
  const mergedDeletedHabitIds = Array.from(new Set([...localDel, ...remoteDel]))
  const deletedSet = mergedDeletedHabitIds.length > 0 ? new Set(mergedDeletedHabitIds) : null

  const localDelBikes = localPayload.deletedBikeIds || []
  const remoteDelBikes = remotePayload.deletedBikeIds || []
  const mergedDeletedBikeIds = Array.from(new Set([...localDelBikes, ...remoteDelBikes]))
  const deletedBikeSet = mergedDeletedBikeIds.length > 0 ? new Set(mergedDeletedBikeIds) : null

  const localDelCustomers = localPayload.deletedCustomerIds || []
  const remoteDelCustomers = remotePayload.deletedCustomerIds || []
  const mergedDeletedCustomerIds = Array.from(
    new Set([...localDelCustomers, ...remoteDelCustomers])
  )
  const deletedCustomerSet =
    mergedDeletedCustomerIds.length > 0 ? new Set(mergedDeletedCustomerIds) : null

  const localDelParts = localPayload.deletedPartIds || []
  const remoteDelParts = remotePayload.deletedPartIds || []
  const mergedDeletedPartIds = Array.from(new Set([...localDelParts, ...remoteDelParts]))
  const deletedPartSet = mergedDeletedPartIds.length > 0 ? new Set(mergedDeletedPartIds) : null

  const localDelShopPages = localPayload.deletedShopPageIds || []
  const remoteDelShopPages = remotePayload.deletedShopPageIds || []
  const mergedDeletedShopPageIds = Array.from(
    new Set([...localDelShopPages, ...remoteDelShopPages])
  )
  const deletedShopPageSet =
    mergedDeletedShopPageIds.length > 0 ? new Set(mergedDeletedShopPageIds) : null

  const localDelDirectChats = localPayload.deletedDirectChatIds || []
  const remoteDelDirectChats = remotePayload.deletedDirectChatIds || []
  const mergedDeletedDirectChatIds = Array.from(
    new Set([...localDelDirectChats, ...remoteDelDirectChats])
  )
  const deletedDirectChatSet =
    mergedDeletedDirectChatIds.length > 0 ? new Set(mergedDeletedDirectChatIds) : null

  const localJobs = localPayload.jobs || localPayload.habits || []
  const remoteJobs = remotePayload.jobs || remotePayload.habits || []
  const localRole = normalizeRole(localPayload.role)
  const remoteRole = normalizeRole(remotePayload.role)
  const localIsUnconfigured =
    !localRole &&
    localJobs.length === 0 &&
    (!Array.isArray(localPayload.bikes) || localPayload.bikes.length === 0) &&
    (!Array.isArray(localPayload.customers) || localPayload.customers.length === 0) &&
    !String(localPayload.profile?.shopName || '').trim() &&
    isBlankOrGenericDisplayName(localPayload.profile?.displayName)
  const remoteHasData = Boolean(
    remoteRole ||
      remoteJobs.length > 0 ||
      (Array.isArray(remotePayload.bikes) && remotePayload.bikes.length > 0) ||
      (Array.isArray(remotePayload.customers) && remotePayload.customers.length > 0) ||
      (Array.isArray(remotePayload.parts) && remotePayload.parts.length > 0) ||
      String(remotePayload.profile?.shopName || '').trim()
  )
  const conflictStrategy =
    options && ['local', 'cloud', 'ask', 'latest'].includes(options.conflictStrategy)
      ? options.conflictStrategy
      : 'latest'
  const lastSyncedAt = Number(options?.lastSyncedAt || 0) || 0
  const localDirty = options?.localDirty !== undefined ? Boolean(options.localDirty) : true

  const shouldPreferRemote = (localTs, remoteTs) => {
    if (localIsUnconfigured && remoteHasData) return true
    if (!localDirty) return lastSyncedAt === 0 || (remoteTs || 0) >= (localTs || 0)
    if (conflictStrategy === 'latest') {
      return (remoteTs || 0) >= (localTs || 0)
    }
    const localChanged = lastSyncedAt === 0 || (localTs || 0) > lastSyncedAt
    const remoteChanged = lastSyncedAt === 0 || (remoteTs || 0) > lastSyncedAt
    if (!localChanged && !remoteChanged) return (remoteTs || 0) >= (localTs || 0)
    if (!localChanged && remoteChanged) return true
    if (localChanged && !remoteChanged) return false
    return conflictStrategy === 'cloud'
  }

  const remoteIsNewer = shouldPreferRemote(localPayload.updatedAt, remotePayload.updatedAt)

  const primaryProfile = remoteIsNewer ? remotePayload.profile || {} : localPayload.profile || {}
  const secondaryProfile = remoteIsNewer ? localPayload.profile || {} : remotePayload.profile || {}
  const pickNonEmpty = (key) => {
    const a = primaryProfile[key]
    if (a !== undefined && a !== null && String(a).trim() !== '') return a
    const b = secondaryProfile[key]
    if (b !== undefined && b !== null && String(b).trim() !== '') return b
    return ''
  }
  const localDisplayName = String(
    (localPayload.profile && localPayload.profile.displayName) || ''
  ).trim()
  const remoteDisplayName = String(
    (remotePayload.profile && remotePayload.profile.displayName) || ''
  ).trim()
  const extractOwnerName = (payload, fallbackDisplay) => {
    const explicit = String((payload.profile && payload.profile.ownerName) || '').trim()
    if (explicit) return explicit
    if (
      normalizeRole(payload.role) === 'shop' &&
      String((payload.profile && payload.profile.shopName) || '').trim() &&
      !isBlankOrGenericDisplayName(fallbackDisplay)
    ) {
      return fallbackDisplay
    }
    return ''
  }
  const localExplicitOwner = String((localPayload.profile && localPayload.profile.ownerName) || '').trim()
  const remoteExplicitOwner = String((remotePayload.profile && remotePayload.profile.ownerName) || '').trim()
  const localOwnerName = extractOwnerName(localPayload, localDisplayName)
  const remoteOwnerName = extractOwnerName(remotePayload, remoteDisplayName)
  const mergedOwnerName =
    localExplicitOwner && !remoteExplicitOwner
      ? localExplicitOwner
      : remoteExplicitOwner && !localExplicitOwner
        ? remoteExplicitOwner
        : remoteIsNewer
          ? remoteOwnerName || localOwnerName
          : localOwnerName || remoteOwnerName

  // Device-local role & user name:
  // - If this device already has a role/custom user name, preserve it.
  // - If this device is fresh/blank, match the synced role's displayName; they can change it locally afterwards.
  const mergedRole = localRole || remoteRole || null
  const matchRemoteDisplay =
    !localRole &&
    mergedRole &&
    mergedRole === remoteRole &&
    !isBlankOrGenericDisplayName(remoteDisplayName)
  const mergedDisplayName = !isBlankOrGenericDisplayName(localDisplayName)
    ? localDisplayName
    : matchRemoteDisplay
      ? remoteDisplayName
      : mergedOwnerName ||
        (!isBlankOrGenericDisplayName(remoteDisplayName)
          ? remoteDisplayName
          : localDisplayName || remoteDisplayName)

  const mergedPublishAt = Math.max(
    Number(localPayload.profile?.lastPublicPublishAt || 0) || 0,
    Number(remotePayload.profile?.lastPublicPublishAt || 0) || 0
  )
  const mergedStaffNames = mergeStaffNames(
    localPayload.profile?.staffNames,
    remotePayload.profile?.staffNames
  )
  const localRoleNames = normalizeRoleNames(localPayload.profile?.roleNames)
  const remoteRoleNames = normalizeRoleNames(remotePayload.profile?.roleNames)
  const cleanLocalDisplay = !isBlankOrGenericDisplayName(localDisplayName) ? localDisplayName : ''
  const mergedRoleNames = {
    shop:
      localRoleNames.shop ||
      (localRole === 'shop' && cleanLocalDisplay ? cleanLocalDisplay : '') ||
      mergedOwnerName ||
      remoteRoleNames.shop ||
      '',
    customer:
      localRoleNames.customer ||
      (localRole === 'customer' && cleanLocalDisplay ? cleanLocalDisplay : '') ||
      remoteRoleNames.customer ||
      ''
  }
  const localInstantTs = Number(localPayload.profile?.instantBookingUpdatedAt || 0) || 0
  const remoteInstantTs = Number(remotePayload.profile?.instantBookingUpdatedAt || 0) || 0
  const instantWinner =
    remoteInstantTs > localInstantTs
      ? remotePayload.profile || {}
      : localInstantTs > remoteInstantTs
        ? localPayload.profile || {}
        : primaryProfile
  const mergedInstantUpdatedAt = Math.max(localInstantTs, remoteInstantTs)
  const mergedInstantEnabled = Boolean(instantWinner.instantBookingEnabled)
  const mergedInstantSince = mergedInstantEnabled
    ? String(instantWinner.instantBookingSince || '').trim()
    : ''

  const mergedProfile = {
    ...secondaryProfile,
    ...primaryProfile,
    displayName: mergedDisplayName,
    ownerName: mergedOwnerName,
    staffNames: mergedStaffNames,
    roleNames: mergedRoleNames,
    shopName: pickNonEmpty('shopName'),
    shopId: pickNonEmpty('shopId'),
    phone: pickNonEmpty('phone'),
    email: pickNonEmpty('email'),
    openingHours: pickNonEmpty('openingHours'),
    geohash: pickNonEmpty('geohash'),
    businessAddress: pickNonEmpty('businessAddress'),
    vatNumber: pickNonEmpty('vatNumber'),
    paymentTerms: pickNonEmpty('paymentTerms'),
    currency: pickNonEmpty('currency'),
    bookingEncryptionPublicKey: pickNonEmpty('bookingEncryptionPublicKey'),
    bookingEncryptionPrivateKeyJwk: pickNonEmpty('bookingEncryptionPrivateKeyJwk'),
    instantBookingEnabled: mergedInstantEnabled,
    instantBookingSince: mergedInstantSince,
    instantBookingUpdatedAt: mergedInstantUpdatedAt,
    ...(mergedPublishAt > 0 ? { lastPublicPublishAt: mergedPublishAt } : {})
  }

  // Merge customerLocation (preferring whichever side has the newer customerLocation.updatedAt,
  // or non-empty geohash / payload updatedAt as tiebreaker)
  const localLoc = localPayload.customerLocation || null
  const remoteLoc = remotePayload.customerLocation || null
  let mergedCustomerLocation
  if (localLoc || remoteLoc) {
    const localLocTs = Number(localLoc?.updatedAt || 0) || 0
    const remoteLocTs = Number(remoteLoc?.updatedAt || 0) || 0
    const preferRemoteLoc =
      remoteLocTs > localLocTs ||
      (remoteLocTs === localLocTs &&
        ((remoteLoc?.geohash && !localLoc?.geohash) || (remoteIsNewer && Boolean(remoteLoc))))
    const primaryLoc = preferRemoteLoc ? remoteLoc || {} : localLoc || {}
    const secondaryLoc = preferRemoteLoc ? localLoc || {} : remoteLoc || {}
    mergedCustomerLocation = {
      geohash: primaryLoc.geohash || secondaryLoc.geohash || '',
      autoUpdateOnVisit: Boolean(
        primaryLoc.autoUpdateOnVisit !== undefined
          ? primaryLoc.autoUpdateOnVisit
          : secondaryLoc.autoUpdateOnVisit
      ),
      autoDownloadNearby: Boolean(
        primaryLoc.autoDownloadNearby !== undefined
          ? primaryLoc.autoDownloadNearby
          : secondaryLoc.autoDownloadNearby
      ),
      radiusKm:
        Number(primaryLoc.radiusKm) > 0
          ? Number(primaryLoc.radiusKm)
          : Number(secondaryLoc.radiusKm) > 0
            ? Number(secondaryLoc.radiusKm)
            : 15,
      updatedAt: Math.max(localLocTs, remoteLocTs)
    }
  }

  const pickSetting = (key, defaultVal) => {
    const primary = remoteIsNewer ? remotePayload : localPayload
    const secondary = remoteIsNewer ? localPayload : remotePayload
    if (primary[key] !== undefined) return primary[key]
    if (secondary[key] !== undefined) return secondary[key]
    return defaultVal
  }
  const localLanSyncDiscovery = localPayload.lanSyncDiscovery
  const remoteLanSyncDiscovery = remotePayload.lanSyncDiscovery
  let lanSyncDiscovery
  if (localLanSyncDiscovery !== undefined && remoteLanSyncDiscovery !== undefined) {
    const localDiscoveryTs = Number(localLanSyncDiscovery?.updatedAt || 0) || 0
    const remoteDiscoveryTs = Number(remoteLanSyncDiscovery?.updatedAt || 0) || 0
    lanSyncDiscovery =
      remoteDiscoveryTs > localDiscoveryTs ||
      (remoteDiscoveryTs === localDiscoveryTs && remoteIsNewer)
        ? remoteLanSyncDiscovery
        : localLanSyncDiscovery
  } else {
    lanSyncDiscovery = localLanSyncDiscovery ?? remoteLanSyncDiscovery
  }

  const primaryPrefs = remoteIsNewer
    ? remotePayload.allPreferences || {}
    : localPayload.allPreferences || {}
  const secondaryPrefs = remoteIsNewer
    ? localPayload.allPreferences || {}
    : remotePayload.allPreferences || {}
  const localNotifPrefs = localPayload.allPreferences?.notificationPrefs
  const remoteNotifPrefs = remotePayload.allPreferences?.notificationPrefs
  let mergedNotifPrefs
  if (localNotifPrefs || remoteNotifPrefs) {
    const lTs = Number(localNotifPrefs?.updatedAt || 0) || 0
    const rTs = Number(remoteNotifPrefs?.updatedAt || 0) || 0
    mergedNotifPrefs =
      rTs > lTs || (rTs === lTs && remoteIsNewer && remoteNotifPrefs)
        ? { ...remoteNotifPrefs }
        : { ...(localNotifPrefs || remoteNotifPrefs) }
  }
  const localFeatureOpts = localPayload.allPreferences?.featureOptions
  const remoteFeatureOpts = remotePayload.allPreferences?.featureOptions
  let mergedFeatureOpts
  if (localFeatureOpts || remoteFeatureOpts) {
    const out = { syncScopes: {}, keyUpdatedAt: {}, updatedAt: 0 }
    const lScopes = localFeatureOpts?.syncScopes || {}
    const rScopes = remoteFeatureOpts?.syncScopes || {}
    const lTsMap = localFeatureOpts?.keyUpdatedAt || {}
    const rTsMap = remoteFeatureOpts?.keyUpdatedAt || {}
    const candidateKeys = new Set([
      ...Object.keys(localFeatureOpts || {}),
      ...Object.keys(remoteFeatureOpts || {}),
      ...Object.keys(lScopes),
      ...Object.keys(rScopes)
    ])
    candidateKeys.forEach((k) => {
      if (k === 'syncScopes' || k === 'keyUpdatedAt' || k === 'updatedAt' || k === 'values') return
      const lSynced = lScopes[k] === 'sync' && localFeatureOpts?.[k] !== undefined
      const rSynced = rScopes[k] === 'sync' && remoteFeatureOpts?.[k] !== undefined
      if (!lSynced && !rSynced) return
      const lTs = Number(lTsMap[k] || localFeatureOpts?.updatedAt || 0) || 0
      const rTs = Number(rTsMap[k] || remoteFeatureOpts?.updatedAt || 0) || 0
      if (rSynced && (!lSynced || rTs > lTs || (rTs === lTs && remoteIsNewer))) {
        out[k] = Boolean(remoteFeatureOpts[k])
        out.syncScopes[k] = 'sync'
        out.keyUpdatedAt[k] = rTs
      } else {
        out[k] = Boolean(localFeatureOpts[k])
        out.syncScopes[k] = 'sync'
        out.keyUpdatedAt[k] = lTs
      }
      out.updatedAt = Math.max(out.updatedAt, out.keyUpdatedAt[k])
    })
    if (Object.keys(out.syncScopes).length > 0) {
      mergedFeatureOpts = out
    }
  }
  const mergedAllPreferences =
    localPayload.allPreferences || remotePayload.allPreferences
      ? {
          sortOrder: 'manual',
          sortReverse: false,
          showStreak: false,
          showCount: true,
          showDuration: false,
          description: '',
          ...secondaryPrefs,
          ...primaryPrefs,
          ...(mergedNotifPrefs ? { notificationPrefs: mergedNotifPrefs } : {}),
          ...(mergedFeatureOpts ? { featureOptions: mergedFeatureOpts } : {})
        }
      : undefined

  const merged = {
    version: 3,
    updatedAt: Math.max(localPayload.updatedAt || 0, remotePayload.updatedAt || 0),
    // Device-local role: preserve each device's own local role (e.g. Mechanic tablet vs Receptionist desktop)
    role: mergedRole,
    profile: mergedProfile,
    selectedJobId: remoteIsNewer
      ? remotePayload.selectedJobId ||
        remotePayload.selectedHabitId ||
        localPayload.selectedJobId ||
        localPayload.selectedHabitId ||
        'all'
      : localPayload.selectedJobId ||
        localPayload.selectedHabitId ||
        remotePayload.selectedJobId ||
        remotePayload.selectedHabitId ||
        'all',
    selectedYear: remoteIsNewer
      ? remotePayload.selectedYear || localPayload.selectedYear || currentYear
      : localPayload.selectedYear || remotePayload.selectedYear || currentYear,
    showQuickLogOnStartup: Boolean(pickSetting('showQuickLogOnStartup', false)),
    backgroundSync: Boolean(pickSetting('backgroundSync', false)),
    dayBoundaryMode: String(pickSetting('dayBoundaryMode', 'midnight') || 'midnight'),
    ...(lanSyncDiscovery !== undefined
      ? { lanSyncDiscovery: normalizeLanSyncDiscovery(lanSyncDiscovery) }
      : {}),
    ...(mergedAllPreferences ? { allPreferences: mergedAllPreferences } : {}),
    ...(mergedCustomerLocation ? { customerLocation: mergedCustomerLocation } : {}),
    deletedBikeIds: mergedDeletedBikeIds,
    deletedCustomerIds: mergedDeletedCustomerIds,
    deletedPartIds: mergedDeletedPartIds,
    deletedShopPageIds: mergedDeletedShopPageIds,
    deletedJobIds: mergedDeletedHabitIds,
    bikes: [],
    customers: [],
    parts: [],
    shopPages: [],
    jobs: []
  }

  const strategyResolved = {
    bike: new Set(),
    customer: new Set(),
    part: new Set(),
    job: new Set()
  }

  const bikeMap = new Map()
  const processBikeList = (bikes, isRemoteSide) => {
    if (!Array.isArray(bikes)) return
    bikes.forEach((b) => {
      if (!b || !b.id) return
      if (deletedBikeSet && deletedBikeSet.has(b.id)) return
      if (!bikeMap.has(b.id)) {
        bikeMap.set(b.id, JSON.parse(JSON.stringify(b)))
      } else {
        const existing = bikeMap.get(b.id)
        const histMap = new Map()
        ;[...(existing.history || []), ...(b.history || [])].forEach((entry) => {
          if (!entry || !entry.id) return
          const prev = histMap.get(entry.id)
          if (!prev || (entry.signedOff && !prev.signedOff) || (!prev.signedOff && (entry.timestamp || 0) >= (prev.timestamp || 0))) {
            histMap.set(entry.id, entry)
          }
        })
        const mergedHistory = Array.from(histMap.values()).sort(
          (x, y) => (y.timestamp || 0) - (x.timestamp || 0)
        )
        const preferIncoming = isRemoteSide
          ? shouldPreferRemote(existing.updatedAt, b.updatedAt)
          : (b.updatedAt || 0) >= (existing.updatedAt || 0)
        if (isRemoteSide && conflictStrategy !== 'latest') {
          strategyResolved.bike.add(b.id)
        }
        if (preferIncoming) {
          bikeMap.set(b.id, { ...existing, ...b, history: mergedHistory })
        } else {
          bikeMap.set(b.id, { ...b, ...existing, history: mergedHistory })
        }
      }
    })
  }
  processBikeList(localPayload.bikes, false)
  processBikeList(remotePayload.bikes, true)

  const customerMap = new Map()
  const processCustomerList = (customers, isRemoteSide) => {
    if (!Array.isArray(customers)) return
    customers.forEach((c) => {
      if (!c || !c.id) return
      if (deletedCustomerSet && deletedCustomerSet.has(c.id)) return
      if (!customerMap.has(c.id)) {
        customerMap.set(c.id, JSON.parse(JSON.stringify(c)))
      } else {
        const existing = customerMap.get(c.id)
        const preferIncoming = isRemoteSide
          ? shouldPreferRemote(existing.updatedAt, c.updatedAt)
          : (c.updatedAt || 0) >= (existing.updatedAt || 0)
        if (isRemoteSide && conflictStrategy !== 'latest') {
          strategyResolved.customer.add(c.id)
        }
        if (preferIncoming) {
          const isFullRecord =
            c.name !== undefined || c.phone !== undefined || c.email !== undefined
          customerMap.set(
            c.id,
            isFullRecord ? JSON.parse(JSON.stringify(c)) : { ...existing, ...c }
          )
        } else {
          const isFullRecord =
            existing.name !== undefined ||
            existing.phone !== undefined ||
            existing.email !== undefined
          customerMap.set(
            c.id,
            isFullRecord ? JSON.parse(JSON.stringify(existing)) : { ...c, ...existing }
          )
        }
      }
    })
  }
  processCustomerList(localPayload.customers, false)
  processCustomerList(remotePayload.customers, true)

  const partMap = new Map()
  const processPartList = (parts, isRemoteSide) => {
    if (!Array.isArray(parts)) return
    parts.forEach((p) => {
      if (!p || !p.id) return
      if (deletedPartSet && deletedPartSet.has(p.id)) return
      const existing = partMap.get(p.id)
      const pTs = p.updatedAt || 0
      const eTs = existing?.updatedAt || 0
      if (!existing) {
        partMap.set(p.id, { ...p })
      } else if (isRemoteSide && conflictStrategy !== 'latest') {
        strategyResolved.part.add(p.id)
        const preferRemote = shouldPreferRemote(eTs, pTs)
        const winnerSrc = preferRemote ? p : existing
        const olderSrc = preferRemote ? existing : p
        const isFullWinner = winnerSrc.title !== undefined
        const winner = isFullWinner ? { ...winnerSrc } : { ...olderSrc, ...winnerSrc }
        if (eTs === pTs) {
          if (!winner.signature && olderSrc.signature) winner.signature = olderSrc.signature
          if (!winner.ownerPublicKey && olderSrc.ownerPublicKey) {
            winner.ownerPublicKey = olderSrc.ownerPublicKey
          }
        }
        partMap.set(p.id, winner)
      } else if (pTs > eTs) {
        const isFullIncoming = p.title !== undefined
        partMap.set(p.id, isFullIncoming ? { ...p } : { ...existing, ...p })
      } else if (pTs === eTs) {
        const mergedPart = { ...existing, ...p }
        if (!mergedPart.signature && existing.signature) mergedPart.signature = existing.signature
        if (!mergedPart.ownerPublicKey && existing.ownerPublicKey) {
          mergedPart.ownerPublicKey = existing.ownerPublicKey
        }
        partMap.set(p.id, mergedPart)
      }
    })
  }
  processPartList(localPayload.parts, false)
  processPartList(remotePayload.parts, true)

  const habitMap = new Map()
  const processHabitList = (habits, isRemoteSide) => {
    if (!Array.isArray(habits)) return
    habits.forEach((h) => {
      if (!h || !h.id) return
      if (deletedSet && deletedSet.has(h.id)) return
      if (!habitMap.has(h.id)) {
        habitMap.set(h.id, JSON.parse(JSON.stringify(h)))
      } else {
        const existing = habitMap.get(h.id)
        const existingUpdated = existing.updatedAt || 0
        const incomingUpdated = h.updatedAt || 0
        const preferIncoming = isRemoteSide
          ? shouldPreferRemote(existingUpdated, incomingUpdated)
          : incomingUpdated >= existingUpdated
        if (isRemoteSide && conflictStrategy !== 'latest') {
          strategyResolved.job.add(h.id)
        }
        const preserveHighestStatuses = conflictStrategy === 'latest' || !localDirty
        const unionServices = localDirty || conflictStrategy === 'local'
        const updatedHabit = preferIncoming
          ? mergeJobRecord(h, existing, {
              preserveHighestStatuses,
              unionServices
            })
          : mergeJobRecord(existing, h, {
              preserveHighestStatuses,
              unionServices: true
            })
        habitMap.set(h.id, updatedHabit)
      }
    })
  }

  processHabitList(localPayload.jobs || localPayload.habits, false)
  processHabitList(remotePayload.jobs || remotePayload.habits, true)

  const localLog = Array.isArray(localPayload.updateLog) ? localPayload.updateLog : []
  const remoteLog = Array.isArray(remotePayload.updateLog) ? remotePayload.updateLog : []
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000

  const mergedLogMap = new Map()
  const getUpdateLogEventKey = (evt) =>
    evt.id ||
    `${evt.timestamp}_${evt.type}_${evt.habitId || evt.bikeId || evt.customerId || evt.partId || ''}_${evt.dateKey || ''}`
  ;[...localLog, ...remoteLog].forEach((evt) => {
    if (!evt || typeof evt.timestamp !== 'number' || evt.timestamp < cutoff24h) return
    const key = getUpdateLogEventKey(evt)
    if (!mergedLogMap.has(key)) {
      mergedLogMap.set(key, evt)
    } else if (evt.type === 'part_upsert' && evt.partData) {
      const prevEvt = mergedLogMap.get(key)
      if (
        prevEvt &&
        prevEvt.partData &&
        (!prevEvt.partData.signature || !prevEvt.partData.ownerPublicKey) &&
        (evt.partData.signature || evt.partData.ownerPublicKey)
      ) {
        mergedLogMap.set(key, evt)
      }
    }
  })

  const mergedUpdateLog = Array.from(mergedLogMap.values()).sort(
    (a, b) =>
      a.timestamp - b.timestamp ||
      String(getUpdateLogEventKey(a)).localeCompare(String(getUpdateLogEventKey(b)))
  )
  merged.updateLog = mergedUpdateLog

  mergedUpdateLog.forEach((evt) => {
    if (!evt || !evt.type) return
    if (evt.type === 'habit_delete' && evt.habitId) {
      habitMap.delete(evt.habitId)
    } else if (evt.type === 'bike_delete' && evt.bikeId) {
      bikeMap.delete(evt.bikeId)
    } else if (evt.type === 'customer_delete' && evt.customerId) {
      customerMap.delete(evt.customerId)
    } else if (evt.type === 'customer_upsert' && evt.customerId && evt.customerData) {
      if (!deletedCustomerSet || !deletedCustomerSet.has(evt.customerId)) {
        const existingCust = customerMap.get(evt.customerId)
        if (
          !existingCust ||
          (!strategyResolved.customer.has(evt.customerId) &&
            evt.timestamp >= (existingCust.updatedAt || 0))
        ) {
          const isFullEvt =
            evt.customerData.name !== undefined ||
            evt.customerData.phone !== undefined ||
            evt.customerData.email !== undefined
          customerMap.set(
            evt.customerId,
            isFullEvt ? { ...evt.customerData } : { ...(existingCust || {}), ...evt.customerData }
          )
        }
      }
    } else if (evt.type === 'bike_upsert' && evt.bikeId && evt.bikeData) {
      if (!deletedBikeSet || !deletedBikeSet.has(evt.bikeId)) {
      const existingBike = bikeMap.get(evt.bikeId)
      const histMap = new Map()
      ;[...(existingBike?.history || []), ...(evt.bikeData.history || [])].forEach((entry) => {
        if (!entry || !entry.id) return
        const prev = histMap.get(entry.id)
        if (!prev || (entry.signedOff && !prev.signedOff) || (!prev.signedOff && (entry.timestamp || 0) >= (prev.timestamp || 0))) {
          histMap.set(entry.id, entry)
        }
      })
      const mergedHistory = Array.from(histMap.values()).sort(
        (x, y) => (y.timestamp || 0) - (x.timestamp || 0)
      )
      if (
        !existingBike ||
        (!strategyResolved.bike.has(evt.bikeId) && evt.timestamp >= (existingBike.updatedAt || 0))
      ) {
        bikeMap.set(evt.bikeId, {
          ...(existingBike || {}),
          ...evt.bikeData,
          history: mergedHistory
        })
      } else {
        bikeMap.set(evt.bikeId, {
          ...existingBike,
          history: mergedHistory
        })
      }
      }
    } else if (evt.type === 'part_delete' && evt.partId) {
      partMap.delete(evt.partId)
    } else if (evt.type === 'part_upsert' && evt.partId && evt.partData) {
      if (!deletedPartSet || !deletedPartSet.has(evt.partId)) {
      const existingPart = partMap.get(evt.partId)
      const evtUpdatedAt = evt.partData.updatedAt || evt.timestamp || 0
      const existingUpdatedAt = existingPart?.updatedAt || 0
      if (existingPart && strategyResolved.part.has(evt.partId)) {
        // Respect conflictStrategy winner already chosen between local and remote
      } else if (!existingPart || evtUpdatedAt > existingUpdatedAt) {
        const isFullEvt = evt.partData.title !== undefined
        partMap.set(
          evt.partId,
          isFullEvt ? { ...evt.partData } : { ...(existingPart || {}), ...evt.partData }
        )
      } else if (evtUpdatedAt === existingUpdatedAt) {
        const mergedPart = { ...existingPart, ...evt.partData }
        if (!mergedPart.signature && existingPart.signature) {
          mergedPart.signature = existingPart.signature
        }
        if (!mergedPart.ownerPublicKey && existingPart.ownerPublicKey) {
          mergedPart.ownerPublicKey = existingPart.ownerPublicKey
        }
        partMap.set(evt.partId, mergedPart)
      }
      }
    } else if (evt.type === 'log_update' && evt.habitId && evt.dateKey) {
      const habit = habitMap.get(evt.habitId)
      if (habit) {
        if (!habit.logs) habit.logs = {}
        if (evt.count === 0 && (!evt.note || !evt.note.trim()) && !evt.status) {
          delete habit.logs[evt.dateKey]
        } else {
          habit.logs[evt.dateKey] = {
            count: evt.count,
            note: evt.note || '',
            ...(evt.status ? { status: evt.status } : {})
          }
        }
        if (evt.timestamp > (habit.updatedAt || 0)) {
          habit.updatedAt = evt.timestamp
        }
      }
    } else if (evt.type === 'habit_upsert' && evt.habitId && evt.habitData) {
      if (!deletedSet || !deletedSet.has(evt.habitId)) {
      const existing = habitMap.get(evt.habitId)
      if (existing && strategyResolved.job.has(evt.habitId)) {
        // Respect conflictStrategy winner already chosen between local and remote.
      } else if (!existing) {
        const clonedEvt = JSON.parse(JSON.stringify(evt.habitData))
        const evtDeletedSvcs = collectDeletedServiceSet(clonedEvt)
        if (evtDeletedSvcs.size > 0 && Array.isArray(clonedEvt.services)) {
          clonedEvt.services = clonedEvt.services.filter(
            (s) => s && !(s.id && evtDeletedSvcs.has(s.id))
          )
        }
        clonedEvt.updatedAt = Math.max(evt.timestamp || 0, Number(clonedEvt.updatedAt || 0) || 0)
        habitMap.set(evt.habitId, clonedEvt)
      } else if (evt.timestamp >= (existing.updatedAt || 0)) {
        const updated = mergeJobRecord(evt.habitData, existing, {
          preserveHighestStatuses: conflictStrategy === 'latest' || !localDirty,
          unionServices: true
        })
        updated.updatedAt = Math.max(evt.timestamp, Number(existing.updatedAt || 0) || 0)
        habitMap.set(evt.habitId, updated)
      } else {
        const mergedOlder = mergeJobRecord(existing, evt.habitData, {
          preserveHighestStatuses: conflictStrategy === 'latest' || !localDirty,
          unionServices: true
        })
        habitMap.set(evt.habitId, mergedOlder)
      }
      }
    }
  })

  // Ensure all synced devices on the same personal sync channel share a consistent shopId
  // for parts, private parts, AND shop pages so additional items from both devices merge cleanly.
  const canonicalShopId =
    merged.profile.shopId ||
    Array.from(partMap.values()).find((p) => p && p.shopId)?.shopId ||
    (localPayload.shopPages || remotePayload.shopPages || []).find((sp) => sp && sp.shopId)
      ?.shopId ||
    ''
  if (canonicalShopId) {
    merged.profile.shopId = canonicalShopId
    partMap.forEach((p, id) => {
      if (p && p.shopId !== canonicalShopId) {
        partMap.set(id, { ...p, shopId: canonicalShopId })
      }
    })
  }

  merged.bikes = Array.from(bikeMap.values())
  merged.customers = Array.from(customerMap.values())
  merged.parts = Array.from(partMap.values())
  const mergedPrivateParts = {}
  const mergePrivMap = (map, isRemoteSide) => {
    if (!map || typeof map !== 'object') return
    Object.entries(map).forEach(([pid, pv]) => {
      if (!pv || (deletedPartSet && deletedPartSet.has(pid))) return
      const existing = mergedPrivateParts[pid]
      const preferIncoming = !existing
        ? true
        : isRemoteSide
          ? shouldPreferRemote(existing.updatedAt, pv.updatedAt)
          : (pv.updatedAt || 0) >= (existing.updatedAt || 0)
      if (preferIncoming) {
        mergedPrivateParts[pid] = {
          ...(existing || {}),
          ...pv,
          partId: pid,
          ...(canonicalShopId ? { shopId: canonicalShopId } : {})
        }
      }
    })
  }
  mergePrivMap(localPayload.privateParts, false)
  mergePrivMap(remotePayload.privateParts, true)
  merged.privateParts = mergedPrivateParts
  const shopPageMap = new Map()
  const processShopPageList = (pages, isRemoteSide) => {
    if (!Array.isArray(pages)) return
    pages.forEach((sp) => {
      if (!sp || !sp.id) return
      if (deletedShopPageSet && deletedShopPageSet.has(sp.id)) return
      const existing = shopPageMap.get(sp.id)
      const preferIncoming = !existing
        ? true
        : isRemoteSide
          ? shouldPreferRemote(existing.updatedAt, sp.updatedAt)
          : (sp.updatedAt || 0) >= (existing.updatedAt || 0)
      if (preferIncoming) {
        shopPageMap.set(sp.id, {
          ...(existing || {}),
          ...sp,
          ...(canonicalShopId ? { shopId: canonicalShopId } : {}),
          ...(merged.profile.shopName ? { shopName: merged.profile.shopName } : {})
        })
      }
    })
  }
  processShopPageList(localPayload.shopPages, false)
  processShopPageList(remotePayload.shopPages, true)
  merged.shopPages = Array.from(shopPageMap.values())
  merged.jobs = Array.from(habitMap.values())

  const directChatMap = new Map()
  const processDirectChatList = (list, isRemoteSide) => {
    if (!Array.isArray(list)) return
    list.forEach((dc) => {
      if (!dc || !dc.id) return
      if (
        deletedDirectChatSet &&
        (deletedDirectChatSet.has(dc.id) ||
          (dc.sharing?.docId && deletedDirectChatSet.has(dc.sharing.docId)) ||
          (dc.sharing?.collection && deletedDirectChatSet.has(dc.sharing.collection)))
      ) {
        return
      }
      const existing = directChatMap.get(dc.id)
      if (!existing) {
        directChatMap.set(dc.id, JSON.parse(JSON.stringify(dc)))
      } else {
        const preferIncoming = isRemoteSide
          ? shouldPreferRemote(existing.updatedAt, dc.updatedAt)
          : (dc.updatedAt || 0) >= (existing.updatedAt || 0)
        const primary = preferIncoming ? dc : existing
        const secondary = preferIncoming ? existing : dc
        const mergedDcClearedAt = Math.max(
          Number(primary.chatClearedAt || 0) || 0,
          Number(secondary.chatClearedAt || 0) || 0
        )
        const rawDcChat = { ...(secondary.chat || {}), ...(primary.chat || {}) }
        const mergedDcChat = {}
        Object.keys(rawDcChat).forEach((k) => {
          const entry = rawDcChat[k]
          if (!entry) return
          const ts = Number(entry.timestamp || 0) || parseInt(String(k).split('-')[0], 10) || 0
          if (mergedDcClearedAt > 0 && ts <= mergedDcClearedAt) return
          mergedDcChat[k] = entry
        })
        const pEnd = primary.conversationEnded
        const sEnd = secondary.conversationEnded
        const rawNewestEnd =
          pEnd || sEnd
            ? (pEnd?.endedAt || 0) >= (sEnd?.endedAt || 0)
              ? pEnd
              : sEnd
            : null
        const newestEnd =
          rawNewestEnd &&
          !(mergedDcClearedAt > 0 && (Number(rawNewestEnd.endedAt || 0) || 0) <= mergedDcClearedAt)
            ? rawNewestEnd
            : null
        const mergedDc = {
          ...secondary,
          ...JSON.parse(JSON.stringify(primary)),
          ...(mergedDcClearedAt > 0 ? { chatClearedAt: mergedDcClearedAt } : {}),
          chat: mergedDcChat,
          updatedAt: Math.max(Number(existing.updatedAt || 0) || 0, Number(dc.updatedAt || 0) || 0)
        }
        if (typeof primary.chatDraft === 'string' && primary.chatDraft) {
          mergedDc.chatDraft = primary.chatDraft
        } else {
          delete mergedDc.chatDraft
        }
        if (newestEnd) {
          mergedDc.conversationEnded = { ...newestEnd }
        } else if (mergedDc.conversationEnded) {
          delete mergedDc.conversationEnded
        }
        directChatMap.set(dc.id, mergedDc)
      }
    })
  }
  processDirectChatList(localPayload.directChats, false)
  processDirectChatList(remotePayload.directChats, true)
  const mergedDirectChats = Array.from(directChatMap.values())
  if (mergedDirectChats.length > 0) {
    merged.directChats = mergedDirectChats
  }
  if (mergedDeletedDirectChatIds.length > 0) {
    merged.deletedDirectChatIds = mergedDeletedDirectChatIds
  }

  if (options?.domain === 'rider') {
    return buildStrictRiderMergedPayload(merged, localPayload, remotePayload, shouldPreferRemote)
  }
  if (options?.domain === 'workshop') {
    delete merged.customerLocation
    delete merged.savedPlaces
    delete merged.deletedPlaceIds
    delete merged.savedRoutes
    delete merged.deletedRouteIds
    delete merged.savedTrails
    delete merged.deletedTrailIds
    merged.domain = 'workshop'
    merged.role = 'shop'
  }
  return merged
}

function mergeRiderEntitiesById(localItems, remoteItems, localDeleted, remoteDeleted, shouldPreferRemote) {
  const deletedIds = Array.from(
    new Set([
      ...(Array.isArray(localDeleted) ? localDeleted : []),
      ...(Array.isArray(remoteDeleted) ? remoteDeleted : [])
    ].filter(Boolean).map(String))
  )
  const deletedSet = new Set(deletedIds)
  const map = new Map()
  const applyList = (list, isRemote) => {
    if (!Array.isArray(list)) return
    list.forEach((item) => {
      if (!item || !item.id || deletedSet.has(String(item.id))) return
      const id = String(item.id)
      const existing = map.get(id)
      if (!existing) {
        map.set(id, JSON.parse(JSON.stringify(item)))
      } else {
        const preferIncoming = isRemote
          ? shouldPreferRemote(existing.updatedAt, item.updatedAt)
          : (Number(item.updatedAt || 0) || 0) >= (Number(existing.updatedAt || 0) || 0)
        if (preferIncoming) {
          map.set(id, JSON.parse(JSON.stringify(item)))
        }
      }
    })
  }
  applyList(localItems, false)
  applyList(remoteItems, true)
  return { items: Array.from(map.values()), deletedIds }
}

function buildStrictRiderMergedPayload(merged, localPayload, remotePayload, shouldPreferRemote) {
  const placesMerged = mergeRiderEntitiesById(
    localPayload.savedPlaces,
    remotePayload.savedPlaces,
    localPayload.deletedPlaceIds,
    remotePayload.deletedPlaceIds,
    shouldPreferRemote
  )
  const routesMerged = mergeRiderEntitiesById(
    localPayload.savedRoutes,
    remotePayload.savedRoutes,
    localPayload.deletedRouteIds,
    remotePayload.deletedRouteIds,
    shouldPreferRemote
  )
  const trailsMerged = mergeRiderEntitiesById(
    localPayload.savedTrails,
    remotePayload.savedTrails,
    localPayload.deletedTrailIds,
    remotePayload.deletedTrailIds,
    shouldPreferRemote
  )
  const lp = localPayload.profile || {}
  const rp = remotePayload.profile || {}
  const riderProfile = {
    displayName: merged.profile?.displayName || lp.displayName || rp.displayName || '',
    phone: merged.profile?.phone || lp.phone || rp.phone || '',
    email: merged.profile?.email || lp.email || rp.email || '',
    roleNames: {
      customer:
        merged.profile?.roleNames?.customer ||
        lp.roleNames?.customer ||
        rp.roleNames?.customer ||
        ''
    }
  }
  const out = {
    version: 3,
    domain: 'rider',
    role: 'customer',
    updatedAt: merged.updatedAt || Date.now(),
    profile: riderProfile,
    ...(merged.customerLocation ? { customerLocation: merged.customerLocation } : {}),
    bikes: Array.isArray(merged.bikes) ? merged.bikes : [],
    deletedBikeIds: Array.isArray(merged.deletedBikeIds) ? merged.deletedBikeIds : [],
    jobs: Array.isArray(merged.jobs) ? merged.jobs : [],
    deletedJobIds: Array.isArray(merged.deletedJobIds) ? merged.deletedJobIds : [],
    ...(Array.isArray(merged.directChats) && merged.directChats.length > 0
      ? { directChats: merged.directChats }
      : {}),
    ...(Array.isArray(merged.deletedDirectChatIds) && merged.deletedDirectChatIds.length > 0
      ? { deletedDirectChatIds: merged.deletedDirectChatIds }
      : {}),
    savedPlaces: placesMerged.items,
    deletedPlaceIds: placesMerged.deletedIds,
    savedRoutes: routesMerged.items,
    deletedRouteIds: routesMerged.deletedIds,
    savedTrails: trailsMerged.items,
    deletedTrailIds: trailsMerged.deletedIds,
    updateLog: Array.isArray(merged.updateLog) ? merged.updateLog : [],
    selectedJobId: merged.selectedJobId || 'all',
    selectedYear: merged.selectedYear || CURRENT_YEAR,
    allPreferences: merged.allPreferences ? { ...merged.allPreferences } : undefined
  }
  return out
}

export function mergeRiderPayloads(
  localPayload,
  remotePayload,
  currentYear = CURRENT_YEAR,
  options = {}
) {
  return mergeStatePayloads(localPayload, remotePayload, currentYear, {
    ...options,
    domain: 'rider'
  })
}

function summarizeConflictItem(kind, item) {
  if (!item || typeof item !== 'object') return ''
  if (kind === 'part') {
    const title = item.title || item.displayName || item.id
    const partP = Number(item.itemPrice || 0).toFixed(2)
    const labP = Number(item.labourPrice || 0).toFixed(2)
    return `${title} (Part £${partP}, Labour £${labP}${item.customerSelectable ? ', Customer Menu' : ''})`
  }
  if (kind === 'page') {
    const title = item.title || item.url || item.id
    const snippet = String(item.content || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60)
    return `${title} (${item.url || '/'})${snippet ? ` — "${snippet}${String(item.content || '').trim().length > 60 ? '…' : ''}"` : ''}`
  }
  if (kind === 'bike') {
    const title =
      `${item.make || ''} ${item.model || ''}`.trim() || item.displayName || item.name || item.id
    const extra = [item.frameNumber ? `Frame ${item.frameNumber}` : '', item.notes || '']
      .filter(Boolean)
      .join(' · ')
      .slice(0, 60)
    return `${title}${extra ? ` (${extra})` : ''}`
  }
  const title = item.name || item.title || item.id
  const st = item.status || getStatus(item) || ''
  const notes = String(item.notes || '').trim().slice(0, 50)
  return `${title}${st ? ` [${st}]` : ''}${notes ? ` — ${notes}` : ''}`
}

function itemComparableSignature(kind, item) {
  if (!item || typeof item !== 'object') return ''
  if (kind === 'part') {
    return JSON.stringify({
      title: String(item.title || '').trim(),
      category: String(item.category || '').trim(),
      make: String(item.make || '').trim(),
      model: String(item.model || '').trim(),
      itemPrice: Number(item.itemPrice || 0),
      labourPrice: Number(item.labourPrice || 0),
      price: Number(item.price || 0),
      customerSelectable: Boolean(item.customerSelectable),
      weight: item.weight !== undefined && item.weight !== '' ? Number(item.weight) : null,
      jobDescription: String(item.jobDescription || item.content || '').trim(),
      image: String(item.image || '').trim()
    })
  }
  if (kind === 'page') {
    return JSON.stringify({
      url: String(item.url || '/').trim(),
      title: String(item.title || '').trim(),
      content: String(item.content || '').trim(),
      published: item.published !== false,
      Weight: Number(item.Weight ?? 10)
    })
  }
  if (kind === 'bike') {
    return JSON.stringify({
      make: String(item.make || '').trim(),
      model: String(item.model || '').trim(),
      displayName: String(item.displayName || item.name || '').trim(),
      color: String(item.color || '').trim(),
      frameNumber: String(item.frameNumber || '').trim(),
      phone: String(item.phone || '').trim(),
      notes: String(item.notes || '').trim()
    })
  }
  return JSON.stringify({
    name: String(item.name || '').trim(),
    status: String(item.status || getStatus(item) || '').trim(),
    phone: String(item.phone || '').trim(),
    email: String(item.email || '').trim(),
    notes: String(item.notes || '').trim(),
    due: String(item.due || '').trim(),
    dueAtShop: String(item.dueAtShop || '').trim()
  })
}

/**
 * Detect conflicting shop details (Shop Name, Opening Hours, Phone, Email, Location) and
 * optionally conflicting same-ID records (Parts, Shop Pages, Bikes, Repair Jobs) between
 * this device and a synced remote snapshot.
 * Returns null when there are no conflicts (e.g. a brand-new empty device or clean fast-forward).
 */
export function detectSyncProfileConflicts(
  localPayload,
  remotePayload,
  mergedPayload = null,
  options = {}
) {
  if (!localPayload || !remotePayload) return null
  if (options && options.localDirty === false) return null

  const lastSyncedAt = Number(options?.lastSyncedAt || 0) || 0
  const localProf = localPayload.profile || {}
  const remoteProf = remotePayload.profile || {}
  const mergedProf = (mergedPayload && mergedPayload.profile) || {}
  const fields = {}

  const checkProfileField = (key) => {
    const localVal = String(localProf[key] || '').trim()
    const remoteVal = String(remoteProf[key] || '').trim()
    if (!localVal || !remoteVal || localVal === remoteVal) return
    if (
      lastSyncedAt > 0 &&
      (localPayload.updatedAt || 0) <= lastSyncedAt &&
      (remotePayload.updatedAt || 0) > lastSyncedAt
    ) {
      return
    }
    fields[key] = {
      local: localVal,
      remote: remoteVal,
      current: String(mergedProf[key] || remoteVal).trim()
    }
  }

  checkProfileField('shopName')
  checkProfileField('openingHours')
  if (options && options.includeAllFields) {
    checkProfileField('phone')
    checkProfileField('email')
    checkProfileField('geohash')
  }

  const items = []
  if (options && options.includeItems) {
    const checkList = (kind, labelPrefix, localList, remoteList, deletedIds = []) => {
      const delSet = new Set(deletedIds || [])
      const localById = new Map()
      ;(Array.isArray(localList) ? localList : []).forEach((it) => {
        if (it && it.id && !delSet.has(it.id)) localById.set(it.id, it)
      })
      ;(Array.isArray(remoteList) ? remoteList : []).forEach((rem) => {
        if (!rem || !rem.id || delSet.has(rem.id)) return
        const loc = localById.get(rem.id)
        if (!loc) return
        if (itemComparableSignature(kind, loc) === itemComparableSignature(kind, rem)) return
        const locChanged = lastSyncedAt === 0 || (loc.updatedAt || 0) > lastSyncedAt
        const remChanged = lastSyncedAt === 0 || (rem.updatedAt || 0) > lastSyncedAt
        if ((!locChanged && remChanged) || (locChanged && !remChanged)) return
        items.push({
          key: `${kind}:${rem.id}`,
          kind,
          id: rem.id,
          label: `${labelPrefix}: ${loc.title || loc.name || loc.displayName || rem.title || rem.name || rem.id}`,
          localSummary: summarizeConflictItem(kind, loc),
          remoteSummary: summarizeConflictItem(kind, rem),
          localItem: JSON.parse(JSON.stringify(loc)),
          remoteItem: JSON.parse(JSON.stringify(rem)),
          current: 'local'
        })
      })
    }

    const delParts = [
      ...(localPayload.deletedPartIds || []),
      ...(remotePayload.deletedPartIds || [])
    ]
    const delPages = [
      ...(localPayload.deletedShopPageIds || []),
      ...(remotePayload.deletedShopPageIds || [])
    ]
    const delBikes = [
      ...(localPayload.deletedBikeIds || []),
      ...(remotePayload.deletedBikeIds || [])
    ]
    const delJobs = [
      ...(localPayload.deletedJobIds || localPayload.deletedHabitIds || []),
      ...(remotePayload.deletedJobIds || remotePayload.deletedHabitIds || [])
    ]

    checkList('part', 'Part', localPayload.parts, remotePayload.parts, delParts)
    checkList('page', 'Shop Page', localPayload.shopPages, remotePayload.shopPages, delPages)
    checkList('bike', 'Bike', localPayload.bikes, remotePayload.bikes, delBikes)
    checkList(
      'job',
      'Repair Job',
      localPayload.jobs || localPayload.habits,
      remotePayload.jobs || remotePayload.habits,
      delJobs
    )
  }

  if (Object.keys(fields).length === 0 && items.length === 0) return null
  return {
    detectedAt: Date.now(),
    fields,
    ...(items.length > 0 ? { items } : {})
  }
}

/**
 * Resolve pending Shop Name / Opening Hours sync conflicts chosen by the user,
 * unifying shopId across all merged parts, privateParts, and shopPages, and broadcasting
 * the winning details + merged data to all synced devices.
 */

export function canonicalJson(
  obj,
  ignoredKeys = [
    'updatedAt',
    'writerId',
    'writerPublicKey',
    'signature',
    'ciphertext',
    'lastSentCiphertext',
    'remoteHashHistory',
    'shopOwnerKeypair',
    'wrappedShopOwnerKeypair',
    '_lastUploadedDataHash',
    '_notifiedChatMessageIds'
  ]
) {
  if (obj === null || typeof obj !== 'object') {
    return JSON.stringify(obj)
  }
  if (Array.isArray(obj)) {
    return '[' + obj.map((item) => canonicalJson(item, ignoredKeys)).join(',') + ']'
  }
  const keys = Object.keys(obj).sort()
  const parts = []
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    if (ignoredKeys.includes(key)) continue
    const val = obj[key]
    if (val === undefined) continue
    parts.push(JSON.stringify(key) + ':' + canonicalJson(val, ignoredKeys))
  }
  return '{' + parts.join(',') + '}'
}


export function computeDataHash(data) {
  if (data === null || data === undefined) return ''
  let hashData = data
  if (typeof data === 'object' && !Array.isArray(data)) {
    hashData = { ...data }
    delete hashData.updatedAt
  }
  const str = typeof data === 'string' ? data : canonicalJson(hashData)
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i)
    h1 = Math.imul(h1 ^ ch, 0x01000193)
    h2 = Math.imul(h2 ^ ch, 0x85ebca6b)
  }
  return (h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)
}

/**
 * Computes a deterministic hash of only the shared (synced) payload fields,
 * excluding device-local identity fields (`role`, `profile.displayName`, `profile.roleNames`),
 * transient sync metadata (`updatedAt`, `remoteHashHistory`, `wrappedShopOwnerKeypair`, `updateLog`),
 * and normalizing collection ordering + falsy/default fields so `getPayloadFromState()` and
 * `mergeStatePayloads()` produce identical hashes across devices whenever shared state matches.
 */
export function computeSharedDataHash(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return computeDataHash(data)
  }
  const sortById = (arr) =>
    [...arr].sort((a, b) => String(a?.id || '').localeCompare(String(b?.id || '')))
  const sortIdList = (arr) =>
    Array.from(new Set(arr.filter((v) => v !== null && v !== undefined).map(String))).sort()

  const shared = { ...data }
  delete shared.updatedAt
  delete shared.role
  delete shared.domain
  delete shared.remoteHashHistory
  delete shared.wrappedShopOwnerKeypair
  delete shared.updateLog
  if (Array.isArray(shared.parts)) {
    shared.parts = sortById(shared.parts)
  }
  if (Array.isArray(shared.bikes)) {
    shared.bikes = sortById(
      shared.bikes.map((bike) => {
        if (!bike || typeof bike !== 'object') return bike
        const normalizedBike = { ...bike }
        if (Array.isArray(normalizedBike.history)) {
          normalizedBike.history = [...normalizedBike.history].sort(
            (a, b) =>
              (Number(b?.timestamp || 0) || 0) - (Number(a?.timestamp || 0) || 0) ||
              String(a?.id || '').localeCompare(String(b?.id || ''))
          )
        }
        return normalizedBike
      })
    )
  }
  if (Array.isArray(shared.customers)) {
    shared.customers = sortById(shared.customers)
  }
  if (Array.isArray(shared.shopPages)) {
    shared.shopPages = sortById(shared.shopPages)
  }
  if (Array.isArray(shared.directChats)) {
    if (shared.directChats.length === 0) {
      delete shared.directChats
    } else {
      shared.directChats = sortById(shared.directChats)
    }
  }
  if (Array.isArray(shared.deletedBikeIds)) {
    shared.deletedBikeIds = sortIdList(shared.deletedBikeIds)
  }
  if (Array.isArray(shared.deletedCustomerIds)) {
    shared.deletedCustomerIds = sortIdList(shared.deletedCustomerIds)
  }
  if (Array.isArray(shared.deletedPartIds)) {
    shared.deletedPartIds = sortIdList(shared.deletedPartIds)
  }
  if (Array.isArray(shared.deletedShopPageIds)) {
    shared.deletedShopPageIds = sortIdList(shared.deletedShopPageIds)
  }
  if (Array.isArray(shared.savedPlaces)) {
    shared.savedPlaces = sortById(shared.savedPlaces)
  }
  if (Array.isArray(shared.deletedPlaceIds)) {
    shared.deletedPlaceIds = sortIdList(shared.deletedPlaceIds)
  }
  if (Array.isArray(shared.savedRoutes)) {
    shared.savedRoutes = sortById(shared.savedRoutes)
  }
  if (Array.isArray(shared.deletedRouteIds)) {
    shared.deletedRouteIds = sortIdList(shared.deletedRouteIds)
  }
  if (Array.isArray(shared.savedTrails)) {
    shared.savedTrails = sortById(shared.savedTrails)
  }
  if (Array.isArray(shared.deletedTrailIds)) {
    shared.deletedTrailIds = sortIdList(shared.deletedTrailIds)
  }
  if (Array.isArray(shared.deletedJobIds)) {
    shared.deletedJobIds = sortIdList(shared.deletedJobIds)
  }
  if (Array.isArray(shared.deletedDirectChatIds)) {
    if (shared.deletedDirectChatIds.length === 0) {
      delete shared.deletedDirectChatIds
    } else {
      shared.deletedDirectChatIds = sortIdList(shared.deletedDirectChatIds)
    }
  }
  if (Array.isArray(shared.jobs)) {
    shared.jobs = sortById(
      shared.jobs.map((job) => {
        if (!job || typeof job !== 'object') return job
        const normalized = { ...job }
        if (
          normalized.chat &&
          typeof normalized.chat === 'object' &&
          Object.keys(normalized.chat).length === 0
        ) {
          delete normalized.chat
        }
        if (
          normalized.logs &&
          typeof normalized.logs === 'object' &&
          Object.keys(normalized.logs).length === 0
        ) {
          delete normalized.logs
        }
        if (Array.isArray(normalized.services)) {
          normalized.services = [...normalized.services].sort((a, b) =>
            String(a?.id || canonicalJson(a)).localeCompare(String(b?.id || canonicalJson(b)))
          )
        }
        if (Array.isArray(normalized.deletedServiceIds)) {
          if (normalized.deletedServiceIds.length === 0) {
            delete normalized.deletedServiceIds
          } else {
            normalized.deletedServiceIds = sortIdList(normalized.deletedServiceIds)
          }
        }
        return normalized
      })
    )
  }
  if (shared.profile && typeof shared.profile === 'object') {
    const sharedProfile = { ...shared.profile }
    delete sharedProfile.displayName
    delete sharedProfile.roleNames
    const normStaff = normalizeStaffNames(sharedProfile.staffNames)
    sharedProfile.staffNames = {
      mechanic: [...normStaff.mechanic].sort((a, b) =>
        a.toLowerCase().localeCompare(b.toLowerCase())
      ),
      receptionist: [...normStaff.receptionist].sort((a, b) =>
        a.toLowerCase().localeCompare(b.toLowerCase())
      )
    }
    const instantOn = Boolean(sharedProfile.instantBookingEnabled)
    sharedProfile.instantBookingEnabled = instantOn
    sharedProfile.instantBookingSince = instantOn
      ? String(sharedProfile.instantBookingSince || '').trim()
      : ''
    sharedProfile.instantBookingUpdatedAt = Number(sharedProfile.instantBookingUpdatedAt || 0) || 0
    shared.profile = sharedProfile
  }
  return computeDataHash(shared)
}

