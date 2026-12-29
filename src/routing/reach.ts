import { destination, haversine } from '../analysis/geo'
import type { Position, Waypoint } from '../types'

/**
 * How long a route the routing server can still calculate.
 *
 * The public BRouter server has no fixed maximum. When it is busy it stops
 * whatever has been calculating for longest, which in practice is after about a
 * second, so what counts is the work a route takes. Measured on 29 December
 * 2026 with 145 requests, mostly in the Baltics:
 *
 * - one leg of 325 km in a straight line works in every style tried, 350 km failed
 *   in every try;
 * - split into legs a route can be longer: 3 x 130 km works, 3 x 150 km fails.
 *
 * So the work of a leg grows faster than its length, and the legs add up. A
 * route is 1 when it takes all the server gives; one leg of MAX_LEG_M is
 * exactly that. In denser road networks, such as Germany's, less is possible.
 */
const PUBLIC_MAX_LEG_M = 320_000
/** The longest round trip that keeps within it: three to four equal legs. */
const PUBLIC_MAX_LOOP_M = 500_000
const OPEN_MAX_LOOP_M = 600_000

/** Infinity for a server of one's own, unless it is given a limit too. */
export function maxLegM(env: Record<string, unknown>): number {
  const km = Number(env['VITE_MAX_LEG_KM'])
  if (km > 0) return km * 1000
  const url = env['VITE_BROUTER_URL']
  return !url || /^https?:\/\/(www\.)?brouter\.de\//.test(String(url)) ? PUBLIC_MAX_LEG_M : Infinity
}

export const MAX_LEG_M = maxLegM(import.meta.env)
export const MAX_LOOP_M = MAX_LEG_M === Infinity ? OPEN_MAX_LOOP_M
  : Math.min(OPEN_MAX_LOOP_M, Math.round(MAX_LEG_M * PUBLIC_MAX_LOOP_M / PUBLIC_MAX_LEG_M / 10_000) * 10_000)

type Point = Pick<Waypoint, 'lon' | 'lat'>
const at = (p: Point): Position => [p.lon, p.lat]
const legWork = (m: number) => { const x = m / MAX_LEG_M; return 0.4 * x * x + 0.6 * x }

/** The share of what the server can do that this route takes; over 1 is too much. */
export function routeWork(points: Point[]): number {
  return points.slice(1).reduce((sum, p, i) => sum + legWork(haversine(at(points[i]!), at(p))), 0)
}

export const straightM = (points: Point[]): number =>
  points.slice(1).reduce((sum, p, i) => sum + haversine(at(points[i]!), at(p)), 0)

/** Whether an edit asks too much. One that makes a long route easier is always welcome. */
export function isTooFar(before: Point[], after: Point[]): boolean {
  const work = routeWork(after)
  return work > 1 && work > routeWork(before)
}

export interface Reach {
  center: Position
  radiusM: number
}

/**
 * Where the point at `index` may go, given the others. Only a circle for the
 * ends of a route; in between it has two neighbours and there is no simple shape.
 */
export function reachOf(others: Point[], index: number): Reach | undefined {
  if (MAX_LEG_M === Infinity || !others.length || (index > 0 && index < others.length)) return undefined
  const left = 1 - routeWork(others)
  if (left <= 0) return undefined
  // Solves legWork(radius) = left.
  const x = (Math.sqrt(0.36 + 1.6 * left) - 0.6) / 0.8
  return { center: at(others[index === 0 ? 0 : others.length - 1]!), radiusM: x * MAX_LEG_M }
}

/** The circle as a closed ring, whole also where it crosses the date line. */
export function reachRing({ center, radiusM }: Reach): Position[] {
  return Array.from({ length: 129 }, (_, i) => {
    const [lon, lat] = destination(center, (i % 128) * 360 / 128, radiusM)
    return [center[0] + ((lon - center[0] + 540) % 360) - 180, lat]
  })
}
