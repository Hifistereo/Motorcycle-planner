import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RouteRequest } from '../src/routing/provider'
import type { RouteResult } from '../src/types'

const mocks = vi.hoisted(() => ({ route: vi.fn(), verifyProfileParams: vi.fn(async (_req: RouteRequest) => true), capabilities: vi.fn(async () => ({})) }))
vi.mock('../src/routing/brouter/client', () => ({ BRouterClient: class {
  route = mocks.route
  verifyProfileParams = mocks.verifyProfileParams
  capabilities = mocks.capabilities
} }))
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); mocks.route.mockReset() })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers() })
const points = [{ id: 'start', lon: 24.1052, lat: 56.9496 }, { id: 'end', lon: 24.349, lat: 56.82 }]
it('loads saved options and gives legacy saved routes the disabled default', async () => {
  const { usePlanner } = await import('../src/state/store')
  const options = { allowOutAndBack: true, maxOutAndBackM: 12500 }
  const entry = { id: 'saved', name: 'Saved', savedAt: 1, waypoints: points, criteria: usePlanner.getState().criteria }
  usePlanner.setState({ savedRoutes: [{ ...entry, roundTripOptions: options }] })
  usePlanner.getState().loadSaved('saved')
  expect(usePlanner.getState().roundTripOptions).toEqual(options)
  usePlanner.setState({ savedRoutes: [entry] })
  usePlanner.getState().loadSaved('saved')
  expect(usePlanner.getState().roundTripOptions.allowOutAndBack).toBe(false)
})

it('changing round-trip options cancels an in-flight generation', async () => {
  mocks.route.mockImplementation(() => new Promise(() => {}))
  const { usePlanner } = await import('../src/state/store')
  usePlanner.getState().setWaypoints([points[0]!])
  void usePlanner.getState().generate({ targetDistanceM: 100000, direction: 'any' })
  await vi.advanceTimersByTimeAsync(0)
  usePlanner.getState().setRoundTripOptions({ allowOutAndBack: true })
  expect((mocks.route.mock.calls[0]![0] as RouteRequest).signal?.aborted).toBe(true)
  expect(usePlanner.getState().generation.running).toBe(false)
})

it('clearing cancels routing and ignores a late response', async () => {
  let finish!: (result: RouteResult) => void
  mocks.route.mockImplementation(() => new Promise<RouteResult>((resolve) => { finish = resolve }))
  const { usePlanner } = await import('../src/state/store')
  usePlanner.getState().setWaypoints(points)
  await vi.advanceTimersByTimeAsync(350)
  expect(usePlanner.getState().routing).toBe(true)
  usePlanner.getState().clearWaypoints()
  expect((mocks.route.mock.calls[0]![0] as RouteRequest).signal?.aborted).toBe(true)
  finish({ coordinates: [[24.1, 56.9], [24.3, 56.8]], distance: 20000, segments: [] })
  await vi.advanceTimersByTimeAsync(0)
  expect(usePlanner.getState().routing).toBe(false)
  expect(usePlanner.getState().route).toBeUndefined()
  expect(usePlanner.getState().waypoints).toEqual([])
})

it('a cleared plan can be brought back until the next one begins', async () => {
  mocks.route.mockImplementation(() => new Promise(() => {}))
  const { usePlanner } = await import('../src/state/store')
  const planner = usePlanner.getState
  planner().clearWaypoints()
  expect(planner().cleared).toBeUndefined()

  const via = { id: 'via', lon: 24.2, lat: 56.9, name: 'Ogre', role: 'shaping' as const }
  planner().setWaypoints([points[0]!, via, points[1]!])
  usePlanner.setState({ routeHeading: 90 })
  const before = planner().waypoints
  planner().clearWaypoints()
  expect(planner().waypoints).toEqual([])
  planner().undoClear()
  expect(planner().waypoints).toEqual(before)
  expect(planner().routeHeading).toBe(90)
  expect(planner().routing).toBe(true)
  expect(planner().cleared).toBeUndefined()

  planner().clearWaypoints()
  planner().addWaypoint(24, 57)
  planner().undoClear()
  expect(planner().waypoints).toHaveLength(1)
})

it('refuses a point out of reach before asking the server, and leaves the plan alone', async () => {
  mocks.route.mockImplementation(() => new Promise(() => {}))
  const { usePlanner } = await import('../src/state/store')
  const planner = usePlanner.getState
  planner().addWaypoint(24.1052, 56.9496)
  planner().addWaypoint(21.01, 52.23) // Warsaw, 560 km away
  expect(planner().waypoints).toHaveLength(1)
  expect(planner().refused).toMatchObject({ lon: 21.01, lat: 52.23, index: 1 })
  await vi.advanceTimersByTimeAsync(1000)
  expect(mocks.route).not.toHaveBeenCalled()

  planner().addWaypoint(25.28, 54.69)
  expect(planner().refused).toBeUndefined()
  const before = planner().waypoints
  expect(planner().moveWaypoint(before[1]!.id, 21.01, 52.23)).toBe(false)
  expect(planner().waypoints).toBe(before)
  planner().insertWaypoint(1, 21.01, 52.23)
  expect(planner().waypoints).toBe(before)
  expect(planner().refused).toMatchObject({ index: 1 })
  expect(planner().moveWaypoint(before[1]!.id, 25.3, 54.7)).toBe(true)
  expect(planner().refused).toBeUndefined()

  // Plans made elsewhere are opened whole.
  planner().setWaypoints([points[0]!, { id: 'warsaw', lon: 21.01, lat: 52.23 }])
  expect(planner().waypoints).toHaveLength(2)
})

