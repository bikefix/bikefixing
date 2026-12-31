/**
 * Centralized storage keys, Firestore collection names, and canonical signing
 * message builders shared across Bikefix client modules.
 *
 * Legacy Habitual keys are migrated to the Bikefix namespace on startup.
 */

export const STORAGE_KEYS = Object.freeze({
  STATE: 'bikefix_tracker_v1',
  WORKSHOP_STATE: 'bikefix_workshop_v1',
  RIDER_STATE: 'bikefix_rider_v1',
  ACTIVE_ROLE: 'bikefix_active_role',
  STORAGE_ENGINE: 'bikefix_storage_engine',
  ACTIVE_STORAGE_ENGINE: 'bikefix_active_storage_engine',
  EC_KEYPAIR: 'bikefix_ec_keypair',
  BOOKING_ECDH_KEYPAIR: 'bikefix_booking_ecdh_keypair',
  SYNC_CODE: 'bikefix_firestore_sync_code',
  SYNC_SHARE_MODE: 'bikefix_firestore_share_mode',
  SYNC_TARGETS: 'bikefix_sync_targets',
  SYNC_PASSPHRASE: 'bikefix_sync_passphrase',
  CONFLICT_STRATEGY: 'bikefix_conflict_strategy',
  LAST_SYNCED_AT: 'bikefix_last_synced_at',
  RIDER_SYNC_CODE: 'bikefix_rider_firestore_sync_code',
  RIDER_SYNC_SHARE_MODE: 'bikefix_rider_firestore_share_mode',
  RIDER_SYNC_TARGETS: 'bikefix_rider_sync_targets',
  RIDER_SYNC_PASSPHRASE: 'bikefix_rider_sync_passphrase',
  RIDER_LAST_SYNCED_AT: 'bikefix_rider_last_synced_at',
  RIDER_DEVICE_REGISTRY: 'bikefix_rider_sync_devices',
  RIDER_RECOVERY_CODE_HASH: 'bikefix_rider_sync_recovery_code_hash',
  CHAT_SOUND_ENABLED: 'bikefix_chat_sound_enabled',
  CHAT_READ_AT: 'bikefix_chat_read_at',
  NOTIFICATION_PREFS: 'bikefix_notification_prefs',
  DISMISSED_NOTIFICATIONS: 'bikefix_dismissed_notifications',
  FEATURE_OPTIONS: 'bikefix_feature_options',
  LAN_SYNC_URL: 'bikefix_lan_sync_url',
  LAN_PAIR_PROOF_PREFIX: 'bikefix_lan_pair_proof_',
  LAST_BACKUP_AT: 'bikefix_last_backup_at',
  OFFLINE_CHAT_OUTBOX: 'bikefix_offline_chat_outbox',
  OFFLINE_BOOKING_OUTBOX: 'bikefix_offline_booking_outbox',
  PROCESSED_BOOKING_REQUESTS: 'bikefix_processed_booking_requests',
  DIRTY_SHARED_JOBS: 'bikefix_dirty_shared_jobs',
  DEVICE_REGISTRY: 'bikefix_sync_devices',
  RECOVERY_CODE_HASH: 'bikefix_sync_recovery_code_hash',
  WRAPPED_OWNER_KEY: 'bikefix_wrapped_owner_keypair',
  LAST_STATUS_TAB: 'bikefix_last_status_tab',
  RIDER_NAV_ROUTE: 'bikefix_rider_nav_route',
  RIDER_SAVED_PLACES: 'bikefix_rider_saved_places',
  RIDER_SAVED_ROUTES: 'bikefix_rider_saved_routes',
  RIDER_SAVED_TRAILS: 'bikefix_rider_saved_trails',
  RIDER_SAVED_PLACES_DELETED: 'bikefix_rider_deleted_places',
  RIDER_SAVED_ROUTES_DELETED: 'bikefix_rider_deleted_routes',
  RIDER_SAVED_TRAILS_DELETED: 'bikefix_rider_deleted_trails',
  LANGUAGE: 'bikefix_language',
  USE_EMULATOR: 'bikefix_use_firestore_emulator'
})

