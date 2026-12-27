import { describe, expect, it } from 'vitest'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { assessConnector, isClearlyGood, maxSkipM, rejoinTargets, type RejoinRequest } from '../src/navigation/rejoin'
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
