/** Speed in km/h and the zoom that shows about the next 20 seconds of road. */
const STEPS: [kmh: number, zoom: number][] = [[0, 17], [30, 16.6], [50, 16], [90, 15], [130, 14.2]]
/** Closer in shortly before a turn, where the junction matters more than the road ahead. */
const TURN_NEAR_M = 250
const MAX_ZOOM = 17.2

export function zoomFor(speed: number, turnInM = Infinity): number {
  const kmh = Math.max(0, speed * 3.6)
  let zoom = STEPS[STEPS.length - 1]![1]
  for (let i = 1; i < STEPS.length; i++) {
    const [fromKmh, from] = STEPS[i - 1]!
    const [toKmh, to] = STEPS[i]!
    if (kmh <= toKmh) { zoom = from + ((to - from) * (kmh - fromKmh)) / (toKmh - fromKmh); break }
  }
  return Math.min(MAX_ZOOM, turnInM < TURN_NEAR_M ? zoom + 0.6 : zoom)
}

/** Keeps the map from breathing with every small change of speed. */
export const steadyZoom = (current: number, wanted: number) => (Math.abs(current - wanted) < 0.25 ? current : wanted)
