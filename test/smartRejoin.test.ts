import { describe, expect, it } from 'vitest'
import { bearing, haversine } from '../src/analysis/geo'
import { matchTrack, pointAt } from '../src/navigation/track'
import { line, place, plan, Replay, routeOf, settle } from './helpers/replay'
import { roadServer, type Road } from './helpers/roads'

type Points = [number, number][]
const at = (p: ReturnType<typeof place>) => ({ lon: p[0], lat: p[1] })
const near = (actual: number, expected: number, within = 60) => expect(Math.abs(actual - expected), `${actual} is not ${expected}`).toBeLessThan(within)

function ride(route: Points, roads: (Points | Road)[] = [], stops: [number, number][] = []) {
  const r = new Replay(plan(routeOf(line(...route)), stops.map((s) => at(place(...s)))))
  r.answer = roadServer([{ corners: route }, ...roads.map((road) => (Array.isArray(road) ? { corners: road } : road))])
  return r
}
const joinM = (r: Replay) => { expect(r.view.join?.status).toBe('confirmed'); return r.view.join!.alongM }
/** Everywhere that a calculated road led to while riding along a path. */
async function joins(r: Replay, ...path: Points): Promise<number[]> {
  const seen: number[] = []
  await r.drive(line(...path), { each: ({ view }) => { if (view.join?.status === 'confirmed') seen.push(view.join.alongM) } })
  expect(seen.length).toBeGreaterThan(0)
  return seen
}
/** Follow what is on the screen until the route is reached. */
async function obey(r: Replay) {
  const { track } = r.view.connector!
  const from = matchTrack(track, r.at!, { fromM: 0, toM: 1000 })!.alongM
  await r.drive(track.coords.filter((_, i) => track.cum[i]! >= from))
}

/** Out of town eastwards, and then north and east for a long way. */
const TOWN: Points = [[0, 0], [3000, 0], [3000, 6000], [40_000, 6000]]
const RING: Points = [[0, 0], [0, 9000], [40_000, 9000]]
const LINKS: Points[] = [6000, 14_000, 22_000, 30_000].map((x): Points => [[x, 6000], [x, 9000]])

describe('leaving town on another side than planned', () => {
  it('leads to the route ahead and not back to the start', async () => {
    const r = ride(TOWN, [RING, ...LINKS])
    await r.drive(line([0, 1500], [0, 8000]))
    expect(r.view.phase).toBe('approach')
    expect(r.view.join!.alongM).toBeGreaterThan(5000)
    await r.drive(line([0, 8000], [0, 9000], [2500, 9000]))
    // The first road across, at 6 km east.
    near(joinM(r), 12_000)
    await obey(r)
    expect(r.view.phase).toBe('riding')
    expect(r.said).toContain('You are on the route.')
    expect(r.said).not.toContain('Your route starts here.')
  })

  it('goes to the start first if the rider says so, and drops the other road at once', async () => {
    const r = ride(TOWN, [RING, ...LINKS])
    await r.drive(line([0, 6500], [0, 9000], [2500, 9000]))
    expect(joinM(r)).toBeGreaterThan(5000)
    const asked = r.requests.length
    const hushed = r.hushed
    r.ride.goToStart()
    expect(r.view.connector, 'the old road is gone before the new one is there').toBeUndefined()
    expect(r.view.instruction.type).toBe('lost-route')
    expect(r.hushed).toBeGreaterThan(hushed)
    await settle()
    expect(r.requests.length).toBe(asked + 1)
    expect(r.view.toStart).toBe(true)
    near(joinM(r), 0)
    // And back again.
    r.ride.goToStart(false)
    await settle()
    expect(joinM(r)).toBeGreaterThan(5000)
  })

  it('remembers that choice after a reload', async () => {
    const r = ride(TOWN, [RING, ...LINKS])
    await r.drive(line([0, 6500], [0, 8000]))
    r.ride.goToStart()
    expect(r.reload()).toMatchObject({ toStart: true })
    near(Math.max(...await joins(r, [0, 8000], [0, 8300])), 0)
  })

  it('keeps to that choice while riding along a later part of the route', async () => {
    const r = ride([[0, 0], [30_000, 0]], [[[3000, 0], [3000, 2000]]])
    await r.drive(line([3000, 1500], [3000, 1300]))
    r.ride.goToStart()
    await r.drive(line([3000, 1300], [3000, 0], [4500, 0]))
    expect(r.view).toMatchObject({ phase: 'approach', toStart: true })
    await r.drive(line([4500, 0], [0, 0], [300, 0]))
    expect(r.view.phase).toBe('riding')
    expect(r.said).toContain('Your route starts here.')
    near(r.view.progressM, 300)
  })

  it('shows the likely place at once, also without a connection', async () => {
    const r = ride(TOWN, [RING])
    r.online = false
    r.fix(place(0, 5000), { speed: 20, heading: 0 })
    const { join, instruction } = r.view
    expect(join?.status).toBe('suggested')
    expect(join).not.toHaveProperty('roadM')
    expect(instruction).toMatchObject({ type: 'lost-route', search: 'offline' })
    expect(r.said).toEqual([])
    expect(r.requests).toEqual([])
  })
})

