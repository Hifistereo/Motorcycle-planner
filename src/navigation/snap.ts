import { projector } from '../analysis/geo'
import type { Fix } from './fixes'
import { pointAt, type Match, type Track } from './track'
import type { Position } from '../types'

const FIXES = 3
const MAX_ACCURACY_M = 50
const SAME_WAY_DEG = 45
/** Closer than this it makes no difference. */
const LANE_M = 12

/**
 * Where to draw the rider. Positions scatter around the road, so a rider who is
 * clearly on the line is drawn on it. Being within the error of a position is
 * not enough for that: the road beside it is too. It takes several positions
 * that move along the line, and that do not all lie off to the same side.
 *
 * Only for drawing. Everything that is decided goes by the real position.
 */
export class Snapper {
  private fixes = 0
  private offset: [number, number] = [0, 0]
  private lastM = 0

  reset(): void { this.fixes = 0 }

  update(track: Track, fix: Fix, match: Match | undefined): Position | undefined {
    if (!match || fix.accuracy > MAX_ACCURACY_M || match.distanceM > Math.max(LANE_M, fix.accuracy)) {
      this.fixes = 0
      return undefined
    }
    const on = pointAt(track, match.alongM)
    if (match.turnedDeg !== undefined) {
      if (match.turnedDeg > SAME_WAY_DEG || (this.fixes && match.alongM < this.lastM - 15)) {
        this.fixes = 0
        return undefined
      }
      const [east, north] = projector(on)(fix.at)
      this.offset = this.fixes ? [this.offset[0] * 0.8 + east * 0.2, this.offset[1] * 0.8 + north * 0.2] : [east, north]
      this.lastM = match.alongM
      this.fixes++
    }
    const aside = Math.hypot(this.offset[0], this.offset[1])
    return this.fixes >= FIXES && aside <= Math.max(LANE_M, fix.accuracy * 0.6) ? on : undefined
  }
}
