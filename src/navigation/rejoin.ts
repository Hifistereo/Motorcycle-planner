import { angleDelta, bearing, haversine } from '../analysis/geo'
import { surfaceClassOf } from '../analysis/waytags'
import type { RouteCriteria } from '../criteria/schema'
import type { Position, RouteResult } from '../types'
import { buildTrack, indexAt, matchTrack, pointAt, sliceTrack, type Track } from './track'
import type { Turn } from './turns'

/** A calculated road back to the planned route, cut where it reaches it. */
export interface Connector {
  route: RouteResult
  track: Track
  turns: Turn[]
  /** Where on the planned route it arrives. */
  joinM: number
}

export interface Assessment {
  connector: Connector
  /** Planned route left out by joining here. */
  skippedM: number
  uTurns: number
  /** Road on the way that the rider asked not to ride. */
  unsuitableM: number
  /** All of it as metres of riding, lower is better. */
  cost: number
}

export interface RejoinRequest {
  track: Track
  at: Position
  course?: number
  /** Last place on the planned route. */
  leftAtM: number
  /** Never rejoin beyond this: the next stop that still has to be visited, or the end. */
  limitM: number
  criteria: RouteCriteria
}

/** Requests one attempt may cost the public server, retries included. */
export const REJOIN_BUDGET = 3
/** Spacing of the places on the route that are considered. */
const STEP_M = 100
/** Roads wander: this much longer than the straight line, before anything is known. */
const ROAD_FACTOR = 1.3
const SKIP_COST = 0.8
const U_TURN_COST_M = 3000
const UNSUITABLE_COST = 1.5
/** Asking for a little of the route too shows which way the join has to be ridden. */
const BEYOND_M = 300
/** The same road, give or take how the server snaps a position. */
const ON_LINE_M = 15
const ALONG_LINE_M = 60

/**
 * How much of the plan a way back may leave out. Taking the shortest way would
 * otherwise turn one missed corner into a shortcut across the whole ride.
 */
export function maxSkipM(track: Track): number {
  return Math.max(2000, Math.min(8000, track.total * 0.05))
}

/**
 * Up to three places on the route to ask a road to, best first: what looks
 * cheapest, a clearly different one, and the place where the rider left.
 */
export function rejoinTargets(req: RejoinRequest): number[] {
  const { track, at, course, leftAtM } = req
  const limit = joinLimit(req)
  if (limit <= leftAtM) return [leftAtM]
  const places: { alongM: number; cost: number }[] = []
  for (let alongM = leftAtM; ; alongM = Math.min(limit, alongM + STEP_M)) {
    const place = pointAt(track, alongM)
    const straight = haversine(at, place)
    const behind = course !== undefined && straight > 50 && Math.abs(angleDelta(course, bearing(at, place))) > 110
    places.push({ alongM, cost: straight * ROAD_FACTOR + (alongM - leftAtM) * SKIP_COST + (behind ? U_TURN_COST_M / 2 : 0) })
    if (alongM >= limit) break
  }
  places.sort((a, b) => a.cost - b.cost)
  const first = places[0]!.alongM
  const other = places.find((p) => Math.abs(p.alongM - first) >= 700)?.alongM
  return [...new Set([first, ...(other === undefined ? [] : [other]), leftAtM])]
}

const joinLimit = ({ track, leftAtM, limitM }: RejoinRequest) =>
  Math.max(leftAtM, Math.min(limitM, track.total, leftAtM + maxSkipM(track)))

/** What to ask the server for: here, the place on the route, and a little beyond it. */
export function rejoinWaypoints({ track, at }: RejoinRequest, targetM: number): { lon: number; lat: number }[] {
  const beyond = Math.min(track.total, targetM + BEYOND_M)
  return [at, pointAt(track, targetM), ...(beyond - targetM > ALONG_LINE_M ? [pointAt(track, beyond)] : [])]
    .map(([lon, lat]) => ({ lon, lat }))
}

/** Undefined when the answer never gets onto the planned route in the right direction. */
export function assessConnector(req: RejoinRequest, route: RouteResult): Assessment | undefined {
  const whole = buildTrack(route.coordinates)
  const join = findJoin(req, whole)
  if (!join) return undefined

  const coordinates = sliceTrack(whole, 0, join.fromM)
  if (coordinates.length < 2) return undefined
  const track = buildTrack(coordinates)
  const turns = (route.navigation?.turns ?? []).filter((t) => whole.cum[t.index]! <= join.fromM + 1)
  const skippedM = Math.max(0, join.alongM - req.leftAtM)
  const uTurns = turns.filter((t) => t.kind === 'u-turn').length + (startsBackwards(req, track) ? 1 : 0)
  const unsuitableM = unsuitable(route, whole, join.fromM, req.criteria)
  return {
    connector: { route, track, turns, joinM: join.alongM },
    skippedM, uTurns, unsuitableM,
    cost: track.total + skippedM * SKIP_COST + uTurns * U_TURN_COST_M + unsuitableM * UNSUITABLE_COST,
  }
}

/** Good enough to ride at once, rather than keep the rider waiting for a better one. */
export function isClearlyGood({ uTurns, unsuitableM, connector, skippedM }: Assessment): boolean {
  return uTurns === 0 && unsuitableM < 200 && connector.track.total + skippedM < 4000
}

/** First place where the answer is on the planned route and stays on it, riding forwards. */
function findJoin(req: RejoinRequest, whole: Track): { fromM: number; alongM: number } | undefined {
  const { track, leftAtM } = req
  const on = (atM: number, fromM: number) => {
    const course = whole.courses[Math.max(0, Math.min(whole.courses.length - 1, indexAt(whole, atM - 0.01)))]
    const m = matchTrack(track, pointAt(whole, atM), { fromM, toM: joinLimit(req) + ALONG_LINE_M * 2, expectedM: fromM,
      ...(course === undefined ? {} : { course }) })
    return m && m.distanceM <= ON_LINE_M && (m.turnedDeg ?? 0) < 45 ? m : undefined
  }
  for (const atM of whole.cum) {
    const here = on(atM, Math.max(0, leftAtM - ALONG_LINE_M))
    if (!here || here.alongM > joinLimit(req) + 1) continue
    // Crossing the route, or touching it, is not joining it. At the very end of
    // the route there is nothing left to follow.
    const nextM = Math.min(whole.total, atM + ALONG_LINE_M)
    const atEnd = track.total - here.alongM < ALONG_LINE_M || nextM - atM < 10
    const next = on(nextM, here.alongM)
    if (atEnd || (next && Math.abs(next.alongM - here.alongM - (nextM - atM)) < 20)) return { fromM: atM, alongM: here.alongM }
  }
  return undefined
}

function startsBackwards({ course }: RejoinRequest, track: Track): boolean {
  if (course === undefined) return false
  return Math.abs(angleDelta(course, bearing(track.coords[0]!, pointAt(track, 40)))) > 135
}

function unsuitable(route: RouteResult, whole: Track, toM: number, criteria: RouteCriteria): number {
  const unwanted = 1 - criteria.unpaved / 100
  let metres = 0
  for (const s of route.segments) {
    const from = whole.cum[s.startIndex] ?? toM
    if (from >= toM) break
    if (surfaceClassOf(s.tags) === 'unpaved') metres += Math.min(s.distance, toM - from) * unwanted
  }
  return metres
}
