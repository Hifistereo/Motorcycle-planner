import { useRide } from '../../state/ride'
import { usePlanner } from '../../state/store'
import { isShaping } from '../../types'
import { shortDistance } from './figures'
import './ride.css'

/** Shown before riding, while there is still time to read. */
export function RideSetup() {
  const quality = useRide((s) => s.quality)
  const voice = useRide((s) => s.voice)
  const muted = useRide((s) => s.muted)
  const route = usePlanner((s) => s.route)
  const waypoints = usePlanner((s) => s.waypoints)
  const { testVoice, setMuted, start, cancel } = useRide.getState()
  if (!route) return null
  const stops = waypoints.slice(1, -1).filter((w) => !isShaping(w)).length

  return (
    <div className="ride-dialog" role="dialog" aria-modal="true" aria-labelledby="ride-setup-title">
      <div className="ride-dialog__body">
        <h2 id="ride-setup-title">Start ride</h2>
        <p>{shortDistance(route.distance)}{stops ? `, ${stops} ${stops === 1 ? 'stop' : 'stops'} on the way` : ''}.</p>
        <ul>
          <li>Keep this page open and the phone unlocked in its mount. Directions stop when you switch apps or lock the screen.</li>
          <li>Closed roads and speed limits are not known. Road signs come first.</li>
          <li>If you leave the route, your position is sent to the routing server to find a road back.</li>
        </ul>
        {quality === 'none' && (
          <p className="warn" role="alert">The server sent no turn directions for this route. You will only see the line on the map.</p>
        )}
        {quality === 'partial' && (
          <p className="warn" role="alert">Some turn directions could not be read. Check the line on the map as well.</p>
        )}
        <div className="row">
          <button type="button" onClick={testVoice}>Test voice</button>
          <button type="button" aria-pressed={!muted} onClick={() => setMuted(!muted)}>{muted ? 'Voice is off' : 'Voice is on'}</button>
        </div>
        <p role="status" className={voice === 'unavailable' ? 'warn' : 'hint'}>
          {voice === 'working' ? 'The phone is speaking. If you hear nothing, check the volume and the headset.'
            : voice === 'unavailable' ? 'Voice directions do not work in this browser. All directions are shown on the screen.'
            : muted ? 'Directions are only shown on the screen.' : 'Voice directions are in English.'}
        </p>
        <button type="button" className="primary ride-dialog__go" onClick={start}>Start</button>
        <button type="button" onClick={cancel}>Not now</button>
      </div>
    </div>
  )
}

/** The page was closed or thrown away by the phone in the middle of a ride. */
export function RideFound() {
  const found = useRide((s) => s.found)
  const { resumeFound, discardFound } = useRide.getState()
  if (!found) return null
  return (
    <div className="ride-dialog" role="dialog" aria-modal="true" aria-labelledby="ride-found-title">
      <div className="ride-dialog__body">
        <h2 id="ride-found-title">You have an unfinished ride</h2>
        <p>
          {shortDistance(found.progressM)} of {shortDistance(found.totalM)} done, last active{' '}
          {new Date(found.savedAt).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}.
          It goes on along the same route.
        </p>
        <button type="button" className="primary ride-dialog__go" onClick={resumeFound}>Resume ride</button>
        <button type="button" onClick={discardFound}>Discard it</button>
      </div>
    </div>
  )
}
