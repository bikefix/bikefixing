/**
 * Centralized storage keys, Firestore collection names, and canonical signing
 * message builders shared across Bikefix client modules.
 *
 * NOTE: Legacy `habitual_*` localStorage keys are preserved verbatim for
 * backwards compatibility with existing user devices.
 */

export const STORAGE_KEYS = Object.freeze({
  STATE: 'habitual_tracker_v1',
  STORAGE_ENGINE: 'habitual_storage_engine',
  LEGACY_STORAGE_ENGINE: 'habitual_v2_active_engine',
  EC_KEYPAIR: 'bikefix_ec_keypair',
  LEGACY_EC_KEYPAIR: 'habitual_ec_keypair',
  BOOKING_ECDH_KEYPAIR: 'bikefix_booking_ecdh_keypair',
  SYNC_CODE: 'habitual_firestore_sync_code',
  SYNC_SHARE_MODE: 'habitual_firestore_share_mode',
  SYNC_TARGETS: 'habitual_sync_targets',
  SYNC_PASSPHRASE: 'habitual_sync_passphrase',
  CONFLICT_STRATEGY: 'bikefix_conflict_strategy',
  LAST_SYNCED_AT: 'bikefix_last_synced_at',
  CHAT_SOUND_ENABLED: 'bikefix_chat_sound_enabled',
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
  USE_EMULATOR: 'bikefix_use_firestore_emulator',
  LEGACY_USE_EMULATOR: 'habitual_use_firestore_emulator'
})

export const COLLECTIONS = Object.freeze({
  WORKSHOP_SYNC: 'workshop_sync',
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
