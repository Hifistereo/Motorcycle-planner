import { useState } from 'react'
import { phraseFor } from '../../navigation/guidance'
import type { Instruction, RideView } from '../../navigation/ride'
import { useRide } from '../../state/ride'
import { arrival, clock, shortDistance, speedKmh } from './figures'
import { RideMap } from './RideMap'
import { TurnIcon } from './TurnIcon'
import './ride.css'

type Sheet = 'more' | 'end' | undefined

export function RideScreen() {
  const ride = useRide((s) => s.ride)
  const view = useRide((s) => s.view)
  const night = useRide((s) => s.night)
  const [sheet, setSheet] = useState<Sheet>()
  if (!ride || !view) return null

  const close = () => setSheet(undefined)
  return (
    <div className={`ride ${night ? 'ride--night' : 'ride--day'}`} data-phase={view.phase}>
      <Panel view={view} />
      <RideMap ride={ride} view={view} night={night} />
      <div className="ride__foot">
        <Status view={view} />
        <Figures view={view} />
        {!sheet && <Controls view={view} onMore={() => setSheet('more')} />}
      </div>
      {sheet === 'more' && <More view={view} onClose={close} onEnd={() => setSheet('end')} />}
      {sheet === 'end' && <ConfirmEnd onKeep={close} />}
    </div>
  )
}

// --- what to do next ------------------------------------------------------------

function Panel({ view }: { view: RideView }) {
  const problem = useRide((s) => s.problem)
  const { instruction, phase } = view
  if (instruction.type === 'turn') {
    const { turn, distanceM, text, then } = instruction
    return (
      <header className={`ride__panel ${phase === 'riding' ? '' : 'ride__panel--way'}`}>
        <TurnIcon turn={turn} />
        <div className="ride__next">
          <strong className="ride__distance">{shortDistance(distanceM)}</strong>
          <span className="ride__text" role="status">{text}</span>
        </div>
        {then && (
          <div className="ride__then" aria-label={`Then: ${phraseFor(then)}`}>
            <span>then</span>
            <TurnIcon turn={then} />
          </div>
        )}
      </header>
    )
  }
  const { title, detail, warn } = describe(instruction, view, problem)
  return (
    <header className={`ride__panel ${warn ? 'ride__panel--warn' : phase === 'returning' ? 'ride__panel--way' : ''}`}>
      <div className="ride__next">
        <strong className="ride__title" role="status">{title}</strong>
        {detail && <span className="ride__text">{detail}</span>}
      </div>
      {problem === 'denied' && (
        <button type="button" className="ride__retry" onClick={() => useRide.getState().retryPosition()}>Try again</button>
      )}
    </header>
  )
}

function describe(instruction: Exclude<Instruction, { type: 'turn' }>, view: RideView, problem: string | undefined):
  { title: string; detail?: string; warn?: boolean } {
  switch (instruction.type) {
    case 'arrived': return { title: 'You have arrived', detail: `${shortDistance(view.riddenM)} in ${clock(view.elapsedMs / 1000)}` }
    case 'paused': return { title: 'Paused', detail: 'Tap Resume ride to go on.' }
    case 'gps':
      if (problem === 'denied') return { title: 'Location is off', detail: 'Allow it for this site in the browser settings.', warn: true }
      if (problem === 'unsupported') return { title: 'No location', detail: 'This browser cannot share your location.', warn: true }
      if (view.gps.status === 'waiting') return { title: 'Waiting for GPS', detail: 'It needs a clear view of the sky.' }
      return { title: 'GPS signal is weak', detail: 'Directions are paused. Follow the line on the map.', warn: true }
    case 'checking': return { title: 'Checking your position' }
    case 'line': return { title: 'Follow the line', detail: 'There are no turn directions for this route.', warn: true }
    case 'ahead': return { title: shortDistance(instruction.distanceM), detail: instruction.what === 'finish' ? 'to the finish' : 'until you are back on the route' }
    case 'lost-route': {
      const place = view.phase === 'approach' ? 'start' : 'route'
      const title = view.phase === 'approach' ? 'Not at the start yet' : 'Off the planned route'
      const search = {
        searching: `Finding a road to the ${place}…`,
        waiting: `Looking for a road to the ${place} shortly.`,
        offline: `No connection, so no road to the ${place} can be calculated.`,
        failed: `No road to the ${place} found yet. Trying again soon.`,
      }[instruction.search]
      return { title, warn: true,
        detail: `${search} In a straight line, not by road, the ${place} is ${shortDistance(instruction.straightM)} ${instruction.compass}.` }
    }
  }
}

// --- how things are ---------------------------------------------------------------

const GPS_TEXT = { waiting: 'GPS: waiting', good: 'GPS', fair: 'GPS', poor: 'GPS weak', lost: 'GPS lost' }

