import localFirst, { FEATURE_OPTION_DEFS } from '../localFirst.js'
import { escapeAttr, escapeHtml, navigateApp, preserveEmulatorQuery } from './viewUtils.js'

const ROLE_SECTIONS = [
  { role: 'customer', title: '&#128690; Cyclist Options' },
  { role: 'mechanic', title: '&#128736; Mechanic Options' },
  { role: 'receptionist', title: '&#128203; Receptionist Options' },
  { role: 'shop', title: '&#127978; Bike Shop Owner Options' }
]

export function renderOptionsView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'options-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let feedbackMsg = ''
  let feedbackType = 'info'
  let disposed = false

  function sweepPendingBookings(baseMsg) {
    localFirst
      .autoAcceptPendingBookings()
      .then((acceptedIds) => {
        if (!acceptedIds.length || disposed) return
        feedbackMsg = `${baseMsg} Auto-accepted ${acceptedIds.length} pending booking${acceptedIds.length === 1 ? '' : 's'}.`
        feedbackType = 'success'
        render()
      })
      .catch(() => {})
  }

  function getOrderedRoleSections(activeRole) {
    if (!activeRole) return ROLE_SECTIONS
    const active = ROLE_SECTIONS.filter((s) => s.role === activeRole)
    const rest = ROLE_SECTIONS.filter((s) => s.role !== activeRole)
    return [...active, ...rest]
  }

  function render() {
    const activeRole = localFirst.state?.role || ''
    const opts = localFirst.getFeatureOptions()
    const instantPolicy =
      typeof localFirst.getInstantBookingPolicy === 'function'
        ? localFirst.getInstantBookingPolicy()
        : { enabled: Boolean(opts.shopAutoAcceptBookings), since: '', updatedAt: 0 }
    if (instantPolicy.enabled) {
      opts.shopAutoAcceptBookings = true
    }
    const syncScopes = localFirst.getFeatureOptionSyncScopes()
    const enabledCount = Object.values(opts).filter(Boolean).length
    const backHref = preserveEmulatorQuery('/jobs')
    const notifHref = preserveEmulatorQuery('/notifications')
    const orderedSections = getOrderedRoleSections(activeRole)

    wrapper.innerHTML = `
      <div class="card edit-card" data-testid="options-view" style="max-width: 760px; margin: 16px auto;">
        <div class="card-title job-card-header">
          <div>
            <h2>&#9881;&#65039; Optional Features &amp; Role Tools</h2>
            <div class="panel-hint" style="margin: 4px 0 0;">
              Keep Bikefix simple by default, or turn on extra tools for your workflow. All options start OFF and stay on <strong>Just this device</strong> unless you set a feature to <strong>All devices (Sync)</strong> (${enabledCount}/${FEATURE_OPTION_DEFS.length} active).
            </div>
          </div>
          <a href="${escapeAttr(backHref)}" class="btn btn-secondary btn-sm" data-testid="btn-options-back" data-history-back>
            &larr; Back
          </a>
        </div>

        <div class="card-text">
          ${
            feedbackMsg
              ? `<div class="status-banner status-banner-${feedbackType}" data-testid="options-feedback-banner" style="margin-bottom: 12px;">
                  <span>${escapeHtml(feedbackMsg)}</span>
                </div>`
              : ''
          }

          <div style="display:flex; flex-wrap:wrap; gap:8px; margin-bottom: 16px;">
            ${
              activeRole
                ? `<button type="button" id="btn-options-enable-role" class="btn btn-primary btn-sm" data-testid="btn-options-enable-role">
                    Enable All for My Role
                  </button>`
                : ''
            }
            <button type="button" id="btn-options-reset-all" class="btn btn-secondary btn-sm" data-testid="btn-options-reset-all">
              Turn All Off (Minimal UI)
            </button>
            <a href="${escapeAttr(notifHref)}" class="btn btn-secondary btn-sm" data-testid="btn-options-notifications">
              &#128276; Alert Settings
            </a>
          </div>

          ${orderedSections
            .map((section) => {
              const items = FEATURE_OPTION_DEFS.filter((d) => d.role === section.role)
              const isCurrent = section.role === activeRole
              return `
                <div class="sync-card" data-testid="options-group-${section.role}" style="margin-bottom: 14px; padding: 12px; border: 1px solid var(--border-dark); border-radius: 8px; ${isCurrent ? 'border-left: 4px solid #33B679;' : ''}">
                  <h3 style="margin: 0 0 8px;">${section.title}${isCurrent ? ' <span class="local-badge">Active Role</span>' : ''}</h3>
                  <div style="display:flex; flex-direction:column; gap:10px;">
                    ${items
                      .map((item) => {
                        const scope = syncScopes[item.key] === 'sync' ? 'sync' : 'local'
                        return `
                      <div style="display:flex; align-items:flex-start; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:10px; border:1px solid var(--border-dark); border-radius:8px; background: var(--surface-raised);">
                        <label style="display:flex; align-items:flex-start; gap:10px; flex:1; min-width:220px; cursor:pointer;">
                          <input
                            type="checkbox"
                            id="opt-toggle-${escapeAttr(item.key)}"
                            data-testid="opt-toggle-${escapeAttr(item.key)}"
                            data-option-key="${escapeAttr(item.key)}"
                            ${opts[item.key] ? 'checked' : ''}
                            style="margin-top:3px;"
                          />
                          <div>
                            <div><strong>${escapeHtml(item.title)}</strong></div>
                            <div class="panel-hint" style="margin:2px 0 0;">${escapeHtml(item.description)}</div>
                            ${
                              item.key === 'shopAutoAcceptBookings' &&
                              instantPolicy.enabled &&
                              instantPolicy.since
                                ? `<div class="panel-hint" data-testid="instant-booking-since" style="margin:4px 0 0; font-weight:600; color: var(--accent-color);">&#9889; Instant Booking active since ${escapeHtml(instantPolicy.since)}</div>`
                                : ''
                            }
                          </div>
                        </label>
                        <label style="display:flex; align-items:center; gap:6px; font-size:0.82rem; white-space:nowrap;">
                          <span class="panel-hint" style="margin:0;">Devices:</span>
                          <select
                            id="opt-sync-${escapeAttr(item.key)}"
                            data-testid="opt-sync-${escapeAttr(item.key)}"
                            data-option-sync="${escapeAttr(item.key)}"
                            class="form-select"
                            style="padding:4px 8px; font-size:0.82rem;"
                          >
                            <option value="local" ${scope === 'local' ? 'selected' : ''}>Just this device</option>
                            <option value="sync" ${scope === 'sync' ? 'selected' : ''}>All devices (Sync)</option>
                          </select>
                        </label>
                      </div>
                    `
                      })
                      .join('')}
                  </div>
                </div>
              `
            })
            .join('')}

          <div class="card-actions" style="margin-top: 12px;">
            <a href="${escapeAttr(backHref)}" class="btn btn-primary btn-sm" id="btn-options-done" data-testid="btn-options-done">
              Done &amp; Return
            </a>
          </div>
        </div>
      </div>
    `

    wrapper.querySelectorAll('[data-option-key]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        const key = e.currentTarget.getAttribute('data-option-key')
        if (!key) return
        const enabled = Boolean(e.currentTarget.checked)
        if (key === 'shopAutoAcceptBookings' && typeof localFirst.setInstantBooking === 'function') {
          localFirst.setInstantBooking(enabled, { autoAcceptExisting: false })
        } else {
          localFirst.setFeatureOptions({ [key]: enabled })
        }
        const def = FEATURE_OPTION_DEFS.find((d) => d.key === key)
        feedbackMsg = `${def?.title || key} ${enabled ? 'enabled' : 'disabled'}.`
        feedbackType = 'success'
        render()
        if (key === 'shopAutoAcceptBookings' && enabled) {
          sweepPendingBookings(feedbackMsg)
        }
      })
    })

    wrapper.querySelectorAll('[data-option-sync]').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const key = e.currentTarget.getAttribute('data-option-sync')
        if (!key) return
        const nextScope = e.currentTarget.value === 'sync' ? 'sync' : 'local'
        localFirst.setFeatureOptionSync(key, nextScope)
        const def = FEATURE_OPTION_DEFS.find((d) => d.key === key)
        feedbackMsg = `${def?.title || key} set to ${nextScope === 'sync' ? 'All devices (Sync)' : 'Just this device'}.`
        feedbackType = 'success'
        render()
      })
    })

    wrapper.querySelector('#btn-options-enable-role')?.addEventListener('click', () => {
      const updates = {}
      FEATURE_OPTION_DEFS.filter((d) => d.role === activeRole).forEach((d) => {
        updates[d.key] = true
      })
      localFirst.setFeatureOptions(updates)
      if (updates.shopAutoAcceptBookings && typeof localFirst.setInstantBooking === 'function') {
        localFirst.setInstantBooking(true, { autoAcceptExisting: false })
      }
      feedbackMsg = `Enabled all optional tools for your current role.`
      feedbackType = 'success'
      render()
      if (updates.shopAutoAcceptBookings) {
        sweepPendingBookings(feedbackMsg)
      }
    })

    wrapper.querySelector('#btn-options-reset-all')?.addEventListener('click', () => {
      const updates = {}
      FEATURE_OPTION_DEFS.forEach((d) => {
        updates[d.key] = false
      })
      localFirst.setFeatureOptions(updates)
      if (typeof localFirst.setInstantBooking === 'function') {
        localFirst.setInstantBooking(false, { autoAcceptExisting: false })
      }
      feedbackMsg = 'All optional features turned OFF (minimal UI active).'
      feedbackType = 'info'
      render()
    })

    wrapper.querySelectorAll('a[href^="/"]').forEach((link) => {
      link.addEventListener('click', (e) => {
        if (!app?.router) return
        e.preventDefault()
        navigateApp(app, link.getAttribute('href') || backHref)
      })
    })
  }

  render()
  return () => {
    disposed = true
  }
}
