export type WakeStatus = 'off' | 'held' | 'unavailable'

/** After a refusal, such as a low battery, how long until the next try. */
const RETRY_MS = 30_000

/**
 * Keeps the screen on. The browser takes the lock away whenever the page is
 * hidden, and may at other times too, so it is asked for again.
 */
export class ScreenLock {
  private sentinel: WakeLockSentinel | undefined
  private wanted = false
  private asking = false
  private timer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly onStatus: (status: WakeStatus) => void) {}

  hold(): void {
    this.wanted = true
    void this.ask()
  }

  release(): void {
    this.wanted = false
    clearTimeout(this.timer)
    const { sentinel } = this
    this.sentinel = undefined
    void sentinel?.release().catch(() => undefined)
    this.onStatus('off')
  }

  private async ask(): Promise<void> {
    if (!this.wanted || this.sentinel || this.asking || document.visibilityState !== 'visible') return
    clearTimeout(this.timer)
    this.asking = true
    try {
      if (!('wakeLock' in navigator)) throw new Error('not supported')
      const sentinel = await navigator.wakeLock.request('screen')
      if (!this.wanted) {
        void sentinel.release().catch(() => undefined)
        return
      }
      this.sentinel = sentinel
      sentinel.addEventListener('release', () => {
        if (this.sentinel !== sentinel) return
        this.sentinel = undefined
        void this.ask()
      })
      this.onStatus('held')
    } catch {
      if (!this.wanted) return
      this.onStatus('unavailable')
      if ('wakeLock' in navigator) this.timer = setTimeout(() => void this.ask(), RETRY_MS)
    } finally {
      this.asking = false
    }
  }
}
