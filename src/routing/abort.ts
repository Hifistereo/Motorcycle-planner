export interface RequestSignal {
  signal: AbortSignal
  /** True once the time limit, rather than the caller, ended the request. */
  timedOut(): boolean
  /** Call when the response has been read, so the timer does not linger. */
  dispose(): void
}

/**
 * A caller's signal combined with a time limit.
 *
 * Replaces `AbortSignal.any` (Safari 17.4, Chrome 116) and `AbortSignal.timeout`
 * (Safari 16, Chrome 103); without them every request on an older phone fails
 * before it is sent. Ask `timedOut()` instead of checking the error's name:
 * browsers that predate abort reasons report a timeout as a plain AbortError,
 * which would otherwise be mistaken for the rider cancelling.
 */
export function requestSignal(parent: AbortSignal | undefined, timeoutMs: number): RequestSignal {
  const controller = new AbortController()
  let expired = false

  const onParentAbort = () => {
    clearTimeout(timer)
    controller.abort(parent?.reason)
  }
  const timer = setTimeout(() => {
    if (controller.signal.aborted) return
    expired = true
    parent?.removeEventListener('abort', onParentAbort)
    controller.abort(new DOMException('The request timed out', 'TimeoutError'))
  }, timeoutMs)

  if (parent?.aborted) onParentAbort()
  else parent?.addEventListener('abort', onParentAbort, { once: true })

  return {
    signal: controller.signal,
    timedOut: () => expired,
    dispose: () => {
      clearTimeout(timer)
      parent?.removeEventListener('abort', onParentAbort)
    },
  }
}
