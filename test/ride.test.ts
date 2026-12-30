import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { haversine } from '../src/analysis/geo'
import { RoutingError } from '../src/routing/provider'
import { parseBRouterGeoJson } from '../src/routing/brouter/parse'
import { buildTrack, sliceTrack } from '../src/navigation/track'
import { bends, BENDS, line, place, plan, Replay, routeOf, settle } from './helpers/replay'

/** Metres of riding between two progress readings that may not be out by more. */
const near = (actual: number, expected: number, within = 30) => expect(Math.abs(actual - expected), `${actual} is not ${expected}`).toBeLessThan(within)
const at = (p: ReturnType<typeof place>) => ({ lon: p[0], lat: p[1] })

describe('riding the planned route', () => {
  it('counts down to turns, announces each stage once and arrives', async () => {
    const r = new Replay(plan(bends()))
    const texts = new Set<string>()
    await r.drive(line(...BENDS), { each: ({ view }) => { if (view.instruction.type === 'turn') texts.add(view.instruction.text) } })
    expect([...texts]).toEqual(['Turn left', 'Turn right'])
    expect(r.said.filter((s) => /turn left/i.test(s))).toEqual(['In 600 meters, turn left', 'In 300 meters, turn left', 'Turn left'])
    expect(r.said).toHaveLength(new Set(r.said).size)
    expect(r.view.phase).toBe('arrived')
    expect(r.said[r.said.length - 1]).toBe('You have arrived.')
    expect(r.view.remainingM).toBe(0)
    near(r.view.riddenM, 5000, 200)
    expect(r.requests).toEqual([])
  })

  it('works on phones that report no speed or heading', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line(...BENDS), { bare: true, each: ({ view }) => expect(['approach', 'riding', 'arrived']).toContain(view.phase) })
    expect(r.view.phase).toBe('arrived')
  })

  it('warns earlier the faster the rider goes', async () => {
    const first = async (speed: number) => {
      const r = new Replay(plan(bends()))
      let distance = 0
      await r.drive(line(...BENDS), { speed, each: ({ said, view }) => {
        if (!distance && said.some((s) => s.includes('left')) && view.instruction.type === 'turn') distance = view.instruction.distanceM
      } })
      return distance
    }
    const [slow, fast] = [await first(10), await first(33)]
    expect(slow).toBeLessThan(400)
    expect(fast).toBeGreaterThan(900)
  })

  it('says closely spaced turns together', async () => {
    const path: [number, number][] = [[0, 0], [1500, 0], [1500, 60], [3000, 60]]
    const r = new Replay(plan(routeOf(line(...path), [{ at: place(1500, 0), kind: 'left' }, { at: place(1500, 60), kind: 'right' }])))
    let then = false
    await r.drive(line(...path), { speed: 14, each: ({ view }) => { then ||= view.instruction.type === 'turn' && view.instruction.then?.kind === 'right' } })
    expect(then).toBe(true)
    expect(r.said).toContain('Turn left, then turn right')
    expect(r.said.filter((s) => /^In [^,]*, turn right$/.test(s))).toEqual([])
  })

  it('keeps count through hairpins 25 m apart', async () => {
    const path = Array.from({ length: 8 }, (_, i): [number, number][] => i % 2 ? [[400, i * 25], [0, i * 25]] : [[0, i * 25], [400, i * 25]]).flat()
    const r = new Replay(plan(routeOf(line(...path))))
    let last = 0
    await r.drive(line(...path), { speed: 11, error: 8, each: ({ view }) => {
      expect(view.phase).not.toBe('off')
      expect(view.progressM - last).toBeLessThan(80)
      last = view.progressM
    } })
    expect(r.view.phase).toBe('arrived')
  })

  it('stays on the route through a roundabout', async () => {
    const ring = Array.from({ length: 9 }, (_, i): [number, number] => [1000 + 20 * Math.cos(Math.PI + (i * Math.PI) / 6), 20 * Math.sin(Math.PI + (i * Math.PI) / 6)])
    const path: [number, number][] = [[0, 0], ...ring, [1010, 600]]
    const r = new Replay(plan(routeOf(line(...path), [{ at: place(980, 0), kind: 'roundabout', exit: 3 }])))
    await r.drive(line(...path), { speed: 8, each: ({ view }) => expect(view.phase).not.toBe('off') })
    expect(r.said).toContain('At the roundabout, take the third exit')
    expect(r.view.phase).toBe('arrived')
  })
})

