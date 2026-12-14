export const AWAITING_PART_STATUSES = ['needs_order', 'ordered', 'arrived']

export const AWAITING_PART_STATUS_LABELS = {
  needs_order: 'Needs ordering',
  ordered: 'Ordered',
  arrived: 'Arrived'
}

export function normalizeAwaitingPartStatus(value) {
  const clean = String(value || '').trim()
  return AWAITING_PART_STATUSES.includes(clean) ? clean : 'needs_order'
}
