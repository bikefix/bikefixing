import {
  CURRENT_YEAR,
  STATUSES,
  getStatus,
  isBlankOrGenericDisplayName,
  normalizeStaffNames,
  mergeStaffNames,
  normalizeRoleNames
} from './geoPricing.js'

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
      selectedShopId: src.selectedShopId || '',
      selectedShopPublicKey: src.selectedShopPublicKey || '',
      ...(src.selectedShopInfo ? { selectedShopInfo: { ...src.selectedShopInfo } } : {}),
      customerLocation: src.customerLocation ? { ...src.customerLocation } : undefined,
      jobs: jobsList,
      deletedJobIds: deletedJobs,
      updateLog: Array.isArray(src.updateLog) ? src.updateLog : [],
      selectedJobId: src.selectedJobId || src.selectedHabitId || 'all',
      selectedYear: src.selectedYear || currentYear,
      showQuickLogOnStartup: Boolean(src.showQuickLogOnStartup),
      backgroundSync: Boolean(src.backgroundSync),
      dayBoundaryMode: src.dayBoundaryMode || 'midnight',
      allPreferences: src.allPreferences ? { ...src.allPreferences } : undefined
    },
    bikes: {
      version: 3,
      bucket: 'bikes',
      updatedAt,
      bikes: Array.isArray(src.bikes) ? src.bikes : [],
      deletedBikeIds: Array.isArray(src.deletedBikeIds) ? src.deletedBikeIds : []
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
  const updatedAt = Math.max(
    jobsB.updatedAt || 0,
    bikesB.updatedAt || 0,
    partsB.updatedAt || 0,
    pagesB.updatedAt || 0,
    Date.now()
  )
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
    geohash: pickBucketProfile('geohash')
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
    selectedShopId: jobsB.selectedShopId || '',
    selectedShopPublicKey: jobsB.selectedShopPublicKey || '',
    ...(jobsB.selectedShopInfo ? { selectedShopInfo: { ...jobsB.selectedShopInfo } } : {}),
    ...(jobsB.customerLocation ? { customerLocation: { ...jobsB.customerLocation } } : {}),
    jobs: jobsList,
    deletedJobIds,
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


export function mergeStatePayloads(localPayload, remotePayload, currentYear = CURRENT_YEAR) {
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

  const localJobs = localPayload.jobs || localPayload.habits || []
  const remoteJobs = remotePayload.jobs || remotePayload.habits || []
  const localIsUnconfigured =
    !localPayload.role &&
    localJobs.length === 0 &&
    (!Array.isArray(localPayload.bikes) || localPayload.bikes.length === 0) &&
    !String(localPayload.profile?.shopName || '').trim() &&
    isBlankOrGenericDisplayName(localPayload.profile?.displayName)
  const remoteHasData = Boolean(
    remotePayload.role ||
      remoteJobs.length > 0 ||
      (Array.isArray(remotePayload.bikes) && remotePayload.bikes.length > 0) ||
      (Array.isArray(remotePayload.parts) && remotePayload.parts.length > 0) ||
      String(remotePayload.profile?.shopName || '').trim()
  )
  const remoteIsNewer =
    (localIsUnconfigured && remoteHasData) ||
    (remotePayload.updatedAt || 0) >= (localPayload.updatedAt || 0)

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
    if (payload.role === 'shop' && !isBlankOrGenericDisplayName(fallbackDisplay)) {
      return fallbackDisplay
    }
    return ''
  }
  const localOwnerName = extractOwnerName(localPayload, localDisplayName)
  const remoteOwnerName = extractOwnerName(remotePayload, remoteDisplayName)
  const mergedOwnerName = remoteIsNewer
    ? remoteOwnerName || localOwnerName
    : localOwnerName || remoteOwnerName

  // Device-local role & user name:
  // - If this device already has a role/custom user name (e.g. a Mechanic or Receptionist), preserve it.
  // - If this device is fresh/blank, match the synced role's displayName (owner name for shop role,
  //   or remote displayName for mechanic/receptionist/customer); they can change it locally afterwards.
  const mergedRole = localPayload.role || remotePayload.role || null
  const matchRemoteDisplay =
    !localPayload.role &&
    mergedRole &&
    mergedRole === remotePayload.role &&
    mergedRole !== 'shop' &&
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
  const mergedRoleNames = { ...remoteRoleNames, ...localRoleNames }
  if (mergedOwnerName) {
    mergedRoleNames.shop = mergedOwnerName
  }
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

  const primaryPrefs = remoteIsNewer
    ? remotePayload.allPreferences || {}
    : localPayload.allPreferences || {}
  const secondaryPrefs = remoteIsNewer
    ? localPayload.allPreferences || {}
    : remotePayload.allPreferences || {}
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
          ...primaryPrefs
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
    ...(mergedAllPreferences ? { allPreferences: mergedAllPreferences } : {}),
    ...(mergedCustomerLocation ? { customerLocation: mergedCustomerLocation } : {}),
    deletedBikeIds: mergedDeletedBikeIds,
    deletedPartIds: mergedDeletedPartIds,
    deletedShopPageIds: mergedDeletedShopPageIds,
    deletedJobIds: mergedDeletedHabitIds,
    selectedShopId: remoteIsNewer
      ? remotePayload.selectedShopId || localPayload.selectedShopId || ''
      : localPayload.selectedShopId || remotePayload.selectedShopId || '',
    selectedShopPublicKey: remoteIsNewer
      ? remotePayload.selectedShopPublicKey || localPayload.selectedShopPublicKey || ''
      : localPayload.selectedShopPublicKey || remotePayload.selectedShopPublicKey || '',
    selectedShopInfo: remoteIsNewer
      ? remotePayload.selectedShopInfo || localPayload.selectedShopInfo || null
      : localPayload.selectedShopInfo || remotePayload.selectedShopInfo || null,
    bikes: [],
    parts: [],
    shopPages: [],
    jobs: []
  }

  const bikeMap = new Map()
  const processBikeList = (bikes) => {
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
          if (entry && entry.id) histMap.set(entry.id, entry)
        })
        const mergedHistory = Array.from(histMap.values()).sort(
          (x, y) => (y.timestamp || 0) - (x.timestamp || 0)
        )
        if ((b.updatedAt || 0) >= (existing.updatedAt || 0)) {
          bikeMap.set(b.id, { ...existing, ...b, history: mergedHistory })
        } else {
          bikeMap.set(b.id, { ...b, ...existing, history: mergedHistory })
        }
      }
    })
  }
  processBikeList(localPayload.bikes)
  processBikeList(remotePayload.bikes)

  const partMap = new Map()
  const processPartList = (parts) => {
    if (!Array.isArray(parts)) return
    parts.forEach((p) => {
      if (!p || !p.id) return
      if (deletedPartSet && deletedPartSet.has(p.id)) return
      const existing = partMap.get(p.id)
      const pTs = p.updatedAt || 0
      const eTs = existing?.updatedAt || 0
      if (!existing || pTs > eTs) {
        partMap.set(p.id, { ...(existing || {}), ...p })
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
  processPartList(localPayload.parts)
  processPartList(remotePayload.parts)

  const habitMap = new Map()
  const processHabitList = (habits) => {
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
        const mergedLogs = { ...(existing.logs || {}), ...(h.logs || {}) }
        Object.keys(mergedLogs).forEach((dateKey) => {
          const el = (existing.logs || {})[dateKey]
          const il = (h.logs || {})[dateKey]
          if (el && il) {
            const newer = incomingUpdated >= existingUpdated ? il : el
            const older = incomingUpdated >= existingUpdated ? el : il
            mergedLogs[dateKey] = {
              count: Math.max(el.count || 0, il.count || 0),
              note: newer.note && newer.note.trim() ? newer.note : older.note || '',
              ...(newer.status || older.status ? { status: newer.status || older.status } : {})
            }
          }
        })

        const mergeServices = (primarySvcs, secondarySvcs) => {
          const svcMap = new Map()
          ;(secondarySvcs || []).forEach((s, idx) => {
            if (!s) return
            const key = s.id || `${s.title || ''}_${s.type || ''}_${idx}`
            svcMap.set(key, s)
          })
          ;(primarySvcs || []).forEach((s, idx) => {
            if (!s) return
            const key = s.id || `${s.title || ''}_${s.type || ''}_${idx}`
            svcMap.set(key, s)
          })
          return Array.from(svcMap.values())
        }

        if (incomingUpdated >= existingUpdated) {
          const updatedHabit = {
            ...existing,
            ...JSON.parse(JSON.stringify(h)),
            services: mergeServices(h.services, existing.services),
            chat: { ...(existing.chat || {}), ...(h.chat || {}) },
            logs: mergedLogs
          }
          STATUSES.forEach((st) => {
            if (existing[st] && (!updatedHabit[st] || existing[st] > updatedHabit[st])) {
              updatedHabit[st] = existing[st]
            }
          })
          updatedHabit.status = getStatus(updatedHabit)
          habitMap.set(h.id, updatedHabit)
        } else {
          existing.logs = mergedLogs
          existing.services = mergeServices(existing.services, h.services)
          existing.chat = { ...(h.chat || {}), ...(existing.chat || {}) }
          STATUSES.forEach((st) => {
            if (h[st] && (!existing[st] || h[st] > existing[st])) {
              existing[st] = h[st]
            }
          })
          existing.status = getStatus(existing)
        }
      }
    })
  }

  processHabitList(localPayload.jobs || localPayload.habits)
  processHabitList(remotePayload.jobs || remotePayload.habits)

  const localLog = Array.isArray(localPayload.updateLog) ? localPayload.updateLog : []
  const remoteLog = Array.isArray(remotePayload.updateLog) ? remotePayload.updateLog : []
  const cutoff24h = Date.now() - 24 * 60 * 60 * 1000

  const mergedLogMap = new Map()
  ;[...localLog, ...remoteLog].forEach((evt) => {
    if (!evt || typeof evt.timestamp !== 'number' || evt.timestamp < cutoff24h) return
    const key =
      evt.id ||
      `${evt.timestamp}_${evt.type}_${evt.habitId || evt.bikeId || evt.partId || ''}_${evt.dateKey || ''}`
    if (!mergedLogMap.has(key)) mergedLogMap.set(key, evt)
  })

  const mergedUpdateLog = Array.from(mergedLogMap.values()).sort(
    (a, b) => a.timestamp - b.timestamp
  )
  merged.updateLog = mergedUpdateLog

  mergedUpdateLog.forEach((evt) => {
    if (!evt || !evt.type) return
    if (evt.type === 'habit_delete' && evt.habitId) {
      habitMap.delete(evt.habitId)
    } else if (evt.type === 'bike_delete' && evt.bikeId) {
      bikeMap.delete(evt.bikeId)
    } else if (evt.type === 'bike_upsert' && evt.bikeId && evt.bikeData) {
      const existingBike = bikeMap.get(evt.bikeId)
      const histMap = new Map()
      ;[...(existingBike?.history || []), ...(evt.bikeData.history || [])].forEach((entry) => {
        if (entry && entry.id) histMap.set(entry.id, entry)
      })
      const mergedHistory = Array.from(histMap.values()).sort(
        (x, y) => (y.timestamp || 0) - (x.timestamp || 0)
      )
      if (!existingBike || evt.timestamp >= (existingBike.updatedAt || 0)) {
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
    } else if (evt.type === 'part_delete' && evt.partId) {
      partMap.delete(evt.partId)
    } else if (evt.type === 'part_upsert' && evt.partId && evt.partData) {
      const existingPart = partMap.get(evt.partId)
      const evtUpdatedAt = evt.partData.updatedAt || evt.timestamp || 0
      const existingUpdatedAt = existingPart?.updatedAt || 0
      if (!existingPart || evtUpdatedAt > existingUpdatedAt) {
        partMap.set(evt.partId, { ...(existingPart || {}), ...evt.partData })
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
      const existing = habitMap.get(evt.habitId)
      const mergeSvcs = (a, b) => {
        const m = new Map()
        ;(b || []).forEach((s, i) => {
          if (s) m.set(s.id || `${s.title || ''}_${s.type || ''}_${i}`, s)
        })
        ;(a || []).forEach((s, i) => {
          if (s) m.set(s.id || `${s.title || ''}_${s.type || ''}_${i}`, s)
        })
        return Array.from(m.values())
      }
      if (!existing || evt.timestamp >= (existing.updatedAt || 0)) {
        const updated = {
          ...(existing || {}),
          ...evt.habitData,
          services: mergeSvcs(evt.habitData.services, existing?.services),
          chat: { ...(existing?.chat || {}), ...(evt.habitData.chat || {}) },
          logs: { ...(existing?.logs || {}), ...(evt.habitData.logs || {}) },
          updatedAt: evt.timestamp
        }
        habitMap.set(evt.habitId, updated)
      } else {
        existing.services = mergeSvcs(existing.services, evt.habitData.services)
        existing.chat = { ...(evt.habitData.chat || {}), ...(existing.chat || {}) }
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
  merged.parts = Array.from(partMap.values())
  const mergedPrivateParts = {}
  const mergePrivMap = (map) => {
    if (!map || typeof map !== 'object') return
    Object.entries(map).forEach(([pid, pv]) => {
      if (!pv || (deletedPartSet && deletedPartSet.has(pid))) return
      const existing = mergedPrivateParts[pid]
      if (!existing || (pv.updatedAt || 0) >= (existing.updatedAt || 0)) {
        mergedPrivateParts[pid] = {
          ...(existing || {}),
          ...pv,
          partId: pid,
          ...(canonicalShopId ? { shopId: canonicalShopId } : {})
        }
      }
    })
  }
  mergePrivMap(localPayload.privateParts)
  mergePrivMap(remotePayload.privateParts)
  merged.privateParts = mergedPrivateParts
  const shopPageMap = new Map()
  const processShopPageList = (pages) => {
    if (!Array.isArray(pages)) return
    pages.forEach((sp) => {
      if (!sp || !sp.id) return
      if (deletedShopPageSet && deletedShopPageSet.has(sp.id)) return
      const existing = shopPageMap.get(sp.id)
      if (!existing || (sp.updatedAt || 0) >= (existing.updatedAt || 0)) {
        shopPageMap.set(sp.id, {
          ...(existing || {}),
          ...sp,
          ...(canonicalShopId ? { shopId: canonicalShopId } : {}),
          ...(merged.profile.shopName ? { shopName: merged.profile.shopName } : {})
        })
      }
    })
  }
  processShopPageList(localPayload.shopPages)
  processShopPageList(remotePayload.shopPages)
  merged.shopPages = Array.from(shopPageMap.values())
  merged.jobs = Array.from(habitMap.values())
  return merged
}

/**
 * Detect conflicting non-empty Shop Name or Opening Hours between two devices being merged.
 * Returns null if there are no conflicts (e.g. a brand-new empty device inheriting remote data).
 */

export function detectSyncProfileConflicts(localPayload, remotePayload, mergedPayload = null) {
  if (!localPayload || !remotePayload) return null
  const localProf = localPayload.profile || {}
  const remoteProf = remotePayload.profile || {}
  const mergedProf = (mergedPayload && mergedPayload.profile) || {}
  const fields = {}

  const localShopName = String(localProf.shopName || '').trim()
  const remoteShopName = String(remoteProf.shopName || '').trim()
  if (localShopName && remoteShopName && localShopName !== remoteShopName) {
    fields.shopName = {
      local: localShopName,
      remote: remoteShopName,
      current: String(mergedProf.shopName || remoteShopName).trim()
    }
  }

  const localHours = String(localProf.openingHours || '').trim()
  const remoteHours = String(remoteProf.openingHours || '').trim()
  if (localHours && remoteHours && localHours !== remoteHours) {
    fields.openingHours = {
      local: localHours,
      remote: remoteHours,
      current: String(mergedProf.openingHours || remoteHours).trim()
    }
  }

  if (Object.keys(fields).length === 0) return null
  return {
    detectedAt: Date.now(),
    fields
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

