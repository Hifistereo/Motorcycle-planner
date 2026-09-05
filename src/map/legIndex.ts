import { haversine } from '../analysis/geo'
import type { Position, Waypoint } from '../types'

/**
 * Work out which leg of the route a point on the line belongs to, so dragging
 * the line inserts a via point in the right place rather than appending it to
 * the end.
 */
export function legIndexAt(
  routeCoords: Position[],
  waypoints: Waypoint[],
  grab: Position,
): number {
  if (routeCoords.length === 0 || waypoints.length < 2) return waypoints.length - 1

  const waypointIndices = waypoints.map((w) => nearestIndex(routeCoords, [w.lon, w.lat]))
  const grabIndex = nearestIndex(routeCoords, grab)

  // The leg after the last waypoint whose position on the line precedes the grab.
  let leg = 0
  for (let i = 1; i < waypointIndices.length; i++) {
    if (waypointIndices[i]! <= grabIndex) leg = i
  }
  return Math.min(leg + 1, waypoints.length - 1)
}

export function nearestIndex(coords: Position[], target: Position): number {
  let best = 0
  let bestDist = Infinity
  for (let i = 0; i < coords.length; i++) {
    const d = haversine(coords[i]!, target)
    if (d < bestDist) {
      bestDist = d
      best = i
    }
  }
  return best
}
