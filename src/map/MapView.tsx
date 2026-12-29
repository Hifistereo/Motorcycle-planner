import { useEffect, useRef, useState } from 'react'
import type { FeatureCollection } from 'geojson'
import maplibregl, { type LngLatLike, type MapMouseEvent } from 'maplibre-gl'
import { usePlanner } from '../state/store'
import { legIndexAt } from './legIndex'
import { isTooFar, reachOf, reachRing, type Reach } from '../routing/reach'
import { DAY_STYLE } from './style'
import { isShaping, type Position } from '../types'
import { intervalLines } from '../generate/backtracking'
import { loadViewport, saveViewport } from '../state/preferences'
import { MapActions } from '../ui/MapActions'

const ROUTE_SOURCE = 'planned-route'
const CANDIDATE_SOURCE = 'candidate-routes'
const REACH_SOURCE = 'reach'
/** Greys a pin and labels it, over places no route can be calculated to. */
const TOO_FAR_CLASS = 'marker--too-far'
/** A press that moves less than this is a click, not a drag. */
const DRAG_THRESHOLD_PX = 4

/** Marker events bubble to the map, which would treat them as clicks on the ground. */
const onMarker = (e: MapMouseEvent) =>
  e.originalEvent.target instanceof Element && !!e.originalEvent.target.closest('.maplibregl-marker')

