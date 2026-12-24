import { CryptoKeys } from '../crypto.js'
import { htmlToMarkdown } from '../markdown.js'
import { DEFAULT_PARTS_CATALOGUE } from './geoPricing.js'
import { createInitialState } from './stateSchema.js'

export class PartsCatalogueMethods {
  _serializePart(part) {
    if (!part) return null
    const shopId = part.shopId || this.getActiveShopId()
    const id =
      part.id ||
      'part_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6)
    const itemPrice = Number(part.itemPrice ?? part.price ?? 0)
    const labourPrice = Number(part.labourPrice ?? 0)
    const total = Number(part.price !== undefined ? part.price : itemPrice + labourPrice)
    const rawDesc = String(part.jobDescription || part.content || '').trim()
    const hasHtmlDesc = /<[a-z][\s\S]*>/i.test(rawDesc)
    const cleanDesc = hasHtmlDesc ? htmlToMarkdown(rawDesc) : rawDesc
    const isCustomerSelectable =
      part.customerSelectable !== undefined ? Boolean(part.customerSelectable) : hasHtmlDesc
    return {
      id,
      shopId,
      ownerPublicKey: part.ownerPublicKey || '',
      signature: part.signature || '',
      title: (part.title || part.displayName || 'Part').trim(),
      displayName: (part.displayName || part.title || 'Part').trim(),
      category: (part.category || 'General').trim(),
      make: (part.make || '').trim(),
      model: (part.model || '').trim(),
      cost: Number.isFinite(Number(part.cost)) ? Number(part.cost) : 0,
      itemPrice: Number.isFinite(itemPrice) ? itemPrice : 0,
      labourPrice: Number.isFinite(labourPrice) ? labourPrice : 0,
      price: Number.isFinite(total) ? total : 0,
      jobDescription: cleanDesc,
      content: cleanDesc,
      ...(part.image ? { image: String(part.image).trim() } : {}),
      customerSelectable: isCustomerSelectable,
      ...(part.weight !== undefined && part.weight !== '' ? { weight: Number(part.weight) || 0 } : {}),
      ...(part.supplierId ? { supplierId: String(part.supplierId).trim() } : {}),
      ...(part.supplierPartNo ? { supplierPartNo: String(part.supplierPartNo).trim() } : {}),
      ...(part.lastOrder ? { lastOrder: String(part.lastOrder).trim() } : {}),
      ...(part.orderedBy ? { orderedBy: String(part.orderedBy).trim() } : {}),
      ...(part.barcode ? { barcode: String(part.barcode).trim() } : {}),
      ...(part.internalNotes ? { internalNotes: String(part.internalNotes).trim() } : {}),
      updatedAt: part.updatedAt || Date.now()
    }
  }

  /**
   * Strip all internal workshop-only fields from a part before exposing it publicly or to customers.
   */
  toPublicPart(part) {
    if (!part || typeof part !== 'object') return null
    const publicFields = { ...part }
    delete publicFields.cost
    delete publicFields.lastOrder
    delete publicFields.orderedBy
    delete publicFields.supplierId
    delete publicFields.supplierPartNo
    delete publicFields.barcode
    delete publicFields.internalNotes
    return publicFields
  }

  _serializePrivatePart(partData, partIdOverride = '', shopIdOverride = '') {
    if (!partData || typeof partData !== 'object') return null
    const partId = String(partIdOverride || partData.partId || partData.id || '').trim()
    if (!partId) return null
    const shopId = String(shopIdOverride || partData.shopId || this.getActiveShopId() || '').trim()
    return {
      partId,
      shopId,
      cost: Number.isFinite(Number(partData.cost)) ? Number(partData.cost) : 0,
      supplierId: String(partData.supplierId || '').trim(),
      supplierPartNo: String(partData.supplierPartNo || '').trim(),
      lastOrder: String(partData.lastOrder || '').trim(),
      orderedBy: String(partData.orderedBy || '').trim(),
      barcode: String(partData.barcode || '').trim(),
      internalNotes: String(partData.internalNotes || '').trim(),
      updatedAt: typeof partData.updatedAt === 'number' ? partData.updatedAt : Date.now()
    }
  }

