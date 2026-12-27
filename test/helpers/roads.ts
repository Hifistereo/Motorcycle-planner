import { projector } from '../../src/analysis/geo'
import type { RouteResult, RouteSegment } from '../../src/types'
import type { Turn } from '../../src/navigation/turns'
import { line, ORIGIN, place, routeOf, type Request } from './replay'

type Point = [number, number]
export interface Road {
  corners: Point[]
  tags?: Record<string, string>
  /** On a bridge or behind a fence: it crosses other roads without a junction, except at its ends. */
  apart?: boolean
}
interface Edge { from: number; to: number; metres: number; cost: number; tags: Record<string, string> }

/** Metres a server adds for setting off against the direction of travel. */
const AGAINST_M = 1000

/**
 * A pretend routing server that knows a few roads, so that a test can tell a
 * place that is near from one that can be reached.
 */
export function roadServer(roads: Road[]) {
  const nodes: Point[] = []
  const edges: Edge[] = []
  const node = (p: Point): number => {
    const found = nodes.findIndex((n) => Math.hypot(n[0] - p[0], n[1] - p[1]) < 1)
    return found >= 0 ? found : nodes.push(p) - 1
  }
  const pieces = roads.flatMap(({ corners, tags = { highway: 'tertiary', surface: 'asphalt' }, apart }) =>
    corners.slice(1).map((to, i) => ({ a: corners[i]!, b: to, tags, apart: !!apart })))
  for (const piece of pieces) {
    const cuts = [0, 1]
    for (const other of pieces) {
      if (other === piece) continue
      for (const end of [other.a, other.b]) cuts.push(...within(piece.a, piece.b, end))
      if (!piece.apart && !other.apart) cuts.push(...crossing(piece.a, piece.b, other.a, other.b))
    }
    const places = [...new Set(cuts)].sort((x, y) => x - y).map((t) => node(mix(piece.a, piece.b, t)))
    for (let i = 1; i < places.length; i++) {
      const [from, to] = [places[i - 1]!, places[i]!]
      if (from !== to) {
        const metres = gap(nodes[from]!, nodes[to]!)
        edges.push({ from, to, metres, cost: metres * reluctance(piece.tags), tags: piece.tags })
      }
    }
  }

  const nearest = (p: Point) => {
    let best = { edge: edges[0]!, at: p, away: Infinity }
    for (const edge of edges) {
      const [a, b] = [nodes[edge.from]!, nodes[edge.to]!]
      const t = clamp(((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / edge.metres ** 2)
      const at = mix(a, b, t)
      const away = gap(at, p)
      if (away < best.away - 0.01) best = { edge, at, away }
    }
    return best
  }

  /** Shortest way between two points; the first metres may have to go the way the rider is heading. */
  function leg(from: Point, to: Point, heading?: number): { points: Point[]; tags: Record<string, string>[] } | undefined {
    const [s, e] = [nearest(from), nearest(to)]
    const against = (p: Point) => heading !== undefined && gap(s.at, p) > 1 &&
      Math.cos(Math.atan2(p[0] - s.at[0], p[1] - s.at[1]) - (heading * Math.PI) / 180) < -0.3 ? AGAINST_M : 0
    const cost = nodes.map(() => Infinity)
    const via: ({ from: number; tags: Record<string, string> } | undefined)[] = nodes.map(() => undefined)
    for (const n of [s.edge.from, s.edge.to]) cost[n] = gap(s.at, nodes[n]!) + against(nodes[n]!)
    const open = new Set(nodes.keys())
    while (open.size) {
      const n = [...open].reduce((a, b) => (cost[b]! < cost[a]! ? b : a))
      open.delete(n)
      if (cost[n] === Infinity) break
      for (const edge of edges) {
        const other = edge.from === n ? edge.to : edge.to === n ? edge.from : undefined
        if (other === undefined || cost[n]! + edge.cost >= cost[other]!) continue
        cost[other] = cost[n]! + edge.cost
        via[other] = { from: n, tags: edge.tags }
      }
    }
    const direct = s.edge === e.edge ? gap(s.at, e.at) + against(e.at) : Infinity
    const last = [e.edge.from, e.edge.to].reduce((a, b) => (cost[b]! + gap(nodes[b]!, e.at) < cost[a]! + gap(nodes[a]!, e.at) ? b : a))
    const total = cost[last]! + gap(nodes[last]!, e.at)
    if (direct === Infinity && total === Infinity) return undefined
    if (direct <= total) return { points: [s.at, e.at], tags: [s.edge.tags] }
    const points: Point[] = [e.at]
    const tags = [e.edge.tags]
    for (let n: number | undefined = last; n !== undefined; n = via[n]?.from) {
      points.unshift(nodes[n]!)
      tags.unshift(via[n]?.tags ?? s.edge.tags)
    }
    return { points: [s.at, ...points], tags }
  }

  return async (req: Request): Promise<RouteResult> => {
    if (req.budget) { req.budget.remaining--; req.budget.used++ }
    const toMetres = projector(ORIGIN)
    const stops = req.waypoints.map((w) => toMetres([w.lon, w.lat]))
    const points: Point[] = []
    const tags: Record<string, string>[] = []
    for (let i = 1; i < stops.length; i++) {
      const part = leg(stops[i - 1]!, stops[i]!, i === 1 ? req.heading : undefined)
      if (!part) throw new Error('no road')
      part.points.forEach((p, k) => {
        const last = points[points.length - 1]
        if (last && gap(last, p) < 1) return
        points.push(p)
        if (points.length > 1) tags.push(part.tags[Math.max(0, k - 1)]!)
      })
    }
    if (points.length < 2) throw new Error('no road')
    return answer(points, tags)
  }
}

function answer(points: Point[], tags: Record<string, string>[]): RouteResult {
  const turns: (Omit<Turn, 'index'> & { at: ReturnType<typeof place> })[] = []
  for (let i = 1; i < points.length - 1; i++) {
    const course = (a: Point, b: Point) => (Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI
    const turned = ((course(points[i]!, points[i + 1]!) - course(points[i - 1]!, points[i]!) + 540) % 360) - 180
    if (Math.abs(turned) > 150) turns.push({ at: place(...points[i]!), kind: 'u-turn' })
    else if (Math.abs(turned) > 30) turns.push({ at: place(...points[i]!), kind: turned > 0 ? 'right' : 'left' })
  }
  const segments: RouteSegment[] = []
  let index = 0
  for (let i = 1; i < points.length; i++) {
    segments.push({ startIndex: index, distance: gap(points[i - 1]!, points[i]!), tags: tags[i - 1]! } as RouteSegment)
    index += line(points[i - 1]!, points[i]!).length - 1
  }
  return { ...routeOf(line(...points), turns), segments }
}

const gap = (a: Point, b: Point) => Math.hypot(b[0] - a[0], b[1] - a[1])
/** The real one avoids such roads too, when the rider has asked for that. */
const reluctance = (tags: Record<string, string>) => (tags.tracktype === 'grade5' ? 4 : tags.surface === 'gravel' ? 3 : 1)
const clamp = (t: number) => Math.max(0, Math.min(1, t))
const mix = (a: Point, b: Point, t: number): Point => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]

function within(a: Point, b: Point, p: Point): number[] {
  const t = ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / gap(a, b) ** 2
  return t > 0 && t < 1 && gap(mix(a, b, t), p) < 1 ? [t] : []
}

function crossing(a: Point, b: Point, c: Point, d: Point): number[] {
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]]
  const cross = rx * sy - ry * sx
  if (Math.abs(cross) < 1e-9) return []
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / cross
  return t > 0 && t < 1 && u >= 0 && u <= 1 ? [t] : []
}
