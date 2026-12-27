import { angleDelta, bearing, haversine } from '../analysis/geo'
import { isRough, surfaceClassOf, trackGradeOf } from '../analysis/waytags'
import { effectiveTrackGrade, type RouteCriteria } from '../criteria/schema'
import type { Position, RouteResult } from '../types'
import { buildTrack, indexAt, matchTrack, pointAt, sliceTrack, type Match, type Track } from './track'
import type { Turn } from './turns'

/** A calculated road back to the planned route, cut where it reaches it. */
export interface Connector {
  route: RouteResult
  track: Track
  turns: Turn[]
  /** Where on the planned route it arrives. */
  joinM: number
  /** Metres of it the rider should know about beforehand. */
  surface: { unpavedM: number; unknownM: number; hardM: number }
}

export interface Assessment {
  connector: Connector
  /** Planned route left out by joining here. */
  skippedM: number
  /** The part of it that the rider has not ridden beside. */
  missedM: number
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
  /** How far the rider has got since by riding beside the route. */
  besideM?: number
  /** Look at least this far along the route. */
  reachM?: number
  /** How often the rider has already ridden on when told to turn round. */
  refused?: number
  /**
   * Hardly any of the route has been ridden, and the rider has come this far
   * from its start. Beginning again before that place is what they did not do.
   */
  awayM?: number
  /** A road that has to go this far to get across may join there: a stop further on is still a stop. */
  farthestM?: number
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
/** Leaving out what the rider has ridden beside loses hardly anything. */
const BESIDE_COST = 0.05
/** Going back towards a start that the rider has ridden away from. */
const BACK_COST = 1
/** Places this far behind are only ridden back to. */
const BEHIND_M = 3000
const U_TURN_COST_M = 3000
const UNSUITABLE_COST = 1.5
/** What a metre of unknown surface counts of a metre known to be unpaved. */
const UNKNOWN_SHARE = 0.3
/** What a metre too difficult for the rider counts. */
const HARD_SHARE = 2
/** Asking for a little of the route too shows which way the join has to be ridden. */
const BEYOND_M = 300
/** The same road, give or take how the server snaps a position. */
const ON_LINE_M = 15
const ALONG_LINE_M = 60
/** The same road, and not the other carriageway. */
const SAME_ROAD_M = 3

/**
 * How much of the plan a way back may leave out. Taking the shortest way would
 * otherwise turn one missed corner into a shortcut across the whole ride.
 */
export function maxSkipM(track: Track): number {
  return Math.max(2000, Math.min(8000, track.total * 0.05))
}

const besideOf = ({ leftAtM, besideM = leftAtM, limitM }: RejoinRequest) => Math.max(leftAtM, Math.min(besideM, limitM))

/** The last place on the route that may be asked for. */
export const joinLimit = (req: RejoinRequest) =>
  Math.max(req.leftAtM, Math.min(req.limitM, req.track.total, Math.max(besideOf(req) + maxSkipM(req.track), req.reachM ?? 0)))

/** Riders who do not turn round mean it. */
const uTurnCost = ({ refused = 0 }: RejoinRequest) => U_TURN_COST_M * (1 + refused)

const firstPlace = (req: RejoinRequest) => Math.max(req.leftAtM, besideOf(req) - BEHIND_M)

function missed(req: RejoinRequest, alongM: number): { missedM: number; cost: number } {
  const skippedM = Math.max(0, alongM - req.leftAtM)
  const missedM = Math.max(0, alongM - besideOf(req))
  if (req.awayM) {
    const beyondM = alongM - Math.max(req.awayM, besideOf(req))
    return { missedM, cost: beyondM > 0 ? beyondM * SKIP_COST : Math.min(-beyondM, req.awayM) * BACK_COST }
  }
  return { missedM, cost: missedM * SKIP_COST + (skippedM - missedM) * BESIDE_COST }
}

interface Place { alongM: number; cost: number; behind: number }

/** A guess from the map alone: whether a road goes there is for the server to say. */
function placeAt(req: RejoinRequest, alongM: number): Place {
  const { track, at, course } = req
  const place = pointAt(track, alongM)
  const straight = haversine(at, place)
  const routeCourse = track.courses[Math.min(track.courses.length - 1, indexAt(track, alongM))]!
  // 0 for ahead or beside, 1 for behind, where only turning round leads to.
  const turnedDeg = course === undefined ? 0
    : Math.abs(angleDelta(course, straight > 50 ? bearing(at, place) : routeCourse))
  const behind = Math.max(0, Math.min(1, (turnedDeg - 90) / 60))
  return { alongM, behind, cost: straight * ROAD_FACTOR + missed(req, alongM).cost + (behind * uTurnCost(req)) / 2 }
}

function placesAhead(req: RejoinRequest): Place[] {
  const limit = joinLimit(req)
  const places: Place[] = []
  for (let alongM = firstPlace(req); ; alongM = Math.min(limit, alongM + STEP_M)) {
    places.push(placeAt(req, alongM))
    if (alongM >= limit) break
  }
  return places.sort((a, b) => a.cost - b.cost)
}

/**
 * The most promising place to join, from the map alone. The one shown before
 * stays unless another is clearly better, or the pin would jump about.
 */
export function suggestPlace(req: RejoinRequest, shownM?: number): number {
  const best = placesAhead(req)[0]!
  if (shownM === undefined || shownM < firstPlace(req) || shownM > joinLimit(req)) return best.alongM
  const shown = placeAt(req, shownM)
  const better = shown.cost - best.cost
  // Ridden past: no reason to hold on to it.
  if (shown.behind > 0.1 && shown.behind > best.behind + 0.1 && better > 100) return best.alongM
  return better > Math.max(300, shown.cost * 0.15) ? best.alongM : shownM
}

/**
 * Up to three places on the route to ask a road to, best first: what looks
 * cheapest, a clearly different one, and how far the rider has got.
 */
export function rejoinTargets(req: RejoinRequest, firstM?: number): number[] {
  if (joinLimit(req) <= req.leftAtM) return [req.leftAtM]
  const places = placesAhead(req)
  const first = firstM ?? places[0]!.alongM
  const other = places.find((p) => Math.abs(p.alongM - first) >= 700)?.alongM
  return [...new Set([first, ...(other === undefined ? [] : [other]), besideOf(req)])].slice(0, 3)
}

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
  const skip = missed(req, join.alongM)
  // Turning round on the route itself, to ride it the right way, counts as well.
  const uTurns = (route.navigation?.turns ?? []).filter((t) => t.kind === 'u-turn' && whole.cum[t.index]! <= join.fromM + ON_LINE_M * 2).length + (startsBackwards(req, track) ? 1 : 0)
  const { unsuitableM, ...surface } = judgeSurface(route, whole, join.fromM, req.criteria)
  return {
    connector: { route, track, turns, joinM: join.alongM, surface },
    skippedM, missedM: skip.missedM, uTurns, unsuitableM,
    cost: track.total + skip.cost + uTurns * uTurnCost(req) + unsuitableM * UNSUITABLE_COST,
  }
}

