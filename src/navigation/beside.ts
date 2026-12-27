import { angleDelta, bearing } from '../analysis/geo'
import type { Fix } from './fixes'
import { matchTrack, pointAt, type Match, type Track } from './track'

/** How far the rider's direction may be from the route's for riding beside it. */
const SAME_WAY_DEG = 45
/** Further away than this, the route's direction says nothing about the rider's road. */
const MAX_APART_M = 5000
/** Roads beside each other are not equally long. */
const LONGER = 1.5
const FIXES = 3
/** Riding in step with the route for this long shows progress along it. */
const STEADY_M = 60
/** Finding a new place along it, further on, takes more. */
const NEW_PLACE_M = 500
const BACK_M = 300
/** Accuracy a position needs to say anything about progress. */
const MAX_ACCURACY_M = 50

/**
 * How far along the route a rider away from it has got by riding beside it.
 *
 * Neither the distance ridden nor the distance from where they left says that:
 * both grow while riding straight away from the route or round a town. So the
 * place grows only while the rider goes the way the route goes, in step with
 * it, and it carries on from where it was, which keeps it off the other arm of
 * a hairpin and the way home of a loop.
 */
export class Beside {
  private run: { fromM: number; lastM: number; riddenM: number; lastRiddenM: number; fixes: number; far: boolean } | undefined
  private behind = 0

  /** @param floorM Where the rider left the route: progress never goes back beyond it. */
  constructor(private readonly track: Track, private readonly floorM: number, public alongM = floorM) {}

  /**
   * @param riddenM Reading of the odometer.
   * @param limitM How far ahead a new place may be looked for.
   */
  update(fix: Fix, riddenM: number, limitM: number): void {
    if (fix.accuracy > MAX_ACCURACY_M) { this.run = undefined; return }
    // Standing still is no reason to forget the road ridden so far.
    if (fix.course === undefined) return
    if (this.wentBack(fix)) return

    const near = this.project(fix, this.alongM - 100, this.alongM + 300 + Math.max(0, riddenM - (this.run?.lastRiddenM ?? riddenM)) * LONGER)
    const match = near ?? this.project(fix, this.alongM, limitM)
    if (!match) { this.run = undefined; return }

    const { run } = this
    const far = !near
    const step = run ? match.alongM - run.lastM : 0
    const inStep = run && run.far === far && step > -30 && step <= (riddenM - run.lastRiddenM) * LONGER + 60 &&
      match.alongM - run.fromM <= (riddenM - run.riddenM) * LONGER + 100
    this.run = inStep ? { ...run, lastM: match.alongM, lastRiddenM: riddenM, fixes: run.fixes + 1 }
      : { fromM: match.alongM, lastM: match.alongM, riddenM, lastRiddenM: riddenM, fixes: 1, far }
    if (this.run.fixes < FIXES || this.run.lastM - this.run.fromM < (far ? NEW_PLACE_M : STEADY_M)) return
    if (far) this.run.far = false
    this.alongM = Math.max(this.alongM, this.run.lastM)
  }

  /** Where the rider is abeam of the route, going its way. The end of the stretch looked at is not that. */
  private project(fix: Fix, fromM: number, toM: number): Match | undefined {
    const match = matchTrack(this.track, fix.at, { fromM, toM, course: fix.course!, maxTurnedDeg: SAME_WAY_DEG,
      expectedM: this.run?.lastM ?? this.alongM })
    if (!match || match.distanceM > MAX_APART_M) return undefined
    if (match.distanceM < 30) return match
    const side = Math.abs(angleDelta(match.courseDeg, bearing(fix.at, pointAt(this.track, match.alongM))))
    return side > 50 && side < 130 ? match : undefined
  }

  /** The rider turned round, or is going round in a circle. */
  private wentBack(fix: Fix): boolean {
    const match = matchTrack(this.track, fix.at, { fromM: Math.max(this.floorM, this.alongM - MAX_APART_M), toM: this.alongM, expectedM: this.alongM })
    if (!match || this.alongM - match.alongM <= BACK_M) { this.behind = 0; return false }
    if (++this.behind < FIXES) return false
    this.behind = 0
    this.run = undefined
    this.alongM = match.alongM
    return true
  }
}
