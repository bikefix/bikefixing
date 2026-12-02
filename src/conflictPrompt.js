function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const PROFILE_FIELD_LABELS = [
  ['shopName', 'Shop Name'],
  ['openingHours', 'Opening Hours'],
  ['phone', 'Phone'],
  ['email', 'Email'],
  ['geohash', 'Shop Location (Geohash)']
]

/**
 * Renders an inline conflict-resolution card whenever multi-device sync detects
 * conflicting shop details or conflicting records (parts, pages, bikes, repair jobs)
 * while this device's merge conflict preference is set to "Ask Me".
 */
export function renderProfileConflictCardHtml(conflicts) {
  if (!conflicts) return ''
  const fields = conflicts.fields && typeof conflicts.fields === 'object' ? conflicts.fields : {}
  const items = Array.isArray(conflicts.items) ? conflicts.items : []
  const fieldKeys = PROFILE_FIELD_LABELS.filter(([k]) => Boolean(fields[k]))
  if (fieldKeys.length === 0 && items.length === 0) {
    return ''
  }

  const totalCount = fieldKeys.length + items.length

  return `
    <div
      class="card edit-card"
      data-testid="profile-conflict-card"
      style="margin: 12px 0; padding: 14px; border: 2px solid #f59e0b; border-radius: 10px; background: rgba(245, 158, 11, 0.08);"
    >
      <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 6px;">
        <div style="font-weight: 700; font-size: 1rem;">
          &#9888;&#65039; Sync Conflict (${totalCount} item${totalCount === 1 ? '' : 's'}) &mdash; Choose What to Keep
        </div>
        <div class="role-toggle-row" style="gap: 6px;">
          <button
            type="button"
            id="btn-conflict-all-local"
            data-testid="btn-conflict-all-local"
            class="btn btn-text btn-sm"
          >
            Keep All Local
          </button>
          <button
            type="button"
            id="btn-conflict-all-remote"
            data-testid="btn-conflict-all-remote"
            class="btn btn-text btn-sm"
          >
            Use All Cloud
          </button>
        </div>
      </div>
      <p class="panel-hint" style="margin: 0 0 12px 0;">
        Non-conflicting items from both devices have already been merged together. Both devices edited the item(s) below &mdash; choose which version to keep:
      </p>

      ${fieldKeys
        .map(([key, label]) => {
          const entry = fields[key]
          return `
        <fieldset style="border: 1px solid rgba(255,255,255,0.14); border-radius: 8px; padding: 10px 12px; margin: 0 0 10px 0;">
          <legend style="font-weight: 600; font-size: 0.9rem; padding: 0 6px;">${escHtml(label)}</legend>
          <label style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-${escHtml(key)}"
              value="local"
              data-conflict-side="local"
              data-testid="conflict-choice-${escHtml(key)}-local"
              ${entry.current === entry.local ? 'checked' : ''}
            />
            <span><strong>This device:</strong> ${escHtml(entry.local)}</span>
          </label>
          <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-${escHtml(key)}"
              value="remote"
              data-conflict-side="remote"
              data-testid="conflict-choice-${escHtml(key)}-remote"
              ${entry.current !== entry.local ? 'checked' : ''}
            />
            <span><strong>Synced device:</strong> ${escHtml(entry.remote)}</span>
          </label>
        </fieldset>
      `
        })
        .join('')}

      ${items
        .map((item) => {
          const safeKey = escHtml(item.key)
          const testPrefix = `conflict-item-${escHtml(item.kind)}-${escHtml(item.id)}`
          return `
        <fieldset style="border: 1px solid rgba(255,255,255,0.14); border-radius: 8px; padding: 10px 12px; margin: 0 0 10px 0;">
          <legend style="font-weight: 600; font-size: 0.9rem; padding: 0 6px;">${escHtml(item.label)}</legend>
          <label style="display: flex; align-items: flex-start; gap: 8px; margin-bottom: 6px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-item-${safeKey}"
              data-conflict-item-key="${safeKey}"
              data-conflict-side="local"
              value="local"
              data-testid="${testPrefix}-local"
              ${item.current !== 'remote' ? 'checked' : ''}
              style="margin-top: 3px;"
            />
            <span><strong>This device:</strong> ${escHtml(item.localSummary)}</span>
          </label>
          <label style="display: flex; align-items: flex-start; gap: 8px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-item-${safeKey}"
              data-conflict-item-key="${safeKey}"
              data-conflict-side="remote"
              value="remote"
              data-testid="${testPrefix}-remote"
              ${item.current === 'remote' ? 'checked' : ''}
              style="margin-top: 3px;"
            />
            <span><strong>Cloud / Synced:</strong> ${escHtml(item.remoteSummary)}</span>
          </label>
        </fieldset>
      `
        })
        .join('')}

      <button
        type="button"
        id="btn-resolve-profile-conflicts"
        data-testid="btn-resolve-profile-conflicts"
        class="btn btn-primary btn-sm"
      >
        Apply &amp; Sync Choice
      </button>
    </div>
  `
}

export function bindProfileConflictEvents(wrapper, localFirst, onResolved = null) {
  const btn = wrapper.querySelector('#btn-resolve-profile-conflicts')
  if (!btn || !localFirst.pendingProfileConflicts) return

  wrapper.querySelector('#btn-conflict-all-local')?.addEventListener('click', () => {
    wrapper.querySelectorAll('input[data-conflict-side="local"]').forEach((r) => {
      r.checked = true
    })
  })

  wrapper.querySelector('#btn-conflict-all-remote')?.addEventListener('click', () => {
    wrapper.querySelectorAll('input[data-conflict-side="remote"]').forEach((r) => {
      r.checked = true
    })
  })

  btn.addEventListener('click', () => {
    const fields = localFirst.pendingProfileConflicts?.fields || {}
    const items = Array.isArray(localFirst.pendingProfileConflicts?.items)
      ? localFirst.pendingProfileConflicts.items
      : []
    const choices = {}
    PROFILE_FIELD_LABELS.forEach(([key]) => {
      if (fields[key]) {
        const sel = wrapper.querySelector(`input[name="sync-conflict-${key}"]:checked`)?.value
        choices[key] = sel === 'local' ? fields[key].local : fields[key].remote
      }
    })
    if (items.length > 0) {
      choices.items = {}
      items.forEach((entry) => {
        const escapedKey =
          typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
            ? CSS.escape(entry.key)
            : String(entry.key).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
        const checked = wrapper.querySelector(
          `input[data-conflict-item-key="${escapedKey}"]:checked`
        )
        choices.items[entry.key] = checked?.value === 'remote' ? 'remote' : 'local'
      })
    }
    const resolved = localFirst.resolveProfileConflicts(choices)
    const pendingBroadcast = localFirst.lastConflictBroadcastPromise
    if (pendingBroadcast && typeof pendingBroadcast.then === 'function') {
      btn.disabled = true
      btn.textContent = 'Syncing choice...'
      pendingBroadcast.finally(() => {
        if (typeof onResolved === 'function') {
          onResolved(resolved)
        }
      })
    } else if (typeof onResolved === 'function') {
      onResolved(resolved)
    }
  })
}
