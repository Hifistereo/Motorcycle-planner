import { useRef, useState } from 'react'
import { usePlanner } from '../state/store'
import { isRouteReady } from '../state/routeReady'
import { downloadFile } from '../io/download'
import { routeToGpx, parseGpx } from '../io/gpx'
import { routeToGeoJson } from '../io/geojson'
import { km, slug } from './format'

export function RoutesPanel() {
  const [name, setName] = useState('')
  const [copied, setCopied] = useState(false)
  const [importError, setImportError] = useState<string>()
  const [importNote, setImportNote] = useState<string>()
  const [unsaved, setUnsaved] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)

  const waypoints = usePlanner((s) => s.waypoints)
  const route = usePlanner((s) => s.route)
  const saved = usePlanner((s) => s.savedRoutes)
  const saveCurrent = usePlanner((s) => s.saveCurrent)
  const loadSaved = usePlanner((s) => s.loadSaved)
  const deleteSaved = usePlanner((s) => s.deleteSaved)
  const setWaypoints = usePlanner((s) => s.setWaypoints)
  const shareUrl = usePlanner((s) => s.shareUrl)

  const canSave = waypoints.length >= 2
  const canExport = usePlanner(isRouteReady)

  const onImport = async (file: File) => {
    setImportError(undefined)
    setImportNote(undefined)
    try {
      const parsed = parseGpx(await file.text())
      setWaypoints(parsed.waypoints)
      setName(parsed.name)
      if (parsed.reducedFrom) {
        setImportNote(`The file lists ${parsed.reducedFrom} route points. ${parsed.waypoints.length} evenly spaced ones were kept, so check the route.`)
      }
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Could not read that file')
    }
  }

  return (
    <section className="panel">
      <h2>Save and export</h2>

      <div className="row">
        <input
          type="text"
          placeholder="Route name"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <button type="button" disabled={!canSave} onClick={() => setUnsaved(!saveCurrent(name))}>
          Save
        </button>
      </div>

      <div className="row">
        <button
          type="button"
          disabled={!canExport}
          onClick={() =>
            downloadFile(
              `${slug(name)}.gpx`,
              routeToGpx(name || 'Route', waypoints, route),
              'application/gpx+xml',
            )
          }
        >
          Export GPX
        </button>
        <button
          type="button"
          disabled={!canExport}
          onClick={() =>
            downloadFile(
              `${slug(name)}.geojson`,
              JSON.stringify(routeToGeoJson(name || 'Route', waypoints, route), null, 2),
              'application/geo+json',
            )
          }
        >
          Export GeoJSON
        </button>
        <button type="button" onClick={() => fileInput.current?.click()}>
          Import GPX
        </button>
        <input
          ref={fileInput}
          type="file"
          accept=".gpx,application/gpx+xml,text/xml"
          hidden
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) void onImport(file)
            e.target.value = ''
          }}
        />
      </div>

      {canSave && !canExport && <p className="hint">Export is available once the route is calculated.</p>}
      {unsaved && (
        <p className="warn">
          This browser would not store the route, so it will be gone after a reload. Export it to keep it.
        </p>
      )}

      <button
        type="button"
        className="link"
        disabled={!canSave}
        onClick={() => {
          const url = shareUrl()
          history.replaceState(null, '', url)
          void navigator.clipboard?.writeText(url).then(
            () => setCopied(true),
            () => setCopied(false),
          )
        }}
      >
        {copied ? 'Link copied' : 'Copy shareable link'}
      </button>

      {importError && <p className="warn">{importError}</p>}
      {importNote && <p className="hint">{importNote}</p>}

      {saved.length > 0 && (
        <ul className="saved">
          {saved.map((r) => (
            <li key={r.id}>
              <button type="button" className="saved__load" onClick={() => loadSaved(r.id)}>
                <strong>{r.name}</strong>
                <span>
                  {r.distance ? km(r.distance) : `${r.waypoints.length} points`}
                  {r.twistiness !== undefined ? ` · twistiness ${r.twistiness}` : ''}
                </span>
              </button>
              <button type="button" aria-label="Delete" onClick={() => deleteSaved(r.id)}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="hint">
        Saved routes live in this browser only — there are no accounts, so clearing site
        data loses them. Use the shareable link to move a route elsewhere.
      </p>
    </section>
  )
}
