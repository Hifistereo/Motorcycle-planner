import { useEffect, useState } from 'react'
import type { GenerationPhase } from '../generate/roundTrip'

const PHASES: Record<GenerationPhase, string> = {
  searching: 'Searching for loops',
  repairing: 'Repairing out-and-back sections',
  adjusting: 'Adjusting distance',
}
const MAX_REQUESTS = 8

interface GenerationProgressProps {
  phase: GenerationPhase | undefined
  requestsUsed: number
  hasResults: boolean
}

/**
 * Shown for as long as a search runs. One answer from the public server can take
 * over ten seconds, so the seconds are counted: without them a slow search is
 * indistinguishable from a frozen one.
 */
export function GenerationProgress({ phase = 'searching', requestsUsed, hasResults }: GenerationProgressProps) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    const started = Date.now()
    const timer = setInterval(() => setSeconds(Math.round((Date.now() - started) / 1000)), 1000)
    return () => clearInterval(timer)
  }, [])

  return (
    <>
      <p className="progress">
        {PHASES[phase]}: route {Math.min(requestsUsed + 1, MAX_REQUESTS)} of up to {MAX_REQUESTS} · {seconds} s
      </p>
      <p className="hint">
        {hasResults
          ? 'You can use a result now, or wait for more.'
          : 'The public routing server can take 10 seconds or more for each route, so a search can last over a minute.'}
      </p>
    </>
  )
}
