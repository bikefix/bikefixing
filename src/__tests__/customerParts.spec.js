// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { renderJobsView } from '../views/JobsView.js'
import { renderJobView } from '../views/JobView.js'
import { renderSyncView } from '../views/SyncView.js'
import { renderHomeView } from '../views/HomeView.js'
import { parseAspectRatio, computeCropRect, computeTargetDimensions, applyGrayscaleToImageData } from '../imageProcessor.js'

describe('Parts Catalogue, Pictures & Storefront Pages — customer parts, images & pages', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('lets customers add Other parts without exposing a private cost field', async () => {
    localFirst.setRole('customer', { displayName: 'Bike Owner' })
    await localFirst.saveJob({
      id: 'job_customer_other',
      name: 'Customer Bike',
      status: 'Booked',
      services: []
    })

    const detailContainer = document.createElement('div')
    const cleanup = renderJobView(detailContainer, {}, { id: 'job_customer_other' })
    detailContainer.querySelector('[data-action="open-other-part"]').click()

    const form = detailContainer.querySelector('[data-testid="detail-other-form"]')
    expect(form).not.toBeNull()
    expect(form.querySelector('#detail-other-cost')).toBeNull()
    form.querySelector('#detail-other-name').value = 'Custom bell'
    form.querySelector('#detail-other-name').dispatchEvent(new Event('input', { bubbles: true }))
    form.querySelector('#detail-other-item-price').value = '8'
    form
      .querySelector('#detail-other-item-price')
      .dispatchEvent(new Event('input', { bubbles: true }))
    form.querySelector('#detail-other-labour-price').value = '2'
    form
      .querySelector('#detail-other-labour-price')
      .dispatchEvent(new Event('input', { bubbles: true }))
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    await new Promise((resolve) => setTimeout(resolve, 20))

    const customService = localFirst.state.jobs
      .find((job) => job.id === 'job_customer_other')
      .services.find((service) => service.title === 'Custom bell')
    expect(customService).toMatchObject({price: 10 })
    expect(customService).not.toHaveProperty('cost')
    cleanup()
  })

  it('does not prioritize parts by bike make in Create Job or JobView pickers', async () => {
    localFirst.setRole('shop', { displayName: 'Camden Bikefix', shopName: 'Camden Bikefix' })
    await localFirst.savePart({
      id: 'p_gen_1',
      title: 'Generic Inner Tube',
      make: 'Continental',
      itemPrice: 7,
      labourPrice: 8
    })
    await localFirst.savePart({
      id: 'p_brompton_1',
      title: 'Hinge Clamp Plate',
      make: 'Brompton',
      itemPrice: 14,
      labourPrice: 5
    })
    await localFirst.savePart({
      id: 'p_brompton_2',
      title: 'Brompton Rear Mudguard',
      make: '',
      itemPrice: 24,
      labourPrice: 12
    })

    // 1. Changing the bike make does not change the parts list or add a make-specific category.
    const jobsContainer = document.createElement('div')
    renderJobsView(jobsContainer, {}, {}, { section: 'new-job' })

    const makeInp = jobsContainer.querySelector('#new-bike-make')
    makeInp.value = 'Brompton'
    makeInp.dispatchEvent(new Event('input', { bubbles: true }))

    const newJobCatBtns = Array.from(
      jobsContainer.querySelectorAll('[data-testid="new-job-part-results"] button.part-picker-cat-btn')
    )
    expect(newJobCatBtns[0].getAttribute('data-part-category')).toBe('General')
    expect(newJobCatBtns[0].classList.contains('part-picker-cat-btn-make')).toBe(false)
    expect(newJobCatBtns[0].textContent).toContain('3 items')
    newJobCatBtns[0].click()
    const newJobDrilledRowEls = Array.from(
      jobsContainer.querySelectorAll('[data-testid="new-job-part-results"] [data-action="stage-new-job-part"]')
    )
    expect(newJobDrilledRowEls.length).toBe(3)
    expect(newJobDrilledRowEls.map((row) => row.textContent).join(' ')).toContain('Hinge Clamp Plate')
    expect(newJobDrilledRowEls.map((row) => row.textContent).join(' ')).toContain(
      'Brompton Rear Mudguard'
    )
    expect(newJobDrilledRowEls.every((row) => row.tagName === 'BUTTON')).toBe(true)
    expect(newJobDrilledRowEls.some((row) => row.querySelector('button'))).toBe(false)
    expect(newJobDrilledRowEls.some((row) => row.classList.contains('part-picker-row-make'))).toBe(
      false
    )
    expect(jobsContainer.querySelector('[data-testid="new-job-part-results"] .part-picker-add-btn')).toBeNull()
    expect(
      jobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).toContain('Generic Inner Tube')

    // Breadcrumb "All" returns back to the root category view
    jobsContainer
      .querySelector('[data-testid="new-job-part-results"] [data-part-cat-path=""]')
      .click()
    expect(jobsContainer.querySelector('[data-testid="new-job-part-results"]').textContent).not.toContain(
      'Generic Inner Tube'
    )

    // 2. JobView also shows normal categories and item tiles regardless of the bike make.
    await localFirst.saveJob({
      id: 'job_brompton_rank',
      name: 'Brompton C Line',
      theBike: { make: 'Brompton', model: 'C Line' },
      status: 'ToDo'
    })
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: 'job_brompton_rank' })
    const detailCatBtns = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] button.part-picker-cat-btn')
    )
    expect(detailCatBtns[0].getAttribute('data-part-category')).toBe('General')
    detailCatBtns[0].click()
    const detailRows = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    ).map((r) => r.textContent)
    expect(detailRows.length).toBe(3)
    expect(detailRows.join(' ')).toContain('Hinge Clamp Plate')
    expect(detailRows.join(' ')).toContain('Brompton Rear Mudguard')
    detailContainer
      .querySelector('[data-testid="detail-part-results"] [data-part-cat-path=""]')
      .click()

    // 3. Multi-item categories become small category buttons and drill down to only their items;
    //    single-item categories render flat
    for (let i = 1; i <= 8; i++) {
      await localFirst.savePart({
        id: `p_cat_tyre_${i}`,
        title: `Road Tyre Model ${i}`,
        category: 'Tyres',
        itemPrice: 30 + i,
        labourPrice: 10
      })
    }
    await localFirst.savePart({
      id: 'p_cat_brake_1',
      title: 'KoolStop Brake Pads',
      category: 'Brakes',
      itemPrice: 15,
      labourPrice: 10
    })
    const detailSearch = detailContainer.querySelector('[data-testid="detail-part-search"]')
    vi.useFakeTimers()
    try {
      detailSearch.value = ''
      detailSearch.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)
    } finally {
      vi.useRealTimers()
    }

    // Multi-item category (Tyres) renders as a compact category button in the grid
    const tyresBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Tyres"]'
    )
    expect(tyresBtn).not.toBeNull()
    expect(tyresBtn.textContent).toContain('8 items')
    // Single-item category (Brakes) is rendered flat without a category button
    expect(
      detailContainer.querySelector(
        '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Brakes"]'
      )
    ).toBeNull()
    expect(detailContainer.querySelector('[data-testid="detail-part-results"]').textContent).toContain(
      'KoolStop Brake Pads'
    )

    // Clicking Tyres shows only its 8 parts plus the category breadcrumb.
    tyresBtn.click()
    expect(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
        .length
    ).toBe(8)
    expect(detailContainer.querySelector('[data-testid="detail-part-results"]').textContent).not.toContain(
      'KoolStop Brake Pads'
    )
    expect(
      detailContainer.querySelector('[data-testid="detail-part-results"] [data-testid="part-picker-breadcrumbs"]')
        .textContent
    ).toContain('Tyres')

    // 4. Verify hyphen-segmented categories drill down level by level (Drivetrain -> Chains / Cassettes)
    await localFirst.savePart({
      id: 'p_tree_1',
      title: 'Shimano B05S Pads',
      category: 'Drivetrain - Chains',
      itemPrice: 18,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tree_2',
      title: 'KMC X11 Chain',
      category: 'Drivetrain - Chains',
      itemPrice: 28,
      labourPrice: 10
    })
    await localFirst.savePart({
      id: 'p_tree_3',
      title: 'Shimano 11-32 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 45,
      labourPrice: 15
    })
    await localFirst.savePart({
      id: 'p_tree_4',
      title: 'Shimano 11-34 Cassette',
      category: 'Drivetrain - Cassettes',
      itemPrice: 49,
      labourPrice: 15
    })
    vi.useFakeTimers()
    try {
      detailSearch.value = 'Drivetrain'
      detailSearch.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)
    } finally {
      vi.useRealTimers()
    }

    const drivetrainBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain"]'
    )
    expect(drivetrainBtn).not.toBeNull()
    expect(drivetrainBtn.textContent).toContain('4 items')
    drivetrainBtn.click()

    const chainsBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Chains"]'
    )
    const cassettesBtn = detailContainer.querySelector(
      '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Cassettes"]'
    )
    expect(chainsBtn).not.toBeNull()
    expect(chainsBtn.textContent).toContain('2 items')
    expect(cassettesBtn).not.toBeNull()
    expect(cassettesBtn.textContent).toContain('2 items')

    chainsBtn.click()
    const chainRows = Array.from(
      detailContainer.querySelectorAll('[data-testid="detail-part-results"] [data-detail-quick-add-part]')
    ).map((r) => r.textContent)
    expect(chainRows.length).toBe(2)
    expect(chainRows.join(' ')).toContain('KMC X11 Chain')
    expect(chainRows.join(' ')).not.toContain('Cassette')

    // Clicking the parent breadcrumb steps back up to Drivetrain subcategories
    detailContainer
      .querySelector('[data-testid="detail-part-results"] [data-part-cat-path="Drivetrain"]')
      .click()
    expect(
      detailContainer.querySelector(
        '[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="Drivetrain - Cassettes"]'
      )
    ).not.toBeNull()
  })

  it('toggles whether parts are customer-selectable and shows only customer-selectable parts in the customer search box', async () => {
    // 1. Bike Shop Owner creates two parts: one shop-only and one customer-selectable
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix'
    })
    await localFirst.savePart({
      id: 'p_shop_only',
      title: 'Internal Frame Alignment Tooling',
      itemPrice: 60,
      labourPrice: 40,
      customerSelectable: false
    })
    await localFirst.savePart({
      id: 'p_cust_ok',
      title: 'Full Safety Service',
      itemPrice: 0,
      labourPrice: 55,
      customerSelectable: true
    })
    await localFirst.savePart({
      id: 'p_toggled_on',
      title: 'Puncture Repair',
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: false
    })

    // On the Parts page, the shop owner toggles "Puncture Repair" in the General category.
    const shopContainer = document.createElement('div')
    renderJobsView(shopContainer, {}, {}, { section: 'parts' })
    shopContainer
      .querySelector('[data-testid="parts-catalogue-table"] button.part-picker-cat-btn[data-part-category="General"]')
      ?.click()

    const toggleCb = shopContainer.querySelector('[data-testid="toggle-customer-part-p_toggled_on"]')
    expect(toggleCb).not.toBeNull()
    expect(toggleCb.checked).toBe(false)
    toggleCb.checked = true
    toggleCb.dispatchEvent(new Event('change', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 120))
    expect(localFirst.getPart('p_toggled_on').customerSelectable).toBe(true)

    // 2. Customer opens booking form for Camden Bikefix (receives signed storefront public parts into riderState cache)
    const shopPublicParts = JSON.parse(JSON.stringify(localFirst.workshopState.parts))
    localFirst.setRole('customer', { displayName: 'Bob' })
    localFirst.riderState.parts = shopPublicParts
    await localFirst.verifyShopItems('shop_camden_bikefix', '')

    const custContainer = document.createElement('div')
    renderJobsView(custContainer, {}, { shopSlug: 'camden-bikefix' }, { section: 'new-job' })
    custContainer
      .querySelector('[data-testid="new-job-part-results"] button.part-picker-cat-btn[data-part-category="General"]')
      ?.click()

    const custResults = custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    expect(custResults).toContain('Full Safety Service')
    expect(custResults).toContain('Puncture Repair')
    expect(custResults).not.toContain('Internal Frame Alignment Tooling')

    // Customer stages "Puncture Repair" and saves their job
    custContainer.querySelector('#new-bike-make').value = 'Trek'
    custContainer.querySelector('#new-bike-model').value = 'FX2'
    custContainer
      .querySelector('[data-action="stage-new-job-part"][data-part-id="p_toggled_on"]')
      .click()
    custContainer.querySelector('#btn-save-job').click()

    const custJob = localFirst.state.habits.find((j) => j.name === 'Trek FX2')
    expect(custJob).toBeDefined()
    expect(custJob.services.some((s) => s.partId === 'p_toggled_on')).toBe(true)

    // 3. Customer opens JobView, clicks the "General" category button, and can also search & add "Full Safety Service", still not seeing shop-only parts or staff /parts link
    const detailContainer = document.createElement('div')
    renderJobView(detailContainer, {}, { id: custJob.id })
    expect(detailContainer.querySelector('[data-testid="link-manage-parts"]')).toBeNull()
    detailContainer
      .querySelector('[data-testid="detail-part-results"] button.part-picker-cat-btn[data-part-category="General"]')
      ?.click()
    const detailResults = detailContainer.querySelector('[data-testid="detail-part-results"]').textContent
    expect(detailResults).toContain('Full Safety Service')
    expect(detailResults).not.toContain('Internal Frame Alignment Tooling')

    detailContainer.querySelector('[data-detail-quick-add-part="p_cust_ok"]').click()
    await new Promise((r) => setTimeout(r, 10))
    const updatedJob = localFirst.state.habits.find((j) => j.id === custJob.id)
    expect(updatedJob.services.some((s) => s.partId === 'p_cust_ok')).toBe(true)
  })

  it('crops images to user aspect ratio, caps max width at 1024px, creates tiny loading thumbnails, and supports black & white client-side', () => {
    // 1. Aspect ratio parsing (presets + custom)
    expect(parseAspectRatio('original')).toBeNull()
    expect(parseAspectRatio('16:9')).toBeCloseTo(16 / 9, 4)
    expect(parseAspectRatio('1:1')).toBe(1)
    expect(parseAspectRatio('custom', 5, 4)).toBe(1.25)

    // 2. Cropping a 2400x1200 landscape image to 1:1 square with center, left, and right focus
    expect(computeCropRect(2400, 1200, 1, 0.5, 0.5)).toEqual({ sx: 600, sy: 0, sw: 1200, sh: 1200 })
    expect(computeCropRect(2400, 1200, 1, 0, 0.5)).toEqual({ sx: 0, sy: 0, sw: 1200, sh: 1200 })
    expect(computeCropRect(2400, 1200, 1, 1, 0.5)).toEqual({ sx: 1200, sy: 0, sw: 1200, sh: 1200 })

    // 3. Max width capped at 1024px (no upscaling for smaller images) + tiny 24px loading thumbnail
    expect(computeTargetDimensions(2400, 1200, 1024)).toEqual({ width: 1024, height: 512 })
    expect(computeTargetDimensions(800, 600, 1024)).toEqual({ width: 800, height: 600 })
    expect(computeTargetDimensions(1024, 512, 24)).toEqual({ width: 24, height: 12 })

    // 4. Black & White (Rec. 601 grayscale) pixel conversion
    const pixels = { data: new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255]) }
    applyGrayscaleToImageData(pixels)
    // Pure red -> 76, pure green -> 150, alpha preserved at 255
    expect(Array.from(pixels.data)).toEqual([76, 76, 76, 255, 150, 150, 150, 255])

    // 5. HomeView progressive 3-tier loading: 20px thumb background -> 512px initial src -> upgrades to 1024px ONLY when displayed > 512px
    const homeContainer = document.createElement('div')
    const cleanupHome = renderHomeView(homeContainer, {
      getPublicShops(cb) {
        cb([
          {
            shopId: 'shop_bikefix',
            shopName: 'bikefix',
            geohash: 'gcpvj0du',
            openingHours: 'Mon-Sat 09:00-18:00',
            pages: [
              {
                id: 'page_with_thumb',
                shopId: 'shop_bikefix',
                shopName: 'bikefix',
                url: '/',
                title: 'Client Resized Photo',
                content: 'Fast loading!',
                image: 'data:image/jpeg;base64,IMG1024',
                image512: 'data:image/jpeg;base64,IMG512',
                imageThumb: 'data:image/jpeg;base64,TINY20',
                Weight: 1,
                published: true
              }
            ],
            publicParts: []
          }
        ])
        return () => {}
      }
    })
    const imgEl = homeContainer.querySelector('img.card-img')
    expect(imgEl).not.toBeNull()
    // Starts with 20px blurry background + 512px src
    expect(imgEl.style.backgroundImage).toContain('data:image/jpeg;base64,TINY20')
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG512')

    // When displayed <= 512px (e.g. 400px card), stays on 512px version
    Object.defineProperty(imgEl, 'clientWidth', { configurable: true, value: 400 })
    imgEl.dispatchEvent(new Event('load'))
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG512')

    // When displayed > 512px (e.g. 800px wide), upgrades to 1024px version
    Object.defineProperty(imgEl, 'clientWidth', { configurable: true, value: 800 })
    imgEl.dispatchEvent(new Event('load'))
    expect(imgEl.getAttribute('src')).toBe('data:image/jpeg;base64,IMG1024')
    cleanupHome()
  })

  it('hides the page edit button unless user is a Bike Shop Owner and renders shop Markdown safely (blocking XSS)', async () => {
    // 1. Bike Shop Owner creates a signed shop page + Customer Menu item and publishes to shop_public
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'home_intro',
      url: '/',
      title: 'Bikefix Servicing',
      content: '## Workshop Rates\n\n**Full Service** & [repairs](/repairs)',
      Weight: 1
    })
    await localFirst.savePart({
      id: 'p_camden_edit_1',
      title: 'Full Service',
      itemPrice: 0,
      labourPrice: 65,
      customerSelectable: true
    })
    const camdenBundle = await localFirst.buildPublicShopShareBundle()
    const mockApp = {
      getPublicShops(cb) {
        cb([camdenBundle])
        return () => {}
      }
    }

    // 2. Bike Shop Owner DOES see the edit button for their own shop page, pointing to /pages?edit=home_intro
    const ownerHome = document.createElement('div')
    const cleanupOwner = renderHomeView(ownerHome, mockApp)
    const editBtn = ownerHome.querySelector('[data-testid="btn-edit-page-home_intro"]')
    expect(editBtn).not.toBeNull()
    expect(editBtn.getAttribute('href')).toBe('/pages?edit=home_intro')
    cleanupOwner()

    // 3. Rider ('customer' / 'rider') must NOT see the edit button on HomeView
    for (const nonOwnerRole of ['customer', 'rider']) {
      localFirst.resetState()
      localFirst.setRole(nonOwnerRole, { displayName: 'StaffOrCust' })
      await localFirst.applyPublicShopBundleForCustomer(camdenBundle)
      const c = document.createElement('div')
      const cleanup = renderHomeView(c, mockApp, { shopSlug: 'camden-bikefix' })
      expect(c.querySelector('[data-testid="btn-edit-page-home_intro"]')).toBeNull()
      cleanup()
    }

    // 4. Even if a shop saves raw <script> or javascript: link in Markdown, HomeView escapes it for customers
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Camden Bikefix',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'sp_xss_attempt',
      url: '/',
      title: 'Untrusted Shop Note',
      content: '**Open** <script>window.__xss=1</script> [bad](javascript:alert(1))',
      Weight: 6
    })
    const custHome = document.createElement('div')
    const cleanupCustHome = renderHomeView(custHome, {}, { shopSlug: 'camden-bikefix' })
    expect(custHome.querySelector('script')).toBeNull()
    expect(custHome.innerHTML).toContain('<strong>Open</strong>')
    expect(custHome.innerHTML).not.toContain('javascript:alert')
    cleanupCustHome()
  })

  it('only shows the article edit link when the page was actually written by the bike shop the user identifies as', async () => {
    // 1. Remote article authored by another shop owner (even with the same colliding shopId) must NOT show edit
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    const collidingRemoteBundle = {
      shopId: 'shop_camden_bikefix',
      shopName: 'Camden Bikefix',
      ownerPublicKey: 'pk_other_shop_owner_999',
      pages: [
        {
          id: 'sp_foreign_colliding',
          shopId: 'shop_camden_bikefix',
          shopName: 'Camden Bikefix',
          url: '/',
          title: 'Other Owner Article',
          content: 'Written by a different shop keypair.',
          Weight: 1,
          published: true,
          ownerPublicKey: 'pk_other_shop_owner_999',
          updatedAt: Date.now()
        }
      ],
      publicParts: []
    }
    const collidingApp = {
      getPublicShops(cb) {
        cb([collidingRemoteBundle])
        return () => {}
      }
    }
    const homeColliding = document.createElement('div')
    const cleanupColliding = renderHomeView(homeColliding, collidingApp)
    expect(homeColliding.textContent).toContain('Other Owner Article')
    expect(homeColliding.querySelector('[data-testid="btn-edit-page-sp_foreign_colliding"]')).toBeNull()
    cleanupColliding()

    // 2. Fallback default bikefix articles must NOT show edit even if a new owner names their shop "Bikefix"
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Official Bikefix',
      shopName: 'Bikefix',
      geohash: 'gcpvj0du',
      openingHours: 'Mon-Sat 09:00-18:00'
    })
    await localFirst.saveShopPage({
      id: 'sp_default_fallback_1',
      url: '/',
      title: 'Default Bikefix Article',
      content: 'Official storefront article.',
      Weight: 1
    })
    await localFirst.savePart({
      id: 'p_default_bikefix_1',
      title: 'Standard Tune',
      itemPrice: 0,
      labourPrice: 40,
      customerSelectable: true
    })
    const officialBikefixBundle = await localFirst.buildPublicShopShareBundle()

    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Sam',
      shopName: 'Bikefix',
      shopId: officialBikefixBundle.shopId
    })
    const fallbackApp = {
      getPublicShops(cb) {
        cb([officialBikefixBundle])
        return () => {}
      }
    }
    const homeFallback = document.createElement('div')
    const cleanupFallback = renderHomeView(homeFallback, fallbackApp)
    await new Promise((r) => setTimeout(r, 40))
    expect(homeFallback.textContent).toContain('Default Bikefix Article')
    expect(homeFallback.querySelector('[data-testid="btn-edit-page-sp_default_fallback_1"]')).toBeNull()
    cleanupFallback()

    // 3. When the owner authors a page under Shop A, switching identity to Shop B hides the edit link
    localFirst.resetState()
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })
    await localFirst.saveShopPage({
      id: 'sp_authored_camden',
      url: '/',
      title: 'Camden Authored Article',
      content: 'Authored by Camden Bikefix.',
      Weight: 1
    })
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Other Cycles',
      shopId: 'shop_other_cycles'
    })
    const homeSwitched = document.createElement('div')
    const cleanupSwitched = renderHomeView(homeSwitched, {}, { shopSlug: 'camden-bikefix' })
    expect(homeSwitched.querySelector('[data-testid="btn-edit-page-sp_authored_camden"]')).toBeNull()
    cleanupSwitched()
  })

  it('provides a header-only parts CSV template with Visible to Customer and imports that column', () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })

    const template = localFirst.getPartsCsvTemplate()
    const lines = template.trim().split('\n')
    expect(lines.length).toBe(1)
    expect(lines[0]).toBe(
      'Id,Category,Make,Model,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode,Visible to Customer'
    )

    const csvWithVisibility = [
      lines[0],
      'P1,Brakes,Shimano,Brake Pads,12,8,Replace pads,0,SUP1,BP-1,,,,Yes',
      'P2,Workshop,Park Tool,Frame Jig,0,80,Internal,0,SUP1,FJ-1,,,,No',
      'P3,Tyres,Schwalbe,Marathon Plus,35,10,,0,SUP2,MP-700,,,,true'
    ].join('\n')

    const res = localFirst.importPartsFromCsv(csvWithVisibility)
    expect(res.importedCount).toBe(3)
    expect(localFirst.getPart('P1').customerSelectable).toBe(true)
    expect(localFirst.getPart('P2').customerSelectable).toBe(false)
    expect(localFirst.getPart('P3').customerSelectable).toBe(true)
    expect(localFirst.getPart('P1').cost).toBe(0)

    const shopContainer = document.createElement('div')
    const cleanup = renderJobsView(shopContainer, {}, {}, { section: 'parts' })
    expect(shopContainer.querySelector('[data-testid="btn-download-parts-csv-template"]')).toBeNull()
    expect(shopContainer.querySelector('[data-testid="btn-export-parts-csv"]')).not.toBeNull()
    expect(shopContainer.querySelector('#cat-part-cost')).toBeNull()
    // Parts panel uses the same grouped part-picker display as adding parts to a job
    expect(shopContainer.querySelectorAll('[data-testid="parts-catalogue-table"] .part-picker-row').length).toBe(3)
    cleanup()
  })

  it('exports parts to CSV when data exists and downloads the parts template when empty', () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })

    const origCreateObjectURL = URL.createObjectURL
    const origRevokeObjectURL = URL.revokeObjectURL
    const origClick = HTMLAnchorElement.prototype.click
    const downloads = []
    URL.createObjectURL = () => 'blob:mock-parts-csv'
    URL.revokeObjectURL = () => {}
    HTMLAnchorElement.prototype.click = function () {
      downloads.push(this.download)
    }

    vi.useFakeTimers()
    try {
      // Empty catalogue: button says Download Template and downloads the parts template
      const emptyContainer = document.createElement('div')
      const cleanupEmpty = renderJobsView(emptyContainer, {}, {}, { section: 'parts' })
      expect(emptyContainer.querySelector('[data-testid="btn-download-parts-csv-template"]')).toBeNull()
      const emptyBtn = emptyContainer.querySelector('[data-testid="btn-export-parts-csv"]')
      expect(emptyBtn.textContent.trim()).toBe('Download Template')
      emptyBtn.click()
      expect(downloads).toEqual(['parts-template.csv'])
      cleanupEmpty()

      // With parts: button says Export Parts and exports parts data including private fields & visibility
      localFirst.importPartsFromCsv(
        [
          localFirst.getPartsCsvTemplate().trim(),
          'P1,Brakes,Shimano,"Pads, Disc",12,8,"Replace ""worn"" pads",5,SUP1,BP-1,2026-11-01,Alex,12345,Yes'
        ].join('\n')
      )

      const exported = localFirst.exportPartsToCsv()
      const exportedLines = exported.trim().split('\n')
      expect(exportedLines[0]).toBe(localFirst.getPartsCsvTemplate().trim())
      expect(exportedLines[1]).toContain('P1,Brakes,Shimano,"Pads, Disc",12,8,"Replace ""worn"" pads",5,SUP1,BP-1,2026-11-01,Alex,12345,Yes')

      const filledContainer = document.createElement('div')
      const cleanupFilled = renderJobsView(filledContainer, {}, {}, { section: 'parts' })
      const filledBtn = filledContainer.querySelector('[data-testid="btn-export-parts-csv"]')
      expect(filledBtn.textContent.trim()).toBe('Export Parts')
      filledBtn.click()
      expect(downloads).toEqual(['parts-template.csv', 'parts-export.csv'])
      cleanupFilled()
      vi.runAllTimers()
    } finally {
      vi.useRealTimers()
      URL.createObjectURL = origCreateObjectURL
      URL.revokeObjectURL = origRevokeObjectURL
      HTMLAnchorElement.prototype.click = origClick
    }
  })

  it('converts HTML part descriptions to Markdown, auto-marks them on the Customer Menu, and shows the description while adding a job', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix',
      openingHours: 'Mon-Fri 9:00-18:00',
      geohash: 'gcpvj0du'
    })

    // Import CSV containing 1 service with HTML Job Description and 1 plain internal part with no description
    const csv = [
      'Id,Category,Make,Model,Cost,Item Price,Labour Price,Job Description,Weight,Supplier_ID,Supplier Part No,Last Order,Ordered by,Barcode',
      'SVC_STD,Standard Service,Standard Service,,0,0,95,"<p>Includes <strong>wheel truing</strong> and <a href=""https://example.com/guide"">chain check</a>.</p><script>window.__PART_XSS__=1</script>",3,,,,,',
      'PRT_INT,Transmission - Chains,KMC,X11 Chain,10.75,30,0,,0,RJC123x72,,,,'
    ].join('\n')

    const res = localFirst.importPartsFromCsv(csv)
    expect(res.importedCount).toBe(2)

    const stdSvc = localFirst.getPart('SVC_STD')
    const intPart = localFirst.getPart('PRT_INT')

    // HTML description converted to Markdown (no raw <p>/<script>) AND auto-marked for Customer Menu!
    expect(stdSvc.customerSelectable).toBe(true)
    expect(stdSvc.jobDescription).toContain('**wheel truing**')
    expect(stdSvc.jobDescription).toContain('[chain check](https://example.com/guide)')
    expect(stdSvc.jobDescription).not.toContain('<p>')
    expect(stdSvc.jobDescription).not.toContain('<script>')

    // Plain part without HTML description stays workshop-only
    expect(intPart.customerSelectable).toBe(false)

    // Opening Create Job MUST NOT show HTML/Markdown description in the parts picker.
    // For staff it is not shown in the staged table either (mirrors JobView, where only
    // cyclists see it) — customers DO see it once staged, asserted below.
    const container = document.createElement('div')
    const cleanupJobs = renderJobsView(container, {}, {}, { section: 'new-job' })

    expect(container.querySelector('[data-testid="part-picker-desc-SVC_STD"]')).toBeNull()
    expect(container.querySelector('[data-testid="new-job-part-results"]').textContent).not.toContain(
      'wheel truing'
    )

    // Stage the service as staff -> row appears in the staged table, without the Markdown description
    container.querySelector('[data-action="stage-new-job-part"][data-part-id="SVC_STD"]').click()
    expect(container.querySelector('[data-testid="new-job-staged-parts-table"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="staged-part-desc-SVC_STD"]')).toBeNull()
    expect(
      container.querySelector('[data-testid="new-job-staged-parts"]').textContent
    ).not.toContain('wheel truing')

    // Save job -> description is persisted on the service, hidden in the table for workshop staff (non-cyclists), and omitted from the parts picker
    container.querySelector('#new-bike-make').value = 'Brompton'
    container.querySelector('#new-bike-model').value = 'C Line'
    container.querySelector('[data-testid="btn-save-to-todo-job"]').click()
    cleanupJobs()

    const savedJob = localFirst.state.jobs.find((j) => j.name === 'Brompton C Line')
    expect(savedJob).toBeDefined()
    expect(savedJob.services[0].description).toContain('**wheel truing**')

    const jobViewEl = document.createElement('div')
    const cleanupJobView = renderJobView(jobViewEl, {}, { id: savedJob.id })
    expect(jobViewEl.querySelector('[data-testid="job-service-desc-SVC_STD"]')).toBeNull()
    expect(jobViewEl.querySelector('.services-table').textContent).not.toContain('wheel truing')
    expect(jobViewEl.querySelector('[data-testid="detail-part-results"]').textContent).not.toContain(
      'wheel truing'
    )
    cleanupJobView()

    // In Customer mode: tree-style picker MUST NOT show part info until the customer adds the part
    const pubBundle = await localFirst.buildPublicShopShareBundle()
    localFirst.setRole('customer', { displayName: 'Customer Tester' })
    await localFirst.applyPublicShopBundleForCustomer(pubBundle)
    const custContainer = document.createElement('div')
    const cleanupCust = renderJobsView(
      custContainer,
      { route: { query: { pk: pubBundle.ownerPublicKey } } },
      { shopSlug: pubBundle.shopId.replace(/^shop_/, '').replace(/_/g, '-') },
      { section: 'new-job' }
    )

    expect(custContainer.querySelector('[data-testid="part-picker-desc-SVC_STD"]')).toBeNull()
    expect(
      custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).toContain('Standard Service')
    expect(
      custContainer.querySelector('[data-testid="new-job-part-results"]').textContent
    ).not.toContain('wheel truing')

    // Once customer clicks + Add, the information appears in the staged parts list!
    custContainer
      .querySelector('[data-action="stage-new-job-part"][data-part-id="SVC_STD"]')
      .click()
    const custStagedDesc = custContainer.querySelector('[data-testid="staged-part-desc-SVC_STD"]')
    expect(custStagedDesc).not.toBeNull()
    expect(custStagedDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    expect(custStagedDesc.querySelector('script')).toBeNull()
    cleanupCust()

    // For cyclists, JobView's services table DOES show the Markdown description safely (using rider's copy of the job)
    const custJobCopy = JSON.parse(JSON.stringify(savedJob))
    custJobCopy.jobContext = 'personal'
    localFirst.riderState.jobs = [custJobCopy]
    const custJobViewEl = document.createElement('div')
    const cleanupCustJobView = renderJobView(custJobViewEl, {}, { id: savedJob.id })
    const custJobSvcDesc = custJobViewEl.querySelector('[data-testid="job-service-desc-SVC_STD"]')
    expect(custJobSvcDesc).not.toBeNull()
    expect(custJobSvcDesc.innerHTML).toContain('<strong>wheel truing</strong>')
    cleanupCustJobView()
  })

  it('shows a large Markdown editor with live rendered preview in the Parts panel when Show on Customer Menu is checked', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Camden Bikefix'
    })

    const container = document.createElement('div')
    const cleanup = renderJobsView(container, {}, {}, { section: 'parts' })

    const mdWrap = container.querySelector('[data-testid="cat-part-markdown-editor-wrap"]')
    const custCb = container.querySelector('[data-testid="cat-part-customer-selectable"]')
    const mdInput = container.querySelector('[data-testid="cat-part-job-description"]')
    const mdPreview = container.querySelector('[data-testid="cat-part-markdown-preview"]')

    // Hidden by default when Show on Customer Menu is unchecked
    expect(mdWrap.style.display).toBe('none')

    // Checking Show on Customer Menu reveals the large Markdown editor & live preview
    custCb.checked = true
    custCb.dispatchEvent(new Event('change', { bubbles: true }))
    expect(mdWrap.style.display).toBe('block')

    // Typing Markdown updates the live preview underneath and strips raw <script>
    vi.useFakeTimers()
    try {
      mdInput.value = '## Full Tune-Up\n\n- **Brake adjustment**\n- Gear indexing\n<script>window.__MD_XSS__=1</script>'
      mdInput.dispatchEvent(new Event('input', { bubbles: true }))
      vi.advanceTimersByTime(120)
    } finally {
      vi.useRealTimers()
    }
    expect(mdPreview.innerHTML).toContain('Full Tune-Up')
    expect(mdPreview.innerHTML).toContain('<strong>Brake adjustment</strong>')
    expect(mdPreview.querySelector('script')).toBeNull()

    // Saving the part persists the Markdown description and Customer Menu flag
    container.querySelector('#cat-part-title').value = 'Full Tune-Up'
    container.querySelector('#cat-part-item-price').value = '0'
    container.querySelector('#cat-part-labour-price').value = '60'
    container.querySelector('[data-testid="btn-save-catalogue-part"]').click()
    await new Promise((r) => setTimeout(r, 80))

    const saved = localFirst.state.parts.find((p) => p.title === 'Full Tune-Up')
    expect(saved).toBeDefined()
    expect(saved.customerSelectable).toBe(true)
    expect(saved.jobDescription).toContain('**Brake adjustment**')

    // Clicking Edit on that Customer Menu part re-opens the editor visible with its Markdown & preview
    container.querySelector(`[data-testid="btn-edit-part-${saved.id}"]`).click()
    expect(
      container.querySelector('[data-testid="cat-part-markdown-editor-wrap"]').style.display
    ).toBe('block')
    expect(container.querySelector('[data-testid="cat-part-job-description"]').value).toContain(
      '## Full Tune-Up'
    )
    expect(container.querySelector('[data-testid="cat-part-markdown-preview"]').innerHTML).toContain(
      '<strong>Brake adjustment</strong>'
    )

    cleanup()
  })

  it('merges additional pages and parts from both devices and prompts the user to resolve conflicting Shop Name and Opening Hours', async () => {
    // Device B (local) has its own shop name, opening hours, part, and page
    localFirst.setRole('shop', {
      displayName: 'Bob Local',
      shopName: 'Bikefix North',
      openingHours: 'Tue-Sat 08:00-17:00',
      geohash: 'gcpvj0du'
    })
    await localFirst.savePart({
      id: 'p_north_only',
      title: 'North Branch Chain Lube',
      itemPrice: 9,
      labourPrice: 0,
      customerSelectable: true
    })
    await localFirst.saveShopPage({
      id: 'sp_north_only',
      url: '/north',
      title: 'North Branch Info',
      content: 'North London workshop details'
    })
    const localBefore = localFirst.getPayloadFromState()

    // Device A (remote) has a DIFFERENT shop name, DIFFERENT opening hours, AND its own part + page
    const remotePayload = {
      version: 3,
      updatedAt: Date.now() + 5000,
      role: 'shop',
      profile: {
        displayName: 'Alice Remote',
        shopName: 'Bikefix Central',
        shopId: 'shop_bikefix_central',
        openingHours: 'Mon-Fri 09:00-18:00',
        geohash: 'gcpvj0du'
      },
      parts: [
        {
          id: 'p_central_only',
          shopId: 'shop_bikefix_central',
          title: 'Central Branch Brake Bleed',
          itemPrice: 15,
          labourPrice: 30,
          price: 45,
          customerSelectable: true,
          updatedAt: Date.now() + 5000
        }
      ],
      privateParts: {
        p_central_only: {
          partId: 'p_central_only',
          shopId: 'shop_bikefix_central',
          cost: 6,
          updatedAt: Date.now() + 5000
        }
      },
      shopPages: [
        {
          id: 'sp_central_only',
          shopId: 'shop_bikefix_central',
          shopName: 'Bikefix Central',
          url: '/central',
          title: 'Central Branch Info',
          content: 'Central London workshop details',
          published: true,
          updatedAt: Date.now() + 5000
        }
      ],
      bikes: [],
      jobs: [],
      deletedBikeIds: [],
      deletedPartIds: [],
      deletedShopPageIds: [],
      deletedJobIds: [],
      updateLog: []
    }

    // 1. Merge combines BOTH parts and BOTH pages under one unified shopId
    const merged = localFirst.mergeStatePayloads(localBefore, remotePayload)
    expect(merged.parts.map((p) => p.id).sort()).toEqual(['p_central_only', 'p_north_only'])
    expect(merged.shopPages.map((p) => p.id).sort()).toEqual(['sp_central_only', 'sp_north_only'])
    expect(new Set(merged.parts.map((p) => p.shopId)).size).toBe(1)
    expect(new Set(merged.shopPages.map((p) => p.shopId)).size).toBe(1)

    // 2. Conflict detector flags both Shop Name and Opening Hours
    const conflicts = localFirst.detectSyncProfileConflicts(localBefore, remotePayload, merged)
    expect(conflicts).not.toBeNull()
    expect(conflicts.fields.shopName).toEqual({
      local: 'Bikefix North',
      remote: 'Bikefix Central',
      current: 'Bikefix Central'
    })
    expect(conflicts.fields.openingHours).toEqual({
      local: 'Tue-Sat 08:00-17:00',
      remote: 'Mon-Fri 09:00-18:00',
      current: 'Mon-Fri 09:00-18:00'
    })

    // 3. Render SyncView conflict prompt and choose local shopName + remote openingHours
    localFirst.applyPayloadToState(merged)
    localFirst.saveState(true)
    localFirst.pendingProfileConflicts = conflicts

    const syncContainer = document.createElement('div')
    renderSyncView(syncContainer, {})
    expect(syncContainer.querySelector('[data-testid="profile-conflict-card"]')).not.toBeNull()

    syncContainer.querySelector('[data-testid="conflict-choice-shopName-local"]').checked = true
    syncContainer.querySelector('[data-testid="conflict-choice-openingHours-remote"]').checked = true
    syncContainer.querySelector('[data-testid="btn-resolve-profile-conflicts"]').click()

    expect(localFirst.pendingProfileConflicts).toBeNull()
    expect(syncContainer.querySelector('[data-testid="profile-conflict-card"]')).toBeNull()
    expect(localFirst.state.profile.shopName).toBe('Bikefix North')
    expect(localFirst.state.profile.shopId).toBe('shop_bikefix_north')
    expect(localFirst.state.profile.openingHours).toBe('Mon-Fri 09:00-18:00')
    // Device-local displayName stays untouched!
    expect(localFirst.state.profile.displayName).toBe('Bob Local')
    // ALL merged parts AND ALL merged pages remain visible under the chosen shopId!
    expect(localFirst.getPartsCatalogue().map((p) => p.id).sort()).toEqual([
      'p_central_only',
      'p_north_only'
    ])
    expect(localFirst.getShopPages().map((p) => p.id).sort()).toEqual([
      'sp_central_only',
      'sp_north_only'
    ])

    // 4. Fresh empty device pairing produces NO conflict prompt
    expect(
      localFirst.detectSyncProfileConflicts({ profile: { shopName: '', openingHours: '' } }, remotePayload)
    ).toBeNull()
  })

  it('patches JobView services and total in-place on quick-add and delete without replacing chat or search DOM nodes', async () => {
    localFirst.setRole('shop', {
      displayName: 'Alex',
      shopName: 'Patch Cycles',
      shopId: 'shop_patch_cycles'
    })
    await localFirst.savePart({
      id: 'part_patch_tube',
      title: 'Inner Tube 700c',
      category: 'Tyres',
      itemPrice: 8,
      labourPrice: 12,
      customerSelectable: true
    })
    await localFirst.saveJob({
      id: 'job_patch_1',
      name: 'Commuter Service',
      status: 'ToDo',
      services: []
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const cleanup = renderJobView(container, {}, { id: 'job_patch_1' })
    try {
      const chatElBefore = container.querySelector('#job-chat-messages')
      const searchElBefore = container.querySelector('#detail-part-search')
      expect(chatElBefore).not.toBeNull()
      expect(searchElBefore).not.toBeNull()

      const quickAddBtn = container.querySelector('[data-detail-quick-add-part="part_patch_tube"]')
      expect(quickAddBtn).not.toBeNull()
      quickAddBtn.click()

      await vi.waitFor(() => {
        expect(container.querySelector('[data-job-section="services-list"]').textContent).toContain(
          'Inner Tube 700c'
        )
        expect(container.querySelector('[data-testid="job-overall-total"]').textContent).toContain('20')
      })

      // Chat container and search input must remain the exact same DOM node instances
      expect(container.querySelector('#job-chat-messages')).toBe(chatElBefore)
      expect(container.querySelector('#detail-part-search')).toBe(searchElBefore)

      // Long-press / delete via service row context menu also patches in-place
      const row = container.querySelector('.services-table tbody tr[data-service-index="0"]')
      expect(row).not.toBeNull()
      row.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      const delBtn = container.querySelector('[data-testid="service-context-delete"]')
      expect(delBtn).not.toBeNull()
      delBtn.click()

      await vi.waitFor(() => {
        expect(container.querySelector('[data-job-section="services-list"]').textContent).not.toContain(
          'Inner Tube 700c'
        )
        expect(container.querySelector('[data-testid="job-overall-total"]').textContent).toContain('0')
      })
      expect(container.querySelector('#job-chat-messages')).toBe(chatElBefore)
      expect(container.querySelector('#detail-part-search')).toBe(searchElBefore)
    } finally {
      cleanup?.()
      container.remove()
    }
  })

})
