// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPlannerStore } from '../src/state/store'
import { encodeState } from '../src/state/urlCodec'
import { DEFAULT_CRITERIA, PRESETS } from '../src/criteria/presets'
import { RoutingError } from '../src/routing/provider'
import type { RouteRequest, RoutingProvider } from '../src/routing/provider'
import type { RouteResult, Waypoint } from '../src/types'
import { windingLine } from './fixtures/brouter'

/**
 * A provider that records what it was asked for and hands back a plausible
 * route, so the store's own lifecycle — debouncing, aborting, the capability
 * probe, error handling — is what is under test rather than BRouter.
 */
function fakeProvider(overrides: Partial<RoutingProvider> = {}) {
  const calls: RouteRequest[] = []
  let nextRoute: () => Promise<RouteResult> = () => Promise.resolve(route())

  const provider: RoutingProvider & {
    calls: RouteRequest[]
    respondWith(fn: () => Promise<RouteResult>): void
  } = {
    name: 'fake',
    calls,
    respondWith(fn) {
      nextRoute = fn
    },
    capabilities: () => Promise.resolve({ profileParams: true, profileId: 'custom_1' }),
    verifyProfileParams: () => Promise.resolve(true),
    route: (req) => {
      calls.push(req)
      return nextRoute()
    },
    ...overrides,
  }
  return provider
}

function route(distance = 12_000): RouteResult {
  return {
    coordinates: windingLine([11, 47], 0.3, 6, 0.02, 200, (t) => 400 + t * 300),
    distance,
    duration: 900,
    segments: [{ startIndex: 0, distance, tags: { highway: 'tertiary', surface: 'asphalt' } }],
  }
}

const at = (lon: number, lat: number): Waypoint => ({ id: `w-${lon}-${lat}`, lon, lat })

function makeStore(overrides: Partial<RoutingProvider> = {}) {
  const provider = fakeProvider(overrides)
  const persisted: unknown[] = []
  const store = createPlannerStore({
    provider,
    debounceMs: 350,
    loadRoutes: () => [],
    persistRoutes: (routes) => persisted.push(routes),
  })
  return { store, provider, persisted }
}

/** Let the debounce fire and any promise chain it started settle. */
async function settle(ms = 400) {
  await vi.advanceTimersByTimeAsync(ms)
  await vi.runAllTimersAsync()
}

beforeEach(() => {
  vi.useFakeTimers()
  window.location.hash = ''
})

afterEach(() => {
  vi.useRealTimers()
})

describe('routing lifecycle', () => {
  it('does not route until there are two waypoints', async () => {
    const { store, provider } = makeStore()
    store.getState().addWaypoint(11, 47)
    await settle()
    expect(provider.calls).toHaveLength(0)

    store.getState().addWaypoint(11.2, 47.1)
    await settle()
    expect(provider.calls).toHaveLength(1)
    expect(store.getState().route).toBeDefined()
    expect(store.getState().analysis).toBeDefined()
    expect(store.getState().routing).toBe(false)
  })

  it('debounces a burst of drags into a single request', async () => {
    const { store, provider } = makeStore()
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()
    expect(provider.calls).toHaveLength(1)

    const id = store.getState().waypoints[0]!.id
    store.getState().moveWaypoint(id, 11.01, 47.01)
    await vi.advanceTimersByTimeAsync(100)
    store.getState().moveWaypoint(id, 11.02, 47.02)
    await vi.advanceTimersByTimeAsync(100)
    store.getState().moveWaypoint(id, 11.03, 47.03)
    await settle()

    // Three drags inside the debounce window, one extra request.
    expect(provider.calls).toHaveLength(2)
  })

  it('reports a routing failure with the provider message', async () => {
    const { store, provider } = makeStore()
    provider.respondWith(() => Promise.reject(new RoutingError('No route found', 'no-route')))
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()

    expect(store.getState().error).toBe('No route found')
    expect(store.getState().routing).toBe(false)
  })

  /**
   * Regression: `clearWaypoints` aborted the in-flight request but never reset
   * `routing`, and the aborted request returns early without touching it. The
   * spinner in StatsPanel was left running with nothing left to finish it.
   */
  it('stops the spinner when waypoints are cleared mid-request', async () => {
    const { store, provider } = makeStore()
    let release: (() => void) | undefined
    provider.respondWith(
      () => new Promise<RouteResult>((resolve) => (release = () => resolve(route()))),
    )

    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await vi.advanceTimersByTimeAsync(400)
    expect(store.getState().routing).toBe(true)

    store.getState().clearWaypoints()
    release?.()
    await settle()

    expect(store.getState().routing).toBe(false)
    expect(store.getState().route).toBeUndefined()
    expect(store.getState().waypoints).toHaveLength(0)
  })

  it('does not route again after the waypoints are cleared', async () => {
    const { store, provider } = makeStore()
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()
    const before = provider.calls.length

    // Queue a debounced re-route, then clear before it fires.
    store.getState().moveWaypoint(store.getState().waypoints[0]!.id, 11.5, 47.5)
    store.getState().clearWaypoints()
    await settle()

    expect(provider.calls).toHaveLength(before)
  })
})

