import { describe, expect, it } from 'vitest'
import { perimeterFactor, SKELETONS, toPolar } from '../src/generate/skeletons'
import { shapeMetrics } from '../src/generate/overlap'
import { scoreCandidate } from '../src/generate/score'
import { generateRoundTrip, seedWaypoints } from '../src/generate/roundTrip'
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

describe('loop closure', () => {
  const circle: Position[] = []
  for (let a = 0; a <= 360; a += 1) {
    const rad = (a * Math.PI) / 180
    circle.push([11 + 0.15 * Math.cos(rad), 47 + 0.1 * Math.sin(rad)])
  }

  /**
   * Adjacency was measured by array index, which cannot express that on a loop
   * the finish is the start: the samples either side of the seam sit on the
   * same piece of road but at opposite ends of the array, so every round trip
   * was charged for retracing itself simply by being a round trip. A clean
   * circle used to report an overlapRatio of 0.0021.
   */
  it('does not count a loop closing on itself as retracing', () => {
    expect(shapeMetrics(circle).overlapRatio).toBe(0)
  })

  it('still catches a loop that genuinely doubles back', () => {
    const there: Position[] = []
    for (let i = 0; i <= 400; i++) there.push([11 + i * 0.0005, 47])
    const outAndBack = [...there, ...[...there].reverse()]
    expect(shapeMetrics(outAndBack).overlapRatio).toBeGreaterThan(0.5)
  })

  it('measures an open route by index as before', () => {
    expect(shapeMetrics(circle.slice(0, 300)).overlapRatio).toBe(0)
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

  /**
   * The total used to add `0.3 * criteriaMatch` alongside `0.2 *
   * twistinessMatch` and `0.15 * roadSurfaceMatch` — but criteriaMatch is
   * exactly half of each of those two, so both were counted twice and the
   * weights the code appeared to state were not the ones it applied. Pinning
   * the arithmetic here stops that reappearing.
   */
  it('weights each term once, and the weights sum to one', () => {
    const criteria = PRESETS[2]!.criteria
    const s = scoreCandidate(analyseRoute(route), shapeMetrics(loop), criteria, route.distance)

    const expected =
      0.35 * s.twistinessMatch +
      0.3 * s.roadSurfaceMatch +
      0.15 * s.distanceMatch +
      0.1 * s.loopArea +
      0.1 * s.scenic -
      s.overlapPenalty -
      s.selfIntersectionPenalty

    expect(s.total).toBeCloseTo(expected, 10)
    expect(0.35 + 0.3 + 0.15 + 0.1 + 0.1).toBeCloseTo(1, 10)
    // Still reported for the UI, and still the mean of its two components.
    expect(s.criteriaMatch).toBeCloseTo(0.5 * s.twistinessMatch + 0.5 * s.roadSurfaceMatch, 10)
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
