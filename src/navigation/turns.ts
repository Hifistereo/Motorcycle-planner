/**
 * Turn instructions as BRouter reports them, checked before anything trusts
 * them. A rider acts on these at speed, so data that cannot be read is dropped
 * and reported as degraded, never guessed at.
 */
export type TurnKind =
  | 'continue' | 'left' | 'slight-left' | 'sharp-left' | 'right' | 'slight-right' | 'sharp-right'
  | 'keep-left' | 'keep-right' | 'exit-left' | 'exit-right' | 'u-turn' | 'roundabout'

export interface Turn {
  /** Index into the route's coordinates. For a roundabout this is its entry. */
  index: number
  kind: TurnKind
  /** Roundabouts only: which exit to take, counted from the entry. */
  exit?: number
}

/**
 * `complete`: every instruction was understood.
 * `partial`: some were dropped, so a turn may be missing.
 * `none`: the server sent none, or nothing that could be read.
 */
export type TurnQuality = 'complete' | 'partial' | 'none'

export interface NavigationData {
  turns: Turn[]
  quality: TurnQuality
  /** Seconds from the start at each coordinate. Absent unless it matches the line. */
  times?: number[]
}

/**
 * Codes from BRouter's VoiceHint.java as its GeoJSON writes them with timode=2.
 * 12 (off route) and 16 (a straight line across country) are left out on
 * purpose: neither is a road instruction.
 */
const KINDS: Record<number, TurnKind> = {
  1: 'continue', 2: 'left', 3: 'slight-left', 4: 'sharp-left', 5: 'right', 6: 'slight-right', 7: 'sharp-right',
  8: 'keep-left', 9: 'keep-right', 10: 'u-turn', 11: 'u-turn', 13: 'roundabout', 14: 'roundabout', 15: 'u-turn',
  17: 'exit-left', 18: 'exit-right',
}

/** `voicehints` rows are [index, code, roundabout exit, metres to the next hint, angle]. */
export function parseNavigation(props: Record<string, unknown>, pointCount: number): NavigationData {
  const times = parseTimes(props['times'], pointCount)
  const rows = props['voicehints']
  if (!Array.isArray(rows)) return { turns: [], quality: 'none', ...(times ? { times } : {}) }

  const turns: Turn[] = []
  let dropped = 0
  for (const row of rows) {
    const turn = parseTurn(row, pointCount)
    // Out of order means the indices cannot be trusted to be where they say.
    if (turn && turn.index >= (turns[turns.length - 1]?.index ?? 0)) turns.push(turn)
    else dropped++
  }
  return {
    turns,
    quality: !turns.length ? 'none' : dropped ? 'partial' : 'complete',
    ...(times ? { times } : {}),
  }
}

function parseTurn(row: unknown, pointCount: number): Turn | undefined {
  if (!Array.isArray(row)) return undefined
  const [index, code, exit] = row as unknown[]
  if (!Number.isInteger(index) || (index as number) < 0 || (index as number) >= pointCount) return undefined
  const kind = KINDS[code as number]
  if (!kind) return undefined
  if (kind !== 'roundabout') return { index: index as number, kind }
  // Left-hand roundabouts count their exits as negative numbers.
  const count = Math.abs(Number(exit))
  return { index: index as number, kind, ...(Number.isInteger(count) && count > 0 ? { exit: count } : {}) }
}

/** One value per coordinate and never running backwards, or it is not used at all. */
function parseTimes(value: unknown, pointCount: number): number[] | undefined {
  if (!Array.isArray(value) || value.length !== pointCount) return undefined
  let last = 0
  for (const v of value) {
    if (typeof v !== 'number' || !Number.isFinite(v) || v < last) return undefined
    last = v
  }
  return value as number[]
}
