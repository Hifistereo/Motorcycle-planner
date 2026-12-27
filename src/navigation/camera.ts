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

const MIN_SHOW_ZOOM = 9.5
/** Metres per pixel at the equator at zoom 0, with the 512 px tiles of the map. */
const METRES_PER_PIXEL = 78_271.5

/** Far enough out for a place that far from the rider, in any direction, to be on a map of this size. */
export function zoomToShow(distanceM: number, lat: number, width: number, height: number): number {
  // The rider is low on the screen, so there is least room behind them; the tilt costs some at the sides.
  const room = Math.max(40, Math.min(width / 2, height * 0.3) - 30)
  const zoom = Math.log2((METRES_PER_PIXEL * Math.cos((lat * Math.PI) / 180) * room) / Math.max(1, distanceM))
  return Math.max(MIN_SHOW_ZOOM, zoom)
}