export function MapView() {
  const [mapLoaded, setMapLoaded] = useState(false)
  const [unsupported, setUnsupported] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<maplibregl.Map>()
  const markers = useRef(new Map<string, maplibregl.Marker>())
  const here = useRef<maplibregl.Marker>()
  /** What the camera was last pointed at, until the rider moves it themselves. */
  const framed = useRef<Position[]>()
  // The store is read through refs inside map handlers: MapLibre listeners are
  // registered once, so closing over React state would freeze them on mount.
  const store = useRef(usePlanner.getState())

  useEffect(() => usePlanner.subscribe((s) => (store.current = s)), [])

  useEffect(() => {
    if (!container.current || map.current) return

    const view = loadViewport()
    let instance: maplibregl.Map
    try {
      instance = new maplibregl.Map({
      // Done below, together with framing the route again.
      trackResize: false,
        container: container.current,
        style: DAY_STYLE,
        center: [view.lon, view.lat],
        zoom: view.zoom,
        attributionControl: { compact: true },
      })
    } catch {
      // No WebGL. Uncaught, this would blank the whole app without a word.
      setUnsupported(true)
      return
    }
    map.current = instance
    // Opening or closing the panel changes how much map there is to show the
    // route in, so it is framed again unless the rider has moved the map since.
    // Nobody moved the map then, so there is no new view to remember.
    let reshaping = false
    const resizeObserver = new ResizeObserver(() => {
      reshaping = true
      instance.resize()
      if (framed.current) fitTo(instance, framed.current, 0)
      reshaping = false
    })
    resizeObserver.observe(container.current)
    instance.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'top-right')
    instance.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-left')

    instance.on('movestart', (e) => {
      if ('originalEvent' in e && e.originalEvent) framed.current = undefined
    })
    instance.on('moveend', () => {
      if (reshaping) return
      const { lng, lat } = instance.getCenter()
      saveViewport({ lon: lng, lat, zoom: instance.getZoom() })
    })

    instance.on('load', () => {
      // First, so that routes are drawn on top of it.
      instance.addSource(REACH_SOURCE, { type: 'geojson', data: emptyCollection() })
      instance.addLayer({ id: 'reach-outside', type: 'fill', source: REACH_SOURCE, filter: ['==', ['geometry-type'], 'Polygon'],
        paint: { 'fill-color': '#0f1419', 'fill-opacity': 0.5, 'fill-antialias': false } })
      instance.addLayer({ id: 'reach-edge', type: 'line', source: REACH_SOURCE, filter: ['==', ['geometry-type'], 'LineString'],
        paint: { 'line-color': '#e63946', 'line-width': 2, 'line-dasharray': [3, 2] } })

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
      const { insertAt } = store.current
      if (insertAt !== undefined) {
        store.current.insertWaypoint(insertAt, e.lngLat.lng, e.lngLat.lat)
        return
      }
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

      const onMove = (move: MapMouseEvent) => {
        ghost.setLngLat(move.lngLat)
        const next = [...store.current.waypoints]
        next.splice(leg, 0, { id: '', lon: move.lngLat.lng, lat: move.lngLat.lat })
        ghost.getElement().classList.toggle(TOO_FAR_CLASS, isTooFar(store.current.waypoints, next))
      }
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
      here.current = undefined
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
      const colour = i === 0 ? '#2a9d8f' : i === waypoints.length - 1 ? '#e63946' : isShaping(w) ? '#8d99ae' : '#457b9d'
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
        const pin = marker
        pin.on('dragstart', () => {
          const { waypoints } = usePlanner.getState()
          setDragReach(reachOf(waypoints.filter((p) => p.id !== w.id), waypoints.findIndex((p) => p.id === w.id)))
        })
        pin.on('drag', () => {
          const { lng, lat } = pin.getLngLat()
          const { waypoints } = usePlanner.getState()
          pin.getElement().classList.toggle(TOO_FAR_CLASS,
            isTooFar(waypoints, waypoints.map((p) => (p.id === w.id ? { ...p, lon: lng, lat } : p))))
        })
        pin.on('dragend', () => {
          const { lng, lat } = pin.getLngLat()
          setDragReach(undefined)
          pin.getElement().classList.remove(TOO_FAR_CLASS)
          if (usePlanner.getState().moveWaypoint(w.id, lng, lat)) return
          const back = usePlanner.getState().waypoints.find((p) => p.id === w.id)
          if (back) pin.setLngLat([back.lon, back.lat])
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

  // --- how far a route can go -------------------------------------------------

  const refused = usePlanner((s) => s.refused)
  const choosing = usePlanner((s) => s.generation.running || s.generation.candidates.length > 0)
  const [dragReach, setDragReach] = useState<Reach>()
  useEffect(() => {
    const source = map.current?.getSource(REACH_SOURCE) as maplibregl.GeoJSONSource | undefined
    if (!source) return
    // While the finish is being chosen, and whenever a place turned out too far.
    const reach = dragReach ?? (refused ? reachOf(refused.others, refused.index)
      : waypoints.length === 1 && !choosing ? reachOf(waypoints, 1) : undefined)
    if (!reach) {
      source.setData(emptyCollection())
      return
    }
    const ring = reachRing(reach)
    // Exactly once around: MapLibre repeats it, and copies that overlap would cover the circle.
    const [west, east] = [reach.center[0] - 180, reach.center[0] + 180]
    const world: Position[] = [[west, -85], [east, -85], [east, 85], [west, 85], [west, -85]]
    source.setData({ type: 'FeatureCollection', features: [
      { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [world, ring] } },
      { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: ring } },
    ] })
  }, [waypoints, refused, choosing, dragReach, mapLoaded])

  // Shows what was refused, and lets taps through to try again right there.
  useEffect(() => {
    if (!map.current || !refused) return
    const pin = new maplibregl.Marker({ color: '#8d99ae' }).setLngLat([refused.lon, refused.lat]).addTo(map.current)
    pin.getElement().classList.add(TOO_FAR_CLASS, 'marker--refused')
    return () => { pin.remove() }
  }, [refused])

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
  }, [route, mapLoaded])

  // --- camera --------------------------------------------------------------

  const frame = (coords: Position[]) => {
    if (!map.current || coords.length < 2) return
    framed.current = coords
    fitTo(map.current, coords, map.current.loaded() ? 600 : 0)
  }

  // A plan from a link, a file, a saved route, the draft or an accepted loop
  // needs the map brought to it: its points at once, then the route once it
  // arrives. Any other route change is the rider editing what they already see.
  const fitRequest = usePlanner((s) => s.fitRequest)
  const seenFitRequest = useRef(0)
  const awaitingRoute = useRef(false)
  useEffect(() => {
    if (fitRequest !== seenFitRequest.current) {
      seenFitRequest.current = fitRequest
      awaitingRoute.current = !route
      frame(route ? route.coordinates : waypoints.map((w) => [w.lon, w.lat]))
    } else if (awaitingRoute.current && route) {
      awaitingRoute.current = false
      frame(route.coordinates)
    }
  }, [fitRequest, route, waypoints])

  // --- generated candidates ------------------------------------------------

  const candidates = usePlanner((s) => s.generation.candidates)
  const hadCandidates = useRef(false)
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
    // Results keep arriving during a search; only the first moves the map.
    if (candidates.length && !hadCandidates.current) frame(candidates[0]!.route.coordinates)
    hadCandidates.current = candidates.length > 0
  }, [candidates, mapLoaded])

  const showLocation = (lon: number, lat: number) => {
    const instance = map.current
    if (!instance) return
    if (!here.current) {
      const dot = document.createElement('div')
      dot.className = 'my-location'
      here.current = new maplibregl.Marker({ element: dot }).setLngLat([lon, lat]).addTo(instance)
    }
    here.current.setLngLat([lon, lat])
    framed.current = undefined
    instance.easeTo({ center: [lon, lat], zoom: Math.max(instance.getZoom(), 12) })
  }

  if (unsupported) {
    return (
      <p className="map map--unsupported" role="alert">
        This browser cannot draw the map because WebGL is off or missing. Try an up-to-date browser.
      </p>
    )
  }
  return (
    <>
      <div className="map" ref={container} />
      <MapActions
        canFitRoute={!!route}
        onFitRoute={() => route && frame(route.coordinates)}
        canClear={waypoints.length > 0}
        onClear={() => store.current.clearWaypoints()}
        onLocated={showLocation}
      />
    </>
  )
}

function fitTo(instance: maplibregl.Map, coords: Position[], duration: number) {
  if (coords.length < 2) return
  const bounds = coords.reduce(
    (acc, c) => acc.extend([c[0], c[1]] as LngLatLike),
    new maplibregl.LngLatBounds(
      [coords[0]![0], coords[0]![1]],
      [coords[0]![0], coords[0]![1]],
    ),
  )
  // Room for the buttons over the map, and for pins, which stand up from their
  // point. Scaled down on small maps, where full margins would leave no route.
  const { clientWidth, clientHeight } = instance.getContainer()
  const across = Math.min(1, clientWidth / 390)
  const down = Math.min(1, clientHeight / 800)
  instance.fitBounds(bounds, {
    padding: { top: 85 + 20 * down, bottom: 20 + 100 * down, left: 40 * across, right: 65 * across },
    duration,
  })
}

const emptyCollection = () =>
  ({ type: 'FeatureCollection', features: [] }) as FeatureCollection
