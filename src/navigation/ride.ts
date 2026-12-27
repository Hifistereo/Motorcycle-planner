import { haversine, bearing } from '../analysis/geo'
import { surfaceClassOf } from '../analysis/waytags'
import type { RouteCriteria } from '../criteria/schema'
import { waypointIndices } from '../map/legIndex'
import type { RouteRequest } from '../routing/provider'
import { isShaping, type Position, type RouteResult, type Waypoint } from '../types'
import { FixFilter, Odometer, type Fix, type RawFix } from './fixes'
import { closeTogether, nextTurns, phraseFor, placeTurns, TurnAnnouncer, type PlacedTurn } from './guidance'
import {
  assessConnector, isClearlyGood, REJOIN_BUDGET, rejoinTargets, rejoinWaypoints,
  type Assessment, type Connector, type RejoinRequest,
} from './rejoin'
import { buildTrack, matchTrack, pointAt, type Track } from './track'
import type { TurnQuality } from './turns'

/** What is being ridden. It never changes during a ride, whatever happens on the road. */
export interface RidePlan {
  id: string
  waypoints: Waypoint[]
  criteria: RouteCriteria
  route: RouteResult
}

/** Everything needed to carry on after the page was lost, besides the plan. */
export interface RideProgress {
  rideId: string
  savedAt: number
  progressM: number
  onRoute: boolean
  started: boolean
  /** Indices of waypoints. */
  visited: number[]
  skipped: number[]
  riddenM: number
  elapsedMs: number
  paused: boolean
}

/**
 * `approach`: not at the start yet. `riding`: on the planned route.
 * `off`: left it, no road back known. `returning`: on a calculated road back.
 */
export type RidePhase = 'approach' | 'riding' | 'off' | 'returning' | 'arrived'
export type GpsStatus = 'waiting' | 'good' | 'fair' | 'poor' | 'lost'

/** What the big panel says. Only `turn` is a road instruction. */
export type Instruction =
  | { type: 'turn'; turn: PlacedTurn; distanceM: number; text: string; then?: PlacedTurn }
  /** Nothing to do until the finish, or until the way back meets the route. */
  | { type: 'ahead'; what: 'finish' | 'route'; distanceM: number }
  /** No instructions in the data: only the line on the map can be followed. */
  | { type: 'line' }
  | { type: 'gps' }
  | { type: 'checking' }
  /** No road back is known. The straight line is a fact about the map, not a direction to ride. */
  | { type: 'lost-route'; search: SearchStatus; straightM: number; compass: string }
  | { type: 'paused' }
  | { type: 'arrived' }

export type SearchStatus = 'searching' | 'waiting' | 'offline' | 'failed'

export interface RideView {
  phase: RidePhase
  instruction: Instruction
  position?: Position
  course?: number
  speed: number
  gps: { status: GpsStatus; accuracy?: number }
  online: boolean
  progressM: number
  totalM: number
  /** Metres and seconds still to ride. The time is missing if the server gave none. */
  remainingM: number
  remainingS?: number
  riddenM: number
  elapsedMs: number
  paused: boolean
  nextStop?: { name: string; distanceM: number }
  stopsLeft: number
  unpaved?: { now: boolean; inM: number }
  quality: TurnQuality
  /** The road back, for the map. A new object only when it changes. */
  connector?: Connector
}

export interface RideDeps {
  route(req: Pick<RouteRequest, 'waypoints' | 'criteria' | 'heading' | 'budget' | 'signal'>): Promise<RouteResult>
  now(): number
  isOnline(): boolean
  /** Speak. A turn replaces an older turn; news waits for what is being said. */
  say(text: string, kind: 'turn' | 'news'): void
  /** Stop speaking: what is being said no longer holds. */
  hush(): void
  onChange(): void
}

/** Off the line by more than this, or by more than the position is uncertain. */
const OFF_ROUTE_M = 40
const MAX_OFF_ROUTE_M = 80
const OFF_FIXES = 3
const OFF_MS = 4000
/** Positions worse than this do not say which junction the rider is at. */
const CONFIDENT_ACCURACY_M = 50
const GPS_LOST_MS = 8000
const COOLDOWN_MS = 15_000
const MAX_COOLDOWN_MS = 120_000
/** Pulling into a filling station is not leaving the route. */
const CLEARLY_OFF_M = 80
const PATIENCE_MS = 12_000
/** Progress further than this in one step needs more than one position to back it. */
const LEAP_M = 120
const LEAP_FIXES = 3
const START_REACH_M = 35
/** A rider this close to where they were has not gone anywhere while waiting. */
const WAITED_M = 60
const STOP_REACH_M = 50
const FINISH_REACH_M = 30
const WRONG_WAY_DEG = 120

