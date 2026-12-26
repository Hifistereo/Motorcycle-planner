import { describe, expect, it } from 'vitest'
import { destination, resample } from '../src/analysis/geo'
import { countedOutAndBack, detectBacktracking, sharedGeometry } from '../src/generate/backtracking'
import { repairWaypoints } from '../src/generate/roundTrip'
import type { Position } from '../src/types'
const start: Position = [24, 57]
const p = (east: number, north: number): Position => destination(destination(start, 90, east), 0, north)
function feedback() {
  const a = p(10_000, 0), b = p(20_000, 10_000)
  const tipA = destination(a, 180, 4540), tipB = destination(b, 90, 4440)
  return { a, b, tipA, tipB, coords: [start, a, tipA, a, b, tipB, b, p(0, 20_000), start] }
}
describe('directional backtracking', () => {
  it('measures both 4.54 and 4.44 km excursions as 17.96 km total', () => {
    const result = detectBacktracking(feedback().coords)
    expect(result.totalM).toBeCloseTo(17_960, -1)
    expect(result.longestBranchM).toBeCloseTo(4540, -1)
    expect(result.sections.filter((s) => s.spur).length).toBeGreaterThanOrEqual(2)
  })
  it('repairs both generated vias without changing start or finish', () => {
    const f = feedback()
    const waypoints = [start, f.tipA, f.tipB, start].map(([lon, lat], i) => ({ lon, lat, id: String(i) }))
    const repaired = repairWaypoints({ waypoints, backtracking: detectBacktracking(f.coords) })!
    expect(repaired[0]).toEqual(waypoints[0]); expect(repaired[3]).toEqual(waypoints[3])
    expect(repaired[1]!.lon).toBeCloseTo(f.a[0], 5)
    expect(repaired[2]!.lat).toBeCloseTo(f.b[1], 5)
  })
  it('counts the shared start/end approach', () => {
    const a = p(2000, 0)
    const result = detectBacktracking([start, a, p(5000, 5000), p(0, 5000), a, start])
    expect(result.totalM).toBeCloseTo(4000, -1)
    expect(result.sections.filter((s) => s.spur)).toHaveLength(0)
  })
  it('recognises differently sampled reverse passes', () => {
    const out = resample([start, p(3000, 0)], 37)
    const back = resample([p(3000, 0), start], 61)
    expect(detectBacktracking([...out, ...back]).totalM).toBeGreaterThan(5800)
  })
  it('recognises slightly shifted reverse passes, but not separated parallel roads', () => {
    const shifted = [start, p(3000, 0), p(3000, 5), p(0, 5)]
    expect(detectBacktracking(shifted).totalM).toBeGreaterThan(5700)
    expect(detectBacktracking([start, p(3000, 0), p(3000, 40), p(0, 40)]).totalM).toBe(0)
  })
  it('does not count a crossing or short hairpin as an excursion', () => {
    expect(detectBacktracking([p(-1000, -1000), p(1000, 1000), p(-1000, 1000), p(1000, -1000)]).totalM).toBe(0)
    expect(detectBacktracking([start, p(50, 0), p(50, 10), p(0, 10)]).totalM).toBe(0)
  })
  it('does not double count intervals found by both methods or multiple revisits', () => {
    const coords = [start, p(1000, 0), start, p(1000, 0), start]
    expect(detectBacktracking(coords).totalM).toBeLessThanOrEqual(4001)
  })
  it('detects duplicate geometry despite different vertex density', () => {
    const line = feedback().coords
    expect(sharedGeometry(line, resample(line, 43))).toBeGreaterThan(0.85)
  })
  it('does not hold the shared street out of town against the limit', () => {
    const loop = (stem: number) => {
      const a = p(stem, 0)
      return detectBacktracking([start, a, p(20_000, 20_000), p(0, 20_000), a, start])
    }
    const short = loop(700)
    expect(short.totalM).toBeCloseTo(1400, -1)
    expect(countedOutAndBack(short)).toBeCloseTo(0, 0)
    // Beyond 1.5 km each way the rest counts in full.
    expect(countedOutAndBack(loop(4000))).toBeCloseTo(5000, -1)
  })
  it('still counts a dead end that is not at the start', () => {
    const f = feedback()
    expect(countedOutAndBack(detectBacktracking(f.coords))).toBeCloseTo(17_960, -1)
  })
  it('counts one section once on a long, winding route', () => {
    // Measured along its samples, a winding line comes out shorter than it is.
    // That shifted the second pass by 200 m or more and counted it twice.
    const wiggle: Position[] = Array.from({ length: 4000 }, (_, i) => p(300 + i * 5, 300 + (i % 2) * 12))
    const spur = [p(0, 0), p(300, 300)]
    const result = detectBacktracking([...spur, ...wiggle, p(20_000, 9000), p(300, 9000), ...[...spur].reverse()])
    expect(result.totalM).toBeLessThan(2 * 424 + 60)
  })
  it('repairs a via that the router snapped to a road several hundred metres away', () => {
    const f = feedback()
    const asked = destination(f.tipA, 200, 700)
    const waypoints = [start, asked, f.b, start].map(([lon, lat], i) => ({ lon, lat, id: String(i) }))
    const repaired = repairWaypoints({ waypoints, backtracking: detectBacktracking(f.coords) })!
    expect(repaired[1]!.lat).toBeCloseTo(f.a[1], 5)
  })
  it('moves the via out of the whole excursion, across a split carriageway', () => {
    const a = p(10_000, 0), tip = p(10_000, -9000)
    // The same road for 4 km, 150 m of separate carriageways, then the same road again.
    const coords = [start, a, p(10_000, -4000), p(10_060, -4075), p(10_000, -4150), tip,
      p(10_000, -4150), p(9940, -4075), p(10_000, -4000), a, p(20_000, 10_000), start]
    const waypoints = [start, tip, p(20_000, 10_000), start].map(([lon, lat], i) => ({ lon, lat, id: String(i) }))
    const repaired = repairWaypoints({ waypoints, backtracking: detectBacktracking(coords) })!
    expect(repaired[1]!.lat).toBeCloseTo(a[1], 4)
  })
})
