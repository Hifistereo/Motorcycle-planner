/**
 * Generic numeric helpers, deliberately outside `analysis/` so that routing and
 * criteria can use them without depending on the analysis layer.
 */

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Map v from [lo, hi] into [0, 1], clamped. */
export const normalise = (v: number, lo: number, hi: number) =>
  hi === lo ? 0 : clamp((v - lo) / (hi - lo), 0, 1)

export const toRad = (deg: number) => (deg * Math.PI) / 180
export const toDeg = (rad: number) => (rad * 180) / Math.PI

/** Wrap an angle into [0, 360). */
export const wrap360 = (deg: number) => ((deg % 360) + 360) % 360
