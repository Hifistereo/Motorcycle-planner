import { useState } from 'react'
import { locate } from '../map/location'

interface MapActionsProps {
  canFitRoute: boolean
  onFitRoute: () => void
  canClear: boolean
  onClear: () => void
  onLocated: (lon: number, lat: number) => void
}

export function MapActions({ canFitRoute, onFitRoute, canClear, onClear, onLocated }: MapActionsProps) {
  const [locating, setLocating] = useState(false)
  const [message, setMessage] = useState<string>()

  const findMe = async () => {
    setLocating(true)
    setMessage(undefined)
    const result = await locate()
    setLocating(false)
    if (result.ok) onLocated(result.lon, result.lat)
    else setMessage(result.message)
  }

  return (
    <div className="map-actions">
      <button type="button" disabled={locating} onClick={() => void findMe()}>
        {locating ? 'Locating…' : 'My location'}
      </button>
      <button type="button" disabled={!canFitRoute} onClick={onFitRoute}>
        Fit route
      </button>
      <button type="button" aria-label="Clear route" disabled={!canClear} onClick={onClear}>
        Clear
      </button>
      {message && (
        <p className="map-actions__message" role="status">
          {message}
        </p>
      )}
    </div>
  )
}
