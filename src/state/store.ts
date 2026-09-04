import { create } from 'zustand'
import { analyseRoute, type RouteAnalysis } from '../analysis'
import { DEFAULT_CRITERIA, findPreset, PRESETS } from '../criteria/presets'
import { criteriaKey, type RouteCriteria } from '../criteria/schema'
import { BRouterClient } from '../routing/brouter/client'
import { RoutingError, type RoutingProvider } from '../routing/provider'
import { generateRoundTrip, type RoundTripCandidate } from '../generate/roundTrip'
import type { Direction, RouteResult, Waypoint } from '../types'
import { decodeState, encodeState } from './urlCodec'
import { loadSavedRoutes, persistSavedRoutes, type SavedRoute } from './storage'
import { defaultWaypointName } from '../io/gpx'

const ROUTE_DEBOUNCE_MS = 350

export interface GenerationState {
  running: boolean
  done: number
  total: number
  candidates: RoundTripCandidate[]
  error?: string
}

/** Nothing generating, nothing to show — optionally with the reason why. */
function idleGeneration(error?: string): GenerationState {
  return { running: false, done: 0, total: 0, candidates: [], ...(error ? { error } : {}) }
}

interface PlannerState {
  waypoints: Waypoint[]
  criteria: RouteCriteria
  presetId: string | undefined
  route: RouteResult | undefined
  analysis: RouteAnalysis | undefined
  routing: boolean
  error: string | undefined
  /** Set when the server ignores `profile:` overrides, which the UI must warn about. */
  degradedProfileParams: boolean
  /**
   * Bumped whenever waypoints arrive from somewhere other than the map itself —
   * a shared link, a GPX import, a saved route, an accepted loop. Without it the
   * map stays wherever it was and the route is off-screen, so a shared link
   * opens onto an empty map.
   */
  fitRequestId: number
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

  generate(req: { targetDistanceM: number; direction: Direction }): Promise<void>
  acceptCandidate(id: string): void
  dismissCandidates(): void

  saveCurrent(name: string): void
  loadSaved(id: string): void
  deleteSaved(id: string): void
  shareUrl(): string
  restoreFromUrl(): boolean
}

export interface PlannerStoreOptions {
  /** Defaults to a BRouterClient pointed at VITE_BROUTER_URL. */
  provider?: RoutingProvider
  debounceMs?: number
  loadRoutes?: () => SavedRoute[]
  persistRoutes?: (routes: SavedRoute[]) => void
}

function defaultProvider(): RoutingProvider {
  return new BRouterClient({
    baseUrl: import.meta.env.VITE_BROUTER_URL,
    store: typeof sessionStorage !== 'undefined' ? sessionStorage : undefined,
  })
}

/**
 * The routing lifecycle needs state that is not part of the rendered store —
 * the debounce timer, the in-flight abort controllers, whether the capability
 * probe has run. Keeping it in this closure rather than at module scope is what
 * lets a test build an isolated store with a fake provider; as module-level
 * `let`s there was no seam to inject through and no way to reset between cases.
 */
