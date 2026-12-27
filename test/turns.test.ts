import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseBRouterGeoJson } from '../src/routing/brouter/parse'
import { parseNavigation, type TurnKind } from '../src/navigation/turns'
import { angleDelta, bearing, cumulativeDistances } from '../src/analysis/geo'
import { analyseRoute } from '../src/analysis'

/** Real answers to motorcycle.brf with timode=2, captured on 2026-12-27. */
const capture = (name: string) => JSON.parse(readFileSync(new URL(`./fixtures/navigation-${name}.real.json`, import.meta.url), 'utf8'))
const routes = ['loop', 'via'].map((name) => ({ name, json: capture(name), route: parseBRouterGeoJson(capture(name)) }))

describe.each(routes)('real motorcycle.brf answer: $name', ({ json, route }) => {
  const { coordinates } = route
  const { turns, times, quality } = route.navigation!
  const cum = cumulativeDistances(coordinates)
  const props = json.features[0].properties

  it('understands every instruction the server sent', () => {
    expect(quality).toBe('complete')
    expect(turns).toHaveLength(props.voicehints.length)
  })

  it('places turns where the server says the next one is', () => {
    turns.forEach((t, i) => {
      const next = turns[i + 1] ? cum[turns[i + 1]!.index]! : cum[cum.length - 1]!
      expect(Math.abs(next - cum[t.index]! - props.voicehints[i][3])).toBeLessThan(80)
    })
  })

  it('agrees with the line about left and right', () => {
    const after = (m: number) => coordinates[cum.findIndex((c) => c >= m)]!
    const before = (m: number) => coordinates[cum.filter((c) => c <= m).length - 1]!
    const sides: Partial<Record<TurnKind, number>> = { left: -1, 'sharp-left': -1, right: 1, 'sharp-right': 1 }
    for (const t of turns) {
      const side = sides[t.kind]
      if (!side || cum[t.index]! < 25) continue
      const here = cum[t.index]!
      const turned = angleDelta(bearing(before(here - 25), coordinates[t.index]!), bearing(coordinates[t.index]!, after(here + 25)))
      expect(Math.sign(turned), `turn at ${t.index}`).toBe(side)
    }
  })

  it('puts roundabout instructions at the entry, with an exit number', () => {
    const roundabouts = turns.filter((t) => t.kind === 'roundabout')
    expect(roundabouts.length).toBeGreaterThan(1)
    // Each message row ends at a coordinate, so rows locate the tagged roads exactly.
    const entries: number[] = []
    let from = 0
    let was = false
    for (const row of props.messages.slice(1)) {
      const to = coordinates.findIndex((c, i) => i >= from &&
        Math.round(c[0] * 1e6) === Number(row[0]) && Math.round(c[1] * 1e6) === Number(row[1]))
      const is = String(row[9]).includes('junction=roundabout')
      if (is && !was) entries.push(from)
      was = is
      from = to
    }
    for (const t of roundabouts) {
      expect(entries).toContain(t.index)
      expect(t.exit).toBeGreaterThan(0)
      expect(t.exit).toBeLessThan(6)
    }
  })

  it('has a time for every point, ending at the reported total', () => {
    expect(times).toHaveLength(coordinates.length)
    expect(Math.abs(times![times!.length - 1]! - route.duration!)).toBeLessThan(1)
  })

  it('leaves everything the planner measures as it was without instructions', () => {
    const bare = structuredClone(json)
    delete bare.features[0].properties.voicehints
    const before = parseBRouterGeoJson(bare)
    expect(before.coordinates).toEqual(route.coordinates)
    expect(before.distance).toBe(route.distance)
    expect(analyseRoute(before)).toEqual(analyseRoute(route))
  })
})

describe('unusable navigation data', () => {
  const parse = (voicehints: unknown, times?: unknown) => parseNavigation({ voicehints, times }, 10)

  it.each([undefined, null, 'x', {}, [], [['a', 2]], [[3, 99, 0]], [[-1, 2, 0]], [[10, 2, 0]], [[1.5, 2, 0]], [null]])(
    'reports %j as no instructions', (hints) => {
      expect(parse(hints)).toEqual({ turns: [], quality: 'none' })
    })

  it('keeps what it can read and says that something is missing', () => {
    const { turns, quality } = parse([[1, 2, 0], [2, 77, 0], [5, 5, 0], [4, 2, 0]])
    expect(turns.map((t) => t.index)).toEqual([1, 5])
    expect(quality).toBe('partial')
  })

  it('never passes on a beeline or an off-route marker as a road instruction', () => {
    expect(parse([[1, 16, 0], [2, 12, 0]]).turns).toEqual([])
  })

  it('reads exits of left-hand roundabouts and leaves out a missing one', () => {
    expect(parse([[1, 14, -2], [3, 13, 0]]).turns).toEqual([
      { index: 1, kind: 'roundabout', exit: 2 }, { index: 3, kind: 'roundabout' }])
  })

  it.each([[[1, 2]], [[0, 1, 2, 3, 4, 5, 6, 7, 8, 'x']], [[0, 1, 2, 3, 2, 5, 6, 7, 8, 9]], ['x']])(
    'ignores times that do not match the line: %j', (times) => {
      expect(parse([[1, 2, 0]], times).times).toBeUndefined()
    })
})
