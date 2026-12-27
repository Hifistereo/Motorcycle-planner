/** What a rider can take in at a glance: rounded, short, and never "NaN". */
export function shortDistance(metres: number): string {
  if (!Number.isFinite(metres)) return '—'
  if (metres < 1000) return `${Math.round(metres / 10) * 10} m`
  return `${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km`
}

export function clock(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return '—'
  const minutes = Math.round(seconds / 60)
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')} h`
}

/** Time of day. Always 24 hours: AM and PM do not fit at this size. */
export function arrival(now: number, seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '—'
  return new Date(now + seconds * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}

export const speedKmh = (metresPerSecond: number) => String(Math.round(Math.max(0, metresPerSecond) * 3.6))
