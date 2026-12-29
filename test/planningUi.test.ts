// @vitest-environment happy-dom
import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RoundTripCandidate, RoundTripRequest } from '../src/generate/roundTrip'
import type { RouteRequest } from '../src/routing/provider'
import type { RouteResult } from '../src/types'
import { nextAction } from '../src/state/nextAction'
import { isRouteReady } from '../src/state/routeReady'
import { useRide } from '../src/state/ride'
import { usePlanner } from '../src/state/store'
import { ActionBar } from '../src/ui/ActionBar'
import { PlanningOverlay, RoutingCard } from '../src/ui/PlanningOverlay'

const mocks = vi.hoisted(() => ({ route: vi.fn(), verify: vi.fn(async () => true), generate: vi.fn() }))
vi.mock('../src/routing/brouter/client', () => ({ BRouterClient: class {
  route = mocks.route
  verifyProfileParams = mocks.verify
  capabilities = async () => ({})
} }))
vi.mock('../src/generate/roundTrip', async (original) => ({ ...await original<object>(), generateRoundTrip: mocks.generate }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const points = [{ id: 'a', lon: 24.1, lat: 56.95 }, { id: 'b', lon: 24.35, lat: 56.82 }]
const line: RouteResult = { coordinates: [[24.1, 56.95], [24.35, 56.82]], distance: 42_000, duration: 3000, segments: [] }
const loop = (id: string) => ({ id, withinOutAndBackLimit: true }) as unknown as RoundTripCandidate
const initial = usePlanner.getState()
const planner = usePlanner.getState

let host: HTMLElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  mocks.route.mockReset().mockResolvedValue(line)
  mocks.verify.mockReset().mockResolvedValue(true)
  mocks.generate.mockReset()
  usePlanner.setState(initial, true)
  useRide.setState({ stage: 'none', next: undefined })
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => { planner().clearWaypoints(); root.unmount() })
  host.remove()
  vi.clearAllTimers()
  vi.useRealTimers()
})

const show = (element: ReactElement) => act(() => root.render(element))
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const change = (fn: () => void) => act(async () => { fn(); await vi.advanceTimersByTimeAsync(0) })

/** A search that answers only when told to. */
function search() {
  const calls: { req: RoundTripRequest; finish: (c: RoundTripCandidate[]) => void; fail: (e: Error) => void }[] = []
  mocks.generate.mockImplementation((_provider: unknown, req: RoundTripRequest) =>
    new Promise((finish, fail) => calls.push({ req, finish, fail })))
  return calls
}
const generate = () => void planner().generate({ targetDistanceM: 100_000, direction: 'any' })

describe('action bar', () => {
  const onTogglePanel = vi.fn()
  const onShowResults = vi.fn()
  const bar = (placement: 'bottom' | 'sidebar' | 'floating' = 'bottom', panelOpen = true) =>
    show(createElement(ActionBar, { placement, panelOpen, onTogglePanel, onShowResults }))
  const main = () => host.querySelector<HTMLButtonElement>('.action-bar__main')!
  const label = () => main().getAttribute('aria-label')
  const inert = () => main().getAttribute('aria-disabled') === 'true'
  beforeEach(() => { onTogglePanel.mockReset(); onShowResults.mockReset() })

  it('asks for points, and makes room for the map only where the panel is in the way', async () => {
    bar()
    expect(label()).toBe('Add a destination')
    expect(main().textContent).toContain('start, then finish')
    await change(() => planner().setWaypoints([points[0]!]))
    expect(label()).toBe('Add a destination')
    expect(main().textContent).toContain('Tap the map, up to 320 km away')
    main().click()
    expect(onTogglePanel).toHaveBeenCalledTimes(1)
    bar('bottom', false)
    expect(inert()).toBe(true)
    bar('sidebar')
    expect(inert()).toBe(true)
  })

  it('goes from planning to navigation, and back at the first edit', async () => {
    bar()
    await change(() => planner().setWaypoints(points))
    expect(label()).toBe('Planning route…')
    expect(inert()).toBe(true)
    await change(() => main().click())
    expect(useRide.getState().stage).toBe('none')
    await wait(400)
    expect(label()).toBe('Start navigation')
    expect(main().textContent).toContain('42 km · 50 min')
    await change(() => planner().moveWaypoint('b', 24.4, 56.8))
    expect(label()).toBe('Planning route…')
    await change(() => main().click())
    expect(useRide.getState().stage).toBe('none')
    await wait(400)
    await change(() => main().click())
    expect(useRide.getState().stage).toBe('setup')
    expect(useRide.getState().next?.route).toBe(planner().route)
  })

  it('names the failure and calculates again on request', async () => {
    mocks.route.mockRejectedValueOnce(new Error('down'))
    bar()
    await change(() => planner().setWaypoints(points))
    await wait(400)
    expect(label()).toBe('Retry route calculation')
    expect(host.querySelector('[role=alert]')?.textContent).toContain('Routing failed')
    await change(() => main().click())
    await wait(0)
    expect(label()).toBe('Start navigation')
    expect(host.querySelector('[role=alert]')).toBeNull()
  })

  it('leads to unchosen suggestions, never past them to the old route', async () => {
    const calls = search()
    bar()
    await change(() => planner().setWaypoints(points))
    await wait(400)
    await change(generate)
    expect(label()).toBe('Planning route…')
    await change(() => calls[0]!.req.onResults!([loop('1')], 'searching', 1))
    expect(label()).toBe('Choose route (1)')
    expect(main().textContent).toContain('Still searching for more')
    await change(() => calls[0]!.finish([loop('1'), loop('2')]))
    expect(label()).toBe('Choose route (2)')
    expect(main().textContent).not.toContain('Still searching')
    await change(() => main().click())
    expect(onShowResults).toHaveBeenCalledTimes(1)
    expect(useRide.getState().stage).toBe('none')
    await change(() => planner().dismissCandidates())
    expect(label()).toBe('Start navigation')
  })
})

