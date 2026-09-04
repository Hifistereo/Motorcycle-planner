import type { RouteResult, Waypoint } from '../types'

export function routeToGeoJson(name: string, waypoints: Waypoint[], route?: RouteResult) {
  return {
    type: 'FeatureCollection' as const,
    features: [
      ...(route
        ? [
            {
              type: 'Feature' as const,
              properties: { name, 'track-length': route.distance },
              geometry: { type: 'LineString' as const, coordinates: route.coordinates },
            },
          ]
        : []),
      ...waypoints.map((w, i) => ({
        type: 'Feature' as const,
        properties: { name: w.name ?? `Waypoint ${i + 1}` },
        geometry: { type: 'Point' as const, coordinates: [w.lon, w.lat] },
      })),
    ],
  }
}
