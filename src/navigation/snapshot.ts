import { isValidLonLat } from '../analysis/geo'
import { parseCriteria } from '../criteria/validate'
import { readStored, removeStored, writeStored } from '../state/deviceStorage'
import { asRecord } from '../state/preferences'
import type { RidePlan, RideProgress } from './ride'

/**
 * A ride under way, kept so that it survives the page being thrown away.
 *
 * The plan is large and never changes, so it is written once, to IndexedDB. The
 * progress is small and changes all the time. It goes to localStorage, because
 * only that is sure to be finished when the browser is about to drop the page.
 */
const DB = 'motorcycle-planner'
const STORE = 'rides'
const PLAN_ID = 'current'
const PROGRESS_KEY = 'ride:v1'
/** Used only where IndexedDB is missing or refuses. */
const PLAN_KEY = 'ride-plan:v1'
/** An unfinished ride from days ago is not one to resume. */
const MAX_AGE_MS = 48 * 3600_000
/** A database that never answers must not keep the rider waiting. */
const DB_TIMEOUT_MS = 3000

export interface StoredRide {
  plan: RidePlan
  progress: RideProgress
}

/** False when neither store took it: the ride then lasts only as long as the page. */
export async function saveRidePlan(plan: RidePlan): Promise<boolean> {
  // The server's full answer is only kept for debugging and doubles the size.
  const { raw: _raw, ...route } = plan.route
  const slim = { ...plan, route }
  try {
    await inStore('readwrite', (store) => store.put(slim, PLAN_ID))
    removeStored(PLAN_KEY)
    return true
  } catch {
    return writeStored(PLAN_KEY, slim)
  }
}

export function saveRideProgress(progress: RideProgress): boolean {
  return writeStored(PROGRESS_KEY, progress)
}

/** Whether there may be a ride to resume. Quick enough to ask before anything is drawn. */
export function mayHaveRide(): boolean {
  return readStored(PROGRESS_KEY) !== undefined
}

/** Undefined for none, one that is too old, and one that is damaged; those are cleared. */
export async function loadRide(now = Date.now()): Promise<StoredRide | undefined> {
  const progress = parseProgress(readStored(PROGRESS_KEY))
  const plan = progress && now - progress.savedAt < MAX_AGE_MS
    ? parsePlan(await inStore('readonly', (store) => store.get(PLAN_ID)).catch(() => undefined) ?? readStored(PLAN_KEY))
    : undefined
  if (plan && progress && plan.id === progress.rideId) return { plan, progress }
  await clearRide()
  return undefined
}

export async function clearRide(): Promise<void> {
  removeStored(PROGRESS_KEY)
  removeStored(PLAN_KEY)
  await inStore('readwrite', (store) => store.delete(PLAN_ID)).catch(() => undefined)
}

function inStore<T>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IndexedDB did not answer')), DB_TIMEOUT_MS)
    const fail = () => { clearTimeout(timer); reject(new Error('IndexedDB is not available')) }
    let open: IDBOpenDBRequest
    // Touching it throws where site data is blocked, and it is missing in some browsers.
    try { open = indexedDB.open(DB, 1) } catch { return fail() }
    open.onupgradeneeded = () => open.result.createObjectStore(STORE)
    open.onerror = open.onblocked = fail
    open.onsuccess = () => {
      const db = open.result
      try {
        const tx = db.transaction(STORE, mode)
        const request = work(tx.objectStore(STORE))
        tx.oncomplete = () => { clearTimeout(timer); db.close(); resolve(request.result) }
        tx.onabort = tx.onerror = () => { db.close(); fail() }
      } catch { db.close(); fail() }
    }
  })
}

// --- reading back ------------------------------------------------------------

const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const counts = (v: unknown): number[] => (Array.isArray(v) ? v.filter((n) => Number.isInteger(n) && n >= 0) : [])

function parseProgress(value: unknown): RideProgress | undefined {
  const p = asRecord(value)
  if (!p || typeof p.rideId !== 'string' || !isCount(p.savedAt) || !isCount(p.progressM)) return undefined
  return {
    rideId: p.rideId, savedAt: p.savedAt, progressM: p.progressM,
    onRoute: p.onRoute === true, started: p.started === true, paused: p.paused === true,
    visited: counts(p.visited), skipped: counts(p.skipped),
    riddenM: isCount(p.riddenM) ? p.riddenM : 0, elapsedMs: isCount(p.elapsedMs) ? p.elapsedMs : 0,
    ...(p.toStart === true ? { toStart: true } : {}), ...(isCount(p.besideM) ? { besideM: p.besideM } : {}),
    ...(isCount(p.nearestStartM) ? { nearestStartM: p.nearestStartM } : {}),
  }
}

/** Written by this app, so only what would break the ride is checked. */
function parsePlan(value: unknown): RidePlan | undefined {
  const plan = asRecord(value) as Partial<RidePlan> | undefined
  const criteria = parseCriteria(plan?.criteria)
  const coordinates = plan?.route?.coordinates
  if (!plan || typeof plan.id !== 'string' || !criteria || !Array.isArray(plan.waypoints) || plan.waypoints.length < 2) return undefined
  if (!Array.isArray(coordinates) || coordinates.length < 2 || !coordinates.every((c) => isValidLonLat(c?.[0], c?.[1]))) return undefined
  if (!plan.waypoints.every((w) => isValidLonLat(w?.lon, w?.lat))) return undefined
  const turns = plan.route!.navigation?.turns
  if (turns && !turns.every((t) => Number.isInteger(t?.index) && t.index >= 0 && t.index < coordinates.length)) return undefined
  return { id: plan.id, waypoints: plan.waypoints, criteria, route: { ...plan.route!, segments: plan.route!.segments ?? [] } }
}
