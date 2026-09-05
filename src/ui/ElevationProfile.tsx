import { useMemo } from 'react'
import type { Position } from '../types'
import { cumulativeDistances } from '../analysis/geo'

/**
 * Hand-rolled SVG rather than a charting library: it is one path and one axis,
 * and a chart dependency would outweigh the whole feature.
 */
export function ElevationProfile({ coords }: { coords: Position[] }) {
  const path = useMemo(() => buildPath(coords), [coords])
  if (!path) return null

  return (
    <svg className="elevation" viewBox="0 0 100 30" preserveAspectRatio="none" role="img"
         aria-label={`Elevation profile, ${path.min} to ${path.max} metres`}>
      <path d={path.area} className="elevation__area" />
      <path d={path.line} className="elevation__line" />
      <text x="1" y="5" className="elevation__label">{path.max} m</text>
      <text x="1" y="28" className="elevation__label">{path.min} m</text>
    </svg>
  )
}

function buildPath(coords: Position[]) {
  const points = coords.filter((c) => c[2] !== undefined)
  if (points.length < 2) return undefined

  const cum = cumulativeDistances(points)
  const total = cum[cum.length - 1]!
  if (total === 0) return undefined

  const elevations = points.map((c) => c[2] as number)
  const min = Math.min(...elevations)
  const max = Math.max(...elevations)
  const span = Math.max(1, max - min)

  // One sample per horizontal percent is plenty at this size and keeps the
  // path short enough not to bloat the DOM on a 500 km route.
  const samples = 100
  const coordsOut: Array<[number, number]> = []
  let cursor = 0
  for (let i = 0; i <= samples; i++) {
    const target = (i / samples) * total
    while (cursor < cum.length - 1 && cum[cursor]! < target) cursor++
    const y = 28 - ((elevations[cursor]! - min) / span) * 24
    coordsOut.push([(i / samples) * 100, y])
  }

  const line = coordsOut.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)},${p[1].toFixed(2)}`).join('')
  return {
    line,
    area: `${line}L100,30L0,30Z`,
    min: Math.round(min),
    max: Math.round(max),
  }
}
