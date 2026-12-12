// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import localFirst from '../localFirst.js'
import { getContextNavigationItems } from '../views/contextNavigation.js'
import { resetTestEnv } from './testSetup.js'

describe('Context navigation menu', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('shows role-appropriate links and includes the shop page count', async () => {
    localFirst.setRole('shop', { displayName: 'Bike Shop' })
    expect(getContextNavigationItems(localFirst)).toEqual([
      {
        id: 'role',
        label: 'Bike Shop Owner (Bike Shop)',
        icon: '&#128295;',
        href: '/jobs?switchRole=1'
      },
      { id: 'customers', label: 'Customers', href: '/customers' },
      { id: 'parts', label: 'Parts', href: '/parts' },
      { id: 'pages', label: 'Pages (0)', href: '/pages' },
      { id: 'profile', label: 'Profile', href: '/profile' },
      { id: 'sync', label: 'Sync', href: '/sync' },
      { id: 'options', label: 'Options', href: '/options' }
    ])
    await localFirst.saveShopPage({
      id: 'context_menu_page',
      url: '/about',
      title: 'About the shop',
      content: 'Bike repairs'
    })
    expect(getContextNavigationItems(localFirst).find((item) => item.id === 'pages').label).toBe(
      'Pages (1)'
    )

    localFirst.setRole('receptionist', { displayName: 'Receptionist' })
    expect(getContextNavigationItems(localFirst).map((item) => item.id)).toEqual([
      'role',
      'customers',
      'parts',
      'profile',
      'sync',
      'options'
    ])

    localFirst.setRole('mechanic', { displayName: 'Mechanic' })
    expect(getContextNavigationItems(localFirst).map((item) => item.id)).toEqual([
      'role',
      'parts',
      'profile',
      'sync',
      'options'
    ])

    localFirst.setRole('customer', { displayName: 'Customer' })
    expect(getContextNavigationItems(localFirst).map((item) => item.id)).toEqual([
      'role',
      'profile',
      'sync',
      'options'
    ])
  })

  it('hides the menu links until a role is selected', () => {
    expect(getContextNavigationItems(localFirst)).toEqual([])
  })
})
