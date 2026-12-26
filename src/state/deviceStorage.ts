/**
 * Everything this app keeps on the device lives under one of these prefixes, so
 * "clear stored data" can find all of it without a list that goes stale.
 */
const LOCAL_PREFIX = 'motorcycle-planner:'
/** BRouterClient's profile id and capability cache. */
const SESSION_PREFIXES = [LOCAL_PREFIX, 'mp:']

/**
 * Merely touching `localStorage` throws when site data is blocked, so the
 * lookup needs guarding as much as the reads and writes do.
 */
function area(kind: 'localStorage' | 'sessionStorage'): Storage | undefined {
  try {
    return globalThis[kind]
  } catch {
    return undefined
  }
}

/** The parsed value, or undefined if it is missing, corrupt or unreadable. */
export function readStored(key: string): unknown {
  try {
    const raw = area('localStorage')?.getItem(LOCAL_PREFIX + key)
    return raw ? (JSON.parse(raw) as unknown) : undefined
  } catch {
    return undefined
  }
}

/** False when the browser refused — blocked, private mode or over quota. */
export function writeStored(key: string, value: unknown): boolean {
  try {
    const storage = area('localStorage')
    if (!storage) return false
    storage.setItem(LOCAL_PREFIX + key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function removeStored(key: string): void {
  try {
    area('localStorage')?.removeItem(LOCAL_PREFIX + key)
  } catch {
    // Nothing readable is stored, so there is nothing left to remove.
  }
}

/**
 * Remove saved routes, the draft, preferences and session caches. Other apps on
 * the same origin (every project page of a github.io account shares one) are
 * left alone. False if the browser refused.
 */
export function clearDeviceData(): boolean {
  try {
    clearArea(area('localStorage'), [LOCAL_PREFIX])
    clearArea(area('sessionStorage'), SESSION_PREFIXES)
    return true
  } catch {
    return false
  }
}

function clearArea(storage: Storage | undefined, prefixes: string[]): void {
  if (!storage) return
  // Collect first: removing while iterating shifts the indices.
  const keys = Array.from({ length: storage.length }, (_, i) => storage.key(i))
  for (const key of keys) {
    if (key && prefixes.some((p) => key.startsWith(p))) storage.removeItem(key)
  }
}
