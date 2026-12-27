import type { PlacedTurn } from '../../navigation/guidance'
import type { TurnKind } from '../../navigation/turns'

/** Drawn turning right; turns to the left are the same picture mirrored. */
const SHAPES = {
  straight: 'M32 58V10M16 25 32 9l16 16',
  keep: 'M24 58V40C24 28 40 30 40 12M27 23 40 9l13 14',
  slight: 'M20 58V40L46 16M27 13h21v21',
  square: 'M16 58V28h32M37 14l14 14-14 14',
  sharp: 'M16 58V12l30 32M48 22v24H25',
}
const SHAPE_OF: Partial<Record<TurnKind, keyof typeof SHAPES>> = {
  'keep-left': 'keep', 'keep-right': 'keep', 'exit-left': 'slight', 'exit-right': 'slight',
  'slight-left': 'slight', 'slight-right': 'slight', left: 'square', right: 'square', 'sharp-left': 'sharp', 'sharp-right': 'sharp',
}

export function TurnIcon({ turn: { kind, exit } }: { turn: Pick<PlacedTurn, 'kind' | 'exit'> }) {
  return (
    <svg className="turn-icon" viewBox="0 0 64 64" aria-hidden="true" data-kind={kind}>
      <g fill="none" stroke="currentColor" strokeWidth="8" strokeLinecap="round" strokeLinejoin="round">
        {kind === 'u-turn' ? (
          <path d="M44 58V24a13 13 0 0 0-26 0v22M7 36l11 11 11-11" />
        ) : kind === 'roundabout' ? (
          <circle cx="32" cy="30" r="22" strokeWidth="7" />
        ) : (
          <path d={SHAPES[SHAPE_OF[kind] ?? 'straight']} transform={kind.endsWith('left') ? 'matrix(-1 0 0 1 64 0)' : undefined} />
        )}
      </g>
      {kind === 'roundabout' && (
        <text x="32" y="40" textAnchor="middle" fontSize="28" fontWeight="800" fill="currentColor">{exit ?? '↻'}</text>
      )}
    </svg>
  )
}
