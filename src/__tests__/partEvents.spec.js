// @vitest-environment jsdom
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestEnv } from './testSetup.js'
import localFirst from '../localFirst.js'
import { derivePartStates, createPartEventsFromAwaiting } from '../core/partEvents.js'
import { renderAwaitingPartsHtml } from '../views/jobs/AwaitingPartsPanel.js'
import { renderJobView } from '../views/JobView.js'

function makeJob(overrides = {}) {
  return {
    id: 'job_part_events',
    name: 'Part Events Test',
    status: 'AwaitingParts',
    services: [],
    awaitingParts: [],
    partEvents: [],
    updatedAt: 1000,
    Booked: '1',
    ToDo: '2',
    AwaitingParts: '3',
    ...overrides
  }
}

function makePayload(job) {
  return {
    ...localFirst.getPayloadFromState(),
    jobs: [job],
    updatedAt: job.updatedAt || 1
  }
}

describe('part event log', () => {
  beforeEach(() => {
    resetTestEnv()
  })

  it('records requests, orders and arrivals as job events and derives awaiting state', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Part Events Cycles' })
    await localFirst.savePart({
      id: 'part_pe_brakes',
      title: 'Brake Pads',
      itemPrice: 20,
      labourPrice: 5
    })
    await localFirst.saveJob({
      id: 'job_pe_lifecycle',
      name: 'Brompton C Line',
      status: 'ToDo',
      services: []
    })
    await localFirst.updateJobStatus('job_pe_lifecycle', 'AwaitingParts', 'Waiting for parts')

    await localFirst.addJobAwaitingPart('job_pe_lifecycle', {
      partId: 'part_pe_brakes',
      title: 'Brake Pads',
      num: 1
    })
    let job = localFirst.state.jobs.find((j) => j.id === 'job_pe_lifecycle')
    expect(job.partEvents.map((event) => event.type)).toEqual(['request'])
    expect(job.awaitingParts).toHaveLength(1)
    expect(job.awaitingParts[0]).toMatchObject({
      partId: 'part_pe_brakes',
      num: 1,
      status: 'needs_order'
    })

    await localFirst.setJobAwaitingPartStatus('job_pe_lifecycle', 'id:part_pe_brakes', 'ordered')
    job = localFirst.state.jobs.find((j) => j.id === 'job_pe_lifecycle')
    expect(job.partEvents.map((event) => event.type)).toEqual(['request', 'order'])
    expect(job.awaitingParts[0].status).toBe('ordered')

    await localFirst.setJobAwaitingPartStatus('job_pe_lifecycle', 'id:part_pe_brakes', 'arrived')
    job = localFirst.state.jobs.find((j) => j.id === 'job_pe_lifecycle')
    expect(job.partEvents.map((event) => event.type)).toEqual([
      'request',
      'order',
      'arrival'
    ])
    expect(job.awaitingParts).toBeUndefined()
    expect(
      job.services.some(
        (service) => service.partId === 'part_pe_brakes' && service.num === 1
      )
    ).toBe(true)
    expect(derivePartStates(job).find((state) => state.key === 'id:part_pe_brakes').status).toBe(
      'arrived'
    )
  })

  it('increments quantity with an amendment instead of adding a second order', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Part Events Cycles' })
    await localFirst.savePart({ id: 'part_pe_tube', title: 'Inner Tube', itemPrice: 5 })
    await localFirst.saveJob({ id: 'job_pe_qty', name: 'Brompton D Line', status: 'ToDo', services: [] })

    await localFirst.addJobAwaitingPart('job_pe_qty', {
      partId: 'part_pe_tube',
      title: 'Inner Tube',
      num: 1
    })
    await localFirst.addJobAwaitingPart('job_pe_qty', {
      partId: 'part_pe_tube',
      title: 'Inner Tube',
      num: 1
    })

    const job = localFirst.state.jobs.find((j) => j.id === 'job_pe_qty')
    expect(job.awaitingParts).toHaveLength(1)
    expect(job.awaitingParts[0].num).toBe(2)
    expect(job.partEvents).toHaveLength(2)
    expect(job.partEvents[1].amends).toBe(job.partEvents[0].id)
    expect(derivePartStates(job)[0].qty).toBe(2)
  })

  it('ignores duplicate open orders but applies explicit quantity amendments', () => {
    const key = 'id:part_pe_dup'
    const baseEvents = [
      {
        id: 'pe_order_1',
        type: 'order',
        key,
        partId: 'part_pe_dup',
        title: 'Duplicate Test',
        qty: 2,
        at: 1000,
        by: 'Alex'
      },
      {
        id: 'pe_order_2',
        type: 'order',
        key,
        partId: 'part_pe_dup',
        title: 'Duplicate Test',
        qty: 5,
        at: 2000,
        by: 'Sam'
      }
    ]
    const merged = derivePartStates(makeJob({ partEvents: baseEvents }))[0]
    expect(merged.qty).toBe(2)
    expect(merged.status).toBe('ordered')

    const amended = derivePartStates(
      makeJob({
        partEvents: [
          ...baseEvents,
          {
            id: 'pe_order_3',
            type: 'order',
            key,
            partId: 'part_pe_dup',
            title: 'Duplicate Test',
            qty: 5,
            at: 3000,
            by: 'Sam',
            amends: 'pe_order_1'
          }
        ]
      })
    )[0]
    expect(amended.qty).toBe(5)
    expect(amended.status).toBe('ordered')
  })

  it('prefers an arrival over a stale awaiting entry during merge', () => {
    const staleJob = makeJob({
      id: 'job_part_events_arrival',
      updatedAt: 1000,
      awaitingParts: [
        {
          partId: 'part_pe_legacy',
          title: 'Legacy Brake Pads',
          num: 1,
          status: 'ordered',
          addedAt: 900
        }
      ]
    })
    const arrivalJob = makeJob({
      id: 'job_part_events_arrival',
      updatedAt: 2000,
      awaitingParts: [],
      partEvents: [
        {
          id: 'pe_arrival_1',
          type: 'arrival',
          key: 'id:part_pe_legacy',
          partId: 'part_pe_legacy',
          title: 'Legacy Brake Pads',
          qty: 1,
          at: 1500,
          by: 'Sam'
        }
      ]
    })

    const merged = localFirst.mergeStatePayloads(makePayload(staleJob), makePayload(arrivalJob))
    const mergedJob = merged.jobs.find((job) => job.id === 'job_part_events_arrival')
    expect(mergedJob.partEvents.map((event) => event.type)).toEqual(['order', 'arrival'])
    expect(mergedJob.awaitingParts).toBeUndefined()
    const state = derivePartStates(mergedJob).find(
      (entry) => entry.key === 'id:part_pe_legacy'
    )
    expect(state.status).toBe('arrived')
  })

  it('seeds events from legacy awaiting parts when saving', async () => {
    localFirst.setRole('shop', { displayName: 'Alex', shopName: 'Part Events Cycles' })
    await localFirst.saveJob({
      id: 'job_pe_legacy_save',
      name: 'Brompton E Line',
      status: 'AwaitingParts',
      services: [],
      awaitingParts: [
        {
          partId: 'part_pe_legacy_save',
          title: 'Legacy Tube',
          num: 2,
          status: 'ordered',
          addedAt: Date.now()
        }
      ]
    })
    const job = localFirst.state.jobs.find((j) => j.id === 'job_pe_legacy_save')
    expect(job.partEvents).toHaveLength(1)
    expect(job.partEvents[0]).toMatchObject({
      type: 'order',
      key: 'id:part_pe_legacy_save',
      qty: 2
    })
    expect(job.awaitingParts[0]).toMatchObject({ num: 2, status: 'ordered' })
    expect(derivePartStates(job)[0].status).toBe('ordered')
  })

  it('does not offer to re-order a part after it has arrived', async () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    await localFirst.savePart({
      id: 'part_ui_guard',
      title: 'Guard Brake Pads',
      itemPrice: 10,
      labourPrice: 2,
      price: 12
    })
    await localFirst.saveJob({
      id: 'job_ui_guard',
      name: 'Guard Job',
      status: 'ToDo',
      services: [
        {
          id: 'svc_ui_guard',
          type: 'part',
          partId: 'part_ui_guard',
          title: 'Guard Brake Pads',
          itemPrice: 10,
          labourPrice: 2,
          price: 12,
          num: 1
        }
      ]
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const cleanup = renderJobView(container, {}, { id: 'job_ui_guard' })
    try {
      const row = container.querySelector('.services-table tbody tr')
      row.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 })
      )
      let menu = container.querySelector('[data-testid="service-context-menu"]')
      menu.querySelector('[data-testid="service-context-awaiting"]').click()
      await vi.waitFor(() => {
        expect(localFirst.getJobAwaitingParts('job_ui_guard')).toHaveLength(1)
      })
      await localFirst.setJobAwaitingPartStatus('job_ui_guard', 'id:part_ui_guard', 'arrived')
      await vi.waitFor(() => {
        expect(localFirst.getJobAwaitingParts('job_ui_guard')).toHaveLength(0)
      })

      const arrivedContainer = document.createElement('div')
      document.body.appendChild(arrivedContainer)
      const cleanupArrived = renderJobView(arrivedContainer, {}, { id: 'job_ui_guard' })
      try {
        const arrivedRow = arrivedContainer.querySelector('.services-table tbody tr')
        arrivedRow.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: 20,
            clientY: 20
          })
        )
        const arrivedMenu = arrivedContainer.querySelector('[data-testid="service-context-menu"]')
        const arrivedAction = arrivedMenu.querySelector(
          '[data-testid="service-context-already-arrived"]'
        )
        expect(arrivedAction).not.toBeNull()
        expect(arrivedAction.disabled).toBe(true)
        expect(
          arrivedMenu.querySelector('[data-testid="service-context-awaiting"]')
        ).toBeNull()
      } finally {
        cleanupArrived()
        arrivedContainer.remove()
      }
    } finally {
      cleanup()
      container.remove()
    }
  })

  it('removes a waiting part with the remove button and records the removal', async () => {
    localFirst.setRole('shop', { displayName: 'Marcus', shopName: 'Camden Cycles' })
    await localFirst.saveJob({
      id: 'job_ui_remove_part',
      name: 'Remove Job',
      status: 'ToDo',
      services: []
    })
    await localFirst.addJobAwaitingPart('job_ui_remove_part', {
      title: 'Inner Tube',
      num: 1
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    const cleanup = renderJobView(container, {}, { id: 'job_ui_remove_part' })
    try {
      await vi.waitFor(() => {
        expect(container.querySelector('[data-awaiting-part-remove]')).not.toBeNull()
      })
      container.querySelector('[data-awaiting-part-remove]').click()
      await vi.waitFor(() => {
        expect(localFirst.getJobAwaitingParts('job_ui_remove_part')).toHaveLength(0)
      })
      const job = localFirst.state.jobs.find((j) => j.id === 'job_ui_remove_part')
      expect(job.partEvents.map((event) => event.type)).toEqual(['request', 'remove'])
      expect(derivePartStates(job)).toHaveLength(0)
    } finally {
      cleanup()
      container.remove()
    }
  })

  it('builds events for a new job from its awaiting parts', () => {
    const events = createPartEventsFromAwaiting(
      [
        { partId: 'part_new_1', title: 'New Tube', num: 1, status: 'ordered' },
        { title: 'New Pad', num: 2, status: 'needs_order' }
      ],
      'Alex'
    )
    expect(events).toHaveLength(2)
    expect(events[0]).toMatchObject({
      type: 'order',
      key: 'id:part_new_1',
      partId: 'part_new_1',
      qty: 1,
      by: 'Alex'
    })
    expect(events[1]).toMatchObject({
      type: 'request',
      key: 'title:new pad',
      qty: 2,
      by: 'Alex'
    })
  })

  it('shows ordered-by metadata in the awaiting panel', () => {
    const job = makeJob({
      partEvents: [
        {
          id: 'pe_order_display',
          type: 'order',
          key: 'id:part_pe_display',
          partId: 'part_pe_display',
          title: 'Display Brake Pads',
          qty: 1,
          at: Date.now(),
          by: 'Alex'
        }
      ],
      awaitingParts: [
        {
          partId: 'part_pe_display',
          title: 'Display Brake Pads',
          num: 1,
          status: 'ordered'
        }
      ]
    })
    const html = renderAwaitingPartsHtml(job, { variant: 'detail', canEdit: true })
    expect(html).toContain('Ordered by Alex')
  })
})