/**
 * Property-based fuzz test for the local-first sync merge core (no browser / emulator needed).
 *
 * It exercises `mergeStatePayloads` with generated multi-device snapshots that share entity IDs,
 * tombstones, bookings, sign-offs, chat, service unions and parts/private parts. For every case it
 * asserts the CRDT-ish invariants the rest of the app relies on:
 *
 *   - Idempotence:      merge(M, M) == M
 *   - Commutativity:    merge(A, B) == merge(B, A)
 *   - Associativity:    merge(merge(A, B), C) == merge(A, merge(B, C))
 *   - Convergence:      all 6 fold permutations of A/B/C produce the same state
 *   - Absorption:       merge(fold(A, B, C), X) == fold(A, B, C) for X in A/B/C
 *   - No loss:          every live id (minus tombstones) survives the merge
 *   - Tombstones:       deleted ids never resurrect and stay recorded in the deleted lists
 *
 * Timestamps use a single strictly-increasing logical clock so every record has a unique
 * Last-Write-Wins timestamp. This keeps the merge a total order (real devices rely on this) and
 * makes the invariants deterministic instead of depending on wall-clock ties.
 *
 * Env knobs:
 *   SYNC_FUZZ_CASES   number of random cases to run (default 400)
 *   SYNC_FUZZ_SEED    RNG seed for reproducing a failure (default 20261213)
 */
import assert from 'node:assert/strict'
import { mergeStatePayloads } from '../src/core/syncMerge.js'

const CASES = Math.max(1, Number(process.env.SYNC_FUZZ_CASES || 400))
const SEED = Number(process.env.SYNC_FUZZ_SEED || 20261213) >>> 0

