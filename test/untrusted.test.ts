// @vitest-environment happy-dom
import { compressToEncodedURIComponent } from 'lz-string'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CRITERIA, PRESETS } from '../src/criteria/presets'
import { buildGpx, parseGpx } from '../src/io/gpx'
import { loadSavedRoutes, persistSavedRoutes, type SavedRoute } from '../src/state/storage'
import { decodeState, encodeState } from '../src/state/urlCodec'
import { duration, slug } from '../src/ui/format'

const link = (payload: object) => decodeState(compressToEncodedURIComponent(JSON.stringify({ v: 1, ...payload })))
const W = [2400000, 5700000, 1000, 1000]
const C = [70, 65, 0, 2, 0, 11]

describe('shared links', () => {
  it('still opens links written before the newer fields existed', () => {
    expect(link({ w: W, c: C })?.waypoints).toHaveLength(2)
    expect(link({ w: W })?.criteria).toMatchObject({ curviness: 70, difficulty: 2 })
    for (const { criteria } of PRESETS) {
      expect(decodeState(encodeState([{ id: 'a', lon: 24, lat: 57 }, { id: 'b', lon: 25, lat: 57 }], criteria))!.criteria).toEqual(criteria)
    }
  })
  it.each([
    ['latitude off the globe', { w: [2400000, 57000000, 1, 1], c: C }],
    ['text coordinates', { w: ['x', 1, 2, 3], c: C }],
    ['null coordinates', { w: [null, null, 1, 1], c: C }],
    ['odd number of values', { w: [1, 2, 3], c: C }],
    ['thousands of points', { w: Array(4000).fill(1), c: C }],
    ['curviness out of range', { w: W, c: [9999, 65, 0, 2, 0, 11] }],
    ['text criteria', { w: W, c: [70, 65, 'x', 2, 0, 11] }],
    ['unknown difficulty', { w: W, c: [70, 65, 0, 42, 0, 11] }],
  ])('rejects a damaged link: %s', (_name, payload) => { expect(link(payload)).toBeUndefined() })
})

describe('saved routes', () => {
  const KEY = 'motorcycle-planner:routes:v1'
  const good: SavedRoute = { id: 'r', name: 'Vidzeme', savedAt: 1, criteria: DEFAULT_CRITERIA, heading: 30,
    waypoints: [{ id: 'a', lon: 24, lat: 57 }, { id: 'b', lon: 25, lat: 57, name: 'Cēsis' }] }
  afterEach(() => { localStorage.clear(); vi.unstubAllGlobals() })

  it('drops malformed entries and keeps the good ones', () => {
    localStorage.setItem(KEY, JSON.stringify([null, 'x', { id: 'a', name: 'x' }, { ...good, criteria: null },
      { ...good, waypoints: [{ id: 'a', lon: 24, lat: 570 }, good.waypoints[1]] }, good]))
    expect(loadSavedRoutes()).toEqual([good])
  })
  it('survives storage that is not a list', () => {
    for (const raw of ['{bad', '{}', 'null']) { localStorage.setItem(KEY, raw); expect(loadSavedRoutes()).toEqual([]) }
  })
  it('reports a full or blocked storage instead of pretending', () => {
    expect(persistSavedRoutes([good])).toBe(true)
    vi.stubGlobal('localStorage', { clear() {}, setItem() { throw new DOMException('full', 'QuotaExceededError') } })
    expect(persistSavedRoutes([good])).toBe(false)
  })
})

describe('GPX from other apps', () => {
  const trk = (n: number) => `<trk><trkseg>${Array.from({ length: n }, (_, i) => `<trkpt lat="${57 + i / 1000}" lon="24"/>`).join('')}</trkseg></trk>`
  const wpt = (lat: number, name: string) => `<wpt lat="${lat}" lon="24"><name>${name}</name></wpt>`

  it('follows the track, not the fuel stops beside it', () => {
    const { waypoints } = parseGpx(`<gpx creator="X">${wpt(57.03, 'Fuel')}${wpt(57.05, 'Cafe')}${trk(100)}</gpx>`)
    expect(waypoints[0]!.lat).toBeCloseTo(57); expect(waypoints.at(-1)!.lat).toBeCloseTo(57.099)
  })
  it('uses waypoints that start and finish with the track', () => {
    expect(parseGpx(`<gpx creator="X">${wpt(57, 'A')}${wpt(57.05, 'B')}${wpt(57.099, 'C')}${trk(100)}</gpx>`).waypoints.map((w) => w.name)).toEqual(['A', 'B', 'C'])
  })
  it('trusts the waypoints in our own exports even when the road starts further away', () => {
    const gpx = buildGpx({ name: 'x', waypoints: [{ id: 'a', lon: 24, lat: 57.05, name: 'A' }, { id: 'b', lon: 24, lat: 57.5, name: 'B' }], track: [[24, 57.1], [24, 57.4]] })
    expect(parseGpx(gpx).waypoints.map((w) => w.name)).toEqual(['A', 'B'])
  })
  it('skips points without usable coordinates instead of placing them at 0,0', () => {
    const { waypoints } = parseGpx('<gpx><rte><rtept/><rtept lat="" lon=""/><rtept lat="570" lon="24"/><rtept lat="57" lon="24"/><rtept lat="57.1" lon="24"/></rte></gpx>')
    expect(waypoints.map((w) => w.lat)).toEqual([57, 57.1])
  })
  it('reads an empty elevation as missing, not as sea level', () => {
    expect(parseGpx('<gpx><trk><trkseg><trkpt lat="57" lon="24"><ele/></trkpt><trkpt lat="57.1" lon="24"><ele>12</ele></trkpt></trkseg></trk></gpx>').track)
      .toEqual([[24, 57], [24, 57.1, 12]])
  })
  it('never exceeds the via cap and always keeps both ends', () => {
    for (let n = 2; n <= 40; n++) {
      const { waypoints } = parseGpx(`<gpx>${trk(n)}</gpx>`)
      expect(waypoints.length).toBe(Math.min(n, 8)); expect(waypoints.at(-1)!.lat).toBeCloseTo(57 + (n - 1) / 1000)
    }
  })
  it('reduces a huge route-point list and says so', () => {
    const parsed = parseGpx(`<gpx><rte>${Array.from({ length: 2000 }, (_, i) => `<rtept lat="${57 + i / 10000}" lon="24"/>`).join('')}</rte></gpx>`)
    expect(parsed.waypoints).toHaveLength(40); expect(parsed.reducedFrom).toBe(2000)
  })
})

describe('formatting', () => {
  it('carries 60 minutes into the hour', () => {
    expect([59, 3569, 3590, 7190].map(duration)).toEqual(['1 m', '59 m', '1 h 00 m', '2 h 00 m'])
  })
  it('keeps non-English letters in file names', () => {
    expect(slug('Rīga – Cēsis: loks!')).toBe('Rīga-Cēsis-loks'); expect(slug('../..')).toBe('route'); expect(slug('')).toBe('route')
  })
})
