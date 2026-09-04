import { useMemo } from 'react'
import type { Position } from '../types'
import { cumulativeDistances } from '../analysis/geo'

/**
 * Hand-rolled SVG rather than a charting library: it is one path and two
 * labels, and a chart dependency would outweigh the whole feature.
 *
 * The path is drawn with preserveAspectRatio="none" so it fills whatever width
 * the panel gives it. Text cannot live inside that viewBox — it would be
 * stretched by the same factor — so the labels are HTML positioned over it.
 */
export function ElevationProfile({ coords }: { coords: Position[] }) {
  const path = useMemo(() => buildPath(coords), [coords])
  if (!path) return null

  return (
    <figure
      className="elevation"
      role="img"
      aria-label={`Elevation profile, ${path.min} to ${path.max} metres`}
    >
      <svg viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
        <path d={path.area} className="elevation__area" />
        <path d={path.line} className="elevation__line" />
      </svg>
      <span className="elevation__label elevation__label--max">{path.max} m</span>
      <span className="elevation__label elevation__label--min">{path.min} m</span>
    </figure>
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
  const plotted: Array<[number, number]> = []
  let cursor = 0
  for (let i = 0; i <= samples; i++) {
    const target = (i / samples) * total
    while (cursor < cum.length - 1 && cum[cursor]! < target) cursor++
    const y = 29 - ((elevations[cursor]! - min) / span) * 27
    plotted.push([(i / samples) * 100, y])
  }

  const line = plotted
    .map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(2)},${p[1].toFixed(2)}`)
    .join('')
  return {
    line,
    area: `${line}L100,30L0,30Z`,
    min: Math.round(min),
    max: Math.round(max),
  }
}
