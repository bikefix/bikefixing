import localFirst from '../../localFirst.js'
import { isBlankOrGenericDisplayName } from '../../core/geoPricing.js'
import { formatGeohashAreaHint } from '../../postcodeLookup.js'
import { renderProfileConflictCardHtml } from '../../conflictPrompt.js'
import {
  escapeHtml,
  escapeAttr,
  roleLabelFor,
  roleIconFor,
  getShopStorefrontPath
} from '../viewUtils.js'
import { t } from '../../i18n/index.js'

const SPKI_P256_PUBLIC_KEY_PREFIX = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE'

const IGNORED_CHAT_DEVICE_NAMES = new Set([
  'participant',
  'other user',
  'you',
  'user',
  'local',
  'this device'
])

function longestCommonPrefixLength(a, b) {
  const limit = Math.min(a.length, b.length)
  let i = 0
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i += 1
  return i
}

export function formatUniqueDeviceKey(key, allKeys = [], { headChars = 12, tailChars = 8 } = {}) {
  const target = String(key || '').trim()
  if (!target) return ''

  const others = Array.from(
    new Set(
      (Array.isArray(allKeys) ? allKeys : [])
        .map((k) => String(k || '').trim())
        .filter((k) => k && k !== target)
    )
  )

  let start = target.startsWith(SPKI_P256_PUBLIC_KEY_PREFIX)
    ? SPKI_P256_PUBLIC_KEY_PREFIX.length
    : 0
  let maxDiffIndex = start

  if (others.length > 0) {
    let sharedPrefix = target.length
    for (const other of others) {
      const lcp = longestCommonPrefixLength(target, other)
      if (lcp < sharedPrefix) sharedPrefix = lcp
      if (lcp > maxDiffIndex) maxDiffIndex = lcp
    }
    if (sharedPrefix > start) start = sharedPrefix
  }

  if (start >= target.length) {
    start = Math.max(0, target.length - headChars)
  }

  const effectiveHead = Math.max(headChars, maxDiffIndex - start + 4)
  const prefixEllipsis = start > 0 ? '...' : ''
  const remainder = target.slice(start)

  if (remainder.length <= effectiveHead + tailChars + 3) {
    return `${prefixEllipsis}${remainder}`
  }
  return `${prefixEllipsis}${remainder.slice(0, effectiveHead)}...${remainder.slice(-tailChars)}`
}

export function collectChatDeviceNames(state) {
  const bestByKey = new Map()
  const threads = [
    ...(Array.isArray(state?.jobs) ? state.jobs : []),
    ...(Array.isArray(state?.directChats) ? state.directChats : [])
  ]
  threads.forEach((thread) => {
    const chat = thread?.chat
    if (!chat || typeof chat !== 'object') return
    Object.values(chat).forEach((entry) => {
      if (!entry || typeof entry !== 'object') return
      const key = String(entry.senderPublicKey || entry.writerPublicKey || '').trim()
      if (!key) return
      const rawName =
        entry.type === 'conversation_ended'
          ? entry.endedByName || entry.senderName
          : entry.senderName || entry.endedByName
      const name = String(rawName || '').trim()
      const lower = name.toLowerCase()
      if (
        isBlankOrGenericDisplayName(name) ||
        IGNORED_CHAT_DEVICE_NAMES.has(lower) ||
        lower.startsWith('participant (')
      ) {
        return
      }
      const timestamp = Number(entry.timestamp || 0) || 0
      const prev = bestByKey.get(key)
      if (!prev || timestamp >= prev.timestamp) {
        bestByKey.set(key, { name, timestamp })
      }
    })
  })
  const namesByKey = new Map()
  bestByKey.forEach((entry, key) => namesByKey.set(key, entry.name))
  return namesByKey
}

function formatApproxSize(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}

