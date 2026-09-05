import { describe, expect, it } from 'vitest'
import { curvatureMetrics } from '../src/analysis/curvature'
import { lineLength, resample } from '../src/analysis/geo'
import { switchbackLine, windingLine } from './fixtures/brouter'
import type { Position } from '../src/types'

const pass = switchbackLine([11, 47], 20, 400, 600)
const rolling = windingLine([11.0, 47.0], 0.25, 12, 0.01, 400)
const straight: Position[] = [
  [11.0, 47.0],
  [11.4, 47.0],
]

describe('curvature', () => {
  it('is invariant to how densely the polyline is digitised', () => {
    // The whole reason for resampling: the same road traced at four times the
    // vertex density must not read as four times as curvy.
    const sparse = curvatureMetrics(resample(pass, 40))
    const dense = curvatureMetrics(resample(pass, 10))

    expect(Math.abs(dense.length - sparse.length) / sparse.length).toBeLessThan(0.05)
    expect(Math.abs(dense.twistiness - sparse.twistiness)).toBeLessThanOrEqual(4)
    expect(
      Math.abs(dense.turnDegPerKm - sparse.turnDegPerKm) / sparse.turnDegPerKm,
    ).toBeLessThan(0.15)
  })

  it('separates a switchback pass, a rolling road and a straight', () => {
    const a = curvatureMetrics(pass)
    const b = curvatureMetrics(rolling)
    const c = curvatureMetrics(straight)

    expect(a.twistiness).toBeGreaterThan(b.twistiness)
    expect(b.twistiness).toBeGreaterThan(c.twistiness)
    expect(a.turnDegPerKm).toBeGreaterThan(250)
    expect(a.hairpinsPerKm).toBeGreaterThan(1)
    expect(c.turnDegPerKm).toBe(0)
  })

  it('measures a two-point straight instead of discarding it', () => {
    // A straight route legitimately arrives as two coordinates; an early
    // length guard used to throw all of its metrics away.
    const m = curvatureMetrics(straight)
    expect(m.length).toBeGreaterThan(30_000)
    expect(m.straightRatio).toBeGreaterThan(0.9)
    expect(m.longestStraight).toBeGreaterThan(lineLength(straight) * 0.9)
    expect(m.twistiness).toBe(0)
  })

  it('reads a long sweeping curve as turning, not as corners', () => {
    // A 90 degree turn spread over 3 km is a sweep, not a corner. A per-step
    // noise floor used to discard it entirely.
    const arc: Position[] = []
    for (let i = 0; i <= 90; i++) {
      const a = (i * Math.PI) / 180
      arc.push([11 + 0.02 * Math.sin(a), 47 + 0.02 * (1 - Math.cos(a))])
    }
    const m = curvatureMetrics(arc)
    expect(m.turnDegPerKm).toBeGreaterThan(20)
    expect(m.cornersPerKm).toBe(0)
  })

  it('returns zeroed metrics for a degenerate line', () => {
    expect(curvatureMetrics([[11, 47]]).twistiness).toBe(0)
    expect(curvatureMetrics([]).length).toBe(0)
  })
})
