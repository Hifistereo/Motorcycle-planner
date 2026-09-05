import { expect, it } from 'vitest'
import { destination, lineLength } from '../src/analysis/geo'
import { analyseRoute } from '../src/analysis'
import { shapeMetrics } from '../src/generate/overlap'
import { evaluateRoute } from '../src/generate/evaluation'
it.each([200_000, 600_000])('compares baseline and new analysis for a fixed %i m loop', (distance) => {
  const coordinates = Array.from({ length: 6001 }, (_, i) => destination([24, 57], i * 360 / 6000, distance / (2 * Math.PI)))
  const route = { coordinates, distance: lineLength(coordinates), segments: [] }
  const baselineStart = performance.now()
  analyseRoute(route); shapeMetrics(coordinates)
  const baselineMs = performance.now() - baselineStart
  const currentStart = performance.now()
  const result = evaluateRoute(route)
  const currentMs = performance.now() - currentStart
  console.log('ANALYSIS BENCHMARK', JSON.stringify({ distance, baselineMs, currentMs }))
  expect(result.backtracking.totalM).toBe(0)
  expect(currentMs).toBeLessThan(2000)
})
