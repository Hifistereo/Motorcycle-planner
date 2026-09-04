import type { Position } from '../types'
import { angleDelta, bearing, lineLength, resample } from './geo'
import { clamp, normalise } from '../math'

/**
 * Raw polylines are digitised at wildly varying vertex density: a straight
 * motorway traced with 200 points would otherwise "measure" as curvier than a
 * mountain pass traced with 20. So every measurement runs on a line resampled
 * to fixed spacing, with headings taken over a fixed ground distance.
 */
export const RESAMPLE_SPACING_M = 20
export const HEADING_WINDOW_M = 40

/**
 * A bend has to add up to this much before it counts as a change of direction.
 * The threshold is applied to the *whole* bend rather than to each step: a
 * per-step floor would erase a long sweeper, which turns through plenty of
 * degrees but only fractions of one at a time.
 */
export const NOISE_FLOOR_DEG = 5

/**
 * Turning that keeps going in the same direction past this distance is read as
 * the next corner rather than one enormous one, which is how a rider
 * experiences a long series of curves.
 */
const MAX_CORNER_M = 250

/** Runs of this length without a real direction change count as straight. */
const STRAIGHT_RUN_M = 500

/** How far a bend has to turn to count as a corner, a tight one, a hairpin. */
const CORNER_DEG = 20
const TIGHT_CORNER_DEG = 45
const HAIRPIN_DEG = 75

export interface CurvatureMetrics {
  /** Metres of route measured. */
  length: number
  /** Degrees of meaningful direction change per kilometre. */
  turnDegPerKm: number
  /** Corners per km above CORNER_DEG / TIGHT_CORNER_DEG / HAIRPIN_DEG. */
  cornersPerKm: number
  tightCornersPerKm: number
  hairpinsPerKm: number
  /** Longest run without a meaningful direction change, in metres. */
  longestStraight: number
  /** Share of the route inside straight runs of STRAIGHT_RUN_M or more, 0..1. */
  straightRatio: number
  /** Composite 0..100. */
  twistiness: number
}

const ZERO: CurvatureMetrics = {
  length: 0,
  turnDegPerKm: 0,
  cornersPerKm: 0,
  tightCornersPerKm: 0,
  hairpinsPerKm: 0,
  longestStraight: 0,
  straightRatio: 0,
  twistiness: 0,
}

export function curvatureMetrics(coords: Position[]): CurvatureMetrics {
  const length = lineLength(coords)
  // Two points are a valid straight route, so resample before judging shape.
  if (coords.length < 2 || length < HEADING_WINDOW_M * 3) return { ...ZERO, length }

  const line = resample(coords, RESAMPLE_SPACING_M)
  const step = Math.max(1, Math.round(HEADING_WINDOW_M / RESAMPLE_SPACING_M))

  const headings: number[] = []
  for (let i = 0; i + step < line.length; i++) {
    headings.push(bearing(line[i]!, line[i + step]!))
  }
  if (headings.length < 2) return { ...ZERO, length }

  let totalTurn = 0
  let corners = 0
  let tight = 0
  let hairpins = 0
  let longestStraight = 0
  let straightMetres = 0
  let runMetres = 0

  let bendSum = 0
  let bendSign = 0
  let bendMetres = 0

  const closeBend = () => {
    if (bendMetres === 0) return
    const magnitude = Math.abs(bendSum)
    if (magnitude >= NOISE_FLOOR_DEG) {
      totalTurn += magnitude
      if (magnitude >= CORNER_DEG) corners++
      if (magnitude >= TIGHT_CORNER_DEG) tight++
      if (magnitude >= HAIRPIN_DEG) hairpins++
      if (runMetres >= STRAIGHT_RUN_M) straightMetres += runMetres
      longestStraight = Math.max(longestStraight, runMetres)
      runMetres = 0
    } else {
      // Jitter, not a corner: that stretch of road was effectively straight.
      runMetres += bendMetres
    }
    bendSum = 0
    bendSign = 0
    bendMetres = 0
  }

  for (let i = 1; i < headings.length; i++) {
    const delta = angleDelta(headings[i - 1]!, headings[i]!)
    const sign = Math.sign(delta)
    if ((sign !== 0 && bendSign !== 0 && sign !== bendSign) || bendMetres >= MAX_CORNER_M) {
      closeBend()
    }
    if (sign !== 0) bendSign = sign
    bendSum += delta
    bendMetres += RESAMPLE_SPACING_M
  }
  closeBend()
  if (runMetres >= STRAIGHT_RUN_M) straightMetres += runMetres
  longestStraight = Math.max(longestStraight, runMetres)

  const km = length / 1000
  const metrics: Omit<CurvatureMetrics, 'twistiness'> = {
    length,
    turnDegPerKm: totalTurn / km,
    cornersPerKm: corners / km,
    tightCornersPerKm: tight / km,
    hairpinsPerKm: hairpins / km,
    longestStraight,
    straightRatio: clamp(straightMetres / length, 0, 1),
  }
  return { ...metrics, twistiness: twistinessScore(metrics) }
}

/**
 * Reference points come from riding-road norms: a motorway turns through well
 * under 50 deg/km, an alpine pass comfortably over 400.
 */
function twistinessScore(m: Omit<CurvatureMetrics, 'twistiness'>): number {
  const score =
    0.35 * normalise(m.turnDegPerKm, 30, 450) +
    0.25 * normalise(m.cornersPerKm, 1, 14) +
    0.2 * normalise(m.tightCornersPerKm, 0, 6) +
    0.2 * (1 - m.straightRatio)
  return Math.round(score * 100)
}
