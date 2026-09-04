/// <reference types="vite/client" />

/**
 * Declaring the variables the app reads means `import.meta.env.VITE_*` is typed
 * at every call site, rather than each one casting `unknown` to a string.
 */
interface ImportMetaEnv {
  /** BRouter HTTP endpoint. Falls back to the public server. */
  readonly VITE_BROUTER_URL?: string
  /** MapLibre style URL. Falls back to OpenFreeMap Liberty. */
  readonly VITE_MAP_STYLE?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
