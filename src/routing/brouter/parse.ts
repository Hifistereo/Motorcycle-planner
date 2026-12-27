import type { Position, RouteResult, RouteSegment } from '../../types'
import { cumulativeDistances, isValidLonLat } from '../../analysis/geo'
import { RoutingError } from '../provider'
import { parseNavigation } from '../../navigation/turns'

/**
 * BRouter's `messages` table, one row per stretch of route sharing the same OSM
 * way tags. Row 0 is the header:
 *
 *   Longitude Latitude Elevation Distance CostPerKm ElevCost TurnCost
 *   NodeCost InitialCost WayTags NodeTags Time Energy
 *
 * Longitude/Latitude are microdegrees, Distance is metres, and WayTags is a
 * space-separated `key=value` list. (OsmTrack.MESSAGES_HEADER / MessageData.toMessage)
 */
const COL_DISTANCE = 3
const COL_WAY_TAGS = 9

/** A RoutingError, so one bad answer skips a loop candidate instead of ending the search. */
export class BRouterResponseError extends RoutingError {}

export function parseBRouterGeoJson(json: unknown): RouteResult {
  const fc = json as {
    type?: string
    features?: Array<{ properties?: Record<string, unknown>; geometry?: { coordinates?: unknown } }>
  }
  const feature = fc?.features?.[0]
  if (!feature?.geometry?.coordinates) {
    throw new BRouterResponseError('BRouter returned no route geometry')
  }

  const coordinates = feature.geometry.coordinates as Position[]
  if (!Array.isArray(coordinates) || coordinates.length < 2) {
    throw new BRouterResponseError('BRouter returned a degenerate route')
  }
  if (!coordinates.every((c) => Array.isArray(c) && isValidLonLat(c[0], c[1]))) {
    throw new BRouterResponseError('BRouter returned invalid coordinates')
  }

  const props = feature.properties ?? {}
  const distance = numeric(props['track-length']) ?? geometryLength(coordinates)
  const duration = numeric(props['total-time'])
  const ascend = numeric(props['filtered ascend'])

  return {
    coordinates,
    distance,
    ...(duration !== undefined ? { duration } : {}),
    ...(ascend !== undefined ? { ascend } : {}),
    segments: parseSegments(props['messages'], coordinates),
    navigation: parseNavigation(props, coordinates.length),
    raw: props,
  }
}

function parseSegments(messages: unknown, coordinates: Position[]): RouteSegment[] {
  if (!Array.isArray(messages) || messages.length < 2) return []

  const cum = cumulativeDistances(coordinates)
  const segments: RouteSegment[] = []
  let travelled = 0
  let cursor = 0

  // Row 0 is the column header.
  for (let i = 1; i < messages.length; i++) {
    const row = messages[i]
    if (!Array.isArray(row)) continue
    const distance = Number(row[COL_DISTANCE])
    const tags = parseWayTags(String(row[COL_WAY_TAGS] ?? ''))
    if (!Number.isFinite(distance)) continue

    while (cursor < cum.length - 1 && cum[cursor]! < travelled) cursor++
    segments.push({ startIndex: cursor, distance, tags })
    travelled += distance
  }
  return segments
}

/** "highway=tertiary surface=asphalt" -> { highway: 'tertiary', surface: 'asphalt' } */
export function parseWayTags(raw: string): Record<string, string> {
  const tags: Record<string, string> = {}
  for (const token of raw.split(/\s+/)) {
    if (!token) continue
    const eq = token.indexOf('=')
    if (eq <= 0) continue
    tags[token.slice(0, eq)] = token.slice(eq + 1)
  }
  return tags
}

function geometryLength(coords: Position[]): number {
  const cum = cumulativeDistances(coords)
  return cum[cum.length - 1] ?? 0
}

function numeric(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined
  const n = Number(v)
  return Number.isFinite(n) ? n : undefined
}
