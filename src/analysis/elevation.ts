import type { Position } from '../types'
import { cumulativeDistances, resample } from './geo'

export interface ElevationMetrics {
  /** True when the geometry carried elevation at all. */
  available: boolean
  ascent: number
  descent: number
  minElevation: number
  maxElevation: number
  ascentPerKm: number
  /** Steepest sustained gradient over ~100 m, as a fraction (0.08 = 8%). */
  maxGradient: number
  /** Mean absolute gradient, as a fraction. */
  avgGradient: number
}

const EMPTY: ElevationMetrics = {
  available: false,
  ascent: 0,
  descent: 0,
  minElevation: 0,
  maxElevation: 0,
  ascentPerKm: 0,
  maxGradient: 0,
  avgGradient: 0,
}

/**
 * SRTM-derived elevation is noisy at the metre scale, so gradients are measured
 * over ~100 m windows and small wobbles are filtered out of the ascent total.
 */
const GRADIENT_WINDOW_M = 100
const ASCENT_NOISE_M = 2
/** Resampled points spanning one gradient window. */
const SAMPLES_PER_WINDOW = 5
const SAMPLE_SPACING_M = GRADIENT_WINDOW_M / SAMPLES_PER_WINDOW

export function elevationMetrics(coords: Position[]): ElevationMetrics {
  if (coords.length < 2 || coords.some((c) => c[2] === undefined)) return { ...EMPTY }

  const line = resample(coords, SAMPLE_SPACING_M)
  const elevations = line.map((c) => c[2] as number)

  let ascent = 0
  let descent = 0
  let anchor = elevations[0]!
  // Accumulated in the same pass rather than by spreading the array into
  // Math.min/Math.max: resampled at 20 m, a 600 km route is 30 000 arguments
  // and a long imported track is enough to overflow the call stack.
  let minElevation = anchor
  let maxElevation = anchor
  for (const e of elevations) {
    if (e < minElevation) minElevation = e
    if (e > maxElevation) maxElevation = e
    const delta = e - anchor
    if (delta > ASCENT_NOISE_M) {
      ascent += delta
      anchor = e
    } else if (delta < -ASCENT_NOISE_M) {
      descent -= delta
      anchor = e
    }
  }

  // This used to be written out as GRADIENT_WINDOW_M / (GRADIENT_WINDOW_M / 5),
  // which is 5 whatever the window is — so changing the window changed the
  // sample spacing and left the gradient window silently at its old length.
  const step = SAMPLES_PER_WINDOW
  // Gradient is rise over distance *travelled*, not over the straight line
  // between the window's ends. On a hairpin those differ by a factor of five,
  // and dividing by the crow-flies distance reported the Stelvio Pass as an
  // 83% climb.
  const cum = cumulativeDistances(line)
  let maxGradient = 0
  let gradientSum = 0
  let gradientCount = 0
  for (let i = 0; i + step < line.length; i++) {
    const run = cum[i + step]! - cum[i]!
    if (run < 1) continue
    const grade = Math.abs(elevations[i + step]! - elevations[i]!) / run
    maxGradient = Math.max(maxGradient, grade)
    gradientSum += grade
    gradientCount++
  }
  const length = cum[cum.length - 1]!

  const km = Math.max(length / 1000, 1e-6)
  return {
    available: true,
    ascent: Math.round(ascent),
    descent: Math.round(descent),
    minElevation: Math.round(minElevation),
    maxElevation: Math.round(maxElevation),
    ascentPerKm: ascent / km,
    maxGradient,
    avgGradient: gradientCount ? gradientSum / gradientCount : 0,
  }
}
