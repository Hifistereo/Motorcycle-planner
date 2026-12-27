import { isRouteReady, type PlanState } from './routeReady'

/** The one thing to do next. `start` is only ever given for a route that isRouteReady accepts. */
export type NextAction = 'destination' | 'planning' | 'choose' | 'start' | 'retry'

export function nextAction(s: PlanState): NextAction {
  if (s.generation.candidates.length > 0) return 'choose'
  if (isSearching(s) || s.routing) return 'planning'
  if (s.waypoints.length < 2) return 'destination'
  return isRouteReady(s) ? 'start' : 'retry'
}

/** A loop search with nothing to show yet. Every suggestion the search reports is usable. */
export const isSearching = (s: Pick<PlanState, 'generation'>): boolean =>
  s.generation.running && s.generation.candidates.length === 0
