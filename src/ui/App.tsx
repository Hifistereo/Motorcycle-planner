import { useEffect, useState } from 'react'
import { MapView } from '../map/MapView'
import { ClearDataPanel } from './ClearDataPanel'
import { CriteriaPanel } from './CriteriaPanel'
import { StatsPanel } from './StatsPanel'
import { WaypointList } from './WaypointList'
import { GeneratePanel } from './GeneratePanel'
import { DraftKeptNotice, InsertStopNotice, InvalidLinkNotice } from './MapNotice'
import { MapStatus } from './MapStatus'
import { RoutesPanel } from './RoutesPanel'
import { usePlanner } from '../state/store'

/** Matches the two phone layouts in styles.css. */
const PHONE = '(max-width: 720px), (max-width: 960px) and (max-height: 500px) and (orientation: landscape)'

export function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const openPage = usePlanner((s) => s.openPage)
  const degraded = usePlanner((s) => s.degradedProfileParams)
  const storageFailed = usePlanner((s) => s.storageFailed)
  const route = usePlanner((s) => s.route)
  const routing = usePlanner((s) => s.routing)
  const error = usePlanner((s) => s.error)
  const recalculate = usePlanner((s) => s.recalculate)
  const savedRouteCount = usePlanner((s) => s.savedRoutes.length)
  const reset = usePlanner((s) => s.reset)

  useEffect(() => {
    const open = () => {
      // Someone sent a link to look at, so a phone shows the map, not the tools.
      if (openPage() === 'restored' && window.matchMedia(PHONE).matches) setSidebarOpen(false)
    }
    open()
    // A second link opened in this tab changes the address without a reload.
    window.addEventListener('hashchange', open)
    return () => window.removeEventListener('hashchange', open)
  }, [openPage])

  return (
    <div className={sidebarOpen ? 'app' : 'app app--collapsed'}>
      <aside className="sidebar">
        <header className="sidebar__header">
          <h1>Motorcycle Planner</h1>
          <button
            type="button"
            className="link"
            onClick={() => setSidebarOpen(false)}
          >
            Hide
          </button>
        </header>

        {degraded && (
          <p className="warn warn--banner">
            This routing server ignores per-request profile parameters, so each criteria
            change uploads a new profile. Routes are still correct, just slower.
          </p>
        )}
        {storageFailed && (
          <p className="warn warn--banner">
            This browser is not keeping your plan, so a reload will lose it. Share or export the route to keep it.
          </p>
        )}

        <div className="sidebar__body">
          <CriteriaPanel />
          <StatsPanel />
          <GeneratePanel />
          <WaypointList />
          <RoutesPanel />
          <ClearDataPanel savedRouteCount={savedRouteCount} onCleared={reset} />
        </div>

        <footer className="sidebar__footer">
          Routing by <a href="https://brouter.de">BRouter</a> on{' '}
          <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> data.
        </footer>
      </aside>

      <main className="content">
        <MapView />
        <Notice />
        {sidebarOpen ? (
          <button
            type="button"
            className="sidebar__toggle"
            onClick={() => setSidebarOpen(false)}
            aria-label="Hide panel"
          >
            ‹
          </button>
        ) : (
          <MapStatus
            distanceM={route?.distance}
            routing={routing}
            error={error}
            onOpenPanel={() => setSidebarOpen(true)}
            onRetry={recalculate}
          />
        )}
      </main>
    </div>
  )
}

/** One message at a time: what the next tap does matters most. */
function Notice() {
  const waypoints = usePlanner((s) => s.waypoints)
  const insertAt = usePlanner((s) => s.insertAt)
  const linkInvalid = usePlanner((s) => s.linkInvalid)
  const draftKept = usePlanner((s) => s.draftKept)
  const { cancelInsert, dismissInvalidLink, openDraft, discardDraft } = usePlanner.getState()

  if (insertAt !== undefined) {
    return (
      <InsertStopNotice
        before={waypoints[insertAt - 1]?.name ?? 'the start'}
        after={waypoints[insertAt]?.name ?? 'the finish'}
        onCancel={cancelInsert}
      />
    )
  }
  if (linkInvalid) return <InvalidLinkNotice onDismiss={dismissInvalidLink} />
  if (draftKept) return <DraftKeptNotice onOpen={openDraft} onDiscard={discardDraft} />
  return null
}