describe('roads that repeat', () => {
  it('knows the crossing of a figure eight from a turn-off', async () => {
    const path: [number, number][] = [[0, 0], [1000, 1000], [1000, 0], [0, 1000], [0, 0]]
    const r = new Replay(plan(routeOf(line(...path))))
    let last = 0
    await r.drive(line(...path), { each: ({ view }) => {
      expect(view.progressM - last).toBeLessThan(80)
      last = view.progressM
    } })
    expect(r.view.phase).toBe('arrived')
  })

  it('starts a loop at its beginning although the finish is in the same place', async () => {
    const path: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]]
    const r = new Replay(plan(routeOf(line(...path))))
    await r.drive(line([0, 0], [200, 0]))
    expect(r.view.phase).toBe('riding')
    near(r.view.progressM, 200)
    await r.drive(line(...path.slice(1)))
    expect(r.view.phase).toBe('arrived')
  })

  it('tells the way out from the way back, and the first pass from the second', async () => {
    const path: [number, number][] = [[0, 0], [2000, 0], [0, 0], [0, 1000], [0, 0], [2000, 0]]
    const r = new Replay(plan(routeOf(line(...path), [
      { at: place(2000, 0), kind: 'u-turn' }, { at: place(0, 1000), kind: 'u-turn' }])))
    const seen: number[] = []
    await r.drive(line(...path), { each: ({ view }) => seen.push(view.progressM) })
    for (let i = 1; i < seen.length; i++) expect(seen[i]! - seen[i - 1]!).toBeLessThan(120)
    expect(r.said.filter((s) => s.includes('left the route'))).toEqual([])
    expect(r.view.phase).toBe('arrived')
  })
})

describe('riding against the plan', () => {
  it('does not take a loop ridden backwards from its start for having finished', async () => {
    const loop: [number, number][] = [[0, 0], [1000, 0], [1000, 1000], [0, 1000], [0, 0]]
    const r = new Replay(plan(routeOf(line(...loop))))
    await r.drive(line([0, 0], [0, 1000], [1000, 1000]))
    expect(r.view.phase).toBe('off')
    expect(r.view.progressM).toBeLessThan(100)
    expect(r.said).not.toContain('You have arrived.')
  })

  it('does not follow a rider who turns off at the crossing of a figure eight', async () => {
    const path: [number, number][] = [[0, 0], [1000, 1000], [1000, 0], [0, 1000], [0, 0]]
    const r = new Replay(plan(routeOf(line(...path))))
    // At the crossing onto the other diagonal, against its planned direction.
    await r.drive(line([0, 0], [500, 500], [1000, 0]))
    expect(r.view.phase).toBe('off')
    expect(r.view.progressM).toBeLessThan(800)
  })

  it('stays on the right pass of a stretch that is ridden twice the same way', async () => {
    const path: [number, number][] = [[0, 0], [2000, 0], [2000, 1000], [0, 1000], [0, 0], [2000, 0], [3000, 0]]
    const r = new Replay(plan(routeOf(line(...path), [{ at: place(2000, 0), kind: 'left' }])))
    await r.drive(line([0, 0], [1500, 0]))
    near(r.view.progressM, 1500)
    expect(r.view.instruction).toMatchObject({ type: 'turn', turn: { kind: 'left' } })
    await r.drive(line([1500, 0], ...path.slice(1, 5), [1500, 0]))
    near(r.view.progressM, 7500)
    expect(r.view.instruction).toMatchObject({ type: 'ahead', what: 'finish' })
  })
})