describe('riding beside the route', () => {
  const ROUTE: Points = [[0, 0], [30_000, 0]]

  it('keeps showing the next place ahead for 15 km', async () => {
    const r = ride(ROUTE, [[[1000, 0], [1000, 1500], [25_000, 1500]], ...[5000, 10_000, 15_000, 20_000].map((x): Points => [[x, 0], [x, 1500]])])
    await r.drive(line([0, 0], [1000, 0], [1000, 1500]))
    const places: number[] = []
    await r.drive(line([1000, 1500], [16_000, 1500]), { each: ({ view, at: here }) => {
      if (view.join) places.push(view.join.alongM - matchTrack(r.ride.track, here!, { fromM: 0, toM: 30_000 })!.alongM)
    } })
    // Once the rider is under way beside it, never a place left behind.
    expect(Math.min(...places.slice(120))).toBeGreaterThan(-150)
    expect(r.view.progressM, 'nothing counts as ridden').toBeLessThan(1100)
    await r.drive(line([16_000, 1500], [17_000, 1500]))
    near(joinM(r), 20_000)
    await obey(r)
    expect(r.view.phase).toBe('riding')
    near(r.view.progressM, 20_000, 100)
  })

  it.each(['river', 'railway', 'motorway'])('does not lead across a %s: the calculated road decides, not the distance', async () => {
    // 150 m from the route all the way, but the only bridge is at 6 km.
    const r = ride(ROUTE, [{ corners: [[1000, 0], [1000, 150], [20_000, 150]], apart: true }, { corners: [[6000, 150], [6000, 0]], apart: true }])
    await r.drive(line([0, 0], [1000, 0], [1000, 150], [4500, 150]))
    near(joinM(r), 6000)
    const { join } = r.view
    expect(join!.status === 'confirmed' && join!.roadM).toBeGreaterThan(1500)
    expect(r.view.connector!.turns.some((t) => t.kind === 'u-turn')).toBe(false)
  })

  it('counts nothing while riding straight away from the route', async () => {
    const r = ride(ROUTE, [[[2000, 0], [2000, 20_000]]])
    await r.drive(line([0, 0], [2000, 0], [2000, 12_000]))
    expect(r.ride.save().besideM).toBeLessThan(2200)
    // Turning round is the only road there is.
    near(r.view.join!.alongM, 2000, 2200)
  })

  it('counts nothing while circling a town', async () => {
    const r = ride(ROUTE)
    r.answer = () => new Promise(() => {})
    await r.drive(line([0, 0], [2000, 0]))
    for (let i = 0; i < 3; i++) await r.drive(line([2000, 0], [2000, 900], [2900, 900], [2900, 100], [2000, 100]))
    expect(r.ride.save().besideM).toBeLessThan(3100)
    expect(r.view.join!.alongM).toBeLessThan(3300)
  })

  it('stays on its arm of a hairpin', async () => {
    // Up for 3 km, round, and down again 300 m to the east.
    const r = ride([[0, 0], [0, 3000], [300, 3000], [300, 0], [300, -9000]])
    r.answer = () => new Promise(() => {})
    await r.drive(line([0, 0], [0, 300], [-150, 300], [-150, 2500]))
    const beside = r.ride.save().besideM!
    near(beside, 2500, 150)
  })

  it('does not take the crossing of a figure eight for a short cut', async () => {
    const eight: Points = [[0, 0], [4000, 0], [4000, 3000], [2000, 3000], [2000, -3000], [8000, -3000]]
    const r = ride(eight, [[[1000, 0], [1000, 200], [3500, 200], [3500, 0]]])
    // The same ride passes here again, 9 km further on.
    expect(Math.max(...await joins(r, [0, 0], [1000, 0], [1000, 200], [2600, 200]))).toBeLessThan(4100)
    await r.drive(line([2600, 200], [3500, 200], [3500, 0], [3900, 0]))
    expect(r.view.phase).toBe('riding')
    near(r.view.progressM, 3900)
  })

  it('does not jump to the way home of a loop', async () => {
    const loop: Points = [[0, 0], [0, 10_000], [600, 10_000], [600, 0], [0, 0]]
    const r = ride(loop)
    r.answer = () => new Promise(() => {})
    await r.drive(line([0, 0], [0, 500], [300, 500], [300, 6000]))
    near(r.ride.save().besideM!, 6000, 200)
    expect(r.view.join!.alongM).toBeLessThan(9000)
  })
})

