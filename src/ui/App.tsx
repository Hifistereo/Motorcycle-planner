import { useEffect, useState } from 'react'
import { MapView } from '../map/MapView'
import { CriteriaPanel } from './CriteriaPanel'
import { StatsPanel } from './StatsPanel'
import { WaypointList } from './WaypointList'
import { GeneratePanel } from './GeneratePanel'
import { RoutesPanel } from './RoutesPanel'
import { usePlanner } from '../state/store'

export function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const restoreFromUrl = usePlanner((s) => s.restoreFromUrl)
  const degraded = usePlanner((s) => s.degradedProfileParams)

  useEffect(() => {
    restoreFromUrl()
  }, [restoreFromUrl])

  return (
    <div className={sidebarOpen ? 'app' : 'app app--collapsed'}>
      <aside className="sidebar">
        <header className="sidebar__header">
          <h1>Motorcycle Planner</h1>
          <button
            type="button"
            className="link"
            onClick={() => setSidebarOpen((v) => !v)}
            aria-expanded={sidebarOpen}
          >
            {sidebarOpen ? 'Hide' : 'Show'}
          </button>
        </header>

        {degraded && (
          <p className="warn warn--banner">
            This routing server ignores per-request profile parameters, so each criteria
            change uploads a new profile. Routes are still correct, just slower.
          </p>
        )}

        <div className="sidebar__body">
          <CriteriaPanel />
          <StatsPanel />
          <GeneratePanel />
          <WaypointList />
          <RoutesPanel />
        </div>

        <footer className="sidebar__footer">
          Routing by <a href="https://brouter.de">BRouter</a> on{' '}
          <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> data.
        </footer>
      </aside>

      <main className="content">
        <MapView />
        <button
          type="button"
          className="sidebar__toggle"
          onClick={() => setSidebarOpen((v) => !v)}
          aria-label={sidebarOpen ? 'Hide panel' : 'Show panel'}
        >
          {sidebarOpen ? '‹' : '›'}
        </button>
      </main>
    </div>
  )
}
