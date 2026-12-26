export type LocationResult =
  | { ok: true; lon: number; lat: number; accuracyM: number }
  | { ok: false; message: string }

/**
 * Ask where the rider is, once. The browser shows its permission prompt on this
 * call, so only ever make it from a tap on "My location". Planning never
 * depends on the answer, so a refusal is a message rather than an error.
 */
export function locate(): Promise<LocationResult> {
  if (!('geolocation' in navigator)) {
    return Promise.resolve({ ok: false, message: 'This browser cannot share your location.' })
  }
  return new Promise((resolve) => {
    navigator.geolocation.getCurrentPosition(
      ({ coords }) =>
        resolve({ ok: true, lon: coords.longitude, lat: coords.latitude, accuracyM: coords.accuracy }),
      (err) => resolve({ ok: false, message: MESSAGES[err.code] ?? UNAVAILABLE }),
      { enableHighAccuracy: true, timeout: 15_000, maximumAge: 60_000 },
    )
  })
}

const UNAVAILABLE = 'Your location is not available right now. You can still tap the map.'
/** Keyed by GeolocationPositionError.code. */
const MESSAGES: Record<number, string> = {
  1: 'Location access is off for this site. You can still tap the map.',
  2: UNAVAILABLE,
  3: 'Finding your location took too long. Try again, or tap the map.',
}
