import { usePlanner } from '../state/store'
import { DIFFICULTY_LABELS } from '../criteria/schema'
import { unknownSurfaceRatio, unpavedRatio, type WayTagBreakdown } from '../analysis/waytags'
import { ElevationProfile } from './ElevationProfile'
import { duration, km, metres, percent } from './format'

export function StatsPanel() {
  const analysis = usePlanner((s) => s.analysis)
  const route = usePlanner((s) => s.route)
  const routing = usePlanner((s) => s.routing)
  const error = usePlanner((s) => s.error)
  const backtracking = usePlanner((s) => s.routeBacktracking)

  if (error) return <section className="panel panel--error" role="alert">
    <p>{error}</p>
    <button type="button" onClick={() => usePlanner.getState().recalculate()}>Retry route</button>
  </section>
  if (!analysis || !route) {
    return (
      <section className="panel">
        <h2>Route</h2>
        <p className="hint">
          {routing ? 'Routing…' : 'Click the map to drop a start and a finish.'}
        </p>
      </section>
    )
  }

  const { curvature, elevation, tags, difficulty } = analysis

  return (
    <section className="panel">
      <h2>
        Route
        {routing && <span className="spinner" aria-label="Recalculating" />}
      </h2>

      <div className="stats">
        <Stat label="Distance" value={km(analysis.distance)} />
        <Stat label="Riding time" value={duration(analysis.duration)} />
        <Stat label="Twistiness" value={`${curvature.twistiness}/100`} />
        <Stat
          label="Difficulty"
          value={`${DIFFICULTY_LABELS[difficulty.level]} (${difficulty.score})`}
        />
      </div>

      <dl className="detail">
        {backtracking && <div><dt>Out-and-back</dt><dd>{km(backtracking.totalM)} · geometry estimate; both directions</dd></div>}
        <div>
          <dt>Turning</dt>
          <dd>{Math.round(curvature.turnDegPerKm)}°/km</dd>
        </div>
        <div>
          <dt>Corners</dt>
          <dd>
            {curvature.cornersPerKm.toFixed(1)}/km · {curvature.tightCornersPerKm.toFixed(1)} tight
            · {curvature.hairpinsPerKm.toFixed(1)} hairpin
          </dd>
        </div>
        <div>
          <dt>Longest straight</dt>
          <dd>{metres(curvature.longestStraight)}</dd>
        </div>
        {elevation.available && (
          <div>
            <dt>Climb</dt>
            <dd>
              {metres(elevation.ascent)} up · max {percent(elevation.maxGradient)} gradient
            </dd>
          </div>
        )}
        {tags.available && (
          <div>
            <dt>Surface</dt>
            <dd>
              {percent(unpavedRatio(tags))} unpaved
              {unknownSurfaceRatio(tags) >= 0.005 ? ` · ${percent(unknownSurfaceRatio(tags))} unknown` : ''}
              {tags.worstTrackGrade ? ` · tracks to grade ${tags.worstTrackGrade}` : ''}
            </dd>
          </div>
        )}
      </dl>
      {!!backtracking?.totalM && <p className="hint">Repeated sections are highlighted in yellow on the map.</p>}

      {elevation.available && <ElevationProfile coords={route.coordinates} />}

      <p className="hint">{difficulty.drivers.join(' · ')}</p>

      {tags.available && unknownSurfaceRatio(tags) > 0.1 && (
        <p className="warn">
          OpenStreetMap has no surface data for {km(tags.surface.unknown)} of this route. Those roads may be unpaved.
        </p>
      )}

      {!tags.available && (
        <p className="warn">
          This server returned no way tags, so surface and road-class figures are unavailable.
          Twistiness and elevation are measured from the geometry and remain accurate.
        </p>
      )}

      {tags.available && <RoadMix tags={tags} />}
    </section>
  )
}

function RoadMix({ tags }: { tags: WayTagBreakdown }) {
  const total = tags.taggedMetres
  if (!total) return null
  const rows = (Object.entries(tags.roadClass) as Array<[string, number]>)
    .filter(([, v]) => v / total > 0.01)
    .sort((a, b) => b[1] - a[1])

  return (
    <div className="mix">
      {rows.map(([name, value]) => (
        <div key={name} className="mix__row">
          <span className="mix__name">{name}</span>
          <span className="mix__bar">
            <span style={{ width: `${(value / total) * 100}%` }} />
          </span>
          <span className="mix__value">{percent(value / total)}</span>
        </div>
      ))}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="stat">
      <span className="stat__value">{value}</span>
      <span className="stat__label">{label}</span>
    </div>
  )
}
