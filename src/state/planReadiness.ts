import { criteriaKey, type RouteCriteria } from '../criteria/schema'
import type { RouteResult, Waypoint } from '../types'

export interface PlanSnapshot {
  waypoints: Waypoint[]
  criteria: RouteCriteria
  heading?: number
  route: RouteResult | undefined
  /** `planKey` of the plan `route` was calculated for. */
  routedPlanKey: string | undefined
  routing: boolean
  error: string | undefined
  generating: boolean
  /** Generated options on screen that the rider has not chosen between yet. */
  unchosenCandidates: number
}

/** Identifies what was asked of the router, to tell when a route is stale. */
export function planKey(plan: Pick<PlanSnapshot, 'waypoints' | 'criteria' | 'heading'>): string {
  const points = plan.waypoints.map((w) => `${w.lon},${w.lat}`).join(';')
  return `${points}#${criteriaKey(plan.criteria)}#${plan.heading ?? ''}`
}

/**
 * Why the current plan cannot be shared or exported yet, or undefined when it
 * can. One rule for links, GPX and GeoJSON, so none of them can hand someone a
 * plan that is not the one on screen.
 */
export function shareBlocker(plan: PlanSnapshot): string | undefined {
  if (plan.generating) return 'Wait for the round trip to finish, or cancel it.'
  if (plan.unchosenCandidates > 0) return 'Choose one of the suggested round trips first.'
  if (plan.waypoints.length < 2) return 'Add a start and a finish first.'
  if (plan.routing) return 'Wait for the route to finish calculating.'
  if (plan.error !== undefined) return 'The route could not be calculated. Retry it first.'
  if (!plan.route || plan.routedPlanKey !== planKey(plan)) return 'Calculate the route first.'
  if (!hasUsableGeometry(plan.route)) return 'This route has no usable track.'
  return undefined
}

function hasUsableGeometry(route: RouteResult): boolean {
  const { coordinates } = route
  if (coordinates.length < 2) return false
  const [first] = coordinates
  let moves = false
  for (const c of coordinates) {
    if (!(Math.abs(c[0]) <= 180 && Math.abs(c[1]) <= 90)) return false
    if (c[0] !== first![0] || c[1] !== first![1]) moves = true
  }
  return moves
}
