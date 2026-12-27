import { useEffect, useRef, useState } from 'react'
import maplibregl, { type GeoJSONSource, type LngLatLike, type StyleSpecification } from 'maplibre-gl'
import { haversine } from '../../analysis/geo'
import { DAY_STYLE, NIGHT_STYLE } from '../../map/style'
import { steadyZoom, zoomFor, zoomToShow } from '../../navigation/camera'
import type { Ride, RideView } from '../../navigation/ride'
import { sliceTrack } from '../../navigation/track'
import { isShaping, type Position } from '../../types'

const PITCH = 45
/** How much of the road ahead is drawn on top, where the route crosses or repeats itself. */
const AHEAD_M = 1500
/** The ridden part grows to thousands of points, so it is not redrawn for every metre. */
const DONE_STEP_M = 40
/** With no turn sooner than this, seeing where the way leads is worth more than seeing the road. */
const OVERVIEW_M = 800

/** Shown until the real style has loaded, and instead of it where there is no connection. */
const plain = (night: boolean): StyleSpecification => ({ version: 8, sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': night ? '#0b0f14' : '#eef1f3' } }] })

interface RideMapProps {
  ride: Ride
  view: RideView
  night: boolean
}

export function RideMap({ ride, view, night }: RideMapProps) {
  const container = useRef<HTMLDivElement>(null)
  const map = useRef<maplibregl.Map>()
  const rider = useRef<maplibregl.Marker>()
  const pin = useRef<maplibregl.Marker>()
  const [unsupported, setUnsupported] = useState(false)
  /** Counts styles that are ready: each new one starts without our lines. */
  const [styled, setStyled] = useState(0)
  const [following, setFollowing] = useState(true)
  /** Set by the rider's own zooming; undefined leaves it to the speed. */
  const [ownZoom, setOwnZoom] = useState<number>()
  const pinching = useRef(false)
  const doneTo = useRef(-Infinity)

  useEffect(() => {
    if (!container.current) return
    let instance: maplibregl.Map
    try {
      instance = new maplibregl.Map({
        container: container.current, style: plain(night), center: lngLat(ride.track.coords[0]!), zoom: 15, pitch: PITCH,
        attributionControl: { compact: true }, dragRotate: false, pitchWithRotate: false, touchPitch: false,
      })
    } catch {
      // No WebGL. Directions work without a map.
      setUnsupported(true)
      return
    }
    map.current = instance
    instance.touchZoomRotate.disableRotation()
    instance.on('style.load', () => { addLines(instance, ride); doneTo.current = -Infinity; setStyled((n) => n + 1) })
    instance.on('dragstart', (e) => {
      // Two fingers mean zooming, and that should not lose the rider.
      const touches = (e as { originalEvent?: TouchEvent }).originalEvent?.touches
      if (!touches || touches.length < 2) setFollowing(false)
    })
    instance.on('zoomstart', (e) => { if (e.originalEvent) pinching.current = true })
    instance.on('zoomend', (e) => {
      if (!pinching.current && !e.originalEvent) return
      pinching.current = false
      setOwnZoom(instance.getZoom())
    })
    // Read by the browser tests, which cannot look into the canvas.
    instance.on('moveend', () => { instance.getContainer().dataset.zoom = instance.getZoom().toFixed(2) })
    const resize = new ResizeObserver(() => instance.resize())
    resize.observe(container.current)
    return () => {
      resize.disconnect()
      instance.remove()
      map.current = undefined
      rider.current = undefined
      pin.current = undefined
    }
    // The ride stays the same for as long as this screen is open; the style is changed below.
  }, [ride])

  // Fetched first, so that without a connection the map in use is not lost.
  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const res = await fetch(night ? NIGHT_STYLE : DAY_STYLE, { signal: controller.signal })
        if (!res.ok) return
        const style = (await res.json()) as StyleSpecification
        if (!controller.signal.aborted) map.current?.setStyle(style, { diff: false })
      } catch { /* the line is drawn on a plain background */ }
    })()
    return () => controller.abort()
  }, [night, ride])

  const { course, progressM, connector, speed, phase, join } = view
  // Where the rider is drawn. What to do next is never worked out from this.
  const position = view.shownAt ?? view.position
  useEffect(() => {
    const instance = map.current
    if (!instance || !styled) return
    const way = connector?.track.coords
    setLine(instance, 'ride-way', way ?? [])
  }, [connector, styled])

  useEffect(() => {
    const instance = map.current
    if (!instance || !styled) return
    if (Math.abs(progressM - doneTo.current) >= DONE_STEP_M) {
      doneTo.current = progressM
      setLine(instance, 'ride-done', sliceTrack(ride.track, 0, progressM))
    }
    setLine(instance, 'ride-ahead', phase === 'riding' ? sliceTrack(ride.track, progressM, progressM + AHEAD_M) : [])
  }, [ride, progressM, phase, styled])

  // A guess and a place that a road is known to lead to must not look alike.
  const joinAt = join?.at
  const joinStatus = join?.status
  useEffect(() => {
    const instance = map.current
    if (!instance) return
    if (!joinAt) {
      pin.current?.remove()
      pin.current = undefined
      return
    }
    if (!pin.current) {
      const element = document.createElement('div')
      element.innerHTML = '<span></span><i></i>'
      pin.current = new maplibregl.Marker({ element, anchor: 'bottom' }).setLngLat(lngLat(joinAt)).addTo(instance)
    }
    pin.current.setLngLat(lngLat(joinAt))
    const element = pin.current.getElement()
    element.classList.add('join')
    element.classList.toggle('join--confirmed', joinStatus === 'confirmed')
    element.dataset.status = joinStatus
    element.firstElementChild!.textContent = joinStatus === 'confirmed' ? 'Join here' : 'Suggested join'
  }, [joinAt?.[0], joinAt?.[1], joinStatus])

  const turnInM = view.instruction.type === 'turn' ? view.instruction.distanceM : undefined
  const joinAwayM = joinAt && position && !((turnInM ?? Infinity) < OVERVIEW_M) ? haversine(position, joinAt) : undefined
  useEffect(() => {
    const instance = map.current
    if (!instance || !position) return
    if (!rider.current) {
      const element = document.createElement('div')
      element.className = 'rider'
      element.innerHTML = '<svg viewBox="0 0 40 40" aria-hidden="true"><path d="M20 3 34 35 20 28 6 35Z"/></svg>'
      rider.current = new maplibregl.Marker({ element, rotationAlignment: 'map', pitchAlignment: 'map' })
        .setLngLat(lngLat(position)).addTo(instance)
    }
    rider.current.setLngLat(lngLat(position))
    if (course !== undefined) rider.current.setRotation(course)
    rider.current.getElement().classList.toggle('rider--unsure', view.gps.status === 'lost' || view.gps.status === 'poor')
    if (!following || pinching.current) return
    const { clientHeight: height, clientWidth: width } = instance.getContainer()
    const bySpeed = zoomFor(speed, turnInM)
    const wanted = joinAwayM === undefined ? bySpeed : Math.min(bySpeed, zoomToShow(joinAwayM, position[1], width, height))
    instance.easeTo({
      center: lngLat(position), pitch: PITCH, essential: true, duration: 950, easing: (t) => t,
      zoom: ownZoom ?? steadyZoom(instance.getZoom(), wanted),
      // Low on the screen: what is ahead matters, what is behind does not.
      padding: { top: height * 0.4, bottom: 0, left: 0, right: 0 },
      ...(course === undefined ? {} : { bearing: course }),
    })
  }, [position, course, speed, following, ownZoom, turnInM, joinAwayM, view.gps.status])

  if (unsupported) {
    return <p className="ride__map ride__map--none">This browser cannot draw the map. Directions still work.</p>
  }
  const zoomBy = (step: number) => {
    const instance = map.current
    if (!instance) return
    const zoom = Math.max(8, Math.min(19, (ownZoom ?? Math.round(instance.getZoom())) + step))
    setOwnZoom(zoom)
    if (!following) instance.easeTo({ zoom, duration: 300 })
  }
  return (
    <div className="ride__map">
      <div className="ride__canvas" ref={container} />
      <div className="ride__zoom">
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1)}>+</button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(-1)}>−</button>
        {ownZoom !== undefined && (
          <button type="button" className="ride__auto" aria-label="Zoom with speed" onClick={() => setOwnZoom(undefined)}>Auto</button>
        )}
      </div>
      {!following && (
        <button type="button" className="ride__recentre" onClick={() => setFollowing(true)}>Recentre</button>
      )}
    </div>
  )
}

