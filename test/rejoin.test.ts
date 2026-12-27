import { describe, expect, it } from 'vitest'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { assessConnector, isClearlyGood, maxSkipM, rejoinTargets, suggestPlace, touchesAt, type RejoinRequest } from '../src/navigation/rejoin'
import { buildTrack } from '../src/navigation/track'
import { line, place, routeOf } from './helpers/replay'

const track = buildTrack(line([0, 0], [10_000, 0]))
const request = (extra: Partial<RejoinRequest> = {}): RejoinRequest =>
  ({ track, at: place(1000, 600), leftAtM: 1000, limitM: track.total, criteria: { ...DEFAULT_CRITERIA, unpaved: 0 }, ...extra })
const surfaced = (surface: string) => {
  const route = routeOf(line([1000, 600], [2000, 600], [2000, 0], [2300, 0]))
  return { ...route, segments: [{ startIndex: 0, distance: route.distance, tags: { highway: 'unclassified', surface } }] }
}

describe('where to rejoin', () => {
  it('asks for at most three places, all ahead of where the rider left and within the limits', () => {
    const targets = rejoinTargets(request({ course: 90 }))
    expect(targets.length).toBeLessThanOrEqual(3)
    for (const t of targets) {
      expect(t).toBeGreaterThanOrEqual(1000)
      expect(t).toBeLessThanOrEqual(1000 + maxSkipM(track))
    }
  })

  it('never asks for a place beyond a stop that still has to be visited', () => {
    for (const t of rejoinTargets(request({ limitM: 1400, course: 90 }))) expect(t).toBeLessThanOrEqual(1400)
    expect(rejoinTargets(request({ limitM: 900 }))).toEqual([1000])
  })

  it('looks ahead of the rider rather than behind', () => {
    const [ahead] = rejoinTargets(request({ at: place(1600, 300), course: 90 }))
    expect(ahead).toBeGreaterThan(1400)
  })
})

describe('judging a road back', () => {
  it('measures the ridden distance and what is left out', () => {
    const found = assessConnector(request(), surfaced('asphalt'))!
    expect(found.connector.track.total).toBeGreaterThan(1550)
    expect(found.connector.track.total).toBeLessThan(1650)
    expect(Math.abs(found.skippedM - 1000)).toBeLessThan(30)
    expect(found).toMatchObject({ uTurns: 0, unsuitableM: 0 })
    expect(isClearlyGood(found)).toBe(true)
  })

  it('holds gravel against it, unless the rider asked for gravel', () => {
    const gravel = assessConnector(request(), surfaced('gravel'))!
    expect(gravel.unsuitableM).toBeGreaterThan(1500)
    expect(isClearlyGood(gravel)).toBe(false)
    expect(gravel.cost).toBeGreaterThan(assessConnector(request(), surfaced('asphalt'))!.cost)
    const welcome = request({ criteria: { ...DEFAULT_CRITERIA, unpaved: 100 } })
    expect(assessConnector(welcome, surfaced('gravel'))!.unsuitableM).toBe(0)
  })

  it('counts having to turn round straight away', () => {
    expect(assessConnector(request({ course: 270 }), surfaced('asphalt'))!.uTurns).toBe(1)
  })

  it('does not join by crossing the route, or by riding it backwards', () => {
    expect(assessConnector(request(), routeOf(line([1500, 600], [1500, -600])))).toBeUndefined()
    expect(assessConnector(request(), routeOf(line([2500, 600], [2500, 0], [1200, 0])))).toBeUndefined()
  })

  it('does not accept one that leaves out more than allowed', () => {
    expect(assessConnector(request(), routeOf(line([1000, 600], [6000, 600], [6000, 0], [6300, 0])))).toBeUndefined()
  })
})

