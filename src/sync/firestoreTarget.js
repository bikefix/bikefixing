import { getFirestoreDbAsync } from './firebaseClient.js'
import { createFirestoreBackupMethods } from './firestoreBackup.js'
import { createFirestoreSharedJobMethods } from './firestoreSharedJobs.js'
import { createFirestoreChatMethods } from './firestoreChat.js'
import { createFirestoreBookingInboxMethods } from './firestoreBookingInbox.js'

export function createFirestoreSyncTarget(core) {
  const target = {
    db: null,
    unsubscribe: null,
    perHabitListeners: {},
    perHabitChatListeners: {},
    perHabitDebounceTimers: {},
    perHabitDebounceResolvers: {},
    _inFlightUploadPromises: {},

    init() {
      if (this.db) return Promise.resolve(this.db)
      return getFirestoreDbAsync().then((db) => {
        this.db = db
        return db
      })
    },

    ...createFirestoreBackupMethods(core),
    ...createFirestoreSharedJobMethods(core),
    ...createFirestoreChatMethods(core),
    ...createFirestoreBookingInboxMethods(core),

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
  ensureAllSharedJobLiveSyncs() {
    return this.ensureAllPerHabitLiveSyncs()
  },
  syncAllSharedJobs() {
    return this.syncAllSharedHabits()
  },
  subscribeToSharedJobMessages(docId, passphrase, onMessagesUpdatedCallback) {
    return this.subscribeToSharedHabitMessages(docId, passphrase, onMessagesUpdatedCallback)
  },
  sendSharedJobMessage(docId, text, senderName, sharedPassword, customMsgId = '', options = {}) {
    return this.sendSharedHabitMessage(docId, text, senderName, sharedPassword, customMsgId, options)
  }
  }
  Object.defineProperties(target, {
    lastSentCiphertext: {
      enumerable: true,
      configurable: true,
      get() {
        return target.getChannel().lastSentCiphertext
      },
      set(val) {
        target.getChannel().lastSentCiphertext = val
      }
    },
    lastSeenRemoteKey: {
      enumerable: true,
      configurable: true,
      get() {
        return target.getChannel().lastSeenRemoteKey
      },
      set(val) {
        target.getChannel().lastSeenRemoteKey = val
      }
    },
    lastSyncedHashKey: {
      enumerable: true,
      configurable: true,
      get() {
        return target.getChannel().lastSyncedHashKey
      },
      set(val) {
        target.getChannel().lastSyncedHashKey = val
      }
    },
    _incomingChain: {
      enumerable: true,
      configurable: true,
      get() {
        return target.getChannel()._incomingChain
      }
    },
    _uploadChain: {
      enumerable: true,
      configurable: true,
      get() {
        return target.getChannel()._uploadChain
      }
    }
  })
  return target
}
