import { useEffect, useRef, useState } from 'react'
import { usePlanner } from '../state/store'
import { PHASES, requestsUsed, useElapsed } from './GenerationProgress'

/** Covers the planner while a loop search has nothing to show yet. */
export function PlanningOverlay() {
  const generation = usePlanner((s) => s.generation)
  const cancel = usePlanner((s) => s.dismissCandidates)
  const seconds = useElapsed(generation.startedAt)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => button.current?.focus({ preventScroll: true }), [])

  return (
    <div className="planning" role="dialog" aria-modal="true" aria-labelledby="planning-title" aria-describedby="planning-hint"
      onKeyDown={(e) => {
        if (e.key === 'Escape') cancel()
        // Cancel is all there is to reach; the planner behind is out of bounds.
        if (e.key === 'Tab') e.preventDefault()
      }}>
      <div className="planning__body">
        <svg className="planning__road" viewBox="0 0 160 90" aria-hidden="true">
          <path d="M10 78C60 78 34 44 74 44S96 12 150 12" />
          <path className="planning__dash" d="M10 78C60 78 34 44 74 44S96 12 150 12" />
        </svg>
        <h2 id="planning-title">Planning your route</h2>
        <p className="planning__phase" role="status">{PHASES[generation.phase ?? 'searching']}…</p>
        <div className="planning__track" aria-hidden="true"><span /></div>
        <p className="planning__facts">
          <strong>{seconds} s</strong> so far · {requestsUsed(generation.done)}
        </p>
        <p id="planning-hint" className="hint">
          This can take over a minute. The first suitable route is shown as soon as it is found.
        </p>
        <button type="button" ref={button} aria-label="Cancel generation" onClick={cancel}>Cancel</button>
      </div>
    </div>
  )
}

/** Quick answers come without a flash, also while points are being moved about. */
const SHOW_AFTER_MS = 450
const LONG_AFTER_MS = 6000

/** Over the map while an ordinary route is calculated. Taps go through it, so planning can go on. */
export function RoutingCard() {
  const routing = usePlanner((s) => s.routing)
  const waypoints = usePlanner((s) => s.waypoints)
  const criteria = usePlanner((s) => s.criteria)
  const [shown, setShown] = useState(false)
  const [long, setLong] = useState(false)

  // Every edit starts the wait again. Once on screen, the card stays until the route is there.
  useEffect(() => {
    if (!routing) { setShown(false); return }
    const timer = setTimeout(() => setShown(true), SHOW_AFTER_MS)
    return () => clearTimeout(timer)
  }, [routing, waypoints, criteria])
  useEffect(() => {
    setLong(false)
    if (!shown) return
    const timer = setTimeout(() => setLong(true), LONG_AFTER_MS)
    return () => clearTimeout(timer)
  }, [shown, waypoints, criteria])

  if (!routing || !shown) return null
  return (
    <div className="map-planning" role="status">
      <strong><span className="spinner" aria-hidden="true" />Planning route…</strong>
      {long && <span>Still calculating. Some routes take longer.</span>}
    </div>
  )
}
