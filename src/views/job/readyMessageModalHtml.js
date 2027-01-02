import { escapeHtml } from '../viewUtils.js'
import { t } from '../../i18n/index.js'

export function renderReadyMessageModalHtml({ job, defaultMessage, currentMessage }) {
  const defaultFallback = defaultMessage || t('job.ready_default_msg')
  const initial = currentMessage || defaultFallback
  return `
    <div class="card edit-card ready-message-modal" data-testid="ready-message-modal">
      <div class="card-title">
        <h3>&#128690; ${escapeHtml(t('job.ready_modal_title', { jobName: job.name }))}</h3>
      </div>
      <div class="card-text">
        <p class="panel-hint" style="margin: 0 0 8px;">
          ${escapeHtml(t('job.ready_modal_hint'))}
        </p>
        <label class="form-field" style="margin: 0;">
          <span>${escapeHtml(t('job.ready_message_label'))}</span>
          <textarea
            id="ready-message-input"
            data-testid="ready-message-input"
            rows="3"
            style="width: 100%;">${escapeHtml(initial)}</textarea>
        </label>
        <div class="panel-hint" style="margin: 6px 0 0; font-size: 0.82rem; color: var(--text-secondary);">
          ${escapeHtml(t('job.ready_leave_blank'))} <strong>${escapeHtml(defaultFallback)}</strong>
        </div>
      </div>
      <div class="card-actions" style="justify-content: flex-end; gap: 8px;">
        <button type="button" id="btn-ready-message-cancel" data-testid="btn-ready-message-cancel" class="btn btn-secondary btn-sm">${escapeHtml(t('common.cancel'))}</button>
        <button type="button" id="btn-ready-message-confirm" data-testid="btn-ready-message-confirm" class="btn btn-primary btn-sm">${escapeHtml(t('job.ready_confirm_btn'))}</button>
      </div>
    </div>
  `
}
