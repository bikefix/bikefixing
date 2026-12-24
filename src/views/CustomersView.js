import localFirst from '../localFirst.js'
import { renderRoleOnboarding } from './RoleOnboarding.js'
import {
  buildCustomerIndex,
  renderCustomersPanelHtml,
  bindCustomersPanelEvents
} from './jobs/CustomersPanel.js'
import {
  escapeHtml,
  syncAppUser,
  navigateApp,
  createBackgroundRenderGuard
} from './viewUtils.js'

export function renderCustomersView(container, app) {
  const wrapper = document.createElement('div')
  wrapper.className = 'customers-view'
  container.appendChild(wrapper)

  localFirst.loadState()

  const initialQuery =
    app?.route?.query ||
    (typeof window !== 'undefined' && window.location
      ? Object.fromEntries(new URLSearchParams(window.location.search))
      : {})
  const initialEditCustomerId = (initialQuery.edit || '').trim()
  const initialEditCustomer = initialEditCustomerId
    ? localFirst.getCustomer?.(initialEditCustomerId) ||
      localFirst.getCustomers().find((c) => c && c.id === initialEditCustomerId) ||
      null
    : null
  let customerSearchQuery = initialEditCustomer
    ? initialEditCustomer.name || initialEditCustomer.phone || initialEditCustomer.email || ''
    : ''
  let customerDrillPath = []
  let showAddCustomerForm = false
  let editingCustomerId = initialEditCustomer ? initialEditCustomer.id : null
  let expandedCustomerId = null
  let showRoleSwitcher = false
  let statusBannerMsg = ''
  let statusBannerType = 'info'
  let cachedCustomers = []
  let cachedCustomerIndex = null
  let lastRenderSignature = ''

  function buildRenderSignature() {
    const role = localFirst.state?.role || ''
    const displayName = localFirst.state?.profile?.displayName || ''
    const customers = localFirst.getCustomers()
    const bikes = localFirst.state?.bikes || []
    const jobs = localFirst.state?.jobs || []
    return JSON.stringify({
      role,
      displayName,
      customers,
      bikes: bikes.map((b) => [
        b.id,
        b.customerId,
        b.make,
        b.model,
        b.color,
        b.frameNumber,
        b.updatedAt
      ]),
      jobs: jobs.map((j) => [j.id, j.customerId, j.bike, j.name, j.status, j.updatedAt])
    })
  }

  function setBanner(msg, type = 'info') {
    statusBannerMsg = msg
    statusBannerType = type
    render()
  }

  function render() {
    bgRenderGuard.clearPending()
    lastRenderSignature = buildRenderSignature()
    if (!localFirst.hasRole() || showRoleSwitcher) {
      renderRoleOnboarding(
        wrapper,
        () => {
          showRoleSwitcher = false
          syncAppUser(app, localFirst)
          render()
        },
        {
          canCancel: localFirst.hasRole(),
          onCancel: () => {
            showRoleSwitcher = false
            render()
          }
        }
      )
      return
    }

    const role = localFirst.state.role
    const canManage = localFirst.canManageCustomers(role)

    if (!canManage) {
      wrapper.innerHTML = `
        <div class="card edit-card jobs-panel" data-testid="route-role-notice">
          <div class="card-title">
            <h2>Customers Directory (Workshop Only)</h2>
          </div>
          <div class="card-text">
            <p class="panel-hint" style="margin-top: 0;">
              Only Workshop mode can view customer records or import CSVs.
            </p>
            <div class="role-toggle-row">
              <button type="button" class="btn btn-primary btn-sm" data-action="open-role-switcher">
                Switch Role
              </button>
              <a href="/jobs" class="btn btn-secondary btn-sm" data-history-back>Back to Jobs</a>
            </div>
          </div>
        </div>
      `
      bindCommonEvents()
      return
    }

    const allCustomers = localFirst.getCustomers()
    const allBikes = localFirst.state.bikes || []
    const allJobs = localFirst.state.jobs || []
    cachedCustomers = allCustomers
    cachedCustomerIndex = buildCustomerIndex(allCustomers, allBikes, allJobs)
    const totalLinkedBikes = allBikes.length
    const totalJobs = allJobs.length

    wrapper.innerHTML = `
      <div class="jobs-header card" data-testid="customers-page-header">
        <div class="jobs-header-top">
          <div>
            <h1 class="jobs-title">Customers</h1>
          </div>
        </div>

        ${
          statusBannerMsg
            ? `<div class="status-banner status-banner-${statusBannerType}" data-testid="status-banner" style="margin-top: 10px;">
                <span>${escapeHtml(statusBannerMsg)}</span>
                <button type="button" id="btn-dismiss-banner" class="btn btn-text btn-sm">&times;</button>
              </div>`
            : ''
        }
      </div>

      ${renderCustomersPanelHtml({
        customers: allCustomers,
        customerSearchQuery,
        showAddCustomerForm,
        editingCustomerId,
        expandedCustomerId,
        customerDrillPath,
        customerIndex: cachedCustomerIndex,
        totalLinkedBikes,
        totalJobs
      })}
    `

    bindCommonEvents()
    bindCustomersPanelEvents(wrapper, {
      getCustomers: () => cachedCustomers,
      getCustomerIndex: () => cachedCustomerIndex,
      getCustomerSearchQuery: () => customerSearchQuery,
      setCustomerSearchQuery: (q) => {
        customerSearchQuery = q
      },
      getCustomerDrillPath: () => customerDrillPath,
      setCustomerDrillPath: (val) => {
        customerDrillPath = Array.isArray(val) ? val : []
      },
      getShowAddCustomerForm: () => showAddCustomerForm,
      setShowAddCustomerForm: (val) => {
        showAddCustomerForm = Boolean(val)
      },
      getEditingCustomerId: () => editingCustomerId,
      setEditingCustomerId: (id) => {
        editingCustomerId = id
      },
      getExpandedCustomerId: () => expandedCustomerId,
      setExpandedCustomerId: (id) => {
        expandedCustomerId = id
      },
      onBookInForCustomer: (customerId, bikeId = '') => {
        const custBikes =
          cachedCustomerIndex?.bikesByCustomerId.get(customerId) ||
          localFirst.getBikesForCustomer(customerId)
        const resolvedBikeId = bikeId || (custBikes.length === 1 ? custBikes[0].id : '')
        const qs = new URLSearchParams()
        qs.set('customer', customerId)
        if (resolvedBikeId) qs.set('bike', resolvedBikeId)
        const targetUrl = `/jobs/new?${qs.toString()}`
        navigateApp(app, targetUrl)
      },
      setBanner,
      render
    })
  }

  function bindCommonEvents() {
    wrapper.querySelectorAll('[data-action="open-role-switcher"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        showRoleSwitcher = true
        render()
      })
    })
    wrapper.querySelector('#btn-dismiss-banner')?.addEventListener('click', () => {
      statusBannerMsg = ''
      render()
    })
  }

  const syncBackgroundRender = () => {
    const isEditing =
      showRoleSwitcher ||
      showAddCustomerForm ||
      Boolean(editingCustomerId) ||
      Boolean(customerSearchQuery.trim())
    if (!isEditing) {
      const nextSignature = buildRenderSignature()
      if (nextSignature !== lastRenderSignature) {
        render()
      }
    }
  }
  const bgRenderGuard = createBackgroundRenderGuard(wrapper, syncBackgroundRender)

  render()

  const unsub = localFirst.subscribe(() => {
    if (!wrapper.isConnected) {
      unsub()
      return
    }
    bgRenderGuard.schedule()
  })

  return () => {
    unsub()
    bgRenderGuard.destroy()
  }
}
