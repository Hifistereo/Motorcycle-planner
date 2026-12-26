import { useEffect, useRef, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import maplibregl, { type LngLatLike, type MapMouseEvent } from 'maplibre-gl'
import { usePlanner } from '../state/store'
import { legIndexAt } from './legIndex'
import type { Position } from '../types'
import { intervalLines } from '../generate/backtracking'

const DEFAULT_STYLE = 'https://tiles.openfreemap.org/styles/liberty'
const ROUTE_SOURCE = 'planned-route'
const CANDIDATE_SOURCE = 'candidate-routes'
/** A press that moves less than this is a click, not a drag. */
const DRAG_THRESHOLD_PX = 4

/** Marker events bubble to the map, which would treat them as clicks on the ground. */
const onMarker = (e: MapMouseEvent) =>
  e.originalEvent.target instanceof Element && !!e.originalEvent.target.closest('.maplibregl-marker')

export function MapView() {
  const [mapLoaded, setMapLoaded] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<maplibregl.Map>()
  const markers = useRef(new Map<string, maplibregl.Marker>())
  // The store is read through refs inside map handlers: MapLibre listeners are
  // registered once, so closing over React state would freeze them on mount.
  const store = useRef(usePlanner.getState())

  useEffect(() => usePlanner.subscribe((s) => (store.current = s)), [])

  useEffect(() => {
    if (!container.current || map.current) return

    const styleUrl = (import.meta.env['VITE_MAP_STYLE'] as string | undefined) ?? DEFAULT_STYLE
    const instance = new maplibregl.Map({
      container: container.current,
      style: styleUrl,
      center: [10.0, 47.4],
      zoom: 7,
      attributionControl: { compact: true },
    })
    map.current = instance
    const resizeObserver = new ResizeObserver(() => instance.resize())
    resizeObserver.observe(container.current)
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
      instance.addSource('backtrack-sections', { type: 'geojson', data: emptyCollection() })
      instance.addLayer({ id: 'backtrack-line', type: 'line', source: 'backtrack-sections',
        paint: { 'line-color': '#ffb703', 'line-width': 7, 'line-dasharray': [2, 1] } })
      setMapLoaded(true)
    })

    instance.on('click', (e: MapMouseEvent) => {
      if (onMarker(e)) return
      // Clicks that land on the route start a drag instead of adding a point.
      const onLine = instance.getLayer('route-line')
        ? instance.queryRenderedFeatures(e.point, { layers: ['route-line'] }) : []
      if (onLine.length) return
      store.current.addWaypoint(e.lngLat.lng, e.lngLat.lat)
    })

    /**
     * Grab the line and drop it somewhere else to insert a via point on that
     * leg — the interaction riders expect from Kurviger and Google Maps alike.
     */
    function beginLineDrag(e: MapMouseEvent) {
      const route = store.current.route
      if (!route || onMarker(e)) return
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
        if (up.point.dist(e.point) < DRAG_THRESHOLD_PX) return
        store.current.insertWaypoint(leg, up.lngLat.lng, up.lngLat.lat)
      }
      instance.on('mousemove', onMove)
      instance.once('mouseup', onUp)
    }

    return () => {
      resizeObserver.disconnect()
      markers.current.clear()
      instance.remove()
      map.current = undefined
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
      // Colour shows the point's role, which changes as points are added or
      // reordered. MapLibre cannot recolour a marker, so it gets a new one.
      if (marker && marker.getElement().dataset['colour'] !== colour) {
        marker.remove()
        live.delete(w.id)
        marker = undefined
      }
      if (!marker) {
        marker = new maplibregl.Marker({ color: colour, draggable: true })
          .setLngLat([w.lon, w.lat])
          .addTo(instance)
        marker.on('dragend', () => {
          const { lng, lat } = marker!.getLngLat()
          usePlanner.getState().moveWaypoint(w.id, lng, lat)
        })
        marker.getElement().addEventListener('contextmenu', (ev) => {
          ev.preventDefault()
          usePlanner.getState().removeWaypoint(w.id)
        })
        marker.getElement().dataset['colour'] = colour
        live.set(w.id, marker)
      } else {
        marker.setLngLat([w.lon, w.lat])
      }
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
  const backtracking = usePlanner((s) => s.routeBacktracking)
  useEffect(() => {
    const source = map.current?.getSource('backtrack-sections') as maplibregl.GeoJSONSource | undefined
    if (!source) return
    source.setData({ type: 'FeatureCollection', features: route && backtracking
      ? intervalLines(route.coordinates, backtracking.intervals).map((coordinates) => ({ type: 'Feature' as const,
        properties: {}, geometry: { type: 'LineString' as const, coordinates } })) : [] })
  }, [route, backtracking, mapLoaded])
  useEffect(() => {
    const source = map.current?.getSource(ROUTE_SOURCE) as maplibregl.GeoJSONSource | undefined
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
    if (route && map.current) fitTo(map.current, route.coordinates)
  }, [route, mapLoaded])

  // --- generated candidates ------------------------------------------------

  const candidates = usePlanner((s) => s.generation.candidates)
  useEffect(() => {
    const instance = map.current
    const source = instance?.getSource(CANDIDATE_SOURCE) as maplibregl.GeoJSONSource | undefined
    if (!source) return
    const colours = ['#8338ec', '#3a86ff', '#06d6a0']
    source.setData({
      type: 'FeatureCollection',
      features: candidates.map((c, i) => ({
        type: 'Feature',
        properties: { colour: colours[i % colours.length]!, id: c.id },
        geometry: { type: 'LineString', coordinates: c.route.coordinates },
      })),
    })
    if (candidates.length && instance) fitTo(instance, candidates[0]!.route.coordinates)
  }, [candidates, mapLoaded])

  return <div className="map" ref={container} />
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
  ({ type: 'FeatureCollection', features: [] }) as FeatureCollection