describe('leaving the route', () => {
  /** Misses the left turn and carries on east; a road leads back up at x = 2600. */
  const missed = async (r: Replay) => r.drive(line([0, 0], [2300, 0]))
  const back = () => routeOf(line([2300, 0], [2600, 0], [2600, 1000], [2900, 1000]), [{ at: place(2600, 0), kind: 'left' }, { at: place(2600, 1000), kind: 'right' }])

  it('never turns the straight line back into an instruction', async () => {
    const r = new Replay(plan(bends()))
    await missed(r)
    const { instruction, phase } = r.view
    expect(phase).toBe('off')
    expect(instruction).toMatchObject({ type: 'lost-route', search: 'searching' })
    expect(r.said[r.said.length - 1]).toBe('You have left the route.')
    expect(r.said.join()).not.toMatch(/north|south|east|west/)
  })

  it('takes a road back to a place ahead and carries on from there', async () => {
    const p = plan(bends())
    const before = JSON.stringify(p.route)
    const r = new Replay(p)
    r.answer = async () => back()
    await missed(r)
    expect(r.view.phase).toBe('returning')
    near(r.view.connector!.joinM, 3600)
    expect(r.requests[0]!.waypoints[0]!.lon).toBeGreaterThan(place(2050, 0)[0])
    await r.drive(line([2300, 0], [2600, 0], [2600, 1000], [4000, 1000]))
    expect(r.said).toContain('Turn left')
    expect(r.said).toContain('You are back on the route.')
    expect(r.view.phase).toBe('arrived')
    expect(JSON.stringify(p.route), 'the planned route may not change').toBe(before)
  })

  it('announces the turn at the place where the way back joins the route', async () => {
    const r = new Replay(plan(bends()))
    r.answer = async () => back()
    await missed(r)
    await r.drive(line([2300, 0], [2600, 0], [2600, 990]))
    expect(r.said).toContain('Turn right')
    // The route's own turn, made from another road, is not announced on top.
    expect(r.said.filter((s) => s === 'Turn right')).toHaveLength(1)
  })

  it('notices when the rider finds the route again without help', async () => {
    const r = new Replay(plan(bends()))
    await missed(r)
    const { signal } = r.requests[0]!
    await r.drive(line([2300, 0], [2300, 1000], [2700, 1000]))
    expect(r.view.phase).toBe('riding')
    expect(r.view.connector).toBeUndefined()
    expect(signal!.aborted, 'the search is no longer needed').toBe(true)
  })

  it('does not take crossing the route far ahead for being back on it', async () => {
    const path: [number, number][] = [[0, 0], [3000, 0], [3000, 3000], [1000, 3000], [1000, -1000]]
    const r = new Replay(plan(routeOf(line(...path))))
    await r.drive(line([0, 0], [500, 0], [500, 500]))
    expect(r.view.phase).toBe('off')
    await r.drive(line([500, 500], [1600, 500]))
    expect(r.view.phase).toBe('off')
  })

  it('asks for the next stop at the latest, and does not count it as visited from afar', async () => {
    const path: [number, number][] = [[0, 0], [3000, 0], [3000, 1500], [0, 1500]]
    const r = new Replay(plan(routeOf(line(...path)), [at(place(3000, 0))]))
    await r.drive(line([0, 0], [1000, 0], [1000, 1500]))
    // The far side of the loop is right here, but the stop comes first.
    await r.drive(line([1000, 1500], [500, 1500]))
    expect(r.view.phase).toBe('off')
    expect(r.view.nextStop?.name).toBe('Stop 1')
    const track = buildTrack(r.plan.route.coordinates)
    for (const { waypoints } of r.requests) {
      const closest = Math.min(...sliceTrack(track, 0, 3000).map((c) => haversine(c, [waypoints[1]!.lon, waypoints[1]!.lat])))
      expect(closest).toBeLessThan(15)
    }
    r.ride.skipStop()
    expect(r.view.stopsLeft).toBe(0)
    await r.drive(line([500, 1500], [100, 1500]))
    expect(r.view.phase).toBe('riding')
  })

  it('does not count a stop as visited when the rider joins the route beyond it', async () => {
    const r = new Replay(plan(bends(), [at(place(2000, 500))]))
    await r.drive(line([0, 0], [1500, 0], [1500, 1300], [2500, 1300], [2500, 1000], [3500, 1000]))
    expect(r.view.nextStop?.name).toBe('Stop 1')
    expect(r.view.phase).toBe('off')
    expect(r.said).not.toContain('Stop reached: Stop 1.')
    r.ride.skipStop()
    await r.drive(line([3500, 1000], [3900, 1000]))
    expect(r.view.phase, 'only the rider lets go of a stop').toBe('riding')
  })

  it('may pass by a shaping point', async () => {
    const path: [number, number][] = [[0, 0], [3000, 0], [3000, 1500], [0, 1500]]
    const r = new Replay(plan(routeOf(line(...path)), [{ ...at(place(3000, 0)), role: 'shaping' }]))
    expect(r.view.stopsLeft).toBe(0)
    await r.drive(line([0, 0], [1000, 0], [1000, 1500], [500, 1500]))
    expect(r.view.phase).toBe('riding')
  })

  it('visits a stop by riding to it, also away from the route', async () => {
    const r = new Replay(plan(bends(), [at(place(2000, 500))]))
    await r.drive(line([0, 0], [2000, 0], [2000, 700]))
    expect(r.said).toContain('Stop reached: Stop 1.')
    expect(r.view.nextStop).toBeUndefined()
  })

  it('notices riding the right road the wrong way', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [1500, 0], [1200, 0]))
    expect(r.view.phase).toBe('off')
    expect(r.requests).toHaveLength(1)
  })

  it('finds the way home when an out-and-back is cut short', async () => {
    const path: [number, number][] = [[0, 0], [2000, 0], [0, 0], [0, 1000]]
    const r = new Replay(plan(routeOf(line(...path), [{ at: place(2000, 0), kind: 'u-turn' }, { at: place(0, 0), kind: 'right' }])))
    await r.drive(line([0, 0], [1000, 0], [500, 0]))
    expect(r.view.phase).toBe('riding')
    near(r.view.progressM, 3500, 60)
  })

  it('leaves a parallel road alone until it really leads away', async () => {
    const r = new Replay(plan(routeOf(line([0, 0], [4000, 0]))))
    await r.drive(line([0, 0], [1000, 0], [1100, 25], [2000, 25]))
    expect(r.view.phase).toBe('riding')
    await r.drive(line([2000, 25], [2600, 400]))
    expect(r.view.phase).toBe('off')
  })
})

