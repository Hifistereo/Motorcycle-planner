import { expect, it } from 'vitest'
import { legIndexAt } from '../src/map/legIndex'
import { destination } from '../src/analysis/geo'
import type { Position } from '../src/types'

const wp = (p: Position, id: number) => ({ id: String(id), lon: p[0], lat: p[1] })
const loop: Position[] = Array.from({ length: 401 }, (_, i) => destination([24, 57], i * 0.9, 15_000))

it('inserts into the grabbed leg of a closed loop', () => {
  const waypoints = [0, 130, 270, 400].map((i) => wp(loop[i]!, i))
  expect([5, 60, 200, 350, 395].map((i) => legIndexAt(loop, waypoints, loop[i]!))).toEqual([1, 1, 2, 3, 3])
})
it('orders vias correctly where the route passes the same place twice', () => {
  const out: Position[] = Array.from({ length: 50 }, (_, i) => [24 + i * 0.01, 57])
  const line = [...out, ...[...out].reverse()]
  const waypoints = [line[0]!, line[25]!, line[49]!, line[74]!, line[99]!].map(wp)
  expect(legIndexAt(line, waypoints, line[10]!)).toBe(1)
  expect(legIndexAt(line, waypoints, line[40]!)).toBe(2)
})
it('uses the line between sparse vertices, not the nearest vertex', () => {
  const line: Position[] = [[24, 57], [24.5, 57], [25, 57]]
  expect(legIndexAt(line, line.map(wp), [24.4, 57])).toBe(1)
  expect(legIndexAt(line, line.map(wp), [24.6, 57])).toBe(2)
})
it('never returns a negative index', () => { expect(legIndexAt([], [], [24, 57])).toBe(0) })
it('stays fast enough for a mouse press on a long route', () => {
  const line: Position[] = Array.from({ length: 30_000 }, (_, i) => [10 + i * 0.0003, 50 + Math.sin(i / 500) * 0.1])
  const waypoints = Array.from({ length: 30 }, (_, i) => wp(line[i * 1000]!, i))
  const started = performance.now()
  expect(legIndexAt(line, waypoints, line[4500]!)).toBe(5)
  expect(performance.now() - started).toBeLessThan(500)
})
