import { cumulativeDistances, haversine, projector, resample } from '../analysis/geo'
import type { Position } from '../types'

export interface RouteInterval { fromM: number; toM: number }
export interface Backtrack {
  outbound: RouteInterval
  inbound: RouteInterval
  junction: Position
  tip: Position
  /** True only for a contiguous excursion, not a shared start/end approach. */
  spur: boolean
}
export interface Backtracking {
  intervals: RouteInterval[]
  sections: Backtrack[]
  totalM: number
  /** Part of `totalM` that is only the way out of, and back to, the start. */
  startAccessM: number
  longestBranchM: number
}

/** Leaving town on the street you return by is not a flaw in the loop. */
export const START_ACCESS_M = 1500

/** The out-and-back distance that is held against the rider's limit. */
export const countedOutAndBack = (b: Backtracking) => Math.max(0, b.totalM - b.startAccessM)

export function detectBacktracking(coords: Position[]): Backtracking {
  const sections: Backtrack[] = []
  if (coords.length < 3) return { intervals: [], sections, totalM: 0, startAccessM: 0, longestBranchM: 0 }
  const lengths = cumulativeDistances(coords)
  const length = lengths[lengths.length - 1]!
  const collect = (line: Position[], cum: number[], matches: Map<number, number>, minimum: number) => {
    const entries = [...matches].sort((a, b) => a[0] - b[0])
    let first = 0
    const flush = (end: number) => {
      if (end < first) return
      const [a, d] = entries[first]!
      const [b, c] = entries[end]!
      const outbound = { fromM: cum[a]!, toM: cum[b + 1]! }
      const inbound = { fromM: cum[c]!, toM: cum[d + 1]! }
      if (Math.min(outbound.toM - outbound.fromM, inbound.toM - inbound.fromM) < minimum) return
      // Prefer exact edge boundaries when the sampled match describes the same
      // section; sampling must not add a few metres beyond a known junction.
      if (minimum === 100 && sections.some((s) => outbound.fromM >= s.outbound.fromM - 60 &&
        outbound.toM <= s.outbound.toM + 60 && inbound.fromM >= s.inbound.fromM - 60 && inbound.toM <= s.inbound.toM + 60)) return
      sections.push({ outbound, inbound, junction: line[a]!, tip: line[b + 1]!,
        spur: inbound.fromM - outbound.toM < 80 && haversine(line[b + 1]!, line[c]!) < 30 })
    }
    for (let k = 1; k <= entries.length; k++) {
      const prev = entries[k - 1]!
      const next = entries[k]
      if (!next || next[0] !== prev[0] + 1 || prev[1] - next[1] < 0 || prev[1] - next[1] > 2) {
        flush(k - 1); first = k
      }
    }
  }
  // Exact reverse edges preserve the full lengths of sparse BRouter geometry.
  const key = (p: Position) => `${p[0]},${p[1]}`
  const edges = new Map<string, number[]>()
  const exact = new Map<number, number>()
  for (let i = 0; i + 1 < coords.length; i++) {
    const a = key(coords[i]!), b = key(coords[i + 1]!)
    if (a === b) continue
    for (const j of edges.get(`${b}|${a}`) ?? []) if (!exact.has(j)) exact.set(j, i)
    const bucket = edges.get(`${a}|${b}`) ?? []; bucket.push(i); edges.set(`${a}|${b}`, bucket)
  }
  collect(coords, lengths, exact, 25)

  // Spatially indexed, direction-aware matching of differently digitised passes.
  const line = resample(coords, 20)
  const project = projector(line[0]!)
  const pts = line.map(project)
  const grid = new Map<string, number[]>()
  const cellKey = (x: number, y: number) => `${Math.floor(x / 30)},${Math.floor(y / 30)}`
  const mid = pts.slice(0, -1).map((p, i) => [(p[0] + pts[i + 1]![0]) / 2, (p[1] + pts[i + 1]![1]) / 2] as [number, number])
  mid.forEach((p, i) => { const k = cellKey(...p); const b = grid.get(k) ?? []; b.push(i); grid.set(k, b) })
  const approximate = new Map<number, number>()
  for (let i = 0; i < mid.length; i++) {
    const p = mid[i]!, a = pts[i]!, b = pts[i + 1]!
    let best = Infinity, match = -1
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const j of grid.get(cellKey(p[0] + dx * 30, p[1] + dy * 30)) ?? []) {
        if (j <= i + 1) continue
        const c = pts[j]!, d = pts[j + 1]!
        const ux = b[0] - a[0], uy = b[1] - a[1], vx = d[0] - c[0], vy = d[1] - c[1]
        if ((ux * vx + uy * vy) > -0.8660254 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) continue
        const distance = Math.hypot(p[0] - mid[j]![0], p[1] - mid[j]![1])
        if (distance <= 15 && distance < best) { best = distance; match = j }
      }
    }
    if (match >= 0) approximate.set(i, match)
  }
  // Samples sit at known distances along the original line. Re-measuring the
  // sampled line instead cuts every corner, drifting by hundreds of metres on a
  // long route and counting one section twice.
  collect(line, line.map((_, i) => Math.min(i * 20, length)), approximate, 100)
  const intervals = merge(sections.flatMap((s) => [s.outbound, s.inbound]))
  const access = merge(sections.filter((s) => s.outbound.fromM < START_ACCESS_M && s.inbound.toM > length - START_ACCESS_M)
    .flatMap((s) => [
      { fromM: s.outbound.fromM, toM: Math.min(s.outbound.toM, START_ACCESS_M) },
      { fromM: Math.max(s.inbound.fromM, length - START_ACCESS_M), toM: s.inbound.toM },
    ]))
  return { intervals, sections, totalM: total(intervals), startAccessM: total(access),
    longestBranchM: sections.reduce((n, s) => Math.max(n, s.outbound.toM - s.outbound.fromM), 0) }
}

