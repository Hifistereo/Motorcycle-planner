import type { RouteCriteria } from '../criteria/schema'
import type { RouteResult, Waypoint } from '../types'

export interface RouteRequest {
  /** Shared generation budget, consumed for every actual GET including retries. */
  budget?: { remaining: number; used: number }
  waypoints: Pick<Waypoint, 'lon' | 'lat'>[]
  criteria: RouteCriteria
  /** BRouter returns up to four variants of the same request. */
  alternativeIdx?: 0 | 1 | 2 | 3
  /** Departure bearing in degrees, used to steer generated round trips. */
  heading?: number
  signal?: AbortSignal
}

export interface RoutingProvider {
  readonly supportsRequestBudget?: boolean
  readonly name: string
  route(req: RouteRequest): Promise<RouteResult>
  /** Resolved once the provider knows how it must talk to its server. */
  capabilities(): Promise<ProviderCapabilities>
}

export interface ProviderCapabilities {
  /**
   * True when the server honours `profile:<var>` overrides, so criteria changes
   * cost one GET. False means every criteria change needs a fresh profile
   * upload, which is slower and heavier on the server.
   */
  profileParams: boolean
  /** The profile id routing requests should use. */
  profileId: string
}

export class RoutingError extends Error {
  constructor(
    message: string,
    readonly kind: 'network' | 'server' | 'no-route' | 'profile' | 'aborted' | 'budget' = 'server',
  ) {
    super(message)
  }
}
