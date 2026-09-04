import { projector } from '../analysis/geo'
import type { Position, Waypoint } from '../types'

/**
 * Work out which leg of the route a point on the line belongs to, so dragging
 * the line inserts a via point in the right place rather than appending it to
 * the end.
 *
 * This runs synchronously in the mousedown handler, before the drag ghost
 * appears, so it projects once to local metres and compares squared distances
 * rather than calling haversine for every coordinate. On a 500 km route with
 * ten waypoints that is the difference between ~10^5 trig calls and none.
 */
export function legIndexAt(
  routeCoords: Position[],
  waypoints: Waypoint[],
  grab: Position,
): number {
  // No line to measure against: fall back to the last leg. Clamped at 0 so an
  // empty waypoint list cannot return -1, which splice() reads as "second to
  // last" rather than "at the front".
  if (routeCoords.length === 0 || waypoints.length < 2) {
    return Math.max(0, waypoints.length - 1)
  }

  const project = projector(routeCoords[0]!)
  const pts = routeCoords.map(project)

  const grabIndex = nearestIndex(pts, project(grab))

  // The leg after the last waypoint whose position on the line precedes the grab.
  let leg = 0
  for (let i = 1; i < waypoints.length; i++) {
    const w = waypoints[i]!
    if (nearestIndex(pts, project([w.lon, w.lat])) <= grabIndex) leg = i
  }
  return Math.min(leg + 1, waypoints.length - 1)
}

function nearestIndex(pts: Array<[number, number]>, target: [number, number]): number {
  let best = 0
  let bestDistSq = Infinity
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!
    const dx = p[0] - target[0]
    const dy = p[1] - target[1]
    const distSq = dx * dx + dy * dy
    if (distSq < bestDistSq) {
      bestDistSq = distSq
      best = i
    }
  }
  return best
}