  /**
   * Get the bike-shop-only private part record associated with a part ID (never exposed to customers).
   */
  getPrivatePart(partId) {
    if (!partId || this.state?.role === 'customer') return null
    const map = this.state?.privateParts
    if (map && typeof map === 'object' && map[partId]) {
      return map[partId]
    }
    // Fallback for legacy parts created before privateParts map existed
    const legacy = (this.state?.parts || []).find((p) => p && p.id === partId)
    if (!legacy) return null
    const hasPrivate =
      legacy.cost ||
      legacy.lastOrder ||
      legacy.orderedBy ||
      legacy.supplierId ||
      legacy.supplierPartNo ||
      legacy.barcode ||
      legacy.internalNotes
    return hasPrivate ? this._serializePrivatePart(legacy, legacy.id, legacy.shopId) : null
  }

  savePrivatePart(partId, privateData = {}) {
    if (!partId || this.state?.role === 'customer') return null
    if (!this.state) this.state = createInitialState()
    if (!this.state.privateParts || typeof this.state.privateParts !== 'object') {
      this.state.privateParts = {}
    }
    const existing = this.state.privateParts[partId] || {}
    const serialized = this._serializePrivatePart(
      { ...existing, ...privateData, updatedAt: Date.now() },
      partId,
      privateData.shopId || existing.shopId || this.getActiveShopId()
    )
    if (!serialized) return null
    this.state.privateParts[partId] = serialized
    this.saveState()
    return serialized
  }

  getPartWithPrivate(partId, shopIdOverride) {
    const base = this.getPart(partId, shopIdOverride)
    if (!base) return null
    if (this.state?.role === 'customer') return this.toPublicPart(base)
    const priv = this.getPrivatePart(partId)
    return priv ? { ...base, ...priv, id: base.id } : base
  }

  getPartsCatalogue(shopIdOverride) {
    const targetShopId = shopIdOverride || this.getActiveShopId()
    if (!this.state || !Array.isArray(this.state.parts)) {
      return []
    }
    const list = this.state.parts
    const rev = this._stateRev || 0
    let cache = this._partsCatalogueCache
    if (
      !cache ||
      cache.rev !== rev ||
      cache.sourceRef !== list ||
      cache.sourceLen !== list.length
    ) {
      cache = { rev, sourceRef: list, sourceLen: list.length, byShopId: new Map() }
      this._partsCatalogueCache = cache
    }
    let filtered = cache.byShopId.get(targetShopId)
    if (!filtered) {
      filtered = list.filter((p) => p && p.shopId === targetShopId)
      cache.byShopId.set(targetShopId, filtered)
    }
    return filtered
  }


  getSelectablePartsForRole(shopIdOverride = '') {
    if (!this.state || !Array.isArray(this.state.parts)) return []
    if (this.state.role === 'customer') {
      const targetShopId = String(shopIdOverride || this.getSelectedShopId() || '').trim()
      if (!targetShopId) return []
      const selectedPk = this.getSelectedShopPublicKey()
      return this.state.parts.filter((p) => {
        if (!p || !p.customerSelectable) return false
        if (p.shopId !== targetShopId) return false
        if (selectedPk) {
          return this._checkOrQueueShopItemVerification('part', p, selectedPk)
        }
        return true
      })
    }
    const activeShopId = this.getActiveShopId()
    const activeCatalogue = this.getPartsCatalogue(activeShopId)
    if (!shopIdOverride || shopIdOverride === activeShopId) {
      return activeCatalogue
    }
    const overrideCatalogue = this.getPartsCatalogue(shopIdOverride)
    if (overrideCatalogue.length === 0) {
      return activeCatalogue
    }
    if (activeCatalogue.length === 0) {
      return overrideCatalogue
    }
    const seenIds = new Set(activeCatalogue.map((p) => p.id))
    return [...activeCatalogue, ...overrideCatalogue.filter((p) => p && !seenIds.has(p.id))]
  }

  togglePartCustomerSelectable(partId) {
    if (!partId || !this.state || !Array.isArray(this.state.parts)) return Promise.resolve(null)
    const part = this.state.parts.find((p) => p && p.id === partId)
    if (!part) return Promise.resolve(null)
    return this.savePart({
      ...part,
      signature: '',
      customerSelectable: !part.customerSelectable
    })
  }

