import localFirst, { STATUSES, getStatus, getJobPricingBreakdown } from '../localFirst.js'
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
        <div class="chat-msg-item ${m.senderRole === 'shop' || m.senderRole === 'mechanic' ? 'chat-msg-shop' : 'chat-msg-customer'}">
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

    const role = localFirst.state.role
    const roleLabel =
      role === 'shop'
        ? '&#128295; Bike Shop Owner'
        : role === 'mechanic'
          ? '&#128736; Mechanic'
          : role === 'receptionist'
            ? '&#128203; Receptionist'
            : '&#128690; Customer'
    const st = getStatus(job)
    const isReadOnly = Boolean(job.sharing && job.sharing.readOnly)
    const isShared = Boolean(job.sharing && job.sharing.enabled)
    const links = localFirst.getShareLinks(job)
    const linkedBike = job.bike ? localFirst.getBike(job.bike) : null
    const bikeColor = linkedBike?.color || job.colorTheme || job.theBike?.color || '#33B679'
    const bikeFullHistory = linkedBike ? localFirst.getBikeFullHistory(linkedBike.id) : []
    const partsCatalogue = localFirst.getPartsCatalogue(job.shopId)
    const pricing = getJobPricingBreakdown(job.services)
    const logDates = Object.keys(job.logs || {}).sort().reverse()

    wrapper.innerHTML = `
      <div class="job-detail-nav">
        <a href="/jobs" class="btn btn-secondary btn-sm">&larr; Back to Jobs</a>
        <span class="role-badge">${roleLabel}</span>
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

          <h3>Parts &amp; Labour (${calcPrice(job.services, app)})</h3>
          <div class="job-meta-row" style="margin-bottom: 10px;">
            <span><strong>Parts Total:</strong> <span data-testid="job-parts-total">${formatMoney(pricing.partsTotal, app)}</span></span>
            <span><strong>Labour Total:</strong> <span data-testid="job-labour-total">${formatMoney(pricing.labourTotal, app)}</span></span>
            <span><strong>Overall Total:</strong> <span data-testid="job-overall-total">${calcPrice(job.services, app)}</span></span>
          </div>

          <div class="services-list">
            ${
              (job.services || []).length === 0
                ? '<p class="panel-hint">No parts or labour added to this job yet.</p>'
                : `<table class="services-table">
                    <thead>
                      <tr>
                        <th>Item / Description</th>
                        <th>Type</th>
                        <th>Qty / Hrs</th>
                        <th>Part</th>
                        <th>Labour</th>
                        <th>Line Total</th>
                        ${!isReadOnly ? '<th></th>' : ''}
                      </tr>
                    </thead>
                    <tbody>
                      ${(job.services || [])
                        .map((srv, idx) => {
                          const qty = +(srv.num || 1)
                          const isLab = srv.type === 'labour'
                          const partUnit = isLab
                            ? 0
                            : srv.itemPrice !== undefined
                              ? +srv.itemPrice
                              : +(srv.price || 0)
                          const labUnit = isLab
                            ? +(srv.price ?? srv.labourPrice ?? 0)
                            : +(srv.labourPrice || 0)
                          const lineTotal = +(srv.price || partUnit + labUnit) * qty
                          return `
                            <tr>
                              <td>${srv.title}</td>
                              <td><span class="local-badge">${srv.type || 'service'}</span></td>
                              <td>${qty}</td>
                              <td>${formatMoney(partUnit * qty, app)}</td>
                              <td>${formatMoney(labUnit * qty, app)}</td>
                              <td>${formatMoney(lineTotal, app)}</td>
                              ${
                                !isReadOnly
                                  ? `<td><button type="button" class="btn btn-text btn-sm" data-remove-service="${idx}">&times;</button></td>`
                                  : ''
                              }
                            </tr>
                          `
                        })
                        .join('')}
                    </tbody>
                  </table>`
            }
          </div>

          ${
            !isReadOnly
              ? `
            <div class="bike-history-drawer">
              <h4>Add Part from Parts Catalogue</h4>
              <div class="form-row-3 add-bike-history-form">
                <select id="detail-catalogue-part-select" class="form-select" data-testid="detail-catalogue-part-select">
                  <option value="">-- Select Part from Catalogue --</option>
                  ${partsCatalogue
                    .map(
                      (p) =>
                        `<option value="${p.id}">${p.title} (Part ${formatMoney(p.itemPrice, app)} + Labour ${formatMoney(p.labourPrice, app)})</option>`
                    )
                    .join('')}
                </select>
                <input type="number" id="detail-catalogue-part-qty" value="1" min="1" step="1" placeholder="Qty" />
                <button type="button" id="btn-detail-add-catalogue-part" class="btn btn-secondary btn-sm" data-testid="btn-detail-add-catalogue-part">
                  + Add Catalogue Part
                </button>
              </div>

              <h4 style="margin-top: 14px;">Add Custom Part</h4>
              <div class="form-row-3 add-bike-history-form">
                <input type="text" id="add-part-title" placeholder="Part name..." />
                <input type="number" id="add-part-item-price" placeholder="Part Price (£)" step="0.01" min="0" />
                <input type="number" id="add-part-labour-price" placeholder="Fitting Labour (£)" step="0.01" min="0" value="0" />
              </div>
              <div class="card-actions" style="padding-top: 6px;">
                <button type="button" id="btn-add-custom-part" class="btn btn-secondary btn-sm" data-testid="btn-add-custom-part">
                  + Add Custom Part
                </button>
              </div>

              <h4 style="margin-top: 14px;">Add Workshop Labour</h4>
              <div class="form-row-3 add-bike-history-form">
                <input type="text" id="add-labour-title" placeholder="Labour description (e.g. Wheel Truing)" value="Workshop Labour" />
                <input type="number" id="add-labour-hours" placeholder="Hours / Qty" step="0.25" min="0.25" value="1" />
                <input type="number" id="add-labour-rate" placeholder="Rate / Price (£)" step="0.5" min="0" value="40" />
              </div>
              <div class="card-actions" style="padding-top: 6px;">
                <button type="button" id="btn-add-labour" class="btn btn-secondary btn-sm" data-testid="btn-add-labour">
                  + Add Labour
                </button>
              </div>
            </div>
          `
              : ''
          }
        </div>
      </div>

      ${
        linkedBike
          ? `
        <div class="card edit-card" data-testid="job-bike-history-card">
          <div class="card-title job-card-header">
            <div>
              <h3>&#128690; Bike History: ${linkedBike.make || ''} ${linkedBike.model || ''}</h3>
              <span class="panel-hint">
                This bike is saved separately from the job so it can be reused and track all past maintenance &amp; jobs done.
              </span>
            </div>
            <span class="local-badge">${bikeFullHistory.length} History Record${bikeFullHistory.length === 1 ? '' : 's'}</span>
          </div>
          <div class="card-text">
            <div class="form-row-3 add-bike-history-form">
              <input type="date" id="job-bh-date" value="${localFirst.getTodayKey()}" />
              <input type="text" id="job-bh-title" placeholder="Add past job or maintenance done (e.g. Replaced chain)..." />
              <input type="text" id="job-bh-notes" placeholder="Notes / Shop / Cost (optional)" />
            </div>
            <div class="card-actions" style="padding-top: 6px; margin-bottom: 12px;">
              <button type="button" id="btn-job-add-bike-history" class="btn btn-secondary btn-sm" data-testid="btn-job-add-bike-history">
                + Add to Bike History
              </button>
            </div>

            <div class="job-logs-list" data-testid="job-bike-history-list">
              ${
                bikeFullHistory.length === 0
                  ? '<p class="panel-hint">No bike history entries yet.</p>'
                  : bikeFullHistory
                      .map(
                        (h) => `
                        <div class="job-log-item">
                          <div class="chat-msg-meta">
                            <strong>${h.date || ''}</strong>
                            <span class="local-badge">${h.type === 'job' ? `Workshop Job (${h.status})` : h.addedBy || 'Bike History'}</span>
                            ${h.cost ? `<span>${formatMoney(h.cost, app)}</span>` : ''}
                          </div>
                          <div><strong>${h.title}</strong>${h.notes ? ` — ${h.notes}` : ''}</div>
                        </div>
                      `
                      )
                      .join('')
              }
            </div>
          </div>
        </div>
      `
          : ''
      }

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

    const addCatPartBtn = wrapper.querySelector('#btn-detail-add-catalogue-part')
    if (addCatPartBtn) {
      addCatPartBtn.addEventListener('click', () => {
        const partId = wrapper.querySelector('#detail-catalogue-part-select')?.value || ''
        const qty = parseInt(
          wrapper.querySelector('#detail-catalogue-part-qty')?.value || '1',
          10
        )
        if (!partId) return
        localFirst.addJobPart(job.id, { partId, num: qty }).then(() => {
          render()
        })
      })
    }

    const addCustomPartBtn = wrapper.querySelector('#btn-add-custom-part')
    if (addCustomPartBtn) {
      addCustomPartBtn.addEventListener('click', () => {
        const title = wrapper.querySelector('#add-part-title')?.value.trim() || ''
        const itemPrice = parseFloat(
          wrapper.querySelector('#add-part-item-price')?.value || '0'
        )
        const labourPrice = parseFloat(
          wrapper.querySelector('#add-part-labour-price')?.value || '0'
        )
        if (!title) return
        localFirst.addJobPart(job.id, { title, itemPrice, labourPrice, num: 1 }).then(() => {
          render()
        })
      })
    }

    const addLabourBtn = wrapper.querySelector('#btn-add-labour')
    if (addLabourBtn) {
      addLabourBtn.addEventListener('click', () => {
        const title =
          wrapper.querySelector('#add-labour-title')?.value.trim() || 'Workshop Labour'
        const hours = parseFloat(wrapper.querySelector('#add-labour-hours')?.value || '1')
        const rate = parseFloat(wrapper.querySelector('#add-labour-rate')?.value || '0')
        if (!title) return
        localFirst.addJobLabour(job.id, { title, hours, rate }).then(() => {
          render()
        })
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

    const addBikeHistBtn = wrapper.querySelector('#btn-job-add-bike-history')
    if (addBikeHistBtn && job.bike) {
      addBikeHistBtn.addEventListener('click', () => {
        const date = wrapper.querySelector('#job-bh-date')?.value || localFirst.getTodayKey()
        const title = wrapper.querySelector('#job-bh-title')?.value.trim() || ''
        const notes = wrapper.querySelector('#job-bh-notes')?.value.trim() || ''
        if (!title) return
        localFirst.addBikeHistoryEntry(job.bike, { date, title, notes }).then(() => {
          render()
        })
      })
    }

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
          (localFirst.state.role === 'shop'
            ? 'Bike Shop'
            : localFirst.state.role === 'mechanic'
              ? 'Mechanic'
              : localFirst.state.role === 'receptionist'
                ? 'Receptionist'
                : 'Customer')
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

  const unsubState = localFirst.subscribe((detail) => {
    if (detail && detail.type === 'job_message_notification' && detail.notification) {
      const n = detail.notification
      const currJob = findJob()
      if (
        currJob &&
        (n.jobId === currJob.id ||
          (currJob.sharing && n.docId && currJob.sharing.docId === n.docId))
      ) {
        statusBanner = `New message from ${n.senderName}: ${n.text}`
      }
    }
    render()
  })

  return () => {
    unsubState()
    if (unsubChat) unsubChat()
  }
}
