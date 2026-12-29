import { useId } from 'react'
import { nextAction, type NextAction } from '../state/nextAction'
import { MAX_LEG_M } from '../routing/reach'
import { useRide } from '../state/ride'
import { usePlanner } from '../state/store'
import { duration, km } from './format'

interface ActionBarProps {
  /**
   * `bottom`: a row of its own under the map and panel on phones.
   * `sidebar`: pinned above the scrolling panel. `floating`: over the map while
   * the panel of a large screen is closed.
   */
  placement: 'bottom' | 'sidebar' | 'floating'
  panelOpen: boolean
  onTogglePanel: () => void
  /** Bring the suggested loops into view. */
  onShowResults: () => void
}

const LABELS: Record<Exclude<NextAction, 'choose'>, string> = {
  destination: 'Add a destination',
  planning: 'Planning route…',
  start: 'Start navigation',
  retry: 'Retry route calculation',
}

/** The next step of planning, always in the same place whatever the panel shows. */
export function ActionBar({ placement, panelOpen, onTogglePanel, onShowResults }: ActionBarProps) {
  const action = usePlanner(nextAction)
  const error = usePlanner((s) => s.error)
  const count = usePlanner((s) => s.generation.candidates.length)
  const searching = usePlanner((s) => s.generation.running)
  const stops = usePlanner((s) => s.waypoints.length)
  const route = usePlanner((s) => s.route)
  const detailId = useId()

  const label = action === 'choose' ? `Choose route (${count})` : LABELS[action]
  const detail = {
    destination: stops ? MAX_LEG_M === Infinity ? 'Tap the map to place it' : `Tap the map, up to ${MAX_LEG_M / 1000} km away` : 'Tap the map: start, then finish',
    planning: undefined,
    choose: searching ? 'Still searching for more' : undefined,
    // "21 min": beside kilometres, "21 m" would read as metres.
    start: route && [km(route.distance), route.duration === undefined ? '' : duration(route.duration).replace(/m$/, 'min')].filter(Boolean).join(' · '),
    retry: undefined,
  }[action]
  const onClick = {
    // The open panel leaves a phone only part of the map to tap on.
    destination: placement === 'bottom' && panelOpen ? onTogglePanel : undefined,
    planning: undefined,
    choose: onShowResults,
    start: () => useRide.getState().prepare(),
    retry: () => usePlanner.getState().recalculate(),
  }[action]

  return (
    <div className={`action-bar action-bar--${placement}`} role="group" aria-label="Next step">
      {action === 'retry' && error && <p className="action-bar__error" role="alert">{error}</p>}
      {placement !== 'sidebar' && (
        <button type="button" className="action-bar__panel" aria-expanded={panelOpen} onClick={onTogglePanel}>
          {panelOpen ? 'Hide panel' : 'Show panel'}
        </button>
      )}
      <button
        type="button"
        className={`action-bar__main action-bar__main--${action}`}
        data-action={action}
        aria-label={label}
        aria-describedby={detail ? detailId : undefined}
        // Not `disabled`, which would drop the keyboard focus each time a route is calculated.
        aria-disabled={!onClick}
        onClick={onClick}
      >
        <strong>{action === 'planning' && <span className="spinner" aria-hidden="true" />}{label}</strong>
        {detail && <span id={detailId}>{detail}</span>}
      </button>
    </div>
  )
}
