import { MAX_LOOP_M } from '../routing/reach'
import { usePlanner } from '../state/store'
import { DIRECTIONS } from '../state/plan'
import type { Direction } from '../types'
import { DIFFICULTY_LABELS } from '../criteria/schema'
import { describeSurface, unpavedRatio } from '../analysis/waytags'
import { GenerationProgress } from './GenerationProgress'
import { km } from './format'

export function GeneratePanel() {
  const targetKm = Math.min(usePlanner((s) => s.targetDistanceM), MAX_LOOP_M) / 1000
  const direction = usePlanner((s) => s.direction)
  const setLoopRequest = usePlanner((s) => s.setLoopRequest)
  const generation = usePlanner((s) => s.generation)
  const generate = usePlanner((s) => s.generate)
  const accept = usePlanner((s) => s.acceptCandidate)
  const dismiss = usePlanner((s) => s.dismissCandidates)
  const unpavedWanted = usePlanner((s) => s.criteria.unpaved)
  const hasStart = usePlanner((s) => s.waypoints.length > 0)
  const options = usePlanner((s) => s.roundTripOptions)
  const setOptions = usePlanner((s) => s.setRoundTripOptions)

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
          max={MAX_LOOP_M / 1000}
          step={10}
          value={targetKm}
          onChange={(e) => { const value = Number(e.target.value); dismiss(); setLoopRequest({ targetDistanceM: value * 1000 })
            if (options.maxOutAndBackM > value * 1000) setOptions({ maxOutAndBackM: value * 1000 }) }}
        />
      </label>

      <label className="field">
        <span className="field__label">Head out</span>
        <select value={direction} onChange={(e) => { dismiss(); setLoopRequest({ direction: e.target.value as Direction }) }}>
          {DIRECTIONS.map((d) => (
            <option key={d} value={d}>
              {d === 'any' ? 'Any direction' : d}
            </option>
          ))}
        </select>
      </label>

      <label className="field">
        <span><input type="checkbox" checked={options.allowOutAndBack}
          onChange={(e) => setOptions({ allowOutAndBack: e.target.checked })} /> Allow out-and-back sections</span>
      </label>
      {options.allowOutAndBack && <label className="field">
        <span className="field__label">Maximum total out-and-back distance (km)</span>
        <input type="number" min={0} max={targetKm} step={0.1} value={options.maxOutAndBackM / 1000}
          onChange={(e) => setOptions({ maxOutAndBackM: Math.min(targetKm * 1000, Math.max(0, Number(e.target.value) * 1000)) })} />
        <span className="hint">Both directions count: 2.5 km out + 2.5 km back = 5 km. Roads shared within 1.5 km of the start are not counted.</span>
      </label>}
      <button
        type="button"
        id="generate-round-trip"
        className="primary"
        disabled={!hasStart || generation.running}
        onClick={() => void generate({ targetDistanceM: targetKm * 1000, direction })}
      >
        {generation.running ? 'Generating…' : 'Generate round trip'}
      </button>

      {!hasStart && <p className="hint">Tap the map to set where the loop starts.</p>}

      <div id="round-trip-results" tabIndex={-1} aria-label="Suggested routes" role="group">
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
                      {km(c.backtracking.totalM)} out-and-back (estimated) ·{' '}
                      {c.distanceDeviation >= 0 ? '+' : ''}{Math.round(c.distanceDeviation * 100)}% from target
                      {describeSurface(c.analysis.tags) && ` · ${describeSurface(c.analysis.tags)}`}
                    </span>
                    {unpavedRatio(c.analysis.tags) * 100 > unpavedWanted + 10 && (
                      <span className="warn">More unpaved road than you asked for</span>
                    )}
                    {Math.abs(c.distanceDeviation) > 0.15 && <span className="warn">Outside ±15% of target distance</span>}
                  </div>
                  <button type="button" disabled={!c.withinOutAndBackLimit} onClick={() => accept(c.id)}>
                    Use
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className="link" onClick={dismiss}>
              Discard suggestions
            </button>
            {/* Last, so that nothing moves under a finger when the search ends. */}
            {generation.running && <GenerationProgress generation={generation} />}
          </>
        )}
      </div>
    </section>
  )
}
