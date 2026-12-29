import { useEffect, useRef, useState } from 'react'
import { MapView } from '../map/MapView'
import { ClearDataPanel } from './ClearDataPanel'
import { CriteriaPanel } from './CriteriaPanel'
import { StatsPanel } from './StatsPanel'
import { WaypointList } from './WaypointList'
import { GeneratePanel } from './GeneratePanel'
import { ClearedNotice, DraftKeptNotice, InsertStopNotice, InvalidLinkNotice, TooFarNotice } from './MapNotice'
import { ActionBar } from './ActionBar'
import { PlanningOverlay, RoutingCard } from './PlanningOverlay'
import { isPhone, usePhone } from './usePhone'
import { RoutesPanel } from './RoutesPanel'
import { RideFound, RideSetup } from './ride/RideDialogs'
import { RideScreen } from './ride/RideScreen'
import { clearRide } from '../navigation/snapshot'
import { useRide } from '../state/ride'
import { isSearching } from '../state/nextAction'
import { usePlanner } from '../state/store'

export function App() {
  const [sidebarOpen, setSidebarOpen] = useState(true)
  const openPage = usePlanner((s) => s.openPage)
  const degraded = usePlanner((s) => s.degradedProfileParams)
  const storageFailed = usePlanner((s) => s.storageFailed)
  const savedRouteCount = usePlanner((s) => s.savedRoutes.length)
  const reset = usePlanner((s) => s.reset)

  const stage = useRide((s) => s.stage)
  const phone = usePhone()
  const searching = usePlanner(isSearching)
  /** Nothing is routed before an unfinished ride is dealt with, or while riding. */
  const [checked, setChecked] = useState(false)
  /** The page address still has to be opened, or changed while riding. */
  const unopened = useRef(true)
  useEffect(() => { void useRide.getState().findUnfinished().then(() => setChecked(true)) }, [])
  const planning = checked && (stage === 'none' || stage === 'setup')

  useEffect(() => {
    const open = () => {
      unopened.current = !planning
      if (!planning) return
      // Someone sent a link to look at, so a phone shows the map, not the tools.
      if (openPage() === 'restored' && isPhone()) setSidebarOpen(false)
    }
    // Coming back from a ride, the plan is still there.
    if (unopened.current) open()
    // A second link opened in this tab changes the address without a reload.
    window.addEventListener('hashchange', open)
    return () => window.removeEventListener('hashchange', open)
  }, [openPage, planning])

  /** Counts requests to see the suggestions, which may first have to be drawn. */
  const [reveal, setReveal] = useState(0)
  const showResults = () => { setSidebarOpen(true); setReveal((n) => n + 1) }
  useEffect(() => {
    if (!reveal) return
    const results = document.getElementById('round-trip-results')
    results?.focus({ preventScroll: true })
    // After a failure the button to try again with belongs to it.
    const top = usePlanner.getState().generation.error ? document.getElementById('generate-round-trip') : results
    top?.scrollIntoView({ block: 'start' })
  }, [reveal])

  // Once for each search: when its first route or its failure takes the place of
  // the overlay. What comes later must not move the rider away from what they read.
  const wasSearching = useRef(false)
  useEffect(() => {
    const ended = wasSearching.current && !searching
    wasSearching.current = searching
    if (!ended) return
    const { candidates, error } = usePlanner.getState().generation
    if (candidates.length || error) showResults()
    else document.getElementById('generate-round-trip')?.focus({ preventScroll: true })
  }, [searching])

  if (stage === 'riding') return <RideScreen />

  const actions = (placement: 'bottom' | 'sidebar' | 'floating') => (
    <ActionBar placement={placement} panelOpen={sidebarOpen} onTogglePanel={() => setSidebarOpen(!sidebarOpen)}
      onShowResults={showResults} />
  )
  return (
    <div className={sidebarOpen ? 'app' : 'app app--collapsed'}>
      <aside className="sidebar">
        <header className="sidebar__header">
          <h1>Motorcycle Planner</h1>
          {!phone && (
            <button
              type="button"
              className="link"
              onClick={() => setSidebarOpen(false)}
            >
              Hide
            </button>
          )}
        </header>
        {!phone && sidebarOpen && actions('sidebar')}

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
          <ClearDataPanel savedRouteCount={savedRouteCount} onCleared={() => { reset(); void clearRide() }} />
        </div>

        <footer className="sidebar__footer">
          Routing by <a href="https://brouter.de">BRouter</a> on{' '}
          <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> data.
        </footer>
      </aside>

      <main className="content">
        <MapView />
        <Notice />
        <RoutingCard />
        {phone ? null : sidebarOpen ? (
          <button
            type="button"
            className="sidebar__toggle"
            onClick={() => setSidebarOpen(false)}
            aria-label="Hide panel"
          >
            ‹
          </button>
        ) : actions('floating')}
      </main>
      {phone && actions('bottom')}
      {searching && <PlanningOverlay />}
      {stage === 'setup' && <RideSetup />}
      {stage === 'found' && <RideFound />}
    </div>
  )
}

/** One message at a time: what the next tap does matters most. */
function Notice() {
  const waypoints = usePlanner((s) => s.waypoints)
  const insertAt = usePlanner((s) => s.insertAt)
  const refused = usePlanner((s) => s.refused)
  const cleared = usePlanner((s) => s.cleared)
  const linkInvalid = usePlanner((s) => s.linkInvalid)
  const draftKept = usePlanner((s) => s.draftKept)
  const { cancelInsert, dismissRefused, undoClear, dismissInvalidLink, openDraft, discardDraft } = usePlanner.getState()

  if (refused) return <TooFarNotice refused={refused} onDismiss={dismissRefused} />
  if (insertAt !== undefined) {
    return (
      <InsertStopNotice
        before={waypoints[insertAt - 1]?.name ?? 'the start'}
        after={waypoints[insertAt]?.name ?? 'the finish'}
        onCancel={cancelInsert}
      />
    )
  }
  if (cleared) return <ClearedNotice onUndo={undoClear} />
  if (linkInvalid) return <InvalidLinkNotice onDismiss={dismissInvalidLink} />
  if (draftKept) return <DraftKeptNotice onOpen={openDraft} onDiscard={discardDraft} />
  return null
}
