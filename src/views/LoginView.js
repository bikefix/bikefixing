import localFirst from '../localFirst.js'

export function renderLoginView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'login-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let publicKeyStr = localFirst.CLIENT_ID || ''
  let feedbackMsg = ''

  localFirst.CryptoKeys.getOrCreateUserKeyPair()
    .then((kp) => {
      if (kp && kp.publicKeyBase64) {
        publicKeyStr = kp.publicKeyBase64
        localFirst.CLIENT_ID = kp.publicKeyBase64
        if (app && localFirst.hasRole()) {
          app.user = {
            uid: kp.publicKeyBase64,
            role: localFirst.state.role,
            displayName:
              localFirst.state.profile?.displayName ||
              (localFirst.state.role === 'shop' ? 'Bike Shop' : 'Customer')
          }
        }
        render()
      }
    })
    .catch(() => {})

  function render() {
    const role = localFirst.state.role
    const profile = localFirst.state.profile || {}
    const engine = localFirst.activeStorageEngine || 'localStorage'

    wrapper.innerHTML = `
      <div class="card edit-card local-identity-card" data-testid="local-identity-view">
        <div class="card-title">
          <h2>Local-First Identity &amp; Data Sync</h2>
        </div>
        <div class="card-text">
          <p class="panel-hint">
            Bikefix uses a <strong>local-first, zero-login architecture</strong> (adapted from Habitual).
            Your jobs live on your device in <code>${engine}</code>, and shared jobs are authorized using your device's <strong>ECDSA P-256</strong> keypair and <strong>AES-256-GCM</strong> encryption.
          </p>

          ${feedbackMsg ? `<div class="status-banner status-banner-info">${feedbackMsg}</div>` : ''}

          <div class="form-field">
            <span>Active Mode / Role</span>
            <div class="role-toggle-row">
              <button
                type="button"
                id="btn-role-shop"
                class="btn ${role === 'shop' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-shop"
              >
                &#128295; Bike Shop
              </button>
              <button
                type="button"
                id="btn-role-customer"
                class="btn ${role === 'customer' ? 'btn-primary' : 'btn-secondary'}"
                data-testid="select-role-customer"
              >
                &#128690; Customer
              </button>
            </div>
          </div>

          <div class="form-row-3">
            <label class="form-field">
              <span>${role === 'shop' ? 'Shop / Mechanic Name' : 'Your Name'}</span>
              <input type="text" id="identity-display-name" value="${(profile.displayName || '').replace(/"/g, '&quot;')}" placeholder="Display Name" />
            </label>
            <label class="form-field">
              <span>Phone (optional)</span>
              <input type="tel" id="identity-phone" value="${(profile.phone || '').replace(/"/g, '&quot;')}" placeholder="Phone" />
            </label>
            <label class="form-field">
              <span>Email (optional)</span>
              <input type="email" id="identity-email" value="${(profile.email || '').replace(/"/g, '&quot;')}" placeholder="Email" />
            </label>
          </div>

          <div class="card-actions" style="justify-content: flex-start; padding-left: 0;">
            <button type="button" id="btn-save-profile" class="btn btn-primary btn-sm">
              Save Local Profile
            </button>
            <a href="/jobs" class="btn btn-secondary btn-sm">Go to Jobs (${(localFirst.state.habits || []).length})</a>
          </div>

          <hr class="section-divider" />

          <label class="form-field">
            <span>Device Public Key (ECDSA P-256 SPKI Base64)</span>
            <input type="text" id="device-public-key" readonly value="${publicKeyStr}" />
          </label>

          <div class="form-field">
            <span>Local Storage Engine</span>
            <div class="role-toggle-row">
              <button
                type="button"
                id="btn-engine-ls"
                class="btn btn-sm ${engine === 'localStorage' ? 'btn-primary' : 'btn-secondary'}"
              >
                LocalStorage
              </button>
              <button
                type="button"
                id="btn-engine-idb"
                class="btn btn-sm ${engine === 'indexedDB' ? 'btn-primary' : 'btn-secondary'}"
              >
                Granular IndexedDB
              </button>
            </div>
          </div>

          <hr class="section-divider" />

          <div class="backup-section">
            <h3>Encrypted Local JSON Backup</h3>
            <label class="form-field">
              <span>Backup Passphrase (optional — leave blank for plain JSON, or set for AES-256-GCM <code>ENC:...</code>)</span>
              <input type="password" id="backup-passphrase" placeholder="Optional E2EE passphrase" />
            </label>
            <div class="role-toggle-row">
              <button type="button" id="btn-export-backup" class="btn btn-secondary btn-sm">
                Export JSON Backup
              </button>
              <label class="btn btn-secondary btn-sm" style="cursor: pointer;">
                Import Backup File
                <input type="file" id="input-import-backup" accept=".json,.txt" style="display: none;" />
              </label>
            </div>
          </div>
        </div>
      </div>
    `

    bindEvents()
  }

  function updateAppUser() {
    if (!app) return
    if (localFirst.hasRole()) {
      app.user = {
        uid: publicKeyStr || localFirst.CLIENT_ID,
        role: localFirst.state.role,
        displayName:
          localFirst.state.profile?.displayName ||
          (localFirst.state.role === 'shop' ? 'Bike Shop' : 'Customer')
      }
    } else {
      app.user = false
    }
  }

  function saveProfileWithRole(targetRole) {
    const displayName =
      wrapper.querySelector('#identity-display-name')?.value.trim() ||
      (targetRole === 'shop' ? 'Bike Shop' : 'Customer')
    const phone = wrapper.querySelector('#identity-phone')?.value.trim() || ''
    const email = wrapper.querySelector('#identity-email')?.value.trim() || ''

    localFirst.setRole(targetRole, {
      displayName,
      shopName: targetRole === 'shop' ? displayName : '',
      phone,
      email
    })
    updateAppUser()
    feedbackMsg = `Saved local profile as ${targetRole === 'shop' ? 'Bike Shop' : 'Customer'} (${displayName}).`
    render()
  }

  function bindEvents() {
    wrapper.querySelector('#btn-role-shop')?.addEventListener('click', () => {
      saveProfileWithRole('shop')
    })

    wrapper.querySelector('#btn-role-customer')?.addEventListener('click', () => {
      saveProfileWithRole('customer')
    })

    wrapper.querySelector('#btn-save-profile')?.addEventListener('click', () => {
      saveProfileWithRole(localFirst.state.role || 'customer')
    })

    wrapper.querySelector('#btn-engine-ls')?.addEventListener('click', () => {
      localFirst.migrateStorageEngine('localStorage').then(() => {
        feedbackMsg = 'Switched active storage engine to LocalStorage.'
        render()
      })
    })

    wrapper.querySelector('#btn-engine-idb')?.addEventListener('click', () => {
      localFirst.migrateStorageEngine('indexedDB').then(() => {
        feedbackMsg = 'Switched active storage engine to Granular IndexedDB.'
        render()
      })
    })

    wrapper.querySelector('#btn-export-backup')?.addEventListener('click', () => {
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const payload = localFirst.getPayloadFromState()
      const exportPromise = pwd
        ? localFirst.E2EE.encrypt(payload, pwd)
        : Promise.resolve(JSON.stringify(payload, null, 2))

      exportPromise.then((contentStr) => {
        const blob = new Blob([contentStr], { type: 'application/json' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `bikefix_backup_${localFirst.getTodayKey()}.json`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        feedbackMsg = pwd
          ? 'Exported AES-256-GCM encrypted backup!'
          : 'Exported local JSON backup!'
        render()
      })
    })

    wrapper.querySelector('#input-import-backup')?.addEventListener('change', (e) => {
      const file = e.target.files?.[0]
      if (!file) return
      const pwd = wrapper.querySelector('#backup-passphrase')?.value.trim() || ''
      const reader = new FileReader()
      reader.onload = (ev) => {
        const rawText = String(ev.target?.result || '').trim()
        const parsePromise = rawText.startsWith('ENC:')
          ? localFirst.E2EE.decrypt(rawText, pwd)
          : Promise.resolve(JSON.parse(rawText))

        parsePromise
          .then((imported) => {
            const merged = localFirst.mergeStatePayloads(
              localFirst.getPayloadFromState(),
              imported
            )
            localFirst.applyPayloadToState(merged)
            localFirst.saveState()
            updateAppUser()
            feedbackMsg = 'Backup restored and merged into local storage!'
            render()
          })
          .catch((err) => {
            feedbackMsg = `Backup restore failed: ${err.message || err}`
            render()
          })
      }
      reader.readAsText(file)
    })
  }

  render()
  return () => {}
}
