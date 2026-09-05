import type { RouteCriteria } from '../criteria/schema'
import type { Waypoint } from '../types'
import type { RoundTripOptions } from '../generate/options'

const KEY = 'motorcycle-planner:routes:v1'

export interface SavedRoute {
  roundTripOptions?: RoundTripOptions
  id: string
  name: string
  savedAt: number
  waypoints: Waypoint[]
  criteria: RouteCriteria
  /** Cached headline figures so the list can be shown without re-routing. */
  distance?: number
  twistiness?: number
}

/**
 * Saved routes live in this browser only — there is no account or sync, so
 * clearing site data loses them. Sharing happens through the URL instead.
 */
export function loadSavedRoutes(): SavedRoute[] {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? (parsed as SavedRoute[]) : []
  } catch {
    return []
  }
}

export function persistSavedRoutes(routes: SavedRoute[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(routes))
  } catch {
    // Private browsing or a full quota: saving is a convenience, not the app.
  }
}