export class Ride {
  readonly track: Track
  private readonly turns: PlacedTurn[]
  private readonly quality: TurnQuality
  private readonly stops: { index: number; name: string; alongM: number; at: Position }[]
  private readonly unpaved: { fromM: number; toM: number }[]

  private filter = new FixFilter()
  private readonly odometer: Odometer
  private readonly announcer = new TurnAnnouncer()
  private readonly visited: Set<number>
  private readonly skipped: Set<number>

  private phase: RidePhase
  private progressM: number
  private started: boolean
  private paused: boolean
  private elapsedMs: number
  private tickedAt: number

  private fix: Fix | undefined
  /** When a position was last usable. Not reset with `fix`, so gaps can be measured. */
  private seenAt: number | undefined
  /** When the rider was last placed on the route, also across a reload. */
  private placedAt: number | undefined
  /** The last position that could not be used, for the accuracy display. */
  private poor: { accuracy: number; time: number } | undefined
  private off = { count: 0, since: 0 }
  private wrongWay: { fromM: Position; count: number } | undefined
  private leap: { alongM: number; count: number } | undefined
  /** Riding on the planned route again, but not for long enough to be sure. */
  private run: { fromM: number; lastM: number; fixes: number } | undefined
  /** The way back brought the rider onto the route here; the turn made there is done. */
  private joinedM = -Infinity

  private way: { connector: Connector; turns: PlacedTurn[]; alongM: number; slackM: number; off: number } | undefined
  private search: { controller: AbortController } | undefined
  private status: SearchStatus = 'waiting'
  private nextSearchAt = 0
  private failures = 0
  private searches = 0
  private closed = false

  constructor(readonly plan: RidePlan, private readonly deps: RideDeps, saved?: RideProgress) {
    const { route, waypoints } = plan
    this.track = buildTrack(route.coordinates)
    this.turns = placeTurns(this.track, route.navigation?.turns ?? [], 'route-')
    this.quality = route.navigation?.quality ?? 'none'
    const indices = waypointIndices(route.coordinates, waypoints)
    this.stops = waypoints.flatMap((w, index) => index === 0 || index === waypoints.length - 1 || isShaping(w) ? [] :
      [{ index, name: w.name ?? `Stop ${index}`, alongM: this.track.cum[indices[index]!]!, at: [w.lon, w.lat] as Position }])
    this.unpaved = unpavedStretches(route, this.track)

    this.progressM = Math.max(0, Math.min(this.track.total, saved?.progressM ?? 0))
    this.started = saved?.started ?? false
    this.phase = !this.started ? 'approach' : saved?.onRoute ? 'riding' : 'off'
    this.visited = new Set(saved?.visited)
    this.skipped = new Set(saved?.skipped)
    this.odometer = new Odometer(saved?.riddenM)
    this.elapsedMs = saved?.elapsedMs ?? 0
    this.paused = saved?.paused ?? false
    this.placedAt = saved?.savedAt
    this.tickedAt = deps.now()
  }

  // --- inputs ----------------------------------------------------------------

  /** A position from the phone. */
  locate(raw: RawFix): void {
    if (this.closed || this.paused || this.phase === 'arrived') return
    const { fix, problem } = this.filter.accept(raw)
    if (!fix) {
      if (problem === 'inaccurate') this.poor = { accuracy: raw.accuracy, time: this.deps.now() }
      this.tick()
      return
    }
    const wasRiding = this.phase === 'riding'
    const before = this.progressM
    const now = this.deps.now()
    const gapS = this.seenAt === undefined ? 0 : (now - this.seenAt) / 1000
    this.seenAt = now
    this.fix = { ...fix, time: now, gapS }

    if (this.phase === 'riding') this.follow(this.fix)
    else this.recover(this.fix)

    // Nothing was seen of a gap, so the route tells how far the rider went.
    if (gapS > 10 && wasRiding && this.phase === 'riding') this.odometer.jumpTo(fix.at, Math.max(0, this.progressM - before))
    else this.odometer.add(fix)
    this.tick()
  }

