import { describe, expect, it } from 'vitest'
import { googleMapsLink, wazeLink } from '../src/io/mapsLinks'
import { steadyZoom, zoomFor, zoomToShow } from '../src/navigation/camera'
import { isDark, sunHeight } from '../src/navigation/daylight'
import type { Position, Waypoint } from '../src/types'
import { line, place, routeOf } from './helpers/replay'

const kmh = (v: number) => v / 3.6

describe('zoom', () => {
  it('shows more road the faster the ride', () => {
    const zooms = [0, 30, 50, 70, 90, 130, 200].map((v) => zoomFor(kmh(v)))
    for (let i = 1; i < zooms.length; i++) expect(zooms[i]!).toBeLessThanOrEqual(zooms[i - 1]!)
    expect(zooms[0]! - zooms[5]!).toBeGreaterThan(2)
  })

  it('comes closer shortly before a turn, and only then', () => {
    expect(zoomFor(kmh(90), 200)).toBeGreaterThan(zoomFor(kmh(90)))
    expect(zoomFor(kmh(90), 600)).toBe(zoomFor(kmh(90)))
    expect(zoomFor(0, 10)).toBeLessThanOrEqual(17.2)
  })

  it('does not follow every small change of speed', () => {
    expect(steadyZoom(15, 15.1)).toBe(15)
    expect(steadyZoom(15, 15.6)).toBe(15.6)
  })
})

describe('day and night', () => {
  const riga: Position = [24.1, 56.95]
  it.each([
    ['2026-06-21T10:30:00Z', false], ['2026-06-21T22:30:00Z', true], ['2026-06-21T19:00:00Z', false],
    ['2026-12-21T10:30:00Z', false], ['2026-12-21T15:30:00Z', true], ['2026-12-21T05:00:00Z', true],
  ])('knows Riga at %s', (when, dark) => expect(isDark(riga, new Date(when))).toBe(dark))

  it('puts the midsummer noon sun where the almanac does', () => {
    expect(sunHeight(riga, new Date('2026-06-21T10:25:00Z'))).toBeCloseTo(56.5, 0)
  })
})

describe('links to other apps', () => {
  const coordinates = line([0, 0], [4000, 0], [4000, 4000])
  const route = routeOf(coordinates)
  const point = (east: number, north: number, extra: Partial<Waypoint> = {}): Waypoint => {
    const [lon, lat] = place(east, north)
    return { id: `${east}-${north}`, lon, lat, ...extra }
  }
  const vias = (url: string) => new URL(url).searchParams.get('waypoints')!.split('|')
  const text = (w: Waypoint) => `${w.lat.toFixed(5)},${w.lon.toFixed(5)}`

  it('puts stops first and fills up from the route, in riding order', () => {
    const stop = point(4000, 1000)
    const { url, leftOut } = googleMapsLink([point(0, 0), point(1000, 0, { role: 'shaping' }), stop, point(4000, 4000)], route)
    expect(url.length).toBeLessThan(2048)
    expect(leftOut).toBe(0)
    const got = vias(url)
    expect(got).toHaveLength(3)
    expect(got).toContain(text(stop))
    const along = got.map((p) => { const [lat, lon] = p.split(',').map(Number) as [number, number]; return (lon - 24.5) + (lat - 57) })
    expect([...along].sort((a, b) => a - b)).toEqual(along)
    expect(new URL(url).searchParams.get('destination')).toBe(text(point(4000, 4000)))
  })

  it('says how many stops do not fit', () => {
    const stops = [500, 1000, 1500, 2000, 2500].map((e) => point(e, 0))
    const { url, leftOut } = googleMapsLink([point(0, 0), ...stops, point(4000, 4000)], route)
    expect(vias(url)).toEqual(stops.slice(0, 3).map(text))
    expect(leftOut).toBe(2)
  })

  it('gives Waze one destination', () => {
    const url = new URL(wazeLink(point(0, 0)))
    expect(url.searchParams.get('ll')).toBe(text(point(0, 0)))
    expect(url.searchParams.get('navigate')).toBe('yes')
  })
})

describe('showing where to join', () => {
  it('goes further out the further away the place is, and never past seeing nothing', () => {
    const zooms = [500, 2000, 8000, 20_000].map((m) => zoomToShow(m, 57, 390, 500))
    expect(zooms).toEqual([...zooms].sort((a, b) => b - a))
    expect(zoomToShow(500_000, 57, 390, 500)).toBeGreaterThanOrEqual(9)
    // 2 km has to fit into the room behind the rider.
    const metresPerPixel = (78_271.5 * Math.cos((57 * Math.PI) / 180)) / 2 ** zooms[1]!
    expect(2000 / metresPerPixel).toBeLessThan(500 * 0.3)
  })
})
