import type { Position } from '../../src/types'

/**
 * Builds a response in BRouter's exact GeoJSON shape.
 *
 * The format is taken from the server source rather than guessed:
 * FormatJson writes `track-length`, `filtered ascend` and `total-time` as
 * strings, and OsmTrack.MESSAGES_HEADER fixes the `messages` columns as
 * Longitude, Latitude, Elevation, Distance, CostPerKm, ElevCost, TurnCost,
 * NodeCost, InitialCost, WayTags, NodeTags, Time, Energy — with lon/lat in
 * microdegrees and WayTags a space-separated key=value list
 * (MessageData.toMessage).
 *
 * These fixtures are synthetic. A real capture from a live server can be
 * dropped into this directory as `*.real.json`; the way-tag test picks those
 * up automatically.
 */
export const MESSAGES_HEADER = [
  'Longitude',
  'Latitude',
  'Elevation',
  'Distance',
  'CostPerKm',
  'ElevCost',
  'TurnCost',
  'NodeCost',
  'InitialCost',
  'WayTags',
  'NodeTags',
  'Time',
  'Energy',
]

export interface FixtureSegment {
  distance: number
  tags: Record<string, string>
}

export function brouterResponse(
  coordinates: Position[],
  opts: {
    segments?: FixtureSegment[]
    trackLength?: number
    totalTime?: number
    ascend?: number
    includeMessages?: boolean
  } = {},
) {
  const properties: Record<string, unknown> = {
    creator: 'BRouter-1.7.3',
    name: 'brouter_motorcycle',
    'track-length': String(opts.trackLength ?? 0),
    'filtered ascend': String(opts.ascend ?? 0),
    'plain-ascend': '0',
    'total-time': String(opts.totalTime ?? 0),
    'total-energy': '0',
    cost: '0',
  }

  if (opts.includeMessages !== false) {
    const rows = (opts.segments ?? []).map((s, i) => {
      const at = coordinates[Math.min(i, coordinates.length - 1)]!
      return [
        String(Math.round(at[0] * 1e6)),
        String(Math.round(at[1] * 1e6)),
        String(Math.round(at[2] ?? 0)),
        String(s.distance),
        '1200',
        '0',
        '0',
        '0',
        '0',
        Object.entries(s.tags)
          .map(([k, v]) => `${k}=${v}`)
          .join(' '),
        '',
        '0',
        '0',
      ]
    })
    properties['messages'] = [MESSAGES_HEADER, ...rows]
  }

  return {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        properties,
        geometry: { type: 'LineString', coordinates },
      },
    ],
  }
}

/** A synthetic road: `bends` sine-wave bends over `lengthDeg` of longitude. */
export function windingLine(
  start: Position,
  lengthDeg: number,
  bends: number,
  amplitudeDeg: number,
  points: number,
  elevation?: (t: number) => number,
): Position[] {
  const out: Position[] = []
  for (let i = 0; i <= points; i++) {
    const t = i / points
    const lon = start[0] + t * lengthDeg
    const lat = start[1] + Math.sin(t * bends * 2 * Math.PI) * amplitudeDeg
    out.push(elevation ? [lon, lat, elevation(t)] : [lon, lat])
  }
  return out
}

/**
 * A switchback road: `legs` straights of `legM` metres joined by 180 degree
 * hairpins, climbing north. Stands in for an alpine pass.
 */
export function switchbackLine(
  start: Position,
  legs: number,
  legM: number,
  climbM: number,
  elevationStart = 400,
): Position[] {
  const mPerDegLat = 111_320
  const mPerDegLon = 111_320 * Math.cos((start[1] * Math.PI) / 180)
  const out: Position[] = []
  let north = 0

  for (let leg = 0; leg < legs; leg++) {
    const east = leg % 2 === 0
    // The straight.
    for (let d = 0; d <= legM; d += 25) {
      const x = east ? d : legM - d
      out.push([
        start[0] + x / mPerDegLon,
        start[1] + north / mPerDegLat,
        elevationStart + (leg * climbM) / legs,
      ])
    }
    // The hairpin: a half circle of 30 m radius turning back on itself.
    const radius = 30
    const cx = east ? legM : 0
    for (let a = 0; a <= 180; a += 15) {
      const rad = (a * Math.PI) / 180
      const dx = (east ? 1 : -1) * radius * Math.sin(rad)
      const dy = radius * (1 - Math.cos(rad))
      out.push([
        start[0] + (cx + dx) / mPerDegLon,
        start[1] + (north + dy) / mPerDegLat,
        elevationStart + (leg * climbM) / legs,
      ])
    }
    north += radius * 2
  }
  return out
}

/**
 * A stacked-hairpin climb, the geometry that breaks naive gradient maths.
 *
 * Unlike `switchbackLine`, the bends here are tight relative to the ~100 m
 * window an elevation analysis measures over, and height rises smoothly with
 * distance travelled. That combination is what real alpine passes look like,
 * and what makes the difference between "rise over road distance" and "rise
 * over the straight line between the window's ends" enormous: 100 m of road
 * around one of these hairpins spans barely 25 m of open ground.
 */
export function hairpinClimb(
  start: Position,
  legs: number,
  legM: number,
  radius: number,
  climbM: number,
  baseElevation = 1200,
): Position[] {
  const mPerDegLat = 111_320
  const mPerDegLon = 111_320 * Math.cos((start[1] * Math.PI) / 180)
  const flat: Array<[number, number]> = []
  let north = 0

  for (let leg = 0; leg < legs; leg++) {
    const east = leg % 2 === 0
    for (let d = 0; d <= legM; d += 10) {
      const x = east ? d : legM - d
      flat.push([start[0] + x / mPerDegLon, start[1] + north / mPerDegLat])
    }
    const cx = east ? legM : 0
    for (let a = 0; a <= 180; a += 10) {
      const rad = (a * Math.PI) / 180
      flat.push([
        start[0] + (cx + (east ? 1 : -1) * radius * Math.sin(rad)) / mPerDegLon,
        start[1] + (north + radius * (1 - Math.cos(rad))) / mPerDegLat,
      ])
    }
    north += radius * 2
  }

  const cum = [0]
  for (let i = 1; i < flat.length; i++) {
    cum.push(
      cum[i - 1]! +
        Math.hypot(
          (flat[i]![0] - flat[i - 1]![0]) * mPerDegLon,
          (flat[i]![1] - flat[i - 1]![1]) * mPerDegLat,
        ),
    )
  }
  const total = cum[cum.length - 1]!
  return flat.map(([lon, lat], i) => [lon, lat, baseElevation + (climbM * cum[i]!) / total])
}
