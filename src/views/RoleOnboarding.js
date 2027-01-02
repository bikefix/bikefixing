import localFirst, { normalizeGeohash, encodeGeohash } from '../localFirst.js'
import {
  resolveLocationInput,
  resolveLocationSync,
  isRawGeohashInput,
  formatGeohashAreaHint
} from '../postcodeLookup.js'
import { escapeAttr, escapeHtml, formatUserError, createGeohashMapController, preserveEmulatorQuery } from './viewUtils.js'
import { attachShopDirectoryAssist } from '../core/ukDirectoryLookup.js'
import { getLocale, renderLanguageOptionsHtml, setLocale, t } from '../i18n/index.js'

export function renderRoleOnboarding(wrapper, onSelected, options = {}) {
  const {
    canCancel = false,
    onCancel = null,
    onShopSetupChange = null,
    onOpenDeskQr = null
  } = options
  if (typeof onShopSetupChange === 'function') onShopSetupChange(false)
  const savedWorkshopName = localFirst.getNameForRole('shop')
  const savedRiderName = localFirst.getNameForRole('customer')
  const showDeskQrLink = localFirst.canManageCustomers()
  const initialNameVal =
    typeof options._draftName === 'string'
      ? options._draftName
      : canCancel
        ? ''
        : localFirst.state.profile?.displayName || ''
  const riderTitle = savedRiderName
    ? t('onboarding.role_with_name', { role: t('common.rider'), name: savedRiderName })
    : t('common.rider')
  const hasConfiguredWorkshop = localFirst.hasConfiguredWorkshop?.() ?? false
  const workshopTitle = hasConfiguredWorkshop
    ? (savedWorkshopName
      ? t('onboarding.role_with_name', { role: t('common.workshop'), name: savedWorkshopName })
      : t('common.workshop'))
    : t('onboarding.setup_workshop_title')
  wrapper.innerHTML = `
    <div class="card edit-card role-onboarding-card" data-testid="role-onboarding">
      <div class="card-title" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <h2>${escapeHtml(canCancel ? t('onboarding.switch_role') : t('onboarding.welcome'))}</h2>
        <div style="display:flex; align-items:center; gap:8px;">
          <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.85rem; margin:0;">
            <span class="panel-hint" style="margin:0;">${escapeHtml(t('common.language'))}</span>
            <select
              id="onboarding-language-select"
              data-testid="onboarding-language-select"
              aria-label="${escapeAttr(t('common.language'))}"
              class="form-select"
              style="padding:4px 8px; font-size:0.85rem;"
            >
              ${renderLanguageOptionsHtml(getLocale())}
            </select>
          </label>
          ${
            canCancel
              ? `<button type="button" id="btn-cancel-role-switch" data-testid="btn-cancel-role-switch" class="btn btn-text btn-sm">${escapeHtml(t('common.cancel'))}</button>`
              : ''
          }
        </div>
      </div>
      <div class="card-text">
        <label class="form-field">
          <span>${escapeHtml(t('onboarding.your_name'))}</span>
          <input type="text" id="onboarding-display-name" placeholder="${escapeAttr(t('onboarding.name_placeholder'))}" value="${escapeAttr(
            initialNameVal
          )}" />
        </label>

        <div class="role-choice-grid">
          <button type="button" id="btn-choose-customer" class="role-choice-btn" data-role="customer">
            <span class="role-icon">&#128690;</span>
            <span class="role-title">${escapeHtml(riderTitle)}</span>
            <span class="role-desc">
              ${escapeHtml(t('onboarding.rider_desc'))}
            </span>
          </button>

          <button type="button" id="btn-choose-shop" class="role-choice-btn" data-role="shop">
            <span class="role-icon">&#128295;</span>
            <span class="role-title">${escapeHtml(workshopTitle)}</span>
            <span class="role-desc">
              ${escapeHtml(t('onboarding.workshop_desc'))}
            </span>
          </button>

          <button type="button" id="btn-choose-join-workshop" data-testid="btn-choose-join-workshop" class="role-choice-btn" data-role="join-workshop">
            <span class="role-icon">&#128241;</span>
            <span class="role-title">${escapeHtml(t('onboarding.join_workshop_title'))}</span>
            <span class="role-desc">
              ${escapeHtml(t('onboarding.join_workshop_desc'))}
            </span>
          </button>
        </div>
        <div style="margin-top: 12px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px;">
          <button
            type="button"
            id="btn-pwa-install-onboarding"
            data-testid="btn-pwa-install-onboarding"
            class="btn btn-primary btn-sm"
            style="display:${typeof window !== 'undefined' && window.__BIKEFIX_INSTALL_PROMPT__ ? '' : 'none'};"
          >
            ${escapeHtml(t('onboarding.install_app'))}
          </button>
          <div style="display:flex; align-items:center; flex-wrap:wrap; gap:8px;">
            ${
              showDeskQrLink
                ? `<a
                    href="${escapeAttr(preserveEmulatorQuery('/desk-qr'))}"
                    id="btn-desk-checkin-qr"
                    data-testid="btn-desk-checkin-qr"
                    class="btn btn-secondary btn-sm"
                    title="${escapeAttr(t('onboarding.desk_qr_title'))}"
                  >
                    ${escapeHtml(t('onboarding.desk_qr'))}
                  </a>`
                : ''
            }
            <a
              href="${escapeAttr(preserveEmulatorQuery('/options'))}"
              data-testid="onboarding-options-link"
              class="btn btn-secondary btn-sm"
              title="${escapeAttr(t('onboarding.options_title'))}"
            >
              ${escapeHtml(t('common.options'))}
            </a>
          </div>
        </div>
      </div>
    </div>
  `

  const langSelect = wrapper.querySelector('#onboarding-language-select')
  if (langSelect) {
    langSelect.addEventListener('change', (e) => {
      const nextLocale = e.currentTarget.value
      const currentDraft = wrapper.querySelector('#onboarding-display-name')?.value ?? ''
      setLocale(nextLocale).then(() => {
        renderRoleOnboarding(wrapper, onSelected, { ...options, _draftName: currentDraft })
      })
    })
  }

  const cancelBtn = wrapper.querySelector('#btn-cancel-role-switch')
  if (cancelBtn && typeof onCancel === 'function') {
    cancelBtn.addEventListener('click', () => onCancel())
  }

  const deskQrLink = wrapper.querySelector('#btn-desk-checkin-qr')
  if (deskQrLink && typeof onOpenDeskQr === 'function') {
    deskQrLink.addEventListener('click', (e) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
        return
      }
      e.preventDefault()
      onOpenDeskQr()
    })
  }

  const nameInput = wrapper.querySelector('#onboarding-display-name')

  wrapper.querySelector('#btn-choose-shop').addEventListener('click', () => {
    const existingProfile = localFirst.workshopState?.profile || localFirst.state.profile || {}
    const hasFilledShopProfile = Boolean(String(existingProfile.shopName || '').trim())
    if (hasFilledShopProfile) {
      const typedName = nameInput.value.trim()
      const workshopDisplayName =
        typedName ||
        localFirst.getNameForRole('shop') ||
        existingProfile.ownerName ||
        existingProfile.shopName ||
        'Workshop'
      localFirst.setRole('shop', {
        displayName: workshopDisplayName,
        ...(existingProfile.ownerName ? {} : { ownerName: typedName || workshopDisplayName }),
        shopName: existingProfile.shopName
      })
      if (onSelected) onSelected('shop')
      return
    }
    renderShopOwnerSetup(wrapper, nameInput.value.trim(), onSelected, options)
  })

  wrapper.querySelector('#btn-choose-customer').addEventListener('click', () => {
    const displayName =
      nameInput.value.trim() || localFirst.getNameForRole('customer') || 'Rider'
    localFirst.setRole('customer', { displayName })
    if (onSelected) onSelected('customer')
  })

  wrapper.querySelector('#btn-choose-join-workshop').addEventListener('click', () => {
    renderJoinWorkshopInstructions(wrapper, onSelected, options)
  })

  const onboardingInstallBtn = wrapper.querySelector('#btn-pwa-install-onboarding')
  if (onboardingInstallBtn) {
    onboardingInstallBtn.addEventListener('click', async () => {
      const promptEvent = typeof window !== 'undefined' ? window.__BIKEFIX_INSTALL_PROMPT__ : null
      if (!promptEvent) return
      promptEvent.prompt()
      try {
        await promptEvent.userChoice
      } catch {
        // ignore
      }
      window.__BIKEFIX_INSTALL_PROMPT__ = null
      onboardingInstallBtn.style.display = 'none'
    })
  }
}

