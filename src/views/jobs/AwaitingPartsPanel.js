import localFirst, { getStatus } from '../../localFirst.js'
import { escapeAttr, escapeHtml } from '../viewUtils.js'
import { deriveAwaitingPartsForJob } from '../../core/partEvents.js'
import {
  AWAITING_PART_STATUSES,
  AWAITING_PART_STATUS_LABELS
} from '../../core/awaitingParts.js'
import { getIntlLocale, t } from '../../i18n/index.js'
import { formatShortDayMonth } from '../utils/dateFormat.js'

function awaitingStatusLabel(status) {
  return t(`awaiting_parts.status_${status}`, {}, AWAITING_PART_STATUS_LABELS[status] || status)
}

function formatPartEventDate(at) {
  const timestamp = Number(at)
  if (!Number.isFinite(timestamp) || timestamp <= 0) return ''
  return formatShortDayMonth(new Date(timestamp), getIntlLocale(), true)
}

export function getAwaitingPartKey(entry = {}) {
  if (!entry) return ''
  if (entry.key) return String(entry.key)
  if (entry.partId) return `id:${String(entry.partId)}`
  return `title:${String(entry.title || '').trim().toLowerCase()}`
}

export function getAwaitingPartsForJob(job) {
  if (!job) return []
  return deriveAwaitingPartsForJob(job)
}

function renderStateControl(entry, canEdit) {
  const key = getAwaitingPartKey(entry)
  const stateClass = `awaiting-part-state-${entry.status}`
  if (!canEdit) {
    return `<span class="awaiting-part-state-pill ${stateClass}" data-testid="awaiting-part-status-label">${escapeHtml(
      awaitingStatusLabel(entry.status || 'needs_order')
    )}</span>`
  }
  return `
    <select
      class="awaiting-part-state ${stateClass}"
      data-awaiting-part-status="${escapeAttr(key)}"
      data-testid="awaiting-part-status"
      aria-label="${escapeAttr(t('awaiting_parts.status_aria', { title: entry.title }))}"
      title="${escapeAttr(t('awaiting_parts.update_title'))}"
    >
      ${AWAITING_PART_STATUSES.map(
        (status) =>
          `<option value="${status}" ${status === entry.status ? 'selected' : ''}>${escapeHtml(
            awaitingStatusLabel(status)
          )}</option>`
      ).join('')}
    </select>
  `
}

function renderAwaitingPartChip(entry, canEdit) {
  const key = getAwaitingPartKey(entry)
  const meta =
    entry.status === 'ordered' && entry.orderedBy
      ? `${escapeHtml(t('awaiting_parts.ordered_by', { name: entry.orderedBy }))}${entry.orderedAt ? ` \u00b7 ${escapeHtml(formatPartEventDate(entry.orderedAt))}` : ''}`
      : entry.status === 'needs_order' && entry.requestedBy
        ? `${escapeHtml(t('awaiting_parts.requested_by', { name: entry.requestedBy }))}${entry.requestedAt ? ` \u00b7 ${escapeHtml(formatPartEventDate(entry.requestedAt))}` : ''}`
        : ''
  return `
    <span class="awaiting-part-chip" data-testid="awaiting-part-chip" data-awaiting-part-key="${escapeAttr(key)}">
      <span class="awaiting-part-name">${escapeHtml(entry.title)}</span>
      ${entry.num > 1 ? `<span class="awaiting-part-qty">&times;${entry.num}</span>` : ''}
      ${meta ? `<span class="awaiting-part-meta">${meta}</span>` : ''}
      ${renderStateControl(entry, canEdit)}
      ${
        canEdit
          ? `<button
              type="button"
              class="awaiting-part-remove"
              data-awaiting-part-remove="${escapeAttr(key)}"
              data-testid="btn-remove-awaiting-part"
              aria-label="${escapeAttr(t('awaiting_parts.remove_aria', { title: entry.title }))}"
              title="${escapeAttr(t('awaiting_parts.remove_title'))}"
            >&times;</button>`
          : ''
      }
    </span>
  `
}

function buildSummary(entries) {
  const totals = { needs_order: 0, ordered: 0, arrived: 0 }
  entries.forEach((entry) => {
    totals[entry.status] = (totals[entry.status] || 0) + entry.num
  })
  return [
    totals.needs_order ? t('awaiting_parts.summary_to_order', { count: totals.needs_order }) : '',
    totals.ordered ? t('awaiting_parts.summary_ordered', { count: totals.ordered }) : '',
    totals.arrived ? t('awaiting_parts.summary_arrived', { count: totals.arrived }) : ''
  ]
    .filter(Boolean)
    .join(' \u00b7 ')
}

export function renderAwaitingPartsHtml(
  job,
  { canEdit = false, variant = 'card' } = {}
) {
  if (!job) return ''
  const entries = getAwaitingPartsForJob(job)
  const isAwaiting = getStatus(job) === 'AwaitingParts'
  if (variant === 'card' && !isAwaiting) return ''
  if (variant !== 'card' && entries.length === 0) return ''

  const summary = buildSummary(entries)
  const testId = variant === 'card' ? 'job-card-awaiting-parts' : 'job-awaiting-parts'
  return `
    <section
      class="awaiting-parts-panel awaiting-parts-${escapeAttr(variant)}"
      data-testid="${testId}"
      data-job-id="${escapeAttr(job.id)}"
      aria-label="${escapeAttr(t('awaiting_parts.section_aria'))}"
    >
      <div class="awaiting-parts-heading">
        <strong>&#9203; ${escapeHtml(t('awaiting_parts.heading'))}</strong>
        ${summary ? `<span class="awaiting-parts-count">${escapeHtml(summary)}</span>` : ''}
      </div>
      ${
        entries.length > 0
          ? `<div class="awaiting-parts-list" data-testid="awaiting-parts-list">
              ${entries.map((entry) => renderAwaitingPartChip(entry, canEdit)).join('')}
            </div>`
          : `<p class="panel-hint awaiting-parts-empty" data-testid="awaiting-parts-empty">
              ${escapeHtml(t('awaiting_parts.empty'))}
            </p>`
      }
    </section>
  `
}

export function bindAwaitingPartsEvents(container, { onChanged, runMutation } = {}) {
  if (!container) return
  const resolvePanel = (el) => el?.closest?.('[data-job-id]')
  const run = (fn) => (typeof runMutation === 'function' ? runMutation(fn) : fn())

  container.querySelectorAll('[data-awaiting-part-status]').forEach((select) => {
    const previousStatus = select.value
    select.addEventListener('change', async () => {
      const panel = resolvePanel(select)
      const jobId = panel?.getAttribute('data-job-id') || ''
      const key = select.getAttribute('data-awaiting-part-status') || ''
      const nextStatus = select.value
      if (!jobId || !key || nextStatus === previousStatus) return
      select.disabled = true
      const result = await run(() => localFirst.setJobAwaitingPartStatus(jobId, key, nextStatus))
      if (result === null) {
        select.disabled = false
        select.value = previousStatus
        return
      }
      onChanged?.(result, { jobId, key, status: nextStatus })
    })
  })

  container.querySelectorAll('[data-awaiting-part-remove]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const panel = resolvePanel(btn)
      const jobId = panel?.getAttribute('data-job-id') || ''
      const key = btn.getAttribute('data-awaiting-part-remove') || ''
      if (!jobId || !key) return
      btn.disabled = true
      const result = await run(() => localFirst.removeJobAwaitingPart(jobId, key))
      onChanged?.(result, { jobId, key })
    })
  })
}
