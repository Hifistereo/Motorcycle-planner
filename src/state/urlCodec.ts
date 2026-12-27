import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import type { RouteCriteria } from '../criteria/schema'
import { parseCriteria } from '../criteria/validate'
import { isValidLonLat } from '../analysis/geo'
import { isShaping, type Waypoint } from '../types'
import { normaliseOptions, type RoundTripOptions } from '../generate/options'
import { DIRECTIONS, isHeading, isTargetDistance, type LoopRequest } from './plan'

/**
 * Shared links carry the plan, not the computed route: coordinates are rounded
 * to five decimals (about a metre) and delta-encoded before compression, which
 * keeps a ten-waypoint link short enough to paste into a message.
 */
interface Payload {
  g?: RoundTripOptions
  v: 1
  /** Delta-encoded coordinates in hundred-thousandths of a degree. */
  w: number[]
  n?: (string | 0)[]
  c: [number, number, number, number, number, number]
  t?: number
  /** Round trip request: target in metres, then the index into DIRECTIONS. */
  l?: [number, number]
  /** Departure heading in whole degrees, which is all BRouter is sent. */
  h?: number
  /** Indices of shaping points. Links without it hold only stops, as they always did. */
  s?: number[]
}

/** The parts of a plan that older links do not carry. */
export interface LinkExtras extends Partial<LoopRequest> {
  heading?: number
}

const SCALE = 1e5
/** Far beyond any plan the server would route; a longer list is a broken link. */
const MAX_WAYPOINTS = 200

export function encodeState(
  waypoints: Waypoint[],
  criteria: RouteCriteria,
  options?: RoundTripOptions,
  { targetDistanceM, direction, heading }: LinkExtras = {},
): string {
  const w: number[] = []
  let prevLon = 0
  let prevLat = 0
  for (const p of waypoints) {
    const lon = Math.round(p.lon * SCALE)
    const lat = Math.round(p.lat * SCALE)
    w.push(lon - prevLon, lat - prevLat)
    prevLon = lon
    prevLat = lat
  }

  const payload: Payload = {
    v: 1,
    ...(options ? { g: normaliseOptions(options) } : {}),
    w,
    c: [
      criteria.curviness,
      criteria.smallRoads,
      criteria.unpaved,
      criteria.difficulty,
      criteria.maxTrackGrade ?? 0,
      packAvoid(criteria),
    ],
  }
  const names = waypoints.map((p) => p.name ?? 0)
  if (names.some((n) => n !== 0)) payload.n = names
  if (targetDistanceM !== undefined && direction !== undefined) {
    payload.l = [Math.round(targetDistanceM), DIRECTIONS.indexOf(direction)]
  }
  if (heading !== undefined) payload.h = Math.round(heading)
  const shaping = waypoints.flatMap((p, i) => (isShaping(p) ? [i] : []))
  if (shaping.length) payload.s = shaping

  return compressToEncodedURIComponent(JSON.stringify(payload))
}

export function decodeState(
  encoded: string,
): ({ waypoints: Waypoint[]; criteria: RouteCriteria; roundTripOptions: RoundTripOptions } & LinkExtras) | undefined {
  try {
    const json = decompressFromEncodedURIComponent(encoded)
    if (!json) return undefined
    const payload = JSON.parse(json) as Payload
    if (payload?.v !== 1 || !Array.isArray(payload.w)) return undefined
    if (payload.w.length % 2 || payload.w.length > MAX_WAYPOINTS * 2) return undefined
    // Checked before summing: adding a string would turn the total into text.
    if (!payload.w.every((v) => Number.isFinite(v))) return undefined
    const names = Array.isArray(payload.n) ? payload.n : []
    const shaping = new Set(Array.isArray(payload.s) ? payload.s : [])

    const waypoints: Waypoint[] = []
    let lon = 0
    let lat = 0
    for (let i = 0; i + 1 < payload.w.length; i += 2) {
      lon += payload.w[i]!
      lat += payload.w[i + 1]!
      if (!isValidLonLat(lon / SCALE, lat / SCALE)) return undefined
      const name = names[i / 2]
      waypoints.push({
        id: `url-${i / 2}`,
        lon: lon / SCALE,
        lat: lat / SCALE,
        ...(typeof name === 'string' && name ? { name } : {}),
        ...(shaping.has(i / 2) ? { role: 'shaping' as const } : {}),
      })
    }

    const [curviness, smallRoads, unpaved, difficulty, maxTrackGrade, avoid] = payload.c ?? []
    const criteria = parseCriteria({ curviness, smallRoads, unpaved, difficulty,
      maxTrackGrade: maxTrackGrade || undefined, ...unpackAvoid(avoid ?? 0) })
    if (!criteria) return undefined

    const extras: LinkExtras = {}
    if (payload.l !== undefined) {
      const [targetDistanceM, direction] = payload.l
      if (!isTargetDistance(targetDistanceM) || !DIRECTIONS[direction]) return undefined
      extras.targetDistanceM = targetDistanceM
      extras.direction = DIRECTIONS[direction]
    }
    if (payload.h !== undefined) {
      if (!isHeading(payload.h)) return undefined
      extras.heading = payload.h
    }

    return { waypoints, criteria, roundTripOptions: normaliseOptions(payload.g), ...extras }
  } catch {
    return undefined
  }
}

const packAvoid = (c: RouteCriteria) =>
  (c.avoidMotorways ? 1 : 0) |
  (c.avoidTolls ? 2 : 0) |
  (c.avoidFerries ? 4 : 0) |
  (c.avoidUrban ? 8 : 0)

const unpackAvoid = (bits: number) => ({
  avoidMotorways: !!(bits & 1),
  avoidTolls: !!(bits & 2),
  avoidFerries: !!(bits & 4),
  avoidUrban: !!(bits & 8),
})
