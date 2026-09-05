import { describe, expect, it } from 'vitest'
import { BRouterClient } from '../src/routing/brouter/client'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { generateRoundTrip } from '../src/generate/roundTrip'
import { RoutingError } from '../src/routing/provider'

// Opt-in: uploads motorcycle.brf to the public service, as approved by the user.
describe.skipIf(process.env.LIVE_BROUTER !== '1')('live Riga quality', () => {
  it.each([100_000, 200_000])('checks a %i metre loop under the configured limit', async (targetDistanceM) => {
    const limit = Number(process.env.LIVE_OUT_BACK_M ?? 0)
    let gets = 0
    const provider = new BRouterClient({ fetchImpl: async (input, init) => {
      if (init?.method !== 'POST') gets++
      return fetch(input, init)
    } })
    const started = performance.now()
    let reason: string | undefined
    let results: Awaited<ReturnType<typeof generateRoundTrip>> = []
    try {
      results = await generateRoundTrip(provider, {
        start: { lon: 24.1052, lat: 56.9496 }, targetDistanceM, direction: 'any', criteria: DEFAULT_CRITERIA,
        options: { allowOutAndBack: limit > 0, maxOutAndBackM: limit },
        onResults: (candidates, phase, used) => console.log('Riga progress', targetDistanceM, phase, used, candidates.length),
      })
    } catch (error) {
      // A sparse network may have no candidate within the strict zero limit.
      // This is an explicit quality outcome, never a successful route claim.
      expect(error).toBeInstanceOf(RoutingError)
      if ((error as RoutingError).kind !== 'no-route') throw error
      reason = (error as Error).message
    }
    expect(gets).toBeLessThanOrEqual(8)
    expect(results.every((r) => r.withinOutAndBackLimit && r.backtracking.totalM <= limit + 0.01)).toBe(true)
    console.log('LIVE QUALITY RESULT', JSON.stringify({ targetDistanceM, limit, gets, seconds: (performance.now() - started) / 1000,
      reason, results: results.map((c) => ({ distanceM: c.route.distance, deviation: c.distanceDeviation,
        outAndBackM: c.backtracking.totalM, overlap: c.shape.overlapRatio })) }))
  }, 300_000)
})
