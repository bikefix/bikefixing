import { DEFAULT_CURRENCY, formatCurrency } from '../core/currency.js'

export const gbpFormatter = {
  format(value) {
    return formatCurrency(value, DEFAULT_CURRENCY, 'en-GB')
  }
}

const statusIconContent = {
  Booked: '<path d="M12 6.5c-1.6-1.2-4.1-1.7-8-1.3v13c3.9-.4 6.4.1 8 1.3m0-13c1.6-1.2 4.1-1.7 8-1.3v13c-3.9-.4-6.4.1-8 1.3m0-13v13"></path>',
  ToDo: '<rect x="5" y="4" width="14" height="17" rx="2"></rect><path d="M9 4V2h6v2M8 9h1m3 0h5M8 13h1m3 0h5M8 17h1m3 0h5M8 9l.6.6L10 8"></path>',
  AwaitingCustomer: '<circle cx="7" cy="6" r="3"></circle><path d="M2 19v-2a5 5 0 0 1 10 0v2"></path><circle cx="17" cy="15" r="5"></circle><path d="M17 12v3l2 1"></path>',
  AwaitingParts: '<path d="m3 7 9-4 9 4-9 4-9-4Zm0 0v10l9 4 9-4V7M12 11v10"></path>',
  Ready: '<rect x="3" y="3" width="18" height="18" rx="2"></rect><path d="m7 12 3 3 7-7"></path>',
  Collected: '<circle cx="5.5" cy="16.5" r="3.5"></circle><circle cx="18.5" cy="16.5" r="3.5"></circle><path d="M5.5 16.5h6l4-6h-6zM11.5 16.5L9 9M7.5 9h3M18.5 16.5L14 7.5h2.5"></path>',
  PendingApproval: '<circle cx="12" cy="12" r="9"></circle><path d="M12 7v5l3 2"></path>'
}

export function renderStatusIconSvg(status) {
  const content = statusIconContent[status] || statusIconContent.Ready
  return `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="display:block;">${content}</svg>`
}

