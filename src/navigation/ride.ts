import { haversine, bearing } from '../analysis/geo'
import { surfaceClassOf } from '../analysis/waytags'
import type { RouteCriteria } from '../criteria/schema'
import { waypointIndices } from '../map/legIndex'
import type { RouteRequest } from '../routing/provider'
import { isShaping, type Position, type RouteResult, type Waypoint } from '../types'
import { Beside } from './beside'
import { FixFilter, Odometer, type Fix, type RawFix } from './fixes'
import { closeTogether, nextTurns, phraseFor, placeTurns, TurnAnnouncer, type PlacedTurn } from './guidance'
import {
  assessConnector, isClearlyGood, joinLimit, maxSkipM, REJOIN_BUDGET, rejoinTargets, rejoinWaypoints, suggestPlace, touchesAt,
  type Assessment, type Connector, type RejoinRequest,
} from './rejoin'
import { Snapper } from './snap'
import { buildTrack, matchTrack, pointAt, type Match, type Track } from './track'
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
  /** Missing in rides stored before these existed. */
  toStart?: boolean
  besideM?: number
  nearestStartM?: number
}

/**
 * Where the rider gets onto the route. `suggested` is a guess from the map:
 * nobody knows yet whether a road goes there, so only the straight line to it is
 * known. `confirmed` is the end of a road the server has calculated.
 */
export type Join =
  | { status: 'suggested'; at: Position; alongM: number; straightM: number }
  | { status: 'confirmed'; at: Position; alongM: number; roadM: number }