it('offers navigation only for a route isRouteReady accepts', () => {
  const none = { running: false, done: 0, total: 0, candidates: [] }
  for (const waypoints of [[], points.slice(0, 1), points])
    for (const route of [undefined, { ...line, coordinates: [] }, line])
      for (const routing of [false, true])
        for (const error of [undefined, 'down'])
          for (const generation of [none, { ...none, running: true }, { ...none, candidates: [loop('1')] }]) {
            const state = { waypoints, route, routing, error, generation }
            expect(nextAction(state) === 'start').toBe(isRouteReady(state))
          }
})

describe('planning card', () => {
  const text = () => host.textContent
  it('spares quick answers and rapid edits a flash', async () => {
    let finish!: (r: RouteResult) => void
    mocks.route.mockImplementation(() => new Promise((resolve) => { finish = resolve }))
    show(createElement(RoutingCard))
    await change(() => planner().setWaypoints(points))
    for (let i = 0; i < 5; i++) {
      await wait(400)
      expect(text()).toBe('')
      await change(() => planner().moveWaypoint('b', 24.4 + i / 100, 56.8))
    }
    await wait(430)
    expect(text()).toBe('')
    await wait(40)
    expect(text()).toBe('Planning route…')
    await wait(6100)
    expect(text()).toContain('Still calculating. Some routes take longer.')
    await change(() => finish(line))
    await wait(0)
    expect(text()).toBe('')
  })

  it('goes away when the route fails', async () => {
    let fail!: (e: Error) => void
    mocks.route.mockImplementation(() => new Promise((_, reject) => { fail = reject }))
    show(createElement(RoutingCard))
    await change(() => planner().setWaypoints(points))
    await wait(500)
    expect(text()).toContain('Planning route…')
    await change(() => fail(new Error('down')))
    expect(text()).toBe('')
  })
})

describe('search overlay', () => {
  it('names the real phase and the requests, without promising progress', async () => {
    const calls = search()
    await change(() => planner().setWaypoints([points[0]!]))
    await change(generate)
    show(createElement(PlanningOverlay))
    expect(host.textContent).toContain('Planning your route')
    expect(host.textContent).toContain('Searching for loops…')
    expect(host.textContent).toContain('0 of at most 8 server requests used')
    await change(() => calls[0]!.req.onResults!([], 'adjusting', 5))
    await wait(9000)
    expect(host.textContent).toContain('Adjusting distance…')
    expect(host.textContent).toContain('9 s so far')
    expect(host.textContent).toContain('5 of at most 8 server requests used, including retries and adjustments')
    expect(host.textContent).not.toMatch(/%|route \d/)
    expect(host.querySelector('[role=progressbar], progress')).toBeNull()
    expect(document.activeElement?.textContent).toBe('Cancel')
  })

  it.each(['button', 'Escape'])('cancels with %s, keeps the finished route and ignores late answers', async (how) => {
    const calls = search()
    await change(() => planner().setWaypoints(points))
    await wait(400)
    const before = planner().route
    await change(generate)
    show(createElement(PlanningOverlay))
    await change(() => {
      const cancel = host.querySelector('button')!
      if (how === 'button') cancel.click()
      else cancel.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(planner().generation.running).toBe(false)
    expect(calls[0]!.req.signal?.aborted).toBe(true)
    expect(nextAction(planner())).toBe('start')
    await change(() => { calls[0]!.req.onProgress!(3, 8); calls[0]!.req.onResults!([loop('late')], 'searching', 3) })
    await change(() => calls[0]!.finish([loop('late')]))
    expect(planner().generation).toEqual({ running: false, done: 0, total: 0, candidates: [] })
    expect(planner().route).toBe(before)
    expect(mocks.route).toHaveBeenCalledTimes(1)
  })

  it('a late failure of a cancelled search is ignored too', async () => {
    const calls = search()
    await change(() => planner().setWaypoints([points[0]!]))
    await change(generate)
    await change(() => planner().dismissCandidates())
    await change(() => calls[0]!.fail(new Error('late')))
    expect(planner().generation.error).toBeUndefined()
  })

  it('an answer to an earlier search does not end the present one', async () => {
    const calls = search()
    await change(() => planner().setWaypoints([points[0]!]))
    await change(generate)
    await change(generate)
    await change(() => calls[0]!.finish([loop('old')]))
    expect(planner().generation).toMatchObject({ running: true, candidates: [] })
  })

  it('cancelling brings back a route the search had interrupted', async () => {
    search()
    mocks.route.mockImplementationOnce(() => new Promise(() => {}))
    await change(() => planner().setWaypoints(points))
    await wait(400)
    await change(generate)
    expect((mocks.route.mock.calls[0]![0] as RouteRequest).signal?.aborted).toBe(true)
    await change(() => planner().dismissCandidates())
    await wait(0)
    expect(mocks.route).toHaveBeenCalledTimes(2)
    expect(nextAction(planner())).toBe('start')
  })
})

it('does not take a line that was being recalculated for the route of the plan', async () => {
  search()
  await change(() => planner().setWaypoints(points))
  await wait(400)
  // As after learning that the server had ignored the criteria.
  mocks.route.mockImplementationOnce(() => new Promise(() => {}))
  await change(() => planner().recalculate())
  await change(generate)
  expect(planner().route).toBeUndefined()
  await change(() => planner().dismissCandidates())
  await wait(0)
  expect(mocks.route).toHaveBeenCalledTimes(3)
  expect(nextAction(planner())).toBe('start')
})