export const LEGACY_STORAGE_KEYS = Object.freeze({
  STATE: 'habitual_tracker_v1',
  STORAGE_ENGINE: 'habitual_storage_engine',
  ACTIVE_STORAGE_ENGINE: 'habitual_v2_active_engine',
  EC_KEYPAIR: 'habitual_ec_keypair',
  SYNC_CODE: 'habitual_firestore_sync_code',
  SYNC_SHARE_MODE: 'habitual_firestore_share_mode',
  SYNC_TARGETS: 'habitual_sync_targets',
  SYNC_PASSPHRASE: 'habitual_sync_passphrase',
  USE_EMULATOR: 'habitual_use_firestore_emulator',
  OFFLINE_CHAT_DELETE_OUTBOX: 'bikefix_offline_chat_delete_outbox'
})

export const DEFAULT_NOTIFICATION_PREFS = Object.freeze({
  ready: true,
  awaitingCustomer: true,
  messages: true,
  bookingUpdates: true
})

export const DEFAULT_FEATURE_OPTIONS = Object.freeze({
  custReminders: false,
  custPassport: false,
  custSeasonalAlerts: false,
  mechBundles: false,
  mechBenchChecklist: false,
  mechChatTemplates: false,
  jobActivityLogs: false,
  recCollectionAlerts: false,
  recDeskSummary: false,
  recCustomerRecall: false,
  shopQueueLoad: false,
  shopBookingTriage: false,
  shopAutoAcceptBookings: false
})

export const FEATURE_OPTION_DEFS = Object.freeze([
  {
    key: 'custReminders',
    role: 'customer',
    title: 'Bike Maintenance Reminders & Care Log',
    description:
      'Interval reminders per bike (oil chain, check chain wear, tyre pressure), quick 1-tap care logs, and overdue alerts.'
  },
  {
    key: 'custPassport',
    role: 'customer',
    title: 'Printable Bike Passport & Spend Summary',
    description:
      'Shows total logged maintenance spend and lets you print a framed ownership & verified history passport.'
  },
  {
    key: 'custSeasonalAlerts',
    role: 'customer',
    title: 'Seasonal Care Tips & Annual Spend Insights',
    description:
      'Shows a gentle seasonal maintenance tip (winter wet-lube / summer wear check) and this-year spend.'
  },
  {
    key: 'mechBundles',
    role: 'shop',
    title: '1-Tap Repair Bundles & Macros',
    description:
      'Quick workshop buttons (Puncture £20, Gear Tune £25, Brake Service £30, Safety Check £35) inside job detail.'
  },
  {
    key: 'mechBenchChecklist',
    role: 'shop',
    title: 'Bench Safety Checklist, Spec Recall & Next-Check Sign-Off',
    description:
      'Brakes/chain/tyres quick checks, past parts fitted on the bike, and optional rider next-check reminder on Sign-Off.'
  },
  {
    key: 'mechChatTemplates',
    role: 'shop',
    title: 'Quick Reply Templates & Voice Dictation',
    description:
      '1-tap quote & status reply chips in Job Chat plus microphone voice-to-note dictation on workshop logs.'
  },
  {
    key: 'jobActivityLogs',
    role: 'shop',
    title: 'Activity & Workshop Logs on Job Page',
    description:
      'Shows the Activity & Workshop Logs card on each job page for recording and viewing workshop progress notes.'
  },
  {
    key: 'recCollectionAlerts',
    role: 'shop',
    title: 'Overdue Collection Follow-Ups & Courtesy Loaner Tag',
    description:
      'Highlights bikes waiting Ready for 3+ days and tracks shop loaner bikes or courtesy locks during handover.'
  },
  {
    key: 'recDeskSummary',
    role: 'shop',
    title: 'Daily Front-Desk Counter Summary',
    description:
      'Shows a compact strip for today’s check-ins, unpaid vs. paid Ready jobs, and completed collections.'
  },
  {
    key: 'recCustomerRecall',
    role: 'shop',
    title: 'Returning Customer Visit Recall & Loaner Handover Prompt',
    description:
      'Highlights prior workshop visits on jobs and reminds staff to collect courtesy loaners at handover.'
  },
  {
    key: 'shopQueueLoad',
    role: 'shop',
    title: 'Workshop Queue Busyness Badge',
    description:
      'Displays a live To-Do workload indicator (Light / Moderate / Busy Queue) on your workshop dashboard.'
  },
  {
    key: 'shopBookingTriage',
    role: 'shop',
    title: 'Pre-Booking Triage Questions',
    description:
      'Adds quick equipment questions (Tubeless tyres, E-Bike battery key, Lock included) to the new-job booking form.'
  },
  {
    key: 'shopAutoAcceptBookings',
    role: 'shop',
    title: 'Instant Booking',
    description:
      'Customer bookings arrive already confirmed with their preferred drop-off time instead of waiting in Pending Approval. You can still reschedule or cancel any booking once it arrives.'
  }
])

