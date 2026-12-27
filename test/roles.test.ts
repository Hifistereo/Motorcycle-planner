import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Waypoint } from '../src/types'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { decodeState, encodeState } from '../src/state/urlCodec'
import { buildSeeds, repairWaypoints, seedWaypoints } from '../src/generate/roundTrip'

const mocks = vi.hoisted(() => ({ route: vi.fn(() => new Promise(() => {})) }))
vi.mock('../src/routing/brouter/client', () => ({ BRouterClient: class {
  route = mocks.route
  verifyProfileParams = async () => true
  capabilities = async () => ({})
} }))

const at = (lat: number, role?: 'stop' | 'shaping'): Waypoint => ({ id: `p${lat}`, lon: 24, lat, ...(role ? { role } : {}) })
const plan = [at(56), at(56.1, 'shaping'), at(56.2), at(56.3)]
const roles = (points: Waypoint[]) => points.map((w) => w.role ?? 'stop')

function fakeStorage(): Storage {
  const data = new Map<string, string>()
  return { get length() { return data.size }, key: (i) => [...data.keys()][i] ?? null,
    getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v),
    removeItem: (k) => void data.delete(k), clear: () => data.clear() } as Storage
}
beforeEach(() => { vi.resetModules(); vi.useFakeTimers(); vi.stubGlobal('localStorage', fakeStorage()) })
afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); vi.unstubAllGlobals() })
const planner = async () => (await import('../src/state/store')).usePlanner

describe('where roles come from', () => {
  it('makes the points of a generated loop shaping points, repaired ones too', () => {
    const [seed] = buildSeeds({ start: at(56), targetDistanceM: 100_000, direction: 'any', criteria: DEFAULT_CRITERIA })
    const points = seedWaypoints(at(56), seed!)
    expect(roles(points)).toEqual(['stop', ...points.slice(1, -1).map(() => 'shaping'), 'stop'])
    const via = points[1]!
    const section = { outbound: { fromM: 0, toM: 900 }, inbound: { fromM: 900, toM: 1800 }, spur: true,
      tip: [via.lon, via.lat], junction: [via.lon + 0.02, via.lat] }
    const repaired = repairWaypoints({ waypoints: points,
      backtracking: { sections: [section] } } as unknown as Parameters<typeof repairWaypoints>[0])!
    expect(repaired[1]!.lon).toBeCloseTo(via.lon + 0.02)
    expect(roles(repaired)).toEqual(roles(points))
  })

  it('makes every point the rider places a stop', async () => {
    const store = await planner()
    for (const lat of [56, 56.1, 56.2]) store.getState().addWaypoint(24, lat)
    store.getState().insertWaypoint(1, 24.1, 56.05)
    expect(roles(store.getState().waypoints)).toEqual(['stop', 'stop', 'stop', 'stop'])
  })
})

describe('changing a role', () => {
  it('keeps the calculated route and the heading, and stores the plan', async () => {
    const store = await planner()
    store.getState().setWaypoints(plan)
    const route = { coordinates: [[24, 56], [24, 56.3]] as [number, number][], distance: 1, segments: [] }
    store.setState({ route, routing: false, routeHeading: 90 })
    await vi.advanceTimersByTimeAsync(0)
    mocks.route.mockClear()
    store.getState().setWaypointRole(store.getState().waypoints[2]!.id, 'shaping')
    expect(roles(store.getState().waypoints)).toEqual(['stop', 'shaping', 'shaping', 'stop'])
    expect(store.getState().route).toBe(route)
    expect(store.getState().routeHeading).toBe(90)
    const { loadDraft } = await import('../src/state/draft')
    expect(roles(loadDraft()!.waypoints)).toEqual(['stop', 'shaping', 'shaping', 'stop'])
  })

  it('never leaves the start or the finish optional', async () => {
    const store = await planner()
    store.getState().setWaypoints(plan)
    const [first, shaping] = store.getState().waypoints
    store.getState().setWaypointRole(first!.id, 'shaping')
    expect(roles(store.getState().waypoints)[0]).toBe('stop')
    store.getState().removeWaypoint(first!.id)
    expect(store.getState().waypoints[0]!.id).toBe(shaping!.id)
    expect(roles(store.getState().waypoints)).toEqual(['stop', 'stop', 'stop'])
  })
})

describe('keeping roles', () => {
  it('carries them through a link', () => {
    expect(roles(decodeState(encodeState(plan, DEFAULT_CRITERIA))!.waypoints)).toEqual(roles(plan))
  })

  it('reads every point of a link from before roles as a stop', () => {
    const old = plan.map(({ role: _role, ...w }) => w)
    const encoded = encodeState(old, DEFAULT_CRITERIA)
    expect(roles(decodeState(encoded)!.waypoints)).toEqual(['stop', 'stop', 'stop', 'stop'])
  })

  it('carries them through a saved route, and leaves older saved routes as they were', async () => {
    const store = await planner()
    store.getState().setWaypoints(plan)
    store.getState().saveCurrent('Mine')
    const { loadSavedRoutes, persistSavedRoutes } = await import('../src/state/storage')
    const [saved] = loadSavedRoutes()
    expect(roles(saved!.waypoints)).toEqual(roles(plan))
    persistSavedRoutes([{ ...saved!, waypoints: saved!.waypoints.map(({ role: _role, ...w }) => w) }])
    expect(roles(loadSavedRoutes()[0]!.waypoints)).toEqual(['stop', 'stop', 'stop', 'stop'])
  })
})
