import { waypointIndices } from '../map/legIndex'
import { buildTrack, pointAt } from '../navigation/track'
import { isShaping, type RouteResult, type Waypoint } from '../types'

/** What Google documents for links opened in a phone's browser. */
const GOOGLE_WAYPOINTS = 3

export interface GoogleMapsLink {
  url: string
  /** Stops that did not fit into the link. */
  leftOut: number
}

/**
 * Google Maps takes a handful of points and finds its own roads between them.
 * The rider's stops go in first; what is left is spent on places that split the
 * longest stretches, to hold on to as much of the planned line as possible.
 */
export function googleMapsLink(waypoints: Waypoint[], route: RouteResult): GoogleMapsLink {
  const track = buildTrack(route.coordinates)
  const indices = waypointIndices(route.coordinates, waypoints)
  const stops = waypoints.flatMap((w, i) => i === 0 || i === waypoints.length - 1 || isShaping(w) ? [] : [{ w, alongM: track.cum[indices[i]!]! }])
  const chosen: { alongM: number; lon: number; lat: number }[] = stops.slice(0, GOOGLE_WAYPOINTS)
    .map(({ w, alongM }) => ({ alongM, lon: w.lon, lat: w.lat }))
  while (chosen.length < GOOGLE_WAYPOINTS) {
    const ends = [0, ...chosen.map((c) => c.alongM), track.total]
    let from = 0
    for (let i = 1; i < ends.length - 1; i++) if (ends[i + 1]! - ends[i]! > ends[from + 1]! - ends[from]!) from = i
    const alongM = (ends[from]! + ends[from + 1]!) / 2
    const [lon, lat] = pointAt(track, alongM)
    chosen.splice(from, 0, { alongM, lon, lat })
  }
  const url = new URL('https://www.google.com/maps/dir/')
  url.search = new URLSearchParams({
    api: '1', travelmode: 'driving', destination: coordinates(waypoints[waypoints.length - 1]!),
    waypoints: chosen.map(coordinates).join('|'),
  }).toString()
  return { url: url.href, leftOut: Math.max(0, stops.length - GOOGLE_WAYPOINTS) }
}

/** Waze takes one destination and nothing else. */
export function wazeLink(place: { lon: number; lat: number }): string {
  return `https://waze.com/ul?ll=${encodeURIComponent(coordinates(place))}&navigate=yes`
}

const coordinates = ({ lon, lat }: { lon: number; lat: number }) => `${lat.toFixed(5)},${lon.toFixed(5)}`
