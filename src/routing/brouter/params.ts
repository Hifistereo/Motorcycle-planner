import type { RouteCriteria } from '../../criteria/schema'
import { effectiveTrackGrade } from '../../criteria/schema'
import { clamp } from '../../math'

/**
 * Map rider criteria onto BRouter `profile:<var>` overrides for motorcycle.brf.
 *
 * BRouter injects these values through `Float.parseFloat`
 * (BExpression.createAssignExpressionFromKeyValue), so every value must be
 * numeric — booleans go over the wire as 1 and 0, never "true"/"false".
 */
export function profileParams(c: RouteCriteria): Record<string, string> {
  return {
    curviness: num(clampPct(c.curviness)),
    smallroads: num(clampPct(c.smallRoads)),
    unpaved: num(clampPct(c.unpaved)),
    difficulty: num(c.difficulty),
    max_tracktype: num(effectiveTrackGrade(c)),
    avoid_motorways: bool(c.avoidMotorways),
    avoid_toll: bool(c.avoidTolls),
    avoid_ferries: bool(c.avoidFerries),
    avoid_urban: bool(c.avoidUrban),
    maxSpeed: num(cruisingSpeed(c)),
  }
}

/**
 * Time estimates only. Riders on gravel or in the twisties are not averaging
 * the same as riders on a trunk road, and BRouter caps this against each way's
 * own maxspeed anyway.
 */
function cruisingSpeed(c: RouteCriteria): number {
  const base = 95
  const twistyDrag = (clampPct(c.curviness) / 100) * 20
  const surfaceDrag = (clampPct(c.unpaved) / 100) * 30
  return Math.round(base - twistyDrag - surfaceDrag)
}

const clampPct = (v: number) => clamp(Math.round(v), 0, 100)
const num = (v: number) => String(v)
const bool = (v: boolean) => (v ? '1' : '0')
