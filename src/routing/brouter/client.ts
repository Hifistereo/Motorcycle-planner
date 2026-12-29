import type { ProviderCapabilities, RouteRequest, RoutingProvider } from '../provider'
import { RoutingError } from '../provider'
import { requestSignal, type RequestSignal } from '../abort'
import type { RouteResult } from '../../types'
import { criteriaKey } from '../../criteria/schema'
import { profileParams } from './params'
import { MOTORCYCLE_PROFILE_TEXT } from './profileText'
import { bakeProfile, hashText } from './bake'
import { parseBRouterGeoJson } from './parse'
import { routeWork } from '../reach'

const DEFAULT_BASE_URL = 'https://brouter.de/brouter'
/** Politeness gap between requests to a shared public server. */
const MIN_REQUEST_GAP_MS = 250
const MAX_RETRIES = 3
const REQUEST_TIMEOUT_MS = 30_000
/** Work, as a share of the most possible, below which length is not why a calculation was stopped. */
const EASY_WORK = 0.5
/** Enough for a planning session; geometry for hundreds of routes is not. */
const MAX_CACHED_ROUTES = 40
/** A profile uploaded this recently is not the reason a request failed. */
const PROFILE_TRUST_MS = 60_000

/** The server may have dropped our uploaded profile; a fresh upload will tell. */
class ProfileLostError extends Error {}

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
  readonly supportsRequestBudget = true
  readonly name = 'brouter'
  private readonly baseUrl: string
  private readonly doFetch: typeof fetch
  private readonly store: Pick<Storage, 'getItem' | 'setItem'> | undefined
  private caps: Promise<ProviderCapabilities> | undefined
  private readonly routeCache = new Map<string, RouteResult>()
  private readonly minRequestGapMs: number
  private queue: Promise<unknown> = Promise.resolve()
  private lastRequestAt = 0
  /** 0 while the profile id only came from storage, whose age is unknown. */
  private profileUploadedAt = 0
  /** Set once the stored id proved useless; full storage would keep returning it. */
  private storedProfileLost = false
  /** Baked-profile ids by criteria key, for the no-param fallback path. */
  private readonly bakedProfiles = new Map<string, string>()

  constructor(opts: BRouterClientOptions = {}) {
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, '')
    this.doFetch = opts.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.store = opts.store && quietStore(opts.store)
    this.minRequestGapMs = opts.minRequestGapMs ?? MIN_REQUEST_GAP_MS
  }

  capabilities(): Promise<ProviderCapabilities> {
    this.caps ??= this.resolveCapabilities().catch((err: unknown) => {
      // A temporary upload failure must not poison every subsequent retry.
      this.caps = undefined
      throw err
    })
    return this.caps
  }

  async route(req: RouteRequest): Promise<RouteResult> {
    if (req.waypoints.length < 2) {
      throw new RoutingError('A route needs at least two waypoints', 'no-route')
    }
    try {
      return await this.routeOnce(req)
    } catch (err) {
      if (!(err instanceof ProfileLostError)) throw err
      this.forgetProfiles()
      return this.routeOnce(req)
    }
  }

  private async routeOnce(req: RouteRequest): Promise<RouteResult> {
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
    if (cached) return cached

    const json = await this.getJson(url, req.signal, req.budget, routeWork(req.waypoints))
    const result = parseBRouterGeoJson(json)
    if (this.routeCache.size >= MAX_CACHED_ROUTES) {
      this.routeCache.delete(this.routeCache.keys().next().value!)
    }
    this.routeCache.set(url, result)
    return result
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
    const key = this.profileKey()
    const remembered = this.storedProfileLost ? null : this.store?.getItem(key)
    if (remembered) return remembered
    const id = await this.uploadProfile(MOTORCYCLE_PROFILE_TEXT)
    this.store?.setItem(key, id)
    return id
  }

  private profileKey(): string {
    return `mp:profile:${hashText(this.baseUrl + MOTORCYCLE_PROFILE_TEXT)}`
  }

  private forgetProfiles(): void {
    this.caps = undefined
    this.bakedProfiles.clear()
    this.storedProfileLost = true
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
    let res: { ok: boolean; status: number; text: string }
    try {
      res = await this.enqueue(async () => {
        const request = requestSignal(undefined, REQUEST_TIMEOUT_MS)
        try {
          const answer = await this.doFetch(`${this.baseUrl}/profile`, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
            body: text,
            signal: request.signal,
          })
          // Read before the time limit is lifted: an answer can stall halfway.
          return { ok: answer.ok, status: answer.status, text: await answer.text() }
        } finally { request.dispose() }
      })
    } catch {
      // 'profile' ends a loop search at once: nothing can be routed without it.
      throw new RoutingError('Could not reach the routing server. Check your connection and try again.', 'profile')
    }
    if (!res.ok) {
      throw new RoutingError(`Profile upload failed (HTTP ${res.status})`, 'profile')
    }
    const body = JSON.parse(res.text) as { profileid?: string; error?: string }
    if (body.error) throw new RoutingError(body.error, 'profile')
    if (!body.profileid) throw new RoutingError('Profile upload returned no id', 'profile')
    this.profileUploadedAt = Date.now()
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
      // Turn instructions in the answer. They do not change the route itself.
      timode: '2',
    })
    if (req.heading !== undefined) q.set('heading', String(Math.round(req.heading)))
    for (const [k, v] of Object.entries(params)) q.set(`profile:${k}`, v)
    return `${this.baseUrl}?${q.toString()}`
  }

  private async getJson(url: string, signal?: AbortSignal, budget?: RouteRequest['budget'], work = 0): Promise<unknown> {
    let lastError: unknown
    for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
      if (signal?.aborted) throw new RoutingError('Request cancelled', 'aborted')
      let request: RequestSignal | undefined
      try {
        const res = await this.enqueue(() => {
          if (signal?.aborted) throw new RoutingError('Request cancelled', 'aborted')
          if (budget) {
            if (budget.remaining <= 0) throw new RoutingError('Route request budget exhausted', 'budget')
            budget.remaining--; budget.used++
          }
          request = requestSignal(signal, REQUEST_TIMEOUT_MS)
          return this.doFetch(url, { signal: request.signal })
        })
        // BRouter answers a request for a profile it no longer has with a bare
        // HTTP 500, which is why retrying the same id could never succeed.
        if (res.status === 500 && Date.now() - this.profileUploadedAt > PROFILE_TRUST_MS) {
          throw new ProfileLostError()
        }
        // The public server also refuses single requests with a 403 and accepts
        // the next one, so that is worth a retry too, after a longer pause.
        const refused = res.status === 403
        if (refused || res.status === 429 || res.status >= 500) {
          lastError = new RoutingError(refused ? serverMessage('', 403) : `BRouter is busy (HTTP ${res.status})`, 'server')
          if (attempt + 1 === MAX_RETRIES || budget?.remaining === 0) break
          await delay(2 ** attempt * (refused ? 2000 : 500))
          continue
        }
        const text = await res.text()
        // Only error bodies are searched for phrases; a route may contain any text.
        if (res.ok && text.trimStart().startsWith('{')) return parseJson(text)
        if (/thread-priority-watchdog|operation killed|timeout/i.test(text)) {
          // A busy server also stops short routes, and calculates the same one a
          // moment later. Searches with a budget have better uses for it.
          lastError = new RoutingError(stoppedMessage(work), 'server')
          if (budget || work > 1 || attempt + 1 === MAX_RETRIES) break
          await delay(2 ** attempt * 1000)
          continue
        }
        // Geographical failures are also returned with HTTP 400. They should
        // skip a loop seed, while outages/profile failures must reach the UI.
        if (/island detected|(?:start|target|via|from|to|way)\s*point.*(?:not found|not mapped)|no (?:route|track) found/i.test(text)) {
          throw new RoutingError(serverMessage(text, res.status), 'no-route')
        }
        if (!res.ok) throw new RoutingError(serverMessage(text, res.status), 'server')
        // BRouter reports routing failures as plain text with a 200 status.
        throw new RoutingError(serverMessage(text, res.status), 'no-route')
      } catch (err) {
        // HTTP 429/5xx retry above. A deterministic HTTP 400 or profile error
        // must not spend three requests repeating the same failed candidate.
        if (err instanceof RoutingError || err instanceof ProfileLostError) throw err
        // The time limit is asked for by flag: older browsers report it as a
        // plain AbortError, which would pass for the rider cancelling.
        if (!signal?.aborted && (request?.timedOut() || (err instanceof Error && err.name === 'TimeoutError'))) {
          throw new RoutingError(`The routing server timed out. ${stoppedMessage(work)}`, 'server')
        }
        if (signal?.aborted || isAbort(err)) throw new RoutingError('Request cancelled', 'aborted')
        lastError = err
        if (attempt + 1 === MAX_RETRIES || budget?.remaining === 0) break
        await delay(2 ** attempt * 500)
      } finally {
        request?.dispose()
      }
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
      try {
        return await fn()
      } finally {
        // The pause runs from the end of a request, or a slow one leaves no gap.
        this.lastRequestAt = Date.now()
      }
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
  return String(props?.['total-time'] ?? '')
}

