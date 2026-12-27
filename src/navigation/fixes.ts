import { bearing, haversine, isValidLonLat } from '../analysis/geo'
import type { Position } from '../types'

/** What the phone reports. Speed and heading are often missing. */
export interface RawFix {
  lon: number
  lat: number
  /** Metres, 68% confidence. */
  accuracy: number
  speed: number | null
  heading: number | null
  /** Milliseconds. */
  time: number
}

/** A position worth acting on. */
export interface Fix {
  at: Position
  accuracy: number
  /** Metres per second. */
  speed: number
  /** The speed is worked out from positions, since the phone reported none. */
  guessed: boolean
  /** Direction of movement. Unknown when standing still, whatever the phone says. */
  course?: number
  time: number
  /** Seconds since the previous usable position; 0 for the first. */
  gapS: number
}

export type FixProblem = 'invalid' | 'inaccurate' | 'jump'

/** Beyond this a position says which village, not which road. */
export const MAX_ACCURACY_M = 100
/** 270 km/h. Faster than that is the receiver jumping, not the motorcycle. */
const MAX_SPEED = 75
/** Slower than walking pace, headings are noise. */
const MIN_COURSE_SPEED = 1.5
const COURSE_MEMORY_MS = 10_000
/** Displacement over a longer pause than this says little about current speed. */
const MAX_SPEED_GAP_MS = 5_000

/**
 * Turns raw positions into ones the ride can act on. A single jump is ignored;
 * two positions that agree with each other are believed, since after a tunnel
 * or a pause the rider really is somewhere else.
 */
export class FixFilter {
  private last: Fix | undefined
  private suspect: RawFix | undefined
  private anchor: { at: Position; time: number } | undefined
  private course: { deg: number; time: number } | undefined

  accept(raw: RawFix): { fix: Fix; problem?: undefined } | { fix?: undefined; problem: FixProblem } {
    if (!isValidLonLat(raw.lon, raw.lat) || !(raw.accuracy >= 0) || !Number.isFinite(raw.time)) return { problem: 'invalid' }
    if (this.last && raw.time <= this.last.time) return { problem: 'invalid' }
    if (raw.accuracy > MAX_ACCURACY_M) return { problem: 'inaccurate' }

    const at: Position = [raw.lon, raw.lat]
    if (this.last && !reachable(this.last.at, this.last.time, this.last.accuracy, raw)) {
      const { suspect } = this
      this.suspect = raw
      if (!suspect || !reachable([suspect.lon, suspect.lat], suspect.time, suspect.accuracy, raw)) return { problem: 'jump' }
      // Believed after all, so movement is measured from here on.
      this.anchor = undefined
      this.course = undefined
    }
    this.suspect = undefined

    const speed = this.speedOf(raw, at)
    const course = this.courseOf(raw, at, speed)
    const fix: Fix = { at, accuracy: raw.accuracy, speed, guessed: !reported(raw.speed), time: raw.time,
      gapS: this.last ? (raw.time - this.last.time) / 1000 : 0, ...(course === undefined ? {} : { course }) }
    this.last = fix
    return { fix }
  }

  private speedOf(raw: RawFix, at: Position): number {
    if (reported(raw.speed)) return raw.speed
    if (!this.last) return 0
    const elapsed = raw.time - this.last.time
    if (elapsed > MAX_SPEED_GAP_MS) return 0
    const measured = haversine(this.last.at, at) / (elapsed / 1000)
    return this.last.speed ? (this.last.speed + measured) / 2 : measured
  }

  private courseOf(raw: RawFix, at: Position, speed: number): number | undefined {
    const anchor = this.anchor && raw.time - this.anchor.time <= COURSE_MEMORY_MS ? this.anchor : undefined
    // Far enough that the direction between the two is movement and not noise.
    const moved = !!anchor && haversine(anchor.at, at) >= Math.max(8, raw.accuracy / 2)
    if (speed >= MIN_COURSE_SPEED) {
      if (raw.heading !== null && Number.isFinite(raw.heading) && raw.heading >= 0) {
        this.course = { deg: raw.heading % 360, time: raw.time }
      } else if (moved) {
        this.course = { deg: bearing(anchor.at, at), time: raw.time }
      }
    }
    if (!anchor || moved) this.anchor = { at, time: raw.time }
    if (speed < MIN_COURSE_SPEED || !this.course || raw.time - this.course.time > COURSE_MEMORY_MS) return undefined
    return this.course.deg
  }
}

const reported = (speed: number | null): speed is number => speed !== null && Number.isFinite(speed) && speed >= 0

function reachable(from: Position, time: number, accuracy: number, to: RawFix): boolean {
  const seconds = Math.max(1, (to.time - time) / 1000)
  return haversine(from, [to.lon, to.lat]) - accuracy - to.accuracy <= MAX_SPEED * seconds
}

/** Metres actually ridden. Small wobbles while standing at a light are not riding. */
export class Odometer {
  private anchor: Position | undefined
  constructor(public metres = 0) {}

  add(fix: Fix): void {
    if (!this.anchor) { this.anchor = fix.at; return }
    // Standing still. The anchor stays, so slow crawling is counted once it adds up.
    if (fix.speed < 0.7) return
    const step = haversine(this.anchor, fix.at)
    // Without a reported speed, wandering positions look like slow riding, so only
    // a distance they cannot wander counts. It is all counted once that is reached.
    const least = fix.guessed ? Math.max(20, Math.min(80, fix.accuracy * 2.5)) : Math.max(10, Math.min(30, fix.accuracy))
    if (step < least) return
    this.metres += step
    this.anchor = fix.at
  }

  /** Continue from here without counting the way to it, or counting it as given. */
  jumpTo(at: Position | undefined, metres = 0): void {
    this.metres += metres
    this.anchor = at
  }
}
