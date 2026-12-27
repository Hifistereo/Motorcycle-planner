import { BRouterClient } from '../routing/brouter/client'

/**
 * The one connection to the routing server. Planning and riding share it, so
 * their requests queue up together instead of doubling the load.
 */
export const router = new BRouterClient({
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
