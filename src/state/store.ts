import { create } from 'zustand'
import type { RouteAnalysis } from '../analysis'
import { DEFAULT_CRITERIA, PRESETS } from '../criteria/presets'
import type { RouteCriteria } from '../criteria/schema'
import { RoutingError } from '../routing/provider'
import { generateRoundTrip, type RoundTripCandidate } from '../generate/roundTrip'
import type { Direction, RouteResult, Waypoint, WaypointRole } from '../types'
import { isTooFar } from '../routing/reach'
import { router as provider } from './router'
import { decodeState, encodeState } from './urlCodec'
import { loadSavedRoutes, persistSavedRoutes, type SavedRoute } from './storage'
import { clearDraft, loadDraft, saveDraft } from './draft'
import { DEFAULT_TARGET_M, type LoopRequest, type Plan } from './plan'
import { loadCriteria, saveCriteria } from './preferences'
import { defaultWaypointName } from '../io/gpx'
import { countedOutAndBack } from '../generate/backtracking'
import { normaliseOptions, DEFAULT_ROUND_TRIP_OPTIONS, type RoundTripOptions } from '../generate/options'
import type { Backtracking } from '../generate/backtracking'
import { createEvaluator } from '../generate/evaluation'
import type { GenerationPhase } from '../generate/roundTrip'

const ROUTE_DEBOUNCE_MS = 350

export interface GenerationState {
  phase?: GenerationPhase
  /** When the search under way began. */
  startedAt?: number
  running: boolean
  done: number
  total: number
  candidates: RoundTripCandidate[]
  error?: string
}

interface ClearedPoints {
  waypoints: Waypoint[]
  heading: number | undefined
  /** They were in the page address, which has to get them back. */
  linked: boolean
}

/** A place the rider chose that the routing server could not plan to. */
export interface RefusedPoint {
  lon: number
  lat: number
  /** Its place among the points, and those points without it. */
  index: number
  others: Waypoint[]
}

/** What opening the page address led to. */
export type LinkResult = 'none' | 'invalid' | 'restored'

interface PlannerState extends LoopRequest {
  roundTripOptions: RoundTripOptions
  routeBacktracking: Backtracking | undefined
  setRoundTripOptions(patch: Partial<RoundTripOptions>): void
  waypoints: Waypoint[]
  criteria: RouteCriteria
  presetId: string | undefined
  route: RouteResult | undefined
  /** Departure bearing of an accepted loop. Editing its points makes it meaningless. */
  routeHeading: number | undefined
  analysis: RouteAnalysis | undefined
  routing: boolean
  error: string | undefined
  /** Set when the server ignores `profile:` overrides, which the UI must warn about. */
  degradedProfileParams: boolean
  generation: GenerationState
  savedRoutes: SavedRoute[]
  /**
   * Bumped when a whole plan arrives from somewhere other than taps on the map,
   * so the map knows to bring it into view. Ordinary edits leave the camera be.
   */
  fitRequest: number
  /** Where the next tap on the map inserts a stop, set by "+" in the list. */
  insertAt: number | undefined
  /** The points just cleared, until the next plan begins, so a stray tap costs nothing. */
  cleared: ClearedPoints | undefined
  /** The last point that was too far away to place; the plan is as it was. */
  refused: RefusedPoint | undefined
  /** The page address held a link that could not be read. */
  linkInvalid: boolean
  /** A shared plan is open while this device's own draft waits, untouched. */
  draftKept: boolean
  /** The browser would not store the draft. */
  storageFailed: boolean

  setLoopRequest(patch: Partial<LoopRequest>): void
  startInsert(index: number): void
  cancelInsert(): void
  /** Open the link in the page address, or failing that the draft. */
  openPage(): LinkResult
  dismissInvalidLink(): void
  openDraft(): void
  discardDraft(): void
  /** Back to a first visit, after stored data was cleared. */
  reset(): void

  addWaypoint(lon: number, lat: number): void
  insertWaypoint(index: number, lon: number, lat: number): void
  /** False when the place is too far; the point then stays where it was. */
  moveWaypoint(id: string, lon: number, lat: number): boolean
  dismissRefused(): void
  removeWaypoint(id: string): void
  reorderWaypoints(from: number, to: number): void
  /** Says whether a point must be visited. The route passes it either way, so it stays as it is. */
  setWaypointRole(id: string, role: WaypointRole): void
  clearWaypoints(): void
  undoClear(): void
  setWaypoints(waypoints: Waypoint[]): void

  setCriteria(patch: Partial<RouteCriteria>): void
  applyPreset(id: string): void

