import { CURRENT_YEAR } from './geoPricing.js'

export function createInitialState() {
  const jobs = []
  const bikes = []
  const parts = []
  const state = {
    version: 3,
    role: null, // 'shop' | 'customer' | null (null triggers first-time prompt)
    profile: {
      displayName: '',
      ownerName: '',
      staffNames: { mechanic: [], receptionist: [] },
      roleNames: {},
      shopName: '',
      shopId: '',
    phone: '',
    email: '',
    defaultReadyMessage: '',
      openingHours: '',
      geohash: '',
      businessAddress: '',
      vatNumber: '',
      paymentTerms: '',
      currency: '',
      bookingEncryptionPublicKey: '',
      bookingEncryptionPrivateKeyJwk: '',
      instantBookingEnabled: false,
      instantBookingSince: '',
      instantBookingUpdatedAt: 0
    },
    bikes,
    deletedBikeIds: [],
    customers: [],
    deletedCustomerIds: [],
    parts,
    privateParts: {},
    deletedPartIds: [],
    shopPages: [],
    deletedShopPageIds: [],
    selectedShopId: '',
    selectedShopPublicKey: '',
    selectedShopInfo: null,
    defaultShopDismissed: false,
    customerLocation: {
      geohash: '',
      autoUpdateOnVisit: false,
      autoDownloadNearby: false,
      radiusKm: 15,
      updatedAt: 0
    },
    jobs,
    deletedJobIds: [],
    directChats: [],
    deletedDirectChatIds: [],
    remoteHashHistory: [],
    updateLog: [],
    lanSyncDiscovery: {
      addresses: [],
      port: 8787,
      protocol: 'http:',
      serverUrl: '',
      updatedAt: 0
    },
    selectedJobId: 'all',
    selectedYear: CURRENT_YEAR,
    showQuickLogOnStartup: false,
    backgroundSync: false,
    dayBoundaryMode: 'midnight',
    allPreferences: {
      sortOrder: 'manual',
      sortReverse: false,
      showStreak: false,
      showCount: true,
      showDuration: false,
      description: ''
    },
    updatedAt: 0
  }
  // Non-enumerable legacy aliases so JSON.stringify emits only `jobs` / `deletedJobIds`
  // while older callers reading `state.habits` still work transparently.
  Object.defineProperties(state, {
    habits: {
      enumerable: false,
      configurable: true,
      get() {
        return this.jobs
      },
      set(val) {
        this.jobs = Array.isArray(val) ? val : []
      }
    },
    deletedHabitIds: {
      enumerable: false,
      configurable: true,
      get() {
        return this.deletedJobIds
      },
      set(val) {
        this.deletedJobIds = Array.isArray(val) ? val : []
      }
    }
  })
  return state
}
