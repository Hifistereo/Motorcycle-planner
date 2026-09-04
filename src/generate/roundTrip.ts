import { analyseRoute, type RouteAnalysis } from '../analysis'
import { destination } from '../analysis/geo'
import { clamp } from '../math'
import type { RouteCriteria } from '../criteria/schema'
import type { RoutingProvider } from '../routing/provider'
import { RoutingError } from '../routing/provider'
import type { Direction, RouteResult, Waypoint } from '../types'
import { shapeMetrics, type ShapeMetrics } from './overlap'
import { scoreCandidate, type CandidateScore } from './score'
import { perimeterFactor, SKELETONS, toPolar, type Skeleton } from './skeletons'

export interface RoundTripRequest {
  start: { lon: number; lat: number }
  targetDistanceM: number
  direction: Direction
  criteria: RouteCriteria
  /** How many first-pass candidates to route. Each one is a server request. */
  candidateCount?: number
  signal?: AbortSignal
  onProgress?: (done: number, total: number) => void
}

export interface RoundTripCandidate {
  id: string
  skeleton: string
  waypoints: Waypoint[]
  route: RouteResult
  analysis: RouteAnalysis
  shape: ShapeMetrics
  score: CandidateScore
}

/**
 * Roads wander, so a loop always rides longer than its skeleton polygon. This
 * is only the opening guess — the adaptive pass measures the real ratio and
 * rescales, which is what actually lands near the requested distance.
 */
const INITIAL_WINDING_SLACK = 0.78
const DEFAULT_CANDIDATES = 6
/** Best N first-pass seeds get a rescaled second attempt. */
const REFINE_COUNT = 2
const RESULT_COUNT = 3

/**
 * Bounds on the second-pass rescale, so one wild first result cannot send the
 * retry somewhere absurd, and the slack below which a retry is not worth a
 * request at all.
 */
const MIN_CORRECTION = 0.5
const MAX_CORRECTION = 2
const CORRECTION_EPSILON = 0.05

const DIRECTION_BEARINGS: Record<Exclude<Direction, 'any'>, number> = {
  N: 0,
  NE: 45,
  E: 90,
  SE: 135,
  S: 180,
  SW: 225,
  W: 270,
  NW: 315,
}

export async function generateRoundTrip(
  provider: RoutingProvider,
  req: RoundTripRequest,
): Promise<RoundTripCandidate[]> {
  const seeds = buildSeeds(req)
  const total = seeds.length + REFINE_COUNT
  let done = 0

  const candidates: ScoredSeed[] = []
  for (const seed of seeds) {
    if (req.signal?.aborted) throw new RoutingError('Generation cancelled', 'aborted')
    const candidate = await routeSeed(provider, req, seed)
    req.onProgress?.(++done, total)
    if (candidate) candidates.push(candidate)
  }

  if (!candidates.length) {
    throw new RoutingError(
      'Could not build a loop from this start point. Try a different distance or direction.',
      'no-route',
    )
  }

  // Adaptive pass: the first result tells us the real road-winding ratio for
  // this area, so rescale the best seeds and route them once more.
  const refined = [...candidates].sort(byScore).slice(0, REFINE_COUNT)
  for (const candidate of refined) {
    if (req.signal?.aborted) break
    const seed = candidate.seed
    const correction = req.targetDistanceM / candidate.analysis.distance
    if (Math.abs(correction - 1) < CORRECTION_EPSILON) continue
    const scale = seed.scale * clamp(correction, MIN_CORRECTION, MAX_CORRECTION)
    const retry = await routeSeed(provider, req, { ...seed, scale, id: `${seed.id}-r` })
    req.onProgress?.(++done, total)
    if (retry) candidates.push(retry)
  }

  return candidates.sort(byScore).slice(0, RESULT_COUNT)
}

/** A candidate plus the seed that produced it, so the adaptive pass can rescale it. */
type ScoredSeed = RoundTripCandidate & { seed: Seed }

const byScore = (a: ScoredSeed, b: ScoredSeed) => b.score.total - a.score.total

interface Seed {
  id: string
  skeleton: Skeleton
  scale: number
  rotation: number
  alternativeIdx: 0 | 1 | 2 | 3
}

/**
 * Diversity comes from four skeletons crossed with rotations and two BRouter
 * alternatives rather than from six sets of randomly invented waypoints — same
 * candidate count, more genuinely different rides.
 */
export function buildSeeds(req: RoundTripRequest): Seed[] {
  const count = req.candidateCount ?? DEFAULT_CANDIDATES
  const rotations = baseRotations(req.direction)
  const seeds: Seed[] = []

  for (let i = 0; i < count; i++) {
    const skeleton = SKELETONS[i % SKELETONS.length]!
    const rotation = rotations[Math.floor(i / SKELETONS.length) % rotations.length]!
    const alternativeIdx = (Math.floor(i / (SKELETONS.length * rotations.length)) % 2) as 0 | 1
    const scale = (req.targetDistanceM * INITIAL_WINDING_SLACK) / perimeterFactor(skeleton)
    seeds.push({
      id: `${skeleton.id}-${Math.round(rotation)}-${alternativeIdx}`,
      skeleton,
      scale,
      rotation,
      alternativeIdx,
    })
  }
  return seeds
}

/**
 * A named direction is honoured with a small spread either side; "any" fans the
 * skeletons out around the compass so the results are not all the same ride.
 */
function baseRotations(direction: Direction): number[] {
  if (direction === 'any') return [0, 120, 240]
  const base = DIRECTION_BEARINGS[direction]
  return [base, base - 25, base + 25]
}

async function routeSeed(
  provider: RoutingProvider,
  req: RoundTripRequest,
  seed: Seed,
): Promise<ScoredSeed | undefined> {
  const waypoints = seedWaypoints(req.start, seed)
  try {
    const route = await provider.route({
      waypoints,
      criteria: req.criteria,
      alternativeIdx: seed.alternativeIdx,
      // Steer the first leg so a requested direction is actually departed in.
      heading: toPolar(seed.skeleton.points[0]!, seed.scale, seed.rotation).bearing,
      ...(req.signal ? { signal: req.signal } : {}),
    })
    const analysis = analyseRoute(route)
    const shape = shapeMetrics(route.coordinates)
    return {
      id: seed.id,
      skeleton: seed.skeleton.name,
      waypoints,
      route,
      analysis,
      shape,
      score: scoreCandidate(analysis, shape, req.criteria, req.targetDistanceM),
      seed,
    }
  } catch (err) {
    if (err instanceof RoutingError && err.kind === 'aborted') throw err
    // One unroutable skeleton is normal — a coastline or a dead end. Drop it.
    return undefined
  }
}

export function seedWaypoints(start: { lon: number; lat: number }, seed: Seed): Waypoint[] {
  const origin: [number, number] = [start.lon, start.lat]
  const vias = seed.skeleton.points.map((point, i) => {
    const { bearing, distance } = toPolar(point, seed.scale, seed.rotation)
    const [lon, lat] = destination(origin, bearing, distance)
    return { id: `${seed.id}-v${i}`, lon, lat, name: `Via ${i + 1}` }
  })
  return [
    { id: `${seed.id}-start`, lon: start.lon, lat: start.lat, name: 'Start' },
    ...vias,
    { id: `${seed.id}-end`, lon: start.lon, lat: start.lat, name: 'Finish' },
  ]
}
