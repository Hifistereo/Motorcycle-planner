import type { RouteCriteria } from '../criteria/schema'
import { normaliseOptions, type RoundTripOptions } from '../generate/options'
import type { Direction, Waypoint } from '../types'
import { readStored, removeStored, writeStored } from './deviceStorage'
import { asRecord, inRange, readCriteria } from './preferences'

const KEY = 'draft:v1'
const DIRECTIONS: readonly Direction[] = ['any', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

/** The plan being worked on, without the computed route: that is re-routed. */
export interface DraftPlan {
  waypoints: Waypoint[]
  criteria: RouteCriteria
  roundTripOptions: RoundTripOptions
  targetDistanceM: number
  direction: Direction
  /** Departure heading BRouter was given for an accepted round trip. */
  heading?: number
}

/** False when the device would not store it; planning carries on regardless. */
export function saveDraft(plan: DraftPlan): boolean {
  if (plan.waypoints.length === 0) {
    clearDraft()
    return true
  }
  return writeStored(KEY, plan)
}

export function clearDraft(): void {
  removeStored(KEY)
}

/** Undefined for no draft and for a damaged one: half a plan is worse than none. */
export function loadDraft(): DraftPlan | undefined {
  const d = asRecord(readStored(KEY))
  if (!d || !Array.isArray(d.waypoints) || d.waypoints.length === 0) return undefined

  const waypoints: Waypoint[] = []
  for (const [i, raw] of d.waypoints.entries()) {
    const w = asRecord(raw)
    if (!w || !inRange(w.lon, -180, 180) || !inRange(w.lat, -90, 90)) return undefined
    waypoints.push({
      id: `draft-${i}`,
      lon: w.lon,
      lat: w.lat,
      ...(typeof w.name === 'string' && w.name ? { name: w.name } : {}),
    })
  }

  const criteria = readCriteria(d.criteria)
  const direction = DIRECTIONS.find((v) => v === d.direction)
  if (!criteria || !direction || !inRange(d.targetDistanceM, 1, 2_000_000)) return undefined

  return {
    waypoints,
    criteria,
    roundTripOptions: normaliseOptions(asRecord(d.roundTripOptions)),
    targetDistanceM: d.targetDistanceM,
    direction,
    ...(inRange(d.heading, 0, 360) ? { heading: d.heading } : {}),
  }
}
