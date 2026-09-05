export interface RoundTripOptions {
  allowOutAndBack: boolean
  maxOutAndBackM: number
}
export const DEFAULT_ROUND_TRIP_OPTIONS: RoundTripOptions = { allowOutAndBack: false, maxOutAndBackM: 10_000 }
export function normaliseOptions(value?: Partial<RoundTripOptions>, target = 600_000): RoundTripOptions {
  return {
    allowOutAndBack: value?.allowOutAndBack === true,
    maxOutAndBackM: Math.min(target, Math.max(0, Number.isFinite(value?.maxOutAndBackM) ? value!.maxOutAndBackM! : 10_000)),
  }
}
