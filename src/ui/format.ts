/** Number and unit formatting for the panels. Every value the UI shows goes
 * through here, so a route with missing or nonsensical figures degrades to a
 * dash rather than rendering "NaN" at the rider. */

const DASH = '—'

export const km = (distanceM: number) =>
  Number.isFinite(distanceM) ? `${(distanceM / 1000).toFixed(distanceM < 10_000 ? 1 : 0)} km` : DASH

export function duration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return DASH
  // Round to whole minutes *before* splitting into hours, otherwise 59.5-60
  // minutes rounds to a 60 that never carries: 3599 s rendered as "60 m", and
  // 7199 s as "1 h 60 m".
  const totalMinutes = Math.round(seconds / 60)
  const h = Math.floor(totalMinutes / 60)
  const m = totalMinutes % 60
  return h ? `${h} h ${String(m).padStart(2, '0')} m` : `${m} m`
}

export const percent = (ratio: number) =>
  Number.isFinite(ratio) ? `${Math.round(ratio * 100)}%` : DASH

export const metres = (v: number) => (Number.isFinite(v) ? `${Math.round(v)} m` : DASH)

/** Twistiness is a 0-100 composite; showing the scale stops it reading as a percentage. */
export const twistiness = (score: number) => (Number.isFinite(score) ? `${score}/100` : DASH)

/** Filename-safe slug for a route name, used by the GPX and GeoJSON exports. */
export const slug = (name: string) => (name.trim() || 'route').replace(/\W+/g, '-')