function renderJoinWorkshopInstructions(wrapper, onSelected, options = {}) {
  const { onShopSetupChange = null } = options
  if (typeof onShopSetupChange === 'function') onShopSetupChange(true)

  let pendingImportBackup = null
  let feedbackText = ''
  let feedbackType = 'info'
  let passphraseDraft = ''

  function renderFeedbackHtml() {
    if (!feedbackText) return ''
    const cls =
      feedbackType === 'error'
        ? 'sync-feedback sync-feedback-error'
        : feedbackType === 'success'
          ? 'sync-feedback sync-feedback-success'
          : 'sync-feedback sync-feedback-info'
    return `<div id="join-workshop-import-status" data-testid="join-workshop-import-status" class="${cls}" style="margin-top: 10px;">${escapeHtml(feedbackText)}</div>`
  }

  function renderPendingOptionsHtml() {
    if (!pendingImportBackup) return ''
    const s = pendingImportBackup.summary
    const sel = pendingImportBackup.selection
    const profileBits = [
      s.shopName,
      s.ownerName,
      s.staffCount > 0 ? `${s.staffCount} staff` : ''
    ]
      .filter(Boolean)
      .join(' · ')
    const items = [
      {
        key: 'profile',
        label: 'Local Profile & Shop Details',
        available: s.hasProfile,
        detail: s.hasProfile ? profileBits || 'Saved profile' : 'None in file'
      },
      {
        key: 'parts',
        label: 'Parts & Pricing Catalogue',
        available: s.partsCount > 0,
        detail: `${s.partsCount} item(s)`
      },
      {
        key: 'pages',
        label: 'Shop Pages',
        available: s.pagesCount > 0,
        detail: `${s.pagesCount} page(s)`
      },
      {
        key: 'bikes',
        label: 'Bikes & Service History',
        available: s.bikesCount > 0,
        detail: `${s.bikesCount} bike(s)`
      },
      {
        key: 'customers',
        label: 'Customers Directory',
        available: s.customersCount > 0,
        detail: `${s.customersCount} customer(s)`
      },
      {
        key: 'jobs',
        label: 'Repair Jobs & Logs',
        available: s.jobsCount > 0,
        detail: `${s.jobsCount} job(s)`
      },
      {
        key: 'settings',
        label: 'App Preferences & Location',
        available: s.hasSettings,
        detail: s.hasSettings ? 'Selected shop, location & UI preferences' : 'None in file'
      },
      {
        key: 'syncSettings',
        label: 'Sync Settings',
        available: s.hasSyncSettings,
        detail: s.hasSyncSettings
          ? s.syncCode
            ? `Channel ${s.syncCode}, Cloud/LAN targets`
            : 'Cloud/LAN sync targets & LAN URL'
          : 'None in file'
      },
      ...(s.hasSigningKey
        ? [
            {
              key: 'signingKey',
              label: 'Shop access key',
              available: true,
              detail: 'Restores access to your public listing and shared jobs'
            }
          ]
        : [])
    ]
    const selectedCount = items.filter((it) => it.available && sel[it.key]).length
    return `
      <div
        class="import-options-panel"
        data-testid="join-import-backup-options"
        style="margin-top: 12px; padding: 12px; border: 1px solid var(--border-dark); border-radius: 8px; background: var(--surface-raised);"
      >
        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px;">
          <div>
            <strong>Choose what to import</strong>
            <span class="panel-hint" style="margin-left: 6px;">
              ${escapeHtml(pendingImportBackup.fileName)}${s.exportedFromCache ? ' · Cached shop backup' : ''}
            </span>
          </div>
          <div class="role-toggle-row" style="gap: 6px;">
            <button type="button" id="btn-join-import-select-all" data-testid="btn-join-import-select-all" class="btn btn-text btn-sm">
              Select All
            </button>
            <button type="button" id="btn-join-import-select-none" data-testid="btn-join-import-select-none" class="btn btn-text btn-sm">
              Select None
            </button>
          </div>
        </div>
        <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 8px; margin: 10px 0;">
          ${items
            .map(
              (it) => `
            <label
              style="display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border: 1px solid var(--border-dark); border-radius: 6px; cursor: ${it.available ? 'pointer' : 'not-allowed'}; opacity: ${it.available ? '1' : '0.55'};"
            >
              <input
                type="checkbox"
                data-join-import-section="${escapeAttr(it.key)}"
                data-testid="chk-join-import-${escapeAttr(it.key)}"
                ${it.available && sel[it.key] ? 'checked' : ''}
                ${it.available ? '' : 'disabled'}
                style="margin-top: 2px;"
              />
              <span style="min-width: 0;">
                <span style="display: block; font-weight: 600; font-size: 0.9rem;">${escapeHtml(it.label)}</span>
                <span class="panel-hint" style="display: block; margin: 2px 0 0 0;">${escapeHtml(it.detail)}</span>
              </span>
            </label>
          `
            )
            .join('')}
        </div>
        <div class="role-toggle-row" style="gap: 8px; margin-top: 10px;">
          <button
            type="button"
            id="btn-join-confirm-import-backup"
            data-testid="btn-join-confirm-import-backup"
            class="btn btn-primary btn-sm"
            ${selectedCount === 0 ? 'disabled' : ''}
          >
            Import Selected (${selectedCount})
          </button>
          <button
            type="button"
            id="btn-join-cancel-import-backup"
            data-testid="btn-join-cancel-import-backup"
            class="btn btn-secondary btn-sm"
          >
            Cancel
          </button>
        </div>
      </div>
    `
  }

  function paint() {
    wrapper.innerHTML = `
      <div class="card edit-card role-onboarding-card" data-testid="join-workshop-instructions">
        <div class="card-title" style="display:flex; justify-content:space-between; align-items:center; gap:8px;">
          <h2>Join an Existing Workshop</h2>
          <button type="button" id="btn-join-workshop-back" data-testid="btn-join-workshop-back" class="btn btn-text btn-sm">Back</button>
        </div>
        <div class="card-text">
          <p class="onboarding-subtitle">
            To link this device to your workshop, open the <strong>Sync</strong> page on an existing workshop device and follow one of the options below:
          </p>

          <ol class="join-workshop-steps">
            <li>
              <strong>On the existing workshop device:</strong> open the menu and go to <strong>Sync</strong>, then open the pairing / add device option to show its <strong>QR code</strong> and <strong>pairing link</strong>.
            </li>
            <li>
              <strong>Option A &mdash; Scan the QR code:</strong> open this device&rsquo;s camera app, point it at the QR code on the existing device, and tap the link that appears.
            </li>
            <li>
              <strong>Option B &mdash; Copy the link:</strong> tap <strong>Copy Link</strong> on the existing device, send it to this device (for example via email or messaging), and open it in this browser.
            </li>
            <li>
              <strong>Option C &mdash; Import a backup:</strong> export a JSON backup from the existing workshop device&rsquo;s <strong>Sync</strong> page and import it below.
            </li>
          </ol>

          <p class="panel-hint" style="margin-top: 12px;">
            Once you open the pairing link or import a backup, this device will load your workshop jobs, customers, and parts automatically.
          </p>

          <hr class="section-divider" />

          <div class="backup-section" data-testid="join-workshop-backup-section">
            <h3>Import Backup File</h3>
            <label class="form-field">
              <span>Backup passphrase (if your backup is encrypted)</span>
              <input
                type="password"
                id="join-workshop-backup-passphrase"
                data-testid="join-workshop-backup-passphrase"
                placeholder="Optional passphrase"
                value="${escapeAttr(passphraseDraft)}"
              />
            </label>
            <div class="role-toggle-row">
              <label class="btn btn-secondary btn-sm" style="cursor: pointer;">
                Import Backup File
                <input
                  type="file"
                  id="join-workshop-input-import-backup"
                  data-testid="join-workshop-input-import-backup"
                  accept=".json,.jsonl,.txt"
                  style="display: none;"
                />
              </label>
            </div>
            ${renderFeedbackHtml()}
            ${renderPendingOptionsHtml()}
          </div>

          <div class="role-toggle-row" style="margin-top: 16px;">
            <button type="button" id="btn-join-workshop-back-footer" class="btn btn-secondary btn-sm">Back to Role Choice</button>
          </div>
        </div>
      </div>
    `

    const goBack = () => {
      renderRoleOnboarding(wrapper, onSelected, options)
    }
    wrapper.querySelector('#btn-join-workshop-back')?.addEventListener('click', goBack)
    wrapper.querySelector('#btn-join-workshop-back-footer')?.addEventListener('click', goBack)

    const pwdInput = wrapper.querySelector('#join-workshop-backup-passphrase')
    pwdInput?.addEventListener('input', () => {
      passphraseDraft = pwdInput.value
    })

    wrapper.querySelector('#join-workshop-input-import-backup')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0]
      if (!file) return
      const fileName = file.name || 'backup.json'
      const pwd = (pwdInput?.value ?? passphraseDraft).trim()
      passphraseDraft = pwdInput?.value ?? passphraseDraft
      const reader = new FileReader()
      reader.onerror = () => {
        try {
          e.target.value = ''
        } catch {
          // ignore
        }
        pendingImportBackup = null
        feedbackText = `Could not read "${fileName}". Please try selecting the file again.`
        feedbackType = 'error'
        paint()
      }
      reader.onload = (ev) => {
        try {
          e.target.value = ''
        } catch {
          // ignore
        }
        const rawText = String(ev.target?.result || '')
        if (!rawText.trim()) {
          pendingImportBackup = null
          feedbackText = `"${fileName}" is empty — nothing to import.`
          feedbackType = 'error'
          paint()
          return
        }
        import('../core/backupCodec.js')
          .then(({ parseBackupFile }) => parseBackupFile(rawText, pwd))
          .then(({ payload: imported, stats }) => {
            if (!imported || typeof imported !== 'object' || Array.isArray(imported)) {
              throw new Error(`"${fileName}" does not appear to be a valid Bikefix backup file.`)
            }
            const summary = localFirst.summarizeBackupPayload(imported)
            const hasAnySection = Boolean(
              summary &&
                (summary.hasProfile ||
                  summary.partsCount > 0 ||
                  summary.pagesCount > 0 ||
                  summary.bikesCount > 0 ||
                  summary.customersCount > 0 ||
                  summary.jobsCount > 0 ||
                  summary.hasSettings ||
                  summary.hasSyncSettings ||
                  summary.hasSigningKey)
            )
            if (!hasAnySection) {
              throw new Error(
                `"${fileName}" does not contain any recognizable Bikefix backup data (no profile, parts, pages, bikes, jobs, or settings found).`
              )
            }
            pendingImportBackup = {
              fileName,
              payload: imported,
              summary,
              stats,
              selection: {
                profile: summary.hasProfile,
                parts: summary.partsCount > 0,
                pages: summary.pagesCount > 0,
                bikes: summary.bikesCount > 0,
                customers: summary.customersCount > 0,
                jobs: summary.jobsCount > 0,
                settings: summary.hasSettings && !summary.exportedFromCache,
                syncSettings: summary.hasSyncSettings,
                signingKey: summary.hasSigningKey
              }
            }
            const recoveryNotes = []
            if (stats?.rsRepairedBytes > 0) {
              recoveryNotes.push(
                `repaired ${stats.rsRepairedBytes} corrupted byte(s) via error correction`
              )
            }
            if (stats?.truncated || stats?.skippedLines > 0) {
              recoveryNotes.push(
                `recovered ${stats.recoveredCount} record(s)` +
                  (stats.skippedLines > 0
                    ? `; skipped ${stats.skippedLines} incomplete/damaged line(s)`
                    : ' (file ended early)')
              )
            }
            feedbackText =
              recoveryNotes.length > 0
                ? `Loaded "${pendingImportBackup.fileName}" (${recoveryNotes.join(' · ')}). Select which data to import below.`
                : `Loaded "${pendingImportBackup.fileName}". Select which data to import below.`
            feedbackType = 'info'
            paint()
          })
          .catch((err) => {
            pendingImportBackup = null
            feedbackText = formatUserError(err, { kind: 'backup', fileName })
            feedbackType = 'error'
            paint()
          })
      }
      reader.readAsText(file)
    })

    wrapper.querySelectorAll('[data-join-import-section]').forEach((chk) => {
      chk.addEventListener('change', (e) => {
        if (!pendingImportBackup) return
        const key = chk.getAttribute('data-join-import-section')
        if (!key) return
        pendingImportBackup.selection[key] = Boolean(e.target.checked)
        paint()
      })
    })

    wrapper.querySelector('#btn-join-import-select-all')?.addEventListener('click', () => {
      if (!pendingImportBackup) return
      const s = pendingImportBackup.summary
      pendingImportBackup.selection = {
        profile: s.hasProfile,
        parts: s.partsCount > 0,
        pages: s.pagesCount > 0,
        bikes: s.bikesCount > 0,
        customers: s.customersCount > 0,
        jobs: s.jobsCount > 0,
        settings: s.hasSettings,
        syncSettings: s.hasSyncSettings,
        signingKey: s.hasSigningKey
      }
      paint()
    })

    wrapper.querySelector('#btn-join-import-select-none')?.addEventListener('click', () => {
      if (!pendingImportBackup) return
      pendingImportBackup.selection = {
        profile: false,
        parts: false,
        pages: false,
        bikes: false,
        customers: false,
        jobs: false,
        settings: false,
        syncSettings: false,
        signingKey: false
      }
      paint()
    })

    wrapper.querySelector('#btn-join-cancel-import-backup')?.addEventListener('click', () => {
      pendingImportBackup = null
      feedbackText = 'Import cancelled.'
      feedbackType = 'info'
      paint()
    })

    wrapper.querySelector('#btn-join-confirm-import-backup')?.addEventListener('click', () => {
      if (!pendingImportBackup) return
      const sel = pendingImportBackup.selection
      const anySelected = Object.values(sel).some(Boolean)
      if (!anySelected) {
        feedbackText = 'Please select at least one section to import.'
        feedbackType = 'error'
        paint()
        return
      }
      try {
        const res = localFirst.importBackupPayload(pendingImportBackup.payload, sel)
        pendingImportBackup = null
        if (!localFirst.hasRole()) {
          localFirst.setRole('shop', {
            displayName:
              localFirst.state.profile?.ownerName ||
              localFirst.state.profile?.displayName ||
              localFirst.state.profile?.shopName ||
              'Workshop'
          })
        }
        const finish = () => {
          if (typeof onShopSetupChange === 'function') onShopSetupChange(false)
          if (onSelected) onSelected(localFirst.state.role || 'shop')
        }
        if (res.signingKeyQueued && res.signingKeyPromise) {
          res.signingKeyPromise.then(finish, finish)
        } else {
          finish()
        }
      } catch (err) {
        feedbackText = formatUserError(err, { kind: 'backup' })
        feedbackType = 'error'
        paint()
      }
    })
  }

  paint()
}

