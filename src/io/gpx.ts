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
const coord = (v: number) => v.toFixed(7)

/**
 * Written as route points *and* a track: navigation units re-route from `rtept`
 * and would otherwise straighten out everything we planned, while the `trk`
 * preserves the exact line for anything that just draws it.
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
<gpx version="1.1" creator="Motorcycle Planner" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${escapeXml(doc.name)}</name></metadata>
${wpts}
  <rte>
    <name>${escapeXml(doc.name)}</name>
${rtepts}
  </rte>
  <trk>
    <name>${escapeXml(doc.name)}</name>
    <trkseg>
${trkpts}
    </trkseg>
  </trk>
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
}

/**
 * Prefers explicit route points, then named waypoints, and only falls back to
 * thinning the track when a file carries nothing else — importing 8000 track
 * points as via points would be unusable.
 */
export function parseGpx(xml: string): ParsedGpx {
  const doc = new DOMParser().parseFromString(xml, 'application/xml')
  if (doc.querySelector('parsererror')) throw new Error('That file is not valid GPX')

  const name = doc.querySelector('metadata > name, trk > name, rte > name')?.textContent?.trim()
  const track = readPoints(doc.querySelectorAll('trkpt'))

  let waypoints = toWaypoints(doc.querySelectorAll('rtept'))
  if (waypoints.length < 2) waypoints = toWaypoints(doc.querySelectorAll('wpt'))
  if (waypoints.length < 2 && track.length >= 2) waypoints = thinToWaypoints(track)

  if (waypoints.length < 2) throw new Error('That GPX file has no usable route points')

  return { name: name || 'Imported route', waypoints, track }
}

function readPoints(nodes: ArrayLike<Element>): Position[] {
  const out: Position[] = []
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i]!
    const lat = Number(el.getAttribute('lat'))
    const lon = Number(el.getAttribute('lon'))
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const ele = Number(el.querySelector('ele')?.textContent)
    out.push(Number.isFinite(ele) ? [lon, lat, ele] : [lon, lat])
  }
  return out
}

function toWaypoints(nodes: ArrayLike<Element>): Waypoint[] {
  const out: Waypoint[] = []
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i]!
    const lat = Number(el.getAttribute('lat'))
    const lon = Number(el.getAttribute('lon'))
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue
    const label = el.querySelector('name')?.textContent?.trim()
    out.push({ id: `gpx-${i}`, lon, lat, ...(label ? { name: label } : {}) })
  }
  return out
}

/** Reduce a dense track to a handful of via points a router can work with. */
function thinToWaypoints(track: Position[], max = 8): Waypoint[] {
  // Rounding down overshoots: a nine-point track gave step 1 and handed back
  // all nine, and every length from max+1 to 2*(max-1) broke the cap the same
  // way — then sent the lot to BRouter as via points.
  const step = Math.max(1, Math.ceil((track.length - 1) / (max - 1)))
  const out: Waypoint[] = []
  for (let i = 0; i < track.length; i += step) {
    const p = track[i]!
    out.push({ id: `gpx-t${i}`, lon: p[0], lat: p[1] })
  }
  const last = track[track.length - 1]!
  const tail = out[out.length - 1]
  if (!tail || tail.lon !== last[0] || tail.lat !== last[1]) {
    out.push({ id: 'gpx-tend', lon: last[0], lat: last[1] })
  }
  return out
}

export function defaultWaypointName(index: number, total: number): string {
  if (index === 0) return 'Start'
  if (index === total - 1) return 'Finish'
  return `Via ${index}`
}
