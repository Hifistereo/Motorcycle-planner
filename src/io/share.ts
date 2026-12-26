import { downloadFile } from './download'

type ShareOutcome = 'shared' | 'cancelled' | 'unavailable'

/**
 * Open the phone's share sheet. Must run directly in the tap handler, before
 * any await, or browsers refuse it for lack of a user gesture.
 */
async function nativeShare(data: ShareData): Promise<ShareOutcome> {
  if (typeof navigator.share !== 'function') return 'unavailable'
  try {
    await navigator.share(data)
    return 'shared'
  } catch (err) {
    // Closing the sheet is a choice, not a failure. Anything else means the
    // browser would not do it, so the caller should offer another way.
    return err instanceof Error && err.name === 'AbortError' ? 'cancelled' : 'unavailable'
  }
}

/** `manual` means nothing worked: show the link so it can be selected by hand. */
export type LinkOutcome = 'shared' | 'cancelled' | 'copied' | 'manual'

export async function shareLink(url: string): Promise<LinkOutcome> {
  const outcome = await nativeShare({ title: 'Motorcycle Planner', url })
  return outcome === 'unavailable' ? copyLink(url) : outcome
}

export async function copyLink(url: string): Promise<'copied' | 'manual'> {
  try {
    // Undefined outside secure contexts, despite what the DOM types say.
    await navigator.clipboard.writeText(url)
    return 'copied'
  } catch {
    return 'manual'
  }
}

export type FileOutcome = 'shared' | 'cancelled' | 'downloaded'

/**
 * Share a file, or download it where that is not possible. `canShare` alone
 * does not settle it: a browser may accept the file there and still refuse its
 * type in `share`, so a refusal falls back to the download too.
 */
export async function shareFile(filename: string, body: string, type: string): Promise<FileOutcome> {
  const file = new File([body], filename, { type })
  const data: ShareData = { files: [file], title: file.name }
  if (canShareFile(data)) {
    const outcome = await nativeShare(data)
    if (outcome !== 'unavailable') return outcome
  }
  downloadFile(filename, body, type)
  return 'downloaded'
}

function canShareFile(data: ShareData): boolean {
  try {
    return typeof navigator.canShare === 'function' && navigator.canShare(data)
  } catch {
    return false
  }
}