describe('asking the server for a road back', () => {
  const back = () => routeOf(line([2300, 0], [2600, 0], [2600, 1000], [2900, 1000]))
  const lost = async (answer: Replay['answer']) => {
    const r = new Replay(plan(bends()))
    r.answer = answer
    await r.drive(line([0, 0], [2300, 0]))
    return r
  }

  it('gives every search one budget of three requests, retries included', async () => {
    const budgets = new Set<unknown>()
    const r = await lost(async (req) => {
      budgets.add(req.budget)
      // One request and a retry inside the client.
      req.budget!.remaining -= 2
      req.budget!.used += 2
      throw new RoutingError('busy')
    })
    expect(r.requests).toHaveLength(2)
    expect(budgets.size).toBe(1)
  })

  it('ends a search whose answers point at each other and cost no budget', async () => {
    const r = new Replay(plan(routeOf(line([0, 0], [12_000, 0]))))
    const alongM = ({ waypoints }: { waypoints: { lon: number; lat: number }[] }) =>
      haversine(place(0, 0), [waypoints[1]!.lon, waypoints[1]!.lat])
    // Like answers from the client's memory: the budget stays as it is. Each rides
    // the route backwards at the place where the other one is asked for.
    r.answer = async (req) => {
      if (r.requests.length > 50) throw new Error('The search does not end')
      const east = alongM(req) < 3200 ? 3600 : 2800
      return routeOf(line([2300, 600], [east, 600], [east, 0], [east - 250, 0], [east - 250, -600]))
    }
    await r.drive(line([0, 0], [2000, 0], [2300, 600]))
    for (let i = 0; i < 20; i++) await settle()
    expect(r.requests.length).toBeGreaterThan(1)
    expect(r.requests.length).toBeLessThan(10)
    expect(r.view.instruction).toMatchObject({ type: 'lost-route', search: 'failed' })
  })

  it('waits longer after every failure, and never less than 15 seconds', async () => {
    const times: number[] = []
    const r = await lost(async () => { times.push(r?.now ?? 0); throw new RoutingError('no', 'no-route') })
    expect(r.view.instruction).toMatchObject({ type: 'lost-route', search: 'failed' })
    r.requests.length = 0
    times.length = 0
    for (let i = 0; i < 240; i++) { r.now += 1000; r.fix(place(2300, 0)); await settle() }
    const starts = times.filter((t, i) => t !== times[i - 1])
    const pauses = starts.slice(1).map((t, i) => (t - starts[i]!) / 1000)
    expect(pauses[0]).toBeGreaterThanOrEqual(30)
    expect(pauses[1]).toBeGreaterThan(pauses[0]!)
  })

  it('ignores an answer that comes after the rider is back', async () => {
    let finish!: (route: ReturnType<typeof bends>) => void
    const r = await lost(() => new Promise((resolve) => { finish = resolve }))
    await r.drive(line([2300, 0], [2300, 1000], [2700, 1000]))
    expect(r.view.phase).toBe('riding')
    expect(r.requests[0]!.signal!.aborted, 'the request is given up as well').toBe(true)
    finish(routeOf(line([2300, 0], [2000, 0], [2000, 400])))
    await r.wait(2)
    expect(r.view.connector).toBeUndefined()
    expect(r.said).not.toContain('Follow this way back to your route.')
  })

  it('throws away a road back that the rider has already ridden past', async () => {
    let finish!: (route: ReturnType<typeof bends>) => void
    const r = await lost(() => new Promise((resolve) => { finish = resolve }))
    await r.drive(line([2300, 0], [3400, -600]))
    finish(routeOf(line([2300, 0], [2300, 1000], [2600, 1000])))
    await settle()
    expect(r.view.connector).toBeUndefined()
    expect(r.view.instruction).toMatchObject({ type: 'lost-route', search: 'waiting' })
    const asked = r.requests.length
    await r.drive(line([3400, -600], [3500, -600]))
    expect(r.requests.length, 'too soon to ask again').toBe(asked)
  })

  it('drops the road back when the rider leaves that too', async () => {
    const r = await lost(async () => back())
    expect(r.view.phase).toBe('returning')
    r.answer = () => new Promise(() => {})
    await r.drive(line([2300, 0], [2500, 0], [2500, -500]))
    expect(r.view.phase).toBe('off')
    expect(r.view.connector).toBeUndefined()
  })

  it('prefers a road without a U-turn over a shorter one with it', async () => {
    const turnRound = routeOf(line([2300, 0], [2000, 0], [2000, 300]), [{ at: place(2000, 0), kind: 'right' }])
    const forward = routeOf(line([2300, 0], [2600, 0], [2600, 1000], [2900, 1000]))
    let n = 0
    const r = await lost(async () => (n++ === 0 ? turnRound : forward))
    expect(n).toBeGreaterThan(1)
    near(r.view.connector!.joinM, 3600)
  })

  it('does not cut across the ride just because it is closer', async () => {
    const path: [number, number][] = [[0, 0], [30000, 0], [30000, 1000], [0, 1000]]
    const r = new Replay(plan(routeOf(line(...path))))
    // The far end of the loop is one kilometre away; it would skip 50 km.
    r.answer = async () => routeOf(line([5000, 500], [5000, 1000], [4000, 1000]))
    await r.drive(line([0, 0], [5000, 0], [5000, 500]))
    expect(r.view.phase).toBe('off')
    expect(r.view.connector).toBeUndefined()
  })

  it('carries on without a connection, on and off the route', async () => {
    const r = new Replay(plan(bends()))
    r.online = false
    r.answer = async () => { throw new Error('offline') }
    await r.drive(line([0, 0], [2000, 0], [2000, 500]))
    expect(r.view.phase).toBe('riding')
    expect(r.said).toContain('Turn left')
    await r.drive(line([2000, 500], [1500, 500]))
    expect(r.view.instruction).toMatchObject({ type: 'lost-route', search: 'offline' })
    expect(r.requests).toEqual([])
    r.online = true
    await r.drive(line([1500, 500], [1400, 500]))
    expect(r.requests.length).toBeGreaterThan(0)
  })
})

