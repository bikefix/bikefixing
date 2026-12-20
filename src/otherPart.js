import localFirst from './localFirst.js'

export function emptyOtherDraft() {
  return {
    title: '',
    itemPrice: '0',
    labourPrice: '0',
    cost: '0',
    moreDetails: false,
    category: '',
    make: '',
    weight: '',
    supplierId: '',
    supplierPartNo: '',
    barcode: '',
    addToCatalogue: false,
    ordering: false,
    awaitParts: false,
    copyMode: false
  }
}

const NAME_FIELD_IDS = {
  title: 'name',
  itemPrice: 'item-price',
  labourPrice: 'labour-price',
  cost: 'cost'
}

/**
 * Binds inputs/checkboxes of an Other form to `draft`. Checkbox changes re-render the form
 * (the extra fields depend on them); text edits just update the draft.
 */
export function bindOtherPartForm(form, prefix, draft, rerender) {
  if (!form) return
  Object.entries(NAME_FIELD_IDS).forEach(([key, suffix]) => {
    form.querySelector(`#${prefix}-other-${suffix}`)?.addEventListener('input', (event) => {
      draft[key] = event.target.value
    })
  })
  form.querySelectorAll('[data-other-field]').forEach((input) => {
    input.addEventListener('input', (event) => {
      draft[input.getAttribute('data-other-field')] = event.target.value
    })
  })
  form.querySelectorAll('[data-other-flag]').forEach((chk) => {
    chk.addEventListener('change', (event) => {
      const key = chk.getAttribute('data-other-flag')
      draft[key] = Boolean(event.target.checked)
      if (key === 'ordering') {
        draft.awaitParts = draft.ordering
      }
      if (key === 'moreDetails' && !draft.moreDetails) {
        draft.addToCatalogue = false
        draft.ordering = false
        draft.awaitParts = false
        draft.copyMode = false
      }
      rerender()
    })
  })
}

/** Copies a catalogue part's details (not id/image) into an Other-form draft. */
export function copyPartIntoDraft(draft, part) {
  if (!draft || !part) return draft
  const priv = localFirst.getPrivatePart?.(part.id) || {}
  draft.title = part.title || part.displayName || ''
  draft.itemPrice = String(part.itemPrice ?? part.price ?? 0)
  draft.labourPrice = String(part.labourPrice ?? 0)
  draft.cost = String(priv.cost ?? part.cost ?? 0)
  draft.category = part.category || ''
  draft.make = part.make || ''
  draft.weight =
    part.weight !== undefined && part.weight !== null && part.weight !== ''
      ? String(part.weight)
      : ''
  draft.supplierId = priv.supplierId || part.supplierId || ''
  draft.supplierPartNo = priv.supplierPartNo || part.supplierPartNo || ''
  draft.barcode = priv.barcode || part.barcode || ''
  draft.moreDetails = true
  draft.copyMode = false
  return draft
}

const money = (v) => {
  const n = Number(v || 0)
  return Number.isFinite(n) && n >= 0 ? n : 0
}

/**
 * Turns a submitted draft into the part to put on the job. For workshop staff with
 * "More details" + "Add part to catalogue" it first saves a real catalogue part
 * (recording order date / orderer automatically when "Ordering part" is ticked).
 */
export async function resolveOtherPartDraft(draft, { customId = '' } = {}) {
  const staff = localFirst.isWorkshopStaffRole()
  const title = String(draft.title || '').trim()
  const more = staff && Boolean(draft.moreDetails)
  const part = {
    title,
    itemPrice: money(draft.itemPrice),
    labourPrice: money(draft.labourPrice),
    num: 1
  }
  // No cost field in the UI: a copied part's stored cost is carried through silently.
  if (staff) part.cost = money(draft.cost)
  if (more && draft.make) part.make = String(draft.make).trim()

  let catalogued = false
  if (more && draft.addToCatalogue) {
    const id = 'part_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6)
    const rawWeight = String(draft.weight ?? '').trim()
    await localFirst.savePart({
      id,
      title,
      category: String(draft.category || '').trim() || 'Parts',
      make: String(draft.make || '').trim(),
      itemPrice: part.itemPrice,
      labourPrice: part.labourPrice,
      cost: part.cost || 0,
      weight: rawWeight !== '' && Number.isFinite(Number(rawWeight)) ? Number(rawWeight) : '',
      supplierId: String(draft.supplierId || '').trim(),
      supplierPartNo: String(draft.supplierPartNo || '').trim(),
      barcode: String(draft.barcode || '').trim(),
      ...(draft.ordering
        ? {
            lastOrder: localFirst.getTodayKey(),
            orderedBy: localFirst.state?.profile?.displayName || ''
          }
        : {}),
      customerSelectable: false
    })
    part.partId = id
    catalogued = true
  } else if (customId) {
    part.partId = customId
    part.custom = true
  }

  return {
    part,
    catalogued,
    awaitParts: Boolean(more && draft.ordering && draft.awaitParts)
  }
}
