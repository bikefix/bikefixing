import { normalizeRole } from './geoPricing.js'
import { createInitialState } from './stateSchema.js'

export class CustomersMethods {
  _normalizeCustomerPhone(phone) {
    let digits = String(phone || '')
      .replace(/[\s\-().+]/g, '')
      .toLowerCase()
    if (digits.startsWith('0044') && digits.length >= 13) {
      digits = '0' + digits.slice(4)
    } else if (digits.startsWith('44') && digits.length >= 11 && /^44[127]/.test(digits)) {
      digits = '0' + digits.slice(2)
    }
    return digits
  }

  _normalizeCustomerEmail(email) {
    return String(email || '')
      .trim()
      .toLowerCase()
  }

  _normalizeCustomerName(name) {
    return String(name || '')
      .trim()
      .toLowerCase()
      .replace(/\s+/g, ' ')
  }

  _deterministicLegacyCustomerId(name, phone, email) {
    const key =
      this._normalizeCustomerPhone(phone) ||
      this._normalizeCustomerEmail(email) ||
      this._normalizeCustomerName(name)
    let h = 2166136261
    for (let i = 0; i < key.length; i++) {
      h ^= key.charCodeAt(i)
      h = Math.imul(h, 16777619)
    }
    return `cust_legacy_${(h >>> 0).toString(36)}`
  }

  _serializeCustomer(cust) {
    if (!cust || typeof cust !== 'object') return null
    const firstName = String(cust.firstName || '').trim()
    const lastName = String(cust.lastName || '').trim()
    const name =
      String(cust.name || '').trim() || [firstName, lastName].filter(Boolean).join(' ')
    const rawPhone = String(cust.phone || '').trim()
    const landline = String(cust.landline || '').trim()
    const phone = rawPhone || landline
    const email = String(cust.email || '').trim()
    const notes = String(cust.notes || '').trim()
    const externalId = String(cust.externalId || '').trim()
    const addressLine1 = String(cust.addressLine1 || '').trim()
    const addressLine2 = String(cust.addressLine2 || '').trim()
    const town = String(cust.town || '').trim()
    const postcode = String(cust.postcode || '').trim()
    if (!name && !phone && !email) return null
    const id =
      cust.id ||
      'cust_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7)
    return {
      id,
      ...(externalId ? { externalId } : {}),
      ...(firstName ? { firstName } : {}),
      ...(lastName ? { lastName } : {}),
      name,
      phone,
      ...(landline ? { landline } : {}),
      email,
      ...(addressLine1 ? { addressLine1 } : {}),
      ...(addressLine2 ? { addressLine2 } : {}),
      ...(town ? { town } : {}),
      ...(postcode ? { postcode } : {}),
      notes,
      createdAt: cust.createdAt !== undefined ? cust.createdAt : Date.now(),
      updatedAt: typeof cust.updatedAt === 'number' ? cust.updatedAt : Date.now()
    }
  }

  getCustomers() {
    const list = this.state && Array.isArray(this.state.customers) ? this.state.customers : []
    const rev = this._stateRev || 0
    const cache = this._customersSortedCache
    if (
      cache &&
      cache.rev === rev &&
      cache.sourceRef === list &&
      cache.sourceLen === list.length
    ) {
      return cache.sorted
    }
    const sorted = [...list].sort((a, b) => {
      const aLabel = String(a?.name || a?.phone || a?.email || '').toLowerCase()
      const bLabel = String(b?.name || b?.phone || b?.email || '').toLowerCase()
      return aLabel.localeCompare(bLabel)
    })
    this._customersSortedCache = {
      rev,
      sourceRef: list,
      sourceLen: list.length,
      sorted
    }
    return sorted
  }

  getCustomer(customerId) {
    if (!customerId || !this.state || !Array.isArray(this.state.customers)) return null
    return this.state.customers.find((c) => c && c.id === customerId) || null
  }

