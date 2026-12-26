import type { RouteCriteria } from '../criteria/schema'
import type { RoundTripOptions } from '../generate/options'
import type { Direction, Waypoint } from '../types'

export const DIRECTIONS: readonly Direction[] = ['any', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']
export const DEFAULT_TARGET_M = 200_000

/** What a round trip was asked to be. */
export interface LoopRequest {
  targetDistanceM: number
  direction: Direction
}

/**
 * Everything needed to calculate the same route again: what links carry, what
 * saved routes and the draft keep. The route itself is never part of it.
 */
export interface Plan extends LoopRequest {
  waypoints: Waypoint[]
  criteria: RouteCriteria
  roundTripOptions: RoundTripOptions
  /** Departure bearing BRouter was given for an accepted round trip. */
  heading?: number
}

export const isDirection = (v: unknown): v is Direction => DIRECTIONS.some((d) => d === v)
export const isTargetDistance = (v: unknown): v is number => typeof v === 'number' && v >= 1000 && v <= 2_000_000
export const isHeading = (v: unknown): v is number => typeof v === 'number' && v >= 0 && v <= 360
