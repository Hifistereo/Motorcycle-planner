import { isValidLonLat } from '../analysis/geo'
import type { RouteCriteria } from '../criteria/schema'
import { parseCriteria } from '../criteria/validate'
import type { Waypoint } from '../types'
import { normaliseOptions, type RoundTripOptions } from '../generate/options'

const KEY = 'motorcycle-planner:routes:v1'

export interface SavedRoute {
  roundTripOptions?: RoundTripOptions
  id: string
  name: string
  savedAt: number
  waypoints: Waypoint[]
  criteria: RouteCriteria
  /** Departure bearing of a generated loop, without which it recalculates differently. */
  heading?: number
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
    // One malformed entry must not take the whole app down when the list renders.
    return parsed.flatMap((entry) => parseSavedRoute(entry) ?? [])
  } catch {
    return []
  }
}

/** False when the browser would not store them: full quota or blocked storage. */
export function persistSavedRoutes(routes: SavedRoute[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(routes))
    return true
  } catch {
    return false
  }
}

function parseSavedRoute(value: unknown): SavedRoute | undefined {
  if (typeof value !== 'object' || value === null) return undefined
  const r = value as Partial<SavedRoute>
  const criteria = parseCriteria(r.criteria)
  if (typeof r.id !== 'string' || typeof r.name !== 'string' || !criteria) return undefined
  if (!Array.isArray(r.waypoints) || r.waypoints.length < 2) return undefined
  if (!r.waypoints.every((w) => typeof w?.id === 'string' && isValidLonLat(w.lon, w.lat))) return undefined
  return {
    id: r.id,
    name: r.name,
    savedAt: Number(r.savedAt) || 0,
    waypoints: r.waypoints.map(({ id, lon, lat, name }) =>
      ({ id, lon, lat, ...(typeof name === 'string' ? { name } : {}) })),
    criteria,
    ...(r.roundTripOptions ? { roundTripOptions: normaliseOptions(r.roundTripOptions) } : {}),
    ...(Number.isFinite(r.heading) ? { heading: r.heading } : {}),
    ...(Number.isFinite(r.distance) ? { distance: r.distance } : {}),
    ...(Number.isFinite(r.twistiness) ? { twistiness: r.twistiness } : {}),
  }
}