  findMatchingCustomer({ id = '', externalId = '', name = '', phone = '', email = '' } = {}) {
    if (!this.state || !Array.isArray(this.state.customers)) return null
    if (id) {
      const byId = this.state.customers.find((c) => c && c.id === id)
      if (byId) return byId
    }
    const cleanExternalId = String(externalId || '').trim()
    if (cleanExternalId) {
      const byExt = this.state.customers.find((c) => c && c.externalId === cleanExternalId)
      if (byExt) return byExt
    }
    const normPhone = this._normalizeCustomerPhone(phone)
    if (normPhone.length >= 5) {
      const byPhone = this.state.customers.find(
        (c) =>
          c &&
          (this._normalizeCustomerPhone(c.phone) === normPhone ||
            this._normalizeCustomerPhone(c.landline) === normPhone)
      )
      if (byPhone) return byPhone
    }
    const normEmail = this._normalizeCustomerEmail(email)
    if (normEmail) {
      const byEmail = this.state.customers.find(
        (c) => c && this._normalizeCustomerEmail(c.email) === normEmail
      )
      if (byEmail) return byEmail
    }
    const normName = this._normalizeCustomerName(name)
    if (normName) {
      const byName = this.state.customers.find((c) => {
        if (!c || this._normalizeCustomerName(c.name) !== normName) return false
        const cPhone = this._normalizeCustomerPhone(c.phone || c.landline)
        const cEmail = this._normalizeCustomerEmail(c.email)
        if (normPhone && cPhone && normPhone !== cPhone) return false
        if (normEmail && cEmail && normEmail !== cEmail) return false
        return true
      })
      if (byName) return byName
    }
    return null
  }