describe('coming home without having ridden the loop', () => {
  it('does not finish the ride, nor skip most of it', async () => {
    const loop: Points = [[0, 0], [0, 8000], [8000, 8000], [8000, 0], [0, 0]]
    const r = ride(loop, [[[0, 1000], [4000, 1000], [4000, 0]]])
    await r.drive(line([0, 0], [0, 1000], [4000, 1000], [4000, 0], [0, 0]))
    expect(r.view.phase).not.toBe('arrived')
    expect(r.said).not.toContain('You have arrived.')
    expect(r.view.progressM).toBeLessThan(2000)
  })
})

describe('GPS that is not sure', () => {
  const ROUTE: Points = [[0, 0], [30_000, 0]]
  const PARALLEL: Points = [[1000, 0], [1000, 600], [20_000, 600], [20_000, 0]]

  it('shows a road at 80 m accuracy, but no turn, no voice and no stop reached', async () => {
    const r = ride(ROUTE, [PARALLEL, [[4000, 0], [4000, 600]]], [[4000, 0]])
    await r.drive(line([0, 0], [1000, 0], [1000, 600]))
    const said = r.said.length
    await r.drive(line([1000, 600], [3960, 600], [3960, 0]), { accuracy: 80, error: 40, each: ({ view }) => {
      expect(view.instruction.type).toBe('gps')
      expect(view.phase).not.toBe('riding')
      expect(view.shownAt).toBeUndefined()
    } })
    expect(r.view.connector).toBeDefined()
    expect(r.said).toHaveLength(said)
    expect(r.view.nextStop?.name).toBe('Stop 1')
  })

  it('keeps what it knew at 300 m, and carries on when the signal is back', async () => {
    const r = ride(ROUTE, [PARALLEL, [[4000, 0], [4000, 600]]])
    await r.drive(line([0, 0], [900, 0]))
    const { progressM } = r.view
    await r.drive(line([900, 0], [1000, 0], [1000, 600], [2000, 600]), { accuracy: 300, error: 200 })
    expect(r.view.progressM).toBe(progressM)
    expect(r.view.gps).toEqual({ status: 'poor', accuracy: 300 })
    expect(r.requests).toEqual([])
    await r.drive(line([2000, 600], [2400, 600]))
    expect(r.view.phase).toBe('returning')
    near(joinM(r), 4000)
  })

  it('goes from 150 m to 10 m without asking on the first position', async () => {
    const r = ride(TOWN, [RING, ...LINKS])
    await r.drive(line([0, 4000], [0, 4500]), { accuracy: 150, error: 100 })
    expect(r.view.join).toBeUndefined()
    expect(r.view.instruction).toEqual({ type: 'gps' })
    const counts: number[] = []
    await r.drive(line([0, 4500], [0, 4600]), { accuracy: 10, each: () => counts.push(r.requests.length) })
    expect(counts.slice(0, 2)).toEqual([0, 0])
    expect(counts[2]).toBeGreaterThan(0)
    expect(r.view.connector).toBeDefined()
  })

  it('does not ask over and over while the accuracy goes up and down', async () => {
    const r = ride(TOWN, [RING])
    r.answer = async () => { throw new Error('busy') }
    for (let i = 0; i < 120; i++) {
      r.now += 1000
      r.fix(place(0, 4000), { accuracy: i % 3 ? 30 : 180, speed: 0 })
      await settle()
    }
    expect(r.requests).toEqual([])
  })

  it('stands still with a wandering position: one search, and the pin stays', async () => {
    const r = ride(TOWN, [RING, ...LINKS])
    const pins = new Set<number>()
    for (let i = 0; i < 300; i++) {
      r.now += 1000
      r.fix(place(Math.sin(i / 9) * 25, 5000 + Math.cos(i / 13) * 25), { accuracy: 30, speed: null })
      await settle()
      if (r.view.join) pins.add(Math.round(r.view.join.alongM))
    }
    expect(r.requests.length).toBeLessThanOrEqual(3)
    expect(pins.size).toBeLessThanOrEqual(2)
  })

  it('does not follow a short jump onto another road', async () => {
    const r = ride(ROUTE, [PARALLEL])
    await r.drive(line([0, 0], [3000, 0]))
    // Two seconds of a position 600 m to the side, then back.
    for (const x of [3020, 3040]) { r.now += 1000; r.fix(place(x, 600), { speed: 20, heading: 90 }); await settle() }
    await r.drive(line([3060, 0], [3500, 0]))
    expect(r.view.phase).toBe('riding')
    expect(r.requests).toEqual([])
    near(r.view.progressM, 3500)
  })

  it('draws the rider on the line only once positions agree, and keeps the real position apart', async () => {
    const r = ride(ROUTE)
    const shown: boolean[] = []
    await r.drive(line([0, 6], [400, 6]), { error: 3, each: ({ view }) => shown.push(!!view.shownAt) })
    expect(shown.slice(0, 2)).toEqual([false, false])
    expect(shown[shown.length - 1]).toBe(true)
    expect(haversine(r.view.position!, r.at!)).toBeLessThan(0.1)
    expect(matchTrack(r.ride.track, r.view.shownAt!, { fromM: 0, toM: 1000 })!.distanceM).toBeLessThan(1)
  })

  it('does not draw a rider on the route who is on the road beside it', async () => {
    const r = ride(ROUTE)
    await r.drive(line([500, 32], [2500, 32]), { accuracy: 45, error: 5, each: ({ view }) => expect(view.shownAt).toBeUndefined() })
  })
})