/**
 * `approach`: not on the route yet. `riding`: on the planned route.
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
  /** Where the phone says the rider is. */
  position?: Position
  /** Where to draw them, if they are clearly on the line being ridden. Decides nothing. */
  shownAt?: Position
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
  /** While not on the route. */
  join?: Join
  /** The stop that keeps the rider from joining further ahead. */
  heldStop?: string
  /** Going to the start by the rider's own wish. */
  toStart: boolean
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
/** Usable positions in a row before the server is asked on their account. */
const STEADY_FIXES = 3
/** Having found a road before, the rider has to go somewhere before the next is looked for. */
const MOVED_M = 100
/** So far from where a search failed, the next one may well succeed. */
const MOVED_FAR_M = 1000
/** Positions wander; the suggested place is not worked out again for that. */
const WANDER_M = 30
/** Going to the start, the route is looked for no further than this. */
const START_STRETCH_M = 300
/** Straight-line reach along the route for a rider who is far from the start. */
const MAX_REACH_M = 20_000
/** No road or route goes as straight as that. */
const REACH_FACTOR = 1.5
/** With no more of it ridden than this, the route has hardly begun. */
const BARELY_BEGUN_M = 2000
/** Where there is no road across any sooner, one may join this many times further on than usual. */
const FAR_WINDOWS = 3
/** Riding away from the start counts as leaving it behind only after this. */
const LEFT_START_M = 1000
/** Start and finish closer than this make a loop. */
const LOOP_M = 500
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

  private way: { connector: Connector; turns: PlacedTurn[]; alongM: number; slackM: number; off: number; turnsRound: boolean } | undefined
  /** Compared by identity: an answer to any other search than this one is out of date. */
  private search: { controller: AbortController } | undefined
  private status: SearchStatus = 'waiting'
  private nextSearchAt = 0
  private failures = 0
  private searches = 0
  private closed = false

  private toStart: boolean
  private beside: Beside
  private suggestion: { alongM: number; from: Position; held?: string } | undefined
  private readonly snapper = new Snapper()
  private shownAt: Position | undefined
  /** The last position was on the line being ridden. */
  private snapping = false
  /** Usable positions in a row. */
  private steady = 0
  /** Where the last search started, and whether it found a road. */
  /** Roads that the rider has ridden off again, one after the other, and how many of those began with turning round. */
  private ignored = { roads: 0, uTurns: 0 }
  private asked: { at: Position; found: boolean; endedAt: number } | undefined
  private readonly isLoop: boolean
  /** The closest the rider has been to the start: from there on they rode away from it. */
  private nearestStartM: number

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
    this.toStart = !this.started && saved?.toStart === true
    this.nearestStartM = saved?.nearestStartM ?? (this.started ? 0 : Infinity)
    this.beside = new Beside(this.track, this.progressM, Math.max(this.progressM, Math.min(this.track.total, saved?.besideM ?? 0)))
    this.isLoop = haversine(this.track.coords[0]!, this.track.coords[this.track.coords.length - 1]!) < LOOP_M
  }

  // --- inputs ----------------------------------------------------------------

  /** A position from the phone. */
  locate(raw: RawFix): void {
    if (this.closed || this.paused || this.phase === 'arrived') return
    const { fix, problem } = this.filter.accept(raw)
    if (!fix) {
      if (problem === 'inaccurate') {
        this.poor = { accuracy: raw.accuracy, time: this.deps.now() }
        this.steady = 0
        this.shownAt = undefined
        this.snapper.reset()
      }
      this.tick()
      return
    }
    const wasRiding = this.phase === 'riding'
    const before = this.progressM
    const now = this.deps.now()
    const gapS = this.seenAt === undefined ? 0 : (now - this.seenAt) / 1000
    this.seenAt = now
    this.fix = { ...fix, time: now, gapS }
    this.steady = gapS > 5 ? 1 : this.steady + 1
    this.shownAt = undefined
    this.snapping = false

    if (this.phase === 'riding') this.follow(this.fix)
    else this.recover(this.fix)

    // Nothing was seen of a gap, so the route tells how far the rider went.
    if (gapS > 10 && wasRiding && this.phase === 'riding') this.odometer.jumpTo(fix.at, Math.max(0, this.progressM - before))
    else this.odometer.add(fix)
    if (this.phase === 'off' || this.phase === 'approach' || this.phase === 'returning') this.lookAhead(this.fix)
    if (!this.snapping) this.snapper.reset()
    this.tick()
  }

  /** Called every second, and whenever something else may have changed. */
  tick(): void {
    if (this.closed) return
    const now = this.deps.now()
    if (!this.paused && this.phase !== 'arrived') this.elapsedMs += Math.max(0, now - this.tickedAt)
    this.tickedAt = now
    if (!this.paused) {
      if (this.usable()) this.maybeSearch(now)
      if (this.confident()) {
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
    this.steady = 0
    this.shownAt = undefined
    this.snapper.reset()
    this.deps.hush()
    this.tick()
  }

  /** The rider decides not to go to the next stop. The route itself stays as planned. */
  skipStop(): void {
    const stop = this.nextStop()
    if (!stop) return
    this.skipped.add(stop.index)
    if (this.phase === 'riding') this.deps.onChange()
    else this.reevaluate()
  }

  /** The rider wants the whole route from its start, and not to join it where that is best; or no longer does. */
  goToStart(wanted = true): void {
    if (this.phase !== 'approach' || this.toStart === wanted) return
    this.toStart = wanted
    this.reevaluate()
  }

  /**
   * What the rider wants has changed, so nothing found so far holds. Asked for
   * by hand, this does not wait for the pause between automatic searches.
   */
  private reevaluate(): void {
    this.dropWay()
    if (this.phase === 'returning') this.phase = 'off'
    this.suggestion = undefined
    this.asked = undefined
    this.ignored = { roads: 0, uTurns: 0 }
    this.failures = 0
    this.nextSearchAt = 0
    this.steady = Math.max(this.steady, this.usable() ? STEADY_FIXES : 0)
    this.off.since = -Infinity
    this.deps.hush()
    if (this.fix && this.usable()) this.lookAhead(this.fix)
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
      toStart: this.toStart, besideM: this.beside.alongM,
      ...(Number.isFinite(this.nearestStartM) ? { nearestStartM: this.nearestStartM } : {}),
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
    this.snap(track, fix, match)
    // Positions wobble; progress only goes back when the rider clearly did.
    if (match.alongM > this.progressM || this.progressM - match.alongM > 25) this.progressM = match.alongM
    // Too vague a position says that the rider is about here, not that they were there.
    if (fix.accuracy > CONFIDENT_ACCURACY_M) return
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

  private snap(track: Track, fix: Fix, match: Match): void {
    this.snapping = true
    this.shownAt = this.snapper.update(track, fix, match)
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
    this.beside = new Beside(this.track, this.progressM)
    this.ignored = { roads: 0, uTurns: 0 }
    this.suggestion = undefined
    this.asked = undefined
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
    const sure = fix.accuracy <= CONFIDENT_ACCURACY_M
    const stop = this.nextStop()
    if (sure && stop && haversine(fix.at, stop.at) <= STOP_REACH_M) this.visit(stop)

    if (sure && approaching && haversine(fix.at, this.track.coords[0]!) <= START_REACH_M) return this.rejoin(0)
    if (this.backOnRoute(fix)) return this.rejoin(this.run!.lastM)
    if (sure && !stop && !approaching && this.track.total - this.progressM < 1000 &&
      haversine(fix.at, this.track.coords[this.track.coords.length - 1]!) <= FINISH_REACH_M) return this.arrive()
    if (this.way) this.followWay(fix, this.way)
  }

  /** Whether the rider found the route again on their own and is riding it. */
  private backOnRoute(fix: Fix): boolean {
    if (fix.accuracy > CONFIDENT_ACCURACY_M) return false
    const { run, track } = this
    const match = matchTrack(track, fix.at, { fromM: this.progressM - 200, toM: Math.min(this.nextStop()?.alongM ?? Infinity, this.toStart ? START_STRETCH_M : this.furthest()),
      expectedM: run?.lastM ?? this.beside.alongM, maxTurnedDeg: 50, ...courseOf(fix) })
    if (!match || match.distanceM > OFF_ROUTE_M * 0.75 || match.turnedDeg === undefined) {
      this.run = undefined
      return false
    }
    const carriesOn = run && match.alongM > run.lastM - 20 && match.alongM - run.lastM < 60 + fix.speed * fix.gapS * 2
    this.run = carriesOn ? { fromM: run.fromM, lastM: match.alongM, fixes: run.fixes + 1 }
      : { fromM: match.alongM, lastM: match.alongM, fixes: 1 }
    const missedM = match.alongM - Math.max(this.progressM, this.beside.alongM)
    // Home on the last stretch of a loop is not the end of the ride if most of
    // it has not been ridden.
    const window = maxSkipM(track)
    if (this.isLoop && missedM > window && track.total - match.alongM < missedM) return false
    // Crossing the route far ahead, or a short stretch in common with it, is not
    // riding it. The more would be left out, the more it takes to be convinced.
    const needM = missedM <= 300 ? 25 : Math.min(400, 60 + missedM * 0.04)
    return this.run.fixes >= OFF_FIXES && this.run.lastM - this.run.fromM >= needM
  }

  /** Not on the route yet, or away from it again almost at once. */
  private early(): boolean {
    return this.phase === 'approach' || (this.phase !== 'riding' && this.progressM < Math.min(BARELY_BEGUN_M, this.track.total * 0.05))
  }

  /** Nobody who has hardly begun joins the second half, unless they have ridden beside the first. */
  private furthest(windows = 1): number {
    const { total } = this.track
    if (!this.early()) return total
    const besideM = this.beside.alongM
    return Math.min(total, Math.max(total / 2, besideM > total / 10 ? besideM + windows * maxSkipM(this.track) : 0))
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
      this.snap(track, fix, match)
      if (track.total - way.alongM <= 20 && fix.accuracy <= CONFIDENT_ACCURACY_M) this.rejoin(joinM)
      return
    }
    // Standing still, positions wander off a road that the rider is still on.
    const wanders = fix.course === undefined && (match?.distanceM ?? Infinity) < 150
    if (wanders || fix.accuracy > CONFIDENT_ACCURACY_M || ++way.off < OFF_FIXES) return
    this.ignored.roads++
    if (way.turnsRound) this.ignored.uTurns++
    this.dropWay()
    this.phase = this.started ? 'off' : 'approach'
    this.deps.hush()
  }

  private rejoin(alongM: number): void {
    const said = this.started ? 'You are back on the route.' : alongM < 100 ? 'Your route starts here.' : 'You are on the route.'
    this.joinedM = this.way ? alongM : -Infinity
    this.started = true
    this.nearestStartM = 0
    this.toStart = false
    this.suggestion = undefined
    this.snapper.reset()
    this.shownAt = undefined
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
    if (this.steady < STEADY_FIXES || !this.mayAskAgain(this.fix, now)) return
    if (this.phase === 'off' && now - this.off.since < PATIENCE_MS && this.straightM(this.fix) < CLEARLY_OFF_M) return
    void this.findWayBack(this.fix)
  }

  private mayAskAgain(fix: Fix, now: number): boolean {
    const { asked } = this
    const movedM = asked ? haversine(asked.at, fix.at) : Infinity
    if (asked?.found && movedM < Math.min(MOVED_FAR_M, MOVED_M * 2 ** Math.max(0, this.ignored.roads - 1))) return false
    if (now >= this.nextSearchAt) return true
    return !!asked && !asked.found && movedM >= MOVED_FAR_M && now - asked.endedAt >= COOLDOWN_MS
  }

  /** Follow how far the rider has got beside the route, and where joining it looks best now. */
  private lookAhead(fix: Fix): void {
    if (!this.toStart) this.beside.update(fix, this.odometer.metres, this.reach(fix, false))
    this.nearestStartM = Math.min(this.nearestStartM, haversine(fix.at, this.track.coords[0]!))
    const { suggestion } = this
    if (suggestion && haversine(suggestion.from, fix.at) < Math.max(WANDER_M, fix.accuracy)) return
    const alongM = suggestPlace(this.request(fix), suggestion?.alongM)
    const stop = this.nextStop()
    const held = stop && !this.toStart && suggestPlace(this.request(fix, false)) > stop.alongM + 300 ? stop.name : undefined
    this.suggestion = { alongM, from: fix.at, ...(held === undefined ? {} : { held }) }
  }

  /** How far along the route it is worth looking, whatever stops are on the way. */
  private reach(fix: Fix, withStops: boolean): number {
    const limitM = Math.min(this.furthest(), withStops ? this.nextStop()?.alongM ?? Infinity : Infinity)
    const besideM = Math.min(this.beside.alongM, limitM)
    return Math.min(limitM, Math.max(besideM + maxSkipM(this.track), this.awayFromStart(fix)))
  }

  /** Riders come from anywhere, so the further away they are, the more places are worth a look. */
  private awayFromStart(fix: Fix): number {
    return this.early() ? Math.min(MAX_REACH_M, haversine(fix.at, this.track.coords[0]!) * REACH_FACTOR) : 0
  }

  private request(fix: Fix, withStops = true): RejoinRequest {
    const { track, progressM: leftAtM } = this
    return { track, at: fix.at, leftAtM, criteria: this.plan.criteria, ...courseOf(fix),
      ...(this.toStart ? { limitM: Math.min(START_STRETCH_M, this.nextStop()?.alongM ?? Infinity) }
        : { limitM: this.reach(fix, withStops), besideM: this.beside.alongM, refused: this.ignored.uTurns, reachM: this.awayFromStart(fix),
          farthestM: Math.min(this.furthest(FAR_WINDOWS), this.nextStop()?.alongM ?? Infinity, this.beside.alongM + FAR_WINDOWS * maxSkipM(track)),
          ...(this.early() ? { awayM: Math.max(0, haversine(fix.at, track.coords[0]!) - this.nearestStartM - LEFT_START_M) } : {}) }) }
  }

  private async findWayBack(from: Fix): Promise<void> {
    const controller = new AbortController()
    const search = { controller }
    this.search = search
    this.status = 'searching'
    const request = this.request(from)
    const targets = this.toStart ? [0] : rejoinTargets(request, this.suggestion?.alongM)
    const budget = { remaining: REJOIN_BUDGET, used: 0 }
    let best: Assessment | undefined
    const [firstM] = targets
    const limitM = joinLimit(request)
    // Answers the client still remembers cost no budget, so the budget alone does
    // not end a search in which two places keep pointing at each other.
    const tried: number[] = []
    for (let target = targets.shift(); target !== undefined && budget.remaining > 0; target = targets.shift()) {
      tried.push(target)
      const asking = target <= limitM ? request : { ...request, limitM: target, reachM: target }
      try {
        const route = await this.deps.route({ waypoints: rejoinWaypoints(asking, target), criteria: this.plan.criteria,
          budget, signal: controller.signal, ...(from.course === undefined ? {} : { heading: from.course }) })
        // Cancelled, or overtaken by another search: this answer is about a place left long ago.
        if (this.search !== search) return
        const found = assessConnector(asking, route)
        if (found && (!best || found.cost < best.cost)) best = found
        const touchM = this.toStart ? undefined : touchesAt(request, route)
        if (touchM !== undefined && tried.every((alongM) => Math.abs(touchM - alongM) > 100)) {
          targets.unshift(touchM)
          continue
        }
        // Where the nearest place takes turning round, one well ahead may not.
        // Riders who have ridden on before are asked to even less.
        const farM = request.refused ? Math.max(limitM, request.farthestM ?? 0) : limitM
        if (found?.uTurns && target === firstM && farM - target > 700) targets.unshift(farM)
        if (best && isClearlyGood(best)) break
      } catch {
        if (this.search !== search) return
      }
    }
    this.search = undefined
    const now = this.deps.now()
    this.asked = { at: from.at, found: !!best, endedAt: now }
    if (!best) {
      this.failures++
      this.status = 'failed'
      this.nextSearchAt = now + Math.min(MAX_COOLDOWN_MS, COOLDOWN_MS * 2 ** this.failures)
      this.deps.onChange()
      return
    }
    this.failures = 0
    this.nextSearchAt = now + COOLDOWN_MS
    this.take(best, from)
    this.tick()
  }

  /** Start using a road back, unless the rider has moved off it while it was calculated. */
  private take({ connector, uTurns }: Assessment, from: Fix): void {
    const at = this.fix?.at ?? from.at
    const match = matchTrack(connector.track, at, { fromM: 0, toM: haversine(from.at, at) * 2 + 100 })
    const waited = haversine(from.at, at) < WAITED_M
    if (!match || (!waited && match.distanceM > WAITED_M)) {
      // Too late to be of use. The rider is somewhere else, so there is no need to go further before asking again.
      this.status = 'waiting'
      this.asked = undefined
      return
    }
    const { track, joinM, turns } = connector
    const own = placeTurns(track, turns, `back-${++this.searches}-`)
    // What comes right after joining belongs to the same list, so it is seen coming.
    const after = this.turns.filter((t) => t.alongM > joinM + 15).slice(0, 3)
      .map((t) => ({ ...t, alongM: track.total + t.alongM - joinM }))
    this.way = { connector, turns: [...own, ...after], alongM: match.alongM, off: 0, turnsRound: uTurns > 0,
      slackM: Math.max(0, match.distanceM) }
    if (this.phase === 'off') this.phase = 'returning'
    this.snapper.reset()
    this.deps.hush()
    // Which way that is, a vague position does not say.
    if (!this.confident()) return
    this.deps.say(this.started ? 'Follow this way back to your route.'
      : joinM < 100 ? 'Follow this way to the start.' : 'Follow this way to your route.', 'news')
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

  /** Whether it says at least which roads the rider is near. */
  private usable(): boolean {
    return this.confident() || (!!this.fix && this.gpsStatus() === 'poor' && !(this.poor && this.poor.time > this.fix.time &&
      this.deps.now() - this.poor.time < GPS_LOST_MS))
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
      const place = pointAt(this.track, this.suggestion?.alongM ?? this.progressM)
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
      ...(fix && this.shownAt ? { shownAt: this.shownAt } : {}),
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
      ...this.joinView(),
      toStart: this.toStart,
    }
  }

  private joinView(): Pick<RideView, 'join' | 'heldStop'> {
    const { way, suggestion, fix, track } = this
    if (this.phase === 'riding' || this.phase === 'arrived') return {}
    const held = suggestion?.held === undefined ? {} : { heldStop: suggestion.held }
    if (way) {
      const { joinM } = way.connector
      return { ...held, join: { status: 'confirmed', at: pointAt(track, joinM), alongM: joinM, roadM: way.connector.track.total - way.alongM } }
    }
    if (!suggestion || !fix) return held
    const at = pointAt(track, suggestion.alongM)
    return { ...held, join: { status: 'suggested', at, alongM: suggestion.alongM, straightM: haversine(fix.at, at) } }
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
