import { useEffect, useRef, useState } from 'react'
import { usePlanner } from '../state/store'
import { shareBlocker } from '../state/planReadiness'
import { downloadFile } from '../io/download'
import { copyLink, shareFile, shareLink, type LinkOutcome } from '../io/share'
import { routeToGpx, parseGpx } from '../io/gpx'
import { routeToGeoJson } from '../io/geojson'
import { km, slug } from './format'

export function RoutesPanel() {
  const [name, setName] = useState('')
  const [feedback, setFeedback] = useState<string>()
  /** The link itself, when the browser would neither share nor copy it. */
  const [manualLink, setManualLink] = useState<string>()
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
  const blocker = usePlanner(shareBlocker)
  const canShare = blocker === undefined

  // Feedback is about one tap, and a manual link about one plan.
  useEffect(() => {
    if (!feedback) return
    const timer = setTimeout(() => setFeedback(undefined), 4000)
    return () => clearTimeout(timer)
  }, [feedback])
  useEffect(() => setManualLink(undefined), [route])

  const report = (url: string, outcome: LinkOutcome) => {
    setManualLink(outcome === 'manual' ? url : undefined)
    setFeedback(outcome === 'copied' ? 'Link copied.' : undefined)
  }
  // Both start inside the tap: browsers refuse to share or copy any later.
  const onShareLink = () => {
    const url = shareUrl()
    void shareLink(url).then((outcome) => report(url, outcome))
  }
  const onCopyLink = () => {
    const url = shareUrl()
    history.replaceState(null, '', url)
    void copyLink(url).then((outcome) => report(url, outcome))
  }

  const gpxFile = () =>
    [`${slug(name)}.gpx`, routeToGpx(name || 'Route', waypoints, route), 'application/gpx+xml'] as const
  const onShareGpx = () => {
    void shareFile(...gpxFile()).then((outcome) => setFeedback(outcome === 'downloaded'
      ? 'This browser cannot share GPX files, so it was downloaded instead.' : undefined))
  }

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
      <h2>Share and save</h2>

      <div className="row row--share">
        <button type="button" className="primary" disabled={!canShare} onClick={onShareLink}>
          Share route
        </button>
        <button type="button" disabled={!canShare} onClick={onCopyLink}>
          Copy link
        </button>
        <button type="button" disabled={!canShare} onClick={onShareGpx}>
          Share GPX
        </button>
      </div>
      {feedback && <p className="hint" role="status">{feedback}</p>}
      {manualLink && (
        <label className="field">
          <span className="field__label">This browser cannot copy for you. Select this link and copy it:</span>
          <input type="text" className="manual-link" readOnly value={manualLink} onFocus={(e) => e.target.select()} />
        </label>
      )}
      <p className="hint">
        {blocker ?? 'Anyone with this link can see your stops, including the start. The route is recalculated when opened. Share a GPX file for the exact track.'}
      </p>

      <div className="row row--save">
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
          disabled={!canShare}
          onClick={() => downloadFile(...gpxFile())}
        >
          Export GPX
        </button>
        <button
          type="button"
          disabled={!canShare}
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

      {unsaved && (
        <p className="warn">
          This browser would not store the route, so it will be gone after a reload. Export it to keep it.
        </p>
      )}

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
              <button type="button" aria-label={`Delete ${r.name}`} onClick={() => deleteSaved(r.id)}>
                ✕
              </button>
            </li>
          ))}
        </ul>
      )}

      <p className="hint">
        Saved routes live in this browser only — there are no accounts, so clearing site
        data loses them. Share the route to move it to another device.
      </p>
    </section>
  )
}
