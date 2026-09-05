import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { RouteRequest } from '../src/routing/provider'
import type { RouteResult } from '../src/types'

const mocks = vi.hoisted(() => ({ route: vi.fn(), verifyProfileParams: vi.fn(async () => true) }))
vi.mock('../src/routing/brouter/client', () => ({ BRouterClient: class {
  route = mocks.route
  verifyProfileParams = mocks.verifyProfileParams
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

it('editing aborts the old request before the debounce elapses', async () => {
  mocks.route.mockImplementation(() => new Promise(() => {}))
  const { usePlanner } = await import('../src/state/store')
  usePlanner.getState().setWaypoints(points)
  await vi.advanceTimersByTimeAsync(350)
  usePlanner.getState().moveWaypoint('end', 24.4, 56.8)
  expect((mocks.route.mock.calls[0]![0] as RouteRequest).signal?.aborted).toBe(true)
  expect(mocks.route).toHaveBeenCalledTimes(1)
})