describe('getting to the start', () => {
  it('leads to the start, and only then along the route', async () => {
    const r = new Replay(plan(bends()))
    r.answer = async () => routeOf(line([-1000, -500], [-1000, 0], [0, 0], [280, 0]), [{ at: place(-1000, 0), kind: 'right' }])
    await r.drive(line([-1000, -500], [-1000, -300]))
    expect(r.view.phase).toBe('approach')
    near(r.view.connector!.joinM, 0)
    expect(r.view.instruction).toMatchObject({ type: 'turn', text: 'Turn right' })
    await r.drive(line([-1000, -300], [-1000, 0], [0, 0], [300, 0]))
    expect(r.view.phase).toBe('riding')
    expect(r.said).toContain('Your route starts here.')
  })

  it('lets the rider join further on', async () => {
    const r = new Replay(plan(bends()))
    r.fix(place(1500, 300))
    expect(r.view.phase).toBe('approach')
    expect(r.view.join).toMatchObject({ status: 'suggested' })
    near(r.view.join!.alongM, 1500, 300)
  })
})

describe('GPS that cannot be trusted', () => {
  it('ignores a single jump', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [1000, 0]))
    const before = r.view.progressM
    r.now += 1000
    r.fix(place(1000, 3000))
    expect(r.view.progressM).toBe(before)
    await r.drive(line([1040, 0], [1500, 0]))
    expect(r.view.phase).toBe('riding')
    near(r.view.riddenM, 1500, 80)
  })

  it('shows no turns while the signal is lost, and finds its place afterwards', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [1700, 0]))
    expect(r.view.instruction.type).toBe('turn')
    const said = r.said.length
    // A tunnel: the turn is made without any position.
    await r.drive(line([1700, 0], [2000, 0], [2000, 400]), { silent: true })
    expect(r.view.gps.status).toBe('lost')
    expect(r.view.instruction).toEqual({ type: 'gps' })
    expect(r.said.length, 'nothing is announced blind').toBe(said)
    await r.drive(line([2000, 400], [2000, 700]))
    expect(r.view.phase).toBe('riding')
    near(r.view.progressM, 2700)
    near(r.view.riddenM, 2700, 100)
  })

  it('shows no turns while positions are too vague, and does not leave the route over them', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [1700, 0]))
    await r.drive(line([1700, 0], [1950, 0]), { accuracy: 80, error: 70, each: ({ view }) => {
      expect(view.instruction).toEqual({ type: 'gps' })
      expect(view.phase).toBe('riding')
    } })
    expect(r.view.gps).toMatchObject({ status: 'poor', accuracy: 80 })
  })

  it('does not ride anywhere while standing at a light', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [1000, 0]))
    const before = r.view.riddenM
    await r.drive(line([1000, 0], [1000.5, 0]), { speed: 0.01, error: 7 })
    expect(r.view.riddenM - before).toBeLessThan(40)
    expect(r.view.phase).toBe('riding')
  })
})

