import { expect, it } from 'vitest'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { planKey, shareBlocker, type PlanSnapshot } from '../src/state/planReadiness'

const waypoints = [
  { id: 'a', lon: 24.1, lat: 56.9 },
  { id: 'b', lon: 24.3, lat: 56.8 },
]
const ready: PlanSnapshot = {
  waypoints,
  criteria: DEFAULT_CRITERIA,
  heading: 30,
  route: { coordinates: [[24.1, 56.9], [24.2, 56.85], [24.3, 56.8]], distance: 20_000, segments: [] },
  routedPlanKey: planKey({ waypoints, criteria: DEFAULT_CRITERIA, heading: 30 }),
  routing: false,
  error: undefined,
  generating: false,
  unchosenCandidates: 0,
}
const withTrack = (coordinates: Array<[number, number]>) => ({ route: { ...ready.route!, coordinates } })

it('allows a finished route that matches the plan', () => {
  expect(shareBlocker(ready)).toBeUndefined()
})

it.each<[string, Partial<PlanSnapshot>]>([
  ['generation is running', { generating: true }],
  ['options are waiting to be chosen', { unchosenCandidates: 2 }],
  ['there is only one point', { waypoints: waypoints.slice(0, 1) }],
  ['routing is in progress', { routing: true }],
  ['routing failed', { error: 'no route' }],
  ['routing failed with an empty message', { error: '' }],
  ['there is no route', { route: undefined }],
  ['a point moved since', { waypoints: [waypoints[0]!, { ...waypoints[1]!, lat: 56.7 }] }],
  ['the points were reordered since', { waypoints: [...waypoints].reverse() }],
  ['the criteria changed since', { criteria: { ...DEFAULT_CRITERIA, avoidFerries: !DEFAULT_CRITERIA.avoidFerries } }],
  ['the heading changed since', { heading: 90 }],
  ['the track is empty', withTrack([])],
  ['the track has a broken coordinate', withTrack([[24.1, 56.9], [Number.NaN, 56.8]])],
  ['the track never leaves one spot', withTrack([[24.1, 56.9], [24.1, 56.9]])],
])('blocks sharing when %s', (_, change) => {
  expect(shareBlocker({ ...ready, ...change })).toEqual(expect.any(String))
})

it('does not go stale because a stop was renamed', () => {
  expect(shareBlocker({ ...ready, waypoints: waypoints.map((w) => ({ ...w, name: 'Cēsis' })) })).toBeUndefined()
})