describe('capability probe', () => {
  /**
   * Regression: the probe was awaited inside the routing try/catch, so a probe
   * failure landed in the catch and replaced a route that had already been
   * drawn with "Routing failed. Check your connection and try again."
   */
  it('keeps a good route when the probe fails', async () => {
    const { store } = makeStore({
      verifyProfileParams: () => Promise.reject(new Error('probe exploded')),
    })
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()

    expect(store.getState().route).toBeDefined()
    expect(store.getState().error).toBeUndefined()
    expect(store.getState().degradedProfileParams).toBe(false)
  })

  it('warns when the server ignores profile parameters', async () => {
    const { store } = makeStore({ verifyProfileParams: () => Promise.resolve(false) })
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()

    expect(store.getState().degradedProfileParams).toBe(true)
  })

  it('probes once when the server behaves', async () => {
    let probes = 0
    const { store } = makeStore({
      verifyProfileParams: () => {
        probes++
        return Promise.resolve(true)
      },
    })
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()
    store.getState().moveWaypoint(store.getState().waypoints[0]!.id, 11.4, 47.4)
    await settle()

    expect(probes).toBe(1)
  })

  it('retries the probe after a failure rather than giving up for the session', async () => {
    let probes = 0
    const { store } = makeStore({
      verifyProfileParams: () => {
        probes++
        return probes === 1 ? Promise.reject(new Error('blip')) : Promise.resolve(false)
      },
    })
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()
    expect(store.getState().degradedProfileParams).toBe(false)

    store.getState().moveWaypoint(store.getState().waypoints[0]!.id, 11.4, 47.4)
    await settle()
    expect(probes).toBe(2)
    expect(store.getState().degradedProfileParams).toBe(true)
  })
})

describe('waypoint naming', () => {
  it('numbers the default names in order', async () => {
    const { store } = makeStore()
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()
    expect(store.getState().waypoints.map((w) => w.name)).toEqual(['Start', 'Finish'])

    store.getState().insertWaypoint(1, 11.1, 47.05)
    await settle()
    expect(store.getState().waypoints.map((w) => w.name)).toEqual(['Start', 'Via 1', 'Finish'])
  })

  it('keeps a name the rider chose', async () => {
    const { store } = makeStore()
    store.getState().setWaypoints([
      at(11, 47),
      { id: 'x', lon: 11.1, lat: 47.05, name: 'Coffee stop' },
      at(11.2, 47.1),
    ])
    await settle()
    expect(store.getState().waypoints.map((w) => w.name)).toEqual([
      'Start',
      'Coffee stop',
      'Finish',
    ])

    // Inserting renumbers the automatic names around it, and leaves that one be.
    store.getState().insertWaypoint(1, 11.05, 47.02)
    await settle()
    expect(store.getState().waypoints.map((w) => w.name)).toEqual([
      'Start',
      'Via 1',
      'Coffee stop',
      'Finish',
    ])
  })
})

describe('presets', () => {
  it('starts on the preset the default criteria came from', () => {
    const { store } = makeStore()
    expect(store.getState().presetId).toBe('curvy')
  })

  /**
   * `matchPreset` used to compare `JSON.stringify` output, which depends on key
   * insertion order. Setting a value to what it already is rebuilds the object
   * and must still match.
   */
  it('keeps the preset highlighted when a criteria change is a no-op', () => {
    const { store } = makeStore()
    const before = store.getState().criteria.curviness
    store.getState().setCriteria({ curviness: before })
    expect(store.getState().presetId).toBe('curvy')
  })

  it('drops the highlight once the criteria genuinely differ', () => {
    const { store } = makeStore()
    store.getState().setCriteria({ curviness: 33 })
    expect(store.getState().presetId).toBeUndefined()
  })

  it('applies a preset by id and ignores an unknown one', () => {
    const { store } = makeStore()
    const fast = PRESETS.find((p) => p.id === 'fast')!
    store.getState().applyPreset('fast')
    expect(store.getState().presetId).toBe('fast')
    expect(store.getState().criteria.curviness).toBe(fast.criteria.curviness)

    store.getState().applyPreset('nonsense')
    expect(store.getState().presetId).toBe('fast')
  })
})

