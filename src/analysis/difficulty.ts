import { clamp, normalise } from './geo'
import type { CurvatureMetrics } from './curvature'
import type { ElevationMetrics } from './elevation'
import type { WayTagBreakdown } from './waytags'
import { unknownSurfaceRatio, unpavedRatio } from './waytags'
import type { DifficultyLevel } from '../criteria/schema'

export interface DifficultyRating {
  /** 1 (easy) .. 5 (technical). */
  level: DifficultyLevel
  /** Continuous 0..100 behind the level, for scoring and sorting. */
  score: number
  /** What actually drove the rating, for the UI to explain itself. */
  drivers: string[]
  /**
   * False when no way tags came back, so the rating rests on geometry and
   * elevation alone and understates surface difficulty.
   */
  surfaceKnown: boolean
}

/**
 * Technical difficulty is deliberately not the same thing as twistiness. It is
 * about what the road surface and terrain demand of the rider: a smooth alpine
 * pass is twisty but easy, a straight rutted gravel track is the reverse.
 * Curvature contributes only a little, via how hard the corners are.
 */
export function rateDifficulty(
  curvature: CurvatureMetrics,
  elevation: ElevationMetrics,
  tags: WayTagBreakdown,
): DifficultyRating {
  const drivers: string[] = []

  const unpaved = tags.available ? unpavedRatio(tags) : 0
  const rough = tags.available && tags.taggedMetres ? tags.roughMetres / tags.taggedMetres : 0
  const trackGrade = tags.worstTrackGrade

  const surfaceScore = normalise(unpaved, 0.02, 0.7)
  const roughScore = normalise(rough, 0.01, 0.3)
  const gradeScore = normalise(trackGrade, 1, 5)
  const gradientScore = elevation.available ? normalise(elevation.maxGradient, 0.08, 0.2) : 0
  const cornerScore = normalise(curvature.hairpinsPerKm, 0.5, 5)

  const score =
    100 *
    clamp(
      0.34 * surfaceScore +
        0.24 * roughScore +
        0.18 * gradeScore +
        0.14 * gradientScore +
        0.1 * cornerScore,
      0,
      1,
    )

  if (unpaved > 0.05) drivers.push(`${Math.round(unpaved * 100)}% unpaved`)
  if (rough > 0.02) drivers.push(`${Math.round(rough * 100)}% rough surface`)
  if (trackGrade >= 3) drivers.push(`tracks up to grade ${trackGrade}`)
  if (elevation.available && elevation.maxGradient > 0.1) {
    drivers.push(`gradients to ${Math.round(elevation.maxGradient * 100)}%`)
  }
  if (curvature.hairpinsPerKm > 1) {
    drivers.push(`${curvature.hairpinsPerKm.toFixed(1)} hairpins/km`)
  }
  const unknown = tags.available ? unknownSurfaceRatio(tags) : 1
  if (!drivers.length) {
    drivers.push(unknown > 0.1 ? 'no sustained steep sections' : 'sealed roads, no sustained steep sections')
  }

  return {
    level: levelFromScore(score),
    score: Math.round(score),
    drivers,
    surfaceKnown: tags.available,
  }
}

function levelFromScore(score: number): DifficultyLevel {
  if (score < 12) return 1
  if (score < 30) return 2
  if (score < 50) return 3
  if (score < 72) return 4
  return 5
}
