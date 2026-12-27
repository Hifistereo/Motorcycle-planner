import { isValidLonLat } from '../analysis/geo'
import { parseCriteria } from '../criteria/validate'
import { normaliseOptions } from '../generate/options'
import type { Waypoint } from '../types'
import { readStored, removeStored, writeStored } from './deviceStorage'
import { isDirection, isHeading, isTargetDistance, type Plan } from './plan'
import { asRecord } from './preferences'

const KEY = 'draft:v1'

/** False when the device would not store it; planning carries on regardless. */
export function saveDraft(plan: Plan): boolean {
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
export function loadDraft(): Plan | undefined {
  const d = asRecord(readStored(KEY))
  if (!d || !Array.isArray(d.waypoints) || d.waypoints.length === 0) return undefined

  const waypoints: Waypoint[] = []
  for (const [i, raw] of d.waypoints.entries()) {
    const w = asRecord(raw)
    if (!w || !isValidLonLat(w.lon, w.lat)) return undefined
    waypoints.push({
      id: `draft-${i}`,
      lon: w.lon as number,
      lat: w.lat as number,
      ...(typeof w.name === 'string' && w.name ? { name: w.name } : {}),
      ...(w.role === 'shaping' ? { role: w.role } : {}),
    })
  }

  const criteria = parseCriteria(d.criteria)
  if (!criteria || !isDirection(d.direction) || !isTargetDistance(d.targetDistanceM)) return undefined

  return {
    waypoints,
    criteria,
    roundTripOptions: normaliseOptions(asRecord(d.roundTripOptions)),
    targetDistanceM: d.targetDistanceM,
    direction: d.direction,
    ...(isHeading(d.heading) ? { heading: d.heading } : {}),
  }
}
