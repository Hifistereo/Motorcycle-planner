import type { GenerationState } from './store'
import type { RouteResult, Waypoint } from '../types'

export interface PlanState {
  waypoints: Waypoint[]
  route: RouteResult | undefined
  routing: boolean
  error: string | undefined
  generation: GenerationState
}

/**
 * Whether the calculated line belongs to the plan on screen. Exporting at any
 * other moment writes a file without the road in it, or with the wrong one.
 */
export function isRouteReady(s: PlanState): boolean {
  return s.waypoints.length >= 2 && !!s.route && s.route.coordinates.length >= 2 &&
    !s.routing && !s.error && !s.generation.running && s.generation.candidates.length === 0
}