  /** Called every second, and whenever something else may have changed. */
  tick(): void {
    if (this.closed) return
    const now = this.deps.now()
    if (!this.paused && this.phase !== 'arrived') this.elapsedMs += Math.max(0, now - this.tickedAt)
    this.tickedAt = now
    if (!this.paused) {
      if (this.confident()) {
        this.maybeSearch(now)
        this.announce()
      } else if (this.fix && this.gpsStatus() === 'lost') this.deps.hush()
    }
    this.deps.onChange()
  }

  pause(): void {
    if (this.paused || this.phase === 'arrived') return
    this.tick()
    this.paused = true
    this.cancelSearch()
    this.deps.hush()
    this.deps.onChange()
  }

  resume(): void {
    if (!this.paused) return
    this.paused = false
    this.tickedAt = this.deps.now()
    // Wherever the motorcycle went while paused was not part of the ride.
    this.odometer.jumpTo(undefined)
    this.seenAt = undefined
    this.restartPositions()
    this.deps.onChange()
  }

  /** The page was in the background: positions stopped, and what was being said is out of date. */
  restartPositions(): void {
    this.filter = new FixFilter()
    this.fix = undefined
    this.poor = undefined
    this.off = { count: 0, since: 0 }
    this.wrongWay = undefined
    this.leap = undefined
    this.run = undefined
    this.deps.hush()
    this.tick()
  }

  /** The rider decides not to go to the next stop. The route itself stays as planned. */
  skipStop(): void {
    const stop = this.nextStop()
    if (!stop) return
    this.skipped.add(stop.index)
    // A search under way was limited by the stop that no longer counts.
    if (this.search) { this.cancelSearch(); this.status = 'waiting' }
    this.deps.onChange()
  }

  /** Do not ride to the start first: join the route further on. */
  skipStart(): void {
    if (this.phase !== 'approach') return
    const limit = Math.min(this.nextStop()?.alongM ?? Infinity, this.track.total / 2)
    const near = this.fix && matchTrack(this.track, this.fix.at, { fromM: 0, toM: limit })
    this.progressM = near?.alongM ?? 0
    this.started = true
    this.phase = 'off'
    this.dropWay()
    this.tick()
  }

  /** Ends all work. Nothing is said, asked or reported after this. */
  close(): void {
    this.cancelSearch()
    this.deps.hush()
    this.closed = true
  }

  save(): RideProgress {
    return {
      rideId: this.plan.id, savedAt: this.deps.now(), progressM: this.progressM, started: this.started,
      onRoute: this.phase === 'riding', visited: [...this.visited], skipped: [...this.skipped],
      riddenM: this.odometer.metres, elapsedMs: this.elapsedMs, paused: this.paused,
    }
  }

  // --- on the planned route ----------------------------------------------------

  private follow(fix: Fix): void {
    const { track } = this
    const limit = offLimit(fix)
    const sinceS = this.placedAt === undefined ? 0 : (fix.time - this.placedAt) / 1000
    const expectedM = this.progressM + fix.speed * Math.min(sinceS, 60)
    const look = (fromM: number, toM: number) => matchTrack(track, fix.at, { fromM, toM, expectedM, ...courseOf(fix) })

    // Close to where the rider should be first, so that a road which comes back
    // alongside is not mistaken for progress. Only then further afield.
    let match = look(this.progressM - 60, expectedM + LEAP_M)
    if (!match || match.distanceM > limit) {
      match = look(this.progressM - 150, this.reachAfter(sinceS))
      if (match && match.distanceM <= limit && match.alongM > expectedM + LEAP_M) {
        const carriesOn = this.leap && Math.abs(match.alongM - this.leap.alongM) < LEAP_M * 2
        this.leap = { alongM: match.alongM, count: carriesOn ? this.leap!.count + 1 : 1 }
        if (this.leap.count < LEAP_FIXES) return
      }
    }
    if (!match || match.distanceM > limit) return this.strayed(fix)

    if (this.ridesBack(fix, match.turnedDeg)) return this.leave()
    if (this.wrongWay) return
    this.leap = undefined
    this.off.count = 0
    this.placedAt = fix.time
    // Positions wobble; progress only goes back when the rider clearly did.
    if (match.alongM > this.progressM || this.progressM - match.alongM > 25) this.progressM = match.alongM
    this.passStops()
    if (track.total - this.progressM <= FINISH_REACH_M) this.arrive()
  }

