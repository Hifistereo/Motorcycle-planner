/**
 * Rewrite a profile's `assign <name> = <default>` lines with concrete values.
 *
 * Only needed on servers that do not honour `profile:<var>` query overrides —
 * there the criteria have to be baked into an uploaded profile instead.
 */
export function bakeProfile(text: string, params: Record<string, string>): string {
  let out = text
  for (const [name, value] of Object.entries(params)) {
    const pattern = new RegExp(`^(\\s*assign\\s+${escapeRe(name)}\\s*=?\\s*)([^\\s#]+)`, 'm')
    if (!pattern.test(out)) continue
    out = out.replace(pattern, (_m, prefix: string) => `${prefix}${value}`)
  }
  return out
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** FNV-1a, used to key cached profile uploads by their exact text. */
export function hashText(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(36)
}
