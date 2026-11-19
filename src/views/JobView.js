import localFirst, { STATUSES, getStatus } from '../localFirst.js'
import { renderRoleOnboarding } from './JobsView.js'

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

export function renderJobView(container, app, params = {}) {
  const jobId = params.id || ''
  const wrapper = document.createElement('div')
  wrapper.className = 'job-detail-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  let remoteChatMessages = []
  let unsubChat = null
  let statusBanner = ''

  function findJob() {
    return (localFirst.state.habits || []).find(
      (h) => h.id === jobId || (h.sharing && h.sharing.docId === jobId)
    )
  }

  function setupChatSubscription(job) {
    if (unsubChat) {
      unsubChat()
      unsubChat = null
    }
    if (job && job.sharing && job.sharing.enabled && job.sharing.docId) {
      unsubChat = localFirst.SyncTargets.Firestore.subscribeToSharedHabitMessages(
        job.sharing.docId,
        job.sharing.password,
        (msgs) => {
          remoteChatMessages = msgs || []
          renderChatList(job)
        }
      )
    }
  }

  function getCombinedMessages(job) {
    const localMsgs = Object.keys(job?.chat || {}).map((k) => {
      const item = job.chat[k]
      const ts = parseInt(k.split('-')[0], 10) || item.timestamp || 0
      return {
        msgId: k,
        text: item.txt || item.text || '',
        senderName: item.senderName || k.split('-')[1] || 'Local',
        senderRole: item.senderRole || '',
        timestamp: ts,
        verified: Boolean(item.verified)
      }
    })
    const map = new Map()
    ;[...localMsgs, ...remoteChatMessages].forEach((m) => {
      if (m && (m.text || m.txt)) {
        map.set(m.msgId || `${m.timestamp}_${m.text}`, m)
      }
    })
    return Array.from(map.values()).sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0))
  }

  function renderChatList(job) {
    const listEl = wrapper.querySelector('#job-chat-messages')
    if (!listEl || !job) return
    const msgs = getCombinedMessages(job)
    if (msgs.length === 0) {
      listEl.innerHTML = `<div class="panel-hint">No messages yet. Start a conversation below.</div>`
      return
    }
    listEl.innerHTML = msgs
      .map(
        (m) => `
        <div class="chat-msg-item ${m.senderRole === 'shop' ? 'chat-msg-shop' : 'chat-msg-customer'}">
          <div class="chat-msg-meta">
            <strong>${m.senderName || 'User'}</strong>
            ${m.verified ? '<span class="verified-sig-pill" title="ECDSA P-256 Verified">&#10003; Signed</span>' : ''}
            <span>${m.timestamp ? new Date(m.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ''}</span>
          </div>
          <div class="chat-msg-text">${(m.text || '').replace(/</g, '&lt;')}</div>
        </div>
      `
      )
      .join('')
  }

  function render() {
    if (!localFirst.hasRole()) {
      renderRoleOnboarding(wrapper, () => {
        render()
      })
      return
    }

    const job = findJob()
    if (!job) {
      wrapper.innerHTML = `
        <div class="card edit-card">
          <div class="card-title">
            <h2>Job Not Found Locally (${jobId})</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint">
              This job is not in your local storage yet. If a bike shop shared this job with you, enter the encryption key below to verify &amp; download it.
            </p>
            <label class="form-field">
              <span>Encryption Key for Shared Job <code>${jobId}</code></span>
              <input type="text" id="unlock-job-pwd" placeholder="Enter 16-character share key" />
            </label>
            ${statusBanner ? `<div class="status-banner status-banner-error">${statusBanner}</div>` : ''}
          </div>
          <div class="card-actions">
            <a href="/jobs" class="btn btn-secondary">Back to Jobs</a>
            <button type="button" id="btn-download-job" class="btn btn-primary">Verify &amp; Download Job</button>
          </div>
        </div>
      `
      const dlBtn = wrapper.querySelector('#btn-download-job')
      if (dlBtn) {
        dlBtn.addEventListener('click', () => {
          const pwd = wrapper.querySelector('#unlock-job-pwd')?.value.trim() || ''
          if (!pwd) return
          localFirst.SyncTargets.Firestore.downloadPerHabitBackup(jobId, pwd, {
            readOnly: localFirst.state.role === 'customer'
          })
            .then((decryptedJob) => {
              if (!decryptedJob) throw new Error('Job not found')
              return localFirst.saveHabit(decryptedJob).then(() => {
                localFirst.SyncTargets.Firestore.startPerHabitLiveSync(decryptedJob)
                render()
              })
            })
            .catch((err) => {
              statusBanner = err.message || 'Failed to download shared job'
              render()
            })
        })
      }
      return
    }

    const st = getStatus(job)
    const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
    const isShared = Boolean(job.sharing && job.sharing.enabled)
    const links = localFirst.getShareLinks(job)
    const bikeColor = job.colorTheme || job.theBike?.color || '#33B679'
    const logDates = Object.keys(job.logs || {}).sort().reverse()

    wrapper.innerHTML = `
      <div class="job-detail-nav">
        <a href="/jobs" class="btn btn-secondary btn-sm">&larr; Back to Jobs</a>
        <span class="role-badge">
          ${localFirst.state.role === 'shop' ? '&#128295; Bike Shop' : '&#128690; Customer'}
        </span>
      </div>

      ${statusBanner ? `<div class="status-banner status-banner-info">${statusBanner}</div>` : ''}

      <div class="card edit-card" style="border-top: 5px solid ${bikeColor};">
        <div class="card-title job-detail-header">
          <div>
            <h2>${job.name}</h2>
            <div class="job-detail-sub">
              ${job.customer?.name ? `<span><strong>Customer:</strong> ${job.customer.name}</span>` : ''}
              ${job.phone || job.customer?.phone ? `<span><strong>Phone:</strong> ${job.phone || job.customer.phone}</span>` : ''}
              ${job.due ? `<span><strong>Due:</strong> ${job.due}</span>` : ''}
            </div>
          </div>
          <div>
            <span class="status-pill status-${st}" data-testid="job-current-status">${st}</span>
          </div>
        </div>

        <div class="card-text">
          ${job.description ? `<p class="job-desc">${job.description}</p>` : ''}

          <div class="status-pipeline">
            ${STATUSES.map(
              (s) => `
                <button
                  type="button"
                  class="status-step-btn ${s === st ? 'active' : ''} ${job[s] ? 'completed' : ''}"
                  data-status-step="${s}"
                  ${isReadOnly ? 'disabled' : ''}
                >
                  ${s}
                </button>
              `
            ).join('')}
          </div>

          <h3>Services &amp; Parts (${calcPrice(job.services, app)})</h3>
          <div class="services-list">
            ${
              (job.services || []).length === 0
                ? '<p class="panel-hint">No services listed yet.</p>'
                : `<table class="services-table">
                    <thead>
                      <tr>
                        <th>Service / Part</th>
                        <th>Qty</th>
                        <th>Price</th>
                        ${!isReadOnly ? '<th></th>' : ''}
                      </tr>
                    </thead>
                    <tbody>
                      ${(job.services || [])
                        .map(
                          (srv, idx) => `
                          <tr>
                            <td>${srv.title}</td>
                            <td>${srv.num || 1}</td>
                            <td>${formatMoney(srv.price, app)}</td>
                            ${
                              !isReadOnly
                                ? `<td><button type="button" class="btn btn-text btn-sm" data-remove-service="${idx}">&times;</button></td>`
                                : ''
                            }
                          </tr>
                        `
                        )
                        .join('')}
                    </tbody>
                  </table>`
            }
          </div>

          ${
            !isReadOnly
              ? `
            <div class="add-service-row form-row-3">
              <input type="text" id="add-srv-title" placeholder="Add service or part..." />
              <input type="number" id="add-srv-price" placeholder="Price (£)" step="0.01" min="0" />
              <button type="button" id="btn-add-service" class="btn btn-secondary btn-sm">+ Add Item</button>
            </div>
          `
              : ''
          }
        </div>
      </div>

      <div class="card edit-card">
        <div class="card-title">
          <h3>Activity &amp; Workshop Logs</h3>
        </div>
        <div class="card-text">
          <div class="add-log-row">
            <input type="text" id="new-log-note" placeholder="Add a progress note for today (${localFirst.getTodayKey()})..." />
            <button type="button" id="btn-add-log" class="btn btn-primary btn-sm">Save Log</button>
          </div>
          <div class="job-logs-list">
            ${
              logDates.length === 0
                ? '<p class="panel-hint">No logs recorded yet.</p>'
                : logDates
                    .map((d) => {
                      const entry = job.logs[d]
                      return `
                        <div class="job-log-item">
                          <strong>${d}</strong>
                          ${entry.status ? `<span class="status-pill">${entry.status}</span>` : ''}
                          <span>${entry.note || `Logged (${entry.count || 1})`}</span>
                        </div>
                      `
                    })
                    .join('')
            }
          </div>
        </div>
      </div>

      <div class="card edit-card">
        <div class="card-title">
          <h3>Job Chat ${isShared ? '(&#128274; E2EE + ECDSA Signed)' : '(Local)'}</h3>
        </div>
        <div class="card-text">
          <div id="job-chat-messages" class="job-chat-messages"></div>
          <div class="chat-input-row">
            <input type="text" id="chat-msg-input" placeholder="Write a message about this bike..." />
            <button type="button" id="btn-send-chat" class="btn btn-primary btn-sm">Send</button>
          </div>
        </div>
      </div>

      <div class="card edit-card">
        <div class="card-title">
          <h3>Shared Job Sync (Habitual Zero-Knowledge E2EE)</h3>
        </div>
        <div class="card-text">
          ${
            isShared && links
              ? `
            <p class="panel-hint">
              &#128274; Syncing via <code>/share/${links.docId}</code> with <strong>AES-256-GCM</strong> encryption and <strong>ECDSA P-256</strong> digital signatures.
            </p>
            <label class="form-field">
              <span>Customer Tracking &amp; Chat Link</span>
              <input type="text" readonly value="${links.customerUrl}" />
            </label>
            <label class="form-field">
              <span>Co-Editor Link</span>
              <input type="text" readonly value="${links.editorUrl}" />
            </label>
          `
              : `
            <p class="panel-hint">
              This job currently lives <strong>100% locally on your device</strong>. Enable sharing to generate an encrypted link for the customer or another mechanic.
            </p>
            <button type="button" id="btn-enable-job-share" class="btn btn-primary btn-sm">
              Enable Encrypted Job Sharing
            </button>
          `
          }
        </div>
      </div>
    `

    renderChatList(job)
    bindDetailEvents(job)
  }

  function bindDetailEvents(job) {
    wrapper.querySelectorAll('[data-status-step]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (job.sharing && job.sharing.readOnly) return
        const nextSt = btn.getAttribute('data-status-step')
        localFirst.updateJobStatus(job.id, nextSt)
        render()
      })
    })

    const addSrvBtn = wrapper.querySelector('#btn-add-service')
    if (addSrvBtn) {
      addSrvBtn.addEventListener('click', () => {
        const title = wrapper.querySelector('#add-srv-title')?.value.trim() || ''
        const price = parseFloat(wrapper.querySelector('#add-srv-price')?.value || '0')
        if (!title) return
        if (!Array.isArray(job.services)) job.services = []
        job.services.push({ id: 'srv_' + Date.now(), title, price: price || 0, num: 1 })
        localFirst.saveHabit(job)
        render()
      })
    }

    wrapper.querySelectorAll('[data-remove-service]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = parseInt(btn.getAttribute('data-remove-service'), 10)
        if (Array.isArray(job.services)) {
          job.services.splice(idx, 1)
          localFirst.saveHabit(job)
          render()
        }
      })
    })

    const addLogBtn = wrapper.querySelector('#btn-add-log')
    if (addLogBtn) {
      addLogBtn.addEventListener('click', () => {
        const note = wrapper.querySelector('#new-log-note')?.value.trim() || ''
        if (!note) return
        const today = localFirst.getTodayKey()
        const curr = (job.logs && job.logs[today]) || { count: 0, note: '' }
        const combinedNote = curr.note ? `${curr.note} | ${note}` : note
        localFirst.saveLog(job.id, today, (curr.count || 0) + 1, combinedNote, false, getStatus(job))
        render()
      })
    }

    const sendChatBtn = wrapper.querySelector('#btn-send-chat')
    if (sendChatBtn) {
      sendChatBtn.addEventListener('click', () => {
        const inp = wrapper.querySelector('#chat-msg-input')
        const txt = inp?.value.trim() || ''
        if (!txt) return
        inp.value = ''

        const senderName =
          localFirst.state.profile?.displayName ||
          (localFirst.state.role === 'shop' ? 'Bike Shop' : 'Customer')
        const now = Date.now()
        const key = `${now}-${senderName}`
        if (!job.chat) job.chat = {}
        job.chat[key] = {
          txt,
          senderName,
          senderRole: localFirst.state.role || 'customer',
          timestamp: now
        }
        localFirst.saveHabit(job)

        if (job.sharing && job.sharing.enabled && job.sharing.docId) {
          localFirst.SyncTargets.Firestore.sendSharedHabitMessage(
            job.sharing.docId,
            txt,
            senderName,
            job.sharing.password
          ).catch((err) => {
            console.warn('Encrypted chat cloud send fallback (saved locally):', err)
          })
        }
        renderChatList(job)
      })
    }

    const enableShareBtn = wrapper.querySelector('#btn-enable-job-share')
    if (enableShareBtn) {
      enableShareBtn.addEventListener('click', () => {
        if (!job.sharing) job.sharing = {}
        job.sharing.enabled = true
        job.sharing.docId = job.sharing.docId || localFirst.generateShareDocId()
        job.sharing.collection = job.sharing.docId
        job.sharing.password = job.sharing.password || localFirst.generateRandomPassword(16)
        job.sharing.enableChat = true
        localFirst.saveState(true)
        localFirst.enableJobSharing(job.id).catch(() => {})
        setupChatSubscription(job)
        render()
      })
    }
  }

  const initialJob = findJob()
  if (initialJob) {
    setupChatSubscription(initialJob)
  }
  render()

  const unsubState = localFirst.subscribe(() => {
    render()
  })

  return () => {
    unsubState()
    if (unsubChat) unsubChat()
  }
}