  recalculate(): void
  generate(req: { targetDistanceM: number; direction: Direction }): Promise<void>
  acceptCandidate(id: string): void
  dismissCandidates(): void

  /** False when the browser refused to store it; it then lasts only until reload. */
  saveCurrent(name: string): boolean
  loadSaved(id: string): void
  deleteSaved(id: string): void
  shareUrl(): string
}

let debounceTimer: ReturnType<typeof setTimeout> | undefined
let inFlight: AbortController | undefined
let generationAbort: AbortController | undefined
let probed = false
let nextId = 0
const makeId = () => `wp-${Date.now().toString(36)}-${nextId++}`

export const usePlanner = create<PlannerState>((set, get) => {
  /** Re-route after a short pause so dragging a marker does not spam the server. */
  const scheduleRoute = () => {
    inFlight?.abort()
    generationAbort?.abort()
    set({ route: undefined, routeBacktracking: undefined, analysis: undefined, error: undefined, routing: get().waypoints.length >= 2,
      generation: { running: false, done: 0, total: 0, candidates: [] } })
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => void runRoute(), ROUTE_DEBOUNCE_MS)
  }

  /** Starting a loop search drops a pending route; bring it back if no loop was chosen. */
  const resumeRoute = () => {
    const { route, routing, error, waypoints } = get()
    if (!route && !routing && !error && waypoints.length >= 2) void runRoute()
  }

  const runRoute = async () => {
    const { waypoints, criteria, routeHeading: heading } = get()
    inFlight?.abort()

    if (waypoints.length < 2) {
      set({ route: undefined, analysis: undefined, routing: false, error: undefined })
      return
    }

    const controller = new AbortController()
    inFlight = controller
    set({ routing: true, error: undefined })

    try {
      const route = await provider.route({ waypoints, criteria, signal: controller.signal,
        ...(heading !== undefined ? { heading } : {}) })
      if (controller.signal.aborted) return
      const evaluator = createEvaluator(controller.signal)
      try {
        const evaluated = await evaluator.evaluate(route).catch((err: unknown) => {
          if (controller.signal.aborted) throw err
          throw new RoutingError('The route was found, but analysing it failed. Try a shorter route.')
        })
        if (controller.signal.aborted) return
        set({ route, analysis: evaluated.analysis, routeBacktracking: evaluated.backtracking, routing: false, error: undefined })
      } finally { evaluator.close() }

      // Confirm once, against coordinates we know route, that the server really
      // honours the criteria we are sending. Silently ignored parameters would
      // otherwise look like a working app that never changes its answer.
      if (!probed) {
        probed = true
        // Requests go out one at a time. Unless this one is cancelled with the
        // route, a loop search waits behind it, and the check is due again.
        const supported = await provider.verifyProfileParams({ waypoints, criteria, signal: controller.signal })
        if (controller.signal.aborted) {
          probed = false
          return
        }
        if (!supported) {
          set({ degradedProfileParams: true })
          // The route on screen was calculated without the rider's criteria.
          void runRoute()
        }
      }
    } catch (err) {
      if (controller.signal.aborted) return
      const routingError = err instanceof RoutingError ? err : undefined
      if (routingError?.kind === 'aborted') return
      set({
        routing: false,
        error: routingError?.message ?? 'Routing failed. Check your connection and try again.',
      })
    }
  }

  /** Names follow the order. A ride has to start and finish somewhere, so its ends are stops. */
  const renameSequentially = (waypoints: Waypoint[]): Waypoint[] =>
    waypoints.map(({ role, ...w }, i) => ({
      ...w,
      name: w.name && !isDefaultName(w.name) ? w.name : defaultWaypointName(i, waypoints.length),
      ...(role === 'shaping' && i > 0 && i < waypoints.length - 1 ? { role } : {}),
    }))

  /** Editing the points makes a loop's heading meaningless, so only a stored loop passes one. */
  const commit = (waypoints: Waypoint[], heading?: number) => {
    set({ waypoints: renameSequentially(waypoints), routeHeading: heading, insertAt: undefined, cleared: undefined, refused: undefined })
    scheduleRoute()
    keepPlan()
    // The first request of a visit sends the server the routing profile. Doing
    // that while the rider places the next stop takes it out of their wait. If
    // it fails, the first route tries again and reports it.
    if (waypoints.length === 1) provider.capabilities().catch(() => undefined)
  }

  /** Place a point, unless the route would be longer than the server can calculate. */
  const place = (next: Waypoint[], index: number): boolean => {
    if (isTooFar(get().waypoints, next)) {
      const { lon, lat } = next[index]!
      set({ refused: { lon, lat, index, others: next.filter((_, i) => i !== index) } })
      return false
    }
    commit(next)
    return true
  }

  const currentPlan = (): Plan => {
    const { waypoints, criteria, roundTripOptions, targetDistanceM, direction, routeHeading: heading } = get()
    return { waypoints, criteria, roundTripOptions, targetDistanceM, direction, ...(heading !== undefined ? { heading } : {}) }
  }

  /** Show a stored or shared plan and route it once. Not an edit, so nothing is stored. */
  const showPlan = (plan: Plan) => {
    set((s) => ({
      waypoints: renameSequentially(plan.waypoints.map((w) => ({ ...w, id: makeId() }))),
      criteria: plan.criteria,
      presetId: matchPreset(plan.criteria),
      roundTripOptions: plan.roundTripOptions,
      targetDistanceM: plan.targetDistanceM,
      direction: plan.direction,
      routeHeading: plan.heading,
      insertAt: undefined,
      cleared: undefined,
      refused: undefined,
      fitRequest: s.fitRequest + 1,
    }))
    scheduleRoute()
  }

  /**
   * Store the rider's latest edit. While the page address holds a link it is
   * kept up to date, so a reload shows the edited plan and not the original.
   * A draft that is waiting behind a shared plan is never written over.
   */
  const keepPlan = () => {
    const plan = currentPlan()
    if (linkInAddress()) setAddress(plan.waypoints.length >= 2 ? `r=${encodePlan(plan)}` : '')
    if (!get().draftKept) set({ storageFailed: !saveDraft(plan) })
  }

  return {
    roundTripOptions: DEFAULT_ROUND_TRIP_OPTIONS,
    routeBacktracking: undefined,
    setRoundTripOptions(patch) {
      generationAbort?.abort()
      set({ roundTripOptions: normaliseOptions({ ...get().roundTripOptions, ...patch }),
        generation: { running: false, done: 0, total: 0, candidates: [] } })
      resumeRoute()
      keepPlan()
    },
    targetDistanceM: DEFAULT_TARGET_M,
    direction: 'any',
    setLoopRequest(patch) {
      set(patch)
      keepPlan()
    },
    fitRequest: 0,
    insertAt: undefined,
    cleared: undefined,
    refused: undefined,
    linkInvalid: false,
    draftKept: false,
    storageFailed: false,
    startInsert(index) { set({ insertAt: index, refused: undefined }) },
    cancelInsert() { set({ insertAt: undefined, refused: undefined }) },
    waypoints: [],
    criteria: DEFAULT_CRITERIA,
    presetId: 'curvy',
    route: undefined,
    routeHeading: undefined,
    analysis: undefined,
    routing: false,
    error: undefined,
    degradedProfileParams: false,
    generation: { running: false, done: 0, total: 0, candidates: [] },
    savedRoutes: loadSavedRoutes(),

    addWaypoint(lon, lat) {
      const { waypoints } = get()
      place([...waypoints, { id: makeId(), lon, lat }], waypoints.length)
    },

    insertWaypoint(index, lon, lat) {
      const next = [...get().waypoints]
      next.splice(index, 0, { id: makeId(), lon, lat })
      place(next, index)
    },

    moveWaypoint(id, lon, lat) {
      const { waypoints } = get()
      return place(waypoints.map((w) => (w.id === id ? { ...w, lon, lat } : w)), waypoints.findIndex((w) => w.id === id))
    },

    dismissRefused() { set({ refused: undefined }) },

    removeWaypoint(id) {
      commit(get().waypoints.filter((w) => w.id !== id))
    },

    reorderWaypoints(from, to) {
      const next = [...get().waypoints]
      const [moved] = next.splice(from, 1)
      if (!moved) return
      next.splice(to, 0, moved)
      commit(next)
    },

    setWaypointRole(id, role) {
      set({ waypoints: renameSequentially(get().waypoints.map((w) => (w.id === id ? { ...w, role } : w))) })
      keepPlan()
    },

    clearWaypoints() {
      const { waypoints, routeHeading: heading } = get()
      if (waypoints.length) set({ cleared: { waypoints, heading, linked: !!linkInAddress() } })
      if (debounceTimer) clearTimeout(debounceTimer)
      inFlight?.abort()
      generationAbort?.abort()
      set({ waypoints: [], insertAt: undefined, refused: undefined, routeHeading: undefined, route: undefined, routeBacktracking: undefined, analysis: undefined, error: undefined, routing: false,
        generation: { running: false, done: 0, total: 0, candidates: [] } })
      keepPlan()
    },

    undoClear() {
      const { cleared } = get()
      if (!cleared) return
      set((s) => ({ fitRequest: s.fitRequest + 1 }))
      commit(cleared.waypoints, cleared.heading)
      if (cleared.linked) setAddress(`r=${encodePlan(currentPlan())}`)
    },

    setWaypoints(waypoints) {
      set((s) => ({ fitRequest: s.fitRequest + 1 }))
      commit(waypoints)
    },

    setCriteria(patch) {
      const criteria = { ...get().criteria, ...patch }
      set({ criteria, presetId: matchPreset(criteria) })
      saveCriteria(criteria)
      scheduleRoute()
      keepPlan()
    },

    applyPreset(id) {
      const preset = PRESETS.find((p) => p.id === id)
      if (!preset) return
      set({ criteria: preset.criteria, presetId: preset.id })
      saveCriteria(preset.criteria)
      scheduleRoute()
      keepPlan()
    },

    recalculate() {
      if (debounceTimer) clearTimeout(debounceTimer)
      void runRoute()
    },

    async generate({ targetDistanceM, direction }) {
      const start = get().waypoints[0]
      if (!start) {
        set({
          generation: {
            running: false,
            done: 0,
            total: 0,
            candidates: [],
            error: 'Place a start point on the map first.',
          },
        })
        return
      }

      generationAbort?.abort()
      if (debounceTimer) clearTimeout(debounceTimer)
      inFlight?.abort()
      const controller = new AbortController()
      generationAbort = controller
      // A line that was still being recalculated is not this plan's route, and
      // must not pass for it if the search is cancelled.
      if (get().routing) set({ route: undefined, routeBacktracking: undefined, analysis: undefined })
      set({ routing: false, generation: { running: true, startedAt: Date.now(), done: 0, total: 0, candidates: [] } })

      try {
        const candidates = await generateRoundTrip(provider, {
          start,
          targetDistanceM,
          direction,
          criteria: get().criteria,
          options: get().roundTripOptions,
          signal: controller.signal,
          onProgress: (done, total) => {
            if (!controller.signal.aborted) set((s) => ({ generation: { ...s.generation, done, total } }))
          },
          onResults: (candidates, phase, used) => {
            if (!controller.signal.aborted) set((s) => ({ generation: { ...s.generation, candidates, phase, done: used, total: 8 } }))
          },
        })
        if (controller.signal.aborted) return
        set({ generation: { running: false, done: 0, total: 0, candidates } })
      } catch (err) {
        if (controller.signal.aborted) return
        set({
          generation: {
            running: false,
            done: 0,
            total: 0,
            candidates: [],
            error: err instanceof Error ? err.message : 'Could not generate a loop.',
          },
        })
        resumeRoute()
      }
    },

    acceptCandidate(id) {
      const candidate = get().generation.candidates.find((c) => c.id === id)
      if (!candidate || !candidate.withinOutAndBackLimit) return
      const allowed = get().roundTripOptions.allowOutAndBack ? get().roundTripOptions.maxOutAndBackM : 0
      if (countedOutAndBack(candidate.backtracking) > allowed + 0.01) return
      generationAbort?.abort()
      if (debounceTimer) clearTimeout(debounceTimer)
      inFlight?.abort()
      set({
        routing: false,
        error: undefined,
        waypoints: renameSequentially(candidate.waypoints.map((w) => ({ ...w, id: makeId() }))),
        route: candidate.route,
        routeHeading: candidate.heading,
        routeBacktracking: candidate.backtracking,
        analysis: candidate.analysis,
        generation: { running: false, done: 0, total: 0, candidates: [] },
        insertAt: undefined,
        refused: undefined,
        fitRequest: get().fitRequest + 1,
      })
      keepPlan()
    },

    dismissCandidates() {
      generationAbort?.abort()
      set({ generation: { running: false, done: 0, total: 0, candidates: [] } })
      resumeRoute()
    },

    saveCurrent(name) {
      const { waypoints, criteria, route, routeHeading, analysis, savedRoutes } = get()
      if (waypoints.length < 2) return false
      const entry: SavedRoute = {
        id: `route-${makeId()}`,
        name: name.trim() || 'Untitled route',
        savedAt: Date.now(),
        waypoints,
        criteria,
        roundTripOptions: get().roundTripOptions,
        targetDistanceM: get().targetDistanceM,
        direction: get().direction,
        ...(routeHeading !== undefined ? { heading: routeHeading } : {}),
        ...(route ? { distance: route.distance } : {}),
        ...(analysis ? { twistiness: analysis.curvature.twistiness } : {}),
      }
      const next = [entry, ...savedRoutes]
      set({ savedRoutes: next })
      return persistSavedRoutes(next)
    },

    loadSaved(id) {
      const entry = get().savedRoutes.find((r) => r.id === id)
      if (!entry) return
      set((s) => ({
        criteria: entry.criteria,
        presetId: matchPreset(entry.criteria),
        roundTripOptions: normaliseOptions(entry.roundTripOptions),
        targetDistanceM: entry.targetDistanceM ?? s.targetDistanceM,
        direction: entry.direction ?? s.direction,
        fitRequest: s.fitRequest + 1,
      }))
      commit(entry.waypoints.map((w) => ({ ...w, id: makeId() })), entry.heading)
    },

    deleteSaved(id) {
      const next = get().savedRoutes.filter((r) => r.id !== id)
      persistSavedRoutes(next)
      set({ savedRoutes: next })
    },

    shareUrl() {
      const url = new URL(window.location.href)
      url.hash = `r=${encodePlan(currentPlan())}`
      return url.toString()
    },

    openPage() {
      const encoded = linkInAddress()
      const link = encoded ? decodeState(encoded) : undefined
      const draft = loadDraft()

      if (link && link.waypoints.length >= 2) {
        const plan = { targetDistanceM: DEFAULT_TARGET_M, direction: 'any' as const, ...link }
        // The rider's own link, or a reload of one, is not somebody else's plan.
        set({ linkInvalid: false, draftKept: !!draft && encodePlan(draft) !== encodePlan(plan) })
        showPlan(plan)
        return 'restored'
      }

      if (encoded) {
        // Dropped from the address, or the next edit would look like its plan.
        setAddress('')
        set({ linkInvalid: true })
        // A bad link pasted into a tab that is already in use costs nothing.
        if (get().waypoints.length > 0) return 'invalid'
      }
      if (draft) {
        // Forward can lead here from a shared plan, and edits are the draft's again.
        set({ draftKept: false })
        showPlan(draft)
      } else {
        const criteria = loadCriteria()
        if (criteria) set({ criteria, presetId: matchPreset(criteria) })
      }
      return encoded ? 'invalid' : 'none'
    },

    dismissInvalidLink() { set({ linkInvalid: false }) },

    openDraft() {
      const draft = loadDraft()
      set({ draftKept: false })
      if (!draft) return
      // A new history entry, so Back returns to the shared plan.
      setAddress('', 'push')
      showPlan(draft)
    },

    discardDraft() {
      clearDraft()
      set({ draftKept: false })
    },

    reset() {
      if (debounceTimer) clearTimeout(debounceTimer)
      inFlight?.abort()
      generationAbort?.abort()
      setAddress('')
      set({ waypoints: [], routeHeading: undefined, route: undefined, routeBacktracking: undefined, analysis: undefined,
        error: undefined, routing: false, generation: { running: false, done: 0, total: 0, candidates: [] },
        criteria: DEFAULT_CRITERIA, presetId: matchPreset(DEFAULT_CRITERIA), roundTripOptions: DEFAULT_ROUND_TRIP_OPTIONS,
        targetDistanceM: DEFAULT_TARGET_M, direction: 'any', savedRoutes: [], insertAt: undefined, cleared: undefined, refused: undefined,
        linkInvalid: false, draftKept: false, storageFailed: false })
    },
  }
})

const encodePlan = ({ waypoints, criteria, roundTripOptions, ...extras }: Plan): string =>
  encodeState(waypoints, criteria, roundTripOptions, extras)

/** The plan in the page address, if any. Tests run the store without a page. */
function linkInAddress(): string | undefined {
  if (typeof window === 'undefined') return undefined
  return new URLSearchParams(window.location.hash.replace(/^#/, '')).get('r') || undefined
}

function setAddress(hash: string, mode: 'replace' | 'push' = 'replace'): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  url.hash = hash
  // An empty hash would leave a bare "#" behind.
  const next = hash ? url.toString() : url.toString().replace(/#$/, '')
  if (mode === 'push') history.pushState(null, '', next)
  else history.replaceState(null, '', next)
}

function matchPreset(criteria: RouteCriteria): string | undefined {
  return PRESETS.find((p) => JSON.stringify(p.criteria) === JSON.stringify(criteria))?.id
}

const isDefaultName = (name: string) =>
  name === 'Start' || name === 'Finish' || /^Via \d+$/.test(name)
