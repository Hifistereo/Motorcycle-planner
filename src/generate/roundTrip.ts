import type { RouteAnalysis } from '../analysis'
import { destination, haversine, lineLength } from '../analysis/geo'
import type { RouteCriteria } from '../criteria/schema'
import type { RoutingProvider } from '../routing/provider'
import { RoutingError } from '../routing/provider'
import type { Direction, RouteResult, Waypoint } from '../types'
import type { ShapeMetrics } from './overlap'
import { countedOutAndBack, type Backtrack, type Backtracking } from './backtracking'
import { createEvaluator } from './evaluation'
import { normaliseOptions, type RoundTripOptions } from './options'
import { scoreCandidate, type CandidateScore } from './score'
import { perimeterFactor, SKELETONS, toPolar, type Skeleton } from './skeletons'

export type GenerationPhase = 'searching' | 'repairing' | 'adjusting'
export interface RoundTripRequest {
  start: { lon: number; lat: number }
  targetDistanceM: number
  direction: Direction
  criteria: RouteCriteria
  options?: RoundTripOptions
  candidateCount?: number
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
  onResults?: (candidates: RoundTripCandidate[], phase: GenerationPhase, used: number) => void
}
export interface RoundTripCandidate {
  id: string
  skeleton: string
  waypoints: Waypoint[]
  /** Departure bearing sent to the router; the same loop needs it again when recalculated. */
  heading: number
  route: RouteResult
  analysis: RouteAnalysis
  shape: ShapeMetrics
  backtracking: Backtracking
  withinOutAndBackLimit: boolean
  distanceDeviation: number
  score: CandidateScore
}
interface Seed { id: string; skeleton: Skeleton; scale: number; rotation: number; alternativeIdx: 0 | 1 | 2 | 3 }
type ScoredSeed = RoundTripCandidate & { seed: Seed; repaired?: boolean; adjusted?: boolean }
const BEARINGS = { N: 0, NE: 45, E: 90, SE: 135, S: 180, SW: 225, W: 270, NW: 315 }
const byScore = (a: RoundTripCandidate, b: RoundTripCandidate) =>
  Number(Math.abs(b.distanceDeviation) <= 0.15) - Number(Math.abs(a.distanceDeviation) <= 0.15) || b.score.total - a.score.total

export function buildSeeds(req: RoundTripRequest): Seed[] {
  const base = req.direction === 'any' ? 0 : BEARINGS[req.direction]
  const rotations = req.direction === 'any' ? [0, 120, 240] : [base, base - 25, base + 25]
  return Array.from({ length: Math.min(8, Math.max(1, req.candidateCount ?? 4)) }, (_, i) => {
    const skeleton = SKELETONS[Math.floor(i / 3) % SKELETONS.length]!
    const rotation = rotations[i % 3]!
    return { id: `${skeleton.id}-${rotation}-${i}`, skeleton, rotation, alternativeIdx: 0,
      scale: req.targetDistanceM * 0.78 / perimeterFactor(skeleton) }
  })
}
export function seedWaypoints(start: { lon: number; lat: number }, seed: Seed): Waypoint[] {
  const vias = seed.skeleton.points.map((point, i) => {
    const polar = toPolar(point, seed.scale, seed.rotation)
    const [lon, lat] = destination([start.lon, start.lat], polar.bearing, polar.distance)
    return { id: `${seed.id}-v${i}`, lon, lat, name: `Via ${i + 1}`, role: 'shaping' as const }
  })
  return [{ id: `${seed.id}-start`, ...start, name: 'Start' }, ...vias, { id: `${seed.id}-end`, ...start, name: 'Finish' }]
}
/**
 * How far BRouter may move a generated via to reach a road. Live loops around
 * Riga snapped 437 m and 700 m away; a tighter match left 24 km dead ends in.
 */
const MAX_SNAP_M = 1500
/** Less than half or more than 1.5 times the requested ride is not a suggestion. */
const MAX_DEVIATION = 0.5
/** Gaps this short (a junction, a split carriageway) do not end an excursion. */
const EXCURSION_GAP_M = 300