  /** How far along the route the rider can be after not being seen for a while. */
  private reachAfter(seconds: number): number {
    if (seconds <= 10) {
      // Seen all along, so nobody got past a stop unnoticed.
      return Math.min(this.progressM + 400 + Math.max(0, seconds) * 50, (this.nextStop()?.alongM ?? Infinity) + 20)
    }
    const times = this.plan.route.navigation?.times
    if (!times) return this.progressM + 400 + seconds * 40
    const latest = (this.timeAt(this.progressM) ?? 0) + seconds * 1.6 + 30
    const index = times.findIndex((t) => t > latest)
    return index < 0 ? this.track.total : Math.max(this.progressM + 400, this.track.cum[index]!)
  }

  private strayed(fix: Fix): void {
    if (fix.accuracy > CONFIDENT_ACCURACY_M) return
    if (this.off.count++ === 0) this.off.since = fix.time
    if (this.off.count >= OFF_FIXES && fix.time - this.off.since >= OFF_MS) this.leave()
  }

  /** On the right road in the wrong direction, for long enough to be sure. */
  private ridesBack(fix: Fix, turnedDeg: number | undefined): boolean {
    const turning = this.turns.some((t) => t.kind === 'u-turn' && Math.abs(t.alongM - this.progressM) < 100)
    if (turnedDeg === undefined || turnedDeg < WRONG_WAY_DEG || turning || fix.accuracy > CONFIDENT_ACCURACY_M) {
      this.wrongWay = undefined
      return false
    }
    this.wrongWay = { fromM: this.wrongWay?.fromM ?? fix.at, count: (this.wrongWay?.count ?? 0) + 1 }
    return this.wrongWay.count >= OFF_FIXES && haversine(this.wrongWay.fromM, fix.at) >= 60
  }

  private leave(): void {
    this.phase = 'off'
    this.off = { count: OFF_FIXES, since: this.off.count ? this.off.since : this.deps.now() }
    this.wrongWay = undefined
    this.leap = undefined
    this.run = undefined
    this.status = 'waiting'
    this.deps.hush()
    this.deps.say('You have left the route.', 'news')
  }

  private passStops(): void {
    for (const stop of this.stops) {
      if (stop.alongM <= this.progressM + 15) this.visit(stop)
    }
  }

  private visit(stop: { index: number; name: string }): void {
    if (this.visited.has(stop.index)) return
    this.visited.add(stop.index)
    if (!this.skipped.has(stop.index)) this.deps.say(`Stop reached: ${stop.name}.`, 'news')
  }

  private nextStop() {
    return this.stops.find((s) => !this.visited.has(s.index) && !this.skipped.has(s.index))
  }

  private arrive(): void {
    this.phase = 'arrived'
    this.dropWay()
    this.deps.hush()
    this.deps.say('You have arrived.', 'news')
  }

  // --- away from the planned route ---------------------------------------------

  private recover(fix: Fix): void {
    const approaching = this.phase === 'approach'
    const stop = this.nextStop()
    if (stop && haversine(fix.at, stop.at) <= STOP_REACH_M) this.visit(stop)

    if (approaching && haversine(fix.at, this.track.coords[0]!) <= START_REACH_M) return this.rejoin(0)
    if (this.backOnRoute(fix, approaching)) return this.rejoin(this.run!.lastM)
    if (!stop && !approaching && this.track.total - this.progressM < 1000 &&
      haversine(fix.at, this.track.coords[this.track.coords.length - 1]!) <= FINISH_REACH_M) return this.arrive()
    if (this.way) this.followWay(fix, this.way)
  }

