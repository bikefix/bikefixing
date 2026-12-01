import localFirst from '../../localFirst.js'

export function renderShareModalHtml(activeShareModalJobId) {
  if (!activeShareModalJobId) return ''
  const job = (localFirst.state.jobs || []).find((h) => h.id === activeShareModalJobId)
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
            This job (and its linked bike history) is encrypted client-side with <strong>AES-256-GCM</strong> (<code>ENC:...</code>) and signed with your device's <strong>ECDSA P-256</strong> private key before syncing to Firestore (<code>/shared_jobs/${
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

export function bindShareModalEvents(wrapper, { getActiveShareModalJobId, onClose }) {
  const closeShareBtn = wrapper.querySelector('#btn-close-share-modal')
  if (closeShareBtn) {
    closeShareBtn.addEventListener('click', () => {
      onClose()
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
      const jobId = getActiveShareModalJobId()
      const job = (localFirst.state.jobs || []).find((h) => h.id === jobId)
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
