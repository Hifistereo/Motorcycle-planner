import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseBRouterGeoJson, parseWayTags } from '../src/routing/brouter/parse'
import { wayTagBreakdown, unpavedRatio, smallRoadRatio } from '../src/analysis/waytags'
import { profileParams } from '../src/routing/brouter/params'
import { bakeProfile } from '../src/routing/brouter/bake'
import { MOTORCYCLE_PROFILE_TEXT } from '../src/routing/brouter/profileText'
import { PRESETS } from '../src/criteria/presets'
import { brouterResponse, switchbackLine } from './fixtures/brouter'

/** Every tag the route analysis depends on must survive the round trip. */
const REQUIRED_TAGS = [
  'highway',
  'surface',
  'smoothness',
  'tracktype',
  'maxspeed',
  'motor_vehicle',
  'motorcycle',
]

describe('BRouter response parsing', () => {
  const coords = switchbackLine([11, 47], 4, 400, 100)
  const response = brouterResponse(coords, {
    trackLength: 2100,
    totalTime: 190,
    ascend: 100,
    segments: [
      { distance: 900, tags: { highway: 'tertiary', surface: 'asphalt', maxspeed: '60' } },
      {
        distance: 700,
        tags: { highway: 'track', surface: 'gravel', tracktype: 'grade3', smoothness: 'bad' },
      },
      { distance: 500, tags: { highway: 'unclassified', motor_vehicle: 'yes', motorcycle: 'yes' } },
    ],
  })

  it('reads geometry and headline figures', () => {
    const route = parseBRouterGeoJson(response)
    expect(route.coordinates.length).toBe(coords.length)
    expect(route.distance).toBe(2100)
    expect(route.duration).toBe(190)
    expect(route.ascend).toBe(100)
  })

  it('decodes the WayTags column into per-segment tags', () => {
    const route = parseBRouterGeoJson(response)
    expect(route.segments).toHaveLength(3)
    expect(route.segments[1]!.tags).toMatchObject({
      highway: 'track',
      surface: 'gravel',
      tracktype: 'grade3',
    })
    expect(route.segments[0]!.startIndex).toBe(0)
    expect(route.segments[1]!.startIndex).toBeGreaterThan(0)
  })

  it('summarises road class and surface', () => {
    const breakdown = wayTagBreakdown(parseBRouterGeoJson(response).segments)
    expect(breakdown.available).toBe(true)
    expect(breakdown.taggedMetres).toBe(2100)
    expect(breakdown.roadClass.tertiary).toBe(900)
    expect(breakdown.roadClass.track).toBe(700)
    expect(breakdown.worstTrackGrade).toBe(3)
    expect(breakdown.roughMetres).toBe(700)
    // The 500 m of unclassified road carries no surface tag. Treating it as
    // sealed rather than unknown puts it in the denominator, so this route
    // reads as a third unpaved rather than the 700/1600 it used to report.
    expect(unpavedRatio(breakdown)).toBeCloseTo(700 / 2100, 3)
    expect(smallRoadRatio(breakdown)).toBeCloseTo(1, 3)
  })

  it('degrades to geometry-only when the server sends no messages block', () => {
    // A server that returns no way tags must leave surface unknown rather than
    // implying a fully paved route.
    const bare = brouterResponse(coords, { trackLength: 2100, includeMessages: false })
    const route = parseBRouterGeoJson(bare)
    expect(route.segments).toEqual([])
    expect(wayTagBreakdown(route.segments).available).toBe(false)
  })

  it('rejects a response with no geometry', () => {
    expect(() => parseBRouterGeoJson({ type: 'FeatureCollection', features: [] })).toThrow()
  })

  it('parses a space-separated key=value tag list', () => {
    expect(parseWayTags('highway=tertiary surface=asphalt maxspeed=60')).toEqual({
      highway: 'tertiary',
      surface: 'asphalt',
      maxspeed: '60',
    })
    expect(parseWayTags('')).toEqual({})
  })
})

