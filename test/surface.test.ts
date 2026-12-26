import { describe, expect, it } from 'vitest'
import { describeSurface } from '../src/analysis/waytags'
import { analyseRoute, unknownSurfaceRatio, unpavedRatio, wayTagBreakdown } from '../src/analysis'
import { PRESETS } from '../src/criteria/presets'
import { scoreCandidate } from '../src/generate/score'
import { profileParams } from '../src/routing/brouter/params'
import type { RouteResult, RouteSegment } from '../src/types'
import { wayCost } from './helpers/brf'

const preset = (id: string) => profileParams(PRESETS.find((p) => p.id === id)!.criteria)
const PAVED_ONLY = PRESETS.filter((p) => p.criteria.unpaved === 0).map((p) => p.id)

describe('what the routing profile charges for a surface', () => {
  // Live, Sigulda to Ergli on "Curvy": 41 of 79 km went over untagged tracks,
  // because those cost 1.5 against 2.3 for a sealed primary road.
  it.each(PAVED_ONLY)('%s never prefers a track over any sealed road', (id) => {
    const track = Math.min(...[undefined, 'grade1', 'grade2'].map((tracktype) =>
      wayCost(preset(id), { highway: 'track', ...(tracktype ? { tracktype } : {}) })))
    for (const highway of ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential']) {
      expect(track, highway).toBeGreaterThan(3 * wayCost(preset(id), { highway, surface: 'asphalt' }))
    }
  })

  it.each(['clay', 'rock', 'stone', 'grass_paver', 'gravel'])('treats %s as unpaved', (surface) => {
    expect(wayCost(preset('curvy'), { highway: 'unclassified', surface })).toBeGreaterThan(10)
  })

  it('charges for an unknown surface when paved roads were asked for, less than for gravel', () => {
    const cost = (tags: Record<string, string>) => wayCost(preset('curvy'), { highway: 'unclassified', ...tags })
    expect(cost({})).toBeGreaterThan(cost({ surface: 'asphalt' }))
    expect(cost({})).toBeLessThan(cost({ surface: 'gravel' }))
    expect(cost({ smoothness: 'good' })).toBeCloseTo(cost({ surface: 'asphalt' }), 5)
  })

  it('still welcomes tracks on Adventure', () => {
    expect(wayCost(preset('adventure'), { highway: 'track' }))
      .toBeLessThan(wayCost(preset('adventure'), { highway: 'tertiary', surface: 'asphalt' }))
  })

  it('keeps every cost at or above 1, which the route search relies on', () => {
    for (const curviness of ['0', '50', '100']) for (const smallroads of ['0', '50', '100']) {
      for (const unpaved of ['0', '50', '100']) for (const surface of ['', 'asphalt', 'gravel', 'sett']) {
        for (const highway of ['trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'track']) {
          expect(wayCost({ curviness, smallroads, unpaved }, { highway, surface })).toBeGreaterThanOrEqual(1)
        }
      }
    }
  })
})

describe('reporting surfaces', () => {
  const segments: RouteSegment[] = [
    { startIndex: 0, distance: 95_000, tags: { highway: 'secondary' } },
    { startIndex: 1, distance: 5_000, tags: { highway: 'track', surface: 'gravel' } },
  ]
  const route: RouteResult = { coordinates: [[24, 57], [25, 57.5]], distance: 100_000, segments }

  it('measures unpaved against the whole route and reports the unknown part', () => {
    const tags = wayTagBreakdown(segments)
    expect(unpavedRatio(tags)).toBeCloseTo(0.05)
    expect(unknownSurfaceRatio(tags)).toBeCloseTo(0.95)
    expect(describeSurface(tags)).toBe('5% unpaved · 95% unknown surface')
    expect(describeSurface(wayTagBreakdown([]))).toBeUndefined()
  })

  it('does not describe a route of unknown surface as sealed', () => {
    const drivers = (surface?: string) => analyseRoute({ ...route,
      segments: [{ startIndex: 0, distance: 100_000, tags: { highway: 'secondary', ...(surface ? { surface } : {}) } }],
    }).difficulty.drivers.join()
    expect(drivers()).not.toContain('sealed')
    expect(drivers('asphalt')).toContain('sealed')
  })

  it('scores a loop of known paved roads above one of unknown surface', () => {
    const score = (tags: Record<string, string>) => scoreCandidate(
      analyseRoute({ ...route, segments: [{ startIndex: 0, distance: 100_000, tags: { highway: 'tertiary', ...tags } }] }),
      { overlapRatio: 0, selfIntersections: 0, loopArea: 0.5 }, PRESETS[2]!.criteria, 100_000).roadSurfaceMatch
    expect(score({ surface: 'asphalt' })).toBeGreaterThan(score({}))
    expect(score({})).toBeGreaterThan(score({ surface: 'gravel' }))
  })
})