const total = (intervals: RouteInterval[]) => intervals.reduce((n, i) => n + i.toM - i.fromM, 0)

function merge(parts: RouteInterval[]): RouteInterval[] {
  const out: RouteInterval[] = []
  for (const part of [...parts].sort((a, b) => a.fromM - b.fromM)) {
    const last = out[out.length - 1]
    if (last && part.fromM <= last.toM + 0.01) last.toM = Math.max(last.toM, part.toM)
    else out.push({ ...part })
  }
  return out
}

/** Fraction of the shorter line close to the other, independent of direction. */
export function sharedGeometry(a: Position[], b: Position[]): number {
  const aa = resample(a, 50), bb = resample(b, 50)
  const shorter = aa.length <= bb.length ? aa : bb, longer = shorter === aa ? bb : aa
  const project = projector(shorter[0]!)
  const grid = new Map<string, Array<[number, number]>>()
  for (const p of longer.map(project)) {
    const k = `${Math.floor(p[0] / 50)},${Math.floor(p[1] / 50)}`
    const bucket = grid.get(k) ?? []; bucket.push(p); grid.set(k, bucket)
  }
  let matches = 0
  for (const p of shorter.map(project)) {
    let hit = false
    for (let x = -1; x <= 1 && !hit; x++) for (let y = -1; y <= 1 && !hit; y++) {
      hit = (grid.get(`${Math.floor(p[0] / 50) + x},${Math.floor(p[1] / 50) + y}`) ?? [])
        .some((q) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= 30)
    }
    if (hit) matches++
  }
  return matches / shorter.length
}

export function intervalLines(coords: Position[], intervals: RouteInterval[]): Position[][] {
  const cum = cumulativeDistances(coords)
  return intervals.map((span) => coords.filter((_, i) => cum[i]! >= span.fromM - 20 && cum[i]! <= span.toM + 20))
    .filter((line) => line.length >= 2)
}