  seedDefaultPartsForShop(shopIdOverride) {
    if (!shopIdOverride && this.state?.role === 'customer') return []
    const targetShopId = shopIdOverride || this.getActiveShopId()
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) this.state.parts = []
    const existingForShop = this.getPartsCatalogue(targetShopId)
    if (existingForShop.length > 0) return existingForShop

    const seeded = DEFAULT_PARTS_CATALOGUE.map((p) =>
      this._serializePart({
        ...p,
        id: `${targetShopId}_${p.id}`,
        shopId: targetShopId,
        ownerPublicKey: this.CLIENT_ID || ''
      })
    )
    this.state.parts.push(...seeded)
    this.saveState()
    return seeded
  }

  getPart(partId, shopIdOverride) {
    const inShop = this.getPartsCatalogue(shopIdOverride).find((p) => p.id === partId)
    if (inShop) return inShop
    return (this.state?.parts || []).find((p) => p && p.id === partId) || null
  }

  savePart(partData) {
    if (!partData) return Promise.resolve(null)
    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) {
      this.state.parts = []
    }

    const shopId = partData.shopId || this.getActiveShopId()
    const id =
      partData.id ||
      'part_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6)
    const existingPartForTs = this.state.parts.find((p) => p && p.id === id)
    const prevPartUpdatedAt = Math.max(
      Number(existingPartForTs?.updatedAt || 0) || 0,
      Number(partData.updatedAt || 0) || 0
    )
    const nowTs = Date.now()
    const nextUpdatedAt = prevPartUpdatedAt >= nowTs ? prevPartUpdatedAt + 1 : nowTs
    const itemPrice = Number(partData.itemPrice ?? 0)
    const labourPrice = Number(partData.labourPrice ?? 0)
    const serialized = this._serializePart({
      ...partData,
      id,
      shopId,
      ownerPublicKey: partData.ownerPublicKey || '',
      signature: partData.signature || '',
      itemPrice,
      labourPrice,
      price:
        partData.price !== undefined && partData.itemPrice === undefined
          ? Number(partData.price)
          : itemPrice + labourPrice,
      updatedAt: nextUpdatedAt
    })

    const upsertInState = (partToStore) => {
      const existingIdx = this.state.parts.findIndex(
        (p) => p.id === partToStore.id && p.shopId === partToStore.shopId
      )
      if (existingIdx >= 0) {
        this.state.parts[existingIdx] = partToStore
      } else {
        const byIdIdx = this.state.parts.findIndex((p) => p.id === partToStore.id)
        if (byIdIdx >= 0 && this.state.parts[byIdIdx].shopId === partToStore.shopId) {
          this.state.parts[byIdIdx] = partToStore
        } else {
          this.state.parts.push(partToStore)
        }
      }
    }

    // Persist immediately for instant local-first UI responsiveness
    upsertInState(serialized)
    if (Array.isArray(this.state.deletedPartIds)) {
      this.state.deletedPartIds = this.state.deletedPartIds.filter((d) => d !== serialized.id)
    }
    if (this.state.role !== 'customer') {
      if (!this.state.privateParts || typeof this.state.privateParts !== 'object') {
        this.state.privateParts = {}
      }
      const existingPriv = this.state.privateParts[serialized.id] || {}
      const priv = this._serializePrivatePart(
        {
          ...existingPriv,
          ...partData,
          cost: serialized.cost,
          supplierId: serialized.supplierId ?? existingPriv.supplierId ?? '',
          supplierPartNo: serialized.supplierPartNo ?? existingPriv.supplierPartNo ?? '',
          lastOrder: serialized.lastOrder ?? existingPriv.lastOrder ?? '',
          orderedBy: serialized.orderedBy ?? existingPriv.orderedBy ?? '',
          barcode: serialized.barcode ?? existingPriv.barcode ?? '',
          internalNotes: serialized.internalNotes ?? existingPriv.internalNotes ?? '',
          updatedAt: serialized.updatedAt
        },
        serialized.id,
        serialized.shopId
      )
      if (priv) {
        this.state.privateParts[serialized.id] = priv
      }
    }
    this.recordUpdateEvent({
      type: 'part_upsert',
      partId: serialized.id,
      shopId: serialized.shopId,
      partData: serialized
    })
    this.saveState()

    const writeToDriver = (partToStore) => {
      const driver = this.getDriver()
      if (driver && typeof driver.savePart === 'function') {
        return driver
          .savePart(partToStore)
          .catch(() => {})
          .then(() => partToStore)
      }
      return Promise.resolve(partToStore)
    }

    if (!partData._preserveSignature) {
      const stateRef = this.state
      return CryptoKeys.getOrCreateUserKeyPair()
        .then((kp) => {
          const withKey = { ...serialized, ownerPublicKey: kp.publicKeyBase64 }
          return CryptoKeys.signPayload(kp.privateKey, this.getPartSignaturePayload(withKey)).then(
            (sig) => {
              const signed = { ...withKey, signature: sig }
              if (!this._verifiedShopItemCache) this._verifiedShopItemCache = new Map()
              const cacheKey = `part|${signed.id}|${signed.updatedAt}|${signed.signature}|${kp.publicKeyBase64}`
              this._verifiedShopItemCache.set(cacheKey, 'valid')
              // Only update if state wasn't reset and this exact version is still present
              if (this.state === stateRef && Array.isArray(this.state.parts)) {
                const idx = this.state.parts.findIndex(
                  (p) => p && p.id === signed.id && p.updatedAt === signed.updatedAt
                )
                if (idx >= 0) {
                  this.state.parts[idx] = signed
                  // Also attach signature to the matching updateLog event so merge replay never strips it
                  if (Array.isArray(this.state.updateLog)) {
                    for (let i = this.state.updateLog.length - 1; i >= 0; i--) {
                      const evt = this.state.updateLog[i]
                      if (
                        evt &&
                        evt.type === 'part_upsert' &&
                        evt.partId === signed.id &&
                        evt.partData &&
                        evt.partData.updatedAt === signed.updatedAt
                      ) {
                        evt.partData = signed
                        break
                      }
                    }
                  }
                  this.saveState()
                }
              }
              return writeToDriver(signed)
            }
          )
        })
        .catch(() => writeToDriver(serialized))
    }

    return writeToDriver(serialized)
  }

  /**
   * Parse RFC-4180 CSV text into an array of row arrays, supporting quoted fields,
   * embedded delimiters, newlines inside quotes, escaped double quotes (""), and
   * comma, semicolon, or tab delimiters when exported from Excel/LibreOffice.
   */
  parseCsvRows(csvText) {
    if (!csvText || typeof csvText !== 'string') return []
    const text = csvText.replace(/^\uFEFF/, '')
    const firstLine = text.split(/\r\n|\r|\n/, 1)[0] || ''
    const delimiter =
      !firstLine.includes(',') && firstLine.includes(';')
        ? ';'
        : !firstLine.includes(',') && !firstLine.includes(';') && firstLine.includes('\t')
          ? '\t'
          : ','
    const rows = []
    let row = []
    let field = ''
    let inQuotes = false

    for (let i = 0; i < text.length; i++) {
      const ch = text[i]
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') {
            field += '"'
            i++
          } else {
            inQuotes = false
          }
        } else {
          field += ch
        }
      } else if (ch === '"') {
        inQuotes = true
      } else if (ch === delimiter) {
        row.push(field)
        field = ''
      } else if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && text[i + 1] === '\n') i++
        row.push(field)
        rows.push(row)
        row = []
        field = ''
      } else {
        field += ch
      }
    }

    if (field.length > 0 || row.length > 0) {
      row.push(field)
      rows.push(row)
    }

    return rows.filter((r) => r.some((cell) => String(cell).trim() !== ''))
  }

  /**
   * Import parts/services from a CSV string matching columns like:
   * Id,Category,Make,Model,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode
   * A `Cost` column is still accepted and stored silently in the private part
   * record if present (it is not surfaced in the Workshop UI for now).
   */
  _getPartsCsvHeaders() {
    return [
      'Id',
      'Category',
      'Make',
      'Model',
      'Item Price',
      'Labour Price',
      'Price',
      'Job Description',
      'Weight',
      'Supplier_ID',
      'Supplier Part No',
      'Last Order',
      'Ordered by',
      'Barcode',
      'Visible to Customer'
    ]
  }

  getPartsCsvTemplate() {
    return this._getPartsCsvHeaders().join(',') + '\n'
  }

  exportPartsToCsv(shopIdOverride) {
    const parts = this.getPartsCatalogue(shopIdOverride)
    const headers = this._getPartsCsvHeaders()
    const lines = [headers.join(',')]

    for (const part of parts) {
      const priv = this.getPrivatePart(part.id)
      const row = [
        part.id || '',
        part.category || '',
        part.make || '',
        part.model || part.title || part.displayName || '',
        part.itemPrice ?? '',
        part.labourPrice ?? '',
        part.price ?? '',
        part.jobDescription || part.content || '',
        part.weight !== undefined && part.weight !== '' ? part.weight : '',
        priv?.supplierId || part.supplierId || '',
        priv?.supplierPartNo || part.supplierPartNo || '',
        priv?.lastOrder || part.lastOrder || '',
        priv?.orderedBy || part.orderedBy || '',
        priv?.barcode || part.barcode || '',
        part.customerSelectable ? 'Yes' : 'No'
      ]
      lines.push(row.map((v) => this._escapeCsvCell(v)).join(','))
    }

    return lines.join('\n') + '\n'
  }

  _parsePartsCsvRecords(csvText, shopIdOverride) {
    const rows = this.parseCsvRows(csvText)
    if (rows.length < 2) {
      return {
        records: [],
        skippedCount: 0,
        duplicateRowsCount: 0,
        disambiguatedIdCount: 0,
        nanPriceCount: 0,
        convertedHtmlCount: 0,
        customerMenuCount: 0
      }
    }

    const shopId = shopIdOverride || this.getActiveShopId()
    const normalizeHeader = (h) => String(h || '').trim().toLowerCase().replace(/[\s_]+/g, '')
    const headers = rows[0].map(normalizeHeader)
    const idxOf = (...names) => {
      for (const n of names) {
        const idx = headers.indexOf(n)
        if (idx >= 0) return idx
      }
      return -1
    }

    const col = {
      id: idxOf('id'),
      category: idxOf('category'),
      make: idxOf('make'),
      model: idxOf('model', 'title', 'name'),
      cost: idxOf('cost'),
      itemPrice: idxOf('itemprice', 'price'),
      labourPrice: idxOf('labourprice', 'laborprice', 'labour'),
      price: idxOf('price', 'totalprice', 'total'),
      jobDescription: idxOf('jobdescription', 'description', 'content'),
      weight: idxOf('weight'),
      supplierId: idxOf('supplierid', 'supplier'),
      supplierPartNo: idxOf('supplierpartno', 'partno'),
      lastOrder: idxOf('lastorder'),
      orderedBy: idxOf('orderedby'),
      barcode: idxOf('barcode'),
      customerSelectable: idxOf(
        'visibletocustomer',
        'customermenu',
        'customerselectable',
        'customervisible',
        'public'
      )
    }

    if (col.model < 0 && col.make < 0 && col.category < 0) {
      return {
        records: [],
        skippedCount: Math.max(0, rows.length - 1),
        duplicateRowsCount: 0,
        disambiguatedIdCount: 0,
        nanPriceCount: 0,
        convertedHtmlCount: 0,
        customerMenuCount: 0
      }
    }

    const safeBool = (val) => {
      const s = String(val || '').trim().toLowerCase()
      return s === 'true' || s === 'yes' || s === '1' || s === 'y'
    }

    let nanPriceCount = 0
    const safeNum = (val, { trackNan = false } = {}) => {
      if (val === undefined || val === null) return 0
      const raw = String(val).trim()
      if (!raw) return 0
      const stripped = raw.replace(/[£$€,\s]/g, '')
      const n = Number(stripped)
      if (Number.isFinite(n)) return n
      if (trackNan) nanPriceCount += 1
      return 0
    }
    const cell = (r, index) => (index >= 0 && index < r.length ? String(r[index] || '').trim() : '')

    let skippedCount = 0
    let duplicateRowsCount = 0
    let disambiguatedIdCount = 0
    let convertedHtmlCount = 0
    let customerMenuCount = 0
    const records = []
    const seenCsvById = new Map()
    const usedIdsInCsv = new Set()

    for (let i = 1; i < rows.length; i++) {
      const r = rows[i]
      const rawId = cell(r, col.id)
      const category = cell(r, col.category)
      const rawMake = cell(r, col.make)
      const rawModel = cell(r, col.model)
      const cost = safeNum(cell(r, col.cost), { trackNan: true })
      const itemPrice = safeNum(cell(r, col.itemPrice), { trackNan: true })
      const labourPrice = safeNum(cell(r, col.labourPrice), { trackNan: true })
      const explicitPrice = safeNum(cell(r, col.price), { trackNan: false })
      const jobDescription = cell(r, col.jobDescription)

      // Skip empty/metadata placeholder rows (no make/model and no category/price)
      if (!rawMake && !rawModel && (!category || (cost === 0 && itemPrice === 0 && labourPrice === 0))) {
        skippedCount++
        continue
      }

      const title = rawModel || rawMake || category
      const make = rawModel ? rawMake : ''
      let id =
        rawId ||
        'part_' + Date.now().toString(36) + '_' + i + '_' + Math.random().toString(36).substring(2, 5)
      const rowSig = `${category}|${make}|${title}|${cost}|${itemPrice}|${labourPrice}`

      if (rawId && seenCsvById.has(rawId)) {
        if (seenCsvById.get(rawId) === rowSig) {
          duplicateRowsCount++
          continue
        }
        let suffix = 2
        while (usedIdsInCsv.has(`${rawId}_${suffix}`)) {
          suffix += 1
        }
        id = `${rawId}_${suffix}`
        disambiguatedIdCount++
      } else if (rawId) {
        seenCsvById.set(rawId, rowSig)
      }
      usedIdsInCsv.add(id)

      const rawVisCell = cell(r, col.customerSelectable)
      const hasHtmlDesc = /<[a-z][\s\S]*>/i.test(jobDescription)
      const markdownDesc = hasHtmlDesc ? htmlToMarkdown(jobDescription) : jobDescription
      if (hasHtmlDesc) convertedHtmlCount++
      const csvCustomerSelectable =
        rawVisCell !== '' ? safeBool(rawVisCell) : hasHtmlDesc
      if (csvCustomerSelectable) customerMenuCount++

      const serialized = this._serializePart({
        id,
        shopId,
        ownerPublicKey: this.CLIENT_ID || '',
        title,
        displayName: title,
        category: category || 'General',
        make,
        model: rawModel,
        cost,
        itemPrice,
        labourPrice,
        ...(explicitPrice > 0 ? { price: explicitPrice } : {}),
        jobDescription: markdownDesc,
        customerSelectable: csvCustomerSelectable,
        weight: cell(r, col.weight),
        supplierId: cell(r, col.supplierId),
        supplierPartNo: cell(r, col.supplierPartNo),
        lastOrder: cell(r, col.lastOrder),
        orderedBy: cell(r, col.orderedBy),
        barcode: cell(r, col.barcode),
        updatedAt: Date.now()
      })
      records.push(serialized)
    }

    return {
      records,
      skippedCount,
      duplicateRowsCount,
      disambiguatedIdCount,
      nanPriceCount,
      convertedHtmlCount,
      customerMenuCount
    }
  }

  previewPartsCsv(csvText, shopIdOverride) {
    const parsed = this._parsePartsCsvRecords(csvText, shopIdOverride)
    return {
      readyCount: parsed.records.length,
      skippedCount: parsed.skippedCount,
      duplicateRowsCount: parsed.duplicateRowsCount,
      disambiguatedIdCount: parsed.disambiguatedIdCount,
      nanPriceCount: parsed.nanPriceCount,
      convertedHtmlCount: parsed.convertedHtmlCount,
      customerMenuCount: parsed.customerMenuCount
    }
  }

  importPartsFromCsv(csvText, shopIdOverrideOrOptions, extraOptions = {}) {
    const opts =
      shopIdOverrideOrOptions && typeof shopIdOverrideOrOptions === 'object'
        ? shopIdOverrideOrOptions
        : extraOptions || {}
    const resolvedShopId =
      (typeof shopIdOverrideOrOptions === 'string' && shopIdOverrideOrOptions) ||
      opts.shopId ||
      this.getActiveShopId()
    const replaceExisting = Boolean(opts.replaceExisting)

    const parsed = this._parsePartsCsvRecords(csvText, resolvedShopId)
    if (parsed.records.length === 0) {
      return {
        importedCount: 0,
        updatedCount: 0,
        deletedCount: 0,
        skippedCount: parsed.skippedCount,
        duplicateRowsCount: parsed.duplicateRowsCount,
        disambiguatedIdCount: parsed.disambiguatedIdCount,
        nanPriceCount: parsed.nanPriceCount,
        convertedHtmlCount: parsed.convertedHtmlCount,
        customerMenuCount: parsed.customerMenuCount,
        parts: []
      }
    }

    if (!this.state) this.state = createInitialState()
    if (!Array.isArray(this.state.parts)) this.state.parts = []
    if (!this.state.privateParts || typeof this.state.privateParts !== 'object') {
      this.state.privateParts = {}
    }

    let deletedCount = 0
    if (replaceExisting) {
      if (!Array.isArray(this.state.deletedPartIds)) this.state.deletedPartIds = []
      const keptParts = []
      this.state.parts.forEach((p) => {
        if (!p) return
        if (p.shopId === resolvedShopId || !p.shopId) {
          deletedCount++
          if (p.id && !this.state.deletedPartIds.includes(p.id)) {
            this.state.deletedPartIds.push(p.id)
          }
          if (p.id && this.state.privateParts[p.id]) {
            delete this.state.privateParts[p.id]
          }
        } else {
          keptParts.push(p)
        }
      })
      this.state.parts = keptParts
      if (deletedCount > 0) {
        this.recordUpdateEvent({
          type: 'parts_replace_csv',
          shopId: resolvedShopId,
          deletedCount
        })
      }
    }

    let importedCount = 0
    let updatedCount = 0
    const importedParts = []

    for (const serialized of parsed.records) {
      const existingIdx = this.state.parts.findIndex(
        (p) => p.id === serialized.id && p.shopId === resolvedShopId
      )
      if (existingIdx >= 0) {
        this.state.parts[existingIdx] = serialized
        updatedCount++
      } else {
        this.state.parts.push(serialized)
        importedCount++
      }
      const priv = this._serializePrivatePart(serialized, serialized.id, resolvedShopId)
      if (priv) {
        this.state.privateParts[serialized.id] = priv
      }
      if (Array.isArray(this.state.deletedPartIds)) {
        this.state.deletedPartIds = this.state.deletedPartIds.filter((d) => d !== serialized.id)
      }
      importedParts.push(serialized)
    }

    if (importedCount > 0 || updatedCount > 0 || deletedCount > 0) {
      this.saveState()
      // Asynchronously ECDSA-sign imported parts with the shop owner's keypair so they verify
      // immediately both locally and when published to the public Customer Menu
      CryptoKeys.getOrCreateUserKeyPair()
        .then(async (kp) => {
          if (!kp || !kp.privateKey || !kp.publicKeyBase64) return
          let signedAny = false
          for (const part of importedParts) {
            const target = (this.state.parts || []).find(
              (x) => x && x.id === part.id && x.shopId === part.shopId
            )
            if (!target) continue
            const sig = await CryptoKeys.signPayload(
              kp.privateKey,
              this.getPartSignaturePayload(target)
            )
            target.ownerPublicKey = kp.publicKeyBase64
            target.signature = sig
            signedAny = true
          }
          if (signedAny) {
            this.saveState()
          }
        })
        .catch(() => {})
    }

    return {
      importedCount,
      updatedCount,
      deletedCount,
      skippedCount: parsed.skippedCount,
      duplicateRowsCount: parsed.duplicateRowsCount,
      disambiguatedIdCount: parsed.disambiguatedIdCount,
      nanPriceCount: parsed.nanPriceCount,
      convertedHtmlCount: parsed.convertedHtmlCount,
      customerMenuCount: parsed.customerMenuCount,
      parts: importedParts
    }
  }

  deletePart(partId) {
    if (!partId || !this.state) return
    this.state.parts = (this.state.parts || []).filter((p) => p.id !== partId)
    if (this.state.privateParts && typeof this.state.privateParts === 'object') {
      delete this.state.privateParts[partId]
    }
    if (!Array.isArray(this.state.deletedPartIds)) this.state.deletedPartIds = []
    if (!this.state.deletedPartIds.includes(partId)) {
      this.state.deletedPartIds.push(partId)
    }
    this.recordUpdateEvent({
      type: 'part_delete',
      partId
    })
    this.saveState()
  }

}
