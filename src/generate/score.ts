import type { RouteAnalysis } from '../analysis'
import { clamp, normalise } from '../analysis/geo'
import type { RouteCriteria } from '../criteria/schema'
import { bigRoadRatio, smallRoadRatio, unknownSurfaceRatio, unpavedRatio } from '../analysis/waytags'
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
  const criteriaMatch = 0.5 * twistinessMatch + 0.5 * roadSurfaceMatch

  // Height gain and time away from big roads stand in for "scenic" — we have no
  // scenery data, and pretending otherwise would be dishonest.
  const scenic = analysis.elevation.available
    ? 0.6 * normalise(analysis.elevation.ascentPerKm, 3, 25) +
      0.4 * (1 - (analysis.tags.available ? bigRoadRatio(analysis.tags) : 0))
    : 0.4 * (1 - (analysis.tags.available ? bigRoadRatio(analysis.tags) : 0))

  const loopArea = clamp(shape.loopArea / 0.5, 0, 1)
  const overlapPenalty = clamp(shape.overlapRatio * 1.6, 0, 1)
  const selfIntersectionPenalty = clamp(shape.selfIntersections / 6, 0, 0.5)

  const total =
    0.3 * criteriaMatch +
    0.2 * twistinessMatch +
    0.15 * distanceMatch +
    0.15 * roadSurfaceMatch +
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
  // Roads of unknown surface could go either way, so score the midpoint of the
  // two extremes instead of quietly crediting them as paved.
  const least = unpavedRatio(analysis.tags)
  const most = least + unknownSurfaceRatio(analysis.tags)
  const unpavedMatch = 1 - (Math.abs(least - wantUnpaved) + Math.abs(most - wantUnpaved)) / 2
  const bigRoadMatch = 1 - clamp(bigRoadRatio(analysis.tags) / 0.3, 0, 1) * wantSmall
  const withinDifficulty = analysis.difficulty.level <= criteria.difficulty ? 1 : 0.6

  return clamp(
    (0.4 * smallMatch + 0.35 * unpavedMatch + 0.25 * bigRoadMatch) * withinDifficulty,
    0,
    1,
  )
}