const LEGACY_KEY_MIGRATIONS = Object.freeze([
  [STORAGE_KEYS.STATE, LEGACY_STORAGE_KEYS.STATE],
  [STORAGE_KEYS.STORAGE_ENGINE, LEGACY_STORAGE_KEYS.STORAGE_ENGINE],
  [STORAGE_KEYS.ACTIVE_STORAGE_ENGINE, LEGACY_STORAGE_KEYS.ACTIVE_STORAGE_ENGINE],
  [STORAGE_KEYS.EC_KEYPAIR, LEGACY_STORAGE_KEYS.EC_KEYPAIR],
  [STORAGE_KEYS.SYNC_CODE, LEGACY_STORAGE_KEYS.SYNC_CODE],
  [STORAGE_KEYS.SYNC_SHARE_MODE, LEGACY_STORAGE_KEYS.SYNC_SHARE_MODE],
  [STORAGE_KEYS.SYNC_TARGETS, LEGACY_STORAGE_KEYS.SYNC_TARGETS],
  [STORAGE_KEYS.SYNC_PASSPHRASE, LEGACY_STORAGE_KEYS.SYNC_PASSPHRASE],
  [STORAGE_KEYS.USE_EMULATOR, LEGACY_STORAGE_KEYS.USE_EMULATOR]
])

export function migrateLegacyStorageKeys(storage) {
  if (storage === undefined) {
    try {
      storage = globalThis.localStorage
    } catch (error) {
      return [{ legacyKey: 'localStorage', error }]
    }
  }
  if (!storage) return []
  const failures = []
  for (const [currentKey, legacyKey] of LEGACY_KEY_MIGRATIONS) {
    try {
      const legacyValue = storage.getItem(legacyKey)
      if (legacyValue === null) continue
      if (storage.getItem(currentKey) === null) {
        storage.setItem(currentKey, legacyValue)
      }
      storage.removeItem(legacyKey)
    } catch (error) {
      failures.push({ legacyKey, error })
    }
  }
  return failures
}

export const COLLECTIONS = Object.freeze({
  WORKSHOP_SYNC: 'workshop_sync',
  RIDER_SYNC: 'rider_sync',
  SHARED_JOBS: 'shared_jobs',
  JOB_CHATS: 'job_chats',
  JOB_CHAT_MESSAGES: 'messages',
  JOB_INVITES: 'job_invites',
  SHOP_PUBLIC: 'shop_public',
  SHOP_PAGES: 'shop_pages',
  SHOP_BOOKINGS: 'shop_bookings',
  SHOP_BOOKING_REQUESTS: 'requests'
})

/**
 * Canonical signing message contracts mirrored by `functions/src/index.ts`
 * and `functions/src/mcpPublic.ts`.
 */
