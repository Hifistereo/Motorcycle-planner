import { describe, expect, it } from 'vitest'
import { elevationMetrics } from '../src/analysis/elevation'
import { rateDifficulty } from '../src/analysis/difficulty'
import { curvatureMetrics } from '../src/analysis/curvature'
import { wayTagBreakdown, surfaceClassOf, roadClassOf } from '../src/analysis/waytags'
import { analyseRoute } from '../src/analysis'
import { destination, haversine, resample, enclosedArea, angleDelta } from '../src/analysis/geo'
import { legIndexAt } from '../src/map/legIndex'
import { hairpinClimb, switchbackLine } from './fixtures/brouter'
import type { Position, RouteSegment } from '../src/types'

describe('geo', () => {
  it('measures a known distance', () => {
    // Munich to Innsbruck, about 100 km as the crow flies.
    const d = haversine([11.575, 48.137], [11.404, 47.269])
    expect(d / 1000).toBeGreaterThan(95)
    expect(d / 1000).toBeLessThan(102)
  })

  it('round-trips through destination and back', () => {
    const there = destination([11, 47], 42, 25_000)
    expect(haversine([11, 47], there)).toBeCloseTo(25_000, 0)
  })

  it('resamples to even spacing without moving the endpoints', () => {
    const line: Position[] = [
      [11, 47],
      [11.5, 47],
    ]
    const out = resample(line, 100)
    expect(out[0]).toEqual(line[0])
    expect(out[out.length - 1]).toEqual(line[1])
    expect(haversine(out[1]!, out[2]!)).toBeCloseTo(100, 0)
  })

  it('wraps angle differences the short way round', () => {
    expect(angleDelta(350, 10)).toBe(20)
    expect(angleDelta(10, 350)).toBe(-20)
  })

  it('computes enclosed area of a closed ring', () => {
    // A 1 km square is a square kilometre.
    const a: Position = [11, 47]
    const b = destination(a, 90, 1000)
    const c = destination(b, 180, 1000)
    const d = destination(c, 270, 1000)
    expect(enclosedArea([a, b, c, d, a]) / 1e6).toBeCloseTo(1, 1)
  })
})

describe('elevation', () => {
  it('reports climb and gradient on a climbing road', () => {
    const climb = switchbackLine([11, 47], 10, 400, 600)
    const m = elevationMetrics(climb)
    expect(m.available).toBe(true)
    expect(m.ascent).toBeGreaterThan(400)
    expect(m.maxElevation).toBeGreaterThan(m.minElevation)
    expect(m.ascentPerKm).toBeGreaterThan(0)
  })

  it('measures gradient along the road, not across a hairpin', () => {
    // The failure real data exposed: dividing rise by the straight-line
    // distance between the ends of the window turns a gentle alpine climb into
    // a cliff, because a hairpin folds 100 m of road into 20 m of separation.
    // BRouter reported the Stelvio Pass at "max 83% gradient" because of it.
    // 12 m radius bends: 100 m of road folds into about 25 m of open ground.
    const hairpins = hairpinClimb([10.44, 46.52], 30, 200, 12, 500)
    const m = elevationMetrics(hairpins)

    expect(m.available).toBe(true)
    expect(m.ascent).toBeGreaterThan(300)
    // 500 m of climb over roughly 6.5 km of road is under 10%; anything in the
    // tens of percent means the run length is being measured wrong.
    expect(m.maxGradient, `max gradient was ${(m.maxGradient * 100).toFixed(0)}%`).toBeLessThan(0.25)
    expect(m.avgGradient).toBeLessThan(0.15)
  })

  it('still reports a genuinely steep road as steep', () => {
    // Guards the fix from the other side: a straight 20% ramp must not be
    // flattened by measuring along the route.
    const ramp: Position[] = []
    for (let i = 0; i <= 100; i++) {
      ramp.push([11 + i * 0.0002, 47, 500 + i * 3])
    }
    const m = elevationMetrics(ramp)
    expect(m.maxGradient).toBeGreaterThan(0.1)
    expect(m.maxGradient).toBeLessThan(0.4)
  })

  it('says so when the geometry has no elevation at all', () => {
    const flat: Position[] = [
      [11, 47],
      [11.2, 47.1],
    ]
    expect(elevationMetrics(flat).available).toBe(false)
  })

  it('ignores metre-scale noise in the ascent total', () => {
    // SRTM data wobbles; a dead-flat road must not accumulate hundreds of
    // metres of "climb" out of that noise.
    const noisy: Position[] = Array.from({ length: 400 }, (_, i) => [
      11 + i * 0.001,
      47,
      500 + (i % 2 === 0 ? 0.8 : -0.8),
    ])
    expect(elevationMetrics(noisy).ascent).toBeLessThan(20)
  })
})