function mulberry32(seed) {
  let a = seed >>> 0
  return function rnd() {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const rnd = mulberry32(SEED)
const int = (n) => Math.floor(rnd() * n)
const pick = (arr) => arr[int(arr.length)]
const chance = (p) => rnd() < p

function shuffled(arr) {
  const copy = [...arr]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = int(i + 1)
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

let clock = 1_700_000_000_000
function tick() {
  clock += 1
  return clock
}

const NAMES = ['Alice', 'Ben', 'Chloe', 'Dev', 'Erika', 'Farid']
const PART_TITLES = ['Brake Pads', 'Gear Cable', 'Chain', 'Tyre', 'Inner Tube']
const SHOP_NAMES = ['Camden Cycles', 'Hackney Bikes', 'Islington Repairs']

function makeJob(id, updatedAt, device) {
  const style = int(3)
  return {
    id,
    name: pick(['Safety Check', 'Full Service', 'Puncture Repair', 'Wheel Build']),
    status: 'Booked',
    Booked: 'a',
    updatedAt,
    notes: style === 0 ? '' : `Notes from device ${device}`,
    customer: { name: pick(NAMES), phone: `07700 9000${int(10)}`, email: `rider${int(100)}@example.com` },
    services:
      chance(0.6) || style === 1
        ? [
            {
              id: `${id}_svc_${device}_0`,
              title: 'Labour item',
              type: 'labour',
              num: 1 + int(2),
              price: 10 + int(30)
            }
          ]
        : [],
    logs: { [`2026-12-${String(10 + device).padStart(2, '0')}`]: { count: 1, note: `log ${device}` } },
    chat: chance(0.5)
      ? {
          [`chat_${device}_${int(1000)}`]: {
            txt: `hello ${device}`,
            senderName: 'Rider',
            timestamp: tick()
          }
        }
      : {},
    ...(chance(0.35)
      ? {
          booking: {
            status: pick(['pending', 'accepted', 'rejected', 'countered']),
            customerDropOffTime: '2026-12-20 10:00',
            decidedAt: tick()
          }
        }
      : {}),
    ...(chance(0.2)
      ? {
          signOff: {
            signedAt: tick(),
            signature: `sig_${device}_${int(1000)}`,
            signedByName: 'Rider'
          }
        }
      : {})
  }
}

function makeBike(id, updatedAt, device) {
  return {
    id,
    make: pick(['Trek', 'Specialized', 'Brompton']),
    model: pick(['FX 2', 'Sirrus', 'C Line']),
    updatedAt,
    notes: chance(0.4) ? `bike note ${device}` : '',
    history: chance(0.4)
      ? [
          {
            id: `${id}_hist_${device}_${int(1000)}`,
            timestamp: tick(),
            note: `history ${device}`,
            signedOff: chance(0.5)
          }
        ]
      : []
  }
}

function makeCustomer(id, updatedAt, device) {
  return {
    id,
    name: pick(NAMES),
    phone: `07700 9001${String(int(100)).padStart(2, '0')}`,
    email: `cust${int(100)}@example.com`,
    updatedAt,
    notes: chance(0.4) ? `customer note ${device}` : ''
  }
}

function makePart(id, updatedAt, device) {
  return {
    id,
    shopId: 'shop_test',
    title: pick(PART_TITLES),
    category: pick(['Brakes', 'Drivetrain', 'Tyres']),
    itemPrice: int(60),
    labourPrice: int(20),
    customerSelectable: chance(0.5),
    weight: int(20) - 5,
    signature: `part_sig_${device}_${int(1000)}`,
    ownerPublicKey: 'owner_pk',
    updatedAt
  }
}

function makePage(id, updatedAt, device) {
  return {
    id,
    shopId: 'shop_test',
    url: `/${device}`,
    title: `Page ${device}`,
    content: `content ${device}`,
    published: chance(0.7),
    Weight: int(10),
    updatedAt
  }
}

const SHARED = {
  job: ['job_shared_1', 'job_shared_2'],
  bike: ['bike_shared_1'],
  customer: ['cust_shared_1'],
  part: ['part_shared_1', 'part_shared_2'],
  page: ['page_shared_1']
}

const TOMBSTONES = {
  job: ['job_deleted_1', 'job_shared_1'],
  bike: ['bike_deleted_1'],
  customer: ['cust_deleted_1', 'cust_shared_1'],
  part: ['part_deleted_1', 'part_shared_1'],
  page: ['page_deleted_1']
}

function includedDevices() {
  const flags = [chance(0.75), chance(0.75), chance(0.75)]
  if (!flags.some(Boolean)) flags[int(3)] = true
  return flags
}

function buildSharedAssignment(kind, ids) {
  const map = new Map()
  for (const id of ids) {
    const flags = includedDevices()
    const times = shuffled([tick(), tick(), tick()])
    map.set(id, flags.map((included, device) => (included ? times[device] : null)))
  }
  return map
}

function genPayload(device, assignments, tombstoneFlags) {
  const jobs = []
  const bikes = []
  const customers = []
  const parts = []
  const pages = []
  const privateParts = {}

  const addShared = (kind, ids, make, target) => {
    for (const id of ids) {
      const times = assignments[kind].get(id)
      const t = times[device]
      if (!t) continue
      target.push(make(id, t, device))
      if (kind === 'part') {
        privateParts[id] = {
          partId: id,
          shopId: 'shop_test',
          cost: int(40),
          internalNotes: chance(0.4) ? `internal ${device}` : '',
          updatedAt: tick()
        }
      }
    }
  }

  addShared('job', SHARED.job, makeJob, jobs)
  addShared('bike', SHARED.bike, makeBike, bikes)
  addShared('customer', SHARED.customer, makeCustomer, customers)
  addShared('part', SHARED.part, makePart, parts)
  addShared('page', SHARED.page, makePage, pages)

  for (let i = 0; i < int(4); i++) {
    const id = `job_${device}_${i}`
    jobs.push(makeJob(id, tick(), device))
  }
  for (let i = 0; i < int(3); i++) bikes.push(makeBike(`bike_${device}_${i}`, tick(), device))
  for (let i = 0; i < int(3); i++) {
    customers.push(makeCustomer(`cust_${device}_${i}`, tick(), device))
  }
  for (let i = 0; i < int(3); i++) {
    const id = `part_${device}_${i}`
    parts.push(makePart(id, tick(), device))
    privateParts[id] = {
      partId: id,
      shopId: 'shop_test',
      cost: int(50),
      internalNotes: '',
      updatedAt: tick()
    }
  }
  for (let i = 0; i < int(2); i++) pages.push(makePage(`page_${device}_${i}`, tick(), device))

  const deleted = {
    deletedJobIds: [],
    deletedBikeIds: [],
    deletedCustomerIds: [],
    deletedPartIds: [],
    deletedShopPageIds: []
  }
  const deleteFields = {
    job: 'deletedJobIds',
    bike: 'deletedBikeIds',
    customer: 'deletedCustomerIds',
    part: 'deletedPartIds',
    page: 'deletedShopPageIds'
  }
  Object.entries(TOMBSTONES).forEach(([kind, ids]) => {
    ids.forEach((id, index) => {
      if (tombstoneFlags[kind][index][device]) deleted[deleteFields[kind]].push(id)
    })
  })

  return {
    version: 3,
    updatedAt: tick(),
    role: 'shop',
    profile: {
      displayName: 'Owner',
      ownerName: 'Owner',
      shopName: pick(SHOP_NAMES),
      shopId: 'shop_test',
      openingHours: 'Mon-Sat 08:30-18:00',
      staffNames: [],
      roleNames: { shop: 'Owner' }
    },
    selectedShopId: 'shop_test',
    selectedShopPublicKey: 'owner_pk',
    jobs,
    bikes,
    customers,
    parts,
    privateParts,
    shopPages: pages,
    updateLog: [],
    directChats: [],
    ...deleted
  }
}

function genCase() {
  const assignments = {
    job: buildSharedAssignment('job', SHARED.job),
    bike: buildSharedAssignment('bike', SHARED.bike),
    customer: buildSharedAssignment('customer', SHARED.customer),
    part: buildSharedAssignment('part', SHARED.part),
    page: buildSharedAssignment('page', SHARED.page)
  }
  const tombstoneFlags = {}
  Object.entries(TOMBSTONES).forEach(([kind, ids]) => {
    tombstoneFlags[kind] = ids.map(() => [chance(0.3), chance(0.3), chance(0.3)])
  })
  const payloads = [0, 1, 2].map((device) => genPayload(device, assignments, tombstoneFlags))
  return { payloads, tombstoneFlags }
}

function entityIds(list) {
  return (Array.isArray(list) ? list : []).filter((x) => x && x.id).map((x) => x.id)
}

function tombstoneIds(flags, kind) {
  const ids = TOMBSTONES[kind]
  const found = new Set()
  flags[kind].forEach((devices, index) => {
    if (devices.some(Boolean)) found.add(ids[index])
  })
  return found
}

function project(payload) {
  const p = payload || {}
  const byId = (list, normalize = (x) => x) => {
    const out = {}
    ;(Array.isArray(list) ? list : []).forEach((item) => {
      if (item && item.id) out[item.id] = normalize(item)
    })
    return out
  }
  const normJob = (job) => ({
    ...job,
    chat: job.chat || {},
    logs: job.logs || {},
    services: [...(job.services || [])].sort((a, b) => String(a.id).localeCompare(String(b.id)))
  })
  const normBike = (bike) => ({
    ...bike,
    history: [...(bike.history || [])].sort((a, b) => String(a.id).localeCompare(String(b.id)))
  })
  const priv = {}
  Object.entries(p.privateParts || {}).forEach(([id, value]) => {
    if (value) priv[id] = value
  })
  const profile = p.profile || {}
  return {
    updatedAt: p.updatedAt,
    role: p.role,
    profile: {
      displayName: profile.displayName || '',
      ownerName: profile.ownerName || '',
      shopName: profile.shopName || '',
      shopId: profile.shopId || '',
      openingHours: profile.openingHours || ''
    },
    jobs: byId(p.jobs || p.habits, normJob),
    bikes: byId(p.bikes, normBike),
    customers: byId(p.customers),
    parts: byId(p.parts),
    privateParts: priv,
    shopPages: byId(p.shopPages),
    deletedJobIds: [...new Set(p.deletedJobIds || [])].sort(),
    deletedBikeIds: [...new Set(p.deletedBikeIds || [])].sort(),
    deletedCustomerIds: [...new Set(p.deletedCustomerIds || [])].sort(),
    deletedPartIds: [...new Set(p.deletedPartIds || [])].sort(),
    deletedShopPageIds: [...new Set(p.deletedShopPageIds || [])].sort()
  }
}

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function canonical(payload) {
  return stable(project(payload))
}

const MERGE_OPTIONS = { conflictStrategy: 'latest', localDirty: true }
function merge(a, b, options = MERGE_OPTIONS) {
  return mergeStatePayloads(a, b, 2026, options)
}

function permutations(items) {
  if (items.length <= 1) return [items]
  const out = []
  items.forEach((item, index) => {
    const rest = [...items.slice(0, index), ...items.slice(index + 1)]
    permutations(rest).forEach((perm) => out.push([item, ...perm]))
  })
  return out
}

function checkCase(payloads, tombstoneFlags, caseIndex) {
  const [A, B, C] = payloads
  const context = () =>
    `case ${caseIndex} (seed ${SEED}, replay with SYNC_FUZZ_CASES=${caseIndex + 1} SYNC_FUZZ_SEED=${SEED})`

  const M = merge(A, A)
  assert.equal(
    canonical(merge(M, M)),
    canonical(M),
    `idempotence failed for self-merge at ${context()}`
  )

  const AB = merge(A, B)
  const BA = merge(B, A)
  assert.equal(canonical(AB), canonical(BA), `commutativity failed at ${context()}`)

  const ABC1 = merge(merge(A, B), C)
  const ABC2 = merge(A, merge(B, C))
  assert.equal(canonical(ABC1), canonical(ABC2), `associativity failed at ${context()}`)

  const folds = permutations(payloads).map((order) =>
    order.reduce((acc, payload) => merge(acc, payload))
  )
  const firstFold = canonical(folds[0])
  folds.forEach((fold, index) => {
    assert.equal(canonical(fold), firstFold, `convergence permutation ${index} failed at ${context()}`)
  })

  const converged = folds[0]
  for (const source of payloads) {
    assert.equal(
      canonical(merge(converged, source)),
      firstFold,
      `absorption failed at ${context()}`
    )
  }

  const kinds = [
    ['job', 'jobs', 'deletedJobIds'],
    ['bike', 'bikes', 'deletedBikeIds'],
    ['customer', 'customers', 'deletedCustomerIds'],
    ['part', 'parts', 'deletedPartIds'],
    ['page', 'shopPages', 'deletedShopPageIds']
  ]
  for (const [kind, listField, deletedField] of kinds) {
    const live = new Set()
    payloads.forEach((payload) => entityIds(payload[listField]).forEach((id) => live.add(id)))
    const dead = tombstoneIds(tombstoneFlags, kind)
    dead.forEach((id) => live.delete(id))
    const mergedIds = new Set(entityIds(converged[listField]))
    assert.deepEqual(
      [...mergedIds].sort(),
      [...live].sort(),
      `no-loss failed for ${kind}s at ${context()}`
    )
    const mergedDeleted = new Set(converged[deletedField] || [])
    dead.forEach((id) => {
      assert.ok(!mergedIds.has(id), `tombstoned ${kind} ${id} resurrected at ${context()}`)
      assert.ok(mergedDeleted.has(id), `tombstone ${id} dropped from ${deletedField} at ${context()}`)
    })
  }
}

function checkBookingDecision() {
  const base = (decidedAt, status) => ({
    version: 3,
    updatedAt: decidedAt,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    jobs: [
      {
        id: 'booking_job',
        status: 'Booked',
        Booked: 'a',
        updatedAt: decidedAt,
        services: [],
        logs: {},
        chat: {},
        booking: { status, decidedAt, customerDropOffTime: '2026-12-20 10:00' }
      }
    ]
  })
  const pending = base(100, 'pending')
  const accepted = base(300, 'accepted')
  const rejected = base(200, 'rejected')
  const options = { conflictStrategy: 'latest', localDirty: true }
  const merges = permutations([pending, accepted, rejected]).map((order) =>
    order.reduce((acc, payload) => mergeStatePayloads(acc, payload, 2026, options))
  )
  const results = merges.map(canonical)
  results.forEach((result, index) => {
    assert.equal(result, results[0], `booking decision depends on merge order (permutation ${index})`)
  })
  merges.forEach((merged) => {
    const job = merged.jobs.find((j) => j.id === 'booking_job')
    assert.equal(
      job.booking.status,
      'accepted',
      'later accept decision (highest decidedAt) must win the booking race'
    )
    assert.equal(job.booking.decidedAt, 300, 'winning booking keeps its decidedAt')
  })
}

function checkSignOffImmutability() {
  const jobWithSignOff = (signedAt) => ({
    version: 3,
    updatedAt: signedAt,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    jobs: [
      {
        id: 'signed_job',
        status: 'Ready',
        Ready: 'b',
        updatedAt: signedAt,
        services: [],
        logs: {},
        chat: {},
        signOff: { signedAt, signature: `sig_${signedAt}`, signedByName: 'Workshop', services: [] }
      }
    ]
  })
  const early = jobWithSignOff(1000)
  const late = jobWithSignOff(2000)
  const options = { conflictStrategy: 'latest', localDirty: true }
  for (const order of permutations([early, late])) {
    const merged = order.reduce((acc, payload) => mergeStatePayloads(acc, payload, 2026, options))
    const job = merged.jobs.find((j) => j.id === 'signed_job')
    assert.equal(
      job.signOff.signedAt,
      2000,
      'latest re-signed sign-off must win deterministically across merge orders'
    )
  }

  // Adding a new service to a Ready job before Collection clears a stale preliminary sign-off
  const extraPartEdit = jobWithSignOff(1500)
  delete extraPartEdit.jobs[0].signOff
  extraPartEdit.jobs[0].services = [{ id: 'svc_lock', title: 'D-Lock', type: 'part', num: 1, price: 35 }]
  for (const order of permutations([early, extraPartEdit])) {
    const merged = order.reduce((acc, payload) => mergeStatePayloads(acc, payload, 2026, options))
    const job = merged.jobs.find((j) => j.id === 'signed_job')
    assert.equal(
      job.signOff,
      undefined,
      'pre-collection service additions must clear stale preliminary sign-off'
    )
  }
}

function checkTombstonePermanence() {
  const livePart = {
    version: 3,
    updatedAt: 10,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    parts: [
      {
        id: 'part_tomb',
        shopId: 'shop_test',
        title: 'Deleted soon',
        signature: 'sig',
        ownerPublicKey: 'pk',
        updatedAt: 10
      }
    ]
  }
  const tombstone = {
    version: 3,
    updatedAt: 20,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    parts: [],
    deletedPartIds: ['part_tomb']
  }
  const options = { conflictStrategy: 'latest', localDirty: true }
  const merged = mergeStatePayloads(livePart, tombstone, 2026, options)
  assert.ok(!merged.parts.some((p) => p.id === 'part_tomb'), 'tombstoned part must not survive merge')
  assert.ok(merged.deletedPartIds.includes('part_tomb'), 'tombstone id must be recorded')
  const replayed = mergeStatePayloads(merged, livePart, 2026, options)
  assert.ok(
    !replayed.parts.some((p) => p.id === 'part_tomb'),
    'stale live part must not resurrect a tombstoned part'
  )
  assert.ok(replayed.deletedPartIds.includes('part_tomb'), 'tombstone must be permanent')
}

function checkChatClearAndLogs() {
  const options = { conflictStrategy: 'latest', localDirty: true }
  const withChat = {
    version: 3,
    updatedAt: 50,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    jobs: [
      {
        id: 'chat_job',
        status: 'Booked',
        Booked: 'a',
        updatedAt: 50,
        services: [],
        logs: {},
        chatClearedAt: 200,
        chat: {
          m100: { txt: 'old', timestamp: 100 },
          m200: { txt: 'boundary', timestamp: 200 },
          m300: { txt: 'new', timestamp: 300 }
        }
      }
    ]
  }
  const other = {
    version: 3,
    updatedAt: 40,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    jobs: [
      {
        id: 'chat_job',
        status: 'Booked',
        Booked: 'a',
        updatedAt: 40,
        services: [],
        logs: {},
        chat: { m050: { txt: 'ancient', timestamp: 50 } }
      }
    ]
  }
  for (const order of permutations([withChat, other])) {
    const merged = order.reduce((acc, payload) => mergeStatePayloads(acc, payload, 2026, options))
    const job = merged.jobs.find((j) => j.id === 'chat_job')
    assert.deepEqual(Object.keys(job.chat).sort(), ['m300'], 'cleared chat must drop old messages')
  }
}

function checkUpdateLogReplay() {
  const options = { conflictStrategy: 'latest', localDirty: true }
  const now = Date.now()
  const withLog = {
    version: 3,
    updatedAt: now,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    jobs: [],
    parts: [],
    updateLog: [
      {
        id: 'evt_part_add',
        type: 'part_upsert',
        timestamp: now,
        partId: 'part_from_log',
        partData: {
          id: 'part_from_log',
          shopId: 'shop_test',
          title: 'Log Part',
          updatedAt: now
        }
      },
      { id: 'evt_job_del', type: 'habit_delete', timestamp: now, habitId: 'job_from_log' }
    ]
  }
  const withJob = {
    version: 3,
    updatedAt: now - 1,
    role: 'shop',
    profile: { displayName: 'Owner', ownerName: 'Owner', shopName: 'Shop', shopId: 'shop_test' },
    jobs: [{ id: 'job_from_log', status: 'Booked', Booked: 'a', updatedAt: now - 1 }],
    parts: []
  }
  const merged = mergeStatePayloads(withJob, withLog, 2026, options)
  assert.ok(
    merged.parts.some((p) => p.id === 'part_from_log'),
    'part_upsert updateLog event must create the part'
  )
  assert.ok(
    !merged.jobs.some((j) => j.id === 'job_from_log'),
    'habit_delete updateLog event must remove the job'
  )
  const replay = mergeStatePayloads(merged, merged, 2026, options)
  assert.ok(
    replay.parts.some((p) => p.id === 'part_from_log') &&
      !replay.jobs.some((j) => j.id === 'job_from_log'),
    'updateLog replay must be idempotent'
  )
}

function checkCleanDevicePrefersRemote() {
  const local = {
    version: 3,
    updatedAt: 999,
    role: 'shop',
    profile: { displayName: 'Local', ownerName: 'Local', shopName: 'Local Shop', shopId: 'shop_test' },
    jobs: []
  }
  const remote = {
    version: 3,
    updatedAt: 1,
    role: 'shop',
    profile: { displayName: 'Remote', ownerName: 'Remote', shopName: 'Remote Shop', shopId: 'shop_test' },
    jobs: [{ id: 'remote_job', status: 'Booked', Booked: 'a', updatedAt: 1, services: [], logs: {} }]
  }
  const merged = mergeStatePayloads(local, remote, 2026, {
    conflictStrategy: 'latest',
    localDirty: false
  })
  assert.equal(merged.profile.shopName, 'Remote Shop', 'clean local device must accept remote shop')
  assert.ok(merged.jobs.some((j) => j.id === 'remote_job'), 'clean local device must accept remote data')
}

for (let i = 0; i < CASES; i++) {
  const { payloads, tombstoneFlags } = genCase()
  checkCase(payloads, tombstoneFlags, i)
}

checkBookingDecision()
checkSignOffImmutability()
checkTombstonePermanence()
checkChatClearAndLogs()
checkUpdateLogReplay()
checkCleanDevicePrefersRemote()

console.log(
  `PASS: e2e-sync-fuzz (seed ${SEED}, cases ${CASES}, idempotence/commutativity/associativity/convergence/absorption/no-loss/tombstones + booking/sign-off/chat/updateLog scenarios)`
)