describe('a stop on the way', () => {
  const ROUTE: Points = [[0, 0], [30_000, 0]]
  const ROADS: Points[] = [[[1000, 0], [1000, 1500], [25_000, 1500]], ...[3000, 9000, 14_000].map((x): Points => [[x, 0], [x, 1500]])]

  it('holds the rider to it, says so, and lets go at once when it is skipped', async () => {
    const r = ride(ROUTE, ROADS, [[3000, 0]])
    // Past it, and still led back to it.
    await r.drive(line([0, 0], [1000, 0], [1000, 1500], [3300, 1500]))
    near(Math.max(...await joins(r, [3300, 1500], [6980, 1500])), 3000)
    near(Math.min(...await joins(r, [6980, 1500], [7980, 1500])), 3000)
    expect(r.view.heldStop).toBe('Stop 1')
    const asked = r.requests.length
    r.ride.skipStop()
    expect(r.view.connector).toBeUndefined()
    await settle()
    expect(r.requests.length).toBeGreaterThan(asked)
    near(joinM(r), 9000)
    expect(r.view.heldStop).toBeUndefined()
  })

  it('does not let the answer to the old search through after skipping', async () => {
    const r = ride(ROUTE, ROADS, [[3000, 0]])
    const server = r.answer
    const late: (() => void)[] = []
    r.answer = (req) => new Promise((resolve) => late.push(() => void server(req).then(resolve)))
    await r.drive(line([0, 0], [1000, 0], [1000, 1500], [7000, 1500]))
    const old = r.requests[r.requests.length - 1]!
    r.ride.skipStop()
    expect(old.signal!.aborted).toBe(true)
    r.answer = server
    late.slice(0, -1).forEach((send) => send())
    await settle()
    expect(r.view.connector).toBeUndefined()
    // The search that skipping started is the one that counts.
    late[late.length - 1]!()
    await settle()
    near(joinM(r), 9000)
  })
})

