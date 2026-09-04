/**
 * The two form controls the panels share. Each panel used to carry its own
 * copy of the label/range/end-caps markup, which is how the difficulty and
 * target-distance sliders drifted out of step with the criteria ones.
 */

export function Slider(props: {
  label: string
  value: number
  onChange: (v: number) => void
  /** Shown against the label; defaults to the raw value. */
  display?: string
  /** End caps under the track. Omit both for a slider that needs no scale. */
  low?: string
  high?: string
  min?: number
  max?: number
  step?: number
}) {
  const { min = 0, max = 100, step = 5 } = props
  return (
    <label className="field">
      <span className="field__label">
        {props.label}
        <em>{props.display ?? props.value}</em>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
      {(props.low ?? props.high) !== undefined && (
        <span className="field__ends">
          <span>{props.low}</span>
          <span>{props.high}</span>
        </span>
      )}
    </label>
  )
}

export function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="check">
      <input
        type="checkbox"
        checked={props.checked}
        onChange={(e) => props.onChange(e.target.checked)}
      />
      <span>{props.label}</span>
    </label>
  )
}