describe('standing still', () => {
  it.each([4, 12, 25])('with positions that wander %i m, on a phone that reports no speed', async (error) => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [1000, 0]), { bare: true })
    const { riddenM, progressM } = r.view
    const said = r.said.length
    for (let s = 0; s < 180; s++) {
      r.now += 1000
      r.fix(place(1000 + Math.sin(s / 9) * error, Math.cos(s / 13) * error), { speed: null, heading: null, accuracy: Math.max(8, error) })
      await settle()
    }
    expect(r.view.phase).toBe('riding')
    expect(r.requests).toEqual([])
    expect(r.said).toHaveLength(said)
    near(r.view.progressM, progressM, 60)
    near(r.view.riddenM, riddenM, 60)
  })
})

describe('interruptions', () => {
  it('gives up the search for a road back when paused', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [2300, 0]))
    r.ride.pause()
    expect(r.requests[0]!.signal!.aborted).toBe(true)
  })

  it('counts no time or distance while paused', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [1000, 0]))
    r.ride.pause()
    const { elapsedMs, riddenM } = r.view
    r.now += 600_000
    r.fix(place(1000, 500))
    r.ride.tick()
    expect(r.view.instruction).toEqual({ type: 'paused' })
    expect(r.view).toMatchObject({ elapsedMs, riddenM })
    r.ride.resume()
    await r.drive(line([1000, 0], [1200, 0]))
    expect(r.view.phase).toBe('riding')
    near(r.view.riddenM, riddenM + 200, 40)
    expect(r.view.elapsedMs - elapsedMs).toBeLessThan(20_000)
  })

  it('finds its place after the page was in the background', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [500, 0]))
    r.now += 60_000
    r.ride.restartPositions()
    expect(r.view.instruction).toEqual({ type: 'gps' })
    await r.drive(line([1700, 0], [1900, 0]))
    near(r.view.progressM, 1900)
    near(r.view.riddenM, 1900, 100)
    expect(r.said).toContain('In 300 meters, turn left')
  })

  it('restores progress, stops and totals after a reload without asking the server', async () => {
    const r = new Replay(plan(bends(), [at(place(1000, 0)), at(place(3000, 1000))]))
    await r.drive(line([0, 0], [2000, 0], [2000, 500]))
    const { riddenM, elapsedMs } = r.view
    const saved = r.reload()
    expect(saved).toMatchObject({ visited: [1], onRoute: true })
    expect(r.view.instruction).toEqual({ type: 'gps' })
    r.now += 20_000
    await r.drive(line([2000, 700], [2000, 900]))
    expect(r.view.phase).toBe('riding')
    expect(r.view.nextStop?.name).toBe('Stop 2')
    near(r.view.progressM, 2900)
    near(r.view.riddenM, riddenM + 200, 60)
    expect(r.view.elapsedMs).toBeGreaterThan(elapsedMs)
    expect(r.requests).toEqual([])
  })

  it('does nothing at all once closed', async () => {
    const r = new Replay(plan(bends()))
    await r.drive(line([0, 0], [2300, 0]))
    const { signal } = r.requests[0]!
    r.ride.close()
    const { said, changes } = r
    const count = said.length
    await r.drive(line([2300, 0], [2600, 0]))
    expect(signal!.aborted).toBe(true)
    expect(r.said).toHaveLength(count)
    expect(r.changes).toBe(changes)
  })
})

