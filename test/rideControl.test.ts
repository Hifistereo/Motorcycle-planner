import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { bends } from './helpers/replay'

/** Everything a ride may leave running, counted. */
class Page extends EventTarget {
  listeners = 0
  visibilityState = 'visible'
  location = { hash: '', href: 'http://localhost/', pathname: '/', search: '' }
  override addEventListener(...args: Parameters<EventTarget['addEventListener']>) { this.listeners++; super.addEventListener(...args) }
  override removeEventListener(...args: Parameters<EventTarget['removeEventListener']>) { this.listeners--; super.removeEventListener(...args) }
}

let page: Page
let doc: Page
let watchers: Map<number, (p: unknown) => void>
let locks: number
let cancelled: number
let stored: Map<string, string>

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers({ now: 1_800_000_000_000 })
  page = new Page(); doc = new Page(); watchers = new Map(); locks = 0; cancelled = 0; stored = new Map()
  let id = 0
  vi.stubGlobal('window', page)
  vi.stubGlobal('document', doc)
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v) },
    removeItem: (k: string) => { stored.delete(k) }, key: (i: number) => [...stored.keys()][i] ?? null, get length() { return stored.size } })
  vi.stubGlobal('navigator', { onLine: true,
    geolocation: { watchPosition: (ok: (p: unknown) => void) => { watchers.set(++id, ok); return id }, clearWatch: (n: number) => watchers.delete(n) },
    wakeLock: { request: async () => { locks++; return { addEventListener: () => {}, release: async () => { locks-- } } } } })
  vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(readonly text: string) {} })
  vi.stubGlobal('speechSynthesis', { getVoices: () => [], speak: () => {}, cancel: () => { cancelled++ } })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

async function riding() {
  const { usePlanner } = await import('../src/state/store')
  const { useRide } = await import('../src/state/ride')
  const route = bends()
  const ends = [route.coordinates[0]!, route.coordinates.at(-1)!]
  usePlanner.setState({ route, waypoints: ends.map(([lon, lat], i) => ({ id: `w${i}`, lon, lat })), routing: false, error: undefined })
  // The planner may keep listeners and timers of its own.
  const before = { listeners: page.listeners + doc.listeners, timers: vi.getTimerCount() }
  useRide.getState().prepare()
  expect(useRide.getState().stage).toBe('setup')
  useRide.getState().start()
  await vi.advanceTimersByTimeAsync(100)
  expect(useRide.getState().stage).toBe('riding')
  const move = async (at: readonly number[]) => {
    await vi.advanceTimersByTimeAsync(1000)
    for (const ok of [...watchers.values()]) ok({ timestamp: Date.now(), coords: { longitude: at[0], latitude: at[1], accuracy: 5, speed: 20, heading: null } })
  }
  const running = () => ({ watchers: watchers.size, locks, listeners: page.listeners + doc.listeners - before.listeners, timers: vi.getTimerCount() - before.timers })
  return { useRide, usePlanner, route, move, running }
}
const NOTHING = { watchers: 0, locks: 0, listeners: 0, timers: 0 }

describe('what a ride leaves behind', () => {
  it('is nothing after ending it: no GPS, timers, speech, wake lock, listeners or stored ride', async () => {
    const { useRide, route, move, running } = await riding()
    for (const at of route.coordinates.slice(0, 20)) await move(at)
    expect(running()).toMatchObject({ watchers: 1, locks: 1 })
    expect([...stored.keys()].some((k) => k.includes('ride:v1'))).toBe(true)
    useRide.getState().end()
    await vi.advanceTimersByTimeAsync(5000)
    expect(running()).toEqual(NOTHING)
    expect(cancelled).toBeGreaterThan(0)
    expect([...stored.keys()].filter((k) => k.includes('ride:v1') || k.includes('ride-plan'))).toEqual([])
    expect(useRide.getState()).toMatchObject({ stage: 'none', ride: undefined, view: undefined })
  })

  it('is only the figures on the screen after arriving', async () => {
    const { useRide, route, move, running } = await riding()
    for (const at of route.coordinates) await move(at)
    expect(useRide.getState().view?.phase).toBe('arrived')
    await vi.advanceTimersByTimeAsync(15_000)
    expect(running()).toEqual(NOTHING)
    expect([...stored.keys()].filter((k) => k.includes('ride:v1'))).toEqual([])
  })

  it('keeps no sensors on while paused', async () => {
    const { useRide, route, move, running } = await riding()
    for (const at of route.coordinates.slice(0, 5)) await move(at)
    useRide.getState().pause()
    await vi.advanceTimersByTimeAsync(0)
    expect(running()).toMatchObject({ watchers: 0, locks: 0 })
    doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(60_000)
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange'))
    expect(running(), 'coming back does not end a pause').toMatchObject({ watchers: 0, locks: 0 })
    useRide.getState().end()
  })

  it('never touches the plan', async () => {
    const { useRide, usePlanner, route, move } = await riding()
    const { waypoints, criteria } = usePlanner.getState()
    const line = JSON.stringify(route.coordinates)
    for (const at of route.coordinates.slice(0, 30)) await move(at)
    useRide.getState().end()
    expect(usePlanner.getState()).toMatchObject({ waypoints, criteria })
    expect(usePlanner.getState().route).toBe(route)
    expect(JSON.stringify(route.coordinates)).toBe(line)
  })
})

describe('starting', () => {
  it('rides the route that was shown, also when the planner calculates again meanwhile', async () => {
    const { useRide, usePlanner, route } = await riding()
    useRide.getState().end()
    useRide.getState().prepare()
    usePlanner.setState({ route: undefined, routing: true })
    useRide.getState().start()
    expect(useRide.getState().stage).toBe('riding')
    expect(useRide.getState().ride?.plan.route).toBe(route)
    useRide.getState().end()
  })

  it('does nothing without a finished route', async () => {
    const { useRide, usePlanner } = await riding()
    useRide.getState().end()
    usePlanner.setState({ routing: true })
    useRide.getState().prepare()
    useRide.getState().start()
    expect(useRide.getState().stage).toBe('none')
  })
})

describe('leaving the page', () => {
  it('stores the ride the moment it is hidden, and starts afresh when it is back', async () => {
    const { useRide, route, move } = await riding()
    for (const at of route.coordinates.slice(0, 23)) await move(at)
    const key = [...stored.keys()].find((k) => k.includes('ride:v1'))!
    stored.set(key, 'old')
    doc.visibilityState = 'hidden'; doc.dispatchEvent(new Event('visibilitychange'))
    expect(stored.get(key)).toContain('progressM')
    const [first] = watchers.keys()
    await vi.advanceTimersByTimeAsync(20_000)
    doc.visibilityState = 'visible'; doc.dispatchEvent(new Event('visibilitychange'))
    expect([...watchers.keys()]).not.toContain(first)
    expect(watchers.size).toBe(1)
    expect(useRide.getState().view?.instruction).toEqual({ type: 'gps' })
    for (const at of route.coordinates.slice(40, 45)) await move(at)
    expect(useRide.getState().view?.phase).toBe('riding')
    useRide.getState().end()
  })
})
