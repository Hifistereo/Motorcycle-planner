import { bearing, destination, haversine } from '../../src/analysis/geo'
import { DEFAULT_CRITERIA } from '../../src/criteria/presets'
import type { RawFix } from '../../src/navigation/fixes'
import { Ride, type RideDeps, type RidePlan, type RideProgress } from '../../src/navigation/ride'
import { buildTrack, pointAt } from '../../src/navigation/track'
import type { NavigationData, Turn } from '../../src/navigation/turns'
import type { Position, RouteResult, Waypoint } from '../../src/types'

export type Request = Parameters<RideDeps['route']>[0]
export const ORIGIN: Position = [24.5, 57]

/** Metres east and north of a fixed place, so scenarios can be drawn on squared paper. */
export const place = (east: number, north: number): Position => {
  const up = destination(ORIGIN, 0, north)
  return destination(up, 90, east)
}
/** A line through corners, with a point at least every 20 m. */
export function line(...corners: [number, number][]): Position[] {
  const out: Position[] = [place(...corners[0]!)]
  for (let i = 1; i < corners.length; i++) {
    const [ax, ay] = corners[i - 1]!
    const [bx, by] = corners[i]!
    const steps = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 20))
    for (let s = 1; s <= steps; s++) out.push(place(ax + ((bx - ax) * s) / steps, ay + ((by - ay) * s) / steps))
  }
  return out
}

/** A calculated route along a line, with turns given as places on it. */
export function routeOf(coordinates: Position[], turns: (Omit<Turn, 'index'> & { at: Position })[] = [], extra: Partial<RouteResult> = {}): RouteResult {
  const track = buildTrack(coordinates)
  const navigation: NavigationData = {
    turns: turns.map(({ at, ...t }) => ({ ...t, index: nearest(coordinates, at) })).sort((a, b) => a.index - b.index),
    quality: turns.length ? 'complete' : 'none',
    times: track.cum.map((m) => m / 20),
  }
  return { coordinates, distance: track.total, duration: track.total / 20, segments: [], navigation, ...extra }
}

/** East 2 km, left, north 1 km, right, east 2 km. */
export const BENDS: [number, number][] = [[0, 0], [2000, 0], [2000, 1000], [4000, 1000]]
export const bends = () => routeOf(line(...BENDS), [
  { at: place(2000, 0), kind: 'left' }, { at: place(2000, 1000), kind: 'right' }])

const nearest = (coords: Position[], at: Position) => coords.reduce((best, c, i) => haversine(c, at) < haversine(coords[best]!, at) ? i : best, 0)

export const plan = (route: RouteResult, vias: Partial<Waypoint>[] = []): RidePlan => ({
  id: 'ride', criteria: { ...DEFAULT_CRITERIA, unpaved: 0 }, route,
  waypoints: [
    { id: 's', lon: route.coordinates[0]![0], lat: route.coordinates[0]![1], name: 'Start' },
    ...vias.map((v, i) => ({ id: `v${i}`, lon: 0, lat: 0, name: `Stop ${i + 1}`, ...v })),
    { id: 'f', lon: route.coordinates[route.coordinates.length - 1]![0], lat: route.coordinates[route.coordinates.length - 1]![1], name: 'Finish' },
  ],
})

/** Repeatable noise: the same scenario fails the same way every time. */
function noise(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296
    return (seed / 4294967296) * 2 - 1
  }
}

interface DriveOptions {
  /** Metres per second. */
  speed?: number
  accuracy?: number
  /** Largest error of a position, in metres. */
  error?: number
  /** Leave out speed and heading, as many phones do. */
  bare?: boolean
  /** Positions are lost along the way; time passes. */
  silent?: boolean
  each?: (replay: Replay) => void
}

/** Rides recorded paths through the real engine, one position a second on a clock of its own. */
export class Replay {
  now = 1_000_000
  online = true
  said: string[] = []
  requests: Request[] = []
  hushed = 0
  changes = 0
  ride: Ride
  at: Position | undefined
  /** Answers requests; `never` by default, like a server that does not reply. */
  answer: (req: Request) => Promise<RouteResult> = () => new Promise(() => {})
  private readonly random = noise(7)

  constructor(readonly plan: RidePlan, saved?: RideProgress) { this.ride = this.build(saved) }

  private build(saved?: RideProgress): Ride {
    return new Ride(this.plan, {
      route: (req) => { this.requests.push(req); return this.answer(req) },
      now: () => this.now, isOnline: () => this.online,
      say: (text) => this.said.push(text), hush: () => { this.hushed++ }, onChange: () => { this.changes++ },
    }, saved)
  }

  /** The page was thrown away and opened again. */
  reload(): RideProgress {
    const saved = JSON.parse(JSON.stringify(this.ride.save())) as RideProgress
    this.ride.close()
    this.ride = this.build(saved)
    return saved
  }

  get view() { return this.ride.view() }

  fix(at: Position, extra: Partial<RawFix> = {}): void {
    this.at = at
    this.ride.locate({ lon: at[0], lat: at[1], accuracy: 8, speed: 0, heading: null, time: this.now, ...extra })
  }

  async drive(path: Position[], { speed = 20, accuracy = 8, error = 4, bare = false, silent = false, each }: DriveOptions = {}): Promise<this> {
    const track = buildTrack(path)
    for (let m = 0; ; m = Math.min(track.total, m + speed)) {
      this.now += 1000
      const here = pointAt(track, m)
      const heading = bearing(pointAt(track, m - 5), pointAt(track, m + 5))
      const at = destination(destination(here, 0, this.random() * error), 90, this.random() * error)
      if (silent) this.ride.tick()
      else this.fix(at, { accuracy, speed: bare ? null : speed, heading: bare ? null : heading })
      await settle()
      each?.(this)
      if (m >= track.total) return this
    }
  }

  async wait(seconds: number): Promise<this> {
    for (let s = 0; s < seconds; s++) { this.now += 1000; this.ride.tick(); await settle() }
    return this
  }
}

/** Lets answered requests run to their end. */
export const settle = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