/** Where the whole excursion leaves the loop, following it out through short gaps. */
function excursionStart(spur: Backtrack, sections: Backtrack[]): Backtrack {
  let outer = spur
  for (;;) {
    const next = sections.find((s) => s.outbound.fromM < outer.outbound.fromM && s.inbound.toM > outer.inbound.toM &&
      outer.outbound.fromM - s.outbound.toM < EXCURSION_GAP_M && s.inbound.fromM - outer.inbound.toM < EXCURSION_GAP_M)
    if (!next) return outer
    outer = next
  }
}
/** Only called for generator-owned waypoints. User route points never enter this path. */
export function repairWaypoints(candidate: Pick<RoundTripCandidate, 'waypoints' | 'backtracking'>): Waypoint[] | undefined {
  let changed = false
  const points = candidate.waypoints.map((point, i, all) => {
    if (i === 0 || i === all.length - 1) return point
    const { sections } = candidate.backtracking
    const spur = sections.filter((s) => s.spur && haversine([point.lon, point.lat], s.tip) < MAX_SNAP_M)
      .sort((a, b) => (b.outbound.toM - b.outbound.fromM) - (a.outbound.toM - a.outbound.fromM))[0]
    if (!spur) return point
    const { junction } = excursionStart(spur, sections)
    if (haversine([point.lon, point.lat], junction) < 25) return point
    changed = true
    return { ...point, lon: junction[0], lat: junction[1] }
  })
  if (!changed) return undefined
  return points.filter((p, i) => i === 0 || i === points.length - 1 || haversine([p.lon, p.lat], [points[i - 1]!.lon, points[i - 1]!.lat]) > 20)
}
export async function generateRoundTrip(provider: RoutingProvider, req: RoundTripRequest): Promise<RoundTripCandidate[]> {
  if (!Number.isFinite(req.targetDistanceM) || req.targetDistanceM <= 0) throw new RoutingError('Choose a valid target distance.', 'no-route')
  const options = normaliseOptions(req.options, req.targetDistanceM)
  const limit = options.allowOutAndBack ? options.maxOutAndBackM : 0
  const budget = { remaining: 8, used: 0 }
  const evaluator = createEvaluator(req.signal)
  const seeds = buildSeeds({ ...req, candidateCount: 8 })
  const candidates: ScoredSeed[] = []
  let results: RoundTripCandidate[] = [], attempts = 0, dropped = 0, serviceError: Error | undefined
  let phase: GenerationPhase = 'searching'
  const checkAbort = () => { if (req.signal?.aborted) throw new RoutingError('Generation cancelled', 'aborted') }
  const publish = async () => {
    checkAbort()
    const eligible = candidates.filter((c) => c.withinOutAndBackLimit && Math.abs(c.distanceDeviation) <= MAX_DEVIATION).sort(byScore)
    const indices = await evaluator.distinct(eligible.map((c) => c.route))
    results = indices.map((i) => eligible[i]!)
    checkAbort()
    req.onProgress?.(budget.used, 8)
    req.onResults?.(results, phase, budget.used)
  }
  const attempt = async (seed: Seed, points = seedWaypoints(req.start, seed)): Promise<ScoredSeed | undefined> => {
    checkAbort()
    if (budget.remaining <= 0 || attempts >= 8) return undefined
    attempts++
    const before = budget.used
    const heading = toPolar(seed.skeleton.points[0]!, seed.scale, seed.rotation).bearing
    try {
      const route = await provider.route({ waypoints: points, criteria: req.criteria, alternativeIdx: seed.alternativeIdx,
        heading, budget,
        ...(req.signal ? { signal: req.signal } : {}) })
      checkAbort()
      const evaluated = await evaluator.evaluate(route)
      checkAbort()
      return { id: seed.id, skeleton: seed.skeleton.name, waypoints: points, heading, route, ...evaluated, seed,
        withinOutAndBackLimit: countedOutAndBack(evaluated.backtracking) <= limit + 0.01,
        distanceDeviation: (route.distance - req.targetDistanceM) / req.targetDistanceM,
        score: scoreCandidate(evaluated.analysis, evaluated.shape, req.criteria, req.targetDistanceM) }
    } catch (err) {
      checkAbort()
      if (!(err instanceof RoutingError) || err.kind === 'aborted' || err.kind === 'profile') throw err
      if (err.kind !== 'no-route') { serviceError = err; dropped++ }
      return undefined
    } finally {
      // Providers without HTTP budget support still obey the attempt cap.
      if (!provider.supportsRequestBudget && budget.used === before) { budget.used++; budget.remaining = Math.max(0, budget.remaining - 1) }
    }
  }
  const goodEnough = () => results.length === 3 && results.every((c) => Math.abs(c.distanceDeviation) <= 0.15)
  try {
    for (const seed of seeds.slice(0, Math.min(4, req.candidateCount ?? 4))) {
      const candidate = await attempt(seed)
      if (candidate) candidates.push(candidate)
      await publish()
      if (goodEnough()) return results
    }
    let replacement = 4
    while (budget.remaining > 0 && attempts < 8 && !goodEnough()) {
      const broken = candidates.filter((c) => !c.withinOutAndBackLimit && !c.repaired)
        .sort((a, b) => countedOutAndBack(a.backtracking) - countedOutAndBack(b.backtracking))[0]
      if (broken) {
        broken.repaired = true
        const points = repairWaypoints(broken)
        // Junctions close to the start leave no loop worth spending a request on.
        if (points && lineLength(points.map((p) => [p.lon, p.lat])) > req.targetDistanceM * 0.3) {
          phase = 'repairing'; req.onResults?.(results, phase, budget.used)
          const repaired = await attempt({ ...broken.seed, id: `${broken.id}-repair` }, points)
          if (repaired && repaired.backtracking.totalM < broken.backtracking.totalM) {
            candidates.push(repaired) // Unmarked, so what is still wrong can be repaired in turn.
          }
          await publish(); continue
        }
      }
      const adjustable = candidates.filter((c) => c.withinOutAndBackLimit && !c.adjusted && Math.abs(c.distanceDeviation) > 0.15).sort(byScore)[0]
      if (adjustable) {
        adjustable.adjusted = true; phase = 'adjusting'; req.onResults?.(results, phase, budget.used)
        const factor = Math.max(0.5, Math.min(2, req.targetDistanceM / adjustable.route.distance))
        // Scale the repaired vias around the fixed start, not the original bad skeleton.
        const origin = req.start
        const points = adjustable.waypoints.map((p, i, all) => i === 0 || i === all.length - 1 ? p :
          { ...p, lon: origin.lon + (p.lon - origin.lon) * factor, lat: origin.lat + (p.lat - origin.lat) * factor })
        const adjusted = await attempt({ ...adjustable.seed, id: `${adjustable.id}-distance` }, points)
        if (adjusted) { adjusted.adjusted = true; candidates.push(adjusted) }
      } else {
        phase = 'searching'
        req.onResults?.(results, phase, budget.used)
        const seed = seeds[replacement++]
        if (!seed) break
        const candidate = await attempt(seed)
        if (candidate) candidates.push(candidate)
      }
      await publish()
    }
    checkAbort()
    if (!results.length) {
      if (candidates.length) {
        // Advice to change the plan would be wrong when the server cut the search short.
        if (dropped > 1) {
          throw new RoutingError(`The routing server is busy and dropped ${dropped} of ${attempts} requests, so no suitable loop was found. Try again in a few minutes.`, 'server')
        }
        if (candidates.some((c) => c.withinOutAndBackLimit)) {
          throw new RoutingError('The loops found here are far from the target distance. Change the distance, direction or start point.', 'no-route')
        }
        const least = Math.min(...candidates.map((c) => countedOutAndBack(c.backtracking)))
        throw new RoutingError(`No loop meets the out-and-back limit. The closest evaluated option contains ${(least / 1000).toFixed(1)} km out-and-back. Change the limit, direction or start point.`, 'no-route')
      }
      throw serviceError ?? new RoutingError('Could not build a loop. Try a different distance, direction or start.', 'no-route')
    }
    return results
  } finally { evaluator.close() }
}
