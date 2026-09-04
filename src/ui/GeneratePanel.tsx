import { useState } from 'react'
import { usePlanner } from '../state/store'
import type { Direction } from '../types'
import { DIFFICULTY_LABELS } from '../criteria/schema'
import { km, percent } from './format'

const DIRECTIONS: Direction[] = ['any', 'N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']

export function GeneratePanel() {
  const [targetKm, setTargetKm] = useState(200)
  const [direction, setDirection] = useState<Direction>('any')
  const generation = usePlanner((s) => s.generation)
  const generate = usePlanner((s) => s.generate)
  const accept = usePlanner((s) => s.acceptCandidate)
  const dismiss = usePlanner((s) => s.dismissCandidates)
  const hasStart = usePlanner((s) => s.waypoints.length > 0)

  return (
    <section className="panel">
      <h2>Round trip</h2>

      <label className="field">
        <span className="field__label">
          Target distance
          <em>{targetKm} km</em>
        </span>
        <input
          type="range"
          min={30}
          max={600}
          step={10}
          value={targetKm}
          onChange={(e) => setTargetKm(Number(e.target.value))}
        />
      </label>

      <label className="field">
        <span className="field__label">Head out</span>
        <select value={direction} onChange={(e) => setDirection(e.target.value as Direction)}>
          {DIRECTIONS.map((d) => (
            <option key={d} value={d}>
              {d === 'any' ? 'Any direction' : d}
            </option>
          ))}
        </select>
      </label>

      <button
        type="button"
        className="primary"
        disabled={!hasStart || generation.running}
        onClick={() => void generate({ targetDistanceM: targetKm * 1000, direction })}
      >
        {generation.running ? 'Generating…' : 'Generate round trip'}
      </button>

      {!hasStart && <p className="hint">Click the map to set where the loop starts.</p>}

      {generation.running && (
        <p className="hint">
          Routing candidate {generation.done} of {generation.total || '…'}. Each one is a
          separate request to the routing server, so this takes a moment.
        </p>
      )}

      {generation.error && <p className="warn">{generation.error}</p>}

      {generation.candidates.length > 0 && (
        <>
          <ul className="candidates">
            {generation.candidates.map((c, i) => (
              <li key={c.id}>
                <span className={`candidates__swatch candidates__swatch--${i}`} />
                <div className="candidates__body">
                  <strong>
                    {km(c.analysis.distance)} · {c.skeleton}
                  </strong>
                  <span>
                    twistiness {c.analysis.curvature.twistiness} ·{' '}
                    {DIFFICULTY_LABELS[c.analysis.difficulty.level]} ·{' '}
                    {percent(c.shape.overlapRatio)} retraced
                  </span>
                </div>
                <button type="button" onClick={() => accept(c.id)}>
                  Use
                </button>
              </li>
            ))}
          </ul>
          <button type="button" className="link" onClick={dismiss}>
            Discard suggestions
          </button>
        </>
      )}
    </section>
  )
}
