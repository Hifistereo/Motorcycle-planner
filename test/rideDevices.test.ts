import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_CRITERIA } from '../src/criteria/presets'
import { clearRide, loadRide, mayHaveRide, saveRidePlan, saveRideProgress } from '../src/navigation/snapshot'
import { Speaker } from '../src/navigation/speech'
import { ScreenLock } from '../src/navigation/wakeLock'
import type { RideProgress } from '../src/navigation/ride'
import { line, plan, routeOf } from './helpers/replay'

beforeEach(() => { vi.useFakeTimers({ now: 1_800_000_000_000 }) })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('voice', () => {
  class Utterance {
    onstart?: () => void
    onend?: () => void
    onerror?: (e: { error: string }) => void
    voice?: unknown
    lang?: string
    constructor(readonly text: string) {}
  }
  function phone({ starts = true } = {}) {
    const spoken: Utterance[] = []
    const synth = { cancels: 0, paused: false, resume: vi.fn(), getVoices: () => [{ lang: 'lv-LV' }, { lang: 'en-GB', localService: true }],
      speak(u: Utterance) { spoken.push(u); if (starts) u.onstart?.() }, cancel() { this.cancels++ } }
    vi.stubGlobal('SpeechSynthesisUtterance', Utterance)
    vi.stubGlobal('speechSynthesis', synth)
    const status = vi.fn()
    return { synth, spoken, status, speaker: new Speaker(status), texts: () => spoken.map((u) => u.text) }
  }

  it('speaks English with a voice that is on the phone', () => {
    const { speaker, spoken, status } = phone()
    speaker.say('Turn left', 'turn')
    expect(spoken[0]).toMatchObject({ text: 'Turn left', lang: 'en-GB' })
    expect(status).toHaveBeenLastCalledWith('working')
  })

  it('replaces an old turn with a new one, and lets news wait its turn', () => {
    const { speaker, spoken, texts, synth } = phone()
    speaker.say('In 300 meters, turn left', 'turn')
    speaker.say('Stop reached: Lake.', 'news')
    speaker.say('Turn left', 'turn')
    vi.advanceTimersByTime(200)
    expect(synth.cancels).toBe(1)
    expect(texts()).toEqual(['In 300 meters, turn left', 'Turn left'])
    spoken[1]!.onend!()
    speaker.say('Something else', 'news')
    speaker.say('Turn right', 'turn')
    spoken[spoken.length - 1]!.onend!()
    expect(texts().at(-1)).toBe('Turn right')
  })

  it('drops everything after rerouting, muting and closing', () => {
    for (const quiet of [(s: Speaker) => s.hush(), (s: Speaker) => s.setMuted(true), (s: Speaker) => s.close()]) {
      const { speaker, texts, synth } = phone()
      speaker.say('Turn left', 'turn')
      speaker.say('Next', 'news')
      quiet(speaker)
      vi.advanceTimersByTime(30_000)
      expect(texts()).toEqual(['Turn left'])
      expect(synth.cancels).toBe(1)
      expect(vi.getTimerCount()).toBe(0)
    }
  })

  it('reports a phone without speech, one that stays silent, and one that fails', () => {
    vi.stubGlobal('speechSynthesis', undefined)
    const status = vi.fn()
    new Speaker(status).say('Turn left', 'turn')
    expect(status).toHaveBeenLastCalledWith('unavailable')

    const silent = phone({ starts: false })
    silent.speaker.say('Turn left', 'turn')
    expect(silent.status).not.toHaveBeenCalled()
    vi.advanceTimersByTime(4100)
    expect(silent.status).toHaveBeenLastCalledWith('unavailable')

    const failing = phone({ starts: false })
    failing.speaker.say('Turn left', 'turn')
    failing.spoken[0]!.onerror!({ error: 'synthesis-failed' })
    expect(failing.status).toHaveBeenLastCalledWith('unavailable')
  })

  it('does not take a phone call for a broken voice, and speaks again afterwards', () => {
    const { speaker, spoken, status, texts } = phone()
    speaker.say('Turn left', 'turn')
    spoken[0]!.onerror!({ error: 'interrupted' })
    speaker.say('Turn right', 'turn')
    expect(texts()).toEqual(['Turn left', 'Turn right'])
    expect(status).not.toHaveBeenCalledWith('unavailable')
  })

  it('is not silenced for good by a browser that never reports the end', () => {
    const { speaker, texts } = phone()
    speaker.say('Stop reached: Lake.', 'news')
    speaker.say('You have arrived.', 'news')
    vi.advanceTimersByTime(12_100)
    expect(texts()).toEqual(['Stop reached: Lake.', 'You have arrived.'])
  })
})

