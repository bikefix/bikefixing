import { t } from '../i18n/index.js'
import { escapeAttr } from '../views/viewUtils.js'

export function renderAppShellHtml() {
  return `      <div class="app-shell">
        <main class="app-main">
          <div class="app-container">
            <header class="app-header" data-testid="app-header">
              <a href="/" class="logo">
                <img alt="bikefix logo" class="logo" src="/bikefix.png" width="300" height="125" />
              </a>
              <nav class="app-nav no-print">
                <a
                  href="/jobs"
                  class="btn btn-secondary btn-sm app-nav-back-btn"
                  data-testid="nav-back-btn"
                  data-history-back
                  aria-label="${escapeAttr(t('common.back'))}"
                  title="${escapeAttr(t('common.back'))}"
                  hidden
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">
                    <path d="M19 12H5M12 19l-7-7 7-7"></path>
                  </svg>
                </a>
                <div
                  class="status-nav-icons"
                  data-testid="staff-status-icons"
                  role="group"
                  aria-label="${escapeAttr(t('nav.job_status_categories'))}"
                  hidden
                ></div>
                <a
                  href="/jobs"
                  class="btn btn-secondary btn-sm"
                  data-testid="nav-jobs-icon"
                  aria-label="${escapeAttr(t('nav.open_bikefix_jobs'))}"
                  title="${escapeAttr(t('nav.open_bikefix'))}"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">
                    <circle cx="5.5" cy="16.5" r="3.5"></circle>
                    <circle cx="18.5" cy="16.5" r="3.5"></circle>
                    <path d="M5.5 16.5h6l4-6h-6zM11.5 16.5L9 9M7.5 9h3M18.5 16.5L14 7.5h2.5"></path>
                  </svg>
                </a>
                <a
                  href="/map"
                  class="btn btn-secondary btn-sm"
                  data-testid="nav-map-icon"
                  aria-label="${escapeAttr(t('nav.open_map'))}"
                  title="${escapeAttr(t('nav.open_map'))}"
                >
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">
                    <polygon points="1 6 1 22 8 18 16 22 23 18 23 2 16 6 8 2 1 6"></polygon>
                    <line x1="8" y1="2" x2="8" y2="18"></line>
                    <line x1="16" y1="6" x2="16" y2="22"></line>
                  </svg>
                </a>
                <button
                  type="button"
                  class="btn btn-secondary btn-sm nav-arrow-btn"
                  data-testid="nav-arrow-icon"
                  aria-label="${escapeAttr(t('nav.open_navigation_arrow'))}"
                  title="${escapeAttr(t('nav.open_navigation_arrow'))}"
                  hidden
                >
                  <svg class="nav-arrow-icon-svg" viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true" style="display:block;">
                    <path d="M12 2L4.5 20.29l.71.71L12 18l6.79 3 .71-.71z"></path>
                  </svg>
                </button>
                <a
                  href="/chat"
                  class="btn btn-secondary btn-sm status-nav-icon-link"
                  data-testid="nav-chat-icon"
                  aria-label="${escapeAttr(t('nav.open_chat'))}"
                  title="${escapeAttr(t('nav.open_chat'))}"
                  style="display: none;"
                >
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">
                    <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"></path>
                  </svg>
                  <span
                    class="status-nav-badge"
                    data-testid="nav-chat-unread-badge"
                    aria-hidden="true"
                    hidden
                  ></span>
                </a>
                <a
                  href="/jobs/new"
                  id="btn-toggle-create"
                  class="btn btn-sm app-nav-add-job-btn"
                  data-testid="btn-new-job"
                  aria-label="${escapeAttr(t('nav.add_job'))}"
                  title="${escapeAttr(t('nav.add_job'))}"
                >
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">
                    <path d="M12 5v14M5 12h14"></path>
                  </svg>
                </a>
                <div class="context-nav" data-testid="context-navigation" hidden>
                  <button
                    type="button"
                    class="btn btn-secondary btn-sm context-nav-toggle"
                    data-testid="nav-more-icon"
                    aria-label="${escapeAttr(t('nav.more_navigation'))}"
                    aria-haspopup="true"
                    aria-expanded="false"
                    aria-controls="nav-more-menu"
                    title="${escapeAttr(t('common.more'))}"
                  >
                    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" aria-hidden="true" style="display:block;">
                      <circle cx="12" cy="5" r="1.8"></circle>
                      <circle cx="12" cy="12" r="1.8"></circle>
                      <circle cx="12" cy="19" r="1.8"></circle>
                    </svg>
                    <span
                      class="status-nav-badge"
                      data-testid="nav-more-unread-badge"
                      aria-hidden="true"
                      hidden
                    ></span>
                  </button>
                  <div
                    class="context-nav-menu"
                    id="nav-more-menu"
                    data-testid="nav-more-menu"
                    role="menu"
                    hidden
                  ></div>
                </div>
              </nav>
            </header>
            <div id="router-outlet"></div>
          </div>
        </main>
      </div>
    `
}