function Status({ view: { gps, online, quality, phase, unpaved } }: { view: RideView }) {
  const muted = useRide((s) => s.muted)
  const voice = useRide((s) => s.voice)
  const wake = useRide((s) => s.wake)
  const kept = useRide((s) => s.kept)
  if (phase === 'arrived') return null
  const gpsOk = gps.status === 'good' || gps.status === 'fair'
  return (
    <ul className="ride__status">
      <li className={gpsOk ? 'is-ok' : 'is-bad'}>
        {GPS_TEXT[gps.status]}{gps.accuracy !== undefined && gps.status !== 'lost' ? ` ±${Math.round(gps.accuracy)} m` : ''}
      </li>
      <li className={online ? 'is-ok' : 'is-bad'}>{online ? 'Online' : 'Offline'}</li>
      {unpaved && <li className="is-note">{unpaved.now ? 'Unpaved road' : `Unpaved in ${shortDistance(unpaved.inM)}`}</li>}
      {quality === 'none' && <li className="is-bad">No turn directions</li>}
      {quality === 'partial' && <li className="is-bad">Some turns may be missing</li>}
      {muted ? <li>Voice off</li> : voice === 'unavailable' && <li className="is-bad">No voice: watch the screen</li>}
      {wake === 'unavailable' && <li className="is-bad">Screen may switch off</li>}
      {!kept && <li className="is-bad">Not saved: keep this page open</li>}
    </ul>
  )
}

function Figures({ view }: { view: RideView }) {
  const items: [label: string, value: string, unit?: string][] = [
    ['To go', shortDistance(view.remainingM)],
    ['Time left', clock(view.remainingS)],
    ['Arrival', arrival(Date.now(), view.remainingS)],
    ['Speed', speedKmh(view.speed), 'km/h'],
    ['Ridden', shortDistance(view.riddenM)],
    ['Elapsed', clock(view.elapsedMs / 1000)],
  ]
  return (
    <>
      <dl className="ride__figures">
        {items.map(([label, value, unit]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}{unit && <small> {unit}</small>}</dd>
          </div>
        ))}
      </dl>
      {view.nextStop && (
        <p className="ride__stop">Next stop: <strong>{view.nextStop.name}</strong>, {shortDistance(view.nextStop.distanceM)}</p>
      )}
    </>
  )
}

// --- controls ------------------------------------------------------------------------

function Controls({ view, onMore }: { view: RideView; onMore: () => void }) {
  const muted = useRide((s) => s.muted)
  const { pause, resume, setMuted, end } = useRide.getState()
  if (view.phase === 'arrived') {
    return <div className="ride__controls"><button type="button" className="is-main" onClick={end}>Close</button></div>
  }
  return (
    <div className="ride__controls">
      {view.paused
        ? <button type="button" className="is-main" onClick={resume}>Resume ride</button>
        : <button type="button" onClick={pause}>Pause ride</button>}
      <button type="button" onClick={() => setMuted(!muted)}>{muted ? 'Voice on' : 'Mute'}</button>
      <button type="button" onClick={onMore}>More</button>
    </div>
  )
}

const DISPLAYS = [['auto', 'Auto'], ['day', 'Day'], ['night', 'Night']] as const

function More({ view, onClose, onEnd }: { view: RideView; onClose: () => void; onEnd: () => void }) {
  const display = useRide((s) => s.display)
  const { skipStop, skipStart, setDisplay } = useRide.getState()
  return (
    <div className="ride__sheet" role="group" aria-label="More">
      <div className="ride__choice" role="group" aria-label="Display">
        {DISPLAYS.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={display === value} onClick={() => setDisplay(value)}>{label}</button>
        ))}
      </div>
      {view.phase === 'approach' && (
        <button type="button" onClick={() => { skipStart(); onClose() }}>Join the route here, not at the start</button>
      )}
      {view.nextStop && (
        <button type="button" onClick={() => { skipStop(); onClose() }}>Skip stop: {view.nextStop.name}</button>
      )}
      <div className="ride__controls">
        <button type="button" onClick={onClose}>Back</button>
        <button type="button" className="is-danger" onClick={onEnd}>End ride</button>
      </div>
    </div>
  )
}

function ConfirmEnd({ onKeep }: { onKeep: () => void }) {
  return (
    <div className="ride__sheet" role="alertdialog" aria-label="End this ride?">
      <p className="ride__question">End this ride? It cannot be resumed.</p>
      <div className="ride__controls">
        <button type="button" onClick={onKeep}>Keep riding</button>
        <button type="button" className="is-danger" onClick={() => useRide.getState().end()}>End ride</button>
      </div>
    </div>
  )
}
