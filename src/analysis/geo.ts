import type { Position } from '../types'

export const EARTH_RADIUS_M = 6_371_008.8

const toRad = (deg: number) => (deg * Math.PI) / 180
const toDeg = (rad: number) => (rad * 180) / Math.PI

/** Guards every place coordinates enter from outside: links, files, storage. */
export function isValidLonLat(lon: unknown, lat: unknown): boolean {
  return typeof lon === 'number' && typeof lat === 'number' &&
    Math.abs(lon) <= 180 && Math.abs(lat) <= 90
}

/** Smallest and largest value. A spread into Math.min overflows the stack on long routes. */
export function extent(values: number[]): [number, number] {
  let lo = Infinity
  let hi = -Infinity
  for (const v of values) {
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  return [lo, hi]
}

/** Great-circle distance in metres. */
export function haversine(a: Position, b: Position): number {
  const dLat = toRad(b[1] - a[1])
  const dLon = toRad(b[0] - a[0])
  const lat1 = toRad(a[1])
  const lat2 = toRad(b[1])
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2
  return 2 * EARTH_RADIUS_M * Math.asin(Math.min(1, Math.sqrt(h)))
}

/** Initial bearing a -> b, degrees clockwise from north in [0, 360). */
export function bearing(a: Position, b: Position): number {
  const lat1 = toRad(a[1])
  const lat2 = toRad(b[1])
  const dLon = toRad(b[0] - a[0])
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return (toDeg(Math.atan2(y, x)) + 360) % 360
}

/** Point `distanceM` from `origin` along `bearingDeg`. */
export function destination(origin: Position, bearingDeg: number, distanceM: number): Position {
  const d = distanceM / EARTH_RADIUS_M
  const brg = toRad(bearingDeg)
  const lat1 = toRad(origin[1])
  const lon1 = toRad(origin[0])
  const lat2 = Math.asin(Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(brg))
  const lon2 =
    lon1 +
    Math.atan2(
      Math.sin(brg) * Math.sin(d) * Math.cos(lat1),
      Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
    )
  return [((toDeg(lon2) + 540) % 360) - 180, toDeg(lat2)]
}

/** Smallest signed difference b - a, in (-180, 180]. */
export function angleDelta(a: number, b: number): number {
  let d = (b - a) % 360
  if (d > 180) d -= 360
  if (d <= -180) d += 360
  return d
}

/** Cumulative distance along a line, in metres. Always same length as `coords`. */
export function cumulativeDistances(coords: Position[]): number[] {
  const out = new Array<number>(coords.length)
  out[0] = 0
  for (let i = 1; i < coords.length; i++) {
    out[i] = out[i - 1]! + haversine(coords[i - 1]!, coords[i]!)
  }
  return out
}

export function lineLength(coords: Position[]): number {
  if (coords.length < 2) return 0
  const cum = cumulativeDistances(coords)
  return cum[cum.length - 1]!
}

/**
 * Resample a line to fixed spacing so that curvature measurements do not depend
 * on how densely the source polyline happens to be digitised. Elevation, where
 * present, is linearly interpolated.
 */
export function resample(coords: Position[], spacingM: number): Position[] {
  if (coords.length < 2 || spacingM <= 0) return coords.slice()
  const cum = cumulativeDistances(coords)
  const total = cum[cum.length - 1]!
  if (total === 0) return [coords[0]!]

  const out: Position[] = [coords[0]!]
  let seg = 1
  for (let d = spacingM; d < total; d += spacingM) {
    while (seg < coords.length - 1 && cum[seg]! < d) seg++
    const a = coords[seg - 1]!
    const b = coords[seg]!
    const segLen = cum[seg]! - cum[seg - 1]!
    const t = segLen === 0 ? 0 : (d - cum[seg - 1]!) / segLen
    out.push(interpolate(a, b, t))
  }
  out.push(coords[coords.length - 1]!)
  return out
}

function interpolate(a: Position, b: Position, t: number): Position {
  const lon = a[0] + (b[0] - a[0]) * t
  const lat = a[1] + (b[1] - a[1]) * t
  const ea = a[2]
  const eb = b[2]
  if (ea !== undefined && eb !== undefined) return [lon, lat, ea + (eb - ea) * t]
  return [lon, lat]
}

/**
 * Local equirectangular projection to metres around a reference point. Accurate
 * enough for the intersection / area / proximity maths we do on a single route.
 */
export function projector(ref: Position): (p: Position) => [number, number] {
  const lat0 = toRad(ref[1])
  const kx = EARTH_RADIUS_M * Math.cos(lat0)
  return (p) => [toRad(p[0] - ref[0]) * kx, toRad(p[1] - ref[1]) * EARTH_RADIUS_M]
}

/** Squared distance from point p to segment ab, all in projected metres. */
export function pointSegmentDistSq(
  p: [number, number],
  a: [number, number],
  b: [number, number],
): number {
  const dx = b[0] - a[0]
  const dy = b[1] - a[1]
  const lenSq = dx * dx + dy * dy
  let t = lenSq === 0 ? 0 : ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq
  t = Math.max(0, Math.min(1, t))
  const ex = a[0] + t * dx - p[0]
  const ey = a[1] + t * dy - p[1]
  return ex * ex + ey * ey
}

/** True when segments ab and cd properly cross (shared endpoints do not count). */
export function segmentsIntersect(
  a: [number, number],
  b: [number, number],
  c: [number, number],
  d: [number, number],
): boolean {
  const o = (p: [number, number], q: [number, number], r: [number, number]) =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]))
  const o1 = o(a, b, c)
  const o2 = o(a, b, d)
  const o3 = o(c, d, a)
  const o4 = o(c, d, b)
  // Ignore collinear/touching cases: we only want genuine crossings.
  return o1 !== 0 && o2 !== 0 && o3 !== 0 && o4 !== 0 && o1 !== o2 && o3 !== o4
}

/** Absolute enclosed area (m²) of the polygon formed by closing the line. */
export function enclosedArea(coords: Position[]): number {
  if (coords.length < 3) return 0
  const project = projector(coords[0]!)
  const pts = coords.map(project)
  let sum = 0
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!
    const q = pts[(i + 1) % pts.length]!
    sum += p[0] * q[1] - q[0] * p[1]
  }
  return Math.abs(sum) / 2
}

/** Centroid of a set of positions, weighted equally. */
export function centroid(coords: Position[]): Position {
  let lon = 0
  let lat = 0
  for (const c of coords) {
    lon += c[0]
    lat += c[1]
  }
  return [lon / coords.length, lat / coords.length]
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Map v from [lo, hi] into [0, 1], clamped. */
export const normalise = (v: number, lo: number, hi: number) =>
  hi === lo ? 0 : clamp((v - lo) / (hi - lo), 0, 1)