function isAbort(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError'
}

/** Tells a busy server from a route that is too long, so the rider knows what to change. */
function stoppedMessage(work: number): string {
  if (work > 1) return 'This route is too long for the routing server. Bring the points closer together or split it into two routes.'
  if (work < EASY_WORK) return 'The routing server is overloaded. The length of the route is not the problem: try again in a minute.'
  return 'The routing server is overloaded, or the roads here are too dense for a route this long. Try again in a minute, or bring the points closer together.'
}

function serverMessage(text: string, status: number): string {
  if (status === 403) {
    return 'The routing server refused the request (HTTP 403). It may be limiting traffic; wait a minute and try again.'
  }
  const trimmed = text.trim().slice(0, 300)
  // A proxy's HTML error page is noise to a rider.
  if (!trimmed || trimmed.startsWith('<')) return `The routing server returned an error (HTTP ${status})`
  return trimmed
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    throw new RoutingError('The routing server sent an incomplete response. Try again.', 'server')
  }
}

/** Storage only saves us an upload; when it is full or blocked, routing must go on. */
function quietStore(store: Pick<Storage, 'getItem' | 'setItem'>): Pick<Storage, 'getItem' | 'setItem'> {
  return {
    getItem(key) {
      try { return store.getItem(key) } catch { return null }
    },
    setItem(key, value) {
      try { store.setItem(key, value) } catch { /* see above */ }
    },
  }
}
