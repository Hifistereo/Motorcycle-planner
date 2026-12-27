import type { Track } from './track'
import type { Turn, TurnKind } from './turns'

/** A turn placed on the line being ridden. */
export interface PlacedTurn {
  /** Unique across the whole ride, so that nothing is announced twice. */
  id: string
  alongM: number
  kind: TurnKind
  exit?: number
}

export function placeTurns(track: Track, turns: Turn[], prefix: string): PlacedTurn[] {
  return turns.map((t, i) => ({ id: `${prefix}${i}`, alongM: track.cum[t.index] ?? track.total, kind: t.kind,
    ...(t.exit === undefined ? {} : { exit: t.exit }) }))
}

/** A turn counts as made this far past it: positions trail the motorcycle a little. */
const PASSED_M = 12

export function nextTurns(turns: PlacedTurn[], alongM: number): PlacedTurn[] {
  // Binary search: long rides have hundreds of turns and this runs every second.
  let lo = 0
  let hi = turns.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (turns[mid]!.alongM + PASSED_M <= alongM) lo = mid + 1
    else hi = mid
  }
  return turns.slice(lo, lo + 3)
}

const ORDINALS = ['', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth']

const PHRASES: Record<Exclude<TurnKind, 'roundabout'>, string> = {
  continue: 'Continue straight',
  left: 'Turn left', 'slight-left': 'Bear left', 'sharp-left': 'Turn sharp left',
  right: 'Turn right', 'slight-right': 'Bear right', 'sharp-right': 'Turn sharp right',
  'keep-left': 'Keep left', 'keep-right': 'Keep right',
  'exit-left': 'Take the exit on the left', 'exit-right': 'Take the exit on the right',
  'u-turn': 'Make a U-turn when it is safe',
}

export function phraseFor({ kind, exit }: Pick<PlacedTurn, 'kind' | 'exit'>): string {
  if (kind !== 'roundabout') return PHRASES[kind]
  const ordinal = exit === undefined ? undefined : ORDINALS[exit] ?? `${exit}th`
  // Without a number the line on the map is the only honest answer.
  return ordinal ? `At the roundabout, take the ${ordinal} exit` : 'At the roundabout, follow the line on the map'
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

export function spokenDistance(metres: number): string {
  if (metres >= 950) {
    const km = Math.round(metres / 100) / 10
    return km === 1 ? '1 kilometer' : `${km} kilometers`
  }
  return `${metres >= 200 ? Math.round(metres / 100) * 100 : Math.max(50, Math.round(metres / 50) * 50)} meters`
}

/** Three warnings per turn: time to prepare, time to brake, and now. */
type Stage = 0 | 1 | 2

/** How far ahead each warning is due: seconds at the current speed, within limits. */
export function warningDistances(speed: number): [early: number, near: number, now: number] {
  const v = Math.max(8, speed)
  return [clamp(v * 32, 350, 1200), clamp(v * 13, 130, 450), clamp(v * 4.5, 35, 120)]
}
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Turns this close together have to be known before the first one is made. */
export const closeTogether = (speed: number) => Math.max(90, speed * 6)

/**
 * Decides when a turn is worth saying out loud. Each warning is given once,
 * only the most urgent one that is due, and a turn hard on the heels of
 * another is said together with it.
 */
export class TurnAnnouncer {
  private readonly said = new Map<string, Stage>()

  next(turns: PlacedTurn[], alongM: number, speed: number): { text: string; turnId: string } | undefined {
    const [turn, after] = turns
    if (!turn) return undefined
    const distance = turn.alongM - alongM
    if (distance < -PASSED_M) return undefined
    const [early, near, now] = warningDistances(speed)
    const stage: Stage | undefined = distance <= now ? 2 : distance <= near ? 1 : distance <= early ? 0 : undefined
    if (stage === undefined) return undefined
    const last = this.said.get(turn.id)
    if (last !== undefined && last >= stage) return undefined
    this.said.set(turn.id, stage)
    // Straight on needs no countdown.
    if (turn.kind === 'continue' && last !== undefined) return undefined

    let text = stage === 2 ? phraseFor(turn) : `In ${spokenDistance(distance)}, ${lowerFirst(phraseFor(turn))}`
    if (after && stage >= 1 && after.alongM - turn.alongM <= closeTogether(speed)) {
      text += `, then ${lowerFirst(phraseFor(after))}`
      // Its own countdown would come on top of the first turn. "Now" still follows.
      this.said.set(after.id, 1)
    }
    return { text, turnId: turn.id }
  }
}
