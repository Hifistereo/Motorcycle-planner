import { projector } from '../analysis/geo'
import type { Position, Waypoint } from '../types'

type Point = [number, number]

/**
 * Work out which leg of the route a point on the line belongs to, so dragging
 * the line inserts a via point in the right place rather than appending it to
 * the end.
 *
 * Waypoints are placed along the line in riding order. Looking each one up on
 * its own fails on loops: the finish sits on the start, so it was found at the
 * beginning of the line and every drag landed in the last leg.
 */
export function legIndexAt(
  routeCoords: Position[],
  waypoints: Waypoint[],
  grab: Position,
): number {
  if (routeCoords.length < 2 || waypoints.length < 2) return Math.max(0, waypoints.length - 1)

  const project = projector(routeCoords[0]!)
  const pts = routeCoords.map(project)
  const vias = waypoints.slice(1, -1).map((w) => project([w.lon, w.lat]))
  const at = positionOnLine(pts, project(grab))
  return 1 + viaIndices(pts, vias).filter((index) => index <= at).length
}

/** Vertex of the line where each waypoint is passed, start and finish included. */
export function waypointIndices(routeCoords: Position[], waypoints: { lon: number; lat: number }[]): number[] {
  const project = projector(routeCoords[0]!)
  const vias = waypoints.slice(1, -1).map((w) => project([w.lon, w.lat]))
  return [0, ...viaIndices(routeCoords.map(project), vias), routeCoords.length - 1]
}

/** Vertex index for each via: closest overall while never running backwards. */
function viaIndices(pts: Point[], vias: Point[]): number[] {
  let cost = new Float64Array(pts.length)
  const choices: Int32Array[] = []
  for (const via of vias) {
    const next = new Float64Array(pts.length)
    const choice = new Int32Array(pts.length)
    let best = Infinity
    let bestAt = 0
    for (let i = 0; i < pts.length; i++) {
      const here = cost[i]! + Math.hypot(pts[i]![0] - via[0], pts[i]![1] - via[1])
      if (here < best) {
        best = here
        bestAt = i
      }
      // Cheapest way to have placed the vias so far at or before vertex i.
      next[i] = best
      choice[i] = bestAt
    }
    cost = next
    choices.push(choice)
  }

  const out: number[] = []
  let limit = pts.length - 1
  for (let k = choices.length - 1; k >= 0; k--) {
    limit = choices[k]![limit]!
    out.unshift(limit)
  }
  return out
}

/** Fractional vertex position of the closest point on the line. */
function positionOnLine(pts: Point[], p: Point): number {
  let best = Infinity
  let at = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!
    const dx = pts[i]![0] - a[0]
    const dy = pts[i]![1] - a[1]
    const lengthSq = dx * dx + dy * dy
    const t = lengthSq ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lengthSq)) : 0
    const distance = Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1])
    if (distance < best) {
      best = distance
      at = i - 1 + t
    }
  }
  return at
}