describe('answers that come late', () => {
  it('are not used once the junction they start with has been passed', async () => {
    const r = ride([[0, 0], [30_000, 0]], [[[1000, 0], [1000, 1500], [25_000, 1500]], [[3000, 0], [3000, 1500]], [[5500, 0], [5500, 1500]]])
    const server = r.answer
    let send = () => {}
    r.answer = (req) => new Promise((resolve) => { send = () => void server(req).then(resolve) })
    await r.drive(line([0, 0], [1000, 0], [1000, 1500], [3400, 1500]))
    r.answer = server
    const said = r.said.length
    send()
    await settle()
    expect(r.view.connector).toBeUndefined()
    expect(r.said).toHaveLength(said)
    await r.drive(line([3400, 1500], [4200, 1500]))
    near(joinM(r), 5500)
  })
})

describe('an answer too late to use', () => {
  it('is followed by another search after the pause, even if the rider has stopped', async () => {
    const r = ride([[0, 0], [30_000, 0]], [[[1000, 0], [1000, 1500], [25_000, 1500]], [[3000, 0], [3000, 1500]], [[5500, 0], [5500, 1500]]])
    const server = r.answer
    let send = () => {}
    r.answer = (req) => new Promise((resolve) => { send = () => void server(req).then(resolve) })
    await r.drive(line([0, 0], [1000, 0], [1000, 1500], [3400, 1500]))
    r.answer = server
    send()
    await settle()
    const asked = r.requests.length
    for (let s = 0; s < 40; s++) {
      r.now += 1000
      r.fix(place(3400, 1500))
      await settle()
      if (s < 13) expect(r.requests).toHaveLength(asked)
    }
    expect(r.view.connector).toBeDefined()
    expect(r.requests.length - asked).toBeLessThanOrEqual(3)
  })
})

describe('which road to take', () => {
  const ROUTE: Points = [[0, 0], [30_000, 0]]
  const roads = (tags: Record<string, string>): Road[] => [
    { corners: [[1000, 0], [1000, 1500], [25_000, 1500]] },
    { corners: [[3500, 0], [3500, 1500]], tags },
    { corners: [[4600, 0], [4600, 700], [4800, 700], [4800, 1500]] }]

  it.each([
    ['asphalt', { highway: 'tertiary', surface: 'asphalt' }, 3500],
    ['gravel', { highway: 'tertiary', surface: 'gravel' }, 4600],
    ['a track that is too rough', { highway: 'track', tracktype: 'grade5' }, 4600],
  ])('the nearest road is %s', async (_name, tags, expected) => {
    const r = ride(ROUTE, roads(tags))
    await r.drive(line([0, 0], [1000, 0], [1000, 1500], [2600, 1500]))
    near(joinM(r), expected)
  })

  it('takes the only road there is, and says what it is like', async () => {
    const r = ride(ROUTE, [{ corners: [[1000, 0], [1000, 1500], [25_000, 1500]] }, { corners: [[5000, 0], [5000, 1500]], tags: { highway: 'track', surface: 'gravel', tracktype: 'grade5' } }])
    await r.drive(line([0, 0], [1000, 0], [1000, 1500], [4000, 1500]))
    near(joinM(r), 5000)
    expect(r.view.connector!.surface.unpavedM).toBeGreaterThan(1000)
    expect(r.view.connector!.surface.hardM).toBeGreaterThan(1000)
  })
})

it('the straight line to a suggestion is never longer than it looks', () => {
  const r = ride(TOWN, [])
  r.fix(place(0, 5000), { speed: 20, heading: 0 })
  const { join, instruction } = r.view
  const target = pointAt(r.ride.track, join!.alongM)
  expect(join!.status === 'suggested' && join!.straightM).toBeCloseTo(haversine(r.at!, target))
  expect(instruction.type === 'lost-route' && instruction.straightM).toBeCloseTo(haversine(r.at!, target))
  expect(bearing(r.at!, target)).toBeGreaterThanOrEqual(0)
})