const lngLat = (p: Position): LngLatLike => [p[0], p[1]]

const feature = (coordinates: Position[]): GeoJSON.Feature<GeoJSON.LineString> =>
  ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } })

function setLine(instance: maplibregl.Map, id: string, coordinates: Position[]): void {
  const source = instance.getSource(id) as GeoJSONSource | undefined
  source?.setData(coordinates.length > 1 ? feature(coordinates) : { type: 'FeatureCollection', features: [] })
}

/** The planned route, what is done of it, what comes next, and a way back to it. */
function addLines(instance: maplibregl.Map, { track, plan }: Ride): void {
  const lines: [id: string, coordinates: Position[], colour: string, width: number][] = [
    ['ride-casing', track.coords, '#0b2545', 12],
    ['ride-route', track.coords, '#ff6b35', 7],
    ['ride-done', [], '#8a94a0', 7],
    ['ride-ahead', [], '#ff6b35', 9],
    ['ride-way', [], '#2f8bff', 9],
  ]
  for (const [id, coordinates, colour, width] of lines) {
    if (instance.getSource(id)) continue
    instance.addSource(id, { type: 'geojson', data: coordinates.length ? feature(coordinates) : { type: 'FeatureCollection', features: [] } })
    instance.addLayer({ id, type: 'line', source: id, layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': colour, 'line-width': width } })
  }
  if (instance.getSource('ride-stops')) return
  instance.addSource('ride-stops', { type: 'geojson', data: { type: 'FeatureCollection',
    features: plan.waypoints.filter((w) => !isShaping(w)).map((w) => ({ type: 'Feature', properties: {},
      geometry: { type: 'Point', coordinates: [w.lon, w.lat] } })) } })
  instance.addLayer({ id: 'ride-stops', type: 'circle', source: 'ride-stops',
    paint: { 'circle-radius': 8, 'circle-color': '#fff', 'circle-stroke-color': '#0b2545', 'circle-stroke-width': 4 } })
}