export const SIGNING_CONTRACTS = Object.freeze({
  deletePublicShop(shopId, timestamp) {
    return `delete_shop_public:${shopId}:${timestamp}`
  },
  shareInvite(docId, token) {
    return `invite:${docId}:${token}`
  },
  sharedJobChatAuthInput(docId, passphrase) {
    return `bikefix_chat_auth:${docId}:${passphrase}`
  },
  sharedJobEditorAuthInput(docId, editorSecret) {
    return `bikefix_editor_auth:${docId}:${editorSecret}`
  },
  registerSharedJobParticipant(docId, mode, authProof) {
    return `${docId}:register_${mode}:${authProof}`
  },
  deleteSharedConversation(docId, deleteShareDoc = false, timestamp = 0) {
    return `delete_shared_chat:${String(docId || '').trim()}:${deleteShareDoc ? '1' : '0'}:${timestamp}`
  },
  workshopSyncAuthInput(syncCode, passphrase) {
    return `bikefix_workshop_sync:${String(syncCode || '').trim().toUpperCase()}:${passphrase}`
  },
  authorizeWorkshopSyncDevice(syncCode, authProof) {
    return `${String(syncCode || '').trim().toUpperCase()}:authorize_sync:${authProof}`
  },
  revokeWorkshopSyncDevice(syncCode, targetPublicKey, recoveryKeyHash) {
    return `${String(syncCode || '').trim().toUpperCase()}:revoke_sync:${targetPublicKey}:${recoveryKeyHash}`
  },
  workshopSyncWrite(syncCode, ciphertext, dataHash = '') {
    return `workshop_sync:${String(syncCode || '').trim().toUpperCase()}:${ciphertext}:${dataHash}`
  },
  workshopSyncChunk(syncCode, chunkId, chunkCiphertext) {
    return `workshop_sync:${String(syncCode || '').trim().toUpperCase()}:chunk:${chunkId}:${chunkCiphertext}`
  },
  riderSyncAuthInput(syncCode, passphrase) {
    return `bikefix_rider_sync:${String(syncCode || '').trim().toUpperCase()}:${passphrase}`
  },
  authorizeRiderSyncDevice(syncCode, authProof) {
    return `${String(syncCode || '').trim().toUpperCase()}:authorize_rider_sync:${authProof}`
  },
  revokeRiderSyncDevice(syncCode, targetPublicKey, recoveryKeyHash) {
    return `${String(syncCode || '').trim().toUpperCase()}:revoke_rider_sync:${targetPublicKey}:${recoveryKeyHash}`
  },
  riderSyncWrite(syncCode, ciphertext, dataHash = '') {
    return `rider_sync:${String(syncCode || '').trim().toUpperCase()}:${ciphertext}:${dataHash}`
  },
  riderSyncChunk(syncCode, chunkId, chunkCiphertext) {
    return `rider_sync:${String(syncCode || '').trim().toUpperCase()}:chunk:${chunkId}:${chunkCiphertext}`
  },
  lanBucket(syncCode, bucketName, ciphertext) {
    return `${syncCode}:${bucketName}:${ciphertext}`
  },
  lanPairProof(channel, ownerPublicKey, exp) {
    return `pair:${channel}:${ownerPublicKey}:${exp}`
  },
  shopBookingRequest(shopId, requestId, ciphertext) {
    return `shop_booking:${String(shopId || '').trim()}:${String(requestId || '').trim()}:${String(ciphertext || '')}`
  },
  shopBookingAck(shopId, requestId, status) {
    return `shop_booking_ack:${String(shopId || '').trim()}:${String(requestId || '').trim()}:${String(status || '').trim()}`
  },
  jobSignOff(canonicalJson) {
    return `bikefix_job_signoff_v1:${String(canonicalJson || '')}`
  }
})

export const MAX_VOICE_NOTE_DATA_URL_CHARS = 720000
export const MAX_CHAT_CIPHERTEXT_CHARS = 920000

const SAFE_AUDIO_DATA_URL_RE =
  /^data:(audio\/[a-z0-9.+-]+(?:\s*;\s*[a-z0-9=."'+-]+)*)\s*;base64,([A-Za-z0-9+/=\s]+)$/i

export function canonicalizeAudioMime(rawMime = '') {
  const raw = String(rawMime || '').trim()
  if (!raw) return ''
  const cleaned = raw.replace(/\s*;\s*/g, ';').replace(/["']/g, '').trim()
  return /^audio\/[a-z0-9.+-]+(?:;[a-z0-9=.+-]+)*$/i.test(cleaned) ? cleaned : ''
}

export function normalizeVoiceNote(raw) {
  if (!raw || typeof raw !== 'object') return null
  const rawDataUrl = String(raw.dataUrl || '').trim()
  if (!rawDataUrl) return null
  const match = rawDataUrl.match(SAFE_AUDIO_DATA_URL_RE)
  if (!match) return null
  const canonicalMime = canonicalizeAudioMime(match[1])
  if (!canonicalMime) return null
  const cleanB64 = match[2].replace(/\s+/g, '')
  if (!cleanB64) return null
  const dataUrl = `data:${canonicalMime};base64,${cleanB64}`
  if (dataUrl.length > MAX_VOICE_NOTE_DATA_URL_CHARS) return null
  const baseMimeMatch = canonicalMime.match(/^(audio\/[^;]+)/i)
  const fallbackMime = baseMimeMatch ? baseMimeMatch[1] : 'audio/webm'
  const mimeType = canonicalizeAudioMime(raw.mimeType) || fallbackMime
  const durationNum = Number(raw.durationSec || 0)
  const durationSec =
    Number.isFinite(durationNum) && durationNum >= 0 ? Math.min(600, Math.round(durationNum)) : 0
  return {
    dataUrl,
    mimeType,
    durationSec
  }
}

export function formatVoiceNoteLabel(durationSec = 0) {
  const secs = Math.max(0, Math.round(Number(durationSec) || 0))
  const m = Math.floor(secs / 60)
  const s = secs % 60
  return `Voice note (${m}:${String(s).padStart(2, '0')})`
}
