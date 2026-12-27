import { haversine, isValidLonLat } from '../analysis/geo'
import type { Position, RouteResult, Waypoint } from '../types'

export interface GpxDocument {
  name: string
  waypoints: Waypoint[]
  /** Route geometry, written as a track so GPS units draw the line we planned. */
  track: Position[]
}

const XML_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
}
const escapeXml = (s: string) => s.replace(/[&<>"']/g, (c) => XML_ESCAPES[c]!)
const CREATOR = 'Motorcycle Planner'
const coord = (v: number) => v.toFixed(7)

/**
 * Export calculated geometry as a track with named waypoint markers. Including
 * a route as well can draw an extra straight line between stops in map apps.
 * Fall back to route points only when no calculated geometry is available.
 */
export function buildGpx(doc: GpxDocument): string {
  const wpts = doc.waypoints
    .map(
      (w, i) =>
        `  <wpt lat="${coord(w.lat)}" lon="${coord(w.lon)}">\n` +
        `    <name>${escapeXml(w.name ?? defaultWaypointName(i, doc.waypoints.length))}</name>\n` +
        `  </wpt>`,
    )
    .join('\n')

  const rtepts = doc.waypoints
    .map(
      (w, i) =>
        `    <rtept lat="${coord(w.lat)}" lon="${coord(w.lon)}">` +
        `<name>${escapeXml(w.name ?? defaultWaypointName(i, doc.waypoints.length))}</name>` +
        `</rtept>`,
    )
    .join('\n')

  const trkpts = doc.track
    .map((p) => {
      const ele = p[2] !== undefined ? `<ele>${p[2].toFixed(1)}</ele>` : ''
      return `      <trkpt lat="${coord(p[1])}" lon="${coord(p[0])}">${ele}</trkpt>`
    })
    .join('\n')

  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="${CREATOR}" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapeXml(doc.name)}</name></metadata>
${wpts}
${doc.track.length > 0 ? `  <trk>
    <name>${escapeXml(doc.name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>` : `  <rte>
    <name>${escapeXml(doc.name)}</name>
${rtepts}
  </rte>`}
</gpx>
`
}

export function routeToGpx(name: string, waypoints: Waypoint[], route?: RouteResult): string {
  return buildGpx({ name, waypoints, track: route?.coordinates ?? [] })
}

export interface ParsedGpx {
  name: string
  waypoints: Waypoint[]
  track: Position[]
  /** How many points the file listed, when that was more than can be routed. */
  reducedFrom?: number
}

/** Devices export shaping points by the thousand; the router takes a few dozen. */
const MAX_ROUTE_POINTS = 40
const MAX_TRACK_POINTS = 8
/** Waypoints ending this close to the track's own ends are its stops. */
const TRACK_END_M = 500

/**
 * Prefers explicit route points, then waypoints, then a thinned track. In files
 * from other apps, waypoints beside a track are usually places of interest, so
 * they only count as the route when they start and finish where the track does.
 */
export function parseGpx(xml: string): ParsedGpx {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('That file is not valid GPX')

  const name = doc.querySelector('metadata > name, trk > name, rte > name')?.textContent?.trim()
  const track = readPoints(doc.querySelectorAll('trkpt'))

  let waypoints = toWaypoints(doc.querySelectorAll('rtept'))
  if (waypoints.length < 2) {
    waypoints = toWaypoints(doc.querySelectorAll('wpt'))
    const ours = doc.documentElement.getAttribute('creator') === CREATOR
    if (track.length >= 2 && !(ours && waypoints.length >= 2) && !matchesTrack(waypoints, track)) {
      // Picked from the line by us, so between the ends they only hold its shape.
      waypoints = thin(track, MAX_TRACK_POINTS).map((p, i, all) => ({ id: `gpx-t${i}`, lon: p[0], lat: p[1],
        ...(i > 0 && i < all.length - 1 ? { role: 'shaping' as const } : {}) }))
    }
  }
  const listed = waypoints.length
  waypoints = thin(waypoints, MAX_ROUTE_POINTS)

  if (waypoints.length < 2) throw new Error('That GPX file has no usable route points')

  return { name: name || 'Imported route', waypoints, track,
    ...(listed > waypoints.length ? { reducedFrom: listed } : {}) }
}

function matchesTrack(waypoints: Waypoint[], track: Position[]): boolean {
  const first = waypoints[0]
  const last = waypoints[waypoints.length - 1]
  if (!first || !last || first === last) return false
  return haversine([first.lon, first.lat], track[0]!) < TRACK_END_M &&
    haversine([last.lon, last.lat], track[track.length - 1]!) < TRACK_END_M
}

/** Undefined unless both attributes are present and on the globe: Number(null) is 0. */
function readLonLat(el: Element): [number, number] | undefined {
  const lat = el.getAttribute('lat')?.trim()
  const lon = el.getAttribute('lon')?.trim()
  if (!lat || !lon || !isValidLonLat(Number(lon), Number(lat))) return undefined
  return [Number(lon), Number(lat)]
}

function readPoints(nodes: ArrayLike<Element>): Position[] {
  const out: Position[] = []
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i]!
    const at = readLonLat(el)
    if (!at) continue
    const ele = el.querySelector('ele')?.textContent?.trim()
    out.push(ele && Number.isFinite(Number(ele)) ? [...at, Number(ele)] : at)
  }
  return out
}

function toWaypoints(nodes: ArrayLike<Element>): Waypoint[] {
  const out: Waypoint[] = []
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i]!
    const at = readLonLat(el)
    if (!at) continue
    const label = el.querySelector('name')?.textContent?.trim()
    out.push({ id: `gpx-${i}`, lon: at[0], lat: at[1], ...(label ? { name: label } : {}) })
  }
  return out
}

/** Evenly spaced picks, never more than `max`, always keeping both ends. */
function thin<T>(items: T[], max: number): T[] {
  if (items.length <= max) return items
  return Array.from({ length: max }, (_, i) => items[Math.round((i * (items.length - 1)) / (max - 1))]!)
}

export function defaultWaypointName(index: number, total: number): string {
  if (index === 0) return 'Start'
  if (index === total - 1) return 'Finish'
  return `Via ${index}`
}
