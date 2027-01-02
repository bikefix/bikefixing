import localFirst, {
  DEFAULT_SHOP_ID,
  DEFAULT_SHOP_NAME,
  DEFAULT_SHOP_PUBLIC_KEY
} from '../localFirst.js'
import { renderSafeMarkdown } from '../markdown.js'
import { slugToShopId, getShopBookingPath, navigateApp } from './viewUtils.js'
import { t } from '../i18n/index.js'

function normalizePageUrl(u) {
  const s = String(u || '').trim()
  if (!s) return ''
  return s.startsWith('/') ? s : `/${s}`
}

function urlMatchesPath(pageUrl, path) {
  const norm = normalizePageUrl(pageUrl)
  return (
    norm === path ||
    pageUrl === path ||
    pageUrl === '/' + path ||
    (norm === '/home' && path === '/')
  )
}

export function renderHomeView(container, app, params = {}) {
  localFirst.loadState()

  // Route-scoped shop storefront via /shop/:shopSlug or ?shop=<shopId>&pk=<publicKey>
  const queryParams =
    typeof window !== 'undefined' && window.location && window.location.search
      ? new URLSearchParams(window.location.search)
      : null
  const queryShop = queryParams?.get('shop') || ''
  const queryPk = queryParams?.get('pk') || ''
  const routeShopId = params && params.shopSlug ? slugToShopId(params.shopSlug) : queryShop.trim()
  const explicitPk = queryPk.trim()

  const viewEl = document.createElement('div')
  viewEl.className = 'home-view'

  const storefrontHeaderEl = document.createElement('div')
  storefrontHeaderEl.className = 'customer-shop-bar'
  storefrontHeaderEl.setAttribute('data-testid', 'shop-storefront-header')
  storefrontHeaderEl.style.display = 'none'
  viewEl.appendChild(storefrontHeaderEl)

  const gridEl = document.createElement('div')
  gridEl.className = 'page-grid px-6'
  viewEl.appendChild(gridEl)

  const bookWrap = document.createElement('div')
  bookWrap.className = 'book-in-container'
  const bookBtn = document.createElement('a')
  bookBtn.href = '/jobs/new'
  bookBtn.className = 'btn btn-primary book-in-btn'
  bookBtn.setAttribute('data-testid', 'home-book-in-btn')
  bookBtn.textContent = t('home.book_in')
  bookWrap.appendChild(bookBtn)
  viewEl.appendChild(bookWrap)

  const statusMsgEl = document.createElement('p')
  statusMsgEl.className = 'panel-hint'
  statusMsgEl.style.display = 'none'
  viewEl.appendChild(statusMsgEl)

  container.appendChild(viewEl)

  let remotePublicShops = []
  let verifiedDefaultBundleKey = ''
  let verifiedDefaultPages = []
  let lastHeaderSignature = ''
  let lastPagesSignature = ''
  const mdCache = new Map()
  const renderMarkdownCached = (raw) => {
    const key = String(raw || '')
    if (mdCache.has(key)) return mdCache.get(key)
    const html = renderSafeMarkdown(key)
    if (mdCache.size >= 50) {
      const oldest = mdCache.keys().next().value
      if (oldest !== undefined) mdCache.delete(oldest)
    }
    mdCache.set(key, html)
    return html
  }

  function getAllExtraPages() {
    const fromBundles = []
    remotePublicShops.forEach((b) => {
      if (b && Array.isArray(b.pages)) {
        b.pages.forEach((p) => fromBundles.push(p))
      }
    })
    return fromBundles
  }

  function findRouteShopInfo() {
    if (!routeShopId || localFirst.isWorkshopStaffRole()) return null
    const bundle = remotePublicShops.find((b) => b && b.shopId === routeShopId) || null
    const available = localFirst
      .getAvailableShops(getAllExtraPages())
      .find((s) => s.shopId === routeShopId)
    if (!bundle && !available) return null
    return {
      shopId: routeShopId,
      shopName: bundle?.shopName || available?.shopName || routeShopId,
      geohash: bundle?.geohash || available?.geohash || '',
      openingHours: bundle?.openingHours || available?.openingHours || '',
      phone: bundle?.phone || available?.phone || '',
      currency: bundle?.currency || available?.currency || '',
      publicKey:
        explicitPk || bundle?.ownerPublicKey || bundle?.publicKey || available?.publicKey || '',
      bookingEncryptionPublicKey: String(
        bundle?.bookingEncryptionPublicKey || available?.bookingEncryptionPublicKey || ''
      ).trim(),
      instantBookingEnabled: Boolean(
        bundle?.instantBookingEnabled ?? available?.instantBookingEnabled
      ),
      instantBookingSince: String(
        bundle?.instantBookingSince || available?.instantBookingSince || ''
      ).trim(),
      verifiedShop:
        Boolean(bundle?.verifiedShop) || Number(bundle?.verifiedCustomerCount || 0) >= 3,
      verifiedCustomerCount: Number(bundle?.verifiedCustomerCount || 0) || 0,
      _bundle: bundle
    }
  }

  function updateBookInLink() {
    if (localFirst.isWorkshopStaffRole()) {
      const staffShopId = localFirst.getActiveShopId()
      bookBtn.href = staffShopId ? getShopBookingPath(staffShopId) : '/jobs/new'
    } else if (routeShopId) {
      bookBtn.href = getShopBookingPath(routeShopId)
    } else {
      bookBtn.href = '/jobs/new'
    }
  }

  async function startShopChatFromHome(shop, triggerBtn = null) {
    if (!shop || !shop.shopId || localFirst.isWorkshopStaffRole()) return
    if (triggerBtn) triggerBtn.disabled = true
    statusMsgEl.style.display = 'none'
    try {
      if (shop._bundle && shop._bundle.signature) {
        await localFirst.applyPublicShopBundleForCustomer(shop._bundle).catch(() => {})
      }
      const res = await localFirst.startDirectChatWithShop(shop)
      if (res && res.conversation) {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('bikefix-route-change', { detail: app?.route || {} }))
        }
        navigateApp(app, `/chat/${encodeURIComponent(res.conversation.id)}`)
      }
    } catch (err) {
      statusMsgEl.textContent = err?.message || t('home.chat_open_error')
      statusMsgEl.style.display = ''
    } finally {
      if (triggerBtn && triggerBtn.isConnected) triggerBtn.disabled = false
    }
  }

  function renderStorefrontHeader(shopInfo) {
    if (!shopInfo || localFirst.isWorkshopStaffRole()) {
      if (lastHeaderSignature === '__empty__') return
      lastHeaderSignature = '__empty__'
      storefrontHeaderEl.style.display = 'none'
      storefrontHeaderEl.innerHTML = ''
      return
    }
    const isVerified =
      Boolean(shopInfo.verifiedShop) || Number(shopInfo.verifiedCustomerCount || 0) >= 3
    const canChat = Boolean(
      shopInfo.bookingEncryptionPublicKey ||
        localFirst.isShopEligibleForPublicMap(shopInfo)
    )
    const sig = JSON.stringify([
      shopInfo.shopId,
      shopInfo.shopName,
      shopInfo.openingHours,
      isVerified,
      Boolean(shopInfo.instantBookingEnabled),
      shopInfo.instantBookingSince,
      canChat
    ])
    if (sig === lastHeaderSignature) return
    lastHeaderSignature = sig

    storefrontHeaderEl.style.display = ''
    storefrontHeaderEl.innerHTML = ''

    const titleSpan = document.createElement('span')
    titleSpan.className = isVerified ? 'shared-badge' : 'local-badge'
    titleSpan.setAttribute('data-testid', 'shop-storefront-badge')
    const hoursSuffix = shopInfo.openingHours ? ` · ${shopInfo.openingHours}` : ''
    titleSpan.textContent = isVerified
      ? `✓ ${t('home.verified_shop_label', { shopName: shopInfo.shopName })}${hoursSuffix}`
      : `${shopInfo.shopName}${hoursSuffix}`
    storefrontHeaderEl.appendChild(titleSpan)

    if (shopInfo.instantBookingEnabled) {
      const instantBadge = document.createElement('span')
      instantBadge.className = 'shared-badge'
      instantBadge.setAttribute('data-testid', 'home-instant-booking-badge')
      instantBadge.textContent = shopInfo.instantBookingSince
        ? `⚡ ${t('home.instant_booking_since', { since: shopInfo.instantBookingSince })}`
        : `⚡ ${t('home.instant_booking')}`
      storefrontHeaderEl.appendChild(instantBadge)
    }

    if (canChat) {
      const chatBtn = document.createElement('button')
      chatBtn.type = 'button'
      chatBtn.className = 'btn btn-secondary btn-sm'
      chatBtn.setAttribute('data-testid', 'btn-bar-chat-shop')
      chatBtn.textContent = `💬 ${t('common.chat')}`
      chatBtn.title = t('home.start_encrypted_chat', { shopName: shopInfo.shopName })
      chatBtn.addEventListener('click', () => {
        startShopChatFromHome(shopInfo, chatBtn)
      })
      storefrontHeaderEl.appendChild(chatBtn)
    }
  }

  function renderPages() {
    updateBookInLink()

    const path =
      params && params.shopSlug
        ? params.pageSlug
          ? `/${String(params.pageSlug).replace(/^\/+/, '')}`
          : '/'
        : (typeof window !== 'undefined' && window.location && window.location.pathname) || '/'

    const isStaffRole = localFirst.isWorkshopStaffRole()
    const isOwnerRole = localFirst.state?.role === 'shop'
    const staffShopId = isStaffRole ? localFirst.getActiveShopId() : ''
    const extraPages = getAllExtraPages()
    const routeShopInfo = findRouteShopInfo()
    renderStorefrontHeader(routeShopInfo)

    let matchedShop = []
    if (isStaffRole && staffShopId) {
      matchedShop = localFirst
        .getShopPages(staffShopId, extraPages, { includeUnpublished: isOwnerRole })
        .filter((sp) => urlMatchesPath(sp.url, path))
    } else if (routeShopId) {
      const resolvedPk = routeShopInfo?.publicKey || explicitPk || ''
      matchedShop = localFirst
        .getVerifiedShopPages(routeShopId, extraPages, resolvedPk)
        .filter((sp) => urlMatchesPath(sp.url, path))
    }

    // If no route shop is requested OR that shop has no pages for this path,
    // fall back to default "bikefix" (pinned to DEFAULT_SHOP_PUBLIC_KEY) pages.
    if (matchedShop.length === 0) {
      const defaultBikefixBundle = localFirst.findDefaultBikefixBundle(remotePublicShops)
      const bundleCacheKey = defaultBikefixBundle
        ? `${defaultBikefixBundle.shopId}|${defaultBikefixBundle.updatedAt || 0}|${defaultBikefixBundle.signature || ''}`
        : ''
      let defaultBikefixPages = []
      if (defaultBikefixBundle) {
        if (bundleCacheKey && bundleCacheKey === verifiedDefaultBundleKey) {
          defaultBikefixPages = verifiedDefaultPages
        } else if (
          localFirst.isLocalTestOrEmulatorEnv() &&
          Array.isArray(defaultBikefixBundle.pages)
        ) {
          defaultBikefixPages = defaultBikefixBundle.pages.filter(
            (sp) => sp && sp.published !== false
          )
        }
      } else {
        defaultBikefixPages = localFirst.getShopPages(DEFAULT_SHOP_ID)
      }
      if (defaultBikefixPages.length > 0) {
        matchedShop = defaultBikefixPages
          .filter((sp) => urlMatchesPath(sp.url, path))
          .map((sp) => ({
            ...sp,
            shopName: sp.shopName || defaultBikefixBundle?.shopName || DEFAULT_SHOP_NAME
          }))
      }
    }

    const matchedPages = matchedShop
      .sort((a, b) => +(a.Weight || 0) - +(b.Weight || 0))
      .map((p) => ({
        ...p,
        html: renderMarkdownCached(p.content || '')
      }))

    const isBikeShopOwner = localFirst.state?.role === 'shop'
    const activeShopId = isBikeShopOwner ? String(localFirst.getActiveShopId() || '').trim() : ''
    const ownPublicKey = isBikeShopOwner ? String(localFirst.CLIENT_ID || '').trim() : ''
    const localOwnPagesById = new Map(
      (isBikeShopOwner && Array.isArray(localFirst.state?.shopPages)
        ? localFirst.state.shopPages
        : []
      )
        .filter((lp) => lp && lp.id && activeShopId && lp.shopId === activeShopId)
        .map((lp) => [lp.id, lp])
    )

    const pagesSignature = JSON.stringify({
      path,
      isBikeShopOwner,
      activeShopId,
      ownPublicKey,
      pages: matchedPages.map((page) => {
        const localOwnPage = activeShopId ? localOwnPagesById.get(page.id) : null
        const pageOwnerPk = String(page.ownerPublicKey || '').trim()
        const localOwnerPk = String(localOwnPage?.ownerPublicKey || '').trim()
        const matchesOwnAuthorKey =
          !pageOwnerPk ||
          (localOwnerPk ? pageOwnerPk === localOwnerPk : !ownPublicKey || pageOwnerPk === ownPublicKey)
        const canEdit = Boolean(
          isBikeShopOwner &&
            activeShopId &&
            page.shopId === activeShopId &&
            localOwnPage &&
            matchesOwnAuthorKey
        )
        return [
          page.id || '',
          page.title || '',
          page.html || '',
          page.image || '',
          page.image512 || '',
          page.imageThumb || '',
          page.shopId || '',
          page.shopName || '',
          page.published !== false,
          pageOwnerPk,
          canEdit
        ]
      })
    })
    if (pagesSignature === lastPagesSignature) return
    lastPagesSignature = pagesSignature

    gridEl.innerHTML = ''

    matchedPages.forEach((page, pageIdx) => {
      const col = document.createElement('div')
      col.className = 'page-col'

      const card = document.createElement('article')
      card.className = 'card card-text-variant shop-page-card'
      card.setAttribute('data-shop-page-id', page.id)

      const anchor = document.createElement('a')
      anchor.name = page.title || ''
      card.appendChild(anchor)

      if (page.image || page.image512) {
        const img = document.createElement('img')
        img.className = 'card-img'
        const resolvedFull = page.image || page.image512
        const medSrc = page.image512 || ''
        const resolvedMed = medSrc || resolvedFull

        if (page.imageThumb) {
          img.style.backgroundImage = `url("${page.imageThumb}")`
          img.style.backgroundSize = 'cover'
          img.style.backgroundPosition = 'center'
        }

        img.src = resolvedMed
        if (pageIdx === 0) {
          img.loading = 'eager'
          img.fetchPriority = 'high'
        } else {
          img.loading = 'lazy'
        }
        img.decoding = 'async'
        img.alt = page.title || ''
        img.style.maxHeight = '300px'

        if (medSrc && resolvedFull && resolvedFull !== medSrc) {
          img.setAttribute('data-src-512', medSrc)
          img.setAttribute('data-src-1024', resolvedFull)
          const maybeUpgradeTo1024 = () => {
            if (img.getAttribute('data-upgraded-1024') === '1') return
            const rectW =
              typeof img.getBoundingClientRect === 'function'
                ? img.getBoundingClientRect().width
                : 0
            const cssW = img.clientWidth || rectW || 0
            if (cssW > 512) {
              img.setAttribute('data-upgraded-1024', '1')
              img.src = resolvedFull
            }
          }
          img.addEventListener('load', maybeUpgradeTo1024)
        }

        card.appendChild(img)
      }

      const titleEl = document.createElement('div')
      titleEl.className = 'card-title'
      titleEl.textContent = page.title || ''
      const isDefaultBikefixPage =
        page.ownerPublicKey === DEFAULT_SHOP_PUBLIC_KEY ||
        page.shopId === DEFAULT_SHOP_ID ||
        String(page.shopId || '').trim().toLowerCase() === DEFAULT_SHOP_NAME ||
        String(page.shopName || '').trim().toLowerCase() === DEFAULT_SHOP_NAME
      if (page.shopName && !isDefaultBikefixPage) {
        const shopBadge = document.createElement('span')
        shopBadge.className = 'local-badge'
        shopBadge.setAttribute('data-testid', 'shop-page-badge')
        shopBadge.style.marginLeft = '8px'
        shopBadge.style.fontSize = '0.75rem'
        shopBadge.textContent = page.shopName
        titleEl.appendChild(shopBadge)
      }
      if (page.published === false) {
        const draftBadge = document.createElement('span')
        draftBadge.className = 'local-badge'
        draftBadge.setAttribute('data-testid', 'shop-page-draft-badge')
        draftBadge.style.marginLeft = '8px'
        draftBadge.style.fontSize = '0.75rem'
        draftBadge.style.background = 'rgba(217, 119, 6, 0.14)'
        draftBadge.style.color = '#b45309'
        draftBadge.textContent = t('home.draft_private')
        titleEl.appendChild(draftBadge)
      }
      card.appendChild(titleEl)

      const textEl = document.createElement('div')
      textEl.className = 'card-text'
      textEl.innerHTML = `<div>${page.html}</div>`
      card.appendChild(textEl)

      const localOwnPage = activeShopId ? localOwnPagesById.get(page.id) : null
      const pageOwnerPk = String(page.ownerPublicKey || '').trim()
      const localOwnerPk = String(localOwnPage?.ownerPublicKey || '').trim()
      const matchesOwnAuthorKey =
        !pageOwnerPk ||
        (localOwnerPk ? pageOwnerPk === localOwnerPk : !ownPublicKey || pageOwnerPk === ownPublicKey)
      const isWrittenByIdentifiedShop = Boolean(
        isBikeShopOwner &&
          activeShopId &&
          page.shopId === activeShopId &&
          localOwnPage &&
          matchesOwnAuthorKey
      )
      if (isWrittenByIdentifiedShop) {
        const actionsEl = document.createElement('div')
        actionsEl.className = 'card-actions'
        const editLink = document.createElement('a')
        editLink.href = `/pages?edit=${encodeURIComponent(page.id)}`
        editLink.className = 'btn btn-primary mx-auto'
        editLink.setAttribute('data-testid', `btn-edit-page-${page.id}`)
        editLink.textContent = t('common.edit')
        actionsEl.appendChild(editLink)
        card.appendChild(actionsEl)
      }

      col.appendChild(card)
      gridEl.appendChild(col)
    })
  }

  renderPages()

  const unsubPublicShops =
    app && typeof app.getPublicShops === 'function'
      ? app.getPublicShops((shops) => {
          remotePublicShops = Array.isArray(shops) ? shops : []

          // Cryptographically verify the pinned default 'bikefix' bundle (DEFAULT_SHOP_PUBLIC_KEY)
          const defaultBundle = localFirst.findDefaultBikefixBundle(remotePublicShops)
          if (defaultBundle && defaultBundle.signature && defaultBundle.ownerPublicKey) {
            const cacheKey = `${defaultBundle.shopId}|${defaultBundle.updatedAt || 0}|${defaultBundle.signature}`
            if (cacheKey !== verifiedDefaultBundleKey) {
              const expectedPk =
                defaultBundle.ownerPublicKey === DEFAULT_SHOP_PUBLIC_KEY ||
                !localFirst.isLocalTestOrEmulatorEnv()
                  ? DEFAULT_SHOP_PUBLIC_KEY
                  : defaultBundle.ownerPublicKey
              localFirst
                .verifyPublicShopShareBundle(defaultBundle, expectedPk)
                .then((res) => {
                  verifiedDefaultBundleKey = cacheKey
                  verifiedDefaultPages = res.valid ? res.pages : []
                  renderPages()
                })
                .catch(() => {})
            }
          }

          renderPages()
        })
      : null

  const unsubLocal = localFirst.subscribe((detail) => {
    if (detail?.type === 'chat_read') return
    renderPages()
  })

  return () => {
    unsubLocal()
    if (typeof unsubPublicShops === 'function') unsubPublicShops()
  }
}
