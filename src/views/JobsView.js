import localFirst, { STATUSES, getStatus } from '../localFirst.js'

function formatMoney(amount, app) {
  if (app && typeof app.money === 'function') return app.money(amount)
  return new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(
    +(amount || 0)
  )
}

function calcPrice(services = [], app) {
  if (app && typeof app.price === 'function') return app.price(services)
  const sum = (services || []).reduce((acc, s) => acc + +(s.price || 0) * +(s.num || 1), 0)
  return formatMoney(sum, app)
}

function parseShareHashOrQuery() {
  if (typeof window === 'undefined') return null
  const hash = window.location.hash || ''
  const search = window.location.search || ''

  if (hash.startsWith('#share-invite?') || hash.startsWith('#share?')) {
    const isInvite = hash.startsWith('#share-invite?')
    const qStr = hash.substring(hash.indexOf('?') + 1)
    const params = new URLSearchParams(qStr)
    const docId = params.get('col') || params.get('docId') || params.get('id')
    if (docId) {
      return {
        isInvite,
        docId,
        token: params.get('token') || '',
        password: params.get('pwd') || params.get('password') || '',
        readOnly: params.get('ro') === '1' && params.get('editor') !== '1',
        chat: params.get('chat') === '1'
      }
    }
  }

  if (search) {
    const params = new URLSearchParams(search)
    const docId = params.get('share') || params.get('col')
    if (docId) {
      return {
        isInvite: Boolean(params.get('token')),
        docId,
        token: params.get('token') || '',
        password: params.get('pwd') || params.get('password') || '',
        readOnly: params.get('ro') === '1' && params.get('editor') !== '1',
        chat: params.get('chat') === '1'
      }
    }
  }
  return null
}

export function renderRoleOnboarding(wrapper, onSelected) {
  wrapper.innerHTML = `
    <div class="card edit-card role-onboarding-card" data-testid="role-onboarding">
      <div class="card-title">
        <h2>Welcome to Bikefix Jobs</h2>
      </div>
      <div class="card-text">
        <p class="onboarding-subtitle">
          Are you a <strong>Bike Shop</strong> or a <strong>Customer</strong> of one?
          Everything works <strong>100% locally on your device</strong> to begin with—no account or login required.
        </p>

        <label class="form-field">
          <span>Your Name or Shop Name (optional)</span>
          <input type="text" id="onboarding-display-name" placeholder="e.g. Bikefix Workshop or Alex" value="${
            localFirst.state.profile?.displayName || ''
          }" />
        </label>

        <div class="role-choice-grid">
          <button type="button" id="btn-choose-shop" class="role-choice-btn" data-role="shop">
            <div class="role-icon">&#128295;</div>
            <div class="role-title">I'm a Bike Shop</div>
            <div class="role-desc">
              Create and manage repair jobs locally, track workshop statuses &amp; parts, and share encrypted live job links with customers.
            </div>
          </button>

          <button type="button" id="btn-choose-customer" class="role-choice-btn" data-role="customer">
            <div class="role-icon">&#128690;</div>
            <div class="role-title">I'm a Customer</div>
            <div class="role-desc">
              Track your bike repair jobs locally, open a shared job link from your bike shop, and chat with the mechanic.
            </div>
          </button>
        </div>
      </div>
    </div>
  `

  const nameInput = wrapper.querySelector('#onboarding-display-name')
  wrapper.querySelector('#btn-choose-shop').addEventListener('click', () => {
    const displayName = nameInput.value.trim() || 'Bike Shop'
    localFirst.setRole('shop', { displayName, shopName: displayName })
    if (onSelected) onSelected('shop')
  })

  wrapper.querySelector('#btn-choose-customer').addEventListener('click', () => {
    const displayName = nameInput.value.trim() || 'Customer'
    localFirst.setRole('customer', { displayName })
    if (onSelected) onSelected('customer')
  })
}

