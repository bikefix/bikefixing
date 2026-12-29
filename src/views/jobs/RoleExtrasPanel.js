import localFirst from '../../localFirst.js'
import { escapeAttr, escapeHtml, formatMoney } from '../viewUtils.js'
import { t } from '../../i18n/index.js'

export const MECH_REPAIR_BUNDLES = Object.freeze([
  { id: 'puncture_20', label: 'Puncture Repair (£20)', title: 'Puncture Repair', itemPrice: 8, labourPrice: 12, log: 'Fixed puncture & checked tyre carcass' },
  { id: 'gear_tune_25', label: 'Gear Tune (£25)', title: 'Gear Indexing & Tune', itemPrice: 0, labourPrice: 25, log: 'Indexed front & rear derailleurs, checked hanger' },
  { id: 'brake_srv_30', label: 'Brake Service (£30)', title: 'Brake Adjust & Pad Service', itemPrice: 10, labourPrice: 20, log: 'Serviced brakes & centered callipers' },
  { id: 'safety_35', label: 'Safety Check (£35)', title: 'Full 12-Point Safety Check', itemPrice: 0, labourPrice: 35, log: 'Completed bolts, bearings, tyres & brake torque check' }
])

export const QUICK_CARE_ACTIONS = Object.freeze([
  { title: 'Oiled & Wiped Chain', notes: 'Quick drivetrain wipe & lube' },
  { title: 'Checked Tyre Pressure', notes: 'Topped up front & rear tyres' },
  { title: 'Cleaned & Checked Bike', notes: 'Quick wash & visual brake/tyre check' }
])

export const REMINDER_PRESETS = Object.freeze([
  { label: '+ Oil Chain (14d)', title: 'Oil & Wipe Chain', intervalDays: 14 },
  { label: '+ Chain Wear (90d)', title: 'Check Chain Wear', intervalDays: 90 },
  { label: '+ Tyre Pressure (30d)', title: 'Check Tyre Pressure', intervalDays: 30 },
  { label: '+ Safety Check (180d)', title: 'Brake & Safety Check', intervalDays: 180 }
])

export const BENCH_CHECK_ITEMS = Object.freeze([
  { key: 'frontBrake', label: 'Front Brake' },
  { key: 'rearBrake', label: 'Rear Brake' },
  { key: 'chainWear', label: 'Chain Wear' },
  { key: 'tyres', label: 'Tyres' },
  { key: 'gears', label: 'Gears' }
])

export const BOOKING_TRIAGE_ITEMS = Object.freeze([
  { id: 'tubeless', label: 'Tubeless tyres fitted' },
  { id: 'ebike_key', label: 'E-Bike battery key included' },
  { id: 'lock_included', label: 'Bike lock / adapter left with shop' }
])

export function getSeasonalBikeCareTip(dateKey = localFirst.getTodayKey()) {
  const month = parseInt(String(dateKey || '').slice(5, 7), 10) || new Date().getMonth() + 1
  const isWinterHalf = month >= 10 || month <= 3
  return isWinterHalf
    ? t('auto.tip.winter')
    : t('auto.tip.fair_weather')
}

export const CHAT_QUICK_TEMPLATES = Object.freeze([
  {
    labelKey: 'auto.tpl.quote_label',
    textKey: 'auto.tpl.quote_text',
    label: 'Approve Chain + Cassette quote',
    text: 'Chain and cassette are worn (~£65 incl. fitting) — happy for me to go ahead?'
  },
  {
    labelKey: 'auto.tpl.ready_label',
    textKey: 'auto.tpl.ready_text',
    label: 'Ready for collection',
    text: 'All finished and test ridden! Your bike is ready to collect.'
  },
  {
    labelKey: 'auto.tpl.waiting_part_label',
    textKey: 'auto.tpl.waiting_part_text',
    label: 'Waiting on ordered part',
    text: 'We have ordered the replacement part and will message as soon as it arrives.'
  }
])

