/**
 * Hand a generated file to the browser.
 *
 * The anchor has to be in the document for the click to count in Firefox, and
 * the object URL has to outlive the click — revoking it synchronously races the
 * download outside Chromium and produces an empty file.
 */
export function downloadFile(filename: string, body: string, type: string): void {
  const url = URL.createObjectURL(new Blob([body], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}
