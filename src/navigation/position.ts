import type { RawFix } from './fixes'

export type PositionProblem = 'denied' | 'unavailable' | 'unsupported'

/**
 * Follow the rider until the returned function is called. Problems other than a
 * refusal pass, so the watch stays on through them.
 */
export function watchRider(onFix: (fix: RawFix) => void, onProblem: (problem: PositionProblem) => void): () => void {
  if (!('geolocation' in navigator)) {
    onProblem('unsupported')
    return () => undefined
  }
  const id = navigator.geolocation.watchPosition(
    ({ coords, timestamp }) => onFix({
      lon: coords.longitude, lat: coords.latitude, accuracy: coords.accuracy,
      speed: coords.speed, heading: coords.heading,
      // Some phones count this from when they were switched on.
      time: Math.abs(timestamp - Date.now()) < 60_000 ? timestamp : Date.now(),
    }),
    (err) => onProblem(err.code === 1 ? 'denied' : 'unavailable'),
    // Nothing older than the last second: an old position is a wrong one at speed.
    { enableHighAccuracy: true, maximumAge: 1000, timeout: 20_000 },
  )
  return () => navigator.geolocation.clearWatch(id)
}