describe('motorcycle.brf', () => {
  it('references every tag the analysis needs, so they come back in WayTags', () => {
    // BRouter only reports tags a profile actually mentions, so a tag dropped
    // from the profile silently disappears from the analysis.
    for (const tag of REQUIRED_TAGS) {
      expect(MOTORCYCLE_PROFILE_TEXT, `profile must reference ${tag}`).toContain(`${tag}=`)
    }
  })

  it('declares every tunable the client overrides', () => {
    for (const name of Object.keys(profileParams(PRESETS[0]!.criteria))) {
      expect(MOTORCYCLE_PROFILE_TEXT, `profile must declare %${name}%`).toContain(`%${name}%`)
    }
  })

  it('allows motorcycles onto motorways, unlike the moped profile it derives from', () => {
    expect(MOTORCYCLE_PROFILE_TEXT).toContain('highway=motorway')
    expect(MOTORCYCLE_PROFILE_TEXT).toContain('motorcycleaccess')
  })
})

describe('profile parameters', () => {
  it('sends booleans as 1 and 0', () => {
    // BRouter injects overrides through Float.parseFloat, so "true" throws.
    const params = profileParams({
      ...PRESETS[0]!.criteria,
      avoidMotorways: true,
      avoidTolls: false,
    })
    expect(params['avoid_motorways']).toBe('1')
    expect(params['avoid_toll']).toBe('0')
    for (const value of Object.values(params)) {
      expect(Number.isFinite(Number(value)), `${value} must parse as a float`).toBe(true)
    }
  })

  it('maps each preset to a distinct parameter set', () => {
    const seen = new Set(PRESETS.map((p) => JSON.stringify(profileParams(p.criteria))))
    expect(seen.size).toBe(PRESETS.length)
  })

  it('derives the track-grade ceiling from difficulty when unset', () => {
    const params = profileParams({ ...PRESETS[0]!.criteria, difficulty: 4 })
    expect(params['max_tracktype']).toBe('4')
    const explicit = profileParams({ ...PRESETS[0]!.criteria, difficulty: 4, maxTrackGrade: 1 })
    expect(explicit['max_tracktype']).toBe('1')
  })

  it('slows the time estimate on twisty and unpaved routes', () => {
    const fast = Number(profileParams({ ...PRESETS[0]!.criteria, curviness: 0, unpaved: 0 })['maxSpeed'])
    const slow = Number(profileParams({ ...PRESETS[0]!.criteria, curviness: 100, unpaved: 100 })['maxSpeed'])
    expect(slow).toBeLessThan(fast)
  })
})

describe('profile baking (fallback for servers without profile: support)', () => {
  it('replaces the declared defaults in place', () => {
    const baked = bakeProfile(MOTORCYCLE_PROFILE_TEXT, { curviness: '100', avoid_motorways: '0' })
    expect(baked).toMatch(/assign\s+curviness\s*=\s*100\s/)
    expect(baked).toMatch(/assign\s+avoid_motorways\s*=\s*0\s/)
    expect(baked).toContain('%curviness%')
    expect(baked.split('\n').length).toBe(MOTORCYCLE_PROFILE_TEXT.split('\n').length)
  })

  it('ignores names the profile does not declare', () => {
    expect(bakeProfile(MOTORCYCLE_PROFILE_TEXT, { nonsense: '1' })).toBe(MOTORCYCLE_PROFILE_TEXT)
  })
})

describe('captured live responses', () => {
  // Drop a real capture in as test/fixtures/<name>.real.json and it is checked
  // here. Nothing to assert against until then, so the test reports itself.
  const dir = join(import.meta.dirname, 'fixtures')
  const captures = readdirSync(dir).filter((f) => f.endsWith('.real.json'))

  it.skipIf(captures.length === 0)('carry every tag the analysis needs', () => {
    for (const file of captures) {
      const route = parseBRouterGeoJson(JSON.parse(readFileSync(join(dir, file), 'utf8')))
      expect(route.segments.length, `${file} has no messages block`).toBeGreaterThan(0)
      const present = new Set(route.segments.flatMap((s) => Object.keys(s.tags)))
      expect(present.has('highway'), `${file} is missing highway tags`).toBe(true)
    }
  })
})