export function createPlannerStore(options: PlannerStoreOptions = {}) {
  const provider = options.provider ?? defaultProvider()
  const debounceMs = options.debounceMs ?? ROUTE_DEBOUNCE_MS
  const loadRoutes = options.loadRoutes ?? loadSavedRoutes
  const persistRoutes = options.persistRoutes ?? persistSavedRoutes

  let debounceTimer: ReturnType<typeof setTimeout> | undefined
  let inFlight: AbortController | undefined
  let generationAbort: AbortController | undefined
  let probed = false
  let nextId = 0
  const makeId = () => `wp-${Date.now().toString(36)}-${nextId++}`

  return create<PlannerState>((set, get) => {
    /** Re-route after a short pause so dragging a marker does not spam the server. */
    const scheduleRoute = () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => void runRoute(), debounceMs)
    }

    const cancelScheduledRoute = () => {
      if (debounceTimer) clearTimeout(debounceTimer)
      debounceTimer = undefined
    }

    const runRoute = async () => {
      const { waypoints, criteria } = get()
      cancelScheduledRoute()
      inFlight?.abort()

      if (waypoints.length < 2) {
        set({ route: undefined, analysis: undefined, routing: false, error: undefined })
        return
      }

      const controller = new AbortController()
      inFlight = controller
      set({ routing: true, error: undefined })

      try {
        const route = await provider.route({ waypoints, criteria, signal: controller.signal })
        if (controller.signal.aborted) return
        set({ route, analysis: analyseRoute(route), routing: false, error: undefined })
      } catch (err) {
        if (controller.signal.aborted) return
        const routingError = err instanceof RoutingError ? err : undefined
        if (routingError?.kind === 'aborted') return
        set({
          routing: false,
          error: routingError?.message ?? 'Routing failed. Check your connection and try again.',
        })
        return
      }

      await probeProfileParams(controller)
    }

    /**
     * Confirm once, against coordinates we know route, that the server really
     * honours the criteria we are sending. Silently ignored parameters would
     * otherwise look like a working app that never changes its answer.
     *
     * This is deliberately outside the routing try/catch: a probe that fails
     * says nothing about the route that just succeeded, and folding it in meant
     * a failure here replaced a drawn route with "Routing failed".
     */
    const probeProfileParams = async (controller: AbortController) => {
      if (probed || !provider.verifyProfileParams) return
      const { waypoints, criteria } = get()
      try {
        const supported = await provider.verifyProfileParams({
          waypoints,
          criteria,
          signal: controller.signal,
        })
        if (controller.signal.aborted) return
        probed = true
        if (!supported) set({ degradedProfileParams: true })
      } catch {
        // Leave `probed` false so a later route retries the check.
      }
    }

    const renameSequentially = (waypoints: Waypoint[]): Waypoint[] =>
      waypoints.map((w, i) => ({
        ...w,
        name: w.name && !isDefaultName(w.name) ? w.name : defaultWaypointName(i, waypoints.length),
      }))

    const commit = (waypoints: Waypoint[]) => {
      set({ waypoints: renameSequentially(waypoints) })
      scheduleRoute()
    }

    return {
      waypoints: [],
      criteria: DEFAULT_CRITERIA,
      presetId: matchPreset(DEFAULT_CRITERIA),
      route: undefined,
      analysis: undefined,
      routing: false,
      error: undefined,
      degradedProfileParams: false,
      fitRequestId: 0,
      generation: idleGeneration(),
      savedRoutes: loadRoutes(),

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
        // Both the pending debounce and the request already out have to go, or
        // the spinner they own is left running with nothing to finish it.
        cancelScheduledRoute()
        inFlight?.abort()
        inFlight = undefined
        set({
          waypoints: [],
          route: undefined,
          analysis: undefined,
          routing: false,
          error: undefined,
        })
      },

      setWaypoints(waypoints) {
        set((s) => ({
          waypoints: renameSequentially(waypoints),
          fitRequestId: s.fitRequestId + 1,
        }))
        scheduleRoute()
      },

      setCriteria(patch) {
        const criteria = { ...get().criteria, ...patch }
        set({ criteria, presetId: matchPreset(criteria) })
        scheduleRoute()
      },

      applyPreset(id) {
        const preset = findPreset(id)
        if (!preset) return
        set({ criteria: preset.criteria, presetId: preset.id })
        scheduleRoute()
      },

      async generate({ targetDistanceM, direction }) {
        const start = get().waypoints[0]
        if (!start) {
          set({ generation: idleGeneration('Place a start point on the map first.') })
          return
        }

        generationAbort?.abort()
        const controller = new AbortController()
        generationAbort = controller
        set({ generation: { running: true, done: 0, total: 0, candidates: [] } })

        try {
          const candidates = await generateRoundTrip(provider, {
            start,
            targetDistanceM,
            direction,
            criteria: get().criteria,
            signal: controller.signal,
            onProgress: (done, total) => {
              // A superseded or dismissed run must not keep writing progress
              // over the counters of whatever replaced it.
              if (controller.signal.aborted) return
              set((s) => ({ generation: { ...s.generation, done, total } }))
            },
          })
          if (controller.signal.aborted) return
          set({ generation: { running: false, done: 0, total: 0, candidates } })
        } catch (err) {
          if (controller.signal.aborted) return
          set({
            generation: idleGeneration(
              err instanceof Error ? err.message : 'Could not generate a loop.',
            ),
          })
        }
      },

      acceptCandidate(id) {
        const candidate = get().generation.candidates.find((c) => c.id === id)
        if (!candidate) return
        // An edit made just before generating can still have a request in the
        // air; without this it lands afterwards and overwrites the loop the
        // rider just accepted.
        cancelScheduledRoute()
        inFlight?.abort()
        inFlight = undefined
        set((s) => ({
          waypoints: renameSequentially(candidate.waypoints.map((w) => ({ ...w, id: makeId() }))),
          route: candidate.route,
          analysis: candidate.analysis,
          routing: false,
          error: undefined,
          generation: idleGeneration(),
          fitRequestId: s.fitRequestId + 1,
        }))
      },

      dismissCandidates() {
        generationAbort?.abort()
        set({ generation: idleGeneration() })
      },

      saveCurrent(name) {
        const { waypoints, criteria, route, analysis, savedRoutes } = get()
        if (waypoints.length < 2) return
        const entry: SavedRoute = {
          id: `route-${Date.now().toString(36)}`,
          name: name.trim() || 'Untitled route',
          savedAt: Date.now(),
          waypoints,
          criteria,
          ...(route ? { distance: route.distance } : {}),
          ...(analysis ? { twistiness: analysis.curvature.twistiness } : {}),
        }
        const next = [entry, ...savedRoutes]
        persistRoutes(next)
        set({ savedRoutes: next })
      },

      loadSaved(id) {
        const entry = get().savedRoutes.find((r) => r.id === id)
        if (!entry) return
        set((s) => ({
          criteria: entry.criteria,
          presetId: matchPreset(entry.criteria),
          fitRequestId: s.fitRequestId + 1,
        }))
        commit(entry.waypoints.map((w) => ({ ...w, id: makeId() })))
      },

      deleteSaved(id) {
        const next = get().savedRoutes.filter((r) => r.id !== id)
        persistRoutes(next)
        set({ savedRoutes: next })
      },

      shareUrl() {
        const { waypoints, criteria } = get()
        const url = new URL(window.location.href)
        url.hash = `r=${encodeState(waypoints, criteria)}`
        return url.toString()
      },

      restoreFromUrl() {
        const hash = window.location.hash.replace(/^#/, '')
        const encoded = new URLSearchParams(hash).get('r')
        if (!encoded) return false
        const restored = decodeState(encoded)
        if (!restored || restored.waypoints.length < 2) return false
        set((s) => ({
          criteria: restored.criteria,
          presetId: matchPreset(restored.criteria),
          fitRequestId: s.fitRequestId + 1,
        }))
        // Ids from the URL are positional and would collide across two
        // restores, leaving the map reusing a marker for a different point.
        commit(restored.waypoints.map((w) => ({ ...w, id: makeId() })))
        return true
      },
    }
  })
}

export const usePlanner = createPlannerStore()

/**
 * Which preset, if any, the current criteria correspond to. `criteriaKey` is
 * the stable key the routing cache already uses; comparing stringified objects
 * here meant the match depended on key insertion order.
 */
function matchPreset(criteria: RouteCriteria): string | undefined {
  const key = criteriaKey(criteria)
  return PRESETS.find((p) => criteriaKey(p.criteria) === key)?.id
}

const isDefaultName = (name: string) =>
  name === 'Start' || name === 'Finish' || /^Via \d+$/.test(name)