describe('shared links', () => {
  it('reports no restore when the hash is empty or too short to be a route', () => {
    const { store } = makeStore()
    expect(store.getState().restoreFromUrl()).toBe(false)

    window.location.hash = `r=${encodeState([at(11, 47)], DEFAULT_CRITERIA)}`
    expect(store.getState().restoreFromUrl()).toBe(false)
  })

  it('restores waypoints and asks the map to fit them', () => {
    const { store } = makeStore()
    const before = store.getState().fitRequestId
    window.location.hash = `r=${encodeState([at(11, 47), at(11.2, 47.1)], DEFAULT_CRITERIA)}`

    expect(store.getState().restoreFromUrl()).toBe(true)
    expect(store.getState().waypoints).toHaveLength(2)
    expect(store.getState().fitRequestId).toBe(before + 1)
  })

  /**
   * Waypoint ids used to come straight from the URL codec, which numbers them
   * positionally — so two restores in a row produced colliding ids and the map
   * reused a marker for a different point.
   */
  it('gives restored waypoints fresh ids each time', () => {
    const { store } = makeStore()
    window.location.hash = `r=${encodeState([at(11, 47), at(11.2, 47.1)], DEFAULT_CRITERIA)}`

    store.getState().restoreFromUrl()
    const first = store.getState().waypoints.map((w) => w.id)
    store.getState().restoreFromUrl()
    const second = store.getState().waypoints.map((w) => w.id)

    expect(second).not.toEqual(first)
  })

  it('round-trips through shareUrl', () => {
    const { store } = makeStore()
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    const url = store.getState().shareUrl()
    expect(url).toContain('#r=')

    window.location.hash = new URL(url).hash
    const other = makeStore().store
    expect(other.getState().restoreFromUrl()).toBe(true)
    expect(other.getState().waypoints).toHaveLength(2)
  })
})

describe('saved routes', () => {
  it('refuses to save a plan that is not a route yet', () => {
    const { store, persisted } = makeStore()
    store.getState().addWaypoint(11, 47)
    store.getState().saveCurrent('One point')
    expect(store.getState().savedRoutes).toHaveLength(0)
    expect(persisted).toHaveLength(0)
  })

  it('saves, reloads and deletes', async () => {
    const { store, persisted } = makeStore()
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()

    store.getState().saveCurrent('  Alpine loop  ')
    const [saved] = store.getState().savedRoutes
    expect(saved?.name).toBe('Alpine loop')
    expect(saved?.distance).toBe(12_000)
    expect(persisted).toHaveLength(1)

    store.getState().clearWaypoints()
    const before = store.getState().fitRequestId
    store.getState().loadSaved(saved!.id)
    await settle()
    expect(store.getState().waypoints).toHaveLength(2)
    expect(store.getState().fitRequestId).toBe(before + 1)

    store.getState().deleteSaved(saved!.id)
    expect(store.getState().savedRoutes).toHaveLength(0)
    expect(persisted).toHaveLength(2)
  })

  it('names an untitled route rather than saving a blank', async () => {
    const { store } = makeStore()
    store.getState().setWaypoints([at(11, 47), at(11.2, 47.1)])
    await settle()
    store.getState().saveCurrent('   ')
    expect(store.getState().savedRoutes[0]?.name).toBe('Untitled route')
  })
})

describe('round-trip generation', () => {
  it('asks for a start point rather than generating from nothing', async () => {
    const { store } = makeStore()
    await store.getState().generate({ targetDistanceM: 100_000, direction: 'any' })
    expect(store.getState().generation.error).toBe('Place a start point on the map first.')
    expect(store.getState().generation.running).toBe(false)
  })

  it('reports a generation failure', async () => {
    const { store, provider } = makeStore()
    store.getState().addWaypoint(11, 47)
    provider.respondWith(() => Promise.reject(new RoutingError('server down', 'server')))

    const pending = store.getState().generate({ targetDistanceM: 100_000, direction: 'any' })
    await vi.runAllTimersAsync()
    await pending

    expect(store.getState().generation.running).toBe(false)
    expect(store.getState().generation.error).toBeTruthy()
  })

  it('clears candidates when they are dismissed', async () => {
    const { store } = makeStore()
    store.getState().addWaypoint(11, 47)
    const pending = store.getState().generate({ targetDistanceM: 60_000, direction: 'any' })
    await vi.runAllTimersAsync()
    await pending

    expect(store.getState().generation.candidates.length).toBeGreaterThan(0)
    store.getState().dismissCandidates()
    expect(store.getState().generation.candidates).toHaveLength(0)
    expect(store.getState().generation.running).toBe(false)
  })

  it('ignores an unknown candidate id', async () => {
    const { store } = makeStore()
    store.getState().acceptCandidate('does-not-exist')
    expect(store.getState().route).toBeUndefined()
  })

  /**
   * Regression: accepting a loop left any in-flight point-to-point request
   * running, so it resolved afterwards and overwrote the accepted route.
   */
  it('keeps the accepted loop when an earlier request lands late', async () => {
    const { store, provider } = makeStore()
    store.getState().addWaypoint(11, 47)

    const pending = store.getState().generate({ targetDistanceM: 60_000, direction: 'any' })
    await vi.runAllTimersAsync()
    await pending
    const candidate = store.getState().generation.candidates[0]!

    // A point-to-point request that will resolve after the loop is accepted.
    let release: (() => void) | undefined
    provider.respondWith(
      () => new Promise<RouteResult>((resolve) => (release = () => resolve(route(999)))),
    )
    store.getState().addWaypoint(11.5, 47.5)
    await vi.advanceTimersByTimeAsync(400)

    store.getState().acceptCandidate(candidate.id)
    release?.()
    await settle()

    expect(store.getState().route).toBe(candidate.route)
    expect(store.getState().route?.distance).not.toBe(999)
    expect(store.getState().generation.candidates).toHaveLength(0)
    expect(store.getState().routing).toBe(false)
  })
})
