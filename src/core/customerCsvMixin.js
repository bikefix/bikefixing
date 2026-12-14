import { createInitialState } from './stateSchema.js'

export class CustomerCsvMethods {
  _normalizeCsvCustomerHeader(h) {
    return String(h || '')
      .trim()
      .toLowerCase()
      .replace(/[#()[\]:/\\._-]+/g, ' ')
      .replace(/\b(?:e\s*bikes?|bicycles?|cycles?)\b/g, (m) => (m.endsWith('s') ? 'bikes' : 'bike'))
      .replace(/\s+/g, '')
  }

  _namesLookCompatibleForMerge(nameA, nameB) {
    const norm = (s) =>
      String(s || '')
        .trim()
        .toLowerCase()
        .replace(/^(?:mr|mrs|ms|miss|mx|dr|prof)\b\.?\s*/i, '')
        .replace(/[^a-z0-9\s]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
    const a = norm(nameA)
    const b = norm(nameB)
    if (!a || !b || a === b) return true
    const aParts = a.split(' ').filter(Boolean)
    const bParts = b.split(' ').filter(Boolean)
    if (aParts.length === 0 || bParts.length === 0) return true
    const aLast = aParts[aParts.length - 1]
    const bLast = bParts[bParts.length - 1]
    const aFirst = aParts[0]
    const bFirst = bParts[0]
    const lastSimilar =
      aLast === bLast ||
      (aLast.length >= 3 && bLast.length >= 3 && (aLast.startsWith(bLast) || bLast.startsWith(aLast))) ||
      aLast[0] === bLast[0]
    if (aParts.length === 1 || bParts.length === 1) {
      return aParts[0] === bParts[0] || aLast === bLast
    }
    if (aLast === bLast) {
      return (
        ((aFirst.length <= 2 || bFirst.length <= 2) && aFirst[0] === bFirst[0]) ||
        (aFirst.length >= 2 && bFirst.length >= 2 && aFirst.slice(0, 2) === bFirst.slice(0, 2)) ||
        aFirst.startsWith(bFirst) ||
        bFirst.startsWith(aFirst) ||
        aParts.some((tok) => bParts.includes(tok) && tok !== aLast)
      )
    }
    if (aFirst === bFirst && lastSimilar) return true
    return false
  }

  _extractCustomerBikeColumns(rawHeaders) {
    const headers = rawHeaders.map((h) => this._normalizeCsvCustomerHeader(h))
    const allIndicesOf = (...names) => {
      const out = []
      for (let i = 0; i < headers.length; i++) {
        if (names.includes(headers[i])) out.push(i)
      }
      return out
    }
    const idxOf = (...names) => {
      for (const n of names) {
        const idx = headers.indexOf(n)
        if (idx >= 0) return idx
      }
      return -1
    }

    let maxBikeSlot = 6
    const numberedFieldRegex =
      /^(?:bike)?(id|name|make|brand|model|year|type|color|colour|framenumber|frameno|frame|serialnumber|serialno|serial|notes|description)?(\d+)$|^(?:bike)(\d+)(id|name|make|brand|model|year|type|color|colour|framenumber|frameno|frame|serialnumber|serialno|serial|notes|description)?$/
    for (const h of headers) {
      const m = h.match(numberedFieldRegex)
      if (m) {
        const n = Number(m[2] || m[3])
        if (Number.isInteger(n) && n > maxBikeSlot) maxBikeSlot = n
      }
    }

    const bikeSlots = []
    for (let n = 1; n <= maxBikeSlot; n++) {
      const slot = {
        id: idxOf(`bikeid${n}`, `bike${n}id`),
        name: idxOf(`bikename${n}`, `bike${n}name`, `bike${n}`),
        make: idxOf(`bikemake${n}`, `bike${n}make`, `bikebrand${n}`, `bike${n}brand`, `make${n}`, `brand${n}`),
        model: idxOf(`bikemodel${n}`, `bike${n}model`, `model${n}`),
        year: idxOf(`bikeyear${n}`, `bike${n}year`, `year${n}`),
        type: idxOf(`biketype${n}`, `bike${n}type`, `type${n}`),
        color: idxOf(`bikecolor${n}`, `bikecolour${n}`, `bike${n}color`, `bike${n}colour`, `color${n}`, `colour${n}`),
        frameNumber: idxOf(
          `framenumber${n}`,
          `frameno${n}`,
          `frame${n}`,
          `bikeframenumber${n}`,
          `bikeframeno${n}`,
          `bikeframe${n}`,
          `bike${n}framenumber`,
          `bike${n}frameno`,
          `bike${n}frame`,
          `serialnumber${n}`,
          `serialno${n}`,
          `serial${n}`,
          `bikeserial${n}`,
          `bike${n}serial`
        ),
        notes: idxOf(
          `bikenotes${n}`,
          `bikedescription${n}`,
          `bike${n}notes`,
          `bike${n}description`,
          `notes${n}`
        )
      }
      if (n === 1) {
        if (slot.id < 0) slot.id = idxOf('bikeid')
        if (slot.name < 0) slot.name = idxOf('bikename', 'bike')
        if (slot.make < 0) slot.make = idxOf('bikemake', 'make', 'brand', 'bikebrand')
        if (slot.model < 0) slot.model = idxOf('bikemodel', 'model')
        if (slot.year < 0) slot.year = idxOf('bikeyear', 'year')
        if (slot.type < 0) slot.type = idxOf('biketype', 'type')
        if (slot.color < 0) slot.color = idxOf('bikecolor', 'bikecolour', 'color', 'colour')
        if (slot.frameNumber < 0) {
          slot.frameNumber = idxOf(
            'framenumber',
            'frameno',
            'frame',
            'bikeframe',
            'serialnumber',
            'serial',
            'serialno',
            'vin'
          )
        }
        if (slot.notes < 0) slot.notes = idxOf('bikenotes', 'bikedescription')
      }
      if (Object.values(slot).some((idx) => idx >= 0)) {
        bikeSlots.push(slot)
      }
    }

    // Handle repeated unnumbered bike columns (e.g. "Bike, Bike" or "Bike Make, Bike Model, Bike Make, Bike Model")
    const usedColIndices = new Set(
      bikeSlots.flatMap((slot) => Object.values(slot).filter((idx) => idx >= 0))
    )
    const repeatedFields = {
      name: allIndicesOf('bikename', 'bike').filter((idx) => !usedColIndices.has(idx)),
      make: allIndicesOf('bikemake', 'make', 'brand').filter((idx) => !usedColIndices.has(idx)),
      model: allIndicesOf('bikemodel', 'model').filter((idx) => !usedColIndices.has(idx)),
      year: allIndicesOf('bikeyear', 'year').filter((idx) => !usedColIndices.has(idx)),
      type: allIndicesOf('biketype', 'type').filter((idx) => !usedColIndices.has(idx)),
      color: allIndicesOf('bikecolor', 'bikecolour', 'color', 'colour').filter((idx) => !usedColIndices.has(idx)),
      frameNumber: allIndicesOf('framenumber', 'frameno', 'frame', 'serialnumber', 'serial', 'serialno').filter(
        (idx) => !usedColIndices.has(idx)
      ),
      notes: allIndicesOf('bikenotes', 'bikedescription').filter((idx) => !usedColIndices.has(idx))
    }
    const extraRepeatCount = Math.max(
      0,
      ...Object.values(repeatedFields).map((arr) => arr.length)
    )
    for (let k = 0; k < extraRepeatCount; k++) {
      bikeSlots.push({
        id: -1,
        name: repeatedFields.name[k] ?? -1,
        make: repeatedFields.make[k] ?? -1,
        model: repeatedFields.model[k] ?? -1,
        year: repeatedFields.year[k] ?? -1,
        type: repeatedFields.type[k] ?? -1,
        color: repeatedFields.color[k] ?? -1,
        frameNumber: repeatedFields.frameNumber[k] ?? -1,
        notes: repeatedFields.notes[k] ?? -1
      })
    }

    const multiBikeCols = allIndicesOf('bikes', 'customerbikes', 'bikelist', 'bikesowned')
    return { headers, idxOf, bikeSlots, multiBikeCols, headerCount: headers.length }
  }

  _extractRowBikeCandidates(row, colSpec, cellFn) {
    const candidates = []
    const pushSplitList = (rawVal, allowCommaSplit) => {
      const text = String(rawVal || '').trim()
      if (!text) return
      const splitter = allowCommaSplit ? /[\r\n;|,]+/ : /[\r\n;|]+/
      const items = text
        .split(splitter)
        .map((s) => s.trim())
        .filter(Boolean)
      for (const item of items) {
        let name = item
        let year = ''
        const yearMatch = item.match(/\((19\d{2}|20\d{2})\)$/)
        if (yearMatch) {
          year = yearMatch[1]
          name = item.slice(0, yearMatch.index).trim()
        }
        candidates.push({
          id: '',
          name: name || item,
          make: '',
          model: '',
          year,
          type: '',
          color: '',
          frameNumber: '',
          notes: ''
        })
      }
    }

    for (const slot of colSpec.bikeSlots) {
      const bikeId = cellFn(row, slot.id)
      const bikeName = cellFn(row, slot.name)
      const bikeMake = cellFn(row, slot.make)
      const bikeModel = cellFn(row, slot.model)
      const bikeYear = cellFn(row, slot.year)
      const bikeType = cellFn(row, slot.type)
      const bikeColor = cellFn(row, slot.color)
      const frameNumber = cellFn(row, slot.frameNumber)
      const bikeNotes = cellFn(row, slot.notes)

      // If a standalone single bike/name column contains newline/semicolon/pipe separated bikes
      // and no make/model/year/type/frame/notes exist in that slot, split them into distinct bikes.
      if (
        bikeName &&
        !bikeMake &&
        !bikeModel &&
        !bikeYear &&
        !bikeType &&
        !frameNumber &&
        !bikeNotes &&
        /[\r\n;|]/.test(bikeName)
      ) {
        pushSplitList(bikeName, false)
        continue
      }

      if (
        !bikeId &&
        !bikeName &&
        !bikeMake &&
        !bikeModel &&
        !frameNumber &&
        !bikeType &&
        !bikeYear &&
        !bikeColor &&
        !bikeNotes
      ) {
        continue
      }

      candidates.push({
        id: bikeId,
        name: bikeName,
        make: bikeMake,
        model: bikeModel,
        year: bikeYear,
        type: bikeType,
        color: bikeColor,
        frameNumber,
        notes: bikeNotes
      })
    }

    for (const colIdx of colSpec.multiBikeCols) {
      const raw = cellFn(row, colIdx)
      if (raw) pushSplitList(raw, true)
    }

    // Preserve ragged unheadered trailing cells as extra bikes rather than dropping them
    for (let idx = colSpec.headerCount; idx < row.length; idx++) {
      const extraVal = cellFn(row, idx)
      if (extraVal) {
        pushSplitList(extraVal, false)
      }
    }

    return candidates
  }

  importCustomersFromCsv(csvText) {
    if (!this.canManageCustomers()) {
      throw new Error('Only the Bike Shop Owner or Receptionist can import customers.')
    }
    const rows = this.parseCsvRows(csvText)
    if (rows.length < 2) {
      return {
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        bikesImportedCount: 0,
        mergedDuplicatesCount: 0,
        customers: []
      }
    }

    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.customers)) this.state.customers = []
    if (!Array.isArray(this.state.bikes)) this.state.bikes = []
    this.pruneUpdateLog()

    const { idxOf, bikeSlots, multiBikeCols, headerCount } = this._extractCustomerBikeColumns(rows[0])
    const colSpec = { bikeSlots, multiBikeCols, headerCount }

    const col = {
      id: idxOf('workshopid', 'id', 'customerid', 'clientid'),
      externalId: idxOf('externalid', 'extid', 'reference', 'ref'),
      name: idxOf('name', 'customername', 'fullname', 'customer', 'clientname', 'client', 'contactname', 'contact', 'company'),
      title: idxOf('title', 'salutation'),
      firstName: idxOf('firstname', 'givenname', 'forename'),
      lastName: idxOf('lastname', 'surname', 'familyname'),
      email: idxOf('email', 'emailaddress', 'mail', 'primaryemail', 'emailprimary'),
      phone: idxOf(
        'phonenumber',
        'phone',
        'phonemobile',
        'mobile',
        'mobilephone',
        'cell',
        'cellphone',
        'tel',
        'telephone',
        'contactnumber',
        'primaryphone'
      ),
      landline: idxOf('landline', 'homenumber', 'homephone', 'landlinenumber', 'phonehome'),
      addressLine1: idxOf('addressline1', 'address1', 'streetaddress', 'street', 'address'),
      addressLine2: idxOf('addressline2', 'address2'),
      town: idxOf('town', 'city', 'locality', 'citytown'),
      postcode: idxOf('postcode', 'postalcode', 'zip', 'zipcode'),
      notes: idxOf('notes', 'customernotes', 'receptionnotes', 'comments', 'memo')
    }

    const customerIndexById = new Map()
    const customerByExtId = new Map()
    const customersByEmail = new Map()
    const customersByPhone = new Map()
    const customersByName = new Map()
    const addToBucket = (map, key, cust) => {
      if (!key || !cust) return
      let arr = map.get(key)
      if (!arr) {
        arr = []
        map.set(key, arr)
      }
      if (!arr.includes(cust)) arr.push(cust)
    }
    const indexCustomer = (cust, idx) => {
      if (!cust || !cust.id) return
      customerIndexById.set(cust.id, idx)
      if (cust.externalId) customerByExtId.set(String(cust.externalId).trim(), cust)
      const em = this._normalizeCustomerEmail(cust.email)
      if (em) addToBucket(customersByEmail, em, cust)
      const ph = this._normalizeCustomerPhone(cust.phone)
      if (ph.length >= 5) addToBucket(customersByPhone, ph, cust)
      const ll = this._normalizeCustomerPhone(cust.landline)
      if (ll.length >= 5) addToBucket(customersByPhone, ll, cust)
      const nm = this._normalizeCustomerName(cust.name)
      if (nm) addToBucket(customersByName, nm, cust)
    }
    this.state.customers.forEach((c, idx) => indexCustomer(c, idx))

    const bikesByCustomerId = new Map()
    const bikeById = new Map()
    const unlinkedBikes = []
    this.state.bikes.forEach((b) => {
      if (!b) return
      if (b.id) bikeById.set(b.id, b)
      if (b.customerId) {
        if (!bikesByCustomerId.has(b.customerId)) bikesByCustomerId.set(b.customerId, [])
        bikesByCustomerId.get(b.customerId).push(b)
      } else {
        unlinkedBikes.push(b)
      }
    })

    const deletedCustomerSet =
      Array.isArray(this.state.deletedCustomerIds) && this.state.deletedCustomerIds.length > 0
        ? new Set(this.state.deletedCustomerIds)
        : null
    const deletedBikeSet =
      Array.isArray(this.state.deletedBikeIds) && this.state.deletedBikeIds.length > 0
        ? new Set(this.state.deletedBikeIds)
        : null

    // Track latest updateLog indices for O(1) coalescing across duplicate/re-imported rows in the same batch
    const customerEventIdx = new Map()
    const bikeEventIdx = new Map()
    if (Array.isArray(this.state.updateLog)) {
      for (let idx = 0; idx < this.state.updateLog.length; idx++) {
        const evt = this.state.updateLog[idx]
        if (!evt) continue
        if (evt.type === 'customer_upsert' && evt.customerId) {
          customerEventIdx.set(evt.customerId, idx)
        } else if (evt.type === 'bike_upsert' && evt.bikeId) {
          bikeEventIdx.set(evt.bikeId, idx)
        }
      }
    }
    const upsertBatchEvent = (type, idField, entityId, dataField, entityData) => {
      const idxMap = type === 'customer_upsert' ? customerEventIdx : bikeEventIdx
      const existingPos = idxMap.get(entityId)
      const nextEvt = this.recordUpdateEvent(
        { type, [idField]: entityId, [dataField]: entityData },
        { skipPrune: true }
      )
      if (!nextEvt) return
      if (existingPos !== undefined && this.state.updateLog[existingPos]) {
        const lastIdx = this.state.updateLog.length - 1
        if (lastIdx > existingPos && this.state.updateLog[lastIdx] === nextEvt) {
          this.state.updateLog[existingPos] = nextEvt
          this.state.updateLog.pop()
          idxMap.set(entityId, existingPos)
          return
        }
      }
      const pos = this.state.updateLog.indexOf(nextEvt)
      if (pos >= 0) idxMap.set(entityId, pos)
    }

    const cell = (r, index) => (index >= 0 && index < r.length ? String(r[index] || '').trim() : '')
    const findIndexedMatch = ({ rawId, externalId, name, phone, landline, email }) => {
      if (externalId && customerByExtId.has(externalId)) {
        return customerByExtId.get(externalId)
      }
      const normPhone = this._normalizeCustomerPhone(phone || landline)
      const normEmail = this._normalizeCustomerEmail(email)
      const normName = this._normalizeCustomerName(name)
      const phoneMatches = normPhone.length >= 5 ? customersByPhone.get(normPhone) || [] : []
      const emailMatches = normEmail ? customersByEmail.get(normEmail) || [] : []

      if (rawId) {
        // Explicit different Workshop ID on CSV row: consolidate duplicates of the SAME person
        // (matching contact AND compatible name, or matching BOTH email and phone) without
        // collapsing distinct household members sharing one family email/landline.
        if (phoneMatches.length > 0 && emailMatches.length > 0) {
          const both = phoneMatches.find((c) => emailMatches.includes(c))
          if (both) return both
        }
        const contactCandidates = [...phoneMatches, ...emailMatches]
        for (const cand of contactCandidates) {
          if (this._namesLookCompatibleForMerge(name, cand.name)) {
            return cand
          }
        }
        return null
      }

      if (phoneMatches.length > 0) return phoneMatches[0]
      if (emailMatches.length > 0) return emailMatches[0]
      if (normName) {
        const nameMatches = customersByName.get(normName) || []
        for (const c of nameMatches) {
          const cPhone = this._normalizeCustomerPhone(c.phone || c.landline)
          const cEmail = this._normalizeCustomerEmail(c.email)
          if (normPhone && cPhone && normPhone !== cPhone) continue
          if (normEmail && cEmail && normEmail !== cEmail) continue
          return c
        }
      }
      return null
    }

    let importedCount = 0
    let updatedCount = 0
    let skippedCount = 0
    let bikesImportedCount = 0
    let mergedDuplicatesCount = 0
    const touchedCustomers = []
    const touchedCustomerSet = new Set()
    const now = Date.now()

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]
      const rawId = cell(r, col.id)
      const externalId = cell(r, col.externalId)
      const title = cell(r, col.title)
      const firstName = cell(r, col.firstName)
      const lastName = cell(r, col.lastName)
      const directName = cell(r, col.name)
      const combinedName = [title, firstName, lastName].filter(Boolean).join(' ')
      const name = directName || combinedName
      const rawPhone = cell(r, col.phone)
      const landline = cell(r, col.landline)
      const phone = rawPhone || landline
      const email = cell(r, col.email)
      const addressLine1 = cell(r, col.addressLine1)
      const addressLine2 = cell(r, col.addressLine2)
      const town = cell(r, col.town)
      const postcode = cell(r, col.postcode)
      const notes = cell(r, col.notes)

      const existingById =
        rawId && customerIndexById.has(rawId)
          ? this.state.customers[customerIndexById.get(rawId)]
          : null

      if (!name && !phone && !email) {
        const continuationExisting =
          existingById || (externalId && customerByExtId.get(externalId)) || null
        if (!continuationExisting) {
          skippedCount++
          continue
        }
      }

      const matchedOther = existingById
        ? null
        : findIndexedMatch({ rawId, externalId, name, phone, landline, email })
      const existing = existingById || matchedOther
      const isMergedDuplicate = Boolean(rawId && matchedOther && matchedOther.id !== rawId)
      if (isMergedDuplicate) mergedDuplicatesCount++

      const id =
        existing?.id ||
        rawId ||
        'cust_' + now.toString(36) + '_' + i + '_' + Math.random().toString(36).substring(2, 5)

      const mergedRaw = existing
        ? {
            ...existing,
            id,
            externalId: existing.externalId || externalId || '',
            firstName: firstName || existing.firstName || '',
            lastName: lastName || existing.lastName || '',
            name: (existing.name && isMergedDuplicate ? existing.name : name) || existing.name || '',
            phone: phone || existing.phone || '',
            landline: landline || existing.landline || '',
            email: email || existing.email || '',
            addressLine1: addressLine1 || existing.addressLine1 || '',
            addressLine2: addressLine2 || existing.addressLine2 || '',
            town: town || existing.town || '',
            postcode: postcode || existing.postcode || '',
            notes: notes || existing.notes || '',
            updatedAt: now + i
          }
        : {
            id,
            externalId,
            firstName,
            lastName,
            name,
            phone,
            landline,
            email,
            addressLine1,
            addressLine2,
            town,
            postcode,
            notes,
            createdAt: now + i,
            updatedAt: now + i
          }

      const serialized = this._serializeCustomer(mergedRaw)
      if (!serialized) {
        skippedCount++
        continue
      }

      const existingIdx = customerIndexById.has(id) ? customerIndexById.get(id) : -1
      if (existingIdx >= 0) {
        this.state.customers[existingIdx] = serialized
        if (!touchedCustomerSet.has(id)) updatedCount++
        indexCustomer(serialized, existingIdx)
      } else {
        const pushIdx = this.state.customers.length
        this.state.customers.push(serialized)
        importedCount++
        indexCustomer(serialized, pushIdx)
      }
      if (!touchedCustomerSet.has(id)) {
        touchedCustomerSet.add(id)
        touchedCustomers.push(serialized)
      } else {
        const tIdx = touchedCustomers.findIndex((c) => c.id === id)
        if (tIdx >= 0) touchedCustomers[tIdx] = serialized
      }

      if (deletedCustomerSet && deletedCustomerSet.delete(id)) {
        this.state.deletedCustomerIds = this.state.deletedCustomerIds.filter((d) => d !== id)
      }

      upsertBatchEvent('customer_upsert', 'customerId', id, 'customerData', serialized)

      const linkedList = bikesByCustomerId.get(serialized.id) || []
      const matchedUnlinked =
        unlinkedBikes.length > 0
          ? unlinkedBikes.filter((b) => this._entityMatchesCustomer(b, serialized))
          : []
      const preExistingBikes =
        matchedUnlinked.length > 0 ? [...linkedList, ...matchedUnlinked] : linkedList.slice()
      const claimedExistingIds = new Set()

      const rowBikes = this._extractRowBikeCandidates(r, colSpec, cell)
      for (let sIdx = 0; sIdx < rowBikes.length; sIdx++) {
        const cand = rowBikes[sIdx]
        const bikeName = cand.name
        const bikeMake = cand.make
        const bikeModel = cand.model
        const bikeYear = cand.year
        const bikeType = cand.type
        const bikeColor = cand.color
        const frameNumber = cand.frameNumber
        const bikeNotes = cand.notes

        const matchingById =
          cand.id && !claimedExistingIds.has(cand.id) ? bikeById.get(cand.id) || null : null
        const matchingBike =
          matchingById ||
          preExistingBikes.find((b) => {
            if (claimedExistingIds.has(b.id)) return false
            if (
              frameNumber &&
              b.frameNumber &&
              String(b.frameNumber).trim().toLowerCase() === frameNumber.toLowerCase()
            ) {
              return true
            }
            const bMake = String(b.make || '').trim().toLowerCase()
            const bModel = String(b.model || '').trim().toLowerCase()
            const bName = String(b.name || '').trim().toLowerCase()
            const exactFieldsMatch =
              bMake === bikeMake.toLowerCase() &&
              bModel === bikeModel.toLowerCase() &&
              bName === bikeName.toLowerCase()
            if (exactFieldsMatch) {
              return (
                !frameNumber ||
                !b.frameNumber ||
                String(b.frameNumber).trim().toLowerCase() === frameNumber.toLowerCase()
              )
            }
            // Match single-label vs split Make+Model (e.g. "Brompton C Line" vs make="Brompton" model="C Line")
            const candLabel = (bikeName || `${bikeMake} ${bikeModel}`.trim()).toLowerCase()
            const existingLabel = (bName || `${bMake} ${bModel}`.trim() || String(b.displayName || '').trim().toLowerCase())
            const candIsSingleLabel = Boolean(bikeName) && !bikeMake && !bikeModel
            const existingIsSingleLabel = Boolean(bName || b.displayName) && !bMake && !bModel
            if (
              (candIsSingleLabel || existingIsSingleLabel) &&
              candLabel &&
              existingLabel &&
              candLabel === existingLabel &&
              (!frameNumber ||
                !b.frameNumber ||
                String(b.frameNumber).trim().toLowerCase() === frameNumber.toLowerCase())
            ) {
              return true
            }
            return false
          })

        if (matchingBike) {
          claimedExistingIds.add(matchingBike.id)
          let enriched = false
          if (matchingBike.customerId !== serialized.id) {
            matchingBike.customerId = serialized.id
            if (!bikesByCustomerId.has(serialized.id)) bikesByCustomerId.set(serialized.id, [])
            bikesByCustomerId.get(serialized.id).push(matchingBike)
            enriched = true
          }
          const fillIfMissing = (key, val) => {
            if (val && !String(matchingBike[key] || '').trim()) {
              matchingBike[key] = val
              enriched = true
            }
          }
          fillIfMissing('name', bikeName)
          fillIfMissing('make', bikeMake)
          fillIfMissing('model', bikeModel)
          fillIfMissing('year', bikeYear)
          fillIfMissing('bikeType', bikeType)
          fillIfMissing('frameNumber', frameNumber)
          fillIfMissing('notes', bikeNotes)
          if (bikeColor && matchingBike.color !== bikeColor) {
            matchingBike.color = bikeColor
            enriched = true
          }
          if (enriched) {
            matchingBike.displayName =
              matchingBike.name ||
              `${matchingBike.make || ''} ${matchingBike.model || ''}`.trim() ||
              matchingBike.displayName ||
              'Bike'
            matchingBike.phone = serialized.phone || matchingBike.phone || ''
            matchingBike.customer = {
              name: serialized.name,
              phone: serialized.phone,
              email: serialized.email
            }
            matchingBike.updatedAt = now + i
            upsertBatchEvent('bike_upsert', 'bikeId', matchingBike.id, 'bikeData', matchingBike)
          }
          continue
        }

        const bikeId =
          cand.id ||
          'bike_' +
            now.toString(36) +
            '_' +
            i +
            '_' +
            (sIdx + 1) +
            '_' +
            Math.random().toString(36).substring(2, 5)
        const serializedBike = this._serializeBike({
          id: bikeId,
          name: bikeName,
          make: bikeMake,
          model: bikeModel,
          year: bikeYear,
          bikeType,
          ...(bikeColor ? { color: bikeColor } : {}),
          frameNumber,
          notes: bikeNotes,
          phone: serialized.phone,
          customerId: serialized.id,
          customer: {
            name: serialized.name,
            phone: serialized.phone,
            email: serialized.email
          },
          createdAt: this.getTodayKey(),
          updatedAt: now + i
        })
        if (serializedBike) {
          this.state.bikes.push(serializedBike)
          bikeById.set(serializedBike.id, serializedBike)
          if (!bikesByCustomerId.has(serialized.id)) bikesByCustomerId.set(serialized.id, [])
          bikesByCustomerId.get(serialized.id).push(serializedBike)
          if (deletedBikeSet && deletedBikeSet.delete(serializedBike.id)) {
            this.state.deletedBikeIds = this.state.deletedBikeIds.filter(
              (d) => d !== serializedBike.id
            )
          }
          upsertBatchEvent('bike_upsert', 'bikeId', serializedBike.id, 'bikeData', serializedBike)
          bikesImportedCount++
        }
      }
    }

    if (importedCount > 0 || updatedCount > 0 || bikesImportedCount > 0) {
      this.saveState()
    }

    return {
      importedCount,
      updatedCount,
      skippedCount,
      bikesImportedCount,
      mergedDuplicatesCount,
      customers: touchedCustomers
    }
  }
}