describe('missing instructions', () => {
  it('says to follow the line instead of inventing turns', async () => {
    const r = new Replay(plan(routeOf(line(...BENDS))))
    await r.drive(line([0, 0], [500, 0]))
    expect(r.view.quality).toBe('none')
    expect(r.view.instruction).toEqual({ type: 'line' })
  })
})

describe('a real 133 km loop', () => {
  const route = parseBRouterGeoJson(JSON.parse(readFileSync(new URL('./fixtures/navigation-loop.real.json', import.meta.url), 'utf8')))
  const vias = [{ lon: 24.2, lat: 56.7, role: 'shaping' as const }, { lon: 23.75, lat: 56.65 }]

  it('is ridden from start to finish without ever losing the route', async () => {
    const r = new Replay(plan(route, vias))
    let slowest = 0
    let last = 0
    await r.drive(route.coordinates, { speed: 22, error: 6, each: ({ view }) => {
      expect(view.phase, `at ${last} m`).not.toBe('off')
      expect(view.progressM - last, `after ${last} m`).toBeLessThan(200)
      last = view.progressM
      const t = performance.now()
      r.ride.view()
      slowest = Math.max(slowest, performance.now() - t)
    } })
    expect(r.view.phase).toBe('arrived')
    near(r.view.riddenM, route.distance, route.distance * 0.03)
    expect(r.said).toContain('Stop reached: Stop 2.')
    expect(r.said.some((s) => s.includes('fourth exit'))).toBe(true)
    expect(r.requests).toEqual([])
    expect(slowest).toBeLessThan(50)
  }, 30_000)

  it('keeps up on a route of 60 000 points', async () => {
    const long = Array.from({ length: 60_000 }, (_, i) => place(i * 15, 400 * Math.sin(i / 40)))
    const r = new Replay(plan(routeOf(long)))
    const started = performance.now()
    await r.drive(long.slice(0, 4000), { speed: 25 })
    expect(r.view.phase).toBe('riding')
    const fixes = buildTrack(long.slice(0, 4000)).total / 25
    expect((performance.now() - started) / fixes, 'milliseconds per position').toBeLessThan(15)
  }, 60_000)
})
