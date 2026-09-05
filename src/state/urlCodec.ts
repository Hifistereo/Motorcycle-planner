import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from 'lz-string'
import type { RouteCriteria } from '../criteria/schema'
import { DEFAULT_CRITERIA } from '../criteria/presets'
import type { Waypoint } from '../types'
import { normaliseOptions, type RoundTripOptions } from '../generate/options'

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
}

const SCALE = 1e5

export function encodeState(waypoints: Waypoint[], criteria: RouteCriteria, options?: RoundTripOptions): string {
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

  return compressToEncodedURIComponent(JSON.stringify(payload))
}

export function decodeState(
  encoded: string,
): { waypoints: Waypoint[]; criteria: RouteCriteria; roundTripOptions: RoundTripOptions } | undefined {
  try {
    const json = decompressFromEncodedURIComponent(encoded)
    if (!json) return undefined
    const payload = JSON.parse(json) as Payload
    if (payload.v !== 1 || !Array.isArray(payload.w)) return undefined

    const waypoints: Waypoint[] = []
    let lon = 0
    let lat = 0
    for (let i = 0; i + 1 < payload.w.length; i += 2) {
      lon += payload.w[i]!
      lat += payload.w[i + 1]!
      const name = payload.n?.[i / 2]
      waypoints.push({
        id: `url-${i / 2}`,
        lon: lon / SCALE,
        lat: lat / SCALE,
        ...(typeof name === 'string' && name ? { name } : {}),
      })
    }

    const [curviness, smallRoads, unpaved, difficulty, maxTrackGrade, avoid] = payload.c ?? []
    const criteria: RouteCriteria = {
      ...DEFAULT_CRITERIA,
      curviness: curviness ?? DEFAULT_CRITERIA.curviness,
      smallRoads: smallRoads ?? DEFAULT_CRITERIA.smallRoads,
      unpaved: unpaved ?? DEFAULT_CRITERIA.unpaved,
      difficulty: (difficulty ?? DEFAULT_CRITERIA.difficulty) as RouteCriteria['difficulty'],
      ...unpackAvoid(avoid ?? 0),
    }
    if (maxTrackGrade) criteria.maxTrackGrade = maxTrackGrade as RouteCriteria['maxTrackGrade']

    return { waypoints, criteria, roundTripOptions: normaliseOptions(payload.g) }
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
