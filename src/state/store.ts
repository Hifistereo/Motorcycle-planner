import { create } from 'zustand'
import type { RouteAnalysis } from '../analysis'
import { DEFAULT_CRITERIA, PRESETS } from '../criteria/presets'
import type { RouteCriteria } from '../criteria/schema'
import { BRouterClient } from '../routing/brouter/client'
import { RoutingError } from '../routing/provider'
import { generateRoundTrip, type RoundTripCandidate } from '../generate/roundTrip'
import type { Direction, RouteResult, Waypoint } from '../types'
import { decodeState, encodeState } from './urlCodec'
import { loadSavedRoutes, persistSavedRoutes, type SavedRoute } from './storage'
import { defaultWaypointName } from '../io/gpx'
import { countedOutAndBack } from '../generate/backtracking'
import { normaliseOptions, DEFAULT_ROUND_TRIP_OPTIONS, type RoundTripOptions } from '../generate/options'
import type { Backtracking } from '../generate/backtracking'
import { createEvaluator } from '../generate/evaluation'
import type { GenerationPhase } from '../generate/roundTrip'

const ROUTE_DEBOUNCE_MS = 350

const provider = new BRouterClient({
  baseUrl: import.meta.env['VITE_BROUTER_URL'] as string | undefined,
  store: sessionStore(),
})

/** Merely reading `sessionStorage` throws when the browser blocks site data. */
function sessionStore(): Storage | undefined {
  try {
    return typeof sessionStorage !== 'undefined' ? sessionStorage : undefined
  } catch {
    return undefined
  }
}

export interface GenerationState {
  phase?: GenerationPhase
  running: boolean
  done: number
  total: number
  candidates: RoundTripCandidate[]
  error?: string
}

interface PlannerState {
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

  addWaypoint(lon: number, lat: number): void
  insertWaypoint(index: number, lon: number, lat: number): void
  moveWaypoint(id: string, lon: number, lat: number): void
  removeWaypoint(id: string): void
  reorderWaypoints(from: number, to: number): void
  clearWaypoints(): void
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
  restoreFromUrl(): boolean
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
        const supported = await provider.verifyProfileParams({ waypoints, criteria })
        if (!supported) {
          set({ degradedProfileParams: true })
          // The route on screen was calculated without the rider's criteria.
          if (!controller.signal.aborted) void runRoute()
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

  const renameSequentially = (waypoints: Waypoint[]): Waypoint[] =>
    waypoints.map((w, i) => ({
      ...w,
      name: w.name && !isDefaultName(w.name) ? w.name : defaultWaypointName(i, waypoints.length),
    }))

  const commit = (waypoints: Waypoint[]) => {
    set({ waypoints: renameSequentially(waypoints), routeHeading: undefined })
    scheduleRoute()
  }

  return {
    roundTripOptions: DEFAULT_ROUND_TRIP_OPTIONS,
    routeBacktracking: undefined,
    setRoundTripOptions(patch) {
      generationAbort?.abort()
      set({ roundTripOptions: normaliseOptions({ ...get().roundTripOptions, ...patch }),
        generation: { running: false, done: 0, total: 0, candidates: [] } })
      resumeRoute()
    },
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
    savedRoutes: typeof localStorage !== 'undefined' ? loadSavedRoutes() : [],

    addWaypoint(lon, lat) {
      commit([...get().waypoints, { id: makeId(), lon, lat }])
    },

    insertWaypoint(index, lon, lat) {
      const next = [...get().waypoints]
      next.splice(index, 0, { id: makeId(), lon, lat })
      commit(next)
    },

    moveWaypoint(id, lon, lat) {
      commit(get().waypoints.map((w) => (w.id === id ? { ...w, lon, lat } : w)))
    },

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

    clearWaypoints() {
      if (debounceTimer) clearTimeout(debounceTimer)
      inFlight?.abort()
      generationAbort?.abort()
      set({ waypoints: [], routeHeading: undefined, route: undefined, routeBacktracking: undefined, analysis: undefined, error: undefined, routing: false,
        generation: { running: false, done: 0, total: 0, candidates: [] } })
    },

    setWaypoints(waypoints) {
      commit(waypoints)
    },

    setCriteria(patch) {
      const criteria = { ...get().criteria, ...patch }
      set({ criteria, presetId: matchPreset(criteria) })
      scheduleRoute()
    },

    applyPreset(id) {
      const preset = PRESETS.find((p) => p.id === id)
      if (!preset) return
      set({ criteria: preset.criteria, presetId: preset.id })
      scheduleRoute()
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
      set({ routing: false, generation: { running: true, done: 0, total: 0, candidates: [] } })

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
      })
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
      set({ criteria: entry.criteria, presetId: matchPreset(entry.criteria), roundTripOptions: normaliseOptions(entry.roundTripOptions) })
      commit(entry.waypoints.map((w) => ({ ...w, id: makeId() })))
      // After commit, which clears it; routing only starts once the debounce ends.
      set({ routeHeading: entry.heading })
    },

    deleteSaved(id) {
      const next = get().savedRoutes.filter((r) => r.id !== id)
      persistSavedRoutes(next)
      set({ savedRoutes: next })
    },

    shareUrl() {
      const { waypoints, criteria } = get()
      const url = new URL(window.location.href)
      url.hash = `r=${encodeState(waypoints, criteria, get().roundTripOptions)}`
      return url.toString()
    },

    restoreFromUrl() {
      const hash = window.location.hash.replace(/^#/, '')
      const encoded = new URLSearchParams(hash).get('r')
      if (!encoded) return false
      const restored = decodeState(encoded)
      if (!restored || restored.waypoints.length < 2) return false
      set({ criteria: restored.criteria, presetId: matchPreset(restored.criteria), roundTripOptions: normaliseOptions(restored.roundTripOptions) })
      commit(restored.waypoints)
      return true
    },
  }
})

function matchPreset(criteria: RouteCriteria): string | undefined {
  return PRESETS.find((p) => JSON.stringify(p.criteria) === JSON.stringify(criteria))?.id
}

const isDefaultName = (name: string) =>
  name === 'Start' || name === 'Finish' || /^Via \d+$/.test(name)
