import type { RouteCriteria } from '../criteria/schema'
import type { Waypoint } from '../types'

const KEY = 'motorcycle-planner:routes:v1'

export interface SavedRoute {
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
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    // Entries are only as trustworthy as whatever last wrote to this key, and a
    // single malformed one used to crash the whole saved-routes list on render.
    return parsed.filter(isSavedRoute)
  } catch {
    return []
  }
}

function isSavedRoute(value: unknown): value is SavedRoute {
  if (typeof value !== 'object' || value === null) return false
  const r = value as Partial<SavedRoute>
  return (
    typeof r.id === 'string' &&
    typeof r.name === 'string' &&
    Array.isArray(r.waypoints) &&
    r.waypoints.every(
      (w) => typeof w?.lon === 'number' && typeof w.lat === 'number' && typeof w.id === 'string',
    ) &&
    typeof r.criteria === 'object' &&
    r.criteria !== null
  )
}

export function persistSavedRoutes(routes: SavedRoute[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(routes))
  } catch {
    // Private browsing or a full quota: saving is a convenience, not the app.
  }
}
