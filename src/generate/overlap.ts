import type { Position } from '../types'
import { enclosedArea, lineLength, projector, resample, segmentsIntersect } from '../analysis/geo'

/**
 * A generated loop can be the right length, on the right roads, and still be a
 * bad ride: 30 km out and the same 30 km back. Distance and surface scores
 * cannot see that, so shape is measured separately.
 */
export interface ShapeMetrics {
  /** Share of the route that retraces itself, 0..1. */
  overlapRatio: number
  /** Number of genuine self-crossings. */
  selfIntersections: number
  /**
   * Isoperimetric quotient, 4*pi*area / length^2: 1 for a circle, ~0 for an
   * out-and-back. A healthy loop encloses real area.
   */
  loopArea: number
}

const SAMPLE_SPACING_M = 50
/** Two passes closer than this on non-adjacent stretches count as retracing. */
const OVERLAP_THRESHOLD_M = 40
/** Ignore self-proximity within this distance along the route. */
const ADJACENCY_SKIP_M = 400

export function shapeMetrics(coords: Position[]): ShapeMetrics {
  const length = lineLength(coords)
  if (coords.length < 4 || length < SAMPLE_SPACING_M * 4) {
    return { overlapRatio: 0, selfIntersections: 0, loopArea: 0 }
  }

  const line = resample(coords, SAMPLE_SPACING_M)
  const project = projector(line[0]!)
  const pts = line.map(project)
  const skip = Math.ceil(ADJACENCY_SKIP_M / SAMPLE_SPACING_M)
  const closed = isClosed(pts)

  return {
    overlapRatio: overlapRatio(pts, skip, closed),
    selfIntersections: countSelfIntersections(pts, skip, closed),
    loopArea: (4 * Math.PI * enclosedArea(coords)) / (length * length),
  }
}

/** A route that finishes where it started — which every generated loop does. */
function isClosed(pts: Array<[number, number]>): boolean {
  const first = pts[0]!
  const last = pts[pts.length - 1]!
  const dx = last[0] - first[0]
  const dy = last[1] - first[1]
  return dx * dx + dy * dy <= OVERLAP_THRESHOLD_M * OVERLAP_THRESHOLD_M
}

/**
 * How far apart two samples are along the route, counted in samples.
 *
 * On a loop the finish *is* the start, so samples at opposite ends of the array
 * are neighbours on the road. Measuring separation by index alone read a loop
 * closing on itself as retracing itself — a penalty every round trip paid
 * simply for being a round trip.
 */
function separation(i: number, j: number, count: number, closed: boolean): number {
  const d = Math.abs(j - i)
  return closed ? Math.min(d, count - d) : d
}

/**
 * Share of samples that pass within OVERLAP_THRESHOLD_M of a non-adjacent part
 * of the same route. A uniform grid keeps this linear-ish rather than O(n^2).
 */
function overlapRatio(pts: Array<[number, number]>, skip: number, closed: boolean): number {
  const cell = OVERLAP_THRESHOLD_M
  const grid = new Map<string, number[]>()
  const key = (x: number, y: number) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`

  pts.forEach((p, i) => {
    const k = key(p[0], p[1])
    const bucket = grid.get(k)
    if (bucket) bucket.push(i)
    else grid.set(k, [i])
  })

  const thresholdSq = OVERLAP_THRESHOLD_M * OVERLAP_THRESHOLD_M
  let overlapping = 0

  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!
    const cx = Math.floor(p[0] / cell)
    const cy = Math.floor(p[1] / cell)
    let hit = false
    for (let dx = -1; dx <= 1 && !hit; dx++) {
      for (let dy = -1; dy <= 1 && !hit; dy++) {
        const bucket = grid.get(`${cx + dx},${cy + dy}`)
        if (!bucket) continue
        for (const j of bucket) {
          if (separation(i, j, pts.length, closed) <= skip) continue
          const q = pts[j]!
          const dxx = q[0] - p[0]
          const dyy = q[1] - p[1]
          if (dxx * dxx + dyy * dyy <= thresholdSq) {
            hit = true
            break
          }
        }
      }
    }
    if (hit) overlapping++
  }

  return overlapping / pts.length
}

/**
 * Grid the segments by the cells their bounding box touches and only test pairs
 * that share a cell. The naive all-pairs version is O(n^2), which on a 600 km
 * route is well over a hundred million tests and locks up the browser.
 */
function countSelfIntersections(
  pts: Array<[number, number]>,
  skip: number,
  closed: boolean,
): number {
  const cell = 500
  const buckets = new Map<string, number[]>()
  const add = (key: string, i: number) => {
    const bucket = buckets.get(key)
    if (bucket) bucket.push(i)
    else buckets.set(key, [i])
  }

  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i]!
    const b = pts[i + 1]!
    const x0 = Math.floor(Math.min(a[0], b[0]) / cell)
    const x1 = Math.floor(Math.max(a[0], b[0]) / cell)
    const y0 = Math.floor(Math.min(a[1], b[1]) / cell)
    const y1 = Math.floor(Math.max(a[1], b[1]) / cell)
    for (let x = x0; x <= x1; x++) {
      for (let y = y0; y <= y1; y++) add(`${x},${y}`, i)
    }
  }

  const counted = new Set<number>()
  let count = 0
  for (const bucket of buckets.values()) {
    for (let m = 0; m < bucket.length; m++) {
      for (let n = m + 1; n < bucket.length; n++) {
        const i = bucket[m]!
        const j = bucket[n]!
        // The two adjacency rules in this file used to disagree by one: this
        // was `< skip` while overlapRatio used `<= skip`.
        if (separation(i, j, pts.length, closed) <= skip) continue
        // A segment pair can share several cells; only count the crossing once.
        const pairKey = i * pts.length + j
        if (counted.has(pairKey)) continue
        if (segmentsIntersect(pts[i]!, pts[i + 1]!, pts[j]!, pts[j + 1]!)) {
          counted.add(pairKey)
          count++
        }
      }
    }
  }
  return count
}
