import { create } from 'zustand'
import { isDark } from '../navigation/daylight'
import { watchRider, type PositionProblem } from '../navigation/position'
import { Ride, type RidePlan, type RideProgress, type RideView } from '../navigation/ride'
import { clearRide, loadRide, mayHaveRide, saveRidePlan, saveRideProgress, type StoredRide } from '../navigation/snapshot'
import { Speaker, type VoiceStatus } from '../navigation/speech'
import { ScreenLock, type WakeStatus } from '../navigation/wakeLock'
import type { TurnQuality } from '../navigation/turns'
import { readStored, writeStored } from './deviceStorage'
import { asRecord } from './preferences'
import { isRouteReady } from './routeReady'
import { router } from './router'
import { usePlanner } from './store'

export type Display = 'auto' | 'day' | 'night'

/**
 * `found`: an unfinished ride from before is waiting for a decision.
 * `setup`: the sheet shown before starting. `riding`: until the rider closes
 * the ride screen, so it covers having arrived too.
 */
export type RideStage = 'none' | 'found' | 'setup' | 'riding'

interface RideState {
  stage: RideStage
  view: RideView | undefined
  ride: Ride | undefined
  found: { progressM: number; totalM: number; savedAt: number } | undefined
  /** Quality of the instructions of the route about to be ridden. */
  quality: TurnQuality
  muted: boolean
  voice: VoiceStatus
  wake: WakeStatus
  /** False when the browser would not store the ride: a reload then loses it. */
  kept: boolean
  problem: PositionProblem | undefined
  display: Display
  night: boolean

  /** Look for an unfinished ride. True while the rider has to decide about one. */
  findUnfinished(): Promise<boolean>
  resumeFound(): void
  discardFound(): void
  prepare(): void
  cancel(): void
  testVoice(): void
  start(): void
  pause(): void
  resume(): void
  skipStop(): void
  skipStart(): void
  /** After the rider allowed the location in the browser settings. */
  retryPosition(): void
  setMuted(muted: boolean): void
  setDisplay(display: Display): void
  /** Stop riding, or close the screen after arriving. Nothing is left running. */
  end(): void
}

const PREFS_KEY = 'ride-prefs:v1'
const TICK_MS = 1000
const SAVE_EVERY_MS = 5000
const DARKNESS_EVERY_MS = 60_000
/** A glance at a notification does not need a fresh start of the positions. */
const AWAY_MS = 5000

let stored: StoredRide | undefined
/** Takes down everything the ride has running. */
let release: (() => void) | undefined
let speaker: Speaker | undefined

function loadPrefs(): { muted: boolean; display: Display } {
  const p = asRecord(readStored(PREFS_KEY))
  return { muted: p?.muted === true, display: p?.display === 'day' || p?.display === 'night' ? p.display : 'auto' }
}

