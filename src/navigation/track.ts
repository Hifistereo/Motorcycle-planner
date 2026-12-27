import { angleDelta, bearing, cumulativeDistances, projector } from '../analysis/geo'
import type { Position } from '../types'

/** A route as the ride sees it: a line with distances and directions along it. */
export interface Track {
  coords: Position[]
  /** Metres from the start at each coordinate. */
  cum: number[]
  total: number
  /** Direction of travel over each segment, smoothed over the bends of a junction. */
  courses: number[]
}

export interface Match {
  /** Metres from the start of the closest point on the line. */
  alongM: number
  /** Metres between the rider and that point. */
  distanceM: number
  /** Direction the route runs there. */
  courseDeg: number
  /** How far the rider's direction is from it, 0-180. Unknown when standing still. */
  turnedDeg?: number
}

export interface MatchOptions {
  fromM: number
  toM: number
  /** Direction the rider is moving in. */
  course?: number
  /** Where along the line the rider should be by now; settles which pass of a repeated road this is. */
  expectedM?: number
  /** Leave out places where the route runs in another direction than this. */
  maxTurnedDeg?: number
}

/** Reach on both sides of a segment when working out which way the road runs. */
const COURSE_REACH_M = 8
/** What riding the opposite way costs a candidate, in metres of distance from the line. */
const OPPOSITE_COST_M = 60
/** What each metre away from the expected place costs a candidate. */
const ELSEWHERE_COST = 0.03

export function buildTrack(coords: Position[]): Track {
  const cum = cumulativeDistances(coords)
  const track: Track = { coords, cum, total: cum[cum.length - 1] ?? 0, courses: [] }
  for (let i = 1; i < coords.length; i++) {
    const middle = (cum[i - 1]! + cum[i]!) / 2
    const reach = Math.max(COURSE_REACH_M, (cum[i]! - cum[i - 1]!) / 2)
    track.courses.push(bearing(pointAt(track, middle - reach), pointAt(track, middle + reach)))
  }
  return track
}

/** Last coordinate at or before a distance along the line. */
export function indexAt({ cum }: Track, alongM: number): number {
  let lo = 0
  let hi = cum.length - 1
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1
    if (cum[mid]! <= alongM) lo = mid
    else hi = mid - 1
  }
  return lo
}

export function pointAt(track: Track, alongM: number): Position {
  const { coords, cum, total } = track
  const at = Math.max(0, Math.min(total, alongM))
  const i = indexAt(track, at)
  const a = coords[i]!
  const b = coords[i + 1]
  if (!b) return a
  const length = cum[i + 1]! - cum[i]!
  const t = length ? (at - cum[i]!) / length : 0
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

/** The stretch between two distances, ends included. */
export function sliceTrack(track: Track, fromM: number, toM: number): Position[] {
  const from = Math.max(0, fromM)
  const to = Math.min(track.total, toM)
  if (to <= from) return []
  return [pointAt(track, from), ...track.coords.slice(indexAt(track, from) + 1, indexAt(track, to) + 1), pointAt(track, to)]
}

/**
 * Where on a stretch of the line the rider is. The nearest point alone is not
 * enough: roads repeat, cross and fold back on themselves, so direction and the
 * expected place count too. They only choose between candidates; `distanceM` is
 * always the real distance.
 */
export function matchTrack(track: Track, at: Position, { fromM, toM, course, expectedM, maxTurnedDeg = 180 }: MatchOptions): Match | undefined {
  const { coords, cum, total, courses } = track
  if (coords.length < 2) return undefined
  const lo = Math.max(0, Math.min(total, fromM))
  const hi = Math.max(lo, Math.min(total, toM))
  // Projected around the rider, so long routes do not distort what is nearby.
  const project = projector(at)
  let best: Match | undefined
  let bestCost = Infinity

  let b = project(coords[indexAt(track, lo)]!)
  for (let i = indexAt(track, lo) + 1; i < coords.length && cum[i - 1]! <= hi; i++) {
    const a = b
    b = project(coords[i]!)
    const length = cum[i]! - cum[i - 1]!
    if (!length) continue
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const nearest = -(a[0] * dx + a[1] * dy) / (dx * dx + dy * dy)
    const alongM = Math.max(lo, Math.min(hi, cum[i - 1]! + Math.max(0, Math.min(1, nearest)) * length))
    const t = (alongM - cum[i - 1]!) / length
    const distanceM = Math.hypot(a[0] + t * dx, a[1] + t * dy)
    const courseDeg = courses[i - 1]!
    const turnedDeg = course === undefined ? undefined : Math.abs(angleDelta(courseDeg, course))
    if (turnedDeg !== undefined && turnedDeg > maxTurnedDeg) continue
    const cost = distanceM + (turnedDeg === undefined ? 0 : (OPPOSITE_COST_M * turnedDeg) / 180) +
      (expectedM === undefined ? 0 : ELSEWHERE_COST * Math.abs(alongM - expectedM))
    if (cost < bestCost) {
      bestCost = cost
      best = { alongM, distanceM, courseDeg, ...(turnedDeg === undefined ? {} : { turnedDeg }) }
    }
  }
  return best
}