describe('places on the way', () => {
  it('counts from how far the rider has got beside the route, not from where they left it', () => {
    const beside = request({ at: place(6000, 600), course: 90, leftAtM: 1000, besideM: 6000 })
    expect(suggestPlace(request({ at: place(6000, 600), course: 90, leftAtM: 1000 }))).toBeLessThanOrEqual(1000 + maxSkipM(track))
    expect(suggestPlace(beside)).toBeGreaterThan(5900)
    // Leaving out what was ridden beside is nearly free; what comes after it is not.
    const joined = assessConnector(beside, routeOf(line([6000, 600], [7000, 600], [7000, 0], [7300, 0])))!
    expect(joined.skippedM).toBeCloseTo(6000, -1)
    expect(joined.missedM).toBeCloseTo(1000, -1)
    expect(joined.cost).toBeLessThan(1600 + 800 + 300)
  })

  it('never goes beyond a stop, however far the rider has got', () => {
    const held = request({ at: place(6000, 600), course: 90, besideM: 6000, limitM: 3000, farthestM: 3000, reachM: 9000 })
    for (const t of rejoinTargets(held)) expect(t).toBeLessThanOrEqual(3000)
  })

  it('stays with the place shown until another is clearly better', () => {
    const shown = suggestPlace(request({ at: place(1500, 600), course: 0 }))
    for (const east of [1480, 1550, 1600, 1650]) expect(suggestPlace(request({ at: place(east, 600), course: 0 }), shown)).toBe(shown)
    expect(suggestPlace(request({ at: place(2600, 600), course: 90, besideM: 2600 }), shown)).toBeGreaterThan(2500)
  })

  it('does not lead back to the start of a ride that the rider has ridden away from', () => {
    const away = { at: place(4000, 1500), course: 0, leftAtM: 0, reachM: 6000 }
    expect(suggestPlace(request({ ...away, awayM: 3000 }))).toBeGreaterThan(2500)
  })
})

describe('a road that only gets across further on', () => {
  const over = routeOf(line([1000, 600], [3000, 600], [3000, 0], [2000, 0], [2300, 0]))

  it('is noticed, so that the crossing itself can be asked for', () => {
    expect(Math.abs(touchesAt(request(), over)! - 3000)).toBeLessThan(40)
  })

  it('is not seen where the road simply joins, or crosses without a junction', () => {
    expect(touchesAt(request(), surfaced('asphalt'))).toBeUndefined()
    expect(touchesAt(request(), routeOf(line([1500, 600], [1500, -600])))).toBeUndefined()
  })
})

describe('the surface of a road back', () => {
  const judged = (tags: Record<string, string>, criteria = {}) => {
    const route = surfaced('asphalt')
    return assessConnector(request({ criteria: { ...DEFAULT_CRITERIA, unpaved: 0, difficulty: 2, ...criteria } }), { ...route, segments: [{ ...route.segments[0]!, tags }] })!
  }

  it('is never taken for paved when it is not known', () => {
    const unknown = judged({ highway: 'track' })
    expect(unknown.connector.surface.unknownM + unknown.connector.surface.unpavedM).toBeGreaterThan(1500)
    expect(unknown.unsuitableM).toBeGreaterThan(judged({ highway: 'tertiary', surface: 'asphalt' }).unsuitableM)
    const none = assessConnector(request(), { ...surfaced('asphalt'), segments: [] })!
    expect(none.connector.surface.unknownM).toBeGreaterThan(1500)
  })

  it('counts most when it is beyond the difficulty the rider chose', () => {
    const rough = judged({ highway: 'track', surface: 'gravel', tracktype: 'grade5' })
    expect(rough.unsuitableM).toBeGreaterThan(judged({ highway: 'tertiary', surface: 'gravel' }).unsuitableM)
    expect(rough.connector.surface.hardM).toBeGreaterThan(1500)
  })
})

it('asks less and less to turn round when the rider does not', () => {
  const back = surfaced('asphalt')
  const cost = (refused: number) => assessConnector(request({ course: 270, refused }), back)!.cost
  expect(cost(2) - cost(0)).toBe(2 * (cost(1) - cost(0)))
  expect(cost(1)).toBeGreaterThan(cost(0))
})
