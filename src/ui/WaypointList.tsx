import { usePlanner } from '../state/store'
import { defaultWaypointName } from '../io/gpx'
import { isShaping } from '../types'

export function WaypointList() {
  const waypoints = usePlanner((s) => s.waypoints)
  const removeWaypoint = usePlanner((s) => s.removeWaypoint)
  const reorderWaypoints = usePlanner((s) => s.reorderWaypoints)
  const clearWaypoints = usePlanner((s) => s.clearWaypoints)
  const startInsert = usePlanner((s) => s.startInsert)
  const setWaypointRole = usePlanner((s) => s.setWaypointRole)

  if (!waypoints.length) return null

  return (
    <section className="panel">
      <h2>
        Waypoints
        <button type="button" className="link" onClick={clearWaypoints}>
          Clear
        </button>
      </h2>
      <ol className="waypoints">
        {waypoints.map((w, i) => {
          const name = w.name ?? defaultWaypointName(i, waypoints.length)
          return <li key={w.id}>
            <span className="waypoints__name">{name}</span>
            <span className="waypoints__coords">
              {w.lat.toFixed(4)}, {w.lon.toFixed(4)}
            </span>
            <span className="waypoints__actions">
              <button
                type="button"
                aria-label={`Move ${name} up`}
                disabled={i === 0}
                onClick={() => reorderWaypoints(i, i - 1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label={`Move ${name} down`}
                disabled={i === waypoints.length - 1}
                onClick={() => reorderWaypoints(i, i + 1)}
              >
                ↓
              </button>
              <button type="button" aria-label={`Remove ${name}`} onClick={() => removeWaypoint(w.id)}>
                ✕
              </button>
            </span>
            {i > 0 && i < waypoints.length - 1 && (
              <label className="waypoints__role">
                <span>On a ride</span>
                <select
                  aria-label={`${name} on a ride`}
                  value={isShaping(w) ? 'shaping' : 'stop'}
                  onChange={(e) => setWaypointRole(w.id, e.target.value === 'shaping' ? 'shaping' : 'stop')}
                >
                  <option value="stop">Stop: must be visited</option>
                  <option value="shaping">Shaping point: may be passed by</option>
                </select>
              </label>
            )}
            {i < waypoints.length - 1 && (
              <button
                type="button"
                className="link waypoints__insert"
                aria-label={`Add a stop after ${name}`}
                onClick={() => startInsert(i + 1)}
              >
                + Add stop here
              </button>
            )}
          </li>
        })}
      </ol>
      <p className="hint">
        Drag a marker to move it and use ✕ to remove one. With a mouse you can also drag
        the route line to add a stop, or right-click a marker to remove it.
      </p>
    </section>
  )
}