export function renderBikeMaintenanceHtml(
  bike,
  { app, passportEnabled = false, remindersEnabled = false, seasonalEnabled = false } = {}
) {
  if (!bike) return ''
  const parts = []
  if (passportEnabled || seasonalEnabled) {
    const history = localFirst.getBikeFullHistory(bike.id)
    const thisYearPrefix = String(localFirst.getTodayKey()).slice(0, 4)
    const totalSpend = history.reduce((sum, h) => sum + (Number(h?.cost || 0) || 0), 0)
    const yearSpend = history
      .filter((h) => String(h?.date || '').startsWith(thisYearPrefix))
      .reduce((sum, h) => sum + (Number(h?.cost || 0) || 0), 0)
    const lastEntry = history[0]
    parts.push(`
      <div class="job-meta-row" data-testid="bike-passport-summary-${escapeAttr(bike.id)}" style="margin-top:8px; padding:8px 10px; border-radius:6px; background:rgba(51,182,121,0.08); border:1px solid rgba(51,182,121,0.25);">
        ${passportEnabled ? `<span><strong>Total Logged Spend:</strong> ${formatMoney(totalSpend, app)}</span>` : ''}
        ${seasonalEnabled ? `<span data-testid="bike-annual-spend-${escapeAttr(bike.id)}"><strong>${escapeHtml(thisYearPrefix)} Spend:</strong> ${formatMoney(yearSpend, app)}</span>` : ''}
        ${passportEnabled && lastEntry ? `<span><strong>Last Log:</strong> ${escapeHtml(lastEntry.date || '')} &mdash; ${escapeHtml(lastEntry.title || '')}</span>` : ''}
        ${
          passportEnabled
            ? `<button type="button" class="btn btn-secondary btn-sm" data-action="print-bike-passport" data-bike-id="${escapeAttr(bike.id)}" data-testid="btn-print-bike-passport-${escapeAttr(bike.id)}">
                &#128196; Print Bike Passport
              </button>`
            : ''
        }
      </div>
    `)
  }
  if (remindersEnabled) {
    const today = localFirst.getTodayKey()
    const reminders = Array.isArray(bike.reminders) ? bike.reminders : []
    parts.push(`
      <div class="bike-reminders-panel" data-testid="bike-reminders-panel-${escapeAttr(bike.id)}" style="margin-top:10px; padding:10px; border:1px solid var(--border-dark); border-radius:8px;">
        <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:8px;">
          <strong>&#128295; Maintenance Reminders &amp; Quick Care</strong>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            ${QUICK_CARE_ACTIONS.map(
              (a) => `<button type="button" class="btn btn-secondary btn-sm" data-action="quick-care-log" data-bike-id="${escapeAttr(bike.id)}" data-care-title="${escapeAttr(a.title)}" data-care-notes="${escapeAttr(a.notes)}">+ ${escapeHtml(a.title)}</button>`
            ).join('')}
          </div>
        </div>
        <div style="display:flex; gap:6px; flex-wrap:wrap; margin-bottom:8px;">
          ${REMINDER_PRESETS.map(
            (p) => `<button type="button" class="btn btn-text btn-sm" data-action="add-preset-reminder" data-bike-id="${escapeAttr(bike.id)}" data-rem-title="${escapeAttr(p.title)}" data-rem-days="${p.intervalDays}">${escapeHtml(p.label)}</button>`
          ).join('')}
        </div>
        <div class="form-row-3" style="margin-bottom:8px;">
          <input type="text" id="rem-title-${escapeAttr(bike.id)}" data-testid="rem-title-${escapeAttr(bike.id)}" placeholder="Reminder (e.g. Bleed brakes)" />
          <input type="number" id="rem-days-${escapeAttr(bike.id)}" data-testid="rem-days-${escapeAttr(bike.id)}" min="1" max="3650" value="30" placeholder="Every X days" />
          <button type="button" class="btn btn-primary btn-sm" data-action="add-custom-reminder" data-bike-id="${escapeAttr(bike.id)}" data-testid="btn-add-reminder-${escapeAttr(bike.id)}">
            + Add Reminder
          </button>
        </div>
        ${
          reminders.length === 0
            ? '<div class="panel-hint" style="margin:0;">No maintenance reminders set for this bike yet.</div>'
            : reminders
                .map((r) => {
                  const isDue = r.nextDueDate && r.nextDueDate <= today
                  return `
                    <div class="job-log-item" data-testid="bike-reminder-item-${escapeAttr(r.id)}" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                      <div>
                        <strong>${escapeHtml(r.title)}</strong>
                        <span class="local-badge">Every ${r.intervalDays}d</span>
                        <span class="${isDue ? 'shared-badge' : 'local-badge'}" style="${isDue ? 'background:rgba(217,119,6,0.16);color:#b45309;' : ''}">
                          ${isDue ? `Due (${escapeHtml(r.nextDueDate)})` : `Next: ${escapeHtml(r.nextDueDate)}`}
                        </span>
                        ${r.notes ? `<span class="panel-hint">${escapeHtml(r.notes)}</span>` : ''}
                      </div>
                      <div style="display:flex; gap:6px;">
                        <button type="button" class="btn btn-primary btn-sm" data-action="complete-bike-reminder" data-bike-id="${escapeAttr(bike.id)}" data-reminder-id="${escapeAttr(r.id)}" data-testid="btn-complete-reminder-${escapeAttr(r.id)}">
                          &#10003; Done
                        </button>
                        <button type="button" class="btn btn-text btn-sm" data-action="delete-bike-reminder" data-bike-id="${escapeAttr(bike.id)}" data-reminder-id="${escapeAttr(r.id)}">&times;</button>
                      </div>
                    </div>
                  `
                })
                .join('')
        }
      </div>
    `)
  }
  return parts.join('')
}

