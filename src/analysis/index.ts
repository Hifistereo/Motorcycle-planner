import type { RouteResult } from '../types'
import { curvatureMetrics, type CurvatureMetrics } from './curvature'
import { elevationMetrics, type ElevationMetrics } from './elevation'
import { wayTagBreakdown, type WayTagBreakdown } from './waytags'
import { rateDifficulty, type DifficultyRating } from './difficulty'

export interface RouteAnalysis {
  distance: number
  duration: number | undefined
  curvature: CurvatureMetrics
  elevation: ElevationMetrics
  tags: WayTagBreakdown
  difficulty: DifficultyRating
}

export function analyseRoute(route: RouteResult): RouteAnalysis {
  const curvature = curvatureMetrics(route.coordinates)
  const elevation = elevationMetrics(route.coordinates)
  const tags = wayTagBreakdown(route.segments)
  return {
    distance: route.distance,
    duration: route.duration,
    curvature,
    elevation,
    tags,
    difficulty: rateDifficulty(curvature, elevation, tags),
  }
}

export * from './curvature'
export * from './elevation'
export * from './waytags'
export * from './difficulty'
export * from './geo'