  saveCustomer(custData, options = {}) {
    if (!custData || typeof custData !== 'object') return Promise.resolve(null)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.customers)) this.state.customers = []

    const cleanFirstName =
      custData.firstName !== undefined ? String(custData.firstName || '').trim() : undefined
    const cleanLastName =
      custData.lastName !== undefined ? String(custData.lastName || '').trim() : undefined
    const cleanName =
      String(custData.name || '').trim() ||
      [cleanFirstName, cleanLastName].filter(Boolean).join(' ')
    const cleanPhone = String(custData.phone || '').trim()
    const cleanLandline =
      custData.landline !== undefined ? String(custData.landline || '').trim() : undefined
    const cleanEmail = String(custData.email || '').trim()
    const cleanNotes = custData.notes !== undefined ? String(custData.notes || '').trim() : undefined
    const cleanExternalId =
      custData.externalId !== undefined ? String(custData.externalId || '').trim() : undefined
    const cleanAddress1 =
      custData.addressLine1 !== undefined ? String(custData.addressLine1 || '').trim() : undefined
    const cleanAddress2 =
      custData.addressLine2 !== undefined ? String(custData.addressLine2 || '').trim() : undefined
    const cleanTown = custData.town !== undefined ? String(custData.town || '').trim() : undefined
    const cleanPostcode =
      custData.postcode !== undefined ? String(custData.postcode || '').trim() : undefined
    if (!cleanName && !cleanPhone && !cleanLandline && !cleanEmail) return Promise.resolve(null)

    const existing = custData.id
      ? this.getCustomer(custData.id)
      : options.forceNew
        ? null
        : this.findMatchingCustomer({
            externalId: cleanExternalId || '',
            name: cleanName,
            phone: cleanPhone || cleanLandline || '',
            email: cleanEmail
          })

    const now = Date.now()
    const id =
      existing?.id ||
      custData.id ||
      'cust_' + now.toString(36) + '_' + Math.random().toString(36).substring(2, 7)

    const pickField = (incoming, fallback = '') => (incoming !== undefined ? incoming : fallback)
    const mergedRaw = existing
      ? {
          ...existing,
          id,
          externalId: pickField(cleanExternalId, existing.externalId || ''),
          firstName: pickField(cleanFirstName, existing.firstName || ''),
          lastName: pickField(cleanLastName, existing.lastName || ''),
          name: cleanName || existing.name || '',
          phone: custData.phone !== undefined ? cleanPhone : existing.phone || '',
          landline: pickField(cleanLandline, existing.landline || ''),
          email: custData.email !== undefined ? cleanEmail : existing.email || '',
          addressLine1: pickField(cleanAddress1, existing.addressLine1 || ''),
          addressLine2: pickField(cleanAddress2, existing.addressLine2 || ''),
          town: pickField(cleanTown, existing.town || ''),
          postcode: pickField(cleanPostcode, existing.postcode || ''),
          notes: pickField(cleanNotes, existing.notes || ''),
          updatedAt: now
        }
      : {
          id,
          externalId: cleanExternalId || '',
          firstName: cleanFirstName || '',
          lastName: cleanLastName || '',
          name: cleanName,
          phone: cleanPhone,
          landline: cleanLandline || '',
          email: cleanEmail,
          addressLine1: cleanAddress1 || '',
          addressLine2: cleanAddress2 || '',
          town: cleanTown || '',
          postcode: cleanPostcode || '',
          notes: cleanNotes || '',
          createdAt: custData.createdAt !== undefined ? custData.createdAt : now,
          updatedAt: now
        }

    const serialized = this._serializeCustomer(mergedRaw)
    if (!serialized) return Promise.resolve(null)

    const existingIdx = this.state.customers.findIndex((c) => c && c.id === id)
    if (existingIdx >= 0) {
      this.state.customers[existingIdx] = serialized
    } else {
      this.state.customers.push(serialized)
    }

    if (Array.isArray(this.state.deletedCustomerIds)) {
      this.state.deletedCustomerIds = this.state.deletedCustomerIds.filter((d) => d !== id)
    }

    if (options.propagateToBikes) {
      const bikes = this.state.bikes || []
      bikes.forEach((bike) => {
        if (bike && bike.customerId === id) {
          bike.customer = {
            name: serialized.name,
            phone: serialized.phone,
            email: serialized.email
          }
          bike.phone = serialized.phone
          bike.updatedAt = now
        }
      })
    }

    this.recordUpdateEvent({
      type: 'customer_upsert',
      customerId: id,
      customerData: serialized
    })

    if (!options.skipSave) {
      this.saveState()
    }
    const driver = this.getDriver()
    if (driver && typeof driver.saveCustomer === 'function') {
      return driver
        .saveCustomer(serialized)
        .catch(() => {})
        .then(() => serialized)
    }
    return Promise.resolve(serialized)
  }

  deleteCustomer(customerId) {
    if (!customerId || !this.state) return
    this.state.customers = (this.state.customers || []).filter((c) => c && c.id !== customerId)
    if (!Array.isArray(this.state.deletedCustomerIds)) this.state.deletedCustomerIds = []
    if (!this.state.deletedCustomerIds.includes(customerId)) {
      this.state.deletedCustomerIds.push(customerId)
    }
    this.recordUpdateEvent({
      type: 'customer_delete',
      customerId
    })
    this.saveState()
  }

  _entityMatchesCustomer(entity, customer) {
    if (!entity || !customer) return false
    if (entity.customerId) {
      return entity.customerId === customer.id
    }
    const ePhone = this._normalizeCustomerPhone(entity.phone || entity.customer?.phone)
    const cPhone = this._normalizeCustomerPhone(customer.phone)
    if (ePhone.length >= 5 && cPhone.length >= 5 && ePhone === cPhone) return true
    const eEmail = this._normalizeCustomerEmail(entity.email || entity.customer?.email)
    const cEmail = this._normalizeCustomerEmail(customer.email)
    if (eEmail && cEmail && eEmail === cEmail) return true
    const eName = this._normalizeCustomerName(entity.customer?.name)
    const cName = this._normalizeCustomerName(customer.name)
    if (eName && cName && eName === cName) {
      if (ePhone && cPhone && ePhone !== cPhone) return false
      if (eEmail && cEmail && eEmail !== cEmail) return false
      return true
    }
    return false
  }

  getBikesForCustomer(customerId) {
    const customer = this.getCustomer(customerId)
    if (!customer || !this.state || !Array.isArray(this.state.bikes)) return []
    return this.state.bikes
      .filter((b) => this._entityMatchesCustomer(b, customer))
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  getJobsForCustomer(customerId) {
    const customer = this.getCustomer(customerId)
    if (!customer || !this.state || !Array.isArray(this.state.jobs)) return []
    const role = normalizeRole(this.state.role)
    const wantedContext = role === 'shop' ? 'workshop' : role === 'customer' ? 'personal' : ''
    return this.state.jobs
      .filter((j) => this._entityMatchesCustomer(j, customer))
      .filter((j) => !wantedContext || this.getJobContext(j) === wantedContext)
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  _ensureCustomerForEntity(entity, { deterministicId = false, recordEvent = !deterministicId } = {}) {
    if (!entity || !this.state) return null
    if (!Array.isArray(this.state.customers)) this.state.customers = []
    const deletedSet =
      Array.isArray(this.state.deletedCustomerIds) && this.state.deletedCustomerIds.length > 0
        ? new Set(this.state.deletedCustomerIds)
        : null
    if (entity.customerId && deletedSet && deletedSet.has(entity.customerId)) {
      return null
    }
    const name = String(entity.customer?.name || entity.forCustomer?.name || '').trim()
    const phone = String(
      entity.phone || entity.customer?.phone || entity.forCustomer?.phone || ''
    ).trim()
    const email = String(
      entity.email || entity.customer?.email || entity.forCustomer?.email || ''
    ).trim()
    if (!name && !phone && !email) return null

    const existing = this.findMatchingCustomer({
      id: entity.customerId || '',
      name,
      phone,
      email
    })
    if (existing) {
      let modified = false
      if (!existing.name && name) {
        existing.name = name
        modified = true
      }
      if (!existing.phone && phone) {
        existing.phone = phone
        modified = true
      }
      if (!existing.email && email) {
        existing.email = email
        modified = true
      }
      if (modified) {
        existing.updatedAt = Date.now()
        if (recordEvent) {
          this.recordUpdateEvent({
            type: 'customer_upsert',
            customerId: existing.id,
            customerData: { ...existing }
          })
        }
      }
      entity.customerId = existing.id
      return existing
    }

    const candidateId =
      entity.customerId || this._deterministicLegacyCustomerId(name, phone, email)
    if (deletedSet && deletedSet.has(candidateId)) {
      return null
    }

    const ts = deterministicId
      ? typeof entity.updatedAt === 'number'
        ? entity.updatedAt
        : 0
      : Date.now()
    const created = this._serializeCustomer({
      id: candidateId,
      name,
      phone,
      email,
      notes: '',
      createdAt: deterministicId ? entity.createdAt || ts : Date.now(),
      updatedAt: ts
    })
    if (!created) return null
    this.state.customers.push(created)
    if (recordEvent) {
      this.recordUpdateEvent({
        type: 'customer_upsert',
        customerId: created.id,
        customerData: created
      })
    }
    entity.customerId = created.id
    return created
  }

  backfillCustomersFromBikesAndJobs() {
    if (!this.state) return []
    if (!Array.isArray(this.state.customers)) this.state.customers = []
    const deletedSet =
      Array.isArray(this.state.deletedCustomerIds) && this.state.deletedCustomerIds.length > 0
        ? new Set(this.state.deletedCustomerIds)
        : null

    // O(B + J + C) indexed lookup instead of O((B + J) * C) repeated scans
    const byId = new Map()
    const byPhone = new Map()
    const byEmail = new Map()
    const byName = new Map()
    const indexCustomer = (c) => {
      if (!c || !c.id) return
      byId.set(c.id, c)
      const np = this._normalizeCustomerPhone(c.phone)
      if (np.length >= 5 && !byPhone.has(np)) byPhone.set(np, c)
      const ne = this._normalizeCustomerEmail(c.email)
      if (ne && !byEmail.has(ne)) byEmail.set(ne, c)
      const nn = this._normalizeCustomerName(c.name)
      if (nn) {
        if (!byName.has(nn)) byName.set(nn, [])
        byName.get(nn).push(c)
      }
    }
    this.state.customers.forEach(indexCustomer)

    const linkEntity = (entity) => {
      if (!entity) return
      if (entity.customerId && deletedSet && deletedSet.has(entity.customerId)) return
      const name = String(entity.customer?.name || entity.forCustomer?.name || '').trim()
      const phone = String(
        entity.phone || entity.customer?.phone || entity.forCustomer?.phone || ''
      ).trim()
      const email = String(
        entity.email || entity.customer?.email || entity.forCustomer?.email || ''
      ).trim()
      if (!name && !phone && !email) return

      const normPhone = this._normalizeCustomerPhone(phone)
      const normEmail = this._normalizeCustomerEmail(email)
      const normName = this._normalizeCustomerName(name)

      let existing =
        (entity.customerId && byId.get(entity.customerId)) ||
        (normPhone.length >= 5 && byPhone.get(normPhone)) ||
        (normEmail && byEmail.get(normEmail)) ||
        null
      if (!existing && normName && byName.has(normName)) {
        existing =
          byName.get(normName).find((c) => {
            const cPhone = this._normalizeCustomerPhone(c.phone)
            const cEmail = this._normalizeCustomerEmail(c.email)
            if (normPhone && cPhone && normPhone !== cPhone) return false
            if (normEmail && cEmail && normEmail !== cEmail) return false
            return true
          }) || null
      }

      if (existing) {
        if (!existing.name && name) existing.name = name
        if (!existing.phone && phone) {
          existing.phone = phone
          if (normPhone.length >= 5 && !byPhone.has(normPhone)) byPhone.set(normPhone, existing)
        }
        if (!existing.email && email) {
          existing.email = email
          if (normEmail && !byEmail.has(normEmail)) byEmail.set(normEmail, existing)
        }
        entity.customerId = existing.id
        return
      }

      const candidateId =
        entity.customerId || this._deterministicLegacyCustomerId(name, phone, email)
      if (deletedSet && deletedSet.has(candidateId)) return

      const ts = typeof entity.updatedAt === 'number' ? entity.updatedAt : 0
      const created = this._serializeCustomer({
        id: candidateId,
        name,
        phone,
        email,
        notes: '',
        createdAt: entity.createdAt || ts,
        updatedAt: ts
      })
      if (!created) return
      this.state.customers.push(created)
      indexCustomer(created)
      entity.customerId = created.id
    }

    const bikes = this.state.bikes || []
    bikes.forEach(linkEntity)
    const jobs = this.state.jobs || []
    jobs.forEach(linkEntity)
    return this.state.customers
  }

  canManageCustomers(roleOverride) {
    const r = normalizeRole(roleOverride !== undefined ? roleOverride : this.state?.role)
    return r === 'shop'
  }

  _getCustomersCsvHeaders(bikeSlotCount = 6) {
    const slotCount = Math.max(6, Number(bikeSlotCount) || 6)
    const bikeCols = []
    for (let n = 1; n <= slotCount; n++) {
      bikeCols.push(
        `Bike Name ${n}`,
        `Bike Make ${n}`,
        `Bike Model ${n}`,
        `Bike Year ${n}`,
        `Bike Type ${n}`
      )
    }
    return [
      'Workshop ID',
      'External ID',
      'First Name',
      'Last Name',
      'Email',
      'Phone Number',
      'Landline',
      'Address Line 1',
      'Address Line 2',
      'Town',
      'Postcode',
      'Notes',
      ...bikeCols
    ]
  }

  _escapeCsvCell(value) {
    const str = String(value ?? '')
    return /[",\r\n]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str
  }

  getCustomersCsvTemplate() {
    return this._getCustomersCsvHeaders().join(',') + '\n'
  }

  exportCustomersToCsv() {
    if (!this.canManageCustomers()) {
      throw new Error('Only the Bike Shop Owner or Receptionist can export customers.')
    }
    const customers = this.getCustomers()
    const bikesByCust = customers.map((cust) => this.getBikesForCustomer(cust.id))
    const maxBikeSlots = Math.max(6, ...bikesByCust.map((list) => list.length))
    const headers = this._getCustomersCsvHeaders(maxBikeSlots)
    const lines = [headers.join(',')]

    for (let idx = 0; idx < customers.length; idx++) {
      const cust = customers[idx]
      const storedFirst = String(cust.firstName || '').trim()
      const storedLast = String(cust.lastName || '').trim()
      let firstName = storedFirst
      let lastName = storedLast
      if (!firstName && !lastName && cust.name) {
        const parts = String(cust.name).trim().split(/\s+/)
        firstName = parts[0] || ''
        lastName = parts.slice(1).join(' ')
      }

      const row = [
        cust.id || '',
        cust.externalId || '',
        firstName,
        lastName,
        cust.email || '',
        cust.phone && cust.phone === cust.landline ? '' : cust.phone || '',
        cust.landline || '',
        cust.addressLine1 || '',
        cust.addressLine2 || '',
        cust.town || '',
        cust.postcode || '',
        cust.notes || ''
      ]

      const custBikes = bikesByCust[idx]
      for (let n = 0; n < maxBikeSlots; n++) {
        const bike = custBikes[n]
        if (bike) {
          row.push(
            bike.name || (bike.make || bike.model ? '' : bike.displayName || ''),
            bike.make || '',
            bike.model || '',
            bike.year || '',
            bike.bikeType || ''
          )
        } else {
          row.push('', '', '', '', '')
        }
      }

      lines.push(row.map((v) => this._escapeCsvCell(v)).join(','))
    }

    return lines.join('\n') + '\n'
  }
}