it('editing aborts the old request before the debounce elapses', async () => {
  mocks.route.mockImplementation(() => new Promise(() => {}))
  const { usePlanner } = await import('../src/state/store')
  usePlanner.getState().setWaypoints(points)
  await vi.advanceTimersByTimeAsync(350)
  usePlanner.getState().moveWaypoint('end', 24.4, 56.8)
  expect((mocks.route.mock.calls[0]![0] as RouteRequest).signal?.aborted).toBe(true)
  expect(mocks.route).toHaveBeenCalledTimes(1)
})

const line: RouteResult = { coordinates: [[24.1, 56.9], [24.2, 56.9], [24.3, 56.8]], distance: 20000, segments: [] }

it('recalculates once the server turns out to ignore the criteria', async () => {
  mocks.route.mockResolvedValue(line)
  mocks.verifyProfileParams.mockResolvedValueOnce(false)
  const { usePlanner } = await import('../src/state/store')
  usePlanner.getState().setWaypoints(points)
  await vi.advanceTimersByTimeAsync(400)
  // The first answer was calculated with default criteria, so it cannot stand.
  expect(mocks.route).toHaveBeenCalledTimes(2)
  expect(usePlanner.getState()).toMatchObject({ degradedProfileParams: true, routing: false, route: line })
})

it('sends a loop heading again on recalculation, until its points are edited', async () => {
  mocks.route.mockResolvedValue(line)
  const { usePlanner } = await import('../src/state/store')
  const heading = () => (mocks.route.mock.lastCall![0] as RouteRequest).heading
  usePlanner.setState({ savedRoutes: [{ id: 's', name: 'Loop', savedAt: 1, waypoints: points, criteria: usePlanner.getState().criteria, heading: 30 }] })
  usePlanner.getState().loadSaved('s')
  await vi.advanceTimersByTimeAsync(400)
  expect(heading()).toBe(30)
  usePlanner.getState().setCriteria({ curviness: 10 })
  await vi.advanceTimersByTimeAsync(400)
  expect(heading()).toBe(30)
  usePlanner.getState().addWaypoint(24.5, 56.9)
  await vi.advanceTimersByTimeAsync(400)
  expect(heading()).toBeUndefined()
})

it('is ready to export only while the route matches the plan', async () => {
  mocks.route.mockResolvedValue(line)
  const { usePlanner } = await import('../src/state/store')
  const { isRouteReady } = await import('../src/state/routeReady')
  const ready = () => isRouteReady(usePlanner.getState())
  usePlanner.getState().setWaypoints(points)
  expect(ready()).toBe(false)
  await vi.advanceTimersByTimeAsync(400)
  expect(ready()).toBe(true)
  usePlanner.getState().moveWaypoint('end', 24.4, 56.8)
  expect(ready()).toBe(false)
  mocks.route.mockRejectedValue(new Error('offline'))
  await vi.advanceTimersByTimeAsync(400)
  expect(usePlanner.getState().error).toBeTruthy()
  expect(ready()).toBe(false)
})

it('a loop search stops the server check instead of queueing behind it, and the check runs later', async () => {
  mocks.route.mockResolvedValue(line)
  mocks.verifyProfileParams.mockClear()
  mocks.verifyProfileParams.mockImplementationOnce((req) => new Promise((resolve) => {
    req.signal?.addEventListener('abort', () => resolve(true))
  }))
  const { usePlanner } = await import('../src/state/store')
  usePlanner.getState().setWaypoints(points)
  await vi.advanceTimersByTimeAsync(400)
  const { signal } = mocks.verifyProfileParams.mock.calls[0]![0]
  expect(signal?.aborted).toBe(false)
  mocks.route.mockImplementation(() => new Promise(() => {}))
  void usePlanner.getState().generate({ targetDistanceM: 100000, direction: 'any' })
  await vi.advanceTimersByTimeAsync(0)
  expect(signal?.aborted).toBe(true)
  mocks.route.mockResolvedValue(line)
  usePlanner.getState().moveWaypoint('end', 24.5, 56.8)
  await vi.advanceTimersByTimeAsync(400)
  expect(mocks.verifyProfileParams).toHaveBeenCalledTimes(2)
})

it('gets the server ready on the first tap, and shrugs if that fails', async () => {
  mocks.capabilities.mockClear()
  mocks.capabilities.mockRejectedValueOnce(new Error('refused'))
  const { usePlanner } = await import('../src/state/store')
  usePlanner.getState().addWaypoint(24.1, 56.9)
  await vi.advanceTimersByTimeAsync(400)
  expect(mocks.capabilities).toHaveBeenCalledTimes(1)
  expect(usePlanner.getState().error).toBeUndefined()
})