export function buildBikePassportPrintHtml(bike, { app } = {}) {
  if (!bike) return ''
  const history = localFirst.getBikeFullHistory(bike.id)
  const verifiedCount = history.filter((h) => h.signedOff && h.signOff).length
  return `
    <div class="card edit-card print-ticket-sheet" data-testid="bike-passport-print-sheet" style="margin-bottom:14px;">
      <div class="card-title job-card-header">
        <div>
          <h3 style="margin:0;">&#128690; Bikefix Service Passport</h3>
          <div class="panel-hint">${escapeHtml(`${bike.make || ''} ${bike.model || ''}`.trim() || 'Bicycle')}${bike.frameNumber ? ` · Frame # ${escapeHtml(bike.frameNumber)}` : ''}</div>
        </div>
        <div class="no-print" style="display:flex; gap:8px;">
          <button type="button" id="btn-passport-print-now" class="btn btn-primary btn-sm">Print Passport</button>
          <button type="button" id="btn-passport-close" class="btn btn-secondary btn-sm">Close</button>
        </div>
      </div>
      <div class="card-text">
        <div class="job-meta-row" style="margin-bottom:10px;">
          <span><strong>Records:</strong> ${history.length}</span>
          <span><strong>Shop-Signed Repairs:</strong> ${verifiedCount}</span>
          ${bike.notes ? `<span><strong>Notes:</strong> ${escapeHtml(bike.notes)}</span>` : ''}
        </div>
        ${history
          .map(
            (h) => `
          <div style="padding:6px 0; border-top:1px solid var(--border-dark); font-size:0.9rem;">
            <strong>${escapeHtml(h.date || '')}</strong> &mdash; <strong>${escapeHtml(h.title || '')}</strong>
            ${h.signedOff ? `<span class="local-badge">&#9989; Signed by ${escapeHtml(h.shop || 'Shop')}</span>` : ''}
            ${h.cost ? ` · ${formatMoney(h.cost, app)}` : ''}
            ${h.notes ? `<div class="panel-hint" style="margin:2px 0 0;">${escapeHtml(h.notes)}</div>` : ''}
          </div>
        `
          )
          .join('')}
      </div>
    </div>
  `
}

export function renderOptionalDashboardBannersHtml({ isCustomer, featureOptions, preserveUrl }) {
  const opts = featureOptions || {}
  const blocks = []

  if (isCustomer && opts.custReminders) {
    const dueList = localFirst.getDueBikeReminders()
    if (dueList.length > 0) {
      const top = dueList[0]
      const bikeName = `${top.bike.make || ''} ${top.bike.model || ''}`.trim() || 'Your bike'
      const newJobHref = preserveUrl(`/jobs/new?bike=${encodeURIComponent(top.bike.id)}`)
      blocks.push(`
        <div class="status-banner status-banner-info" data-testid="due-reminders-banner" style="flex-wrap:wrap; gap:8px;">
          <span>
            &#128295; <strong>Maintenance Due (${dueList.length}):</strong>
            ${escapeHtml(top.reminder.title)} on <strong>${escapeHtml(bikeName)}</strong>
            ${top.daysOverdue > 0 ? `(${top.daysOverdue}d overdue)` : '(due today)'}
          </span>
          <div class="role-toggle-row">
            <button type="button" class="btn btn-primary btn-sm" data-action="complete-bike-reminder" data-bike-id="${escapeAttr(top.bike.id)}" data-reminder-id="${escapeAttr(top.reminder.id)}" data-testid="btn-banner-complete-reminder">
              Mark Done
            </button>
            <a href="${escapeAttr(newJobHref)}" class="btn btn-secondary btn-sm" data-testid="btn-banner-book-reminder">
              Book Check-Up
            </a>
          </div>
        </div>
      `)
    }
  }

  if (isCustomer && opts.custSeasonalAlerts) {
    blocks.push(`
      <div class="status-banner status-banner-info" data-testid="seasonal-care-banner">
        <span>&#127810; ${escapeHtml(getSeasonalBikeCareTip())}</span>
      </div>
    `)
  }

  if (!isCustomer && opts.shopQueueLoad) {
    const q = localFirst.getWorkshopQueueLoad()
    blocks.push(`
      <div class="job-meta-row" data-testid="workshop-queue-load-banner" style="margin-bottom:8px;">
        <span class="shared-badge" data-testid="workshop-queue-load-badge">&#128295; ${escapeHtml(q.label)}</span>
      </div>
    `)
  }

  if (!isCustomer && (opts.recDeskSummary || opts.recCollectionAlerts)) {
    const summary = localFirst.getDailyDeskSummary()
    if (opts.recDeskSummary) {
      blocks.push(`
        <div class="card edit-card" data-testid="desk-daily-summary" style="padding:10px 14px; margin-bottom:10px;">
          <div class="job-meta-row" style="margin:0;">
            <span><strong>Checked In Today:</strong> ${summary.checkedInToday}</span>
            <span><strong>Ready (Unpaid):</strong> ${summary.readyUnpaid}</span>
            <span><strong>Ready (Paid):</strong> ${summary.readyPaid}</span>
            <span><strong>Collected Today:</strong> ${summary.collectedToday}</span>
          </div>
        </div>
      `)
    }
    if (opts.recCollectionAlerts && summary.overdueReady.length > 0) {
      blocks.push(`
        <div class="status-banner status-banner-info" data-testid="collection-followup-banner" style="flex-wrap:wrap; gap:8px;">
          <span>
            &#128222; <strong>Collection Follow-Ups (${summary.overdueReady.length}):</strong>
            ${summary.overdueReady
              .slice(0, 3)
              .map(
                (item) =>
                  `${escapeHtml(item.job.name || 'Bike')}${item.loanerTag ? ` [Loaner: ${escapeHtml(item.loanerTag)}]` : ` (${item.daysWaiting}d waiting)`}`
              )
              .join(' · ')}
          </span>
        </div>
      `)
    }
  }

  return blocks.join('')
}
