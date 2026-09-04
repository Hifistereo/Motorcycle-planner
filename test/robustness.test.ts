// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseGpx, routeToGpx } from '../src/io/gpx'
import { elevationMetrics } from '../src/analysis/elevation'
import { curvatureMetrics } from '../src/analysis/curvature'
import { shapeMetrics } from '../src/generate/overlap'
import { wayTagBreakdown, unpavedRatio } from '../src/analysis/waytags'
import { loadSavedRoutes, persistSavedRoutes, type SavedRoute } from '../src/state/storage'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import type { Position } from '../src/types'

const KEY = 'motorcycle-planner:routes:v1'

function trackGpx(points: number): string {
  const pts = Array.from(
    { length: points },
    (_, i) => `<trkpt lat="${47 + i / 1000}" lon="${11 + i / 1000}"><ele>${400 + i}</ele></trkpt>`,
  ).join('')
  return `<?xml version="1.0"?><gpx version="1.1"><trk><name>Long</name><trkseg>${pts}</trkseg></trk></gpx>`
}

describe('GPX track thinning', () => {
  /**
   * Regression: the step was rounded down, so a nine-point track produced nine
   * waypoints against a cap of eight — and every length from 9 to 14 broke it
   * the same way. All of them went to BRouter as via points.
   */
  it('never returns more waypoints than the cap', () => {
    for (let n = 2; n <= 40; n++) {
      const { waypoints } = parseGpx(trackGpx(n))
      expect(waypoints.length, `track of ${n} points`).toBeLessThanOrEqual(8)
    }
  })

  it('keeps the ends of the track', () => {
    const { waypoints } = parseGpx(trackGpx(12))
    expect(waypoints[0]!.lat).toBeCloseTo(47, 5)
    expect(waypoints[waypoints.length - 1]!.lat).toBeCloseTo(47 + 11 / 1000, 5)
  })

  it('leaves a short track alone', () => {
    const { waypoints } = parseGpx(trackGpx(4))
    expect(waypoints).toHaveLength(4)
  })
})

describe('elevation on long routes', () => {
  /**
   * Regression: min and max were taken by spreading the resampled array into
   * Math.min/Math.max. At 20 m spacing a long route is tens of thousands of
   * arguments, which overflows the call stack.
   */
  it('handles a route far longer than the argument limit', () => {
    // Resampling runs at 20 m, so the array that used to be spread is roughly
    // length/20 m. This spans ~3000 km at latitude 47 — a big imported track —
    // which lands well past the ~125k argument ceiling.
    const coords: Position[] = Array.from({ length: 20_000 }, (_, i) => [
      11 + (i * 40) / 20_000,
      47,
      400 + Math.sin(i / 50) * 300,
    ])

    const m = elevationMetrics(coords)
    expect(m.available).toBe(true)
    expect(Number.isFinite(m.minElevation)).toBe(true)
    expect(Number.isFinite(m.maxElevation)).toBe(true)
    expect(m.maxElevation).toBeGreaterThan(m.minElevation)
  })

  it('reports min and max from the actual profile', () => {
    const coords: Position[] = [
      [11, 47, 100],
      [11.01, 47, 850],
      [11.02, 47, 320],
    ]
    const m = elevationMetrics(coords)
    expect(m.minElevation).toBeLessThanOrEqual(100)
    expect(m.maxElevation).toBeGreaterThanOrEqual(840)
  })
})

describe('degenerate geometry', () => {
  const empty: Position[] = []
  const single: Position[] = [[11, 47]]
  const duplicated: Position[] = Array.from({ length: 20 }, () => [11, 47] as Position)

  it('survives empty, single and duplicate coordinates', () => {
    for (const coords of [empty, single, duplicated]) {
      expect(() => curvatureMetrics(coords)).not.toThrow()
      expect(() => elevationMetrics(coords)).not.toThrow()
      expect(() => shapeMetrics(coords)).not.toThrow()
    }
  })

  it('reports zeroes rather than NaN for a route with no length', () => {
    const c = curvatureMetrics(duplicated)
    expect(Number.isFinite(c.twistiness)).toBe(true)
    expect(Number.isFinite(c.turnDegPerKm)).toBe(true)

    const s = shapeMetrics(duplicated)
    expect(Number.isFinite(s.overlapRatio)).toBe(true)
    expect(Number.isFinite(s.loopArea)).toBe(true)
  })

  it('reports elevation as unavailable when the route carries none', () => {
    expect(elevationMetrics([[11, 47], [11.1, 47.1]]).available).toBe(false)
  })

  it('does not call a route with untagged segments fully paved', () => {
    // Segments with no usable distance carry no evidence either way; reporting
    // them as paved is exactly the false reassurance this module exists to
    // avoid.
    const b = wayTagBreakdown([{ startIndex: 0, distance: 0, tags: { highway: 'track' } }])
    expect(b.taggedMetres).toBe(0)
    expect(unpavedRatio(b)).toBe(0)
  })
})

describe('GPX round trip', () => {
  it('reads back what it wrote', () => {
    const gpx = routeToGpx(
      'Alpine loop',
      [
        { id: 'a', lon: 11, lat: 47, name: 'Start' },
        { id: 'b', lon: 11.2, lat: 47.1, name: 'Finish' },
      ],
      undefined,
    )
    const parsed = parseGpx(gpx)
    expect(parsed.name).toBe('Alpine loop')
    expect(parsed.waypoints).toHaveLength(2)
    expect(parsed.waypoints[0]!.lon).toBeCloseTo(11, 5)
  })

  it('rejects a file with nothing routable in it', () => {
    expect(() => parseGpx('<?xml version="1.0"?><gpx version="1.1"></gpx>')).toThrow()
  })
})

describe('saved-route storage', () => {
  afterEach(() => {
    localStorage.clear()
    vi.restoreAllMocks()
  })

  const entry: SavedRoute = {
    id: 'r1',
    name: 'Alpine loop',
    savedAt: 1,
    waypoints: [
      { id: 'a', lon: 11, lat: 47 },
      { id: 'b', lon: 11.2, lat: 47.1 },
    ],
    criteria: DEFAULT_CRITERIA,
    distance: 12_000,
    twistiness: 71,
  }

  it('round-trips a saved route', () => {
    persistSavedRoutes([entry])
    expect(loadSavedRoutes()).toEqual([entry])
  })

  it('returns nothing when there is nothing stored', () => {
    expect(loadSavedRoutes()).toEqual([])
  })

  it('survives a corrupt value rather than throwing', () => {
    localStorage.setItem(KEY, '{not json')
    expect(loadSavedRoutes()).toEqual([])

    localStorage.setItem(KEY, '{"a":1}')
    expect(loadSavedRoutes()).toEqual([])
  })

  /**
   * A single malformed entry used to survive the `Array.isArray` check and then
   * crash the saved-routes list on render, taking the whole panel with it.
   */
  it('drops malformed entries and keeps the good ones', () => {
    localStorage.setItem(KEY, JSON.stringify(['nonsense', { id: 'x' }, entry]))
    expect(loadSavedRoutes()).toEqual([entry])
  })

  it('does not throw when the quota is full', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(() => persistSavedRoutes([entry])).not.toThrow()
  })
})
