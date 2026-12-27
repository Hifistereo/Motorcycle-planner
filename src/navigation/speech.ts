/**
 * `unknown` until something has been said. Phones without an English voice, or
 * where another app has the sound, only show it by staying silent.
 */
export type VoiceStatus = 'unknown' | 'working' | 'unavailable'
export type SpeechKind = 'turn' | 'news'

/** Speech that has not begun by now is not going to. */
const START_LIMIT_MS = 4000
/** Some browsers never report the end; without a limit nothing would be said again. */
const LONGEST_MS = 12_000
/** Several browsers drop what is spoken in the same instant as a cancel. */
const AFTER_CANCEL_MS = 80

interface Item { text: string; kind: SpeechKind }

/** Says one thing at a time and never works through a backlog: old directions are wrong directions. */
export class Speaker {
  private current: Item | undefined
  private waiting: Item | undefined
  /** Kept, because browsers stop talking when an utterance is garbage collected. */
  private utterance: SpeechSynthesisUtterance | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private closed = false

  constructor(private readonly onStatus: (status: VoiceStatus) => void, private isMuted = false) {}

  get muted(): boolean { return this.isMuted }

  setMuted(muted: boolean): void {
    this.isMuted = muted
    if (muted) this.hush()
    // Said inside the tap, which is what lets iPhones speak later on their own.
    else this.say('Voice on.', 'news')
  }

  say(text: string, kind: SpeechKind): void {
    if (this.isMuted || this.closed) return
    const item = { text, kind }
    if (!this.current) this.speak(item)
    else if (kind === 'turn' && this.current.kind === 'turn') {
      this.stop()
      this.timer = setTimeout(() => this.speak(item), AFTER_CANCEL_MS)
      this.current = item
    } else if (kind === 'turn' || this.waiting?.kind !== 'turn') this.waiting = item
  }

  /** Whatever is being said, or was about to be, no longer holds. */
  hush(): void {
    this.waiting = undefined
    if (this.current) this.stop()
  }

  close(): void {
    this.hush()
    this.closed = true
  }

  private stop(): void {
    clearTimeout(this.timer)
    this.current = undefined
    this.utterance = undefined
    try { globalThis.speechSynthesis?.cancel() } catch { /* nothing to stop */ }
    this.stoppedAt = Date.now()
  }
  private stoppedAt = 0

  private speak(item: Item): void {
    this.current = item
    clearTimeout(this.timer)
    const pause = this.stoppedAt + AFTER_CANCEL_MS - Date.now()
    if (pause > 0) {
      this.timer = setTimeout(() => this.speak(item), pause)
      return
    }
    const synth = globalThis.speechSynthesis as SpeechSynthesis | undefined
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return this.failed()
    try {
      const utterance = new SpeechSynthesisUtterance(item.text)
      const voice = englishVoice(synth)
      if (voice) utterance.voice = voice
      utterance.lang = voice?.lang ?? 'en-US'
      const isCurrent = () => this.utterance === utterance
      utterance.onstart = () => {
        if (!isCurrent()) return
        this.onStatus('working')
        clearTimeout(this.timer)
        this.timer = setTimeout(() => isCurrent() && this.finished(), LONGEST_MS)
      }
      utterance.onend = () => { if (isCurrent()) this.finished() }
      utterance.onerror = (e) => {
        if (!isCurrent()) return
        // A call or another app cutting in says nothing about whether speech works.
        if (e.error === 'interrupted' || e.error === 'canceled') this.finished()
        else this.failed()
      }
      this.utterance = utterance
      this.timer = setTimeout(() => {
        if (!isCurrent()) return
        this.stop()
        this.failed()
      }, START_LIMIT_MS)
      synth.speak(utterance)
      // iPhones can leave speech paused after a call.
      if (synth.paused) synth.resume()
    } catch {
      this.failed()
    }
  }

  private finished(): void {
    clearTimeout(this.timer)
    this.current = undefined
    this.utterance = undefined
    const { waiting } = this
    this.waiting = undefined
    if (waiting) this.speak(waiting)
  }

  /** Tried again with the next instruction: the reason may have been a passing one. */
  private failed(): void {
    clearTimeout(this.timer)
    this.current = undefined
    this.utterance = undefined
    this.waiting = undefined
    if (!this.closed) this.onStatus('unavailable')
  }
}

function englishVoice(synth: SpeechSynthesis): SpeechSynthesisVoice | undefined {
  const english = synth.getVoices().filter((v) => /^en([-_]|$)/i.test(v.lang))
  // A voice on the phone keeps working where there is no signal.
  return english.find((v) => v.localService && v.default) ?? english.find((v) => v.localService) ?? english[0]
}
