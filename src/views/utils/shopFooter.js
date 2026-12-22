import localFirst, { normalizeRole } from '../../localFirst.js'
import { getShopBookingPath, getShopStorefrontPath, isBookingRoutePath, navigateApp } from './shopRoutes.js'
import { escapeAttr, escapeHtml } from './textFormat.js'

export function renderSelectedShopFooter(footerEl, core = localFirst, options = {}) {
  if (!footerEl) return false
  const isStaff =
    core && typeof core.isWorkshopStaffRole === 'function'
      ? core.isWorkshopStaffRole()
      : normalizeRole(core?.state?.role) === 'shop'
  const info =
    !isStaff && core && typeof core.getSelectedShopInfo === 'function'
      ? core.getSelectedShopInfo()
      : null
  if (!info || !info.shopId) {
    if (footerEl.dataset?.renderSig === '__empty__') return false
    if (footerEl.dataset) footerEl.dataset.renderSig = '__empty__'
    footerEl.style.display = 'none'
    footerEl.innerHTML = ''
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.remove('has-selected-shop-footer')
    }
    return false
  }

  const currentPath =
    options && options.pathname !== undefined
      ? options.pathname
      : typeof window !== 'undefined' && window.location
        ? window.location.pathname
        : '/'
  const onBookingPage = isBookingRoutePath(currentPath)
  const metaParts = [info.openingHours, info.phone].filter(Boolean)
  const isVerifiedShop = Boolean(info.verifiedShop) || Number(info.verifiedCustomerCount || 0) >= 3
  const verifiedBadge = isVerifiedShop
    ? `<span class="selected-shop-verified" data-testid="selected-shop-verified-badge" title="Verified Bike Shop — confirmed active back-and-forth chats with 3+ customers">&#10003; Verified</span>`
    : ''
  const instantBookingBadge = info.instantBookingEnabled
    ? `<span class="shared-badge" data-testid="selected-shop-instant-booking-badge" title="${escapeAttr(
        info.instantBookingSince
          ? `Instant Booking enabled since ${info.instantBookingSince}`
          : 'Instant Booking enabled — bookings confirm immediately'
      )}">&#9889; Instant Booking${info.instantBookingSince ? ` (since ${escapeHtml(info.instantBookingSince)})` : ''}</span>`
    : ''
  const canStartMapChat =
    !onBookingPage &&
    typeof core.startDirectChatWithShop === 'function' &&
    Boolean(
      info.bookingEncryptionPublicKey ||
        core.getSelectedShopPublicKey?.() ||
        (core.isShopEligibleForPublicMap && core.isShopEligibleForPublicMap(info))
    )

  footerEl.style.display = onBookingPage ? 'none' : ''
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('has-selected-shop-footer', !onBookingPage)
  }
  const nextFooterHtml = `
    <div class="selected-shop-footer-inner">
      <div class="selected-shop-footer-info">
        <span class="selected-shop-footer-label">&#128690; Selected Bike Shop:</span>
        <strong class="selected-shop-footer-name" data-testid="selected-shop-footer-name">${escapeHtml(info.shopName)}</strong>
        ${verifiedBadge}
        ${instantBookingBadge}
        ${metaParts.length > 0 ? `<span class="selected-shop-footer-meta" data-testid="selected-shop-footer-meta">${escapeHtml(metaParts.join(' · '))}</span>` : ''}
      </div>
      <div class="selected-shop-footer-actions">
        <a
          href="${escapeAttr(getShopStorefrontPath(info.shopId))}"
          class="btn btn-secondary btn-sm selected-shop-home-btn"
          data-testid="footer-view-shop"
          title="Shop Home"
          aria-label="Shop Home"
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 10.5L12 3l9 7.5"></path>
            <path d="M5 9.5V20a1 1 0 0 0 1 1h4v-6h4v6h4a1 1 0 0 0 1-1V9.5"></path>
          </svg>
        </a>
        ${
          canStartMapChat
            ? `<button type="button" id="btn-footer-chat-shop" class="btn btn-secondary btn-sm" data-testid="footer-chat-shop" title="Encrypted chat with ${escapeAttr(info.shopName)}">&#128172; Chat</button>`
            : ''
        }
        ${
          onBookingPage
            ? ''
            : `<a href="${escapeAttr(getShopBookingPath(info.shopId))}" class="btn btn-primary btn-sm" data-testid="footer-book-job">Book Job</a>`
        }
        <button type="button" id="btn-clear-selected-shop" class="btn btn-text btn-sm selected-shop-close-btn" data-testid="btn-clear-selected-shop" title="Clear selected bike shop" aria-label="Clear selected bike shop">&times;</button>
      </div>
    </div>
  `
  if (footerEl.dataset?.renderSig === nextFooterHtml) return true
  if (footerEl.dataset) footerEl.dataset.renderSig = nextFooterHtml
  footerEl.innerHTML = nextFooterHtml

  footerEl.querySelector('#btn-footer-chat-shop')?.addEventListener('click', async () => {
    const btn = footerEl.querySelector('#btn-footer-chat-shop')
    if (btn) btn.disabled = true
    try {
      const res = await core.startDirectChatWithShop({
        shopId: info.shopId,
        shopName: info.shopName,
        ownerPublicKey: core.getSelectedShopPublicKey?.() || '',
        bookingEncryptionPublicKey: info.bookingEncryptionPublicKey || ''
      })
      if (res && res.conversation) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: options.app?.route || {} }))
        }
        navigateApp(options.app, `/chat/${encodeURIComponent(res.conversation.id)}`)
      }
    } catch {
      // keep footer usable if failed
    } finally {
      if (btn && btn.isConnected) btn.disabled = false
    }
  })

  footerEl.querySelector('#btn-clear-selected-shop')?.addEventListener('click', () => {
    core.setSelectedShop('')
  })
  return true
}
