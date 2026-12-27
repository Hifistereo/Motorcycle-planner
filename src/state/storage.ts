import { isValidLonLat } from '../analysis/geo'
import type { RouteCriteria } from '../criteria/schema'
import { parseCriteria } from '../criteria/validate'
import { isShaping, type Waypoint } from '../types'
import { normaliseOptions, type RoundTripOptions } from '../generate/options'
import { isDirection, isTargetDistance, type LoopRequest } from './plan'

const KEY = 'motorcycle-planner:routes:v1'

/** The loop request is missing from routes saved before it was kept. */
export interface SavedRoute extends Partial<LoopRequest> {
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
    waypoints: r.waypoints.map(({ id, lon, lat, name, role }) =>
      ({ id, lon, lat, ...(typeof name === 'string' ? { name } : {}), ...(isShaping({ role }) ? { role } : {}) })),
    criteria,
    ...(r.roundTripOptions ? { roundTripOptions: normaliseOptions(r.roundTripOptions) } : {}),
    ...(isTargetDistance(r.targetDistanceM) ? { targetDistanceM: r.targetDistanceM } : {}),
    ...(isDirection(r.direction) ? { direction: r.direction } : {}),
    ...(Number.isFinite(r.heading) ? { heading: r.heading } : {}),
    ...(Number.isFinite(r.distance) ? { distance: r.distance } : {}),
    ...(Number.isFinite(r.twistiness) ? { twistiness: r.twistiness } : {}),
  }
}
