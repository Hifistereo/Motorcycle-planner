import { km } from './format'

interface MapStatusProps {
  distanceM: number | undefined
  routing: boolean
  error: string | undefined
  onOpenPanel: () => void
  onRetry: () => void
  /** Missing while there is no finished route to ride. */
  onRide?: (() => void) | undefined
}

/** What a phone shows over the map while the planning panel is closed. */
export function MapStatus({ distanceM, routing, error, onOpenPanel, onRetry, onRide }: MapStatusProps) {
  return (
    <div className="map-status">
      <button type="button" className="map-status__open" onClick={onOpenPanel}>
        Show panel
      </button>
      <span className="map-status__text" role="status">
        {routing ? 'Calculating route…' : !error && distanceM !== undefined ? km(distanceM) : ''}
      </span>
      {onRide && (
        <button type="button" className="map-status__ride" onClick={onRide}>
          Start ride
        </button>
      )}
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
