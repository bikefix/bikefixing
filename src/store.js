export function deepEqual(object1, object2) {
  if (!object1 && object2) return false
  if (!object1 && !object2) return false
  if (object1 && !object2) return false
  const keys1 = Object.keys(object1)
  const keys2 = Object.keys(object2)
  if (keys1.length !== keys2.length) {
    return false
  }
  for (const key of keys1) {
    const val1 = object1[key]
    const val2 = object2[key]
    const areObjects =
      val1 !== null && typeof val1 === 'object' && val2 !== null && typeof val2 === 'object'
    if ((areObjects && !deepEqual(val1, val2)) || (!areObjects && val1 !== val2)) {
      return false
    }
  }
  return true
}

function updateState(state, data, type) {
  if (!data) return state
  if (!state[type]) state[type] = {}

  if (data.id) {
    if (deepEqual(state[type][data.id], data)) {
      return state
    }
    state[type][data.id] = data
    return state
  }
  if (typeof data === 'string') {
    delete state[type][data]
    return state
  }
  if (Array.isArray(data)) {
    data.forEach((doc) => {
      if (doc.id && !deepEqual(state[type][doc.id], doc)) {
        state[type][doc.id] = doc
      }
    })
    return state
  }
  Object.keys(data).forEach((key) => {
    if (!deepEqual(state[type][key], data[key])) {
      state[type][key] = data[key]
    }
  })
  return state
}

class Store extends EventTarget {
  constructor({ state, mutations, getters }) {
    super()
    this.state = state
    this._mutations = mutations
    this.getters = {}

    Object.keys(getters).forEach((key) => {
      Object.defineProperty(this.getters, key, {
        get: () => getters[key](this.state),
        enumerable: true
      })
    })
  }

  commit(type, payload) {
    const mutation = this._mutations[type]
    if (mutation) {
      mutation(this.state, payload)
      this.dispatchEvent(new CustomEvent('change', { detail: { type, payload, state: this.state } }))
      this.dispatchEvent(
        new CustomEvent(`change:${type}`, { detail: { payload, state: this.state } })
      )
    }
  }

  subscribe(fn) {
    const handler = (e) => fn(e.detail, this.state)
    this.addEventListener('change', handler)
    return () => this.removeEventListener('change', handler)
  }
}

const store = new Store({
  state: {
    bikes: {},
    closed: {},
    content: {},
    emails: {},
    jobs: {},
    jobsList: [],
    jobsSearch: [],
    msgList: [],
    pages: {},
    parts: {},
    suppliers: {},
    team: {},
    user: {
      uid: '',
      _phoneNumber: '',
      phoneNumber: '',
      phone: '',
      address: '',
      city: '',
      country: '',
      displayName: '',
      postcode: '',
      email: '',
      emailVerified: false,
      keys: {},
      name: '',
      bikeshop: {},
      photoURL: '',
      sentEmailVerification: false,
      updated: ''
    },
    users: {}
  },
  mutations: {
    jobSearch(state, job) {
      if (job.id) {
        return (state.jobsSearch[job.id] = job)
      }
    },
    setMsgList(state, list) {
      state.msgList = list
    },
    setJobsList(state, list) {
      state.jobsList = list
    },
    setUser(state, user) {
      state.user = user
    },
    setPage(state, page) {
      updateState(state, page, 'pages')
    },
    suppliers(state, suppliers) {
      updateState(state, suppliers, 'suppliers')
    },
    content(state, content) {
      updateState(state, content, 'content')
    },
    emails(state, emails) {
      updateState(state, emails, 'emails')
    },
    pages(state, pages) {
      updateState(state, pages, 'pages')
    },
    bikes(state, bikes) {
      updateState(state, bikes, 'bikes')
    },
    parts(state, parts) {
      updateState(state, parts, 'parts')
    },
    users(state, users) {
      updateState(state, users, 'users')
    },
    jobs(state, jobs) {
      updateState(state, jobs, 'jobs')
    }
  },
  getters: {
    publicParts: (state) => {
      return Object.keys(state.parts).reduce((a, partID) => {
        if (state.parts[partID].content) {
          a.push({ id: partID, ...state.parts[partID], cost: '' })
        }
        return a
      }, [])
    },
    jobs: (state) => {
      return Object.keys(state.jobs).map((id) => {
        if (state.jobs[id].id) return state.jobs[id]
        return { ...state.jobs[id], id }
      })
    },
    team: (state) => {
      return Object.keys(state.team).map((id) => {
        if (state.team[id].uid) return state.team[id]
        return { id, ...state.team[id] }
      })
    },
    parts: (state) => {
      return Object.keys(state.parts).map((id) => {
        if (state.parts[id].id) return state.parts[id]
        return { id, ...state.parts[id] }
      })
    },
    emails: (state) => {
      return Object.keys(state.emails).map((id) => {
        if (state.emails[id].id) return state.emails[id]
        return { id, ...state.emails[id] }
      })
    },
    content: (state) => {
      return Object.keys(state.content).map((id) => {
        if (state.content[id].id) return state.content[id]
        return { id, ...state.content[id] }
      })
    },
    suppliers: (state) => {
      return Object.keys(state.suppliers).map((id) => {
        if (state.suppliers[id].id) return state.suppliers[id]
        return { id, ...state.suppliers[id] }
      })
    }
  }
})

export default store