describe('keeping the screen on', () => {
  const flush = () => vi.advanceTimersByTimeAsync(0)
  function screen(request?: () => Promise<unknown>) {
    const sentinels: { drop: () => void; release: ReturnType<typeof vi.fn> }[] = []
    const ask = vi.fn(request ?? (async () => {
      let drop = () => {}
      const sentinel = { release: vi.fn(async () => undefined), addEventListener: (_: string, l: () => void) => { drop = l }, drop: () => drop() }
      sentinels.push(sentinel)
      return sentinel
    }))
    vi.stubGlobal('document', { visibilityState: 'visible' })
    vi.stubGlobal('navigator', { wakeLock: { request: ask } })
    const status = vi.fn()
    return { ask, sentinels, status, lock: new ScreenLock(status) }
  }

  it('asks again when the system takes the lock away', async () => {
    const { ask, sentinels, status, lock } = screen()
    lock.hold(); await flush()
    expect(status).toHaveBeenLastCalledWith('held')
    sentinels[0]!.drop(); await flush()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('waits for the page to be visible', async () => {
    const { ask, sentinels, lock } = screen()
    lock.hold(); await flush()
    vi.stubGlobal('document', { visibilityState: 'hidden' })
    sentinels[0]!.drop(); await flush()
    expect(ask).toHaveBeenCalledTimes(1)
    vi.stubGlobal('document', { visibilityState: 'visible' })
    lock.hold(); await flush()
    expect(ask).toHaveBeenCalledTimes(2)
  })

  it('says when it is refused, tries again later, and stops trying once released', async () => {
    const { ask, status, lock } = screen(async () => { throw new Error('low battery') })
    lock.hold(); await flush()
    expect(status).toHaveBeenLastCalledWith('unavailable')
    await vi.advanceTimersByTimeAsync(30_100)
    expect(ask).toHaveBeenCalledTimes(2)
    lock.release()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(ask).toHaveBeenCalledTimes(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('gives back a lock that arrives after the ride has ended', async () => {
    let arrive!: (s: unknown) => void
    const { lock } = screen(() => new Promise((resolve) => { arrive = resolve }))
    const release = vi.fn(async () => undefined)
    lock.hold()
    lock.release()
    arrive({ release, addEventListener: () => {} }); await flush()
    expect(release).toHaveBeenCalled()
  })

  it('says when the browser cannot do it', async () => {
    const { status, lock } = screen()
    vi.stubGlobal('navigator', {})
    lock.hold(); await flush()
    expect(status).toHaveBeenLastCalledWith('unavailable')
  })
})

describe('a ride kept on the phone', () => {
  // Node has no IndexedDB, which is the fallback; the browser tests use the real one.
  const stored = new Map<string, string>()
  beforeEach(() => {
    stored.clear()
    vi.stubGlobal('localStorage', {
      get length() { return stored.size }, key: (i: number) => [...stored.keys()][i] ?? null,
      getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => { stored.set(k, v) }, removeItem: (k: string) => { stored.delete(k) },
    })
  })
  const ride = plan(routeOf(line([0, 0], [1000, 0]), [{ at: line([0, 0], [500, 0]).at(-1)!, kind: 'left' }]), [{ lon: 24.505, lat: 57 }])
  const progress = (extra: Partial<RideProgress> = {}): RideProgress => ({ rideId: ride.id, savedAt: Date.now(), progressM: 400, onRoute: true,
    started: true, visited: [1], skipped: [], riddenM: 410, elapsedMs: 60_000, paused: false, ...extra })

  it('comes back exactly as it was: line, turns, stops and totals', async () => {
    expect(await saveRidePlan({ ...ride, route: { ...ride.route, raw: { big: true } } })).toBe(true)
    expect(saveRideProgress(progress())).toBe(true)
    const back = await loadRide()
    expect(back?.progress).toEqual(progress())
    expect(back?.plan.route).toEqual(ride.route)
    expect(back?.plan.waypoints).toEqual(ride.waypoints)
    expect(back?.plan.criteria).toEqual(DEFAULT_CRITERIA.unpaved === 0 ? DEFAULT_CRITERIA : { ...DEFAULT_CRITERIA, unpaved: 0 })
  })

  it.each([
    ['another ride', () => saveRideProgress(progress({ rideId: 'other' }))],
    ['too long ago', () => saveRideProgress(progress({ savedAt: Date.now() - 49 * 3600_000 }))],
    ['damaged progress', () => { saveRideProgress(progress()); for (const k of stored.keys()) if (k.includes('ride:v1')) stored.set(k, '{"rideId":3}') }],
    ['damaged plan', () => { saveRideProgress(progress()); for (const k of stored.keys()) if (k.includes('ride-plan')) stored.set(k, '{"id":"ride"}') }],
  ])('is cleared and not offered: %s', async (_name, spoil) => {
    await saveRidePlan(ride)
    spoil()
    expect(await loadRide()).toBeUndefined()
    expect(mayHaveRide()).toBe(false)
    expect(stored.size).toBe(0)
  })

  it('says so when nothing can be stored, and leaves nothing after clearing', async () => {
    await saveRidePlan(ride)
    saveRideProgress(progress())
    await clearRide()
    expect(stored.size).toBe(0)
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => { throw new Error('full') }, removeItem: () => {} })
    expect(await saveRidePlan(ride)).toBe(false)
    expect(saveRideProgress(progress())).toBe(false)
  })
})
