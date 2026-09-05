import { describe, expect, it } from 'vitest'
import { perimeterFactor, SKELETONS, toPolar } from '../src/generate/skeletons'
import { shapeMetrics } from '../src/generate/overlap'
import { scoreCandidate } from '../src/generate/score'
import { buildSeeds, generateRoundTrip, seedWaypoints } from '../src/generate/roundTrip'
import { RoutingError } from '../src/routing/provider'
import { analyseRoute } from '../src/analysis'
import { destination, haversine, lineLength } from '../src/analysis/geo'
import { PRESETS } from '../src/criteria/presets'
import type { RoutingProvider, RouteRequest } from '../src/routing/provider'
import type { Position, RouteResult } from '../src/types'

describe('loop skeletons', () => {
  it('closes every shape back to the start', () => {
    for (const s of SKELETONS) {
      expect(perimeterFactor(s)).toBeGreaterThan(2)
      expect(s.points.length).toBeGreaterThanOrEqual(2)
    }
  })

  it('places via points at the requested bearing and radius', () => {
    // Straight ahead in the unit frame must come out as the rotation bearing.
    expect(toPolar([0, 1], 1000, 90).bearing).toBeCloseTo(90, 6)
    expect(toPolar([0, 1], 1000, 90).distance).toBeCloseTo(1000, 6)
    // Right of the direction of travel is 90 degrees clockwise of it.
    expect(toPolar([1, 0], 1000, 0).bearing).toBeCloseTo(90, 6)
  })

  it('sends the loop out in the direction that was asked for', () => {
    const seed = {
      id: 't',
      skeleton: SKELETONS[0]!,
      scale: 20_000,
      rotation: 90,
      alternativeIdx: 0 as const,
    }
    const [start, firstVia] = seedWaypoints({ lon: 11, lat: 47 }, seed)
    expect(firstVia!.lon).toBeGreaterThan(start!.lon)
    // Start and finish are the same place: it is a loop.
    const wps = seedWaypoints({ lon: 11, lat: 47 }, seed)
    expect(wps[wps.length - 1]!.lon).toBeCloseTo(11, 9)
    expect(wps[wps.length - 1]!.lat).toBeCloseTo(47, 9)
  })
})

describe('shape metrics', () => {
  it('flags an out-and-back as almost entirely retraced', () => {
    // The failure the distance and surface scores cannot see: ride 20 km out,
    // then the same 20 km home.
    const out: Position[] = []
    for (let i = 0; i <= 200; i++) out.push([11 + i * 0.001, 47])
    const there = [...out, ...[...out].reverse()]
    const m = shapeMetrics(there)

    expect(m.overlapRatio).toBeGreaterThan(0.9)
    expect(m.loopArea).toBeLessThan(0.01)
  })

  it('gives a proper loop low overlap and real enclosed area', () => {
    const loop: Position[] = []
    for (let a = 0; a <= 360; a += 2) {
      const rad = (a * Math.PI) / 180
      loop.push([11 + 0.15 * Math.cos(rad), 47 + 0.1 * Math.sin(rad)])
    }
    const m = shapeMetrics(loop)
    expect(m.overlapRatio).toBeLessThan(0.05)
    expect(m.loopArea).toBeGreaterThan(0.8)
    expect(m.selfIntersections).toBe(0)
  })

  it('counts a figure-eight crossing', () => {
    const eight: Position[] = []
    for (let a = 0; a <= 360; a += 2) {
      const rad = (a * Math.PI) / 180
      eight.push([11 + 0.1 * Math.sin(2 * rad), 47 + 0.1 * Math.sin(rad)])
    }
    expect(shapeMetrics(eight).selfIntersections).toBeGreaterThan(0)
  })
})

describe('candidate scoring', () => {
  const loop: Position[] = []
  for (let a = 0; a <= 360; a += 2) {
    const rad = (a * Math.PI) / 180
    loop.push([11 + 0.15 * Math.cos(rad), 47 + 0.1 * Math.sin(rad)])
  }
  const route: RouteResult = { coordinates: loop, distance: lineLength(loop), segments: [] }

  it('prefers a loop over an out-and-back of the same length', () => {
    const there: Position[] = []
    for (let i = 0; i <= 400; i++) there.push([11 + i * 0.0005, 47])
    const back = [...there, ...[...there].reverse()]
    const backRoute: RouteResult = { coordinates: back, distance: lineLength(back), segments: [] }

    const criteria = PRESETS[2]!.criteria
    const target = lineLength(loop)
    const good = scoreCandidate(analyseRoute(route), shapeMetrics(loop), criteria, target)
    const bad = scoreCandidate(analyseRoute(backRoute), shapeMetrics(back), criteria, target)

    expect(good.total).toBeGreaterThan(bad.total)
    expect(bad.overlapPenalty).toBeGreaterThan(0.5)
  })

  it('penalises a route far from the requested distance', () => {
    const criteria = PRESETS[2]!.criteria
    const onTarget = scoreCandidate(analyseRoute(route), shapeMetrics(loop), criteria, route.distance)
    const wayOver = scoreCandidate(analyseRoute(route), shapeMetrics(loop), criteria, route.distance / 2)
    expect(onTarget.distanceMatch).toBe(1)
    expect(wayOver.distanceMatch).toBeLessThan(0.2)
  })

  it('stays neutral on surface when the server sent no way tags', () => {
    const criteria = PRESETS[5]!.criteria
    const s = scoreCandidate(analyseRoute(route), shapeMetrics(loop), criteria, route.distance)
    expect(s.roadSurfaceMatch).toBe(0.5)
  })
})

