import { useEffect, useRef } from 'react'
import maplibregl, { type LngLatLike, type MapMouseEvent } from 'maplibre-gl'
import { usePlanner } from '../state/store'
import { legIndexAt } from './legIndex'
import type { Position, RouteResult } from '../types'
import type { RoundTripCandidate } from '../generate/roundTrip'

const DEFAULT_STYLE = 'https://tiles.openfreemap.org/styles/liberty'
const ROUTE_SOURCE = 'planned-route'
const CANDIDATE_SOURCE = 'candidate-routes'
/** Kept in step with the .candidates__swatch--N rules in styles.css. */
const CANDIDATE_COLOURS = ['#8338ec', '#3a86ff', '#06d6a0']

export function MapView() {
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<maplibregl.Map>()
  const markers = useRef(new Map<string, maplibregl.Marker>())
  // The store is read through refs inside map handlers: MapLibre listeners are
  // registered once, so closing over React state would freeze them on mount.
  const store = useRef(usePlanner.getState())

  useEffect(() => usePlanner.subscribe((s) => (store.current = s)), [])

  useEffect(() => {
    if (!container.current || map.current) return
    // Captured for the cleanup below; the Map itself is created once and never
    // reassigned, so this is the same object either way.
    const liveMarkers = markers.current

    const styleUrl = import.meta.env.VITE_MAP_STYLE ?? DEFAULT_STYLE
    const instance = new maplibregl.Map({
      container: container.current,
      style: styleUrl,
      center: [10.0, 47.4],
      zoom: 7,
      attributionControl: { compact: true },
    })
    map.current = instance
    instance.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right')
    instance.addControl(new maplibregl.GeolocateControl({ trackUserLocation: false }), 'top-right')
    instance.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left')

    instance.on('load', () => {
      instance.addSource(CANDIDATE_SOURCE, { type: 'geojson', data: emptyCollection() })
      instance.addLayer({
        id: 'candidate-line',
        type: 'line',
        source: CANDIDATE_SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: {
          'line-color': ['get', 'colour'],
          'line-width': 3,
          'line-opacity': 0.75,
          'line-dasharray': [2, 1.5],
        },
      })

      instance.addSource(ROUTE_SOURCE, { type: 'geojson', data: emptyCollection() })
      instance.addLayer({
        id: 'route-casing',
        type: 'line',
        source: ROUTE_SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#0b2545', 'line-width': 9, 'line-opacity': 0.55 },
      })
      instance.addLayer({
        id: 'route-line',
        type: 'line',
        source: ROUTE_SOURCE,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': '#ff6b35', 'line-width': 5 },
      })

      instance.on('mouseenter', 'route-line', () => {
        instance.getCanvas().style.cursor = 'grab'
      })
      instance.on('mouseleave', 'route-line', () => {
        instance.getCanvas().style.cursor = ''
      })
      instance.on('mousedown', 'route-line', beginLineDrag)

      // Anything that resolved before the style finished loading had nowhere to
      // be drawn; put the current state on the map now that there is.
      const state = usePlanner.getState()
      drawRoute(instance, state.route)
      drawCandidates(instance, state.generation.candidates)
    })

    instance.on('click', (e: MapMouseEvent) => {
      // Clicks that land on the route start a drag instead of adding a point.
      const onLine = instance.queryRenderedFeatures(e.point, { layers: ['route-line'] })
      if (onLine.length) return
      store.current.addWaypoint(e.lngLat.lng, e.lngLat.lat)
    })

    /**
     * Grab the line and drop it somewhere else to insert a via point on that
     * leg — the interaction riders expect from Kurviger and Google Maps alike.
     */
    function beginLineDrag(e: MapMouseEvent) {
      const route = store.current.route
      if (!route) return
      e.preventDefault()

      const grab: Position = [e.lngLat.lng, e.lngLat.lat]
      const leg = legIndexAt(route.coordinates, store.current.waypoints, grab)
      const ghost = new maplibregl.Marker({ color: '#ff6b35', draggable: false })
        .setLngLat(e.lngLat)
        .addTo(instance)

      const onMove = (move: MapMouseEvent) => ghost.setLngLat(move.lngLat)
      const onUp = (up: MapMouseEvent) => {
        instance.off('mousemove', onMove)
        instance.off('mouseup', onUp)
        ghost.remove()
        store.current.insertWaypoint(leg, up.lngLat.lng, up.lngLat.lat)
      }
      instance.on('mousemove', onMove)
      void instance.once('mouseup', onUp)
    }

    return () => {
      instance.remove()
      map.current = undefined
      // The markers belonged to the map that just went away. Leaving them in
      // the map keyed by waypoint id means the next mount finds them, takes the
      // "already exists" branch and never adds them to the new map — which
      // under StrictMode's double mount is every time in development.
      liveMarkers.clear()
    }
  }, [])

  // --- markers -------------------------------------------------------------

  const waypoints = usePlanner((s) => s.waypoints)
  useEffect(() => {
    const instance = map.current
    if (!instance) return
    const live = markers.current
    const seen = new Set<string>()

    waypoints.forEach((w, i) => {
      seen.add(w.id)
      const colour = i === 0 ? '#2a9d8f' : i === waypoints.length - 1 ? '#e63946' : '#457b9d'
      let marker = live.get(w.id)

      // Colour encodes position in the list, so appending a waypoint after the
      // finish changes the old finish's role. maplibre's Marker cannot be
      // recoloured after construction, so that means a new one.
      if (marker && marker.getElement().dataset['colour'] !== colour) {
        marker.remove()
        live.delete(w.id)
        marker = undefined
      }

      if (!marker) {
        const created = new maplibregl.Marker({ color: colour, draggable: true })
          .setLngLat([w.lon, w.lat])
          .addTo(instance)
        created.on('dragend', () => {
          const { lng, lat } = created.getLngLat()
          usePlanner.getState().moveWaypoint(w.id, lng, lat)
        })
        created.getElement().addEventListener('contextmenu', (ev) => {
          ev.preventDefault()
          usePlanner.getState().removeWaypoint(w.id)
        })
        created.getElement().dataset['colour'] = colour
        live.set(w.id, created)
        marker = created
      } else {
        marker.setLngLat([w.lon, w.lat])
      }

      // A GPX import renames waypoints in place, so the tooltip has to follow.
      marker.getElement().title = `${w.name ?? 'Waypoint'} — drag to move, right-click to remove`
    })

    for (const [id, marker] of live) {
      if (!seen.has(id)) {
        marker.remove()
        live.delete(id)
      }
    }
  }, [waypoints])

  // --- route line ----------------------------------------------------------

  const route = usePlanner((s) => s.route)
  useEffect(() => {
    drawRoute(map.current, route)
  }, [route])

  // Waypoints that did not come from a click on the map — a shared link, an
  // import, a saved route, an accepted loop — need the map brought to them.
  const fitRequestId = usePlanner((s) => s.fitRequestId)
  const seenFitRequest = useRef(0)
  const awaitingRouteFor = useRef(0)
  useEffect(() => {
    const instance = map.current
    if (!instance || fitRequestId === 0) return
    const state = usePlanner.getState()

    // A new request frames the waypoints at once. The route for them has not
    // arrived yet, and framing `state.route` here would frame the *previous*
    // route — which is where the map used to sit while the new one loaded.
    if (seenFitRequest.current !== fitRequestId) {
      seenFitRequest.current = fitRequestId
      awaitingRouteFor.current = fitRequestId
      fitTo(
        instance,
        state.waypoints.map((w) => [w.lon, w.lat] as Position),
      )
      return
    }

    // Then once — and only once — frame the line that came back for it.
    // Guarding only on `fitRequestId === 0` meant that after the first shared
    // link or import, every later route change re-framed the map, so dragging a
    // marker or nudging a slider yanked the camera on each re-route.
    if (awaitingRouteFor.current === fitRequestId && state.route) {
      awaitingRouteFor.current = 0
      fitTo(instance, state.route.coordinates)
    }
  }, [fitRequestId, route])

  // --- generated candidates ------------------------------------------------

  const candidates = usePlanner((s) => s.generation.candidates)
  useEffect(() => {
    const instance = map.current
    if (!instance) return
    drawCandidates(instance, candidates)
    if (candidates.length) fitTo(instance, candidates[0]!.route.coordinates)
  }, [candidates])

  return <div className="map" ref={container} />
}