/**
 * Good enough to ride at once, rather than keep the rider waiting for a better
 * one: short, or hardly longer than the straight line to the likeliest place.
 */
export function isClearlyGood({ uTurns, unsuitableM, connector, missedM }: Assessment): boolean {
  if (uTurns > 0 || unsuitableM >= 200) return false
  const { total, coords } = connector.track
  return total + missedM < 4000 || (missedM < 2000 && total < haversine(coords[0]!, coords[coords.length - 1]!) * ROAD_FACTOR)
}

/** First place where the answer is on the planned route and stays on it, riding forwards. */
function findJoin(req: RejoinRequest, whole: Track): { fromM: number; alongM: number } | undefined {
  const { track } = req
  const on = (atM: number, fromM: number) => {
    // Where the road goes from here: at the junction itself that is along the route already.
    const course = whole.courses[Math.max(0, Math.min(whole.courses.length - 1, indexAt(whole, atM + 0.01)))]
    const m = matchTrack(track, pointAt(whole, atM), { fromM, toM: joinLimit(req) + ALONG_LINE_M * 2, expectedM: fromM,
      ...(course === undefined ? {} : { course, maxTurnedDeg: 45 }) })
    return m && m.distanceM <= ON_LINE_M ? m : undefined
  }
  for (const atM of whole.cum) {
    const here = on(atM, Math.max(0, firstPlace(req) - ALONG_LINE_M))
    if (!here || here.alongM > joinLimit(req) + ON_LINE_M) continue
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

/**
 * Where an answer first gets onto the planned route, if it then rides it
 * backwards to the place asked for. That happens where the only bridge is
 * further on, and joining at the bridge is what makes sense. The server is
 * asked for that road too, because which way to turn there is for it to say.
 */
export function touchesAt(req: RejoinRequest, route: RouteResult): number | undefined {
  const whole = buildTrack(route.coordinates)
  const toM = Math.max(joinLimit(req), req.farthestM ?? 0)
  const back = (atM: number): Match | undefined => {
    if (atM + 20 > whole.total) return undefined
    const course = bearing(pointAt(whole, atM), pointAt(whole, atM + 20))
    const m = matchTrack(req.track, pointAt(whole, atM), { fromM: firstPlace(req), toM, course })
    return m && m.distanceM <= SAME_ROAD_M && (m.turnedDeg ?? 0) > 135 ? m : undefined
  }
  for (let atM = 50; atM < whole.total; atM += STEP_M / 4) {
    const first = back(atM)
    if (!first || !back(atM + 50) || !back(atM + 100)) continue
    return Math.min(toM, first.alongM + STEP_M / 4)
  }
  return undefined
}

/** How much of the way does not suit the rider. Not knowing a surface is no reason to call it paved. */
function judgeSurface(route: RouteResult, whole: Track, toM: number, criteria: RouteCriteria): Connector['surface'] & { unsuitableM: number } {
  const unwanted = 1 - criteria.unpaved / 100
  // Without any road data nothing is known; that is no reason to prefer another road, though.
  const out = { unpavedM: 0, unknownM: route.segments.length ? 0 : toM, hardM: 0, unsuitableM: 0 }
  for (const { startIndex, distance, tags } of route.segments) {
    const from = whole.cum[startIndex] ?? toM
    if (from >= toM) break
    const metres = Math.min(distance, toM - from)
    const surface = surfaceClassOf(tags)
    const hard = trackGradeOf(tags['tracktype']) > effectiveTrackGrade(criteria) || (criteria.difficulty <= 3 && isRough(tags))
    if (surface === 'unpaved') out.unpavedM += metres
    if (surface === 'unknown') out.unknownM += metres
    if (hard) out.hardM += metres
    out.unsuitableM += metres * (hard ? HARD_SHARE : surface === 'unpaved' ? unwanted : surface === 'unknown' ? unwanted * UNKNOWN_SHARE : 0)
  }
  return out
}
