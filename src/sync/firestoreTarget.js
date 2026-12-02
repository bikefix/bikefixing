import { getFirestoreDb } from './firebaseClient.js'
import { createFirestoreBackupMethods } from './firestoreBackup.js'
import { createFirestoreSharedJobMethods } from './firestoreSharedJobs.js'
import { createFirestoreChatMethods } from './firestoreChat.js'

export function createFirestoreSyncTarget(core) {
  return {
    db: null,
    unsubscribe: null,
    lastSentCiphertext: null,
    perHabitListeners: {},
    perHabitChatListeners: {},
    perHabitDebounceTimers: {},
    _inFlightUploadPromises: {},

    init() {
      if (this.db) return Promise.resolve(this.db)
      try {
        this.db = getFirestoreDb()
        return Promise.resolve(this.db)
      } catch (e) {
        return Promise.reject(e)
      }
    },

    ...createFirestoreBackupMethods(core),
    ...createFirestoreSharedJobMethods(core),
    ...createFirestoreChatMethods(core),

  // Clean Bikefix Job-named aliases (preserving legacy PerHabit/SharedHabit names above)
  uploadSharedJobBackupDebounced(job, delayMs = 600) {
    return this.uploadPerHabitBackupDebounced(job, delayMs)
  },
  uploadSharedJobBackup(job, forceUpload = false) {
    return this.uploadPerHabitBackup(job, forceUpload)
  },
  downloadSharedJobBackup(docIdParam, passphrase, options = {}) {
    return this.downloadPerHabitBackup(docIdParam, passphrase, options)
  },
  startSharedJobLiveSync(job) {
    return this.startPerHabitLiveSync(job)
  },
  stopSharedJobLiveSync(jobId) {
    return this.stopPerHabitLiveSync(jobId)
  },
  stopAllSharedJobLiveSyncs() {
    return this.stopAllPerHabitLiveSyncs()
  },
  startAllSharedJobLiveSyncs() {
    return this.startAllPerHabitLiveSyncs()
  },
  syncAllSharedJobs() {
    return this.syncAllSharedHabits()
  },
  subscribeToSharedJobMessages(docId, passphrase, onMessagesUpdatedCallback) {
    return this.subscribeToSharedHabitMessages(docId, passphrase, onMessagesUpdatedCallback)
  },
  sendSharedJobMessage(docId, text, senderName, sharedPassword, customMsgId = '') {
    return this.sendSharedHabitMessage(docId, text, senderName, sharedPassword, customMsgId)
  }
  }
}
