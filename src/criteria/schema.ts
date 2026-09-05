/**
 * What the rider asks for. Deliberately split into independent axes:
 *
 *  - `curviness` is about geometry — how much the road bends.
 *  - `unpaved` / `difficulty` are about surface and technical demand.
 *
 * A twisty smooth mountain pass is high curviness and low difficulty; a straight
 * gravel farm track is the opposite. Collapsing them into one "difficulty"
 * number loses that, so we keep them apart all the way through routing,
 * analysis and scoring.
 */
export interface RouteCriteria {
  /** 0 = fast and direct, 100 = as twisty as the network allows. */
  curviness: number
  /** 0 = stick to main roads, 100 = seek out the smallest lanes. */
  smallRoads: number
  /** 0 = paved only, 100 = actively welcome unpaved. */
  unpaved: number
  /** Technical demand the rider is willing to take on. */
  difficulty: DifficultyLevel
  /** Hard ceiling on OSM `tracktype=gradeN`. Undefined = derive from difficulty. */
  maxTrackGrade?: TrackGrade
  avoidMotorways: boolean
  avoidTolls: boolean
  avoidFerries: boolean
  avoidUrban: boolean
}

export type DifficultyLevel = 1 | 2 | 3 | 4 | 5
export type TrackGrade = 1 | 2 | 3 | 4 | 5

export const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  1: 'Easy',
  2: 'Relaxed',
  3: 'Moderate',
  4: 'Demanding',
  5: 'Technical',
}

/** Track grade implied by a difficulty level when the rider has not set one. */
export function impliedTrackGrade(difficulty: DifficultyLevel): TrackGrade {
  return Math.min(5, Math.max(1, difficulty)) as TrackGrade
}

export function effectiveTrackGrade(c: RouteCriteria): TrackGrade {
  return c.maxTrackGrade ?? impliedTrackGrade(c.difficulty)
}

/** Stable key for caching and change detection. */
export function criteriaKey(c: RouteCriteria): string {
  return [
    c.curviness,
    c.smallRoads,
    c.unpaved,
    c.difficulty,
    effectiveTrackGrade(c),
    c.avoidMotorways ? 1 : 0,
    c.avoidTolls ? 1 : 0,
    c.avoidFerries ? 1 : 0,
    c.avoidUrban ? 1 : 0,
  ].join('|')
}
