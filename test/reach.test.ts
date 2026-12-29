import { describe, expect, it } from 'vitest'
import { destination, haversine } from '../src/analysis/geo'
import { isTooFar, MAX_LEG_M, MAX_LOOP_M, maxLegM, reachOf, reachRing, routeWork } from '../src/routing/reach'
import type { Position } from '../src/types'

const RIGA: Position = [24.1052, 56.9496]
const point = ([lon, lat]: Position) => ({ lon, lat })
/** A line of legs of the given lengths in km, due south. */
const line = (...legs: number[]) => legs.reduce((points, km) =>
  [...points, point(destination([points.at(-1)!.lon, points.at(-1)!.lat], 180, km * 1000))], [point(RIGA)])

describe('what the public server can calculate', () => {
  // Measured against brouter.de; see reach.ts.
  it.each([[[278]], [[133, 97, 53]], [[103, 137, 146]], [[130, 130, 130]], [[101, 101, 101, 101]]])('allows legs of %j km', (legs) => {
    expect(routeWork(line(...legs))).toBeLessThanOrEqual(1)
  })
  it.each([[[352]], [[388]], [[278, 191]], [[150, 150, 150]], [[131, 131, 131, 131]]])('refuses legs of %j km', (legs) => {
    expect(routeWork(line(...legs))).toBeGreaterThan(1)
  })
  it('keeps the longest round trip within it', () => {
    const leg = MAX_LOOP_M * 0.78 / 3 / 1000
    expect(MAX_LOOP_M).toBe(500_000)
    expect(routeWork(line(leg, leg, leg))).toBeLessThanOrEqual(1)
  })
})

it('has no limit for another server, unless one is set', () => {
  expect(maxLegM({})).toBe(320_000)
  expect(maxLegM({ VITE_BROUTER_URL: 'https://brouter.de/brouter' })).toBe(320_000)
  expect(maxLegM({ VITE_BROUTER_URL: 'https://routing.example.org/brouter' })).toBe(Infinity)
  expect(maxLegM({ VITE_BROUTER_URL: 'https://routing.example.org/brouter', VITE_MAX_LEG_KM: '900' })).toBe(900_000)
})

it('draws the circle exactly where points start being refused', () => {
  expect(reachOf(line(), 1)!.radiusM).toBeCloseTo(MAX_LEG_M, 0)
  for (const others of [line(), line(120), line(100, 100)]) {
    for (const index of [0, others.length]) {
      const { center, radiusM } = reachOf(others, index)!
      const put = (m: number) => {
        const next = [...others]
        next.splice(index, 0, point(destination(center, 77, m)))
        return isTooFar(others, next)
      }
      expect(put(radiusM - 500)).toBe(false)
      expect(put(radiusM + 500)).toBe(true)
    }
  }
})

it('has no circle between two points, nor when nothing is left', () => {
  expect(reachOf(line(100), 1)).toBeUndefined()
  expect(reachOf(line(400), 2)).toBeUndefined()
})

it('lets a route that is too long be made shorter step by step', () => {
  expect(isTooFar(line(500), line(450))).toBe(false)
  expect(isTooFar(line(500), line(510))).toBe(true)
})

it('draws one whole circle across the date line', () => {
  const center: Position = [179.5, 65]
  const ring = reachRing({ center, radiusM: 300_000 })
  expect(ring[0]).toEqual(ring.at(-1))
  for (const [i, p] of ring.entries()) {
    expect(haversine(center, p)).toBeCloseTo(300_000, 0)
    if (i) expect(Math.abs(p[0] - ring[i - 1]![0])).toBeLessThan(5)
  }
})
