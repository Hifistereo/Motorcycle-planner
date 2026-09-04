export const km = (metres: number) => `${(metres / 1000).toFixed(metres < 10_000 ? 1 : 0)} km`

export function duration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '—'
  const h = Math.floor(seconds / 3600)
  const m = Math.round((seconds % 3600) / 60)
  return h ? `${h} h ${String(m).padStart(2, '0')} m` : `${m} m`
}

export const percent = (ratio: number) => `${Math.round(ratio * 100)}%`
export const metres = (v: number) => `${Math.round(v)} m`
