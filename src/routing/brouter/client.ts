import type { ProviderCapabilities, RouteRequest, RoutingProvider } from '../provider'
import { RoutingError } from '../provider'
import type { RouteResult } from '../../types'
import { criteriaKey } from '../../criteria/schema'
import { profileParams } from './params'
import { MOTORCYCLE_PROFILE_TEXT } from './profileText'
import { bakeProfile, hashText } from './bake'
import { parseBRouterGeoJson } from './parse'

const DEFAULT_BASE_URL = 'https://brouter.de/brouter'
/** Politeness gap between requests to a shared public server. */
const MIN_REQUEST_GAP_MS = 250
const MAX_RETRIES = 3
const RETRY_BASE_DELAY_MS = 500
/**
 * Dragging a marker produces a new URL per position, so an unbounded cache
 * grows for the whole life of the page. Recent routes are the ones worth
 * keeping — an undo, or a drag that lands back where it started.
 */
const MAX_CACHED_ROUTES = 50

export interface BRouterClientOptions {
  baseUrl?: string
  fetchImpl?: typeof fetch
  /** Session-scoped cache for the uploaded profile id and the capability probe. */
  store?: Pick<Storage, 'getItem' | 'setItem'>
  /** Politeness gap between requests. Lower it only for a server you own. */
  minRequestGapMs?: number
}

/**
 * Talks to a BRouter HTTP server.
 *
 * motorcycle.brf is not one of BRouter's stock profiles, so it has to be
 * uploaded once per server (POST /brouter/profile -> `custom_<id>`). After
 * that, criteria changes ride along as `profile:<var>` query overrides and cost
 * a single GET — no re-upload per slider move. Servers too old for those
 * overrides fall back to uploading a profile with the values baked in.
 */
export class BRouterClient implements RoutingProvider {
  readonly name = 'brouter'
  private readonly baseUrl: string
  private readonly doFetch: typeof fetch
  private readonly store: Pick<Storage, 'getItem' | 'setItem'> | undefined
  private caps: Promise<ProviderCapabilities> | undefined
  private readonly routeCache = new Map<string, RouteResult>()
  private readonly minRequestGapMs: number
  private queue: Promise<unknown> = Promise.resolve()
  private lastRequestAt = 0
  /** Baked-profile ids by criteria key, for the no-param fallback path. */
  private readonly bakedProfiles = new Map<string, string>()

  constructor(opts: BRouterClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
    this.doFetch = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.store = opts.store
    this.minRequestGapMs = opts.minRequestGapMs ?? MIN_REQUEST_GAP_MS
  }

  capabilities(): Promise<ProviderCapabilities> {
    this.caps ??= this.resolveCapabilities().catch((err: unknown) => {
      // Otherwise a server that happened to be down at page load poisons every
      // later request for the lifetime of the client, even once it recovers.
      this.caps = undefined
      throw err
    })
    return this.caps
  }

  async route(req: RouteRequest): Promise<RouteResult> {
    if (req.waypoints.length < 2) {
      throw new RoutingError('A route needs at least two waypoints', 'no-route')
    }
    const caps = await this.capabilities()
    const params = profileParams(req.criteria)

    let profileId = caps.profileId
    let query = params
    if (!caps.profileParams) {
      profileId = await this.bakedProfileId(req.criteria, params)
      query = {}
    }

    const url = this.routeUrl(req, profileId, query)
    const cached = this.routeCache.get(url)
    if (cached) {
      // Re-insert so the most recently used entry is the last to be evicted.
      this.routeCache.delete(url)
      this.routeCache.set(url, cached)
      return cached
    }

    const json = await this.getJson(url, req.signal)
    const result = parseBRouterGeoJson(json)
    this.cacheRoute(url, result)
    return result
  }

  private cacheRoute(url: string, result: RouteResult): void {
    // A Map iterates in insertion order, so the first key is the oldest.
    while (this.routeCache.size >= MAX_CACHED_ROUTES) {
      const oldest = this.routeCache.keys().next().value
      if (oldest === undefined) break
      this.routeCache.delete(oldest)
    }
    this.routeCache.set(url, result)
  }

  // --- capability negotiation ---------------------------------------------

  private async resolveCapabilities(): Promise<ProviderCapabilities> {
    const profileId = await this.ensureProfileUploaded()
    const cacheKey = `mp:params:${hashText(this.baseUrl)}`
    const remembered = this.store?.getItem(cacheKey)
    if (remembered === '1' || remembered === '0') {
      return { profileParams: remembered === '1', profileId }
    }
    // Probing needs a real routable pair, which we do not have yet; assume the
    // documented behaviour and let the first route call verify it.
    return { profileParams: true, profileId }
  }

  /**
   * Confirm the server honours `profile:` overrides, using a pair of requests
   * that differ only in `maxSpeed`. Any route that takes time will report a
   * different `total-time` if the override landed, which keeps the probe
   * independent of what the local road network looks like.
   */
  async verifyProfileParams(req: RouteRequest): Promise<boolean> {
    const caps = await this.capabilities()
    const cacheKey = `mp:params:${hashText(this.baseUrl)}`
    const remembered = this.store?.getItem(cacheKey)
    if (remembered === '1' || remembered === '0') return remembered === '1'

    let supported: boolean
    try {
      const slow = await this.getJson(
        this.routeUrl(req, caps.profileId, { maxSpeed: '25' }),
        req.signal,
      )
      const fast = await this.getJson(
        this.routeUrl(req, caps.profileId, { maxSpeed: '250' }),
        req.signal,
      )
      supported = timeOf(slow) !== timeOf(fast)
    } catch {
      // A failed probe says nothing about the server; keep the optimistic path.
      return true
    }

    this.store?.setItem(cacheKey, supported ? '1' : '0')
    this.caps = Promise.resolve({ ...caps, profileParams: supported })
    return supported
  }

