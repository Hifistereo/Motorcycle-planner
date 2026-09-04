import { usePlanner } from '../state/store'
import { defaultWaypointName } from '../io/gpx'

export function WaypointList() {
  const waypoints = usePlanner((s) => s.waypoints)
  const removeWaypoint = usePlanner((s) => s.removeWaypoint)
  const reorderWaypoints = usePlanner((s) => s.reorderWaypoints)
  const clearWaypoints = usePlanner((s) => s.clearWaypoints)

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
        {waypoints.map((w, i) => (
          <li key={w.id}>
            <span className="waypoints__name">
              {w.name ?? defaultWaypointName(i, waypoints.length)}
            </span>
            <span className="waypoints__coords">
              {w.lat.toFixed(4)}, {w.lon.toFixed(4)}
            </span>
            <span className="waypoints__actions">
              <button
                type="button"
                aria-label="Move up"
                disabled={i === 0}
                onClick={() => reorderWaypoints(i, i - 1)}
              >
                ↑
              </button>
              <button
                type="button"
                aria-label="Move down"
                disabled={i === waypoints.length - 1}
                onClick={() => reorderWaypoints(i, i + 1)}
              >
                ↓
              </button>
              <button type="button" aria-label="Remove" onClick={() => removeWaypoint(w.id)}>
                ✕
              </button>
            </span>
          </li>
        ))}
      </ol>
      <p className="hint">
        Drag a marker to move it, drag the route line to add a via point, right-click a
        marker to remove it.
      </p>
    </section>
  )
}
