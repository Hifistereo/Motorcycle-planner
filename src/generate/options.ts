export interface RoundTripOptions {
  allowOutAndBack: boolean
  maxOutAndBackM: number
}
/**
 * New plans tolerate a little doubling back: on a real road network a limit of
 * zero rejected every loop in live tests. Links and routes saved before these
 * options existed still decode to "disabled" through `normaliseOptions`.
 */
export const DEFAULT_ROUND_TRIP_OPTIONS: RoundTripOptions = { allowOutAndBack: true, maxOutAndBackM: 5_000 }
export function normaliseOptions(value?: Partial<RoundTripOptions>, target = 600_000): RoundTripOptions {
  return {
    allowOutAndBack: value?.allowOutAndBack === true,
    maxOutAndBackM: Math.min(target, Math.max(0, Number.isFinite(value?.maxOutAndBackM) ? value!.maxOutAndBackM! : 10_000)),
  }
}