  /** Whether the rider found the route again on their own and is riding it. */
  private backOnRoute(fix: Fix, approaching: boolean): boolean {
    if (fix.accuracy > CONFIDENT_ACCURACY_M) return false
    const toM = Math.min(this.nextStop()?.alongM ?? Infinity, approaching ? this.track.total / 2 : this.track.total)
    const { run } = this
    const match = matchTrack(this.track, fix.at, { fromM: this.progressM - 200, toM,
      expectedM: run?.lastM ?? this.progressM, maxTurnedDeg: 50, ...courseOf(fix) })
    if (!match || match.distanceM > OFF_ROUTE_M * 0.75 || match.turnedDeg === undefined) {
      this.run = undefined
      return false
    }
    const carriesOn = run && match.alongM > run.lastM - 20 && match.alongM - run.lastM < 60 + fix.speed * fix.gapS * 2
    this.run = carriesOn ? { fromM: run.fromM, lastM: match.alongM, fixes: run.fixes + 1 }
      : { fromM: match.alongM, lastM: match.alongM, fixes: 1 }
    // Crossing the route far ahead, or a short stretch in common with it, is not
    // riding it. The more would be left out, the more it takes to be convinced.
    const skippedM = match.alongM - this.progressM
    const needM = skippedM <= 300 ? 25 : Math.min(400, 60 + skippedM * 0.04)
    return this.run.fixes >= OFF_FIXES && this.run.lastM - this.run.fromM >= needM
  }

  private followWay(fix: Fix, way: NonNullable<Ride['way']>): void {
    const { track, joinM } = way.connector
    const match = matchTrack(track, fix.at, { fromM: way.alongM - 60, toM: way.alongM + 400 + fix.speed * fix.gapS,
      expectedM: way.alongM + fix.speed * fix.gapS, ...courseOf(fix) })
    const limit = offLimit(fix)
    if (match && match.distanceM <= limit + way.slackM) {
      if (match.distanceM <= limit) way.slackM = 0
      way.off = 0
      way.alongM = Math.max(way.alongM, match.alongM)
      if (track.total - way.alongM <= 20) this.rejoin(joinM)
      return
    }
    if (fix.accuracy > CONFIDENT_ACCURACY_M || ++way.off < OFF_FIXES) return
    this.dropWay()
    this.phase = this.started ? 'off' : 'approach'
    this.deps.hush()
  }

  private rejoin(alongM: number): void {
    const said = this.started ? 'You are back on the route.' : 'Your route starts here.'
    this.joinedM = this.phase === 'returning' ? alongM : -Infinity
    this.started = true
    this.phase = 'riding'
    this.progressM = alongM
    this.placedAt = this.deps.now()
    this.off.count = 0
    this.run = undefined
    this.failures = 0
    this.dropWay()
    this.deps.hush()
    this.deps.say(said, 'news')
    this.passStops()
  }

  private dropWay(): void {
    this.cancelSearch()
    this.way = undefined
    this.status = 'waiting'
  }

  private cancelSearch(): void {
    this.search?.controller.abort()
    this.search = undefined
  }

  // --- finding a road back -------------------------------------------------------

  private maybeSearch(now: number): void {
    if (this.way || this.search || !this.fix || (this.phase !== 'off' && this.phase !== 'approach')) return
    if (!this.deps.isOnline()) { this.status = 'offline'; return }
    if (this.status === 'offline') this.status = 'waiting'
    if (now < this.nextSearchAt) return
    if (this.phase === 'off' && now - this.off.since < PATIENCE_MS && this.straightM(this.fix) < CLEARLY_OFF_M) return
    void this.findWayBack(this.fix)
  }

  private async findWayBack(from: Fix): Promise<void> {
    const controller = new AbortController()
    const search = { controller }
    this.search = search
    this.status = 'searching'
    const request: RejoinRequest = {
      track: this.track, at: from.at, leftAtM: this.progressM, criteria: this.plan.criteria, ...courseOf(from),
      // To the start means to the start; a loop's far end next to it does not count.
      limitM: this.phase === 'approach' ? Math.min(300, this.nextStop()?.alongM ?? 300) : this.nextStop()?.alongM ?? this.track.total,
    }
    const budget = { remaining: REJOIN_BUDGET, used: 0 }
    let best: Assessment | undefined
    for (const target of this.phase === 'approach' ? [0] : rejoinTargets(request)) {
      if (budget.remaining <= 0) break
      try {
        const route = await this.deps.route({ waypoints: rejoinWaypoints(request, target), criteria: this.plan.criteria,
          budget, signal: controller.signal, ...(from.course === undefined ? {} : { heading: from.course }) })
        // Cancelled, or overtaken by another search: this answer is about a place left long ago.
        if (this.search !== search) return
        const found = assessConnector(request, route)
        if (found && (!best || found.cost < best.cost)) best = found
        if (best && isClearlyGood(best)) break
      } catch {
        if (this.search !== search) return
      }
    }
    this.search = undefined
    const now = this.deps.now()
    if (!best) {
      this.failures++
      this.status = 'failed'
      this.nextSearchAt = now + Math.min(MAX_COOLDOWN_MS, COOLDOWN_MS * 2 ** this.failures)
      this.deps.onChange()
      return
    }
    this.failures = 0
    this.nextSearchAt = now + COOLDOWN_MS
    this.take(best.connector, from)
    this.tick()
  }

