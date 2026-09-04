import type { RouteAnalysis } from '../analysis'
import { clamp, normalise } from '../math'
import type { RouteCriteria } from '../criteria/schema'
import { bigRoadRatio, smallRoadRatio, unpavedRatio } from '../analysis/waytags'
import type { ShapeMetrics } from './overlap'

export interface CandidateScore {
  total: number
  criteriaMatch: number
  twistinessMatch: number
  distanceMatch: number
  roadSurfaceMatch: number
  loopArea: number
  scenic: number
  overlapPenalty: number
  selfIntersectionPenalty: number
}

/**
 * How well a generated loop matches what was asked for. Shape terms carry real
 * weight: a loop that retraces itself is a bad ride no matter how good its
 * distance and surface figures look.
 */
export function scoreCandidate(
  analysis: RouteAnalysis,
  shape: ShapeMetrics,
  criteria: RouteCriteria,
  targetDistanceM: number,
): CandidateScore {
  const twistinessMatch = 1 - Math.abs(analysis.curvature.twistiness - criteria.curviness) / 100

  const distanceError = Math.abs(analysis.distance - targetDistanceM) / targetDistanceM
  const distanceMatch = 1 - clamp(distanceError / 0.35, 0, 1)

  const roadSurfaceMatch = tagMatch(analysis, criteria)
  /** Reported for the UI; the total weights the two components directly. */
  const criteriaMatch = 0.5 * twistinessMatch + 0.5 * roadSurfaceMatch

  // Height gain and time away from big roads stand in for "scenic" — we have no
  // scenery data, and pretending otherwise would be dishonest.
  const awayFromBigRoads = 1 - (analysis.tags.available ? bigRoadRatio(analysis.tags) : 0)
  const scenic = analysis.elevation.available
    ? 0.6 * normalise(analysis.elevation.ascentPerKm, 3, 25) + 0.4 * awayFromBigRoads
    : 0.4 * awayFromBigRoads

  const loopArea = clamp(shape.loopArea / 0.5, 0, 1)
  const overlapPenalty = clamp(shape.overlapRatio * 1.6, 0, 1)
  const selfIntersectionPenalty = clamp(shape.selfIntersections / 6, 0, 0.5)

  // The total used to add `0.3 * criteriaMatch` alongside `0.2 *
  // twistinessMatch` and `0.15 * roadSurfaceMatch`, which double-counted the
  // two components of criteriaMatch and made the printed weights misleading.
  // These are the weights that expression already worked out to.
  const total =
    0.35 * twistinessMatch +
    0.3 * roadSurfaceMatch +
    0.15 * distanceMatch +
    0.1 * loopArea +
    0.1 * scenic -
    overlapPenalty -
    selfIntersectionPenalty

  return {
    total,
    criteriaMatch,
    twistinessMatch,
    distanceMatch,
    roadSurfaceMatch,
    loopArea,
    scenic,
    overlapPenalty,
    selfIntersectionPenalty,
  }
}

/**
 * With no way tags we cannot tell what surface or road class the route used, so
 * this term goes neutral rather than guessing — otherwise every candidate on a
 * tag-less server would score identically well on surface.
 */
function tagMatch(analysis: RouteAnalysis, criteria: RouteCriteria): number {
  if (!analysis.tags.available || analysis.tags.taggedMetres === 0) return 0.5

  const wantSmall = criteria.smallRoads / 100
  const wantUnpaved = criteria.unpaved / 100
  const smallMatch = 1 - Math.abs(smallRoadRatio(analysis.tags) - wantSmall)
  const unpavedMatch = 1 - Math.abs(unpavedRatio(analysis.tags) - wantUnpaved)
  const bigRoadMatch = 1 - clamp(bigRoadRatio(analysis.tags) / 0.3, 0, 1) * wantSmall
  const withinDifficulty = analysis.difficulty.level <= criteria.difficulty ? 1 : 0.6

  return clamp(
    (0.4 * smallMatch + 0.35 * unpavedMatch + 0.25 * bigRoadMatch) * withinDifficulty,
    0,
    1,
  )
}