describe('way tags', () => {
  it('classifies link roads with their parent class', () => {
    expect(roadClassOf('secondary_link')).toBe('secondary')
    expect(roadClassOf('living_street')).toBe('residential')
    expect(roadClassOf('footway')).toBe('other')
    expect(roadClassOf(undefined)).toBe('other')
  })

  it('infers surface from road class when OSM does not say', () => {
    // An untagged track is far more often unpaved than not, and an untagged
    // classified road far more often sealed. Leaving the latter 'unknown' put
    // it outside unpavedRatio's denominator entirely, which made routes on
    // untagged asphalt read as far more unpaved than they are.
    expect(surfaceClassOf({ highway: 'track' })).toBe('unpaved')
    expect(surfaceClassOf({ highway: 'tertiary' })).toBe('paved')
    expect(surfaceClassOf({ highway: 'residential' })).toBe('paved')

    // An explicit surface tag always wins over the inference.
    expect(surfaceClassOf({ surface: 'asphalt' })).toBe('paved')
    expect(surfaceClassOf({ surface: 'gravel' })).toBe('unpaved')
    expect(surfaceClassOf({ highway: 'tertiary', surface: 'gravel' })).toBe('unpaved')
    expect(surfaceClassOf({ highway: 'track', surface: 'asphalt' })).toBe('paved')

    // Anything we have no road-class opinion about stays genuinely unknown.
    expect(surfaceClassOf({ highway: 'path' })).toBe('unknown')
    expect(surfaceClassOf({})).toBe('unknown')
  })

  it('is unavailable rather than zeroed with no segments', () => {
    expect(wayTagBreakdown([]).available).toBe(false)
  })
})

describe('difficulty', () => {
  const geometry = switchbackLine([11, 47], 8, 400, 400)
  const curvature = curvatureMetrics(geometry)
  const elevation = elevationMetrics(geometry)

  const segments = (tags: Record<string, string>, distance = 10_000): RouteSegment[] => [
    { startIndex: 0, distance, tags },
  ]

  it('rates a smooth twisty pass as easy despite the corners', () => {
    // The point of keeping the axes apart: bends are not difficulty.
    const rating = rateDifficulty(
      curvature,
      elevation,
      wayTagBreakdown(segments({ highway: 'tertiary', surface: 'asphalt' })),
    )
    expect(rating.level).toBeLessThanOrEqual(2)
    expect(curvature.twistiness).toBeGreaterThan(40)
  })

  it('rates a rough gravel track as demanding despite being straight', () => {
    const straight: Position[] = [
      [11, 47, 500],
      [11.3, 47, 505],
    ]
    const rating = rateDifficulty(
      curvatureMetrics(straight),
      elevationMetrics(straight),
      wayTagBreakdown(
        segments({
          highway: 'track',
          surface: 'gravel',
          tracktype: 'grade4',
          smoothness: 'very_bad',
        }),
      ),
    )
    expect(rating.level).toBeGreaterThanOrEqual(4)
    expect(rating.drivers.join(' ')).toContain('unpaved')
  })

  it('admits when it cannot see the surface', () => {
    const rating = rateDifficulty(curvature, elevation, wayTagBreakdown([]))
    expect(rating.surfaceKnown).toBe(false)
  })
})

describe('analyseRoute', () => {
  it('produces every section of the summary', () => {
    const geometry = switchbackLine([11, 47], 6, 400, 300)
    const analysis = analyseRoute({
      coordinates: geometry,
      distance: 5000,
      duration: 600,
      segments: [{ startIndex: 0, distance: 5000, tags: { highway: 'tertiary' } }],
    })
    expect(analysis.distance).toBe(5000)
    expect(analysis.curvature.twistiness).toBeGreaterThan(0)
    expect(analysis.elevation.available).toBe(true)
    expect(analysis.tags.available).toBe(true)
    expect(analysis.difficulty.level).toBeGreaterThanOrEqual(1)
  })
})

describe('drag-to-insert', () => {
  const route: Position[] = Array.from({ length: 100 }, (_, i) => [11 + i * 0.01, 47])
  const waypoints = [
    { id: 'a', lon: 11.0, lat: 47 },
    { id: 'b', lon: 11.5, lat: 47 },
    { id: 'c', lon: 11.99, lat: 47 },
  ]

  it('puts a via point on the leg that was grabbed', () => {
    expect(legIndexAt(route, waypoints, [11.25, 47])).toBe(1)
    expect(legIndexAt(route, waypoints, [11.75, 47])).toBe(2)
  })

  it('never returns an index past the end', () => {
    expect(legIndexAt(route, waypoints, [11.99, 47])).toBe(2)
    expect(legIndexAt([], waypoints, [11.5, 47])).toBe(2)
  })
})