  /** Start using a road back, unless the rider has moved off it while it was calculated. */
  private take(connector: Connector, from: Fix): void {
    const at = this.fix?.at ?? from.at
    const match = matchTrack(connector.track, at, { fromM: 0, toM: haversine(from.at, at) * 2 + 100 })
    const waited = haversine(from.at, at) < WAITED_M
    if (!match || (!waited && match.distanceM > WAITED_M)) { this.status = 'waiting'; return }
    const { track, joinM, turns } = connector
    const own = placeTurns(track, turns, `back-${++this.searches}-`)
    // What comes right after joining belongs to the same list, so it is seen coming.
    const after = this.turns.filter((t) => t.alongM > joinM + 15).slice(0, 3)
      .map((t) => ({ ...t, alongM: track.total + t.alongM - joinM }))
    this.way = { connector, turns: [...own, ...after], alongM: match.alongM, off: 0,
      slackM: Math.max(0, match.distanceM) }
    if (this.phase === 'off') this.phase = 'returning'
    this.deps.hush()
    this.deps.say(this.started ? 'Follow this way back to your route.' : 'Follow this way to the start.', 'news')
  }

  private straightM(fix: Fix): number {
    return matchTrack(this.track, fix.at, { fromM: this.progressM - 200, toM: this.progressM + 3000 })?.distanceM ?? Infinity
  }

  // --- output --------------------------------------------------------------------

  private gpsStatus(): GpsStatus {
    const now = this.deps.now()
    if (this.poor && now - this.poor.time < GPS_LOST_MS && (!this.fix || this.poor.time > this.fix.time)) return 'poor'
    if (!this.fix) return 'waiting'
    if (now - this.fix.time > GPS_LOST_MS) return 'lost'
    return this.fix.accuracy <= 20 ? 'good' : this.fix.accuracy <= CONFIDENT_ACCURACY_M ? 'fair' : 'poor'
  }

  /** Whether the position is good enough to say which junction comes next. */
  private confident(): boolean {
    const status = this.gpsStatus()
    return status === 'good' || status === 'fair'
  }

  /** Turns still ahead on the line being ridden, with the distance to each from here. */
  private ahead(): { turns: PlacedTurn[]; alongM: number } {
    if (this.way) return { turns: nextTurns(this.way.turns, this.way.alongM), alongM: this.way.alongM }
    const turns = nextTurns(this.turns, Math.max(this.progressM, this.joinedM + 15))
    return { turns, alongM: this.progressM }
  }

  /** Whether it is clear enough where on the line the rider is. */
  private guiding(): boolean {
    if (this.way) return this.way.off < 2
    return this.phase === 'riding' && this.off.count < 2 && !this.leap && !this.wrongWay
  }

  private announce(): void {
    if (!this.guiding()) return
    const { turns, alongM } = this.ahead()
    const due = this.announcer.next(turns, alongM, this.fix?.speed ?? 0)
    if (due) this.deps.say(due.text, 'turn')
  }

  private instruction(): Instruction {
    if (this.phase === 'arrived') return { type: 'arrived' }
    if (this.paused) return { type: 'paused' }
    if (!this.confident()) return { type: 'gps' }
    if (!this.way && this.phase !== 'riding') {
      const near = this.phase === 'approach' ? undefined
        : matchTrack(this.track, this.fix!.at, { fromM: this.progressM, toM: this.progressM + 3000 })
      const place = pointAt(this.track, near?.alongM ?? this.progressM)
      return { type: 'lost-route', search: this.status, straightM: haversine(this.fix!.at, place),
        compass: compassOf(bearing(this.fix!.at, place)) }
    }
    if (!this.guiding()) return { type: 'checking' }
    const { turns: [turn, after], alongM } = this.ahead()
    if (turn) {
      const close = after && after.alongM - turn.alongM <= Math.max(250, closeTogether(this.fix!.speed))
      return { type: 'turn', turn, distanceM: Math.max(0, turn.alongM - alongM), text: phraseFor(turn), ...(close ? { then: after } : {}) }
    }
    if (this.way) return { type: 'ahead', what: 'route', distanceM: this.way.connector.track.total - this.way.alongM }
    return this.quality === 'none' ? { type: 'line' } : { type: 'ahead', what: 'finish', distanceM: this.track.total - this.progressM }
  }