  // --- profile upload ------------------------------------------------------

  private async ensureProfileUploaded(): Promise<string> {
    const key = `mp:profile:${hashText(this.baseUrl + MOTORCYCLE_PROFILE_TEXT)}`
    const remembered = this.store?.getItem(key)
    if (remembered) return remembered
    const id = await this.uploadProfile(MOTORCYCLE_PROFILE_TEXT)
    this.store?.setItem(key, id)
    return id
  }

  private async bakedProfileId(
    criteria: Parameters<typeof criteriaKey>[0],
    params: Record<string, string>,
  ): Promise<string> {
    const key = criteriaKey(criteria)
    const existing = this.bakedProfiles.get(key)
    if (existing) return existing
    const id = await this.uploadProfile(bakeProfile(MOTORCYCLE_PROFILE_TEXT, params))
    this.bakedProfiles.set(key, id)
    return id
  }

  private async uploadProfile(text: string): Promise<string> {
    const res = await this.enqueue(() =>
      this.doFetch(`${this.baseUrl}/profile`, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        body: text,
      }),
    )
    if (!res.ok) {
      throw new RoutingError(`Profile upload failed (HTTP ${res.status})`, 'profile')
    }
    const body = (await res.json()) as { profileid?: string; error?: string }
    if (body.error) throw new RoutingError(body.error, 'profile')
    if (!body.profileid) throw new RoutingError('Profile upload returned no id', 'profile')
    return body.profileid
  }

  // --- plumbing ------------------------------------------------------------

  private routeUrl(
    req: RouteRequest,
    profileId: string,
    params: Record<string, string>,
  ): string {
    const lonlats = req.waypoints.map((w) => `${round6(w.lon)},${round6(w.lat)}`).join('|')
    const q = new URLSearchParams({
      lonlats,
      profile: profileId,
      alternativeidx: String(req.alternativeIdx ?? 0),
      format: 'geojson',
    })
    if (req.heading !== undefined) q.set('heading', String(Math.round(req.heading)))
    for (const [k, v] of Object.entries(params)) q.set(`profile:${k}`, v)
    return `${this.baseUrl}?${q.toString()}`
  }

  private async getJson(url: string, signal?: AbortSignal): Promise<unknown> {
    let lastError: unknown
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      if (signal?.aborted) throw new RoutingError('Request cancelled', 'aborted')
      let retryable = false
      try {
        const res = await this.enqueue(() => this.doFetch(url, signal ? { signal } : {}))
        if (res.status === 429 || res.status >= 500) {
          // Busy or broken right now: worth asking again in a moment.
          lastError = new RoutingError(`BRouter is busy (HTTP ${res.status})`, 'server')
          retryable = true
        } else {
          const text = await res.text()
          // Any other non-OK status is the server rejecting the request itself.
          // Repeating it cannot help, and used to cost a shared public server
          // three requests and the rider three and a half seconds.
          if (!res.ok) throw new RoutingError(serverMessage(text, res.status), 'server')
          // BRouter reports routing failures as plain text with a 200 status.
          if (!text.trimStart().startsWith('{')) {
            throw new RoutingError(serverMessage(text, res.status), 'no-route')
          }
          try {
            return JSON.parse(text)
          } catch {
            throw new RoutingError('The routing server sent a malformed response', 'server')
          }
        }
      } catch (err) {
        // Only the retryable path above sets lastError without throwing, so any
        // RoutingError arriving here was raised deliberately and is final.
        if (err instanceof RoutingError) throw err
        if (isAbort(err)) throw new RoutingError('Request cancelled', 'aborted')
        // A transport-level failure — DNS, connection reset — is worth another go.
        lastError = err
        retryable = true
      }
      if (!retryable) break
      // Only wait when another attempt is actually coming.
      if (attempt < MAX_RETRIES - 1) await delay(2 ** attempt * RETRY_BASE_DELAY_MS)
    }
    throw lastError instanceof RoutingError
      ? lastError
      : new RoutingError('Could not reach the routing server', 'network')
  }

  /** Serialise requests with a small gap so we stay a good citizen on a shared server. */
  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(async () => {
      const wait = this.lastRequestAt + this.minRequestGapMs - Date.now()
      if (wait > 0) await delay(wait)
      this.lastRequestAt = Date.now()
      return fn()
    })
    this.queue = run.catch(() => undefined)
    return run
  }
}

const round6 = (v: number) => Math.round(v * 1e6) / 1e6
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms))

function timeOf(json: unknown): string {
  const props = (json as { features?: Array<{ properties?: Record<string, unknown> }> })
    ?.features?.[0]?.properties
  const value = props?.['total-time']
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && (err.name === 'AbortError' || err.name === 'TimeoutError')
}

function serverMessage(text: string, status: number): string {
  const trimmed = text.trim().slice(0, 300)
  return trimmed || `BRouter returned HTTP ${status}`
}
