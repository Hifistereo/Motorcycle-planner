import type { NavigationData } from './navigation/turns'

/** [lon, lat] or [lon, lat, elevationMetres] — BRouter returns 3D coordinates. */
export type Position = [number, number] | [number, number, number]

export interface Waypoint {
  id: string
  lon: number
  lat: number
  /** User-visible label; falls back to "Start"/"Via n"/"Finish" in the UI. */
  name?: string
  /**
   * `shaping` points only pull the line onto the right roads, so a rider who
   * leaves the route may be led past them. Everything else is a stop that must
   * be visited, including every point stored before roles existed.
   */
  role?: WaypointRole
}

export type WaypointRole = 'stop' | 'shaping'

export const isShaping = (w: Pick<Waypoint, 'role'>): boolean => w.role === 'shaping'

/** A routed line plus everything BRouter told us about it. */
export interface RouteResult {
  coordinates: Position[]
  /** Metres, as reported by BRouter (`track-length`), or summed from geometry. */
  distance: number
  /** Seconds, as reported by BRouter (`total-time`); undefined if absent. */
  duration?: number
  /** Metres of ascent, as reported by BRouter (`filtered ascend`). */
  ascend?: number
  /**
   * Per-segment way tags, decoded from BRouter's `messages` array.
   * Empty when the server did not return a `messages` block.
   */
  segments: RouteSegment[]
  /** Turn instructions and timing for riding the route; planning never needs them. */
  navigation?: NavigationData
  /** Raw properties, kept for debugging and for fields we do not model yet. */
  raw?: Record<string, unknown>
}

/** One BRouter message row: a stretch of route sharing the same OSM way tags. */
export interface RouteSegment {
  /** Index into `coordinates` where this segment starts. */
  startIndex: number
  /** Metres covered by this segment. */
  distance: number
  /** Decoded `WayTags` column, e.g. { highway: 'tertiary', surface: 'asphalt' }. */
  tags: Record<string, string>
}

export type Direction = 'any' | 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW'