export function renderJobsView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'jobs-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let statusFilter = 'All'
  let searchQuery = ''
  let showCreateForm = false
  let showImportForm = false
  let activeShareModalJobId = null
  let statusBannerMsg = ''
  let statusBannerType = 'info'

  function setBanner(msg, type = 'info') {
    statusBannerMsg = msg
    statusBannerType = type
    render()
  }

  function handleUrlShareImport() {
    const shareInfo = parseShareHashOrQuery()
    if (!shareInfo || !shareInfo.docId) return

    const { isInvite, docId, token, password, readOnly, chat } = shareInfo
    if (typeof window !== 'undefined' && window.history && window.history.replaceState) {
      window.history.replaceState({}, '', window.location.pathname)
    }

    const importJob = (pwdToUse) => {
      if (!pwdToUse) {
        showImportForm = true
        setBanner(`Enter the share key/password to unlock shared job ${docId}.`, 'info')
        return
      }
      setBanner('Verifying ECDSA signature & decrypting shared job...', 'info')
      const preStep =
        isInvite && token
          ? localFirst.SyncTargets.Firestore.redeemShareInviteToken(docId, token)
          : chat
            ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId)
            : Promise.resolve()

      preStep
        .then(() =>
          localFirst.SyncTargets.Firestore.downloadPerHabitBackup(docId, pwdToUse, {
            readOnly: isInvite ? false : readOnly
          })
        )
        .then((decryptedJob) => {
          if (!decryptedJob) throw new Error('Could not load shared job')
          return localFirst.saveHabit(decryptedJob).then(() => {
            localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
            setBanner(
              `Shared job "${decryptedJob.name}" verified & saved locally!`,
              'success'
            )
          })
        })
        .catch((err) => {
          setBanner(`Failed to import shared job: ${err.message || err}`, 'error')
        })
    }

    importJob(password)
  }

  function importSharedLinkOrCode(rawInput, explicitPwd = '', asReadOnly = undefined) {
    const trimmed = (rawInput || '').trim()
    if (!trimmed) return

    let docId = trimmed
    let pwd = explicitPwd.trim()
    let token = ''
    let readOnly =
      asReadOnly !== undefined ? asReadOnly : localFirst.state.role === 'customer'
    let chat = true

    if (trimmed.includes('#share') || trimmed.includes('?')) {
      const qIdx = trimmed.indexOf('?')
      if (qIdx !== -1) {
        const params = new URLSearchParams(trimmed.substring(qIdx + 1))
        docId = params.get('col') || params.get('docId') || params.get('share') || docId
        pwd = params.get('pwd') || params.get('password') || pwd
        token = params.get('token') || ''
        if (params.get('editor') === '1' || token) readOnly = false
        else if (params.get('ro') === '1') readOnly = true
      }
    } else if (trimmed.includes(':')) {
      const [idPart, pwdPart] = trimmed.split(':')
      docId = idPart.trim()
      if (!pwd && pwdPart) pwd = pwdPart.trim()
    }

    if (!docId || !pwd) {
      setBanner('Please provide both the Share ID and Share Key (or paste a full share link).', 'error')
      return
    }

    setBanner('Verifying cryptographic signature & decrypting shared job...', 'info')
    const preStep = token
      ? localFirst.SyncTargets.Firestore.redeemShareInviteToken(docId, token)
      : chat
        ? localFirst.SyncTargets.Firestore.registerUserPublicKeyForChat(docId)
        : Promise.resolve()

    preStep
      .then(() =>
        localFirst.SyncTargets.Firestore.downloadPerHabitBackup(docId, pwd, { readOnly })
      )
      .then((decryptedJob) => {
        if (!decryptedJob) throw new Error('Shared job not found')
        return localFirst.saveHabit(decryptedJob).then(() => {
          localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
          showImportForm = false
          setBanner(`Verified and imported shared job "${decryptedJob.name}"!`, 'success')
        })
      })
      .catch((err) => {
        setBanner(`Verification or decryption failed: ${err.message || err}`, 'error')
      })
  }

  function render() {
    // 1. First-time role check: Ask if Bike Shop or Customer
    if (!localFirst.hasRole()) {
      renderRoleOnboarding(wrapper, () => {
        if (app) {
          app.user = {
            uid: localFirst.CLIENT_ID,
            role: localFirst.state.role,
            displayName: localFirst.state.profile?.displayName || localFirst.state.role
          }
        }
        handleUrlShareImport()
        render()
      })
      return
    }

    const isShop = localFirst.state.role === 'shop'
    const roleLabel = isShop ? 'Bike Shop' : 'Customer'
    const displayName =
      localFirst.state.profile?.displayName || (isShop ? 'Bike Shop' : 'Customer')
    const allJobs = localFirst.state.habits || []

    const filteredJobs = allJobs.filter((job) => {
      const st = getStatus(job)
      if (statusFilter !== 'All' && st !== statusFilter) return false
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase()
        const haystack = [
          job.name,
          job.description,
          job.theBike?.make,
          job.theBike?.model,
          job.customer?.name,
          job.customer?.phone,
          job.customer?.email,
          ...(job.services || []).map((s) => s.title)
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })

    wrapper.innerHTML = `
      <div class="jobs-header card">
        <div class="jobs-header-top">
          <div>
            <h1 class="jobs-title">${isShop ? 'Workshop Jobs' : 'My Bike Jobs'}</h1>
            <div class="role-badge-row">
              <span class="role-badge" data-testid="active-role-badge">
                ${isShop ? '&#128295; Bike Shop Mode' : '&#128690; Customer Mode'} (${displayName})
              </span>
              <span class="local-first-pill">Local-First Storage</span>
              <button type="button" id="btn-switch-role" class="btn btn-text btn-sm">
                Switch Role
              </button>
              <a href="/login" class="btn btn-text btn-sm">Sync &amp; Keys</a>
            </div>
          </div>
          <div class="jobs-header-actions">
            <button type="button" id="btn-toggle-import" class="btn btn-secondary">
              ${isShop ? 'Import Shared Job' : 'Track Shared Job'}
            </button>
            <button type="button" id="btn-toggle-create" class="btn btn-primary" data-testid="btn-new-job">
              ${isShop ? '+ New Repair Job' : '+ Add Bike / Job'}
            </button>
          </div>
        </div>

        ${
          statusBannerMsg
            ? `<div class="status-banner status-banner-${statusBannerType}" data-testid="status-banner">
                <span>${statusBannerMsg}</span>
                <button type="button" id="btn-dismiss-banner" class="btn btn-text btn-sm">&times;</button>
              </div>`
            : ''
        }

        <div class="jobs-filters">
          <input
            type="search"
            id="jobs-search-input"
            class="jobs-search-input"
            placeholder="Search bike make, model, customer, service..."
            value="${searchQuery.replace(/"/g, '&quot;')}"
          />
          <div class="status-tabs">
            ${['All', ...STATUSES]
              .map(
                (st) => `
                  <button
                    type="button"
                    class="status-tab ${statusFilter === st ? 'active' : ''}"
                    data-status-filter="${st}"
                  >
                    ${st}
                  </button>
                `
              )
              .join('')}
          </div>
        </div>
      </div>

      ${
        showImportForm
          ? `
        <div class="card edit-card jobs-panel" data-testid="import-shared-job-panel">
          <div class="card-title">
            <h2>${isShop ? 'Import Shared Job' : 'Track a Shared Job from Your Bike Shop'}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint">
              Paste the share link or enter the <strong>Share ID</strong> and <strong>Encryption Key</strong> provided by the bike shop.
              Before saving locally, your browser verifies the writer's ECDSA P-256 signature and decrypts the AES-256-GCM payload.
            </p>
            <label class="form-field">
              <span>Share Link or Share ID (<code>docId</code> or <code>docId:key</code>)</span>
              <input type="text" id="import-share-link" placeholder="Paste #share?col=... link or Share ID" />
            </label>
            <label class="form-field">
              <span>Encryption Key (if not included in link)</span>
              <input type="text" id="import-share-pwd" placeholder="16-character key" />
            </label>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-import" class="btn btn-secondary">Cancel</button>
            <button type="button" id="btn-confirm-import" class="btn btn-primary">Verify &amp; Import Locally</button>
          </div>
        </div>
      `
          : ''
      }

      ${
        showCreateForm
          ? `
        <div class="card edit-card jobs-panel" data-testid="create-job-panel">
          <div class="card-title">
            <h2>${isShop ? 'Create New Workshop Job' : 'Add Bike Repair Job'}</h2>
          </div>
          <div class="card-text">
            <div class="form-row-2">
              <label class="form-field">
                <span>Bike Make</span>
                <input type="text" id="new-bike-make" placeholder="e.g. Brompton, Trek" />
              </label>
              <label class="form-field">
                <span>Bike Model</span>
                <input type="text" id="new-bike-model" placeholder="e.g. C Line, Domane" />
              </label>
            </div>

            <div class="form-row-3">
              <label class="form-field">
                <span>Customer Name</span>
                <input type="text" id="new-customer-name" placeholder="Name" value="${
                  !isShop ? displayName : ''
                }" />
              </label>
              <label class="form-field">
                <span>Phone</span>
                <input type="tel" id="new-customer-phone" placeholder="Phone number" />
              </label>
              <label class="form-field">
                <span>Email</span>
                <input type="email" id="new-customer-email" placeholder="Email" />
              </label>
            </div>

            <div class="form-row-3">
              <label class="form-field">
                <span>Bike Colour</span>
                <input type="color" id="new-bike-color" value="#33B679" />
              </label>
              <label class="form-field">
                <span>Due Date</span>
                <input type="date" id="new-job-due" value="${localFirst.getTodayKey()}" />
              </label>
              <label class="form-field">
                <span>Initial Status</span>
                <select id="new-job-status" class="form-select">
                  ${STATUSES.map((st) => `<option value="${st}">${st}</option>`).join('')}
                </select>
              </label>
            </div>

            <div class="form-row-2">
              <label class="form-field">
                <span>Service / Part Description</span>
                <input type="text" id="new-service-title" placeholder="e.g. Full Service, Brake Pads" />
              </label>
              <label class="form-field">
                <span>Price (£)</span>
                <input type="number" id="new-service-price" value="45" step="0.01" min="0" />
              </label>
            </div>

            <label class="form-field">
              <span>Notes / Problem Description</span>
              <textarea id="new-job-notes" rows="3" placeholder="Gears slipping, rear brake cable replacement..."></textarea>
            </label>
          </div>
          <div class="card-actions">
            <button type="button" id="btn-cancel-create" class="btn btn-secondary">Cancel</button>
            <button type="button" id="btn-save-job" class="btn btn-primary" data-testid="btn-save-new-job">Save Job Locally</button>
          </div>
        </div>
      `
          : ''
      }

      <div class="jobs-list" data-testid="jobs-list">
        ${
          filteredJobs.length === 0
            ? `
          <div class="card edit-card empty-jobs-card">
            <div class="card-text">
              <p>No jobs stored locally yet (${roleLabel} mode).</p>
              <p class="panel-hint">
                ${
                  isShop
                    ? 'Click "+ New Repair Job" above to book in a bike locally, or share an active job with a customer.'
                    : 'Click "Track Shared Job" to open a job link from your bike shop, or "+ Add Bike / Job" to start one locally.'
                }
              </p>
            </div>
          </div>
        `
            : filteredJobs
                .map((job) => {
                  const st = getStatus(job)
                  const bikeColor = job.colorTheme || job.theBike?.color || '#33B679'
                  const bikeTitle =
                    job.theBike?.make || job.theBike?.model
                      ? `${job.theBike.make || ''} ${job.theBike.model || ''}`.trim()
                      : job.name
                  const isShared = Boolean(job.sharing && job.sharing.enabled)
                  const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
                  const logKeys = Object.keys(job.logs || {}).sort().reverse()
                  const latestLog = logKeys.length > 0 ? job.logs[logKeys[0]] : null

                  return `
                    <article class="card edit-card job-card" data-job-id="${job.id}" style="border-left: 5px solid ${bikeColor};">
                      <div class="job-card-header">
                        <div>
                          <span class="bike-color-pill" style="background:${bikeColor};color:${
                            app && app.fg ? app.fg(bikeColor) : '#fff'
                          }">
                            ${bikeTitle}
                          </span>
                          ${
                            job.customer?.name
                              ? `<span class="job-customer-name">Customer: ${job.customer.name}</span>`
                              : ''
                          }
                          ${
                            isShared
                              ? `<span class="shared-badge" title="Shared via E2EE + ECDSA P-256">
                                  &#128274; Shared ${isReadOnly ? '(View &amp; Chat)' : '(Editor)'}
                                </span>`
                              : '<span class="local-badge">Local Only</span>'
                          }
                        </div>
                        <div class="job-status-Wrap">
                          ${
                            !isReadOnly
                              ? `
                            <select class="form-select status-select" data-action="change-status" data-job-id="${job.id}">
                              ${STATUSES.map(
                                (s) =>
                                  `<option value="${s}" ${s === st ? 'selected' : ''}>${s}</option>`
                              ).join('')}
                            </select>
                          `
                              : `<span class="status-pill status-${st}">${st}</span>`
                          }
                        </div>
                      </div>

                      <div class="card-text job-card-body">
                        ${job.description ? `<p class="job-desc">${job.description}</p>` : ''}
                        <div class="job-meta-row">
                          <span><strong>Total:</strong> ${calcPrice(job.services, app)}</span>
                          ${job.due ? `<span><strong>Due:</strong> ${job.due}</span>` : ''}
                          ${
                            job.services && job.services.length
                              ? `<span><strong>Services:</strong> ${job.services
                                  .map((s) => `${s.title} (${formatMoney(s.price, app)})`)
                                  .join(', ')}</span>`
                              : ''
                          }
                        </div>
                        ${
                          latestLog && latestLog.note
                            ? `<div class="job-latest-log"><strong>Latest Log (${logKeys[0]}):</strong> ${latestLog.note}</div>`
                            : ''
                        }
                      </div>

                      <div class="card-actions job-card-actions">
                        <a href="/job/${job.id}" class="btn btn-primary btn-sm">
                          Open Job &amp; Chat
                        </a>
                        <button type="button" class="btn btn-secondary btn-sm" data-action="share-job" data-job-id="${job.id}">
                          ${isShared ? 'Share Links / Invite' : 'Share Job'}
                        </button>
                        <button type="button" class="btn btn-text btn-sm" data-action="delete-job" data-job-id="${job.id}">
                          Remove Locally
                        </button>
                      </div>
                    </article>
                  `
                })
                .join('')
        }
      </div>

      ${renderShareModalHtml()}
    `

    bindEvents()
  }

  function renderShareModalHtml() {
    if (!activeShareModalJobId) return ''
    const job = (localFirst.state.habits || []).find((h) => h.id === activeShareModalJobId)
    if (!job) return ''
    const links = localFirst.getShareLinks(job)
    return `
      <div class="share-modal-backdrop" data-testid="share-job-modal">
        <div class="card edit-card share-modal-card">
          <div class="card-title">
            <h2>Share Job: ${job.name}</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint">
              This job is encrypted client-side with <strong>AES-256-GCM</strong> (<code>ENC:...</code>) and signed with your device's <strong>ECDSA P-256</strong> private key before syncing to Firestore (<code>/share/${
                links ? links.docId : ''
              }</code>).
            </p>
            ${
              links
                ? `
              <label class="form-field">
                <span>Customer Tracking &amp; Chat Link (Read-Only Status + Encrypted Chat)</span>
                <div class="input-with-icon">
                  <input type="text" id="share-customer-url" readonly value="${links.customerUrl}" />
                  <button type="button" id="btn-copy-customer-url" class="btn btn-primary btn-sm">Copy</button>
                </div>
              </label>

              <label class="form-field">
                <span>Co-Mechanic / Editor Link</span>
                <div class="input-with-icon">
                  <input type="text" id="share-editor-url" readonly value="${links.editorUrl}" />
                  <button type="button" id="btn-copy-editor-url" class="btn btn-secondary btn-sm">Copy</button>
                </div>
              </label>

              <div class="form-row-2">
                <label class="form-field">
                  <span>Share Document ID</span>
                  <input type="text" readonly value="${links.docId}" />
                </label>
                <label class="form-field">
                  <span>AES-256-GCM Encryption Key</span>
                  <input type="text" readonly value="${links.password}" />
                </label>
              </div>

              <div class="invite-token-section">
                <button type="button" id="btn-generate-single-invite" class="btn btn-secondary btn-sm">
                  Generate Single-Use Co-Editor Invite Token
                </button>
                <div id="single-invite-output" class="panel-hint"></div>
              </div>
            `
                : '<p>Initializing encrypted share document...</p>'
            }
          </div>
          <div class="card-actions">
            <button type="button" id="btn-close-share-modal" class="btn btn-primary">Done</button>
          </div>
        </div>
      </div>
    `
  }

  function bindEvents() {
    const switchRoleBtn = wrapper.querySelector('#btn-switch-role')
    if (switchRoleBtn) {
      switchRoleBtn.addEventListener('click', () => {
        localFirst.setRole(null)
        render()
      })
    }

    const dismissBtn = wrapper.querySelector('#btn-dismiss-banner')
    if (dismissBtn) {
      dismissBtn.addEventListener('click', () => {
        statusBannerMsg = ''
        render()
      })
    }

    const toggleCreateBtn = wrapper.querySelector('#btn-toggle-create')
    if (toggleCreateBtn) {
      toggleCreateBtn.addEventListener('click', () => {
        showCreateForm = !showCreateForm
        showImportForm = false
        render()
      })
    }

    const toggleImportBtn = wrapper.querySelector('#btn-toggle-import')
    if (toggleImportBtn) {
      toggleImportBtn.addEventListener('click', () => {
        showImportForm = !showImportForm
        showCreateForm = false
        render()
      })
    }

    const cancelCreateBtn = wrapper.querySelector('#btn-cancel-create')
    if (cancelCreateBtn) {
      cancelCreateBtn.addEventListener('click', () => {
        showCreateForm = false
        render()
      })
    }

    const cancelImportBtn = wrapper.querySelector('#btn-cancel-import')
    if (cancelImportBtn) {
      cancelImportBtn.addEventListener('click', () => {
        showImportForm = false
        render()
      })
    }

    const confirmImportBtn = wrapper.querySelector('#btn-confirm-import')
    if (confirmImportBtn) {
      confirmImportBtn.addEventListener('click', () => {
        const linkVal = wrapper.querySelector('#import-share-link')?.value || ''
        const pwdVal = wrapper.querySelector('#import-share-pwd')?.value || ''
        importSharedLinkOrCode(linkVal, pwdVal)
      })
    }

    const saveJobBtn = wrapper.querySelector('#btn-save-job')
    if (saveJobBtn) {
      saveJobBtn.addEventListener('click', () => {
        const make = wrapper.querySelector('#new-bike-make')?.value.trim() || ''
        const model = wrapper.querySelector('#new-bike-model')?.value.trim() || ''
        const custName = wrapper.querySelector('#new-customer-name')?.value.trim() || ''
        const custPhone = wrapper.querySelector('#new-customer-phone')?.value.trim() || ''
        const custEmail = wrapper.querySelector('#new-customer-email')?.value.trim() || ''
        const color = wrapper.querySelector('#new-bike-color')?.value || '#33B679'
        const due = wrapper.querySelector('#new-job-due')?.value || localFirst.getTodayKey()
        const initialStatus = wrapper.querySelector('#new-job-status')?.value || 'Booked'
        const serviceTitle = wrapper.querySelector('#new-service-title')?.value.trim() || ''
        const servicePrice = parseFloat(wrapper.querySelector('#new-service-price')?.value || '0')
        const notes = wrapper.querySelector('#new-job-notes')?.value.trim() || ''

        const jobName =
          `${make} ${model}`.trim() || (custName ? `${custName}'s Bike` : 'Bike Repair Job')
        const todayKey = localFirst.getTodayKey()
        const services = serviceTitle
          ? [{ id: 'srv_' + Date.now(), title: serviceTitle, price: servicePrice || 0, num: 1 }]
          : []

        const newJob = {
          id: 'job_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 7),
          name: jobName,
          description: notes,
          category: 'Repair',
          colorTheme: color,
          theBike: { make, model, color },
          customer: { name: custName, phone: custPhone, email: custEmail },
          phone: custPhone,
          email: custEmail,
          services,
          due,
          status: initialStatus,
          createdAt: todayKey,
          updatedAt: Date.now(),
          logs: {
            [todayKey]: {
              count: 1,
              note: notes ? `[${initialStatus}] ${notes}` : `Status → ${initialStatus}`,
              status: initialStatus
            }
          }
        }

        localFirst.saveHabit(newJob)
        showCreateForm = false
        setBanner(`Saved job "${jobName}" locally!`, 'success')
      })
    }

    const searchInput = wrapper.querySelector('#jobs-search-input')
    if (searchInput) {
      searchInput.addEventListener('input', (e) => {
        searchQuery = e.target.value
        render()
        const refocused = wrapper.querySelector('#jobs-search-input')
        if (refocused) {
          refocused.focus()
          refocused.setSelectionRange(searchQuery.length, searchQuery.length)
        }
      })
    }

    wrapper.querySelectorAll('[data-status-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        statusFilter = btn.getAttribute('data-status-filter')
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="change-status"]').forEach((sel) => {
      sel.addEventListener('change', () => {
        const jobId = sel.getAttribute('data-job-id')
        localFirst.updateJobStatus(jobId, sel.value)
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="share-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jobId = btn.getAttribute('data-job-id')
        const job = (localFirst.state.habits || []).find((h) => h.id === jobId)
        if (!job) return
        if (!job.sharing || !job.sharing.enabled) {
          if (!job.sharing) job.sharing = {}
          job.sharing.enabled = true
          job.sharing.docId = job.sharing.docId || localFirst.generateShareDocId()
          job.sharing.collection = job.sharing.docId
          job.sharing.password = job.sharing.password || localFirst.generateRandomPassword(16)
          job.sharing.enableChat = true
          localFirst.saveState(true)
          localFirst.enableJobSharing(jobId).catch((err) => {
            console.warn('Offline or Firestore share upload warning:', err)
          })
        }
        activeShareModalJobId = jobId
        render()
      })
    })

    wrapper.querySelectorAll('[data-action="delete-job"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const jobId = btn.getAttribute('data-job-id')
        localFirst.deleteJob(jobId)
        render()
      })
    })

    const closeShareBtn = wrapper.querySelector('#btn-close-share-modal')
    if (closeShareBtn) {
      closeShareBtn.addEventListener('click', () => {
        activeShareModalJobId = null
        render()
      })
    }

    const copyCustomerBtn = wrapper.querySelector('#btn-copy-customer-url')
    if (copyCustomerBtn) {
      copyCustomerBtn.addEventListener('click', () => {
        const inp = wrapper.querySelector('#share-customer-url')
        if (inp && navigator.clipboard) {
          navigator.clipboard.writeText(inp.value)
        }
        copyCustomerBtn.textContent = 'Copied!'
      })
    }

    const copyEditorBtn = wrapper.querySelector('#btn-copy-editor-url')
    if (copyEditorBtn) {
      copyEditorBtn.addEventListener('click', () => {
        const inp = wrapper.querySelector('#share-editor-url')
        if (inp && navigator.clipboard) {
          navigator.clipboard.writeText(inp.value)
        }
        copyEditorBtn.textContent = 'Copied!'
      })
    }

    const genInviteBtn = wrapper.querySelector('#btn-generate-single-invite')
    if (genInviteBtn) {
      genInviteBtn.addEventListener('click', () => {
        const job = (localFirst.state.habits || []).find((h) => h.id === activeShareModalJobId)
        if (!job || !job.sharing) return
        const outEl = wrapper.querySelector('#single-invite-output')
        if (outEl) outEl.textContent = 'Generating signed single-use invite token...'
        localFirst.SyncTargets.Firestore.createShareInviteToken(
          job.sharing.docId,
          job.sharing.password
        )
          .then(({ url }) => {
            if (outEl) {
              outEl.innerHTML = `Single-use invite link: <code>${url}</code>`
            }
          })
          .catch((err) => {
            if (outEl) outEl.textContent = `Could not create cloud token: ${err.message}`
          })
      })
    }
  }

  handleUrlShareImport()
  render()

  const unsub = localFirst.subscribe(() => {
    if (!showCreateForm && !showImportForm && !activeShareModalJobId) {
      render()
    }
  })

  return () => {
    unsub()
  }
}