/**
 * Sources only exist once the style has loaded, and the effects above bail when
 * they are missing. Restoring from a shared link starts routing on mount, so on
 * a slow style load the first route can arrive before there is anywhere to put
 * it — hence these are also called from the `load` handler with current state.
 */
function drawRoute(instance: maplibregl.Map | undefined, route: RouteResult | undefined) {
  const source = instance?.getSource<maplibregl.GeoJSONSource>(ROUTE_SOURCE)
  if (!source) return
  source.setData(
    route
      ? {
          type: 'FeatureCollection',
          features: [
            {
              type: 'Feature',
              properties: {},
              geometry: { type: 'LineString', coordinates: route.coordinates },
            },
          ],
        }
      : emptyCollection(),
  )
}

function drawCandidates(instance: maplibregl.Map, candidates: RoundTripCandidate[]) {
  const source = instance.getSource<maplibregl.GeoJSONSource>(CANDIDATE_SOURCE)
  if (!source) return
  source.setData({
    type: 'FeatureCollection',
    features: candidates.map((c, i) => ({
      type: 'Feature',
      properties: { colour: CANDIDATE_COLOURS[i % CANDIDATE_COLOURS.length]!, id: c.id },
      geometry: { type: 'LineString', coordinates: c.route.coordinates },
    })),
  })
}

function fitTo(instance: maplibregl.Map, coords: Position[]) {
  if (coords.length < 2) return
  const bounds = coords.reduce(
    (acc, c) => acc.extend([c[0], c[1]] as LngLatLike),
    new maplibregl.LngLatBounds(
      [coords[0]![0], coords[0]![1]],
      [coords[0]![0], coords[0]![1]],
    ),
  )
  instance.fitBounds(bounds, { padding: 60, duration: 600 })
}

const emptyCollection = () =>
  ({ type: 'FeatureCollection', features: [] }) as GeoJSON.FeatureCollection
