import { useEffect, useState } from 'react'
import type { GenerationPhase } from '../generate/roundTrip'
import type { GenerationState } from '../state/store'

export const PHASES: Record<GenerationPhase, string> = {
  searching: 'Searching for loops',
  repairing: 'Repairing out-and-back sections',
  adjusting: 'Adjusting distance',
}
const MAX_REQUESTS = 8

/** Whole seconds since the search began. A slow search is only told from a frozen one by them. */
export function useElapsed(startedAt: number | undefined): number {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return startedAt === undefined ? 0 : Math.max(0, Math.round((now - startedAt) / 1000))
}

/**
 * Requests are not routes: some are retries, repairs or adjustments, and a
 * search may stop early. So they are never shown as progress towards an end.
 */
export const requestsUsed = (done: number) =>
  `${done} of at most ${MAX_REQUESTS} server requests used, including retries and adjustments`

/** Beside the first suggestions, while the search for more goes on. */
export function GenerationProgress({ generation }: { generation: GenerationState }) {
  const seconds = useElapsed(generation.startedAt)
  return (
    <div className="search-more">
      <p className="progress">
        <span className="spinner" aria-hidden="true" /> Still searching for more · {seconds} s
      </p>
      <p className="hint">
        {PHASES[generation.phase ?? 'searching']}. {requestsUsed(generation.done)}. You can use a result now.
      </p>
    </div>
  )
}