export function renderSyncPageHtml({
  activeSyncTab = 'workshop', cachedIdbPublicShops, conflictStrategy, deviceStatus, displayedPassphrase,
  displayedSyncCode, feedbackMsg, feedbackType, firestoreEnabled,
  hasPassphrase, isShareMode, lanDiscoveryStatus, lanEnabled, lanUrl,
  oneTimeRecoveryCode, pairedSummary, pairingInProgress, pairingUrl, pendingClearWorkshop = false,
  pendingImportBackup, pendingRevokeTarget, publicKeyStr, qrSvgHtml, revokeInProgress,
  riderFsEnabled = false, showMasterPassphrase, storageStatus, syncCode, workshopFsEnabled = false
}) {
  const isRiderTab = activeSyncTab === 'rider'
  return `      <div class="card edit-card" data-testid="sync-page">
        <div class="card-title job-card-header">
          <h2>${escapeHtml(t('sync.heading'))}</h2>
          <div class="role-toggle-row">
            <a href="/profile" class="btn btn-secondary btn-sm">${escapeHtml(t('sync.profile_role_btn'))}</a>
            <a href="/jobs" class="btn btn-secondary btn-sm">${escapeHtml(t('sync.jobs_btn'))}</a>
          </div>
        </div>
        <div class="card-text">
          <div class="role-toggle-row" data-testid="sync-channel-tabs" style="gap: 8px; margin-bottom: 12px;">
            <button
              type="button"
              class="btn ${!isRiderTab ? 'btn-primary' : 'btn-secondary'} btn-sm"
              data-sync-tab="workshop"
              data-testid="sync-tab-workshop"
              aria-pressed="${String(!isRiderTab)}"
            >
              &#128295; ${escapeHtml(t('sync.tab_workshop'))}${workshopFsEnabled ? ' &#9679;' : ''}
            </button>
            <button
              type="button"
              class="btn ${isRiderTab ? 'btn-primary' : 'btn-secondary'} btn-sm"
              data-sync-tab="rider"
              data-testid="sync-tab-rider"
              aria-pressed="${String(isRiderTab)}"
            >
              &#128690; ${escapeHtml(t('sync.tab_rider'))}${riderFsEnabled ? ' &#9679;' : ''}
            </button>
          </div>
          <p class="panel-hint">
            ${escapeHtml(isRiderTab ? t('sync.rider_channel_hint') : t('sync.subtitle'))}
          </p>

          ${
            pairingInProgress
              ? `<div class="status-banner status-banner-info" data-testid="sync-pairing-loading">${escapeHtml(t('sync.pairing_loading'))}</div>`
              : ''
          }
          ${
            feedbackMsg
              ? `<div class="status-banner status-banner-${feedbackType}" data-testid="sync-feedback-banner" data-feedback-type="${feedbackType}"${feedbackType === 'error' ? ' role="alert"' : ''}>${escapeHtml(feedbackMsg)}</div>`
              : ''
          }
          ${renderProfileConflictCardHtml(localFirst.pendingProfileConflicts)}
          ${
            pairedSummary && !localFirst.pendingProfileConflicts
              ? (() => {
                  const activeRole = localFirst.state?.role || pairedSummary.selectedRole || 'shop'
                  const profile = localFirst.state?.profile || {}
                  const activeName = String(profile.displayName || '').trim()
                  const shopName = String(profile.shopName || '').trim()
                  const hours = String(profile.openingHours || '').trim()
                  const areaHint = profile.geohash ? formatGeohashAreaHint(profile.geohash) : ''
                  const partsCount = (localFirst.state?.parts || []).length
                  const pagesCount = (localFirst.state?.shopPages || []).length
                  const bikesCount = (localFirst.state?.bikes || []).length
                  const jobsCount = (localFirst.state?.jobs || []).length
                  const summaryBits = [
                    shopName,
                    hours,
                    areaHint,
                    partsCount > 0 ? `${partsCount} part(s)` : '',
                    pagesCount > 0 ? `${pagesCount} page(s)` : '',
                    bikesCount > 0 ? `${bikesCount} bike(s)` : '',
                    jobsCount > 0 ? `${jobsCount} job(s)` : ''
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  const editRole = pairedSummary.selectedRole || activeRole
                  return `
                    <div
                      class="sync-card"
                      data-testid="paired-device-welcome-card"
                      style="margin-bottom: 14px; padding: 14px; border: 1px solid rgba(46, 160, 67, 0.45); border-radius: 8px; background: rgba(46, 160, 67, 0.08);"
                    >
                      <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                        <h3 style="margin: 0;">&#9989; ${escapeHtml(t('sync.paired_ready'))}</h3>
                        <span class="local-badge" data-testid="paired-active-identity">
                          ${roleIconFor(activeRole)} ${escapeHtml(roleLabelFor(activeRole))}${activeName ? ` &middot; ${escapeHtml(activeName)}` : ''}
                        </span>
                      </div>
                      <p class="panel-hint" style="margin: 6px 0 8px 0;">
                        ${escapeHtml(
                          pairedSummary.hadLocalRole
                            ? t('sync.paired_kept_local')
                            : t('sync.paired_cloned')
                        )}
                      </p>
                      ${
                        summaryBits
                          ? `<div class="panel-hint" data-testid="paired-synced-summary" style="margin: 0 0 10px 0; font-weight: 500;">${escapeHtml(summaryBits)}</div>`
                          : ''
                      }
                      <div class="role-toggle-row" style="flex-wrap: wrap; gap: 8px;">
                        <a
                          href="/jobs"
                          id="btn-paired-continue-jobs"
                          data-testid="btn-paired-continue-jobs"
                          class="btn btn-primary btn-sm"
                        >
                          ${escapeHtml(activeRole === 'customer' ? t('sync.continue_my_bikes') : t('sync.continue_workshop'))}
                        </a>
                        <button
                          type="button"
                          id="btn-paired-toggle-identity"
                          data-testid="btn-paired-toggle-identity"
                          class="btn btn-secondary btn-sm"
                        >
                          ${escapeHtml(pairedSummary.editingIdentity ? t('sync.hide_identity_opts') : t('sync.change_identity_opts'))}
                        </button>
                      </div>
                      ${
                        pairedSummary.editingIdentity
                          ? `
                        <div
                          data-testid="paired-identity-editor"
                          style="margin-top: 12px; padding-top: 12px; border-top: 1px solid var(--border-dark);"
                        >
                          <div class="panel-hint" style="margin: 0 0 8px 0;">
                            ${escapeHtml(t('sync.identity_local_only'))}
                          </div>
                          <div class="role-toggle-row" style="flex-wrap: wrap; gap: 6px; margin-bottom: 10px;">
                            ${['shop', 'customer']
                              .map(
                                (r) => `
                              <button
                                type="button"
                                class="btn ${editRole === r ? 'btn-primary' : 'btn-secondary'} btn-sm"
                                data-paired-role="${r}"
                                data-testid="paired-role-${r}"
                              >
                                ${roleIconFor(r)} ${escapeHtml(roleLabelFor(r))}
                              </button>
                            `
                              )
                              .join('')}
                          </div>
                          <label class="form-field" style="margin-bottom: 10px;">
                            <span>${escapeHtml(t('onboarding.your_name'))}</span>
                            <input
                              type="text"
                              id="paired-display-name"
                              data-testid="paired-display-name"
                              value="${escapeAttr(pairedSummary.draftName || '')}"
                              placeholder="${escapeAttr(t('sync.enter_name_device'))}"
                            />
                          </label>
                          <div class="role-toggle-row" style="gap: 8px;">
                            <button
                              type="button"
                              id="btn-paired-apply-identity"
                              data-testid="btn-paired-apply-identity"
                              class="btn btn-primary btn-sm"
                            >
                              ${escapeHtml(t('sync.save_identity_device'))}
                            </button>
                            <button
                              type="button"
                              id="btn-paired-cancel-identity"
                              class="btn btn-secondary btn-sm"
                            >
                              ${escapeHtml(t('common.cancel'))}
                            </button>
                          </div>
                        </div>
                      `
                          : ''
                      }
                    </div>
                  `
                })()
              : ''
          }

          ${
            !isRiderTab && localFirst.state?.role === 'shop'
              ? (() => {
                  const readiness = localFirst.getMapListingReadiness()
                  return `
                    <div class="sync-card" data-testid="sync-public-map-section" style="margin-bottom: 14px; padding: 12px; border: 1px solid rgba(255,255,255,0.12); border-radius: 8px;">
                      <h3 style="margin-top: 0;">${escapeHtml(t('sync.public_map_heading'))}</h3>
                      <p class="panel-hint" style="margin-top: 4px;">
                        ${escapeHtml(t('sync.public_map_hint'))}
                      </p>
                      <div class="role-toggle-row" style="flex-wrap: wrap; gap: 10px; margin: 8px 0; font-size: 0.9rem;">
                        <span>${readiness.hasLocation ? '✓' : '○'} ${escapeHtml(t('common.location'))} ${readiness.hasLocation ? `(${readiness.geohash})` : `(<a href="/profile">${escapeHtml(t('jobs.map_notice_set'))}</a>)`}</span>
                        <span>${readiness.hasOpeningHours ? '✓' : '○'} ${escapeHtml(t('jobs.map_notice_opening_hours'))} ${readiness.hasOpeningHours ? '' : `(<a href="/profile">${escapeHtml(t('jobs.map_notice_set'))}</a>)`}</span>
                        <span>${readiness.hasPublicParts ? '✓' : '○'} ${escapeHtml(t('jobs.map_notice_customer_menu', { count: readiness.publicPartsCount }))}</span>
                        <span>${readiness.publishedToCloud ? '✓' : '○'} ${escapeHtml(t('jobs.map_notice_synced'))}</span>
                      </div>
                      <div class="role-toggle-row" style="flex-wrap: wrap; gap: 8px;">
                        <button
                          type="button"
                          id="btn-sync-publish-public"
                          data-testid="btn-sync-publish-public"
                          class="btn btn-primary btn-sm"
                        >
                          ${escapeHtml(t('sync.sync_public_btn'))}
                        </button>
                        <button
                          type="button"
                          id="btn-sync-remove-public"
                          data-testid="btn-sync-remove-public"
                          class="btn btn-secondary btn-sm"
                          title="${escapeAttr(t('sync.remove_public_title'))}"
                        >
                          ${escapeHtml(t('sync.remove_public_btn'))}
                        </button>
                      </div>
                    </div>
                  `
                })()
              : ''
          }

          <div class="multi-device-sync-section" data-testid="multi-device-sync-section">
            <h3>&#128272; ${escapeHtml(t('sync.passphrase_heading'))}</h3>
            <p class="panel-hint">
              ${escapeHtml(t('sync.passphrase_hint'))}
            </p>
            <div class="role-toggle-row" style="align-items: center;">
              <input
                type="${showMasterPassphrase ? 'text' : 'password'}"
                id="input-sync-passphrase"
                data-testid="input-sync-passphrase"
                value="${displayedPassphrase.replace(/"/g, '&quot;')}"
                placeholder="${escapeAttr(t('sync.passphrase_placeholder'))}"
                style="flex: 1; min-width: 220px;"
              />
              <button type="button" id="btn-toggle-show-passphrase" class="btn btn-secondary btn-sm">
                ${escapeHtml(showMasterPassphrase ? t('sync.hide_btn') : t('sync.show_btn'))}
              </button>
              <button
                type="button"
                id="btn-gen-passphrase"
                data-testid="btn-gen-passphrase"
                class="btn btn-secondary btn-sm"
              >
                &#127922; ${escapeHtml(t('sync.generate_passphrase'))}
              </button>
              <button
                type="button"
                id="btn-save-passphrase"
                data-testid="btn-save-passphrase"
                class="btn btn-primary btn-sm"
              >
                ${escapeHtml(t('sync.save_passphrase'))}
              </button>
            </div>
            <div
              id="passphrase-status-badge"
              data-testid="passphrase-status-badge"
              style="display: ${hasPassphrase ? 'inline-flex' : 'none'}; margin-top: 8px; padding: 4px 10px; border-radius: 6px; background: rgba(46, 160, 67, 0.14); color: #7ee2a8; font-size: 0.85rem; font-weight: 600;"
            >
              &#9989; ${escapeHtml(t('sync.passphrase_saved'))}
            </div>

            <div class="cloud-sync-card" style="margin-top: 16px; padding: 14px; border: 1px solid var(--border-dark); border-radius: 8px;">
              <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
                <div>
                  <strong>&#128293; ${escapeHtml(t('sync.cloud_heading'))}</strong>
                  <div class="panel-hint" style="margin: 2px 0 0 0;">
                    ${escapeHtml(t('sync.cloud_hint'))}
                  </div>
                </div>
                <label style="display: inline-flex; align-items: center; gap: 6px; font-weight: 600; cursor: pointer;">
                  <input
                    type="checkbox"
                    id="chk-sync-firestore"
                    data-testid="chk-sync-firestore"
                    ${firestoreEnabled ? 'checked' : ''}
                  />
                  <span>${escapeHtml(t('sync.enable_cloud'))}</span>
                </label>
              </div>

              <div style="margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--border-dark); display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px;">
                <div>
                  <strong style="font-size: 0.9rem;">&#128241; ${escapeHtml(t('sync.pair_heading'))}</strong>
                  <div class="panel-hint" style="margin: 2px 0 0 0;">
                    ${escapeHtml(t('sync.pair_hint'))}
                  </div>
                </div>
                <label style="display: inline-flex; align-items: center; gap: 6px; cursor: pointer;">
                  <input
                    type="checkbox"
                    id="chk-firestore-share-mode"
                    data-testid="chk-firestore-share-mode"
                    ${isShareMode ? 'checked' : ''}
                  />
                  <span>${escapeHtml(t('sync.pair_toggle'))}</span>
                </label>
              </div>

              ${
                !isShareMode
                  ? `
                <div id="firestore-backup-status-banner" data-testid="firestore-backup-status-banner" style="margin-top: 10px; padding: 10px; border-radius: 6px; background: rgba(46, 160, 67, 0.08); border: 1px solid rgba(46, 160, 67, 0.25); font-size: 0.85rem;">
                  <strong>&#9729;&#65039; ${escapeHtml(t('sync.cloud_backup_active'))}</strong> &mdash;
                  <span id="firestore-backup-channel-badge">${escapeHtml(t('sync.channel_id_hint', { code: syncCode }))}</span>
                </div>
              `
                  : `
                <div id="firestore-sharing-panel" data-testid="firestore-sharing-panel" style="margin-top: 12px; padding: 12px; border-radius: 8px; background: var(--surface-raised); border: 1px solid var(--border-dark);">
                  <label class="form-field" style="margin-bottom: 8px;">
                    <span>${escapeHtml(t('sync.code_label'))}</span>
                    <div class="role-toggle-row">
                      <input
                        type="text"
                        id="input-firestore-sync-code"
                        data-testid="input-firestore-sync-code"
                        value="${escapeAttr(displayedSyncCode)}"
                        placeholder="e.g. SHOP-892X"
                        style="font-family: monospace; font-weight: 700; text-transform: uppercase;"
                      />
                      <button type="button" id="btn-save-firestore-code" data-testid="btn-save-firestore-code" class="btn btn-primary btn-sm">
                        ${escapeHtml(t('sync.save_sync_code'))}
                      </button>
                      <button type="button" id="btn-gen-firestore-code" data-testid="btn-gen-firestore-code" class="btn btn-secondary btn-sm">
                        &#127922; ${escapeHtml(t('sync.new_code'))}
                      </button>
                      <button type="button" id="btn-copy-firestore-code" data-testid="btn-copy-firestore-code" class="btn btn-secondary btn-sm">
                        &#128203; ${escapeHtml(t('sync.copy_code'))}
                      </button>
                    </div>
                  </label>

                  <div class="role-toggle-row" style="margin-top: 8px;">
                    ${
                      pairingUrl
                        ? `
                      <button type="button" id="btn-copy-sync-link" data-testid="btn-copy-sync-link" class="btn btn-secondary btn-sm">
                        &#128279; ${escapeHtml(t('sync.copy_pairing_link'))}
                      </button>
                    `
                        : `<span class="panel-hint">${escapeHtml(t('sync.save_passphrase_for_qr'))}</span>`
                    }
                  </div>

                  ${
                    qrSvgHtml
                      ? `
                    <div id="firestore-sync-qr-wrapper" data-testid="firestore-sync-qr-wrapper" style="margin-top: 12px; text-align: center;">
                      <div style="font-size: 0.85rem; font-weight: 600; margin-bottom: 6px;">
                        &#128241; ${escapeHtml(t('sync.scan_to_pair'))}
                      </div>
                      <div id="firestore-sync-qr-display" data-testid="firestore-sync-qr-display" style="display: inline-block;">
                        ${qrSvgHtml}
                      </div>
                      <div class="panel-hint" style="margin-top: 4px;">
                        ${(() => {
                          const curRole = localFirst.state?.role
                          const curName = String(localFirst.state?.profile?.displayName || '').trim()
                          const curShop = String(localFirst.state?.profile?.shopName || '').trim()
                          const who = [curRole ? roleLabelFor(curRole) : '', curName, curShop]
                            .filter(Boolean)
                            .join(' · ')
                          return who
                            ? escapeHtml(t('sync.qr_clone_hint', { who }))
                            : escapeHtml(t('sync.qr_auto_hint'))
                        })()}
                      </div>
                    </div>
                  `
                      : ''
                  }
                </div>
              `
              }

              <div class="role-toggle-row" style="margin-top: 12px;">
                <button type="button" id="btn-trigger-sync" data-testid="btn-trigger-sync" class="btn btn-primary btn-sm">
                  &#128260; ${escapeHtml(t('sync.sync_now_btn'))}
                </button>
              </div>
            </div>

            ${
              !isRiderTab
                ? `<div class="form-field" style="margin-top: 14px; padding: 12px; border-radius: 8px; background: rgba(15, 23, 42, 0.03); border: 1px solid rgba(15, 23, 42, 0.1);" data-testid="lan-sync-section">
              <div class="job-card-header" style="margin-bottom: 6px;">
                <strong>&#128225; ${escapeHtml(t('sync.lan_heading'))}</strong>
                <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.84rem; cursor:pointer;">
                  <input
                    type="checkbox"
                    id="toggle-lan-sync"
                    data-testid="toggle-lan-sync"
                    ${lanEnabled ? 'checked' : ''}
                  />
                  <span>${escapeHtml(t('sync.enable_lan'))}</span>
                </label>
              </div>
              <p class="panel-hint" style="margin-top: 0;">
                ${escapeHtml(t('sync.lan_hint'))}
              </p>
              ${
                lanDiscoveryStatus
                  ? `<p class="panel-hint" data-testid="lan-discovery-status">${escapeHtml(lanDiscoveryStatus)}</p>`
                  : ''
              }
              <div class="role-toggle-row">
                <input
                  type="url"
                  id="input-lan-sync-url"
                  data-testid="input-lan-sync-url"
                  placeholder="http://192.168.1.50:8787"
                  value="${lanUrl.replace(/"/g, '&quot;')}"
                />
                <button type="button" id="btn-discover-lan-sync" data-testid="btn-discover-lan-sync" class="btn btn-secondary btn-sm">
                  ${escapeHtml(t('sync.find_lan_node'))}
                </button>
                <button type="button" id="btn-save-lan-sync" data-testid="btn-save-lan-sync" class="btn btn-secondary btn-sm">
                  ${escapeHtml(t('sync.save_test_lan'))}
                </button>
              </div>
            </div>`
                : ''
            }

            ${
              !isRiderTab && localFirst.hasConfiguredWorkshop?.()
                ? `<div class="form-field" style="margin-top: 14px; padding: 12px; border-radius: 8px; border: 1px solid rgba(248, 81, 73, 0.35); background: rgba(248, 81, 73, 0.06);" data-testid="clear-workshop-section">
                    <strong>${escapeHtml(t('sync.clear_workshop_heading'))}</strong>
                    <p class="panel-hint" style="margin: 4px 0 8px 0;">
                      ${escapeHtml(t('sync.clear_workshop_hint'))}
                    </p>
                    ${
                      pendingClearWorkshop
                        ? `<div class="role-toggle-row" style="gap: 8px;">
                            <button type="button" id="btn-confirm-clear-workshop-data" data-testid="btn-confirm-clear-workshop-data" class="btn btn-primary btn-sm" style="background: #d93025; border-color: #d93025;">
                              ${escapeHtml(t('sync.clear_workshop_confirm'))}
                            </button>
                            <button type="button" id="btn-cancel-clear-workshop" class="btn btn-secondary btn-sm">
                              ${escapeHtml(t('common.cancel'))}
                            </button>
                          </div>`
                        : `<button type="button" id="btn-clear-workshop-data" data-testid="btn-clear-workshop-data" class="btn btn-secondary btn-sm" style="color: #ef5350;">
                            ${escapeHtml(t('sync.clear_workshop_btn'))}
                          </button>`
                    }
                  </div>`
                : ''
            }

            <div
              class="form-field"
              data-testid="conflict-strategy-section"
              style="margin-top: 14px; padding: 12px; border-radius: 8px; border: 1px solid var(--border-dark);"
            >
              <strong>&#9878;&#65039; ${escapeHtml(t('sync.conflict_heading'))}</strong>
              <p class="panel-hint" style="margin: 4px 0 10px 0;">
                ${escapeHtml(t('sync.conflict_hint'))}
              </p>
              <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 8px;">
                ${[
                  {
                    value: 'local',
                    label: t('sync.conflict_local_label'),
                    desc: t('sync.conflict_local_desc')
                  },
                  {
                    value: 'cloud',
                    label: t('sync.conflict_cloud_label'),
                    desc: t('sync.conflict_cloud_desc')
                  },
                  {
                    value: 'ask',
                    label: t('sync.conflict_ask_label'),
                    desc: t('sync.conflict_ask_desc')
                  }
                ]
                  .map(
                    (opt) => `
                  <label
                    style="display: flex; align-items: flex-start; gap: 8px; padding: 8px 10px; border: 1px solid ${conflictStrategy === opt.value ? 'var(--accent, #ed6803)' : 'var(--border-dark)'}; border-radius: 6px; cursor: pointer;"
                  >
                    <input
                      type="radio"
                      name="sync-conflict-strategy"
                      value="${opt.value}"
                      data-conflict-strategy="${opt.value}"
                      data-testid="conflict-strategy-${opt.value}"
                      ${conflictStrategy === opt.value ? 'checked' : ''}
                      style="margin-top: 2px;"
                    />
                    <span>
                      <span style="display: block; font-weight: 600; font-size: 0.9rem;">${escapeHtml(opt.label)}</span>
                      <span class="panel-hint" style="display: block; margin: 2px 0 0 0;">${escapeHtml(opt.desc)}</span>
                    </span>
                  </label>
                `
                  )
                  .join('')}
              </div>
            </div>
          </div>

          <hr class="section-divider" />

          ${(() => {
            const isStaffRole = localFirst.isWorkshopStaffRole()
            const cachedShops = localFirst.getCachedShops(cachedIdbPublicShops)
            const totalBytes = cachedShops.reduce((sum, s) => sum + (s.estimatedBytes || 0), 0)
            return `
              <div class="cached-shops-section" data-testid="cached-shops-section" style="margin: 14px 0;">
                <div class="job-card-header" style="margin-bottom: 6px; flex-wrap: wrap; gap: 8px;">
                  <div>
                    <h3 style="margin: 0;">&#128230; ${escapeHtml(t('sync.cached_shops_heading', { count: cachedShops.length }))}</h3>
                    <div class="panel-hint" style="margin: 2px 0 0 0;">
                      ${escapeHtml(t('sync.cached_shops_hint', { size: cachedShops.length > 0 ? ` (≈${formatApproxSize(totalBytes)})` : '' }))}
                    </div>
                  </div>
                  ${
                    cachedShops.length > 0
                      ? `
                    <div class="role-toggle-row" style="gap: 6px;">
                      <button type="button" id="btn-download-all-cached-shops" data-testid="btn-download-all-cached-shops" class="btn btn-secondary btn-sm" title="Download all cached bike shops as an importable Bikefix JSON backup">
                        &#11015; ${escapeHtml(t('sync.download_cache'))}
                      </button>
                      <button type="button" id="btn-refresh-cached-shops" data-testid="btn-refresh-cached-shops" class="btn btn-secondary btn-sm">
                        &#128260; ${escapeHtml(t('sync.refresh_all'))}
                      </button>
                      <button type="button" id="btn-clear-all-cached-shops" data-testid="btn-clear-all-cached-shops" class="btn btn-secondary btn-sm">
                        ${escapeHtml(t('sync.clear_all_cache'))}
                      </button>
                    </div>
                  `
                      : ''
                  }
                </div>

                <div data-testid="cached-shops-list">
                  ${
                    cachedShops.length === 0
                      ? `<p class="panel-hint" style="margin-top: 6px;">${escapeHtml(
                          isStaffRole ? t('sync.no_cached_staff') : t('sync.no_cached_customer')
                        )}</p>`
                      : cachedShops
                          .map((shop) => {
                            const metaBits = [
                              `${shop.cachedPartsCount || shop.publicPartCount} menu item(s)`,
                              `${shop.cachedPagesCount} page(s)`,
                              shop.geohash ? shop.geohash : '',
                              shop.openingHours ? shop.openingHours : '',
                              shop.estimatedBytes > 0 ? formatApproxSize(shop.estimatedBytes) : ''
                            ]
                              .filter(Boolean)
                              .join(' · ')
                            return `
                              <div
                                class="job-log-item"
                                data-cached-shop-row="${escapeAttr(shop.shopId)}"
                                style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:8px; padding:10px; border:1px solid var(--border-dark); border-radius:8px;"
                              >
                                <div style="min-width:0; flex:1;">
                                  <div style="display:flex; align-items:center; flex-wrap:wrap; gap:6px;">
                                    <strong>${escapeHtml(shop.shopName)}</strong>
                                    ${shop.verifiedShop ? `<span class="shared-badge" data-testid="cached-shop-verified-badge">&#10003; ${escapeHtml(t('home.verified'))}</span>` : ''}
                                  </div>
                                  <div class="panel-hint" style="margin: 3px 0 0 0;">${escapeHtml(metaBits)}</div>
                                </div>
                                <div style="display:flex; flex-wrap:wrap; gap:6px; flex-shrink:0;">
                                  ${
                                    !isStaffRole
                                      ? `<a href="${escapeAttr(getShopStorefrontPath(shop.shopId))}" class="btn btn-secondary btn-sm">${escapeHtml(t('notifications.view_link'))}</a>`
                                      : ''
                                  }
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="download-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}" data-testid="btn-download-cached-shop-${escapeAttr(shop.shopId)}" title="Download this cached shop in Bikefix backup JSON format (importable as your own data)">${escapeHtml(t('sync.download_btn'))}</button>
                                  <button type="button" class="btn btn-secondary btn-sm" data-action="refresh-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}">${escapeHtml(t('sync.refresh_btn'))}</button>
                                  <button type="button" class="btn btn-text btn-sm" data-action="remove-cached-shop" data-shop-id="${escapeAttr(shop.shopId)}" title="${escapeAttr(t('sync.remove_btn'))}">&times; ${escapeHtml(t('sync.remove_btn'))}</button>
                                </div>
                              </div>
                            `
                          })
                          .join('')
                  }
                </div>
              </div>
            `
          })()}

          <hr class="section-divider" />

          <label class="form-field">
            <span>${escapeHtml(t('sync.device_id_label'))}</span>
            <input type="text" id="device-public-key" readonly value="${publicKeyStr}" />
          </label>

          ${(() => {
            const ownerKey = String(deviceStatus?.ownerPublicKey || '').trim()
            const allowedKeys = Array.isArray(deviceStatus?.allowedPublicKeys)
              ? deviceStatus.allowedPublicKeys
              : []
            const revokedKeys = Array.isArray(deviceStatus?.revokedPublicKeys)
              ? deviceStatus.revokedPublicKeys
              : []
            const activeChan =
              typeof localFirst.SyncManager?.getChannel === 'function'
                ? localFirst.SyncManager.getChannel(activeSyncTab)
                : localFirst.SyncManager
            const registry = activeChan?.getRegisteredDevices?.() || []
            const domainStateForChats =
              typeof localFirst.getDomainState === 'function'
                ? localFirst.getDomainState(activeSyncTab)
                : localFirst.state
            const chatNamesByKey = collectChatDeviceNames(domainStateForChats)
            const combinedKeys = Array.from(new Set([
              ownerKey,
              ...allowedKeys,
              ...revokedKeys,
              ...registry.map((d) => d?.publicKey).filter(Boolean)
            ].filter(Boolean)))
            const isOwner = Boolean(ownerKey && publicKeyStr && ownerKey === publicKeyStr)
            const canManageRecovery = !ownerKey || isOwner
            const recoveryHash = activeChan?.getRecoveryCodeHash?.() || ''
            const hasRecoveryConfigured = Boolean(recoveryHash || deviceStatus?.hasRecoveryCode)
            const canUnlockOwnerKey =
              !isRiderTab &&
              Boolean(localFirst.SyncManager?.hasRecoverableOwnerSigningKey?.())
            const rows = combinedKeys.map((key) => {
              const meta = registry.find((d) => d?.publicKey === key)
              const active =
                !revokedKeys.includes(key) &&
                (allowedKeys.includes(key) || key === ownerKey || (!ownerKey && key === publicKeyStr))
              const isCurrent = key === publicKeyStr
              const shortKey = formatUniqueDeviceKey(key, combinedKeys)
              const registryName = meta?.name && meta.name !== 'This device' ? meta.name : ''
              const displayLabel =
                registryName ||
                chatNamesByKey.get(key) ||
                meta?.name ||
                (key === ownerKey ? t('sync.channel_owner') : t('sync.paired_device'))
              const roleMeta = key === ownerKey && displayLabel !== t('sync.channel_owner') ? `${escapeHtml(t('sync.channel_owner'))} &bull; ` : ''
              return `
                <div data-testid="sync-device-${escapeAttr(key)}" style="display:flex; justify-content:space-between; align-items:center; gap:10px; padding:8px 0; border-top:1px solid var(--border-dark);">
                  <div style="min-width:0;">
                    <strong>${escapeHtml(displayLabel)}</strong>
                    ${isCurrent ? `<span class="local-badge" style="margin-left:6px;">${escapeHtml(t('sync.this_device'))}</span>` : ''}
                    <div class="panel-hint" style="overflow:hidden; text-overflow:ellipsis;" title="${escapeAttr(key)}">
                      ${escapeHtml(shortKey)} &bull; ${roleMeta}${escapeHtml(active ? t('sync.authorized') : t('sync.revoked'))}
                    </div>
                  </div>
                  ${
                    isOwner && !isCurrent && active && !revokedKeys.includes(key)
                      ? `<button type="button" class="btn btn-secondary btn-sm" data-action="revoke-sync-device" data-public-key="${escapeAttr(key)}" data-device-label="${escapeAttr(displayLabel)}">${escapeHtml(t('sync.revoke_btn'))}</button>`
                      : ''
                  }
                </div>
              `
            }).join('')
            return `
              <div class="sync-card" data-testid="sync-device-management" style="margin-top:12px; padding:12px; border:1px solid var(--border-dark); border-radius:8px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                  <h3 style="margin:0;">${escapeHtml(t('sync.connected_devices'))}</h3>
                  ${
                    canManageRecovery
                      ? `<button type="button" id="btn-generate-recovery-code" class="btn btn-secondary btn-sm">${escapeHtml(hasRecoveryConfigured ? t('sync.gen_new_recovery') : t('sync.gen_recovery'))}</button>`
                      : ''
                  }
                </div>
                <p class="panel-hint">
                  ${escapeHtml(isOwner ? t('sync.owner_controls_hint') : !ownerKey ? t('sync.becomes_owner_hint') : t('sync.owner_revokes_hint'))}${escapeHtml(hasRecoveryConfigured ? t('sync.recovery_configured_hint') : canManageRecovery ? t('sync.recovery_generate_hint') : '')}
                </p>
                ${
                  oneTimeRecoveryCode
                    ? `
                  <div data-testid="one-time-recovery-code-box" style="margin:8px 0; padding:10px; border-radius:6px; background: rgba(46, 160, 67, 0.12); border: 1px solid rgba(46, 160, 67, 0.35);">
                    <div style="font-size:0.85rem; margin-bottom:4px;"><strong>${escapeHtml(t('sync.onetime_recovery_title'))}</strong> ${escapeHtml(t('sync.onetime_recovery_hint'))}</div>
                    <code style="display:block; font-size:0.95rem; word-break:break-all; margin-bottom:6px;">${escapeHtml(oneTimeRecoveryCode)}</code>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                      <button type="button" id="btn-copy-recovery-code" class="btn btn-primary btn-sm">${escapeHtml(t('sync.copy_code'))}</button>
                      <button type="button" id="btn-dismiss-recovery-code" class="btn btn-secondary btn-sm">${escapeHtml(t('sync.i_saved_it'))}</button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${
                  canUnlockOwnerKey
                    ? `
                  <div data-testid="unlock-owner-key-box" style="margin:8px 0; padding:10px; border-radius:6px; background: rgba(56, 139, 253, 0.1); border: 1px solid rgba(56, 139, 253, 0.35);">
                    <div style="font-size:0.85rem; margin-bottom:6px;">
                      <strong>${escapeHtml(t('sync.restore_owner_title'))}</strong> ${escapeHtml(t('sync.restore_owner_hint'))}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                      <input type="password" id="input-unlock-owner-key-code" data-testid="input-unlock-owner-key-code" placeholder="${escapeAttr(t('sync.recovery_placeholder'))}" style="flex:1; min-width:200px;" />
                      <button type="button" id="btn-unlock-owner-key" data-testid="btn-unlock-owner-key" class="btn btn-primary btn-sm">${escapeHtml(t('sync.restore_access_btn'))}</button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${
                  pendingRevokeTarget
                    ? `
                  <div data-testid="inline-revoke-device-form" style="margin:8px 0; padding:10px; border-radius:6px; background: rgba(248, 81, 73, 0.1); border: 1px solid rgba(248, 81, 73, 0.35);">
                    <div style="font-size:0.85rem; margin-bottom:6px;">
                      <strong>${escapeHtml(t('sync.revoke_target_title', { label: pendingRevokeTarget.label || t('sync.paired_device') }))}</strong>
                      (<code>${escapeHtml(formatUniqueDeviceKey(pendingRevokeTarget.publicKey, combinedKeys))}</code>):
                      ${escapeHtml(t('sync.revoke_target_hint'))}
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap; align-items:center;">
                      <input type="password" id="input-revoke-recovery-code" data-testid="input-revoke-recovery-code" placeholder="${escapeAttr(t('sync.recovery_placeholder'))}" style="flex:1; min-width:200px;" ${revokeInProgress ? 'disabled' : ''} />
                      <button type="button" id="btn-confirm-revoke-device" data-testid="btn-confirm-revoke-device" class="btn btn-primary btn-sm" ${revokeInProgress ? 'disabled' : ''}>${escapeHtml(revokeInProgress ? t('sync.revoking_btn') : t('sync.confirm_revoke_btn'))}</button>
                      <button type="button" id="btn-cancel-revoke-device" data-testid="btn-cancel-revoke-device" class="btn btn-secondary btn-sm" ${revokeInProgress ? 'disabled' : ''}>${escapeHtml(t('common.cancel'))}</button>
                    </div>
                  </div>
                `
                    : ''
                }
                ${rows || `<div class="panel-hint">${escapeHtml(t('sync.no_paired_devices'))}</div>`}
              </div>
            `
          })()}

          ${(() => {
            const engineLabel =
              localFirst.activeStorageEngine === 'indexedDB' ? 'IndexedDB' : 'localStorage'
            const pendingChatCount =
              typeof localFirst.SyncTargets?.Firestore?.getOfflineChatOutbox === 'function'
                ? localFirst.SyncTargets.Firestore.getOfflineChatOutbox().length
                : 0
            const pendingJobsCount =
              typeof localFirst.SyncTargets?.Firestore?.getDirtySharedJobIds === 'function'
                ? localFirst.SyncTargets.Firestore.getDirtySharedJobIds().length
                : 0
            const pendingTotal = pendingChatCount + pendingJobsCount
            const persisted = Boolean(storageStatus?.persisted)
            const usageStr =
              storageStatus && Number.isFinite(storageStatus.usageBytes)
                ? ` · ${formatApproxSize(storageStatus.usageBytes)} used`
                : ''
            return `
              <div class="storage-persistence-status" data-testid="storage-persistence-status" style="margin-top: 10px; padding: 10px; border-radius: 6px; background: rgba(127, 127, 127, 0.08); font-size: 0.85rem;">
                <div>
                  <strong>${escapeHtml(t('sync.local_storage_label'))}</strong> <code>${engineLabel}</code>${usageStr} &bull;
                  ${
                    persisted
                      ? `<span style="color: var(--success, #2ea043);">${escapeHtml(t('sync.storage_protected'))}</span>`
                      : `<span>${escapeHtml(t('sync.storage_best_effort'))}</span>`
                  }
                </div>
                ${
                  !persisted && storageStatus?.supported
                    ? `<button type="button" id="btn-request-persistent-storage" class="btn btn-secondary btn-sm" style="margin-top: 6px;">${escapeHtml(t('sync.request_persistent'))}</button>`
                    : ''
                }
                ${
                  pendingTotal > 0
                    ? `<div style="margin-top: 6px;">
                        <span>${escapeHtml(t('sync.offline_queued', { count: pendingTotal }))}</span>
                        <button type="button" id="btn-flush-offline-queues" class="btn btn-secondary btn-sm" style="margin-left: 6px;">${escapeHtml(t('sync.retry_now'))}</button>
                      </div>`
                    : ''
                }
              </div>
            `
          })()}

          <hr class="section-divider" />

          <div class="backup-section">
            <h3>${escapeHtml(t('sync.backup_heading'))}</h3>
            <label class="form-field">
              <span>${escapeHtml(t('sync.backup_passphrase_label'))}</span>
              <input type="password" id="backup-passphrase" placeholder="${escapeAttr(t('sync.backup_passphrase_placeholder'))}" />
            </label>
            <div class="role-toggle-row">
              <button type="button" id="btn-export-backup" class="btn btn-secondary btn-sm">
                ${escapeHtml(t('sync.export_json_backup'))}
              </button>
              <label class="btn btn-secondary btn-sm" style="cursor: pointer;">
                ${escapeHtml(t('sync.import_backup_file'))}
                <input type="file" id="input-import-backup" accept=".json,.jsonl,.txt" style="display: none;" />
              </label>
            </div>
            ${
              pendingImportBackup
                ? (() => {
                    const s = pendingImportBackup.summary
                    const sel = pendingImportBackup.selection
                    const hasOwnShop =
                      localFirst.state?.role === 'shop' &&
                      Boolean(String(localFirst.state?.profile?.shopName || '').trim())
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
                        label: t('sync.import_profile_label'),
                        available: s.hasProfile,
                        detail: s.hasProfile
                          ? `${profileBits || 'Saved profile'}${s.exportedFromCache && hasOwnShop ? ' (unchecked by default to keep your shop)' : ''}`
                          : t('sync.import_none_in_file')
                      },
                      {
                        key: 'parts',
                        label: t('sync.import_parts_label'),
                        available: s.partsCount > 0,
                        detail: `${s.partsCount} item(s)`
                      },
                      {
                        key: 'pages',
                        label: t('jobs.shop_pages_title'),
                        available: s.pagesCount > 0,
                        detail: `${s.pagesCount} page(s)`
                      },
                      {
                        key: 'bikes',
                        label: t('sync.import_bikes_label'),
                        available: s.bikesCount > 0,
                        detail: `${s.bikesCount} bike(s)`
                      },
                      {
                        key: 'customers',
                        label: t('sync.import_customers_label'),
                        available: s.customersCount > 0,
                        detail: `${s.customersCount} customer(s)`
                      },
                      {
                        key: 'jobs',
                        label: t('sync.import_jobs_label'),
                        available: s.jobsCount > 0,
                        detail: `${s.jobsCount} job(s)`
                      },
                      {
                        key: 'settings',
                        label: t('sync.import_settings_label'),
                        available: s.hasSettings,
                        detail: s.hasSettings
                          ? 'Location & UI preferences'
                          : t('sync.import_none_in_file')
                      },
                      {
                        key: 'syncSettings',
                        label: t('sync.import_sync_label'),
                        available: s.hasSyncSettings,
                        detail: s.hasSyncSettings
                          ? s.syncCode
                            ? `Channel ${s.syncCode}, Cloud/LAN targets`
                            : 'Cloud/LAN sync targets & LAN URL'
                          : t('sync.import_none_in_file')
                      },
                      ...(s.hasSigningKey
                        ? [
                            {
                              key: 'signingKey',
                              label: t('sync.import_key_label'),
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
                        data-testid="import-backup-options"
                        style="margin-top: 12px; padding: 12px; border: 1px solid var(--border-dark); border-radius: 8px; background: var(--surface-raised);"
                      >
                        <div style="display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 8px; margin-bottom: 8px;">
                          <div>
                            <strong>${escapeHtml(t('sync.choose_import_heading'))}</strong>
                            <span class="panel-hint" style="margin-left: 6px;">
                              ${escapeHtml(pendingImportBackup.fileName)}${s.exportedFromCache ? ' · Cached shop backup' : ''}
                            </span>
                          </div>
                          <div class="role-toggle-row" style="gap: 6px;">
                            <button type="button" id="btn-import-select-all" data-testid="btn-import-select-all" class="btn btn-text btn-sm">
                              ${escapeHtml(t('sync.select_all'))}
                            </button>
                            <button type="button" id="btn-import-select-none" data-testid="btn-import-select-none" class="btn btn-text btn-sm">
                              ${escapeHtml(t('sync.select_none'))}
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
                                data-import-section="${escapeAttr(it.key)}"
                                data-testid="chk-import-${escapeAttr(it.key)}"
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
                            id="btn-confirm-import-backup"
                            data-testid="btn-confirm-import-backup"
                            class="btn btn-primary btn-sm"
                            ${selectedCount === 0 ? 'disabled' : ''}
                          >
                            ${escapeHtml(t('sync.import_selected', { count: selectedCount }))}
                          </button>
                          <button
                            type="button"
                            id="btn-cancel-import-backup"
                            data-testid="btn-cancel-import-backup"
                            class="btn btn-secondary btn-sm"
                          >
                            ${escapeHtml(t('common.cancel'))}
                          </button>
                        </div>
                      </div>
                    `
                  })()
                : ''
            }
          </div>
        </div>
      </div>
    `
}
