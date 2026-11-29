function escHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Renders an inline conflict-resolution card whenever multi-device sync detects
 * different non-empty Shop Names or Opening Hours between this device and a synced device.
 */
export function renderProfileConflictCardHtml(conflicts) {
  if (!conflicts || !conflicts.fields || Object.keys(conflicts.fields).length === 0) {
    return ''
  }
  const { shopName, openingHours } = conflicts.fields
  return `
    <div
      class="card edit-card"
      data-testid="profile-conflict-card"
      style="margin: 12px 0; padding: 14px; border: 2px solid #f59e0b; border-radius: 10px; background: rgba(245, 158, 11, 0.08);"
    >
      <div style="font-weight: 700; font-size: 1rem; margin-bottom: 6px;">
        &#9888;&#65039; Sync Conflict: Choose Your Shop Details
      </div>
      <p class="panel-hint" style="margin: 0 0 12px 0;">
        Your pages and parts from both devices have been merged together. Both devices had different shop details — choose which should represent your shop:
      </p>

      ${
        shopName
          ? `
        <fieldset style="border: 1px solid rgba(255,255,255,0.14); border-radius: 8px; padding: 10px 12px; margin: 0 0 10px 0;">
          <legend style="font-weight: 600; font-size: 0.9rem; padding: 0 6px;">Shop Name</legend>
          <label style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-shopName"
              value="local"
              data-testid="conflict-choice-shopName-local"
              ${shopName.current === shopName.local ? 'checked' : ''}
            />
            <span><strong>This device:</strong> ${escHtml(shopName.local)}</span>
          </label>
          <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-shopName"
              value="remote"
              data-testid="conflict-choice-shopName-remote"
              ${shopName.current !== shopName.local ? 'checked' : ''}
            />
            <span><strong>Synced device:</strong> ${escHtml(shopName.remote)}</span>
          </label>
        </fieldset>
      `
          : ''
      }

      ${
        openingHours
          ? `
        <fieldset style="border: 1px solid rgba(255,255,255,0.14); border-radius: 8px; padding: 10px 12px; margin: 0 0 10px 0;">
          <legend style="font-weight: 600; font-size: 0.9rem; padding: 0 6px;">Opening Hours</legend>
          <label style="display: flex; align-items: center; gap: 8px; margin-bottom: 6px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-openingHours"
              value="local"
              data-testid="conflict-choice-openingHours-local"
              ${openingHours.current === openingHours.local ? 'checked' : ''}
            />
            <span><strong>This device:</strong> ${escHtml(openingHours.local)}</span>
          </label>
          <label style="display: flex; align-items: center; gap: 8px; cursor: pointer;">
            <input
              type="radio"
              name="sync-conflict-openingHours"
              value="remote"
              data-testid="conflict-choice-openingHours-remote"
              ${openingHours.current !== openingHours.local ? 'checked' : ''}
            />
            <span><strong>Synced device:</strong> ${escHtml(openingHours.remote)}</span>
          </label>
        </fieldset>
      `
          : ''
      }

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

  btn.addEventListener('click', () => {
    const fields = localFirst.pendingProfileConflicts?.fields || {}
    const choices = {}
    if (fields.shopName) {
      const sel = wrapper.querySelector('input[name="sync-conflict-shopName"]:checked')?.value
      choices.shopName = sel === 'local' ? fields.shopName.local : fields.shopName.remote
    }
    if (fields.openingHours) {
      const sel = wrapper.querySelector('input[name="sync-conflict-openingHours"]:checked')?.value
      choices.openingHours =
        sel === 'local' ? fields.openingHours.local : fields.openingHours.remote
    }
    const resolved = localFirst.resolveProfileConflicts(choices)
    if (typeof onResolved === 'function') {
      onResolved(resolved)
    }
  })
}