export const useRide = create<RideState>((set, get) => {
  const voice = (): Speaker => (speaker ??= new Speaker((status) => set({ voice: status }), get().muted))

  const silence = () => {
    speaker?.close()
    speaker = undefined
  }

  const begin = (plan: RidePlan, saved?: RideProgress) => {
    release?.()
    const say = voice()
    let stopWatch: () => void = () => undefined
    let savedAt = 0
    let darknessAt = 0
    let hiddenAt: number | undefined
    let finished = false

    const lock = new ScreenLock((wake) => set({ wake }))
    const store = () => {
      savedAt = Date.now()
      if (!finished && !saveRideProgress(ride.save())) set({ kept: false })
    }
    const watch = () => {
      stopWatch()
      stopWatch = watchRider(
        (fix) => { if (get().problem) set({ problem: undefined }); ride.locate(fix) },
        (problem) => set({ problem }),
      )
    }
    const show = () => {
      const view = ride.view()
      const now = Date.now()
      if (now - darknessAt > DARKNESS_EVERY_MS && view.position) {
        darknessAt = now
        set({ night: isNight(get().display, view.position) })
      }
      set({ view })
      if (view.phase === 'arrived' && !finished) finish()
      else if (now - savedAt >= SAVE_EVERY_MS) store()
    }

    const ride = new Ride(plan, {
      route: (req) => router.route(req),
      now: () => Date.now(),
      isOnline: () => navigator.onLine !== false,
      say: (text, kind) => say.say(text, kind),
      hush: () => say.hush(),
      onChange: () => show(),
    }, saved)

    const timer = setInterval(() => ride.tick(), TICK_MS)
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        hiddenAt = Date.now()
        say.hush()
        store()
        return
      }
      const away = hiddenAt === undefined ? 0 : Date.now() - hiddenAt
      hiddenAt = undefined
      if (ride.view().paused) return
      lock.hold()
      // Phones stop reporting positions in the background, some of them for good.
      if (away > AWAY_MS) ride.restartPositions()
      watch()
    }
    const onConnection = () => ride.tick()
    const onLeave = () => store()
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onLeave)
    window.addEventListener('online', onConnection)
    window.addEventListener('offline', onConnection)

    const stopSensors = () => { stopWatch(); stopWatch = () => undefined; lock.release() }
    const stopAll = () => {
      stopSensors()
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onLeave)
      window.removeEventListener('online', onConnection)
      window.removeEventListener('offline', onConnection)
    }
    /** Arrived: the figures stay on screen, but there is nothing left to do or to resume. */
    const finish = () => {
      finished = true
      stopAll()
      void clearRide()
    }

    release = () => {
      finished = true
      stopAll()
      ride.close()
      silence()
      release = undefined
      sensors = undefined
    }
    sensors = { start: () => { lock.hold(); watch() }, stop: stopSensors, store }

    set({ stage: 'riding', ride, view: ride.view(), problem: undefined, found: undefined, wake: 'off',
      night: isNight(get().display, plan.route.coordinates[0]!) })
    if (!ride.view().paused) sensors.start()
    store()
  }

  let sensors: { start(): void; stop(): void; store(): void } | undefined

  return {
    stage: 'none',
    view: undefined,
    ride: undefined,
    found: undefined,
    quality: 'none',
    ...loadPrefs(),
    voice: 'unknown',
    wake: 'off',
    kept: true,
    problem: undefined,
    night: false,

    async findUnfinished() {
      if (!mayHaveRide()) return false
      stored = await loadRide()
      if (!stored) return false
      const { plan, progress } = stored
      set({ stage: 'found', found: { progressM: progress.progressM, totalM: plan.route.distance, savedAt: progress.savedAt } })
      return true
    },

    resumeFound() {
      if (!stored) return
      const { plan, progress } = stored
      stored = undefined
      set({ kept: true })
      // Stopped by the reload or by the rider, it goes on with this tap.
      begin(plan, { ...progress, paused: false })
      voice().say('Ride resumed.', 'news')
    },

    discardFound() {
      stored = undefined
      set({ stage: 'none', found: undefined })
      void clearRide()
    },

    prepare() {
      const planner = usePlanner.getState()
      if (!isRouteReady(planner)) return
      set({ stage: 'setup', voice: 'unknown', problem: undefined, quality: planner.route!.navigation?.quality ?? 'none' })
    },

    cancel() {
      silence()
      set({ stage: 'none' })
    },

    testVoice() {
      if (get().muted) get().setMuted(false)
      const say = voice()
      say.hush()
      say.say('Voice test. In 300 meters, turn right.', 'turn')
    },

    start() {
      const planner = usePlanner.getState()
      if (!isRouteReady(planner)) return set({ stage: 'none' })
      const { waypoints, criteria, route } = planner
      const plan: RidePlan = { id: `ride-${Date.now().toString(36)}`, waypoints, criteria, route: route! }
      set({ kept: true })
      begin(plan)
      // Speaking within the tap is what allows iPhones to speak later on their own.
      voice().say('Ride started. Ride safely.', 'news')
      void saveRidePlan(plan).then((kept) => { if (!kept) set({ kept: false }) })
    },

    pause() {
      get().ride?.pause()
      sensors?.stop()
      sensors?.store()
    },

    resume() {
      get().ride?.resume()
      sensors?.start()
      sensors?.store()
    },

    retryPosition() { sensors?.start() },
    skipStop() { get().ride?.skipStop() },
    skipStart() { get().ride?.skipStart() },

    setMuted(muted) {
      set({ muted })
      voice().setMuted(muted)
      writeStored(PREFS_KEY, { muted, display: get().display })
    },

    setDisplay(display) {
      const at = get().view?.position ?? get().ride?.track.coords[0]
      set({ display, night: isNight(display, at) })
      writeStored(PREFS_KEY, { muted: get().muted, display })
    },

    end() {
      release?.()
      void clearRide()
      set({ stage: 'none', ride: undefined, view: undefined, problem: undefined, voice: 'unknown', wake: 'off' })
    },
  }
})

function isNight(display: Display, at: readonly [number, number, number?] | undefined): boolean {
  if (display !== 'auto') return display === 'night'
  return !!at && isDark([at[0], at[1]], new Date())
}
