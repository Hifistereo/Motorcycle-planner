import type { RouteCriteria } from '../criteria/schema'
import type { RouteResult, Waypoint } from '../types'

export interface RouteRequest {
  waypoints: Pick<Waypoint, 'lon' | 'lat'>[]
  criteria: RouteCriteria
  /** BRouter returns up to four variants of the same request. */
  alternativeIdx?: 0 | 1 | 2 | 3
  /** Departure bearing in degrees, used to steer generated round trips. */
  heading?: number
  signal?: AbortSignal
}

export interface RoutingProvider {
  readonly name: string
  route(req: RouteRequest): Promise<RouteResult>
  /** Resolved once the provider knows how it must talk to its server. */
  capabilities(): Promise<ProviderCapabilities>
  /**
   * Confirm against coordinates known to route that the server really honours
   * the criteria being sent. Optional: a provider whose parameters cannot be
   * silently ignored has nothing to check.
   */
  verifyProfileParams?(req: RouteRequest): Promise<boolean>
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
    readonly kind: 'network' | 'server' | 'no-route' | 'profile' | 'aborted' = 'server',
  ) {
    super(message)
  }
}