/**
 * Stands in for a routing server: follows the requested waypoints but wanders,
 * so the routed distance is always `winding` times the straight-line polygon.
 * That is exactly the error the adaptive pass has to correct for.
 */
function stubProvider(winding: number): RoutingProvider & { calls: number } {
  const provider = {
    name: 'stub',
    calls: 0,
    async capabilities() {
      return { profileParams: true, profileId: 'stub' }
    },
    async route(req: RouteRequest): Promise<RouteResult> {
      provider.calls++
      const coords: Position[] = []
      for (let i = 1; i < req.waypoints.length; i++) {
        const a = req.waypoints[i - 1]!
        const b = req.waypoints[i]!
        const legLength = haversine([a.lon, a.lat], [b.lon, b.lat])
        const steps = 60
        for (let s = 0; s < steps; s++) {
          const t = s / steps
          // A gentle detour sideways is what makes roads longer than the crow flies.
          const lon = a.lon + (b.lon - a.lon) * t
          const lat = a.lat + (b.lat - a.lat) * t
          const wobble = Math.sin(t * Math.PI) * legLength * (winding - 1) * 0.5
          const [wl, wt] = destination([lon, lat], 90, wobble)
          coords.push([wl, wt, 300 + Math.sin(t * 4) * 50])
        }
      }
      const last = req.waypoints[req.waypoints.length - 1]!
      coords.push([last.lon, last.lat, 300])
      return { coordinates: coords, distance: lineLength(coords), segments: [] }
    },
  }
  return provider
}

describe('round-trip generation', () => {
  const rigaRequest = {
    start: { lon: 24.1052, lat: 56.9496 }, targetDistanceM: 100_000,
    direction: 'any' as const, criteria: PRESETS[2]!.criteria,
  }

  it('covers the full compass in the default budget, including south of Riga', () => {
    expect(new Set(buildSeeds(rigaRequest).map((s) => s.rotation))).toEqual(new Set([0, 120, 240]))
  })

  it('surfaces service failures instead of blaming the starting point', async () => {
    const provider = stubProvider(1.4)
    provider.route = async () => { throw new RoutingError('Profile upload failed', 'profile') }
    await expect(generateRoundTrip(provider, rigaRequest)).rejects.toThrow('Profile upload failed')
  })

  it('continues past an unroutable coastal candidate', async () => {
    const provider = stubProvider(1.4)
    const route = provider.route
    let attempts = 0
    provider.route = async (req) => {
      if (++attempts === 1) throw new RoutingError('via point not found', 'no-route')
      return route(req)
    }
    expect((await generateRoundTrip(provider, rigaRequest)).length).toBeGreaterThan(0)
  })

  it('keeps successful loops when a later candidate times out', async () => {
    const provider = stubProvider(1.4)
    const route = provider.route
    let attempts = 0
    provider.route = async (req) => {
      if (++attempts > 1) throw new RoutingError('Server timed out', 'server')
      return route(req)
    }
    expect((await generateRoundTrip(provider, rigaRequest)).length).toBe(1)
  })
  it('converges on the requested distance through the adaptive pass', async () => {
    // The first-pass scale is only a guess; measuring the real winding of the
    // network and rescaling is what actually lands near the target.
    const provider = stubProvider(1.45)
    const target = 200_000

    const candidates = await generateRoundTrip(provider, {
      start: { lon: 11, lat: 47 },
      targetDistanceM: target,
      direction: 'NE',
      criteria: PRESETS[2]!.criteria,
      candidateCount: 6,
    })

    expect(candidates.length).toBeGreaterThan(0)
    const best = candidates[0]!
    const error = Math.abs(best.analysis.distance - target) / target
    expect(error, `best candidate was ${Math.round(best.analysis.distance / 1000)} km`).toBeLessThan(0.2)
  })

  it('returns candidates ordered by score, best first', async () => {
    const candidates = await generateRoundTrip(stubProvider(1.3), {
      start: { lon: 11, lat: 47 },
      targetDistanceM: 150_000,
      direction: 'any',
      criteria: PRESETS[2]!.criteria,
      candidateCount: 6,
    })
    const totals = candidates.map((c) => c.score.total)
    expect([...totals].sort((a, b) => b - a)).toEqual(totals)
    expect(candidates.length).toBeLessThanOrEqual(3)
  })

  it('reports progress and stays within its request budget', async () => {
    const provider = stubProvider(1.3)
    const progress: number[] = []
    await generateRoundTrip(provider, {
      start: { lon: 11, lat: 47 },
      targetDistanceM: 120_000,
      direction: 'S',
      criteria: PRESETS[2]!.criteria,
      candidateCount: 6,
      onProgress: (done) => progress.push(done),
    })
    expect(progress.length).toBeGreaterThan(0)
    // Six seeds plus at most two refinements.
    expect(provider.calls).toBeLessThanOrEqual(8)
  })
})

describe('performance', () => {
  it('analyses a 600 km route without the O(n^2) blow-up', () => {
    // Self-intersection testing over every segment pair would be well over a
    // hundred million comparisons here and would lock up the browser.
    const long: Position[] = []
    for (let i = 0; i < 30_000; i++) {
      long.push([11 + i * 0.0002, 47 + Math.sin(i / 400) * 0.05])
    }
    const started = Date.now()
    const m = shapeMetrics(long)
    expect(Date.now() - started).toBeLessThan(2000)
    expect(m.overlapRatio).toBeGreaterThanOrEqual(0)
  })
})
