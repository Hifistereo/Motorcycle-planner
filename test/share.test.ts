// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { copyLink, shareFile, shareLink } from '../src/io/share'

const URL_TO_SHARE = 'https://example.org/Motorcycle-planner/#r=abc+def'
const gpx = ['Rīga.gpx', '<gpx/>', 'application/gpx+xml'] as const
const named = (name: string) => new DOMException(name, name)

let saved: string[]
beforeEach(() => {
  saved = []
  vi.useFakeTimers()
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue(undefined)
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    saved.push(this.download)
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const browser = (parts: Record<string, unknown>) => vi.stubGlobal('navigator', parts)

describe('sharing a link', () => {
  it('opens the share sheet with the full link', async () => {
    const share = vi.fn(async () => undefined)
    browser({ share })
    expect(await shareLink(URL_TO_SHARE)).toBe('shared')
    expect(share).toHaveBeenCalledWith({ title: 'Motorcycle Planner', url: URL_TO_SHARE })
  })

  it('calls share inside the tap, before anything is awaited', () => {
    const share = vi.fn(async () => undefined)
    browser({ share })
    void shareLink(URL_TO_SHARE)
    expect(share).toHaveBeenCalledTimes(1)
  })

  it('leaves the clipboard alone when the rider closes the sheet', async () => {
    const writeText = vi.fn(async () => undefined)
    browser({ share: async () => { throw named('AbortError') }, clipboard: { writeText } })
    expect(await shareLink(URL_TO_SHARE)).toBe('cancelled')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('copies when sharing is missing or refused', async () => {
    const writeText = vi.fn(async () => undefined)
    browser({ clipboard: { writeText } })
    expect(await shareLink(URL_TO_SHARE)).toBe('copied')
    browser({ share: async () => { throw named('NotAllowedError') }, clipboard: { writeText } })
    expect(await shareLink(URL_TO_SHARE)).toBe('copied')
    expect(writeText).toHaveBeenCalledTimes(2)
  })

  it('never claims a copy that did not happen', async () => {
    browser({})
    expect(await copyLink(URL_TO_SHARE)).toBe('manual')
    browser({ clipboard: { writeText: async () => { throw named('NotAllowedError') } } })
    expect(await shareLink(URL_TO_SHARE)).toBe('manual')
  })
})

describe('sharing a GPX file', () => {
  it('shares the file where the browser supports it', async () => {
    const share = vi.fn((_data: ShareData) => Promise.resolve())
    browser({ share, canShare: () => true })
    expect(await shareFile(...gpx)).toBe('shared')
    expect(share.mock.calls[0]![0].files![0]!.name).toBe('Rīga.gpx')
    expect(saved).toEqual([])
  })

  it('does not download after the rider closes the sheet', async () => {
    browser({ canShare: () => true, share: async () => { throw named('AbortError') } })
    expect(await shareFile(...gpx)).toBe('cancelled')
    expect(saved).toEqual([])
  })

  it.each<[string, Record<string, unknown>]>([
    ['there is no canShare', { share: async () => undefined }],
    ['files are not supported', { share: async () => undefined, canShare: () => false }],
    ['the file type is refused on share', { canShare: () => true, share: async () => { throw named('NotAllowedError') } }],
    ['nothing is supported', {}],
  ])('downloads instead when %s', async (_, parts) => {
    browser(parts)
    expect(await shareFile(...gpx)).toBe('downloaded')
    expect(saved).toEqual(['Rīga.gpx'])
  })

  it('keeps the file available until the download has had time to start', async () => {
    browser({})
    await shareFile(...gpx)
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    vi.advanceTimersByTime(30_000)
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:x')
  })
})