  /** Planned seconds from the start to a place on the route. */
  private timeAt(alongM: number): number | undefined {
    const { navigation, duration } = this.plan.route
    const times = navigation?.times
    if (!times) return duration === undefined ? undefined : (duration * alongM) / (this.track.total || 1)
    let lo = 0
    let hi = times.length - 1
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1
      if (this.track.cum[mid]! <= alongM) lo = mid
      else hi = mid
    }
    const length = this.track.cum[hi]! - this.track.cum[lo]!
    return times[lo]! + (length ? ((times[hi]! - times[lo]!) * (alongM - this.track.cum[lo]!)) / length : 0)
  }

  view(): RideView {
    const { track, way, fix } = this
    const arrived = this.phase === 'arrived'
    // On a way back, what is left is that road and then the route from where it joins.
    const wayLeftM = way ? way.connector.track.total - way.alongM : 0
    const fromM = way ? way.connector.joinM : this.progressM
    const remainingM = arrived ? 0 : wayLeftM + track.total - fromM
    const total = this.timeAt(track.total)
    const wayS = way ? ((way.connector.route.duration ?? 0) * wayLeftM) / (buildLength(way.connector) || 1) : 0
    const stop = this.nextStop()
    const status = this.gpsStatus()
    const accuracy = status === 'poor' && this.poor ? this.poor.accuracy : fix?.accuracy
    const unpaved = this.phase === 'riding' ? this.unpaved.find((u) => u.toM > this.progressM + 20) : undefined
    return {
      phase: this.phase,
      instruction: this.instruction(),
      ...(fix ? { position: fix.at } : {}),
      ...(fix?.course === undefined ? {} : { course: fix.course }),
      speed: arrived ? 0 : status === 'good' || status === 'fair' ? fix!.speed : 0,
      gps: { status, ...(accuracy === undefined ? {} : { accuracy }) },
      online: this.deps.isOnline(),
      progressM: arrived ? track.total : this.progressM,
      totalM: track.total,
      remainingM,
      ...(total === undefined ? {} : { remainingS: arrived ? 0 : wayS + total - this.timeAt(fromM)! }),
      riddenM: this.odometer.metres,
      elapsedMs: this.elapsedMs,
      paused: this.paused,
      ...(stop ? { nextStop: { name: stop.name, distanceM: Math.max(0, wayLeftM + stop.alongM - fromM) } } : {}),
      stopsLeft: this.stops.filter((s) => !this.visited.has(s.index) && !this.skipped.has(s.index)).length,
      ...(unpaved && unpaved.fromM - this.progressM < 1000
        ? { unpaved: { now: unpaved.fromM <= this.progressM, inM: Math.max(0, unpaved.fromM - this.progressM) } } : {}),
      quality: this.quality,
      ...(way ? { connector: way.connector } : {}),
    }
  }
}

const offLimit = (fix: Fix) => Math.max(OFF_ROUTE_M, Math.min(MAX_OFF_ROUTE_M, fix.accuracy * 1.5))
const courseOf = (fix: Fix) => (fix.course === undefined ? {} : { course: fix.course })
/** The server's time is for its whole answer, a little of which lies beyond the join. */
const buildLength = ({ route, track }: Connector) => Math.max(route.distance, track.total)

const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west']
const compassOf = (deg: number) => COMPASS[Math.round(deg / 45) % 8]!

/** Unpaved parts of the route, short interruptions joined up. */
function unpavedStretches(route: RouteResult, track: Track): { fromM: number; toM: number }[] {
  const out: { fromM: number; toM: number }[] = []
  for (const s of route.segments) {
    if (surfaceClassOf(s.tags) !== 'unpaved') continue
    const fromM = track.cum[s.startIndex] ?? 0
    const last = out[out.length - 1]
    if (last && fromM - last.toM < 100) last.toM = fromM + s.distance
    else out.push({ fromM, toM: fromM + s.distance })
  }
  return out.filter((u) => u.toM - u.fromM >= 100)
}