function renderShopOwnerSetup(wrapper, initialName, onSelected, options = {}) {
  const { onShopSetupChange = null } = options
  if (typeof onShopSetupChange === 'function') onShopSetupChange(true)
  const existing = localFirst.workshopState?.profile || localFirst.state.profile || {}
  const prefillShopName = existing.shopName || initialName || ''
  const prefillOwnerName =
    existing.ownerName ||
    (localFirst.state.role === 'shop' ? existing.displayName : '') ||
    ''
  const prefillPhone = existing.phone || ''
  const prefillOpeningHours = existing.openingHours || ''
  const prefillGeohash = existing.geohash || ''

  let mapController = null
  let mapVisible = false
  let directoryAssist = null

  function destroyMap() {
    if (mapController) {
      mapController.destroy()
      mapController = null
    }
    if (directoryAssist) {
      directoryAssist.destroy()
      directoryAssist = null
    }
  }

  wrapper.innerHTML = `
    <div class="card edit-card role-onboarding-card" data-testid="shop-owner-setup">
      <div class="card-title">
        <h2>Shop Setup</h2>
      </div>
      <div class="card-text">
        <p class="onboarding-subtitle">
          Add your shop details to continue. Data stays on this device until you publish or sync.
        </p>

        <div class="form-row-2">
          <label class="form-field">
            <span>Bike Shop Name</span>
            <input
              type="text"
              id="onboarding-shop-name"
              data-testid="onboarding-shop-name"
              placeholder="e.g. Camden Bikefix"
              value="${escapeAttr(prefillShopName)}"
              autocomplete="off"
            />
            <div
              id="onboarding-shop-suggestions"
              data-testid="onboarding-shop-suggestions"
              class="shop-directory-suggestions"
            ></div>
          </label>
          <label class="form-field">
            <span>Your Name</span>
            <input
              type="text"
              id="onboarding-owner-name"
              data-testid="onboarding-owner-name"
              placeholder="e.g. Alex"
              value="${escapeAttr(prefillOwnerName)}"
            />
          </label>
        </div>

        <div class="form-row-2" style="margin-top: 8px;">
          <label class="form-field">
            <span>Phone Number</span>
            <input
              type="tel"
              id="onboarding-shop-phone"
              data-testid="onboarding-shop-phone"
              placeholder="e.g. +44 20 7946 0001"
              value="${escapeAttr(prefillPhone)}"
            />
          </label>
          <label class="form-field">
            <span>Shop Location (Postcode or Area)</span>
            <div style="display: flex; gap: 6px; align-items: center; flex-wrap: wrap;">
              <input
                type="text"
                id="onboarding-shop-geohash"
                data-testid="onboarding-shop-geohash"
                placeholder="e.g. NW1 8AF or Camden"
                value="${escapeAttr(prefillGeohash)}"
                style="min-width: 170px; max-width: 210px;"
              />
              <button
                type="button"
                id="btn-onboarding-lookup"
                data-testid="btn-onboarding-lookup"
                class="btn btn-secondary btn-sm"
              >
                Find
              </button>
              <button
                type="button"
                id="btn-onboarding-gps"
                data-testid="btn-onboarding-gps"
                class="btn btn-secondary btn-sm"
              >
                Use GPS
              </button>
              <button
                type="button"
                id="btn-onboarding-map"
                data-testid="btn-onboarding-map"
                class="btn btn-secondary btn-sm"
              >
                Pick on Map
              </button>
            </div>
          </label>
        </div>

        <label class="form-field" style="margin-top: 8px;">
          <span>Opening Hours</span>
          <input
            type="text"
            id="onboarding-shop-hours"
            data-testid="onboarding-shop-hours"
            placeholder="Monday to Saturday 10:00 - 5:00"
            value="${escapeAttr(prefillOpeningHours)}"
          />
        </label>

        <div class="panel-hint" data-testid="onboarding-map-requirement-note" style="margin-top: 8px;">
          <strong>Public Map Listing:</strong> Your bike shop will not be listed on the public customer map until you have opening hours, at least one item on your Customer Menu, and your Customer Menu synced to the cloud.
        </div>

        <div id="onboarding-location-status" class="panel-hint" style="margin-top: 6px;"></div>

        <div
          id="onboarding-map-drawer"
          data-testid="onboarding-map-drawer"
          class="bike-history-drawer"
          style="display: none; margin-top: 10px;"
        >
          <div class="job-card-header" style="margin-bottom: 8px;">
            <strong>Click Map to Set Shop Location</strong>
          </div>
          <div
            id="onboarding-leaflet-map"
            style="width: 100%; height: 280px; border: 1px solid rgba(255,255,255,0.15); border-radius: 8px; overflow: hidden;"
          ></div>
          <div id="onboarding-map-readout" class="panel-hint" style="margin-top: 6px;">
            ${prefillGeohash ? `Selected geohash: <code>${escapeAttr(prefillGeohash)}</code>` : 'Click anywhere on the map to generate an 8-character geohash.'}
          </div>
        </div>

        <div class="card-actions" style="justify-content: flex-start; padding-left: 0; margin-top: 16px; gap: 8px; flex-wrap: wrap;">
          <button
            type="button"
            id="btn-complete-shop-setup"
            data-testid="btn-complete-shop-setup"
            class="btn btn-primary"
          >
            Continue to Workshop
          </button>
          <button
            type="button"
            id="btn-join-existing-shop"
            data-testid="btn-join-existing-shop"
            class="btn btn-secondary"
            title="Pair with an existing workshop via Sync"
          >
            Joining Existing Workshop
          </button>
          <button
            type="button"
            id="btn-onboarding-back"
            data-testid="btn-onboarding-back"
            class="btn btn-secondary"
          >
            Back
          </button>
        </div>
      </div>
    </div>
  `

  const shopNameInput = wrapper.querySelector('#onboarding-shop-name')
  const ownerNameInput = wrapper.querySelector('#onboarding-owner-name')
  const phoneInput = wrapper.querySelector('#onboarding-shop-phone')
  const hoursInput = wrapper.querySelector('#onboarding-shop-hours')
  const geohashInput = wrapper.querySelector('#onboarding-shop-geohash')
  const locationStatus = wrapper.querySelector('#onboarding-location-status')
  const mapDrawer = wrapper.querySelector('#onboarding-map-drawer')
  const mapReadout = wrapper.querySelector('#onboarding-map-readout')
  const shopSuggestionsEl = wrapper.querySelector('#onboarding-shop-suggestions')

  function applyHash(hash, label = 'Shop location', { notifyDirectory = true } = {}) {
    geohashInput.value = hash
    const hint = formatGeohashAreaHint(hash)
    const pretty = hint ? `${hint} (${hash})` : hash
    if (mapReadout) mapReadout.innerHTML = `Selected location: <strong>${escapeAttr(pretty)}</strong>`
    if (locationStatus) locationStatus.textContent = `${label} set to ${pretty}.`
    if (notifyDirectory && directoryAssist) {
      directoryAssist.notifyLocationResolved(hash, { manual: true })
    }
  }

  directoryAssist = attachShopDirectoryAssist({
    shopNameInput,
    geohashInput,
    suggestionsEl: shopSuggestionsEl,
    preloadedShops: options.directoryShops || null,
    fetchFn: options.directoryFetch || null,
    onApplyGeohash: (hash, matchedLabel) => {
      applyHash(hash, matchedLabel || 'Directory location', { notifyDirectory: false })
      if (mapController) mapController.updateOverlay(hash)
    }
  })

  async function lookupOnboardingLocation() {
    const raw = geohashInput.value.trim()
    if (!raw) {
      if (locationStatus) locationStatus.textContent = 'Enter a postcode or click Pick on Map.'
      return ''
    }
    if (locationStatus) locationStatus.textContent = `Looking up "${raw}"...`
    const res = await resolveLocationInput(raw)
    if (res && res.geohash) {
      applyHash(res.geohash, res.label)
      if (mapController) mapController.updateOverlay(res.geohash)
      return res.geohash
    }
    if (locationStatus) {
      locationStatus.textContent = `Could not find "${raw}". Try a UK postcode (e.g. NW1 8AF), Use GPS, or Pick on Map.`
    }
    return ''
  }

  wrapper.querySelector('#btn-onboarding-lookup')?.addEventListener('click', () => {
    lookupOnboardingLocation()
  })

  geohashInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      lookupOnboardingLocation()
    }
  })

  wrapper.querySelector('#btn-onboarding-gps').addEventListener('click', () => {
    if (!navigator.geolocation) {
      locationStatus.textContent = 'Location not available in this browser.'
      return
    }
    locationStatus.textContent = 'Detecting location...'
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const hash = encodeGeohash(pos.coords.latitude, pos.coords.longitude, 8)
        applyHash(hash, 'GPS location')
        if (mapController) mapController.updateOverlay(hash)
      },
      (err) => {
        locationStatus.textContent = `Could not get GPS location: ${err.message}`
      },
      { enableHighAccuracy: true, timeout: 10000 }
    )
  })

  wrapper.querySelector('#btn-onboarding-map').addEventListener('click', () => {
    mapVisible = !mapVisible
    mapDrawer.style.display = mapVisible ? 'block' : 'none'
    if (mapVisible) {
      destroyMap()
      mapController = createGeohashMapController(wrapper.querySelector('#onboarding-leaflet-map'), {
        initialHash: geohashInput.value,
        accentColor: '#2196f3',
        onSelect: (hash) => applyHash(hash),
        onError: (err) => {
          if (locationStatus) locationStatus.textContent = `Map unavailable: ${err.message}`
        }
      })
    } else {
      destroyMap()
    }
  })

  wrapper.querySelector('#btn-onboarding-back').addEventListener('click', () => {
    destroyMap()
    renderRoleOnboarding(wrapper, onSelected, options)
  })

  wrapper.querySelector('#btn-join-existing-shop').addEventListener('click', () => {
    destroyMap()
    if (typeof onShopSetupChange === 'function') onShopSetupChange(false)
    const staffName = ownerNameInput.value.trim() || initialName || 'Workshop'
    localFirst.setRole('shop', {
      displayName: staffName
    })
    if (onSelected) onSelected('shop')
  })

  wrapper.querySelector('#btn-complete-shop-setup').addEventListener('click', () => {
    const shopName = shopNameInput.value.trim()
    const ownerName = ownerNameInput.value.trim()
    const phone = phoneInput.value.trim()
    const openingHours = hoursInput?.value.trim() || ''
    const rawLoc = geohashInput.value.trim()

    const finishSetup = (geohash) => {
      destroyMap()
      if (typeof onShopSetupChange === 'function') onShopSetupChange(false)
      localFirst.setRole('shop', {
        displayName: ownerName || shopName || 'Workshop',
        ownerName: ownerName || '',
        shopName: shopName || ownerName || 'Bike Shop',
        phone,
        openingHours,
        geohash
      })
      if (onSelected) onSelected('shop')
    }

    if (!rawLoc) {
      finishSetup('')
      return
    }
    if (isRawGeohashInput(rawLoc)) {
      finishSetup(normalizeGeohash(rawLoc, 8))
      return
    }
    // User typed a postcode or place name directly -> resolve automatically before finishing
    resolveLocationInput(rawLoc)
      .then((res) => finishSetup(res?.geohash || resolveLocationSync(rawLoc)))
      .catch(() => finishSetup(resolveLocationSync(rawLoc)))
  })
}
