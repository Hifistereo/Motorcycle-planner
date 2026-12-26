import { useState } from 'react'
import { clearDeviceData } from '../state/deviceStorage'

interface ClearDataPanelProps {
  savedRouteCount: number
  /** Reset in-memory state too, or the next autosave would write it all back. */
  onCleared: () => void
}

export function ClearDataPanel({ savedRouteCount, onCleared }: ClearDataPanelProps) {
  const [step, setStep] = useState<'idle' | 'confirm' | 'cleared' | 'failed'>('idle')

  const clear = () => {
    const ok = clearDeviceData()
    if (ok) onCleared()
    setStep(ok ? 'cleared' : 'failed')
  }

  return (
    <section className="panel">
      <h2>Data on this device</h2>
      <p className="hint">
        Saved routes, your draft, route style and map position are stored only in this browser.
      </p>
      {step === 'confirm' ? (
        <>
          <p className="warn" role="alert">
            {savedRouteCount > 0
              ? `This deletes ${savedRouteCount} saved ${savedRouteCount === 1 ? 'route' : 'routes'} and your current plan. It cannot be undone.`
              : 'This deletes your current plan and settings. It cannot be undone.'}
          </p>
          <div className="row">
            <button type="button" onClick={clear}>
              Delete everything
            </button>
            <button type="button" onClick={() => setStep('idle')}>
              Keep
            </button>
          </div>
        </>
      ) : (
        <div className="row">
          <button type="button" onClick={() => setStep('confirm')}>
            Clear stored data
          </button>
        </div>
      )}
      {step === 'cleared' && (
        <p className="hint" role="status">
          Stored data cleared.
        </p>
      )}
      {step === 'failed' && (
        <p className="warn" role="alert">
          This browser blocked the change. Clear the site data in your browser settings instead.
        </p>
      )}
    </section>
  )
}
