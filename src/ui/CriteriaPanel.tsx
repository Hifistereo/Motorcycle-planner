import { useState } from 'react'
import { PRESETS } from '../criteria/presets'
import { DIFFICULTY_LABELS, toDifficultyLevel, toTrackGrade } from '../criteria/schema'
import { usePlanner } from '../state/store'
import { Check, Slider } from './controls'

/**
 * The first screen shows four sliders and three switches. Everything finer —
 * track grade, ferries — sits behind Advanced: fifteen raw routing toggles up
 * front is what makes a planner unpleasant to use.
 */
export function CriteriaPanel() {
  const criteria = usePlanner((s) => s.criteria)
  const presetId = usePlanner((s) => s.presetId)
  const setCriteria = usePlanner((s) => s.setCriteria)
  const applyPreset = usePlanner((s) => s.applyPreset)
  const [advanced, setAdvanced] = useState(false)

  return (
    <section className="panel">
      <h2>Route style</h2>

      <div className="presets">
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            title={p.blurb}
            className={presetId === p.id ? 'chip chip--active' : 'chip'}
            onClick={() => applyPreset(p.id)}
          >
            {p.name}
          </button>
        ))}
      </div>

      <Slider
        label="Curviness"
        low="Fast"
        high="Curvy"
        value={criteria.curviness}
        onChange={(curviness) => setCriteria({ curviness })}
      />
      <Slider
        label="Road size"
        low="Main roads"
        high="Small roads"
        value={criteria.smallRoads}
        onChange={(smallRoads) => setCriteria({ smallRoads })}
      />
      <Slider
        label="Surface"
        low="Paved"
        high="Adventure"
        value={criteria.unpaved}
        onChange={(unpaved) => setCriteria({ unpaved })}
      />

      <Slider
        label="Difficulty"
        low="Easy"
        high="Technical"
        min={1}
        max={5}
        step={1}
        value={criteria.difficulty}
        display={DIFFICULTY_LABELS[criteria.difficulty]}
        onChange={(v) => setCriteria({ difficulty: toDifficultyLevel(v) })}
      />

      <div className="checks">
        <Check
          label="Avoid motorways"
          checked={criteria.avoidMotorways}
          onChange={(avoidMotorways) => setCriteria({ avoidMotorways })}
        />
        <Check
          label="Avoid toll roads"
          checked={criteria.avoidTolls}
          onChange={(avoidTolls) => setCriteria({ avoidTolls })}
        />
        <Check
          label="Avoid towns"
          checked={criteria.avoidUrban}
          onChange={(avoidUrban) => setCriteria({ avoidUrban })}
        />
      </div>

      <button type="button" className="disclosure" onClick={() => setAdvanced((v) => !v)}>
        {advanced ? 'Advanced ▴' : 'Advanced ▾'}
      </button>

      {advanced && (
        <div className="advanced">
          <Check
            label="Avoid ferries"
            checked={criteria.avoidFerries}
            onChange={(avoidFerries) => setCriteria({ avoidFerries })}
          />
          <label className="field">
            <span className="field__label">
              Max track grade
              <em>
                {criteria.maxTrackGrade
                  ? `grade ${criteria.maxTrackGrade}`
                  : 'follow difficulty'}
              </em>
            </span>
            <select
              value={criteria.maxTrackGrade ?? ''}
              onChange={(e) =>
                setCriteria({
                  maxTrackGrade: e.target.value
                    ? toTrackGrade(Number(e.target.value))
                    : undefined,
                })
              }
            >
              <option value="">Follow difficulty</option>
              {[1, 2, 3, 4, 5].map((g) => (
                <option key={g} value={g}>
                  grade {g} and easier
                </option>
              ))}
            </select>
          </label>
          <p className="hint">
            A hard limit on tracks that carry a grade in OpenStreetMap — a rougher one is
            never used, however good the rest of the route looks. Ungraded tracks are
            filtered by the Surface slider instead.
          </p>
        </div>
      )}
    </section>
  )
}

