/** Map styles. Both can be replaced when building for another tile server. */
export const DAY_STYLE = (import.meta.env['VITE_MAP_STYLE'] as string | undefined) ?? 'https://tiles.openfreemap.org/styles/liberty'
export const NIGHT_STYLE = (import.meta.env['VITE_MAP_STYLE_NIGHT'] as string | undefined) ?? 'https://tiles.openfreemap.org/styles/dark'
