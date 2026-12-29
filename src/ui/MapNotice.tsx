import type { ReactNode } from 'react'
import { reachOf, straightM } from '../routing/reach'
import type { RefusedPoint } from '../state/store'
import { km } from './format'

interface MapNoticeProps {
  children: ReactNode
  actions: Array<{ label: string; onClick: () => void }>
}

/** A message over the map that waits for the rider to answer it. */
export function MapNotice({ children, actions }: MapNoticeProps) {
  return (
    <div className="map-notice" role="status">
      <p>{children}</p>
      <div className="map-notice__actions">
        {actions.map((a) => (
          <button key={a.label} type="button" onClick={a.onClick}>
            {a.label}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Shown after "+" between two stops, until the map is tapped. */
export function InsertStopNotice(props: { before: string; after: string; onCancel: () => void }) {
  return (
    <MapNotice actions={[{ label: 'Cancel', onClick: props.onCancel }]}>
      Tap the map to add a stop between {props.before} and {props.after}.
    </MapNotice>
  )
}

/** Shown when a point was not placed because no route that long can be calculated. */
export function TooFarNotice({ refused, onDismiss }: { refused: RefusedPoint; onDismiss: () => void }) {
  const { others, index } = refused
  const reach = reachOf(others, index)
  const from = others[index === 0 ? 0 : index - 1]
  return (
    <MapNotice actions={[{ label: 'OK', onClick: onDismiss }]}>
      {reach && from
        ? <><strong>Too far to plan:</strong> {km(straightM([from, refused]))} in a straight line. From {from.name ?? 'the last point'} it
          can be at most {km(Math.floor((reach.radiusM + 1) / 1000) * 1000)}. Pick a place in the bright area.</>
        : <><strong>Too far to plan:</strong> the whole route would be longer than the routing server can calculate. Pick a
          place closer to the other points.</>}
    </MapNotice>
  )
}

/** Shown after clearing, until the next plan begins. */
export function ClearedNotice(props: { onUndo: () => void }) {
  return (
    <MapNotice actions={[{ label: 'Undo', onClick: props.onUndo }]}>
      Route cleared. Tap the map to start a new one.
    </MapNotice>
  )
}

/** Shown when a shared link opened while this device had its own unfinished plan. */
export function DraftKeptNotice(props: { onOpen: () => void; onDiscard: () => void }) {
  return (
    <MapNotice
      actions={[
        { label: 'Open my draft', onClick: props.onOpen },
        { label: 'Discard draft', onClick: props.onDiscard },
      ]}
    >
      You are viewing a shared route. Your own unfinished plan is still saved on this device.
    </MapNotice>
  )
}

export function InvalidLinkNotice(props: { onDismiss: () => void }) {
  return (
    <MapNotice actions={[{ label: 'OK', onClick: props.onDismiss }]}>
      This route link is damaged or incomplete. Ask for it again, or plan a new route here.
    </MapNotice>
  )
}
