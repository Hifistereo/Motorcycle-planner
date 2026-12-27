import { expect, it } from 'vitest'
import { generateRoundTrip } from '../src/generate/roundTrip'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { destination, lineLength } from '../src/analysis/geo'
import type { RoutingProvider, RouteRequest } from '../src/routing/provider'
import { RoutingError } from '../src/routing/provider'
import type { Position, RouteResult } from '../src/types'
import { parseBRouterGeoJson } from '../src/routing/brouter/parse'
import { encodeState, decodeState } from '../src/state/urlCodec'
const start = { lon: 24, lat: 57 }
const request = { start, criteria: DEFAULT_CRITERIA, targetDistanceM: 100_000, direction: 'any' as const }
const origin: Position = [24, 57]
const east = destination(origin, 90, 20_000), north = destination(origin, 0, 20_000)
const tip = destination(east, 90, 4500)
const loop = (spur: boolean): RouteResult => {
  const coordinates = spur ? [origin, east, tip, east, north, origin] : [origin, east, north, origin]
  return { coordinates, distance: lineLength(coordinates), segments: [] }
}
const provider = (route: (req: RouteRequest) => Promise<RouteResult>): RoutingProvider => ({ name: 'test', route,
  capabilities: async () => ({ profileId: 'test', profileParams: true }) })

it('never publishes an over-limit candidate and honours both directions at the limit', async () => {
  const published: number[] = []
  const run = (maxOutAndBackM: number, allowOutAndBack = true) => generateRoundTrip(provider(async () => loop(true)), {
    ...request, options: { allowOutAndBack, maxOutAndBackM },
    onResults: (candidates) => published.push(...candidates.map((c) => c.backtracking.totalM)),
  })
  await expect(run(9001, false)).rejects.toThrow('out-and-back limit')
  expect(published).toEqual([])
  await expect(run(8999)).rejects.toThrow('out-and-back limit')
  const allowed = await run(9000)
  expect(allowed.length).toBe(1)
  expect(allowed[0]!.backtracking.totalM).toBeCloseTo(9000, -1)
})
it('retains good results when later requests fail and stays within eight attempts', async () => {
  let calls = 0
  const results = await generateRoundTrip(provider(async () => {
    if (++calls > 1) throw new RoutingError('Busy', 'server')
    return loop(false)
  }), request)
  expect(calls).toBeLessThanOrEqual(8)
  expect(results.length).toBe(1)
})
it('repairs generator-owned vias through a new routing request', async () => {
  const calls: RouteRequest[] = []
  let finalRoute: RouteResult | undefined
  const results = await generateRoundTrip(provider(async (req) => {
    calls.push(req)
    const points = req.waypoints.map((p) => [p.lon, p.lat] as Position)
    let coordinates = points
    if (calls.length === 1) {
      const junction = destination(points[1]!, 180, 4540)
      coordinates = [points[0]!, junction, points[1]!, junction, ...points.slice(2)]
    }
    finalRoute = { coordinates, distance: 100_000, segments: [] }
    return finalRoute
  }), { ...request, candidateCount: 1 })
  expect(calls[1]!.waypoints[0]).toEqual(calls[0]!.waypoints[0])
  expect(calls[1]!.waypoints[1]).not.toEqual(calls[0]!.waypoints[1])
  expect(results.some((r) => r.id.includes('repair'))).toBe(true)
  expect(results.every((r) => r.backtracking.totalM === 0)).toBe(true)
})
it('cancels immediately after a progressive result is accepted', async () => {
  const controller = new AbortController()
  let calls = 0
  await expect(generateRoundTrip(provider(async () => { calls++; return loop(false) }), {
    ...request, signal: controller.signal, onResults: (results) => { if (results.length) controller.abort() },
  })).rejects.toMatchObject({ kind: 'aborted' })
  expect(calls).toBe(1)
})
it('round-trips settings through links and defaults old links to disabled', () => {
  const points = [{ id: 'a', ...start }, { id: 'b', lon: 24.2, lat: 57.1 }]
  expect(decodeState(encodeState(points, DEFAULT_CRITERIA))!.roundTripOptions).toEqual({ allowOutAndBack: false, maxOutAndBackM: 10_000 })
  const options = { allowOutAndBack: true, maxOutAndBackM: 12345 }
  expect(decodeState(encodeState(points, DEFAULT_CRITERIA, options))!.roundTripOptions).toEqual(options)
})
it('stops after three distinct on-target loops and publishes each one', async () => {
  let calls = 0
  const counts: number[] = []
  const results = await generateRoundTrip(provider(async (req) => {
    calls++
    return { coordinates: req.waypoints.map((p) => [p.lon, p.lat] as Position), distance: 100_000, segments: [] }
  }), { ...request, onResults: (candidates) => counts.push(candidates.length) })
  expect(calls).toBe(3)
  expect(counts).toEqual([1, 2, 3])
  expect(results).toHaveLength(3)
})
it('ranks an on-target candidate ahead of an otherwise equivalent longer one', async () => {
  let calls = 0
  const results = await generateRoundTrip(provider(async (req) => ({
    coordinates: req.waypoints.map((p) => [p.lon, p.lat] as Position),
    distance: ++calls === 1 ? 150_000 : 100_000, segments: [],
  })), request)
  expect(results[0]!.distanceDeviation).toBe(0)
})
it('skips a malformed answer instead of abandoning the search', async () => {
  let calls = 0
  const results = await generateRoundTrip(provider(async () => {
    if (++calls === 1) return parseBRouterGeoJson({ features: [{ geometry: { coordinates: [[24, 57]] } }] })
    return loop(false)
  }), request)
  expect(results).toHaveLength(1)
})
it('exposes the departure heading each candidate was routed with', async () => {
  const sent: number[] = []
  const results = await generateRoundTrip(provider(async (req) => { sent.push(req.heading!); return loop(false) }), request)
  expect(sent).toContain(results[0]!.heading)
})
it('never offers a loop of less than half or more than one and a half times the target', async () => {
  const offered: number[] = []
  await expect(generateRoundTrip(provider(async (req) => ({
    coordinates: req.waypoints.map((p) => [p.lon, p.lat] as Position), distance: 5_000, segments: [],
  })), { ...request, onResults: (all) => offered.push(all.length) })).rejects.toThrow('far from the target distance')
  expect(offered.every((n) => n === 0)).toBe(true)
})

it('blames the server, not the plan, when dropped requests cut a search short', async () => {
  let calls = 0
  const overloaded = provider(async () => {
    if (++calls > 4) throw new RoutingError('operation killed', 'server')
    return loop(true)
  })
  await expect(generateRoundTrip(overloaded, { ...request, options: { allowOutAndBack: false, maxOutAndBackM: 0 } }))
    .rejects.toMatchObject({ kind: 'server', message: expect.stringMatching(/busy and dropped 4 of 8 requests/) as string })
})
