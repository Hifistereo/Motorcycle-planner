import { isRouteReady } from './routeReady'

type PlanState = Parameters<typeof isRouteReady>[0]

/**
 * Why the plan cannot be shared or exported yet, or undefined when it can.
 * `isRouteReady` alone decides; this only puts the reason into words.
 */
export function shareBlocker(s: PlanState): string | undefined {
  if (isRouteReady(s)) return undefined
  if (s.generation.running) return 'Sharing is available once the round trip search finishes or is cancelled.'
  if (s.generation.candidates.length > 0) return 'Choose one of the suggested round trips before sharing.'
  if (s.waypoints.length < 2) return 'Add a start and a finish to share or export a route.'
  if (s.error) return 'The route could not be calculated, so it cannot be shared yet. Retry it first.'
  return 'Sharing is available once the route is calculated.'
}
