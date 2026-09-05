// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { buildGpx, parseGpx, routeToGpx } from '../src/io/gpx'
import { routeToGeoJson } from '../src/io/geojson'
import { encodeState, decodeState } from '../src/state/urlCodec'
import { PRESETS } from '../src/criteria/presets'
import type { Position, RouteResult, Waypoint } from '../src/types'

const waypoints: Waypoint[] = [
  { id: 'a', lon: 11.12345, lat: 47.54321, name: 'Start' },
  { id: 'b', lon: 11.4, lat: 47.7, name: 'Coffee & cake' },
  { id: 'c', lon: 11.9, lat: 47.2, name: 'Finish' },
]

const track: Position[] = [
  [11.12345, 47.54321, 600],
  [11.4, 47.7, 900],
  [11.9, 47.2, 500],
]

describe('GPX', () => {
  it('survives an export and re-import unchanged', () => {
    const parsed = parseGpx(buildGpx({ name: 'Alpine loop', waypoints, track }))

    expect(parsed.name).toBe('Alpine loop')
    expect(parsed.waypoints).toHaveLength(3)
    parsed.waypoints.forEach((w, i) => {
      expect(w.lon).toBeCloseTo(waypoints[i]!.lon, 6)
      expect(w.lat).toBeCloseTo(waypoints[i]!.lat, 6)
      expect(w.name).toBe(waypoints[i]!.name)
    })
    expect(parsed.track).toHaveLength(3)
    expect(parsed.track[1]![2]).toBeCloseTo(900, 1)
  })

  it('escapes names that would otherwise break the XML', () => {
    const gpx = buildGpx({
      name: 'Tom & Jerry <"loop">',
      waypoints: [{ ...waypoints[0]!, name: 'A & B' }, waypoints[1]!],
      track: [],
    })
    expect(gpx).toContain('Tom &amp; Jerry &lt;&quot;loop&quot;&gt;')
    expect(parseGpx(gpx).waypoints[0]!.name).toBe('A & B')
  })

  it('exports a curved A–B track without a second route or closing line', () => {
    const stops = [waypoints[0]!, waypoints[2]!]
    const gpx = routeToGpx('Test', stops, { coordinates: track, distance: 0, segments: [] })
    const xml = new DOMParser().parseFromString(gpx, 'application/xml')
    expect(xml.querySelectorAll('trk')).toHaveLength(1)
    expect(xml.querySelectorAll('trkseg')).toHaveLength(1)
    expect(xml.querySelectorAll('rte, rtept')).toHaveLength(0)
    expect(xml.querySelectorAll('wpt')).toHaveLength(2)
    expect(parseGpx(gpx).track).toEqual(track)
    expect(parseGpx(gpx).track.at(-1)).toEqual(track[2])
  })

  it('preserves intentionally closed tracks', () => {
    const loop = [...track, track[0]!]
    const gpx = routeToGpx('Loop', waypoints, { coordinates: loop, distance: 0, segments: [] })
    expect(parseGpx(gpx).track).toEqual(loop)
    expect(gpx).not.toContain('<rte>')
  })

  it.each([undefined, { coordinates: [], distance: 0, segments: [] }])(
    'exports route points without an empty track when geometry is unavailable (%s)',
    (route) => {
      const gpx = routeToGpx('Stops', waypoints, route)
      const xml = new DOMParser().parseFromString(gpx, 'application/xml')
      expect(xml.querySelectorAll('rte')).toHaveLength(1)
      expect(xml.querySelectorAll('rtept')).toHaveLength(3)
      expect(xml.querySelectorAll('trk, trkseg, trkpt')).toHaveLength(0)
      const parsed = parseGpx(gpx)
      expect(parsed.name).toBe('Stops')
      expect(parsed.track).toEqual([])
      expect(parsed.waypoints.map(({ id: _id, ...point }) => point)).toEqual(
        waypoints.map(({ id: _id, ...point }) => point),
      )
    },
  )

  it('still imports legacy files containing both route points and a track', () => {
    const gpx = buildGpx({ name: 'Legacy', waypoints, track }).replace(
      '</gpx>',
      '<rte><rtept lat="47" lon="11"><name>A</name></rtept>' +
        '<rtept lat="48" lon="12"><name>B</name></rtept></rte></gpx>',
    )
    const parsed = parseGpx(gpx)
    expect(parsed.track).toEqual(track)
    expect(parsed.waypoints.map((point) => point.name)).toEqual(['A', 'B'])
  })

  it('thins a track-only file down to usable via points', () => {
    const dense: Position[] = Array.from({ length: 500 }, (_, i) => [11 + i * 0.001, 47])
    const gpx = buildGpx({ name: 'Track only', waypoints: [], track: dense })
    const parsed = parseGpx(gpx)
    expect(parsed.waypoints.length).toBeGreaterThanOrEqual(2)
    expect(parsed.waypoints.length).toBeLessThanOrEqual(9)
    expect(parsed.track).toHaveLength(500)
  })

  it('rejects files that are not GPX', () => {
    expect(() => parseGpx('this is not xml at all')).toThrow()
    expect(() => parseGpx('<gpx></gpx>')).toThrow(/no usable route points/)
  })
})

describe('GeoJSON export', () => {
  it('writes the line first, then a point per waypoint', () => {
    const route: RouteResult = { coordinates: track, distance: 1234, segments: [] }
    const fc = routeToGeoJson('Test', waypoints, route)
    expect(fc.features[0]!.geometry.type).toBe('LineString')
    expect(fc.features).toHaveLength(4)
  })
})

describe('shareable link', () => {
  it('round-trips waypoints and criteria', () => {
    const criteria = PRESETS[4]!.criteria
    const restored = decodeState(encodeState(waypoints, criteria))

    expect(restored).toBeDefined()
    expect(restored!.criteria).toEqual(criteria)
    restored!.waypoints.forEach((w, i) => {
      // Coordinates are rounded to five decimals, about a metre.
      expect(w.lon).toBeCloseTo(waypoints[i]!.lon, 5)
      expect(w.lat).toBeCloseTo(waypoints[i]!.lat, 5)
      expect(w.name).toBe(waypoints[i]!.name)
    })
  })

  it('stays short enough to paste', () => {
    const many: Waypoint[] = Array.from({ length: 12 }, (_, i) => ({
      id: `w${i}`,
      lon: 11 + i * 0.31,
      lat: 47 + i * 0.17,
    }))
    const encoded = encodeState(many, PRESETS[2]!.criteria)
    expect(encoded.length).toBeLessThan(300)
    expect(decodeState(encoded)!.waypoints).toHaveLength(12)
  })

  it('returns undefined for junk instead of throwing', () => {
    expect(decodeState('not-a-real-payload')).toBeUndefined()
    expect(decodeState('')).toBeUndefined()
  })
})
