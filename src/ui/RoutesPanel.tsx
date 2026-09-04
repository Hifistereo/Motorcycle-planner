import { useEffect, useRef, useState } from 'react'
import { usePlanner } from '../state/store'
import { routeToGpx, parseGpx } from '../io/gpx'
import { downloadFile } from '../io/download'
import { routeToGeoJson } from '../io/geojson'
import { km, slug, twistiness } from './format'

export function RoutesPanel() {
  const [name, setName] = useState('')
  const [copied, setCopied] = useState(false)
  const [importError, setImportError] = useState<string>()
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

  // Without the reset the button read "Link copied" for the rest of the
  // session, so a second copy gave no feedback that anything had happened.
  const copiedTimer = useRef<ReturnType<typeof setTimeout>>()
  useEffect(() => () => clearTimeout(copiedTimer.current), [])
  const flashCopied = (ok: boolean) => {
    setCopied(ok)
    clearTimeout(copiedTimer.current)
    if (ok) copiedTimer.current = setTimeout(() => setCopied(false), 2000)
  }

  const onImport = async (file: File) => {
    setImportError(undefined)
    try {
      const parsed = parseGpx(await file.text())
      setWaypoints(parsed.waypoints)
      setName(parsed.name)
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
        <button type="button" disabled={!canSave} onClick={() => saveCurrent(name)}>
          Save
        </button>
      </div>

      <div className="row">
        <button
          type="button"
          disabled={!canSave}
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
          disabled={!canSave}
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

      <button
        type="button"
        className="link"
        disabled={!canSave}
        onClick={() => {
          const url = shareUrl()
          history.replaceState(null, '', url)
          void navigator.clipboard?.writeText(url).then(
            () => flashCopied(true),
            () => flashCopied(false),
          )
        }}
      >
        {copied ? 'Link copied' : 'Copy shareable link'}
      </button>

      {importError && <p className="warn">{importError}</p>}

      {saved.length > 0 && (
        <ul className="saved">
          {saved.map((r) => (
            <li key={r.id}>
              <button type="button" className="saved__load" onClick={() => loadSaved(r.id)}>
                <strong>{r.name}</strong>
                <span>
                  {r.distance ? km(r.distance) : `${r.waypoints.length} points`}
                  {r.twistiness !== undefined ? ` · twistiness ${twistiness(r.twistiness)}` : ''}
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
