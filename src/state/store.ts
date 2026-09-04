import { create } from 'zustand'
import { analyseRoute, type RouteAnalysis } from '../analysis'
import { DEFAULT_CRITERIA, PRESETS } from '../criteria/presets'
import type { RouteCriteria } from '../criteria/schema'
import { BRouterClient } from '../routing/brouter/client'
import { RoutingError } from '../routing/provider'
import { generateRoundTrip, type RoundTripCandidate } from '../generate/roundTrip'
import type { Direction, RouteResult, Waypoint } from '../types'
import { decodeState, encodeState } from './urlCodec'
import { loadSavedRoutes, persistSavedRoutes, type SavedRoute } from './storage'
import { defaultWaypointName } from '../io/gpx'

const ROUTE_DEBOUNCE_MS = 350

const provider = new BRouterClient({
  baseUrl: import.meta.env['VITE_BROUTER_URL'] as string | undefined,
  store: typeof sessionStorage !== 'undefined' ? sessionStorage : undefined,
})

export interface GenerationState {
  running: boolean
  done: number
  total: number
  candidates: RoundTripCandidate[]
  error?: string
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

  recalculate(): void
  generate(req: { targetDistanceM: number; direction: Direction }): Promise<void>
  acceptCandidate(id: string): void
  dismissCandidates(): void

  saveCurrent(name: string): void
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
    if (debounceTimer) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => void runRoute(), ROUTE_DEBOUNCE_MS)
  }

  const runRoute = async () => {
    const { waypoints, criteria } = get()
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

      // Confirm once, against coordinates we know route, that the server really
      // honours the criteria we are sending. Silently ignored parameters would
      // otherwise look like a working app that never changes its answer.
      if (!probed) {
        probed = true
        const supported = await provider.verifyProfileParams({ waypoints, criteria })
        if (!supported) set({ degradedProfileParams: true })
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
    set({ waypoints: renameSequentially(waypoints) })
    scheduleRoute()
  }

  return {
    waypoints: [],
    criteria: DEFAULT_CRITERIA,
    presetId: 'curvy',
    route: undefined,
    analysis: undefined,
    routing: false,
    error: undefined,
    degradedProfileParams: false,
    fitRequestId: 0,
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
      inFlight?.abort()
      set({ waypoints: [], route: undefined, analysis: undefined, error: undefined })
    },

    setWaypoints(waypoints) {
      commit(waypoints)
      set((s) => ({ fitRequestId: s.fitRequestId + 1 }))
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
          onProgress: (done, total) =>
            set((s) => ({ generation: { ...s.generation, done, total } })),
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
      }
    },

    acceptCandidate(id) {
      const candidate = get().generation.candidates.find((c) => c.id === id)
      if (!candidate) return
      set((s) => ({
        waypoints: renameSequentially(candidate.waypoints.map((w) => ({ ...w, id: makeId() }))),
        route: candidate.route,
        analysis: candidate.analysis,
        generation: { running: false, done: 0, total: 0, candidates: [] },
        fitRequestId: s.fitRequestId + 1,
      }))
    },

    dismissCandidates() {
      generationAbort?.abort()
      set({ generation: { running: false, done: 0, total: 0, candidates: [] } })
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
      persistSavedRoutes(next)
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
      persistSavedRoutes(next)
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
