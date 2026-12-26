import { km } from './format'

interface MapStatusProps {
  distanceM: number | undefined
  routing: boolean
  error: string | undefined
  onOpenPanel: () => void
  onRetry: () => void
}

/** What a phone shows over the map while the planning panel is closed. */
export function MapStatus({ distanceM, routing, error, onOpenPanel, onRetry }: MapStatusProps) {
  return (
    <div className="map-status">
      <button type="button" className="map-status__open" onClick={onOpenPanel}>
        Open planner
      </button>
      <span className="map-status__text" role="status">
        {routing ? 'Calculating route…' : !error && distanceM !== undefined ? km(distanceM) : ''}
      </span>
      {error && !routing && (
        <div className="map-status__error" role="alert">
          <span>{error}</span>
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}
    </div>
  )
}
